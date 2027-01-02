"""
FastAPI application initialization for FITS Cataloger.
"""

import asyncio
import logging
import os
import subprocess
import sys
from pathlib import Path

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles


def get_service_bind_host():
    """Get the bind host for secondary services.

    Uses ASTROCAT_BIND_HOST env var if set, otherwise defaults to '127.0.0.1'.
    Examples:
        127.0.0.1 - localhost only (default, secure for reverse proxy)
        0.0.0.0   - all interfaces (for direct network access)
        192.168.1.100 - specific interface
    """
    return os.environ.get('ASTROCAT_BIND_HOST', '127.0.0.1')


def get_service_ports():
    """Get ports for all services from environment variables.

    Returns dict with ports for each service.
    """
    return {
        'db_browser': int(os.environ.get('ASTROCAT_DB_BROWSER_PORT', '8081')),
        'webdav': int(os.environ.get('ASTROCAT_WEBDAV_PORT', '8082')),
        's3_backup': int(os.environ.get('ASTROCAT_S3_BACKUP_PORT', '8083')),
    }

from version import __version__
from config import load_config
from models import DatabaseManager, DatabaseService
from processing_session_manager import ProcessingSessionManager
from webdav_server import start_webdav_server, stop_webdav_server
from web.login_gate import LoginGate
from web.routes import processed_files

# Setup logging (will be reconfigured after loading config)
logging.basicConfig(level=logging.WARNING)
logger = logging.getLogger(__name__)

# Global configuration and services (initialized on startup)
config = None
db_manager = None
db_service = None
cameras = []
telescopes = []
filter_mappings = {}
processing_manager = None
sqlite_web_process = None
webdav_server = None
s3_backup_process = None
sky_worker = None
quality_worker = None
scheduler_watcher = None

app = FastAPI(
    title="FITS Cataloger",
    description="Astrophotography Image Management System",
    version=__version__
)

# Static files
app.mount("/static", StaticFiles(directory="static"), name="static")


@app.middleware("http")
async def revalidate_static_files(request, call_next):
    """Make browsers revalidate static JS/CSS on each load (cheap 304 via ETag).

    Without this, heuristic caching can serve an old component script alongside
    a new one after an update, breaking the Vue app until a hard refresh.
    """
    response = await call_next(request)
    if request.url.path.startswith("/static/"):
        response.headers["Cache-Control"] = "no-cache"
    return response


# Added last, so it runs before everything else
app.add_middleware(LoginGate)


def get_globals():
    """Return a dictionary of global application state."""
    return {
        'config': config,
        'db_manager': db_manager,
        'db_service': db_service,
        'cameras': cameras,
        'telescopes': telescopes,
        'filter_mappings': filter_mappings,
        'processing_manager': processing_manager
    }


def start_sqlite_web(db_path: str, port: int = 8081):
    """Start sqlite_web in a separate process."""
    global sqlite_web_process
    try:
        bind_host = get_service_bind_host()
        logger.info(f"Starting sqlite_web on {bind_host}:{port}...")
        sqlite_web_process = subprocess.Popen(
            [sys.executable, "-m", "sqlite_web", db_path,
             "--host", bind_host,
             "--port", str(port),
             "--url-prefix", "/db-browser",  # its path in web/routes/proxy.py
             "--no-browser"],
            # Not a pipe: nothing reads it, so it would fill up and block
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL
        )
        logger.info(f"✓ sqlite_web started - Database browser at http://{bind_host}:{port}")
    except Exception as e:
        logger.warning(f"Could not start sqlite_web: {e}")
        logger.warning("Install with: pip install sqlite-web")


def start_s3_backup_web(port: int = 8083):
    """Start S3 backup web interface."""
    global s3_backup_process
    try:
        bind_host = get_service_bind_host()
        logger.info(f"Starting S3 backup web interface on {bind_host}:{port}...")
        s3_backup_process = subprocess.Popen(
            [sys.executable, "-m", "s3_backup.run_web"],
            stdout=None,  # Changed from subprocess.PIPE
            stderr=None   # Changed from subprocess.PIPE
        )
        logger.info(f"✓ S3 backup interface at http://{bind_host}:{port}")
    except Exception as e:
        logger.warning(f"Could not start S3 backup interface: {e}")
        

