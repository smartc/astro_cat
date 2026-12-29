"""
Cameras and telescopes, which are kept in the database. See equipment_catalog.py.
"""

import sys
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

import equipment_catalog
from models import Camera, FitsFile, Telescope
from web.astrobin import read_id
from web.dependencies import get_db_session

router = APIRouter(prefix="/api/equipment")


class CameraModel(BaseModel):
    camera: str = Field(min_length=1, max_length=50)
    brand: str = Field("", max_length=50)
    type: str = Field("CMOS", max_length=20)
    x: int = Field(gt=0)
    y: int = Field(gt=0)
    pixel: Optional[float] = Field(None, gt=0)
    rgb: bool = False
    comments: str = Field("", max_length=2000)
    instrument_match: Optional[str] = Field(None, max_length=1000)  # None leaves it as it is
    astrobin: Optional[str] = Field(None, max_length=300)  # AstroBin's number or page address; None leaves it as it is

    def values(self) -> dict:
        values = {'brand': self.brand.strip(), 'camera_type': self.type, 'x_pixels': self.x, 'y_pixels': self.y,
                  'pixel_size': self.pixel, 'rgb': self.rgb, 'notes': self.comments.strip()}
        if self.instrument_match is not None:
            values['instrument_match'] = '\n'.join(equipment_catalog.lines(self.instrument_match)) or None
        if self.astrobin is not None:
            values['astrobin_id'] = read_id(self.astrobin, 'camera')
        return values


class TelescopeModel(BaseModel):
    scope: str = Field(min_length=1, max_length=50)
    make: str = Field("", max_length=50)
    type: str = Field("", max_length=20)
    focal: float = Field(gt=0)
    aperture: Optional[float] = Field(None, ge=0)
    subtype: str = Field("", max_length=50)
    comments: str = Field("", max_length=2000)
    astrobin: Optional[str] = Field(None, max_length=300)  # AstroBin's number or page address; None leaves it as it is

    def values(self) -> dict:
        values = {'make': self.make.strip(), 'telescope_type': self.type.strip(), 'subtype': self.subtype.strip(),
                  'focal_length': self.focal, 'aperture': self.aperture or None, 'notes': self.comments.strip()}
        if self.astrobin is not None:
            values['astrobin_id'] = read_id(self.astrobin, 'telescope')
        return values


def use_equipment(db: Session) -> None:
    """Let the next import use the changed equipment."""
    app_module = sys.modules['web.app']
    app_module.cameras, app_module.telescopes = equipment_catalog.load(db)


def _camera(c: Camera) -> dict:
    return {'camera': c.name, 'brand': c.brand or '', 'type': c.camera_type or '', 'x': c.x_pixels, 'y': c.y_pixels,
            'pixel': c.pixel_size, 'rgb': bool(c.rgb), 'comments': c.notes or '',
            'instrument_match': c.instrument_match or '', 'astrobin_id': c.astrobin_id}


def _telescope(t: Telescope) -> dict:
    return {'scope': t.name, 'make': t.make or '', 'type': t.telescope_type or '', 'subtype': t.subtype or '',
            'focal': t.focal_length, 'aperture': t.aperture, 'comments': t.notes or '', 'astrobin_id': t.astrobin_id}


def _active(db: Session, table) -> list:
    return db.query(table).filter_by(active=True).order_by(table.id).all()


def _files(db: Session, used) -> dict:
    """How many files in the catalog were taken with each."""
    return dict(db.query(used, func.count()).group_by(used).all())


def _get(db: Session, table, name: str):
    row = db.query(table).filter_by(name=name, active=True).first()
    if not row:
        raise HTTPException(status_code=404, detail=f"{name} was not found")
    return row


def _add(db: Session, table, name: str, values: dict):
    if not name.strip():
        raise HTTPException(status_code=422, detail="Enter a name")
    row = equipment_catalog.put(db, table, name.strip(), values)
    if not row:
        raise HTTPException(status_code=409, detail=f"There is already one with the name {name.strip()}")
    db.commit()
    use_equipment(db)
    return row


def _change(db: Session, table, name: str, values: dict):
    row = _get(db, table, name)
    for key, value in values.items():
        setattr(row, key, value)
    db.commit()
    use_equipment(db)
    return row


def _delete(db: Session, table, name: str, used) -> dict:
    row = _get(db, table, name)
    if db.query(FitsFile.id).filter(used == name).first():
        raise HTTPException(status_code=409, detail=f"{name} can't be deleted, because files in the catalog were taken with it")
    row.active = False
    db.commit()
    use_equipment(db)
    return {'deleted': name}


@router.get("/all")
def get_all_equipment(db: Session = Depends(get_db_session)) -> dict:
    return {'cameras': get_cameras(db), 'telescopes': get_telescopes(db)}


@router.get("/cameras")
def get_cameras(db: Session = Depends(get_db_session)) -> list:
    files = _files(db, FitsFile.camera)
    return [{**_camera(c), 'files': files.get(c.name, 0)} for c in _active(db, Camera)]


@router.post("/cameras")
def add_camera(camera: CameraModel, db: Session = Depends(get_db_session)) -> dict:
    return _camera(_add(db, Camera, camera.camera, camera.values()))


@router.put("/cameras")
def update_camera(camera: CameraModel, db: Session = Depends(get_db_session)) -> dict:
    return _camera(_change(db, Camera, camera.camera, camera.values()))


@router.delete("/cameras/{name}")
def delete_camera(name: str, db: Session = Depends(get_db_session)) -> dict:
    return _delete(db, Camera, name, FitsFile.camera)


@router.get("/telescopes")
def get_telescopes(db: Session = Depends(get_db_session)) -> list:
    files = _files(db, FitsFile.telescope)
    return [{**_telescope(t), 'files': files.get(t.name, 0)} for t in _active(db, Telescope)]


@router.post("/telescopes")
def add_telescope(telescope: TelescopeModel, db: Session = Depends(get_db_session)) -> dict:
    return _telescope(_add(db, Telescope, telescope.scope, telescope.values()))


@router.put("/telescopes")
def update_telescope(telescope: TelescopeModel, db: Session = Depends(get_db_session)) -> dict:
    return _telescope(_change(db, Telescope, telescope.scope, telescope.values()))


@router.delete("/telescopes/{name}")
def delete_telescope(name: str, db: Session = Depends(get_db_session)) -> dict:
    return _delete(db, Telescope, name, FitsFile.telescope)
