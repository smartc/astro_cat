"""
Finds out exactly where light frames point, with an astrometry.net server.

Optional. One frame of each target in each imaging session is sent to the
server as a small copy without its header, and the answer is kept in
sky_solutions. A background thread does this one frame at a time. The
original files are only ever read.

The server can be nova.astrometry.net or anything else with the same API.
"""

import io
import json
import logging
import os
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Dict, List, Optional

import numpy as np
import requests
from astropy.io import fits
from sqlalchemy import func

import xisf
from models import Camera, FinalSolution, FitsFile, ProcessingSession, ProcessingSessionFile, SkySolution
from sky_catalog import find
from thumbnails import chosen_final, final_images, make_thumbnail, picture_size, read_picture
from sky_catalog import Solution
from thumbnails import best_light

logger = logging.getLogger(__name__)

# Apart from config.json, because the web page shows all of that and this may hold a key
SETTINGS_FILE = Path('solver.json')

SMALL_WIDTH = 1100  # the copy is at least this wide, if the original is
MAX_TRIES = 3  # different frames to try before giving up on a target in a session
SOLVE_TIMEOUT = 15 * 60
# Final images are sent with this width or height at most. Smaller is faster, but large mosaics need the second
FINAL_SIZES = (1000, 2000)
PAUSE = 2  # seconds between frames
RETRY_AFTER = 10 * 60  # when the server can't be reached
CHECK_EVERY = 5 * 60  # for new frames
PICTURE_PAUSE = 1  # between large pictures


class ServerProblem(Exception):
    """The server can't be used now. It says nothing about the frame."""


# ----------------------------------------------------------------------------
# Settings
# ----------------------------------------------------------------------------

def load_settings() -> Dict:
    settings = {'enabled': False, 'url': '', 'api_key': ''}
    try:
        settings.update(json.loads(SETTINGS_FILE.read_text(encoding='utf-8')))
    except FileNotFoundError:
        pass
    except ValueError as e:
        logger.error(f"{SETTINGS_FILE} can't be read: {e}")
    return settings


