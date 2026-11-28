"""
Review service: the single method both the dashboard and the Operations review
queue use to decide which quarantine files need review and why.

Files are re-scored live with FitsValidator, so the answer always reflects the
current equipment lists; changed scores are written back to the database.
"""
import statistics
from collections import defaultdict

from models import FitsFile
from validation import (
    AUTO_MIGRATE_THRESHOLD,
    REVIEW_THRESHOLD,
    FitsValidator,
    is_ready,
    quarantine_filter,
    record_from_fits_file,
)

SEVERITY_ORDER = {"error": 0, "warning": 1, "info": 2}

_MARK_BAD_FIX = {
    "fix_id": "mark_as_bad",
    "label": "Mark as bad",
    "description": (
        "Moves the files to Quarantine/Bad. Use Delete Bad Files on the Operations "
        "page to remove them."
    ),
    "params": {},
}


def _set_field_fix(field: str, label: str, input_label: str) -> dict:
    return {
        "fix_id": "set_field_value",
        "label": label,
        "description": "Sets this value on every file in the group.",
        "params": {"field": field, "value": None, "input_label": input_label},
    }


def _set_existing_fix(field: str, current_value: str) -> dict:
    return {
        "fix_id": "rename_value_in_db",
        "label": f"Set to an existing {field}",
        "description": f"Choose the {field} these files were taken with.",
        "params": {"field": field, "current_value": current_value, "new_value": None},
    }


def _mode_or_none(values: list):
    clean = [v for v in values if v is not None]
    if not clean:
        return None
    return statistics.multimode(clean)[0]


def _suggest_proper_name(raw_name: str) -> str:
    """'SPECTRAL-PRO' → 'Spectral-Pro'"""
    return "-".join(part.capitalize() for part in raw_name.split("-"))


def _file_dict(f: FitsFile) -> dict:
    return {
        "id": f.id,
        "file": f.file,
        "folder": f.folder,
        "frame_type": f.frame_type,
        "filter": f.filter,
        "object": f.object,
        "camera": f.camera,
        "telescope": f.telescope,
        "obs_date": f.obs_date,
        "validation_score": f.validation_score,
        "validation_notes": f.validation_notes,
    }


# ── grouping logic ────────────────────────────────────────────────────────────

