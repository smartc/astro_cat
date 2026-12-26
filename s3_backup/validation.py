"""Validation of the S3 backups against the local files and the database.

Only reads from S3, and never uploads or deletes backups. The one thing it
changes is the catalog of processed files, which it brings up to date first.
"""

import hashlib
import json
import logging
import os
import re
import sqlite3
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime
from pathlib import Path
from typing import Callable, Dict, List, Optional

from models import FitsFile, ImagingSession
from s3_backup.manager import DATABASE_PREFIX, S3BackupManager
from s3_backup.models import (
    S3BackupArchive,
    S3BackupConfig,
    S3BackupProcessedFileRecord,
    S3BackupProcessingSession,
    S3BackupSessionNote,
)
from s3_backup.progress import BackupProgress, BackupStopped

logger = logging.getLogger(__name__)

LOG_NAME = re.compile(r"validation_\d{8}_\d{6}\.txt")

# S3BackupConfig entry with the state of each ignored session when it was ignored
IGNORED_KEY = "validation_ignored_sessions"
# S3BackupConfig entry with when the last validation ran and what it found
LAST_KEY = "validation_last_result"

# What to compare between a database backup and the live database
DATABASE_CONTENTS = {
    "FITS files": "SELECT COUNT(*) FROM fits_files",
    "raw backup records": "SELECT COUNT(*), MAX(uploaded_at) FROM s3_backup_archives",
    "session note backup records": "SELECT COUNT(*), MAX(uploaded_at) FROM s3_backup_session_notes",
    "processing note backup records": "SELECT COUNT(*), MAX(uploaded_at) FROM s3_backup_processing_sessions",
    "processed file backup records": "SELECT COUNT(*), MAX(uploaded_at) FROM s3_backup_processed_file_records",
}


def ignored_sessions(session) -> Dict[str, str]:
    """State of each ignored session. It counts as ignored only while that is unchanged."""
    entry = session.get(S3BackupConfig, IGNORED_KEY)
    return json.loads(entry.value) if entry else {}


def set_ignored(session, states: Dict[str, str], ignored: bool):
    """Start or stop ignoring changes to sessions, given by ID with their state."""
    current = ignored_sessions(session)
    for session_id, state in states.items():
        if ignored:
            current[session_id] = state
        else:
            current.pop(session_id, None)
    session.merge(S3BackupConfig(
        key=IGNORED_KEY, value=json.dumps(current), description="Changed sessions ignored by backup validation"
    ))
    session.commit()


def save_result(session, report: dict):
    """Remember what a validation found, for the health checks after a restart."""
    session.merge(S3BackupConfig(key=LAST_KEY, value=json.dumps({
        "validated_at": report["validated_at"],
        "problems": sum(len(check["problems"]) + bool(check["error"]) for check in report["checks"]),
        "sessions": {s["session_id"]: s["state"] for check in report["checks"] for s in check["sessions"]},
    }), description="Result of the last backup validation"))
    session.commit()


def last_validation_result(session) -> Optional[dict]:
    """When the last validation ran, and how much of what it found is left to review."""
    entry = session.get(S3BackupConfig, LAST_KEY)
    if not entry:
        return None
    last = json.loads(entry.value)
    at = datetime.fromisoformat(last["validated_at"])
    done, ignored = backed_up_since(session, at), ignored_sessions(session)
    left = [i for i, state in last["sessions"].items() if i not in done and ignored.get(i) != state]
    return {"at": at, "to_review": last["problems"] + len(left)}


def backed_up_since(session, since: datetime) -> set:
    """IDs of the raw sessions backed up after a validation."""
    return {i for i, in session.query(S3BackupArchive.session_id).filter(S3BackupArchive.uploaded_at > since)}


