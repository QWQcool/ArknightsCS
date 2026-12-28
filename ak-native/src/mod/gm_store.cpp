// gm_store.cpp — Async WinHTTP state store for local :8444 ArknightsCS Admin API
#include "gm_store.h"
#include "admin_client.h"
#include "battle_trainer.h"
#include "level_injector.h"
#include "operator_mod_runtime.h"
#include "story_injector.h"
#include "core/log.h"

#include <algorithm>
#include <atomic>
#include <mutex>

namespace ak::gm_store {

namespace {

std::mutex                 g_mu;
std::atomic<bool>          g_active{false};
std::atomic<bool>          g_statusPollInFlight{false};
std::atomic<bool>          g_trainerPollInFlight{false};
std::atomic<bool>          g_modsPollInFlight{false};
std::atomic<bool>          g_modsEndpointMissing{false};
std::atomic<bool>          g_studioPollInFlight{false};
std::atomic<bool>          g_studioEndpointMissing{false};
std::atomic<bool>          g_levelPollInFlight{false};
std::atomic<bool>          g_levelEndpointMissing{false};
std::atomic<int>           g_tickCounter{0};

ServerStatus                  g_status;
Rlv2State                     g_rlv2;
uint64_t                      g_playerGen = 1;
RelicCatalogSnapshot          g_catalog;
std::string                   g_presetsTheme = "rogue_5";
std::vector<Rlv2Preset>       g_presets;
std::string                   g_endingsTheme;
std::string                   g_endingsReqTheme;
std::vector<Rlv2EndingItem>   g_endings;
std::string                   g_customPresetsTheme;
std::string                   g_customPresetsReqTheme;
std::vector<CustomPresetItem> g_customPresets;
std::vector<SpecialOpItem>    g_specialOps;
std::vector<SnapshotItem>     g_snapshots;
std::vector<ProfileSlotItem>  g_profileSlots;
int                           g_activeModCount = 0;
ToastNotice                   g_toast;

bool                       g_initialStatusLogged = false;
bool                       g_initialTrainerLogged = false;
bool                       g_initialSpecialOpsLogged = false;
int                        g_lastLoggedTrainerRev = -1;

void SetToast(bool ok, const std::string &msg)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_toast.ok = ok;
    g_toast.message = msg;
    ++g_toast.seq;
}

std::string ExtractErrorDetail(const ak::admin_client::HttpResponse &r)
{
    if (!r.body.empty())
    {
        ak::json::Value v;
        if (ak::json::Parse(r.body, v) && v.IsObject())
        {
            std::string detail = v.GetString("detail");
            if (!detail.empty()) return detail;
            std::string err = v.GetString("error");
            if (!err.empty()) return err;
        }
    }
    if (!r.error.empty()) return r.error;
    return "HTTP " + std::to_string(r.status_code);
}

void CapturePlayerContext(std::string &outPlayerId, uint64_t &outGen)
{
    std::lock_guard<std::mutex> lk(g_mu);
    outPlayerId = !g_status.selected_player.empty() ? g_status.selected_player : g_status.default_player;
    outGen = g_playerGen;
}

bool IsPlayerContextCurrentLocked(const std::string &expectedPlayer, uint64_t expectedGen)
{
    if (expectedGen != g_playerGen)
        return false;
    std::string curPlayer = !g_status.selected_player.empty() ? g_status.selected_player : g_status.default_player;
    if (!expectedPlayer.empty() && !curPlayer.empty() && expectedPlayer != curPlayer)
        return false;
    return true;
}

std::string PlayerQuerySuffixFor(const std::string &pid)
{
    if (pid.empty()) return "";
    return "?player_id=" + ak::admin_client::UrlEncode(pid);
}

ak::json::Value WithPlayerId(ak::json::Value obj, const std::string &pid)
{
    if (!obj.IsObject()) obj = ak::json::Value::MakeObject();
    if (!obj.Has("player_id") && !pid.empty())
        obj["player_id"] = pid;
    return obj;
}

AdminConfig ParseAdminConfig(const ak::json::Value &cfgVal)
{
    AdminConfig c;
    c.faketime = cfgVal.GetInt64("faketime", -1);
    c.include_special_ops_in_box = cfgVal.GetBool("include_special_ops_in_box", true);
    c.auto_sl = cfgVal.GetBool("auto_sl", false);
    c.crisis_v2_season = cfgVal.GetString("crisis_v2_season", "");
    c.tower_season = cfgVal.GetString("tower_season", "");
    return c;
}

Rlv2State ParseRlv2State(const ak::json::Value &v)
{
    Rlv2State st;
    st.loaded          = true;
    st.active          = v.GetBool("active", false);
    st.player_id       = v.GetString("player_id", "");
    st.theme           = v.GetString("theme", "");
    st.theme_name      = v.GetString("theme_name", "");
    st.mode            = v.GetString("mode", "NONE");
    st.mode_grade      = v.GetInt("modeGrade", 0);
    st.state           = v.GetString("state", "NONE");
    st.zone            = v.GetInt("zone", 0);
    st.gold            = v.GetInt("gold", 0);
    st.hope            = v.GetInt("hope", 0);
    st.hp_current      = v.GetInt("hp_current", 0);
    st.hp_max          = v.GetInt("hp_max", 0);
    st.shield          = v.GetInt("shield", 0);
    st.capacity        = v.GetInt("capacity", 0);
    st.population_cost = v.GetInt("population_cost", 0);
    st.population_max  = v.GetInt("population_max", 0);
    st.level           = v.GetInt("level", 1);
    st.exp             = v.GetInt("exp", 0);

    if (const auto *ms = v.Find("module_summary"); ms && ms->IsObject())
    {
        auto &m = st.module_summary;
        if (ms->Has("dice"))              { m.has_dice = true;              m.dice = ms->GetInt("dice"); }
        if (ms->Has("sanity"))            { m.has_sanity = true;            m.sanity = ms->GetInt("sanity"); }
        if (ms->Has("chaos"))             { m.has_chaos = true;             m.chaos = ms->GetInt("chaos"); m.chaos_level = ms->GetInt("chaos_level"); }
        if (ms->Has("anti_interference")) { m.has_anti_interference = true; m.anti_interference = ms->GetInt("anti_interference"); }
        if (ms->Has("fragment_count"))    { m.has_fragment = true;          m.fragment_count = ms->GetInt("fragment_count"); m.fragment_total = ms->GetInt("fragment_total"); }
        if (ms->Has("inspiration"))       { m.has_inspiration = true;       m.inspiration = ms->GetInt("inspiration"); }
        if (ms->Has("copper_count") || ms->Has("copper_refresh"))
        {
            m.has_copper = true;
            m.copper_count = ms->GetInt("copper_count");
            m.copper_refresh = ms->GetInt("copper_refresh");
        }
        if (ms->Has("action_point"))      { m.has_action_point = true;      m.action_point = ms->GetInt("action_point"); }
        if (const auto *keys = ms->GetArray("keys"))
        {
            for (const auto &k : *keys)
                m.keys.push_back(k.AsString());
        }
    }

    if (const auto *relics = v.GetArray("relics"))
    {
        st.relics.reserve(relics->size());
        for (const auto &r : *relics)
        {
            Rlv2RelicItem item;
            item.index = r.GetString("index");
            item.id    = r.GetString("id");
            item.name  = r.GetString("name");
            item.usage = r.GetString("usage");
            item.desc  = r.GetString("desc");
            item.count = r.GetInt("count", 1);
            item.layer = r.GetInt("layer", item.count);
            st.relics.push_back(std::move(item));
        }
    }

    if (const auto *chars = v.GetArray("troop_chars"))
    {
        st.troop_chars.reserve(chars->size());
        for (const auto &c : *chars)
        {
            Rlv2TroopChar ch;
            ch.inst_id       = c.GetString("inst_id");
            ch.char_id       = c.GetString("char_id");
            ch.name          = c.GetString("name");
            ch.rarity        = c.GetString("rarity");
            ch.profession    = c.GetString("profession");
            ch.profession_cn = c.GetString("profession_cn");
            ch.evolve        = c.GetInt("evolve", 0);
            ch.level         = c.GetInt("level", 1);
            ch.type          = c.GetString("type", "NORMAL");
            ch.population    = c.GetInt("population", 0);
            st.troop_chars.push_back(std::move(ch));
        }
    }

    if (const auto *pt = v.GetArray("pending_types"))
    {
        for (const auto &p : *pt)
            st.pending_types.push_back(p.AsString());
    }

    if (const auto *rt = v.GetArray("recruit_tickets"))
        st.recruit_ticket_count = (int)rt->size();

    return st;
}

bool ApplyRlv2StateAndSyncTheme(const ak::json::Value &stateVal,
                                const std::string &expectedPlayer,
                                uint64_t expectedGen)
{
    Rlv2State parsed = ParseRlv2State(stateVal);
    std::string activeTheme;
    bool needPresets = false;
    bool needEndings = false;
    bool needCustomPresets = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!IsPlayerContextCurrentLocked(expectedPlayer, expectedGen))
            return false;
        std::string curPlayer = !g_status.selected_player.empty() ? g_status.selected_player : g_status.default_player;
        if (!parsed.player_id.empty() && !curPlayer.empty() && parsed.player_id != curPlayer)
            return false;
        if (parsed.player_id.empty())
            parsed.player_id = !expectedPlayer.empty() ? expectedPlayer : curPlayer;
        parsed.player_gen = expectedGen;
        g_rlv2 = std::move(parsed);
        if (g_rlv2.active && !g_rlv2.theme.empty())
        {
            activeTheme = g_rlv2.theme;
            if (g_rlv2.theme != g_presetsTheme)
                needPresets = true;
            if (g_rlv2.theme != g_endingsTheme && g_rlv2.theme != g_endingsReqTheme)
                needEndings = true;
            if (g_rlv2.theme != g_customPresetsTheme && g_rlv2.theme != g_customPresetsReqTheme)
                needCustomPresets = true;
        }
    }
    if (!activeTheme.empty())
    {
        if (needPresets)
        {
            RefreshPresets(activeTheme);
            SearchRelics(activeTheme, "");
        }
        if (needEndings)
            RefreshEndings(activeTheme);
        if (needCustomPresets)
            RefreshCustomPresets(activeTheme);
    }
    return true;
}

