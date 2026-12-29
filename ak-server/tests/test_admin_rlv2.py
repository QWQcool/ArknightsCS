"""Comprehensive tests for port-isolated Admin API, Web GM, Roguelike Builder & SL, and Trainer State."""

from __future__ import annotations

import asyncio
from pathlib import Path
import re
import shutil
import time
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest

from openbachelors.admin import snapshots as snap_mod
from openbachelors.admin.trainer_state import DEFAULT_TRAINER_STATE, trainer_state_store
from openbachelors.admin_app import WEB_GM_DIR, app as admin_app
from openbachelors.app import app as game_app
from openbachelors.const.filepath import CONFIG_JSON, MULTI_USER_SAV_DIRPATH, VERSION_JSON
from openbachelors.util.const_json_loader import const_json_loader
from openbachelors.util.player_data import PlayerData


@pytest.fixture()
def test_player_id():
    pid = f"pytest_gm_{int(time.time())}_{uuid4().hex[:6]}"
    yield pid
    # Clean up test player save & snapshot dirs
    sav_dir = Path(MULTI_USER_SAV_DIRPATH) / pid
    if sav_dir.exists():
        shutil.rmtree(sav_dir, ignore_errors=True)
    snap_dir = snap_mod._player_snap_dir(pid)
    if snap_dir.exists():
        shutil.rmtree(snap_dir, ignore_errors=True)


@pytest.fixture()
def isolated_trainer_state(tmp_path):
    orig_path = trainer_state_store._path
    tmp_file = tmp_path / "trainer_state.json"
    trainer_state_store.set_path(tmp_file)
    try:
        yield tmp_file
    finally:
        trainer_state_store.set_path(orig_path)


@pytest.fixture()
def restore_config_files():
    cfg_path = Path(CONFIG_JSON)
    ver_path = Path(VERSION_JSON)
    orig_cfg = cfg_path.read_text(encoding="utf-8")
    orig_ver = ver_path.read_text(encoding="utf-8")
    try:
        yield
    finally:
        cfg_path.write_text(orig_cfg, encoding="utf-8")
        ver_path.write_text(orig_ver, encoding="utf-8")
        const_json_loader[CONFIG_JSON].load_json_obj()
        const_json_loader[VERSION_JSON].load_json_obj()


def _create_rlv2_run(game_client: TestClient, player_id: str, theme: str = "rogue_5") -> None:
    headers = {"secret": player_id}
    r1 = game_client.post(
        "/rlv2/createGame",
        json={"theme": theme, "mode": "NORMAL", "modeGrade": 0},
        headers=headers,
    )
    assert r1.status_code == 200, r1.text

    r2 = game_client.post(
        "/rlv2/chooseInitialRelic",
        json={"select": "0"},
        headers=headers,
    )
    assert r2.status_code == 200, r2.text

    r3 = game_client.post(
        "/rlv2/chooseInitialRecruitSet",
        json={"select": "recruit_group_1"},
        headers=headers,
    )
    assert r3.status_code == 200, r3.text

    r4 = game_client.post("/rlv2/finishEvent", json={}, headers=headers)
    assert r4.status_code == 200, r4.text


# ---------------------------------------------------------------------------
# 1. Port Isolation & Web GM Static Serving
# ---------------------------------------------------------------------------


def test_port_isolation_and_status():
    with TestClient(game_app) as gclient, TestClient(admin_app) as aclient:
        # Game app (:8443) MUST NOT mount /api/admin/*
        for path in ("/api/admin/status", "/api/admin/trainer/state", "/api/admin/rlv2/state"):
            resp = gclient.get(path)
            assert resp.status_code == 404, f"Game app leaked admin route {path}"

        # Admin app (:8444) serves /api/admin/status
        resp = aclient.get("/api/admin/status")
        assert resp.status_code == 200
        body = resp.json()
        assert body["ok"] is True
        assert body["game_port"] == 8443
        assert body["admin_port"] == 8444
        assert isinstance(body["players"], list)
        assert isinstance(body["default_player"], str)
        assert "config" in body
        for cfg_key in (
            "faketime",
            "include_special_ops_in_box",
            "auto_sl",
            "crisis_v2_season",
            "tower_season",
        ):
            assert cfg_key in body["config"]
        assert isinstance(body["trainer_enabled_count"], int)


