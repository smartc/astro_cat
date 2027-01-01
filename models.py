"""Database models for FITS Cataloger - Phase 3 (Post-Migration).

This is the Phase 3 version of models.py with all column mapping removed.
After running the Phase 3 migration script, replace models.py with this file.

Changes from Phase 2:
- Removed all Column() name mapping
- ImagingSession now uses 'imaging_sessions' table directly
- Updated foreign key references
- Updated index definitions
- Kept backward compatibility synonyms temporarily with deprecation warnings
- Kept deprecated Session alias temporarily with deprecation warning
"""

import logging
import os
import warnings
from datetime import datetime
from typing import Optional, List, Dict, Tuple

from sqlalchemy import (
    Boolean, DateTime, Float, Integer, LargeBinary, String, Text,
    create_engine, Column, Index, ForeignKey, event, inspect, or_, text
)
from sqlalchemy.ext.declarative import declarative_base
from sqlalchemy.orm import sessionmaker, synonym
from sqlalchemy.sql import func

logger = logging.getLogger(__name__)

Base = declarative_base()

class ObjectProcessingLog(Base):
    """Log of object name processing failures."""
    __tablename__ = 'object_processing_log'

    id = Column(Integer, primary_key=True, autoincrement=True)
    filename = Column(String(255), nullable=False)
    raw_object_name = Column(String(255))
    proposed_object_name = Column(String(255))
    error_message = Column(Text)
    created_at = Column(DateTime, default=datetime.utcnow)


class FitsFile(Base):
    """Main table for FITS file metadata - Phase 3 (No column mapping)."""
    __tablename__ = 'fits_files'

    # Primary identification
    id = Column(Integer, primary_key=True, autoincrement=True)
    file = Column(String(255), nullable=False)
    folder = Column(String(500), nullable=False)

    # Target and observation info
    object = Column(String(100))
    obs_date = Column(String(10))
    obs_timestamp = Column(DateTime)

    # Coordinates
    ra = Column(String(20))
    dec = Column(String(20))

    # Image dimensions - Direct column names (no mapping)
    width_pixels = Column(Integer)
    height_pixels = Column(Integer)

    # Session relationship - Direct column name (no mapping)
    imaging_session_id = Column(String(50), ForeignKey('imaging_sessions.id'))

    # Frame classification
    frame_type = Column(String(20))
    filter = Column(String(20))

    # Optical parameters
    focal_length = Column(Float)
    exposure = Column(Float)

    # Equipment
    camera = Column(String(50))
    telescope = Column(String(50))
    # Raw FITS INSTRUME header value, kept for camera-matching review/audit
    # (pixel dims alone can't disambiguate cameras sharing a sensor).
    instrument = Column(String(100))

    # File hash
    md5sum = Column(String(32), unique=True, index=True)

    # Location data
    latitude = Column(Float)
    longitude = Column(Float)
    elevation = Column(Float)

    # Field of view data
    fov_x = Column(Float)
    fov_y = Column(Float)
    pixel_scale = Column(Float)

    # ========================================================================
    # EXTENDED METADATA FIELDS
    # ========================================================================

    # Camera/Sensor settings
    gain = Column(Integer)
    offset = Column(Integer)
    egain = Column(Float)
    binning_x = Column(Integer, default=1)
    binning_y = Column(Integer, default=1)
    sensor_temp = Column(Float)
    readout_mode = Column(String(50))
    bayerpat = Column(String(10))
    iso_speed = Column(Integer)

    # Guiding information
    guide_rms = Column(Float)
    guide_fwhm = Column(Float)
    guide_rms_ra = Column(Float)
    guide_rms_dec = Column(Float)

    # Weather conditions
    ambient_temp = Column(Float)
    dewpoint = Column(Float)
    humidity = Column(Float)
    pressure = Column(Float)
    sky_temp = Column(Float)
    sky_quality_mpsas = Column(Float)
    sky_brightness = Column(Float)
    wind_speed = Column(Float)
    wind_direction = Column(Float)
    wind_gust = Column(Float)
    cloud_cover = Column(Float)
    seeing_fwhm = Column(Float)

    # Focus information
    focuser_position = Column(Integer)
    focuser_temp = Column(Float)

    # Camera rotation on the telescope, in degrees
    rotator_angle = Column(Float)

    # The filter column has the name to show
    filter_raw = Column(String(60))  # as written in the header
    filter_id = Column(Integer, ForeignKey('filters.id'))

    # Software and observer
    software_creator = Column(String(100))
    software_modifier = Column(String(100))
    observer = Column(String(100))
    site_name = Column(String(100))

    # Airmass and timing
    airmass = Column(Float)
    exposure_start = Column(DateTime)
    exposure_end = Column(DateTime)

    # Additional quality metrics
    star_count = Column(Integer)
    median_fwhm = Column(Float)
    eccentricity = Column(Float)

    # Boltwood Cloud Sensor
    boltwood_cloud = Column(Float)
    boltwood_wind = Column(Float)
    boltwood_rain = Column(Float)
    boltwood_daylight = Column(Float)

    # File management fields
    bad = Column(Boolean, default=False)
    file_not_found = Column(Boolean, default=False)

    # Original location tracking
    orig_file = Column(String(255))
    orig_folder = Column(String(500))

    # Validation fields
    validation_score = Column(Float)
    migration_ready = Column(Boolean, default=False)
    validation_notes = Column(Text)

    # Metadata
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    __table_args__ = (
        Index('idx_object_date', 'object', 'obs_date'),
        Index('idx_camera_telescope', 'camera', 'telescope'),
        Index('idx_frame_type_filter', 'frame_type', 'filter'),
        Index('idx_imaging_session', 'imaging_session_id'),
        Index('idx_location', 'latitude', 'longitude'),
        Index('idx_validation_score', 'validation_score'),
        Index('idx_migration_ready', 'migration_ready'),
        Index('idx_software_creator', 'software_creator'),
        Index('idx_observer', 'observer'),
        Index('idx_sky_quality', 'sky_quality_mpsas'),
    )


