// gm_store.cpp — Async WinHTTP state store for local :8444 ArknightsCS Admin API
#include "gm_store.h"
#include "admin_client.h"
#include "battle_trainer.h"
#include "core/log.h"

#include <atomic>
#include <mutex>

namespace ak::gm_store {

namespace {

std::mutex                 g_mu;
std::atomic<bool>          g_active{false};
std::atomic<bool>          g_statusPollInFlight{false};
std::atomic<bool>          g_trainerPollInFlight{false};
int                        g_tickCounter = 0;

ServerStatus               g_status;
Rlv2State                  g_rlv2;
RelicCatalogSnapshot       g_catalog;
std::string                g_presetsTheme = "rogue_5";
std::vector<Rlv2Preset>    g_presets;
std::vector<SpecialOpItem> g_specialOps;
std::vector<SnapshotItem>  g_snapshots;
ToastNotice                g_toast;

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

std::string PlayerQuerySuffix()
{
    std::string pid = GetSelectedPlayer();
    if (pid.empty()) return "";
    return "?player_id=" + ak::admin_client::UrlEncode(pid);
}

ak::json::Value WithSelectedPlayer(ak::json::Value obj)
{
    if (!obj.IsObject()) obj = ak::json::Value::MakeObject();
    if (!obj.Has("player_id"))
    {
        std::string pid = GetSelectedPlayer();
        if (!pid.empty()) obj["player_id"] = pid;
    }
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

void ApplyRlv2StateAndSyncTheme(const ak::json::Value &stateVal)
{
    Rlv2State parsed = ParseRlv2State(stateVal);
    std::string activeTheme;
    bool needPresets = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_rlv2 = std::move(parsed);
        if (g_rlv2.active && !g_rlv2.theme.empty() && g_rlv2.theme != g_presetsTheme)
        {
            activeTheme = g_rlv2.theme;
            needPresets = true;
        }
    }
    if (needPresets && !activeTheme.empty())
    {
        RefreshPresets(activeTheme);
        SearchRelics(activeTheme, "");
    }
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

    if (!g_initialTrainerLogged || !quiet || rev != g_lastLoggedTrainerRev)
    {
        g_initialTrainerLogged = true;
        g_lastLoggedTrainerRev = rev;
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
        g_catalog = RelicCatalogSnapshot{};
        g_presetsTheme = "rogue_5";
        g_presets.clear();
        g_specialOps.clear();
        g_snapshots.clear();
        g_toast = ToastNotice{};
        g_tickCounter = 0;
        g_initialStatusLogged = false;
        g_initialTrainerLogged = false;
        g_initialSpecialOpsLogged = false;
        g_lastLoggedTrainerRev = -1;
    }
    g_statusPollInFlight.store(false);
    g_trainerPollInFlight.store(false);
    g_active.store(true);

    Log("[gm_store] initialized — kicking off initial :8444 bootstrap fetches");
    RefreshStatusAndConfig(false);
    SyncTrainerState(false);
    RefreshSpecialOps(false);
    RefreshPresets("rogue_5");
    SearchRelics("rogue_5", "");
}

void OnWorkerTick()
{
    if (!g_active.load()) return;

    ++g_tickCounter;
    // Every 2.0s (20 ticks x 100ms): poll /api/admin/trainer/state (non-blocking)
    if (g_tickCounter % 20 == 0)
    {
        SyncTrainerState(true);
    }
    // Every 10.0s (100 ticks x 100ms): refresh /api/admin/status
    if (g_tickCounter % 100 == 0)
    {
        RefreshStatusAndConfig(true);
    }
}

void Shutdown()
{
    g_active.store(false);
    g_statusPollInFlight.store(false);
    g_trainerPollInFlight.store(false);
    Log("[gm_store] shutdown");
}

void SetSelectedPlayer(const std::string &playerId)
{
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_status.selected_player = playerId;
    }
    RefreshRlv2State(false);
    RefreshSnapshots(false);
}

std::string GetSelectedPlayer()
{
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_status.selected_player.empty())
        return g_status.selected_player;
    return g_status.default_player;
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
            {
                std::lock_guard<std::mutex> lk(g_mu);
                wasConnected = g_status.connected;
                g_status.connected = false;
                g_status.last_error = ExtractErrorDetail(r);
            }
            if (!quiet || wasConnected || !g_initialStatusLogged)
            {
                g_initialStatusLogged = true;
                Log("[gm_store] WARN: GET /api/admin/status failed (%s)", r.error.c_str());
            }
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
            if (g_status.selected_player.empty())
                g_status.selected_player = g_status.default_player;

            if (const auto *cfg = root.Find("config"); cfg && cfg->IsObject())
                g_status.config = ParseAdminConfig(*cfg);

