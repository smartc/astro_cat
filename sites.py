"""
The places that the user images from. The first one is made from the headers of the latest light frames.
"""

from typing import List, Optional

from sqlalchemy import func

import planner
from models import FitsFile, ObservingSite

NAME = 'My observatory'  # if the headers have none


def from_frames(db) -> Optional[ObservingSite]:
    """Where most of the latest light frames were taken, with the newest name that it has in the headers."""
    place = planner.find_site(db)
    if not place:
        return None
    near = func.round(FitsFile.latitude, 1) == round(place.latitude, 1), func.round(FitsFile.longitude, 1) == round(place.longitude, 1)
    name = db.query(FitsFile.site_name).filter(
        FitsFile.frame_type == 'LIGHT', func.trim(FitsFile.site_name) != '', *near).order_by(FitsFile.obs_timestamp.desc()).first()
    return ObservingSite(name=name[0].strip()[:50] if name else NAME, latitude=place.latitude, longitude=place.longitude, is_default=True)


def all_sites(db) -> List[ObservingSite]:
    """The default comes first."""
    order = ObservingSite.is_default.desc(), func.lower(ObservingSite.name)
    sites = db.query(ObservingSite).order_by(*order).all()
    if not sites:
        first = from_frames(db)
        if first:
            sites = [first]
            db.add(first)
            db.commit()
    return sites


def default_site(db) -> Optional[planner.Site]:
    site = db.query(ObservingSite).filter(ObservingSite.is_default.is_(True)).first()
    return planner.Site(site.latitude, site.longitude) if site else planner.find_site(db)
