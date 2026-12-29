"""Core Roguelike Builder, Global Config, and Player GM logic for Admin API."""

from __future__ import annotations

from contextlib import asynccontextmanager
from copy import deepcopy
import json
import os
from pathlib import Path
import random
import time
from typing import Any, AsyncIterator
import urllib.parse
from uuid import uuid4

from ..bp.bp_rlv2 import build_special_rlv2_char_obj, get_rlv2_manager
from ..const.filepath import (
    CHAR_PATCH_TABLE,
    CHARACTER_TABLE,
    CONFIG_JSON,
    EXTRA_SAVE_FILEPATH,
    MULTI_EXTRA_SAVE_DIRPATH,
    MULTI_USER_SAV_DIRPATH,
    ROGUELIKE_TOPIC_TABLE,
    SAV_DELTA_JSON,
    SAV_PENDING_DELTA_JSON,
    SKIN_TABLE,
    UNIEQUIP_TABLE,
    VERSION_JSON,
)
from ..const.json_const import false, null, true
from ..util import faketime as faketime_mod
from ..util.const_json_loader import const_json_loader
from ..util.db_manager import IS_DB_READY
from ..util.helper import (
    get_char_num_id,
    get_username_by_token,
    is_char_id,
    resolve_player_subdir,
)
from ..util.player_data import PlayerData
from ..util.save_lock import async_player_save_lock
from .save_importer import (
    apply_save_import,
    list_import_backups,
    preview_save_import,
    restore_import_backup,
)
from .snapshots import is_rlv2_active, replace_overlay_dict

VALID_PROFESSIONS: tuple[str, ...] = (
    "PIONEER",
    "WARRIOR",
    "TANK",
    "SNIPER",
    "CASTER",
    "MEDIC",
    "SUPPORT",
    "SPECIAL",
)

PROFESSION_CN: dict[str, str] = {
    "PIONEER": "先锋",
    "WARRIOR": "近卫",
    "TANK": "重装",
    "SNIPER": "狙击",
    "CASTER": "术师",
    "MEDIC": "医疗",
    "SUPPORT": "辅助",
    "SPECIAL": "特种",
}


