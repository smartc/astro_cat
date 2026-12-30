"""
Clear Sky Charts: cloud, transparency and seeing for each hour of the next nights, and how good that makes them.

The charts are made by Dark Dragons Astronomy, and Attilla Danko created them. They are off until the user
turns them on for a location, and only looked at while somebody has the planner or the overview open. Each chart is kept, and
only asked for again after a while. When SkyDisplay's forecast_verify collects the chart on the same
computer, it is read from there and the website isn't asked.

A chart is read from its picture, and the nights are judged by the same rules as in SkyDisplay
(github.com/smartc/SkyDisplay, firmware/SkyDisplay/forecast.cpp). Change both together.
"""

import hashlib
import io
import json
import logging
import math
import os
import re
import sqlite3
import threading
import time
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Dict, List, NamedTuple, Optional
from zoneinfo import ZoneInfo

import requests
from PIL import Image

from thumbnails import CACHE_DIR

SITE = 'https://cds.darkdragonsastro.com'
FOLDER = CACHE_DIR / 'forecast'
VERSION = 2  # of what is kept. Raise it when that changes, and charts are read again
WAIT = 20 * 60  # seconds before a chart is asked for again. New ones come four times a day
TIMEOUT = 20
MOST_BYTES = 4 << 20
# The database of SkyDisplay's forecast_verify, which collects the chart of one place. It is only read
COLLECTED = Path(os.environ.get('ASTROCAT_FORECAST_DB') or Path(__file__).resolve().parent.parent / 'forecast_verify' / 'forecast_verify.sqlite').expanduser().resolve()
STOPPED = 12 * 3600  # seconds without a new chart there, after which the website is asked
AGENT = 'AstroCat (github.com/smartc/astro_cat)'

MODELS = ('rdps', 'ecmwf', 'hrrr')
GOOD, FAIR, BAD = 2, 1, 0

# Where the rows are in the picture, and the colors of the values from the worst to the best
ROWS = {'rdps': 82, 'ecmwf': 98, 'hrrr': 114, 'transparency': 130, 'seeing': 146, 'darkness': 162}
GRID, FIRST = 131, 134
CLOUD = (0xFAFAFA, 0xE9E9E9, 0xC1C1C1, 0xADEDED, 0x99D9D9, 0x76B6F6, 0x62A2E2, 0x4E8ECE, 0x2666A6, 0x135393, 0x003E7E)
FIVE = (0xF9F9F9, 0xC7C7C7, 0x95D5D5, 0x63A3E3, 0x2C6CAC, 0x003F7F)
TWILIGHT = 0x90  # green of the cells that aren't dark yet
MOONLIT = 0x20

FAIR_CLOUD, FAIR_TRANSPARENCY = 40, 2
MAYBE_RUN, MAYBE_TOTAL = 2, 4  # hours in a row, and good and fair ones together
AGREE_SPREAD, AGREE_SHARE = 3, 0.75

logger = logging.getLogger(__name__)

_lock = threading.Lock()


class Scoring(NamedTuple):
    cloud: float = 20  # percent at most in a good hour
    transparency: int = 3  # at least. 3 is average
    hours: int = 4  # good ones in a row that make a night GO
    alone: int = 3  # hours that one model must see clear to make a night MAYBE when the others don't. 0 is never
    rdps: int = 5  # weights of the models. ECMWF was the closest to what sky sensors saw
    ecmwf: int = 10
    hrrr: int = 5


class ChartError(Exception):
    """The chart can't be shown, with the reason for the user."""


def load_scoring(db_service) -> Scoring:
    return Scoring(**{name: db_service.get_setting(f'forecast.{name}', default) for name, default in Scoring._field_defaults.items()})


def save_scoring(db_service, scoring: Scoring) -> None:
    for name, value in scoring._asdict().items():
        db_service.set_setting(f'forecast.{name}', value)


# ----------------------------------------------------------------------------
# Getting a chart
# ----------------------------------------------------------------------------

def chart_at(latitude: float, longitude: float) -> str:
    """The name of the chart for a position, which is its geohash."""
    letters = '0123456789bcdefghjkmnpqrstuvwxyz'
    bounds, values, code = ([-180.0, 180.0], [-90.0, 90.0]), (longitude, latitude), 0
    for bit in range(25):
        low_high, value = bounds[bit % 2], values[bit % 2]
        middle = sum(low_high) / 2
        upper = value >= middle
        low_high[0 if upper else 1] = middle
        code = code << 1 | upper
    return ''.join(letters[code >> shift & 31] for shift in range(20, -1, -5))


