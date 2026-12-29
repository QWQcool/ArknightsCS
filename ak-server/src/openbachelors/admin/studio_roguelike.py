"""Studio S2: Roguelike Pack Maker, 20-node Custom Tech Tree, Runtime Rules & Hooks."""

from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
import random
import re
import time
from typing import Any
from uuid import uuid4

from ..const.filepath import ROGUELIKE_TOPIC_TABLE, STAGE_TABLE
from ..const.json_const import false, null, true
from ..util.const_json_loader import const_json_loader
from .snapshots import _atomic_write_json, is_rlv2_active, replace_overlay_dict


def _strict_int(val: Any, field_name: str) -> int:
    if val is None or isinstance(val, bool):
        raise ValueError(f"{field_name} must be an integer, got {val!r}")
    if isinstance(val, float) and not val.is_integer():
        raise ValueError(f"{field_name} must be an integer, got {val!r}")
    try:
        return int(val)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{field_name} must be an integer, got {val!r}") from exc

STUDIO_PACKS_DIR = Path("save/studio/roguelike_packs")
TECH_TREE_PATH = Path("save/studio/tech_tree.json")
STUDIO_RULES_PATH = Path("save/studio/runtime_rules.json")

_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
MAX_ZONES = 16
MAX_NODES_PER_ZONE = 64
MAX_RELICS = 100

NODE_TYPE_NAME_TO_INT: dict[str, int] = {
    "BATTLE": 1,
    "ELITE": 2,
    "BOSS": 4,
    "SHOP": 8,
    "REST": 16,
    "ENCOUNTER": 32,
    "TREASURE": 64,
    "ENTERTAINMENT": 128,
    "UNKNOWN": 256,
    "WISH": 512,
    "SACRIFICE": 1024,
    "EXPEDITION": 2048,
    "BATTLE_SHOP": 4096,
    "PORTAL": 8192,
    "MISSION": 16384,
    "STORY": 32768,
    "STORY_HIDDEN": 65536,
    "ALCHEMY": 131072,
    "DUEL": 262144,
    "SPECIAL_ZONE": 524288,
    "STASHED_RECRUIT": 1048576,
    "FINAL": 8388608,
    "ENTRANCE": 268435456,
}
NODE_TYPE_INT_TO_NAME: dict[int, str] = {v: k for k, v in NODE_TYPE_NAME_TO_INT.items()}
_NODE_TYPE_ALIASES: dict[str, int] = {
    "BATTLE_NORMAL": 1,
    "BATTLE_ELITE": 2,
    "BATTLE_BOSS": 4,
    "INCIDENT": 32,
    "EVENT": 32,
}

BUILTIN_PACK_IDS: tuple[str, ...] = (
    "boss_rush_allstars",
    "endless_abyss_starter",
    "gambler_blind_run",
)

DEFAULT_STUDIO_RULES: dict[str, Any] = {
    "endless_mode": False,
    "custom_seed": "",
    "chaos_blind_shop": False,
    "chaos_locked_squad": False,
    "chaos_gacha_recruit": False,
    "active_pack_id": "",
}

CUSTOM_TECH_NODES: tuple[dict[str, str], ...] = (
    # Economy (5)
    {
        "id": "eco_start_gold_30",
        "branch": "economy",
        "branch_cn": "经济",
        "name": "启动资金",
        "desc": "开局额外获得 30 源石锭",
    },
    {
        "id": "eco_battle_gold_15",
        "branch": "economy",
        "branch_cn": "经济",
        "name": "战利品掠夺",
        "desc": "每场战斗胜利额外获得 15 源石锭",
    },
    {
        "id": "eco_shop_half",
        "branch": "economy",
        "branch_cn": "经济",
        "name": "黑市折扣",
        "desc": "商店所有商品价格减半（最低 1）",
    },
    {
        "id": "eco_interest_bonus",
        "branch": "economy",
        "branch_cn": "经济",
        "name": "层间复利",
        "desc": "每次进入新楼层额外获得 25 源石锭",
    },
    {
        "id": "eco_rich_boss",
        "branch": "economy",
        "branch_cn": "经济",
        "name": "赏金猎人",
        "desc": "击败 Boss 额外获得 50 源石锭",
    },
    # Recruit (5)
    {
        "id": "rec_start_hope_10",
        "branch": "recruit",
        "branch_cn": "招募",
        "name": "希望火种",
        "desc": "开局额外获得 10 点希望",
    },
    {
        "id": "rec_battle_hope_2",
        "branch": "recruit",
        "branch_cn": "招募",
        "name": "士气高涨",
        "desc": "每场战斗胜利额外获得 2 点希望",
    },
    {
        "id": "rec_capacity_4",
        "branch": "recruit",
        "branch_cn": "招募",
        "name": "扩编小队",
        "desc": "开局编队/部署人数上限 +4",
    },
    {
        "id": "rec_free_6star_z3",
        "branch": "recruit",
        "branch_cn": "招募",
        "name": "精英增援",
        "desc": "第 3 层及以上首胜获赠 1 张免费精英招募券（每局一次）",
    },
    {
        "id": "rec_initial_ticket",
        "branch": "recruit",
        "branch_cn": "招募",
        "name": "先行征召",
        "desc": "开局额外赠送 1 张免费招募券",
    },
    # Combat (5)
    {
        "id": "cmb_start_hp_10",
        "branch": "combat",
        "branch_cn": "战斗",
        "name": "坚固防线",
        "desc": "开局目标生命及上限 +10",
    },
    {
        "id": "cmb_start_shield_10",
        "branch": "combat",
        "branch_cn": "战斗",
        "name": "额外护盾",
        "desc": "开局获得 +10 护盾",
    },
    {
        "id": "cmb_win_heal_1",
        "branch": "combat",
        "branch_cn": "战斗",
        "name": "战后休整",
        "desc": "每场战斗胜利回复 1 点目标生命",
    },
    {
        "id": "cmb_win_shield_2",
        "branch": "combat",
        "branch_cn": "战斗",
        "name": "余烬护罩",
        "desc": "每场战斗胜利额外获得 +2 护盾",
    },
    {
        "id": "cmb_king_relic",
        "branch": "combat",
        "branch_cn": "战斗",
        "name": "王者遗物",
        "desc": "开局获赠 1 件“国王”系列或主题核心藏品",
    },
    # Explore (5)
    {
        "id": "exp_vision_all",
        "branch": "explore",
        "branch_cn": "探索",
        "name": "全图视野",
        "desc": "解锁所有楼层节点视野（清除 visibility 遮罩）",
    },
    {
        "id": "exp_extra_dice_sanity",
        "branch": "explore",
        "branch_cn": "探索",
        "name": "洞察命运",
        "desc": "开局额外获得骰子/理智探索资源补给",
    },
    {
        "id": "exp_boss_relic",
        "branch": "explore",
        "branch_cn": "探索",
        "name": "首领秘藏",
        "desc": "击败 Boss 额外获赠 1 件随机藏品",
    },
    {
        "id": "exp_reroll_boost",
        "branch": "explore",
        "branch_cn": "探索",
        "name": "命运重掷",
        "desc": "开局获得额外节点/商店重掷次数加成（+5）",
    },
    {
        "id": "exp_chaos_resist",
        "branch": "explore",
        "branch_cn": "探索",
        "name": "混沌抗性",
        "desc": "战败时护盾保底为 1",
    },
)

TECH_NODE_IDS: frozenset[str] = frozenset(node["id"] for node in CUSTOM_TECH_NODES)

_BUILTIN_PACKS_CACHE: dict[str, dict[str, Any]] | None = None


def _sanitize_pack_id(raw_id: str) -> str:
    val = str(raw_id or "").strip()
    if not val or ".." in val or not _SLUG_RE.fullmatch(val):
        raise ValueError(f"Invalid pack_id: {raw_id!r}")
    return val


def make_node_id(x: int, y: int) -> str:
    return f"{y}" if x == 0 else f"{x}0{y}"


def zone_index_to_map_key(zone_index: int) -> int:
    return 1000 + (int(zone_index) - 1)


