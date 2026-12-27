"""
Processing session routes.
"""

import json
import logging
import os
import re
import sys
from datetime import datetime
from pathlib import Path
from typing import Optional, List

from fastapi import APIRouter, Depends, HTTPException, Query, Body
from sqlalchemy.orm import Session
from sqlalchemy import desc, func
from typing import List
from pydantic import BaseModel, Field

from models import ProcessingSession, ProcessingSessionFile, ProcessedFile, FitsFile
from thumbnails import chosen_final, final_images
from web.dependencies import get_db_session, get_processing_manager, get_config
from web.routes.overview import display_name, light_frames, processing_sessions_by_target


logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/processing-sessions")

class PreSelectFilesRequest(BaseModel):
    file_ids: List[int]
    suggested_name: str


def _list_sessions(processing_manager, db: Session, status, target):
    sessions = processing_manager.list_processing_sessions(status_filter=status)
    if target:
        ids = {ps.id for ps in processing_sessions_by_target(db, [target]).get(target, [])}
        sessions = [s for s in sessions if s.id in ids]
    return sessions


def _card_details(db: Session, sessions):
    """What each session's card shows besides the session itself."""
    ids = [s.id for s in sessions]
    cards = {i: {'targets': {}, 'filters': {}, 'rigs': set(), 'nights': set(), 'imaging_sessions': set()}
             for i in ids}
    for ps_id, imaging_id, date, target, filter_name, telescope, camera, seconds in db.query(
        ProcessingSessionFile.processing_session_id, FitsFile.imaging_session_id, FitsFile.obs_date,
        FitsFile.object, FitsFile.filter, FitsFile.telescope, FitsFile.camera, func.sum(FitsFile.exposure),
    ).join(FitsFile, FitsFile.id == ProcessingSessionFile.fits_file_id).filter(
        ProcessingSessionFile.processing_session_id.in_(ids), *light_frames()
    ).group_by(
        ProcessingSessionFile.processing_session_id, FitsFile.imaging_session_id, FitsFile.obs_date,
        FitsFile.object, FitsFile.filter, FitsFile.telescope, FitsFile.camera,
    ):
        card, hours, filter_name = cards[ps_id], (seconds or 0) / 3600, filter_name or 'No filter'
        card['targets'][target] = card['targets'].get(target, 0) + hours
        card['filters'][filter_name] = card['filters'].get(filter_name, 0) + hours
        card['rigs'].add(' · '.join(filter(None, (telescope, camera))))
        card['imaging_sessions'].add(imaging_id)
        if date:
            card['nights'].add(str(date)[:10])
    final_files = dict(db.query(ProcessedFile.processing_session_id, func.count(ProcessedFile.id)).filter(
        ProcessedFile.processing_session_id.in_(ids), ProcessedFile.subfolder == 'final'
    ).group_by(ProcessedFile.processing_session_id).all())

    return {s.id: {
        'hours': round(sum(cards[s.id]['filters'].values()), 1),
        'targets': [{'key': t, 'name': display_name(t), 'hours': round(h, 1)}
                    for t, h in sorted(cards[s.id]['targets'].items(), key=lambda i: -i[1])],
        'filters': [{'name': f, 'hours': round(h, 1)}
                    for f, h in sorted(cards[s.id]['filters'].items(), key=lambda i: -i[1])],
        'rigs': sorted(cards[s.id]['rigs']),
        'first_night': min(cards[s.id]['nights'], default=None),
        'last_night': max(cards[s.id]['nights'], default=None),
        'imaging_sessions': len(cards[s.id]['imaging_sessions']),
        'final_files': final_files.get(s.id, 0),
        'has_picture': bool(cards[s.id]['targets'] or final_images(s.folder_path)),
    } for s in sessions}


@router.get("")
async def get_processing_sessions(
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=100),
    status: Optional[str] = Query(None),
    target: Optional[str] = Query(None),
    db: Session = Depends(get_db_session),
    processing_manager = Depends(get_processing_manager)
):
    """Get processing sessions with pagination and filtering."""
    try:
        # Get sessions using ProcessingSessionManager which returns ProcessingSessionInfo objects
        all_sessions = _list_sessions(processing_manager, db, status, target)
        
        # Apply pagination
        total = len(all_sessions)
        offset = (page - 1) * limit
        sessions = all_sessions[offset:offset + limit]
        
        cards = _card_details(db, sessions)

        # Build response using ProcessingSessionInfo attributes
        session_data = []
        for s in sessions:
            session_data.append({
                "id": s.id,
                "name": s.name,
                "objects": s.objects,  # Already a list
                "notes": s.notes,
                "status": s.status,
                "version": s.version,
                "folder_path": s.folder_path,
                "social_urls": s.social_urls,  # Already a list
                "total_files": s.total_files,
                "lights": s.lights,
                "darks": s.darks,
                "flats": s.flats,
                "bias": s.bias,
                "processing_started": s.processing_started.isoformat() if s.processing_started else None,
                "processing_completed": s.processing_completed.isoformat() if s.processing_completed else None,
                "created_at": s.created_at.isoformat() if s.created_at else None,
                "astrobin_url": s.astrobin_url,
                "updated_at": s.updated_at.isoformat() if s.updated_at else None,
                **cards[s.id]
            })
        
        return {
            "sessions": session_data,
            "pagination": {
                "page": page,
                "limit": limit,
                "total": total,
                "pages": (total + limit - 1) // limit if total > 0 else 0
            }
        }
    except Exception as e:
        logger.error(f"Error fetching processing sessions: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/ids")
