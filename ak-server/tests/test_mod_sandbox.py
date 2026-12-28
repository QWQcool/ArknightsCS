"""Tests for operator mod sandbox, battle replay manager, topology & LAN info APIs."""

from __future__ import annotations

import asyncio
from pathlib import Path
import shutil
import time
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from openbachelors.admin import mod_sandbox as ms_mod
from openbachelors.admin.mod_router import router as mod_router
from openbachelors.const.filepath import (
    CONFIG_JSON,
    MULTI_REPLAY_DIRPATH,
    MULTI_USER_SAV_DIRPATH,
)
from openbachelors.util.const_json_loader import const_json_loader
from openbachelors.util.helper import encode_battle_replay
from openbachelors.util.player_data import PlayerData


@pytest.fixture()
def mod_app(tmp_path, monkeypatch):
    monkeypatch.setattr(ms_mod, "OPERATOR_MODS_PATH", tmp_path / "operator_mods.json")
    cfg_path = Path(CONFIG_JSON)
    original_cfg_bytes = cfg_path.read_bytes()
    app = FastAPI()
    app.include_router(mod_router)
    try:
        yield app
    finally:
        cfg_path.write_bytes(original_cfg_bytes)
        const_json_loader[CONFIG_JSON].load_json_obj()


@pytest.fixture()
def test_player_id():
    pid = f"pytest_mod_{int(time.time())}_{uuid4().hex[:6]}"
    yield pid
    for root in (MULTI_USER_SAV_DIRPATH, MULTI_REPLAY_DIRPATH):
        target = Path(root) / pid
        if target.exists():
            shutil.rmtree(target, ignore_errors=True)


# ---------------------------------------------------------------------------
# 1. Operator Stat & Skill Modding Sandbox
# ---------------------------------------------------------------------------


def test_operator_search_and_base_stats(mod_app):
    with TestClient(mod_app) as client:
        # Search by Chinese name
        r = client.get("/api/admin/mods/operators", params={"q": "阿米娅", "limit": 10})
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["ok"] is True
        assert data["total"] >= 1
        assert len(data["presets"]) == 4

        amiya = next(op for op in data["operators"] if op["char_id"] == "char_002_amiya")
        assert amiya["name"] == "阿米娅"
        assert amiya["appellation"] == "Amiya"
        assert amiya["mod"] is None
        bs = amiya["base_stats"]
        es = amiya["effective_stats"]
        assert bs["maxHp"] > 0 and bs["atk"] > 0
        assert es["effectiveAttackInterval"] == bs["baseAttackTime"]
        for k in ("maxHp", "atk", "def", "magicResistance", "cost", "blockCnt", "respawnTime"):
            assert es[k] == bs[k]
        assert len(amiya["skills"]) >= 1
        sk0 = amiya["skills"][0]
        assert {"skillId", "name", "spCost", "initSp", "duration"} <= set(sk0.keys())

        # Search by appellation
        r_app = client.get("/api/admin/mods/operators", params={"q": "Amiya"})
        assert r_app.status_code == 200
        assert any(op["char_id"] == "char_002_amiya" for op in r_app.json()["operators"])

        # Search by char_id
        r_id = client.get("/api/admin/mods/operators", params={"q": "char_002_amiya"})
        assert r_id.status_code == 200
        assert r_id.json()["operators"][0]["char_id"] == "char_002_amiya"


