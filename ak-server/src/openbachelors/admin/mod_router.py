"""FastAPI APIRouter for operator mod sandbox, battle replays, topology & LAN info."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from .mod_sandbox import (
    delete_operator_mod,
    delete_player_replay,
    get_active_mods,
    get_network_lan_info,
    get_player_replay,
    get_rlv2_topology_status,
    import_operator_mods,
    list_player_replays,
    reset_all_operator_mods,
    save_player_replay,
    search_mod_operators,
    set_mod_loader_enabled,
    upsert_operator_mod,
)
from .rlv2_gm import load_player_data, locked_player_data

router = APIRouter(prefix="/api/admin", tags=["admin-mods"])


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------


class ModOperatorReq(BaseModel):
    char_id: str
    preset: str | None = None
    enabled: bool | None = None
    hp_mult: float | None = None
    atk_mult: float | None = None
    def_mult: float | None = None
    res_add: float | None = None
    cost_delta: int | None = None
    block_add: int | None = None
    atk_speed_add: float | None = None
    respawn_mult: float | None = None
    sp_cost_mult: float | None = None
    init_sp_add: int | None = None
    note: str | None = None


class ModImportReq(BaseModel):
    mods: dict[str, dict[str, Any]]
    replace: bool = False
    allow_empty: bool = False


class ModLoaderToggleReq(BaseModel):
    enabled: bool


class ReplaySaveReq(BaseModel):
    player_id: str | None = None
    encoded: str | None = None
    decoded: dict[str, Any] | None = None


# ---------------------------------------------------------------------------
# Operator Stat & Skill Modding Sandbox (/api/admin/mods/*)
# ---------------------------------------------------------------------------


@router.get("/mods/operators")
async def admin_mods_operators(
    q: str = Query(default=""),
    limit: int = Query(default=40, ge=1, le=500),
):
    return search_mod_operators(q=q, limit=limit)


@router.get("/mods/active")
async def admin_mods_active():
    return get_active_mods()


@router.post("/mods/operator")
async def admin_mods_upsert_operator(req: ModOperatorReq):
    overrides = req.model_dump(exclude_none=True, exclude={"char_id", "preset"})
    try:
        return upsert_operator_mod(
            char_id=req.char_id,
            preset=req.preset,
            overrides=overrides,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/mods/operator/{char_id}")
async def admin_mods_delete_operator(char_id: str):
    try:
        return delete_operator_mod(char_id)
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/mods/reset-all")
async def admin_mods_reset_all():
    return reset_all_operator_mods()


@router.post("/mods/import")
async def admin_mods_import(req: ModImportReq):
    try:
        return import_operator_mods(
            mods_payload=req.mods,
            replace=req.replace,
            allow_empty=req.allow_empty,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/mods/toggle-loader")
async def admin_mods_toggle_loader(req: ModLoaderToggleReq):
    return set_mod_loader_enabled(enabled=req.enabled)


# ---------------------------------------------------------------------------
# Battle Replay Manager (/api/admin/replays/*)
# ---------------------------------------------------------------------------


@router.get("/replays")
async def admin_list_replays(player_id: str | None = Query(default=None)):
    try:
        pid, pd = await load_player_data(player_id)
        return await list_player_replays(pid, pd)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/replays/{stage_id}")
async def admin_get_replay(
    stage_id: str,
    player_id: str | None = Query(default=None),
):
    try:
        pid, pd = await load_player_data(player_id)
        return await get_player_replay(pid, pd, stage_id)
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/replays/{stage_id}")
async def admin_save_replay(stage_id: str, req: ReplaySaveReq):
    try:
        async with locked_player_data(req.player_id) as (pid, pd):
            return await save_player_replay(
                pid,
                pd,
                stage_id,
                encoded=req.encoded,
                decoded=req.decoded,
            )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/replays/{stage_id}")
async def admin_delete_replay(
    stage_id: str,
    player_id: str | None = Query(default=None),
):
    try:
        async with locked_player_data(player_id) as (pid, pd):
            return await delete_player_replay(pid, pd, stage_id)
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


# ---------------------------------------------------------------------------
# Topology & LAN Status
# ---------------------------------------------------------------------------


@router.get("/rlv2/topology-status")
async def admin_rlv2_topology_status():
    return get_rlv2_topology_status()


@router.get("/network/lan-info")
async def admin_network_lan_info():
    return get_network_lan_info()
