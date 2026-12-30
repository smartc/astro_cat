"""
When a target can be imaged: hours for each night of a year, and one night in detail.

A night is named after the date on which it starts, and runs from noon to noon
by the mean sun at the site. Altitudes leave out refraction, which is less than
0.1 degrees above 10 degrees.
"""

import math
import threading
from collections import Counter
from datetime import date, datetime, timedelta
from functools import lru_cache
from typing import Dict, List, NamedTuple, Optional
from zoneinfo import ZoneInfo

import erfa
import numpy as np

from models import FitsFile

STEP = 5  # minutes
STEPS = 24 * 60 // STEP  # in one night
NIGHTS = 365
TWILIGHTS = {'civil': -6, 'nautical': -12, 'astronomical': -18}  # the sun's altitude when it is dark enough
SUNSET = -0.833
CLOCK = 69.2 / 86400  # days between universal time and the time that the positions are for
MJD_1970 = 40587
EARTH_RADIUS = 6378.137 / 149597870.7  # in the unit of the moon's distance
HALF_MONTH = 29.53 / 2  # days from new to full moon

_lock = threading.Lock()


class Site(NamedTuple):
    latitude: float
    longitude: float  # east is positive
    horizon: tuple = ()  # pairs of azimuth and altitude, from horizons.around(). Without them, nothing is in the way
    offset: float = 0  # degrees that a target must be above the horizon
    with_lowest: bool = True  # the lowest altitude counts as well as the horizon


class Limits(NamedTuple):
    altitude: float = 30  # degrees
    twilight: str = 'astronomical'
    hours: float = 2  # for a night to be worth it
    # The moon must be this far away when it is full, and half as far this many days before and after.
    # Target Scheduler in N.I.N.A. has the same two figures
    moon_distance: float = 60
    moon_width: float = 7


def load_limits(db_service) -> Limits:
    return Limits(**{name: type(default)(db_service.get_setting(f'planner.{name}', default))
                     for name, default in Limits._field_defaults.items()})


def save_limits(db_service, limits: Limits) -> None:
    for name, value in limits._asdict().items():
        db_service.set_setting(f'planner.{name}', value)


def find_site(db) -> Optional[Site]:
    """Where most of the latest light frames were taken, from their headers."""
    rows = db.query(FitsFile.latitude, FitsFile.longitude).filter(
        FitsFile.frame_type == 'LIGHT', FitsFile.latitude.isnot(None), FitsFile.longitude.isnot(None)
    ).order_by(FitsFile.obs_timestamp.desc()).limit(200).all()
    places = Counter((round(float(lat), 2), round(float(lon), 2)) for lat, lon in rows)
    # Zero and zero is what programs write when no place was set
    places.pop((0.0, 0.0), None)
    return Site(*places.most_common(1)[0][0]) if places else None


@lru_cache(maxsize=8)
def time_zone(site: Site) -> str:
    try:
        from timezonefinder import TimezoneFinder
        return TimezoneFinder().timezone_at(lat=site.latitude, lng=site.longitude) or 'UTC'
    except ImportError:
        return 'UTC'


def current_night(site: Site) -> date:
    """The night to start with: today's date at the site."""
    return datetime.now(ZoneInfo(time_zone(site))).date()


# ----------------------------------------------------------------------------
# Positions
# ----------------------------------------------------------------------------

class Sky(NamedTuple):
    """The site's sky from a date on, for each step of each night."""
    start: date
    mjd: np.ndarray  # universal time
    turn: np.ndarray  # sidereal time at the site, in radians
    to_date: np.ndarray  # matrix from J2000 to the equator of the middle of this time
    sun_altitude: np.ndarray
    moon: np.ndarray  # direction, as x, y and z
    moon_altitude: np.ndarray
    moon_from_sun: np.ndarray  # degrees


def _unit(vectors: np.ndarray) -> np.ndarray:
    return vectors / np.linalg.norm(vectors, axis=-1, keepdims=True)


def _altitude(vectors, turn, site: Site) -> np.ndarray:
    """In degrees, for directions on the equator of the date."""
    up = _up(turn, site)
    return np.degrees(np.arcsin(np.clip(np.sum(vectors * up, axis=-1), -1, 1)))


def _up(turn, site: Site) -> np.ndarray:
    latitude = math.radians(site.latitude)
    return np.stack([math.cos(latitude) * np.cos(turn), math.cos(latitude) * np.sin(turn),
                     np.full_like(turn, math.sin(latitude))], axis=-1)


