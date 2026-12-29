"""
Review Queue routes — surface quarantine files that need manual attention and
provide one-click fixes for common issues.
"""
import json
import os
import shutil
import sys
import logging
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import func

import filter_catalog
from models import Filter, FitsFile
from review_service import get_review_state
from validation import FitsValidator, quarantine_filter, record_from_fits_file
from web.dependencies import get_config, get_db_service
from web.routes.filters import use_changes

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api")

VALID_FRAME_TYPES = {"LIGHT", "FLAT", "DARK", "BIAS"}
SETTABLE_NUMERIC_FIELDS = {"exposure", "focal_length"}


class ApplyFixRequest(BaseModel):
    fix_id: str
    params: dict
    file_ids: list[int]


# ── re-validation helper ──────────────────────────────────────────────────────

def _revalidate_files(db_session, file_ids: list[int], db_service) -> dict:
    """Re-run validation on given file IDs, update DB, return {str(id): new_score}."""
    validator = FitsValidator(db_service)
    results = {}
    for file_id in file_ids:
        fits_file = db_session.get(FitsFile, file_id)
        if not fits_file:
            continue
        result = validator.validate_record(record_from_fits_file(fits_file))
        fits_file.validation_score = result.score
        fits_file.validation_notes = "; ".join(result.notes) if result.notes else None
        fits_file.migration_ready = result.migration_ready
        results[str(file_id)] = result.score
    db_session.commit()
    return results


# ── camera fingerprint helper ─────────────────────────────────────────────────

def _assign_camera_and_learn_fingerprints(session, db_service, file_ids: list[int], camera_name: str):
    """Set `camera` on the given files and record their (dims, instrument) ->
    camera fingerprint so this exact signature auto-resolves next time."""
    files = session.query(FitsFile).filter(FitsFile.id.in_(file_ids)).all()
    for f in files:
        f.camera = camera_name
        if f.width_pixels and f.height_pixels:
            is_color = None
            if f.bayerpat:
                is_color = f.bayerpat.strip().upper() != "NONE"
            db_service.add_camera_fingerprint(
                x_pixels=f.width_pixels,
                y_pixels=f.height_pixels,
                instrument=(f.instrument or None),
                camera_name=camera_name,
                is_color=is_color,
                source="review",
            )
    session.commit()


# ── equipment reload helper ───────────────────────────────────────────────────

def _reload_equipment(config):
    """Reload equipment JSON into app globals and re-sync DB equipment tables."""
    from equipment_manager import EquipmentManager
    from cli.utils import convert_equipment_for_db

    app_module = sys.modules["web.app"]
    em = EquipmentManager(config.equipment)
    app_module.cameras, app_module.telescopes, _ = em.load_equipment()
    app_module.db_service.initialize_equipment(
        *convert_equipment_for_db(app_module.cameras, app_module.telescopes)
    )


def _write_json_atomic(path: Path, data):
    """Write JSON atomically: write to .tmp then os.replace."""
    tmp = path.with_suffix(".tmp")
    try:
        tmp.write_text(json.dumps(data, indent=2))
        os.replace(tmp, path)
    except Exception:
        if tmp.exists():
            tmp.unlink()
        raise


# ── GET /api/review-queue ─────────────────────────────────────────────────────

@router.get("/review-queue")
async def get_review_queue(
    db_service=Depends(get_db_service),
    config=Depends(get_config),
):
    app_module = sys.modules["web.app"]
    session = db_service.db_manager.get_session()
    try:
        filter_mappings = app_module.filter_mappings
        cameras = app_module.cameras
        telescopes = app_module.telescopes

        state = get_review_state(
            session, db_service, config.paths.quarantine_dir,
            filter_mappings, cameras, telescopes,
        )
        groups = state["groups"]

        return {
            # Same number the dashboard shows as "Needs Review"
            "total_files": state["needs_review"],
            "breakdown": state["breakdown"],
            "known_filters": [
                {"id": f.id, "label": filter_catalog.label(f)}
                for f in session.query(Filter).order_by(func.lower(Filter.name), Filter.product)
            ],
            "known_cameras": [c.camera for c in cameras],
            "known_telescopes": [t.scope for t in telescopes],
            "groups": groups,
        }
    finally:
        session.close()


