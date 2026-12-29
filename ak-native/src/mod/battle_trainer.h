// battle_trainer.h — Synchronized :8444 TrainerState & local user-hook extension slot
// ============================================================================
// Mirrors openbachelors/admin/trainer_state.py verbatim so toggles and pending
// commands stay synchronized two-way between Web-GM (:8444) and ak_mod.dll.
//
// Built-in command handler:
//   - "reload_illusts" -> triggers ak::illust_fallback::ReloadConfigAndClearCache()
//
// Local user-hook extension slot:
//   Developers experimenting locally can register callbacks via
//   RegisterUserTickHook() / RegisterUserCommandHook() to react to synced
//   TrainerState flags or custom commands on the game thread / worker thread.
// ============================================================================
#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "ak_abi.h"
#include "mini_json.h"

namespace ak::battle_trainer {

struct PendingCommand {
    std::string id;
    std::string command;
    int64_t     ts = 0;
    bool        handled = false;
};

struct TrainerState {
    // ---- Synchronized with openbachelors/admin/trainer_state.py ----
    int32_t revision            = 1;
    bool    zero_cost           = false;
    bool    zero_deploy_cnt     = false;
    bool    deploy_everywhere   = false;
    bool    zero_cooldown       = false;
    bool    unlimited_token     = false;
    bool    no_sp               = false;
    bool    withdraw_everything = false;
    bool    heal_everyone       = false;
    bool    unlimited_ammo      = false;
    bool    instant_kill        = false;
    bool    god_mode            = false;
    float   damage_mult         = 1.0f;
    float   speed_mult          = 1.0f;
    bool    pause_deploy        = false;
    bool    global_range        = false;
    bool    anti_air            = false;
    bool    true_aoe            = false;
    bool    no_ban_card         = false;
    bool    allow_dup_char      = false;
    bool    auto_skill          = false;
    bool    vision              = false;

    // ---- Local runtime status ----
    bool        enabled           = false;
    bool        enable_hotkeys    = false;
    bool        synced            = false;
    bool        il2cpp_ready      = false;
    bool        hooks_installed   = false;
    int32_t     active_hooks      = 0;
    int32_t     total_hooks       = 0;
    bool        in_battle         = false;
    int32_t     pending_count     = 0;
    uint64_t    commands_executed = 0;
    uint64_t    user_tick_count   = 0;
    std::string hook_summary;
    std::string last_command;
    std::string last_error;
    std::vector<PendingCommand> recent_commands;
};

// Local user-hook extension callbacks (optional, for local private-server experiments)
using UserTickCallback    = void (*)(const TrainerState &state);
using UserCommandCallback = bool (*)(const std::string &command, const ak::json::Value &payload);

bool         Init(const AkConfig *cfg);
void         OnIl2CppReady();
void         OnGameThread();
void         OnWorkerTick();
void         SetWantCaptureKeyboard(bool want);
int          InFlightCount();
void         Shutdown();

void         RegisterUserTickHook(UserTickCallback cb);
void         RegisterUserCommandHook(UserCommandCallback cb);
bool         HasUserHooks();

TrainerState GetState();
bool         IsTrainerAllowed();
void         UpdateControls(const TrainerState &desired);
void         ResetLocalDefaults();
bool         TriggerKillAllEnemies();
bool         TriggerWinBattle();

// JSON serialization matching /api/admin/trainer/state verbatim
ak::json::Value ToAdminJsonValue();
std::string     ToAdminJson();
bool            ApplyAdminJsonValue(const ak::json::Value &root);
bool            ApplyAdminJson(const std::string &jsonStr);

// Process a pending command from /api/admin/trainer/state; returns true if handled & ready for ACK
bool            HandlePendingCommand(const std::string &id, const std::string &command,
                                     int64_t ts, const ak::json::Value &payload);

} // namespace ak::battle_trainer