class SkySolution(Base):
    """Where a light frame points, from an astrometry server. See sky_solver.py."""
    __tablename__ = 'sky_solutions'

    fits_file_id = Column(Integer, ForeignKey('fits_files.id', ondelete='CASCADE'), primary_key=True)
    solved = Column(Boolean, nullable=False)
    ra = Column(Float)  # Middle of the frame, degrees
    dec = Column(Float)
    scale = Column(Float)  # Arcseconds per pixel of the original file
    orientation = Column(Float)
    parity = Column(Float)
    width = Column(Integer)  # Pixels
    height = Column(Integer)
    message = Column(String(300))  # Why it couldn't be solved
    tried_at = Column(DateTime)


class FrameQuality(Base):
    """Star sizes, shapes and brightness in a light frame. star_quality.measure() explains the figures."""
    __tablename__ = 'frame_quality'

    fits_file_id = Column(Integer, ForeignKey('fits_files.id', ondelete='CASCADE'), primary_key=True)
    version = Column(Integer, nullable=False)  # star_quality.VERSION at the time
    stars = Column(Integer)
    measured = Column(Integer)
    fwhm = Column(Float)  # Pixels of the original frame
    hfr = Column(Float)
    eccentricity = Column(Float)
    background = Column(Float)
    noise = Column(Float)
    gradient = Column(Float)
    saturated = Column(Integer)
    direction = Column(Float)
    alignment = Column(Float)
    parts = Column(Text)  # JSON
    flux_10 = Column(Float)
    snr_10 = Column(Float)
    flux_25 = Column(Float)
    snr_25 = Column(Float)
    flux_50 = Column(Float)
    snr_50 = Column(Float)
    flux_100 = Column(Float)
    snr_100 = Column(Float)
    flux_200 = Column(Float)
    snr_200 = Column(Float)
    error = Column(String(300))  # Why it couldn't be measured
    measured_at = Column(DateTime)


class FinalSolution(Base):
    """Where a final image points, from an astrometry server. See sky_solver.py."""
    __tablename__ = 'final_solutions'

    path = Column(String(1000), primary_key=True)
    modified = Column(String(30), nullable=False)  # Of the file that was tried, in nanoseconds
    solved = Column(Boolean, nullable=False)
    ra = Column(Float)  # Middle of the image, degrees
    dec = Column(Float)
    scale = Column(Float)  # Arcseconds per pixel of the original file
    orientation = Column(Float)
    parity = Column(Float)
    width = Column(Integer)  # Pixels
    height = Column(Integer)
    message = Column(String(300))  # Why it couldn't be solved
    tried_at = Column(DateTime)


class ProcessLog(Base):
    """Log of processing sets."""
    __tablename__ = 'process_log'

    id = Column(Integer, primary_key=True, autoincrement=True)
    session_name = Column(String(100), nullable=False)
    object = Column(String(100))
    image_type = Column(String(20))
    create_date = Column(DateTime, default=datetime.utcnow)
    status = Column(Integer, default=0)
    notes = Column(Text)
    files_processed = Column(Integer, default=0)
    files_failed = Column(Integer, default=0)


class Camera(Base):
    """Camera specifications."""
    __tablename__ = 'cameras'

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(50), unique=True, nullable=False)
    x_pixels = Column(Integer, nullable=False)
    y_pixels = Column(Integer, nullable=False)
    pixel_size = Column(Float)
    binning_support = Column(String(20), default="1,2,3,4")
    notes = Column(Text)
    active = Column(Boolean, default=True)
    # True = one-shot colour, False = mono. Drives filter scoring.
    rgb = Column(Boolean)
    astrobin_id = Column(Integer)
    brand = Column(String(50))
    camera_type = Column(String(20))  # CMOS, CCD or DSLR
    # Text in the INSTRUME header that tells this camera from others with the same sensor, one on each line
    instrument_match = Column(Text)


class CameraFingerprint(Base):
    """
    Learned camera-matching fingerprints.

    Cameras that share a sensor (same x/y/pixel) can't be told apart by pixel
    dimensions alone. When the matcher can't confirm a pixel-dims match via a
    camera's curated `instrument_match` aliases, it's flagged for review; once
    a human resolves it, the exact (pixel dims, INSTRUME string, color/mono)
    signature is recorded here so every future file with that same signature
    resolves automatically without another review.
    """
    __tablename__ = 'camera_fingerprints'

    id = Column(Integer, primary_key=True, autoincrement=True)
    x_pixels = Column(Integer, nullable=False)
    y_pixels = Column(Integer, nullable=False)
    # Raw INSTRUME string this fingerprint applies to. NULL represents "no
    # INSTRUME header at all" for this pixel geometry -- itself a learnable
    # fingerprint (e.g. a capture-software/frame-type combo that never writes it).
    instrument = Column(String(100), nullable=True)
    is_color = Column(Boolean, nullable=True)  # from BAYERPAT at learn time, if known
    camera_name = Column(String(50), nullable=False)
    source = Column(String(20), default='review')  # 'review' or 'seed'
    created_at = Column(DateTime, default=datetime.utcnow)

    __table_args__ = (
        Index('idx_fingerprint_lookup', 'x_pixels', 'y_pixels', 'instrument'),
    )


