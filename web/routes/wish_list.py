"""
The planner's wish list: targets with the framing that the user chose for them.
"""

import json
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from models import PlannerWish
from web.dependencies import get_db_session

router = APIRouter(prefix="/api/planner/wishes")


class WishTarget(BaseModel):
    """The target as the planner shows it. Its position isn't always the middle of the frame."""
    key: Optional[str] = Field(None, max_length=200)  # if it was imaged
    name: str = Field(max_length=200)
    common: Optional[str] = Field(None, max_length=200)
    kind: Optional[str] = Field(None, max_length=50)
    size: Optional[float] = None
    mag: Optional[float] = None
    ra: float = Field(ge=0, lt=360)
    dec: float = Field(ge=-90, le=90)


class WishValues(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    target: WishTarget
    ra: float = Field(ge=0, lt=360)
    dec: float = Field(ge=-90, le=90)
    rotation: float = Field(ge=0, le=360)
    telescope: str = Field(max_length=100)
    camera: str = Field(max_length=100)
    width: float = Field(gt=0, le=10800)
    height: float = Field(gt=0, le=10800)
    columns: int = Field(1, ge=1, le=6)
    rows: int = Field(1, ge=1, le=6)
    overlap: float = Field(20, ge=0, le=60)


def _show(wish: PlannerWish) -> dict:
    return {'id': wish.id, **{name: getattr(wish, name) for name in WishValues.model_fields}, 'target': json.loads(wish.target)}


def _find(wish_id: int, db: Session = Depends(get_db_session)) -> PlannerWish:
    wish = db.get(PlannerWish, wish_id)
    if not wish:
        raise HTTPException(status_code=404, detail="This target isn't on the wish list any more")
    return wish


def _save(wish: PlannerWish, values: WishValues, db: Session) -> dict:
    for name, value in values.model_dump(exclude={'target'}).items():
        setattr(wish, name, value)
    wish.target = values.target.model_dump_json()
    db.add(wish)
    db.commit()
    return _show(wish)


@router.get("")
def get_wishes(db: Session = Depends(get_db_session)) -> List[dict]:
    return [_show(w) for w in db.query(PlannerWish).order_by(PlannerWish.id)]


@router.post("")
def add_wish(values: WishValues, db: Session = Depends(get_db_session)) -> dict:
    return _save(PlannerWish(), values, db)


@router.put("/{wish_id}")
def change_wish(values: WishValues, wish: PlannerWish = Depends(_find), db: Session = Depends(get_db_session)) -> dict:
    return _save(wish, values, db)


@router.delete("/{wish_id}")
def remove_wish(wish: PlannerWish = Depends(_find), db: Session = Depends(get_db_session)) -> dict:
    db.delete(wish)
    db.commit()
    return {'removed': wish.id}
