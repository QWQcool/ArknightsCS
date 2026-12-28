// story_injector.h — Runtime S3 roguelike story hot-injector & custom char names
// ============================================================================
// Pure IL2CPP reflection (zero hardcoded struct offsets). Runtime payload is
// polled asynchronously by ak::gm_store::RefreshStudioRuntime() from
// GET /api/admin/studio/runtime and forwarded here.
// ============================================================================
#pragma once

#include <cstdint>
#include <string>

#include "mini_json.h"

namespace ak::story_injector {

struct SceneOverride {
    std::string title;
    std::string body;
};

struct ChoiceOverride {
    std::string title;
    std::string content;
    std::string hint;
};

struct StoryInjectorSummary {
    bool        il2cpp_ready          = false;
    bool        hooks_installed       = false;
    int         active_hooks          = 0;
    int         total_hooks           = 0;
    int         revision              = 0;
    std::string active_story_id;
    int         scene_override_count  = 0;
    int         choice_override_count = 0;
    int         char_name_count       = 0;
    uint64_t    scene_hits            = 0;
    uint64_t    choice_hits           = 0;
};

// Update runtime overrides from GET /api/admin/studio/runtime JSON payload.
// Also forwards char_names map to ak::dps_meter::UpdateCustomCharNames().
void                 UpdateFromRuntimeJson(const ak::json::Value &root);

// Resolve IL2CPP reflection handles and install roguelike choice UI detours.
void                 OnIl2CppReady();

// Thread-safe telemetry snapshot for ImGui panel.
StoryInjectorSummary GetSummary();

// Look up a custom operator display name by raw char_id (empty if unmapped).
std::string          LookupCharName(const std::string &charId);

// Number of detour invocations currently executing (for safe hot-reload drain).
int                  InFlightCount();

// Remove installed detours and clear all cached handles/state cleanly.
void                 Shutdown();

} // namespace ak::story_injector
