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


def _make_valid_excel_and_conf(base: Path, *, data_version: str = "80.4.0", client_ver: str = "2.8.01") -> tuple[Path, Path]:
    excel_dir = base / "excel"
    conf_dir = base / "conf"
    excel_dir.mkdir(parents=True, exist_ok=True)
    conf_dir.mkdir(parents=True, exist_ok=True)

    mod = _load_sync_module()
    for fname in mod.REQUIRED_TABLES:
        _write_json(excel_dir / fname, {"_placeholder": True})
    _write_json(
        excel_dir / "character_table.json",
        {"char_002_amiya": {"name": "阿米娅", "rarity": "TIER_5", "isNotObtainable": False}},
    )
    _write_json(
        excel_dir / "roguelike_topic_table.json",
        {
            "details": {
                "rogue_1": {
                    "items": {"r1": {"type": "RELIC"}},
                    "init": [{"modeId": "NORMAL"}],
                }
            }
        },
    )
    (excel_dir / "data_version.txt").write_text(
        f"Stream://torappu-data/v080/rel80.0\nChange:130719 on 2026/12/08\nVersionControl:{data_version}\n",
        encoding="utf-8",
    )
    _write_json(
        conf_dir / "version.json",
        {"version": {"clientVersion": client_ver, "resVersion": "local-and-res"}, "funcVer": "V070"},
    )
    _write_json(
        conf_dir / "version_windows.json",
        {"version": {"clientVersion": client_ver, "resVersion": "local-win-res"}},
    )
    return excel_dir, conf_dir


def test_check_json_schema_and_stream_separation(tmp_path: Path, monkeypatch, capsys):
    mod = _load_sync_module()
    excel_dir, conf_dir = _make_valid_excel_and_conf(tmp_path)
    monkeypatch.setattr(mod, "EXCEL_DIR", excel_dir)
    monkeypatch.setattr(mod, "CONF_DIR", conf_dir)

    rc = mod.main(["--check", "--json"])
    captured = capsys.readouterr()

    assert rc == 0
    assert "[OK] ak-server/res/excel ready" in captured.err
    assert "[OK]" not in captured.out

    data = json.loads(captured.out)
    expected_keys = {
        "ok",
        "action",
        "excel_ready",
        "excel_count",
        "local_data_version",
        "local_data_version_short",
        "local_android",
        "local_windows",
        "live_android",
        "live_windows",
        "live_b_windows",
        "mirrors",
        "stale",
        "version_stale",
        "excel_stale",
        "client_version_changed",
        "diff",
        "summary",
        "error",
    }
    assert expected_keys.issubset(data.keys())
    assert data["ok"] is True
    assert data["action"] == "check"
    assert data["excel_ready"] is True
    assert data["excel_count"] >= len(mod.REQUIRED_TABLES)
    assert data["local_data_version_short"] == "80.4.0"
    assert data["local_android"] == {"clientVersion": "2.8.01", "resVersion": "local-and-res", "funcVer": "V070"}
    assert data["local_windows"] == {"clientVersion": "2.8.01", "resVersion": "local-win-res"}
    assert data["mirrors"] == []
    assert data["stale"] is False
    assert data["version_stale"] is False
    assert data["excel_stale"] is False
    assert data["client_version_changed"] is False
    assert data["diff"] is None
    assert data["summary"]
    assert data["error"] == ""


def test_check_live_json_mocked_stale_and_streams(tmp_path: Path, monkeypatch, capsys):
    mod = _load_sync_module()
    excel_dir, conf_dir = _make_valid_excel_and_conf(tmp_path)
    monkeypatch.setattr(mod, "EXCEL_DIR", excel_dir)
    monkeypatch.setattr(mod, "CONF_DIR", conf_dir)

    def fake_fetch_json(url: str, timeout: int = 20, quiet: bool = False):
        if url == mod.VERSION_ENDPOINTS["cn_android"]:
            return {"clientVersion": "2.9.01", "resVersion": "live-and-res"}
        if url == mod.VERSION_ENDPOINTS["cn_windows"]:
            return {"clientVersion": "2.9.01", "resVersion": "live-win-res"}
        if url == mod.VERSION_ENDPOINTS["cn_b_windows"]:
            return {"clientVersion": "2.9.01", "resVersion": "live-b-res"}
        if url == mod.VERSION_ENDPOINTS["cn_network"]:
            return {"content": json.dumps({"funcVer": "V071"})}
        if "api.github.com" in url:
            return [
                {
                    "sha": "deadbeef1234567890",
                    "commit": {
                        "committer": {"date": "2026-12-30T01:02:03Z"},
                        "message": "sync 81.0.0",
                    },
                }
            ]
        return None

    def fake_fetch_text(url: str, timeout: int = 12, quiet: bool = False):
        return "Stream://torappu-data/v081/rel81.0\nVersionControl:81.0.0\n"

    monkeypatch.setattr(mod, "fetch_json", fake_fetch_json)
    monkeypatch.setattr(mod, "fetch_text", fake_fetch_text)

    rc = mod.main(["--check", "--check-live", "--json"])
    captured = capsys.readouterr()

    assert rc == 0
    assert "[STALE]" in captured.err
    assert "[MIRROR]" in captured.err
    assert "[STALE]" not in captured.out

    data = json.loads(captured.out)
    assert data["ok"] is True
    assert data["action"] == "check_live"
    assert data["excel_ready"] is True
    assert data["stale"] is True
    assert data["version_stale"] is True
    assert data["excel_stale"] is True
    assert data["client_version_changed"] is True
    assert data["live_android"] == {"clientVersion": "2.9.01", "resVersion": "live-and-res", "funcVer": "V071"}
    assert data["live_windows"] == {"clientVersion": "2.9.01", "resVersion": "live-win-res"}
    assert data["live_b_windows"] == {"clientVersion": "2.9.01", "resVersion": "live-b-res"}
    assert len(data["mirrors"]) == len(mod.GITHUB_MIRRORS)
    assert data["mirrors"][0]["name"] == "Kengxxiao/ArknightsGameData"
    assert data["mirrors"][0]["sha"] == "deadbee"
    assert data["mirrors"][0]["date"] == "2026-12-30T01:02:03Z"
    assert data["mirrors"][0]["data_version_short"] == "81.0.0"
    assert data["mirrors"][0]["differs"] is True
    assert data["diff"] is None
    assert data["error"] == ""


