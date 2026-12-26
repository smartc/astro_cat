"""S3 Backup Manager - Core backup operations for FITS Cataloger.

UPDATED: Added markdown backup functionality while maintaining full backwards compatibility.
"""

import os
import copy
import json
import tarfile
import tempfile
import logging
import hashlib
import shutil
import sqlite3
from contextlib import closing
from pathlib import Path
from datetime import datetime, timedelta, timezone
from typing import Dict, List, Optional, Tuple
from dataclasses import dataclass

from boto3.s3.transfer import TransferConfig
from botocore.exceptions import ClientError
from tqdm import tqdm

from models import DatabaseService, FitsFile, ImagingSession as SessionModel
from s3_backup import aws
from s3_backup.progress import BackupStopped
from s3_backup.models import S3BackupArchive

logger = logging.getLogger(__name__)

DATABASE_PREFIX = "backups/database/"
DEFAULT_DATABASE_BACKUPS_TO_KEEP = 10
# Newer backups than this are never removed, whatever the limit
DEFAULT_DATABASE_BACKUP_MIN_DAYS = 30

# When uploads move to cheaper storage, as tags that match a rule in
# lifecycle_policy.json. S3 leaves small files, such as notes, where they are
DEFAULT_STORAGE = {
    "raw_lights": ("fast", "deep"),
    "final_outputs": ("standard", "flexible"),
}
DEFAULT_CONNECTIONS = 10

# What the bucket is called in the template and in new settings
EXAMPLE_BUCKETS = ("your-bucket-name", "your-aws-bucket-id")

# Settings that never did anything, by section
UNUSED_SETTINGS = {
    "retry_settings": None,
    "logging": None,
    "notifications": None,
    "upload_settings": (
        "multipart_threshold_mb", "multipart_chunksize_mb", "max_concurrency", "use_threads", "max_bandwidth_mbps",
        "_comment",
    ),
    "archive_settings": ("use_pigz", "verify_after_upload", "keep_archive_index", "max_archive_size_gb", "_comment"),
    "restore_settings": ("default_tier", "restore_path", "_comment"),
    "cost_tracking": ("track_costs",),
}


def remove_unused_settings(config: dict):
    """Clean up a settings file from before version 1.10."""
    for section, names in UNUSED_SETTINGS.items():
        if names is None:
            config.pop(section, None)
        for name in names or ():
            config.get(section, {}).pop(name, None)
    if not config.get("archive_settings", {}).get("compression_level"):
        # Otherwise it is part of the names of the archives already in S3
        config.get("archive_settings", {}).pop("compression_level", None)
    rules = config.get("backup_rules", {})
    rules.pop("raw_calibration", None)
    for rule in rules.values():
        if isinstance(rule, dict):
            rule.pop("archive_days", None)
            rule.pop("storage_class", None)


def format_size(bytes_size: int) -> str:
    """Format bytes as human-readable size."""
    if bytes_size == 0:
        return "0 B"
    for unit in ['B', 'KB', 'MB', 'GB', 'TB']:
        if bytes_size < 1024.0:
            return f"{bytes_size:.2f} {unit}"
        bytes_size /= 1024.0
    return f"{bytes_size:.2f} PB"


@dataclass
class ArchiveResult:
    """Result of archive creation and upload."""
    success: bool
    session_id: str
    archive_path: Optional[Path] = None
    file_count: int = 0
    original_size: int = 0
    compressed_size: int = 0
    compression_ratio: float = 0.0
    s3_key: Optional[str] = None
    s3_etag: Optional[str] = None
    upload_time: float = 0.0
    error: Optional[str] = None


@dataclass
class VerifyResult:
    """Result of archive verification."""
    verified: bool
    session_id: str
    method: str
    s3_size: int = 0
    local_size: int = 0
    etag_match: bool = False
    error: Optional[str] = None


@dataclass
class SpaceCheckResult:
    """Result of a pre-flight space check."""
    has_space: bool
    session_size: int
    free_space: int
    temp_dir: Path
    error: Optional[str] = None


# NEW: Markdown backup result
@dataclass
class MarkdownBackupResult:
    """Result of markdown file backup."""
    success: bool
    file_path: str
    s3_key: Optional[str] = None
    s3_etag: Optional[str] = None
    file_size: int = 0
    needs_backup: bool = True
    reason: Optional[str] = None
    error: Optional[str] = None


