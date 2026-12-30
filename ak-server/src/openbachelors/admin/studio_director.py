"""Studio D1/D2/D3: Live Roguelike Director, Official-Topology Per-Zone Presets,
Hot-Splice Boss Shortcut, Real Victory Settlement, Deterministic Seed, and Run Map Archives.
"""

from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
import random
import re
import secrets
import time
from typing import Any
from uuid import uuid4

from ..const.filepath import ROGUELIKE_TOPIC_TABLE
from ..const.json_const import false, null, true
from ..util.const_json_loader import const_json_loader
from ..util.save_lock import player_save_lock
from .battle_reports import aggregate_reports_for_run
from .snapshots import (
    _atomic_write_json,
    _compute_run_seed_pos_stage,
    infer_player_id,
    is_rlv2_active,
    replace_overlay_dict,
)
from .studio_roguelike import (
    BUILTIN_PACK_IDS,
    NODE_TYPE_INT_TO_NAME,
    STUDIO_PACKS_DIR,
    _copy_mapping,
    _get_cursor_node_info,
    _get_theme_relic_pool,
    _get_theme_stages_dict,
    _get_theme_ticket_id,
    _grant_relics_to_player_data,
    _mget,
    _pick_theme_stages,
    _rebuild_theme_modules_for_zones,
    _require_active_game,
    _safe_theme_id,
    _sanitize_pack_id,
    _strict_int,
    get_studio_rules,
    make_node_id,
    normalize_node_custom_rewards,
    resolve_theme_node_type_int,
    save_pack,
    update_studio_rules,
)

RUN_ARCHIVES_DIR = Path("save/studio/run_archives")
DIRECTOR_TRIGGERS_PATH = Path("save/studio/director_triggers.json")
MAX_RUN_ARCHIVES = 100
MAX_TRIGGER_LOG_ENTRIES = 50
_ARCHIVE_INDEX_FILENAME = "index.json"

_SAFE_ARCHIVE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$")
_SAFE_NODE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
_SAFE_TRIGGER_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")

# ---------------------------------------------------------------------------
# Offline Built-in Fallback Catalogs (100% CI-safe without res/excel/)
# ---------------------------------------------------------------------------

OFFLINE_THEME_ENDINGS: dict[str, list[dict[str, Any]]] = {
    "rogue_1": [
        {
            "id": "ro_ending_1",
            "name": "舞会终场",
            "boss_stage": "ro1_b_4",
            "description": "猩红剧团的帷幕落下，在长夜尽头与“猩红血钻”决出终局。",
            "unlocked": True,
        },
        {
            "id": "ro_ending_2",
            "name": "滑稽喜剧",
            "boss_stage": "ro1_b_5",
            "description": "悲剧之锁在古堡深处苏醒，唯有击碎枷锁方能终结演出。",
            "unlocked": True,
        },
        {
            "id": "ro_ending_3",
            "name": "盛大揭幕",
            "boss_stage": "ro1_b_6",
            "description": "喉舌为观众揭开终幕，直面剧团幕后传声者。",
            "unlocked": True,
        },
        {
            "id": "ro_ending_4",
            "name": "沉默之章",
            "boss_stage": "ro1_b_7",
            "description": "剧作家落笔收束一切，在终极舞台上改写剧本。",
            "unlocked": True,
        },
    ],
    "rogue_2": [
        {
            "id": "ro2_ending_1",
            "name": "平凡即是喜乐",
            "boss_stage": "ro2_b_4",
            "description": "突破海沫与迷途之潮，回归伊比利亚的平静黎明。",
            "unlocked": True,
        },
        {
            "id": "ro2_ending_2",
            "name": "静谧时代",
            "boss_stage": "ro2_b_5",
            "description": "与最后的骑士展开寒冰决战，决定潮汐的命运。",
            "unlocked": True,
        },
        {
            "id": "ro2_ending_3",
            "name": "息潮的代价",
            "boss_stage": "ro2_b_6",
            "description": "在深蓝之树下直面大群意志，以人之决意平息海潮。",
            "unlocked": True,
        },
        {
            "id": "ro2_ending_4",
            "name": "如星空般深蓝",
            "boss_stage": "ro2_b_7",
            "description": "越过进化与星海的边界，直面水月与伊祖米克的终局。",
            "unlocked": True,
        },
    ],
    "rogue_3": [
        {
            "id": "ro3_ending_1",
            "name": "越过群山",
            "boss_stage": "ro3_b_4",
            "description": "登上巍峨银凇之巅，见证萨米冰原的终结试炼。",
            "unlocked": True,
        },
        {
            "id": "ro3_ending_2",
            "name": "直至冬夜降临",
            "boss_stage": "ro3_b_5",
            "description": "直面萨米之熵的侵蚀，在无尽极夜中燃起火种。",
            "unlocked": True,
        },
        {
            "id": "ro3_ending_3",
            "name": "自深处的一瞥",
            "boss_stage": "ro3_b_6",
            "description": "闯入园丁守护的禁域，窥见星门彼端的真实。",
            "unlocked": True,
        },
        {
            "id": "ro3_ending_4",
            "name": "终始",
            "boss_stage": "ro3_b_7",
            "description": "跨越永恒黄沙与时光之沙，完成巨构之下的终始轮回。",
            "unlocked": True,
        },
        {
            "id": "ro3_ending_c",
            "name": "短暂光芒",
            "boss_stage": "ro3_b_4",
            "description": "为后来者劈开前路，在命运交汇点留下微光。",
            "unlocked": True,
        },
    ],
    "rogue_4": [
        {
            "id": "ro4_ending_1",
            "name": "憧憬未来",
            "boss_stage": "ro4_b_4",
            "description": "在巫妖之主的紧急授课中证明今人的信念。",
            "unlocked": True,
        },
        {
            "id": "ro4_ending_2",
            "name": "双王记",
            "boss_stage": "ro4_b_5",
            "description": "踏入朝谒之殿，直面卡兹戴尔历史的双王幻影。",
            "unlocked": True,
        },
        {
            "id": "ro4_ending_3",
            "name": "天使之城",
            "boss_stage": "ro4_b_6",
            "description": "步入圣城异想，揭示萨卡兹与萨科塔交织的回响。",
            "unlocked": True,
        },
        {
            "id": "ro4_ending_4",
            "name": "遁入阇那",
            "boss_stage": "ro4_b_7",
            "description": "与奎隆论道授法，在阿纳萨寓言中寻得解脱。",
            "unlocked": True,
        },
        {
            "id": "ro4_ending_5",
            "name": "无瑕之日",
            "boss_stage": "ro4_b_8",
            "description": "跨越死魂灵的终极想象，迎接不容拒绝的终章决战。",
            "unlocked": True,
        },
    ],
    "rogue_5": [
        {
            "id": "ro5_ending_1",
            "name": "依律镇抚",
            "boss_stage": "ro5_b_4",
            "description": "入破岁阵祀镇抚界园，以秉烛之剑封镇岁兽异动。",
            "unlocked": True,
        },
        {
            "id": "ro5_ending_2",
            "name": "长卷留痕",
            "boss_stage": "ro5_b_5",
            "description": "昔字如烟散尽，于祠堂画卷深处觅得失落踪迹。",
            "unlocked": True,
        },
        {
            "id": "ro5_ending_3",
            "name": "黑白入玄",
            "boss_stage": "ro5_b_6",
            "description": "引镇仪入岁陵，与谋岁者对弈于黑白纵横之间。",
            "unlocked": True,
        },
        {
            "id": "ro5_ending_4",
            "name": "无中生有",
            "boss_stage": "ro5_b_7",
            "description": "于岁识再历末狩之役，在无字长卷落笔生墨。",
            "unlocked": True,
        },
        {
            "id": "ro5_ending_5",
            "name": "落子无悔",
            "boss_stage": "ro5_b_8",
            "description": "以录忆定乾坤，在有限与无垠的交界点灭妄念。",
            "unlocked": True,
        },
    ],
    "rogue_6": [
        {
            "id": "ro6_ending_1",
            "name": "强制重启",
            "boss_stage": "ro6_b_4",
            "description": "在永无安宁的递归栈底触发重启，终结异常进程。",
            "unlocked": True,
        },
        {
            "id": "ro6_ending_2",
            "name": "维度重构",
            "boss_stage": "ro6_b_5",
            "description": "直面混沌源阶理论，于调试边界重构维度。",
            "unlocked": True,
        },
        {
            "id": "ro6_ending_3",
            "name": "纠缠，调和",
            "boss_stage": "ro6_b_6",
            "description": "突破畸症中枢冲突，完成异质存在的终极调和。",
            "unlocked": True,
        },
        {
            "id": "ro6_ending_4",
            "name": "旧日重燃",
            "boss_stage": "ro6_b_7",
            "description": "在熄日尽头重燃火种，跨越黑流树海的最终试炼。",
            "unlocked": True,
        },
    ],
}

OFFLINE_THEME_STAGES: dict[str, dict[str, list[str]]] = {
    "rogue_1": {
        "normal": ["ro1_n_1_1", "ro1_n_1_2", "ro1_n_2_1", "ro1_n_2_2", "ro1_n_3_1"],
        "elite": ["ro1_e_1_1", "ro1_e_2_1", "ro1_e_3_1", "ro1_e_4_1"],
        "boss": ["ro1_b_1", "ro1_b_2", "ro1_b_3", "ro1_b_4", "ro1_b_5", "ro1_b_6", "ro1_b_7"],
    },
    "rogue_2": {
        "normal": ["ro2_n_1_1", "ro2_n_1_2", "ro2_n_2_1", "ro2_n_2_2", "ro2_n_3_1"],
        "elite": ["ro2_e_1_1", "ro2_e_2_1", "ro2_e_3_1", "ro2_e_4_1"],
        "boss": ["ro2_b_1", "ro2_b_2", "ro2_b_3", "ro2_b_4", "ro2_b_5", "ro2_b_6", "ro2_b_7"],
    },
    "rogue_3": {
        "normal": ["ro3_n_1_1", "ro3_n_1_2", "ro3_n_2_1", "ro3_n_2_2", "ro3_n_3_1"],
        "elite": ["ro3_e_1_1", "ro3_e_2_1", "ro3_e_3_1", "ro3_e_4_1"],
        "boss": ["ro3_b_1", "ro3_b_2", "ro3_b_3", "ro3_b_4", "ro3_b_5", "ro3_b_6", "ro3_b_7"],
    },
    "rogue_4": {
        "normal": ["ro4_n_1_1", "ro4_n_1_2", "ro4_n_2_1", "ro4_n_2_2", "ro4_n_3_1"],
        "elite": ["ro4_e_1_1", "ro4_e_2_1", "ro4_e_3_1", "ro4_e_4_1"],
        "boss": ["ro4_b_1", "ro4_b_2", "ro4_b_3", "ro4_b_4", "ro4_b_5", "ro4_b_6", "ro4_b_7", "ro4_b_8"],
    },
    "rogue_5": {
        "normal": ["ro5_n_1_1", "ro5_n_1_2", "ro5_n_2_1", "ro5_n_2_2", "ro5_n_3_1"],
        "elite": ["ro5_e_1_1", "ro5_e_2_1", "ro5_e_3_1", "ro5_e_4_1"],
        "boss": ["ro5_b_1", "ro5_b_2", "ro5_b_3", "ro5_b_4", "ro5_b_5", "ro5_b_6", "ro5_b_7", "ro5_b_8"],
    },
    "rogue_6": {
        "normal": ["ro6_n_1_1", "ro6_n_1_2", "ro6_n_2_1", "ro6_n_2_2", "ro6_n_3_1"],
        "elite": ["ro6_e_1_1", "ro6_e_2_1", "ro6_e_3_1", "ro6_e_4_1"],
        "boss": ["ro6_b_1", "ro6_b_2", "ro6_b_3", "ro6_b_4", "ro6_b_5", "ro6_b_6", "ro6_b_7"],
    },
}

OFFLINE_THEME_RELICS: dict[str, list[str]] = {
    "rogue_1": ["rogue_1_relic_legacy_1", "rogue_1_relic_legacy_2", "rogue_1_relic_legacy_3"],
    "rogue_2": ["rogue_2_relic_legacy_1", "rogue_2_relic_legacy_2", "rogue_2_relic_legacy_3"],
    "rogue_3": ["rogue_3_relic_legacy_1", "rogue_3_relic_legacy_2", "rogue_3_relic_legacy_3"],
    "rogue_4": ["rogue_4_relic_legacy_1", "rogue_4_relic_legacy_2", "rogue_4_relic_legacy_3"],
    "rogue_5": ["rogue_5_relic_legacy_1", "rogue_5_relic_legacy_2", "rogue_5_relic_legacy_3"],
    "rogue_6": ["rogue_6_relic_legacy_1", "rogue_6_relic_legacy_2", "rogue_6_relic_legacy_3"],
}

OFFLINE_THEME_GOLD: dict[str, str] = {
    f"rogue_{i}": f"rogue_{i}_gold" for i in range(1, 7)
}

_UI_NODE_TYPE_NAMES: dict[int, str] = {
    1: "BATTLE",
    2: "ELITE",
    4: "BOSS",
    8: "SHOP",
    16: "REST",
    32: "INCIDENT",
    64: "TREASURE",
    128: "ENTERTAINMENT",
    256: "UNKNOWN",
    512: "WISH",
    1024: "SACRIFICE",
    2048: "EXPEDITION",
    4096: "SHOP",
    8192: "PORTAL",
    16384: "MISSION",
    32768: "STORY",
    65536: "STORY_HIDDEN",
    131072: "ALCHEMY",
    262144: "DUEL",
    524288: "SPECIAL_ZONE",
    1048576: "STASHED_RECRUIT",
    8388608: "FINAL",
    268435456: "ENTRANCE",
}


# ---------------------------------------------------------------------------
# Basic Sanitizers & Theme Helpers
# ---------------------------------------------------------------------------


def _sanitize_archive_id(raw_id: str) -> str:
    val = str(raw_id or "").strip()
    if (
        not val
        or ".." in val
        or "/" in val
        or "\\" in val
        or "\x00" in val
        or val.lower() == "index"
        or not _SAFE_ARCHIVE_ID_RE.fullmatch(val)
    ):
        raise ValueError(f"Invalid archive_id: {raw_id!r}")
    return val


def _sanitize_node_id(raw_id: str) -> str:
    val = str(raw_id or "").strip()
    if (
        not val
        or ".." in val
        or "/" in val
        or "\\" in val
        or "\x00" in val
        or not _SAFE_NODE_ID_RE.fullmatch(val)
    ):
        raise ValueError(f"Invalid node_id: {raw_id!r}")
    return val


def _normalize_zone_idx(raw_zone_idx: int) -> int:
    z = int(raw_zone_idx)
    if z < 0:
        raise ValueError(f"Invalid zone index: {raw_zone_idx}")
    if z >= 1000:
        return z
    if z == 0:
        return 1000
    return 1000 + (z - 1)


def node_type_int_to_name(type_int: Any) -> str:
    try:
        val = int(type_int)
    except (TypeError, ValueError):
        return "UNKNOWN"
    return _UI_NODE_TYPE_NAMES.get(val, f"TYPE_{val}")


def generate_run_seed() -> str:
    """Generate a readable deterministic run seed such as AK-9F3C-2B1E."""
    return f"AK-{secrets.token_hex(2).upper()}-{secrets.token_hex(2).upper()}"


def get_theme_endings(theme_id: str) -> list[dict[str, Any]]:
    """Return available endings for a theme with full offline fallback."""
    theme = str(theme_id or "rogue_5").strip() or "rogue_5"
    fallback_list = OFFLINE_THEME_ENDINGS.get(theme) or OFFLINE_THEME_ENDINGS["rogue_5"]
    fallback_by_id = {e["id"]: e for e in fallback_list}

    try:
        if ROGUELIKE_TOPIC_TABLE in const_json_loader:
            details = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"]
            if theme in details:
                theme_detail = details[theme]
                endings_obj = _copy_mapping(_mget(theme_detail, "endings"))
                stages_obj = _copy_mapping(_mget(theme_detail, "stages"))
                theme_num = theme.rpartition("_")[-1]
                boss_stages = [
                    str(sid)
                    for sid, sobj in stages_obj.items()
                    if isinstance(sobj, dict)
                    and (sobj.get("isBoss") or "_b_" in str(sid))
                    and not str(sid).endswith(("_b", "_c", "_d"))
                ]
                out: list[dict[str, Any]] = []
                for idx, (eid, eobj) in enumerate(endings_obj.items()):
                    e_dict = _copy_mapping(eobj)
                    fb = fallback_by_id.get(str(eid), {})
                    boss_stage = str(fb.get("boss_stage") or "")
                    if not boss_stage:
                        cand = f"ro{theme_num}_b_{4 + idx}"
                        if cand in stages_obj:
                            boss_stage = cand
                        elif boss_stages:
                            boss_stage = boss_stages[min(idx + 3, len(boss_stages) - 1)]
                    out.append(
                        {
                            "id": str(eid),
                            "name": str(e_dict.get("name") or fb.get("name") or eid),
                            "boss_stage": boss_stage,
                            "description": str(
                                e_dict.get("desc")
                                or e_dict.get("description")
                                or fb.get("description")
                                or ""
                            ),
                            "unlocked": True,
                        }
                    )
                if out:
                    return out
    except Exception:
        pass

    return deepcopy(fallback_list)


def _get_ending_meta(theme_id: str, ending_id: str) -> dict[str, Any] | None:
    target = str(ending_id or "").strip()
    if not target:
        return None
    for item in get_theme_endings(theme_id):
        if item["id"] == target:
            return item
    return None


def _validate_ending_id(theme_id: str, ending_id: str) -> str:
    target = str(ending_id or "").strip()
    if not target:
        return ""
    valid = [e["id"] for e in get_theme_endings(theme_id)]
    if target not in valid:
        raise ValueError(
            f"Ending {target!r} is not valid for theme {theme_id!r}. Valid endings: {valid}"
        )
    return target


def _pack_exists(pack_id: str) -> bool:
    try:
        safe = _sanitize_pack_id(pack_id)
    except ValueError:
        return False
    if safe in BUILTIN_PACK_IDS:
        return True
    from . import studio_roguelike

    return studio_roguelike._pack_file(safe).is_file()


def _extract_run_seed(game: dict[str, Any]) -> str:
    if game.get("_studio_seed_cleared"):
        return ""
    raw_studio = game.get("_studio_seed")
    if raw_studio is not None and str(raw_studio).strip() != "":
        return str(raw_studio).strip()
    raw_game = game.get("seed")
    if raw_game is not None and str(raw_game).strip() != "":
        return str(raw_game).strip()
    return ""