async def get_processing_session_ids(
    status: Optional[str] = Query(None),
    target: Optional[str] = Query(None),
    db: Session = Depends(get_db_session),
    processing_manager = Depends(get_processing_manager)
):
    """
    Get all processing session IDs matching the filters.
    Used for navigation in the session detail modal.
    Returns sessions in descending creation date order.
    """
    try:
        # Get all sessions matching the filter
        all_sessions = _list_sessions(processing_manager, db, status, target)
        
        # Extract just the IDs in order
        session_ids = [s.id for s in all_sessions]
        
        return {
            "session_ids": session_ids,
            "total": len(session_ids)
        }
        
    except Exception as e:
        logger.error(f"Error fetching processing session IDs: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/{session_id}")
async def get_processing_session(
    session_id: str,
    session: Session = Depends(get_db_session),
    processing_manager = Depends(get_processing_manager)
):
    """Get details for a specific processing session with object-level summaries."""
    try:
        from models import ProcessingSessionFile
        
        ps = session.query(ProcessingSession).filter(
            ProcessingSession.id == session_id
        ).first()
        
        if not ps:
            raise HTTPException(status_code=404, detail="Processing session not found")
        
        # Get file counts by frame type
        file_counts = session.query(
            FitsFile.frame_type,
            func.count(FitsFile.id)
        ).join(ProcessingSessionFile).filter(
            ProcessingSessionFile.processing_session_id == session_id
        ).group_by(FitsFile.frame_type).all()
        
        frame_counts = {'LIGHT': 0, 'DARK': 0, 'FLAT': 0, 'BIAS': 0}
        for frame_type, count in file_counts:
            if frame_type in frame_counts:
                frame_counts[frame_type] = count
        
        # Build object-level summaries using SQL aggregation (LIGHT frames only)
        # This is MUCH faster than loading all files into memory
        from sqlalchemy import case

        light_frame_summary = session.query(
            func.coalesce(FitsFile.object, 'UNKNOWN').label('object_name'),
            func.coalesce(FitsFile.filter, 'No Filter').label('filter_name'),
            FitsFile.exposure,
            func.count(FitsFile.id).label('file_count'),
            func.sum(FitsFile.exposure).label('total_exposure'),
            func.group_concat(FitsFile.id).label('file_ids')
        ).join(ProcessingSessionFile).filter(
            ProcessingSessionFile.processing_session_id == session_id,
            FitsFile.frame_type == 'LIGHT',
            FitsFile.exposure.isnot(None)
        ).group_by(
            func.coalesce(FitsFile.object, 'UNKNOWN'),
            func.coalesce(FitsFile.filter, 'No Filter'),
            FitsFile.exposure
        ).all()

        # Build hierarchical structure from aggregated data
        objects_data = {}

        for row in light_frame_summary:
            obj_name = row.object_name
            filter_name = row.filter_name
            exp_time = row.exposure
            file_count = row.file_count
            total_exp = row.total_exposure
            file_ids = [int(fid) for fid in row.file_ids.split(',')]

            if obj_name not in objects_data:
                objects_data[obj_name] = {
                    'name': obj_name,
                    'total_files': 0,
                    'filter_data': {}
                }

            objects_data[obj_name]['total_files'] += file_count

            if filter_name not in objects_data[obj_name]['filter_data']:
                objects_data[obj_name]['filter_data'][filter_name] = {
                    'total_exposure': 0,
                    'exposures': {}
                }

            objects_data[obj_name]['filter_data'][filter_name]['total_exposure'] += total_exp
            objects_data[obj_name]['filter_data'][filter_name]['exposures'][exp_time] = file_ids
        
        # Convert to frontend format
        objects_list = []
        for obj_name, obj_data in objects_data.items():
            filters_list = []
            for filter_name, filter_info in obj_data['filter_data'].items():
                exposure_breakdown = []
                for exp_time, file_ids in sorted(filter_info['exposures'].items()):
                    exposure_breakdown.append({
                        'exposure': exp_time,
                        'count': len(file_ids),
                        'total': exp_time * len(file_ids),
                        'file_ids': file_ids
                    })
                
                filters_list.append({
                    'filter': filter_name,
                    'total_exposure': filter_info['total_exposure'],
                    'exposure_breakdown': exposure_breakdown
                })
            
            filters_list.sort(key=lambda x: x['filter'])
            
            objects_list.append({
                'name': obj_name,
                'total_files': obj_data['total_files'],
                'filters': filters_list
            })
        
        objects_list.sort(key=lambda x: x['total_files'], reverse=True)
        
        # Parse JSON fields
        objects = json.loads(ps.objects) if ps.objects else []
        social_urls = json.loads(ps.social_urls) if ps.social_urls else []
        
        return {
            "id": ps.id,
            "name": ps.name,
            "objects": objects,
            "objects_detail": objects_list,  # NEW: detailed breakdown
            "total_files": sum(frame_counts.values()),
            "lights": frame_counts['LIGHT'],
            "darks": frame_counts['DARK'],
            "flats": frame_counts['FLAT'],
            "bias": frame_counts['BIAS'],
            "folder_path": ps.folder_path,
            "status": ps.status,
            "created_at": ps.created_at.isoformat() if ps.created_at else None,
            "notes": ps.notes,
            "version": ps.version,
            "astrobin_url": ps.astrobin_url,
            "social_urls": social_urls,
            "processing_started": ps.processing_started.isoformat() if ps.processing_started else None,
            "processing_completed": ps.processing_completed.isoformat() if ps.processing_completed else None,
            "updated_at": ps.updated_at.isoformat() if ps.updated_at else None,
            "adopted": bool(ps.adopted),
            "can_group_flats": (frame_counts['LIGHT'] + frame_counts['FLAT'] > 0
                                and not processing_manager.is_flat_grouped(session, ps)),
        }
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error fetching processing session: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))

