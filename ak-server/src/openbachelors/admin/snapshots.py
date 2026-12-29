"""Roguelike SL save/restore snapshots and auto-SL hook for bp_rlv2."""

from __future__ import annotations

from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import re
import time
from typing import Any
from uuid import uuid4

from ..util.save_lock import player_save_lock

SNAPSHOTS_ROOT = Path("save/rlv2_snapshots")
MAX_AUTO_SNAPSHOTS_PER_PLAYER = 15
TREE_HEAD_FILENAME = "_tree_head.json"
_TREE_HEAD_FOLDED = TREE_HEAD_FILENAME.casefold()


def _safe_segment(value: str, fallback: str = "default") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]", "_", (value or "").strip())
    cleaned = cleaned.strip(".")
    if not cleaned or cleaned in (".", ".."):
        return fallback
    return cleaned[:80]


def player_storage_segment(player_id: str) -> str:
    """Collision-resistant, case-safe directory name for a canonical player ID.

    Prevents lossy collisions (e.g. '.foo' vs 'foo', 'a%20b' vs 'a_20b', or
    case variants on Windows) and rejects empty or dot-segment identifiers.
    """
    if not isinstance(player_id, str) or not player_id or not player_id.strip() or "\x00" in player_id:
        raise ValueError(f"Invalid player_id: {player_id!r}")
    stripped = player_id.strip()
    if stripped in (".", "..") or all(ch == "." for ch in stripped):
        raise ValueError(f"Invalid player_id: {player_id!r}")
    digest = hashlib.sha256(player_id.encode("utf-8")).hexdigest()[:16]
    prefix = re.sub(r"[^A-Za-z0-9_-]", "_", player_id).strip("_")[:40] or "p"
    return f"{prefix}__{digest}"


def resolve_player_storage_dir(root: Path, player_id: str) -> Path:
    seg = player_storage_segment(player_id)
    root_resolved = root.resolve()
    candidate = (root_resolved / seg).resolve()
    if candidate.parent != root_resolved:
        raise ValueError(f"Player storage path escapes root: {player_id!r}")
    return root / seg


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


def _compute_run_seed_pos_stage(
    current: dict[str, Any],
) -> tuple[str, str, dict[str, int] | None, str]:
    """Extract (run_id, seed, node_pos, stage_id) from an rlv2.current dict."""
    game = current.get("game") or {}
    if not isinstance(game, dict):
        game = {}
    player = current.get("player") or {}
    if not isinstance(player, dict):
        player = {}
    cursor = player.get("cursor") or {}
    if not isinstance(cursor, dict):
        cursor = {}

    explicit_run_id = str(game.get("_studio_run_id") or "").strip()
    theme = str(game.get("theme") or "")
    raw_start = game.get("start")
    start_str = "" if raw_start is None else str(raw_start)
    raw_seed = game.get("_studio_seed")
    if raw_seed in (None, ""):
        raw_seed = game.get("seed")
    seed = "" if raw_seed in (None, "") else str(raw_seed)
    run_id = explicit_run_id if explicit_run_id else f"{theme}:{start_str}:{seed}"

    pos_raw = cursor.get("position")
    node_pos: dict[str, int] | None = None
    if isinstance(pos_raw, dict) and "x" in pos_raw and "y" in pos_raw:
        try:
            node_pos = {"x": int(pos_raw["x"]), "y": int(pos_raw["y"])}
        except (TypeError, ValueError):
            node_pos = None

    stage_id = ""
    if node_pos is not None:
        map_obj = current.get("map")
        zones = map_obj.get("zones") if isinstance(map_obj, dict) else None
        if isinstance(zones, dict):
            zone_val = cursor.get("zone")
            zone_obj = zones.get(str(zone_val)) if zone_val is not None else None
            if not isinstance(zone_obj, dict) and zone_val is not None:
                zone_obj = zones.get(zone_val)
            if isinstance(zone_obj, dict):
                nodes_map = zone_obj.get("nodes")
                if isinstance(nodes_map, dict):
                    nx, ny = node_pos["x"], node_pos["y"]
                    node_key = f"{ny}" if nx == 0 else f"{nx}0{ny}"
                    node_obj = nodes_map.get(node_key)
                    if not isinstance(node_obj, dict):
                        for cand in nodes_map.values():
                            if not isinstance(cand, dict):
                                continue
                            cpos = cand.get("pos")
                            if (
                                isinstance(cpos, dict)
                                and cpos.get("x") == nx
                                and cpos.get("y") == ny
                            ):
                                node_obj = cand
                                break
                    if isinstance(node_obj, dict):
                        stage_id = str(node_obj.get("stage") or "")

    return run_id, seed, node_pos, stage_id