            playerCount = (int)g_status.players.size();
            defPlayer = g_status.default_player;
        }

        if (!g_initialStatusLogged || !quiet || firstConnect)
        {
            g_initialStatusLogged = true;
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
    std::string path = "/api/admin/rlv2/state" + PlayerQuerySuffix();
    ak::admin_client::GetAsync(path, [quiet](const ak::admin_client::HttpResponse &r) {
        if (!g_active.load()) return;
        if (!r.ok)
        {
            if (!quiet)
                SetToast(false, "刷新肉鸽状态失败: " + ExtractErrorDetail(r));
            return;
        }
        ak::json::Value v;
        if (ak::json::Parse(r.body, v) && v.IsObject())
        {
            ApplyRlv2StateAndSyncTheme(v);
            if (!quiet)
            {
                Log("[gm_store] GET /api/admin/rlv2/state -> HTTP %d (active=%d, theme=%s)",
                    r.status_code, v.GetBool("active") ? 1 : 0, v.GetString("theme", "-").c_str());
            }
        }
    });
}

void MutateRlv2Property(const ak::json::Value &patch)
{
    if (!g_active.load()) return;
    ak::json::Value body = WithSelectedPlayer(patch);
    ak::admin_client::PostJsonAsync("/api/admin/rlv2/property", ak::json::Dump(body),
        [](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                std::string err = ExtractErrorDetail(r);
                SetToast(false, "修改肉鸽数值失败: " + err);
                return;
            }
            ak::json::Value v;
            if (ak::json::Parse(r.body, v) && v.IsObject())
                ApplyRlv2StateAndSyncTheme(v);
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

void MutateRelics(const ak::json::Value &req)
{
    if (!g_active.load()) return;
    std::string action = req.GetString("action");
    ak::json::Value body = WithSelectedPlayer(req);
    ak::admin_client::PostJsonAsync("/api/admin/rlv2/relics", ak::json::Dump(body),
        [action](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "藏品操作失败: " + ExtractErrorDetail(r));
                return;
            }
            ak::json::Value v;
            if (ak::json::Parse(r.body, v) && v.IsObject())
            {
                if (const auto *st = v.Find("state"); st && st->IsObject())
                    ApplyRlv2StateAndSyncTheme(*st);
            }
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
            if (!quiet || !g_initialSpecialOpsLogged)
            {
                g_initialSpecialOpsLogged = true;
                Log("[gm_store] WARN: GET /api/admin/special-ops failed (%s)", r.error.c_str());
            }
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
        {
            std::lock_guard<std::mutex> lk(g_mu);
            g_specialOps = std::move(list);
        }
        if (!g_initialSpecialOpsLogged || !quiet)
        {
            g_initialSpecialOpsLogged = true;
            Log("[gm_store] GET /api/admin/special-ops -> HTTP %d (total=%d)", r.status_code, total);
        }
    });
}

void MutateTroop(const ak::json::Value &req)
{
    if (!g_active.load()) return;
    std::string action = req.GetString("action");
    ak::json::Value body = WithSelectedPlayer(req);
    ak::admin_client::PostJsonAsync("/api/admin/rlv2/troop", ak::json::Dump(body),
        [action](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "队伍操作失败: " + ExtractErrorDetail(r));
                return;
            }
            ak::json::Value v;
            std::string name;
            if (ak::json::Parse(r.body, v) && v.IsObject())
            {
                name = v.GetString("name");
                if (const auto *st = v.Find("state"); st && st->IsObject())
                    ApplyRlv2StateAndSyncTheme(*st);
            }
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
    ak::json::Value body = WithSelectedPlayer(req);
    ak::admin_client::PostJsonAsync("/api/admin/rlv2/tickets", ak::json::Dump(body),
        [action](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load()) return;
            if (!r.ok)
            {
                SetToast(false, "招募券/商店操作失败: " + ExtractErrorDetail(r));
                return;
            }
            ak::json::Value v;
            if (ak::json::Parse(r.body, v) && v.IsObject())
            {
                if (const auto *st = v.Find("state"); st && st->IsObject())
                    ApplyRlv2StateAndSyncTheme(*st);
            }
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
    std::string path = "/api/admin/rlv2/snapshots" + PlayerQuerySuffix();
    ak::admin_client::GetAsync(path, [quiet](const ak::admin_client::HttpResponse &r) {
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
        g_snapshots = std::move(list);
    });
}

void SaveSnapshot(const std::string &name)
{
    if (!g_active.load()) return;
    ak::json::Value body = WithSelectedPlayer(ak::json::Value::MakeObject());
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
    ak::json::Value body = WithSelectedPlayer(ak::json::Value::MakeObject());
    std::string path = "/api/admin/rlv2/snapshots/" + ak::admin_client::UrlEncode(snapId) + "/restore";
    ak::admin_client::PostJsonAsync(path, ak::json::Dump(body),
        [snapId](const ak::admin_client::HttpResponse &r) {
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
                    ApplyRlv2StateAndSyncTheme(*st);
            }
            SetToast(true, "已读档恢复快照: " + snapId + "（重进肉鸽界面生效）");
            Log("[gm_store] POST %s -> HTTP %d OK", snapId.c_str(), r.status_code);
        });
}

void DeleteSnapshot(const std::string &snapId)
{
    if (!g_active.load() || snapId.empty()) return;
    std::string path = "/api/admin/rlv2/snapshots/" + ak::admin_client::UrlEncode(snapId) + PlayerQuerySuffix();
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
            if (!quiet || !g_initialTrainerLogged)
            {
                g_initialTrainerLogged = true;
                Log("[gm_store] WARN: GET /api/admin/trainer/state failed (%s)", r.error.c_str());
            }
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
