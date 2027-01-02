"""The rules about names, and the forecast, of the Projects page."""

import json
from datetime import date, timedelta

import pytest
import requests
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import target_scheduler as ts
from models import Base, SchedulerComputer
from web.routes import projects as routes

TODAY = date(2027, 1, 1)
EQUIPMENT = (['ASI183', 'ASI1600', 'ASI2600', 'EOSRP', 'SkyEye26AM Plus'],
             ['CELESTRON_C8', 'CELESTRON_C8_REDUCER', 'ES127', 'ES127_REDUCER', 'FF130', 'ORION_RC8'])
REDUCER = [ts.Light('ASI1600', 'ES127_REDUCER', 60, '2026-12-01')]


@pytest.mark.parametrize('name, expected', [
    ('CEM70 - ASI2600 - FF130', ('ASI2600', 'FF130')),
    ('CEM60 - SkyEye26AM - RC8', ('SkyEye26AM Plus', 'ORION_RC8')),
    ('CEM60 - ASI1600 - ES127ED', ('ASI1600', 'ES127_REDUCER')),  # recent frames decide
    ('asi183mm_c8 reducer', ('ASI183', 'CELESTRON_C8_REDUCER')),
    ('Default', None),
    ('ASI2600', None),
    ('', None),
])
def test_gear_from_the_name(name, expected):
    assert ts.gear({'name': name}, EQUIPMENT, REDUCER) == expected


def test_chosen_gear_comes_first():
    assert ts.gear({'name': 'Default'}, EQUIPMENT, [], ('ASI183', 'FF130')) == ('ASI183', 'FF130')
    assert ts.gear({'name': 'ASI1600 - ES127ED'}, EQUIPMENT, REDUCER, (None, 'ES127')) == ('ASI1600', 'ES127')
    # What was chosen isn't there any more
    assert ts.gear({'name': 'ASI2600 - FF130'}, EQUIPMENT, [], ('Sold', None)) == ('ASI2600', 'FF130')


def plan(desired=10, acquired=0, seconds=360):
    return {'TemplateName': 'Lum', 'FilterName': 'L', 'Exposure': seconds, 'Desired': desired, 'Acquired': acquired, 'Accepted': acquired, 'Ungraded': 0}


def target(name, active=True, plans=None, ra=5):
    return {'Id': name, 'Name': name, 'RA': ra, 'Dec': 10, 'Rotation': 0, 'Active': active, 'ExposurePlan': [plan()] if plans is None else plans}


def project(*targets, mosaic=False, state='Active', priority=1):
    return {'Id': 'a', 'Name': 'Project', 'State': state, 'Priority': priority, 'Mosaic': mosaic, 'UseCustomHorizon': True, 'HorizonOffset': 5,
            'MinimumAltitude': 0, 'Targets': list(targets)}


SEASONS = {}


@pytest.fixture(autouse=True)
def seasons(monkeypatch):
    """Without astronomy: 100 nights from now, unless a test gives another season."""
    SEASONS.clear()
    usual = {'now': True, 'days': 100, 'hours': 5, 'all_year': False, 'first': '2026-10-01', 'last': '2027-04-10'}
    monkeypatch.setattr(ts, '_season', lambda p, t, *rest: SEASONS.get(t['name'], dict(usual)))


def show(raw, rate=ts.Pace(7, 4), unused=None):
    shown = ts._project(raw, {'name': 'Rig'}, SchedulerComputer(name='Rig', offset_low=5, offset_high=10, unused=unused and json.dumps(unused)), object(), None, None, TODAY)
    ts._forecast(ts._parts(shown), rate, TODAY)
    ts._sum_up(shown)
    return shown


def parts(shown):
    return [(p['name'], len(p['targets'])) for p in shown['parts']]


@pytest.mark.parametrize('name, left_out', [
    ('_TEMPLATE - LRGB_', True), ('_TEMPLATE - SPECTRAL LOW_ ', True), ('_template-SHO_', True),
    ('TEMPLATE - LRGB', False), ('M 42', False), ('_TEMPLATE', False),
])
def test_templates_are_left_out(name, left_out):
    shown = show(project(target(name), target('M 1')))
    assert len(shown['targets']) == (1 if left_out else 2)
    assert shown['goal'] == (1 if left_out else 2)
    assert shown['templates_on'] == ([name.strip()] if left_out else [])


def test_template_that_is_off_has_no_warning():
    assert show(project(target('_TEMPLATE - LRGB_', active=False), target('M 1')))['templates_on'] == []
    assert show(project(target('_TEMPLATE - LRGB_'), state='Inactive'))['templates_on'] == []


