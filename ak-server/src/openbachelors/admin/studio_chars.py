"""Studio S3: Custom operator profiles (.akchar.json), skill search, and application."""

from __future__ import annotations

from copy import deepcopy
import json
import math
from pathlib import Path
import re
import time
from typing import Any

from ..const.filepath import (
    CHARACTER_TABLE,
    CHARWORD_TABLE,
    CHAR_PATCH_TABLE,
    RES_EXCEL_DIRPATH,
    SKIN_TABLE,
    UNIEQUIP_TABLE,
)
from ..util.const_json_loader import const_json_loader
from .snapshots import _atomic_write_json, is_rlv2_active, replace_overlay_dict

STUDIO_CHARS_DIR = Path("save/studio/custom_chars")
SKILL_TABLE = RES_EXCEL_DIRPATH + "skill_table.json"

BUILTIN_CHAR_IDS: tuple[str, ...] = (
    "overdrive_ironhide",
    "apex_touch_ex",
)

_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
_SAFE_PNG_RE = re.compile(r"^[A-Za-z0-9_.-]+\.png$")
_SAFE_SKILL_ID_RE = re.compile(r"^[A-Za-z0-9_.\[\]-]{2,80}$")

_DEFAULT_BASE_STATS: dict[str, Any] = {
    "max_hp": 2200,
    "atk": 750,
    "def": 350,
    "magic_res": 10.0,
    "cost": 18,
    "block_cnt": 2,
    "attack_speed": 100.0,
    "base_attack_time": 1.2,
    "respawn_time": 70,
}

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


def _parse_skill_entries(
    raw_skills: Any,
    *,
    field_name: str = "grafted_skills",
) -> tuple[list[str], list[str]]:
    """Parse skill ID entries (str or {skill_id/skillId}) and report malformed entries."""
    if not isinstance(raw_skills, list):
        return [], [f"{field_name} must be a list"]
    skill_ids: list[str] = []
    errors: list[str] = []
    for idx, entry in enumerate(raw_skills):
        if isinstance(entry, str):
            sid = entry.strip()
            if not sid:
                errors.append(f"{field_name}[{idx}] must be a non-empty skill_id string")
                continue
        elif isinstance(entry, dict):
            raw_sid = entry.get("skill_id") if "skill_id" in entry else entry.get("skillId")
            if not isinstance(raw_sid, str) or not raw_sid.strip():
                errors.append(
                    f"{field_name}[{idx}] dict must contain non-empty string 'skill_id'"
                )
                continue
            sid = raw_sid.strip()
        else:
            errors.append(
                f"{field_name}[{idx}] must be a skill_id string or dict with 'skill_id'"
            )
            continue
        skill_ids.append(sid)
    return skill_ids, errors


def validate_custom_char_catalog_refs(profile: dict[str, Any]) -> list[str]:
    """Validate base_char_id and grafted_skills against loaded game catalog tables."""
    errors: list[str] = []
    base_char_id = str(profile.get("base_char_id") or "").strip()
    if CHARACTER_TABLE in const_json_loader:
        ct = const_json_loader[CHARACTER_TABLE]
        if base_char_id not in ct:
            errors.append(f"Unknown base_char_id: {base_char_id}")
    grafted_skills = list(profile.get("grafted_skills") or [])
    if SKILL_TABLE in const_json_loader and grafted_skills:
        st = const_json_loader[SKILL_TABLE]
        missing = [sid for sid in grafted_skills if sid not in st]
        if missing:
            errors.append(f"Unknown grafted_skills: {missing}")
    return errors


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

    raw_skills = data.get("grafted_skills")
    if raw_skills is None:
        raw_skills = []
    grafted_skills, skill_errors = _parse_skill_entries(raw_skills, field_name="grafted_skills")
    if skill_errors:
        raise ValueError(skill_errors[0])
    for sid in grafted_skills:
        if ".." in sid or not _SAFE_SKILL_ID_RE.fullmatch(sid):
            raise ValueError(f"Invalid grafted skill id: {sid!r}")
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

    ref_errors = validate_custom_char_catalog_refs(normalized)
    if ref_errors:
        raise ValueError("; ".join(ref_errors))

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