def _resolve_node_type_int(raw_type: Any) -> int:
    if isinstance(raw_type, bool):
        raise ValueError(f"Invalid node type: {raw_type!r}")
    if isinstance(raw_type, int):
        if raw_type in NODE_TYPE_INT_TO_NAME:
            return raw_type
        raise ValueError(f"Unsupported node type integer: {raw_type}")
    key = str(raw_type or "").strip().upper()
    if key in NODE_TYPE_NAME_TO_INT:
        return NODE_TYPE_NAME_TO_INT[key]
    if key in _NODE_TYPE_ALIASES:
        return _NODE_TYPE_ALIASES[key]
    if key.isdigit():
        val = int(key)
        if val in NODE_TYPE_INT_TO_NAME:
            return val
    raise ValueError(f"Unsupported node type: {raw_type!r}")


def resolve_theme_node_type_int(raw_type: Any, theme_id: str = "rogue_5") -> int:
    """Resolve abstract or integer node type into a theme-appropriate rlv2 int."""
    type_int = _resolve_node_type_int(raw_type)
    theme = str(theme_id or "rogue_5").strip() or "rogue_5"
    if type_int in (8, 4096):
        return 8 if theme == "rogue_1" else 4096
    return type_int


def normalize_node_custom_rewards(raw: Any) -> dict[str, Any] | None:
    """Validate and normalize optional per-node custom_rewards payload."""
    if raw is None or raw == {}:
        return None
    if not isinstance(raw, dict):
        raise ValueError("custom_rewards must be an object")

    out: dict[str, Any] = {}
    if raw.get("gold") is not None:
        gold = max(0, _strict_int(raw["gold"], "custom_rewards.gold"))
        if gold > 0:
            out["gold"] = gold
    if raw.get("hope") is not None:
        hope = _strict_int(raw["hope"], "custom_rewards.hope")
        if hope != 0:
            out["hope"] = hope
    if raw.get("hp") is not None:
        hp = _strict_int(raw["hp"], "custom_rewards.hp")
        if hp != 0:
            out["hp"] = hp
    if raw.get("shield") is not None:
        shield = _strict_int(raw["shield"], "custom_rewards.shield")
        if shield != 0:
            out["shield"] = shield

    for list_key, cap in (("relics", 20), ("tickets", 10), ("scrap", 10)):
        raw_lst = raw.get(list_key)
        if raw_lst is None:
            continue
        if not isinstance(raw_lst, list):
            raise ValueError(f"custom_rewards.{list_key} must be a list")
        cleaned = [str(item).strip() for item in raw_lst if str(item).strip()][:cap]
        if cleaned:
            out[list_key] = cleaned

    if raw.get("replace_default_rewards"):
        out["replace_default_rewards"] = True

    return out if out else None


# ---------------------------------------------------------------------------
# Gamedata Stage & Relic Helpers
# ---------------------------------------------------------------------------


def _get_theme_stages_dict(theme_id: str) -> dict[str, dict[str, Any]]:
    if ROGUELIKE_TOPIC_TABLE not in const_json_loader:
        return {}
    details = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"]
    if theme_id not in details:
        return {}
    raw = details[theme_id]["stages"].copy()
    return raw if isinstance(raw, dict) else {}


def _classify_rlv2_stage(stage_id: str, stage_obj: dict[str, Any]) -> tuple[str, bool]:
    if stage_obj.get("isBoss") or "_b_" in stage_id:
        return ("boss", True)
    if stage_obj.get("isElite") or "_e_" in stage_id:
        return ("elite", False)
    if "_duel_" in stage_id:
        return ("duel", False)
    return ("normal", False)


def _pick_theme_stages(theme_id: str, kind: str, count: int) -> list[str]:
    stages = _get_theme_stages_dict(theme_id)
    if not stages and theme_id != "rogue_5":
        stages = _get_theme_stages_dict("rogue_5")
    if not stages:
        return []

    primary: list[str] = []
    secondary: list[str] = []
    for sid, sobj in stages.items():
        st_kind, _ = _classify_rlv2_stage(sid, sobj)
        if st_kind == kind:
            # Prefer base variants (without _b / _c suffix) first for starter diversity
            if re.search(r"_[bc]$", sid):
                secondary.append(sid)
            else:
                primary.append(sid)
    pool = primary + secondary
    if not pool:
        pool = list(stages.keys())
    return [pool[i % len(pool)] for i in range(max(1, count))]


def _get_theme_relic_pool(theme_id: str) -> list[str]:
    if ROGUELIKE_TOPIC_TABLE not in const_json_loader:
        return []
    details = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"]
    if theme_id not in details:
        return []
    theme_obj = details[theme_id]
    relics = theme_obj["relics"].copy()
    items = theme_obj["items"].copy()
    real_relics = [
        rid
        for rid in relics.keys()
        if items.get(rid, {}).get("type") == "RELIC"
        and "feature" not in rid
        and "ending" not in rid
    ]
    return real_relics if real_relics else list(relics.keys())


def _get_theme_king_relic_id(theme_id: str) -> str | None:
    if ROGUELIKE_TOPIC_TABLE not in const_json_loader:
        return None
    details = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"]
    if theme_id not in details:
        return None
    theme_obj = details[theme_id]
    items = theme_obj["items"].copy()
    pool = _get_theme_relic_pool(theme_id)
    for rid in pool:
        name = str(items.get(rid, {}).get("name") or "")
        if "国王" in name:
            return rid
    return pool[0] if pool else None


def _get_theme_ticket_id(theme_id: str, sp: bool = False) -> str | None:
    details = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"]
    if theme_id not in details:
        return None
    tickets = details[theme_id]["recruitTickets"].copy()
    preferred = f"{theme_id}_recruit_ticket_warrior{'_sp' if sp else ''}"
    if preferred in tickets:
        return preferred
    if sp:
        for tid in tickets.keys():
            if str(tid).endswith("_sp"):
                return str(tid)
    return next(iter(tickets.keys()), None)


def search_studio_stages(
    theme: str = "",
    q: str = "",
    kind: str = "",
    limit: int = 60,
) -> dict[str, Any]:
    """Search roguelike stages across all 6 themes and STAGE_TABLE boss/main/activity stages."""
    theme_filter = (theme or "").strip().lower()
    q_filter = (q or "").strip().lower()
    kind_filter = (kind or "").strip().lower()
    safe_limit = max(1, min(int(limit or 60), 200))

    matches: list[dict[str, Any]] = []

    details = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"]
    for t_id, t_obj in details:
        t_low = str(t_id).lower()
        if theme_filter and theme_filter not in ("roguelike", "all") and t_low != theme_filter:
            continue
        stages_dict = t_obj["stages"].copy()
        for sid, sobj in stages_dict.items():
            st_kind, is_boss = _classify_rlv2_stage(sid, sobj)
            if kind_filter:
                if kind_filter == "boss" and not is_boss:
                    continue
                if kind_filter != "boss" and st_kind != kind_filter:
                    continue
            code = str(sobj.get("code") or sid)
            name = str(sobj.get("name") or sid)
            if q_filter:
                hay = f"{sid} {code} {name} {t_id}".lower()
                if q_filter not in hay:
                    continue
            matches.append(
                {
                    "stage_id": sid,
                    "code": code,
                    "name": name,
                    "theme": str(t_id),
                    "kind": st_kind,
                    "is_boss": is_boss,
                }
            )

    include_stage_table = (
        not theme_filter
        or theme_filter in ("all", "stage_table", "main", "activity", "boss")
    )
    if include_stage_table:
        st_table = const_json_loader[STAGE_TABLE]["stages"].copy()
        for sid, sobj in st_table.items():
            if not isinstance(sobj, dict):
                continue
            is_boss = bool(sobj.get("bossMark"))
            stage_type = str(sobj.get("stageType") or "MAIN").lower()
            st_kind = "boss" if is_boss else stage_type

            if theme_filter == "main" and stage_type != "main":
                continue
            if theme_filter == "activity" and stage_type != "activity":
                continue
            if theme_filter == "boss" and not is_boss:
                continue

            if kind_filter:
                if kind_filter == "boss" and not is_boss:
                    continue
                if kind_filter != "boss" and st_kind != kind_filter:
                    continue
            elif not q_filter and not is_boss:
                # Keep unfiltered stage_table results focused on boss stages
                continue

            code = str(sobj.get("code") or sid)
            name = str(sobj.get("name") or sid)
            if q_filter:
                hay = f"{sid} {code} {name} {stage_type}".lower()
                if q_filter not in hay:
                    continue
            matches.append(
                {
                    "stage_id": sid,
                    "code": code,
                    "name": name,
                    "theme": "stage_table",
                    "kind": st_kind,
                    "is_boss": is_boss,
                }
            )

    return {
        "ok": True,
        "total": len(matches),
        "stages": matches[:safe_limit],
    }