def _azimuth(vectors, turn, site: Site) -> np.ndarray:
    """In degrees from north through east, for directions on the equator of the date.

    For several directions there is a row for each of them.
    """
    latitude = math.radians(site.latitude)
    east = np.stack([-np.sin(turn), np.cos(turn), np.zeros_like(turn)])
    north = np.stack([-math.sin(latitude) * np.cos(turn), -math.sin(latitude) * np.sin(turn), np.full_like(turn, math.cos(latitude))])
    return np.degrees(np.arctan2(vectors @ east, vectors @ north)) % 360


def _horizon(azimuth: np.ndarray, site: Site) -> np.ndarray:
    return np.interp(azimuth, *zip(*site.horizon))


def lowest(vectors, turn, site: Site, limits: Limits):
    """The altitude that is needed: the lowest one that the user wants, above what is in the way there, or both."""
    if not site.horizon:
        return limits.altitude
    return np.maximum(limits.altitude if site.with_lowest else 0, _horizon(_azimuth(vectors, turn, site), site) + site.offset)


def sky(site: Site, start: date) -> Sky:
    # Two requests at once would otherwise both work out the same year
    with _lock:
        return _year(Site(site.latitude, site.longitude), start)


@lru_cache(maxsize=4)
def _year(site: Site, start: date) -> Sky:
    return _sky(site, start, NIGHTS)


def _sky(site: Site, start: date, nights: int) -> Sky:
    noon = (start - date(1970, 1, 1)).days + MJD_1970 + 0.5 - site.longitude / 360
    noon = round(noon * STEPS) / STEPS  # so that the clock shows round times
    mjd = noon + np.arange(nights * STEPS) / STEPS
    turn = erfa.gst06a(erfa.DJM0, mjd[::STEPS], erfa.DJM0, mjd[::STEPS] + CLOCK)
    # It runs evenly within a night
    turn = np.repeat(turn, STEPS) + np.tile(np.arange(STEPS) / STEPS, nights) * 2 * np.pi * 1.00273790935 + math.radians(site.longitude)

    # The sun and moon move little in an hour, so the steps between are filled in
    hourly = noon + np.arange(nights * 24 + 1) / 24
    to_date = erfa.pnm06a(erfa.DJM0, noon + nights / 2)
    fill = lambda v: np.stack([np.interp(mjd, hourly, axis) for axis in (v @ to_date.T).T], axis=-1)
    earth, _ = erfa.epv00(erfa.DJM0, hourly + CLOCK)
    sun = fill(-earth['p'])
    moon = fill(erfa.moon98(erfa.DJM0, hourly + CLOCK)['p'])
    # It is close enough to look different from here than from the middle of the Earth
    moon = _unit(moon - EARTH_RADIUS * _up(turn, site))
    sun = _unit(sun)
    apart = np.degrees(np.arccos(np.clip(np.sum(sun * moon, axis=-1), -1, 1)))
    return Sky(start, mjd, turn, to_date, _altitude(sun, turn, site), moon, _altitude(moon, turn, site), apart)


class Track(NamedTuple):
    altitude: np.ndarray
    lowest: np.ndarray  # altitude that is needed in this direction. One number without a horizon
    moon_distance: np.ndarray  # degrees
    dark: np.ndarray
    clear: np.ndarray  # dark, high enough and without the moon
    moonlit: np.ndarray  # dark and high enough, but too close to the moon


def track(s: Sky, site: Site, ra: float, dec: float, limits: Limits, steps=slice(None)) -> Track:
    target = s.to_date @ erfa.s2c(math.radians(ra), math.radians(dec))
    altitude = _altitude(target, s.turn[steps], site)
    distance = np.degrees(np.arccos(np.clip(s.moon[steps] @ target, -1, 1)))
    from_full = (180 - s.moon_from_sun[steps]) / 180 * HALF_MONTH
    needed = limits.moon_distance / (1 + (from_full / limits.moon_width) ** 2)
    dark = s.sun_altitude[steps] < TWILIGHTS[limits.twilight]
    needed_altitude = lowest(target, s.turn[steps], site, limits)
    possible = dark & (altitude >= needed_altitude)
    moon_ok = (s.moon_altitude[steps] < 0) | (distance >= needed)
    return Track(altitude, needed_altitude, distance, dark, possible & moon_ok, possible & ~moon_ok)


def _lit(moon_from_sun) -> np.ndarray:
    """How much of the moon is lit, in percent."""
    return (1 - np.cos(np.radians(moon_from_sun))) * 50


# ----------------------------------------------------------------------------
# A year and a night
# ----------------------------------------------------------------------------