void HandleTrainerResponse(const ak::json::Value &root, bool quiet)
{
    ak::battle_trainer::ApplyAdminJsonValue(root);
    int rev = root.GetInt("revision", 1);

    std::vector<std::string> ackIds;
    int pendingTotal = 0;
    if (const auto *cmds = root.GetArray("pending_commands"))
    {
        pendingTotal = (int)cmds->size();
        for (const auto &c : *cmds)
        {
            std::string cid = c.GetString("id");
            std::string cmd = c.GetString("command");
            int64_t ts      = c.GetInt64("ts", 0);
            const ak::json::Value *pl = c.Find("payload");
            ak::json::Value emptyObj = ak::json::Value::MakeObject();
            if (!cid.empty() && !cmd.empty())
            {
                if (ak::battle_trainer::HandlePendingCommand(cid, cmd, ts, pl ? *pl : emptyObj))
                    ackIds.push_back(cid);
            }
        }
    }

    bool shouldLog = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_initialTrainerLogged || !quiet || rev != g_lastLoggedTrainerRev)
        {
            g_initialTrainerLogged = true;
            g_lastLoggedTrainerRev = rev;
            shouldLog = true;
        }
    }
    if (shouldLog)
    {
        Log("[gm_store] GET /api/admin/trainer/state -> HTTP 200 (rev=%d, pending=%d, acking=%d)",
            rev, pendingTotal, (int)ackIds.size());
    }

    if (!ackIds.empty())
        AckCommands(ackIds);
}

} // namespace

void Init()
{
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_status = ServerStatus{};
        g_rlv2 = Rlv2State{};
        g_playerGen = 1;
        g_rlv2.player_gen = g_playerGen;
        g_catalog = RelicCatalogSnapshot{};
        g_presetsTheme = "rogue_5";
        g_presets.clear();
        g_endingsTheme.clear();
        g_endingsReqTheme.clear();
        g_endings.clear();
        g_customPresetsTheme.clear();
        g_customPresetsReqTheme.clear();
        g_customPresets.clear();
        g_specialOps.clear();
        g_snapshots.clear();
        g_profileSlots.clear();
        g_activeModCount = 0;
        g_toast = ToastNotice{};
        g_initialStatusLogged = false;
        g_initialTrainerLogged = false;
        g_initialSpecialOpsLogged = false;
        g_lastLoggedTrainerRev = -1;
    }
    g_tickCounter.store(0, std::memory_order_relaxed);
    g_statusPollInFlight.store(false);
    g_trainerPollInFlight.store(false);
    g_modsPollInFlight.store(false);
    g_modsEndpointMissing.store(false);
    g_studioPollInFlight.store(false);
    g_studioEndpointMissing.store(false);
    g_levelPollInFlight.store(false);
    g_levelEndpointMissing.store(false);
    g_active.store(true);

    Log("[gm_store] initialized — kicking off initial :8444 bootstrap fetches");
    RefreshStatusAndConfig(false);
    SyncTrainerState(false);
    RefreshSpecialOps(false);
    RefreshPresets("rogue_5");
    RefreshEndings("rogue_5");
    RefreshCustomPresets("rogue_5");
    RefreshProfileSlots(true);
    RefreshModSummary(true);
    RefreshStudioRuntime(true);
    RefreshLevelRuntime(true);
    SearchRelics("rogue_5", "");
}

void OnWorkerTick()
{
    if (!g_active.load()) return;

    int tick = g_tickCounter.fetch_add(1, std::memory_order_relaxed) + 1;
    // Every 2.0s (20 ticks x 100ms): poll /api/admin/trainer/state (non-blocking)
    if (tick % 20 == 0)
    {
        SyncTrainerState(true);
    }
    // Every 10.0s (100 ticks x 100ms): refresh /api/admin/status
    if (tick % 100 == 0)
    {
        RefreshStatusAndConfig(true);
    }
    // Every 30.0s (300 ticks x 100ms): refresh active operator mod count & studio runtime if available
    if (tick % 300 == 0)
    {
        bool connected = false;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            connected = g_status.connected;
        }
        if (connected)
        {
            if (!g_modsEndpointMissing.load())
                RefreshModSummary(true);
            if (!g_studioEndpointMissing.load())
                RefreshStudioRuntime(true);
            if (!g_levelEndpointMissing.load())
                RefreshLevelRuntime(true);
        }
    }
}

