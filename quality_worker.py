"""
Measures the stars in new light frames in the background, after they are imported.

The measuring itself is in star_quality.py. It runs as a separate program with
a low priority, so that the web pages and imports aren't slowed down.
"""

import importlib.util
import json
import logging
import os
import subprocess
import sys
import threading
from datetime import datetime
from pathlib import Path
from typing import Dict, List

from sqlalchemy import or_

import star_quality
from models import FitsFile, FrameQuality

logger = logging.getLogger(__name__)

PAUSE = 0.4  # seconds between frames, for others that need the drive
CHECK_EVERY = 30
BUSY_CHECK = 5


class QualityWorker:
    """Measures waiting frames one at a time, newest first, while the web interface runs."""

    def __init__(self, db_manager, quarantine: str, conditions, busy):
        self.db_manager = db_manager
        self.quarantine = Path(quarantine)
        self.conditions = conditions  # which files are usable light frames
        self.busy = busy  # whether files are being uploaded, imported or moved
        self.state = 'idle'  # or measuring, waiting, off
        self.done = 0  # since it was last idle
        self._queue: List[int] = []
        self._outdated = True  # whether the queue has to be looked up again
        self._missing = set()  # files that weren't there, for example because the drive isn't connected
        self._program = None
        self._stop = threading.Event()

    def start(self) -> None:
        if importlib.util.find_spec('sep') is None:
            self.state = 'off'
            logger.warning("New frames aren't measured, because the package 'sep' is missing. "
                           "Install it with: pip install -r requirements.txt")
            return
        threading.Thread(target=self._run, name='frame-quality', daemon=True).start()

    def stop(self) -> None:
        self._stop.set()
        self._end_program()

    def status(self) -> Dict:
        return {'state': self.state, 'done': self.done, 'total': self.done + len(self._queue)}

    def _run(self) -> None:
        delay = CHECK_EVERY / 3  # the rest of the program starts first
        while not self._stop.wait(delay):
            try:
                delay = self._step()
            except Exception as e:
                logger.error(f"Measuring frames stopped for now: {e}", exc_info=True)
                self._outdated, delay = True, CHECK_EVERY

    def _step(self) -> float:
        """Measure one frame. Returns how long to wait before the next."""
        if self.busy():
            # Files may be added or moved now, so look again afterwards
            self.state = 'waiting' if self._queue else 'idle'
            self._outdated = True
            self._missing.clear()
            return BUSY_CHECK
        if self._outdated or not self._queue:
            self._queue, self._outdated = self._waiting(), False
        if not self._queue:
            self.state, self.done = 'idle', 0
            self._end_program()
            return CHECK_EVERY

        self.state = 'measuring'
        self._measure(self._queue[0])
        self._queue.pop(0)
        self.done += 1
        return PAUSE

    def _waiting(self) -> List[int]:
        with self.db_manager.get_session() as db:
            rows = db.query(FitsFile.id, FitsFile.folder).outerjoin(
                FrameQuality, FrameQuality.fits_file_id == FitsFile.id
            ).filter(
                *self.conditions, or_(FrameQuality.version.is_(None), FrameQuality.version < star_quality.VERSION)
            ).order_by(FitsFile.obs_timestamp.desc()).all()
        # Files in quarantine are about to be moved
        return [i for i, folder in rows if i not in self._missing
                and self.quarantine not in (Path(folder or ''), *Path(folder or '').parents)]

    def _measure(self, file_id: int) -> None:
        with self.db_manager.get_session() as db:
            row = db.query(FitsFile.folder, FitsFile.file).filter(FitsFile.id == file_id).first()
        if not row:
            return
        path = Path(row.folder or '', row.file)
        if not path.is_file():
            self._missing.add(file_id)
            return
        figures = self._ask(path)
        if self._stop.is_set():
            return
        if figures.get('error'):
            logger.warning(f"Could not measure {path}: {figures['error']}")
        if figures.get('parts'):
            figures['parts'] = json.dumps(figures['parts'])
        with self.db_manager.get_session() as db:
            # The file may have been deleted while we waited
            if db.query(FitsFile.id).filter(FitsFile.id == file_id).first():
                db.merge(FrameQuality(fits_file_id=file_id, **{
                    'error': None, **figures, 'version': star_quality.VERSION, 'measured_at': datetime.now()}))
                db.commit()

    def _ask(self, path: Path) -> Dict:
        if not self._program or self._program.poll() is not None:
            self._program = subprocess.Popen(
                [sys.executable, star_quality.__file__], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                env={**os.environ, 'OMP_NUM_THREADS': '1', 'OPENBLAS_NUM_THREADS': '1'})
        try:
            self._program.stdin.write(f'{path}\n')
            self._program.stdin.flush()
            answer = self._program.stdout.readline()
        except OSError:
            answer = ''
        # A file that crashes the program must not be tried forever
        return json.loads(answer) if answer else {'error': 'Measuring this file ended unexpectedly'}

    def _end_program(self) -> None:
        program, self._program = self._program, None
        if program:
            program.kill()
            program.wait()
