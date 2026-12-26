"""Quick health checks of the S3 backup setup. Changes nothing."""

import json
import logging
import shutil
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import List

from botocore.exceptions import BotoCoreError, ClientError
from sqlalchemy import func

from models import FitsFile, ProcessedFile
from processed_catalog import ProcessedFileCataloger
from processed_catalog.metadata_extractor import last_modified
from s3_backup.aws import explain, quick_client
from s3_backup.bucket_setup import recorded_elsewhere
from s3_backup.manager import S3BackupManager, format_size
from s3_backup.models import S3BackupArchive, S3BackupConfig, S3BackupProcessedFileRecord
from s3_backup.validation import ignored_sessions, last_validation_result

logger = logging.getLogger(__name__)

# S3BackupConfig entry with whether to warn about intermediate files
WARN_INTERMEDIATE_KEY = "health_warn_intermediate"

# Suggest validating again after this long
VALIDATION_MAX_DAYS = 90

# Uploads that S3 should move to cheaper storage: backup rule, and where the files are
ARCHIVED = (
    ("raw_lights", "raw_archives", "backups/raw"),
    ("final_outputs", None, "backups/processed"),
)


def _result(name: str, ok, text: str, detail: str = "", **extra) -> dict:
    """One line of the health card. ok is None when it could not be checked."""
    return {"name": name, "ok": ok, "text": text, "detail": detail, **extra}


def run_checks(manager: S3BackupManager, db_service, database_path: str, busy: bool) -> List[dict]:
    """Run every check. busy means a backup is running and using the temp folder."""
    checks = (
        ("s3", lambda: _check_s3(manager)),
        ("elsewhere", lambda: _check_elsewhere(manager, db_service)),
        ("rules", lambda: _check_rules(manager)),
        ("raw", lambda: _check_raw(db_service)),
        ("intermediate", lambda: _check_processed(db_service, database_path, "intermediate")),
        ("final", lambda: _check_processed(db_service, database_path, "final")),
        ("validation", lambda: _check_validation(db_service)),
        ("space", lambda: _check_space(manager)),
        ("leftovers", lambda: _check_leftovers(manager, busy)),
        ("pigz", _check_pigz),
    )
    results = []
    for name, check in checks:
        try:
            result = check()
            if result:
                results.append(result)
        except Exception as e:
            logger.error(f"Health check '{name}' failed: {e}", exc_info=True)
            results.append(_result(name, None, f"Could not check: {name}", str(e)))
    return results


def _client(manager: S3BackupManager):
    return quick_client("s3", manager.s3_config.region)


def _check_s3(manager) -> dict:
    if not manager.s3_config.enabled:
        return _result("s3", False, "S3 backup is turned off", off=True)
    try:
        _client(manager).head_bucket(Bucket=manager.s3_config.bucket)
    except (BotoCoreError, ClientError) as e:
        return _result("s3", False, "Can't use the S3 bucket", explain(e))
    return _result("s3", True, "S3 bucket is reachable")


def _check_elsewhere(manager, db_service):
    """Backups in another bucket count as backed up, so they aren't uploaded to this one."""
    session = db_service.db_manager.get_session()
    try:
        elsewhere = recorded_elsewhere(session, manager.s3_config.bucket)
    finally:
        session.close()
    if elsewhere and manager.s3_config.enabled:
        return _result("elsewhere", False, "Some backups are in another bucket",
                       "; ".join(f"{_count(count, 'file')} in {bucket}" for bucket, count in elsewhere.items()))


