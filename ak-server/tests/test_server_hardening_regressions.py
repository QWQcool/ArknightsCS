"""Regression tests for A+B+C Server & Studio Backend Hardening (S-P1-1..12, P2s)."""

from __future__ import annotations

import asyncio
from copy import deepcopy
import json
import os
from pathlib import Path
import random
import shutil
import subprocess
import sys
import time
from uuid import uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from openbachelors.admin import gameplay_gm as gg_mod
from openbachelors.admin import mod_sandbox as ms_mod
from openbachelors.admin import save_importer as si_mod
from openbachelors.admin import slots_and_illusts as sl_mod
from openbachelors.admin import snapshots as snap_mod
from openbachelors.admin import studio_chars as sc_mod
from openbachelors.admin import studio_levels as slv_mod
from openbachelors.admin import studio_roguelike as sr_mod
from openbachelors.admin.studio_router import router as studio_router
from openbachelors.admin_app import app as admin_app
from openbachelors.app import app as game_app
from openbachelors.bp.bp_rlv2 import (
    build_profession_char_id_lst_dict,
    build_special_rlv2_char_obj,
    get_rlv2_manager,
)
from openbachelors.const.filepath import MULTI_USER_SAV_DIRPATH, SKIN_TABLE
from openbachelors.util import save_lock as lock_mod
from openbachelors.util.const_json_loader import const_json_loader
from openbachelors.util.helper import get_char_num_id, save_delta_json_obj
from openbachelors.util.player_data import DeltaJsonDeleteOp, PlayerData


@pytest.fixture()
def isolated_pid(tmp_path, monkeypatch):
    pid = f"pytest_hard_{int(time.time())}_{uuid4().hex[:6]}"
    monkeypatch.setattr(si_mod, "IMPORT_BACKUPS_ROOT", tmp_path / "import_backups")
    monkeypatch.setattr(sl_mod, "PROFILE_SLOTS_ROOT", tmp_path / "profile_slots")
    monkeypatch.setattr(snap_mod, "SNAPSHOTS_ROOT", tmp_path / "rlv2_snapshots")
    monkeypatch.setattr(lock_mod, "SAVE_LOCK_DIR", tmp_path / "save_locks")
    try:
        yield pid, tmp_path
    finally:
        sav_dir = Path(MULTI_USER_SAV_DIRPATH) / pid
        if sav_dir.exists():
            shutil.rmtree(sav_dir, ignore_errors=True)
        rep_dir = Path(MULTI_USER_SAV_DIRPATH) / "replay" / pid
        if rep_dir.exists():
            shutil.rmtree(rep_dir, ignore_errors=True)


# ---------------------------------------------------------------------------
# S-P1-1: Cross-process per-player save lock & re-entrancy
# ---------------------------------------------------------------------------


