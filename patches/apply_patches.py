# -*- coding: utf-8 -*-
"""Idempotently apply, check, or reset local compatibility and roguelike patches.

Usage:
    python patches/apply_patches.py          # apply all patches & copy plugin files
    python patches/apply_patches.py --check  # verify current patch state (exit 0/1)
    python patches/apply_patches.py --reset  # revert server/ edits & remove copied files
"""
from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SERVER = ROOT / "server"
PLUGIN = ROOT / "plugins" / "roguelike"

PLUGIN_BP_DIR = PLUGIN / "src" / "openbachelors" / "bp"
SERVER_BP_DIR = SERVER / "src" / "openbachelors" / "bp"
PLUGIN_DATA_FILE = PLUGIN / "data" / "rlv2_data.json"
SERVER_DATA_FILE = SERVER / "data" / "rlv2_data.json"
PLUGIN_TESTS_DIR = PLUGIN / "tests"
SERVER_TESTS_DIR = SERVER / "tests"
PLAYER_DATA_FILE = SERVER / "src" / "openbachelors" / "util" / "player_data.py"
BP_API_FILE = SERVER_BP_DIR / "bp_api.py"
BP_CONFIG_FILE = SERVER_BP_DIR / "bp_config.py"
BP_U8_FILE = SERVER_BP_DIR / "bp_u8.py"
BP_PAY_FILE = SERVER_BP_DIR / "bp_pay.py"

GUARD_MARKER = "if key not in base_dict:"
BP_API_MARKER = b"/api/remote_config/1/prod/bilibili/Windows/network_config"
BP_CONFIG_MARKER = b"/config/prod/b/network_config"
BP_U8_MARKER = b'"access_key" in extension_obj'
BP_PAY_MARKER = b"/pay/pollUnconfirmedOrders"


def ensure_submodules() -> None:
    missing = [
        name
        for name, path in [
            ("server", SERVER / "pyproject.toml"),
            ("plugins/roguelike", PLUGIN / "README.md"),
        ]
        if not path.is_file()
    ]
    if missing:
        raise SystemExit(
            f"Missing submodule files ({', '.join(missing)}). "
            "Run: git submodule update --init --recursive"
        )


def deduplicate_bp_rlv2_bytes(raw: bytes) -> tuple[bytes, bool, int]:
    """Strip an accidentally duplicated first half of bp_rlv2.py if present.

    Preserves raw line endings verbatim. Returns (result_bytes, changed, total_lines).
    """
    lines = raw.splitlines(keepends=True)
    router_count = raw.count(b"router = APIRouter()")
    if router_count < 2:
        return raw, False, len(lines)

    header_indices = [
        i for i, line in enumerate(lines) if line.strip() == b"from enum import Enum"
    ]
    if len(header_indices) < 2:
        return raw, False, len(lines)

    # Keep the latest complete definition block (second header onward)
    kept = lines[header_indices[-1] :]
    return b"".join(kept), True, len(kept)


def is_recursive_delete_guarded(raw: bytes) -> bool:
    idx = raw.find(b"def recursive_delete(")
    if idx == -1:
        return False
    snippet = raw[idx : idx + 600]
    return GUARD_MARKER.encode("utf-8") in snippet


def patch_player_data() -> str:
    raw = PLAYER_DATA_FILE.read_bytes()
    if is_recursive_delete_guarded(raw):
        return "already guarded"

    nl = b"\r\n" if b"\r\n" in raw else b"\n"
    old_block = nl.join(
        [
            b"def recursive_delete(base_dict: dict, deleted_dict: dict):",
            b"    for key, value in deleted_dict.items():",
            b"        if isinstance(value, dict):",
            b"            recursive_delete(base_dict[key], value)",
            b"        else:",
            b"            del base_dict[key]",
        ]
    )
    new_block = nl.join(
        [
            b"def recursive_delete(base_dict: dict, deleted_dict: dict):",
            b"    for key, value in deleted_dict.items():",
            b"        if key not in base_dict:",
            b"            continue",
            b"        if isinstance(value, dict):",
            b"            if isinstance(base_dict[key], dict):",
            b"                recursive_delete(base_dict[key], value)",
            b"        else:",
            b"            del base_dict[key]",
        ]
    )
    if old_block not in raw:
        raise SystemExit(
            "Could not match expected recursive_delete() implementation in "
            f"{PLAYER_DATA_FILE}. Upstream may have changed it; please inspect manually."
        )
    PLAYER_DATA_FILE.write_bytes(raw.replace(old_block, new_block, 1))
    return "patched"


