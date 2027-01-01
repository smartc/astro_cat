"""
Light frames that are framed like those of a processing set.

One frame of each target and imaging session is solved. If the telescope moved to another part of
the sky in between, as for a mosaic, the other frames are placed from there by the positions and
camera angles in their headers. That is less exact, but good enough to tell panels apart.
"""

import math
from typing import Dict, List, NamedTuple, Optional

import numpy as np

import sky_solver
from models import FitsFile, SkySolution
from sky_catalog import Solution, _from_plane, _project, pixel_matrix, to_pixels

MOVED = 0.1  # of the frame's width; more than dithering
TURNED = 3  # degrees


class Panel(NamedTuple):
    """Light frames of one target in one imaging session that point at the same place."""
    solution: Solution
    exact: bool  # whether one of these frames is the solved one
    files: list


def panels(db, conditions, wanted: Optional[set] = None) -> List[Panel]:
    """The panels of the light frames that match the conditions. wanted: only the frames with these IDs."""
    solved = {(f.imaging_session_id, f.object): (row, f) for row, f in db.query(SkySolution, FitsFile).join(
        FitsFile, FitsFile.id == SkySolution.fits_file_id).filter(SkySolution.solved == True)}  # noqa: E712
    groups: Dict[tuple, list] = {}
    for f in db.query(
        FitsFile.id, FitsFile.imaging_session_id, FitsFile.object, FitsFile.filter, FitsFile.exposure, FitsFile.obs_date,
        FitsFile.camera, FitsFile.telescope, FitsFile.ra, FitsFile.dec, FitsFile.rotator_angle,
    ).filter(*conditions).order_by(FitsFile.obs_timestamp, FitsFile.id):
        if wanted is None or f.id in wanted:
            groups.setdefault((f.imaging_session_id, f.object), []).append(f)
    return [panel for key, files in groups.items() if key in solved for panel in _split(files, *solved[key])]


def _split(files, row: SkySolution, frame: FitsFile) -> List[Panel]:
    solution = sky_solver.as_solution(row)
    start, field = _header(frame), solution.width * solution.scale / 3600
    found = [((0, 0), 0, [])]  # degrees east, north and turned from the solved frame, and the files
    for f in files:
        here = _header(f)
        place, turn = (0, 0), 0
        if start and here:
            place = tuple(float(v) for v in _project(*here, solution._replace(ra=start[0], dec=start[1])))
        if f.rotator_angle is not None and frame.rotator_angle is not None:
            # Half a circle is the other side of the meridian
            turn = half_turn(f.rotator_angle - frame.rotator_angle)
        if any(math.isnan(v) for v in place):
            continue  # on the other side of the sky, so the position in the header is wrong
        for other, angle, members in found:
            if math.dist(place, other) < field * MOVED and abs(half_turn(turn - angle)) < TURNED:
                members.append(f)
                break
        else:
            found.append((place, turn, [f]))
    result = []
    for i, (place, turn, members) in enumerate(found):
        if members:
            ra, dec = _from_plane(*place, solution.ra, solution.dec) if i else (solution.ra, solution.dec)
            result.append(Panel(solution._replace(ra=ra, dec=dec, orientation=solution.orientation + turn), not i, members))
    return result


def _header(f):
    try:
        return float(f.ra), float(f.dec)
    except (TypeError, ValueError):
        return None


def half_turn(angle: float) -> float:
    """The smallest turn that gives the same frame, from -90 to 90 degrees."""
    return (angle + 90) % 180 - 90


def turned(a: Solution, b: Solution) -> float:
    """Degrees from one frame's angle to the other's."""
    return half_turn(b.orientation - a.orientation)


def overlap(a: Solution, b: Solution) -> float:
    """How much of frame a is in frame b, from 0 to 1."""
    reach = sum(math.hypot(s.width, s.height) * s.scale / 7200 for s in (a, b))
    if abs(a.dec - b.dec) > reach or _apart(a, b) > reach:
        return 0.0
    corners = _corners(b, a)
    if np.isnan(corners).any():
        return 0.0
    points = [tuple(p) for p in corners]
    # Cut b's outline off at each side of a
    for axis, limit, keep in ((0, 0, 1), (0, a.width, -1), (1, 0, 1), (1, a.height, -1)):
        inside, points, before = [], points, points[-1] if points else None
        for p in points:
            d, e = (before[axis] - limit) * keep, (p[axis] - limit) * keep
            if d * e < 0:
                t = d / (d - e)
                inside.append((before[0] + t * (p[0] - before[0]), before[1] + t * (p[1] - before[1])))
            if e >= 0:
                inside.append(p)
            before = p
        points = inside
    area = sum(x * v - u * y for (x, y), (u, v) in zip(points, points[1:] + points[:1])) / 2
    return min(1.0, abs(area) / (a.width * a.height))


