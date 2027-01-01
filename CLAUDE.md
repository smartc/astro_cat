# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Project Is

**astro_cat** is a Python toolkit for managing astrophotography FITS files: scanning raw files from a quarantine directory, extracting metadata, organizing into a library, tracking imaging/processing sessions, and backing up to AWS S3. It has both a CLI (Click) and a web UI (FastAPI + Vue.js 3 SPA).

## Running the Application

```bash
# Activate venv first
source venv/bin/activate

# CLI entry point
python main.py --help

# Web server (http://localhost:8000)
python run_web.py

# Port overrides via environment
ASTROCAT_PORT=8001 python run_web.py
```

Secondary services started by the web server:
- `8081` — sqlite_web database browser, started with `--url-prefix /db-browser` to match its proxy path
- `8082` — WebDAV server
- `8083` — S3 backup UI

## CLI Workflow

The typical intake pipeline runs in order:

```bash
python main.py scan raw              # detect new FITS files in quarantine
python main.py catalog raw           # extract FITS headers into DB
python main.py validate raw          # score file quality
python main.py migrate raw           # move files to library (add --dry-run first)
python main.py list imaging-sessions # query what was imported
python main.py stats raw             # collection-wide statistics
```

## Setup (first time)

```bash
pip install -r requirements.txt
cp config.json.template config.json  # then edit paths
python install_frontend_libs.py      # downloads Vue/Axios/Tailwind from CDN into static/lib/
```

## Testing

Few things have automated tests: `pytest` runs those in `tests/`, which don't need the database or a network. Add some for rules that are easy to break unnoticed. The rest is verified via:

```bash
python test_phase4_models.py         # model correctness after Phase 4 migration
python scripts/verify_phase3.py      # migration verification
python scripts/diagnose_db_size.py   # database analysis
python scripts/diagnose_performance.py
```

Linting/formatting:
```bash
black .
isort .
pylint <file>
ruff check .
```

## Branches and Releases

- `main` holds releases only. Every merge to it gets a version tag (`vX.Y.Z`), which is where the app reads its version from.
- `develop` is where work collects. Commit small changes to it directly, without a pull request.
- Use a feature branch, made from `develop` and merged back into it, only for big or risky work.
- To release, open one pull request from `develop` to `main`, with the version named in `CHANGELOG.md`. Ask the user before opening it. Merge with a merge commit, not a squash, then tag `main` and bring `develop` up to date with it.
- Urgent fixes branch from `main`, are released on their own, and are then merged back into `develop`.
- List changes under "Unreleased" in `CHANGELOG.md` as they are made.
- The live folder stays on `main`, except while the user is trying out `develop`. Copy the database first if a change affects it.

## Architecture

### Layer Overview

```
CLI (cli/)          ──►  core modules  ──►  models.py (SQLAlchemy)  ──►  SQLite
Web (web/app.py)    ──►  core modules  ──/
Frontend (static/)  ──►  FastAPI routes (web/routes/)
```

### Core Modules

