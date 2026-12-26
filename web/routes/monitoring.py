"""
Monitoring routes with database persistence.
"""

import asyncio
import logging
import sys
from datetime import datetime
from pathlib import Path
from typing import Optional

from fastapi import APIRouter, HTTPException, Body
from pydantic import BaseModel

import web.routes.operations as operations
from file_monitor import FileMonitor, IGNORE_NEWER_DEFAULT, IGNORE_NEWER_SETTING
from models import FitsFile

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/monitoring")

# Global monitoring state
monitoring_task: Optional[asyncio.Task] = None
monitoring_enabled = False
last_scan = None
files_detected = 0


class MonitoringConfigModel(BaseModel):
    """Monitoring configuration model."""
    enabled: bool
    interval_minutes: int
    ignore_files_newer_than_minutes: int


class ImportFailed(Exception):
    """A step of the automatic import failed."""


async def _run_step(name: str, operation, *args) -> dict:
    """Run one import step and return its task status. Raises ImportFailed if it failed."""
    task_id = f"auto_{name}_{datetime.now().strftime('%Y%m%d_%H%M%S')}"
    await operation(task_id, *args)
    status = operations.bg_tasks.get_task_status(task_id)
    # Migration reports a failure when every file scored 0. Trying again won't help.
    if status.get('status') != 'completed' and not status.get('nothing_validated'):
        raise ImportFailed(status.get('message', f'{name} failed'))
    return status


async def import_new_files(file_monitor, unfinished: bool = False) -> bool:
    """
    Run scan → validate → migrate for the new files in quarantine.

    Files only stop being new once they have been scanned. If a step fails, the
    next check tries again.

    Args:
        file_monitor: FileMonitor that keeps track of the files already handled
        unfinished: True if files from an earlier import still need validating
            and migrating

    Returns:
        True if the import has to be finished on the next check
    """
    global files_detected

    if operations.bg_tasks.is_operation_in_progress():
        logger.info("Another operation is running, checking quarantine again next time")
        return unfinished

    new_files = file_monitor.scan_for_new_files()
    if unfinished and file_monitor.upload_in_progress():
        return True
    if not new_files and not unfinished:
        logger.info("No new raw files")
        return False

    try:
        if new_files:
            files_detected = len(new_files)
            logger.info(f"{len(new_files)} new file(s) detected, starting scan → validate → migrate")
            scan = await _run_step('scan', operations.run_scan_operation, new_files)
            read_files = scan.get('read_files', [])
            file_monitor.mark_handled(read_files)

            unread = len(new_files) - len(read_files)
            if unread:
                logger.warning(f"{unread} new file(s) could not be read, trying again next time")

            unfinished = unfinished or scan.get('results', {}).get('added', 0) > 0

        if unfinished:
            await _run_step('validate', operations.run_validation_operation, True)
            await _run_step('migrate', operations.run_migration_operation)
            logger.info("Automatic import complete: scan → validate → migrate")
        return False

    except Exception as e:
        logger.error(f"Automatic import failed, trying again next time: {e}")
        if any(text in str(e) for text in ('disk I/O error', 'malformed', 'readonly database')):
            logger.error(
                "The database could not be read or written. If its drive was disconnected or "
                "remounted, check the drive and restart astro_cat."
            )
        return True


def get_catalog_state(db_service, quarantine_dir: str):
    """
    Get what an earlier run already did with the files in quarantine.

    Returns:
        Tuple of (paths of cataloged files, True if any still need validating)
    """
    session = db_service.db_manager.get_session()
    try:
        rows = session.query(FitsFile.folder, FitsFile.file, FitsFile.validation_score).filter(
            FitsFile.folder.startswith(str(quarantine_dir), autoescape=True)
        ).all()
        return {str(Path(row.folder) / row.file) for row in rows}, any(row.validation_score is None for row in rows)
    finally:
        session.close()


