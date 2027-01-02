"""
Projects of Target Scheduler, a plugin of N.I.N.A., on the computers at the telescopes.

Its API only reads, and answers only while N.I.N.A. runs with it turned on in the preferences of
the profile in use. The last answers are kept, so the projects can be seen when a computer is off.
N.I.N.A.'s horizon is from another plugin, the Advanced API, and is that of the profile in use.
"""

import json
import logging
import math
import re
import threading
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from functools import lru_cache
from typing import Dict, List, NamedTuple, Optional, Tuple

import requests
from sqlalchemy import func

import horizons
import planner
from models import Camera, FitsFile, SchedulerComputer, Telescope

logger = logging.getLogger(__name__)

PORT, HORIZON_PORT = 8188, 1888
TIMEOUT = (3, 25)  # seconds to connect and to answer. The plan for the night takes a few
ON_SETTING = 'scheduler.enabled'  # off until the user turns it on, as not everyone has Target Scheduler
WATCH_SETTING, WATCH_MINUTES = 'scheduler.minutes', 5  # between two readings in the background. 0 turns it off
PLAN_MINUTES = 30  # between two plans for the night there, which are more work for the computer at the telescope
OFFLINE = "It doesn't answer. N.I.N.A. may be closed, or Target Scheduler's API is turned off."
PACE_DAYS = 120  # that the average pace is from
GEAR_DAYS = 365  # with frames that choose between telescopes of the same name
NOT_UNDERSTOOD = "AstroCat doesn't understand the answer of Target Scheduler. It may be a version that AstroCat doesn't know yet."
STRANGE = (ValueError, KeyError, TypeError, AttributeError, IndexError)  # from answers that aren't as expected
CLOSING = 30  # days before the end of a season
DIFFERENT = 5  # degrees between two horizons that matter
SIDES = ('north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest')


class Unreachable(Exception):
    """With the reason, for the user."""


# ----------------------------------------------------------------------------
# Reading a computer
# ----------------------------------------------------------------------------

def _check(profiles: List[dict]) -> None:
    """Raises an error for an answer that the page couldn't show, so that it doesn't replace a good one."""
    for profile in profiles:
        for project in profile['projects']:
            _project(project, profile, SchedulerComputer(name='', offset_low=0, offset_high=90), None, None, None, date.today())


COUNTS = {'Acquired', 'Accepted', 'Ungraded'}


def _wanted(part):
    """What the plan for the night depends on, without the counts that change with each frame."""
    if isinstance(part, dict):
        return {name: _wanted(value) for name, value in part.items() if name not in COUNTS}
    return [_wanted(p) for p in part] if isinstance(part, list) else part


def read(address: str, port: Optional[int] = None, horizon_port: Optional[int] = None, planned_for: Optional[list] = None) -> dict:
    """Everything that its Target Scheduler has. Raises Unreachable.

    Without the plan for the night if the profiles are still as in planned_for, which it was made for.
    """
    def get(path: str):
        answer = session.get(f'http://{address}:{port or PORT}/ts/v0/{path}', timeout=TIMEOUT)
        answer.raise_for_status()
        return answer.json()

    with requests.Session() as session:
        try:
            profiles = [{'id': p['Id'], 'name': p['Name'], 'in_use': p['Active'], 'projects': get(f"profiles/{p['Id']}/projects")}
                        for p in get('profiles')]
            for profile in profiles:
                for project in profile['projects']:
                    project['Targets'] = get(f"projects/{project['Id']}/targets")
            _check(profiles)
        except requests.ConnectionError:
            raise Unreachable(OFFLINE) from None
        except requests.Timeout:
            raise Unreachable("It took too long to answer.") from None
        except requests.HTTPError as e:
            raise Unreachable(f"Target Scheduler answered with the error {e.response.status_code}.") from None
        except (requests.RequestException, *STRANGE) as e:
            logger.warning("Target Scheduler's answer wasn't understood: %r", e)
            raise Unreachable(NOT_UNDERSTOOD) from None
        # The rest is useful without these
        with_plan = planned_for is None or _wanted(profiles) != _wanted(planned_for)
        preview = None
        if with_plan:
            try:
                preview = next((get(f"profiles/{p['id']}/preview") for p in profiles if p['in_use']), [])
                _tonight(preview)
            except (requests.RequestException, *STRANGE):
                preview = None
        try:
            answer = session.get(f'http://{address}:{horizon_port or HORIZON_PORT}/v2/api/profile/horizon', timeout=TIMEOUT).json()['Response']
            horizon = sorted(zip(answer['Azimuths'], answer['Altitudes']))
            horizon = horizon if len(horizon) > 1 else None
        except (requests.RequestException, ValueError, KeyError, TypeError):
            horizon = None
    answer = {'profiles': profiles, 'horizon': horizon}
    if with_plan:
        # A plan that couldn't be read is asked for again the next time
        answer.update(preview=preview, planned_at='' if preview is None else datetime.utcnow().isoformat())
    return answer


