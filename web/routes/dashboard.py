"""
Dashboard and static page routes.
"""

import logging
import re
import shlex
import sys
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse

from models import FitsFile
from web.background_tasks import is_operation_in_progress

logger = logging.getLogger(__name__)

router = APIRouter()

STATIC_REF = re.compile(r'((?:src|href)="/(static/[^"?#]+\.(?:js|css)))"')


def render_page(filename: str) -> HTMLResponse:
    """Serve a static HTML page with a version tag on its script/style URLs.

    The tag changes whenever the file does, so a browser holding an old cached
    copy (including ones cached before we sent Cache-Control) fetches the new one.
    """
    def add_version(match):
        try:
            stat = Path(match.group(2)).stat()
        except OSError:
            return match.group(0)
        return f'{match.group(1)}?v={stat.st_mtime_ns:x}-{stat.st_size:x}"'

    html = Path("static", filename).read_text(encoding="utf-8")
    return HTMLResponse(
        STATIC_REF.sub(add_version, html),
        headers={"Cache-Control": "no-cache"},
    )


@router.get("/", response_class=HTMLResponse)
async def dashboard():
    """Main dashboard page."""
    dashboard_file = Path("static/dashboard.html")
    if not dashboard_file.exists():
        raise HTTPException(status_code=404, detail="Dashboard file not found")
    return render_page("dashboard.html")


@router.get("/api/warnings")
def get_warnings():
    """Problems with the setup, to show at the top of the page."""
    warnings = []
    files = sys.modules['web.app'].db_manager.files_open_to_others()
    if files:
        warnings.append({
            "text": "Other users of the AstroCat server can open the database, which holds your password hash. "
                    "To limit it to your own user, run this on the server:",
            "command": "chmod 600 " + " ".join(shlex.quote(name) for name in files),
        })
    return warnings


@router.get("/health")
async def health_check(request: Request):
    """Health check endpoint."""
    try:
        # Get module globals using sys.modules
        app_module = sys.modules['web.app']
        db_manager = app_module.db_manager
        
        session = db_manager.get_session()
        try:
            total_files = session.query(FitsFile).count()
        finally:
            session.close()
        
        if not request.state.user:
            # No details without a login
            return {"status": "healthy"}
        return {
            "status": "healthy",
            "timestamp": datetime.now().isoformat(),
            "total_files": total_files,
            "operation_in_progress": is_operation_in_progress()
        }
    except Exception as e:
        logger.error(f"Health check failed: {e}")
        if not request.state.user:
            return {"status": "unhealthy"}
        return {
            "status": "unhealthy",
            "error": str(e),
            "timestamp": datetime.now().isoformat()
        }


@router.get("/imaging-session", response_class=HTMLResponse)
@router.get("/processing-set", response_class=HTMLResponse)
async def session_page():
    """The page of one imaging session or processing set, whose ID is in the address."""
    return render_page("session.html")


@router.get("/editor", response_class=HTMLResponse)
async def markdown_editor():
    """Markdown editor for processing sets."""
    return render_page("editor.html")


@router.get("/imaging-editor", response_class=HTMLResponse)
async def imaging_session_markdown_editor():
    """Markdown editor for imaging sessions."""
    return render_page("editor.html")


@router.get("/database-viewer", response_class=HTMLResponse)
async def database_viewer():
    """Database browser with header."""
    return render_page("database-viewer.html")

@router.get("/file-browser", response_class=HTMLResponse)
async def file_browser():
    """File browser with WebDAV iframe."""
    return render_page("file-browser.html")

@router.get("/s3-backup-viewer", response_class=HTMLResponse)
async def s3_backup_viewer():
    """S3 Backup interface with header."""
    return render_page("s3-backup-viewer.html")