# ── POST /api/review-queue/apply-fix ─────────────────────────────────────────

@router.post("/review-queue/apply-fix")
async def apply_fix(
    body: ApplyFixRequest,
    db_service=Depends(get_db_service),
    config=Depends(get_config),
):
    if not body.file_ids:
        raise HTTPException(status_code=422, detail="file_ids must not be empty")

    session = db_service.db_manager.get_session()
    try:
        handlers = {
            "add_filter_to_list": _fix_add_filter,
            "add_camera_to_list": _fix_add_camera,
            "add_telescope_to_list": _fix_add_telescope,
            "rename_value_in_db": _fix_rename_value,
            "change_frame_type": _fix_change_frame_type,
            "assign_camera_fingerprint": _fix_assign_camera_fingerprint,
            "set_field_value": _fix_set_field_value,
            "validate_now": _fix_validate_now,
            "mark_as_bad": _fix_mark_as_bad,
        }
        handler = handlers.get(body.fix_id)
        if handler is None:
            raise HTTPException(status_code=422, detail=f"Unknown fix_id: '{body.fix_id}'")

        if body.fix_id in ("add_camera_to_list",
                           "add_telescope_to_list", "mark_as_bad"):
            return handler(session, body.params, body.file_ids, db_service, config)
        else:
            return handler(session, body.params, body.file_ids, db_service)
    finally:
        session.close()


# ── fix implementations ───────────────────────────────────────────────────────

def _fix_add_filter(session, params, file_ids, db_service):
    """Say which filter a name in the FITS headers means: one of the list, or a new one."""
    raw_name = (params.get("raw_name") or "").strip()
    name = (params.get("proper_name") or "").strip()
    if not raw_name or len(raw_name) > 60:
        raise HTTPException(status_code=422, detail="raw_name is required")

    if params.get("filter_id"):
        chosen = session.get(Filter, params["filter_id"])
        if not chosen:
            raise HTTPException(status_code=422, detail="Choose one of the filters")
    elif not name or len(name) > 50:
        raise HTTPException(status_code=422, detail="Enter the name to show")
    else:
        chosen = Filter(name=name, product=(params.get("product") or "").strip()[:120] or None)
        session.add(chosen)
        session.flush()
    filter_catalog.give_name(session, raw_name, chosen)
    session.commit()
    use_changes(session)

    new_scores = _revalidate_files(session, file_ids, db_service)
    return {
        "fixed_count": len(file_ids),
        "revalidated_count": len(file_ids),
        "new_scores": new_scores,
        "warnings": [],
    }


def _fix_add_camera(session, params, file_ids, db_service, config):
    camera_name = (params.get("camera") or "").strip()
    brand = (params.get("brand") or "").strip()
    x = params.get("x")
    y = params.get("y")
    if not camera_name or not brand or x is None or y is None:
        raise HTTPException(
            status_code=422, detail="camera, brand, x, and y are required"
        )

    cameras_path = Path(config.equipment.cameras_file)
    with open(cameras_path) as fh:
        cameras = json.load(fh)

    if any(c["camera"] == camera_name for c in cameras):
        raise HTTPException(
            status_code=409, detail=f"Camera '{camera_name}' is already in the camera list"
        )

    cameras.append({
        "camera": camera_name,
        "bin": params.get("bin", 1),
        "x": x,
        "y": y,
        "type": params.get("type", "CMOS"),
        "brand": brand,
        "pixel": params.get("pixel"),
        "rgb": params.get("rgb", True),
        "comments": params.get("comments", ""),
    })
    _write_json_atomic(cameras_path, cameras)
    _reload_equipment(config)

    # Explicitly assign the selected files (they may currently be "UNKNOWN",
    # not the raw camera_val, if they came via the camera_unresolved group)
    # and remember their fingerprint so this signature auto-resolves next time.
    _assign_camera_and_learn_fingerprints(session, db_service, file_ids, camera_name)

    all_with_camera = session.query(FitsFile).filter(FitsFile.camera == camera_name).all()
    all_ids = [f.id for f in all_with_camera]
    new_scores = _revalidate_files(session, all_ids, db_service)

    return {
        "fixed_count": len(file_ids),
        "revalidated_count": len(all_ids),
        "new_scores": {str(fid): new_scores.get(str(fid)) for fid in file_ids},
        "warnings": [],
    }


