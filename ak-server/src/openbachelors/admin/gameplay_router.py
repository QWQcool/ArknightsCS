"""FastAPI APIRouter for Direction B gameplay GM endpoints (/api/admin/*)."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, Field

from .gameplay_gm import (
    apply_custom_preset,
    create_custom_preset,
    delete_custom_preset,
    delete_sandbox_snapshot,
    get_rlv2_endings,
    get_sandbox_state,
    get_seasons_list,
    list_custom_presets,
    list_gacha_pools,
    list_sandbox_snapshots,
    mutate_sandbox,
    reset_gacha_pity,
    restore_sandbox_snapshot,
    save_sandbox_snapshot,
    set_rlv2_ending,
    simulate_gacha_pull,
    unlock_player_stages,
    update_player_currencies,
)
from .rlv2_gm import (
    load_player_data,
    locked_player_data,
    resolve_actual_player_id,
)

router = APIRouter(prefix="/api/admin", tags=["admin-gameplay"])


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------


class OptionalPlayerReq(BaseModel):
    player_id: str | None = None


class Rlv2EndingReq(BaseModel):
    player_id: str | None = None
    ending_id: str
    grant_trigger_relics: bool = True


class CustomPresetCreateReq(BaseModel):
    name: str
    theme: str
    relic_ids: list[str]
    desc: str = ""


class GachaPullReq(BaseModel):
    player_id: str | None = None
    pool_id: str
    count: int = Field(default=10, ge=1, le=100)
    custom_up_6: list[str] | None = None
    custom_up_5: list[str] | None = None
    apply_to_box: bool = False


class GachaResetPityReq(BaseModel):
    player_id: str | None = None
    reset_pity_only: bool = True
    reset_all: bool = False


class PlayerCurrenciesReq(BaseModel):
    player_id: str | None = None
    diamond_shard: int | None = None
    gacha_ticket: int | None = None
    ten_gacha_ticket: int | None = None
    android_diamond: int | None = None
    gold: int | None = None
    social_pt: int | None = None


class SandboxMutateReq(BaseModel):
    player_id: str | None = None
    day: int | None = None
    ap: int | None = None
    max_ap: int | None = None
    base_lv: int | None = None
    explore_mode: bool | None = None
    max_materials: bool = False
    max_crafts: bool = False
    unlock_zones: bool = False


class SandboxSnapshotCreateReq(BaseModel):
    player_id: str | None = None
    name: str = ""


class UnlockStagesReq(BaseModel):
    player_id: str | None = None
    prefix: str = ""


# ---------------------------------------------------------------------------
# 1. Roguelike Endings & Custom Relic Presets
# ---------------------------------------------------------------------------


@router.get("/rlv2/endings")
async def admin_rlv2_endings(theme: str = Query(default="rogue_5")):
    try:
        return get_rlv2_endings(theme=theme)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/rlv2/ending")
async def admin_rlv2_set_ending(req: Rlv2EndingReq):
    async with locked_player_data(req.player_id) as (pid, pd):
        try:
            res = set_rlv2_ending(
                pd,
                pid,
                ending_id=req.ending_id,
                grant_trigger_relics=req.grant_trigger_relics,
            )
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        await pd.save()
        return res


@router.get("/rlv2/custom-presets")
async def admin_rlv2_custom_presets_list(theme: str = Query(default="")):
    return list_custom_presets(theme=theme)


@router.post("/rlv2/custom-presets")
async def admin_rlv2_custom_presets_create(req: CustomPresetCreateReq):
    try:
        return create_custom_preset(
            name=req.name,
            theme=req.theme,
            relic_ids=req.relic_ids,
            desc=req.desc,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/rlv2/custom-presets/{preset_id}")
async def admin_rlv2_custom_presets_delete(preset_id: str):
    if not delete_custom_preset(preset_id):
        raise HTTPException(status_code=404, detail=f"Custom preset '{preset_id}' not found")
    return {"ok": True, "deleted": preset_id}


@router.post("/rlv2/custom-presets/{preset_id}/apply")
async def admin_rlv2_custom_presets_apply(
    preset_id: str,
    player_id: str | None = Query(default=None),
    req: OptionalPlayerReq | None = None,
):
    target_pid = (req.player_id if req and req.player_id else None) or player_id
    async with locked_player_data(target_pid) as (pid, pd):
        try:
            res = apply_custom_preset(pd, pid, preset_id=preset_id)
        except FileNotFoundError as e:
            raise HTTPException(status_code=404, detail=str(e))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        await pd.save()
        return res


# ---------------------------------------------------------------------------
# 2. All-Pool Gacha Simulator & Currency GM
# ---------------------------------------------------------------------------


@router.get("/gacha/pools")
async def admin_gacha_pools(
    q: str = Query(default=""),
    rule_type: str = Query(default=""),
    limit: int = Query(default=80, ge=1, le=500),
    player_id: str | None = Query(default=None),
):
    try:
        pid, pd = await load_player_data(player_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return list_gacha_pools(
        q=q,
        rule_type=rule_type,
        limit=limit,
        player_data=pd,
        player_id=pid,
    )


@router.post("/gacha/pull")
async def admin_gacha_pull(req: GachaPullReq):
    try:
        async with locked_player_data(req.player_id) as (pid, pd):
            res = simulate_gacha_pull(
                pd,
                pid,
                pool_id=req.pool_id,
                count=req.count,
                custom_up_6=req.custom_up_6,
                custom_up_5=req.custom_up_5,
                apply_to_box=req.apply_to_box,
            )
            await pd.save()
            return res
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/gacha/reset-pity")
async def admin_gacha_reset_pity(req: GachaResetPityReq | None = None):
    body = req or GachaResetPityReq()
    pity_only = False if body.reset_all else bool(body.reset_pity_only)
    try:
        async with locked_player_data(body.player_id) as (pid, pd):
            res = reset_gacha_pity(pd, reset_pity_only=pity_only)
            await pd.save()
            res["player_id"] = pid
            return res
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/player/currencies")
async def admin_player_currencies(req: PlayerCurrenciesReq):
    async with locked_player_data(req.player_id) as (pid, pd):
        res = update_player_currencies(pd, pid, req.model_dump(exclude_none=True))
        await pd.save()
        return res


# ---------------------------------------------------------------------------
# 3. SandboxPerm (生息演算) GM & Independent SL Snapshots
# ---------------------------------------------------------------------------


@router.get("/sandbox/state")
async def admin_sandbox_state(player_id: str | None = Query(default=None)):
    pid, pd = await load_player_data(player_id)
    return get_sandbox_state(pd, pid)


@router.post("/sandbox/mutate")
async def admin_sandbox_mutate(req: SandboxMutateReq):
    async with locked_player_data(req.player_id) as (pid, pd):
        try:
            res = mutate_sandbox(pd, pid, req.model_dump(exclude_none=True))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        await pd.save()
        return res


@router.get("/sandbox/snapshots")
async def admin_sandbox_snapshots_list(player_id: str | None = Query(default=None)):
    pid = resolve_actual_player_id(player_id)
    return {"ok": True, "player_id": pid, "snapshots": list_sandbox_snapshots(pid)}


@router.post("/sandbox/snapshots")
async def admin_sandbox_snapshots_create(req: SandboxSnapshotCreateReq):
    async with locked_player_data(req.player_id) as (pid, pd):
        snap = save_sandbox_snapshot(pid, pd, name=req.name)
        return {"ok": True, "snapshot": snap}


@router.post("/sandbox/snapshots/{snap_id}/restore")
async def admin_sandbox_snapshots_restore(
    snap_id: str,
    player_id: str | None = Query(default=None),
    req: OptionalPlayerReq | None = None,
):
    target_pid = (req.player_id if req and req.player_id else None) or player_id
    async with locked_player_data(target_pid) as (pid, pd):
        try:
            restored = restore_sandbox_snapshot(pid, snap_id, pd)
        except FileNotFoundError as e:
            raise HTTPException(status_code=404, detail=str(e))
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        await pd.save()
        return {"ok": True, "restored": restored, "state": get_sandbox_state(pd, pid)}


@router.delete("/sandbox/snapshots/{snap_id}")
async def admin_sandbox_snapshots_delete(
    snap_id: str,
    player_id: str | None = Query(default=None),
):
    pid = resolve_actual_player_id(player_id)
    try:
        deleted = delete_sandbox_snapshot(pid, snap_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Sandbox snapshot '{snap_id}' not found")
    return {"ok": True, "deleted": snap_id}


# ---------------------------------------------------------------------------
# 4. Seasons List & Stage Unlock
# ---------------------------------------------------------------------------


@router.get("/seasons")
async def admin_seasons():
    return get_seasons_list()


@router.post("/player/unlock-stages")
async def admin_player_unlock_stages(req: UnlockStagesReq):
    async with locked_player_data(req.player_id) as (pid, pd):
        res = unlock_player_stages(pd, pid, prefix=req.prefix)
        await pd.save()
        return res
