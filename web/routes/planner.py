"""
Target planner: when a target can be imaged from the user's site.
"""

import asyncio
import logging
import re
from datetime import date
from typing import List, Literal, Optional, Union
from zoneinfo import ZoneInfo

import requests
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

import horizons
import planner
import sites
import sky_catalog
import sky_forecast
import sky_solver
import sky_survey
import star_field
import suggestions
from models import Camera, FitsFile, ObservingSite, Telescope
from web.dependencies import get_db_service, get_db_session
from web.routes.overview import display_name, light_frames
from web.routes.sites import find_horizon, find_site, show_sites

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/planner")

# A view has dozens of tiles, and other requests need threads too
_tiles = asyncio.Semaphore(8)


class LimitValues(BaseModel):
    """See planner.Limits."""
    altitude: float = Field(ge=0, le=85)
    twilight: Literal['civil', 'nautical', 'astronomical']
    hours: float = Field(ge=0, le=16)
    moon_distance: float = Field(ge=0, le=180)
    moon_width: float = Field(ge=1, le=15)

    def limits(self) -> planner.Limits:
        return planner.Limits(**self.model_dump(include=set(planner.Limits._fields)))


class Wish(LimitValues):
    """What to suggest targets for."""
    site: int
    horizon: Optional[int] = None
    camera: str
    telescope: str
    start: date  # of the year that the planner shows
    first: int = Field(0, ge=0, lt=planner.NIGHTS)  # night of it
    nights: int = Field(30, ge=1, le=62)
    kinds: str = 'galaxies,nebulae'
    catalogs: str = ''  # all, if there are none
    shot: bool = False  # also those that were imaged
    faintest: int = Field(suggestions.FAINT, ge=1, le=3)


class ScoringValues(BaseModel):
    """See sky_forecast.Scoring."""
    cloud: float = Field(ge=0, le=100)
    transparency: int = Field(ge=1, le=5)
    hours: int = Field(ge=1, le=16)
    alone: int = Field(ge=0, le=12)
    rdps: int = Field(ge=0, le=10)
    ecmwf: int = Field(ge=0, le=10)
    hrrr: int = Field(ge=0, le=10)


class Question(LimitValues):
    """A target, the first night of the year to look at, and the limits to try."""
    site: int
    horizon: Optional[int] = None
    ra: float = Field(ge=0, lt=360)
    dec: float = Field(ge=-90, le=90)
    start: date


def _site(asked: Union[Wish, Question], db: Session) -> planner.Site:
    site = find_site(asked.site, db)
    if asked.horizon is None:
        return planner.Site(site.latitude, site.longitude)
    horizon = find_horizon(asked.horizon, site, db)
    return planner.Site(site.latitude, site.longitude, horizons.around(horizons.points_of(horizon)), horizon.offset or 0, bool(horizon.with_lowest))


@router.get("")
def get_planner(db: Session = Depends(get_db_session), db_service=Depends(get_db_service)) -> dict:
    """The locations, each with the night to start with, the saved limits and the equipment."""
    return {**show_sites(db), 'limits': planner.load_limits(db_service)._asdict(), 'gear': _gear(db)}


def _gear(db: Session) -> dict:
    """The cameras and telescopes to choose from, and the pair that was used last."""
    cameras = [c for c in db.query(Camera).order_by(Camera.name) if c.active is not False and c.pixel_size]
    telescopes = [t for t in db.query(Telescope).order_by(Telescope.name) if t.active is not False and t.focal_length]
    last = db.query(FitsFile.camera, FitsFile.telescope).filter(
        *light_frames(), FitsFile.camera.in_([c.name for c in cameras]), FitsFile.telescope.in_([t.name for t in telescopes])
    ).order_by(FitsFile.obs_timestamp.desc()).first()
    return {'cameras': [c.name for c in cameras], 'telescopes': [t.name for t in telescopes],
            # In millimeters, for the size of the frame
            'sensors': {c.name: [c.x_pixels * c.pixel_size / 1000, c.y_pixels * c.pixel_size / 1000] for c in cameras},
            'focal_lengths': {t.name: t.focal_length for t in telescopes},
            'camera': last and last[0], 'telescope': last and last[1], 'star_fields': star_field.available()}


