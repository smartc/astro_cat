"""
Solved frames: what is in the picture, and the settings of the astrometry server.
"""

import logging
import math
import sys
import threading
from collections import Counter
from typing import Dict, List, Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

import sky_solver
import xisf
from models import FinalSolution, FitsFile, ProcessingSession, SkySolution
from sky_catalog import Solution, directions, map_of, objects_in
from thumbnails import chosen_final, final_images
from web.dependencies import get_config, get_db_session
from web.routes.overview import display_name, light_frames, solved_lights

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api")


@router.get("/imaging-sessions/{session_id}/sky")
def get_session_sky(session_id: str, db: Session = Depends(get_db_session)) -> Dict[str, dict]:
    """The solved frame of each target in an imaging session, with the catalog objects in it."""
    result = {}
    conditions = [*light_frames(), FitsFile.imaging_session_id == session_id]
    for (_, target), (row, _) in sky_solver.solutions(db, conditions).items():
        result[target] = _describe(sky_solver.as_solution(row))
    return result


@router.get("/processing-sessions/{session_id}/sky")
def get_processing_session_sky(session_id: str, db: Session = Depends(get_db_session)) -> dict:
    """Where a processing session's picture points, and how its light frames are framed.

    The picture is a final image, if there is one,
    or else one of the solved light frames.
    """
    ps = db.get(ProcessingSession, session_id)
    if not ps:
        raise HTTPException(status_code=404, detail="Processing session not found")
    lights = solved_lights(db, session_id)
    final = chosen_final(ps.folder_path, ps.thumbnail_file)
    if final:
        solution = sky_solver.final_solution(db, final['path'])
    else:
        solution = sky_solver.as_solution(lights[0][1]) if lights else None
    framings = _framings(lights)
    return {
        'picture': 'final' if final else 'light' if lights else None,
        'sky': solution and _describe(solution),
        'framings': framings,
        'map': _map(framings, solution if final else None),
        'can_save': bool(final and solution and _unsolved_xisf(final['path'])),
    }


def _describe(solution: Solution) -> dict:
    return {
        'width': solution.width,
        'height': solution.height,
        'ra': solution.ra,
        'dec': solution.dec,
        'scale': round(solution.scale, 2),
        'field': [round(side * solution.scale / 60, 1) for side in (solution.width, solution.height)],
        'rotation': _rotation(solution),
        **directions(solution),
        'objects': objects_in(solution),
    }


def _rotation(solution) -> float:
    """As N.I.N.A. shows it, not as the server does."""
    return round((solution.orientation + 180) % 360, 1) % 360


def _framings(lights) -> List[dict]:
    """The different ways that the light frames are framed, most lights first."""
    framings = []
    for count, row, frame in lights:
        for f in framings:
            field = row.width * row.scale / 3600
            off = math.hypot(((f['ra'] - row.ra + 180) % 360 - 180) * math.cos(math.radians(row.dec)), f['dec'] - row.dec)
            # Turned by half a circle it's the same framing, from the other side of the meridian
            turned = abs((f['rotation'] - _rotation(row) + 90) % 180 - 90)
            if f['camera'] == frame.camera and f['telescope'] == frame.telescope and off < field / 10 and turned < 5:
                f['lights'] += count
                f['targets'].add(display_name(frame.object))
                break
        else:
            framings.append({'targets': {display_name(frame.object)}, 'camera': frame.camera, 'telescope': frame.telescope,
                             'lights': count, 'ra': row.ra, 'dec': row.dec, 'rotation': _rotation(row),
                             'solution': sky_solver.as_solution(row)})
    for f in framings:
        f['targets'] = sorted(f['targets'])
    return sorted(framings, key=lambda f: -f['lights'])


def _map(framings: List[dict], final: Optional[Solution]) -> Optional[dict]:
    """A map of the framings, if there is more than one. Gives each of them its outline."""
    frames = [f.pop('solution') for f in framings]
    if len(frames) < 2:
        return None
    chart, outlines = map_of(frames + ([final] if final else []))
    for f, outline in zip(framings, outlines):
        f['outline'] = outline
    objects = [o for o in objects_in(chart) if not o['partly'] and o['kind'] != 'star' and o['rx'] < chart.width / 2]
    return {
        'width': chart.width,
        'height': chart.height,
        'field': [round(side * chart.scale / 60, 1) for side in (chart.width, chart.height)],
        'objects': objects[:6],
        'final': outlines[-1] if final else None,
    }


# ----------------------------------------------------------------------------
# Saving a solution in the XISF file of a final image
# ----------------------------------------------------------------------------

_saving = {}  # session ID: {'state': 'solving', 'writing', 'done' or 'failed', 'message'}
_saving_lock = threading.Lock()


class SaveSolution(BaseModel):
    file: str = Field(max_length=1000)  # as listed by final-images


def _unsolved_xisf(path):
    """The XISF file of a final image, if it has no solution yet."""
    source = path.with_suffix('.xisf')
    return source if source.is_file() and not source.is_symlink() and not xisf.solution(source) else None


