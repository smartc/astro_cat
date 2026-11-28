#!/usr/bin/env python3
"""
Migration: add processing_sessions.adopted (BOOLEAN NOT NULL DEFAULT 0).

Adopted processing sessions are intentionally file-less (for example, sessions
created by hand to track projects that pre-date astro_cat). They are excluded
from orphan counts and are never deleted by "Clean Up Orphans".

Safe to run multiple times; the column is only added if it is missing.

Usage:
    python migrations/add_processing_session_adopted.py /path/to/fits_catalog.db
    python migrations/add_processing_session_adopted.py /path/to/fits_catalog.db --adopt ID [ID ...]
"""

import argparse
import sqlite3
from pathlib import Path


def migrate(db_path: str, adopt_ids: list[str]) -> bool:
    db_path = Path(db_path).expanduser()
    if not db_path.exists():
        print(f"Database not found: {db_path}")
        return False

    conn = sqlite3.connect(str(db_path))
    try:
        cols = {row[1] for row in conn.execute("PRAGMA table_info(processing_sessions)")}
        if "adopted" in cols:
            print("Column processing_sessions.adopted already exists")
        else:
            conn.execute(
                "ALTER TABLE processing_sessions ADD COLUMN adopted BOOLEAN NOT NULL DEFAULT 0"
            )
            print("Added column processing_sessions.adopted")

        if adopt_ids:
            placeholders = ",".join("?" * len(adopt_ids))
            found = {r[0] for r in conn.execute(
                f"SELECT id FROM processing_sessions WHERE id IN ({placeholders})", adopt_ids
            )}
            missing = sorted(set(adopt_ids) - found)
            if missing:
                print(f"Unknown processing session IDs, nothing adopted: {missing}")
                conn.rollback()
                return False
            conn.execute(
                f"UPDATE processing_sessions SET adopted = 1 WHERE id IN ({placeholders})", adopt_ids
            )
            print(f"Adopted {len(adopt_ids)} processing session(s)")

        conn.commit()
        return True
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("db_path")
    parser.add_argument("--adopt", nargs="+", default=[], metavar="ID")
    args = parser.parse_args()
    raise SystemExit(0 if migrate(args.db_path, args.adopt) else 1)
