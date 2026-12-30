"""Tests for Studio S1 (battle reports) and S2 (roguelike maker, tech tree, endless mode)."""

from __future__ import annotations

import asyncio
from copy import deepcopy
from pathlib import Path
import shutil
import time
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from openbachelors.admin import battle_reports as br_mod
from openbachelors.admin import studio_roguelike as sr_mod
from openbachelors.admin.studio_router import router as studio_router
from openbachelors.app import app as game_app
from openbachelors.bp.bp_rlv2 import _resolve_studio_custom_node_kind
from openbachelors.const.filepath import (
    MULTI_USER_SAV_DIRPATH,
    ROGUELIKE_TOPIC_TABLE,
    STAGE_TABLE,
)
from openbachelors.util.const_json_loader import const_json_loader
from openbachelors.util.player_data import PlayerData


@pytest.fixture()
def isolated_studio_dirs(tmp_path, monkeypatch):
    reports_dir = tmp_path / "battle_reports"
    packs_dir = tmp_path / "roguelike_packs"
    tech_path = tmp_path / "tech_tree.json"
    rules_path = tmp_path / "runtime_rules.json"

    monkeypatch.setattr(br_mod, "BATTLE_REPORTS_DIR", reports_dir)
    monkeypatch.setattr(sr_mod, "STUDIO_PACKS_DIR", packs_dir)
    monkeypatch.setattr(sr_mod, "TECH_TREE_PATH", tech_path)
    monkeypatch.setattr(sr_mod, "STUDIO_RULES_PATH", rules_path)

    return {
        "reports_dir": reports_dir,
        "packs_dir": packs_dir,
        "tech_path": tech_path,
        "rules_path": rules_path,
    }


@pytest.fixture()
def studio_client(isolated_studio_dirs):
    mini_app = FastAPI()
    mini_app.include_router(studio_router)
    with TestClient(mini_app) as client:
        yield client


@pytest.fixture()
def test_player_id():
    pid = f"pytest_studio_{int(time.time())}_{uuid4().hex[:6]}"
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
        r2 = gclient.post("/rlv2/chooseInitialRelic", json={"select": "0"}, headers=headers)
        assert r2.status_code == 200, r2.text
        r3 = gclient.post(
            "/rlv2/chooseInitialRecruitSet",
            json={"select": "recruit_group_1"},
            headers=headers,
        )
        assert r3.status_code == 200, r3.text
        r4 = gclient.post("/rlv2/finishEvent", json={}, headers=headers)
        assert r4.status_code == 200, r4.text
    return asyncio.run(PlayerData.create(player_id=player_id))


# ---------------------------------------------------------------------------
# S1: Battle Reports
# ---------------------------------------------------------------------------


