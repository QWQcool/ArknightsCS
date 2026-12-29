"""Studio S5: Custom level editor (aklevel/v1), official/arksim-v2 conversion & simulator bridge."""

from __future__ import annotations

from copy import deepcopy
import hashlib
import ipaddress
import json
import math
from pathlib import Path
import re
import socket
import threading
import time
from typing import Any
from urllib.parse import urlsplit

from ..const.filepath import ENEMY_HANDBOOK_TABLE, STAGE_TABLE
from ..util.const_json_loader import const_json_loader
from .snapshots import _atomic_write_json

STUDIO_LEVELS_DIR = Path("save/studio/custom_levels")
LEVEL_RUNTIME_PATH = Path("save/studio/level_runtime.json")
SIMULATOR_CONFIG_PATH = Path("save/studio/simulator_bridge.json")
SIMULATOR_EXPORT_ROOT = Path("save/studio/simulator_exports")

_SLUG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
_STAGE_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$")
_ENEMY_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$")
_LEVEL_KEY_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]*$")

MIN_ROWS, MAX_ROWS = 3, 16
MIN_COLS, MAX_COLS = 4, 20
MAX_ROUTES = 64
MAX_CHECKPOINTS_PER_ROUTE = 64
MAX_SPAWNS = 500
MAX_EXPANDED_SPAWNS = 5000
MAX_TAGS = 32

# aklevel tileKey -> (official heightType, buildableType, passableMask, arksim-v2 char)
TILE_SPECS: dict[str, tuple[str, str, str, str]] = {
    "tile_road": ("LOWLAND", "MELEE", "ALL", "r"),
    "tile_floor": ("LOWLAND", "NONE", "ALL", "f"),
    "tile_wall": ("HIGHLAND", "RANGED", "FLY_ONLY", "h"),
    "tile_forbidden": ("HIGHLAND", "NONE", "FLY_ONLY", "X"),
    "tile_hole": ("LOWLAND", "NONE", "ALL", "#"),
    "tile_start": ("LOWLAND", "NONE", "ALL", "S"),
    "tile_end": ("LOWLAND", "NONE", "ALL", "E"),
    "tile_healing": ("LOWLAND", "MELEE", "ALL", "r"),
    "tile_gazebo": ("HIGHLAND", "RANGED", "FLY_ONLY", "h"),
}

ARKSIM_CHAR_TO_TILE: dict[str, str] = {
    "r": "tile_road",
    "f": "tile_floor",
    "h": "tile_wall",
    "X": "tile_forbidden",
    "#": "tile_hole",
    "S": "tile_start",
    "E": "tile_end",
}

VALID_MOTION_MODES: frozenset[str] = frozenset({"WALK", "FLY"})
VALID_CHECKPOINT_TYPES: frozenset[str] = frozenset({"MOVE", "WAIT_FOR_SECONDS"})

DEFAULT_LEVEL_OPTIONS: dict[str, Any] = {
    "characterLimit": 8,
    "maxLifePoint": 3,
    "initialCost": 10,
    "maxCost": 99,
    "costIncreaseTime": 1.0,
    "moveMultiplier": 0.5,
    "steeringEnabled": True,
    "isTrainingLevel": False,
    "isHardTrainingLevel": False,
    "isPredefinedCardsSelectable": False,
    "maxPlayTime": -1.0,
    "functionDisableMask": "NONE",
}

DEFAULT_SPAWN_MODS: dict[str, float] = {
    "hp_mult": 1.0,
    "atk_mult": 1.0,
    "def_mult": 1.0,
    "ms_mult": 1.0,
}

# Fallback baseline stats used solely when emitting official overwrittenData values
_BASE_ENEMY_STATS: dict[str, dict[str, float]] = {
    "NORMAL": {"maxHp": 1500.0, "atk": 250.0, "def": 100.0, "moveSpeed": 1.0},
    "ELITE": {"maxHp": 6000.0, "atk": 550.0, "def": 350.0, "moveSpeed": 0.8},
    "BOSS": {"maxHp": 40000.0, "atk": 1200.0, "def": 600.0, "moveSpeed": 0.6},
}

DEFAULT_SIMULATOR_CONFIG: dict[str, Any] = {
    "simulator_host": "localhost:5173",
    "use_https": False,
    "export_dir": "",
    "notes": "",
}

BUILTIN_LEVEL_IDS: tuple[str, ...] = (
    "rhodes_gauntlet_01",
    "boss_arena_patriot",
)


# ---------------------------------------------------------------------------
# Internal Helpers
# ---------------------------------------------------------------------------


def _validate_slug(raw_id: Any, label: str = "id") -> str:
    val = str(raw_id or "").strip()
    if not val or ".." in val or not _SLUG_RE.fullmatch(val):
        raise ValueError(f"Invalid {label}: {raw_id!r}")
    return val


def _sanitize_slug(raw_text: str, fallback: str = "imported_level") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", str(raw_text or "").strip())
    cleaned = cleaned.strip("._-")
    while ".." in cleaned:
        cleaned = cleaned.replace("..", "_")
    if not cleaned:
        return fallback
    if not cleaned[0].isalnum():
        cleaned = f"lv_{cleaned}"
    return cleaned[:80]