void StopCallbacks()
{
    g_active.store(false, std::memory_order_release);
}

void Shutdown()
{
    StopCallbacks();
    g_statusPollInFlight.store(false);
    g_trainerPollInFlight.store(false);
    g_modsPollInFlight.store(false);
    g_studioPollInFlight.store(false);
    g_levelPollInFlight.store(false);
    Log("[gm_store] shutdown");
}

void SetSelectedPlayer(const std::string &playerId)
{
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_status.selected_player = playerId;
        ++g_playerGen;
        // 切换玩家时立即失效旧缓存，阻断旧状态误写新存档
        g_rlv2 = Rlv2State{};
        g_rlv2.player_id = playerId;
        g_rlv2.player_gen = g_playerGen;
        g_snapshots.clear();
        g_profileSlots.clear();
    }
    RefreshRlv2State(false);
    RefreshSnapshots(false);
    RefreshProfileSlots(true);
}

std::string GetSelectedPlayer()
{
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_status.selected_player.empty())
        return g_status.selected_player;
    return g_status.default_player;
}

uint64_t GetPlayerGeneration()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_playerGen;
}

void OnAdminUrlChanged()
{
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_status.connected = false;
        g_status.last_error.clear();
        g_status.players.clear();
        g_status.default_player.clear();
        g_status.selected_player.clear();
        ++g_playerGen;
        g_rlv2 = Rlv2State{};
        g_rlv2.player_gen = g_playerGen;
        g_snapshots.clear();
        g_profileSlots.clear();
    }
    g_statusPollInFlight.store(false);
    g_trainerPollInFlight.store(false);
    g_modsPollInFlight.store(false);
    g_modsEndpointMissing.store(false);
    g_studioPollInFlight.store(false);
    g_studioEndpointMissing.store(false);
    g_levelPollInFlight.store(false);
    g_levelEndpointMissing.store(false);
}

void RefreshStatusAndConfig(bool quiet)
{
    if (!g_active.load()) return;
    if (quiet && g_statusPollInFlight.exchange(true)) return;
    if (!quiet) g_statusPollInFlight.store(true);

    ak::admin_client::GetAsync("/api/admin/status", [quiet](const ak::admin_client::HttpResponse &r) {
        g_statusPollInFlight.store(false);
        if (!g_active.load()) return;

        if (!r.ok)
        {
            bool wasConnected = false;
            bool shouldLog = false;
            {
                std::lock_guard<std::mutex> lk(g_mu);
                wasConnected = g_status.connected;
                g_status.connected = false;
                g_status.last_error = ExtractErrorDetail(r);
                if (!quiet || wasConnected || !g_initialStatusLogged)
                {
                    g_initialStatusLogged = true;
                    shouldLog = true;
                }
            }
            if (shouldLog)
                Log("[gm_store] WARN: GET /api/admin/status failed (%s)", r.error.c_str());
            return;
        }

        ak::json::Value root;
        if (!ak::json::Parse(r.body, root) || !root.IsObject())
        {
            Log("[gm_store] WARN: /api/admin/status returned invalid JSON");
            return;
        }

        bool firstConnect = false;
        int playerCount = 0;
        std::string defPlayer;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            firstConnect = !g_status.connected;
            g_status.connected = true;
            g_status.last_error.clear();
            g_status.game_port = root.GetInt("game_port", 8443);
            g_status.admin_port = root.GetInt("admin_port", 8444);
            g_status.default_player = root.GetString("default_player", "");
            g_status.trainer_enabled_count = root.GetInt("trainer_enabled_count", 0);

            g_status.players.clear();
            if (const auto *pl = root.GetArray("players"))
            {
                for (const auto &p : *pl)
                    g_status.players.push_back(p.AsString());
            }
            if (g_status.selected_player.empty() && !g_status.default_player.empty())
            {
                g_status.selected_player = g_status.default_player;
                ++g_playerGen;
                g_rlv2 = Rlv2State{};
                g_rlv2.player_id = g_status.selected_player;
                g_rlv2.player_gen = g_playerGen;
            }

            if (const auto *cfg = root.Find("config"); cfg && cfg->IsObject())
                g_status.config = ParseAdminConfig(*cfg);

            playerCount = (int)g_status.players.size();
            defPlayer = g_status.default_player;
        }

        bool shouldLog = false;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            if (!g_initialStatusLogged || !quiet || firstConnect)
            {
                g_initialStatusLogged = true;
                shouldLog = true;
            }
        }
        if (shouldLog)
        {
            Log("[gm_store] GET /api/admin/status -> HTTP %d (players=%d, default=%s)",
                r.status_code, playerCount, defPlayer.empty() ? "-" : defPlayer.c_str());
        }

        if (firstConnect || !quiet)
        {
            // Also fetch /api/admin/config, active rlv2 state, and snapshots
            ak::admin_client::GetAsync("/api/admin/config", [](const ak::admin_client::HttpResponse &cr) {
                if (!g_active.load() || !cr.ok) return;
                ak::json::Value cv;
                if (ak::json::Parse(cr.body, cv) && cv.IsObject())
                {
                    if (const auto *cfg = cv.Find("config"); cfg && cfg->IsObject())
                    {
                        std::lock_guard<std::mutex> lk(g_mu);
                        g_status.config = ParseAdminConfig(*cfg);
                    }
                }
            });
            RefreshRlv2State(quiet);
            RefreshSnapshots(quiet);
            RefreshProfileSlots(true);
            if (!quiet)
            {
                g_modsEndpointMissing.store(false);
                g_studioEndpointMissing.store(false);
                g_levelEndpointMissing.store(false);
            }
            if (!g_modsEndpointMissing.load())
                RefreshModSummary(true);
            if (!g_studioEndpointMissing.load())
                RefreshStudioRuntime(true);
            if (!g_levelEndpointMissing.load())
                RefreshLevelRuntime(true);
        }
    });
}

void UpdateConfig(const ak::json::Value &patch)
{
    if (!g_active.load()) return;
    ak::admin_client::PostJsonAsync("/api/admin/config", ak::json::Dump(patch),
        [](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                std::string err = ExtractErrorDetail(r);
                SetToast(false, "更新全局配置失败: " + err);
                Log("[gm_store] WARN: POST /api/admin/config -> %s", err.c_str());
                return;
            }
            ak::json::Value v;
            if (ak::json::Parse(r.body, v) && v.IsObject())
            {
                if (const auto *cfg = v.Find("config"); cfg && cfg->IsObject())
                {
                    std::lock_guard<std::mutex> lk(g_mu);
                    g_status.config = ParseAdminConfig(*cfg);
                }
            }
            SetToast(true, "全局配置已保存 (:8444)");
            Log("[gm_store] POST /api/admin/config -> HTTP %d OK", r.status_code);
        });
}

void RefreshRlv2State(bool quiet)
{
    if (!g_active.load()) return;
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    std::string path = "/api/admin/rlv2/state" + PlayerQuerySuffixFor(reqPlayer);
    ak::admin_client::GetAsync(path, [quiet, reqPlayer, reqGen](const ak::admin_client::HttpResponse &r) {
        if (!g_active.load()) return;
        if (!r.ok)
        {
            if (!quiet)
                SetToast(false, "刷新肉鸽状态失败: " + ExtractErrorDetail(r));
            return;
        }
        ak::json::Value v;
        if (!ak::json::Parse(r.body, v) || !v.IsObject())
        {
            if (!quiet)
                SetToast(false, "刷新肉鸽状态失败: 响应 JSON 无效");
            return;
        }
        if (ApplyRlv2StateAndSyncTheme(v, reqPlayer, reqGen) && !quiet)
        {
            Log("[gm_store] GET /api/admin/rlv2/state -> HTTP %d (active=%d, theme=%s)",
                r.status_code, v.GetBool("active") ? 1 : 0, v.GetString("theme", "-").c_str());
        }
    });
}

