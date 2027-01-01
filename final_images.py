"""
The final images of a processing set: what was done to them, for the notes and
for AstroBin, and the acquisition details that AstroBin can import.
"""

import csv
import hashlib
import io
import json
import logging
import re
import threading
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from sqlalchemy.orm import Session

import filter_catalog
import flat_grouping
import processing_history
import thumbnails
import wbpp
from models import Camera, Filter, FinalImage, FitsFile, FrameQuality, ProcessingSession, ProcessingSessionFile

logger = logging.getLogger(__name__)

VERSION = 4  # raise it to read all histories again

_reading = threading.Lock()

START, END = '<!-- AstroCat writes from here -->', '<!-- to here. Your own text can go above or below -->'
PLACEHOLDER = '_No processing steps completed yet_'

ARCSECONDS = 206.265  # per radian, for sizes in micrometers and millimeters


# ----------------------------------------------------------------------------
# Processing history
# ----------------------------------------------------------------------------

def on_disk(ps: ProcessingSession) -> List[Dict]:
    """The final images, newest first. The same name in drafts and published is one image."""
    images = {}
    for image in thumbnails.final_images(ps.folder_path):
        images.setdefault(image['path'].stem, image)
    return [{'name': name, **image} for name, image in images.items()]


def refresh(db: Session, ps: ProcessingSession, processing_dir: Path) -> bool:
    """Read the histories of new and changed final images. Returns whether any entry changed."""
    with _reading:
        return _refresh(db, ps, processing_dir)


def _refresh(db: Session, ps: ProcessingSession, processing_dir: Path) -> bool:
    images = on_disk(ps)
    if not images:
        return False
    projects = processing_history.projects_in(Path(ps.folder_path))
    known = {i.name: i for i in db.query(FinalImage).filter(FinalImage.processing_session_id == ps.id)}
    left_by_wbpp = wbpp.files(Path(ps.folder_path))
    others = None
    changed = False
    read = []
    for image in images:
        record = known.get(image['name'])
        if record is None:
            record = FinalImage(processing_session_id=ps.id, name=image['name'])
            db.add(record)
        file = _xisf(ps, image)
        signature = _signature([*projects, *([file] if file else []), *left_by_wbpp], record.view)
        if record.signature == signature:
            continue
        history = processing_history.of_image(image['name'], file, projects, record.view or '')
        if file and not (history and history.project):
            if others is None:
                others = [p for folder in sorted(processing_dir.glob('*/intermediate')) if folder.parent != Path(ps.folder_path)
                          for p in processing_history.projects_in(folder.parent)]
            history = processing_history.of_image(image['name'], file, projects, record.view or '', others)
        before = record.finished_at
        changed |= _keep(record, history, signature)
        if record.finished_at != before:
            record.likely = record.left_out = None
        read.append((record, image, history))
    # All of them are read by now, so they can be compared
    everyone = [*known.values(), *(r for r, _, _ in read if r.name not in known)]
    for record, _, history in read:
        combined = [s.time for s in history.steps if s.process == 'HDRComposition' and s.time] if history else []
        record.combinations = json.dumps(combined) if combined else record.combinations
    for record, image, _ in read:
        _find_stacked(record, image, everyone, left_by_wbpp)
    db.commit()
    return changed


def _find_stacked(record: FinalImage, image: Dict, everyone: List[FinalImage], left_by_wbpp: List[Path]):
    """Look elsewhere for the frames that were stacked. What was found before stays if the files are gone."""
    combined = set(json.loads(record.combinations or '[]'))
    likely = []
    for other in everyone:
        if other is not record and json.loads(other.frames or '[]') and (
                combined & set(json.loads(other.combinations or '[]'))
                or record.finished_at and other.finished_at == record.finished_at):
            likely.append(['image', json.loads(other.frames)])
            break

    until = record.finished_at or datetime.fromtimestamp(image['modified'], timezone.utc).isoformat()
    masters, made = wbpp.stacked(left_by_wbpp, until)
    if masters:
        likely.append(['masters', masters])
    run = wbpp.last_run(left_by_wbpp, until, made)
    if run:
        likely.append(['log', sorted(run.frames - set(run.left_out))])
        record.left_out = json.dumps(run.left_out)
    if likely:
        found = {source: frames for source, frames in json.loads(record.likely or '[]')}
        found.update(likely)
        record.likely = json.dumps([[source, found[source]] for source in ('image', 'masters', 'log') if source in found])


