"""End-to-end tests for Studio S5 (Level Editor, Carrier Runtime, Simulator Bridge & Bundle)."""

from __future__ import annotations

import copy
import json
from pathlib import Path
import socket
import threading

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from openbachelors.admin import battle_reports as br_mod
from openbachelors.admin import mod_sandbox as ms_mod
from openbachelors.admin import studio_bundle as sb_mod
from openbachelors.admin import studio_chars as sc_mod
from openbachelors.admin import studio_levels as sl_mod
from openbachelors.admin import studio_roguelike as sr_mod
from openbachelors.admin import studio_stories as ss_mod
from openbachelors.admin import trainer_state as ts_mod
from openbachelors.admin.studio_router import router as studio_router
from openbachelors.app import app as game_app
from openbachelors.const.filepath import ENEMY_HANDBOOK_TABLE
from openbachelors.util.const_json_loader import const_json_loader


@pytest.fixture()
def isolated_s5(tmp_path, monkeypatch):
    reports_dir = tmp_path / "battle_reports"
    packs_dir = tmp_path / "roguelike_packs"
    stories_dir = tmp_path / "story_packs"
    chars_dir = tmp_path / "custom_chars"
    levels_dir = tmp_path / "custom_levels"
    level_runtime_path = tmp_path / "level_runtime.json"
    sim_config_path = tmp_path / "simulator_bridge.json"
    sim_export_dir = tmp_path / "sim_export"
    sim_export_dir.mkdir(parents=True, exist_ok=True)
    story_state_path = tmp_path / "story_state.json"
    tech_path = tmp_path / "tech_tree.json"
    rules_path = tmp_path / "runtime_rules.json"
    mods_path = tmp_path / "operator_mods.json"
    trainer_path = tmp_path / "trainer_state.json"

    monkeypatch.setattr(br_mod, "BATTLE_REPORTS_DIR", reports_dir)
    monkeypatch.setattr(sr_mod, "STUDIO_PACKS_DIR", packs_dir)
    monkeypatch.setattr(sr_mod, "TECH_TREE_PATH", tech_path)
    monkeypatch.setattr(sr_mod, "STUDIO_RULES_PATH", rules_path)
    monkeypatch.setattr(ss_mod, "STUDIO_STORIES_DIR", stories_dir)
    monkeypatch.setattr(ss_mod, "STORY_STATE_PATH", story_state_path)
    monkeypatch.setattr(sc_mod, "STUDIO_CHARS_DIR", chars_dir)
    monkeypatch.setattr(sl_mod, "STUDIO_LEVELS_DIR", levels_dir)
    monkeypatch.setattr(sl_mod, "LEVEL_RUNTIME_PATH", level_runtime_path)
    monkeypatch.setattr(sl_mod, "SIMULATOR_CONFIG_PATH", sim_config_path)
    monkeypatch.setattr(sl_mod, "SIMULATOR_EXPORT_ROOT", tmp_path)
    monkeypatch.setattr(ms_mod, "OPERATOR_MODS_PATH", mods_path)
    monkeypatch.setattr(sb_mod, "OPERATOR_MODS_PATH", mods_path)

    old_trainer_path = ts_mod.trainer_state_store._path
    ts_mod.trainer_state_store.set_path(trainer_path)

    yield {
        "tmp_path": tmp_path,
        "levels_dir": levels_dir,
        "level_runtime_path": level_runtime_path,
        "sim_config_path": sim_config_path,
        "sim_export_dir": sim_export_dir,
    }

    ts_mod.trainer_state_store.set_path(old_trainer_path)


@pytest.fixture()
def s5_client(isolated_s5):
    mini_app = FastAPI()
    mini_app.include_router(studio_router)
    with TestClient(mini_app) as client:
        yield client