void MutateRlv2Property(const ak::json::Value &patch)
{
    if (!g_active.load()) return;
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    if (patch.Has("player_id"))
    {
        std::string explicitPid = patch.GetString("player_id");
        if (!explicitPid.empty())
        {
            if (!reqPlayer.empty() && explicitPid != reqPlayer)
            {
                SetToast(false, "修改已取消：当前选中的玩家已切换");
                return;
            }
            reqPlayer = explicitPid;
        }
    }
    ak::json::Value body = WithPlayerId(patch, reqPlayer);
    ak::admin_client::PostJsonAsync("/api/admin/rlv2/property", ak::json::Dump(body),
        [reqPlayer, reqGen](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                std::string err = ExtractErrorDetail(r);
                SetToast(false, "修改肉鸽数值失败: " + err);
                return;
            }
            ak::json::Value v;
            if (!ak::json::Parse(r.body, v) || !v.IsObject())
            {
                SetToast(false, "修改肉鸽数值失败: 响应 JSON 无效");
                Log("[gm_store] WARN: POST /api/admin/rlv2/property returned invalid JSON");
                return;
            }
            ApplyRlv2StateAndSyncTheme(v, reqPlayer, reqGen);
            SetToast(true, "肉鸽数值已更新（游戏中刷新界面生效）");
            Log("[gm_store] POST /api/admin/rlv2/property -> HTTP %d OK", r.status_code);
        });
}

void SearchRelics(const std::string &theme, const std::string &query)
{
    if (!g_active.load()) return;
    std::string th = theme.empty() ? "rogue_5" : theme;
    std::string path = "/api/admin/rlv2/catalog?theme=" + ak::admin_client::UrlEncode(th) +
                       "&q=" + ak::admin_client::UrlEncode(query) +
                       "&kind=relic&limit=60";
    ak::admin_client::GetAsync(path, [th, query](const ak::admin_client::HttpResponse &r) {
        if (!g_active.load()) return;
        if (!r.ok)
        {
            SetToast(false, "搜索藏品失败: " + ExtractErrorDetail(r));
            return;
        }
        ak::json::Value v;
        if (!ak::json::Parse(r.body, v) || !v.IsObject()) return;

        RelicCatalogSnapshot snap;
        snap.theme = v.GetString("theme", th);
        snap.query = query;
        snap.total = v.GetInt("total", 0);
        if (const auto *items = v.GetArray("items"))
        {
            snap.items.reserve(items->size());
            for (const auto &it : *items)
            {
                Rlv2RelicItem ri;
                ri.id       = it.GetString("id");
                ri.name     = it.GetString("name");
                ri.type     = it.GetString("type");
                ri.sub_type = it.GetString("subType");
                ri.rarity   = it.GetString("rarity");
                ri.usage    = it.GetString("usage");
                ri.desc     = it.GetString("desc");
                snap.items.push_back(std::move(ri));
            }
        }
        std::lock_guard<std::mutex> lk(g_mu);
        g_catalog = std::move(snap);
    });
}

void RefreshPresets(const std::string &theme)
{
    if (!g_active.load()) return;
    std::string th = theme.empty() ? "rogue_5" : theme;
    std::string path = "/api/admin/rlv2/presets?theme=" + ak::admin_client::UrlEncode(th);
    ak::admin_client::GetAsync(path, [th](const ak::admin_client::HttpResponse &r) {
        if (!g_active.load() || !r.ok) return;
        ak::json::Value v;
        if (!ak::json::Parse(r.body, v) || !v.IsObject()) return;

        std::vector<Rlv2Preset> list;
        if (const auto *presets = v.GetArray("presets"))
        {
            list.reserve(presets->size());
            for (const auto &p : *presets)
            {
                Rlv2Preset pr;
                pr.id   = p.GetString("id");
                pr.name = p.GetString("name");
                pr.desc = p.GetString("desc");
                if (const auto *rids = p.GetArray("relic_ids"))
                    for (const auto &rid : *rids)
                        pr.relic_ids.push_back(rid.AsString());
                if (const auto *rels = p.GetArray("relics"))
                    for (const auto &rel : *rels)
                        pr.relic_names.push_back(rel.GetString("name"));
                list.push_back(std::move(pr));
            }
        }
        std::lock_guard<std::mutex> lk(g_mu);
        g_presetsTheme = v.GetString("theme", th);
        g_presets = std::move(list);
    });
}

void RefreshEndings(const std::string &theme)
{
    if (!g_active.load()) return;
    std::string th = theme.empty() ? "rogue_5" : theme;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_endingsReqTheme = th;
    }
    std::string path = "/api/admin/rlv2/endings?theme=" + ak::admin_client::UrlEncode(th);
    ak::admin_client::GetAsync(path, [th, path](const ak::admin_client::HttpResponse &r) {
        if (!g_active.load()) return;
        if (!r.ok)
        {
            {
                std::lock_guard<std::mutex> lk(g_mu);
                if (g_endingsReqTheme == th) g_endingsReqTheme.clear();
            }
            Log("[gm_store] WARN: GET %s -> %s", path.c_str(), ExtractErrorDetail(r).c_str());
            return;
        }
        ak::json::Value v;
        if (!ak::json::Parse(r.body, v) || !v.IsObject()) return;

        std::vector<Rlv2EndingItem> list;
        if (const auto *endings = v.GetArray("endings"))
        {
            list.reserve(endings->size());
            for (const auto &e : *endings)
            {
                Rlv2EndingItem item;
                item.id   = e.GetString("id");
                item.name = e.GetString("name", item.id);
                item.desc = e.GetString("desc");
                if (const auto *rr = e.GetArray("recommended_relics"))
                    item.trigger_relic_count = (int)rr->size();
                else
                    item.trigger_relic_count = e.GetInt("trigger_relic_count", 0);
                list.push_back(std::move(item));
            }
        }
        std::lock_guard<std::mutex> lk(g_mu);
        g_endingsTheme = v.GetString("theme", th);
        g_endings = std::move(list);
    });
}

void LockEnding(const std::string &endingId, bool grantTriggerRelics)
{
    if (!g_active.load() || endingId.empty()) return;
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    ak::json::Value body = WithPlayerId(ak::json::Value::MakeObject(), reqPlayer);
    body["ending_id"] = endingId;
    body["grant_trigger_relics"] = grantTriggerRelics;
    ak::admin_client::PostJsonAsync("/api/admin/rlv2/ending", ak::json::Dump(body),
        [endingId, reqPlayer, reqGen](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "锁定结局失败: " + ExtractErrorDetail(r));
                return;
            }
            int granted = 0;
            ak::json::Value v;
            if (ak::json::Parse(r.body, v) && v.IsObject())
            {
                if (const auto *gr = v.GetArray("granted_relics"))
                    granted = (int)gr->size();
                if (const auto *st = v.Find("state"); st && st->IsObject())
                    ApplyRlv2StateAndSyncTheme(*st, reqPlayer, reqGen);
            }
            if (granted > 0)
                SetToast(true, "已锁定结局: " + endingId + "（已注入 " + std::to_string(granted) + " 件前置藏品）");
            else
                SetToast(true, "已锁定结局: " + endingId + "（游戏中刷新界面生效）");
            Log("[gm_store] POST /api/admin/rlv2/ending (%s) -> HTTP %d OK",
                endingId.c_str(), r.status_code);
        });
}

