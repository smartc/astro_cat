"""
Standalone FastAPI web application for S3 backup management.
Runs on port 8083, designed to be embedded in main app via iframe.
"""

import asyncio
import logging
import sys
from collections import defaultdict
from pathlib import Path
from datetime import datetime, timedelta
from typing import Dict, List, Optional
from urllib.parse import urlsplit
import json

from botocore.exceptions import BotoCoreError, ClientError
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import HTMLResponse, PlainTextResponse
from pydantic import BaseModel, Field, SecretStr

# Add parent directory to path
sys.path.append(str(Path(__file__).parent.parent))

from config import load_config
# Import all models from main models.py
from models import DatabaseManager, DatabaseService, ImagingSession as SessionModel, ProcessedFile
from s3_backup import aws, bucket_setup
from s3_backup.health import run_checks, set_warn_intermediate
from s3_backup.manager import DEFAULT_STORAGE, S3BackupManager, S3BackupConfig
from s3_backup.pricing import (
    DEFAULT_RATES,
    annual_cost as yearly_cost,
    configured_rates,
    get_aws_prices,
    get_storage_prices,
    price_sources,
    save_own_prices,
    uses_own_prices,
)
from s3_backup.progress import BackupProgress, BackupStopped
from s3_backup.restore import RestoreManager
from s3_backup.validation import (
    BackupValidator, backed_up_since, ignored_sessions, save_log, save_result, saved_logs, set_ignored
)
from processed_catalog import ProcessedFileCataloger
from s3_backup.processing_file_backup import ProcessingSessionFileBackup
from s3_backup.models import Base as BackupBase, S3BackupArchive, S3BackupSessionNote, S3BackupProcessingSession, S3BackupProcessedFileRecord, S3BackupProcessingSessionSummary

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# Held while the settings change
settings_lock = asyncio.Lock()

# Initialize app
app = FastAPI(title="S3 Backup Manager", version="1.0.0")

# Global services
backup_manager: Optional[S3BackupManager] = None
processing_file_backup: Optional[ProcessingSessionFileBackup] = None
db_manager: Optional[DatabaseManager] = None
db_service: Optional[DatabaseService] = None

# Global cache
storage_cache = {
    "data": None,
    "last_updated": None
}
CACHE_FILE = Path("storage_categories_cache.json")

def load_cache():
    """Load cache from disk on startup."""
    global storage_cache
    try:
        if CACHE_FILE.exists():
            with open(CACHE_FILE, 'r') as f:
                storage_cache = json.load(f)
                storage_cache["last_updated"] = datetime.fromisoformat(storage_cache["last_updated"])
    except Exception as e:
        logger.error(f"Error loading cache: {e}")

def save_cache():
    """Save cache to disk."""
    try:
        cache_data = {
            "data": storage_cache["data"],
            "last_updated": storage_cache["last_updated"].isoformat() if storage_cache["last_updated"] else None
        }
        with open(CACHE_FILE, 'w') as f:
            json.dump(cache_data, f)
    except Exception as e:
        logger.error(f"Error saving cache: {e}")

async def update_storage_cache():
    """Background task to update cache daily."""
    while True:
        try:
            # Check if update needed
            if storage_cache["last_updated"]:
                next_update = storage_cache["last_updated"] + timedelta(days=1)
                if datetime.now() < next_update:
                    # Sleep until next update time
                    sleep_seconds = (next_update - datetime.now()).total_seconds()
                    await asyncio.sleep(sleep_seconds)
                    continue
            
            # Update cache
            logger.info("Updating storage categories cache...")
            session_db = db_service.db_manager.get_session()
            try:
                result = await _get_storage_categories_internal(session_db)
                storage_cache["data"] = result
                storage_cache["last_updated"] = datetime.now()
                save_cache()
                logger.info("Storage cache updated successfully")
            finally:
                session_db.close()
            
            # Sleep for 24 hours
            await asyncio.sleep(86400)
            
        except Exception as e:
            logger.error(f"Error in cache update task: {e}")
            await asyncio.sleep(3600)  # Retry in 1 hour on error


async def download_thawed_backups():
    """Download requested restores once they have thawed.

    What to wait for is kept in the restore folder, so this carries on after a
    restart. S3 is only contacted while something is pending.
    """
    manager = None
    restore_check["next"] = datetime.now()
    while True:
        try:
            if not backup_manager.s3_config.enabled:
                await asyncio.sleep(60)
                continue
            if not manager or manager.s3_config is not backup_manager.s3_config:
                manager = _restore_manager()
            busy = any(task["status"] == "running" for task in backup_tasks.values())
            if not busy and datetime.now() >= restore_check["next"] and await asyncio.to_thread(manager.has_pending):
                items = await asyncio.to_thread(manager.due)
                restore_check["last"] = datetime.now()
                logger.info(f"Checked requested restores: {len(items)} ready to download")
                started = not items or (await _start_restore_task(
                    lambda progress: {"action": "download", "automatic": True, **manager.download(items, progress)}
                )).success
                if started:
                    restore_check["next"] = datetime.now() + RESTORE_CHECK_INTERVAL
        except Exception as e:
            logger.error(f"Could not check requested restores: {e}")
            restore_check["next"] = datetime.now() + timedelta(minutes=5)
        await asyncio.sleep(60)


