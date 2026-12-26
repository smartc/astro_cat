"""
Processed file cataloger core functionality.

Handles scanning processing session folders for output files and
cataloging them with metadata extraction.
"""

import json
import logging
from datetime import datetime
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import sessionmaker
from tqdm import tqdm

# Import from main models.py
from models import Base, ProcessingSession, ProcessedFile
from .metadata_extractor import (
    calculate_md5,
    extract_processed_file_metadata,
    get_directory_size,
    last_modified,
)

logger = logging.getLogger(__name__)


class ProcessedFileCataloger:
    """Catalogs processed output files from astrophotography sessions."""
    
    # Supported file extensions
    SUPPORTED_EXTENSIONS = {
        '.jpg': 'jpg',
        '.jpeg': 'jpeg',
        '.xisf': 'xisf',
        '.xosm': 'xosm',
    }
    
    # Project folder extension
    PROJECT_EXTENSION = '.pxiproject'
    
    # Subfolders to scan
    TARGET_SUBFOLDERS = ['final', 'intermediate']
    
    def __init__(self, database_path: str):
        """
        Initialize cataloger.
        
        Args:
            database_path: Path to SQLite database
        """
        self.db_path = database_path
        self.engine = create_engine(f'sqlite:///{database_path}', connect_args={'timeout': 30})
        self.Session = sessionmaker(bind=self.engine)
        
        # Sessions left alone because their files seem to be unavailable
        self.unavailable_sessions = []
        
        # Stats
        self.stats = {
            'sessions_scanned': 0,
            'files_found': 0,
            'files_cataloged': 0,
            'files_updated': 0,
            'files_skipped': 0,
            'files_moved': 0,
            'files_removed': 0,
            'files_only_in_s3': 0,
            'errors': 0,
        }
    
    def init_database(self):
        """Create database tables if they don't exist."""
        Base.metadata.create_all(self.engine)
        logger.info("Database tables created/verified")
    
    def get_processing_sessions(self, processing_dir: Path, 
                               session_id: Optional[str] = None) -> List[Dict]:
        """
        Get processing sessions to scan.
        
        Args:
            processing_dir: Root processing directory
            session_id: Optional specific session ID to process
            
        Returns:
            List of session dictionaries with id and folder_path
        """
        session = self.Session()
        try:
            query = session.query(ProcessingSession)
            
            if session_id:
                query = query.filter(ProcessingSession.id == session_id)
            
            sessions = query.all()
            
            result = []
            for ps in sessions:
                # Verify folder exists
                folder_path = Path(ps.folder_path)
                if folder_path.exists():
                    result.append({
                        'id': ps.id,
                        'name': ps.name,
                        'folder_path': folder_path,
                        'objects': json.loads(ps.objects) if ps.objects else []
                    })
                else:
                    logger.warning(f"Session folder not found: {ps.folder_path}")
                    self.unavailable_sessions.append(ps.id)
            
            return result
            
        finally:
            session.close()
    
    def discover_files(self, session_folder: Path) -> List[Tuple[Path, str, str]]:
        """
        Discover processable files in a session folder.
        
        Args:
            session_folder: Path to processing session folder
            
        Returns:
            List of tuples: (file_path, file_type, subfolder)
        """
        discovered = []
        
        # Scan target subfolders
        for subfolder in self.TARGET_SUBFOLDERS:
            subfolder_path = session_folder / subfolder
            
            if not subfolder_path.exists():
                continue
            
            # Find .pxiproject folders first (they appear as directories)
            pxiproject_folders = set()
            for item in sorted(subfolder_path.rglob(f'*{self.PROJECT_EXTENSION}')):
                if item.is_dir() and not item.is_symlink() and not pxiproject_folders.intersection(item.parents):
                    discovered.append((item, 'pxiproject', subfolder))
                    pxiproject_folders.add(item)
            
            # Find regular files with supported extensions
            # Skip any files that are inside a .pxiproject folder
            for ext, file_type in self.SUPPORTED_EXTENSIONS.items():
                for filepath in subfolder_path.rglob(f'*{ext}'):
                    if filepath.is_file() and not self._is_link_within(filepath, session_folder):
                        # Check if this file is inside any .pxiproject folder
                        inside_pxiproject = any(
                            pxiproject in filepath.parents 
                            for pxiproject in pxiproject_folders
                        )
                        if not inside_pxiproject:
                            discovered.append((filepath, file_type, subfolder))
        
        return discovered
    
    @staticmethod
    def _is_link_within(filepath: Path, session_folder: Path) -> bool:
        """Check for a link to a file that is cataloged under its own path."""
        return filepath.is_symlink() and session_folder.resolve() in filepath.resolve().parents
    
    def detect_associated_object(self, filename: str, 
                                session_objects: List[str]) -> Optional[str]:
        """
        Auto-detect which object a file is associated with.
        
        Looks for object names in the filename.
        
        Args:
            filename: Name of the processed file
            session_objects: List of objects in the session
            
        Returns:
            Associated object name or None
        """
        if not session_objects:
            return None
        
        filename_lower = filename.lower()
        
        # Look for object names in filename
        for obj in session_objects:
            if obj.lower() in filename_lower:
                return obj
        
        # If only one object in session, assume it's that one
        if len(session_objects) == 1:
            return session_objects[0]
        
        return None
    
    def catalog_file(self, filepath: Path, file_type: str,
                    session_id: str, subfolder: str,
                    session_objects: List[str]) -> bool:
        """
        Catalog a single file.

        Args:
            filepath: Path to file
            file_type: Type of file
            session_id: Processing session ID
            subfolder: Subfolder (final/intermediate)
            session_objects: Objects in the session

        Returns:
            True if cataloged/updated, False if skipped
        """
        session = self.Session()
        try:
            # Check if already cataloged
            existing = session.query(ProcessedFile).filter(
                ProcessedFile.file_path == str(filepath)
            ).first()

            if existing:
                # Check if modified since last catalog
                if not self._is_modified(existing, filepath):
                    # File unchanged - skip it (shouldn't happen often due to pre-filtering)
                    return False

                # File modified, update it
                logger.info(f"Updating modified file: {filepath.name}")
                self._update_file_record(session, existing, filepath, file_type,
                                       subfolder, session_objects)
                self.stats['files_updated'] += 1
                return True

            # New file, catalog it
            logger.info(f"Cataloging: {filepath.name}")
            
            # Extract metadata
            metadata = extract_processed_file_metadata(filepath, file_type)
            
            # Detect associated object
            associated_object = self.detect_associated_object(
                filepath.name, session_objects
            )
            
            # Create database record
            processed_file = ProcessedFile(
                processing_session_id=session_id,
                file_path=metadata['file_path'],
                filename=metadata['filename'],
                file_type=metadata['file_type'],
                subfolder=subfolder,
                file_size=metadata['file_size'],
                created_date=metadata['created_date'],
                modified_date=metadata['modified_date'],
                md5sum=metadata['md5sum'],
                has_companion=metadata['has_companion'],
                companion_path=metadata['companion_path'],
                companion_size=metadata['companion_size'],
                image_width=metadata['image_width'],
                image_height=metadata['image_height'],
                bit_depth=metadata['bit_depth'],
                color_space=metadata['color_space'],
                associated_object=associated_object,
                processing_stage=subfolder,  # final or intermediate
                metadata_json=metadata['metadata_json'],
            )
            
            session.add(processed_file)
            session.commit()
            
            self.stats['files_cataloged'] += 1
            return True
            
        except Exception as e:
            session.rollback()
            logger.error(f"Error cataloging {filepath}: {e}")
            self.stats['errors'] += 1
            return False
            
        finally:
            session.close()
    
    def _update_file_record(self, session, existing: ProcessedFile,
                          filepath: Path, file_type: str,
                          subfolder: str, session_objects: List[str]):
        """Update an existing file record."""
        metadata = extract_processed_file_metadata(filepath, file_type)

        # Update fields
        existing.file_size = metadata['file_size']
        existing.modified_date = metadata['modified_date']
        existing.md5sum = metadata['md5sum']
        existing.has_companion = metadata['has_companion']
        existing.companion_path = metadata['companion_path']
        existing.companion_size = metadata['companion_size']
        existing.image_width = metadata['image_width']
        existing.image_height = metadata['image_height']
        existing.bit_depth = metadata['bit_depth']
        existing.color_space = metadata['color_space']
        existing.metadata_json = metadata['metadata_json']
        existing.updated_at = datetime.utcnow()

        # Re-detect associated object in case it changed
        associated_object = self.detect_associated_object(
            filepath.name, session_objects
        )
        if associated_object:
            existing.associated_object = associated_object

        session.commit()

    @staticmethod
    def _is_modified(existing: ProcessedFile, filepath: Path) -> bool:
        """Check if a file changed since it was cataloged, including to an older copy."""
        if not existing.modified_date:
            return True
        return abs((last_modified(filepath) - existing.modified_date).total_seconds()) > 1

    def _reconcile_missing(self, session_id: str, discovered: List[Tuple[Path, str, str]]):
        """
        Update entries whose files were moved, renamed or deleted.

        Moved files are matched by content and keep their entry, so they are
        not uploaded again. Entries for deleted files are removed, unless
        there is a copy in S3: those are kept, because the entry is the record
        of that copy.
        """
        session = self.Session()
        try:
            entries = session.query(ProcessedFile).filter(
                ProcessedFile.processing_session_id == session_id
            ).all()
            backed_up = self._backed_up_ids(session)
            by_path = {entry.file_path for entry in entries}
            projects = {path for path, file_type, _ in discovered if file_type == 'pxiproject'}

            missing = []
            for entry in entries:
                path = Path(entry.file_path)
                if not path.exists():
                    missing.append(entry)
                elif projects.intersection(path.parents) and entry.id not in backed_up:
                    # Now part of a project folder, which has its own entry
                    session.delete(entry)
                    self.stats['files_removed'] += 1

            for path, file_type, subfolder in discovered:
                if not missing:
                    break
                if str(path) in by_path:
                    continue
                match = self._find_moved(path, file_type, missing)
                if match:
                    logger.info(f"  Moved: {match.file_path} -> {path}")
                    match.file_path = str(path)
                    match.filename = path.name
                    match.subfolder = match.processing_stage = subfolder
                    if match.companion_path:
                        match.companion_path = str(path.with_suffix('.data'))
                    missing.remove(match)
                    self.stats['files_moved'] += 1

            gone = [entry for entry in missing if entry.id not in backed_up]
            if len(missing) >= 3 and len(missing) == len(entries):
                logger.warning(f"  Every file in {session_id} is missing, so its entries were left alone")
                self.unavailable_sessions.append(session_id)
            else:
                for entry in gone:
                    logger.info(f"  Removed entry for deleted file: {entry.file_path}")
                    session.delete(entry)
                self.stats['files_removed'] += len(gone)
                self.stats['files_only_in_s3'] += len(missing) - len(gone)

            session.commit()
        except Exception as e:
            session.rollback()
            logger.error(f"Error checking for missing files in {session_id}: {e}")
            self.stats['errors'] += 1
        finally:
            session.close()

    def _backed_up_ids(self, session) -> set:
        """IDs of files with a copy in S3."""
        if not inspect(self.engine).has_table('s3_backup_processed_file_records'):
            return set()
        return {row[0] for row in session.execute(
            text("SELECT processed_file_id FROM s3_backup_processed_file_records")
        )}

    @staticmethod
    def _find_moved(path: Path, file_type: str, missing: List[ProcessedFile]) -> Optional[ProcessedFile]:
        """Find the missing entry that a new file is a moved copy of."""
        is_project = file_type in ('pxiproject', 'xosm')
        if is_project:
            size = get_directory_size(path) if path.is_dir() else path.stat().st_size
            data_folder = path.with_suffix('.data')
            if file_type == 'xosm' and data_folder.is_dir():
                size += get_directory_size(data_folder)
        else:
            size = path.stat().st_size

        candidates = [e for e in missing if e.file_type == file_type and e.file_size == size and size]
        if not candidates:
            return None

        if is_project:
            # Too big to compare by content, but the contents keep their dates
            modified = last_modified(path)
            return next((
                e for e in candidates if e.modified_date and
                (e.filename == path.name or abs((modified - e.modified_date).total_seconds()) <= 1)
            ), None)

        md5sum = calculate_md5(path)
        return next((e for e in candidates if e.md5sum == md5sum), None)

    def _filter_files_needing_processing(self, discovered_files: List[Tuple[Path, str, str]],
                                        session_id: str) -> List[Tuple[Path, str, str]]:
        """
        Filter discovered files to only those that need processing.

        Args:
            discovered_files: List of (filepath, file_type, subfolder) tuples
            session_id: Processing session ID

        Returns:
            Filtered list of files that need cataloging (new or modified)
        """
        if not discovered_files:
            return []

        session = self.Session()
        try:
            # Get all existing files for this session from database
            existing_files = session.query(ProcessedFile).filter(
                ProcessedFile.processing_session_id == session_id
            ).all()

            # Create a map of file_path -> ProcessedFile for quick lookup
            existing_map = {pf.file_path: pf for pf in existing_files}

            # Filter to only files that need processing
            files_to_process = []
            for filepath, file_type, subfolder in discovered_files:
                filepath_str = str(filepath)

                # Check if file exists in database
                existing = existing_map.get(filepath_str)

                if not existing:
                    # New file - needs processing
                    files_to_process.append((filepath, file_type, subfolder))
                else:
                    # File exists - check if modified
                    if self._is_modified(existing, filepath):
                        # Modified file - needs processing
                        files_to_process.append((filepath, file_type, subfolder))
                    # else: unchanged file - skip it

            return files_to_process

        finally:
            session.close()

    def catalog_session(self, session_info: Dict, on_file: Optional[Callable[[str], None]] = None) -> int:
        """
        Catalog all files in a processing session.

        Args:
            session_info: Session information dictionary
            on_file: Called with each file name before cataloging it. Raising stops the scan

        Returns:
            Number of files cataloged
        """
        logger.info(f"Scanning session: {session_info['name']} ({session_info['id']})")

        folder_path = session_info['folder_path']
        session_objects = session_info['objects']

        # Discover files
        discovered_files = self.discover_files(folder_path)

        # Before adding new files, so that moved ones keep their entry
        self._reconcile_missing(session_info['id'], discovered_files)

        if not discovered_files:
            logger.info(f"  No processable files found")
            return 0

        logger.info(f"  Found {len(discovered_files)} file(s)")
        self.stats['files_found'] += len(discovered_files)

        # Filter to only files that need processing (new or modified)
        files_to_process = self._filter_files_needing_processing(
            discovered_files, session_info['id']
        )

        if not files_to_process:
            logger.info(f"  All files already cataloged (no changes)")
            # All files were skipped
            self.stats['files_skipped'] += len(discovered_files)
            return 0

        logger.info(f"  Processing {len(files_to_process)} new/modified file(s)")
        if len(files_to_process) < len(discovered_files):
            skipped_count = len(discovered_files) - len(files_to_process)
            logger.info(f"  Skipping {skipped_count} unchanged file(s)")
            self.stats['files_skipped'] += skipped_count

        # Catalog each file with progress bar (only for files that need processing)
        cataloged = 0
        with tqdm(total=len(files_to_process), desc="Cataloging files", unit="file") as pbar:
            for filepath, file_type, subfolder in files_to_process:
                if on_file:
                    on_file(filepath.name)
                if self.catalog_file(filepath, file_type, session_info['id'],
                                   subfolder, session_objects):
                    cataloged += 1
                pbar.update(1)

        return cataloged
    
    def check_all(self, on_file: Optional[Callable[[str], None]] = None) -> Dict:
        """Bring the catalog up to date with every session folder.

        Returns:
            Counts of what changed
        """
        for session_info in self.get_processing_sessions(None):
            if on_file:
                on_file(session_info['id'])
            self.catalog_session(session_info, on_file)
        return self.summary()
    
    def summary(self) -> Dict:
        """What the scan changed."""
        return {
            'new': self.stats['files_cataloged'],
            'updated': self.stats['files_updated'],
            'moved': self.stats['files_moved'],
            'removed': self.stats['files_removed'],
            'only_in_s3': self.stats['files_only_in_s3'],
            'errors': self.stats['errors'],
            'unavailable_sessions': self.unavailable_sessions,
        }
    
    def run(self, processing_dir: Path, session_id: Optional[str] = None):
        """
        Run the cataloger.
        
        Args:
            processing_dir: Root processing directory
            session_id: Optional specific session to process
        """
        logger.info("=" * 70)
        logger.info("PROCESSED FILE CATALOGER")
        logger.info("=" * 70)
        
        # Get sessions to process
        sessions = self.get_processing_sessions(processing_dir, session_id)
        
        if not sessions:
            logger.warning("No processing sessions found to scan")
            return
        
        logger.info(f"Found {len(sessions)} session(s) to scan")
        logger.info("")
        
        # Process each session
        if len(sessions) > 1:
            # Multiple sessions - show session progress bar
            with tqdm(total=len(sessions), desc="Processing sessions", unit="session") as session_pbar:
                for session_info in sessions:
                    self.catalog_session(session_info)
                    self.stats['sessions_scanned'] += 1
                    session_pbar.update(1)
        else:
            # Single session - no session-level progress bar needed
            for session_info in sessions:
                self.catalog_session(session_info)
                self.stats['sessions_scanned'] += 1
        
        # Print summary
        self.print_summary()
    
    def print_summary(self):
        """Print cataloging summary."""
        logger.info("")
        logger.info("=" * 70)
        logger.info("CATALOGING SUMMARY")
        logger.info("=" * 70)
        logger.info(f"Sessions scanned:     {self.stats['sessions_scanned']}")
        logger.info(f"Files found:          {self.stats['files_found']}")
        logger.info(f"Files cataloged:      {self.stats['files_cataloged']}")
        logger.info(f"Files updated:        {self.stats['files_updated']}")
        logger.info(f"Files skipped:        {self.stats['files_skipped']}")
        logger.info(f"Errors:               {self.stats['errors']}")
        logger.info("=" * 70)