# ---------------------------------------------------------------------------
# Pack Normalization, Built-in Starters & CRUD
# ---------------------------------------------------------------------------


def _normalize_node_next(raw_next: Any, valid_coords: set[tuple[int, int]], coord_by_id: dict[str, tuple[int, int]]) -> list[dict[str, int]]:
    if not raw_next:
        return []
    if not isinstance(raw_next, list):
        raise ValueError("Node 'next' must be a list")

    out: list[dict[str, int]] = []
    seen: set[tuple[int, int]] = set()
    for ref in raw_next:
        if isinstance(ref, dict):
            if "x" not in ref or "y" not in ref:
                raise ValueError(f"Invalid next coordinate: {ref!r}")
            coord = (_strict_int(ref["x"], "next.x"), _strict_int(ref["y"], "next.y"))
        elif isinstance(ref, str):
            if ref not in coord_by_id:
                raise ValueError(f"Unknown next node id reference: {ref!r}")
            coord = coord_by_id[ref]
        else:
            raise ValueError(f"Invalid next reference: {ref!r}")

        if coord not in valid_coords:
            raise ValueError(f"next target ({coord[0]}, {coord[1]}) does not exist in zone")
        if coord not in seen:
            seen.add(coord)
            out.append({"x": coord[0], "y": coord[1]})
    return out


def _normalize_pack(pack_data: dict[str, Any], *, builtin: bool) -> dict[str, Any]:
    if not isinstance(pack_data, dict):
        raise ValueError("Pack payload must be a JSON object")

    raw_id = str(pack_data.get("id") or "").strip()
    pack_id = _sanitize_pack_id(raw_id) if raw_id else f"pack_{uuid4().hex[:8]}"
    name = str(pack_data.get("name") or pack_id).strip()
    description = str(pack_data.get("description") or "").strip()
    theme = str(pack_data.get("theme") or "rogue_5").strip() or "rogue_5"

    bonus_raw = pack_data.get("start_bonus") or {}
    if not isinstance(bonus_raw, dict):
        raise ValueError("start_bonus must be a dict")
    relics_raw = bonus_raw.get("relics") or []
    if not isinstance(relics_raw, list):
        raise ValueError("start_bonus.relics must be a list")
    if len(relics_raw) > MAX_RELICS:
        raise ValueError(f"start_bonus.relics supports at most {MAX_RELICS} items")
    start_bonus = {
        "gold": _strict_int(bonus_raw.get("gold", 0), "start_bonus.gold") if bonus_raw.get("gold") is not None else 0,
        "hope": _strict_int(bonus_raw.get("hope", 0), "start_bonus.hope") if bonus_raw.get("hope") is not None else 0,
        "hp": _strict_int(bonus_raw.get("hp", 0), "start_bonus.hp") if bonus_raw.get("hp") is not None else 0,
        "shield": _strict_int(bonus_raw.get("shield", 0), "start_bonus.shield") if bonus_raw.get("shield") is not None else 0,
        "relics": [str(r) for r in relics_raw if str(r).strip()],
    }

    zones_raw = pack_data.get("zones") or []
    if not isinstance(zones_raw, list) or not zones_raw:
        raise ValueError("Pack must contain at least one zone")
    if len(zones_raw) > MAX_ZONES:
        raise ValueError(f"Pack supports at most {MAX_ZONES} zones")

    norm_zones: list[dict[str, Any]] = []
    seen_zone_indices: set[int] = set()
    for i, z in enumerate(zones_raw, start=1):
        if not isinstance(z, dict):
            raise ValueError("Each zone must be an object")
        raw_zi = z.get("zone_index")
        zi = _strict_int(raw_zi, "zone_index") if raw_zi is not None else i
        if zi < 1:
            raise ValueError(f"zone_index must be >= 1, got {zi}")
        if zi in seen_zone_indices:
            raise ValueError(f"Duplicate zone_index: {zi}")
        seen_zone_indices.add(zi)

        nodes_raw = z.get("nodes") or []
        if not isinstance(nodes_raw, list) or not nodes_raw:
            raise ValueError(f"Zone {zi} must contain at least one node")
        if len(nodes_raw) > MAX_NODES_PER_ZONE:
            raise ValueError(f"Zone {zi} supports at most {MAX_NODES_PER_ZONE} nodes")

        valid_coords: set[tuple[int, int]] = set()
        coord_by_id: dict[str, tuple[int, int]] = {}
        parsed_nodes: list[dict[str, Any]] = []
        for n in nodes_raw:
            if not isinstance(n, dict):
                raise ValueError(f"Zone {zi} node must be an object")
            if "x" in n and n["x"] is None:
                raise ValueError(f"Zone {zi} node x must be an integer, got None")
            if "y" in n and n["y"] is None:
                raise ValueError(f"Zone {zi} node y must be an integer, got None")
            x = _strict_int(n.get("x", 0), f"zone[{zi}].node.x")
            y = _strict_int(n.get("y", 0), f"zone[{zi}].node.y")
            if x < 0 or y < 0:
                raise ValueError(f"Zone {zi} node coordinates must be non-negative: ({x}, {y})")
            nid = make_node_id(x, y)
            if (x, y) in valid_coords:
                raise ValueError(f"Zone {zi} has duplicate node coordinate ({x}, {y})")
            valid_coords.add((x, y))
            coord_by_id[nid] = (x, y)
            if n.get("id"):
                coord_by_id[str(n["id"])] = (x, y)

            type_int = _resolve_node_type_int(n.get("type", "BATTLE"))
            custom_rewards = normalize_node_custom_rewards(
                n.get("custom_rewards") if "custom_rewards" in n else n.get("_studio_rewards")
            )
            clear_run_on_win = bool(
                n.get("clear_run_on_win")
                if "clear_run_on_win" in n
                else n.get("_studio_clear_on_win", False)
            )
            ending_id = str(
                n.get("ending_id")
                if "ending_id" in n
                else (n.get("_studio_ending_id") or "")
            ).strip()
            story_pack_id = str(
                n.get("story_pack_id")
                if "story_pack_id" in n
                else (n.get("_studio_story_id") or "")
            ).strip()
            custom_level_id = str(
                n.get("custom_level_id")
                if "custom_level_id" in n
                else (n.get("_studio_level_id") or "")
            ).strip()
            parsed_nodes.append(
                {
                    "x": x,
                    "y": y,
                    "id": nid,
                    "type": NODE_TYPE_INT_TO_NAME[type_int],
                    "type_int": type_int,
                    "stage": str(n.get("stage") or "").strip(),
                    "raw_next": n.get("next") or [],
                    "zone_end": bool(n.get("zone_end", False)),
                    "custom_rewards": custom_rewards,
                    "clear_run_on_win": clear_run_on_win,
                    "ending_id": ending_id,
                    "story_pack_id": story_pack_id,
                    "custom_level_id": custom_level_id,
                }
            )

        norm_nodes: list[dict[str, Any]] = []
        for pn in parsed_nodes:
            norm_next = _normalize_node_next(pn["raw_next"], valid_coords, coord_by_id)
            norm_node: dict[str, Any] = {
                "x": pn["x"],
                "y": pn["y"],
                "id": pn["id"],
                "type": pn["type"],
                "type_int": pn["type_int"],
                "stage": pn["stage"],
                "next": norm_next,
                "zone_end": pn["zone_end"],
            }
            if pn["custom_rewards"] is not None:
                norm_node["custom_rewards"] = pn["custom_rewards"]
            if pn["clear_run_on_win"]:
                norm_node["clear_run_on_win"] = True
            if pn["ending_id"]:
                norm_node["ending_id"] = pn["ending_id"]
            if pn["story_pack_id"]:
                norm_node["story_pack_id"] = pn["story_pack_id"]
            if pn["custom_level_id"]:
                norm_node["custom_level_id"] = pn["custom_level_id"]
            norm_nodes.append(norm_node)

        norm_zones.append(
            {
                "zone_index": zi,
                "name": str(z.get("name") or f"第 {zi} 层"),
                "nodes": norm_nodes,
            }
        )

    norm_zones.sort(key=lambda z: z["zone_index"])
    pack_out: dict[str, Any] = {
        "id": pack_id,
        "name": name,
        "description": description,
        "theme": theme,
        "builtin": bool(builtin),
        "start_bonus": start_bonus,
        "zones": norm_zones,
        "updated_at": int(time.time()),
    }
    seed_val = str(pack_data.get("seed") or "").strip()
    if seed_val:
        pack_out["seed"] = seed_val
    source_archive_id = str(pack_data.get("source_archive_id") or "").strip()
    if source_archive_id:
        pack_out["source_archive_id"] = source_archive_id
    return pack_out


