"""FastAPI APIRouter for Studio S1 battle reports and S2 roguelike maker."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from .battle_reports import (
    clear_battle_reports,
    delete_battle_report,
    get_battle_report,
    list_battle_reports,
    save_battle_report,
)
from .rlv2_gm import load_player_data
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

router = APIRouter(prefix="/api/admin", tags=["admin-studio"])


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------


class BattleReportOperatorReq(BaseModel):
    char_id: str
    phys_dmg: float = 0.0
    arts_dmg: float = 0.0
    true_dmg: float = 0.0
    elem_dmg: float = 0.0
    heal: float = 0.0
    dmg_taken: float = 0.0
    hits: int = 0


class BattleReportCreateReq(BaseModel):
    stage_id: str = "unknown_stage"
    mode: str = "NORMAL"
    duration_sec: float = 0.0
    victory: bool = True
    source: str = "manual"
    note: str = ""
    operators: list[BattleReportOperatorReq] = []


class StudioPackSaveReq(BaseModel):
    id: str | None = None
    name: str | None = None
    description: str = ""
    theme: str = "rogue_5"
    start_bonus: dict[str, Any] = {}
    zones: list[dict[str, Any]] = []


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
        pack = save_pack(req.model_dump(exclude_none=True))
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
    pid, pd = await load_player_data(req.player_id)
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