def _keep(record: FinalImage, history, signature: str) -> bool:
    """Save a history. A project that lost some of the steps doesn't replace what was known."""
    record.signature = signature
    if history is None or not history.steps:
        return False
    finished = max((s.time or '' for s in history.steps), default='')
    if record.steps and finished == (record.finished_at or '') and len(history.steps) < record.step_count:
        return False
    values = {
        'project': history.project or None, 'finished_at': finished or None,
        'input': processing_history.input_text(history.masters)[:500] or None,
        'steps': json.dumps(processing_history.technical(history)), 'step_count': len(history.steps),
        'incomplete': bool(history.unknown), 'description': processing_history.astrobin(history) or None,
        'masters': json.dumps(history.masters), 'frames': json.dumps(history.frames),
    }
    if all(getattr(record, name) == value for name, value in values.items()):
        return False
    for name, value in values.items():
        setattr(record, name, value)
    return True


def _xisf(ps: ProcessingSession, image: Dict) -> Optional[Path]:
    file = image['path'].with_suffix('.xisf')
    if file.is_file():
        return file
    # Perhaps only the draft was saved as XISF
    return next((p for p in sorted((Path(ps.folder_path) / 'final').glob('*/*.xisf')) if p.stem == image['name']), None)


def _signature(paths: List[Path], view: Optional[str]) -> str:
    parts = [str(VERSION), view or '']
    for path in paths:
        stat = (path / 'project.xosm' if path.suffix == '.pxiproject' else path).stat()
        parts.append(f'{path.name} {stat.st_mtime_ns} {stat.st_size}')
    return hashlib.sha256('\n'.join(parts).encode()).hexdigest()


def notes(db: Session, set_id: str) -> str:
    """The histories of a set's final images for its notes, oldest first."""
    entries = []
    for i in db.query(FinalImage).filter(FinalImage.processing_session_id == set_id, FinalImage.steps.isnot(None)).order_by(
            FinalImage.finished_at, FinalImage.name):
        time = ''
        if i.finished_at:
            time = f", {datetime.fromisoformat(i.finished_at.replace('Z', '+00:00')).astimezone():%Y-%m-%d %H:%M}"
        source = f' (from {i.project})' if i.project else ''
        lines = [f'### {i.name}{time}{source}', *([f'Input: {i.input}'] if i.input else [])]
        entries.append('\n'.join(lines + [f'- {line}' for line in json.loads(i.steps)]))
    return '\n\n'.join(entries)


def with_notes(content: str, text: str) -> str:
    """The notes file with the histories in its Processing History section."""
    block = f'{START}\n{text}\n{END}'
    start, end = content.find(START), content.find(END)
    if 0 <= start < end:
        return content[:start] + block + content[end + len(END):]
    heading = re.search(r'^## Processing History[ \t]*\n', content, re.MULTILINE)
    if not heading:
        return f'{content.rstrip()}\n\n## Processing History\n{block}\n'
    rest = content[heading.end():]
    if rest.startswith(PLACEHOLDER):
        rest = rest[len(PLACEHOLDER):]
    return f'{content[:heading.end()]}{block}\n{rest}' if rest.strip() else f'{content[:heading.end()]}{block}\n'


# ----------------------------------------------------------------------------
# Acquisition details
# ----------------------------------------------------------------------------

def _frames(db: Session, set_id: str) -> List:
    """(file, link to the set) for each file of a set."""
    return db.query(FitsFile, ProcessingSessionFile).join(
        ProcessingSessionFile, ProcessingSessionFile.fits_file_id == FitsFile.id).filter(
        ProcessingSessionFile.processing_session_id == set_id).order_by(ProcessingSessionFile.id).all()


def _group(f: FitsFile) -> str:
    return f"{f.object or ''}|{f.filter_id or filter_catalog.key(f.filter)}|{f.exposure or 0:g}"


