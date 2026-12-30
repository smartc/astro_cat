"""
What each camera, telescope or filter was used for, from the files in the catalog.
"""

from collections import defaultdict

from sqlalchemy import func
from sqlalchemy.orm import Session

from models import FitsFile

TOP_TARGETS = 3


def stats(db: Session, used) -> dict:
    """
    The figures for each value of `used`, such as FitsFile.camera. Hours, sessions, targets and dates are those of the
    light frames.
    """
    found = defaultdict(empty)
    for key, frame_type, files, seconds, sessions, first, last in db.query(
            used, FitsFile.frame_type, func.count(), func.sum(FitsFile.exposure),
            func.count(FitsFile.imaging_session_id.distinct()), func.min(FitsFile.obs_date), func.max(FitsFile.obs_date),
    ).filter(used.isnot(None)).group_by(used, FitsFile.frame_type):
        s = found[key]
        s['files'] += files
        if frame_type == 'LIGHT':
            s.update(lights=files, hours=_hours(seconds), sessions=sessions, first=first, last=last)
        elif frame_type in ('FLAT', 'DARK', 'BIAS'):
            s[frame_type.lower()] = files

    targets = defaultdict(list)
    for key, target, seconds in db.query(used, FitsFile.object, func.sum(FitsFile.exposure)).filter(
            used.isnot(None), FitsFile.frame_type == 'LIGHT', FitsFile.object.isnot(None)
    ).group_by(used, FitsFile.object):
        targets[key].append((seconds or 0, target))
    for key, items in targets.items():
        items.sort(key=lambda i: (-i[0], i[1]))
        found[key].update(targets=len(items), top=[{'name': n, 'hours': _hours(s)} for s, n in items[:TOP_TARGETS]])
    return found


def empty() -> dict:
    return {'files': 0, 'lights': 0, 'hours': 0, 'sessions': 0, 'targets': 0, 'top': [], 'first': None, 'last': None,
            'flat': 0, 'dark': 0, 'bias': 0}


def _hours(seconds) -> float:
    return round((seconds or 0) / 3600, 1)
