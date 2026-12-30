"""FastAPI APIRouter for Studio D1/D2/D3 Live Roguelike Director & Run Archives."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, field_validator, model_validator

from .rlv2_gm import load_player_data, locked_player_data
from .studio_director import (
    apply_zone_to_live_run,
    archive_run_from_player_data,
    convert_archive_to_pack,
    delete_run_archive,
    delete_trigger_rule,
    fire_trigger_rule_on_live_run,
    get_archive_report_card,
    get_run_archive,
    get_theme_endings,
    inspect_live_run,
    instantiate_trigger_template,
    list_director_triggers,
    list_run_archives,
    list_zone_presets,
    patch_live_node,
    replay_archive,
    save_trigger_rule,
    set_live_ending,
    set_live_seed,
    splice_node_into_live_run,
    toggle_trigger_rule,
)

router = APIRouter(prefix="/api/admin/studio/director", tags=["admin-director"])


def _pick_player_arg(player_id: str | None = None, player: str | None = None) -> str | None:
    raw = (player_id or player or "").strip()
    return raw or None


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------


def _validate_non_bool_int(v: Any, field_name: str) -> int:
    if v is None or isinstance(v, bool):
        raise ValueError(f"{field_name} must be an integer")
    if isinstance(v, float) and not v.is_integer():
        raise ValueError(f"{field_name} must be an integer")
    return int(v)


class DirectorCoordReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    x: int
    y: int

    @field_validator("x", "y", mode="before")
    @classmethod
    def _check_xy(cls, v: Any) -> int:
        return _validate_non_bool_int(v, "coord")


class DirectorCustomRewardsReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    gold: int | None = None
    hope: int | None = None
    hp: int | None = None
    shield: int | None = None
    relics: list[str] | None = None
    tickets: list[str] | None = None
    scrap: list[str] | None = None
    replace_default_rewards: bool | None = None

    @field_validator("gold", "hope", "hp", "shield", mode="before")
    @classmethod
    def _check_reward_num(cls, v: Any) -> int | None:
        if v is None:
            return None
        return _validate_non_bool_int(v, "custom_rewards")


class DirectorZoneNodeReq(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str | None = None
    index: str | None = None
    x: int | None = None
    y: int | None = None
    pos: DirectorCoordReq | None = None
    type: Any = "BATTLE"
    stage: str | None = None
    next: list[str | DirectorCoordReq] | None = None
    zone_end: bool | None = None
    clear_run_on_win: bool | None = None
    ending_id: str | None = None
    custom_rewards: DirectorCustomRewardsReq | None = None
    story_pack_id: str | None = None
    custom_level_id: str | None = None

    @field_validator("x", "y", mode="before")
    @classmethod
    def _check_node_xy(cls, v: Any) -> int:
        # Reject explicit null or bool for x/y (HTTP 422)
        return _validate_non_bool_int(v, "node coordinate")

    @model_validator(mode="after")
    def _ensure_coord_present(self) -> "DirectorZoneNodeReq":
        if self.pos is None:
            if "x" in self.model_fields_set and self.x is None:
                raise ValueError("node.x cannot be null")
            if "y" in self.model_fields_set and self.y is None:
                raise ValueError("node.y cannot be null")
        return self


class DirectorZoneDataReq(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str | None = None
    preset_id: str | None = None
    nodes: list[DirectorZoneNodeReq] | dict[str, DirectorZoneNodeReq]


class DirectorSpliceNodeSpecReq(BaseModel):
    model_config = ConfigDict(extra="allow")
    x: int | None = None
    y: int | None = None
    type: Any = None
    stage: str | None = None
    zone_end: bool | None = None
    clear_run_on_win: bool | None = None
    ending_id: str | None = None
    custom_rewards: DirectorCustomRewardsReq | None = None
    story_pack_id: str | None = None
    custom_level_id: str | None = None

    @field_validator("x", "y", mode="before")
    @classmethod
    def _check_splice_xy(cls, v: Any) -> int | None:
        if v is None:
            return None
        return _validate_non_bool_int(v, "splice coordinate")


class DirectorZoneApplyReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    player_id: str | None = None
    player: str | None = None
    target_zone_idx: int
    preset_id: str | None = None
    zone_data: DirectorZoneDataReq | None = None
    seed: str | None = None
    clear_run_on_boss: bool = False
    ending_id: str = ""

    @field_validator("target_zone_idx", mode="before")
    @classmethod
    def _check_tz(cls, v: Any) -> int:
        return _validate_non_bool_int(v, "target_zone_idx")


class DirectorSpliceNodeReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    player_id: str | None = None
    player: str | None = None
    zone_idx: int | None = None
    from_node_id: str = ""
    template: str = "boss_shortcut"
    node: DirectorSpliceNodeSpecReq | None = None
    node_spec: DirectorSpliceNodeSpecReq | None = None

    @field_validator("zone_idx", mode="before")
    @classmethod
    def _check_zi(cls, v: Any) -> int | None:
        if v is None:
            return None
        return _validate_non_bool_int(v, "zone_idx")


class DirectorNodePatchReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    player_id: str | None = None
    player: str | None = None
    zone_idx: int
    node_id: str
    type: Any = None
    stage: str | None = None
    next: list[str | DirectorCoordReq] | None = None
    zone_end: bool | None = None
    clear_run_on_win: bool | None = None
    ending_id: str | None = None
    custom_rewards: DirectorCustomRewardsReq | None = None
    story_pack_id: str | None = None
    custom_level_id: str | None = None
    delete: bool = False

    @field_validator("zone_idx", mode="before")
    @classmethod
    def _check_pzi(cls, v: Any) -> int:
        return _validate_non_bool_int(v, "zone_idx")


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
    seed: str | int | None = None
    clear: bool = False
    apply_to_rules: bool = False

    @field_validator("seed", mode="before")
    @classmethod
    def _reject_bool_seed(cls, v: Any) -> Any:
        if isinstance(v, bool):
            raise ValueError("seed cannot be boolean")
        return v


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
    overwrite: bool = False


class DirectorReplayArchiveReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    player_id: str | None = None
    player: str | None = None
    mode: str = "apply_map"
    allow_fallback_pack: bool = False


class DirectorTriggerUpsertReq(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str = ""
    name: str = ""
    enabled: bool = True
    theme: str = ""
    once_per_run: bool = True
    description: str = ""
    when: dict[str, Any]
    then: list[dict[str, Any]]


class DirectorTriggerFromTemplateReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    template_id: str
    rule_id: str = ""
    name: str = ""
    theme: str | None = None
    overwrite: bool = False


class DirectorTriggerToggleReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    enabled: bool


class DirectorTriggerFireReq(BaseModel):
    model_config = ConfigDict(extra="ignore")
    player_id: str | None = None
    player: str | None = None
    force: bool = True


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
            zone_data_dict = (
                req.zone_data.model_dump(exclude_unset=True)
                if req.zone_data is not None
                else None
            )
            res = apply_zone_to_live_run(
                pd,
                req.target_zone_idx,
                preset_id=req.preset_id,
                zone_data=zone_data_dict,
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
            raw_spec = req.node if req.node is not None else req.node_spec
            spec_dict = raw_spec.model_dump(exclude_unset=True) if raw_spec is not None else None
            res = splice_node_into_live_run(
                pd,
                zone_idx=req.zone_idx,
                from_node_id=req.from_node_id,
                template=req.template,
                node_spec=spec_dict,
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
                    val = getattr(req, key)
                    if key == "custom_rewards" and val is not None:
                        val = val.model_dump(exclude_unset=True)
                    elif key == "next" and isinstance(val, list):
                        val = [
                            item.model_dump() if isinstance(item, BaseModel) else item
                            for item in val
                        ]
                    patch[key] = val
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
                clear=req.clear,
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
    async with locked_player_data(_pick_player_arg(req.player_id, req.player)) as (pid, pd):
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
            overwrite=body.overwrite,
        )
    except FileExistsError as e:
        raise HTTPException(status_code=409, detail=str(e))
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
            res = replay_archive(
                archive_id,
                pd,
                mode=body.mode,
                allow_fallback_pack=body.allow_fallback_pack,
            )
            if res.get("applied_to_live"):
                await pd.save()
            res["player_id"] = pid
            return res
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e))


# ---------------------------------------------------------------------------
# 2C-1: Conditional Scripted Trigger Rules Endpoints
# ---------------------------------------------------------------------------


@router.get("/triggers")
async def director_list_triggers(
    player_id: str | None = Query(default=None),
    player: str | None = Query(default=None),
):
    pd = None
    try:
        _, pd = await load_player_data(_pick_player_arg(player_id, player))
    except Exception:
        pd = None
    return list_director_triggers(pd)


@router.post("/triggers")
async def director_upsert_trigger(req: DirectorTriggerUpsertReq):
    try:
        return save_trigger_rule(req.model_dump())
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/triggers/from-template")
async def director_create_trigger_from_template(req: DirectorTriggerFromTemplateReq):
    try:
        return instantiate_trigger_template(
            req.template_id,
            rule_id=req.rule_id,
            name=req.name,
            theme=req.theme,
            overwrite=req.overwrite,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/triggers/{rule_id}/toggle")
async def director_toggle_trigger(rule_id: str, req: DirectorTriggerToggleReq):
    try:
        return toggle_trigger_rule(rule_id, req.enabled)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.delete("/triggers/{rule_id}")
async def director_delete_trigger(rule_id: str):
    try:
        return delete_trigger_rule(rule_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/triggers/{rule_id}/fire")
async def director_fire_trigger(
    rule_id: str,
    req: DirectorTriggerFireReq | None = None,
):
    body = req or DirectorTriggerFireReq()
    async with locked_player_data(_pick_player_arg(body.player_id, body.player)) as (pid, pd):
        try:
            res = fire_trigger_rule_on_live_run(pd, rule_id, force=body.force)
            if res.get("fired"):
                await pd.save()
            res["player_id"] = pid
            return res
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e))