def _fix_assign_camera_fingerprint(session, params, file_ids, db_service):
    camera_name = (params.get("camera_name") or "").strip()
    if not camera_name:
        raise HTTPException(status_code=422, detail="camera_name is required")

    app_module = sys.modules["web.app"]
    known = {c.camera for c in app_module.cameras}
    if camera_name not in known:
        raise HTTPException(
            status_code=422, detail=f"'{camera_name}' is not a known camera name"
        )

    _assign_camera_and_learn_fingerprints(session, db_service, file_ids, camera_name)
    new_scores = _revalidate_files(session, file_ids, db_service)

    return {
        "fixed_count": len(file_ids),
        "revalidated_count": len(file_ids),
        "new_scores": new_scores,
        "warnings": [],
    }


def _fix_add_telescope(session, params, file_ids, db_service, config):
    scope_name = (params.get("scope") or "").strip()
    if not scope_name:
        raise HTTPException(status_code=422, detail="scope is required")

    telescopes_path = Path(config.equipment.telescopes_file)
    with open(telescopes_path) as fh:
        telescopes = json.load(fh)

    if any(t["scope"] == scope_name for t in telescopes):
        raise HTTPException(
            status_code=409, detail=f"Telescope '{scope_name}' is already in the telescope list"
        )

    focal = params.get("focal")
    if focal is not None:
        try:
            focal = int(focal)
        except (TypeError, ValueError):
            focal = None

    telescopes.append({
        "scope": scope_name,
        "focal": focal,
        "aperture": params.get("aperture"),
        "make": params.get("make", ""),
        "type": params.get("type", "Refractor"),
        "subtype": params.get("subtype", ""),
        "comments": params.get("comments", ""),
    })
    _write_json_atomic(telescopes_path, telescopes)
    _reload_equipment(config)

    all_with_scope = session.query(FitsFile).filter(FitsFile.telescope == scope_name).all()
    all_ids = [f.id for f in all_with_scope]
    new_scores = _revalidate_files(session, all_ids, db_service)

    return {
        "fixed_count": len(file_ids),
        "revalidated_count": len(all_ids),
        "new_scores": {str(fid): new_scores.get(str(fid)) for fid in file_ids},
        "warnings": [],
    }


def _fix_rename_value(session, params, file_ids, db_service):
    field = params.get("field", "")
    current_value = params.get("current_value", "")  # noqa: F841 — informational only
    new_value = params.get("new_value", "")

    if field not in ("filter", "camera", "telescope"):
        raise HTTPException(
            status_code=422, detail="field must be one of 'filter', 'camera', 'telescope'"
        )
    if not new_value:
        raise HTTPException(status_code=422, detail="new_value is required")

    app_module = sys.modules["web.app"]

    values = {field: new_value}
    if field == "filter":
        chosen = session.get(Filter, int(new_value)) if str(new_value).isdigit() else None
        if not chosen:
            raise HTTPException(status_code=422, detail="Choose one of the filters")
        values = {"filter": chosen.name, "filter_id": chosen.id}
    elif field == "camera":
        known = {c.camera for c in app_module.cameras}
        if new_value not in known:
            raise HTTPException(
                status_code=422, detail=f"'{new_value}' is not a known camera name"
            )
    elif field == "telescope":
        known = {t.scope for t in app_module.telescopes}
        if new_value not in known:
            raise HTTPException(
                status_code=422, detail=f"'{new_value}' is not a known telescope name"
            )

    session.query(FitsFile).filter(FitsFile.id.in_(file_ids)).update(
        values, synchronize_session="fetch"
    )
    session.commit()

    new_scores = _revalidate_files(session, file_ids, db_service)

    return {
        "fixed_count": len(file_ids),
        "revalidated_count": len(file_ids),
        "new_scores": new_scores,
        "warnings": [],
    }


