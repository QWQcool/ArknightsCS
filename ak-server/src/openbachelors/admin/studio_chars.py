"""Studio S3: Custom operator profiles (.akchar.json), skill search, and application."""

from __future__ import annotations

from copy import deepcopy
import json
import math
from pathlib import Path
import re
import time
from typing import Any

from ..const.filepath import CHARACTER_TABLE, RES_EXCEL_DIRPATH
from ..util.const_json_loader import const_json_loader
from .snapshots import _atomic_write_json, replace_overlay_dict

STUDIO_CHARS_DIR = Path("save/studio/custom_chars")
SKILL_TABLE = RES_EXCEL_DIRPATH + "skill_table.json"

BUILTIN_CHAR_IDS: tuple[str, ...] = (
    "overdrive_ironhide",
    "apex_touch_ex",
)

_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
_SAFE_PNG_RE = re.compile(r"^[A-Za-z0-9_.-]+\.png$")

# Exact mirror of mod_sandbox.MOD_DEFAULTS / clamps so validation stays offline-safe.
_MOD_DEFAULTS: dict[str, Any] = {
    "enabled": True,
    "hp_mult": 1.0,
    "atk_mult": 1.0,
    "def_mult": 1.0,
    "res_add": 0.0,
    "cost_delta": 0,
    "block_add": 0,
    "atk_speed_add": 0.0,
    "respawn_mult": 1.0,
    "sp_cost_mult": 1.0,
    "init_sp_add": 0,
    "note": "",
}

_FLOAT_CLAMPS: dict[str, tuple[float, float]] = {
    "hp_mult": (0.1, 50.0),
    "atk_mult": (0.1, 50.0),
    "def_mult": (0.1, 50.0),
    "res_add": (-50.0, 100.0),
    "atk_speed_add": (-50.0, 500.0),
    "respawn_mult": (0.05, 5.0),
    "sp_cost_mult": (0.05, 5.0),
}

_INT_CLAMPS: dict[str, tuple[int, int]] = {
    "cost_delta": (-99, 99),
    "block_add": (-5, 99),
    "init_sp_add": (0, 200),
}


def _is_char_id(char_id: str) -> bool:
    parts = str(char_id or "").split("_")
    return len(parts) >= 3 and parts[0] == "char" and parts[1].isdigit()


def _get_char_num_id(char_id: str) -> int:
    return int(char_id.split("_")[1])


def _validate_slug(raw_id: Any, label: str = "id") -> str:
    val = str(raw_id or "").strip()
    if not val or ".." in val or not _SLUG_RE.fullmatch(val):
        raise ValueError(f"Invalid {label}: {raw_id!r}")
    return val


def _clamp_stats(raw: dict[str, Any]) -> dict[str, Any]:
    """Offline-safe stat clamping matching mod_sandbox.clamp_mod_entry."""
    if not isinstance(raw, dict):
        raise ValueError("stats must be a JSON object")

    result = dict(_MOD_DEFAULTS)
    if "enabled" in raw and raw["enabled"] is not None:
        result["enabled"] = bool(raw["enabled"])

    for key, (lo, hi) in _FLOAT_CLAMPS.items():
        if key in raw and raw[key] is not None:
            val = raw[key]
            if isinstance(val, bool):
                raise ValueError(f"Invalid float for {key}: {val!r}")
            num = float(val)
            if not math.isfinite(num):
                raise ValueError(f"Non-finite value for {key}: {val!r}")
            result[key] = round(max(lo, min(hi, num)), 4)

    for key, (lo, hi) in _INT_CLAMPS.items():
        if key in raw and raw[key] is not None:
            val = raw[key]
            if isinstance(val, bool):
                raise ValueError(f"Invalid int for {key}: {val!r}")
            if isinstance(val, float):
                if not math.isfinite(val):
                    raise ValueError(f"Non-finite value for {key}: {val!r}")
                num_i = int(round(val))
            else:
                num_i = int(val)
            result[key] = max(lo, min(hi, num_i))

    if "note" in raw and raw["note"] is not None:
        result["note"] = str(raw["note"])[:500]
    return result


def _clamp_via_mod_sandbox(raw: dict[str, Any]) -> dict[str, Any]:
    """Use mod_sandbox.clamp_mod_entry when already loaded or gamedata tables exist."""
    import sys

    if "openbachelors.admin.mod_sandbox" in sys.modules or CHARACTER_TABLE in const_json_loader:
        try:
            from .mod_sandbox import clamp_mod_entry

            return clamp_mod_entry(raw)
        except Exception:
            pass
    return _clamp_stats(raw)


