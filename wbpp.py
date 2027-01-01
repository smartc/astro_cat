"""
What WBPP, PixInsight's batch script, left in a processing set's folder: which
light frames are in its masters, and why its log says that others were left out.
Only reads.
"""

import logging
import re
import xml.etree.ElementTree as ET
import zlib
from pathlib import Path
from typing import Dict, List, NamedTuple, Optional, Set, Tuple

import processing_history

logger = logging.getLogger(__name__)

# WBPP saves the same master several times, and adds these to the name
VERSIONS = re.compile(r'(?:_autocrop|_drizzle_\d+x|_fastIntegration)+$')

SUMMARY = re.compile(r'(\d+) operation\(s\) completed, (\d+) failed, (\d+) canceled')
TIME = re.compile(r'^\[(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)\]')  # in UTC
LIGHT = re.compile(r'[/\\]lights[/\\](?:[^/\\:*?"<>|]+[/\\])*([^/\\:*?"<>|]+)\.(?:fits?|fts|xisf)\b', re.IGNORECASE)


class Run(NamedTuple):
    start: str
    end: str
    frames: Set[str]  # names of the light frames that it was given
    left_out: Dict[str, str]  # name: reason


def files(folder: Path) -> List[Path]:
    """The light masters and logs in a processing set's folder."""
    work = folder / 'intermediate'
    return sorted({*work.glob('masterLight*.xisf'), *work.glob('*/masterLight*.xisf'), *work.glob('logs/*.log')})


def stacked(found: List[Path], until: str) -> Tuple[List[str], str]:
    """The frames in the latest masters from before a time, as PixInsight names them, and when the last was made."""
    latest = {}
    for path in found:
        if path.suffix != '.xisf':
            continue
        try:
            steps = processing_history.read_image(path)
        except (OSError, ValueError, ET.ParseError, ImportError, zlib.error) as e:
            logger.warning('Could not read %s: %s', path, e)
            continue
        history = processing_history.History([processing_history.Part('', steps)], [])
        made = max((s.time or '' for s in steps), default='')
        name = VERSIONS.sub('', path.stem)
        if history.frames and made <= until and made > latest.get(name, ('',))[0]:
            latest[name] = made, history.frames
    frames = [frame for _, names in latest.values() for frame in names]
    return list(dict.fromkeys(frames)), max((made for made, _ in latest.values()), default='')


def read_log(path: Path) -> Optional[Run]:
    """What a log says about the frames, or None if the run wasn't completed."""
    start = end = ''
    complete = listing = False
    frames, left_out = set(), {}
    with open(path, encoding='utf-8', errors='replace') as log:
        for line in log:
            if not start and (time := TIME.match(line)):
                start = 'T'.join(time.groups())
            if summary := SUMMARY.search(line):
                complete = summary[2] == summary[3] == '0'
                time = TIME.match(line)
                end = 'T'.join(time.groups()) if time else ''
            elif 'excluded from the execution:' in line:
                listing = True
            elif listing and '*****' in line:
                listing = False
            light = LIGHT.search(line)
            if light:
                frames.add(light[1])
                if listing and ' -- ' in line:
                    # Such as "Registration: registration failed", with details in brackets
                    reason = line.split(' -- ', 1)[1].partition(': ')[2] or line.split(' -- ', 1)[1]
                    left_out[light[1]] = reason.split(' (')[0].strip()
    return Run(start, end, frames, left_out) if complete and end else None


def last_run(found: List[Path], until: str, made: str = '') -> Optional[Run]:
    """The last completed run from before a time. If it is known when the masters were made, only the run that made them."""
    for path in sorted((p for p in found if p.suffix == '.log'), key=lambda p: p.name, reverse=True):
        try:
            run = read_log(path)
        except OSError as e:
            logger.warning('Could not read %s: %s', path, e)
            continue
        if run and run.end <= until and (not made or run.start <= made <= run.end + '~'):
            return run
    return None
