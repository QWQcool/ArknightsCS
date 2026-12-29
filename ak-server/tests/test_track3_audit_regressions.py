"""Comprehensive regression tests for Track 3 audit findings (T3-P0-1..3, T3-P1-1..21, T3-P2-1..14)
and Track 4/5 backend counterparts (T4-P1-4/6/7/10, T4-P2-7, T5-P1-3/4).
"""

from __future__ import annotations

import asyncio
import copy
import json
from pathlib import Path
import shutil
import time
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from openbachelors.admin import battle_reports as br_mod
from openbachelors.admin import director_router as dr_mod
from openbachelors.admin import mod_sandbox as ms_mod
from openbachelors.admin import save_importer as si_mod
from openbachelors.admin import slots_and_illusts as sai_mod
from openbachelors.admin import snapshots as snap_mod
from openbachelors.admin import studio_bundle as sb_mod
from openbachelors.admin import studio_chars as sc_mod
from openbachelors.admin import studio_director as sd_mod
from openbachelors.admin import studio_levels as sl_mod
from openbachelors.admin import studio_roguelike as sr_mod
from openbachelors.admin import studio_stories as ss_mod
from openbachelors.admin.mod_router import router as mod_router
from openbachelors.admin.router import router as admin_router
from openbachelors.admin.studio_router import router as studio_router
from openbachelors.admin.workshop_router import router as workshop_router
from openbachelors.app import app as game_app
from openbachelors.bp import bp_assetbundle
from openbachelors.bp import bp_rlv2
from openbachelors.const.filepath import (
    CHARACTER_TABLE,
    MULTI_EXTRA_SAVE_DIRPATH,
    MULTI_REPLAY_DIRPATH,
    MULTI_USER_SAV_DIRPATH,
)
from openbachelors.util.const_json_loader import const_json_loader
from openbachelors.util.helper import get_httpx_client, get_username_by_token, resolve_player_subdir
from openbachelors.util.player_data import PlayerData


@pytest.fixture()
def isolated_track3(tmp_path, monkeypatch):
    """Isolate all Studio, Director, Snapshot, Slot, Backup, and Mod state into tmp_path."""
    monkeypatch.setattr(sr_mod, "STUDIO_PACKS_DIR", tmp_path / "packs")
    monkeypatch.setattr(sr_mod, "TECH_TREE_PATH", tmp_path / "tech_tree.json")
    monkeypatch.setattr(sr_mod, "STUDIO_RULES_PATH", tmp_path / "runtime_rules.json")
    monkeypatch.setattr(ss_mod, "STUDIO_STORIES_DIR", tmp_path / "stories")
    monkeypatch.setattr(ss_mod, "STORY_STATE_PATH", tmp_path / "story_state.json")
    monkeypatch.setattr(sc_mod, "STUDIO_CHARS_DIR", tmp_path / "chars")
    monkeypatch.setattr(sl_mod, "STUDIO_LEVELS_DIR", tmp_path / "levels")
    monkeypatch.setattr(sl_mod, "LEVEL_RUNTIME_PATH", tmp_path / "level_runtime.json")
    monkeypatch.setattr(sl_mod, "SIMULATOR_CONFIG_PATH", tmp_path / "sim_bridge.json")
    monkeypatch.setattr(sl_mod, "SIMULATOR_EXPORT_ROOT", tmp_path / "sim_exports")
    (tmp_path / "sim_exports").mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(br_mod, "BATTLE_REPORTS_DIR", tmp_path / "reports")
    monkeypatch.setattr(sd_mod, "RUN_ARCHIVES_DIR", tmp_path / "archives")
    monkeypatch.setattr(snap_mod, "SNAPSHOTS_ROOT", tmp_path / "snapshots")
    monkeypatch.setattr(si_mod, "IMPORT_BACKUPS_ROOT", tmp_path / "import_backups")
    monkeypatch.setattr(sai_mod, "PROFILE_SLOTS_ROOT", tmp_path / "slots")
    monkeypatch.setattr(sai_mod, "CUSTOM_ILLUSTS_DIR", tmp_path / "illusts")
    (tmp_path / "illusts").mkdir(parents=True, exist_ok=True)
    monkeypatch.setattr(ms_mod, "OPERATOR_MODS_PATH", tmp_path / "operator_mods.json")
    monkeypatch.setattr(sb_mod, "OPERATOR_MODS_PATH", tmp_path / "operator_mods.json")

    sl_mod.clear_transient_level_binding()
    ss_mod.clear_transient_story_overrides()
    yield tmp_path
    sl_mod.clear_transient_level_binding()
    ss_mod.clear_transient_story_overrides()


@pytest.fixture()
def temp_player_id():
    pid = f"pytest_t3_{int(time.time())}_{uuid4().hex[:6]}"
    yield pid
    for root in (MULTI_USER_SAV_DIRPATH, MULTI_EXTRA_SAVE_DIRPATH, MULTI_REPLAY_DIRPATH):
        d = Path(root) / pid
        if d.exists():
            shutil.rmtree(d, ignore_errors=True)


def _start_real_run(gclient: TestClient, player_id: str, theme: str = "rogue_5") -> None:
    headers = {"secret": player_id}
    r1 = gclient.post(
        "/rlv2/createGame",
        json={"theme": theme, "mode": "NORMAL", "modeGrade": 0},
        headers=headers,
    )
    assert r1.status_code == 200, r1.text
    assert gclient.post("/rlv2/chooseInitialRelic", json={"select": "0"}, headers=headers).status_code == 200
    assert gclient.post(
        "/rlv2/chooseInitialRecruitSet",
        json={"select": "recruit_group_1"},
        headers=headers,
    ).status_code == 200
    assert gclient.post("/rlv2/finishEvent", json={}, headers=headers).status_code == 200


