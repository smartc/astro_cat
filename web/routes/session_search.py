"""
Faceted imaging-session search.

Criteria are applied at the file level (fits_files), then results are grouped
by imaging session. Each facet's available values are computed with every
criterion applied *except* that facet's own, so selecting a target narrows the
cameras/filters/etc. on offer while still allowing multi-select within a facet.
"""

import logging
from typing import Dict, List, Optional

from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

from models import FitsFile, ImagingSession
from web.dependencies import get_db_session

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/session-search")

# Sentinel the UI uses for "value is NULL / empty" (e.g. darks with no filter).
NONE_VALUE = "__none__"

# facet key -> FitsFile column
FACET_COLUMNS = {
    "objects": FitsFile.object,
    "cameras": FitsFile.camera,
    "telescopes": FitsFile.telescope,
    "filters": FitsFile.filter,
    "frame_types": FitsFile.frame_type,
}


class SearchCriteria(BaseModel):
    objects: List[str] = Field(default_factory=list)
    cameras: List[str] = Field(default_factory=list)
    telescopes: List[str] = Field(default_factory=list)
    filters: List[str] = Field(default_factory=list)
    frame_types: List[str] = Field(default_factory=list)
    date_start: Optional[str] = None
    date_end: Optional[str] = None


def _value_condition(column, values: List[str]):
    """IN-filter that also understands the NONE sentinel."""
    real = [v for v in values if v != NONE_VALUE]
    conds = []
    if real:
        conds.append(column.in_(real))
    if NONE_VALUE in values:
        conds.append(column.is_(None))
        conds.append(column == "")
    return or_(*conds)


def _base_query(db: Session, criteria: SearchCriteria, skip: Optional[str] = None, *cols):
    """Query over usable files joined to their imaging session, with every
    criterion applied except the one named by `skip`."""
    q = (
        db.query(*cols)
        .select_from(FitsFile)
        .join(ImagingSession, ImagingSession.id == FitsFile.imaging_session_id)
        .filter(or_(FitsFile.bad.is_(None), FitsFile.bad == False))  # noqa: E712
        .filter(or_(FitsFile.file_not_found.is_(None), FitsFile.file_not_found == False))  # noqa: E712
    )
    for key, column in FACET_COLUMNS.items():
        if key == skip:
            continue
        values = getattr(criteria, key)
        if values:
            q = q.filter(_value_condition(column, values))
    if skip != "dates":
        if criteria.date_start:
            q = q.filter(ImagingSession.date >= criteria.date_start)
        if criteria.date_end:
            q = q.filter(ImagingSession.date <= criteria.date_end)
    return q


def _facet_values(db: Session, criteria: SearchCriteria, key: str) -> List[Dict]:
    column = FACET_COLUMNS[key]
    q = _base_query(db, criteria, key, column, func.count(FitsFile.id))
    if key == "objects":
        # Targets only make sense for light frames; calibration frames carry
        # placeholder object names (CALIBRATION, Flatwizard, blank, ...).
        q = q.filter(FitsFile.frame_type == "LIGHT")
    rows = q.group_by(column).all()

    merged: Dict[str, int] = {}
    for value, count in rows:
        k = value if value not in (None, "") else NONE_VALUE
        merged[k] = merged.get(k, 0) + count

    selected = set(getattr(criteria, key))
    out = [{"value": v, "count": c} for v, c in merged.items()]
    # Keep selected values visible even if other criteria now exclude them,
    # so the user can always un-tick them.
    for v in selected - set(merged):
        out.append({"value": v, "count": 0})
    out.sort(key=lambda x: (x["value"] == NONE_VALUE, x["value"].lower()))
    return out


def matching_session_ids_query(db: Session, criteria: SearchCriteria):
    """Subquery of imaging-session ids having at least one file matching all criteria."""
    return _base_query(db, criteria, None, FitsFile.imaging_session_id).distinct()


def _all_facets(db: Session, criteria: SearchCriteria) -> Dict:
    facets = {key: _facet_values(db, criteria, key) for key in FACET_COLUMNS}
    date_min, date_max = _base_query(
        db, criteria, "dates", func.min(ImagingSession.date), func.max(ImagingSession.date)
    ).one()
    facets["date_range"] = {"min": date_min, "max": date_max}
    return facets


@router.post("/facets")
async def get_facets(
    criteria: SearchCriteria = Body(...),
    db: Session = Depends(get_db_session),
):
    """Facet options only (used by the Imaging Sessions tab filters)."""
    try:
        return {"facets": _all_facets(db, criteria)}
    except Exception as e:
        logger.error(f"Error computing session facets: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@router.post("")
async def search_imaging_sessions(
    criteria: SearchCriteria = Body(...),
    db: Session = Depends(get_db_session),
):
    """Return facet options and matching imaging sessions for the criteria."""
    try:
        facets = _all_facets(db, criteria)

        # Per-session, per-frame-type aggregates of the matching files.
        rows = (
            _base_query(
                db, criteria, None,
                ImagingSession.id,
                ImagingSession.date,
                ImagingSession.camera,
                ImagingSession.telescope,
                FitsFile.frame_type,
                func.count(FitsFile.id),
                func.coalesce(func.sum(FitsFile.exposure), 0.0),
            )
            .group_by(ImagingSession.id, FitsFile.frame_type)
            .all()
        )

        sessions: Dict[str, Dict] = {}
        for sid, date, camera, telescope, ftype, count, exp in rows:
            s = sessions.setdefault(sid, {
                "session_id": sid,
                "session_date": date,
                "camera": camera,
                "telescope": telescope,
                "file_count": 0,
                "frame_counts": {},
                "light_integration_sec": 0.0,
                "objects": [],
                "filters": [],
            })
            s["file_count"] += count
            s["frame_counts"][ftype or "UNKNOWN"] = count
            if ftype == "LIGHT":
                s["light_integration_sec"] += float(exp or 0)

        # Objects (lights only) and filters present among matching files.
        if sessions:
            for sid, obj, ftype, flt in (
                _base_query(
                    db, criteria, None,
                    FitsFile.imaging_session_id, FitsFile.object,
                    FitsFile.frame_type, FitsFile.filter,
                ).distinct().all()
            ):
                s = sessions[sid]
                if ftype == "LIGHT" and obj and obj not in s["objects"]:
                    s["objects"].append(obj)
                if flt and flt not in s["filters"]:
                    s["filters"].append(flt)
            for s in sessions.values():
                s["objects"].sort()
                s["filters"].sort()

        results = sorted(
            sessions.values(), key=lambda s: (s["session_date"] or "", s["session_id"]), reverse=True
        )
        return {
            "facets": facets,
            "sessions": results,
            "total_sessions": len(results),
            "total_files": sum(s["file_count"] for s in results),
        }
    except Exception as e:
        logger.error(f"Error in session search: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/file-ids")
async def get_matching_file_ids(
    criteria: SearchCriteria = Body(...),
    session_ids: List[str] = Body(...),
    db: Session = Depends(get_db_session),
):
    """File IDs matching the criteria within the chosen imaging sessions."""
    try:
        if not session_ids:
            return {"file_ids": []}
        ids = [
            r[0]
            for r in _base_query(db, criteria, None, FitsFile.id)
            .filter(FitsFile.imaging_session_id.in_(session_ids))
            .order_by(FitsFile.id)
            .all()
        ]
        return {"file_ids": ids}
    except Exception as e:
        logger.error(f"Error fetching matching file ids: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))