def season(site: Site, ra: float, dec: float, start: date, limits: Limits) -> Dict:
    """Hours of each night, and when the target is in season."""
    s = sky(site, start)
    t = track(s, site, ra, dec, limits)
    nightly = lambda values: values.reshape(NIGHTS, STEPS)
    hours = lambda mask: nightly(mask).sum(axis=1) * STEP / 60
    clear, moonlit, dark = hours(t.clear), hours(t.moonlit), hours(t.dark)
    highest = np.where(dark > 0, nightly(np.where(t.dark, t.altitude, -90)).max(axis=1), np.nan)
    middle = STEPS // 2  # midnight by the mean sun
    lit = _lit(nightly(s.moon_from_sun)[:, middle])
    day = lambda i: (start + timedelta(days=int(i))).isoformat()
    return {
        'start': start.isoformat(),
        'nights': [{
            'date': day(i), 'clear': round(float(clear[i]), 2), 'moonlit': round(float(moonlit[i]), 2),
            'dark': round(float(dark[i]), 2), 'highest': None if np.isnan(highest[i]) else round(float(highest[i])),
            'moon': round(float(lit[i])),
        } for i in range(NIGHTS)],
        'season': in_season(clear + moonlit, limits, start),
        'good_nights': int(((clear >= limits.hours) & (clear > 0)).sum()),
        # The highest it ever gets, to explain an empty year
        'highest': round(90 - abs(site.latitude - dec), 1),
    }


def possible_hours(site: Site, ra: float, dec: float, start: date, limits: Limits) -> np.ndarray:
    """Hours of each night of a year, without looking at the moon."""
    t = track(sky(site, start), site, ra, dec, limits)
    return (t.clear | t.moonlit).reshape(NIGHTS, STEPS).sum(axis=1) * STEP / 60


