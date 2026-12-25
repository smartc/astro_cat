"""Progress tracking for background S3 backups, shown on the S3 backup page."""

import threading
import time
from typing import Callable, Dict, Iterable, Iterator, List, Optional


class BackupProgress:
    """Tracks one backup run.

    Written by the backup thread and boto3's upload threads, and read by the
    web server, so every access goes through the lock.
    """

    def __init__(self, noun: str = "files"):
        self.noun = noun
        self._lock = threading.Lock()
        self._started = time.monotonic()
        self._total: Optional[int] = None
        self._finished = 0
        self._weights: List[float] = []
        self._stats: Dict = {}
        self._last_error: Optional[str] = None
        self._clear_item()

    def _clear_item(self):
        self._item: Optional[str] = None
        self._stage: Optional[str] = None
        self._stage_done = 0
        self._stage_total = 0
        self._stage_started = time.monotonic()

    def track(self, items: Iterable, name: Callable, stats: Dict,
              size: Optional[Callable] = None) -> Iterator:
        """Yield each item, counting it as finished when the loop moves on.

        With `size`, overall progress is weighted by it rather than by count.
        """
        items = list(items)
        weights = [size(i) for i in items] if size else []
        if not sum(weights):
            weights = [1] * len(items)

        with self._lock:
            self._total = len(items)
            self._weights = weights
            self._stats = stats
            self._started = time.monotonic()

        for item in items:
            with self._lock:
                self._clear_item()
                self._item = name(item)
            yield item
            with self._lock:
                self._finished += 1
                self._clear_item()

    def compressing(self, current: int, total: int, file_name: str = ""):
        """Callback for S3BackupManager.create_session_archive."""
        with self._lock:
            self._set_stage("compressing", total)
            self._stage_done = current

    def uploading(self, sent: int, total: int):
        """Callback for S3BackupManager.upload_archive.

        `sent` is the bytes since the last call. boto3 makes it negative when
        it retries a part.
        """
        with self._lock:
            self._set_stage("uploading", total)
            self._stage_done += sent

    def _set_stage(self, stage: str, total: int):
        if self._stage != stage:
            self._stage = stage
            self._stage_done = 0
            self._stage_started = time.monotonic()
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

            # Compressing and uploading each count as half of a session
            item_fraction = {
                "compressing": stage_fraction / 2,
                "uploading": 0.5 + stage_fraction / 2,
            }.get(self._stage, 0)

            total_weight = sum(self._weights)
            done_weight = sum(self._weights[:self._finished])
            if self._finished < len(self._weights):
                done_weight += self._weights[self._finished] * item_fraction
            fraction = done_weight / total_weight if total_weight else 0

            # Too rough to show until one item has gone all the way through
            seconds_left = None
            if self._finished and 0 < fraction < 1:
                seconds_left = round((now - self._started) * (1 - fraction) / fraction)

            rate = None
            stage_seconds = now - self._stage_started
            if self._stage == "uploading" and stage_done and stage_seconds >= 1:
                rate = round(stage_done / stage_seconds)

            return {
                "noun": self.noun,
                "total": self._total,
                "finished": self._finished,
                "failed": self._stats.get("failed", 0),
                "last_error": self._last_error,
                "percent": round(fraction * 100, 1),
                "seconds_left": seconds_left,
                "item": self._item,
                "stage": self._stage,
                "stage_done": stage_done,
                "stage_total": self._stage_total,
                "stage_percent": round(stage_fraction * 100, 1),
                "upload_bytes_per_second": rate,
            }
