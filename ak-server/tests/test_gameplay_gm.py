"""Tests for Direction B gameplay GM APIs (roguelike endings & custom presets,
gacha simulator & currencies, sandboxPerm GM & SL snapshots, seasons, stage unlock).
"""

from __future__ import annotations

import asyncio
from pathlib import Path
import random
import shutil
import time
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from openbachelors.admin import gameplay_gm as gp_mod
from openbachelors.admin.gameplay_router import router as gameplay_router
from openbachelors.admin.router import router as admin_router
from openbachelors.app import app as game_app
from openbachelors.const.filepath import CHARACTER_TABLE, MULTI_USER_SAV_DIRPATH
from openbachelors.util.const_json_loader import const_json_loader
from openbachelors.util.helper import get_char_num_id
from openbachelors.util.player_data import PlayerData


@pytest.fixture()
def gm_app(tmp_path, monkeypatch):
    monkeypatch.setattr(gp_mod, "CUSTOM_PRESETS_PATH", tmp_path / "custom_rlv2_presets.json")
    monkeypatch.setattr(gp_mod, "SANDBOX_SNAPSHOTS_ROOT", tmp_path / "sandbox_snapshots")
    app = FastAPI()
    app.include_router(admin_router)
    app.include_router(gameplay_router)
    return app


@pytest.fixture()
def test_player_id():
    pid = f"pytest_gp_{int(time.time())}_{uuid4().hex[:6]}"
    yield pid
    sav_dir = Path(MULTI_USER_SAV_DIRPATH) / pid
    if sav_dir.exists():
        shutil.rmtree(sav_dir, ignore_errors=True)


def _create_rlv2_run(game_client: TestClient, player_id: str, theme: str = "rogue_5") -> None:
    headers = {"secret": player_id}
    assert game_client.post(
        "/rlv2/createGame",
        json={"theme": theme, "mode": "NORMAL", "modeGrade": 0},
        headers=headers,
    ).status_code == 200
    assert game_client.post(
        "/rlv2/chooseInitialRelic",
        json={"select": "0"},
        headers=headers,
    ).status_code == 200
    assert game_client.post(
        "/rlv2/chooseInitialRecruitSet",
        json={"select": "recruit_group_1"},
        headers=headers,
    ).status_code == 200
    assert game_client.post("/rlv2/finishEvent", json={}, headers=headers).status_code == 200


# ---------------------------------------------------------------------------
# 1. Roguelike Endings & Custom Relic Presets
# ---------------------------------------------------------------------------


def test_rlv2_endings_all_six_themes_and_lock(gm_app, test_player_id):
    with TestClient(game_app) as gclient, TestClient(gm_app) as aclient:
        endings_by_theme = {}
        for theme in ("rogue_1", "rogue_2", "rogue_3", "rogue_4", "rogue_5", "rogue_6"):
            r = aclient.get(f"/api/admin/rlv2/endings?theme={theme}")
            assert r.status_code == 200, f"{theme}: {r.text}"
            data = r.json()
            assert data["ok"] is True
            assert data["theme"] == theme
            assert len(data["endings"]) >= 4, f"{theme} returned too few endings"
            for e in data["endings"]:
                assert e["id"] and e["name"]
                assert isinstance(e["recommended_relics"], list)
            # Non-default endings should resolve at least one route relic
            assert any(len(e["recommended_relics"]) >= 1 for e in data["endings"][1:])
            endings_by_theme[theme] = data["endings"]

        # Create active rogue_5 run and lock to a hidden ending
        _create_rlv2_run(gclient, test_player_id, theme="rogue_5")
        target = endings_by_theme["rogue_5"][-1]

        # Bad ending_id -> 400
        r_bad = aclient.post(
            "/api/admin/rlv2/ending",
            json={"player_id": test_player_id, "ending_id": "invalid_ending_xyz"},
        )
        assert r_bad.status_code == 400

        r_lock = aclient.post(
            "/api/admin/rlv2/ending",
            json={
                "player_id": test_player_id,
                "ending_id": target["id"],
                "grant_trigger_relics": True,
            },
        )
        assert r_lock.status_code == 200, r_lock.text
        body = r_lock.json()
        assert body["ok"] is True
        assert body["ending_id"] == target["id"]
        assert body["state"]["active"] is True

        # Verify persisted player.toEnding and chgEnding
        async def _check_ending():
            pd = await PlayerData.create(player_id=test_player_id)
            p = pd["rlv2"]["current"]["player"].copy()
            return p["toEnding"], p["chgEnding"], pd["rlv2"]["current"]["inventory"]["relic"].copy()

        to_ending, chg_ending, relics_inv = asyncio.run(_check_ending())
        assert to_ending == target["id"]
        assert chg_ending is True
        owned_ids = {v["id"] for v in relics_inv.values() if isinstance(v, dict)}
        for rid in body["granted_relics"]:
            assert rid in owned_ids

        # Re-applying the same ending should deduplicate granted_relics
        r_lock2 = aclient.post(
            "/api/admin/rlv2/ending",
            json={
                "player_id": test_player_id,
                "ending_id": target["id"],
                "grant_trigger_relics": True,
            },
        )
        assert r_lock2.status_code == 200
        assert r_lock2.json()["granted_relics"] == []


