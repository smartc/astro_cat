"""
Reading PixInsight's XISF files: the header, and where a solved image points.

Files are only ever read.
"""

import base64
import logging
import math
import xml.etree.ElementTree as ET
from functools import lru_cache
from pathlib import Path
from typing import Optional

import numpy as np

from sky_catalog import Solution, solution_from_matrix

logger = logging.getLogger(__name__)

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
