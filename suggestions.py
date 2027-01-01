"""
Targets to try: what fits a camera and telescope, is up at that time of the year,
isn't too faint and hasn't been imaged yet.
"""

import re
from datetime import date
from typing import Dict, Iterable, List, NamedTuple, Optional, Set, Tuple

import erfa
import numpy as np

import planner
import sky_catalog
from sky_catalog import Solution

KINDS = {
    'galaxies': ('galaxy', 'galaxy pair', 'galaxy group'),
    'nebulae': ('nebula', 'cluster and nebula', 'supernova remnant', 'planetary nebula'),
    'clusters': ('star cluster', 'globular cluster', 'star group'),
    'dark': ('dark nebula',),
}
# How the names in each catalog begin. Objects can be in several
CATALOGS = {'Messier': 'M ', 'NGC': 'NGC ', 'IC': 'IC ', 'Sharpless': 'Sh2-', 'Barnard': 'B ', 'Lynds dark nebulae': 'LDN '}
SMALLEST, LARGEST = 0.15, 1  # how much of the frame an object may take up
SEEN = 0.1  # an object that took up less of an earlier frame was only in the background, unless it was in the middle
TOGETHER = 0.35  # of the frame's short side: closer objects are one suggestion
MOST = 60
BRIGHT, MIDDLE, FAINT = 1, 2, 3


class Frame(NamedTuple):
    """What a camera and telescope see, in arcminutes."""
    long: float
    short: float


def frame_of(x_pixels: int, y_pixels: int, pixel_size: float, focal_length: float) -> Frame:
    sides = [n * pixel_size / focal_length * 3.437747 for n in (x_pixels, y_pixels)]
    return Frame(max(sides), min(sides))


class Shot(NamedTuple):
    """A light frame that was taken before. Its solution can be a guess without the rotation."""
    name: str
    solution: Solution
    solved: bool


def suggest(site: planner.Site, limits: planner.Limits, frame: Frame, kinds: List[str], shots: List[Shot],
            start: date, first: int, nights: int, with_shot: bool = False, most_faint: int = FAINT,
            catalogs: Iterable[str] = ()) -> Tuple[List[Dict], Dict[str, int]]:
    """The best targets first, and how many there are in each catalog. Without `catalogs`, all are looked at. `first` and `nights` say which part of the year from `start` on counts."""
    rows, c = sky_catalog._catalog()
    major = np.nan_to_num(c['major'])
    minor = np.where(np.isnan(c['minor']), major, c['minor'])
    fill = np.maximum(major / frame.long, minor / frame.short)
    wanted = {kind for name in kinds for kind in KINDS[name]}
    index = np.array([i for i in np.flatnonzero((fill >= SMALLEST) & (fill <= LARGEST)) if rows[i]['kind'] in wanted], dtype=int)
    levels = np.array([_level(rows[i], major[i], minor[i], c['mag'][i]) or 0 for i in index], dtype=int)
    index, levels = index[levels <= most_faint], levels[levels <= most_faint]
    if not len(index):
        return [], dict.fromkeys(CATALOGS, 0)

    s = planner.sky(site, start)
    days = np.unique(np.linspace(first, min(first + nights, planner.NIGHTS) - 1, 6).astype(int))
    hours = _hours(s, site, limits, c['ra'][index], c['dec'][index], days).mean(axis=1)
    up = hours >= max(limits.hours, 0.25)
    index, levels, hours = index[up], levels[up], hours[up]
    ra, dec = c['ra'][index], c['dec'][index]
    shot, small = _imaged(ra, dec, major[index], shots)

    score = (0.3 * np.interp(fill[index], [SMALLEST, 0.4, 0.85, LARGEST], [0.1, 1, 1, 0.4])
             + 0.3 * np.array([0.3, 1, 0.65, 0.2])[levels]
             + 0.15 * np.minimum(hours / 6, 1)
             + 0.25 * np.array([_fame(rows[i]) for i in index]))
    listed = [_catalogs(rows[i]) for i in index]
    counts = {name: sum(name in listed[k] for k in range(len(index)) if with_shot or k not in shot) for name in CATALOGS}
    chosen = []
    for k in np.argsort(-score, kind='stable'):
        if (k in shot and not with_shot) or (catalogs and not listed[k] & set(catalogs)):
            continue
        name = rows[index[k]]['name']
        close = next((o for o in chosen if _apart(ra[k], dec[k], o['ra'], o['dec']) < TOGETHER * frame.short), None)
        if close:
            close['near'].append(name)
        elif len(chosen) < MOST:
            i, row = index[k], rows[index[k]]
            chosen.append({
                'name': name, 'common': row['common'], 'also': row['also'], 'kind': row['kind'],
                'ra': float(ra[k]), 'dec': float(dec[k]), 'size': float(major[i]), 'width': float(minor[i]),
                'angle': None if np.isnan(c['angle'][i]) else float(c['angle'][i]),
                'mag': None if np.isnan(c['mag'][i]) else float(c['mag'][i]), 'level': int(levels[k]) or None,
                'fill': round(float(fill[i]), 2), 'hours': round(float(hours[k]), 1),
                'near': [], 'shot': shot.get(k), 'background_of': small.get(k),
            })
    _add_seasons(chosen, s, site, limits)
    return chosen, counts