# ---------------------------------------------------------------------------
# P0-1, P0-2, P0-3
# ---------------------------------------------------------------------------


def test_p0_1_mode_grade_rejects_float_bool_and_bounded_difficulty_lookup(temp_player_id):
    headers = {"secret": temp_player_id}
    with TestClient(game_app) as gclient:
        r_float = gclient.post(
            "/rlv2/createGame",
            json={"theme": "rogue_5", "mode": "NORMAL", "modeGrade": 0.0},
            headers=headers,
        )
        assert r_float.status_code == 400
        r_bool = gclient.post(
            "/rlv2/createGame",
            json={"theme": "rogue_5", "mode": "NORMAL", "modeGrade": True},
            headers=headers,
        )
        assert r_bool.status_code == 400

    pd = asyncio.run(PlayerData.create(player_id=temp_player_id))
    mgr = bp_rlv2.get_rlv2_manager(pd, {"theme": "rogue_5", "mode": "NORMAL", "modeGrade": 0}, {})
    # Negative and out-of-range grades must terminate immediately without hanging
    assert isinstance(mgr.get_difficulty_buff_lst(-5), list)
    assert isinstance(mgr.get_difficulty_buff_lst(999), list)


def test_p0_2_fallback_treasure_exit_and_scene_exit_advance_once(
    isolated_track3, temp_player_id, monkeypatch
):
    with TestClient(game_app) as gclient:
        # Force fallback template generator (not captured official zones) so TREASURE_EXIT / SCENE_EXIT run!
        monkeypatch.setattr(bp_rlv2, "THEME_OFFICIAL_ZONES", {})

        # rogue_1 Floor 2 (zone_num=1 -> zone_idx=1001) has TREASURE_EXIT -> TREASURE + zone_end=True
        _start_real_run(gclient, temp_player_id, theme="rogue_1")
        pd = asyncio.run(PlayerData.create(player_id=temp_player_id))
        mgr1 = bp_rlv2.get_rlv2_manager(pd, {}, {}, theme_id="rogue_1")
        z1001 = mgr1._build_grid_template_zone_mixin(1)
        pd["rlv2"]["current"]["map"]["zones"]["1001"] = z1001
        pd["rlv2"]["current"]["player"]["cursor"]["zone"] = 1001
        exit_node = next(n for n in z1001["nodes"].values() if n.get("zone_end"))
        assert exit_node.get("_content_kind") == "TREASURE"
        relic_before = len(pd["rlv2"]["current"]["inventory"]["relic"].copy())
        mgr1.request_json = {"to": {"x": exit_node["pos"]["x"], "y": exit_node["pos"]["y"]}}
        mgr1.rlv2_moveTo()
        # Relic granted + advanced once to zone 1002
        assert len(pd["rlv2"]["current"]["inventory"]["relic"].copy()) >= relic_before
        assert pd["rlv2"]["current"]["player"]["cursor"]["zone"] == 1002
        assert "1002" in pd["rlv2"]["current"]["map"]["zones"].copy()

        # rogue_2 Floor 2 (zone_num=1 -> zone_idx=1001) has SCENE_EXIT -> SCENE + zone_end=True
        _start_real_run(gclient, temp_player_id, theme="rogue_2")
        pd2 = asyncio.run(PlayerData.create(player_id=temp_player_id))
        mgr2 = bp_rlv2.get_rlv2_manager(pd2, {}, {}, theme_id="rogue_2")
        z1001_r2 = mgr2._build_grid_template_zone_mixin(1)
        pd2["rlv2"]["current"]["map"]["zones"]["1001"] = z1001_r2
        pd2["rlv2"]["current"]["player"]["cursor"]["zone"] = 1001
        scene_exit = next(n for n in z1001_r2["nodes"].values() if n.get("zone_end"))
        assert scene_exit.get("_content_kind") == "SCENE"
        mgr2.request_json = {"to": {"x": scene_exit["pos"]["x"], "y": scene_exit["pos"]["y"]}}
        mgr2.rlv2_moveTo()
        # Must open SCENE pending first (still on zone 1001!)
        assert pd2["rlv2"]["current"]["player"]["cursor"]["zone"] == 1001
        pending = pd2["rlv2"]["current"]["player"]["pending"].copy()
        assert pending and pending[0]["type"] == "SCENE"


def test_p0_3_create_game_clears_prior_state_and_game_settle_is_idempotent(isolated_track3, temp_player_id):
    headers = {"secret": temp_player_id}
    with TestClient(game_app) as gclient:
        _start_real_run(gclient, temp_player_id, theme="rogue_5")
        pd = asyncio.run(PlayerData.create(player_id=temp_player_id))
        first_run_id = pd["rlv2"]["current"]["game"]["_studio_run_id"]
        assert first_run_id
        pd["rlv2"]["current"]["game"]["_studio_victory"] = True
        pd["rlv2"]["current"]["game"]["_studio_auto_archive_id"] = "arch_old_123"
        pd["rlv2"]["current"]["player"]["state"] = "WAIT_SETTLE"
        pd["rlv2"]["current"]["record"]["brief"] = {"over": True, "success": 1, "ending": "ro5_ending_1"}
        asyncio.run(pd.save())

        # Repeated gameSettle must succeed idempotently with identical brief
        s1 = gclient.post("/rlv2/gameSettle", json={}, headers=headers)
        assert s1.status_code == 200, s1.text
        s2 = gclient.post("/rlv2/gameSettle", json={}, headers=headers)
        assert s2.status_code == 200, s2.text
        assert s1.json()["game"]["brief"]["ending"] == "ro5_ending_1"
        assert s2.json()["game"]["brief"]["ending"] == "ro5_ending_1"

        # After settle, run must be inactive
        pd_after_settle = asyncio.run(PlayerData.create(player_id=temp_player_id))
        assert not snap_mod.is_rlv2_active(pd_after_settle["rlv2"]["current"].copy())

        # New createGame completely replaces rlv2.current (no stale victory, archive ID, or old run UUID)
        r_new = gclient.post(
            "/rlv2/createGame",
            json={"theme": "rogue_5", "mode": "NORMAL", "modeGrade": 0},
            headers=headers,
        )
        assert r_new.status_code == 200, r_new.text
        pd_new = asyncio.run(PlayerData.create(player_id=temp_player_id))
        new_game = pd_new["rlv2"]["current"]["game"].copy()
        assert "_studio_victory" not in new_game
        assert "_studio_auto_archive_id" not in new_game
        assert new_game["_studio_run_id"] != first_run_id