void RefreshCustomPresets(const std::string &theme)
{
    if (!g_active.load()) return;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_customPresetsReqTheme = theme;
    }
    std::string path = "/api/admin/rlv2/custom-presets";
    if (!theme.empty())
        path += "?theme=" + ak::admin_client::UrlEncode(theme);
    ak::admin_client::GetAsync(path, [theme](const ak::admin_client::HttpResponse &r) {
        if (!g_active.load()) return;
        if (!r.ok)
        {
            std::lock_guard<std::mutex> lk(g_mu);
            if (g_customPresetsReqTheme == theme) g_customPresetsReqTheme.clear();
            return;
        }
        ak::json::Value v;
        if (!ak::json::Parse(r.body, v) || !v.IsObject()) return;

        std::vector<CustomPresetItem> list;
        if (const auto *presets = v.GetArray("presets"))
        {
            list.reserve(presets->size());
            for (const auto &p : *presets)
            {
                CustomPresetItem cp;
                cp.id    = p.GetString("id");
                cp.name  = p.GetString("name");
                cp.theme = p.GetString("theme");
                cp.desc  = p.GetString("desc");
                if (const auto *rids = p.GetArray("relic_ids"))
                {
                    cp.relic_ids.reserve(rids->size());
                    for (const auto &rid : *rids)
                        cp.relic_ids.push_back(rid.AsString());
                }
                list.push_back(std::move(cp));
            }
        }
        std::lock_guard<std::mutex> lk(g_mu);
        g_customPresetsTheme = theme;
        g_customPresets = std::move(list);
    });
}

void SaveCustomPreset(const std::string &name, const std::string &theme,
                      const std::vector<std::string> &relicIds)
{
    if (!g_active.load()) return;
    if (name.empty())
    {
        SetToast(false, "请先输入自定义预设名称");
        return;
    }
    if (relicIds.empty())
    {
        SetToast(false, "当前肉鸽局暂无可保存的藏品");
        return;
    }
    std::string th = theme.empty() ? "rogue_5" : theme;
    ak::json::Value body = ak::json::Value::MakeObject();
    body["name"] = name;
    body["theme"] = th;
    ak::json::Value rids = ak::json::Value::MakeArray();
    for (const auto &rid : relicIds)
        rids.Push(rid);
    body["relic_ids"] = std::move(rids);
    body["desc"] = "";

    ak::admin_client::PostJsonAsync("/api/admin/rlv2/custom-presets", ak::json::Dump(body),
        [name, th](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "保存自定义预设失败: " + ExtractErrorDetail(r));
                return;
            }
            SetToast(true, "已保存自定义藏品预设: " + name);
            Log("[gm_store] POST /api/admin/rlv2/custom-presets -> HTTP %d OK", r.status_code);
            RefreshCustomPresets(th);
        });
}

void ApplyCustomPreset(const std::string &presetId)
{
    if (!g_active.load() || presetId.empty()) return;
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    ak::json::Value body = WithPlayerId(ak::json::Value::MakeObject(), reqPlayer);
    std::string path = "/api/admin/rlv2/custom-presets/" +
                       ak::admin_client::UrlEncode(presetId) + "/apply";
    ak::admin_client::PostJsonAsync(path, ak::json::Dump(body),
        [presetId, reqPlayer, reqGen](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "应用自定义预设失败: " + ExtractErrorDetail(r));
                return;
            }
            int added = 0;
            ak::json::Value v;
            if (ak::json::Parse(r.body, v) && v.IsObject())
            {
                if (const auto *ad = v.GetArray("added"))
                    added = (int)ad->size();
                if (const auto *st = v.Find("state"); st && st->IsObject())
                    ApplyRlv2StateAndSyncTheme(*st, reqPlayer, reqGen);
            }
            SetToast(true, "已应用自定义预设（新增 " + std::to_string(added) + " 件藏品）");
            Log("[gm_store] POST custom-preset/%s/apply -> HTTP %d OK",
                presetId.c_str(), r.status_code);
        });
}

void DeleteCustomPreset(const std::string &presetId)
{
    if (!g_active.load() || presetId.empty()) return;
    std::string refreshTheme;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        refreshTheme = g_customPresetsTheme;
    }
    std::string path = "/api/admin/rlv2/custom-presets/" +
                       ak::admin_client::UrlEncode(presetId);
    ak::admin_client::DeleteAsync(path, [presetId, refreshTheme](const ak::admin_client::HttpResponse &r) {
        if (!g_active.load()) return;
        if (!r.ok)
        {
            SetToast(false, "删除自定义预设失败: " + ExtractErrorDetail(r));
            return;
        }
        SetToast(true, "已删除自定义预设: " + presetId);
        Log("[gm_store] DELETE custom-preset/%s -> HTTP %d OK",
            presetId.c_str(), r.status_code);
        RefreshCustomPresets(refreshTheme);
    });
}

void MutateRelics(const ak::json::Value &req)
{
    if (!g_active.load()) return;
    std::string action = req.GetString("action");
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    ak::json::Value body = WithPlayerId(req, reqPlayer);
    ak::admin_client::PostJsonAsync("/api/admin/rlv2/relics", ak::json::Dump(body),
        [action, reqPlayer, reqGen](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "藏品操作失败: " + ExtractErrorDetail(r));
                return;
            }
            ak::json::Value v;
            if (!ak::json::Parse(r.body, v) || !v.IsObject())
            {
                SetToast(false, "藏品操作失败: 响应 JSON 无效");
                return;
            }
            if (const auto *st = v.Find("state"); st && st->IsObject())
                ApplyRlv2StateAndSyncTheme(*st, reqPlayer, reqGen);
            if (action == "apply_preset")
                SetToast(true, "爽玩藏品套装已发放！");
            else if (action == "remove")
                SetToast(true, "已移除藏品");
            else if (action == "set_layer")
                SetToast(true, "已调整藏品层数");
            else
                SetToast(true, "已添加藏品");
            Log("[gm_store] POST /api/admin/rlv2/relics (%s) -> HTTP %d OK", action.c_str(), r.status_code);
        });
}