def validate_custom_char_pack(data: dict[str, Any]) -> dict[str, Any]:
    """Validate and normalize an akchar/v1 custom operator profile."""
    if not isinstance(data, dict):
        raise ValueError("Custom char payload must be a JSON object")
    if str(data.get("schema") or "").strip() != "akchar/v1":
        raise ValueError("Custom char schema must be 'akchar/v1'")

    profile_id = _validate_slug(data.get("id"), "profile id")
    custom_name = str(data.get("custom_name") or data.get("name") or "").strip()
    if not custom_name:
        raise ValueError("custom_name is required")
    title = str(data.get("title") or "").strip()
    desc = str(data.get("desc") or "").strip()

    base_char_id = str(data.get("base_char_id") or "").strip()
    if not _is_char_id(base_char_id):
        raise ValueError(f"Invalid base_char_id: {base_char_id!r}")

    illust_png = str(data.get("illust_png") or "").strip()
    if illust_png:
        if ".." in illust_png or "/" in illust_png or "\\" in illust_png or "\x00" in illust_png:
            raise ValueError(f"Invalid illust_png filename: {illust_png!r}")
        if not _SAFE_PNG_RE.fullmatch(illust_png):
            raise ValueError(f"illust_png must match ^[A-Za-z0-9_.-]+\\.png$: {illust_png!r}")

    raw_skills = data.get("grafted_skills") or []
    if not isinstance(raw_skills, list):
        raise ValueError("grafted_skills must be a list")
    grafted_skills: list[str] = []
    for idx, entry in enumerate(raw_skills):
        if isinstance(entry, str):
            sid = entry.strip()
        elif isinstance(entry, dict):
            raw_sid = entry.get("skill_id") if "skill_id" in entry else entry.get("skillId")
            if not isinstance(raw_sid, str) or not raw_sid.strip():
                raise ValueError(
                    f"grafted_skills[{idx}] dict must contain non-empty string 'skill_id'"
                )
            sid = raw_sid.strip()
        else:
            raise ValueError(
                f"grafted_skills[{idx}] must be a skill_id string or dict with 'skill_id'"
            )
        if sid:
            grafted_skills.append(sid)
    if len(grafted_skills) > 3:
        raise ValueError("grafted_skills supports at most 3 skills")

    raw_stats = data.get("stats") if data.get("stats") is not None else {}
    stats = _clamp_via_mod_sandbox(raw_stats)

    return {
        "schema": "akchar/v1",
        "id": profile_id,
        "custom_name": custom_name,
        "title": title,
        "desc": desc,
        "base_char_id": base_char_id,
        "illust_png": illust_png,
        "grafted_skills": grafted_skills,
        "stats": stats,
        "builtin": bool(data.get("builtin", False)),
        "updated_at": int(data.get("updated_at") or int(time.time())),
    }


# ---------------------------------------------------------------------------
# Built-in Prototypes
# ---------------------------------------------------------------------------

_BUILTIN_CHARS_CACHE: dict[str, dict[str, Any]] | None = None