def _catalogs(row: Dict) -> Set[str]:
    names = [row['name'], *re.split(r'[,;/|] *', row['also'])]
    return {catalog for catalog, start in CATALOGS.items() if any(n.startswith(start) for n in names)}


def _level(row: Dict, major: float, minor: float, mag: float) -> Optional[int]:
    """How easy it is to see. Nebulae have it in the catalog, and for others it is from the magnitude and size."""
    if row['level']:
        return int(row['level'])
    if np.isnan(mag) or not major or row['kind'] in (*KINDS['dark'], 'nebula', 'cluster and nebula', 'supernova remnant'):
        return None  # magnitudes of nebulae can't be relied on
    if row['kind'] in KINDS['clusters']:
        return BRIGHT if mag <= 7 else MIDDLE if mag <= 9 else FAINT
    # Magnitude of one square arcsecond, on average
    surface = mag + 2.5 * np.log10(np.pi / 4 * major * (minor or major) * 3600)
    return BRIGHT if surface <= 22.5 else MIDDLE if surface <= 23.7 else FAINT


def _fame(row: Dict) -> float:
    if row['name'].startswith('M '):
        return 1
    if row['common']:
        return 0.8
    return 0.4 if re.match(r'(NGC|IC|B) ', row['name']) else 0.1


def _hours(s: planner.Sky, site: planner.Site, limits: planner.Limits, ra, dec, days) -> np.ndarray:
    """Hours in each of these nights that a target is high enough in the dark, whatever the moon does."""
    targets = erfa.s2c(np.radians(ra), np.radians(dec)) @ s.to_date.T
    steps = (days[:, None] * planner.STEPS + np.arange(planner.STEPS)).ravel()
    dark = s.sun_altitude[steps] < planner.TWILIGHTS[limits.twilight]
    night = np.repeat(np.arange(len(days)), planner.STEPS)[dark]
    turn = s.turn[steps][dark]
    high = targets @ planner._up(turn, site).T >= np.sin(np.radians(planner.lowest(targets, turn, site, limits)))
    counts = np.stack([high[:, night == n].sum(axis=1) for n in range(len(days))], axis=1)
    return counts * planner.STEP / 60


def _add_seasons(chosen: List[Dict], s: planner.Sky, site: planner.Site, limits: planner.Limits) -> None:
    if not chosen:
        return
    weekly = np.arange(0, planner.NIGHTS, 7)
    hours = _hours(s, site, limits, [o['ra'] for o in chosen], [o['dec'] for o in chosen], weekly)
    for o, each in zip(chosen, hours):
        o['season'] = planner.in_season(np.interp(np.arange(planner.NIGHTS), weekly, each), limits, s.start)


def _apart(ra, dec, ra0, dec0):
    """Arcminutes between two positions."""
    ra, dec, ra0, dec0 = (np.radians(v) for v in (ra, dec, ra0, dec0))
    half = np.sin((dec - dec0) / 2) ** 2 + np.cos(dec) * np.cos(dec0) * np.sin((ra - ra0) / 2) ** 2
    return np.degrees(2 * np.arcsin(np.sqrt(half))) * 60


def _imaged(ra, dec, size, shots: List[Shot]):
    """({index: target} that were imaged, {index: target} that were only small in a frame of something else)."""
    shot, small = {}, {}
    for name, f, solved in shots:
        width, height = f.width * f.scale / 60, f.height * f.scale / 60  # arcminutes
        apart = _apart(ra, dec, f.ra, f.dec)
        inside = apart < min(width, height) / 2
        if solved:
            x, y = sky_catalog._to_pixels(f) @ np.array(sky_catalog._project(ra, dec, f))
            inside |= (np.abs(x) < f.width / 2) & (np.abs(y) < f.height / 2)
        # A part of something large is also a picture of it
        inside |= apart < size * 0.35
        for k in np.flatnonzero(inside).tolist():
            subject = size[k] >= SEEN * max(width, height) or apart[k] < 0.15 * min(width, height)
            (shot if subject else small).setdefault(k, name)
    return shot, {k: name for k, name in small.items() if k not in shot}