void RefreshSpecialOps(bool quiet)
{
    if (!g_active.load()) return;
    ak::admin_client::GetAsync("/api/admin/special-ops", [quiet](const ak::admin_client::HttpResponse &r) {
        if (!g_active.load()) return;
        if (!r.ok)
        {
            bool shouldLog = false;
            {
                std::lock_guard<std::mutex> lk(g_mu);
                if (!quiet || !g_initialSpecialOpsLogged)
                {
                    g_initialSpecialOpsLogged = true;
                    shouldLog = true;
                }
            }
            if (shouldLog)
                Log("[gm_store] WARN: GET /api/admin/special-ops failed (%s)", r.error.c_str());
            return;
        }
        ak::json::Value v;
        if (!ak::json::Parse(r.body, v) || !v.IsObject()) return;

        std::vector<SpecialOpItem> list;
        if (const auto *items = v.GetArray("items"))
        {
            list.reserve(items->size());
            for (const auto &it : *items)
            {
                SpecialOpItem op;
                op.char_id            = it.GetString("char_id");
                op.name               = it.GetString("name");
                op.appellation        = it.GetString("appellation");
                op.rarity             = it.GetString("rarity");
                op.stars              = it.GetInt("stars", 3);
                op.profession         = it.GetString("profession");
                op.profession_cn      = it.GetString("profession_cn");
                op.skills_count       = it.GetInt("skills_count", 0);
                op.max_evolve         = it.GetInt("max_evolve", 0);
                op.max_level          = it.GetInt("max_level", 1);
                op.has_missing_e2_art = it.GetBool("has_missing_e2_art", false);
                op.group              = it.GetString("group");
                list.push_back(std::move(op));
            }
        }
        int total = (int)list.size();
        bool shouldLog = false;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            g_specialOps = std::move(list);
            if (!g_initialSpecialOpsLogged || !quiet)
            {
                g_initialSpecialOpsLogged = true;
                shouldLog = true;
            }
        }
        if (shouldLog)
            Log("[gm_store] GET /api/admin/special-ops -> HTTP %d (total=%d)", r.status_code, total);
    });
}

void MutateTroop(const ak::json::Value &req)
{
    if (!g_active.load()) return;
    std::string action = req.GetString("action");
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    ak::json::Value body = WithPlayerId(req, reqPlayer);
    ak::admin_client::PostJsonAsync("/api/admin/rlv2/troop", ak::json::Dump(body),
        [action, reqPlayer, reqGen](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "队伍操作失败: " + ExtractErrorDetail(r));
                return;
            }
            ak::json::Value v;
            std::string name;
            if (!ak::json::Parse(r.body, v) || !v.IsObject())
            {
                SetToast(false, "队伍操作失败: 响应 JSON 无效");
                return;
            }
            name = v.GetString("name");
            if (const auto *st = v.Find("state"); st && st->IsObject())
                ApplyRlv2StateAndSyncTheme(*st, reqPlayer, reqGen);
            if (action == "max_all")
                SetToast(true, "全队已一键满级精二专三满模组！");
            else if (action == "inject_char")
                SetToast(true, "已免费精二入队: " + (name.empty() ? "干员" : name));
            else if (action == "remove_char")
                SetToast(true, "已移出肉鸽队伍");
            else
                SetToast(true, "队伍修改完成");
            Log("[gm_store] POST /api/admin/rlv2/troop (%s) -> HTTP %d OK", action.c_str(), r.status_code);
        });
}

void GrantTicketOrRefreshShop(const ak::json::Value &req)
{
    if (!g_active.load()) return;
    std::string action = req.GetString("action", "grant");
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    ak::json::Value body = WithPlayerId(req, reqPlayer);
    ak::admin_client::PostJsonAsync("/api/admin/rlv2/tickets", ak::json::Dump(body),
        [action, reqPlayer, reqGen](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "招募券/商店操作失败: " + ExtractErrorDetail(r));
                return;
            }
            ak::json::Value v;
            if (!ak::json::Parse(r.body, v) || !v.IsObject())
            {
                SetToast(false, "招募券/商店操作失败: 响应 JSON 无效");
                return;
            }
            if (const auto *st = v.Find("state"); st && st->IsObject())
                ApplyRlv2StateAndSyncTheme(*st, reqPlayer, reqGen);
            if (action == "free_shop_refresh")
                SetToast(true, "已免费刷新当前商店并重置商品折扣！");
            else
                SetToast(true, "已发放招募券！");
            Log("[gm_store] POST /api/admin/rlv2/tickets (%s) -> HTTP %d OK", action.c_str(), r.status_code);
        });
}

void RefreshSnapshots(bool quiet)
{
    if (!g_active.load()) return;
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    std::string path = "/api/admin/rlv2/snapshots" + PlayerQuerySuffixFor(reqPlayer);
    ak::admin_client::GetAsync(path, [quiet, reqPlayer, reqGen](const ak::admin_client::HttpResponse &r) {
        if (!g_active.load()) return;
        if (!r.ok)
        {
            if (!quiet)
                SetToast(false, "读取 SL 快照列表失败: " + ExtractErrorDetail(r));
            return;
        }
        ak::json::Value v;
        if (!ak::json::Parse(r.body, v) || !v.IsObject()) return;

        std::vector<SnapshotItem> list;
        if (const auto *snaps = v.GetArray("snapshots"))
        {
            list.reserve(snaps->size());
            for (const auto &s : *snaps)
            {
                SnapshotItem item;
                item.id          = s.GetString("id");
                item.player_id   = s.GetString("player_id");
                item.name        = s.GetString("name");
                item.is_auto     = s.GetBool("auto", false);
                item.reason      = s.GetString("reason");
                item.theme       = s.GetString("theme");
                item.mode        = s.GetString("mode");
                item.mode_grade  = s.GetInt("mode_grade", 0);
                item.zone        = s.GetInt("zone", 0);
                item.gold        = s.GetInt("gold", 0);
                item.hope        = s.GetInt("hope", 0);
                item.hp_current  = s.GetInt("hp_current", 0);
                item.hp_max      = s.GetInt("hp_max", 0);
                item.shield      = s.GetInt("shield", 0);
                item.relic_count = s.GetInt("relic_count", 0);
                item.char_count  = s.GetInt("char_count", 0);
                item.created_at  = s.GetInt64("created_at", 0);
                list.push_back(std::move(item));
            }
        }
        std::lock_guard<std::mutex> lk(g_mu);
        if (!IsPlayerContextCurrentLocked(reqPlayer, reqGen))
            return;
        g_snapshots = std::move(list);
    });
}

void SaveSnapshot(const std::string &name)
{
    if (!g_active.load()) return;
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    ak::json::Value body = WithPlayerId(ak::json::Value::MakeObject(), reqPlayer);
    body["name"] = name;
    ak::admin_client::PostJsonAsync("/api/admin/rlv2/snapshots", ak::json::Dump(body),
        [](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "保存 SL 快照失败: " + ExtractErrorDetail(r));
                return;
            }
            SetToast(true, "已保存当前肉鸽 SL 快照！");
            Log("[gm_store] POST /api/admin/rlv2/snapshots -> HTTP %d OK", r.status_code);
            RefreshSnapshots(true);
        });
}

void RestoreSnapshot(const std::string &snapId)
{
    if (!g_active.load() || snapId.empty()) return;
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    ak::json::Value body = WithPlayerId(ak::json::Value::MakeObject(), reqPlayer);
    std::string path = "/api/admin/rlv2/snapshots/" + ak::admin_client::UrlEncode(snapId) + "/restore";
    ak::admin_client::PostJsonAsync(path, ak::json::Dump(body),
        [snapId, reqPlayer, reqGen](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "恢复 SL 快照失败: " + ExtractErrorDetail(r));
                return;
            }
            ak::json::Value v;
            if (ak::json::Parse(r.body, v) && v.IsObject())
            {
                if (const auto *st = v.Find("state"); st && st->IsObject())
                    ApplyRlv2StateAndSyncTheme(*st, reqPlayer, reqGen);
            }
            SetToast(true, "已读档恢复快照: " + snapId + "（重进肉鸽界面生效）");
            Log("[gm_store] POST %s -> HTTP %d OK", snapId.c_str(), r.status_code);
        });
}

