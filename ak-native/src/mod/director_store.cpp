// director_store.cpp — Async WinHTTP client store for /api/admin/studio/director/*
#include "director_store.h"

#include "admin_client.h"
#include "gm_store.h"
#include "mini_json.h"
#include "core/log.h"

#include <atomic>
#include <cctype>
#include <memory>
#include <mutex>
#include <utility>

namespace ak::director_store {

namespace {

std::mutex        g_mu;
std::atomic<bool> g_active{false};
std::atomic<int>  g_inFlight{0};
LiveRunSnapshot   g_snap;

// T5-P1-2: RAII shared_ptr token ensures g_inFlight is decremented even if a queued
// async callback is cancelled, dropped during shutdown, or exits early.
std::shared_ptr<void> AcquireInFlightToken()
{
    g_inFlight.fetch_add(1, std::memory_order_acq_rel);
    return std::shared_ptr<void>(nullptr, [](void *) {
        int prev = g_inFlight.fetch_sub(1, std::memory_order_acq_rel);
        if (prev <= 0)
            g_inFlight.store(0, std::memory_order_release);
    });
}

bool IsRequestContextCurrent(uint64_t reqGen, const std::string &reqAdminUrl)
{
    return ak::gm_store::GetPlayerGeneration() == reqGen &&
           ak::admin_client::GetAdminUrl() == reqAdminUrl;
}

std::string TrimStr(const std::string &s)
{
    size_t b = 0;
    while (b < s.size() && std::isspace((unsigned char)s[b]))
        ++b;
    size_t e = s.size();
    while (e > b && std::isspace((unsigned char)s[e - 1]))
        --e;
    return s.substr(b, e - b);
}

std::string ResolvePlayerId(const std::string &player)
{
    if (!player.empty())
        return player;
    return ak::gm_store::GetSelectedPlayer();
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
            std::string msg = v.GetString("message");
            if (!msg.empty()) return msg;
        }
    }
    if (!r.error.empty())
        return r.error;
    return "HTTP " + std::to_string(r.status_code);
}

void SetStatus(bool ok, const std::string &msg)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_snap.last_status_ok  = ok;
    g_snap.last_status_msg = msg;
}

