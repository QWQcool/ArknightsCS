"""FastAPI APIRouter exposing all /api/admin/* endpoints for Web GM and ak_mod.dll."""

from __future__ import annotations

import asyncio
from copy import deepcopy
import json
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from ..const.filepath import CONFIG_JSON
from ..util.const_json_loader import const_json_loader
from ..util.extra_save import ExtraSave
from ..util.player_data import PlayerData
from ..util.save_lock import async_player_save_lock, atomic_write_json
from .rlv2_gm import (
    discover_players,
    edit_player_char,
    export_player_save,
    get_admin_config,
    get_player_save_filepaths,
    get_rlv2_presets,
    get_rlv2_state,
    import_player_save,
    load_player_data,
    locked_player_data,
    mutate_rlv2_property,
    mutate_rlv2_relics,
    mutate_rlv2_tickets,
    mutate_rlv2_troop,
    resolve_actual_player_id,
    resolve_player_token_and_id,
    search_player_chars,
    search_rlv2_catalog,
    update_admin_config,
)
from .save_importer import (
    list_import_backups,
    load_and_validate_import_backup,
    preview_save_import,
    replace_player_save_files_atomic,
    restore_import_backup,
    rollback_player_save_files,
)
from .snapshots import (
    commit_snapshot_head,
    delete_snapshot,
    get_snapshot_tree,
    list_snapshots,
    restore_snapshot,
    save_snapshot,
    update_snapshot_branch,
)
from .special_ops import get_special_ops_catalog
from .trainer_state import trainer_state_store

router = APIRouter(prefix="/api/admin", tags=["admin"])


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------


class ConfigUpdateReq(BaseModel):
    faketime: int | None = None
    include_special_ops_in_box: bool | None = None
    auto_sl: bool | None = None
    crisis_v2_season: str | None = None
    tower_season: str | None = None


class Rlv2PropertyReq(BaseModel):
    player_id: str | None = None
    gold: int | None = None
    hope: int | None = None
    hp_current: int | None = None
    hp_max: int | None = None
    shield: int | None = None
    capacity: int | None = None
    population_max: int | None = None
    population_cost: int | None = None
    level: int | None = None
    exp: int | None = None
    mode_grade: int | None = None
    dice: int | None = None
    sanity: int | None = None
    anti_interference: int | None = None
    chaos: int | None = None
    fragment_count: int | None = None
    inspiration: int | None = None
    copper_refresh: int | None = None
    action_point: int | None = None


class Rlv2RelicsReq(BaseModel):
    player_id: str | None = None
    action: str
    relic_ids: list[str] | None = None
    relic_id: str | None = None
    count: int | None = 1
    layer: int | None = None
    preset_id: str | None = None


class Rlv2TroopReq(BaseModel):
    player_id: str | None = None
    action: str
    char_id: str | None = None
    inst_id: str | int | None = None
    free: bool = True
    buffs: list[Any] | None = None
    char_buff: list[Any] | None = None


class Rlv2TicketsReq(BaseModel):
    player_id: str | None = None
    action: str = "grant"
    profession: str | None = None
    ticket_id: str | None = None
    sp: bool = True
    free: bool = True
    count: int = 1
    push_pending: bool = True
    discount: float = 0.0


class SnapshotCreateReq(BaseModel):
    player_id: str | None = None
    player: str | None = None
    name: str = ""
    branch_label: str = ""
    parent_id: str | None = None


class SnapshotRestoreReq(BaseModel):
    player_id: str | None = None
    player: str | None = None


class SnapshotBranchUpdateReq(BaseModel):
    player_id: str | None = None
    player: str | None = None
    name: str | None = None
    branch_label: str | None = None


class PlayerCharEditReq(BaseModel):
    player_id: str | None = None
    char_id: str | None = None
    inst_id: str | int | None = None
    level: int | None = None
    evolvePhase: int | None = None
    potentialRank: int | None = None
    mainSkillLvl: int | None = None
    specializeLevel: int | None = None
    skills: list[dict[str, Any]] | None = None
    equip_id: str | None = None
    equip_level: int | None = None
    max_all: bool = False


