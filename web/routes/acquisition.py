"""
Where and when the light frames of an imaging session or a processing set were taken, for its window.
"""

from collections import Counter
from datetime import date, timedelta, timezone
from typing import List, Optional
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

import planner
import sites
from models import FitsFile, ProcessingSessionFile
from sky_catalog import map_of
from sky_solver import as_solution, solutions
from web.dependencies import get_db_service, get_db_session
from web.routes.overview import display_name, light_frames
from web.routes.sky import apart, same_framing

router = APIRouter(prefix="/api/acquisition")

NEARBY = 10  # degrees; targets within this are parts of the same picture, such as a mosaic
PAUSE = timedelta(minutes=15)  # shorter ones, such as for focusing, aren't shown


@router.get("/imaging-session/{session_id}")
def of_imaging_session(session_id: str, target: Optional[str] = None, db: Session = Depends(get_db_session),
                       db_service=Depends(get_db_service)) -> Optional[dict]:
    only = [FitsFile.object == target] if target else []
    return _acquisition(db, db_service, [FitsFile.imaging_session_id == session_id, *only])


@router.get("/processing-set/{set_id}")
def of_processing_set(set_id: str, db: Session = Depends(get_db_session), db_service=Depends(get_db_service)) -> Optional[dict]:
    files = db.query(ProcessingSessionFile.fits_file_id).filter(ProcessingSessionFile.processing_session_id == set_id)
    return _acquisition(db, db_service, [FitsFile.id.in_(files)])


def _acquisition(db: Session, db_service, conditions) -> Optional[dict]:
    lights = db.query(
        FitsFile.imaging_session_id, FitsFile.object, FitsFile.obs_timestamp, FitsFile.exposure, FitsFile.latitude, FitsFile.longitude,
    ).filter(*light_frames(), *conditions).all()
    seconds = Counter()
    for f in lights:
        seconds[f.imaging_session_id, f.object] += f.exposure or 0
    # The solved frame can be one that isn't in the processing set
    solved = {key: found for key, found in solutions(
        db, [*light_frames(), FitsFile.imaging_session_id.in_({s for s, _ in seconds})]).items() if key in seconds}
    order = sorted(solved, key=lambda key: -seconds[key])
    if not order:
        return None
    main = as_solution(solved[order[0]][0])
    order = [key for key in order if apart(main, as_solution(solved[key][0])) < NEARBY]

    framings = []
    for key in order:
        row, frame = solved[key]
        if not any(same_framing(row, frame, *other) for other in framings):
            framings.append((row, frame))
    chart, outlines = map_of([as_solution(row) for row, _ in framings])
    result = {'key': order[0][1], 'target': display_name(order[0][1]), 'targets': len({target for _, target in seconds}), 'framing': {
        'ra': round(chart.ra % 360, 4), 'dec': round(chart.dec, 4), 'width': chart.width, 'height': chart.height,
        'scale': chart.scale, 'frames': outlines}}

    lights = [f for f in lights if (f.imaging_session_id, f.object) in order and f.obs_timestamp]
    places = Counter((round(f.latitude, 2), round(f.longitude, 2)) for f in lights if f.latitude and f.longitude)
    site = planner.Site(*places.most_common(1)[0][0]) if places else sites.default_site(db)
    if site and lights:
        result.update(_times(site, main, lights, planner.load_limits(db_service)))
    return result


def _times(site: planner.Site, main, lights, limits: planner.Limits) -> dict:
    """The night with the most hours, and all nights in the hours that the target has in a year."""
    noon = timedelta(hours=12 - site.longitude / 15)  # in universal time
    nights = {}
    for f in lights:
        nights.setdefault((f.obs_timestamp - noon).date(), []).append(f)
    longest = max(nights, key=lambda n: sum(f.exposure or 0 for f in nights[n]))

    # Seasons are the same each year, so this year is always shown
    start = date(date.today().year, 1, 1)
    hours = planner.possible_hours(site, main.ra, main.dec, start, limits)
    of_year = lambda n: min((date(start.year, n.month, min(n.day, 28) if n.month == 2 else n.day) - start).days, planner.NIGHTS - 1)
    return {
        'nights': len(nights), 'altitude': limits.altitude,
        'night': {**planner.night(site, main.ra, main.dec, longest, start, limits), 'taken': _spans(nights[longest], site)},
        'year': {'hours': [round(float(h), 1) for h in hours], 'taken': sorted({of_year(n) for n in nights}),
                 'season': planner.in_season(hours, limits, start)},
    }


def _spans(lights, site: planner.Site) -> List[List[str]]:
    """When light frames were taken, by the clock at the site."""
    zone, spans = ZoneInfo(planner.time_zone(site)), []
    for f in sorted(lights, key=lambda f: f.obs_timestamp):
        end = f.obs_timestamp + timedelta(seconds=f.exposure or 0)
        if spans and f.obs_timestamp - spans[-1][1] < PAUSE:
            spans[-1][1] = max(spans[-1][1], end)
        else:
            spans.append([f.obs_timestamp, end])
    local = lambda t: t.replace(tzinfo=timezone.utc).astimezone(zone).isoformat(timespec='seconds')
    return [[local(a), local(b)] for a, b in spans]
