// mod_config.h — Shared ArknightsCS native configuration constants
// ============================================================================
// Used by both ak_bootstrap.dll (overlay, log_panel) and ak_mod.dll
// (vendored core/* and panels/* toolbox).
// ============================================================================
#pragma once

// ---- Target process ----
#define MOD_GAME_MODULE      "GameAssembly.dll"
#define MOD_GAME_MODULE_WAIT 90
#define MOD_MAIN_IMAGE       "Assembly-CSharp.dll"

// ---- Overlay window ----
#define MOD_PANEL_TITLE      "ArknightsCS Native [INSERT]"
#define MOD_TOGGLE_HINT      "INSERT"
#define MOD_PANEL_W          960.0f
#define MOD_PANEL_H          620.0f

// ---- Log & config files ----
#define MOD_LOG_FILE         L"ak_native.log"
#define MOD_UNLOAD_LOG       L"ak_native_unload.log"
#define MOD_TOOLS_INI        L"ak_tools.ini"
#define MOD_CRASH_LOG        L"ak_native_crash.log"
#define MOD_CONFIG_INI       L"ak_native.ini"

// ---- Process lock & env ----
#define MOD_LOCK_PREFIX      L"Local\\ak_native_lock_"
#define MOD_DIR_ENV          L"AK_NATIVE_DIR"

// ---- Toolbox capacities ----
#define MOD_CLASS_INDEX_MAX  65536
#define MOD_TASKBUS_CAP      1024
#define MOD_MAINQ_CAP        256
#define MOD_WATCH_MAX        256
#define MOD_LOG_LINE_MAX     1024

// ---- Optional main-thread pump (Wave 2 may hook BattleController.Update) ----
#define MOD_MAINTHREAD_CLASS  ""
#define MOD_MAINTHREAD_METHOD ""

// ---- Full CJK glyph coverage for Chinese ImGui UI ----
#ifndef MOD_FONT_FULL_CJK
#define MOD_FONT_FULL_CJK    1
#endif