def _stacked(rows, names: List[str]) -> set:
    """IDs of the files that these names in PixInsight stand for."""
    by_stem = {}
    for f, p in rows:
        by_stem[Path(f.file).stem] = f.id
    # The name in the set's folder is unique, and the original one may not be
    for f, p in rows:
        by_stem[Path(p.staged_path or f.file).stem] = f.id
    found = set()
    for name in names:
        # PixInsight adds letters for each stage, such as _c_d_r
        while name and name not in by_stem:
            name = name.rpartition('_')[0]
        if name:
            found.add(by_stem[name])
    return found


def exposure_groups(db: Session, set_id: str, record: FinalImage, rows=None) -> List[Dict]:
    """The set's light frames by target, filter and exposure, and which were used for an image."""
    return _exposure_groups(db, record, rows or _frames(db, set_id))[0]


def _exposure_groups(db: Session, record: FinalImage, rows) -> Tuple[List[Dict], set]:
    """The groups, and the IDs of the frames that were used, where that is known."""
    rows = [(f, p) for f, p in rows if f.frame_type == 'LIGHT']
    stacked = _stacked(rows, json.loads(record.frames or '[]'))
    names = filter_catalog.labels(db, {f.filter_id for f, _ in rows})
    filters = {f.id: f for f in db.query(Filter)}
    groups = {}
    for f, _ in rows:
        g = groups.setdefault(_group(f), {
            'id': _group(f), 'object': f.object or 'Unknown target', 'filter': names.get(f.filter_id, f.filter) or 'No filter',
            'exposure': f.exposure or 0, 'frames': 0, 'used': 0,
            'astrobin_id': filters[f.filter_id].astrobin_id if f.filter_id else None,
            'no_filter': filter_catalog.key(filters[f.filter_id].name if f.filter_id else f.filter) in filter_catalog.NO_FILTER})
        g['frames'] += 1
        g['used'] += f.id in stacked
    groups = sorted(groups.values(), key=lambda g: (g['object'], g['filter'], g['exposure']))

    chosen, reason = _suggested(db, groups, record)
    if record.exposures is not None:
        chosen, reason = set(json.loads(record.exposures)), 'chosen'
    for g in groups:
        g['chosen'] = g['id'] in chosen
        g['reason'] = reason
        g['source'] = 'history' if g['used'] else None

    # Which exposures an image was made from is one question, and which of their frames were stacked another
    for source, names in json.loads(record.likely or '[]'):
        found = _stacked(rows, names)
        for g in groups:
            if g['chosen'] and not g['used']:
                used = {f.id for f, _ in rows if _group(f) == g['id']} & found
                if used:
                    g['used'], g['source'] = len(used), source
                    stacked |= used

    reasons = json.loads(record.left_out or '{}')
    for g in groups:
        g['left_out'] = dict(Counter(
            reasons[name] for f, p in rows if _group(f) == g['id'] and g['chosen'] and g['used'] and f.id not in stacked
            for name in [Path(p.staged_path or f.file).stem] if name in reasons))
    return groups, stacked


def _suggested(db: Session, groups: List[Dict], record: FinalImage):
    """The groups that an image was probably made from, and how that is known."""
    if any(g['used'] for g in groups):
        return {g['id'] for g in groups if g['used']}, 'frames'

    # A target that is named in the file name
    plain = lambda text: re.sub(r'[\W_]', '', text).lower()
    named = [g for g in groups if re.search(re.escape(plain(g['object'])) + r'(?!\d)', plain(record.name))]
    possible = named or groups
    # Short names, such as L, could be part of any word
    possible = [g for g in possible if len(plain(g['filter'])) > 3 and plain(g['filter']) in plain(record.name)] or possible

    found = set()
    for master in json.loads(record.masters or '[]'):
        exposure, name = processing_history.parse_master(master)
        known = filter_catalog.find(db, name)
        for g in possible:
            if exposure in (None, g['exposure']) and (
                    known is None or g['id'].split('|')[1] in (str(known.id), filter_catalog.key(name))):
                found.add(g['id'])
    if found:
        return found, 'masters'

    # Such as M81_60x300s, with the number of frames first
    times = {float(t) for t in re.findall(r'\d+x(\d+)(?=s|\D|$)', record.name)}
    found = {g['id'] for g in possible if g['exposure'] in times}
    if found:
        return found, 'name'
    return {g['id'] for g in possible}, 'all'


