"""Backend logic for Multi-Save Profile Slots and Visual Custom Illustration Workshop."""

from __future__ import annotations

import base64
import binascii
from copy import deepcopy
import json
import math
import os
from pathlib import Path
import re
import struct
import time
from typing import Any
from uuid import uuid4

from ..const.filepath import (
    CHAR_PATCH_TABLE,
    CHARACTER_TABLE,
    SKIN_TABLE,
    UNIEQUIP_TABLE,
)
from ..util.const_json_loader import const_json_loader
from ..util.extra_save import ExtraSave
from ..util.helper import get_char_num_id, is_char_id
from ..util.player_data import player_data_template
from ..util.save_lock import async_player_save_lock, atomic_write_json as _fsync_write_json
from .rlv2_gm import load_player_data, resolve_player_token_and_id
from .save_importer import (
    _atomic_write_json,
    _clamp_single_char_obj,
    _default_skin_for_char,
    _load_favor_curve,
    _safe_segment,
    create_import_backup,
    replace_player_save_files_atomic,
    rollback_player_save_files,
)
from .snapshots import resolve_player_storage_dir
from .special_ops import get_special_ops_catalog
from .trainer_state import trainer_state_store

PROFILE_SLOTS_ROOT = Path("save/profile_slots")
CUSTOM_ILLUSTS_DIR = Path(__file__).resolve().parents[4] / "assets" / "custom_illusts"

ILLUST_CONFIG_FILENAME = "illust_fallback.json"
PROTECTED_ILLUST_FILES: frozenset[str] = frozenset({"_placeholder.png"})
_PROTECTED_ILLUST_FOLDED: frozenset[str] = frozenset(
    name.casefold() for name in PROTECTED_ILLUST_FILES
)


def _is_protected_illust(filename: str) -> bool:
    return str(filename or "").casefold() in _PROTECTED_ILLUST_FOLDED
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
MAX_ILLUST_BYTES = 12 * 1024 * 1024  # 12 MB
MAX_ILLUST_DIM = 8192
_SAFE_ILLUST_FILENAME_RE = re.compile(r"^[A-Za-z0-9_.-]+\.png$")
_SAFE_TRANSFORM_KEY_RE = re.compile(r"^[A-Za-z0-9_.-]{1,120}$")
_CHAR_ID_TOKEN_RE = re.compile(r"^(?:illust_)?(char_\d+_[A-Za-z0-9]+)(?:([._#-].*))?$")
_DATA_URL_PNG_PREFIX = "data:image/png;base64,"

DEFAULT_ILLUST_TRANSFORM: dict[str, Any] = {
    "offset_x": 0.0,
    "offset_y": 0.0,
    "scale": 1.0,
    "flip_x": False,
}

STARTER_RLV2_CHAR_IDS: tuple[str, ...] = (
    "char_002_amiya",
    "char_123_fang",
    "char_124_kroos",
    "char_120_hibisc",
    "char_122_beagle",
    "char_208_melan",
    "char_121_lava",
    "char_212_ansel",
    "char_210_stward",
    "char_151_myrtle",
)

DEFAULT_ILLUST_CONFIG: dict[str, Any] = {
    "enabled": True,
    "default_fallback_e1": "arts/characters/char_002_amiya/illust_char_002_amiya_1",
    "default_fallback_e2": "arts/characters/char_002_amiya/illust_char_002_amiya_2",
    "custom_illust_dir": "assets/custom_illusts",
    "missing_use_placeholder_png": False,
    "placeholder_png": "_placeholder.png",
    "overrides": {},
    "transforms": {},
}


# ---------------------------------------------------------------------------
# Shared Helpers
# ---------------------------------------------------------------------------