def build_review_groups(entries, filter_mappings: dict, cameras, telescopes) -> list:
    """Group not-ready quarantine files by issue.

    `entries` is a list of (FitsFile, ValidationResult | None); a None result means the
    file has never been validated. Every entry lands in at least one group.
    """
    groups: dict[str, dict] = {}
    claimed: set[int] = set()
    camera_raw: dict[str, list] = defaultdict(list)
    telescope_raw: dict[str, list] = defaultdict(list)

    def add_to_group(group_id: str, meta: dict, file_entry: dict):
        if group_id not in groups:
            groups[group_id] = {"meta": meta, "files": []}
        groups[group_id]["files"].append(file_entry)
        claimed.add(file_entry["id"])

    for f, vres in entries:
        fe = _file_dict(f)
        if vres is None:
            add_to_group("not_validated", {
                "group_id": "not_validated",
                "issue_type": "not_validated",
                "severity": "warning",
                "issue_summary": "Not yet validated",
                "detail": (
                    "These files have been cataloged but never scored, so they cannot "
                    "migrate. Validate them to score them now."
                ),
                "available_fixes": [
                    {
                        "fix_id": "validate_now",
                        "label": "Validate now",
                        "description": "Score these files using the current equipment lists.",
                        "params": {},
                    }
                ],
            }, fe)
            continue
        codes = {i.code for i in vres.issues}
        frame_type = f.frame_type or ""
        obj_raw = f.object or ""
        obj_lower = obj_raw.lower()
        filter_val = f.filter or ""
        camera_val = f.camera or ""
        telescope_val = f.telescope or ""

        # non_standard_filter
        if "filter_nonstandard" in codes:
            gid = f"non_standard_filter__{filter_val}"
            meta = {
                "group_id": gid,
                "issue_type": "non_standard_filter",
                "severity": "warning",
                "issue_summary": f"Filter '{filter_val}' is not in the filter list",
                "detail": (
                    "This filter name is not recognised. Adding it will restore full "
                    "scoring and allow these files to auto-migrate."
                ),
                "available_fixes": [
                    {
                        "fix_id": "add_filter_to_list",
                        "label": f"Add '{filter_val}' to the filter list",
                        "description": (
                            "Registers this as a known filter. Files will be "
                            "re-validated and will reach 100/100."
                        ),
                        "params": {
                            "raw_name": filter_val,
                            "proper_name": _suggest_proper_name(filter_val),
                        },
                    },
                    {
                        "fix_id": "rename_value_in_db",
                        "label": "Rename to an existing filter",
                        "description": (
                            "Use if this is a typo or alias for a filter already in the list."
                        ),
                        "params": {
                            "field": "filter",
                            "current_value": filter_val,
                            "new_value": None,
                        },
                    },
                ],
            }
            add_to_group(gid, meta, fe)

        # non_standard_camera
        if "camera_nonstandard" in codes:
            gid = f"non_standard_camera__{camera_val}"
            meta = {
                "group_id": gid,
                "issue_type": "non_standard_camera",
                "severity": "warning",
                "issue_summary": f"Camera '{camera_val}' is not in the camera list",
                "detail": (
                    "This camera is not recognised. Adding it will improve scoring. "
                    "The OSC/mono setting determines how filter scores are calculated."
                ),
                "available_fixes": [
                    {
                        "fix_id": "add_camera_to_list",
                        "label": f"Add '{camera_val}' to the camera list",
                        "description": (
                            "Registers this camera. OSC = colour/one-shot; "
                            "mono = narrowband/broadband with separate filters."
                        ),
                        "params": {
                            "camera": camera_val,
                            "bin": 1,
                            "x": None,
                            "y": None,
                            "type": "CMOS",
                            "brand": "",
                            "pixel": None,
                            "rgb": True,
                            "comments": "",
                            "prefill": {},
                        },
                    },
                    {
                        "fix_id": "rename_value_in_db",
                        "label": "Rename to an existing camera",
                        "description": (
                            "Use if this is a typo or alias for a camera already in the list."
                        ),
                        "params": {
                            "field": "camera",
                            "current_value": camera_val,
                            "new_value": None,
                        },
                    },
                ],
            }
            add_to_group(gid, meta, fe)
            camera_raw[gid].append(
                {"x": f.width_pixels, "y": f.height_pixels, "focal": f.focal_length}
            )

        # camera_unresolved (pixel dims matched, but couldn't be confirmed against
        # any single camera's instrument/color signature -- see equipment_identifier.py)
        if "camera_missing" in codes and camera_val.upper() == "UNKNOWN":
            instrument_val = f.instrument or ""
            gid = f"camera_unresolved__{f.width_pixels}x{f.height_pixels}__{instrument_val or 'NONE'}"
            meta = {
                "group_id": gid,
                "issue_type": "camera_unresolved",
                "severity": "error",
                "issue_summary": (
                    f"Unidentified camera ({f.width_pixels}×{f.height_pixels}px, "
                    f"INSTRUME='{instrument_val or '(none)'}')"
                ),
                "detail": (
                    "Pixel dimensions didn't uniquely confirm a known camera — either this "
                    "sensor is shared with another registered camera and the INSTRUME text "
                    "didn't confirm either one, or this exact INSTRUME string hasn't been "
                    "seen before. Assign it below; the pairing is remembered, so this exact "
                    "signature resolves automatically from now on."
                ),
                "available_fixes": [
                    {
                        "fix_id": "assign_camera_fingerprint",
                        "label": "Assign to existing camera",
                        "description": (
                            "Use if this is really one of your registered cameras — "
                            "just an INSTRUME string variant it hasn't seen before."
                        ),
                        "params": {"camera_name": None},
                    },
                    {
                        "fix_id": "add_camera_to_list",
                        "label": "This is a new camera",
                        "description": "Register a brand-new camera and remember its fingerprint.",
                        "params": {
                            "camera": instrument_val,
                            "bin": 1,
                            "x": f.width_pixels,
                            "y": f.height_pixels,
                            "type": "CMOS",
                            "brand": "",
                            "pixel": None,
                            "rgb": True,
                            "comments": "",
                            "prefill": {},
                        },
                    },
                ],
            }
            add_to_group(gid, meta, fe)

        # non_standard_telescope
        if "telescope_nonstandard" in codes:
            gid = f"non_standard_telescope__{telescope_val}"
            meta = {
                "group_id": gid,
                "issue_type": "non_standard_telescope",
                "severity": "warning",
                "issue_summary": f"Telescope '{telescope_val}' is not in the telescope list",
                "detail": "This telescope is not recognised. Adding it will improve scoring.",
                "available_fixes": [
                    {
                        "fix_id": "add_telescope_to_list",
                        "label": f"Add '{telescope_val}' to the telescope list",
                        "description": "Registers this telescope.",
                        "params": {
                            "scope": telescope_val,
                            "focal": None,
                            "aperture": None,
                            "make": "",
                            "type": "Refractor",
                            "subtype": "",
                            "comments": "",
                            "prefill": {},
                        },
                    },
                    {
                        "fix_id": "rename_value_in_db",
                        "label": "Rename to an existing telescope",
                        "description": (
                            "Use if this is a typo or alias for a telescope already in the list."
                        ),
                        "params": {
                            "field": "telescope",
                            "current_value": telescope_val,
                            "new_value": None,
                        },
                    },
                ],
            }
            add_to_group(gid, meta, fe)
            telescope_raw[gid].append({"focal": f.focal_length})

        # suspect_frame_type
        if frame_type == "LIGHT" and any(
            kw in obj_lower for kw in ("flat", "dark", "bias", "adhoc")
        ):
            gid = f"suspect_frame_type__LIGHT__{obj_raw}"
            meta = {
                "group_id": gid,
                "issue_type": "suspect_frame_type",
                "severity": "warning",
                "issue_summary": f"Suspect frame type: LIGHT / '{obj_raw}'",
                "detail": (
                    "Frame type is LIGHT but the object name suggests a calibration frame."
                ),
                "available_fixes": [
                    {
                        "fix_id": "change_frame_type",
                        "label": "Change frame type",
                        "description": "Correct the frame type to match the actual data.",
                        "params": {"new_frame_type": None},
                    }
                ],
            }
            add_to_group(gid, meta, fe)

        # unknown_frame_type (score = 0)
        if "unknown_frame_type" in codes:
            gid = f"unknown_frame_type__{frame_type}"
            meta = {
                "group_id": gid,
                "issue_type": "unknown_frame_type",
                "severity": "error",
                "issue_summary": f"Unknown frame type: '{frame_type}'",
                "detail": (
                    "Frame type is not one of LIGHT / FLAT / DARK / BIAS. "
                    "These files score 0 until corrected."
                ),
                "available_fixes": [
                    {
                        "fix_id": "change_frame_type",
                        "label": "Change frame type",
                        "description": "Set the correct frame type to enable scoring.",
                        "params": {"new_frame_type": None},
                    }
                ],
            }
            add_to_group(gid, meta, fe)

        # missing_object (inform only)
        if "missing_object" in codes:
            gid = "missing_object"
            meta = {
                "group_id": gid,
                "issue_type": "missing_object",
                "severity": "info",
                "issue_summary": "Missing or invalid object name",
                "detail": (
                    "These files have no recognised object name. This reduces the "
                    "validation score but cannot be fixed automatically."
                ),
                "available_fixes": [],
            }
            add_to_group(gid, meta, fe)

        # invalid_exposure
        if "invalid_exposure" in codes:
            gid = f"invalid_exposure__{frame_type}"
            add_to_group(gid, {
                "group_id": gid,
                "issue_type": "invalid_exposure",
                "severity": "error",
                "issue_summary": f"Missing or zero exposure time ({frame_type})",
                "detail": (
                    "The exposure time is missing or zero. Frames like this are usually "
                    "aborted or test captures. Set the correct exposure if you know it, or "
                    "mark them as bad so the Bad Files cleanup removes them."
                ),
                "available_fixes": [
                    _set_field_fix("exposure", "Set exposure time", "Exposure (seconds)"),
                    _MARK_BAD_FIX,
                ],
            }, fe)

        # missing_obs_date
        if "missing_obs_date" in codes:
            add_to_group("missing_obs_date", {
                "group_id": "missing_obs_date",
                "issue_type": "missing_obs_date",
                "severity": "error",
                "issue_summary": "Missing observation date",
                "detail": (
                    "There is no DATE-OBS, so the file cannot be placed in a dated library "
                    "folder or imaging session."
                ),
                "available_fixes": [_MARK_BAD_FIX],
            }, fe)

        # camera_missing (empty/NONE camera, as opposed to an UNKNOWN fingerprint miss)
        if "camera_missing" in codes and camera_val.upper() != "UNKNOWN":
            add_to_group("camera_missing", {
                "group_id": "camera_missing",
                "issue_type": "camera_missing",
                "severity": "error",
                "issue_summary": "Camera not set",
                "detail": "No camera is recorded for these files.",
                "available_fixes": [_set_existing_fix("camera", camera_val)],
            }, fe)

        # telescope_missing
        if "telescope_missing" in codes:
            add_to_group("telescope_missing", {
                "group_id": "telescope_missing",
                "issue_type": "telescope_missing",
                "severity": "warning",
                "issue_summary": "Telescope not set",
                "detail": "No telescope is recorded for these files.",
                "available_fixes": [_set_existing_fix("telescope", telescope_val)],
            }, fe)

        # filter_missing / filter_mono_none
        if "filter_missing" in codes or "filter_mono_none" in codes:
            mono_none = "filter_mono_none" in codes
            gid = f"filter_{'mono_none' if mono_none else 'missing'}__{camera_val}"
            add_to_group(gid, {
                "group_id": gid,
                "issue_type": "filter_mono_none" if mono_none else "filter_missing",
                "severity": "warning",
                "issue_summary": (
                    f"Mono camera '{camera_val}' with no filter" if mono_none
                    else "Filter not set"
                ),
                "detail": (
                    "Mono frames normally record a filter. Set the filter that was used."
                    if mono_none else "No filter is recorded for these files."
                ),
                "available_fixes": [_set_existing_fix("filter", filter_val)],
            }, fe)

        # focal_length_missing
        if "focal_length_missing" in codes:
            add_to_group("focal_length_missing", {
                "group_id": "focal_length_missing",
                "issue_type": "focal_length_missing",
                "severity": "info",
                "issue_summary": "Missing focal length",
                "detail": "FOCALLEN is not recorded. Set it if you know the value.",
                "available_fixes": [
                    _set_field_fix("focal_length", "Set focal length", "Focal length (mm)"),
                ],
            }, fe)

        # coordinates_missing
        if "coordinates_missing" in codes:
            add_to_group("coordinates_missing", {
                "group_id": "coordinates_missing",
                "issue_type": "coordinates_missing",
                "severity": "info",
                "issue_summary": "Missing RA/Dec coordinates",
                "detail": (
                    "These frames have no RA/Dec. This can't be fixed here; if they are "
                    "unusable, mark them as bad."
                ),
                "available_fixes": [_MARK_BAD_FIX],
            }, fe)

        # Catch-all: a not-ready file that no group above claimed
        if fe["id"] not in claimed:
            add_to_group("other", {
                "group_id": "other",
                "issue_type": "other",
                "severity": "warning",
                "issue_summary": "Other validation issues",
                "detail": "See each file's validation notes for what reduced its score.",
                "available_fixes": [_MARK_BAD_FIX],
            }, fe)

    # Populate camera prefill from accumulated raw values
    for gid, raw_list in camera_raw.items():
        xs = _mode_or_none([r["x"] for r in raw_list])
        ys = _mode_or_none([r["y"] for r in raw_list])
        focal_hint = _mode_or_none([r["focal"] for r in raw_list])
        for fix in groups[gid]["meta"]["available_fixes"]:
            if fix["fix_id"] == "add_camera_to_list":
                fix["params"]["x"] = xs
                fix["params"]["y"] = ys
                fix["params"]["prefill"] = {
                    "x": xs,
                    "y": ys,
                    "focal_length_hint": focal_hint,
                }

    # Populate telescope prefill
    for gid, raw_list in telescope_raw.items():
        focal = _mode_or_none([r["focal"] for r in raw_list])
        for fix in groups[gid]["meta"]["available_fixes"]:
            if fix["fix_id"] == "add_telescope_to_list":
                fix["params"]["focal"] = focal
                fix["params"]["prefill"] = {"focal": focal}

    # Assemble final list with file_count, sorted by severity then group_id
    result = []
    for g in groups.values():
        entry = dict(g["meta"])
        entry["file_count"] = len(g["files"])
        entry["files"] = g["files"]
        result.append(entry)

    result.sort(key=lambda g: (SEVERITY_ORDER.get(g["severity"], 99), g["group_id"]))
    return result


