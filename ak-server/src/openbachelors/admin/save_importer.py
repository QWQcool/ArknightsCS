"""Multi-format Arknights save importer with dry-run preview, clamping, and backup/rollback.

Supported formats:
  - openbachelors_player_export_v1 : full ArknightsCS / OpenBachelorS export JSON
  - raw_delta                      : {"modified": {...}, "deleted": {...}}
  - official_syncdata              : Bilibili/Official /account/syncData response or bare user dict
  - skland_player_info             : Skland (森空岛) /api/v1/game/player/info JSON (supports Bilibili & Official)
  - maa_box_export                 : MAA operator recognition / box JSON (by charId or Chinese name)
"""

from __future__ import annotations

from copy import deepcopy
import json
import os
from pathlib import Path
import re
import time
from typing import Any
from uuid import uuid4

from ..const.filepath import (
    CHAR_PATCH_TABLE,
    CHARACTER_TABLE,
    RES_EXCEL_DIRPATH,
    SKIN_TABLE,
    UNIEQUIP_TABLE,
)
from ..util.const_json_loader import const_json_loader
from ..util.helper import get_char_num_id, is_char_id
from .snapshots import replace_overlay_dict, resolve_player_storage_dir

IMPORT_BACKUPS_ROOT = Path("save/import_backups")
MAX_IMPORT_BACKUPS_PER_PLAYER = 20

DEFAULT_SECTIONS: tuple[str, ...] = (
    "chars",
    "profile",
    "squads",
    "skins",
    "stages",
    "inventory",
    "rlv2",
)

# Default favorPoint curve milestones (exact values loaded from favor_table.json if present)
_FALLBACK_FAVOR_POINTS: list[tuple[int, int]] = [
    (0, 0),
    (50, 1270),
    (100, 5570),
    (150, 13070),
    (200, 25570),
]


def _safe_segment(value: str, fallback: str = "default") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", (value or "").strip())
    cleaned = cleaned.strip(".")
    if not cleaned or cleaned in (".", ".."):
        return fallback
    return cleaned[:80]