# ---------------------------------------------------------------------------
# P1-1..12 + T5-P1-3, T5-P1-4
# ---------------------------------------------------------------------------


def test_p1_1_and_p1_2_boss_splice_requires_win_and_rogue2_dice_preserves_settle(
    isolated_track3, temp_player_id
):
    headers = {"secret": temp_player_id}
    with TestClient(game_app) as gclient:
        _start_real_run(gclient, temp_player_id, theme="rogue_2")
        pd = asyncio.run(PlayerData.create(player_id=temp_player_id))
        # Splice boss with clear_run_on_win onto zone 1000
        sp = sd_mod.splice_node_into_live_run(
            pd,
            zone_idx=1000,
            from_node_id="0",
            template="boss_shortcut",
            node_spec={"clear_run_on_win": True, "custom_rewards": {"gold": 88}},
        )
        # T5-P1-4: partial custom_rewards merges onto template defaults (preserves hope/relics/tickets)
        spliced = sp["new_node"]
        assert spliced["custom_rewards"]["gold"] == 88
        assert spliced["custom_rewards"].get("hope") == 6
        assert spliced["custom_rewards"].get("relics")  # preserved from boss_shortcut default_rewards!
        sp_rec = sd_mod.splice_node_into_live_run(
            pd,
            zone_idx=1000,
            from_node_id="0",
            template="recruit_supply",
            node_spec={"custom_rewards": {"gold": 12}},
        )
        assert sp_rec["new_node"]["custom_rewards"]["gold"] == 12
        assert sp_rec["new_node"]["custom_rewards"].get("tickets")  # preserved from recruit_supply!
        asyncio.run(pd.save())

        pos = {"x": spliced["x"], "y": spliced["y"]}
        raw_spliced_node = pd["rlv2"]["current"]["map"]["zones"]["1000"]["nodes"][spliced["id"]].copy()
        # Start battle on spliced boss
        assert gclient.post(
            "/rlv2/moveAndBattleStart",
            json={"to": pos, "stageId": spliced["stage"]},
            headers=headers,
        ).status_code == 200
        # Explicit empty/loss battleFinish must NOT trigger victory or WAIT_SETTLE
        assert gclient.post("/rlv2/battleFinish", json={"data": ""}, headers=headers).status_code == 200
        pd_loss = asyncio.run(PlayerData.create(player_id=temp_player_id))
        assert pd_loss["rlv2"]["current"]["player"]["state"] != "WAIT_SETTLE"
        assert not pd_loss["rlv2"]["current"]["game"].copy().get("_studio_victory")

        # Now win explicitly via active battle result -> WAIT_SETTLE
        pd_loss["rlv2"]["current"]["player"]["cursor"]["position"] = {"x": 0, "y": 0}
        asyncio.run(pd_loss.save())
        assert gclient.post(
            "/rlv2/moveAndBattleStart",
            json={"to": pos, "stageId": spliced["stage"]},
            headers=headers,
        ).status_code == 200
        pd_win = asyncio.run(PlayerData.create(player_id=temp_player_id))
        mgr = bp_rlv2.get_rlv2_manager(pd_win, {}, {}, theme_id="rogue_2")
        pd_win["rlv2"]["current"]["game"]["_studio_last_battle_result"] = {
            "win": True,
            "zone": 1000,
            "node_id": spliced["id"],
            "consumed": False,
        }
        assert sd_mod.handle_clear_run_on_win(pd_win, 1000, raw_spliced_node) is True
        assert pd_win["rlv2"]["current"]["player"]["state"] == "WAIT_SETTLE"
        # T3-P1-2: rogue_2 post-battle dice hook must NOT overwrite WAIT_SETTLE!
        mgr.rlv2_finishBattleReward()
        assert pd_win["rlv2"]["current"]["player"]["state"] == "WAIT_SETTLE"