def test_battle_reports_crud_enrichment_and_cap(isolated_studio_dirs, studio_client):
    # Empty list initially
    res = studio_client.get("/api/admin/reports")
    assert res.status_code == 200
    assert res.json() == {"ok": True, "total": 0, "reports": []}

    # Save enriched report with real character & stage IDs + fallback unknown IDs
    create_res = studio_client.post(
        "/api/admin/reports",
        json={
            "stage_id": "main_01-08",
            "mode": "NORMAL",
            "duration_sec": 50.0,
            "victory": True,
            "source": "pytest",
            "note": "boss check",
            "operators": [
                {
                    "char_id": "char_002_amiya",
                    "phys_dmg": 0,
                    "arts_dmg": 1000,
                    "true_dmg": 500,
                    "elem_dmg": 0,
                    "heal": 0,
                    "dmg_taken": 100,
                    "hits": 20,
                },
                {
                    "char_id": "char_999_fake",
                    "phys_dmg": 200,
                    "arts_dmg": 0,
                    "true_dmg": 0,
                    "elem_dmg": 0,
                    "heal": 2500,
                    "dmg_taken": 50,
                    "hits": 10,
                },
            ],
        },
    )
    assert create_res.status_code == 200
    report = create_res.json()["report"]
    assert report["stage_code"] == "1-8"
    assert report["stage_name"] == "意志"
    assert report["total_damage"] == 1700.0
    assert report["total_heal"] == 2500.0
    assert report["total_taken"] == 150.0
    assert report["total_dps"] == 34.0

    # Sorted descending by (total_dmg + heal): fake (2700) before amiya (1500)
    assert [op["char_id"] for op in report["operators"]] == [
        "char_999_fake",
        "char_002_amiya",
    ]
    amiya = report["operators"][1]
    assert amiya["name"] == "阿米娅"
    assert amiya["profession"] == "CASTER"
    assert amiya["total_dmg"] == 1500.0
    assert amiya["dps"] == 30.0

    # Fetch single report
    get_res = studio_client.get(f"/api/admin/reports/{report['id']}")
    assert get_res.status_code == 200
    assert get_res.json()["report"]["id"] == report["id"]

    # Missing report -> 404
    assert studio_client.get("/api/admin/reports/br_missing_123").status_code == 404
    assert studio_client.delete("/api/admin/reports/br_missing_123").status_code == 404

    # Delete report
    del_res = studio_client.delete(f"/api/admin/reports/{report['id']}")
    assert del_res.status_code == 200
    assert del_res.json() == {"ok": True, "deleted": report["id"]}
    assert studio_client.get("/api/admin/reports").json()["total"] == 0

    # Enforce 50-report rolling cap
    ids = []
    for i in range(55):
        r = br_mod.save_battle_report(
            {
                "stage_id": f"custom_stage_{i}",
                "duration_sec": 10.0,
                "operators": [{"char_id": "char_002_amiya", "arts_dmg": 100 + i}],
            }
        )
        ids.append(r["id"])

    listed = studio_client.get("/api/admin/reports?limit=100").json()
    assert listed["total"] == br_mod.MAX_BATTLE_REPORTS == 50
    assert len(listed["reports"]) == 50
    # Oldest 5 pruned from disk and index
    for old_id in ids[:5]:
        assert not (isolated_studio_dirs["reports_dir"] / f"{old_id}.json").exists()
    assert listed["reports"][0]["id"] == ids[-1]

    # Clear all
    clear_res = studio_client.post("/api/admin/reports/clear")
    assert clear_res.status_code == 200
    assert clear_res.json()["cleared"] == 50
    assert studio_client.get("/api/admin/reports").json()["total"] == 0


# ---------------------------------------------------------------------------
# S2: Stage Search & Built-in/Custom Packs
# ---------------------------------------------------------------------------


def test_stage_search_and_builtin_packs(isolated_studio_dirs, studio_client):
    r_ro5 = studio_client.get("/api/admin/studio/stages?theme=rogue_5&kind=boss&limit=20")
    assert r_ro5.status_code == 200
    data_ro5 = r_ro5.json()
    assert data_ro5["ok"] is True
    assert data_ro5["total"] > 0
    assert all(s["theme"] == "rogue_5" and s["is_boss"] for s in data_ro5["stages"])

    r_boss_all = studio_client.get("/api/admin/studio/stages?kind=boss&limit=200")
    assert r_boss_all.status_code == 200
    themes_seen = {s["theme"] for s in r_boss_all.json()["stages"]}
    assert "rogue_5" in themes_seen
    assert "stage_table" in themes_seen or r_boss_all.json()["total"] > 200

    # Verify all 3 built-in starter packs exist and use ONLY real gamedata stage IDs
    packs_res = studio_client.get("/api/admin/studio/packs")
    assert packs_res.status_code == 200
    packs = packs_res.json()["packs"]
    by_id = {p["id"]: p for p in packs}
    expected_builtins = {
        "boss_rush_allstars",
        "endless_abyss_starter",
        "gambler_blind_run",
    }
    assert expected_builtins.issubset(by_id.keys())

    ro_details = const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"]
    st_all = const_json_loader[STAGE_TABLE]["stages"]

    for bid in expected_builtins:
        pack = by_id[bid]
        assert pack["builtin"] is True
        theme_stages = ro_details[pack["theme"]]["stages"]
        for z in pack["zones"]:
            for n in z["nodes"]:
                stage = n.get("stage")
                if stage:
                    assert stage in theme_stages or stage in st_all, f"Missing stage {stage}"

    # Reject deleting or overwriting built-ins (400)
    assert studio_client.delete("/api/admin/studio/packs/boss_rush_allstars").status_code == 400
    overwrite_res = studio_client.post(
        "/api/admin/studio/packs",
        json={
            "id": "boss_rush_allstars",
            "name": "hack",
            "theme": "rogue_5",
            "zones": [{"zone_index": 1, "nodes": [{"x": 0, "y": 0, "type": "SHOP"}]}],
        },
    )
    assert overwrite_res.status_code == 400


