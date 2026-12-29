"""Operator stat/skill modding sandbox, battle replay helpers, topology & LAN info."""

from __future__ import annotations

import importlib
import ipaddress
import math
from pathlib import Path
import socket
from typing import Any

from ..const.filepath import (
    CHARACTER_TABLE,
    CONFIG_JSON,
    MOD_DIRPATH,
    MOD_WINDOWS_DIRPATH,
    RES_EXCEL_DIRPATH,
    RLV2_DATA,
    STAGE_TABLE,
)
from ..util.battle_replay_manager import (
    BattleReplayManager,
    DBBattleReplayManager,
)
from ..util.const_json_loader import const_json_loader
from ..util.db_manager import get_db_conn_or_pool
from ..util.helper import (
    decode_battle_replay,
    encode_battle_replay,
    is_char_id,
)
from ..util.player_data import PlayerData
from .rlv2_gm import _atomic_write_json

OPERATOR_MODS_PATH = Path("save/operator_mods.json")
SKILL_TABLE = RES_EXCEL_DIRPATH + "skill_table.json"

MOD_DEFAULTS: dict[str, Any] = {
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

FUN_MOD_PRESETS: dict[str, dict[str, Any]] = {
    "super_3x": {
        "id": "super_3x",
        "name": "超大杯 3x",
        "hp_mult": 3.0,
        "atk_mult": 3.0,
        "def_mult": 2.5,
        "res_add": 20.0,
        "sp_cost_mult": 0.5,
    },
    "zero_cost_fast": {
        "id": "zero_cost_fast",
        "name": "0 费瞬发战神",
        "cost_delta": -99,
        "respawn_mult": 0.1,
        "init_sp_add": 99,
        "sp_cost_mult": 0.25,
    },
    "wall_99": {
        "id": "wall_99",
        "name": "99 阻挡叹息之墙",
        "hp_mult": 10.0,
        "def_mult": 5.0,
        "res_add": 60.0,
        "block_add": 96,
    },
    "turbo_aspd": {
        "id": "turbo_aspd",
        "name": "鬼畜高攻速",
        "atk_speed_add": 300.0,
        "atk_mult": 1.5,
        "sp_cost_mult": 0.4,
    },
}

_RARITY_ORDER: dict[str, int] = {
    "TIER_6": 6,
    "TIER_5": 5,
    "TIER_4": 4,
    "TIER_3": 3,
    "TIER_2": 2,
    "TIER_1": 1,
}

_TOPOLOGY_MODULES: tuple[tuple[str, str, str], ...] = (
    ("rogue_1", "openbachelors.bp.r1_official_topology", "R1_OFFICIAL_ZONES"),
    ("rogue_2", "openbachelors.bp.r2_official_topology", "R2_OFFICIAL_ZONES"),
    ("rogue_3", "openbachelors.bp.r3_official_topology", "R3_OFFICIAL_ZONES"),
    ("rogue_4", "openbachelors.bp.r4_official_topology", "R4_OFFICIAL_ZONES"),
    ("rogue_6", "openbachelors.bp.r6_official_topology", "R6_OFFICIAL_ZONES"),
)

_OFFICIAL_ZIP_NOTE = (
    "R1~R4 与 R6 官方抓包拓扑不包含在本仓库中；"
    "如需官方拓扑，请从 Release 附件下载并覆盖 "
    "src/openbachelors/bp/r{1,2,3,4,6}_official_topology.py，"
    "未填充时自动回退至基于 data/rlv2_data.json 的程序化生成。"
)


# ---------------------------------------------------------------------------
# Operator Mod Store & Math
# ---------------------------------------------------------------------------


def _clamp_float(key: str, value: Any, lo: float, hi: float) -> float:
    if isinstance(value, bool):
        raise ValueError(f"Invalid float for {key}: {value!r}")
    num = float(value)
    if not math.isfinite(num):
        raise ValueError(f"Non-finite value for {key}: {value!r}")
    return round(max(lo, min(hi, num)), 4)


def _clamp_int(key: str, value: Any, lo: int, hi: int) -> int:
    if isinstance(value, bool):
        raise ValueError(f"Invalid int for {key}: {value!r}")
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(f"Non-finite value for {key}: {value!r}")
        num = int(round(value))
    else:
        num = int(value)
    return max(lo, min(hi, num))


def clamp_mod_entry(raw: dict[str, Any]) -> dict[str, Any]:
    """Build a normalized, safely clamped mod entry dictionary."""
    if not isinstance(raw, dict):
        raise ValueError("Mod entry must be a JSON object")

    result = dict(MOD_DEFAULTS)
    if "enabled" in raw and raw["enabled"] is not None:
        result["enabled"] = bool(raw["enabled"])

    for key, (lo, hi) in _FLOAT_CLAMPS.items():
        if key in raw and raw[key] is not None:
            result[key] = _clamp_float(key, raw[key], lo, hi)

    for key, (lo, hi) in _INT_CLAMPS.items():
        if key in raw and raw[key] is not None:
            result[key] = _clamp_int(key, raw[key], lo, hi)

    if "note" in raw and raw["note"] is not None:
        result["note"] = str(raw["note"])[:500]

    return result


def list_fun_presets() -> list[dict[str, Any]]:
    return [dict(preset) for preset in FUN_MOD_PRESETS.values()]


def load_operator_mods() -> dict[str, Any]:
    path = Path(OPERATOR_MODS_PATH)
    if not path.is_file():
        return {"revision": 0, "mods": {}}
    import json

    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict):
        return {"revision": 0, "mods": {}}
    raw_mods = data.get("mods")
    mods = raw_mods if isinstance(raw_mods, dict) else {}
    return {
        "revision": int(data.get("revision") or 0),
        "mods": mods,
    }


