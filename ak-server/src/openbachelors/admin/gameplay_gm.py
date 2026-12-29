"""Gameplay GM backend logic: Roguelike endings & custom presets, Gacha simulator,
player currencies, SandboxPerm GM & SL snapshots, seasons listing, and stage unlock.
"""

from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
import random
import re
import time
from typing import Any
from uuid import uuid4

from ..const.filepath import (
    CHAR_PATCH_TABLE,
    CHARACTER_TABLE,
    CHARWORD_TABLE,
    CLIMB_TOWER_TABLE,
    CRISIS_V2_DATA_DIRPATH,
    CRISIS_V2_TABLE,
    GACHA_DATA,
    GACHA_TABLE,
    ROGUELIKE_TOPIC_TABLE,
    SANDBOX_PERM_TABLE,
    SKIN_TABLE,
    STAGE_TABLE,
    UNIEQUIP_TABLE,
    VERSION_JSON,
)
from ..const.json_const import false, null, true
from ..util.helper import get_char_num_id, is_char_id
from ..util.player_data import PlayerData
from .rlv2_gm import (
    _atomic_write_json,
    const_json_loader,
    get_rlv2_state,
    load_player_data,
    mutate_rlv2_relics,
)
from .snapshots import _safe_segment, is_rlv2_active, replace_overlay_dict

CUSTOM_PRESETS_PATH = Path("save/custom_rlv2_presets.json")
SANDBOX_SNAPSHOTS_ROOT = Path("save/sandbox_snapshots")

_GACHA_SIM_DEFAULT: dict[str, int] = {
    "pity_6": 0,
    "total_pulls": 0,
    "six_star_count": 0,
    "five_star_count": 0,
}

_CURRENCY_FIELD_MAP: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("diamond_shard", ("diamondShard",)),
    ("gacha_ticket", ("gachaTicket",)),
    ("ten_gacha_ticket", ("tenGachaTicket",)),
    ("android_diamond", ("androidDiamond", "iosDiamond")),
    ("gold", ("gold",)),
    ("social_pt", ("socialPoint",)),
)

_CURRENCY_STATUS_KEYS: tuple[str, ...] = (
    "diamondShard",
    "gachaTicket",
    "tenGachaTicket",
    "androidDiamond",
    "iosDiamond",
    "gold",
    "socialPoint",
)


def _require_active_run(player_data: PlayerData) -> dict[str, Any]:
    current = player_data["rlv2"]["current"].copy()
    if not is_rlv2_active(current):
        raise ValueError("No active roguelike run")
    return current


# ---------------------------------------------------------------------------
# 1. Roguelike Endings & Custom Relic Presets
# ---------------------------------------------------------------------------


def _cjk_bigrams(text: str) -> set[str]:
    cleaned = re.sub(r"[^\u4e00-\u9fffA-Za-z0-9]+", "", text or "").lower()
    if len(cleaned) < 2:
        return {cleaned} if cleaned else set()
    return {cleaned[i : i + 2] for i in range(len(cleaned) - 1)}


def _format_relic_ref(item_id: str, item_obj: dict[str, Any]) -> dict[str, str]:
    return {
        "id": item_id,
        "name": str(item_obj.get("name") or item_id),
        "usage": str(item_obj.get("usage") or ""),
    }


def _collect_route_relics(relics: list[tuple[str, dict[str, Any]]]) -> list[tuple[str, dict[str, Any]]]:
    strong_markers = (
        "不同的结局",
        "不同的方向",
        "命运所指",
        "终曲合声",
        "狭路相逢",
        "见字祠",
        "误入奇境",
        "故肆",
        "来去处",
        "熄日余径",
        "源阶方",
    )
    id_markers = ("_boss_", "_final_", "_ending")

    tier1_primary: list[tuple[str, dict[str, Any]]] = []
    tier1_secondary: list[tuple[str, dict[str, Any]]] = []
    for iid, io in relics:
        usage = str(io.get("usage") or "")
        if "不同的结局" in usage or "不同的方向" in usage or any(m in iid for m in id_markers):
            tier1_primary.append((iid, io))
        elif any(m in usage for m in strong_markers):
            tier1_secondary.append((iid, io))

    if tier1_primary or tier1_secondary:
        return tier1_primary + tier1_secondary

    tier2_markers = ("险路恶敌", "最终战场", "特殊节点", "领袖", "首领", "结局")
    tier2 = [
        (iid, io)
        for iid, io in relics
        if any(m in f"{io.get('name') or ''} {io.get('usage') or ''}" for m in tier2_markers)
    ]
    return tier2


def _extract_ending_digit(ending_id: str, fallback_idx: int) -> int:
    m = re.search(r"(\d+)$", ending_id or "")
    return int(m.group(1)) if m else fallback_idx + 1


