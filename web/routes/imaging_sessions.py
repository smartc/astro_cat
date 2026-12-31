"""
Imaging session routes.
"""

import logging
import traceback
from datetime import datetime
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Body
from pydantic import BaseModel
from sqlalchemy.orm import Session
from sqlalchemy import desc, func

import filter_catalog
from models import ImagingSession as SessionModel, FitsFile, ProcessingSession, ProcessingSessionFile
from sky_catalog import objects_in
from sky_solver import as_solution, solutions
from web.dependencies import get_db_session, get_config
from web.utils import generate_imaging_session_default_content, id_search_text
from web.routes.overview import NOT_TARGETS, display_name, is_new_data, is_used, light_frames
from web.routes.session_search import NONE_VALUE, SearchCriteria, matching_session_ids_query

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/imaging-sessions")


def _split(value: Optional[str]):
    return [v.strip() for v in value.split(',') if v.strip()] if value else []


def _matching_lights(objects, filters):
    """Conditions for the light frames of the chosen targets and filters."""
    conditions = list(light_frames())
    if objects:
        conditions.append(FitsFile.object.in_(_split(objects)))
    chosen = _split(filters)
    if chosen:
        matches = FitsFile.filter.in_(chosen)
        if NONE_VALUE in chosen:
            matches = matches | FitsFile.filter.is_(None) | (FitsFile.filter == '')
        conditions.append(matches)
    return conditions


def _apply_session_filters(query, db: Session, date_start, date_end, cameras,
                           telescopes, objects, filters, frame_types, used=None, id_contains=None):
    """Shared filtering for the session list and the navigation id list.

    Dates apply to the session date. The equipment/target/filter/frame-type
    criteria are file-level (same semantics as the session search dialog): a
    session matches if it has at least one usable file satisfying all of them.
    """
    if id_contains:
        query = query.filter(SessionModel.id.contains(id_search_text(id_contains), autoescape=True))
    if date_start:
        query = query.filter(SessionModel.date >= date_start)
    if date_end:
        query = query.filter(SessionModel.date <= date_end)
    criteria = SearchCriteria(
        objects=_split(objects), cameras=_split(cameras), telescopes=_split(telescopes),
        filters=_split(filters), frame_types=_split(frame_types),
    )
    if any([criteria.objects, criteria.cameras, criteria.telescopes,
            criteria.filters, criteria.frame_types]):
        query = query.filter(SessionModel.id.in_(matching_session_ids_query(db, criteria)))
    if used:
        # Counts only the lights of the chosen targets and filters
        total, in_processing = func.count(FitsFile.id), func.sum(is_used(db))
        matches = {'none': in_processing == 0, 'part': (in_processing > 0) & (in_processing < total),
                   'all': in_processing == total}[used]
        query = query.filter(SessionModel.id.in_(
            db.query(FitsFile.imaging_session_id).filter(*_matching_lights(objects, filters))
            .group_by(FitsFile.imaging_session_id).having(matches)))
    return query