def _build_builtin_chars() -> dict[str, dict[str, Any]]:
    global _BUILTIN_CHARS_CACHE
    if _BUILTIN_CHARS_CACHE is not None:
        return _BUILTIN_CHARS_CACHE

    raw_builtins = [
        {
            "schema": "akchar/v1",
            "id": "overdrive_ironhide",
            "custom_name": "超载铁皮 Mk.II",
            "title": "特殊改装机体",
            "desc": "以“暴躁铁皮”为基底的超载原型，绑定默认占位立绘并强化攻防与回转。",
            "base_char_id": "char_618_acrbot",
            "illust_png": "_placeholder.png",
            "grafted_skills": ["skchr_acrbot_1"],
            "stats": {
                "enabled": True,
                "hp_mult": 2.5,
                "atk_mult": 3.0,
                "def_mult": 2.0,
                "res_add": 20.0,
                "cost_delta": -5,
                "block_add": 1,
                "atk_speed_add": 100.0,
                "respawn_mult": 0.5,
                "sp_cost_mult": 0.4,
                "init_sp_add": 20,
                "note": "builtin:overdrive_ironhide",
            },
            "builtin": True,
        },
        {
            "schema": "akchar/v1",
            "id": "apex_touch_ex",
            "custom_name": "绝境医师·Touch EX",
            "title": "极限战地医疗",
            "desc": "以 Touch 为基底的高速医疗原型，装配全套三技能与极速回转参数。",
            "base_char_id": "char_613_acmedc",
            "illust_png": "",
            "grafted_skills": [
                "skchr_acmedc_1",
                "skchr_acmedc_2",
                "skchr_acmedc_3",
            ],
            "stats": {
                "enabled": True,
                "hp_mult": 2.0,
                "atk_mult": 2.5,
                "def_mult": 1.5,
                "res_add": 15.0,
                "cost_delta": -4,
                "block_add": 0,
                "atk_speed_add": 150.0,
                "respawn_mult": 0.5,
                "sp_cost_mult": 0.35,
                "init_sp_add": 15,
                "note": "builtin:apex_touch_ex",
            },
            "builtin": True,
        },
    ]

    _BUILTIN_CHARS_CACHE = {
        c["id"]: validate_custom_char_pack(c) for c in raw_builtins
    }
    return _BUILTIN_CHARS_CACHE


# ---------------------------------------------------------------------------
# Skill Search
# ---------------------------------------------------------------------------


def search_studio_skills(q: str = "", limit: int = 50) -> dict[str, Any]:
    """Search SKILL_TABLE and enrich owner operator metadata from CHARACTER_TABLE."""
    safe_limit = max(1, min(int(limit or 50), 200))
    q_norm = str(q or "").strip().lower()

    if SKILL_TABLE not in const_json_loader:
        return {"ok": True, "total": 0, "skills": []}

    skill_owner: dict[str, tuple[str, str]] = {}
    if CHARACTER_TABLE in const_json_loader:
        ct = const_json_loader[CHARACTER_TABLE]
        for cid, entry in ct:
            if not _is_char_id(cid):
                continue
            cname = str(entry["name"] if "name" in entry and entry["name"] else cid)
            skills_list = entry["skills"].copy() if "skills" in entry else []
            for sk_ref in skills_list:
                if isinstance(sk_ref, dict):
                    sid = str(sk_ref.get("skillId") or "").strip()
                    if sid and sid not in skill_owner:
                        skill_owner[sid] = (cid, cname)

    st = const_json_loader[SKILL_TABLE]
    matches: list[dict[str, Any]] = []
    for sid, sk_raw in st:
        sk_obj = sk_raw.copy() if hasattr(sk_raw, "copy") else sk_raw
        if not isinstance(sk_obj, dict):
            continue
        levels = sk_obj.get("levels") or []
        max_lvl = levels[-1] if levels and isinstance(levels[-1], dict) else {}
        sp_data = max_lvl.get("spData") or {}
        name = str(max_lvl.get("name") or sid)
        owner_cid, owner_name = skill_owner.get(str(sid), ("", ""))

        if q_norm:
            hay = f"{sid} {name} {owner_cid} {owner_name}".lower()
            if q_norm not in hay:
                continue

        matches.append(
            {
                "skill_id": str(sid),
                "name": name,
                "owner_char_id": owner_cid,
                "owner_name": owner_name,
                "sp_cost": int(sp_data.get("spCost") or 0),
                "init_sp": int(sp_data.get("initSp") or 0),
                "duration": float(max_lvl.get("duration") or 0.0),
            }
        )

    matches.sort(key=lambda item: (0 if item["owner_char_id"] else 1, item["skill_id"]))
    return {"ok": True, "total": len(matches), "skills": matches[:safe_limit]}


# ---------------------------------------------------------------------------
# Persistence & CRUD
# ---------------------------------------------------------------------------


def _char_file(profile_id: str) -> Path:
    safe_id = _validate_slug(profile_id, "profile id")
    return STUDIO_CHARS_DIR / f"{safe_id}.akchar.json"


def _load_user_chars() -> list[dict[str, Any]]:
    customs: list[dict[str, Any]] = []
    if STUDIO_CHARS_DIR.is_dir():
        for fp in sorted(STUDIO_CHARS_DIR.glob("*.akchar.json")):
            try:
                with open(fp, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict) and data.get("id") not in BUILTIN_CHAR_IDS:
                    data["builtin"] = False
                    customs.append(data)
            except Exception:
                continue
    return customs


