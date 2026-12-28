# -*- coding: utf-8 -*-
"""Standalone CLI tool to preview, import, list backups, or rollback Arknights saves.

Works offline without starting ak-server.

Usage:
    python scripts/import-save.py --file my_bili_save.json --player bili_7029781 --mode strict --preview
    python scripts/import-save.py --file my_bili_save.json --player bili_7029781 --mode strict
    python scripts/import-save.py --file maa_box.json --player bili_7029781 --mode merge
    python scripts/import-save.py --player bili_7029781 --list-backups
    python scripts/import-save.py --player bili_7029781 --restore-backup bak_123456_abcdef
"""
from __future__ import annotations

import argparse
import asyncio
from copy import deepcopy
import json
import os
from pathlib import Path
import sys
from types import SimpleNamespace
import urllib.parse

ROOT = Path(__file__).resolve().parent.parent
SERVER_DIR = ROOT / "ak-server"
SERVER_SRC = SERVER_DIR / "src"


def _bootstrap_server() -> None:
    os.chdir(SERVER_DIR)
    src_str = str(SERVER_SRC)
    if src_str not in sys.path:
        sys.path.insert(0, src_str)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file", type=Path, help="Path to save JSON (syncData / Skland / MAA / export v1 / delta)")
    parser.add_argument("--player", default="default", help="Target player ID (e.g. bili_7029781)")
    parser.add_argument("--mode", choices=["strict", "merge"], default="strict", help="Import mode (default: strict)")
    parser.add_argument("--sections", help="Comma-separated sections (chars,profile,squads,skins,stages,inventory,rlv2)")
    parser.add_argument("--no-backup", action="store_true", help="Skip creating pre-import backup")
    action_group = parser.add_mutually_exclusive_group()
    action_group.add_argument("--preview", action="store_true", help="Dry-run parse and print preview without modifying save")
    action_group.add_argument("--list-backups", action="store_true", help="List import backups for target player")
    action_group.add_argument("--restore-backup", help="Restore a specific import backup ID")
    args = parser.parse_args()

    # Defense-in-depth mutual exclusion check before loading or touching any save
    active_modes = [
        name
        for name, enabled in (
            ("--preview", bool(args.preview)),
            ("--list-backups", bool(args.list_backups)),
            ("--restore-backup", bool(args.restore_backup)),
        )
        if enabled
    ]
    if len(active_modes) > 1:
        print(f"[FAIL] Mutually exclusive options cannot be combined: {', '.join(active_modes)}", file=sys.stderr)
        return 2
    if (args.list_backups or args.restore_backup) and args.file is not None:
        print("[FAIL] --file cannot be combined with --list-backups or --restore-backup", file=sys.stderr)
        return 2
    if args.preview and args.file is None:
        print("[FAIL] --preview requires --file <path>", file=sys.stderr)
        return 1

    file_path = args.file.resolve() if args.file else None
    if file_path is not None and not file_path.is_file():
        print(f"[FAIL] File not found: {file_path}", file=sys.stderr)
        return 1

    _bootstrap_server()

    from openbachelors.admin.rlv2_gm import load_player_data, resolve_player_id
    from openbachelors.admin.save_importer import (
        apply_save_import,
        create_import_backup,
        list_import_backups,
        preview_save_import,
        restore_import_backup,
    )
    from openbachelors.const.filepath import CONFIG_JSON, MULTI_USER_SAV_DIRPATH
    from openbachelors.util.const_json_loader import const_json_loader
    from openbachelors.util.player_data import get_username_by_token

    def _resolve_target_player_id(raw_player: str | None) -> str:
        cfg = const_json_loader[CONFIG_JSON].copy()
        if not cfg.get("multi_user", True):
            return "default"
        pid = resolve_player_id(raw_player)
        token = pid
        folder = Path(MULTI_USER_SAV_DIRPATH) / pid
        if folder.is_dir() and get_username_by_token(pid) != pid:
            unquoted = urllib.parse.unquote(pid)
            if get_username_by_token(unquoted) == pid:
                token = unquoted
        return get_username_by_token(token)

    if args.list_backups:
        resolved_pid = _resolve_target_player_id(args.player)
        backups = list_import_backups(resolved_pid)
        print(f"=== Import Backups for '{resolved_pid}' ({len(backups)}) ===")
        for b in backups:
            print(f"  - {b['id']} | ts={b['created_at']} | reason={b['reason']} | size={b['size_bytes']}B")
        return 0

    if args.restore_backup:
        async def _do_restore() -> int:
            pid, pd = await load_player_data(args.player)
            existing = {b["id"] for b in list_import_backups(pid)}
            if args.restore_backup not in existing:
                print(f"[FAIL] Import backup '{args.restore_backup}' not found for player '{pid}'", file=sys.stderr)
                return 1
            # Snapshot current save in memory BEFORE restore so pruning during
            # create_import_backup cannot evict the target backup being restored.
            prev_snapshot = SimpleNamespace(
                sav_delta_json=SimpleNamespace(
                    modified_dict=deepcopy(pd.sav_delta_json.modified_dict),
                    deleted_dict=deepcopy(pd.sav_delta_json.deleted_dict),
                ),
                sav_pending_delta_json=SimpleNamespace(
                    modified_dict=deepcopy(pd.sav_pending_delta_json.modified_dict),
                    deleted_dict=deepcopy(pd.sav_pending_delta_json.deleted_dict),
                ),
                extra_save=SimpleNamespace(
                    save_obj=deepcopy(pd.extra_save.save_obj),
                ),
            )
            res = restore_import_backup(pd, pid, args.restore_backup)
            pre_backup = create_import_backup(
                pid,
                prev_snapshot,
                reason=f"before_restore_{args.restore_backup}",
            )
            await pd.save()
            print(json.dumps({**res, "pre_restore_backup": pre_backup}, ensure_ascii=False, indent=2))
            return 0

        return asyncio.run(_do_restore())

    if file_path is None:
        parser.print_help()
        return 1

    with open(file_path, "r", encoding="utf-8-sig") as f:
        payload = json.load(f)

    sections: dict[str, bool] | None = None
    if args.sections:
        chosen = {s.strip() for s in args.sections.split(",") if s.strip()}
        all_secs = ("chars", "profile", "squads", "skins", "stages", "inventory", "rlv2")
        sections = {s: (s in chosen) for s in all_secs}

    if args.preview:
        prev = preview_save_import(payload, mode=args.mode, sections=sections)
        print(json.dumps(prev, ensure_ascii=False, indent=2))
        return 0

    prev = preview_save_import(payload, mode=args.mode, sections=sections)
    if prev.get("full_restore_only") or prev.get("format") in ("openbachelors_player_export_v1", "raw_delta"):
        if args.mode != "strict" or (sections is not None and not all(sections.values())):
            print(
                f"[FAIL] Format '{prev.get('format')}' only supports full strict restore; "
                "re-run with --mode strict and without partial --sections.",
                file=sys.stderr,
            )
            return 1

    async def _do_import() -> int:
        pid, pd = await load_player_data(args.player)
        res = apply_save_import(
            player_data=pd,
            player_id=pid,
            payload=payload,
            mode=args.mode,
            sections=sections,
            create_backup=not args.no_backup,
        )
        await pd.save()
        print(json.dumps({**res, "player_id": pid}, ensure_ascii=False, indent=2))
        return 0

    return asyncio.run(_do_import())


if __name__ == "__main__":
    sys.exit(main())
