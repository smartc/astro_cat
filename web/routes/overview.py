"""
Targets, imaging calendar and thumbnails.
"""

import json
import logging
import re
from collections import Counter, defaultdict
from datetime import date, timedelta
from pathlib import Path
from typing import Dict, List, Optional

import numpy as np
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import FileResponse, Response
from sqlalchemy import case, distinct, func, or_
from sqlalchemy.orm import Session

from models import FitsFile, ProcessingSession, ProcessingSessionFile
from sky_solver import solutions
from thumbnails import best_light, chosen_final, make_thumbnail
from web.dependencies import get_db_session

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api")

# Names capture programs give to test shots
NOT_TARGETS = ('Snapshot', 'Adhoc Flat')

# Lights that no processing set uses are called new data for this long
NEW_DATA_DAYS = 30

CATALOG_NAME = re.compile(r'^(M|NGC|IC|C|B)(\d)')


def display_name(name: str) -> str:
    """M31 -> M 31. Other names are left alone."""
    return CATALOG_NAME.sub(r'\1 \2', name)


def light_frames():
    """Conditions for usable light frames of real targets."""
    return (
        FitsFile.frame_type == 'LIGHT',
        FitsFile.object.isnot(None),
        FitsFile.object.notin_(NOT_TARGETS),
        or_(FitsFile.bad.is_(None), FitsFile.bad == False),  # noqa: E712
        or_(FitsFile.file_not_found.is_(None), FitsFile.file_not_found == False),  # noqa: E712
    )


def is_used(db: Session):
    """1 for files that are in a processing set, otherwise 0."""
    return case((FitsFile.id.in_(db.query(ProcessingSessionFile.fits_file_id)), 1), else_=0)


def is_new_data(night: Optional[str], used_lights: int) -> bool:
    """Whether a target's lights from one imaging session are recent and not used at all."""
    since = (date.today() - timedelta(days=NEW_DATA_DAYS)).isoformat()
    return not used_lights and str(night or '')[:10] >= since


def _light_targets(db: Session) -> Dict[str, set]:
    """The targets whose light frames are in each processing set."""
    lights = defaultdict(set)
    for session_id, target in db.query(ProcessingSessionFile.processing_session_id, FitsFile.object).join(
        FitsFile, FitsFile.id == ProcessingSessionFile.fits_file_id
    ).filter(FitsFile.frame_type == 'LIGHT').distinct():
        lights[session_id].add(target)
    return lights


def processing_sessions_by_target(db: Session, targets) -> Dict[str, List[ProcessingSession]]:
    """Processing sets of each target, newest first.

    Sessions without files, such as adopted ones, are matched by their objects
    or else by the first word of their name. They don't count as using the target's data.
    """
    lights = _light_targets(db)
    result = defaultdict(list)
    for ps in db.query(ProcessingSession).order_by(ProcessingSession.created_at.desc()):
        names = lights.get(ps.id) or set(json.loads(ps.objects) if ps.objects else [])
        if not names:
            word = (ps.name.split() or [''])[0]
            # W5 also covers the panels W5 1 and W5 2
            names = {t for t in targets if word and (t == word or t.startswith(f'{word} '))}
        for name in names:
            result[name].append(ps)
    return result


def _position(ras: List[float], decs: List[float]):
    """Middle of a target's light frames, in degrees."""
    # Measured from the first frame, so targets near 0h don't average to 12h
    first = ras[0]
    offsets = (np.array(ras) - first + 180) % 360 - 180
    return round(float((first + np.median(offsets)) % 360), 3), round(float(np.median(decs)), 3)