@router.post("")
async def create_processing_session(
    name: str = Body(...),
    file_ids: Optional[List[int]] = Body(default=[]),  # Changed: now optional with empty list default
    notes: Optional[str] = Body(None),
    processing_manager = Depends(get_processing_manager)
):
    """Create a new processing session.
    
    Args:
        name: Name of the processing session
        file_ids: Optional list of file IDs to include. Can be empty to create an empty session.
        notes: Optional notes for the session
    """
    try:
        if processing_manager is None:
            logger.error("Processing manager is None")
            raise HTTPException(status_code=500, detail="Processing manager not initialized")
        
        file_count = len(file_ids) if file_ids else 0
        logger.info(f"Creating processing session: name={name}, file_ids count={file_count}")
        
        session_info = processing_manager.create_processing_session(name, file_ids, notes)
        
        logger.info(f"Created processing session: {session_info.id}")
        
        return {
            "message": "Processing session created successfully",
            "session_id": session_info.id,
            "name": session_info.name,
            "folder_path": session_info.folder_path,
            "total_files": session_info.total_files
        }
    except ValueError as e:
        logger.warning(f"Validation error creating processing session: {e}")
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"Error creating processing session: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/{session_id}/final-images")
def get_final_images(session_id: str, db: Session = Depends(get_db_session)):
    """The session's final images, newest first, and which one is its picture."""
    ps = db.get(ProcessingSession, session_id)
    if not ps:
        raise HTTPException(status_code=404, detail="Processing session not found")
    shown = chosen_final(ps.folder_path, ps.thumbnail_file)
    return {
        "images": [{"file": i['file'], "modified": datetime.fromtimestamp(i['modified']).isoformat()}
                   for i in final_images(ps.folder_path)],
        "shown": shown and shown['file'],
        # A chosen file that is gone no longer counts
        "chosen": ps.thumbnail_file if shown and shown['file'] == ps.thumbnail_file else None,
    }


@router.put("/{session_id}/thumbnail")
def set_thumbnail(session_id: str, file: Optional[str] = Body(None, embed=True),
                  db: Session = Depends(get_db_session)):
    """Choose the session's picture. Without a file, it goes back to the newest."""
    ps = db.get(ProcessingSession, session_id)
    if not ps:
        raise HTTPException(status_code=404, detail="Processing session not found")
    if file and file not in [i['file'] for i in final_images(ps.folder_path)]:
        raise HTTPException(status_code=400, detail="That isn't one of this session's final images")
    ps.thumbnail_file = file or None
    db.commit()
    return {"chosen": ps.thumbnail_file}


@router.put("/{session_id}/astrobin")
def set_astrobin_url(session_id: str, url: str = Body("", embed=True), db: Session = Depends(get_db_session)):
    """Set the session's AstroBin address. An empty one removes it."""
    ps = db.get(ProcessingSession, session_id)
    if not ps:
        raise HTTPException(status_code=404, detail="Processing session not found")
    url = url.strip()
    if url and '://' not in url:
        url = f'https://{url}'
    if url and (len(url) > 500 or not re.fullmatch(r'https?://([\w-]+\.)?astrobin\.com/\S+', url, re.IGNORECASE)):
        raise HTTPException(status_code=400, detail="That isn't the address of an AstroBin page, such as https://www.astrobin.com/abc123/")
    ps.astrobin_url = url or None
    db.commit()
    return {"astrobin_url": ps.astrobin_url}


@router.put("/{session_id}/status")
async def update_processing_session_status(
    session_id: str,
    status: str = Body(...),
    notes: Optional[str] = Body(None),
    processing_manager = Depends(get_processing_manager)
):
    """Update processing session status."""
    try:
        valid_statuses = ['not_started', 'in_progress', 'complete']
        if status not in valid_statuses:
            raise HTTPException(
                status_code=400, 
                detail=f"Invalid status. Must be one of: {valid_statuses}"
            )
        
        success = processing_manager.update_session_status(session_id, status, notes)
        if not success:
            raise HTTPException(status_code=404, detail="Processing session not found")
        
        return {"message": f"Processing session {session_id} updated successfully"}
    except Exception as e:
        logger.error(f"Error updating processing session {session_id}: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/{session_id}/adopt")
