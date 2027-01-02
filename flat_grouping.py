"""Group a processing set's lights with the flats that calibrate them.

Lights and flats are staged as raw/FLATSET_<date>/{lights,flats}. PixInsight's
WBPP reads KEYWORD_value from the file path, so adding FLATSET as a "Pre"
grouping keyword matches each light to its flats without editing FITS headers.
Darks and bias stay in raw/calibration and carry no keyword.
"""

import logging
import os
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import filter_catalog

logger = logging.getLogger(__name__)

PREFIX = "FLATSET_"
UNMATCHED = f"{PREFIX}none"  # lights with no usable flats in the session

ANGLE_TOLERANCE = 5  # degrees; a rotator rarely returns to exactly the same angle
RECENT_DAYS = 30  # how old flats at the right angle can be and still beat closer ones at the wrong angle

# (date, imaging session, camera angle or None, gain or None)
SetKey = Tuple[str, str, Optional[float], Optional[int]]

# The part of the session notes' folder diagram that depends on the layout
UNGROUPED_TREE = """│   ├── lights/           # Light frames (symbolic links)
│   └── calibration/      # Calibration frames (symbolic links)
│       ├── darks/
│       ├── flats/
│       └── bias/"""
GROUPED_TREE = """│   ├── FLATSET_<date>/   # Lights with their flats (WBPP grouping keyword: FLATSET, Pre)
│   │   ├── lights/
│   │   └── flats/
│   └── calibration/      # Calibration frames (symbolic links)
│       ├── darks/
│       └── bias/"""


def is_grouped_path(staged_path: str) -> bool:
    """True if a staged file sits in a raw/FLATSET_*/<type>/ folder."""
    return Path(staged_path).parent.parent.name.startswith(PREFIX)


def uses_grouping(session_folder: Path, staged_paths: List[str]) -> bool:
    """Whether a session uses the grouped layout.

    Args:
        staged_paths: Staged paths of the session's lights and flats
    """
    if staged_paths:
        return any(is_grouped_path(p) for p in staged_paths)
    # Nothing staged yet: grouped, unless there are untracked files in the old folders
    raw = Path(session_folder) / "raw"
    return not any(folder.is_dir() and any(folder.iterdir())
                   for folder in (raw / "lights", raw / "calibration" / "flats"))


def _parse(date_str: Optional[str]) -> Optional[datetime]:
    try:
        return datetime.strptime(date_str, '%Y-%m-%d')
    except (TypeError, ValueError):
        return None


def angle_mismatch(a: Optional[float], b: Optional[float]) -> bool:
    """Whether two camera angles are known and differ, going round the circle."""
    return a is not None and b is not None and abs((a - b + 180) % 360 - 180) > ANGLE_TOLERANCE


def gain_of(f) -> Optional[int]:
    """The gain of a file, or None if it isn't recorded. Some programs write a negative one for that."""
    return None if f.gain is None or f.gain < 0 else f.gain


def gain_mismatch(a: Optional[int], b: Optional[int]) -> bool:
    """Whether two gains are known and differ. 0 is a gain like any other."""
    return None not in (a, b) and a != b


def settings_of(f) -> Tuple[Optional[int], Optional[int]]:
    """The gain and offset of a file, which darks and bias must share with the lights."""
    return gain_of(f), None if f.offset is None or f.offset < 0 else f.offset


def settings_mismatch(a: Tuple, b: Tuple) -> bool:
    """Whether two files' settings_of() differ, as far as both are recorded."""
    return any(gain_mismatch(x, y) for x, y in zip(a, b))


def split_sets(files) -> Dict[SetKey, List]:
    """
    Split files into sets: one imaging session's files from one date at one camera angle and gain.

    Files without an angle or gain join the others when those have just one.
    """
    nights = defaultdict(lambda: defaultdict(list))
    for f in files:
        nights[(f.obs_date or 'unknown', f.imaging_session_id or '')][gain_of(f)].append(f)
    for by_gain in nights.values():
        if None in by_gain and len(by_gain) == 2:
            without = by_gain.pop(None)
            next(iter(by_gain.values())).extend(without)

    sets = {}
    for (date, session_id, gain), night_files in (
            ((*night, gain), night_files) for night, by_gain in nights.items() for gain, night_files in by_gain.items()):
        by_angle, without = {}, []
        for f in sorted(night_files, key=lambda f: f.rotator_angle or 0):
            if f.rotator_angle is None:
                without.append(f)
                continue
            angle = next((a for a in by_angle if not angle_mismatch(a, f.rotator_angle)), f.rotator_angle)
            by_angle.setdefault(angle, []).append(f)
        if without:
            angle = next(iter(by_angle)) if len(by_angle) == 1 else None
            by_angle.setdefault(angle, []).extend(without)
        for angle, angle_files in by_angle.items():
            sets[(date, session_id, angle, gain)] = angle_files
    return sets