def test_cross_process_save_lock_exclusion_reentrancy_and_isolation(tmp_path):
    lock_dir = tmp_path / "locks"
    repo_src = str((Path(__file__).resolve().parents[1] / "src").resolve())
    env = dict(os.environ)
    env["PYTHONPATH"] = repo_src

    # 1. Re-entrant nesting on same task/thread never deadlocks
    async def _check_reentrant_and_distinct():
        async with lock_mod.async_player_save_lock("player_a", lock_dir=lock_dir):
            async with lock_mod.async_player_save_lock("player_a", lock_dir=lock_dir):
                with lock_mod.player_save_lock("player_a", lock_dir=lock_dir):
                    # Distinct player lock acquires concurrently without blocking
                    async with lock_mod.async_player_save_lock(
                        "player_b", timeout=0.5, lock_dir=lock_dir
                    ):
                        pass

    asyncio.run(_check_reentrant_and_distinct())

    # 2. Real sibling process holding lock blocks parent until released
    ready_file = tmp_path / "child_ready.flag"
    release_file = tmp_path / "child_release.flag"
    child_code = (
        "import time\n"
        "from pathlib import Path\n"
        "from openbachelors.util.save_lock import player_save_lock\n"
        f"lock_dir = Path({str(lock_dir)!r})\n"
        f"ready = Path({str(ready_file)!r})\n"
        f"release = Path({str(release_file)!r})\n"
        "with player_save_lock('shared_player', timeout=5.0, lock_dir=lock_dir):\n"
        "    ready.write_text('1', encoding='utf-8')\n"
        "    deadline = time.monotonic() + 10.0\n"
        "    while not release.exists() and time.monotonic() < deadline:\n"
        "        time.sleep(0.02)\n"
    )
    proc = subprocess.Popen(
        [sys.executable, "-c", child_code],
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        t0 = time.monotonic()
        while not ready_file.exists() and time.monotonic() - t0 < 10.0:
            time.sleep(0.02)
        assert ready_file.exists(), "Child process failed to acquire save lock"

        # Trying with short timeout MUST raise TimeoutError while child holds lock
        with pytest.raises(TimeoutError):
            with lock_mod.player_save_lock("shared_player", timeout=0.08, lock_dir=lock_dir):
                pass

        # Different player MUST NOT be blocked by child's lock on 'shared_player'
        with lock_mod.player_save_lock("other_player", timeout=0.5, lock_dir=lock_dir):
            pass

        # Release child and verify async acquire succeeds cleanly
        async def _wait_and_acquire():
            async def _release_soon():
                await asyncio.sleep(0.08)
                release_file.write_text("go", encoding="utf-8")

            releaser = asyncio.create_task(_release_soon())
            async with lock_mod.async_player_save_lock(
                "shared_player", timeout=5.0, lock_dir=lock_dir
            ):
                pass
            await releaser

        asyncio.run(_wait_and_acquire())
    finally:
        release_file.write_text("go", encoding="utf-8")
        proc.wait(timeout=10)
        assert proc.returncode == 0, proc.stderr.read()


def test_game_syncstatus_and_admin_snapshot_restore_serialized_no_lost_update(isolated_pid):
    """S-P1-1: Admin snapshot restore and game /account/syncStatus serialize via per-player save lock."""
    pid, _ = isolated_pid
    with TestClient(game_app) as gclient, TestClient(admin_app) as aclient:
        assert gclient.post(
            "/rlv2/createGame",
            headers={"secret": pid},
            json={"theme": "rogue_5", "mode": "NORMAL", "modeGrade": 0},
        ).status_code == 200

        # Set gold=777, snapshot it, then change gold=11
        assert aclient.post(
            "/api/admin/rlv2/property", json={"player_id": pid, "gold": 777}
        ).status_code == 200
        snap = aclient.post(
            "/api/admin/rlv2/snapshots", json={"player_id": pid, "name": "rich"}
        ).json()["snapshot"]
        assert aclient.post(
            "/api/admin/rlv2/property", json={"player_id": pid, "gold": 11}
        ).status_code == 200

        # Restore snapshot while another async task triggers /account/syncStatus
        import threading

        restore_resp = {}
        sync_resp = {}

        def _do_restore():
            restore_resp["r"] = aclient.post(
                f"/api/admin/rlv2/snapshots/{snap['id']}/restore?player_id={pid}",
                json={"player_id": pid},
            )

        def _do_sync():
            sync_resp["r"] = gclient.post(
                "/account/syncStatus", headers={"secret": pid}, json={}
            )

        t1 = threading.Thread(target=_do_restore)
        t2 = threading.Thread(target=_do_sync)
        t1.start()
        t2.start()
        t1.join(timeout=10)
        t2.join(timeout=10)

        assert restore_resp["r"].status_code == 200
        assert sync_resp["r"].status_code == 200

        # Regardless of which acquired the lock first, gold=777 MUST NOT be lost
        # (syncStatus does not mutate gold; before locking, an interleaved stale load overwrote 777 -> 11)
        state = aclient.get(f"/api/admin/rlv2/state?player_id={pid}").json()
        assert state["gold"] == 777


# ---------------------------------------------------------------------------
# S-P1-2: Atomic writes & corrupt-save backup list/restore recovery
# ---------------------------------------------------------------------------


def test_atomic_save_and_corrupt_save_backup_recovery(isolated_pid):
    pid, _ = isolated_pid

    async def _seed():
        pd = await PlayerData.create(player_id=pid)
        pd["status"]["nickName"] = "BeforeCorruption"
        await pd.save()
        bak = si_mod.create_import_backup(pid, pd, reason="known_good")
        return bak["id"], Path(pd.sav_delta_json.path)

    bak_id, delta_path = asyncio.run(_seed())
    assert delta_path.is_file()

    # Corrupt delta.json with truncated JSON
    delta_path.write_text('{"modified": {"status": ', encoding="utf-8")

    with TestClient(admin_app) as client:
        # Listing backups MUST succeed even while delta.json is corrupt
        r_list = client.get(f"/api/admin/player/import/backups?player_id={pid}")
        assert r_list.status_code == 200, r_list.text
        assert any(b["id"] == bak_id for b in r_list.json()["backups"])

        # Restoring valid backup MUST recover the corrupt on-disk save
        r_restore = client.post(
            f"/api/admin/player/import/backups/{bak_id}/restore?player_id={pid}"
        )
        assert r_restore.status_code == 200, r_restore.text
        assert r_restore.json()["ok"] is True

    # Reloaded PlayerData works and has restored nickname
    async def _verify():
        pd2 = await PlayerData.create(player_id=pid)
        return pd2["status"]["nickName"]

    assert asyncio.run(_verify()) == "BeforeCorruption"


# ---------------------------------------------------------------------------
# S-P1-3: Strict backup & profile slot validation (reject {} / partial payloads)
# ---------------------------------------------------------------------------


def test_reject_empty_or_malformed_backup_and_slot(isolated_pid):
    pid, _ = isolated_pid

    async def _seed():
        pd = await PlayerData.create(player_id=pid)
        pd["status"]["nickName"] = "SafeDoctor"
        await pd.save()

    asyncio.run(_seed())

    # Write empty {} backup and non-dict delta backup
    bdir = si_mod._backup_dir(pid)
    bdir.mkdir(parents=True, exist_ok=True)
    (bdir / "bak_empty.json").write_text("{}", encoding="utf-8")
    (bdir / "bak_bad_delta.json").write_text(
        json.dumps({"format": "openbachelors_player_export_v1", "delta": {"modified": []}}),
        encoding="utf-8",
    )
    (bdir / "bak_bad_pending.json").write_text(
        json.dumps(
            {
                "format": "openbachelors_player_export_v1",
                "delta": {"modified": {}, "deleted": {}},
                "pending_delta": {"modified": "bad", "deleted": {}},
            }
        ),
        encoding="utf-8",
    )

    # Write empty {} slot and malformed slot
    sdir = sl_mod._player_slots_dir(pid)
    sdir.mkdir(parents=True, exist_ok=True)
    (sdir / "slot_empty.json").write_text("{}", encoding="utf-8")
    (sdir / "slot_bad_pending.json").write_text(
        json.dumps(
            {
                "slot_id": "slot_bad_pending",
                "delta": {"modified": {}, "deleted": {}},
                "pending_delta": {},
            }
        ),
        encoding="utf-8",
    )

    with TestClient(admin_app) as client:
        for bad_bak in ("bak_empty", "bak_bad_delta", "bak_bad_pending"):
            r = client.post(
                f"/api/admin/player/import/backups/{bad_bak}/restore?player_id={pid}"
            )
            assert r.status_code == 400, f"{bad_bak} should be rejected, got {r.status_code}"

        for bad_slot in ("slot_empty", "slot_bad_pending"):
            r = client.post(
                f"/api/admin/slots/{bad_slot}/activate?player_id={pid}",
                json={"player_id": pid, "create_backup": False},
            )
            assert r.status_code == 400, f"{bad_slot} should be rejected, got {r.status_code}"

    # Verify save was NOT wiped
    async def _check():
        pd = await PlayerData.create(player_id=pid)
        return pd["status"]["nickName"]

    assert asyncio.run(_check()) == "SafeDoctor"


# ---------------------------------------------------------------------------
# S-P1-4 & S-P2-1: OverlayJson delete-then-recreate & modified scalar read parity
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("use_delete_op", [False, True])
def test_overlay_json_delete_then_recreate_never_resurrects_stale_subkeys(
    isolated_pid, use_delete_op
):
    pid, _ = isolated_pid

    async def _run():
        # Step 1: persist map with zones 1000 and 1008
        pd1 = await PlayerData.create(player_id=pid)
        pd1["rlv2"]["current"]["map"] = {
            "zones": {
                "1000": {"id": "zone_1", "index": 1000, "nodes": {"0": {"type": 1}}},
                "1008": {"id": "zone_8", "index": 1008, "nodes": {"0": {"type": 4}}},
            }
        }
        pd1.build_delta_response()
        await pd1.save()

        # Step 2: reload, delete map, recreate with ONLY zone 1000
        pd2 = await PlayerData.create(player_id=pid)
        assert set(pd2["rlv2"]["current"]["map"]["zones"].copy().keys()) == {"1000", "1008"}

        if use_delete_op:
            pd2["rlv2"]["current"]["map"] = DeltaJsonDeleteOp
        else:
            del pd2["rlv2"]["current"]["map"]

        pd2["rlv2"]["current"]["map"] = {
            "zones": {
                "1000": {"id": "zone_1_new", "index": 1000, "nodes": {"0": {"type": 8}}}
            }
        }
        # Pre-flush view must NOT contain 1008
        assert "1008" not in pd2["rlv2"]["current"]["map"]["zones"]
        assert set(pd2["rlv2"]["current"]["map"]["zones"].copy().keys()) == {"1000"}

        delta_resp = pd2.build_delta_response()
        await pd2.save()

        # Delta response must delete 1008 for the client
        assert (
            delta_resp["deleted"].get("rlv2", {}).get("current", {}).get("map", {}).get("zones")
            == ["1008"]
        )
        # Post-flush view must NOT resurrect 1008
        assert "1008" not in pd2["rlv2"]["current"]["map"]["zones"]
        assert set(pd2["rlv2"]["current"]["map"]["zones"].copy().keys()) == {"1000"}

        # Step 3: reload from disk -> 1008 stays permanently gone
        pd3 = await PlayerData.create(player_id=pid)
        zones_reloaded = pd3["rlv2"]["current"]["map"]["zones"].copy()
        assert set(zones_reloaded.keys()) == {"1000"}
        assert zones_reloaded["1000"]["id"] == "zone_1_new"
        assert "1008" not in pd3["rlv2"]["current"]["map"]["zones"]

        # Step 4: subsequent mutation + delete inside recreated subtree works cleanly
        pd3["rlv2"]["current"]["map"]["zones"]["1001"] = {"id": "zone_2", "index": 1001}
        del pd3["rlv2"]["current"]["map"]["zones"]["1000"]
        pd3.build_delta_response()
        await pd3.save()

        pd4 = await PlayerData.create(player_id=pid)
        assert set(pd4["rlv2"]["current"]["map"]["zones"].copy().keys()) == {"1001"}

    asyncio.run(_run())


def test_overlay_json_modified_scalar_without_deleted_marker_parity(isolated_pid):
    """S-P2-1: Direct indexing matches .copy() even when modified scalar lacks a deleted marker."""
    pid, _ = isolated_pid

    async def _run():
        pd = await PlayerData.create(player_id=pid)
        delta_path = pd.sav_delta_json.path
        # Simulate starter_rlv2 raw delta where level=1 is in modified without a deleted marker
        await save_delta_json_obj(
            delta_path,
            {"troop": {"chars": {"2": {"level": 1}}}},
            {},
        )
        pd2 = await PlayerData.create(player_id=pid)
        assert pd2["troop"]["chars"]["2"]["level"] == 1
        assert pd2["troop"]["chars"]["2"].copy()["level"] == 1

    asyncio.run(_run())


# ---------------------------------------------------------------------------
# S-P1-5: raw_delta & openbachelors_player_export_v1 merge/section guard
# ---------------------------------------------------------------------------


def test_native_delta_formats_reject_merge_and_partial_sections(isolated_pid):
    pid, _ = isolated_pid

    raw_delta = {"modified": {"status": {"nickName": "RawDoc"}}, "deleted": {}}
    export_v1 = {
        "format": "openbachelors_player_export_v1",
        "delta": {"modified": {"status": {"nickName": "ExportDoc"}}, "deleted": {}},
    }

    for payload in (raw_delta, export_v1):
        prev_merge = si_mod.preview_save_import(payload, mode="merge")
        assert prev_merge["full_restore_only"] is True
        assert prev_merge["warnings"]

        prev_partial = si_mod.preview_save_import(
            payload, mode="strict", sections={"inventory": False, "rlv2": False}
        )
        assert prev_partial["full_restore_only"] is True
        assert any("Partial section" in w for w in prev_partial["warnings"])

    async def _run():
        pd = await PlayerData.create(player_id=pid)
        pd["status"]["nickName"] = "UnchangedDoc"
        await pd.save()

        for payload in (raw_delta, export_v1):
            with pytest.raises(ValueError, match="full restore"):
                si_mod.apply_save_import(pd, pid, payload, mode="merge", create_backup=False)
            with pytest.raises(ValueError, match="full restore"):
                si_mod.apply_save_import(
                    pd,
                    pid,
                    payload,
                    mode="strict",
                    sections={"rlv2": False},
                    create_backup=False,
                )
        assert pd["status"]["nickName"] == "UnchangedDoc"

        # Full strict restore with all sections enabled still works
        res = si_mod.apply_save_import(pd, pid, export_v1, mode="strict", create_backup=False)
        assert res["ok"] is True
        await pd.save()
        pd2 = await PlayerData.create(player_id=pid)
        assert pd2["status"]["nickName"] == "ExportDoc"

    asyncio.run(_run())


# ---------------------------------------------------------------------------
# S-P1-6: merge import dynamic instId & charId-based squad remapping
# ---------------------------------------------------------------------------


def test_merge_import_dynamic_inst_ids_and_squad_charid_remapping(isolated_pid):
    pid, _ = isolated_pid

    async def _run():
        pd = await PlayerData.create(player_id=pid)
        # First strict-import ONLY char_002_amiya at instId=2 (so curCharInstId becomes 3)
        base_sync = {
            "result": 0,
            "user": {
                "troop": {
                    "chars": {
                        "2": {
                            "instId": 2,
                            "charId": "char_002_amiya",
                            "evolvePhase": 2,
                            "level": 50,
                            "potentialRank": 0,
                            "mainSkillLvl": 7,
                        }
                    }
                }
            },
        }
        si_mod.apply_save_import(pd, pid, base_sync, mode="strict", create_backup=False)
        await pd.save()

        # Now merge two NEW operators whose source instIds are 2 and 3, plus a squad referencing [2, 3]
        pd2 = await PlayerData.create(player_id=pid)
        assert list(pd2["troop"]["chars"].copy().keys()) == ["2"]
        assert pd2["troop"]["curCharInstId"] == 3

        merge_sync = {
            "result": 0,
            "user": {
                "troop": {
                    "chars": {
                        "2": {
                            "instId": 2,
                            "charId": "char_103_angel",
                            "evolvePhase": 2,
                            "level": 90,
                            "potentialRank": 1,
                            "mainSkillLvl": 7,
                        },
                        "3": {
                            "instId": 3,
                            "charId": "char_102_texas",
                            "evolvePhase": 2,
                            "level": 80,
                            "potentialRank": 2,
                            "mainSkillLvl": 7,
                        },
                    },
                    "squads": {
                        "0": {
                            "squadId": "0",
                            "name": "MergedSquad",
                            "slots": [
                                {"charInstId": 2, "skillIndex": 2, "currentEquip": None},
                                {"charInstId": 3, "skillIndex": 1, "currentEquip": None},
                            ],
                        }
                    },
                }
            },
        }
        si_mod.apply_save_import(pd2, pid, merge_sync, mode="merge", create_backup=False)
        await pd2.save()

        pd3 = await PlayerData.create(player_id=pid)
        chars = pd3["troop"]["chars"].copy()
        assert len(chars) == 3, f"Expected 3 non-colliding chars, got {chars.keys()}"
        by_cid = {c["charId"]: int(k) for k, c in chars.items()}
        assert by_cid["char_002_amiya"] == 2
        assert by_cid["char_103_angel"] == 3
        assert by_cid["char_102_texas"] == 4

        slots = pd3["troop"]["squads"]["0"]["slots"].copy()
        assert slots[0]["charInstId"] == by_cid["char_103_angel"]
        assert slots[1]["charInstId"] == by_cid["char_102_texas"]

    asyncio.run(_run())


# ---------------------------------------------------------------------------
# S-P1-7: starter_rlv2 / strict recruit pool filtering without KeyError
# ---------------------------------------------------------------------------


def test_rlv2_recruit_pool_filters_to_owned_chars_and_handles_empty_profession(isolated_pid):
    pid, _ = isolated_pid

    async def _run():
        pd = await PlayerData.create(player_id=pid)
        # Strict-import ONLY 1 Caster (Amiya at inst 103) and 1 Sniper (Exusiai at inst 2)
        strict_sync = {
            "result": 0,
            "user": {
                "troop": {
                    "chars": {
                        "103": {
                            "instId": 103,
                            "charId": "char_002_amiya",
                            "evolvePhase": 2,
                            "level": 60,
                            "potentialRank": 0,
                            "mainSkillLvl": 7,
                        },
                        "2": {
                            "instId": 2,
                            "charId": "char_103_angel",
                            "evolvePhase": 2,
                            "level": 70,
                            "potentialRank": 0,
                            "mainSkillLvl": 7,
                        },
                    }
                }
            },
        }
        si_mod.apply_save_import(pd, pid, strict_sync, mode="strict", create_backup=False)
        await pd.save()

        pd2 = await PlayerData.create(player_id=pid)
        filtered_prof = build_profession_char_id_lst_dict(pd2).copy()
        assert filtered_prof["SNIPER"] == ["char_103_angel"]
        assert filtered_prof["CASTER"] == ["char_002_amiya"]
        assert filtered_prof["TANK"] == []

        pd2["rlv2"]["current"]["game"]["theme"] = "rogue_5"
        mgr = get_rlv2_manager(
            pd2,
            {"theme": "rogue_5", "mode": "NORMAL", "modeGrade": 0},
            {},
        )
        mgr.rlv2_createGame()

        # Sniper ticket -> returns ONLY Exusiai (at inst 2), no KeyError!
        sniper_pool = mgr.get_ticket_char_obj_lst("rogue_5_recruit_ticket_sniper")
        assert {c["charId"] for c in sniper_pool} == {"char_103_angel"}

        # Defender ticket -> player owns 0 Defenders -> empty list, no KeyError!
        tank_pool = mgr.get_ticket_char_obj_lst("rogue_5_recruit_ticket_tank")
        assert tank_pool == []

    asyncio.run(_run())


# ---------------------------------------------------------------------------
# S-P1-8: charId-based lookup & collision-free instId allocation
# ---------------------------------------------------------------------------


def test_custom_char_rlv2_special_and_gacha_use_charid_lookup_and_safe_inst_alloc(
    isolated_pid, monkeypatch
):
    pid, tmp_path = isolated_pid
    monkeypatch.setattr(sc_mod, "STUDIO_CHARS_DIR", tmp_path / "studio_chars")
    monkeypatch.setattr(ms_mod, "OPERATOR_MODS_PATH", tmp_path / "operator_mods.json")

    async def _run():
        pd = await PlayerData.create(player_id=pid)
        # Strict-import: inst 2 = Exusiai, inst 103 = Amiya (swapped vs char_num!)
        strict_sync = {
            "result": 0,
            "user": {
                "troop": {
                    "chars": {
                        "2": {
                            "instId": 2,
                            "charId": "char_103_angel",
                            "evolvePhase": 2,
                            "level": 50,
                            "potentialRank": 0,
                            "mainSkillLvl": 7,
                        },
                        "103": {
                            "instId": 103,
                            "charId": "char_002_amiya",
                            "evolvePhase": 1,
                            "level": 10,
                            "potentialRank": 0,
                            "mainSkillLvl": 1,
                        },
                    }
                }
            },
        }
        si_mod.apply_save_import(pd, pid, strict_sync, mode="strict", create_backup=False)
        await pd.save()

        pd2 = await PlayerData.create(player_id=pid)
        # Start an active rlv2 run
        pd2["rlv2"]["current"]["game"]["theme"] = "rogue_5"
        mgr = get_rlv2_manager(
            pd2,
            {"theme": "rogue_5", "mode": "NORMAL", "modeGrade": 0},
            {},
        )
        mgr.rlv2_createGame()

        # 1. build_special_rlv2_char_obj must pick Amiya (inst 103), NOT Exusiai (inst 2)
        sp_amiya = build_special_rlv2_char_obj(pd2, "char_002_amiya", "99", free=True)
        assert sp_amiya["charId"] == "char_002_amiya"

        # 2. apply_custom_char for Amiya must update inst 103, leaving inst 2 (Exusiai) intact!
        sc_mod.save_custom_char(
            {
                "schema": "akchar/v1",
                "id": "custom_amiya_swap",
                "custom_name": "Swapped Amiya",
                "base_char_id": "char_002_amiya",
                "grafted_skills": ["skchr_amiya_2"],
                "stats": {"atk_mult": 1.5},
            }
        )
        res = sc_mod.apply_custom_char(
            "custom_amiya_swap",
            player_data=pd2,
            sync_mods=False,
            bind_illust=False,
            inject_box=True,
            inject_rlv2=True,
        )
        assert res["box_injected"] is True
        assert res["rlv2_injected"] is True
        chars_after = pd2["troop"]["chars"].copy()
        assert chars_after["2"]["charId"] == "char_103_angel"
        assert chars_after["2"]["level"] == 50  # untouched!
        assert chars_after["103"]["charId"] == "char_002_amiya"
        assert chars_after["103"]["level"] == 80  # maxed!
        rlv2_injected_char = pd2["rlv2"]["current"]["troop"]["chars"][res["rlv2_inst_id"]].copy()
        assert rlv2_injected_char["charId"] == "char_002_amiya"

        # 3. apply_custom_char for an UNOWNED operator whose char_num_id collides (e.g., if inst 102 existed)
        # Put char_102_texas not in box, occupy key "102" with another char first
        pd2["troop"]["chars"]["102"] = deepcopy(chars_after["2"])
        pd2["troop"]["chars"]["102"]["instId"] = 102
        sc_mod.save_custom_char(
            {
                "schema": "akchar/v1",
                "id": "custom_texas_new",
                "custom_name": "New Texas",
                "base_char_id": "char_102_texas",
                "grafted_skills": ["skchr_texas_2"],
                "stats": {"atk_mult": 1.2},
            }
        )
        sc_mod.apply_custom_char(
            "custom_texas_new",
            player_data=pd2,
            sync_mods=False,
            bind_illust=False,
            inject_box=True,
            inject_rlv2=False,
        )
        chars_after_texas = pd2["troop"]["chars"].copy()
        assert chars_after_texas["102"]["charId"] == "char_103_angel"  # not overwritten!
        texas_entries = [
            (k, v)
            for k, v in chars_after_texas.items()
            if isinstance(v, dict) and v.get("charId") == "char_102_texas"
        ]
        assert len(texas_entries) == 1
        assert texas_entries[0][0] != "102"
        assert int(texas_entries[0][0]) == texas_entries[0][1]["instId"]

        # 4. simulate_gacha_pull adding a new char whose char_num_id (1035) is ALREADY occupied
        pd2["troop"]["chars"]["1035"] = deepcopy(chars_after["2"])
        pd2["troop"]["chars"]["1035"]["instId"] = 1035
        pd2.extra_save.save_obj["admin_gacha_sim"] = {
            "pity_6": 99,
            "total_pulls": 99,
            "six_star_count": 0,
            "five_star_count": 0,
        }
        pools = gg_mod.list_gacha_pools(limit=1)["pools"]
        monkeypatch.setattr(random, "random", lambda: 0.0)
        gg_mod.simulate_gacha_pull(
            pd2,
            pid,
            pool_id=pools[0]["id"],
            count=1,
            custom_up_6=["char_1035_wisdel"],
            apply_to_box=True,
        )
        chars_after_gacha = pd2["troop"]["chars"].copy()
        assert chars_after_gacha["1035"]["charId"] == "char_103_angel"  # preserved!
        wisdel_entries = [
            (k, v)
            for k, v in chars_after_gacha.items()
            if isinstance(v, dict) and v.get("charId") == "char_1035_wisdel"
        ]
        assert len(wisdel_entries) == 1
        assert wisdel_entries[0][0] != "1035"
        assert int(wisdel_entries[0][0]) > 1035

    asyncio.run(_run())


# ---------------------------------------------------------------------------
# S-P1-9: Orphaned battle replay does not break /account/syncData
# ---------------------------------------------------------------------------


def test_account_syncdata_skips_orphaned_battle_replay(isolated_pid):
    pid, _ = isolated_pid

    async def _seed_orphan_replay():
        pd = await PlayerData.create(player_id=pid)
        await pd.battle_replay_manager.save_battle_replay(
            "main_99-99_orphan_stage",
            ms_mod.encode_battle_replay({"campaignOnlyVersion": 0, "journal": {}}),
        )
        assert "main_99-99_orphan_stage" not in pd["dungeon"]["stages"]

    asyncio.run(_seed_orphan_replay())

    with TestClient(game_app) as gclient:
        res = gclient.post("/account/syncData", headers={"secret": pid}, json={"platform": 1})
        assert res.status_code == 200, res.text
        body = res.json()
        assert body["result"] == 0
        assert "main_99-99_orphan_stage" not in body["user"]["dungeon"]["stages"]


# ---------------------------------------------------------------------------
# S-P1-10: Endless mode works through REAL rogue_5 leave_node + copperConfirmDraw
# ---------------------------------------------------------------------------


def test_endless_mode_real_rogue5_leave_node_and_copper_confirm_flow(
    isolated_pid, monkeypatch
):
    pid, tmp_path = isolated_pid
    monkeypatch.setattr(sr_mod, "STUDIO_PACKS_DIR", tmp_path / "studio_packs")
    monkeypatch.setattr(sr_mod, "TECH_TREE_PATH", tmp_path / "tech_tree.json")
    monkeypatch.setattr(sr_mod, "STUDIO_RULES_PATH", tmp_path / "runtime_rules.json")

    sr_mod.update_tech_tree(enabled_ids=["eco_interest_bonus"])
    sr_mod.update_studio_rules({"endless_mode": True})

    with TestClient(game_app) as gclient:
        # 1. Start real rogue_5 run
        r_create = gclient.post(
            "/rlv2/createGame",
            headers={"secret": pid},
            json={"theme": "rogue_5", "mode": "NORMAL", "modeGrade": 0},
        )
        assert r_create.status_code == 200, r_create.text

        # 2. Apply boss_rush_allstars (zones 1000 & 1001) and place cursor on final zone_end boss
        async def _setup_final_boss():
            pd = await PlayerData.create(player_id=pid)
            sr_mod.apply_pack_to_player_data(pd, "boss_rush_allstars")
            cur = pd["rlv2"]["current"]
            zones = cur["map"]["zones"].copy()
            max_zone = max(int(k) for k in zones)
            final_nodes = zones[str(max_zone)]["nodes"]
            _, end_node = next((k, v) for k, v in final_nodes.items() if v.get("zone_end"))
            cur["player"]["cursor"] = {"zone": max_zone, "position": end_node["pos"]}
            cur["player"]["state"] = "PENDING"
            cur["player"]["pending"] = [
                {
                    "index": "e_99",
                    "type": "BATTLE_REWARD",
                    "content": {"battleReward": {"rewards": []}},
                }
            ]
            gold_before = int(cur["player"]["property"]["gold"])
            grade_before = int(cur["game"]["modeGrade"])
            pd.build_delta_response()
            await pd.save()
            return max_zone, gold_before, grade_before

        max_zone, gold_before, grade_before = asyncio.run(_setup_final_boss())

        # 3. Call REAL /rlv2/finishBattleReward (runs Rlv2Theme5BasicManager.leave_node!)
        r_fin = gclient.post(
            "/rlv2/finishBattleReward",
            headers={"secret": pid},
            json={},
        )
        assert r_fin.status_code == 200, r_fin.text

        async def _inspect_mid():
            pd = await PlayerData.create(player_id=pid)
            cur = pd["rlv2"]["current"]
            return (
                cur["map"]["zones"].copy(),
                cur["player"]["pending"].copy(),
                cur["player"]["state"],
                cur["game"].copy(),
                int(cur["player"]["property"]["gold"]),
            )

        zones_mid, pending_mid, state_mid, game_mid, gold_mid = asyncio.run(_inspect_mid())

        if any(p.get("type") == "DRAW_COPPER" for p in pending_mid):
            # Pending copper draw deferred endless zone creation: NO normal zone appended!
            assert str(max_zone + 1) not in zones_mid
            assert game_mid.get("_studio_endless_pending") is True
            assert state_mid == "PENDING"
            # Confirm copper draw via REAL route
            r_conf = gclient.post(
                "/rlv2/copper/confirmDraw",
                headers={"secret": pid},
                json={},
            )
            assert r_conf.status_code == 200, r_conf.text

        # 4. Verify endless zone was spawned, modeGrade incremented, and interest bonus granted ONCE
        zones_after, pending_after, state_after, game_after, gold_after = asyncio.run(
            _inspect_mid()
        )
        assert str(max_zone + 1) in zones_after
        new_zone = zones_after[str(max_zone + 1)]
        assert new_zone.get("_studio_custom") is True
        assert str(new_zone.get("id", "")).startswith("zone_endless_")
        assert pending_after == []
        assert state_after == "WAIT_MOVE"
        assert int(game_after.get("modeGrade") or 0) == grade_before + 1
        assert int(game_after.get("_endless_depth") or 0) == 1
        assert not game_after.get("_studio_endless_pending")
        assert gold_after == gold_before + 25


# ---------------------------------------------------------------------------
# W-P2-8: search_studio_enemies treats level_type='ALL' as unfiltered
# ---------------------------------------------------------------------------


def test_search_studio_enemies_all_level_type_unfiltered():
    unfiltered = slv_mod.search_studio_enemies(q="", level_type="", limit=50)
    all_upper = slv_mod.search_studio_enemies(q="", level_type="ALL", limit=50)
    all_lower = slv_mod.search_studio_enemies(q="", level_type=" all ", limit=50)
    assert unfiltered["ok"] is True
    assert unfiltered["total"] > 0
    assert all_upper["total"] == unfiltered["total"]
    assert all_lower["total"] == unfiltered["total"]
    assert [e["enemy_id"] for e in all_upper["enemies"]] == [
        e["enemy_id"] for e in unfiltered["enemies"]
    ]

    mini = FastAPI()
    mini.include_router(studio_router)
    with TestClient(mini) as client:
        r = client.get("/api/admin/studio/enemies", params={"level_type": "ALL", "limit": 50})
        assert r.status_code == 200
        assert r.json()["total"] == unfiltered["total"]


def test_download_file_falls_back_to_httpx_without_aria2c(tmp_path, monkeypatch):
    """Ensure asset downloads succeed via httpx streaming when aria2c is absent on Windows."""
    from openbachelors.util import helper as helper_mod

    monkeypatch.setattr(helper_mod, "TMP_DIRPATH", str(tmp_path / "tmp"))
    monkeypatch.setattr(helper_mod.shutil, "which", lambda _name: None)

    class _FakeResp:
        status_code = 200

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def aiter_bytes(self, chunk_size=65536):
            yield b'{"versionId":"26-12-23",'
            yield b'"abInfos":[]}'

    class _FakeClient:
        def stream(self, method, url, **kwargs):
            assert method == "GET"
            assert url == "https://ak.hycdn.cn/test/hot_update_list.json"
            return _FakeResp()

    monkeypatch.setattr(helper_mod, "get_httpx_client", lambda: _FakeClient())

    out_dir = tmp_path / "assets" / "26-12-23"
    asyncio.run(
        helper_mod.download_file(
            "https://ak.hycdn.cn/test/hot_update_list.json",
            "hot_update_list.json",
            str(out_dir),
        )
    )
    saved = out_dir / "hot_update_list.json"
    assert saved.is_file()
    assert saved.read_bytes() == b'{"versionId":"26-12-23","abInfos":[]}'

