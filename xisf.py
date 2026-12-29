"""
PixInsight's XISF files: reading the header and where a solved image points.

Only save_solution changes a file, and only when the user asks for it.
"""

import base64
import hashlib
import logging
import math
import os
import re
import shutil
import struct
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from typing import Optional

import numpy as np

from sky_catalog import Solution, pixel_matrix, solution_from_matrix

logger = logging.getLogger(__name__)

BLOCK = re.compile(rb'location="attachment:(\d+):(\d+)"')
BLOCK_ALIGNMENT = 4096  # as PixInsight does
CHUNK = 1 << 22

SOLUTION = 'AstrometricSolution:'  # older versions of PixInsight put "PCL:" before it


def read_header(f, path) -> ET.Element:
    """The XML header of an open XISF file."""
    if f.read(8) != b'XISF0100':
        raise ValueError(f'Not an XISF file: {path}')
    length = int.from_bytes(f.read(4), 'little')
    f.read(4)
    return ET.fromstring(f.read(length).rstrip(b'\0'))


def solution(path: Path) -> Optional[Solution]:
    """Where an image points, if it was solved in PixInsight."""
    try:
        stat = path.stat()
        return _solution(path, stat.st_mtime_ns, stat.st_size)
    except OSError:
        return None


@lru_cache(maxsize=256)
def _solution(path: Path, modified: int, size: int) -> Optional[Solution]:
    try:
        with open(path, 'rb') as f:
            root = read_header(f, path)
        values, geometry = {}, None
        for element in root.iter():
            tag = element.tag.split('}')[-1]
            if tag == 'Image' and geometry is None:
                geometry = element.get('geometry')
            elif tag == 'Property':
                name = (element.get('id') or '').removeprefix('PCL:')
                if name.startswith(SOLUTION):
                    values[name[len(SOLUTION):]] = element
        if 'LinearTransformationMatrix' not in values:
            return None
        projection = values.get('ProjectionSystem')
        projection = projection is not None and (projection.get('value') or projection.text or '').strip()
        if projection and projection != 'Gnomonic':
            return None
        width, height = (int(n) for n in geometry.split(':')[:2])
        return solution_from_matrix(
            *_numbers(values['ReferenceCelestialCoordinates'], 2),
            _numbers(values['LinearTransformationMatrix'], 4).reshape(2, 2),
            _numbers(values['ReferenceImageCoordinates'], 2), width, height)
    except (OSError, ValueError, KeyError, AttributeError, ET.ParseError) as e:
        logger.warning(f"Could not read the solution in {path}: {e}")
        return None


def _numbers(element, count: int) -> np.ndarray:
    if element.get('location') != 'inline:base64' or element.get('compression'):
        raise ValueError('The solution is stored in a form that is not supported')
    numbers = np.frombuffer(base64.b64decode(element.text), '<f8')
    if len(numbers) != count or not all(math.isfinite(n) for n in numbers):
        raise ValueError('The solution is incomplete')
    return numbers


# ----------------------------------------------------------------------------
# Saving a solution
# ----------------------------------------------------------------------------

def save_solution(path: Path, solved: Solution):
    """Add a solution to a file's header, in the form that PixInsight uses.

    A complete copy is written and checked beside the file, and then takes its place.
    Raises ValueError if the file isn't suitable, and leaves it alone then.
    """
    head, first_block = _raw_header(path)
    if SOLUTION.encode() in head:
        raise ValueError('The file already has a solution')
    if b'<Signature' in head:
        raise ValueError('The file is signed, so it cannot be changed')
    if shutil.disk_usage(path.parent).free < path.stat().st_size * 1.05:
        raise ValueError('There is not enough free space for a copy of the file')
    new_head, shift = _with_solution(head, first_block, solved)
    _check_header(head, new_head, shift)

    before = path.stat()
    copy = path.with_name(f'.{path.name}.astrocat')
    try:
        written = hashlib.sha256()
        with open(path, 'rb') as source, open(copy, 'wb') as target:
            start = b'XISF0100' + len(new_head).to_bytes(4, 'little') + bytes(4) + new_head
            start += bytes(first_block + shift - len(start))
            target.write(start)
            source.seek(first_block)
            while chunk := source.read(CHUNK):
                target.write(chunk)
                written.update(chunk)
            target.flush()
            os.fsync(target.fileno())
        shutil.copymode(path, copy)
        # Slightly newer, so that backups notice the change but the order of the images stays
        os.utime(copy, ns=(before.st_atime_ns, before.st_mtime_ns + 2_000_000_000))

        read = hashlib.sha256()
        with open(copy, 'rb') as f:
            f.seek(first_block + shift)
            while chunk := f.read(CHUNK):
                read.update(chunk)
        found = _solution.__wrapped__(copy, 0, 0)  # from the file itself, never remembered
        if read.digest() != written.digest() or copy.stat().st_size != before.st_size + shift:
            raise OSError('The copy is not the same as the original')
        if not found or not _same(found, solved):
            raise OSError('The solution was not saved correctly')
        now = path.stat()
        if (now.st_mtime_ns, now.st_size) != (before.st_mtime_ns, before.st_size):
            raise ValueError('The file was changed by another program in the meantime')
        os.replace(copy, path)
    finally:
        copy.unlink(missing_ok=True)