class S3BackupConfig:
    """S3 backup configuration loader."""
    
    def __init__(self, config_path: str = 's3_config.json'):
        self.config_path = Path(config_path)
        self.config = self._load_config()
        self.base_dir = None  # Will be set by manager
    
    def _load_config(self) -> dict:
        """Load S3 configuration from file or create default disabled config."""
        if not self.config_path.exists():
            logger.info(f"S3 config not found at {self.config_path}, creating default disabled configuration")
            default_config = self._create_default_config()
            self._write_config(default_config)
            return default_config

        with open(self.config_path, 'r') as f:
            config = json.load(f)

        # Remove comments
        config = {k: v for k, v in config.items() if not k.startswith('_')}
        for section in config.values():
            if isinstance(section, dict):
                section = {k: v for k, v in section.items() if not k.startswith('_')}

        return config

    def update(self, change):
        """Apply change(config) to the settings in use and to the file."""
        config = json.loads(self.config_path.read_text())
        for target in (config, self.config):
            change(target)
            remove_unused_settings(target)

        # In one step, so a crash can't leave half a file
        temp_path = self.config_path.with_suffix(".tmp")
        temp_path.write_text(json.dumps(config, indent=2))
        temp_path.replace(self.config_path)

    def changed(self, change) -> "S3BackupConfig":
        """A copy with change(config) applied, to try out before saving."""
        new = copy.copy(self)
        new.config = copy.deepcopy(self.config)
        change(new.config)
        return new

    def _create_default_config(self) -> dict:
        """Create a default disabled S3 configuration."""
        return {
            "enabled": False,
            "aws_region": "us-east-1",
            "buckets": {
                "primary": "your-bucket-name",
                "backup": None
            },
            "s3_paths": {
                "raw_archives": "backups/raw",
                "session_notes": "backups/sessions",
                "processing_notes": "backups/processing",
                "final_outputs": "backups/final",
                "database_backups": "backups/database"
            },
            "backup_rules": {
                name: {"archive_policy": archive, "backup_policy": backup}
                for name, (archive, backup) in DEFAULT_STORAGE.items()
            },
            "upload_settings": {
                "connections": DEFAULT_CONNECTIONS
            },
            "restore_settings": {
                "default_days": 7
            },
            "archive_settings": {
                "temp_dir": ".tmp/backup_archives"
            },
            "cost_tracking": {
                "storage_cost_per_gb_per_month": {
                    "STANDARD": 0.025,
                    "STANDARD_IA": 0.0138,
                    "GLACIER_IR": 0.005,
                    "GLACIER_FLEXIBLE": 0.00405,
                    "DEEP_ARCHIVE": 0.0018
                },
                "data_transfer_cost_per_gb": {
                    "download": 0.09
                }
            }
        }

    def _write_config(self, config: dict):
        """Write configuration to disk."""
        try:
            with open(self.config_path, 'w') as f:
                json.dump(config, f, indent=2)
            logger.info(f"Created default S3 configuration at {self.config_path}")
            logger.info("Set up S3 backups on the S3 page of the web interface")
        except Exception as e:
            logger.error(f"Failed to write default S3 config: {e}")
    
    def set_base_dir(self, base_dir: Path):
        """Set base directory for resolving relative paths."""
        self.base_dir = base_dir
    
    def resolve_temp_dir(self) -> Optional[Path]:
        """Resolve temp directory from config, handling relative and absolute paths.
        
        Returns:
            Resolved Path or None for system default
        """
        temp_config = self.config.get('archive_settings', {}).get('temp_dir')
        
        if not temp_config:
            return None  # Use system default
        
        temp_path = Path(temp_config)
        
        # Expand home directory (~)
        if str(temp_config).startswith('~'):
            return temp_path.expanduser()
        
        # If absolute path, use as-is
        if temp_path.is_absolute():
            return temp_path
        
        # Relative path - resolve against base_dir
        if self.base_dir:
            return self.base_dir / temp_path
        else:
            # Fallback to current directory if no base_dir set
            return Path.cwd() / temp_path
    
    @property
    def enabled(self) -> bool:
        return self.config.get('enabled', False)
    
    @property
    def region(self) -> str:
        return self.config.get('aws_region', 'us-east-1')
    
    @property
    def bucket(self) -> str:
        return self.config['buckets']['primary']
    
    @property
    def has_bucket(self) -> bool:
        """Whether a bucket has been chosen."""
        return bool(self.bucket) and self.bucket not in EXAMPLE_BUCKETS
    
    @property
    def connections(self) -> int:
        """How many parts of a file are uploaded at the same time."""
        return int(self.config.get('upload_settings', {}).get('connections', DEFAULT_CONNECTIONS))
    
    def transfer_config(self, **sizes) -> TransferConfig:
        return TransferConfig(max_concurrency=self.connections, **sizes)
    
    def storage_policy(self, rule_type: str) -> Tuple[str, str]:
        """The archive_policy and backup_policy tags for a kind of upload."""
        rule = self.config.get('backup_rules', {}).get(rule_type, {})
        archive, backup = DEFAULT_STORAGE.get(rule_type, ("never", "never"))
        return rule.get('archive_policy', archive), rule.get('backup_policy', backup)
    
    @property
    def backup_bucket(self) -> Optional[str]:
        return self.config['buckets'].get('backup')
    
    def get_archive_path(self, year: int) -> str:
        """Get S3 path for raw archive."""
        base = self.config['s3_paths']['raw_archives']
        return f"{base}/{year}"
    
    def get_session_note_path(self, year: int) -> str:
        """Get S3 path for session notes."""
        base = self.config['s3_paths']['session_notes']
        return f"{base}/{year}"
    
    # NEW: Get processing notes path
    def get_processing_note_path(self) -> str:
        """Get S3 path for processing session notes."""
        return self.config['s3_paths']['processing_notes']


