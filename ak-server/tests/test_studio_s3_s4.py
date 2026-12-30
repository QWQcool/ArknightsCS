"""End-to-end tests for Studio S3 (stories, custom chars) and S4 (bundles, runtime, summary)."""

from __future__ import annotations

import asyncio
import copy
from pathlib import Path
import shutil
import struct
import time
from uuid import uuid4
import zlib

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from openbachelors.admin import battle_reports as br_mod
from openbachelors.admin import mod_sandbox as ms_mod
from openbachelors.admin import slots_and_illusts as si_mod
from openbachelors.admin import studio_bundle as sb_mod
from openbachelors.admin import studio_chars as sc_mod
from openbachelors.admin import studio_roguelike as sr_mod
from openbachelors.admin import studio_stories as ss_mod
from openbachelors.admin import trainer_state as ts_mod
from openbachelors.admin.studio_router import router as studio_router
from openbachelors.app import app as game_app
from openbachelors.const.filepath import MULTI_USER_SAV_DIRPATH, ROGUELIKE_TOPIC_TABLE
from openbachelors.util.const_json_loader import const_json_loader
from openbachelors.util.helper import get_char_num_id
from openbachelors.util.player_data import PlayerData


def _make_tiny_png(width: int = 2, height: int = 2) -> bytes:
    def chunk(ctype: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(ctype + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", crc)

    raw = b"".join(b"\x00" + b"\xff\x00\x00\xff" * width for _ in range(height))
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )


@pytest.fixture()
def isolated_s3_s4(tmp_path, monkeypatch):
    reports_dir = tmp_path / "battle_reports"
    packs_dir = tmp_path / "roguelike_packs"
    stories_dir = tmp_path / "story_packs"
    chars_dir = tmp_path / "custom_chars"
    story_state_path = tmp_path / "story_state.json"
    tech_path = tmp_path / "tech_tree.json"
    rules_path = tmp_path / "runtime_rules.json"
    mods_path = tmp_path / "operator_mods.json"
    illusts_dir = tmp_path / "custom_illusts"
    trainer_path = tmp_path / "trainer_state.json"

    illusts_dir.mkdir(parents=True, exist_ok=True)
    (illusts_dir / "_placeholder.png").write_bytes(_make_tiny_png())
    (illusts_dir / "hero_test.png").write_bytes(_make_tiny_png(4, 4))

    monkeypatch.setattr(br_mod, "BATTLE_REPORTS_DIR", reports_dir)
    monkeypatch.setattr(sr_mod, "STUDIO_PACKS_DIR", packs_dir)
    monkeypatch.setattr(sr_mod, "TECH_TREE_PATH", tech_path)
    monkeypatch.setattr(sr_mod, "STUDIO_RULES_PATH", rules_path)
    monkeypatch.setattr(ss_mod, "STUDIO_STORIES_DIR", stories_dir)
    monkeypatch.setattr(ss_mod, "STORY_STATE_PATH", story_state_path)
    monkeypatch.setattr(ss_mod, "_TRANSIENT_STORY_OVERRIDES", {})
    monkeypatch.setattr(ss_mod, "_TRANSIENT_STORY_REVISION", 0)
    monkeypatch.setattr(sc_mod, "STUDIO_CHARS_DIR", chars_dir)
    monkeypatch.setattr(ms_mod, "OPERATOR_MODS_PATH", mods_path)
    monkeypatch.setattr(sb_mod, "OPERATOR_MODS_PATH", mods_path)
    monkeypatch.setattr(si_mod, "CUSTOM_ILLUSTS_DIR", illusts_dir)

    old_trainer_path = ts_mod.trainer_state_store._path
    ts_mod.trainer_state_store.set_path(trainer_path)

    yield {
        "tmp_path": tmp_path,
        "reports_dir": reports_dir,
        "packs_dir": packs_dir,
        "stories_dir": stories_dir,
        "chars_dir": chars_dir,
        "story_state_path": story_state_path,
        "tech_path": tech_path,
        "rules_path": rules_path,
        "mods_path": mods_path,
        "illusts_dir": illusts_dir,
        "trainer_path": trainer_path,
    }

    ts_mod.trainer_state_store.set_path(old_trainer_path)


@pytest.fixture()
def studio_client(isolated_s3_s4):
    mini_app = FastAPI()
    mini_app.include_router(studio_router)
    with TestClient(mini_app) as client:
        yield client


@pytest.fixture()
def test_player_id():
    pid = f"pytest_s3s4_{int(time.time())}_{uuid4().hex[:6]}"
    yield pid
    sav_dir = Path(MULTI_USER_SAV_DIRPATH) / pid
    if sav_dir.exists():
        shutil.rmtree(sav_dir, ignore_errors=True)


def _create_real_rlv2_run(player_id: str, theme: str = "rogue_5") -> PlayerData:
    headers = {"secret": player_id}
    with TestClient(game_app) as gclient:
        r1 = gclient.post(
            "/rlv2/createGame",
            json={"theme": theme, "mode": "NORMAL", "modeGrade": 0},
            headers=headers,
        )
        assert r1.status_code == 200, r1.text
        assert (
            gclient.post("/rlv2/chooseInitialRelic", json={"select": "0"}, headers=headers).status_code
            == 200
        )
        assert (
            gclient.post(
                "/rlv2/chooseInitialRecruitSet",
                json={"select": "recruit_group_1"},
                headers=headers,
            ).status_code
            == 200
        )
        assert gclient.post("/rlv2/finishEvent", json={}, headers=headers).status_code == 200
    return asyncio.run(PlayerData.create(player_id=player_id))


# ---------------------------------------------------------------------------
# S3: Story CRUD, Carrier Binding, Preview, Activate & Branching Lifecycle
# ---------------------------------------------------------------------------


def test_stories_crud_builtin_protection_preview_and_activate(
    isolated_s3_s4, studio_client, test_player_id
):
    res = studio_client.get("/api/admin/studio/stories")
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert body["active_story_id"] == ""
    by_id = {s["id"]: s for s in body["stories"]}
    assert {"rhodes_night_archive", "babel_black_market"}.issubset(by_id.keys())
    assert by_id["rhodes_night_archive"]["builtin"] is True

    # Reject deleting or overwriting built-ins
    assert studio_client.delete("/api/admin/studio/stories/rhodes_night_archive").status_code == 400
    ow_res = studio_client.post(
        "/api/admin/studio/stories",
        json={
            "schema": "akstory/v1",
            "id": "rhodes_night_archive",
            "name": "hack",
            "scenes": [
                {
                    "scene_id": "s0",
                    "title": "t",
                    "body": "b",
                    "choices": [{"choice_id": "c0", "label": "ok"}],
                }
            ],
        },
    )
    assert ow_res.status_code == 400

    # Save custom story
    save_res = studio_client.post(
        "/api/admin/studio/stories",
        json={
            "schema": "akstory/v1",
            "id": "custom_tea_party",
            "name": "午夜茶会",
            "theme": "rogue_5",
            "entry_scene_id": "tea_entry",
            "scenes": [
                {
                    "scene_id": "tea_entry",
                    "title": "茶会邀请",
                    "body": "欢迎{{captain}}，当前源石锭 {{gold}}。",
                    "choices": [
                        {
                            "choice_id": "sip",
                            "label": "品茶",
                            "effects": [{"type": "add_hope", "value": 3}],
                        },
                        {
                            "choice_id": "leave",
                            "label": "离开",
                            "effects": [],
                        },
                    ],
                }
            ],
        },
    )
    assert save_res.status_code == 200
    assert save_res.json()["story"]["builtin"] is False

    # Preview binds real official rogue_5 carrier scene & choices
    pd = _create_real_rlv2_run(test_player_id, theme="rogue_5")
    pd["rlv2"]["current"]["player"]["property"]["gold"] = 77
    asyncio.run(pd.save())

    prev = studio_client.post(
        "/api/admin/studio/stories/custom_tea_party/preview",
        json={"player_id": test_player_id},
    )
    assert prev.status_code == 200
    prev_body = prev.json()
    scene0 = prev_body["scenes"][0]
    ro5_scenes = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"]["rogue_5"]["choiceScenes"]
    assert scene0["carrier_scene_id"] in ro5_scenes
    assert "77" in scene0["body"]
    assert "博士" in scene0["body"] or str(pd["status"]["nickName"]) in scene0["body"]

    # Activate & inspect /api/admin/studio/runtime
    act = studio_client.post("/api/admin/studio/stories/custom_tea_party/activate")
    assert act.status_code == 200
    assert act.json()["active_story_id"] == "custom_tea_party"
    assert act.json()["revision"] == 1

    rt = studio_client.get("/api/admin/studio/runtime").json()
    assert rt["ok"] is True
    assert rt["active_story_id"] == "custom_tea_party"
    assert rt["revision"] == 1
    assert scene0["carrier_scene_id"] in rt["scene_overrides"]

    # Deactivate via __none__
    deact = studio_client.post("/api/admin/studio/stories/__none__/activate")
    assert deact.status_code == 200
    assert deact.json()["active_story_id"] == ""
    assert deact.json()["runtime_scene_overrides"] == {}
    assert deact.json()["revision"] == 2

    # Delete custom story
    assert studio_client.delete("/api/admin/studio/stories/custom_tea_party").status_code == 200
    assert studio_client.get("/api/admin/studio/stories/custom_tea_party").status_code == 404


def test_story_branching_lifecycle_real_player_data_overlay_json(
    isolated_s3_s4, test_player_id
):
    pd = _create_real_rlv2_run(test_player_id, theme="rogue_5")
    cur = pd["rlv2"]["current"]
    player = cur["player"]

    # Strict no-op when inactive
    player["pending"] = [{"index": "e_31", "type": "SCENE", "content": {"scene": {"id": "orig"}}}]
    assert ss_mod.on_rlv2_move_to_story(pd) is False
    assert ss_mod.on_rlv2_select_choice_story(pd, "choice_leave", None) is False
    assert player["pending"].copy()[0]["content"]["scene"]["id"] == "orig"

    # Activate built-in rhodes_night_archive (scene_entry -> scene_vault)
    ss_mod.activate_story("rhodes_night_archive")
    player["property"]["gold"] = 15
    hope_before = int(player["property"]["population"]["max"])
    shield_before = int(player["property"]["shield"])
    relics_before = len(cur["inventory"]["relic"].copy())

    assert ss_mod.on_rlv2_move_to_story(pd) is True
    assert player["state"] == "PENDING"
    pending_entry = player["pending"].copy()
    assert pending_entry[0]["type"] == "SCENE"
    entry_choices = pending_entry[0]["content"]["scene"]["choices"]

    story_ctx = cur["game"]["_studio_story_ctx"].copy()
    unlock_carrier = next(
        k for k, v in story_ctx["choice_map"].items() if v == "c_unlock_vault"
    )
    # min_gold: 10 satisfied (gold == 15) -> enabled (1)
    assert entry_choices[unlock_carrier] == 1

    # Unmapped choice falls back cleanly (returns False)
    assert ss_mod.on_rlv2_select_choice_story(pd, "choice_not_mapped", None) is False

    # Re-validate unmet condition: if gold drops below min_gold, return True no-op without mutating state
    player["property"]["gold"] = 5
    assert ss_mod.on_rlv2_select_choice_story(pd, unlock_carrier, None) is True
    assert int(player["property"]["gold"]) == 5
    assert cur["game"]["_studio_story_ctx"].copy()["scene_id"] == "scene_entry"
    player["property"]["gold"] = 15

    # Select c_unlock_vault -> gold -10, flag opened_vault=True, transition to scene_vault
    assert ss_mod.on_rlv2_select_choice_story(pd, unlock_carrier, None) is True
    assert int(player["property"]["gold"]) == 5
    assert player["state"] == "PENDING"
    vault_ctx = cur["game"]["_studio_story_ctx"].copy()
    assert vault_ctx["scene_id"] == "scene_vault"
    assert vault_ctx["flags"]["opened_vault"] is True

    take_carrier = next(
        k for k, v in vault_ctx["choice_map"].items() if v == "c_take_relic"
    )
    # require_flag: opened_vault satisfied -> enabled (1)
    assert player["pending"].copy()[0]["content"]["scene"]["choices"][take_carrier] == 1

    leave_called = {"count": 0}

    class _FakeMgr:
        theme_id = "rogue_5"

        def leave_node(self):
            leave_called["count"] += 1

    # Select terminal choice c_take_relic -> +random relic, +2 hope, WAIT_MOVE, leave_node()
    player["cursor"]["position"] = {"x": 0, "y": 0}
    assert ss_mod.on_rlv2_select_choice_story(pd, take_carrier, _FakeMgr()) is True
    assert leave_called["count"] == 1
    assert player["state"] == "WAIT_MOVE"
    assert player["pending"].copy() == []
    assert "_studio_story_ctx" not in cur["game"]
    assert int(player["property"]["population"]["max"]) == hope_before + 2
    assert len(cur["inventory"]["relic"].copy()) == relics_before + 1

    # Now test babel_black_market -> grant_special_op (char_618_acrbot)
    ss_mod.activate_story("babel_black_market")
    player["property"]["hp"]["current"] = 10
    player["cursor"]["position"] = None
    player["pending"] = [{"index": "e_31", "type": "SCENE", "content": {"scene": {"id": "orig"}}}]
    assert ss_mod.on_rlv2_move_to_story(pd) is True
    m_ctx = cur["game"]["_studio_story_ctx"].copy()
    pact_carrier = next(k for k, v in m_ctx["choice_map"].items() if v == "c_blood_pact")
    assert ss_mod.on_rlv2_select_choice_story(pd, pact_carrier, None) is True
    assert int(player["property"]["hp"]["current"]) == 9

    vip_ctx = cur["game"]["_studio_story_ctx"].copy()
    hire_carrier = next(k for k, v in vip_ctx["choice_map"].items() if v == "c_hire_acrbot")
    assert ss_mod.on_rlv2_select_choice_story(pd, hire_carrier, _FakeMgr()) is True
    rlv2_chars = cur["troop"]["chars"].copy()
    assert any(c.get("charId") == "char_618_acrbot" for c in rlv2_chars.values())
    assert int(player["property"]["shield"]) == shield_before


def test_story_select_choice_route_hook_on_game_app(isolated_s3_s4, test_player_id):
    pd = _create_real_rlv2_run(test_player_id, theme="rogue_5")
    ss_mod.activate_story("rhodes_night_archive")
    cur = pd["rlv2"]["current"]
    cur["player"]["property"]["gold"] = 20
    cur["player"]["pending"] = [{"index": "e_31", "type": "SCENE", "content": {"scene": {"id": "x"}}}]
    assert ss_mod.on_rlv2_move_to_story(pd) is True
    story_ctx = cur["game"]["_studio_story_ctx"].copy()
    read_notes_cid = next(k for k, v in story_ctx["choice_map"].items() if v == "c_read_notes")
    shield_before = int(cur["player"]["property"]["shield"])
    asyncio.run(pd.save())

    # Route /rlv2/selectChoice invokes _try_story_select_choice before stock logic
    headers = {"secret": test_player_id}
    with TestClient(game_app) as gclient:
        res = gclient.post(
            "/rlv2/selectChoice",
            json={"choice": read_notes_cid},
            headers=headers,
        )
        assert res.status_code == 200, res.text

    pd_after = asyncio.run(PlayerData.create(player_id=test_player_id))
    assert int(pd_after["rlv2"]["current"]["player"]["property"]["shield"]) == shield_before + 2
    assert pd_after["rlv2"]["current"]["player"]["pending"].copy() == []
    assert pd_after["rlv2"]["current"]["player"]["state"] == "WAIT_MOVE"


# ---------------------------------------------------------------------------
# S3: Custom Chars, Skill Search, Apply & Battle Report Name Enrichment
# ---------------------------------------------------------------------------


def test_custom_chars_skills_apply_runtime_and_report_enrichment(
    isolated_s3_s4, studio_client, test_player_id
):
    # Skill search
    sk_res = studio_client.get("/api/admin/studio/skills?q=acrbot&limit=10")
    assert sk_res.status_code == 200
    sk_body = sk_res.json()
    assert sk_body["ok"] is True
    assert sk_body["total"] >= 1
    assert any(s["skill_id"] == "skchr_acrbot_1" for s in sk_body["skills"])

    # Built-in prototypes & protection
    chars_res = studio_client.get("/api/admin/studio/chars")
    assert chars_res.status_code == 200
    by_id = {c["id"]: c for c in chars_res.json()["chars"]}
    assert {"overdrive_ironhide", "apex_touch_ex"}.issubset(by_id.keys())
    assert studio_client.delete("/api/admin/studio/chars/overdrive_ironhide").status_code == 400

    # Clamp parity with mod_sandbox.clamp_mod_entry
    sample_stats = {"atk_mult": 4.25, "cost_delta": -7, "init_sp_add": 30, "note": "parity"}
    assert sc_mod._clamp_stats(sample_stats) == ms_mod.clamp_mod_entry(sample_stats)

    # Save custom user char overriding char_618_acrbot custom_name
    save_res = studio_client.post(
        "/api/admin/studio/chars",
        json={
            "schema": "akchar/v1",
            "id": "ironhide_prime",
            "custom_name": "铁皮·零号机",
            "title": "自定义测试体",
            "desc": "挂载双技能",
            "base_char_id": "char_618_acrbot",
            "illust_png": "hero_test.png",
            "grafted_skills": ["skchr_acrbot_1", "skchr_acmedc_1"],
            "stats": {"atk_mult": 5.0, "hp_mult": 3.0, "cost_delta": -10},
        },
    )
    assert save_res.status_code == 200
    assert save_res.json()["char"]["builtin"] is False

    # User profile overrides built-in name in runtime payload and battle_reports enrichment
    name_map = sc_mod.get_custom_char_name_map()
    assert name_map["char_618_acrbot"] == "铁皮·零号机"
    rt = studio_client.get("/api/admin/studio/runtime").json()
    assert rt["char_names"]["char_618_acrbot"] == "铁皮·零号机"

    rpt = br_mod.save_battle_report(
        {
            "stage_id": "main_01-07",
            "duration_sec": 20.0,
            "operators": [{"char_id": "char_618_acrbot", "phys_dmg": 10000}],
        }
    )
    assert rpt["operators"][0]["name"] == "铁皮·零号机"

    # Apply across mods + illust + box + rlv2 on real PlayerData
    _create_real_rlv2_run(test_player_id, theme="rogue_5")
    apply_res = studio_client.post(
        "/api/admin/studio/chars/ironhide_prime/apply",
        json={
            "player_id": test_player_id,
            "sync_mods": True,
            "bind_illust": True,
            "inject_box": True,
            "inject_rlv2": True,
        },
    )
    assert apply_res.status_code == 200, apply_res.text
    ab = apply_res.json()
    assert ab["ok"] is True
    assert ab["illust_bound"] is True
    assert ab["box_injected"] is True
    assert ab["rlv2_injected"] is True
    assert ab["mod_result"]["mod"]["atk_mult"] == 5.0

    # Verify illust override persisted + reload_illusts command queued
    cfg = si_mod._load_illust_config()
    assert cfg["overrides"]["illust_char_618_acrbot_1"] == "hero_test.png"
    assert cfg["overrides"]["illust_char_618_acrbot_2"] == "hero_test.png"
    cmds = ts_mod.trainer_state_store.get_state()["pending_commands"]
    assert any(c.get("command") == "reload_illusts" for c in cmds)

    # Verify box & rlv2 grafted skills persisted
    pd_after = asyncio.run(PlayerData.create(player_id=test_player_id))
    box_key = str(get_char_num_id("char_618_acrbot"))
    box_skills = [s["skillId"] for s in pd_after["troop"]["chars"][box_key]["skills"].copy()]
    assert box_skills == ["skchr_acrbot_1", "skchr_acmedc_1"]
    rlv2_char = pd_after["rlv2"]["current"]["troop"]["chars"][ab["rlv2_inst_id"]].copy()
    assert [s["skillId"] for s in rlv2_char["skills"]] == ["skchr_acrbot_1", "skchr_acmedc_1"]

    # Delete custom char -> builtin name takes back over
    assert studio_client.delete("/api/admin/studio/chars/ironhide_prime").status_code == 200
    assert sc_mod.get_custom_char_name_map()["char_618_acrbot"] == "超载铁皮 Mk.II"


def test_story_hint_preserved_and_non_encounter_skipped(isolated_s3_s4, studio_client):
    res = studio_client.post(
        "/api/admin/studio/stories",
        json={
            "schema": "akstory/v1",
            "id": "hint_story_01",
            "name": "Hint Test",
            "desc": "via desc alias",
            "theme": "rogue_5",
            "scenes": [
                {
                    "scene_id": "s0",
                    "title": "Start",
                    "body": "Body {{captain}}",
                    "choices": [
                        {
                            "choice_id": "c0",
                            "label": "Act",
                            "hint": "Cost hint for {{captain}}",
                        }
                    ],
                }
            ],
        },
    )
    assert res.status_code == 200
    assert res.json()["story"]["description"] == "via desc alias"
    assert res.json()["story"]["scenes"][0]["choices"][0]["hint"] == "Cost hint for {{captain}}"

    prev = studio_client.post("/api/admin/studio/stories/hint_story_01/preview").json()
    assert prev["scenes"][0]["choices"][0]["hint"] == "Cost hint for 博士"

    # Skip REST (16), WISH (512), SACRIFICE (1024), BOSS/FINAL (4) nodes
    ss_mod.activate_story("hint_story_01")
    for ntype in (4, 16, 512, 1024):
        fake_pd = {
            "rlv2": {
                "current": {
                    "game": {"theme": "rogue_5"},
                    "player": {
                        "state": "PENDING",
                        "cursor": {"zone": 1000, "position": {"x": 0, "y": 0}},
                        "pending": [{"index": "e_1", "type": "SCENE", "content": {"scene": {"id": "stock_scene"}}}],
                        "property": {"gold": 10, "shield": 0, "hp": {"current": 5, "max": 5}, "population": {"cost": 0, "max": 4}},
                    },
                    "map": {"zones": {"1000": {"nodes": {"0": {"type": ntype}}}}},
                }
            }
        }
        assert ss_mod.on_rlv2_move_to_story(fake_pd) is False
        assert fake_pd["rlv2"]["current"]["player"]["pending"][0]["content"]["scene"]["id"] == "stock_scene"


# ---------------------------------------------------------------------------
# S4: Bundle Export/Validate/Import, Summary & Port Isolation
# ---------------------------------------------------------------------------


def test_bundle_roundtrip_summary_and_port_isolation(isolated_s3_s4, studio_client):
    # Populate one item of each kind
    studio_client.post(
        "/api/admin/studio/packs",
        json={
            "id": "s4_pack",
            "name": "S4 Pack",
            "theme": "rogue_5",
            "zones": [{"zone_index": 1, "nodes": [{"x": 0, "y": 0, "type": "SHOP"}]}],
        },
    )
    studio_client.post(
        "/api/admin/studio/stories",
        json={
            "schema": "akstory/v1",
            "id": "s4_story",
            "name": "S4 Story",
            "theme": "rogue_5",
            "scenes": [
                {
                    "scene_id": "s0",
                    "title": "t",
                    "body": "b",
                    "choices": [{"choice_id": "c0", "label": "ok"}],
                }
            ],
        },
    )
    studio_client.post(
        "/api/admin/studio/chars",
        json={
            "schema": "akchar/v1",
            "id": "s4_char",
            "custom_name": "S4 Char",
            "base_char_id": "char_618_acrbot",
            "grafted_skills": ["skchr_acrbot_1"],
            "stats": {"atk_mult": 2.0},
        },
    )
    ms_mod.upsert_operator_mod("char_002_amiya", overrides={"atk_mult": 3.0})
    sr_mod.update_tech_tree(enabled_ids=["eco_start_gold_30", "cmb_start_shield_10"])
    sr_mod.update_studio_rules({"endless_mode": True, "custom_seed": "s4_seed"})
    br_mod.save_battle_report(
        {"stage_id": "main_01-07", "duration_sec": 10.0, "operators": []}
    )

    # Summary reflects everything
    summary = studio_client.get("/api/admin/studio/summary").json()
    assert summary["ok"] is True
    assert summary["packs_count"] == 4  # 3 builtin + 1 user
    assert summary["stories_count"] == 3  # 2 builtin + 1 user
    assert summary["chars_count"] == 3  # 2 builtin + 1 user
    assert summary["reports_count"] == 1
    assert summary["tech_enabled"] == 2
    assert summary["tech_total"] == 20
    assert summary["mods_count"] == 1
    assert summary["mods_revision"] == 1
    assert summary["rules"]["custom_seed"] == "s4_seed"

    # Export bundle
    exp = studio_client.post(
        "/api/admin/studio/bundle/export",
        json={"name": "My S4 Export", "include_builtin": False},
    )
    assert exp.status_code == 200
    bundle = exp.json()
    assert bundle["schema"] == "akbundle/v1"
    assert bundle["sha256"] == sb_mod.compute_bundle_sha256(bundle["payload"])

    # Validate clean bundle (reports existing conflicts)
    val = studio_client.post("/api/admin/studio/bundle/validate", json=bundle)
    assert val.status_code == 200
    assert val.json()["ok"] is True
    assert val.json()["sha256_ok"] is True
    assert len(val.json()["conflicts"]) >= 4

    # Tampered SHA256 rejected
    bad_bundle = copy.deepcopy(bundle)
    bad_bundle["sha256"] = "0" * 64
    bad_val = studio_client.post("/api/admin/studio/bundle/validate", json=bad_bundle)
    assert bad_val.status_code == 200
    assert bad_val.json()["ok"] is False
    assert bad_val.json()["sha256_ok"] is False

    # Dry-run import
    dry = studio_client.post(
        "/api/admin/studio/bundle/import",
        json={"bundle": bundle, "mode": "merge", "dry_run": True},
    )
    assert dry.status_code == 200
    assert dry.json()["dry_run"] is True

    # Delete s4_story & merge-import back
    studio_client.delete("/api/admin/studio/stories/s4_story")
    assert studio_client.get("/api/admin/studio/stories/s4_story").status_code == 404
    imp = studio_client.post(
        "/api/admin/studio/bundle/import",
        json={"bundle": bundle, "mode": "merge", "dry_run": False, "trigger_reload": True},
    )
    assert imp.status_code == 200
    assert imp.json()["imported"]["story_packs"] == ["s4_story"]
    assert imp.json()["reload_queued"] is True
    assert studio_client.get("/api/admin/studio/stories/s4_story").status_code == 200

    # Port isolation: NONE of S3/S4 routes exist on game_app
    with TestClient(game_app) as gclient:
        for path in (
            "/api/admin/studio/stories",
            "/api/admin/studio/skills",
            "/api/admin/studio/chars",
            "/api/admin/studio/runtime",
            "/api/admin/studio/summary",
        ):
            assert gclient.get(path).status_code == 404, f"{path} leaked onto game_app!"
        for path in (
            "/api/admin/studio/bundle/export",
            "/api/admin/studio/bundle/validate",
            "/api/admin/studio/bundle/import",
        ):
            assert gclient.post(path, json={}).status_code == 404, f"{path} leaked!"