def save_operator_mods(store: dict[str, Any]) -> None:
    _atomic_write_json(OPERATOR_MODS_PATH, store)


def extract_base_stats(char_obj: dict[str, Any]) -> dict[str, Any]:
    phases = char_obj.get("phases") or []
    data: dict[str, Any] = {}
    if phases:
        kfs = phases[-1].get("attributesKeyFrames") or []
        if kfs and isinstance(kfs[-1], dict):
            data = kfs[-1].get("data") or {}

    return {
        "maxHp": int(data.get("maxHp", 0)),
        "atk": int(data.get("atk", 0)),
        "def": int(data.get("def", 0)),
        "magicResistance": float(data.get("magicResistance", 0.0)),
        "cost": int(data.get("cost", 0)),
        "blockCnt": int(data.get("blockCnt", 0)),
        "baseAttackTime": float(data.get("baseAttackTime", 1.0)),
        "respawnTime": int(data.get("respawnTime", 0)),
    }


def extract_char_skills(char_obj: dict[str, Any]) -> list[dict[str, Any]]:
    if SKILL_TABLE not in const_json_loader:
        return []
    st = const_json_loader[SKILL_TABLE]
    skills: list[dict[str, Any]] = []
    for skill_ref in char_obj.get("skills") or []:
        if not isinstance(skill_ref, dict):
            continue
        skill_id = skill_ref.get("skillId")
        if not skill_id or skill_id not in st:
            continue
        sk_obj = st[skill_id].copy()
        levels = sk_obj.get("levels") or []
        max_lvl = levels[-1] if levels and isinstance(levels[-1], dict) else {}
        sp_data = max_lvl.get("spData") or {}
        skills.append(
            {
                "skillId": str(skill_id),
                "name": str(max_lvl.get("name") or skill_id),
                "spCost": int(sp_data.get("spCost", 0)),
                "initSp": int(sp_data.get("initSp", 0)),
                "duration": float(max_lvl.get("duration", 0.0)),
            }
        )
    return skills