async def set_processing_session_adopted(
    session_id: str,
    adopted: bool = Body(True, embed=True),
    session: Session = Depends(get_db_session)
):
    """Mark a processing session as adopted (intentionally file-less) or un-adopt it.

    Adopted sessions are never counted or cleaned up as orphans.
    """
    ps = session.get(ProcessingSession, session_id)
    if not ps:
        raise HTTPException(status_code=404, detail="Processing session not found")
    ps.adopted = bool(adopted)
    session.commit()
    return {"id": session_id, "adopted": ps.adopted}


@router.get("/{session_id}/delete-preview")
def preview_delete(
    session_id: str,
    db: Session = Depends(get_db_session),
    processing_manager = Depends(get_processing_manager)
):
    """What deleting the session's folder and notes would remove."""
    ps = db.get(ProcessingSession, session_id)
    if not ps:
        raise HTTPException(status_code=404, detail="Processing session not found")

    # Links to the original FITS files are counted apart from files that would be lost
    links = 0
    files = {kind: {"count": 0, "size": 0} for kind in ('final', 'intermediate', 'other')}
    folder = Path(ps.folder_path) if ps.folder_path else None
    exists = bool(folder and folder.is_dir())
    if exists:
        for parent, folders, names in os.walk(folder):
            links += sum(os.path.islink(os.path.join(parent, name)) for name in folders)
            top = Path(parent).relative_to(folder).parts[:1]
            kind = files[top[0] if top and top[0] in files else 'other']
            for name in names:
                path = os.path.join(parent, name)
                if os.path.islink(path):
                    links += 1
                    continue
                kind["count"] += 1
                try:
                    kind["size"] += os.path.getsize(path)
                except OSError:
                    pass

    return {
        "id": ps.id,
        "name": ps.name,
        "folder": str(folder) if exists else None,
        "files": files,
        "links": links,
        "has_notes": processing_manager.notes_path(session_id).exists(),
    }


@router.delete("/{session_id}")
def delete_processing_session(
    session_id: str,
    remove_files: bool = Query(False, description="Also delete the session's folder, including final images"),
    remove_notes: bool = Query(False, description="Also delete the session's notes"),
    processing_manager = Depends(get_processing_manager)
):
    """Delete a processing session."""
    try:
        success = processing_manager.delete_processing_session(session_id, remove_files, remove_notes)
        if not success:
            raise HTTPException(status_code=404, detail="Processing session not found")
        
        return {"message": f"Processing session {session_id} deleted successfully"}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error deleting processing session {session_id}: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/{session_id}/add-files")
