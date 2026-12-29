"""Unit and API tests for Multi-Save Profile Slots and Visual Custom Illustration Workshop."""

from __future__ import annotations

import asyncio
import base64
import json
from pathlib import Path
import shutil
import struct
import time
from uuid import uuid4
import zlib

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from openbachelors.admin import save_importer as si_mod
from openbachelors.admin import slots_and_illusts as sai_mod
from openbachelors.admin.trainer_state import trainer_state_store
from openbachelors.admin.workshop_router import router as workshop_router
from openbachelors.const.filepath import MULTI_USER_SAV_DIRPATH
from openbachelors.util.player_data import PlayerData, player_data_template


def _make_png_bytes(width: int = 32, height: int = 16) -> bytes:
    """Build a minimal valid RGBA PNG byte string using pure stdlib."""

    def _chunk(tag: bytes, payload: bytes) -> bytes:
        crc = zlib.crc32(tag + payload) & 0xFFFFFFFF
        return struct.pack(">I", len(payload)) + tag + payload + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    raw_scanlines = b"".join(b"\x00" + (b"\x10\x20\x30\xff" * width) for _ in range(height))
    idat = zlib.compress(raw_scanlines)
    return b"\x89PNG\r\n\x1a\n" + _chunk(b"IHDR", ihdr) + _chunk(b"IDAT", idat) + _chunk(b"IEND", b"")


@pytest.fixture()
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    pid = f"pytest_ws_{int(time.time())}_{uuid4().hex[:6]}"
    slots_root = tmp_path / "profile_slots"
    illusts_dir = tmp_path / "custom_illusts"
    illusts_dir.mkdir(parents=True, exist_ok=True)
    backups_root = tmp_path / "import_backups"
    trainer_file = tmp_path / "trainer_state.json"

    # Seed protected placeholder PNG in temp illusts dir (never touches real assets/)
    (illusts_dir / "_placeholder.png").write_bytes(_make_png_bytes(8, 8))

    monkeypatch.setattr(sai_mod, "PROFILE_SLOTS_ROOT", slots_root)
    monkeypatch.setattr(sai_mod, "CUSTOM_ILLUSTS_DIR", illusts_dir)
    monkeypatch.setattr(si_mod, "IMPORT_BACKUPS_ROOT", backups_root)

    orig_trainer_path = trainer_state_store._path
    trainer_state_store.set_path(trainer_file)

    app = FastAPI()
    app.include_router(workshop_router)
    client = TestClient(app)

    try:
        yield client, pid, slots_root, illusts_dir, backups_root
    finally:
        trainer_state_store.set_path(orig_trainer_path)
        sav_dir = Path(MULTI_USER_SAV_DIRPATH) / pid
        if sav_dir.exists():
            shutil.rmtree(sav_dir, ignore_errors=True)


# ---------------------------------------------------------------------------
# Multi-Save Profile Slots
# ---------------------------------------------------------------------------