class Telescope(Base):
    """Telescope/lens specifications."""
    __tablename__ = 'telescopes'

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(50), unique=True, nullable=False)
    focal_length = Column(Float, nullable=False)
    aperture = Column(Float)
    telescope_type = Column(String(20))
    notes = Column(Text)
    active = Column(Boolean, default=True)
    astrobin_id = Column(Integer)
    make = Column(String(50))
    subtype = Column(String(50))


class Filter(Base):
    """A filter that can be put in front of a camera. Several can have the same name, such as L."""
    __tablename__ = 'filters'

    id = Column(Integer, primary_key=True, autoincrement=True)
    name = Column(String(50), nullable=False)  # shown everywhere
    product = Column(String(120))  # brand, model and size
    brand = Column(String(50))  # what the product starts with. None if it isn't known, '' if there is none
    details = Column(Text)
    astrobin_id = Column(Integer)


class FilterName(Base):
    """A name that a filter has in FITS headers. See filter_catalog.py."""
    __tablename__ = 'filter_names'

    key = Column(String(60), primary_key=True)  # in lower case
    name = Column(String(60), nullable=False)
    filter_id = Column(Integer, ForeignKey('filters.id'), nullable=False, index=True)


class ImagingSession(Base):
    """
    Auto-detected imaging sessions from FITS file metadata.

    Phase 3: Direct column names (no mapping).
    Table renamed from 'sessions' to 'imaging_sessions'.
    """
    __tablename__ = 'imaging_sessions'

    # Direct column names (no mapping)
    id = Column(String(50), primary_key=True)
    date = Column(String(10), nullable=False)
    telescope = Column(String(50))
    camera = Column(String(50))
    site_name = Column(String(100))
    latitude = Column(Float)
    longitude = Column(Float)
    elevation = Column(Float)
    observer = Column(String(100))
    notes = Column(Text)

    # Session quality metrics
    avg_seeing = Column(Float)
    avg_sky_quality = Column(Float)
    avg_cloud_cover = Column(Float)

    # Timestamps
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    __table_args__ = (
        Index('idx_session_date', 'date'),
        Index('idx_session_telescope_camera', 'telescope', 'camera'),
    )


class FinalImage(Base):
    """What is known about a final image of a processing set. See final_images.py."""
    __tablename__ = 'final_images'

    processing_session_id = Column(String(50), ForeignKey('processing_sessions.id', ondelete='CASCADE'), primary_key=True)
    name = Column(String(255), primary_key=True)  # the file's, without its type
    view = Column(String(300))  # project image that the user chose, if the file has no history

    # From its processing history
    signature = Column(String(64))  # of the files it was read from
    project = Column(String(255))
    finished_at = Column(String(30))  # the last step, in UTC
    input = Column(String(500))
    steps = Column(Text)  # JSON array of lines
    step_count = Column(Integer)
    incomplete = Column(Boolean)
    description = Column(Text)
    masters = Column(Text)  # JSON array
    frames = Column(Text)  # JSON array of the stacked frames' names
    combinations = Column(Text)  # JSON array of when its exposures were combined
    likely = Column(Text)  # JSON array of [source, frames], for exposures that the history doesn't lead to
    left_out = Column(Text)  # JSON object of WBPP's reasons by frame

    # For AstroBin
    exposures = Column(Text)  # JSON array of the groups that the user chose
    bortle = Column(Integer)


class ProcessingSession(Base):
    """
    User-created processing sets for selected FITS files.

    Consolidated from models.py and processed_catalog/models.py.
    Contains all fields from both versions.
    """
    __tablename__ = 'processing_sessions'

    # Basic identification
    id = Column(String(50), primary_key=True)
    name = Column(String(255), nullable=False)
    folder_path = Column(String(500))

    # Metadata
    objects = Column(Text)  # JSON array of object names
    notes = Column(Text)
    status = Column(String(20), default='not_started')
    version = Column(Integer, default=1)

    # External references
    astrobin_url = Column(String(500))
    social_urls = Column(Text)  # JSON array

    # Final image to show for this session, relative to its final folder.
    # Empty means the newest one.
    thumbnail_file = Column(String(500))

    # Processing timeline
    processing_started = Column(DateTime)
    processing_completed = Column(DateTime)

    # Target metadata (from processed_catalog version)
    primary_target = Column(String(255))
    target_type = Column(String(50))  # Galaxy, Nebula, Star Cluster, etc.
    image_type = Column(String(50))   # RGB, SHO, HOO, LRGB, etc.

    # Coordinates (from light frames)
    ra = Column(String(50))
    dec = Column(String(50))

    # Integration metadata
    total_integration_seconds = Column(Integer)
    date_range_start = Column(DateTime)
    date_range_end = Column(DateTime)

    # Adopted sessions are intentionally file-less (e.g. manually created to
    # track projects that pre-date astro_cat) and are never treated as orphans.
    adopted = Column(Boolean, default=False, nullable=False, server_default='0')

    # Timestamps - standardized
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    __table_args__ = (
        Index('idx_processing_status', 'status'),
        Index('idx_processing_created', 'created_at'),
        Index('idx_processing_objects', 'objects'),
        Index('idx_processing_primary_target', 'primary_target'),
    )