def _build_builtin_packs() -> dict[str, dict[str, Any]]:
    global _BUILTIN_PACKS_CACHE
    if _BUILTIN_PACKS_CACHE is not None:
        return _BUILTIN_PACKS_CACHE

    if ROGUELIKE_TOPIC_TABLE not in const_json_loader:
        return {}

    theme = "rogue_5"
    bosses = _pick_theme_stages(theme, "boss", 6)
    elites = _pick_theme_stages(theme, "elite", 3)
    normals = _pick_theme_stages(theme, "normal", 2)
    if len(bosses) < 6 or len(elites) < 2 or len(normals) < 1:
        return {}

    raw_builtins = [
        {
            "id": "boss_rush_allstars",
            "name": "全方舟 Boss Rush",
            "description": "连续挑战界园真实 Boss 关卡的极速 Boss Rush 路线。",
            "theme": theme,
            "start_bonus": {
                "gold": 80,
                "hope": 20,
                "hp": 15,
                "shield": 10,
                "relics": [],
            },
            "zones": [
                {
                    "zone_index": 1,
                    "name": "Boss Rush 第 1 幕",
                    "nodes": [
                        {
                            "x": 0,
                            "y": 0,
                            "type": "BOSS",
                            "stage": bosses[0],
                            "next": [{"x": 1, "y": 0}],
                        },
                        {
                            "x": 1,
                            "y": 0,
                            "type": "SHOP",
                            "stage": "",
                            "next": [{"x": 2, "y": 0}, {"x": 2, "y": 1}],
                        },
                        {
                            "x": 2,
                            "y": 0,
                            "type": "BOSS",
                            "stage": bosses[1],
                            "next": [{"x": 3, "y": 0}],
                        },
                        {
                            "x": 2,
                            "y": 1,
                            "type": "BOSS",
                            "stage": bosses[2],
                            "next": [{"x": 3, "y": 0}],
                        },
                        {
                            "x": 3,
                            "y": 0,
                            "type": "BOSS",
                            "stage": bosses[3],
                            "next": [],
                            "zone_end": True,
                        },
                    ],
                },
                {
                    "zone_index": 2,
                    "name": "Boss Rush 终幕",
                    "nodes": [
                        {
                            "x": 0,
                            "y": 0,
                            "type": "REST",
                            "stage": "",
                            "next": [{"x": 1, "y": 0}],
                        },
                        {
                            "x": 1,
                            "y": 0,
                            "type": "BOSS",
                            "stage": bosses[4],
                            "next": [{"x": 2, "y": 0}],
                        },
                        {
                            "x": 2,
                            "y": 0,
                            "type": "BOSS",
                            "stage": bosses[5],
                            "next": [],
                            "zone_end": True,
                        },
                    ],
                },
            ],
        },
        {
            "id": "endless_abyss_starter",
            "name": "无尽深渊起手包",
            "description": "搭配无尽模式游玩的起手路线：作战/商店/精英/Boss 标准循环层。",
            "theme": theme,
            "start_bonus": {
                "gold": 40,
                "hope": 12,
                "hp": 10,
                "shield": 5,
                "relics": [],
            },
            "zones": [
                {
                    "zone_index": 1,
                    "name": "深渊表层",
                    "nodes": [
                        {
                            "x": 0,
                            "y": 0,
                            "type": "BATTLE",
                            "stage": normals[0],
                            "next": [{"x": 1, "y": 0}, {"x": 1, "y": 1}],
                        },
                        {
                            "x": 1,
                            "y": 0,
                            "type": "SHOP",
                            "stage": "",
                            "next": [{"x": 2, "y": 0}],
                        },
                        {
                            "x": 1,
                            "y": 1,
                            "type": "ENCOUNTER",
                            "stage": "",
                            "next": [{"x": 2, "y": 0}],
                        },
                        {
                            "x": 2,
                            "y": 0,
                            "type": "ELITE",
                            "stage": elites[0],
                            "next": [{"x": 3, "y": 0}],
                        },
                        {
                            "x": 3,
                            "y": 0,
                            "type": "BOSS",
                            "stage": bosses[0],
                            "next": [],
                            "zone_end": True,
                        },
                    ],
                },
                {
                    "zone_index": 2,
                    "name": "深渊中层",
                    "nodes": [
                        {
                            "x": 0,
                            "y": 0,
                            "type": "BATTLE_SHOP",
                            "stage": "",
                            "next": [{"x": 1, "y": 0}],
                        },
                        {
                            "x": 1,
                            "y": 0,
                            "type": "ELITE",
                            "stage": elites[1],
                            "next": [{"x": 2, "y": 0}],
                        },
                        {
                            "x": 2,
                            "y": 0,
                            "type": "BOSS",
                            "stage": bosses[1],
                            "next": [],
                            "zone_end": True,
                        },
                    ],
                },
            ],
        },
        {
            "id": "gambler_blind_run",
            "name": "赌狗盲盒全商店局",
            "description": "高金币开局，高密度商店、宝藏与奇遇盲盒路线。",
            "theme": theme,
            "start_bonus": {
                "gold": 150,
                "hope": 12,
                "hp": 10,
                "shield": 4,
                "relics": [],
            },
            "zones": [
                {
                    "zone_index": 1,
                    "name": "盲盒市集",
                    "nodes": [
                        {
                            "x": 0,
                            "y": 0,
                            "type": "SHOP",
                            "stage": "",
                            "next": [{"x": 1, "y": 0}, {"x": 1, "y": 1}],
                        },
                        {
                            "x": 1,
                            "y": 0,
                            "type": "TREASURE",
                            "stage": "",
                            "next": [{"x": 2, "y": 0}],
                        },
                        {
                            "x": 1,
                            "y": 1,
                            "type": "ENCOUNTER",
                            "stage": "",
                            "next": [{"x": 2, "y": 0}],
                        },
                        {
                            "x": 2,
                            "y": 0,
                            "type": "BATTLE_SHOP",
                            "stage": "",
                            "next": [{"x": 3, "y": 0}],
                        },
                        {
                            "x": 3,
                            "y": 0,
                            "type": "BOSS",
                            "stage": bosses[2],
                            "next": [],
                            "zone_end": True,
                        },
                    ],
                },
                {
                    "zone_index": 2,
                    "name": "豪赌终局",
                    "nodes": [
                        {
                            "x": 0,
                            "y": 0,
                            "type": "WISH",
                            "stage": "",
                            "next": [{"x": 1, "y": 0}, {"x": 1, "y": 1}],
                        },
                        {
                            "x": 1,
                            "y": 0,
                            "type": "SHOP",
                            "stage": "",
                            "next": [{"x": 2, "y": 0}],
                        },
                        {
                            "x": 1,
                            "y": 1,
                            "type": "TREASURE",
                            "stage": "",
                            "next": [{"x": 2, "y": 0}],
                        },
                        {
                            "x": 2,
                            "y": 0,
                            "type": "BOSS",
                            "stage": bosses[3],
                            "next": [],
                            "zone_end": True,
                        },
                    ],
                },
            ],
        },
    ]

    _BUILTIN_PACKS_CACHE = {
        p["id"]: _normalize_pack(p, builtin=True) for p in raw_builtins
    }
    return _BUILTIN_PACKS_CACHE