void DeleteSnapshot(const std::string &snapId)
{
    if (!g_active.load() || snapId.empty()) return;
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    std::string path = "/api/admin/rlv2/snapshots/" + ak::admin_client::UrlEncode(snapId) + PlayerQuerySuffixFor(reqPlayer);
    ak::admin_client::DeleteAsync(path, [snapId](const ak::admin_client::HttpResponse &r) {
        if (!g_active.load()) return;
        if (!r.ok)
        {
            SetToast(false, "删除 SL 快照失败: " + ExtractErrorDetail(r));
            return;
        }
        SetToast(true, "已删除快照: " + snapId);
        Log("[gm_store] DELETE /api/admin/rlv2/snapshots/%s -> HTTP %d OK", snapId.c_str(), r.status_code);
        RefreshSnapshots(true);
    });
}

void RefreshProfileSlots(bool quiet)
{
    if (!g_active.load()) return;
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    std::string path = "/api/admin/slots" + PlayerQuerySuffixFor(reqPlayer);
    ak::admin_client::GetAsync(path, [quiet, reqPlayer, reqGen](const ak::admin_client::HttpResponse &r) {
        if (!g_active.load()) return;
        if (!r.ok)
        {
            if (!quiet)
                SetToast(false, "读取存档槽位列表失败: " + ExtractErrorDetail(r));
            return;
        }
        ak::json::Value v;
        if (!ak::json::Parse(r.body, v) || !v.IsObject()) return;

        std::vector<ProfileSlotItem> list;
        if (const auto *slots = v.GetArray("slots"))
        {
            list.reserve(slots->size());
            for (const auto &s : *slots)
            {
                ProfileSlotItem item;
                item.slot_id    = s.GetString("slot_id");
                item.name       = s.GetString("name", item.slot_id);
                item.kind       = s.GetString("kind", "snapshot");
                item.note       = s.GetString("note");
                item.char_count = s.GetInt("char_count", 0);
                item.updated_at = s.GetInt64("updated_at", 0);
                list.push_back(std::move(item));
            }
        }
        std::lock_guard<std::mutex> lk(g_mu);
        if (!IsPlayerContextCurrentLocked(reqPlayer, reqGen))
            return;
        g_profileSlots = std::move(list);
    });
}

void SaveProfileSlot(const std::string &name, const std::string &note)
{
    if (!g_active.load()) return;
    if (name.empty())
    {
        SetToast(false, "请先输入存档槽位名称");
        return;
    }
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    ak::json::Value body = WithPlayerId(ak::json::Value::MakeObject(), reqPlayer);
    body["name"] = name;
    body["note"] = note;
    ak::admin_client::PostJsonAsync("/api/admin/slots", ak::json::Dump(body),
        [name](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "保存存档槽位失败: " + ExtractErrorDetail(r));
                return;
            }
            SetToast(true, "已保存存档槽位: " + name);
            Log("[gm_store] POST /api/admin/slots -> HTTP %d OK", r.status_code);
            RefreshProfileSlots(true);
        });
}

void ActivateProfileSlot(const std::string &slotId)
{
    if (!g_active.load() || slotId.empty()) return;
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    ak::json::Value body = WithPlayerId(ak::json::Value::MakeObject(), reqPlayer);
    body["create_backup"] = true;
    std::string path = "/api/admin/slots/" + ak::admin_client::UrlEncode(slotId) + "/activate";
    ak::admin_client::PostJsonAsync(path, ak::json::Dump(body),
        [slotId](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "切换存档槽位失败: " + ExtractErrorDetail(r));
                return;
            }
            SetToast(true, "已切换存档槽位（已自动备份当前存档，重登游戏生效）");
            Log("[gm_store] POST /api/admin/slots/%s/activate -> HTTP %d OK",
                slotId.c_str(), r.status_code);
            RefreshProfileSlots(true);
            RefreshRlv2State(true);
            RefreshSnapshots(true);
        });
}

void UnlockAllStages()
{
    if (!g_active.load()) return;
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    ak::json::Value body = WithPlayerId(ak::json::Value::MakeObject(), reqPlayer);
    body["prefix"] = "";
    ak::admin_client::PostJsonAsync("/api/admin/player/unlock-stages", ak::json::Dump(body),
        [](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "全关卡三星解锁失败: " + ExtractErrorDetail(r));
                return;
            }
            int cnt = 0;
            ak::json::Value v;
            if (ak::json::Parse(r.body, v) && v.IsObject())
                cnt = v.GetInt("unlocked_count", 0);
            if (cnt > 0)
                SetToast(true, "已解锁全关卡三星（共 " + std::to_string(cnt) + " 关，重进关卡生效）");
            else
                SetToast(true, "已解锁全关卡三星（重进关卡界面生效）");
            Log("[gm_store] POST /api/admin/player/unlock-stages -> HTTP %d (count=%d)",
                r.status_code, cnt);
        });
}

void GrantUnlimitedCurrencies()
{
    if (!g_active.load()) return;
    std::string reqPlayer;
    uint64_t reqGen = 0;
    CapturePlayerContext(reqPlayer, reqGen);
    ak::json::Value body = WithPlayerId(ak::json::Value::MakeObject(), reqPlayer);
    body["diamond_shard"]    = 999999;
    body["gacha_ticket"]     = 999;
    body["ten_gacha_ticket"] = 99;
    body["android_diamond"]  = 9999;
    body["gold"]             = 99999999;
    ak::admin_client::PostJsonAsync("/api/admin/player/currencies", ak::json::Dump(body),
        [](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "发放无限货币失败: " + ExtractErrorDetail(r));
                return;
            }
            SetToast(true, "已发放无限抽卡/养成货币（重登或刷新主页生效）");
            Log("[gm_store] POST /api/admin/player/currencies -> HTTP %d OK", r.status_code);
        });
}

void RefreshModSummary(bool quiet)
{
    if (!g_active.load()) return;
    if (quiet && g_modsPollInFlight.exchange(true)) return;
    if (!quiet) g_modsPollInFlight.store(true);

    ak::admin_client::GetAsync("/api/admin/mods/active", [quiet](const ak::admin_client::HttpResponse &r) {
        g_modsPollInFlight.store(false);
        if (!g_active.load()) return;
        if (!r.ok)
        {
            if (r.status_code == 404)
            {
                g_modsEndpointMissing.store(true);
                std::lock_guard<std::mutex> lk(g_mu);
                g_activeModCount = 0;
                return;
            }
            if (!quiet)
                SetToast(false, "读取干员魔改状态失败: " + ExtractErrorDetail(r));
            return;
        }
        g_modsEndpointMissing.store(false);
        ak::json::Value v;
        if (!ak::json::Parse(r.body, v)) return;

        int count = 0;
        if (v.IsObject())
        {
            int runtimeCount = ak::op_mods::UpdateFromActiveModsJson(v);
            if (v.GetObj("mods"))
                count = runtimeCount;
            else if (v.Has("active_count"))
                count = v.GetInt("active_count", 0);
            else if (v.Has("count"))
                count = v.GetInt("count", 0);
            else if (const auto *a = v.GetArray("mods"))
                count = (int)a->size();
            else if (const auto *a = v.GetArray("active"))
                count = (int)a->size();
            else if (const auto *a = v.GetArray("items"))
                count = (int)a->size();
            else if (const auto *o = v.GetObj("active"))
                count = (int)o->size();
            else if (v.Has("total"))
                count = v.GetInt("total", 0);
        }
        else if (v.IsArray())
        {
            count = (int)v.a_val.size();
        }
        std::lock_guard<std::mutex> lk(g_mu);
        g_activeModCount = std::max(0, count);
    });
}

