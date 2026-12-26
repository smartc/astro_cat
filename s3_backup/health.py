"""Quick health checks of the S3 backup setup. Changes nothing."""

import json
import logging
import shutil
from datetime import datetime
from typing import List

import boto3
from botocore.config import Config as BotoConfig
from botocore.exceptions import BotoCoreError, ClientError

from s3_backup.manager import S3BackupManager, format_size
from s3_backup.validation import last_validation_result

logger = logging.getLogger(__name__)

# Suggest validating again after this long
VALIDATION_MAX_DAYS = 90

# Uploads that S3 should move to cheaper storage: backup rule, its default
# policies, and where the files are
ARCHIVED = (
    ("raw_lights", "fast", "deep", "raw_archives", "backups/raw"),
    ("final_outputs", "standard", "flexible", None, "backups/processed"),
)


def _result(name: str, ok, text: str, detail: str = "", **extra) -> dict:
    """One line of the health card. ok is None when it could not be checked."""
    return {"name": name, "ok": ok, "text": text, "detail": detail, **extra}


def run_checks(manager: S3BackupManager, db_service, busy: bool) -> List[dict]:
    """Run every check. busy means a backup is running and using the temp folder."""
    checks = (
        ("s3", lambda: _check_s3(manager)),
        ("rules", lambda: _check_rules(manager)),
        ("space", lambda: _check_space(manager)),
        ("leftovers", lambda: _check_leftovers(manager, busy)),
        ("pigz", _check_pigz),
        ("validation", lambda: _check_validation(db_service)),
    )
    results = []
    for name, check in checks:
        try:
            results.append(check())
        except Exception as e:
            logger.error(f"Health check '{name}' failed: {e}", exc_info=True)
            results.append(_result(name, None, f"Could not check: {name}", str(e)))
    return results


def _client(manager: S3BackupManager):
    """An S3 client that gives up quickly, so the page isn't kept waiting."""
    return boto3.client("s3", config=BotoConfig(
        region_name=manager.s3_config.region, connect_timeout=5, read_timeout=10, retries={"max_attempts": 1}
    ))


def _check_s3(manager) -> dict:
    if not manager.s3_config.enabled:
        return _result("s3", False, "S3 backup is turned off")
    try:
        _client(manager).head_bucket(Bucket=manager.s3_config.bucket)
    except (BotoCoreError, ClientError) as e:
        return _result("s3", False, "Can't reach the S3 bucket", str(e))
    return _result("s3", True, "S3 bucket is reachable")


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
    for name, archive_policy, backup_policy, path, prefix in ARCHIVED:
        policies = config.get("backup_rules", {}).get(name, {})
        tags = {
            "archive_policy": policies.get("archive_policy", archive_policy),
            "backup_policy": policies.get("backup_policy", backup_policy),
        }
        if "never" in tags.values():
            continue  # Kept in Standard on purpose
        prefix = config.get("s3_paths", {}).get(path, prefix)
        if not any(_moves_to_archive(rule, tags, prefix) for rule in rules):
            problems.append(f"{prefix} stays in Standard storage, which costs more")
    if not any("AbortIncompleteMultipartUpload" in rule for rule in rules):
        problems.append("interrupted uploads are never removed")
    if problems:
        return _result("rules", False, "Storage rules are missing in S3", "; ".join(problems))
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
            f"{len(sizes)} using {format_size(sum(sizes))}", can_clean_up=True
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
        return _result("validation", False, "Backups not validated yet", "Use Validate Backups above")

    days = (datetime.now().date() - last["at"].date()).days
    when = "today" if days == 0 else "1 day ago" if days == 1 else f"{days} days ago"
    if last["to_review"]:
        return _result("validation", False, f"{last['to_review']} to review from the last validation", f"Validated {when}")
    if days > VALIDATION_MAX_DAYS:
        return _result("validation", False, "Time to validate the backups again", f"Validated {when}")
    return _result("validation", True, "Last validation found no problems", f"Validated {when}")