def test_enemy_search_and_builtin_enemy_ids_exist(s5_client):
    assert ENEMY_HANDBOOK_TABLE in const_json_loader
    enemy_data = const_json_loader[ENEMY_HANDBOOK_TABLE]["enemyData"].copy()

    # Search Boss Patriot
    res = s5_client.get("/api/admin/studio/enemies", params={"q": "爱国者", "level_type": "BOSS"})
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert any(e["enemy_id"] == "enemy_1506_patrt" for e in body["enemies"])

    # Search slime
    res_s = s5_client.get("/api/admin/studio/enemies", params={"q": "slime"})
    assert res_s.status_code == 200
    slime_ids = {e["enemy_id"] for e in res_s.json()["enemies"]}
    assert {"enemy_1007_slime", "enemy_1007_slime_2"}.issubset(slime_ids)

    # Every enemy referenced in built-in starter levels MUST exist in real enemy_handbook_table.json
    lv_res = s5_client.get("/api/admin/studio/levels")
    assert lv_res.status_code == 200
    levels = lv_res.json()["levels"]
    by_id = {lv["id"]: lv for lv in levels}
    assert set(sl_mod.BUILTIN_LEVEL_IDS).issubset(by_id.keys())
    for bid in sl_mod.BUILTIN_LEVEL_IDS:
        assert by_id[bid]["builtin"] is True
        for sp in by_id[bid]["spawns"]:
            assert sp["enemy_id"] in enemy_data, (
                f"Builtin level {bid} references unknown enemy_id {sp['enemy_id']}"
            )


def test_level_crud_builtin_protection_and_imports(s5_client):
    # Built-in protection
    assert s5_client.delete("/api/admin/studio/levels/rhodes_gauntlet_01").status_code == 400
    builtin_copy = s5_client.get("/api/admin/studio/levels/rhodes_gauntlet_01").json()["level"]
    assert s5_client.post("/api/admin/studio/levels", json=builtin_copy).status_code == 400

    # Save custom level
    custom = copy.deepcopy(builtin_copy)
    custom["id"] = "my_test_arena"
    custom["name"] = "我的测试竞技场"
    custom["builtin"] = False
    save_res = s5_client.post("/api/admin/studio/levels", json=custom)
    assert save_res.status_code == 200
    saved = save_res.json()["level"]
    assert saved["id"] == "my_test_arena"
    assert saved["builtin"] is False

    # Read back
    get_res = s5_client.get("/api/admin/studio/levels/my_test_arena")
    assert get_res.status_code == 200
    assert get_res.json()["level"]["name"] == "我的测试竞技场"

    # Invalid & missing
    assert s5_client.post("/api/admin/studio/levels", json={"schema": "bad"}).status_code == 400
    assert s5_client.get("/api/admin/studio/levels/does_not_exist").status_code == 404
    assert s5_client.delete("/api/admin/studio/levels/does_not_exist").status_code == 404

    # Compile & import official (static subpath NOT shadowed by /{level_id})
    comp_res = s5_client.get(
        "/api/admin/studio/levels/my_test_arena/compile",
        params={"level_id_override": "Obt/Main/level_main_00-01"},
    )
    assert comp_res.status_code == 200
    official = comp_res.json()["level_json"]
    assert official["levelId"] == "Obt/Main/level_main_00-01"

    imp_off = s5_client.post(
        "/api/admin/studio/levels/import/official",
        json={"level_json": official, "level_id": "imported_from_off", "name": "Imported Official"},
    )
    assert imp_off.status_code == 200
    assert imp_off.json()["level"]["id"] == "imported_from_off"
    assert s5_client.get("/api/admin/studio/levels/imported_from_off").status_code == 200

    # Export & import arksim-v2 (strict allowed keys check!)
    exp_v2 = s5_client.get("/api/admin/studio/levels/my_test_arena/export/arksim-v2")
    assert exp_v2.status_code == 200
    v2_data = exp_v2.json()
    assert set(v2_data.keys()) == {"v", "id", "name", "meta", "stage", "spawns"}
    assert set(v2_data["meta"].keys()) == {"difficulty", "tags", "note", "deployLimit", "lifeLimit"}
    assert set(v2_data["stage"].keys()) == {"rows", "rect", "routes"}
    assert all(set(sp.keys()) == {"id", "at", "enemy", "route"} for sp in v2_data["spawns"])

    imp_v2 = s5_client.post(
        "/api/admin/studio/levels/import/arksim-v2",
        json={"data": v2_data, "level_id": "imported_from_v2", "save": False},
    )
    assert imp_v2.status_code == 200
    assert imp_v2.json()["saved"] is False
    assert imp_v2.json()["level"]["id"] == "imported_from_v2"
    assert s5_client.get("/api/admin/studio/levels/imported_from_v2").status_code == 404

    # Delete custom level
    del_res = s5_client.delete("/api/admin/studio/levels/my_test_arena")
    assert del_res.status_code == 200
    assert del_res.json()["deleted"] == "my_test_arena"
    assert s5_client.get("/api/admin/studio/levels/my_test_arena").status_code == 404


