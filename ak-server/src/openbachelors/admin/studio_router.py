"""FastAPI APIRouter for Studio S1 battle reports and S2 roguelike maker."""

from __future__ import annotations

import asyncio
from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field, StrictInt, model_validator

from .battle_reports import (
    clear_battle_reports,
    delete_battle_report,
    get_battle_report,
    get_stage_leaderboard,
    list_battle_reports,
    save_battle_report,
)
from .rlv2_gm import load_player_data, locked_player_data
from .studio_bundle import (
    activate_campaign_bundle,
    export_campaign_bundle,
    export_studio_bundle,
    get_studio_runtime_payload,
    get_studio_summary,
    import_studio_bundle,
    inspect_campaign,
    validate_studio_bundle,
)
from .studio_chars import (
    apply_custom_char,
    delete_custom_char,
    get_custom_char,
    list_custom_chars,
    save_custom_char,
    search_studio_skills,
    validate_custom_char_combo,
)
from .studio_levels import (
    bind_level_to_carrier,
    compile_aklevel_to_official_leveldata,
    delete_level,
    export_aklevel_to_arksim_v2,
    export_level_to_simulator_dir,
    get_level,
    get_level_runtime_payload,
    get_simulator_bridge_config,
    import_arksim_v2_to_aklevel,
    import_official_leveldata_to_aklevel,
    list_level_bindings,
    list_levels,
    probe_simulator_bridge,
    save_level,
    search_studio_enemies,
    unbind_carrier,
    update_simulator_bridge_config,
)
from .studio_roguelike import (
    apply_pack_to_player_data,
    delete_pack,
    get_pack,
    get_studio_rules,
    get_tech_tree,
    is_studio_hooks_active,
    list_packs,
    save_pack,
    search_studio_stages,
    update_studio_rules,
    update_tech_tree,
)
from .studio_stories import (
    activate_story,
    delete_story,
    get_story,
    list_stories,
    preview_story,
    save_story,
)

router = APIRouter(prefix="/api/admin", tags=["admin-studio"])


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------


class BattleReportOperatorReq(BaseModel):
    model_config = ConfigDict(extra="allow")

    char_id: str
    phys_dmg: float = 0.0
    arts_dmg: float = 0.0
    true_dmg: float = 0.0
    elem_dmg: float = 0.0
    heal: float = 0.0
    dmg_taken: float = 0.0
    hits: int = 0
    skill_dmg: float = 0.0
    skill_sec: float = 0.0
    eff_dmg: float = 0.0
    overkill: float = 0.0


class BattleReportCreateReq(BaseModel):
    model_config = ConfigDict(extra="allow")

    stage_id: str = "unknown_stage"
    mode: str = "NORMAL"
    duration_sec: float = 0.0
    victory: bool = True
    source: str = "manual"
    note: str = ""
    player_id: str = ""
    run_id: str = ""
    operators: list[BattleReportOperatorReq] = Field(default_factory=list)
    timeline: list[dict[str, Any]] | None = None
    skill_windows: list[dict[str, Any]] | None = None


class StudioPackStartBonusReq(BaseModel):
    model_config = ConfigDict(extra="allow")

    gold: StrictInt = 0
    hope: StrictInt = 0
    hp: StrictInt = 0
    shield: StrictInt = 0
    relics: list[str] = Field(default_factory=list)


class StudioPackNodeRewardsReq(BaseModel):
    model_config = ConfigDict(extra="allow")

    gold: StrictInt = 0
    hope: StrictInt = 0
    hp: StrictInt = 0
    shield: StrictInt = 0
    relics: list[str] = Field(default_factory=list)
    tickets: list[str] = Field(default_factory=list)