def test_web_gm_static_assets_and_offline_guarantee():
    with TestClient(admin_app) as aclient:
        r_idx = aclient.get("/")
        r_css = aclient.get("/style.css")
        r_js = aclient.get("/app.js")
        r_a_css = aclient.get("/assets/style.css")
        r_a_js = aclient.get("/assets/app.js")

        assert r_idx.status_code == 200
        assert r_css.status_code == 200
        assert r_js.status_code == 200
        assert "javascript" in r_js.headers.get("content-type", "").lower()
        assert r_a_css.status_code == 200
        assert r_a_js.status_code == 200

        js_dir = WEB_GM_DIR / "js"
        if js_dir.is_dir():
            js_files = sorted(js_dir.glob("*.js"))
            assert js_files, "Expected non-empty web-gm/js/*.js after module split"
            for js_path in js_files:
                r_mod = aclient.get(f"/js/{js_path.name}")
                assert r_mod.status_code == 200, f"GET /js/{js_path.name} failed"
                assert "javascript" in r_mod.headers.get("content-type", "").lower(), (
                    f"Unexpected MIME for /js/{js_path.name}: {r_mod.headers.get('content-type')}"
                )
        assert aclient.get("/js/not_a_js_file.txt").status_code in (400, 404)

        # Ensure 100% offline: zero external http(s) CDN links or xmlns refs in Web GM files.
        # In js/vendor.js ONLY, permit React 19 DOM's own inert W3C namespace URIs, SVG xlink
        # attribute mapping, and non-fetching react.dev error doc prefix.
        vendor_allowed_re = re.compile(
            r"http://www\.w3\.org/(?:1999/xhtml|2000/svg|1998/Math/MathML|1999/xlink|XML/1998/namespace)"
            r"|https://react\.dev/errors/"
            r'|(?:"xmlnsXlink","xmlns:xlink")'
        )
        scan_files = [
            p
            for p in WEB_GM_DIR.rglob("*")
            if p.is_file() and p.suffix.lower() in (".html", ".css", ".js", ".mjs")
        ]
        assert scan_files
        for asset_path in scan_files:
            text = asset_path.read_text(encoding="utf-8")
            rel = asset_path.relative_to(WEB_GM_DIR).as_posix()
            scanned = vendor_allowed_re.sub("", text) if rel == "js/vendor.js" else text
            assert not re.search(r"https?://|xmlns", scanned), (
                f"External URL or xmlns found in {rel}"
            )


# ---------------------------------------------------------------------------
# 2. Global Config GET / POST + Hot Reload
# ---------------------------------------------------------------------------


def test_config_roundtrip(restore_config_files):
    with TestClient(admin_app) as aclient:
        r0 = aclient.get("/api/admin/config")
        assert r0.status_code == 200
        orig = r0.json()["config"]

        r1 = aclient.post(
            "/api/admin/config",
            json={
                "auto_sl": True,
                "include_special_ops_in_box": False,
                "faketime": 1735689600,
                "crisis_v2_season": "crisis_v2_season_5_1",
                "tower_season": "tower_season_1",
            },
        )
        assert r1.status_code == 200
        updated = r1.json()["config"]
        assert updated["auto_sl"] is True
        assert updated["include_special_ops_in_box"] is False
        assert updated["faketime"] == 1735689600
        assert updated["tower_season"] == "tower_season_1"

        # Verify const_json_loader cache was reloaded
        assert const_json_loader[CONFIG_JSON]["auto_sl"] is True
        assert const_json_loader[CONFIG_JSON]["include_special_ops_in_box"] is False
        assert const_json_loader[CONFIG_JSON]["faketime"] == 1735689600
        assert const_json_loader[VERSION_JSON]["tower_season"] == "tower_season_1"
        assert orig is not None


# ---------------------------------------------------------------------------
# 3. Special Ops Catalog (30 isNotObtainable) & Presets Across All 6 Themes
# ---------------------------------------------------------------------------


def test_special_ops_catalog():
    with TestClient(admin_app) as aclient:
        r = aclient.get("/api/admin/special-ops")
        assert r.status_code == 200
        data = r.json()
        assert data["ok"] is True
        assert data["total"] == 30
        groups = data["groups"]
        assert len(groups["elite_6star"]) == 8
        assert len(groups["elite_5star"]) == 6
        assert len(groups["special_npc"]) == 3
        assert len(groups["reserve"]) == 13

        by_id = {x["char_id"]: x for x in data["items"]}
        assert "char_613_acmedc" in by_id  # 6★ Touch
        assert by_id["char_613_acmedc"]["name"] == "Touch"
        assert by_id["char_613_acmedc"]["rarity"] == "TIER_6"
        assert "char_618_acrbot" in by_id  # “暴躁铁皮”
        assert by_id["char_618_acrbot"]["has_missing_e2_art"] is True