def test_slots_lifecycle_presets_activate_backup_and_delete(isolated_env):
    client, pid, _slots_root, _illusts_dir, backups_root = isolated_env
    full_box_count = len(player_data_template["troop"]["chars"])
    assert full_box_count > 100

    # Initially empty
    r0 = client.get(f"/api/admin/slots?player_id={pid}")
    assert r0.status_code == 200
    assert r0.json() == {"ok": True, "player_id": pid, "slots": []}

    # Snapshot current player save (modify nickname so we can verify rollback backup later)
    async def _seed_player():
        pd = await PlayerData.create(player_id=pid)
        pd["status"]["nickName"] = "SnapshotDoc"
        await pd.save()

    asyncio.run(_seed_player())

    r_snap = client.post(
        "/api/admin/slots",
        json={"player_id": pid, "name": "初始快照", "note": "backup before preset"},
    )
    assert r_snap.status_code == 200, r_snap.text
    snap_slot = r_snap.json()["slot"]
    assert snap_slot["kind"] == "snapshot"
    assert snap_slot["name"] == "初始快照"
    assert snap_slot["note"] == "backup before preset"
    assert snap_slot["char_count"] == full_box_count

    # Create preset_starter_rlv2
    r_starter = client.post(
        "/api/admin/slots/preset",
        json={"player_id": pid, "preset": "starter_rlv2"},
    )
    assert r_starter.status_code == 200, r_starter.text
    starter_slot = r_starter.json()["slot"]
    assert starter_slot["kind"] == "preset_starter_rlv2"
    assert starter_slot["char_count"] == len(sai_mod.STARTER_RLV2_CHAR_IDS)

    # Create preset_all_max
    r_all_max = client.post(
        "/api/admin/slots/preset",
        json={"player_id": pid, "preset": "all_max", "name": "爽玩满练"},
    )
    assert r_all_max.status_code == 200, r_all_max.text
    all_max_slot = r_all_max.json()["slot"]
    assert all_max_slot["kind"] == "preset_all_max"
    assert all_max_slot["name"] == "爽玩满练"
    assert all_max_slot["char_count"] == full_box_count

    # Listing returns newest first
    r_list = client.get(f"/api/admin/slots?player_id={pid}")
    assert r_list.status_code == 200
    listed_ids = [s["slot_id"] for s in r_list.json()["slots"]]
    assert listed_ids == [
        all_max_slot["slot_id"],
        starter_slot["slot_id"],
        snap_slot["slot_id"],
    ]

    # Activate starter_rlv2 with auto-backup -> box shrinks to starter roster at E1 Lv1
    r_act1 = client.post(
        f"/api/admin/slots/{starter_slot['slot_id']}/activate",
        json={"player_id": pid, "create_backup": True},
    )
    assert r_act1.status_code == 200, r_act1.text
    act1 = r_act1.json()
    assert act1["ok"] is True
    assert act1["activated_slot_id"] == starter_slot["slot_id"]
    assert act1["backup_id"]
    assert (si_mod._backup_dir(pid) / f"{act1['backup_id']}.json").is_file()

    # Check raw delta.json preserves deleted keys and loaded PlayerData reflects shrunk box
    delta_path = Path(MULTI_USER_SAV_DIRPATH) / pid / "delta.json"
    raw_delta = json.loads(delta_path.read_text(encoding="utf-8"))
    assert len(raw_delta["deleted"]["troop"]["chars"]) == full_box_count - len(
        sai_mod.STARTER_RLV2_CHAR_IDS
    )

    async def _inspect_player():
        pd = await PlayerData.create(player_id=pid)
        chars = pd["troop"]["chars"].copy()
        amiya = chars.get("2")
        return len(chars), pd["status"]["nickName"], amiya

    cnt_starter, _nick, amiya = asyncio.run(_inspect_player())
    assert cnt_starter == len(sai_mod.STARTER_RLV2_CHAR_IDS)
    assert amiya is not None
    assert amiya["evolvePhase"] == 1
    assert amiya["level"] == 1
    assert "tmpl" in amiya

    # Activate all_max -> restores full max roster cleanly
    r_act2 = client.post(
        f"/api/admin/slots/{all_max_slot['slot_id']}/activate?player_id={pid}",
        json={"create_backup": True},
    )
    assert r_act2.status_code == 200, r_act2.text
    assert r_act2.json()["backup_id"]

    cnt_max, _nick2, amiya_max = asyncio.run(_inspect_player())
    assert cnt_max == full_box_count
    assert amiya_max["evolvePhase"] == 2

    # Ensure extra.json always contains required handle_message keys
    extra_path = Path(MULTI_USER_SAV_DIRPATH) / pid / "extra.json"
    extra_obj = json.loads(extra_path.read_text(encoding="utf-8"))
    assert "received_message_lst" in extra_obj
    assert "received_mail_lst" in extra_obj
    assert "removed_mail_lst" in extra_obj

    # Verify rollback backup captured SnapshotDoc in pending_delta
    bak_data = json.loads(
        (si_mod._backup_dir(pid) / f"{act1['backup_id']}.json").read_text(encoding="utf-8")
    )
    assert bak_data["pending_delta"]["modified"]["status"]["nickName"] == "SnapshotDoc"

    # Delete slot & 404 on second delete
    r_del = client.delete(f"/api/admin/slots/{snap_slot['slot_id']}?player_id={pid}")
    assert r_del.status_code == 200
    assert r_del.json() == {"ok": True, "deleted": snap_slot["slot_id"]}

    r_del_missing = client.delete(
        f"/api/admin/slots/{snap_slot['slot_id']}?player_id={pid}"
    )
    assert r_del_missing.status_code == 404