def _fix_change_frame_type(session, params, file_ids, db_service):
    new_frame_type = (params.get("new_frame_type") or "").upper()
    if new_frame_type not in VALID_FRAME_TYPES:
        raise HTTPException(
            status_code=422,
            detail=f"new_frame_type must be one of {sorted(VALID_FRAME_TYPES)}",
        )

    warnings = []
    for file_id in file_ids:
        fits_file = session.get(FitsFile, file_id)
        if not fits_file:
            continue
        if fits_file.frame_type == "LIGHT" and new_frame_type != "LIGHT":
            if fits_file.imaging_session_id:
                warnings.append(
                    f"File {file_id} ('{fits_file.file}') has an imaging session association "
                    f"(session_id={fits_file.imaging_session_id}). Consider clearing it manually."
                )
        fits_file.frame_type = new_frame_type
    session.commit()

    new_scores = _revalidate_files(session, file_ids, db_service)

    return {
        "fixed_count": len(file_ids),
        "revalidated_count": len(file_ids),
        "new_scores": new_scores,
        "warnings": warnings,
    }


def _fix_set_field_value(session, params, file_ids, db_service):
    field = params.get("field", "")
    if field not in SETTABLE_NUMERIC_FIELDS:
        raise HTTPException(
            status_code=422,
            detail=f"field must be one of {sorted(SETTABLE_NUMERIC_FIELDS)}",
        )
    try:
        value = float(params.get("value"))
    except (TypeError, ValueError):
        raise HTTPException(status_code=422, detail="value must be a number")
    if value <= 0:
        raise HTTPException(status_code=422, detail="value must be greater than 0")

    session.query(FitsFile).filter(FitsFile.id.in_(file_ids)).update(
        {field: value}, synchronize_session="fetch"
    )
    session.commit()

    new_scores = _revalidate_files(session, file_ids, db_service)
    return {
        "fixed_count": len(file_ids),
        "revalidated_count": len(file_ids),
        "new_scores": new_scores,
        "warnings": [],
    }


def _fix_validate_now(session, params, file_ids, db_service):
    new_scores = _revalidate_files(session, file_ids, db_service)
    return {
        "fixed_count": len(new_scores),
        "revalidated_count": len(new_scores),
        "new_scores": new_scores,
        "warnings": [],
    }


def _fix_mark_as_bad(session, params, file_ids, db_service, config):
    """Move files to Quarantine/Bad (same as the BAD_ prefix handling in file_organizer)."""
    bad_folder = Path(config.paths.quarantine_dir) / "Bad"
    bad_folder.mkdir(exist_ok=True)

    files = (
        session.query(FitsFile)
        .filter(FitsFile.id.in_(file_ids), quarantine_filter(config.paths.quarantine_dir))
        .all()
    )
    moved = 0
    warnings = []
    for f in files:
        src = Path(f.folder) / f.file
        dest = bad_folder / f.file
        if dest.exists():
            warnings.append(f"'{f.file}' already exists in Bad; left in place")
            continue
        if not src.exists():
            warnings.append(f"'{f.file}' not found on disk; left in place")
            continue
        shutil.move(str(src), str(dest))
        f.folder = str(bad_folder)
        f.migration_ready = False
        session.commit()  # keep the DB in step with each file move
        moved += 1

    skipped = len(file_ids) - len(files)
    if skipped:
        warnings.append(f"{skipped} file(s) were not in quarantine and were skipped")
    return {
        "fixed_count": moved,
        "revalidated_count": 0,
        "new_scores": {},
        "warnings": warnings,
    }