def _build_fresh_box_char_obj(
    char_id: str,
    inst_id: int,
    max_ev: int,
    max_lvl: int,
) -> dict[str, Any]:
    """Construct a box operator entry strictly from its own character catalog template."""
    skin_id = f"{char_id}#{'2' if max_ev >= 2 else '1'}"
    voice_lan = "CN_MANDARIN"
    skills: list[dict[str, Any]] = []
    equips: dict[str, dict[str, int]] = {}
    current_equip: str | None = None
    char_obj: dict[str, Any] = {
        "instId": inst_id,
        "charId": char_id,
        "favorPoint": 25570,
        "potentialRank": 5,
        "mainSkillLvl": 7,
        "skin": skin_id,
        "level": max_lvl,
        "exp": 0,
        "evolvePhase": max_ev,
        "defaultSkillIndex": -1,
        "gainTime": int(time.time()),
        "skills": [],
        "voiceLan": voice_lan,
        "currentEquip": None,
        "equip": {},
        "starMark": 0,
    }

    if CHARACTER_TABLE not in const_json_loader:
        return char_obj
    ct = const_json_loader[CHARACTER_TABLE]
    if char_id not in ct:
        return char_obj

    c_def = ct[char_id].copy() if hasattr(ct[char_id], "copy") else ct[char_id]
    if not isinstance(c_def, dict):
        return char_obj

    skin_table = (
        const_json_loader[SKIN_TABLE].copy() if SKIN_TABLE in const_json_loader else {}
    )
    evolve_map = (skin_table.get("buildinEvolveMap") or {}).get(char_id) or {}
    if isinstance(evolve_map, dict) and evolve_map:
        picked_skin = evolve_map.get(str(max_ev)) or evolve_map.get("0")
        if not picked_skin:
            picked_skin = next((str(v) for v in evolve_map.values() if v), None)
        if picked_skin:
            skin_id = str(picked_skin)

    if CHARWORD_TABLE in const_json_loader:
        cw = const_json_loader[CHARWORD_TABLE].copy()
        default_voice = (cw.get("charDefaultTypeDict") or {}).get(char_id)
        if default_voice:
            voice_lan = str(default_voice)

    for s in c_def.get("skills") or []:
        if not isinstance(s, dict) or not s.get("skillId"):
            continue
        skills.append(
            {
                "skillId": str(s["skillId"]),
                "unlock": 1,
                "state": 0,
                "specializeLevel": 3,
                "completeUpgradeTime": -1,
            }
        )

    char_equip_map: dict[str, Any] = {}
    if UNIEQUIP_TABLE in const_json_loader:
        ut = const_json_loader[UNIEQUIP_TABLE].copy()
        char_equip_map = ut.get("charEquip") or {}
        if char_id in char_equip_map:
            for eq_id in char_equip_map[char_id]:
                equips[str(eq_id)] = {"hide": 0, "locked": 0, "level": 0}
                if str(eq_id).startswith("uniequip_001_") and current_equip is None:
                    current_equip = str(eq_id)

    char_obj["skin"] = skin_id
    char_obj["voiceLan"] = voice_lan
    char_obj["skills"] = skills
    char_obj["defaultSkillIndex"] = 0 if skills else -1
    char_obj["equip"] = equips
    char_obj["currentEquip"] = current_equip

    if CHAR_PATCH_TABLE in const_json_loader:
        patch_table = const_json_loader[CHAR_PATCH_TABLE].copy()
        patch_infos = patch_table.get("infos") or {}
        if char_id in patch_infos:
            patch_chars = patch_table.get("patchChars") or {}
            buildin_patch_map = (skin_table.get("buildinPatchMap") or {}).get(char_id) or {}
            tmpl: dict[str, Any] = {
                char_id: {
                    "skinId": char_obj["skin"],
                    "defaultSkillIndex": char_obj["defaultSkillIndex"],
                    "skills": deepcopy(char_obj["skills"]),
                    "currentEquip": char_obj["currentEquip"],
                    "equip": deepcopy(char_obj["equip"]),
                }
            }
            for tmpl_id in patch_infos[char_id].get("tmplIds") or []:
                if tmpl_id == char_id or tmpl_id not in patch_chars:
                    continue
                t_skills = [
                    {
                        "skillId": str(s["skillId"]),
                        "unlock": 1,
                        "state": 0,
                        "specializeLevel": 3,
                        "completeUpgradeTime": -1,
                    }
                    for s in (patch_chars[tmpl_id].get("skills") or [])
                    if isinstance(s, dict) and s.get("skillId")
                ]
                t_equips = {
                    str(eq_id): {"hide": 0, "locked": 0, "level": 0}
                    for eq_id in char_equip_map.get(tmpl_id, [])
                }
                tmpl[tmpl_id] = {
                    "skinId": buildin_patch_map.get(tmpl_id),
                    "defaultSkillIndex": 0 if t_skills else -1,
                    "skills": t_skills,
                    "currentEquip": None,
                    "equip": t_equips,
                }
            char_obj["currentTmpl"] = char_id
            char_obj["tmpl"] = tmpl
            char_obj["skin"] = None
            char_obj["defaultSkillIndex"] = -1
            char_obj["skills"] = []
            char_obj["currentEquip"] = None
            char_obj["equip"] = {}

    return char_obj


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
    ref_errors = validate_custom_char_catalog_refs(profile)
    if ref_errors:
        raise ValueError("; ".join(ref_errors))
    base_char_id = profile["base_char_id"]
    illust_png = str(profile.get("illust_png") or "").strip()
    grafted_skills = list(profile.get("grafted_skills") or [])
    stats = dict(profile.get("stats") or {})

    # Pre-validate rlv2 injection precondition before mutating mods or illust config
    if inject_rlv2 and not inject_box and player_data is not None:
        cur_check = player_data["rlv2"]["current"]
        cur_check_plain = cur_check.copy() if hasattr(cur_check, "copy") else cur_check
        if is_rlv2_active(cur_check_plain):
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
            char_obj = _build_fresh_box_char_obj(base_char_id, new_inst_id, max_ev, max_lvl)
            player_data["troop"]["curCharInstId"] = new_inst_id + 1

        char_obj["evolvePhase"] = max_ev
        char_obj["level"] = max_lvl
        char_obj["exp"] = 0
        char_obj["mainSkillLvl"] = 7
        char_obj["potentialRank"] = 5
        if grafted_skills:
            grafted_list = _build_grafted_skills_list(grafted_skills)
            if isinstance(char_obj.get("tmpl"), dict) and char_obj.get("currentTmpl") in char_obj["tmpl"]:
                char_obj["tmpl"][char_obj["currentTmpl"]]["skills"] = deepcopy(grafted_list)
                char_obj["tmpl"][char_obj["currentTmpl"]]["defaultSkillIndex"] = 0
            else:
                char_obj["skills"] = grafted_list
                char_obj["defaultSkillIndex"] = 0
        troop_chars[char_key] = char_obj
        box_injected = True

    rlv2_injected = False
    rlv2_inst_id: str | None = None
    if inject_rlv2 and player_data is not None:
        cur = player_data["rlv2"]["current"]
        cur_plain = cur.copy() if hasattr(cur, "copy") else cur
        if is_rlv2_active(cur_plain):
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


