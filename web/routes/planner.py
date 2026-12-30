"""
Target planner: when a target can be imaged from the user's site.
"""

from datetime import date
from typing import List, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

import planner
import sky_catalog
from web.dependencies import get_db_service, get_db_session

router = APIRouter(prefix="/api/planner")


class LimitValues(BaseModel):
    """See planner.Limits."""
    altitude: float = Field(ge=0, le=85)
    twilight: Literal['civil', 'nautical', 'astronomical']
    hours: float = Field(ge=0, le=16)
    moon_distance: float = Field(ge=0, le=180)
    moon_width: float = Field(ge=1, le=15)

    def limits(self) -> planner.Limits:
        return planner.Limits(**self.model_dump(include=set(planner.Limits._fields)))


class Question(LimitValues):
    """A target, the first night of the year to look at, and the limits to try."""
    ra: float = Field(ge=0, lt=360)
    dec: float = Field(ge=-90, le=90)
    start: date


def _site(db: Session = Depends(get_db_session)) -> planner.Site:
    site = planner.find_site(db)
    if not site:
        raise HTTPException(status_code=404, detail="None of your light frames has the site's latitude and longitude in its header")
    return site


@router.get("")
def get_planner(db: Session = Depends(get_db_session), db_service=Depends(get_db_service)) -> dict:
    """The site, the saved limits and the night to start with."""
    site = planner.find_site(db)
    return {'site': site and {**site._asdict(), 'time_zone': planner.time_zone(site)},
            'night': site and planner.current_night(site),
            'limits': planner.load_limits(db_service)._asdict()}


@router.put("/limits")
def set_limits(values: LimitValues, db_service=Depends(get_db_service)) -> dict:
    planner.save_limits(db_service, values.limits())
    return values.model_dump()


@router.get("/objects")
def find_objects(q: str = Query(max_length=100)) -> List[dict]:
    """Catalog objects for a name or part of one, or the position that was typed."""
    return sky_catalog.search(q)


@router.get("/season")
def get_season(question: Question = Query(), site: planner.Site = Depends(_site)) -> dict:
    return planner.season(site, question.ra, question.dec, question.start, question.limits())


@router.get("/night/{when}")
def get_night(when: date, question: Question = Query(), site: planner.Site = Depends(_site)) -> dict:
    return planner.night(site, question.ra, question.dec, when, question.start, question.limits())