def test_carrier_bind_runtime_and_unbind(s5_client):
    # Static /levels/runtime must NOT be shadowed by /levels/{level_id}
    rt0 = s5_client.get("/api/admin/studio/levels/runtime")
    assert rt0.status_code == 200
    assert rt0.json() == {"ok": True, "revision": 0, "bindings": []}

    # Bind starter level to real stage_id main_00-01
    b1 = s5_client.post(
        "/api/admin/studio/levels/rhodes_gauntlet_01/bind",
        json={"stage_id": "main_00-01"},
    )
    assert b1.status_code == 200
    body1 = b1.json()
    assert body1["ok"] is True
    assert body1["revision"] == 1
    assert body1["binding"]["stage_id"] == "main_00-01"
    assert body1["binding"]["level_key"] == "Obt/Main/level_main_00-01"

    # Bind with explicit level_key
    b2 = s5_client.post(
        "/api/admin/studio/levels/boss_arena_patriot/bind",
        json={"stage_id": "custom_stage_99", "level_key": "Obt/Custom/level_custom_99"},
    )
    assert b2.status_code == 200
    assert b2.json()["revision"] == 2

    # Runtime payload contains compiled level_json for both bindings
    rt1 = s5_client.get("/api/admin/studio/levels/runtime").json()
    assert rt1["ok"] is True
    assert rt1["revision"] == 2
    by_stage = {b["stage_id"]: b for b in rt1["bindings"]}
    assert set(by_stage.keys()) == {"main_00-01", "custom_stage_99"}
    assert by_stage["main_00-01"]["level_json"]["levelId"] == "Obt/Main/level_main_00-01"
    assert by_stage["custom_stage_99"]["custom_level_id"] == "boss_arena_patriot"

    # Unbind static subpath DELETE /levels/bindings/{stage_id}
    u1 = s5_client.delete("/api/admin/studio/levels/bindings/main_00-01")
    assert u1.status_code == 200
    assert u1.json()["revision"] == 3
    assert s5_client.delete("/api/admin/studio/levels/bindings/main_00-01").status_code == 404

    rt2 = s5_client.get("/api/admin/studio/levels/runtime").json()
    assert len(rt2["bindings"]) == 1
    assert rt2["bindings"][0]["stage_id"] == "custom_stage_99"


