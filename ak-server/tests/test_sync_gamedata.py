"""Unit tests for scripts/sync-gamedata.py snapshot & diff analyzer."""

from __future__ import annotations

import importlib.util
import json
from pathlib import Path
import sys


def _load_sync_module():
    script_path = Path(__file__).resolve().parents[2] / "scripts" / "sync-gamedata.py"
    spec = importlib.util.spec_from_file_location("sync_gamedata", script_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    sys.modules["sync_gamedata"] = mod
    spec.loader.exec_module(mod)
    return mod


def _write_json(path: Path, obj: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False), encoding="utf-8")


def test_snapshot_diff_and_markdown_report(tmp_path: Path):
    mod = _load_sync_module()

    old_excel = tmp_path / "old_excel"
    new_excel = tmp_path / "new_excel"
    old_conf = tmp_path / "old_conf"
    new_conf = tmp_path / "new_conf"

    (old_excel).mkdir(parents=True)
    (new_excel).mkdir(parents=True)
    (old_excel / "data_version.txt").write_text("VersionControl:80.2.0\n", encoding="utf-8")
    (new_excel / "data_version.txt").write_text("VersionControl:81.0.0\n", encoding="utf-8")

    _write_json(old_conf / "version.json", {"version": {"clientVersion": "2.8.01", "resVersion": "old-res"}, "funcVer": "V070", "crisis_v2_season": "s5"})
    _write_json(new_conf / "version.json", {"version": {"clientVersion": "2.8.11", "resVersion": "new-res"}, "funcVer": "V071", "crisis_v2_season": "s6"})
    _write_json(old_conf / "version_windows.json", {"version": {"clientVersion": "2.8.01", "resVersion": "old-win"}})
    _write_json(new_conf / "version_windows.json", {"version": {"clientVersion": "2.8.11", "resVersion": "new-win"}})

    _write_json(old_excel / "character_table.json", {"char_002_amiya": {"name": "阿米娅", "isNotObtainable": False}})
    _write_json(
        new_excel / "character_table.json",
        {
            "char_002_amiya": {"name": "阿米娅", "isNotObtainable": False},
            "char_999_newop": {"name": "新干员", "isNotObtainable": False},
            "char_619_newsp": {"name": "新特殊干员", "isNotObtainable": True},
        },
    )
    _write_json(old_excel / "skin_table.json", {"charSkins": {"char_002_amiya#1": {}}, "buildinEvolveMap": {"char_002_amiya": {"2": "char_002_amiya#2"}}})
    _write_json(
        new_excel / "skin_table.json",
        {
            "charSkins": {"char_002_amiya#1": {}, "char_002_amiya@winter#1": {}},
            "buildinEvolveMap": {"char_002_amiya": {"2": "char_002_amiya#2"}},
        },
    )
    _write_json(old_excel / "roguelike_topic_table.json", {"details": {"rogue_5": {"items": {"r1": {"type": "RELIC"}}}}})
    _write_json(
        new_excel / "roguelike_topic_table.json",
        {
            "details": {
                "rogue_5": {"items": {"r1": {"type": "RELIC"}, "r2": {"type": "RELIC"}}},
                "rogue_6": {"items": {"r6_1": {"type": "RELIC"}}},
            }
        },
    )

    old_snap = mod.build_gamedata_snapshot(old_excel, old_conf)
    new_snap = mod.build_gamedata_snapshot(new_excel, new_conf)
    diff = mod.diff_gamedata_snapshots(old_snap, new_snap)

    assert "char_999_newop" in diff["added_chars"]
    assert "char_619_newsp" in diff["added_special_ops"]
    assert "char_002_amiya@winter#1" in diff["added_skins"]
    assert "rogue_6" in diff["added_rlv2_themes"]
    assert diff["rlv2_relic_deltas"]["rogue_5"] == 1
    assert diff["version_changed"] is True

    md = mod.render_diff_markdown(diff)
    assert "char_999_newop" in md
    assert "char_619_newsp" in md
    assert "rogue_6" in md
    assert "2.8.11" in md


def test_github_headers_scoped_only_to_github_api():
    mod = _load_sync_module()

    gh_headers = mod.build_request_headers(
        "https://api.github.com/repos/pfyy/OpenBachelorS/commits?per_page=1",
        token="dummy_tok_123",
    )
    assert gh_headers["Authorization"] == "Bearer dummy_tok_123"
    assert gh_headers["Accept"] == "application/vnd.github+json"

    hg_headers = mod.build_request_headers(
        "https://ak-conf.hypergryph.com/config/prod/official/Android/version",
        token="dummy_tok_123",
    )
    assert "Authorization" not in hg_headers
    assert "Accept" not in hg_headers

    raw_headers = mod.build_request_headers(
        "https://raw.githubusercontent.com/pfyy/OpenBachelorS/master/res/excel/data_version.txt",
        token="dummy_tok_123",
    )
    assert "Authorization" not in raw_headers


def test_parse_git_ls_remote_head():
    mod = _load_sync_module()

    sample = "b42b00e60dfb804add91d8195fd48c78b26e9cd4\tHEAD\n"
    assert mod.parse_git_ls_remote_head(sample) == "b42b00e"
    assert mod.parse_git_ls_remote_head("") is None
    assert mod.parse_git_ls_remote_head("not-a-sha\tHEAD\n") is None