def test_custom_pack_crud_validation_and_apply_real_player_data(
    isolated_studio_dirs,
    studio_client,
    test_player_id,
):
    # Invalid dangling next reference -> 400
    bad_res = studio_client.post(
        "/api/admin/studio/packs",
        json={
            "id": "bad_pack",
            "name": "Bad",
            "theme": "rogue_5",
            "zones": [
                {
                    "zone_index": 1,
                    "nodes": [{"x": 0, "y": 0, "type": "SHOP", "next": [{"x": 9, "y": 9}]}],
                }
            ],
        },
    )
    assert bad_res.status_code == 400

    # Save valid custom pack (builtin flag forced False)
    ro5_boss = next(
        sid
        for sid, obj in const_json_loader[ROGUELIKE_TOPIC_TABLE]["details"]["rogue_5"]["stages"]
        if obj["isBoss"]
    )
    save_res = studio_client.post(
        "/api/admin/studio/packs",
        json={
            "id": "my_test_pack",
            "name": "测试自定义包",
            "theme": "rogue_5",
            "start_bonus": {"gold": 50, "hope": 6, "hp": 5, "shield": 3, "relics": []},
            "zones": [
                {
                    "zone_index": 1,
                    "nodes": [
                        {"x": 0, "y": 0, "type": "SHOP", "next": [{"x": 1, "y": 0}]},
                        {
                            "x": 1,
                            "y": 0,
                            "type": "BOSS",
                            "stage": ro5_boss,
                            "next": [],
                            "zone_end": True,
                        },
                    ],
                },
                {
                    "zone_index": 2,
                    "nodes": [
                        {"x": 0, "y": 0, "type": "TREASURE", "next": [{"x": 1, "y": 0}]},
                        {"x": 1, "y": 0, "type": "PORTAL", "next": [], "zone_end": True},
                    ],
                },
            ],
        },
    )
    assert save_res.status_code == 200
    saved = save_res.json()["pack"]
    assert saved["builtin"] is False
    assert saved["zones"][0]["nodes"][1]["id"] == "100"

    # GET pack
    assert studio_client.get("/api/admin/studio/packs/my_test_pack").status_code == 200

    # Apply pack to a REAL PlayerData run
    pd = _create_real_rlv2_run(test_player_id, theme="rogue_5")
    gold_before = int(pd["rlv2"]["current"]["player"]["property"]["gold"])
    hope_before = int(pd["rlv2"]["current"]["player"]["property"]["population"]["max"])

    pack, zone_count, node_count = sr_mod.apply_pack_to_player_data(pd, "my_test_pack")
    assert pack["id"] == "my_test_pack"
    assert zone_count == 2
    assert node_count == 4

    cur = pd["rlv2"]["current"]
    zones = cur["map"]["zones"].copy()
    assert set(zones.keys()) == {"1000", "1001"}
    assert zones["1000"]["_studio_custom"] is True
    assert zones["1001"]["_studio_custom"] is True
    assert zones["1000"]["nodes"]["0"]["type"] == 8
    assert zones["1000"]["nodes"]["100"]["type"] == 4
    assert zones["1000"]["nodes"]["100"]["stage"] == ro5_boss
    assert zones["1000"]["nodes"]["100"]["zone_end"] is True

    assert cur["player"]["state"] == "WAIT_MOVE"
    assert cur["player"]["pending"].copy() == []
    assert cur["player"]["cursor"].copy() == {"zone": 1000, "position": None}
    assert cur["player"]["property"]["gold"] == gold_before + 50
    assert cur["player"]["property"]["population"]["max"] == hope_before + 6

    # Check _resolve_studio_custom_node_kind helper maps correctly
    assert _resolve_studio_custom_node_kind(pd, 1000, "0") == (True, "SHOP")
    assert _resolve_studio_custom_node_kind(pd, 1000, "100") == (True, None)
    assert _resolve_studio_custom_node_kind(pd, 1001, "0") == (True, "TREASURE")
    assert _resolve_studio_custom_node_kind(pd, 1001, "100") == (True, "PORTAL")

    # Apply via HTTP without active run fails cleanly with 400
    assert studio_client.delete("/api/admin/studio/packs/my_test_pack").status_code == 200
    assert studio_client.get("/api/admin/studio/packs/my_test_pack").status_code == 404