def _extract_snapshot_meta(
    snap_id: str,
    player_id: str,
    name: str,
    auto: bool,
    reason: str,
    created_at: int,
    current: dict[str, Any],
    *,
    parent_id: str | None = None,
    branch_label: str = "",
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
    run_id, seed, node_pos, stage_id = _compute_run_seed_pos_stage(current)
    clean_parent = str(parent_id).strip() if isinstance(parent_id, str) and parent_id.strip() else None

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
        "parent_id": clean_parent,
        "branch_label": str(branch_label or "").strip()[:80],
        "node_pos": node_pos,
        "stage_id": stage_id,
        "seed": seed,
        "run_id": run_id,
    }


def _meta_from_snapshot_data(
    data: dict[str, Any],
    fallback_id: str,
    player_id: str,
) -> dict[str, Any]:
    current = data.get("rlv2_current")
    derived_run_id = ""
    derived_seed = ""
    derived_pos: dict[str, int] | None = None
    derived_stage = ""
    if isinstance(current, dict):
        derived_run_id, derived_seed, derived_pos, derived_stage = _compute_run_seed_pos_stage(current)

    raw_parent = data.get("parent_id")
    parent_id = str(raw_parent).strip() if isinstance(raw_parent, str) and raw_parent.strip() else None

    raw_pos = data.get("node_pos")
    node_pos: dict[str, int] | None = None
    if isinstance(raw_pos, dict) and "x" in raw_pos and "y" in raw_pos:
        try:
            node_pos = {"x": int(raw_pos["x"]), "y": int(raw_pos["y"])}
        except (TypeError, ValueError):
            node_pos = derived_pos
    elif "node_pos" not in data:
        node_pos = derived_pos

    return {
        "id": str(data.get("id") or fallback_id),
        "player_id": str(data.get("player_id") or player_id),
        "name": str(data.get("name") or fallback_id),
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
        "parent_id": parent_id,
        "branch_label": str(data.get("branch_label") or ""),
        "node_pos": node_pos,
        "stage_id": str(data.get("stage_id") if "stage_id" in data else derived_stage),
        "seed": str(data.get("seed") if "seed" in data else derived_seed),
        "run_id": str(data.get("run_id") or derived_run_id),
    }


def _player_snap_dir(player_id: str) -> Path:
    return resolve_player_storage_dir(SNAPSHOTS_ROOT, player_id)


def _tree_head_path(player_id: str) -> Path:
    return _player_snap_dir(player_id) / TREE_HEAD_FILENAME


def _load_tree_head_from_dir(snap_dir: Path) -> dict[str, Any]:
    path = snap_dir / TREE_HEAD_FILENAME
    if not path.is_file():
        return {"head_id": None, "run_id": ""}
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict):
            raw_head = data.get("head_id")
            head_id = str(raw_head).strip() if isinstance(raw_head, str) and raw_head.strip() else None
            return {"head_id": head_id, "run_id": str(data.get("run_id") or "")}
    except Exception:
        pass
    return {"head_id": None, "run_id": ""}


def _load_tree_head(player_id: str) -> dict[str, Any]:
    return _load_tree_head_from_dir(_player_snap_dir(player_id))


def _save_tree_head_to_dir(snap_dir: Path, head_id: str | None, run_id: str = "") -> None:
    clean_head = str(head_id).strip() if isinstance(head_id, str) and head_id.strip() else None
    _atomic_write_json(
        snap_dir / TREE_HEAD_FILENAME,
        {"head_id": clean_head, "run_id": str(run_id or "")},
    )


def _save_tree_head(player_id: str, head_id: str | None, run_id: str = "") -> None:
    _save_tree_head_to_dir(_player_snap_dir(player_id), head_id, run_id)