def _check_rules(manager) -> dict:
    """Without these rules everything stays in Standard storage, at a much higher price."""
    if not manager.s3_config.enabled:
        return _result("rules", None, "Storage rules not checked", "S3 backup is turned off")
    try:
        rules = _client(manager).get_bucket_lifecycle_configuration(Bucket=manager.s3_config.bucket)["Rules"]
    except ClientError as e:
        if e.response["Error"]["Code"] != "NoSuchLifecycleConfiguration":
            return _result("rules", None, "Could not check the storage rules", str(e))
        rules = []
    except BotoCoreError as e:
        return _result("rules", None, "Could not check the storage rules", str(e))

    rules = [rule for rule in rules if rule["Status"] == "Enabled"]
    config = manager.s3_config.config
    problems = []
    for name, path, prefix in ARCHIVED:
        tags = dict(zip(("archive_policy", "backup_policy"), manager.s3_config.storage_policy(name)))
        if "never" in tags.values():
            continue  # Kept in Standard on purpose
        prefix = config.get("s3_paths", {}).get(path, prefix)
        if not any(_moves_to_archive(rule, tags, prefix) for rule in rules):
            problems.append(f"{prefix} stays in Standard storage, which costs more")
    if not any("AbortIncompleteMultipartUpload" in rule for rule in rules):
        problems.append("interrupted uploads are never removed")
    if problems:
        return _result("rules", False, "Storage rules are missing in S3", "; ".join(problems), action="add_rules")
    return _result("rules", True, "S3 moves backups to cheaper storage and removes interrupted uploads")


def _moves_to_archive(rule: dict, tags: dict, prefix: str) -> bool:
    """Whether a lifecycle rule archives files with these tags in this folder."""
    if not any(t.get("StorageClass") in ("GLACIER", "DEEP_ARCHIVE") for t in rule.get("Transitions", [])):
        return False
    where = rule.get("Filter", {})
    where = where.get("And", where)
    needed = where.get("Tags", []) + ([where["Tag"]] if "Tag" in where else [])
    return (
        all(tags.get(tag["Key"]) == tag["Value"] for tag in needed)
        and prefix.startswith((where.get("Prefix") or rule.get("Prefix") or "").rstrip("/"))
    )


def _check_raw(db_service) -> dict:
    """Look for sessions without a backup, or with more files than their backup."""
    session = db_service.db_manager.get_session()
    try:
        counts = dict(session.query(FitsFile.imaging_session_id, func.count(FitsFile.id)).filter(
            FitsFile.imaging_session_id.isnot(None)
        ).group_by(FitsFile.imaging_session_id).all())
        archives = {a.session_id: a for a in session.query(S3BackupArchive)}
        ignored = ignored_sessions(session)
    finally:
        session.close()

    new = [i for i in counts if i not in archives]
    grown = [
        i for i, count in counts.items()
        if i in archives and archives[i].file_count and count > archives[i].file_count
        # Ignored in the validation results, with this number of files
        and not ignored.get(i, "").startswith(f"{archives[i].uploaded_at} {count} ")
    ]
    details = []
    if new:
        details.append(f"{_count(len(new), 'new session')} with {_count(sum(counts[i] for i in new), 'file')}")
    if grown:
        details.append(f"{_count(len(grown), 'session')} with files added since the backup, see Validate Backups")
    if details:
        return _result("raw", False, "Raw files not backed up", "; ".join(details),
                       action="backup" if new else "validate", category="Imaging Sessions")
    return _result("raw", True, "Raw files are backed up")


