"""Processing session management for FITS Cataloger - Enhanced version."""

import os
import json
import hashlib
import logging
from pathlib import Path
from datetime import datetime, timedelta
from typing import List, Dict, Optional, Tuple, Set
from dataclasses import dataclass
from collections import defaultdict

import click
from sqlalchemy.orm import Session

import flat_grouping
from models import DatabaseService, FitsFile, ProcessingSession, ProcessingSessionFile
from config import Config

logger = logging.getLogger(__name__)


@dataclass
class ProcessingSessionInfo:
    """Information about a processing session."""
    id: str
    name: str
    objects: List[str]
    total_files: int
    lights: int
    darks: int
    flats: int
    bias: int
    folder_path: str
    status: str
    created_at: datetime
    notes: Optional[str] = None
    version: int = 1
    astrobin_url: Optional[str] = None
    social_urls: List[str] = None
    processing_started: Optional[datetime] = None
    processing_completed: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    def __post_init__(self):
        """Ensure social_urls is a list."""
        if self.social_urls is None:
            self.social_urls = []



@dataclass
class CalibrationMatch:
    """Information about matched calibration files."""
    capture_session_id: str
    camera: str
    telescope: Optional[str]
    filters: List[str]
    capture_date: str
    frame_type: str
    file_count: int
    exposure_times: List[float]  # For darks
    files: List[FitsFile]
    matched_light_dates: Optional[List[str]] = None
    days_from_lights: Optional[int] = None