def test_mosaics_by_the_names_of_panels():
    shown = show(project(target('M 1'), target('M42 Panel 1'), target('M42 Panel 2'), target('IC 405_Panel_1'), target('ic 405 (panel 2)'), mosaic=True))
    assert parts(shown) == [('M 1', 1), ('M42', 2), ('IC 405', 2)]
    assert shown['apart'] and not shown['mosaic']


def test_project_that_is_one_mosaic():
    for names in (['M 31 Panel 1', 'M 31 Panel 2'], ['IC 405 - LRGB 1', 'IC 405 - LRGB 2']):
        shown = show(project(*map(target, names), mosaic=True))
        assert shown['mosaic'] and not shown['apart']
        assert parts(shown) == [(name, 1) for name in names]


def test_targets_without_a_mosaic():
    shown = show(project(target('M 27 - LRGB'), target('M 27 - SHO')))
    assert not shown['mosaic'] and parts(shown) == [('M 27 - LRGB', 1), ('M 27 - SHO', 1)]
    assert parts(show(project(target('Panel 1'), target('M42 Panel 3')))) == [('Panel 1', 1), ('M42 Panel 3', 1)]


@pytest.mark.parametrize('raw, verdict', [
    (project(target('A')), 'this_season'),
    (project(target('A', plans=[plan(acquired=10)])), 'done'),
    (project(target('A', plans=[])), 'empty'),
    (project(target('A', active=False)), 'off'),
    (project(), 'empty'),
    (project(target('A', plans=[plan(desired=5000)])), 'next_season'),
    (project(target('A', plans=[plan(acquired=10)]), target('B')), 'this_season'),
    (project(target('A', plans=[plan(acquired=10)]), target('B', plans=[plan(acquired=10)])), 'done'),
])
def test_verdicts(raw, verdict):
    assert show(raw)['verdict'] == verdict


def test_project_sums_up_its_targets():
    later = {'now': False, 'days': 0, 'hours': 5, 'all_year': False, 'first': '2027-06-01', 'last': '2027-09-01'}
    SEASONS['B'] = dict(later)
    partly = show(project(target('A'), target('B')))
    assert (partly['verdict'], partly['now'], partly['of']) == ('partly', 1, 2)
    SEASONS['A'] = {**later, 'first': '2027-05-01'}
    waiting = show(project(target('A'), target('B')))
    assert (waiting['verdict'], waiting['starts']) == ('waiting', '2027-05-01')
    SEASONS.clear()
    # 7 hours a week: an hour is a day, and the targets are done one after the other
    both = show(project(target('A'), target('B')))
    assert (both['verdict'], both['finish']) == ('this_season', (TODAY + timedelta(days=2)).isoformat())


def test_target_that_is_off_keeps_its_figures():
    shown = show(project(target('A'), target('B', active=False, plans=[plan(acquired=5)])))
    assert [(p['active'], p['goal'], p['left']) for p in shown['parts']] == [(True, 1, 1), (False, 1, 0.5)]
    assert shown['goal'] == 1


def test_without_a_pace_nothing_is_promised():
    assert show(project(target('A'), target('B')), rate=None)['verdict'] == 'unknown'


class Answers:
    """In place of a computer with N.I.N.A."""
    asked = []

    def __init__(self, projects):
        self.answers = {'profiles': [{'Id': 'p', 'Name': 'Rig', 'Active': True}], 'profiles/p/projects': projects, 'profiles/p/preview': [{'odd': 1}]}

    def __enter__(self):
        return self

    def __exit__(self, *args):
        pass

    def get(self, url, timeout):
        self.asked.append(url)
        path = url.split('/ts/v0/')[-1]
        answer = requests.Response()
        answer.status_code = 200
        answer.json = lambda: self.answers.get(path, [target('M 1')] if path.endswith('/targets') else {'Response': None})
        return answer


def test_reading_with_other_ports(monkeypatch):
    monkeypatch.setattr(requests, 'Session', lambda: Answers([project()]))
    Answers.asked.clear()
    reading = ts.read('rig', 9000, 9001)
    assert reading['profiles'][0]['projects'][0]['Targets'][0]['Name'] == 'M 1'
    assert reading['preview'] is None  # not understood, but the rest is still useful
    assert {url.split('/')[2] for url in Answers.asked} == {'rig:9000', 'rig:9001'}


def test_answer_that_changed_is_refused(monkeypatch):
    changed = project()
    del changed['HorizonOffset']
    for projects in ([changed], {'projects': []}, 'no'):
        monkeypatch.setattr(requests, 'Session', lambda projects=projects: Answers(projects))
        with pytest.raises(ts.Unreachable, match="doesn't understand"):
            ts.read('rig')