async def periodic_scan_task(interval_minutes: int, initial_delay_minutes: int = 0):
    """
    Periodic scanning task with optional initial delay.

    Each check imports the files in quarantine that aren't cataloged yet.
    Files left over from before the start count as new.

    Upload tokens (.upload_token.<machine>) are respected automatically via
    FileMonitor: if any token is present, the files are picked up by the first
    check after the upload finishes.

    Args:
        interval_minutes: Minutes between checks
        initial_delay_minutes: Minutes to wait before the first check
    """
    global monitoring_enabled, last_scan

    app_module = sys.modules['web.app']
    config = app_module.config
    db_service = app_module.db_service

    # Wait for initial delay if specified
    if initial_delay_minutes > 0:
        logger.info(f"First scan will run in {initial_delay_minutes} minutes")
        await asyncio.sleep(initial_delay_minutes * 60)

    logger.info(f"Periodic scanning active (interval: {interval_minutes} minutes)")

    # One FileMonitor for all checks, because it remembers the files it has handled
    file_monitor = FileMonitor(config, lambda files: None, db_service)
    unfinished = None

    while monitoring_enabled:
        try:
            last_scan = datetime.now().isoformat()
            logger.info("Checking quarantine for new files...")

            if unfinished is None:
                cataloged, unfinished = get_catalog_state(db_service, config.paths.quarantine_dir)
                file_monitor.mark_handled(cataloged)

            unfinished = await import_new_files(file_monitor, unfinished)

            # Catalog processed files on every cycle regardless of raw files.
            try:
                from processed_catalog.cataloger import ProcessedFileCataloger
                processed_cataloger = ProcessedFileCataloger(config.paths.database_path)
                processing_dir = Path(config.paths.processing_dir)
                sessions_to_catalog = processed_cataloger.get_processing_sessions(processing_dir)
                for session_info in sessions_to_catalog:
                    processed_cataloger.catalog_session(session_info)
                stats = processed_cataloger.stats
                if stats['files_cataloged'] or stats['files_updated']:
                    logger.info(
                        f"Processed files: {stats['files_cataloged']} cataloged, "
                        f"{stats['files_updated']} updated"
                    )
            except Exception as e:
                logger.warning(f"Error cataloging processed files: {e}")

        except Exception as e:
            logger.error(f"Error in periodic scan: {e}", exc_info=True)

        # Wait for next interval
        await asyncio.sleep(interval_minutes * 60)


@router.get("/status")
async def get_monitoring_status():
    """Get current monitoring status from database."""
    global monitoring_enabled, last_scan, files_detected
    
    app_module = sys.modules['web.app']
    db_service = app_module.db_service
    
    # Load settings from database
    enabled_db = db_service.get_setting('monitoring.enabled', False)
    interval = db_service.get_setting('monitoring.interval_minutes', 5)
    ignore_newer = db_service.get_setting(IGNORE_NEWER_SETTING, IGNORE_NEWER_DEFAULT)
    
    # Update global state from database
    monitoring_enabled = enabled_db
    
    return {
        "enabled": enabled_db,
        "interval_minutes": interval,
        "ignore_files_newer_than_minutes": ignore_newer,
        "last_scan": last_scan,
        "files_detected": files_detected,
        "next_scan": None  # TODO: Calculate based on last_scan + interval
    }


@router.post("/start")
async def start_monitoring(config: MonitoringConfigModel = Body(...)):
    """Start automatic monitoring with database persistence."""
    global monitoring_task, monitoring_enabled
    
    if monitoring_task and not monitoring_task.done():
        raise HTTPException(status_code=409, detail="Monitoring already running")
    
    app_module = sys.modules['web.app']
    db_service = app_module.db_service
    
    # Save settings to database
    db_service.set_setting('monitoring.enabled', True)
    db_service.set_setting('monitoring.interval_minutes', config.interval_minutes)
    db_service.set_setting(IGNORE_NEWER_SETTING, config.ignore_files_newer_than_minutes)
    
    monitoring_enabled = True
    
    # Start monitoring task
    monitoring_task = asyncio.create_task(periodic_scan_task(config.interval_minutes))
    
    logger.info(f"Monitoring started: {config.interval_minutes}min interval")
    
    return {"message": "Monitoring started", "config": config.dict()}


@router.post("/stop")
async def stop_monitoring():
    """Stop automatic monitoring."""
    global monitoring_task, monitoring_enabled
    
    if not monitoring_task or monitoring_task.done():
        raise HTTPException(status_code=409, detail="Monitoring not running")
    
    app_module = sys.modules['web.app']
    db_service = app_module.db_service
    
    # Save to database
    db_service.set_setting('monitoring.enabled', False)
    
    monitoring_enabled = False
    
    # Cancel task
    monitoring_task.cancel()
    try:
        await monitoring_task
    except asyncio.CancelledError:
        pass
    
    logger.info("Monitoring stopped")
    
    return {"message": "Monitoring stopped"}