def test_check_json_error_emits_valid_json(tmp_path: Path, monkeypatch, capsys):
    mod = _load_sync_module()
    monkeypatch.setattr(mod, "EXCEL_DIR", tmp_path / "missing_excel")
    monkeypatch.setattr(mod, "CONF_DIR", tmp_path / "missing_conf")

    rc = mod.main(["--check", "--json"])
    captured = capsys.readouterr()

    assert rc == 1
    assert "[FAIL]" in captured.err
    data = json.loads(captured.out)
    assert data["ok"] is False
    assert data["action"] == "check"
    assert data["excel_ready"] is False
    assert data["stale"] is True
    assert data["excel_stale"] is True
    assert data["error"] != ""
    assert data["summary"] != ""


def test_sync_from_github_update_version_analyze_json(tmp_path: Path, monkeypatch, capsys):
    mod = _load_sync_module()
    excel_dir, conf_dir = _make_valid_excel_and_conf(tmp_path, data_version="80.4.0", client_ver="2.8.01")
    tmp_dir = tmp_path / "tmp"
    monkeypatch.setattr(mod, "EXCEL_DIR", excel_dir)
    monkeypatch.setattr(mod, "CONF_DIR", conf_dir)
    monkeypatch.setattr(mod, "TMP_DIR", tmp_dir)
    monkeypatch.setattr(mod, "BASELINE_PATH", tmp_dir / "gamedata_baseline.json")
    monkeypatch.setattr(mod, "DIFF_REPORT_PATH", tmp_dir / "gamedata_diff_report.md")

    def fake_run_from_github():
        (excel_dir / "data_version.txt").write_text("VersionControl:81.0.0\n", encoding="utf-8")
        _write_json(
            excel_dir / "character_table.json",
            {
                "char_002_amiya": {"name": "阿米娅", "rarity": "TIER_5", "isNotObtainable": False},
                "char_999_new": {"name": "测试新干员", "rarity": "TIER_6", "isNotObtainable": False},
            },
        )
        return 0, ""

    def fake_fetch_json(url: str, timeout: int = 20, quiet: bool = False):
        if url == mod.VERSION_ENDPOINTS["cn_android"]:
            return {"clientVersion": "2.9.01", "resVersion": "live-and-res"}
        if url == mod.VERSION_ENDPOINTS["cn_windows"]:
            return {"clientVersion": "2.9.01", "resVersion": "live-win-res"}
        if url == mod.VERSION_ENDPOINTS["cn_b_windows"]:
            return {"clientVersion": "2.9.01", "resVersion": "live-win-res"}
        if url == mod.VERSION_ENDPOINTS["cn_network"]:
            return {"content": json.dumps({"funcVer": "V071"})}
        return None

    monkeypatch.setattr(mod, "_run_from_github", fake_run_from_github)
    monkeypatch.setattr(mod, "fetch_json", fake_fetch_json)

    rc = mod.main(["--from-github", "--update-version", "--analyze", "--json"])
    captured = capsys.readouterr()

    assert rc == 0
    assert "[OK]" in captured.err
    data = json.loads(captured.out)
    assert data["ok"] is True
    assert data["action"] == "sync"
    assert data["excel_ready"] is True
    assert data["local_data_version_short"] == "81.0.0"
    assert data["local_windows"]["clientVersion"] == "2.9.01"
    assert data["live_windows"]["clientVersion"] == "2.9.01"
    assert data["client_version_changed"] is True
    assert isinstance(data["diff"], dict)
    assert "char_999_new" in data["diff"]["added_chars"]
    assert data["error"] == ""