def _require_int(raw: Any, label: str, lo: int, hi: int) -> int:
    if isinstance(raw, bool):
        raise ValueError(f"Invalid integer for {label}: {raw!r}")
    try:
        val = int(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid integer for {label}: {raw!r}") from exc
    if isinstance(raw, float) and (not math.isfinite(raw) or raw != val):
        raise ValueError(f"Invalid integer for {label}: {raw!r}")
    if val < lo or val > hi:
        raise ValueError(f"{label} must be in [{lo}, {hi}], got {val}")
    return val


def _require_finite_float(raw: Any, label: str, lo: float | None = None, hi: float | None = None) -> float:
    if isinstance(raw, bool):
        raise ValueError(f"Invalid number for {label}: {raw!r}")
    try:
        num = float(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Invalid number for {label}: {raw!r}") from exc
    if not math.isfinite(num):
        raise ValueError(f"Non-finite number for {label}: {raw!r}")
    if lo is not None:
        num = max(lo, num)
    if hi is not None:
        num = min(hi, num)
    return round(num, 4)


def _normalize_options(raw_opts: Any) -> dict[str, Any]:
    opts = dict(DEFAULT_LEVEL_OPTIONS)
    if raw_opts is None:
        return opts
    if not isinstance(raw_opts, dict):
        raise ValueError("options must be a JSON object")
    for k, v in raw_opts.items():
        if v is None:
            continue
        if k in ("characterLimit", "maxLifePoint", "initialCost", "maxCost"):
            opts[k] = _require_int(v, f"options.{k}", 0, 9999)
        elif k in ("costIncreaseTime", "moveMultiplier"):
            opts[k] = _require_finite_float(v, f"options.{k}", 0.0, 9999.0)
        elif k == "maxPlayTime":
            opts[k] = _require_finite_float(v, f"options.{k}", -1.0, 9999.0)
        elif k in ("steeringEnabled", "isTrainingLevel", "isHardTrainingLevel", "isPredefinedCardsSelectable"):
            opts[k] = bool(v)
        elif k == "functionDisableMask":
            opts[k] = str(v)
        else:
            opts[k] = deepcopy(v)
    return opts


def _normalize_mods(raw_mods: Any) -> dict[str, float]:
    mods = dict(DEFAULT_SPAWN_MODS)
    if raw_mods is None:
        return mods
    if not isinstance(raw_mods, dict):
        raise ValueError("spawn.mods must be a JSON object")
    clamps = {
        "hp_mult": (0.1, 50.0),
        "atk_mult": (0.1, 50.0),
        "def_mult": (0.1, 50.0),
        "ms_mult": (0.1, 10.0),
    }
    for key, (lo, hi) in clamps.items():
        if key in raw_mods and raw_mods[key] is not None:
            mods[key] = _require_finite_float(raw_mods[key], f"mods.{key}", lo, hi)
    return mods


def _has_non_default_mods(mods: dict[str, float]) -> bool:
    return any(abs(float(mods.get(k, 1.0)) - 1.0) > 1e-6 for k in DEFAULT_SPAWN_MODS)


def _extract_rc(raw_pos: Any, label: str, rows: int, cols: int) -> tuple[int, int]:
    if isinstance(raw_pos, dict):
        r_raw = raw_pos.get("row", raw_pos.get("r"))
        c_raw = raw_pos.get("col", raw_pos.get("c"))
    elif isinstance(raw_pos, (list, tuple)) and len(raw_pos) == 2:
        r_raw, c_raw = raw_pos[0], raw_pos[1]
    else:
        raise ValueError(f"{label} must be an object with row/col or [row, col]")
    r = _require_int(r_raw, f"{label}.row", 0, rows - 1)
    c = _require_int(c_raw, f"{label}.col", 0, cols - 1)
    return r, c


def _map_official_tile_to_aklevel(tile_obj: Any) -> str:
    if not isinstance(tile_obj, dict):
        return "tile_forbidden"
    tile_key = str(tile_obj.get("tileKey") or "").strip()
    if tile_key in TILE_SPECS:
        return tile_key
    low_key = tile_key.lower()
    if "start" in low_key:
        return "tile_start"
    if "end" in low_key:
        return "tile_end"
    if "hole" in low_key:
        return "tile_hole"
    if "heal" in low_key:
        return "tile_healing"
    if "gazebo" in low_key:
        return "tile_gazebo"
    height = str(tile_obj.get("heightType") or "LOWLAND").upper()
    buildable = str(tile_obj.get("buildableType") or "NONE").upper()
    if height == "HIGHLAND":
        return "tile_wall" if buildable in ("RANGED", "ALL") else "tile_forbidden"
    return "tile_road" if buildable in ("MELEE", "ALL") else "tile_floor"


def _get_enemy_level_type(enemy_id: str) -> str:
    if ENEMY_HANDBOOK_TABLE not in const_json_loader:
        return "NORMAL"
    try:
        ed = const_json_loader[ENEMY_HANDBOOK_TABLE]["enemyData"]
        if enemy_id in ed:
            lvl_type = str(ed[enemy_id].get("enemyLevel") or "NORMAL").upper()
            if lvl_type in _BASE_ENEMY_STATS:
                return lvl_type
    except Exception:
        pass
    return "NORMAL"


def _resolve_level_key_from_stage(stage_id: str) -> str | None:
    if STAGE_TABLE not in const_json_loader:
        return None
    try:
        stages = const_json_loader[STAGE_TABLE]["stages"]
        if stage_id in stages:
            level_id = stages[stage_id].get("levelId")
            if level_id:
                return str(level_id).strip()
    except Exception:
        pass
    return None


def _strip_host_scheme(raw_host: str) -> str:
    val = str(raw_host or "").strip()
    if not val:
        return ""
    if "://" in val:
        parsed = urlsplit(val)
        val = parsed.netloc or parsed.path.split("/", 1)[0]
    else:
        val = val.split("/", 1)[0]
    return val.strip()


def _parse_host_port(host_str: str, use_https: bool) -> tuple[str, int]:
    cleaned = _strip_host_scheme(host_str)
    if not cleaned:
        raise ValueError("simulator_host cannot be empty")
    default_port = 443 if use_https else 80
    if cleaned.startswith("["):
        end_idx = cleaned.find("]")
        if end_idx == -1:
            raise ValueError(f"Invalid IPv6 simulator_host: {host_str!r}")
        host = cleaned[1:end_idx]
        rest = cleaned[end_idx + 1 :]
        if rest.startswith(":"):
            port = _require_int(rest[1:], "port", 1, 65535)
        elif rest:
            raise ValueError(f"Invalid simulator_host: {host_str!r}")
        else:
            port = default_port
        return host, port
    if ":" in cleaned:
        host, port_s = cleaned.rsplit(":", 1)
        host = host.strip()
        if not host:
            raise ValueError(f"Invalid simulator_host: {host_str!r}")
        port = _require_int(port_s, "port", 1, 65535)
        return host, port
    return cleaned, default_port


def _build_overwritten_data(enemy_id: str, mods: dict[str, float]) -> dict[str, Any]:
    level_type = _get_enemy_level_type(enemy_id)
    base = _BASE_ENEMY_STATS.get(level_type, _BASE_ENEMY_STATS["NORMAL"])

    hp_def = abs(mods["hp_mult"] - 1.0) > 1e-6
    atk_def = abs(mods["atk_mult"] - 1.0) > 1e-6
    def_def = abs(mods["def_mult"] - 1.0) > 1e-6
    ms_def = abs(mods["ms_mult"] - 1.0) > 1e-6

    return {
        "name": {"m_defined": False, "m_value": None},
        "description": {"m_defined": False, "m_value": None},
        "prefabKey": {"m_defined": False, "m_value": None},
        "attributes": {
            "maxHp": {
                "m_defined": hp_def,
                "m_value": int(round(base["maxHp"] * mods["hp_mult"])),
            },
            "atk": {
                "m_defined": atk_def,
                "m_value": int(round(base["atk"] * mods["atk_mult"])),
            },
            "def": {
                "m_defined": def_def,
                "m_value": int(round(base["def"] * mods["def_mult"])),
            },
            "moveSpeed": {
                "m_defined": ms_def,
                "m_value": round(base["moveSpeed"] * mods["ms_mult"], 4),
            },
        },
        "applyWay": {"m_defined": False, "m_value": "NONE"},
        "motion": {"m_defined": False, "m_value": "WALK"},
        "enemyTags": {"m_defined": False, "m_value": None},
        "notCountInTotal": {"m_defined": False, "m_value": False},
        "alias": {"m_defined": False, "m_value": None},
        "lifePointReduce": {"m_defined": False, "m_value": 1},
        "levelType": {"m_defined": False, "m_value": level_type},
        "rangeRadius": {"m_defined": False, "m_value": 0.0},
        "numOfExtraDrops": {"m_defined": False, "m_value": 0},
        "viewRadius": {"m_defined": False, "m_value": 0.0},
        "talentBlackboard": None,
        "skills": None,
        "spData": None,
    }


# ---------------------------------------------------------------------------
# Validation & Normalization (aklevel/v1)
# ---------------------------------------------------------------------------


def _is_allowed_probe_ip(addr_str: str) -> bool:
    if "%" in addr_str:
        return False
    ip = ipaddress.ip_address(addr_str)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    if ip.is_link_local or ip.is_multicast or ip.is_unspecified:
        return False
    return bool(ip.is_loopback or ip.is_private)


def _validate_level_key(level_key: Any) -> str:
    lkey = str(level_key or "").strip()
    if (
        not lkey
        or ".." in lkey
        or "\\" in lkey
        or not _LEVEL_KEY_RE.fullmatch(lkey)
    ):
        raise ValueError(f"Invalid level_key: {level_key!r}")
    return lkey


def _validate_aklevel_inner(data: dict[str, Any]) -> dict[str, Any]:
    """Validate and normalize an aklevel/v1 custom level definition."""
    if not isinstance(data, dict):
        raise ValueError("Level payload must be a JSON object")
    if str(data.get("schema") or "").strip() != "aklevel/v1":
        raise ValueError("Level schema must be 'aklevel/v1'")

    level_id = _validate_slug(data.get("id"), "level id")
    name = str(data.get("name") or "").strip()
    if not name:
        raise ValueError("name is required")
    description = str(data.get("description") or "").strip()[:1000]
    difficulty = str(data.get("difficulty") or "NORMAL").strip().upper() or "NORMAL"

    raw_tags = data.get("tags") or []
    if not isinstance(raw_tags, list):
        raise ValueError("tags must be a list")
    if len(raw_tags) > MAX_TAGS:
        raise ValueError(f"tags supports at most {MAX_TAGS} items")
    tags = [str(t).strip()[:40] for t in raw_tags if str(t or "").strip()]

    options = _normalize_options(data.get("options"))

    raw_tiles = data.get("tiles")
    if not isinstance(raw_tiles, list) or not raw_tiles:
        raise ValueError("tiles must be a non-empty 2D list of tile keys")

    rows = _require_int(data.get("rows", len(raw_tiles)), "rows", MIN_ROWS, MAX_ROWS)
    if len(raw_tiles) != rows:
        raise ValueError(f"tiles row count {len(raw_tiles)} does not match rows={rows}")

    cols_hint = data.get("cols")
    if cols_hint is None:
        cols_hint = len(raw_tiles[0]) if isinstance(raw_tiles[0], list) else 0
    cols = _require_int(cols_hint, "cols", MIN_COLS, MAX_COLS)

    norm_tiles: list[list[str]] = []
    for r, row in enumerate(raw_tiles):
        if not isinstance(row, list) or len(row) != cols:
            raise ValueError(f"tiles[{r}] must be a list of length cols={cols}")
        norm_row: list[str] = []
        for c, raw_key in enumerate(row):
            tile_key = str(raw_key or "").strip()
            if tile_key not in TILE_SPECS:
                raise ValueError(f"Invalid tile key {tile_key!r} at ({r}, {c})")
            norm_row.append(tile_key)
        norm_tiles.append(norm_row)

    raw_routes = data.get("routes")
    if not isinstance(raw_routes, list) or not raw_routes:
        raise ValueError("routes must be a non-empty list")
    if len(raw_routes) > MAX_ROUTES:
        raise ValueError(f"routes supports at most {MAX_ROUTES} items")

    norm_routes: list[dict[str, Any]] = []
    for idx, r_raw in enumerate(raw_routes):
        if not isinstance(r_raw, dict):
            raise ValueError(f"routes[{idx}] must be an object")
        motion = str(r_raw.get("motion_mode") or r_raw.get("motionMode") or "WALK").strip().upper()
        if motion not in VALID_MOTION_MODES:
            raise ValueError(f"routes[{idx}].motion_mode must be WALK or FLY, got {motion!r}")

        sr, sc = _extract_rc(r_raw.get("start"), f"routes[{idx}].start", rows, cols)
        er, ec = _extract_rc(r_raw.get("end"), f"routes[{idx}].end", rows, cols)

        raw_cps = r_raw.get("checkpoints") or []
        if not isinstance(raw_cps, list):
            raise ValueError(f"routes[{idx}].checkpoints must be a list")
        if len(raw_cps) > MAX_CHECKPOINTS_PER_ROUTE:
            raise ValueError(
                f"routes[{idx}].checkpoints supports at most {MAX_CHECKPOINTS_PER_ROUTE} items"
            )
        norm_cps: list[dict[str, Any]] = []
        for c_idx, cp_raw in enumerate(raw_cps):
            if not isinstance(cp_raw, dict):
                raise ValueError(f"routes[{idx}].checkpoints[{c_idx}] must be an object")
            cp_type = str(cp_raw.get("type") or "MOVE").strip().upper()
            if cp_type not in VALID_CHECKPOINT_TYPES:
                raise ValueError(
                    f"routes[{idx}].checkpoints[{c_idx}].type must be MOVE or WAIT_FOR_SECONDS, got {cp_type!r}"
                )
            cr, cc = _extract_rc(
                cp_raw if ("row" in cp_raw or "r" in cp_raw) else cp_raw.get("position"),
                f"routes[{idx}].checkpoints[{c_idx}]",
                rows,
                cols,
            )
            cp_time = _require_finite_float(cp_raw.get("time", 0.0), f"routes[{idx}].checkpoints[{c_idx}].time", 0.0, 3600.0)
            cp_reach = _require_finite_float(
                cp_raw.get("reach_distance", 0.1 if cp_type == "MOVE" else 0.0),
                f"routes[{idx}].checkpoints[{c_idx}].reach_distance",
                0.0,
                10.0,
            )
            norm_cps.append(
                {
                    "type": cp_type,
                    "row": cr,
                    "col": cc,
                    "time": cp_time,
                    "reach_distance": cp_reach,
                }
            )

        raw_offset = r_raw.get("spawn_offset") or {}
        if not isinstance(raw_offset, dict):
            raw_offset = {}
        spawn_offset = {
            "x": _require_finite_float(raw_offset.get("x", 0.0), f"routes[{idx}].spawn_offset.x", -5.0, 5.0),
            "y": _require_finite_float(raw_offset.get("y", 0.0), f"routes[{idx}].spawn_offset.y", -5.0, 5.0),
        }

        norm_routes.append(
            {
                "motion_mode": motion,
                "start": {"row": sr, "col": sc},
                "end": {"row": er, "col": ec},
                "checkpoints": norm_cps,
                "spawn_offset": spawn_offset,
                "visit_every_tile_center": bool(r_raw.get("visit_every_tile_center", False)),
            }
        )

    raw_spawns = data.get("spawns")
    if raw_spawns is None:
        raw_spawns = []
    if not isinstance(raw_spawns, list):
        raise ValueError("spawns must be a list")
    if len(raw_spawns) > MAX_SPAWNS:
        raise ValueError(f"spawns supports at most {MAX_SPAWNS} items")

    norm_spawns: list[dict[str, Any]] = []
    route_count = len(norm_routes)
    total_expanded = 0
    for idx, sp_raw in enumerate(raw_spawns):
        if not isinstance(sp_raw, dict):
            raise ValueError(f"spawns[{idx}] must be an object")
        raw_sp_id = str(sp_raw.get("id") or "").strip()
        sp_id = _validate_slug(raw_sp_id, f"spawns[{idx}].id") if raw_sp_id else f"sp_{idx + 1:02d}"
        wave = _require_int(sp_raw.get("wave", 0), f"spawns[{idx}].wave", 0, 99)
        enemy_id = str(sp_raw.get("enemy_id") or sp_raw.get("enemy") or "").strip()
        if not enemy_id or ".." in enemy_id or not _ENEMY_ID_RE.fullmatch(enemy_id):
            raise ValueError(f"Invalid spawns[{idx}].enemy_id: {enemy_id!r}")
        route_idx = _require_int(sp_raw.get("route_index", 0), f"spawns[{idx}].route_index", 0, route_count - 1)
        at = _require_finite_float(sp_raw.get("at", 0.0), f"spawns[{idx}].at", 0.0, 36000.0)
        count = _require_int(sp_raw.get("count", 1), f"spawns[{idx}].count", 1, 500)
        total_expanded += count
        if total_expanded > MAX_EXPANDED_SPAWNS:
            raise ValueError(f"Total expanded spawns exceed limit of {MAX_EXPANDED_SPAWNS}")
        interval = _require_finite_float(sp_raw.get("interval", 0.0), f"spawns[{idx}].interval", 0.0, 3600.0)
        mods = _normalize_mods(sp_raw.get("mods"))

        norm_spawns.append(
            {
                "id": sp_id,
                "wave": wave,
                "enemy_id": enemy_id,
                "route_index": route_idx,
                "at": at,
                "count": count,
                "interval": interval,
                "mods": mods,
            }
        )

    return {
        "schema": "aklevel/v1",
        "id": level_id,
        "name": name,
        "description": description,
        "difficulty": difficulty,
        "tags": tags,
        "options": options,
        "rows": rows,
        "cols": cols,
        "tiles": norm_tiles,
        "routes": norm_routes,
        "spawns": norm_spawns,
        "builtin": bool(data.get("builtin", False)),
        "updated_at": int(data.get("updated_at") or int(time.time())),
    }


def validate_aklevel(data: dict[str, Any]) -> dict[str, Any]:
    """Validate and normalize an aklevel/v1 custom level definition."""
    try:
        return _validate_aklevel_inner(data)
    except TypeError as exc:
        raise ValueError(f"Invalid level payload field type: {exc}") from exc


# ---------------------------------------------------------------------------
# Built-in Starter Levels
# ---------------------------------------------------------------------------

_BUILTIN_LEVELS_CACHE: dict[str, dict[str, Any]] | None = None


def _build_builtin_levels() -> dict[str, dict[str, Any]]:
    global _BUILTIN_LEVELS_CACHE
    if _BUILTIN_LEVELS_CACHE is not None:
        return _BUILTIN_LEVELS_CACHE

    # 1. rhodes_gauntlet_01 (6x9): 2 red gates, 1 blue gate, ground + highground lanes, 2 routes, 2 waves
    gauntlet_tiles = [
        ["tile_forbidden", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_forbidden"],
        ["tile_start", "tile_road", "tile_road", "tile_road", "tile_road", "tile_road", "tile_road", "tile_road", "tile_wall"],
        ["tile_forbidden", "tile_wall", "tile_wall", "tile_road", "tile_wall", "tile_wall", "tile_road", "tile_road", "tile_end"],
        ["tile_forbidden", "tile_wall", "tile_wall", "tile_road", "tile_wall", "tile_wall", "tile_road", "tile_wall", "tile_forbidden"],
        ["tile_start", "tile_road", "tile_road", "tile_road", "tile_road", "tile_road", "tile_road", "tile_wall", "tile_forbidden"],
        ["tile_forbidden", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_forbidden"],
    ]

    # 2. boss_arena_patriot (7x10): boss arena with highground islands, healing tile & Patriot wave
    patriot_tiles = [
        ["tile_forbidden", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_forbidden"],
        ["tile_start", "tile_road", "tile_road", "tile_road", "tile_road", "tile_road", "tile_road", "tile_road", "tile_road", "tile_wall"],
        ["tile_forbidden", "tile_road", "tile_wall", "tile_wall", "tile_road", "tile_wall", "tile_wall", "tile_road", "tile_road", "tile_wall"],
        ["tile_start", "tile_road", "tile_road", "tile_road", "tile_healing", "tile_road", "tile_road", "tile_road", "tile_road", "tile_end"],
        ["tile_forbidden", "tile_road", "tile_wall", "tile_wall", "tile_road", "tile_wall", "tile_wall", "tile_road", "tile_road", "tile_wall"],
        ["tile_forbidden", "tile_road", "tile_road", "tile_road", "tile_road", "tile_road", "tile_road", "tile_road", "tile_road", "tile_wall"],
        ["tile_forbidden", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_wall", "tile_forbidden"],
    ]

    raw_builtins = [
        {
            "schema": "aklevel/v1",
            "id": "rhodes_gauntlet_01",
            "name": "罗德岛战术试炼·初阶",
            "description": "双红门单蓝门标准 6×9 战术演习图，包含地面主干道与高台火力区。",
            "difficulty": "NORMAL",
            "tags": ["starter", "gauntlet"],
            "options": {
                **DEFAULT_LEVEL_OPTIONS,
                "characterLimit": 8,
                "maxLifePoint": 5,
                "initialCost": 15,
            },
            "rows": 6,
            "cols": 9,
            "tiles": gauntlet_tiles,
            "routes": [
                {
                    "motion_mode": "WALK",
                    "start": {"row": 1, "col": 0},
                    "end": {"row": 2, "col": 8},
                    "checkpoints": [
                        {"type": "MOVE", "row": 1, "col": 6, "time": 0.0, "reach_distance": 0.1},
                        {"type": "MOVE", "row": 2, "col": 6, "time": 0.0, "reach_distance": 0.1},
                    ],
                },
                {
                    "motion_mode": "WALK",
                    "start": {"row": 4, "col": 0},
                    "end": {"row": 2, "col": 8},
                    "checkpoints": [
                        {"type": "MOVE", "row": 4, "col": 6, "time": 0.0, "reach_distance": 0.1},
                        {"type": "MOVE", "row": 2, "col": 6, "time": 0.0, "reach_distance": 0.1},
                    ],
                },
            ],
            "spawns": [
                {
                    "id": "w1_slime",
                    "wave": 0,
                    "enemy_id": "enemy_1007_slime",
                    "route_index": 0,
                    "at": 2.0,
                    "count": 4,
                    "interval": 2.0,
                },
                {
                    "id": "w1_nsabr",
                    "wave": 0,
                    "enemy_id": "enemy_1002_nsabr",
                    "route_index": 1,
                    "at": 5.0,
                    "count": 3,
                    "interval": 3.0,
                },
                {
                    "id": "w2_gopro",
                    "wave": 1,
                    "enemy_id": "enemy_1000_gopro",
                    "route_index": 0,
                    "at": 18.0,
                    "count": 3,
                    "interval": 1.5,
                },
                {
                    "id": "w2_nsabr_vet",
                    "wave": 1,
                    "enemy_id": "enemy_1002_nsabr",
                    "route_index": 1,
                    "at": 22.0,
                    "count": 2,
                    "interval": 2.5,
                    "mods": {"hp_mult": 1.2, "atk_mult": 1.1, "def_mult": 1.0, "ms_mult": 1.0},
                },
            ],
            "builtin": True,
        },
        {
            "schema": "aklevel/v1",
            "id": "boss_arena_patriot",
            "name": "荒野死斗·铁血首领测试场",
            "description": "7×10 首领攻坚测试场，中央配置治疗地块与高台岛屿，次波爱国者登场。",
            "difficulty": "HARD",
            "tags": ["boss", "arena", "patriot"],
            "options": {
                **DEFAULT_LEVEL_OPTIONS,
                "characterLimit": 9,
                "maxLifePoint": 3,
                "initialCost": 25,
            },
            "rows": 7,
            "cols": 10,
            "tiles": patriot_tiles,
            "routes": [
                {
                    "motion_mode": "WALK",
                    "start": {"row": 3, "col": 0},
                    "end": {"row": 3, "col": 9},
                    "checkpoints": [
                        {"type": "WAIT_FOR_SECONDS", "row": 3, "col": 4, "time": 3.0, "reach_distance": 0.0},
                    ],
                },
                {
                    "motion_mode": "WALK",
                    "start": {"row": 1, "col": 0},
                    "end": {"row": 3, "col": 9},
                    "checkpoints": [
                        {"type": "MOVE", "row": 1, "col": 8, "time": 0.0, "reach_distance": 0.1},
                        {"type": "MOVE", "row": 3, "col": 8, "time": 0.0, "reach_distance": 0.1},
                    ],
                },
            ],
            "spawns": [
                {
                    "id": "p1_slime2",
                    "wave": 0,
                    "enemy_id": "enemy_1007_slime_2",
                    "route_index": 0,
                    "at": 2.0,
                    "count": 4,
                    "interval": 2.0,
                },
                {
                    "id": "p1_escort",
                    "wave": 0,
                    "enemy_id": "enemy_1002_nsabr",
                    "route_index": 1,
                    "at": 6.0,
                    "count": 2,
                    "interval": 3.0,
                },
                {
                    "id": "p2_patriot",
                    "wave": 1,
                    "enemy_id": "enemy_1506_patrt",
                    "route_index": 0,
                    "at": 16.0,
                    "count": 1,
                    "interval": 0.0,
                    "mods": {"hp_mult": 1.0, "atk_mult": 1.0, "def_mult": 1.0, "ms_mult": 1.0},
                },
                {
                    "id": "p2_slime2_flank",
                    "wave": 1,
                    "enemy_id": "enemy_1007_slime_2",
                    "route_index": 1,
                    "at": 20.0,
                    "count": 3,
                    "interval": 2.0,
                },
            ],
            "builtin": True,
        },
    ]

    _BUILTIN_LEVELS_CACHE = {lv["id"]: validate_aklevel(lv) for lv in raw_builtins}
    return _BUILTIN_LEVELS_CACHE


# ---------------------------------------------------------------------------
# Pure Format Converters
# ---------------------------------------------------------------------------


def compile_aklevel_to_official_leveldata(
    aklevel: dict[str, Any],
    level_id_override: str = "",
) -> dict[str, Any]:
    """Compile aklevel/v1 into official Torappu.LevelData JSON structure."""
    norm = validate_aklevel(aklevel)
    rows = norm["rows"]

    # Build deduplicated mapData.tiles & index matrix (map[0] = visual top row)
    tile_index_map: dict[str, int] = {}
    tiles_table: list[dict[str, Any]] = []
    map_grid: list[list[int]] = []
    for row in norm["tiles"]:
        map_row: list[int] = []
        for tile_key in row:
            if tile_key not in tile_index_map:
                height_type, buildable_type, passable_mask, _ = TILE_SPECS[tile_key]
                tile_index_map[tile_key] = len(tiles_table)
                tiles_table.append(
                    {
                        "tileKey": tile_key,
                        "heightType": height_type,
                        "buildableType": buildable_type,
                        "passableMask": passable_mask,
                        "playerSideMask": "ALL",
                        "blackboard": None,
                        "effects": None,
                    }
                )
            map_row.append(tile_index_map[tile_key])
        map_grid.append(map_row)

    # Convert routes with inverted bottom-up official Row: official_row = rows - 1 - r
    official_routes: list[dict[str, Any]] = []
    for route in norm["routes"]:
        official_routes.append(
            {
                "motionMode": route["motion_mode"],
                "startPosition": {
                    "row": rows - 1 - route["start"]["row"],
                    "col": route["start"]["col"],
                },
                "endPosition": {
                    "row": rows - 1 - route["end"]["row"],
                    "col": route["end"]["col"],
                },
                "spawnRandomRange": {"x": 0.0, "y": 0.0},
                "spawnOffset": {
                    "x": route["spawn_offset"]["x"],
                    "y": route["spawn_offset"]["y"],
                },
                "checkpoints": [
                    {
                        "type": cp["type"],
                        "time": cp["time"],
                        "position": {
                            "row": rows - 1 - cp["row"],
                            "col": cp["col"],
                        },
                        "reachOffset": {"x": 0.0, "y": 0.0},
                        "randomizeReachOffset": False,
                        "reachDistance": cp["reach_distance"],
                    }
                    for cp in route["checkpoints"]
                ],
                "allowDiagonalMove": True,
                "visitEveryTileCenter": route["visit_every_tile_center"],
                "visitEveryNodeCenter": False,
                "visitEveryCheckPoint": False,
            }
        )

    # Build enemyDbRefs (include overwrittenData whenever multipliers differ from 1.0)
    enemy_refs_by_id: dict[str, dict[str, Any]] = {}
    for sp in norm["spawns"]:
        eid = sp["enemy_id"]
        mods = sp["mods"]
        has_override = _has_non_default_mods(mods)
        if eid not in enemy_refs_by_id:
            enemy_refs_by_id[eid] = {
                "useDb": True,
                "id": eid,
                "level": 0,
                "overwrittenData": _build_overwritten_data(eid, mods) if has_override else None,
            }
        elif has_override and enemy_refs_by_id[eid]["overwrittenData"] is None:
            enemy_refs_by_id[eid]["overwrittenData"] = _build_overwritten_data(eid, mods)

    # Group spawns into waves -> fragments -> actions
    waves_map: dict[int, list[dict[str, Any]]] = {}
    for sp in norm["spawns"]:
        waves_map.setdefault(sp["wave"], []).append(sp)

    official_waves: list[dict[str, Any]] = []
    for wave_idx in sorted(waves_map.keys()):
        wave_spawns = sorted(waves_map[wave_idx], key=lambda s: (s["at"], s["id"]))
        actions = [
            {
                "actionType": "SPAWN",
                "managedByLight": False,
                "key": sp["enemy_id"],
                "count": sp["count"],
                "preDelay": sp["at"],
                "interval": sp["interval"],
                "routeIndex": sp["route_index"],
                "blockFragment": False,
                "autoPreviewRoute": False,
                "autoDisplayEnemyInfo": False,
                "isUnharmfulAndAlwaysCountAsKilled": False,
                "hiddenGroup": None,
                "randomSpawnGroupKey": None,
                "randomSpawnGroupPackKey": None,
                "randomType": "ALWAYS",
                "refreshType": "ALWAYS",
                "weight": 0,
                "dontBlockWave": False,
                "forceBlockWaveInBranch": False,
            }
            for sp in wave_spawns
        ]
        official_waves.append(
            {
                "preDelay": 0.0,
                "postDelay": 0.0,
                "maxTimeWaitingForNextWave": -1.0,
                "fragments": [
                    {
                        "preDelay": 0.0,
                        "actions": actions,
                        "name": f"wave_{wave_idx}_frag_0",
                    }
                ],
                "name": f"wave_{wave_idx}",
                "advancedWaveTag": None,
            }
        )

    level_id_val = str(level_id_override or "").strip() or f"custom/{norm['id']}"
    seed = int(hashlib.sha256(norm["id"].encode("utf-8")).hexdigest()[:8], 16) % 2147483647

    return {
        "options": deepcopy(norm["options"]),
        "levelId": level_id_val,
        "mapId": None,
        "bgmEvent": "",
        "environmentSe": "",
        "mapData": {
            "map": map_grid,
            "tiles": tiles_table,
            "blockEdges": [],
            "tags": [],
            "effects": [],
        },
        "routes": official_routes,
        "enemyDbRefs": list(enemy_refs_by_id.values()),
        "waves": official_waves,
        "predefines": {
            "characterInsts": [],
            "tokenInsts": [],
            "characterCards": [],
            "tokenCards": [],
        },
        "randomSeed": seed,
    }


def _import_official_leveldata_inner(
    raw_official: dict[str, Any],
    level_id: str | None = None,
    name: str | None = None,
) -> dict[str, Any]:
    if not isinstance(raw_official, dict):
        raise ValueError("Official level JSON must be an object")

    map_data = raw_official.get("mapData")
    if not isinstance(map_data, dict):
        raise ValueError("Official level JSON missing mapData object")

    raw_map = map_data.get("map")
    raw_tiles_table = map_data.get("tiles")
    if not isinstance(raw_map, list) or not raw_map or not isinstance(raw_tiles_table, list):
        raise ValueError("mapData must contain non-empty map and tiles lists")

    rows = _require_int(len(raw_map), "mapData.map rows", MIN_ROWS, MAX_ROWS)
    if not isinstance(raw_map[0], list):
        raise ValueError("mapData.map[0] must be a list")
    cols = _require_int(len(raw_map[0]), "mapData.map cols", MIN_COLS, MAX_COLS)

    tiles_grid: list[list[str]] = []
    for r, row in enumerate(raw_map):
        if not isinstance(row, list) or len(row) != cols:
            raise ValueError(f"mapData.map[{r}] has inconsistent column length")
        grid_row: list[str] = []
        for c, idx in enumerate(row):
            tile_idx = _require_int(idx, f"mapData.map[{r}][{c}]", -1, 10000)
            if 0 <= tile_idx < len(raw_tiles_table):
                tile_key = _map_official_tile_to_aklevel(raw_tiles_table[tile_idx])
            else:
                tile_key = "tile_forbidden"
            grid_row.append(tile_key)
        tiles_grid.append(grid_row)

    # Reverse routes: official bottom-up row -> visual top-down row (rows - 1 - r)
    raw_routes = raw_official.get("routes")
    if raw_routes is None:
        raw_routes = []
    if not isinstance(raw_routes, list):
        raise ValueError("Official level routes must be a list")
    if len(raw_routes) > MAX_ROUTES:
        raise ValueError(f"Official level routes exceed limit of {MAX_ROUTES}")

    ak_routes: list[dict[str, Any]] = []
    for r_idx, r_raw in enumerate(raw_routes):
        if not isinstance(r_raw, dict):
            continue
        start_pos = r_raw.get("startPosition") if isinstance(r_raw.get("startPosition"), dict) else {"row": 0, "col": 0}
        end_pos = r_raw.get("endPosition") if isinstance(r_raw.get("endPosition"), dict) else {"row": 0, "col": 0}
        s_row_raw = _require_int(start_pos.get("row", 0), f"routes[{r_idx}].startPosition.row", -1000, 1000)
        s_col_raw = _require_int(start_pos.get("col", 0), f"routes[{r_idx}].startPosition.col", -1000, 1000)
        e_row_raw = _require_int(end_pos.get("row", 0), f"routes[{r_idx}].endPosition.row", -1000, 1000)
        e_col_raw = _require_int(end_pos.get("col", 0), f"routes[{r_idx}].endPosition.col", -1000, 1000)
        s_row = max(0, min(rows - 1, rows - 1 - s_row_raw))
        s_col = max(0, min(cols - 1, s_col_raw))
        e_row = max(0, min(rows - 1, rows - 1 - e_row_raw))
        e_col = max(0, min(cols - 1, e_col_raw))

        raw_cps = r_raw.get("checkpoints")
        if raw_cps is None:
            raw_cps = []
        if not isinstance(raw_cps, list):
            raise ValueError(f"routes[{r_idx}].checkpoints must be a list")
        if len(raw_cps) > MAX_CHECKPOINTS_PER_ROUTE:
            raise ValueError(
                f"routes[{r_idx}].checkpoints exceed limit of {MAX_CHECKPOINTS_PER_ROUTE}"
            )

        cps: list[dict[str, Any]] = []
        for cp_idx, cp_raw in enumerate(raw_cps):
            if not isinstance(cp_raw, dict):
                continue
            cp_type = str(cp_raw.get("type") or "MOVE").upper()
            if cp_type not in VALID_CHECKPOINT_TYPES:
                continue
            cp_pos = cp_raw.get("position") if isinstance(cp_raw.get("position"), dict) else {"row": 0, "col": 0}
            cp_row_raw = _require_int(cp_pos.get("row", 0), f"routes[{r_idx}].checkpoints[{cp_idx}].row", -1000, 1000)
            cp_col_raw = _require_int(cp_pos.get("col", 0), f"routes[{r_idx}].checkpoints[{cp_idx}].col", -1000, 1000)
            cp_row = max(0, min(rows - 1, rows - 1 - cp_row_raw))
            cp_col = max(0, min(cols - 1, cp_col_raw))
            cps.append(
                {
                    "type": cp_type,
                    "row": cp_row,
                    "col": cp_col,
                    "time": _require_finite_float(cp_raw.get("time") or 0.0, f"routes[{r_idx}].checkpoints[{cp_idx}].time", 0.0, 3600.0),
                    "reach_distance": _require_finite_float(cp_raw.get("reachDistance") or 0.0, f"routes[{r_idx}].checkpoints[{cp_idx}].reachDistance", 0.0, 10.0),
                }
            )

        offset = r_raw.get("spawnOffset") if isinstance(r_raw.get("spawnOffset"), dict) else {}
        motion = str(r_raw.get("motionMode") or "WALK").upper()
        if motion not in VALID_MOTION_MODES:
            motion = "WALK"
        ak_routes.append(
            {
                "motion_mode": motion,
                "start": {"row": s_row, "col": s_col},
                "end": {"row": e_row, "col": e_col},
                "checkpoints": cps,
                "spawn_offset": {
                    "x": _require_finite_float(offset.get("x") or 0.0, f"routes[{r_idx}].spawnOffset.x", -5.0, 5.0),
                    "y": _require_finite_float(offset.get("y") or 0.0, f"routes[{r_idx}].spawnOffset.y", -5.0, 5.0),
                },
                "visit_every_tile_center": bool(r_raw.get("visitEveryTileCenter", False)),
            }
        )

    if not ak_routes:
        raise ValueError("Official level JSON contains no valid routes")

    # Extract SPAWN actions across waves/fragments
    raw_waves = raw_official.get("waves")
    if raw_waves is None:
        raw_waves = []
    if not isinstance(raw_waves, list):
        raise ValueError("Official level waves must be a list")

    ak_spawns: list[dict[str, Any]] = []
    sp_counter = 0
    total_expanded = 0
    for w_idx, wave in enumerate(raw_waves):
        if not isinstance(wave, dict):
            continue
        wave_delay = _require_finite_float(wave.get("preDelay") or 0.0, f"waves[{w_idx}].preDelay", 0.0, 36000.0)
        fragments = wave.get("fragments")
        if fragments is None:
            fragments = []
        if not isinstance(fragments, list):
            raise ValueError(f"waves[{w_idx}].fragments must be a list")
        for f_idx, frag in enumerate(fragments):
            if not isinstance(frag, dict):
                continue
            frag_delay = _require_finite_float(frag.get("preDelay") or 0.0, f"waves[{w_idx}].fragments[{f_idx}].preDelay", 0.0, 36000.0)
            actions = frag.get("actions")
            if actions is None:
                actions = []
            if not isinstance(actions, list):
                raise ValueError(f"waves[{w_idx}].fragments[{f_idx}].actions must be a list")
            for a_idx, act in enumerate(actions):
                if not isinstance(act, dict):
                    continue
                if str(act.get("actionType") or "").upper() != "SPAWN":
                    continue
                enemy_id = str(act.get("key") or "").strip()
                if not enemy_id:
                    continue
                route_index = max(
                    0,
                    min(
                        len(ak_routes) - 1,
                        _require_int(act.get("routeIndex") or 0, f"actions[{a_idx}].routeIndex", -100, 1000),
                    ),
                )
                count = _require_int(act.get("count") or 1, f"actions[{a_idx}].count", 1, 500)
                interval = _require_finite_float(act.get("interval") or 0.0, f"actions[{a_idx}].interval", 0.0, 3600.0)
                act_delay = _require_finite_float(act.get("preDelay") or 0.0, f"actions[{a_idx}].preDelay", 0.0, 36000.0)
                at = round(wave_delay + frag_delay + act_delay, 4)
                sp_counter += 1
                if sp_counter > MAX_SPAWNS:
                    raise ValueError(f"Official level spawns exceed limit of {MAX_SPAWNS}")
                total_expanded += count
                if total_expanded > MAX_EXPANDED_SPAWNS:
                    raise ValueError(f"Total expanded spawns exceed limit of {MAX_EXPANDED_SPAWNS}")
                ak_spawns.append(
                    {
                        "id": f"sp_{sp_counter:03d}",
                        "wave": w_idx,
                        "enemy_id": enemy_id,
                        "route_index": route_index,
                        "at": at,
                        "count": count,
                        "interval": interval,
                        "mods": dict(DEFAULT_SPAWN_MODS),
                    }
                )

    raw_lid = str(raw_official.get("levelId") or "").strip()
    derived_id = raw_lid.rsplit("/", 1)[-1] if raw_lid else "imported_official"
    final_id = _validate_slug(level_id, "level_id") if level_id else _sanitize_slug(derived_id, "imported_official")
    final_name = str(name or "").strip() or derived_id or final_id

    candidate = {
        "schema": "aklevel/v1",
        "id": final_id,
        "name": final_name,
        "description": f"Imported from official levelId={raw_lid}" if raw_lid else "Imported official level",
        "difficulty": "NORMAL",
        "tags": ["imported", "official"],
        "options": _normalize_options(raw_official.get("options")),
        "rows": rows,
        "cols": cols,
        "tiles": tiles_grid,
        "routes": ak_routes,
        "spawns": ak_spawns,
        "builtin": False,
    }
    return validate_aklevel(candidate)


def import_official_leveldata_to_aklevel(
    raw_official: dict[str, Any],
    level_id: str | None = None,
    name: str | None = None,
) -> dict[str, Any]:
    """Reverse-convert an official Torappu.LevelData JSON dict into aklevel/v1."""
    try:
        return _import_official_leveldata_inner(raw_official, level_id=level_id, name=name)
    except TypeError as exc:
        raise ValueError(f"Invalid official level payload field type: {exc}") from exc


def export_aklevel_to_arksim_v2(aklevel: dict[str, Any]) -> dict[str, Any]:
    """Clean-room export of aklevel/v1 strictly matching allowed arksim-v2 schema keys."""
    norm = validate_aklevel(aklevel)
    rows = norm["rows"]
    cols = norm["cols"]

    tile_rows: list[str] = [
        "".join(TILE_SPECS[tk][3] for tk in row)
        for row in norm["tiles"]
    ]

    exported_routes: list[dict[str, Any]] = [
        {
            "id": f"route_{idx}",
            "motion": route["motion_mode"],
            "start": {"r": route["start"]["row"], "c": route["start"]["col"]},
            "end": {"r": route["end"]["row"], "c": route["end"]["col"]},
            "checkpoints": [
                {
                    "type": cp["type"],
                    "r": cp["row"],
                    "c": cp["col"],
                    "time": cp["time"],
                }
                for cp in route["checkpoints"]
            ],
        }
        for idx, route in enumerate(norm["routes"])
    ]

    expanded_spawns: list[dict[str, Any]] = []
    for sp in norm["spawns"]:
        count = sp["count"]
        for i in range(count):
            expanded_spawns.append(
                {
                    "id": sp["id"] if count == 1 else f"{sp['id']}_{i + 1}",
                    "at": round(sp["at"] + i * sp["interval"], 3),
                    "enemy": sp["enemy_id"],
                    "route": sp["route_index"],
                }
            )
    expanded_spawns.sort(key=lambda item: (item["at"], item["route"], item["id"]))

    return {
        "v": 2,
        "id": norm["id"],
        "name": norm["name"],
        "meta": {
            "difficulty": norm["difficulty"],
            "tags": list(norm["tags"]),
            "note": norm["description"],
            "deployLimit": int(norm["options"]["characterLimit"]),
            "lifeLimit": int(norm["options"]["maxLifePoint"]),
        },
        "stage": {
            "rows": tile_rows,
            "rect": {"r0": 0, "r1": rows - 1, "c0": 0, "c1": cols - 1},
            "routes": exported_routes,
        },
        "spawns": expanded_spawns,
    }


def _import_arksim_v2_inner(
    raw_v2: dict[str, Any],
    level_id: str | None = None,
    name: str | None = None,
) -> dict[str, Any]:
    if not isinstance(raw_v2, dict):
        raise ValueError("arksim-v2 payload must be a JSON object")
    if _require_int(raw_v2.get("v"), "v", 2, 2) != 2:
        raise ValueError("arksim-v2 payload requires v == 2")

    stage = raw_v2.get("stage")
    if not isinstance(stage, dict):
        raise ValueError("arksim-v2 payload missing stage object")

    raw_rows = stage.get("rows")
    if not isinstance(raw_rows, list) or not raw_rows:
        raise ValueError("stage.rows must be a non-empty list of strings")

    rows = _require_int(len(raw_rows), "stage.rows count", MIN_ROWS, MAX_ROWS)
    if not isinstance(raw_rows[0], str):
        raise ValueError("stage.rows entries must be strings")
    cols = _require_int(len(raw_rows[0]), "stage.rows length", MIN_COLS, MAX_COLS)

    tiles_grid: list[list[str]] = []
    for r, row_str in enumerate(raw_rows):
        if not isinstance(row_str, str):
            raise ValueError(f"stage.rows[{r}] must be a string")
        if len(row_str) != cols:
            raise ValueError(f"stage.rows[{r}] length {len(row_str)} does not match cols={cols}")
        grid_row: list[str] = []
        for c, ch in enumerate(row_str):
            if ch not in ARKSIM_CHAR_TO_TILE:
                raise ValueError(f"Unsupported arksim-v2 tile char {ch!r} at ({r}, {c})")
            grid_row.append(ARKSIM_CHAR_TO_TILE[ch])
        tiles_grid.append(grid_row)

    raw_routes = stage.get("routes")
    if raw_routes is None:
        raw_routes = []
    if not isinstance(raw_routes, list):
        raise ValueError("stage.routes must be a list")
    if len(raw_routes) > MAX_ROUTES:
        raise ValueError(f"stage.routes supports at most {MAX_ROUTES} items")

    ak_routes: list[dict[str, Any]] = []
    for idx, r_raw in enumerate(raw_routes):
        if not isinstance(r_raw, dict):
            raise ValueError(f"stage.routes[{idx}] must be an object")
        sr, sc = _extract_rc(r_raw.get("start"), f"stage.routes[{idx}].start", rows, cols)
        er, ec = _extract_rc(r_raw.get("end"), f"stage.routes[{idx}].end", rows, cols)
        motion = str(r_raw.get("motion") or r_raw.get("motion_mode") or "WALK").strip().upper()
        if motion not in VALID_MOTION_MODES:
            motion = "WALK"
        raw_cps = r_raw.get("checkpoints")
        if raw_cps is None:
            raw_cps = []
        if not isinstance(raw_cps, list):
            raise ValueError(f"stage.routes[{idx}].checkpoints must be a list")
        if len(raw_cps) > MAX_CHECKPOINTS_PER_ROUTE:
            raise ValueError(
                f"stage.routes[{idx}].checkpoints supports at most {MAX_CHECKPOINTS_PER_ROUTE} items"
            )
        cps: list[dict[str, Any]] = []
        for c_idx, cp_raw in enumerate(raw_cps):
            if not isinstance(cp_raw, dict):
                continue
            cp_type = str(cp_raw.get("type") or "MOVE").strip().upper()
            if cp_type not in VALID_CHECKPOINT_TYPES:
                continue
            cr, cc = _extract_rc(
                cp_raw if ("r" in cp_raw or "row" in cp_raw) else cp_raw.get("position"),
                f"stage.routes[{idx}].checkpoints[{c_idx}]",
                rows,
                cols,
            )
            cps.append(
                {
                    "type": cp_type,
                    "row": cr,
                    "col": cc,
                    "time": _require_finite_float(cp_raw.get("time") or 0.0, f"stage.routes[{idx}].checkpoints[{c_idx}].time", 0.0, 3600.0),
                    "reach_distance": 0.1 if cp_type == "MOVE" else 0.0,
                }
            )
        ak_routes.append(
            {
                "motion_mode": motion,
                "start": {"row": sr, "col": sc},
                "end": {"row": er, "col": ec},
                "checkpoints": cps,
            }
        )

    if not ak_routes:
        raise ValueError("stage.routes must contain at least one route")

    meta = raw_v2.get("meta") if isinstance(raw_v2.get("meta"), dict) else {}
    raw_tags = meta.get("tags")
    if raw_tags is None:
        raw_tags = []
    if not isinstance(raw_tags, list):
        raise ValueError("meta.tags must be a list")
    if len(raw_tags) > MAX_TAGS:
        raise ValueError(f"meta.tags supports at most {MAX_TAGS} items")

    options = dict(DEFAULT_LEVEL_OPTIONS)
    if meta.get("deployLimit") is not None:
        options["characterLimit"] = _require_int(meta["deployLimit"], "meta.deployLimit", 0, 9999)
    if meta.get("lifeLimit") is not None:
        options["maxLifePoint"] = _require_int(meta["lifeLimit"], "meta.lifeLimit", 0, 9999)

    raw_spawns = raw_v2.get("spawns")
    if raw_spawns is None:
        raw_spawns = []
    if not isinstance(raw_spawns, list):
        raise ValueError("spawns must be a list")
    if len(raw_spawns) > MAX_SPAWNS:
        raise ValueError(f"spawns supports at most {MAX_SPAWNS} items")

    ak_spawns: list[dict[str, Any]] = []
    for idx, sp_raw in enumerate(raw_spawns):
        if not isinstance(sp_raw, dict):
            raise ValueError(f"spawns[{idx}] must be an object")
        sp_id_raw = str(sp_raw.get("id") or f"sp_{idx + 1:03d}").strip()
        sp_id = _sanitize_slug(sp_id_raw, f"sp_{idx + 1:03d}")
        enemy_id = str(sp_raw.get("enemy") or sp_raw.get("enemy_id") or "").strip()
        route_idx = _require_int(
            sp_raw.get("route", sp_raw.get("route_index", 0)),
            f"spawns[{idx}].route",
            0,
            len(ak_routes) - 1,
        )
        at = _require_finite_float(sp_raw.get("at", 0.0), f"spawns[{idx}].at", 0.0, 36000.0)
        ak_spawns.append(
            {
                "id": sp_id,
                "wave": 0,
                "enemy_id": enemy_id,
                "route_index": route_idx,
                "at": at,
                "count": 1,
                "interval": 0.0,
                "mods": dict(DEFAULT_SPAWN_MODS),
            }
        )

    fallback_id = str(raw_v2.get("id") or name or "imported_arksim")
    final_id = (
        _validate_slug(level_id, "level_id")
        if level_id
        else _sanitize_slug(fallback_id, "imported_arksim")
    )
    final_name = str(name or raw_v2.get("name") or final_id).strip() or final_id

    candidate = {
        "schema": "aklevel/v1",
        "id": final_id,
        "name": final_name,
        "description": str(meta.get("note") or "").strip(),
        "difficulty": str(meta.get("difficulty") or "NORMAL").strip().upper() or "NORMAL",
        "tags": list(raw_tags),
        "options": options,
        "rows": rows,
        "cols": cols,
        "tiles": tiles_grid,
        "routes": ak_routes,
        "spawns": ak_spawns,
        "builtin": False,
    }
    return validate_aklevel(candidate)


def import_arksim_v2_to_aklevel(
    raw_v2: dict[str, Any],
    level_id: str | None = None,
    name: str | None = None,
) -> dict[str, Any]:
    """Reverse-convert an arksim-v2 JSON object into aklevel/v1."""
    try:
        return _import_arksim_v2_inner(raw_v2, level_id=level_id, name=name)
    except TypeError as exc:
        raise ValueError(f"Invalid arksim-v2 payload field type: {exc}") from exc


# ---------------------------------------------------------------------------
# Enemy Search (Lazy offline-safe ENEMY_HANDBOOK_TABLE lookup)
# ---------------------------------------------------------------------------


def search_studio_enemies(
    q: str = "",
    level_type: str = "",
    limit: int = 60,
) -> dict[str, Any]:
    """Search ENEMY_HANDBOOK_TABLE lazily; returns empty result offline."""
    safe_limit = max(1, min(int(limit or 60), 200))
    q_norm = str(q or "").strip().lower()
    lt_norm = str(level_type or "").strip().upper()
    if lt_norm == "ALL":
        lt_norm = ""

    if ENEMY_HANDBOOK_TABLE not in const_json_loader:
        return {"ok": True, "total": 0, "enemies": []}

    try:
        eh = const_json_loader[ENEMY_HANDBOOK_TABLE]
        ed = eh["enemyData"]
    except Exception:
        return {"ok": True, "total": 0, "enemies": []}

    matches: list[tuple[int, dict[str, Any]]] = []
    for eid, raw in ed:
        entry = raw.copy() if hasattr(raw, "copy") else raw
        if not isinstance(entry, dict):
            continue
        lvl = str(entry.get("enemyLevel") or "NORMAL").upper()
        if lt_norm and lvl != lt_norm:
            continue
        name = str(entry.get("name") or eid)
        enemy_index = str(entry.get("enemyIndex") or "")
        desc = str(entry.get("description") or "")
        if q_norm:
            hay = f"{eid} {name} {enemy_index} {desc}".lower()
            if q_norm not in hay:
                continue
        sort_id = int(entry.get("sortId") or 999999)
        damage_type = entry.get("damageType") or []
        matches.append(
            (
                sort_id,
                {
                    "enemy_id": str(eid),
                    "name": name,
                    "enemy_index": enemy_index,
                    "level_type": lvl,
                    "damage_type": list(damage_type) if isinstance(damage_type, list) else [],
                    "description": desc,
                    "hide_in_handbook": bool(entry.get("hideInHandbook", False)),
                },
            )
        )

    matches.sort(key=lambda pair: (pair[0], pair[1]["enemy_id"]))
    items = [item for _, item in matches]
    return {"ok": True, "total": len(items), "enemies": items[:safe_limit]}


# ---------------------------------------------------------------------------
# Persistence & CRUD
# ---------------------------------------------------------------------------


def _level_file(level_id: str) -> Path:
    safe_id = _validate_slug(level_id, "level id")
    return STUDIO_LEVELS_DIR / f"{safe_id}.aklevel.json"


def _load_user_levels() -> list[dict[str, Any]]:
    customs: list[dict[str, Any]] = []
    if STUDIO_LEVELS_DIR.is_dir():
        for fp in sorted(STUDIO_LEVELS_DIR.glob("*.aklevel.json")):
            try:
                with open(fp, "r", encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict) and data.get("id") not in BUILTIN_LEVEL_IDS:
                    data["builtin"] = False
                    customs.append(data)
            except Exception:
                continue
    return customs


def list_levels() -> dict[str, Any]:
    """List built-in starter levels followed by user-saved custom levels."""
    builtins = [deepcopy(lv) for lv in _build_builtin_levels().values()]
    customs = _load_user_levels()
    return {"ok": True, "levels": builtins + customs}


def get_level(level_id: str) -> dict[str, Any]:
    """Fetch a single built-in or user custom level."""
    safe_id = _validate_slug(level_id, "level id")
    builtins = _build_builtin_levels()
    if safe_id in builtins:
        return deepcopy(builtins[safe_id])
    fp = _level_file(safe_id)
    if not fp.is_file():
        raise KeyError(f"Level not found: {safe_id}")
    try:
        with open(fp, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (json.JSONDecodeError, OSError) as exc:
        raise ValueError(f"Corrupt level JSON for {safe_id}: {exc}") from exc
    if not isinstance(data, dict):
        raise ValueError(f"Corrupt level payload for {safe_id}")
    data["builtin"] = False
    return data


def save_level(data: dict[str, Any]) -> dict[str, Any]:
    """Validate and persist a custom level (forbidding built-in overwrites)."""
    if not isinstance(data, dict):
        raise ValueError("Level payload must be a JSON object")
    raw_id = str(data.get("id") or "").strip()
    if raw_id:
        safe_check = _validate_slug(raw_id, "level id")
        if safe_check in BUILTIN_LEVEL_IDS:
            raise ValueError(f"Cannot overwrite built-in level: {safe_check}")

    payload = dict(data)
    payload.setdefault("schema", "aklevel/v1")
    normalized = validate_aklevel(payload)
    if normalized["id"] in BUILTIN_LEVEL_IDS:
        raise ValueError(f"Cannot overwrite built-in level: {normalized['id']}")

    normalized["builtin"] = False
    normalized["updated_at"] = int(time.time())
    _atomic_write_json(_level_file(normalized["id"]), normalized)
    return normalized


def delete_level(level_id: str) -> dict[str, Any]:
    """Delete a user custom level (rejecting built-in deletion)."""
    safe_id = _validate_slug(level_id, "level id")
    if safe_id in BUILTIN_LEVEL_IDS:
        raise ValueError(f"Cannot delete built-in level: {safe_id}")
    fp = _level_file(safe_id)
    if not fp.is_file():
        raise KeyError(f"Level not found: {safe_id}")
    fp.unlink(missing_ok=True)

    # Prune any carrier bindings pointing at the deleted level
    state = _load_runtime_state()
    bindings = state["bindings"]
    removed = [sid for sid, b in bindings.items() if b.get("custom_level_id") == safe_id]
    if removed:
        for sid in removed:
            bindings.pop(sid, None)
        state["revision"] += 1
        _atomic_write_json(LEVEL_RUNTIME_PATH, state)

    return {"ok": True, "deleted": safe_id}


# ---------------------------------------------------------------------------
# Runtime Carrier Bindings (persistent + per-player/run transient overrides)
# ---------------------------------------------------------------------------

_TRANSIENT_LEVEL_LOCK = threading.RLock()
_TRANSIENT_LEVEL_BINDINGS: dict[str, dict[str, Any]] = {}
_TRANSIENT_LEVEL_REVISION = 0


def _load_runtime_state() -> dict[str, Any]:
    path = Path(LEVEL_RUNTIME_PATH)
    if not path.is_file():
        return {"revision": 0, "bindings": {}}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict):
            bindings = data.get("bindings")
            return {
                "revision": int(data.get("revision") or 0),
                "bindings": dict(bindings) if isinstance(bindings, dict) else {},
            }
    except Exception:
        pass
    return {"revision": 0, "bindings": {}}


def _resolve_carrier_binding(
    level_id: str,
    stage_id: str = "",
    level_key: str = "",
) -> tuple[str, dict[str, Any]]:
    level = get_level(level_id)
    sid = str(stage_id or "").strip()
    lkey = str(level_key or "").strip()

    if not sid and not lkey:
        raise ValueError("Either stage_id or level_key is required")

    if sid:
        if ".." in sid or not _STAGE_ID_RE.fullmatch(sid):
            raise ValueError(f"Invalid stage_id: {stage_id!r}")
        if not lkey:
            resolved = _resolve_level_key_from_stage(sid)
            lkey = resolved if resolved else f"obt/main/level_{sid}"
    else:
        lkey = _validate_level_key(lkey)
        tail = lkey.rsplit("/", 1)[-1]
        derived = tail[6:] if tail.startswith("level_") and len(tail) > 6 else tail
        sid = _sanitize_slug(derived, "custom_carrier")

    lkey = _validate_level_key(lkey)
    binding = {
        "stage_id": sid,
        "level_key": lkey,
        "custom_level_id": level["id"],
        "custom_level_name": level["name"],
        "updated_at": int(time.time()),
    }
    return sid, binding


def set_transient_level_binding(
    scope_key: str,
    level_id: str,
    stage_id: str = "",
    level_key: str = "",
) -> dict[str, Any]:
    """Register an in-memory per-player/run custom level binding without mutating level_runtime.json."""
    global _TRANSIENT_LEVEL_REVISION
    scope = str(scope_key or "").strip()
    if not scope:
        raise ValueError("scope_key is required for transient level binding")
    sid, binding = _resolve_carrier_binding(level_id, stage_id=stage_id, level_key=level_key)
    if "::" in scope:
        pid, rid = scope.split("::", 1)
    else:
        pid, rid = scope, ""
    with _TRANSIENT_LEVEL_LOCK:
        _TRANSIENT_LEVEL_BINDINGS[scope] = {
            "scope_key": scope,
            "player_id": pid,
            "run_id": rid,
            "stage_id": sid,
            "binding": binding,
        }
        _TRANSIENT_LEVEL_REVISION += 1
        rev = int(_load_runtime_state()["revision"]) + _TRANSIENT_LEVEL_REVISION
    return {"ok": True, "transient": True, "scope_key": scope, "revision": rev, "binding": deepcopy(binding)}


def clear_transient_level_binding(
    scope_key: str | None = None,
    *,
    player_id: str | None = None,
) -> bool:
    """Remove transient per-player/run custom level bindings."""
    global _TRANSIENT_LEVEL_REVISION
    removed = False
    with _TRANSIENT_LEVEL_LOCK:
        if scope_key is not None:
            scope = str(scope_key or "").strip()
            if scope and scope in _TRANSIENT_LEVEL_BINDINGS:
                _TRANSIENT_LEVEL_BINDINGS.pop(scope, None)
                removed = True
        elif player_id is not None:
            pid = str(player_id or "").strip()
            keys = [
                k
                for k, v in _TRANSIENT_LEVEL_BINDINGS.items()
                if v.get("player_id") == pid or k == pid or k.startswith(f"{pid}::")
            ]
            for k in keys:
                _TRANSIENT_LEVEL_BINDINGS.pop(k, None)
                removed = True
        else:
            if _TRANSIENT_LEVEL_BINDINGS:
                _TRANSIENT_LEVEL_BINDINGS.clear()
                removed = True
        if removed:
            _TRANSIENT_LEVEL_REVISION += 1
    return removed


def bind_level_to_carrier(
    level_id: str,
    stage_id: str = "",
    level_key: str = "",
) -> dict[str, Any]:
    """Bind a custom or built-in level to a carrier stage_id / level_key."""
    sid, binding = _resolve_carrier_binding(level_id, stage_id=stage_id, level_key=level_key)
    state = _load_runtime_state()
    state["bindings"][sid] = binding
    state["revision"] += 1
    _atomic_write_json(LEVEL_RUNTIME_PATH, state)
    return {"ok": True, "revision": state["revision"], "binding": deepcopy(binding)}


def unbind_carrier(stage_id: str) -> dict[str, Any]:
    """Remove a carrier stage binding and increment runtime revision."""
    sid = str(stage_id or "").strip()
    if not sid or ".." in sid or not _STAGE_ID_RE.fullmatch(sid):
        raise ValueError(f"Invalid stage_id: {stage_id!r}")
    state = _load_runtime_state()
    if sid not in state["bindings"]:
        raise KeyError(f"Level binding not found for stage_id: {sid}")
    state["bindings"].pop(sid, None)
    state["revision"] += 1
    _atomic_write_json(LEVEL_RUNTIME_PATH, state)
    return {"ok": True, "deleted": sid, "revision": state["revision"]}


def list_level_bindings() -> dict[str, Any]:
    """List all active carrier level bindings ordered by stage_id."""
    state = _load_runtime_state()
    bindings = [deepcopy(state["bindings"][k]) for k in sorted(state["bindings"].keys())]
    return {"ok": True, "revision": state["revision"], "bindings": bindings}


def get_level_runtime_payload(
    player_id: str | None = None,
    run_id: str | None = None,
) -> dict[str, Any]:
    """Return runtime payload containing compiled official level_json per bound carrier."""
    state = _load_runtime_state()
    merged_bindings: dict[str, Any] = dict(state["bindings"])
    with _TRANSIENT_LEVEL_LOCK:
        extra_rev = _TRANSIENT_LEVEL_REVISION if _TRANSIENT_LEVEL_BINDINGS else 0
        for entry in _TRANSIENT_LEVEL_BINDINGS.values():
            if player_id and entry.get("player_id") != str(player_id):
                continue
            if run_id and entry.get("run_id") != str(run_id):
                continue
            b = entry.get("binding")
            sid = str(entry.get("stage_id") or "")
            if isinstance(b, dict) and sid:
                merged_bindings[sid] = deepcopy(b)
    out_bindings: list[dict[str, Any]] = []
    for sid in sorted(merged_bindings.keys()):
        entry = merged_bindings[sid]
        if not isinstance(entry, dict):
            continue
        custom_id = str(entry.get("custom_level_id") or "").strip()
        lkey = str(entry.get("level_key") or "").strip()
        try:
            lvl = get_level(custom_id)
        except (KeyError, ValueError):
            continue
        level_json = compile_aklevel_to_official_leveldata(lvl, level_id_override=lkey)
        out_bindings.append(
            {
                "stage_id": str(entry.get("stage_id") or sid),
                "level_key": lkey,
                "custom_level_id": lvl["id"],
                "custom_level_name": lvl["name"],
                "level_json": level_json,
            }
        )
    return {
        "ok": True,
        "revision": int(state["revision"]) + extra_rev,
        "bindings": out_bindings,
    }


# ---------------------------------------------------------------------------
# External Browser Simulator Bridge
# ---------------------------------------------------------------------------


def _load_simulator_config() -> dict[str, Any]:
    cfg = dict(DEFAULT_SIMULATOR_CONFIG)
    path = Path(SIMULATOR_CONFIG_PATH)
    if path.is_file():
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                if data.get("simulator_host") is not None:
                    stripped = _strip_host_scheme(str(data["simulator_host"]))
                    if stripped:
                        cfg["simulator_host"] = stripped
                if data.get("use_https") is not None:
                    cfg["use_https"] = bool(data["use_https"])
                if data.get("export_dir") is not None:
                    cfg["export_dir"] = str(data["export_dir"]).strip()
                if data.get("notes") is not None:
                    cfg["notes"] = str(data["notes"]).strip()[:500]
        except Exception:
            pass
    return cfg


def get_simulator_bridge_config() -> dict[str, Any]:
    """Return current external browser simulator bridge config."""
    cfg = _load_simulator_config()
    scheme = "https" if cfg["use_https"] else "http"
    return {
        "ok": True,
        "config": cfg,
        "simulator_url": f"{scheme}://{cfg['simulator_host']}",
    }


def _forbidden_simulator_export_roots() -> tuple[Path, ...]:
    candidates = [
        Path("save/sav"),
        Path("save/multi_sav"),
        Path("save/multi_extra_save"),
        Path("save/multi_replay"),
        Path("save/snapshots"),
        Path("save/slots"),
        Path("save/import_backups"),
        Path("save/sandbox_snapshots"),
        Path("save/studio/custom_levels"),
        Path("save/studio/roguelike_packs"),
        Path("save/studio/story_packs"),
        Path("save/studio/custom_chars"),
        Path("save/studio/battle_reports"),
        Path("save/studio/run_archives"),
        Path("conf"),
        Path("data"),
        Path("src"),
        Path(STUDIO_LEVELS_DIR),
    ]
    roots: list[Path] = []
    for p in candidates:
        try:
            roots.append(p.resolve())
        except OSError:
            continue
    return tuple(roots)


def _validate_simulator_export_dir(
    raw_dir: str,
    *,
    require_exists: bool = False,
) -> Path:
    export_dir_str = str(raw_dir or "").strip()
    if not export_dir_str:
        raise ValueError("Simulator export_dir is not configured")
    if "\x00" in export_dir_str:
        raise ValueError("Simulator export_dir contains invalid null byte")

    raw_path = Path(export_dir_str)
    if raw_path.is_symlink():
        raise ValueError(f"Simulator export_dir cannot be a symlink: {export_dir_str}")

    approved_root = Path(SIMULATOR_EXPORT_ROOT).resolve()
    resolved_dir = raw_path.resolve()

    if not resolved_dir.is_relative_to(approved_root):
        raise ValueError(
            f"Simulator export_dir must reside inside approved simulator root ({approved_root}): {export_dir_str}"
        )

    for forbidden in _forbidden_simulator_export_roots():
        if forbidden == approved_root:
            continue
        if resolved_dir == forbidden or resolved_dir.is_relative_to(forbidden):
            raise ValueError(
                f"Simulator export_dir cannot target protected save/config directory: {export_dir_str}"
            )
    studio_parent = Path("save/studio").resolve()
    if resolved_dir == studio_parent and approved_root != studio_parent:
        raise ValueError(
            f"Simulator export_dir cannot target protected studio root directory: {export_dir_str}"
        )

    if require_exists:
        if not resolved_dir.exists() or not resolved_dir.is_dir():
            raise ValueError(
                f"Simulator export_dir does not exist or is not a directory: {export_dir_str}"
            )
    elif resolved_dir.exists() and not resolved_dir.is_dir():
        raise ValueError(f"Simulator export_dir is not a directory: {export_dir_str}")

    return resolved_dir


def _is_existing_arksim_v2_for_level(target: Path, safe_id: str) -> bool:
    try:
        with open(target, "r", encoding="utf-8") as f:
            existing = json.load(f)
    except Exception:
        return False
    return (
        isinstance(existing, dict)
        and existing.get("v") == 2
        and isinstance(existing.get("stage"), dict)
        and str(existing.get("id") or "") == safe_id
    )


def update_simulator_bridge_config(patch: dict[str, Any]) -> dict[str, Any]:
    """Update external browser simulator bridge config, stripping URL schemes."""
    if not isinstance(patch, dict):
        raise ValueError("Config patch must be a JSON object")
    cfg = _load_simulator_config()
    if "simulator_host" in patch and patch["simulator_host"] is not None:
        cleaned = _strip_host_scheme(str(patch["simulator_host"]))
        if not cleaned:
            raise ValueError("simulator_host cannot be empty")
        _parse_host_port(cleaned, bool(patch.get("use_https", cfg["use_https"])))
        cfg["simulator_host"] = cleaned
    if "use_https" in patch and patch["use_https"] is not None:
        cfg["use_https"] = bool(patch["use_https"])
    if "export_dir" in patch and patch["export_dir"] is not None:
        export_dir_val = str(patch["export_dir"]).strip()
        if export_dir_val:
            resolved_dir = _validate_simulator_export_dir(export_dir_val, require_exists=False)
            cfg["export_dir"] = str(resolved_dir)
        else:
            cfg["export_dir"] = ""
    if "notes" in patch and patch["notes"] is not None:
        cfg["notes"] = str(patch["notes"]).strip()[:500]

    _atomic_write_json(SIMULATOR_CONFIG_PATH, cfg)
    scheme = "https" if cfg["use_https"] else "http"
    return {
        "ok": True,
        "config": cfg,
        "simulator_url": f"{scheme}://{cfg['simulator_host']}",
    }


def probe_simulator_bridge(
    simulator_host: str | None = None,
    use_https: bool | None = None,
    overall_timeout: float = 3.0,
) -> dict[str, Any]:
    """Probe the external browser simulator TCP endpoint within a bounded overall timeout."""
    cfg = _load_simulator_config()
    raw_host = cfg["simulator_host"] if simulator_host is None else str(simulator_host)
    https_flag = cfg["use_https"] if use_https is None else bool(use_https)
    host, port = _parse_host_port(raw_host, https_flag)

    t0 = time.perf_counter()
    deadline = t0 + max(0.2, float(overall_timeout))
    try:
        addr_infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return {
            "ok": True,
            "reachable": False,
            "host": host,
            "port": port,
            "latency_ms": latency_ms,
            "detail": str(exc),
        }

    if not addr_infos:
        raise ValueError(f"Could not resolve simulator host: {host}")

    for _, _, _, _, sockaddr in addr_infos:
        ip_str = str(sockaddr[0])
        try:
            allowed = _is_allowed_probe_ip(ip_str)
        except ValueError as exc:
            raise ValueError(f"Simulator probe target IP is invalid: {ip_str}") from exc
        if not allowed:
            raise ValueError(
                f"Simulator probe target IP is blocked by SSRF guard: {ip_str}"
            )

    last_exc: OSError | None = None
    for family, socktype, proto, _, sockaddr in addr_infos:
        remaining = deadline - time.perf_counter()
        if remaining <= 0:
            last_exc = TimeoutError("Simulator probe exceeded overall timeout")
            break
        sock = socket.socket(family, socktype, proto)
        sock.settimeout(min(1.5, remaining))
        try:
            sock.connect(sockaddr)
            latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
            return {
                "ok": True,
                "reachable": True,
                "host": host,
                "port": port,
                "latency_ms": latency_ms,
                "detail": f"TCP connected to {host}:{port}",
            }
        except OSError as exc:
            last_exc = exc
        finally:
            sock.close()

    latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return {
        "ok": True,
        "reachable": False,
        "host": host,
        "port": port,
        "latency_ms": latency_ms,
        "detail": str(last_exc) if last_exc is not None else "Connection failed",
    }


def export_level_to_simulator_dir(
    level_id: str,
    export_dir: str | None = None,
    *,
    overwrite: bool = False,
) -> dict[str, Any]:
    """Export a level as arksim-v2 JSON into an approved simulator export_dir."""
    level = get_level(level_id)
    safe_id = _validate_slug(level["id"], "level id")
    cfg = _load_simulator_config()
    raw_dir = cfg.get("export_dir") if export_dir is None else export_dir
    resolved_dir = _validate_simulator_export_dir(str(raw_dir or ""), require_exists=True)

    target = resolved_dir / f"{safe_id}.json"
    if target.is_symlink():
        raise ValueError(f"Refusing to write to symlink target: {target}")
    resolved_target = target.resolve()
    if resolved_target.parent != resolved_dir:
        raise ValueError(f"Export target escapes export_dir: {resolved_target}")
    if target.exists():
        if not target.is_file():
            raise ValueError(f"Export target exists and is not a regular file: {target.name}")
        if not overwrite and not _is_existing_arksim_v2_for_level(target, safe_id):
            raise ValueError(
                f"Refusing to overwrite unrelated existing file '{target.name}' (pass overwrite=true to force)"
            )

    data = export_aklevel_to_arksim_v2(level)
    _atomic_write_json(target, data)
    return {
        "ok": True,
        "written_path": str(target),
        "data": data,
    }