def set_id(key: SetKey) -> str:
    """
    A set key as text, for the web page and ProcessingSessionFile.flat_set.

    The gain follows the imaging session, as in 2027-01-10|20270110_ABC~0|23.6. There are always
    three parts, because versions before 1.15 need that. They then ignore the choice.
    """
    date, session_id, angle, gain = key
    return '|'.join((date, session_id if gain is None else f'{session_id}~{gain}', '' if angle is None else str(angle)))


def find_set(text: Optional[str], sets) -> Optional[SetKey]:
    """The set that a set_id() refers to, allowing for a slightly different angle."""
    if not text:
        return None
    date, session_id, angle = text.split('|')[:3]
    session_id, _, gain = session_id.partition('~')  # choices from before 1.15 have no gain
    angle = float(angle) if angle else None
    gain = int(gain) if gain else None
    same = [key for key in sets if key[:2] == (date, session_id)
            and (key[2] is None) == (angle is None) and not angle_mismatch(key[2], angle)
            and not gain_mismatch(key[3], gain)]
    return same[0] if same else None


def _same_setup(files, others) -> bool:
    """Whether two sets have the same binning, as far as that is recorded."""
    for field in ('binning_x', 'binning_y'):
        a, b = ({getattr(f, field) for f in group} - {None} for group in (files, others))
        if a and b and not a & b:
            return False
    return True


def rank_sets(light_key: SetKey, light_files, sets: Dict[SetKey, List], prefer=()) -> List[Tuple[SetKey, int]]:
    """
    The flat sets that could calibrate an imaging session's lights, best first,
    each with its age in days.

    Sets with another gain than the lights come last. Of the others, the imaging
    session's own sets come first, then the closest. Between sets of
    the same age, one with the same camera angle wins, then one in `prefer`. If
    the best one was still taken at another angle, the closest set at the right
    angle replaces it, if that is recent and has the same gain and binning. All
    sets must be for the lights' camera, telescope and filter. Find Calibration
    uses this too, so that the flats it suggests are the ones the lights are
    then grouped with.
    """
    night = _parse(light_key[0])
    ranked = []
    for key in sets:
        own = key[:2] == light_key[:2]
        if own:
            days = 0
        elif night and _parse(key[0]):
            days = abs((_parse(key[0]) - night).days)
        else:
            continue
        if None in (light_key[2], key[2]):
            angle_rank = 1
        else:
            angle_rank = 2 if angle_mismatch(light_key[2], key[2]) else 0
        ranked.append((gain_mismatch(light_key[3], key[3]), not own, days, angle_rank, key not in prefer, _sortable(key), key))
    ranked = [(r[-1], r[2]) for r in sorted(ranked)]

    angle = light_key[2]
    if ranked and angle_mismatch(angle, ranked[0][0][2]):
        for i, (key, days) in enumerate(ranked):
            if (key[2] is not None and not angle_mismatch(angle, key[2]) and days <= RECENT_DAYS
                    and not gain_mismatch(light_key[3], key[3]) and _same_setup(light_files, sets[key])):
                ranked.insert(0, ranked.pop(i))
                break
    return ranked


def _sortable(key: SetKey) -> Tuple:
    return key[0], key[1], *(-1 if part is None else part for part in key[2:])