def test_presets_resolved_for_all_six_themes():
    expected_preset_ids = {"king_set", "aspd_god", "rich_bank", "stat_god", "summon_god"}
    with TestClient(admin_app) as aclient:
        for theme in ("rogue_1", "rogue_2", "rogue_3", "rogue_4", "rogue_5", "rogue_6"):
            r = aclient.get(f"/api/admin/rlv2/presets?theme={theme}")
            assert r.status_code == 200, f"presets failed for {theme}: {r.text}"
            presets = r.json()["presets"]
            got_ids = {p["id"] for p in presets}
            assert got_ids == expected_preset_ids
            for p in presets:
                assert len(p["relic_ids"]) >= 1, f"{theme}/{p['id']} resolved 0 relics"


# ---------------------------------------------------------------------------
# 4. Full Roguelike Run -> Property -> Relics -> Special Ops -> Tickets -> SL
# ---------------------------------------------------------------------------


def test_full_roguelike_builder_and_sl_snapshot_roundtrip(test_player_id):
    with TestClient(game_app) as gclient, TestClient(admin_app) as aclient:
        # Step 1: Create real rogue_5 run via game server (:8443)
        _create_rlv2_run(gclient, test_player_id, theme="rogue_5")

        # Verify initial active state via Admin API (:8444)
        st0 = aclient.get(f"/api/admin/rlv2/state?player_id={test_player_id}")
        assert st0.status_code == 200
        s0 = st0.json()
        assert s0["active"] is True
        assert s0["theme"] == "rogue_5"

        # Step 2: Property mutation (gold, hope, hp, shield, capacity, grade, copper_refresh)
        r_prop = aclient.post(
            "/api/admin/rlv2/property",
            json={
                "player_id": test_player_id,
                "gold": 777,
                "hope": 42,
                "hp_current": 18,
                "hp_max": 25,
                "shield": 15,
                "capacity": 14,
                "level": 8,
                "exp": 500,
                "mode_grade": 12,
                "copper_refresh": 5,
            },
        )
        assert r_prop.status_code == 200
        sp = r_prop.json()
        assert sp["gold"] == 777
        assert sp["hope"] == 42
        assert sp["hp_current"] == 18
        assert sp["hp_max"] == 25
        assert sp["shield"] == 15
        assert sp["capacity"] == 14
        assert sp["level"] == 8
        assert sp["modeGrade"] == 12
        assert sp["module_summary"]["copper_refresh"] == 5

        # Step 3: Relic catalog search & preset apply + add/layer/remove
        r_cat = aclient.get("/api/admin/rlv2/catalog?theme=rogue_5&q=金酒之杯&kind=relic")
        assert r_cat.status_code == 200
        cat_items = r_cat.json()["items"]
        assert any(it["name"] == "金酒之杯" for it in cat_items)
        chalice_id = next(it["id"] for it in cat_items if it["name"] == "金酒之杯")

        r_pre = aclient.post(
            "/api/admin/rlv2/relics",
            json={"player_id": test_player_id, "action": "apply_preset", "preset_id": "king_set"},
        )
        assert r_pre.status_code == 200
        assert len(r_pre.json()["added"]) >= 4

        r_add = aclient.post(
            "/api/admin/rlv2/relics",
            json={"player_id": test_player_id, "action": "add", "relic_id": chalice_id, "count": 1},
        )
        assert r_add.status_code == 200

        r_layer = aclient.post(
            "/api/admin/rlv2/relics",
            json={"player_id": test_player_id, "action": "set_layer", "relic_id": chalice_id, "layer": 99},
        )
        assert r_layer.status_code == 200
        chalice_entry = next(
            x for x in r_layer.json()["state"]["relics"] if x["id"] == chalice_id
        )
        assert chalice_entry["layer"] == 99

        # Step 4: Inject 6★ Touch (char_613_acmedc) & 暴躁铁皮 (char_618_acrbot) as FREE E2 max
        for cid in ("char_613_acmedc", "char_618_acrbot"):
            r_inj = aclient.post(
                "/api/admin/rlv2/troop",
                json={
                    "player_id": test_player_id,
                    "action": "inject_char",
                    "char_id": cid,
                    "free": True,
                },
            )
            assert r_inj.status_code == 200, r_inj.text
            body = r_inj.json()
            assert body["char_id"] == cid
            assert body["free"] is True

        st_after_inj = aclient.get(f"/api/admin/rlv2/state?player_id={test_player_id}").json()
        chars_by_cid = {c["char_id"]: c for c in st_after_inj["troop_chars"]}
        assert "char_613_acmedc" in chars_by_cid
        assert "char_618_acrbot" in chars_by_cid
        assert chars_by_cid["char_613_acmedc"]["type"] == "FREE"
        assert chars_by_cid["char_613_acmedc"]["evolve"] == 2
        assert chars_by_cid["char_613_acmedc"]["level"] == 90
        assert chars_by_cid["char_618_acrbot"]["type"] == "FREE"
        assert chars_by_cid["char_618_acrbot"]["evolve"] == 2

        # Also verify max_all and set_buff
        touch_inst = chars_by_cid["char_613_acmedc"]["inst_id"]
        r_max = aclient.post(
            "/api/admin/rlv2/troop",
            json={"player_id": test_player_id, "action": "max_all"},
        )
        assert r_max.status_code == 200
        r_buff = aclient.post(
            "/api/admin/rlv2/troop",
            json={
                "player_id": test_player_id,
                "action": "set_buff",
                "inst_id": touch_inst,
                "buffs": [{"key": "char_attribute_mul", "blackboard": [{"key": "atk", "value": 1.0}]}],
            },
        )
        assert r_buff.status_code == 200

        # Step 5: Grant recruit ticket
        r_tkt = aclient.post(
            "/api/admin/rlv2/tickets",
            json={
                "player_id": test_player_id,
                "action": "grant",
                "profession": "SNIPER",
                "sp": True,
                "free": True,
                "count": 1,
                "push_pending": True,
            },
        )
        assert r_tkt.status_code == 200
        assert len(r_tkt.json()["granted_ticket_ids"]) == 1
        assert "RECRUIT" in r_tkt.json()["state"]["pending_types"]

        # Capture exact pre-snapshot state
        pre_snap_state = aclient.get(f"/api/admin/rlv2/state?player_id={test_player_id}").json()
        expected_relic_ids = sorted(x["id"] for x in pre_snap_state["relics"])

        # Step 6: Save SL snapshot
        r_snap = aclient.post(
            "/api/admin/rlv2/snapshots",
            json={"player_id": test_player_id, "name": "Boss 前保险存档"},
        )
        assert r_snap.status_code == 200
        snap = r_snap.json()["snapshot"]
        snap_id = snap["id"]
        assert snap["gold"] == 777
        assert snap["relic_count"] == len(expected_relic_ids)

        # List snapshots
        r_list = aclient.get(f"/api/admin/rlv2/snapshots?player_id={test_player_id}")
        assert r_list.status_code == 200
        assert any(s["id"] == snap_id for s in r_list.json()["snapshots"])

        # Step 7: Mutate gold to 0 AND add an extra relic, then flush via game server call
        r_zero = aclient.post(
            "/api/admin/rlv2/property",
            json={"player_id": test_player_id, "gold": 0},
        )
        assert r_zero.status_code == 200
        assert r_zero.json()["gold"] == 0

        r_extra = aclient.post(
            "/api/admin/rlv2/relics",
            json={"player_id": test_player_id, "action": "add", "relic_id": "rogue_5_relic_legacy_12"},
        )
        assert r_extra.status_code == 200
        assert len(r_extra.json()["state"]["relics"]) == len(expected_relic_ids) + 1

        # Trigger game server delta flush to test delta->restore->delta correctness
        r_sync = gclient.post("/account/syncStatus", json={}, headers={"secret": test_player_id})
        assert r_sync.status_code == 200

        # Step 8: Restore SL snapshot
        r_res = aclient.post(
            f"/api/admin/rlv2/snapshots/{snap_id}/restore",
            json={"player_id": test_player_id},
        )
        assert r_res.status_code == 200
        restored_state = r_res.json()["state"]
        assert restored_state["gold"] == 777
        assert sorted(x["id"] for x in restored_state["relics"]) == expected_relic_ids

        # Flush again via game server and re-read from Admin API to confirm zero ghost keys!
        r_sync2 = gclient.post("/account/syncStatus", json={}, headers={"secret": test_player_id})
        assert r_sync2.status_code == 200
        final_state = aclient.get(f"/api/admin/rlv2/state?player_id={test_player_id}").json()
        assert final_state["gold"] == 777
        assert sorted(x["id"] for x in final_state["relics"]) == expected_relic_ids

        # Step 9: Delete snapshot
        r_del = aclient.delete(
            f"/api/admin/rlv2/snapshots/{snap_id}?player_id={test_player_id}"
        )
        assert r_del.status_code == 200
        assert r_del.json()["deleted"] == snap_id


