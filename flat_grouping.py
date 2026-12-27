"""Group a processing session's lights with the flats that calibrate them.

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

logger = logging.getLogger(__name__)

PREFIX = "FLATSET_"
UNMATCHED = f"{PREFIX}none"  # lights with no usable flats in the session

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


def set_key(f) -> Tuple[str, str]:
    """A flat set is one imaging session's flats from one date."""
    return f.obs_date or 'unknown', f.imaging_session_id or ''


def choose_set(light_key: Tuple[str, str], sets, prefer=()) -> Tuple[Optional[Tuple[str, str]], Optional[int]]:
    """
    The flat set that calibrates an imaging session's lights, and its age in days.

    That is the imaging session's own set if it has one, otherwise the closest.
    On a tie, a set in `prefer` wins. All sets must be for the lights' camera,
    telescope and filter. Find Calibration uses this too, so that the flats it
    suggests are the ones the lights are then grouped with.
    """
    if light_key in sets:
        return light_key, 0
    night = _parse(light_key[0])
    dated = [(abs((_parse(key[0]) - night).days), key not in prefer, key)
             for key in sets if night and _parse(key[0])]
    if not dated:
        return None, None
    days, _, key = min(dated)
    return key, days


def plan_groups(rows: List[Tuple]) -> Tuple[Dict[int, str], List[dict]]:
    """Choose a FLATSET folder for every light and flat.

    A light uses flats with its camera, telescope and filter, see choose_set().

    Args:
        rows: (ProcessingSessionFile, FitsFile) pairs for the lights and flats

    Returns:
        ({ProcessingSessionFile.id: folder name}, per-folder summaries)
    """
    combo_of = lambda f: (f.camera, f.telescope, f.filter)

    flats = [(p, f) for p, f in rows if p.subfolder == 'flats']
    lights = [(p, f) for p, f in rows if p.subfolder != 'flats']

    # Folders are named by date; a letter separates sets sharing one (e.g. two rigs).
    # Values stay alphanumeric so WBPP can't cut them short at a separator.
    folder_of = {}
    by_date = defaultdict(set)
    for _, f in flats:
        by_date[set_key(f)[0]].add(set_key(f))
    for date, sets in by_date.items():
        for i, key in enumerate(sorted(sets)):
            folder_of[key] = PREFIX + date.replace('-', '') + ('' if i == 0 else f"x{i + 1}")

    sets_for = defaultdict(set)
    for _, f in flats:
        sets_for[combo_of(f)].add(set_key(f))

    assignment = {}
    summary = defaultdict(lambda: {'flats': 0, 'nights': defaultdict(lambda: [0, 0])})
    for p, f in flats:
        assignment[p.id] = folder_of[set_key(f)]
        summary[assignment[p.id]]['flats'] += 1
    for p, f in lights:
        key, days = choose_set(set_key(f), sets_for.get(combo_of(f), ()))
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