def _card_details(db: Session, session_ids, objects, filters):
    """What each session's card shows besides the session itself."""
    cards = {i: {'frames': {}, 'targets': {}, 'filters': {}, 'hours': 0, 'lights': 0, 'used_lights': 0,
                 'sky': [], 'new_targets': [], 'processing_sessions': []} for i in session_ids}
    for session_id, frame_type, count in db.query(
        FitsFile.imaging_session_id, FitsFile.frame_type, func.count(FitsFile.id)
    ).filter(
        FitsFile.imaging_session_id.in_(session_ids),
        # Test frames don't make it a session with lights
        func.coalesce(FitsFile.object, '').notin_(NOT_TARGETS),
    ).group_by(FitsFile.imaging_session_id, FitsFile.frame_type):
        cards[session_id]['frames'][frame_type or 'UNKNOWN'] = count

    lights = [FitsFile.imaging_session_id.in_(session_ids), *_matching_lights(objects, filters)]
    used_by_target = {}
    for session_id, target, filter_name, count, used, seconds, night in db.query(
        FitsFile.imaging_session_id, FitsFile.object, FitsFile.filter,
        func.count(FitsFile.id), func.sum(is_used(db)), func.sum(FitsFile.exposure), func.max(FitsFile.obs_date),
    ).filter(*lights).group_by(FitsFile.imaging_session_id, FitsFile.object, FitsFile.filter):
        card, hours, filter_name = cards[session_id], (seconds or 0) / 3600, filter_name or 'No filter'
        card['lights'] += count
        card['used_lights'] += used
        card['hours'] += hours
        used_by_target[(session_id, target, night)] = used_by_target.get((session_id, target, night), 0) + used
        card['targets'][target] = card['targets'].get(target, 0) + hours
        card['filters'][filter_name] = card['filters'].get(filter_name, 0) + hours

    for (session_id, target, night), used in used_by_target.items():
        if is_new_data(night, used):
            cards[session_id]['new_targets'].append(display_name(target))

    for session_id, ps_id, name, status in db.query(
        FitsFile.imaging_session_id, ProcessingSession.id, ProcessingSession.name, ProcessingSession.status
    ).join(ProcessingSessionFile, ProcessingSessionFile.fits_file_id == FitsFile.id).join(
        ProcessingSession, ProcessingSession.id == ProcessingSessionFile.processing_session_id
    ).filter(*lights).distinct().order_by(ProcessingSession.created_at.desc()):
        cards[session_id]['processing_sessions'].append({'id': ps_id, 'name': name, 'status': status})

    for (session_id, target), (row, _) in solutions(db, lights).items():
        # Stars don't say much about what was imaged
        for o in objects_in(as_solution(row)):
            if o['kind'] != 'star' and o['name'] not in cards[session_id]['sky']:
                cards[session_id]['sky'].append(o['name'])

    for card in cards.values():
        card['hours'] = round(card['hours'], 1)
        card['targets'] = [{'key': t, 'name': display_name(t), 'hours': round(h, 1)}
                           for t, h in sorted(card['targets'].items(), key=lambda i: -i[1])]
        card['filters'] = [{'name': f, 'hours': round(h, 1)}
                           for f, h in sorted(card['filters'].items(), key=lambda i: -i[1])]
    return cards


@router.get("")
async def get_imaging_sessions(
    page: int = Query(1, ge=1),
    limit: int = Query(20, ge=1, le=100),
    date_start: Optional[str] = None,
    date_end: Optional[str] = None,
    cameras: Optional[str] = Query(None, description="Comma-separated cameras"),
    telescopes: Optional[str] = Query(None, description="Comma-separated telescopes"),
    objects: Optional[str] = Query(None, description="Comma-separated targets"),
    filters: Optional[str] = Query(None, description="Comma-separated filters"),
    frame_types: Optional[str] = Query(None, description="Comma-separated frame types"),
    used: Optional[str] = Query(None, pattern="^(none|part|all)$", description="Lights used in processing"),
    id_contains: Optional[str] = Query(None, description="Part of the session ID"),
    session: Session = Depends(get_db_session)
):
    """Get imaging sessions with pagination and filtering."""
    try:
        query = session.query(SessionModel).order_by(desc(SessionModel.date))
        query = _apply_session_filters(query, session, date_start, date_end, cameras,
                                       telescopes, objects, filters, frame_types, used, id_contains)

        total = query.count()
        # Hours over all pages, and how many of them aren't in a processing set
        seconds, used_seconds = session.query(
            func.sum(FitsFile.exposure), func.sum(FitsFile.exposure * is_used(session))
        ).filter(
            FitsFile.imaging_session_id.in_(query.order_by(None).with_entities(SessionModel.id)),
            *_matching_lights(objects, filters)
        ).one()
        offset = (page - 1) * limit
        sessions = query.offset(offset).limit(limit).all()

        cards = _card_details(session, [s.id for s in sessions], objects, filters)

        # Get file counts for each session
        session_data = []
        for s in sessions:
            file_count = session.query(func.count(FitsFile.id)).filter(
                FitsFile.imaging_session_id == s.id
            ).scalar() or 0
            session_data.append({
                "session_id": s.id,
                "session_date": s.date,
                "telescope": s.telescope,
                "camera": s.camera,
                "site_name": s.site_name,
                "observer": s.observer,
                "notes": s.notes,
                "file_count": file_count,
                "created_at": s.created_at.isoformat() if s.created_at else None,
                **cards[s.id]
            })
        
        return {
            "sessions": session_data,
            "hours": round((seconds or 0) / 3600, 1),
            "unused_hours": round(((seconds or 0) - (used_seconds or 0)) / 3600, 1),
            "pagination": {
                "page": page,
                "limit": limit,
                "total": total,
                "pages": (total + limit - 1) // limit if total > 0 else 0
            }
        }
    except Exception as e:
        logger.error(f"Error fetching imaging sessions: {e}")
        raise HTTPException(status_code=500, detail=str(e))

