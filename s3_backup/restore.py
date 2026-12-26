"""Restoring backups from S3.

A restore has up to four steps: find the backup, ask AWS to thaw it if it is
in Glacier or Deep Archive, download it to the restore folder, and optionally
put files that are missing back in the library. Existing files are never
overwritten.

Everything needed to list and download comes from S3 itself, so this also
works when the database is lost.
"""

import glob
import hashlib
import json
import logging
import os
import re
import shutil
import tarfile
import threading
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path, PurePosixPath
from typing import Dict, List, Optional

from botocore.exceptions import ClientError

from models import FitsFile, ImagingSession, ProcessedFile, ProcessingSession
from s3_backup.manager import DATABASE_PREFIX
from s3_backup.models import S3BackupProcessedFileRecord
from s3_backup.pricing import get_storage_prices
from s3_backup.progress import BackupProgress, BackupStopped

logger = logging.getLogger(__name__)

PROCESSED_PREFIX = "backups/processed/"
FROZEN_CLASSES = ("GLACIER", "DEEP_ARCHIVE")
TIERS = ("Bulk", "Standard")
MAX_WAIT_HOURS = {
    ("DEEP_ARCHIVE", "Bulk"): 48,
    ("DEEP_ARCHIVE", "Standard"): 12,
    ("GLACIER", "Bulk"): 12,
    ("GLACIER", "Standard"): 5,
}
# Part sizes to try when checking the ETag of a multipart upload. boto3's default is 8 MB
PART_SIZES_MB = (8, 5, 10, 15, 16, 25, 32, 50, 64, 100, 128, 256, 512)
STATE_FILE = ".restore.json"
PARTIAL_DIR = ".partial"
# Downloads that turn out damaged before giving up on downloading automatically
MAX_DAMAGED_DOWNLOADS = 3
COPY_NAME = re.compile(r"(.+)__copy\d+(\.[^.]+)")

_state_lock = threading.Lock()


