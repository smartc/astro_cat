"""
Projects of Target Scheduler, on the Projects page, and the computers that they're read from.
"""

import json
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy.orm import Session

import planner
import sites
import target_scheduler
from models import Camera, ObservingHorizon, PlannerWishList, SchedulerComputer, Telescope
from web.dependencies import get_db_service, get_db_session
from web.routes.sites import HorizonValues, save_horizon

router = APIRouter(prefix="/api/projects")


class ComputerValues(BaseModel):
    name: str = Field(min_length=1, max_length=50)
    # Only a name or an IP address, as AstroCat asks it for data
    address: str = Field(pattern=r'^\s*[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?\s*$')
    port: int = Field(target_scheduler.PORT, ge=1, le=65535)
    horizon_port: int = Field(target_scheduler.HORIZON_PORT, ge=1, le=65535)
    horizon_id: Optional[int] = None
    offset_low: float = Field(5, ge=0, le=45)
    offset_high: float = Field(10, ge=0, le=45)

    @model_validator(mode='after')
    def _in_order(self):
        if self.offset_low > self.offset_high:
            raise ValueError("The lowest normal offset is above the highest one")
        return self


class GearValues(BaseModel):
    """Empty for what the name of the profile says."""
    camera: Optional[str] = Field(None, max_length=50)
    telescope: Optional[str] = Field(None, max_length=50)


class PlanValues(BaseModel):
    target: str = Field(max_length=100)
    template: str = Field(max_length=200)
    filter: str = Field(max_length=200)
    exposure: float
    used: bool


class SettingValues(BaseModel):
    on: Optional[bool] = None
    minutes: Optional[int] = Field(None, ge=0, le=240)  # 0 stops the reading in the background


class ImportValues(BaseModel):
    name: str = Field(min_length=1, max_length=50)
    use: bool = True  # compare the computer with it from now on


def _computers(db: Session) -> list:
    profiles = target_scheduler.profiles(db)
    return [{'id': c.id, **{name: getattr(c, name) for name in ComputerValues.model_fields}, 'profiles': profiles[c.id],
             'port': c.port or target_scheduler.PORT, 'horizon_port': c.horizon_port or target_scheduler.HORIZON_PORT}
            for c in sorted(db.query(SchedulerComputer), key=lambda c: c.name.lower())]


def _settings(db_service) -> dict:
    return {'on': target_scheduler.is_on(db_service), 'minutes': target_scheduler.watch_minutes(db_service)}


def _show(db: Session, db_service) -> dict:
    if not target_scheduler.is_on(db_service):
        return {**_settings(db_service), 'computers': [], 'today': None}
    site = next((s for s in sites.all_sites(db) if s.is_default), None)
    place = site and planner.Site(site.latitude, site.longitude)
    return {'computers': target_scheduler.overview(db, place, planner.load_limits(db_service), {h.id: h for h in db.query(ObservingHorizon)}),
            **_settings(db_service),
            'today': (planner.current_night(place) if place else None)}


@router.get("")
def get_projects(db: Session = Depends(get_db_session), db_service=Depends(get_db_service)) -> dict:
    return _show(db, db_service)


@router.post("/refresh")
def refresh(db: Session = Depends(get_db_session), db_service=Depends(get_db_service)) -> dict:
    """Reads the computers again. A second request waits for the first one, and uses its answers."""
    if target_scheduler.is_on(db_service):
        target_scheduler.refresh(db)
    return _show(db, db_service)


@router.get("/status")
def get_status(db: Session = Depends(get_db_session), db_service=Depends(get_db_service)) -> dict:
    """Whether the page is used, for the menu, and when each computer was read, for a page that is open to know that there is something new."""
    rows = db.query(SchedulerComputer.id, SchedulerComputer.read_at, SchedulerComputer.error).order_by(SchedulerComputer.id)
    return {'on': target_scheduler.is_on(db_service),
            'computers': [{'id': r.id, 'read_at': r.read_at and r.read_at.isoformat() + 'Z', 'error': r.error} for r in rows]}


