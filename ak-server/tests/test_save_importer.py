"""Unit tests for smart multi-format save importer (syncData, Skland, MAA, export v1, raw delta)."""

from __future__ import annotations

import asyncio
from pathlib import Path
import shutil
import time
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest

from openbachelors.admin import save_importer as si_mod
from openbachelors.admin_app import app as admin_app
from openbachelors.const.filepath import CHARACTER_TABLE, MULTI_USER_SAV_DIRPATH, SKIN_TABLE
from openbachelors.util.const_json_loader import const_json_loader
from openbachelors.util.player_data import PlayerData


@pytest.fixture()
def isolated_player_and_backups(tmp_path):
    pid = f"pytest_imp_{int(time.time())}_{uuid4().hex[:6]}"
    orig_bak_root = si_mod.IMPORT_BACKUPS_ROOT
    si_mod.IMPORT_BACKUPS_ROOT = tmp_path / "import_backups"
    try:
        yield pid, tmp_path
    finally:
        si_mod.IMPORT_BACKUPS_ROOT = orig_bak_root
        sav_dir = Path(MULTI_USER_SAV_DIRPATH) / pid
        if sav_dir.exists():
            shutil.rmtree(sav_dir, ignore_errors=True)


def _pick_normal_skin(char_id: str) -> str | None:
    st = const_json_loader[SKIN_TABLE].copy()
    ev_map = (st.get("buildinEvolveMap") or {}).get(char_id) or {}
    return ev_map.get("2") or ev_map.get("1") or ev_map.get("0")


def test_detect_and_preview_all_formats():
    # 1. Official/Bilibili syncData
    sync_payload = {
        "result": 0,
        "user": {
            "status": {
                "uid": "12345678",
                "nickName": "BiliDoctor",
                "level": 120,
                "channelMasterId": 2,
                "secretary": "char_002_amiya",
                "secretarySkinId": _pick_normal_skin("char_002_amiya"),
            },
            "troop": {
                "chars": {
                    "2": {
                        "instId": 2,
                        "charId": "char_002_amiya",
                        "evolvePhase": 2,
                        "level": 999,  # should clamp to 80
                        "potentialRank": 5,
                        "mainSkillLvl": 7,
                        "favorPoint": 25570,
                        "currentTmpl": "char_1037_amiya3",
                        "tmpl": {
                            "char_002_amiya": {"skills": [{"skillId": "skchr_amiya_1", "specializeLevel": 3, "unlock": 1}]},
                            "char_1001_amiya2": {"skills": [{"skillId": "skchr_amiya2_1", "specializeLevel": 2, "unlock": 1}]},
                            "char_1037_amiya3": {"skills": [{"skillId": "skchr_amiya3_1", "specializeLevel": 3, "unlock": 1}]},
                        },
                    },
                    "103": {
                        "instId": 103,
                        "charId": "char_103_angel",
                        "evolvePhase": 2,
                        "level": 90,
                        "potentialRank": 99,  # should clamp to 5
                        "mainSkillLvl": 7,
                        "favorPoint": 20000,
                    },
                    "99999": {
                        "instId": 99999,
                        "charId": "char_9999_nonexistent",
                        "evolvePhase": 0,
                        "level": 1,
                    },
                },
                "squads": {
                    "0": {
                        "squadId": "0",
                        "name": "主队",
                        "slots": [
                            {"charInstId": 103, "skillIndex": 2, "currentEquip": None},
                            {"charInstId": 99999, "skillIndex": 0, "currentEquip": None},
                        ],
                    }
                },
            },
            "skin": {"characterSkins": {}, "skinTs": {}},
        },
    }
    prev = si_mod.preview_save_import(sync_payload, mode="strict")
    assert prev["ok"] is True
    assert prev["format"] == "official_syncdata"
    assert prev["channel"] == "bilibili"
    assert prev["nickname"] == "BiliDoctor"
    assert prev["char_count"] == 2
    assert "char_9999_nonexistent" in prev["skipped_chars"]
    assert any("clamped" in w for w in prev["warnings"])

    # 2. Skland player/info (Bilibili)
    skland_payload = {
        "code": 0,
        "data": {
            "status": {
                "uid": "7029781",
                "name": "SklandBili",
                "level": 105,
                "channelMasterId": 2,
                "secretary": {"charId": "char_103_angel", "skinId": _pick_normal_skin("char_103_angel")},
            },
            "chars": [
                {
                    "charId": "char_103_angel",
                    "evolvePhase": 2,
                    "level": 60,
                    "potentialRank": 2,
                    "mainSkillLvl": 7,
                    "favorPercent": 200,
                    "skills": [{"id": "skchr_angel_3", "specializeLevel": 3}],
                }
            ],
            "skins": [],
        },
    }
    prev_sk = si_mod.preview_save_import(skland_payload, mode="strict")
    assert prev_sk["format"] == "skland_player_info"
    assert prev_sk["channel"] == "bilibili"
    assert prev_sk["nickname"] == "SklandBili"
    assert prev_sk["char_count"] == 1

    # 3. MAA box export (Chinese name + ID)
    maa_payload = [
        {"id": "char_103_angel", "name": "能天使", "own": True, "elite": 2, "level": 70, "potential": 3, "skill": 7, "mastery": [0, 0, 3]},
        {"name": "阿米娅", "own": True, "elite": 2, "level": 50, "potential": 6, "skill": 7, "mastery": [0, 1, 2]},
        {"name": "未拥有干员", "own": False, "elite": 0, "level": 1, "potential": 1},
    ]
    prev_maa = si_mod.preview_save_import(maa_payload, mode="merge")
    assert prev_maa["format"] == "maa_box_export"
    assert prev_maa["recommended_mode"] == "merge"
    assert prev_maa["char_count"] == 2