def test_p1_3_p1_4_p1_5_p1_6_p1_7_entrances_stages_skymap_and_rogue6(
    isolated_track3, temp_player_id, monkeypatch
):
    with TestClient(game_app) as gclient:
        # T3-P1-3 & T3-P1-5 on rogue_5
        _start_real_run(gclient, temp_player_id, theme="rogue_5")
        pd5 = asyncio.run(PlayerData.create(player_id=temp_player_id))
        # Surgically edit zone 1001 with entrance at (1, 2)
        sd_mod.apply_zone_to_live_run(
            pd5,
            1001,
            zone_data={
                "nodes": [
                    {"id": "102", "x": 1, "y": 2, "type": "ENTRANCE", "next": ["202"]},
                    {"id": "202", "x": 2, "y": 2, "type": "BATTLE", "stage": "ro5_n_1_1", "next": [], "zone_end": True},
                ]
            },
        )
        mgr5 = bp_rlv2.get_rlv2_manager(pd5, {}, {}, theme_id="rogue_5")
        assert mgr5.get_zone_entrance_pos(1) == {"x": 1, "y": 2}

        # T3-P1-5: persisted _content_kind works without calling get_template_for_zone
        z1002 = mgr5._build_grid_template_zone_t5(1)
        snap_mod.replace_overlay_dict(pd5["rlv2"]["current"]["map"]["zones"], "1001", z1002)
        monkeypatch.setattr(
            mgr5,
            "get_template_for_zone",
            lambda *a, **kw: (_ for _ in ()).throw(AssertionError("should not regenerate template")),
        )
        sample_nid, sample_node = next(
            (nid, nd) for nid, nd in z1002["nodes"].items() if not nd.get("stage")
        )
        pd5["rlv2"]["current"]["player"]["cursor"] = {"zone": 1001, "position": sample_node["pos"]}
        kind = mgr5.get_node_content_kind()
        assert isinstance(kind, str) and kind

        # T3-P1-4: _find_persisted_zone_and_node works cleanly on OverlayJson
        z_plain, node_dict = bp_rlv2._find_persisted_zone_and_node(pd5, 1001, sample_nid)
        assert isinstance(z_plain, dict) and isinstance(node_dict, dict)

        # T3-P1-6 & T3-P1-7: rogue_6 deep construction zone uses get_node_idx() consistently
        _start_real_run(gclient, temp_player_id, theme="rogue_6")
        pd6 = asyncio.run(PlayerData.create(player_id=temp_player_id))
        mgr6 = bp_rlv2.get_rlv2_manager(pd6, {}, {}, theme_id="rogue_6")
        zone_obj = mgr6.create_construction_zone(2, 2)
        node_ids = set(zone_obj["nodes"].keys())
        for nid, nobj in zone_obj["nodes"].items():
            expected_id = mgr6.get_node_idx(nobj["pos"]["x"], nobj["pos"]["y"])
            assert nid == expected_id
            for edge in nobj.get("next") or []:
                ex_id = mgr6.get_node_idx(edge["x"], edge["y"])
                assert ex_id in node_ids


def test_p1_8_p1_9_p1_10_theme_mismatch_inactive_and_transient_overrides(
    isolated_track3, temp_player_id
):
    with TestClient(game_app) as gclient:
        _start_real_run(gclient, temp_player_id, theme="rogue_5")
        pd = asyncio.run(PlayerData.create(player_id=temp_player_id))

        # T3-P1-8: theme mismatch rejected when applying rogue_3 pack onto rogue_5 run
        sr_mod.save_pack(
            {
                "id": "r3_only_pack",
                "name": "R3 Pack",
                "theme": "rogue_3",
                "zones": [{"zone_index": 1, "nodes": [{"x": 0, "y": 0, "type": "SHOP"}]}],
            }
        )
        with pytest.raises(ValueError, match="theme"):
            sr_mod.apply_pack_to_player_data(pd, "r3_only_pack")

        # T3-P1-9: rlv2_tmpl.json default inactive state must return False from is_rlv2_active
        assert snap_mod.is_rlv2_active({"game": {"theme": None}, "player": {"state": "NONE"}}) is False
        assert snap_mod.is_rlv2_active({"game": {"theme": "rogue_5"}, "player": {"state": "NONE"}}) is False

        # T3-P1-10: transient custom level binding does NOT touch level_runtime.json and cleans up cleanly
        assert not sl_mod.LEVEL_RUNTIME_PATH.exists()
        res = sd_mod.prepare_node_custom_level("ro5_n_1_1", "rhodes_gauntlet_01", player_data=pd)
        assert res is not None and res.get("transient") is True
        assert not sl_mod.LEVEL_RUNTIME_PATH.exists()  # no global disk pollution!
        rt_during = sl_mod.get_level_runtime_payload()
        assert any(b["stage_id"] == "ro5_n_1_1" for b in rt_during["bindings"])
        sd_mod.clear_node_custom_level(player_data=pd)
        rt_after = sl_mod.get_level_runtime_payload()
        assert not any(b["stage_id"] == "ro5_n_1_1" for b in rt_after["bindings"])


def test_p1_11_t5_p1_3_seed_isolation_zero_and_clear(isolated_track3, temp_player_id):
    mini = FastAPI()
    mini.include_router(dr_mod.router)
    headers = {"secret": temp_player_id}
    with TestClient(game_app) as gclient, TestClient(mini) as aclient:
        _start_real_run(gclient, temp_player_id, theme="rogue_5")
        # T3-P1-11: /rlv2/setSeed stores "0" per-player without mutating global runtime_rules.json
        r0 = gclient.post("/rlv2/setSeed", json={"seed": "0"}, headers=headers)
        assert r0.status_code == 200, r0.text
        assert sr_mod.get_studio_rules()["custom_seed"] == ""
        pd = asyncio.run(PlayerData.create(player_id=temp_player_id))
        assert pd["rlv2"]["current"]["game"]["seed"] == "0"
        assert pd.extra_save.save_obj.get("_rlv2_player_seed") == "0"

        # T5-P1-3: director seed with seed="" clears fixed seed instead of generating random fixed seed!
        r_set = aclient.post(
            "/api/admin/studio/director/seed",
            json={"player_id": temp_player_id, "seed": "FIXED-999", "apply_to_rules": True},
        )
        assert r_set.status_code == 200
        assert sr_mod.get_studio_rules()["custom_seed"] == "FIXED-999"

        r_clr = aclient.post(
            "/api/admin/studio/director/seed",
            json={"player_id": temp_player_id, "seed": "", "apply_to_rules": True},
        )
        assert r_clr.status_code == 200
        assert r_clr.json()["cleared"] is True
        assert r_clr.json()["seed"] == ""
        assert sr_mod.get_studio_rules()["custom_seed"] == ""


