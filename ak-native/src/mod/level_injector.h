// level_injector.h — Runtime S5 true-engine LevelData JSON hot-injector
// ============================================================================
// Pure IL2CPP reflection (zero hardcoded struct offsets). Runtime payload is
// polled asynchronously by ak::gm_store::RefreshLevelRuntime() from
// GET /api/admin/studio/levels/runtime and forwarded here.
// ============================================================================
#pragma once

#include <cstdint>
#include <string>

#include "mini_json.h"

namespace ak::level_injector {

struct LevelBinding {
    std::string stage_id;
    std::string level_key;
    std::string custom_level_id;
    std::string custom_level_name;
    std::string level_json;
};

struct LevelInjectorSummary {
    bool        il2cpp_ready      = false;
    bool        hooks_installed   = false;
    int         active_hooks      = 0;
    int         total_hooks       = 0;
    int         revision          = 0;
    int         binding_count     = 0;
    uint64_t    inject_hits       = 0;
    uint64_t    inject_errors     = 0;
    std::string last_injected_key;
    std::string last_error;
    std::string deserialize_mode;
};

// Update runtime level bindings from GET /api/admin/studio/levels/runtime JSON payload.
void                 UpdateFromRuntimeJson(const ak::json::Value &root);

// Resolve IL2CPP reflection handles and install LevelUtils::LoadLevel(1) detour.
void                 OnIl2CppReady();

// Thread-safe telemetry snapshot for ImGui panel.
LevelInjectorSummary GetSummary();

// Free pinned GC handles on a thread attached to the IL2CPP domain.
void                 FlushGCHandles();

// Number of detour invocations currently executing (for safe hot-reload drain).
int                  InFlightCount();

// Remove installed detours, free pinned GC handles, and clear all cached state cleanly.
void                 Shutdown();

} // namespace ak::level_injector
