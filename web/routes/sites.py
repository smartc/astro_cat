"""
The locations of the planner, and their horizons.
"""

import json
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

import horizons
import planner
import sky_forecast
import sites
from models import ObservingHorizon, ObservingSite
from web.dependencies import get_db_session

router = APIRouter(prefix="/api/planner/sites")


class SiteValues(BaseModel):
    name: str = Field(min_length=1, max_length=50)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    is_default: bool = False
    forecast: bool = False
    chart: str = Field('', max_length=200)


class HorizonValues(BaseModel):
    name: str = Field(min_length=1, max_length=50)
    file: Optional[str] = Field(None, max_length=255)  # its name
    offset: float = Field(0, ge=0, le=45)
    with_lowest: bool = False
    text: Optional[str] = Field(None, max_length=500_000)  # what is in it. Without it, the points stay as they are


def show_sites(db: Session, chosen: Optional[int] = None, horizon: Optional[int] = None) -> dict:
    """All locations, and the location and horizon that were just saved."""
    shown = []
    for s in sites.all_sites(db):
        place = planner.Site(s.latitude, s.longitude)
        shown.append({'id': s.id, 'name': s.name, 'latitude': s.latitude, 'longitude': s.longitude, 'is_default': bool(s.is_default),
                      'forecast': bool(s.forecast), 'chart': s.chart or '', 'chart_here': sky_forecast.chart_at(s.latitude, s.longitude),
                      'horizons': [{'id': h.id, 'name': h.name, 'file': h.file, 'points': horizons.points_of(h),
                                    'offset': h.offset or 0, 'with_lowest': bool(h.with_lowest)} for h in horizons.of_site(db, s.id)],
                      'time_zone': planner.time_zone(place), 'night': planner.current_night(place)})
    return {'sites': shown, 'chosen': chosen, 'horizon': horizon}


def find_site(site_id: int, db: Session = Depends(get_db_session)) -> ObservingSite:
    site = db.get(ObservingSite, site_id)
    if not site:
        raise HTTPException(status_code=404, detail="This location doesn't exist any more")
    return site


def find_horizon(horizon_id: int, site: ObservingSite = Depends(find_site), db: Session = Depends(get_db_session)) -> ObservingHorizon:
    horizon = db.get(ObservingHorizon, horizon_id)
    if not horizon or horizon.site_id != site.id:
        raise HTTPException(status_code=404, detail="This horizon doesn't exist any more")
    return horizon


def _save(site: ObservingSite, values: SiteValues, db: Session) -> dict:
    name = values.name.strip()
    others = [s for s in sites.all_sites(db) if s.id != site.id]
    if not name:
        raise HTTPException(status_code=400, detail="The location needs a name")
    if any(s.name.lower() == name.lower() for s in others):
        raise HTTPException(status_code=400, detail=f"There is already a location named {name}")
    try:
        chart = sky_forecast.chart_name(values.chart) if values.chart.strip() else None
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    # The one at the position follows it when it changes
    site.forecast, site.chart = values.forecast, chart if chart != sky_forecast.chart_at(values.latitude, values.longitude) else None
    site.name, site.latitude, site.longitude = name, values.latitude, values.longitude
    # There is always one default
    site.is_default = bool(values.is_default or site.is_default or not others)
    if site.is_default:
        for other in others:
            other.is_default = False
    db.add(site)
    db.commit()
    return show_sites(db, site.id)


@router.post("")
def add_site(values: SiteValues, db: Session = Depends(get_db_session)) -> dict:
    return _save(ObservingSite(), values, db)


@router.put("/{site_id}")
def change_site(values: SiteValues, site: ObservingSite = Depends(find_site), db: Session = Depends(get_db_session)) -> dict:
    return _save(site, values, db)


@router.delete("/{site_id}")
def remove_site(site: ObservingSite = Depends(find_site), db: Session = Depends(get_db_session)) -> dict:
    others = [s for s in sites.all_sites(db) if s.id != site.id]
    if not others:
        raise HTTPException(status_code=400, detail="The last location can't be removed")
    if site.is_default:
        others[0].is_default = True
    db.query(ObservingHorizon).filter(ObservingHorizon.site_id == site.id).delete()
    db.delete(site)
    db.commit()
    return show_sites(db)


def _save_horizon(horizon: ObservingHorizon, values: HorizonValues, db: Session) -> dict:
    name = values.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="The horizon needs a name")
    if any(h.name.lower() == name.lower() for h in horizons.of_site(db, horizon.site_id) if h.id != horizon.id):
        raise HTTPException(status_code=400, detail=f"This location already has a horizon named {name}")
    if values.text is not None:
        try:
            horizon.points = json.dumps(horizons.read(values.text))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        horizon.file = (values.file or '')[:100] or None
    elif not horizon.points:
        raise HTTPException(status_code=400, detail="Choose a horizon file")
    horizon.name, horizon.offset, horizon.with_lowest = name, values.offset, values.with_lowest
    db.add(horizon)
    db.commit()
    return show_sites(db, horizon.site_id, horizon.id)


@router.post("/{site_id}/horizons")
def add_horizon(values: HorizonValues, site: ObservingSite = Depends(find_site), db: Session = Depends(get_db_session)) -> dict:
    return _save_horizon(ObservingHorizon(site_id=site.id), values, db)


@router.put("/{site_id}/horizons/{horizon_id}")
def change_horizon(values: HorizonValues, horizon: ObservingHorizon = Depends(find_horizon), db: Session = Depends(get_db_session)) -> dict:
    return _save_horizon(horizon, values, db)


@router.delete("/{site_id}/horizons/{horizon_id}")
def remove_horizon(horizon: ObservingHorizon = Depends(find_horizon), db: Session = Depends(get_db_session)) -> dict:
    site_id = horizon.site_id
    db.delete(horizon)
    db.commit()
    return show_sites(db, site_id)
