"""
Solved frames: what is in the picture, and the settings of the astrometry server.
"""

import logging
import math
import sys
import threading
from collections import Counter
from itertools import combinations
from typing import Dict, List, Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

import frame_matches
import frame_quality
import sky_solver
import xisf
from models import FinalSolution, FitsFile, ProcessingSession, ProcessingSessionFile, SkySolution
from sky_catalog import Solution, directions, map_of, objects_in
from thumbnails import chosen_final, final_images
from web.dependencies import get_config, get_db_service, get_db_session
from web.routes.overview import display_name, light_frames, solved_lights

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api")

MAP_LIMIT = 30  # degrees; frames further apart would only be dots on a map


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
    """Where a processing set's picture points, and how its light frames are framed.

    The picture is a final image, if there is one,
    or else one of the solved light frames.
    """
    ps = db.get(ProcessingSession, session_id)
    if not ps:
        raise HTTPException(status_code=404, detail="Processing set not found")
    lights = solved_lights(db, session_id)
    final = chosen_final(ps.folder_path, ps.thumbnail_file)
    if final:
        solution = sky_solver.final_solution(db, final['path'])
    else:
        solution = sky_solver.as_solution(lights[0][1]) if lights else None
    groups = _light_groups(db, session_id)
    framings = _framings(lights, groups)
    placed = {(frame.imaging_session_id, frame.object) for _, _, frame in lights}
    unplaced = [g for key, g in groups.items() if key not in placed]
    return {
        'picture': 'final' if final else 'light' if lights else None,
        'sky': solution and _describe(solution),
        'framings': framings,
        'unplaced': _totals(unplaced) if unplaced else None,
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


def _light_groups(db: Session, session_id: str) -> Dict[tuple, dict]:
    """All light frames of a processing set, by imaging session and target."""
    groups = {}
    for imaging_session, target, filter_name, count, seconds, night in db.query(
        FitsFile.imaging_session_id, FitsFile.object, FitsFile.filter,
        func.count(FitsFile.id), func.sum(FitsFile.exposure), func.min(FitsFile.obs_date),
    ).join(ProcessingSessionFile, ProcessingSessionFile.fits_file_id == FitsFile.id).filter(
        ProcessingSessionFile.processing_session_id == session_id, FitsFile.frame_type == 'LIGHT',
    ).group_by(FitsFile.imaging_session_id, FitsFile.object, FitsFile.filter):
        group = groups.setdefault((imaging_session, target), {
            'session_id': imaging_session, 'object': target, 'name': display_name(target or 'No target'),
            'date': night, 'lights': 0, 'seconds': 0, 'filters': []})
        group['lights'] += count
        group['seconds'] += seconds or 0
        group['filters'].append({'name': filter_name or 'No filter', 'seconds': seconds or 0})
    return groups


def _totals(groups: List[dict]) -> dict:
    filters = {}
    for g in groups:
        for f in g['filters']:
            filters[f['name']] = filters.get(f['name'], 0) + f['seconds']
    return {
        'lights': sum(g['lights'] for g in groups),
        'seconds': sum(g['seconds'] for g in groups),
        'filters': [{'name': name, 'seconds': s} for name, s in sorted(filters.items(), key=lambda f: -f[1])],
        'sessions': sorted(groups, key=lambda g: (str(g['date']), g['name'])),
    }


def same_framing(row: SkySolution, frame: FitsFile, other_row: SkySolution, other: FitsFile) -> bool:
    field = row.width * row.scale / 3600
    # Turned by half a circle it's the same framing, from the other side of the meridian
    turned = abs((_rotation(other_row) - _rotation(row) + 90) % 180 - 90)
    return (other.camera == frame.camera and other.telescope == frame.telescope
            and apart(row, other_row) < field / 10 and turned < 5)


def _framings(lights, groups: Dict[tuple, dict]) -> List[dict]:
    """The different ways that the light frames are framed, most lights first."""
    framings = []
    for _, row, frame in lights:
        group = groups[frame.imaging_session_id, frame.object]
        for f in framings:
            if same_framing(row, frame, *f['solved']):
                f['groups'].append(group)
                break
        else:
            framings.append({'groups': [group], 'solved': (row, frame), 'camera': frame.camera, 'telescope': frame.telescope,
                             'ra': row.ra, 'dec': row.dec, 'rotation': _rotation(row),
                             'solution': sky_solver.as_solution(row)})
    for f in framings:
        members = f.pop('groups')
        del f['solved']
        f['targets'] = sorted({g['name'] for g in members})
        f.update(_totals(members))
    return sorted(framings, key=lambda f: -f['lights'])


def apart(a, b) -> float:
    """Degrees between the centers of two frames."""
    dec_a, dec_b, ra = math.radians(a.dec), math.radians(b.dec), math.radians(a.ra - b.ra)
    cosine = math.sin(dec_a) * math.sin(dec_b) + math.cos(dec_a) * math.cos(dec_b) * math.cos(ra)
    return math.degrees(math.acos(max(-1, min(1, cosine))))


def _map(framings: List[dict], final: Optional[Solution]) -> Optional[dict]:
    """A map of the framings, if there is more than one and they are near each other. Gives each of them its outline."""
    frames = [f.pop('solution') for f in framings]
    if len(frames) < 2:
        return None
    every = frames + ([final] if final else [])
    if any(apart(a, b) > MAP_LIMIT for a, b in combinations(every, 2)):
        return None
    chart, outlines = map_of(every)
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


LEAST_OVERLAP = 0.25  # of a frame of the set; the page can ask for more


@router.get("/processing-sessions/{session_id}/matching-frames")
def get_matching_frames(session_id: str, db: Session = Depends(get_db_session), db_service=Depends(get_db_service)) -> dict:
    """Light frames that aren't in a processing set, but point at the same part of the sky.

    Each has its overlap with every framing of the set, and how far it's turned from it.
    """
    framings, others, unsolved = _own_and_others(db, session_id)
    found = []
    for p in others:
        fits = [(frame_matches.overlap(f.solution, p.solution), frame_matches.turned(f.solution, p.solution)) for f in framings]
        if any(overlap >= LEAST_OVERLAP for overlap, _ in fits):
            found.append((p, fits))
    found.sort(key=lambda m: (str(m[0].files[0].obs_date), m[0].files[0].id), reverse=True)

    outlines = _outlines([f.solution for f in framings] + [p.solution for p, _ in found])
    describe = _describer(db, db_service, [p for p, _ in found])
    return {
        'framings': [_framing(p, outline) for p, outline in zip(framings, outlines)],
        'matches': [{
            **_panel(p), 'outline': outline, 'exact': p.exact, **describe(p),
            'fits': [{'overlap': round(overlap, 3), 'turned': round(abs(turned), 1)} for overlap, turned in fits],
        } for (p, fits), outline in zip(found, outlines[len(framings):])],
        'unsolved': unsolved,
    }


@router.get("/processing-sessions/{session_id}/mosaic-panels")
def get_mosaic_panels(session_id: str, db: Session = Depends(get_db_session), db_service=Depends(get_db_service)) -> dict:
    """Light frames beside those of a processing set, which could be other panels of a mosaic.

    Each panel lists its neighbours: 'own' and a number for a framing of the set, or the number of another panel.
    The page follows them from the set, with the limits chosen there.
    """
    own, others, unsolved = _own_and_others(db, session_id)
    found = [m for m in frame_matches.mosaic(own, others) if apart(own[0].solution, m.panel.solution) <= MAP_LIMIT]
    outlines = _outlines([f.solution for f in own] + [m.panel.solution for m in found])
    describe = _describer(db, db_service, [p for m in found for p in m.nights])
    return {
        'own': [_framing(p, outline) for p, outline in zip(own, outlines)],
        'panels': [{
            **_panel(m.panel), 'outline': outline, 'exact': m.panel.exact,
            'direction': frame_matches.direction(own[0].solution, m.panel.solution),
            'neighbours': [{'to': f'own{i}' if in_set else i, 'overlap': round(overlap, 3), 'turned': round(turned, 1)}
                           for in_set, i, overlap, turned in m.neighbours],
            'sessions': sorted(({'key': p.files[0].id, **describe(p)} for p in m.nights), key=lambda s: str(s['date']), reverse=True),
        } for m, outline in zip(found, outlines[len(own):])],
        'unsolved': unsolved,
    }


def _own_and_others(db: Session, session_id: str) -> tuple:
    """The framings of a set, the panels of all other light frames, and how many targets of sessions aren't solved."""
    if not db.get(ProcessingSession, session_id):
        raise HTTPException(status_code=404, detail="Processing set not found")
    in_set = {i for i, in db.query(ProcessingSessionFile.fits_file_id).filter(
        ProcessingSessionFile.processing_session_id == session_id)}
    panels = frame_matches.panels(db, light_frames())
    own, others = [], []
    for p in panels:
        mine = [f for f in p.files if f.id in in_set]
        rest = [f for f in p.files if f.id not in in_set]
        if mine:
            own.append(p._replace(files=mine))
        if rest:
            others.append(p._replace(files=rest))
    solved = {(p.files[0].imaging_session_id, p.files[0].object) for p in panels}
    lights = {(s, t) for s, t in db.query(FitsFile.imaging_session_id, FitsFile.object).filter(*light_frames()).distinct()}
    return frame_matches.framings(own), others, len(lights - solved)


def _outlines(frames: List[Solution]) -> list:
    """The corners of each frame on one map. None for those far from the first one."""
    outlines = [None] * len(frames)
    near = [i for i, frame in enumerate(frames) if apart(frames[0], frame) <= MAP_LIMIT]
    if near:
        for i, outline in zip(near, map_of([frames[i] for i in near])[1]):
            outlines[i] = outline
    return outlines


def _describer(db: Session, db_service, panels: List[frame_matches.Panel]):
    """A function that describes the light frames of any of these panels."""
    file_ids = [f.id for p in panels for f in p.files]
    sets = _sets_of(db, file_ids)
    quality = {f['id']: f for target in frame_quality.by_target(
        db, light_frames(), FitsFile.id.in_(file_ids), frame_quality.load_limits(db_service)).values() for f in target['frames_list']}

    def describe(p: frame_matches.Panel) -> dict:
        return {
            'session_id': p.files[0].imaging_session_id, 'name': display_name(p.files[0].object), 'date': p.files[0].obs_date,
            'filters': _by_filter(p.files, quality),
            'sets': sorted({s for f in p.files for s in sets.get(f.id, ())}, key=lambda s: s[1]),
        }
    return describe


def _framing(p: frame_matches.Panel, outline) -> dict:
    return {**_panel(p), 'outline': outline, 'targets': sorted({display_name(f.object) for f in p.files}), 'lights': len(p.files),
            'dates': sorted({str(f.obs_date) for f in p.files if f.obs_date})}


def _panel(p: frame_matches.Panel) -> dict:
    camera, telescope = frame_matches.rig(p)
    return {'camera': camera, 'telescope': telescope, 'rotation': _rotation(p.solution)}


def _by_filter(files, quality: Dict[int, dict]) -> List[dict]:
    filters = {}
    for f in files:
        part = filters.setdefault(f.filter or 'No filter', {'name': f.filter or 'No filter', 'seconds': 0, 'file_ids': [], 'quality': []})
        part['seconds'] += f.exposure or 0
        part['file_ids'].append(f.id)
        if f.id in quality:
            q = quality[f.id]
            part['quality'].append({**{name: q[name] and round(q[name], 3) for name in ('pixels', 'size', 'eccentricity', 'signal')},
                                    'state': q['state'], 'flagged': bool(q['flags'])})
    return sorted(filters.values(), key=lambda f: -f['seconds'])


def _sets_of(db: Session, file_ids: List[int]) -> Dict[int, list]:
    """{file: [(ID, name)]} of the processing sets that light frames are in."""
    wanted, sets = set(file_ids), {}
    for file_id, set_id, name in db.query(
        ProcessingSessionFile.fits_file_id, ProcessingSession.id, ProcessingSession.name,
    ).join(ProcessingSession, ProcessingSession.id == ProcessingSessionFile.processing_session_id).join(
            FitsFile, FitsFile.id == ProcessingSessionFile.fits_file_id).filter(FitsFile.frame_type == 'LIGHT'):
        if file_id in wanted:
            sets.setdefault(file_id, []).append((set_id, name))
    return sets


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
        raise HTTPException(status_code=404, detail="Processing set not found")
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
