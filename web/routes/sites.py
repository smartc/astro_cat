"""
The locations of the planner.
"""

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

import planner
import sites
from models import ObservingSite
from web.dependencies import get_db_session

router = APIRouter(prefix="/api/planner/sites")


class SiteValues(BaseModel):
    name: str = Field(min_length=1, max_length=50)
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    is_default: bool = False


def show_sites(db: Session, chosen: Optional[int] = None) -> dict:
    """All locations, and the one that was just saved."""
    shown = []
    for s in sites.all_sites(db):
        place = planner.Site(s.latitude, s.longitude)
        shown.append({'id': s.id, 'name': s.name, **place._asdict(), 'is_default': bool(s.is_default),
                      'time_zone': planner.time_zone(place), 'night': planner.current_night(place)})
    return {'sites': shown, 'chosen': chosen}


def find_site(site_id: int, db: Session = Depends(get_db_session)) -> ObservingSite:
    site = db.get(ObservingSite, site_id)
    if not site:
        raise HTTPException(status_code=404, detail="This location doesn't exist any more")
    return site


def _save(site: ObservingSite, values: SiteValues, db: Session) -> dict:
    name = values.name.strip()
    others = [s for s in sites.all_sites(db) if s.id != site.id]
    if not name:
        raise HTTPException(status_code=400, detail="The location needs a name")
    if any(s.name.lower() == name.lower() for s in others):
        raise HTTPException(status_code=400, detail=f"There is already a location named {name}")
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
    db.delete(site)
    db.commit()
    return show_sites(db)