class ProcessingSessionManager:
    """Manages processing sessions and file staging."""
    
    def __init__(self, config: Config, db_service: DatabaseService):
        self.config = config
        self.db_service = db_service
        self.processing_base_path = Path(config.paths.processing_dir)
        
        # Ensure processing directory exists
        self.processing_base_path.mkdir(parents=True, exist_ok=True)
        
    def generate_session_id(self, name: str) -> str:
        """Generate a unique session ID with date prefix and hash suffix."""
        date_prefix = datetime.now().strftime('%Y%m%d')
        
        # Create hash from name + timestamp for uniqueness
        hash_input = f"{name}_{datetime.now().isoformat()}"
        name_hash = hashlib.md5(hash_input.encode()).hexdigest()[:8].upper()
        
        session_id = f"{date_prefix}_{name_hash}"
        return session_id
    
    
    def validate_file_selection(self, file_ids: List[int], session_id: Optional[str] = None) -> Tuple[List[FitsFile], Dict[str, str]]:
        """Validate file selection and return files with any warnings."""
        # Callers may repeat an ID (e.g. one flat set matching two groups of nights)
        file_ids = list(dict.fromkeys(file_ids))
        session = self.db_service.db_manager.get_session()
        warnings = {}
        
        try:
            # Get all requested files
            files = session.query(FitsFile).filter(FitsFile.id.in_(file_ids)).all()
            
            if len(files) != len(file_ids):
                found_ids = {f.id for f in files}
                missing_ids = set(file_ids) - found_ids
                warnings['missing_files'] = f"Files not found: {missing_ids}"
            
            # Check for missing files on disk
            missing_on_disk = []
            for file_obj in files:
                file_path = Path(file_obj.folder) / file_obj.file
                if not file_path.exists():
                    missing_on_disk.append(str(file_path))
            
            if missing_on_disk:
                warnings['missing_on_disk'] = f"Files not found on disk: {missing_on_disk}"
            
            # NEW: Check for files already in THIS SPECIFIC session (if session_id provided)
            if session_id:
                existing_in_session = session.query(ProcessingSessionFile.fits_file_id).filter(
                    ProcessingSessionFile.fits_file_id.in_(file_ids),
                    ProcessingSessionFile.processing_session_id == session_id
                ).all()
                
                if existing_in_session:
                    duplicate_ids = {row[0] for row in existing_in_session}
                    warnings['already_in_session'] = f"Files already in this session: {duplicate_ids}"
            
            return files, warnings
            
        finally:
            session.close()

    def create_processing_session(self, name: str, file_ids: Optional[List[int]] = None, 
                                notes: Optional[str] = None) -> ProcessingSessionInfo:
        """Create a new processing session with selected files.
        
        Args:
            name: Name of the processing session
            file_ids: Optional list of file IDs to include. If None or empty, creates an empty session.
            notes: Optional notes for the session
        """
        # Handle empty or None file_ids
        if file_ids is None:
            file_ids = []
        
        files = []
        frame_counts = {'LIGHT': 0, 'DARK': 0, 'FLAT': 0, 'BIAS': 0}
        objects = []
        
        # Only validate and process files if file_ids is not empty
        if file_ids:
            # Validate files
            files, warnings = self.validate_file_selection(file_ids)
            
            if warnings:
                warning_msg = "; ".join(warnings.values())
                logger.warning(f"Processing session creation warnings: {warning_msg}")
                if 'missing_files' in warnings or 'missing_on_disk' in warnings:
                    raise ValueError(f"Cannot create session: {warning_msg}")
            
            # Determine objects in this session
            for f in files:
                if f.object and f.object != 'CALIBRATION':
                    if f.object not in objects:
                        objects.append(f.object)
            
            # Count frame types
            for file_obj in files:
                frame_type = file_obj.frame_type or 'UNKNOWN'
                if frame_type in frame_counts:
                    frame_counts[frame_type] += 1
        
        # Generate session ID and create folder structure
        session_id = self.generate_session_id(name)
        session_folder = self.processing_base_path / session_id
        
        # Create folder structure
        self._create_folder_structure(session_folder)
        
        session = self.db_service.db_manager.get_session()
        
        try:
            # Create processing session record
            processing_session = ProcessingSession(
                id=session_id,
                name=name,
                objects=json.dumps(objects),
                notes=notes,
                status='not_started',
                version=1,
                folder_path=str(session_folder)
            )
            session.add(processing_session)
            
            # Only stage files if we have any
            if files:
                # Stage files and create symbolic links
                staged_files = self._stage_files(session_folder, files, session_id, grouped=True)
                
                # Create processing session file records
                for staged_file in staged_files:
                    ps_file = ProcessingSessionFile(
                        processing_session_id=session_id,
                        fits_file_id=staged_file['fits_file_id'],
                        original_path=staged_file['original_path'],
                        original_filename=staged_file['original_filename'],
                        staged_path=staged_file['staged_path'],
                        staged_filename=staged_file['staged_filename'],
                        subfolder=staged_file['subfolder'],
                        file_size=staged_file['file_size'],
                        frame_type=staged_file['frame_type']
                    )
                    session.add(ps_file)
            
            # Create session info file
            self._create_session_info_file(session_folder, session_id, name, objects, 
                                         frame_counts, notes, files)
            
            session.commit()
            
            if files:
                logger.info(f"Created processing session {session_id} with {len(files)} files")
                self._regroup_after_change(session_id)
            else:
                logger.info(f"Created empty processing session {session_id}")
            
            return ProcessingSessionInfo(
                id=session_id,
                name=name,
                objects=objects,
                total_files=len(files),
                lights=frame_counts['LIGHT'],
                darks=frame_counts['DARK'],
                flats=frame_counts['FLAT'],
                bias=frame_counts['BIAS'],
                folder_path=str(session_folder),
                status='not_started',
                created_at=datetime.now(),
                notes=notes
            )
            
        except Exception as e:
            session.rollback()
            # Clean up created folder if session creation failed
            if session_folder.exists():
                import shutil
                shutil.rmtree(session_folder)
            raise e
        finally:
            session.close()
    
    def add_files_to_session(self, session_id: str, file_ids: List[int]) -> bool:
        """Add additional files to an existing processing session."""
        # Validate files - NOW PASS THE SESSION_ID
        files, warnings = self.validate_file_selection(file_ids, session_id)
        
        if warnings:
            warning_msg = "; ".join(warnings.values())
            logger.warning(f"Add files warnings: {warning_msg}")
            # Check for critical errors including duplicates in same session
            if 'missing_files' in warnings or 'missing_on_disk' in warnings or 'already_in_session' in warnings:
                raise ValueError(f"Cannot add files: {warning_msg}")
        
        session = self.db_service.db_manager.get_session()
        
        try:
            # Get existing processing session
            ps = session.query(ProcessingSession).filter(
                ProcessingSession.id == session_id
            ).first()
            
            if not ps:
                return False
            
            session_folder = Path(ps.folder_path)
            
            # Update objects list
            existing_objects = json.loads(ps.objects) if ps.objects else []
            new_objects = []
            for f in files:
                if f.object and f.object != 'CALIBRATION':
                    if f.object not in existing_objects and f.object not in new_objects:
                        new_objects.append(f.object)
            
            if new_objects:
                all_objects = existing_objects + new_objects
                ps.objects = json.dumps(all_objects)
            
            # Stage new files, keeping the layout the session already uses
            grouped = self.is_flat_grouped(session, ps)
            staged_files = self._stage_files(session_folder, files, session_id, grouped)
            
            # Create processing session file records
            for staged_file in staged_files:
                ps_file = ProcessingSessionFile(
                    processing_session_id=session_id,
                    fits_file_id=staged_file['fits_file_id'],
                    original_path=staged_file['original_path'],
                    original_filename=staged_file['original_filename'],
                    staged_path=staged_file['staged_path'],
                    staged_filename=staged_file['staged_filename'],
                    subfolder=staged_file['subfolder'],
                    file_size=staged_file['file_size'],
                    frame_type=staged_file['frame_type']
                )
                session.add(ps_file)
            
            ps.updated_at = datetime.now()
            session.commit()
            
            # Update session info file
            self._update_session_info_file(session_folder, ps)
            
            logger.info(f"Added {len(files)} files to processing session {session_id}")
            if grouped:
                self._regroup_after_change(session_id)
            return True
            
        except Exception as e:
            session.rollback()
            logger.error(f"Failed to add files to session {session_id}: {e}")
            raise
        finally:
            session.close()
    
    def _flat_group_rows(self, session, session_id: str) -> List[Tuple[ProcessingSessionFile, FitsFile]]:
        """The session's lights and flats, with their catalog records."""
        return session.query(ProcessingSessionFile, FitsFile).join(
            FitsFile, FitsFile.id == ProcessingSessionFile.fits_file_id
        ).filter(
            ProcessingSessionFile.processing_session_id == session_id,
            ProcessingSessionFile.subfolder.in_(['lights', 'flats'])
        ).order_by(ProcessingSessionFile.id).all()

    def is_flat_grouped(self, session, ps: ProcessingSession) -> bool:
        """Whether a session's lights and flats are staged in FLATSET folders."""
        paths = session.query(ProcessingSessionFile.staged_path).filter(
            ProcessingSessionFile.processing_session_id == ps.id,
            ProcessingSessionFile.subfolder.in_(['lights', 'flats'])
        ).all()
        return flat_grouping.uses_grouping(Path(ps.folder_path), [p for (p,) in paths])

    def group_flats(self, session_id: str, dry_run: bool = False) -> Optional[Dict]:
        """
        Stage each light alongside its flats in raw/FLATSET_<date> folders.

        Works on either layout, so it both converts older sessions and re-sorts
        grouped ones after their files change. Returns None if there is no such
        session, otherwise the groups and the number of files moved.
        """
        session = self.db_service.db_manager.get_session()
        moves = []
        try:
            ps = session.query(ProcessingSession).filter(ProcessingSession.id == session_id).first()
            if not ps:
                return None

            folder = Path(ps.folder_path)
            rows = self._flat_group_rows(session, session_id)
            assignment, groups = flat_grouping.plan_groups(rows)
            untracked = flat_grouping.untracked_files(folder, [p.staged_path for p, _ in rows])

            if not dry_run:
                moves = flat_grouping.move_files(folder, rows, assignment)
                try:
                    session.commit()
                except Exception:
                    flat_grouping.undo_moves(moves)
                    raise
                flat_grouping.remove_empty_folders(folder)
                self._update_session_info_file(folder, ps)
                logger.info(f"Grouped flats for {session_id}: {len(groups)} groups, {len(moves)} files moved")

            return {'groups': groups, 'moved': len(moves), 'untracked': len(untracked)}
        except Exception:
            session.rollback()
            raise
        finally:
            session.close()

    def _regroup_after_change(self, session_id: str) -> None:
        """Re-sort a grouped session; the files are already saved, so only log failures."""
        try:
            self.group_flats(session_id)
        except Exception as e:
            logger.error(f"Could not group flats for {session_id}: {e}", exc_info=True)

    def _raw_tree(self, session_id: str) -> str:
        """Folder diagram for the session notes."""
        session = self.db_service.db_manager.get_session()
        try:
            ps = session.query(ProcessingSession).filter(ProcessingSession.id == session_id).first()
            grouped = ps is None or self.is_flat_grouped(session, ps)  # new sessions are grouped
        finally:
            session.close()
        return flat_grouping.GROUPED_TREE if grouped else flat_grouping.UNGROUPED_TREE

    def find_matching_calibration(self, session_id: str) -> Dict[str, List]:
        """Find matching calibration files for combinations not already covered in the session."""
        session = self.db_service.db_manager.get_session()
        
        try:
            # Get ALL files in the processing session (both lights and existing calibration)
            existing_files = session.query(FitsFile).join(ProcessingSessionFile).filter(
                ProcessingSessionFile.processing_session_id == session_id
            ).all()
            
            # Build sets of what calibration combinations are ALREADY COVERED
            covered_darks = set()  # (camera, exposure) tuples
            session_flats = []     # flats already in the session (covered per night)
            covered_bias = set()   # camera names
            
            light_files = []
            
            for f in existing_files:
                if f.frame_type == 'LIGHT':
                    light_files.append(f)
                elif f.frame_type == 'DARK':
                    if f.camera and f.camera != 'UNKNOWN' and f.exposure is not None:
                        covered_darks.add((f.camera, f.exposure))
                elif f.frame_type == 'FLAT':
                    session_flats.append(f)
                elif f.frame_type == 'BIAS':
                    if f.camera and f.camera != 'UNKNOWN':
                        covered_bias.add(f.camera)
            
            if not light_files:
                return {
                    'darks': [], 
                    'flats': [], 
                    'bias': [],
                    'already_has': {
                        'darks': len(covered_darks) > 0,
                        'flats': len(session_flats) > 0,
                        'bias': len(covered_bias) > 0
                    }
                }
            
            # Build sets of what calibration combinations are NEEDED based on lights
            needed_darks = set()
            flat_nights = defaultdict(set)  # (camera, telescope, filter) -> light dates
            needed_bias = set()
            
            light_sessions = set()
            light_dates = set()

            for f in light_files:
                if f.imaging_session_id:
                    light_sessions.add(f.imaging_session_id)
                if f.obs_date:
                    light_dates.add(f.obs_date)
                    
                if f.camera and f.camera != 'UNKNOWN':
                    needed_bias.add(f.camera)
                    
                    if f.exposure is not None:
                        needed_darks.add((f.camera, f.exposure))
                        
                    if (f.telescope and f.telescope != 'UNKNOWN' and 
                        f.filter and f.filter not in ['UNKNOWN', 'NONE']):
                        if f.obs_date:
                            flat_nights[(f.camera, f.telescope, f.filter)].add(f.obs_date)
            
            # Calculate GAPS - what's needed but not covered
            gap_darks = needed_darks - covered_darks
            gap_bias = needed_bias - covered_bias
            
            logger.info(f"Calibration analysis for session {session_id}:")
            logger.info(f"  Already covered - Darks: {covered_darks}, Bias: {covered_bias}; flat files in session: {len(session_flats)}")
            logger.info(f"  Needed - Darks: {needed_darks}, Flats: {set(flat_nights)}, Bias: {needed_bias}")
            logger.info(f"  Gaps to fill - Darks: {gap_darks}, Bias: {gap_bias} (flats are checked per night)")
            
            # Only search for calibration that fills the gaps
            matches = {
                'darks': self._find_matching_darks(session, light_sessions, gap_darks, light_dates),
                'flats': self._find_matching_flats(session, flat_nights, session_flats),
                'bias': self._find_matching_bias(session, light_sessions, gap_bias, light_dates),
                'already_has': {
                    'darks': len(covered_darks) > 0,
                    'flats': len(session_flats) > 0,
                    'bias': len(covered_bias) > 0
                }
            }
            
            return matches
            
        finally:
            session.close()


    def _find_closest_calibration_for_dates(self, calibration_files: List[FitsFile], 
                                           target_dates: List[str],
                                           max_days: Optional[int] = None) -> Optional[Tuple[List[FitsFile], int]]:
        """
        Find the calibration files closest in time to the target dates.
        
        Args:
            calibration_files: List of potential calibration files
            target_dates: List of target observation dates (YYYY-MM-DD)
            max_days: Maximum allowed days difference (None = no limit)
            
        Returns:
            Tuple of (matching files, days_difference) or None if no match within range
        """
        if not calibration_files or not target_dates:
            return None
        
        # Calculate the median date of the target light frames
        target_datetimes = []
        for date_str in target_dates:
            try:
                target_datetimes.append(datetime.strptime(date_str, '%Y-%m-%d'))
            except:
                continue
        
        if not target_datetimes:
            return None
        
        target_datetimes.sort()
        median_target = target_datetimes[len(target_datetimes) // 2]
        
        # Group calibration files by session and find closest
        by_session = defaultdict(list)
        for f in calibration_files:
            if f.obs_date:
                sid = f.imaging_session_id or 'UNKNOWN'
                by_session[sid].append(f)
        
        closest_match = None
        closest_days = None
        
        for sid, session_files in by_session.items():
            # Get median date of this calibration session
            cal_dates = []
            for f in session_files:
                if f.obs_date:
                    try:
                        cal_dates.append(datetime.strptime(f.obs_date, '%Y-%m-%d'))
                    except:
                        continue
            
            if not cal_dates:
                continue
            
            cal_dates.sort()
            median_cal = cal_dates[len(cal_dates) // 2]
            
            days_diff = abs((median_cal - median_target).days)
            
            # Check if within max_days limit (if specified)
            if max_days is not None and days_diff > max_days:
                continue
            
            # Track closest match
            if closest_days is None or days_diff < closest_days:
                closest_days = days_diff
                closest_match = session_files
        
        if closest_match is None:
            return None
        
        return (closest_match, closest_days)
    

    def _find_matching_darks(self, session, light_sessions: set, gap_combinations: set,
                            light_dates: set) -> List[CalibrationMatch]:
        """
        Find dark frames only for camera+exposure combinations that aren't already covered.
        Returns only ONE set of darks per (camera, exposure) - the closest to ALL light frames.
        No time limit - will find the closest match regardless of age.
        """
        matches = []
        
        # Convert set to list for matching (use ALL dates, not clusters)
        all_light_dates = list(light_dates) if light_dates else []
        
        for camera, exposure in gap_combinations:
            # Query for ALL matching darks
            query = session.query(FitsFile).filter(
                FitsFile.frame_type == 'DARK',
                FitsFile.camera == camera,
                FitsFile.exposure == exposure,
                FitsFile.migration_ready == True
            )
            
            all_darks = query.all()
            
            if not all_darks:
                continue
            
            # Find the single closest match to ALL light dates
            result = self._find_closest_calibration_for_dates(
                all_darks, 
                all_light_dates,
                max_days=None  # No time limit for darks
            )
            
            if result:
                matched_files, days_diff = result
                
                # Get the session ID and date from the matched files
                sid = matched_files[0].imaging_session_id or 'UNKNOWN'
                obs_date = matched_files[0].obs_date if matched_files[0].obs_date else 'Unknown'
                
                matches.append(CalibrationMatch(
                    capture_session_id=sid,
                    camera=camera,
                    telescope=None,
                    filters=[],
                    capture_date=obs_date,
                    frame_type='DARK',
                    file_count=len(matched_files),
                    exposure_times=[exposure],
                    files=matched_files,
                    matched_light_dates=all_light_dates,
                    days_from_lights=days_diff
                ))
        
        return matches


    def _find_matching_flats(self, session, flat_nights: Dict[Tuple[str, str, str], Set[str]],
                            session_flats: List[FitsFile],
                            max_days: int = 90) -> List[CalibrationMatch]:
        """
        Find the flats each light night should use, night by night.

        A night uses its own flats when it has any, otherwise the closest set
        within max_days. Only files not already in the processing session are
        returned, and a set serving several nights is returned once, with
        days_from_lights giving the furthest of those nights.

        Args:
            flat_nights: (camera, telescope, filter) -> dates with light frames
            session_flats: Flats already in the processing session
        """
        def parse(date_str):
            try:
                return datetime.strptime(date_str, '%Y-%m-%d')
            except (TypeError, ValueError):
                logger.warning(f"Could not parse date: {date_str}")
                return None

        session_ids = {f.id for f in session_flats}
        matches = []

        for (camera, telescope, filter_name), nights in sorted(flat_nights.items()):
            available = session.query(FitsFile).filter(
                FitsFile.frame_type == 'FLAT',
                FitsFile.camera == camera,
                FitsFile.telescope == telescope,
                FitsFile.filter == filter_name,
                (FitsFile.migration_ready == True) | FitsFile.id.in_(session_ids)
            ).all()

            # A flat set is one imaging session's flats from one date
            flat_sets = defaultdict(list)
            for f in available:
                if f.obs_date:
                    flat_sets[(f.obs_date, f.imaging_session_id or 'UNKNOWN')].append(f)
            set_dates = {key: parse(key[0]) for key in flat_sets}
            in_session = {key for key, files in flat_sets.items()
                          if any(f.id in session_ids for f in files)}

            nights_by_set = defaultdict(list)  # set key -> [(night, days apart)]
            for night in sorted(nights):
                own = [key for key in flat_sets if key[0] == night]
                if own:
                    for key in own:
                        nights_by_set[key].append((night, 0))
                    continue

                night_date = parse(night)
                if night_date is None:
                    continue
                candidates = [(abs((d - night_date).days), key not in in_session, key)
                              for key, d in set_dates.items() if d is not None]
                if candidates:
                    # On a tie, prefer a set the session already has
                    days, _, key = min(candidates)
                    if days <= max_days:
                        nights_by_set[key].append((night, days))

            for key, used_by in sorted(nights_by_set.items()):
                new_files = [f for f in flat_sets[key] if f.id not in session_ids]
                if not new_files:
                    continue
                obs_date, sid = key
                matches.append(CalibrationMatch(
                    capture_session_id=sid,
                    camera=camera,
                    telescope=telescope,
                    filters=[filter_name],
                    capture_date=obs_date,
                    frame_type='FLAT',
                    file_count=len(new_files),
                    exposure_times=[],
                    files=new_files,
                    matched_light_dates=[night for night, _ in used_by],
                    days_from_lights=max(days for _, days in used_by)
                ))

        return matches

    def _find_matching_bias(self, session, light_sessions: set, gap_cameras: set,
                           light_dates: set) -> List[CalibrationMatch]:
        """
        Find bias frames only for cameras that aren't already covered.
        Returns only ONE set of bias per camera - the closest to ALL light frames.
        No time limit - will find the closest match regardless of age.
        """
        matches = []
        
        # Convert set to list for matching (use ALL dates, not clusters)
        all_light_dates = list(light_dates) if light_dates else []
        
        for camera in gap_cameras:
            # Query for ALL matching bias
            query = session.query(FitsFile).filter(
                FitsFile.frame_type == 'BIAS',
                FitsFile.camera == camera,
                FitsFile.migration_ready == True
            )
            
            all_bias = query.all()
            
            if not all_bias:
                continue
            
            # Find the single closest match to ALL light dates
            result = self._find_closest_calibration_for_dates(
                all_bias, 
                all_light_dates,
                max_days=None  # No time limit for bias
            )
            
            if result:
                matched_files, days_diff = result
                
                # Get the session ID and date from the matched files
                sid = matched_files[0].imaging_session_id or 'UNKNOWN'
                obs_date = matched_files[0].obs_date if matched_files[0].obs_date else 'Unknown'
                
                matches.append(CalibrationMatch(
                    capture_session_id=sid,
                    camera=camera,
                    telescope=None,
                    filters=[],
                    capture_date=obs_date,
                    frame_type='BIAS',
                    file_count=len(matched_files),
                    exposure_times=[],
                    files=matched_files,
                    matched_light_dates=all_light_dates,
                    days_from_lights=days_diff
                ))
        
        return matches

    def add_calibration_to_session(self, session_id: str, 
                                 calibration_matches: Dict[str, List[CalibrationMatch]]) -> bool:
        """Add selected calibration files to processing session."""
        all_files = []
        
        # Collect all files from selected matches
        for frame_type, matches in calibration_matches.items():
            for match in matches:
                all_files.extend(match.files)
        
        if not all_files:
            return False
        
        # Extract file IDs and add to session
        file_ids = [f.id for f in all_files]
        return self.add_files_to_session(session_id, file_ids)
    
    def _create_folder_structure(self, session_folder: Path):
        """Create the processing session folder structure."""
        folders = [
            session_folder / "raw" / "calibration" / "darks",
            session_folder / "raw" / "calibration" / "bias",
            session_folder / "intermediate",
            session_folder / "final",
            session_folder / "final" / "drafts",
            session_folder / "final" / "published"
        ]
        
        for folder in folders:
            folder.mkdir(parents=True, exist_ok=True)
            
        logger.debug(f"Created folder structure for {session_folder}")
    
    def _generate_staged_filename(self, file_obj: FitsFile, original_filename: str) -> str:
        """Generate a prefixed filename using capture session ID."""
        # Use capture session ID as prefix instead of hash
        session_prefix = file_obj.imaging_session_id or "UNKNOWN"
        
        # Clean session ID for filesystem use
        session_prefix = "".join(c for c in session_prefix if c.isalnum() or c in ('_', '-'))
        session_prefix = session_prefix[:20]  # Limit length
        
        # Extract base name and extension
        name_parts = original_filename.split('.')
        if len(name_parts) > 1:
            base_name = '.'.join(name_parts[:-1])
            extension = name_parts[-1]
        else:
            base_name = original_filename
            extension = ''
        
        # Create prefixed filename: {session_id}_{base_name}.{extension}
        if extension:
            staged_filename = f"{session_prefix}_{base_name}.{extension}"
        else:
            staged_filename = f"{session_prefix}_{base_name}"
        
        return staged_filename
    
    def _stage_files(self, session_folder: Path, files: List[FitsFile], 
                    session_id: str, grouped: bool = False) -> List[Dict]:
        """Create symbolic links for files in the processing session.

        In the grouped layout, lights and flats start in the unmatched folder and
        group_flats() then moves them to the right one.
        """
        staged_files = []
        raw = session_folder / "raw"
        lights_folder = raw / flat_grouping.UNMATCHED / "lights" if grouped else raw / "lights"
        flats_folder = raw / flat_grouping.UNMATCHED / "flats" if grouped else raw / "calibration" / "flats"
        
        for file_obj in files:
            original_path = Path(file_obj.folder) / file_obj.file
            
            # Validate original file exists before attempting to stage
            if not original_path.exists():
                logger.error(f"Cannot stage file - original not found: {original_path}")
                raise FileNotFoundError(f"Original file not found: {original_path}")
            
            # Determine subfolder based on frame type
            frame_type = (file_obj.frame_type or 'UNKNOWN').upper()
            if frame_type == 'LIGHT':
                subfolder_name = 'lights'
                subfolder_path = lights_folder
            elif frame_type in ['DARK', 'FLAT', 'BIAS']:
                if frame_type == 'BIAS':
                    subfolder_name = 'bias'
                else:
                    subfolder_name = frame_type.lower() + 's'
                subfolder_path = flats_folder if frame_type == 'FLAT' else raw / "calibration" / subfolder_name
            else:
                # Unknown frame types go in lights folder with a warning
                logger.warning(f"Unknown frame type {frame_type} for file {file_obj.file}, placing in lights")
                subfolder_name = 'lights'
                subfolder_path = lights_folder
            
            # Generate staged filename using capture session ID
            staged_filename = self._generate_staged_filename(file_obj, file_obj.file)
            subfolder_path.mkdir(parents=True, exist_ok=True)
            staged_path = subfolder_path / staged_filename
            
            # Handle filename collisions
            counter = 1
            original_staged_path = staged_path
            while staged_path.exists():
                name_parts = staged_filename.split('.')
                if len(name_parts) > 1:
                    base_name = '.'.join(name_parts[:-1])
                    extension = name_parts[-1]
                    staged_filename = f"{base_name}_{counter:03d}.{extension}"
                else:
                    staged_filename = f"{staged_filename}_{counter:03d}"
                staged_path = subfolder_path / staged_filename
                counter += 1
            
            # Create symbolic link
            try:
                staged_path.symlink_to(original_path)
                logger.debug(f"Created symlink: {staged_path} -> {original_path}")
            except OSError as e:
                logger.error(f"Failed to create symlink for {original_path}: {e}")
                raise
            
            # Get file size
            file_size = original_path.stat().st_size if original_path.exists() else 0
            
            staged_files.append({
                'fits_file_id': file_obj.id,
                'original_path': str(original_path),
                'original_filename': file_obj.file,
                'staged_path': str(staged_path),
                'staged_filename': staged_filename,
                'subfolder': subfolder_name,
                'file_size': file_size,
                'frame_type': frame_type
            })
        
        return staged_files


    def _create_session_info_file(self, session_folder: Path, session_id: str, 
                                    name: str, objects: List[str], frame_counts: Dict[str, int],
                                    notes: Optional[str], files: Optional[List[FitsFile]] = None):
        """Create a markdown info file for the processing session in centralized location."""
        
        # Store markdown in centralized Session_Notes folder from config
        # Extract year from session_id (format: YYYYMMDD_...)
        try:
            year = int(session_id[:4])
        except (ValueError, IndexError):
            # Fallback to current year if session_id doesn't start with year
            year = datetime.now().year
        
        # Get notes directory from config
        notes_dir = Path(self.config.paths.notes_dir) / "Processing_Sessions" / str(year)
        notes_dir.mkdir(parents=True, exist_ok=True)
        
        info_file = notes_dir / f"{session_id}.md"
        
        # Format objects list properly
        objects_str = ', '.join(objects) if objects else 'No objects specified'
        
        # Build acquisition details table for light frames
        acquisition_table = self._build_acquisition_table(session_id, files)
        
        # NEW: Build calibration frames table
        calibration_table = self._build_calibration_table(session_id, files)
        
        raw_tree = self._raw_tree(session_id)
        
        content = f"""# Processing Session: {name}

**Session ID:** `{session_id}`  
**Created:** {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}  
**Status:** Not Started  

## Objects
{objects_str}

## File Summary
- **Light frames:** {frame_counts['LIGHT']}
- **Dark frames:** {frame_counts['DARK']}
- **Flat frames:** {frame_counts['FLAT']}
- **Bias frames:** {frame_counts['BIAS']}
- **Total files:** {sum(frame_counts.values())}

## Acquisition Details

### Light Frames
{acquisition_table}

### Calibration Frames
{calibration_table}

## Processing Notes
{notes or '_No notes provided_'}

## Processing Timeline
- **Started:** _TBD_
- **Completed:** _TBD_

## External References
- **AstroBin URL:** _TBD_
- **Social Media:** _TBD_

## Folder Structure
```
{session_id}/
├── raw/
{raw_tree}
├── intermediate/         # Intermediate processing files
└── final/               # Final processed images
    ├── drafts/          # Draft versions
    └── published/       # Published versions
```

## Processing History
_No processing steps completed yet_

---
*Generated by FITS Cataloger Processing Session Manager*
"""
    
        with open(info_file, 'w') as f:
            f.write(content)
        
        logger.debug(f"Created session info file: {info_file}")
        

    def _build_calibration_table(self, session_id: str, files: Optional[List[FitsFile]] = None) -> str:
        """Build calibration frames table grouped by imaging session."""
        
        # If files not provided, query from database
        if files is None:
            session = self.db_service.db_manager.get_session()
            try:
                # Get all calibration frames for this session
                cal_files = session.query(FitsFile).join(ProcessingSessionFile).filter(
                    ProcessingSessionFile.processing_session_id == session_id,
                    FitsFile.frame_type.in_(['DARK', 'FLAT', 'BIAS'])
                ).all()
            finally:
                session.close()
        else:
            # Filter to only calibration frames from provided files
            cal_files = [f for f in files if f.frame_type in ['DARK', 'FLAT', 'BIAS']]
        
        if not cal_files:
            return "_No calibration frames in this session_"
        
        # Group by imaging session, frame type, filter (for flats), exposure (for darks), and binning
        from collections import defaultdict
        calibration_data = defaultdict(int)
        
        for f in cal_files:
            imaging_session = f.imaging_session_id if f.imaging_session_id else 'UNKNOWN'
            date = f.obs_date if f.obs_date else 'Unknown'
            frame_type = f.frame_type
            filter_name = f.filter if f.filter and f.filter not in ['UNKNOWN', 'NONE'] else '-'
            if frame_type == "DARK":
                exposure = int(f.exposure) if f.exposure else 0
            else:
                exposure = "-"  # Ignore exposure for FLATS and BIAS
            binning = f.binning_x if f.binning_x else 1
            
            # Create key tuple
            key = (imaging_session, date, frame_type, filter_name, exposure, binning)
            calibration_data[key] += 1
        
        # Sort by imaging session, frame type, then filter
        sorted_data = sorted(calibration_data.items(), key=lambda x: (x[0][0], x[0][2], x[0][3]))
        
        # Build markdown table
        table = "| Imaging Session        | Date       | Type  | Filter   | Number | Duration (s) | Binning |\n"
        table += "|------------------------|------------|-------|----------|--------|--------------|---------|"
        
        for (imaging_session, date, frame_type, filter_name, exposure, binning), count in sorted_data:
            # Wrap imaging session in [[]] for Obsidian linking
            obsidian_link = f"[[{imaging_session}]]"
            # For flats show filter, for darks show exposure, for bias show dash
            if frame_type == 'FLAT':
                detail = filter_name
            elif frame_type == 'DARK':
                detail = '-'
            else:  # BIAS
                detail = '-'
                
            table += f"\n| {obsidian_link:<22} | {date:<10} | {frame_type:<5} | {detail:<8} | {count:>6} | {exposure:>12} | {binning:>7} |"
        
        return table


        
    def _build_acquisition_table(self, session_id: str, files: Optional[List[FitsFile]] = None) -> str:
        """Build acquisition details table for light frames in Astrobin format."""
        
        # If files not provided, query from database
        if files is None:
            session = self.db_service.db_manager.get_session()
            try:
                # Get all LIGHT frames for this session
                light_files = session.query(FitsFile).join(ProcessingSessionFile).filter(
                    ProcessingSessionFile.processing_session_id == session_id,
                    FitsFile.frame_type == 'LIGHT'
                ).all()
            finally:
                session.close()
        else:
            # Filter to only LIGHT frames from provided files
            light_files = [f for f in files if f.frame_type == 'LIGHT']
        
        if not light_files:
            return "_No light frames in this session_"
        
        # Group by imaging session, date, filter, exposure, and binning
        from collections import defaultdict
        acquisition_data = defaultdict(int)
        
        for f in light_files:
            imaging_session = f.imaging_session_id if f.imaging_session_id else 'UNKNOWN'
            date = f.obs_date if f.obs_date else 'Unknown'
            filter_name = f.filter if f.filter and f.filter not in ['UNKNOWN', 'NONE'] else 'No Filter'
            exposure = int(f.exposure) if f.exposure else 0
            binning = f.binning_x if f.binning_x else 1
            
            # Create key tuple - now includes imaging session
            key = (imaging_session, date, filter_name, exposure, binning)
            acquisition_data[key] += 1
        
        # Sort by imaging session, then date, then filter
        sorted_data = sorted(acquisition_data.items(), key=lambda x: (x[0][0], x[0][1], x[0][2]))
        
        # Build markdown table with aligned columns - imaging session first
        table = "| Imaging Session        | Date       | Filter        | Number | Duration (s) | Binning |\n"
        table += "|------------------------|------------|---------------|--------|--------------|---------|"
        
        for (imaging_session, date, filter_name, exposure, binning), count in sorted_data:
            # Wrap imaging session in [[]] for Obsidian linking
            obsidian_link = f"[[{imaging_session}]]"
            table += f"\n| {obsidian_link:<22} | {date:<10} | {filter_name:<13} | {count:>6} | {exposure:>12} | {binning:>7} |"
        
        return table

    
    def _update_session_info_file(self, session_folder: Path, ps: ProcessingSession):
        """Update the session info file with current session data, preserving custom notes."""
        import re

        objects = json.loads(ps.objects) if ps.objects else []

        # Get current file counts
        session = self.db_service.db_manager.get_session()
        try:
            file_counts_query = session.query(ProcessingSessionFile.frame_type).filter(
                ProcessingSessionFile.processing_session_id == ps.id
            ).all()

            frame_counts = {'LIGHT': 0, 'DARK': 0, 'FLAT': 0, 'BIAS': 0}
            for (frame_type,) in file_counts_query:
                if frame_type in frame_counts:
                    frame_counts[frame_type] += 1
        finally:
            session.close()

        # Determine file location
        try:
            year = int(ps.id[:4])
        except (ValueError, IndexError):
            year = datetime.now().year

        notes_dir = Path(self.config.paths.notes_dir) / "Processing_Sessions" / str(year)
        info_file = notes_dir / f"{ps.id}.md"

        # Check if file exists to preserve custom sections
        existing_content = None
        if info_file.exists():
            try:
                with open(info_file, 'r') as f:
                    existing_content = f.read()
            except Exception as e:
                logger.warning(f"Could not read existing markdown file: {e}")

        if existing_content:
            # Parse and preserve custom sections
            preserved_sections = {}

            # Extract sections to preserve (custom user content)
            # Note: Processing Timeline is NOT preserved - it's always regenerated from database
            sections_to_preserve = [
                'Processing Notes', 'External References',
                'Processing History', 'Folder Structure'
            ]

            for section in sections_to_preserve:
                # Match section heading and content until next ## heading or end of file
                pattern = rf'## {re.escape(section)}\s*\n(.*?)(?=\n## |\n---|\Z)'
                match = re.search(pattern, existing_content, re.DOTALL)
                if match:
                    preserved_sections[section] = match.group(1).rstrip()

            # Build new acquisition and calibration tables
            acquisition_table = self._build_acquisition_table(ps.id, None)
            calibration_table = self._build_calibration_table(ps.id, None)

            # Format objects list
            objects_str = ', '.join(objects) if objects else 'No objects specified'

            # Default values for sections (to avoid backslash issues in f-strings)
            raw_tree = self._raw_tree(ps.id)
            if raw_tree == flat_grouping.GROUPED_TREE and 'Folder Structure' in preserved_sections:
                preserved_sections['Folder Structure'] = preserved_sections['Folder Structure'].replace(
                    flat_grouping.UNGROUPED_TREE, raw_tree)
            default_folder_structure = f'''```
{ps.id}/
├── raw/
{raw_tree}
├── intermediate/         # Intermediate processing files
└── final/               # Final processed images
    ├── drafts/          # Draft versions
    └── published/       # Published versions
```'''

            # Build timeline with actual dates if available
            started_text = ps.processing_started.strftime('%Y-%m-%d %H:%M:%S') if ps.processing_started else '_TBD_'
            completed_text = ps.processing_completed.strftime('%Y-%m-%d %H:%M:%S') if ps.processing_completed else '_TBD_'
            default_timeline = f'- **Started:** {started_text}\n- **Completed:** {completed_text}'

            default_references = '- **AstroBin URL:** _TBD_\n- **Social Media:** _TBD_'

            # Reconstruct file with updated sections and preserved custom content
            content = f"""# Processing Session: {ps.name}

**Session ID:** `{ps.id}`
**Created:** {ps.created_at.strftime('%Y-%m-%d %H:%M:%S') if ps.created_at else datetime.now().strftime('%Y-%m-%d %H:%M:%S')}
**Status:** {ps.status or 'Not Started'}

## Objects
{objects_str}

## File Summary
- **Light frames:** {frame_counts['LIGHT']}
- **Dark frames:** {frame_counts['DARK']}
- **Flat frames:** {frame_counts['FLAT']}
- **Bias frames:** {frame_counts['BIAS']}
- **Total files:** {sum(frame_counts.values())}

## Acquisition Details

### Light Frames
{acquisition_table}

### Calibration Frames
{calibration_table}

## Processing Notes
{preserved_sections.get('Processing Notes', ps.notes or '_No notes provided_')}

## Processing Timeline
{default_timeline}

## External References
{preserved_sections.get('External References', default_references)}

## Folder Structure
{preserved_sections.get('Folder Structure', default_folder_structure)}

## Processing History
{preserved_sections.get('Processing History', '_No processing steps completed yet_')}

---
*Generated by FITS Cataloger Processing Session Manager*
"""

            with open(info_file, 'w') as f:
                f.write(content)

            logger.debug(f"Updated session info file preserving custom sections: {info_file}")
        else:
            # File doesn't exist, create it fresh
            self._create_session_info_file(session_folder, ps.id, ps.name, objects,
                                         frame_counts, ps.notes, None)
        
    def list_processing_sessions(self, status_filter: Optional[str] = None) -> List[ProcessingSessionInfo]:
        """List all processing sessions with optional status filter."""
        session = self.db_service.db_manager.get_session()
        
        try:
            query = session.query(ProcessingSession)
            
            if status_filter:
                query = query.filter(ProcessingSession.status == status_filter)
            
            query = query.order_by(ProcessingSession.created_at.desc())
            sessions = query.all()
            
            result = []
            for ps in sessions:
                # Get file counts
                file_counts = session.query(ProcessingSessionFile.frame_type).filter(
                    ProcessingSessionFile.processing_session_id == ps.id
                ).all()
                
                frame_counts = {'LIGHT': 0, 'DARK': 0, 'FLAT': 0, 'BIAS': 0}
                for (frame_type,) in file_counts:
                    if frame_type in frame_counts:
                        frame_counts[frame_type] += 1
                
                # Parse JSON fields
                objects = json.loads(ps.objects) if ps.objects else []
                social_urls = json.loads(ps.social_urls) if ps.social_urls else []
                
                result.append(ProcessingSessionInfo(
                    id=ps.id,
                    name=ps.name,
                    objects=objects,
                    total_files=sum(frame_counts.values()),
                    lights=frame_counts['LIGHT'],
                    darks=frame_counts['DARK'],
                    flats=frame_counts['FLAT'],
                    bias=frame_counts['BIAS'],
                    folder_path=ps.folder_path,
                    status=ps.status,
                    created_at=ps.created_at,
                    notes=ps.notes,
                    version=ps.version,
                    astrobin_url=ps.astrobin_url,
                    social_urls=social_urls,
                    processing_started=ps.processing_started,
                    processing_completed=ps.processing_completed,
                    updated_at=ps.updated_at
                ))
            
            return result
            
        finally:
            session.close()    
    
    def get_processing_session(self, session_id: str) -> Optional[ProcessingSessionInfo]:
        """Get details for a specific processing session."""
        sessions = self.list_processing_sessions()
        for session in sessions:
            if session.id == session_id:
                return session
        return None
    
    def update_session_status(self, session_id: str, status: str, 
                            notes: Optional[str] = None) -> bool:
        """Update processing session status and optionally notes."""
        valid_statuses = ['not_started', 'in_progress', 'complete']
        if status not in valid_statuses:
            raise ValueError(f"Invalid status. Must be one of: {valid_statuses}")
        
        session = self.db_service.db_manager.get_session()
        
        try:
            ps = session.query(ProcessingSession).filter(
                ProcessingSession.id == session_id
            ).first()
            
            if not ps:
                return False
            
            old_status = ps.status
            ps.status = status
            ps.updated_at = datetime.now()
            
            if notes is not None:
                ps.notes = notes
            
            # Update timeline fields
            if status == 'in_progress' and old_status == 'not_started':
                ps.processing_started = datetime.now()
            elif status == 'complete' and old_status != 'complete':
                ps.processing_completed = datetime.now()

            session.commit()

            # Update markdown file to reflect new status
            session_folder = Path(ps.folder_path)
            self._update_session_info_file(session_folder, ps)

            logger.info(f"Updated processing session {session_id} status: {old_status} -> {status}")
            return True
            
        except Exception as e:
            session.rollback()
            logger.error(f"Failed to update session {session_id}: {e}")
            raise
        finally:
            session.close()
    
    def delete_processing_session(self, session_id: str, remove_files: bool = True) -> bool:
        """Delete a processing session and optionally remove staged files."""
        session = self.db_service.db_manager.get_session()
        
        try:
            ps = session.query(ProcessingSession).filter(
                ProcessingSession.id == session_id
            ).first()
            
            if not ps:
                return False
            
            folder_path = Path(ps.folder_path)
            
            # Delete database records (cascade will handle ProcessingSessionFile)
            session.delete(ps)
            session.commit()
            
            # Remove folder and files if requested
            if remove_files and folder_path.exists():
                import shutil
                shutil.rmtree(folder_path)
                logger.info(f"Removed processing session folder: {folder_path}")
            
            # NEW: Always delete the session notes file
            try:
                # Extract year from session_id (format: YYYYMMDD_...)
                try:
                    year = int(session_id[:4])
                except (ValueError, IndexError):
                    year = datetime.now().year
                
                # Build path to notes file
                notes_dir = Path(self.config.paths.notes_dir) / "Processing_Sessions" / str(year)
                notes_file = notes_dir / f"{session_id}.md"
                
                # Delete notes file if it exists
                if notes_file.exists():
                    notes_file.unlink()
                    logger.info(f"Removed processing session notes: {notes_file}")
            except Exception as notes_error:
                # Don't fail the whole deletion if notes deletion fails
                logger.warning(f"Failed to delete notes file for {session_id}: {notes_error}")
            
            logger.info(f"Deleted processing session {session_id}")
            return True
            
        except Exception as e:
            session.rollback()
            logger.error(f"Failed to delete session {session_id}: {e}")
            raise
        finally:
            session.close()