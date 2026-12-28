"""Roguelike SL save/restore snapshots and auto-SL hook for bp_rlv2."""

from __future__ import annotations

from copy import deepcopy
import json
import os
from pathlib import Path
import re
import time
from typing import Any
from uuid import uuid4

SNAPSHOTS_ROOT = Path("save/rlv2_snapshots")
MAX_AUTO_SNAPSHOTS_PER_PLAYER = 15


def _safe_segment(value: str, fallback: str = "default") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", (value or "").strip())
    cleaned = cleaned.strip(".")
    if not cleaned or cleaned in (".", ".."):
        return fallback
    return cleaned[:80]


def infer_player_id(player_data: Any) -> str:
    """Infer player folder/username from a PlayerData instance."""
    sav_delta = getattr(player_data, "sav_delta_json", None)
    if sav_delta is not None:
        username = getattr(sav_delta, "username", None)
        if isinstance(username, str) and username:
            return username
        path = getattr(sav_delta, "path", None)
        if isinstance(path, (str, Path)) and str(path):
            p = Path(path)
            parent_name = p.parent.name
            if parent_name and parent_name.lower() not in ("sav", "."):
                return parent_name
    return "default"


def is_rlv2_active(current: Any) -> bool:
    if not isinstance(current, dict):
        return False
    game = current.get("game")
    player = current.get("player")
    if not isinstance(game, dict) or not isinstance(player, dict):
        return False
    theme = game.get("theme")
    state = player.get("state")
    return bool(theme) and state not in (None, "NONE", "")


def _extract_snapshot_meta(
    snap_id: str,
    player_id: str,
    name: str,
    auto: bool,
    reason: str,
    created_at: int,
    current: dict[str, Any],
) -> dict[str, Any]:
    game = current.get("game") or {}
    player = current.get("player") or {}
    prop = player.get("property") or {}
    hp = prop.get("hp") or {}
    pop = prop.get("population") or {}
    cursor = player.get("cursor") or {}
    inv = current.get("inventory") or {}
    troop = current.get("troop") or {}

    pop_max = int(pop.get("max") or 0)
    pop_cost = int(pop.get("cost") or 0)
    relics = inv.get("relic") or {}
    chars = troop.get("chars") or {}

    return {
        "id": snap_id,
        "player_id": player_id,
        "name": name,
        "auto": bool(auto),
        "reason": reason,
        "theme": str(game.get("theme") or ""),
        "mode": str(game.get("mode") or ""),
        "mode_grade": int(game.get("modeGrade") or 0),
        "zone": int(cursor.get("zone") or 0),
        "gold": int(prop.get("gold") or 0),
        "hope": max(0, pop_max - pop_cost),
        "hp_current": int(hp.get("current") or 0),
        "hp_max": int(hp.get("max") or 0),
        "shield": int(prop.get("shield") or 0),
        "relic_count": len(relics) if isinstance(relics, dict) else 0,
        "char_count": len(chars) if isinstance(chars, dict) else 0,
        "created_at": created_at,
    }


def _player_snap_dir(player_id: str) -> Path:
    return SNAPSHOTS_ROOT / _safe_segment(player_id)


def _atomic_write_json(
    path: Path,
    data: dict[str, Any],
    *,
    allow_nan: bool = True,
) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(f".{uuid4().hex[:8]}.tmp")
    try:
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, allow_nan=allow_nan)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp_path, path)
    except BaseException:
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _prune_auto_snapshots(snap_dir: Path) -> None:
    if not snap_dir.is_dir():
        return
    auto_entries: list[tuple[int, str, Path]] = []
    for p in snap_dir.glob("*.json"):
        try:
            with open(p, "r", encoding="utf-8") as f:
                data = json.load(f)
            if data.get("auto"):
                auto_entries.append((int(data.get("created_at") or 0), p.name, p))
        except Exception:
            continue
    auto_entries.sort(key=lambda x: (x[0], x[1]), reverse=True)
    for _, _, old_path in auto_entries[MAX_AUTO_SNAPSHOTS_PER_PLAYER:]:
        try:
            old_path.unlink(missing_ok=True)
        except Exception:
            pass


def _sync_overlay_dict_contents(target_overlay: Any, new_dict: dict[str, Any]) -> None:
    """Recursively synchronize an OverlayJson mapping to match new_dict exactly.

    Removes stale keys from both the current overlay view and its underlying
    const_json_like base (so subsequent build_delta_response() never resurrects
    keys that were deleted and recreated).
    """
    current_view = target_overlay.copy()
    if not isinstance(current_view, dict):
        current_view = {}

    base_keys: set[str] = set()
    base_obj = getattr(target_overlay, "const_json_like", None)
    if base_obj is not None:
        try:
            base_copy = base_obj.copy()
            if isinstance(base_copy, dict):
                base_keys = set(base_copy.keys())
        except Exception:
            pass

    all_existing_keys = set(current_view.keys()) | base_keys

    # Delete keys that should no longer exist
    for stale_key in all_existing_keys:
        if stale_key not in new_dict:
            if stale_key in target_overlay:
                del target_overlay[stale_key]

    # Set / recurse on keys present in new_dict
    for key, new_val in new_dict.items():
        if isinstance(new_val, dict):
            old_val = current_view.get(key)
            if key in target_overlay and isinstance(old_val, dict):
                _sync_overlay_dict_contents(target_overlay[key], new_val)
            else:
                # Re-creating a dict key that might also exist in base_obj:
                # set to empty dict first if needed, then sync recursively so
                # base subkeys absent from new_val are explicitly deleted.
                target_overlay[key] = {}
                _sync_overlay_dict_contents(target_overlay[key], new_val)
        else:
            # Primitive or list: copy lists to avoid shared references
            val_to_write = deepcopy(new_val) if isinstance(new_val, list) else new_val
            if key not in current_view or current_view.get(key) != val_to_write:
                target_overlay[key] = val_to_write