def _check_processed(db_service, database_path: str, subfolder: str) -> dict:
    """Look in the session folders for files that are new or changed since their backup.

    Uses dates and doesn't read the files, so it is quick.
    """
    cataloger = ProcessedFileCataloger(database_path)
    session = db_service.db_manager.get_session()
    try:
        backed_up = {
            entry.file_path: (entry, record) for entry, record in
            session.query(ProcessedFile, S3BackupProcessedFileRecord).join(
                S3BackupProcessedFileRecord, S3BackupProcessedFileRecord.processed_file_id == ProcessedFile.id
            )
        }
        found = Counter()
        for processing_session in cataloger.get_processing_sessions(None):
            for path, _, folder in cataloger.discover_files(processing_session["folder_path"]):
                if folder == subfolder:
                    found[_backup_state(cataloger, path, *backed_up.get(str(path), (None, None)))] += 1
        warn = session.get(S3BackupConfig, WARN_INTERMEDIATE_KEY) if subfolder == "intermediate" else None
        unavailable = len(cataloger.unavailable_sessions)
    finally:
        session.close()
        cataloger.engine.dispose()

    label = subfolder.capitalize()
    category = f"Processing Sessions - {label}"
    extra = {"warning": not (warn and warn.value == "false")} if subfolder == "intermediate" else {}
    details = [f"{found[state]} {state}" for state in ("never backed up", "changed") if found[state]]
    if details:
        return _result(subfolder, False if extra.get("warning", True) else None, f"{label} files not backed up",
                       f"{', '.join(details)}, of {_count(found.total(), 'file')}",
                       action="backup", category=category, **extra)
    if unavailable:
        return _result(subfolder, None, f"{label} files not fully checked",
                       f"{_count(unavailable, 'session folder')} not available")
    return _result(subfolder, True, f"{label} files are backed up")


def _backup_state(cataloger, path: Path, entry, record) -> str:
    """Whether a processed file is new, changed or the same as its backup."""
    if not record:
        return "never backed up"
    if cataloger._is_modified(entry, path):
        return "changed"
    if path.is_dir() or (path.suffix == ".xosm" and path.with_suffix(".data").is_dir()):
        # Projects are uploaded as a tar, so only the dates can be compared
        modified = last_modified(path).astimezone(timezone.utc).replace(tzinfo=None)
        return "same" if record.uploaded_at and modified <= record.uploaded_at else "changed"
    return "same" if entry.md5sum in (None, record.md5sum) else "changed"


def _count(number: int, noun: str) -> str:
    return f"{number:,} {noun}{'' if number == 1 else 's'}"


def set_warn_intermediate(session, warn: bool):
    """Choose whether intermediate files without a backup count as a warning."""
    session.merge(S3BackupConfig(
        key=WARN_INTERMEDIATE_KEY, value=json.dumps(warn), description="Warn about intermediate files not backed up"
    ))
    session.commit()


def _check_space(manager) -> dict:
    free = shutil.disk_usage(manager.temp_dir).free
    _, largest = manager.get_largest_session_size()
    needed = int(largest * 1.1)
    detail = f"{format_size(free)} free in {manager.temp_dir}"
    if free < needed:
        return _result("space", False, "Not enough space for the largest session", f"Needs {format_size(needed)}, {detail}")
    return _result("space", True, "Sufficient space for the largest session", detail)


def _check_leftovers(manager, busy: bool) -> dict:
    if busy:
        return _result("leftovers", None, "Temporary files not checked", "A backup is running")
    sizes = [path.stat().st_size for path in manager.temp_dir.glob("*.tar*")]
    if sizes:
        return _result(
            "leftovers", False, "Temporary files left by an interrupted backup",
            f"{len(sizes)} using {format_size(sum(sizes))}", action="clean_up"
        )
    return _result("leftovers", True, "No leftover temporary files")


def _check_pigz() -> dict:
    if shutil.which("pigz"):
        return _result("pigz", True, "Fast compression is available")
    return _result("pigz", False, "Compression is slow", "Install pigz to use all processor cores")


def _check_validation(db_service) -> dict:
    session = db_service.db_manager.get_session()
    try:
        last = last_validation_result(session)
    finally:
        session.close()
    if not last:
        return _result("validation", False, "Backups not validated yet", action="validate")

    days = (datetime.now().date() - last["at"].date()).days
    when = "today" if days == 0 else "1 day ago" if days == 1 else f"{days} days ago"
    if last["to_review"]:
        return _result("validation", False, f"{last['to_review']} to review from the last validation", f"Validated {when}",
                       action="validate")
    if days > VALIDATION_MAX_DAYS:
        return _result("validation", False, "Time to validate the backups again", f"Validated {when}", action="validate")
    return _result("validation", True, "Last validation found no problems", f"Validated {when}")
