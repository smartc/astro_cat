"""
Which catalog objects are in a solved frame, and where.

The catalog is catalogs/deep_sky.csv. Positions on the frame are fractions of
its width and height, measured from the top left of the picture.
"""

import csv
import math
import re
from functools import lru_cache
from pathlib import Path
from typing import Dict, List, NamedTuple, Optional, Tuple

import numpy as np

CATALOG = Path(__file__).parent / 'catalogs' / 'deep_sky.csv'


class Solution(NamedTuple):
    """A frame's place in the sky, as an astrometry.net server reports it."""
    ra: float  # middle of the frame, degrees
    dec: float
    scale: float  # arcseconds per pixel
    orientation: float  # degrees
    parity: float  # 1 or -1; one of them is a mirror image of the other
    width: int
    height: int


@lru_cache(maxsize=1)
def _catalog():
    with open(CATALOG, encoding='utf-8', newline='') as f:
        rows = list(csv.DictReader(f))
    number = lambda key: np.array([float(r[key]) if r[key] else np.nan for r in rows])
    return rows, {key: number(key) for key in ('ra', 'dec', 'major', 'minor', 'angle', 'mag')}


def _to_pixels(s: Solution) -> np.ndarray:
    """Matrix from degrees east and north to pixels right and down."""
    return np.linalg.inv(pixel_matrix(s))


def pixel_matrix(s: Solution) -> np.ndarray:
    """Matrix from pixels right and down to degrees east and north."""
    a, scale = math.radians(-s.orientation), s.scale / 3600
    return scale * np.array([[s.parity * math.cos(a), -math.sin(a)],
                             [s.parity * math.sin(a), math.cos(a)]])


def _project(ra, dec, s: Solution):
    """Degrees east and north of the frame's middle, on a flat plane. NaN behind it."""
    ra, dec, ra0, dec0 = (np.radians(v) for v in (ra, dec, s.ra, s.dec))
    cosine = np.sin(dec0) * np.sin(dec) + np.cos(dec0) * np.cos(dec) * np.cos(ra - ra0)
    cosine = np.where(cosine > 0.1, cosine, np.nan)
    east = np.cos(dec) * np.sin(ra - ra0) / cosine
    north = (np.cos(dec0) * np.sin(dec) - np.sin(dec0) * np.cos(dec) * np.cos(ra - ra0)) / cosine
    return np.degrees(east), np.degrees(north)


def to_pixels(ra, dec, s: Solution):
    """Pixels right and down from the corner of the frame. NaN behind it."""
    x, y = _to_pixels(s) @ np.array(_project(ra, dec, s))
    return x + s.width / 2, y + s.height / 2


def _from_plane(east, north, ra0, dec0):
    """The opposite of _project: a position in degrees."""
    x, y, dec0 = math.radians(east), math.radians(north), math.radians(dec0)
    across = math.cos(dec0) - y * math.sin(dec0)
    ra = float(ra0) + math.degrees(math.atan2(x, across))
    dec = math.atan2(math.sin(dec0) + y * math.cos(dec0), math.hypot(x, across))
    return ra % 360, math.degrees(dec)


def solution_from_matrix(ra0, dec0, matrix, reference, width: int, height: int) -> Solution:
    """A solution from a matrix of degrees east and north per pixel right and down, around a reference pixel."""
    place = lambda x, y: _from_plane(*(matrix @ (np.array([x, y]) - reference)), ra0, dec0)
    middle = Solution(*place(width / 2, height / 2), 1, 0, 1, width, height)
    # The directions turn a little away from the reference, so they are measured in the middle
    steps = [_project(*place(width / 2 + x, height / 2 + y), middle) for x, y in ((1, 0), (0, 1))]
    (a, c), (b, d) = steps
    turned = a * d - b * c
    return middle._replace(scale=math.sqrt(abs(turned)) * 3600, parity=math.copysign(1, turned),
                           orientation=math.degrees(math.atan2(b, d)))


def _importance(row: Dict, major: float, mag: float):
    """Sort key: Messier objects, then named and large ones, with faint galaxies and stars last."""
    name, kind = row['name'], row['kind']
    if name.startswith('M '):
        group = 0
    elif kind == 'star':
        group = 3 if mag < 4.5 else 5
    elif row['common']:
        group = 1
    elif kind == 'galaxy' and (major < 1.5 or not mag < 14):
        group = 6
    elif kind == 'dark nebula':
        group = 4
    else:
        group = 2
    return group, -major, mag


