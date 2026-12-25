// battle_trainer.cpp — Thread-safe :8444 TrainerState sync & user-hook extension slot
#include "battle_trainer.h"
#include "illust_fallback.h"
#include "core/log.h"

#include <algorithm>
#include <mutex>
#include <unordered_set>

namespace ak::battle_trainer {

namespace {

std::mutex                       g_mu;
TrainerState                     g_state;
UserTickCallback                 g_userTickCb = nullptr;
UserCommandCallback              g_userCmdCb = nullptr;
std::unordered_set<std::string>  g_seenUnhandledCmds;

void RecordCommandLocked(const std::string &id, const std::string &command,
                         int64_t ts, bool handled)
{
    g_state.last_command = command;
    if (handled)
        ++g_state.commands_executed;
    g_state.recent_commands.push_back(PendingCommand{id, command, ts, handled});
    if (g_state.recent_commands.size() > 24)
        g_state.recent_commands.erase(g_state.recent_commands.begin());
}

} // namespace

bool Init(const AkConfig *cfg)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_state = TrainerState{};
    g_state.enabled = (!cfg || cfg->enable_battle_trainer != 0);
    g_seenUnhandledCmds.clear();

    if (!g_state.enabled)
    {
        Log("[battle_trainer] disabled by config");
        return true;
    }

    Log("[battle_trainer] initialized (:8444 two-way state sync + local user-hook slot ready)");
    return true;
}

void OnIl2CppReady()
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_state.il2cpp_ready = true;
}

void OnGameThread()
{
    UserTickCallback cb = nullptr;
    TrainerState snap;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_state.enabled || !g_userTickCb)
            return;
        cb = g_userTickCb;
        snap = g_state;
        ++g_state.user_tick_count;
    }
    if (cb)
        cb(snap);
}

void OnWorkerTick()
{
    // Periodic :8444 polling is driven centrally by ak::gm_store::OnWorkerTick().
}

void Shutdown()
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_state.enabled = false;
    g_state.il2cpp_ready = false;
    g_state.synced = false;
    g_userTickCb = nullptr;
    g_userCmdCb = nullptr;
    g_seenUnhandledCmds.clear();
    Log("[battle_trainer] shutdown");
}

void RegisterUserTickHook(UserTickCallback cb)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_userTickCb = cb;
    Log("[battle_trainer] user tick hook %s", cb ? "registered" : "cleared");
}

void RegisterUserCommandHook(UserCommandCallback cb)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_userCmdCb = cb;
    Log("[battle_trainer] user command hook %s", cb ? "registered" : "cleared");
}

bool HasUserHooks()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_userTickCb != nullptr || g_userCmdCb != nullptr;
}

TrainerState GetState()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_state;
}

void UpdateControls(const TrainerState &desired)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_state.zero_cost           = desired.zero_cost;
    g_state.zero_deploy_cnt     = desired.zero_deploy_cnt;
    g_state.deploy_everywhere   = desired.deploy_everywhere;
    g_state.zero_cooldown       = desired.zero_cooldown;
    g_state.unlimited_token     = desired.unlimited_token;
    g_state.no_sp               = desired.no_sp;
    g_state.withdraw_everything = desired.withdraw_everything;
    g_state.heal_everyone       = desired.heal_everyone;
    g_state.unlimited_ammo      = desired.unlimited_ammo;
    g_state.instant_kill        = desired.instant_kill;
    g_state.god_mode            = desired.god_mode;
    g_state.damage_mult         = std::clamp(desired.damage_mult, 0.1f, 1000.0f);
    g_state.speed_mult          = std::clamp(desired.speed_mult, 0.1f, 20.0f);
    g_state.pause_deploy        = desired.pause_deploy;
    g_state.global_range        = desired.global_range;
    g_state.anti_air            = desired.anti_air;
    g_state.true_aoe            = desired.true_aoe;
    g_state.no_ban_card         = desired.no_ban_card;
    g_state.allow_dup_char      = desired.allow_dup_char;
    g_state.auto_skill          = desired.auto_skill;
    g_state.vision              = desired.vision;
}

void ResetLocalDefaults()
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_state.zero_cost           = false;
    g_state.zero_deploy_cnt     = false;
    g_state.deploy_everywhere   = false;
    g_state.zero_cooldown       = false;
    g_state.unlimited_token     = false;
    g_state.no_sp               = false;
    g_state.withdraw_everything = false;
    g_state.heal_everyone       = false;
    g_state.unlimited_ammo      = false;
    g_state.instant_kill        = false;
    g_state.god_mode            = false;
    g_state.damage_mult         = 1.0f;
    g_state.speed_mult          = 1.0f;
    g_state.pause_deploy        = true;
    g_state.global_range        = false;
    g_state.anti_air            = false;
    g_state.true_aoe            = false;
    g_state.no_ban_card         = false;
    g_state.allow_dup_char      = false;
    g_state.auto_skill          = false;
    g_state.vision              = true;
    Log("[battle_trainer] toggles reset to server defaults");
}

