"""
Quality of the light frames, from the measurements of their stars.
"""

import sys

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

import frame_quality
from models import FitsFile, ImagingSession, ProcessingSession, ProcessingSessionFile
from web.dependencies import get_db_service, get_db_session
from web.routes.overview import light_frames

router = APIRouter(prefix="/api/quality")


class LimitValues(BaseModel):
    """See frame_quality.Limits."""
    size: float = Field(ge=1, le=1000)
    size_arcsec: float = Field(ge=0, le=100)
    eccentricity: float = Field(gt=0, le=1)
    signal: float = Field(ge=0, le=100)

    def limits(self) -> frame_quality.Limits:
        return frame_quality.Limits(**self.model_dump())


@router.get("/status")
def get_quality_status() -> dict:
    """What the background measuring is doing: state, and how many frames are done of how many."""
    worker = sys.modules['web.app'].quality_worker
    return worker.status() if worker else {'state': 'off', 'done': 0, 'total': 0}


@router.get("/limits")
def get_limits(db_service=Depends(get_db_service)) -> dict:
    return frame_quality.load_limits(db_service)._asdict()


@router.put("/limits")
def set_limits(values: LimitValues, db_service=Depends(get_db_service)) -> dict:
    frame_quality.save_limits(db_service, values.limits())
    return values.model_dump()


@router.post("/limits/preview")
def preview_limits(values: LimitValues, db: Session = Depends(get_db_session)) -> dict:
    """How many frames these limits would flag. Doesn't save them."""
    return frame_quality.count_flagged(db, light_frames(), values.limits())


@router.get("/imaging-session/{session_id}")
def get_imaging_session_quality(session_id: str, db: Session = Depends(get_db_session),
                                db_service=Depends(get_db_service)) -> dict:
    if not db.get(ImagingSession, session_id):
        raise HTTPException(status_code=404, detail="Imaging session not found")
    limits = frame_quality.load_limits(db_service)
    return {'limits': limits._asdict(), 'targets': frame_quality.by_target(
        db, light_frames(), FitsFile.imaging_session_id == session_id, limits)}


@router.get("/processing-set/{set_id}")
def get_processing_set_quality(set_id: str, db: Session = Depends(get_db_session),
                               db_service=Depends(get_db_service)) -> dict:
    if not db.get(ProcessingSession, set_id):
        raise HTTPException(status_code=404, detail="Processing set not found")
    limits = frame_quality.load_limits(db_service)
    in_set = FitsFile.id.in_(db.query(ProcessingSessionFile.fits_file_id).filter(
        ProcessingSessionFile.processing_session_id == set_id))
    return {'limits': limits._asdict(), 'targets': frame_quality.by_target(db, light_frames(), in_set, limits)}