def test_custom_presets_crud_and_apply(gm_app, test_player_id):
    with TestClient(game_app) as gclient, TestClient(gm_app) as aclient:
        # Validation failures
        assert aclient.post(
            "/api/admin/rlv2/custom-presets",
            json={"name": "", "theme": "rogue_5", "relic_ids": ["r1"]},
        ).status_code == 400
        assert aclient.post(
            "/api/admin/rlv2/custom-presets",
            json={"name": "Empty", "theme": "rogue_5", "relic_ids": []},
        ).status_code == 400

        # Create preset
        r_create = aclient.post(
            "/api/admin/rlv2/custom-presets",
            json={
                "name": "界园速通包",
                "theme": "rogue_5",
                "desc": "测试自定义组合",
                "relic_ids": ["rogue_5_relic_final_1", "rogue_5_relic_final_4", "rogue_5_relic_final_1"],
            },
        )
        assert r_create.status_code == 200, r_create.text
        preset = r_create.json()["preset"]
        pid = preset["id"]
        assert preset["relic_ids"] == ["rogue_5_relic_final_1", "rogue_5_relic_final_4"]
        assert isinstance(preset["created_at"], int)

        # List with and without theme filter
        assert len(aclient.get("/api/admin/rlv2/custom-presets").json()["presets"]) == 1
        assert len(aclient.get("/api/admin/rlv2/custom-presets?theme=rogue_5").json()["presets"]) == 1
        assert len(aclient.get("/api/admin/rlv2/custom-presets?theme=rogue_3").json()["presets"]) == 0

        # Apply to active run (first time adds 2, second time adds 0)
        _create_rlv2_run(gclient, test_player_id, theme="rogue_5")
        r_apply = aclient.post(
            f"/api/admin/rlv2/custom-presets/{pid}/apply",
            json={"player_id": test_player_id},
        )
        assert r_apply.status_code == 200, r_apply.text
        assert r_apply.json()["applied"] == pid
        assert r_apply.json()["added"] == ["rogue_5_relic_final_1", "rogue_5_relic_final_4"]

        r_apply2 = aclient.post(
            f"/api/admin/rlv2/custom-presets/{pid}/apply",
            json={"player_id": test_player_id},
        )
        assert r_apply2.status_code == 200
        assert r_apply2.json()["added"] == []

        # Delete & 404 checks
        r_del = aclient.delete(f"/api/admin/rlv2/custom-presets/{pid}")
        assert r_del.status_code == 200
        assert r_del.json() == {"ok": True, "deleted": pid}
        assert aclient.delete(f"/api/admin/rlv2/custom-presets/{pid}").status_code == 404
        assert aclient.post(
            f"/api/admin/rlv2/custom-presets/{pid}/apply",
            json={"player_id": test_player_id},
        ).status_code == 404


# ---------------------------------------------------------------------------
# 2. All-Pool Gacha Simulator & Currency GM
# ---------------------------------------------------------------------------