ak::json::Value ToAdminJsonValue()
{
    std::lock_guard<std::mutex> lk(g_mu);
    ak::json::Value obj = ak::json::Value::MakeObject();
    obj["zero_cost"]           = g_state.zero_cost;
    obj["zero_deploy_cnt"]     = g_state.zero_deploy_cnt;
    obj["deploy_everywhere"]   = g_state.deploy_everywhere;
    obj["zero_cooldown"]       = g_state.zero_cooldown;
    obj["unlimited_token"]     = g_state.unlimited_token;
    obj["no_sp"]               = g_state.no_sp;
    obj["withdraw_everything"] = g_state.withdraw_everything;
    obj["heal_everyone"]       = g_state.heal_everyone;
    obj["unlimited_ammo"]      = g_state.unlimited_ammo;
    obj["instant_kill"]        = g_state.instant_kill;
    obj["god_mode"]            = g_state.god_mode;
    obj["damage_mult"]         = (double)g_state.damage_mult;
    obj["speed_mult"]          = (double)g_state.speed_mult;
    obj["pause_deploy"]        = g_state.pause_deploy;
    obj["global_range"]        = g_state.global_range;
    obj["anti_air"]            = g_state.anti_air;
    obj["true_aoe"]            = g_state.true_aoe;
    obj["no_ban_card"]         = g_state.no_ban_card;
    obj["allow_dup_char"]      = g_state.allow_dup_char;
    obj["auto_skill"]          = g_state.auto_skill;
    obj["vision"]              = g_state.vision;
    return obj;
}

std::string ToAdminJson()
{
    return ak::json::Dump(ToAdminJsonValue());
}

bool ApplyAdminJsonValue(const ak::json::Value &root)
{
    if (!root.IsObject())
        return false;

    std::lock_guard<std::mutex> lk(g_mu);
    if (root.Has("revision"))            g_state.revision            = root.GetInt("revision", g_state.revision);
    if (root.Has("zero_cost"))           g_state.zero_cost           = root.GetBool("zero_cost", g_state.zero_cost);
    if (root.Has("zero_deploy_cnt"))     g_state.zero_deploy_cnt     = root.GetBool("zero_deploy_cnt", g_state.zero_deploy_cnt);
    if (root.Has("deploy_everywhere"))   g_state.deploy_everywhere   = root.GetBool("deploy_everywhere", g_state.deploy_everywhere);
    if (root.Has("zero_cooldown"))       g_state.zero_cooldown       = root.GetBool("zero_cooldown", g_state.zero_cooldown);
    if (root.Has("unlimited_token"))     g_state.unlimited_token     = root.GetBool("unlimited_token", g_state.unlimited_token);
    if (root.Has("no_sp"))               g_state.no_sp               = root.GetBool("no_sp", g_state.no_sp);
    if (root.Has("withdraw_everything")) g_state.withdraw_everything = root.GetBool("withdraw_everything", g_state.withdraw_everything);
    if (root.Has("heal_everyone"))       g_state.heal_everyone       = root.GetBool("heal_everyone", g_state.heal_everyone);
    if (root.Has("unlimited_ammo"))      g_state.unlimited_ammo      = root.GetBool("unlimited_ammo", g_state.unlimited_ammo);
    if (root.Has("instant_kill"))        g_state.instant_kill        = root.GetBool("instant_kill", g_state.instant_kill);
    if (root.Has("god_mode"))            g_state.god_mode            = root.GetBool("god_mode", g_state.god_mode);
    if (root.Has("damage_mult"))         g_state.damage_mult         = std::clamp(root.GetFloat("damage_mult", g_state.damage_mult), 0.1f, 1000.0f);
    if (root.Has("speed_mult"))          g_state.speed_mult          = std::clamp(root.GetFloat("speed_mult", g_state.speed_mult), 0.1f, 20.0f);
    if (root.Has("pause_deploy"))        g_state.pause_deploy        = root.GetBool("pause_deploy", g_state.pause_deploy);
    if (root.Has("global_range"))        g_state.global_range        = root.GetBool("global_range", g_state.global_range);
    if (root.Has("anti_air"))            g_state.anti_air            = root.GetBool("anti_air", g_state.anti_air);
    if (root.Has("true_aoe"))            g_state.true_aoe            = root.GetBool("true_aoe", g_state.true_aoe);
    if (root.Has("no_ban_card"))         g_state.no_ban_card         = root.GetBool("no_ban_card", g_state.no_ban_card);
    if (root.Has("allow_dup_char"))      g_state.allow_dup_char      = root.GetBool("allow_dup_char", g_state.allow_dup_char);
    if (root.Has("auto_skill"))          g_state.auto_skill          = root.GetBool("auto_skill", g_state.auto_skill);
    if (root.Has("vision"))              g_state.vision              = root.GetBool("vision", g_state.vision);

    if (const auto *pending = root.GetArray("pending_commands"))
        g_state.pending_count = (int32_t)pending->size();
    else
        g_state.pending_count = 0;

    g_state.synced = true;
    g_state.last_error.clear();
    return true;
}

bool ApplyAdminJson(const std::string &jsonStr)
{
    ak::json::Value root;
    if (!ak::json::Parse(jsonStr, root))
        return false;
    return ApplyAdminJsonValue(root);
}

bool HandlePendingCommand(const std::string &id, const std::string &command,
                          int64_t ts, const ak::json::Value &payload)
{
    if (command == "reload_illusts")
    {
        Log("[battle_trainer] executing built-in command 'reload_illusts' (id=%s)", id.c_str());
        ak::illust_fallback::ReloadConfigAndClearCache();
        std::lock_guard<std::mutex> lk(g_mu);
        RecordCommandLocked(id, command, ts, true);
        return true;
    }

    UserCommandCallback cb = nullptr;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        cb = g_userCmdCb;
    }

    if (cb)
    {
        bool ok = cb(command, payload);
        if (ok)
        {
            Log("[battle_trainer] user hook handled command '%s' (id=%s)", command.c_str(), id.c_str());
            std::lock_guard<std::mutex> lk(g_mu);
            RecordCommandLocked(id, command, ts, true);
            return true;
        }
    }

    std::lock_guard<std::mutex> lk(g_mu);
    if (g_seenUnhandledCmds.insert(id).second)
    {
        Log("[battle_trainer] pending command '%s' (id=%s) awaiting local user hook",
            command.c_str(), id.c_str());
        RecordCommandLocked(id, command, ts, false);
    }
    return false;
}

} // namespace ak::battle_trainer