class PlayerImportReq(BaseModel):
    player_id: str | None = None
    target_player_id: str | None = None
    mode: str = "strict"
    sections: dict[str, bool] | None = None
    create_backup: bool = True
    data: dict[str, Any] | list[Any] | None = None
    delta: dict[str, Any] | None = None
    pending_delta: dict[str, Any] | None = None
    extra: dict[str, Any] | None = None
    modified: dict[str, Any] | None = None
    deleted: dict[str, Any] | None = None


class PlayerImportPreviewReq(BaseModel):
    mode: str = "strict"
    sections: dict[str, bool] | None = None
    data: dict[str, Any] | list[Any]


class TrainerStateUpdateReq(BaseModel):
    zero_cost: bool | None = None
    zero_deploy_cnt: bool | None = None
    deploy_everywhere: bool | None = None
    zero_cooldown: bool | None = None
    unlimited_token: bool | None = None
    no_sp: bool | None = None
    withdraw_everything: bool | None = None
    heal_everyone: bool | None = None
    unlimited_ammo: bool | None = None
    instant_kill: bool | None = None
    god_mode: bool | None = None
    damage_mult: float | None = None
    speed_mult: float | None = None
    pause_deploy: bool | None = None
    global_range: bool | None = None
    anti_air: bool | None = None
    true_aoe: bool | None = None
    no_ban_card: bool | None = None
    allow_dup_char: bool | None = None
    auto_skill: bool | None = None
    vision: bool | None = None
    command: str | None = None
    command_payload: dict[str, Any] | None = None
    reset: bool | None = None


class TrainerAckReq(BaseModel):
    command_ids: list[str] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Status & Config
# ---------------------------------------------------------------------------


@router.get("/status")
async def admin_status():
    cfg = const_json_loader[CONFIG_JSON].copy()
    players, default_player = discover_players()
    return {
        "ok": True,
        "game_port": int(cfg.get("port", 8443)),
        "admin_port": int(cfg.get("admin_port", 8444)),
        "players": players,
        "default_player": default_player,
        "config": get_admin_config(),
        "trainer_enabled_count": trainer_state_store.enabled_count(),
    }


@router.get("/config")
async def admin_get_config():
    return {"ok": True, "config": get_admin_config()}


@router.post("/config")
async def admin_post_config(req: ConfigUpdateReq):
    patch = req.model_dump(exclude_unset=True)
    updated = update_admin_config(patch)
    return {"ok": True, "config": updated}


# ---------------------------------------------------------------------------
# Roguelike Builder (/api/admin/rlv2/*)
# ---------------------------------------------------------------------------


@router.get("/rlv2/state")
async def admin_rlv2_state(player_id: str | None = Query(default=None)):
    pid, pd = await load_player_data(player_id)
    return get_rlv2_state(pd, pid)


@router.post("/rlv2/property")
async def admin_rlv2_property(req: Rlv2PropertyReq):
    async with locked_player_data(req.player_id) as (pid, pd):
        try:
            mutate_rlv2_property(pd, req.model_dump(exclude_none=True))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        await pd.save()
        return get_rlv2_state(pd, pid)


@router.get("/rlv2/catalog")
async def admin_rlv2_catalog(
    theme: str = Query(default="rogue_5"),
    q: str = Query(default=""),
    kind: str = Query(default="relic"),
    limit: int = Query(default=80, ge=1, le=500),
):
    try:
        return search_rlv2_catalog(theme=theme, q=q, kind=kind, limit=limit)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/rlv2/presets")
async def admin_rlv2_presets(theme: str = Query(default="rogue_5")):
    try:
        return get_rlv2_presets(theme=theme)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/rlv2/relics")
async def admin_rlv2_relics(req: Rlv2RelicsReq):
    async with locked_player_data(req.player_id) as (pid, pd):
        try:
            result = mutate_rlv2_relics(pd, req.model_dump(exclude_none=True))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        await pd.save()
        return {"ok": True, **result, "state": get_rlv2_state(pd, pid)}


@router.get("/special-ops")
async def admin_special_ops():
    return get_special_ops_catalog()


