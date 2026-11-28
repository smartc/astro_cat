#!/usr/bin/env python3
"""
Repair processing_session_files rows whose fits_file_id no longer exists.

This happens when library files are re-cataloged under new IDs (e.g. by
recatalog_library.py after a database recovery): the processing-session links
keep pointing at the old IDs. Each orphaned link is matched by its original
path to the current fits_files row and its fits_file_id is updated. Links that
can't be matched exactly once are left untouched.

Usage:
    python migrations/relink_processing_session_files.py /path/to/fits_catalog.db --dry-run
    python migrations/relink_processing_session_files.py /path/to/fits_catalog.db
"""

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from models import DatabaseManager, DatabaseService  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("db_path")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    db_path = Path(args.db_path).expanduser()
    if not db_path.exists():
        print(f"Database not found: {db_path}")
        return 1

    manager = DatabaseManager(f"sqlite:///{db_path}")
    try:
        result = DatabaseService(manager).relink_orphaned_ps_files(dry_run=args.dry_run)
    finally:
        manager.close()
    print(("DRY RUN: " if args.dry_run else "") + str(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