def get_review_state(session, db_service, quarantine_dir: str,
                     filter_mappings: dict, cameras, telescopes) -> dict:
    """Re-score every quarantine file and group the ones that are not ready.

    Returns counts plus the review groups. `needs_review` is the number of distinct
    files that are not ready to migrate (score below the threshold, or never scored).
    Scores, notes and migration_ready that differ from what is stored are updated.
    """
    validator = FitsValidator(db_service)
    files = session.query(FitsFile).filter(quarantine_filter(quarantine_dir)).all()

    entries = []
    ready = 0
    counts = {"review_80_94": 0, "below_80": 0, "not_validated": 0}
    dirty = False
    for f in files:
        if f.validation_score is None:
            counts["not_validated"] += 1
            entries.append((f, None))
            continue
        result = validator.validate_record(record_from_fits_file(f))
        notes = "; ".join(result.notes) if result.notes else None
        if (f.validation_score != result.score or f.validation_notes != notes
                or bool(f.migration_ready) != bool(result.migration_ready)):
            f.validation_score = result.score
            f.validation_notes = notes
            f.migration_ready = result.migration_ready
            dirty = True
        if is_ready(result.score):
            ready += 1
            continue
        counts["review_80_94" if result.score >= REVIEW_THRESHOLD else "below_80"] += 1
        entries.append((f, result))
    if dirty:
        session.commit()

    groups = build_review_groups(entries, filter_mappings, cameras, telescopes)
    return {
        "ready": ready,
        "needs_review": len(entries),
        "breakdown": counts,
        "thresholds": {"ready": AUTO_MIGRATE_THRESHOLD, "review": REVIEW_THRESHOLD},
        "groups": groups,
    }