def test_auto_snapshot_rolling_limit_15(test_player_id):
    with TestClient(game_app) as gclient:
        _create_rlv2_run(gclient, test_player_id, theme="rogue_5")

    async def _run():
        pd = await PlayerData.create(player_id=test_player_id)
        # Save 1 manual snapshot + 18 auto snapshots
        snap_mod.save_snapshot(test_player_id, pd, name="Manual Keep", auto=False)
        for i in range(18):
            snap_mod.maybe_auto_snapshot(pd, f"step_{i}")

    asyncio.run(_run())
    snaps = snap_mod.list_snapshots(test_player_id)
    manual = [s for s in snaps if not s["auto"]]
    auto = [s for s in snaps if s["auto"]]
    assert len(manual) == 1
    assert len(auto) == 15


# ---------------------------------------------------------------------------
# 5. Player Global GM (Box Chars Edit + Export / Import)
# ---------------------------------------------------------------------------


def test_player_box_edit_and_export_import(test_player_id):
    with TestClient(admin_app) as aclient:
        r_chars = aclient.get(f"/api/admin/player/chars?player_id={test_player_id}&q=char_002_amiya")
        assert r_chars.status_code == 200
        assert any(c["char_id"] == "char_002_amiya" for c in r_chars.json()["chars"])

        r_edit = aclient.post(
            "/api/admin/player/char",
            json={
                "player_id": test_player_id,
                "char_id": "char_002_amiya",
                "evolvePhase": 2,
                "level": 55,
                "potentialRank": 3,
                "specializeLevel": 2,
            },
        )
        assert r_edit.status_code == 200
        assert r_edit.json()["char"]["level"] == 55

        r_exp = aclient.get(f"/api/admin/player/export?player_id={test_player_id}")
        assert r_exp.status_code == 200
        exported = r_exp.json()
        assert exported["format"] == "openbachelors_player_export_v1"

        # Change Amiya to level 10, then re-import exported save -> should return to level 55
        aclient.post(
            "/api/admin/player/char",
            json={"player_id": test_player_id, "char_id": "char_002_amiya", "level": 10},
        )
        r_imp = aclient.post(
            "/api/admin/player/import",
            json={"player_id": test_player_id, "data": exported},
        )
        assert r_imp.status_code == 200

        r_check = aclient.get(f"/api/admin/player/chars?player_id={test_player_id}&q=char_002_amiya")
        amiya = next(c for c in r_check.json()["chars"] if c["char_id"] == "char_002_amiya")
        assert amiya["level"] == 55


