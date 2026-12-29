"""
The filters, and the names they have in FITS headers.

The name in the header says which filter a frame was taken with, so every
filter needs names of its own in the capture program. Pages show the filter's
plain name, such as L, which several filters can share.
"""

import json
import logging
from collections import defaultdict
from pathlib import Path
from typing import Dict, List, Optional

from sqlalchemy import and_, func, inspect, or_, text

from models import Filter, FilterName, FitsFile

logger = logging.getLogger(__name__)

NO_FILTER = ('', 'none', 'unknown')

BRANDS = ('Altair', 'Antlia', 'Askar', 'Astrodon', 'Astronomik', 'Baader', 'Chroma', 'Hutech', 'IDAS', 'Leviathan Optical',
          'Optolong', 'Orion', 'Player One', 'QHY', 'SVBony', 'ToupTek', 'Triad', 'ZWO')


def key(name: Optional[str]) -> str:
    return (name or '').strip().lower()


def label(f: Filter) -> str:
    return f"{f.name} ({f.product})" if f.product else f.name


def same_filter(filter_id: Optional[int], name: Optional[str]):
    """Condition for files taken with this filter. The name counts for files without a known filter."""
    by_name = func.lower(FitsFile.filter) == key(name)
    if filter_id is None:
        return by_name
    return or_(FitsFile.filter_id == filter_id, and_(FitsFile.filter_id.is_(None), by_name))


def identity(files) -> Dict[int, object]:
    """{file ID: what tells its filter apart from the others'}, by name if a filter isn't known for all."""
    files = list(files)
    if all(f.filter_id for f in files):
        return {f.id: f.filter_id for f in files}
    return {f.id: key(f.filter) for f in files}


def labels(db, filter_ids) -> Dict[int, str]:
    """{filter ID: name to show}, with the product if several of them share a name."""
    found = db.query(Filter).filter(Filter.id.in_({i for i in filter_ids if i})).all()
    names = [key(f.name) for f in found]
    return {f.id: label(f) if names.count(key(f.name)) > 1 else f.name for f in found}


def old_lists(db, config_equipment=None) -> List[dict]:
    """The filters described by the lists used before: the filter_mappings table, filters.json and the AstroBin IDs."""
    mappings = {}
    if inspect(db.get_bind()).has_table('filter_mappings'):
        mappings = dict(db.execute(text('SELECT raw_name, standard_name FROM filter_mappings')).all())

    def read(path):
        path = Path(path)
        return json.loads(path.read_text()) if path.is_file() else {}

    for entry in read(getattr(config_equipment, 'filters_file', 'filters.json')):
        mappings.setdefault(entry['raw_name'], entry['proper_name'])
    astrobin = {key(f['standard_name']): (int(number), f['name'])
                for number, f in read(getattr(config_equipment, 'astrobin_filters_file', 'astrobin_filters.json')).items()
                if not number.startswith('_')}

    filters, taken = {}, set()
    for raw, proper in mappings.items():
        number, product = astrobin.get(key(proper), (None, ''))
        entry = filters.setdefault(key(proper), {'name': proper, 'product': product, 'astrobin_id': number, 'names': []})
        if key(raw) not in taken:
            taken.add(key(raw))
            entry['names'].append(raw)
    for entry in filters.values():
        if key(entry['name']) not in taken:
            taken.add(key(entry['name']))
            entry['names'].append(entry['name'])
    return list(filters.values())


def brand_in(product: Optional[str]) -> Optional[str]:
    """The manufacturer that a product's name starts with, if it's one of the usual ones."""
    return next((b for b in BRANDS if key(product or '').startswith(key(b) + ' ')), None)


def model(f: Filter) -> str:
    """The product without its manufacturer."""
    product = f.product or ''
    return product[len(f.brand):].strip() if f.brand and key(product + ' ').startswith(key(f.brand) + ' ') else product


def full_product(brand: str, model_name: str) -> str:
    if not brand or key(model_name + ' ').startswith(key(brand) + ' '):
        return model_name
    return f'{brand} {model_name}'.strip()


def create(db, entries: List[dict]) -> None:
    for entry in entries:
        f = Filter(name=entry['name'], product=entry.get('product') or None, brand=brand_in(entry.get('product')), astrobin_id=entry.get('astrobin_id'))
        db.add(f)
        db.flush()
        for name in entry['names']:
            db.add(FilterName(key=key(name), name=name.strip(), filter_id=f.id))


def seed(db, config_equipment=None) -> None:
    """Fill an empty list of filters from the old ones, and add missing manufacturers."""
    if db.query(Filter.id).first() is None:
        create(db, old_lists(db, config_equipment))
    # Filters from before manufacturers were kept
    for f in db.query(Filter).filter(Filter.brand.is_(None), Filter.product.isnot(None)):
        f.brand = brand_in(f.product)
    db.commit()


def find(db, name: Optional[str]) -> Optional[Filter]:
    """The filter that has this name in FITS headers."""
    known = db.get(FilterName, key(name)) if name else None
    return known and db.get(Filter, known.filter_id)


def set_filter(db, files, f: Filter) -> int:
    """Record a filter for the files of a query."""
    return files.update({FitsFile.filter_id: f.id, FitsFile.filter: f.name}, synchronize_session=False)


def _named(db, name: str):
    """Files whose header has this name. Files from before the names were kept count if their filter isn't known."""
    return db.query(FitsFile).filter(or_(
        func.lower(FitsFile.filter_raw) == key(name),
        and_(FitsFile.filter_raw.is_(None), FitsFile.filter_id.is_(None), func.lower(FitsFile.filter) == key(name))))


def give_name(db, name: str, f: Filter) -> int:
    """Say that a header name means this filter, and record it for the files that have it."""
    existing = db.get(FilterName, key(name))
    if existing and existing.filter_id == f.id:
        return 0
    if existing:
        existing.filter_id = f.id
    else:
        db.add(FilterName(key=key(name), name=name.strip(), filter_id=f.id))
    db.flush()
    return set_filter(db, _named(db, name), f)


def save(db, f: Filter, name: str, product: str, astrobin_id: Optional[int], names: List[str]) -> int:
    """Change or add a filter. Returns how many files changed."""
    renamed = f.id is not None and f.name != name
    f.name, f.product, f.astrobin_id = name, product or None, astrobin_id
    db.add(f)
    db.flush()
    changed = set_filter(db, db.query(FitsFile).filter(FitsFile.filter_id == f.id), f) if renamed else 0
    wanted = {key(n) for n in names}
    # A name that is taken away stays with the files that have it
    for old in db.query(FilterName).filter(FilterName.filter_id == f.id).all():
        if old.key not in wanted:
            db.delete(old)
    for n in names:
        changed += give_name(db, n, f)
    return changed


def unknown_names(db) -> List[dict]:
    """Filter names in light and flat frames that no filter has."""
    found = defaultdict(lambda: {'files': 0, 'cameras': set()})
    name = func.coalesce(FitsFile.filter_raw, FitsFile.filter)
    for raw, camera, count in db.query(name, FitsFile.camera, func.count()).filter(
            FitsFile.filter_id.is_(None), FitsFile.frame_type.in_(('LIGHT', 'FLAT'))).group_by(name, FitsFile.camera):
        if key(raw) not in NO_FILTER:
            entry = found[key(raw)]
            entry['name'] = raw
            entry['files'] += count
            entry['cameras'].add(camera or 'Unknown camera')
    return sorted(({**e, 'cameras': sorted(e['cameras'])} for e in found.values()), key=lambda e: -e['files'])
