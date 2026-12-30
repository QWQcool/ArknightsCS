"""FastAPI HTTP E2E tests for Director, Archives, SL Tree, Portrait Calibration,
Custom Char Validator, Campaign Mod Packs, and Port Isolation."""

from __future__ import annotations

import base64
import struct
import zlib

from fastapi.testclient import TestClient
import pytest

from openbachelors.admin import battle_reports as br_mod
from openbachelors.admin import slots_and_illusts as si_mod
from openbachelors.admin import snapshots as snap_mod
from openbachelors.admin import studio_bundle as sb_mod
from openbachelors.admin import studio_chars as sc_mod
from openbachelors.admin import studio_director as sd_mod
from openbachelors.admin import studio_levels as sl_mod
from openbachelors.admin import studio_roguelike as sr_mod
from openbachelors.admin import studio_stories as ss_mod
from openbachelors.admin_app import app as admin_app
from openbachelors.app import app as game_app


def _make_tiny_png(w: int = 2, h: int = 2) -> bytes:
    raw = b"".join(b"\x00" + b"\xff\x00\x80\xff" * w for _ in range(h))
    def _chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack("!I", len(data)) + tag + data + struct.pack("!I", crc)
    ihdr = struct.pack("!IIBBBBB", w, h, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", zlib.compress(raw)) + _chunk(b"IEND", b"")


@pytest.fixture()
def isolated_api_client(tmp_path, monkeypatch):
    monkeypatch.setattr(br_mod, "BATTLE_REPORTS_DIR", tmp_path / "battle_reports")
    monkeypatch.setattr(sr_mod, "STUDIO_PACKS_DIR", tmp_path / "roguelike_packs")
    monkeypatch.setattr(sr_mod, "TECH_TREE_PATH", tmp_path / "tech_tree.json")
    monkeypatch.setattr(sr_mod, "STUDIO_RULES_PATH", tmp_path / "runtime_rules.json")
    monkeypatch.setattr(ss_mod, "STUDIO_STORIES_DIR", tmp_path / "story_packs")
    monkeypatch.setattr(ss_mod, "STORY_STATE_PATH", tmp_path / "story_state.json")
    monkeypatch.setattr(ss_mod, "_TRANSIENT_STORY_OVERRIDES", {})
    monkeypatch.setattr(ss_mod, "_TRANSIENT_STORY_REVISION", 0)
    monkeypatch.setattr(sc_mod, "STUDIO_CHARS_DIR", tmp_path / "custom_chars")
    monkeypatch.setattr(sl_mod, "STUDIO_LEVELS_DIR", tmp_path / "custom_levels")
    monkeypatch.setattr(sl_mod, "LEVEL_RUNTIME_PATH", tmp_path / "level_runtime.json")
    monkeypatch.setattr(sl_mod, "SIMULATOR_CONFIG_PATH", tmp_path / "simulator_bridge.json")
    monkeypatch.setattr(sb_mod, "OPERATOR_MODS_PATH", tmp_path / "operator_mods.json")
    monkeypatch.setattr(sd_mod, "RUN_ARCHIVES_DIR", tmp_path / "run_archives")
    monkeypatch.setattr(sd_mod, "DIRECTOR_TRIGGERS_PATH", tmp_path / "director_triggers.json")
    monkeypatch.setattr(snap_mod, "SNAPSHOTS_ROOT", tmp_path / "rlv2_snapshots")
    monkeypatch.setattr(si_mod, "CUSTOM_ILLUSTS_DIR", tmp_path / "custom_illusts")
    monkeypatch.setattr(sb_mod, "_use_mod_sandbox", lambda: False)
    return TestClient(admin_app)


def test_director_port_isolation():
    game_paths = set(game_app.openapi().get("paths", {}).keys())
    assert not any(p.startswith("/api/admin/studio/director") for p in game_paths)

    admin_paths = set(admin_app.openapi().get("paths", {}).keys())
    assert "/api/admin/studio/director/live" in admin_paths
    assert "/api/admin/studio/director/presets" in admin_paths
    assert "/api/admin/studio/director/splice" in admin_paths
    assert "/api/admin/studio/director/triggers" in admin_paths
    assert "/api/admin/reports/leaderboard" in admin_paths
    assert "/api/admin/studio/reports/leaderboard" in admin_paths
    assert "/api/admin/rlv2/snapshots/tree" in admin_paths
    assert "/api/admin/illusts/transforms" in admin_paths
    assert "/api/admin/illusts/portrait-index" in admin_paths
    assert "/api/admin/studio/chars/validate-combo" in admin_paths
    assert "/api/admin/studio/campaign/inspect" in admin_paths


def test_http_director_presets_illust_transforms_validator_and_campaign(isolated_api_client):
    c = isolated_api_client

    # 1. Director 5 presets
    r = c.get("/api/admin/studio/director/presets?theme=rogue_5")
    assert r.status_code == 200
    body = r.json()
    assert body["ok"] is True
    assert len(body["presets"]) == 5

    # 2. Illust transforms + portrait index
    png_b64 = base64.b64encode(_make_tiny_png()).decode("ascii")
    r_up = c.post(
        "/api/admin/illusts/upload",
        json={"filename": "char_504_rguard.png", "data_base64": png_b64},
    )
    assert r_up.status_code == 200

    r_tr = c.post(
        "/api/admin/illusts/transforms",
        json={"key": "char_504_rguard", "offset_x": 42, "offset_y": -18, "scale": 1.25, "flip_x": True},
    )
    assert r_tr.status_code == 200
    assert r_tr.json()["transform"]["offset_x"] == 42.0
    assert r_tr.json()["transform"]["flip_x"] is True

    r_idx = c.get("/api/admin/illusts/portrait-index")
    assert r_idx.status_code == 200
    idx = r_idx.json()
    assert "char_504_rguard" in idx["char_map"]
    assert idx["char_map"]["char_504_rguard"]["url"] == "/api/admin/illusts/file/char_504_rguard.png"
    assert idx["char_map"]["char_504_rguard"]["transform"]["scale"] == 1.25

    # 3. Custom char combo validator
    r_val = c.post(
        "/api/admin/studio/chars/validate-combo",
        json={
            "base_char_id": "char_002_amiya",
            "skills": ["skchr_amiya_2"],
            "stats": {"max_hp": 2200, "atk": 880, "def": 200},
        },
    )
    assert r_val.status_code == 200
    assert r_val.json()["valid"] is True

    # 4. Snapshots tree endpoint (empty is valid)
    r_tree = c.get("/api/admin/rlv2/snapshots/tree?player_id=default")
    assert r_tree.status_code == 200
    assert r_tree.json()["ok"] is True
    assert isinstance(r_tree.json()["nodes"], list)

    # 5. Director archives list + path traversal rejection
    r_arch = c.get("/api/admin/studio/director/archives")
    assert r_arch.status_code == 200
    assert r_arch.json()["ok"] is True

    r_bad = c.get("/api/admin/studio/director/archives/..%2Fsecret")
    assert r_bad.status_code in (400, 404)


def test_http_director_triggers_crud_and_real_rlv2_run_auto_firing(isolated_api_client):
    from pathlib import Path
    import shutil
    import time
    from uuid import uuid4
    from openbachelors.const.filepath import MULTI_USER_SAV_DIRPATH

    c = isolated_api_client
    pid = f"pytest_dir_trig_{int(time.time())}_{uuid4().hex[:6]}"
    sav_dir = Path(MULTI_USER_SAV_DIRPATH) / pid

    try:
        # 1. Trigger REST CRUD + template instantiation
        r_list0 = c.get(f"/api/admin/studio/director/triggers?player_id={pid}")
        assert r_list0.status_code == 200
        assert len(r_list0.json()["templates"]) == 3

        for tpl_id in (
            "tpl_floor2_treasure_blessing",
            "tpl_floor1_win_boss_express",
            "tpl_floor2_reshape_floor3",
        ):
            r_tpl = c.post(
                "/api/admin/studio/director/triggers/from-template",
                json={"template_id": tpl_id},
            )
            assert r_tpl.status_code == 200, r_tpl.text

        r_custom = c.post(
            "/api/admin/studio/director/triggers",
            json={
                "id": "e2e_run_start_bonus",
                "name": "开局启动资金",
                "enabled": True,
                "theme": "",
                "once_per_run": True,
                "description": "开局赠送 +7 源石锭",
                "when": {"event": "run_start"},
                "then": [
                    {"kind": "grant_rewards", "gold": 7},
                    {"kind": "banner_note", "text": "开局补给已到账"},
                ],
            },
        )
        assert r_custom.status_code == 200

        # Toggle off & back on, and create+delete a disposable rule
        r_tmp = c.post(
            "/api/admin/studio/director/triggers",
            json={
                "id": "e2e_temp_delete",
                "name": "待删除规则",
                "when": {"event": "run_start"},
                "then": [{"kind": "banner_note", "text": "temp"}],
            },
        )
        assert r_tmp.status_code == 200
        assert (
            c.post(
                "/api/admin/studio/director/triggers/e2e_temp_delete/toggle",
                json={"enabled": False},
            ).json()["rule"]["enabled"]
            is False
        )
        assert (
            c.delete("/api/admin/studio/director/triggers/e2e_temp_delete").status_code == 200
        )

        # 2. Simulate a real roguelike run (rogue_1) via game_app!
        headers = {"secret": pid}
        with TestClient(game_app) as gclient:
            assert (
                gclient.post(
                    "/rlv2/createGame",
                    json={"theme": "rogue_1", "mode": "NORMAL", "modeGrade": 0},
                    headers=headers,
                ).status_code
                == 200
            )
            assert (
                gclient.post(
                    "/rlv2/chooseInitialRelic", json={"select": "0"}, headers=headers
                ).status_code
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
            assert (
                gclient.post("/rlv2/finishEvent", json={}, headers=headers).status_code
                == 200
            )

            # Verify run_start trigger fired automatically!
            live1 = c.get(f"/api/admin/studio/director/live?player_id={pid}").json()
            assert live1["active"] is True
            assert "e2e_run_start_bonus" in live1["fired_triggers"]

            # Stamp a clean 2-step Floor 1 zone (entrance battle -> exit shop) so we can battle_win AND advance to Zone 2
            r_z1 = c.post(
                "/api/admin/studio/director/zone",
                json={
                    "player_id": pid,
                    "target_zone_idx": 1,
                    "zone_data": {
                        "id": "zone_1",
                        "nodes": [
                            {
                                "id": "0",
                                "x": 0,
                                "y": 0,
                                "type": "BATTLE",
                                "stage": "ro1_n_1_1",
                                "next": ["100"],
                            },
                            {
                                "id": "100",
                                "x": 1,
                                "y": 0,
                                "type": "SHOP",
                                "next": [],
                                "zone_end": True,
                            },
                        ],
                    },
                },
            )
            assert r_z1.status_code == 200

            # Start & win battle at (0, 0) on Floor 1 -> fires tpl_floor1_win_boss_express!
            assert (
                gclient.post(
                    "/rlv2/moveAndBattleStart",
                    json={"to": {"x": 0, "y": 0}, "squad": {"slots": []}},
                    headers=headers,
                ).status_code
                == 200
            )
            assert (
                gclient.post(
                    "/rlv2/battleFinish",
                    json={"data": {"completeState": 3, "isWin": True}},
                    headers=headers,
                ).status_code
                == 200
            )
            assert (
                gclient.post(
                    "/rlv2/finishBattleReward", json={}, headers=headers
                ).status_code
                == 200
            )

            live_after_win = c.get(f"/api/admin/studio/director/live?player_id={pid}").json()
            assert "tpl_floor1_win_boss_express" in live_after_win["fired_triggers"]
            assert live_after_win["spliced_count"] >= 1
            gold_before_z2 = live_after_win["property"]["gold"]
            hope_before_z2 = live_after_win["property"]["hope"]

            # Move to Floor 1 exit shop (1, 0) and leave -> advances to Zone 2 (1001) & fires both Floor 2 templates!
            assert (
                gclient.post(
                    "/rlv2/moveTo", json={"to": {"x": 1, "y": 0}}, headers=headers
                ).status_code
                == 200
            )
            assert (
                gclient.post(
                    "/rlv2/shopAction", json={"leave": True}, headers=headers
                ).status_code
                == 200
            )

            live_z2 = c.get(f"/api/admin/studio/director/live?player_id={pid}").json()
            assert live_z2["cursor"]["zone"] == 1001
            assert "tpl_floor2_treasure_blessing" in live_z2["fired_triggers"]
            assert "tpl_floor2_reshape_floor3" in live_z2["fired_triggers"]
            assert live_z2["property"]["gold"] == gold_before_z2 + 18
            assert live_z2["property"]["hope"] == hope_before_z2 + 6
            assert live_z2["zones"]["1002"]["preset_id"] == "official_boon_garden"

            # Manual fire endpoint works on ongoing live run
            r_fire = c.post(
                "/api/admin/studio/director/triggers/e2e_run_start_bonus/fire",
                json={"player_id": pid, "force": True},
            )
            assert r_fire.status_code == 200
            assert r_fire.json()["fired"] is True

            # Starting a new run naturally clears _studio_fired_triggers and _studio_trigger_log
            gclient.post("/rlv2/giveUpGame", json={}, headers=headers)
            gclient.post(
                "/rlv2/createGame",
                json={"theme": "rogue_1", "mode": "NORMAL", "modeGrade": 0},
                headers=headers,
            )
            live_fresh = c.get(f"/api/admin/studio/director/live?player_id={pid}").json()
            assert live_fresh["fired_triggers"] == []
            assert live_fresh["trigger_log"] == []
    finally:
        if sav_dir.exists():
            shutil.rmtree(sav_dir, ignore_errors=True)
