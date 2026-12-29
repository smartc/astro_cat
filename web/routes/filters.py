"""
The filters and their names in FITS headers. See filter_catalog.py.
"""

import re
import sys
from collections import defaultdict
from datetime import date
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import case, func
from sqlalchemy.orm import Session

import filter_catalog
from models import Filter, FilterName, FitsFile
from web.dependencies import get_db_session

router = APIRouter(prefix="/api/filters")

HeaderName = Field(min_length=1, max_length=60)


class FilterValues(BaseModel):
    name: str = Field(min_length=1, max_length=50)
    product: str = Field('', max_length=120)
    astrobin: str = Field('', max_length=300, description="AstroBin's number for the filter, or its page address")
    names: List[str] = Field(default=[], max_length=50)

    def astrobin_id(self) -> Optional[int]:
        text = self.astrobin.strip()
        if not text:
            return None
        found = re.fullmatch(r'(\d{1,9})', text) or re.search(r'astrobin\.com/\S*?/filter/(\d{1,9})(?:\D|$)', text)
        if not found:
            raise HTTPException(status_code=422, detail="Enter the filter's number on AstroBin, or the address of its page there")
        return int(found[1])


class NameValues(BaseModel):
    name: str = HeaderName


class MoveValues(BaseModel):
    to: int
    until: date


def use_changes(db: Session) -> None:
    """Let the next import use the changed names."""
    app_module = sys.modules['web.app']
    app_module.filter_mappings = app_module.db_service.get_filter_mappings()


@router.get("")
def get_filters(db: Session = Depends(get_db_session)) -> dict:
    names, uses = defaultdict(list), defaultdict(lambda: {'lights': 0, 'cameras': set(), 'all': 0})
    for n in db.query(FilterName).order_by(FilterName.key):
        names[n.filter_id].append(n.name)
    for filter_id, camera, count, lights in db.query(
            FitsFile.filter_id, FitsFile.camera, func.count(), func.sum(case((FitsFile.frame_type == 'LIGHT', 1), else_=0))
    ).filter(FitsFile.filter_id.isnot(None)).group_by(FitsFile.filter_id, FitsFile.camera):
        uses[filter_id]['all'] += count
        if lights:
            uses[filter_id]['lights'] += lights
            uses[filter_id]['cameras'].add(camera or 'Unknown camera')
    return {
        'filters': [{
            'id': f.id, 'name': f.name, 'product': f.product, 'label': filter_catalog.label(f),
            'astrobin_id': f.astrobin_id, 'names': names[f.id],
            'files': uses[f.id]['all'], 'lights': uses[f.id]['lights'], 'cameras': sorted(uses[f.id]['cameras']),
        } for f in db.query(Filter).order_by(func.lower(Filter.name), Filter.product)],
        'unknown': filter_catalog.unknown_names(db),
    }


def _save(db: Session, f: Filter, values: FilterValues) -> dict:
    names = [n.strip() for n in values.names if n.strip()]
    if not values.name.strip():
        raise HTTPException(status_code=422, detail="Enter the name to show")
    if any(len(n) > 60 for n in names):
        raise HTTPException(status_code=422, detail="A name in the header can have up to 60 characters")
    changed = filter_catalog.save(db, f, values.name.strip(), values.product.strip(), values.astrobin_id(), names)
    db.commit()
    use_changes(db)
    return {'id': f.id, 'files_changed': changed}


@router.post("")
def add_filter(values: FilterValues, db: Session = Depends(get_db_session)) -> dict:
    return _save(db, Filter(), values)


@router.put("/{filter_id}")
def change_filter(filter_id: int, values: FilterValues, db: Session = Depends(get_db_session)) -> dict:
    return _save(db, _get(db, filter_id), values)


@router.post("/{filter_id}/names")
def add_name(filter_id: int, values: NameValues, db: Session = Depends(get_db_session)) -> dict:
    """Say that a name in FITS headers means this filter."""
    if not values.name.strip():
        raise HTTPException(status_code=422, detail="Enter a name")
    changed = filter_catalog.give_name(db, values.name, _get(db, filter_id))
    db.commit()
    use_changes(db)
    return {'files_changed': changed}


@router.post("/{filter_id}/move")
def move_older(filter_id: int, values: MoveValues, db: Session = Depends(get_db_session)) -> dict:
    """Record another filter for the frames up to a date, for a header name that meant that filter then."""
    f, to = _get(db, filter_id), _get(db, values.to)
    changed = filter_catalog.set_filter(db, db.query(FitsFile).filter(
        FitsFile.filter_id == f.id, FitsFile.obs_date <= values.until.isoformat()), to)
    db.commit()
    return {'files_changed': changed}


@router.delete("/{filter_id}")
def delete_filter(filter_id: int, db: Session = Depends(get_db_session)) -> dict:
    f = _get(db, filter_id)
    if db.query(FitsFile.id).filter(FitsFile.filter_id == f.id).first():
        raise HTTPException(status_code=409, detail="This filter can't be deleted, because files in the catalog were taken with it")
    db.query(FilterName).filter(FilterName.filter_id == f.id).delete()
    db.delete(f)
    db.commit()
    use_changes(db)
    return {'deleted': filter_id}


def _get(db: Session, filter_id: int) -> Filter:
    f = db.get(Filter, filter_id)
    if not f:
        raise HTTPException(status_code=404, detail="Filter not found")
    return f