async def _get_storage_categories_internal(session_db):
    """Internal function with all the logic from get_storage_categories."""
    from sqlalchemy import func
    from s3_backup.models import S3BackupSessionNote, S3BackupProcessingSession, S3BackupProcessedFileRecord
    # Import from main models.py
    from models import ProcessedFile

    if not db_service:
        raise HTTPException(status_code=503, detail="Database not initialized")

    # Return empty categories if S3 is disabled
    if not backup_manager or not backup_manager.s3_config.enabled:
        return {
            "categories": [],
            "pricing": None,
            "s3_disabled": True
        }

    try:
        from models import FitsFile
        from s3_backup.models import S3BackupSessionNote, S3BackupProcessingSession
        from pathlib import Path
        
        categories = []
        # Can wait on the network
        prices = await asyncio.to_thread(get_storage_prices, backup_manager.s3_config)
        rates = prices["rates"]
        
        def get_s3_stats(prefix):
            file_count = 0
            sizes = defaultdict(int)
            paginator = backup_manager.s3_client.get_paginator('list_objects_v2')
            
            for page in paginator.paginate(Bucket=backup_manager.s3_config.bucket, Prefix=prefix):
                if 'Contents' not in page:
                    continue
                for obj in page['Contents']:
                    if not obj['Key'].endswith('/'):
                        file_count += 1
                        sizes[obj.get('StorageClass', 'STANDARD')] += obj['Size']
            return file_count, sizes
        
        # Category 1: Imaging Sessions
        all_fits = session_db.query(FitsFile).all()
        backed_up_sessions = {a.session_id for a in session_db.query(S3BackupArchive).all()}

        total_local_size = 0
        backed_up_size = 0
        local_not_backed_count = 0

        for f in all_fits:
            file_path = Path(f.folder) / f.file
            if file_path.exists():
                size = file_path.stat().st_size
                total_local_size += size
                if f.imaging_session_id in backed_up_sessions:
                    backed_up_size += size
                else:
                    local_not_backed_count += 1


        raw_path = backup_manager.s3_config.config['s3_paths']['raw_archives']
        s3_files_raw, s3_sizes_raw = get_s3_stats(raw_path)
        annual_cost = yearly_cost(s3_sizes_raw, rates, "DEEP_ARCHIVE")

        categories.append({
            "name": "Imaging Sessions",
            "local_files": len(all_fits),
            "s3_files": s3_files_raw,
            "local_not_in_s3": local_not_backed_count,
            "local_storage": total_local_size,
            "s3_storage": sum(s3_sizes_raw.values()),
            "backed_up_size": backed_up_size,
            "storage_class": "Deep Archive",
            "backup_pct": (backed_up_size / total_local_size * 100) if total_local_size > 0 else 0,
            "annual_cost": annual_cost
        })
        
        # Category 2: Imaging Session Notes
        from config import load_config
        main_config, _, _, _ = load_config()
        
        imaging_notes_dir = Path(main_config.paths.notes_dir) / "Imaging_Sessions"
        local_imaging_files = {}
        if imaging_notes_dir.exists():
            for md in imaging_notes_dir.rglob("*.md"):
                session_id = md.stem
                local_imaging_files[session_id] = md.stat().st_size
        
        s3_imaging_notes = {n.session_id for n in session_db.query(S3BackupSessionNote).all()}
        
        imaging_backed_up_size = sum(size for sid, size in local_imaging_files.items() if sid in s3_imaging_notes)
        imaging_not_in_s3 = len([sid for sid in local_imaging_files.keys() if sid not in s3_imaging_notes])
        
        notes_path = backup_manager.s3_config.config['s3_paths']['session_notes']
        s3_notes_count, s3_notes_sizes = get_s3_stats(notes_path)
        
        annual_cost = yearly_cost(s3_notes_sizes, rates, "STANDARD")
        
        categories.append({
            "name": "Imaging Session Notes",
            "local_files": len(local_imaging_files),
            "s3_files": s3_notes_count,
            "local_not_in_s3": imaging_not_in_s3,
            "local_storage": sum(local_imaging_files.values()),
            "s3_storage": sum(s3_notes_sizes.values()),
            "backed_up_size": imaging_backed_up_size,
            "storage_class": "Standard",
            "backup_pct": (imaging_backed_up_size / sum(local_imaging_files.values()) * 100) if local_imaging_files else 0,
            "annual_cost": annual_cost
        })
        
        # Category 3: Processing Session Notes
        proc_notes_dir = Path(main_config.paths.notes_dir) / "Processing_Sessions"
        local_proc_files = {}
        if proc_notes_dir.exists():
            for md in proc_notes_dir.rglob("*.md"):
                session_id = md.stem
                local_proc_files[session_id] = md.stat().st_size
        
        s3_proc_notes = {n.processing_session_id for n in session_db.query(S3BackupProcessingSession).all()}
        
        proc_backed_up_size = sum(size for sid, size in local_proc_files.items() if sid in s3_proc_notes)
        proc_not_in_s3 = len([sid for sid in local_proc_files.keys() if sid not in s3_proc_notes])
        
        proc_path = backup_manager.s3_config.config['s3_paths']['processing_notes']
        s3_proc_count, s3_proc_sizes = get_s3_stats(proc_path)
        
        annual_cost = yearly_cost(s3_proc_sizes, rates, "STANDARD")
        
        categories.append({
            "name": "Processing Session Notes",
            "local_files": len(local_proc_files),
            "s3_files": s3_proc_count,
            "local_not_in_s3": proc_not_in_s3,
            "local_storage": sum(local_proc_files.values()),
            "s3_storage": sum(s3_proc_sizes.values()),
            "backed_up_size": proc_backed_up_size,
            "storage_class": "Standard",
            "backup_pct": (proc_backed_up_size / sum(local_proc_files.values()) * 100) if local_proc_files else 0,
            "annual_cost": annual_cost
        })
        
        def count_not_backed_up(subfolder):
            """Files without a backup, for categories 4 & 5."""
            return session_db.query(ProcessedFile).outerjoin(
                S3BackupProcessedFileRecord, S3BackupProcessedFileRecord.processed_file_id == ProcessedFile.id
            ).filter(
                ProcessedFile.subfolder == subfolder,
                ProcessedFile.file_type.in_(['jpg', 'jpeg', 'xisf', 'xosm', 'pxiproject']),
                S3BackupProcessedFileRecord.id.is_(None)
            ).count()

        # Set up S3 paginator for both categories
        processed_base = "backups/processed/"
        paginator = backup_manager.s3_client.get_paginator('list_objects_v2')


        # Category 4: Processing Sessions (Intermediates)
        intermediate_file_count = session_db.query(ProcessedFile).filter(
            ProcessedFile.subfolder == 'intermediate',
            ProcessedFile.file_type.in_(['jpg', 'jpeg', 'xisf', 'xosm', 'pxiproject'])
        ).count()

        total_intermediate_size = session_db.query(func.sum(ProcessedFile.file_size)).filter(
            ProcessedFile.subfolder == 'intermediate',
            ProcessedFile.file_type.in_(['jpg', 'jpeg', 'xisf', 'xosm', 'pxiproject'])
        ).scalar() or 0

        backed_up_size_intermediate = session_db.query(func.sum(ProcessedFile.file_size)).join(
            S3BackupProcessedFileRecord,
            ProcessedFile.id == S3BackupProcessedFileRecord.processed_file_id
        ).filter(
            ProcessedFile.subfolder == 'intermediate'
        ).scalar() or 0

        s3_intermediate_file_count = session_db.query(S3BackupProcessedFileRecord).join(
            ProcessedFile,
            ProcessedFile.id == S3BackupProcessedFileRecord.processed_file_id
        ).filter(
            ProcessedFile.subfolder == 'intermediate'
        ).count()

        intermediate_not_backed_up = count_not_backed_up('intermediate')

        # Get S3 size by checking for /intermediate/ in paths
        s3_intermediate_sizes = defaultdict(int)
        s3_intermediate_count = 0
        for page in paginator.paginate(Bucket=backup_manager.s3_config.bucket, Prefix=processed_base):
            if 'Contents' not in page:
                continue
            for obj in page['Contents']:
                if '/intermediate/' in obj['Key'] and not obj['Key'].endswith('/'):
                    s3_intermediate_count += 1
                    s3_intermediate_sizes[obj.get('StorageClass', 'STANDARD')] += obj['Size']

        annual_cost_intermediate = yearly_cost(s3_intermediate_sizes, rates, "GLACIER")

        categories.append({
            "name": "Processing Sessions - Intermediate",
            "local_files": intermediate_file_count,
            "s3_files": s3_intermediate_file_count,
            "local_not_in_s3": intermediate_not_backed_up,
            "local_storage": total_intermediate_size,
            "s3_storage": sum(s3_intermediate_sizes.values()),
            "backed_up_size": backed_up_size_intermediate,
            "storage_class": "Flexible",
            "backup_pct": (backed_up_size_intermediate / total_intermediate_size * 100) if total_intermediate_size > 0 else 0,
            "annual_cost": annual_cost_intermediate
        })


        # Category 5: Processing Sessions (Finals)
        local_file_count = session_db.query(ProcessedFile).filter(
            ProcessedFile.subfolder == 'final',
            ProcessedFile.file_type.in_(['jpg', 'jpeg', 'xisf', 'xosm', 'pxiproject'])
        ).count()

        total_final_size = session_db.query(func.sum(ProcessedFile.file_size)).filter(
            ProcessedFile.subfolder == 'final',
            ProcessedFile.file_type.in_(['jpg', 'jpeg', 'xisf', 'xosm', 'pxiproject'])
        ).scalar() or 0

        backed_up_size_final = session_db.query(func.sum(ProcessedFile.file_size)).join(
            S3BackupProcessedFileRecord,
            ProcessedFile.id == S3BackupProcessedFileRecord.processed_file_id
        ).filter(
            ProcessedFile.subfolder == 'final'
        ).scalar() or 0

        s3_final_file_count = session_db.query(S3BackupProcessedFileRecord).join(
            ProcessedFile,
            ProcessedFile.id == S3BackupProcessedFileRecord.processed_file_id
        ).filter(
            ProcessedFile.subfolder == 'final'
        ).count()

        not_backed_up_count = count_not_backed_up('final')

        # Get S3 size by checking for /final/ in paths
        s3_final_sizes = defaultdict(int)
        s3_final_count = 0
        for page in paginator.paginate(Bucket=backup_manager.s3_config.bucket, Prefix=processed_base):
            if 'Contents' not in page:
                continue
            for obj in page['Contents']:
                if '/final/' in obj['Key'] and not obj['Key'].endswith('/'):
                    s3_final_count += 1
                    s3_final_sizes[obj.get('StorageClass', 'STANDARD')] += obj['Size']

        annual_cost_final = yearly_cost(s3_final_sizes, rates, "GLACIER")

        categories.append({
            "name": "Processing Sessions - Final",
            "local_files": local_file_count,
            "s3_files": s3_final_file_count,
            "local_not_in_s3": not_backed_up_count,
            "local_storage": total_final_size,
            "s3_storage": sum(s3_final_sizes.values()),
            "backed_up_size": backed_up_size_final,
            "storage_class": "Flexible",
            "backup_pct": (backed_up_size_final / total_final_size * 100) if total_final_size > 0 else 0,
            "annual_cost": annual_cost_final
        })

        # Category 6: Database Backups
        # Get local database file
        db_conn_string = main_config.database.connection_string
        db_path = Path(db_conn_string.replace('sqlite:///', ''))

        local_db_size = 0
        local_db_count = 0
        if db_path.exists():
            local_db_size = db_path.stat().st_size
            local_db_count = 1

        # Get S3 database backups - use list_object_versions to get ALL versions
        db_backup_path = backup_manager.s3_config.config.get('s3_paths', {}).get('database_backups', 'backups/database/')
        s3_db_count = 0
        s3_db_size = 0

        version_paginator = backup_manager.s3_client.get_paginator('list_object_versions')
        for page in version_paginator.paginate(Bucket=backup_manager.s3_config.bucket, Prefix=db_backup_path):
            # Count current versions
            if 'Versions' in page:
                for version in page['Versions']:
                    if not version['Key'].endswith('/'):
                        s3_db_count += 1
                        s3_db_size += version['Size']

        annual_cost_db = yearly_cost({"STANDARD": s3_db_size}, rates, "STANDARD")

        categories.append({
            "name": "Database Backups",
            "local_files": local_db_count,
            "s3_files": s3_db_count,
            "local_not_in_s3": 0,
            "local_storage": local_db_size,
            "s3_storage": s3_db_size,
            "backed_up_size": s3_db_size,
            "storage_class": "Standard",
            "backup_pct": (s3_db_size / local_db_size * 100) if local_db_size > 0 else 0,
            "annual_cost": annual_cost_db
        })

        return {
            "categories": categories,
            "pricing": {key: prices[key] for key in ("source", "region", "checked_at", "outdated")}
        }
        
    except Exception as e:
        logger.error(f"Error getting storage categories: {e}")
        raise HTTPException(status_code=500, detail=str(e))
        
    pass

def _make_managers(s3_config: S3BackupConfig, auto_cleanup: bool = False):
    """The backup managers for these settings. Doesn't contact AWS, so the page always works."""
    config = load_config()[0]
    base_dir = Path(config.paths.image_dir).parent
    return (
        S3BackupManager(db_service, s3_config, base_dir, auto_cleanup=auto_cleanup, check_access=False),
        ProcessingSessionFileBackup(config, s3_config, db_service, auto_cleanup=auto_cleanup),
    )


def _refuse_if_busy():
    if any(task["status"] == "running" for task in [*backup_tasks.values(), *backup_tasks_by_session.values()]):
        raise HTTPException(status_code=409, detail="Something is still running. Wait until it is done, or stop it")


async def _apply(change):
    """Save change(config), and use the new settings from now on."""
    global backup_manager, processing_file_backup
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    async with settings_lock:
        _refuse_if_busy()
        old = backup_manager.s3_config
        new = old.changed(change)
        try:
            managers = await asyncio.to_thread(_make_managers, new)
            _refuse_if_busy()
            old.update(change)
        except (OSError, RuntimeError, ValueError) as e:
            logger.error(f"Could not change the S3 settings: {e}")
            raise HTTPException(status_code=400, detail=f"Could not change the settings: {e}")
        backup_manager, processing_file_backup = managers