def test_simulator_bridge_config_tcp_probe_and_export(isolated_s5, s5_client):
    # Default config
    cfg0 = s5_client.get("/api/admin/studio/simulator/config")
    assert cfg0.status_code == 200
    assert cfg0.json()["ok"] is True

    # Export before export_dir configured -> 400
    assert (
        s5_client.post("/api/admin/studio/levels/rhodes_gauntlet_01/export-to-simulator").status_code
        == 400
    )

    # Start an ephemeral local TCP listener for real probe verification
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.bind(("127.0.0.1", 0))
    srv.listen(4)
    port = srv.getsockname()[1]
    stop_evt = threading.Event()

    def _accept_loop():
        srv.settimeout(0.2)
        while not stop_evt.is_set():
            try:
                conn, _ = srv.accept()
                conn.close()
            except socket.timeout:
                continue
            except OSError:
                break

    t = threading.Thread(target=_accept_loop, daemon=True)
    t.start()
    try:
        # Update config with scheme prefix -> must strip http:// / https:// cleanly!
        upd = s5_client.post(
            "/api/admin/studio/simulator/config",
            json={
                "simulator_host": f"https://127.0.0.1:{port}/",
                "use_https": False,
                "export_dir": str(isolated_s5["sim_export_dir"]),
            },
        )
        assert upd.status_code == 200
        assert upd.json()["config"]["simulator_host"] == f"127.0.0.1:{port}"
        assert upd.json()["simulator_url"] == f"http://127.0.0.1:{port}"

        # Probe reachable TCP socket
        probe_ok = s5_client.post("/api/admin/studio/simulator/probe", json={})
        assert probe_ok.status_code == 200
        pbody = probe_ok.json()
        assert pbody["ok"] is True
        assert pbody["reachable"] is True
        assert pbody["host"] == "127.0.0.1"
        assert pbody["port"] == port
        assert pbody["latency_ms"] >= 0.0
    finally:
        stop_evt.set()
        srv.close()
        t.join(timeout=2.0)

    # After closing server, probe should report reachable=False
    probe_down = s5_client.post(
        "/api/admin/studio/simulator/probe",
        json={"simulator_host": f"127.0.0.1:{port}"},
    )
    assert probe_down.status_code == 200
    assert probe_down.json()["ok"] is True
    assert probe_down.json()["reachable"] is False

    # Export to configured export_dir writes <id>.json with arksim-v2 schema
    exp = s5_client.post("/api/admin/studio/levels/rhodes_gauntlet_01/export-to-simulator")
    assert exp.status_code == 200
    ebody = exp.json()
    assert ebody["ok"] is True
    out_path = Path(ebody["written_path"])
    assert out_path == isolated_s5["sim_export_dir"] / "rhodes_gauntlet_01.json"
    assert out_path.is_file()
    written = json.loads(out_path.read_text(encoding="utf-8"))
    assert set(written.keys()) == {"v", "id", "name", "meta", "stage", "spawns"}
    assert written["v"] == 2
    assert written["id"] == "rhodes_gauntlet_01"

    # Bad export_dir -> 400
    s5_client.post(
        "/api/admin/studio/simulator/config",
        json={"export_dir": str(isolated_s5["tmp_path"] / "nonexistent_dir")},
    )
    assert (
        s5_client.post("/api/admin/studio/levels/rhodes_gauntlet_01/export-to-simulator").status_code
        == 400
    )