def _pack_file(pack_id: str) -> Path:
    safe_id = _sanitize_pack_id(pack_id)
    return STUDIO_PACKS_DIR / f"{safe_id}.akrogue.json"


def _load_user_packs() -> list[dict[str, Any]]:
    customs: list[dict[str, Any]] = []
    if STUDIO_PACKS_DIR.is_dir():
        for fp in sorted(STUDIO_PACKS_DIR.glob("*.akrogue.json")):
            try:
                with open(fp, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict) and data.get("id") not in BUILTIN_PACK_IDS:
                    data["builtin"] = False
                    customs.append(data)
            except Exception:
                continue
    return customs


def list_user_packs() -> list[dict[str, Any]]:
    """Return user-saved custom packs without requiring copyright tables."""
    return [deepcopy(p) for p in _load_user_packs()]


def list_user_pack_ids() -> set[str]:
    """Return IDs of user-saved custom packs without requiring copyright tables."""
    return {
        str(p["id"])
        for p in _load_user_packs()
        if p.get("id")
    }


def list_packs() -> dict[str, Any]:
    """List built-in starter packs followed by custom saved packs."""
    builtins = [deepcopy(p) for p in _build_builtin_packs().values()]
    customs = _load_user_packs()
    packs = builtins + customs
    return {"ok": True, "packs": packs}