class StorageSettings(BaseModel):
    """How backups are made. Applies from the next upload."""
    storage: Dict[str, str]  # Choice from bucket_setup.storage_choices, by backup rule
    temp_dir: str = Field(min_length=1)
    thaw_days: int = Field(ge=1, le=60)
    connections: int = Field(ge=1, le=50)
    backup_bucket: Optional[str] = None


class AccessKey(BaseModel):
    key_id: str
    secret: SecretStr
    same_bucket: bool = False  # Only save it if it can use the bucket in use


class BucketChoice(BaseModel):
    name: str
    region: str
    create: bool = False
    versioning: bool = True
    add_rules: bool = True
    confirmed: bool = False


def _can_send_key(request: Request) -> bool:
    """Whether a key can't be read along the way: over HTTPS, or on this computer."""
    host = request.headers.get("x-forwarded-host") or request.headers.get("host", "")
    local = ("localhost", "127.0.0.1", "::1")
    return request.url.scheme == "https" or (
        request.client is not None and request.client.host in local and urlsplit(f"//{host}").hostname in local
    )


@app.get("/api/config")
def get_config(request: Request):
    """The S3 settings. Of the access key, only the end of its ID."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    s3_config = backup_manager.s3_config
    return {
        "enabled": s3_config.enabled,
        "aws_region": s3_config.region,
        "bucket": s3_config.bucket if s3_config.has_bucket else "",
        "backup_bucket": s3_config.backup_bucket,
        "key": aws.key_in_use(),
        "can_send_key": _can_send_key(request),
        "storage": {rule: "/".join(s3_config.storage_policy(rule)) for rule in DEFAULT_STORAGE},
        "storage_choices": bucket_setup.storage_choices(),
        "temp_dir": s3_config.config.get("archive_settings", {}).get("temp_dir") or "",
        "temp_path": str(backup_manager.temp_dir),
        "thaw_days": int(s3_config.config.get("restore_settings", {}).get("default_days", 7)),
        "connections": s3_config.connections,
    }


@app.post("/api/config")
async def update_config(settings: StorageSettings):
    """Change how backups are made. Applies without a restart."""
    choices = {choice["id"] for choice in bucket_setup.storage_choices()}
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    current = {rule: "/".join(backup_manager.s3_config.storage_policy(rule)) for rule in DEFAULT_STORAGE}
    if settings.storage.keys() != DEFAULT_STORAGE.keys() or any(
        choice not in choices and choice != current[rule] for rule, choice in settings.storage.items()
    ):
        raise HTTPException(status_code=400, detail="Choose when files move to cheaper storage")

    def change(config):
        rules = config.setdefault("backup_rules", {})
        for rule, choice in settings.storage.items():
            archive, backup = choice.split("/")
            rules.setdefault(rule, {}).update(archive_policy=archive, backup_policy=backup)
        config.setdefault("archive_settings", {})["temp_dir"] = settings.temp_dir.strip()
        config.setdefault("restore_settings", {})["default_days"] = settings.thaw_days
        config.setdefault("upload_settings", {})["connections"] = settings.connections
        config.setdefault("buckets", {})["backup"] = (settings.backup_bucket or "").strip() or None

    folder = backup_manager.s3_config.changed(change).resolve_temp_dir()
    if not folder.exists() and not folder.parent.exists() and str(folder) != str(backup_manager.temp_dir.parent):
        # Probably a typing mistake, or a drive that isn't there
        raise HTTPException(status_code=400, detail=f"There is no folder {folder.parent}")
    await _apply(change)
    return {"success": True}


@app.get("/api/setup")
def get_setup(bucket: str = ""):
    """What is needed to choose a bucket. AWS is only asked for names if there is a key."""
    region = backup_manager.s3_config.region
    return {
        "regions": bucket_setup.regions(),
        "suggested_name": bucket_setup.suggested_name(),
        "buckets": bucket_setup.list_buckets(region) if aws.key_in_use() else None,
    }


@app.get("/api/setup/policy")
def get_policy(bucket: str):
    """The AWS permissions to give the access key."""
    return bucket_setup.policy(bucket)


@app.post("/api/setup/key")
def save_access_key(key: AccessKey, request: Request):
    """Check an access key with AWS, then keep it for AstroCat."""
    if not _can_send_key(request):
        raise HTTPException(status_code=403, detail="Open AstroCat with https:// to enter an access key")
    _refuse_if_busy()
    key_id, secret = key.key_id.strip(), key.secret.get_secret_value().strip()
    try:
        owner = aws.check_key(key_id, secret)
        s3_config = backup_manager.s3_config
        works = not s3_config.has_bucket or bucket_setup.key_works(s3_config.bucket, s3_config.region, (key_id, secret))
        if key.same_bucket and not works:
            raise ValueError(f"This key can't use {s3_config.bucket}, so the current key was kept. Check the permissions of its AWS user")
        aws.save_key(key_id, secret)
    except (BotoCoreError, ClientError, ValueError) as e:
        raise HTTPException(status_code=400, detail=aws.explain(e))
    except OSError as e:
        logger.error(f"Could not save the access key: {e}")
        raise HTTPException(status_code=500, detail=f"Could not save the access key: {e}")
    _use_new_key()
    logger.info(f"Saved an access key of AWS user {owner['user']}")
    return {"key": aws.key_in_use(), "works": works, **owner}


@app.delete("/api/setup/key")
def remove_access_key():
    """Forget AstroCat's own access key. Doesn't change anything at AWS."""
    _refuse_if_busy()
    try:
        aws.remove_key()
    except OSError as e:
        raise HTTPException(status_code=500, detail=f"Could not remove the access key: {e}")
    _use_new_key()
    return {"key": aws.key_in_use()}


def _use_new_key():
    """Clients keep the key they were made with, so make new ones."""
    global backup_manager, processing_file_backup
    backup_manager, processing_file_backup = _make_managers(backup_manager.s3_config.changed(lambda config: None))


@app.post("/api/setup/bucket")
async def use_bucket(choice: BucketChoice):
    """Create or connect a bucket, check it, and use it from now on."""
    _refuse_if_busy()
    name, region = choice.name.strip(), choice.region
    if region not in {r["id"] for r in bucket_setup.regions()}:
        raise HTTPException(status_code=400, detail="Choose a region")
    if not name:
        raise HTTPException(status_code=400, detail="Enter the name of the bucket")

    session_db = db_service.db_manager.get_session()
    try:
        elsewhere = bucket_setup.recorded_elsewhere(session_db, name)
    finally:
        session_db.close()
    if elsewhere and not choice.confirmed:
        return {"connected": False, "confirm": elsewhere}

    def prepare():
        if choice.create:
            steps = bucket_setup.create_bucket(name, region, choice.versioning)
            if not steps[0]["ok"]:
                return steps, region, False
            return steps + bucket_setup.check_bucket(name, region), region, False
        try:
            found = bucket_setup.find_region(name, region)
        except (BotoCoreError, ClientError) as e:
            return [{"text": "Find the bucket", "ok": False, "detail": aws.explain(e)}], region, False
        used_before = bucket_setup.has_backups(name, found)
        steps = bucket_setup.check_bucket(name, found)
        if choice.add_rules and all(step["ok"] for step in steps):
            steps.run("Add the storage rules", lambda: bucket_setup.apply_storage_rules(
                aws.quick_client("s3", found), name
            ))
        return steps, found, used_before

    steps, region, used_before = await asyncio.to_thread(prepare)
    # Without the rules backups work, but cost more
    connected = all(step["ok"] or step["text"] == "Add the storage rules" for step in steps)
    if connected:
        def change(config):
            config["enabled"] = True
            config["aws_region"] = region
            config.setdefault("buckets", {})["primary"] = name

        await _apply(change)
        _forget_storage_summary()
    return {"connected": connected, "steps": steps, "region": region, "used_before": used_before}


@app.post("/api/setup/rules")
def add_storage_rules():
    """Add AstroCat's storage rules to the bucket in use."""
    s3_config = backup_manager.s3_config
    try:
        bucket_setup.apply_storage_rules(aws.quick_client("s3", s3_config.region), s3_config.bucket)
    except (BotoCoreError, ClientError) as e:
        raise HTTPException(status_code=502, detail=aws.explain(e))
    return {"success": True}


@app.post("/api/config/validate")
def validate_config():
    """Try everything a backup needs, with a small file that is deleted again."""
    s3_config = backup_manager.s3_config
    if not s3_config.has_bucket:
        raise HTTPException(status_code=400, detail="Choose a bucket first")
    return {"steps": bucket_setup.check_bucket(s3_config.bucket, s3_config.region)}


def _forget_storage_summary():
    storage_cache.update(data=None, last_updated=None)
    CACHE_FILE.unlink(missing_ok=True)


class PriceSettings(BaseModel):
    """Which storage prices to use for cost estimates."""
    own_prices: bool
    rates: Optional[Dict[str, float]] = None  # USD per GB per month


@app.get("/api/prices")
def get_prices(refresh: bool = False):
    """Your own storage prices and AWS's. `refresh` downloads AWS's again."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    s3_config = backup_manager.s3_config
    aws = get_aws_prices(s3_config.region, refresh)
    if refresh and (not aws or aws["outdated"] or not _checked_just_now(aws)):
        raise HTTPException(status_code=502, detail="AWS's price list could not be read. See the server log")
    in_use = get_storage_prices(s3_config)
    return {
        "own_prices": uses_own_prices(s3_config),
        "rates": configured_rates(s3_config),
        "aws": aws,
        "in_use": {key: in_use[key] for key in ("source", "region", "checked_at", "outdated")},
        "sources": price_sources(s3_config.region),
    }


def _checked_just_now(prices: dict) -> bool:
    return datetime.now() - datetime.fromisoformat(prices["checked_at"]) < timedelta(minutes=2)


@app.post("/api/prices")
def update_prices(settings: PriceSettings):
    """Choose AWS's prices or your own. Applies without a restart."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    if settings.rates is not None and (
        settings.rates.keys() != DEFAULT_RATES.keys()
        or not all(0 < rate < 10 for rate in settings.rates.values())
    ):
        raise HTTPException(status_code=400, detail="Enter a price above 0 for every storage class")
    try:
        save_own_prices(backup_manager.s3_config, settings.own_prices, settings.rates)
    except (OSError, ValueError) as e:
        logger.error(f"Could not save the prices: {e}")
        raise HTTPException(status_code=500, detail=f"Could not save the prices: {e}")
    return {"success": True}