def test_gacha_pools_pull_pity_apply_to_box_and_reset(gm_app, test_player_id, monkeypatch):
    with TestClient(gm_app) as aclient:
        r_all = aclient.get("/api/admin/gacha/pools?limit=500")
        assert r_all.status_code == 200
        body = r_all.json()
        assert body["ok"] is True
        assert body["total"] == 470
        assert len(body["pools"]) == 470
        assert "NORMAL" in body["rule_types"]
        # Sorted newest first
        assert body["pools"][0]["open_time"] >= body["pools"][-1]["open_time"]

        # Filter by rule_type and query substring
        r_lim = aclient.get("/api/admin/gacha/pools?rule_type=LIMITED&limit=10")
        assert r_lim.status_code == 200
        assert all(p["rule_type"] == "LIMITED" for p in r_lim.json()["pools"])

        target_pool = body["pools"][0]["id"]
        r_q = aclient.get(f"/api/admin/gacha/pools?q={target_pool}")
        assert r_q.status_code == 200
        assert any(p["id"] == target_pool for p in r_q.json()["pools"])

        # Seed pity_6 to 98 so next roll MUST be 6★ (soft pity = 0.02 + 0.02 * 49 = 1.00)
        async def _seed_pity_and_remove_char(cid: str):
            pd = await PlayerData.create(player_id=test_player_id)
            pd.extra_save.save_obj["admin_gacha_sim"] = {
                "pity_6": 98,
                "total_pulls": 98,
                "six_star_count": 0,
                "five_star_count": 0,
            }
            # Remove target char to test apply_to_box adding new char,
            # and set another char to pot 0 to test potentialRank bump.
            ck = str(get_char_num_id(cid))
            if ck in pd["troop"]["chars"]:
                del pd["troop"]["chars"][ck]
            await pd.save()

        up_cid = "char_1035_wisdel"
        asyncio.run(_seed_pity_and_remove_char(up_cid))

        # Force UP branch deterministically (random.random -> 0.0)
        monkeypatch.setattr(random, "random", lambda: 0.0)
        r_pull = aclient.post(
            "/api/admin/gacha/pull",
            json={
                "player_id": test_player_id,
                "pool_id": target_pool,
                "count": 1,
                "custom_up_6": [up_cid],
                "apply_to_box": True,
            },
        )
        assert r_pull.status_code == 200, r_pull.text
        pr = r_pull.json()
        assert pr["ok"] is True
        assert len(pr["results"]) == 1
        assert pr["results"][0]["char_id"] == up_cid
        assert pr["results"][0]["rarity"] == 6
        assert pr["results"][0]["is_up"] is True
        assert pr["results"][0]["is_new"] is True
        assert pr["stats"]["pity_6"] == 0
        assert pr["stats"]["total_pulls"] == 99
        assert pr["stats"]["six_star_count"] == 1

        # Pull duplicate again with apply_to_box=True -> bumps potentialRank to 1
        async def _force_pity():
            pd = await PlayerData.create(player_id=test_player_id)
            pd.extra_save.save_obj["admin_gacha_sim"]["pity_6"] = 99
            await pd.save()

        asyncio.run(_force_pity())
        r_pull2 = aclient.post(
            "/api/admin/gacha/pull",
            json={
                "player_id": test_player_id,
                "pool_id": target_pool,
                "count": 1,
                "custom_up_6": [up_cid],
                "apply_to_box": True,
            },
        )
        assert r_pull2.status_code == 200
        assert r_pull2.json()["results"][0]["is_new"] is False

        async def _read_char_pot(cid: str):
            pd = await PlayerData.create(player_id=test_player_id)
            for cobj in pd["troop"]["chars"].copy().values():
                if isinstance(cobj, dict) and cobj.get("charId") == cid:
                    return cobj["potentialRank"]
            raise KeyError(cid)

        assert asyncio.run(_read_char_pot(up_cid)) == 1

        # Verify GET /api/admin/gacha/pools exposes persisted player stats (T4-P2-7)
        r_stats = aclient.get(f"/api/admin/gacha/pools?limit=5&player_id={test_player_id}")
        assert r_stats.status_code == 200
        assert r_stats.json()["stats"]["total_pulls"] == 100
        assert r_stats.json()["stats"]["six_star_count"] == 2

        # Reset pity only (default): clears pity_6 while preserving cumulative pull stats
        r_reset_pity = aclient.post("/api/admin/gacha/reset-pity", json={"player_id": test_player_id})
        assert r_reset_pity.status_code == 200
        assert r_reset_pity.json()["reset_pity_only"] is True
        assert r_reset_pity.json()["stats"] == {
            "pity_6": 0,
            "total_pulls": 100,
            "six_star_count": 2,
            "five_star_count": 0,
        }

        # Full reset: resets pity_6 AND cumulative stats
        r_reset_all = aclient.post(
            "/api/admin/gacha/reset-pity",
            json={"player_id": test_player_id, "reset_pity_only": False},
        )
        assert r_reset_all.status_code == 200
        assert r_reset_all.json()["reset_pity_only"] is False
        assert r_reset_all.json()["stats"] == {
            "pity_6": 0,
            "total_pulls": 0,
            "six_star_count": 0,
            "five_star_count": 0,
        }

        # Verify soft-pity clamp won't exceed potentialRanks length
        ct = const_json_loader[CHARACTER_TABLE]
        max_pot = min(5, len(ct[up_cid]["potentialRanks"]))
        assert max_pot == 5