def test_slots_path_traversal_and_invalid_preset(isolated_env):
    client, pid, _slots_root, _illusts_dir, _backups_root = isolated_env

    bad_preset = client.post(
        "/api/admin/slots/preset",
        json={"player_id": pid, "preset": "nonexistent"},
    )
    assert bad_preset.status_code == 400

    empty_name = client.post(
        "/api/admin/slots",
        json={"player_id": pid, "name": "   "},
    )
    assert empty_name.status_code == 400

    for bad_id in ("..evil", "bad..id", "bad$slot"):
        assert (
            client.post(f"/api/admin/slots/{bad_id}/activate?player_id={pid}").status_code
            == 400
        )
        assert (
            client.delete(f"/api/admin/slots/{bad_id}?player_id={pid}").status_code == 400
        )

    # Direct helper check for slash/backslash traversal
    for bad_id in ("../escape", "sub/slot", "..\\escape", "..", "."):
        with pytest.raises(ValueError):
            sai_mod.delete_profile_slot(pid, bad_id)


# ---------------------------------------------------------------------------
# Visual Custom Illustration Workshop
# ---------------------------------------------------------------------------


def test_illusts_workshop_full_flow(isolated_env):
    client, _pid, _slots_root, illusts_dir, _backups_root = isolated_env

    # 1. Initial state
    r_state = client.get("/api/admin/illusts/state")
    assert r_state.status_code == 200, r_state.text
    st = r_state.json()
    assert st["ok"] is True
    assert st["dir"] == str(illusts_dir)
    assert any(
        f["filename"] == "_placeholder.png" and f["protected"] is True
        for f in st["files"]
    )
    target_ids = {t["target_id"] for t in st["suggested_targets"]}
    assert "illust_char_618_acrbot_2" in target_ids
    assert "illust_char_618_acrbot_1" in target_ids

    # 2. Upload valid PNG (with data:image/png;base64, prefix)
    png_bytes = _make_png_bytes(width=128, height=64)
    data_url = "data:image/png;base64," + base64.b64encode(png_bytes).decode("ascii")
    r_up = client.post(
        "/api/admin/illusts/upload",
        json={"filename": "my_acrbot.png", "data_base64": data_url},
    )
    assert r_up.status_code == 200, r_up.text
    up_file = r_up.json()["file"]
    assert up_file["filename"] == "my_acrbot.png"
    assert up_file["width"] == 128
    assert up_file["height"] == 64
    assert up_file["size_bytes"] == len(png_bytes)
    assert up_file["url"] == "/api/admin/illusts/file/my_acrbot.png"

    # 3. Serve uploaded PNG as image/png
    r_get = client.get("/api/admin/illusts/file/my_acrbot.png")
    assert r_get.status_code == 200
    assert r_get.headers["content-type"] == "image/png"
    assert r_get.content == png_bytes

    # 4. Bind override + queue reload_illusts command
    r_cfg = client.post(
        "/api/admin/illusts/config",
        json={
            "missing_use_placeholder_png": True,
            "set_override": {
                "target_id": "illust_char_618_acrbot_2",
                "filename": "my_acrbot.png",
            },
            "trigger_reload": True,
        },
    )
    assert r_cfg.status_code == 200, r_cfg.text
    cfg_resp = r_cfg.json()
    assert cfg_resp["reload_queued"] is True
    assert cfg_resp["config"]["missing_use_placeholder_png"] is True
    assert cfg_resp["config"]["overrides"]["illust_char_618_acrbot_2"] == "my_acrbot.png"

    trainer_cmds = trainer_state_store.get_state()["pending_commands"]
    assert any(c.get("command") == "reload_illusts" for c in trainer_cmds)

    # 5. Protect _placeholder.png from deletion
    r_del_ph = client.delete("/api/admin/illusts/file/_placeholder.png")
    assert r_del_ph.status_code == 400
    assert (illusts_dir / "_placeholder.png").is_file()

    # 6. Delete uploaded PNG -> removes override referencing it
    r_del = client.delete("/api/admin/illusts/file/my_acrbot.png?trigger_reload=true")
    assert r_del.status_code == 200
    assert r_del.json() == {"ok": True, "deleted": "my_acrbot.png"}
    assert not (illusts_dir / "my_acrbot.png").exists()

    cfg_after = json.loads((illusts_dir / "illust_fallback.json").read_text(encoding="utf-8"))
    assert "illust_char_618_acrbot_2" not in cfg_after["overrides"]

    # Deleting again returns 404
    assert client.delete("/api/admin/illusts/file/my_acrbot.png").status_code == 404