def test_bundle_roundtrip_summary_and_port_isolation(s5_client):
    custom = s5_client.get("/api/admin/studio/levels/boss_arena_patriot").json()["level"]
    custom["id"] = "bundle_test_lv"
    custom["name"] = "Bundle Test Level"
    custom["builtin"] = False
    assert s5_client.post("/api/admin/studio/levels", json=custom).status_code == 200
    assert (
        s5_client.post(
            "/api/admin/studio/levels/bundle_test_lv/bind",
            json={"stage_id": "main_00-01"},
        ).status_code
        == 200
    )

    # Summary includes levels_count and level_bindings_count
    summary = s5_client.get("/api/admin/studio/summary").json()
    assert summary["levels_count"] == 3  # 2 builtin + 1 user
    assert summary["level_bindings_count"] == 1

    # Export bundle includes custom_levels
    bundle = s5_client.post(
        "/api/admin/studio/bundle/export",
        json={"name": "S5 Bundle", "include_builtin": False},
    ).json()
    assert len(bundle["payload"]["custom_levels"]) == 1
    assert bundle["payload"]["custom_levels"][0]["id"] == "bundle_test_lv"

    # Validate detects missing enemy ref when enemy_id doesn't exist in enemy_handbook_table
    bad_ref_bundle = copy.deepcopy(bundle)
    bad_ref_bundle["payload"]["custom_levels"][0]["spawns"][0]["enemy_id"] = "enemy_9999_ghost"
    bad_ref_bundle["sha256"] = sb_mod.compute_bundle_sha256(bad_ref_bundle["payload"])
    val_bad = s5_client.post("/api/admin/studio/bundle/validate", json=bad_ref_bundle).json()
    assert val_bad["ok"] is True
    assert any(
        m["kind"] == "enemy" and m["id"] == "enemy_9999_ghost"
        for m in val_bad["missing_refs"]
    )

    # Delete user level & re-import via bundle
    assert s5_client.delete("/api/admin/studio/levels/bundle_test_lv").status_code == 200
    assert s5_client.get("/api/admin/studio/levels/bundle_test_lv").status_code == 404
    imp = s5_client.post(
        "/api/admin/studio/bundle/import",
        json={"bundle": bundle, "mode": "merge", "trigger_reload": False},
    ).json()
    assert imp["ok"] is True
    assert imp["imported"]["custom_levels"] == ["bundle_test_lv"]
    assert s5_client.get("/api/admin/studio/levels/bundle_test_lv").status_code == 200

    # Port isolation: NONE of the S5 routes exist on game_app
    with TestClient(game_app) as gclient:
        for path in (
            "/api/admin/studio/enemies",
            "/api/admin/studio/levels",
            "/api/admin/studio/levels/bindings",
            "/api/admin/studio/levels/runtime",
            "/api/admin/studio/levels/rhodes_gauntlet_01",
            "/api/admin/studio/levels/rhodes_gauntlet_01/compile",
            "/api/admin/studio/levels/rhodes_gauntlet_01/export/arksim-v2",
            "/api/admin/studio/simulator/config",
        ):
            assert gclient.get(path).status_code == 404, f"GET {path} leaked onto game_app!"
        for path in (
            "/api/admin/studio/levels",
            "/api/admin/studio/levels/import/official",
            "/api/admin/studio/levels/import/arksim-v2",
            "/api/admin/studio/levels/rhodes_gauntlet_01/bind",
            "/api/admin/studio/levels/rhodes_gauntlet_01/export-to-simulator",
            "/api/admin/studio/simulator/config",
            "/api/admin/studio/simulator/probe",
        ):
            assert gclient.post(path, json={}).status_code == 404, f"POST {path} leaked onto game_app!"
        for path in (
            "/api/admin/studio/levels/bindings/main_00-01",
            "/api/admin/studio/levels/rhodes_gauntlet_01",
        ):
            assert gclient.delete(path).status_code == 404, f"DELETE {path} leaked onto game_app!"


