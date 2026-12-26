"""Progress tracking for background S3 backups, shown on the S3 backup page."""

import threading
import time
from collections import deque
from typing import Callable, Deque, Dict, Iterable, Iterator, List, Optional, Tuple

# Upload speed is averaged over this long, so it's live but doesn't jump around
RATE_SECONDS = 20
# Time left is too rough to show before this
MIN_ESTIMATE_SECONDS = 30


class BackupStopped(Exception):
    """Raised inside a running backup after the user asks it to stop."""


class BackupProgress:
    """Tracks one backup run.

    Written by the backup thread and boto3's upload threads, and read by the
    web server, so every access goes through the lock.
    """

    def __init__(self, noun: str = "files", downloading: bool = False):
        """With `downloading`, `uploading` counts bytes received instead of sent."""
        self.noun = noun
        self.downloading = downloading
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._started = time.monotonic()
        self._total: Optional[int] = None
        self._finished = 0
        self._weights: List[float] = []
        self._stats: Dict = {}
        self._last_error: Optional[str] = None
        self._sent = 0
        self._sent_samples: Deque[Tuple[float, int]] = deque()
        self._sizes_are_uploads = False
        self._note: Optional[str] = None
        self._clear_item()

    def stop(self):
        """Ask the backup to stop. It ends at its next progress report."""
        self._stop.set()

    @property
    def stopping(self) -> bool:
        return self._stop.is_set()

    def check_stopped(self):
        if self.stopping:
            raise BackupStopped("Backup stopped")

    def _clear_item(self):
        self._item: Optional[str] = None
        self._stage: Optional[str] = None
        self._stage_done = 0
        self._stage_total = 0
        self._item_sent = 0
        self._file: Optional[str] = None
        self._file_number = 0
        self._file_count = 0

    def track(self, items: Iterable, name: Callable, stats: Dict,
              size: Optional[Callable] = None, sizes_are_uploads: bool = False) -> Iterator:
        """Yield each item, counting it as finished when the loop moves on.

        With `size`, overall progress is weighted by it rather than by count.
        Set `sizes_are_uploads` if it is the number of bytes that will be sent,
        not the size before compression. Ends early, setting
        stats["stopped"], if the backup is asked to stop.
        """
        items = list(items)
        weights = []
        for item in items if size else []:
            if self.stopping:
                break
            weights.append(size(item))
        if not sum(weights):
            weights = [1] * len(items)
            sizes_are_uploads = False

        with self._lock:
            self._total = len(items)
            self._weights = weights
            self._sizes_are_uploads = sizes_are_uploads
            self._stats = stats
            self._started = time.monotonic()

        for item in items:
            if self.stopping:
                stats["stopped"] = True
                return
            with self._lock:
                self._clear_item()
                self._item = name(item)
            yield item
            if self.stopping:
                stats["stopped"] = True
                return
            with self._lock:
                self._finished += 1
                self._clear_item()

    def scanning(self, name: str):
        """Report a file being checked before the backup itself starts."""
        self.check_stopped()
        with self._lock:
            self._note = f"Checking {name}"

    def start_file(self, name: str, number: int, count: int):
        """Start on one file of an item whose files are uploaded separately."""
        with self._lock:
            self._set_stage("preparing", 0)
            self._file = name
            self._file_number = number
            self._file_count = count

    def compressing(self, current: int, total: int, file_name: str = ""):
        """Callback for S3BackupManager.create_session_archive."""
        self.check_stopped()
        with self._lock:
            self._set_stage("compressing", total)
            self._stage_done = current

    def working(self, stage: str, done: int, total: int):
        """Report another stage, such as checking or unpacking a download."""
        self.check_stopped()
        with self._lock:
            self._set_stage(stage, total)
            self._stage_done = done

    def uploading(self, sent: int, total: int):
        """Callback for S3BackupManager.upload_archive.

        Raising from here makes boto3 cancel the upload and discard its parts.
        `sent` is the bytes since the last call. boto3 makes it negative when
        it retries a part.
        """
        self.check_stopped()
        with self._lock:
            self._set_stage("uploading", total)
            self._stage_done += sent
            self._item_sent += sent
            self._sent += sent
            now = time.monotonic()
            if not self._sent_samples or now - self._sent_samples[-1][0] >= 1:
                self._sent_samples.append((now, self._sent))
                self._drop_old_samples(now)

    def _drop_old_samples(self, now: float):
        while self._sent_samples and now - self._sent_samples[0][0] > RATE_SECONDS:
            self._sent_samples.popleft()

    def _upload_rate(self, now: float) -> Optional[int]:
        if self._stage != "uploading":
            return None
        self._drop_old_samples(now)
        if not self._sent_samples:
            return 0  # Nothing sent for a while
        since, sent = self._sent_samples[0]
        return max(0, round((self._sent - sent) / (now - since))) if now - since >= 2 else None

    def _set_stage(self, stage: str, total: int):
        if self._stage != stage:
            self._stage = stage
            self._stage_done = 0
        self._stage_total = total

    def failed(self, item: str, error: str):
        with self._lock:
            self._last_error = f"{item}: {error}"

    def snapshot(self) -> Dict:
        """Current progress as JSON-ready values."""
        with self._lock:
            now = time.monotonic()
            stage_done = max(0, min(self._stage_done, self._stage_total))
            stage_fraction = stage_done / self._stage_total if self._stage_total else 0

            total_weight = sum(self._weights)
            finished_weight = sum(self._weights[:self._finished])
            weight = self._weights[self._finished] if self._finished < len(self._weights) else 0

            if self._sizes_are_uploads:
                item_fraction = max(0, min(self._item_sent / weight, 1)) if weight else 0
            else:
                # Compressing and uploading each count as half of a session
                item_fraction = {
                    "compressing": stage_fraction / 2,
                    "uploading": 0.5 + stage_fraction / 2,
                }.get(self._stage, 0)

            fraction = (finished_weight + weight * item_fraction) / total_weight if total_weight else 0

            # When compressing, wait until one session has gone all the way through
            seconds_left = None
            elapsed = now - self._started
            if elapsed >= MIN_ESTIMATE_SECONDS and 0 < fraction < 1 and (
                self._sizes_are_uploads or finished_weight
            ):
                seconds_left = round(elapsed * (1 - fraction) / fraction)

            return {
                "noun": self.noun,
                "downloading": self.downloading,
                "stopping": self.stopping,
                "note": self._note,
                "total": self._total,
                "finished": self._finished,
                "failed": self._stats.get("failed", 0),
                "last_error": self._last_error,
                "percent": round(fraction * 100, 1),
                "seconds_left": seconds_left,
                "item": self._item,
                "file": self._file,
                "file_number": self._file_number,
                "file_count": self._file_count,
                "stage": self._stage,
                "stage_done": stage_done,
                "stage_total": self._stage_total,
                "stage_percent": round(stage_fraction * 100, 1),
                "uploaded_bytes": max(0, self._sent),
                "upload_total_bytes": total_weight if self._sizes_are_uploads else None,
                "upload_bytes_per_second": self._upload_rate(now),
            }