async def keep_s3_backup_web_running():
    """Start the S3 backup interface again if it stops.

    It exits if AWS can't be reached when it starts, for example because the
    network isn't up yet after a reboot.
    """
    while True:
        await asyncio.sleep(60)
        if s3_backup_process and s3_backup_process.poll() is not None:
            logger.warning("The S3 backup interface stopped. Starting it again")
            start_s3_backup_web(port=get_service_ports()['s3_backup'])


def restart_s3_backup_web():
    """Restart S3 backup web interface."""
    global s3_backup_process

    ports = get_service_ports()

    # Stop existing
    if s3_backup_process:
        try:
            s3_backup_process.terminate()
            s3_backup_process.wait(timeout=3)
        except:
            pass

    # Restart
    start_s3_backup_web(port=ports['s3_backup'])


@app.on_event("startup")
async def startup_event():
    """Initialize application on startup with enhanced error checking."""
    global config, db_manager, db_service, cameras, telescopes, filter_mappings, processing_manager, webdav_server, sky_worker, quality_worker, scheduler_watcher
    
    try:
        logger.info("=" * 60)
        logger.info("FITS Cataloger Web Interface Starting")
        logger.info("=" * 60)
        
        # Load configuration
        logger.info("Loading configuration...")
        config, cameras, telescopes, filter_mappings = load_config()

        # Reconfigure logging based on config
        log_level = getattr(logging, config.logging.level.upper(), logging.INFO)
        logging.getLogger().setLevel(log_level)

        logger.info(f"✓ Configuration loaded")
        logger.info(f"  - Cameras: {len(cameras)}")
        logger.info(f"  - Telescopes: {len(telescopes)}")
        logger.info(f"  - Filter mappings: {len(filter_mappings)}")
        
        # Initialize database
        logger.info("Initializing database connection...")
        db_manager = DatabaseManager(config.database.connection_string)
        db_manager.create_tables()
        logger.info(f"✓ Database connected: {config.database.connection_string}")
        
        # Create database service
        db_service = DatabaseService(db_manager)
        logger.info("✓ Database service initialized")

        # Initialize equipment tables in database
        from cli.utils import load_equipment, load_filters
        cameras, telescopes = load_equipment(db_service, cameras, telescopes)
        filter_mappings = load_filters(db_service, config.equipment)
        logger.info("✓ Equipment tables initialized")
        
        # Initialize processing set manager (needs config AND db_service)
        logger.info("Initializing processing set manager...")
        processing_manager = ProcessingSessionManager(config, db_service)
        logger.info("✓ Processing set manager initialized")

        # Load dashboard cache
        logger.info("Loading dashboard statistics cache...")
        from web import dashboard_cache
        dashboard_cache.load_cache()
        cache_age = dashboard_cache.get_cache_age()
        if cache_age is not None:
            logger.info(f"✓ Dashboard cache loaded (age: {cache_age/3600:.1f} hours)")
        else:
            logger.info("✓ Dashboard cache initialized (empty)")
        
        # Get service ports from environment
        ports = get_service_ports()

        if get_service_bind_host() not in ('127.0.0.1', 'localhost', '::1'):
            logger.warning(
                "ASTROCAT_BIND_HOST opens the database browser, WebDAV and S3 backup ports to "
                "other computers. The login does not protect those ports."
            )

        # Start WebDAV server (add this near the end, before the final success message)
        if config and config.paths.processing_dir:
            try:
                from pathlib import Path
                from webdav_server import start_webdav_server

                processing_dir = Path(config.paths.processing_dir)
                webdav_server = start_webdav_server(
                    processing_dir, port=ports['webdav'], restore_dir=Path(config.paths.restore_folder)
                )
                if webdav_server:
                    logger.info("✓ WebDAV server ready for file access")
                else:
                    logger.warning("! WebDAV server failed to start - file access unavailable")
            except Exception as e:
                logger.error(f"Failed to start WebDAV server: {e}")
                logger.warning("Continuing without WebDAV file access")


        # Start sqlite_web for database management
        db_path = Path(config.paths.database_path)
        if db_path.exists():
            start_sqlite_web(str(db_path), port=ports['db_browser'])


        # Start S3 backup interface
        start_s3_backup_web(port=ports['s3_backup'])
        # Kept in a variable, or it could be garbage collected
        app.state.s3_backup_watcher = asyncio.create_task(keep_s3_backup_web_running())

        # Start solving frames in the background, if that is turned on
        from file_monitor import FileMonitor
        from sky_solver import SkySolver
        from web.routes.overview import light_frames
        upload_in_progress = FileMonitor(config, lambda files: None).upload_in_progress
        sky_worker = SkySolver(db_manager, config.paths.quarantine_dir, light_frames(), upload_in_progress)
        sky_worker.start()

        # Measure new frames in the background, once an import is finished
        from quality_worker import QualityWorker
        from web.background_tasks import operation_running
        quality_worker = QualityWorker(db_manager, config.paths.quarantine_dir, light_frames(),
                                       lambda: upload_in_progress() or operation_running())
        quality_worker.start()

        # Read Target Scheduler on the computers at the telescopes, whenever they are on
        from target_scheduler import Watcher
        scheduler_watcher = Watcher(db_manager, db_service)
        scheduler_watcher.start()

        logger.info("=" * 60)
        logger.info("Web interface ready!")
        logger.info("Open your browser to: http://localhost:8000")
        logger.info("=" * 60)

        # Auto-start monitoring if enabled
        from web.routes import monitoring
        await monitoring.auto_start_monitoring()
        
    except Exception as e:
        logger.error(f"Failed to initialize application: {e}", exc_info=True)
        raise


