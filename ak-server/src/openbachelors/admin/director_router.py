"""FastAPI APIRouter for Studio D1/D2/D3 Live Roguelike Director & Run Archives."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict

from .rlv2_gm import load_player_data, locked_player_data
from .studio_director import (
    apply_zone_to_live_run,
    archive_run_from_player_data,
    convert_archive_to_pack,
    delete_run_archive,
    get_archive_report_card,
    get_run_archive,
    get_theme_endings,
    inspect_live_run,
    list_run_archives,
    list_zone_presets,
    patch_live_node,
    replay_archive,
    set_live_ending,
    set_live_seed,
    splice_node_into_live_run,
)

router = APIRouter(prefix="/api/admin/studio/director", tags=["admin-director"])


def _pick_player_arg(player_id: str | None = None, player: str | None = None) -> str | None:
    raw = (player_id or player or "").strip()
    return raw or None


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------


class DirectorZoneApplyReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    player_id: str | None = None
    player: str | None = None
    target_zone_idx: int
    preset_id: str | None = None
    zone_data: dict[str, Any] | None = None
    seed: str | None = None
    clear_run_on_boss: bool = False
    ending_id: str = ""


class DirectorSpliceNodeReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    player_id: str | None = None
    player: str | None = None
    zone_idx: int | None = None
    from_node_id: str = ""
    template: str = "boss_shortcut"
    node: dict[str, Any] | None = None
    node_spec: dict[str, Any] | None = None


class DirectorNodePatchReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    player_id: str | None = None
    player: str | None = None
    zone_idx: int
    node_id: str
    type: Any = None
    stage: str | None = None
    next: list[Any] | None = None
    zone_end: bool | None = None
    clear_run_on_win: bool | None = None
    ending_id: str | None = None
    custom_rewards: dict[str, Any] | None = None
    story_pack_id: str | None = None
    custom_level_id: str | None = None
    delete: bool = False


class DirectorEndingReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    player_id: str | None = None
    player: str | None = None
    ending_id: str = ""
    trigger_victory_settle: bool = False


class DirectorSeedReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    player_id: str | None = None
    player: str | None = None
    seed: str = ""
    apply_to_rules: bool = False


class DirectorArchiveCreateReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    player_id: str | None = None
    player: str | None = None
    title: str = ""
    note: str = ""
    outcome: str = "in_progress"
    ending_id: str = ""


class DirectorConvertPackReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    pack_id: str | None = None
    name: str | None = None
    description: str | None = None


class DirectorReplayArchiveReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    player_id: str | None = None
    player: str | None = None
    mode: str = "apply_map"


# ---------------------------------------------------------------------------
# Static Endpoints
# ---------------------------------------------------------------------------


@router.get("/presets")
async def director_list_presets(
    theme: str = Query(default="rogue_5"),
):
    return {
        "ok": True,
        "theme": theme,
        "presets": list_zone_presets(theme),
        "endings": get_theme_endings(theme),
    }


@router.get("/live")
async def director_inspect_live(
    player_id: str | None = Query(default=None),
    player: str | None = Query(default=None),
):
    pid, pd = await load_player_data(_pick_player_arg(player_id, player))
    return inspect_live_run(pd, player_id=pid)


@router.post("/zone")
async def director_apply_zone(req: DirectorZoneApplyReq):
    async with locked_player_data(_pick_player_arg(req.player_id, req.player)) as (pid, pd):
        try:
            res = apply_zone_to_live_run(
                pd,
                req.target_zone_idx,
                preset_id=req.preset_id,
                zone_data=req.zone_data,
                seed=req.seed,
                clear_run_on_boss=req.clear_run_on_boss,
                ending_id=req.ending_id,
            )
            await pd.save()
            res["player_id"] = pid
            return res
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e))


@router.post("/splice")
async def director_splice_node(req: DirectorSpliceNodeReq):
    async with locked_player_data(_pick_player_arg(req.player_id, req.player)) as (pid, pd):
        try:
            res = splice_node_into_live_run(
                pd,
                zone_idx=req.zone_idx,
                from_node_id=req.from_node_id,
                template=req.template,
                node_spec=req.node if req.node is not None else req.node_spec,
            )
            await pd.save()
            res["player_id"] = pid
            return res
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e))


@router.post("/node")
async def director_patch_node(req: DirectorNodePatchReq):
    async with locked_player_data(_pick_player_arg(req.player_id, req.player)) as (pid, pd):
        try:
            fields_set = set(req.model_fields_set)
            patch: dict[str, Any] = {}
            for key in (
                "type",
                "stage",
                "next",
                "zone_end",
                "clear_run_on_win",
                "ending_id",
                "custom_rewards",
                "story_pack_id",
                "custom_level_id",
                "delete",
            ):
                if key in fields_set:
                    patch[key] = getattr(req, key)
            res = patch_live_node(
                pd,
                zone_idx=req.zone_idx,
                node_id=req.node_id,
                patch=patch,
            )
            await pd.save()
            res["player_id"] = pid
            return res
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e))


@router.post("/ending")
async def director_set_ending(req: DirectorEndingReq):
    async with locked_player_data(_pick_player_arg(req.player_id, req.player)) as (pid, pd):
        try:
            res = set_live_ending(
                pd,
                ending_id=req.ending_id,
                trigger_victory_settle=req.trigger_victory_settle,
                player_id=pid,
            )
            await pd.save()
            res["player_id"] = pid
            return res
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e))


@router.post("/seed")
async def director_set_seed(req: DirectorSeedReq):
    async with locked_player_data(_pick_player_arg(req.player_id, req.player)) as (pid, pd):
        try:
            res = set_live_seed(
                pd,
                req.seed,
                apply_to_rules=req.apply_to_rules,
            )
            if res.get("applied_to_live"):
                await pd.save()
            res["player_id"] = pid
            return res
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))


@router.get("/archives")
async def director_list_archives():
    return list_run_archives()


@router.post("/archives")
async def director_create_archive(req: DirectorArchiveCreateReq):
    pid, pd = await load_player_data(_pick_player_arg(req.player_id, req.player))
    try:
        archive = archive_run_from_player_data(
            pd,
            player_id=pid,
            title=req.title,
            note=req.note,
            outcome=req.outcome,
            ending_id=req.ending_id,
        )
        return {"ok": True, "player_id": pid, "archive": archive}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


# ---------------------------------------------------------------------------
# Parameterized Archive Endpoints
# ---------------------------------------------------------------------------


@router.get("/archives/{archive_id}")
async def director_get_archive(archive_id: str):
    try:
        return {"ok": True, "archive": get_run_archive(archive_id)}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.get("/archives/{archive_id}/report-card")
async def director_get_report_card(archive_id: str):
    try:
        return get_archive_report_card(archive_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.delete("/archives/{archive_id}")
async def director_delete_archive(archive_id: str):
    try:
        return delete_run_archive(archive_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/archives/{archive_id}/convert-pack")
async def director_convert_archive_to_pack(
    archive_id: str,
    req: DirectorConvertPackReq | None = None,
):
    body = req or DirectorConvertPackReq()
    try:
        return convert_archive_to_pack(
            archive_id,
            pack_id=body.pack_id,
            name=body.name,
            description=body.description,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/archives/{archive_id}/replay")
async def director_replay_archive(
    archive_id: str,
    req: DirectorReplayArchiveReq | None = None,
):
    body = req or DirectorReplayArchiveReq()
    async with locked_player_data(_pick_player_arg(body.player_id, body.player)) as (pid, pd):
        try:
            res = replay_archive(archive_id, pd, mode=body.mode)
            if res.get("applied_to_live"):
                await pd.save()
            res["player_id"] = pid
            return res
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e))
