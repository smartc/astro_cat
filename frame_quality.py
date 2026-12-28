"""
Compares light frames by their measured stars, and flags the ones that stand out.

A frame is compared with all frames of the same target, equipment, filter and
exposure in the catalog, not only those of its own night. Flags are only
shown. Nothing is left out or removed because of them.
"""

import threading
import time
from typing import Dict, List, NamedTuple, Optional

import numpy as np
from sqlalchemy import func

from models import Camera, FitsFile, FrameQuality

MIN_FRAMES = 8  # to say what is normal for a group
ARCSECONDS = 206.265  # per radian, for sizes in micrometers and millimeters
KEEP_SECONDS = 60  # all frames, while limits are being tried

_all_frames = {'until': 0, 'rows': [], 'best': {}}
_all_frames_lock = threading.Lock()


class Limits(NamedTuple):
    size: float = 50  # percent larger than the best quarter
    size_arcsec: float = 1  # and at least this much larger
    eccentricity: float = 0.7
    signal: float = 40  # percent of the best quarter


def load_limits(db_service) -> Limits:
    return Limits(**{name: float(db_service.get_setting(f'quality.{name}', default))
                     for name, default in Limits._field_defaults.items()})


def save_limits(db_service, limits: Limits) -> None:
    for name, value in limits._asdict().items():
        db_service.set_setting(f'quality.{name}', value)


def _measured(db, *conditions) -> List:
    """The light frames that match, with their figures if they are measured."""
    return db.query(
        FitsFile.id, FitsFile.file, FitsFile.object, FitsFile.filter, FitsFile.camera, FitsFile.telescope,
        FitsFile.exposure, FitsFile.imaging_session_id, FitsFile.obs_date, FitsFile.obs_timestamp,
        func.coalesce(FitsFile.binning_x, 1).label('binning'), FitsFile.focal_length, Camera.pixel_size,
        FrameQuality.version, FrameQuality.fwhm, FrameQuality.eccentricity, FrameQuality.snr_50, FrameQuality.error,
    ).outerjoin(FrameQuality, FrameQuality.fits_file_id == FitsFile.id).outerjoin(
        Camera, Camera.name == FitsFile.camera).filter(*conditions).order_by(FitsFile.obs_timestamp, FitsFile.id).all()


def _group(f) -> tuple:
    # Capture programs don't always write a filter's name in the same way
    return f.object, f.camera, f.telescope, (f.filter or '').lower(), f.exposure, f.binning


def _best_of(frames) -> Dict[tuple, tuple]:
    """{group: (star size in pixels, signal)} that the best quarter of its frames reach."""
    groups = {}
    for f in frames:
        if f.fwhm:
            groups.setdefault(_group(f), []).append((f.fwhm, f.snr_50 or np.nan))
    best = {}
    for key, figures in groups.items():
        if len(figures) >= MIN_FRAMES:
            size, signal = np.array(figures).T
            best[key] = float(np.percentile(size, 25)), (
                float(np.nanpercentile(signal, 75)) if np.isfinite(signal).sum() >= MIN_FRAMES else None)
    return best


def _compare(f, best: Dict[tuple, tuple], limits: Limits) -> dict:
    scale = ARCSECONDS * f.pixel_size * f.binning / f.focal_length if f.pixel_size and f.focal_length else None
    best_size, best_signal = best.get(_group(f), (None, None))
    signal = 100 * f.snr_50 / best_signal if f.snr_50 and best_signal else None
    size_limit = None
    if best_size:
        size_limit = best_size * (1 + limits.size / 100)
        if scale:
            size_limit = max(size_limit, best_size + limits.size_arcsec / scale)
    flags = []
    if f.fwhm and size_limit and f.fwhm > size_limit:
        flags.append('size')
    if f.fwhm and f.eccentricity is not None and f.eccentricity > limits.eccentricity:
        flags.append('eccentricity')
    if signal is not None and signal < limits.signal:
        flags.append('signal')
    return {'pixels': f.fwhm, 'size': f.fwhm * scale if f.fwhm and scale else None,
            'size_limit': size_limit * scale if size_limit and scale else None,
            'eccentricity': f.eccentricity if f.fwhm else None, 'signal': signal, 'flags': flags}


def _median(values) -> Optional[float]:
    values = [v for v in values if v is not None]
    return float(np.median(values)) if values else None


def _summary(frames: List[dict]) -> dict:
    return {
        'frames': len(frames),
        'measured': sum(f['state'] != 'waiting' for f in frames),
        'few_stars': sum(f['state'] == 'few stars' for f in frames),
        'unreadable': sum(f['state'] == 'unreadable' for f in frames),
        'flagged': sum(bool(f['flags']) for f in frames),
        **{name: _median([f[name] for f in frames]) for name in ('pixels', 'size', 'eccentricity', 'signal')},
    }


def by_target(db, usable, chosen, limits: Limits) -> Dict[str, dict]:
    """{target: its summary, a summary of each filter, and its frames in the order they were taken}

    usable: conditions for light frames that count
    chosen: condition for the frames to describe
    """
    rows = _measured(db, *usable, chosen)
    if not rows:
        return {}
    best = _best_of(_measured(db, *usable, FitsFile.object.in_({f.object for f in rows}),
                              FitsFile.camera.in_({f.camera for f in rows})))
    targets = {}
    for f in rows:
        state = ('waiting' if f.version is None else 'unreadable' if f.error else 'measured' if f.fwhm else 'few stars')
        targets.setdefault(f.object, []).append({
            'id': f.id, 'file': f.file, 'filter': f.filter or 'No filter', 'exposure': f.exposure,
            'session_id': f.imaging_session_id, 'date': f.obs_date,
            'taken': f.obs_timestamp.isoformat() + 'Z' if f.obs_timestamp else None,  # DATE-OBS is in UTC
            'state': state, **_compare(f, best, limits)})
    result = {}
    for target, frames in targets.items():
        filters = {}
        for f in frames:
            filters.setdefault(f['filter'], []).append(f)
        result[target] = {**_summary(frames), 'frames_list': frames,
                          'filters': [{'name': name, **_summary(some)} for name, some in filters.items()]}
    return result


def count_flagged(db, usable, limits: Limits) -> dict:
    """How many of all measured frames these limits flag."""
    # One request at a time, as several at once take far longer than one after the other
    with _all_frames_lock:
        if time.monotonic() > _all_frames['until']:
            rows = [f for f in _measured(db, *usable) if f.fwhm]
            _all_frames.update(rows=rows, best=_best_of(rows), until=time.monotonic() + KEEP_SECONDS)
        rows, best = _all_frames['rows'], _all_frames['best']
        flags = [_compare(f, best, limits)['flags'] for f in rows]
    return {'measured': len(rows), 'flagged': sum(map(bool, flags)),
            **{name: sum(name in f for f in flags) for name in ('size', 'eccentricity', 'signal')}}