def get_pack(pack_id: str) -> dict[str, Any]:
    """Fetch a single built-in or custom pack by ID."""
    safe_id = _sanitize_pack_id(pack_id)
    builtins = _build_builtin_packs()
    if safe_id in builtins:
        return deepcopy(builtins[safe_id])
    fp = _pack_file(safe_id)
    if not fp.is_file():
        raise KeyError(f"Pack not found: {safe_id}")
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (json.JSONDecodeError, OSError) as exc:
        raise ValueError(f"Corrupt pack JSON for {safe_id}: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError(f"Corrupt pack payload for {safe_id}")
    data["builtin"] = False
    return data


def save_pack(pack_data: dict[str, Any]) -> dict[str, Any]:
    """Validate, normalize, and persist a custom pack (rejecting built-in overwrites)."""
    raw_id = str((pack_data or {}).get("id") or "").strip()
    if raw_id:
        safe_check = _sanitize_pack_id(raw_id)
        if safe_check in BUILTIN_PACK_IDS:
            raise ValueError(f"Cannot overwrite built-in pack: {safe_check}")
    normalized = _normalize_pack(pack_data, builtin=False)
    if normalized["id"] in BUILTIN_PACK_IDS:
        raise ValueError(f"Cannot overwrite built-in pack: {normalized['id']}")
    _atomic_write_json(_pack_file(normalized["id"]), normalized)
    return normalized


def delete_pack(pack_id: str) -> dict[str, Any]:
    """Delete a custom pack (rejecting built-in deletion)."""
    safe_id = _sanitize_pack_id(pack_id)
    if safe_id in BUILTIN_PACK_IDS:
        raise ValueError(f"Cannot delete built-in pack: {safe_id}")
    fp = _pack_file(safe_id)
    if not fp.is_file():
        raise KeyError(f"Pack not found: {safe_id}")
    fp.unlink(missing_ok=True)
    return {"ok": True, "deleted": safe_id}


# ---------------------------------------------------------------------------
# Pack Conversion & Application
# ---------------------------------------------------------------------------


def build_rlv2_zones_from_pack(pack: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Convert normalized .akrogue.json zones into rlv2 map.zones format."""
    zones_out: dict[str, dict[str, Any]] = {}
    for z in pack.get("zones") or []:
        zi = int(z["zone_index"])
        zone_map_idx = zone_index_to_map_key(zi)
        nodes_out: dict[str, dict[str, Any]] = {}
        for n in z.get("nodes") or []:
            x = int(n["x"])
            y = int(n["y"])
            nid = make_node_id(x, y)
            type_int = _resolve_node_type_int(n.get("type_int") or n.get("type") or "BATTLE")
            node_out: dict[str, Any] = {
                "index": nid,
                "pos": {"x": x, "y": y},
                "next": [{"x": int(ref["x"]), "y": int(ref["y"])} for ref in (n.get("next") or [])],
                "type": type_int,
            }
            stage = str(n.get("stage") or "").strip()
            if stage:
                node_out["stage"] = stage
            if n.get("zone_end"):
                node_out["zone_end"] = True
            custom_rewards = normalize_node_custom_rewards(
                n.get("custom_rewards") if "custom_rewards" in n else n.get("_studio_rewards")
            )
            if custom_rewards:
                node_out["_studio_rewards"] = deepcopy(custom_rewards)
            if n.get("clear_run_on_win") or n.get("_studio_clear_on_win"):
                node_out["_studio_clear_on_win"] = True
            ending_id = str(n.get("ending_id") or n.get("_studio_ending_id") or "").strip()
            if ending_id:
                node_out["_studio_ending_id"] = ending_id
            story_pack_id = str(n.get("story_pack_id") or n.get("_studio_story_id") or "").strip()
            if story_pack_id:
                node_out["_studio_story_id"] = story_pack_id
            custom_level_id = str(n.get("custom_level_id") or n.get("_studio_level_id") or "").strip()
            if custom_level_id:
                node_out["_studio_level_id"] = custom_level_id
            nodes_out[nid] = node_out

        zones_out[str(zone_map_idx)] = {
            "id": f"zone_{zi}",
            "index": zone_map_idx,
            "_studio_custom": True,
            "nodes": nodes_out,
            "variation": [],
        }
    return zones_out


def _mget(obj: Any, key: str, default: Any = None) -> Any:
    if obj is None:
        return default
    if isinstance(obj, dict):
        return obj.get(key, default)
    try:
        if key in obj:
            return obj[key]
    except Exception:
        pass
    return default


def _grant_relics_to_player_data(player_data: Any, relic_ids: list[str]) -> None:
    if not relic_ids:
        return
    cur = player_data["rlv2"]["current"]
    inv = cur["inventory"]
    raw_relic = _mget(inv, "relic")
    relic_inv = deepcopy(_copy_mapping(raw_relic))
    now_ts = int(time.time())
    idx = 0
    for rid in relic_ids:
        if not rid:
            continue
        while f"r_{idx}" in relic_inv:
            idx += 1
        key = f"r_{idx}"
        idx += 1
        relic_inv[key] = {
            "index": key,
            "id": str(rid),
            "count": 1,
            "ts": now_ts,
        }
    replace_overlay_dict(inv, "relic", relic_inv)


def _grant_free_ticket_to_player_data(
    player_data: Any,
    theme_id: str,
    *,
    sp: bool = False,
    source: str = "studio_tech",
) -> str | None:
    ticket_item_id = _get_theme_ticket_id(theme_id, sp=sp)
    if not ticket_item_id:
        return None
    cur = player_data["rlv2"]["current"]
    inv = cur["inventory"]
    raw_rec = _mget(inv, "recruit")
    recruit_inv = deepcopy(_copy_mapping(raw_rec))
    idx = 1
    while f"t_{idx}" in recruit_inv:
        idx += 1
    tid = f"t_{idx}"
    recruit_inv[tid] = {
        "index": tid,
        "id": ticket_item_id,
        "state": 0,
        "list": [],
        "result": null,
        "ts": int(time.time()),
        "from": source,
        "mustExtra": 0,
        "needAssist": false,
    }
    replace_overlay_dict(inv, "recruit", recruit_inv)
    return tid


def _apply_start_bonus(player_data: Any, start_bonus: dict[str, Any]) -> None:
    prop = player_data["rlv2"]["current"]["player"]["property"]
    gold = int(start_bonus.get("gold") or 0)
    hope = int(start_bonus.get("hope") or 0)
    hp = int(start_bonus.get("hp") or 0)
    shield = int(start_bonus.get("shield") or 0)
    relics = start_bonus.get("relics") or []

    if gold:
        prop["gold"] = max(0, int(_mget(prop, "gold", 0) or 0) + gold)
    if hope:
        pop = prop["population"]
        pop["max"] = max(0, int(_mget(pop, "max", 0) or 0) + hope)
    if hp:
        hp_obj = prop["hp"]
        hp_obj["max"] = max(1, int(_mget(hp_obj, "max", 0) or 0) + hp)
        hp_obj["current"] = max(1, int(_mget(hp_obj, "current", 0) or 0) + hp)
    if shield:
        prop["shield"] = max(0, int(_mget(prop, "shield", 0) or 0) + shield)
    if relics:
        _grant_relics_to_player_data(player_data, [str(r) for r in relics])


def _require_active_game(player_data: Any) -> Any:
    try:
        cur = player_data["rlv2"]["current"]
        cur_plain = cur.copy() if cur is not None and hasattr(cur, "copy") else cur
    except Exception as exc:
        raise ValueError("No active roguelike run") from exc
    if not is_rlv2_active(cur_plain):
        raise ValueError("No active roguelike run")
    return cur


def _rebuild_theme_modules_for_zones(cur: Any, theme: str, zones: dict[str, dict[str, Any]]) -> None:
    if theme != "rogue_6":
        return
    module = deepcopy(_copy_mapping(_mget(cur, "module")))
    gz = dict(module.get("gridZone") or {})
    gz_zones: dict[str, Any] = {}
    for z_obj in zones.values():
        if not isinstance(z_obj, dict):
            continue
        zid = str(z_obj.get("id") or f"zone_{max(1, int(z_obj.get('index', 1000)) - 999)}")
        gz_zones[zid] = {
            "nodes": {
                str(nid): {"content": {}, "state": 0, "show": True}
                for nid in (z_obj.get("nodes") or {}).keys()
            }
        }
    gz["zones"] = gz_zones
    gz.setdefault("stepRemain", 5)
    gz["needConfirmStepZero"] = False
    module["gridZone"] = gz
    replace_overlay_dict(cur, "module", module)


def apply_pack_to_player_data(
    player_data: Any,
    pack_id: str,
) -> tuple[dict[str, Any], int, int]:
    """Apply a Studio pack directly to an active rlv2 run (validating theme compatibility)."""
    cur = _require_active_game(player_data)
    pack = get_pack(pack_id)
    live_theme = str(_mget(cur["game"], "theme") or "").strip()
    pack_theme = str(pack.get("theme") or "").strip()
    if live_theme and pack_theme and live_theme != pack_theme:
        raise ValueError(
            f"Pack '{pack['id']}' theme ({pack_theme}) does not match active run theme ({live_theme})"
        )

    new_zones = build_rlv2_zones_from_pack(pack)
    replace_overlay_dict(cur, "map", {"zones": new_zones})

    first_zone_idx = min(int(k) for k in new_zones.keys())
    player = cur["player"]
    player["cursor"] = {"zone": first_zone_idx, "position": None}
    player["state"] = "WAIT_MOVE"
    player["pending"] = []

    game = cur["game"]
    for stale_key in (
        "_studio_victory",
        "_studio_archived_id",
        "_studio_archived_outcome",
        "_studio_story_ctx",
        "_studio_last_battle_win",
        "_studio_last_battle_result",
        "_studio_active_battle",
        "_studio_endless_pending",
        "_studio_endless_from_zone",
    ):
        try:
            if stale_key in game:
                del game[stale_key]
        except Exception:
            game[stale_key] = null
    replace_overlay_dict(cur, "record", {"brief": null})

    try:
        from . import studio_director, studio_stories

        studio_director.clear_node_custom_level(player_data)
        studio_stories.clear_transient_story_overrides(player_data)
    except Exception:
        pass

    pack_seed = str(pack.get("seed") or "").strip()
    if pack_seed:
        game["_studio_seed"] = pack_seed
        game["seed"] = pack_seed
        game["_studio_seed_cleared"] = False

    _rebuild_theme_modules_for_zones(cur, live_theme or pack_theme, new_zones)
    _apply_start_bonus(player_data, pack.get("start_bonus") or {})

    zone_count = len(new_zones)
    node_count = sum(len(z["nodes"]) for z in new_zones.values())
    return (pack, zone_count, node_count)


# ---------------------------------------------------------------------------
# 20-Node Custom Tech Tree
# ---------------------------------------------------------------------------


def _load_enabled_tech_ids() -> set[str]:
    if not TECH_TREE_PATH.is_file():
        return set()
    try:
        with open(TECH_TREE_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        raw_ids = data.get("enabled_ids") or []
        return {str(nid) for nid in raw_ids if str(nid) in TECH_NODE_IDS}
    except Exception:
        return set()


def get_tech_tree() -> dict[str, Any]:
    enabled_ids = _load_enabled_tech_ids()
    nodes = [
        {
            **node,
            "enabled": node["id"] in enabled_ids,
        }
        for node in CUSTOM_TECH_NODES
    ]
    return {
        "ok": True,
        "enabled_count": len(enabled_ids),
        "total": len(CUSTOM_TECH_NODES),
        "nodes": nodes,
    }


def update_tech_tree(
    node_id: str | None = None,
    enabled: bool | None = None,
    set_all: bool | None = None,
    enabled_ids: list[str] | None = None,
) -> dict[str, Any]:
    current = _load_enabled_tech_ids()

    if set_all is not None:
        current = set(TECH_NODE_IDS) if set_all else set()

    if enabled_ids is not None:
        if not isinstance(enabled_ids, list):
            raise ValueError("enabled_ids must be a list")
        unknown = [str(nid) for nid in enabled_ids if str(nid) not in TECH_NODE_IDS]
        if unknown:
            raise ValueError(f"Unknown tech node IDs: {unknown}")
        current = {str(nid) for nid in enabled_ids}

    if node_id is not None:
        nid = str(node_id).strip()
        if nid not in TECH_NODE_IDS:
            raise ValueError(f"Unknown tech node ID: {nid!r}")
        target_enabled = (nid not in current) if enabled is None else bool(enabled)
        if target_enabled:
            current.add(nid)
        else:
            current.discard(nid)

    _atomic_write_json(TECH_TREE_PATH, {"enabled_ids": sorted(current)})
    return get_tech_tree()


# ---------------------------------------------------------------------------
# Runtime Rules
# ---------------------------------------------------------------------------


def get_studio_rules() -> dict[str, Any]:
    rules = dict(DEFAULT_STUDIO_RULES)
    if not STUDIO_RULES_PATH.is_file():
        return rules
    try:
        with open(STUDIO_RULES_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict):
            for key, default_val in DEFAULT_STUDIO_RULES.items():
                if key in data and data[key] is not None:
                    if isinstance(default_val, bool):
                        rules[key] = bool(data[key])
                    else:
                        rules[key] = str(data[key]).strip()
    except Exception:
        pass
    return rules


def update_studio_rules(patch: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(patch, dict):
        raise ValueError("Rules patch must be a JSON object")
    rules = get_studio_rules()
    for key, default_val in DEFAULT_STUDIO_RULES.items():
        if key not in patch or patch[key] is None:
            continue
        if isinstance(default_val, bool):
            rules[key] = bool(patch[key])
        else:
            rules[key] = str(patch[key]).strip()
    _atomic_write_json(STUDIO_RULES_PATH, rules)
    return rules


# ---------------------------------------------------------------------------
# Safe Lifecycle Hooks
# ---------------------------------------------------------------------------


def is_studio_hooks_active() -> bool:
    """Fast check: returns False immediately when no tech nodes or non-default rules exist."""
    if not TECH_TREE_PATH.is_file() and not STUDIO_RULES_PATH.is_file():
        return False
    if _load_enabled_tech_ids():
        return True
    rules = get_studio_rules()
    return any(rules.get(k) != v for k, v in DEFAULT_STUDIO_RULES.items())


def _safe_theme_id(player_data: Any, explicit: str | None = None) -> str:
    if explicit:
        return str(explicit)
    try:
        game = _mget(player_data["rlv2"]["current"], "game")
        theme = _mget(game, "theme")
        if theme:
            return str(theme)
    except Exception:
        pass
    try:
        pinned = _mget(player_data["rlv2"], "pinned")
        if pinned:
            return str(pinned)
    except Exception:
        pass
    return "rogue_5"


def _copy_mapping(obj: Any) -> dict[str, Any]:
    if obj is None:
        return {}
    if isinstance(obj, dict):
        return dict(obj)
    if hasattr(obj, "copy"):
        copied = obj.copy()
        return copied if isinstance(copied, dict) else {}
    return {}


def _get_cursor_node_info(cur: Any) -> tuple[int, dict[str, Any] | None]:
    player = _mget(cur, "player")
    cursor = _mget(player, "cursor")
    zone_idx = int(_mget(cursor, "zone", 0) or 0)
    pos = _mget(cursor, "position")
    if pos is None:
        return zone_idx, None
    pos_dict = _copy_mapping(pos)
    if "x" not in pos_dict or "y" not in pos_dict:
        return zone_idx, None
    nid = make_node_id(int(pos_dict["x"]), int(pos_dict["y"]))
    zones = _copy_mapping(_mget(_mget(cur, "map"), "zones"))
    zone_obj = _copy_mapping(zones.get(str(zone_idx)))
    if not zone_obj:
        return zone_idx, None
    nodes = _copy_mapping(zone_obj.get("nodes"))
    node_obj = _copy_mapping(nodes.get(nid))
    return zone_idx, node_obj or None


def on_rlv2_create_game(player_data: Any, theme_id: str | None = None) -> None:
    if not is_studio_hooks_active():
        return
    cur = player_data["rlv2"]["current"]
    if not is_rlv2_active(_copy_mapping(cur)):
        return

    enabled = _load_enabled_tech_ids()
    rules = get_studio_rules()
    game = cur["game"]
    player = cur["player"]
    prop = player["property"]
    resolved_theme = _safe_theme_id(player_data, theme_id)

    custom_seed = str(rules.get("custom_seed") or "").strip()
    if custom_seed and not _mget(game, "_studio_player_seed"):
        game["_studio_seed"] = custom_seed
        game["seed"] = custom_seed
        _ = random.Random(custom_seed)

    if "eco_start_gold_30" in enabled:
        prop["gold"] = int(_mget(prop, "gold", 0) or 0) + 30
    if "rec_start_hope_10" in enabled:
        pop = prop["population"]
        pop["max"] = int(_mget(pop, "max", 0) or 0) + 10
    if "rec_capacity_4" in enabled:
        prop["capacity"] = int(_mget(prop, "capacity", 0) or 0) + 4
    if "cmb_start_hp_10" in enabled:
        hp = prop["hp"]
        hp["max"] = int(_mget(hp, "max", 0) or 0) + 10
        hp["current"] = int(_mget(hp, "current", 0) or 0) + 10
    if "cmb_start_shield_10" in enabled:
        prop["shield"] = int(_mget(prop, "shield", 0) or 0) + 10

    if "exp_extra_dice_sanity" in enabled:
        module = deepcopy(_copy_mapping(_mget(cur, "module")))
        dice_obj = dict(module.get("dice") or {})
        dice_obj["rollCount"] = int(dice_obj.get("rollCount") or 0) + 3
        dice_obj["rerollCount"] = int(dice_obj.get("rerollCount") or 0) + 3
        module["dice"] = dice_obj
        san_obj = dict(module.get("san") or {})
        san_obj["sanity"] = int(san_obj.get("sanity") or 0) + 50
        module["san"] = san_obj
        replace_overlay_dict(cur, "module", module)
        game["_studio_dice_bonus"] = 3
        game["_studio_sanity_bonus"] = 50

    if "cmb_king_relic" in enabled:
        king_rid = _get_theme_king_relic_id(resolved_theme)
        if king_rid:
            _grant_relics_to_player_data(player_data, [king_rid])

    if "rec_initial_ticket" in enabled:
        _grant_free_ticket_to_player_data(player_data, resolved_theme, sp=False)

    if "exp_reroll_boost" in enabled:
        status = _copy_mapping(_mget(player, "status"))
        status["studioRerollBoost"] = int(status.get("studioRerollBoost") or 0) + 5
        player["status"] = status
        game["_studio_reroll_boost"] = 5


def on_rlv2_finish_event(player_data: Any) -> None:
    if not is_studio_hooks_active():
        return
    cur = player_data["rlv2"]["current"]
    if not is_rlv2_active(_copy_mapping(cur)):
        return

    enabled = _load_enabled_tech_ids()
    rules = get_studio_rules()
    game = cur["game"]

    active_pack_id = str(rules.get("active_pack_id") or "").strip()
    if active_pack_id and not _mget(game, "_studio_pack_applied"):
        try:
            apply_pack_to_player_data(player_data, active_pack_id)
            game["_studio_pack_applied"] = active_pack_id
        except (KeyError, ValueError):
            pass

    if "exp_vision_all" in enabled:
        zones = deepcopy(_copy_mapping(_mget(_mget(cur, "map"), "zones")))
        changed = False
        for z_obj in zones.values():
            if not isinstance(z_obj, dict):
                continue
            nodes = z_obj.get("nodes") or {}
            for n_obj in nodes.values():
                if isinstance(n_obj, dict) and "visibility" in n_obj:
                    n_obj.pop("visibility", None)
                    changed = True
        if changed:
            replace_overlay_dict(cur, "map", {"zones": zones})


def on_rlv2_move_to(player_data: Any) -> None:
    if not is_studio_hooks_active():
        return
    cur = player_data["rlv2"]["current"]
    if not is_rlv2_active(_copy_mapping(cur)):
        return

    enabled = _load_enabled_tech_ids()
    rules = get_studio_rules()
    eco_half = "eco_shop_half" in enabled
    blind_shop = bool(rules.get("chaos_blind_shop"))
    if not eco_half and not blind_shop:
        return

    player = cur["player"]
    raw_pending = _mget(player, "pending")
    pending_plain = deepcopy(raw_pending.copy() if hasattr(raw_pending, "copy") else (raw_pending or []))
    if not isinstance(pending_plain, list):
        return

    theme_id = _safe_theme_id(player_data)
    relic_pool = _get_theme_relic_pool(theme_id) if blind_shop else []
    seed_val = str(_mget(_mget(cur, "game"), "_studio_seed") or "").strip()
    rng = random.Random(f"{seed_val}:shop") if seed_val else random.Random()
    modified = False

    for p_obj in pending_plain:
        if not isinstance(p_obj, dict):
            continue
        if p_obj.get("type") not in ("SHOP", "BATTLE_SHOP"):
            continue
        content = p_obj.get("content") or {}
        shop = content.get("shop") if isinstance(content, dict) else None
        if not isinstance(shop, dict):
            continue
        goods = shop.get("goods")
        if not isinstance(goods, list):
            continue

        for good in goods:
            if not isinstance(good, dict):
                continue
            if blind_shop:
                good["priceCount"] = 1
                item_id = str(good.get("itemId") or "")
                if relic_pool and "recruit_ticket" not in item_id.lower():
                    good["itemId"] = rng.choice(relic_pool)
                modified = True
            elif eco_half:
                orig_price = int(good.get("priceCount") or 1)
                good["priceCount"] = max(1, orig_price // 2)
                modified = True

    if modified:
        player["pending"] = pending_plain


def on_rlv2_battle_finish(player_data: Any, is_win: bool = True) -> None:
    if not is_studio_hooks_active():
        return
    cur = player_data["rlv2"]["current"]
    if not is_rlv2_active(_copy_mapping(cur)):
        return

    enabled = _load_enabled_tech_ids()
    game = cur["game"]
    player = cur["player"]
    prop = player["property"]
    theme_id = _safe_theme_id(player_data)

    zone_idx, node_obj = _get_cursor_node_info(cur)
    is_zone_end = bool(node_obj and node_obj.get("zone_end"))
    node_type = int(node_obj.get("type") or 0) if node_obj else 0

    game["_last_node_zone"] = zone_idx
    game["_last_node_is_zone_end"] = is_zone_end

    if not is_win:
        if "exp_chaos_resist" in enabled:
            prop["shield"] = max(1, int(_mget(prop, "shield", 0) or 0))
        return

    if "eco_battle_gold_15" in enabled:
        prop["gold"] = int(_mget(prop, "gold", 0) or 0) + 15
    if "rec_battle_hope_2" in enabled:
        pop = prop["population"]
        pop["max"] = int(_mget(pop, "max", 0) or 0) + 2
    if "cmb_win_heal_1" in enabled:
        hp = prop["hp"]
        new_hp = int(_mget(hp, "current", 0) or 0) + 1
        hp_max = int(_mget(hp, "max", 0) or 0)
        hp["current"] = min(new_hp, hp_max) if hp_max > 0 else new_hp
    if "cmb_win_shield_2" in enabled:
        prop["shield"] = int(_mget(prop, "shield", 0) or 0) + 2

    if node_type == 4:  # BOSS
        if "eco_rich_boss" in enabled:
            prop["gold"] = int(_mget(prop, "gold", 0) or 0) + 50
        if "exp_boss_relic" in enabled:
            pool = _get_theme_relic_pool(theme_id)
            if pool:
                seed_val = str(_mget(game, "_studio_seed") or "").strip()
                rng = random.Random(f"{seed_val}:boss:{zone_idx}") if seed_val else random.Random()
                _grant_relics_to_player_data(player_data, [rng.choice(pool)])

    if (
        "rec_free_6star_z3" in enabled
        and zone_idx >= 1002
        and not _mget(game, "_studio_z3_ticket_granted")
    ):
        _grant_free_ticket_to_player_data(player_data, theme_id, sp=True, source="studio_z3")
        game["_studio_z3_ticket_granted"] = True


def _build_endless_zone(theme_id: str, zone_idx: int) -> dict[str, Any]:
    elites = _pick_theme_stages(theme_id, "elite", 4)
    bosses = _pick_theme_stages(theme_id, "boss", 6)
    depth = max(0, zone_idx - 1000)
    elite_stage = elites[depth % len(elites)] if elites else ""
    boss_stage = bosses[depth % len(bosses)] if bosses else ""

    n0: dict[str, Any] = {
        "index": "0",
        "pos": {"x": 0, "y": 0},
        "next": [{"x": 1, "y": 0}],
        "type": NODE_TYPE_NAME_TO_INT["SHOP"],
    }
    n1: dict[str, Any] = {
        "index": "100",
        "pos": {"x": 1, "y": 0},
        "next": [{"x": 2, "y": 0}],
        "type": NODE_TYPE_NAME_TO_INT["ELITE"],
    }
    if elite_stage:
        n1["stage"] = elite_stage
    n2: dict[str, Any] = {
        "index": "200",
        "pos": {"x": 2, "y": 0},
        "next": [],
        "type": NODE_TYPE_NAME_TO_INT["BOSS"],
        "zone_end": True,
    }
    if boss_stage:
        n2["stage"] = boss_stage

    return {
        "id": f"zone_endless_{depth + 1}",
        "index": zone_idx,
        "_studio_custom": True,
        "nodes": {"0": n0, "100": n1, "200": n2},
        "variation": [],
    }


def should_defer_to_studio_endless(
    player_data: Any, zone_idx: int, node_obj: Any
) -> bool:
    """Detect final-zone exit BEFORE theme leave_node appends a normal zone.

    Persists `_studio_endless_pending = True` on `game` so `on_rlv2_finish_battle_reward`
    spawns the endless zone and increments `modeGrade` once pending items clear.
    """
    if not is_studio_hooks_active():
        return False
    rules = get_studio_rules()
    if not bool(rules.get("endless_mode")):
        return False

    node_plain = _copy_mapping(node_obj)
    if not node_plain.get("zone_end"):
        return False

    cur = player_data["rlv2"]["current"]
    if not is_rlv2_active(_copy_mapping(cur)):
        return False

    zones = _copy_mapping(_mget(_mget(cur, "map"), "zones"))
    if str(int(zone_idx) + 1) in zones:
        return False

    game = cur["game"]
    game["_studio_endless_pending"] = True
    game["_studio_endless_from_zone"] = int(zone_idx)
    return True


def on_rlv2_finish_battle_reward(player_data: Any, rlv2_manager: Any = None) -> None:
    if not is_studio_hooks_active():
        return
    cur = player_data["rlv2"]["current"]
    if not is_rlv2_active(_copy_mapping(cur)):
        return

    enabled = _load_enabled_tech_ids()
    rules = get_studio_rules()
    endless_mode = bool(rules.get("endless_mode"))
    interest_bonus = "eco_interest_bonus" in enabled
    if not endless_mode and not interest_bonus:
        return

    game = cur["game"]
    player = cur["player"]
    if _mget(game, "_studio_victory") or _mget(player, "state") == "WAIT_SETTLE":
        return
    prop = player["property"]
    cursor = player["cursor"]
    zones = deepcopy(_copy_mapping(_mget(_mget(cur, "map"), "zones")))
    numeric_zone_ids = [int(k) for k in zones.keys() if str(k).isdigit()]
    max_zone_idx = max(numeric_zone_ids, default=1000)

    raw_pending = _mget(player, "pending")
    pending_plain = raw_pending.copy() if hasattr(raw_pending, "copy") else (raw_pending or [])
    if not isinstance(pending_plain, list):
        pending_plain = []

    endless_pending = bool(_mget(game, "_studio_endless_pending", False))
    if endless_mode and endless_pending and pending_plain:
        # Defer endless zone creation until pending (e.g. rogue_5 DRAW_COPPER) completes
        return

    last_was_end = bool(_mget(game, "_last_node_is_zone_end", False))
    last_zone_raw = _mget(game, "_last_node_zone")
    last_zone = int(last_zone_raw if last_zone_raw is not None else -1)
    if "_last_node_is_zone_end" in game:
        game["_last_node_is_zone_end"] = False
    if "_last_node_zone" in game:
        game["_last_node_zone"] = -1

    cur_zone_idx = int(_mget(cursor, "zone", max_zone_idx) or max_zone_idx)
    _, cur_node = _get_cursor_node_info(cur)
    standing_on_final_end = bool(
        cur_node
        and cur_node.get("zone_end")
        and str(cur_zone_idx + 1) not in zones
    )

    should_spawn_endless = endless_mode and not pending_plain and (
        endless_pending
        or _mget(player, "state") != "WAIT_MOVE"
        or standing_on_final_end
        or (last_was_end and last_zone >= max_zone_idx)
    )

    entered_new_zone = (
        should_spawn_endless
        or last_was_end
        or (last_zone >= 0 and cur_zone_idx > last_zone)
    )

    if should_spawn_endless:
        theme_id = _safe_theme_id(
            player_data,
            getattr(rlv2_manager, "theme_id", None) if rlv2_manager is not None else None,
        )
        next_zone_idx = max_zone_idx + 1
        zones[str(next_zone_idx)] = _build_endless_zone(theme_id, next_zone_idx)
        replace_overlay_dict(cur, "map", {"zones": zones})
        player["cursor"] = {"zone": next_zone_idx, "position": None}
        player["state"] = "WAIT_MOVE"
        player["pending"] = []
        game["modeGrade"] = min(99, int(_mget(game, "modeGrade", 0) or 0) + 1)
        game["_endless_depth"] = int(_mget(game, "_endless_depth", 0) or 0) + 1
        if "_studio_endless_pending" in game:
            game["_studio_endless_pending"] = False
        if "_studio_endless_from_zone" in game:
            game["_studio_endless_from_zone"] = -1

    if interest_bonus and entered_new_zone:
        prop["gold"] = int(_mget(prop, "gold", 0) or 0) + 25