# ---------------------------------------------------------------------------
# Custom Operator Skill/Stat Combo Validator
# ---------------------------------------------------------------------------


def _load_base_char_stats_safe(
    base_char_id: str,
) -> tuple[dict[str, Any], bool | None]:
    """Load E2-max base stats from CHARACTER_TABLE with safe offline fallback.

    Returns (stats_dict, exists_in_table_or_None_if_offline).
    """
    fallback = dict(_DEFAULT_BASE_STATS)
    try:
        if CHARACTER_TABLE not in const_json_loader:
            return fallback, None
        ct = const_json_loader[CHARACTER_TABLE]
        if base_char_id not in ct:
            return fallback, False
        entry = ct[base_char_id]
        phases = entry["phases"].copy() if "phases" in entry else []
        if not isinstance(phases, list) or not phases:
            return fallback, True
        last_phase = phases[-1] if isinstance(phases[-1], dict) else {}
        frames = last_phase.get("attributesKeyFrames") or []
        attr_data = (
            frames[-1].get("data")
            if isinstance(frames, list) and frames and isinstance(frames[-1], dict)
            else {}
        )
        if not isinstance(attr_data, dict):
            return fallback, True
        return (
            {
                "max_hp": int(
                    attr_data["maxHp"]
                    if attr_data.get("maxHp") is not None
                    else fallback["max_hp"]
                ),
                "atk": int(
                    attr_data["atk"]
                    if attr_data.get("atk") is not None
                    else fallback["atk"]
                ),
                "def": int(
                    attr_data["def"]
                    if attr_data.get("def") is not None
                    else fallback["def"]
                ),
                "magic_res": float(
                    attr_data.get("magicResistance")
                    if attr_data.get("magicResistance") is not None
                    else fallback["magic_res"]
                ),
                "cost": int(
                    attr_data.get("cost")
                    if attr_data.get("cost") is not None
                    else fallback["cost"]
                ),
                "block_cnt": int(
                    attr_data.get("blockCnt")
                    if attr_data.get("blockCnt") is not None
                    else fallback["block_cnt"]
                ),
                "attack_speed": float(
                    attr_data.get("attackSpeed")
                    if attr_data.get("attackSpeed") is not None
                    else fallback["attack_speed"]
                ),
                "base_attack_time": float(
                    attr_data.get("baseAttackTime")
                    if attr_data.get("baseAttackTime") is not None
                    else fallback["base_attack_time"]
                ),
                "respawn_time": int(
                    attr_data.get("respawnTime")
                    if attr_data.get("respawnTime") is not None
                    else fallback["respawn_time"]
                ),
            },
            True,
        )
    except Exception:
        return fallback, None


