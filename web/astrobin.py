"""
AstroBin's numbers for equipment.
"""

import re
from typing import Optional

from fastapi import HTTPException


def read_id(text: str, kind: str) -> Optional[int]:
    """The number in what someone typed: the number itself, or the address of the page of a filter, telescope or camera."""
    text = text.strip()
    if not text:
        return None
    found = re.fullmatch(r'(\d{1,9})', text) or re.search(rf'astrobin\.com/\S*?/{kind}/(\d{{1,9}})(?:\D|$)', text)
    if not found:
        raise HTTPException(status_code=422, detail=f"Enter the {kind}'s number on AstroBin, or the address of its page there")
    return int(found[1])