class ProcessingSessionFile(Base):
    """Files included in a processing set."""
    __tablename__ = 'processing_session_files'

    id = Column(Integer, primary_key=True, autoincrement=True)
    processing_session_id = Column(String(50), ForeignKey('processing_sessions.id', ondelete='CASCADE'))
    fits_file_id = Column(Integer, ForeignKey('fits_files.id', ondelete='CASCADE'))

    # Original file information
    original_path = Column(String(500), nullable=False)
    original_filename = Column(String(255), nullable=False)

    # Staged file information
    staged_path = Column(String(500), nullable=False)
    staged_filename = Column(String(255), nullable=False)
    subfolder = Column(String(50), nullable=False)

    # For lights: the flat set picked in Find Calibration, as flat_grouping.set_id().
    # Empty when the best match is used
    flat_set = Column(String(100))

    # Metadata
    created_at = Column(DateTime, default=datetime.utcnow)
    file_size = Column(Integer)
    frame_type = Column(String(20))

    __table_args__ = (
        Index('idx_processing_file_session', 'processing_session_id'),
        Index('idx_processing_file_fits', 'fits_file_id'),
        Index('idx_processing_file_type', 'frame_type'),
    )


class ProcessedFile(Base):
    """
    Catalog of processed/output files from processing sets.

    Moved from processed_catalog.models.py to consolidate models.
    Tracks JPG, XISF, XOSM (with .data), and PXIPROJECT files
    that are outputs of astrophotography processing.
    """
    __tablename__ = 'processed_files'

    # Primary key
    id = Column(Integer, primary_key=True, autoincrement=True)

    # Link to processing set
    processing_session_id = Column(String(50), ForeignKey('processing_sessions.id', ondelete='CASCADE'))

    # File identification
    file_path = Column(String(500), nullable=False, unique=True)  # Full path - enforces no duplicates
    filename = Column(String(255), nullable=False)
    file_type = Column(String(20), nullable=False)  # jpg, jpeg, xisf, xosm, pxiproject
    subfolder = Column(String(50))  # final, intermediate, etc.

    # File metrics
    file_size = Column(Integer)  # bytes (aggregate for folders/paired files)
    created_date = Column(DateTime)
    modified_date = Column(DateTime)
    md5sum = Column(String(32))  # For integrity checking

    # Companion handling (for .xosm + .data)
    has_companion = Column(Boolean, default=False)
    companion_path = Column(String(500))  # Path to .data folder
    companion_size = Column(Integer)  # Size of companion in bytes

    # Image-specific metadata (null for project files)
    image_width = Column(Integer)
    image_height = Column(Integer)
    bit_depth = Column(Integer)
    color_space = Column(String(50))  # RGB, Grayscale, etc.

    # Processing context
    associated_object = Column(String(255))  # Auto-detected from session objects
    processing_stage = Column(String(50))  # final, intermediate, test

    # Flexible metadata storage
    metadata_json = Column(Text)  # Store format-specific metadata as JSON

    # User annotations
    notes = Column(Text)

    # Timestamps
    cataloged_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    __table_args__ = (
        Index('idx_processed_session', 'processing_session_id'),
        Index('idx_processed_type', 'file_type'),
        Index('idx_processed_subfolder', 'subfolder'),
        Index('idx_processed_object', 'associated_object'),
        Index('idx_processed_stage', 'processing_stage'),
    )

    def __repr__(self):
        return f"<ProcessedFile(id={self.id}, filename='{self.filename}', type='{self.file_type}')>"


class ObservingSite(Base):
    """A place that the user images from. One of them is the default."""
    __tablename__ = 'observing_sites'

    id = Column(Integer, primary_key=True)
    name = Column(String(50), nullable=False)
    latitude = Column(Float, nullable=False)
    longitude = Column(Float, nullable=False)  # east is positive
    is_default = Column(Boolean, nullable=False, default=False)
    forecast = Column(Boolean)  # show its Clear Sky Chart. See sky_forecast.py
    chart = Column(String(40))  # name of the chart, if it isn't the one at this position


class ObservingHorizon(Base):
    """What blocks the view at a location, for example from one of its piers."""
    __tablename__ = 'observing_horizons'

    id = Column(Integer, primary_key=True)
    site_id = Column(Integer, nullable=False, index=True)
    name = Column(String(50), nullable=False)
    file = Column(String(100))  # the name of the file that it came from
    points = Column(Text, nullable=False)  # JSON: pairs of azimuth and altitude in degrees. See horizons.py
    offset = Column(Float)  # how many degrees above it a target must be
    with_lowest = Column(Boolean)  # the planner's lowest altitude counts too