# ---------------------------------------------------------------------------
# 6. Shared Battle Trainer State GET / POST / ACK Round-trip
# ---------------------------------------------------------------------------


def test_trainer_state_roundtrip_and_ack(isolated_trainer_state):
    with TestClient(admin_app) as aclient:
        r0 = aclient.get("/api/admin/trainer/state")
        assert r0.status_code == 200
        s0 = r0.json()
        for key in DEFAULT_TRAINER_STATE:
            assert key in s0
        assert s0["revision"] == 1
        assert s0["god_mode"] is False
        assert s0["pause_deploy"] is True
        assert s0["vision"] is True
        assert s0["pending_commands"] == []

        # Partial update + one-shot command
        r1 = aclient.post(
            "/api/admin/trainer/state",
            json={
                "god_mode": True,
                "zero_cost": True,
                "damage_mult": 10.5,
                "speed_mult": 4.0,
                "command": "kill_all_enemies",
            },
        )
        assert r1.status_code == 200
        s1 = r1.json()
        assert s1["revision"] == 2
        assert s1["god_mode"] is True
        assert s1["zero_cost"] is True
        assert s1["damage_mult"] == 10.5
        assert s1["speed_mult"] == 4.0
        assert len(s1["pending_commands"]) == 1
        cmd_id_1 = s1["pending_commands"][0]["id"]
        assert s1["pending_commands"][0]["command"] == "kill_all_enemies"

        # Status reflects enabled count (god_mode + zero_cost + damage_mult + speed_mult = 4)
        st = aclient.get("/api/admin/status").json()
        assert st["trainer_enabled_count"] == 4

        # Enqueue second command
        r2 = aclient.post("/api/admin/trainer/state", json={"command": "reload_illusts"})
        assert r2.status_code == 200
        assert len(r2.json()["pending_commands"]) == 2
        cmd_id_2 = r2.json()["pending_commands"][1]["id"]

        # Verify persisted on disk
        assert isolated_trainer_state.is_file()

        # ACK first command
        r_ack = aclient.post("/api/admin/trainer/ack", json={"command_ids": [cmd_id_1]})
        assert r_ack.status_code == 200
        ack_body = r_ack.json()
        assert ack_body["ok"] is True
        assert ack_body["acked"] == 1
        assert ack_body["remaining"] == 1
        assert ack_body["state"]["pending_commands"][0]["id"] == cmd_id_2

        # ACK second command
        r_ack2 = aclient.post("/api/admin/trainer/ack", json={"command_ids": [cmd_id_2]})
        assert r_ack2.status_code == 200
        assert r_ack2.json()["remaining"] == 0


