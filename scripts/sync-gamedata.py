# -*- coding: utf-8 -*-
"""Sync Arknights official gamedata (ak-server/res/excel/) and live version configs.

Keeps copyrighted Hypergryph excel tables out of git while letting users refresh
game data and official Windows/Android versions with a single command.

Usage:
    python scripts/sync-gamedata.py --check
    python scripts/sync-gamedata.py --from-dir "D:\\path\\to\\excel"
    python scripts/sync-gamedata.py --from-github
    python scripts/sync-gamedata.py --update-version
"""
from __future__ import annotations

import argparse
import io
import json
import shutil
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SERVER_DIR = ROOT / "ak-server"
EXCEL_DIR = SERVER_DIR / "res" / "excel"
CONF_DIR = SERVER_DIR / "conf"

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

GITHUB_SOURCES = [
    (
        "yuanyan3060/ArknightsGameResource",
        "https://github.com/yuanyan3060/ArknightsGameResource/archive/refs/heads/main.zip",
        "gamedata/excel/",
    ),
    (
        "Kengxxiao/ArknightsGameData",
        "https://github.com/Kengxxiao/ArknightsGameData/archive/refs/heads/master.zip",
        "zh_CN/gamedata/excel/",
    ),
]

VERSION_ENDPOINTS = {
    "cn_android": "https://ak-conf.hypergryph.com/config/prod/official/Android/version",
    "cn_windows": "https://ak-conf.hypergryph.com/config/prod/official/Windows/version",
    "cn_network": "https://ak-conf.hypergryph.com/config/prod/official/network_config",
}


def fetch_json(url: str, timeout: int = 20) -> dict | None:
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "ArknightsCS/1.0"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as exc:
        print(f"[warn] failed to fetch {url}: {exc}")
        return None


def cmd_check() -> int:
    if not EXCEL_DIR.is_dir():
        print(f"[FAIL] excel directory missing: {EXCEL_DIR}")
        print("Run: python scripts/sync-gamedata.py --from-github  (or --from-dir <path>)")
        return 1

    missing = [name for name in REQUIRED_TABLES if not (EXCEL_DIR / name).is_file()]
    total_json = len(list(EXCEL_DIR.rglob("*.json")))
    ver_txt = EXCEL_DIR / "data_version.txt"
    ver_info = ver_txt.read_text(encoding="utf-8", errors="ignore").strip().replace("\n", " | ") if ver_txt.is_file() else "unknown"

    if missing:
        print(f"[FAIL] missing {len(missing)} required tables in {EXCEL_DIR}: {', '.join(missing[:10])}")
        return 1

    print(f"[OK] ak-server/res/excel ready ({total_json} JSON tables, required {len(REQUIRED_TABLES)}/{len(REQUIRED_TABLES)})")
    print(f"[OK] data_version: {ver_info}")
    for fname in ("version.json", "version_windows.json"):
        vp = CONF_DIR / fname
        if vp.is_file():
            data = json.loads(vp.read_text(encoding="utf-8"))
            v = data.get("version", {})
            print(f"[OK] conf/{fname}: clientVersion={v.get('clientVersion')} resVersion={v.get('resVersion')}")
    return 0


def cmd_from_dir(src_dir: Path) -> int:
    candidates = [
        src_dir,
        src_dir / "excel",
        src_dir / "gamedata" / "excel",
        src_dir / "zh_CN" / "gamedata" / "excel",
        src_dir / "res" / "excel",
    ]
    resolved = next((p for p in candidates if (p / "character_table.json").is_file()), None)
    if resolved is None:
        print(f"[FAIL] could not find character_table.json under {src_dir}")
        return 1

    EXCEL_DIR.mkdir(parents=True, exist_ok=True)
    copied = 0
    for item in resolved.rglob("*"):
        if not item.is_file():
            continue
        rel = item.relative_to(resolved)
        dst = EXCEL_DIR / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(item, dst)
        copied += 1

    print(f"[OK] synced {copied} files from {resolved} -> {EXCEL_DIR}")
    return cmd_check()


def cmd_from_github() -> int:
    EXCEL_DIR.mkdir(parents=True, exist_ok=True)
    last_err = None
    for label, url, sub_prefix in GITHUB_SOURCES:
        print(f"==> Downloading gamedata archive from {label}...")
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "ArknightsCS/1.0"})
            with urllib.request.urlopen(req, timeout=180) as resp:
                raw = resp.read()
            with zipfile.ZipFile(io.BytesIO(raw)) as zf:
                extracted = 0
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
                    dst = EXCEL_DIR / rel
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    dst.write_bytes(zf.read(info.filename))
                    extracted += 1
            if extracted > 20:
                print(f"[OK] extracted {extracted} files from {label} -> {EXCEL_DIR}")
                return cmd_check()
            last_err = f"archive from {label} contained only {extracted} matching files"
        except Exception as exc:
            last_err = str(exc)
            print(f"[warn] {label} failed: {exc}")

    print(f"[FAIL] all GitHub sources failed ({last_err})")
    return 1


def cmd_update_version() -> int:
    changed = 0
    android_ver = fetch_json(VERSION_ENDPOINTS["cn_android"])
    net_cfg = fetch_json(VERSION_ENDPOINTS["cn_network"])
    win_ver = fetch_json(VERSION_ENDPOINTS["cn_windows"])

    v_path = CONF_DIR / "version.json"
    if v_path.is_file():
        v_obj = json.loads(v_path.read_text(encoding="utf-8"))
        if android_ver and "resVersion" in android_ver and "clientVersion" in android_ver:
            v_obj["version"] = android_ver
            changed += 1
        if net_cfg and "content" in net_cfg:
            content = json.loads(net_cfg["content"])
            configs = content.get("configs") or {}
            if configs:
                v_obj["funcVer"] = max(configs.keys())
                changed += 1
        v_path.write_text(json.dumps(v_obj, ensure_ascii=False, indent=4), encoding="utf-8")
        print(f"[OK] updated {v_path}: {v_obj.get('version')} funcVer={v_obj.get('funcVer')}")

    vw_path = CONF_DIR / "version_windows.json"
    if vw_path.is_file() and win_ver and "resVersion" in win_ver and "clientVersion" in win_ver:
        vw_obj = json.loads(vw_path.read_text(encoding="utf-8"))
        vw_obj["version"] = win_ver
        vw_path.write_text(json.dumps(vw_obj, ensure_ascii=False, indent=4), encoding="utf-8")
        changed += 1
        print(f"[OK] updated {vw_path}: {vw_obj.get('version')}")

    if changed == 0:
        print("[warn] no version files updated (offline or endpoint unreachable)")
        return 1
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify required excel tables and versions")
    parser.add_argument("--from-dir", type=Path, help="copy excel tables from an existing local directory")
    parser.add_argument("--from-github", action="store_true", help="download latest CN excel tables from community mirror")
    parser.add_argument("--update-version", action="store_true", help="fetch latest official CN Android/Windows versions")
    args = parser.parse_args()

    if not any([args.check, args.from_dir, args.from_github, args.update_version]):
        args.check = True

    rc = 0
    if args.from_dir:
        rc = cmd_from_dir(args.from_dir)
    elif args.from_github:
        rc = cmd_from_github()

    if rc == 0 and args.update_version:
        rc = cmd_update_version()

    if rc == 0 and args.check and not args.from_dir and not args.from_github:
        rc = cmd_check()

    return rc


if __name__ == "__main__":
    sys.exit(main())