_reading = threading.Lock()


def refresh(db, every_plan: bool = True) -> None:
    """Reads all computers at the same time. One that doesn't answer keeps what it had.

    If they're being read already, this only waits for it. Without every_plan, the plans for the
    night are only asked for again when they're old, or when something else than the counts changed.
    """
    alone = _reading.acquire(blocking=False)
    if not alone:
        _reading.acquire()
    try:
        if alone:
            _refresh(db, every_plan)
    finally:
        _reading.release()


def _refresh(db, every_plan: bool) -> None:
    def one(computer: tuple):
        number, *where = computer
        try:
            return read(*where, planned_for=planned.get(number))
        except Unreachable as e:
            return str(e)

    computers = db.query(SchedulerComputer).all()
    if not computers:
        return
    places = [(c.id, c.address, c.port, c.horizon_port) for c in computers]
    old = (datetime.utcnow() - timedelta(minutes=PLAN_MINUTES)).isoformat()
    planned = {}
    for c in computers:
        reading = json.loads(c.reading) if c.reading and not c.error and not every_plan else {}
        if reading.get('planned_at', '') >= old:
            planned[c.id] = reading['profiles']
    db.rollback()  # no transaction while waiting for them
    with ThreadPoolExecutor(len(places)) as pool:
        answers = dict(zip(places, pool.map(one, places)))
    for c in db.query(SchedulerComputer):
        answer = answers.get((c.id, c.address, c.port, c.horizon_port))  # not if it was changed meanwhile
        if isinstance(answer, str):
            if c.error != answer:
                logger.info(f"{c.name} can't be read: {answer}")
                c.error = answer
        elif answer:
            if c.error or not c.read_at:
                logger.info(f"{c.name} is online")
            # Without its horizon or a new plan, the last one is still the best to use
            before = json.loads(c.reading) if c.reading else {'horizon': None}
            answer['horizon'] = answer['horizon'] or before['horizon']
            c.reading, c.read_at, c.error = json.dumps({**before, **answer}), datetime.utcnow(), None
            if c.unused:
                c.unused = json.dumps(_still_there(unused_plans(c), answer['profiles']))
    db.commit()  # writes nothing for a computer that is still off


class Watcher:
    """Reads the computers every few minutes. They are off most of the time, which costs one try each."""

    def __init__(self, db_manager, db_service):
        self.db_manager, self.db_service = db_manager, db_service
        self._stopped = threading.Event()

    def start(self) -> None:
        threading.Thread(target=self._run, name='target-scheduler', daemon=True).start()

    def stop(self) -> None:
        self._stopped.set()

    def _run(self) -> None:
        waited = math.inf
        while not self._stopped.wait(30):  # so that a new setting counts soon
            waited += 0.5
            try:
                minutes = watch_minutes(self.db_service)
                if not minutes or not is_on(self.db_service):
                    waited = math.inf  # it reads them soon after it's turned on
                    continue
                if waited < minutes:
                    continue
                waited = 0
                db = self.db_manager.get_session()
                try:
                    refresh(db, every_plan=False)
                finally:
                    db.close()
            except Exception as e:
                logger.error(f"The computers with Target Scheduler couldn't be read: {e}")