void ParseLiveResponseLocked(const ak::json::Value &v, const std::string &fallbackPlayer, uint64_t playerGen)
{
    g_snap.fetched       = true;
    g_snap.player_gen    = playerGen;
    g_snap.active        = v.GetBool("active", false);
    g_snap.player_id     = v.GetString("player_id", fallbackPlayer);
    g_snap.theme         = v.GetString("theme", "");
    g_snap.mode          = v.GetString("mode", "");
    g_snap.mode_grade    = v.Has("mode_grade") ? v.GetInt("mode_grade", 0) : v.GetInt("modeGrade", 0);
    g_snap.seed          = v.GetString("seed", "");
    g_snap.to_ending     = v.GetString("to_ending", "");
    g_snap.state         = v.GetString("state", "");
    g_snap.spliced_count = v.GetInt("spliced_count", 0);
    g_snap.relic_count   = v.GetInt("relic_count", 0);
    g_snap.char_count    = v.GetInt("char_count", 0);

    // Cursor object
    g_snap.cursor_zone = 1000;
    g_snap.cursor_node_id.clear();
    if (const auto *cur = v.Find("cursor"); cur && cur->IsObject())
    {
        g_snap.cursor_zone    = cur->GetInt("zone", 1000);
        g_snap.cursor_node_id = cur->GetString("node_id", "");
    }
    else
    {
        g_snap.cursor_zone    = v.GetInt("cursor_zone", 1000);
        g_snap.cursor_node_id = v.GetString("cursor_node_id", "");
    }

    g_snap.next_zone_idx = v.GetInt("next_zone_idx", g_snap.cursor_zone + 1);

    // Property object
    g_snap.gold       = 0;
    g_snap.hope       = 0;
    g_snap.hp_current = 0;
    g_snap.hp_max     = 0;
    g_snap.shield     = 0;
    g_snap.capacity   = 0;
    if (const auto *prop = v.Find("property"); prop && prop->IsObject())
    {
        g_snap.gold       = prop->GetInt("gold", 0);
        g_snap.hope       = prop->GetInt("hope", 0);
        g_snap.hp_current = prop->GetInt("hp_current", 0);
        g_snap.hp_max     = prop->GetInt("hp_max", 0);
        g_snap.shield     = prop->GetInt("shield", 0);
        g_snap.capacity   = prop->GetInt("capacity", 0);
    }

    // Zones map (or array fallback)
    g_snap.zone_count = 0;
    if (const auto *zonesObj = v.GetObj("zones"))
    {
        g_snap.zone_count = (int)zonesObj->size();
    }
    else if (const auto *zonesArr = v.GetArray("zones"))
    {
        g_snap.zone_count = (int)zonesArr->size();
    }

    // Presets list
    g_snap.presets.clear();
    if (const auto *presetsArr = v.GetArray("presets"))
    {
        g_snap.presets.reserve(presetsArr->size());
        for (const auto &item : *presetsArr)
        {
            if (!item.IsObject()) continue;
            PresetSummary ps;
            ps.id         = item.GetString("id", "");
            ps.name       = item.GetString("name", ps.id);
            ps.subtitle   = item.GetString("subtitle", "");
            ps.node_count = item.GetInt("node_count", 0);
            if (!ps.id.empty())
                g_snap.presets.push_back(std::move(ps));
        }
    }

    // Available endings list
    g_snap.endings.clear();
    const ak::json::Array *endingsArr = v.GetArray("available_endings");
    if (!endingsArr)
        endingsArr = v.GetArray("endings");
    if (endingsArr)
    {
        g_snap.endings.reserve(endingsArr->size());
        for (const auto &item : *endingsArr)
        {
            if (!item.IsObject()) continue;
            EndingOption opt;
            opt.id         = item.GetString("id", "");
            opt.name       = item.GetString("name", opt.id);
            opt.boss_stage = item.GetString("boss_stage", "");
            opt.unlocked   = item.GetBool("unlocked", false);
            if (!opt.id.empty())
                g_snap.endings.push_back(std::move(opt));
        }
    }
}

void RefreshLiveInternal(const std::string &player, bool announceOnSuccess)
{
    if (!g_active.load(std::memory_order_acquire))
        return;

    const std::string pid         = ResolvePlayerId(player);
    const uint64_t    reqGen      = ak::gm_store::GetPlayerGeneration();
    const std::string reqAdminUrl = ak::admin_client::GetAdminUrl();
    std::string path = "/api/admin/studio/director/live";
    if (!pid.empty())
        path += "?player_id=" + ak::admin_client::UrlEncode(pid);

    auto inFlight = AcquireInFlightToken();
    ak::admin_client::GetAsync(path, [pid, reqGen, reqAdminUrl, announceOnSuccess, inFlight](const ak::admin_client::HttpResponse &r) {
        if (!g_active.load(std::memory_order_acquire) || !IsRequestContextCurrent(reqGen, reqAdminUrl))
            return;

        if (!r.ok)
        {
            std::string err = ExtractErrorDetail(r);
            SetStatus(false, "刷新肉鸽导演状态失败: " + err);
            Log("[director_store] WARN: GET /api/admin/studio/director/live failed (%s)", err.c_str());
            return;
        }

        ak::json::Value root;
        if (!ak::json::Parse(r.body, root) || !root.IsObject())
        {
            SetStatus(false, "肉鸽导演接口返回了无效 JSON");
            Log("[director_store] WARN: /api/admin/studio/director/live returned invalid JSON");
            return;
        }

        {
            std::lock_guard<std::mutex> lk(g_mu);
            if (!IsRequestContextCurrent(reqGen, reqAdminUrl))
                return;
            ParseLiveResponseLocked(root, pid, reqGen);
            if (announceOnSuccess || !g_snap.last_status_ok)
            {
                g_snap.last_status_ok  = true;
                g_snap.last_status_msg = g_snap.active
                    ? ("已同步肉鸽导演状态 (" + g_snap.theme + " / Zone " + std::to_string(g_snap.cursor_zone) + ")")
                    : "已同步肉鸽导演状态（当前无进行中的集成战略局）";
            }
        }
    });
}

