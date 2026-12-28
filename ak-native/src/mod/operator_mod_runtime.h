// operator_mod_runtime.h — Runtime IL2CPP operator stat injection from :8444 mods
// ============================================================================
// Pure IL2CPP reflection (zero hardcoded struct offsets). Rules are pulled
// asynchronously by ak::gm_store::RefreshModSummary() and cached lock-safely
// with an atomic active rule counter for O(1) fast-path skip when idle.
// ============================================================================
#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "il2cpp/il2cpp_types.h"
#include "mini_json.h"

namespace ak::op_mods {

struct OperatorModRule {
    bool  enabled       = true;
    float hp_mult       = 1.0f;
    float atk_mult      = 1.0f;
    float def_mult      = 1.0f;
    float res_add       = 0.0f;
    int   cost_delta    = 0;
    int   block_add     = 0;
    float atk_speed_add = 0.0f;
    float respawn_mult  = 1.0f;
    float sp_cost_mult  = 1.0f;
    int   init_sp_add   = 0;
};

struct ModRuntimeSummary {
    int                      revision            = 0;
    int                      rule_count          = 0;
    int                      injected_unit_count = 0;
    bool                     il2cpp_ready        = false;
    int                      resolved_attr_types = 0;
    std::vector<std::string> active_char_ids;
};

// Update rules from /api/admin/mods/active JSON payload.
// Returns the number of enabled rules stored.
int               UpdateFromActiveModsJson(const ak::json::Value &root);

// Resolve IL2CPP reflection handles & AttributeType enum values.
void              OnIl2CppReady(int64_t fpOneRaw);

// Battle hooks (called on Unity main thread).
void              OnUnitBorn(Il2CppObject *unit);
int32_t           AdjustCardCost(Il2CppObject *card, int32_t origCost);
int64_t           AdjustCardRespawnFp(Il2CppObject *card, int64_t origFp);

// Lifecycle & telemetry.
void              OnBattleStart();
void              OnBattleEnd();
void              Shutdown();
ModRuntimeSummary GetSummary();

} // namespace ak::op_mods