def _rounded(values, digits: int, lowest: float, highest: float):
    """The mean, if there are usable values."""
    usable = [float(v) for v in values if v is not None and lowest < float(v) < highest]
    if not usable:
        return ''
    mean = round(sum(usable) / len(usable), digits)
    return int(mean) if digits == 0 else f'{mean:g}'


def acquisition_csv(db: Session, set_id: str, record: FinalImage) -> str:
    """A file for AstroBin's import: https://welcome.astrobin.com/importing-acquisitions-from-csv/"""
    rows = _frames(db, set_id)
    groups, stacked = _exposure_groups(db, record, rows)
    groups = {g['id']: g for g in groups}
    lights = [(f, p) for f, p in rows if f.frame_type == 'LIGHT' and groups[_group(f)]['chosen']]
    # Only the frames that were stacked, where that is known
    lights = [(f, p) for f, p in lights if f.id in stacked or not groups[_group(f)]['used']]

    sizes = dict(db.query(FrameQuality.fits_file_id, FrameQuality.fwhm).filter(
        FrameQuality.fits_file_id.in_(db.query(ProcessingSessionFile.fits_file_id).filter(
            ProcessingSessionFile.processing_session_id == set_id))))
    pixels = dict(db.query(Camera.name, Camera.pixel_size))

    def arcseconds(f):
        size, pixel = sizes.get(f.id), pixels.get(f.camera)
        return ARCSECONDS * size * pixel * (f.binning_x or 1) / f.focal_length if size and pixel and f.focal_length else None

    flat_rows = [(p, f) for f, p in rows if p.subfolder in ('lights', 'flats')]
    folders, _ = flat_grouping.plan_groups(flat_rows) if flat_rows else ({}, None)
    flats = defaultdict(int)
    for p, f in flat_rows:
        if p.subfolder == 'flats':
            flats[folders[p.id], f.filter_id or filter_catalog.key(f.filter), f.camera] += 1
    calibration = lambda kind, same: sum(f.frame_type == kind and same(f) for f, _ in rows)

    nights = defaultdict(list)
    for f, p in lights:
        flat_count = flats[folders.get(p.id), f.filter_id or filter_catalog.key(f.filter), f.camera]
        nights[f.obs_date or '', _group(f), f.camera, f.binning_x or 1, f.gain, f.iso_speed, flat_count].append(f)

    table = []
    for (date, group, camera, binning, gain, iso, flat_count), frames in sorted(nights.items(), key=lambda n: tuple(map(str, n[0]))):
        exposure = groups[group]['exposure']
        table.append({
            'date': date, 'filter': groups[group]['astrobin_id'] or '', 'number': len(frames), 'duration': f'{exposure:.4f}'.rstrip('0').rstrip('.'),
            'iso': int(iso) if iso else '', 'binning': binning if 1 <= binning <= 4 else '',
            'gain': f'{gain:g}' if gain is not None and gain >= 0 and not iso else '',
            'sensorCooling': _rounded([f.sensor_temp for f in frames], 0, -100, 60),
            'darks': calibration('DARK', lambda d: d.camera == camera and d.exposure == exposure),
            'flats': flat_count, 'bias': calibration('BIAS', lambda b: b.camera == camera),
            'bortle': record.bortle or '',
            'meanSqm': _rounded([f.sky_quality_mpsas for f in frames], 2, 10, 24),
            'meanFwhm': _rounded(map(arcseconds, frames), 2, 0, 60),
            'temperature': _rounded([f.ambient_temp for f in frames], 2, -88, 58),
        })
    # A column that is empty everywhere is left out
    columns = [c for c in (table[0] if table else ['number', 'duration']) if not table or any(row[c] != '' for row in table)]
    out = io.StringIO()
    writer = csv.DictWriter(out, columns, extrasaction='ignore', lineterminator='\n')
    writer.writeheader()
    writer.writerows(table)
    return out.getvalue()
