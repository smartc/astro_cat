"""
Horizons: how high trees and buildings reach in each direction, from files as N.I.N.A. uses them.

Each line has an azimuth and an altitude in degrees. North is 0 and east is 90. Lines that
begin with # are comments. Two lines with the same azimuth are a vertical edge, such as a wall.
"""

import json
import re
from typing import List, Tuple

from models import ObservingHorizon

Points = Tuple[Tuple[float, float], ...]


def read(text: str) -> Points:
    """The points of a horizon file, by azimuth. Raises ValueError with what is wrong with it."""
    points = []
    for number, line in enumerate(text.lstrip('\ufeff').splitlines(), 1):
        line = line.split('#')[0].strip()
        if not line:
            continue
        try:
            azimuth, altitude = (float(value) for value in re.split(r'[\s,;]+', line))
        except ValueError:
            raise ValueError(f"Line {number} of the file isn't an azimuth and an altitude: {line[:40]}") from None
        if not 0 <= azimuth <= 360 or not -90 <= altitude <= 90:
            raise ValueError(f"Line {number} of the file has an azimuth outside 0 to 360 or an altitude outside -90 to 90: {line[:40]}")
        points.append((azimuth, altitude))
    if len(points) < 2:
        raise ValueError("The file needs at least two lines with an azimuth and an altitude")
    if points[0][0] > points[-1][0]:
        points.reverse()
    return tuple(sorted(points, key=lambda p: p[0]))  # keeps the order of a vertical edge


def around(points: Points) -> Points:
    """The same, continued past north on both sides if the file stops short of it."""
    first, last = points[0], points[-1]
    before = ((last[0] - 360, last[1]),) if first[0] > 0 else ()
    after = ((first[0] + 360, first[1]),) if last[0] < 360 else ()
    return before + points + after


def points_of(horizon: ObservingHorizon) -> Points:
    return tuple((azimuth, altitude) for azimuth, altitude in json.loads(horizon.points))


def of_site(db, site_id: int) -> List[ObservingHorizon]:
    horizons = db.query(ObservingHorizon).filter(ObservingHorizon.site_id == site_id)
    return sorted(horizons, key=lambda h: h.name.lower())