class SchedulerComputer(Base):
    """A computer with N.I.N.A. and Target Scheduler, and the last answers from it. See target_scheduler.py"""
    __tablename__ = 'scheduler_computers'

    id = Column(Integer, primary_key=True)
    name = Column(String(50), nullable=False)
    address = Column(String(255), nullable=False)
    port = Column(Integer)  # of Target Scheduler's API, and of the Advanced API. Empty for the usual ones
    horizon_port = Column(Integer)
    gear = Column(Text)  # JSON with what was chosen here in place of the name of a profile: {profile id: [camera, telescope]}
    unused = Column(Text)  # JSON with the exposure plans that don't count: {target id: [[template, filter, exposure]]}
    horizon_id = Column(Integer)  # the one of its pier, to compare N.I.N.A.'s with
    offset_low = Column(Float, nullable=False, default=5)  # horizon offsets that are normal for it
    offset_high = Column(Float, nullable=False, default=10)
    reading = Column(Text)  # JSON
    read_at = Column(DateTime)
    error = Column(Text)  # why the last try failed


class PlannerWishList(Base):
    """One of the planner's wish lists, for example for one telescope."""
    __tablename__ = 'planner_wish_lists'

    id = Column(Integer, primary_key=True)
    name = Column(String(50), nullable=False)
    profile = Column(String(100))  # ID of the one in N.I.N.A. that it's for, if Target Scheduler is used
    telescope = Column(String(100))  # of that profile
    camera = Column(String(100))
    description = Column(String(200))
    kind = Column(String(20))  # Broadband, Narrowband or Combined: which exposure plans its targets are for


class PlannerWish(Base):
    """A target on one of the planner's wish lists, as the user framed it."""
    __tablename__ = 'planner_wishes'

    id = Column(Integer, primary_key=True)
    list_id = Column(Integer)  # without one, it belongs to the first list
    name = Column(String(100), nullable=False)  # in N.I.N.A.
    target = Column(Text, nullable=False)  # JSON object of what the planner shows about it

    # The middle of the frame or mosaic, in degrees. The rotation is from north to east
    ra = Column(Float, nullable=False)
    dec = Column(Float, nullable=False)
    rotation = Column(Float, nullable=False)
    telescope = Column(String(100), nullable=False)
    camera = Column(String(100), nullable=False)
    width = Column(Float, nullable=False)  # of one frame, in arcminutes
    height = Column(Float, nullable=False)
    columns = Column(Integer, nullable=False)
    rows = Column(Integer, nullable=False)
    overlap = Column(Float, nullable=False)  # percent
    added_at = Column(DateTime, default=datetime.utcnow)


class SystemSettings(Base):
    """Runtime system settings that persist across restarts."""
    __tablename__ = 'system_settings'

    key = Column(String(50), primary_key=True)
    value = Column(String(255), nullable=False)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    def __repr__(self):
        return f"<SystemSettings(key='{self.key}', value='{self.value}')>"


class User(Base):
    """Someone who can log in to the web interface."""
    __tablename__ = 'users'

    id = Column(Integer, primary_key=True, autoincrement=True)
    username = Column(String(50), unique=True, nullable=False)
    password_hash = Column(String(255), nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)
    last_login_at = Column(DateTime)

    def __repr__(self):
        return f"<User(username='{self.username}')>"