# ---------------------------------------------------------------------------
# S2: 20-Node Tech Tree, Hooks, Rules, Endless Mode & Strict No-Op
# ---------------------------------------------------------------------------


def test_tech_tree_structure_and_mutations(isolated_studio_dirs, studio_client):
    res = studio_client.get("/api/admin/studio/tech-tree")
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert body["total"] == 20
    assert body["enabled_count"] == 0
    assert len(body["nodes"]) == 20

    counts: dict[str, int] = {}
    for n in body["nodes"]:
        counts[n["branch"]] = counts.get(n["branch"], 0) + 1
    assert counts == {"economy": 5, "recruit": 5, "combat": 5, "explore": 5}

    # Toggle single node
    r1 = studio_client.post(
        "/api/admin/studio/tech-tree",
        json={"node_id": "eco_start_gold_30", "enabled": True},
    )
    assert r1.status_code == 200
    assert r1.json()["enabled_count"] == 1

    # Unknown node -> 400
    assert (
        studio_client.post(
            "/api/admin/studio/tech-tree",
            json={"node_id": "nonexistent_node", "enabled": True},
        ).status_code
        == 400
    )

    # set_all True / False
    r_all = studio_client.post("/api/admin/studio/tech-tree", json={"set_all": True})
    assert r_all.json()["enabled_count"] == 20
    r_none = studio_client.post("/api/admin/studio/tech-tree", json={"set_all": False})
    assert r_none.json()["enabled_count"] == 0

    # enabled_ids replacement
    target_ids = ["eco_shop_half", "cmb_win_shield_2"]
    r_ids = studio_client.post(
        "/api/admin/studio/tech-tree",
        json={"enabled_ids": target_ids},
    )
    assert r_ids.status_code == 200
    assert r_ids.json()["enabled_count"] == 2
    enabled_now = [n["id"] for n in r_ids.json()["nodes"] if n["enabled"]]
    assert set(enabled_now) == set(target_ids)


def test_hooks_strict_noop_when_inactive(isolated_studio_dirs):
    assert sr_mod.is_studio_hooks_active() is False

    fake_pd = {
        "rlv2": {
            "pinned": "rogue_5",
            "current": {
                "game": {"theme": "rogue_5", "modeGrade": 0},
                "player": {
                    "state": "WAIT_MOVE",
                    "cursor": {"zone": 1000, "position": {"x": 1, "y": 0}},
                    "property": {
                        "gold": 10,
                        "shield": 0,
                        "capacity": 6,
                        "hp": {"current": 5, "max": 10},
                        "population": {"cost": 0, "max": 6},
                    },
                    "pending": [
                        {
                            "type": "SHOP",
                            "content": {"shop": {"goods": [{"itemId": "x", "priceCount": 8}]}},
                        }
                    ],
                },
                "map": {
                    "zones": {
                        "1000": {
                            "nodes": {
                                "100": {
                                    "type": 4,
                                    "zone_end": True,
                                    "visibility": 1,
                                }
                            }
                        }
                    }
                },
                "inventory": {"relic": {}, "recruit": {}},
                "module": {},
            },
        }
    }
    snapshot = deepcopy(fake_pd)

    sr_mod.on_rlv2_create_game(fake_pd, "rogue_5")
    sr_mod.on_rlv2_finish_event(fake_pd)
    sr_mod.on_rlv2_move_to(fake_pd)
    sr_mod.on_rlv2_battle_finish(fake_pd, True)
    sr_mod.on_rlv2_finish_battle_reward(fake_pd, None)

    assert fake_pd == snapshot