def test_illusts_rejects_non_png_oversize_and_traversal(isolated_env, monkeypatch: pytest.MonkeyPatch):
    client, _pid, _slots_root, illusts_dir, _backups_root = isolated_env

    # Non-PNG payload
    bad_b64 = base64.b64encode(b"not a real png file at all!").decode("ascii")
    assert (
        client.post(
            "/api/admin/illusts/upload",
            json={"filename": "fake.png", "data_base64": bad_b64},
        ).status_code
        == 400
    )

    # Bad IHDR tag
    bad_ihdr = b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"XXXX" + struct.pack(">II", 10, 10)
    assert (
        client.post(
            "/api/admin/illusts/upload",
            json={"filename": "bad_ihdr.png", "data_base64": base64.b64encode(bad_ihdr).decode()},
        ).status_code
        == 400
    )

    # Dimension out of range (> 8192)
    bad_dim = b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + struct.pack(">II", 9000, 10)
    assert (
        client.post(
            "/api/admin/illusts/upload",
            json={"filename": "huge.png", "data_base64": base64.b64encode(bad_dim).decode()},
        ).status_code
        == 400
    )

    # Invalid extension and path traversal filenames
    valid_b64 = base64.b64encode(_make_png_bytes(4, 4)).decode("ascii")
    for bad_name in (
        "../evil.png",
        "..\\evil.png",
        "sub/evil.png",
        "notpng.jpg",
        "a..b.png",
        "bad name.png",
        "UPPER.PNG",
    ):
        assert (
            client.post(
                "/api/admin/illusts/upload",
                json={"filename": bad_name, "data_base64": valid_b64},
            ).status_code
            == 400
        ), f"Should reject upload filename: {bad_name}"
        with pytest.raises(ValueError):
            sai_mod.resolve_illust_file_path(bad_name)
        with pytest.raises(ValueError):
            sai_mod.delete_illust_file(bad_name)

    # Reject oversize PNG
    monkeypatch.setattr(sai_mod, "MAX_ILLUST_BYTES", 32)
    assert (
        client.post(
            "/api/admin/illusts/upload",
            json={"filename": "too_big.png", "data_base64": valid_b64},
        ).status_code
        == 400
    )

    # Ensure nothing stray was created
    assert sorted(p.name for p in illusts_dir.iterdir()) == ["_placeholder.png"]