def is_on(db_service) -> bool:
    return bool(db_service.get_setting(ON_SETTING, False))


def watch_minutes(db_service) -> int:
    return int(db_service.get_setting(WATCH_SETTING, WATCH_MINUTES))


# ----------------------------------------------------------------------------
# The pace of a computer, from its light frames
# ----------------------------------------------------------------------------

class Pace(NamedTuple):
    week: float  # hours in an average week
    night: float  # hours in a night with frames


class Light(NamedTuple):
    """The light frames of a night."""
    camera: str
    telescope: str
    seconds: float
    night: str
    frames: int = 1


def _lights(db, today: date) -> List[Light]:
    since = (today - timedelta(days=GEAR_DAYS)).isoformat()
    night = func.substr(FitsFile.obs_date, 1, 10)
    rows = db.query(FitsFile.camera, FitsFile.telescope, func.sum(FitsFile.exposure), night, func.count()).filter(
        FitsFile.frame_type == 'LIGHT', FitsFile.obs_date >= since).group_by(FitsFile.camera, FitsFile.telescope, night)
    return [Light(camera, telescope, float(seconds or 0), day, count) for camera, telescope, seconds, day, count in rows]


def _named(text: str, names: List[str]) -> List[str]:
    """The equipment that a profile is named after: "RC8" is ORION_RC8. There are several if they fit equally well."""
    words = lambda name: [w for w in re.split(r'[^a-z0-9]+', name.lower()) if len(w) > 1]
    said = words(text)
    alike = lambda a, b: a == b or min(len(a), len(b)) > 3 and (a.startswith(b) or b.startswith(a))
    fits = {name: sum(len(w) for w in words(name) if any(alike(w, s) for s in said)) for name in names}
    best = max(fits.values(), default=0)
    return sorted(name for name, fit in fits.items() if best and fit == best)


def gear(profile: dict, equipment: Tuple[List[str], List[str]], lights: List[Light], chosen=(None, None)) -> Optional[tuple]:
    """The camera and telescope of a profile, as AstroCat calls them: the ones chosen here, or else those in its name.

    Recent frames only choose between names that fit equally well, such as a telescope with and without its reducer.
    """
    cameras, telescopes = ([own] if own in names else _named(profile['name'], names) for own, names in zip(chosen, equipment))
    used = Counter()
    for f in lights:
        if f.camera in cameras and f.telescope in telescopes:
            used[f.camera, f.telescope] += f.frames
    return used.most_common(1)[0][0] if used else (cameras[0], telescopes[0]) if cameras and telescopes else None


def _equipment(db) -> Tuple[List[str], List[str]]:
    return [n for n, in db.query(Camera.name).order_by(Camera.name)], [n for n, in db.query(Telescope.name).order_by(Telescope.name)]


def chosen_gear(computer: SchedulerComputer) -> Dict[str, list]:
    return json.loads(computer.gear or '{}')


def profiles(db) -> Dict[int, List[dict]]:
    """The profiles of each computer with their gear, for the Configuration page."""
    equipment, lights = _equipment(db), _lights(db, date.today())
    found = {}
    for c in db.query(SchedulerComputer):
        own = chosen_gear(c)
        found[c.id] = []
        for p in json.loads(c.reading)['profiles'] if c.reading else []:
            named, used = gear(p, equipment, lights) or (None, None), gear(p, equipment, lights, own.get(p['id'], (None, None))) or (None, None)
            chosen = own.get(p['id'], [None, None])
            found[c.id].append({'id': p['id'], 'name': p['name'], 'chosen': {'camera': chosen[0], 'telescope': chosen[1]},
                                'named': {'camera': named[0], 'telescope': named[1]}, 'used': {'camera': used[0], 'telescope': used[1]}})
    return found


def pace(rigs: set, lights: List[Light], today: date) -> Optional[Pace]:
    since = (today - timedelta(days=PACE_DAYS)).isoformat()
    nights = Counter()
    for f in lights:
        if (f.camera, f.telescope) in rigs and f.night >= since:
            nights[f.night] += f.seconds / 3600
    total = sum(nights.values())
    return Pace(total / PACE_DAYS * 7, total / len(nights)) if total else None


