"""
Solved frames: what is in the picture, and the settings of the astrometry server.
"""

import logging
import sys
from collections import Counter
from typing import Dict, Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

import sky_solver
from models import FitsFile, SkySolution
from sky_catalog import directions, objects_in
from web.dependencies import get_config, get_db_session
from web.routes.overview import light_frames

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api")


@router.get("/imaging-sessions/{session_id}/sky")
def get_session_sky(session_id: str, db: Session = Depends(get_db_session)) -> Dict[str, dict]:
    """The solved frame of each target in an imaging session, with the catalog objects in it."""
    result = {}
    conditions = [*light_frames(), FitsFile.imaging_session_id == session_id]
    for (_, target), (row, _) in sky_solver.solutions(db, conditions).items():
        solution = sky_solver.as_solution(row)
        result[target] = {
            'width': row.width,
            'height': row.height,
            'ra': row.ra,
            'dec': row.dec,
            'scale': round(row.scale, 2),
            'field': [round(side * row.scale / 60, 1) for side in (row.width, row.height)],
            # As N.I.N.A. shows it, not as the server does
            'rotation': round((row.orientation + 180) % 360, 1),
            **directions(solution),
            'objects': objects_in(solution),
        }
    return result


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
    """Forget the frames that couldn't be solved, so they are tried again."""
    count = db.query(SkySolution).filter(SkySolution.solved == False).delete(synchronize_session=False)  # noqa: E712
    db.commit()
    if _solver():
        _solver().settings_changed()
    return {'count': count}