def _reparent_children_and_head(
    snap_dir: Path,
    deleted_snap_id: str,
    new_parent_id: str | None,
) -> None:
    """Reparent direct children of deleted_snap_id to new_parent_id and repair HEAD.

    Propagates rewrite errors so the caller never unlinks a parent while children
    still reference it.
    """
    reparent_target = new_parent_id if new_parent_id and new_parent_id != deleted_snap_id else None
    if snap_dir.is_dir():
        for p in snap_dir.glob("*.json"):
            if p.name.casefold() == _TREE_HEAD_FOLDED:
                continue
            try:
                with open(p, "r", encoding="utf-8") as f:
                    child_data = json.load(f)
            except (json.JSONDecodeError, OSError):
                continue
            if (
                isinstance(child_data, dict)
                and "rlv2_current" in child_data
                and child_data.get("parent_id") == deleted_snap_id
            ):
                child_data["parent_id"] = reparent_target
                _atomic_write_json(p, child_data)

    head_info = _load_tree_head_from_dir(snap_dir)
    if head_info.get("head_id") == deleted_snap_id:
        new_run_id = ""
        if reparent_target:
            parent_path = snap_dir / f"{reparent_target}.json"
            if parent_path.is_file():
                try:
                    with open(parent_path, "r", encoding="utf-8") as f:
                        pdata = json.load(f)
                    if isinstance(pdata, dict):
                        new_run_id = str(pdata.get("run_id") or "")
                        if not new_run_id and isinstance(pdata.get("rlv2_current"), dict):
                            new_run_id = _compute_run_seed_pos_stage(pdata["rlv2_current"])[0]
                except Exception:
                    pass
            else:
                reparent_target = None
        _save_tree_head_to_dir(snap_dir, reparent_target, new_run_id)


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
    auto_entries: list[tuple[int, str, Path, str, str | None]] = []
    for p in snap_dir.glob("*.json"):
        if p.name.casefold() == _TREE_HEAD_FOLDED:
            continue
        try:
            with open(p, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and "rlv2_current" in data and data.get("auto"):
                raw_parent = data.get("parent_id")
                pid = str(raw_parent).strip() if isinstance(raw_parent, str) and raw_parent.strip() else None
                auto_entries.append(
                    (int(data.get("created_at") or 0), p.name, p, str(data.get("id") or p.stem), pid)
                )
        except Exception:
            continue
    auto_entries.sort(key=lambda x: (x[0], x[1]), reverse=True)
    for _, _, old_path, old_id, old_parent in auto_entries[MAX_AUTO_SNAPSHOTS_PER_PLAYER:]:
        try:
            # Update children & HEAD BEFORE unlinking the parent snapshot
            _reparent_children_and_head(snap_dir, old_id, old_parent)
            old_path.unlink(missing_ok=True)
        except Exception:
            continue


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
    parent_id: str | None = None,
    branch_label: str = "",
) -> dict[str, Any]:
    current = player_data["rlv2"]["current"].copy()
    if not is_rlv2_active(current):
        raise ValueError("No active roguelike run to snapshot")

    with player_save_lock(player_id):
        now_ms = int(time.time() * 1000)
        now_sec = now_ms // 1000
        prefix = "auto" if auto else "snap"
        snap_id = f"{prefix}_{now_ms}_{uuid4().hex[:6]}"

        clean_name = (name or "").strip()
        if not clean_name:
            zone = (current.get("player") or {}).get("cursor", {}).get("zone", 0)
            theme = (current.get("game") or {}).get("theme", "rlv2")
            clean_name = f"Auto [{reason}] {theme} Z{zone}" if auto else f"{theme} Z{zone}"

        run_id, _, _, _ = _compute_run_seed_pos_stage(current)
        theme_now = str((current.get("game") or {}).get("theme") or "")

        resolved_parent_id: str | None = None
        if parent_id is not None and str(parent_id).strip():
            explicit_pid = str(parent_id).strip()
            parent_path = _resolve_snapshot_path(player_id, explicit_pid)
            if not parent_path.is_file():
                raise ValueError(f"Parent snapshot '{explicit_pid}' not found")
            resolved_parent_id = explicit_pid
        else:
            head_info = _load_tree_head(player_id)
            head_id = head_info.get("head_id")
            if head_id:
                try:
                    head_path = _resolve_snapshot_path(player_id, head_id)
                except ValueError:
                    head_path = None
                if head_path is not None and head_path.is_file():
                    try:
                        with open(head_path, "r", encoding="utf-8") as f:
                            head_data = json.load(f)
                        if isinstance(head_data, dict) and "rlv2_current" in head_data:
                            head_run_id = str(head_data.get("run_id") or "")
                            if not head_run_id and isinstance(head_data.get("rlv2_current"), dict):
                                head_run_id = _compute_run_seed_pos_stage(head_data["rlv2_current"])[0]
                            head_theme = str(head_data.get("theme") or "")
                            if head_run_id and run_id:
                                same_run = head_run_id == run_id
                            else:
                                same_run = bool(theme_now) and head_theme == theme_now
                            if same_run:
                                resolved_parent_id = head_id
                    except Exception:
                        pass

        meta = _extract_snapshot_meta(
            snap_id=snap_id,
            player_id=player_id,
            name=clean_name,
            auto=auto,
            reason=reason,
            created_at=now_sec,
            current=current,
            parent_id=resolved_parent_id,
            branch_label=branch_label,
        )
        payload = {**meta, "rlv2_current": current}

        snap_dir = _player_snap_dir(player_id)
        _atomic_write_json(snap_dir / f"{snap_id}.json", payload)
        _save_tree_head_to_dir(snap_dir, snap_id, run_id)

        if auto:
            _prune_auto_snapshots(snap_dir)

        return meta


