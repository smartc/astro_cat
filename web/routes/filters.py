"""
The filters and their names in FITS headers. See filter_catalog.py.
"""

import sys
from collections import defaultdict
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func
from sqlalchemy.orm import Session

import filter_catalog
from models import Filter, FilterName, FitsFile
from web.astrobin import read_id
from web.dependencies import get_db_session
from web.equipment_stats import stats

router = APIRouter(prefix="/api/filters")

HeaderName = Field(min_length=1, max_length=60)


class FilterValues(BaseModel):
    name: str = Field(min_length=1, max_length=50)
    brand: Optional[str] = Field(None, max_length=50)  # None: it's part of the product
    product: str = Field('', max_length=120)
    details: Optional[str] = Field(None, max_length=1000)  # None leaves them as they are
    astrobin: str = Field('', max_length=300, description="AstroBin's number for the filter, or its page address")
    names: List[str] = Field(default=[], max_length=50)


class NameValues(BaseModel):
    name: str = HeaderName


def use_changes(db: Session) -> None:
    """Let the next import use the changed names."""
    app_module = sys.modules['web.app']
    app_module.filter_mappings = app_module.db_service.get_filter_mappings()


@router.get("")
def get_filters(db: Session = Depends(get_db_session)) -> dict:
    names, cameras, used = defaultdict(list), defaultdict(set), stats(db, FitsFile.filter_id)
    for n in db.query(FilterName).order_by(FilterName.key):
        names[n.filter_id].append(n.name)
    for filter_id, camera in db.query(FitsFile.filter_id, FitsFile.camera).filter(
            FitsFile.filter_id.isnot(None), FitsFile.frame_type == 'LIGHT').distinct():
        cameras[filter_id].add(camera or 'Unknown camera')
    return {
        'filters': [{
            'id': f.id, 'name': f.name, 'product': f.product, 'brand': f.brand or '',
            'model': filter_catalog.model(f), 'details': f.details, 'label': filter_catalog.label(f),
            'astrobin_id': f.astrobin_id, 'names': names[f.id],
            'cameras': sorted(cameras[f.id]), 'stats': used[f.id],
        } for f in db.query(Filter).order_by(func.lower(Filter.name), Filter.product)],
        'unknown': filter_catalog.unknown_names(db),
    }


def _save(db: Session, f: Filter, values: FilterValues) -> dict:
    names = [n.strip() for n in values.names if n.strip()]
    if not values.name.strip():
        raise HTTPException(status_code=422, detail="Enter the name to show")
    if any(len(n) > 60 for n in names):
        raise HTTPException(status_code=422, detail="A name in the header can have up to 60 characters")
    if values.details is not None:
        f.details = values.details.strip() or None
    product = values.product.strip()
    if values.brand is None:
        f.brand = filter_catalog.brand_in(product)
    else:
        f.brand = values.brand.strip()
        product = filter_catalog.full_product(f.brand, product)
        if len(product) > 120:
            raise HTTPException(status_code=422, detail="The manufacturer and model can have up to 120 characters together")
    changed = filter_catalog.save(db, f, values.name.strip(), product, read_id(values.astrobin, 'filter'), names)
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