def _match_ending_relics(
    ending_idx: int,
    ending_id: str,
    ending_obj: dict[str, Any],
    route_relics: list[tuple[str, dict[str, Any]]],
    max_items: int = 2,
) -> list[dict[str, str]]:
    if not route_relics:
        return []

    end_name = str(ending_obj.get("name") or "")
    end_desc = str(ending_obj.get("desc") or "")
    end_grams = _cjk_bigrams(f"{end_name} {end_desc}")

    # Ending 1 (index 0) is typically the default route and requires no trigger relic.
    if ending_idx == 0:
        direct_hits = [
            (iid, io)
            for iid, io in route_relics
            if ending_id in str(io.get("usage") or "")
            or (end_name and len(end_name) >= 2 and end_name in str(io.get("usage") or ""))
        ]
        return [_format_relic_ref(iid, io) for iid, io in direct_hits[:max_items]]

    end_num = _extract_ending_digit(ending_id, ending_idx)
    scored: list[tuple[float, int, str, dict[str, Any]]] = []
    for pos, (iid, io) in enumerate(route_relics):
        r_text = f"{io.get('name') or ''} {io.get('usage') or ''} {io.get('description') or ''}"
        usage = str(io.get("usage") or "")
        score = float(len(end_grams & _cjk_bigrams(r_text)))

        if "不同的结局" in usage or "不同的方向" in usage:
            score += 3.0
        if re.search(rf"_(?:boss|final)_{end_num - 1}(?:[a-z]?)$", iid):
            score += 4.0
        elif re.search(rf"_(?:boss|final)_{end_num}(?:[a-z]?)$", iid):
            score += 2.5

        scored.append((score, -pos, iid, io))

    scored.sort(reverse=True)

    picked: list[dict[str, str]] = []
    picked_ids: set[str] = set()
    for _, _, iid, io in scored:
        if len(picked) >= max_items:
            break
        if iid in picked_ids:
            continue
        picked_ids.add(iid)
        picked.append(_format_relic_ref(iid, io))
    return picked


def get_rlv2_endings(theme: str = "rogue_5") -> dict[str, Any]:
    rt = const_json_loader[ROGUELIKE_TOPIC_TABLE]
    if theme not in rt["details"]:
        raise ValueError(f"Unknown roguelike theme: {theme}")

    details = rt["details"][theme]
    endings_raw = details["endings"].copy() if "endings" in details else {}
    items_raw = details["items"].copy() if "items" in details else {}

    relics = [
        (iid, io)
        for iid, io in items_raw.items()
        if isinstance(io, dict) and io.get("type") == "RELIC"
    ]
    relics.sort(key=lambda x: (int(x[1].get("sortId") or 0), x[0]))
    route_relics = _collect_route_relics(relics)

    endings_out: list[dict[str, Any]] = []
    for idx, (eid, ev) in enumerate(endings_raw.items()):
        if not isinstance(ev, dict):
            continue
        rec_relics = _match_ending_relics(idx, eid, ev, route_relics, max_items=2)
        endings_out.append(
            {
                "id": eid,
                "name": str(ev.get("name") or eid),
                "desc": str(ev.get("desc") or ""),
                "recommended_relics": rec_relics,
            }
        )

    return {"ok": True, "theme": theme, "endings": endings_out}


def set_rlv2_ending(
    player_data: PlayerData,
    player_id: str,
    ending_id: str,
    grant_trigger_relics: bool = True,
) -> dict[str, Any]:
    current = _require_active_run(player_data)
    theme = str((current.get("game") or {}).get("theme") or "")
    target_id = (ending_id or "").strip()
    if not target_id:
        raise ValueError("ending_id is required")

    endings_data = get_rlv2_endings(theme)
    ending_obj = next((e for e in endings_data["endings"] if e["id"] == target_id), None)
    if ending_obj is None:
        raise ValueError(f"Unknown ending_id '{target_id}' for theme '{theme}'")

    cur_overlay = player_data["rlv2"]["current"]
    cur_overlay["player"]["toEnding"] = target_id
    cur_overlay["player"]["chgEnding"] = true

    granted_relics: list[str] = []
    if grant_trigger_relics:
        owned_ids = {
            str(v.get("id") or "")
            for v in ((current.get("inventory") or {}).get("relic") or {}).values()
            if isinstance(v, dict)
        }
        to_add: list[str] = []
        seen: set[str] = set()
        for r in ending_obj["recommended_relics"]:
            rid = str(r["id"])
            if rid and rid not in owned_ids and rid not in seen:
                seen.add(rid)
                to_add.append(rid)
        if to_add:
            mutate_rlv2_relics(player_data, {"action": "add", "relic_ids": to_add})
            granted_relics = to_add

    return {
        "ok": True,
        "ending_id": target_id,
        "granted_relics": granted_relics,
        "state": get_rlv2_state(player_data, player_id),
    }