async def add_files_to_processing_session(
    session_id: str,
    file_ids: List[int] = Body(...),
    processing_manager = Depends(get_processing_manager)
):
    """Add files to an existing processing session."""
    try:
        if processing_manager is None:
            logger.error("Processing manager is None")
            raise HTTPException(status_code=500, detail="Processing manager not initialized")
        
        logger.info(f"Adding {len(file_ids)} files to processing session {session_id}")
        
        success = processing_manager.add_files_to_session(session_id, file_ids)
        if not success:
            raise HTTPException(status_code=404, detail="Processing session not found")
        
        return {"message": f"Added {len(file_ids)} files to processing session {session_id}"}
    except ValueError as e:
        logger.warning(f"Validation error adding files to session {session_id}: {e}")
        raise HTTPException(status_code=400, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error adding files to processing session {session_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


class FlatChoice(BaseModel):
    light_ids: List[int]
    set: Optional[str] = Field(None, pattern=r'^[^|]*\|[^|]*\|(\d+(\.\d+)?)?$')  # None: use the best match


@router.put("/{session_id}/flat-choices")
def set_flat_choices(
    session_id: str,
    choices: List[FlatChoice],
    processing_manager = Depends(get_processing_manager)
):
    """Remember the flat sets picked for some lights in Find Calibration."""
    try:
        processing_manager.set_flat_choices(session_id, [c.model_dump() for c in choices])
    except Exception as e:
        logger.error(f"Error saving flat choices for {session_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))
    return {"message": "Flat choices saved"}


@router.post("/{session_id}/group-flats")
async def group_flats(
    session_id: str,
    dry_run: bool = Query(False),
    processing_manager = Depends(get_processing_manager)
):
    """Stage lights with their flats in FLATSET folders for WBPP (dry_run previews it)."""
    try:
        result = processing_manager.group_flats(session_id, dry_run=dry_run)
    except Exception as e:
        logger.error(f"Error grouping flats for {session_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))
    if result is None:
        raise HTTPException(status_code=404, detail="Processing session not found")
    return result


@router.get("/{session_id}/calibration-matches")
async def get_calibration_matches(
    session_id: str,
    processing_manager = Depends(get_processing_manager)
):
    """Find matching calibration files for a processing session."""
    try:
        matches = processing_manager.find_matching_calibration(session_id)
        
        # Convert matches to JSON-serializable format
        result = {
            'already_has': matches.get('already_has', {'darks': False, 'flats': False, 'bias': False}),
            'flat_lights': matches['flat_lights'],
            'flat_sets': matches['flat_sets'],
        }
        
        # Flats are matched to each imaging session's lights instead
        for frame_type in ['darks', 'bias']:
            result[frame_type] = []
            match_list = matches.get(frame_type, [])
            for match in match_list:
                match_dict = {
                    "capture_session_id": match.capture_session_id,
                    "camera": match.camera,
                    "telescope": match.telescope,
                    "filters": match.filters,
                    "capture_date": match.capture_date,
                    "frame_type": match.frame_type,
                    "file_count": match.file_count,
                    "exposure_times": match.exposure_times,
                    "gains": match.gains,
                    "light_gains": match.light_gains,
                    "suggested": match.suggested,
                    "file_ids": [f.id for f in match.files]
                }
                
                if match.days_from_lights is not None:
                    match_dict["days_from_lights"] = match.days_from_lights
                
                result[frame_type].append(match_dict)
        
        return result
    except Exception as e:
        logger.error(f"Error finding calibration matches for {session_id}: {e}")
        raise HTTPException(status_code=500, detail=str(e))
        

@router.get("/{session_id}/session-info")
async def get_processing_session_info(
    session_id: str,
    processing_manager = Depends(get_processing_manager),
    config = Depends(get_config)
):
    """Get session_info.md file for processing session."""
    try:
        session_info = processing_manager.get_processing_session(session_id)
        if not session_info:
            raise HTTPException(status_code=404, detail="Session not found")
        
        # Read from centralized Session_Notes folder
        # Extract year from session_id (format: YYYYMMDD_...)
        try:
            year = int(session_id[:4])
        except (ValueError, IndexError):
            # Fallback: try to get from created_at if available
            from models import ProcessingSession
            db_session = processing_manager.db_service.db_manager.get_session()
            try:
                ps = db_session.query(ProcessingSession).filter(
                    ProcessingSession.id == session_id
                ).first()
                year = ps.created_at.year if ps and ps.created_at else datetime.now().year
            finally:
                db_session.close()
        
        notes_dir = Path(config.paths.notes_dir) / "Processing_Sessions" / str(year)
        info_file = notes_dir / f"{session_id}.md"
        
        if info_file.exists():
            return {"content": info_file.read_text(encoding='utf-8')}
        else:
            # Fallback: check old location in session folder for backwards compatibility
            old_location = Path(session_info.folder_path) / "session_info.md"
            if old_location.exists():
                logger.warning(f"Found markdown at old location for {session_id}, consider migrating")
                return {"content": old_location.read_text(encoding='utf-8')}
            
            raise HTTPException(status_code=404, detail="Session info file not found")
            
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error reading session info: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.put("/{session_id}/session-info")
async def save_processing_session_info(
    session_id: str,
    content: str = Body(...),
    processing_manager = Depends(get_processing_manager),
    config = Depends(get_config)
):
    """Save session_info.md file for processing session."""
    try:
        session_info = processing_manager.get_processing_session(session_id)
        if not session_info:
            raise HTTPException(status_code=404, detail="Session not found")
        
        # Save to centralized Session_Notes folder
        # Extract year from session_id (format: YYYYMMDD_...)
        try:
            year = int(session_id[:4])
        except (ValueError, IndexError):
            # Fallback: try to get from created_at if available
            from models import ProcessingSession
            db_session = processing_manager.db_service.db_manager.get_session()
            try:
                ps = db_session.query(ProcessingSession).filter(
                    ProcessingSession.id == session_id
                ).first()
                year = ps.created_at.year if ps and ps.created_at else datetime.now().year
            finally:
                db_session.close()
        
        notes_dir = Path(config.paths.notes_dir) / "Processing_Sessions" / str(year)
        notes_dir.mkdir(parents=True, exist_ok=True)
        
        info_file = notes_dir / f"{session_id}.md"
        info_file.write_text(content, encoding='utf-8')
        
        logger.info(f"Saved session info for {session_id}: {len(content)} characters")
        
        return {"message": "Session info saved successfully", "file_path": str(info_file)}
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error saving session info: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/{session_id}/preselect-files")
async def preselect_files_for_session(
    session_id: str,
    request: PreSelectFilesRequest,
    session: Session = Depends(get_db_session)
):
    """
    Endpoint to pre-select files for adding to a processing session.
    Returns session details with pre-selected file information.
    """
    try:
        # This is primarily for the frontend state management
        # The actual file addition happens through the existing add-files endpoint
        return {
            "session_id": session_id,
            "preselected_file_ids": request.file_ids,
            "suggested_name": request.suggested_name,
            "file_count": len(request.file_ids)
        }
    except Exception as e:
        logger.error(f"Error preselecting files: {e}")
        raise HTTPException(status_code=500, detail=str(e))


# ---------------------------------------------------------------------------
# Calibration scoring helpers
# ---------------------------------------------------------------------------

def _build_calibration_markdown(match_data: dict) -> str:
    """Generate a markdown calibration scoring report from match_calibrations output."""
    session = match_data.get("session", {})
    summary = match_data.get("summary", {})
    groups  = match_data.get("light_group_matches", [])
    diag    = match_data.get("diagnosis", [])

    lines = []
    lines.append(f"# Calibration Scoring Report: {session.get('name', session.get('id', ''))}")
    lines.append(f"\n**Generated:** {match_data.get('matched_at', datetime.utcnow().isoformat()+'Z')}")
    lines.append(f"**Session ID:** `{session.get('id', '')}`\n")

    lines.append("## Summary\n")
    lines.append(f"| Frame Type | Count | Unique Groups/Sets |")
    lines.append(f"|---|---|---|")
    lines.append(f"| Light | {summary.get('lights', 0)} | {summary.get('unique_light_groups', 0)} groups |")
    lines.append(f"| Dark | {summary.get('darks', 0)} | {summary.get('unique_dark_sets', 0)} sets |")
    lines.append(f"| Flat | {summary.get('flats', 0)} | {summary.get('unique_flat_sets', 0)} sets |")
    lines.append(f"| Bias | {summary.get('bias', 0)} | {summary.get('unique_bias_sets', 0)} sets |")
    lines.append("")

    def _status_icon(flags):
        mismatches = [f for f in flags if f.startswith("MISMATCH")]
        unknowns   = [f for f in flags if "UNKNOWN" in f]
        if mismatches:
            return "⚠️ WARNING"
        if unknowns:
            return "ℹ️ INFO"
        return "✅ OK"

    def _score_bar(score, max_score=300):
        pct = max(0, min(100, int(score / max_score * 100)))
        filled = pct // 10
        return "█" * filled + "░" * (10 - filled) + f" {score:.0f}"

    def _calib_section(title, best, candidates, calib_type):
        section = []
        if not best:
            section.append(f"### {title} — ❌ NO CANDIDATES\n")
            section.append("No calibration frames of this type are included in the session.\n")
            return section

        icon = _status_icon(best.get("flags", []))
        section.append(f"### {title} — {icon}\n")

        key = best.get("key", {})
        section.append(f"**Best match:** {best['count']} frames | score `{_score_bar(best['score'])}`")
        dates = ", ".join(best.get("obs_dates", [])) or "unknown"
        isessions = ", ".join(best.get("imaging_session_ids", [])) or "—"
        section.append(f"**Calibration dates:** {dates}")
        section.append(f"**Imaging sessions:** {isessions}\n")

        # Field-by-field table
        section.append("| Field | Status | Notes |")
        section.append("|---|---|---|")
        for flag in best.get("flags", []):
            if flag.startswith("MISMATCH"):
                section.append(f"| — | ❌ Mismatch | `{flag}` |")
            elif "UNKNOWN" in flag:
                section.append(f"| — | ❓ Unknown | `{flag}` |")
            elif flag.startswith("temporal_bonus"):
                section.append(f"| Temporal | ✅ Bonus | `{flag}` |")
        if not any(f.startswith("MISMATCH") or "UNKNOWN" in f for f in best.get("flags", [])):
            section.append("| all fields | ✅ Match | Perfect match |")
        section.append("")

        # Action recommendations
        mismatches = [f for f in best.get("flags", []) if f.startswith("MISMATCH")]
        unknowns   = [f for f in best.get("flags", []) if "UNKNOWN" in f]
        if mismatches or unknowns:
            section.append("**Recommendations:**")
        for flag in mismatches:
            # Parse "MISMATCH: field (need X, have Y)"
            section.append(f"- {flag.replace('MISMATCH: ', '').strip()}: consider acquiring new {calib_type} frames to match the light frame settings.")
        for flag in unknowns:
            field = flag.split(":")[-1].strip().split(" ")[0]
            section.append(f"- `{field}` is null/missing in one or both frame sets — verify the FITS header is populated for this field.")
        if mismatches or unknowns:
            section.append("")

        # All candidates
        if len(candidates) > 1:
            section.append("<details><summary>All candidates (ranked)</summary>\n")
            section.append("| Score | Count | Dates | Key summary |")
            section.append("|---|---|---|---|")
            for c in candidates:
                c_dates = ", ".join(c.get("obs_dates", [])[:2]) or "—"
                k = c["key"]
                key_str = " ".join(f"{k2}={v}" for k2, v in k.items() if v is not None)[:60]
                section.append(f"| {c['score']:.0f} | {c['count']} | {c_dates} | `{key_str}` |")
            section.append("\n</details>\n")

        return section

    for lg in groups:
        key    = lg["light_key"]
        filt   = key.get("filter") or "No Filter"
        exp    = key.get("exposure")
        cam    = key.get("camera") or "Unknown camera"
        scope  = key.get("telescope") or ""
        count  = lg.get("light_count", 0)
        dates  = ", ".join(lg.get("obs_dates", [])) or "unknown"

        lines.append("---\n")
        lines.append(f"## Light Group: {filt} filter · {exp}s × {count} frames\n")
        lines.append(f"**Camera:** {cam} | **Telescope:** {scope}")
        lines.append(f"**Imaging dates:** {dates}")
        gain = key.get("gain"); offset = key.get("offset"); rm = key.get("readout_mode")
        lines.append(f"**Sensor config:** gain={gain} offset={offset} readout_mode={rm} binning={key.get('binning_x')}×{key.get('binning_y')}\n")

        lines.extend(_calib_section("Darks", lg.get("best_dark"), lg.get("dark_candidates", []), "dark"))
        lines.extend(_calib_section("Flats", lg.get("best_flat"), lg.get("flat_candidates", []), "flat"))
        lines.extend(_calib_section("Bias",  lg.get("best_bias"),  lg.get("bias_candidates", []),  "bias"))

    lines.append("---\n")
    lines.append("## Diagnosis Summary\n")
    for d in diag:
        emoji = "✅" if d.startswith("OK") else ("⚠️" if d.startswith("WARNING") else ("❌" if d.startswith("ERROR") else "ℹ️"))
        lines.append(f"- {emoji} {d}")
    lines.append("")

    return "\n".join(lines)


@router.get("/{session_id}/calibration-scoring")
async def get_calibration_scoring(
    session_id: str,
    session: Session = Depends(get_db_session),
    config = Depends(get_config),
):
    """
    Run full calibration scoring analysis for a processing session.

    Returns match data JSON + markdown report, and saves both to the
    Session_Notes folder for later retrieval.
    """
    try:
        # Lazy-import to keep startup fast and avoid circular deps
        repo_root = Path(__file__).resolve().parent.parent.parent
        if str(repo_root) not in sys.path:
            sys.path.insert(0, str(repo_root))

        from export_calibration_analysis import build_calibration_analysis
        from match_calibrations import match_calibrations

        analysis   = build_calibration_analysis(session_id, session)
        match_data = match_calibrations(analysis)

        markdown = _build_calibration_markdown(match_data)

        # Persist both artefacts to notes folder
        try:
            year = int(session_id[:4])
        except (ValueError, IndexError):
            year = datetime.now().year

        notes_dir = Path(config.paths.notes_dir) / "Processing_Sessions" / str(year)
        notes_dir.mkdir(parents=True, exist_ok=True)

        json_filename = f"{session_id}_calibration_scoring.json"
        md_filename   = f"{session_id}_calibration_scoring.md"
        (notes_dir / json_filename).write_text(
            json.dumps(match_data, indent=2, default=str, ensure_ascii=False),
            encoding="utf-8"
        )
        (notes_dir / md_filename).write_text(markdown, encoding="utf-8")

        logger.info(f"Calibration scoring complete for {session_id}: "
                    f"{len(match_data['light_group_matches'])} light groups analysed")

        return {
            "match_data":     match_data,
            "markdown":       markdown,
            "json_filename":  json_filename,
            "md_filename":    md_filename,
        }

    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception as e:
        logger.error(f"Calibration scoring failed for {session_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@router.delete("/{session_id}/objects/{object_name}")
async def remove_object_from_session(
    session_id: str,
    object_name: str,
    session: Session = Depends(get_db_session),
    processing_manager = Depends(get_processing_manager)
):
    """
    Remove an object from a processing session.
    Also removes calibration files that no longer match any remaining light frames.
    """
    try:
        from models import ProcessingSessionFile
        from pathlib import Path
        
        # Get the processing session
        ps = session.query(ProcessingSession).filter(
            ProcessingSession.id == session_id
        ).first()
        
        if not ps:
            raise HTTPException(status_code=404, detail="Processing session not found")
        
        # Get IDs of all LIGHT files for this object
        light_file_ids = session.query(FitsFile.id).join(ProcessingSessionFile).filter(
            ProcessingSessionFile.processing_session_id == session_id,
            FitsFile.frame_type == 'LIGHT',
            FitsFile.object == object_name
        ).all()

        if not light_file_ids:
            raise HTTPException(status_code=404, detail=f"No light frames found for object '{object_name}'")

        light_file_ids = [f[0] for f in light_file_ids]  # Extract IDs from tuples
        
        # Get remaining LIGHT files (after removal) - only load needed columns
        from sqlalchemy.orm import load_only

        remaining_lights = session.query(FitsFile).options(
            load_only(FitsFile.camera, FitsFile.exposure, FitsFile.telescope, FitsFile.filter, FitsFile.object)
        ).join(ProcessingSessionFile).filter(
            ProcessingSessionFile.processing_session_id == session_id,
            FitsFile.frame_type == 'LIGHT',
            FitsFile.object != object_name
        ).all()
        
        # Determine what calibration is still needed based on remaining lights
        if remaining_lights:
            # Build sets of what's still needed
            needed_cameras = set()
            needed_camera_exposures = set()
            needed_camera_telescope_filters = set()
            
            for f in remaining_lights:
                if f.camera and f.camera != 'UNKNOWN':
                    needed_cameras.add(f.camera)
                    if f.exposure:
                        needed_camera_exposures.add((f.camera, f.exposure))
                    if f.telescope and f.telescope != 'UNKNOWN' and f.filter and f.filter not in ['UNKNOWN', 'NONE']:
                        needed_camera_telescope_filters.add((f.camera, f.telescope, f.filter))
            
            # Get current calibration files - only load needed columns for orphan detection
            current_darks = session.query(FitsFile).options(
                load_only(FitsFile.id, FitsFile.camera, FitsFile.exposure)
            ).join(ProcessingSessionFile).filter(
                ProcessingSessionFile.processing_session_id == session_id,
                FitsFile.frame_type == 'DARK'
            ).all()

            current_flats = session.query(FitsFile).options(
                load_only(FitsFile.id, FitsFile.camera, FitsFile.telescope, FitsFile.filter)
            ).join(ProcessingSessionFile).filter(
                ProcessingSessionFile.processing_session_id == session_id,
                FitsFile.frame_type == 'FLAT'
            ).all()

            current_bias = session.query(FitsFile).options(
                load_only(FitsFile.id, FitsFile.camera)
            ).join(ProcessingSessionFile).filter(
                ProcessingSessionFile.processing_session_id == session_id,
                FitsFile.frame_type == 'BIAS'
            ).all()
            
            # Identify orphaned calibration files
            orphaned_cal_ids = []
            
            # Check darks
            for dark in current_darks:
                if dark.camera and dark.exposure is not None:
                    if (dark.camera, dark.exposure) not in needed_camera_exposures:
                        orphaned_cal_ids.append(dark.id)
            
            # Check flats
            for flat in current_flats:
                if flat.camera and flat.telescope and flat.filter:
                    if (flat.camera, flat.telescope, flat.filter) not in needed_camera_telescope_filters:
                        orphaned_cal_ids.append(flat.id)
            
            # Check bias
            for bias in current_bias:
                if bias.camera:
                    if bias.camera not in needed_cameras:
                        orphaned_cal_ids.append(bias.id)
            
            files_to_remove_ids = light_file_ids + orphaned_cal_ids
        else:
            # No remaining lights, remove all files - just get IDs
            all_file_ids = session.query(FitsFile.id).join(ProcessingSessionFile).filter(
                ProcessingSessionFile.processing_session_id == session_id
            ).all()
            files_to_remove_ids = [f[0] for f in all_file_ids]
        
        grouped = processing_manager.is_flat_grouped(session, ps)

        # Remove the staged links (never a real file)
        staged = session.query(ProcessingSessionFile.staged_path).filter(
            ProcessingSessionFile.processing_session_id == session_id,
            ProcessingSessionFile.fits_file_id.in_(files_to_remove_ids)
        ).all()
        for (staged_path,) in staged:
            link_path = Path(staged_path)
            if link_path.is_symlink():
                link_path.unlink()
        
        # Remove from database
        session.query(ProcessingSessionFile).filter(
            ProcessingSessionFile.processing_session_id == session_id,
            ProcessingSessionFile.fits_file_id.in_(files_to_remove_ids)
        ).delete(synchronize_session=False)
        
        session.commit()
        
        if grouped:
            processing_manager._regroup_after_change(session_id)
        
        # Check if any objects remain
        remaining_objects = session.query(FitsFile.object).join(ProcessingSessionFile).filter(
            ProcessingSessionFile.processing_session_id == session_id,
            FitsFile.frame_type == 'LIGHT',
            FitsFile.object.isnot(None)
        ).distinct().all()
        
        remaining_object_names = [obj[0] for obj in remaining_objects if obj[0] and obj[0] != 'CALIBRATION']
        
        return {
            "message": f"Removed object '{object_name}' from session",
            "removed_light_frames": len(light_file_ids),
            "removed_calibration_frames": len(files_to_remove_ids) - len(light_file_ids),
            "remaining_objects": remaining_object_names,
            "session_empty": len(remaining_object_names) == 0
        }
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error removing object from session: {e}", exc_info=True)
        session.rollback()
        raise HTTPException(status_code=500, detail=str(e))

@router.get("/{session_id}/files")
async def get_processing_session_files(
    session_id: str,
    session: Session = Depends(get_db_session)
):
    """
    Get all files in a processing session with their metadata.
    
    Returns:
        List of files with id, session_id, frame_type, camera, telescope, obs_date, etc.
    """
    try:
        from sqlalchemy.orm import load_only

        # Query files with only needed columns (11 instead of 70+)
        # This is MUCH faster than loading all columns
        files = session.query(FitsFile).options(
            load_only(
                FitsFile.id,
                FitsFile.file,
                FitsFile.folder,
                FitsFile.imaging_session_id,
                FitsFile.frame_type,
                FitsFile.camera,
                FitsFile.telescope,
                FitsFile.filter,
                FitsFile.exposure,
                FitsFile.obs_date,
                FitsFile.object
            )
        ).join(ProcessingSessionFile).filter(
            ProcessingSessionFile.processing_session_id == session_id
        ).all()

        if not files:
            return []

        # Build response with relevant file metadata
        files_data = []
        for file in files:
            files_data.append({
                "id": file.id,
                "file": file.file,
                "folder": file.folder,
                "imaging_session_id": file.imaging_session_id,
                "frame_type": file.frame_type,
                "camera": file.camera,
                "telescope": file.telescope,
                "filter": file.filter,
                "exposure": file.exposure,
                "obs_date": file.obs_date,
                "object": file.object
            })

        return files_data
        
    except Exception as e:
        logger.error(f"Error fetching files for processing session {session_id}: {e}")
        raise HTTPException(status_code=500, detail=str(e))