"""
Star fields drawn from a star catalog, as FITS files that can be plate solved, for example to
point a telescope at a panel of a mosaic before the first real frame.

The stars come from the index files of an astrometry.net server on this computer, so nothing is
downloaded. Tycho-2 has the brightness of the bright stars. The 5200 series, made from Gaia, adds
fainter ones. Of those only the order of brightness is known, which gives the magnitude closely enough.
"""

import io
import math
import os
from functools import lru_cache
from pathlib import Path
from typing import List, NamedTuple, Optional, Tuple

import numpy as np
from astropy.io import fits
from PIL import Image

import sky_catalog

# Where the index files can be. ASTROCAT_STAR_INDEXES replaces this, with : between the folders
FOLDERS = ['/usr/share/astrometry', '/usr/local/astrometry/data', '~/astrometry-index', '~/astrometry-index/5200-lite']
BRIGHT = 'index-tycho2-07*.fits'
FAINT = {5206: 141, 5205: 283, 5204: 565, 5203: 1130, 5202: 2260}  # stars in a square degree
ENOUGH = 120  # stars from one of those
RANKS = 256  # steps from the brightest to the faintest star of a file
MORE = 2.1  # magnitudes fainter, ten times as many stars
FAINTEST = 12.5  # of a file, if no star is in Tycho-2 as well

MOST_STARS = 800  # drawn in one field, the brightest ones
LONG_SIDE = 3200  # pixels at most
SIGMA = 1.5  # of a star, in pixels
SKY, NOISE, BRIGHTEST = 1000, 12, 60000  # of the 16 bits


def _files(pattern: str) -> List[Path]:
    folders = os.environ.get('ASTROCAT_STAR_INDEXES', '').split(':') if os.environ.get('ASTROCAT_STAR_INDEXES') else FOLDERS
    for folder in folders:
        found = sorted(Path(folder).expanduser().glob(pattern))
        if found:
            return found
    return []


def available() -> bool:
    return bool(_files(BRIGHT))


def _read(path: Path, middle: np.ndarray, radius: float, step: int = 1) -> Tuple[np.ndarray, np.ndarray, Optional[np.ndarray]]:
    """Directions of the stars around a position, their rank from bright to faint, and their magnitude if the file has it."""
    with fits.open(path, memmap=True) as file:
        tables = {t.columns[0].name: t for t in file[1:] if t.columns}
        # They are stored as whole numbers from the lowest value, with a common scale
        limits = np.frombuffer(tables['kdtree_range_stars'].data.tobytes(), '<f8')
        stars = np.asarray(tables['kdtree_data_stars'].data).view('u1').reshape(-1, 12)[::step]
        stars = limits[:3] + np.frombuffer(stars.tobytes(), '<u4').reshape(-1, 3) / limits[6]
        near = np.flatnonzero(stars @ middle > math.cos(radius))
        rank = np.asarray(tables['sweep'].data).view('u1').ravel()[::step][near]
        mag = np.asarray(tables['MAG_VT'].data['MAG_VT'])[::step][near].astype('f8') if 'MAG_VT' in tables else None
    return stars[near], rank, mag


@lru_cache(maxsize=512)
def _covers(path: Path, modified: float) -> Tuple[np.ndarray, float]:
    """The middle of the part of the sky that a file has, and its radius. A few of its stars show it."""
    stars, _, _ = _read(path, np.zeros(3), math.pi, 1000)
    middle = stars.mean(axis=0)
    middle /= np.linalg.norm(middle)
    return middle, float(np.arccos(np.clip(stars @ middle, -1, 1)).max()) + math.radians(3)


def stars(ra: float, dec: float, radius: float) -> np.ndarray:
    """Right ascension, declination and magnitude of the stars around a position. One row for each."""
    a, d, radius = math.radians(ra), math.radians(dec), math.radians(radius)
    middle = np.array([math.cos(d) * math.cos(a), math.cos(d) * math.sin(a), math.sin(d)])
    bright = _files(BRIGHT)
    if not bright:
        raise FileNotFoundError('There are no index files with Tycho-2 stars')
    place, _, mag = _read(bright[0], middle, radius)

    known_stars = len(place)

    area = math.pi * math.degrees(radius) ** 2 * 0.6  # of a frame in the circle
    series = [s for s in FAINT if _files(f'index-{s}-*.fits')]
    if series:
        chosen = next((s for s in series if FAINT[s] * area >= ENOUGH), series[-1])
        for path in _files(f'index-{chosen}-*.fits'):
            center, size = _covers(path, path.stat().st_mtime)
            if math.acos(max(-1, min(1, float(center @ middle)))) > size + radius:
                continue
            more, rank, _ = _read(path, middle, radius)
            if len(more):
                # Those that Tycho-2 has too are left out. Some have moved a little since
                apart = more @ place[:known_stars].T
                known = apart.max(axis=1, initial=-1) > math.cos(math.radians(8 / 3600))
                fainter = MORE * np.log10((rank + 0.5) / RANKS)
                faintest = np.median(mag[apart[known].argmax(axis=1)] - fainter[known]) if known.any() else FAINTEST
                place = np.concatenate([place, more[~known]])
                mag = np.concatenate([mag, faintest + fainter[~known]])
    return np.column_stack([np.degrees(np.arctan2(place[:, 1], place[:, 0])) % 360, np.degrees(np.arcsin(np.clip(place[:, 2], -1, 1))), mag])