| Module | Purpose |
|--------|---------|
| `models.py` | SQLAlchemy ORM — `FitsFile`, `ImagingSession`, `ProcessingSession`, `ProcessingSessionFile`, `ObjectProcessingLog` |
| `config.py` | Pydantic-based config loaded from `config.json`; expands env vars and `~` in paths |
| `file_organizer.py` | Moves files from quarantine → library with standardized naming |
| `file_selector.py` | Selects calibration frames for a processing session |
| `thumbnails.py` | Pictures for sessions and targets, cached in `thumbnail_cache/`; only reads the originals |
| `sky_solver.py` | Optional. Sends one frame per target and session to an astrometry server in the background, and keeps the answers in `sky_solutions`. Final images without a PixInsight solution are sent too (`final_solutions`). Settings are in `solver.json`, not `config.json`, because they may hold a key |
| `star_quality.py` | Measures the stars and sky of a light frame. Raise `VERSION` when its figures would change, and all frames are measured again |
| `quality_worker.py` | Runs `star_quality.py` as a low-priority program for new light frames, after an import. The figures are in `frame_quality` |
| `frame_quality.py` | Compares light frames by those figures and flags the ones past the limits, which are `quality.*` in the system settings. Flags are only shown, and take frames out of a processing set only when the user asks |
| `sky_catalog.py` | Which objects of `catalogs/deep_sky.csv` are in a solved frame, and where |
| `sites.py` | The places to plan for (`observing_sites`). The first is made from the latest light frames' headers |
| `frame_matches.py` | Light frames framed like those of a processing set, for Find Matching Frames. Only one frame per target and session is solved, so frames of a session that moved are split into panels by their headers. `mosaic()` finds the panels beside a set, for mosaics; the page follows them from neighbour to neighbour with the limits chosen there. `web/routes/sky.py` has the endpoints |
| `horizons.py` | What blocks the view at a location (`observing_horizons`), read from N.I.N.A.'s horizon files. `planner.Site` carries the points |
| `planner.py` | When a target can be imaged from a place: hours for each night of a year, and one night in detail. Limits are `planner.*` in the system settings. Times are written by the clock at the site, because browsers can have old time zone rules |
| `sky_forecast.py` | Clear Sky Charts of Dark Dragons Astronomy, off until the user turns them on for a location. Takes them from the database of SkyDisplay's `forecast_verify` if it collects the same chart, and only otherwise from the website, which must be asked as little as possible. Reads them from the picture and judges the nights like SkyDisplay: change both together. Always show the credit and links with them |
| `target_scheduler.py` | Projects of Target Scheduler in N.I.N.A., read from its API on each computer (`scheduler_computers`) and kept for when it's off. `Watcher` reads them every few minutes (`scheduler.minutes` in the system settings), once the page is turned on (`scheduler.enabled`, off by default), in a thread of the web server. Its RA is in hours. The gear of a profile comes from its name, unless it was chosen on the Configuration page (`scheduler_computers.gear`). Never write to Target Scheduler's database. Its import only reads names, positions, rotation and ROI from a file: settings and exposure plans come from the project and target template chosen there. The wish lists are in the Planner (`static/js/services/wish-lists.js`). When the page is on, each can belong to a profile. Seasons use N.I.N.A.'s horizon with each project's offset, and the forecast uses the average pace of that computer's light frames |
| `suggestions.py` | Targets to try, from the catalog, the frame of a camera and telescope, the time of the year, and what the earlier frames show. The order is a score of fit, brightness, hours and how well known it is |
| `sky_survey.py` | Pictures of the sky around a position, from the CDS in Strasbourg. Each is asked for once and kept in `thumbnail_cache/sky/`. Also Aladin Lite for the planner's framing, pinned by version and hash: change both together |
| `star_field.py` | Synthetic FITS files of a frame, to plate solve. Reads the stars from astrometry.net's index files on this computer. The first row is at the top, as in the files of N.I.N.A. |
| `xisf.py` | Reads the header of PixInsight's XISF files, and the solution of images solved there. `save_solution` adds a solution, only when the user asks |
| `file_monitor.py` | Interval-based quarantine scanning for auto-intake; waits while `.upload_token.*` files are present |
| `filter_catalog.py` | The filters. The name in the FITS header decides which filter a frame has: `fits_files.filter_raw` is that name, `filter_id` the filter (`filters`, `filter_names`), and `filter` its plain name to show, which filters can share. Compare filters with `same_filter()` or `identity()`, not by name |
| `processing_history.py` | Reads PixInsight projects and XISF histories, follows an image back to its masters, and puts the steps in words. Only reads |
| `final_images.py` | The final images of a processing set (`final_images` table): keeps their histories, writes them into the set's notes between two markers, and makes AstroBin's acquisition CSV on demand. Raise `VERSION` when the wording or tracing changes |
| `wbpp.py` | Which light frames are in the masters that WBPP made, and its log's reasons for leaving others out. `final_images.py` uses it when an image's history doesn't lead to its frames. Only reads |
| `flat_grouping.py` | Groups a session's lights with their flats in `raw/FLATSET_<date>`. Has `gain_of()` for matching flats, and `settings_of()` (gain and offset) for darks and bias: what isn't recorded fits any other |
| `calibration_use.py` | Which bias, darks and flats of a processing set go with which of its light frames, for the frames table. Each file's size counts once |
| `validation.py` | Scores files for metadata completeness |
| `equipment_catalog.py` | The cameras and telescopes in the database. `load_config()` and `web.app` use its lists for matching; call `use_equipment()` after a change in the web app |
| `equipment_manager.py` | The form that matching uses for cameras and telescopes, and reading the old JSON files |
| `auth.py` | Users, password hashing and login sessions; `web/login_gate.py` requires a login for every request except its `PUBLIC_PATHS` |
| `s3_backup/` | S3 backups. All AWS clients come from `aws.py`, which picks the access key; `bucket_setup.py` creates and checks buckets |
| `processing_session_manager.py` | Manages processing workflows end-to-end |