def save_settings(settings: Dict) -> None:
    part = SETTINGS_FILE.with_suffix('.part')
    part.unlink(missing_ok=True)
    with os.fdopen(os.open(part, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'w', encoding='utf-8') as f:
        json.dump(settings, f, indent=2)
    part.replace(SETTINGS_FILE)


# ----------------------------------------------------------------------------
# The server
# ----------------------------------------------------------------------------

class AstrometryServer:
    """The parts of the astrometry.net API that are needed to solve a frame."""

    def __init__(self, url: str, api_key: str):
        # Some programs want the address with /api, so accept both
        self.api = url.rstrip('/').removesuffix('/api') + '/api'
        self.api_key = api_key
        self.session = None

    def _call(self, path: str, data: Optional[Dict] = None, file: Optional[bytes] = None) -> Dict:
        try:
            if data is None:
                response = requests.get(f'{self.api}/{path}', timeout=30)
            else:
                response = requests.post(
                    f'{self.api}/{path}', timeout=120, data={'request-json': json.dumps(data)},
                    files={'file': ('frame.fits', file, 'application/octet-stream')} if file else None)
            response.raise_for_status()
            answer = response.json()
        except (requests.RequestException, ValueError) as e:
            raise ServerProblem(f"The astrometry server didn't answer properly ({type(e).__name__})") from e
        if not isinstance(answer, dict):
            raise ServerProblem("The astrometry server gave an unexpected answer")
        return answer

    def login(self) -> None:
        # A server that needs no key may still refuse an empty one
        answer = self._call('login', {'apikey': self.api_key or 'none'})
        if answer.get('status') != 'success' or not answer.get('session'):
            raise ServerProblem('The astrometry server refused the API key')
        self.session = answer['session']

    def solve(self, image: bytes, hints: Dict) -> Optional[Dict]:
        """The server's calibration for an image, or None if it can't be solved."""
        self.login()
        answer = self._call('upload', {
            'session': self.session, 'publicly_visible': 'n', 'allow_modifications': 'n',
            'allow_commercial_use': 'n', **hints,
        }, image)
        if answer.get('status') != 'success':
            raise ServerProblem('The astrometry server refused the upload')

        job, give_up = None, time.monotonic() + SOLVE_TIMEOUT
        while time.monotonic() < give_up:
            time.sleep(2)
            if job is None:
                jobs = [j for j in self._call(f"submissions/{answer['subid']}").get('jobs') or [] if j]
                job = jobs[0] if jobs else None
                continue
            status = self._call(f'jobs/{job}').get('status')
            if status == 'failure':
                return None
            if status == 'success':
                return self._call(f'jobs/{job}/calibration')
        raise ServerProblem('The astrometry server took too long')


# ----------------------------------------------------------------------------
# One frame
# ----------------------------------------------------------------------------

def without_hot_pixels(data):
    """Pixels that are far brighter than all their neighbors, lowered to the brightest of those.

    Some cameras have thousands, and a solver takes them for stars.
    """
    data = data.astype('f4')
    around = np.pad(data, 1, mode='edge')
    height, width = data.shape
    brightest = np.full(data.shape, -np.inf, 'f4')
    for y in range(3):
        for x in range(3):
            if (y, x) != (1, 1):
                np.maximum(brightest, around[y:y + height, x:x + width], out=brightest)
    sample = data[::8, ::8]
    noise = 1.48 * np.median(np.abs(sample - np.median(sample)))
    return np.where(data - brightest > 5 * noise, brightest, data)


def small_copy(path: Path, ra=None, dec=None, pixel_size=None, focal_length=None, any_scale=False):
    """A reduced copy to send, with hints about its position and scale.

    The hints are also in its header, because some servers only read them there.
    With any_scale the focal length may be wrong by up to twice.

    The pixel size in micrometers and focal length in millimeters are for files whose header lacks them.

    Returns:
        (FITS file as bytes, hints, how many times smaller it is, original width, original height)
    """
    with fits.open(path, memmap=False) as hdus:
        hdu = next(h for h in hdus if h.data is not None)
        data, header = hdu.data, hdu.header
    if data.ndim != 2:
        raise ValueError('Not a single image')
    height, width = data.shape
    # An even number, so that the four pixels of a color camera's pattern are averaged
    factor = max(2, width // SMALL_WIDTH // 2 * 2)
    h, w = height // factor, width // factor
    data = without_hot_pixels(data)
    small = data[:h * factor, :w * factor].reshape(h, factor, w, factor).mean((1, 3), dtype='f8').astype('f4')

    # A header of its own: the original one can hold the observer and the site
    new = fits.Header()
    hints = {}
    try:
        # Pixel sizes in headers already include binning
        size, focal = float(header.get('XPIXSZ') or pixel_size), float(header.get('FOCALLEN') or focal_length)
        scale = size / focal * 206.265 * factor
        if scale > 0:
            if not any_scale:
                new['XPIXSZ'], new['FOCALLEN'] = size * factor, focal
            margin = 2 if any_scale else 1.15
            hints.update(scale_units='arcsecperpix', scale_type='ul',
                         scale_lower=round(scale / margin, 4), scale_upper=round(scale * margin, 4))
    except (TypeError, ValueError, ZeroDivisionError):
        pass
    try:
        new['RA'], new['DEC'] = float(ra), float(dec)
        hints.update(center_ra=float(ra), center_dec=float(dec), radius=10)
    except (TypeError, ValueError):
        pass
    out = io.BytesIO()
    fits.PrimaryHDU(small, new).writeto(out)
    return out.getvalue(), hints, factor, width, height


def solve_file(server: AstrometryServer, path: Path, ra=None, dec=None,
               pixel_size=None, focal_length=None, any_scale=False) -> Optional[Solution]:
    """Where a frame points, or None if the server can't tell."""
    image, hints, factor, width, height = small_copy(path, ra, dec, pixel_size, focal_length, any_scale)
    found = server.solve(image, hints)
    return found and _solution(found, factor, width, height)


def _solution(found: Dict, factor: float, width: int, height: int) -> Solution:
    """The server's answer about a picture that was made smaller by a factor."""
    try:
        return Solution(float(found['ra']), float(found['dec']), float(found['pixscale']) / factor,
                        float(found['orientation']), float(found.get('parity', 1)), width, height)
    except (KeyError, TypeError, ValueError) as e:
        raise ServerProblem('The astrometry server gave an unexpected answer') from e


# ----------------------------------------------------------------------------
# What is solved and what isn't
# ----------------------------------------------------------------------------

def as_solution(row: SkySolution) -> Solution:
    return Solution(row.ra, row.dec, row.scale, row.orientation, row.parity, row.width, row.height)


def solutions(db, conditions) -> Dict:
    """{(imaging session, target): (SkySolution, FitsFile)} for the light frames that match."""
    rows = db.query(SkySolution, FitsFile).join(FitsFile, FitsFile.id == SkySolution.fits_file_id).filter(
        SkySolution.solved == True, *conditions)  # noqa: E712
    return {(f.imaging_session_id, f.object): (s, f) for s, f in rows}


def waiting(db, conditions, quarantine: str) -> List[Dict]:
    """Targets in imaging sessions that still need a solution, newest first, with the frame to try."""
    results = {}
    for solved, session_id, target in db.query(
        SkySolution.solved, FitsFile.imaging_session_id, FitsFile.object
    ).join(FitsFile, FitsFile.id == SkySolution.fits_file_id):
        done, tries = results.get((session_id, target), (False, 0))
        results[session_id, target] = done or solved, tries + 1
    tried = {i for i, in db.query(SkySolution.fits_file_id)}

    # Most are solved, and reading all light frames takes long
    conditions = [*conditions, FitsFile.imaging_session_id.isnot(None)]
    still_open = {session_id for session_id, target in db.query(FitsFile.imaging_session_id, FitsFile.object).filter(*conditions).distinct()
                  if not results.get((session_id, target), (False, 0))[0]}
    if not still_open:
        return []

    groups = {}
    for f in db.query(
        FitsFile.id, FitsFile.folder, FitsFile.file, FitsFile.imaging_session_id, FitsFile.object, FitsFile.filter,
        FitsFile.exposure, FitsFile.obs_timestamp, FitsFile.obs_date, FitsFile.ra, FitsFile.dec,
        FitsFile.focal_length, (Camera.pixel_size * func.coalesce(FitsFile.binning_x, 1)).label('pixel_size'),
    ).outerjoin(Camera, Camera.name == FitsFile.camera).filter(*conditions, FitsFile.imaging_session_id.in_(still_open)):
        done, tries = results.get((f.imaging_session_id, f.object), (False, 0))
        # Files in quarantine are about to be moved
        if done or tries >= MAX_TRIES or f.id in tried or Path(quarantine) in Path(f.folder or '').parents \
                or Path(f.folder or '') == Path(quarantine):
            continue
        groups.setdefault((f.imaging_session_id, f.object), []).append(f)
    frames = [best_light(files) for files in groups.values()]
    return sorted(frames, key=lambda f: str(f.obs_date or ''), reverse=True)


# ----------------------------------------------------------------------------
# Final images
# ----------------------------------------------------------------------------

def modified(path: Path) -> str:
    return str(path.stat().st_mtime_ns)


def final_solution(db, path: Path) -> Optional[Solution]:
    """Where a final image points: as PixInsight saved it, or else as the server found it."""
    return _saved_solution(path) or _found_solution(db, path)


def _saved_solution(path: Path) -> Optional[Solution]:
    """The solution in an XISF file, or in the one that a JPG was saved from."""
    source = path.with_suffix('.xisf')
    solution = xisf.solution(source)
    if not solution or path == source:
        return solution
    # A JPG that was cut afterwards has another shape
    try:
        width, height = picture_size(path)
    except (OSError, ValueError):
        return None
    return solution if abs(width / height * solution.height / solution.width - 1) < 0.005 else None


def _found_solution(db, path: Path) -> Optional[Solution]:
    try:
        row = db.get(FinalSolution, str(path))
        return as_solution(row) if row and row.solved and row.modified == modified(path) else None
    except OSError:
        return None


def waiting_finals(db) -> List:
    """[(path, ra, dec)] of final images without a solution, those shown for their session first.

    The position is about where the image should point, or None.
    """
    tried = {row.path: row.modified for row in db.query(FinalSolution.path, FinalSolution.modified)}
    found = []
    for ps in db.query(ProcessingSession).order_by(ProcessingSession.created_at.desc()):
        shown = chosen_final(ps.folder_path, ps.thumbnail_file)
        for image in final_images(ps.folder_path):
            path = image['path']
            try:
                if tried.get(str(path)) == modified(path) or _saved_solution(path):
                    continue
            except OSError:
                continue
            position = db.query(SkySolution.ra, SkySolution.dec).join(
                ProcessingSessionFile, ProcessingSessionFile.fits_file_id == SkySolution.fits_file_id).filter(
                ProcessingSessionFile.processing_session_id == ps.id, SkySolution.solved == True).first()  # noqa: E712
            position = position or find(ps.primary_target) or find(ps.name) or (None, None)
            found.append((image['file'] != shown['file'], path, *position))
    return [f[1:] for f in sorted(found, key=lambda f: f[0])]


def solve_final(server: AstrometryServer, path: Path, ra=None, dec=None) -> Optional[Solution]:
    """Where a final image points, or None if the server can't tell.

    Its scale is unknown, because it may have been enlarged, reduced or joined from several frames.
    """
    width, height = picture_size(path)
    largest = read_picture(path, (FINAL_SIZES[-1],) * 2).convert('L')
    header, hints = fits.Header(), {}
    if ra is not None:
        header['RA'], header['DEC'] = ra, dec
        hints.update(center_ra=ra, center_dec=dec, radius=10)
    for size in FINAL_SIZES:
        picture = largest.copy()
        picture.thumbnail((size, size))
        out = io.BytesIO()
        fits.PrimaryHDU(np.asarray(picture).astype('f4'), header).writeto(out)
        found = server.solve(out.getvalue(), hints)
        if found:
            return _solution(found, width / picture.width, width, height)
    return None


# ----------------------------------------------------------------------------
# Background work
# ----------------------------------------------------------------------------

class SkySolver:
    """Solves waiting frames one at a time while the web interface runs."""

    def __init__(self, db_manager, quarantine: str, conditions, upload_in_progress):
        self.db_manager = db_manager
        self.quarantine = quarantine
        self.conditions = conditions  # which files are usable light frames
        self.upload_in_progress = upload_in_progress
        self.state, self.problem = 'off', None
        self._pictures = set()  # frames whose large picture is made
        self._wake, self._stop = threading.Event(), threading.Event()
        self._thread = None

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name='sky-solver', daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()

    def settings_changed(self) -> None:
        self.problem = None
        self._wake.set()

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                delay = self._step()
            except ServerProblem as e:
                logger.warning(f"Solving is waiting: {e}")
                self.state, self.problem, delay = 'problem', str(e), RETRY_AFTER
            except Exception as e:
                logger.error(f"Solving stopped for now: {e}", exc_info=True)
                self.state, self.problem, delay = 'problem', 'Something went wrong. The log has the details.', RETRY_AFTER
            self._wake.wait(delay)
            self._wake.clear()

    def _step(self) -> float:
        """Solve one frame. Returns how long to wait before the next."""
        settings = load_settings()
        if not settings['enabled'] or not settings['url']:
            self.state, self.problem = 'off', None
            return PICTURE_PAUSE if self.make_picture() else CHECK_EVERY
        if self.upload_in_progress():
            self.state = 'waiting for an upload'
            return 60
        with self.db_manager.get_session() as db:
            frames = waiting(db, self.conditions, self.quarantine)
            finals = [] if frames else waiting_finals(db)
        if finals:
            self.state = 'solving'
            self.solve_one_final(AstrometryServer(settings['url'], settings['api_key']), *finals[0])
            self.problem = None
            return PAUSE
        if not frames:
            self.state, self.problem = 'idle', None
            return PICTURE_PAUSE if self.make_picture() else CHECK_EVERY

        self.state = 'solving'
        frame = frames[0]
        self.solve_frame(AstrometryServer(settings['url'], settings['api_key']), frame)
        self.problem = None
        return PAUSE

    def make_picture(self) -> bool:
        """Make one large picture ahead of time, so that opening the session doesn't have to wait for it.

        Returns False when all are made.
        """
        if self.upload_in_progress():
            return False
        with self.db_manager.get_session() as db:
            found = [(frame.id, Path(frame.folder or '', frame.file), str(frame.obs_date or ''))
                     for _, frame in solutions(db, self.conditions).values() if frame.id not in self._pictures]
        if not found:
            return False
        frame_id, path, _ = max(found, key=lambda f: f[2])
        self._pictures.add(frame_id)
        try:
            make_thumbnail(path, large=True)
        except Exception as e:
            logger.warning(f"Could not make a picture of {path}: {e}")
        return True

    def other_frames(self, frame):
        """(whether another frame of this target and session was tried, whether this is its only frame)"""
        same = (FitsFile.imaging_session_id == frame.imaging_session_id, FitsFile.object == frame.object)
        with self.db_manager.get_session() as db:
            tried = db.query(SkySolution).join(FitsFile, FitsFile.id == SkySolution.fits_file_id).filter(*same).count()
            return tried > 0, db.query(FitsFile.id).filter(*self.conditions, *same).count() == 1

    def solve_one_final(self, server: AstrometryServer, path: Path, ra, dec) -> bool:
        found, message, version = None, None, modified(path)
        try:
            found = solve_final(server, path, ra, dec)
            if not found:
                message = 'The server could not solve it'
        except (OSError, ValueError, StopIteration, TypeError, KeyError) as e:
            message = f"The file can't be read ({type(e).__name__})"
        if message:
            logger.warning(f"No solution for {path}: {message}")
        with self.db_manager.get_session() as db:
            row = FinalSolution(path=str(path), modified=version, solved=bool(found), message=message,
                                tried_at=datetime.now(), **(found._asdict() if found else {}))
            db.merge(row)
            db.commit()
        return bool(found)

    def solve_frame(self, server: AstrometryServer, frame) -> bool:
        path, found, message = Path(frame.folder or '', frame.file), None, None
        try:
            # The focal length may be wrong if another frame failed. Without another frame, try this one twice
            tried, only_one = self.other_frames(frame)
            for any_scale in ([False, True] if only_one else [tried]):
                found = solve_file(server, path, frame.ra, frame.dec, frame.pixel_size, frame.focal_length, any_scale)
                if found:
                    break
            if not found:
                message = 'The server could not solve it'
        except (OSError, ValueError, StopIteration, TypeError) as e:
            message = f"The file can't be read ({type(e).__name__})"
        if message:
            logger.warning(f"No solution for {path}: {message}")
        with self.db_manager.get_session() as db:
            # The file may have been deleted while we waited
            if db.get(FitsFile, frame.id):
                db.merge(SkySolution(fits_file_id=frame.id, solved=bool(found), message=message,
                                     tried_at=datetime.now(), **(found._asdict() if found else {})))
                db.commit()
        return bool(found)