class Field(NamedTuple):
    ra: float  # middle, in degrees
    dec: float
    rotation: float  # of the top, from north to east
    columns: int  # pixels of the camera
    rows: int
    pixel: float  # micrometers
    focal_length: float  # millimeters

    @property
    def binning(self) -> int:
        return math.ceil(max(self.columns, self.rows) / LONG_SIDE)


def draw(field: Field) -> np.ndarray:
    """The star field as a camera would take it, with the first row at the top like the files of N.I.N.A."""
    width, height = field.columns // field.binning, field.rows // field.binning
    scale = field.pixel * field.binning / field.focal_length * 206.265
    place = sky_catalog.Solution(field.ra, field.dec, scale, field.rotation - 180, 1, width, height)
    found = stars(field.ra, field.dec, math.hypot(width, height) / 2 * scale / 3600)
    x, y = sky_catalog.to_pixels(found[:, 0], found[:, 1], place)
    inside = (x > 0) & (x < width) & (y > 0) & (y < height)
    x, y, mag = x[inside], y[inside], found[inside, 2]
    if not len(mag):
        raise ValueError('The star catalog has no stars there')
    order = np.argsort(mag)[:MOST_STARS]

    # Always the same noise. Programs that look for stars measure it, and can fail without any
    picture = np.random.default_rng(1).normal(SKY, NOISE, (height, width)).astype('f4')
    reach = math.ceil(SIGMA * 5)
    for i in order:
        # Half as many steps between the magnitudes, so that faint stars are clear next to bright ones
        light = (BRIGHTEST - SKY) * 10 ** (-0.2 * (mag[i] - mag[order[0]]))
        # The middle of the first pixel is at 0.5
        left, top = max(int(x[i]) - reach, 0), max(int(y[i]) - reach, 0)
        part = picture[top:int(y[i]) + reach + 1, left:int(x[i]) + reach + 1]
        down, across = np.ogrid[:part.shape[0], :part.shape[1]]
        part += light * np.exp(-((across + left + 0.5 - x[i]) ** 2 + (down + top + 0.5 - y[i]) ** 2) / (2 * SIGMA ** 2))
    return np.clip(picture, 0, 65535).astype('u2')


def _sixty(value: float, sign: str = '') -> str:
    tenths = round(abs(value) * 36000)
    return f"{sign}{tenths // 36000:02d} {tenths // 600 % 60:02d} {tenths % 600 / 10:04.1f}"


def as_fits(field: Field, name: str) -> bytes:
    """The star field as a FITS file, with the position in the header as a hint for solving."""
    image = fits.PrimaryHDU(draw(field))
    pixel = round(field.pixel * field.binning, 4)
    for key, value, comment in (
        ('OBJECT', name.encode('ascii', 'ignore').decode() or 'Star field', 'name of the target'),
        ('RA', round(field.ra, 6), '[deg] middle of the frame'), ('DEC', round(field.dec, 6), '[deg] middle of the frame'),
        ('OBJCTRA', _sixty(field.ra / 15), '[H M S] middle of the frame'),
        ('OBJCTDEC', _sixty(field.dec, '-' if field.dec < 0 else '+'), '[D M S] middle of the frame'),
        ('OBJCTROT', round(field.rotation, 2), '[deg] rotation, from north to east'), ('EQUINOX', 2000.0, 'J2000'),
        ('FOCALLEN', field.focal_length, '[mm] focal length'), ('XPIXSZ', pixel, '[um] pixel size'), ('YPIXSZ', pixel, '[um] pixel size'),
        ('ROWORDER', 'TOP-DOWN', 'the first row is at the top'), ('IMAGETYP', 'SYNTHETIC', 'drawn from a star catalog'),
    ):
        image.header[key] = value, comment
    image.header['COMMENT'] = 'Drawn by AstroCat from star catalogs. This is not a photo.'
    file = io.BytesIO()
    image.writeto(file)
    return file.getvalue()


def as_picture(field: Field) -> bytes:
    file = io.BytesIO()
    # Bright enough to see the faint stars
    light = np.clip((draw(field).astype('f4') - SKY) / 6000, 0, 1) ** 0.6
    Image.fromarray((light * 255).astype('u1')).save(file, 'PNG')
    return file.getvalue()