class BackupValidator:
    """Runs every validation check and collects the results in a report."""

    def __init__(self, backup_manager: S3BackupManager, db_service, config, progress: BackupProgress,
                 check_processed_files: Callable[[BackupProgress], Optional[dict]]):
        self.backup_manager = backup_manager
        self.db_service = db_service
        self.config = config
        self.progress = progress
        self.check_processed_files = check_processed_files
        self._objects: Optional[Dict[str, dict]] = None
        self._sizes: Optional[Dict[int, Optional[int]]] = None

    def run(self) -> dict:
        """Run all checks. Raises BackupStopped if the user stops it."""
        started = time.monotonic()
        report = {"validated_at": datetime.now().isoformat(), "checks": []}
        for name, check in (
            ("Processed file catalog", self._check_processed_files),
            ("Backups in S3", self._check_backups_exist),
            ("Files in S3 without a record", self._check_unrecorded),
            ("Notes", self._check_notes),
            ("FITS files on disk", self._check_fits_files),
            ("Raw sessions since backup", self._check_raw_sessions),
            ("Newest database backup", self._check_database),
        ):
            self.progress.scanning(name.lower() if not name.startswith("FITS") else name)
            result = {"name": name, "summary": "", "problems": [], "sessions": [], "error": None}
            session = self.db_service.db_manager.get_session()
            try:
                check(session, result)
            except BackupStopped:
                raise
            except Exception as e:
                logger.error(f"Validation check '{name}' failed: {e}", exc_info=True)
                result["error"] = str(e)
            finally:
                session.close()
            report["checks"].append(result)
        report["seconds"] = round(time.monotonic() - started, 1)
        return report

    def _s3_objects(self) -> Dict[str, dict]:
        """Every object in the bucket, by key."""
        if self._objects is None:
            objects = {}
            paginator = self.backup_manager.s3_client.get_paginator("list_objects_v2")
            for page in paginator.paginate(Bucket=self.backup_manager.s3_config.bucket):
                self.progress.check_stopped()
                for item in page.get("Contents", []):
                    objects[item["Key"]] = {"size": item["Size"], "etag": item["ETag"].strip('"')}
            self._objects = objects
        return self._objects

    def _check_processed_files(self, session, result):
        check = self.check_processed_files(self.progress)
        if check is None:
            raise BackupStopped("Validation stopped")
        changes = [
            f"{check[key]} {label}" for key, label in (
                ("new", "new"), ("updated", "edited"), ("moved", "moved"),
                ("removed", "removed from the catalog"),
            ) if check[key]
        ]
        result["summary"] = f"Updated: {', '.join(changes)}" if changes else "Up to date"
        if check["only_in_s3"]:
            result["problems"].append(f"{check['only_in_s3']} deleted here, still in S3")
        if check["errors"]:
            result["problems"].append(f"{check['errors']} files could not be read. See the server log")
        for session_id in check["unavailable_sessions"]:
            result["problems"].append(f"{session_id}: left alone because its files are not available")

    def _check_backups_exist(self, session, result):
        objects = self._s3_objects()
        # Sizes on record for notes can be out of date. Their content is checked instead
        records = [
            *session.query(S3BackupArchive.s3_key, S3BackupArchive.compressed_size_bytes),
            *session.query(S3BackupProcessedFileRecord.s3_key, S3BackupProcessedFileRecord.file_size),
            *((key, None) for key, in session.query(S3BackupSessionNote.s3_key)),
            *((key, None) for key, in session.query(S3BackupProcessingSession.s3_key)),
        ]
        for key, size in records:
            if key not in objects:
                result["problems"].append(f"{key}: missing from S3")
            elif size is not None and size != objects[key]["size"]:
                result["problems"].append(f"{key}: {objects[key]['size']:,} bytes in S3, {size:,} on record")
        result["summary"] = f"{len(records):,} backups on record"

    def _check_unrecorded(self, session, result):
        recorded = {
            key for model in (
                S3BackupArchive, S3BackupProcessedFileRecord, S3BackupSessionNote, S3BackupProcessingSession
            ) for key, in session.query(model.s3_key)
        }
        backups = [
            key for key in self._s3_objects()
            if key.startswith("backups/") and not key.startswith(DATABASE_PREFIX) and not key.endswith("/")
        ]
        result["problems"] = [key for key in backups if key not in recorded]
        result["summary"] = f"{len(result['problems']):,} of {len(backups):,} files"

    def _check_notes(self, session, result):
        objects = self._s3_objects()
        notes_dir = Path(self.config.paths.notes_dir)
        if not notes_dir.is_dir():
            raise FileNotFoundError(f"Notes folder not found: {notes_dir}")

        notes = {
            self.backup_manager._get_session_note_key(path.stem, int(path.parent.name)): path
            for path in (notes_dir / "Imaging_Sessions").rglob("*.md") if path.parent.name.isdigit()
        }
        for path in (notes_dir / "Processing_Sessions").rglob("*.md"):
            notes[self.backup_manager._get_processing_note_key(path.stem)] = path

        for key, path in notes.items():
            self.progress.check_stopped()
            name = path.relative_to(notes_dir)
            if key not in objects:
                result["problems"].append(f"{name}: not backed up")
            elif hashlib.md5(path.read_bytes()).hexdigest() != objects[key]["etag"]:
                result["problems"].append(f"{name}: changed since it was backed up")
        for model in (S3BackupSessionNote, S3BackupProcessingSession):
            for key, in session.query(model.s3_key):
                if key not in notes:
                    result["problems"].append(f"{key}: only in S3")
        result["summary"] = f"{len(notes):,} local notes"

    def _file_sizes(self, session) -> Dict[int, Optional[int]]:
        """Size on disk of each FITS file by ID. None if it is missing."""
        if self._sizes is None:
            def size(row):
                self.progress.check_stopped()
                try:
                    return row.id, os.path.getsize(os.path.join(row.folder, row.file))
                except FileNotFoundError:
                    return row.id, None

            rows = session.query(FitsFile.id, FitsFile.folder, FitsFile.file).all()
            with ThreadPoolExecutor(8) as pool:
                self._sizes = dict(pool.map(size, rows))
        return self._sizes

    def _check_fits_files(self, session, result):
        sizes = self._file_sizes(session)
        for row in session.query(FitsFile.id, FitsFile.folder, FitsFile.file):
            if sizes.get(row.id, 0) is None:
                result["problems"].append(f"{os.path.join(row.folder, row.file)}: missing")
        result["summary"] = f"{len(sizes):,} files"

    def _check_raw_sessions(self, session, result):
        sizes = self._file_sizes(session)
        files = defaultdict(list)
        for row in session.query(FitsFile.id, FitsFile.imaging_session_id):
            files[row.imaging_session_id].append(sizes.get(row.id))

        archives = session.query(S3BackupArchive).order_by(S3BackupArchive.session_id).all()
        existing = {session_id for session_id, in session.query(ImagingSession.id)}
        ignored = ignored_sessions(session)
        unknown = 0
        for archive in archives:
            found = files.get(archive.session_id, [])
            missing = found.count(None)
            size_change = sum(size or 0 for size in found) - (archive.original_size_bytes or 0)
            if not found:
                reason = (f"Has no files now. Its archive has {archive.file_count or 'an unknown number of'} files "
                          "and may be their only backup")
            elif not archive.file_count:
                unknown += 1
                continue
            elif missing:
                reason = f"{missing} of its {len(found)} files are missing from disk"
            elif archive.file_count != len(found):
                reason = f"{archive.file_count} files when backed up, {len(found)} now"
            elif size_change:
                reason = f"Same number of files, {abs(size_change):,} bytes {'larger' if size_change > 0 else 'smaller'}"
            else:
                continue
            state = f"{archive.uploaded_at} {len(found)} {missing} {size_change}"
            result["sessions"].append({
                "session_id": archive.session_id,
                "reason": reason,
                # A new archive replaces the old one, so it has to be complete
                "can_back_up": bool(found) and not missing and archive.session_id in existing,
                "fewer_files": bool(archive.file_count) and len(found) < archive.file_count,
                "state": state,
                "ignored": ignored.get(archive.session_id) == state,
            })

        result["summary"] = f"{len(archives):,} sessions backed up"
        not_backed_up = len(existing - {archive.session_id for archive in archives})
        if not_backed_up:
            result["summary"] += f", {not_backed_up} not yet"
        if unknown:
            result["summary"] += f". {unknown} can't be compared, because the number of files wasn't recorded"

    def _check_database(self, session, result):
        backups = self.backup_manager.database_backups()
        if not backups:
            result["problems"].append("The database has never been backed up")
            return

        newest = backups[0]
        copy = self.backup_manager.temp_dir / f"validate_{datetime.now():%Y%m%d_%H%M%S_%f}.db"
        copy.parent.mkdir(parents=True, exist_ok=True)
        try:
            # Only for this user, as it holds password hashes
            copy.touch(mode=0o600)
            with open(copy, "wb") as f:
                self.backup_manager.s3_client.download_fileobj(
                    self.backup_manager.s3_config.bucket, newest["s3_key"], f,
                    ExtraArgs={"VersionId": newest["version_id"]},
                    Callback=lambda _: self.progress.check_stopped(),
                )
            live_path = Path(self.config.paths.database_path).resolve().as_uri()
            with closing(sqlite3.connect(copy)) as backup, \
                    closing(sqlite3.connect(f"{live_path}?mode=ro", uri=True, timeout=30)) as live:
                try:
                    integrity = backup.execute("PRAGMA integrity_check").fetchone()[0]
                except sqlite3.DatabaseError as e:
                    integrity = str(e)
                if integrity != "ok":
                    result["problems"].append(f"The backup is damaged: {integrity}")
                else:
                    outdated = [
                        name for name, query in DATABASE_CONTENTS.items()
                        if backup.execute(query).fetchone() != live.execute(query).fetchone()
                    ]
                    if outdated:
                        result["problems"].append(
                            f"Back up the database again. These have changed: {', '.join(outdated)}"
                        )
        finally:
            for path in copy.parent.glob(f"{copy.name}*"):
                path.unlink()
        result["summary"] = f"From {newest['uploaded_at'].astimezone():%Y-%m-%d %H:%M}, {len(backups)} in S3"