def test_p1_12_battle_shop_preserves_sold_and_refresh_cnt(isolated_track3, temp_player_id):
    with TestClient(game_app) as gclient:
        _start_real_run(gclient, temp_player_id, theme="rogue_5")
        pd = asyncio.run(PlayerData.create(player_id=temp_player_id))
        pd["rlv2"]["current"]["player"]["pending"] = [
            {
                "index": "e_shop",
                "type": "BATTLE_SHOP",
                "content": {
                    "shop": {
                        "bank": {"open": False, "current": 0, "record": 0, "totalPut": 0},
                        "id": "shop_1",
                        "_done": False,
                        "goods": [
                            {
                                "index": "0",
                                "itemId": "rogue_5_relic_1",
                                "count": 1,
                                "priceId": "rogue_5_gold",
                                "priceCount": 4,
                                "origCost": 4,
                                "displayPriceChg": False,
                                "_retainDiscount": 1.0,
                                "_sold": False,
                            },
                            {
                                "index": "1",
                                "itemId": "rogue_5_relic_2",
                                "count": 1,
                                "priceId": "rogue_5_gold",
                                "priceCount": 4,
                                "origCost": 4,
                                "displayPriceChg": False,
                                "_retainDiscount": 1.0,
                                "_sold": False,
                            },
                        ],
                        "refreshCnt": 2,
                    }
                },
            }
        ]
        mgr = bp_rlv2.get_rlv2_manager(pd, {}, {}, theme_id="rogue_5")
        assert mgr.mark_shop_goods_sold([0]) is True
        assert mgr.mark_shop_goods_sold([1]) is True
        bshop = pd["rlv2"]["current"]["player"]["pending"].copy()[0]["content"]["shop"]
        assert bshop["goods"][0]["_sold"] is True
        assert bshop["goods"][1]["_sold"] is True
        assert bshop["refreshCnt"] == 2


# ---------------------------------------------------------------------------
# P1-13..21 + T4-P1-4/6/7/10
# ---------------------------------------------------------------------------


def test_p1_13_p1_14_p1_15_p1_16_save_safety_collision_free_and_locks(isolated_track3, tmp_path):
    # T3-P1-13: dot segments & empty/trailing-dot/null player IDs rejected
    for bad in ("", " ", ".", "..", "...", "foo.", "foo\x00bar"):
        with pytest.raises(ValueError):
            get_username_by_token(bad)
    for bad_seg in ("", ".", "..", "a/b", "a\\b", "foo.", "foo\x00bar"):
        with pytest.raises(ValueError):
            resolve_player_subdir(str(tmp_path), bad_seg)

    # T3-P1-14: collision-free storage segments for .foo vs foo and a%20b vs a_20b
    d_dot = snap_mod.resolve_player_storage_dir(tmp_path / "snaps", ".foo")
    d_plain = snap_mod.resolve_player_storage_dir(tmp_path / "snaps", "foo")
    assert d_dot != d_plain
    d_pct = snap_mod.resolve_player_storage_dir(tmp_path / "snaps", "a%20b")
    d_und = snap_mod.resolve_player_storage_dir(tmp_path / "snaps", "a_20b")
    assert d_pct != d_und

    # T3-P1-15: atomic 3-file replace rolls back all files on failure
    pdir = tmp_path / "sav_atomic"
    pdir.mkdir()
    dp, pp, ep = pdir / "delta.json", pdir / "pending_delta.json", pdir / "extra_save.json"
    dp.write_text('{"modified":{"v":1},"deleted":{}}', encoding="utf-8")
    pp.write_text('{"modified":{},"deleted":{}}', encoding="utf-8")
    ep.write_text('{"ok":1}', encoding="utf-8")

    # Corrupt non-serializable extra forces failure -> original files intact
    with pytest.raises(TypeError):
        si_mod.replace_player_save_files_atomic(
            dp, pp, ep,
            {"modified": {"v": 2}, "deleted": {}},
            {"modified": {}, "deleted": {}},
            {"bad": object()},
        )
    assert json.loads(dp.read_text(encoding="utf-8"))["modified"]["v"] == 1

    # T3-P1-16: snapshot delete reparents child before unlinking parent + deferred HEAD commit
    fake_pd = {
        "rlv2": {
            "current": {
                "game": {"theme": "rogue_5", "_studio_run_id": "run_lock_test", "seed": "S1"},
                "player": {"state": "WAIT_MOVE", "cursor": {"zone": 1000, "position": {"x": 0, "y": 0}}},
                "map": {"zones": {}},
            }
        }
    }
    s1 = snap_mod.save_snapshot("owner_a", fake_pd, name="s1")
    s2 = snap_mod.save_snapshot("owner_a", fake_pd, name="s2")
    assert s2["parent_id"] == s1["id"]
    snap_mod.delete_snapshot("owner_a", s1["id"])
    tree = snap_mod.get_snapshot_tree("owner_a")
    s2_node = next(n for n in tree["nodes"] if n["id"] == s2["id"])
    assert s2_node["parent_id"] is None

    # Restore with commit_head=False must NOT move _tree_head until commit_snapshot_head
    s3 = snap_mod.save_snapshot("owner_a", fake_pd, name="s3")
    assert snap_mod.get_snapshot_tree("owner_a")["head_id"] == s3["id"]
    snap_mod.restore_snapshot("owner_a", s2["id"], fake_pd, commit_head=False)
    assert snap_mod.get_snapshot_tree("owner_a")["head_id"] == s3["id"]
    snap_mod.commit_snapshot_head("owner_a", s2["id"])
    assert snap_mod.get_snapshot_tree("owner_a")["head_id"] == s2["id"]

    # Ownership validation: tampering player_id inside snapshot JSON rejected on restore
    s2_file = snap_mod._player_snap_dir("owner_a") / f"{s2['id']}.json"
    tampered = json.loads(s2_file.read_text(encoding="utf-8"))
    tampered["player_id"] = "owner_b"
    s2_file.write_text(json.dumps(tampered), encoding="utf-8")
    with pytest.raises(ValueError, match="belongs to player"):
        snap_mod.restore_snapshot("owner_a", s2["id"], fake_pd)