def compute_effective_stats(
    base_stats: dict[str, Any], mod: dict[str, Any] | None
) -> dict[str, Any]:
    base_bat = float(base_stats["baseAttackTime"])
    if not mod or not mod.get("enabled", True):
        eff = dict(base_stats)
        eff["effectiveAttackInterval"] = round(base_bat, 3)
        return eff

    atk_speed_add = float(mod.get("atk_speed_add", 0.0))
    eff_interval = round(base_bat / max(0.1, (100.0 + atk_speed_add) / 100.0), 3)
    res_raw = float(base_stats["magicResistance"]) + float(mod.get("res_add", 0.0))

    return {
        "maxHp": max(1, int(round(base_stats["maxHp"] * float(mod.get("hp_mult", 1.0))))),
        "atk": max(0, int(round(base_stats["atk"] * float(mod.get("atk_mult", 1.0))))),
        "def": max(0, int(round(base_stats["def"] * float(mod.get("def_mult", 1.0))))),
        "magicResistance": round(max(0.0, min(100.0, res_raw)), 2),
        "cost": max(0, int(base_stats["cost"]) + int(mod.get("cost_delta", 0))),
        "blockCnt": max(0, int(base_stats["blockCnt"]) + int(mod.get("block_add", 0))),
        "baseAttackTime": base_bat,
        "respawnTime": max(
            1, int(round(base_stats["respawnTime"] * float(mod.get("respawn_mult", 1.0))))
        ),
        "effectiveAttackInterval": eff_interval,
    }


def _scan_ab_packs() -> list[dict[str, Any]]:
    packs: list[dict[str, Any]] = []
    for scope, dirpath in (
        ("android", Path(MOD_DIRPATH)),
        ("windows", Path(MOD_WINDOWS_DIRPATH)),
    ):
        if not dirpath.is_dir():
            continue
        for fp in sorted(dirpath.rglob("*.dat")):
            if fp.is_file():
                packs.append(
                    {
                        "scope": scope,
                        "filename": fp.relative_to(dirpath).as_posix(),
                        "size_bytes": fp.stat().st_size,
                    }
                )
    return packs


def search_mod_operators(q: str = "", limit: int = 40) -> dict[str, Any]:
    ct = const_json_loader[CHARACTER_TABLE]
    store = load_operator_mods()
    mods = store["mods"]
    q_norm = q.strip().lower()

    matched: list[tuple[tuple[int, int, str], str]] = []
    for cid, entry in ct:
        if not is_char_id(cid):
            continue
        name = str(entry.get("name") or "")
        appellation = str(entry.get("appellation") or "")
        rarity = str(entry.get("rarity") or "")
        if q_norm:
            if (
                q_norm not in cid.lower()
                and q_norm not in name.lower()
                and q_norm not in appellation.lower()
            ):
                continue
        exact_rank = (
            0
            if q_norm and q_norm in (cid.lower(), name.lower(), appellation.lower())
            else 1
        )
        matched.append(((exact_rank, -_RARITY_ORDER.get(rarity, 0), cid), cid))

    matched.sort(key=lambda item: item[0])
    total = len(matched)

    operators: list[dict[str, Any]] = []
    for _, cid in matched[:limit]:
        char_obj = ct[cid].copy()
        base_stats = extract_base_stats(char_obj)
        mod_entry = clamp_mod_entry(mods[cid]) if cid in mods else None
        operators.append(
            {
                "char_id": cid,
                "name": str(char_obj.get("name") or cid),
                "appellation": str(char_obj.get("appellation") or ""),
                "rarity": str(char_obj.get("rarity") or ""),
                "profession": str(char_obj.get("profession") or ""),
                "base_stats": base_stats,
                "effective_stats": compute_effective_stats(base_stats, mod_entry),
                "skills": extract_char_skills(char_obj),
                "mod": mod_entry,
            }
        )

    return {
        "ok": True,
        "total": total,
        "presets": list_fun_presets(),
        "operators": operators,
    }


def get_active_mods() -> dict[str, Any]:
    ct = const_json_loader[CHARACTER_TABLE]
    cfg = const_json_loader[CONFIG_JSON].copy()
    store = load_operator_mods()
    mods = store["mods"]

    entries: list[dict[str, Any]] = []
    for cid, raw_mod in mods.items():
        if not isinstance(raw_mod, dict):
            continue
        mod_entry = clamp_mod_entry(raw_mod)
        if cid in ct:
            char_obj = ct[cid].copy()
            name = str(char_obj.get("name") or cid)
            base_stats = extract_base_stats(char_obj)
            eff_stats = compute_effective_stats(base_stats, mod_entry)
        else:
            name = cid
            base_stats = None
            eff_stats = None
        entries.append(
            {
                "char_id": cid,
                "name": name,
                "mod": mod_entry,
                "base_stats": base_stats,
                "effective_stats": eff_stats,
            }
        )

    return {
        "ok": True,
        "revision": store["revision"],
        "count": len(mods),
        "mods": mods,
        "entries": entries,
        "mod_loader_enabled": bool(cfg.get("mod", False)),
        "ab_packs": _scan_ab_packs(),
    }


