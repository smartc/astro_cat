"""Calibration must have the gain of the lights, and darks and bias their offset too. 0 is a gain like any other."""

from types import SimpleNamespace

import pytest

import calibration_use
import filter_catalog
import flat_grouping as fg
from processing_session_manager import ProcessingSessionManager


@pytest.fixture(autouse=True)
def plain_filters(monkeypatch):
    monkeypatch.setattr(filter_catalog, 'identity', lambda files: {f.id: f.filter for f in files})


ids = iter(range(1, 10 ** 6))


def frame(kind, gain, date='2027-01-10', session=None, exposure=300.0, angle=None, offset=None):
    f = SimpleNamespace(id=next(ids), frame_type=kind, gain=gain, offset=offset, obs_date=date, imaging_session_id=session or f'S{date}', exposure=exposure,
                        rotator_angle=angle, camera='ASI2600', telescope='RC8', filter='L', filter_id=1, binning_x=1, binning_y=1,
                        width_pixels=10, height_pixels=10)
    folder = {'LIGHT': 'lights', 'FLAT': 'flats', 'DARK': 'darks', 'BIAS': 'bias'}[kind]
    return SimpleNamespace(id=f.id, subfolder=folder, flat_set=None), f


def folders(rows):
    assignment, _ = fg.plan_groups(rows)
    return [assignment[p.id] for p, _ in rows]


def suggested(sets):
    return [(m.capture_date, m.settings[0]) for m in sets if m.suggested]


def choose(frames, light_gains, have=(), offset=None):
    manager = ProcessingSessionManager.__new__(ProcessingSessionManager)
    return manager._sets_by_session([f for _, f in frames], {(gain, offset) for gain in light_gains}, {'2027-01-10'}, set(have), frame_type='DARK', camera='ASI2600',
                                    telescope=None, filters=[], exposure_times=[300.0])


def test_flats_with_the_right_gain_win_over_closer_ones():
    rows = [frame('LIGHT', 0), frame('FLAT', 100), frame('FLAT', 0, '2027-01-20')]
    light, other, right = folders(rows)
    assert light == right != other


def test_one_night_with_two_gains():
    rows = [frame('LIGHT', 0), frame('LIGHT', 100), frame('FLAT', 0), frame('FLAT', 100)]
    a, b, flat_a, flat_b = folders(rows)
    assert a == flat_a and b == flat_b and a != b


def test_right_angle_does_not_win_over_right_gain():
    rows = [frame('LIGHT', 0, angle=10), frame('FLAT', 0, '2027-01-11', angle=90), frame('FLAT', 100, '2027-01-12', angle=10)]
    light, right, _ = folders(rows)
    assert light == right


@pytest.mark.parametrize('unknown', [None, -1, -2])
def test_unrecorded_gain_fits_any(unknown):
    light, flat = folders([frame('LIGHT', 0), frame('FLAT', unknown)])
    assert light == flat
    assert len(fg.split_sets([frame('FLAT', unknown)[1], frame('FLAT', 100)[1]])) == 1


def test_saved_choices():
    sets = [('2027-01-10', 'S', 10.0, 0), ('2027-01-10', 'S', 10.0, 100), ('2027-01-10', 'S', None, None)]
    for key in sets:
        assert fg.find_set(fg.set_id(key), sets) == key
        assert fg.set_id(key).count('|') == 2  # v1.14 can't read more parts
    assert fg.find_set('2027-01-10|S|10.0', sets[1:]) == sets[1]  # saved before gains were


def test_darks_with_another_gain_are_not_suggested():
    assert suggested(choose([frame('DARK', 100)], {0})) == []
    assert suggested(choose([frame('DARK', 100, '2027-01-09'), frame('DARK', 0, '2026-06-01')], {0})) == [('2026-06-01', 0)]
    assert suggested(choose([frame('DARK', 100), frame('DARK', None, '2026-06-01')], {0})) == [('2026-06-01', None)]


def test_darks_of_one_day_with_two_gains():
    frames = [frame('DARK', 0), frame('DARK', 100)]
    assert suggested(choose(frames, {0})) == [('2027-01-10', 0)]
    assert suggested(choose(frames, {0, 100})) == [('2027-01-10', 0), ('2027-01-10', 100)]
    assert suggested(choose(frames, {0, 100}, have=[frames[0][1].id])) == [('2027-01-10', 100)]


def test_frames_table_only_counts_the_right_gain():
    rows = [frame(kind, gain) for kind in ('BIAS', 'DARK', 'FLAT') for gain in (0, 100)] + [frame('LIGHT', 0)]
    result, unused = calibration_use.by_group(rows, lambda f: 'all', ['all'])
    assert {k: len(v) for k, v in result['all']['files'].items()} == {'BIAS': 1, 'DARK': 1, 'FLAT': 1}
    assert not result['all']['missing'] and unused['count'] == 3

    result, _ = calibration_use.by_group([frame('LIGHT', 0), frame('DARK', 100), frame('FLAT', 100), frame('BIAS', 100)], lambda f: 'all', ['all'])
    assert result['all']['missing'] == {'BIAS': 1, 'DARK': 1, 'FLAT': 1}


def test_taking_out_the_lights_of_one_gain_takes_their_calibration():
    gone, left = [frame('LIGHT', 0)], [frame('LIGHT', 100)]
    calibration = {(kind, gain): frame(kind, gain) for kind in ('BIAS', 'DARK', 'FLAT') for gain in (0, 100)}
    unneeded = ProcessingSessionManager._unneeded_calibration(gone, left, list(calibration.values()))
    assert {(f.frame_type, f.gain) for _, f in unneeded} == {('BIAS', 0), ('DARK', 0), ('FLAT', 0)}


def test_darks_need_the_offset_too():
    other, right = frame('DARK', 0, offset=10), frame('DARK', 0, '2026-06-01', offset=50)
    assert suggested(choose([other, right], {0}, offset=50)) == [('2026-06-01', 0)]
    assert suggested(choose([other], {0}, offset=50)) == []
    unrecorded = frame('DARK', 0, '2026-12-01')
    assert suggested(choose([other, unrecorded], {0}, offset=50)) == [('2026-12-01', 0)]
    assert suggested(choose([right, unrecorded], {0}, offset=50)) == [('2026-06-01', 0)]  # sure to fit
    assert suggested(choose([other, right], {0})) == [('2027-01-10', 0)]  # lights without an offset take the closest


def test_frames_table_checks_the_offset_of_darks_and_bias_only():
    rows = [frame('LIGHT', 0, offset=50)] + [frame(kind, 0, offset=10) for kind in ('BIAS', 'DARK', 'FLAT')]
    result, _ = calibration_use.by_group(rows, lambda f: 'all', ['all'])
    assert result['all']['missing'] == {'BIAS': 1, 'DARK': 1}


def test_darks_with_another_offset_go_with_their_lights():
    gone, left = [frame('LIGHT', 100, offset=10)], [frame('LIGHT', 100, offset=15)]
    calibration = [frame(kind, 100, offset=offset) for kind in ('BIAS', 'DARK') for offset in (10, 15)]
    unneeded = ProcessingSessionManager._unneeded_calibration(gone, left, calibration)
    assert {(f.frame_type, f.offset) for _, f in unneeded} == {('BIAS', 10), ('DARK', 10)}
