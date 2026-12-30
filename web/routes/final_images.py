"""
The final images of a processing set, with their history and acquisition details.
"""

import json
import logging
import re
from pathlib import Path
from typing import List, Optional
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

import final_images
import processing_history
from models import FinalImage, ProcessingSession
from web.dependencies import get_config, get_db_service, get_db_session, get_processing_manager

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/final-images")

BORTLE = 'acquisition.bortle'  # the last one that was entered


class ImageValues(BaseModel):
    """What the user can choose for a final image. Only the given values are changed."""
    exposures: Optional[List[str]] = Field(None, max_length=500)
    bortle: Optional[int] = Field(None, ge=1, le=9)
    view: Optional[str] = Field(None, max_length=300)


def _find_set(db: Session, set_id: str) -> ProcessingSession:
    ps = db.get(ProcessingSession, set_id)
    if not ps:
        raise HTTPException(status_code=404, detail="Processing set not found")
    return ps


def _find(db: Session, set_id: str, name: str) -> FinalImage:
    image = db.get(FinalImage, (set_id, name))
    if not image:
        raise HTTPException(status_code=404, detail="No such final image")
    return image


def _refresh(db, ps, config, manager) -> None:
    if final_images.refresh(db, ps, Path(config.paths.processing_dir)):
        try:
            manager.write_processing_history(ps.id)
        except OSError as e:
            logger.warning("Could not add the processing history to the notes of %s: %s", ps.id, e)


@router.get("/{set_id}")
def get_final_images(set_id: str, db: Session = Depends(get_db_session), db_service=Depends(get_db_service),
                     config=Depends(get_config), manager=Depends(get_processing_manager)) -> dict:
    """The final images, newest first. Histories that are new or changed are read first."""
    ps = _find_set(db, set_id)
    _refresh(db, ps, config, manager)
    known = {i.name: i for i in db.query(FinalImage).filter(FinalImage.processing_session_id == set_id)}
    choices = None
    bortle = db_service.get_setting(BORTLE)
    images = []
    for found in final_images.on_disk(ps):
        i = known[found['name']]
        has_history = i.steps is not None
        if (not has_history or i.view) and choices is None:
            choices = processing_history.results(processing_history.projects_in(Path(ps.folder_path)))
        images.append({
            'name': i.name, 'file': found['file'], 'modified': found['modified'],
            'project': i.project, 'finished_at': i.finished_at, 'input': i.input, 'steps': json.loads(i.steps or '[]'),
            'incomplete': bool(i.incomplete), 'description': i.description,
            'view': i.view, 'views': choices if not has_history or i.view else [],
            'exposures': final_images.exposure_groups(db, set_id, i),
            'bortle': i.bortle or (int(bortle) if bortle else None),
        })
    return {'images': images}


@router.put("/{set_id}/{name}")
def save_final_image(set_id: str, name: str, values: ImageValues, db: Session = Depends(get_db_session),
                     db_service=Depends(get_db_service), config=Depends(get_config),
                     manager=Depends(get_processing_manager)) -> dict:
    ps, image = _find_set(db, set_id), _find(db, set_id, name)
    given = values.model_fields_set
    if 'exposures' in given:
        image.exposures = None if values.exposures is None else json.dumps(values.exposures)
    if 'bortle' in given:
        image.bortle = values.bortle
        if values.bortle:
            db_service.set_setting(BORTLE, str(values.bortle))
    if 'view' in given and (values.view or None) != image.view:
        image.view = values.view or None
        for column in ('signature', 'project', 'finished_at', 'input', 'steps', 'step_count', 'incomplete', 'description', 'masters', 'frames',
                       'combinations', 'likely', 'left_out'):
            setattr(image, column, None)
    db.commit()
    if 'view' in given:
        _refresh(db, ps, config, manager)
        try:
            manager.write_processing_history(ps.id)
        except OSError as e:
            logger.warning("Could not change the notes of %s: %s", ps.id, e)
    return {'saved': name}


@router.get("/{set_id}/{name}/acquisition.csv")
def get_acquisition(set_id: str, name: str, db: Session = Depends(get_db_session), db_service=Depends(get_db_service)) -> Response:
    """The acquisition details, in the form that AstroBin imports."""
    image = _find(db, set_id, name)
    if not image.bortle:
        bortle = db_service.get_setting(BORTLE)
        db.expunge(image)  # only for this file
        image.bortle = int(bortle) if bortle else None
    plain = re.sub(r'[^\w.+-]+', '_', name, flags=re.ASCII).strip('_') or 'image'
    return Response(final_images.acquisition_csv(db, set_id, image), media_type='text/csv', headers={
        'Content-Disposition': f"attachment; filename=\"{plain}_acquisition.csv\"; filename*=UTF-8''{quote(name + '_acquisition.csv')}",
        'Cache-Control': 'no-store'})