def replace_overlay_dict(parent_overlay: Any, key: str, new_dict: dict[str, Any]) -> None:
    """Replace parent_overlay[key] atomically with new_dict (no leftover merged keys)."""
    if key in parent_overlay:
        existing = parent_overlay[key]
        if hasattr(existing, "const_json_like") and hasattr(existing, "delta_json"):
            _sync_overlay_dict_contents(existing, new_dict)
            return
    parent_overlay[key] = {}
    _sync_overlay_dict_contents(parent_overlay[key], new_dict)


def save_snapshot(
    player_id: str,
    player_data: Any,
    name: str = "",
    auto: bool = False,
    reason: str = "manual",
) -> dict[str, Any]:
    current = player_data["rlv2"]["current"].copy()
    if not is_rlv2_active(current):
        raise ValueError("No active roguelike run to snapshot")

    now_ms = int(time.time() * 1000)
    now_sec = now_ms // 1000
    prefix = "auto" if auto else "snap"
    snap_id = f"{prefix}_{now_ms}_{uuid4().hex[:6]}"

    clean_name = (name or "").strip()
    if not clean_name:
        zone = (current.get("player") or {}).get("cursor", {}).get("zone", 0)
        theme = (current.get("game") or {}).get("theme", "rlv2")
        clean_name = f"Auto [{reason}] {theme} Z{zone}" if auto else f"{theme} Z{zone}"

    meta = _extract_snapshot_meta(
        snap_id=snap_id,
        player_id=player_id,
        name=clean_name,
        auto=auto,
        reason=reason,
        created_at=now_sec,
        current=current,
    )
    payload = {**meta, "rlv2_current": current}

    snap_dir = _player_snap_dir(player_id)
    _atomic_write_json(snap_dir / f"{snap_id}.json", payload)

    if auto:
        _prune_auto_snapshots(snap_dir)

    return meta


def maybe_auto_snapshot(player_data: Any, reason: str) -> dict[str, Any] | None:
    """Synchronous, fast, non-throwing auto-SL hook called by bp_rlv2._maybe_auto_sl."""
    try:
        current = player_data["rlv2"]["current"].copy()
        if not is_rlv2_active(current):
            return None
        pid = infer_player_id(player_data)
        return save_snapshot(
            player_id=pid,
            player_data=player_data,
            name=f"Auto: {reason}",
            auto=True,
            reason=reason,
        )
    except Exception:
        return None


def list_snapshots(player_id: str) -> list[dict[str, Any]]:
    snap_dir = _player_snap_dir(player_id)
    if not snap_dir.is_dir():
        return []

    items: list[dict[str, Any]] = []
    for p in snap_dir.glob("*.json"):
        try:
            with open(p, "r", encoding="utf-8") as f:
                data = json.load(f)
            if not isinstance(data, dict) or "rlv2_current" not in data:
                continue
            items.append(
                {
                    "id": str(data.get("id") or p.stem),
                    "player_id": str(data.get("player_id") or player_id),
                    "name": str(data.get("name") or p.stem),
                    "auto": bool(data.get("auto", False)),
                    "reason": str(data.get("reason") or "manual"),
                    "theme": str(data.get("theme") or ""),
                    "mode": str(data.get("mode") or ""),
                    "mode_grade": int(data.get("mode_grade") or 0),
                    "zone": int(data.get("zone") or 0),
                    "gold": int(data.get("gold") or 0),
                    "hope": int(data.get("hope") or 0),
                    "hp_current": int(data.get("hp_current") or 0),
                    "hp_max": int(data.get("hp_max") or 0),
                    "shield": int(data.get("shield") or 0),
                    "relic_count": int(data.get("relic_count") or 0),
                    "char_count": int(data.get("char_count") or 0),
                    "created_at": int(data.get("created_at") or 0),
                }
            )
        except Exception:
            continue

    items.sort(key=lambda x: (x["created_at"], x["id"]), reverse=True)
    return items


def _resolve_snapshot_path(player_id: str, snap_id: str) -> Path:
    safe_id = _safe_segment(snap_id, fallback="")
    if not safe_id or safe_id != snap_id:
        raise ValueError("Invalid snapshot id")
    return _player_snap_dir(player_id) / f"{safe_id}.json"


def restore_snapshot(player_id: str, snap_id: str, player_data: Any) -> dict[str, Any]:
    path = _resolve_snapshot_path(player_id, snap_id)
    if not path.is_file():
        raise FileNotFoundError(f"Snapshot '{snap_id}' not found")

    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)

    snap_current = data.get("rlv2_current")
    if not isinstance(snap_current, dict):
        raise ValueError("Snapshot payload is corrupted")

    replace_overlay_dict(player_data["rlv2"], "current", deepcopy(snap_current))
    return {
        "id": str(data.get("id") or snap_id),
        "name": str(data.get("name") or snap_id),
        "theme": str(data.get("theme") or ""),
        "zone": int(data.get("zone") or 0),
        "gold": int(data.get("gold") or 0),
        "hope": int(data.get("hope") or 0),
        "relic_count": int(data.get("relic_count") or 0),
        "char_count": int(data.get("char_count") or 0),
    }


def delete_snapshot(player_id: str, snap_id: str) -> bool:
    path = _resolve_snapshot_path(player_id, snap_id)
    if not path.is_file():
        return False
    path.unlink(missing_ok=True)
    return True