def _outline(x, y, a, b, angle, matrix):
    """Points around an object, in pixels. The angle runs from north to east."""
    t, pa = np.linspace(0, 2 * np.pi, 72, endpoint=False), math.radians(angle)
    along, across = a * np.cos(t), b * np.sin(t)
    east = along * math.sin(pa) + across * math.cos(pa)
    north = along * math.cos(pa) - across * math.sin(pa)
    dx, dy = matrix @ np.array([east, north])
    return x + dx, y + dy


@lru_cache(maxsize=1024)
def objects_in(s: Solution) -> List[Dict]:
    """Objects at least partly inside the frame, most important first."""
    rows, c = _catalog()
    matrix = _to_pixels(s)
    east, north = _project(c['ra'], c['dec'], s)
    x, y = matrix @ np.array([east, north]) + np.array([[s.width / 2], [s.height / 2]])
    size = np.nan_to_num(c['major']) * 60 / s.scale / 2
    near = np.flatnonzero((x > -size) & (x < s.width + size) & (y > -size) & (y < s.height + size))

    found = []
    for i in near:
        row = rows[i]
        major, mag = float(np.nan_to_num(c['major'][i])), float(np.nan_to_num(c['mag'][i], nan=99))
        inside = 0 <= x[i] <= s.width and 0 <= y[i] <= s.height
        # The two ends of the long axis place the ellipse on the frame
        minor, turn = float(np.nan_to_num(c['minor'][i])), float(np.nan_to_num(c['angle'][i]))
        a, b = major / 120, minor / 120
        if np.isnan(c['angle'][i]):  # unknown, so a circle of the same area is the closest
            a = b = math.sqrt(a * b)
        if not inside:
            px, py = _outline(x[i], y[i], a, b, turn, matrix)
            on_frame = ((px >= 0) & (px <= s.width) & (py >= 0) & (py <= s.height)).any()
            if not on_frame and not _covers(x[i], y[i], a, b, turn, matrix, s):
                continue
        dx, dy = matrix @ np.array([math.sin(math.radians(turn)), math.cos(math.radians(turn))])
        found.append((_importance(row, major, mag), {
            'name': row['name'], 'also': row['also'], 'common': row['common'], 'kind': row['kind'],
            'size': [major, round(minor, 1)] if major else None,
            'mag': None if mag == 99 else mag,
            'x': round(float(x[i]) / s.width, 5), 'y': round(float(y[i]) / s.height, 5),
            # Half the length and width in pixels, and the long axis's angle on the picture
            'rx': round(a * 3600 / s.scale, 1), 'ry': round(b * 3600 / s.scale, 1),
            'turn': round(math.degrees(math.atan2(dy, dx)), 1),
            'partly': not inside,
        }))
    return [o for _, o in sorted(found, key=lambda f: f[0])]


def _covers(x, y, a, b, turn, matrix, s: Solution) -> bool:
    """Whether the object is so large that the whole frame is inside it."""
    if not a or not b:
        return False
    east, north = np.linalg.inv(matrix) @ np.array([s.width / 2 - x, s.height / 2 - y])
    pa = math.radians(turn)
    along, across = east * math.sin(pa) + north * math.cos(pa), east * math.cos(pa) - north * math.sin(pa)
    return (along / a) ** 2 + (across / b) ** 2 <= 1


def find(text: str):
    """(ra, dec) of the catalog object that a name starts with, such as "M42 - 20240302", or None."""
    match = re.match(r'\s*(M|NGC|IC|SH\s?2|B|LDN|W)[\s-]*(\d+)\b', text or '', re.IGNORECASE)
    if not match:
        return None
    kind = re.sub(r'\s', '', match[1].upper())
    name = f'Sh2-{int(match[2])}' if kind == 'SH2' else f'{kind} {int(match[2])}'
    for row in _catalog()[0]:
        if row['name'] == name or name in row['also'].split(', '):
            return float(row['ra']), float(row['dec'])
    return None