@router.post("/rlv2/troop")
async def admin_rlv2_troop(req: Rlv2TroopReq):
    async with locked_player_data(req.player_id) as (pid, pd):
        try:
            result = mutate_rlv2_troop(pd, req.model_dump(exclude_none=True))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        await pd.save()
        return {"ok": True, **result, "state": get_rlv2_state(pd, pid)}


@router.post("/rlv2/tickets")
async def admin_rlv2_tickets(req: Rlv2TicketsReq):
    async with locked_player_data(req.player_id) as (pid, pd):
        try:
            result = mutate_rlv2_tickets(pd, req.model_dump(exclude_none=True))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        await pd.save()
        return {"ok": True, **result, "state": get_rlv2_state(pd, pid)}


# ---------------------------------------------------------------------------
# Roguelike SL Snapshots (/api/admin/rlv2/snapshots)
# ---------------------------------------------------------------------------


@router.get("/rlv2/snapshots")
async def admin_rlv2_snapshots_list(player_id: str | None = Query(default=None)):
    try:
        pid = resolve_actual_player_id(player_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    snaps = list_snapshots(pid)
    return {"ok": True, "player_id": pid, "snapshots": snaps}


@router.get("/rlv2/snapshots/tree")
async def admin_rlv2_snapshots_tree(player_id: str | None = Query(default=None)):
    try:
        pid = resolve_actual_player_id(player_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return get_snapshot_tree(pid)


@router.post("/rlv2/snapshots")
async def admin_rlv2_snapshots_create(req: SnapshotCreateReq):
    target_pid = req.player_id or req.player
    try:
        async with locked_player_data(target_pid) as (pid, pd):
            snap = save_snapshot(
                pid,
                pd,
                name=req.name,
                auto=False,
                reason="manual",
                parent_id=req.parent_id,
                branch_label=req.branch_label,
            )
            return {"ok": True, "snapshot": snap}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/rlv2/snapshots/{snap_id}/branch")
async def admin_rlv2_snapshots_branch(
    snap_id: str,
    req: SnapshotBranchUpdateReq,
    player_id: str | None = Query(default=None),
):
    target_pid = req.player_id or req.player or player_id
    try:
        pid = resolve_actual_player_id(target_pid)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    async with async_player_save_lock(pid):
        try:
            updated = update_snapshot_branch(
                pid,
                snap_id,
                name=req.name,
                branch_label=req.branch_label,
            )
        except FileNotFoundError as e:
            raise HTTPException(status_code=404, detail=str(e))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        return {"ok": True, "player_id": pid, "snapshot": updated}


@router.post("/rlv2/snapshots/{snap_id}/restore")
async def admin_rlv2_snapshots_restore(
    snap_id: str,
    player_id: str | None = Query(default=None),
    req: SnapshotRestoreReq | None = None,
):
    target_pid = (
        (req.player_id or req.player) if req and (req.player_id or req.player) else None
    ) or player_id
    try:
        async with locked_player_data(target_pid) as (pid, pd):
            try:
                # Defer HEAD publication until after pd.save() succeeds
                restored = restore_snapshot(pid, snap_id, pd, commit_head=False)
            except FileNotFoundError as e:
                raise HTTPException(status_code=404, detail=str(e))
            await pd.save()
            commit_snapshot_head(pid, restored["id"], restored.get("run_id") or "")
            return {"ok": True, "restored": restored, "state": get_rlv2_state(pd, pid)}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/rlv2/snapshots/{snap_id}")
async def admin_rlv2_snapshots_delete(
    snap_id: str,
    player_id: str | None = Query(default=None),
):
    try:
        pid = resolve_actual_player_id(player_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    async with async_player_save_lock(pid):
        try:
            deleted = delete_snapshot(pid, snap_id)
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Snapshot '{snap_id}' not found")
    return {"ok": True, "deleted": snap_id}


# ---------------------------------------------------------------------------
# Player Global GM (/api/admin/player/*)
# ---------------------------------------------------------------------------


@router.get("/player/chars")
async def admin_player_chars(
    player_id: str | None = Query(default=None),
    q: str = Query(default=""),
    limit: int = Query(default=80, ge=1, le=500),
):
    pid, pd = await load_player_data(player_id)
    return search_player_chars(pd, pid, q=q, limit=limit)


@router.post("/player/char")
async def admin_player_char_edit(req: PlayerCharEditReq):
    async with locked_player_data(req.player_id) as (pid, pd):
        try:
            updated = edit_player_char(pd, req.model_dump(exclude_none=True))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        await pd.save()
        return {"ok": True, "player_id": pid, "char": updated}


@router.get("/player/export")
async def admin_player_export(player_id: str | None = Query(default=None)):
    try:
        async with locked_player_data(player_id) as (pid, pd):
            return export_player_save(pd, pid)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/player/import/preview")
async def admin_player_import_preview(req: PlayerImportPreviewReq):
    try:
        return preview_save_import(req.data, mode=req.mode, sections=req.sections)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/player/import/backups")
async def admin_player_import_backups(player_id: str | None = Query(default=None)):
    try:
        pid = resolve_actual_player_id(player_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"ok": True, "player_id": pid, "backups": list_import_backups(pid)}


@router.post("/player/import/backups/{backup_id}/restore")
async def admin_player_import_backup_restore(
    backup_id: str,
    player_id: str | None = Query(default=None),
    req: SnapshotRestoreReq | None = None,
):
    target_pid = (req.player_id if req and req.player_id else None) or player_id
    try:
        token, pid = resolve_player_token_and_id(target_pid)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    async with async_player_save_lock(pid):
        try:
            validated = load_and_validate_import_backup(pid, backup_id)
        except FileNotFoundError as e:
            raise HTTPException(status_code=404, detail=str(e))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))

        try:
            pd = await PlayerData.create(player_id=token)
        except (json.JSONDecodeError, ValueError, KeyError, OSError):
            # Allow recovering from truncated/corrupt on-disk save files directly from a valid backup
            paths = get_player_save_filepaths(pid)
            if paths is None:
                raise HTTPException(
                    status_code=500,
                    detail="Failed to load player data in DB mode for backup restore",
                )
            _, delta_path, pending_path, extra_path = paths
            extra_obj = (
                deepcopy(validated["extra"])
                if validated["extra"] is not None
                else ExtraSave.get_default_save_obj()
            )
            prev_gen = await asyncio.to_thread(
                replace_player_save_files_atomic,
                delta_path,
                pending_path,
                extra_path,
                validated["delta"],
                validated["pending_delta"],
                extra_obj,
            )
            try:
                # Confirm restored files parse cleanly
                await PlayerData.create(player_id=token)
            except BaseException:
                await asyncio.to_thread(rollback_player_save_files, prev_gen)
                raise
            return {
                "ok": True,
                "restored_backup": backup_id,
                "player_id": pid,
                "recovered_from_corrupt_save": True,
            }

        try:
            res = restore_import_backup(pd, pid, backup_id)
        except FileNotFoundError as e:
            raise HTTPException(status_code=404, detail=str(e))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        await pd.save()
        return res


@router.post("/player/import")
async def admin_player_import(req: PlayerImportReq):
    eff_player_id = (
        req.target_player_id.strip()
        if req.target_player_id and req.target_player_id.strip()
        else req.player_id
    )
    async with locked_player_data(eff_player_id) as (pid, pd):
        raw_payload: Any = (
            req.data
            if req.data is not None
            else req.model_dump(exclude_none=True, exclude={"player_id", "target_player_id", "mode", "sections", "create_backup"})
        )
        try:
            res = import_player_save(
                pd,
                raw_payload,
                player_id=pid,
                mode=req.mode,
                sections=req.sections,
                create_backup=req.create_backup,
            )
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        await pd.save()
        return {**res, "player_id": pid}


# ---------------------------------------------------------------------------
# Shared Battle Trainer State (/api/admin/trainer/*)
# ---------------------------------------------------------------------------


@router.get("/trainer/state")
async def admin_trainer_get():
    return trainer_state_store.get_state()


@router.post("/trainer/state")
async def admin_trainer_post(req: TrainerStateUpdateReq):
    patch = req.model_dump(exclude_unset=True)
    return trainer_state_store.update_state(patch)


@router.post("/trainer/ack")
async def admin_trainer_ack(req: TrainerAckReq):
    return trainer_state_store.ack_commands(req.command_ids)