# ----------------------------------------------------------------------------
# Horizons
# ----------------------------------------------------------------------------

def _altitude(points, azimuth: float) -> float:
    """Just past this azimuth, as two points can share one."""
    for (a, low), (b, high) in zip(points, points[1:]):
        if a <= azimuth < b:
            return low + (high - low) * (azimuth - a) / (b - a)
    return points[-1][1]


def compare(theirs, ours) -> Optional[dict]:
    """Where N.I.N.A.'s horizon is most different from the one here, if it is.

    It's minor when it only differs in narrow stretches, such as beside a wall.
    """
    theirs, ours = horizons.around(tuple(map(tuple, theirs))), horizons.around(tuple(map(tuple, ours)))
    apart = [(a, _altitude(theirs, a), _altitude(ours, a)) for a in range(360)]
    far = [(a, t, o) for a, t, o in apart if abs(t - o) > DIFFERENT]
    wide = [(a, t, o) for a, t, o in far if all(abs(apart[(a + n) % 360][1] - apart[(a + n) % 360][2]) > DIFFERENT for n in (-4, 4))]
    if len(far) < 3:
        return None
    a, t, o = max(wide or far, key=lambda p: abs(p[1] - p[2]))
    return {'azimuth': a, 'side': SIDES[round(a / 45) % 8], 'theirs': round(t), 'ours': round(o), 'degrees': len(wide or far), 'minor': not wide}


def only_walls(theirs, ours) -> bool:
    """Whether N.I.N.A. has the same points, and only turned the walls into slopes.

    Of two points with the same azimuth it keeps the last one.
    """
    theirs, read = horizons.around(tuple(map(tuple, theirs))), horizons.around(tuple(sorted(dict(ours).items())))
    return all(abs(_altitude(theirs, a) - _altitude(read, a)) < 0.5 for a in range(360))


# ----------------------------------------------------------------------------
# What is left, and whether it can be done
# ----------------------------------------------------------------------------

def _name_of(e: dict) -> list:
    """What tells the exposure plans of a target apart, as they have no ID in the API."""
    return [e['TemplateName'], e['FilterName'], e['Exposure']]


def unused_plans(computer: SchedulerComputer) -> Dict[str, list]:
    """The exposure plans that don't count. The API doesn't say which are turned off, so they're marked here."""
    return json.loads(computer.unused or '{}')


def _still_there(unused: Dict[str, list], profiles: List[dict]) -> Dict[str, list]:
    """Without the ones that were removed, so that a new plan like it counts."""
    there = {t.get('Id'): [_name_of(e) for e in t['ExposurePlan']] for f in profiles for p in f['projects'] for t in p['Targets']}
    left = {target: [name for name in names if name in there.get(target, [])] for target, names in unused.items()}
    return {target: names for target, names in left.items() if names}


def use_plan(computer: SchedulerComputer, target: str, name: list, used: bool) -> bool:
    """Whether an exposure plan counts. False if it isn't there any more."""
    profiles = json.loads(computer.reading)['profiles'] if computer.reading else []
    if not _still_there({target: [name]}, profiles):
        return False
    unused = unused_plans(computer)
    others = [n for n in unused.get(target, []) if n != name]
    computer.unused = json.dumps(_still_there({**unused, target: others if used else [*others, name]}, profiles))
    return True


def _plan(e: dict, unused: list) -> dict:
    # Accepted stays at 0 until grading starts, which is after most of the frames are taken
    taken = e['Accepted'] + e['Ungraded']
    return {'used': _name_of(e) not in unused, 'template': e['TemplateName'], 'filter': e['FilterName'], 'exposure': e['Exposure'], 'desired': e['Desired'],
            'acquired': e['Acquired'], 'accepted': e['Accepted'], 'ungraded': e['Ungraded'], 'taken': taken,
            'left': max(0, e['Desired'] - taken)}


def _hours(plans: List[dict], what: str) -> float:
    return sum(p[what] * p['exposure'] for p in plans) / 3600