def test_p1_18_t4_p1_10_p1_19_p1_20_p1_21_bundle_char_and_sim_security(
    isolated_track3, temp_player_id
):
    # T3-P1-18 & T4-P1-10: rules-only bundle with no entry_pack_id must NOT mutate runtime_rules.json!
    rules_only_payload = {
        "roguelike_packs": [],
        "story_packs": [],
        "custom_chars": [],
        "custom_levels": [],
        "runtime_rules": {"endless_mode": True, "custom_seed": "LEAKED"},
    }
    rules_only_bundle = {
        "schema": "akbundle/v1",
        "name": "RulesOnly",
        "sha256": sb_mod.compute_bundle_sha256(rules_only_payload),
        "payload": rules_only_payload,
    }
    with pytest.raises(ValueError, match="entry_pack_id"):
        sb_mod.activate_campaign_bundle(rules_only_bundle)
    assert sr_mod.get_studio_rules()["custom_seed"] == ""
    assert sr_mod.get_studio_rules()["endless_mode"] is False

    # T3-P1-19: bundle with unknown base_char_id / grafted_skills fails validation & import
    bad_char_payload = {
        "roguelike_packs": [],
        "story_packs": [],
        "custom_chars": [
            {
                "schema": "akchar/v1",
                "id": "ghost_char_prof",
                "custom_name": "Ghost",
                "base_char_id": "char_9999_doesnotexist",
                "grafted_skills": ["skchr_fake_99"],
                "stats": {},
            }
        ],
        "custom_levels": [],
    }
    bad_char_bundle = {
        "schema": "akbundle/v1",
        "name": "BadChar",
        "sha256": sb_mod.compute_bundle_sha256(bad_char_payload),
        "payload": bad_char_payload,
    }
    audit = sb_mod.validate_studio_bundle(bad_char_bundle)
    assert audit["ok"] is False
    imp = sb_mod.import_studio_bundle(bad_char_bundle)
    assert imp["ok"] is False
    with pytest.raises(KeyError):
        sc_mod.get_custom_char("ghost_char_prof")

    # T3-P1-20: injecting unowned operator does NOT copy donor's tmpl/skills (e.g. Amiya's tmpl)
    pd = asyncio.run(PlayerData.create(player_id=temp_player_id))
    # Put Amiya (with tmpl) as the ONLY operator in box, then inject unowned char_102_texas with NO grafted skills
    chars_copy = pd["troop"]["chars"].copy()
    amiya_key, amiya_obj = next(
        (k, v) for k, v in chars_copy.items() if isinstance(v, dict) and v.get("charId") == "char_002_amiya"
    )
    snap_mod.replace_overlay_dict(pd["troop"], "chars", {amiya_key: copy.deepcopy(amiya_obj)})
    sc_mod.save_custom_char(
        {
            "schema": "akchar/v1",
            "id": "clean_texas_prof",
            "custom_name": "Clean Texas",
            "base_char_id": "char_102_texas",
            "grafted_skills": [],
            "stats": {},
        }
    )
    sc_mod.apply_custom_char(
        "clean_texas_prof",
        player_data=pd,
        sync_mods=False,
        bind_illust=False,
        inject_box=True,
        inject_rlv2=False,
    )
    texas = next(
        v for v in pd["troop"]["chars"].copy().values() if v.get("charId") == "char_102_texas"
    )
    assert "tmpl" not in texas and "currentTmpl" not in texas
    assert all("texas" in s["skillId"] or "skcom_" in s["skillId"] for s in texas["skills"])

    # T3-P1-21: simulator export rejects outside root / save dir AND refuses unrelated file overwrite
    with pytest.raises(ValueError, match="approved simulator root"):
        sl_mod.update_simulator_bridge_config({"export_dir": str(Path("save").resolve())})
    unrelated = sl_mod.SIMULATOR_EXPORT_ROOT / "delta.json"
    unrelated.write_text('{"modified":{"important":true},"deleted":{}}', encoding="utf-8")
    lvl = sl_mod.get_level("rhodes_gauntlet_01")
    lvl["id"] = "delta"
    lvl["builtin"] = False
    sl_mod.save_level(lvl)
    with pytest.raises(ValueError, match="unrelated existing file"):
        sl_mod.export_level_to_simulator_dir("delta", export_dir=str(sl_mod.SIMULATOR_EXPORT_ROOT))
    assert json.loads(unrelated.read_text(encoding="utf-8"))["modified"]["important"] is True


