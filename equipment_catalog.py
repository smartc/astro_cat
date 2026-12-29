"""
Cameras and telescopes, which are kept in the database.

cameras.json and telescopes.json are read once, to fill the database. After that they are not used.
"""

from pathlib import Path
from typing import List, Optional, Tuple

from sqlalchemy import create_engine, inspect
from sqlalchemy.engine import make_url
from sqlalchemy.orm import sessionmaker

import equipment_manager
from models import Camera, SystemSettings, Telescope

IN_DATABASE = 'equipment.in_database'

Equipment = Tuple[List[equipment_manager.Camera], List[equipment_manager.Telescope]]


def lines(text: Optional[str]) -> List[str]:
    return [line.strip() for line in (text or '').splitlines() if line.strip()]


def _camera_values(c: equipment_manager.Camera) -> dict:
    return {'brand': c.brand, 'camera_type': c.type, 'x_pixels': c.x, 'y_pixels': c.y, 'pixel_size': c.pixel,
            'rgb': c.rgb, 'notes': c.comments, 'instrument_match': '\n'.join(c.instrument_match) or None}


def _telescope_values(t: equipment_manager.Telescope) -> dict:
    return {'make': t.make, 'telescope_type': t.type, 'subtype': t.subtype, 'focal_length': t.focal,
            'aperture': t.aperture, 'notes': t.comments}


def seed(session, cameras: List[equipment_manager.Camera], telescopes: List[equipment_manager.Telescope]) -> bool:
    """Take over what was in the JSON files, once. Returns whether it did."""
    if session.get(SystemSettings, IN_DATABASE):
        return False
    for table, items in ((Camera, [(c.camera, _camera_values(c)) for c in cameras]),
                         (Telescope, [(t.scope, _telescope_values(t)) for t in telescopes])):
        for name, values in items:
            row = session.query(table).filter_by(name=name).first()
            if not row:
                row = table(name=name, active=True)
                session.add(row)
            for key, value in values.items():
                if value is not None:
                    setattr(row, key, value)
    session.flush()
    found = bool(session.query(Camera.id).first() or session.query(Telescope.id).first())
    if found:  # otherwise the files are looked at again next time
        session.add(SystemSettings(key=IN_DATABASE, value='true'))
    session.commit()
    return found


def load(session) -> Equipment:
    """The cameras and telescopes, in the form that matching uses. The first that fits a frame wins, so the order matters."""
    cameras = [equipment_manager.Camera(
        camera=c.name, brand=c.brand or '', type=c.camera_type, x=c.x_pixels, y=c.y_pixels, pixel=c.pixel_size,
        rgb=c.rgb, comments=c.notes, instrument_match=lines(c.instrument_match),
    ) for c in session.query(Camera).filter_by(active=True).order_by(Camera.id)]
    telescopes = [equipment_manager.Telescope(
        scope=t.name, make=t.make, type=t.telescope_type, subtype=t.subtype, focal=t.focal_length,
        aperture=t.aperture, comments=t.notes,
    ) for t in session.query(Telescope).filter_by(active=True).order_by(Telescope.id)]
    return cameras, telescopes


def stored(connection_string: str) -> Optional[Equipment]:
    """The cameras and telescopes in the database, or None if it doesn't have them yet."""
    url = make_url(connection_string)
    if url.get_backend_name() == 'sqlite' and not (url.database and Path(url.database).exists()):
        return None  # connecting would make an empty file
    engine = create_engine(url)
    try:
        if not inspect(engine).has_table(SystemSettings.__tablename__):
            return None
        with sessionmaker(bind=engine)() as session:
            return load(session) if session.get(SystemSettings, IN_DATABASE) else None
    finally:
        engine.dispose()


def put(session, table, name: str, values: dict):
    """Add a camera or telescope. One that was deleted comes back. Returns None if there is one with the name."""
    row = session.query(table).filter_by(name=name).first()
    if row and row.active:
        return None
    if not row:
        row = table(name=name)
        session.add(row)
    row.active = True
    for key, value in values.items():
        setattr(row, key, value)
    session.flush()
    return row