ak::json::Value MakePlayerBody(const std::string &pid)
{
    ak::json::Value body = ak::json::Value::MakeObject();
    if (!pid.empty())
        body["player_id"] = pid;
    return body;
}

} // namespace

void Init()
{
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_snap = LiveRunSnapshot{};
    }
    g_inFlight.store(0, std::memory_order_release);
    g_active.store(true, std::memory_order_release);
    Log("[director_store] initialized");
}

void StopCallbacks()
{
    g_active.store(false, std::memory_order_release);
}

void Shutdown()
{
    StopCallbacks();
    g_inFlight.store(0, std::memory_order_release);
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_snap = LiveRunSnapshot{};
    }
    Log("[director_store] shutdown");
}

LiveRunSnapshot GetSnapshot()
{
    const uint64_t curGen = ak::gm_store::GetPlayerGeneration();
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_snap.fetched && g_snap.player_gen != curGen)
    {
        LiveRunSnapshot empty;
        empty.player_gen = curGen;
        empty.loading = (g_inFlight.load(std::memory_order_acquire) > 0);
        return empty;
    }
    LiveRunSnapshot copy = g_snap;
    copy.loading = (g_inFlight.load(std::memory_order_acquire) > 0);
    return copy;
}

void ResetForPlayerSwitch()
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_snap = LiveRunSnapshot{};
    g_snap.player_gen = ak::gm_store::GetPlayerGeneration();
}

void ClearStatus()
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_snap.last_status_msg.clear();
    g_snap.last_status_ok = true;
}

void RefreshLive(const std::string &player)
{
    RefreshLiveInternal(player, true);
}

void ApplyZonePreset(const std::string &player, int targetZoneIdx, const std::string &presetId,
                     bool clearOnBoss, const std::string &endingId)
{
    if (!g_active.load(std::memory_order_acquire))
        return;

    const std::string pid         = ResolvePlayerId(player);
    const uint64_t    reqGen      = ak::gm_store::GetPlayerGeneration();
    const std::string reqAdminUrl = ak::admin_client::GetAdminUrl();
    ak::json::Value body = MakePlayerBody(pid);
    body["target_zone_idx"]   = targetZoneIdx;
    body["preset_id"]         = presetId;
    body["clear_run_on_boss"] = clearOnBoss;
    body["ending_id"]         = endingId;

    auto inFlight = AcquireInFlightToken();
    ak::admin_client::PostJsonAsync("/api/admin/studio/director/zone", ak::json::Dump(body),
        [pid, reqGen, reqAdminUrl, targetZoneIdx, presetId, inFlight](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load(std::memory_order_acquire) || !IsRequestContextCurrent(reqGen, reqAdminUrl))
                return;

            if (!r.ok)
            {
                std::string err = ExtractErrorDetail(r);
                SetStatus(false, "编排下一层拓扑失败: " + err);
                Log("[director_store] WARN: POST /api/admin/studio/director/zone -> %s", err.c_str());
                return;
            }

            std::string msg = "已将 Zone " + std::to_string(targetZoneIdx) + " 编排为 [" + presetId +
                              "]，清完本层出口进入下层即无缝生效";
            ak::json::Value v;
            if (ak::json::Parse(r.body, v) && v.IsObject())
            {
                std::string srvMsg = v.GetString("message");
                if (!srvMsg.empty())
                    msg = srvMsg;
            }
            SetStatus(true, msg);
            Log("[director_store] POST /api/admin/studio/director/zone (zone=%d, preset=%s) -> HTTP %d OK",
                targetZoneIdx, presetId.c_str(), r.status_code);
            RefreshLiveInternal(pid, false);
            ak::gm_store::RefreshRlv2State(true);
        });
}