def _shots(db: Session) -> List[suggestions.Shot]:
    """What was framed before: the solved frames, and the headers of what isn't solved."""
    shots, solved = [], set()
    for (session, target), (row, frame) in sky_solver.solutions(db, light_frames()).items():
        shots.append(suggestions.Shot(display_name(target), sky_solver.as_solution(row), True))
        solved.add((session, target))
    cameras = {c.name: c for c in db.query(Camera)}
    for f in db.query(FitsFile.imaging_session_id, FitsFile.object, FitsFile.camera, FitsFile.focal_length,
                      func.max(FitsFile.ra).label('ra'), func.max(FitsFile.dec).label('dec')).filter(
            *light_frames(), FitsFile.ra.isnot(None), FitsFile.dec.isnot(None)).group_by(
            FitsFile.imaging_session_id, FitsFile.object, FitsFile.camera, FitsFile.focal_length):
        camera = cameras.get(f.camera)
        if (f.imaging_session_id, f.object) in solved or not camera or not camera.pixel_size or not f.focal_length:
            continue
        shots.append(suggestions.Shot(display_name(f.object), sky_catalog.Solution(
            float(f.ra), float(f.dec), 206.265 * camera.pixel_size / f.focal_length, 0, 1, camera.x_pixels, camera.y_pixels), False))
    return shots


@router.get("/suggestions")
def get_suggestions(wish: Wish = Query(), db: Session = Depends(get_db_session)) -> dict:
    """Targets that fit this camera and telescope at that time of the year."""
    camera = db.query(Camera).filter(Camera.name == wish.camera).first()
    telescope = db.query(Telescope).filter(Telescope.name == wish.telescope).first()
    if not camera or not telescope or not camera.pixel_size or not telescope.focal_length:
        raise HTTPException(status_code=404, detail="The size of the frame isn't known for this camera and telescope")
    kinds = [k for k in wish.kinds.split(',') if k]
    if not set(kinds) <= set(suggestions.KINDS):
        raise HTTPException(status_code=422, detail="Unknown kind of target")
    catalogs = [c for c in wish.catalogs.split(',') if c]
    if not set(catalogs) <= set(suggestions.CATALOGS):
        raise HTTPException(status_code=422, detail="Unknown catalog")
    frame = suggestions.frame_of(camera.x_pixels, camera.y_pixels, camera.pixel_size, telescope.focal_length)
    targets, counts = suggestions.suggest(_site(wish, db), wish.limits(), frame, kinds, _shots(db), wish.start, wish.first,
                                          wish.nights, wish.shot, wish.faintest, catalogs)
    return {'frame': {'long': round(frame.long, 1), 'short': round(frame.short, 1)}, 'targets': targets,
            'catalogs': [{'value': name, 'count': count} for name, count in counts.items()]}


@router.put("/limits")
def set_limits(values: LimitValues, db_service=Depends(get_db_service)) -> dict:
    planner.save_limits(db_service, values.limits())
    return values.model_dump()


@router.get("/tonight")
def get_tonight(site: Optional[int] = None, db: Session = Depends(get_db_session)) -> dict:
    """The sun and the moon at a location, or at the default one. Without any location, `site` is None."""
    chosen = find_site(site, db) if site is not None else next(iter(sites.all_sites(db)), None)
    if not chosen:
        return {'site': None}
    return {'site': {'id': chosen.id, 'name': chosen.name, 'south': chosen.latitude < 0, 'forecast': bool(chosen.forecast)},
            **planner.tonight(planner.Site(chosen.latitude, chosen.longitude))}


def _chart_of(site: ObservingSite) -> str:
    return site.chart or sky_forecast.chart_at(site.latitude, site.longitude)


@router.get("/forecast/scoring")
def get_scoring(db_service=Depends(get_db_service)) -> dict:
    return sky_forecast.load_scoring(db_service)._asdict()


@router.get("/forecast/{site_id}")
def get_forecast(site: ObservingSite = Depends(find_site), db_service=Depends(get_db_service)) -> dict:
    """The Clear Sky Chart of a location, if the user turned it on."""
    if not site.forecast:
        raise HTTPException(status_code=404, detail="The forecast is off for this location")
    chart = _chart_of(site)
    try:
        kept = sky_forecast.load(chart)
    except sky_forecast.ChartError as e:
        raise HTTPException(status_code=502, detail=str(e))
    if kept['problem']:
        logger.warning("Clear Sky Chart %s: %s", chart, kept.get('reason') or kept['problem'])
    scoring = sky_forecast.load_scoring(db_service)
    zone = ZoneInfo(planner.time_zone(planner.Site(site.latitude, site.longitude)))
    return {**sky_forecast.show(kept, scoring, zone), 'page': sky_forecast.page_of(chart)}