def _atomic_write_json(filepath: str | Path, obj: dict[str, Any]) -> None:
    p = Path(filepath)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(f"{p.suffix}.{uuid4().hex[:8]}.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=4)
    os.replace(tmp, p)


# ---------------------------------------------------------------------------
# Player Discovery & Loading
# ---------------------------------------------------------------------------


def discover_players() -> tuple[list[str], str]:
    """Return (sorted_players_newest_first, default_player)."""
    cfg = const_json_loader[CONFIG_JSON].copy()
    if not cfg.get("multi_user", True):
        return ["default"], "default"

    root = Path(MULTI_USER_SAV_DIRPATH)
    entries: list[tuple[float, str]] = []
    if root.is_dir():
        for child in root.iterdir():
            if not child.is_dir() or child.name == "replay":
                continue
            save_files = [
                child / fn
                for fn in ("pending_delta.json", "delta.json", "extra.json")
                if (child / fn).is_file()
            ]
            if not save_files:
                continue
            latest_mtime = max(sf.stat().st_mtime for sf in save_files)
            entries.append((latest_mtime, child.name))

    entries.sort(key=lambda x: (x[0], x[1]), reverse=True)
    players = [name for _, name in entries]
    default_player = players[0] if players else PlayerData.DEFAULT_TOKEN
    return players, default_player


def resolve_player_id(player_id: str | None) -> str:
    players, default_player = discover_players()
    if not player_id or player_id.strip() in ("", "default"):
        return default_player
    return player_id.strip()


def resolve_player_token_and_id(player_id: str | None) -> tuple[str, str]:
    """Resolve (raw_token, canonical_player_id) without reading player save JSON."""
    if player_id is not None and not isinstance(player_id, str):
        raise ValueError("Invalid player_id")
    if isinstance(player_id, str):
        raw_stripped = player_id.strip()
        if raw_stripped in (".", "..") or (raw_stripped and all(ch == "." for ch in raw_stripped)):
            raise ValueError(f"Invalid player_id: {player_id!r}")
    pid = resolve_player_id(player_id)
    cfg = const_json_loader[CONFIG_JSON].copy()
    if not cfg.get("multi_user", True):
        return PlayerData.DEFAULT_TOKEN, "default"

    token = pid
    if "/" not in pid and "\\" not in pid and pid not in (".", ".."):
        try:
            folder = resolve_player_subdir(MULTI_USER_SAV_DIRPATH, pid)
            if folder.is_dir() and get_username_by_token(pid) != pid:
                unquoted = urllib.parse.unquote(pid)
                if get_username_by_token(unquoted) == pid:
                    token = unquoted
        except ValueError:
            pass

    actual_pid = get_username_by_token(token)
    resolve_player_subdir(MULTI_USER_SAV_DIRPATH, actual_pid)
    return token, actual_pid


def resolve_actual_player_id(player_id: str | None) -> str:
    """Resolve the canonical player ID (and save lock key) without loading save files."""
    _, actual_pid = resolve_player_token_and_id(player_id)
    return actual_pid


def get_player_save_filepaths(
    player_id: str | None,
) -> tuple[str, Path, Path, Path] | None:
    """Return (actual_pid, delta_path, pending_path, extra_path) in file mode, or None in DB mode."""
    _, actual_pid = resolve_player_token_and_id(player_id)
    cfg = const_json_loader[CONFIG_JSON].copy()
    if cfg.get("multi_user", True):
        if IS_DB_READY:
            return None
        sav_dir = resolve_player_subdir(MULTI_USER_SAV_DIRPATH, actual_pid)
        extra_dir = resolve_player_subdir(MULTI_EXTRA_SAVE_DIRPATH, actual_pid)
        return (
            actual_pid,
            sav_dir / "delta.json",
            sav_dir / "pending_delta.json",
            extra_dir / "extra.json",
        )
    return (
        "default",
        Path(SAV_DELTA_JSON),
        Path(SAV_PENDING_DELTA_JSON),
        Path(EXTRA_SAVE_FILEPATH),
    )


async def load_player_data(player_id: str | None) -> tuple[str, PlayerData]:
    token, actual_pid = resolve_player_token_and_id(player_id)
    pd = await PlayerData.create(player_id=token)
    return actual_pid, pd


@asynccontextmanager
async def locked_player_data(
    player_id: str | None,
) -> AsyncIterator[tuple[str, PlayerData]]:
    """Acquire the cross-process per-player save lock around load -> mutate -> save."""
    token, actual_pid = resolve_player_token_and_id(player_id)
    async with async_player_save_lock(actual_pid):
        pd = await PlayerData.create(player_id=token)
        yield actual_pid, pd


# ---------------------------------------------------------------------------
# Global Config Read/Update
# ---------------------------------------------------------------------------


def get_admin_config() -> dict[str, Any]:
    cfg = const_json_loader[CONFIG_JSON].copy()
    ver = const_json_loader[VERSION_JSON].copy()
    return {
        "faketime": cfg.get("faketime", -1),
        "include_special_ops_in_box": bool(cfg.get("include_special_ops_in_box", True)),
        "auto_sl": bool(cfg.get("auto_sl", False)),
        "crisis_v2_season": ver.get("crisis_v2_season"),
        "tower_season": ver.get("tower_season"),
    }


def update_admin_config(patch: dict[str, Any]) -> dict[str, Any]:
    cfg_dirty = False
    ver_dirty = False

    cfg = const_json_loader[CONFIG_JSON].copy()
    ver = const_json_loader[VERSION_JSON].copy()

    if "faketime" in patch and patch["faketime"] is not None:
        new_ft = int(patch["faketime"])
        cfg["faketime"] = new_ft
        faketime_mod.FAKETIME = new_ft
        cfg_dirty = True

    if (
        "include_special_ops_in_box" in patch
        and patch["include_special_ops_in_box"] is not None
    ):
        cfg["include_special_ops_in_box"] = bool(patch["include_special_ops_in_box"])
        cfg_dirty = True

    if "auto_sl" in patch and patch["auto_sl"] is not None:
        cfg["auto_sl"] = bool(patch["auto_sl"])
        cfg_dirty = True

    if "crisis_v2_season" in patch:
        val = patch["crisis_v2_season"]
        ver["crisis_v2_season"] = str(val) if val not in (None, "") else ""
        ver_dirty = True

    if "tower_season" in patch:
        val = patch["tower_season"]
        ver["tower_season"] = str(val) if val not in (None, "") else None
        ver_dirty = True

    if cfg_dirty:
        _atomic_write_json(CONFIG_JSON, cfg)
        const_json_loader[CONFIG_JSON].load_json_obj()

    if ver_dirty:
        _atomic_write_json(VERSION_JSON, ver)
        const_json_loader[VERSION_JSON].load_json_obj()

    return get_admin_config()


# ---------------------------------------------------------------------------
# Roguelike State Inspection
# ---------------------------------------------------------------------------


def _build_module_summary(theme: str, module: dict[str, Any]) -> dict[str, Any]:
    summary: dict[str, Any] = {"keys": list(module.keys())}

    if "dice" in module and isinstance(module["dice"], dict):
        summary["dice"] = int(module["dice"].get("count") or 0)
        summary["dice_id"] = module["dice"].get("id")
    if "san" in module and isinstance(module["san"], dict):
        summary["sanity"] = int(module["san"].get("sanity") or 0)

    if "chaos" in module and isinstance(module["chaos"], dict):
        chaos = module["chaos"]
        summary["chaos"] = int(chaos.get("value") or 0)
        summary["chaos_level"] = int(chaos.get("level") or 0)
        summary["chaos_max"] = int(chaos.get("curMaxValue") or 8)
    if "vision" in module and isinstance(module["vision"], dict):
        summary["anti_interference"] = int(module["vision"].get("value") or 0)
    elif "antiInterference" in module:
        summary["anti_interference"] = int(module.get("antiInterference") or 0)

    if "fragment" in module and isinstance(module["fragment"], dict):
        frag = module["fragment"]
        fragments = frag.get("fragments") or {}
        unused = sum(
            1
            for f in fragments.values()
            if isinstance(f, dict) and not f.get("used", False)
        )
        summary["fragment_count"] = unused
        summary["fragment_total"] = len(fragments)
        summary["total_weight"] = int(frag.get("totalWeight") or 0)
        summary["limit_weight"] = int(frag.get("limitWeight") or 0)
        if "inspiration" in frag:
            summary["inspiration"] = int(frag.get("inspiration") or 0)
    if "inspiration" in module:
        summary["inspiration"] = int(module.get("inspiration") or 0)

    if "copper" in module and isinstance(module["copper"], dict):
        copper = module["copper"]
        bag = copper.get("bag") or {}
        summary["copper_count"] = len(bag) if isinstance(bag, dict) else 0
        summary["copper_redraw_cost"] = int(copper.get("redrawCost") or 0)
        summary["copper_freeze_cnt"] = int(copper.get("redrawFreezeCnt") or 0)
        summary["copper_refresh"] = int(copper.get("redrawFreeCnt") or 0)
    if "wrath" in module and isinstance(module["wrath"], dict):
        wraths = module["wrath"].get("wraths") or []
        summary["wrath_count"] = len(wraths) if isinstance(wraths, list) else 0

    if "gridZone" in module and isinstance(module["gridZone"], dict):
        gz = module["gridZone"]
        summary["action_point"] = int(gz.get("stepRemain") or 0)
    if "scrap" in module and isinstance(module["scrap"], dict):
        inv = module["scrap"].get("inventory") or {}
        summary["scrap_count"] = len(inv) if isinstance(inv, dict) else 0
    if "weather" in module and isinstance(module["weather"], dict):
        summary["weather"] = module["weather"].get("currentMain") or ""

    return summary


def get_rlv2_state(player_data: PlayerData, player_id: str) -> dict[str, Any]:
    current = player_data["rlv2"]["current"].copy()
    if not is_rlv2_active(current):
        return {
            "ok": True,
            "player_id": player_id,
            "active": False,
            "theme": "",
            "theme_name": "",
            "mode": "NONE",
            "modeGrade": 0,
            "state": "NONE",
            "zone": 0,
            "gold": 0,
            "hope": 0,
            "hp_current": 0,
            "hp_max": 0,
            "shield": 0,
            "capacity": 0,
            "population_cost": 0,
            "population_max": 0,
            "level": 1,
            "exp": 0,
            "relics": [],
            "troop_chars": [],
            "module_summary": {},
            "pending_types": [],
            "recruit_tickets": [],
        }

    rt = const_json_loader[ROGUELIKE_TOPIC_TABLE]
    ct = const_json_loader[CHARACTER_TABLE]

    game = current.get("game") or {}
    player = current.get("player") or {}
    prop = player.get("property") or {}
    hp = prop.get("hp") or {}
    pop = prop.get("population") or {}
    cursor = player.get("cursor") or {}
    inv = current.get("inventory") or {}
    troop = current.get("troop") or {}
    module = current.get("module") or {}

    theme = str(game.get("theme") or "")
    theme_name = (
        str(rt["topics"][theme]["name"])
        if theme in rt["topics"] and "name" in rt["topics"][theme]
        else theme
    )

    theme_items = (
        rt["details"][theme]["items"]
        if theme in rt["details"] and "items" in rt["details"][theme]
        else None
    )

    relics_list: list[dict[str, Any]] = []
    for idx, relic_entry in (inv.get("relic") or {}).items():
        if not isinstance(relic_entry, dict):
            continue
        rid = str(relic_entry.get("id") or "")
        item_info = (
            theme_items[rid].copy()
            if theme_items is not None and rid in theme_items
            else {}
        )
        count_val = int(relic_entry.get("count") or 1)
        layer_val = int(relic_entry.get("layer", count_val))
        relics_list.append(
            {
                "index": str(relic_entry.get("index") or idx),
                "id": rid,
                "name": str(item_info.get("name") or rid),
                "usage": str(item_info.get("usage") or ""),
                "desc": str(item_info.get("description") or ""),
                "count": count_val,
                "layer": layer_val,
                "ts": int(relic_entry.get("ts") or 0),
            }
        )

    troop_chars: list[dict[str, Any]] = []
    for inst_id, ch in (troop.get("chars") or {}).items():
        if not isinstance(ch, dict):
            continue
        cid = str(ch.get("charId") or "")
        c_info = ct[cid].copy() if cid in ct else {}
        prof = str(c_info.get("profession") or "")
        skills_src = ch.get("skills") or []
        if not skills_src and isinstance(ch.get("tmpl"), dict):
            cur_tmpl = ch.get("currentTmpl")
            if cur_tmpl and cur_tmpl in ch["tmpl"]:
                skills_src = ch["tmpl"][cur_tmpl].get("skills") or []
        troop_chars.append(
            {
                "inst_id": str(ch.get("instId") or inst_id),
                "char_id": cid,
                "name": str(c_info.get("name") or cid),
                "rarity": str(c_info.get("rarity") or ""),
                "profession": prof,
                "profession_cn": PROFESSION_CN.get(prof, prof),
                "evolve": int(ch.get("evolvePhase") or 0),
                "level": int(ch.get("level") or 1),
                "type": str(ch.get("type") or "NORMAL"),
                "population": int(ch.get("population") or 0),
                "char_buff": list(ch.get("charBuff") or []),
                "skills": [
                    {
                        "skill_id": s.get("skillId"),
                        "unlock": s.get("unlock", 0),
                        "specialize_level": s.get("specializeLevel", 0),
                    }
                    for s in skills_src
                    if isinstance(s, dict)
                ],
                "current_equip": ch.get("currentEquip"),
            }
        )
    troop_chars.sort(
        key=lambda x: (int(x["inst_id"]) if x["inst_id"].isdigit() else 999999)
    )

    recruit_tickets: list[dict[str, Any]] = []
    for tid, tobj in (inv.get("recruit") or {}).items():
        if not isinstance(tobj, dict):
            continue
        t_item_id = str(tobj.get("id") or "")
        t_info = (
            theme_items[t_item_id].copy()
            if theme_items is not None and t_item_id in theme_items
            else {}
        )
        recruit_tickets.append(
            {
                "index": str(tobj.get("index") or tid),
                "id": t_item_id,
                "name": str(t_info.get("name") or t_item_id),
                "state": int(tobj.get("state") or 0),
                "from": str(tobj.get("from") or ""),
            }
        )

    pending_types = [
        str(p.get("type") or "")
        for p in (player.get("pending") or [])
        if isinstance(p, dict)
    ]

    pop_cost = int(pop.get("cost") or 0)
    pop_max = int(pop.get("max") or 0)

    return {
        "ok": True,
        "player_id": player_id,
        "active": True,
        "theme": theme,
        "theme_name": theme_name,
        "mode": str(game.get("mode") or "NORMAL"),
        "modeGrade": int(game.get("modeGrade") or 0),
        "state": str(player.get("state") or ""),
        "zone": int(cursor.get("zone") or 0),
        "gold": int(prop.get("gold") or 0),
        "hope": max(0, pop_max - pop_cost),
        "hp_current": int(hp.get("current") or 0),
        "hp_max": int(hp.get("max") or 0),
        "shield": int(prop.get("shield") or 0),
        "capacity": int(prop.get("capacity") or 0),
        "population_cost": pop_cost,
        "population_max": pop_max,
        "level": int(prop.get("level") or 1),
        "exp": int(prop.get("exp") or 0),
        "relics": relics_list,
        "troop_chars": troop_chars,
        "module_summary": _build_module_summary(theme, module),
        "pending_types": pending_types,
        "recruit_tickets": recruit_tickets,
    }


# ---------------------------------------------------------------------------
# Roguelike Property Mutation
# ---------------------------------------------------------------------------


def _require_active_run(player_data: PlayerData) -> dict[str, Any]:
    current = player_data["rlv2"]["current"].copy()
    if not is_rlv2_active(current):
        raise ValueError("No active roguelike run")
    return current


def mutate_rlv2_property(player_data: PlayerData, payload: dict[str, Any]) -> None:
    current = _require_active_run(player_data)
    cur_overlay = player_data["rlv2"]["current"]
    prop = cur_overlay["player"]["property"]
    prop_copy = current["player"]["property"]

    if payload.get("gold") is not None:
        prop["gold"] = max(0, int(payload["gold"]))

    if payload.get("shield") is not None:
        prop["shield"] = max(0, int(payload["shield"]))

    if payload.get("capacity") is not None:
        prop["capacity"] = max(1, int(payload["capacity"]))

    if payload.get("level") is not None:
        prop["level"] = max(1, int(payload["level"]))

    if payload.get("exp") is not None:
        prop["exp"] = max(0, int(payload["exp"]))

    hp_cur_val = payload.get("hp_current")
    hp_max_val = payload.get("hp_max")
    cur_hp = int((prop_copy.get("hp") or {}).get("current") or 0)
    cur_hp_max = int((prop_copy.get("hp") or {}).get("max") or 1)
    if hp_max_val is not None:
        cur_hp_max = max(1, int(hp_max_val))
        prop["hp"]["max"] = cur_hp_max
    if hp_cur_val is not None:
        cur_hp = max(0, int(hp_cur_val))
        if cur_hp > cur_hp_max and hp_max_val is None:
            prop["hp"]["max"] = cur_hp
        prop["hp"]["current"] = cur_hp

    pop_cost_val = payload.get("population_cost")
    pop_max_val = payload.get("population_max")
    hope_val = payload.get("hope")
    cur_pop_cost = int((prop_copy.get("population") or {}).get("cost") or 0)
    if pop_cost_val is not None:
        cur_pop_cost = max(0, int(pop_cost_val))
        prop["population"]["cost"] = cur_pop_cost
    if pop_max_val is not None:
        prop["population"]["max"] = max(0, int(pop_max_val))
    elif hope_val is not None:
        prop["population"]["max"] = cur_pop_cost + max(0, int(hope_val))

    if payload.get("mode_grade") is not None:
        grade = max(0, int(payload["mode_grade"]))
        cur_overlay["game"]["modeGrade"] = grade
        cur_overlay["game"]["equivalentGrade"] = grade

    # Theme-specific module mutations
    module_keys = (
        "dice",
        "sanity",
        "anti_interference",
        "chaos",
        "fragment_count",
        "inspiration",
        "copper_refresh",
        "action_point",
    )
    if any(payload.get(k) is not None for k in module_keys):
        module = deepcopy(current.get("module") or {})
        now_ts = int(time.time())

        if payload.get("dice") is not None:
            dice_mod = dict(module.get("dice") or {"id": "rogue_2_dice_1", "count": 0})
            dice_mod["count"] = max(0, int(payload["dice"]))
            module["dice"] = dice_mod

        if payload.get("sanity") is not None:
            san_mod = dict(module.get("san") or {"sanity": 100})
            san_mod["sanity"] = max(0, int(payload["sanity"]))
            module["san"] = san_mod

        if payload.get("anti_interference") is not None:
            val = max(0, int(payload["anti_interference"]))
            vis_mod = dict(module.get("vision") or {})
            vis_mod["value"] = val
            module["vision"] = vis_mod
            module["antiInterference"] = val

        if payload.get("chaos") is not None:
            val = max(0, int(payload["chaos"]))
            chaos_mod = dict(
                module.get("chaos")
                or {"level": 0, "value": 0, "curMaxValue": 8, "chaosList": []}
            )
            chaos_mod["value"] = val
            if val == 0:
                chaos_mod["level"] = 0
                chaos_mod["chaosList"] = []
            module["chaos"] = chaos_mod

        if payload.get("fragment_count") is not None:
            target_cnt = max(0, min(50, int(payload["fragment_count"])))
            frag_mod = dict(
                module.get("fragment")
                or {
                    "totalWeight": 0,
                    "limitWeight": 12,
                    "overWeight": 18,
                    "fragments": {},
                    "troopWeight": 0,
                }
            )
            fragments = dict(frag_mod.get("fragments") or {})
            unused_keys = [
                k
                for k, v in fragments.items()
                if isinstance(v, dict) and not v.get("used", False)
            ]
            if len(unused_keys) < target_cnt:
                idx = len(fragments) + 1
                need = target_cnt - len(unused_keys)
                for i in range(need):
                    while f"f_{idx}" in fragments:
                        idx += 1
                    key = f"f_{idx}"
                    fragments[key] = {
                        "index": key,
                        "id": f"rogue_4_fragment_I_{(i % 3) + 1}",
                        "used": false,
                        "ts": now_ts,
                        "weight": 1,
                        "value": 3,
                        "ei": -1,
                    }
                    idx += 1
            elif len(unused_keys) > target_cnt:
                for drop_key in unused_keys[target_cnt:]:
                    fragments.pop(drop_key, None)

            total_w = sum(
                int(v.get("weight") or 0)
                for v in fragments.values()
                if isinstance(v, dict) and not v.get("used", False)
            )
            frag_mod["fragments"] = fragments
            frag_mod["totalWeight"] = total_w
            frag_mod["limitWeight"] = max(int(frag_mod.get("limitWeight") or 4), total_w + 6)
            frag_mod["overWeight"] = max(
                int(frag_mod.get("overWeight") or 6), frag_mod["limitWeight"] + 6
            )
            module["fragment"] = frag_mod

        if payload.get("inspiration") is not None:
            val = max(0, int(payload["inspiration"]))
            module["inspiration"] = val
            if isinstance(module.get("fragment"), dict):
                module["fragment"]["inspiration"] = val

        if payload.get("copper_refresh") is not None:
            val = max(0, int(payload["copper_refresh"]))
            copper_mod = dict(
                module.get("copper")
                or {"bag": {}, "redrawCost": 1, "redrawFreezeCnt": 0}
            )
            copper_mod["redrawFreeCnt"] = val
            copper_mod["redrawFreezeCnt"] = 0
            if val > 0:
                copper_mod["redrawCost"] = 0
            module["copper"] = copper_mod

        if payload.get("action_point") is not None:
            val = max(0, int(payload["action_point"]))
            gz_mod = dict(module.get("gridZone") or {"zones": {}, "stepRemain": val})
            gz_mod["stepRemain"] = val
            gz_mod["needConfirmStepZero"] = false
            module["gridZone"] = gz_mod

        replace_overlay_dict(cur_overlay, "module", module)


# ---------------------------------------------------------------------------
# Catalog & Dynamic Theme Presets
# ---------------------------------------------------------------------------


def _get_theme_items(theme: str) -> dict[str, dict[str, Any]]:
    rt = const_json_loader[ROGUELIKE_TOPIC_TABLE]
    if theme not in rt["details"]:
        raise ValueError(f"Unknown roguelike theme: {theme}")
    return rt["details"][theme]["items"].copy()


def search_rlv2_catalog(
    theme: str = "rogue_5",
    q: str = "",
    kind: str = "relic",
    limit: int = 80,
) -> dict[str, Any]:
    items = _get_theme_items(theme)
    limit = max(1, min(500, int(limit)))
    kind_norm = (kind or "relic").strip().lower()
    terms = [t.lower() for t in (q or "").strip().split() if t]

    kind_map = {
        "relic": {"RELIC"},
        "ticket": {"RECRUIT_TICKET", "UPGRADE_TICKET", "CUSTOM_TICKET"},
        "capsule": {
            "CAPSULE",
            "ACTIVE_TOOL",
            "EXPLORE_TOOL",
            "TOTEM",
            "FRAGMENT",
            "WRATH",
            "SCRAP",
            "LEGACY",
            "COPPER",
            "COPPER_BUFF",
        },
    }
    allowed_types = kind_map.get(kind_norm)

    results: list[dict[str, Any]] = []
    for item_id, item_obj in items.items():
        if not isinstance(item_obj, dict):
            continue
        item_type = str(item_obj.get("type") or "")
        if allowed_types is not None and item_type not in allowed_types:
            continue

        name = str(item_obj.get("name") or "")
        usage = str(item_obj.get("usage") or "")
        desc = str(item_obj.get("description") or "")

        if terms:
            haystack = f"{item_id} {name} {usage} {desc}".lower()
            if not all(t in haystack for t in terms):
                continue

        results.append(
            {
                "id": item_id,
                "name": name,
                "type": item_type,
                "subType": str(item_obj.get("subType") or "NONE"),
                "rarity": str(item_obj.get("rarity") or ""),
                "usage": usage,
                "desc": desc,
                "sortId": int(item_obj.get("sortId") or 0),
            }
        )

    results.sort(key=lambda x: (x["sortId"], x["id"]))
    total = len(results)
    trimmed = [
        {k: v for k, v in item.items() if k != "sortId"} for item in results[:limit]
    ]
    return {
        "ok": True,
        "theme": theme,
        "kind": kind_norm,
        "total": total,
        "items": trimmed,
    }


def _is_curse_relic(item_id: str, item_obj: dict[str, Any]) -> bool:
    if "_curse_" in item_id or "_relic_c" in item_id:
        return True
    usage = str(item_obj.get("usage") or "")
    bad_markers = (
        "所有敌方单位的攻击力",
        "所有敌人的攻击力",
        "所有敌人攻击速度+",
        "所有敌方单位的攻击速度+",
        "失去1源石锭",
        "防御力-40%",
        "无法开启技能",
    )
    return any(m in usage for m in bad_markers)


def _match_preset_relics(
    relics: list[tuple[str, dict[str, Any]]],
    priority_names: list[str],
    fallback_keywords: list[str],
    max_count: int = 8,
    allow_negative: bool = False,
) -> list[dict[str, Any]]:
    picked: list[dict[str, Any]] = []
    picked_ids: set[str] = set()
    picked_names: set[str] = set()

    def _add(iid: str, io: dict[str, Any]) -> None:
        if iid in picked_ids:
            return
        name = str(io.get("name") or iid)
        picked_ids.add(iid)
        picked_names.add(name)
        picked.append(
            {
                "id": iid,
                "name": name,
                "usage": str(io.get("usage") or ""),
            }
        )

    # Pass 1: priority canonical CN names
    for target in priority_names:
        if len(picked) >= max_count:
            break
        for iid, io in relics:
            name = str(io.get("name") or "")
            if target in name and name not in picked_names:
                _add(iid, io)
                break

    # Pass 2: dynamic keyword scan on name / usage
    if len(picked) < max_count:
        for iid, io in relics:
            if len(picked) >= max_count:
                break
            if iid in picked_ids:
                continue
            if not allow_negative and _is_curse_relic(iid, io):
                continue
            name = str(io.get("name") or "")
            usage = str(io.get("usage") or "")
            if name in picked_names:
                continue
            if any(kw in name or kw in usage for kw in fallback_keywords):
                _add(iid, io)

    return picked


def get_rlv2_presets(theme: str = "rogue_5") -> dict[str, Any]:
    items = _get_theme_items(theme)
    relics = [
        (iid, io)
        for iid, io in items.items()
        if isinstance(io, dict) and io.get("type") == "RELIC"
    ]
    relics.sort(key=lambda x: (int(x[1].get("sortId") or 0), x[0]))

    preset_defs = [
        {
            "id": "king_set",
            "name": "国王套",
            "desc": "1血触发高额攻速/攻击/回技力/护盾转化（缺国王件的主题自动回退为护盾/低血爆发套）",
            "priority": [
                "国王的新枪",
                "诸王的冠冕",
                "国王的护戒",
                "国王的铠甲",
                "国王的延伸",
                "国王的圆饼",
                "国王的枝条",
                "国王的水晶",
            ],
            "fallback": [
                "国王",
                "诸王",
                "目标生命为1",
                "目标生命值为1",
                "湖中神盾",
                "紧急活性剂",
                "《旧高卢地名源流考》",
                "药枚",
            ],
            "max_count": 6,
        },
        {
            "id": "aspd_god",
            "name": "攻速爆表",
            "desc": "金酒之杯/投币玩具领衔的全队攻速拉满组合（配高源石锭瞬间起飞）",
            "priority": [
                "金酒之杯",
                "投币玩具",
                "国王的新枪",
                "残弩-神速",
                "医者-妙手",
                "疗养特供卡",
                "“海洋的脉搏”",
                "紧急活性剂",
                "三尺万象",
                "“撕咬的渴望”",
            ],
            "fallback": [
                "所有我方单位的攻击速度+",
                "所有我方干员的攻击速度+",
                "所有干员的攻击速度+",
                "攻速+",
                "攻击速度+",
            ],
            "max_count": 7,
        },
        {
            "id": "rich_bank",
            "name": "无限印钞",
            "desc": "商店半价 + 源石锭暴涨 + 掉落加成，直接财富自由",
            "priority": [
                "锈蚀的铁锤",
                "金酒之杯",
                "至宝指环",
                "源私钥",
                "无瑕宝玉",
                "失落之钥",
                "演员的首饰盒",
                "古旧钱币",
                "骑士长枪专业版",
                "友谊之证",
            ],
            "fallback": [
                "源石锭-50%",
                "源石锭+50%",
                "源石锭+30%",
                "立即获得源石锭+",
                "立刻获得99源石锭",
                "源石锭+",
            ],
            "max_count": 7,
        },
        {
            "id": "stat_god",
            "name": "全员神装",
            "desc": "真伤翻倍 + 全员攻防血/开局爆费/技力全方位数值碾压",
            "priority": [
                "“文明的存续”",
                "“静音小队”",
                "老近卫军之锋",
                "缠梦古堡模型",
                "古堡的子嗣",
                "特级馥郁咖啡豆",
                "贵族刺剑",
                "显圣吊坠",
                "皇帝的恩宠",
            ],
            "fallback": [
                "真实伤害+150%",
                "所有我方单位的攻击力+",
                "所有我方近战单位的攻击力+",
                "所有我方远程单位的攻击力+",
                "所有我方单位的最大生命+",
            ],
            "max_count": 8,
        },
        {
            "id": "summon_god",
            "name": "召唤/衍生流",
            "desc": "召唤物免部署位 + 降费增伤，令/迷迭香/傀影/机械召唤快乐套",
            "priority": [
                "散轶诗简",
                "衍生者终端-超级改",
                "空羽兽",
                "束伥索",
                "伥物房账簿",
                "故履",
                "支柱-次要战场",
                "天师锦囊",
            ],
            "fallback": [
                "召唤物",
                "【辅助】干员",
                "装置",
            ],
            "max_count": 6,
        },
    ]

    presets: list[dict[str, Any]] = []
    for pdef in preset_defs:
        matched = _match_preset_relics(
            relics=relics,
            priority_names=pdef["priority"],
            fallback_keywords=pdef["fallback"],
            max_count=pdef["max_count"],
        )
        presets.append(
            {
                "id": pdef["id"],
                "name": pdef["name"],
                "desc": pdef["desc"],
                "relic_ids": [r["id"] for r in matched],
                "relics": matched,
            }
        )

    return {
        "ok": True,
        "theme": theme,
        "presets": presets,
    }


# ---------------------------------------------------------------------------
# Relics Mutation
# ---------------------------------------------------------------------------


def _next_relic_key(relic_inv: dict[str, Any]) -> str:
    idx = 0
    while f"r_{idx}" in relic_inv:
        idx += 1
    return f"r_{idx}"


def mutate_rlv2_relics(player_data: PlayerData, payload: dict[str, Any]) -> dict[str, Any]:
    current = _require_active_run(player_data)
    cur_overlay = player_data["rlv2"]["current"]
    theme = str((current.get("game") or {}).get("theme") or "rogue_5")
    action = str(payload.get("action") or "").strip().lower()

    relic_inv = deepcopy((current.get("inventory") or {}).get("relic") or {})
    now_ts = int(time.time())
    affected: list[str] = []

    if action == "add":
        ids: list[str] = []
        if payload.get("relic_id"):
            ids.append(str(payload["relic_id"]))
        if isinstance(payload.get("relic_ids"), list):
            ids.extend(str(x) for x in payload["relic_ids"] if x)
        if not ids:
            raise ValueError("relic_id or relic_ids is required")

        count = max(1, int(payload.get("count") or 1))
        layer = payload.get("layer")

        for rid in ids:
            key = _next_relic_key(relic_inv)
            entry: dict[str, Any] = {
                "index": key,
                "id": rid,
                "count": count,
                "ts": now_ts,
            }
            if layer is not None:
                entry["layer"] = max(1, int(layer))
            relic_inv[key] = entry
            affected.append(rid)

        replace_overlay_dict(cur_overlay["inventory"], "relic", relic_inv)
        return {"action": "add", "added": affected}

    if action == "remove":
        targets: set[str] = set()
        if payload.get("relic_id"):
            targets.add(str(payload["relic_id"]))
        if isinstance(payload.get("relic_ids"), list):
            targets.update(str(x) for x in payload["relic_ids"] if x)
        if not targets:
            raise ValueError("relic_id or relic_ids is required")

        to_delete = [
            k
            for k, v in relic_inv.items()
            if k in targets or (isinstance(v, dict) and str(v.get("id") or "") in targets)
        ]
        for k in to_delete:
            entry = relic_inv.pop(k, None)
            affected.append(str(entry.get("id") if isinstance(entry, dict) else k))

        replace_overlay_dict(cur_overlay["inventory"], "relic", relic_inv)
        return {"action": "remove", "removed": affected}

    if action == "set_layer":
        target = str(payload.get("relic_id") or "").strip()
        if not target:
            raise ValueError("relic_id is required for set_layer")
        layer_val = max(1, int(payload.get("layer") or payload.get("count") or 1))

        updated_any = False
        for k, v in relic_inv.items():
            if not isinstance(v, dict):
                continue
            if k == target or str(v.get("id") or "") == target:
                v["layer"] = layer_val
                v["count"] = layer_val
                affected.append(str(v.get("id") or k))
                updated_any = True

        if not updated_any:
            key = _next_relic_key(relic_inv)
            relic_inv[key] = {
                "index": key,
                "id": target,
                "count": layer_val,
                "layer": layer_val,
                "ts": now_ts,
            }
            affected.append(target)

        replace_overlay_dict(cur_overlay["inventory"], "relic", relic_inv)
        return {"action": "set_layer", "layer": layer_val, "updated": affected}

    if action == "apply_preset":
        preset_id = str(payload.get("preset_id") or "").strip()
        presets_resp = get_rlv2_presets(theme)
        preset_obj = next(
            (p for p in presets_resp["presets"] if p["id"] == preset_id), None
        )
        if preset_obj is None:
            raise ValueError(f"Unknown preset_id: {preset_id}")

        owned_ids = {
            str(v.get("id") or "")
            for v in relic_inv.values()
            if isinstance(v, dict)
        }
        for rid in preset_obj["relic_ids"]:
            if rid in owned_ids:
                continue
            key = _next_relic_key(relic_inv)
            relic_inv[key] = {
                "index": key,
                "id": rid,
                "count": 1,
                "ts": now_ts,
            }
            owned_ids.add(rid)
            affected.append(rid)

        replace_overlay_dict(cur_overlay["inventory"], "relic", relic_inv)
        return {
            "action": "apply_preset",
            "preset_id": preset_id,
            "added": affected,
        }

    raise ValueError(f"Unsupported relic action: {action}")


# ---------------------------------------------------------------------------
# Troop Mutation (max_all / inject_char / remove_char / set_buff)
# ---------------------------------------------------------------------------


def _maximize_char_fields(char_obj: dict[str, Any], is_rlv2: bool = True) -> dict[str, Any]:
    ct = const_json_loader[CHARACTER_TABLE]
    uniequip_table = const_json_loader[UNIEQUIP_TABLE]
    char_patch_table = const_json_loader[CHAR_PATCH_TABLE]
    skin_table = const_json_loader[SKIN_TABLE]

    cid = str(char_obj.get("charId") or "")
    if cid not in ct:
        return char_obj

    c_def = ct[cid].copy()
    phases = c_def.get("phases") or []
    max_evolve = max(0, len(phases) - 1)
    max_level = int(phases[-1]["maxLevel"]) if phases else 1
    pot_ranks = c_def.get("potentialRanks") or []
    max_pot = min(5, len(pot_ranks)) if pot_ranks else 0

    char_obj["evolvePhase"] = max_evolve
    char_obj["level"] = max_level
    char_obj["exp"] = 0
    char_obj["mainSkillLvl"] = 7
    char_obj["potentialRank"] = max_pot

    if is_rlv2:
        char_obj["upgradeLimited"] = false
        char_obj["upgradePhase"] = 1 if max_evolve >= 2 else 0
        char_obj["isUpgrade"] = true

    def _build_max_skills(skill_defs: list[dict[str, Any]]) -> list[dict[str, Any]]:
        out = []
        for s_def in skill_defs:
            out.append(
                {
                    "skillId": s_def["skillId"],
                    "unlock": 1,
                    "state": 0,
                    "specializeLevel": len(s_def.get("levelUpCostCond") or []),
                    "completeUpgradeTime": -1,
                }
            )
        return out

    def _build_max_equip(target_id: str) -> tuple[dict[str, Any], str | None]:
        equips: dict[str, Any] = {}
        current_eq: str | None = None
        if target_id in uniequip_table["charEquip"]:
            eq_list = uniequip_table["charEquip"][target_id].copy()
            for eq_id in eq_list:
                eq_lvl = 1 if str(eq_id).startswith("uniequip_001_") else 3
                equips[eq_id] = {"hide": 0, "locked": 0, "level": eq_lvl}
            if eq_list:
                current_eq = eq_list[-1]
        return equips, current_eq

    if isinstance(char_obj.get("tmpl"), dict) and cid in char_patch_table["infos"]:
        for tmpl_id, tmpl_entry in char_obj["tmpl"].items():
            if not isinstance(tmpl_entry, dict):
                continue
            if tmpl_id == cid:
                s_defs = c_def.get("skills") or []
            elif tmpl_id in char_patch_table["patchChars"]:
                s_defs = char_patch_table["patchChars"][tmpl_id]["skills"].copy()
            else:
                s_defs = []
            tmpl_entry["skills"] = _build_max_skills(s_defs)
            tmpl_entry["defaultSkillIndex"] = max(0, len(s_defs) - 1) if s_defs else -1
            eq_map, cur_eq = _build_max_equip(tmpl_id)
            if eq_map:
                tmpl_entry["equip"] = eq_map
                tmpl_entry["currentEquip"] = cur_eq
    else:
        s_defs = c_def.get("skills") or []
        char_obj["skills"] = _build_max_skills(s_defs)
        char_obj["defaultSkillIndex"] = max(0, len(s_defs) - 1) if s_defs else -1
        eq_map, cur_eq = _build_max_equip(cid)
        if eq_map:
            char_obj["equip"] = eq_map
            char_obj["currentEquip"] = cur_eq
        # Preserve valid skin
        if not char_obj.get("skin") and cid in skin_table["buildinEvolveMap"]:
            ev_map = skin_table["buildinEvolveMap"][cid].copy()
            for phase_i in ("2", "1", "0"):
                if phase_i in ev_map:
                    char_obj["skin"] = ev_map[phase_i]
                    break

    return char_obj


def mutate_rlv2_troop(player_data: PlayerData, payload: dict[str, Any]) -> dict[str, Any]:
    current = _require_active_run(player_data)
    cur_overlay = player_data["rlv2"]["current"]
    action = str(payload.get("action") or "").strip().lower()
    chars_dict = deepcopy((current.get("troop") or {}).get("chars") or {})

    if action == "max_all":
        upgraded = 0
        for inst_id, ch in chars_dict.items():
            if not isinstance(ch, dict):
                continue
            chars_dict[inst_id] = _maximize_char_fields(ch, is_rlv2=True)
            upgraded += 1
        replace_overlay_dict(cur_overlay["troop"], "chars", chars_dict)
        return {"action": "max_all", "upgraded": upgraded}

    if action == "inject_char":
        char_id = str(payload.get("char_id") or "").strip()
        if not char_id or not is_char_id(char_id):
            raise ValueError("Valid char_id is required")
        ct = const_json_loader[CHARACTER_TABLE]
        if char_id not in ct:
            raise ValueError(f"Unknown char_id: {char_id}")

        free = bool(payload.get("free", True))
        inst_num = 1
        while str(inst_num) in chars_dict:
            inst_num += 1
        inst_id = str(inst_num)

        char_obj = build_special_rlv2_char_obj(
            player_data, char_id, inst_id, free=free
        )
        char_obj = _maximize_char_fields(char_obj, is_rlv2=True)
        char_obj["instId"] = inst_id
        char_obj["type"] = "FREE" if free else "NORMAL"
        char_obj["population"] = 0

        chars_dict[inst_id] = char_obj
        replace_overlay_dict(cur_overlay["troop"], "chars", chars_dict)
        return {
            "action": "inject_char",
            "inst_id": inst_id,
            "char_id": char_id,
            "name": str(ct[char_id]["name"]),
            "free": free,
        }

    if action == "remove_char":
        inst_id = str(payload.get("inst_id") or "").strip()
        if not inst_id or inst_id not in chars_dict:
            raise ValueError(f"Operator inst_id '{inst_id}' not found in run troop")
        removed = chars_dict.pop(inst_id)
        replace_overlay_dict(cur_overlay["troop"], "chars", chars_dict)
        return {
            "action": "remove_char",
            "inst_id": inst_id,
            "char_id": removed.get("charId"),
        }

    if action == "set_buff":
        inst_id = str(payload.get("inst_id") or "").strip()
        if not inst_id or inst_id not in chars_dict:
            raise ValueError(f"Operator inst_id '{inst_id}' not found in run troop")
        buffs = payload.get("buffs")
        if buffs is None:
            buffs = payload.get("char_buff")
        if not isinstance(buffs, list):
            raise ValueError("buffs must be a list")
        chars_dict[inst_id]["charBuff"] = deepcopy(buffs)
        replace_overlay_dict(cur_overlay["troop"], "chars", chars_dict)
        return {
            "action": "set_buff",
            "inst_id": inst_id,
            "buff_count": len(buffs),
        }

    raise ValueError(f"Unsupported troop action: {action}")


# ---------------------------------------------------------------------------
# Tickets & Free Shop Refresh
# ---------------------------------------------------------------------------


def mutate_rlv2_tickets(player_data: PlayerData, payload: dict[str, Any]) -> dict[str, Any]:
    current = _require_active_run(player_data)
    cur_overlay = player_data["rlv2"]["current"]
    theme = str((current.get("game") or {}).get("theme") or "rogue_5")
    action = str(payload.get("action") or "grant").strip().lower()

    mgr = get_rlv2_manager(player_data, {}, {})

    if action == "free_shop_refresh":
        pending_plain = deepcopy((current.get("player") or {}).get("pending") or [])
        shop_idx = None
        for i, p in enumerate(pending_plain):
            if isinstance(p, dict) and p.get("type") in ("SHOP", "BATTLE_SHOP"):
                shop_idx = i
                break
        if shop_idx is None:
            raise ValueError("Not currently in a shop node")

        discount = float(payload.get("discount", 0.0))
        discount = max(0.0, min(1.0, discount))
        new_goods = mgr.get_good_lst()
        for g in new_goods:
            orig = int(g.get("priceCount") or 0)
            g["origCost"] = orig
            g["priceCount"] = int(round(orig * discount))
            g["displayPriceChg"] = g["priceCount"] != orig

        shop_src = pending_plain[shop_idx]["content"]["shop"]
        pending_plain[shop_idx]["content"]["shop"] = {
            "bank": dict(shop_src.get("bank") or {}),
            "id": shop_src.get("id") or "shop",
            "goods": new_goods,
            "_done": bool(shop_src.get("_done", False)),
            "refreshCnt": 0,
        }
        cur_overlay["player"]["pending"] = pending_plain
        return {
            "action": "free_shop_refresh",
            "goods_count": len(new_goods),
            "discount": discount,
        }

    # Default action: grant recruit ticket(s)
    rt = const_json_loader[ROGUELIKE_TOPIC_TABLE]
    tickets_table = rt["details"][theme]["recruitTickets"].copy()

    explicit_ticket_id = str(payload.get("ticket_id") or "").strip()
    profession = str(payload.get("profession") or "WARRIOR").strip().upper()
    sp = bool(payload.get("sp", True))
    free = bool(payload.get("free", True))
    count = max(1, min(10, int(payload.get("count") or 1)))
    push_pending = bool(payload.get("push_pending", True))

    if explicit_ticket_id and explicit_ticket_id in tickets_table:
        ticket_item_id = explicit_ticket_id
    else:
        if profession == "RANDOM" or profession not in VALID_PROFESSIONS:
            profession = random.choice(VALID_PROFESSIONS)
        prof_l = profession.lower()
        candidates = (
            [
                f"{theme}_recruit_ticket_{prof_l}_sp",
                f"{theme}_recruit_ticket_{prof_l}",
            ]
            if sp
            else [
                f"{theme}_recruit_ticket_{prof_l}",
                f"{theme}_recruit_ticket_{prof_l}_sp",
            ]
        )
        ticket_item_id = next((c for c in candidates if c in tickets_table), "")
        if not ticket_item_id:
            # Fallback to any profession ticket in table
            for cid, cobj in tickets_table.items():
                if isinstance(cobj, dict) and cobj.get("profession") == profession:
                    ticket_item_id = cid
                    break
        if not ticket_item_id and tickets_table:
            ticket_item_id = next(iter(tickets_table.keys()))

    if not ticket_item_id:
        raise ValueError(f"No recruit ticket found for theme {theme}")

    recruit_inv = deepcopy((current.get("inventory") or {}).get("recruit") or {})
    pending_plain = deepcopy((current.get("player") or {}).get("pending") or [])
    now_ts = int(time.time())
    granted_ids: list[str] = []

    try:
        base_char_list = mgr.get_ticket_char_obj_lst(ticket_item_id)
    except Exception:
        fallback_id = f"{theme}_recruit_ticket_warrior{'_sp' if sp else ''}"
        base_char_list = mgr.get_ticket_char_obj_lst(fallback_id)

    if free:
        for ch in base_char_list:
            ch["type"] = "FREE"
            ch["population"] = 0
            ch["upgradeLimited"] = false
            ch["upgradePhase"] = 1
            ch["isUpgrade"] = true

    idx = 1
    for _ in range(count):
        while f"t_{idx}" in recruit_inv:
            idx += 1
        tid = f"t_{idx}"
        idx += 1

        recruit_inv[tid] = {
            "index": tid,
            "id": ticket_item_id,
            "state": 1 if push_pending else 0,
            "list": deepcopy(base_char_list) if push_pending else [],
            "result": null,
            "ts": now_ts,
            "from": "gm",
            "mustExtra": 0,
            "needAssist": false,
        }
        granted_ids.append(tid)

        if push_pending:
            pending_plain.insert(
                0,
                {
                    "index": f"e_gm_{tid}",
                    "type": "RECRUIT",
                    "content": {"recruit": {"ticket": tid}},
                },
            )

    replace_overlay_dict(cur_overlay["inventory"], "recruit", recruit_inv)
    if push_pending:
        cur_overlay["player"]["pending"] = pending_plain
        cur_overlay["player"]["state"] = "PENDING"

    return {
        "action": "grant",
        "ticket_item_id": ticket_item_id,
        "granted_ticket_ids": granted_ids,
        "free": free,
        "sp": sp,
        "pushed_pending": push_pending,
    }


# ---------------------------------------------------------------------------
# Player Box GM (chars search/edit, export/import)
# ---------------------------------------------------------------------------


def search_player_chars(
    player_data: PlayerData,
    player_id: str,
    q: str = "",
    limit: int = 80,
) -> dict[str, Any]:
    ct = const_json_loader[CHARACTER_TABLE]
    chars_map = player_data["troop"]["chars"].copy()
    terms = [t.lower() for t in (q or "").strip().split() if t]
    limit = max(1, min(500, int(limit)))

    results: list[dict[str, Any]] = []
    for inst_id, ch in chars_map.items():
        if not isinstance(ch, dict):
            continue
        cid = str(ch.get("charId") or "")
        c_def = ct[cid].copy() if cid in ct else {}
        name = str(c_def.get("name") or cid)
        appellation = str(c_def.get("appellation") or "")
        prof = str(c_def.get("profession") or "")
        rarity = str(c_def.get("rarity") or "")

        if terms:
            haystack = f"{inst_id} {cid} {name} {appellation} {prof} {rarity}".lower()
            if not all(t in haystack for t in terms):
                continue

        skills_src = ch.get("skills") or []
        equip_src = ch.get("equip") or {}
        cur_equip = ch.get("currentEquip")
        if isinstance(ch.get("tmpl"), dict) and ch.get("currentTmpl") in ch["tmpl"]:
            t_obj = ch["tmpl"][ch["currentTmpl"]]
            skills_src = t_obj.get("skills") or []
            equip_src = t_obj.get("equip") or {}
            cur_equip = t_obj.get("currentEquip")

        results.append(
            {
                "inst_id": str(ch.get("instId") or inst_id),
                "char_id": cid,
                "name": name,
                "appellation": appellation,
                "rarity": rarity,
                "profession": prof,
                "profession_cn": PROFESSION_CN.get(prof, prof),
                "is_not_obtainable": bool(c_def.get("isNotObtainable", False)),
                "level": int(ch.get("level") or 1),
                "evolvePhase": int(ch.get("evolvePhase") or 0),
                "potentialRank": int(ch.get("potentialRank") or 0),
                "mainSkillLvl": int(ch.get("mainSkillLvl") or 1),
                "skills": [
                    {
                        "skillId": s.get("skillId"),
                        "unlock": s.get("unlock", 0),
                        "specializeLevel": int(s.get("specializeLevel") or 0),
                    }
                    for s in skills_src
                    if isinstance(s, dict)
                ],
                "currentEquip": cur_equip,
                "equip": {
                    eid: int(eobj.get("level") or 1)
                    for eid, eobj in equip_src.items()
                    if isinstance(eobj, dict)
                },
            }
        )

    results.sort(key=lambda x: (-int(x["rarity"][-1]) if x["rarity"].startswith("TIER_") else 0, x["char_id"]))
    return {
        "ok": True,
        "player_id": player_id,
        "total": len(results),
        "chars": results[:limit],
    }


def edit_player_char(player_data: PlayerData, payload: dict[str, Any]) -> dict[str, Any]:
    ct = const_json_loader[CHARACTER_TABLE]
    chars_overlay = player_data["troop"]["chars"]

    inst_id = payload.get("inst_id")
    char_id = payload.get("char_id")
    if inst_id is None and char_id:
        cid_str = str(char_id)
        if not is_char_id(cid_str):
            raise ValueError(f"Invalid char_id: {char_id}")
        # Prefer actual charId lookup (handles strict/merge imports where instId != char_num)
        fast_key = str(get_char_num_id(cid_str))
        matched_key: str | None = None
        if fast_key in chars_overlay:
            fast_obj = chars_overlay[fast_key].copy()
            if isinstance(fast_obj, dict) and str(fast_obj.get("charId") or "") == cid_str:
                matched_key = fast_key
        if matched_key is None:
            for k, v in chars_overlay.copy().items():
                if isinstance(v, dict) and str(v.get("charId") or "") == cid_str:
                    matched_key = str(k)
                    break
        if matched_key is None:
            raise ValueError(f"Operator '{cid_str}' not found in player box")
        inst_id = matched_key
    elif inst_id is not None:
        inst_id = str(inst_id)
    else:
        raise ValueError("char_id or inst_id is required")

    if inst_id not in chars_overlay:
        raise ValueError(f"Operator inst_id '{inst_id}' not found in player box")

    char_obj = chars_overlay[inst_id].copy()
    cid = str(char_obj.get("charId") or "")
    c_def = ct[cid].copy() if cid in ct else {}
    phases = c_def.get("phases") or []

    if payload.get("max_all"):
        char_obj = _maximize_char_fields(char_obj, is_rlv2=False)

    if payload.get("evolvePhase") is not None:
        max_ev = max(0, len(phases) - 1) if phases else 2
        ev = max(0, min(max_ev, int(payload["evolvePhase"])))
        char_obj["evolvePhase"] = ev

    if payload.get("level") is not None:
        ev_now = int(char_obj.get("evolvePhase") or 0)
        max_lv = (
            int(phases[min(ev_now, len(phases) - 1)]["maxLevel"])
            if phases
            else 90
        )
        char_obj["level"] = max(1, min(max_lv, int(payload["level"])))

    if payload.get("potentialRank") is not None:
        char_obj["potentialRank"] = max(0, min(5, int(payload["potentialRank"])))

    if payload.get("mainSkillLvl") is not None:
        char_obj["mainSkillLvl"] = max(1, min(7, int(payload["mainSkillLvl"])))

    # Locate target skills/equip container (handles Amiya tmpl too)
    if isinstance(char_obj.get("tmpl"), dict) and char_obj.get("currentTmpl") in char_obj["tmpl"]:
        target_container = char_obj["tmpl"][char_obj["currentTmpl"]]
    else:
        target_container = char_obj

    if payload.get("specializeLevel") is not None:
        spec_lv = max(0, min(3, int(payload["specializeLevel"])))
        for s in target_container.get("skills") or []:
            if isinstance(s, dict):
                s["unlock"] = 1
                s["specializeLevel"] = spec_lv

    if isinstance(payload.get("skills"), list):
        cur_skills = target_container.get("skills") or []
        for idx, s_patch in enumerate(payload["skills"]):
            if idx < len(cur_skills) and isinstance(s_patch, dict):
                if "specializeLevel" in s_patch:
                    cur_skills[idx]["specializeLevel"] = max(
                        0, min(3, int(s_patch["specializeLevel"]))
                    )
                if "unlock" in s_patch:
                    cur_skills[idx]["unlock"] = int(bool(s_patch["unlock"]))

    if payload.get("equip_level") is not None:
        eq_lv = max(1, min(3, int(payload["equip_level"])))
        eq_id = payload.get("equip_id")
        equips = target_container.get("equip") or {}
        if eq_id and eq_id in equips:
            equips[eq_id]["locked"] = 0
            equips[eq_id]["level"] = (
                1 if str(eq_id).startswith("uniequip_001_") else eq_lv
            )
            target_container["currentEquip"] = eq_id
        else:
            for k, eobj in equips.items():
                if isinstance(eobj, dict):
                    eobj["locked"] = 0
                    eobj["level"] = 1 if str(k).startswith("uniequip_001_") else eq_lv
            if eq_id:
                target_container["currentEquip"] = eq_id

    replace_overlay_dict(chars_overlay, inst_id, char_obj)
    return {
        "inst_id": inst_id,
        "char_id": cid,
        "name": str(c_def.get("name") or cid),
        "level": char_obj.get("level"),
        "evolvePhase": char_obj.get("evolvePhase"),
        "potentialRank": char_obj.get("potentialRank"),
    }


def export_player_save(player_data: PlayerData, player_id: str) -> dict[str, Any]:
    return {
        "ok": True,
        "format": "openbachelors_player_export_v1",
        "player_id": player_id,
        "exported_at": int(time.time()),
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


def import_player_save(
    player_data: PlayerData,
    payload: dict[str, Any] | list[Any],
    player_id: str = "default",
    mode: str = "strict",
    sections: dict[str, bool] | None = None,
    create_backup: bool = True,
) -> dict[str, Any]:
    return apply_save_import(
        player_data=player_data,
        player_id=player_id,
        payload=payload,
        mode=mode,
        sections=sections,
        create_backup=create_backup,
    )
