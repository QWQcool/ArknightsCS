"""FastAPI APIRouter for Multi-Save Profile Slots and Visual Custom Illustration Workshop."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel

from .rlv2_gm import locked_player_data, resolve_actual_player_id
from .slots_and_illusts import (
    activate_profile_slot,
    create_preset_slot,
    create_profile_slot,
    delete_illust_file,
    delete_profile_slot,
    get_illust_transforms,
    get_illust_workshop_state,
    get_portrait_index,
    list_profile_slots,
    resolve_illust_file_path,
    update_illust_config,
    update_illust_transform,
    upload_illust_png,
)

router = APIRouter(prefix="/api/admin", tags=["admin-workshop"])


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------


class SlotCreateReq(BaseModel):
    player_id: str | None = None
    name: str
    note: str = ""


class SlotPresetReq(BaseModel):
    player_id: str | None = None
    preset: str
    name: str = ""


class SlotActivateReq(BaseModel):
    player_id: str | None = None
    create_backup: bool = True


class IllustUploadReq(BaseModel):
    filename: str
    data_base64: str


class IllustOverridePair(BaseModel):
    target_id: str
    filename: str


class IllustConfigUpdateReq(BaseModel):
    enabled: bool | None = None
    default_fallback_e1: str | None = None
    default_fallback_e2: str | None = None
    missing_use_placeholder_png: bool | None = None
    placeholder_png: str | None = None
    set_override: IllustOverridePair | None = None
    remove_override: str | None = None
    overrides: dict[str, str] | None = None
    trigger_reload: bool = True


class IllustTransformUpdateReq(BaseModel):
    key: str
    offset_x: float = 0.0
    offset_y: float = 0.0
    scale: float = 1.0
    flip_x: bool = False
    reset: bool = False


# ---------------------------------------------------------------------------
# Multi-Save Profile Slots (/api/admin/slots/*)
# ---------------------------------------------------------------------------


@router.get("/slots")
async def admin_slots_list(player_id: str | None = Query(default=None)):
    try:
        pid = resolve_actual_player_id(player_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, "player_id": pid, "slots": list_profile_slots(pid)}


@router.post("/slots")
async def admin_slots_create(req: SlotCreateReq):
    try:
        async with locked_player_data(req.player_id) as (pid, pd):
            slot = create_profile_slot(pid, pd, name=req.name, note=req.note)
            return {"ok": True, "player_id": pid, "slot": slot}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/slots/preset")
async def admin_slots_preset(req: SlotPresetReq):
    try:
        pid = resolve_actual_player_id(req.player_id)
        slot = create_preset_slot(pid, preset=req.preset, name=req.name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"ok": True, "player_id": pid, "slot": slot}


@router.post("/slots/{slot_id}/activate")
async def admin_slots_activate(
    slot_id: str,
    player_id: str | None = Query(default=None),
    req: SlotActivateReq | None = None,
):
    target_pid = (req.player_id if req and req.player_id else None) or player_id
    create_backup = req.create_backup if req is not None else True
    try:
        return await activate_profile_slot(
            target_pid, slot_id=slot_id, create_backup=create_backup
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/slots/{slot_id}")
async def admin_slots_delete(
    slot_id: str,
    player_id: str | None = Query(default=None),
):
    try:
        pid = resolve_actual_player_id(player_id)
        deleted = delete_profile_slot(pid, slot_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if not deleted:
        raise HTTPException(status_code=404, detail=f"Profile slot '{slot_id}' not found")
    return {"ok": True, "deleted": slot_id}


# ---------------------------------------------------------------------------
# Visual Custom Illustration Workshop (/api/admin/illusts/*)
# ---------------------------------------------------------------------------


@router.get("/illusts/state")
async def admin_illusts_state():
    return get_illust_workshop_state()


@router.get("/illusts/transforms")
async def admin_illusts_get_transforms():
    return get_illust_transforms()


@router.post("/illusts/transforms")
async def admin_illusts_update_transform(req: IllustTransformUpdateReq):
    try:
        return update_illust_transform(
            req.key,
            offset_x=req.offset_x,
            offset_y=req.offset_y,
            scale=req.scale,
            flip_x=req.flip_x,
            reset=req.reset,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.get("/illusts/portrait-index")
async def admin_illusts_portrait_index():
    return get_portrait_index()


@router.get("/illusts/file/{filename}")
async def admin_illusts_get_file(filename: str):
    try:
        path = resolve_illust_file_path(filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    return FileResponse(path, media_type="image/png")


@router.post("/illusts/upload")
async def admin_illusts_upload(req: IllustUploadReq):
    try:
        return upload_illust_png(req.filename, req.data_base64)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/illusts/config")
async def admin_illusts_config(req: IllustConfigUpdateReq):
    try:
        patch = req.model_dump(exclude_unset=True)
        return update_illust_config(patch)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.delete("/illusts/file/{filename}")
async def admin_illusts_delete_file(
    filename: str,
    trigger_reload: bool = Query(default=True),
):
    try:
        return delete_illust_file(filename, trigger_reload=trigger_reload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