def test_all_four_fun_presets_and_effective_math(mod_app):
    with TestClient(mod_app) as client:
        r0 = client.get("/api/admin/mods/operators", params={"q": "char_002_amiya"})
        base = r0.json()["operators"][0]["base_stats"]

        # super_3x
        r = client.post(
            "/api/admin/mods/operator",
            json={"char_id": "char_002_amiya", "preset": "super_3x"},
        )
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["revision"] == 1
        assert body["effective_stats"]["maxHp"] == int(round(base["maxHp"] * 3.0))
        assert body["effective_stats"]["atk"] == int(round(base["atk"] * 3.0))
        assert body["effective_stats"]["def"] == int(round(base["def"] * 2.5))
        assert body["effective_stats"]["magicResistance"] == min(100.0, base["magicResistance"] + 20.0)
        assert body["mod"]["sp_cost_mult"] == 0.5

        # zero_cost_fast
        r = client.post(
            "/api/admin/mods/operator",
            json={"char_id": "char_002_amiya", "preset": "zero_cost_fast"},
        )
        assert r.status_code == 200
        body = r.json()
        assert body["revision"] == 2
        assert body["effective_stats"]["cost"] == 0
        assert body["effective_stats"]["respawnTime"] == max(1, int(round(base["respawnTime"] * 0.1)))
        assert body["mod"]["init_sp_add"] == 99
        assert body["mod"]["sp_cost_mult"] == 0.25

        # wall_99
        r = client.post(
            "/api/admin/mods/operator",
            json={"char_id": "char_002_amiya", "preset": "wall_99"},
        )
        assert r.status_code == 200
        body = r.json()
        assert body["revision"] == 3
        assert body["effective_stats"]["maxHp"] == int(round(base["maxHp"] * 10.0))
        assert body["effective_stats"]["def"] == int(round(base["def"] * 5.0))
        assert body["effective_stats"]["magicResistance"] == min(100.0, base["magicResistance"] + 60.0)
        assert body["effective_stats"]["blockCnt"] == base["blockCnt"] + 96

        # turbo_aspd
        r = client.post(
            "/api/admin/mods/operator",
            json={"char_id": "char_002_amiya", "preset": "turbo_aspd"},
        )
        assert r.status_code == 200
        body = r.json()
        assert body["revision"] == 4
        expected_interval = round(base["baseAttackTime"] / max(0.1, (100.0 + 300.0) / 100.0), 3)
        assert body["effective_stats"]["effectiveAttackInterval"] == expected_interval
        assert body["effective_stats"]["atk"] == int(round(base["atk"] * 1.5))
        assert body["mod"]["sp_cost_mult"] == 0.4


def test_custom_override_clamping_and_validation(mod_app):
    with TestClient(mod_app) as client:
        # Invalid char_id -> 400
        assert client.post(
            "/api/admin/mods/operator",
            json={"char_id": "not_a_real_char"},
        ).status_code == 400

        # Invalid preset -> 400
        assert client.post(
            "/api/admin/mods/operator",
            json={"char_id": "char_002_amiya", "preset": "no_such_preset"},
        ).status_code == 400

        # Preset + overrides + out-of-range clamping
        r = client.post(
            "/api/admin/mods/operator",
            json={
                "char_id": "char_002_amiya",
                "preset": "super_3x",
                "hp_mult": 999.0,
                "atk_mult": -5.0,
                "res_add": 999.0,
                "cost_delta": -500,
                "block_add": 500,
                "atk_speed_add": -200.0,
                "respawn_mult": 0.001,
                "sp_cost_mult": 99.0,
                "init_sp_add": 999,
                "note": "clamp test",
            },
        )
        assert r.status_code == 200, r.text
        mod = r.json()["mod"]
        assert mod["hp_mult"] == 50.0
        assert mod["atk_mult"] == 0.1
        assert mod["def_mult"] == 2.5  # inherited from preset
        assert mod["res_add"] == 100.0
        assert mod["cost_delta"] == -99
        assert mod["block_add"] == 99
        assert mod["atk_speed_add"] == -50.0
        assert mod["respawn_mult"] == 0.05
        assert mod["sp_cost_mult"] == 5.0
        assert mod["init_sp_add"] == 200
        assert mod["note"] == "clamp test"

        # Disabled mod reverts effective_stats back to base_stats
        r_dis = client.post(
            "/api/admin/mods/operator",
            json={"char_id": "char_002_amiya", "enabled": False, "atk_mult": 10.0},
        )
        assert r_dis.status_code == 200
        body_dis = r_dis.json()
        assert body_dis["effective_stats"]["atk"] == body_dis["base_stats"]["atk"]
        assert body_dis["effective_stats"]["effectiveAttackInterval"] == body_dis["base_stats"]["baseAttackTime"]