def _get_theme_stage_pool(
    theme_id: str,
    kind: str,
    zone_idx: int = 1000,
) -> list[str]:
    """Return stage pool checking official topologies, gamedata excel, then offline fallback."""
    theme = str(theme_id or "rogue_5").strip() or "rogue_5"
    pool: list[str] = []

    # 1. Harvest official captured topology stages for this theme/zone if populated
    try:
        from ..bp import bp_rlv2

        official_map = (
            bp_rlv2.R6_OFFICIAL_ZONES
            if theme == "rogue_6"
            else bp_rlv2.THEME_OFFICIAL_ZONES.get(theme, {})
        )
        official_zone = official_map.get(str(zone_idx)) if isinstance(official_map, dict) else None
        if isinstance(official_zone, dict):
            want_type = {"normal": 1, "elite": 2, "boss": 4}.get(kind, 1)
            for nd in (official_zone.get("nodes") or {}).values():
                if isinstance(nd, dict) and nd.get("type") == want_type and nd.get("stage"):
                    sid = str(nd["stage"])
                    if sid not in pool:
                        pool.append(sid)
    except Exception:
        pass

    # 2. Gamedata table stages (safe offline)
    try:
        picked = _pick_theme_stages(theme, kind, 12)
        for sid in picked:
            if sid and sid not in pool:
                pool.append(sid)
    except Exception:
        pass

    # 3. Built-in offline fallback
    if not pool:
        fb_theme = OFFLINE_THEME_STAGES.get(theme) or OFFLINE_THEME_STAGES["rogue_5"]
        pool = list(fb_theme.get(kind) or fb_theme["normal"])
    return pool


def _get_safe_relic_pool(theme_id: str) -> list[str]:
    theme = str(theme_id or "rogue_5").strip() or "rogue_5"
    try:
        pool = _get_theme_relic_pool(theme)
        if pool:
            return pool
    except Exception:
        pass
    return list(OFFLINE_THEME_RELICS.get(theme) or OFFLINE_THEME_RELICS["rogue_5"])


def _get_safe_ticket_id(theme_id: str, sp: bool = True) -> str:
    theme = str(theme_id or "rogue_5").strip() or "rogue_5"
    try:
        tid = _get_theme_ticket_id(theme, sp=sp)
        if tid:
            return tid
    except Exception:
        pass
    return f"{theme}_recruit_ticket_warrior{'_sp' if sp else ''}"


def _get_safe_gold_id(theme_id: str, detail_obj: Any = None) -> str:
    theme = str(theme_id or "rogue_5").strip() or "rogue_5"
    try:
        if detail_obj is not None:
            gid = detail_obj["gameConst"]["goldItemId"]
            if gid:
                return str(gid)
    except Exception:
        pass
    try:
        if ROGUELIKE_TOPIC_TABLE in const_json_loader:
            details = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"]
            if theme in details:
                gid = details[theme]["gameConst"]["goldItemId"]
                if gid:
                    return str(gid)
    except Exception:
        pass
    return OFFLINE_THEME_GOLD.get(theme, f"{theme}_gold")


# ---------------------------------------------------------------------------
# 5 Official-Topology Per-Zone Presets
# ---------------------------------------------------------------------------

ZONE_PRESET_CATALOG: tuple[dict[str, Any], ...] = (
    {
        "id": "official_diamond",
        "name": "经典菱形双路",
        "subtitle": "1 → 2 → 3 → 2 → 1 官服标准探索结构",
        "description": "复刻肉鸽经典菱形分合拓扑：单入口双分支展开至三线中段（战斗/紧急/事件/商店），末段收束直通出口。",
        "recommended_for": "常规发育与均衡探索（第 1–4 层）",
        "tags": ["官方拓扑", "均衡", "双路分合"],
        "nodes": [
            {"x": 0, "y": 0, "type": "BATTLE", "next": [(1, 0), (1, 1)]},
            {"x": 1, "y": 0, "type": "BATTLE", "next": [(2, 0), (2, 1)]},
            {"x": 1, "y": 1, "type": "INCIDENT", "next": [(2, 1), (2, 2)]},
            {"x": 2, "y": 0, "type": "ELITE", "next": [(3, 0)]},
            {"x": 2, "y": 1, "type": "INCIDENT", "next": [(3, 0), (3, 1)]},
            {"x": 2, "y": 2, "type": "SHOP", "next": [(3, 1)]},
            {"x": 3, "y": 0, "type": "REST", "next": [(4, 0)]},
            {"x": 3, "y": 1, "type": "TREASURE", "next": [(4, 0)]},
            {"x": 4, "y": 0, "type": "BOSS", "next": [], "zone_end": True},
        ],
    },
    {
        "id": "official_wide_explore",
        "name": "三线宽域探索",
        "subtitle": "11 节点 · 双入口三线斜连 · 双出口",
        "description": "官服深层宽域探索布局：双入口进入三线交错网络，含大量跨线对角路径，最终通向 Boss 与商店双出口。",
        "recommended_for": "深度发育、搜刮藏品与多路线抉择",
        "tags": ["官方拓扑", "宽域", "11节点", "双出口"],
        "nodes": [
            {"x": 0, "y": 0, "type": "BATTLE", "next": [(1, 0), (1, 1)]},
            {"x": 0, "y": 1, "type": "INCIDENT", "next": [(1, 1), (1, 2)]},
            {"x": 1, "y": 0, "type": "BATTLE", "next": [(2, 0), (2, 1)]},
            {"x": 1, "y": 1, "type": "ELITE", "next": [(2, 0), (2, 1), (2, 2)]},
            {"x": 1, "y": 2, "type": "SHOP", "next": [(2, 1), (2, 2)]},
            {"x": 2, "y": 0, "type": "TREASURE", "next": [(3, 0)]},
            {"x": 2, "y": 1, "type": "WISH", "next": [(3, 0)]},
            {"x": 2, "y": 2, "type": "BATTLE", "next": [(3, 0)]},
            {"x": 3, "y": 0, "type": "REST", "next": [(4, 0), (4, 1)]},
            {"x": 4, "y": 0, "type": "BOSS", "next": [], "zone_end": True},
            {"x": 4, "y": 1, "type": "SHOP", "next": [], "zone_end": True},
        ],
    },
    {
        "id": "official_elite_gauntlet",
        "name": "高危精英走廊",
        "subtitle": "8 节点 · 高密度紧急作战 + 丰厚悬赏奖励",
        "description": "专为成型阵容打造的高压精英挑战走廊，紧急作战与终局 Boss 均预置丰厚的源石锭、希望与藏品悬赏。",
        "recommended_for": "高难测试、阵容强度验证、速刷藏品",
        "tags": ["高危", "精英密集", "丰厚悬赏"],
        "nodes": [
            {"x": 0, "y": 0, "type": "BATTLE", "next": [(1, 0), (1, 1)]},
            {
                "x": 1,
                "y": 0,
                "type": "ELITE",
                "next": [(2, 0), (2, 1)],
                "reward_template": "elite_gold",
            },
            {
                "x": 1,
                "y": 1,
                "type": "ELITE",
                "next": [(2, 1)],
                "reward_template": "elite_shield",
            },
            {"x": 2, "y": 0, "type": "BATTLE", "next": [(3, 0)]},
            {
                "x": 2,
                "y": 1,
                "type": "ELITE",
                "next": [(3, 0), (3, 1)],
                "reward_template": "elite_relic",
            },
            {"x": 3, "y": 0, "type": "REST", "next": [(4, 0)]},
            {
                "x": 3,
                "y": 1,
                "type": "ELITE",
                "next": [(4, 0)],
                "reward_template": "elite_ticket",
            },
            {
                "x": 4,
                "y": 0,
                "type": "BOSS",
                "next": [],
                "zone_end": True,
                "reward_template": "boss_jackpot",
            },
        ],
    },
    {
        "id": "official_trade_haven",
        "name": "商贸奇遇休整线",
        "subtitle": "8 节点 · 商店 / 奇遇 / 许愿 / 宝箱全功能补给",
        "description": "近乎零战损的黄金补给层：串联双商店、双奇遇、许愿与藏品宝箱，一回合内完成构筑起飞。",
        "recommended_for": "经济滚雪球、藏品构筑、低血量休整",
        "tags": ["商贸", "奇遇", "零压发育"],
        "nodes": [
            {"x": 0, "y": 0, "type": "SHOP", "next": [(1, 0), (1, 1)]},
            {"x": 1, "y": 0, "type": "INCIDENT", "next": [(2, 0), (2, 1)]},
            {
                "x": 1,
                "y": 1,
                "type": "TREASURE",
                "next": [(2, 1)],
                "reward_template": "supply_small",
            },
            {"x": 2, "y": 0, "type": "WISH", "next": [(3, 0)]},
            {"x": 2, "y": 1, "type": "SHOP", "next": [(3, 0), (3, 1)]},
            {"x": 3, "y": 0, "type": "REST", "next": [(4, 0)]},
            {"x": 3, "y": 1, "type": "INCIDENT", "next": [(4, 0)]},
            {
                "x": 4,
                "y": 0,
                "type": "TREASURE",
                "next": [],
                "zone_end": True,
                "reward_template": "supply_big",
            },
        ],
    },
    {
        "id": "official_boss_express",
        "name": "速通直击 Boss 线",
        "subtitle": "4 节点 · 整备即刻决战终局首领",
        "description": "极简 4 节点直通 Boss 通道：商店补给后经精英或奇遇捷径直面首领，可勾选击败后直接触发真结局通关结算。",
        "recommended_for": "Boss 练图、速通挑战、一键真结局验收",
        "tags": ["速通", "直击Boss", "4节点"],
        "nodes": [
            {"x": 0, "y": 0, "type": "SHOP", "next": [(1, 0), (1, 1)]},
            {
                "x": 1,
                "y": 0,
                "type": "ELITE",
                "next": [(2, 0)],
                "reward_template": "elite_gold",
            },
            {
                "x": 1,
                "y": 1,
                "type": "INCIDENT",
                "next": [(2, 0)],
                "reward_template": "supply_small",
            },
            {
                "x": 2,
                "y": 0,
                "type": "BOSS",
                "next": [],
                "zone_end": True,
                "reward_template": "boss_jackpot",
            },
        ],
    },
)

_PRESET_BY_ID: dict[str, dict[str, Any]] = {p["id"]: p for p in ZONE_PRESET_CATALOG}
_PRESET_ALIASES: dict[str, str] = {
    "official_boon_garden": "official_trade_haven",
}


def _build_preset_reward(
    reward_template: str,
    theme_id: str,
    rng: random.Random,
) -> dict[str, Any] | None:
    if not reward_template:
        return None
    relics = _get_safe_relic_pool(theme_id)
    ticket_sp = _get_safe_ticket_id(theme_id, sp=True)
    pick_relic = lambda: rng.choice(relics) if relics else ""

    if reward_template == "elite_gold":
        return {"gold": 20, "hope": 3}
    if reward_template == "elite_shield":
        return {"gold": 15, "shield": 3}
    if reward_template == "elite_relic":
        r = pick_relic()
        out: dict[str, Any] = {"gold": 20, "hope": 4}
        if r:
            out["relics"] = [r]
        return out
    if reward_template == "elite_ticket":
        out = {"gold": 25, "hope": 4}
        if ticket_sp:
            out["tickets"] = [ticket_sp]
        return out
    if reward_template == "supply_small":
        return {"gold": 20, "hope": 3, "shield": 2}
    if reward_template == "supply_big":
        r = pick_relic()
        out = {"gold": 35, "hope": 5}
        if r:
            out["relics"] = [r]
        return out
    if reward_template == "boss_jackpot":
        out = {"gold": 60, "hope": 6}
        picked = [r for r in (pick_relic(), pick_relic()) if r]
        if picked:
            out["relics"] = picked
        return out
    return None


def list_zone_presets(theme_id: str = "rogue_5") -> list[dict[str, Any]]:
    """Return metadata and normalized UI preview topology for all 5 official-topology presets."""
    theme = str(theme_id or "rogue_5").strip() or "rogue_5"
    out: list[dict[str, Any]] = []
    for preset in ZONE_PRESET_CATALOG:
        spec_nodes = preset["nodes"]
        preview_nodes: list[dict[str, Any]] = []
        edge_count = 0
        for item in spec_nodes:
            x, y = int(item["x"]), int(item["y"])
            nid = make_node_id(x, y)
            type_int = resolve_theme_node_type_int(item["type"], theme)
            next_ids = [make_node_id(int(nx), int(ny)) for nx, ny in item.get("next", [])]
            edge_count += len(next_ids)
            preview_nodes.append(
                {
                    "id": nid,
                    "x": x,
                    "y": y,
                    "type": type_int,
                    "type_name": node_type_int_to_name(type_int),
                    "next": next_ids,
                    "zone_end": bool(item.get("zone_end", False)),
                    "has_rewards": bool(item.get("reward_template")),
                }
            )
        out.append(
            {
                "id": preset["id"],
                "name": preset["name"],
                "subtitle": preset["subtitle"],
                "description": preset["description"],
                "node_count": len(preview_nodes),
                "edge_count": edge_count,
                "recommended_for": preset["recommended_for"],
                "preview_nodes": preview_nodes,
                "tags": list(preset["tags"]),
            }
        )
    return out


def build_zone_from_preset(
    theme_id: str,
    zone_idx: int,
    preset_id: str,
    seed: str | None = None,
    clear_run_on_boss: bool = False,
    ending_id: str = "",
) -> dict[str, Any]:
    """Build a valid rlv2 zone dict from one of the official-topology presets (or aliases)."""
    pid = str(preset_id or "").strip()
    preset = _PRESET_BY_ID.get(pid) or _PRESET_BY_ID.get(_PRESET_ALIASES.get(pid, ""))
    if preset is None:
        valid_keys = sorted(set(_PRESET_BY_ID.keys()) | set(_PRESET_ALIASES.keys()))
        raise ValueError(
            f"Unknown zone preset: {preset_id!r}. Valid: {valid_keys}"
        )

    theme = str(theme_id or "rogue_5").strip() or "rogue_5"
    validated_ending = _validate_ending_id(theme, ending_id) if ending_id else ""
    norm_zone_idx = _normalize_zone_idx(zone_idx)
    zone_num = max(0, norm_zone_idx - 1000)

    rng_seed = f"{seed or 'preset'}:{theme}:{norm_zone_idx}:{pid}"
    rng = random.Random(rng_seed)

    normal_pool = list(_get_theme_stage_pool(theme, "normal", norm_zone_idx))
    elite_pool = list(_get_theme_stage_pool(theme, "elite", norm_zone_idx))
    boss_pool = list(_get_theme_stage_pool(theme, "boss", norm_zone_idx))
    rng.shuffle(normal_pool)
    rng.shuffle(elite_pool)

    ending_meta = _get_ending_meta(theme, validated_ending) if validated_ending else None
    preferred_boss_stage = str((ending_meta or {}).get("boss_stage") or "")
    if not preferred_boss_stage:
        if boss_pool:
            preferred_boss_stage = boss_pool[min(zone_num + 3, len(boss_pool) - 1)]

    norm_cursor = 0
    elite_cursor = 0
    nodes_out: dict[str, dict[str, Any]] = {}

    for item in preset["nodes"]:
        x, y = int(item["x"]), int(item["y"])
        nid = make_node_id(x, y)
        abstract_type = str(item["type"])
        is_zone_end = bool(item.get("zone_end", False))

        # If clear_run_on_boss requested on a trade_haven exit, promote exit to BOSS
        if clear_run_on_boss and is_zone_end and abstract_type != "BOSS":
            if pid == "official_trade_haven" or not any(
                n["type"] == "BOSS" for n in preset["nodes"]
            ):
                abstract_type = "BOSS"

        type_int = resolve_theme_node_type_int(abstract_type, theme)
        node_out: dict[str, Any] = {
            "index": nid,
            "pos": {"x": x, "y": y},
            "next": [{"x": int(nx), "y": int(ny)} for nx, ny in item.get("next", [])],
            "type": type_int,
        }

        if type_int == 1 and normal_pool:
            node_out["stage"] = normal_pool[norm_cursor % len(normal_pool)]
            norm_cursor += 1
        elif type_int == 2 and elite_pool:
            node_out["stage"] = elite_pool[elite_cursor % len(elite_pool)]
            elite_cursor += 1
        elif type_int == 4:
            if preferred_boss_stage:
                node_out["stage"] = preferred_boss_stage
            elif boss_pool:
                node_out["stage"] = boss_pool[0]

        if is_zone_end:
            node_out["zone_end"] = True

        rewards = _build_preset_reward(str(item.get("reward_template") or ""), theme, rng)
        if rewards:
            node_out["_studio_rewards"] = rewards

        if clear_run_on_boss and type_int == 4:
            node_out["_studio_clear_on_win"] = True
            if validated_ending:
                node_out["_studio_ending_id"] = validated_ending

        nodes_out[nid] = node_out

    return {
        "id": f"zone_{zone_num + 1}",
        "index": norm_zone_idx,
        "_studio_custom": True,
        "_studio_preset_id": pid,
        "nodes": nodes_out,
        "variation": [],
    }


# ---------------------------------------------------------------------------
# Serialization & GridZone Sync Helpers
# ---------------------------------------------------------------------------


def _coord_to_node_id_map(nodes: dict[str, Any]) -> dict[tuple[int, int], str]:
    coord_map: dict[tuple[int, int], str] = {}
    for nid, nd in nodes.items():
        nd_dict = _copy_mapping(nd)
        pos = _copy_mapping(nd_dict.get("pos"))
        if "x" in pos and "y" in pos:
            coord_map[(int(pos["x"]), int(pos["y"]))] = str(nid)
    return coord_map