create_snapshot = save_snapshot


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
        if p.name.casefold() == _TREE_HEAD_FOLDED:
            continue
        try:
            with open(p, "r", encoding="utf-8") as f:
                data = json.load(f)
            if not isinstance(data, dict) or "rlv2_current" not in data:
                continue
            items.append(_meta_from_snapshot_data(data, p.stem, player_id))
        except Exception:
            continue

    items.sort(key=lambda x: (x["created_at"], x["id"]), reverse=True)
    return items


def _resolve_snapshot_path(player_id: str, snap_id: str) -> Path:
    if not isinstance(snap_id, str) or not snap_id or "\x00" in snap_id:
        raise ValueError("Invalid snapshot id")
    safe_id = _safe_segment(snap_id, fallback="")
    if not safe_id or safe_id != snap_id or safe_id.casefold() == "_tree_head":
        raise ValueError("Invalid snapshot id")
    snap_dir = _player_snap_dir(player_id).resolve()
    candidate = (snap_dir / f"{safe_id}.json").resolve()
    if candidate.parent != snap_dir:
        raise ValueError("Invalid snapshot id")
    return candidate


def commit_snapshot_head(player_id: str, snap_id: str, run_id: str = "") -> None:
    """Publish restored HEAD only after player persistence has succeeded."""
    with player_save_lock(player_id):
        _save_tree_head(player_id, snap_id, run_id)


def restore_snapshot(
    player_id: str,
    snap_id: str,
    player_data: Any,
    *,
    commit_head: bool = True,
) -> dict[str, Any]:
    with player_save_lock(player_id):
        path = _resolve_snapshot_path(player_id, snap_id)
        if not path.is_file():
            raise FileNotFoundError(f"Snapshot '{snap_id}' not found")

        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)

        if not isinstance(data, dict):
            raise ValueError("Snapshot payload is corrupted")
        owner = data.get("player_id")
        if owner is not None and str(owner).strip() != "" and str(owner) != str(player_id):
            raise ValueError(
                f"Snapshot '{snap_id}' belongs to player '{owner}', not '{player_id}'"
            )

        snap_current = data.get("rlv2_current")
        if not isinstance(snap_current, dict):
            raise ValueError("Snapshot payload is corrupted")

        replace_overlay_dict(player_data["rlv2"], "current", deepcopy(snap_current))
        resolved_id = str(data.get("id") or snap_id)
        run_id = str(data.get("run_id") or _compute_run_seed_pos_stage(snap_current)[0])
        if commit_head:
            _save_tree_head(player_id, resolved_id, run_id)

        meta = _meta_from_snapshot_data(data, snap_id, player_id)
        return {
            "id": meta["id"],
            "name": meta["name"],
            "theme": meta["theme"],
            "zone": meta["zone"],
            "gold": meta["gold"],
            "hope": meta["hope"],
            "relic_count": meta["relic_count"],
            "char_count": meta["char_count"],
            "parent_id": meta["parent_id"],
            "branch_label": meta["branch_label"],
            "node_pos": meta["node_pos"],
            "stage_id": meta["stage_id"],
            "seed": meta["seed"],
            "run_id": meta["run_id"],
        }