def test_active_import_delete_reset_and_toggle_loader(mod_app):
    with TestClient(mod_app) as client:
        # Import with valid + invalid entries
        r_imp = client.post(
            "/api/admin/mods/import",
            json={
                "mods": {
                    "char_002_amiya": {"atk_mult": 4.0, "note": "boss"},
                    "char_003_kalts": {"hp_mult": 2.0},
                    "bad_char_id": {"atk_mult": 2.0},
                    "char_010_chen": {"atk_mult": "not-a-number"},
                },
                "replace": False,
            },
        )
        assert r_imp.status_code == 200, r_imp.text
        imp_data = r_imp.json()
        assert imp_data["imported"] == 2
        assert imp_data["count"] == 2
        assert set(imp_data["skipped"]) == {"bad_char_id", "char_010_chen"}

        # Active listing
        r_act = client.get("/api/admin/mods/active")
        assert r_act.status_code == 200
        act = r_act.json()
        assert act["ok"] is True
        assert act["count"] == 2
        assert act["revision"] == imp_data["revision"]
        assert isinstance(act["ab_packs"], list)
        assert len(act["entries"]) == 2

        # Delete existing
        r_del = client.delete("/api/admin/mods/operator/char_003_kalts")
        assert r_del.status_code == 200
        assert r_del.json()["count"] == 1

        # Delete missing -> 404
        assert client.delete("/api/admin/mods/operator/char_003_kalts").status_code == 404

        # Replace import
        r_rep = client.post(
            "/api/admin/mods/import",
            json={
                "mods": {"char_010_chen": {"atk_mult": 2.5}},
                "replace": True,
            },
        )
        assert r_rep.status_code == 200
        assert r_rep.json()["count"] == 1
        assert "char_010_chen" in client.get("/api/admin/mods/active").json()["mods"]

        # Reset all
        r_rst = client.post("/api/admin/mods/reset-all")
        assert r_rst.status_code == 200
        assert r_rst.json()["count"] == 0
        assert client.get("/api/admin/mods/active").json()["count"] == 0

        # Toggle mod loader (fixture restores conf/config.json afterwards)
        r_on = client.post("/api/admin/mods/toggle-loader", json={"enabled": True})
        assert r_on.status_code == 200
        assert r_on.json()["mod_loader_enabled"] is True
        assert client.get("/api/admin/mods/active").json()["mod_loader_enabled"] is True

        r_off = client.post("/api/admin/mods/toggle-loader", json={"enabled": False})
        assert r_off.status_code == 200
        assert r_off.json()["mod_loader_enabled"] is False


# ---------------------------------------------------------------------------
# 2. Battle Replay Manager
# ---------------------------------------------------------------------------