# ---------------------------------------------------------------------------
# 7. Additional Edge Cases: Relic/Char Removal, Theme Modules, CORS, Default Player
# ---------------------------------------------------------------------------


def test_relic_and_char_removal_and_theme_modules(test_player_id):
    with TestClient(game_app) as gclient, TestClient(admin_app) as aclient:
        # Test rogue_6 action_point + relic remove + char remove
        _create_rlv2_run(gclient, test_player_id, theme="rogue_6")

        r_mod = aclient.post(
            "/api/admin/rlv2/property",
            json={
                "player_id": test_player_id,
                "dice": 12,
                "anti_interference": 9,
                "chaos": 0,
                "fragment_count": 6,
                "inspiration": 4,
                "action_point": 25,
            },
        )
        assert r_mod.status_code == 200
        ms = r_mod.json()["module_summary"]
        assert ms["dice"] == 12
        assert ms["anti_interference"] == 9
        assert ms["chaos"] == 0
        assert ms["fragment_count"] == 6
        assert ms["inspiration"] == 4
        assert ms["action_point"] == 25

        # Add & remove a relic, flush via game server, confirm permanently removed
        aclient.post(
            "/api/admin/rlv2/relics",
            json={"player_id": test_player_id, "action": "add", "relic_id": "rogue_6_relic_legacy_60"},
        )
        gclient.post("/account/syncStatus", json={}, headers={"secret": test_player_id})
        r_rem = aclient.post(
            "/api/admin/rlv2/relics",
            json={"player_id": test_player_id, "action": "remove", "relic_id": "rogue_6_relic_legacy_60"},
        )
        assert r_rem.status_code == 200
        assert not any(x["id"] == "rogue_6_relic_legacy_60" for x in r_rem.json()["state"]["relics"])
        gclient.post("/account/syncStatus", json={}, headers={"secret": test_player_id})
        st_after = aclient.get(f"/api/admin/rlv2/state?player_id={test_player_id}").json()
        assert not any(x["id"] == "rogue_6_relic_legacy_60" for x in st_after["relics"])

        # Inject & remove char
        inj = aclient.post(
            "/api/admin/rlv2/troop",
            json={"player_id": test_player_id, "action": "inject_char", "char_id": "char_613_acmedc"},
        ).json()
        rem_c = aclient.post(
            "/api/admin/rlv2/troop",
            json={"player_id": test_player_id, "action": "remove_char", "inst_id": inj["inst_id"]},
        )
        assert rem_c.status_code == 200
        assert not any(c["inst_id"] == inj["inst_id"] for c in rem_c.json()["state"]["troop_chars"])

        # free_shop_refresh when not in shop returns clean 400
        r_shop = aclient.post(
            "/api/admin/rlv2/tickets",
            json={"player_id": test_player_id, "action": "free_shop_refresh"},
        )
        assert r_shop.status_code == 400


def test_cors_and_default_player_auto_detection(test_player_id):
    with TestClient(game_app) as gclient, TestClient(admin_app) as aclient:
        # Touch test player so it becomes the most recently modified player in multi_sav/
        _create_rlv2_run(gclient, test_player_id, theme="rogue_5")

        r_cors = aclient.get(
            "/api/admin/status",
            headers={"Origin": "http://localhost:8444"},
        )
        assert r_cors.status_code == 200
        assert r_cors.headers.get("access-control-allow-origin") == "http://localhost:8444"
        assert r_cors.json()["default_player"] == test_player_id

        # Omitting player_id or passing "default" resolves to the most recently modified player
        st_default = aclient.get("/api/admin/rlv2/state?player_id=default").json()
        assert st_default["player_id"] == test_player_id
        assert st_default["active"] is True

