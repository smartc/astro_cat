"""
Small pictures for sessions and targets.

A processing session shows one of its own final images. Anything without one
shows a stretched raw light frame. The pictures are made when first needed and
kept in CACHE_DIR. The original files are only ever read.
"""

import hashlib
import logging
import os
import re
import threading
import zlib
from pathlib import Path
from typing import Dict, List, Optional

import numpy as np
from astropy.io import fits
from PIL import Image

import xisf

logger = logging.getLogger(__name__)

CACHE_DIR = Path("thumbnail_cache")
SIZE = (480, 360)
LARGE = (1600, 1200)  # at most; these show the whole frame
# Change this when the pictures would come out differently, so old ones aren't used
VERSION = 1

PICTURE_TYPES = ('.jpg', '.jpeg', '.png')
MASTER_FRAME = re.compile(r'master(light|dark|flat|bias)', re.IGNORECASE)

# Broadband filters give the most natural picture, so they are tried first
BROADBAND = {'L', 'LUM', 'LUMINANCE', 'CLEAR', 'L-PRO', 'LPRO', 'SPECTRAL-PRO', 'L_TOUPTEK', 'UV/IR'}

# One at a time: a page full of new pictures would otherwise strain the drive
# and use a lot of memory
_slots = threading.Semaphore(1)


# ----------------------------------------------------------------------------
# Choosing the picture
# ----------------------------------------------------------------------------

def final_images(folder_path: Optional[str]) -> List[Dict]:
    """Final images of a processing session, newest first.

    An image saved as both XISF and JPG is listed once, as the JPG.
    """
    if not folder_path:
        return []
    final = Path(folder_path) / 'final'
    images = {}
    for folder, subfolders, names in os.walk(final):
        subfolders[:] = [s for s in subfolders if s not in ('master', 'logs')]
        for name in names:
            path = Path(folder, name)
            suffix = path.suffix.lower()
            if suffix not in PICTURE_TYPES + ('.xisf',) or MASTER_FRAME.match(name):
                continue
            try:
                modified = path.stat().st_mtime
            except OSError:
                continue
            image = images.setdefault(path.with_suffix(''), {'path': path, 'modified': modified})
            image['modified'] = max(image['modified'], modified)
            if suffix in PICTURE_TYPES:
                image['path'] = path
    for image in images.values():
        image['file'] = image['path'].relative_to(final).as_posix()
    return sorted(images.values(), key=lambda i: (i['modified'], i['file']), reverse=True)


def chosen_final(folder_path: Optional[str], choice: Optional[str]) -> Optional[Dict]:
    """The image the user chose, or the newest one."""
    images = final_images(folder_path)
    return next((i for i in images if i['file'] == choice), images[0] if images else None)