class SessionLights(BaseModel):
    session_ids: List[str]


@router.post("/lights")
def get_session_lights(request: SessionLights, db: Session = Depends(get_db_session)):
    """The light frames of imaging sessions by target and filter, to choose which go in a processing set."""
    sessions = {}
    for f in db.query(
        FitsFile.id, FitsFile.imaging_session_id, FitsFile.object, FitsFile.filter, FitsFile.exposure,
        FitsFile.obs_date, FitsFile.camera, FitsFile.telescope,
    ).filter(FitsFile.imaging_session_id.in_(request.session_ids), *light_frames()).order_by(
            FitsFile.obs_date, FitsFile.id):
        session = sessions.setdefault(f.imaging_session_id, {
            'session_id': f.imaging_session_id, 'date': f.obs_date,
            'camera': f.camera, 'telescope': f.telescope, 'targets': {}})
        target = session['targets'].setdefault(f.object, {
            'object': f.object, 'name': display_name(f.object), 'filters': {}})
        name = f.filter or 'No filter'
        part = target['filters'].setdefault(name, {'name': name, 'seconds': 0, 'file_ids': []})
        part['seconds'] += f.exposure or 0
        part['file_ids'].append(f.id)
    for session in sessions.values():
        session['targets'] = [{**t, 'filters': list(t['filters'].values())} for t in session['targets'].values()]
    return {'sessions': list(sessions.values())}


@router.get("/{session_id}/details")
async def get_imaging_session_details(
    session_id: str,
    session: Session = Depends(get_db_session)):
    """Get detailed information about a specific imaging session including object-level summaries."""
    try:
        logger.info(f"Getting imaging session details for: {session_id}")
        
        # Get session metadata
        imaging_session = session.query(SessionModel).filter(
            SessionModel.id == session_id
        ).first()
        
        if not imaging_session:
            raise HTTPException(status_code=404, detail="Session not found")
        
        # Get all files for this session
        files = session.query(FitsFile).filter(
            FitsFile.imaging_session_id == session_id
        ).all()
        
        logger.info(f"Found {len(files)} files for session {session_id}")
        
        if not files:
            return {
                "session": {
                    "session_id": imaging_session.id,
                    "session_date": imaging_session.date,
                    "telescope": imaging_session.telescope,
                    "camera": imaging_session.camera,
                    "site_name": imaging_session.site_name,
                    "observer": imaging_session.observer,
                    "latitude": imaging_session.latitude,
                    "longitude": imaging_session.longitude,
                    "elevation": imaging_session.elevation,
                    "notes": imaging_session.notes,
                    "created_at": imaging_session.created_at.isoformat() if imaging_session.created_at else None
                },
                "summary": {
                    "total_files": 0,
                    "frame_types": {},
                    "total_exposure": 0,
                    "objects": []
                }
            }
        
        # Calculate session-level statistics
        total_files = len(files)
        frame_type_counts = {}
        session_total_exposure = 0
        
        filter_labels = filter_catalog.labels(session, {f.filter_id for f in files})

        # Group files by object
        objects_data = {}
        
        for file in files:
            # Session-level frame type counts
            frame_type = file.frame_type or 'UNKNOWN'
            frame_type_counts[frame_type] = frame_type_counts.get(frame_type, 0) + 1
            
            # Session-level total exposure (LIGHT frames only)
            if frame_type == 'LIGHT' and file.exposure:
                session_total_exposure += file.exposure
            
            # Object-level data (only for LIGHT frames)
            if frame_type == 'LIGHT':
                obj_name = file.object or 'UNKNOWN'
                
                if obj_name not in objects_data:
                    objects_data[obj_name] = {
                        'name': obj_name,
                        'total_files': 0,
                        'frame_types': {},
                        'filter_data': {}  # Track detailed filter info
                    }
                
                objects_data[obj_name]['total_files'] += 1
                objects_data[obj_name]['frame_types'][frame_type] = \
                    objects_data[obj_name]['frame_types'].get(frame_type, 0) + 1
                
                # Track filter-level data with exposure breakdown
                if file.exposure:
                    filter_name = filter_labels.get(file.filter_id, file.filter) or 'No Filter'
                    
                    if filter_name not in objects_data[obj_name]['filter_data']:
                        objects_data[obj_name]['filter_data'][filter_name] = {
                            'total_exposure': 0,
                            'exposures': {}  # {exposure_time: [file_ids]}
                        }
                    
                    # Add to total exposure for this filter
                    objects_data[obj_name]['filter_data'][filter_name]['total_exposure'] += file.exposure
                    
                    # Track individual exposures
                    exp_time = file.exposure
                    if exp_time not in objects_data[obj_name]['filter_data'][filter_name]['exposures']:
                        objects_data[obj_name]['filter_data'][filter_name]['exposures'][exp_time] = []
                    objects_data[obj_name]['filter_data'][filter_name]['exposures'][exp_time].append(file.id)
        
        # How much of each target is in processing sets, counted as on the session's card
        use = {target: (lights, used, night) for target, lights, used, night in session.query(
            FitsFile.object, func.count(FitsFile.id), func.sum(is_used(session)), func.max(FitsFile.obs_date),
        ).filter(FitsFile.imaging_session_id == session_id, *light_frames()).group_by(FitsFile.object)}

        # Convert objects_data to the format expected by frontend
        objects_list = []
        for obj_name, obj_data in objects_data.items():
            # Build filters array with exposure breakdown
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
            
            # Sort filters by name
            filters_list.sort(key=lambda x: x['filter'])
            
            lights, used, night = use.get(obj_name, (0, 0, None))
            objects_list.append({
                'name': obj_name,
                'display_name': display_name(obj_name),
                'lights': lights,
                'used_lights': used,
                'new_data': lights > 0 and is_new_data(night, used),
                'total_files': obj_data['total_files'],
                'frame_types': obj_data['frame_types'],
                'filters': filters_list
            })
        
        # Sort objects by total files (descending)
        objects_list.sort(key=lambda x: x['total_files'], reverse=True)
        
        result = {
            "session": {
                "session_id": imaging_session.id,
                "session_date": imaging_session.date,
                "telescope": imaging_session.telescope,
                "camera": imaging_session.camera,
                "site_name": imaging_session.site_name,
                "observer": imaging_session.observer,
                "latitude": imaging_session.latitude,
                "longitude": imaging_session.longitude,
                "elevation": imaging_session.elevation,
                "notes": imaging_session.notes,
                "created_at": imaging_session.created_at.isoformat() if imaging_session.created_at else None
            },
            "summary": {
                "total_files": total_files,
                "frame_types": frame_type_counts,
                "total_exposure": session_total_exposure,
                "objects": objects_list
            }
        }
        
        logger.info(f"Returning session details with {len(objects_list)} objects")
        return result
        
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error fetching imaging session details: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))
        