def list_custom_chars() -> dict[str, Any]:
    """List built-in custom char prototypes followed by user-saved profiles."""
    builtins = [deepcopy(c) for c in _build_builtin_chars().values()]
    customs = _load_user_chars()
    return {"ok": True, "chars": builtins + customs}


def get_custom_char(profile_id: str) -> dict[str, Any]:
    """Fetch a single built-in or user custom char profile."""
    safe_id = _validate_slug(profile_id, "profile id")
    builtins = _build_builtin_chars()
    if safe_id in builtins:
        return deepcopy(builtins[safe_id])
    fp = _char_file(safe_id)
    if not fp.is_file():
        raise KeyError(f"Custom char profile not found: {safe_id}")
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (json.JSONDecodeError, OSError) as exc:
        raise ValueError(f"Corrupt custom char JSON for {safe_id}: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError(f"Corrupt custom char payload for {safe_id}")
    data["builtin"] = False
    return data


def save_custom_char(data: dict[str, Any]) -> dict[str, Any]:
    """Validate and save a custom char profile (rejecting built-in overwrites)."""
    if not isinstance(data, dict):
        raise ValueError("Custom char payload must be a JSON object")
    raw_id = str(data.get("id") or "").strip()
    if raw_id:
        safe_check = _validate_slug(raw_id, "profile id")
        if safe_check in BUILTIN_CHAR_IDS:
            raise ValueError(f"Cannot overwrite built-in custom char: {safe_check}")

    payload = dict(data)
    payload.setdefault("schema", "akchar/v1")
    normalized = validate_custom_char_pack(payload)
    if normalized["id"] in BUILTIN_CHAR_IDS:
        raise ValueError(f"Cannot overwrite built-in custom char: {normalized['id']}")

    if CHARACTER_TABLE in const_json_loader:
        ct = const_json_loader[CHARACTER_TABLE]
        if normalized["base_char_id"] not in ct:
            raise ValueError(f"Unknown base_char_id: {normalized['base_char_id']}")

    if SKILL_TABLE in const_json_loader and normalized["grafted_skills"]:
        st = const_json_loader[SKILL_TABLE]
        missing = [sid for sid in normalized["grafted_skills"] if sid not in st]
        if missing:
            raise ValueError(f"Unknown grafted_skills: {missing}")

    normalized["builtin"] = False
    normalized["updated_at"] = int(time.time())
    _atomic_write_json(_char_file(normalized["id"]), normalized)
    return normalized


def delete_custom_char(profile_id: str) -> dict[str, Any]:
    """Delete a user custom char profile (rejecting built-in deletion)."""
    safe_id = _validate_slug(profile_id, "profile id")
    if safe_id in BUILTIN_CHAR_IDS:
        raise ValueError(f"Cannot delete built-in custom char: {safe_id}")
    fp = _char_file(safe_id)
    if not fp.is_file():
        raise KeyError(f"Custom char profile not found: {safe_id}")
    fp.unlink(missing_ok=True)
    return {"ok": True, "deleted": safe_id}


def get_custom_char_name_map() -> dict[str, str]:
    """Return {base_char_id: custom_name}, with user profiles overriding built-ins."""
    mapping: dict[str, str] = {}
    for prof in _build_builtin_chars().values():
        cid = str(prof.get("base_char_id") or "").strip()
        cname = str(prof.get("custom_name") or "").strip()
        if cid and cname:
            mapping[cid] = cname
    for prof in _load_user_chars():
        cid = str(prof.get("base_char_id") or "").strip()
        cname = str(prof.get("custom_name") or "").strip()
        if cid and cname:
            mapping[cid] = cname
    return mapping


# ---------------------------------------------------------------------------
# Application (mods + illust + box + rlv2)
# ---------------------------------------------------------------------------


def _build_grafted_skills_list(skill_ids: list[str]) -> list[dict[str, Any]]:
    return [
        {
            "skillId": str(sid),
            "unlock": 1,
            "state": 0,
            "specializeLevel": 3,
            "completeUpgradeTime": -1,
        }
        for sid in skill_ids
        if str(sid).strip()
    ]


def _get_max_evolve_and_level(char_id: str) -> tuple[int, int]:
    try:
        if CHARACTER_TABLE in const_json_loader:
            ct = const_json_loader[CHARACTER_TABLE]
            if char_id in ct:
                phases = ct[char_id]["phases"].copy()
                if phases:
                    return max(0, len(phases) - 1), int(phases[-1].get("maxLevel") or 1)
    except Exception:
        pass
    return 2, 90


def _find_troop_char_by_char_id(
    troop_chars: Any, char_id: str
) -> tuple[str | None, dict[str, Any] | None]:
    """Locate (inst_key, char_dict_copy) in troop.chars by charId rather than assuming instId == char_num."""
    chars_plain = troop_chars.copy() if hasattr(troop_chars, "copy") else troop_chars
    if not isinstance(chars_plain, dict):
        return None, None
    try:
        fast_key = str(_get_char_num_id(char_id))
    except Exception:
        fast_key = ""
    if fast_key and fast_key in chars_plain:
        cand = chars_plain[fast_key]
        if isinstance(cand, dict) and str(cand.get("charId") or "") == char_id:
            return fast_key, deepcopy(cand)
    for k, cand in chars_plain.items():
        if isinstance(cand, dict) and str(cand.get("charId") or "") == char_id:
            return str(k), deepcopy(cand)
    return None, None


def _alloc_next_troop_inst_id(player_data: Any) -> int:
    """Allocate a collision-free troop.chars instId above both existing keys and curCharInstId."""
    troop = player_data["troop"]
    chars_plain = troop["chars"].copy() if hasattr(troop["chars"], "copy") else troop["chars"]
    existing_keys = set(chars_plain.keys()) if isinstance(chars_plain, dict) else set()
    max_existing = max((int(k) for k in existing_keys if str(k).isdigit()), default=0)
    cur_inst = 0
    if "curCharInstId" in troop:
        try:
            cur_inst = int(troop["curCharInstId"] or 0)
        except (TypeError, ValueError):
            cur_inst = 0
    new_inst = max(max_existing, cur_inst) + 1
    while str(new_inst) in existing_keys:
        new_inst += 1
    return new_inst


def apply_custom_char(
    profile_id: str,
    player_data: Any = None,
    sync_mods: bool = True,
    bind_illust: bool = True,
    inject_box: bool = True,
    inject_rlv2: bool = False,
) -> dict[str, Any]:
    """Apply a custom char profile across operator mods, illust overrides, box, and rlv2."""
    profile = get_custom_char(profile_id)
    base_char_id = profile["base_char_id"]
    illust_png = str(profile.get("illust_png") or "").strip()
    grafted_skills = list(profile.get("grafted_skills") or [])
    stats = dict(profile.get("stats") or {})

    # Pre-validate rlv2 injection precondition before mutating mods or illust config
    if inject_rlv2 and not inject_box and player_data is not None:
        cur_check = player_data["rlv2"]["current"]
        game_check = cur_check["game"] if cur_check is not None and "game" in cur_check else None
        game_check_dict = game_check.copy() if hasattr(game_check, "copy") else (game_check or {})
        if isinstance(game_check_dict, dict) and game_check_dict:
            found_key, _ = _find_troop_char_by_char_id(
                player_data["troop"]["chars"], base_char_id
            )
            if found_key is None:
                raise ValueError(
                    f"Operator {base_char_id} is not owned in player box; enable inject_box before inject_rlv2"
                )

    mod_result: dict[str, Any] | None = None
    if sync_mods:
        from . import mod_sandbox

        overrides = dict(stats)
        if not overrides.get("note"):
            overrides["note"] = f"studio:{profile['id']}"
        mod_result = mod_sandbox.upsert_operator_mod(base_char_id, overrides=overrides)

    illust_bound = False
    illust_targets: list[str] = []
    if bind_illust and illust_png:
        from . import slots_and_illusts

        png_path = slots_and_illusts.CUSTOM_ILLUSTS_DIR / illust_png
        if png_path.is_file():
            cfg = slots_and_illusts._load_illust_config()
            overrides_map = dict(cfg.get("overrides") or {})
            t1 = f"illust_{base_char_id}_1"
            t2 = f"illust_{base_char_id}_2"
            overrides_map[t1] = illust_png
            overrides_map[t2] = illust_png
            slots_and_illusts.update_illust_config(
                {"overrides": overrides_map, "trigger_reload": True}
            )
            illust_bound = True
            illust_targets = [t1, t2]

    box_injected = False
    if inject_box and player_data is not None:
        troop_chars = player_data["troop"]["chars"]
        max_ev, max_lvl = _get_max_evolve_and_level(base_char_id)

        found_key, found_obj = _find_troop_char_by_char_id(troop_chars, base_char_id)
        if found_key is not None and found_obj is not None:
            char_key = found_key
            char_obj = found_obj
        else:
            new_inst_id = _alloc_next_troop_inst_id(player_data)
            char_key = str(new_inst_id)
            # Copy an existing operator entry as template if absent from box.
            sample_obj: dict[str, Any] | None = None
            for _, candidate in (
                troop_chars.items() if isinstance(troop_chars, dict) else troop_chars
            ):
                cand_copy = candidate.copy() if hasattr(candidate, "copy") else candidate
                if isinstance(cand_copy, dict):
                    sample_obj = deepcopy(cand_copy)
                    break
            char_obj = sample_obj or {
                "instId": new_inst_id,
                "charId": base_char_id,
                "favorPoint": 25570,
                "potentialRank": 5,
                "mainSkillLvl": 7,
                "skin": f"{base_char_id}#1",
                "level": max_lvl,
                "exp": 0,
                "evolvePhase": max_ev,
                "defaultSkillIndex": 0,
                "gainTime": int(time.time()),
                "skills": [],
                "voiceLan": "CN_MANDARIN",
                "currentEquip": None,
                "equip": {},
                "starMark": 0,
            }
            char_obj["instId"] = new_inst_id
            char_obj["charId"] = base_char_id
            char_obj["skin"] = f"{base_char_id}#{'2' if max_ev >= 2 else '1'}"
            char_obj["currentEquip"] = None
            char_obj["equip"] = {}
            player_data["troop"]["curCharInstId"] = new_inst_id + 1

        char_obj["evolvePhase"] = max_ev
        char_obj["level"] = max_lvl
        char_obj["exp"] = 0
        char_obj["mainSkillLvl"] = 7
        char_obj["potentialRank"] = 5
        if grafted_skills:
            grafted_list = _build_grafted_skills_list(grafted_skills)
            char_obj["skills"] = grafted_list
            char_obj["defaultSkillIndex"] = 0
            if isinstance(char_obj.get("tmpl"), dict) and char_obj.get("currentTmpl") in char_obj["tmpl"]:
                char_obj["tmpl"][char_obj["currentTmpl"]]["skills"] = deepcopy(grafted_list)
                char_obj["tmpl"][char_obj["currentTmpl"]]["defaultSkillIndex"] = 0
        troop_chars[char_key] = char_obj
        box_injected = True

    rlv2_injected = False
    rlv2_inst_id: str | None = None
    if inject_rlv2 and player_data is not None:
        cur = player_data["rlv2"]["current"]
        game = cur["game"] if cur is not None and "game" in cur else None
        game_dict = game.copy() if hasattr(game, "copy") else (game or {})
        if isinstance(game_dict, dict) and game_dict:
            from ..bp.bp_rlv2 import build_special_rlv2_char_obj

            found_key, _ = _find_troop_char_by_char_id(
                player_data["troop"]["chars"], base_char_id
            )
            if found_key is None:
                raise ValueError(
                    f"Operator {base_char_id} is not owned in player box; enable inject_box before inject_rlv2"
                )

            troop = cur["troop"]
            raw_chars = troop["chars"]
            chars_dict = deepcopy(raw_chars.copy() if hasattr(raw_chars, "copy") else raw_chars)
            if not isinstance(chars_dict, dict):
                chars_dict = {}
            inst_num = 1
            while str(inst_num) in chars_dict:
                inst_num += 1
            inst_id = str(inst_num)
            rlv2_char = build_special_rlv2_char_obj(
                player_data, base_char_id, inst_id, free=True
            )
            if grafted_skills:
                rlv2_char["skills"] = _build_grafted_skills_list(grafted_skills)
                rlv2_char["defaultSkillIndex"] = 0
            chars_dict[inst_id] = rlv2_char
            replace_overlay_dict(troop, "chars", chars_dict)
            rlv2_injected = True
            rlv2_inst_id = inst_id

    return {
        "ok": True,
        "profile_id": profile["id"],
        "base_char_id": base_char_id,
        "custom_name": profile["custom_name"],
        "mod_result": mod_result,
        "illust_bound": illust_bound,
        "illust_targets": illust_targets,
        "box_injected": box_injected,
        "rlv2_injected": rlv2_injected,
        "rlv2_inst_id": rlv2_inst_id,
    }