@router.get("/targets")
def get_targets(db: Session = Depends(get_db_session)):
    """Every imaged target with its position, hours and sessions, latest first."""
    rows = db.query(
        FitsFile.object, FitsFile.filter, FitsFile.obs_date, FitsFile.imaging_session_id,
        FitsFile.exposure, FitsFile.ra, FitsFile.dec, is_used(db).label('used'),
    ).filter(*light_frames()).all()

    found = {}
    for row in rows:
        t = found.setdefault(row.object, {
            'filters': Counter(), 'nights': set(), 'sessions': {}, 'ras': [], 'decs': [], 'used': 0,
        })
        t['filters'][row.filter or 'No filter'] += row.exposure or 0
        if row.obs_date:
            t['nights'].add(str(row.obs_date)[:10])
        t['used'] += (row.exposure or 0) * row.used
        night, used = t['sessions'].get(row.imaging_session_id, ('', 0))
        t['sessions'][row.imaging_session_id] = (max(night, str(row.obs_date or '')), used + row.used)
        try:
            ra, dec = float(row.ra), float(row.dec)
        except (TypeError, ValueError):
            continue
        t['ras'].append(ra)
        t['decs'].append(dec)

    processing = processing_sessions_by_target(db, found)
    lights = _light_targets(db)
    targets = []
    for name, t in found.items():
        sessions = processing.get(name, [])
        # A set only counts when this target's light frames are in it
        using = [ps for ps in sessions if name in lights.get(ps.id, ())]
        done = any(ps.status == 'complete' for ps in using)
        ra, dec = _position(t['ras'], t['decs']) if t['ras'] else (None, None)
        targets.append({
            'key': name,
            'name': display_name(name),
            'ra': ra,
            'dec': dec,
            'hours': round(sum(t['filters'].values()) / 3600, 1),
            'used_hours': round(t['used'] / 3600, 1),
            'nights': len(t['nights']),
            'first': min(t['nights'], default=None),
            'last': max(t['nights'], default=None),
            'filters': [{'name': f, 'hours': round(s / 3600, 1)} for f, s in t['filters'].most_common()],
            'imaging_sessions': len(t['sessions']),
            'new_sessions': sum(is_new_data(*s) for s in t['sessions'].values()),
            'processing_sessions': [{'id': ps.id, 'name': ps.name, 'status': ps.status} for ps in sessions],
            'state': 'done' if done else 'processing' if using else 'new',
        })
    targets.sort(key=lambda t: (t['last'] or '', t['hours']), reverse=True)
    return {'targets': targets}


@router.get("/imaging-history")
def get_imaging_history(db: Session = Depends(get_db_session)):
    """Hours per night, and per year, telescope, camera and rig."""
    rows = db.query(
        FitsFile.obs_date, FitsFile.telescope, FitsFile.camera, FitsFile.object, func.sum(FitsFile.exposure),
    ).filter(*light_frames()).group_by(
        FitsFile.obs_date, FitsFile.telescope, FitsFile.camera, FitsFile.object
    ).all()

    nights = Counter()
    groups = {key: defaultdict(lambda: [0, set()]) for key in ('year', 'telescope', 'camera', 'rig')}
    for date, telescope, camera, target, seconds in rows:
        if not date:
            continue
        date, seconds = str(date)[:10], seconds or 0
        telescope, camera = telescope or 'Unknown', camera or 'Unknown'
        nights[date] += seconds
        for key, name in (('year', date[:4]), ('telescope', telescope), ('camera', camera),
                          ('rig', f'{telescope} · {camera}')):
            groups[key][name][0] += seconds
            groups[key][name][1].add(target)

    def summary(key):
        items = [{'name': name, 'hours': round(seconds / 3600, 1), 'targets': len(targets)}
                 for name, (seconds, targets) in groups[key].items()]
        return sorted(items, key=(lambda i: i['name']) if key == 'year' else (lambda i: -i['hours']))

    return {
        'nights': {date: round(seconds / 3600, 2) for date, seconds in sorted(nights.items())},
        'totals': {key: summary(key) for key in groups},
        'hours': round(sum(nights.values()) / 3600),
    }


# ----------------------------------------------------------------------------
# Thumbnails
# ----------------------------------------------------------------------------

def _raw_picture(db: Session, *conditions) -> Optional[Path]:
    light = best_light(db.query(
        FitsFile.folder, FitsFile.file, FitsFile.filter, FitsFile.exposure, FitsFile.obs_timestamp,
    ).filter(*light_frames(), *conditions))
    return Path(light.folder or '', light.file) if light else None


def _main_target(db: Session, *conditions) -> Optional[str]:
    """The target with the most hours."""
    row = db.query(FitsFile.object).filter(*light_frames(), *conditions).group_by(FitsFile.object).order_by(
        func.sum(FitsFile.exposure).desc()).first()
    return row[0] if row else None