class LoginSession(Base):
    """A browser that is logged in. Only a hash of its token is stored."""
    __tablename__ = 'login_sessions'

    token_hash = Column(String(64), primary_key=True)
    user_id = Column(Integer, ForeignKey('users.id', ondelete='CASCADE'), nullable=False, index=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    renewed_at = Column(DateTime, nullable=False)
    expires_at = Column(DateTime, nullable=False)
    last_used_at = Column(DateTime)
    address = Column(String(45))  # IP address it was last used from
    user_agent = Column(String(300))
    device_id = Column(String(64))  # Stays the same when this browser logs in again


class LoginDevice(Base):
    """The name a user gave to a browser they log in with."""
    __tablename__ = 'login_devices'

    id = Column(String(64), primary_key=True)
    user_id = Column(Integer, ForeignKey('users.id', ondelete='CASCADE'), primary_key=True)
    name = Column(String(100), nullable=False)


class Passkey(Base):
    """A passkey a user can log in with. Only its public key is stored."""
    __tablename__ = 'passkeys'

    id = Column(String(1400), primary_key=True)  # Credential ID, base64url
    user_id = Column(Integer, ForeignKey('users.id', ondelete='CASCADE'), nullable=False, index=True)
    name = Column(String(100), nullable=False)
    hostname = Column(String(255), nullable=False)  # A passkey only works on the address it was made on
    public_key = Column(LargeBinary, nullable=False)
    sign_count = Column(Integer, nullable=False, default=0)
    created_at = Column(DateTime, default=datetime.utcnow)
    last_used_at = Column(DateTime)


class SchemaVersion(Base):
    """Track database schema version for migrations."""
    __tablename__ = 'schema_version'

    version = Column(Integer, primary_key=True)
    applied_at = Column(DateTime, default=datetime.utcnow)
    description = Column(String(255))


class DatabaseManager:
    """Database connection and session management."""

    def __init__(self, connection_string: str):
        self.engine = create_engine(connection_string, echo=False, pool_pre_ping=True)

        if 'sqlite' in connection_string:
            @event.listens_for(self.engine, "connect")
            def set_sqlite_pragma(dbapi_connection, connection_record):
                cursor = dbapi_connection.cursor()
                cursor.execute("PRAGMA journal_mode=WAL")
                cursor.execute("PRAGMA busy_timeout=30000")
                cursor.execute("PRAGMA foreign_keys=ON")
                cursor.close()

            # Create a new database for this user only, as it holds password hashes
            path = self.engine.url.database
            if path and path != ':memory:' and not os.path.exists(path) and os.path.isdir(os.path.dirname(path) or '.'):
                os.close(os.open(path, os.O_CREAT | os.O_RDONLY, 0o600))

        self.SessionLocal = sessionmaker(bind=self.engine)

    def create_tables(self):
        """Create all tables and add any columns missing from existing tables."""
        Base.metadata.create_all(bind=self.engine)
        self._add_missing_columns()

    def files_open_to_others(self) -> List[str]:
        """Database files that other users of this computer can read or change."""
        path = self.engine.url.database
        if os.name != 'posix' or not path or path == ':memory:':
            return []
        open_files = []
        # SQLite keeps recent changes in the other two
        for name in (path, f'{path}-wal', f'{path}-shm'):
            try:
                if os.stat(name).st_mode & 0o077:
                    open_files.append(name)
            except FileNotFoundError:
                pass
        return open_files

    def _add_missing_columns(self):
        """Add columns present in the model but absent from the database.

        Handles databases created before schema additions (e.g. extended
        metadata columns added after initial deployment). Uses ALTER TABLE
        ADD COLUMN which is safe and non-destructive.
        """
        inspector = inspect(self.engine)

        for table_name, table in Base.metadata.tables.items():
            if not inspector.has_table(table_name):
                continue

            existing = {col["name"] for col in inspector.get_columns(table_name)}

            with self.engine.connect() as conn:
                for column in table.columns:
                    if column.name in existing:
                        continue
                    col_type = column.type.compile(dialect=self.engine.dialect)
                    conn.execute(
                        text(f"ALTER TABLE {table_name} ADD COLUMN {column.name} {col_type}")
                    )
                    logger.info("Added missing column: %s.%s", table_name, column.name)
                conn.commit()

    def get_session(self):
        """Get a database session."""
        return self.SessionLocal()

    def close(self):
        """Close the database connection."""
        self.engine.dispose()


class DatabaseService:
    """High-level database operations."""

    def __init__(self, db_manager: DatabaseManager):
        self.db_manager = db_manager

    def add_fits_file(self, fits_data: dict) -> Tuple[bool, bool]:
        """Add a new FITS file record. Returns (success, is_duplicate)."""
        session = self.db_manager.get_session()
        try:
            existing = session.query(FitsFile).filter_by(
                md5sum=fits_data.get('md5sum')
            ).first()

            if existing:
                return True, True

            fits_file = FitsFile(**fits_data)
            known = session.get(FilterName, (fits_file.filter_raw or '').strip().lower())
            if known:
                fits_file.filter_id = known.filter_id
            session.add(fits_file)
            session.commit()
            return True, False

        except Exception as e:
            session.rollback()
            raise e
        finally:
            session.close()

    def get_camera_fingerprints(self) -> Dict[Tuple[int, int, Optional[str]], str]:
        """Load learned camera fingerprints as {(x, y, instrument): camera_name}."""
        session = self.db_manager.get_session()
        try:
            rows = session.query(CameraFingerprint).all()
            return {(r.x_pixels, r.y_pixels, r.instrument): r.camera_name for r in rows}
        finally:
            session.close()

    def add_camera_fingerprint(self, x_pixels: int, y_pixels: int, instrument: Optional[str],
                                camera_name: str, is_color: Optional[bool] = None,
                                source: str = 'review') -> None:
        """Record a resolved (pixel dims, INSTRUME string) -> camera fingerprint.

        Idempotent: updates the existing row for this exact signature if one
        exists, rather than accumulating duplicates.
        """
        session = self.db_manager.get_session()
        try:
            existing = session.query(CameraFingerprint).filter_by(
                x_pixels=x_pixels, y_pixels=y_pixels, instrument=instrument
            ).first()
            if existing:
                existing.camera_name = camera_name
                existing.is_color = is_color
                existing.source = source
            else:
                session.add(CameraFingerprint(
                    x_pixels=x_pixels, y_pixels=y_pixels, instrument=instrument,
                    camera_name=camera_name, is_color=is_color, source=source,
                ))
            session.commit()
        except Exception as e:
            session.rollback()
            raise e
        finally:
            session.close()

    def get_cameras(self) -> List[Camera]:
        """Get all cameras."""
        session = self.db_manager.get_session()
        try:
            return session.query(Camera).filter_by(active=True).all()
        finally:
            session.close()

    def get_telescopes(self) -> List[Telescope]:
        """Get all telescopes."""
        session = self.db_manager.get_session()
        try:
            return session.query(Telescope).filter_by(active=True).all()
        finally:
            session.close()

    def get_filter_mappings(self) -> Dict[str, str]:
        """The name to show for each filter name in FITS headers."""
        session = self.db_manager.get_session()
        try:
            return dict(session.query(FilterName.name, Filter.name).join(Filter, Filter.id == FilterName.filter_id).all())
        finally:
            session.close()

    def get_database_stats(self) -> Dict:
        """Get database statistics."""
        session = self.db_manager.get_session()
        try:
            stats = {}

            # Total files
            total_files = session.query(FitsFile).count()
            stats['total_files'] = total_files

            # Files by frame type
            frame_type_counts = session.query(
                FitsFile.frame_type,
                func.count(FitsFile.id)
            ).group_by(FitsFile.frame_type).all()
            stats['by_frame_type'] = {ft: count for ft, count in frame_type_counts}

            # Files by camera
            camera_counts = session.query(
                FitsFile.camera,
                func.count(FitsFile.id)
            ).group_by(FitsFile.camera).all()
            stats['by_camera'] = {cam: count for cam, count in camera_counts}

            # Files by telescope
            telescope_counts = session.query(
                FitsFile.telescope,
                func.count(FitsFile.id)
            ).group_by(FitsFile.telescope).all()
            stats['by_telescope'] = {tel: count for tel, count in telescope_counts}

            return stats

        finally:
            session.close()

    def add_imaging_session(self, session_data: dict) -> bool:
        """Add a new imaging session record."""
        session = self.db_manager.get_session()
        try:
            # Check if session already exists
            existing = session.query(ImagingSession).filter_by(
                id=session_data['id']
            ).first()

            if existing:
                # Update existing session with any new data
                for key, value in session_data.items():
                    if hasattr(existing, key) and value is not None:
                        setattr(existing, key, value)
                existing.updated_at = datetime.utcnow()
            else:
                # Create new session
                new_session = ImagingSession(**session_data)
                session.add(new_session)

            session.commit()
            return True

        except Exception as e:
            session.rollback()
            raise e
        finally:
            session.close()

    def get_imaging_session(self, session_id: str) -> Optional[ImagingSession]:
        """Get imaging session by ID."""
        session = self.db_manager.get_session()
        try:
            return session.query(ImagingSession).filter_by(id=session_id).first()
        finally:
            session.close()

    def get_imaging_sessions(self) -> List[ImagingSession]:
        """Get all imaging sessions."""
        session = self.db_manager.get_session()
        try:
            return session.query(ImagingSession).order_by(ImagingSession.date.desc()).all()
        finally:
            session.close()

    def get_setting(self, key: str, default=None):
        """Get a system setting value."""
        session = self.db_manager.get_session()
        try:
            setting = session.query(SystemSettings).filter_by(key=key).first()
            if setting:
                value = setting.value
                if value.lower() in ('true', 'false'):
                    return value.lower() == 'true'
                try:
                    return int(value)
                except ValueError:
                    try:
                        return float(value)
                    except ValueError:
                        return value
            return default
        finally:
            session.close()

    def set_setting(self, key: str, value):
        """Set a system setting value."""
        session = self.db_manager.get_session()
        try:
            setting = session.query(SystemSettings).filter_by(key=key).first()
            if setting:
                setting.value = str(value)
                setting.updated_at = datetime.utcnow()
            else:
                setting = SystemSettings(key=key, value=str(value))
                session.add(setting)
            session.commit()
        except Exception as e:
            session.rollback()
            raise e
        finally:
            session.close()

    def get_all_settings(self) -> Dict[str, str]:
        """Get all system settings."""
        session = self.db_manager.get_session()
        try:
            settings = session.query(SystemSettings).all()
            return {s.key: s.value for s in settings}
        finally:
            session.close()

    @staticmethod
    def _not_adopted():
        """Filter for processing sets that have not been adopted (NULL counts as not adopted)."""
        return or_(ProcessingSession.adopted.is_(None), ProcessingSession.adopted == False)  # noqa: E712

    def _orphan_processing_sessions_query(self, session):
        """Processing sets with no staged files that have not been adopted."""
        return session.query(ProcessingSession).filter(
            ~ProcessingSession.id.in_(
                session.query(ProcessingSessionFile.processing_session_id).distinct()
            ),
            self._not_adopted(),
        )

    def _orphan_ps_files_query(self, session):
        """processing_session_files rows whose fits_file_id no longer exists."""
        return session.query(ProcessingSessionFile).filter(
            ~ProcessingSessionFile.fits_file_id.in_(
                session.query(FitsFile.id).distinct()
            )
        )

    @staticmethod
    def _split_original_path(psf) -> Tuple[str, str]:
        """Return (folder, filename) of the library file a processing link was staged from.

        original_path normally holds the full path, but older rows may hold only the folder.
        """
        from pathlib import PurePosixPath
        original_path = psf.original_path or ""
        filename = psf.original_filename or ""
        if filename and not original_path.endswith(filename):
            return original_path.rstrip("/"), filename
        p = PurePosixPath(original_path)
        return str(p.parent), p.name

    def _plan_ps_file_relinks(self, session) -> Dict[str, list]:
        """Match orphaned processing links to current fits_files rows by original path.

        Returns {'relinkable': [(psf, new_fits_file_id)], 'already_linked': [psf], 'unmatched': [psf]}.
        A link is relinkable only when exactly one fits_files row sits at its original
        path and that row is not already linked to the same processing set.
        """
        plan = {'relinkable': [], 'already_linked': [], 'unmatched': []}
        for psf in self._orphan_ps_files_query(session).all():
            folder, filename = self._split_original_path(psf)
            matches = session.query(FitsFile.id).filter(
                FitsFile.folder == folder, FitsFile.file == filename
            ).all()
            if len(matches) != 1:
                plan['unmatched'].append(psf)
                continue
            new_id = matches[0][0]
            exists = session.query(ProcessingSessionFile.id).filter(
                ProcessingSessionFile.processing_session_id == psf.processing_session_id,
                ProcessingSessionFile.fits_file_id == new_id,
            ).first()
            if exists:
                plan['already_linked'].append(psf)
            else:
                plan['relinkable'].append((psf, new_id))
        return plan

    def get_orphaned_records(self) -> Dict[str, int]:
        """Get counts of orphaned records across all tables.

        Adopted processing sets are excluded. Orphaned processing-file links are
        split into those that can be relinked to a re-cataloged file and those that can't.
        """
        session = self.db_manager.get_session()

        try:
            orphaned_imaging_sessions = session.query(ImagingSession).filter(
                ~ImagingSession.id.in_(
                    session.query(FitsFile.imaging_session_id).distinct()
                )
            ).count()

            orphaned_processing_sessions = self._orphan_processing_sessions_query(session).count()
            adopted_processing_sessions = session.query(ProcessingSession).filter(
                ProcessingSession.adopted == True  # noqa: E712
            ).count()

            plan = self._plan_ps_file_relinks(session)
            relinkable = len(plan['relinkable'])
            orphaned_ps_files = relinkable + len(plan['already_linked']) + len(plan['unmatched'])

            return {
                'imaging_sessions': orphaned_imaging_sessions,
                'processing_sessions': orphaned_processing_sessions,
                'adopted_processing_sessions': adopted_processing_sessions,
                'processing_session_files': orphaned_ps_files,
                'relinkable_ps_files': relinkable,
                'unrecoverable_ps_files': orphaned_ps_files - relinkable,
                'total': (orphaned_imaging_sessions + orphaned_processing_sessions +
                         orphaned_ps_files)
            }

        finally:
            session.close()

    def list_orphaned_processing_sessions(self) -> List[Dict]:
        """List non-adopted processing sets that have no staged files."""
        session = self.db_manager.get_session()
        try:
            rows = self._orphan_processing_sessions_query(session).order_by(
                ProcessingSession.created_at
            ).all()
            return [
                {
                    'id': ps.id,
                    'name': ps.name,
                    'status': ps.status,
                    'created_at': ps.created_at.isoformat() if ps.created_at else None,
                }
                for ps in rows
            ]
        finally:
            session.close()

    def set_processing_session_adopted(self, session_id: str, adopted: bool) -> bool:
        """Mark a processing set as adopted (or not). Returns False if not found."""
        session = self.db_manager.get_session()
        try:
            ps = session.get(ProcessingSession, session_id)
            if not ps:
                return False
            ps.adopted = bool(adopted)
            session.commit()
            return True
        except Exception:
            session.rollback()
            raise
        finally:
            session.close()

    def relink_orphaned_ps_files(self, dry_run: bool = False) -> Dict[str, int]:
        """Point orphaned processing links at the current fits_files row for the same path.

        Fixes links broken when files were re-cataloged under new IDs (e.g. after a DB
        recovery). Runs in a single transaction.
        """
        session = self.db_manager.get_session()
        try:
            plan = self._plan_ps_file_relinks(session)
            if not dry_run:
                for psf, new_id in plan['relinkable']:
                    psf.fits_file_id = new_id
                session.commit()
            return {
                'relinked' if not dry_run else 'relinkable': len(plan['relinkable']),
                'already_linked': len(plan['already_linked']),
                'unmatched': len(plan['unmatched']),
            }
        except Exception:
            session.rollback()
            raise
        finally:
            session.close()

    def cleanup_orphaned_imaging_sessions(self) -> int:
        """Remove imaging sessions with no associated files."""
        session = self.db_manager.get_session()

        try:
            deleted = session.query(ImagingSession).filter(
                ~ImagingSession.id.in_(
                    session.query(FitsFile.imaging_session_id).distinct()
                )
            ).delete(synchronize_session=False)

            session.commit()
            return deleted

        except Exception as e:
            session.rollback()
            raise
        finally:
            session.close()

    def cleanup_orphaned_processing_sessions(self) -> int:
        """Remove non-adopted processing sets with no staged files."""
        session = self.db_manager.get_session()

        try:
            ids = [ps.id for ps in self._orphan_processing_sessions_query(session).all()]
            deleted = 0
            if ids:
                deleted = session.query(ProcessingSession).filter(
                    ProcessingSession.id.in_(ids)
                ).delete(synchronize_session=False)

            session.commit()
            return deleted

        except Exception as e:
            session.rollback()
            raise
        finally:
            session.close()

    def cleanup_orphaned_ps_files(self) -> int:
        """Remove processing_session_files referencing deleted fits_files.

        Links that can be relinked to a re-cataloged file are repaired first, so only
        genuinely unrecoverable links are deleted.
        """
        self.relink_orphaned_ps_files()
        session = self.db_manager.get_session()

        try:
            deleted = self._orphan_ps_files_query(session).delete(synchronize_session=False)

            session.commit()
            return deleted

        except Exception as e:
            session.rollback()
            raise
        finally:
            session.close()

    def cleanup_all_orphans(self) -> Dict[str, int]:
        """Clean up all orphaned records. Returns counts of deleted records."""
        return {
            'imaging_sessions': self.cleanup_orphaned_imaging_sessions(),
            'processing_sessions': self.cleanup_orphaned_processing_sessions(),
            'processing_session_files': self.cleanup_orphaned_ps_files()
        }