def upsert_operator_mod(
    char_id: str,
    preset: str | None = None,
    overrides: dict[str, Any] | None = None,
) -> dict[str, Any]:
    ct = const_json_loader[CHARACTER_TABLE]
    if not is_char_id(char_id) or char_id not in ct:
        raise ValueError(f"Invalid operator char_id: {char_id}")

    merged = dict(MOD_DEFAULTS)
    if preset is not None and preset != "":
        if preset not in FUN_MOD_PRESETS:
            raise ValueError(f"Unknown preset: {preset}")
        preset_data = FUN_MOD_PRESETS[preset]
        for key in MOD_DEFAULTS:
            if key in preset_data:
                merged[key] = preset_data[key]

    if overrides:
        for key, val in overrides.items():
            if key in MOD_DEFAULTS and val is not None:
                merged[key] = val

    mod_entry = clamp_mod_entry(merged)
    store = load_operator_mods()
    store["mods"][char_id] = mod_entry
    store["revision"] = int(store.get("revision", 0)) + 1
    save_operator_mods(store)

    char_obj = ct[char_id].copy()
    base_stats = extract_base_stats(char_obj)
    return {
        "ok": True,
        "revision": store["revision"],
        "char_id": char_id,
        "mod": mod_entry,
        "base_stats": base_stats,
        "effective_stats": compute_effective_stats(base_stats, mod_entry),
    }


def delete_operator_mod(char_id: str) -> dict[str, Any]:
    store = load_operator_mods()
    if char_id not in store["mods"]:
        raise KeyError(f"No active mod for char_id: {char_id}")
    del store["mods"][char_id]
    store["revision"] = int(store.get("revision", 0)) + 1
    save_operator_mods(store)
    return {
        "ok": True,
        "revision": store["revision"],
        "deleted": char_id,
        "count": len(store["mods"]),
    }


def reset_all_operator_mods() -> dict[str, Any]:
    store = load_operator_mods()
    store["mods"] = {}
    store["revision"] = int(store.get("revision", 0)) + 1
    save_operator_mods(store)
    return {
        "ok": True,
        "revision": store["revision"],
        "count": 0,
    }


def import_operator_mods(
    mods_payload: dict[str, dict[str, Any]],
    replace: bool = False,
    allow_empty: bool = False,
) -> dict[str, Any]:
    ct = const_json_loader[CHARACTER_TABLE]
    validated: dict[str, dict[str, Any]] = {}
    skipped: list[str] = []

    for cid, raw_mod in mods_payload.items():
        if not is_char_id(cid) or cid not in ct or not isinstance(raw_mod, dict):
            skipped.append(str(cid))
            continue
        try:
            validated[cid] = clamp_mod_entry(raw_mod)
        except ValueError:
            skipped.append(str(cid))

    if replace:
        if skipped:
            preview = ", ".join(skipped[:5])
            raise ValueError(
                f"Replacement import rejected because {len(skipped)} entries were invalid/skipped ({preview}); existing mods were preserved"
            )
        if not validated and not allow_empty:
            raise ValueError(
                "Replacement import rejected because no valid operator mods were provided (set allow_empty=true to clear all mods)"
            )

    store = load_operator_mods()
    if replace:
        store["mods"] = validated
    else:
        store["mods"].update(validated)
    store["revision"] = int(store.get("revision", 0)) + 1
    save_operator_mods(store)

    return {
        "ok": True,
        "revision": store["revision"],
        "imported": len(validated),
        "skipped": skipped,
        "count": len(store["mods"]),
    }


def set_mod_loader_enabled(enabled: bool) -> dict[str, Any]:
    cfg = const_json_loader[CONFIG_JSON].copy()
    cfg["mod"] = bool(enabled)
    _atomic_write_json(CONFIG_JSON, cfg)
    const_json_loader[CONFIG_JSON].load_json_obj()
    return {"ok": True, "mod_loader_enabled": bool(enabled)}