_MAX_COMBO_MULT = 1e6
_MAX_COMBO_ABS = 1e9


def _parse_combo_num(
    raw: Any,
    label: str,
    errors: list[str],
    *,
    max_abs: float = _MAX_COMBO_ABS,
) -> float | None:
    if isinstance(raw, bool):
        errors.append(f"参数 {label} 必须为数值")
        return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        errors.append(f"参数 {label} 必须为有效数值")
        return None
    if not math.isfinite(val):
        errors.append(f"参数 {label} 不能为 NaN 或无穷大")
        return None
    if abs(val) > max_abs:
        errors.append(f"参数 {label} 超出安全数值上限 ({max_abs:g})")
        return None
    return val


def _safe_combo_int(val: float, label: str, errors: list[str]) -> int | None:
    if not math.isfinite(val) or abs(val) > 1e12:
        errors.append(f"计算结果 {label} 溢出安全整数范围")
        return None
    return int(round(val))


def _safe_combo_float(val: float, digits: int, label: str, errors: list[str]) -> float | None:
    if not math.isfinite(val) or abs(val) > 1e12:
        errors.append(f"计算结果 {label} 溢出安全数值范围")
        return None
    return round(val, digits)


def validate_custom_char_combo(payload: dict[str, Any]) -> dict[str, Any]:
    """Validate a custom operator skill/stat/talent combination and score balance."""
    if not isinstance(payload, dict):
        raise ValueError("Combo payload must be a JSON object")

    errors: list[str] = []
    warnings: list[str] = []

    base_char_id = str(payload.get("base_char_id") or "").strip()
    if not base_char_id or not _is_char_id(base_char_id):
        errors.append(
            f"无效的基底干员 ID: {base_char_id!r}（应符合 char_<数字>_<代号> 格式）"
        )
        base_stats = dict(_DEFAULT_BASE_STATS)
    else:
        base_stats, exists = _load_base_char_stats_safe(base_char_id)
        if exists is False:
            errors.append(f"基底干员未在干员表中找到: {base_char_id}")

    effective: dict[str, Any] = dict(base_stats)
    sp_cost_mult = 1.0
    init_sp_add = 0

    raw_stats = payload.get("stats")
    if raw_stats is not None and not isinstance(raw_stats, dict):
        errors.append("stats 必须为 JSON 对象")
        raw_stats = {}
    stats_in: dict[str, Any] = raw_stats if isinstance(raw_stats, dict) else {}

    # 1. Apply optional multiplier/delta modifiers (compatible with akchar/v1 stats)
    if "hp_mult" in stats_in and stats_in["hp_mult"] is not None:
        v = _parse_combo_num(stats_in["hp_mult"], "hp_mult", errors, max_abs=_MAX_COMBO_MULT)
        if v is not None:
            if v <= 0:
                errors.append("生命倍率 hp_mult 必须大于 0")
            else:
                res = _safe_combo_int(effective["max_hp"] * v, "max_hp", errors)
                if res is not None:
                    effective["max_hp"] = res
    if "atk_mult" in stats_in and stats_in["atk_mult"] is not None:
        v = _parse_combo_num(stats_in["atk_mult"], "atk_mult", errors, max_abs=_MAX_COMBO_MULT)
        if v is not None:
            if v <= 0:
                errors.append("攻击倍率 atk_mult 必须大于 0")
            else:
                res = _safe_combo_int(effective["atk"] * v, "atk", errors)
                if res is not None:
                    effective["atk"] = res
    if "def_mult" in stats_in and stats_in["def_mult"] is not None:
        v = _parse_combo_num(stats_in["def_mult"], "def_mult", errors, max_abs=_MAX_COMBO_MULT)
        if v is not None:
            if v < 0:
                errors.append("防御倍率 def_mult 不能为负数")
            else:
                res = _safe_combo_int(effective["def"] * v, "def", errors)
                if res is not None:
                    effective["def"] = res
    if "res_add" in stats_in and stats_in["res_add"] is not None:
        v = _parse_combo_num(stats_in["res_add"], "res_add", errors)
        if v is not None:
            res_f = _safe_combo_float(effective["magic_res"] + v, 2, "magic_res", errors)
            if res_f is not None:
                effective["magic_res"] = res_f
    if "cost_delta" in stats_in and stats_in["cost_delta"] is not None:
        v = _parse_combo_num(stats_in["cost_delta"], "cost_delta", errors)
        if v is not None:
            res = _safe_combo_int(effective["cost"] + v, "cost", errors)
            if res is not None:
                effective["cost"] = max(0, res)
    if "block_add" in stats_in and stats_in["block_add"] is not None:
        v = _parse_combo_num(stats_in["block_add"], "block_add", errors)
        if v is not None:
            res = _safe_combo_int(effective["block_cnt"] + v, "block_cnt", errors)
            if res is not None:
                effective["block_cnt"] = res
    if "atk_speed_add" in stats_in and stats_in["atk_speed_add"] is not None:
        v = _parse_combo_num(stats_in["atk_speed_add"], "atk_speed_add", errors)
        if v is not None:
            res_f = _safe_combo_float(effective["attack_speed"] + v, 2, "attack_speed", errors)
            if res_f is not None:
                effective["attack_speed"] = res_f
    if "respawn_mult" in stats_in and stats_in["respawn_mult"] is not None:
        v = _parse_combo_num(stats_in["respawn_mult"], "respawn_mult", errors, max_abs=_MAX_COMBO_MULT)
        if v is not None:
            if v <= 0:
                errors.append("再部署倍率 respawn_mult 必须大于 0")
            else:
                res = _safe_combo_int(effective["respawn_time"] * v, "respawn_time", errors)
                if res is not None:
                    effective["respawn_time"] = res
    if "sp_cost_mult" in stats_in and stats_in["sp_cost_mult"] is not None:
        v = _parse_combo_num(stats_in["sp_cost_mult"], "sp_cost_mult", errors, max_abs=_MAX_COMBO_MULT)
        if v is not None:
            if v <= 0:
                errors.append("技力消耗倍率 sp_cost_mult 必须大于 0")
            else:
                sp_cost_mult = v
    if "init_sp_add" in stats_in and stats_in["init_sp_add"] is not None:
        v = _parse_combo_num(stats_in["init_sp_add"], "init_sp_add", errors)
        if v is not None:
            res = _safe_combo_int(v, "init_sp_add", errors)
            if res is not None:
                init_sp_add = res

    # 2. Apply direct absolute stat overrides
    int_stat_keys = ("max_hp", "atk", "def", "cost", "block_cnt", "respawn_time")
    float_stat_keys = ("magic_res", "attack_speed", "base_attack_time")
    for k in int_stat_keys:
        if k in stats_in and stats_in[k] is not None:
            v = _parse_combo_num(stats_in[k], k, errors)
            if v is not None:
                res = _safe_combo_int(v, k, errors)
                if res is not None:
                    effective[k] = res
    for k in float_stat_keys:
        if k in stats_in and stats_in[k] is not None:
            v = _parse_combo_num(stats_in[k], k, errors)
            if v is not None:
                res_f = _safe_combo_float(v, 4, k, errors)
                if res_f is not None:
                    effective[k] = res_f

    # 3. Stat sanity errors & balance warnings
    if effective["max_hp"] <= 0:
        errors.append("生命上限 max_hp 必须大于 0")
    elif effective["max_hp"] > 20000:
        warnings.append(f"生命上限过高 ({effective['max_hp']} > 20000)，生存数值明显超模")

    if effective["atk"] < 0:
        errors.append("攻击力 atk 不能为负数")
    elif effective["atk"] > 5000:
        warnings.append(f"攻击力过高 ({effective['atk']} > 5000)，存在伤害溢出风险")

    if effective["def"] < 0:
        errors.append("防御力 def 不能为负数")
    elif effective["def"] > 3000:
        warnings.append(f"防御力过高 ({effective['def']} > 3000)，接近物理免疫")

    if effective["magic_res"] < 0:
        errors.append("法术抗性 magic_res 不能为负数")
    elif effective["magic_res"] > 100:
        warnings.append(f"法术抗性超过 100 ({effective['magic_res']})，可能导致法伤计算异常")
    elif effective["magic_res"] >= 80:
        warnings.append(f"法术抗性较高 ({effective['magic_res']} >= 80)，接近法伤免疫")

    if effective["cost"] < 0:
        errors.append("部署费用 cost 不能为负数")
    elif effective["cost"] <= 3:
        warnings.append(f"部署费用极低 ({effective['cost']} <= 3)，前期节奏偏强")

    if effective["block_cnt"] < 0:
        errors.append("阻挡数 block_cnt 不能为负数")
    elif effective["block_cnt"] >= 6:
        warnings.append(f"阻挡数过高 ({effective['block_cnt']} >= 6)")

    if effective["attack_speed"] <= 0:
        errors.append("攻击速度 attack_speed 必须大于 0")
    elif effective["attack_speed"] > 300:
        warnings.append(f"攻击速度过高 ({effective['attack_speed']} > 300)，可能触及帧率收益上限")

    if effective["base_attack_time"] <= 0:
        errors.append("基础攻击间隔 base_attack_time 必须大于 0")
    elif effective["base_attack_time"] < 0.3:
        warnings.append(f"基础攻击间隔极短 ({effective['base_attack_time']}s < 0.3s)")

    if effective["respawn_time"] < 0:
        errors.append("再部署时间 respawn_time 不能为负数")
    elif effective["respawn_time"] < 10:
        warnings.append(f"再部署时间极短 ({effective['respawn_time']}s < 10s)")

    if sp_cost_mult < 0.5:
        warnings.append(f"技力消耗倍率偏低 ({sp_cost_mult:.2f}x < 0.5x)，技能回转超模")
    if init_sp_add >= 30:
        warnings.append(f"初始技力加成偏高 (+{init_sp_add})，可能落地即开技能")

    # 4. Skills catalog validation (with safe offline fallback)
    raw_skills = (
        payload.get("skills")
        if "skills" in payload
        else payload.get("grafted_skills")
    )
    skill_ids: list[str] = []
    if raw_skills is not None:
        parsed_ids, skill_parse_errors = _parse_skill_entries(raw_skills, field_name="skills")
        skill_ids.extend(parsed_ids)
        errors.extend(skill_parse_errors)

    if len(skill_ids) > 3:
        errors.append(f"最多支持装配 3 个技能（当前 {len(skill_ids)} 个）")

    st = None
    try:
        if SKILL_TABLE in const_json_loader:
            st = const_json_loader[SKILL_TABLE]
    except Exception:
        st = None

    skill_previews: list[dict[str, Any]] = []
    seen_skills: set[str] = set()
    for sid in skill_ids:
        if sid in seen_skills:
            warnings.append(f"技能列表包含重复技能: {sid}")
        seen_skills.add(sid)

        if ".." in sid or not _SAFE_SKILL_ID_RE.fullmatch(sid):
            errors.append(f"无效的技能 ID 格式: {sid!r}")
            skill_previews.append(
                {
                    "skill_id": sid,
                    "name": sid,
                    "sp_cost": 0,
                    "duration": 0.0,
                    "valid": False,
                }
            )
            continue

        if st is not None:
            try:
                if sid in st:
                    sk_raw = st[sid]
                    sk_obj = sk_raw.copy() if hasattr(sk_raw, "copy") else sk_raw
                    levels = sk_obj.get("levels") or [] if isinstance(sk_obj, dict) else []
                    max_lvl = levels[-1] if levels and isinstance(levels[-1], dict) else {}
                    sp_data = max_lvl.get("spData") or {}
                    sp_cost = int(sp_data.get("spCost") or 0)
                    init_sp = int(sp_data.get("initSp") or 0)
                    eff_sp_cost = max(1, int(round(sp_cost * sp_cost_mult))) if sp_cost > 0 else 0
                    eff_init_sp = max(0, init_sp + init_sp_add)
                    skill_previews.append(
                        {
                            "skill_id": sid,
                            "name": str(max_lvl.get("name") or sid),
                            "sp_cost": sp_cost,
                            "effective_sp_cost": eff_sp_cost,
                            "init_sp": init_sp,
                            "effective_init_sp": eff_init_sp,
                            "duration": float(max_lvl.get("duration") or 0.0),
                            "valid": True,
                        }
                    )
                else:
                    errors.append(f"技能表中未找到技能 ID: {sid}")
                    skill_previews.append(
                        {
                            "skill_id": sid,
                            "name": sid,
                            "sp_cost": 0,
                            "duration": 0.0,
                            "valid": False,
                        }
                    )
            except Exception:
                skill_previews.append(
                    {
                        "skill_id": sid,
                        "name": sid,
                        "sp_cost": 0,
                        "duration": 0.0,
                        "valid": True,
                    }
                )
        else:
            skill_previews.append(
                {
                    "skill_id": sid,
                    "name": sid,
                    "sp_cost": 0,
                    "duration": 0.0,
                    "valid": True,
                }
            )

    # 5. Talents check
    raw_talents = payload.get("talents")
    valid_talent_count = 0
    if raw_talents is not None:
        if not isinstance(raw_talents, list):
            errors.append("talents 必须为列表")
        else:
            for idx, t in enumerate(raw_talents):
                if not isinstance(t, dict):
                    errors.append(f"talents[{idx}] 必须为对象")
                else:
                    valid_talent_count += 1
            if valid_talent_count > 6:
                warnings.append(f"天赋数量过多 ({valid_talent_count} > 6)")

    # 6. Power score (0..999) & tier classification
    bat = max(0.1, float(effective["base_attack_time"]))
    eff_dps = (
        max(0.0, float(effective["atk"]))
        * (max(1.0, float(effective["attack_speed"])) / 100.0)
        / bat
    )
    dps_pts = min(520.0, (eff_dps / 625.0) * 90.0)

    res_factor = 1.0 + min(95.0, max(0.0, float(effective["magic_res"]))) / 100.0
    ehp = (max(0.0, float(effective["max_hp"])) + max(0.0, float(effective["def"])) * 3.0) * res_factor
    surv_pts = min(360.0, (ehp / 3575.0) * 65.0)

    cost_pts = max(0.0, min(60.0, (22.0 - float(effective["cost"])) * 2.5))
    block_pts = min(60.0, max(0, int(effective["block_cnt"])) * 8.0)
    respawn_pts = max(0.0, min(60.0, (70.0 - float(effective["respawn_time"])) * 0.8))
    valid_skill_count = sum(1 for item in skill_previews if item["valid"])
    skill_pts = min(40.0, valid_skill_count * 12.0)
    sp_pts = max(
        0.0,
        min(80.0, (1.0 / max(0.05, sp_cost_mult) - 1.0) * 35.0 + max(0, init_sp_add) * 1.2),
    )
    talent_pts = min(60.0, valid_talent_count * 12.0)

    raw_score = dps_pts + surv_pts + cost_pts + block_pts + respawn_pts + skill_pts + sp_pts + talent_pts
    power_score = max(0, min(999, int(round(raw_score))))

    if power_score < 300:
        tier_label = "标准均衡"
    elif power_score < 550:
        tier_label = "高难特化"
    elif power_score < 800:
        tier_label = "破格超模"
    else:
        tier_label = "数值失控"

    return {
        "ok": True,
        "valid": len(errors) == 0,
        "power_score": power_score,
        "tier_label": tier_label,
        "effective_stats": effective,
        "skill_previews": skill_previews,
        "warnings": warnings,
        "errors": errors,
    }
