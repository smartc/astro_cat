"""
Copy frame measurements that were made separately into the catalog.

    python migrations/import_frame_quality.py <database> <measurements>            # only say what would be copied
    python migrations/import_frame_quality.py <database> <measurements> --apply

Only frames whose folder and file name still match are copied, and frames that
are in the catalog's table already are left alone. Frames that couldn't be
measured because the star finder ran out of room are skipped, so that they are
measured again.
"""

import argparse
import sqlite3
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import create_engine  # noqa: E402

from models import FrameQuality  # noqa: E402


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('database', type=Path)
    parser.add_argument('measurements', type=Path)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    for path in (args.database, args.measurements):
        if not path.is_file():
            parser.error(f'No such file: {path}')

    if args.apply:
        engine = create_engine(f'sqlite:///{args.database}')
        FrameQuality.__table__.create(engine, checkfirst=True)
        engine.dispose()

    db = sqlite3.connect(f"file:{args.database}?mode={'rw' if args.apply else 'ro'}", uri=True, timeout=60)
    db.execute('ATTACH ? AS made', (f'file:{args.measurements}?mode=ro',))
    exists = db.execute("SELECT 1 FROM main.sqlite_master WHERE name = 'frame_quality'").fetchone()
    source = """FROM made.quality_2 q JOIN fits_files f ON f.id = q.fits_file_id AND f.folder = q.folder AND f.file = q.file
                WHERE coalesce(q.error, '') NOT LIKE '%pixel buffer full%'"""
    if exists:
        source += ' AND NOT EXISTS (SELECT 1 FROM frame_quality h WHERE h.fits_file_id = q.fits_file_id)'
    total, = db.execute('SELECT count(*) FROM made.quality_2').fetchone()
    count, = db.execute(f'SELECT count(*) {source}').fetchone()
    print(f'{total:,} measurements, {count:,} to copy')
    if args.apply:
        columns = [c.name for c in FrameQuality.__table__.columns]
        # In the form SQLAlchemy keeps dates in
        values = ["q.measured_at || '.000000'" if c == 'measured_at' else f'q.{c}' for c in columns]
        with db:
            db.execute(f"INSERT INTO frame_quality ({', '.join(columns)}) SELECT {', '.join(values)} {source}")
        print('Copied')
    db.close()


if __name__ == '__main__':
    main()
