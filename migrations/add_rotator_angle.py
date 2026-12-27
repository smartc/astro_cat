#!/usr/bin/env python3
"""
Migration: fill in the camera's rotator angle for files already in the library.

New files get it when they are cataloged. This reads it from the header of each
light and flat that has none stored. The FITS files are only read, never
changed. Files are read one at a time, with short breaks, to go easy on the drive.

Safe to run multiple times. Without --apply it only counts the files to read.

Usage:
    python migrations/add_rotator_angle.py /path/to/fits_catalog.db [--apply]
"""

import argparse
import sqlite3
import sys
import time
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


def migrate(db_path: str, apply: bool) -> bool:
    from astropy.io import fits
    from processing.metadata_extractor import parse_rotator_angle

    db_path = Path(db_path).expanduser()
    if not db_path.exists():
        print(f"Database not found: {db_path}")
        return False
    conn = sqlite3.connect(f"file:{db_path}?mode={'rw' if apply else 'ro'}", uri=True, timeout=60)
    try:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(fits_files)")}
        missing = "rotator_angle IS NULL AND " if 'rotator_angle' in columns else ""
        rows = conn.execute(
            f"SELECT id, folder || '/' || file FROM fits_files WHERE {missing} frame_type IN ('FLAT', 'LIGHT') "
            "ORDER BY frame_type, folder, file").fetchall()
        print(f"{len(rows)} lights and flats without a stored angle", flush=True)
        if not apply:
            print("Nothing was changed. Run again with --apply to read them.")
            return True

        if 'rotator_angle' not in columns:
            conn.execute("ALTER TABLE fits_files ADD COLUMN rotator_angle FLOAT")
            conn.commit()

        counts, found = Counter(), []

        def save():
            with conn:
                conn.executemany("UPDATE fits_files SET rotator_angle = ? WHERE id = ? AND rotator_angle IS NULL", found)
            found.clear()

        for n, (row_id, path) in enumerate(rows, 1):
            try:
                angle = parse_rotator_angle(fits.getheader(path))
            except Exception:
                counts['could not be read'] += 1
                continue
            counts['no angle in the header' if angle is None else 'angle found'] += 1
            if angle is not None:
                found.append((angle, row_id))
            if n % 200 == 0:
                save()
                time.sleep(0.5)
            if n % 5000 == 0:
                print(f"  {n} of {len(rows)} files read", flush=True)
        save()
        for what, count in counts.most_common():
            print(f"{count:7} {what}")
        return True
    finally:
        conn.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("db_path")
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    raise SystemExit(0 if migrate(args.db_path, args.apply) else 1)