@app.post("/api/toggle-enabled")
async def toggle_enabled():
    """Turn S3 backup on or off. Applies without a restart."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    s3_config = backup_manager.s3_config
    enable = not s3_config.enabled
    if enable:
        if not s3_config.has_bucket:
            raise HTTPException(status_code=400, detail="Choose a bucket in the settings first")
        try:
            await asyncio.to_thread(aws.quick_client("s3", s3_config.region).head_bucket, Bucket=s3_config.bucket)
        except (BotoCoreError, ClientError) as e:
            raise HTTPException(status_code=502, detail=aws.explain(e))
    await _apply(lambda config: config.update(enabled=enable))
    _forget_storage_summary()
    return {"enabled": enable}


@app.on_event("startup")
async def startup_event():
    """Initialize services on startup."""
    global backup_manager, processing_file_backup, db_manager, db_service

    try:
        config, cameras, telescopes, filter_mappings = load_config()
        db_manager = DatabaseManager(config.database.connection_string)
        db_service = DatabaseService(db_manager)

        BackupBase.metadata.create_all(bind=db_manager.engine)

        s3_config = S3BackupConfig('s3_config.json')

        if not s3_config.enabled:
            logger.warning("S3 backup is disabled in s3_config.json")

        backup_manager, processing_file_backup = _make_managers(s3_config, auto_cleanup=True)

        # load S3 data cache
        load_cache()

        # Start background cache update task
        asyncio.create_task(update_storage_cache())

        # Kept in a variable, or it could be garbage collected
        app.state.thaw_watcher = asyncio.create_task(download_thawed_backups())

        logger.info("S3 Backup web app initialized successfully")

    except Exception as e:
        logger.error(f"Failed to initialize S3 backup web app: {e}")
        raise


@app.on_event("shutdown")
async def shutdown_event():
    """Cleanup on shutdown."""
    if db_manager:
        db_manager.close()


# Request/Response Models
class UploadRequest(BaseModel):
    session_ids: Optional[list[str]] = None
    year: Optional[int] = None
    limit: Optional[int] = None


class BackupStats(BaseModel):
    total_sessions: int
    backed_up_sessions: int
    remaining_sessions: int
    total_files: int
    total_original_size: int
    total_compressed_size: int
    raw_images: dict
    session_notes: dict
    processed_output: dict


@app.get("/api/status")
async def get_status():
    """Get overall backup status and statistics."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    
    session_db = db_service.db_manager.get_session()
    
    try:
        total_sessions = session_db.query(SessionModel).count()
        
        # Raw FITS archives
        archives = session_db.query(S3BackupArchive).all()
        backed_up = len(archives)
        
        total_files = sum(a.file_count or 0 for a in archives)
        total_original = sum(a.original_size_bytes or 0 for a in archives)
        total_compressed = sum(a.compressed_size_bytes or 0 for a in archives)
        
        # Storage class breakdown
        storage_classes = {}
        for archive in archives:
            storage_class = archive.current_storage_class or 'STANDARD'
            storage_classes[storage_class] = storage_classes.get(storage_class, 0) + 1
        
        # Session notes stats
        session_notes = session_db.query(S3BackupSessionNote).all()
        notes_count = len(session_notes)
        notes_size = sum(n.file_size_bytes or 0 for n in session_notes)
        
        # Processed files stats
        processed_backups = session_db.query(S3BackupProcessedFileRecord).all()
        processed_count = len(processed_backups)
        processed_files = len(processed_backups)  # Count individual file records
        processed_size = sum(p.file_size or 0 for p in processed_backups)        
        
        # Count total processing sessions with final files
        total_with_finals = session_db.query(ProcessedFile.processing_session_id).filter(
            ProcessedFile.subfolder == 'final',
            ProcessedFile.file_type.in_(['jpg', 'jpeg', 'xisf'])
        ).distinct().count()
        
        return {
            "total_sessions": total_sessions,
            "backed_up": backed_up,
            "remaining": total_sessions - backed_up,
            "progress_percentage": (backed_up / total_sessions * 100) if total_sessions > 0 else 0,
            "total_files": total_files,
            "total_original_size": total_original,
            "total_compressed_size": total_compressed,
            "space_saved": total_original - total_compressed,
            "avg_compression": (total_compressed / total_original) if total_original > 0 else 0,
            "storage_classes": storage_classes,
            "bucket": backup_manager.s3_config.bucket if backup_manager.s3_config.has_bucket else "",
            "region": backup_manager.s3_config.region,
            "enabled": backup_manager.s3_config.enabled,
            "raw_images": {
                "count": backed_up,
                "files": total_files,
                "size": total_compressed
            },
            "session_notes": {
                "count": notes_count,
                "size": notes_size
            },
            "processed_output": {
                "backed_up": processed_count,
                "total_with_finals": total_with_finals,
                "remaining": total_with_finals - processed_count,
                "files": processed_files,
                "size": processed_size
            }
        }
        
    finally:
        session_db.close()

class WarnRequest(BaseModel):
    """Whether to warn."""
    warn: bool


@app.get("/api/health")
def get_health():
    """Quick checks of the backup setup."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")

    busy = any(task["status"] == "running" for task in backup_tasks.values())
    return {"checks": run_checks(backup_manager, db_service, load_config()[0].paths.database_path, busy)}


@app.post("/api/health/warn-intermediate")
def warn_intermediate(request: WarnRequest):
    """Turn the warning about intermediate files without a backup on or off."""
    session_db = db_service.db_manager.get_session()
    try:
        set_warn_intermediate(session_db, request.warn)
    finally:
        session_db.close()
    return {"success": True}


@app.get("/api/sessions")
async def get_sessions(
    not_backed_up: bool = False,
    year: Optional[int] = None,
    limit: int = 50
):
    """Get list of sessions with backup status."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    
    session_db = db_service.db_manager.get_session()
    
    try:
        query = session_db.query(SessionModel)

        if year:
            query = query.filter(SessionModel.date.like(f"{year}%"))

        query = query.order_by(SessionModel.date.desc()).limit(limit)
        sessions = query.all()

        result = []
        for session_model in sessions:
            archive = session_db.query(S3BackupArchive).filter(
                S3BackupArchive.session_id == session_model.id
            ).first()

            backed_up = archive is not None

            if not_backed_up and backed_up:
                continue

            result.append({
                "session_id": session_model.id,
                "session_date": session_model.date,
                "camera": session_model.camera,
                "telescope": session_model.telescope,
                "backed_up": backed_up,
                "archive_size": archive.compressed_size_bytes if archive else None,
                "file_count": archive.file_count if archive else None,
                "uploaded_at": archive.uploaded_at.isoformat() if archive and archive.uploaded_at else None
            })
        
        return result
        
    finally:
        session_db.close()


@app.get("/", response_class=HTMLResponse)
async def root():
    """Serve the main backup interface."""
    html_file = Path(__file__).parent / "templates" / "backup.html"
    
    if not html_file.exists():
        return HTMLResponse("""
        <html>
            <body>
                <h1>S3 Backup Manager</h1>
                <p>Template file not found. Creating basic interface...</p>
            </body>
        </html>
        """)
    
    return HTMLResponse(html_file.read_text())


def format_bytes(size: int) -> str:
    """Format bytes to human readable."""
    for unit in ['B', 'KB', 'MB', 'GB', 'TB']:
        if size < 1024.0:
            return f"{size:.2f} {unit}"
        size /= 1024.0
    return f"{size:.2f} PB"


@app.get("/api/storage-categories")
async def get_storage_categories(force_refresh: bool = False):
    """Get storage summary by category from cache or refresh."""
    # Force refresh if requested or cache empty
    if force_refresh or storage_cache["data"] is None:
        session_db = db_service.db_manager.get_session()
        try:
            result = await _get_storage_categories_internal(session_db)
            storage_cache["data"] = result
            storage_cache["last_updated"] = datetime.now()
            save_cache()
        finally:
            session_db.close()
    
    return {
        **storage_cache["data"],
        "last_updated": storage_cache["last_updated"].isoformat() if storage_cache["last_updated"] else None
    }
                       

class BackupRequest(BaseModel):
    """Request model for backup operations."""
    force: bool = False
    limit: Optional[int] = None
    session_id: Optional[str] = None  # Only this imaging session, even if backed up before


class ValidationRequest(BaseModel):
    """Options for a validation."""
    save_log: bool = False


class IgnoreRequest(BaseModel):
    """Changed sessions to ignore, or stop ignoring, in validations."""
    session_ids: List[str]
    ignored: bool = True


class LogNames(BaseModel):
    """Saved validation logs."""
    names: List[str]


class DatabaseBackupSettings(BaseModel):
    """Which old database backups to delete."""
    keep: int = Field(ge=0, le=10000)
    min_age_days: int = Field(ge=0, le=36500)


class RestoreRequest(BaseModel):
    """Backups to restore, by the IDs from /api/restore."""
    ids: List[str]
    tier: str = "Bulk"
    auto_download: bool = True
    dry_run: bool = False


class BackupResponse(BaseModel):
    """Response model for backup operations."""
    success: bool
    message: str
    stats: Optional[dict] = None
    task_id: Optional[str] = None


# Track ongoing backup tasks
backup_tasks = {}

# Track ongoing backup tasks by session_id
# Structure: {session_id: {"status": "running"|"complete"|"error", "started_at": datetime, ...}}
backup_tasks_by_session = {}