class StudioPackNodeReq(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str | None = None
    x: StrictInt = 0
    y: StrictInt = 0
    type: str | StrictInt = "BATTLE"
    stage: str = ""
    next: list[str | list[StrictInt] | dict[str, Any]] = Field(default_factory=list)
    zone_end: bool = False
    custom_rewards: StudioPackNodeRewardsReq | None = None
    clear_run_on_win: bool = False
    ending_id: str = ""
    story_pack_id: str = ""
    custom_level_id: str = ""


class StudioPackZoneReq(BaseModel):
    model_config = ConfigDict(extra="allow")

    zone_index: StrictInt | None = None
    name: str | None = None
    nodes: list[StudioPackNodeReq] = Field(default_factory=list)

    @model_validator(mode="before")
    @classmethod
    def _reject_null_zone_index(cls, data: Any) -> Any:
        if isinstance(data, dict) and "zone_index" in data and data["zone_index"] is None:
            raise ValueError("zone_index cannot be null")
        return data


class StudioPackSaveReq(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str | None = None
    name: str | None = None
    description: str = ""
    desc: str | None = None
    theme: str = "rogue_5"
    start_bonus: StudioPackStartBonusReq = Field(default_factory=StudioPackStartBonusReq)
    zones: list[StudioPackZoneReq] = Field(default_factory=list)


class StudioStoryEffectReq(BaseModel):
    model_config = ConfigDict(extra="allow")

    type: str
    value: StrictInt | None = None
    relic_id: str | None = None
    char_id: str | None = None
    flag: str | None = None

    @model_validator(mode="before")
    @classmethod
    def _reject_null_effect_value(cls, data: Any) -> Any:
        if isinstance(data, dict):
            etype = str(data.get("type") or "").strip()
            if etype in ("add_gold", "add_hope", "add_hp", "add_shield"):
                if "value" in data and data["value"] is None:
                    raise ValueError(f"Effect {etype!r} requires a non-null integer value")
                if "value" not in data:
                    raise ValueError(f"Effect {etype!r} requires an integer value")
        return data


class StudioStoryCondReq(BaseModel):
    model_config = ConfigDict(extra="allow")

    min_gold: StrictInt | None = None
    min_hope: StrictInt | None = None
    min_hp: StrictInt | None = None
    min_shield: StrictInt | None = None
    require_flag: str | None = None
    forbid_flag: str | None = None

    @model_validator(mode="before")
    @classmethod
    def _reject_null_numeric_cond(cls, data: Any) -> Any:
        if isinstance(data, dict):
            for key in ("min_gold", "min_hope", "min_hp", "min_shield"):
                if key in data and data[key] is None:
                    raise ValueError(f"Condition {key!r} cannot be null")
        return data


class StudioStoryChoiceReq(BaseModel):
    model_config = ConfigDict(extra="allow")

    choice_id: str = ""
    label: str = ""
    title: str | None = None
    desc: str | None = None
    description: str | None = None
    hint: str = ""
    next_scene_id: str | None = None
    cond: StudioStoryCondReq | None = None
    effects: list[StudioStoryEffectReq] = Field(default_factory=list)


class StudioStorySceneReq(BaseModel):
    model_config = ConfigDict(extra="allow")

    scene_id: str = ""
    title: str = ""
    body: str = ""
    carrier_scene_id: str | None = None
    choices: list[StudioStoryChoiceReq] = Field(default_factory=list)


class StudioStorySaveReq(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str | None = None
    name: str | None = None
    schema_: str | None = Field(default=None, alias="schema")
    description: str = ""
    desc: str | None = None
    theme: str = "rogue_5"
    entry_scene_id: str | None = None
    scenes: list[StudioStorySceneReq] = Field(default_factory=list)


class StudioCharSaveReq(BaseModel):
    model_config = ConfigDict(extra="allow")

    description: str = ""
    desc: str | None = None


class StudioLevelSaveReq(BaseModel):
    model_config = ConfigDict(extra="allow")

    description: str = ""
    desc: str | None = None


class StudioPackApplyReq(BaseModel):
    player_id: str | None = None


class StudioTechTreeUpdateReq(BaseModel):
    node_id: str | None = None
    enabled: bool | None = None
    set_all: bool | None = None
    enabled_ids: list[str] | None = None


class StudioRulesUpdateReq(BaseModel):
    endless_mode: bool | None = None
    custom_seed: str | None = None
    chaos_blind_shop: bool | None = None
    chaos_locked_squad: bool | None = None
    chaos_gacha_recruit: bool | None = None
    active_pack_id: str | None = None


class StudioStoryPreviewReq(BaseModel):
    player_id: str | None = None


class StudioCharApplyReq(BaseModel):
    player_id: str | None = None
    sync_mods: bool = True
    bind_illust: bool = True
    inject_box: bool = True
    inject_rlv2: bool = False


class StudioCharComboValidateReq(BaseModel):
    model_config = ConfigDict(extra="allow")

    base_char_id: str = ""
    name: str = ""
    skills: list[Any] | None = None
    grafted_skills: list[Any] | None = None
    stats: dict[str, Any] | None = None
    talents: list[Any] | None = None


class StudioBundleExportReq(BaseModel):
    name: str = "ArknightsCS Studio Bundle"
    include_builtin: bool = False
    include_mods: bool = True
    include_tech: bool = True
    include_rules: bool = True


class StudioBundleImportReq(BaseModel):
    bundle: dict[str, Any]
    mode: str = "merge"
    dry_run: bool = False
    trigger_reload: bool = True


class StudioCampaignInspectReq(BaseModel):
    pack_id: str


class StudioCampaignExportReq(BaseModel):
    pack_id: str
    name: str = ""
    description: str = ""
    include_tech: bool = True
    include_rules: bool = True


class StudioCampaignActivateReq(BaseModel):
    bundle: dict[str, Any]
    player_id: str | None = None
    player: str | None = None
    apply_live: bool = False


class StudioLevelBindReq(BaseModel):
    stage_id: str = ""
    level_key: str = ""


class StudioSimulatorConfigReq(BaseModel):
    simulator_host: str | None = None
    use_https: bool | None = None
    export_dir: str | None = None
    notes: str | None = None


class StudioSimulatorProbeReq(BaseModel):
    simulator_host: str | None = None
    use_https: bool | None = None


class StudioExportToSimReq(BaseModel):
    export_dir: str | None = None
    overwrite: bool = False


def _normalize_desc_alias(payload: dict[str, Any]) -> dict[str, Any]:
    out = dict(payload)
    desc_val = out.pop("desc", None)
    if not str(out.get("description") or "").strip() and desc_val is not None:
        out["description"] = str(desc_val)
    return out


def _normalize_char_desc_alias(payload: dict[str, Any]) -> dict[str, Any]:
    out = dict(payload)
    description_val = out.pop("description", None)
    if not str(out.get("desc") or "").strip() and description_val is not None:
        out["desc"] = str(description_val)
    return out


# ---------------------------------------------------------------------------
# S1: Battle Reports (/api/admin/reports*)
# ---------------------------------------------------------------------------


@router.get("/reports")
async def studio_list_reports(limit: int = Query(default=50, ge=1, le=200)):
    return list_battle_reports(limit=limit)


@router.post("/reports")
async def studio_create_report(req: BattleReportCreateReq):
    try:
        report = save_battle_report(req.model_dump())
        return {"ok": True, "report": report}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/reports/clear")
async def studio_clear_reports():
    return clear_battle_reports()


@router.get("/reports/leaderboard")
@router.get("/studio/reports/leaderboard")
async def studio_reports_leaderboard(
    stage_id: str = Query(default=""),
    victory_only: bool = Query(default=False),
    limit: int = Query(default=20, ge=1, le=200),
):
    return get_stage_leaderboard(
        stage_id=stage_id,
        victory_only=victory_only,
        limit=limit,
    )


@router.get("/reports/{report_id}")
async def studio_get_report(report_id: str):
    try:
        report = get_battle_report(report_id)
        return {"ok": True, "report": report}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.delete("/reports/{report_id}")
async def studio_delete_report(report_id: str):
    try:
        return delete_battle_report(report_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


# ---------------------------------------------------------------------------
# S2: Roguelike Maker (/api/admin/studio/*)
# ---------------------------------------------------------------------------


@router.get("/studio/stages")
async def studio_search_stages(
    theme: str = Query(default=""),
    q: str = Query(default=""),
    kind: str = Query(default=""),
    limit: int = Query(default=60, ge=1, le=200),
):
    return search_studio_stages(theme=theme, q=q, kind=kind, limit=limit)


@router.get("/studio/packs")
async def studio_list_packs():
    return list_packs()


@router.get("/studio/packs/{pack_id}")
async def studio_get_pack(pack_id: str):
    try:
        pack = get_pack(pack_id)
        return {"ok": True, "pack": pack}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/studio/packs")
async def studio_save_pack(req: StudioPackSaveReq):
    try:
        pack = save_pack(_normalize_desc_alias(req.model_dump(exclude_none=True)))
        return {"ok": True, "pack": pack}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/studio/packs/{pack_id}")
async def studio_delete_pack(pack_id: str):
    try:
        return delete_pack(pack_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/studio/packs/{pack_id}/apply")
async def studio_apply_pack(pack_id: str, req: StudioPackApplyReq):
    async with locked_player_data(req.player_id) as (pid, pd):
        try:
            pack, zone_count, node_count = apply_pack_to_player_data(pd, pack_id)
            await pd.save()
            return {
                "ok": True,
                "player_id": pid,
                "pack_id": pack["id"],
                "zone_count": zone_count,
                "node_count": node_count,
                "pack": pack,
            }
        except ValueError as e:
            raise HTTPException(status_code=400, detail=str(e))
        except KeyError as e:
            raise HTTPException(status_code=404, detail=str(e))


@router.get("/studio/tech-tree")
async def studio_get_tech_tree():
    return get_tech_tree()


@router.post("/studio/tech-tree")
async def studio_update_tech_tree(req: StudioTechTreeUpdateReq):
    try:
        return update_tech_tree(
            node_id=req.node_id,
            enabled=req.enabled,
            set_all=req.set_all,
            enabled_ids=req.enabled_ids,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/studio/rules")
async def studio_get_rules():
    return {
        "ok": True,
        "rules": get_studio_rules(),
        "hooks_active": is_studio_hooks_active(),
    }


@router.post("/studio/rules")
async def studio_update_rules(req: StudioRulesUpdateReq):
    try:
        rules = update_studio_rules(req.model_dump(exclude_none=True))
        return {
            "ok": True,
            "rules": rules,
            "hooks_active": is_studio_hooks_active(),
        }
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


# ---------------------------------------------------------------------------
# S3: Custom Story Packs (/api/admin/studio/stories*)
# ---------------------------------------------------------------------------


@router.get("/studio/stories")
async def studio_list_stories():
    return list_stories()


@router.get("/studio/stories/{story_id}")
async def studio_get_story(story_id: str):
    try:
        return {"ok": True, "story": get_story(story_id)}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/studio/stories")
async def studio_save_story(req: StudioStorySaveReq):
    try:
        return {
            "ok": True,
            "story": save_story(
                _normalize_desc_alias(req.model_dump(by_alias=True, exclude_none=True))
            ),
        }
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/studio/stories/{story_id}")
async def studio_delete_story(story_id: str):
    try:
        return delete_story(story_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/studio/stories/{story_id}/activate")
async def studio_activate_story(story_id: str):
    try:
        return activate_story(story_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/studio/stories/{story_id}/preview")
async def studio_preview_story(
    story_id: str,
    req: StudioStoryPreviewReq | None = None,
):
    pd = None
    if req is not None and req.player_id:
        _, pd = await load_player_data(req.player_id)
    try:
        return preview_story(story_id, player_data=pd)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


# ---------------------------------------------------------------------------
# S3: Skills & Custom Operator Profiles (/api/admin/studio/skills, /chars*)
# ---------------------------------------------------------------------------


@router.get("/studio/skills")
async def studio_search_skills(
    q: str = Query(default=""),
    limit: int = Query(default=50, ge=1, le=200),
):
    return search_studio_skills(q=q, limit=limit)


@router.get("/studio/chars")
async def studio_list_chars():
    return list_custom_chars()


@router.post("/studio/chars/validate-combo")
async def studio_validate_char_combo(req: StudioCharComboValidateReq):
    try:
        return validate_custom_char_combo(req.model_dump(exclude_none=True))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/studio/chars/{profile_id}")
async def studio_get_char(profile_id: str):
    try:
        return {"ok": True, "char": get_custom_char(profile_id)}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/studio/chars")
async def studio_save_char(req: StudioCharSaveReq):
    try:
        return {"ok": True, "char": save_custom_char(_normalize_char_desc_alias(req.model_dump(exclude_none=True)))}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/studio/chars/{profile_id}")
async def studio_delete_char(profile_id: str):
    try:
        return delete_custom_char(profile_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/studio/chars/{profile_id}/apply")
async def studio_apply_char(
    profile_id: str,
    req: StudioCharApplyReq | None = None,
):
    body = req or StudioCharApplyReq()
    try:
        if body.inject_box or body.inject_rlv2:
            async with locked_player_data(body.player_id) as (pid, pd):
                result = apply_custom_char(
                    profile_id,
                    player_data=pd,
                    sync_mods=body.sync_mods,
                    bind_illust=body.bind_illust,
                    inject_box=body.inject_box,
                    inject_rlv2=body.inject_rlv2,
                )
                if result.get("box_injected") or result.get("rlv2_injected"):
                    await pd.save()
                result["player_id"] = pid
                return result
        return apply_custom_char(
            profile_id,
            player_data=None,
            sync_mods=body.sync_mods,
            bind_illust=body.bind_illust,
            inject_box=False,
            inject_rlv2=False,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


# ---------------------------------------------------------------------------
# S4: Runtime Payload, Summary & Bundle Export/Validate/Import
# ---------------------------------------------------------------------------


@router.get("/studio/runtime")
async def studio_get_runtime(
    player_id: str | None = Query(default=None),
    run_id: str | None = Query(default=None),
):
    return get_studio_runtime_payload(player_id=player_id, run_id=run_id)


@router.get("/studio/summary")
async def studio_get_summary():
    return get_studio_summary()


@router.post("/studio/bundle/export")
async def studio_export_bundle(req: StudioBundleExportReq | None = None):
    body = req or StudioBundleExportReq()
    return export_studio_bundle(
        name=body.name,
        include_builtin=body.include_builtin,
        include_mods=body.include_mods,
        include_tech=body.include_tech,
        include_rules=body.include_rules,
    )


@router.post("/studio/bundle/validate")
async def studio_validate_bundle(req: dict[str, Any]):
    bundle = (
        req["bundle"]
        if isinstance(req.get("bundle"), dict) and "schema" not in req
        else req
    )
    return validate_studio_bundle(bundle)


@router.post("/studio/bundle/import")
async def studio_import_bundle(req: StudioBundleImportReq):
    try:
        return import_studio_bundle(
            req.bundle,
            mode=req.mode,
            dry_run=req.dry_run,
            trigger_reload=req.trigger_reload,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/studio/campaign/inspect")
async def studio_inspect_campaign(req: StudioCampaignInspectReq):
    try:
        return inspect_campaign(req.pack_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/studio/campaign/export")
async def studio_export_campaign(req: StudioCampaignExportReq):
    try:
        return export_campaign_bundle(
            req.pack_id,
            name=req.name,
            description=req.description,
            include_tech=req.include_tech,
            include_rules=req.include_rules,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/studio/campaign/activate")
async def studio_activate_campaign(req: StudioCampaignActivateReq):
    target_pid = req.player_id or req.player
    try:
        if req.apply_live:
            async with locked_player_data(target_pid) as (pid, pd):
                res = activate_campaign_bundle(
                    req.bundle,
                    player_data=pd,
                    apply_live=True,
                )
                if res.get("live_applied"):
                    await pd.save()
                res["player_id"] = pid
                return res
        return activate_campaign_bundle(
            req.bundle,
            player_data=None,
            apply_live=False,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


# ---------------------------------------------------------------------------
# S5: Level Editor & External Browser Simulator Bridge
# (Static /levels/* subpaths MUST precede /levels/{level_id})
# ---------------------------------------------------------------------------


@router.get("/studio/enemies")
async def studio_search_enemies(
    q: str = Query(default=""),
    level_type: str = Query(default=""),
    limit: int = Query(default=60, ge=1, le=200),
):
    return search_studio_enemies(q=q, level_type=level_type, limit=limit)


@router.get("/studio/levels")
async def studio_list_levels():
    data = list_levels()
    data["bindings"] = list_level_bindings()["bindings"]
    return data


@router.get("/studio/levels/bindings")
async def studio_list_level_bindings():
    return list_level_bindings()


@router.get("/studio/levels/runtime")
async def studio_get_levels_runtime(
    player_id: str | None = Query(default=None),
    run_id: str | None = Query(default=None),
):
    return get_level_runtime_payload(player_id=player_id, run_id=run_id)


@router.post("/studio/levels/import/official")
async def studio_import_official_level(req: dict[str, Any]):
    try:
        if "mapData" in req:
            raw_official = req
        elif isinstance(req.get("level_json"), dict):
            raw_official = req["level_json"]
        elif isinstance(req.get("level_data"), dict):
            raw_official = req["level_data"]
        elif isinstance(req.get("data"), dict):
            raw_official = req["data"]
        else:
            raw_official = req
        level_id_arg = req.get("level_id")
        if not level_id_arg and raw_official is not req:
            level_id_arg = req.get("id")
        level = import_official_leveldata_to_aklevel(
            raw_official,
            level_id=level_id_arg,
            name=req.get("name"),
        )
        do_save = bool(req.get("save", True)) if raw_official is not req else True
        if do_save:
            level = save_level(level)
        return {"ok": True, "level": level, "saved": do_save}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/studio/levels/import/arksim-v2")
async def studio_import_arksim_v2_level(req: dict[str, Any]):
    try:
        if "stage" in req and "v" in req:
            raw_v2 = req
        elif isinstance(req.get("data"), dict):
            raw_v2 = req["data"]
        elif isinstance(req.get("arksim"), dict):
            raw_v2 = req["arksim"]
        else:
            raw_v2 = req
        level_id_arg = req.get("level_id")
        if not level_id_arg and raw_v2 is not req:
            level_id_arg = req.get("id")
        level = import_arksim_v2_to_aklevel(
            raw_v2,
            level_id=level_id_arg,
            name=req.get("name") if raw_v2 is not req else None,
        )
        do_save = bool(req.get("save", True)) if raw_v2 is not req else True
        if do_save:
            level = save_level(level)
        return {"ok": True, "level": level, "saved": do_save}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/studio/levels/bindings/{stage_id}")
async def studio_unbind_level(stage_id: str):
    try:
        return unbind_carrier(stage_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.get("/studio/levels/{level_id}")
async def studio_get_level(level_id: str):
    try:
        return {"ok": True, "level": get_level(level_id)}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/studio/levels")
async def studio_save_level(req: StudioLevelSaveReq):
    try:
        return {"ok": True, "level": save_level(_normalize_desc_alias(req.model_dump(exclude_none=True)))}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/studio/levels/{level_id}")
async def studio_delete_level(level_id: str):
    try:
        return delete_level(level_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/studio/levels/{level_id}/bind")
async def studio_bind_level(level_id: str, req: StudioLevelBindReq):
    try:
        return bind_level_to_carrier(
            level_id,
            stage_id=req.stage_id,
            level_key=req.level_key,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.get("/studio/levels/{level_id}/compile")
async def studio_compile_level(
    level_id: str,
    level_id_override: str = Query(default=""),
):
    try:
        lvl = get_level(level_id)
        compiled = compile_aklevel_to_official_leveldata(
            lvl,
            level_id_override=level_id_override,
        )
        return {"ok": True, "level_id": lvl["id"], "level_json": compiled}
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.get("/studio/levels/{level_id}/export/arksim-v2")
async def studio_export_level_arksim_v2(level_id: str):
    try:
        lvl = get_level(level_id)
        return export_aklevel_to_arksim_v2(lvl)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.post("/studio/levels/{level_id}/export-to-simulator")
async def studio_export_level_to_sim(
    level_id: str,
    req: StudioExportToSimReq | None = None,
):
    try:
        return export_level_to_simulator_dir(
            level_id,
            export_dir=req.export_dir if req is not None else None,
            overwrite=req.overwrite if req is not None else False,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except KeyError as e:
        raise HTTPException(status_code=404, detail=str(e))


@router.get("/studio/simulator/config")
async def studio_get_sim_config():
    return get_simulator_bridge_config()


@router.post("/studio/simulator/config")
async def studio_update_sim_config(req: StudioSimulatorConfigReq):
    try:
        return update_simulator_bridge_config(req.model_dump(exclude_none=True))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/studio/simulator/probe")
async def studio_probe_sim(req: StudioSimulatorProbeReq | None = None):
    body = req or StudioSimulatorProbeReq()
    try:
        return await asyncio.wait_for(
            asyncio.to_thread(
                probe_simulator_bridge,
                simulator_host=body.simulator_host,
                use_https=body.use_https,
                overall_timeout=3.0,
            ),
            timeout=4.5,
        )
    except asyncio.TimeoutError:
        return {
            "ok": True,
            "reachable": False,
            "host": str(body.simulator_host or ""),
            "port": 0,
            "latency_ms": 4500.0,
            "detail": "Simulator probe timed out",
        }
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
