# -*- coding: utf-8 -*-
"""ArknightsCS PC client launcher wrapper around openbachelorc.main.

Loads the optional runtime missing-illustration fallback & local PNG override
Frida script (patches/illust_fallback.js) without modifying client/ submodule.
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CLIENT_DIR = ROOT / "client"
NATIVE_JS = CLIENT_DIR / "rel" / "native.js"
FALLBACK_JS = Path(__file__).resolve().parent / "illust_fallback.js"
FALLBACK_CFG_PRIMARY = ROOT / "assets" / "custom_illusts" / "illust_fallback.json"
FALLBACK_CFG_LEGACY = Path(__file__).resolve().parent / "illust_fallback.json"
FALLBACK_CFG = FALLBACK_CFG_PRIMARY if FALLBACK_CFG_PRIMARY.is_file() else FALLBACK_CFG_LEGACY

IL2CPP_MARKER = "globalThis.Il2Cpp=r;"


def is_native_illust_fallback_active() -> bool:
    """Detect whether ak_bootstrap.dll is installed beside Arknights.exe with illust fallback enabled."""
    for txt in (ROOT / "ak_exe_filepath.txt", CLIENT_DIR / "ak_exe_filepath.txt"):
        if not txt.is_file():
            continue
        exe_str = txt.read_text(encoding="utf-8").strip()
        if not exe_str:
            continue
        game_dir = Path(exe_str).parent
        if not (game_dir / "ak_bootstrap.dll").is_file():
            return False
        ini = game_dir / "ak_native.ini"
        if ini.is_file():
            for line in ini.read_text(encoding="utf-8", errors="ignore").splitlines():
                s = line.strip().lower()
                if s.startswith("enable_illust_fallback="):
                    return s.split("=", 1)[1].strip() in ("1", "true", "yes")
        return True
    return False


def build_combined_script() -> str:
    native_src = NATIVE_JS.read_text(encoding="utf-8")
    idx = native_src.find(IL2CPP_MARKER)
    if idx == -1:
        raise RuntimeError(f"Could not find {IL2CPP_MARKER!r} in {NATIVE_JS}")
    prefix = native_src[: idx + len(IL2CPP_MARKER)] + "})();\n"
    fallback_src = FALLBACK_JS.read_text(encoding="utf-8")
    return prefix + fallback_src


def load_fallback_config(native_delay: int, cfg_path: Path | None = None) -> dict:
    target = cfg_path or (FALLBACK_CFG_PRIMARY if FALLBACK_CFG_PRIMARY.is_file() else FALLBACK_CFG_LEGACY)
    with open(target, encoding="utf-8") as f:
        cfg = json.load(f)
    rel_dir = cfg.get("custom_illust_dir", "assets/custom_illusts")
    abs_dir = Path(rel_dir)
    if not abs_dir.is_absolute():
        abs_dir = (ROOT / rel_dir).resolve()
    return {
        "enabled": bool(cfg.get("enabled", True)),
        "default_fallback_e1": cfg.get(
            "default_fallback_e1", "arts/characters/char_002_amiya/illust_char_002_amiya_1"
        ),
        "default_fallback_e2": cfg.get(
            "default_fallback_e2", "arts/characters/char_002_amiya/illust_char_002_amiya_2"
        ),
        "custom_illust_dir_abs": abs_dir.as_posix(),
        "missing_use_placeholder_png": bool(cfg.get("missing_use_placeholder_png", False)),
        "placeholder_png": cfg.get("placeholder_png", "_placeholder.png"),
        "overrides": dict(cfg.get("overrides") or {}),
        "native_delay": int(native_delay),
    }


def _on_message(message, data):
    print("message [illust_fallback.js]:", message, flush=True)


def run_self_test(script) -> int:
    deadline = time.time() + 20.0
    status = {}
    while time.time() < deadline:
        try:
            status = script.exports_sync.get_status()
            if status.get("hooksReady") or status.get("initError"):
                break
        except Exception as exc:
            status = {"hooksReady": False, "initError": str(exc)}
        time.sleep(0.25)

    if not status.get("hooksReady"):
        print("SELF_TEST_RESULT:", json.dumps({"ok": False, **status}, ensure_ascii=False), flush=True)
        return 1

    result = script.exports_sync.self_test()
    print("SELF_TEST_RESULT:", json.dumps(result, ensure_ascii=False), flush=True)
    return 0 if result.get("ok") else 1


def main() -> int:
    argv = list(sys.argv[1:])
    no_cli = "--no_cli" in argv
    no_illust_fallback = "--no_illust_fallback" in argv
    self_test_illust = "--self_test_illust" in argv

    server_host: str | None = None
    server_port: int | None = None
    forwarded: list[str] = []
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg in ("--no_cli", "--no_illust_fallback", "--self_test_illust"):
            i += 1
            continue
        if arg == "--server_host":
            if i + 1 >= len(argv) or not argv[i + 1].strip():
                raise SystemExit("error: --server_host requires a non-empty value")
            server_host = argv[i + 1].strip()
            i += 2
            continue
        if arg == "--server_port":
            if i + 1 >= len(argv):
                raise SystemExit("error: --server_port requires an integer in 1..65535")
            try:
                parsed_port = int(argv[i + 1])
            except ValueError as exc:
                raise SystemExit(
                    f"error: invalid --server_port value: {argv[i + 1]!r}"
                ) from exc
            if not (1 <= parsed_port <= 65535):
                raise SystemExit(
                    f"error: --server_port must be in 1..65535, got {parsed_port}"
                )
            server_port = parsed_port
            i += 2
            continue
        forwarded.append(arg)
        i += 1

    sys.argv = ["main", *forwarded]

    import openbachelorc.config as ob_config
    import openbachelorc.inject as ob_inject
    import openbachelorc.main as ob_main

    if server_host:
        ob_config.config["host"] = server_host
    if server_port is not None:
        ob_config.config["port"] = server_port
    if server_host or server_port is not None:
        print(
            f"info: using overridden server target http://{ob_config.config['host']}:{ob_config.config['port']}",
            flush=True,
        )

    orig_start_game = ob_inject.start_game

    def wrapped_start_game(emulator_id):
        game = orig_start_game(emulator_id)
        game.illust_fallback_session = None
        game.illust_fallback_script = None
        cfg_path = FALLBACK_CFG_PRIMARY if FALLBACK_CFG_PRIMARY.is_file() else FALLBACK_CFG_LEGACY
        if (
            not no_illust_fallback
            and not self_test_illust
            and is_native_illust_fallback_active()
        ):
            print(
                "info: native ak_bootstrap.dll detected with enable_illust_fallback=1; "
                "skipping Frida illust_fallback.js to avoid double-hooking",
                flush=True,
            )
            return game
        if not no_illust_fallback and cfg_path.is_file() and FALLBACK_JS.is_file():
            fb_cfg = load_fallback_config(ob_config.config.get("native_delay", 2000), cfg_path)
            if fb_cfg["enabled"]:
                script_src = build_combined_script()
                session = game.device.attach(game.pid)
                script = session.create_script(script_src)
                script.on("message", _on_message)
                script.load()
                for k, v in fb_cfg.items():
                    script.post({"type": "conf", "k": k, "v": v})
                game.illust_fallback_session = session
                game.illust_fallback_script = script
                print("info: illust_fallback.js attached", flush=True)
        return game

    ob_inject.start_game = wrapped_start_game
    ob_main.start_game = wrapped_start_game

    if self_test_illust:
        exit_code_holder = {"code": 1}

        def self_test_cli(emulator_id, game):
            if game.illust_fallback_script is None:
                print('SELF_TEST_RESULT: {"ok": false, "error": "illust_fallback not attached"}', flush=True)
                exit_code_holder["code"] = 1
                return
            exit_code_holder["code"] = run_self_test(game.illust_fallback_script)

        ob_main.setup_cli = self_test_cli
        ob_main.main()
        return exit_code_holder["code"]

    if no_cli:
        def keep_alive_cli(emulator_id, game):
            print("info: non-interactive mode, keeping Frida attached", flush=True)
            while True:
                time.sleep(1)

        ob_main.setup_cli = keep_alive_cli

    ob_main.main()
    return 0


if __name__ == "__main__":
    sys.exit(main())
