#!/usr/bin/env python3
"""
Migration: store every position in fits_files as the target's, in degrees.

Some imports saved right ascension in hours, and a few saved where the mount
thought it was pointing. This reads the target position (OBJCTRA, OBJCTDEC)
from each file's header and corrects the rows that differ. The FITS files are
only read, never changed. It also adds processing_sessions.thumbnail_file,
which the web service would otherwise add when it starts.

Safe to run multiple times. Shows what it would do unless --apply is given,
which first copies the database next to itself.

Usage:
    python migrations/fix_right_ascension.py /path/to/fits_catalog.db [--apply]
"""

import argparse
import sqlite3
import sys
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

TOLERANCE = 0.0005  # degrees


def header_position(row):
    """(row id, target position in degrees or None)"""
    from astropy.io import fits
    from processing.metadata_extractor import parse_coordinate, parse_right_ascension
    row_id, path = row
    try:
        header = fits.getheader(path)
        if 'OBJCTRA' not in header:
            return row_id, None
        position = parse_right_ascension(header), parse_coordinate(header, ['OBJCTDEC'])
    except Exception:
        return row_id, None
    # Calibration frames can have 0, 0 for "no target"
    return row_id, None if None in position or position == (0, 0) else position


def migrate(db_path: str, apply: bool, workers: int) -> bool:
    db_path = Path(db_path).expanduser()
    if not db_path.exists():
        print(f"Database not found: {db_path}")
        return False
    conn = sqlite3.connect(f"file:{db_path}?mode={'rw' if apply else 'ro'}", uri=True, timeout=60)
    try:
        stored = {i: (ra, dec, path) for i, ra, dec, path in conn.execute(
            "SELECT id, ra, dec, folder || '/' || file FROM fits_files WHERE ra IS NOT NULL")}
        counts, changes = Counter(), []
        with ProcessPoolExecutor(workers) as pool:
            for n, (row_id, position) in enumerate(
                    pool.map(header_position, [(i, r[2]) for i, r in stored.items()], chunksize=50), 1):
                old_ra, old_dec, _ = stored[row_id]
                if position is None:
                    counts['no target position in the header, or not readable'] += 1
                else:
                    ra, dec = position
                    same_dec = old_dec is not None and abs(float(old_dec) - dec) < TOLERANCE
                    if same_dec and abs((float(old_ra) - ra + 180) % 360 - 180) < TOLERANCE:
                        counts['correct'] += 1
                    else:
                        in_hours = same_dec and abs(float(old_ra) * 15 - ra) < TOLERANCE
                        counts['in hours, to convert' if in_hours else 'not the target position, to correct'] += 1
                        changes.append((str(ra), str(dec), row_id, old_ra))
                if n % 5000 == 0:
                    print(f"  {n} of {len(stored)} files read", flush=True)
        for what, count in counts.most_common():
            print(f"{count:7} {what}")

        if not apply:
            print("Nothing was changed. Run again with --apply to correct them.")
            return True

        copy = db_path.with_name(f"{db_path.stem}_before_position_fix_{datetime.now():%Y%m%d_%H%M%S}.db")
        copy.touch(mode=0o600)
        target = sqlite3.connect(copy)
        with target:
            conn.backup(target)
        target.close()
        print(f"Copied the database to {copy}")

        columns = {row[1] for row in conn.execute("PRAGMA table_info(processing_sessions)")}
        with conn:
            if 'thumbnail_file' not in columns:
                conn.execute("ALTER TABLE processing_sessions ADD COLUMN thumbnail_file VARCHAR(500)")
                print("Added column processing_sessions.thumbnail_file")
            before = conn.total_changes
            # Only if the row hasn't changed since it was read
            conn.executemany("UPDATE fits_files SET ra = ?, dec = ? WHERE id = ? AND ra = ?", changes)
            print(f"Corrected {conn.total_changes - before} rows")
        return True
    finally:
        conn.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("db_path")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    raise SystemExit(0 if migrate(args.db_path, args.apply, args.workers) else 1)