def best_light(lights) -> Optional[object]:
    """The light frame that makes the best picture.

    Takes one from the middle of the longest exposures, because the first and
    last frames of a night are more likely to show twilight or clouds.
    """
    lights = list(lights)
    if not lights:
        return None

    def rank(light):
        return ((light.filter or '').upper() in BROADBAND, light.exposure or 0)

    top = max(rank(light) for light in lights)
    group = sorted((l for l in lights if rank(l) == top), key=lambda l: str(l.obs_timestamp or ''))
    return group[len(group) // 2]


# ----------------------------------------------------------------------------
# Making the picture
# ----------------------------------------------------------------------------

def make_thumbnail(source: Path, large: bool = False) -> Path:
    """Path of the small picture for an image or FITS file, making it if needed.

    A large one isn't cut to shape, so positions on it are those on the frame.
    """
    stat = source.stat()
    key = f'{VERSION}|{source}|{stat.st_mtime_ns}|{stat.st_size}' + ('|large' if large else '')
    size = LARGE if large else SIZE
    target = CACHE_DIR / f'{hashlib.sha256(key.encode()).hexdigest()[:32]}.jpg'
    if target.exists():
        return target
    with _slots:
        if target.exists():  # made while we waited
            return target
        picture = read_picture(source, size)
        if large:
            picture.thumbnail(LARGE, Image.LANCZOS)
        else:
            picture = _crop(picture)
        CACHE_DIR.mkdir(exist_ok=True)
        part = target.with_suffix(f'.{os.getpid()}-{threading.get_ident()}.part')
        # Copied into a new image, so no metadata from the original is kept
        Image.fromarray(np.asarray(picture)).save(part, 'JPEG', quality=82)
        part.replace(target)
    return target


def read_picture(source: Path, size=SIZE) -> Image.Image:
    """An image or FITS file as a picture of at least this size, if the original is that large."""
    suffix = source.suffix.lower()
    if suffix in PICTURE_TYPES:
        with Image.open(source) as opened:
            opened.draft('RGB', (size[0] * 3, size[1] * 3))
            return opened.convert('RGB')
    if suffix == '.xisf':
        return _read_xisf(source, size)
    return _read_fits(source, size)


def picture_size(source: Path):
    """(width, height) of an image in pixels."""
    if source.suffix.lower() == '.xisf':
        with open(source, 'rb') as f:
            header = xisf.read_header(f, source)
        image = next(e for e in header.iter() if e.tag.split('}')[-1] == 'Image')
        return tuple(int(n) for n in image.get('geometry').split(':')[:2])
    with Image.open(source) as opened:
        return opened.size


def _crop(picture: Image.Image) -> Image.Image:
    """Fill the frame, cutting off what sticks out."""
    width, height = picture.size
    ratio = SIZE[0] / SIZE[1]
    if width / height > ratio:
        edge = (width - height * ratio) / 2
        box = (edge, 0, width - edge, height)
    else:
        edge = (height - width / ratio) / 2
        box = (0, edge, width, height - edge)
    return picture.convert('RGB').resize(SIZE, Image.LANCZOS, box=box)


def _read_xisf(path: Path, size=SIZE) -> Image.Image:
    """The preview PixInsight stores in the file, or else the image itself."""
    with open(path, 'rb') as f:
        root = xisf.read_header(f, path)
        elements = {}
        for element in root.iter():
            elements.setdefault(element.tag.split('}')[-1], element)

        image = elements['Image']
        sample = {'Float32': '<f4', 'Float64': '<f8', 'UInt16': '<u2', 'UInt8': 'u1'}.get(image.get('sampleFormat'))
        readable = sample and not image.get('compression') and image.get('location', '').startswith('attachment:')

        # The preview is too small for a large picture, so that is only for images that can't be read
        preview = elements.get('Thumbnail')
        if preview is not None and (size == SIZE or not readable) and preview.get('sampleFormat') == 'UInt8':
            width, height, channels = (int(n) for n in preview.get('geometry').split(':'))
            _, start, length = preview.get('location').split(':')
            f.seek(int(start))
            data = _decompress(f.read(int(length)), preview.get('compression'))
            data = np.frombuffer(data, 'u1').reshape(channels, height, width)
            return Image.fromarray(np.stack([data[c % channels] for c in range(3)], -1))

    if not readable:
        raise ValueError(f'No preview in {path}')
    width, height, channels = (int(n) for n in image.get('geometry').split(':'))
    data = np.memmap(path, sample, 'r', int(image.get('location').split(':')[1]), (channels, height, width))
    step = max(1, min(width // size[0], height // size[1]))
    data = np.array(data[:, ::step, ::step], 'f4')
    if sample[1] == 'u':
        data /= np.iinfo(sample).max
    data = np.stack([data[c % channels] for c in range(3)], -1)
    # A median this low means the image hasn't been stretched
    return _to_picture(_stretch(data) if np.median(data) < 0.02 else data)


def _decompress(data: bytes, compression: Optional[str]) -> bytes:
    if not compression:
        return data
    codec, size = compression.split(':')[:2]
    if codec == 'zlib':
        return zlib.decompress(data)
    if codec in ('lz4', 'lz4hc'):
        import lz4.block
        return lz4.block.decompress(data, uncompressed_size=int(size))
    if codec == 'zstd':
        import zstandard
        return zstandard.decompress(data, max_output_size=int(size))
    raise ValueError(f'Unknown compression: {compression}')


def _read_fits(path: Path, size=SIZE) -> Image.Image:
    with fits.open(path, memmap=False) as hdus:
        hdu = next(h for h in hdus if h.data is not None)
        data = hdu.data
        pattern = str(hdu.header.get('BAYERPAT') or '').strip().upper()
    if data.ndim != 2:
        raise ValueError(f'Not a single image: {path}')
    height, width = (n // 2 * 2 for n in data.shape)
    data = data[:height, :width]
    cells = [data[y::2, x::2].astype('f4') for y in (0, 1) for x in (0, 1)]
    if sorted(pattern) == ['B', 'G', 'G', 'R']:
        colors = [np.mean([c for c, p in zip(cells, pattern) if p == color], 0) for color in 'RGB']
    else:
        colors = [np.mean(cells, 0)]
    step = max(1, min(colors[0].shape[1] // size[0], colors[0].shape[0] // size[1]))
    small = []
    for color in colors:
        h, w = (n // step for n in color.shape)
        small.append(color[:h * step, :w * step].reshape(h, step, w, step).mean((1, 3)))
    return _to_picture(_stretch(np.stack([small[c % len(small)] for c in range(3)], -1)))


def _stretch(data: np.ndarray) -> np.ndarray:
    """Brighten each color so faint detail shows, like PixInsight's auto stretch."""
    out = np.zeros_like(data)
    for c in range(data.shape[-1]):
        plane = data[..., c]
        median = np.median(plane)
        noise = 1.4826 * np.median(np.abs(plane - median))
        low = median - 1.5 * noise
        high = np.percentile(plane, 99.9)
        if high <= low:
            continue
        x = np.clip((plane - low) / (high - low), 0, 1)
        sky = max((median - low) / (high - low), 1e-4)
        target = 0.13
        midtone = (sky * (target - 1)) / (2 * target * sky - target - sky)
        out[..., c] = (midtone - 1) * x / ((2 * midtone - 1) * x - midtone)
    return out


def _to_picture(data: np.ndarray) -> Image.Image:
    return Image.fromarray((np.clip(np.nan_to_num(data), 0, 1) * 255).astype('u1'))