void SpliceShortcut(const std::string &player, int zoneIdx, const std::string &tmpl,
                    bool clearOnWin, const std::string &endingId, int bonusGold, int bonusHope)
{
    if (!g_active.load(std::memory_order_acquire))
        return;

    const std::string pid         = ResolvePlayerId(player);
    const uint64_t    reqGen      = ak::gm_store::GetPlayerGeneration();
    const std::string reqAdminUrl = ak::admin_client::GetAdminUrl();
    ak::json::Value body = MakePlayerBody(pid);
    body["zone_idx"] = zoneIdx;
    body["template"] = tmpl;

    ak::json::Value node = ak::json::Value::MakeObject();
    node["clear_run_on_win"] = clearOnWin;
    if (!endingId.empty())
        node["ending_id"] = endingId;
    // T5-P1-4: Omit custom_rewards when both bonusGold and bonusHope are 0 so backend keeps template defaults.
    if (bonusGold != 0 || bonusHope != 0)
    {
        ak::json::Value rewards = ak::json::Value::MakeObject();
        rewards["gold"] = bonusGold;
        rewards["hope"] = bonusHope;
        node["custom_rewards"] = std::move(rewards);
    }
    body["node"] = std::move(node);

    auto inFlight = AcquireInFlightToken();
    ak::admin_client::PostJsonAsync("/api/admin/studio/director/splice", ak::json::Dump(body),
        [pid, reqGen, reqAdminUrl, zoneIdx, tmpl, inFlight](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load(std::memory_order_acquire) || !IsRequestContextCurrent(reqGen, reqAdminUrl))
                return;

            if (!r.ok)
            {
                std::string err = ExtractErrorDetail(r);
                SetStatus(false, "当前层热插线失败: " + err);
                Log("[director_store] WARN: POST /api/admin/studio/director/splice -> %s", err.c_str());
                return;
            }

            std::string msg = "已在 Zone " + std::to_string(zoneIdx) + " 写入热插线 [" + tmpl +
                              "]；退回肉鸽大厅再继续探索或走完当前节点即可刷新路线";
            ak::json::Value v;
            if (ak::json::Parse(r.body, v) && v.IsObject())
            {
                std::string srvMsg = v.GetString("message");
                if (!srvMsg.empty())
                    msg = srvMsg;
            }
            SetStatus(true, msg);
            Log("[director_store] POST /api/admin/studio/director/splice (zone=%d, tmpl=%s) -> HTTP %d OK",
                zoneIdx, tmpl.c_str(), r.status_code);
            RefreshLiveInternal(pid, false);
            ak::gm_store::RefreshRlv2State(true);
        });
}

void SwitchEnding(const std::string &player, const std::string &endingId, bool triggerVictorySettle)
{
    if (!g_active.load(std::memory_order_acquire))
        return;

    const std::string pid         = ResolvePlayerId(player);
    const uint64_t    reqGen      = ak::gm_store::GetPlayerGeneration();
    const std::string reqAdminUrl = ak::admin_client::GetAdminUrl();
    ak::json::Value body = MakePlayerBody(pid);
    body["ending_id"]              = endingId;
    body["trigger_victory_settle"] = triggerVictorySettle;

    auto inFlight = AcquireInFlightToken();
    ak::admin_client::PostJsonAsync("/api/admin/studio/director/ending", ak::json::Dump(body),
        [pid, reqGen, reqAdminUrl, endingId, triggerVictorySettle, inFlight](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load(std::memory_order_acquire) || !IsRequestContextCurrent(reqGen, reqAdminUrl))
                return;

            if (!r.ok)
            {
                std::string err = ExtractErrorDetail(r);
                SetStatus(false, (triggerVictorySettle ? "触发结局通关结算失败: " : "切换目标结局失败: ") + err);
                Log("[director_store] WARN: POST /api/admin/studio/director/ending -> %s", err.c_str());
                return;
            }

            std::string msg = triggerVictorySettle
                ? ("已触发结局 [" + (endingId.empty() ? "当前结局" : endingId) + "] 立即结算并归档胜利！")
                : ("已将目标结局切换为 [" + endingId + "]");
            ak::json::Value v;
            if (ak::json::Parse(r.body, v) && v.IsObject())
            {
                std::string srvMsg = v.GetString("message");
                if (!srvMsg.empty())
                    msg = srvMsg;
            }
            SetStatus(true, msg);
            Log("[director_store] POST /api/admin/studio/director/ending (ending=%s, settle=%d) -> HTTP %d OK",
                endingId.c_str(), triggerVictorySettle ? 1 : 0, r.status_code);
            RefreshLiveInternal(pid, false);
            ak::gm_store::RefreshRlv2State(true);
        });
}