def test_hooks_tech_tree_rules_and_endless_mode(isolated_studio_dirs, studio_client):
    # Enable tech nodes and endless/seed rules
    sr_mod.update_tech_tree(
        enabled_ids=[
            "eco_start_gold_30",
            "eco_battle_gold_15",
            "eco_shop_half",
            "eco_interest_bonus",
            "eco_rich_boss",
            "rec_start_hope_10",
            "rec_battle_hope_2",
            "rec_capacity_4",
            "rec_free_6star_z3",
            "rec_initial_ticket",
            "cmb_start_hp_10",
            "cmb_start_shield_10",
            "cmb_win_heal_1",
            "cmb_win_shield_2",
            "cmb_king_relic",
            "exp_vision_all",
            "exp_extra_dice_sanity",
            "exp_boss_relic",
            "exp_reroll_boost",
            "exp_chaos_resist",
        ]
    )
    rules_res = studio_client.post(
        "/api/admin/studio/rules",
        json={"endless_mode": True, "custom_seed": "seed_12345"},
    )
    assert rules_res.status_code == 200
    assert rules_res.json()["hooks_active"] is True
    assert rules_res.json()["rules"]["custom_seed"] == "seed_12345"

    pd = {
        "rlv2": {
            "pinned": "rogue_5",
            "current": {
                "game": {"theme": "rogue_5", "modeGrade": 0},
                "player": {
                    "state": "WAIT_MOVE",
                    "cursor": {"zone": 1002, "position": {"x": 2, "y": 0}},
                    "status": {},
                    "property": {
                        "gold": 10,
                        "shield": 0,
                        "capacity": 6,
                        "hp": {"current": 5, "max": 10},
                        "population": {"cost": 0, "max": 6},
                    },
                    "pending": [
                        {
                            "type": "SHOP",
                            "content": {
                                "shop": {
                                    "goods": [
                                        {"itemId": "some_relic", "priceCount": 8},
                                        {
                                            "itemId": "rogue_5_recruit_ticket_warrior",
                                            "priceCount": 4,
                                        },
                                    ]
                                }
                            },
                        }
                    ],
                },
                "map": {
                    "zones": {
                        "1002": {
                            "id": "zone_3",
                            "index": 1002,
                            "_studio_custom": True,
                            "nodes": {
                                "200": {
                                    "index": "200",
                                    "pos": {"x": 2, "y": 0},
                                    "next": [],
                                    "type": 4,
                                    "zone_end": True,
                                    "visibility": 1,
                                }
                            },
                            "variation": [],
                        }
                    }
                },
                "inventory": {"relic": {}, "recruit": {}},
                "module": {},
            },
        }
    }

    sr_mod.on_rlv2_create_game(pd, "rogue_5")
    cur = pd["rlv2"]["current"]
    assert cur["game"]["_studio_seed"] == "seed_12345"
    assert cur["player"]["property"]["gold"] == 40
    assert cur["player"]["property"]["population"]["max"] == 16
    assert cur["player"]["property"]["capacity"] == 10
    assert cur["player"]["property"]["hp"] == {"current": 15, "max": 20}
    assert cur["player"]["property"]["shield"] == 10
    assert len(cur["inventory"]["relic"]) == 1  # king relic
    assert len(cur["inventory"]["recruit"]) == 1  # initial ticket
    assert cur["module"]["dice"]["rerollCount"] == 3
    assert cur["module"]["san"]["sanity"] == 50
    assert cur["game"]["_studio_reroll_boost"] == 5

    # finishEvent clears visibility mask
    sr_mod.on_rlv2_finish_event(pd)
    assert "visibility" not in cur["map"]["zones"]["1002"]["nodes"]["200"]

    # moveTo with eco_shop_half halves prices
    sr_mod.on_rlv2_move_to(pd)
    goods = cur["player"]["pending"][0]["content"]["shop"]["goods"]
    assert goods[0]["priceCount"] == 4
    assert goods[1]["priceCount"] == 2

    # moveTo with chaos_blind_shop forces price=1 and swaps non-ticket item to relic
    sr_mod.update_studio_rules({"chaos_blind_shop": True})
    sr_mod.on_rlv2_move_to(pd)
    goods = cur["player"]["pending"][0]["content"]["shop"]["goods"]
    assert goods[0]["priceCount"] == 1
    assert goods[0]["itemId"] != "some_relic"
    assert goods[1]["priceCount"] == 1
    assert goods[1]["itemId"] == "rogue_5_recruit_ticket_warrior"

    # battleFinish (win on final zone_end Boss in zone 1002)
    cur["player"]["property"]["hp"]["current"] = 10
    sr_mod.on_rlv2_battle_finish(pd, is_win=True)
    assert cur["player"]["property"]["gold"] == 40 + 15 + 50  # win + boss
    assert cur["player"]["property"]["population"]["max"] == 18
    assert cur["player"]["property"]["hp"]["current"] == 11
    assert cur["player"]["property"]["shield"] == 12
    assert len(cur["inventory"]["relic"]) == 2  # + boss relic
    assert len(cur["inventory"]["recruit"]) == 2  # + z3 free sp ticket
    assert cur["game"]["_studio_z3_ticket_granted"] is True

    # Chaos resist on defeat floors shield at 1
    cur["player"]["property"]["shield"] = 0
    sr_mod.on_rlv2_battle_finish(pd, is_win=False)
    assert cur["player"]["property"]["shield"] == 1

    # Re-mark win before finishBattleReward to test Endless Mode spawning zone 1003
    cur["player"]["pending"] = []
    sr_mod.on_rlv2_battle_finish(pd, is_win=True)
    gold_pre_reward = cur["player"]["property"]["gold"]
    sr_mod.on_rlv2_finish_battle_reward(pd, None)
    assert "1003" in cur["map"]["zones"]
    assert cur["map"]["zones"]["1003"]["_studio_custom"] is True
    assert cur["player"]["cursor"] == {"zone": 1003, "position": None}
    assert cur["player"]["state"] == "WAIT_MOVE"
    assert cur["player"]["pending"] == []
    assert cur["game"]["_endless_depth"] == 1
    assert cur["game"]["modeGrade"] == 1
    assert cur["player"]["property"]["gold"] == gold_pre_reward + 25  # eco_interest_bonus

    # Confirm studio_router is NOT mounted on game_app
    with TestClient(game_app) as gclient:
        assert gclient.get("/api/admin/reports").status_code == 404
        assert gclient.get("/api/admin/studio/packs").status_code == 404