@router.put("/settings")
def change_settings(values: SettingValues, db_service=Depends(get_db_service)) -> dict:
    if values.on is not None:
        db_service.set_setting(target_scheduler.ON_SETTING, values.on)
    if values.minutes is not None:
        db_service.set_setting(target_scheduler.WATCH_SETTING, values.minutes)
    return _settings(db_service)


@router.get("/computers")
def get_computers(db: Session = Depends(get_db_session), db_service=Depends(get_db_service)) -> dict:
    return {'computers': _computers(db), **_settings(db_service),
            'cameras': [n for n, in db.query(Camera.name).order_by(Camera.name)],
            'telescopes': [n for n, in db.query(Telescope.name).order_by(Telescope.name)],
            'horizons': [{'id': h.id, 'name': h.name} for h in sorted(db.query(ObservingHorizon), key=lambda h: h.name.lower())]}


def _save(computer: SchedulerComputer, values: ComputerValues, db: Session) -> dict:
    name, address = values.name.strip(), values.address.strip().lower()
    others = [c for c in db.query(SchedulerComputer) if c.id != computer.id]
    if not name:
        raise HTTPException(status_code=400, detail="The computer needs a name")
    if any(c.name.lower() == name.lower() for c in others):
        raise HTTPException(status_code=400, detail=f"There is already a computer named {name}")
    if any(c.address == address and (c.port or target_scheduler.PORT) == values.port for c in others):
        raise HTTPException(status_code=400, detail="Another computer already has this address and port")
    if values.horizon_id is not None and not db.get(ObservingHorizon, values.horizon_id):
        raise HTTPException(status_code=400, detail="This horizon doesn't exist any more")
    if (computer.address, computer.port or target_scheduler.PORT) != (address, values.port):
        computer.reading = computer.read_at = computer.error = None
    computer.name, computer.address, computer.horizon_id = name, address, values.horizon_id
    computer.port, computer.horizon_port = values.port, values.horizon_port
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


@router.put("/computers/{computer_id}/gear/{profile}")
def choose_gear(profile: str, values: GearValues, computer: SchedulerComputer = Depends(_find), db: Session = Depends(get_db_session)) -> dict:
    """The camera and telescope of a profile, when its name doesn't say them or says others."""
    if not any(p['id'] == profile for p in target_scheduler.profiles(db)[computer.id]):
        raise HTTPException(status_code=404, detail="This profile isn't there any more")
    for name, table in ((values.camera, Camera), (values.telescope, Telescope)):
        if name and not db.query(table).filter(table.name == name).count():
            raise HTTPException(status_code=400, detail=f"{name} isn't in the equipment any more")
    chosen = target_scheduler.chosen_gear(computer)
    chosen.pop(profile, None)
    if values.camera or values.telescope:
        chosen[profile] = [values.camera or None, values.telescope or None]
    computer.gear = json.dumps(chosen)
    db.flush()
    # Its wish lists are for the same gear
    used = next(p['used'] for p in target_scheduler.profiles(db)[computer.id] if p['id'] == profile)
    db.query(PlannerWishList).filter(PlannerWishList.profile == profile).update(used)
    db.commit()
    return {'computers': _computers(db)}


@router.put("/computers/{computer_id}/plan")
def use_plan(values: PlanValues, computer: SchedulerComputer = Depends(_find), db: Session = Depends(get_db_session),
             db_service=Depends(get_db_service)) -> dict:
    """Whether an exposure plan counts here. Changes nothing in Target Scheduler."""
    if not target_scheduler.use_plan(computer, values.target, [values.template, values.filter, values.exposure], values.used):
        raise HTTPException(status_code=404, detail="This exposure plan isn't in Target Scheduler any more")
    db.commit()
    return _show(db, db_service)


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