def _serialize_node_for_ui(
    nid: str,
    node_raw: Any,
    all_nodes: dict[str, Any],
    coord_map: dict[tuple[int, int], str] | None = None,
) -> dict[str, Any]:
    nd = _copy_mapping(node_raw)
    pos = _copy_mapping(nd.get("pos"))
    nx = int(pos.get("x", 0) or 0)
    ny = int(pos.get("y", 0) or 0)
    type_int = int(nd.get("type", 0) or 0)

    cmap = coord_map if coord_map is not None else _coord_to_node_id_map(all_nodes)
    next_ids: list[str] = []
    for ref in nd.get("next") or []:
        if isinstance(ref, dict) and "x" in ref and "y" in ref:
            coord = (int(ref["x"]), int(ref["y"]))
            target_id = cmap.get(coord, make_node_id(coord[0], coord[1]))
            if target_id not in next_ids:
                next_ids.append(target_id)
        elif isinstance(ref, str) and ref:
            if ref not in next_ids:
                next_ids.append(ref)

    raw_rewards = nd.get("_studio_rewards")
    rewards_copy = deepcopy(raw_rewards) if isinstance(raw_rewards, dict) and raw_rewards else None

    return {
        "id": str(nid),
        "x": nx,
        "y": ny,
        "type": type_int,
        "type_name": node_type_int_to_name(type_int),
        "stage": str(nd.get("stage") or ""),
        "next": next_ids,
        "zone_end": bool(nd.get("zone_end", False)),
        "clear_run_on_win": bool(nd.get("_studio_clear_on_win", False)),
        "ending_id": str(nd.get("_studio_ending_id") or ""),
        "custom_rewards": rewards_copy,
        "story_pack_id": str(nd.get("_studio_story_id") or ""),
        "custom_level_id": str(nd.get("_studio_level_id") or ""),
        "spliced": bool(nd.get("_studio_spliced", False)),
    }


def _serialize_zone_for_ui(
    z_idx: int,
    zone_raw: Any,
    cur_zone_idx: int = -1,
) -> dict[str, Any]:
    z_obj = _copy_mapping(zone_raw)
    nodes_dict = _copy_mapping(z_obj.get("nodes"))
    coord_map = _coord_to_node_id_map(nodes_dict)
    serialized_nodes = [
        _serialize_node_for_ui(str(nid), nd, nodes_dict, coord_map)
        for nid, nd in nodes_dict.items()
    ]
    serialized_nodes.sort(key=lambda n: (n["x"], n["y"], n["id"]))
    return {
        "index": int(z_obj.get("index") or z_idx),
        "id": str(z_obj.get("id") or f"zone_{max(1, z_idx - 999)}"),
        "is_current": (int(z_idx) == int(cur_zone_idx)),
        "is_custom": bool(z_obj.get("_studio_custom", False)),
        "preset_id": str(z_obj.get("_studio_preset_id") or ""),
        "nodes": serialized_nodes,
    }


def _sync_rogue6_grid_zone(cur: Any, theme: str, zone_obj: dict[str, Any]) -> None:
    if theme != "rogue_6":
        return
    module = deepcopy(_copy_mapping(_mget(cur, "module")))
    gz = dict(module.get("gridZone") or {})
    gz_zones = dict(gz.get("zones") or {})
    zid = str(zone_obj.get("id") or "zone_1")
    existing_gz_nodes = dict((gz_zones.get(zid) or {}).get("nodes") or {})
    new_gz_nodes: dict[str, Any] = {}
    for nid in (zone_obj.get("nodes") or {}).keys():
        if str(nid) in existing_gz_nodes:
            new_gz_nodes[str(nid)] = existing_gz_nodes[str(nid)]
        else:
            new_gz_nodes[str(nid)] = {"content": {}, "state": 0, "show": True}
    gz_zones[zid] = {"nodes": new_gz_nodes}
    gz["zones"] = gz_zones
    module["gridZone"] = gz
    replace_overlay_dict(cur, "module", module)


def _find_entrance_node_id_and_pos(nodes: dict[str, Any]) -> tuple[str, dict[str, int] | None]:
    best_key: tuple[int, int, int, str] | None = None
    best_id = ""
    best_pos: dict[str, int] | None = None
    for nid, nd in nodes.items():
        nd_dict = _copy_mapping(nd)
        pos = _copy_mapping(nd_dict.get("pos"))
        if "x" not in pos or "y" not in pos:
            continue
        x, y = int(pos["x"]), int(pos["y"])
        is_explicit_entrance = 0 if int(nd_dict.get("type") or 0) == 268435456 else 1
        key = (is_explicit_entrance, x, y, str(nid))
        if best_key is None or key < best_key:
            best_key = key
            best_id = str(nid)
            best_pos = {"x": x, "y": y}
    return best_id, best_pos


def _extract_property_summary(player: Any) -> dict[str, int]:
    prop = _copy_mapping(_mget(player, "property"))
    hp = _copy_mapping(prop.get("hp"))
    pop = _copy_mapping(prop.get("population"))
    pop_max = int(pop.get("max") or 0)
    pop_cost = int(pop.get("cost") or 0)
    return {
        "gold": int(prop.get("gold") or 0),
        "hope": max(0, pop_max - pop_cost),
        "hp_current": int(hp.get("current") or 0),
        "hp_max": int(hp.get("max") or 0),
        "shield": int(prop.get("shield") or 0),
        "capacity": int(prop.get("capacity") or 0),
    }


def _resolve_cursor_info(cur: Any) -> tuple[int, dict[str, int] | None, str]:
    player = _mget(cur, "player")
    cursor = _copy_mapping(_mget(player, "cursor"))
    cur_zone = int(cursor.get("zone") or 0)
    raw_pos = cursor.get("position")
    pos_dict = _copy_mapping(raw_pos) if raw_pos is not None else {}
    cur_pos: dict[str, int] | None = (
        {"x": int(pos_dict["x"]), "y": int(pos_dict["y"])}
        if "x" in pos_dict and "y" in pos_dict
        else None
    )
    node_id = ""
    if cur_pos is not None:
        zones = _copy_mapping(_mget(_mget(cur, "map"), "zones"))
        zone_obj = _copy_mapping(zones.get(str(cur_zone)))
        nodes = _copy_mapping(zone_obj.get("nodes"))
        cmap = _coord_to_node_id_map(nodes)
        node_id = cmap.get((cur_pos["x"], cur_pos["y"]), make_node_id(cur_pos["x"], cur_pos["y"]))
    return cur_zone, cur_pos, node_id


# ---------------------------------------------------------------------------
# Live Run Inspection & Surgical Editing
# ---------------------------------------------------------------------------


def inspect_live_run(player_data: Any, player_id: str = "default") -> dict[str, Any]:
    """Inspect current live roguelike run topology, seed, endings, and director state."""
    rules = get_studio_rules()
    try:
        cur = _mget(_mget(player_data, "rlv2"), "current")
        cur_plain = _copy_mapping(cur)
        game = _copy_mapping(_mget(cur, "game")) if cur else {}
    except Exception:
        cur = None
        cur_plain = {}
        game = {}

    if not cur or not is_rlv2_active(cur_plain):
        theme = _safe_theme_id(player_data)
        return {
            "ok": True,
            "player_id": player_id,
            "active": False,
            "theme": theme,
            "mode": "",
            "mode_grade": 0,
            "seed": str(rules.get("custom_seed") or ""),
            "to_ending": "",
            "available_endings": get_theme_endings(theme),
            "cursor": {"zone": 0, "position": None, "node_id": ""},
            "state": "INACTIVE",
            "next_zone_idx": 1000,
            "zones": {},
            "property": {
                "gold": 0,
                "hope": 0,
                "hp_current": 0,
                "hp_max": 0,
                "shield": 0,
                "capacity": 0,
            },
            "relic_count": 0,
            "char_count": 0,
            "victory_pending": False,
            "spliced_count": 0,
            "presets": list_zone_presets(theme),
            "trigger_log": [],
            "fired_triggers": [],
        }

    theme = _safe_theme_id(player_data, game.get("theme"))
    player = _mget(cur, "player")
    cur_zone, cur_pos, cur_node_id = _resolve_cursor_info(cur)
    state = str(_mget(player, "state", "") or "")
    to_ending = str(_mget(player, "toEnding", "") or "")
    seed = _extract_run_seed(game)

    raw_zones = _copy_mapping(_mget(_mget(cur, "map"), "zones"))
    sorted_keys = sorted(
        raw_zones.keys(),
        key=lambda k: int(k) if str(k).lstrip("-").isdigit() else 0,
    )
    zones_ui: dict[str, dict[str, Any]] = {}
    spliced_nodes_count = 0
    for zk in sorted_keys:
        z_int = int(zk) if str(zk).lstrip("-").isdigit() else 1000
        z_ui = _serialize_zone_for_ui(z_int, raw_zones[zk], cur_zone)
        zones_ui[str(zk)] = z_ui
        spliced_nodes_count += sum(1 for n in z_ui["nodes"] if n.get("spliced"))

    inv = _mget(cur, "inventory")
    relics = _copy_mapping(_mget(inv, "relic"))
    troop = _mget(cur, "troop")
    chars = _copy_mapping(_mget(troop, "chars"))

    next_zone_idx = (cur_zone + 1) if cur_zone >= 1000 else 1000
    victory_pending = bool(game.get("_studio_victory")) or state == "WAIT_SETTLE"
    fired_triggers, trigger_log = _extract_run_trigger_state(cur)

    return {
        "ok": True,
        "player_id": player_id,
        "active": True,
        "theme": theme,
        "mode": str(game.get("mode") or "NORMAL"),
        "mode_grade": int(game.get("modeGrade") or 0),
        "seed": seed,
        "to_ending": to_ending,
        "available_endings": get_theme_endings(theme),
        "cursor": {
            "zone": cur_zone,
            "position": cur_pos,
            "node_id": cur_node_id,
        },
        "state": state,
        "next_zone_idx": next_zone_idx,
        "zones": zones_ui,
        "property": _extract_property_summary(player),
        "relic_count": len(relics),
        "char_count": len(chars),
        "victory_pending": victory_pending,
        "spliced_count": spliced_nodes_count,
        "presets": list_zone_presets(theme),
        "trigger_log": trigger_log,
        "fired_triggers": fired_triggers,
    }


def _normalize_custom_zone_data(
    zone_data: dict[str, Any],
    z_idx: int,
    theme: str,
    clear_run_on_boss: bool = False,
    ending_id: str = "",
) -> dict[str, Any]:
    if not isinstance(zone_data, dict):
        raise ValueError("zone_data must be an object")
    raw_nodes = zone_data.get("nodes")
    if isinstance(raw_nodes, dict):
        node_items = list(raw_nodes.values())
    elif isinstance(raw_nodes, list):
        node_items = list(raw_nodes)
    else:
        raise ValueError("zone_data.nodes must be a non-empty list or dict")
    if not node_items:
        raise ValueError("zone_data.nodes must contain at least one node")

    valid_coords: set[tuple[int, int]] = set()
    coord_by_id: dict[str, tuple[int, int]] = {}
    parsed: list[dict[str, Any]] = []

    for item in node_items:
        if not isinstance(item, dict):
            raise ValueError("Each node in zone_data must be an object")
        pos = item.get("pos") if isinstance(item.get("pos"), dict) else item
        if "x" in pos and pos["x"] is None:
            raise ValueError("Node x coordinate must be an integer, got None")
        if "y" in pos and pos["y"] is None:
            raise ValueError("Node y coordinate must be an integer, got None")
        x = _strict_int(pos.get("x", 0), "node.x")
        y = _strict_int(pos.get("y", 0), "node.y")
        if x < 0 or y < 0:
            raise ValueError(f"Node coordinates must be non-negative: ({x}, {y})")
        nid = make_node_id(x, y)
        if (x, y) in valid_coords:
            raise ValueError(f"Duplicate coordinate ({x}, {y}) in zone_data")
        valid_coords.add((x, y))
        coord_by_id[nid] = (x, y)
        if item.get("id"):
            coord_by_id[str(item["id"])] = (x, y)
        if item.get("index"):
            coord_by_id[str(item["index"])] = (x, y)
        parsed.append({"x": x, "y": y, "id": nid, "raw": item})

    nodes_out: dict[str, dict[str, Any]] = {}
    for p in parsed:
        raw = p["raw"]
        nid = p["id"]
        type_int = resolve_theme_node_type_int(raw.get("type", "BATTLE"), theme)
        next_coords: list[dict[str, int]] = []
        seen_next: set[tuple[int, int]] = set()
        for ref in raw.get("next") or []:
            if isinstance(ref, dict) and "x" in ref and "y" in ref:
                c = (_strict_int(ref["x"], "next.x"), _strict_int(ref["y"], "next.y"))
            elif isinstance(ref, str) and ref in coord_by_id:
                c = coord_by_id[ref]
            else:
                raise ValueError(f"Invalid next reference in zone_data: {ref!r}")
            if c not in valid_coords:
                raise ValueError(f"Next target {c} not found in zone_data")
            if c not in seen_next:
                seen_next.add(c)
                next_coords.append({"x": c[0], "y": c[1]})

        nd_out: dict[str, Any] = {
            "index": nid,
            "pos": {"x": p["x"], "y": p["y"]},
            "next": next_coords,
            "type": type_int,
        }
        stage = str(raw.get("stage") or "").strip()
        if stage:
            nd_out["stage"] = stage
        if raw.get("zone_end"):
            nd_out["zone_end"] = True

        rewards = normalize_node_custom_rewards(
            raw.get("custom_rewards") if "custom_rewards" in raw else raw.get("_studio_rewards")
        )
        if rewards:
            nd_out["_studio_rewards"] = rewards

        clear_flag = bool(
            raw.get("clear_run_on_win")
            or raw.get("_studio_clear_on_win")
            or (clear_run_on_boss and type_int == 4)
        )
        if clear_flag:
            nd_out["_studio_clear_on_win"] = True

        nd_ending = str(
            raw.get("ending_id") or raw.get("_studio_ending_id") or (ending_id if clear_flag else "")
        ).strip()
        if nd_ending:
            nd_out["_studio_ending_id"] = _validate_ending_id(theme, nd_ending)

        story_id = str(raw.get("story_pack_id") or raw.get("_studio_story_id") or "").strip()
        if story_id:
            nd_out["_studio_story_id"] = story_id

        level_id = str(raw.get("custom_level_id") or raw.get("_studio_level_id") or "").strip()
        if level_id:
            nd_out["_studio_level_id"] = level_id

        nodes_out[nid] = nd_out

    zone_num = max(0, z_idx - 1000)
    return {
        "id": str(zone_data.get("id") or f"zone_{zone_num + 1}"),
        "index": z_idx,
        "_studio_custom": True,
        "_studio_preset_id": str(zone_data.get("preset_id") or ""),
        "nodes": nodes_out,
        "variation": [],
    }


def apply_zone_to_live_run(
    player_data: Any,
    target_zone_idx: int,
    *,
    preset_id: str | None = None,
    zone_data: dict[str, Any] | None = None,
    seed: str | None = None,
    clear_run_on_boss: bool = False,
    ending_id: str = "",
) -> dict[str, Any]:
    """Surgically replace a single zone in an active run without touching other zones."""
    cur = _require_active_game(player_data)
    z_idx = _normalize_zone_idx(target_zone_idx)
    game = cur["game"]
    player = cur["player"]
    theme = _safe_theme_id(player_data)
    effective_seed = str(
        seed or _mget(game, "_studio_seed") or _mget(game, "seed") or ""
    ).strip()

    if ending_id:
        ending_id = _validate_ending_id(theme, ending_id)

    if preset_id:
        zone_obj = build_zone_from_preset(
            theme,
            z_idx,
            preset_id,
            seed=effective_seed or None,
            clear_run_on_boss=bool(clear_run_on_boss),
            ending_id=ending_id,
        )
    elif zone_data is not None:
        zone_obj = _normalize_custom_zone_data(
            zone_data,
            z_idx,
            theme,
            clear_run_on_boss=bool(clear_run_on_boss),
            ending_id=ending_id,
        )
    else:
        raise ValueError("Either preset_id or zone_data is required")

    zones = deepcopy(_copy_mapping(_mget(_mget(cur, "map"), "zones")))
    zones[str(z_idx)] = zone_obj
    replace_overlay_dict(cur, "map", {"zones": zones})

    cur_zone, cur_pos, _ = _resolve_cursor_info(cur)
    is_current_zone = (cur_zone == z_idx)
    if is_current_zone and cur_pos is not None:
        cmap = _coord_to_node_id_map(zone_obj["nodes"])
        if (cur_pos["x"], cur_pos["y"]) not in cmap:
            _, entrance_pos = _find_entrance_node_id_and_pos(zone_obj["nodes"])
            if entrance_pos is not None:
                player["cursor"]["position"] = entrance_pos

    # Only update current target ending immediately when editing the current zone;
    # future-zone ending overrides stay node-local until victory.
    if ending_id and clear_run_on_boss and is_current_zone:
        player["toEnding"] = ending_id
        player["chgEnding"] = True

    _sync_rogue6_grid_zone(cur, theme, zone_obj)

    return {
        "ok": True,
        "target_zone_idx": z_idx,
        "is_current_zone": is_current_zone,
        "needs_map_refresh": is_current_zone,
        "node_count": len(zone_obj["nodes"]),
        "zone": _serialize_zone_for_ui(z_idx, zone_obj, cur_zone),
    }


def _pick_free_coord(
    nodes: dict[str, Any],
    from_x: int,
    from_y: int,
) -> tuple[int, int]:
    occupied: set[tuple[int, int]] = set()
    existing_ids = set(str(k) for k in nodes.keys())
    for nd in nodes.values():
        nd_dict = _copy_mapping(nd)
        pos = _copy_mapping(nd_dict.get("pos"))
        if "x" in pos and "y" in pos:
            occupied.add((int(pos["x"]), int(pos["y"])))

    y_order = [from_y] + [y for y in range(5) if y != from_y]
    for dx in range(1, 14):
        cand_x = max(0, from_x + dx)
        for cand_y in y_order:
            if cand_y < 0:
                continue
            cand_id = make_node_id(cand_x, cand_y)
            if (cand_x, cand_y) not in occupied and cand_id not in existing_ids:
                return (cand_x, cand_y)
    # Guaranteed fallback
    max_x = max((c[0] for c in occupied), default=0) + 1
    return (max_x, 0)