def test_s5_security_aliases_bindings_and_report_id_guard(isolated_s5, s5_client, monkeypatch):
    # GET /studio/levels/bindings is NOT shadowed by /studio/levels/{level_id}, and /levels includes bindings
    b0 = s5_client.get("/api/admin/studio/levels/bindings")
    assert b0.status_code == 200
    assert b0.json() == {"ok": True, "revision": 0, "bindings": []}
    assert s5_client.get("/api/admin/studio/levels").json()["bindings"] == []

    assert (
        s5_client.post(
            "/api/admin/studio/levels/rhodes_gauntlet_01/bind",
            json={"stage_id": "main_00-01"},
        ).status_code
        == 200
    )
    b1 = s5_client.get("/api/admin/studio/levels/bindings").json()
    assert b1["revision"] == 1
    assert len(b1["bindings"]) == 1
    assert b1["bindings"][0]["stage_id"] == "main_00-01"
    assert len(s5_client.get("/api/admin/studio/levels").json()["bindings"]) == 1

    # SSRF guard blocks link-local metadata IP, public IPs, and IPv4-mapped metadata IP
    for bad_host in ("169.254.169.254:80", "8.8.8.8:443", "[::ffff:169.254.169.254]:80"):
        r_ssrf = s5_client.post(
            "/api/admin/studio/simulator/probe",
            json={"simulator_host": bad_host},
        )
        assert r_ssrf.status_code == 400, f"Expected SSRF 400 for {bad_host}, got {r_ssrf.status_code}"

    # Simulator config notes field roundtrip + export-to-simulator export_dir override
    override_dir = isolated_s5["tmp_path"] / "override_export"
    override_dir.mkdir(parents=True, exist_ok=True)
    cfg_res = s5_client.post(
        "/api/admin/studio/simulator/config",
        json={"notes": "local bridge note"},
    )
    assert cfg_res.status_code == 200
    assert cfg_res.json()["config"]["notes"] == "local bridge note"

    exp_ov = s5_client.post(
        "/api/admin/studio/levels/rhodes_gauntlet_01/export-to-simulator",
        json={"export_dir": str(override_dir)},
    )
    assert exp_ov.status_code == 200
    assert Path(exp_ov.json()["written_path"]) == override_dir / "rhodes_gauntlet_01.json"

    # Nonexistent export_dir override -> 400
    assert (
        s5_client.post(
            "/api/admin/studio/levels/rhodes_gauntlet_01/export-to-simulator",
            json={"export_dir": str(isolated_s5["tmp_path"] / "missing_dir")},
        ).status_code
        == 400
    )

    # Symlink target refusal on export_level_to_simulator_dir
    target_path = override_dir / "rhodes_gauntlet_01.json"
    orig_is_symlink = Path.is_symlink

    def _fake_is_symlink(self: Path) -> bool:
        if self == target_path:
            return True
        return orig_is_symlink(self)

    monkeypatch.setattr(Path, "is_symlink", _fake_is_symlink)
    assert (
        s5_client.post(
            "/api/admin/studio/levels/rhodes_gauntlet_01/export-to-simulator",
            json={"export_dir": str(override_dir)},
        ).status_code
        == 400
    )
    monkeypatch.setattr(Path, "is_symlink", orig_is_symlink)

    # Traversal / escape detection on resolved parent mismatch
    outside_target = isolated_s5["tmp_path"] / "escape.json"
    orig_resolve = Path.resolve

    def _fake_resolve(self: Path, strict: bool = False) -> Path:
        if self == target_path:
            return outside_target
        return orig_resolve(self, strict=strict)

    monkeypatch.setattr(Path, "resolve", _fake_resolve)
    assert (
        s5_client.post(
            "/api/admin/studio/levels/rhodes_gauntlet_01/export-to-simulator",
            json={"export_dir": str(override_dir)},
        ).status_code
        == 400
    )
    monkeypatch.setattr(Path, "resolve", orig_resolve)

    # Request aliases: import/official (level_data + id) and import/arksim-v2 (id + name)
    official = s5_client.get("/api/admin/studio/levels/rhodes_gauntlet_01/compile").json()["level_json"]
    imp_off = s5_client.post(
        "/api/admin/studio/levels/import/official",
        json={"level_data": official, "id": "alias_off_lv", "save": True},
    )
    assert imp_off.status_code == 200
    assert imp_off.json()["level"]["id"] == "alias_off_lv"

    v2_data = s5_client.get("/api/admin/studio/levels/rhodes_gauntlet_01/export/arksim-v2").json()
    imp_v2 = s5_client.post(
        "/api/admin/studio/levels/import/arksim-v2",
        json={"data": v2_data, "id": "alias_v2_lv", "name": "Alias V2 Name", "save": False},
    )
    assert imp_v2.status_code == 200
    assert imp_v2.json()["level"]["id"] == "alias_v2_lv"
    assert imp_v2.json()["level"]["name"] == "Alias V2 Name"

    # battle_reports rejects reserved report_id "index" (case-insensitive)
    with pytest.raises(ValueError):
        br_mod.get_battle_report("index")
    with pytest.raises(ValueError):
        br_mod.delete_battle_report("INDEX")
    assert s5_client.get("/api/admin/reports/index").status_code == 400
    assert s5_client.delete("/api/admin/reports/INDEX").status_code == 400

    # desc alias accepted on level save without breaking description
    custom_lv = s5_client.get("/api/admin/studio/levels/rhodes_gauntlet_01").json()["level"]
    custom_lv["id"] = "desc_alias_lv"
    custom_lv["builtin"] = False
    custom_lv["description"] = ""
    custom_lv["desc"] = "via desc alias"
    lv_saved = s5_client.post("/api/admin/studio/levels", json=custom_lv)
    assert lv_saved.status_code == 200
    assert lv_saved.json()["level"]["description"] == "via desc alias"