def test_battle_replay_roundtrip_decoded_and_encoded(mod_app, test_player_id):
    stage_a = "main_00-01"
    stage_b = "main_01-01"
    payload_a = {"campaignOnlyVersion": 0, "timestamp": 1700000000, "journal": {"logs": []}}
    payload_b = {"campaignOnlyVersion": 0, "timestamp": 1700000100, "journal": {"logs": [1, 2]}}
    encoded_b = encode_battle_replay(payload_b)

    with TestClient(mod_app) as client:
        # Initially empty
        r_list = client.get("/api/admin/replays", params={"player_id": test_player_id})
        assert r_list.status_code == 200
        assert r_list.json()["replays"] == []

        # Missing replay -> 404
        assert client.get(
            f"/api/admin/replays/{stage_a}", params={"player_id": test_player_id}
        ).status_code == 404
        assert client.delete(
            f"/api/admin/replays/{stage_a}", params={"player_id": test_player_id}
        ).status_code == 404

        # Invalid encoded / missing payload -> 400
        assert client.post(
            f"/api/admin/replays/{stage_a}",
            json={"player_id": test_player_id},
        ).status_code == 400
        assert client.post(
            f"/api/admin/replays/{stage_a}",
            json={"player_id": test_player_id, "encoded": "not-valid-b64-zip"},
        ).status_code == 400

        # Save decoded payload
        r_sa = client.post(
            f"/api/admin/replays/{stage_a}",
            json={"player_id": test_player_id, "decoded": payload_a},
        )
        assert r_sa.status_code == 200, r_sa.text

        # Save encoded payload
        r_sb = client.post(
            f"/api/admin/replays/{stage_b}",
            json={"player_id": test_player_id, "encoded": encoded_b},
        )
        assert r_sb.status_code == 200, r_sb.text

        # Verify hasBattleReplay flag in player data
        async def _get_flag(sid: str):
            pd = await PlayerData.create(player_id=test_player_id)
            return pd["dungeon"]["stages"][sid]["hasBattleReplay"] if sid in pd["dungeon"]["stages"] else None

        assert asyncio.run(_get_flag(stage_a)) == 1
        assert asyncio.run(_get_flag(stage_b)) == 1

        # List replays enriched with stage_table
        r_list2 = client.get("/api/admin/replays", params={"player_id": test_player_id})
        assert r_list2.status_code == 200
        items = {it["stage_id"]: it for it in r_list2.json()["replays"]}
        assert stage_a in items and stage_b in items
        assert items[stage_a]["code"] == "0-1"
        assert items[stage_a]["size_bytes"] > 0
        assert items[stage_a]["updated_at"] is not None

        # Get roundtrip
        r_ga = client.get(f"/api/admin/replays/{stage_a}", params={"player_id": test_player_id})
        assert r_ga.status_code == 200
        assert r_ga.json()["decoded"] == payload_a
        assert isinstance(r_ga.json()["encoded"], str) and r_ga.json()["encoded"]

        r_gb = client.get(f"/api/admin/replays/{stage_b}", params={"player_id": test_player_id})
        assert r_gb.status_code == 200
        assert r_gb.json()["decoded"] == payload_b

        # Traversal rejection -> 400
        assert client.delete(
            "/api/admin/replays/..%5Cevil", params={"player_id": test_player_id}
        ).status_code == 400

        # Delete stage_a clears flag
        r_da = client.delete(f"/api/admin/replays/{stage_a}", params={"player_id": test_player_id})
        assert r_da.status_code == 200
        assert r_da.json()["deleted"] == stage_a
        assert asyncio.run(_get_flag(stage_a)) == 0
        assert client.get(
            f"/api/admin/replays/{stage_a}", params={"player_id": test_player_id}
        ).status_code == 404


# ---------------------------------------------------------------------------
# 3. Topology & LAN Status
# ---------------------------------------------------------------------------


def test_topology_status_and_lan_info(mod_app):
    with TestClient(mod_app) as client:
        r_top = client.get("/api/admin/rlv2/topology-status")
        assert r_top.status_code == 200, r_top.text
        top = r_top.json()
        assert top["ok"] is True
        theme_map = {t["theme"]: t for t in top["themes"]}
        assert {"rogue_1", "rogue_2", "rogue_3", "rogue_4", "rogue_5", "rogue_6"} <= set(theme_map.keys())
        for t in top["themes"]:
            assert isinstance(t["zones"], int)
            assert t["source"] in ("official", "procedural")
        assert isinstance(top["official_zip_note"], str) and top["official_zip_note"]

        r_lan = client.get("/api/admin/network/lan-info")
        assert r_lan.status_code == 200, r_lan.text
        lan = r_lan.json()
        assert lan["ok"] is True
        assert isinstance(lan["game_host"], str)
        assert isinstance(lan["game_port"], int)
        assert isinstance(lan["admin_host"], str)
        assert isinstance(lan["admin_port"], int)
        assert isinstance(lan["lan_enabled"], bool)
        assert isinstance(lan["lan_ips"], list)
        assert all(not ip.startswith("127.") and ip != "0.0.0.0" for ip in lan["lan_ips"])