@router.get("/{session_id}/session-info")
async def get_imaging_session_info(
    session_id: str,
    session: Session = Depends(get_db_session),
    config = Depends(get_config)
):
    """Get session_info.md file for imaging session, creating default content if none exists."""
    try:
        # Verify session exists in database
        imaging_session = session.query(SessionModel).filter(
            SessionModel.id == session_id
        ).first()

        if not imaging_session:
            raise HTTPException(status_code=404, detail="Session not found")

        # Use centralized Session_Notes folder from config
        session_date = datetime.strptime(imaging_session.date, '%Y-%m-%d')
        year = session_date.year
        session_notes_dir = Path(config.paths.notes_dir) / "Imaging_Sessions" / str(year)
        session_notes_dir.mkdir(parents=True, exist_ok=True)
        
        # Session info file path - no _session_notes suffix
        info_file = session_notes_dir / f"{session_id}.md"
        
        if info_file.exists():
            return {"content": info_file.read_text(encoding='utf-8')}
        else:
            # Generate default content from database
            default_content = generate_imaging_session_default_content(session_id, session)
            return {"content": default_content}
            
    except Exception as e:
        logger.error(f"Error reading imaging session info: {e}")
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))


@router.put("/{session_id}/session-info")
async def save_imaging_session_info(
    session_id: str,
    content: str = Body(...),
    session: Session = Depends(get_db_session),
    config = Depends(get_config)
):
    """Save session_info.md file for imaging session."""
    try:
        # Verify session exists
        imaging_session = session.query(SessionModel).filter(
            SessionModel.id == session_id
        ).first()

        if not imaging_session:
            raise HTTPException(status_code=404, detail="Session not found")

        # Use centralized Session_Notes folder from config
        session_date = datetime.strptime(imaging_session.date, '%Y-%m-%d')
        year = session_date.year
        session_notes_dir = Path(config.paths.notes_dir) / "Imaging_Sessions" / str(year)
        session_notes_dir.mkdir(parents=True, exist_ok=True)
        
        # Session info file path - no _session_notes suffix
        info_file = session_notes_dir / f"{session_id}.md"
        info_file.write_text(content, encoding='utf-8')
        
        logger.info(f"Saved imaging session info for {session_id}: {len(content)} characters")
        
        return {"message": "Session info saved successfully", "file_path": str(info_file)}
        
    except Exception as e:
        logger.error(f"Error saving imaging session info: {e}")
        logger.error(traceback.format_exc())
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/ids")
async def get_imaging_session_ids(
    date_start: Optional[str] = None,
    date_end: Optional[str] = None,
    cameras: Optional[str] = Query(None, description="Comma-separated cameras"),
    telescopes: Optional[str] = Query(None, description="Comma-separated telescopes"),
    objects: Optional[str] = Query(None, description="Comma-separated targets"),
    filters: Optional[str] = Query(None, description="Comma-separated filters"),
    frame_types: Optional[str] = Query(None, description="Comma-separated frame types"),
    used: Optional[str] = Query(None, pattern="^(none|part|all)$", description="Lights used in processing"),
    id_contains: Optional[str] = Query(None, description="Part of the session ID"),
    session: Session = Depends(get_db_session)
):
    """
    Get all imaging session IDs matching the filters.
    Used by the previous and next buttons on the page of one of them.
    Returns sessions in descending date order.
    """
    try:
        query = session.query(SessionModel.id).order_by(desc(SessionModel.date))
        query = _apply_session_filters(query, session, date_start, date_end, cameras,
                                       telescopes, objects, filters, frame_types, used, id_contains)

        # Get just the session IDs
        session_ids = [row[0] for row in query.all()]
        
        return {
            "session_ids": session_ids,
            "total": len(session_ids)
        }
        
    except Exception as e:
        logger.error(f"Error fetching imaging session IDs: {e}")
        raise HTTPException(status_code=500, detail=str(e))