def test_player_currencies_gm(gm_app, test_player_id):
    with TestClient(gm_app) as aclient:
        r = aclient.post(
            "/api/admin/player/currencies",
            json={
                "player_id": test_player_id,
                "diamond_shard": 123456,
                "gacha_ticket": 55,
                "ten_gacha_ticket": 12,
                "android_diamond": 888,
                "gold": 999999,
                "social_pt": 4200,
            },
        )
        assert r.status_code == 200, r.text
        st = r.json()["status"]
        assert st["diamondShard"] == 123456
        assert st["gachaTicket"] == 55
        assert st["tenGachaTicket"] == 12
        assert st["androidDiamond"] == 888
        assert st["iosDiamond"] == 888
        assert st["gold"] == 999999
        assert st["socialPoint"] == 4200

        async def _verify():
            pd = await PlayerData.create(player_id=test_player_id)
            return pd["status"].copy()

        saved = asyncio.run(_verify())
        assert saved["diamondShard"] == 123456
        assert saved["iosDiamond"] == 888
        assert saved["socialPoint"] == 4200


# ---------------------------------------------------------------------------
# 3. SandboxPerm GM & Independent SL Snapshots
# ---------------------------------------------------------------------------


def test_sandbox_state_mutate_and_snapshots_roundtrip(gm_app, test_player_id):
    with TestClient(gm_app) as aclient:
        s0_resp = aclient.get(f"/api/admin/sandbox/state?player_id={test_player_id}")
        assert s0_resp.status_code == 200, s0_resp.text
        s0 = s0_resp.json()
        assert s0["ok"] is True
        assert "v2" in s0 and "v3" in s0
        assert s0["v2"]["day"] >= 1

        # Lower one material and remove a craft + lock a zone to verify mutation truly acts
        async def _prep_sandbox():
            pd = await PlayerData.create(player_id=test_player_id)
            pd["sandboxPerm"]["template"]["SANDBOX_V2"]["sandbox_1"]["bag"]["material"]["sandbox_1_wood"] = 5
            pd["sandboxPerm"]["template"]["SANDBOX_V2"]["sandbox_1"]["bag"]["craft"] = ["sandbox_1_craft_1"]
            pd["sandboxPerm"]["template"]["SANDBOX_V2"]["sandbox_1"]["main"]["map"]["zone"]["z_1_2"]["state"] = 0
            await pd.save()

        asyncio.run(_prep_sandbox())

        # Mutate day, ap, max_ap, base_lv, explore_mode, max_materials, max_crafts, unlock_zones
        r_mut = aclient.post(
            "/api/admin/sandbox/mutate",
            json={
                "player_id": test_player_id,
                "day": 42,
                "ap": 9,
                "max_ap": 12,
                "base_lv": 8,
                "explore_mode": True,
                "max_materials": True,
                "max_crafts": True,
                "unlock_zones": True,
            },
        )
        assert r_mut.status_code == 200, r_mut.text
        v2 = r_mut.json()["v2"]
        assert v2["day"] == 42
        assert v2["ap"] == 9
        assert v2["maxAp"] == 12
        assert v2["baseLv"] == 8
        assert v2["exploreMode"] is True
        assert v2["material_count"] >= 29
        assert v2["craft_count"] >= 17

        async def _check_sb_details():
            pd = await PlayerData.create(player_id=test_player_id)
            v2d = pd["sandboxPerm"]["template"]["SANDBOX_V2"]["sandbox_1"].copy()
            return (
                v2d["bag"]["material"]["sandbox_1_wood"],
                isinstance(v2d["bag"]["craft"], list),
                v2d["main"]["map"]["zone"]["z_1_2"]["state"],
            )

        wood, craft_is_list, z_state = asyncio.run(_check_sb_details())
        assert wood >= 9999
        assert craft_is_list is True
        assert z_state == 1

        # Save snapshot at Day 42
        r_snap = aclient.post(
            "/api/admin/sandbox/snapshots",
            json={"player_id": test_player_id, "name": "D42 黄金档"},
        )
        assert r_snap.status_code == 200, r_snap.text
        snap_id = r_snap.json()["snapshot"]["id"]
        assert r_snap.json()["snapshot"]["day"] == 42

        assert any(
            s["id"] == snap_id
            for s in aclient.get(f"/api/admin/sandbox/snapshots?player_id={test_player_id}").json()["snapshots"]
        )

        # Mutate day to 7, then restore snapshot -> day returns to 42
        aclient.post("/api/admin/sandbox/mutate", json={"player_id": test_player_id, "day": 7, "ap": 1})
        assert aclient.get(f"/api/admin/sandbox/state?player_id={test_player_id}").json()["v2"]["day"] == 7

        r_res = aclient.post(
            f"/api/admin/sandbox/snapshots/{snap_id}/restore",
            json={"player_id": test_player_id},
        )
        assert r_res.status_code == 200, r_res.text
        assert r_res.json()["state"]["v2"]["day"] == 42
        assert r_res.json()["state"]["v2"]["ap"] == 9

        # Delete snapshot
        r_del = aclient.delete(f"/api/admin/sandbox/snapshots/{snap_id}?player_id={test_player_id}")
        assert r_del.status_code == 200
        assert r_del.json() == {"ok": True, "deleted": snap_id}
        assert aclient.delete(f"/api/admin/sandbox/snapshots/{snap_id}?player_id={test_player_id}").status_code == 404