def _atomic_write_bytes(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(f".{uuid4().hex[:8]}.tmp")
    with open(tmp_path, "wb") as f:
        f.write(data)
    os.replace(tmp_path, path)


def _player_slots_dir(player_id: str) -> Path:
    return resolve_player_storage_dir(PROFILE_SLOTS_ROOT, player_id)


def _resolve_slot_path(player_id: str, slot_id: str) -> Path:
    if (
        not isinstance(slot_id, str)
        or not slot_id
        or slot_id in (".", "..")
        or "/" in slot_id
        or "\\" in slot_id
        or ".." in slot_id
        or "\x00" in slot_id
    ):
        raise ValueError("Invalid slot id")
    safe_id = _safe_segment(slot_id, fallback="")
    if not safe_id or safe_id != slot_id:
        raise ValueError("Invalid slot id")
    slots_dir = _player_slots_dir(player_id).resolve()
    candidate = (slots_dir / f"{safe_id}.json").resolve()
    if candidate.parent != slots_dir:
        raise ValueError("Invalid slot id")
    return candidate


def _compute_slot_char_count(
    delta: dict[str, Any],
    pending_delta: dict[str, Any] | None = None,
) -> int:
    chars: set[str] = {k for k, _ in player_data_template["troop"]["chars"]}

    def _apply_layer(layer: dict[str, Any] | None) -> None:
        if not isinstance(layer, dict):
            return
        deleted = layer.get("deleted")
        if isinstance(deleted, dict):
            if "troop" in deleted:
                t_del = deleted["troop"]
                if not isinstance(t_del, dict):
                    chars.clear()
                elif "chars" in t_del:
                    c_del = t_del["chars"]
                    if not isinstance(c_del, dict):
                        chars.clear()
                    else:
                        for inst_id, val in c_del.items():
                            if not isinstance(val, dict):
                                chars.discard(str(inst_id))
        modified = layer.get("modified")
        if isinstance(modified, dict):
            t_mod = modified.get("troop")
            if isinstance(t_mod, dict):
                c_mod = t_mod.get("chars")
                if isinstance(c_mod, dict):
                    for inst_id, val in c_mod.items():
                        if isinstance(val, dict):
                            chars.add(str(inst_id))

    _apply_layer(delta)
    _apply_layer(pending_delta)
    return len(chars)


def _slot_meta_from_payload(
    data: dict[str, Any],
    fallback_id: str,
) -> dict[str, Any]:
    created_at = int(data.get("created_at") or 0)
    updated_at = int(data.get("updated_at") or created_at)
    char_count = data.get("char_count")
    if char_count is None:
        delta = data.get("delta") if isinstance(data.get("delta"), dict) else {}
        p_delta = (
            data.get("pending_delta")
            if isinstance(data.get("pending_delta"), dict)
            else None
        )
        char_count = _compute_slot_char_count(delta, p_delta)
    return {
        "slot_id": str(data.get("slot_id") or fallback_id),
        "name": str(data.get("name") or fallback_id),
        "kind": str(data.get("kind") or "snapshot"),
        "note": str(data.get("note") or ""),
        "char_count": int(char_count),
        "created_at": created_at,
        "updated_at": updated_at,
    }


def _normalize_delta_obj(obj: Any, label: str = "delta") -> dict[str, dict[str, Any]]:
    if not isinstance(obj, dict):
        raise ValueError(f"Invalid slot {label}: expected JSON object")
    if "modified" not in obj or "deleted" not in obj:
        raise ValueError(f"Invalid slot {label}: missing 'modified' or 'deleted'")
    mod = obj["modified"]
    dele = obj["deleted"]
    if not isinstance(mod, dict) or not isinstance(dele, dict):
        raise ValueError(f"Invalid slot {label}: 'modified' and 'deleted' must be objects")
    return {
        "modified": deepcopy(mod),
        "deleted": deepcopy(dele),
    }


def _normalize_extra_obj(obj: Any) -> dict[str, Any]:
    if obj is not None and not isinstance(obj, dict):
        raise ValueError("Invalid slot extra: expected JSON object")
    base = ExtraSave.get_default_save_obj()
    if isinstance(obj, dict):
        base.update(deepcopy(obj))
    return base


# ---------------------------------------------------------------------------
# Multi-Save Profile Slots
# ---------------------------------------------------------------------------


def list_profile_slots(player_id: str) -> list[dict[str, Any]]:
    slots_dir = _player_slots_dir(player_id)
    if not slots_dir.is_dir():
        return []

    rows: list[tuple[int, int, str, dict[str, Any]]] = []
    for p in slots_dir.glob("*.json"):
        try:
            with open(p, "r", encoding="utf-8") as f:
                data = json.load(f)
            if not isinstance(data, dict):
                continue
            meta = _slot_meta_from_payload(data, p.stem)
            u_ms = int(data.get("updated_at_ms") or (meta["updated_at"] * 1000))
            c_ms = int(data.get("created_at_ms") or (meta["created_at"] * 1000))
            rows.append((u_ms, c_ms, meta["slot_id"], meta))
        except Exception:
            continue

    rows.sort(key=lambda item: (item[0], item[1], item[2]), reverse=True)
    return [row[3] for row in rows]


def create_profile_slot(
    player_id: str,
    player_data: Any,
    name: str,
    note: str = "",
) -> dict[str, Any]:
    clean_name = (name or "").strip()
    if not clean_name:
        raise ValueError("Slot name must not be empty")

    now_ms = int(time.time() * 1000)
    now_sec = now_ms // 1000
    slot_id = f"slot_{now_ms}_{uuid4().hex[:6]}"
    char_count = len(player_data["troop"]["chars"])

    delta = {
        "modified": deepcopy(player_data.sav_delta_json.modified_dict),
        "deleted": deepcopy(player_data.sav_delta_json.deleted_dict),
    }
    pending_delta = {
        "modified": deepcopy(player_data.sav_pending_delta_json.modified_dict),
        "deleted": deepcopy(player_data.sav_pending_delta_json.deleted_dict),
    }
    extra = deepcopy(player_data.extra_save.save_obj)

    payload: dict[str, Any] = {
        "slot_id": slot_id,
        "player_id": player_id,
        "name": clean_name[:120],
        "kind": "snapshot",
        "note": (note or "").strip()[:500],
        "char_count": int(char_count),
        "created_at": now_sec,
        "updated_at": now_sec,
        "created_at_ms": now_ms,
        "updated_at_ms": now_ms,
        "delta": delta,
        "pending_delta": pending_delta,
        "extra": extra,
    }
    _atomic_write_json(_player_slots_dir(player_id) / f"{slot_id}.json", payload)
    return _slot_meta_from_payload(payload, slot_id)


def _build_starter_rlv2_delta() -> tuple[dict[str, dict[str, Any]], int]:
    ct = const_json_loader[CHARACTER_TABLE].copy()
    skin_table = const_json_loader[SKIN_TABLE].copy()
    uniequip_table = const_json_loader[UNIEQUIP_TABLE].copy()
    char_patch_table = const_json_loader[CHAR_PATCH_TABLE].copy()
    favor_curve = _load_favor_curve()
    tmpl_chars = player_data_template["troop"]["chars"]
    all_tmpl_inst_ids = {k for k, _ in tmpl_chars}

    keep_chars: dict[str, dict[str, Any]] = {}
    keep_char_ids: set[str] = set()
    warnings: list[str] = []

    for cid in STARTER_RLV2_CHAR_IDS:
        if cid not in ct or not is_char_id(cid):
            continue
        cdef = ct[cid]
        phases = cdef.get("phases") or []
        if not phases:
            continue
        inst_id = get_char_num_id(cid)
        inst_key = str(inst_id)
        if inst_key not in all_tmpl_inst_ids:
            continue

        tmpl_char = tmpl_chars[inst_key].copy()
        target_ev = 1 if len(phases) > 1 else 0
        raw_starter: dict[str, Any] = {
            "evolvePhase": target_ev,
            "level": 1,
            "exp": 0,
            "potentialRank": 0,
            "mainSkillLvl": 1,
            "favorPoint": 0,
            "defaultSkillIndex": 0,
            "voiceLan": tmpl_char.get("voiceLan") or "CN_MANDARIN",
            "gainTime": 1700000000,
            "starMark": 0,
        }
        starter_obj = _clamp_single_char_obj(
            cid,
            inst_id,
            raw_starter,
            ct,
            skin_table,
            uniequip_table,
            char_patch_table,
            favor_curve,
            warnings,
            "syncdata",
        )
        keep_chars[inst_key] = starter_obj
        keep_char_ids.add(cid)

    deleted_chars: dict[str, None] = {
        inst_id: None for inst_id in all_tmpl_inst_ids if inst_id not in keep_chars
    }
    deleted_char_groups: dict[str, None] = {
        cid: None
        for cid, _ in player_data_template["troop"]["charGroup"]
        if cid not in keep_char_ids
    }
    deleted_dex_chars: dict[str, None] = {
        cid: None
        for cid, _ in player_data_template["dexNav"]["character"]
        if cid not in keep_char_ids
    }

    # Rebuild default squads so no squad slot references a deleted operator
    starter_order = [
        str(get_char_num_id(cid))
        for cid in STARTER_RLV2_CHAR_IDS
        if str(get_char_num_id(cid)) in keep_chars
    ]
    squad_slots: list[dict[str, Any] | None] = []
    for inst_key in starter_order[:6]:
        ch = keep_chars[inst_key]
        if isinstance(ch.get("tmpl"), dict) and ch.get("currentTmpl") in ch["tmpl"]:
            t_obj = ch["tmpl"][ch["currentTmpl"]]
            skill_idx = max(0, int(t_obj.get("defaultSkillIndex") or 0))
            cur_eq = t_obj.get("currentEquip")
        else:
            skill_idx = max(0, int(ch.get("defaultSkillIndex") or 0))
            cur_eq = ch.get("currentEquip")
        squad_slots.append(
            {
                "charInstId": int(inst_key),
                "skillIndex": skill_idx,
                "currentEquip": cur_eq,
            }
        )
    while len(squad_slots) < 12:
        squad_slots.append(None)

    squads_mod: dict[str, Any] = {}
    for sq_id, _ in player_data_template["troop"]["squads"]:
        squads_mod[sq_id] = {
            "slots": deepcopy(squad_slots) if sq_id == "0" else [None] * 12
        }

    modified: dict[str, Any] = {
        "troop": {
            "chars": keep_chars,
            "squads": squads_mod,
        }
    }
    if "char_002_amiya" in keep_char_ids:
        modified["status"] = {
            "secretary": "char_002_amiya",
            "secretarySkinId": _default_skin_for_char("char_002_amiya", 1, skin_table),
        }

    deleted: dict[str, Any] = {
        "troop": {
            "chars": deleted_chars,
            "charGroup": deleted_char_groups,
        },
        "dexNav": {
            "character": deleted_dex_chars,
        },
    }
    return {"modified": modified, "deleted": deleted}, len(keep_chars)


def create_preset_slot(
    player_id: str,
    preset: str,
    name: str = "",
) -> dict[str, Any]:
    preset_key = (preset or "").strip().lower()
    now_ms = int(time.time() * 1000)
    now_sec = now_ms // 1000

    if preset_key == "all_max":
        kind = "preset_all_max"
        slot_name = (name or "").strip() or "全图鉴满练爽玩档"
        note = "纯净零覆盖模板，激活后恢复全图鉴满练度干员与全部资源。"
        delta: dict[str, dict[str, Any]] = {"modified": {}, "deleted": {}}
        char_count = len(player_data_template["troop"]["chars"])
    elif preset_key == "starter_rlv2":
        kind = "preset_starter_rlv2"
        slot_name = (name or "").strip() or "肉鸽零练度开荒体验档"
        note = "仅保留阿米娅与经典 3★/4★ 开荒干员（精一 1 级零专精），适合肉鸽开荒体验。"
        delta, char_count = _build_starter_rlv2_delta()
    else:
        raise ValueError(
            f"Unsupported preset '{preset}' (expected 'all_max' or 'starter_rlv2')"
        )

    slot_id = f"{kind}_{now_ms}_{uuid4().hex[:6]}"
    payload: dict[str, Any] = {
        "slot_id": slot_id,
        "player_id": player_id,
        "name": slot_name[:120],
        "kind": kind,
        "note": note,
        "char_count": int(char_count),
        "created_at": now_sec,
        "updated_at": now_sec,
        "created_at_ms": now_ms,
        "updated_at_ms": now_ms,
        "delta": delta,
        "pending_delta": {"modified": {}, "deleted": {}},
        "extra": {},
    }
    _atomic_write_json(_player_slots_dir(player_id) / f"{slot_id}.json", payload)
    return _slot_meta_from_payload(payload, slot_id)


async def activate_profile_slot(
    player_id: str | None,
    slot_id: str,
    create_backup: bool = True,
) -> dict[str, Any]:
    _, actual_pid = resolve_player_token_and_id(player_id)
    async with async_player_save_lock(actual_pid):
        slot_path = _resolve_slot_path(actual_pid, slot_id)
        if not slot_path.is_file():
            raise FileNotFoundError(f"Profile slot '{slot_id}' not found")

        try:
            with open(slot_path, "r", encoding="utf-8") as f:
                slot_data = json.load(f)
        except (json.JSONDecodeError, OSError) as exc:
            raise ValueError(f"Profile slot JSON is corrupted: {exc}") from exc

        if not isinstance(slot_data, dict):
            raise ValueError("Profile slot payload is corrupted")
        owner = slot_data.get("player_id")
        if owner is not None and str(owner).strip() != "" and str(owner) != str(actual_pid):
            raise ValueError(
                f"Profile slot '{slot_id}' belongs to player '{owner}', not '{actual_pid}'"
            )
        if "delta" not in slot_data:
            raise ValueError("Profile slot payload is missing required 'delta' object")

        delta = _normalize_delta_obj(slot_data["delta"], label="delta")
        if "pending_delta" in slot_data:
            pending_delta = _normalize_delta_obj(
                slot_data["pending_delta"], label="pending_delta"
            )
        else:
            pending_delta = {"modified": {}, "deleted": {}}
        extra = _normalize_extra_obj(slot_data.get("extra"))

        pid, pd = await load_player_data(actual_pid)

        backup_id: str | None = None
        if create_backup:
            bak_meta = create_import_backup(pid, pd, reason=f"before_slot_{slot_id}")
            backup_id = str(bak_meta["id"])

        delta_path = getattr(pd.sav_delta_json, "path", None)
        pending_path = getattr(pd.sav_pending_delta_json, "path", None)
        extra_path = getattr(pd.extra_save, "filepath", None)

        if delta_path and pending_path and extra_path:
            # Stage, validate, and commit all 3 save files atomically with full rollback on error
            prev_gen = replace_player_save_files_atomic(
                Path(delta_path),
                Path(pending_path),
                Path(extra_path),
                delta,
                pending_delta,
                extra,
            )
            try:
                await load_player_data(actual_pid)
            except BaseException:
                rollback_player_save_files(prev_gen)
                raise
        else:
            pd.sav_delta_json.modified_dict = deepcopy(delta["modified"])
            pd.sav_delta_json.deleted_dict = deepcopy(delta["deleted"])
            pd.sav_pending_delta_json.modified_dict = deepcopy(pending_delta["modified"])
            pd.sav_pending_delta_json.deleted_dict = deepcopy(pending_delta["deleted"])
            pd.extra_save.save_obj = deepcopy(extra)
            await pd.save()
            await load_player_data(actual_pid)

        return {
            "ok": True,
            "player_id": pid,
            "activated_slot_id": slot_id,
            "backup_id": backup_id,
        }


def delete_profile_slot(player_id: str, slot_id: str) -> bool:
    slot_path = _resolve_slot_path(player_id, slot_id)
    if not slot_path.is_file():
        return False
    slot_path.unlink(missing_ok=True)
    return True


# ---------------------------------------------------------------------------
# Visual Custom Illustration Workshop
# ---------------------------------------------------------------------------


def validate_illust_filename(filename: str) -> str:
    if (
        not isinstance(filename, str)
        or not filename
        or ".." in filename
        or "/" in filename
        or "\\" in filename
        or "\x00" in filename
    ):
        raise ValueError("Invalid illustration filename")
    if not _SAFE_ILLUST_FILENAME_RE.fullmatch(filename):
        raise ValueError("Illustration filename must match ^[A-Za-z0-9_.-]+\\.png$")
    base_dir = CUSTOM_ILLUSTS_DIR.resolve()
    candidate = (base_dir / filename).resolve()
    if candidate.parent != base_dir:
        raise ValueError("Invalid illustration filename")
    return filename


def _validate_override_target_id(target_id: str) -> str:
    if not isinstance(target_id, str):
        raise ValueError("Invalid override target_id")
    cleaned = target_id.strip()
    if (
        not cleaned
        or ".." in cleaned
        or "/" in cleaned
        or "\\" in cleaned
        or "\x00" in cleaned
    ):
        raise ValueError("Invalid override target_id")
    return cleaned


def validate_png_bytes(data: bytes) -> tuple[int, int]:
    if len(data) > MAX_ILLUST_BYTES:
        raise ValueError(f"PNG file exceeds {MAX_ILLUST_BYTES // (1024 * 1024)} MB limit")
    if len(data) < 24:
        raise ValueError("Invalid PNG file: too short")
    if data[:8] != PNG_MAGIC:
        raise ValueError("Invalid PNG file: bad magic header")
    if data[12:16] != b"IHDR":
        raise ValueError("Invalid PNG file: missing IHDR chunk")
    width, height = struct.unpack(">II", data[16:24])
    if not (1 <= width <= MAX_ILLUST_DIM and 1 <= height <= MAX_ILLUST_DIM):
        raise ValueError(
            f"Invalid PNG dimensions {width}x{height} (must be 1..{MAX_ILLUST_DIM})"
        )
    return int(width), int(height)


def _read_png_dimensions(path: Path) -> tuple[int, int]:
    try:
        with open(path, "rb") as f:
            head = f.read(24)
        return validate_png_bytes(head)
    except Exception:
        return 0, 0


def _illust_config_path() -> Path:
    return CUSTOM_ILLUSTS_DIR / ILLUST_CONFIG_FILENAME


def _validate_transform_key(key: str) -> str:
    if not isinstance(key, str):
        raise ValueError("Invalid transform key")
    cleaned = key.strip()
    if (
        not cleaned
        or cleaned in (".", "..")
        or ".." in cleaned
        or "/" in cleaned
        or "\\" in cleaned
        or "\x00" in cleaned
        or not _SAFE_TRANSFORM_KEY_RE.fullmatch(cleaned)
    ):
        raise ValueError(f"Invalid transform key: {key!r}")
    return cleaned


def _clamp_transform_float(raw: Any, lo: float, hi: float, default: float, label: str) -> float:
    if raw is None:
        return default
    if isinstance(raw, bool):
        raise ValueError(f"Invalid numeric value for {label}: {raw!r}")
    try:
        val = float(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid numeric value for {label}: {raw!r}") from exc
    if not math.isfinite(val):
        raise ValueError(f"Non-finite value for {label}: {raw!r}")
    return round(max(lo, min(hi, val)), 4)


def _normalize_transform(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise ValueError("Transform entry must be a JSON object")
    return {
        "offset_x": _clamp_transform_float(raw.get("offset_x"), -500.0, 500.0, 0.0, "offset_x"),
        "offset_y": _clamp_transform_float(raw.get("offset_y"), -500.0, 500.0, 0.0, "offset_y"),
        "scale": _clamp_transform_float(raw.get("scale"), 0.25, 3.0, 1.0, "scale"),
        "flip_x": bool(raw.get("flip_x", False)),
    }


def _load_illust_config() -> dict[str, Any]:
    cfg = deepcopy(DEFAULT_ILLUST_CONFIG)
    cfg_path = _illust_config_path()
    if cfg_path.is_file():
        try:
            with open(cfg_path, "r", encoding="utf-8") as f:
                raw = json.load(f)
            if isinstance(raw, dict):
                for key, val in raw.items():
                    if key in ("overrides", "transforms"):
                        continue
                    cfg[key] = val
                raw_ov = raw.get("overrides")
                if isinstance(raw_ov, dict):
                    cfg["overrides"] = {
                        str(k): str(v) for k, v in raw_ov.items() if k and v
                    }
                raw_tf = raw.get("transforms")
                if isinstance(raw_tf, dict):
                    parsed_tf: dict[str, dict[str, Any]] = {}
                    for k, v in raw_tf.items():
                        try:
                            sk = _validate_transform_key(str(k))
                            parsed_tf[sk] = _normalize_transform(v)
                        except ValueError:
                            continue
                    cfg["transforms"] = parsed_tf
        except Exception:
            pass
    return cfg


def _build_suggested_targets() -> list[dict[str, str]]:
    targets: list[dict[str, str]] = []
    seen: set[str] = set()

    def _add(target_id: str, label: str) -> None:
        if target_id not in seen:
            seen.add(target_id)
            targets.append({"target_id": target_id, "label": label})

    # Always prioritize char_618_acrbot E2/E1 first
    _add("illust_char_618_acrbot_2", "“暴躁铁皮” (char_618_acrbot, 6★) 精二立绘")
    _add("illust_char_618_acrbot_1", "“暴躁铁皮” (char_618_acrbot, 6★) 精一立绘")

    catalog = get_special_ops_catalog()
    items = catalog.get("items") or []

    # Missing E2 art entries next
    for item in items:
        if not item.get("has_missing_e2_art"):
            continue
        cid = str(item.get("char_id") or "")
        name = str(item.get("name") or cid)
        stars = int(item.get("stars") or 0)
        _add(f"illust_{cid}_2", f"{name} ({cid}, {stars}★) 精二立绘 [缺E2]")

    # Remaining special operator E2/E1 targets
    for item in items:
        cid = str(item.get("char_id") or "")
        if not cid:
            continue
        name = str(item.get("name") or cid)
        stars = int(item.get("stars") or 0)
        if int(item.get("max_evolve") or 0) >= 2:
            _add(f"illust_{cid}_2", f"{name} ({cid}, {stars}★) 精二立绘")
        _add(f"illust_{cid}_1", f"{name} ({cid}, {stars}★) 精一立绘")

    return targets


def get_illust_workshop_state() -> dict[str, Any]:
    cfg = _load_illust_config()
    files: list[dict[str, Any]] = []

    if CUSTOM_ILLUSTS_DIR.is_dir():
        png_paths = sorted(
            CUSTOM_ILLUSTS_DIR.glob("*.png"), key=lambda p: p.name.lower()
        )
        for p in png_paths:
            if not p.is_file():
                continue
            try:
                fn = validate_illust_filename(p.name)
            except ValueError:
                continue
            width, height = _read_png_dimensions(p)
            files.append(
                {
                    "filename": fn,
                    "size_bytes": int(p.stat().st_size),
                    "width": width,
                    "height": height,
                    "protected": _is_protected_illust(fn),
                    "url": f"/api/admin/illusts/file/{fn}",
                }
            )

    return {
        "ok": True,
        "dir": str(CUSTOM_ILLUSTS_DIR),
        "config": cfg,
        "files": files,
        "suggested_targets": _build_suggested_targets(),
    }


def resolve_illust_file_path(filename: str) -> Path:
    safe_fn = validate_illust_filename(filename)
    path = CUSTOM_ILLUSTS_DIR / safe_fn
    if not path.is_file():
        raise FileNotFoundError(f"Illustration '{safe_fn}' not found")
    return path


def upload_illust_png(filename: str, data_base64: str) -> dict[str, Any]:
    safe_fn = validate_illust_filename(filename)
    if _is_protected_illust(safe_fn):
        raise ValueError(f"File '{safe_fn}' is protected and cannot be overwritten")
    if not isinstance(data_base64, str) or not data_base64.strip():
        raise ValueError("data_base64 must not be empty")

    b64_payload = data_base64.strip()
    if b64_payload.lower().startswith(_DATA_URL_PNG_PREFIX):
        b64_payload = b64_payload[len(_DATA_URL_PNG_PREFIX) :]
    b64_compact = re.sub(r"\s+", "", b64_payload)

    # Guard against oversized base64 allocations before decoding
    if len(b64_compact) > ((MAX_ILLUST_BYTES + 2) // 3) * 4 + 4:
        raise ValueError(f"PNG file exceeds {MAX_ILLUST_BYTES // (1024 * 1024)} MB limit")

    try:
        raw = base64.b64decode(b64_compact, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError(f"Invalid base64 payload: {exc}") from exc

    width, height = validate_png_bytes(raw)
    target_path = CUSTOM_ILLUSTS_DIR / safe_fn
    _atomic_write_bytes(target_path, raw)

    return {
        "ok": True,
        "file": {
            "filename": safe_fn,
            "size_bytes": len(raw),
            "width": width,
            "height": height,
            "protected": _is_protected_illust(safe_fn),
            "url": f"/api/admin/illusts/file/{safe_fn}",
        },
    }


def update_illust_config(patch: dict[str, Any]) -> dict[str, Any]:
    cfg = _load_illust_config()
    overrides = dict(cfg.get("overrides") or {})

    if patch.get("enabled") is not None:
        cfg["enabled"] = bool(patch["enabled"])
    if patch.get("default_fallback_e1") is not None:
        cfg["default_fallback_e1"] = str(patch["default_fallback_e1"]).strip()
    if patch.get("default_fallback_e2") is not None:
        cfg["default_fallback_e2"] = str(patch["default_fallback_e2"]).strip()
    if patch.get("missing_use_placeholder_png") is not None:
        cfg["missing_use_placeholder_png"] = bool(patch["missing_use_placeholder_png"])
    if patch.get("placeholder_png") is not None:
        ph = str(patch["placeholder_png"]).strip()
        if ph:
            ph = validate_illust_filename(ph)
        cfg["placeholder_png"] = ph

    if isinstance(patch.get("overrides"), dict):
        validated_ov: dict[str, str] = {}
        for k, v in patch["overrides"].items():
            tk = _validate_override_target_id(str(k))
            vf = validate_illust_filename(str(v))
            validated_ov[tk] = vf
        overrides = validated_ov

    set_ov = patch.get("set_override")
    if isinstance(set_ov, dict):
        tk = _validate_override_target_id(str(set_ov.get("target_id") or ""))
        vf = validate_illust_filename(str(set_ov.get("filename") or ""))
        overrides[tk] = vf

    rm_ov = patch.get("remove_override")
    if isinstance(rm_ov, str) and rm_ov.strip():
        overrides.pop(rm_ov.strip(), None)

    cfg["overrides"] = overrides
    _atomic_write_json(_illust_config_path(), cfg)

    trigger_reload = bool(patch.get("trigger_reload", True))
    if trigger_reload:
        trainer_state_store.update_state({"command": "reload_illusts"})

    return {**get_illust_workshop_state(), "reload_queued": trigger_reload}


def delete_illust_file(filename: str, trigger_reload: bool = True) -> dict[str, Any]:
    safe_fn = validate_illust_filename(filename)
    if _is_protected_illust(safe_fn):
        raise ValueError(f"File '{safe_fn}' is protected and cannot be deleted")

    target_path = CUSTOM_ILLUSTS_DIR / safe_fn
    if not target_path.is_file():
        raise FileNotFoundError(f"Illustration '{safe_fn}' not found")

    target_path.unlink()

    cfg_path = _illust_config_path()
    if cfg_path.is_file():
        cfg = _load_illust_config()
        overrides = dict(cfg.get("overrides") or {})
        cleaned = {k: v for k, v in overrides.items() if v != safe_fn}
        if len(cleaned) != len(overrides):
            cfg["overrides"] = cleaned
            _atomic_write_json(cfg_path, cfg)

    if trigger_reload:
        trainer_state_store.update_state({"command": "reload_illusts"})

    return {"ok": True, "deleted": safe_fn}


def get_illust_transforms() -> dict[str, Any]:
    """Return all saved portrait transform entries from illust_fallback.json."""
    cfg = _load_illust_config()
    return {
        "ok": True,
        "transforms": deepcopy(cfg.get("transforms") or {}),
    }


def update_illust_transform(
    key: str,
    *,
    offset_x: float = 0.0,
    offset_y: float = 0.0,
    scale: float = 1.0,
    flip_x: bool = False,
    reset: bool = False,
) -> dict[str, Any]:
    """Upsert or reset a single portrait transform entry in illust_fallback.json."""
    safe_key = _validate_transform_key(key)
    cfg = _load_illust_config()
    transforms = dict(cfg.get("transforms") or {})

    if reset:
        transforms.pop(safe_key, None)
        effective = deepcopy(DEFAULT_ILLUST_TRANSFORM)
    else:
        effective = _normalize_transform(
            {
                "offset_x": offset_x,
                "offset_y": offset_y,
                "scale": scale,
                "flip_x": flip_x,
            }
        )
        transforms[safe_key] = effective

    cfg["transforms"] = transforms
    _atomic_write_json(_illust_config_path(), cfg)
    return {
        "ok": True,
        "key": safe_key,
        "transform": effective,
        "transforms": deepcopy(transforms),
    }


def _match_char_id_token(token: str) -> tuple[str | None, int]:
    """Extract (char_id, priority) from a filename or override key.

    Priority ranks E2/direct matches ahead of E1/other suffixes so the richest
    portrait wins when multiple files exist for the same operator.
    """
    raw = str(token or "").strip()
    if raw.lower().endswith(".png"):
        raw = raw[:-4]
    m = _CHAR_ID_TOKEN_RE.match(raw)
    if not m:
        return None, -1
    char_id = m.group(1)
    suffix = (m.group(2) or "").lower()
    if not suffix:
        return char_id, 3
    if suffix in ("_2", "#2", "_e2"):
        return char_id, 4
    if suffix in ("_1", "#1", "_e1"):
        return char_id, 2
    return char_id, 1


def _resolve_portrait_transform(
    transforms: dict[str, dict[str, Any]],
    *,
    char_id: str,
    filename: str,
    override_key: str = "",
) -> dict[str, Any]:
    candidates = [
        char_id,
        override_key,
        filename,
        f"illust_{char_id}_2",
        f"illust_{char_id}_1",
    ]
    for cand in candidates:
        if cand and cand in transforms:
            return deepcopy(transforms[cand])
    return deepcopy(DEFAULT_ILLUST_TRANSFORM)


def get_portrait_index() -> dict[str, Any]:
    """Scan local custom_illusts PNGs + overrides + transforms into a char_id portrait index."""
    cfg = _load_illust_config()
    overrides: dict[str, str] = dict(cfg.get("overrides") or {})
    transforms: dict[str, dict[str, Any]] = deepcopy(cfg.get("transforms") or {})

    files: list[dict[str, Any]] = []
    if CUSTOM_ILLUSTS_DIR.is_dir():
        png_paths = sorted(
            CUSTOM_ILLUSTS_DIR.glob("*.png"), key=lambda p: p.name.lower()
        )
        for p in png_paths:
            if not p.is_file():
                continue
            try:
                fn = validate_illust_filename(p.name)
            except ValueError:
                continue
            width, height = _read_png_dimensions(p)
            files.append(
                {
                    "filename": fn,
                    "size_bytes": int(p.stat().st_size),
                    "width": width,
                    "height": height,
                    "protected": _is_protected_illust(fn),
                    "url": f"/api/admin/illusts/file/{fn}",
                }
            )

    char_map: dict[str, dict[str, Any]] = {}
    priorities: dict[str, int] = {}

    # 1. Filename matches across local PNGs (skipping protected placeholders)
    for item in files:
        fn = item["filename"]
        if fn in PROTECTED_ILLUST_FILES:
            continue
        cid, prio = _match_char_id_token(fn)
        if not cid:
            continue
        if prio >= priorities.get(cid, -1):
            priorities[cid] = prio
            char_map[cid] = {
                "url": f"/api/admin/illusts/file/{fn}",
                "filename": fn,
                "source": "filename_match",
                "transform": _resolve_portrait_transform(
                    transforms, char_id=cid, filename=fn
                ),
            }

    # 2. Explicit overrides (always take precedence over filename_match)
    override_priorities: dict[str, int] = {}
    for target_key, raw_fn in overrides.items():
        try:
            fn = validate_illust_filename(str(raw_fn))
        except ValueError:
            continue
        cid, prio = _match_char_id_token(str(target_key))
        if not cid:
            continue
        # Direct exact char_id override beats suffixed illust_char_X_2 / _1
        if str(target_key).strip() == cid:
            prio = 10
        if prio >= override_priorities.get(cid, -1):
            override_priorities[cid] = prio
            char_map[cid] = {
                "url": f"/api/admin/illusts/file/{fn}",
                "filename": fn,
                "source": "override",
                "transform": _resolve_portrait_transform(
                    transforms,
                    char_id=cid,
                    filename=fn,
                    override_key=str(target_key).strip(),
                ),
            }

    return {
        "ok": True,
        "files": files,
        "transforms": transforms,
        "char_map": char_map,
    }