@router.delete("/{session_id}")
async def delete_imaging_session(
    session_id: str,
    scope: str = Query(
        "all",
        description="Which files to act on: 'all', 'lights', 'calibration', or 'db_only'"
    ),
    target_objects: Optional[str] = Query(
        None,
        description="Comma-separated object names; limits light-frame deletion when scope='lights' or 'all'"
    ),
    session: Session = Depends(get_db_session),
    config = Depends(get_config)
):
    """
    Delete an imaging session and, optionally, its physical files.

    scope:
      - all         — delete all physical files (lights + calibration) then DB records
      - lights      — delete only LIGHT frame files (optionally filtered by target_objects)
      - calibration — delete only DARK / FLAT / BIAS frame files
      - db_only     — remove DB records only; leave files on disk

    If all files belonging to the session are removed from the database the
    ImagingSession record itself is also deleted.  If only a subset is removed
    (e.g. scope='lights') the session record stays and the remaining files keep
    their association.
    """
    import os
    from pathlib import Path as FilePath

    DARK_TYPES  = {'DARK', 'FLAT_DARK', 'MASTER DARK'}
    FLAT_TYPES  = {'FLAT', 'MASTER FLAT'}
    BIAS_TYPES  = {'BIAS', 'MASTER BIAS'}

    VALID_SCOPES = ('all', 'lights', 'darks', 'flats', 'bias', 'db_only')
    if scope not in VALID_SCOPES:
        raise HTTPException(status_code=400, detail=f"Invalid scope '{scope}'")

    # Load session
    imaging_session = session.query(SessionModel).filter(
        SessionModel.id == session_id
    ).first()
    if not imaging_session:
        raise HTTPException(status_code=404, detail="Session not found")

    all_files = session.query(FitsFile).filter(
        FitsFile.imaging_session_id == session_id
    ).all()

    # Parse optional object filter
    object_filter: Optional[set] = None
    if target_objects:
        object_filter = {o.strip() for o in target_objects.split(',') if o.strip()}

    # -----------------------------------------------------------------------
    # Determine which records / files to act on
    # -----------------------------------------------------------------------
    def _matches_scope(f: FitsFile) -> bool:
        frame = (f.frame_type or '').upper()
        if scope == 'all':
            return True
        if scope == 'lights':
            if frame != 'LIGHT':
                return False
            if object_filter is not None:
                return bool(f.object and f.object in object_filter)
            return True
        if scope == 'darks':
            return frame in DARK_TYPES
        if scope == 'flats':
            return frame in FLAT_TYPES
        if scope == 'bias':
            return frame in BIAS_TYPES
        return False  # db_only handled separately

    files_in_scope = [f for f in all_files if _matches_scope(f)] if scope != 'db_only' else all_files

    # -----------------------------------------------------------------------
    # Delete physical files (skip for db_only)
    # -----------------------------------------------------------------------
    deleted_from_disk = 0
    failed_deletes: list = []

    if scope != 'db_only':
        for f in files_in_scope:
            file_path = (
                FilePath(f.folder) / f.file if f.folder else FilePath(f.file)
            )
            try:
                if file_path.exists():
                    file_path.unlink()
                    deleted_from_disk += 1
                else:
                    logger.warning(f"File not found on disk (skipping): {file_path}")
            except OSError as e:
                logger.error(f"Could not delete {file_path}: {e}")
                failed_deletes.append(str(file_path))

    # -----------------------------------------------------------------------
    # Remove DB records
    # -----------------------------------------------------------------------
    for f in files_in_scope:
        session.delete(f)

    # Flush so the subsequent count reflects the deletions
    session.flush()

    remaining_count = session.query(func.count(FitsFile.id)).filter(
        FitsFile.imaging_session_id == session_id
    ).scalar() or 0

    session_deleted = remaining_count == 0
    if session_deleted:
        session.delete(imaging_session)

    session.commit()

    logger.info(
        f"Deleted session {session_id}: scope={scope}, "
        f"disk={deleted_from_disk}, db={len(files_in_scope)}, "
        f"session_record_removed={session_deleted}"
    )

    return {
        "session_id": session_id,
        "session_deleted": session_deleted,
        "files_removed_from_disk": deleted_from_disk,
        "files_removed_from_db": len(files_in_scope),
        "files_remaining_in_session": remaining_count,
        "failed_deletes": failed_deletes
    }