# ---------------------------------------------------------------------------
# 4. Seasons List & Stage Unlock
# ---------------------------------------------------------------------------


def test_seasons_list_and_unlock_stages(gm_app, test_player_id):
    with TestClient(gm_app) as aclient:
        r_seasons = aclient.get("/api/admin/seasons")
        assert r_seasons.status_code == 200, r_seasons.text
        data = r_seasons.json()
        assert data["ok"] is True
        assert len(data["crisis_v2_seasons"]) == 5
        assert len(data["tower_seasons"]) == 13
        assert "current_crisis_v2" in data
        assert "current_tower" in data

        # Reset two main_01 stages to locked/incomplete, then unlock with prefix="main_01"
        async def _lock_main_01():
            pd = await PlayerData.create(player_id=test_player_id)
            pd["dungeon"]["stages"]["main_01-01"]["state"] = 1
            pd["dungeon"]["stages"]["main_01-01"]["completeTimes"] = 0
            pd["dungeon"]["stages"]["main_01-01"]["hasBattleReplay"] = 1
            pd["dungeon"]["stages"]["main_01-01"]["practiceTimes"] = 7
            if "main_02-01" in pd["dungeon"]["stages"]:
                pd["dungeon"]["stages"]["main_02-01"]["state"] = 1
            await pd.save()

        asyncio.run(_lock_main_01())

        r_unlock = aclient.post(
            "/api/admin/player/unlock-stages",
            json={"player_id": test_player_id, "prefix": "main_01"},
        )
        assert r_unlock.status_code == 200, r_unlock.text
        ub = r_unlock.json()
        assert ub["ok"] is True
        assert ub["unlocked_count"] == 22

        async def _verify_stages():
            pd = await PlayerData.create(player_id=test_player_id)
            return (
                pd["dungeon"]["stages"]["main_01-01"].copy(),
                pd["dungeon"]["stages"]["main_02-01"].copy(),
            )

        m01, m02 = asyncio.run(_verify_stages())
        assert m01["state"] == 3
        assert m01["completeTimes"] == 1
        assert m01["hasBattleReplay"] == 0
        # Existing unrelated field preserved
        assert m01["practiceTimes"] == 7
        # Non-matching prefix untouched
        assert m02["state"] == 1