def _atomic_write_json(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(f".{uuid4().hex[:8]}.tmp")
    with open(tmp_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp_path, path)


def _table_copy(path: str) -> dict[str, Any]:
    raw = const_json_loader[path].copy()
    return raw if isinstance(raw, dict) else {}


def _load_favor_curve() -> dict[int, int]:
    fp = Path(RES_EXCEL_DIRPATH) / "favor_table.json"
    if fp.is_file():
        try:
            with open(fp, "r", encoding="utf-8") as f:
                data = json.load(f)
            curve: dict[int, int] = {}
            for row in data.get("favorFrames") or []:
                lv = int(row.get("level") or 0)
                pt = int((row.get("data") or {}).get("favorPoint") or 0)
                curve[lv] = pt
            if curve:
                return curve
        except Exception:
            pass
    return {}


def _favor_percent_to_point(percent: Any, favor_curve: dict[int, int]) -> int:
    try:
        pct = max(0, min(200, int(round(float(percent)))))
    except (TypeError, ValueError):
        return 0
    if pct in favor_curve:
        return favor_curve[pct]
    if favor_curve:
        # Nearest lower key with linear interpolation
        keys = sorted(favor_curve.keys())
        if pct >= keys[-1]:
            return favor_curve[keys[-1]]
        for i in range(len(keys) - 1):
            lo, hi = keys[i], keys[i + 1]
            if lo <= pct <= hi:
                span = hi - lo or 1
                ratio = (pct - lo) / span
                return int(round(favor_curve[lo] + (favor_curve[hi] - favor_curve[lo]) * ratio))
    for i in range(len(_FALLBACK_FAVOR_POINTS) - 1):
        p0, v0 = _FALLBACK_FAVOR_POINTS[i]
        p1, v1 = _FALLBACK_FAVOR_POINTS[i + 1]
        if p0 <= pct <= p1:
            ratio = (pct - p0) / (p1 - p0)
            return int(round(v0 + (v1 - v0) * ratio))
    return 25570


def _build_name_to_char_id(ct: dict[str, Any]) -> dict[str, str]:
    mapping: dict[str, str] = {}
    for cid, cdef in ct.items():
        if not is_char_id(cid) or not isinstance(cdef, dict):
            continue
        name = str(cdef.get("name") or "").strip()
        if name:
            # Prefer obtainable operator if name collides (e.g. elite 6*/5* Stormeye/Sharp/etc.)
            if name not in mapping or not cdef.get("isNotObtainable"):
                if name in mapping and ct.get(mapping[name], {}).get("isNotObtainable"):
                    mapping[name] = cid
                elif name not in mapping:
                    mapping[name] = cid
    return mapping


def _looks_like_maa_item(item: Any) -> bool:
    if not isinstance(item, dict):
        return False
    maa_keys = {"elite", "own", "mastery", "potential"}
    has_id_or_name = any(k in item for k in ("id", "charId", "name"))
    return has_id_or_name and bool(maa_keys & set(item.keys()))


def _looks_like_skland_char(item: Any) -> bool:
    if not isinstance(item, dict):
        return False
    return "charId" in item and any(
        k in item for k in ("evolvePhase", "favorPercent", "defaultSkillId", "mainSkillLvl", "gainTime")
    )


def detect_import_format(payload: Any) -> str:
    """Auto-detect save payload format."""
    if isinstance(payload, list):
        if not payload or _looks_like_maa_item(payload[0]):
            return "maa_box_export"
        raise ValueError("Unsupported list payload (expected MAA operator list)")

    if not isinstance(payload, dict):
        raise ValueError("Save payload must be a JSON object or array")

    # 1. OpenBachelorS / ArknightsCS export v1
    if payload.get("format") == "openbachelors_player_export_v1" or (
        isinstance(payload.get("delta"), dict)
        and "modified" in payload["delta"]
        and "deleted" in payload["delta"]
    ):
        return "openbachelors_player_export_v1"

    # 2. Raw delta.json
    if (
        isinstance(payload.get("modified"), dict)
        and isinstance(payload.get("deleted"), dict)
        and "user" not in payload
        and "troop" not in payload
    ):
        return "raw_delta"

    # 3. Official / Bilibili /account/syncData wrapper
    if isinstance(payload.get("user"), dict) and (
        "troop" in payload["user"] or "status" in payload["user"]
    ):
        return "official_syncdata"

    # 4. Bare user object from syncData
    if isinstance(payload.get("troop"), dict) and isinstance(
        (payload["troop"]).get("chars"), dict
    ):
        return "official_syncdata"

    # 5. Skland (森空岛) player/info wrapped {"code": 0, "data": {...}}
    if isinstance(payload.get("data"), dict):
        inner = payload["data"]
        if isinstance(inner.get("chars"), list) and isinstance(inner.get("status"), dict):
            return "skland_player_info"
        if isinstance(inner.get("chars"), list) and inner["chars"] and _looks_like_skland_char(inner["chars"][0]):
            return "skland_player_info"

    # 6. Bare Skland player/info data object
    if isinstance(payload.get("chars"), list) and (
        isinstance(payload.get("status"), dict)
        or (payload["chars"] and _looks_like_skland_char(payload["chars"][0]))
    ):
        return "skland_player_info"

    # 7. Wrapped MAA box export {"chars": [...]} or {"operators": [...]}
    for list_key in ("operators", "chars", "box"):
        arr = payload.get(list_key)
        if isinstance(arr, list) and (not arr or _looks_like_maa_item(arr[0])):
            return "maa_box_export"

    raise ValueError(
        "Unsupported save import format (expected openbachelors_player_export_v1, "
        "{modified, deleted}, /account/syncData, Skland player/info, or MAA box JSON)"
    )


def _detect_channel(payload: Any, fmt: str) -> str:
    if fmt in ("openbachelors_player_export_v1", "raw_delta"):
        return "private"
    if not isinstance(payload, dict):
        return "unknown"

    def _check_obj(obj: dict[str, Any]) -> str | None:
        status = obj.get("status") if isinstance(obj.get("status"), dict) else {}
        for key in ("channelMasterId", "channelId"):
            val = status.get(key) if key in status else obj.get(key)
            if val is not None:
                sv = str(val).strip()
                if sv == "2" or "bili" in sv.lower():
                    return "bilibili"
                if sv == "1" or "official" in sv.lower():
                    return "official"
        chan_name = str(obj.get("channelName") or status.get("channelName") or "").lower()
        if "bili" in chan_name or "b服" in chan_name:
            return "bilibili"
        if "官" in chan_name or "hypergryph" in chan_name:
            return "official"
        bind = obj.get("binding") if isinstance(obj.get("binding"), dict) else {}
        if bind:
            if str(bind.get("channelMasterId") or "") == "2":
                return "bilibili"
            if str(bind.get("channelMasterId") or "") == "1":
                return "official"
        return None

    candidates: list[dict[str, Any]] = [payload]
    for k in ("user", "data"):
        if isinstance(payload.get(k), dict):
            candidates.append(payload[k])
    for c in candidates:
        res = _check_obj(c)
        if res:
            return res
    return "unknown"


def _default_skin_for_char(
    char_id: str,
    evolve_phase: int,
    skin_table: dict[str, Any],
    tmpl_id: str | None = None,
) -> str | None:
    if tmpl_id and tmpl_id != char_id:
        patch_map = skin_table.get("buildinPatchMap") or {}
        if char_id in patch_map and tmpl_id in patch_map[char_id]:
            return str(patch_map[char_id][tmpl_id])
    buildin_map = skin_table.get("buildinEvolveMap") or {}
    if char_id in buildin_map:
        ev_map = buildin_map[char_id]
        for ev in (str(evolve_phase), "2", "1", "0"):
            if ev in ev_map:
                return str(ev_map[ev])
    return f"{char_id}#1"


def _normalize_sections(fmt: str, sections: dict[str, bool] | None, payload: Any) -> dict[str, bool]:
    if fmt == "maa_box_export":
        defaults = {s: (s == "chars") for s in DEFAULT_SECTIONS}
    elif fmt == "skland_player_info":
        inner = payload.get("data") if isinstance(payload, dict) and isinstance(payload.get("data"), dict) else payload
        has_skins = isinstance(inner, dict) and bool(inner.get("skins"))
        has_profile = isinstance(inner, dict) and isinstance(inner.get("status"), dict)
        defaults = {
            "chars": True,
            "profile": has_profile,
            "squads": False,
            "skins": has_skins,
            "stages": False,
            "inventory": False,
            "rlv2": False,
        }
    elif fmt == "official_syncdata":
        user = payload.get("user") if isinstance(payload, dict) and isinstance(payload.get("user"), dict) else payload
        defaults = {
            "chars": isinstance(user, dict) and isinstance((user.get("troop") or {}).get("chars"), dict),
            "profile": isinstance(user, dict) and isinstance(user.get("status"), dict),
            "squads": isinstance(user, dict) and isinstance((user.get("troop") or {}).get("squads"), dict),
            "skins": isinstance(user, dict) and isinstance(user.get("skin"), dict),
            "stages": isinstance(user, dict) and isinstance((user.get("dungeon") or {}).get("stages"), dict),
            "inventory": isinstance(user, dict) and isinstance(user.get("inventory"), dict),
            "rlv2": isinstance(user, dict) and isinstance(user.get("rlv2"), dict),
        }
    else:
        defaults = {s: True for s in DEFAULT_SECTIONS}

    if isinstance(sections, dict):
        for k in DEFAULT_SECTIONS:
            if k in sections and sections[k] is not None:
                defaults[k] = bool(sections[k])
    return defaults


def _clamp_skills(
    raw_skills: list[Any] | None,
    skill_defs: list[dict[str, Any]],
    default_spec: int = 0,
    unlock_override: int = 1,
) -> list[dict[str, Any]]:
    normalized: list[dict[str, Any]] = []
    by_id: dict[str, dict[str, Any]] = {}
    if isinstance(raw_skills, list):
        for item in raw_skills:
            if isinstance(item, dict) and item.get("skillId"):
                by_id[str(item["skillId"])] = item

    for idx, sdef in enumerate(skill_defs):
        if not isinstance(sdef, dict):
            continue
        sid = str(sdef.get("skillId") or "")
        max_spec = len(sdef.get("levelUpCostCond") or [])
        src = by_id.get(sid)
        if src is None and isinstance(raw_skills, list) and idx < len(raw_skills) and isinstance(raw_skills[idx], dict):
            src = raw_skills[idx]

        if src is not None:
            raw_spec = src.get("specializeLevel", src.get("level", default_spec))
            try:
                spec = max(0, min(max_spec, int(raw_spec)))
            except (TypeError, ValueError):
                spec = 0
            unlock_val = int(bool(src.get("unlock", unlock_override)))
            state_val = int(src.get("state") or 0)
        else:
            spec = max(0, min(max_spec, int(default_spec)))
            unlock_val = unlock_override
            state_val = 0

        normalized.append(
            {
                "skillId": sid,
                "unlock": unlock_val,
                "state": state_val,
                "specializeLevel": spec,
                "completeUpgradeTime": -1,
            }
        )
    return normalized


def _clamp_equips(
    raw_equips: Any,
    char_id: str,
    uniequip_table: dict[str, Any],
    fallback_default: bool = True,
) -> tuple[dict[str, dict[str, int]], str | None]:
    valid_list = list((uniequip_table.get("charEquip") or {}).get(char_id) or [])
    valid_set = set(valid_list)
    result: dict[str, dict[str, int]] = {}

    if isinstance(raw_equips, dict):
        for eq_id, eq_obj in raw_equips.items():
            if eq_id not in valid_set or not isinstance(eq_obj, dict):
                continue
            max_lv = 1 if str(eq_id).startswith("uniequip_001_") else 3
            try:
                lv = max(1, min(max_lv, int(eq_obj.get("level") or 1)))
            except (TypeError, ValueError):
                lv = 1
            result[str(eq_id)] = {
                "hide": int(bool(eq_obj.get("hide", 0))),
                "locked": int(bool(eq_obj.get("locked", 0))),
                "level": lv,
            }
    elif isinstance(raw_equips, list):
        for eq_obj in raw_equips:
            if not isinstance(eq_obj, dict):
                continue
            eq_id = str(eq_obj.get("id") or eq_obj.get("uniEquipId") or "")
            if eq_id not in valid_set:
                continue
            max_lv = 1 if eq_id.startswith("uniequip_001_") else 3
            try:
                lv = max(1, min(max_lv, int(eq_obj.get("level") or 1)))
            except (TypeError, ValueError):
                lv = 1
            locked = int(bool(eq_obj.get("locked", 0)))
            result[eq_id] = {"hide": 0, "locked": locked, "level": lv}

    if fallback_default:
        for eq_id in valid_list:
            if eq_id not in result:
                result[str(eq_id)] = {
                    "hide": 0,
                    "locked": 0 if str(eq_id).startswith("uniequip_001_") else 1,
                    "level": 1,
                }

    current_eq: str | None = None
    unlocked = [k for k, v in result.items() if v.get("locked", 0) == 0]
    if unlocked:
        # Prefer highest-level non-original equip
        non_orig = [k for k in unlocked if not k.startswith("uniequip_001_")]
        pick_pool = non_orig if non_orig else unlocked
        current_eq = max(pick_pool, key=lambda k: result[k]["level"])
    elif valid_list:
        current_eq = str(valid_list[0])
    return result, current_eq


def _clamp_single_char_obj(
    char_id: str,
    inst_id: int,
    raw: dict[str, Any],
    ct: dict[str, Any],
    skin_table: dict[str, Any],
    uniequip_table: dict[str, Any],
    char_patch_table: dict[str, Any],
    favor_curve: dict[int, int],
    warnings: list[str],
    source_kind: str,
) -> dict[str, Any]:
    cdef = ct[char_id]
    phases = cdef.get("phases") or []
    max_ev = max(0, len(phases) - 1) if phases else 0
    pot_ranks = cdef.get("potentialRanks") or []
    max_pot = min(5, len(pot_ranks)) if pot_ranks else 0

    # Evolve phase
    raw_ev = raw.get("evolvePhase", raw.get("elite", 0))
    try:
        ev = int(raw_ev)
    except (TypeError, ValueError):
        ev = 0
    clamped_ev = max(0, min(max_ev, ev))
    if clamped_ev != ev:
        warnings.append(f"{char_id}: evolvePhase {ev} clamped to {clamped_ev}")

    # Level
    max_lv = int(phases[clamped_ev]["maxLevel"]) if phases else 1
    raw_lv = raw.get("level", 1)
    try:
        lv = int(raw_lv)
    except (TypeError, ValueError):
        lv = 1
    clamped_lv = max(1, min(max_lv, lv))
    if clamped_lv != lv:
        warnings.append(f"{char_id}: level {lv} clamped to {clamped_lv}")

    # Potential rank (MAA uses 1-6; syncData & Skland use 0-5)
    if source_kind == "maa":
        raw_pot = raw.get("potential", 1)
        try:
            pot = int(raw_pot) - 1
        except (TypeError, ValueError):
            pot = 0
    else:
        raw_pot = raw.get("potentialRank", 0)
        try:
            pot = int(raw_pot)
        except (TypeError, ValueError):
            pot = 0
    clamped_pot = max(0, min(max_pot, pot))
    if clamped_pot != pot and not cdef.get("isNotObtainable"):
        warnings.append(f"{char_id}: potentialRank {pot} clamped to {clamped_pot}")

    # Main skill level
    raw_msl = raw.get("mainSkillLvl", raw.get("skill", 1))
    try:
        msl = max(1, min(7, int(raw_msl)))
    except (TypeError, ValueError):
        msl = 1

    # Favor
    if "favorPoint" in raw and raw["favorPoint"] is not None:
        try:
            favor = max(0, min(25570, int(raw["favorPoint"])))
        except (TypeError, ValueError):
            favor = 0
    elif "favorPercent" in raw and raw["favorPercent"] is not None:
        favor = _favor_percent_to_point(raw["favorPercent"], favor_curve)
    else:
        favor = 25570 if source_kind == "maa" else 0

    # Skin
    all_skins = skin_table.get("charSkins") or {}
    skin_id = raw.get("skin") or raw.get("skinId")
    if skin_id and str(skin_id) not in all_skins:
        warnings.append(f"{char_id}: unknown skin '{skin_id}', reset to default")
        skin_id = None
    if not skin_id:
        skin_id = _default_skin_for_char(char_id, clamped_ev, skin_table)

    skill_defs = cdef.get("skills") or []
    skills_raw = raw.get("skills")
    if source_kind == "maa" and not isinstance(skills_raw, list):
        mastery_list = raw.get("mastery") if isinstance(raw.get("mastery"), list) else []
        skills_raw = [
            {
                "skillId": sdef.get("skillId"),
                "specializeLevel": mastery_list[i] if i < len(mastery_list) else 0,
                "unlock": 1,
            }
            for i, sdef in enumerate(skill_defs)
            if isinstance(sdef, dict)
        ]

    # Voice language
    voice_lan = str(raw.get("voiceLan") or "CN_MANDARIN")
    gain_time = int(raw.get("gainTime") or 1700000000)
    star_mark = int(bool(raw.get("starMark", 0)))
    default_skill_idx = raw.get("defaultSkillIndex")
    if default_skill_idx is None:
        default_skill_idx = max(0, len(skill_defs) - 1) if skill_defs else -1
    else:
        try:
            default_skill_idx = int(default_skill_idx)
        except (TypeError, ValueError):
            default_skill_idx = -1
    if skill_defs:
        default_skill_idx = max(0, min(len(skill_defs) - 1, default_skill_idx))
    else:
        default_skill_idx = -1

    # Equip
    raw_eq = raw.get("equip") or raw.get("equips")
    equips, auto_eq = _clamp_equips(raw_eq, char_id, uniequip_table)
    cur_eq = raw.get("currentEquip")
    if cur_eq and str(cur_eq) not in equips:
        cur_eq = auto_eq
    elif not cur_eq:
        cur_eq = auto_eq

    char_obj: dict[str, Any] = {
        "instId": int(inst_id),
        "charId": char_id,
        "favorPoint": favor,
        "potentialRank": clamped_pot,
        "mainSkillLvl": msl,
        "skin": skin_id,
        "level": clamped_lv,
        "exp": int(raw.get("exp") or 0),
        "evolvePhase": clamped_ev,
        "defaultSkillIndex": default_skill_idx,
        "gainTime": gain_time,
        "skills": _clamp_skills(skills_raw, skill_defs),
        "voiceLan": voice_lan,
        "currentEquip": cur_eq,
        "equip": equips,
        "starMark": star_mark,
    }

    # Special handling for Amiya (char_002_amiya) multi-template tmpl structure
    patch_infos = char_patch_table.get("infos") or {}
    if char_id in patch_infos:
        tmpl_ids = list(patch_infos[char_id].get("tmplIds") or [char_id])
        patch_chars = char_patch_table.get("patchChars") or {}
        raw_tmpl = raw.get("tmpl") if isinstance(raw.get("tmpl"), dict) else {}
        cur_tmpl = str(raw.get("currentTmpl") or char_id)
        if cur_tmpl not in tmpl_ids:
            cur_tmpl = char_id

        built_tmpl: dict[str, dict[str, Any]] = {}
        for tid in tmpl_ids:
            t_raw = raw_tmpl.get(tid) if isinstance(raw_tmpl.get(tid), dict) else {}
            if tid == char_id:
                t_skill_defs = skill_defs
                t_skin = t_raw.get("skinId") or t_raw.get("skin") or skin_id
                t_skills_in = t_raw.get("skills") if t_raw else skills_raw
                t_eq_in = t_raw.get("equip") if t_raw else raw_eq
                t_cur_eq = t_raw.get("currentEquip") if t_raw else cur_eq
            else:
                pdef = patch_chars.get(tid) or {}
                t_skill_defs = pdef.get("skills") or []
                t_skin = t_raw.get("skinId") or t_raw.get("skin") or _default_skin_for_char(
                    char_id, clamped_ev, skin_table, tmpl_id=tid
                )
                t_skills_in = t_raw.get("skills")
                t_eq_in = t_raw.get("equip")
                t_cur_eq = t_raw.get("currentEquip")

            if t_skin and str(t_skin) not in all_skins:
                t_skin = _default_skin_for_char(char_id, clamped_ev, skin_table, tmpl_id=tid)
            t_equips, t_auto_eq = _clamp_equips(t_eq_in, tid, uniequip_table)
            if not t_cur_eq or str(t_cur_eq) not in t_equips:
                t_cur_eq = t_auto_eq
            t_def_idx = t_raw.get("defaultSkillIndex")
            if t_def_idx is None:
                t_def_idx = max(0, len(t_skill_defs) - 1) if t_skill_defs else -1
            else:
                t_def_idx = max(0, min(len(t_skill_defs) - 1, int(t_def_idx))) if t_skill_defs else -1

            built_tmpl[tid] = {
                "skinId": t_skin,
                "defaultSkillIndex": t_def_idx,
                "skills": _clamp_skills(t_skills_in, t_skill_defs),
                "currentEquip": t_cur_eq,
                "equip": t_equips,
            }

        char_obj["currentTmpl"] = cur_tmpl
        char_obj["tmpl"] = built_tmpl
        char_obj["skin"] = None
        char_obj["defaultSkillIndex"] = -1
        char_obj["skills"] = []
        char_obj["currentEquip"] = None
        char_obj["equip"] = {}

    return char_obj


def _extract_normalized_bundle(
    payload: Any,
    fmt: str,
) -> tuple[dict[str, Any], list[str], list[str]]:
    """Parse supported external formats into a unified intermediate bundle."""
    ct = _table_copy(CHARACTER_TABLE)
    skin_table = _table_copy(SKIN_TABLE)
    uniequip_table = _table_copy(UNIEQUIP_TABLE)
    char_patch_table = _table_copy(CHAR_PATCH_TABLE)
    favor_curve = _load_favor_curve()
    name_map = _build_name_to_char_id(ct)

    warnings: list[str] = []
    skipped_chars: list[str] = []
    bundle: dict[str, Any] = {
        "nickname": "",
        "level": None,
        "uid": "",
        "chars": {},  # inst_id_str -> char_obj
        "chars_by_id": {},  # char_id -> char_obj
        "status": None,
        "squads": None,
        "skin": None,
        "stages": None,
        "inventory": None,
        "rlv2": None,
        "dex_chars": None,
    }

    if fmt == "official_syncdata":
        user = payload.get("user") if isinstance(payload.get("user"), dict) else payload
        status = user.get("status") if isinstance(user.get("status"), dict) else None
        if status:
            bundle["status"] = deepcopy(status)
            bundle["nickname"] = str(status.get("nickName") or "")
            bundle["level"] = status.get("level")
            bundle["uid"] = str(status.get("uid") or "")

        troop = user.get("troop") if isinstance(user.get("troop"), dict) else {}
        raw_chars = troop.get("chars") if isinstance(troop.get("chars"), dict) else {}
        for k, raw_c in raw_chars.items():
            if not isinstance(raw_c, dict):
                continue
            cid = str(raw_c.get("charId") or "")
            if cid not in ct or not is_char_id(cid):
                skipped_chars.append(cid or str(k))
                continue
            try:
                inst_id = int(raw_c.get("instId") or k)
            except (TypeError, ValueError):
                inst_id = get_char_num_id(cid)
            norm = _clamp_single_char_obj(
                cid, inst_id, raw_c, ct, skin_table, uniequip_table,
                char_patch_table, favor_curve, warnings, "syncdata",
            )
            bundle["chars"][str(inst_id)] = norm
            bundle["chars_by_id"][cid] = norm

        if isinstance(troop.get("squads"), dict):
            bundle["squads"] = deepcopy(troop["squads"])
        if isinstance(user.get("skin"), dict):
            bundle["skin"] = deepcopy(user["skin"])
        if isinstance(user.get("dungeon"), dict) and isinstance(user["dungeon"].get("stages"), dict):
            bundle["stages"] = deepcopy(user["dungeon"]["stages"])
        if isinstance(user.get("inventory"), dict):
            bundle["inventory"] = deepcopy(user["inventory"])
        if isinstance(user.get("rlv2"), dict):
            bundle["rlv2"] = deepcopy(user["rlv2"])
        if isinstance(user.get("dexNav"), dict) and isinstance(user["dexNav"].get("character"), dict):
            bundle["dex_chars"] = deepcopy(user["dexNav"]["character"])

    elif fmt == "skland_player_info":
        inner = payload.get("data") if isinstance(payload.get("data"), dict) else payload
        status = inner.get("status") if isinstance(inner.get("status"), dict) else None
        if status:
            mapped_status: dict[str, Any] = {}
            if status.get("name"):
                mapped_status["nickName"] = str(status["name"])
                bundle["nickname"] = mapped_status["nickName"]
            if status.get("level") is not None:
                mapped_status["level"] = max(1, min(120, int(status["level"])))
                bundle["level"] = mapped_status["level"]
            if status.get("uid"):
                mapped_status["uid"] = str(status["uid"])
                bundle["uid"] = mapped_status["uid"]
            if status.get("resume") is not None:
                mapped_status["resume"] = str(status["resume"])
            if isinstance(status.get("secretary"), dict) and status["secretary"].get("charId"):
                mapped_status["secretary"] = str(status["secretary"]["charId"])
                if status["secretary"].get("skinId"):
                    mapped_status["secretarySkinId"] = str(status["secretary"]["skinId"])
            bundle["status"] = mapped_status

        raw_chars_list = inner.get("chars") if isinstance(inner.get("chars"), list) else []
        for raw_c in raw_chars_list:
            if not isinstance(raw_c, dict):
                continue
            cid = str(raw_c.get("charId") or "")
            if cid not in ct or not is_char_id(cid):
                skipped_chars.append(cid)
                continue
            inst_id = get_char_num_id(cid)
            # Map Skland skill list (`id` -> `skillId`, `specializeLevel`)
            sk_list = []
            for s in raw_c.get("skills") or []:
                if isinstance(s, dict):
                    sk_list.append(
                        {
                            "skillId": s.get("id") or s.get("skillId"),
                            "specializeLevel": s.get("specializeLevel", 0),
                            "unlock": 1,
                        }
                    )
            sk_copy = dict(raw_c)
            sk_copy["skills"] = sk_list
            if raw_c.get("defaultSkillId"):
                sdefs = ct[cid].get("skills") or []
                for idx, sdef in enumerate(sdefs):
                    if isinstance(sdef, dict) and sdef.get("skillId") == raw_c["defaultSkillId"]:
                        sk_copy["defaultSkillIndex"] = idx
                        break
            if isinstance(raw_c.get("equips"), list):
                cur_eq_id = raw_c.get("defaultEquipId")
                sk_copy["currentEquip"] = cur_eq_id
            norm = _clamp_single_char_obj(
                cid, inst_id, sk_copy, ct, skin_table, uniequip_table,
                char_patch_table, favor_curve, warnings, "skland",
            )
            bundle["chars"][str(inst_id)] = norm
            bundle["chars_by_id"][cid] = norm

        raw_skins = inner.get("skins")
        if isinstance(raw_skins, list):
            all_skins = skin_table.get("charSkins") or {}
            char_skins_map: dict[str, int] = {}
            skin_ts_map: dict[str, int] = {}
            for s in raw_skins:
                sid = str(s.get("id") if isinstance(s, dict) else s)
                if sid in all_skins:
                    char_skins_map[sid] = 1
                    ts_val = int(s.get("ts") or 1700000000) if isinstance(s, dict) else 1700000000
                    skin_ts_map[sid] = ts_val
            bundle["skin"] = {"characterSkins": char_skins_map, "skinTs": skin_ts_map}

    elif fmt == "maa_box_export":
        if isinstance(payload, list):
            items = payload
        else:
            items = (
                payload.get("operators")
                or payload.get("chars")
                or payload.get("box")
                or []
            )
        for item in items:
            if not isinstance(item, dict):
                continue
            if "own" in item and not bool(item["own"]):
                continue
            cid = str(item.get("charId") or item.get("id") or "")
            if cid not in ct:
                nm = str(item.get("name") or cid).strip()
                cid = name_map.get(nm, "")
            if not cid or cid not in ct or not is_char_id(cid):
                skipped_chars.append(str(item.get("name") or item.get("id") or item.get("charId") or "?"))
                continue
            inst_id = get_char_num_id(cid)
            norm = _clamp_single_char_obj(
                cid, inst_id, item, ct, skin_table, uniequip_table,
                char_patch_table, favor_curve, warnings, "maa",
            )
            bundle["chars"][str(inst_id)] = norm
            bundle["chars_by_id"][cid] = norm

    return bundle, warnings, skipped_chars


def preview_save_import(
    payload: Any,
    mode: str = "strict",
    sections: dict[str, bool] | None = None,
) -> dict[str, Any]:
    """Dry-run parse and validate a save payload without mutating player data."""
    if mode not in ("strict", "merge"):
        raise ValueError(f"Unsupported import mode '{mode}' (expected 'strict' or 'merge')")

    fmt = detect_import_format(payload)
    channel = _detect_channel(payload, fmt)
    eff_sections = _normalize_sections(fmt, sections, payload)

    if fmt in ("openbachelors_player_export_v1", "raw_delta"):
        delta = payload["delta"] if fmt == "openbachelors_player_export_v1" else payload
        mod = delta.get("modified") if isinstance(delta.get("modified"), dict) else {}
        troop_mod = mod.get("troop") if isinstance(mod.get("troop"), dict) else {}
        chars_mod = troop_mod.get("chars") if isinstance(troop_mod.get("chars"), dict) else {}
        status_mod = mod.get("status") if isinstance(mod.get("status"), dict) else {}
        native_warnings: list[str] = [
            "Native OpenBachelors delta format only supports full restore (mode='strict' with all sections enabled)."
        ]
        if mode != "strict":
            native_warnings.append(
                f"Mode '{mode}' is not supported for format '{fmt}' and will be rejected on import."
            )
        if not all(eff_sections.values()):
            native_warnings.append(
                f"Partial section selection is not supported for format '{fmt}' and will be rejected on import."
            )
        return {
            "ok": True,
            "format": fmt,
            "channel": channel,
            "mode": mode,
            "recommended_mode": "strict",
            "full_restore_only": True,
            "sections": eff_sections,
            "nickname": str(status_mod.get("nickName") or ""),
            "level": status_mod.get("level"),
            "uid": str(status_mod.get("uid") or ""),
            "char_count": len(chars_mod),
            "skin_count": len(((mod.get("skin") or {}).get("characterSkins") or {})),
            "squad_count": len(troop_mod.get("squads") or {}),
            "stage_count": len(((mod.get("dungeon") or {}).get("stages") or {})),
            "has_rlv2": isinstance(mod.get("rlv2"), dict),
            "warnings": native_warnings,
            "skipped_chars": [],
        }

    bundle, warnings, skipped = _extract_normalized_bundle(payload, fmt)
    if skipped:
        warnings.append(f"Skipped {len(skipped)} unknown operator ID(s): {', '.join(skipped[:8])}")

    skin_count = 0
    if isinstance(bundle["skin"], dict):
        cs = bundle["skin"].get("characterSkins")
        skin_count = len(cs) if isinstance(cs, dict) else 0

    return {
        "ok": True,
        "format": fmt,
        "channel": channel,
        "mode": mode,
        "recommended_mode": "merge" if fmt == "maa_box_export" else "strict",
        "full_restore_only": False,
        "sections": eff_sections,
        "nickname": bundle["nickname"],
        "level": bundle["level"],
        "uid": bundle["uid"],
        "char_count": len(bundle["chars"]),
        "skin_count": skin_count,
        "squad_count": len(bundle["squads"]) if isinstance(bundle["squads"], dict) else 0,
        "stage_count": len(bundle["stages"]) if isinstance(bundle["stages"], dict) else 0,
        "has_rlv2": isinstance(bundle["rlv2"], dict),
        "warnings": warnings[:30],
        "skipped_chars": skipped[:30],
    }


# ---------------------------------------------------------------------------
# Backup & Rollback
# ---------------------------------------------------------------------------


def _backup_dir(player_id: str) -> Path:
    return resolve_player_storage_dir(IMPORT_BACKUPS_ROOT, player_id)


def replace_player_save_files_atomic(
    delta_path: Path,
    pending_path: Path,
    extra_path: Path,
    delta: dict[str, Any],
    pending_delta: dict[str, Any],
    extra: dict[str, Any],
) -> dict[Path, bytes | None]:
    """Stage, validate, and commit all 3 save files together with full rollback on failure.

    Returns the previous generation bytes map so callers can also roll back if
    post-commit PlayerData parsing fails.
    """
    tx_id = uuid4().hex[:8]
    triples = [
        (Path(delta_path), delta),
        (Path(pending_path), pending_delta),
        (Path(extra_path), extra),
    ]
    staged: list[tuple[Path, Path]] = []
    previous_bytes: dict[Path, bytes | None] = {}

    try:
        # 1. Stage and fsync all 3 serialized JSON files + verify they parse cleanly
        for target_path, payload in triples:
            target_path.parent.mkdir(parents=True, exist_ok=True)
            serialized = json.dumps(payload, indent=4, ensure_ascii=False)
            json.loads(serialized)
            stage_path = target_path.parent / f".{target_path.name}.{tx_id}.stage"
            with open(stage_path, "w", encoding="utf-8") as f:
                f.write(serialized)
                f.flush()
                os.fsync(f.fileno())
            staged.append((stage_path, target_path))

        # 2. Capture previous generation before mutating any live file
        for _, target_path in staged:
            previous_bytes[target_path] = (
                target_path.read_bytes() if target_path.is_file() else None
            )

        # 3. Commit all 3 staged files; roll back every file on any error
        committed: list[Path] = []
        try:
            for stage_path, target_path in staged:
                os.replace(stage_path, target_path)
                committed.append(target_path)
        except BaseException:
            rollback_player_save_files(previous_bytes)
            raise
        return previous_bytes
    finally:
        for stage_path, _ in staged:
            try:
                stage_path.unlink(missing_ok=True)
            except OSError:
                pass


def rollback_player_save_files(previous_bytes: dict[Path, bytes | None]) -> None:
    """Restore previous generation bytes for all save files."""
    for target_path, raw in previous_bytes.items():
        try:
            if raw is None:
                target_path.unlink(missing_ok=True)
            else:
                target_path.parent.mkdir(parents=True, exist_ok=True)
                rb_tmp = target_path.parent / f".{target_path.name}.{uuid4().hex[:8]}.rb"
                with open(rb_tmp, "wb") as f:
                    f.write(raw)
                    f.flush()
                    os.fsync(f.fileno())
                os.replace(rb_tmp, target_path)
        except OSError:
            pass


def create_import_backup(player_id: str, player_data: Any, reason: str = "pre_import") -> dict[str, Any]:
    now_ms = int(time.time() * 1000)
    backup_id = f"bak_{now_ms}_{uuid4().hex[:6]}"
    export_obj = {
        "format": "openbachelors_player_export_v1",
        "player_id": player_id,
        "exported_at": now_ms // 1000,
        "reason": reason,
        "delta": {
            "modified": deepcopy(player_data.sav_delta_json.modified_dict),
            "deleted": deepcopy(player_data.sav_delta_json.deleted_dict),
        },
        "pending_delta": {
            "modified": deepcopy(player_data.sav_pending_delta_json.modified_dict),
            "deleted": deepcopy(player_data.sav_pending_delta_json.deleted_dict),
        },
        "extra": deepcopy(player_data.extra_save.save_obj),
    }
    bdir = _backup_dir(player_id)
    _atomic_write_json(bdir / f"{backup_id}.json", export_obj)

    # Prune oldest backups beyond cap
    all_baks = sorted(bdir.glob("bak_*.json"), key=lambda p: p.name, reverse=True)
    for old_p in all_baks[MAX_IMPORT_BACKUPS_PER_PLAYER:]:
        try:
            old_p.unlink(missing_ok=True)
        except Exception:
            pass

    return {
        "id": backup_id,
        "player_id": player_id,
        "created_at": now_ms // 1000,
        "reason": reason,
    }


def list_import_backups(player_id: str) -> list[dict[str, Any]]:
    bdir = _backup_dir(player_id)
    if not bdir.is_dir():
        return []
    out: list[dict[str, Any]] = []
    for p in bdir.glob("bak_*.json"):
        try:
            with open(p, "r", encoding="utf-8") as f:
                data = json.load(f)
            out.append(
                {
                    "id": p.stem,
                    "player_id": str(data.get("player_id") or player_id),
                    "created_at": int(data.get("exported_at") or 0),
                    "reason": str(data.get("reason") or "pre_import"),
                    "size_bytes": p.stat().st_size,
                }
            )
        except Exception:
            continue
    out.sort(key=lambda x: (x["created_at"], x["id"]), reverse=True)
    return out


def _validate_delta_dict(obj: Any, label: str = "delta") -> dict[str, dict[str, Any]]:
    if not isinstance(obj, dict):
        raise ValueError(f"Invalid {label}: expected JSON object with 'modified' and 'deleted'")
    if "modified" not in obj or "deleted" not in obj:
        raise ValueError(f"Invalid {label}: missing required 'modified' or 'deleted' field")
    mod = obj["modified"]
    dele = obj["deleted"]
    if not isinstance(mod, dict) or not isinstance(dele, dict):
        raise ValueError(f"Invalid {label}: 'modified' and 'deleted' must be JSON objects")
    return {"modified": deepcopy(mod), "deleted": deepcopy(dele)}


def load_and_validate_import_backup(player_id: str, backup_id: str) -> dict[str, Any]:
    """Read and strictly validate an import backup file before touching live player data."""
    safe_id = _safe_segment(backup_id, fallback="")
    if not safe_id or safe_id != backup_id:
        raise ValueError("Invalid backup id")
    path = _backup_dir(player_id) / f"{safe_id}.json"
    if not path.is_file():
        raise FileNotFoundError(f"Import backup '{backup_id}' not found")
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (json.JSONDecodeError, OSError) as exc:
        raise ValueError(f"Corrupt import backup JSON '{backup_id}': {exc}") from exc

    if not isinstance(data, dict):
        raise ValueError("Invalid import backup: payload must be a JSON object")

    owner = data.get("player_id")
    if owner is not None and str(owner).strip() != "" and str(owner) != str(player_id):
        raise ValueError(
            f"Import backup '{backup_id}' belongs to player '{owner}', not '{player_id}'"
        )

    fmt = data.get("format")
    if fmt is not None and fmt != "openbachelors_player_export_v1":
        raise ValueError(f"Unsupported import backup format: {fmt!r}")

    if "delta" not in data:
        raise ValueError("Invalid import backup: missing required 'delta' object")
    delta = _validate_delta_dict(data["delta"], label="backup delta")

    if "pending_delta" in data:
        pending_delta = _validate_delta_dict(data["pending_delta"], label="backup pending_delta")
    else:
        pending_delta = {"modified": {}, "deleted": {}}

    extra: dict[str, Any] | None = None
    if "extra" in data and data["extra"] is not None:
        if not isinstance(data["extra"], dict):
            raise ValueError("Invalid import backup: 'extra' must be a JSON object")
        extra = deepcopy(data["extra"])

    return {
        "backup_id": backup_id,
        "player_id": player_id,
        "delta": delta,
        "pending_delta": pending_delta,
        "extra": extra,
    }


def restore_import_backup(player_data: Any, player_id: str, backup_id: str) -> dict[str, Any]:
    validated = load_and_validate_import_backup(player_id, backup_id)
    player_data.sav_delta_json.modified_dict = deepcopy(validated["delta"]["modified"])
    player_data.sav_delta_json.deleted_dict = deepcopy(validated["delta"]["deleted"])
    player_data.sav_pending_delta_json.modified_dict = deepcopy(
        validated["pending_delta"]["modified"]
    )
    player_data.sav_pending_delta_json.deleted_dict = deepcopy(
        validated["pending_delta"]["deleted"]
    )
    if validated["extra"] is not None:
        player_data.extra_save.save_obj = deepcopy(validated["extra"])
    return {"ok": True, "restored_backup": backup_id, "player_id": player_id}


# ---------------------------------------------------------------------------
# Import Execution
# ---------------------------------------------------------------------------


def apply_save_import(
    player_data: Any,
    player_id: str,
    payload: Any,
    mode: str = "strict",
    sections: dict[str, bool] | None = None,
    create_backup: bool = True,
) -> dict[str, Any]:
    if mode not in ("strict", "merge"):
        raise ValueError(f"Unsupported import mode '{mode}' (expected 'strict' or 'merge')")

    fmt = detect_import_format(payload)
    channel = _detect_channel(payload, fmt)
    eff_sections = _normalize_sections(fmt, sections, payload)

    # Validate native full-restore constraints and payload structure BEFORE creating backups
    if fmt in ("openbachelors_player_export_v1", "raw_delta"):
        if mode != "strict":
            raise ValueError(
                f"Format '{fmt}' only supports full restore (mode='strict'); mode='{mode}' is not supported"
            )
        if not all(eff_sections.values()):
            raise ValueError(
                f"Format '{fmt}' only supports full restore with all sections enabled; partial section selection is not supported"
            )
        if fmt == "openbachelors_player_export_v1":
            validated_delta = _validate_delta_dict(payload.get("delta"), label="delta payload")
            if "pending_delta" in payload and payload["pending_delta"] is not None:
                validated_pending = _validate_delta_dict(
                    payload["pending_delta"], label="pending_delta payload"
                )
            else:
                validated_pending = None
            if "extra" in payload and payload["extra"] is not None and not isinstance(payload["extra"], dict):
                raise ValueError("Invalid extra payload: expected JSON object")
        else:
            validated_delta = _validate_delta_dict(payload, label="raw delta payload")
            validated_pending = None

    backup_meta: dict[str, Any] | None = None
    if create_backup:
        backup_meta = create_import_backup(player_id, player_data, reason=f"before_{fmt}_{mode}")

    # Legacy delta formats restore directly into delta_json (full restore only)
    if fmt == "openbachelors_player_export_v1":
        player_data.sav_delta_json.modified_dict = deepcopy(validated_delta["modified"])
        player_data.sav_delta_json.deleted_dict = deepcopy(validated_delta["deleted"])
        if validated_pending is not None:
            player_data.sav_pending_delta_json.modified_dict = deepcopy(
                validated_pending["modified"]
            )
            player_data.sav_pending_delta_json.deleted_dict = deepcopy(
                validated_pending["deleted"]
            )
        else:
            player_data.sav_pending_delta_json.reset()
        if isinstance(payload.get("extra"), dict):
            player_data.extra_save.save_obj = deepcopy(payload["extra"])
        return {
            "ok": True,
            "imported": True,
            "format": fmt,
            "channel": channel,
            "mode": mode,
            "backup": backup_meta,
            "warnings": [],
        }

    if fmt == "raw_delta":
        player_data.sav_delta_json.modified_dict = deepcopy(validated_delta["modified"])
        player_data.sav_delta_json.deleted_dict = deepcopy(validated_delta["deleted"])
        player_data.sav_pending_delta_json.reset()
        return {
            "ok": True,
            "imported": True,
            "format": fmt,
            "channel": channel,
            "mode": mode,
            "backup": backup_meta,
            "warnings": [],
        }

    # Structured external formats (syncData / Skland / MAA)
    bundle, warnings, skipped = _extract_normalized_bundle(payload, fmt)
    applied_sections: list[str] = []

    # 1. Operators (troop.chars + dexNav.character + troop.charGroup)
    valid_inst_ids: set[str] = set()
    char_id_to_inst: dict[str, str] = {}
    if eff_sections.get("chars") and bundle["chars"]:
        troop_overlay = player_data["troop"]
        if mode == "strict":
            new_chars = deepcopy(bundle["chars"])
            replace_overlay_dict(troop_overlay, "chars", new_chars)
            max_inst = max((int(k) for k in new_chars.keys()), default=1)
            troop_overlay["curCharInstId"] = max_inst + 1

            # Update charGroup & dexNav.character to match strict imported roster
            new_groups = {
                cid: {"favorPoint": int(cobj.get("favorPoint") or 0)}
                for cid, cobj in bundle["chars_by_id"].items()
            }
            replace_overlay_dict(troop_overlay, "charGroup", new_groups)

            new_dex: dict[str, dict[str, Any]] = {}
            if isinstance(bundle["dex_chars"], dict):
                new_dex = deepcopy(bundle["dex_chars"])
            else:
                for cid, cobj in bundle["chars_by_id"].items():
                    new_dex[cid] = {
                        "charInstId": int(cobj["instId"]),
                        "count": 1,
                        "classicCount": 0,
                    }
            replace_overlay_dict(player_data["dexNav"], "character", new_dex)

            valid_inst_ids = set(new_chars.keys())
            char_id_to_inst = {cid: str(cobj["instId"]) for cid, cobj in bundle["chars_by_id"].items()}
        else:
            # merge mode: keep existing full box, update matched operators in place
            existing_chars = troop_overlay["chars"].copy()
            used_inst_ids: set[str] = {str(k) for k in existing_chars.keys()}
            id_to_existing_key = {
                str(v.get("charId") or ""): str(k)
                for k, v in existing_chars.items()
                if isinstance(v, dict)
            }
            cur_inst_raw = int(troop_overlay["curCharInstId"]) if "curCharInstId" in troop_overlay else 1
            max_existing_inst = max((int(k) for k in used_inst_ids if k.isdigit()), default=0)
            next_inst = max(cur_inst_raw, max_existing_inst + 1)
            for cid, cobj in bundle["chars_by_id"].items():
                if cid in id_to_existing_key:
                    target_key = id_to_existing_key[cid]
                    merged = deepcopy(existing_chars[target_key])
                    keep_inst = int(merged.get("instId") or target_key)
                    merged.update(deepcopy(cobj))
                    merged["instId"] = keep_inst
                    replace_overlay_dict(troop_overlay["chars"], target_key, merged)
                    char_id_to_inst[cid] = target_key
                else:
                    preferred_key = str(cobj["instId"])
                    if (
                        preferred_key not in used_inst_ids
                        and preferred_key.isdigit()
                        and int(preferred_key) > 0
                    ):
                        new_key = preferred_key
                    else:
                        while str(next_inst) in used_inst_ids:
                            next_inst += 1
                        new_key = str(next_inst)
                        next_inst += 1
                    used_inst_ids.add(new_key)
                    id_to_existing_key[cid] = new_key
                    if new_key.isdigit():
                        next_inst = max(next_inst, int(new_key) + 1)
                    c_copy = deepcopy(cobj)
                    c_copy["instId"] = int(new_key)
                    replace_overlay_dict(troop_overlay["chars"], new_key, c_copy)
                    char_id_to_inst[cid] = new_key
                # Also sync favorPoint in charGroup
                if "charGroup" in troop_overlay:
                    replace_overlay_dict(
                        troop_overlay["charGroup"],
                        cid,
                        {"favorPoint": int(cobj.get("favorPoint") or 0)},
                    )
            troop_overlay["curCharInstId"] = max(
                next_inst,
                max((int(k) for k in used_inst_ids if k.isdigit()), default=0) + 1,
            )
            valid_inst_ids = set(used_inst_ids)
        applied_sections.append("chars")
    else:
        existing_chars = player_data["troop"]["chars"].copy()
        valid_inst_ids = set(existing_chars.keys())
        char_id_to_inst = {
            str(v.get("charId") or ""): str(k)
            for k, v in existing_chars.items()
            if isinstance(v, dict)
        }

    # Build source instId -> target instId map via charId for accurate squad remapping
    src_inst_to_target_inst: dict[str, str] = {}
    for src_inst_key, src_cobj in bundle["chars"].items():
        src_cid = str(src_cobj.get("charId") or "")
        if src_cid and src_cid in char_id_to_inst:
            src_inst_to_target_inst[str(src_inst_key)] = str(char_id_to_inst[src_cid])

    # 2. Squads (charId-based slot remapping against valid_inst_ids)
    if eff_sections.get("squads") and isinstance(bundle["squads"], dict):
        squads_copy = deepcopy(bundle["squads"])
        for sq_id, sq_obj in squads_copy.items():
            if not isinstance(sq_obj, dict) or not isinstance(sq_obj.get("slots"), list):
                continue
            new_slots = []
            for slot in sq_obj["slots"]:
                if not isinstance(slot, dict):
                    new_slots.append(None)
                    continue
                iid = str(slot.get("charInstId") or "")
                if iid in src_inst_to_target_inst:
                    mapped_iid = src_inst_to_target_inst[iid]
                    if mapped_iid in valid_inst_ids:
                        slot_copy = deepcopy(slot)
                        slot_copy["charInstId"] = (
                            int(mapped_iid) if mapped_iid.isdigit() else mapped_iid
                        )
                        new_slots.append(slot_copy)
                    else:
                        new_slots.append(None)
                elif not bundle["chars"] and iid in valid_inst_ids:
                    new_slots.append(slot)
                else:
                    new_slots.append(None)
            sq_obj["slots"] = new_slots
        replace_overlay_dict(player_data["troop"], "squads", squads_copy)
        applied_sections.append("squads")
    elif mode == "strict" and "chars" in applied_sections:
        # Sanitize existing squads so no slot references a removed operator instId
        cur_squads = player_data["troop"]["squads"].copy()
        fallback_inst = int(next(iter(sorted(valid_inst_ids, key=lambda x: int(x) if x.isdigit() else 999999)), "1")) if valid_inst_ids else 1
        for sq_id, sq_obj in cur_squads.items():
            if not isinstance(sq_obj, dict) or not isinstance(sq_obj.get("slots"), list):
                continue
            cleaned_slots = []
            for slot in sq_obj["slots"]:
                if isinstance(slot, dict) and str(slot.get("charInstId") or "") in valid_inst_ids:
                    cleaned_slots.append(slot)
                else:
                    cleaned_slots.append(None)
            if not any(cleaned_slots) and sq_id == "0" and valid_inst_ids:
                first_c = player_data["troop"]["chars"][str(fallback_inst)].copy()
                cleaned_slots[0] = {
                    "charInstId": fallback_inst,
                    "skillIndex": max(0, int(first_c.get("defaultSkillIndex") or 0)),
                    "currentEquip": first_c.get("currentEquip"),
                }
            sq_obj["slots"] = cleaned_slots
        replace_overlay_dict(player_data["troop"], "squads", cur_squads)

    # 3. Profile (status)
    if eff_sections.get("profile") and isinstance(bundle["status"], dict):
        cur_status = player_data["status"].copy()
        for k, v in bundle["status"].items():
            if k in ("secretary", "secretarySkinId"):
                continue
            cur_status[k] = deepcopy(v)
        # Validate secretary safely
        sec_cid = str(bundle["status"].get("secretary") or cur_status.get("secretary") or "")
        if sec_cid in char_id_to_inst:
            cur_status["secretary"] = sec_cid
            if bundle["status"].get("secretarySkinId"):
                cur_status["secretarySkinId"] = str(bundle["status"]["secretarySkinId"])
        elif char_id_to_inst:
            first_cid = next(iter(char_id_to_inst.keys()))
            cur_status["secretary"] = first_cid
            skin_table = _table_copy(SKIN_TABLE)
            cur_status["secretarySkinId"] = _default_skin_for_char(first_cid, 0, skin_table)
        replace_overlay_dict(player_data, "status", cur_status)
        applied_sections.append("profile")

    # 4. Skins
    if eff_sections.get("skins") and isinstance(bundle["skin"], dict):
        if mode == "strict":
            replace_overlay_dict(player_data, "skin", deepcopy(bundle["skin"]))
        else:
            cur_skin = player_data["skin"].copy()
            for sub in ("characterSkins", "skinTs"):
                merged_sub = dict(cur_skin.get(sub) or {})
                merged_sub.update(dict(bundle["skin"].get(sub) or {}))
                cur_skin[sub] = merged_sub
            replace_overlay_dict(player_data, "skin", cur_skin)
        applied_sections.append("skins")

    # 5. Stages
    if eff_sections.get("stages") and isinstance(bundle["stages"], dict):
        replace_overlay_dict(player_data["dungeon"], "stages", deepcopy(bundle["stages"]))
        applied_sections.append("stages")

    # 6. Inventory
    if eff_sections.get("inventory") and isinstance(bundle["inventory"], dict):
        if mode == "strict":
            replace_overlay_dict(player_data, "inventory", deepcopy(bundle["inventory"]))
        else:
            cur_inv = player_data["inventory"].copy()
            cur_inv.update(deepcopy(bundle["inventory"]))
            replace_overlay_dict(player_data, "inventory", cur_inv)
        applied_sections.append("inventory")

    # 7. Roguelike (rlv2)
    if eff_sections.get("rlv2") and isinstance(bundle["rlv2"], dict):
        replace_overlay_dict(player_data, "rlv2", deepcopy(bundle["rlv2"]))
        applied_sections.append("rlv2")

    return {
        "ok": True,
        "imported": True,
        "format": fmt,
        "channel": channel,
        "mode": mode,
        "char_count": len(bundle["chars"]) if "chars" in applied_sections else 0,
        "applied_sections": applied_sections,
        "skipped_chars": skipped[:30],
        "warnings": warnings[:30],
        "backup": backup_meta,
    }