def plan_groups(rows: List[Tuple]) -> Tuple[Dict[int, str], List[dict]]:
    """Choose a FLATSET folder for every light and flat.

    A light uses flats with its camera, telescope and filter: the set picked for
    it in Find Calibration, otherwise the best one by rank_sets().

    Args:
        rows: (ProcessingSessionFile, FitsFile) pairs for the lights and flats

    Returns:
        ({ProcessingSessionFile.id: folder name}, per-folder summaries)
    """
    filters = filter_catalog.identity(f for _, f in rows)
    combo_of = lambda f: (f.camera, f.telescope, filters[f.id])

    flats = [(p, f) for p, f in rows if p.subfolder == 'flats']
    lights = [(p, f) for p, f in rows if p.subfolder != 'flats']

    key_of = {f.id: key for key, files in split_sets(f for _, f in flats).items() for f in files}

    # Folders are named by date; a letter separates sets sharing one (e.g. two rigs).
    # Values stay alphanumeric so WBPP can't cut them short at a separator.
    folder_of = {}
    by_date = defaultdict(set)
    for key in key_of.values():
        by_date[key[0]].add(key)
    for date, sets in by_date.items():
        for i, key in enumerate(sorted(sets, key=_sortable)):
            folder_of[key] = PREFIX + date.replace('-', '') + ('' if i == 0 else f"x{i + 1}")

    sets_for = defaultdict(lambda: defaultdict(list))
    for _, f in flats:
        sets_for[combo_of(f)][key_of[f.id]].append(f)

    assignment = {}
    summary = defaultdict(lambda: {'flats': 0, 'nights': defaultdict(lambda: [0, 0])})
    for p, f in flats:
        assignment[p.id] = folder_of[key_of[f.id]]
        summary[assignment[p.id]]['flats'] += 1

    lights_by_combo = defaultdict(list)
    for _, f in lights:
        lights_by_combo[combo_of(f)].append(f)
    options_for = {}  # light id -> ranked sets
    for combo, combo_lights in lights_by_combo.items():
        for light_key, files in split_sets(combo_lights).items():
            options = rank_sets(light_key, files, sets_for.get(combo, {}))
            options_for.update((f.id, options) for f in files)

    for p, f in lights:
        options = options_for[f.id]
        picked = find_set(p.flat_set, [key for key, _ in options])
        key, days = next(((k, d) for k, d in options if picked in (None, k)), (None, None))
        assignment[p.id] = folder_of[key] if key else UNMATCHED
        night = summary[assignment[p.id]]['nights'][f.obs_date or 'unknown']
        night[0] += 1
        night[1] = days

    groups = [{
        'folder': name,
        'flats': info['flats'],
        'lights': sum(n for n, _ in info['nights'].values()),
        'nights': [{'date': d, 'lights': n, 'days_from_flats': days}
                   for d, (n, days) in sorted(info['nights'].items())],
    } for name, info in sorted(summary.items())]
    return assignment, groups


def untracked_files(session_folder: Path, staged_paths: List[str]) -> List[Path]:
    """Files in the light and flat folders that the session doesn't know about."""
    raw = Path(session_folder) / "raw"
    known = set(staged_paths)
    folders = [raw / "lights", raw / "calibration" / "flats"]
    for group in raw.glob(f"{PREFIX}*"):
        folders += [group / "lights", group / "flats"]
    return [p for folder in folders if folder.is_dir()
            for p in folder.iterdir() if str(p) not in known]


def move_files(session_folder: Path, rows: List[Tuple], assignment: Dict[int, str]) -> List[Tuple[Path, Path]]:
    """Move staged files into their folders and update the rows to match.

    Only the staged link (or copy) moves; the library file is untouched. If
    anything fails, completed moves are undone before the error is raised.

    Returns:
        The (old, new) moves made, for undo_moves() if the commit fails
    """
    raw = Path(session_folder) / "raw"
    moves = []
    try:
        for p, _ in rows:
            old = Path(p.staged_path)
            folder = raw / assignment[p.id] / ('flats' if p.subfolder == 'flats' else 'lights')
            if old.parent == folder:
                continue
            if not os.path.lexists(old):
                logger.warning(f"Staged file is missing, not grouping it: {old}")
                continue
            folder.mkdir(parents=True, exist_ok=True)
            new = folder / old.name
            counter = 1
            while os.path.lexists(new):
                new = folder / f"{old.stem}_{counter:03d}{old.suffix}"
                counter += 1
            os.rename(old, new)
            moves.append((old, new))
            p.staged_path = str(new)
            p.staged_filename = new.name
    except Exception:
        undo_moves(moves)
        raise
    return moves


def undo_moves(moves: List[Tuple[Path, Path]]) -> None:
    for old, new in reversed(moves):
        old.parent.mkdir(parents=True, exist_ok=True)
        os.rename(new, old)


def remove_empty_folders(session_folder: Path) -> None:
    """Remove light and flat folders left empty after grouping."""
    raw = Path(session_folder) / "raw"
    folders = [raw / "lights", raw / "calibration" / "flats"]
    for group in raw.glob(f"{PREFIX}*"):
        folders += [group / "lights", group / "flats", group]
    for folder in folders:
        if folder.is_dir() and not any(folder.iterdir()):
            folder.rmdir()