void SaveArchive(const std::string &player, const std::string &title)
{
    if (!g_active.load(std::memory_order_acquire))
        return;

    const std::string pid         = ResolvePlayerId(player);
    const uint64_t    reqGen      = ak::gm_store::GetPlayerGeneration();
    const std::string reqAdminUrl = ak::admin_client::GetAdminUrl();
    ak::json::Value body = MakePlayerBody(pid);
    body["title"] = title;

    auto inFlight = AcquireInFlightToken();
    ak::admin_client::PostJsonAsync("/api/admin/studio/director/archives", ak::json::Dump(body),
        [pid, reqGen, reqAdminUrl, title, inFlight](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load(std::memory_order_acquire) || !IsRequestContextCurrent(reqGen, reqAdminUrl))
                return;

            if (!r.ok)
            {
                std::string err = ExtractErrorDetail(r);
                SetStatus(false, "收藏种子地图到档案库失败: " + err);
                Log("[director_store] WARN: POST /api/admin/studio/director/archives -> %s", err.c_str());
                return;
            }

            std::string msg = "已收藏当前种子地图" + (title.empty() ? "" : ("『" + title + "』")) +
                              "到档案库（可在 Web GM 一键转为可编辑地图包）";
            ak::json::Value v;
            if (ak::json::Parse(r.body, v) && v.IsObject())
            {
                std::string srvMsg = v.GetString("message");
                if (!srvMsg.empty())
                    msg = srvMsg;
            }
            SetStatus(true, msg);
            Log("[director_store] POST /api/admin/studio/director/archives -> HTTP %d OK", r.status_code);
            RefreshLiveInternal(pid, false);
        });
}

void SetSeed(const std::string &player, const std::string &seed, bool applyToRules)
{
    if (!g_active.load(std::memory_order_acquire))
        return;

    const std::string pid         = ResolvePlayerId(player);
    const uint64_t    reqGen      = ak::gm_store::GetPlayerGeneration();
    const std::string reqAdminUrl = ak::admin_client::GetAdminUrl();
    const std::string cleanSeed   = TrimStr(seed);

    ak::json::Value body = MakePlayerBody(pid);
    body["seed"]           = cleanSeed;
    body["apply_to_rules"] = applyToRules;
    if (cleanSeed.empty())
        body["clear"] = true;

    auto inFlight = AcquireInFlightToken();
    ak::admin_client::PostJsonAsync("/api/admin/studio/director/seed", ak::json::Dump(body),
        [pid, reqGen, reqAdminUrl, cleanSeed, applyToRules, inFlight](const ak::admin_client::HttpResponse &r) {
            if (!g_active.load(std::memory_order_acquire) || !IsRequestContextCurrent(reqGen, reqAdminUrl))
                return;

            if (!r.ok)
            {
                std::string err = ExtractErrorDetail(r);
                SetStatus(false, "应用随机种子失败: " + err);
                Log("[director_store] WARN: POST /api/admin/studio/director/seed -> %s", err.c_str());
                return;
            }

            std::string effectiveSeed = cleanSeed;
            std::string srvMsg;
            ak::json::Value v;
            if (ak::json::Parse(r.body, v) && v.IsObject())
            {
                srvMsg = v.GetString("message");
                if (v.Has("seed"))
                    effectiveSeed = v.GetString("seed", cleanSeed);
            }
            std::string msg = !srvMsg.empty()
                ? srvMsg
                : (effectiveSeed.empty()
                    ? "已清空固定种子，恢复默认随机生成"
                    : ("已应用随机种子: " + effectiveSeed + (applyToRules ? "（已写入下局规则）" : "")));
            {
                std::lock_guard<std::mutex> lk(g_mu);
                if (!IsRequestContextCurrent(reqGen, reqAdminUrl))
                    return;
                g_snap.seed            = effectiveSeed;
                g_snap.last_status_ok  = true;
                g_snap.last_status_msg = msg;
            }
            Log("[director_store] POST /api/admin/studio/director/seed (seed=%s, rules=%d) -> HTTP %d OK",
                effectiveSeed.c_str(), applyToRules ? 1 : 0, r.status_code);
            RefreshLiveInternal(pid, false);
        });
}

} // namespace ak::director_store
