"""
Projects of Target Scheduler, on the Projects page, and the computers that they're read from.
"""

import json
import threading
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy.orm import Session

import planner
import sites
import target_scheduler
from models import ObservingHorizon, SchedulerComputer
from web.dependencies import get_db_service, get_db_session
from web.routes.sites import HorizonValues, save_horizon

router = APIRouter(prefix="/api/projects")

_reading = threading.Lock()


class ComputerValues(BaseModel):
    name: str = Field(min_length=1, max_length=50)
    # Only a name or an IP address, as AstroCat asks it for data
    address: str = Field(pattern=r'^\s*[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?\s*$')
    horizon_id: Optional[int] = None
    offset_low: float = Field(5, ge=0, le=45)
    offset_high: float = Field(10, ge=0, le=45)

    @model_validator(mode='after')
    def _in_order(self):
        if self.offset_low > self.offset_high:
            raise ValueError("The lowest normal offset is above the highest one")
        return self


class ImportValues(BaseModel):
    name: str = Field(min_length=1, max_length=50)
    use: bool = True  # compare the computer with it from now on


def _computers(db: Session) -> list:
    return [{'id': c.id, **{name: getattr(c, name) for name in ComputerValues.model_fields}}
            for c in sorted(db.query(SchedulerComputer), key=lambda c: c.name.lower())]


def _show(db: Session, db_service) -> dict:
    site = next((s for s in sites.all_sites(db) if s.is_default), None)
    place = site and planner.Site(site.latitude, site.longitude)
    return {'computers': target_scheduler.overview(db, place, planner.load_limits(db_service), {h.id: h for h in db.query(ObservingHorizon)}),
            'today': (planner.current_night(place) if place else None)}


@router.get("")
def get_projects(db: Session = Depends(get_db_session), db_service=Depends(get_db_service)) -> dict:
    return _show(db, db_service)


@router.post("/refresh")
def refresh(db: Session = Depends(get_db_session), db_service=Depends(get_db_service)) -> dict:
    """Reads the computers again. A second request waits for the first one, and uses its answers."""
    alone = _reading.acquire(blocking=False)
    if not alone:
        _reading.acquire()
    try:
        if alone:
            target_scheduler.refresh(db)
    finally:
        _reading.release()
    return _show(db, db_service)


@router.get("/computers")
def get_computers(db: Session = Depends(get_db_session)) -> dict:
    return {'computers': _computers(db),
            'horizons': [{'id': h.id, 'name': h.name} for h in sorted(db.query(ObservingHorizon), key=lambda h: h.name.lower())]}


def _save(computer: SchedulerComputer, values: ComputerValues, db: Session) -> dict:
    name, address = values.name.strip(), values.address.strip().lower()
    others = [c for c in db.query(SchedulerComputer) if c.id != computer.id]
    if not name:
        raise HTTPException(status_code=400, detail="The computer needs a name")
    if any(c.name.lower() == name.lower() for c in others):
        raise HTTPException(status_code=400, detail=f"There is already a computer named {name}")
    if any(c.address == address for c in others):
        raise HTTPException(status_code=400, detail="Another computer already has this address")
    if values.horizon_id is not None and not db.get(ObservingHorizon, values.horizon_id):
        raise HTTPException(status_code=400, detail="This horizon doesn't exist any more")
    if computer.address != address:
        computer.reading = computer.read_at = computer.error = None
    computer.name, computer.address, computer.horizon_id = name, address, values.horizon_id
    computer.offset_low, computer.offset_high = values.offset_low, values.offset_high
    db.add(computer)
    db.commit()
    return {'computers': _computers(db)}


def _find(computer_id: int, db: Session = Depends(get_db_session)) -> SchedulerComputer:
    computer = db.get(SchedulerComputer, computer_id)
    if not computer:
        raise HTTPException(status_code=404, detail="This computer isn't in the list any more")
    return computer


@router.post("/computers")
def add_computer(values: ComputerValues, db: Session = Depends(get_db_session)) -> dict:
    return _save(SchedulerComputer(), values, db)


@router.put("/computers/{computer_id}")
def change_computer(values: ComputerValues, computer: SchedulerComputer = Depends(_find), db: Session = Depends(get_db_session)) -> dict:
    return _save(computer, values, db)


@router.delete("/computers/{computer_id}")
def remove_computer(computer: SchedulerComputer = Depends(_find), db: Session = Depends(get_db_session)) -> dict:
    db.delete(computer)
    db.commit()
    return {'computers': _computers(db)}


@router.post("/computers/{computer_id}/horizon")
def import_horizon(values: ImportValues, computer: SchedulerComputer = Depends(_find), db: Session = Depends(get_db_session),
                   db_service=Depends(get_db_service)) -> dict:
    """Keeps N.I.N.A.'s horizon as a new one. The ones that are here stay as they are."""
    points = json.loads(computer.reading)['horizon'] if computer.reading else None
    if not points:
        raise HTTPException(status_code=400, detail=f"N.I.N.A.'s horizon on {computer.name} isn't known")
    like = db.get(ObservingHorizon, computer.horizon_id) if computer.horizon_id else None
    site_id = like.site_id if like else next((s.id for s in sites.all_sites(db) if s.is_default), None)
    if site_id is None:
        raise HTTPException(status_code=400, detail="Add a location on the Configuration page first")
    horizon = ObservingHorizon(site_id=site_id)
    save_horizon(horizon, HorizonValues(name=values.name, file=f'N.I.N.A. on {computer.name}', text='\n'.join(f'{a} {h}' for a, h in points),
                                        offset=like.offset or 0 if like else 0, with_lowest=bool(like and like.with_lowest)), db)
    if values.use:
        computer.horizon_id = horizon.id
        db.commit()
    return _show(db, db_service)