def _raw_header(path: Path):
    """The header as it is in the file, and where the first data after it starts."""
    with open(path, 'rb') as f:
        if f.read(8) != b'XISF0100':
            raise ValueError('This is not an XISF file')
        length = int.from_bytes(f.read(4), 'little')
        f.read(4)
        head = f.read(length).rstrip(b'\0')
    blocks = [int(position) for position, _ in BLOCK.findall(head)]
    if not blocks or min(blocks) < 16 + len(head):
        raise ValueError('The file is stored in a form that is not supported')
    return head, min(blocks)


def _with_solution(head: bytes, first_block: int, solved: Solution):
    """The header with the solution in the first image, and how far the data has to move for it."""
    end = head.find(b'</Image>')
    if end < 0:
        raise ValueError('The file is stored in a form that is not supported')
    longer = head[:end] + _properties(solved) + head[end:]
    shift = 0
    while True:
        moved = BLOCK.sub(lambda m: b'location="attachment:%d:%s"' % (int(m[1]) + shift, m[2]), longer)
        if 16 + len(moved) <= first_block + shift:
            return moved, shift
        shift += BLOCK_ALIGNMENT


def _check_header(old: bytes, new: bytes, shift: int):
    """Raise ValueError unless the solution and the moved data are the only differences."""
    def content(head, move):
        elements = []
        for e in ET.fromstring(head).iter():
            if (e.get('id') or '').startswith('PCL:' + SOLUTION):
                continue
            attributes = dict(e.attrib)
            kind, *numbers = (attributes.get('location') or '').split(':')
            if kind == 'attachment':
                attributes['location'] = (int(numbers[0]) + move, *numbers[1:])
            elements.append((e.tag, attributes, e.text, e.tail))
        return elements

    first_image = next(e for e in ET.fromstring(new).iter() if e.tag.split('}')[-1] == 'Image')
    added = [e for e in first_image if (e.get('id') or '').startswith('PCL:' + SOLUTION)]
    if content(old, shift) != content(new, 0) or not added:
        raise ValueError('The file is stored in a form that is not supported')


def _properties(s: Solution) -> bytes:
    def item(name, kind, text='', **attributes):
        extra = ''.join(f' {key}="{value}"' for key, value in attributes.items())
        return f'<Property id="PCL:{SOLUTION}{name}" type="{kind}"{extra}' + (f'>{text}</Property>' if text else '/>')

    def numbers(name, *values, kind='F64Vector', **size):
        data = base64.b64encode(struct.pack(f'<{len(values)}d', *map(float, values))).decode()
        return item(name, kind, data, **(size or {'length': len(values)}), location='inline:base64')

    return ''.join((
        item('Catalog', 'String', 'Astrometry.net'),
        numbers('CelestialPoleNativeCoordinates', 180, 90),
        item('CreationTime', 'TimePoint', value=datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.000Z')),
        item('CreatorApplication', 'String', 'AstroCat'),
        item('CreatorModule', 'String', 'AstroCat'),
        item('CreatorOS', 'String', 'Linux'),
        numbers('LinearTransformationMatrix', *pixel_matrix(s).ravel(), kind='F64Matrix', rows=2, columns=2),
        item('ProjectionSystem', 'String', 'Gnomonic'),
        numbers('ReferenceCelestialCoordinates', s.ra, s.dec),
        numbers('ReferenceImageCoordinates', s.width / 2, s.height / 2),
        numbers('ReferenceNativeCoordinates', 0, 90),
    )).encode()


def _same(a: Solution, b: Solution) -> bool:
    return (abs(a.ra - b.ra) < 1e-8 and abs(a.dec - b.dec) < 1e-8 and abs(a.scale / b.scale - 1) < 1e-6
            and abs((a.orientation - b.orientation + 180) % 360 - 180) < 1e-5 and a.parity == b.parity
            and (a.width, a.height) == (b.width, b.height))