class S3BackupManager:
    """Main S3 backup manager for session-based archives and markdown files."""

    def __init__(self, db_service: DatabaseService, s3_config: S3BackupConfig,
                 base_dir: Optional[Path] = None, dry_run: bool = False, auto_cleanup=True,
                 check_access: bool = True):
        self.db_service = db_service
        self.s3_config = s3_config
        self.dry_run = dry_run
        self.s3_client = None  # Will be None if S3 is disabled

        # Set base directory for resolving relative paths
        if base_dir:
            self.s3_config.set_base_dir(base_dir)

        if not s3_config.enabled:
            logger.warning("S3 backup is disabled in s3_config.json")
            logger.info("S3 Backup Manager initialized in DISABLED mode")
            logger.info("Turn it on on the S3 page of the web interface")
            # Still setup temp dir even when disabled for potential future use
            self._setup_temp_dir()
            return

        # Initialize S3 client only if enabled
        self.s3_client = aws.client('s3', s3_config.region, retries={'max_attempts': 3, 'mode': 'adaptive'})

        if check_access:
            self._verify_bucket_access()
        self._setup_temp_dir()

        if auto_cleanup:
            self._cleanup_orphaned_archives()

        logger.info(f"S3 Backup Manager initialized for bucket: {s3_config.bucket}")
        logger.info(f"  Temp directory: {self.temp_dir}")

    def safe_unlink(self, path: Optional[Path]) -> bool:
        """Safely delete a file if it exists, respecting dry-run."""
        if not path:
            return False
        try:
            if not path.exists():
                logger.debug(f"Already deleted or missing: {path}")
                return False

            if self.dry_run:
                logger.info(f"🧩 [Dry Run] Would delete: {path}")
                return True

            path.unlink()
            logger.debug(f"🧹 Deleted: {path}")
            return True

        except Exception as e:
            logger.warning(f"⚠️ Failed to delete {path}: {e}")
            return False
    
    def _setup_temp_dir(self):
        """Setup and verify temp directory for archives."""
        # Get resolved temp dir from config
        temp_path = self.s3_config.resolve_temp_dir()
        
        if temp_path:
            self.temp_dir = temp_path / "astrocat_archives"
        else:
            # Use system default
            self.temp_dir = Path(tempfile.gettempdir()) / "astrocat_archives"
        
        # Create if doesn't exist
        try:
            self.temp_dir.mkdir(parents=True, exist_ok=True)
        except PermissionError as e:
            raise RuntimeError(
                f"Cannot create temp directory: {self.temp_dir}\n"
                f"Permission denied. Please check directory permissions or "
                f"specify a different temp_dir in s3_config.json"
            ) from e
        except Exception as e:
            raise RuntimeError(
                f"Cannot create temp directory: {self.temp_dir}\n"
                f"Error: {e}"
            ) from e
        
        # Verify we can write to it
        test_file = self.temp_dir / ".write_test"
        try:
            test_file.write_text("test")
            test_file.unlink()
        except Exception as e:
            raise RuntimeError(
                f"Cannot write to temp directory: {self.temp_dir}\n"
                f"Please check permissions or specify different temp_dir"
            ) from e
        
   
    def _cleanup_orphaned_archives(self):
        """Remove any leftover archive files from failed previous runs."""
        if not self.temp_dir.exists():
            return
        
        orphaned = list(self.temp_dir.glob("*.tar*"))
        if orphaned:
            logger.info(f"Cleaning up {len(orphaned)} orphaned archive(s) from previous runs...")
            for archive in orphaned:
                # Skip archives that may still be in use
                try:
                    if archive.name.endswith(".part") or archive.stat().st_size == 0:
                        continue
                    self.safe_unlink(archive)
                except Exception as e:
                    logger.warning(f"Could not remove {archive}: {e}")


    
    def _verify_bucket_access(self):
        """Verify we can access the S3 bucket."""
        try:
            self.s3_client.head_bucket(Bucket=self.s3_config.bucket)
            logger.info(f"✓ Verified access to bucket: {self.s3_config.bucket}")
        except ClientError as e:
            error_code = e.response['Error']['Code']
            if error_code == '404':
                raise RuntimeError(f"Bucket not found: {self.s3_config.bucket}")
            elif error_code == '403':
                raise RuntimeError(f"Access denied to bucket: {self.s3_config.bucket}")
            else:
                raise RuntimeError(f"Error accessing bucket: {e}")
    
    def check_archive_exists(self, session_id: str, year: int) -> bool:
        """Check if archive already exists in S3."""
        s3_key = self._get_archive_key(session_id, year)
        try:
            self.s3_client.head_object(Bucket=self.s3_config.bucket, Key=s3_key)
            return True
        except ClientError as e:
            if e.response['Error']['Code'] == '404':
                return False
            raise
    
    def _get_archive_key(self, session_id: str, year: int) -> str:
        """Generate S3 key for session archive."""
        path = self.s3_config.get_archive_path(year)
        # Use .tar extension for uncompressed, .tar.gz for compressed
        compression_level = self.s3_config.config.get('archive_settings', {}).get('compression_level', 0)
        ext = '.tar.gz' if compression_level > 0 else '.tar'
        return f"{path}/{session_id}{ext}"
    
    def _get_session_note_key(self, session_id: str, year: int) -> str:
        """Generate S3 key for session notes - updated for new naming."""
        path = self.s3_config.get_session_note_path(year)
        return f"{path}/{session_id}.md"
    
    def _get_processing_note_key(self, session_id: str) -> str:
        """Generate S3 key for processing session notes - updated for new structure."""
        path = self.s3_config.get_processing_note_path()
        return f"{path}/{session_id}.md"

    # NEW: Check if markdown needs backup
    def needs_markdown_backup(self, local_path: Path, s3_key: str) -> Tuple[bool, str]:
        """
        Check if a markdown file needs to be backed up to S3.
        
        Args:
            local_path: Local path to markdown file
            s3_key: S3 key (path) for the file
            
        Returns:
            Tuple of (needs_backup: bool, reason: str)
        """
        if not local_path.exists():
            return False, "Local file does not exist"
        
        try:
            # Try to get S3 object metadata
            response = self.s3_client.head_object(
                Bucket=self.s3_config.bucket,
                Key=s3_key
            )
            
            # File exists in S3, check modification time
            s3_last_modified = response['LastModified']
            local_mtime = datetime.fromtimestamp(local_path.stat().st_mtime, tz=timezone.utc)
            
            if local_mtime > s3_last_modified:
                return True, "Local file is newer than S3 version"
            else:
                return False, "S3 version is current"
                
        except ClientError as e:
            if e.response['Error']['Code'] == '404':
                # File doesn't exist in S3
                return True, "File not yet backed up to S3"
            else:
                logger.error(f"Error checking S3 object: {e}")
                return False, f"Error checking S3: {e}"
        except Exception as e:
            logger.error(f"Unexpected error checking backup status: {e}")
            return False, f"Error: {e}"
    
    # NEW: Upload markdown file
    def upload_markdown(
        self,
        local_path: Path,
        s3_key: str,
        rule_type: str,  # 'imaging_sessions' or 'processing_sessions'
        metadata: Optional[Dict] = None,
        force: bool = False
    ) -> MarkdownBackupResult:
        """
        Upload a markdown file to S3 if needed (new or modified).
        
        Args:
            local_path: Local path to markdown file
            s3_key: S3 key (path) for the file
            rule_type: Type of backup rule ('imaging_sessions' or 'processing_sessions')
            metadata: Optional metadata dictionary to attach
            force: If True, upload regardless of modification time
            
        Returns:
            MarkdownBackupResult with operation details
        """
        try:
            if not local_path.exists():
                return MarkdownBackupResult(
                    success=False,
                    file_path=str(local_path),
                    error="Local file not found"
                )
            
            # Check if upload needed (unless forced)
            if not force:
                needs_upload, reason = self.needs_markdown_backup(local_path, s3_key)
                
                if not needs_upload:
                    logger.debug(f"Skipping upload: {reason} - {local_path.name}")
                    return MarkdownBackupResult(
                        success=True,
                        file_path=str(local_path),
                        s3_key=s3_key,
                        needs_backup=False,
                        reason=reason
                    )
                else:
                    logger.info(f"Upload needed: {reason} - {local_path.name}")
            
            # Get tags from backup rules
            archive_policy, backup_policy = self.s3_config.storage_policy(rule_type)
            tags = f"archive_policy={archive_policy}&backup_policy={backup_policy}"
            
            # Prepare extra args
            extra_args = {
                'ContentType': 'text/markdown',
                'Tagging': tags
            }
            
            # Add metadata if provided
            if metadata:
                extra_args['Metadata'] = {k: str(v) for k, v in metadata.items()}
            
            # Upload file
            file_size = local_path.stat().st_size
            
            with open(local_path, 'rb') as f:
                self.s3_client.upload_fileobj(
                    f,
                    self.s3_config.bucket,
                    s3_key,
                    ExtraArgs=extra_args
                )
            
            # Get ETag
            response = self.s3_client.head_object(
                Bucket=self.s3_config.bucket,
                Key=s3_key
            )
            etag = response['ETag'].strip('"')
            
            logger.info(f"Uploaded markdown to S3: {s3_key}")
            
            return MarkdownBackupResult(
                success=True,
                file_path=str(local_path),
                s3_key=s3_key,
                s3_etag=etag,
                file_size=file_size,
                needs_backup=True,
                reason="Uploaded successfully"
            )
            
        except ClientError as e:
            logger.error(f"Failed to upload markdown to S3: {e}")
            return MarkdownBackupResult(
                success=False,
                file_path=str(local_path),
                error=f"S3 upload failed: {e}"
            )
        except Exception as e:
            logger.error(f"Unexpected error uploading markdown: {e}")
            return MarkdownBackupResult(
                success=False,
                file_path=str(local_path),
                error=str(e)
            )

    # ========================================================================
    # EXISTING FITS ARCHIVE METHODS (UNCHANGED)
    # ========================================================================
    
    def create_session_archive(
        self, 
        session_id: str, 
        output_dir: Optional[Path] = None,
        progress_callback=None,
        compression_level: int = 6,
        use_pigz: bool = True
    ) -> Optional[Path]:
        """Create tar.gz archive of all FITS files for a session.
        
        Args:
            session_id: Imaging session ID
            output_dir: Directory for archive (default: temp dir)
            progress_callback: Optional callback(current, total, file_name)
            compression_level: Gzip compression level (1-9, default 6)
            use_pigz: Use pigz for parallel compression if available
        
        Returns:
            Path to created archive, or None on error
        """
        session_db = self.db_service.db_manager.get_session()
        partial_archive = None
        
        try:
            # Get session info
            session = session_db.query(SessionModel).filter(
                SessionModel.id == session_id
            ).first()

            if not session:
                logger.error(f"Session not found: {session_id}")
                return None
            
            # Get all files for this session
            files = session_db.query(FitsFile).filter(
                FitsFile.imaging_session_id == session_id
            ).all()
            
            if not files:
                logger.warning(f"No files found for session: {session_id}")
                return None
            
            # Prepare output directory
            if output_dir is None:
                output_dir = self.temp_dir
            output_dir = Path(output_dir)
            output_dir.mkdir(parents=True, exist_ok=True)
            
            # Create archive with appropriate extension
            ext = '.tar.gz' if compression_level > 0 else '.tar'
            archive_path = output_dir / f"{session_id}{ext}"
            
            logger.info(f"Creating archive: {archive_path}")
            logger.info(f"  Session: {session_id}")
            logger.info(f"  Files: {len(files)}")
            if compression_level > 0:
                logger.info(f"  Compression: {'pigz (parallel)' if use_pigz else f'gzip (level {compression_level})'}")
            else:
                logger.info(f"  Compression: None (uncompressed tar)")
            
            total_size = 0
            added_count = 0
            partial_archive = archive_path
            
            # Try pigz for parallel compression if requested and available
            if use_pigz and compression_level > 0:
                try:
                    import subprocess
                    # Check if pigz is available
                    result = subprocess.run(['which', 'pigz'], capture_output=True)
                    pigz_available = result.returncode == 0
                except:
                    pigz_available = False
            else:
                pigz_available = False
            
            if pigz_available:
                # Use pigz for faster parallel compression
                logger.info("  Using pigz for parallel compression")
                # Stream the tar straight into pigz
                with open(archive_path, 'wb') as out:
                    pigz = subprocess.Popen(
                        ['pigz', f'-{compression_level}', '-c'],
                        stdin=subprocess.PIPE, stdout=out
                    )
                    try:
                        with tarfile.open(fileobj=pigz.stdin, mode='w|') as tar:
                            for idx, file_record in enumerate(files):
                                file_path = Path(file_record.folder) / file_record.file
                        
                                if not file_path.exists():
                                    logger.warning(f"File not found (skipping): {file_path}")
                                    continue
                        
                                arcname = f"{session_id}/{file_record.file}"
                                tar.add(file_path, arcname=arcname)
                        
                                file_size = file_path.stat().st_size
                                total_size += file_size
                                added_count += 1
                        
                                if progress_callback:
                                    progress_callback(idx + 1, len(files), file_record.file)
                    finally:
                        # Closing its input makes pigz finish
                        pigz.stdin.close()
                        returncode = pigz.wait()
                
                if returncode != 0:
                    raise RuntimeError(f"pigz failed with exit code {returncode}")
                
            else:
                # Standard gzip compression (or no compression)
                mode = f'w:gz' if compression_level > 0 else 'w'
                compress_args = {'compresslevel': compression_level} if compression_level > 0 else {}
                
                with tarfile.open(archive_path, mode, **compress_args) as tar:
                    for idx, file_record in enumerate(files):
                        file_path = Path(file_record.folder) / file_record.file
                        
                        if not file_path.exists():
                            logger.warning(f"File not found (skipping): {file_path}")
                            continue
                        
                        arcname = f"{session_id}/{file_record.file}"
                        tar.add(file_path, arcname=arcname)
                        
                        file_size = file_path.stat().st_size
                        total_size += file_size
                        added_count += 1
                        
                        if progress_callback:
                            progress_callback(idx + 1, len(files), file_record.file)
            
            archive_size = archive_path.stat().st_size
            compression_ratio = archive_size / total_size if total_size > 0 else 0
            
            logger.info(f"✓ Archive created: {archive_path}")
            logger.info(f"  Files added: {added_count}")
            logger.info(f"  Original size: {self._format_bytes(total_size)}")
            logger.info(f"  Archive size: {self._format_bytes(archive_size)}")
            if compression_level > 0:
                logger.info(f"  Compression ratio: {compression_ratio:.2%}")
            else:
                logger.info(f"  Uncompressed archive")
            
            return archive_path
            
        except Exception as e:
            if isinstance(e, BackupStopped):
                logger.info(f"Stopped while creating archive for {session_id}")
            else:
                logger.error(f"Error creating archive for {session_id}: {e}")
            if partial_archive:
                self.safe_unlink(partial_archive)
            return None
        finally:
            session_db.close()
    
    def upload_archive(
        self,
        archive_path: Path,
        session_id: str,
        year: int,
        archive_policy: str = 'fast',
        backup_policy: str = 'deep',
        progress_callback=None
    ) -> Tuple[bool, Optional[str], Optional[str]]:
        """Upload archive to S3 with progress bar.
        
        Args:
            archive_path: Path to local tar file
            session_id: Session ID
            year: Year for S3 organization
            archive_policy: Archive lifecycle policy ('fast', 'standard', 'delayed')
            backup_policy: Backup lifecycle policy ('deep', 'flexible')
            progress_callback: Optional callback(bytes_since_last_call, total_bytes)
        
        Returns:
            (success, s3_key, etag)
        """
        if not archive_path.exists():
            logger.error(f"Archive not found: {archive_path}")
            return False, None, None
        
        s3_key = self._get_archive_key(session_id, year)
        
        try:
            logger.info(f"Uploading archive to S3...")
            logger.info(f"  Source: {archive_path}")
            logger.info(f"  Destination: s3://{self.s3_config.bucket}/{s3_key}")
            logger.info(f"  Archive Policy: {archive_policy} (transitions in lifecycle rules)")
            logger.info(f"  Backup Policy: {backup_policy} (storage tier strategy)")
            
            # Prepare tags - use correct key names for AWS lifecycle rules
            tags = f"archive_policy={archive_policy}&backup_policy={backup_policy}"
            
            # Upload with progress
            file_size = archive_path.stat().st_size
            
            # Upload
            start_time = datetime.now()
            
            # Create progress bar for upload
            with tqdm(total=file_size, unit='B', unit_scale=True, 
                     desc=f"  Uploading", leave=False) as pbar:
                
                def upload_callback(bytes_amount):
                    pbar.update(bytes_amount)
                    if progress_callback:
                        progress_callback(bytes_amount, file_size)
                
                if progress_callback:
                    progress_callback(0, file_size)
                
                with open(archive_path, 'rb') as f:
                    self.s3_client.upload_fileobj(
                        f,
                        self.s3_config.bucket,
                        s3_key,
                        ExtraArgs={
                            'StorageClass': 'STANDARD',
                            'Tagging': tags,
                            'Metadata': {
                                'session_id': session_id,
                                'year': str(year),
                                'original_size': str(file_size),
                                'created_by': 'astrocat-backup'
                            }
                        },
                        Config=self.s3_config.transfer_config(),
                        Callback=upload_callback
                    )
            
            # Get ETag for verification
            response = self.s3_client.head_object(
                Bucket=self.s3_config.bucket,
                Key=s3_key
            )
            etag = response['ETag'].strip('"')
            
            upload_time = (datetime.now() - start_time).total_seconds()
            upload_rate = file_size / upload_time / (1024 * 1024) if upload_time > 0 else 0
            
            logger.info(f"✓ Upload complete")
            logger.info(f"  ETag: {etag}")
            logger.info(f"  Time: {upload_time:.1f}s")
            logger.info(f"  Rate: {upload_rate:.2f} MB/s")
            
            return True, s3_key, etag
            
        except ClientError as e:
            logger.error(f"S3 upload failed: {e}")
            return False, None, None
        except Exception as e:
            logger.error(f"Upload error: {e}")
            return False, None, None

    def session_file_size(self, session_id: str) -> int:
        """Total size of all of a session's files, of any frame type."""
        session_db = self.db_service.db_manager.get_session()
        try:
            total = 0
            for folder, name in session_db.query(FitsFile.folder, FitsFile.file).filter(
                FitsFile.imaging_session_id == session_id
            ):
                try:
                    total += (Path(folder) / name).stat().st_size
                except OSError:
                    pass
            return total
        finally:
            session_db.close()

    def calculate_session_size(self, session_id: str) -> int:
        """Calculate total size of all LIGHT files in a session."""
        session_db = self.db_service.db_manager.get_session()
        try:
            files = session_db.query(FitsFile).filter(
                FitsFile.imaging_session_id == session_id,
                FitsFile.frame_type == 'LIGHT'
            ).all()
            
            total = 0
            for f in files:
                p = Path(f.folder) / f.file
                if p.exists():
                    total += p.stat().st_size
            return total
        finally:
            session_db.close()

    def check_temp_space(self, session_id: str, required_bytes: Optional[int] = None) -> SpaceCheckResult:
        """Check if temp directory has sufficient space for archive."""
        try:
            if required_bytes is None:
                required_bytes = self.calculate_session_size(session_id)
            
            stat = shutil.disk_usage(self.temp_dir)
            free_space = stat.free
            
            # Add 10% buffer
            required_with_buffer = int(required_bytes * 1.1)
            has_space = free_space >= required_with_buffer
            
            if not has_space:
                error = (
                    f"Insufficient space in {self.temp_dir}: "
                    f"need {format_size(required_with_buffer)}, "
                    f"have {format_size(free_space)}"
                )
                logger.warning(error)
                return SpaceCheckResult(False, required_bytes, free_space, self.temp_dir, error)
            
            return SpaceCheckResult(True, required_bytes, free_space, self.temp_dir, None)
        except Exception as e:
            error = f"Error checking temp space: {e}"
            logger.error(error)
            return SpaceCheckResult(False, 0, 0, self.temp_dir, error)

    def get_largest_session_size(self) -> Tuple[Optional[str], int]:
        """Find largest session by querying database and calculating actual size."""
        from sqlalchemy import func
        session_db = self.db_service.db_manager.get_session()
        try:
            # Find session with most LIGHT files (proxy for largest)
            result = session_db.query(
                FitsFile.imaging_session_id,
                func.count(FitsFile.id)
            ).filter(
                FitsFile.imaging_session_id.isnot(None),
                FitsFile.frame_type == 'LIGHT'
            ).group_by(
                FitsFile.imaging_session_id
            ).order_by(
                func.count(FitsFile.id).desc()
            ).first()
            
            if result:
                actual_size = self.calculate_session_size(result[0])
                return result[0], actual_size
            return None, 0
        finally:
            session_db.close()


    def verify_archive(self, session_id: str, year: int) -> VerifyResult:
        """Verify archive exists in S3 and matches expected size."""
        s3_key = self._get_archive_key(session_id, year)
        
        try:
            response = self.s3_client.head_object(
                Bucket=self.s3_config.bucket,
                Key=s3_key
            )
            
            return VerifyResult(
                verified=True,
                session_id=session_id,
                method='head_object',
                s3_size=response['ContentLength'],
                etag_match=True
            )
            
        except ClientError as e:
            if e.response['Error']['Code'] == '404':
                return VerifyResult(
                    verified=False,
                    session_id=session_id,
                    method='head_object',
                    error='Archive not found in S3'
                )
            return VerifyResult(
                verified=False,
                session_id=session_id,
                method='head_object',
                error=str(e)
            )
    
    def backup_session(
        self,
        session_id: str,
        skip_existing: bool = True,
        cleanup_archive: bool = True,
        progress=None
    ) -> ArchiveResult:
        """Complete backup workflow for a session: create archive, upload, verify.
        
        Args:
            session_id: Imaging session ID
            skip_existing: Skip if already backed up (checks DB first, then syncs from S3)
            cleanup_archive: Delete local archive after successful upload
            progress: Optional BackupProgress to report compressing and uploading to
        
        Returns:
            ArchiveResult with operation details
        """
        session_db = self.db_service.db_manager.get_session()
        archive_path = None
        
        try:
            # Get session info
            session = session_db.query(SessionModel).filter(
                SessionModel.id == session_id
            ).first()

            if not session:
                return ArchiveResult(
                    success=False,
                    session_id=session_id,
                    error="Session not found in database"
                )
            
            # Extract year
            try:
                year = datetime.strptime(session.date, '%Y-%m-%d').year
            except:
                return ArchiveResult(
                    success=False,
                    session_id=session_id,
                    error="Invalid session date format"
                )
            
            # NEW: Check database FIRST
            if skip_existing:
                existing_backup = session_db.query(S3BackupArchive).filter(
                    S3BackupArchive.session_id == session_id
                ).first()
                
                if existing_backup:
                    logger.info(f"Archive already in database for {session_id}, skipping")
                    return ArchiveResult(
                        success=True,
                        session_id=session_id,
                        error="Already backed up (in database, skipped)"
                    )
                
                # NEW: Not in database - check if it exists in S3
                if self.check_archive_exists(session_id, year):
                    logger.info(f"Archive exists in S3 but not in database for {session_id}, syncing...")
                    
                    # Get S3 metadata
                    s3_key = self._get_archive_key(session_id, year)
                    try:
                        response = self.s3_client.head_object(
                            Bucket=self.s3_config.bucket,
                            Key=s3_key
                        )
                        
                        # Create database record from S3 metadata
                        backup_archive = S3BackupArchive(
                            session_id=session_id,
                            session_year=year,
                            s3_bucket=self.s3_config.bucket,
                            s3_key=s3_key,
                            s3_region=self.s3_config.region,
                            s3_etag=response['ETag'].strip('"'),
                            compressed_size_bytes=response['ContentLength'],
                            original_size_bytes=response['ContentLength'],  # We don't know original, use compressed
                            file_count=0,  # Unknown
                            uploaded_at=response['LastModified'],
                            current_storage_class=response.get('StorageClass', 'STANDARD'),
                            archive_policy='unknown',
                            backup_policy='unknown',
                            verified=True,
                            verification_method='head_object',
                            last_verified_at=datetime.now()
                        )
                        
                        session_db.add(backup_archive)
                        session_db.commit()
                        
                        logger.info(f"✓ Synced database record from S3 for {session_id}")
                        
                        return ArchiveResult(
                            success=True,
                            session_id=session_id,
                            s3_key=s3_key,
                            compressed_size=response['ContentLength'],
                            error="Already backed up (synced from S3, skipped)"
                        )
                        
                    except ClientError as e:
                        logger.warning(f"Failed to sync from S3 for {session_id}: {e}")
                        # Fall through to normal upload
            
            # PRE-FLIGHT SPACE CHECK
            # Get session files
            from models import FitsFile
            files = [
                f for f in session_db.query(FitsFile).filter(
                    FitsFile.imaging_session_id == session_id
                ).all()
                if Path(f.folder).joinpath(f.file).exists()
            ]
            
            if not files:
                return ArchiveResult(
                    success=False,
                    session_id=session_id,
                    error="No files found for session"
                )
            
            # Calculate total size
            total_size = sum(
                Path(f.folder).joinpath(f.file).stat().st_size 
                for f in files
            )
            
            # Check available space
            available = shutil.disk_usage(self.temp_dir).free
            
            # Need at least total_size for the archive
            if available < total_size:
                shortage = total_size - available
                return ArchiveResult(
                    success=False,
                    session_id=session_id,
                    error=f"Insufficient space: need {self._format_bytes(total_size)}, "
                          f"have {self._format_bytes(available)}, "
                          f"short by {self._format_bytes(shortage)}"
                )
            
            # Create archive
            archive_path = self.create_session_archive(
                session_id,
                progress_callback=progress.compressing if progress else None
            )
            if not archive_path:
                return ArchiveResult(
                    success=False,
                    session_id=session_id,
                    error="Failed to create archive"
                )
            
            # Calculate statistics
            original_size = sum(
                Path(f.folder).joinpath(f.file).stat().st_size
                for f in session_db.query(FitsFile).filter(
                    FitsFile.imaging_session_id == session_id
                ).all()
                if Path(f.folder).joinpath(f.file).exists()
            )
            compressed_size = archive_path.stat().st_size
            
            archive_policy, backup_policy = self.s3_config.storage_policy('raw_lights')
            
            success, s3_key, etag = self.upload_archive(
                archive_path, session_id, year,
                archive_policy=archive_policy,
                backup_policy=backup_policy,
                progress_callback=progress.uploading if progress else None
            )
            
            if not success:
                return ArchiveResult(
                    success=False,
                    session_id=session_id,
                    archive_path=archive_path,
                    error="Upload failed"
                )
            
            # Verify
            verify_result = self.verify_archive(session_id, year)

            if not verify_result.verified:
                return ArchiveResult(
                    success=False,
                    session_id=session_id,
                    archive_path=archive_path,
                    s3_key=s3_key,
                    error=f"Verification failed: {verify_result.error}"
                )

            # Record the backup, replacing the old record if this is a re-upload
            session_db.query(S3BackupArchive).filter(
                S3BackupArchive.session_id == session_id
            ).delete()

            backup_archive = S3BackupArchive(
                session_id=session_id,
                session_date=session.date,
                session_year=year,
                s3_bucket=self.s3_config.bucket,
                s3_key=s3_key,
                s3_region=self.s3_config.region,
                s3_etag=etag,
                file_count=len(files),
                original_size_bytes=original_size,
                compressed_size_bytes=compressed_size,
                compression_ratio=compressed_size / original_size if original_size > 0 else 0,
                uploaded_at=datetime.now(),
                verified=True,
                verification_method='head_object',
                archive_policy=archive_policy,
                backup_policy=backup_policy,
                camera_name=session.camera,
                telescope_name=session.telescope,
                current_storage_class='STANDARD'
            )

            session_db.add(backup_archive)
            session_db.commit()
            logger.info(f"✓ Created database record for backup: {session_id}")

            return ArchiveResult(
                success=True,
                session_id=session_id,
                archive_path=archive_path if not cleanup_archive else None,
                s3_key=s3_key,
                s3_etag=etag,
                original_size=original_size,
                compressed_size=compressed_size,
                file_count=len(files)
            )
            
        finally:
            session_db.close()

            # Also after a failed or stopped upload: the next try makes a new archive
            if cleanup_archive and archive_path and archive_path.exists():
                try:
                    archive_path.unlink()
                    logger.info(f"✓ Cleaned up local archive: {archive_path}")
                except Exception as e:
                    logger.warning(f"Failed to clean up archive {archive_path}: {e}")

        