def _site(place: planner.Site, project: dict, horizon) -> planner.Site:
    if not project['UseCustomHorizon'] or not horizon:
        return planner.Site(place.latitude, place.longitude)
    return planner.Site(place.latitude, place.longitude, horizons.around(tuple(map(tuple, horizon))), project['HorizonOffset'])


def _cautions(project: dict, computer: SchedulerComputer) -> List[str]:
    found = []
    if not project['UseCustomHorizon']:
        found.append(f"It doesn't use the custom horizon, only a minimum altitude of {project['MinimumAltitude']:g}°.")
    elif not computer.offset_low <= project['HorizonOffset'] <= computer.offset_high:
        normal = f"{computer.offset_low:g}°" + (f" to {computer.offset_high:g}°" if computer.offset_high > computer.offset_low else '')
        found.append(f"Its horizon offset is {project['HorizonOffset']:g}°. Normal for {computer.name} is {normal}.")
    return found


# Targets that are only there for the import to copy their exposure plans, such as "_TEMPLATE - LRGB_"
TEMPLATE = re.compile(r'\s*_TEMPLATE\s*-.*_\s*', re.IGNORECASE)


@lru_cache(maxsize=256)
def _possible(site: planner.Site, ra: float, dec: float, today: date, limits: planner.Limits):
    """The same for each look at the page that day, and the slowest part of it."""
    hours = planner.possible_hours(site, ra, dec, today, limits)
    hours.setflags(write=False)
    return hours


def _season(project: dict, target: dict, place, horizon, limits, today: date) -> Optional[dict]:
    # The project's own limits count in place of the planner's. Without N.I.N.A.'s horizon those are all there is
    lowest = project['MinimumAltitude'] if horizon or not project['UseCustomHorizon'] else max(limits.altitude, project['MinimumAltitude'])
    possible = _possible(_site(place, project, horizon), target['ra'], target['dec'], today, limits._replace(altitude=lowest))
    season = planner.in_season(possible, limits, today)
    if season:
        # A season under way ends this year, before its next one begins
        now = season['all_year'] or season['last'] < season['first'] or season['first'] <= today.isoformat()
        season['now'] = now
        season['days'] = planner.NIGHTS if season['all_year'] else (date.fromisoformat(season['last']) - today).days + 1 if now else 0
        nights = possible[:season['days']]
        season['hours'] = round(float(nights.mean()), 1) if len(nights) else season['hours']
    return season


NOTHING_TO_DO = ('empty', 'off')


def _totals(plans: List[dict]) -> dict:
    used = [p for p in plans if p['used']]
    goal, left = _hours(used, 'desired'), _hours(used, 'left')
    return {'goal': round(goal, 2), 'taken': round(goal - left, 2), 'left': round(left, 2), 'season': None,
            'verdict': 'empty' if not plans else 'off' if not used else None if left else 'done'}


# "M42 Panel 1" and "M42 Panel 2" are a mosaic of M42. N.I.N.A. and AstroCat name panels like this
PANEL = re.compile(r'(.+?)[\s_(#-]*(?<![a-z])panel(?![a-z])[\s_#-]*\d+\)?\s*', re.IGNORECASE)


def _groups(project: dict, targets: List[dict]) -> List[dict]:
    """What a project images: single targets, and mosaics with their panels."""
    groups = {}
    for i, t in enumerate(targets):
        panel = PANEL.fullmatch(t['name'])
        groups.setdefault(panel[1].lower() if panel else i, []).append((panel[1] if panel else t['name'], t))
    # Without such names, only the project says that it's a mosaic
    if project['Mosaic'] and len(groups) == len(targets) > 1 and not any(PANEL.fullmatch(t['name']) for t in targets):
        groups = {'': [(project['Name'], t) for t in targets]}
    return [_group(found[0][0] if len(found) > 1 else found[0][1]['name'], [t for _, t in found]) for found in groups.values()]