def test_new_plan_when_something_changed(monkeypatch):
    def reads(before, now):
        monkeypatch.setattr(requests, 'Session', lambda: Answers([now]))
        before = [{'id': 'p', 'name': 'Rig', 'in_use': True, 'projects': [{**before, 'Targets': [target('M 1')]}]}]
        return 'preview' in ts.read('rig', planned_for=before)

    assert not reads(project(), project())
    assert reads(project(), project(priority=2))


def test_plan_depends_on_targets_and_not_on_counts():
    def same(a, b):
        return ts._wanted([project(a)]) == ts._wanted([project(b)])

    assert same(target('A'), target('A', plans=[plan(acquired=3)]))
    assert not same(target('A'), target('A', active=False))
    assert not same(target('A'), target('A', plans=[plan(desired=20)]))


def test_plans_that_are_not_used():
    two = project(target('A', plans=[plan(), plan(seconds=30, desired=120)]), target('B'))
    assert show(two)['left'] == 3
    some = show(two, unused={'A': [['Lum', 'L', 30]]})
    assert some['left'] == 2 and [p['used'] for p in some['targets'][0]['plans']] == [True, False]
    # A target without any is like one that's turned off
    none = show(two, unused={'A': [['Lum', 'L', 30], ['Lum', 'L', 360]]})
    assert [p['verdict'] for p in none['parts']][0] == 'off' and none['verdict'] == 'this_season' and none['left'] == 1
    assert show(project(target('A')), unused={'A': [['Lum', 'L', 360]]})['verdict'] == 'off'


def test_marking_a_plan():
    profiles = [{'projects': [project(target('A', plans=[plan(), plan(seconds=30)]))]}]
    computer = SchedulerComputer(reading=json.dumps({'profiles': profiles}))
    assert ts.use_plan(computer, 'A', ['Lum', 'L', 30.0], False) and ts.use_plan(computer, 'A', ['Lum', 'L', 30.0], False)
    assert ts.unused_plans(computer) == {'A': [['Lum', 'L', 30]]}
    assert not ts.use_plan(computer, 'A', ['Lum', 'L', 31], False) and not ts.use_plan(computer, 'B', ['Lum', 'L', 30], False)
    # Once it's removed in Target Scheduler, it's forgotten
    assert ts._still_there(ts.unused_plans(computer), [{'projects': [project(target('A'))]}]) == {}
    assert ts.use_plan(computer, 'A', ['Lum', 'L', 30], True) and ts.unused_plans(computer) == {}


def database():
    engine = create_engine('sqlite://', poolclass=StaticPool, connect_args={'check_same_thread': False})
    Base.metadata.create_all(engine)
    return sessionmaker(engine)()


def test_plan_that_failed_is_asked_for_again(monkeypatch):
    asked, working = [], [False]

    class Answer:
        def __init__(self, data):
            self.data = data

        def raise_for_status(self):
            pass

        def json(self):
            return self.data

    def get(self, url, timeout):
        if url.endswith('/preview'):
            asked.append(url)
            if not working[0]:
                raise requests.Timeout()
            return Answer([])
        if url.endswith('/horizon'):
            raise requests.ConnectionError()
        return Answer([{'Id': 'p', 'Name': 'ASI2600 - FF130', 'Active': True}] if url.endswith('/profiles') else [])

    monkeypatch.setattr(requests.Session, 'get', get)
    db = database()
    db.add(SchedulerComputer(name='Rig', address='rig'))
    db.commit()
    for works, times in ((False, 1), (True, 2), (True, 2)):  # the plan that worked is kept
        working[0] = works
        ts.refresh(db, every_plan=False)
        assert len(asked) == times
        assert (json.loads(db.query(SchedulerComputer).one().reading)['preview'] is not None) == works


@pytest.mark.parametrize('change, kept', [({}, True), ({'port': 9000}, False), ({'address': 'other'}, False), ({'horizon_port': 9001}, True)])
def test_another_address_or_port_forgets_the_reading(change, kept):
    db = database()
    db.add(SchedulerComputer(name='Rig', address='rig', reading=json.dumps({'profiles': [], 'horizon': None, 'preview': []})))
    db.commit()
    routes._save(db.query(SchedulerComputer).one(), routes.ComputerValues(**{'name': 'Rig', 'address': 'rig', **change}), db)
    assert bool(db.query(SchedulerComputer).one().reading) == kept