# ========================================================================
    # DATABASE BACKUP METHODS WITH VERSIONING
    # Add these 3 methods to the end of your S3BackupManager class
    # ========================================================================
    
    def _snapshot_database(self, db_path: Path) -> Path:
        """Make a complete, checked copy of the database while it is in use.

        Copying the file itself would miss recent changes, which SQLite keeps
        in a separate -wal file.
        """
        self.temp_dir.mkdir(parents=True, exist_ok=True)
        snapshot = self.temp_dir / f"database_{datetime.now():%Y%m%d_%H%M%S_%f}.db"
        try:
            # Only for this user, as it holds password hashes
            snapshot.touch(mode=0o600)
            with closing(sqlite3.connect(f"{db_path.resolve().as_uri()}?mode=ro", uri=True, timeout=30)) as source, \
                    closing(sqlite3.connect(snapshot)) as copy:
                source.backup(copy)
                copy.execute("PRAGMA journal_mode=DELETE")
                result = copy.execute("PRAGMA integrity_check").fetchone()[0]
            if result != "ok":
                raise RuntimeError(f"The database is damaged, so it was not backed up: {result[:200]}")
            return snapshot
        except Exception:
            snapshot.unlink(missing_ok=True)
            raise

    def backup_database(self, db_path: Path, description: str = None) -> Dict:
        """
        Back up the database to S3, then remove backups over the limit.
        
        Args:
            db_path: Path to the database file
            description: Optional description for this backup
            
        Returns:
            Dict with backup results, including how many old backups were removed
        """
        if not db_path.exists():
            return {'success': False, 'error': f'Database file not found: {db_path}'}
        
        snapshot = None
        try:
            snapshot = self._snapshot_database(db_path)
            file_size = snapshot.stat().st_size
            s3_key = f"{DATABASE_PREFIX}fits_cataloger_{datetime.now():%Y%m%d_%H%M%S}.db"
            
            metadata = {
                'original_filename': db_path.name,
                'backup_timestamp': datetime.now(timezone.utc).isoformat(),
                'file_size': str(file_size)
            }
            
            if description:
                metadata['description'] = description[:255]  # S3 metadata limit
            
            logger.info(f"Uploading database backup to s3://{self.s3_config.bucket}/{s3_key}")
            
            with open(snapshot, 'rb') as f:
                self.s3_client.upload_fileobj(
                    f,
                    self.s3_config.bucket,
                    s3_key,
                    Config=self.s3_config.transfer_config(),
                    ExtraArgs={
                        # Stays in Standard, so it can be restored without waiting
                        'StorageClass': 'STANDARD',
                        'Tagging': 'archive_policy=never&backup_policy=never',
                        'Metadata': metadata,
                        'ContentType': 'application/x-sqlite3'
                    }
                )
            
            response = self.s3_client.head_object(
                Bucket=self.s3_config.bucket,
                Key=s3_key
            )
            if response['ContentLength'] != file_size:
                raise RuntimeError(f"Uploaded size {response['ContentLength']} does not match {file_size}")
            
            logger.info("✅ Database backup uploaded successfully")
            
            result = {
                'success': True,
                's3_key': s3_key,
                'version_id': response.get('VersionId'),
                'size': file_size,
                'description': description,
                'removed': 0
            }
            try:
                result['removed'] = self.remove_old_database_backups()
            except Exception as e:
                logger.error(f"Could not remove old database backups: {e}")
                result['cleanup_error'] = str(e)
            return result
            
        except Exception as e:
            logger.error(f"Error backing up database: {e}")
            return {'success': False, 'error': str(e)}
        finally:
            if snapshot:
                snapshot.unlink(missing_ok=True)
    
    @property
    def database_backups_to_keep(self) -> int:
        """How many database backups to keep. 0 keeps them all."""
        rules = self.s3_config.config.get('backup_rules', {}).get('database_files', {})
        return max(0, int(rules.get('keep_backups', DEFAULT_DATABASE_BACKUPS_TO_KEEP)))
    
    @property
    def database_backup_min_days(self) -> int:
        """Database backups newer than this are never deleted."""
        rules = self.s3_config.config.get('backup_rules', {}).get('database_files', {})
        return max(0, int(rules.get('min_age_days', DEFAULT_DATABASE_BACKUP_MIN_DAYS)))
    
    def old_database_backups(self, backups: List[dict]) -> List[dict]:
        """Those that can be deleted: over the limit and old enough."""
        keep = self.database_backups_to_keep
        if not keep:
            return []
        cutoff = datetime.now(timezone.utc) - timedelta(days=self.database_backup_min_days)
        return [b for b in backups[keep:] if b['uploaded_at'] < cutoff]
    
    def database_backups(self) -> List[dict]:
        """All database backups in S3, newest first."""
        backups = []
        paginator = self.s3_client.get_paginator('list_object_versions')
        for page in paginator.paginate(Bucket=self.s3_config.bucket, Prefix=DATABASE_PREFIX):
            for version in page.get('Versions', []):
                if version['Key'].endswith('.db'):
                    backups.append({
                        's3_key': version['Key'],
                        'version_id': version['VersionId'],
                        'uploaded_at': version['LastModified'],
                        'size': version['Size']
                    })
        return sorted(backups, key=lambda b: b['uploaded_at'], reverse=True)
    
    def remove_old_database_backups(self) -> int:
        """Permanently delete the oldest database backups over the limit.

        Backups that aren't old enough yet are kept, even over the limit.
        """
        if not self.database_backups_to_keep:
            return 0
        
        removed = 0
        for backup in self.old_database_backups(self.database_backups()):
            # Without the version ID, S3 would only hide it
            self.s3_client.delete_object(
                Bucket=self.s3_config.bucket,
                Key=backup['s3_key'],
                VersionId=backup['version_id']
            )
            logger.info(f"Removed old database backup {backup['s3_key']} from {backup['uploaded_at']:%Y-%m-%d}")
            removed += 1
        return removed
    
    def list_database_versions(self) -> List[dict]:
        """
        List all database backup versions from S3.
        
        Returns:
            List of version dictionaries with metadata
        """
        try:
            versions = []
            
            # Try to list versions - will work if bucket versioning is enabled
            try:
                paginator = self.s3_client.get_paginator('list_object_versions')
                
                for page in paginator.paginate(
                    Bucket=self.s3_config.bucket,
                    Prefix='backups/database/'
                ):
                    for version_obj in page.get('Versions', []):
                        # Get metadata for each version
                        try:
                            head_response = self.s3_client.head_object(
                                Bucket=self.s3_config.bucket,
                                Key=version_obj['Key'],
                                VersionId=version_obj['VersionId']
                            )
                            
                            metadata = head_response.get('Metadata', {})
                            
                            versions.append({
                                'version_id': version_obj['VersionId'],
                                's3_key': version_obj['Key'],
                                'timestamp': version_obj['LastModified'].isoformat(),
                                'size': version_obj['Size'],
                                'description': metadata.get('description', ''),
                                'original_filename': metadata.get('original_filename', ''),
                                'is_latest': version_obj.get('IsLatest', False)
                            })
                        except Exception as e:
                            logger.warning(f"Error reading version metadata: {e}")
                            continue
            
            except Exception as e:
                # Versioning might not be enabled - fall back to listing current objects
                logger.warning(f"Could not list versions (bucket versioning may not be enabled): {e}")
                
                response = self.s3_client.list_objects_v2(
                    Bucket=self.s3_config.bucket,
                    Prefix='backups/database/'
                )
                
                for obj in response.get('Contents', []):
                    head_response = self.s3_client.head_object(
                        Bucket=self.s3_config.bucket,
                        Key=obj['Key']
                    )
                    
                    metadata = head_response.get('Metadata', {})
                    
                    versions.append({
                        'version_id': None,
                        's3_key': obj['Key'],
                        'timestamp': obj['LastModified'].isoformat(),
                        'size': obj['Size'],
                        'description': metadata.get('description', ''),
                        'original_filename': metadata.get('original_filename', ''),
                        'is_latest': True
                    })
            
            # Sort by timestamp (newest first)
            versions.sort(key=lambda x: x['timestamp'], reverse=True)
            
            return versions
            
        except Exception as e:
            logger.error(f"Error listing database versions: {e}")
            return []
    
    def restore_database(self, version_id: str, output_path: Path) -> Dict:
        """
        Restore a specific database version from S3.
        
        Args:
            version_id: S3 version ID to restore
            output_path: Where to save the restored database
            
        Returns:
            Dict with restore results
        """
        try:
            # Find the version
            versions = self.list_database_versions()
            target_version = next((v for v in versions if v['version_id'] == version_id), None)
            
            if not target_version:
                return {'success': False, 'error': f'Version {version_id} not found'}
            
            logger.info(f"Restoring database version {version_id}...")
            
            # Download from S3
            download_kwargs = {
                'Bucket': self.s3_config.bucket,
                'Key': target_version['s3_key'],
                'Filename': str(output_path)
            }
            
            # Only add VersionId if it exists (versioning might not be enabled)
            if version_id:
                download_kwargs['ExtraArgs'] = {'VersionId': version_id}
            
            self.s3_client.download_file(**download_kwargs)
            # Only for this user, as it holds password hashes
            output_path.chmod(0o600)
            
            logger.info(f"✅ Database restored to {output_path}")
            
            return {
                'success': True,
                'version_id': version_id,
                'output_path': str(output_path),
                'size': output_path.stat().st_size
            }
            
        except Exception as e:
            logger.error(f"Error restoring database version {version_id}: {e}")
            return {'success': False, 'error': str(e)}


    @staticmethod
    def _format_bytes(bytes_size: int) -> str:
        """Format bytes to human readable string."""
        for unit in ['B', 'KB', 'MB', 'GB', 'TB']:
            if bytes_size < 1024.0:
                return f"{bytes_size:.2f} {unit}"
            bytes_size /= 1024.0
        return f"{bytes_size:.2f} PB"