def patch_bp_api() -> str:
    raw = BP_API_FILE.read_bytes()
    if BP_API_MARKER in raw:
        return "already patched"

    nl = b"\r\n" if b"\r\n" in raw else b"\n"
    replacements = [
        (
            nl.join(
                [
                    b'@router.get("/api/remote_config/1/prod/default/Windows/network_config")',
                    b'@router.get("/api/remote_config/1/prod/default/Android/network_config")',
                ]
            ),
            nl.join(
                [
                    b'@router.get("/api/remote_config/1/prod/default/Windows/network_config")',
                    b'@router.get("/api/remote_config/1/prod/default/Android/network_config")',
                    b'@router.get("/api/remote_config/1/prod/bilibili/Windows/network_config")',
                    b'@router.get("/api/remote_config/1/prod/bilibili/Android/network_config")',
                ]
            ),
        ),
        (
            nl.join(
                [
                    b'@router.get("/api/remote_config/1/prod/default/Windows/remote_config")',
                    b'@router.get("/api/remote_config/1/prod/default/Android/remote_config")',
                ]
            ),
            nl.join(
                [
                    b'@router.get("/api/remote_config/1/prod/default/Windows/remote_config")',
                    b'@router.get("/api/remote_config/1/prod/default/Android/remote_config")',
                    b'@router.get("/api/remote_config/1/prod/bilibili/Windows/remote_config")',
                    b'@router.get("/api/remote_config/1/prod/bilibili/Android/remote_config")',
                ]
            ),
        ),
    ]
    for old_block, new_block in replacements:
        if old_block not in raw:
            raise SystemExit(
                f"Could not match expected route block in {BP_API_FILE}. "
                "Upstream may have changed it; please inspect manually."
            )
        raw = raw.replace(old_block, new_block, 1)
    BP_API_FILE.write_bytes(raw)
    return "patched"


def patch_bp_config() -> str:
    raw = BP_CONFIG_FILE.read_bytes()
    if BP_CONFIG_MARKER in raw:
        return "already patched"

    nl = b"\r\n" if b"\r\n" in raw else b"\n"
    replacements = [
        (
            b'@router.get("/config/prod/official/network_config")',
            nl.join(
                [
                    b'@router.get("/config/prod/official/network_config")',
                    b'@router.get("/config/prod/b/network_config")',
                ]
            ),
        ),
        (
            b'@router.get("/config/prod/official/remote_config")',
            nl.join(
                [
                    b'@router.get("/config/prod/official/remote_config")',
                    b'@router.get("/config/prod/b/remote_config")',
                ]
            ),
        ),
        (
            b'@router.get("/config/prod/official/Android/version")',
            nl.join(
                [
                    b'@router.get("/config/prod/official/Android/version")',
                    b'@router.get("/config/prod/b/Android/version")',
                ]
            ),
        ),
        (
            b'@router.get("/config/prod/official/Windows/version")',
            nl.join(
                [
                    b'@router.get("/config/prod/official/Windows/version")',
                    b'@router.get("/config/prod/b/Windows/version")',
                ]
            ),
        ),
    ]
    for old_block, new_block in replacements:
        if old_block not in raw:
            raise SystemExit(
                f"Could not match expected route block in {BP_CONFIG_FILE}. "
                "Upstream may have changed it; please inspect manually."
            )
        raw = raw.replace(old_block, new_block, 1)
    BP_CONFIG_FILE.write_bytes(raw)
    return "patched"