VALIDATION = "Backup Validation"
RESTORE = "Restore"
# How often to check whether requested restores can be downloaded
RESTORE_CHECK_INTERVAL = timedelta(hours=1)
restore_check = {"last": None, "next": None}

# Latest validation report
last_validation: Optional[dict] = None

# BackupProgress for each bulk backup, by task_id
backup_progress = {}


def is_category_running(category: str) -> bool:
    """Check if a bulk backup of this category is running."""
    return any(
        task["status"] == "running" and task.get("category") == category
        for task in backup_tasks.values()
    )


def with_progress(task_id: str, task_info: dict) -> dict:
    """Add the current progress, if tracked, to a task's info."""
    tracker = backup_progress.get(task_id)
    return {**task_info, "progress": tracker.snapshot() if tracker else None}


async def run_backup_task(task_id: str, session_id: str, backup_func, *args, category: str = None,
                          progress: BackupProgress = None, **kwargs):
    """Run a backup task in the background."""
    if progress:
        backup_progress[task_id] = progress

    try:
        # Track by both task_id and session_id
        task_info = {
            "status": "running",
            "started_at": datetime.now(),
            "task_id": task_id,
            "session_id": session_id,
            "category": category
        }
        backup_tasks[task_id] = task_info
        backup_tasks_by_session[session_id] = task_info

        result = await asyncio.to_thread(backup_func, *args, **kwargs)

        task_info = {
            "status": "complete",
            "result": result,
            "completed_at": datetime.now(),
            "task_id": task_id,
            "session_id": session_id,
            "category": category
        }
        backup_tasks[task_id] = task_info
        backup_tasks_by_session[session_id] = task_info
        return result
    except Exception as e:
        task_info = {
            "status": "error",
            "error": str(e),
            "completed_at": datetime.now(),
            "task_id": task_id,
            "session_id": session_id,
            "category": category
        }
        backup_tasks[task_id] = task_info
        backup_tasks_by_session[session_id] = task_info
        logger.error(f"Backup task {task_id} failed: {e}")
        raise


@app.post("/api/backup/raw-files", response_model=BackupResponse)
async def backup_raw_files(request: BackupRequest):
    """Backup raw imaging session files (creates archives and uploads)."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    
    if not backup_manager.s3_config.enabled:
        raise HTTPException(status_code=400, detail="S3 backup is disabled")
    
    # Two runs would write to the same archive files
    if is_category_running("Imaging Sessions"):
        return BackupResponse(
            success=False,
            message="A backup of imaging sessions is already running"
        )

    session_db = db_service.db_manager.get_session()
    
    try:
        # Get sessions that need backing up
        from models import ImagingSession as SessionModel
        from s3_backup.models import S3BackupArchive

        query = session_db.query(SessionModel).order_by(SessionModel.date)
        if request.session_id:
            query = query.filter(SessionModel.id == request.session_id)
        sessions = query.all()

        # Filter to not-backed-up sessions
        sessions_to_backup = []
        for session in sessions:
            archive = session_db.query(S3BackupArchive).filter(
                S3BackupArchive.session_id == session.id
            ).first()

            if not archive or request.force or request.session_id:
                sessions_to_backup.append(session)

                if request.limit and len(sessions_to_backup) >= request.limit:
                    break
        
        if not sessions_to_backup:
            return BackupResponse(
                success=True,
                message="No sessions need backing up",
                stats={"uploaded": 0, "skipped": 0, "failed": 0}
            )
        
        # Start backup in background
        task_id = f"raw_backup_{asyncio.current_task().get_name()}"

        # Plain IDs, because the database session closes before the backup runs
        session_ids = [session.id for session in sessions_to_backup]
        progress = BackupProgress("sessions")

        def do_backup():
            stats = {"uploaded": 0, "failed": 0, "total": len(session_ids)}

            for session_id in progress.track(
                session_ids, name=str, stats=stats, size=backup_manager.session_file_size
            ):
                try:
                    result = backup_manager.backup_session(
                        session_id,
                        skip_existing=False,
                        cleanup_archive=True,
                        progress=progress
                    )

                    if result.success:
                        stats["uploaded"] += 1
                    elif not progress.stopping:
                        logger.error(f"Failed to backup session {session_id}: {result.error}")
                        stats["failed"] += 1
                        progress.failed(session_id, result.error)

                except Exception as e:
                    logger.error(f"Failed to backup session {session_id}: {e}")
                    stats["failed"] += 1
                    progress.failed(session_id, str(e))

            return stats

        asyncio.create_task(run_backup_task(task_id, task_id, do_backup, category="Imaging Sessions", progress=progress))

        return BackupResponse(
            success=True,
            message=f"Started backup of {len(sessions_to_backup)} sessions",
            task_id=task_id,
            stats={"queued": len(sessions_to_backup)}
        )
        
    finally:
        session_db.close()


@app.post("/api/backup/session/{session_id}")
async def backup_single_imaging_session(session_id: str, force: bool = Query(False)):
    """
    Backup a single imaging session to S3.
    Creates a tar archive and uploads it.
    """
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    
    if not backup_manager.s3_config.enabled:
        raise HTTPException(status_code=400, detail="S3 backup is disabled")
    
    # Check if already backing up
    if session_id in backup_tasks_by_session:
        task_info = backup_tasks_by_session[session_id]
        if task_info["status"] == "running":
            return {
                "success": False,
                "message": f"Backup already in progress for session {session_id}",
                "in_progress": True
            }
    
    try:
        # Get session from database to verify it exists
        session_db = db_service.db_manager.get_session()
        try:
            imaging_session = session_db.query(SessionModel).filter(
                SessionModel.id == session_id
            ).first()

            if not imaging_session:
                raise HTTPException(status_code=404, detail=f"Session {session_id} not found")
            
        finally:
            session_db.close()
        
        # Run backup in background thread
        def do_backup():
            result = backup_manager.backup_session(
                session_id=session_id,
                skip_existing=not force,
                cleanup_archive=True
            )
            return result
        
        task_id = f"backup_{session_id}_{datetime.now().strftime('%Y%m%d_%H%M%S')}"
        logger.info(f"Starting backup for session: {session_id} (task_id={task_id}, force={force})")
        
        # Start the backup task (don't await it - let it run in background)
        asyncio.create_task(run_backup_task(task_id, session_id, do_backup))
        
        return {
            "success": True,
            "message": f"Backup started for session {session_id}",
            "task_id": task_id,
            "in_progress": True
        }
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error starting backup for session {session_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))
        

@app.get("/api/backup/session/{session_id}/status")
async def get_session_backup_status(session_id: str):
    """
    Get the backup status for a specific session.
    Returns whether a backup is currently in progress, completed, or errored.
    """
    # Check if there's an active task for this session
    if session_id in backup_tasks_by_session:
        task_info = backup_tasks_by_session[session_id]
        
        # Clean up old completed/error tasks after 5 minutes
        if task_info["status"] in ["complete", "error"]:
            completed_at = task_info.get("completed_at")
            if completed_at and (datetime.now() - completed_at).total_seconds() > 300:
                del backup_tasks_by_session[session_id]
                return {"has_active_task": False}
        
        return {
            "has_active_task": True,
            "status": task_info["status"],
            "started_at": task_info.get("started_at").isoformat() if task_info.get("started_at") else None,
            "task_id": task_info.get("task_id"),
            "error": task_info.get("error")
        }
    
    return {"has_active_task": False}


@app.post("/api/backup/session-notes", response_model=BackupResponse)
async def backup_session_notes(request: BackupRequest):
    """Backup imaging session markdown notes."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    
    if not backup_manager.s3_config.enabled:
        raise HTTPException(status_code=400, detail="S3 backup is disabled")
    
    try:
        from config import load_config
        from pathlib import Path
        from s3_backup.models import S3BackupSessionNote
        
        config, _, _, _ = load_config()
        notes_dir = Path(config.paths.notes_dir) / "Imaging_Sessions"
        
        if not notes_dir.exists():
            return BackupResponse(
                success=False,
                message="Imaging_Sessions directory not found"
            )
        
        markdown_files = sorted(notes_dir.rglob("*.md"))
        
        if not markdown_files:
            return BackupResponse(
                success=True,
                message="No session notes found",
                stats={"uploaded": 0, "skipped": 0, "failed": 0}
            )
        
        progress = BackupProgress("notes")

        def do_backup():
            stats = {"uploaded": 0, "skipped": 0, "failed": 0}
            session_db = db_service.db_manager.get_session()
            
            try:
                notes = markdown_files[:request.limit] if request.limit else markdown_files
                for md_file in progress.track(notes, name=lambda f: f.stem, stats=stats):
                    try:
                        session_id = md_file.stem
                        year = int(md_file.parent.name)
                        s3_key = backup_manager._get_session_note_key(session_id, year)
                        
                        metadata = {
                            'session_id': session_id,
                            'type': 'imaging_session'
                        }
                        
                        result = backup_manager.upload_markdown(
                            md_file, s3_key, 'imaging_sessions', metadata, force=request.force
                        )
                        
                        if result.success and result.needs_backup:
                            stats['uploaded'] += 1
                            
                            # Update database
                            existing = session_db.query(S3BackupSessionNote).filter(
                                S3BackupSessionNote.session_id == session_id
                            ).first()
                            
                            if existing:
                                existing.s3_etag = result.s3_etag
                                existing.uploaded_at = datetime.now()
                                existing.file_size_bytes = result.file_size
                                existing.verified = True
                            else:
                                backup_note = S3BackupSessionNote(
                                    session_id=session_id,
                                    session_year=year,
                                    s3_bucket=backup_manager.s3_config.bucket,
                                    s3_key=s3_key,
                                    s3_region=backup_manager.s3_config.region,
                                    s3_etag=result.s3_etag,
                                    uploaded_at=datetime.now(),
                                    file_size_bytes=result.file_size,
                                    archive_policy='never',
                                    backup_policy='never',
                                    current_storage_class='STANDARD',
                                    verified=True
                                )
                                session_db.add(backup_note)
                            
                            session_db.commit()
                            
                        elif result.success and not result.needs_backup:
                            stats['skipped'] += 1
                        else:
                            stats['failed'] += 1
                            
                    except Exception as e:
                        logger.error(f"Failed to backup {md_file}: {e}")
                        stats['failed'] += 1
                        session_db.rollback()
                
                return stats
                
            finally:
                session_db.close()

        task_id = f"notes_backup_{asyncio.current_task().get_name()}"
        asyncio.create_task(run_backup_task(task_id, task_id, do_backup, category="Imaging Session Notes", progress=progress))

        return BackupResponse(
            success=True,
            message=f"Started backup of {len(markdown_files)} session notes",
            task_id=task_id
        )
        
    except Exception as e:
        logger.error(f"Error starting session notes backup: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/backup/processing-notes", response_model=BackupResponse)