def _load_custom_presets() -> list[dict[str, Any]]:
    p = Path(CUSTOM_PRESETS_PATH)
    if not p.is_file():
        return []
    try:
        with open(p, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        return []
    presets = data.get("presets") if isinstance(data, dict) else data
    if not isinstance(presets, list):
        return []
    return [x for x in presets if isinstance(x, dict)]


def _save_custom_presets(presets: list[dict[str, Any]]) -> None:
    _atomic_write_json(CUSTOM_PRESETS_PATH, {"presets": presets})


def list_custom_presets(theme: str = "") -> dict[str, Any]:
    theme_filter = (theme or "").strip()
    presets = _load_custom_presets()
    if theme_filter:
        presets = [p for p in presets if str(p.get("theme") or "") == theme_filter]
    return {"ok": True, "presets": presets}


def create_custom_preset(
    name: str,
    theme: str,
    relic_ids: list[str],
    desc: str = "",
) -> dict[str, Any]:
    clean_name = (name or "").strip()
    clean_theme = (theme or "").strip()
    if not clean_name:
        raise ValueError("Preset name is required")
    if not clean_theme:
        raise ValueError("Preset theme is required")

    deduped_relics: list[str] = []
    seen: set[str] = set()
    for raw_id in relic_ids or []:
        rid = str(raw_id or "").strip()
        if rid and rid not in seen:
            seen.add(rid)
            deduped_relics.append(rid)
    if not deduped_relics:
        raise ValueError("relic_ids must be non-empty")

    now_ms = int(time.time() * 1000)
    preset: dict[str, Any] = {
        "id": f"cp_{now_ms}_{uuid4().hex[:6]}",
        "name": clean_name,
        "theme": clean_theme,
        "desc": (desc or "").strip(),
        "relic_ids": deduped_relics,
        "created_at": now_ms // 1000,
    }
    presets = _load_custom_presets()
    presets.append(preset)
    _save_custom_presets(presets)
    return {"ok": True, "preset": preset}


def delete_custom_preset(preset_id: str) -> bool:
    presets = _load_custom_presets()
    remaining = [p for p in presets if str(p.get("id") or "") != preset_id]
    if len(remaining) == len(presets):
        return False
    _save_custom_presets(remaining)
    return True


def apply_custom_preset(
    player_data: PlayerData,
    player_id: str,
    preset_id: str,
) -> dict[str, Any]:
    presets = _load_custom_presets()
    preset = next((p for p in presets if str(p.get("id") or "") == preset_id), None)
    if preset is None:
        raise FileNotFoundError(f"Custom preset '{preset_id}' not found")

    current = _require_active_run(player_data)
    owned_ids = {
        str(v.get("id") or "")
        for v in ((current.get("inventory") or {}).get("relic") or {}).values()
        if isinstance(v, dict)
    }
    to_add: list[str] = []
    seen: set[str] = set()
    for rid in preset.get("relic_ids") or []:
        rid_str = str(rid or "").strip()
        if rid_str and rid_str not in owned_ids and rid_str not in seen:
            seen.add(rid_str)
            to_add.append(rid_str)

    if to_add:
        mutate_rlv2_relics(player_data, {"action": "add", "relic_ids": to_add})

    return {
        "ok": True,
        "applied": preset_id,
        "added": to_add,
        "state": get_rlv2_state(player_data, player_id),
    }


# ---------------------------------------------------------------------------
# 2. All-Pool Gacha Simulator & Currency GM
# ---------------------------------------------------------------------------


def list_gacha_pools(
    q: str = "",
    rule_type: str = "",
    limit: int = 80,
    player_data: PlayerData | None = None,
    player_id: str | None = None,
) -> dict[str, Any]:
    gt = const_json_loader[GACHA_TABLE]
    gd = const_json_loader[GACHA_DATA]
    raw_pools = gt["gachaPoolClient"].copy()
    up_char_info = gd["up_char_info"].copy() if "up_char_info" in gd else {}

    rule_types = sorted(
        {str(p.get("gachaRuleType") or "") for p in raw_pools if p.get("gachaRuleType")}
    )

    q_norm = (q or "").strip().lower()
    rt_norm = (rule_type or "").strip().upper()
    limit_clamped = max(1, min(500, int(limit)))

    sorted_pools = sorted(
        raw_pools,
        key=lambda p: (int(p.get("openTime") or 0), str(p.get("gachaPoolId") or "")),
        reverse=True,
    )

    filtered: list[dict[str, Any]] = []
    for p in sorted_pools:
        pid = str(p.get("gachaPoolId") or "")
        pname = str(p.get("gachaPoolName") or pid)
        prtype = str(p.get("gachaRuleType") or "")
        if rt_norm and prtype.upper() != rt_norm:
            continue
        if q_norm and q_norm not in f"{pid} {pname}".lower():
            continue
        filtered.append(p)

    total = len(filtered)
    pools_out: list[dict[str, Any]] = []
    for p in filtered[:limit_clamped]:
        pid = str(p.get("gachaPoolId") or "")
        up_entry = up_char_info.get(pid) or {}
        pools_out.append(
            {
                "id": pid,
                "name": str(p.get("gachaPoolName") or pid),
                "rule_type": str(p.get("gachaRuleType") or ""),
                "open_time": int(p.get("openTime") or 0),
                "end_time": int(p.get("endTime") or 0),
                "up_6": list((up_entry.get("TIER_6") or {}).get("char_id_lst") or []),
                "up_5": list((up_entry.get("TIER_5") or {}).get("char_id_lst") or []),
            }
        )

    result: dict[str, Any] = {
        "ok": True,
        "total": total,
        "rule_types": rule_types,
        "pools": pools_out,
    }
    if player_id is not None:
        result["player_id"] = player_id
    if player_data is not None:
        result["stats"] = _read_gacha_sim_stats(player_data)
    return result


def _default_skin_for_new_char(char_id: str, skin_table: dict[str, Any]) -> str | None:
    evolve_map = skin_table.get("buildinEvolveMap") or {}
    if char_id in evolve_map and isinstance(evolve_map[char_id], dict):
        if "0" in evolve_map[char_id]:
            return str(evolve_map[char_id]["0"])
        for val in evolve_map[char_id].values():
            if val:
                return str(val)
    return None


def _build_box_char_obj(
    char_id: str,
    ct: dict[str, Any],
    inst_id: int | None = None,
) -> dict[str, Any]:
    skin_table = const_json_loader[SKIN_TABLE].copy()
    charword_table = const_json_loader[CHARWORD_TABLE].copy()
    uniequip_table = const_json_loader[UNIEQUIP_TABLE].copy()
    char_patch_table = const_json_loader[CHAR_PATCH_TABLE].copy()

    c_def = ct[char_id]
    char_num_id = get_char_num_id(char_id)
    default_voice_map = charword_table.get("charDefaultTypeDict") or {}
    voice_lan = str(default_voice_map.get(char_id) or "NONE")
    skin_id = _default_skin_for_new_char(char_id, skin_table)

    skill_defs = c_def.get("skills") or []
    skills = [
        {
            "skillId": s.get("skillId"),
            "unlock": 1 if i == 0 else 0,
            "state": 0,
            "specializeLevel": 0,
            "completeUpgradeTime": -1,
        }
        for i, s in enumerate(skill_defs)
        if isinstance(s, dict)
    ]

    equips: dict[str, dict[str, int]] = {}
    current_equip: str | None = None
    char_equip_map = uniequip_table.get("charEquip") or {}
    if char_id in char_equip_map:
        for eq_id in char_equip_map[char_id]:
            equips[str(eq_id)] = {"hide": 0, "locked": 0, "level": 0}
            if str(eq_id).startswith("uniequip_001_") and current_equip is None:
                current_equip = str(eq_id)

    char_obj: dict[str, Any] = {
        "instId": inst_id if inst_id is not None else char_num_id,
        "charId": char_id,
        "favorPoint": 0,
        "potentialRank": 0,
        "mainSkillLvl": 1,
        "skin": skin_id,
        "level": 1,
        "exp": 0,
        "evolvePhase": 0,
        "defaultSkillIndex": 0 if skills else -1,
        "gainTime": int(time.time()),
        "skills": skills,
        "voiceLan": voice_lan,
        "currentEquip": current_equip,
        "equip": equips,
        "starMark": 0,
    }

    patch_infos = char_patch_table.get("infos") or {}
    if char_id in patch_infos:
        patch_chars = char_patch_table.get("patchChars") or {}
        buildin_patch_map = (skin_table.get("buildinPatchMap") or {}).get(char_id) or {}
        tmpl: dict[str, Any] = {
            char_id: {
                "skinId": char_obj["skin"],
                "defaultSkillIndex": char_obj["defaultSkillIndex"],
                "skills": char_obj["skills"],
                "currentEquip": char_obj["currentEquip"],
                "equip": char_obj["equip"],
            }
        }
        for tmpl_id in patch_infos[char_id].get("tmplIds") or []:
            if tmpl_id == char_id or tmpl_id not in patch_chars:
                continue
            t_skills = [
                {
                    "skillId": s.get("skillId"),
                    "unlock": 1 if i == 0 else 0,
                    "state": 0,
                    "specializeLevel": 0,
                    "completeUpgradeTime": -1,
                }
                for i, s in enumerate(patch_chars[tmpl_id].get("skills") or [])
                if isinstance(s, dict)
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
        char_obj["skin"] = null
        char_obj["defaultSkillIndex"] = -1
        char_obj["skills"] = []
        char_obj["currentEquip"] = null
        char_obj["equip"] = {}

    return char_obj


def _read_gacha_sim_stats(player_data: PlayerData) -> dict[str, int]:
    raw = player_data.extra_save.save_obj.get("admin_gacha_sim")
    if not isinstance(raw, dict):
        return dict(_GACHA_SIM_DEFAULT)
    return {
        "pity_6": max(0, int(raw.get("pity_6") or 0)),
        "total_pulls": max(0, int(raw.get("total_pulls") or 0)),
        "six_star_count": max(0, int(raw.get("six_star_count") or 0)),
        "five_star_count": max(0, int(raw.get("five_star_count") or 0)),
    }


def _get_gacha_candidates(
    pool_id: str,
    is_classic: bool,
    gd: dict[str, Any],
    ct: dict[str, Any],
) -> dict[int, list[str]]:
    base_key = "classic_avail_char_info" if is_classic else "normal_avail_char_info"
    avail_info = deepcopy(gd.get(base_key) or {})
    overrides = (gd.get("override_avail_char_info") or {}).get(pool_id)
    if isinstance(overrides, dict):
        avail_info.update(deepcopy(overrides))

    ct_fallback: dict[int, list[str]] = {3: [], 4: [], 5: [], 6: []}
    for cid, cdef in ct.items():
        if not is_char_id(cid) or not isinstance(cdef, dict):
            continue
        if cdef.get("isNotObtainable"):
            continue
        rarity_str = str(cdef.get("rarity") or "")
        if rarity_str in ("TIER_3", "TIER_4", "TIER_5", "TIER_6"):
            ct_fallback[int(rarity_str[-1])].append(cid)

    candidates: dict[int, list[str]] = {}
    for rarity in (3, 4, 5, 6):
        tier_obj = avail_info.get(f"TIER_{rarity}") or {}
        ids = [
            str(cid)
            for cid in (tier_obj.get("char_id_lst") or [])
            if str(cid) in ct
        ]
        candidates[rarity] = ids if ids else ct_fallback[rarity]
    return candidates


def simulate_gacha_pull(
    player_data: PlayerData,
    player_id: str,
    pool_id: str,
    count: int = 10,
    custom_up_6: list[str] | None = None,
    custom_up_5: list[str] | None = None,
    apply_to_box: bool = False,
) -> dict[str, Any]:
    if count < 1 or count > 100:
        raise ValueError("count must be between 1 and 100")

    gt = const_json_loader[GACHA_TABLE]
    gd = const_json_loader[GACHA_DATA].copy()
    ct = const_json_loader[CHARACTER_TABLE].copy()

    pool_list = gt["gachaPoolClient"].copy()
    pool_obj = next((p for p in pool_list if p.get("gachaPoolId") == pool_id), None)
    if pool_obj is None:
        raise ValueError(f"Unknown gacha pool_id: {pool_id}")

    is_classic = "CLASSIC" in str(pool_obj.get("gachaRuleType") or "").upper()
    candidates = _get_gacha_candidates(pool_id, is_classic, gd, ct)

    default_up = (gd.get("up_char_info") or {}).get(pool_id) or {}
    if custom_up_6 is not None:
        up_6 = [str(cid).strip() for cid in custom_up_6 if str(cid).strip() in ct]
    else:
        up_6 = [
            str(cid)
            for cid in ((default_up.get("TIER_6") or {}).get("char_id_lst") or [])
            if str(cid) in ct
        ]
    if custom_up_5 is not None:
        up_5 = [str(cid).strip() for cid in custom_up_5 if str(cid).strip() in ct]
    else:
        up_5 = [
            str(cid)
            for cid in ((default_up.get("TIER_5") or {}).get("char_id_lst") or [])
            if str(cid) in ct
        ]

    up_6_set = set(up_6)
    up_5_set = set(up_5)

    stats = _read_gacha_sim_stats(player_data)
    pity_6 = stats["pity_6"]
    total_pulls = stats["total_pulls"]
    six_star_count = stats["six_star_count"]
    five_star_count = stats["five_star_count"]

    chars_snapshot = player_data["troop"]["chars"].copy()
    used_inst_keys: set[str] = {str(k) for k in chars_snapshot.keys()}
    cur_inst_val = int(player_data["troop"]["curCharInstId"] or 0)
    max_existing_inst = max(
        (int(k) for k in used_inst_keys if str(k).isdigit()), default=0
    )
    next_alloc_inst = max(max_existing_inst, cur_inst_val) + 1
    owned_by_cid: dict[str, tuple[str, dict[str, Any]]] = {}
    for ch_key, ch_obj in chars_snapshot.items():
        if isinstance(ch_obj, dict) and ch_obj.get("charId"):
            owned_by_cid[str(ch_obj["charId"])] = (str(ch_key), dict(ch_obj))

    seen_new: set[str] = set()
    results: list[dict[str, Any]] = []

    for _ in range(count):
        if pity_6 < 50:
            p6 = 0.02
        else:
            p6 = min(1.0, 0.02 + 0.02 * (pity_6 - 50 + 1))

        rem = max(0.0, 1.0 - p6)
        p5 = rem * (0.08 / 0.98)
        p4 = rem * (0.50 / 0.98)

        roll = random.random()
        if roll < p6:
            rarity = 6
        elif roll < p6 + p5:
            rarity = 5
        elif roll < p6 + p5 + p4:
            rarity = 4
        else:
            rarity = 3

        total_pulls += 1
        if rarity == 6:
            pity_6 = 0
            six_star_count += 1
        else:
            pity_6 += 1
            if rarity == 5:
                five_star_count += 1

        if rarity == 6 and up_6 and random.random() < 0.5:
            char_id = random.choice(up_6)
        elif rarity == 5 and up_5 and random.random() < 0.5:
            char_id = random.choice(up_5)
        else:
            pool_chars = candidates[rarity]
            char_id = random.choice(pool_chars)

        is_up = (rarity == 6 and char_id in up_6_set) or (rarity == 5 and char_id in up_5_set)
        is_new = char_id not in owned_by_cid and char_id not in seen_new
        if is_new:
            seen_new.add(char_id)

        c_def = ct[char_id]
        if apply_to_box:
            pot_ranks = c_def.get("potentialRanks") or []
            max_pot = min(5, len(pot_ranks)) if pot_ranks else 0
            if char_id in owned_by_cid:
                ch_key, ch_obj = owned_by_cid[char_id]
                cur_pot = int(ch_obj.get("potentialRank") or 0)
                new_pot = min(max_pot, cur_pot + 1)
                if new_pot != cur_pot:
                    player_data["troop"]["chars"][ch_key]["potentialRank"] = new_pot
                    ch_obj["potentialRank"] = new_pot
            else:
                while str(next_alloc_inst) in used_inst_keys:
                    next_alloc_inst += 1
                new_inst_id = next_alloc_inst
                next_alloc_inst += 1
                ch_key = str(new_inst_id)
                new_char = _build_box_char_obj(char_id, ct, inst_id=new_inst_id)
                player_data["troop"]["chars"][ch_key] = new_char
                player_data["troop"]["curCharInstId"] = new_inst_id + 1
                used_inst_keys.add(ch_key)
                owned_by_cid[char_id] = (ch_key, new_char)

        results.append(
            {
                "char_id": char_id,
                "name": str(c_def.get("name") or char_id),
                "rarity": rarity,
                "profession": str(c_def.get("profession") or ""),
                "is_up": is_up,
                "is_new": is_new,
            }
        )

    new_stats = {
        "pity_6": pity_6,
        "total_pulls": total_pulls,
        "six_star_count": six_star_count,
        "five_star_count": five_star_count,
    }
    player_data.extra_save.save_obj["admin_gacha_sim"] = new_stats

    return {
        "ok": True,
        "player_id": player_id,
        "pool_id": pool_id,
        "results": results,
        "stats": new_stats,
    }


def get_gacha_sim_stats(player_data: PlayerData) -> dict[str, int]:
    return _read_gacha_sim_stats(player_data)


def reset_gacha_pity(
    player_data: PlayerData,
    *,
    reset_pity_only: bool = True,
) -> dict[str, Any]:
    if reset_pity_only:
        stats = _read_gacha_sim_stats(player_data)
        stats["pity_6"] = 0
    else:
        stats = dict(_GACHA_SIM_DEFAULT)
    player_data.extra_save.save_obj["admin_gacha_sim"] = stats
    return {"ok": True, "reset_pity_only": bool(reset_pity_only), "stats": stats}


def update_player_currencies(
    player_data: PlayerData,
    player_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    status_overlay = player_data["status"]
    for req_key, target_keys in _CURRENCY_FIELD_MAP:
        val = payload.get(req_key)
        if val is None:
            continue
        clamped = max(0, int(val))
        for tk in target_keys:
            status_overlay[tk] = clamped

    st_copy = player_data["status"].copy()
    return {
        "ok": True,
        "player_id": player_id,
        "status": {k: int(st_copy.get(k) or 0) for k in _CURRENCY_STATUS_KEYS},
    }


# ---------------------------------------------------------------------------
# 3. SandboxPerm (生息演算) GM & Independent SL Snapshots
# ---------------------------------------------------------------------------


def _summarize_sandbox_v2(v2_raw: dict[str, Any]) -> dict[str, Any]:
    main = v2_raw.get("main") or {}
    game = main.get("game") or {}
    base = v2_raw.get("base") or {}
    status = v2_raw.get("status") or {}
    bag = v2_raw.get("bag") or {}
    materials = bag.get("material") or {}
    crafts = bag.get("craft") or []
    month = v2_raw.get("month") or {}
    rush_report = ((main.get("report") or {}).get("settle") or {}).get("detail", {}).get("enemyRush") or {}
    zones = ((main.get("map") or {}).get("zone") or {})
    unlocked_zones = sum(
        1 for zv in zones.values() if isinstance(zv, dict) and int(zv.get("state") or 0) == 1
    )
    boss_kill_count = len(month.get("rushPass") or []) + (
        len(rush_report) if isinstance(rush_report, dict) else 0
    )
    return {
        "day": int(game.get("day") or 0),
        "maxDay": int(game.get("maxDay") or 0),
        "ap": int(game.get("ap") or 0),
        "maxAp": int(game.get("maxAp") or 0),
        "baseLv": int(base.get("baseLv") or 0),
        "exploreMode": bool(status.get("exploreMode", False)),
        "mode": int(status.get("mode") or 0),
        "material_count": len(materials) if isinstance(materials, dict) else 0,
        "craft_count": len(crafts) if isinstance(crafts, (list, dict)) else 0,
        "boss_kill_count": boss_kill_count,
        "zone_count": len(zones) if isinstance(zones, dict) else 0,
        "unlocked_zone_count": unlocked_zones,
    }


def _summarize_sandbox_v3(v3_raw: dict[str, Any]) -> dict[str, Any]:
    game = v3_raw.get("game") or {}
    base = v3_raw.get("base") or {}
    inv = v3_raw.get("inventory") or {}
    coins = inv.get("coin") or {}
    traps = inv.get("trap") or {}
    return {
        "day": 0,
        "maxDay": 0,
        "ap": 0,
        "maxAp": 0,
        "baseLv": int(base.get("level") or 0),
        "exploreMode": False,
        "mode": str(game.get("modeId") or ""),
        "material_count": len(coins) if isinstance(coins, dict) else 0,
        "craft_count": len(traps) if isinstance(traps, dict) else 0,
        "boss_kill_count": 0,
    }


def get_sandbox_state(player_data: PlayerData, player_id: str) -> dict[str, Any]:
    sp = player_data["sandboxPerm"].copy()
    template = sp.get("template") or {}
    v2_raw = ((template.get("SANDBOX_V2") or {}).get("sandbox_1") or {})
    v3_raw = ((template.get("SANDBOX_V3") or {}).get("sandbox_2") or {})
    return {
        "ok": True,
        "player_id": player_id,
        "v2": _summarize_sandbox_v2(v2_raw if isinstance(v2_raw, dict) else {}),
        "v3": _summarize_sandbox_v3(v3_raw if isinstance(v3_raw, dict) else {}),
    }


def mutate_sandbox(
    player_data: PlayerData,
    player_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    sp_copy = player_data["sandboxPerm"].copy()
    v2_src = ((sp_copy.get("template") or {}).get("SANDBOX_V2") or {}).get("sandbox_1")
    if not isinstance(v2_src, dict):
        raise ValueError("SANDBOX_V2 sandbox_1 data not available")

    v2 = deepcopy(v2_src)
    main = v2.setdefault("main", {})
    game = main.setdefault("game", {})
    status = v2.setdefault("status", {})
    base = v2.setdefault("base", {})
    bag = v2.setdefault("bag", {})
    build = v2.setdefault("build", {})

    if payload.get("day") is not None:
        game["day"] = max(1, int(payload["day"]))
    if payload.get("max_ap") is not None:
        game["maxAp"] = max(1, int(payload["max_ap"]))
    if payload.get("ap") is not None:
        game["ap"] = max(0, int(payload["ap"]))
    if payload.get("base_lv") is not None:
        base["baseLv"] = max(1, int(payload["base_lv"]))
    if payload.get("explore_mode") is not None:
        status["exploreMode"] = bool(payload["explore_mode"])

    if payload.get("max_materials") or payload.get("max_crafts") or payload.get("unlock_zones"):
        spt = const_json_loader[SANDBOX_PERM_TABLE]
        item_data = spt["itemData"].copy() if "itemData" in spt else {}
        v2_def = (
            spt["detail"]["SANDBOX_V2"]["sandbox_1"]
            if "detail" in spt and "SANDBOX_V2" in spt["detail"]
            else None
        )

        if payload.get("max_materials"):
            mat_dict = dict(bag.get("material") or {}) if isinstance(bag.get("material"), dict) else {}
            for iid in list(mat_dict.keys()):
                mat_dict[iid] = max(int(mat_dict[iid] or 0), 9999)
            for iid, io in item_data.items():
                if not iid.startswith("sandbox_1_") or not isinstance(io, dict):
                    continue
                if io.get("itemType") in ("BUILDINGMAT", "FOODMAT", "SPECIALMAT"):
                    mat_dict[iid] = max(int(mat_dict.get(iid) or 0), 9999)
            bag["material"] = mat_dict

        if payload.get("max_crafts"):
            craft_ids = [
                iid
                for iid, io in item_data.items()
                if iid.startswith("sandbox_1_")
                and isinstance(io, dict)
                and io.get("itemType") == "CRAFT"
            ]
            existing_craft = bag.get("craft")
            if isinstance(existing_craft, dict):
                craft_dict = dict(existing_craft)
                for iid in craft_ids:
                    craft_dict[iid] = max(int(craft_dict.get(iid) or 0), 9999)
                bag["craft"] = craft_dict
            else:
                # Official sandbox_tmpl.json schema stores bag.craft as a list of craft IDs.
                craft_list = list(existing_craft) if isinstance(existing_craft, list) else []
                seen_craft = set(craft_list)
                for iid in craft_ids:
                    if iid not in seen_craft:
                        seen_craft.add(iid)
                        craft_list.append(iid)
                bag["craft"] = craft_list

            building_map = dict(build.get("building") or {}) if isinstance(build.get("building"), dict) else {}
            tactical_map = dict(build.get("tactical") or {}) if isinstance(build.get("tactical"), dict) else {}
            for iid, io in item_data.items():
                if not iid.startswith("sandbox_1_") or not isinstance(io, dict):
                    continue
                itype = io.get("itemType")
                if itype == "BUILDING":
                    building_map[iid] = max(int(building_map.get(iid) or 0), 9999)
                elif itype == "TACTICAL":
                    tactical_map[iid] = max(int(tactical_map.get(iid) or 0), 9999)
            build["building"] = building_map
            build["tactical"] = tactical_map

        if payload.get("unlock_zones"):
            map_obj = main.setdefault("map", {})
            zones = dict(map_obj.get("zone") or {}) if isinstance(map_obj.get("zone"), dict) else {}
            for z_id, z_val in list(zones.items()):
                z_copy = dict(z_val) if isinstance(z_val, dict) else {"weather": 0}
                z_copy["state"] = 1
                zones[z_id] = z_copy
            if v2_def is not None and "zoneData" in v2_def:
                for z_id in v2_def["zoneData"].copy().keys():
                    if "tutorial" in z_id:
                        continue
                    z_copy = dict(zones.get(z_id) or {"weather": 0})
                    z_copy["state"] = 1
                    zones[z_id] = z_copy
            map_obj["zone"] = zones

    replace_overlay_dict(player_data["sandboxPerm"]["template"]["SANDBOX_V2"], "sandbox_1", v2)
    return get_sandbox_state(player_data, player_id)


def _sandbox_snap_dir(player_id: str) -> Path:
    return Path(SANDBOX_SNAPSHOTS_ROOT) / _safe_segment(player_id)


def _resolve_sandbox_snap_path(player_id: str, snap_id: str) -> Path:
    safe_id = _safe_segment(snap_id, fallback="")
    if not safe_id or safe_id != snap_id:
        raise ValueError("Invalid snapshot id")
    return _sandbox_snap_dir(player_id) / f"{safe_id}.json"


def _extract_sandbox_snap_meta(
    snap_id: str,
    player_id: str,
    name: str,
    created_at: int,
    sandbox_perm: dict[str, Any],
) -> dict[str, Any]:
    v2_raw = (((sandbox_perm.get("template") or {}).get("SANDBOX_V2") or {}).get("sandbox_1") or {})
    v2_sum = _summarize_sandbox_v2(v2_raw if isinstance(v2_raw, dict) else {})
    return {
        "id": snap_id,
        "player_id": player_id,
        "name": name,
        "day": v2_sum["day"],
        "ap": v2_sum["ap"],
        "maxAp": v2_sum["maxAp"],
        "baseLv": v2_sum["baseLv"],
        "material_count": v2_sum["material_count"],
        "craft_count": v2_sum["craft_count"],
        "created_at": created_at,
    }


def list_sandbox_snapshots(player_id: str) -> list[dict[str, Any]]:
    snap_dir = _sandbox_snap_dir(player_id)
    if not snap_dir.is_dir():
        return []

    items: list[dict[str, Any]] = []
    for p in snap_dir.glob("*.json"):
        try:
            with open(p, "r", encoding="utf-8") as f:
                data = json.load(f)
            if not isinstance(data, dict) or not isinstance(data.get("sandboxPerm"), dict):
                continue
            items.append(
                {
                    "id": str(data.get("id") or p.stem),
                    "player_id": str(data.get("player_id") or player_id),
                    "name": str(data.get("name") or p.stem),
                    "day": int(data.get("day") or 0),
                    "ap": int(data.get("ap") or 0),
                    "maxAp": int(data.get("maxAp") or 0),
                    "baseLv": int(data.get("baseLv") or 0),
                    "material_count": int(data.get("material_count") or 0),
                    "craft_count": int(data.get("craft_count") or 0),
                    "created_at": int(data.get("created_at") or 0),
                }
            )
        except Exception:
            continue

    items.sort(key=lambda x: (x["created_at"], x["id"]), reverse=True)
    return items


def save_sandbox_snapshot(
    player_id: str,
    player_data: PlayerData,
    name: str = "",
) -> dict[str, Any]:
    sp = deepcopy(player_data["sandboxPerm"].copy())
    now_ms = int(time.time() * 1000)
    now_sec = now_ms // 1000
    snap_id = f"sb_{now_ms}_{uuid4().hex[:6]}"
    clean_name = (name or "").strip()
    if not clean_name:
        v2_day = (
            (((sp.get("template") or {}).get("SANDBOX_V2") or {}).get("sandbox_1") or {})
            .get("main", {})
            .get("game", {})
            .get("day", 0)
        )
        clean_name = f"Sandbox D{v2_day}"

    meta = _extract_sandbox_snap_meta(snap_id, player_id, clean_name, now_sec, sp)
    _atomic_write_json(_sandbox_snap_dir(player_id) / f"{snap_id}.json", {**meta, "sandboxPerm": sp})
    return meta


def restore_sandbox_snapshot(
    player_id: str,
    snap_id: str,
    player_data: PlayerData,
) -> dict[str, Any]:
    path = _resolve_sandbox_snap_path(player_id, snap_id)
    if not path.is_file():
        raise FileNotFoundError(f"Sandbox snapshot '{snap_id}' not found")

    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)

    snap_sp = data.get("sandboxPerm")
    if not isinstance(snap_sp, dict):
        raise ValueError("Sandbox snapshot payload is corrupted")

    replace_overlay_dict(player_data, "sandboxPerm", deepcopy(snap_sp))
    return _extract_sandbox_snap_meta(
        snap_id=str(data.get("id") or snap_id),
        player_id=player_id,
        name=str(data.get("name") or snap_id),
        created_at=int(data.get("created_at") or 0),
        sandbox_perm=snap_sp,
    )


def delete_sandbox_snapshot(player_id: str, snap_id: str) -> bool:
    path = _resolve_sandbox_snap_path(player_id, snap_id)
    if not path.is_file():
        return False
    path.unlink(missing_ok=True)
    return True


# ---------------------------------------------------------------------------
# 4. Seasons List & Stage Unlock
# ---------------------------------------------------------------------------


def get_seasons_list() -> dict[str, Any]:
    ver = const_json_loader[VERSION_JSON].copy()
    cvt = const_json_loader[CRISIS_V2_TABLE].copy()
    season_info_map = cvt.get("seasonInfoDataMap") or {}

    crisis_dir = Path(CRISIS_V2_DATA_DIRPATH)
    crisis_seasons: list[dict[str, Any]] = []
    if crisis_dir.is_dir():
        for p in sorted(crisis_dir.glob("*.json")):
            sid = p.stem
            info = season_info_map.get(sid) or {}
            crisis_seasons.append(
                {
                    "id": sid,
                    "name": str(info.get("name") or sid),
                    "code": str(info.get("crisisV2SeasonCode") or ""),
                    "start_ts": int(info.get("startTs") or 0),
                    "end_ts": int(info.get("endTs") or 0),
                    "file": p.name,
                }
            )

    ctt = const_json_loader[CLIMB_TOWER_TABLE].copy()
    tower_infos = ctt.get("seasonInfos") or {}
    tower_seasons: list[dict[str, Any]] = []
    for sid, info in tower_infos.items():
        if not isinstance(info, dict):
            continue
        tower_seasons.append(
            {
                "id": str(info.get("id") or sid),
                "name": str(info.get("name") or sid),
                "season_num": int(info.get("seasonNum") or 0),
                "start_ts": int(info.get("startTs") or 0),
                "end_ts": int(info.get("endTs") or 0),
                "towers": list(info.get("towers") or []),
            }
        )
    tower_seasons.sort(key=lambda x: (x["season_num"], x["id"]))

    return {
        "ok": True,
        "crisis_v2_seasons": crisis_seasons,
        "tower_seasons": tower_seasons,
        "current_crisis_v2": ver.get("crisis_v2_season"),
        "current_tower": ver.get("tower_season"),
    }


def unlock_player_stages(
    player_data: PlayerData,
    player_id: str,
    prefix: str = "",
) -> dict[str, Any]:
    pfx = (prefix or "").strip()
    stages_def = const_json_loader[STAGE_TABLE]["stages"]
    stages_overlay = player_data["dungeon"]["stages"]
    existing_stages = stages_overlay.copy()

    unlocked_count = 0
    for stage_id, _ in stages_def:
        if not isinstance(stage_id, str) or not stage_id:
            continue
        if pfx and not stage_id.startswith(pfx):
            continue

        cur = existing_stages.get(stage_id)
        if isinstance(cur, dict):
            new_complete = max(1, int(cur.get("completeTimes") or 0))
            if cur.get("state") != 3:
                stages_overlay[stage_id]["state"] = 3
            if cur.get("completeTimes") != new_complete:
                stages_overlay[stage_id]["completeTimes"] = new_complete
            if cur.get("hasBattleReplay") != 0:
                stages_overlay[stage_id]["hasBattleReplay"] = 0
        else:
            stages_overlay[stage_id] = {
                "stageId": stage_id,
                "completeTimes": 1,
                "startTimes": 1,
                "practiceTimes": 0,
                "state": 3,
                "hasBattleReplay": 0,
                "noCostCnt": 0,
            }
        unlocked_count += 1

    return {
        "ok": True,
        "player_id": player_id,
        "unlocked_count": unlocked_count,
    }


__all__ = [
    "CUSTOM_PRESETS_PATH",
    "SANDBOX_SNAPSHOTS_ROOT",
    "apply_custom_preset",
    "create_custom_preset",
    "delete_custom_preset",
    "delete_sandbox_snapshot",
    "get_rlv2_endings",
    "get_sandbox_state",
    "get_seasons_list",
    "list_custom_presets",
    "list_gacha_pools",
    "list_sandbox_snapshots",
    "load_player_data",
    "mutate_sandbox",
    "reset_gacha_pity",
    "restore_sandbox_snapshot",
    "save_sandbox_snapshot",
    "set_rlv2_ending",
    "simulate_gacha_pull",
    "unlock_player_stages",
    "update_player_currencies",
]