def patch_bp_u8() -> str:
    raw = BP_U8_FILE.read_bytes()
    if BP_U8_MARKER in raw:
        return "already patched"

    nl = b"\r\n" if b"\r\n" in raw else b"\n"
    old_block = nl.join(
        [
            b'    extension_obj = json.loads(request_json["extension"])',
            b'    if "code" in extension_obj:',
            b'        code = extension_obj["code"]',
            b'    elif "token" in extension_obj:',
            b'        code = extension_obj["token"]',
            b'    else:',
            b'        code = ""',
        ]
    )
    new_block = nl.join(
        [
            b'    raw_ext = request_json.get("extension")',
            b'    extension_obj = json.loads(raw_ext) if isinstance(raw_ext, str) else (raw_ext or {})',
            b'    if "code" in extension_obj:',
            b'        code = extension_obj["code"]',
            b'    elif "token" in extension_obj:',
            b'        code = extension_obj["token"]',
            b'    elif "uid" in extension_obj:',
            b'        code = f"bili_{extension_obj[\'uid\']}"',
            b'    elif "access_key" in extension_obj:',
            b'        code = extension_obj["access_key"]',
            b'    else:',
            b'        code = "bili_default"',
        ]
    )
    if old_block not in raw:
        raise SystemExit(
            f"Could not match expected extension parsing block in {BP_U8_FILE}. "
            "Upstream may have changed it; please inspect manually."
        )
    BP_U8_FILE.write_bytes(raw.replace(old_block, new_block, 1))
    return "patched"


def patch_bp_pay() -> str:
    raw = BP_PAY_FILE.read_bytes()
    if BP_PAY_MARKER in raw:
        return "already patched"

    nl = b"\r\n" if b"\r\n" in raw else b"\n"
    old_block = b'@router.post("/pay/getUnconfirmedOrderIdList")'
    new_block = nl.join(
        [
            b'@router.post("/pay/getUnconfirmedOrderIdList")',
            b'@router.post("/pay/pollUnconfirmedOrders")',
        ]
    )
    if old_block not in raw:
        raise SystemExit(
            f"Could not match expected route decorator in {BP_PAY_FILE}. "
            "Upstream may have changed it; please inspect manually."
        )
    BP_PAY_FILE.write_bytes(raw.replace(old_block, new_block, 1))
    return "patched"


def cmd_apply() -> int:
    ensure_submodules()

    # 1. Copy deduplicated bp_rlv2.py
    src_bp = PLUGIN_BP_DIR / "bp_rlv2.py"
    dst_bp = SERVER_BP_DIR / "bp_rlv2.py"
    deduped, was_deduped, line_count = deduplicate_bp_rlv2_bytes(src_bp.read_bytes())
    dst_bp.write_bytes(deduped)
    print(
        f"[bp_rlv2] copied to server ({line_count} lines, "
        f"deduplicated={'yes' if was_deduped else 'no'})"
    )

    # 2. Copy r*.py modules
    r_files = sorted(PLUGIN_BP_DIR.glob("r*.py"))
    for fp in r_files:
        shutil.copy2(fp, SERVER_BP_DIR / fp.name)
    print(f"[r*.py] copied {len(r_files)} files")

    # 3. Copy rlv2_data.json
    shutil.copy2(PLUGIN_DATA_FILE, SERVER_DATA_FILE)
    print("[data] copied rlv2_data.json")

    # 4. Copy dev_sim*.py test scripts
    SERVER_TESTS_DIR.mkdir(parents=True, exist_ok=True)
    sim_files = sorted(PLUGIN_TESTS_DIR.glob("dev_sim*.py"))
    for fp in sim_files:
        shutil.copy2(fp, SERVER_TESTS_DIR / fp.name)
    print(f"[tests] copied {len(sim_files)} dev_sim*.py files")

    # 5. Guard recursive_delete in player_data.py
    status = patch_player_data()
    print(f"[player_data] recursive_delete {status}")

    # 6. Bilibili channel compatibility routes & U8 token handling
    print(f"[bp_api] bilibili routes {patch_bp_api()}")
    print(f"[bp_config] bilibili routes {patch_bp_config()}")
    print(f"[bp_u8] bilibili extension handling {patch_bp_u8()}")
    print(f"[bp_pay] pollUnconfirmedOrders {patch_bp_pay()}")
    return 0