async def backup_processing_notes(request: BackupRequest):
    """Backup processing session markdown notes."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    
    if not backup_manager.s3_config.enabled:
        raise HTTPException(status_code=400, detail="S3 backup is disabled")
    
    try:
        from config import load_config
        from pathlib import Path
        from s3_backup.models import S3BackupProcessingSession
        
        config, _, _, _ = load_config()
        notes_dir = Path(config.paths.notes_dir) / "Processing_Sessions"
        
        if not notes_dir.exists():
            return BackupResponse(
                success=False,
                message="Processing_Sessions directory not found"
            )
        
        markdown_files = sorted(notes_dir.rglob("*.md"))
        
        if not markdown_files:
            return BackupResponse(
                success=True,
                message="No processing notes found",
                stats={"uploaded": 0, "skipped": 0, "failed": 0}
            )
        
        progress = BackupProgress("notes")

        def do_backup():
            stats = {"uploaded": 0, "skipped": 0, "failed": 0}
            session_db = db_service.db_manager.get_session()
            
            try:
                notes = markdown_files[:request.limit] if request.limit else markdown_files
                for md_file in progress.track(notes, name=lambda f: f.stem, stats=stats):
                    try:
                        session_id = md_file.stem
                        s3_key = backup_manager._get_processing_note_key(session_id)
                        
                        metadata = {
                            'session_id': session_id,
                            'type': 'processing_session'
                        }
                        
                        result = backup_manager.upload_markdown(
                            md_file, s3_key, 'processing_sessions', metadata, force=request.force
                        )
                        
                        if result.success and result.needs_backup:
                            stats['uploaded'] += 1
                            
                            # Update database
                            existing = session_db.query(S3BackupProcessingSession).filter(
                                S3BackupProcessingSession.processing_session_id == session_id
                            ).first()
                            
                            if existing:
                                existing.s3_etag = result.s3_etag
                                existing.uploaded_at = datetime.now()
                                existing.file_size_bytes = result.file_size
                            else:
                                backup_proc = S3BackupProcessingSession(
                                    processing_session_id=session_id,
                                    s3_bucket=backup_manager.s3_config.bucket,
                                    s3_key=s3_key,
                                    s3_region=backup_manager.s3_config.region,
                                    s3_etag=result.s3_etag,
                                    uploaded_at=datetime.now(),
                                    file_size_bytes=result.file_size,
                                    archive_policy='never',
                                    backup_policy='never',
                                    current_storage_class='STANDARD'
                                )
                                session_db.add(backup_proc)
                            
                            session_db.commit()
                            
                        elif result.success and not result.needs_backup:
                            stats['skipped'] += 1
                        else:
                            stats['failed'] += 1
                            
                    except Exception as e:
                        logger.error(f"Failed to backup {md_file}: {e}")
                        stats['failed'] += 1
                        session_db.rollback()
                
                return stats
                
            finally:
                session_db.close()

        task_id = f"proc_notes_backup_{asyncio.current_task().get_name()}"
        asyncio.create_task(run_backup_task(task_id, task_id, do_backup, category="Processing Session Notes", progress=progress))

        return BackupResponse(
            success=True,
            message=f"Started backup of {len(markdown_files)} processing notes",
            task_id=task_id
        )
        
    except Exception as e:
        logger.error(f"Error starting processing notes backup: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/backup/processed-intermediate", response_model=BackupResponse)
async def backup_processed_intermediate(request: BackupRequest):
    """Backup intermediate processed files."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    
    if not backup_manager.s3_config.enabled:
        raise HTTPException(status_code=400, detail="S3 backup is disabled")
    
    try:
        # Use the processing file backup functionality
        from models import ProcessingSession
        
        session_db = db_service.db_manager.get_session()
        
        # Get sessions with files
        sessions = session_db.query(ProcessingSession).all()
        session_db.close()
        
        if not sessions:
            return BackupResponse(
                success=True,
                message="No processing sessions found",
                stats={"uploaded": 0, "skipped": 0, "failed": 0}
            )
        
        # Plain IDs, because the database session is already closed
        session_ids = [ps.id for ps in (sessions[:request.limit] if request.limit else sessions)]
        progress = BackupProgress("processing sessions")

        def do_backup():
            stats = {"uploaded": 0, "skipped": 0, "failed": 0}

            # Pick up new, edited, moved and deleted files first
            check = check_processed_files(progress)
            if check:
                stats["check"] = check

            for session_id in progress.track(
                session_ids, name=str, stats=stats, sizes_are_uploads=True,
                size=lambda sid: processing_file_backup.pending_upload_size(sid, ['intermediate'], request.force)
            ):
                try:
                    result = processing_file_backup.backup_session_files(
                        session_id=session_id,
                        subfolders=['intermediate'],
                        file_types=None,
                        force=request.force,
                        progress=progress
                    )

                    stats['uploaded'] += result.get('uploaded', 0)
                    stats['skipped'] += result.get('skipped', 0)
                    stats['failed'] += result.get('failed', 0)

                except Exception as e:
                    logger.error(f"Failed to backup intermediate files for {session_id}: {e}")
                    stats['failed'] += 1
                    progress.failed(session_id, str(e))

            return stats

        task_id = f"intermediate_backup_{asyncio.current_task().get_name()}"
        asyncio.create_task(run_backup_task(task_id, task_id, do_backup, category="Processing Sessions - Intermediate", progress=progress))

        return BackupResponse(
            success=True,
            message=f"Started backup of intermediate files",
            task_id=task_id
        )
        
    except Exception as e:
        logger.error(f"Error starting intermediate backup: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/backup/processed-final", response_model=BackupResponse)