def delete_snapshot(player_id: str, snap_id: str) -> bool:
    with player_save_lock(player_id):
        path = _resolve_snapshot_path(player_id, snap_id)
        if not path.is_file():
            return False

        deleted_parent_id: str | None = None
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict):
                raw_parent = data.get("parent_id")
                if isinstance(raw_parent, str) and raw_parent.strip():
                    deleted_parent_id = raw_parent.strip()
        except Exception:
            pass

        # Commit child reparenting and HEAD update BEFORE unlinking the parent snapshot
        _reparent_children_and_head(_player_snap_dir(player_id), snap_id, deleted_parent_id)
        path.unlink(missing_ok=True)
        return True


def update_snapshot_branch(
    player_id: str,
    snap_id: str,
    *,
    name: str | None = None,
    branch_label: str | None = None,
) -> dict[str, Any]:
    """Update a snapshot's display name and/or branch label atomically."""
    with player_save_lock(player_id):
        path = _resolve_snapshot_path(player_id, snap_id)
        if not path.is_file():
            raise FileNotFoundError(f"Snapshot '{snap_id}' not found")

        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
        except (json.JSONDecodeError, OSError) as exc:
            raise ValueError(f"Snapshot payload is corrupted: {exc}") from exc

        if not isinstance(data, dict) or "rlv2_current" not in data:
            raise ValueError("Snapshot payload is corrupted")

        if name is not None:
            cleaned_name = str(name).strip()
            if cleaned_name:
                data["name"] = cleaned_name[:120]
        if branch_label is not None:
            data["branch_label"] = str(branch_label).strip()[:80]

        _atomic_write_json(path, data)
        return _meta_from_snapshot_data(data, snap_id, player_id)


def get_snapshot_tree(player_id: str) -> dict[str, Any]:
    """Build a cycle-safe branching timeline tree across a player's SL snapshots."""
    snaps = list_snapshots(player_id)
    chronological = sorted(snaps, key=lambda x: (x["created_at"], x["id"]))
    by_id: dict[str, dict[str, Any]] = {s["id"]: dict(s) for s in chronological}

    head_info = _load_tree_head(player_id)
    raw_head = head_info.get("head_id")
    head_id: str | None = raw_head if raw_head in by_id else None

    effective_parent: dict[str, str | None] = {}
    children_map: dict[str, list[str]] = {sid: [] for sid in by_id}
    for s in chronological:
        sid = s["id"]
        pid = s.get("parent_id")
        if pid and pid in by_id and pid != sid:
            effective_parent[sid] = pid
            children_map[pid].append(sid)
        else:
            effective_parent[sid] = None

    natural_roots = [s["id"] for s in chronological if effective_parent[s["id"]] is None]
    roots: list[str] = []
    visited: set[str] = set()
    ordered_nodes: list[dict[str, Any]] = []
    next_lane = 0

    def _dfs_walk(root_id: str) -> None:
        nonlocal next_lane
        if root_id in visited:
            return
        roots.append(root_id)
        root_lane = next_lane
        next_lane += 1
        stack: list[tuple[str, int, int, str | None]] = [(root_id, 0, root_lane, None)]
        while stack:
            nid, depth, lane, actual_parent = stack.pop()
            if nid in visited:
                continue
            visited.add(nid)
            valid_children = [cid for cid in children_map.get(nid, []) if cid not in visited]
            node_out = {
                **by_id[nid],
                "parent_id": actual_parent,
                "children_ids": valid_children,
                "children": list(valid_children),
                "pos": by_id[nid].get("node_pos"),
                "depth": depth,
                "branch_index": lane,
                "is_head": nid == head_id,
            }
            ordered_nodes.append(node_out)

            # Assign lanes left-to-right (first child keeps parent's lane; forks allocate new lanes),
            # then push in reverse order so DFS visits child 0 first.
            child_entries: list[tuple[str, int, int, str]] = []
            for idx, cid in enumerate(valid_children):
                if idx == 0:
                    c_lane = lane
                else:
                    c_lane = next_lane
                    next_lane += 1
                child_entries.append((cid, depth + 1, c_lane, nid))
            for entry in reversed(child_entries):
                stack.append(entry)

    for rid in natural_roots:
        _dfs_walk(rid)

    # Cycle break: if malformed snapshot files form an isolated cycle, break at earliest node.
    for s in chronological:
        if s["id"] not in visited:
            _dfs_walk(s["id"])

    return {
        "ok": True,
        "player_id": player_id,
        "head_id": head_id,
        "total": len(ordered_nodes),
        "roots": roots,
        "nodes": ordered_nodes,
    }