def format_report(report: dict) -> str:
    """The report as text, for the log file."""
    validated_at = datetime.fromisoformat(report["validated_at"])
    lines = ["astro_cat backup validation", f"{validated_at:%Y-%m-%d %H:%M:%S}, took {report['seconds']} s", ""]
    for check in report["checks"]:
        problems = check["problems"] + [f"{s['session_id']}: {s['reason']}" for s in check["sessions"] if not s["ignored"]]
        if check["error"]:
            status = "COULD NOT CHECK"
        elif problems:
            status = f"{len(problems)} TO REVIEW"
        else:
            status = "OK"
        lines.append(f"[{status}] {check['name']}" + (f": {check['summary']}" if check["summary"] else ""))
        if check["error"]:
            lines.append(f"    {check['error']}")
        lines += [f"    {problem}" for problem in problems]
        lines += [f"    {s['session_id']}: {s['reason']} (ignored)" for s in check["sessions"] if s["ignored"]]
    return "\n".join(lines) + "\n"


def save_log(report: dict, log_dir: Path) -> str:
    """Save the report as a text file and return its name."""
    log_dir.mkdir(parents=True, exist_ok=True)
    name = f"validation_{datetime.fromisoformat(report['validated_at']):%Y%m%d_%H%M%S}.txt"
    (log_dir / name).write_text(format_report(report), encoding="utf-8")
    return name


def saved_logs(log_dir: Path) -> List[str]:
    """Names of the saved logs, newest first."""
    if not log_dir.is_dir():
        return []
    return sorted((p.name for p in log_dir.iterdir() if LOG_NAME.fullmatch(p.name)), reverse=True)