def in_season(possible: np.ndarray, limits: Limits, start: date) -> Optional[Dict]:
    """The nights around the best one that have enough hours, apart from the moon.

    Seasons repeat each year, so one that is under way continues at the end of the year.
    Its first night is then later than its last one.
    """
    day = lambda i: (start + timedelta(days=int(i))).isoformat()
    enough = (possible >= limits.hours) & (possible > 0)
    if not enough.any():
        return None
    # Several nights can share the most hours, and the best is in the middle of them
    top = np.flatnonzero(possible >= possible.max() - 0.01)
    # Turned so that the year begins with a night that isn't one of them
    turn = next((i for i in range(NIGHTS) if i not in set(top.tolist())), 0)
    turned = np.sort((top - turn) % NIGHTS)
    longest = max(np.split(turned, np.flatnonzero(np.diff(turned) > 7) + 1), key=len)
    best = int(longest[len(longest) // 2] + turn) % NIGHTS
    result = {'best': day(best), 'hours': round(float(possible[best]), 1), 'all_year': bool(enough.all())}
    if not result['all_year']:
        first = last = best
        while enough[first - 1]:  # -1 is the last night of the year
            first = (first - 1) % NIGHTS
        while enough[(last + 1) % NIGHTS]:
            last = (last + 1) % NIGHTS
        result.update(first=day(first), last=day(last))
    return result


def night(site: Site, ra: float, dec: float, when: date, start: date, limits: Limits) -> Dict:
    """Altitudes from sunset to sunrise, and the times when the target can be imaged."""
    index = (when - start).days
    if 0 <= index < NIGHTS:
        s = sky(site, start)
    else:
        s, index = _sky(site, when, 1), 0
    steps = slice(index * STEPS, (index + 1) * STEPS)
    t = track(s, site, ra, dec, limits, steps)
    mjd, sun, moon = s.mjd[steps], s.sun_altitude[steps], s.moon_altitude[steps]
    zone = ZoneInfo(time_zone(site))
    time = lambda i: _time(mjd[i], zone)
    spans = lambda mask: [[time(a), _time(mjd[b] + STEP / 1440, zone)] for a, b in _runs(mask)]

    up = np.flatnonzero(sun < SUNSET)
    shown = slice(up[0], up[-1] + 1) if len(up) else slice(0, 0)
    dark = np.flatnonzero(t.dark)
    # The moon's distance matters while the target is imaged
    use = np.flatnonzero(t.clear | t.moonlit)
    middle = int(use[len(use) // 2]) if len(use) else STEPS // 2
    top = int(dark[np.argmax(t.altitude[dark])]) if len(dark) else None
    azimuth = _azimuth(s.to_date @ erfa.s2c(math.radians(ra), math.radians(dec)), s.turn[steps][shown], site)
    tenths = lambda values: np.round(values, 1).tolist()
    return {
        'date': when.isoformat(),
        'times': [time(i) for i in range(*shown.indices(STEPS))],
        'target': tenths(t.altitude[shown]),
        'azimuth': tenths(azimuth),
        # What is in the way where the target is, and the altitude it needs there
        'horizon': tenths(_horizon(azimuth, site)) if site.horizon else None,
        'lowest': tenths(t.lowest[shown]) if site.horizon else None,
        'moon': tenths(moon[shown]),
        'twilight': {name: spans(sun < altitude) for name, altitude in TWILIGHTS.items()},
        'dark': spans(t.dark), 'clear': spans(t.clear), 'moonlit': spans(t.moonlit),
        'clear_hours': round(float(t.clear.sum()) * STEP / 60, 2),
        'moonlit_hours': round(float(t.moonlit.sum()) * STEP / 60, 2),
        'highest': {'time': time(top), 'altitude': round(float(t.altitude[top]))} if top is not None else None,
        'moon_lit': round(float(_lit(s.moon_from_sun[steps][middle]))),
        'moon_distance': round(float(t.moon_distance[middle])),
        'moon_up': spans((moon > SUNSET) & (sun < SUNSET)),
    }


def tonight(site: Site, now: Optional[datetime] = None) -> Dict:
    """The sun and the moon in the night that is under way or comes next. What doesn't happen in it is None."""
    zone = ZoneInfo(time_zone(site))
    now = now or datetime.now(zone)
    mjd_now = now.timestamp() / 86400 + MJD_1970
    first = (now.astimezone(zone) - timedelta(hours=12)).date()
    for when in (first, first + timedelta(days=1)):
        s = _sky(site, when, 2)  # the moon can set after noon
        one = slice(0, STEPS)
        down, up = _crossings(s.mjd[one], s.sun_altitude[one], SUNSET)
        if not up or up[-1] > mjd_now:  # its sunrise is still to come
            break
    time = lambda mjd: _time(round(mjd * 1440) / 1440, zone)
    dark = {}
    for name, altitude in TWILIGHTS.items():
        dusk, dawn = _crossings(s.mjd[one], s.sun_altitude[one], altitude)
        dark[name] = [time(dusk[0]), time(dawn[-1])] if dusk and dawn else None
    sets, rises = _crossings(s.mjd, s.moon_altitude, SUNSET)
    evening = down[0] if down else s.mjd[STEPS // 2]
    after = lambda times: next((time(t) for t in times if t > evening), None)
    middle = STEPS // 2
    apart = float(s.moon_from_sun[middle])
    waxing = bool(s.moon_from_sun[middle + STEPS] > s.moon_from_sun[middle])  # a day later
    return {'date': when.isoformat(), 'sunset': time(down[0]) if down else None, 'sunrise': time(up[-1]) if up else None, 'dark': dark,
            'moon': {'lit': round(float(_lit(apart))), 'waxing': waxing, 'name': _phase(apart, waxing), 'rise': after(rises), 'set': after(sets)}}


def _phase(apart: float, waxing: bool) -> str:
    """Name for how many degrees the moon is from the sun."""
    if apart < 10:
        return 'New moon'
    if apart > 170:
        return 'Full moon'
    if 84 <= apart <= 96:
        return 'First quarter' if waxing else 'Last quarter'
    return f"{'Waxing' if waxing else 'Waning'} {'crescent' if apart < 90 else 'gibbous'}"


def _crossings(mjd: np.ndarray, altitude: np.ndarray, level: float) -> tuple:
    """(times when it goes below this altitude, times when it comes above it)."""
    above = altitude >= level
    result = []
    for before in (True, False):
        i = np.flatnonzero((above[:-1] == before) & (above[1:] != before))
        share = (level - altitude[i]) / (altitude[i + 1] - altitude[i])
        result.append((mjd[i] + share * (mjd[i + 1] - mjd[i])).tolist())
    return tuple(result)


def _runs(mask: np.ndarray) -> List[tuple]:
    """The first and last index of each stretch that is true."""
    edges = np.diff(np.concatenate([[0], mask.astype(int), [0]]))
    return list(zip(np.flatnonzero(edges == 1).tolist(), (np.flatnonzero(edges == -1) - 1).tolist()))


def _time(mjd: float, zone: ZoneInfo) -> str:
    """By the clock at the site. Browsers can have older rules for time zones."""
    return datetime.fromtimestamp(round((mjd - MJD_1970) * 86400), zone).isoformat()
