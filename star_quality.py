"""
Star sizes, shapes and brightness in a light frame, and its sky.

Measured from the full-size file, which is only ever read. All sizes are in
pixels of the original frame. Run as a program, it measures the files named on
its input, one per line, and answers each with a line of JSON.
"""

import json
import os
import sys
import warnings
from functools import lru_cache
from pathlib import Path
from typing import Dict

import numpy as np
from astropy.io import fits

# Change this when the figures would come out differently, so old ones are measured again
VERSION = 2

MAX_STARS = 300
MIN_STARS = 10
MIN_PART_STARS = 5  # in one of the nine parts of a frame
SATURATED = 0.85
FINER = 5
# Signal is compared between frames by their 10th, 25th... brightest star. Clouds and haze dim all of them alike,
# while an average would be over other stars in each frame
RANKS = (10, 25, 50, 100, 200)


def read_brightness(path: Path):
    """The frame's brightness from 0 to 1, and how many original pixels one of its pixels covers.

    A color frame is reduced to half size, because each of its pixels sees one color.
    """
    with warnings.catch_warnings():
        # A cut-off file raises an error when its data is read
        warnings.simplefilter('ignore')
        with fits.open(path, memmap=False) as hdus:
            hdu = next((h for h in hdus if h.data is not None), None)
            if hdu is None:
                raise ValueError('No image in the file')
            data, pattern = hdu.data, str(hdu.header.get('BAYERPAT') or '').strip()
    if data.ndim != 2:
        raise ValueError('Not a single image')
    in_units = data.dtype.kind == 'f' and np.nanmax(data) <= 1
    data = data.astype(np.float32)
    if not in_units:
        data /= 65535
    if not pattern:
        return np.ascontiguousarray(data), 1
    h, w = (n // 2 * 2 for n in data.shape)
    return np.ascontiguousarray((data[0:h:2, 0:w:2] + data[0:h:2, 1:w:2] + data[1:h:2, 0:w:2] + data[1:h:2, 1:w:2]) / 4), 2


def measure(image: np.ndarray, factor: int = 1) -> Dict:
    """Median star figures of an image, over up to MAX_STARS of its brightest unsaturated stars.

    fwhm, hfr, eccentricity, direction and parts are None with fewer than MIN_STARS usable stars.
    Brightness is from 0 to 1, where 1 is the most the file can hold.

    background, noise: the sky, and how much one pixel of it varies
    gradient: difference between the brightest and darkest parts of the sky, relative to the sky
    saturated: stars that are too bright to measure
    direction, alignment: where stars are stretched to (0 to 180 degrees, from right to down), and how much they
        agree on it, from 0 to 1
    parts: [stars, fwhm, eccentricity] in each ninth of the frame by rows, to show tilt
    flux_<n>, snr_<n>: light of the n-th brightest star, and that relative to the noise of the sky under it
    """
    import sep

    background = sep.Background(image, bw=128, bh=128)
    data = image - background.back()
    sep.set_extract_pixstack(5_000_000)  # bright nebulas need more than the default
    stars = sep.extract(data, 5, err=background.globalrms, minarea=9)
    sky = background.back()[::64, ::64]
    result = {'stars': len(stars), 'measured': 0, 'fwhm': None, 'hfr': None, 'eccentricity': None,
              'background': float(background.globalback), 'noise': float(background.globalrms),
              'gradient': float(np.ptp(np.percentile(sky, (2, 98))) / max(background.globalback, 1e-6)),
              'saturated': int((stars['peak'] + background.globalback >= SATURATED).sum()),
              'direction': None, 'alignment': None, 'parts': None}
    result.update({f'{name}_{rank}': None for rank in RANKS for name in ('flux', 'snr')})
    everything = stars

    # Neither saturated nor faint, and not cut off by the edge
    usable = ((stars['peak'] + background.globalback < SATURATED) & (stars['peak'] > 15 * background.globalrms)
              & (stars['flag'] & ~1 == 0))
    stars = stars[usable]
    stars = stars[np.argsort(-stars['flux'])]
    if len(stars) < MIN_STARS:
        return _add_signal(result, data, background, everything, None)

    # Each star is measured in a square big enough for this frame's stars
    radius = int(np.clip(6 * np.median(stars['a'][:100]), 10, 60))
    yy, xx = np.mgrid[-radius:radius + 1, -radius:radius + 1]
    from_middle = np.hypot(xx, yy)
    height, width = image.shape
    positions = np.column_stack([stars['x'], stars['y']])
    figures = []
    for i in range(min(len(stars), 3 * MAX_STARS)):
        x, y = (int(round(p)) for p in positions[i])
        if not (radius <= x < width - radius and radius <= y < height - radius):
            continue
        distances = np.hypot(*(positions - positions[i]).T)
        distances[i] = np.inf
        if distances.min() < radius:
            continue
        figure = _measure_star(data[y - radius:y + radius + 1, x - radius:x + radius + 1], xx, yy, from_middle, radius)
        if figure:
            figures.append((*figure, x / width, y / height))
            if len(figures) == MAX_STARS:
                break

    result['measured'] = len(figures)
    if len(figures) >= MIN_STARS:
        figures = np.array(figures)
        fwhm, hfr, eccentricity = np.median(figures[:, :3], 0)
        # Directions repeat every 180 degrees, so they are averaged at twice the angle
        turn = np.mean(np.exp(2j * figures[:, 3]))
        parts = []
        for row in range(3):
            for column in range(3):
                part = figures[(figures[:, 4] * 3 // 1 == column) & (figures[:, 5] * 3 // 1 == row)]
                parts.append([len(part), *(np.median(part[:, k]) * m for k, m in ((0, factor), (2, 1)))]
                             if len(part) >= MIN_PART_STARS else [len(part), None, None])
        result.update(fwhm=float(fwhm) * factor, hfr=float(hfr) * factor, eccentricity=float(eccentricity),
                      direction=float(np.degrees(np.angle(turn)) / 2 % 180), alignment=float(abs(turn)),
                      parts=[[n, f and round(float(f), 3), e and round(float(e), 3)] for n, f, e in parts])
    return _add_signal(result, data, background, everything, result['fwhm'] / factor if result['fwhm'] else None)


def _add_signal(result, data, background, everything, size):
    """Fill in flux_<n> and snr_<n>. Without a FWHM the size comes from the stars' outlines."""
    import sep

    if not len(everything):
        return result
    size = size or max(2.355 * float(np.median(everything['a'])), 2)
    # The same share of every star's light, whatever its size: a circle that grows with the FWHM
    brightest = everything[np.argsort(-everything['flux'])][:2 * RANKS[-1]]
    flux, _, _ = sep.sum_circle(data, brightest['x'], brightest['y'], 1.5 * size)
    flux = np.sort(flux[np.isfinite(flux)])[::-1]
    sky_noise = background.globalrms * np.sqrt(np.pi) * 1.5 * size
    for rank in RANKS:
        if len(flux) >= rank:
            result[f'flux_{rank}'] = float(flux[rank - 1])
            result[f'snr_{rank}'] = float(flux[rank - 1] / sky_noise)
    return result


@lru_cache(maxsize=None)
def _finer(near):
    """Matrix that interpolates 2 * near + 1 values at FINER times as many places."""
    places = np.arange(2 * near * FINER + 1) / FINER
    left = np.minimum(places.astype(int), 2 * near - 1)
    matrix = np.zeros((len(places), 2 * near + 1))
    rows = np.arange(len(places))
    matrix[rows, left] = 1 - (places - left)
    matrix[rows, left + 1] = places - left
    return matrix


def _measure_star(square, xx, yy, from_middle, radius):
    """(FWHM, HFR, eccentricity, direction in radians) of the star in the middle of a square, or None."""
    square = square - np.median(square[from_middle > radius - 3])
    core = square[radius - 2:radius + 3, radius - 2:radius + 3]
    peak = np.sort(core.ravel())[-3:].mean()
    area = ((square > peak / 2) & (from_middle < radius * 0.8)).sum()
    if area < 4:  # a hot pixel
        return None
    fwhm = 2 * np.sqrt(area / np.pi)
    # Counting whole pixels gives coarse steps, so count again on a finer grid
    near = min(radius, int(np.ceil(1.2 * fwhm)) + 2)
    finer = _finer(near)
    fine = finer @ square[radius - near:radius + near + 1, radius - near:radius + near + 1] @ finer.T
    fwhm = 2 * np.sqrt((fine > peak / 2).sum() / np.pi) / FINER

    # The shape comes from the second moments of the brighter part
    part = np.where((square > peak * 0.2) & (from_middle < max(1.6 * fwhm, 4)), square, 0)
    total = part.sum()
    if total <= 0:
        return None
    u, v = xx - (part * xx).sum() / total, yy - (part * yy).sum() / total
    sxx, syy, sxy = ((part * m).sum() / total for m in (u * u, v * v, u * v))
    mean, spread = (sxx + syy) / 2, np.hypot((sxx - syy) / 2, sxy)
    eccentricity = np.sqrt(max(0, 1 - (mean - spread) / (mean + spread)))

    # Half of the star's light falls within the HFR
    distance = np.hypot(u, v)
    near = distance < 2.5 * fwhm
    order = np.argsort(distance[near])
    light = np.cumsum(square[near][order])
    if light[-1] <= 0:
        return None
    hfr = distance[near][order][np.searchsorted(light, light[-1] / 2)]
    return fwhm, hfr, eccentricity, np.arctan2(2 * sxy, sxx - syy) / 2


def measure_file(path: Path) -> Dict:
    return measure(*read_brightness(path))


def main():
    os.nice(19)
    for line in sys.stdin:
        try:
            answer = measure_file(Path(line.rstrip('\n')))
        except Exception as e:
            answer = {'error': f'{type(e).__name__}: {e}'[:300]}
        print(json.dumps(answer), flush=True)


if __name__ == '__main__':
    main()
