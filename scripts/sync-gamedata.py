# -*- coding: utf-8 -*-
"""Sync Arknights official gamedata (ak-server/res/excel/) and live version configs.

Keeps copyrighted Hypergryph excel tables out of git while letting users refresh
game data, check live official freshness, and analyze update diffs with one command.

Usage:
    python scripts/sync-gamedata.py --check
    python scripts/sync-gamedata.py --check --check-live
    python scripts/sync-gamedata.py --check --check-live --json
    python scripts/sync-gamedata.py --from-dir "D:\\path\\to\\excel" --analyze
    python scripts/sync-gamedata.py --from-github --update-version --analyze
    python scripts/sync-gamedata.py --from-github --update-version --analyze --json
    python scripts/sync-gamedata.py --update-version
    python scripts/sync-gamedata.py --analyze
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.parse
import urllib.request
from uuid import uuid4
import zipfile
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
SERVER_DIR = ROOT / "ak-server"
EXCEL_DIR = SERVER_DIR / "res" / "excel"
CONF_DIR = SERVER_DIR / "conf"
TMP_DIR = SERVER_DIR / "tmp"
BASELINE_PATH = TMP_DIR / "gamedata_baseline.json"
DIFF_REPORT_PATH = TMP_DIR / "gamedata_diff_report.md"

REQUIRED_TABLES = [
    "character_table.json",
    "skin_table.json",
    "skill_table.json",
    "stage_table.json",
    "activity_table.json",
    "roguelike_topic_table.json",
    "sandbox_perm_table.json",
    "crisis_v2_table.json",
    "climb_tower_table.json",
    "building_data.json",
    "item_table.json",
    "uniequip_table.json",
    "charword_table.json",
    "char_patch_table.json",
    "gamedata_const.json",
    "gacha_table.json",
    "shop_client_table.json",
    "zone_table.json",
    "chapter_table.json",
    "campaign_table.json",
    "medal_table.json",
    "retro_table.json",
    "story_review_table.json",
    "story_review_meta_table.json",
    "mission_table.json",
    "special_operator_table.json",
]

# Preferred order: string-enum JSON-only sparse clone / archive first.
# IMPORTANT: Do NOT use yuanyan3060/ArknightsGameResource directly because it
# serializes C# enums as integers (e.g. rarity=5, type=1, modeId=0), whereas
# ak-server / OpenBachelorS requires string enums ("TIER_6", "RELIC", "NORMAL").
GIT_SPARSE_SOURCES = [
    (
        "Kengxxiao/ArknightsGameData (sparse zh_CN/gamedata/excel)",
        "https://github.com/Kengxxiao/ArknightsGameData.git",
        "master",
        "zh_CN/gamedata/excel",
    ),
    (
        "pfyy/OpenBachelorS (sparse res/excel)",
        "https://github.com/pfyy/OpenBachelorS.git",
        "master",
        "res/excel",
    ),
]

GITHUB_ZIP_SOURCES = [
    (
        "Kengxxiao/ArknightsGameData (zip)",
        "https://github.com/Kengxxiao/ArknightsGameData/archive/refs/heads/master.zip",
        "zh_CN/gamedata/excel/",
    ),
    (
        "pfyy/OpenBachelorS (zip)",
        "https://github.com/pfyy/OpenBachelorS/archive/refs/heads/master.zip",
        "res/excel/",
    ),
]

VERSION_ENDPOINTS = {
    "cn_android": "https://ak-conf.hypergryph.com/config/prod/official/Android/version",
    "cn_windows": "https://ak-conf.hypergryph.com/config/prod/official/Windows/version",
    "cn_b_windows": "https://ak-conf.hypergryph.com/config/prod/b/Windows/version",
    "cn_network": "https://ak-conf.hypergryph.com/config/prod/official/network_config",
}

GITHUB_MIRRORS = {
    "Kengxxiao/ArknightsGameData": {
        "api_url": "https://api.github.com/repos/Kengxxiao/ArknightsGameData/commits?per_page=1",
        "git_url": "https://github.com/Kengxxiao/ArknightsGameData.git",
        "raw_data_version_url": "https://raw.githubusercontent.com/Kengxxiao/ArknightsGameData/master/zh_CN/gamedata/excel/data_version.txt",
    },
    "pfyy/OpenBachelorS": {
        "api_url": "https://api.github.com/repos/pfyy/OpenBachelorS/commits?per_page=1",
        "git_url": "https://github.com/pfyy/OpenBachelorS.git",
        "raw_data_version_url": "https://raw.githubusercontent.com/pfyy/OpenBachelorS/master/res/excel/data_version.txt",
    },
}

GITHUB_API_COMMITS = {label: info["api_url"] for label, info in GITHUB_MIRRORS.items()}

_HEX_SHA_RE = re.compile(r"^[0-9a-fA-F]{7,40}$")
_VERSION_CONTROL_RE = re.compile(r"VersionControl\s*:\s*([^\s|]+)")
_CHANGE_RE = re.compile(r"Change\s*:\s*(\d+)")
_JSON_MODE = False


def _log(msg: str) -> None:
    stream = sys.stderr if _JSON_MODE else sys.stdout
    print(msg, file=stream, flush=True)


def _ensure_utf8_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconf = getattr(stream, "reconfigure", None)
        if callable(reconf):
            try:
                reconf(encoding="utf-8", errors="replace")
            except Exception:
                pass


def extract_short_data_version(raw: str) -> str:
    text = (raw or "").strip()
    if not text or text.lower() == "unknown":
        return ""
    m = _VERSION_CONTROL_RE.search(text)
    if m:
        return m.group(1).strip()
    m2 = _CHANGE_RE.search(text)
    if m2:
        return f"r{m2.group(1)}"
    return text


def _empty_android_version() -> dict[str, str]:
    return {"clientVersion": "", "resVersion": "", "funcVer": ""}


def _empty_windows_version() -> dict[str, str]:
    return {"clientVersion": "", "resVersion": ""}


def _read_local_versions(conf_dir: Path | None = None) -> tuple[dict[str, str], dict[str, str]]:
    cdir = conf_dir or CONF_DIR
    la_raw = _read_json_safe(cdir / "version.json")
    lw_raw = _read_json_safe(cdir / "version_windows.json")
    la_ver = la_raw.get("version") if isinstance(la_raw.get("version"), dict) else {}
    lw_ver = lw_raw.get("version") if isinstance(lw_raw.get("version"), dict) else {}
    local_android = {
        "clientVersion": str(la_ver.get("clientVersion") or ""),
        "resVersion": str(la_ver.get("resVersion") or ""),
        "funcVer": str(la_raw.get("funcVer") or ""),
    }
    local_windows = {
        "clientVersion": str(lw_ver.get("clientVersion") or ""),
        "resVersion": str(lw_ver.get("resVersion") or ""),
    }
    return local_android, local_windows


def _get_github_token() -> str | None:
    for env_key in ("GITHUB_TOKEN", "GH_TOKEN"):
        val = (os.environ.get(env_key) or "").strip()
        if val:
            return val
    gh_exe = shutil.which("gh")
    if gh_exe:
        try:
            proc = subprocess.run(
                [gh_exe, "auth", "token"],
                capture_output=True,
                text=True,
                timeout=3,
            )
            if proc.returncode == 0:
                tok = (proc.stdout or "").strip()
                if tok:
                    return tok
        except Exception:
            pass
    return None


def build_request_headers(
    url: str,
    token: str | None = None,
    *,
    use_env_token: bool = True,
) -> dict[str, str]:
    headers = {"User-Agent": "ArknightsCS/1.0"}
    host = urllib.parse.urlparse(url).netloc.lower()
    if host == "api.github.com":
        headers["Accept"] = "application/vnd.github+json"
        resolved = token if token is not None else (_get_github_token() if use_env_token else None)
        if resolved:
            headers["Authorization"] = f"Bearer {resolved}"
    return headers


def parse_git_ls_remote_head(stdout: str) -> str | None:
    for line in (stdout or "").splitlines():
        line = line.strip()
        if not line:
            continue
        sha = line.split()[0]
        if _HEX_SHA_RE.match(sha):
            return sha[:7]
    return None


def _git_ls_remote_head(git_url: str, timeout: int = 12) -> str | None:
    git_exe = shutil.which("git")
    if not git_exe:
        return None
    try:
        proc = subprocess.run(
            [git_exe, "ls-remote", git_url, "HEAD"],
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        if proc.returncode != 0:
            return None
        return parse_git_ls_remote_head(proc.stdout)
    except Exception:
        return None


def fetch_text(url: str, timeout: int = 12, quiet: bool = False) -> str | None:
    try:
        req = urllib.request.Request(url, headers=build_request_headers(url))
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read().decode("utf-8", errors="replace")
    except Exception as exc:
        if not quiet:
            _log(f"[warn] failed to fetch {url}: {exc}")
        return None


def fetch_json(url: str, timeout: int = 20, quiet: bool = False) -> Any | None:
    try:
        req = urllib.request.Request(url, headers=build_request_headers(url))
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        if not quiet:
            _log(f"[warn] failed to fetch {url}: {exc}")
        return None


def _read_json_safe(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def _read_json_strict(path: Path, *, require_dict: bool = False) -> Any:
    if not path.is_file():
        raise ValueError(f"missing file: {path.name}")
    if path.stat().st_size == 0:
        raise ValueError(f"empty JSON file: {path.name}")
    try:
        raw = path.read_text(encoding="utf-8-sig")
    except Exception as exc:
        raise ValueError(f"failed to read {path.name}: {exc}") from exc
    if not raw.strip():
        raise ValueError(f"blank JSON file: {path.name}")
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ValueError(f"malformed JSON in {path.name}: {exc}") from exc
    if require_dict and not isinstance(data, dict):
        raise ValueError(f"expected JSON object in {path.name}, got {type(data).__name__}")
    return data


def _atomic_write_json_file(path: Path, obj: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.parent / f".{path.name}.{os.getpid()}_{uuid4().hex[:6]}.tmp"
    try:
        tmp_path.write_text(json.dumps(obj, ensure_ascii=False, indent=4), encoding="utf-8")
        os.replace(tmp_path, path)
    except Exception:
        tmp_path.unlink(missing_ok=True)
        raise


def _read_data_version(excel_dir: Path) -> str:
    vt = excel_dir / "data_version.txt"
    if not vt.is_file():
        return "unknown"
    return vt.read_text(encoding="utf-8", errors="ignore").strip().replace("\r\n", "\n").replace("\n", " | ")


def validate_excel_dir(excel_dir: Path) -> tuple[bool, list[str], int]:
    errors: list[str] = []
    if not excel_dir.is_dir():
        return False, [f"excel directory missing: {excel_dir}"], 0

    missing = [name for name in REQUIRED_TABLES if not (excel_dir / name).is_file()]
    total_json = len(list(excel_dir.rglob("*.json")))
    if missing:
        errors.append(f"missing {len(missing)} required tables in {excel_dir}: {', '.join(missing[:10])}")
        return False, errors, total_json

    parsed_tables: dict[str, Any] = {}
    for name in REQUIRED_TABLES:
        fpath = excel_dir / name
        try:
            data = _read_json_strict(fpath, require_dict=False)
        except ValueError as exc:
            errors.append(str(exc))
            continue
        if not isinstance(data, (dict, list)) or len(data) == 0:
            errors.append(f"required table {name} must be a non-empty JSON object/array")
            continue
        parsed_tables[name] = data

    if errors:
        return False, errors, total_json

    # Strict schema & sample guard: reject empty/malformed/integer-enum dumps
    ct = parsed_tables.get("character_table.json")
    if not isinstance(ct, dict) or not ct:
        errors.append("character_table.json must be a non-empty JSON object")
    else:
        sample_char = ct.get("char_002_amiya") or next(
            (v for k, v in ct.items() if str(k).startswith("char_") and isinstance(v, dict)),
            None,
        )
        if not isinstance(sample_char, dict):
            errors.append("character_table.json lacks any valid char_* operator sample")
        elif not isinstance(sample_char.get("rarity"), str):
            errors.append(
                f"incompatible enum schema in character_table.json: rarity={sample_char.get('rarity')!r} "
                f"(expected string like 'TIER_6'; use pfyy/OpenBachelorS or Kengxxiao/ArknightsGameData)"
            )

    rl = parsed_tables.get("roguelike_topic_table.json")
    if not isinstance(rl, dict):
        errors.append("roguelike_topic_table.json must be a JSON object")
    else:
        details = rl.get("details")
        if not isinstance(details, dict) or not details:
            errors.append("roguelike_topic_table.json missing non-empty 'details' object")
        else:
            sample_theme = details.get("rogue_1") or next(
                (v for v in details.values() if isinstance(v, dict)),
                None,
            )
            if not isinstance(sample_theme, dict):
                errors.append("roguelike_topic_table.json lacks any valid roguelike theme sample")
            else:
                items = sample_theme.get("items")
                if not isinstance(items, dict) or not items:
                    errors.append("roguelike_topic_table.json theme missing non-empty 'items'")
                else:
                    sample_item = next((v for v in items.values() if isinstance(v, dict)), None)
                    if not isinstance(sample_item, dict):
                        errors.append("roguelike_topic_table.json theme lacks any valid item sample")
                    elif not isinstance(sample_item.get("type"), str):
                        errors.append(
                            f"incompatible enum schema in roguelike_topic_table.json: item.type={sample_item.get('type')!r} "
                            f"(expected string like 'HP'/'RELIC')"
                        )
                init_list = sample_theme.get("init")
                if not isinstance(init_list, list) or not init_list or not isinstance(init_list[0], dict):
                    errors.append("roguelike_topic_table.json theme missing valid 'init' sample list")
                elif not isinstance(init_list[0].get("modeId"), str):
                    errors.append(
                        f"incompatible enum schema in roguelike_topic_table.json: init[0].modeId={init_list[0].get('modeId')!r} "
                        f"(expected string like 'NORMAL')"
                    )

    return len(errors) == 0, errors, total_json


def _run_check(excel_dir: Path | None = None) -> tuple[int, dict[str, Any]]:
    target_dir = excel_dir or EXCEL_DIR
    info: dict[str, Any] = {
        "excel_ready": False,
        "excel_count": 0,
        "local_data_version": "unknown",
        "local_data_version_short": "",
        "error": "",
    }
    if not target_dir.is_dir():
        err = f"excel directory missing: {target_dir}"
        _log(f"[FAIL] {err}")
        _log("Run: python scripts/sync-gamedata.py --from-github  (or --from-dir <path>)")
        info["error"] = err
        return 1, info

    ok, errors, total_json = validate_excel_dir(target_dir)
    info["excel_count"] = total_json
    if not ok:
        for err in errors[:10]:
            _log(f"[FAIL] {err}")
        info["error"] = "; ".join(errors[:5])
        return 1, info

    ver_info = _read_data_version(target_dir)
    info["excel_ready"] = True
    info["local_data_version"] = ver_info
    info["local_data_version_short"] = extract_short_data_version(ver_info)
    _log(f"[OK] ak-server/res/excel ready ({total_json} JSON tables, required {len(REQUIRED_TABLES)}/{len(REQUIRED_TABLES)}, string-enum schema verified)")
    _log(f"[OK] data_version: {ver_info}")
    for fname in ("version.json", "version_windows.json"):
        vp = CONF_DIR / fname
        if vp.is_file():
            try:
                data = _read_json_strict(vp, require_dict=True)
            except ValueError as exc:
                err = f"conf/{fname}: {exc}"
                _log(f"[FAIL] {err}")
                info["error"] = err
                return 1, info
            v = data.get("version", {})
            extra = f" funcVer={data.get('funcVer')}" if "funcVer" in data else ""
            _log(f"[OK] conf/{fname}: clientVersion={v.get('clientVersion')} resVersion={v.get('resVersion')}{extra}")
    return 0, info


def cmd_check(excel_dir: Path | None = None) -> int:
    rc, _ = _run_check(excel_dir)
    return rc


def _run_check_live() -> tuple[int, dict[str, Any]]:
    _log("==> Checking live Hypergryph endpoints & community gamedata mirrors...")
    local_android_cfg = _read_json_safe(CONF_DIR / "version.json")
    local_win_cfg = _read_json_safe(CONF_DIR / "version_windows.json")
    la_ver = local_android_cfg.get("version") or {}
    lw_ver = local_win_cfg.get("version") or {}

    live_android_raw = fetch_json(VERSION_ENDPOINTS["cn_android"], timeout=12)
    live_win_raw = fetch_json(VERSION_ENDPOINTS["cn_windows"], timeout=12)
    live_b_win_raw = fetch_json(VERSION_ENDPOINTS["cn_b_windows"], timeout=12)
    live_net = fetch_json(VERSION_ENDPOINTS["cn_network"], timeout=12)

    live_func_ver = None
    if isinstance(live_net, dict) and isinstance(live_net.get("content"), str):
        try:
            nc = json.loads(live_net["content"])
            live_func_ver = nc.get("funcVer") or (max(nc.get("configs", {}).keys()) if nc.get("configs") else None)
        except Exception:
            pass

    live_android = _empty_android_version()
    live_windows = _empty_windows_version()
    live_b_windows = _empty_windows_version()

    version_stale = False
    client_version_changed = False
    any_endpoint_ok = False

    if isinstance(live_android_raw, dict):
        any_endpoint_ok = True
        live_android["clientVersion"] = str(live_android_raw.get("clientVersion") or "")
        live_android["resVersion"] = str(live_android_raw.get("resVersion") or "")
        match = (
            la_ver.get("clientVersion") == live_android_raw.get("clientVersion")
            and la_ver.get("resVersion") == live_android_raw.get("resVersion")
        )
        if not match:
            version_stale = True
        if live_android["clientVersion"] and la_ver.get("clientVersion") and live_android["clientVersion"] != la_ver.get("clientVersion"):
            client_version_changed = True
        _log(
            f"[{'OK' if match else 'STALE'}] Android official: "
            f"local=({la_ver.get('clientVersion')}, {la_ver.get('resVersion')}) vs "
            f"live=({live_android_raw.get('clientVersion')}, {live_android_raw.get('resVersion')})"
        )
    if isinstance(live_win_raw, dict):
        any_endpoint_ok = True
        live_windows["clientVersion"] = str(live_win_raw.get("clientVersion") or "")
        live_windows["resVersion"] = str(live_win_raw.get("resVersion") or "")
        match = (
            lw_ver.get("clientVersion") == live_win_raw.get("clientVersion")
            and lw_ver.get("resVersion") == live_win_raw.get("resVersion")
        )
        if not match:
            version_stale = True
        if live_windows["clientVersion"] and lw_ver.get("clientVersion") and live_windows["clientVersion"] != lw_ver.get("clientVersion"):
            client_version_changed = True
        _log(
            f"[{'OK' if match else 'STALE'}] Windows official: "
            f"local=({lw_ver.get('clientVersion')}, {lw_ver.get('resVersion')}) vs "
            f"live=({live_win_raw.get('clientVersion')}, {live_win_raw.get('resVersion')})"
        )
    if isinstance(live_b_win_raw, dict):
        any_endpoint_ok = True
        live_b_windows["clientVersion"] = str(live_b_win_raw.get("clientVersion") or "")
        live_b_windows["resVersion"] = str(live_b_win_raw.get("resVersion") or "")
        b_match_off = isinstance(live_win_raw, dict) and (live_b_win_raw.get("resVersion") == live_win_raw.get("resVersion"))
        _log(
            f"[{'OK' if b_match_off else 'DIFF'}] Windows Bilibili: "
            f"live=({live_b_win_raw.get('clientVersion')}, {live_b_win_raw.get('resVersion')})"
            f" ({'same as official' if b_match_off else 'differs from official'})"
        )
    if live_func_ver:
        any_endpoint_ok = True
        live_android["funcVer"] = str(live_func_ver)
        match = local_android_cfg.get("funcVer") == live_func_ver
        if not match:
            version_stale = True
        _log(
            f"[{'OK' if match else 'STALE'}] funcVer: local={local_android_cfg.get('funcVer')} vs live={live_func_ver}"
        )

    local_data_ver = _read_data_version(EXCEL_DIR)
    excel_stale = False
    mirrors: list[dict[str, Any]] = []
    any_mirror_ok = False
    for label, info in GITHUB_MIRRORS.items():
        data = fetch_json(info["api_url"], timeout=12, quiet=True)
        mirror_dv_raw = fetch_text(info["raw_data_version_url"], timeout=10, quiet=True)
        mirror_dv = (
            mirror_dv_raw.strip().replace("\r\n", "\n").replace("\n", " | ")
            if mirror_dv_raw and mirror_dv_raw.strip()
            else ""
        )
        differs = bool(mirror_dv and local_data_ver != "unknown" and mirror_dv != local_data_ver)
        if differs:
            excel_stale = True
        dv_label = mirror_dv or "unknown"
        sha = ""
        dt = ""
        if isinstance(data, list) and data:
            c = data[0]
            sha = str(c.get("sha") or "")[:7]
            dt = str((c.get("commit") or {}).get("committer", {}).get("date") or "")
            msg = str((c.get("commit") or {}).get("message") or "").splitlines()[0]
            _log(f"[MIRROR] {label}: {sha} ({dt}) {msg} | data_version={dv_label}")
        else:
            fallback_sha = _git_ls_remote_head(info["git_url"]) or ""
            sha = fallback_sha
            _log(
                f"[MIRROR] {label}: {fallback_sha or '?'} "
                f"(via git ls-remote; set GITHUB_TOKEN for commit metadata) | data_version={dv_label}"
            )
        if sha or mirror_dv:
            any_mirror_ok = True
        mirrors.append(
            {
                "name": label,
                "sha": sha,
                "date": dt,
                "data_version": mirror_dv,
                "data_version_short": extract_short_data_version(mirror_dv),
                "differs": differs,
            }
        )

    stale = version_stale or excel_stale
    if excel_stale:
        _log(
            "[STALE] local res/excel data_version differs from upstream mirror "
            "(run --from-github --analyze to update)"
        )

    _log(f"[SUMMARY] local_data_version={local_data_ver} stale={stale}")

    result: dict[str, Any] = {
        "live_android": live_android,
        "live_windows": live_windows,
        "live_b_windows": live_b_windows,
        "mirrors": mirrors,
        "stale": stale,
        "version_stale": version_stale,
        "excel_stale": excel_stale,
        "client_version_changed": client_version_changed,
        "error": "",
    }
    if not any_endpoint_ok and not any_mirror_ok:
        err = "无法连接官服版本接口及社区镜像，请检查网络连接"
        _log(f"[FAIL] {err}")
        result["error"] = err
        return 1, result
    return 0, result


def cmd_check_live() -> int:
    rc, _ = _run_check_live()
    return rc


def _copy_excel_tree(src_dir: Path, dst_dir: Path | None = None) -> int:
    target_dir = dst_dir or EXCEL_DIR
    target_dir.mkdir(parents=True, exist_ok=True)
    copied = 0
    for item in src_dir.rglob("*"):
        if not item.is_file():
            continue
        rel = item.relative_to(src_dir)
        dst = target_dir / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(item, dst)
        copied += 1
    return copied


def _make_excel_stage_dir() -> Path:
    EXCEL_DIR.parent.mkdir(parents=True, exist_ok=True)
    stage_dir = EXCEL_DIR.parent / f".excel_stage_{os.getpid()}_{uuid4().hex[:6]}"
    stage_dir.mkdir(parents=True, exist_ok=False)
    return stage_dir


def _validate_and_commit_excel_stage(stage_dir: Path) -> tuple[bool, str]:
    ok, errors, _ = validate_excel_dir(stage_dir)
    if not ok:
        return False, "; ".join(errors[:5])

    backup_dir = EXCEL_DIR.parent / f".excel_old_{os.getpid()}_{uuid4().hex[:6]}"
    moved_old = False
    try:
        if EXCEL_DIR.exists():
            EXCEL_DIR.rename(backup_dir)
            moved_old = True
        stage_dir.rename(EXCEL_DIR)
    except Exception as exc:
        if moved_old and backup_dir.exists() and not EXCEL_DIR.exists():
            try:
                backup_dir.rename(EXCEL_DIR)
            except Exception:
                pass
        return False, f"atomic directory swap failed: {exc}"
    else:
        if moved_old and backup_dir.exists():
            shutil.rmtree(backup_dir, ignore_errors=True)
        return True, ""


def _run_from_dir(src_dir: Path) -> tuple[int, str]:
    candidates = [
        src_dir,
        src_dir / "excel",
        src_dir / "gamedata" / "excel",
        src_dir / "zh_CN" / "gamedata" / "excel",
        src_dir / "res" / "excel",
    ]
    resolved = next((p for p in candidates if (p / "character_table.json").is_file()), None)
    if resolved is None:
        err = f"could not find character_table.json under {src_dir}"
        _log(f"[FAIL] {err}")
        return 1, err

    stage_dir = _make_excel_stage_dir()
    try:
        copied = _copy_excel_tree(resolved, stage_dir)
        ok, err = _validate_and_commit_excel_stage(stage_dir)
        if not ok:
            full_err = f"staged gamedata from {resolved} rejected (existing {EXCEL_DIR} preserved): {err}"
            _log(f"[FAIL] {full_err}")
            return 1, full_err
        _log(f"[OK] atomically synced {copied} files from {resolved} -> {EXCEL_DIR}")
        rc, check_info = _run_check()
        return rc, check_info.get("error", "")
    finally:
        if stage_dir.exists():
            shutil.rmtree(stage_dir, ignore_errors=True)


def cmd_from_dir(src_dir: Path) -> int:
    rc, _ = _run_from_dir(src_dir)
    return rc


def _try_git_sparse_clone(label: str, repo_url: str, branch: str, sub_path: str) -> tuple[bool, str]:
    git_exe = shutil.which("git")
    if not git_exe:
        return False, "git not found"
    _log(f"==> Trying sparse clone from {label}...")
    stage_dir: Path | None = None
    with tempfile.TemporaryDirectory(prefix="akcs_gd_") as td:
        clone_dir = Path(td) / "repo"
        try:
            r1 = subprocess.run(
                [git_exe, "clone", "--depth", "1", "--filter=blob:none", "--sparse", "--branch", branch, repo_url, str(clone_dir)],
                capture_output=True,
                text=True,
                timeout=180,
            )
            if r1.returncode != 0:
                return False, (r1.stderr or r1.stdout).strip()[:240]
            r2 = subprocess.run(
                [git_exe, "-C", str(clone_dir), "sparse-checkout", "set", "--no-cone", f"/{sub_path}/**"],
                capture_output=True,
                text=True,
                timeout=120,
            )
            if r2.returncode != 0:
                return False, (r2.stderr or r2.stdout).strip()[:240]
            src_excel = clone_dir / sub_path
            if not (src_excel / "character_table.json").is_file():
                # Retry standard cone sparse-checkout
                r2b = subprocess.run(
                    [git_exe, "-C", str(clone_dir), "sparse-checkout", "set", sub_path],
                    capture_output=True,
                    text=True,
                    timeout=120,
                )
                if r2b.returncode != 0 or not (src_excel / "character_table.json").is_file():
                    return False, f"sparse checkout missing {sub_path}/character_table.json"
            stage_dir = _make_excel_stage_dir()
            copied = _copy_excel_tree(src_excel, stage_dir)
            if copied < len(REQUIRED_TABLES):
                return False, f"only {copied} files staged"
            ok, err = _validate_and_commit_excel_stage(stage_dir)
            if not ok:
                return False, f"staging validation failed: {err}"
            _log(f"[OK] atomically synced {copied} files via sparse clone from {label} -> {EXCEL_DIR}")
            return True, ""
        except Exception as exc:
            return False, str(exc)
        finally:
            if stage_dir is not None and stage_dir.exists():
                shutil.rmtree(stage_dir, ignore_errors=True)


def _try_streamed_zip(label: str, url: str, sub_prefix: str) -> tuple[bool, str]:
    _log(f"==> Downloading gamedata archive from {label} (streamed to disk)...")
    tmp_zip_path: Path | None = None
    stage_dir: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(prefix="akcs_gd_", suffix=".zip", delete=False) as tf:
            tmp_zip_path = Path(tf.name)
            req = urllib.request.Request(url, headers={"User-Agent": "ArknightsCS/1.0"})
            with urllib.request.urlopen(req, timeout=180) as resp:
                shutil.copyfileobj(resp, tf, length=1024 * 1024)
        stage_dir = _make_excel_stage_dir()
        extracted = 0
        with zipfile.ZipFile(tmp_zip_path) as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                norm = info.filename.replace("\\", "/")
                idx = norm.find(sub_prefix)
                if idx == -1:
                    continue
                rel = norm[idx + len(sub_prefix) :]
                if not rel or ".." in Path(rel).parts:
                    continue
                dst = stage_dir / rel
                dst.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info) as src_f, open(dst, "wb") as dst_f:
                    shutil.copyfileobj(src_f, dst_f)
                extracted += 1
        if extracted < len(REQUIRED_TABLES):
            return False, f"archive contained only {extracted} matching files"
        ok, err = _validate_and_commit_excel_stage(stage_dir)
        if not ok:
            return False, f"staging validation failed: {err}"
        _log(f"[OK] atomically extracted {extracted} files from {label} -> {EXCEL_DIR}")
        return True, ""
    except Exception as exc:
        return False, str(exc)
    finally:
        if tmp_zip_path is not None:
            tmp_zip_path.unlink(missing_ok=True)
        if stage_dir is not None and stage_dir.exists():
            shutil.rmtree(stage_dir, ignore_errors=True)


def _run_from_github() -> tuple[int, str]:
    last_err = None
    for label, repo_url, branch, sub_path in GIT_SPARSE_SOURCES:
        ok, err = _try_git_sparse_clone(label, repo_url, branch, sub_path)
        if ok:
            rc, check_info = _run_check()
            return rc, check_info.get("error", "")
        last_err = err
        _log(f"[warn] {label} failed: {err}")

    for label, url, sub_prefix in GITHUB_ZIP_SOURCES:
        ok, err = _try_streamed_zip(label, url, sub_prefix)
        if ok:
            rc, check_info = _run_check()
            return rc, check_info.get("error", "")
        last_err = err
        _log(f"[warn] {label} failed: {err}")

    err = f"all GitHub sources failed ({last_err})"
    _log(f"[FAIL] {err}")
    return 1, err


def cmd_from_github() -> int:
    rc, _ = _run_from_github()
    return rc


def _run_update_version() -> tuple[int, dict[str, Any]]:
    changed = 0
    prev_android, prev_windows = _read_local_versions(CONF_DIR)
    android_ver = fetch_json(VERSION_ENDPOINTS["cn_android"])
    net_cfg = fetch_json(VERSION_ENDPOINTS["cn_network"])
    win_ver = fetch_json(VERSION_ENDPOINTS["cn_windows"])
    b_win_ver = fetch_json(VERSION_ENDPOINTS["cn_b_windows"])

    live_android = _empty_android_version()
    live_windows = _empty_windows_version()
    live_b_windows = _empty_windows_version()
    if isinstance(android_ver, dict):
        live_android["clientVersion"] = str(android_ver.get("clientVersion") or "")
        live_android["resVersion"] = str(android_ver.get("resVersion") or "")
    if isinstance(win_ver, dict):
        live_windows["clientVersion"] = str(win_ver.get("clientVersion") or "")
        live_windows["resVersion"] = str(win_ver.get("resVersion") or "")
    if isinstance(b_win_ver, dict):
        live_b_windows["clientVersion"] = str(b_win_ver.get("clientVersion") or "")
        live_b_windows["resVersion"] = str(b_win_ver.get("resVersion") or "")

    info: dict[str, Any] = {
        "live_android": live_android,
        "live_windows": live_windows,
        "live_b_windows": live_b_windows,
        "client_version_changed": False,
        "error": "",
    }

    v_path = CONF_DIR / "version.json"
    if v_path.is_file():
        try:
            v_obj = _read_json_strict(v_path, require_dict=True)
        except ValueError as exc:
            err = f"refusing to overwrite corrupt {v_path}: {exc}"
            _log(f"[FAIL] {err}")
            info["error"] = err
            return 1, info
        v_changed = False
        if (
            isinstance(android_ver, dict)
            and android_ver.get("resVersion")
            and android_ver.get("clientVersion")
        ):
            v_obj["version"] = android_ver
            v_changed = True
            changed += 1
        if isinstance(net_cfg, dict) and isinstance(net_cfg.get("content"), str):
            try:
                content = json.loads(net_cfg["content"])
            except json.JSONDecodeError as exc:
                _log(f"[warn] malformed network_config content: {exc}")
                content = None
            if isinstance(content, dict):
                configs = content.get("configs") or {}
                if content.get("funcVer"):
                    v_obj["funcVer"] = content["funcVer"]
                    live_android["funcVer"] = str(content["funcVer"])
                    v_changed = True
                    changed += 1
                elif isinstance(configs, dict) and configs:
                    fv = max(configs.keys())
                    v_obj["funcVer"] = fv
                    live_android["funcVer"] = str(fv)
                    v_changed = True
                    changed += 1
        if v_changed:
            _atomic_write_json_file(v_path, v_obj)
            _log(f"[OK] updated {v_path}: {v_obj.get('version')} funcVer={v_obj.get('funcVer')}")

    vw_path = CONF_DIR / "version_windows.json"
    if vw_path.is_file():
        try:
            vw_obj = _read_json_strict(vw_path, require_dict=True)
        except ValueError as exc:
            err = f"refusing to overwrite corrupt {vw_path}: {exc}"
            _log(f"[FAIL] {err}")
            info["error"] = err
            return 1, info
        if (
            isinstance(win_ver, dict)
            and win_ver.get("resVersion")
            and win_ver.get("clientVersion")
        ):
            vw_obj["version"] = win_ver
            _atomic_write_json_file(vw_path, vw_obj)
            changed += 1
            _log(f"[OK] updated {vw_path}: {vw_obj.get('version')}")

    if isinstance(b_win_ver, dict) and isinstance(win_ver, dict):
        same = b_win_ver.get("resVersion") == win_ver.get("resVersion")
        _log(f"[INFO] Bilibili Windows resVersion={b_win_ver.get('resVersion')} ({'matches official' if same else 'differs from official'})")

    if (
        (prev_android["clientVersion"] and live_android["clientVersion"] and prev_android["clientVersion"] != live_android["clientVersion"])
        or (prev_windows["clientVersion"] and live_windows["clientVersion"] and prev_windows["clientVersion"] != live_windows["clientVersion"])
    ):
        info["client_version_changed"] = True

    if changed == 0:
        err = "no version files updated (offline or endpoint unreachable)"
        _log(f"[warn] {err}")
        info["error"] = err
        return 1, info
    return 0, info


def cmd_update_version() -> int:
    rc, _ = _run_update_version()
    return rc


# ---------------------------------------------------------------------------
# Snapshot & Diff Analyzer (--analyze)
# ---------------------------------------------------------------------------


def build_gamedata_snapshot(excel_dir: Path, conf_dir: Path) -> dict[str, Any]:
    v_android = _read_json_safe(conf_dir / "version.json")
    v_win = _read_json_safe(conf_dir / "version_windows.json")

    ct = _read_json_safe(excel_dir / "character_table.json")
    chars: dict[str, str] = {}
    special_ops: dict[str, str] = {}
    for cid, cdef in ct.items():
        if not cid.startswith("char_") or not isinstance(cdef, dict):
            continue
        name = str(cdef.get("name") or cid)
        chars[cid] = name
        if cdef.get("isNotObtainable"):
            special_ops[cid] = name

    st = _read_json_safe(excel_dir / "skin_table.json")
    skins = sorted((st.get("charSkins") or {}).keys())
    buildin_evolve = st.get("buildinEvolveMap") or {}
    missing_e2_special = [
        cid for cid in sorted(special_ops.keys())
        if "2" not in (buildin_evolve.get(cid) or {}) and len((ct.get(cid) or {}).get("phases") or []) >= 3
    ]

    ut = _read_json_safe(excel_dir / "uniequip_table.json")
    equips = sorted((ut.get("equipDict") or {}).keys())

    stg = _read_json_safe(excel_dir / "stage_table.json")
    stages = sorted((stg.get("stages") or {}).keys())

    act = _read_json_safe(excel_dir / "activity_table.json")
    activities = sorted((act.get("basicInfo") or {}).keys())

    cpt = _read_json_safe(excel_dir / "char_patch_table.json")
    patch_tmpls: dict[str, list[str]] = {}
    for base_cid, info in (cpt.get("infos") or {}).items():
        if isinstance(info, dict):
            patch_tmpls[str(base_cid)] = sorted(str(x) for x in (info.get("tmplIds") or []))

    rl = _read_json_safe(excel_dir / "roguelike_topic_table.json")
    rl_themes: dict[str, int] = {}
    for tid, tdef in (rl.get("details") or {}).items():
        if isinstance(tdef, dict):
            items = tdef.get("items") or {}
            relic_cnt = sum(1 for v in items.values() if isinstance(v, dict) and v.get("type") == "RELIC")
            rl_themes[str(tid)] = relic_cnt

    cr = _read_json_safe(excel_dir / "crisis_v2_table.json")
    tw = _read_json_safe(excel_dir / "climb_tower_table.json")
    missing_tables = [name for name in REQUIRED_TABLES if not (excel_dir / name).is_file()]

    return {
        "captured_at": datetime.now(timezone.utc).isoformat(),
        "data_version": _read_data_version(excel_dir),
        "android_version": v_android.get("version") or {},
        "windows_version": v_win.get("version") or {},
        "func_ver": v_android.get("funcVer"),
        "crisis_v2_season": v_android.get("crisis_v2_season"),
        "tower_season": v_android.get("tower_season"),
        "chars": chars,
        "special_ops": special_ops,
        "missing_e2_special_ops": missing_e2_special,
        "skins": skins,
        "equips": equips,
        "stages": stages,
        "activities": activities,
        "patch_tmpls": patch_tmpls,
        "rlv2_themes": rl_themes,
        "crisis_v2_seasons_available": sorted((cr.get("seasonList") or {}).keys()) if isinstance(cr.get("seasonList"), dict) else [],
        "tower_seasons_available": sorted((tw.get("seasonInfos") or {}).keys()) if isinstance(tw.get("seasonInfos"), dict) else [],
        "missing_required_tables": missing_tables,
    }


def diff_gamedata_snapshots(old_snap: dict[str, Any], new_snap: dict[str, Any]) -> dict[str, Any]:
    old_chars = old_snap.get("chars") or {}
    new_chars = new_snap.get("chars") or {}
    old_spec = old_snap.get("special_ops") or {}
    new_spec = new_snap.get("special_ops") or {}
    old_skins = set(old_snap.get("skins") or [])
    new_skins = set(new_snap.get("skins") or [])
    old_equips = set(old_snap.get("equips") or [])
    new_equips = set(new_snap.get("equips") or [])
    old_stages = set(old_snap.get("stages") or [])
    new_stages = set(new_snap.get("stages") or [])
    old_acts = set(old_snap.get("activities") or [])
    new_acts = set(new_snap.get("activities") or [])
    old_rl = old_snap.get("rlv2_themes") or {}
    new_rl = new_snap.get("rlv2_themes") or {}

    rl_deltas: dict[str, int] = {}
    for tid, cnt in new_rl.items():
        if tid in old_rl and int(cnt) != int(old_rl[tid]):
            rl_deltas[tid] = int(cnt) - int(old_rl[tid])

    version_changed = (
        old_snap.get("android_version") != new_snap.get("android_version")
        or old_snap.get("windows_version") != new_snap.get("windows_version")
        or old_snap.get("func_ver") != new_snap.get("func_ver")
        or old_snap.get("data_version") != new_snap.get("data_version")
    )
    client_changed = (
        (old_snap.get("android_version") or {}).get("clientVersion")
        != (new_snap.get("android_version") or {}).get("clientVersion")
        or (old_snap.get("windows_version") or {}).get("clientVersion")
        != (new_snap.get("windows_version") or {}).get("clientVersion")
    )

    return {
        "old_data_version": old_snap.get("data_version"),
        "new_data_version": new_snap.get("data_version"),
        "old_android_version": old_snap.get("android_version"),
        "new_android_version": new_snap.get("android_version"),
        "old_windows_version": old_snap.get("windows_version"),
        "new_windows_version": new_snap.get("windows_version"),
        "old_func_ver": old_snap.get("func_ver"),
        "new_func_ver": new_snap.get("func_ver"),
        "version_changed": version_changed,
        "client_version_changed": client_changed,
        "added_chars": {k: new_chars[k] for k in sorted(set(new_chars) - set(old_chars))},
        "removed_chars": {k: old_chars[k] for k in sorted(set(old_chars) - set(new_chars))},
        "added_special_ops": {k: new_spec[k] for k in sorted(set(new_spec) - set(old_spec))},
        "added_skins": sorted(new_skins - old_skins),
        "added_equips": sorted(new_equips - old_equips),
        "added_stages_count": len(new_stages - old_stages),
        "added_activities": sorted(new_acts - old_acts),
        "added_rlv2_themes": sorted(set(new_rl) - set(old_rl)),
        "rlv2_relic_deltas": rl_deltas,
        "patch_tmpls_changed": old_snap.get("patch_tmpls") != new_snap.get("patch_tmpls"),
        "missing_e2_special_ops": new_snap.get("missing_e2_special_ops") or [],
        "missing_required_tables": new_snap.get("missing_required_tables") or [],
    }


def render_diff_markdown(diff: dict[str, Any]) -> str:
    lines = [
        "# ArknightsCS 数据表变更差异分析报告",
        "",
        f"- **生成时间**: {datetime.now(timezone.utc).isoformat()}",
        f"- **data_version**: `{diff.get('old_data_version')}` → `{diff.get('new_data_version')}`",
        f"- **Android 版本**: `{diff.get('old_android_version')}` → `{diff.get('new_android_version')}`",
        f"- **Windows 版本**: `{diff.get('old_windows_version')}` → `{diff.get('new_windows_version')}`",
        f"- **funcVer**: `{diff.get('old_func_ver')}` → `{diff.get('new_func_ver')}`",
        f"- **客户端大版本变更 (需复查 DLL/IL2CPP 符号)**: {'⚠️ 是' if diff.get('client_version_changed') else '否'}",
        "",
        "## 关键审计面摘要",
        "",
        f"- 新增常规/特殊干员: **{len(diff.get('added_chars') or {})}** 名",
        f"- 新增 `isNotObtainable` 特殊干员: **{len(diff.get('added_special_ops') or {})}** 名",
        f"- 新增皮肤: **{len(diff.get('added_skins') or [])}** 款",
        f"- 新增模组 (`uniequip`): **{len(diff.get('added_equips') or [])}** 个",
        f"- 新增关卡: **{diff.get('added_stages_count', 0)}** 关",
        f"- 新增活动: **{len(diff.get('added_activities') or [])}** 个",
        f"- 新增肉鸽主题: **{diff.get('added_rlv2_themes') or []}**",
        f"- 现有肉鸽藏品增减: **{diff.get('rlv2_relic_deltas') or {}}**",
        f"- 阿米娅/异格形态表变化 (`char_patch_table`): {'⚠️ 是' if diff.get('patch_tmpls_changed') else '否'}",
        f"- 缺少精二立绘的高危特殊干员: `{diff.get('missing_e2_special_ops') or []}`",
        f"- 缺失必要数据表: `{diff.get('missing_required_tables') or []}`",
        "",
    ]
    if diff.get("added_chars"):
        lines.append("## 新增干员")
        for cid, nm in diff["added_chars"].items():
            tag = " [SPECIAL/isNotObtainable]" if cid in (diff.get("added_special_ops") or {}) else ""
            lines.append(f"- `{cid}` {nm}{tag}")
        lines.append("")
    if diff.get("added_skins"):
        lines.append("## 新增皮肤（前 30 项）")
        for sid in diff["added_skins"][:30]:
            lines.append(f"- `{sid}`")
        lines.append("")
    if diff.get("added_activities"):
        lines.append("## 新增活动（前 30 项）")
        for aid in diff["added_activities"][:30]:
            lines.append(f"- `{aid}`")
        lines.append("")
    return "\n".join(lines) + "\n"


def _save_snapshot(path: Path, snap: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(snap, ensure_ascii=False, indent=2), encoding="utf-8")


def _run_analyze(pre_sync_snap: dict[str, Any] | None = None) -> tuple[int, dict[str, Any] | None, str]:
    if not EXCEL_DIR.is_dir() or not (EXCEL_DIR / "character_table.json").is_file():
        err = f"cannot analyze: missing {EXCEL_DIR / 'character_table.json'}"
        _log(f"[FAIL] {err}")
        return 1, None, err

    new_snap = build_gamedata_snapshot(EXCEL_DIR, CONF_DIR)
    old_snap = pre_sync_snap
    if old_snap is None and BASELINE_PATH.is_file():
        old_snap = _read_json_safe(BASELINE_PATH)

    diff_obj: dict[str, Any] | None = None
    if old_snap:
        diff_obj = diff_gamedata_snapshots(old_snap, new_snap)
        md = render_diff_markdown(diff_obj)
        TMP_DIR.mkdir(parents=True, exist_ok=True)
        DIFF_REPORT_PATH.write_text(md, encoding="utf-8")
        _log(
            f"[OK] diff report written -> {DIFF_REPORT_PATH} "
            f"(chars+={len(diff_obj['added_chars'])}, special+={len(diff_obj['added_special_ops'])}, "
            f"skins+={len(diff_obj['added_skins'])}, rl_themes+={diff_obj['added_rlv2_themes']}, "
            f"version_changed={diff_obj['version_changed']})"
        )
    else:
        _log(f"[INFO] initialized baseline snapshot -> {BASELINE_PATH} (no prior baseline to diff)")

    _save_snapshot(BASELINE_PATH, new_snap)
    return 0, diff_obj, ""


def cmd_analyze(pre_sync_snap: dict[str, Any] | None = None) -> int:
    rc, _, _ = _run_analyze(pre_sync_snap=pre_sync_snap)
    return rc


def _build_summary(
    *,
    ok: bool,
    action: str,
    excel_ready: bool,
    excel_count: int,
    local_dv_short: str,
    local_android: dict[str, str],
    local_windows: dict[str, str],
    live_android: dict[str, str],
    live_windows: dict[str, str],
    mirrors: list[dict[str, Any]],
    stale: bool,
    version_stale: bool,
    excel_stale: bool,
    client_version_changed: bool,
    diff: dict[str, Any] | None,
    error: str,
) -> str:
    local_cv = local_windows.get("clientVersion") or local_android.get("clientVersion") or "未知"
    live_cv = live_windows.get("clientVersion") or live_android.get("clientVersion") or ""
    dv_label = local_dv_short or "未知"

    if not ok:
        if not excel_ready and action == "check":
            return f"本地数据表未就绪：{error or '缺少必要数据表'}"
        return f"执行失败：{error or '未知错误'}"

    if action == "check":
        if excel_ready:
            return f"本地数据表就绪（{excel_count} 张表，数据版本 {dv_label}，客户端 {local_cv}）"
        return f"本地数据表未就绪（{error or '缺少必要数据表'}）"

    if action == "check_live":
        if not stale:
            return f"本地数据表与版本号均为最新（客户端 {local_cv}，数据 {dv_label}）"
        if client_version_changed:
            return f"检测到官服客户端大版本更新（{local_cv} → {live_cv or '新版'}），建议同步后运行符号哨兵"
        mirror_dv = next((m.get("data_version_short") for m in mirrors if m.get("differs") and m.get("data_version_short")), "")
        if version_stale and excel_stale:
            dv_hint = f"（数据 {dv_label} → {mirror_dv}）" if mirror_dv else ""
            return f"检测到官服版本号与社区数据表均有更新{dv_hint}，可一键同步"
        if version_stale:
            return f"检测到官服资源版本号更新（客户端 {live_cv or local_cv}），可一键同步"
        if excel_stale:
            dv_hint = f"（{dv_label} → {mirror_dv}）" if mirror_dv else ""
            return f"检测到社区镜像数据表更新{dv_hint}，可一键同步"
        return "检测到上游更新，可一键同步"

    # action == "sync"
    if isinstance(diff, dict):
        chars_n = len(diff.get("added_chars") or {})
        skins_n = len(diff.get("added_skins") or [])
        acts_n = len(diff.get("added_activities") or [])
        base = f"同步完成（数据 {dv_label}，客户端 {local_cv}，新增干员 {chars_n} / 皮肤 {skins_n} / 活动 {acts_n}）"
        if client_version_changed:
            base += "；检测到客户端大版本变化，请检查符号哨兵"
        return base
    base = f"同步完成（{excel_count} 张表，数据 {dv_label}，客户端 {local_cv}）"
    if client_version_changed:
        base += "；检测到客户端大版本变化，请检查符号哨兵"
    return base


def main(argv: list[str] | None = None) -> int:
    global _JSON_MODE
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify required excel tables and versions")
    parser.add_argument("--check-live", action="store_true", help="compare local versions against live official endpoints and mirrors")
    parser.add_argument("--analyze", action="store_true", help="snapshot and diff gamedata tables into ak-server/tmp/gamedata_diff_report.md")
    parser.add_argument("--from-dir", type=Path, help="copy excel tables from an existing local directory")
    parser.add_argument("--from-github", action="store_true", help="download latest CN excel tables from community mirror")
    parser.add_argument("--update-version", action="store_true", help="fetch latest official CN Android/Windows versions")
    parser.add_argument("--json", action="store_true", help="emit one structured UTF-8 JSON object to stdout (progress logs go to stderr)")
    args = parser.parse_args(argv)

    if not any([args.check, args.check_live, args.analyze, args.from_dir, args.from_github, args.update_version]):
        args.check = True

    if args.from_github or args.from_dir or args.update_version:
        action = "sync"
    elif args.check_live:
        action = "check_live"
    else:
        action = "check"

    prev_json_mode = _JSON_MODE
    _JSON_MODE = bool(args.json)
    if args.json:
        _ensure_utf8_stdio()

    rc = 0
    error_msg = ""
    check_info: dict[str, Any] | None = None
    live_android = _empty_android_version()
    live_windows = _empty_windows_version()
    live_b_windows = _empty_windows_version()
    mirrors: list[dict[str, Any]] = []
    stale = False
    version_stale = False
    excel_stale = False
    client_version_changed = False
    diff_obj: dict[str, Any] | None = None

    try:
        pre_snap: dict[str, Any] | None = None
        if args.analyze and (args.from_dir or args.from_github) and (EXCEL_DIR / "character_table.json").is_file():
            pre_snap = build_gamedata_snapshot(EXCEL_DIR, CONF_DIR)

        if args.from_dir:
            rc, error_msg = _run_from_dir(args.from_dir)
        elif args.from_github:
            rc, error_msg = _run_from_github()

        if rc == 0 and args.update_version:
            rc, ver_res = _run_update_version()
            live_android = ver_res["live_android"]
            live_windows = ver_res["live_windows"]
            live_b_windows = ver_res["live_b_windows"]
            if ver_res["client_version_changed"]:
                client_version_changed = True
            if ver_res["error"]:
                error_msg = ver_res["error"]

        if rc == 0 and args.check and not args.from_dir and not args.from_github:
            rc, check_info = _run_check()
            if check_info["error"]:
                error_msg = check_info["error"]

        if rc == 0 and args.check_live:
            rc, live_res = _run_check_live()
            live_android = live_res["live_android"]
            live_windows = live_res["live_windows"]
            live_b_windows = live_res["live_b_windows"]
            mirrors = live_res["mirrors"]
            version_stale = bool(live_res["version_stale"])
            excel_stale = bool(live_res["excel_stale"])
            stale = bool(live_res["stale"])
            if live_res["client_version_changed"]:
                client_version_changed = True
            if live_res["error"]:
                error_msg = live_res["error"]

        if rc == 0 and args.analyze:
            rc, diff_obj, analyze_err = _run_analyze(pre_sync_snap=pre_snap)
            if analyze_err:
                error_msg = analyze_err
            if isinstance(diff_obj, dict) and diff_obj.get("client_version_changed"):
                client_version_changed = True
    except Exception as exc:
        rc = 1
        error_msg = str(exc)
        if not args.json:
            raise
    finally:
        if args.json:
            if check_info is not None and not (args.from_dir or args.from_github):
                excel_ready = bool(check_info["excel_ready"])
                excel_count = int(check_info["excel_count"])
                local_dv = str(check_info["local_data_version"])
                local_dv_short = str(check_info["local_data_version_short"])
            else:
                v_ok, _, v_count = validate_excel_dir(EXCEL_DIR)
                excel_ready = bool(v_ok)
                excel_count = int(v_count)
                local_dv = _read_data_version(EXCEL_DIR) if EXCEL_DIR.is_dir() else "unknown"
                local_dv_short = extract_short_data_version(local_dv)

            if not excel_ready:
                excel_stale = True
                stale = True

            local_android, local_windows = _read_local_versions(CONF_DIR)
            summary = _build_summary(
                ok=(rc == 0),
                action=action,
                excel_ready=excel_ready,
                excel_count=excel_count,
                local_dv_short=local_dv_short,
                local_android=local_android,
                local_windows=local_windows,
                live_android=live_android,
                live_windows=live_windows,
                mirrors=mirrors,
                stale=stale,
                version_stale=version_stale,
                excel_stale=excel_stale,
                client_version_changed=client_version_changed,
                diff=diff_obj,
                error=error_msg,
            )
            payload = {
                "ok": rc == 0,
                "action": action,
                "excel_ready": excel_ready,
                "excel_count": excel_count,
                "local_data_version": local_dv,
                "local_data_version_short": local_dv_short,
                "local_android": local_android,
                "local_windows": local_windows,
                "live_android": live_android,
                "live_windows": live_windows,
                "live_b_windows": live_b_windows,
                "mirrors": mirrors,
                "stale": stale,
                "version_stale": version_stale,
                "excel_stale": excel_stale,
                "client_version_changed": client_version_changed,
                "diff": diff_obj,
                "summary": summary,
                "error": "" if rc == 0 else (error_msg or "sync-gamedata failed"),
            }
            print(json.dumps(payload, ensure_ascii=False, indent=2), file=sys.stdout, flush=True)
        _JSON_MODE = prev_json_mode

    return rc


if __name__ == "__main__":
    sys.exit(main())
