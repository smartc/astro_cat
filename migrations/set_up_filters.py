"""
Fill the catalog's list of filters from a file, and record the filter of every
frame that has one of its names.

    python migrations/set_up_filters.py <database> <filters.json>            # only show what would change
    python migrations/set_up_filters.py <database> <filters.json> --apply

The file is a list of {"name", "product", "astrobin_id", "names"}, where "names"
has the names in FITS headers and in the catalog that mean the filter. Files and
folders aren't touched. The earlier list, filter_mappings, is left as it is for
older versions of AstroCat. A list that is in use already isn't replaced.
"""

import argparse
import json
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import func  # noqa: E402

import filter_catalog  # noqa: E402
from models import DatabaseManager, Filter, FilterName, FitsFile  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('database', type=Path)
    parser.add_argument('filters', type=Path)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    for path in (args.database, args.filters):
        if not path.is_file():
            parser.error(f'No such file: {path}')

    entries = json.loads(args.filters.read_text())
    owner = {}
    for entry in entries:
        for name in entry['names']:
            if owner.setdefault(filter_catalog.key(name), entry) is not entry:
                parser.error(f'{name} is listed for two filters')

    # The plan, read without changing anything
    db = sqlite3.connect(f'file:{args.database}?mode=ro', uri=True, timeout=60)
    columns = {row[1] for row in db.execute('PRAGMA table_info(fits_files)')}
    if 'filter_id' in columns and db.execute('SELECT 1 FROM fits_files WHERE filter_id IS NOT NULL LIMIT 1').fetchone():
        parser.error('Frames have a filter from the list already, so it is not replaced')
    changes, linked, left = [], 0, []
    for name, kinds, count in db.execute('''SELECT filter, group_concat(DISTINCT frame_type), count(*) FROM fits_files
                                            WHERE filter IS NOT NULL GROUP BY filter ORDER BY filter'''):
        entry = owner.get(filter_catalog.key(name))
        if not entry:
            left.append(f'{name} ({count:,} {kinds})')
            continue
        linked += count
        if name != entry['name']:
            changes.append((name, entry['name'], entry.get('product') or '', count))
    known = [raw for raw, in db.execute('SELECT raw_name FROM filter_mappings') if filter_catalog.key(raw) not in owner]
    db.close()

    print('Names that change in the catalog:')
    for old, new, product, count in changes:
        print(f'  {old:14} -> {new:12} {count:6,}  {product}')
    print(f'{linked:,} frames get a filter, {sum(c[3] for c in changes):,} of them another name')
    print('Not changed, no filter has the name:', ', '.join(left) or 'none')
    if known:
        print('Header names of the earlier list that no filter has:', ', '.join(known))
    if not args.apply:
        return

    manager = DatabaseManager(f'sqlite:///{args.database}')
    manager.create_tables()
    session = manager.get_session()
    session.query(FilterName).delete()
    session.query(Filter).delete()
    filter_catalog.create(session, entries)
    for name in session.query(FilterName):
        filter_catalog.set_filter(session, session.query(FitsFile).filter(
            FitsFile.filter_id.is_(None), func.lower(FitsFile.filter) == name.key), session.get(Filter, name.filter_id))
    session.commit()
    done = session.query(FitsFile).filter(FitsFile.filter_id.isnot(None)).count()
    session.close()
    manager.close()
    print(f'Saved. {done:,} frames have a filter.')
    if done != linked:
        print('That differs from the plan, because frames were added in the meantime.')


if __name__ == '__main__':
    main()