void RefreshStudioRuntime(bool quiet)
{
    if (!g_active.load()) return;
    if (quiet && g_studioPollInFlight.exchange(true)) return;
    if (!quiet) g_studioPollInFlight.store(true);

    ak::admin_client::GetAsync("/api/admin/studio/runtime", [quiet](const ak::admin_client::HttpResponse &r) {
        g_studioPollInFlight.store(false);
        if (!g_active.load()) return;
        if (!r.ok)
        {
            if (r.status_code == 404)
            {
                g_studioEndpointMissing.store(true);
                if (!quiet)
                    SetToast(false, "服务端未提供 /api/admin/studio/runtime (404)");
                return;
            }
            if (!quiet)
                SetToast(false, "读取工坊热注入状态失败: " + ExtractErrorDetail(r));
            return;
        }
        g_studioEndpointMissing.store(false);
        ak::json::Value v;
        if (!ak::json::Parse(r.body, v) || !v.IsObject())
        {
            if (!quiet)
                SetToast(false, "工坊热注入 JSON 解析失败");
            return;
        }
        ak::story_injector::UpdateFromRuntimeJson(v);
        if (!quiet)
        {
            auto ss = ak::story_injector::GetSummary();
            SetToast(true, "已刷新工坊热注入 (rev=#" + std::to_string(ss.revision) +
                           ", 场景=" + std::to_string(ss.scene_override_count) +
                           ", 选项=" + std::to_string(ss.choice_override_count) +
                           ", 干员名=" + std::to_string(ss.char_name_count) + ")");
        }
    });
}

void RefreshLevelRuntime(bool quiet)
{
    if (!g_active.load()) return;
    if (quiet && g_levelPollInFlight.exchange(true)) return;
    if (!quiet) g_levelPollInFlight.store(true);

    ak::admin_client::GetAsync("/api/admin/studio/levels/runtime", [quiet](const ak::admin_client::HttpResponse &r) {
        g_levelPollInFlight.store(false);
        if (!g_active.load()) return;
        if (!r.ok)
        {
            if (r.status_code == 404)
            {
                g_levelEndpointMissing.store(true);
                if (!quiet)
                    SetToast(false, "服务端未提供 /api/admin/studio/levels/runtime (404)");
                return;
            }
            if (!quiet)
                SetToast(false, "读取关卡热注入状态失败: " + ExtractErrorDetail(r));
            return;
        }
        g_levelEndpointMissing.store(false);
        ak::json::Value v;
        if (!ak::json::Parse(r.body, v) || !v.IsObject())
        {
            if (!quiet)
                SetToast(false, "关卡热注入 JSON 解析失败");
            return;
        }
        ak::level_injector::UpdateFromRuntimeJson(v);
        if (!quiet)
        {
            auto ls = ak::level_injector::GetSummary();
            SetToast(true, "已刷新关卡热注入 (rev=#" + std::to_string(ls.revision) +
                           ", 绑定=" + std::to_string(ls.binding_count) +
                           ", 命中=" + std::to_string(ls.inject_hits) + ")");
        }
    });
}

void PostBattleReport(const ak::json::Value &report)
{
    if (!g_active.load()) return;
    ak::admin_client::PostJsonAsync("/api/admin/reports", ak::json::Dump(report),
        [](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                std::string err = ExtractErrorDetail(r);
                SetToast(false, "战报上报失败: " + err);
                Log("[gm_store] WARN: POST /api/admin/reports -> %s", err.c_str());
                return;
            }
            SetToast(true, "战报已上报至 :8444");
            Log("[gm_store] POST /api/admin/reports -> HTTP %d OK", r.status_code);
        });
}

void SyncTrainerState(bool quiet)
{
    if (!g_active.load()) return;
    if (quiet && g_trainerPollInFlight.exchange(true)) return;
    if (!quiet) g_trainerPollInFlight.store(true);

    ak::admin_client::GetAsync("/api/admin/trainer/state", [quiet](const ak::admin_client::HttpResponse &r) {
        g_trainerPollInFlight.store(false);
        if (!g_active.load()) return;
        if (!r.ok)
        {
            bool shouldLog = false;
            {
                std::lock_guard<std::mutex> lk(g_mu);
                if (!quiet || !g_initialTrainerLogged)
                {
                    g_initialTrainerLogged = true;
                    shouldLog = true;
                }
            }
            if (shouldLog)
                Log("[gm_store] WARN: GET /api/admin/trainer/state failed (%s)", r.error.c_str());
            return;
        }
        ak::json::Value v;
        if (ak::json::Parse(r.body, v) && v.IsObject())
            HandleTrainerResponse(v, quiet);
    });
}

void PushTrainerState(const ak::json::Value &patch)
{
    if (!g_active.load()) return;
    ak::admin_client::PostJsonAsync("/api/admin/trainer/state", ak::json::Dump(patch),
        [](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "推送状态到 :8444 失败: " + ExtractErrorDetail(r));
                return;
            }
            ak::json::Value v;
            if (ak::json::Parse(r.body, v) && v.IsObject())
                HandleTrainerResponse(v, false);
            SetToast(true, "TrainerState 已同步至 :8444");
            Log("[gm_store] POST /api/admin/trainer/state -> HTTP %d OK", r.status_code);
        });
}

void AckCommands(const std::vector<std::string> &ids)
{
    if (!g_active.load() || ids.empty()) return;
    ak::json::Value body = ak::json::Value::MakeObject();
    ak::json::Value arr = ak::json::Value::MakeArray();
    for (const auto &id : ids)
        arr.Push(id);
    body["command_ids"] = std::move(arr);

    ak::admin_client::PostJsonAsync("/api/admin/trainer/ack", ak::json::Dump(body),
        [n = ids.size()](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (r.ok)
            {
                Log("[gm_store] POST /api/admin/trainer/ack -> HTTP %d (acked=%llu)",
                    r.status_code, (unsigned long long)n);
            }
            else
            {
                Log("[gm_store] WARN: POST /api/admin/trainer/ack failed (%s)", r.error.c_str());
            }
        });
}

ServerStatus GetServerStatus()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_status;
}

Rlv2State GetRlv2State()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_rlv2;
}

RelicCatalogSnapshot GetRelicCatalog()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_catalog;
}

std::vector<Rlv2Preset> GetPresets()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_presets;
}

std::string GetPresetsTheme()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_presetsTheme;
}

std::vector<Rlv2EndingItem> GetEndings()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_endings;
}

std::string GetEndingsTheme()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_endingsTheme;
}

std::vector<CustomPresetItem> GetCustomPresets()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_customPresets;
}

std::vector<SpecialOpItem> GetSpecialOps()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_specialOps;
}

std::vector<SnapshotItem> GetSnapshots()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_snapshots;
}

std::vector<ProfileSlotItem> GetProfileSlots()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_profileSlots;
}

int GetActiveModCount()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_activeModCount;
}

ToastNotice GetLastToast()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_toast;
}

void ClearToast()
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_toast.message.clear();
}

} // namespace ak::gm_store
