"""
Pictures of the sky from the Digitized Sky Survey, cut to the frame of a camera and telescope.

They come from the HiPS cutout service of the CDS in Strasbourg. A request has only
the position and the size, and each picture is asked for once and then kept.

Aladin Lite, also by the CDS, shows the same survey in the browser, and gets it from here
too, because some browsers and networks block its own requests. It is downloaded
when it is first needed, and only used if it is exactly the version that was tested.
"""

import base64
import hashlib
import io
import os
import re
import threading
from pathlib import Path

import requests
from PIL import Image

from thumbnails import CACHE_DIR

SERVICE = 'https://alasky.cds.unistra.fr/hips-image-services/hips2fits'
SURVEY = 'CDS/P/DSS2/color'
TILES = 'https://alasky.cds.unistra.fr/DSS/DSSColor'
TILE = re.compile(r'properties|Moc\.fits|Norder\d/(Allsky|Dir\d{1,7}/Npix\d{1,7})\.jpg')
LONG_SIDE = 480  # pixels
MOST_BYTES = 4 << 20
TIMEOUT = 25  # seconds
FOLDER = CACHE_DIR / 'sky'

ALADIN = '3.9.5'
ALADIN_ADDRESS = f'https://aladin.cds.unistra.fr/AladinLite/api/v3/{ALADIN}/aladin.js'
ALADIN_SHA384 = 'RSiXgc+MIfiSVhwa4voOzjoWPPEkr+kFoWlKbIQvAK6fL/scaY7ddPsVvyXCt8LQ'

_slots = threading.Semaphore(3)  # requests at the same time
_aladin_lock = threading.Lock()


def picture(ra: float, dec: float, width: float, height: float) -> Path:
    """Path of the picture around a position, with north up. The sides are in arcminutes."""
    long = max(width, height)
    question = {
        'hips': SURVEY, 'ra': round(ra, 4), 'dec': round(dec, 4), 'fov': round(width / 60, 4),
        'width': max(round(LONG_SIDE * width / long), 1), 'height': max(round(LONG_SIDE * height / long), 1),
        'projection': 'TAN', 'coordsys': 'icrs', 'format': 'jpg',
    }
    target = FOLDER / f'{hashlib.sha256(repr(sorted(question.items())).encode()).hexdigest()[:32]}.jpg'
    if target.exists():
        return target
    with _slots:
        if target.exists():
            return target
        data = _download(SERVICE, question)
        image = Image.open(io.BytesIO(data), formats=['JPEG'])
        if image.size != (question['width'], question['height']):
            raise ValueError('The picture has another size than asked for')
        picture = io.BytesIO()
        image.convert('RGB').save(picture, 'JPEG', quality=88)
        _keep(target, picture.getvalue())
    return target


def tile(name: str) -> Path:
    """Path of one of the files that the survey consists of."""
    if not TILE.fullmatch(name):
        raise FileNotFoundError(name)
    target = FOLDER / 'tiles' / name
    if not target.exists():
        data = _download(f'{TILES}/{name}')
        if name == 'properties':
            # Without the addresses of other copies, so that Aladin Lite keeps to this one
            data = b'\n'.join(line for line in data.split(b'\n') if not re.match(rb'#?(moc_access_url|hips_\w*url)', line))
        elif name.endswith('.jpg') and not data.startswith(b'\xff\xd8'):
            raise ValueError('The survey sent something else than a picture')
        _keep(target, data)
    return target


def aladin() -> Path:
    """Path of Aladin Lite."""
    target = FOLDER / f'aladin-{ALADIN}.js'
    with _aladin_lock:
        if not target.exists():
            data = _download(ALADIN_ADDRESS)
            if base64.b64encode(hashlib.sha384(data).digest()).decode() != ALADIN_SHA384:
                raise ValueError('The file is not the version that was tested')
            _keep(target, data)
    return target


def _download(address: str, question: dict = None) -> bytes:
    with requests.get(address, params=question, timeout=TIMEOUT, stream=True) as response:
        response.raise_for_status()
        data = response.raw.read(MOST_BYTES + 1, decode_content=True)
    if len(data) > MOST_BYTES:
        raise ValueError('The answer is too large')
    return data


def _keep(target: Path, data: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    part = target.with_suffix(f'.{os.getpid()}-{threading.get_ident()}.part')
    part.write_bytes(data)
    part.replace(target)