@router.post("/processing-sessions/{session_id}/save-solution")
def save_solution(session_id: str, request: SaveSolution, db: Session = Depends(get_db_session)) -> dict:
    """Write a final image's solution into its XISF file. This goes on in the background."""
    ps = db.get(ProcessingSession, session_id)
    if not ps:
        raise HTTPException(status_code=404, detail="Processing session not found")
    image = next((i for i in final_images(ps.folder_path) if i['file'] == request.file), None)
    source = image and _unsolved_xisf(image['path'])
    solution = image and sky_solver.final_solution(db, image['path'])
    if not source or not solution:
        raise HTTPException(status_code=400, detail="This image has no XISF file without a solution, or isn't solved yet")
    with _saving_lock:
        if any(s['state'] in ('solving', 'writing') for s in _saving.values()):
            raise HTTPException(status_code=409, detail="Another file is being saved. Try again when it's done.")
        _saving[session_id] = {'state': 'writing' if source == image['path'] else 'solving', 'message': None}
    threading.Thread(target=_save_solution, args=(session_id, image['path'], source, solution), daemon=True).start()
    return _saving[session_id]


@router.get("/processing-sessions/{session_id}/save-solution")
def get_save_solution(session_id: str) -> dict:
    return _saving.get(session_id, {'state': None, 'message': None})


def _save_solution(session_id: str, image, source, solution: Solution):
    try:
        if source != image:
            # The JPG may have been cut or turned after the XISF was saved, so the XISF is solved itself
            settings = sky_solver.load_settings()
            if not settings['enabled'] or not settings['url']:
                raise ValueError('Solving is turned off on the Configuration page')
            server = sky_solver.AstrometryServer(settings['url'], settings['api_key'])
            solution = sky_solver.solve_final(server, source, solution.ra, solution.dec)
            if not solution:
                raise ValueError("The astrometry server couldn't solve the XISF file")
            _saving[session_id] = {'state': 'writing', 'message': None}
        xisf.save_solution(source, solution)
        logger.info(f"Saved the solution in {source}")
        _saving[session_id] = {'state': 'done', 'message': source.name}
    except Exception as e:
        logger.exception(f"Could not save the solution in {source}")
        _saving[session_id] = {'state': 'failed', 'message': str(e)}


# ----------------------------------------------------------------------------
# Settings
# ----------------------------------------------------------------------------

class SolvingSettings(BaseModel):
    enabled: bool
    url: str = Field('', max_length=300)
    api_key: Optional[str] = Field(None, max_length=300)  # None keeps the saved one


def _solver():
    return sys.modules['web.app'].sky_worker


@router.get("/solving")
def get_solving(db: Session = Depends(get_db_session), config=Depends(get_config)):
    """The settings, without the key itself, and how far solving has got."""
    settings = sky_solver.load_settings()
    solver = _solver()
    conditions = light_frames()
    solved = sky_solver.solutions(db, conditions)
    waiting = len(sky_solver.waiting(db, conditions, config.paths.quarantine_dir))
    tries = Counter((s, t) for s, t in db.query(FitsFile.imaging_session_id, FitsFile.object).join(
        SkySolution, SkySolution.fits_file_id == FitsFile.id).filter(*conditions, SkySolution.solved == False))  # noqa: E712
    return {
        'enabled': settings['enabled'],
        'url': settings['url'],
        'has_key': bool(settings['api_key']),
        'state': solver.state if solver else 'off',
        'problem': solver.problem if solver else None,
        'solved': len(solved),
        'waiting': waiting,
        'failed': sum(n >= sky_solver.MAX_TRIES and key not in solved for key, n in tries.items()),
    }


@router.put("/solving")
def set_solving(settings: SolvingSettings):
    """Save the settings. When solving is on, the server has to answer first."""
    saved = sky_solver.load_settings()
    url = settings.url.strip().rstrip('/')
    # A key belongs to one server, so it is never sent to another
    kept = saved['api_key'] if url == saved['url'] else ''
    new = {
        'enabled': settings.enabled,
        'url': url,
        'api_key': kept if settings.api_key is None else settings.api_key.strip(),
    }
    if url and (urlsplit(url).scheme not in ('http', 'https') or not urlsplit(url).hostname):
        raise HTTPException(status_code=400, detail="The address must start with http:// or https://")
    if new['enabled']:
        if not url:
            raise HTTPException(status_code=400, detail="Enter the address of the astrometry server")
        try:
            sky_solver.AstrometryServer(url, new['api_key']).login()
        except sky_solver.ServerProblem as e:
            raise HTTPException(status_code=400, detail=str(e))
    sky_solver.save_settings(new)
    if _solver():
        _solver().settings_changed()
    return {'message': 'Saved'}


@router.post("/solving/retry")
def retry_failed(db: Session = Depends(get_db_session)):
    """Forget the frames and final images that couldn't be solved, so they are tried again."""
    count = sum(db.query(table).filter(table.solved == False).delete(synchronize_session=False)  # noqa: E712
                for table in (SkySolution, FinalSolution))
    db.commit()
    if _solver():
        _solver().settings_changed()
    return {'count': count}