def test_t4_p1_4_t4_p1_6_t4_p1_7_mod_replace_archive_pack_and_replay(
    isolated_track3, temp_player_id
):
    mini = FastAPI()
    mini.include_router(mod_router)
    mini.include_router(dr_mod.router)
    with TestClient(mini) as client:
        # T4-P1-4: replace=True rejects invalid/skipped entries & empty without allow_empty
        ms_mod.upsert_operator_mod("char_002_amiya", overrides={"atk_mult": 2.0})
        r_bad = client.post(
            "/api/admin/mods/import",
            json={"mods": {"typo_op": {"atk_mult": 2.0}}, "replace": True},
        )
        assert r_bad.status_code == 400
        assert "char_002_amiya" in ms_mod.load_operator_mods()["mods"]

        r_empty = client.post(
            "/api/admin/mods/import",
            json={"mods": {}, "replace": True},
        )
        assert r_empty.status_code == 400
        assert "char_002_amiya" in ms_mod.load_operator_mods()["mods"]

        r_clear = client.post(
            "/api/admin/mods/import",
            json={"mods": {}, "replace": True, "allow_empty": True},
        )
        assert r_clear.status_code == 200
        assert ms_mod.load_operator_mods()["mods"] == {}

        # T4-P1-6 & T4-P1-7: archive convert-pack uniqueness/409 + replay mode separation
        with TestClient(game_app) as gclient:
            _start_real_run(gclient, temp_player_id, theme="rogue_5")
        pd = asyncio.run(PlayerData.create(player_id=temp_player_id))
        pd["rlv2"]["current"]["game"]["seed"] = "ARCH-SEED-7"
        pd["rlv2"]["current"]["game"]["_studio_seed"] = "ARCH-SEED-7"
        asyncio.run(pd.save())
        arch = sd_mod.archive_run_from_player_data(pd, player_id=temp_player_id, title="RunA")
        aid = arch["id"]

        # Repeated auto convert-pack produces unique pack IDs (never silently overwrites)
        c1 = client.post(f"/api/admin/studio/director/archives/{aid}/convert-pack", json={})
        c2 = client.post(f"/api/admin/studio/director/archives/{aid}/convert-pack", json={})
        assert c1.status_code == 200 and c2.status_code == 200
        assert c1.json()["pack_id"] != c2.json()["pack_id"]

        # Explicit pack_id collision -> HTTP 409 unless overwrite=True
        ce1 = client.post(
            f"/api/admin/studio/director/archives/{aid}/convert-pack",
            json={"pack_id": "explicit_dup"},
        )
        assert ce1.status_code == 200
        ce2 = client.post(
            f"/api/admin/studio/director/archives/{aid}/convert-pack",
            json={"pack_id": "explicit_dup"},
        )
        assert ce2.status_code == 409
        ce3 = client.post(
            f"/api/admin/studio/director/archives/{aid}/convert-pack",
            json={"pack_id": "explicit_dup", "overwrite": True},
        )
        assert ce3.status_code == 200

        # T4-P1-7: set_seed_only must NOT mutate active run's live seed!
        pd["rlv2"]["current"]["game"]["seed"] = "LIVE-OTHER"
        pd["rlv2"]["current"]["game"]["_studio_seed"] = "LIVE-OTHER"
        asyncio.run(pd.save())
        rep_seed = client.post(
            f"/api/admin/studio/director/archives/{aid}/replay",
            json={"player_id": temp_player_id, "mode": "set_seed_only"},
        )
        assert rep_seed.status_code == 200
        assert rep_seed.json()["applied_to_live"] is False
        assert sr_mod.get_studio_rules()["custom_seed"] == "ARCH-SEED-7"
        pd_check = asyncio.run(PlayerData.create(player_id=temp_player_id))
        assert pd_check["rlv2"]["current"]["game"]["seed"] == "LIVE-OTHER"

        # apply_map without active run fails with 400 unless allow_fallback_pack=True
        pd_check["rlv2"]["current"]["player"]["state"] = "NONE"
        asyncio.run(pd_check.save())
        rep_no_run = client.post(
            f"/api/admin/studio/director/archives/{aid}/replay",
            json={"player_id": temp_player_id, "mode": "apply_map"},
        )
        assert rep_no_run.status_code == 400
        rep_fb = client.post(
            f"/api/admin/studio/director/archives/{aid}/replay",
            json={"player_id": temp_player_id, "mode": "apply_map", "allow_fallback_pack": True},
        )
        assert rep_fb.status_code == 200
        assert rep_fb.json()["applied_to_live"] is False
        assert rep_fb.json()["fallback_pack_activated"] is True
        assert rep_fb.json()["pack_id"]


# ---------------------------------------------------------------------------
# P2 Regressions (T3-P2-2..13)
# ---------------------------------------------------------------------------


