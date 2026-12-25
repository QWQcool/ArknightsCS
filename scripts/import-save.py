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
import json
import os
from pathlib import Path
import sys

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
    parser.add_argument("--preview", action="store_true", help="Dry-run parse and print preview without modifying save")
    parser.add_argument("--list-backups", action="store_true", help="List import backups for target player")
    parser.add_argument("--restore-backup", help="Restore a specific import backup ID")
    args = parser.parse_args()

    file_path = args.file.resolve() if args.file else None
    if file_path is not None and not file_path.is_file():
        print(f"[FAIL] File not found: {file_path}")
        return 1

    _bootstrap_server()

    from openbachelors.admin.rlv2_gm import load_player_data
    from openbachelors.admin.save_importer import (
        apply_save_import,
        list_import_backups,
        preview_save_import,
        restore_import_backup,
    )

    if args.list_backups:
        backups = list_import_backups(args.player)
        print(f"=== Import Backups for '{args.player}' ({len(backups)}) ===")
        for b in backups:
            print(f"  - {b['id']} | ts={b['created_at']} | reason={b['reason']} | size={b['size_bytes']}B")
        return 0

    if args.restore_backup:
        async def _do_restore() -> int:
            pid, pd = await load_player_data(args.player)
            res = restore_import_backup(pd, pid, args.restore_backup)
            await pd.save()
            print(json.dumps(res, ensure_ascii=False, indent=2))
            return 0

        return asyncio.run(_do_restore())

    if file_path is None:
        parser.print_help()
        return 1

    with open(file_path, "r", encoding="utf-8") as f:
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