# ---------------------------------------------------------------------------
# Battle Replay Manager
# ---------------------------------------------------------------------------


def validate_stage_id(stage_id: str) -> str:
    sid = stage_id.strip() if isinstance(stage_id, str) else ""
    if not sid or "\x00" in sid or "/" in sid or "\\" in sid or ".." in sid:
        raise ValueError(f"Invalid stage_id: {stage_id!r}")
    return sid


def _safe_replay_path(manager: BattleReplayManager, stage_id: str) -> Path:
    base_dir = Path(manager.dirpath).resolve()
    target = Path(manager.get_battle_replay_filepath(stage_id)).resolve()
    if not target.is_relative_to(base_dir):
        raise ValueError(f"Replay path escapes replay directory: {stage_id!r}")
    return target


async def list_player_replays(player_id: str, pd: PlayerData) -> dict[str, Any]:
    stages = const_json_loader[STAGE_TABLE]["stages"]
    raw_ids = await pd.battle_replay_manager.get_battle_replay_lst()
    manager = pd.battle_replay_manager
    is_file_mgr = isinstance(manager, BattleReplayManager)

    replays: list[dict[str, Any]] = []
    for sid in sorted(set(raw_ids)):
        stage_info = stages[sid] if sid in stages else None
        item: dict[str, Any] = {
            "stage_id": sid,
            "code": str(stage_info.get("code") or "") if stage_info else "",
            "name": str(stage_info.get("name") or sid) if stage_info else sid,
            "size_bytes": None,
            "updated_at": None,
        }
        if is_file_mgr:
            try:
                fp = _safe_replay_path(manager, sid)
                if fp.is_file():
                    st = fp.stat()
                    item["size_bytes"] = st.st_size
                    item["updated_at"] = int(st.st_mtime)
            except ValueError:
                continue
        replays.append(item)

    return {"ok": True, "player_id": player_id, "replays": replays}


async def get_player_replay(
    player_id: str, pd: PlayerData, stage_id: str
) -> dict[str, Any]:
    sid = validate_stage_id(stage_id)
    manager = pd.battle_replay_manager

    if isinstance(manager, BattleReplayManager):
        fp = _safe_replay_path(manager, sid)
        if not fp.is_file():
            raise FileNotFoundError(f"Replay not found: {sid}")

    try:
        encoded = await manager.load_battle_replay(sid)
    except TypeError as exc:
        raise FileNotFoundError(f"Replay not found: {sid}") from exc

    try:
        decoded = decode_battle_replay(encoded)
    except Exception as exc:
        raise ValueError(f"Failed to decode replay for {sid}: {exc}") from exc

    return {
        "ok": True,
        "player_id": player_id,
        "stage_id": sid,
        "encoded": encoded,
        "decoded": decoded,
    }


async def save_player_replay(
    player_id: str,
    pd: PlayerData,
    stage_id: str,
    encoded: str | None = None,
    decoded: dict[str, Any] | None = None,
) -> dict[str, Any]:
    sid = validate_stage_id(stage_id)
    if decoded is not None:
        raw = encode_battle_replay(decoded)
    elif encoded is not None:
        try:
            parsed = decode_battle_replay(encoded)
        except Exception as exc:
            raise ValueError(f"Invalid encoded battle replay: {exc}") from exc
        if not isinstance(parsed, dict):
            raise ValueError("Decoded battle replay must be a JSON object")
        raw = encoded
    else:
        raise ValueError("Either 'encoded' or 'decoded' must be provided")

    manager = pd.battle_replay_manager
    if isinstance(manager, BattleReplayManager):
        _safe_replay_path(manager, sid)

    await manager.save_battle_replay(sid, raw)
    stages = pd["dungeon"]["stages"]
    if sid in stages:
        stages[sid]["hasBattleReplay"] = 1
    await pd.save()

    return {"ok": True, "player_id": player_id, "stage_id": sid}