### Database Schema (key tables)

`fits_files.ra` and `dec` are the target's position in degrees, stored as text. `OBJCTRA` headers are in hours.

- **`fits_files`** — one row per FITS file; 100+ columns including all FITS header values, `imaging_session_id` FK, `frame_type`. The session ID is also written to the `IMGSESS` FITS header on migration, not to a DB column
- **`imaging_sessions`** — grouped capture sessions; primary key is a string ID (not integer)
- **`processing_sessions`** — processing sets (workflows); linked to imaging sessions
- **`processing_session_files`** — M2M join between processing sessions and source files

### Web Routes (`web/routes/`)

Each file corresponds to a logical API group mounted in `web/app.py`. All routes return JSON, except the thumbnails in `overview.py`, which also serves targets and imaging history. The frontend in `static/` is a Vue 3 SPA that calls these endpoints via `static/js/services/api-service.js`.

One imaging session or processing set has a page of its own (`/imaging-session?id=`, `/processing-set?id=`): `static/session.html` with `static/js/session-page.js` as its root. Open them through `static/js/services/session-pages.js`, which reuses one browser tab for each kind, takes the menu's links back to the main tab, and tells the other tabs about changes. Shared dialogs run under both roots, so what they use of `$root` must exist in both.

### Configuration

`config.json` (from template) is the sole config file. Key sections:
- `paths` — quarantine_dir, image_dir, database_path, processing_dir, notes_dir
- `database` — connection string, table name overrides
- `file_monitoring` — extensions, scan interval, auto_process flag
- `equipment` — paths to cameras.json, telescopes.json and filters.json, which are only read to fill a catalog that has no equipment yet
- `logging` — level, file, rotation

Cameras, telescopes and filters are in the database. The setting `equipment.in_database` says that cameras and telescopes were taken over from the JSON files.

## Important Naming Conventions (Phase 4)

The codebase went through four migration phases. Phase 4 (complete) removed all backward-compatibility aliases. Use only the **current** names:

| Old (removed) | Current |
|---------------|---------|
| `Session` | `ImagingSession` |
| `file.imaging_session_id` was `file.session_id` | `file.imaging_session_id` |
| `session.id` was `session.session_id` | `session.id` |
| `session.date` was `session.session_date` | `session.date` |
| `file.width_pixels` was `file.x` | `file.width_pixels` |
| `file.height_pixels` was `file.y` | `file.height_pixels` |
| FITS keyword `IMG_SESS` | `IMGSESS` |

What the code and database call a processing session is a **processing set** in everything the user sees: the web pages, messages, the README and the CLI. Class, table, column and API names keep `processing_session`. The old CLI names still work through `add_old_name` and the option helpers in `cli/utils.py`.

Do not introduce `Session` aliases or old column names anywhere in new code.

## File Organization on Disk

The library organizes files under `image_dir` as:
- Light frames: `{object}/{camera}/{telescope}/{filter}/{date}/`
- Calibration: `CALIBRATION/{camera}/{type}/{filter_or_exposure}/{date}/` (flats: `FLAT/{telescope}/{filter}/{date}/`)
- Processing outputs: `processing/{session_id}/{calibration,intermediate,final}/`
- Processing session inputs (links): `raw/FLATSET_{flat date}/{lights,flats}/` and `raw/calibration/{darks,bias}/`. WBPP reads `FLATSET` from the path as a grouping keyword (see `flat_grouping.py`). Sessions made before this use `raw/lights` and `raw/calibration/flats` until converted with "Group by Flats".

## Database Migrations

Ad-hoc migration scripts live in `migrations/` (Alembic is installed but migrations are mostly manual scripts). When adding columns, prefer adding a script to `migrations/` and updating both `models.py` and any affected route handlers.