def cmd_check() -> int:
    ensure_submodules()
    ok = True

    dst_bp = SERVER_BP_DIR / "bp_rlv2.py"
    if dst_bp.is_file():
        raw_bp = dst_bp.read_bytes()
        lines = len(raw_bp.splitlines())
        routers = raw_bp.count(b"router = APIRouter()")
        bp_ok = routers == 1 and lines < 9000
        print(f"[{'OK' if bp_ok else 'FAIL'}] bp_rlv2.py: {lines} lines, APIRouter count={routers}")
        ok = ok and bp_ok
    else:
        print("[FAIL] server bp_rlv2.py missing")
        ok = False

    expected_r = [fp.name for fp in sorted(PLUGIN_BP_DIR.glob("r*.py"))]
    missing_r = [name for name in expected_r if not (SERVER_BP_DIR / name).is_file()]
    r_ok = not missing_r
    print(
        f"[{'OK' if r_ok else 'FAIL'}] r*.py: {len(expected_r) - len(missing_r)}/{len(expected_r)} present"
        + (f" (missing: {missing_r})" if missing_r else "")
    )
    ok = ok and r_ok

    expected_sim = [fp.name for fp in sorted(PLUGIN_TESTS_DIR.glob("dev_sim*.py"))]
    missing_sim = [name for name in expected_sim if not (SERVER_TESTS_DIR / name).is_file()]
    sim_ok = not missing_sim
    print(
        f"[{'OK' if sim_ok else 'FAIL'}] dev_sim*.py: "
        f"{len(expected_sim) - len(missing_sim)}/{len(expected_sim)} present"
        + (f" (missing: {missing_sim})" if missing_sim else "")
    )
    ok = ok and sim_ok

    pd_ok = PLAYER_DATA_FILE.is_file() and is_recursive_delete_guarded(
        PLAYER_DATA_FILE.read_bytes()
    )
    print(f"[{'OK' if pd_ok else 'FAIL'}] player_data.py recursive_delete guarded={pd_ok}")
    ok = ok and pd_ok

    api_ok = BP_API_FILE.is_file() and BP_API_MARKER in BP_API_FILE.read_bytes()
    print(f"[{'OK' if api_ok else 'FAIL'}] bp_api.py bilibili routes patched={api_ok}")
    ok = ok and api_ok

    cfg_ok = BP_CONFIG_FILE.is_file() and BP_CONFIG_MARKER in BP_CONFIG_FILE.read_bytes()
    print(f"[{'OK' if cfg_ok else 'FAIL'}] bp_config.py bilibili routes patched={cfg_ok}")
    ok = ok and cfg_ok

    u8_ok = BP_U8_FILE.is_file() and BP_U8_MARKER in BP_U8_FILE.read_bytes()
    print(f"[{'OK' if u8_ok else 'FAIL'}] bp_u8.py bilibili extension handling patched={u8_ok}")
    ok = ok and u8_ok

    pay_ok = BP_PAY_FILE.is_file() and BP_PAY_MARKER in BP_PAY_FILE.read_bytes()
    print(f"[{'OK' if pay_ok else 'FAIL'}] bp_pay.py pollUnconfirmedOrders patched={pay_ok}")
    ok = ok and pay_ok

    return 0 if ok else 1


def cmd_reset() -> int:
    ensure_submodules()
    subprocess.run(["git", "-C", str(SERVER), "checkout", "--", "."], check=True)
    print("[reset] reverted tracked files in server/")

    removed_r = 0
    for fp in sorted(PLUGIN_BP_DIR.glob("r*.py")):
        target = SERVER_BP_DIR / fp.name
        if target.is_file():
            target.unlink()
            removed_r += 1
    print(f"[reset] removed {removed_r} copied r*.py files")

    removed_sim = 0
    for fp in sorted(PLUGIN_TESTS_DIR.glob("dev_sim*.py")):
        target = SERVER_TESTS_DIR / fp.name
        if target.is_file():
            target.unlink()
            removed_sim += 1
    if SERVER_TESTS_DIR.is_dir() and not any(SERVER_TESTS_DIR.iterdir()):
        SERVER_TESTS_DIR.rmdir()
    print(f"[reset] removed {removed_sim} copied dev_sim*.py files")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--check", action="store_true", help="verify patch state only")
    group.add_argument("--reset", action="store_true", help="revert applied patches")
    args = parser.parse_args()

    if args.check:
        return cmd_check()
    if args.reset:
        return cmd_reset()
    return cmd_apply()


if __name__ == "__main__":
    sys.exit(main())