async def delete_player_replay(
    player_id: str, pd: PlayerData, stage_id: str
) -> dict[str, Any]:
    sid = validate_stage_id(stage_id)
    manager = pd.battle_replay_manager

    if isinstance(manager, BattleReplayManager):
        fp = _safe_replay_path(manager, sid)
        if not fp.is_file():
            raise FileNotFoundError(f"Replay not found: {sid}")
        fp.unlink()
    elif isinstance(manager, DBBattleReplayManager):
        pool = get_db_conn_or_pool()
        async with pool.connection() as conn:
            async with conn.cursor() as cur:
                await cur.execute(
                    "DELETE FROM battle_replay WHERE username = %s AND stage_id = %s",
                    (manager.username, sid),
                )
                deleted_rows = cur.rowcount
                await conn.commit()
        if not deleted_rows:
            raise FileNotFoundError(f"Replay not found: {sid}")
    else:
        raise NotImplementedError("Unsupported replay manager backend")

    stages = pd["dungeon"]["stages"]
    if sid in stages:
        stages[sid]["hasBattleReplay"] = 0
    await pd.save()

    return {"ok": True, "deleted": sid}


# ---------------------------------------------------------------------------
# Topology Status & LAN Info
# ---------------------------------------------------------------------------


def get_rlv2_topology_status() -> dict[str, Any]:
    rlv2_data = const_json_loader[RLV2_DATA].copy() if RLV2_DATA in const_json_loader else {}
    stage_floor = rlv2_data.get("stage_floor") or {}
    init_buff_lst = rlv2_data.get("init_buff_lst") or {}
    difficulty_buff_lst = rlv2_data.get("difficulty_buff_lst") or {}

    themes: list[dict[str, Any]] = []
    for theme, module_name, attr_name in _TOPOLOGY_MODULES:
        try:
            mod = importlib.import_module(module_name)
            zones_obj = getattr(mod, attr_name, {})
        except Exception:
            zones_obj = {}
        zone_count = len(zones_obj) if isinstance(zones_obj, dict) else 0
        themes.append(
            {
                "theme": theme,
                "zones": zone_count,
                "source": "official" if zone_count > 0 else "procedural",
            }
        )

    themes.append(
        {
            "theme": "rogue_5",
            "zones": 0,
            "source": "procedural",
        }
    )
    themes.sort(key=lambda t: t["theme"])

    return {
        "ok": True,
        "themes": themes,
        "rlv2_data_summary": {
            "stage_floor_count": len(stage_floor),
            "init_buff_themes": sorted(init_buff_lst.keys()),
            "difficulty_buff_themes": sorted(difficulty_buff_lst.keys()),
        },
        "official_zip_note": _OFFICIAL_ZIP_NOTE,
    }


def _discover_lan_ipv4() -> list[str]:
    candidates: set[str] = set()
    hostname = socket.gethostname()

    try:
        for info in socket.getaddrinfo(hostname, None, family=socket.AF_INET):
            ip_str = info[4][0]
            if ip_str:
                candidates.add(ip_str)
    except OSError:
        pass

    try:
        for ip_str in socket.gethostbyname_ex(hostname)[2]:
            if ip_str:
                candidates.add(ip_str)
    except OSError:
        pass

    valid: list[tuple[int, str]] = []
    for ip_str in candidates:
        try:
            addr = ipaddress.IPv4Address(ip_str)
        except ipaddress.AddressValueError:
            continue
        if addr.is_loopback or addr.is_unspecified:
            continue
        rank = 0 if addr.is_private and not addr.is_link_local else 1
        valid.append((rank, ip_str))

    valid.sort()
    return [ip_str for _, ip_str in valid]


def get_network_lan_info() -> dict[str, Any]:
    cfg = const_json_loader[CONFIG_JSON].copy()
    game_host = str(cfg.get("host", "127.0.0.1"))
    game_port = int(cfg.get("port", 8443))
    admin_host = str(cfg.get("admin_host", "127.0.0.1"))
    admin_port = int(cfg.get("admin_port", 8444))
    return {
        "ok": True,
        "game_host": game_host,
        "game_port": game_port,
        "admin_host": admin_host,
        "admin_port": admin_port,
        "lan_enabled": game_host == "0.0.0.0",
        "lan_ips": _discover_lan_ipv4(),
    }
