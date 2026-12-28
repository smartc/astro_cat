"""
Quality of the light frames.
"""

import sys

from fastapi import APIRouter

router = APIRouter(prefix="/api/quality")


@router.get("/status")
def get_quality_status() -> dict:
    """What the background measuring is doing: state, and how many frames are done of how many."""
    worker = sys.modules['web.app'].quality_worker
    return worker.status() if worker else {'state': 'off', 'done': 0, 'total': 0}