def chart_name(text: str) -> str:
    """The name in what the user typed, which can be the address of the chart."""
    text = text.strip()
    if '/' in text:
        found = re.fullmatch(r'(?:https?://)?(?:cds\.darkdragonsastro\.com|(?:www\.)?cleardarksky\.com)/g/([^/?#]+?)(?:\.html)?(?:[/?#].*)?', text, re.I)
        text = found.group(1) if found else ''
    if not re.fullmatch(r'[A-Za-z0-9_-]{2,40}', text):
        raise ValueError(f"This isn't the name or address of a chart. Addresses look like {SITE}/g/c3nbm.html")
    return text.lower()


def page_of(chart: str) -> str:
    return f'{SITE}/g/{chart}.html'


def _get(address: str, tag: Optional[str] = None) -> requests.Response:
    headers = {'User-Agent': AGENT, **({'If-None-Match': tag} if tag else {})}
    with requests.get(address, headers=headers, timeout=TIMEOUT, stream=True) as answer:
        if answer.status_code == 404:
            raise ChartError('There is no Clear Sky Chart with this name. They cover North America')
        answer.raise_for_status()
        answer._content = answer.raw.read(MOST_BYTES + 1, decode_content=True)
        if len(answer._content) > MOST_BYTES:
            raise ValueError('The answer is too large')
        return answer


def load(chart: str) -> Dict:
    """The chart, as `start` and `hours`. `problem` says why it is an older one, if it is."""
    return _collected(chart) or _from_website(chart)


def _collected(chart: str) -> Optional[Dict]:
    """The newest chart that forecast_verify has, if it is for this place and not too old. The website isn't asked then."""
    if not COLLECTED.is_file():
        return None
    try:
        with closing(sqlite3.connect(f'{COLLECTED.as_uri()}?mode=ro', uri=True, timeout=2)) as db:
            newest = db.execute('SELECT id, fetched_utc, start_utc, lat, lon FROM snapshots ORDER BY fetched_utc DESC, id DESC LIMIT 1').fetchone()
            if not newest or None in newest or chart_at(*newest[3:]) != chart or time.time() - newest[1] > STOPPED:
                return None
            rows = db.execute('SELECT valid_utc, rdps, ecmwf, hrrr, trans, seeing, dark_rgb FROM forecasts WHERE snapshot_id = ? ORDER BY valid_utc', newest[:1]).fetchall()
    except sqlite3.Error as e:
        logger.warning("The charts of forecast_verify can't be read: %s", e)
        return None
    start = newest[2]
    if not rows or [row[0] for row in rows] != [start + i * 3600 for i in range(len(rows))] or any(row[6] is None for row in rows):
        logger.warning("The newest chart of forecast_verify isn't complete")
        return None
    hours = [dict(zip((*MODELS, 'transparency', 'seeing', 'darkness'), row[1:])) for row in rows]
    _mark_nights(hours)
    return {'start': start, 'hours': hours, 'updated': newest[1], 'problem': None}


def _from_website(chart: str) -> Dict:
    path = FOLDER / f'{chart}.json'
    with _lock:
        try:
            kept = json.loads(path.read_text())
        except (OSError, ValueError):
            kept = {}
        if kept.get('version') != VERSION:
            kept = {'version': VERSION}
        if 0 <= time.time() - kept.get('checked', 0) < WAIT:
            if 'hours' not in kept:
                raise ChartError(kept['problem'])
            return kept
        try:
            kept = {**_newest(chart, kept), 'problem': None}
        except ChartError as e:
            kept = {**kept, 'problem': str(e)}
        except (requests.RequestException, OSError, ValueError, SyntaxError) as e:
            kept = {**kept, 'problem': "The Clear Sky Chart couldn't be loaded", 'reason': str(e)}
        # Failures wait too, so that a site with trouble isn't asked again and again
        kept['checked'] = time.time()
        _keep(path, json.dumps(kept).encode())
    if 'hours' not in kept:
        raise ChartError(kept['problem'])
    return kept


