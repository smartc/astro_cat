"""
The planner's wish lists: targets with the framing that the user chose for them.
"""

import json
from typing import List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from models import PlannerWish, PlannerWishList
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


class ListValues(BaseModel):
    """What is left out stays as it is."""
    name: str = Field(min_length=1, max_length=50)
    profile: Optional[str] = Field(None, max_length=100)
    telescope: Optional[str] = Field(None, max_length=100)
    camera: Optional[str] = Field(None, max_length=100)
    description: Optional[str] = Field(None, max_length=200)
    kind: Optional[Literal['Broadband', 'Narrowband', 'Combined']] = None


class WishValues(BaseModel):
    list_id: int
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


def _show_list(wish_list: PlannerWishList) -> dict:
    return {'id': wish_list.id, **{name: getattr(wish_list, name) for name in ListValues.model_fields}}


def _find(wish_id: int, db: Session = Depends(get_db_session)) -> PlannerWish:
    wish = db.get(PlannerWish, wish_id)
    if not wish:
        raise HTTPException(status_code=404, detail="This target isn't on the wish list any more")
    return wish


def _lists(db: Session) -> List[PlannerWishList]:
    """All lists. There is always one, and it has the targets from before there were several."""
    lists = db.query(PlannerWishList).order_by(PlannerWishList.id).all()
    if not lists:
        lists = [PlannerWishList(name='Wish list')]
        db.add(lists[0])
        db.flush()
    db.query(PlannerWish).filter(PlannerWish.list_id.is_(None)).update({'list_id': lists[0].id})
    db.commit()
    return lists


def _find_list(list_id: int, db: Session = Depends(get_db_session)) -> PlannerWishList:
    found = db.get(PlannerWishList, list_id)
    if not found:
        raise HTTPException(status_code=404, detail="This wish list doesn't exist any more")
    return found


def _save_list(wish_list: PlannerWishList, values: ListValues, db: Session) -> dict:
    name = values.name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="The list needs a name")
    if any(other.name.lower() == name.lower() and other.id != wish_list.id for other in _lists(db)):
        raise HTTPException(status_code=400, detail=f"There is already a list named {name}")
    for field, value in {**values.model_dump(exclude_unset=True), 'name': name}.items():
        setattr(wish_list, field, value)
    db.add(wish_list)
    db.commit()
    return _show_list(wish_list)


def _save(wish: PlannerWish, values: WishValues, db: Session) -> dict:
    _find_list(values.list_id, db)
    for name, value in values.model_dump(exclude={'target'}).items():
        setattr(wish, name, value)
    wish.target = values.target.model_dump_json()
    db.add(wish)
    db.commit()
    return _show(wish)


@router.get("")
def get_wishes(db: Session = Depends(get_db_session)) -> dict:
    return {'lists': [_show_list(each) for each in _lists(db)],
            'wishes': [_show(w) for w in db.query(PlannerWish).order_by(PlannerWish.id)]}


@router.post("/lists")
def add_list(values: ListValues, db: Session = Depends(get_db_session)) -> dict:
    return _save_list(PlannerWishList(), values, db)


@router.put("/lists/{list_id}")
def change_list(values: ListValues, wish_list: PlannerWishList = Depends(_find_list), db: Session = Depends(get_db_session)) -> dict:
    return _save_list(wish_list, values, db)


@router.delete("/lists/{list_id}")
def remove_list(wish_list: PlannerWishList = Depends(_find_list), db: Session = Depends(get_db_session)) -> dict:
    """Removes a list and the targets on it."""
    if len(_lists(db)) == 1:
        raise HTTPException(status_code=400, detail="The last list can't be removed")
    db.query(PlannerWish).filter(PlannerWish.list_id == wish_list.id).delete()
    db.delete(wish_list)
    db.commit()
    return {'removed': wish_list.id}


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