@router.put("/forecast/scoring")
def set_scoring(values: ScoringValues, db_service=Depends(get_db_service)) -> dict:
    sky_forecast.save_scoring(db_service, sky_forecast.Scoring(**values.model_dump()))
    return values.model_dump()


@router.get("/objects")
def find_objects(q: str = Query(max_length=100)) -> List[dict]:
    """Catalog objects for a name or part of one, or the position that was typed."""
    return sky_catalog.search(q)


@router.get("/picture")
def get_picture(ra: float = Query(ge=0, lt=360), dec: float = Query(ge=-90, le=90),
                width: float = Query(ge=1, le=1200), height: float = Query(ge=1, le=1200)) -> FileResponse:
    """The sky survey around a position. The sides are in arcminutes."""
    try:
        path = sky_survey.picture(ra, dec, width, height)
    except (requests.RequestException, OSError, ValueError) as e:
        logger.warning("Could not get a picture from the sky survey: %s", e)
        raise HTTPException(status_code=502, detail="The sky survey didn't send a picture")
    return FileResponse(path, media_type='image/jpeg', headers={'Cache-Control': 'private, max-age=2592000'})


@router.get("/stars")
def get_star_field(ra: float = Query(ge=0, lt=360), dec: float = Query(ge=-90, le=90), rotation: float = Query(0, ge=0, le=360),
                   camera: str = Query(max_length=100), telescope: str = Query(max_length=100), name: str = Query('Star field', max_length=120),
                   picture: bool = False, db: Session = Depends(get_db_session)) -> Response:
    """A frame drawn from a star catalog: a FITS file to plate solve, or a picture to look at."""
    sensor = db.query(Camera).filter(Camera.name == camera).first()
    tube = db.query(Telescope).filter(Telescope.name == telescope).first()
    if not (sensor and sensor.pixel_size and tube and tube.focal_length):
        raise HTTPException(status_code=404, detail="The pixel size or focal length of this equipment isn't known")
    field = star_field.Field(ra, dec, rotation, sensor.x_pixels, sensor.y_pixels, sensor.pixel_size, tube.focal_length)
    try:
        if picture:
            return Response(star_field.as_picture(field), media_type='image/png')
        file = re.sub(r'[^A-Za-z0-9.+-]+', '_', name).strip('_') or 'stars'
        return Response(star_field.as_fits(field, name), media_type='application/fits',
                        headers={'Content-Disposition': f'attachment; filename="{file}.fits"'})
    except (OSError, ValueError, KeyError) as e:
        logger.warning("Could not draw a star field: %s", e)
        raise HTTPException(status_code=503, detail="The star field couldn't be drawn")


@router.get("/aladin.js")
def get_aladin() -> FileResponse:
    """The program that shows the sky survey in the browser."""
    try:
        path = sky_survey.aladin()
    except (requests.RequestException, OSError, ValueError) as e:
        logger.warning("Could not get Aladin Lite: %s", e)
        raise HTTPException(status_code=502, detail="Aladin Lite could not be downloaded")
    return FileResponse(path, media_type='text/javascript', headers={'Cache-Control': 'private, max-age=2592000'})


@router.get("/survey/{name:path}")
async def get_survey_tile(name: str) -> FileResponse:
    """A file of the sky survey, for Aladin Lite."""
    try:
        async with _tiles:
            path = await run_in_threadpool(sky_survey.tile, name)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Not part of the sky survey")
    except (requests.RequestException, OSError, ValueError) as e:
        logger.warning("Could not get %s of the sky survey: %s", name, e)
        raise HTTPException(status_code=502, detail="The sky survey didn't answer")
    return FileResponse(path, headers={'Cache-Control': 'private, max-age=2592000'})


@router.get("/season")
def get_season(question: Question = Query(), db: Session = Depends(get_db_session)) -> dict:
    return planner.season(_site(question, db), question.ra, question.dec, question.start, question.limits())


@router.get("/night/{when}")
def get_night(when: date, question: Question = Query(), db: Session = Depends(get_db_session)) -> dict:
    return planner.night(_site(question, db), question.ra, question.dec, when, question.start, question.limits())