def test_import_strict_merge_and_backup_rollback(isolated_player_and_backups):
    pid, _ = isolated_player_and_backups

    async def _run():
        pd = await PlayerData.create(player_id=pid)
        orig_char_count = len(pd["troop"]["chars"])
        assert orig_char_count > 100

        # Strict import from Bilibili syncData
        sync_payload = {
            "result": 0,
            "user": {
                "status": {"nickName": "StrictBili", "level": 95, "channelMasterId": 2, "secretary": "char_002_amiya"},
                "troop": {
                    "chars": {
                        "2": {
                            "instId": 2,
                            "charId": "char_002_amiya",
                            "evolvePhase": 2,
                            "level": 999,
                            "potentialRank": 5,
                            "mainSkillLvl": 7,
                            "favorPoint": 25570,
                            "currentTmpl": "char_1037_amiya3",
                            "tmpl": {
                                "char_002_amiya": {"skills": [{"skillId": "skchr_amiya_1", "specializeLevel": 3, "unlock": 1}]},
                                "char_1001_amiya2": {"skills": [{"skillId": "skchr_amiya2_1", "specializeLevel": 2, "unlock": 1}]},
                                "char_1037_amiya3": {"skills": [{"skillId": "skchr_amiya3_1", "specializeLevel": 3, "unlock": 1}]},
                            },
                        },
                        "103": {
                            "instId": 103,
                            "charId": "char_103_angel",
                            "evolvePhase": 2,
                            "level": 65,
                            "potentialRank": 1,
                            "mainSkillLvl": 7,
                            "favorPoint": 12000,
                        },
                    },
                    "squads": {
                        "0": {
                            "squadId": "0",
                            "name": "B服开荒",
                            "slots": [
                                {"charInstId": 103, "skillIndex": 2, "currentEquip": None},
                                {"charInstId": 99999, "skillIndex": 0, "currentEquip": None},
                            ],
                        }
                    },
                },
            },
        }
        res = si_mod.apply_save_import(pd, pid, sync_payload, mode="strict", create_backup=True)
        await pd.save()
        assert res["ok"] is True
        assert res["channel"] == "bilibili"
        assert res["backup"] is not None
        bak_id = res["backup"]["id"]

        pd2 = await PlayerData.create(player_id=pid)
        assert len(pd2["troop"]["chars"]) == 2
        assert pd2["status"]["nickName"] == "StrictBili"
        amiya = pd2["troop"]["chars"]["2"].copy()
        assert amiya["level"] <= 80
        assert amiya["currentTmpl"] == "char_1037_amiya3"
        assert "char_1001_amiya2" in amiya["tmpl"]
        assert pd2["troop"]["squads"]["0"]["slots"][1] is None

        # Merge MAA update on top
        maa_update = [
            {"id": "char_103_angel", "own": True, "elite": 2, "level": 90, "potential": 4, "skill": 7, "mastery": [0, 0, 3]}
        ]
        res_m = si_mod.apply_save_import(pd2, pid, maa_update, mode="merge", create_backup=True)
        await pd2.save()
        assert res_m["ok"] is True
        pd3 = await PlayerData.create(player_id=pid)
        assert pd3["troop"]["chars"]["103"]["level"] == 90
        assert pd3["troop"]["chars"]["103"]["potentialRank"] == 3  # 1-based 4 -> 0-based 3
        assert len(pd3["troop"]["chars"]) == 2

        # Rollback to initial full-box backup
        baks = si_mod.list_import_backups(pid)
        assert len(baks) == 2
        si_mod.restore_import_backup(pd3, pid, bak_id)
        await pd3.save()
        pd4 = await PlayerData.create(player_id=pid)
        assert len(pd4["troop"]["chars"]) == orig_char_count

    asyncio.run(_run())


def test_import_admin_api_preview_and_backups(isolated_player_and_backups):
    pid, _ = isolated_player_and_backups
    with TestClient(admin_app) as client:
        maa = [{"id": "char_103_angel", "own": True, "elite": 2, "level": 80, "potential": 2, "skill": 7, "mastery": [0, 1, 3]}]
        r_prev = client.post("/api/admin/player/import/preview", json={"data": maa, "mode": "merge"})
        assert r_prev.status_code == 200, r_prev.text
        assert r_prev.json()["format"] == "maa_box_export"

        r_imp = client.post(
            "/api/admin/player/import",
            json={"target_player_id": pid, "data": maa, "mode": "merge", "create_backup": True},
        )
        assert r_imp.status_code == 200, r_imp.text
        bak_id = r_imp.json()["backup"]["id"]

        r_baks = client.get(f"/api/admin/player/import/backups?player_id={pid}")
        assert r_baks.status_code == 200
        assert any(b["id"] == bak_id for b in r_baks.json()["backups"])

        r_res = client.post(f"/api/admin/player/import/backups/{bak_id}/restore?player_id={pid}")
        assert r_res.status_code == 200, r_res.text
        assert r_res.json()["ok"] is True

        # Backward compatibility: raw delta still works
        r_raw = client.post("/api/admin/player/import", json={"player_id": pid, "modified": {}, "deleted": {}})
        assert r_raw.status_code == 200, r_raw.text