def _group(name: str, targets: List[dict]) -> dict:
    wanted = [t for t in targets if t['active']]
    return {'name': name, 'mosaic': len(targets) > 1, 'active': bool(wanted), 'targets': targets,
            'state': targets[0]['state'], 'priority': targets[0]['priority'],
            **_totals([p for t in wanted or targets for p in t['plans']])}


def _project(project: dict, profile: dict, computer, place, horizon, limits, today: date) -> dict:
    common = {'state': project['State'].lower(), 'priority': project['Priority']}
    targets, unused = [], unused_plans(computer)
    for t in project['Targets']:
        if not TEMPLATE.fullmatch(t['Name']):
            plans = [_plan(e, unused.get(t.get('Id'), [])) for e in t['ExposurePlan']]
            targets.append({'id': t.get('Id'), 'name': t['Name'], 'ra': t['RA'] * 15, 'dec': t['Dec'], 'rotation': t['Rotation'], 'active': t['Active'], 'plans': plans,
                            **common, **_totals(plans)})
    wanted = [t for t in targets if t['active']]
    groups = _groups(project, targets)
    # The parts are what the page lists. The panels of a mosaic have the same season, and other targets have one each
    mosaic = len(groups) == 1 and groups[0]['mosaic']
    result = {'id': project['Id'], 'name': project['Name'], 'profile': profile['name'], **common, 'mosaic': mosaic, 'targets': targets,
              'parts': [_group(t['name'], [t]) for t in targets] if mosaic else groups,
              **_totals([p for t in wanted for p in t['plans']]),
              'cautions': _cautions(project, computer) if common['state'] in ('active', 'draft') else []}
    if targets and not wanted:
        result['verdict'] = 'off'
    # These aren't listed, so nobody would see that they are imaged
    result['templates_on'] = [t['Name'].strip() for t in project['Targets'] if t['Active'] and TEMPLATE.fullmatch(t['Name'])] if common['state'] == 'active' else []
    planned = [g for g in groups if g['active'] and g['verdict'] not in NOTHING_TO_DO]
    result['apart'] = len(planned) > 1
    for part in planned if result['apart'] else [result]:
        active = [t for t in part['targets'] if t['active']]
        if place and active:
            part['season'] = _season(project, next((t for t in active if t['left']), active[0]), place, horizon, limits, today)
    return result


def _parts(project: dict) -> List[dict]:
    """What the forecast looks at: the parts of a project if each has a season of its own, or else the project."""
    return [p for p in project['parts'] if p['active'] and p['verdict'] not in NOTHING_TO_DO] if project['apart'] else [project]


def _sum_up(project: dict) -> None:
    """The forecast of a project from those of its targets."""
    parts = [t for t in _parts(project) if t['verdict'] != 'done']
    if not project['apart'] or not parts or project['state'] != 'active':
        return
    found = {t['verdict'] for t in parts}
    project['closing'] = any(t.get('closing') for t in parts)
    project['now'] = sum(t['verdict'] not in ('waiting', 'never') for t in parts)
    project['of'] = len(parts)
    if all('nights' in t for t in parts):
        project['nights'] = sum(t['nights'] for t in parts)
    if len(found) == 1:
        project['verdict'] = found.pop()
    elif 'next_season' in found:
        project['verdict'] = 'next_season'
    else:
        project['verdict'] = 'partly' if project['now'] else 'waiting'
    if project['verdict'] == 'this_season':
        project['finish'] = max(t['finish'] for t in parts)
    elif project['verdict'] == 'next_season':
        project['short'] = round(sum(t.get('short', 0) for t in parts), 1)
    elif project['verdict'] == 'waiting':
        project['starts'] = min(t['season']['first'] for t in parts if t['season'])