async def backup_processed_final(request: BackupRequest):
    """Backup final processed files."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    
    if not backup_manager.s3_config.enabled:
        raise HTTPException(status_code=400, detail="S3 backup is disabled")
    
    try:
        from models import ProcessingSession
        
        session_db = db_service.db_manager.get_session()
        sessions = session_db.query(ProcessingSession).all()
        session_db.close()
        
        if not sessions:
            return BackupResponse(
                success=True,
                message="No processing sessions found",
                stats={"uploaded": 0, "skipped": 0, "failed": 0}
            )
        
        # Plain IDs, because the database session is already closed
        session_ids = [ps.id for ps in (sessions[:request.limit] if request.limit else sessions)]
        progress = BackupProgress("processing sessions")

        def do_backup():
            stats = {"uploaded": 0, "skipped": 0, "failed": 0}

            # Pick up new, edited, moved and deleted files first
            check = check_processed_files(progress)
            if check:
                stats["check"] = check

            for session_id in progress.track(
                session_ids, name=str, stats=stats, sizes_are_uploads=True,
                size=lambda sid: processing_file_backup.pending_upload_size(sid, ['final'], request.force)
            ):
                try:
                    result = processing_file_backup.backup_session_files(
                        session_id=session_id,
                        subfolders=['final'],
                        file_types=None,
                        force=request.force,
                        progress=progress
                    )

                    stats['uploaded'] += result.get('uploaded', 0)
                    stats['skipped'] += result.get('skipped', 0)
                    stats['failed'] += result.get('failed', 0)

                except Exception as e:
                    logger.error(f"Failed to backup final files for {session_id}: {e}")
                    stats['failed'] += 1
                    progress.failed(session_id, str(e))

            return stats

        task_id = f"final_backup_{asyncio.current_task().get_name()}"
        asyncio.create_task(run_backup_task(task_id, task_id, do_backup, category="Processing Sessions - Final", progress=progress))

        return BackupResponse(
            success=True,
            message=f"Started backup of final files",
            task_id=task_id
        )
        
    except Exception as e:
        logger.error(f"Error starting final backup: {e}")
        raise HTTPException(status_code=500, detail=str(e))


def check_processed_files(progress: BackupProgress) -> Optional[dict]:
    """Update the catalog of processed files. None if the user stopped it."""
    cataloger = ProcessedFileCataloger(load_config()[0].paths.database_path)
    try:
        return cataloger.check_all(on_file=progress.scanning)
    except BackupStopped:
        return None
    finally:
        cataloger.engine.dispose()


def validation_log_dir() -> Path:
    """Where validation logs are saved: next to the image library."""
    return Path(load_config()[0].paths.image_dir).parent / "Validation_Logs"


@app.post("/api/validation", response_model=BackupResponse)
async def start_validation(request: ValidationRequest):
    """Check the backups in S3, the local files and the database against each other."""
    if not backup_manager or not backup_manager.s3_config.enabled:
        raise HTTPException(status_code=400, detail="S3 backup is disabled")

    if any(task["status"] == "running" for task in backup_tasks.values()):
        return BackupResponse(success=False, message="Wait for the running backup or validation to finish")

    progress = BackupProgress("checks")

    def do_validation():
        global last_validation
        validator = BackupValidator(
            backup_manager, db_service, load_config()[0], progress, check_processed_files
        )
        try:
            report = validator.run()
        except BackupStopped:
            return {"stopped": True}
        last_validation = report
        session_db = db_service.db_manager.get_session()
        try:
            save_result(session_db, report)
        except Exception as e:
            logger.error(f"Could not remember the validation result: {e}")
        finally:
            session_db.close()

        result = {"validated": True}
        if request.save_log:
            try:
                result["log"] = save_log(report, validation_log_dir())
            except OSError as e:
                logger.error(f"Could not save the validation log: {e}")
                result["log_error"] = str(e)
        return result

    task_id = f"validation_{asyncio.current_task().get_name()}"
    asyncio.create_task(run_backup_task(task_id, task_id, do_validation, category=VALIDATION, progress=progress))
    return BackupResponse(success=True, message="Validating backups", task_id=task_id)


@app.get("/api/validation")
def get_validation():
    """The latest validation report since the server started, and the saved logs."""
    report = last_validation
    if report:
        # Leave out sessions that were backed up again since
        session_db = db_service.db_manager.get_session()
        try:
            done = backed_up_since(session_db, datetime.fromisoformat(report["validated_at"]))
            ignored = ignored_sessions(session_db)
        finally:
            session_db.close()
        report = {**report, "checks": [
            {**check, "sessions": [
                {**s, "ignored": ignored.get(s["session_id"]) == s["state"]}
                for s in check["sessions"] if s["session_id"] not in done
            ]}
            for check in report["checks"]
        ]}
    return {"report": report, "logs": saved_logs(validation_log_dir())}


@app.post("/api/validation/ignored")
def ignore_sessions(request: IgnoreRequest):
    """Ignore changed sessions from the latest validation until they change again."""
    states = {
        s["session_id"]: s["state"]
        for check in (last_validation or {}).get("checks", []) for s in check["sessions"]
        if s["session_id"] in request.session_ids
    }
    if len(states) != len(set(request.session_ids)):
        raise HTTPException(status_code=409, detail="Validate again first")

    session_db = db_service.db_manager.get_session()
    try:
        set_ignored(session_db, states, request.ignored)
    finally:
        session_db.close()
    return {"success": True}


@app.post("/api/validation/logs/delete")
def delete_validation_logs(request: LogNames):
    """Delete saved validation logs."""
    log_dir = validation_log_dir()
    # Only names of actual logs, so nothing else can be deleted
    for name in set(request.names) & set(saved_logs(log_dir)):
        try:
            (log_dir / name).unlink(missing_ok=True)
        except OSError as e:
            logger.error(f"Could not delete {log_dir / name}: {e}")
            raise HTTPException(status_code=500, detail=f"Could not delete {name}: {e}")
    return {"logs": saved_logs(log_dir)}


@app.get("/api/validation/logs/{name}", response_class=PlainTextResponse)
def get_validation_log(name: str):
    """One saved validation log."""
    if name not in saved_logs(validation_log_dir()):
        raise HTTPException(status_code=404, detail="Log not found")
    return (validation_log_dir() / name).read_text(encoding="utf-8")


def _only_in_s3(session_db) -> list:
    """Backup records of processed files that no longer exist locally."""
    rows = session_db.query(S3BackupProcessedFileRecord, ProcessedFile).join(
        ProcessedFile, ProcessedFile.id == S3BackupProcessedFileRecord.processed_file_id
    ).all()

    missing = []
    for record, processed_file in rows:
        path = Path(processed_file.file_path)
        # Without the session folder, the drive is probably just not mounted
        folder = next((p for p in path.parents if p.name == record.processing_session_id), None)
        if not path.exists() and folder and folder.exists():
            missing.append((record, processed_file))
    return missing


@app.get("/api/processed-files/only-in-s3")
def get_files_only_in_s3():
    """Processed files that were deleted locally but still have a copy in S3."""
    if not db_service:
        raise HTTPException(status_code=503, detail="Database not initialized")

    session_db = db_service.db_manager.get_session()
    try:
        return {"files": [
            {
                "id": processed_file.id,
                "session_id": record.processing_session_id,
                "path": processed_file.file_path.split(f"/{record.processing_session_id}/", 1)[-1],
                "s3_key": record.s3_key,
                "size": record.file_size,
                "uploaded_at": record.uploaded_at.isoformat() + "Z" if record.uploaded_at else None
            }
            for record, processed_file in _only_in_s3(session_db)
        ]}
    finally:
        session_db.close()


@app.delete("/api/processed-files/{file_id}/s3-copy")
def delete_s3_copy(file_id: int):
    """Delete the S3 copy and catalog entry of a file that was deleted locally."""
    if not backup_manager or not backup_manager.s3_config.enabled:
        raise HTTPException(status_code=400, detail="S3 backup is disabled")

    session_db = db_service.db_manager.get_session()
    try:
        match = next((m for m in _only_in_s3(session_db) if m[1].id == file_id), None)
        if not match:
            raise HTTPException(status_code=409, detail="This file exists locally or is not in S3")

        record, processed_file = match
        backup_manager.s3_client.delete_object(Bucket=record.s3_bucket, Key=record.s3_key)
        logger.info(f"Deleted S3 copy at the user's request: {record.s3_key}")
        session_db.delete(record)
        session_db.flush()
        session_db.delete(processed_file)
        session_db.commit()
        return {"success": True}
    except HTTPException:
        raise
    except Exception as e:
        session_db.rollback()
        logger.error(f"Error deleting S3 copy of file {file_id}: {e}")
        raise HTTPException(status_code=502, detail=str(e))
    finally:
        session_db.close()


def _restore_manager() -> RestoreManager:
    if not backup_manager or not backup_manager.s3_config.enabled:
        raise HTTPException(status_code=400, detail="S3 backup is disabled")
    return RestoreManager(backup_manager, db_service, load_config()[0])


def _select_for_restore(manager: RestoreManager, ids: List[str]) -> list:
    if not ids:
        raise HTTPException(status_code=400, detail="Nothing selected")
    try:
        return manager.select(ids)
    except KeyError as e:
        raise HTTPException(status_code=404, detail=e.args[0])


@app.get("/api/restore")
def get_restore_items():
    """Everything in S3 that can be restored, with its status."""
    manager = _restore_manager()
    try:
        return {"items": manager.items(), "folder": str(manager.folder), "days": manager.days}
    except Exception as e:
        logger.error(f"Error listing backups to restore: {e}")
        raise HTTPException(status_code=502, detail=str(e))


@app.get("/api/restore/status")
def get_restore_status():
    """Whether there are restores, and when they are checked. Doesn't contact S3."""
    manager = _restore_manager()
    return {
        "active": manager.has_restores(),
        "pending": manager.has_pending(),
        **{f"{key}_check": time.astimezone().isoformat() if time else None for key, time in restore_check.items()},
    }


@app.post("/api/restore/estimate")
def estimate_restore(request: RestoreRequest):
    """Cost and waiting time for thawing and downloading backups."""
    manager = _restore_manager()
    return manager.estimate(_select_for_restore(manager, request.ids))


@app.post("/api/restore/request")
def request_restore(request: RestoreRequest):
    """Ask AWS to thaw backups. This costs money."""
    manager = _restore_manager()
    try:
        return manager.request(
            _select_for_restore(manager, request.ids), request.tier, request.auto_download
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@app.post("/api/restore/auto-download")
def set_restore_auto_download(request: RestoreRequest):
    """Choose whether requested backups are downloaded when they are ready."""
    manager = _restore_manager()
    manager.set_auto_download(_select_for_restore(manager, request.ids), request.auto_download)
    return {"success": True}


async def _start_restore_task(run) -> BackupResponse:
    if any(task["status"] == "running" for task in backup_tasks.values()):
        return BackupResponse(success=False, message="Wait for the running backup, validation or restore to finish")
    progress = BackupProgress("items", downloading=True)
    task_id = f"restore_{datetime.now():%Y%m%d_%H%M%S_%f}"
    asyncio.create_task(
        run_backup_task(task_id, task_id, lambda: run(progress), category=RESTORE, progress=progress)
    )
    return BackupResponse(success=True, message="Started", task_id=task_id)


@app.post("/api/restore/download", response_model=BackupResponse)
async def download_restore(request: RestoreRequest):
    """Download and unpack backups to the restore folder."""
    manager = _restore_manager()
    items = await asyncio.to_thread(_select_for_restore, manager, request.ids)
    return await _start_restore_task(
        lambda progress: {"action": "download", **manager.download(items, progress)}
    )


@app.post("/api/restore/put-back")
async def put_back_restore(request: RestoreRequest):
    """Copy missing files from the restore folder to the library, or count them with dry_run."""
    manager = _restore_manager()
    items = await asyncio.to_thread(_select_for_restore, manager, request.ids)
    if request.dry_run:
        return await asyncio.to_thread(manager.put_back, items, BackupProgress("items"), True)
    return await _start_restore_task(
        lambda progress: {"action": "put_back", **manager.put_back(items, progress)}
    )


@app.post("/api/restore/remove")
def remove_restore(request: RestoreRequest):
    """Delete downloads from the restore folder."""
    if any(task["status"] == "running" for task in backup_tasks.values()):
        raise HTTPException(status_code=409, detail="Wait for the running backup, validation or restore to finish")
    manager = _restore_manager()
    return manager.remove(_select_for_restore(manager, request.ids))


@app.get("/api/database-backups")
def get_database_backups():
    """When the database was last backed up, and what has changed since."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")

    if not backup_manager.s3_config.enabled:
        raise HTTPException(status_code=400, detail="S3 backup is disabled")

    try:
        backups = backup_manager.database_backups()
    except Exception as e:
        logger.error(f"Error listing database backups: {e}")
        raise HTTPException(status_code=502, detail=str(e))

    last = backups[0] if backups else None
    sessions_since = 0
    if last:
        # S3BackupArchive.uploaded_at is in local time
        since = last["uploaded_at"].astimezone().replace(tzinfo=None)
        session_db = db_service.db_manager.get_session()
        try:
            sessions_since = session_db.query(S3BackupArchive).filter(
                S3BackupArchive.uploaded_at > since
            ).count()
        finally:
            session_db.close()

    return {
        "last_backup": last["uploaded_at"].isoformat() if last else None,
        "last_size": last["size"] if last else 0,
        "count": len(backups),
        "oldest_backup": backups[-1]["uploaded_at"].isoformat() if backups else None,
        "keep": backup_manager.database_backups_to_keep,
        "min_age_days": backup_manager.database_backup_min_days,
        # The next backup counts towards the limit too
        "next_removes": len(backup_manager.old_database_backups(
            [{"uploaded_at": datetime.now().astimezone()}, *backups]
        )),
        "sessions_since": sessions_since
    }


@app.post("/api/database-backups/settings")
def update_database_backup_settings(settings: DatabaseBackupSettings):
    """Change which old database backups are deleted. Applies from the next backup."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")

    def change(config):
        config.setdefault("backup_rules", {}).setdefault("database_files", {}).update(
            keep_backups=settings.keep, min_age_days=settings.min_age_days
        )

    try:
        backup_manager.s3_config.update(change)
    except (OSError, ValueError) as e:
        logger.error(f"Could not save the database backup settings: {e}")
        raise HTTPException(status_code=500, detail=f"Could not save: {e}")
    return {"success": True}