def _plain(name: str) -> str:
    return re.sub(r'[\W_]', '', name).lower()


def parse_position(text: str) -> Optional[Tuple[float, float]]:
    """(ra, dec) in degrees from "05h 35m 17s -05d 23m 28s", "5:35:17 -5:23:28" or two numbers in degrees."""
    text = text.replace('\u2212', '-')
    if re.search(r'[^\d\s.,:+\-hmsd°º\'"′″]', text.lower()):
        return None
    numbers = re.findall(r'[+-]?\d+(?:\.\d+)?', text)
    values = [abs(float(n)) for n in numbers]
    if len(numbers) == 6:
        parts = [values[0] + values[1] / 60 + values[2] / 3600, values[3] + values[4] / 60 + values[5] / 3600]
        ra, dec = parts[0] * 15, math.copysign(parts[1], -1 if numbers[3].startswith('-') else 1)
    elif len(numbers) == 2:
        ra, dec = float(numbers[0]), float(numbers[1])
    else:
        return None
    return (ra, dec) if 0 <= ra < 360 and -90 <= dec <= 90 else None


def search(text: str, most: int = 12) -> List[Dict]:
    """Objects whose name starts with the text or whose common name has it, best match first."""
    position = parse_position(text)
    if position:
        return [{'name': 'Position', 'common': '', 'also': '', 'kind': '', 'size': None, 'mag': None,
                 'ra': round(position[0], 5), 'dec': round(position[1], 5)}]
    wanted = _plain(text)
    if not wanted:
        return []
    rows, c = _catalog()
    found = []
    for i, row in enumerate(rows):
        names = [_plain(n) for n in (row['name'], *row['also'].split(','), *row['common'].split(',')) if n.strip()]
        if wanted in names:
            match = 0
        elif any(n.startswith(wanted) for n in names):
            match = 1
        elif len(wanted) > 2 and wanted in _plain(row['common']):
            match = 2
        else:
            continue
        major, mag = float(np.nan_to_num(c['major'][i])), float(np.nan_to_num(c['mag'][i], nan=99))
        found.append(((match, _importance(row, major, mag)), {
            'name': row['name'], 'common': row['common'], 'also': row['also'], 'kind': row['kind'],
            'size': major or None, 'mag': None if mag == 99 else mag, 'ra': float(row['ra']), 'dec': float(row['dec'])}))
    return [o for _, o in sorted(found, key=lambda f: f[0])[:most]]


def directions(s: Solution) -> Dict[str, List[float]]:
    """Which way north and east point on the picture, as steps right and down."""
    result = {}
    for name, vector in (('north', (0, 1)), ('east', (1, 0))):
        step = _to_pixels(s) @ np.array(vector)
        result[name] = [round(float(v), 4) for v in step / np.linalg.norm(step)]
    return result


def map_of(frames: List[Solution], width: int = 1000):
    """A map that shows all of the frames, with north up and east to the left.

    Returns it as if it were a frame itself, and the corners of each frame on it in pixels.
    """
    corners = []
    for s in frames:
        steps = [(x * s.width / 2, y * s.height / 2) for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        corners.append([_from_plane(*(pixel_matrix(s) @ np.array(step)), s.ra, s.dec) for step in steps])
    middle = Solution(frames[0].ra, frames[0].dec, 1, 180, 1, 0, 0)
    for _ in range(2):  # the second time around the real middle
        east, north = _project(*np.array(corners).reshape(-1, 2).T, middle)
        ra, dec = _from_plane((east.min() + east.max()) / 2, (north.min() + north.max()) / 2, middle.ra, middle.dec)
        middle = middle._replace(ra=ra, dec=dec)
    east, north = _project(*np.array(corners).reshape(-1, 2).T, middle)
    margin = max(np.ptp(east), np.ptp(north)) * 0.06
    across, up = np.abs(east).max() + margin, np.abs(north).max() + margin
    scale = 2 * across * 3600 / width
    chart = middle._replace(scale=scale, width=width, height=round(2 * up * 3600 / scale))
    x, y = _to_pixels(chart) @ np.array([east, north]) + np.array([[chart.width / 2], [chart.height / 2]])
    return chart, np.round(np.stack([x, y], axis=1), 1).reshape(-1, 4, 2).tolist()