def _forecast(parts: List[dict], rate: Optional[Pace], today: date) -> None:
    """Whether each active project or target can be finished, if they're done one after the other.

    All profiles of a computer share its nights. Like in Target Scheduler, a higher priority goes
    first, and then here the one whose season ends first.
    """
    open_ones = [p for p in parts if p['state'] == 'active' and not p['verdict']]
    for p in open_ones:
        season = p['season']
        if rate and season:
            p['nights'] = math.ceil(p['left'] / min(rate.night, max(season['hours'], 0.5)))
        if not season:
            p['verdict'] = 'never'
        elif not season['now']:
            p['verdict'] = 'waiting'
    used = 0.0
    for p in sorted((p for p in open_ones if not p['verdict']), key=lambda p: (-p['priority'], p['season']['days'])):
        days = p['season']['days']
        p['closing'] = days <= CLOSING
        if not rate:
            p['verdict'] = 'unknown'
            continue
        possible = max(0.0, rate.week * days / 7 - used)
        spent = min(p['left'], possible)
        used += spent
        if spent >= p['left'] - 1e-6:
            p['verdict'] = 'this_season'
            p['finish'] = (today + timedelta(days=math.ceil(used / rate.week * 7))).isoformat()
        else:
            p['verdict'] = 'next_season'
            p['short'] = round(p['left'] - spent, 1)


def _tonight(preview: Optional[list]) -> Optional[list]:
    if preview is None:
        return None
    parts = []
    for item in preview:
        if item['WaitPeriod'] or not item.get('Name'):
            continue
        part = {'name': item['Name'], 'start': item['StartTime'][:19], 'end': item['EndTime'][:19]}
        if parts and parts[-1]['name'] == part['name'] and parts[-1]['end'] >= part['start']:
            parts[-1]['end'] = part['end']
        else:
            parts.append(part)
    return parts


def overview(db, place: Optional[planner.Site], limits: planner.Limits, our_horizons: Dict[int, object]) -> List[dict]:
    """The computers with their projects, from the last reading."""
    computers = sorted(db.query(SchedulerComputer), key=lambda c: c.name.lower())
    today = planner.current_night(place) if place else date.today()
    lights = _lights(db, today) if any(c.reading for c in computers) else []
    equipment = _equipment(db)
    shown = []
    for c in computers:
        reading = json.loads(c.reading) if c.reading else NOTHING
        common = {'id': c.id, 'name': c.name, 'read_at': c.read_at and c.read_at.isoformat() + 'Z', 'error': c.error, 'offline': c.error == OFFLINE}
        # One that can't be shown doesn't take the others with it
        try:
            shown.append({**common, **_computer(c, reading, equipment, lights, place, limits, our_horizons.get(c.horizon_id), today)})
        except STRANGE:
            logger.exception(f"The projects of {c.name} can't be shown")
            shown.append({**common, 'error': NOT_UNDERSTOOD, 'offline': False, **_computer(c, NOTHING, equipment, [], place, limits, None, today)})
    return shown


NOTHING = {'profiles': [], 'preview': None, 'horizon': None}


def _computer(c: SchedulerComputer, reading: dict, equipment, lights: List[Light], place, limits, ours, today: date) -> dict:
    own = chosen_gear(c)
    rigs = {p['id']: gear(p, equipment, lights, own.get(p['id'], (None, None))) for p in reading['profiles']}
    rate = pace({r for r in rigs.values() if r}, lights, today)
    projects = [_project(p, profile, c, place, reading['horizon'], limits, today) for profile in reading['profiles'] for p in profile['projects']]
    _forecast([part for p in projects for part in _parts(p)], rate, today)
    for p in projects:
        _sum_up(p)
    points = ours and horizons.points_of(ours)
    apart = compare(reading['horizon'], points) if ours and reading['horizon'] else None
    if apart:
        apart.update(walls=only_walls(reading['horizon'], points), their_points=reading['horizon'], our_points=points)
    return {
        'profiles': [{'id': p['id'], 'name': p['name'], 'in_use': p['in_use'], 'camera': rigs[p['id']] and rigs[p['id']][0],
                      'telescope': rigs[p['id']] and rigs[p['id']][1]} for p in reading['profiles']],
        'projects': projects, 'left': round(sum(p['left'] for p in projects if p['state'] == 'active'), 1),
        'pace': rate and {'week': round(rate.week, 1), 'night': round(rate.night, 1), 'days': PACE_DAYS},
        'tonight': _tonight(reading['preview']),
        'horizon': {'name': ours and ours.name, 'read': bool(reading['horizon']), 'apart': apart},
    }