@app.on_event("shutdown")
async def shutdown_event():
    """Cleanup on shutdown."""
    global db_manager, sqlite_web_process, webdav_server
    
    logger.info("Shutting down web interface...")

    if sky_worker:
        sky_worker.stop()
    if quality_worker:
        quality_worker.stop()
    if scheduler_watcher:
        scheduler_watcher.stop()
    
    # Stop sqlite_web
    if sqlite_web_process:
        try:
            sqlite_web_process.terminate()
            sqlite_web_process.wait(timeout=5)
            logger.info("✓ Database browser stopped")
        except Exception as e:
            logger.warning(f"Error stopping sqlite_web: {e}")

    # Stop S3 backup interface
    if hasattr(app.state, "s3_backup_watcher"):
        app.state.s3_backup_watcher.cancel()
    if s3_backup_process:
        try:
            s3_backup_process.terminate()
            s3_backup_process.wait(timeout=5)
            logger.info("✓ S3 backup interface stopped")
        except Exception as e:
            logger.warning(f"Error stopping S3 backup interface: {e}")
    
    if db_manager:
        db_manager.close()
        logger.info("✓ Database connection closed")

    # Stop WebDAV server
    if webdav_server:
        from webdav_server import stop_webdav_server
        stop_webdav_server()
    
    logger.info("Shutdown complete")

@app.get("/api/version")
async def get_version():
    return {"version": __version__}


# ============================================================================
# IMPORT AND REGISTER ROUTES
# ============================================================================

# Import all route modules
from web.routes import (
    dashboard,
    files,
    stats,
    operations,
    monitoring,
    imaging_sessions,
    processing_sessions,
    equipment,
    config as config_routes,
    database,
    webdav,
    proxy,
    review_queue,
    session_search,
    overview,
    login,
    passkeys,
    sky,
    quality, filters, final_images, planner, acquisition, wish_list, projects, sites as site_routes,
)

# Register all routers
app.include_router(dashboard.router)
app.include_router(files.router)
app.include_router(stats.router)
app.include_router(operations.router)
app.include_router(monitoring.router)
app.include_router(imaging_sessions.router)
app.include_router(processing_sessions.router)
app.include_router(equipment.router)
app.include_router(config_routes.router)
app.include_router(database.router)
app.include_router(webdav.router)
app.include_router(processed_files.router)
app.include_router(proxy.router)
app.include_router(review_queue.router)
app.include_router(session_search.router)
app.include_router(overview.router)
app.include_router(login.router)
app.include_router(passkeys.router)
app.include_router(sky.router)
app.include_router(quality.router)
app.include_router(filters.router)
app.include_router(final_images.router)
app.include_router(planner.router)
app.include_router(acquisition.router)
app.include_router(wish_list.router)
app.include_router(projects.router)
app.include_router(site_routes.router)

logger.info("✓ All routes registered")