def solved_lights(db: Session, processing_session_id: str):
    """[(lights, solution, frame)] for the targets and nights in a processing set, most lights first."""
    counts = {(s, t): n for s, t, n in db.query(
        FitsFile.imaging_session_id, FitsFile.object, func.count(FitsFile.id),
    ).filter(*light_frames(), _in_processing_session(processing_session_id)).group_by(
        FitsFile.imaging_session_id, FitsFile.object)}
    found = solutions(db, [*light_frames(), FitsFile.imaging_session_id.in_({s for s, _ in counts})])
    return sorted(((counts[key], row, frame) for key, (row, frame) in found.items() if key in counts),
                  key=lambda f: (-f[0], str(f[2].obs_date)))


def _in_processing_session(session_id: str):
    return FitsFile.id.in_(
        ProcessingSessionFile.__table__.select().with_only_columns(ProcessingSessionFile.fits_file_id).where(
            ProcessingSessionFile.processing_session_id == session_id))


def _serve(request: Request, db: Session, *sources, large: bool = False) -> Response:
    """The first source that can be turned into a picture."""
    # Making one can take a while, and others need the connection
    db.close()
    for source in sources:
        if source is None:
            continue
        try:
            path = make_thumbnail(source, large)
        except Exception as e:
            logger.warning(f"Could not make a thumbnail of {source}: {e}")
            continue
        # no-cache: the browser asks each time, but only downloads changes
        headers = {"Cache-Control": "private, no-cache", "ETag": f'"{path.stem}"'}
        if request.headers.get("if-none-match") == headers["ETag"]:
            return Response(status_code=304, headers=headers)
        return FileResponse(path, media_type="image/jpeg", headers=headers)
    raise HTTPException(status_code=404, detail="No image")


@router.get("/thumbnails/imaging-session/{session_id}")
def imaging_session_thumbnail(request: Request, session_id: str, target: Optional[str] = None, large: bool = False,
                              db: Session = Depends(get_db_session)):
    """A light frame from that night. A large one is the solved frame, so the labels fit it."""
    in_session = FitsFile.imaging_session_id == session_id
    target = target or _main_target(db, in_session)
    solved = None
    if large:
        found = solutions(db, [*light_frames(), in_session, FitsFile.object == target]).get((session_id, target))
        solved = found and Path(found[1].folder or '', found[1].file)
    return _serve(request, db, solved, _raw_picture(db, in_session, FitsFile.object == target), large=large)


@router.get("/thumbnails/processing-session/{session_id}")
def processing_session_thumbnail(request: Request, session_id: str, file: Optional[str] = None, large: bool = False,
                                 db: Session = Depends(get_db_session)):
    """The session's chosen or newest final image, or else one of its light frames.

    `file` shows another of its final images, for choosing between them.
    """
    ps = db.get(ProcessingSession, session_id)
    if not ps:
        raise HTTPException(status_code=404, detail="Processing set not found")
    final = chosen_final(ps.folder_path, file or ps.thumbnail_file)
    if file and (not final or final['file'] != file):
        raise HTTPException(status_code=404, detail="No such final image")
    if file:
        return _serve(request, db, final['path'], large=large)
    in_session = _in_processing_session(session_id)
    # A large light frame is a solved one, so the labels fit it
    solved = solved_lights(db, session_id) if large and not final else None
    solved = solved and Path(solved[0][2].folder or '', solved[0][2].file)
    raw = _raw_picture(db, in_session, FitsFile.object == _main_target(db, in_session))
    return _serve(request, db, final and final['path'], solved, raw, large=large)


@router.get("/thumbnails/target")
def target_thumbnail(request: Request, name: str, db: Session = Depends(get_db_session)):
    """The newest final image of this target, or else one of its light frames."""
    sessions = processing_sessions_by_target(db, [name]).get(name, [])
    shared = dict(db.query(
        ProcessingSessionFile.processing_session_id, func.count(distinct(FitsFile.object)),
    ).join(FitsFile, FitsFile.id == ProcessingSessionFile.fits_file_id).filter(
        FitsFile.frame_type == 'LIGHT').group_by(ProcessingSessionFile.processing_session_id).all())
    finals = []
    for ps in sessions:
        final = chosen_final(ps.folder_path, ps.thumbnail_file)
        if final:
            # Sessions with several targets may show another one, so they come last
            finals.append((shared.get(ps.id, 1) == 1, final['modified'], final['path']))
    finals.sort(key=lambda f: f[:2], reverse=True)
    return _serve(request, db, *[f[2] for f in finals], _raw_picture(db, FitsFile.object == name))