def test_real_player_data_hooks_overlay_json(isolated_studio_dirs, test_player_id):
    sr_mod.update_tech_tree(
        enabled_ids=[
            "eco_start_gold_30",
            "eco_battle_gold_15",
            "eco_interest_bonus",
            "rec_start_hope_10",
            "cmb_king_relic",
            "rec_initial_ticket",
            "exp_vision_all",
            "exp_extra_dice_sanity",
            "exp_reroll_boost",
        ]
    )
    sr_mod.update_studio_rules({"endless_mode": True, "custom_seed": "real_pd_seed"})

    pd = _create_real_rlv2_run(test_player_id, theme="rogue_5")
    cur = pd["rlv2"]["current"]
    assert cur["game"]["_studio_seed"] == "real_pd_seed"
    assert cur["game"]["_studio_reroll_boost"] == 5
    assert cur["game"]["_studio_dice_bonus"] == 3
    assert len(cur["inventory"]["relic"].copy()) >= 1
    assert len(cur["inventory"]["recruit"].copy()) >= 1

    # Apply built-in starter pack and clear final zone_end boss via hooks
    sr_mod.apply_pack_to_player_data(pd, "boss_rush_allstars")
    zones_before = cur["map"]["zones"].copy()
    max_zone = max(int(k) for k in zones_before)
    final_nodes = zones_before[str(max_zone)]["nodes"]
    end_nid, end_node = next((k, v) for k, v in final_nodes.items() if v.get("zone_end"))

    cur["player"]["cursor"] = {"zone": max_zone, "position": end_node["pos"]}
    gold_before = int(cur["player"]["property"]["gold"])
    sr_mod.on_rlv2_battle_finish(pd, is_win=True)
    sr_mod.on_rlv2_finish_battle_reward(pd, None)

    zones_after = cur["map"]["zones"].copy()
    assert str(max_zone + 1) in zones_after
    assert zones_after[str(max_zone + 1)]["_studio_custom"] is True
    assert cur["player"]["state"] == "WAIT_MOVE"
    assert cur["player"]["cursor"]["zone"] == max_zone + 1
    assert cur["player"]["property"]["gold"] == gold_before + 15 + 25
    assert _resolve_studio_custom_node_kind(pd, max_zone + 1, "0") == (True, "SHOP")