def _keep(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_suffix('.part')
    part.write_bytes(data)
    os.replace(part, path)


def _newest(chart: str, kept: Dict) -> Dict:
    answer = _get(f'{SITE}/g/{chart}/chart.gif', kept.get('tag') if 'hours' in kept else None)
    if answer.status_code == 304:
        return kept
    # The website sends the picture again when it is still the same one
    picture = hashlib.sha256(answer.content).hexdigest()
    if 'hours' in kept and picture == kept.get('picture'):
        return kept
    hours = read(answer.content)
    # Only the page has the time of the first hour
    first = re.search(r'map/cloud/\d+\.html\?valid=(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ)', _get(page_of(chart)).text)
    if not first:
        raise ValueError('The page of the chart has no start time')
    start = int(datetime.strptime(first.group(1), '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc).timestamp())
    return {'version': VERSION, 'start': start, 'hours': hours, 'tag': answer.headers.get('ETag'), 'picture': picture, 'updated': time.time()}


# ----------------------------------------------------------------------------
# Reading the picture
# ----------------------------------------------------------------------------

def read(picture: bytes) -> List[Dict]:
    """The values of each hour. Cloud is from 0 for overcast to 10 for clear, the others from 0 to 5, and None is no data."""
    image = Image.open(io.BytesIO(picture), formats=['GIF'])
    width, height = image.size
    if not 600 <= width <= 5000 or not 250 <= height <= 2000:
        raise ValueError(f'The chart has an unexpected size: {width} x {height}')
    pixels = image.convert('RGB').load()

    def color(row, x):
        red, green, blue = pixels[x, ROWS[row]]
        return red << 16 | green << 8 | blue

    # Black lines are between the cells
    starts = [x for x in range(GRID, width - 5) if color('rdps', x) and not color('rdps', x - 1)]
    if len(starts) < 48 or abs(starts[0] - FIRST) > 2 or any(not 12 <= b - a <= 16 for a, b in zip(starts, starts[1:])):
        raise ValueError('The layout of the chart has changed')
    hours = [{**{row: _value(color(row, x + 5), CLOUD if row in MODELS else FIVE) for row in ROWS if row != 'darkness'},
              'darkness': color('darkness', x + 5)} for x in starts]
    _mark_nights(hours)
    return hours


def _value(color: int, key) -> Optional[int]:
    if not color:
        return None
    parts = lambda c: (c >> 16, c >> 8 & 255, c & 255)
    return min(range(len(key)), key=lambda i: sum((a - b) ** 2 for a, b in zip(parts(color), parts(key[i]))))


def _mark_nights(hours: List[Dict]) -> None:
    """Adds `dark` and `moonlit`. The sun is down where there is no red, and the bright cells next to daylight are twilight."""
    down = [not hour['darkness'] >> 16 for hour in hours]
    bright = [(hour['darkness'] >> 8 & 255) >= TWILIGHT for hour in hours]
    dark = down[:]
    for order in (range(len(hours)), range(len(hours) - 1, -1, -1)):
        edge = False  # a night that the chart cuts off has no twilight there
        for i in order:
            if not down[i]:
                edge = True
            elif edge and bright[i]:
                dark[i] = False
            else:
                edge = False
    for hour, is_dark in zip(hours, dark):
        hour['dark'] = is_dark
        hour['moonlit'] = is_dark and (hour['darkness'] >> 8 & 255) >= MOONLIT
        hour['darkness'] = f"#{hour['darkness']:06x}"


# ----------------------------------------------------------------------------
# Judging it
# ----------------------------------------------------------------------------

def _weights(scoring: Scoring) -> Dict[str, int]:
    weights = {model: max(0, getattr(scoring, model)) for model in MODELS}
    return weights if any(weights.values()) else dict.fromkeys(MODELS, 1)


def judge(hour: Dict, scoring: Scoring) -> Dict:
    """`cloud` in percent, how far the models are apart, and the `quality` of the hour. None without data."""
    weights = {model: weight for model, weight in _weights(scoring).items() if weight and hour[model] is not None}
    if not weights:
        return {'cloud': None, 'spread': None, 'quality': None}
    values = [hour[model] for model in weights]
    # A half is rounded up, as in SkyDisplay
    cloud = math.floor(100 - 10 * sum(hour[model] * weight for model, weight in weights.items()) / sum(weights.values()) + 0.5)
    clear = hour['transparency'] or 0
    quality = (GOOD if cloud <= scoring.cloud and clear >= scoring.transparency
               else FAIR if cloud <= FAIR_CLOUD and clear >= FAIR_TRANSPARENCY else BAD)
    return {'cloud': cloud, 'spread': max(values) - min(values), 'quality': quality}


def _longest(flags: List[bool]) -> tuple:
    """(first, number) of the longest stretch that is true, and the first of them."""
    best, first = (0, 0), None
    for i, flag in enumerate([*flags, False]):
        if flag and first is None:
            first = i
        elif not flag and first is not None:
            if i - first > best[1]:
                best = (first, i - first)
            first = None
    return best


def rate(hours: List[Dict], scoring: Scoring) -> Dict:
    """GO, MAYBE or NO for the hours of a night. `clear` is the first and number of the hours that are clear."""
    judged = [judge(hour, scoring) for hour in hours]
    known = [j for j in judged if j['quality'] is not None]
    first, run = _longest([j['quality'] == GOOD for j in judged])
    promising = sum(j['quality'] != BAD for j in known)
    word = 'GO' if run >= scoring.hours else 'MAYBE' if run >= MAYBE_RUN or promising >= MAYBE_TOTAL else 'NO'
    result = {'word': word, 'clear': [first, run] if run >= MAYBE_RUN else None, 'model': None,
              'agree': bool(known) and sum(j['spread'] <= AGREE_SPREAD for j in known) / len(known) >= AGREE_SHARE}
    if word == 'NO' and scoring.alone > 0:
        # One model can still see a clear night. One that weighs less must see more hours of it
        weights, found = _weights(scoring), None
        for model, weight in weights.items():
            if not weight:
                continue
            needed = math.ceil(scoring.alone * max(weights.values()) / weight)
            # Too cloudy for transparency is what the Canadian model says, and not haze
            first, run = _longest([hour[model] is not None and 100 - hour[model] * 10 <= scoring.cloud
                                   and (not hour['transparency'] or hour['transparency'] >= scoring.transparency) for hour in hours])
            if run >= needed and (not found or run / needed > found[0]):
                found = run / needed, model, first, run
        if found:
            result.update(word='MAYBE', clear=[found[2], found[3]], model=found[1].upper(), agree=False)
    return result


def _now(hours: List[Dict], i: int, scoring: Scoring) -> Optional[Dict]:
    """CLEAR, FAIR or NO for this hour, or DAY with the `next` dark hour. None outside the chart."""
    if not 0 <= i < len(hours):
        return None
    hour, judged = hours[i], judge(hours[i], scoring)
    if not hour['dark']:
        return {'word': 'DAY', 'cloud': judged['cloud'], 'next': next((k for k in range(i, len(hours)) if hours[k]['dark']), None)}
    if judged['quality'] is None:
        return None
    return {'word': ('NO', 'FAIR', 'CLEAR')[judged['quality']], 'cloud': judged['cloud'], 'transparency': hour['transparency']}


def show(chart: Dict, scoring: Scoring, zone: ZoneInfo) -> Dict:
    """The hours and the nights that aren't over, with times by the clock at the site."""
    at = lambda i: datetime.fromtimestamp(chart['start'] + i * 3600, zone)
    hours = chart['hours']
    nights, first = [], None
    for i in range(len(hours) + 1):
        dark = i < len(hours) and hours[i]['dark']
        if dark and first is None:
            first = i
        elif not dark and first is not None:
            if at(i).timestamp() > time.time():
                rated = rate(hours[first:i], scoring)
                clear = rated['clear'] and [at(first + rated['clear'][0]).isoformat(), at(first + sum(rated['clear'])).isoformat()]
                nights.append({**rated, 'clear': clear, 'hours': i - first, 'date': (at(first) - timedelta(hours=12)).date().isoformat(),
                               'dark': [at(first).isoformat(), at(i).isoformat()], 'partial': first == 0 or i == len(hours)})
            first = None
    now = _now(hours, round((time.time() - chart['start']) / 3600), scoring)
    if now and now.get('next') is not None:
        now['next'] = at(now['next']).isoformat()
    return {'now': now, 'hours': [{'time': at(i).isoformat(), **hour, **judge(hour, scoring)} for i, hour in enumerate(hours)], 'nights': nights,
            'today': datetime.now(zone).date().isoformat(), 'updated': datetime.fromtimestamp(chart['updated'], zone).isoformat(),
            'problem': chart['problem']}