def _apart(a: Solution, b: Solution) -> float:
    """Degrees between the middles of two frames."""
    dec_a, dec_b, ra = math.radians(a.dec), math.radians(b.dec), math.radians(a.ra - b.ra)
    return math.degrees(2 * math.asin(math.sqrt(min(1, (
        math.sin((dec_a - dec_b) / 2) ** 2 + math.cos(dec_a) * math.cos(dec_b) * math.sin(ra / 2) ** 2)))))


def rig(panel: Panel) -> tuple:
    return panel.files[0].camera, panel.files[0].telescope


def framings(found: List[Panel]) -> List[Panel]:
    """Joins panels that are the same framing on several nights, most lights first."""
    result = []
    for p in sorted(found, key=lambda p: (-p.exact, -len(p.files))):
        for i, other in enumerate(result):
            if rig(p) == rig(other) and abs(turned(p.solution, other.solution)) < TURNED and overlap(other.solution, p.solution) > 0.85:
                result[i] = other._replace(files=other.files + p.files)
                break
        else:
            result.append(p)
    return sorted(result, key=lambda p: -len(p.files))


SAME_PANEL = 0.6  # overlap; panels of a mosaic share less, and later nights of one panel more
MOSAIC_TURNED = 5  # degrees between nights of one panel
LEAST_SHARED = 0.05  # of the smaller frame, to be neighbours in a mosaic


class MosaicPanel(NamedTuple):
    """Light frames of a panel beside those of a set, from any number of nights."""
    panel: Panel  # the night with the most lights, which gives the position
    nights: List[Panel]
    neighbours: List[tuple]  # (whether it's in the set, its index, overlap, degrees turned)


def shared(a: Solution, b: Solution) -> float:
    """The overlap of two frames, as a part of the smaller one."""
    return max(overlap(a, b), overlap(b, a))


def mosaic(own: List[Panel], others: List[Panel]) -> List[MosaicPanel]:
    """The panels that touch the framings of a set, or that touch another one of these panels.

    Panels at the same place as one of the set are left out, as they aren't beside it.
    """
    places: List[List[Panel]] = []
    # The solved nights first, as their position is exact
    for p in sorted(others, key=lambda p: (-p.exact, -len(p.files))):
        if any(shared(p.solution, o.solution) >= SAME_PANEL for o in own):
            continue
        near = [(overlap(place[0].solution, p.solution), i) for i, place in enumerate(places)
                if rig(place[0]) == rig(p) and abs(turned(place[0].solution, p.solution)) < MOSAIC_TURNED]
        best, i = max(near, default=(0, 0))
        if best >= SAME_PANEL:
            places[i].append(p)
        else:
            places.append([p])

    found, last, links = [], [], {}
    waiting = list(range(len(places)))

    def neighbours(place, frames) -> List[tuple]:
        parts = ((i, shared(f, place[0].solution), abs(turned(f, place[0].solution))) for i, f in frames)
        return [(i, part, angle) for i, part, angle in parts if LEAST_SHARED <= part < SAME_PANEL]

    for w in waiting:
        touching = neighbours(places[w], enumerate(o.solution for o in own))
        if touching:
            last.append(w)
            links[w] = [(True, *n) for n in touching]
    while last:
        found += last
        waiting = [w for w in waiting if w not in links]
        last = [w for w in waiting if neighbours(places[w], ((i, places[i][0].solution) for i in last))]
        links.update({w: [] for w in last})
    order = {w: i for i, w in enumerate(found)}
    for w in found:
        links[w] += [(False, order[i], part, angle) for i, part, angle in neighbours(
            places[w], ((i, places[i][0].solution) for i in found if i != w))]
    return [MosaicPanel(places[w][0], places[w], links[w]) for w in found]


def direction(a: Solution, b: Solution) -> str:
    """Where frame b is from frame a on the sky."""
    east, north = _project(b.ra, b.dec, a)
    names = ('North', 'Northeast', 'East', 'Southeast', 'South', 'Southwest', 'West', 'Northwest')
    return names[round(math.degrees(math.atan2(east, north)) / 45) % 8]


def frames_away(a: Solution, b: Solution) -> Optional[float]:
    """How far frame b is from frame a, in widths or heights of a, whichever is more."""
    x, y = (float(v) for v in to_pixels(b.ra, b.dec, a))
    away = max(abs(x / a.width - 0.5), abs(y / a.height - 0.5))
    return None if math.isnan(away) else round(away, 2)


def _corners(s: Solution, on: Solution) -> np.ndarray:
    """The corners of a frame in pixels of another one."""
    steps = [pixel_matrix(s) @ np.array([x * s.width / 2, y * s.height / 2]) for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    ra, dec = np.array([_from_plane(*step, s.ra, s.dec) for step in steps]).T
    return np.stack(to_pixels(ra, dec, on), axis=1)