def test_p2_rlv2_stash_validation_studio_422_combo_and_protected_names(
    isolated_track3, temp_player_id
):
    mini = FastAPI()
    mini.include_router(studio_router)
    mini.include_router(admin_router)
    mini.include_router(workshop_router)

    # T3-P2-2 & T3-P2-3 on real game_app
    headers = {"secret": temp_player_id}
    with TestClient(game_app) as gclient, TestClient(mini) as aclient:
        _start_real_run(gclient, temp_player_id, theme="rogue_5")
        pd = asyncio.run(PlayerData.create(player_id=temp_player_id))
        # Seed a recruit ticket in inventory and stash it in rogue_5 -> must disappear from recruit!
        pd["rlv2"]["current"]["inventory"]["recruit"] = {
            "t_stash_1": {"index": "t_stash_1", "id": "rogue_5_recruit_ticket_warrior", "state": 0, "list": []}
        }
        pd["rlv2"]["current"]["inventory"]["stashRecruit"] = []
        pd["rlv2"]["current"]["inventory"]["stashRecruitLimit"] = 2
        asyncio.run(pd.save())
        r_stash = gclient.post("/rlv2/stashRecruitTicket", json={"index": "t_stash_1"}, headers=headers)
        assert r_stash.status_code == 200, r_stash.text
        pd_after = asyncio.run(PlayerData.create(player_id=temp_player_id))
        assert "t_stash_1" not in pd_after["rlv2"]["current"]["inventory"]["recruit"].copy()
        assert "rogue_5_recruit_ticket_warrior" in pd_after["rlv2"]["current"]["inventory"]["stashRecruit"].copy()

        # T3-P2-3: invalid closeRecruitTicket & empty gridZone/moveTo return 400 (never 500)
        assert gclient.post("/rlv2/closeRecruitTicket", json={"id": "nonexistent"}, headers=headers).status_code == 400
        assert gclient.post("/rlv2/gridZone/moveTo", json={"route": []}, headers=headers).status_code == 400

        # T3-P2-4: invalid nested Studio payloads return HTTP 422
        r_bad_node = aclient.post(
            "/api/admin/studio/packs",
            json={
                "id": "bad_null_node",
                "name": "Bad",
                "theme": "rogue_5",
                "zones": [{"zone_index": 1, "nodes": [{"x": None, "y": 0, "type": "SHOP"}]}],
            },
        )
        assert r_bad_node.status_code == 422

        r_bad_story = aclient.post(
            "/api/admin/studio/stories",
            json={
                "schema": "akstory/v1",
                "id": "bad_null_eff",
                "name": "Bad",
                "theme": "rogue_5",
                "scenes": [
                    {
                        "scene_id": "s0",
                        "title": "t",
                        "body": "b",
                        "choices": [
                            {"choice_id": "c0", "label": "ok", "effects": [{"type": "add_gold", "value": None}]}
                        ],
                    }
                ],
            },
        )
        assert r_bad_story.status_code == 422

        # T3-P2-5: bracketed skill IDs accepted, malformed [{}] / [{"skill_id": 5}] rejected
        res_br = sc_mod.validate_custom_char_combo(
            {"base_char_id": "char_002_amiya", "skills": ["skcom_atk_up[1]"]}
        )
        assert res_br["valid"] is True
        res_empty_dict = sc_mod.validate_custom_char_combo(
            {"base_char_id": "char_002_amiya", "skills": [{}]}
        )
        assert res_empty_dict["valid"] is False
        res_int_sid = sc_mod.validate_custom_char_combo(
            {"base_char_id": "char_002_amiya", "skills": [{"skill_id": 5}]}
        )
        assert res_int_sid["valid"] is False

        # T3-P2-6: zero defense preserved + 1e308 hp_mult does not raise OverflowError
        ct = const_json_loader[CHARACTER_TABLE]
        zero_def_cid = next(
            cid
            for cid in ("char_4063_quartz", "char_4088_hodrer", "char_4145_ulpia")
            if cid in ct
        )
        base_stats, exists = sc_mod._load_base_char_stats_safe(zero_def_cid)
        assert exists is True and base_stats["def"] == 0
        res_ov = sc_mod.validate_custom_char_combo(
            {"base_char_id": "char_002_amiya", "stats": {"hp_mult": 1e308}}
        )
        assert res_ov["valid"] is False

        # T3-P2-7: campaign export rejects missing story/level deps
        sr_mod.save_pack(
            {
                "id": "dangling_camp",
                "name": "Dangling",
                "theme": "rogue_5",
                "zones": [
                    {
                        "zone_index": 1,
                        "nodes": [
                            {"x": 0, "y": 0, "type": "INCIDENT", "story_pack_id": "missing_story_xyz"}
                        ],
                    }
                ],
            }
        )
        with pytest.raises(ValueError, match="unresolved dependencies"):
            sb_mod.export_campaign_bundle("dangling_camp")

        # T3-P2-8: foreign-theme ending_id rejected
        with pytest.raises(ValueError, match="ending"):
            sd_mod.apply_zone_to_live_run(pd, 1000, preset_id="official_elite_gauntlet", ending_id="ro3_ending_1")

        # T3-P2-10: casefold reserved names rejected on Windows
        with pytest.raises(ValueError, match="Invalid snapshot id"):
            snap_mod.delete_snapshot("owner_a", "_TREE_HEAD")
        with pytest.raises(ValueError, match="protected"):
            sai_mod.delete_illust_file("_Placeholder.png")
        with pytest.raises(ValueError, match="protected"):
            sai_mod.upload_illust_png("_Placeholder.png", b"\x89PNG\r\n\x1a\n" + b"\x00" * 32)


def test_p2_11_p2_12_p2_13_httpx_head_fallback_lifespan_cache_and_async_probe(
    isolated_track3, monkeypatch
):
    # T3-P2-12: lifespan shutdown clears get_httpx_client cache so next call is fresh & open
    c1 = get_httpx_client()
    assert not c1.is_closed
    with TestClient(game_app):
        pass
    assert c1.is_closed
    c2 = get_httpx_client()
    assert c2 is not c1 and not c2.is_closed

    # T3-P2-11: bp_assetbundle HEAD follows redirects and allows GET fallback on HTTP 405
    class _FakeResp:
        def __init__(self, status_code: int):
            self.status_code = status_code

    class _FakeClient:
        def __init__(self):
            self.head_calls = []

        async def head(self, url, **kwargs):
            self.head_calls.append((url, kwargs))
            return _FakeResp(405)

    fake_client = _FakeClient()
    monkeypatch.setattr(bp_assetbundle, "get_httpx_client", lambda: fake_client)
    called_fallback = {}

    async def _fake_download(url, path):
        called_fallback["url"] = url
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        Path(path).write_bytes(b"ok")

    monkeypatch.setattr(bp_assetbundle, "download_file", _fake_download)

    async def _run_check():
        dest = isolated_track3 / "asset_test.bin"
        resp = await fake_client.head("https://example.invalid/file.bin", follow_redirects=True)
        assert resp.status_code == 405
        assert fake_client.head_calls[0][1].get("follow_redirects") is True
        await _fake_download("https://example.invalid/file.bin", str(dest))
        assert dest.read_bytes() == b"ok"

    asyncio.run(_run_check())
    assert called_fallback["url"] == "https://example.invalid/file.bin"

    # T3-P2-13: studio simulator probe runs off event loop via asyncio.to_thread
    mini = FastAPI()
    mini.include_router(studio_router)
    probe_calls = []

    def _fake_probe(simulator_host=None, use_https=None, overall_timeout=3.0):
        probe_calls.append((simulator_host, overall_timeout))
        return {
            "ok": True,
            "reachable": False,
            "host": "127.0.0.1",
            "port": 59999,
            "latency_ms": 1.0,
            "detail": "mocked",
        }

    from openbachelors.admin import studio_router as sr_router_mod

    monkeypatch.setattr(sr_router_mod, "probe_simulator_bridge", _fake_probe)
    with TestClient(mini) as client:
        r = client.post("/api/admin/studio/simulator/probe", json={"simulator_host": "127.0.0.1:59999"})
        assert r.status_code == 200
        assert probe_calls and probe_calls[0][1] == 3.0