@app.post("/api/backup/database", response_model=BackupResponse)
async def backup_database(request: BackupRequest):
    """Backup the SQLite database file."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    
    if not backup_manager.s3_config.enabled:
        raise HTTPException(status_code=400, detail="S3 backup is disabled")
    
    try:
        from config import load_config
        from pathlib import Path
        from datetime import datetime
        
        config, _, _, _ = load_config()
        db_path = Path(config.paths.database_path)
        
        if not db_path.exists():
            return BackupResponse(
                success=False,
                message="Database file not found"
            )
        
        result = await asyncio.to_thread(backup_manager.backup_database, db_path)
        if not result['success']:
            return BackupResponse(success=False, message=result['error'])
        
        message = "Database backed up successfully"
        if result['removed']:
            message += f". Removed {result['removed']} old backup(s)"
        if result.get('cleanup_error'):
            message += f". Old backups could not be removed: {result['cleanup_error']}"
        
        return BackupResponse(success=True, message=message, stats=result)
        
    except Exception as e:
        logger.error(f"Error backing up database: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/api/backup/task/{task_id}")
async def get_backup_task_status(task_id: str):
    """Get the status of a backup task."""
    if task_id not in backup_tasks:
        raise HTTPException(status_code=404, detail="Task not found")

    return with_progress(task_id, backup_tasks[task_id])


@app.post("/api/backup/task/{task_id}/stop")
async def stop_backup_task(task_id: str):
    """Ask a running bulk backup to stop. What is already uploaded is kept."""
    task = backup_tasks.get(task_id)
    if not task or task_id not in backup_progress:
        raise HTTPException(status_code=404, detail="Task not found")

    if task["status"] != "running":
        return {"success": False, "message": "This backup has already finished"}

    logger.info(f"Stopping backup task {task_id}")
    backup_progress[task_id].stop()
    return {"success": True, "message": "Stopping"}


@app.post("/api/cleanup-orphans")
async def cleanup_orphans():
    """Delete archives left in the temp directory by interrupted backups."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")

    if any(task["status"] == "running" for task in backup_tasks.values()):
        raise HTTPException(status_code=409, detail="A backup is running and may be using these files")

    removed = sum(backup_manager.safe_unlink(f) for f in backup_manager.temp_dir.glob("*.tar*"))
    return {"removed": removed}


@app.get("/api/backup/tasks/active")
async def get_active_backup_tasks():
    """Get all active backup tasks."""
    active_tasks = {
        task_id: with_progress(task_id, task_info)
        for task_id, task_info in backup_tasks.items()
        if task_info.get('status') == 'running'
    }
    return {"active_tasks": active_tasks}


@app.get("/api/processing-session/{session_id}/backup-status")
async def get_processing_session_backup_status(session_id: str):
    """Get backup status for a processing session (both intermediate and final files)."""
    if not backup_manager:
        raise HTTPException(status_code=503, detail="Backup manager not initialized")
    
    try:
        from sqlalchemy import func
        from s3_backup.models import S3BackupProcessedFileRecord
        # Import from main models.py
        from models import ProcessedFile
        
        session_db = db_service.db_manager.get_session()
        
        try:
            
            # Check intermediate files backup status
            intermediate_files = session_db.query(ProcessedFile).filter(
                ProcessedFile.processing_session_id == session_id,
                ProcessedFile.subfolder == 'intermediate',
                ProcessedFile.file_type.in_(['jpg', 'jpeg', 'xisf', 'xosm', 'pxiproject'])
            ).all()
            
            intermediate_backed_up = session_db.query(S3BackupProcessedFileRecord).filter(
                S3BackupProcessedFileRecord.processing_session_id == session_id
            ).join(
                ProcessedFile,
                ProcessedFile.id == S3BackupProcessedFileRecord.processed_file_id
            ).filter(
                ProcessedFile.subfolder == 'intermediate'
            ).count()
            
            # Check final files backup status
            final_files = session_db.query(ProcessedFile).filter(
                ProcessedFile.processing_session_id == session_id,
                ProcessedFile.subfolder == 'final',
                ProcessedFile.file_type.in_(['jpg', 'jpeg', 'xisf', 'xosm', 'pxiproject'])
            ).all()
            
            final_backed_up = session_db.query(S3BackupProcessedFileRecord).filter(
                S3BackupProcessedFileRecord.processing_session_id == session_id
            ).join(
                ProcessedFile,
                ProcessedFile.id == S3BackupProcessedFileRecord.processed_file_id
            ).filter(
                ProcessedFile.subfolder == 'final'
            ).count()
            
            # Calculate sizes
            intermediate_total_size = sum(f.file_size or 0 for f in intermediate_files)
            final_total_size = sum(f.file_size or 0 for f in final_files)
            
            intermediate_backed_up_files = session_db.query(ProcessedFile).filter(
                ProcessedFile.processing_session_id == session_id,
                ProcessedFile.subfolder == 'intermediate'
            ).join(
                S3BackupProcessedFileRecord,
                ProcessedFile.id == S3BackupProcessedFileRecord.processed_file_id
            ).all()
            
            final_backed_up_files = session_db.query(ProcessedFile).filter(
                ProcessedFile.processing_session_id == session_id,
                ProcessedFile.subfolder == 'final'
            ).join(
                S3BackupProcessedFileRecord,
                ProcessedFile.id == S3BackupProcessedFileRecord.processed_file_id
            ).all()
            
            intermediate_backed_up_size = sum(f.file_size or 0 for f in intermediate_backed_up_files)
            final_backed_up_size = sum(f.file_size or 0 for f in final_backed_up_files)
            
            return {
                "session_id": session_id,
                "s3_enabled": backup_manager.s3_config.enabled,
                "intermediate": {
                    "total_files": len(intermediate_files),
                    "backed_up_files": intermediate_backed_up,
                    "total_size": intermediate_total_size,
                    "backed_up_size": intermediate_backed_up_size,
                    "is_complete": intermediate_backed_up >= len(intermediate_files) if intermediate_files else False,
                    "backup_percentage": (intermediate_backed_up / len(intermediate_files) * 100) if intermediate_files else 0
                },
                "final": {
                    "total_files": len(final_files),
                    "backed_up_files": final_backed_up,
                    "total_size": final_total_size,
                    "backed_up_size": final_backed_up_size,
                    "is_complete": final_backed_up >= len(final_files) if final_files else False,
                    "backup_percentage": (final_backed_up / len(final_files) * 100) if final_files else 0
                }
            }
            
        finally:
            session_db.close()
            
    except Exception as e:
        logger.error(f"Error getting backup status for processing session {session_id}: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/processing-session/{session_id}/backup-intermediate")
async def backup_processing_intermediate_single(session_id: str, force: bool = Query(False)):
    """Backup intermediate files for a single processing session."""
    if not processing_file_backup:
        raise HTTPException(status_code=503, detail="Processing file backup manager not initialized")

    if not processing_file_backup.s3_config.enabled:
        raise HTTPException(status_code=400, detail="S3 backup is disabled")

    try:
        def do_backup():
            result = processing_file_backup.backup_session_files(
                session_id=session_id,
                subfolders=['intermediate'],
                file_types=None,
                force=force
            )
            return result

        result = await asyncio.to_thread(do_backup)

        return {
            "success": True,
            "message": f"Backup complete for intermediate files",
            "stats": result
        }

    except Exception as e:
        logger.error(f"Error backing up intermediate files for {session_id}: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/api/processing-session/{session_id}/backup-final")
async def backup_processing_final_single(session_id: str, force: bool = Query(False)):
    """Backup final files for a single processing session."""
    if not processing_file_backup:
        raise HTTPException(status_code=503, detail="Processing file backup manager not initialized")

    if not processing_file_backup.s3_config.enabled:
        raise HTTPException(status_code=400, detail="S3 backup is disabled")

    try:
        def do_backup():
            result = processing_file_backup.backup_session_files(
                session_id=session_id,
                subfolders=['final'],
                file_types=None,
                force=force
            )
            return result

        result = await asyncio.to_thread(do_backup)

        return {
            "success": True,
            "message": f"Backup complete for final files",
            "stats": result
        }

    except Exception as e:
        logger.error(f"Error backing up final files for {session_id}: {e}")
        raise HTTPException(status_code=500, detail=str(e))

if __name__ == "__main__":
    import uvicorn
    import os
    bind_host = os.environ.get('ASTROCAT_BIND_HOST', '127.0.0.1')
    port = int(os.environ.get('ASTROCAT_S3_BACKUP_PORT', '8083'))
    uvicorn.run(app, host=bind_host, port=port)