def test_battle_reports_2b_timeline_skill_windows_and_leaderboard(
    isolated_studio_dirs, studio_client
):
    import json

    # 1. Enriched report with >1800 timeline points, skill_windows with blank name, & 2B op fields
    raw_timeline = [
        {
            "t": float(i),
            "dps": 120.0 + (i % 50),
            "dps5": 880.5 if i == 12 else 150.0,
            "hps5": 45.0,
            "dtps5": 20.0,
            "enemies": 4,
            "active_skills": ["阿米娅"] if 5 <= i <= 15 else 0,
        }
        for i in range(1850)
    ]
    raw_windows = [
        {
            "char_id": "char_002_amiya",
            "source_id": "char_002_amiya",
            "name": "",
            "is_token": False,
            "start_sec": 5.0,
            "end_sec": 15.0,
            "dmg": 4200.0,
            "active": False,
        }
    ] + [
        {
            "char_id": "char_999_extra",
            "source_id": "char_999_extra",
            "name": f"Extra#{k}",
            "is_token": False,
            "start_sec": 1.0,
            "end_sec": 2.0,
            "dmg": 10.0,
            "active": False,
        }
        for k in range(270)
    ]

    r1 = studio_client.post(
        "/api/admin/reports",
        json={
            "stage_id": "main_01-07",
            "mode": "NORMAL",
            "duration_sec": 40.0,
            "victory": True,
            "source": "dps_meter",
            "operators": [
                {
                    "char_id": "char_002_amiya",
                    "phys_dmg": 200.0,
                    "arts_dmg": 5000.0,
                    "true_dmg": 1800.0,
                    "elem_dmg": 300.0,
                    "heal": 0.0,
                    "dmg_taken": 120.0,
                    "hits": 42,
                    "skill_dmg": 4200.0,
                    "skill_sec": 10.0,
                    "eff_dmg": 6900.0,
                    "overkill": 400.0,
                },
                {
                    "char_id": "char_102_texas",
                    "phys_dmg": 1500.0,
                    "arts_dmg": 400.0,
                    "true_dmg": 0.0,
                    "elem_dmg": 0.0,
                    "heal": 100.0,
                    "dmg_taken": 350.0,
                    "hits": 25,
                    "skill_dmg": 800.0,
                    "skill_sec": 4.0,
                    "eff_dmg": 1800.0,
                    "overkill": 100.0,
                },
            ],
            "timeline": raw_timeline,
            "skill_windows": raw_windows,
        },
    )
    assert r1.status_code == 200
    rep1 = r1.json()["report"]
    assert len(rep1["timeline"]) == 1800
    assert len(rep1["skill_windows"]) == 256
    assert rep1["skill_windows"][0]["name"] == "阿米娅"
    assert rep1["peak_dps"] == 880.5
    assert rep1["damage_breakdown"] == {
        "phys_dmg": 1700.0,
        "arts_dmg": 5400.0,
        "true_dmg": 1800.0,
        "elem_dmg": 300.0,
    }
    assert rep1["mvp"]["char_id"] == "char_002_amiya"
    assert rep1["mvp"]["name"] == "阿米娅"
    assert rep1["operators"][0]["skill_dmg"] == 4200.0
    assert rep1["operators"][0]["eff_dmg"] == 6900.0
    assert rep1["operators"][0]["overkill"] == 400.0

    # 2. Add a faster tie-breaker run and a defeated higher-DPS run on main_01-07, plus another stage
    r2 = studio_client.post(
        "/api/admin/reports",
        json={
            "stage_id": "main_01-07",
            "duration_sec": 20.0,
            "victory": True,
            "operators": [{"char_id": "char_002_amiya", "arts_dmg": 4600.0}],  # 230.0 DPS, 20s vs 40s!
        },
    ).json()["report"]
    assert r2["total_dps"] == rep1["total_dps"] == 230.0
    assert r2["peak_dps"] == 230.0  # fallback to total_dps when timeline omitted

    r_fail = studio_client.post(
        "/api/admin/reports",
        json={
            "stage_id": "main_01-07",
            "duration_sec": 10.0,
            "victory": False,
            "operators": [{"char_id": "char_002_amiya", "arts_dmg": 5000.0}],  # 500.0 DPS defeat
        },
    ).json()["report"]

    studio_client.post(
        "/api/admin/reports",
        json={
            "stage_id": "main_01-08",
            "duration_sec": 30.0,
            "victory": True,
            "operators": [{"char_id": "char_002_amiya", "true_dmg": 9000.0}],  # 300.0 DPS
        },
    )

    # 3. Simulate a legacy index.json entry missing peak_dps/mvp_name/squad/has_timeline
    idx_path = isolated_studio_dirs["reports_dir"] / "index.json"
    idx_data = json.loads(idx_path.read_text(encoding="utf-8"))
    for entry in idx_data["reports"]:
        if entry["id"] == r2["id"]:
            entry.pop("peak_dps", None)
            entry.pop("mvp_name", None)
            entry.pop("mvp_char_id", None)
            entry.pop("squad", None)
            entry.pop("has_timeline", None)
    idx_path.write_text(json.dumps(idx_data), encoding="utf-8")

    # 4. Query stage leaderboard via both primary route and studio alias
    lb_all = studio_client.get("/api/admin/reports/leaderboard").json()
    lb_alias = studio_client.get("/api/admin/studio/reports/leaderboard").json()
    assert lb_all["ok"] is True
    assert lb_all == lb_alias
    assert len(lb_all["stages"]) == 2
    st_107 = next(s for s in lb_all["stages"] if s["stage_id"] == "main_01-07")
    assert st_107["run_count"] == 3
    assert st_107["best_dps"] == 500.0
    assert st_107["fastest_sec"] == 20.0  # fastest victorious run

    # Filtered by stage_id + victory_only=True -> defeat (500 DPS) excluded; 20s run beats 40s run on tie!
    lb_win = studio_client.get(
        "/api/admin/reports/leaderboard?stage_id=main_01-07&victory_only=true"
    ).json()
    assert [e["id"] for e in lb_win["entries"]] == [r2["id"], rep1["id"]]
    assert [e["rank"] for e in lb_win["entries"]] == [1, 2]
    assert lb_win["entries"][0]["mvp_name"] == "阿米娅"
    assert lb_win["entries"][0]["squad"][0]["char_id"] == "char_002_amiya"
    assert r_fail["id"] not in [e["id"] for e in lb_win["entries"]]