@router.put("/config")
async def update_monitoring_config(config: MonitoringConfigModel = Body(...)):
    """Update monitoring configuration in database."""
    app_module = sys.modules['web.app']
    db_service = app_module.db_service
    
    # Save to database
    db_service.set_setting('monitoring.interval_minutes', config.interval_minutes)
    db_service.set_setting(IGNORE_NEWER_SETTING, config.ignore_files_newer_than_minutes)
    
    # If monitoring is running and interval changed, restart it
    global monitoring_task, monitoring_enabled
    if monitoring_enabled and monitoring_task and not monitoring_task.done():
        monitoring_task.cancel()
        try:
            await monitoring_task
        except asyncio.CancelledError:
            pass
        monitoring_task = asyncio.create_task(periodic_scan_task(config.interval_minutes))
        logger.info(f"Monitoring restarted with new interval: {config.interval_minutes}min")
    
    return {"message": "Configuration updated", "config": config.dict()}


async def auto_start_monitoring():
    """
    Auto-start monitoring on app startup if enabled in database.
    
    Waits 60 seconds before starting to allow web server to fully initialize,
    then runs first scan immediately.
    """
    try:
        app_module = sys.modules['web.app']
        db_service = app_module.db_service
        
        enabled = db_service.get_setting('monitoring.enabled', False)
        
        if enabled:
            interval = db_service.get_setting('monitoring.interval_minutes', 5)
            ignore_newer = db_service.get_setting(IGNORE_NEWER_SETTING, IGNORE_NEWER_DEFAULT)
            
            config = MonitoringConfigModel(
                enabled=True,
                interval_minutes=interval,
                ignore_files_newer_than_minutes=ignore_newer
            )
            
            # Start monitoring with 60 second delay - DON'T await
            # This prevents blocking the web server startup
            asyncio.create_task(start_monitoring_with_delay(config, delay_seconds=60))
            
            logger.info(f"✓ Monitoring will auto-start in 60 seconds (interval: {interval} minutes)")
        else:
            logger.info("Monitoring not auto-started (disabled in database)")
            
    except Exception as e:
        logger.error(f"Error auto-starting monitoring: {e}", exc_info=True)


async def start_monitoring_with_delay(config: MonitoringConfigModel, delay_seconds: int = 60):
    """
    Start monitoring after a delay to prevent blocking server startup.
    First scan runs immediately after the delay period.
    
    Args:
        config: Monitoring configuration
        delay_seconds: Seconds to wait before starting monitoring (default: 60)
    """
    global monitoring_task, monitoring_enabled
    
    try:
        # Wait before starting
        logger.info(f"Monitoring startup in {delay_seconds} seconds...")
        await asyncio.sleep(delay_seconds)
        
        # Check if monitoring was manually started/stopped while waiting
        if monitoring_task and not monitoring_task.done():
            logger.info("Monitoring already started manually, skipping auto-start")
            return
        
        # Save settings to database
        app_module = sys.modules['web.app']
        db_service = app_module.db_service
        
        db_service.set_setting('monitoring.enabled', True)
        db_service.set_setting('monitoring.interval_minutes', config.interval_minutes)
        db_service.set_setting(IGNORE_NEWER_SETTING, config.ignore_files_newer_than_minutes)
        
        monitoring_enabled = True

        # Use the full interval as the initial delay so that the first automatic
        # check fires after one complete interval rather than immediately.  This
        # prevents the auto-scan from overlapping with a manual scan the user may
        # run right after restarting the server.
        monitoring_task = asyncio.create_task(
            periodic_scan_task(config.interval_minutes,
                               initial_delay_minutes=config.interval_minutes)
        )

        logger.info(
            f"✓ Monitoring started: {config.interval_minutes}min interval, "
            f"first automatic check in {config.interval_minutes} minute(s)"
        )
        
    except Exception as e:
        logger.error(f"Error starting delayed monitoring: {e}", exc_info=True)