def splice_node_into_live_run(
    player_data: Any,
    *,
    zone_idx: int | None = None,
    from_node_id: str = "",
    template: str = "boss_shortcut",
    node_spec: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Hot-splice a new connected node directly into a live run zone."""
    cur = _require_active_game(player_data)
    game = cur["game"]
    player = cur["player"]
    theme = _safe_theme_id(player_data)

    zones = deepcopy(_copy_mapping(_mget(_mget(cur, "map"), "zones")))
    if not zones:
        raise ValueError("Active run has no generated map zones yet")

    cur_zone, cur_pos, cur_node_id = _resolve_cursor_info(cur)
    if zone_idx is not None:
        z_idx = _normalize_zone_idx(zone_idx)
    elif cur_zone >= 1000 and str(cur_zone) in zones:
        z_idx = cur_zone
    else:
        numeric_keys = sorted(int(k) for k in zones.keys() if str(k).lstrip("-").isdigit())
        z_idx = numeric_keys[0] if numeric_keys else 1000

    if str(z_idx) not in zones:
        raise KeyError(f"Zone {z_idx} not found in active run")

    zone_obj = zones[str(z_idx)]
    nodes = dict(zone_obj.get("nodes") or {})

    # Resolve anchor from_node_id
    anchor_id = str(from_node_id or "").strip()
    if anchor_id:
        anchor_id = _sanitize_node_id(anchor_id)
        if anchor_id not in nodes:
            raise KeyError(f"Source node {anchor_id!r} not found in zone {z_idx}")
    else:
        if z_idx == cur_zone and cur_node_id and cur_node_id in nodes:
            anchor_id = cur_node_id
        else:
            anchor_id, _ = _find_entrance_node_id_and_pos(nodes)

    from_x, from_y = 0, 0
    if anchor_id and anchor_id in nodes:
        fpos = _copy_mapping(nodes[anchor_id].get("pos"))
        from_x = int(fpos.get("x", 0) or 0)
        from_y = int(fpos.get("y", 0) or 0)

    spec = dict(node_spec or {})
    if "x" in spec or "y" in spec:
        if spec.get("x") is None or spec.get("y") is None:
            raise ValueError("Splice coordinates x and y must both be integers when provided")
        nx = _strict_int(spec["x"], "node.x")
        ny = _strict_int(spec["y"], "node.y")
        if nx < 0 or ny < 0:
            raise ValueError(f"Splice coordinates must be non-negative: ({nx}, {ny})")
        cmap = _coord_to_node_id_map(nodes)
        if (nx, ny) in cmap:
            raise ValueError(f"Coordinate ({nx}, {ny}) is already occupied by node {cmap[(nx, ny)]}")
    else:
        nx, ny = _pick_free_coord(nodes, from_x, from_y)

    new_node_id = make_node_id(nx, ny)
    if new_node_id in nodes:
        nx, ny = _pick_free_coord(nodes, nx, ny)
        new_node_id = make_node_id(nx, ny)

    tpl = str(template or "boss_shortcut").strip().lower()
    valid_templates = {
        "boss_shortcut",
        "relic_shop",
        "recruit_supply",
        "custom_event",
        "custom_node",
    }
    if tpl not in valid_templates:
        raise ValueError(f"Unknown splice template: {template!r}. Valid: {sorted(valid_templates)}")

    endings = get_theme_endings(theme)
    valid_ending_ids = {e["id"] for e in endings}
    cur_to_ending = str(_mget(player, "toEnding") or "").strip()
    fallback_player_ending = cur_to_ending if cur_to_ending in valid_ending_ids else ""
    default_ending_id = str(
        spec.get("ending_id")
        or fallback_player_ending
        or (endings[0]["id"] if endings else "")
    ).strip()

    # Template defaults
    type_raw: Any = "BATTLE"
    stage = ""
    zone_end = False
    clear_run_on_win = False
    ending_id = ""
    default_rewards: dict[str, Any] | None = None
    story_pack_id = ""
    custom_level_id = ""

    if tpl == "boss_shortcut":
        type_raw = "BOSS"
        ending_id = default_ending_id
        em = _get_ending_meta(theme, ending_id)
        boss_pool = _get_theme_stage_pool(theme, "boss", z_idx)
        stage = str((em or {}).get("boss_stage") or (boss_pool[-1] if boss_pool else ""))
        zone_end = True
        clear_run_on_win = True
        relic_pool = _get_safe_relic_pool(theme)
        default_rewards = {
            "gold": 60,
            "hope": 6,
            "relics": [relic_pool[0]] if relic_pool else [],
        }
        if not default_rewards["relics"]:
            default_rewards.pop("relics", None)
    elif tpl == "relic_shop":
        type_raw = "SHOP"
    elif tpl == "recruit_supply":
        type_raw = "TREASURE"
        sp_ticket = _get_safe_ticket_id(theme, sp=True)
        default_rewards = {
            "gold": 30,
            "hope": 6,
            "tickets": [sp_ticket] if sp_ticket else [],
        }
        if not default_rewards["tickets"]:
            default_rewards.pop("tickets", None)
    elif tpl == "custom_event":
        type_raw = "INCIDENT"
    elif tpl == "custom_node":
        type_raw = spec.get("type") or "BATTLE"

    # Apply explicit spec overrides
    if spec.get("type") is not None:
        type_raw = spec["type"]
    type_int = resolve_theme_node_type_int(type_raw, theme)

    if spec.get("stage") is not None:
        stage = str(spec["stage"] or "").strip()
    elif not stage and type_int in (1, 2, 4):
        kind_map = {1: "normal", 2: "elite", 4: "boss"}
        pool = _get_theme_stage_pool(theme, kind_map[type_int], z_idx)
        if pool:
            stage = pool[0]

    if "zone_end" in spec and spec["zone_end"] is not None:
        zone_end = bool(spec["zone_end"])
    if "clear_run_on_win" in spec and spec["clear_run_on_win"] is not None:
        clear_run_on_win = bool(spec["clear_run_on_win"])
    if "ending_id" in spec and spec["ending_id"] is not None:
        ending_id = _validate_ending_id(theme, str(spec["ending_id"]).strip())
    elif ending_id:
        ending_id = _validate_ending_id(theme, ending_id)
    if "story_pack_id" in spec and spec["story_pack_id"] is not None:
        story_pack_id = str(spec["story_pack_id"] or "").strip()
    if "custom_level_id" in spec and spec["custom_level_id"] is not None:
        custom_level_id = str(spec["custom_level_id"] or "").strip()

    if "custom_rewards" in spec:
        raw_custom = spec.get("custom_rewards")
        if raw_custom is None:
            custom_rewards = None
        elif isinstance(raw_custom, dict) and isinstance(default_rewards, dict):
            # Merge explicit overrides onto template default_rewards so omitted tickets/relics are preserved
            merged_rewards = deepcopy(default_rewards)
            for rk, rv in raw_custom.items():
                merged_rewards[rk] = rv
            custom_rewards = normalize_node_custom_rewards(merged_rewards)
        else:
            custom_rewards = normalize_node_custom_rewards(raw_custom)
    else:
        custom_rewards = normalize_node_custom_rewards(default_rewards)

    new_node: dict[str, Any] = {
        "index": new_node_id,
        "pos": {"x": nx, "y": ny},
        "next": [],
        "type": type_int,
        "_studio_spliced": True,
    }
    if stage:
        new_node["stage"] = stage
    if zone_end:
        new_node["zone_end"] = True
    if clear_run_on_win:
        new_node["_studio_clear_on_win"] = True
    if ending_id:
        new_node["_studio_ending_id"] = ending_id
    if custom_rewards:
        new_node["_studio_rewards"] = custom_rewards
    if story_pack_id:
        new_node["_studio_story_id"] = story_pack_id
    if custom_level_id:
        new_node["_studio_level_id"] = custom_level_id

    nodes[new_node_id] = new_node

    if anchor_id and anchor_id in nodes:
        anchor_node = dict(nodes[anchor_id])
        next_lst = list(anchor_node.get("next") or [])
        if not any(
            isinstance(ref, dict) and int(ref.get("x", -1)) == nx and int(ref.get("y", -1)) == ny
            for ref in next_lst
        ):
            next_lst.append({"x": nx, "y": ny})
        anchor_node["next"] = next_lst
        nodes[anchor_id] = anchor_node

    zone_obj["nodes"] = nodes
    zones[str(z_idx)] = zone_obj
    replace_overlay_dict(cur, "map", {"zones": zones})

    _sync_rogue6_grid_zone(cur, theme, zone_obj)

    # Record splice log on game
    raw_splices = _mget(game, "_studio_splices")
    splices_list = list(raw_splices.copy() if hasattr(raw_splices, "copy") else (raw_splices or []))
    splices_list.append(
        {
            "zone_idx": z_idx,
            "from_node_id": anchor_id,
            "new_node_id": new_node_id,
            "template": tpl,
            "ts": int(time.time()),
        }
    )
    game["_studio_splices"] = splices_list

    is_current_zone = (z_idx == cur_zone)
    return {
        "ok": True,
        "zone_idx": z_idx,
        "from_node_id": anchor_id,
        "new_node_id": new_node_id,
        "new_node": _serialize_node_for_ui(new_node_id, new_node, nodes),
        "is_current_zone": is_current_zone,
        "needs_map_refresh": is_current_zone,
    }


def patch_live_node(
    player_data: Any,
    *,
    zone_idx: int,
    node_id: str,
    patch: dict[str, Any],
) -> dict[str, Any]:
    """Edit fields on a live node or delete it cleanly (cleaning incoming edges)."""
    cur = _require_active_game(player_data)
    player = cur["player"]
    theme = _safe_theme_id(player_data)
    z_idx = _normalize_zone_idx(zone_idx)
    safe_nid = _sanitize_node_id(node_id)

    zones = deepcopy(_copy_mapping(_mget(_mget(cur, "map"), "zones")))
    if str(z_idx) not in zones:
        raise KeyError(f"Zone {z_idx} not found in active run")
    zone_obj = zones[str(z_idx)]
    nodes = dict(zone_obj.get("nodes") or {})
    if safe_nid not in nodes:
        raise KeyError(f"Node {safe_nid!r} not found in zone {z_idx}")

    cur_zone, cur_pos, cur_node_id = _resolve_cursor_info(cur)
    is_current_zone = (z_idx == cur_zone)

    if patch.get("delete"):
        if len(nodes) <= 1:
            raise ValueError("Cannot delete the last remaining node in a zone")
        del_node = _copy_mapping(nodes.pop(safe_nid))
        del_pos = _copy_mapping(del_node.get("pos"))
        dx = int(del_pos.get("x", -1)) if "x" in del_pos else -1
        dy = int(del_pos.get("y", -1)) if "y" in del_pos else -1

        for other_id, other_nd in list(nodes.items()):
            o_dict = dict(other_nd)
            cleaned_next = [
                ref
                for ref in (o_dict.get("next") or [])
                if not (
                    isinstance(ref, dict)
                    and int(ref.get("x", -999)) == dx
                    and int(ref.get("y", -999)) == dy
                )
            ]
            o_dict["next"] = cleaned_next
            nodes[other_id] = o_dict

        zone_obj["nodes"] = nodes
        zones[str(z_idx)] = zone_obj
        replace_overlay_dict(cur, "map", {"zones": zones})
        _sync_rogue6_grid_zone(cur, theme, zone_obj)

        if is_current_zone and cur_node_id == safe_nid:
            _, ent_pos = _find_entrance_node_id_and_pos(nodes)
            if ent_pos is not None:
                player["cursor"]["position"] = ent_pos

        return {
            "ok": True,
            "zone_idx": z_idx,
            "node_id": safe_nid,
            "deleted": True,
            "is_current_zone": is_current_zone,
            "needs_map_refresh": is_current_zone,
        }

    node_obj = dict(nodes[safe_nid])
    if "type" in patch and patch["type"] is not None:
        node_obj["type"] = resolve_theme_node_type_int(patch["type"], theme)
        node_obj["_studio_patched"] = True

    if "stage" in patch and patch["stage"] is not None:
        st = str(patch["stage"]).strip()
        if st:
            node_obj["stage"] = st
        else:
            node_obj.pop("stage", None)

    if "next" in patch and patch["next"] is not None:
        if not isinstance(patch["next"], list):
            raise ValueError("patch.next must be a list")
        coord_by_id = {
            str(k): (int(v["pos"]["x"]), int(v["pos"]["y"]))
            for k, v in nodes.items()
            if isinstance(v, dict) and isinstance(v.get("pos"), dict)
        }
        valid_coords = set(coord_by_id.values())
        new_next: list[dict[str, int]] = []
        seen: set[tuple[int, int]] = set()
        for ref in patch["next"]:
            if isinstance(ref, dict) and "x" in ref and "y" in ref:
                c = (_strict_int(ref["x"], "next.x"), _strict_int(ref["y"], "next.y"))
            elif isinstance(ref, str) and ref in coord_by_id:
                c = coord_by_id[ref]
            else:
                raise ValueError(f"Unknown next target: {ref!r}")
            if c not in valid_coords:
                raise ValueError(f"Next target {c} does not exist in zone {z_idx}")
            if c not in seen:
                seen.add(c)
                new_next.append({"x": c[0], "y": c[1]})
        node_obj["next"] = new_next

    if "zone_end" in patch and patch["zone_end"] is not None:
        if patch["zone_end"]:
            node_obj["zone_end"] = True
        else:
            node_obj.pop("zone_end", None)

    if "clear_run_on_win" in patch and patch["clear_run_on_win"] is not None:
        if patch["clear_run_on_win"]:
            node_obj["_studio_clear_on_win"] = True
        else:
            node_obj.pop("_studio_clear_on_win", None)

    if "ending_id" in patch and patch["ending_id"] is not None:
        eid = str(patch["ending_id"]).strip()
        if eid:
            node_obj["_studio_ending_id"] = _validate_ending_id(theme, eid)
        else:
            node_obj.pop("_studio_ending_id", None)

    if "custom_rewards" in patch:
        norm_rew = normalize_node_custom_rewards(patch["custom_rewards"])
        if norm_rew:
            node_obj["_studio_rewards"] = norm_rew
            node_obj.pop("_studio_rewards_claimed", None)
        else:
            node_obj.pop("_studio_rewards", None)
            node_obj.pop("_studio_rewards_claimed", None)

    if "story_pack_id" in patch and patch["story_pack_id"] is not None:
        spid = str(patch["story_pack_id"]).strip()
        if spid:
            node_obj["_studio_story_id"] = spid
            node_obj["_studio_patched"] = True
        else:
            node_obj.pop("_studio_story_id", None)

    if "custom_level_id" in patch and patch["custom_level_id"] is not None:
        clid = str(patch["custom_level_id"]).strip()
        if clid:
            node_obj["_studio_level_id"] = clid
        else:
            node_obj.pop("_studio_level_id", None)

    nodes[safe_nid] = node_obj
    zone_obj["nodes"] = nodes
    zones[str(z_idx)] = zone_obj
    replace_overlay_dict(cur, "map", {"zones": zones})

    return {
        "ok": True,
        "zone_idx": z_idx,
        "node_id": safe_nid,
        "deleted": False,
        "node": _serialize_node_for_ui(safe_nid, node_obj, nodes),
        "is_current_zone": is_current_zone,
        "needs_map_refresh": is_current_zone,
    }


def set_live_ending(
    player_data: Any,
    *,
    ending_id: str = "",
    trigger_victory_settle: bool = False,
    player_id: str = "default",
) -> dict[str, Any]:
    """Switch target ending and optionally trigger full victory settlement + archive."""
    cur = _require_active_game(player_data)
    game = cur["game"]
    player = cur["player"]
    theme = _safe_theme_id(player_data)

    endings = get_theme_endings(theme)
    valid_ending_ids = {e["id"] for e in endings}
    if ending_id and str(ending_id).strip():
        target_ending = _validate_ending_id(theme, str(ending_id).strip())
    else:
        cur_to = str(_mget(player, "toEnding") or "").strip()
        target_ending = (
            cur_to
            if cur_to and cur_to in valid_ending_ids
            else (endings[0]["id"] if endings else "")
        )

    player["toEnding"] = target_ending
    player["chgEnding"] = True

    archive_id = ""
    brief: dict[str, Any] | None = None
    if trigger_victory_settle:
        brief = build_victory_settle_brief(
            player_data,
            ending_id=target_ending,
            success=1,
        )
        game["_studio_victory"] = {
            "ending": target_ending,
            "success": 1,
            "ts": int(time.time()),
            "end_zone_id": brief["endZoneId"],
        }
        replace_overlay_dict(cur, "record", {"brief": brief})
        player["state"] = "WAIT_SETTLE"
        player["pending"] = []

        archive = archive_run_from_player_data(
            player_data,
            player_id=player_id,
            outcome="victory",
            ending_id=target_ending,
        )
        archive_id = archive["id"]
        game["_studio_archived_id"] = archive_id
        game["_studio_archived_outcome"] = "victory"

    return {
        "ok": True,
        "ending_id": target_ending,
        "trigger_victory_settle": bool(trigger_victory_settle),
        "archive_id": archive_id,
        "brief": brief,
    }


def set_live_seed(
    player_data: Any,
    seed: str | int | None = None,
    apply_to_rules: bool = False,
    *,
    clear: bool = False,
) -> dict[str, Any]:
    """Set or clear deterministic run seed on the active run and/or global studio rules.

    Distinguishes:
      - clear=True or explicit empty string seed=="": clears fixed seed (restores random)
      - seed is None (and not clear): generates a new random fixed seed
      - seed=="0" or 0 or any non-empty string: sets that exact seed
    """
    is_clearing = bool(clear) or (
        seed is not None and not isinstance(seed, bool) and str(seed).strip() == ""
    )
    if isinstance(seed, bool):
        raise ValueError("seed must be a string or integer, not boolean")

    if is_clearing:
        seed_val = ""
    elif seed is None:
        seed_val = generate_run_seed()
    else:
        seed_val = str(seed).strip()

    applied_to_live = False

    try:
        cur = _mget(_mget(player_data, "rlv2"), "current")
        cur_plain = _copy_mapping(cur)
        if cur and is_rlv2_active(cur_plain):
            game = cur["game"]
            game["_studio_seed"] = seed_val
            game["seed"] = seed_val
            game["_studio_seed_cleared"] = is_clearing
            game["_studio_player_seed"] = bool(seed_val)
            applied_to_live = True
    except Exception:
        applied_to_live = False

    try:
        extra_save = getattr(player_data, "extra_save", None)
        if extra_save is not None and isinstance(extra_save.save_obj, dict):
            extra_save.save_obj["_rlv2_player_seed"] = seed_val
    except Exception:
        pass

    if apply_to_rules:
        update_studio_rules({"custom_seed": seed_val})

    return {
        "ok": True,
        "seed": seed_val,
        "cleared": is_clearing,
        "applied_to_live": applied_to_live,
        "applied_to_rules": bool(apply_to_rules),
    }


# ---------------------------------------------------------------------------
# Runtime Hooks Called by bp_rlv2.py
# ---------------------------------------------------------------------------


def _level_scope_key(player_data: Any = None) -> tuple[str, str]:
    if player_data is None:
        return ("_global:", "")
    pid = infer_player_id(player_data)
    run_id = ""
    try:
        cur = _mget(_mget(player_data, "rlv2"), "current")
        cur_plain = _copy_mapping(cur)
        if cur_plain:
            run_id = _compute_run_seed_pos_stage(cur_plain)[0]
    except Exception:
        run_id = ""
    return (f"{pid}:{run_id}", pid)


def prepare_node_custom_level(
    stage_id: str,
    level_id: str,
    *,
    player_data: Any = None,
) -> dict[str, Any] | None:
    """Temporarily bind a Studio S5 custom level for this player/run without mutating global bindings."""
    sid = str(stage_id or "").strip()
    lid = str(level_id or "").strip()
    if not sid or not lid:
        return None
    from . import studio_levels

    scope_key, _ = _level_scope_key(player_data)
    return studio_levels.set_transient_level_binding(scope_key, level_id=lid, stage_id=sid)


def clear_node_custom_level(player_data: Any = None) -> bool:
    """Remove any transient node-bound custom level override for this player/run."""
    from . import studio_levels

    scope_key, pid = _level_scope_key(player_data)
    if player_data is None:
        return studio_levels.clear_transient_level_binding(scope_key)
    cleared = studio_levels.clear_transient_level_binding(scope_key)
    if scope_key.endswith(":"):
        cleared = studio_levels.clear_transient_level_binding(player_id=pid) or cleared
    return cleared


def apply_node_custom_rewards_on_battle_finish(
    player_data: Any,
    theme_id: str,
    reward_options: list[dict[str, Any]],
    detail_obj: Any = None,
) -> list[dict[str, Any]]:
    """Apply direct stat bonuses and append/replace official BATTLE_REWARD option groups."""
    cur = _mget(_mget(player_data, "rlv2"), "current")
    if not cur or not is_rlv2_active(_copy_mapping(cur)):
        return reward_options

    _, node_obj = _get_cursor_node_info(cur)
    if not node_obj:
        return reward_options
    raw_rewards = node_obj.get("_studio_rewards")
    if not isinstance(raw_rewards, dict) or not raw_rewards:
        return reward_options

    player = cur["player"]
    prop = player["property"]

    hope_bonus = int(raw_rewards.get("hope") or 0)
    if hope_bonus != 0:
        pop = prop["population"]
        pop["max"] = max(0, int(_mget(pop, "max", 0) or 0) + hope_bonus)

    hp_bonus = int(raw_rewards.get("hp") or 0)
    if hp_bonus != 0:
        hp = prop["hp"]
        new_cur = max(1, int(_mget(hp, "current", 0) or 0) + hp_bonus)
        cur_max = int(_mget(hp, "max", 0) or 0)
        hp["max"] = max(cur_max, new_cur) if hp_bonus > 0 else cur_max
        hp["current"] = new_cur

    shield_bonus = int(raw_rewards.get("shield") or 0)
    if shield_bonus != 0:
        prop["shield"] = max(0, int(_mget(prop, "shield", 0) or 0) + shield_bonus)

    replace_defaults = bool(raw_rewards.get("replace_default_rewards", False))
    new_options: list[dict[str, Any]] = [] if replace_defaults else [deepcopy(g) for g in reward_options]
    next_idx = max((int(g.get("index", 0)) for g in new_options), default=-1) + 1

    gold_id = _get_safe_gold_id(theme_id, detail_obj)
    gold_bonus = int(raw_rewards.get("gold") or 0)
    if gold_bonus > 0:
        new_options.append(
            {
                "index": next_idx,
                "items": [{"sub": 0, "id": gold_id, "count": gold_bonus}],
                "done": 0,
            }
        )
        next_idx += 1

    for rid in raw_rewards.get("relics") or []:
        rid_str = str(rid).strip()
        if rid_str:
            new_options.append(
                {
                    "index": next_idx,
                    "items": [{"sub": 0, "id": rid_str, "count": 1}],
                    "done": 0,
                }
            )
            next_idx += 1

    for tid in raw_rewards.get("tickets") or []:
        tid_str = str(tid).strip()
        if tid_str:
            new_options.append(
                {
                    "index": next_idx,
                    "items": [{"sub": 0, "id": tid_str, "count": 1}],
                    "done": 0,
                }
            )
            next_idx += 1

    for sid in raw_rewards.get("scrap") or []:
        sid_str = str(sid).strip()
        if sid_str:
            new_options.append(
                {
                    "index": next_idx,
                    "items": [{"sub": 0, "id": sid_str, "count": 1}],
                    "done": 0,
                }
            )
            next_idx += 1

    if not new_options:
        return [deepcopy(g) for g in reward_options]
    return new_options


def apply_node_custom_rewards_on_move_to(player_data: Any, theme_id: str) -> bool:
    """Grant custom rewards directly when stepping onto a non-battle supply/event node."""
    cur = _mget(_mget(player_data, "rlv2"), "current")
    if not cur or not is_rlv2_active(_copy_mapping(cur)):
        return False

    zone_idx, node_obj = _get_cursor_node_info(cur)
    if not node_obj:
        return False
    node_type = int(node_obj.get("type") or 0)
    if node_type in (1, 2, 4):
        return False
    raw_rewards = node_obj.get("_studio_rewards")
    if not isinstance(raw_rewards, dict) or not raw_rewards:
        return False
    if node_obj.get("_studio_rewards_claimed"):
        return False

    prop = cur["player"]["property"]
    gold_bonus = int(raw_rewards.get("gold") or 0)
    if gold_bonus > 0:
        prop["gold"] = max(0, int(_mget(prop, "gold", 0) or 0) + gold_bonus)

    hope_bonus = int(raw_rewards.get("hope") or 0)
    if hope_bonus != 0:
        pop = prop["population"]
        pop["max"] = max(0, int(_mget(pop, "max", 0) or 0) + hope_bonus)

    hp_bonus = int(raw_rewards.get("hp") or 0)
    if hp_bonus != 0:
        hp = prop["hp"]
        new_cur = max(1, int(_mget(hp, "current", 0) or 0) + hp_bonus)
        cur_max = int(_mget(hp, "max", 0) or 0)
        hp["max"] = max(cur_max, new_cur) if hp_bonus > 0 else cur_max
        hp["current"] = new_cur

    shield_bonus = int(raw_rewards.get("shield") or 0)
    if shield_bonus != 0:
        prop["shield"] = max(0, int(_mget(prop, "shield", 0) or 0) + shield_bonus)

    relics = [str(r).strip() for r in (raw_rewards.get("relics") or []) if str(r).strip()]
    if relics:
        _grant_relics_to_player_data(player_data, relics)

    tickets = [str(t).strip() for t in (raw_rewards.get("tickets") or []) if str(t).strip()]
    if tickets:
        inv = cur["inventory"]
        recruit_inv = deepcopy(_copy_mapping(_mget(inv, "recruit")))
        idx = 1
        now_ts = int(time.time())
        for ticket_item_id in tickets:
            while f"t_{idx}" in recruit_inv:
                idx += 1
            tid = f"t_{idx}"
            idx += 1
            recruit_inv[tid] = {
                "index": tid,
                "id": ticket_item_id,
                "state": 0,
                "list": [],
                "result": null,
                "ts": now_ts,
                "from": "studio_director",
                "mustExtra": 0,
                "needAssist": false,
            }
        replace_overlay_dict(inv, "recruit", recruit_inv)

    # Mark claimed on node so revisiting does not duplicate rewards
    zones = deepcopy(_copy_mapping(_mget(_mget(cur, "map"), "zones")))
    z_key = str(zone_idx)
    if z_key in zones:
        nodes = zones[z_key].get("nodes") or {}
        nid = str(node_obj.get("index") or "")
        if nid in nodes and isinstance(nodes[nid], dict):
            nodes[nid]["_studio_rewards_claimed"] = True
            replace_overlay_dict(cur, "map", {"zones": zones})
    return True


def build_victory_settle_brief(
    player_data: Any,
    *,
    ending_id: str = "",
    success: int | None = None,
    end_zone_idx: int | None = None,
) -> dict[str, Any]:
    """Build an official-format settlement brief reflecting real victory/ending/zone/troop."""
    cur = _mget(_mget(player_data, "rlv2"), "current")
    game = _copy_mapping(_mget(cur, "game")) if cur else {}
    player = _mget(cur, "player") if cur else None
    prop = _copy_mapping(_mget(player, "property")) if player else {}
    hp = _copy_mapping(prop.get("hp"))
    pop = _copy_mapping(prop.get("population"))

    victory_meta = _copy_mapping(game.get("_studio_victory"))
    record = _copy_mapping(_mget(cur, "record")) if cur else {}
    existing_brief = _copy_mapping(record.get("brief"))

    if success is not None:
        final_success = int(success)
    elif victory_meta.get("success") == 1 or existing_brief.get("success") == 1:
        final_success = 1
    else:
        final_success = 0

    final_ending = str(
        ending_id
        or victory_meta.get("ending")
        or existing_brief.get("ending")
        or (_mget(player, "toEnding", "") if final_success == 1 else "")
        or ""
    ).strip()

    # Determine endZoneId from end_zone_idx or cursor
    z_idx = end_zone_idx
    if z_idx is None:
        cur_z, _, _ = _resolve_cursor_info(cur) if cur else (1000, None, "")
        z_idx = cur_z if cur_z >= 1000 else 1000

    zones = _copy_mapping(_mget(_mget(cur, "map"), "zones")) if cur else {}
    z_obj = _copy_mapping(zones.get(str(z_idx)))
    end_zone_id = str(
        victory_meta.get("end_zone_id")
        or z_obj.get("id")
        or f"zone_{max(1, int(z_idx) - 999)}"
    )

    # Extract band relic
    band_id: Any = null
    inv = _mget(cur, "inventory") if cur else None
    relics_dict = _copy_mapping(_mget(inv, "relic")) if inv else {}
    for r_obj in relics_dict.values():
        r_plain = _copy_mapping(r_obj)
        rid = str(r_plain.get("id") or "")
        if "_band_" in rid:
            band_id = rid
            break

    # Extract troop snapshot
    troop_list: list[dict[str, Any]] = []
    troop_obj = _mget(cur, "troop") if cur else None
    chars_dict = _copy_mapping(_mget(troop_obj, "chars")) if troop_obj else {}
    for inst_id, ch in chars_dict.items():
        ch_plain = _copy_mapping(ch)
        cid = str(ch_plain.get("charId") or "")
        if not cid:
            continue
        troop_list.append(
            {
                "instId": str(ch_plain.get("instId") or inst_id),
                "charId": cid,
                "evolvePhase": int(ch_plain.get("evolvePhase") or 0),
                "level": int(ch_plain.get("level") or 1),
                "skin": str(ch_plain.get("skin") or ""),
            }
        )

    ts_now = int(time.time())
    start_ts = int(
        game.get("_studio_start_ts")
        or game.get("start")
        or (ts_now - 600)
    )

    return {
        "level": max(1, int(game.get("modeGrade", 0) or 0) + 1),
        "over": true,
        "success": final_success,
        "ending": final_ending,
        "theme": game.get("theme"),
        "mode": game.get("mode"),
        "predefined": null,
        "band": band_id,
        "startTs": start_ts,
        "endTs": ts_now,
        "endZoneId": end_zone_id,
        "endProperty": {
            "hp": int(hp.get("current") or 0),
            "gold": int(prop.get("gold") or 0),
            "populationCost": int(pop.get("cost") or 0),
            "populationMax": int(pop.get("max") or 0),
        },
        "innerMission": false,
        "innerMissionProcess": null,
        "innerMissionProcessAddition": null,
        "modeGrade": int(game.get("modeGrade", 0) or 0),
        "outerMission": false,
        "troop": troop_list,
    }


def handle_clear_run_on_win(
    player_data: Any,
    zone_idx: int,
    node_obj: Any,
) -> bool:
    """Trigger real victory settlement & auto-archive when clearing a `_studio_clear_on_win` node."""
    node_plain = _copy_mapping(node_obj)
    if not node_plain.get("_studio_clear_on_win"):
        return False

    cur = _mget(_mget(player_data, "rlv2"), "current")
    if not cur or not is_rlv2_active(_copy_mapping(cur)):
        return False

    game = cur["game"]
    node_type = int(node_plain.get("type") or 0)
    is_battle_node = node_type in (1, 2, 4) or bool(str(node_plain.get("stage") or "").strip())
    if is_battle_node:
        battle_res = _copy_mapping(_mget(game, "_studio_last_battle_result"))
        expected_nid = str(node_plain.get("index") or "").strip()
        res_nid = str(battle_res.get("node_id") or "").strip()
        res_zone = battle_res.get("zone")
        if (
            battle_res.get("win") is not True
            or battle_res.get("consumed") is True
            or res_zone is None
            or int(res_zone) != int(zone_idx)
            or (expected_nid and res_nid and expected_nid != res_nid)
        ):
            return False
        # Consume the confirmed win result once so it cannot be replayed
        battle_res["consumed"] = True
        game["_studio_last_battle_result"] = battle_res
        game["_studio_last_battle_win"] = False
    elif _mget(game, "_studio_last_battle_win") is False:
        return False

    player = cur["player"]
    theme = _safe_theme_id(player_data)
    endings = get_theme_endings(theme)
    valid_ending_ids = {e["id"] for e in endings}
    candidate_ending = str(
        node_plain.get("_studio_ending_id")
        or _mget(player, "toEnding")
        or ""
    ).strip()
    if candidate_ending in valid_ending_ids:
        ending_id = candidate_ending
    else:
        ending_id = endings[0]["id"] if endings else ""

    player["toEnding"] = ending_id
    player["chgEnding"] = True

    brief = build_victory_settle_brief(
        player_data,
        ending_id=ending_id,
        success=1,
        end_zone_idx=int(zone_idx),
    )
    game["_studio_victory"] = {
        "ending": ending_id,
        "success": 1,
        "ts": int(time.time()),
        "end_zone_id": brief["endZoneId"],
    }
    replace_overlay_dict(cur, "record", {"brief": brief})
    player["state"] = "WAIT_SETTLE"
    player["pending"] = []

    try:
        pid = infer_player_id(player_data)
        archive = archive_run_from_player_data(
            player_data,
            player_id=pid,
            outcome="victory",
            ending_id=ending_id,
        )
        game["_studio_archived_id"] = archive["id"]
        game["_studio_archived_outcome"] = "victory"
    except Exception:
        pass

    return True


def auto_archive_if_active(
    player_data: Any,
    *,
    outcome: str = "give_up",
    player_id: str = "",
) -> dict[str, Any] | None:
    """Safely archive an active run before giveUp/gameSettle without duplicate archiving."""
    try:
        cur = _mget(_mget(player_data, "rlv2"), "current")
        if not cur or not is_rlv2_active(_copy_mapping(cur)):
            return None
        game = _mget(cur, "game")
        game_dict = _copy_mapping(game)

        prev_id = str(game_dict.get("_studio_archived_id") or "").strip()
        prev_outcome = str(game_dict.get("_studio_archived_outcome") or "").strip()
        if prev_id and (prev_outcome == outcome or prev_outcome == "victory"):
            return None

        pid = str(player_id or "").strip() or infer_player_id(player_data)
        ending_id = str(
            _copy_mapping(game_dict.get("_studio_victory")).get("ending")
            or _mget(_mget(cur, "player"), "toEnding", "")
            or ""
        ).strip()
        archive = archive_run_from_player_data(
            player_data,
            player_id=pid,
            outcome=outcome,
            ending_id=ending_id,
        )
        game["_studio_archived_id"] = archive["id"]
        game["_studio_archived_outcome"] = outcome
        return archive
    except Exception:
        return None


# ---------------------------------------------------------------------------
# Run Map Archive Library & Battle Report Cards
# ---------------------------------------------------------------------------


def _archive_index_path() -> Path:
    return RUN_ARCHIVES_DIR / _ARCHIVE_INDEX_FILENAME


def _archive_file_path(archive_id: str) -> Path:
    safe_id = _sanitize_archive_id(archive_id)
    return RUN_ARCHIVES_DIR / f"{safe_id}.json"


def _read_archive_index() -> list[dict[str, Any]]:
    path = _archive_index_path()
    if not path.is_file():
        return []
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        entries = data.get("archives")
        if isinstance(entries, list):
            return [e for e in entries if isinstance(e, dict) and e.get("id")]
    except Exception:
        pass
    return []


def _write_archive_index(entries: list[dict[str, Any]]) -> None:
    _atomic_write_json(_archive_index_path(), {"archives": entries})


def _collect_archive_stage_ids(zones: dict[str, Any]) -> list[str]:
    out: list[str] = []
    for z_obj in zones.values():
        if not isinstance(z_obj, dict):
            continue
        for nd in (z_obj.get("nodes") or {}).values():
            if isinstance(nd, dict) and nd.get("stage"):
                sid = str(nd["stage"]).strip()
                if sid and sid not in out:
                    out.append(sid)
    return out


def _build_report_card_payload(
    archive: dict[str, Any],
    *,
    refresh_dps: bool = False,
) -> dict[str, Any]:
    theme = str(archive.get("theme") or "rogue_5")
    ending_id = str(archive.get("ending_id") or "")
    em = _get_ending_meta(theme, ending_id) if ending_id else None
    ending_name = str(archive.get("ending_name") or (em["name"] if em else ending_id))

    zones = archive.get("zones") or {}
    sorted_keys = sorted(
        zones.keys(),
        key=lambda k: int(k) if str(k).lstrip("-").isdigit() else 0,
    )
    route_zones = [
        _serialize_zone_for_ui(
            int(zk) if str(zk).lstrip("-").isdigit() else 1000,
            zones[zk],
            -1,
        )
        for zk in sorted_keys
    ]

    stored_dps = (archive.get("report_card") or {}).get("dps_summary")
    dps_summary = stored_dps if isinstance(stored_dps, dict) else None
    if refresh_dps or dps_summary is None:
        fought = archive.get("fought_stages")
        stage_ids = (
            [str(s).strip() for s in fought if str(s).strip()]
            if isinstance(fought, list) and fought
            else _collect_archive_stage_ids(zones)
        )
        start_ts = int(archive.get("start_ts") or 0)
        end_ts = int(archive.get("end_ts") or 0)
        arch_pid = str(archive.get("player_id") or "").strip()
        arch_run_id = str(archive.get("run_id") or "").strip()
        live_dps = aggregate_reports_for_run(
            start_ts=max(0, start_ts - 5) if start_ts > 0 else 0,
            end_ts=(end_ts + 30) if end_ts > 0 else 0,
            stage_ids=stage_ids or None,
            player_id=arch_pid,
            run_id=arch_run_id,
        )
        if dps_summary is None or live_dps.get("battles_count", 0) >= dps_summary.get("battles_count", 0):
            dps_summary = live_dps

    start_ts_val = int(archive.get("start_ts") or 0)
    end_ts_val = int(archive.get("end_ts") or start_ts_val)

    return {
        "ok": True,
        "archive_id": archive["id"],
        "title": archive.get("title") or archive["id"],
        "note": archive.get("note") or "",
        "theme": theme,
        "mode": archive.get("mode") or "NORMAL",
        "mode_grade": int(archive.get("mode_grade") or 0),
        "seed": archive.get("seed") or "",
        "outcome": archive.get("outcome") or "in_progress",
        "ending_id": ending_id,
        "ending_name": ending_name,
        "created_at": int(archive.get("created_at") or 0),
        "duration_sec": max(0, end_ts_val - start_ts_val),
        "zones_count": len(route_zones),
        "nodes_count": int(archive.get("nodes_count") or sum(len(z["nodes"]) for z in route_zones)),
        "spliced_count": int(archive.get("spliced_count") or 0),
        "property": archive.get("property") or {},
        "relics": list(archive.get("relics") or []),
        "troop": list(archive.get("troop") or []),
        "route_zones": route_zones,
        "dps_summary": dps_summary,
    }


def _summarize_archive_entry(archive: dict[str, Any]) -> dict[str, Any]:
    dps = (archive.get("report_card") or {}).get("dps_summary") or {}
    return {
        "id": archive["id"],
        "player_id": archive.get("player_id") or "default",
        "title": archive.get("title") or archive["id"],
        "note": archive.get("note") or "",
        "theme": archive.get("theme") or "rogue_5",
        "mode": archive.get("mode") or "NORMAL",
        "mode_grade": int(archive.get("mode_grade") or 0),
        "seed": archive.get("seed") or "",
        "outcome": archive.get("outcome") or "in_progress",
        "ending_id": archive.get("ending_id") or "",
        "ending_name": archive.get("ending_name") or "",
        "created_at": int(archive.get("created_at") or 0),
        "zones_count": int(archive.get("zones_count") or 0),
        "nodes_count": int(archive.get("nodes_count") or 0),
        "spliced_count": int(archive.get("spliced_count") or 0),
        "relic_count": len(archive.get("relics") or []),
        "troop_count": len(archive.get("troop") or []),
        "battles_count": int(dps.get("battles_count") or 0),
        "total_damage": float(dps.get("total_damage") or 0.0),
    }


def archive_run_from_player_data(
    player_data: Any,
    *,
    player_id: str = "default",
    title: str = "",
    note: str = "",
    outcome: str = "in_progress",
    ending_id: str = "",
) -> dict[str, Any]:
    """Snapshot full live run topology, seed, relics, troop, splices, and DPS report card."""
    cur = _require_active_game(player_data)
    cur_plain = _copy_mapping(cur)
    game = _copy_mapping(_mget(cur, "game"))
    player = _mget(cur, "player")
    theme = _safe_theme_id(player_data, game.get("theme"))

    seed = _extract_run_seed(game)
    run_id = str(game.get("_studio_run_id") or "").strip() or _compute_run_seed_pos_stage(cur_plain)[0]
    raw_fought = game.get("_studio_fought_stages")
    fought_stages = [str(s).strip() for s in raw_fought if str(s).strip()] if isinstance(raw_fought, list) else []

    resolved_outcome = str(outcome or "in_progress").strip().lower() or "in_progress"
    if resolved_outcome not in ("victory", "give_up", "defeat", "in_progress"):
        resolved_outcome = "in_progress"

    resolved_ending = str(
        ending_id
        or _copy_mapping(game.get("_studio_victory")).get("ending")
        or _mget(player, "toEnding", "")
        or ""
    ).strip()
    em = _get_ending_meta(theme, resolved_ending) if resolved_ending else None
    ending_name = str(em["name"] if em else resolved_ending)

    zones = deepcopy(_copy_mapping(_mget(_mget(cur, "map"), "zones")))
    nodes_count = 0
    spliced_count = 0
    for z_obj in zones.values():
        if isinstance(z_obj, dict):
            z_nodes = z_obj.get("nodes") or {}
            nodes_count += len(z_nodes)
            spliced_count += sum(
                1 for nd in z_nodes.values() if isinstance(nd, dict) and nd.get("_studio_spliced")
            )

    cur_zone, cur_pos, cur_node_id = _resolve_cursor_info(cur)
    prop_summary = _extract_property_summary(player)

    inv = _mget(cur, "inventory")
    relics_dict = _copy_mapping(_mget(inv, "relic"))
    relic_ids = [
        str(_copy_mapping(r).get("id") or "")
        for r in relics_dict.values()
        if str(_copy_mapping(r).get("id") or "")
    ]

    troop_obj = _mget(cur, "troop")
    chars_dict = _copy_mapping(_mget(troop_obj, "chars"))
    troop_list = [
        {
            "charId": str(_copy_mapping(ch).get("charId") or ""),
            "evolvePhase": int(_copy_mapping(ch).get("evolvePhase") or 0),
            "level": int(_copy_mapping(ch).get("level") or 1),
            "skin": str(_copy_mapping(ch).get("skin") or ""),
        }
        for ch in chars_dict.values()
        if str(_copy_mapping(ch).get("charId") or "")
    ]

    raw_splices = game.get("_studio_splices")
    splices = deepcopy(raw_splices) if isinstance(raw_splices, list) else []

    now_ms = int(time.time() * 1000)
    created_at = int(now_ms // 1000)
    start_ts = int(game.get("_studio_start_ts") or game.get("start") or created_at)
    archive_id = _sanitize_archive_id(f"run_{now_ms}_{uuid4().hex[:6]}")

    resolved_title = str(title or "").strip() or (
        f"{theme} · {ending_name or resolved_outcome}"
        + (f" · {seed}" if seed else "")
    )

    archive: dict[str, Any] = {
        "id": archive_id,
        "player_id": str(player_id or "default"),
        "run_id": run_id,
        "fought_stages": fought_stages,
        "title": resolved_title,
        "note": str(note or "").strip(),
        "outcome": resolved_outcome,
        "theme": theme,
        "mode": str(game.get("mode") or "NORMAL"),
        "mode_grade": int(game.get("modeGrade") or 0),
        "seed": seed,
        "ending_id": resolved_ending,
        "ending_name": ending_name,
        "created_at": created_at,
        "start_ts": start_ts,
        "end_ts": created_at,
        "cursor": {
            "zone": cur_zone,
            "position": cur_pos,
            "node_id": cur_node_id,
        },
        "property": prop_summary,
        "relics": relic_ids,
        "troop": troop_list,
        "splices": splices,
        "zones": zones,
        "zones_count": len(zones),
        "nodes_count": nodes_count,
        "spliced_count": spliced_count,
    }
    archive["report_card"] = _build_report_card_payload(archive, refresh_dps=True)

    with player_save_lock("studio_run_archives"):
        _atomic_write_json(_archive_file_path(archive_id), archive)

        entries = [_summarize_archive_entry(archive)] + [
            e for e in _read_archive_index() if e.get("id") != archive_id
        ]
        pruned = entries[MAX_RUN_ARCHIVES:]
        kept = entries[:MAX_RUN_ARCHIVES]
        # Commit updated index before deleting unreferenced archive files
        _write_archive_index(kept)
        kept_ids = {str(e.get("id") or "") for e in kept}
        for old in pruned:
            old_id = str(old.get("id") or "")
            if old_id and old_id not in kept_ids:
                try:
                    _archive_file_path(old_id).unlink(missing_ok=True)
                except Exception:
                    pass
    return archive


def list_run_archives() -> dict[str, Any]:
    entries = _read_archive_index()
    return {
        "ok": True,
        "total": len(entries),
        "archives": entries,
    }


def get_run_archive(archive_id: str) -> dict[str, Any]:
    path = _archive_file_path(archive_id)
    if not path.is_file():
        raise KeyError(f"Run archive not found: {archive_id}")
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (json.JSONDecodeError, OSError) as exc:
        raise ValueError(f"Corrupt archive JSON for {archive_id}: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError(f"Corrupt archive payload for {archive_id}")
    return data


def delete_run_archive(archive_id: str) -> dict[str, Any]:
    safe_id = _sanitize_archive_id(archive_id)
    path = _archive_file_path(safe_id)
    with player_save_lock("studio_run_archives"):
        entries = _read_archive_index()
        new_entries = [e for e in entries if e.get("id") != safe_id]
        existed = path.is_file() or (len(new_entries) != len(entries))
        if not existed:
            raise KeyError(f"Run archive not found: {safe_id}")
        # Commit index before unlinking archive file
        _write_archive_index(new_entries)
        path.unlink(missing_ok=True)
    return {"ok": True, "deleted": safe_id}


def get_archive_report_card(archive_id: str) -> dict[str, Any]:
    archive = get_run_archive(archive_id)
    return _build_report_card_payload(archive, refresh_dps=True)


def _safe_pack_node_type(raw_type: Any, has_stage: bool) -> int | str:
    try:
        val = int(raw_type)
        if val in NODE_TYPE_INT_TO_NAME:
            return val
    except (TypeError, ValueError):
        pass
    return "BATTLE" if has_stage else "ENCOUNTER"


def convert_archive_to_pack(
    archive_id: str,
    *,
    pack_id: str | None = None,
    name: str | None = None,
    description: str | None = None,
    overwrite: bool = False,
) -> dict[str, Any]:
    """Convert every zone and node in an archived run into an editable .akrogue.json pack."""
    archive = get_run_archive(archive_id)
    zones_raw = archive.get("zones") or {}
    if not isinstance(zones_raw, dict) or not zones_raw:
        raise ValueError(f"Archive {archive_id} contains no map zones to convert")

    sorted_keys = sorted(
        zones_raw.keys(),
        key=lambda k: int(k) if str(k).lstrip("-").isdigit() else 0,
    )
    pack_zones: list[dict[str, Any]] = []
    used_zone_indices: set[int] = set()

    for seq_idx, zk in enumerate(sorted_keys, start=1):
        z_obj = zones_raw[zk]
        if not isinstance(z_obj, dict):
            continue
        nodes_dict = z_obj.get("nodes") or {}
        if not isinstance(nodes_dict, dict) or not nodes_dict:
            continue

        z_num = int(zk) if str(zk).lstrip("-").isdigit() else (1000 + seq_idx - 1)
        zi = max(1, z_num - 999) if z_num >= 1000 else seq_idx
        while zi in used_zone_indices:
            zi += 1
        used_zone_indices.add(zi)

        valid_coords: set[tuple[int, int]] = set()
        node_entries: list[tuple[int, int, str, dict[str, Any]]] = []
        for nid, nd in nodes_dict.items():
            if not isinstance(nd, dict):
                continue
            pos = nd.get("pos") or {}
            if "x" not in pos or "y" not in pos:
                continue
            x, y = int(pos["x"]), int(pos["y"])
            if x < 0 or y < 0 or (x, y) in valid_coords:
                continue
            valid_coords.add((x, y))
            node_entries.append((x, y, str(nid), nd))

        if not node_entries:
            continue

        node_entries.sort(key=lambda item: (item[0], item[1], item[2]))
        converted_nodes: list[dict[str, Any]] = []
        for x, y, _nid, nd in node_entries:
            stage = str(nd.get("stage") or "").strip()
            clean_next: list[dict[str, int]] = []
            seen_next: set[tuple[int, int]] = set()
            for ref in nd.get("next") or []:
                if isinstance(ref, dict) and "x" in ref and "y" in ref:
                    c = (int(ref["x"]), int(ref["y"]))
                    if c in valid_coords and c not in seen_next:
                        seen_next.add(c)
                        clean_next.append({"x": c[0], "y": c[1]})

            c_node: dict[str, Any] = {
                "x": x,
                "y": y,
                "type": _safe_pack_node_type(nd.get("type", 1), bool(stage)),
                "stage": stage,
                "next": clean_next,
                "zone_end": bool(nd.get("zone_end", False)),
            }
            if isinstance(nd.get("_studio_rewards"), dict) and nd["_studio_rewards"]:
                c_node["custom_rewards"] = deepcopy(nd["_studio_rewards"])
            if nd.get("_studio_clear_on_win"):
                c_node["clear_run_on_win"] = True
            if nd.get("_studio_ending_id"):
                c_node["ending_id"] = str(nd["_studio_ending_id"])
            if nd.get("_studio_story_id"):
                c_node["story_pack_id"] = str(nd["_studio_story_id"])
            if nd.get("_studio_level_id"):
                c_node["custom_level_id"] = str(nd["_studio_level_id"])
            converted_nodes.append(c_node)

        pack_zones.append(
            {
                "zone_index": zi,
                "name": str(z_obj.get("id") or f"第 {zi} 层"),
                "nodes": converted_nodes,
            }
        )

    if not pack_zones:
        raise ValueError(f"Archive {archive_id} had no convertible nodes")

    explicit_pack_id = str(pack_id or "").strip()
    if explicit_pack_id:
        safe_explicit = _sanitize_pack_id(explicit_pack_id)
        if _pack_exists(safe_explicit) and not overwrite:
            raise FileExistsError(
                f"Map pack '{safe_explicit}' already exists; pass overwrite=true or choose another pack_id"
            )
        target_pack_id = safe_explicit
    else:
        base_id = f"arch_{archive['id']}"[:64]
        target_pack_id = base_id
        if _pack_exists(target_pack_id):
            suffix = 2
            while _pack_exists(f"{base_id}_{suffix}"[:72]):
                suffix += 1
            target_pack_id = f"{base_id}_{suffix}"[:72]
    target_name = str(name or "").strip() or f"归档地图 · {archive.get('title') or archive['id']}"
    target_desc = (
        str(description).strip()
        if description is not None and str(description).strip()
        else f"由对局归档 {archive['id']} 转换（Seed: {archive.get('seed') or 'N/A'}）"
    )

    pack_payload: dict[str, Any] = {
        "id": target_pack_id,
        "name": target_name,
        "description": target_desc,
        "theme": str(archive.get("theme") or "rogue_5"),
        "seed": str(archive.get("seed") or ""),
        "source_archive_id": archive["id"],
        "start_bonus": {"gold": 0, "hope": 0, "hp": 0, "shield": 0, "relics": []},
        "zones": pack_zones,
    }
    saved = save_pack(pack_payload)
    return {
        "ok": True,
        "archive_id": archive["id"],
        "pack_id": saved["id"],
        "pack": saved,
    }


def replay_archive(
    archive_id: str,
    player_data: Any = None,
    *,
    mode: str = "apply_map",
    allow_fallback_pack: bool = False,
) -> dict[str, Any]:
    """Replay an archived run either by setting next-run seed or re-applying its full map."""
    archive = get_run_archive(archive_id)
    replay_mode = str(mode or "apply_map").strip().lower()
    if replay_mode not in ("apply_map", "set_seed_only"):
        raise ValueError(f"Unsupported replay mode: {mode!r}")

    seed = str(archive.get("seed") or "").strip()

    has_active_run = False
    cur = None
    if player_data is not None:
        try:
            cur = _mget(_mget(player_data, "rlv2"), "current")
            has_active_run = bool(cur and is_rlv2_active(_copy_mapping(cur)))
        except Exception:
            has_active_run = False

    if replay_mode == "set_seed_only":
        if not seed:
            raise ValueError(f"Archive '{archive['id']}' has no seed to apply")
        # Strictly only configure the next-run seed in global Studio rules;
        # never mutate the currently active run's seed.
        update_studio_rules({"custom_seed": seed})
        return {
            "ok": True,
            "mode": "set_seed_only",
            "archive_id": archive["id"],
            "seed": seed,
            "applied_to_live": False,
            "applied_to_rules": True,
        }

    # mode == "apply_map"
    if has_active_run and cur is not None:
        live_theme = str(_mget(cur["game"], "theme") or "").strip()
        archive_theme = str(archive.get("theme") or "").strip()
        if live_theme and archive_theme and live_theme != archive_theme:
            raise ValueError(
                f"Archive '{archive['id']}' theme ({archive_theme}) does not match active run theme ({live_theme})"
            )

        replay_zones = deepcopy(archive.get("zones") or {})
        if not replay_zones:
            raise ValueError(f"Archive {archive_id} has no map zones to replay")
        for z_obj in replay_zones.values():
            if isinstance(z_obj, dict):
                z_obj["_studio_custom"] = True
                for nd in (z_obj.get("nodes") or {}).values():
                    if isinstance(nd, dict):
                        nd.pop("_studio_rewards_claimed", None)

        replace_overlay_dict(cur, "map", {"zones": replay_zones})

        numeric_keys = sorted(
            int(k) for k in replay_zones.keys() if str(k).lstrip("-").isdigit()
        )
        first_zone_idx = numeric_keys[0] if numeric_keys else 1000
        player = cur["player"]
        player["cursor"] = {"zone": first_zone_idx, "position": None}
        player["state"] = "WAIT_MOVE"
        player["pending"] = []

        game = cur["game"]
        if seed:
            game["_studio_seed"] = seed
            game["seed"] = seed
            game["_studio_seed_cleared"] = False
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
            clear_node_custom_level(player_data)
            from . import studio_stories

            studio_stories.clear_transient_story_overrides(player_data)
        except Exception:
            pass

        theme = _safe_theme_id(player_data, archive_theme or None)
        _rebuild_theme_modules_for_zones(cur, theme, replay_zones)

        node_count = sum(
            len(z.get("nodes") or {}) for z in replay_zones.values() if isinstance(z, dict)
        )
        return {
            "ok": True,
            "mode": "apply_map",
            "archive_id": archive["id"],
            "seed": seed,
            "applied_to_live": True,
            "zone_count": len(replay_zones),
            "node_count": node_count,
            "needs_map_refresh": True,
        }

    # No active run: do NOT silently create & activate a persistent fallback pack unless opted in
    if not allow_fallback_pack:
        raise ValueError(
            "No active roguelike run to apply archive map to; pass allow_fallback_pack=true to convert and activate a persistent replay pack"
        )

    base_replay_id = f"replay_{archive['id']}"[:64]
    replay_pack_id = base_replay_id
    if _pack_exists(replay_pack_id):
        suffix = 2
        while _pack_exists(f"{base_replay_id}_{suffix}"[:72]):
            suffix += 1
        replay_pack_id = f"{base_replay_id}_{suffix}"[:72]

    conv = convert_archive_to_pack(
        archive["id"],
        pack_id=replay_pack_id,
    )
    pack = conv["pack"]
    patch_rules: dict[str, Any] = {"active_pack_id": pack["id"]}
    if seed:
        patch_rules["custom_seed"] = seed
    update_studio_rules(patch_rules)

    return {
        "ok": True,
        "mode": "apply_map",
        "archive_id": archive["id"],
        "seed": seed,
        "applied_to_live": False,
        "fallback_pack_activated": True,
        "pack_id": pack["id"],
        "pack": pack,
        "zone_count": len(pack.get("zones") or []),
        "node_count": sum(len(z.get("nodes") or []) for z in (pack.get("zones") or [])),
    }


# ---------------------------------------------------------------------------
# 2C-1: Roguelike Director Conditional Trigger Rules Engine
# ---------------------------------------------------------------------------

VALID_TRIGGER_EVENTS: tuple[str, ...] = (
    "run_start",
    "enter_zone",
    "battle_win",
    "node_complete",
)
VALID_TRIGGER_THEMES: tuple[str, ...] = (
    "",
    "rogue_1",
    "rogue_2",
    "rogue_3",
    "rogue_4",
    "rogue_5",
    "rogue_6",
)
VALID_SPLICE_SHORTCUT_TEMPLATES: tuple[str, ...] = (
    "boss_shortcut",
    "relic_shop",
    "recruit_supply",
)
_VALID_TRIGGER_NODE_TYPES: set[str] = {
    "BATTLE",
    "ELITE",
    "BOSS",
    "SHOP",
    "BATTLE_SHOP",
    "REST",
    "INCIDENT",
    "ENCOUNTER",
    "TREASURE",
    "ENTERTAINMENT",
    "UNKNOWN",
    "WISH",
    "SACRIFICE",
    "EXPEDITION",
    "PORTAL",
    "MISSION",
    "STORY",
    "STORY_HIDDEN",
    "ALCHEMY",
    "DUEL",
    "SPECIAL_ZONE",
    "STASHED_RECRUIT",
    "FINAL",
    "ENTRANCE",
}

BUILTIN_TRIGGER_TEMPLATES: tuple[dict[str, Any], ...] = (
    {
        "id": "tpl_floor2_treasure_blessing",
        "name": "踏入第 2 层 · 罗德岛秘藏空投",
        "enabled": True,
        "theme": "",
        "once_per_run": True,
        "description": "踏入第 2 层时自动发放 +6 希望与 +18 源石锭，并播报导演秘藏空投。",
        "when": {
            "event": "enter_zone",
            "zone": 2,
        },
        "then": [
            {"kind": "grant_rewards", "hope": 6, "gold": 18},
            {"kind": "banner_note", "text": "导演剧本触发：二层秘藏空投已送达！"},
        ],
    },
    {
        "id": "tpl_floor1_win_boss_express",
        "name": "首层战斗凯旋 · 开启隐藏 Boss 直通支线",
        "enabled": True,
        "theme": "",
        "once_per_run": True,
        "description": "在第 1 层首次战斗获胜后，自动在当前节点热插打完即通关的隐藏 Boss 直通捷径。",
        "when": {
            "event": "battle_win",
            "zone": 1,
        },
        "then": [
            {
                "kind": "splice_shortcut",
                "template": "boss_shortcut",
                "clear_run_on_win": True,
                "bonus_gold": 20,
                "bonus_hope": 6,
            },
            {"kind": "banner_note", "text": "导演剧本触发：首层隐藏 Boss 捷径已显现！"},
        ],
    },
    {
        "id": "tpl_floor2_reshape_floor3",
        "name": "进第 2 层自动编排第 3 层福利奇遇路线",
        "enabled": True,
        "theme": "",
        "once_per_run": True,
        "description": "踏入第 2 层时，自动将第 3 层重编排为奇遇福利花园路线，进层无缝生效。",
        "when": {
            "event": "enter_zone",
            "zone": 2,
        },
        "then": [
            {
                "kind": "apply_zone_preset",
                "target_zone": 3,
                "preset_key": "official_boon_garden",
            },
            {"kind": "banner_note", "text": "导演剧本触发：第 3 层已自动切换为奇遇福利拓扑！"},
        ],
    },
)

_TRIGGER_TEMPLATE_BY_ID: dict[str, dict[str, Any]] = {
    tpl["id"]: tpl for tpl in BUILTIN_TRIGGER_TEMPLATES
}


def _sanitize_trigger_id(raw_id: Any, label: str = "trigger rule id") -> str:
    val = str(raw_id or "").strip()
    if not val or val in (".", "..") or not _SAFE_TRIGGER_ID_RE.fullmatch(val):
        raise ValueError(f"Invalid {label}: {raw_id!r}")
    return val


def _to_display_floor(raw_zone: Any) -> int:
    if raw_zone is None or isinstance(raw_zone, bool):
        return 0
    try:
        z = int(raw_zone)
    except (TypeError, ValueError):
        return 0
    if z >= 1000:
        return z - 999
    if z >= 1:
        return z
    return 0


def _all_known_theme_ending_ids(theme: str = "") -> set[str]:
    if theme:
        return {e["id"] for e in get_theme_endings(theme)}
    all_ids: set[str] = set()
    for t_key in ("rogue_1", "rogue_2", "rogue_3", "rogue_4", "rogue_5", "rogue_6"):
        all_ids.update(e["id"] for e in get_theme_endings(t_key))
    return all_ids


def _validate_trigger_floor_num(val: Any, field_name: str) -> int:
    z = _strict_int(val, field_name)
    if z < 1 or z > 9:
        raise ValueError(f"{field_name} must be between 1 and 9, got {z}")
    return z


def _validate_trigger_action(raw_act: Any, idx: int, rule_theme: str) -> dict[str, Any]:
    if not isinstance(raw_act, dict):
        raise ValueError(f"then[{idx}] must be an object")
    kind = str(raw_act.get("kind") or "").strip()
    valid_preset_keys = set(_PRESET_BY_ID.keys()) | set(_PRESET_ALIASES.keys())

    if kind == "grant_rewards":
        out: dict[str, Any] = {"kind": "grant_rewards"}
        for num_key in ("gold", "hope", "hp", "shield"):
            if num_key in raw_act and raw_act[num_key] is not None:
                out[num_key] = _strict_int(raw_act[num_key], f"then[{idx}].{num_key}")
        if "relics" in raw_act and raw_act["relics"] is not None:
            if not isinstance(raw_act["relics"], list):
                raise ValueError(f"then[{idx}].relics must be a list of strings")
            relics: list[str] = []
            for r in raw_act["relics"][:20]:
                if not isinstance(r, str) or not r.strip():
                    raise ValueError(f"then[{idx}].relics entries must be non-empty strings")
                relics.append(r.strip())
            if relics:
                out["relics"] = relics
        if "tickets" in raw_act and raw_act["tickets"] is not None:
            if not isinstance(raw_act["tickets"], list):
                raise ValueError(f"then[{idx}].tickets must be a list of strings")
            tickets: list[str] = []
            for t in raw_act["tickets"][:10]:
                if not isinstance(t, str) or not t.strip():
                    raise ValueError(f"then[{idx}].tickets entries must be non-empty strings")
                tickets.append(t.strip())
            if tickets:
                out["tickets"] = tickets
        return out

    if kind == "trigger_story":
        spid = _sanitize_trigger_id(
            raw_act.get("story_pack_id"), f"then[{idx}].story_pack_id"
        )
        return {"kind": "trigger_story", "story_pack_id": spid}

    if kind == "apply_zone_preset":
        if "target_zone" not in raw_act or raw_act["target_zone"] is None:
            raise ValueError(f"then[{idx}].target_zone is required for apply_zone_preset")
        tz = _validate_trigger_floor_num(raw_act["target_zone"], f"then[{idx}].target_zone")
        pkey = str(raw_act.get("preset_key") or raw_act.get("preset_id") or "").strip()
        if not pkey or pkey not in valid_preset_keys:
            raise ValueError(
                f"then[{idx}].preset_key invalid: {pkey!r}. Valid: {sorted(valid_preset_keys)}"
            )
        out = {
            "kind": "apply_zone_preset",
            "target_zone": tz,
            "preset_key": pkey,
        }
        boss_sid = str(raw_act.get("boss_stage_id") or "").strip()
        if boss_sid:
            out["boss_stage_id"] = boss_sid
        eid = str(raw_act.get("ending_id") or "").strip()
        if eid:
            if rule_theme:
                eid = _validate_ending_id(rule_theme, eid)
            elif eid not in _all_known_theme_ending_ids():
                raise ValueError(f"Unknown ending_id {eid!r}")
            out["ending_id"] = eid
        return out

    if kind == "splice_shortcut":
        tpl = str(raw_act.get("template") or "boss_shortcut").strip().lower()
        if tpl not in VALID_SPLICE_SHORTCUT_TEMPLATES:
            raise ValueError(
                f"then[{idx}].template invalid: {tpl!r}. Valid: {list(VALID_SPLICE_SHORTCUT_TEMPLATES)}"
            )
        out = {"kind": "splice_shortcut", "template": tpl}
        if raw_act.get("target_zone") is not None and raw_act.get("target_zone") != "":
            out["target_zone"] = _validate_trigger_floor_num(
                raw_act["target_zone"], f"then[{idx}].target_zone"
            )
        boss_sid = str(raw_act.get("boss_stage_id") or "").strip()
        if boss_sid:
            out["boss_stage_id"] = boss_sid
        eid = str(raw_act.get("ending_id") or "").strip()
        if eid:
            if rule_theme:
                eid = _validate_ending_id(rule_theme, eid)
            elif eid not in _all_known_theme_ending_ids():
                raise ValueError(f"Unknown ending_id {eid!r}")
            out["ending_id"] = eid
        if "clear_run_on_win" in raw_act and raw_act["clear_run_on_win"] is not None:
            if not isinstance(raw_act["clear_run_on_win"], bool):
                raise ValueError(f"then[{idx}].clear_run_on_win must be a boolean")
            out["clear_run_on_win"] = raw_act["clear_run_on_win"]
        if "bonus_gold" in raw_act and raw_act["bonus_gold"] is not None:
            bg = _strict_int(raw_act["bonus_gold"], f"then[{idx}].bonus_gold")
            if bg < 0:
                raise ValueError(f"then[{idx}].bonus_gold must be >= 0")
            out["bonus_gold"] = bg
        if "bonus_hope" in raw_act and raw_act["bonus_hope"] is not None:
            bh = _strict_int(raw_act["bonus_hope"], f"then[{idx}].bonus_hope")
            if bh < 0:
                raise ValueError(f"then[{idx}].bonus_hope must be >= 0")
            out["bonus_hope"] = bh
        return out

    if kind == "set_ending":
        eid = str(raw_act.get("ending_id") or "").strip()
        if not eid:
            raise ValueError(f"then[{idx}].ending_id is required for set_ending")
        if rule_theme:
            eid = _validate_ending_id(rule_theme, eid)
        elif eid not in _all_known_theme_ending_ids():
            raise ValueError(f"Unknown ending_id {eid!r}")
        return {"kind": "set_ending", "ending_id": eid}

    if kind == "banner_note":
        text = str(raw_act.get("text") or "").strip()
        if not text:
            raise ValueError(f"then[{idx}].text must be a non-empty string for banner_note")
        return {"kind": "banner_note", "text": text[:240]}

    raise ValueError(f"Unknown trigger action kind at then[{idx}]: {kind!r}")


def validate_trigger_rule(raw: dict[str, Any]) -> dict[str, Any]:
    """Strictly validate and normalize a director conditional trigger rule."""
    if not isinstance(raw, dict):
        raise ValueError("Trigger rule must be a JSON object")

    rule_id = _sanitize_trigger_id(raw.get("id"), "trigger rule id")
    name = str(raw.get("name") or "").strip()
    if not name:
        raise ValueError("Trigger rule name must be a non-empty string")
    name = name[:120]

    raw_enabled = raw.get("enabled", True)
    if not isinstance(raw_enabled, bool):
        raise ValueError("Trigger rule enabled must be a boolean")
    enabled = raw_enabled

    theme = str(raw.get("theme") or "").strip()
    if theme not in VALID_TRIGGER_THEMES:
        raise ValueError(f"Invalid trigger rule theme: {theme!r}")

    raw_once = raw.get("once_per_run", True)
    if not isinstance(raw_once, bool):
        raise ValueError("Trigger rule once_per_run must be a boolean")
    once_per_run = raw_once

    description = str(raw.get("description") or "").strip()[:400]

    raw_when = raw.get("when")
    if not isinstance(raw_when, dict):
        raise ValueError("Trigger rule 'when' must be an object")
    event = str(raw_when.get("event") or "").strip()
    if event not in VALID_TRIGGER_EVENTS:
        raise ValueError(
            f"Invalid trigger when.event: {event!r}. Valid: {list(VALID_TRIGGER_EVENTS)}"
        )

    raw_zone = raw_when.get("zone")
    zone_cond: int | None
    if raw_zone is None or raw_zone == "":
        zone_cond = None
    else:
        zone_cond = _validate_trigger_floor_num(raw_zone, "when.zone")

    stage_id = str(raw_when.get("stage_id") or "").strip()
    node_type = str(raw_when.get("node_type") or "").strip().upper()
    if node_type and node_type not in _VALID_TRIGGER_NODE_TYPES:
        raise ValueError(f"Invalid trigger when.node_type: {node_type!r}")

    has_relic = str(raw_when.get("has_relic") or "").strip()
    missing_relic = str(raw_when.get("missing_relic") or "").strip()
    if has_relic and missing_relic and has_relic == missing_relic:
        raise ValueError("when.has_relic and when.missing_relic cannot specify the same relic")

    raw_min_gold = raw_when.get("min_gold")
    min_gold: int | None = None
    if raw_min_gold is not None and raw_min_gold != "":
        min_gold = _strict_int(raw_min_gold, "when.min_gold")
        if min_gold < 0:
            raise ValueError("when.min_gold must be >= 0")

    raw_min_hope = raw_when.get("min_hope")
    min_hope: int | None = None
    if raw_min_hope is not None and raw_min_hope != "":
        min_hope = _strict_int(raw_min_hope, "when.min_hope")
        if min_hope < 0:
            raise ValueError("when.min_hope must be >= 0")

    when_norm: dict[str, Any] = {"event": event}
    if zone_cond is not None:
        when_norm["zone"] = zone_cond
    if stage_id:
        when_norm["stage_id"] = stage_id
    if node_type:
        when_norm["node_type"] = node_type
    if has_relic:
        when_norm["has_relic"] = has_relic
    if missing_relic:
        when_norm["missing_relic"] = missing_relic
    if min_gold is not None:
        when_norm["min_gold"] = min_gold
    if min_hope is not None:
        when_norm["min_hope"] = min_hope

    raw_then = raw.get("then")
    if not isinstance(raw_then, list) or not (1 <= len(raw_then) <= 8):
        raise ValueError("Trigger rule 'then' must be a list of 1..8 actions")

    then_norm = [
        _validate_trigger_action(act, idx, theme) for idx, act in enumerate(raw_then)
    ]

    return {
        "id": rule_id,
        "name": name,
        "enabled": enabled,
        "theme": theme,
        "once_per_run": once_per_run,
        "description": description,
        "when": when_norm,
        "then": then_norm,
    }


def _read_trigger_rules_unlocked() -> list[dict[str, Any]]:
    if not DIRECTOR_TRIGGERS_PATH.is_file():
        return []
    try:
        with open(DIRECTOR_TRIGGERS_PATH, "r", encoding="utf-8") as f:
            data = json.load(f)
        raw_rules = data.get("rules") if isinstance(data, dict) else data
        if not isinstance(raw_rules, list):
            return []
        out: list[dict[str, Any]] = []
        seen: set[str] = set()
        for item in raw_rules:
            if not isinstance(item, dict):
                continue
            try:
                norm = validate_trigger_rule(item)
            except ValueError:
                continue
            if norm["id"] not in seen:
                seen.add(norm["id"])
                out.append(norm)
        return out
    except Exception:
        return []


def _write_trigger_rules_unlocked(rules: list[dict[str, Any]]) -> None:
    _atomic_write_json(
        DIRECTOR_TRIGGERS_PATH,
        {"schema": "aktriggers/v1", "rules": rules},
        allow_nan=False,
    )


def get_saved_trigger_rules() -> list[dict[str, Any]]:
    """Return validated saved trigger rules from save/studio/director_triggers.json."""
    with player_save_lock("studio_director_triggers"):
        return _read_trigger_rules_unlocked()


def save_all_trigger_rules(rules: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Validate and atomically replace all saved trigger rules under save lock."""
    normalized: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in rules:
        norm = validate_trigger_rule(item)
        if norm["id"] not in seen:
            seen.add(norm["id"])
            normalized.append(norm)
    with player_save_lock("studio_director_triggers"):
        _write_trigger_rules_unlocked(normalized)
    return normalized


def _extract_run_trigger_state(cur: Any) -> tuple[list[str], list[dict[str, Any]]]:
    if not cur:
        return ([], [])
    raw_fired = _mget(cur, "_studio_fired_triggers")
    fired_unwrapped = raw_fired.copy() if hasattr(raw_fired, "copy") else (raw_fired or [])
    fired_list = (
        [str(x) for x in fired_unwrapped if str(x).strip()]
        if isinstance(fired_unwrapped, list)
        else []
    )

    raw_log = _mget(cur, "_studio_trigger_log")
    log_unwrapped = raw_log.copy() if hasattr(raw_log, "copy") else (raw_log or [])
    log_list: list[dict[str, Any]] = []
    if isinstance(log_unwrapped, list):
        for item in log_unwrapped:
            plain = _copy_mapping(item)
            if isinstance(plain, dict) and plain.get("rule_id"):
                log_list.append(plain)
    return (fired_list, log_list[-MAX_TRIGGER_LOG_ENTRIES:])


def list_director_triggers(player_data: Any = None) -> dict[str, Any]:
    """Return saved trigger rules, built-in templates, and active run trigger log."""
    rules = get_saved_trigger_rules()
    templates = [deepcopy(tpl) for tpl in BUILTIN_TRIGGER_TEMPLATES]
    fired_triggers: list[str] = []
    trigger_log: list[dict[str, Any]] = []
    if player_data is not None:
        try:
            cur = _mget(_mget(player_data, "rlv2"), "current")
            if cur and is_rlv2_active(_copy_mapping(cur)):
                fired_triggers, trigger_log = _extract_run_trigger_state(cur)
        except Exception:
            pass
    return {
        "ok": True,
        "rules": rules,
        "templates": templates,
        "trigger_log": trigger_log,
        "fired_triggers": fired_triggers,
    }


def save_trigger_rule(raw: dict[str, Any]) -> dict[str, Any]:
    """Create or upsert a single trigger rule in director_triggers.json."""
    payload = dict(raw or {})
    norm = validate_trigger_rule(payload)
    with player_save_lock("studio_director_triggers"):
        rules = _read_trigger_rules_unlocked()
        replaced = False
        new_rules: list[dict[str, Any]] = []
        for item in rules:
            if item["id"] == norm["id"]:
                new_rules.append(norm)
                replaced = True
            else:
                new_rules.append(item)
        if not replaced:
            new_rules.append(norm)
        _write_trigger_rules_unlocked(new_rules)
    return {"ok": True, "rule": norm, "rules": new_rules}


def instantiate_trigger_template(
    template_id: str,
    *,
    rule_id: str = "",
    name: str = "",
    theme: str | None = None,
    overwrite: bool = False,
) -> dict[str, Any]:
    """Instantiate and persist a rule from one of the 3 built-in one-click templates."""
    tid = str(template_id or "").strip()
    if not tid:
        raise ValueError("template_id is required")
    tpl = _TRIGGER_TEMPLATE_BY_ID.get(tid)
    if tpl is None:
        raise KeyError(
            f"Unknown trigger template_id: {tid!r}. Valid: {sorted(_TRIGGER_TEMPLATE_BY_ID.keys())}"
        )

    draft = deepcopy(tpl)
    if name and str(name).strip():
        draft["name"] = str(name).strip()
    if theme is not None:
        draft["theme"] = str(theme).strip()

    with player_save_lock("studio_director_triggers"):
        rules = _read_trigger_rules_unlocked()
        existing_ids = {r["id"] for r in rules}

        if rule_id and str(rule_id).strip():
            chosen_id = _sanitize_trigger_id(rule_id, "rule_id")
        else:
            chosen_id = tid
            if chosen_id in existing_ids and not overwrite:
                suffix = 2
                while f"{tid}_{suffix}"[:64] in existing_ids:
                    suffix += 1
                chosen_id = f"{tid}_{suffix}"[:64]

        draft["id"] = chosen_id
        draft["enabled"] = True
        norm = validate_trigger_rule(draft)

        replaced = False
        new_rules: list[dict[str, Any]] = []
        for item in rules:
            if item["id"] == norm["id"]:
                new_rules.append(norm)
                replaced = True
            else:
                new_rules.append(item)
        if not replaced:
            new_rules.append(norm)
        _write_trigger_rules_unlocked(new_rules)

    return {"ok": True, "template_id": tid, "rule": norm, "rules": new_rules}


def toggle_trigger_rule(rule_id: str, enabled: bool) -> dict[str, Any]:
    """Enable or disable a saved trigger rule by ID."""
    safe_id = _sanitize_trigger_id(rule_id, "rule_id")
    if not isinstance(enabled, bool):
        raise ValueError("enabled must be a boolean")
    with player_save_lock("studio_director_triggers"):
        rules = _read_trigger_rules_unlocked()
        target: dict[str, Any] | None = None
        new_rules: list[dict[str, Any]] = []
        for item in rules:
            if item["id"] == safe_id:
                updated = {**item, "enabled": enabled}
                target = updated
                new_rules.append(updated)
            else:
                new_rules.append(item)
        if target is None:
            raise KeyError(f"Trigger rule not found: {safe_id}")
        _write_trigger_rules_unlocked(new_rules)
    return {"ok": True, "rule": target, "rules": new_rules}


def delete_trigger_rule(rule_id: str) -> dict[str, Any]:
    """Delete a saved trigger rule by ID."""
    safe_id = _sanitize_trigger_id(rule_id, "rule_id")
    with player_save_lock("studio_director_triggers"):
        rules = _read_trigger_rules_unlocked()
        new_rules = [r for r in rules if r["id"] != safe_id]
        if len(new_rules) == len(rules):
            raise KeyError(f"Trigger rule not found: {safe_id}")
        _write_trigger_rules_unlocked(new_rules)
    return {"ok": True, "deleted": safe_id, "rules": new_rules}


def _match_node_type_condition(want_type: str, actual_type_val: Any) -> bool:
    want = str(want_type or "").strip().upper()
    if not want:
        return True
    if isinstance(actual_type_val, str) and not actual_type_val.lstrip("-").isdigit():
        actual_name = actual_type_val.strip().upper()
    else:
        actual_name = node_type_int_to_name(actual_type_val).upper()
    incident_group = {"INCIDENT", "ENCOUNTER"}
    shop_group = {"SHOP", "BATTLE_SHOP"}
    if want in incident_group and actual_name in incident_group:
        return True
    if want in shop_group and actual_name in shop_group:
        return True
    return want == actual_name


def _when_matches_live_context(
    when: dict[str, Any],
    event: str,
    cur: Any,
    context: dict[str, Any],
) -> bool:
    if when.get("event") != event:
        return False

    cur_zone_raw, _, _ = _resolve_cursor_info(cur)
    _, cursor_node = _get_cursor_node_info(cur)
    node_plain = _copy_mapping(cursor_node) if cursor_node else {}

    raw_ctx_zone = context.get("zone", cur_zone_raw)
    want_zone = when.get("zone")
    if want_zone is not None:
        want_z_int = int(want_zone)
        display_floor = _to_display_floor(raw_ctx_zone)
        try:
            raw_z_int = int(raw_ctx_zone)
        except (TypeError, ValueError):
            raw_z_int = 0
        if not (
            display_floor == want_z_int
            or raw_z_int == want_z_int
            or raw_z_int == (1000 + want_z_int - 1)
        ):
            return False

    want_stage = str(when.get("stage_id") or "").strip()
    if want_stage:
        actual_stage = str(context.get("stage_id") or node_plain.get("stage") or "").strip()
        if actual_stage != want_stage:
            return False

    want_node_type = str(when.get("node_type") or "").strip()
    if want_node_type:
        actual_nt = (
            context["node_type"]
            if "node_type" in context and context["node_type"] is not None
            else node_plain.get("type")
        )
        if not _match_node_type_condition(want_node_type, actual_nt):
            return False

    inv = _mget(cur, "inventory")
    relics_dict = _copy_mapping(_mget(inv, "relic")) if inv else {}
    owned_relics = {
        str(_copy_mapping(r_obj).get("id") or "").strip()
        for r_obj in relics_dict.values()
        if isinstance(_copy_mapping(r_obj), dict)
    } - {""}

    has_relic = str(when.get("has_relic") or "").strip()
    if has_relic and has_relic not in owned_relics:
        return False

    missing_relic = str(when.get("missing_relic") or "").strip()
    if missing_relic and missing_relic in owned_relics:
        return False

    player = _mget(cur, "player")
    prop_summary = _extract_property_summary(player)
    if when.get("min_gold") is not None and prop_summary["gold"] < int(when["min_gold"]):
        return False
    if when.get("min_hope") is not None and prop_summary["hope"] < int(when["min_hope"]):
        return False

    return True


def _execute_single_trigger_action(
    player_data: Any,
    cur: Any,
    active_theme: str,
    action: dict[str, Any],
) -> str:
    kind = str(action.get("kind") or "").strip()

    if kind == "grant_rewards":
        prop = cur["player"]["property"]
        parts: list[str] = []

        gold_delta = int(action.get("gold") or 0)
        if gold_delta != 0:
            prop["gold"] = max(0, int(_mget(prop, "gold", 0) or 0) + gold_delta)
            parts.append(f"锭{'+' if gold_delta > 0 else ''}{gold_delta}")

        hope_delta = int(action.get("hope") or 0)
        if hope_delta != 0:
            pop = prop["population"]
            pop_cost = int(_mget(pop, "cost", 0) or 0)
            pop["max"] = max(pop_cost, int(_mget(pop, "max", 0) or 0) + hope_delta)
            parts.append(f"希望{'+' if hope_delta > 0 else ''}{hope_delta}")

        hp_delta = int(action.get("hp") or 0)
        if hp_delta != 0:
            hp = prop["hp"]
            new_cur = max(1, int(_mget(hp, "current", 0) or 0) + hp_delta)
            cur_max = int(_mget(hp, "max", 0) or 0)
            hp["max"] = max(cur_max, new_cur) if hp_delta > 0 else cur_max
            hp["current"] = new_cur
            parts.append(f"生命{'+' if hp_delta > 0 else ''}{hp_delta}")

        shield_delta = int(action.get("shield") or 0)
        if shield_delta != 0:
            prop["shield"] = max(0, int(_mget(prop, "shield", 0) or 0) + shield_delta)
            parts.append(f"护盾{'+' if shield_delta > 0 else ''}{shield_delta}")

        relics = [str(r).strip() for r in (action.get("relics") or []) if str(r).strip()]
        if relics:
            _grant_relics_to_player_data(player_data, relics)
            parts.append(f"藏品×{len(relics)}")

        tickets = [str(t).strip() for t in (action.get("tickets") or []) if str(t).strip()]
        if tickets:
            inv = cur["inventory"]
            recruit_inv = deepcopy(_copy_mapping(_mget(inv, "recruit")))
            idx = 1
            now_ts = int(time.time())
            for ticket_item_id in tickets:
                while f"t_{idx}" in recruit_inv:
                    idx += 1
                tid = f"t_{idx}"
                idx += 1
                recruit_inv[tid] = {
                    "index": tid,
                    "id": ticket_item_id,
                    "state": 0,
                    "list": [],
                    "result": null,
                    "ts": now_ts,
                    "from": "studio_director_trigger",
                    "mustExtra": 0,
                    "needAssist": false,
                }
            replace_overlay_dict(inv, "recruit", recruit_inv)
            parts.append(f"招募券×{len(tickets)}")

        return f"发放奖励({', '.join(parts) or '无变更'})"

    if kind == "trigger_story":
        from . import studio_stories

        spid = str(action.get("story_pack_id") or "").strip()
        story = studio_stories.get_story(spid)
        studio_stories.activate_story(spid)

        player = cur["player"]
        state_str = str(_mget(player, "state", "") or "")
        raw_pending = _mget(player, "pending")
        pending_list = raw_pending.copy() if hasattr(raw_pending, "copy") else (raw_pending or [])
        ctx = studio_stories._build_template_ctx(player_data=player_data, theme=active_theme)
        story_for_run = {**story, "theme": active_theme}
        scene_idx, entry_scene = studio_stories._get_scene_by_id(
            story_for_run, story_for_run["entry_scene_id"]
        )
        pending_obj, carrier_sid, choice_map, s_ov, c_ov = (
            studio_stories._build_bound_pending_scene(
                story_for_run,
                scene_idx,
                entry_scene,
                ctx,
                {},
                pending_index="e_31",
            )
        )
        studio_stories._set_transient_story_overrides(
            player_data, s_ov, c_ov, story["id"], node_bound=True
        )
        cur["game"]["_studio_triggered_story_id"] = story["id"]
        if state_str == "WAIT_MOVE" and not pending_list:
            player["pending"] = [pending_obj]
            player["state"] = "PENDING"
            replace_overlay_dict(
                cur["game"],
                "_studio_story_ctx",
                {
                    "story_id": story["id"],
                    "scene_id": entry_scene["scene_id"],
                    "carrier_scene_id": carrier_sid,
                    "choice_map": choice_map,
                    "flags": {},
                    "node_bound": True,
                    "theme": active_theme,
                },
            )
        return f"激活剧情({story['name']})"

    if kind == "apply_zone_preset":
        target_zone = int(action["target_zone"])
        z_idx = _normalize_zone_idx(target_zone)
        pkey = str(action["preset_key"]).strip()
        zones = _copy_mapping(_mget(_mget(cur, "map"), "zones"))
        if not zones or (
            str(z_idx) not in zones
            and str(target_zone) not in zones
            and not (active_theme == "rogue_6" and 1000 <= z_idx <= 1005)
        ):
            return f"跳过第{target_zone}层预设(目标层不在地图中)"

        ending_id = str(action.get("ending_id") or "").strip()
        res = apply_zone_to_live_run(
            player_data,
            z_idx,
            preset_id=pkey,
            clear_run_on_boss=bool(ending_id),
            ending_id=ending_id,
        )
        boss_stage = str(action.get("boss_stage_id") or "").strip()
        if boss_stage:
            zones_mut = deepcopy(_copy_mapping(_mget(_mget(cur, "map"), "zones")))
            z_obj = zones_mut.get(str(z_idx))
            if isinstance(z_obj, dict) and isinstance(z_obj.get("nodes"), dict):
                for nd in z_obj["nodes"].values():
                    if isinstance(nd, dict) and int(nd.get("type") or 0) == 4:
                        nd["stage"] = boss_stage
                replace_overlay_dict(cur, "map", {"zones": zones_mut})
        return f"编排第{target_zone}层({pkey}, {res['node_count']}节点)"

    if kind == "splice_shortcut":
        tpl = str(action.get("template") or "boss_shortcut").strip()
        tz = action.get("target_zone")
        z_idx_opt = _normalize_zone_idx(int(tz)) if tz is not None else None
        spec: dict[str, Any] = {}
        if action.get("boss_stage_id"):
            spec["stage"] = str(action["boss_stage_id"]).strip()
        if action.get("ending_id"):
            spec["ending_id"] = str(action["ending_id"]).strip()
        if "clear_run_on_win" in action and action["clear_run_on_win"] is not None:
            spec["clear_run_on_win"] = bool(action["clear_run_on_win"])
        rew_patch: dict[str, Any] = {}
        if action.get("bonus_gold") is not None:
            rew_patch["gold"] = int(action["bonus_gold"])
        if action.get("bonus_hope") is not None:
            rew_patch["hope"] = int(action["bonus_hope"])
        if rew_patch:
            spec["custom_rewards"] = rew_patch

        sp_res = splice_node_into_live_run(
            player_data,
            zone_idx=z_idx_opt,
            template=tpl,
            node_spec=spec or None,
        )
        return f"热插捷径({tpl} -> #{sp_res['new_node_id']})"

    if kind == "set_ending":
        eid = str(action.get("ending_id") or "").strip()
        end_res = set_live_ending(
            player_data,
            ending_id=eid,
            trigger_victory_settle=False,
        )
        return f"切换结局({end_res['ending_id']})"

    if kind == "banner_note":
        text = str(action.get("text") or "").strip()
        cur["game"]["_studio_last_banner"] = text
        return text

    return f"未知动作({kind})"


def _run_rule_then_and_log(
    player_data: Any,
    cur: Any,
    active_theme: str,
    rule: dict[str, Any],
    event_label: str,
    display_floor: int,
    fired_list: list[str],
    log_list: list[dict[str, Any]],
) -> dict[str, Any]:
    summaries: list[str] = []
    for act in rule.get("then") or []:
        try:
            msg = _execute_single_trigger_action(player_data, cur, active_theme, act)
            if msg:
                summaries.append(msg)
        except Exception as exc:
            summaries.append(f"[{act.get('kind', 'action')}跳过: {exc}]")

    rid = str(rule["id"])
    if rid not in fired_list:
        fired_list.append(rid)

    entry = {
        "ts": int(time.time()),
        "rule_id": rid,
        "rule_name": str(rule.get("name") or rid),
        "event": event_label,
        "zone": display_floor,
        "summary": " · ".join(summaries) if summaries else "已触发",
    }
    log_list.append(entry)
    trimmed_log = log_list[-MAX_TRIGGER_LOG_ENTRIES:]
    cur["_studio_fired_triggers"] = list(fired_list)
    cur["_studio_trigger_log"] = list(trimmed_log)
    return entry


def evaluate_director_triggers(
    player_data: Any,
    event: str,
    context: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Evaluate enabled conditional trigger rules safely against an active roguelike run."""
    ev = str(event or "").strip()
    if ev not in VALID_TRIGGER_EVENTS:
        return []
    try:
        cur = _mget(_mget(player_data, "rlv2"), "current")
        cur_plain = _copy_mapping(cur)
        if not cur or not is_rlv2_active(cur_plain):
            return []
    except Exception:
        return []

    rules = get_saved_trigger_rules()
    if not rules:
        return []

    game = _copy_mapping(_mget(cur, "game"))
    active_theme = _safe_theme_id(player_data, game.get("theme"))
    ctx = dict(context or {})
    cur_zone_raw, _, _ = _resolve_cursor_info(cur)
    display_floor = _to_display_floor(ctx.get("zone", cur_zone_raw)) or 1
    fired_list, log_list = _extract_run_trigger_state(cur)

    fired_entries: list[dict[str, Any]] = []
    for rule in rules:
        if not rule.get("enabled", True):
            continue
        r_theme = str(rule.get("theme") or "").strip()
        if r_theme and r_theme != active_theme:
            continue
        if rule.get("once_per_run", True) and rule["id"] in fired_list:
            continue
        try:
            matched = _when_matches_live_context(rule["when"], ev, cur, ctx)
        except Exception:
            matched = False
        if not matched:
            continue

        entry = _run_rule_then_and_log(
            player_data,
            cur,
            active_theme,
            rule,
            ev,
            display_floor,
            fired_list,
            log_list,
        )
        fired_entries.append(entry)

    return fired_entries


def fire_trigger_rule_on_live_run(
    player_data: Any,
    rule_id: str,
    *,
    force: bool = True,
) -> dict[str, Any]:
    """Manually fire a saved trigger rule's 'then' actions against the active run."""
    safe_id = _sanitize_trigger_id(rule_id, "rule_id")
    cur = _require_active_game(player_data)
    rules = get_saved_trigger_rules()
    rule = next((r for r in rules if r["id"] == safe_id), None)
    if rule is None:
        raise KeyError(f"Trigger rule not found: {safe_id}")

    game = _copy_mapping(_mget(cur, "game"))
    active_theme = _safe_theme_id(player_data, game.get("theme"))
    fired_list, log_list = _extract_run_trigger_state(cur)

    if not force:
        if not rule.get("enabled", True):
            return {
                "ok": True,
                "fired": False,
                "reason": "disabled",
                "trigger_log": log_list,
                "fired_triggers": fired_list,
            }
        if rule.get("once_per_run", True) and safe_id in fired_list:
            return {
                "ok": True,
                "fired": False,
                "reason": "already_fired",
                "trigger_log": log_list,
                "fired_triggers": fired_list,
            }

    cur_zone_raw, _, _ = _resolve_cursor_info(cur)
    display_floor = _to_display_floor(cur_zone_raw) or 1
    entry = _run_rule_then_and_log(
        player_data,
        cur,
        active_theme,
        rule,
        "manual_fire",
        display_floor,
        fired_list,
        log_list,
    )
    updated_fired, updated_log = _extract_run_trigger_state(cur)
    return {
        "ok": True,
        "fired": True,
        "entry": entry,
        "trigger_log": updated_log,
        "fired_triggers": updated_fired,
    }