class RestoreManager:
    """Finds, thaws, downloads and puts back backups."""

    def __init__(self, backup_manager, db_service, config):
        self.s3 = backup_manager.s3_client
        self.s3_config = backup_manager.s3_config
        self.bucket = self.s3_config.bucket
        self.db_service = db_service
        self.config = config
        self.folder = Path(config.paths.restore_folder)
        self.days = int(self.s3_config.config.get("restore_settings", {}).get("default_days", 7))

    # ---- What can be restored ----

    def items(self) -> List[dict]:
        """Everything that can be restored, newest name first, with its status."""
        paths = self.s3_config.config["s3_paths"]
        items = []
        for kind, prefix in (
            ("raw", paths["raw_archives"].rstrip("/") + "/"),
            ("processed", PROCESSED_PREFIX),
            ("session_note", paths["session_notes"].rstrip("/") + "/"),
            ("processing_note", paths["processing_notes"].rstrip("/") + "/"),
        ):
            pages = self.s3.get_paginator("list_objects_v2").paginate(
                Bucket=self.bucket, Prefix=prefix, OptionalObjectAttributes=["RestoreStatus"]
            )
            for page in pages:
                items += [
                    self._item(kind, prefix, o) for o in page.get("Contents", []) if not o["Key"].endswith("/")
                ]

        pages = self.s3.get_paginator("list_object_versions").paginate(
            Bucket=self.bucket, Prefix=DATABASE_PREFIX, OptionalObjectAttributes=["RestoreStatus"]
        )
        versions = [v for page in pages for v in page.get("Versions", []) if v["Key"].endswith(".db")]
        items += [self._item("database", DATABASE_PREFIX, v) for v in versions]

        self._add_details(items)
        self._add_progress(items)
        return sorted(items, key=lambda i: (i["name"], i["uploaded_at"]), reverse=True)

    def _item(self, kind: str, prefix: str, o: dict) -> dict:
        relative = PurePosixPath(o["Key"][len(prefix):])
        version_id = o.get("VersionId")
        parts = relative.parts
        if kind == "raw":
            name = relative.name.split(".")[0]
            local = f"raw/{name}"
        elif kind == "processed":
            # Year, session, folders, file
            name = "/".join(parts[1:]).removesuffix(".tar")
            local = f"processed/{name}"
        elif kind == "database":
            name = relative.name
            local = f"database/{relative.stem}_{o['LastModified']:%Y%m%d_%H%M%S}{relative.suffix}"
        else:
            name = relative.stem
            local = f"notes/{'imaging' if kind == 'session_note' else 'processing'}_sessions/{relative}"

        restore = o.get("RestoreStatus") or {}
        expires = restore.get("RestoreExpiryDate")
        storage_class = o.get("StorageClass", "STANDARD")
        if storage_class not in FROZEN_CLASSES:
            status = "ready"
        elif restore.get("IsRestoreInProgress"):
            status = "thawing"
        elif expires and expires > datetime.now(timezone.utc):
            status = "ready"
        else:
            status = "frozen"

        return {
            "id": f"{o['Key']}?versionId={version_id}" if version_id else o["Key"],
            "key": o["Key"],
            "version_id": version_id,
            "kind": kind,
            "name": name,
            "session_id": parts[1] if kind == "processed" and len(parts) > 1 else name,
            "detail": "",
            "size": o["Size"],
            "etag": o["ETag"].strip('"'),
            "uploaded_at": o["LastModified"].isoformat(),
            "storage_class": storage_class,
            "status": status,
            "expires_at": expires.isoformat() if expires and status == "ready" else None,
            "local": local,
        }

    def _add_details(self, items: List[dict]):
        """Add what the database knows, to search by. Restores work without it."""
        try:
            session = self.db_service.db_manager.get_session()
            try:
                objects = defaultdict(set)
                for session_id, name in session.query(FitsFile.imaging_session_id, FitsFile.object).filter(
                    FitsFile.frame_type == "LIGHT"
                ).distinct():
                    if name:
                        objects[session_id].add(name)
                imaging = {
                    s.id: ", ".join(filter(None, [
                        ", ".join(sorted(objects[s.id])) or "Calibration frames", s.camera, s.telescope, str(s.date or "")
                    ]))
                    for s in session.query(ImagingSession)
                }
                processing = {s.id: s.name for s in session.query(ProcessingSession)}
            finally:
                session.close()
        except Exception as e:
            logger.warning(f"Listing backups without details from the database: {e}")
            return
        for item in items:
            known = imaging if item["kind"] in ("raw", "session_note") else processing
            item["detail"] = known.get(item["session_id"]) or ""

    def _add_progress(self, items: List[dict]):
        """Add what was requested and downloaded earlier."""
        state = self._load_state()
        for item in items:
            requested = state["requested"].get(item["id"])
            downloaded = state["downloaded"].get(item["id"])
            item["requested_at"] = requested["at"] if requested and item["status"] != "frozen" else None
            item["max_wait_hours"] = MAX_WAIT_HOURS.get(
                (item["storage_class"], requested["tier"])
            ) if requested else None
            item["auto_download"] = bool(requested and requested.get("auto", True))
            item["auto_error"] = requested.get("error") if requested else None
            path = self.folder / item["local"]
            item["downloaded_to"] = str(path) if (
                downloaded and downloaded["etag"] == item["etag"] and path.exists()
            ) else None
            # A single file is shown in its folder
            item["browse"] = str(
                PurePosixPath(item["local"]) if path.is_dir() else PurePosixPath(item["local"]).parent
            ) if item["downloaded_to"] else None

    def select(self, ids: List[str]) -> List[dict]:
        """The items with these IDs. Raises KeyError if one is no longer in S3."""
        by_id = {item["id"]: item for item in self.items()}
        missing = [i for i in ids if i not in by_id]
        if missing:
            raise KeyError(f"Not in S3: {', '.join(missing)}")
        return [by_id[i] for i in dict.fromkeys(ids)]

    # ---- Thawing ----

    def estimate(self, items: List[dict]) -> dict:
        """What it costs, in USD, and how long it takes to restore items."""
        prices = get_storage_prices(self.s3_config)
        rates = prices["rates"]
        gb = lambda some: sum(i["size"] for i in some) / 1024**3
        frozen = [i for i in items if i["status"] == "frozen"]
        deep = gb(i for i in frozen if i["storage_class"] == "DEEP_ARCHIVE")
        flexible = gb(i for i in frozen if i["storage_class"] == "GLACIER")
        # AWS charges Standard storage for the thawed copy
        thawed_copy = (deep + flexible) * rates["STANDARD"] * self.days / 30
        costs = {
            # Bulk retrieval from Glacier Flexible is free
            "Bulk": deep * rates["THAW_DEEP_ARCHIVE_BULK"],
            "Standard": deep * rates["THAW_DEEP_ARCHIVE_STANDARD"] + flexible * rates["THAW_GLACIER_STANDARD"],
        }
        return {
            "frozen": len(frozen),
            "frozen_size": sum(i["size"] for i in frozen),
            "size": sum(i["size"] for i in items),
            "days": self.days,
            "price_source": prices["source"],
            "tiers": {tier: {
                "cost": cost + thawed_copy,
                "max_wait_hours": max(
                    (MAX_WAIT_HOURS[i["storage_class"], tier] for i in frozen), default=0
                ),
            } for tier, cost in costs.items()},
            # The first 100 GB a month, over all of AWS, is free
            "max_download_cost": gb(items) * rates["DOWNLOAD"],
        }

    def request(self, items: List[dict], tier: str = "Bulk", auto_download: bool = True) -> dict:
        """Ask AWS to thaw the items that need it.

        With `auto_download`, the web app downloads them when they are ready.
        """
        if tier not in TIERS:
            raise ValueError(f"Tier must be one of: {', '.join(TIERS)}")
        result = {"requested": 0, "errors": []}
        for item in items:
            if item["status"] != "frozen":
                continue
            try:
                self.s3.restore_object(
                    Bucket=self.bucket, Key=item["key"],
                    **({"VersionId": item["version_id"]} if item["version_id"] else {}),
                    RestoreRequest={"Days": self.days, "GlacierJobParameters": {"Tier": tier}},
                )
                logger.info(f"Requested {tier} restore of {item['key']}")
            except ClientError as e:
                code = e.response["Error"]["Code"]
                if code == "AccessDenied":
                    result["errors"].append(
                        "AWS refused the request. Add the s3:RestoreObject permission to your AWS user"
                    )
                    break
                if code != "RestoreAlreadyInProgress":
                    result["errors"].append(f"{item['name']}: {e.response['Error'].get('Message', code)}")
                    continue
            result["requested"] += 1
            self._save_state("requested", item["id"], {
                "at": datetime.now(timezone.utc).isoformat(), "tier": tier, "auto": auto_download
            })
        return result

    # ---- Downloading when ready ----

    def set_auto_download(self, items: List[dict], auto_download: bool):
        """Choose whether requested items are downloaded when they are ready."""
        for item in items:
            self._update_request(item["id"], auto=auto_download, error=None, damaged=0)

    def has_pending(self) -> bool:
        """Whether anything waits to be downloaded automatically. Doesn't contact S3."""
        return any(r.get("auto", True) for r in self._load_state()["requested"].values())

    def has_restores(self) -> bool:
        """Whether there are restores to show the status of. Doesn't contact S3."""
        state = self._load_state()
        # The longest thaw takes two days
        oldest = datetime.now(timezone.utc) - timedelta(days=self.days + 2)
        return bool(state["downloaded"]) or any(
            r.get("auto", True) or r.get("error") or datetime.fromisoformat(r["at"]) > oldest
            for r in state["requested"].values()
        )

    def due(self) -> List[dict]:
        """Items to download automatically now. Gives up on those that can't be anymore."""
        items = {item["id"]: item for item in self.items()}
        due = []
        for item_id, request in self._load_state()["requested"].items():
            if not request.get("auto", True):
                continue
            item = items.get(item_id)
            if item is None:
                logger.warning(f"No longer in S3, so not downloading it: {item_id}")
                self._update_request(item_id, auto=False)
            elif item["downloaded_to"]:
                self._update_request(item_id, auto=False, error=None)
            elif item["status"] == "ready":
                due.append(item)
            elif item["status"] == "frozen":
                # Thawed copies last self.days, so before that it can't have expired
                age = datetime.now(timezone.utc) - datetime.fromisoformat(request["at"])
                if age > timedelta(days=self.days):
                    logger.warning(f"The thawed copy expired before it was downloaded: {item_id}")
                    self._update_request(
                        item_id, auto=False, error="The thawed copy expired before it was downloaded"
                    )
        return due

    def _update_request(self, item_id: str, **changes):
        request = self._load_state()["requested"].get(item_id)
        if request:
            self._save_state("requested", item_id, {**request, **changes})

    def _download_failed(self, item: dict, error: Exception):
        """Keep the error to show, and stop retrying if the backup itself seems damaged."""
        request = self._load_state()["requested"].get(item["id"])
        if not request:
            return
        # Other problems, such as no network or a full disk, can go away
        damaged = request.get("damaged", 0) + isinstance(error, ValueError)
        auto = request.get("auto", True) and damaged < MAX_DAMAGED_DOWNLOADS
        self._update_request(item["id"], error=str(error), damaged=damaged, auto=auto)

    # ---- Downloading ----

    def download(self, items: List[dict], progress: BackupProgress) -> dict:
        """Download and unpack items to the restore folder, checking each one."""
        stats = {"downloaded": 0, "skipped": 0, "failed": 0, "errors": [], "folder": str(self.folder)}
        for item in progress.track(
            items, name=lambda i: i["name"], stats=stats, size=lambda i: i["size"], sizes_are_uploads=True
        ):
            if item["status"] != "ready" or item["downloaded_to"]:
                stats["skipped"] += 1
                continue
            try:
                self._download_one(item, progress)
                stats["downloaded"] += 1
                self._update_request(item["id"], auto=False, error=None)
            except Exception as e:
                if progress.stopping:
                    logger.info(f"Stopped while downloading {item['key']}")
                    continue
                logger.error(f"Could not restore {item['key']}: {e}")
                stats["failed"] += 1
                stats["errors"].append(f"{item['name']}: {e}")
                progress.failed(item["name"], str(e))
                self._download_failed(item, e)
        if progress.stopping:
            # Or they would start again within the hour
            for item in items:
                self._update_request(item["id"], auto=False)
        return stats

    def _download_one(self, item: dict, progress: BackupProgress):
        is_tar = item["key"].endswith((".tar", ".tar.gz"))
        partial = self.folder / PARTIAL_DIR
        # Left over if an earlier download was cut off
        shutil.rmtree(partial, ignore_errors=True)
        partial.mkdir(mode=0o700, parents=True)
        try:
            needed = item["size"] * (2 if is_tar else 1)
            free = shutil.disk_usage(self.folder).free
            if free < needed:
                raise OSError(f"Not enough space in {self.folder}: needs {needed:,} bytes, {free:,} free")

            downloaded = partial / "download"
            self.s3.download_file(
                self.bucket, item["key"], str(downloaded),
                ExtraArgs={"VersionId": item["version_id"]} if item["version_id"] else None,
                Callback=lambda sent: progress.uploading(sent, item["size"]),
            )
            self._check(downloaded, item, progress, self._part_size(item))
            if item["kind"] == "database":
                # Only for this user, as it holds password hashes
                downloaded.chmod(0o600)

            result = downloaded
            if is_tar:
                result = partial / "unpacked"
                result.mkdir()
                self._unpack(downloaded, result, item["kind"] == "raw", progress)
                downloaded.unlink()

            target = self.folder / item["local"]
            if target.exists():
                # From an older backup of the same thing. Kept, because it's the user's
                target.rename(target.with_name(f"{target.name}.old_{datetime.now():%Y%m%d_%H%M%S}"))
            target.parent.mkdir(parents=True, exist_ok=True)
            result.rename(target)
            self._save_state("downloaded", item["id"], {
                "at": datetime.now(timezone.utc).isoformat(), "etag": item["etag"]
            })
        finally:
            shutil.rmtree(partial, ignore_errors=True)

    def _part_size(self, item: dict) -> Optional[int]:
        """The part size an upload was made with, if S3 will say."""
        if "-" not in item["etag"]:
            return None
        try:
            size = self.s3.head_object(
                Bucket=self.bucket, Key=item["key"], PartNumber=1,
                **({"VersionId": item["version_id"]} if item["version_id"] else {}),
            )["ContentLength"]
        except ClientError as e:
            logger.info(f"No part size for {item['key']}: {e}")
            return None
        # Some storage classes report the whole file
        return size if size < item["size"] or item["etag"].endswith("-1") else None

    @staticmethod
    def _check(path: Path, item: dict, progress: BackupProgress, part_size: Optional[int] = None):
        """Compare a download to S3's checksum. Raises ValueError if it is damaged."""
        if path.stat().st_size != item["size"]:
            raise ValueError("The download is incomplete")

        checksum, _, parts = item["etag"].partition("-")
        if not re.fullmatch(r"[0-9a-f]{32}", checksum):
            logger.warning(f"No usable checksum for {item['key']}, so only its size was checked")
            return

        def md5s(part_size: Optional[int]):
            with open(path, "rb") as f:
                digest, in_part, done = hashlib.md5(), 0, 0
                while chunk := f.read(min(1024**2, part_size - in_part) if part_size else 1024**2):
                    digest.update(chunk)
                    in_part += len(chunk)
                    done += len(chunk)
                    progress.working("checking", done, item["size"])
                    if in_part == part_size:
                        yield digest.digest()
                        digest, in_part = hashlib.md5(), 0
                if in_part or not part_size:
                    yield digest.digest()

        if not parts:
            if next(md5s(None)).hex() != checksum:
                raise ValueError("The download does not match the checksum in S3")
            return

        # Without the part size, try the few that give the right number of parts
        candidates = [part_size] if part_size else [
            mb * 1024**2 for mb in PART_SIZES_MB if -(-item["size"] // (mb * 1024**2)) == int(parts)
        ]
        for candidate in candidates:
            if hashlib.md5(b"".join(md5s(candidate))).hexdigest() == checksum:
                return
        if candidates:
            raise ValueError("The download does not match the checksum in S3")
        logger.warning(f"Unknown part size for {item['key']}, so only its size was checked")

    @staticmethod
    def _unpack(archive: Path, target: Path, flat: bool, progress: BackupProgress):
        with tarfile.open(archive) as tar:
            members = tar.getmembers()
            for number, member in enumerate(members, 1):
                progress.working("unpacking", number, len(members))
                if not flat:
                    tar.extract(member, target, filter="data")
                    continue
                if not member.isfile():
                    continue
                # A session can have files with the same name from different folders
                name = Path(member.name).name
                path, copy = target / name, 1
                while path.exists():
                    copy += 1
                    path = target / f"{Path(name).stem}__copy{copy}{Path(name).suffix}"
                with tar.extractfile(member) as source, open(path, "xb") as out:
                    shutil.copyfileobj(source, out, 1024**2)
                os.utime(path, (member.mtime, member.mtime))

    def remove(self, items: List[dict]) -> dict:
        """Delete downloads from the restore folder. S3 and the library are not touched."""
        result = {"removed": 0, "errors": []}
        for item in items:
            if not item["downloaded_to"]:
                continue
            path = self.folder / item["local"]
            try:
                # Also earlier downloads of the same backup, which _download_one sets aside
                for copy in [path, *path.parent.glob(f"{glob.escape(path.name)}.old_*")]:
                    if copy.is_dir() and not copy.is_symlink():
                        shutil.rmtree(copy)
                    else:
                        copy.unlink()
                self._save_state("downloaded", item["id"], None)
                result["removed"] += 1
                logger.info(f"Removed {path}")
            except OSError as e:
                logger.error(f"Could not remove {path}: {e}")
                result["errors"].append(f"{item['name']}: {e}")
                continue

            for parent in path.parents:
                if parent == self.folder:
                    break
                try:
                    parent.rmdir()
                except OSError:
                    # Holds other downloads
                    break
        return result

    # ---- Putting files back ----

    def put_back(self, items: List[dict], progress: BackupProgress, dry_run: bool = False) -> dict:
        """Copy downloaded files that are missing to where the catalog has them.

        Never overwrites. Files that can't be matched to the catalog with
        certainty are listed and left in the restore folder.
        """
        stats = {"copied": 0, "exists": 0, "failed": 0, "unmatched": [], "errors": []}
        session = self.db_service.db_manager.get_session()
        try:
            for item in progress.track(items, name=lambda i: i["name"], stats=stats):
                if not item["downloaded_to"]:
                    stats["errors"].append(f"{item['name']}: not downloaded")
                    continue
                if item["kind"] == "database":
                    stats["errors"].append(f"{item['name']}: databases are only downloaded, not put back")
                    continue
                for source, targets in self._targets(session, item, stats):
                    progress.check_stopped()
                    self._put_back_one(source, targets, stats, dry_run)
        except BackupStopped:
            stats["stopped"] = True
        finally:
            session.close()
        return stats

    def _put_back_one(self, source, targets, stats, dry_run):
        """Copy one or more (from, to) pairs that belong together."""
        if any(os.path.lexists(target) for _, target in targets):
            stats["exists"] += 1
            return
        if not all(self._in_library(target) for _, target in targets):
            stats["unmatched"].append(f"{source.name}: its folder is not available")
            return
        if dry_run:
            stats["copied"] += 1
            return
        try:
            for path, target in targets:
                _copy_new(path, target)
            stats["copied"] += 1
        except FileExistsError:
            stats["exists"] += 1
        except OSError as e:
            logger.error(f"Could not put back {source}: {e}")
            stats["failed"] += 1
            stats["errors"].append(f"{source.name}: {e}")

    def _in_library(self, target: Path) -> bool:
        """Whether the main folder a file belongs in exists, so its drive is there."""
        paths = self.config.paths
        roots = [Path(p) for p in (paths.image_dir, paths.quarantine_dir, paths.processing_dir, paths.notes_dir)]
        return any(root in target.parents and root.is_dir() for root in roots)

    def _targets(self, session, item: dict, stats: dict):
        """Yield (file, [(from, to), ...]) for each thing in a download."""
        downloaded = Path(item["downloaded_to"])

        if item["kind"] == "raw":
            for path in sorted(p for p in downloaded.iterdir() if p.is_file()):
                record, problem = self._match_fits(session, path, item["name"])
                if record:
                    yield path, [(path, Path(record.folder) / record.file)]
                else:
                    stats["unmatched"].append(f"{item['name']}/{path.name}: {problem}")

        elif item["kind"] == "processed":
            record = session.query(ProcessedFile).join(
                S3BackupProcessedFileRecord, S3BackupProcessedFileRecord.processed_file_id == ProcessedFile.id
            ).filter(S3BackupProcessedFileRecord.s3_key == item["key"]).first()
            if not record:
                stats["unmatched"].append(f"{item['name']}: not in the catalog")
                return
            target = Path(record.file_path)
            if downloaded.is_dir():
                # A project folder, or an .xosm file with its .data folder
                yield downloaded, [
                    (path, target.with_suffix(".data") if path.suffix == ".data" else target)
                    for path in sorted(downloaded.iterdir())
                ]
            else:
                yield downloaded, [(downloaded, target)]

        else:
            notes_dir = Path(self.config.paths.notes_dir)
            folder = notes_dir / ("Imaging_Sessions" if item["kind"] == "session_note" else "Processing_Sessions")
            existing = next(folder.rglob(downloaded.name), None) if folder.is_dir() else None
            # Both kinds are kept in folders by year, which the ID starts with
            yield downloaded, [(downloaded, existing or folder / downloaded.name[:4] / downloaded.name)]

    @staticmethod
    def _match_fits(session, path: Path, session_id: str):
        """Find the catalog entry for a frame by name and capture time.

        The name isn't enough: a session can have several files with the same
        name, and files are renamed when sessions are reorganized. Checksums
        don't help, because headers are updated after cataloging.
        """
        copy = COPY_NAME.fullmatch(path.name)
        name = copy[1] + copy[2] if copy else path.name
        records = session.query(FitsFile).filter(FitsFile.file == name).all()
        if not records:
            return None, "not in the catalog"

        captured = _capture_time(path)
        if captured is None:
            same_session = [r for r in records if r.imaging_session_id == session_id]
            if len(same_session) == 1 and not copy and not (path.with_name(f"{path.stem}__copy2{path.suffix}")).exists():
                return same_session[0], None
            return None, "no capture time to identify it by"

        # The catalog has capture times without seconds
        minute = captured.replace(second=0, microsecond=0)
        matches = [r for r in records if r.obs_timestamp and r.obs_timestamp.replace(second=0, microsecond=0) == minute]
        same_session = [r for r in matches if r.imaging_session_id == session_id]
        matches = same_session or matches
        if len(matches) == 1:
            return matches[0], None
        return None, "several matches in the catalog" if matches else "the catalog has a different frame with this name"

    # ---- What was requested and downloaded ----

    def _load_state(self) -> Dict[str, dict]:
        state = {"requested": {}, "downloaded": {}}
        try:
            saved = json.loads((self.folder / STATE_FILE).read_text())
            state.update({key: dict(saved.get(key, {})) for key in state})
        except FileNotFoundError:
            pass
        except (OSError, ValueError, AttributeError, TypeError) as e:
            logger.warning(f"Ignoring {self.folder / STATE_FILE}: {e}")
        return state

    def _save_state(self, section: str, item_id: str, value: Optional[dict]):
        """Save one entry, or delete it if value is None."""
        with _state_lock:
            state = self._load_state()
            if value is None:
                state[section].pop(item_id, None)
            else:
                state[section][item_id] = value
            self.folder.mkdir(parents=True, exist_ok=True)
            temp_path = self.folder / f"{STATE_FILE}.tmp"
            temp_path.write_text(json.dumps(state, indent=2))
            temp_path.replace(self.folder / STATE_FILE)


def _capture_time(path: Path) -> Optional[datetime]:
    from astropy.io import fits
    try:
        value = fits.getheader(path).get("DATE-OBS")
        # FITS allows more decimals than Python reads
        return datetime.fromisoformat(value[:26]).replace(tzinfo=None) if value else None
    except (OSError, ValueError, TypeError):
        return None


def _copy_new(source: Path, target: Path):
    """Copy a file or folder without ever replacing something or leaving half a copy."""
    target.parent.mkdir(parents=True, exist_ok=True)
    temp = target.with_name(f".{target.name}.restoring")
    try:
        if source.is_dir():
            shutil.rmtree(temp, ignore_errors=True)
            shutil.copytree(source, temp)
            if os.path.lexists(target):
                raise FileExistsError(target)
            temp.rename(target)
        else:
            shutil.copy2(source, temp)
            # Unlike a rename, this fails if the target exists
            os.link(temp, target)
    finally:
        if temp.is_dir():
            shutil.rmtree(temp, ignore_errors=True)
        else:
            temp.unlink(missing_ok=True)