@router.get("/{session_id}/processing-sessions")
async def get_processing_sessions_for_imaging_session(
    session_id: str,
    session: Session = Depends(get_db_session)
):
    """
    Get all processing sets that use files from this imaging session.
    Returns processing set details including frame counts.
    """
    try:
        from models import ProcessingSession, ProcessingSessionFile
        from sqlalchemy import func, distinct
        import json
        
        # Find all processing sets that contain files from this imaging session
        # We need to join: ProcessingSession -> ProcessingSessionFile -> FitsFile
        # and filter where FitsFile.session_id matches our imaging session_id
        
        processing_sessions_query = session.query(ProcessingSession).join(
            ProcessingSessionFile, ProcessingSession.id == ProcessingSessionFile.processing_session_id
        ).join(
            FitsFile, ProcessingSessionFile.fits_file_id == FitsFile.id
        ).filter(
            FitsFile.imaging_session_id == session_id
        ).distinct()
        
        processing_sessions = processing_sessions_query.all()
        
        if not processing_sessions:
            return []
        
        # Build response with file counts for each processing set
        result = []
        for ps in processing_sessions:
            # Get file counts by frame type for files from THIS imaging session
            file_counts = session.query(
                FitsFile.frame_type,
                func.count(FitsFile.id)
            ).join(ProcessingSessionFile, ProcessingSessionFile.fits_file_id == FitsFile.id).filter(
                ProcessingSessionFile.processing_session_id == ps.id,
                FitsFile.imaging_session_id == session_id  # Only count files from this imaging session
            ).group_by(FitsFile.frame_type).all()
            
            frame_counts = {'LIGHT': 0, 'DARK': 0, 'FLAT': 0, 'BIAS': 0}
            for frame_type, count in file_counts:
                if frame_type in frame_counts:
                    frame_counts[frame_type] = count
            
            # Parse objects from JSON
            objects = json.loads(ps.objects) if ps.objects else []
            objects_str = ', '.join(objects) if objects else 'N/A'
            
            result.append({
                'session_id': ps.id,
                'name': ps.name,
                'status': ps.status,
                'objects': objects_str,
                'lights': frame_counts['LIGHT'],
                'darks': frame_counts['DARK'],
                'flats': frame_counts['FLAT'],
                'bias': frame_counts['BIAS'],
                'created_at': ps.created_at.isoformat() if ps.created_at else None
            })
        
        # Sort by creation date (newest first)
        result.sort(key=lambda x: x['created_at'] or '', reverse=True)
        
        return result
        
    except Exception as e:
        logger.error(f"Error fetching processing sets for imaging session {session_id}: {e}")
        raise HTTPException(status_code=500, detail=str(e))