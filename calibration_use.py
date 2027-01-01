"""Which bias, darks and flats of a processing set calibrate which of its light frames.

Flats go by gain and the FLATSET that flat_grouping puts the lights in, darks by camera,
exposure, gain and offset, and bias by camera, gain and offset. What isn't recorded fits any other.
"""

from collections import Counter, defaultdict
from typing import Callable, Dict, Hashable, List, Tuple

import filter_catalog
import flat_grouping

KINDS = {'BIAS': 'bias', 'DARK': 'darks', 'FLAT': 'flats'}


def frame_bytes(f) -> int:
    """Raw frames have 2 bytes for each pixel, and the header adds next to nothing."""
    return (f.width_pixels or 0) * (f.height_pixels or 0) * 2


def by_group(rows: List[Tuple], group_of: Callable[[object], Hashable], order: List[Hashable]) -> Tuple[Dict[Hashable, dict], dict]:
    """
    The calibration for each group of light frames.

    Args:
        rows: (ProcessingSessionFile, FitsFile) pairs of the whole set
        group_of: The group of a light frame, or None to leave it out
        order: The groups as they are listed

    Returns:
        For each group the 'files' of each kind, how many lights have none ('missing'), and
        'bytes'. A file that several groups use only counts for the first of them, so that the bytes
        of all groups add up to the size on disk. Then the number and bytes of files without lights.
    """
    lights = [(p, f) for p, f in rows if f.frame_type == 'LIGHT']
    flats = [(p, f) for p, f in rows if f.frame_type == 'FLAT']
    assignment, _ = flat_grouping.plan_groups(lights + flats)
    filters = filter_catalog.identity(f for _, f in lights + flats)

    sets = defaultdict(list)
    for p, f in rows:
        if f.frame_type == 'FLAT':
            sets['FLAT', assignment[p.id], f.camera, f.telescope, filters[f.id]].append(f)
        elif f.frame_type == 'DARK':
            sets['DARK', f.camera, f.exposure].append(f)
        elif f.frame_type == 'BIAS':
            sets['BIAS', f.camera].append(f)

    # Many lights need the same files, so each combination is only looked up once
    needs = Counter()
    for p, f in lights:
        group = group_of(f)
        if group is not None:
            settings = flat_grouping.settings_of(f)
            needs[group, 'FLAT', (settings[0], None), ('FLAT', assignment[p.id], f.camera, f.telescope, filters[f.id])] += 1
            needs[group, 'DARK', settings, ('DARK', f.camera, f.exposure)] += 1
            needs[group, 'BIAS', settings, ('BIAS', f.camera)] += 1

    result = {group: {'files': {k: set() for k in KINDS}, 'missing': Counter(), 'bytes': 0} for group in order}
    for (group, kind, settings, key), count in needs.items():
        found = result[group]
        files = [f for f in sets.get(key, ()) if not flat_grouping.settings_mismatch(settings, flat_grouping.settings_of(f))]
        if not files:
            found['missing'][kind] += count
        found['files'][kind].update(f.id for f in files)

    first = {}
    for group in order:
        for i in set().union(*result[group]['files'].values()):
            first.setdefault(i, group)
    unused = {'count': 0, 'bytes': 0}
    for _, f in rows:
        if f.frame_type not in KINDS:
            continue
        if f.id in first:
            result[first[f.id]]['bytes'] += frame_bytes(f)
        else:
            unused['count'] += 1
            unused['bytes'] += frame_bytes(f)
    return result, unused
