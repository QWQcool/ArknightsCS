// ak_panel.cpp — Full 6-Tab Chinese ImGui GM, Illust Fallback & IL2CPP Toolbox UI
// ============================================================================
// All :8444 Admin API interactions run asynchronously via ak::gm_store on the
// background WinHTTP worker thread — NEVER blocks the DX11 render thread.
// ============================================================================
#include "ui/ak_panel.h"

#include <windows.h>
#include <shellapi.h>
#include <imgui.h>

#include <algorithm>
#include <cctype>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <string>
#include <vector>

#include "admin_client.h"
#include "battle_trainer.h"
#include "dps_meter.h"
#include "gm_store.h"
#include "illust_fallback.h"
#include "level_injector.h"
#include "local_bridge.h"
#include "mini_json.h"
#include "mod_state.h"
#include "net_redirect.h"
#include "operator_mod_runtime.h"
#include "story_injector.h"
#include "toolbox_bridge.h"
#include "ui/director_tab.h"
#include "core/log.h"
#include "core/uikit.h"

namespace ak::panel {

namespace {

// ---- Persistent UI buffers (safe POD/static state across frames) ----
char g_adminUrlBuf[256]   = {};
bool g_adminUrlInit       = false;

char g_faketimeBuf[64]     = "-1";
char g_crisisBuf[64]       = {};
char g_towerBuf[64]        = {};
bool g_cfgInputsSynced     = false;
char g_slotNameBuf[128]    = {};

// Tab 2: Roguelike property editor
int  g_editGold            = 999;
int  g_editHope            = 99;
int  g_editShield          = 99;
int  g_editHpCur           = 99;
int  g_editHpMax           = 99;
int  g_editCapacity        = 16;
int  g_editGrade           = 15;
bool g_rlv2EditSynced      = false;
std::string g_rlv2EditPlayer;
uint64_t    g_rlv2EditGen  = 0;
bool g_grantTriggerRelics  = true;
std::string g_tab2LastEndingsTheme;

int  g_ticketProfIdx       = 1; // WARRIOR
bool g_ticketSp            = true;
bool g_ticketFree          = true;
bool g_ticketPushPending   = true;

// Tab 3: Relic catalog & theme
const char *const kThemes[] = {
    "rogue_1", "rogue_2", "rogue_3", "rogue_4", "rogue_5", "rogue_6"
};
const char *const kThemeLabels[] = {
    "rogue_1 傀影与猩红孤钻",
    "rogue_2 水月与深蓝之树",
    "rogue_3 探索者的银凇止境",
    "rogue_4 萨卡兹的无终奇语",
    "rogue_5 界的园丁 (岁界)",
    "rogue_6 主题 6"
};
constexpr int kThemeCount = (int)(sizeof(kThemes) / sizeof(kThemes[0]));
int  g_selectedThemeIdx     = 4; // rogue_5
bool g_themeAutoSynced      = false;
char g_relicQueryBuf[128]   = {};
char g_customPresetBuf[128] = {};
std::string g_tab3LastCustomPresetsTheme;

// Tab 4: Special Ops & SL Snapshots
int  g_specGroupFilter    = 0; // 0=all, 1=elite_6star, 2=elite_5star, 3=special_npc, 4=reserve
char g_specSearchBuf[96]  = {};
char g_snapNameBuf[128]   = {};

// Tab 5: Illust fallback
char g_illustDirBuf[512]  = {};
bool g_illustDirInit      = false;

// Profession choices for recruit tickets
const char *const kProfs[] = {
    "PIONEER", "WARRIOR", "TANK", "SNIPER",
    "CASTER", "MEDIC", "SUPPORT", "SPECIAL", "RANDOM"
};
const char *const kProfLabels[] = {
    "先锋 (PIONEER)", "近卫 (WARRIOR)", "重装 (TANK)", "狙击 (SNIPER)",
    "术师 (CASTER)", "医疗 (MEDIC)", "辅助 (SUPPORT)", "特种 (SPECIAL)", "随机 (RANDOM)"
};
constexpr int kProfCount = (int)(sizeof(kProfs) / sizeof(kProfs[0]));

bool IsOfficialStandalone()
{
    const AkConfig *cfg = ak::mod::GetConfig();
    return cfg && cfg->standalone_mode != 0;
}

bool IsStandaloneOffline()
{
    const AkConfig *cfg = ak::mod::GetConfig();
    return cfg && (cfg->standalone_mode != 0 || cfg->enable_admin_sync == 0);
}

std::wstring WideFromUtf8(const std::string &s)
{
    if (s.empty()) return {};
    int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    if (n <= 0) return {};
    std::wstring out((size_t)n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), out.data(), n);
    return out;
}

void CopyToBuf(char *dst, size_t cap, const std::string &src)
{
    if (!dst || cap == 0) return;
    std::strncpy(dst, src.c_str(), cap - 1);
    dst[cap - 1] = '\0';
}

bool ContainsNoCase(const std::string &hay, const std::string &needle)
{
    if (needle.empty()) return true;
    std::string h = hay;
    std::string n = needle;
    std::transform(h.begin(), h.end(), h.begin(), [](unsigned char c) { return (char)std::tolower(c); });
    std::transform(n.begin(), n.end(), n.begin(), [](unsigned char c) { return (char)std::tolower(c); });
    return h.find(n) != std::string::npos;
}

void DrawToastBar()
{
    auto toast = ak::gm_store::GetLastToast();
    if (toast.message.empty()) return;

    ui::Dot(toast.ok ? ui::kOk : ui::kBad);
    ImGui::SameLine(0, 6);
    ImGui::TextColored(toast.ok ? ui::kOk : ui::kBad, "%s", toast.message.c_str());
    ImGui::SameLine();
    if (ImGui::SmallButton("×##clear_toast"))
        ak::gm_store::ClearToast();
    ImGui::Separator();
}

void SyncRlv2EditorsFromState(const ak::gm_store::Rlv2State &st,
                              const std::string &activePlayer,
                              uint64_t playerGen)
{
    g_editGold       = st.gold;
    g_editHope       = st.hope;
    g_editShield     = st.shield;
    g_editHpCur      = st.hp_current;
    g_editHpMax      = st.hp_max > 0 ? st.hp_max : 1;
    g_editCapacity   = st.capacity > 0 ? st.capacity : 6;
    g_editGrade      = st.mode_grade;
    g_rlv2EditSynced = true;
    g_rlv2EditPlayer = activePlayer;
    g_rlv2EditGen    = playerGen;
}

void ResetRlv2EditorSync()
{
    g_rlv2EditSynced = false;
    g_rlv2EditPlayer.clear();
    g_rlv2EditGen = 0;
    g_themeAutoSynced = false;
    g_tab2LastEndingsTheme.clear();
}

int ThemeIndexOf(const std::string &theme)
{
    for (int i = 0; i < kThemeCount; ++i)
    {
        if (theme == kThemes[i]) return i;
    }
    return -1;
}

// ============================================================================
//  Tab 1: 总览与联动
// ============================================================================
void DrawOverviewTab()
{
    auto rt     = ak::mod::GetRuntimeStats();
    auto srv    = ak::gm_store::GetServerStatus();
    auto httpSt = ak::admin_client::GetStatus();
    auto netSt  = ak::net_redirect::GetStatus();
    auto *boot  = ak::mod::GetBootApi();

    if (!g_adminUrlInit)
    {
        CopyToBuf(g_adminUrlBuf, sizeof(g_adminUrlBuf), httpSt.admin_url);
        g_adminUrlInit = true;
    }
    if (srv.connected && !g_cfgInputsSynced)
    {
        _snprintf_s(g_faketimeBuf, sizeof(g_faketimeBuf), _TRUNCATE, "%lld", (long long)srv.config.faketime);
        CopyToBuf(g_crisisBuf, sizeof(g_crisisBuf), srv.config.crisis_v2_season);
        CopyToBuf(g_towerBuf, sizeof(g_towerBuf), srv.config.tower_season);
        g_cfgInputsSynced = true;
    }

    DrawToastBar();

    // Top status & hot reload controls
    ui::Dot(rt.il2cpp_ready ? ui::kOk : ui::kWarn);
    ImGui::SameLine(0, 6);
    ImGui::Text("IL2CPP: %s (类 %d | Gen #%u)",
                rt.il2cpp_ready ? "就绪" : rt.status_text,
                rt.class_count, (unsigned)rt.generation);
    ImGui::SameLine(0, 18);
    ui::Dot(srv.connected ? ui::kOk : (httpSt.busy ? ui::kWarn : ui::kBad));
    ImGui::SameLine(0, 6);
    ImGui::Text("Admin :%d: %s",
                srv.admin_port,
                srv.connected ? "已连接" : (httpSt.busy ? "连接中..." : "离线"));
    {
        int modCount = ak::gm_store::GetActiveModCount();
        ImGui::SameLine(0, 18);
        ui::Dot(modCount > 0 ? ui::kAccent : ui::kDim);
        ImGui::SameLine(0, 6);
        ImGui::TextColored(modCount > 0 ? ui::kAccent : ui::kDim, "干员魔改: %d 项", modCount);
    }

    if (ui::Primary("热重载 ak_mod.dll (Ctrl+Shift+R)"))
    {
        if (boot && boot->request_reload)
            boot->request_reload();
    }
    ImGui::SameLine();
    if (ui::Secondary("刷新全部 :8444 状态"))
    {
        g_cfgInputsSynced = false;
        ak::gm_store::RefreshStatusAndConfig(false);
        ak::gm_store::SyncTrainerState(false);
        ak::gm_store::RefreshSpecialOps(false);
    }
    ImGui::SameLine();
    if (ui::Secondary("全关卡三星解锁"))
        ak::gm_store::UnlockAllStages();
    ImGui::SameLine();
    if (ui::Secondary("无限抽卡/养成货币"))
        ak::gm_store::GrantUnlimitedCurrencies();

    ImGui::Separator();

    // Admin URL & Active Player selection
    ImGui::SetNextItemWidth(260.0f);
    ImGui::InputText("Admin API 地址", g_adminUrlBuf, sizeof(g_adminUrlBuf));
    ImGui::SameLine();
    if (ui::Secondary("应用并连接"))
    {
        ak::admin_client::SetAdminUrl(g_adminUrlBuf);
        ak::gm_store::OnAdminUrlChanged();
        g_cfgInputsSynced = false;
        ResetRlv2EditorSync();
        ak::gm_store::RefreshStatusAndConfig(false);
        ak::gm_store::SyncTrainerState(false);
        ak::gm_store::RefreshSpecialOps(false);
    }

    std::string activePlayer = ak::gm_store::GetSelectedPlayer();
    const char *previewPlayer = activePlayer.empty() ? "(默认存档)" : activePlayer.c_str();
    ImGui::SetNextItemWidth(260.0f);
    if (ImGui::BeginCombo("当前玩家存档", previewPlayer))
    {
        for (const auto &pid : srv.players)
        {
            bool sel = (pid == activePlayer);
            if (ImGui::Selectable(pid.c_str(), sel))
            {
                if (pid != activePlayer)
                {
                    ResetRlv2EditorSync();
                    ak::gm_store::SetSelectedPlayer(pid);
                }
            }
            if (sel) ImGui::SetItemDefaultFocus();
        }
        if (srv.players.empty())
            ImGui::TextDisabled("(尚未发现玩家存档)");
        ImGui::EndCombo();
    }
    ImGui::SameLine();
    ImGui::TextDisabled("共 %d 个存档 | 启用状态项: %d",
                        (int)srv.players.size(), srv.trainer_enabled_count);

    if (!srv.connected && !srv.last_error.empty())
        ImGui::TextColored(ui::kBad, "连接失败: %s（请确认 ak-server 已启动并监听 :8444）", srv.last_error.c_str());

    ImGui::Separator();

    // Global GM Config
    ImGui::TextColored(ui::kAccent, "全局私服配置 (/api/admin/config)");
    bool autoSl = srv.config.auto_sl;
    if (ImGui::Checkbox("自动肉鸽 SL 快照 (auto_sl)", &autoSl))
    {
        ak::json::Value patch = ak::json::Value::MakeObject();
        patch["auto_sl"] = autoSl;
        ak::gm_store::UpdateConfig(patch);
    }
    ImGui::SameLine(0, 20);
    bool incSpec = srv.config.include_special_ops_in_box;
    if (ImGui::Checkbox("仓库展示 30 名特殊干员 (include_special_ops_in_box)", &incSpec))
    {
        ak::json::Value patch = ak::json::Value::MakeObject();
        patch["include_special_ops_in_box"] = incSpec;
        ak::gm_store::UpdateConfig(patch);
    }

    ImGui::SetNextItemWidth(180.0f);
    ImGui::InputText("时间旅行 faketime (Unix秒, -1=关闭)", g_faketimeBuf, sizeof(g_faketimeBuf));
    ImGui::SameLine();
    if (ui::Secondary("应用 faketime"))
    {
        int64_t ft = std::strtoll(g_faketimeBuf, nullptr, 10);
        ak::json::Value patch = ak::json::Value::MakeObject();
        patch["faketime"] = ft;
        ak::gm_store::UpdateConfig(patch);
    }
    ImGui::SameLine();
    if (ui::Secondary("恢复真实时间 (-1)"))
    {
        CopyToBuf(g_faketimeBuf, sizeof(g_faketimeBuf), "-1");
        ak::json::Value patch = ak::json::Value::MakeObject();
        patch["faketime"] = (int64_t)-1;
        ak::gm_store::UpdateConfig(patch);
    }

    ImGui::SetNextItemWidth(180.0f);
    ImGui::InputText("危机合约赛季 (crisis_v2_season)", g_crisisBuf, sizeof(g_crisisBuf));
    ImGui::SameLine();
    ImGui::SetNextItemWidth(180.0f);
    ImGui::InputText("保全派驻赛季 (tower_season)", g_towerBuf, sizeof(g_towerBuf));
    ImGui::SameLine();
    if (ui::Primary("保存赛季"))
    {
        ak::json::Value patch = ak::json::Value::MakeObject();
        patch["crisis_v2_season"] = std::string(g_crisisBuf);
        patch["tower_season"] = std::string(g_towerBuf);
        ak::gm_store::UpdateConfig(patch);
    }

    ImGui::Separator();

    // Compact local network & runtime summary
    ImGui::TextColored(ui::kAccent, "本地连接摘要");
    if (ui::GridBegin("##overview_grid", 96.0f))
    {
        ui::GridRow();
        ImGui::TableSetColumnIndex(0); ui::GridLabel("游戏私服");
        ImGui::TableSetColumnIndex(1); ui::GridText(netSt.server_url.c_str(), ui::kText);
        ImGui::TableSetColumnIndex(2); ui::GridLabel("Admin API");
        ImGui::TableSetColumnIndex(3); ui::GridText(httpSt.admin_url.c_str(), srv.connected ? ui::kOk : ui::kWarn);

        ui::GridRow();
        ImGui::TableSetColumnIndex(0); ui::GridLabel("导出/命中");
        ImGui::TableSetColumnIndex(1);
        {
            char buf[96];
            _snprintf_s(buf, sizeof(buf), _TRUNCATE, "%d exports / %ld hits",
                        rt.exports_resolved, rt.class_from_name_hits);
            ui::GridText(buf);
        }
        ImGui::TableSetColumnIndex(2); ui::GridLabel("最近请求");
        ImGui::TableSetColumnIndex(3);
        {
            char buf[160];
            _snprintf_s(buf, sizeof(buf), _TRUNCATE, "%s %s (%d)",
                        httpSt.last_method.empty() ? "-" : httpSt.last_method.c_str(),
                        httpSt.last_endpoint.empty() ? "-" : httpSt.last_endpoint.c_str(),
                        httpSt.last_status_code);
            ui::GridText(buf, httpSt.last_ok ? ui::kOk : ui::kDim);
        }
        ui::GridEnd();
    }

    ImGui::Separator();
    bool netEn = netSt.enabled;
    if (ImGui::Checkbox("Wave 2 原生网络重定向 (去 Frida)", &netEn))
        ak::net_redirect::SetEnabled(netEn);
    ImGui::SameLine(0, 16);
    bool redirAsset = netSt.redirect_asset;
    if (ImGui::Checkbox("重定向资源 CDN (redirect_asset)", &redirAsset))
        ak::net_redirect::SetRedirectAsset(redirAsset);
    ImGui::SameLine(0, 12);
    ImGui::TextColored(netSt.hooks_installed ? ui::kOk : ui::kDim,
                       "状态: %s (%d hooks, 重定向 %llu 次, 绕过 %llu 次)",
                       netSt.hooks_installed ? "Active" : "未激活",
                       netSt.hook_count,
                       (unsigned long long)netSt.redirected_count,
                       (unsigned long long)netSt.bypassed_count);
    if (!netSt.last_rewritten_url.empty())
        ImGui::TextDisabled("最近重定向: %s", netSt.last_rewritten_url.c_str());

    ImGui::Separator();
    {
        auto slots = ak::gm_store::GetProfileSlots();
        char slotHdr[96];
        _snprintf_s(slotHdr, sizeof(slotHdr), _TRUNCATE,
                    "多存档槽位快速切换 (%d)##profile_slots", (int)slots.size());
        if (ImGui::CollapsingHeader(slotHdr))
        {
            ImGui::SetNextItemWidth(220.0f);
            ImGui::InputTextWithHint("##slot_name", "新槽位名称（必填）",
                                     g_slotNameBuf, sizeof(g_slotNameBuf));
            ImGui::SameLine();
            if (ui::Primary("保存当前槽位"))
            {
                std::string name(g_slotNameBuf);
                ak::gm_store::SaveProfileSlot(name, "");
                if (!name.empty())
                    g_slotNameBuf[0] = '\0';
            }
            ImGui::SameLine();
            if (ui::Secondary("刷新##slots"))
                ak::gm_store::RefreshProfileSlots(false);

            if (slots.empty())
            {
                ImGui::TextDisabled("(暂无存档槽位，可先保存当前槽位)");
            }
            else
            {
                float tblH = std::min(155.0f, 34.0f + 30.0f * (float)slots.size());
                if (ImGui::BeginTable("##profile_slots_tbl", 5,
                                      ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerV |
                                      ImGuiTableFlags_ScrollY | ImGuiTableFlags_SizingStretchProp,
                                      ImVec2(0, tblH)))
                {
                    ImGui::TableSetupScrollFreeze(0, 1);
                    ImGui::TableSetupColumn("名称", ImGuiTableColumnFlags_WidthStretch, 1.8f);
                    ImGui::TableSetupColumn("类型", ImGuiTableColumnFlags_WidthFixed, 70.0f);
                    ImGui::TableSetupColumn("干员", ImGuiTableColumnFlags_WidthFixed, 54.0f);
                    ImGui::TableSetupColumn("更新时间", ImGuiTableColumnFlags_WidthFixed, 124.0f);
                    ImGui::TableSetupColumn("操作", ImGuiTableColumnFlags_WidthFixed, 126.0f);
                    ImGui::TableHeadersRow();

                    for (int i = 0; i < (int)slots.size(); ++i)
                    {
                        const auto &s = slots[i];
                        ImGui::TableNextRow();
                        ImGui::PushID(30000 + i);

                        ImGui::TableSetColumnIndex(0);
                        ImGui::TextUnformatted(s.name.c_str());
                        if (ImGui::IsItemHovered())
                        {
                            ImGui::BeginTooltip();
                            ImGui::TextColored(ui::kAccent, "%s", s.name.c_str());
                            ImGui::TextDisabled("ID: %s", s.slot_id.c_str());
                            if (!s.note.empty())
                                ImGui::TextWrapped("%s", s.note.c_str());
                            ImGui::EndTooltip();
                        }

                        ImGui::TableSetColumnIndex(1);
                        ImGui::TextColored(s.kind == "preset" ? ui::kAccent : ui::kDim,
                                           "%s", s.kind.c_str());

                        ImGui::TableSetColumnIndex(2);
                        ImGui::Text("%d人", s.char_count);

                        ImGui::TableSetColumnIndex(3);
                        if (s.updated_at > 0)
                        {
                            std::time_t ts = (std::time_t)s.updated_at;
                            std::tm tmv = {};
                            if (localtime_s(&tmv, &ts) == 0)
                            {
                                char tbuf[32];
                                std::strftime(tbuf, sizeof(tbuf), "%Y-%m-%d %H:%M", &tmv);
                                ImGui::TextUnformatted(tbuf);
                            }
                            else
                            {
                                ImGui::Text("%lld", (long long)s.updated_at);
                            }
                        }
                        else
                        {
                            ImGui::TextDisabled("-");
                        }

                        ImGui::TableSetColumnIndex(4);
                        if (ui::Primary("切换(自动备份)"))
                            ak::gm_store::ActivateProfileSlot(s.slot_id);

                        ImGui::PopID();
                    }
                    ImGui::EndTable();
                }
            }
        }
    }
}

// ============================================================================
//  Tab 2: 肉鸽构筑
// ============================================================================
void DrawRlv2BuilderTab()
{
    auto st = ak::gm_store::GetRlv2State();
    const std::string activePlayer = ak::gm_store::GetSelectedPlayer();
    const uint64_t curGen = ak::gm_store::GetPlayerGeneration();
    DrawToastBar();

    if (g_rlv2EditGen != curGen || g_rlv2EditPlayer != activePlayer)
    {
        g_rlv2EditSynced = false;
        g_rlv2EditPlayer = activePlayer;
        g_rlv2EditGen    = curGen;
    }

    const bool stateMatchesPlayer =
        st.loaded &&
        st.player_gen == curGen &&
        (activePlayer.empty() || st.player_id.empty() || st.player_id == activePlayer);

    if (stateMatchesPlayer && st.active && !g_rlv2EditSynced)
        SyncRlv2EditorsFromState(st, activePlayer, curGen);

    // Header row
    ui::Dot((stateMatchesPlayer && st.active) ? ui::kOk : ui::kWarn);
    ImGui::SameLine(0, 6);
    if (!stateMatchesPlayer)
    {
        ImGui::Text("正在同步玩家 %s 的集成战略状态...",
                    activePlayer.empty() ? "(默认)" : activePlayer.c_str());
    }
    else if (st.active)
    {
        ImGui::Text("进行中: %s (%s) | 第 %d 层 | 模式 %s | 难度 N%d | 状态 %s",
                    st.theme_name.empty() ? st.theme.c_str() : st.theme_name.c_str(),
                    st.theme.c_str(), st.zone, st.mode.c_str(), st.mode_grade, st.state.c_str());
    }
    else
    {
        ImGui::Text("当前无进行中的集成战略局（玩家: %s）",
                    st.player_id.empty() ? activePlayer.c_str() : st.player_id.c_str());
    }

    if (ui::Secondary("刷新肉鸽状态"))
    {
        g_rlv2EditSynced = false;
        g_tab2LastEndingsTheme.clear();
        ak::gm_store::RefreshRlv2State(false);
    }
    if (stateMatchesPlayer && st.active)
    {
        ImGui::SameLine();
        if (ui::Secondary("同步编辑器数值"))
            SyncRlv2EditorsFromState(st, activePlayer, curGen);
    }

    ImGui::Separator();

    if (!stateMatchesPlayer)
    {
        ImGui::TextColored(ui::kWarn, "已切换玩家存档或尚未完成同步，请等待最新状态返回（已阻止误应用旧玩家数值）。");
        return;
    }

    if (!st.active)
    {
        ImGui::TextColored(ui::kWarn, "提示: 请先在游戏内进入任意集成战略主题开一局，再点击「刷新肉鸽状态」。");
        return;
    }

    // Live run stats grid
    if (ui::GridBegin("##rlv2_kpi", 72.0f))
    {
        char buf[96];
        ui::GridRow();
        ImGui::TableSetColumnIndex(0); ui::GridLabel("源石锭");
        ImGui::TableSetColumnIndex(1);
        _snprintf_s(buf, sizeof(buf), _TRUNCATE, "%d", st.gold);
        ui::GridText(buf, ui::kWarn);
        ImGui::TableSetColumnIndex(2); ui::GridLabel("希望");
        ImGui::TableSetColumnIndex(3);
        _snprintf_s(buf, sizeof(buf), _TRUNCATE, "%d (上限 %d / 已用 %d)", st.hope, st.population_max, st.population_cost);
        ui::GridText(buf, ui::kAccent);

        ui::GridRow();
        ImGui::TableSetColumnIndex(0); ui::GridLabel("生命/护盾");
        ImGui::TableSetColumnIndex(1);
        _snprintf_s(buf, sizeof(buf), _TRUNCATE, "HP %d / %d  |  护盾 %d", st.hp_current, st.hp_max, st.shield);
        ui::GridText(buf, ui::kOk);
        ImGui::TableSetColumnIndex(2); ui::GridLabel("队伍/藏品");
        ImGui::TableSetColumnIndex(3);
        _snprintf_s(buf, sizeof(buf), _TRUNCATE, "编制 %d | 干员 %d 人 | 藏品 %d 件 | 招募券 %d",
                    st.capacity, (int)st.troop_chars.size(), (int)st.relics.size(), st.recruit_ticket_count);
        ui::GridText(buf);
        ui::GridEnd();
    }

    ImGui::Separator();

    // Quick boost buttons
    ImGui::TextColored(ui::kAccent, "一键爽玩快捷操作");
    if (ui::Primary("+999 源石锭"))
    {
        ak::json::Value p = ak::json::Value::MakeObject();
        p["gold"] = st.gold + 999;
        ak::gm_store::MutateRlv2Property(p);
    }
    ImGui::SameLine();
    if (ui::Primary("+99 希望"))
    {
        ak::json::Value p = ak::json::Value::MakeObject();
        p["hope"] = st.hope + 99;
        ak::gm_store::MutateRlv2Property(p);
    }
    ImGui::SameLine();
    if (ui::Primary("+99 护盾"))
    {
        ak::json::Value p = ak::json::Value::MakeObject();
        p["shield"] = st.shield + 99;
        ak::gm_store::MutateRlv2Property(p);
    }
    ImGui::SameLine();
    if (ui::Secondary("生命 99/99"))
    {
        ak::json::Value p = ak::json::Value::MakeObject();
        p["hp_current"] = 99;
        p["hp_max"] = 99;
        ak::gm_store::MutateRlv2Property(p);
    }
    ImGui::SameLine();
    if (ui::Secondary("编制 +10"))
    {
        ak::json::Value p = ak::json::Value::MakeObject();
        p["capacity"] = st.capacity + 10;
        ak::gm_store::MutateRlv2Property(p);
    }

    if (ui::Primary("全队满级精二专三"))
    {
        ak::json::Value req = ak::json::Value::MakeObject();
        req["action"] = "max_all";
        ak::gm_store::MutateTroop(req);
    }
    ImGui::SameLine();
    if (ui::Primary("免费刷新商店 (0折)"))
    {
        ak::json::Value req = ak::json::Value::MakeObject();
        req["action"] = "free_shop_refresh";
        req["discount"] = 0.0;
        ak::gm_store::GrantTicketOrRefreshShop(req);
    }

    ImGui::Separator();

    // Precise numeric inputs
    ImGui::TextColored(ui::kAccent, "精确数值与难度调整");
    ImGui::PushItemWidth(100.0f);
    ImGui::InputInt("源石锭##ed", &g_editGold, 0, 0); ImGui::SameLine();
    ImGui::InputInt("希望##ed", &g_editHope, 0, 0);   ImGui::SameLine();
    ImGui::InputInt("护盾##ed", &g_editShield, 0, 0); ImGui::SameLine();
    ImGui::InputInt("编制##ed", &g_editCapacity, 0, 0);
    ImGui::InputInt("当前HP##ed", &g_editHpCur, 0, 0); ImGui::SameLine();
    ImGui::InputInt("上限HP##ed", &g_editHpMax, 0, 0); ImGui::SameLine();
    ImGui::PopItemWidth();
    ImGui::SetNextItemWidth(140.0f);
    ImGui::SliderInt("难度 0~18", &g_editGrade, 0, 18, "N%d");
    ImGui::SameLine();
    const bool canApplyEdits = stateMatchesPlayer && st.active && g_rlv2EditSynced &&
                               g_rlv2EditGen == curGen && g_rlv2EditPlayer == activePlayer;
    if (!canApplyEdits) ImGui::BeginDisabled();
    if (ui::Primary("应用数值") && canApplyEdits)
    {
        ak::json::Value p = ak::json::Value::MakeObject();
        if (!activePlayer.empty())
            p["player_id"] = activePlayer;
        p["gold"]       = std::max(0, g_editGold);
        p["hope"]       = std::max(0, g_editHope);
        p["shield"]     = std::max(0, g_editShield);
        p["hp_current"] = std::max(0, g_editHpCur);
        p["hp_max"]     = std::max(1, g_editHpMax);
        p["capacity"]   = std::max(1, g_editCapacity);
        p["mode_grade"] = std::clamp(g_editGrade, 0, 18);
        ak::gm_store::MutateRlv2Property(p);
    }
    if (!canApplyEdits) ImGui::EndDisabled();

    ImGui::Separator();

    // Recruit ticket granter
    ImGui::TextColored(ui::kAccent, "发招募券");
    ImGui::SetNextItemWidth(155.0f);
    ImGui::Combo("##prof_combo", &g_ticketProfIdx, kProfLabels, kProfCount);
    ImGui::SameLine();
    ImGui::Checkbox("进阶券(SP)", &g_ticketSp); ImGui::SameLine();
    ImGui::Checkbox("免费0希望", &g_ticketFree); ImGui::SameLine();
    ImGui::Checkbox("立即弹窗", &g_ticketPushPending); ImGui::SameLine();
    if (ui::Primary("发招募券"))
    {
        ak::json::Value req = ak::json::Value::MakeObject();
        req["action"]       = "grant";
        req["profession"]   = kProfs[g_ticketProfIdx];
        req["sp"]           = g_ticketSp;
        req["free"]         = g_ticketFree;
        req["count"]        = 1;
        req["push_pending"] = g_ticketPushPending;
        ak::gm_store::GrantTicketOrRefreshShop(req);
    }

    ImGui::Separator();

    // R2-R6 Theme-specific resources
    ImGui::TextColored(ui::kAccent, "R2~R6 主题专属资源");
    if (ui::Secondary("R2 骰子+10"))
    {
        ak::json::Value p = ak::json::Value::MakeObject();
        p["dice"] = st.module_summary.dice + 10;
        ak::gm_store::MutateRlv2Property(p);
    }
    ImGui::SameLine();
    if (ui::Secondary("R2 灯火100"))
    {
        ak::json::Value p = ak::json::Value::MakeObject();
        p["sanity"] = 100;
        ak::gm_store::MutateRlv2Property(p);
    }
    ImGui::SameLine();
    if (ui::Secondary("R3 抗干扰+10"))
    {
        ak::json::Value p = ak::json::Value::MakeObject();
        p["anti_interference"] = st.module_summary.anti_interference + 10;
        ak::gm_store::MutateRlv2Property(p);
    }
    ImGui::SameLine();
    if (ui::Secondary("R3 清空坍缩"))
    {
        ak::json::Value p = ak::json::Value::MakeObject();
        p["chaos"] = 0;
        ak::gm_store::MutateRlv2Property(p);
    }
    if (ui::Secondary("R4 构想20"))
    {
        ak::json::Value p = ak::json::Value::MakeObject();
        p["fragment_count"] = 20;
        ak::gm_store::MutateRlv2Property(p);
    }
    ImGui::SameLine();
    if (ui::Secondary("R4 灵感+20"))
    {
        ak::json::Value p = ak::json::Value::MakeObject();
        p["inspiration"] = st.module_summary.inspiration + 20;
        ak::gm_store::MutateRlv2Property(p);
    }
    ImGui::SameLine();
    if (ui::Secondary("R5 免费重掷通宝+10"))
    {
        ak::json::Value p = ak::json::Value::MakeObject();
        p["copper_refresh"] = st.module_summary.copper_refresh + 10;
        ak::gm_store::MutateRlv2Property(p);
    }
    ImGui::SameLine();
    if (ui::Secondary("R6 行动点+20"))
    {
        ak::json::Value p = ak::json::Value::MakeObject();
        p["action_point"] = st.module_summary.action_point + 20;
        ak::gm_store::MutateRlv2Property(p);
    }

    ImGui::Separator();

    // Hidden Ending Locker (collapsible)
    if (!st.theme.empty() && st.theme != g_tab2LastEndingsTheme)
    {
        g_tab2LastEndingsTheme = st.theme;
        if (ak::gm_store::GetEndingsTheme() != st.theme || ak::gm_store::GetEndings().empty())
            ak::gm_store::RefreshEndings(st.theme);
    }
    {
        auto endings = ak::gm_store::GetEndings();
        char endHdr[96];
        _snprintf_s(endHdr, sizeof(endHdr), _TRUNCATE,
                    "隐藏结局一键锁定 (%d)##rlv2_endings", (int)endings.size());
        if (ImGui::CollapsingHeader(endHdr))
        {
            ImGui::Checkbox("同时注入前置藏品", &g_grantTriggerRelics);
            ImGui::SameLine();
            if (ui::Secondary("刷新结局##endings"))
                ak::gm_store::RefreshEndings(st.theme);

            if (endings.empty())
            {
                ImGui::TextDisabled("正在加载 %s 结局列表...", st.theme.c_str());
            }
            else
            {
                float endH = std::min(165.0f, 34.0f + 30.0f * (float)endings.size());
                if (ImGui::BeginTable("##rlv2_endings_tbl", 4,
                                      ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerV |
                                      ImGuiTableFlags_ScrollY | ImGuiTableFlags_SizingStretchProp,
                                      ImVec2(0, endH)))
                {
                    ImGui::TableSetupScrollFreeze(0, 1);
                    ImGui::TableSetupColumn("结局", ImGuiTableColumnFlags_WidthStretch, 1.2f);
                    ImGui::TableSetupColumn("描述", ImGuiTableColumnFlags_WidthStretch, 2.2f);
                    ImGui::TableSetupColumn("前置藏品", ImGuiTableColumnFlags_WidthFixed, 68.0f);
                    ImGui::TableSetupColumn("操作", ImGuiTableColumnFlags_WidthFixed, 96.0f);
                    ImGui::TableHeadersRow();

                    for (int i = 0; i < (int)endings.size(); ++i)
                    {
                        const auto &en = endings[i];
                        ImGui::TableNextRow();
                        ImGui::PushID(40000 + i);

                        ImGui::TableSetColumnIndex(0);
                        ImGui::TextUnformatted(en.name.c_str());
                        if (ImGui::IsItemHovered())
                        {
                            ImGui::BeginTooltip();
                            ImGui::PushTextWrapPos(360.0f);
                            ImGui::TextColored(ui::kAccent, "%s", en.name.c_str());
                            ImGui::TextDisabled("ID: %s", en.id.c_str());
                            if (!en.desc.empty())
                                ImGui::TextWrapped("%s", en.desc.c_str());
                            ImGui::PopTextWrapPos();
                            ImGui::EndTooltip();
                        }

                        ImGui::TableSetColumnIndex(1);
                        ImGui::TextUnformatted(en.desc.c_str());

                        ImGui::TableSetColumnIndex(2);
                        if (en.trigger_relic_count > 0)
                            ImGui::TextColored(ui::kWarn, "%d 件", en.trigger_relic_count);
                        else
                            ImGui::TextDisabled("默认/无");

                        ImGui::TableSetColumnIndex(3);
                        if (ui::Primary("锁定此结局"))
                            ak::gm_store::LockEnding(en.id, g_grantTriggerRelics);

                        ImGui::PopID();
                    }
                    ImGui::EndTable();
                }
            }
        }
    }

    ImGui::Separator();

    // Current run troop list
    ImGui::Text("当前局内队伍 (%d 人)", (int)st.troop_chars.size());
    if (ImGui::BeginTable("##rlv2_troop", 5,
                          ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerV |
                          ImGuiTableFlags_ScrollY | ImGuiTableFlags_SizingStretchProp,
                          ImVec2(0, 150.0f)))
    {
        ImGui::TableSetupScrollFreeze(0, 1);
        ImGui::TableSetupColumn("干员", ImGuiTableColumnFlags_WidthStretch, 2.0f);
        ImGui::TableSetupColumn("职业", ImGuiTableColumnFlags_WidthFixed, 56.0f);
        ImGui::TableSetupColumn("练度", ImGuiTableColumnFlags_WidthFixed, 72.0f);
        ImGui::TableSetupColumn("类型", ImGuiTableColumnFlags_WidthFixed, 68.0f);
        ImGui::TableSetupColumn("操作", ImGuiTableColumnFlags_WidthFixed, 62.0f);
        ImGui::TableHeadersRow();

        for (int i = 0; i < (int)st.troop_chars.size(); ++i)
        {
            const auto &ch = st.troop_chars[i];
            ImGui::TableNextRow();
            ImGui::PushID(i);

            ImGui::TableSetColumnIndex(0);
            ImGui::Text("%s (%s)", ch.name.c_str(), ch.char_id.c_str());

            ImGui::TableSetColumnIndex(1);
            ImGui::TextUnformatted(ch.profession_cn.c_str());

            ImGui::TableSetColumnIndex(2);
            ImGui::Text("精%d Lv.%d", ch.evolve, ch.level);

            ImGui::TableSetColumnIndex(3);
            ImGui::TextColored(ch.type == "FREE" ? ui::kOk : ui::kDim, "%s", ch.type.c_str());

            ImGui::TableSetColumnIndex(4);
            if (ImGui::SmallButton("移出"))
            {
                ak::json::Value req = ak::json::Value::MakeObject();
                req["action"]  = "remove_char";
                req["inst_id"] = ch.inst_id;
                ak::gm_store::MutateTroop(req);
            }
            ImGui::PopID();
        }
        ImGui::EndTable();
    }
}

// ============================================================================
//  Tab 3: 藏品与套装
// ============================================================================
void DrawRelicsTab()
{
    auto st      = ak::gm_store::GetRlv2State();
    auto presets = ak::gm_store::GetPresets();
    auto cat     = ak::gm_store::GetRelicCatalog();
    DrawToastBar();

    // Auto-select active run theme once
    if (!g_themeAutoSynced && st.active && !st.theme.empty())
    {
        int idx = ThemeIndexOf(st.theme);
        if (idx >= 0)
        {
            g_selectedThemeIdx = idx;
            g_themeAutoSynced = true;
        }
    }

    const std::string curTheme = kThemes[g_selectedThemeIdx];
    if (curTheme != g_tab3LastCustomPresetsTheme)
    {
        g_tab3LastCustomPresetsTheme = curTheme;
        ak::gm_store::RefreshCustomPresets(curTheme);
    }

    // Theme selector
    ImGui::SetNextItemWidth(220.0f);
    if (ImGui::Combo("主题目录", &g_selectedThemeIdx, kThemeLabels, kThemeCount))
    {
        std::string th = kThemes[g_selectedThemeIdx];
        g_tab3LastCustomPresetsTheme = th;
        ak::gm_store::RefreshPresets(th);
        ak::gm_store::RefreshCustomPresets(th);
        ak::gm_store::SearchRelics(th, g_relicQueryBuf);
    }
    ImGui::SameLine();
    if (ui::Secondary("刷新套装与藏品"))
    {
        ak::gm_store::RefreshPresets(curTheme);
        ak::gm_store::RefreshCustomPresets(curTheme);
        ak::gm_store::SearchRelics(curTheme, g_relicQueryBuf);
        ak::gm_store::RefreshRlv2State(true);
    }
    if (st.active && st.theme != curTheme)
    {
        ImGui::SameLine();
        ImGui::TextColored(ui::kWarn, "(当前进行局为 %s)", st.theme.c_str());
    }

    // One-click presets row
    ImGui::Separator();
    ImGui::TextColored(ui::kAccent, "一键爽玩套装预设 (%s)", curTheme.c_str());
    if (presets.empty())
    {
        ImGui::TextDisabled("正在加载套装预设...");
    }
    else
    {
        for (int i = 0; i < (int)presets.size(); ++i)
        {
            if (i > 0) ImGui::SameLine();
            ImGui::PushID(i);
            const auto &pr = presets[i];
            std::string btnLabel = pr.name + " (" + std::to_string(pr.relic_ids.size()) + ")";
            if (ui::Primary(btnLabel.c_str()))
            {
                ak::json::Value req = ak::json::Value::MakeObject();
                req["action"]    = "apply_preset";
                req["preset_id"] = pr.id;
                ak::gm_store::MutateRelics(req);
            }
            if (ImGui::IsItemHovered())
            {
                ImGui::BeginTooltip();
                ImGui::PushTextWrapPos(380.0f);
                ImGui::TextColored(ui::kAccent, "%s", pr.name.c_str());
                ImGui::TextWrapped("%s", pr.desc.c_str());
                ImGui::Separator();
                for (const auto &rn : pr.relic_names)
                    ImGui::BulletText("%s", rn.c_str());
                ImGui::PopTextWrapPos();
                ImGui::EndTooltip();
            }
            ImGui::PopID();
        }
    }

    // Custom relic presets (collapsible)
    {
        auto customPresets = ak::gm_store::GetCustomPresets();
        char cpHdr[96];
        _snprintf_s(cpHdr, sizeof(cpHdr), _TRUNCATE,
                    "我的自定义藏品预设 (%d)##custom_presets", (int)customPresets.size());
        if (ImGui::CollapsingHeader(cpHdr))
        {
            ImGui::SetNextItemWidth(230.0f);
            ImGui::InputTextWithHint("##cp_name", "输入预设名称",
                                     g_customPresetBuf, sizeof(g_customPresetBuf));
            ImGui::SameLine();
            if (ui::Primary("存当前藏品为预设"))
            {
                std::vector<std::string> rids;
                rids.reserve(st.relics.size());
                for (const auto &rel : st.relics)
                {
                    if (!rel.id.empty() &&
                        std::find(rids.begin(), rids.end(), rel.id) == rids.end())
                    {
                        rids.push_back(rel.id);
                    }
                }
                std::string name(g_customPresetBuf);
                ak::gm_store::SaveCustomPreset(name, curTheme, rids);
                if (!name.empty() && !rids.empty())
                    g_customPresetBuf[0] = '\0';
            }
            ImGui::SameLine();
            if (ui::Secondary("刷新##cp"))
                ak::gm_store::RefreshCustomPresets(curTheme);
            ImGui::SameLine();
            ImGui::TextDisabled("当前局藏品: %d 件", (int)st.relics.size());

            if (customPresets.empty())
            {
                ImGui::TextDisabled("(暂无 %s 的自定义藏品预设)", curTheme.c_str());
            }
            else
            {
                float cpH = std::min(150.0f, 34.0f + 30.0f * (float)customPresets.size());
                if (ImGui::BeginTable("##custom_presets_tbl", 3,
                                      ImGuiTableFlags_RowBg | ImGuiTableFlags_BordersInnerV |
                                      ImGuiTableFlags_ScrollY | ImGuiTableFlags_SizingStretchProp,
                                      ImVec2(0, cpH)))
                {
                    ImGui::TableSetupScrollFreeze(0, 1);
                    ImGui::TableSetupColumn("预设名称", ImGuiTableColumnFlags_WidthStretch, 2.0f);
                    ImGui::TableSetupColumn("藏品数", ImGuiTableColumnFlags_WidthFixed, 62.0f);
                    ImGui::TableSetupColumn("操作", ImGuiTableColumnFlags_WidthFixed, 108.0f);
                    ImGui::TableHeadersRow();

                    for (int i = 0; i < (int)customPresets.size(); ++i)
                    {
                        const auto &cp = customPresets[i];
                        ImGui::TableNextRow();
                        ImGui::PushID(50000 + i);

                        ImGui::TableSetColumnIndex(0);
                        ImGui::TextUnformatted(cp.name.c_str());
                        if (ImGui::IsItemHovered())
                        {
                            ImGui::BeginTooltip();
                            ImGui::TextColored(ui::kAccent, "%s", cp.name.c_str());
                            ImGui::TextDisabled("ID: %s | 主题: %s", cp.id.c_str(), cp.theme.c_str());
                            if (!cp.desc.empty())
                                ImGui::TextWrapped("%s", cp.desc.c_str());
                            ImGui::EndTooltip();
                        }

                        ImGui::TableSetColumnIndex(1);
                        ImGui::Text("%d 件", (int)cp.relic_ids.size());

                        ImGui::TableSetColumnIndex(2);
                        if (ui::Primary("应用"))
                            ak::gm_store::ApplyCustomPreset(cp.id);
                        ImGui::SameLine();
                        if (ui::Secondary("删除"))
                            ak::gm_store::DeleteCustomPreset(cp.id);

                        ImGui::PopID();
                    }
                    ImGui::EndTable();
                }
            }
        }
    }

    ImGui::Separator();

    // Split: Left = Catalog Search, Right = Owned Relics
    if (ImGui::BeginTable("##relics_split", 2, ImGuiTableFlags_Resizable | ImGuiTableFlags_BordersInnerV))
    {
        ImGui::TableSetupColumn("catalog", ImGuiTableColumnFlags_WidthStretch, 1.35f);
        ImGui::TableSetupColumn("owned",   ImGuiTableColumnFlags_WidthStretch, 1.0f);
        ImGui::TableNextRow();

        // Left: Catalog Search
        ImGui::TableSetColumnIndex(0);
        ImGui::SetNextItemWidth(-120.0f);
        bool enterHit = ImGui::InputTextWithHint("##relic_q", "搜索中文名/效果/ID (回车搜索)",
                                                 g_relicQueryBuf, sizeof(g_relicQueryBuf),
                                                 ImGuiInputTextFlags_EnterReturnsTrue);
        ImGui::SameLine();
        if (enterHit || ui::Primary("搜索##rel"))
            ak::gm_store::SearchRelics(curTheme, g_relicQueryBuf);
        ImGui::SameLine();
        if (ui::Secondary("清空##rel"))
        {
            g_relicQueryBuf[0] = '\0';
            ak::gm_store::SearchRelics(curTheme, "");
        }
        ImGui::TextDisabled("匹配 %d 件 (展示前 %d 件)", cat.total, (int)cat.items.size());

        float availH = std::max(160.0f, ImGui::GetContentRegionAvail().y - 4.0f);
        if (ImGui::BeginTable("##relic_cat_tbl", 3,
                              ImGuiTableFlags_RowBg | ImGuiTableFlags_ScrollY | ImGuiTableFlags_SizingStretchProp,
                              ImVec2(0, availH)))
        {
            ImGui::TableSetupScrollFreeze(0, 1);
            ImGui::TableSetupColumn("名称", ImGuiTableColumnFlags_WidthStretch, 1.3f);
            ImGui::TableSetupColumn("效果", ImGuiTableColumnFlags_WidthStretch, 2.0f);
            ImGui::TableSetupColumn("操作", ImGuiTableColumnFlags_WidthFixed, 54.0f);
            ImGui::TableHeadersRow();

            for (int i = 0; i < (int)cat.items.size(); ++i)
            {
                const auto &it = cat.items[i];
                ImGui::TableNextRow();
                ImGui::PushID(i);

                ImGui::TableSetColumnIndex(0);
                ImGui::TextUnformatted(it.name.c_str());
                if (ImGui::IsItemHovered())
                {
                    ImGui::BeginTooltip();
                    ImGui::PushTextWrapPos(360.0f);
                    ImGui::TextColored(ui::kAccent, "%s", it.name.c_str());
                    ImGui::TextDisabled("ID: %s", it.id.c_str());
                    if (!it.usage.empty()) ImGui::TextWrapped("效果: %s", it.usage.c_str());
                    if (!it.desc.empty())  ImGui::TextDisabled("%s", it.desc.c_str());
                    ImGui::PopTextWrapPos();
                    ImGui::EndTooltip();
                }

                ImGui::TableSetColumnIndex(1);
                ImGui::TextUnformatted(it.usage.empty() ? it.id.c_str() : it.usage.c_str());

                ImGui::TableSetColumnIndex(2);
                if (ImGui::SmallButton("添加"))
                {
                    ak::json::Value req = ak::json::Value::MakeObject();
                    req["action"]   = "add";
                    req["relic_id"] = it.id;
                    req["count"]    = 1;
                    ak::gm_store::MutateRelics(req);
                }
                ImGui::PopID();
            }
            ImGui::EndTable();
        }

        // Right: Current Owned Relics
        ImGui::TableSetColumnIndex(1);
        ImGui::Text("已持有藏品 (%d 件)", (int)st.relics.size());
        float ownedH = std::max(160.0f, ImGui::GetContentRegionAvail().y - 4.0f);
        if (ImGui::BeginTable("##relic_owned_tbl", 3,
                              ImGuiTableFlags_RowBg | ImGuiTableFlags_ScrollY | ImGuiTableFlags_SizingStretchProp,
                              ImVec2(0, ownedH)))
        {
            ImGui::TableSetupScrollFreeze(0, 1);
            ImGui::TableSetupColumn("名称", ImGuiTableColumnFlags_WidthStretch, 2.0f);
            ImGui::TableSetupColumn("层",   ImGuiTableColumnFlags_WidthFixed, 34.0f);
            ImGui::TableSetupColumn("操作", ImGuiTableColumnFlags_WidthFixed, 92.0f);
            ImGui::TableHeadersRow();

            for (int i = 0; i < (int)st.relics.size(); ++i)
            {
                const auto &r = st.relics[i];
                ImGui::TableNextRow();
                ImGui::PushID(10000 + i);

                ImGui::TableSetColumnIndex(0);
                ImGui::TextUnformatted(r.name.c_str());
                if (ImGui::IsItemHovered() && (!r.usage.empty() || !r.id.empty()))
                {
                    ImGui::BeginTooltip();
                    ImGui::PushTextWrapPos(320.0f);
                    ImGui::TextColored(ui::kAccent, "%s (%s)", r.name.c_str(), r.index.c_str());
                    ImGui::TextDisabled("%s", r.id.c_str());
                    if (!r.usage.empty()) ImGui::TextWrapped("%s", r.usage.c_str());
                    ImGui::PopTextWrapPos();
                    ImGui::EndTooltip();
                }

                ImGui::TableSetColumnIndex(1);
                ImGui::Text("%d", r.layer);

                ImGui::TableSetColumnIndex(2);
                if (ImGui::SmallButton("+1"))
                {
                    ak::json::Value req = ak::json::Value::MakeObject();
                    req["action"]   = "set_layer";
                    req["relic_id"] = r.index.empty() ? r.id : r.index;
                    req["layer"]    = r.layer + 1;
                    ak::gm_store::MutateRelics(req);
                }
                ImGui::SameLine();
                if (ImGui::SmallButton("移除"))
                {
                    ak::json::Value req = ak::json::Value::MakeObject();
                    req["action"]   = "remove";
                    req["relic_id"] = r.index.empty() ? r.id : r.index;
                    ak::gm_store::MutateRelics(req);
                }
                ImGui::PopID();
            }
            ImGui::EndTable();
        }

        ImGui::EndTable();
    }
}

// ============================================================================
//  Tab 4: 特殊干员 & SL
// ============================================================================
void DrawSpecialOpsAndSlTab()
{
    auto ops   = ak::gm_store::GetSpecialOps();
    auto snaps = ak::gm_store::GetSnapshots();
    DrawToastBar();

    float totalH = std::max(260.0f, ImGui::GetContentRegionAvail().y);
    float upperH = totalH * 0.54f;

    // ---- Upper: 30 Special Operators ----
    ImGui::BeginChild("##special_ops_sec", ImVec2(0, upperH), ImGuiChildFlags_Border);
    ImGui::TextColored(ui::kAccent, "30 名特殊模式干员 — 一键免费精二入队 (%d 名)", (int)ops.size());

    auto filterBtn = [&](const char *label, int id) {
        bool active = (g_specGroupFilter == id);
        if (active)
        {
            if (ui::Primary(label)) g_specGroupFilter = id;
        }
        else
        {
            if (ui::Secondary(label)) g_specGroupFilter = id;
        }
    };

    filterBtn("全部", 0);        ImGui::SameLine();
    filterBtn("6★精英", 1);    ImGui::SameLine();
    filterBtn("5★精英", 2);    ImGui::SameLine();
    filterBtn("高危NPC", 3);     ImGui::SameLine();
    filterBtn("预备干员", 4);    ImGui::SameLine();
    ImGui::SetNextItemWidth(160.0f);
    ImGui::InputTextWithHint("##spec_q", "筛选名称/ID", g_specSearchBuf, sizeof(g_specSearchBuf));
    ImGui::SameLine();
    if (ui::Secondary("刷新##spec"))
        ak::gm_store::RefreshSpecialOps(false);

    static const char *const kGroupKeys[] = { "", "elite_6star", "elite_5star", "special_npc", "reserve" };
    std::string needle(g_specSearchBuf);

    if (ImGui::BeginTable("##spec_ops_tbl", 6,
                          ImGuiTableFlags_RowBg | ImGuiTableFlags_ScrollY | ImGuiTableFlags_SizingStretchProp))
    {
        ImGui::TableSetupScrollFreeze(0, 1);
        ImGui::TableSetupColumn("干员", ImGuiTableColumnFlags_WidthStretch, 1.8f);
        ImGui::TableSetupColumn("星级", ImGuiTableColumnFlags_WidthFixed, 44.0f);
        ImGui::TableSetupColumn("职业", ImGuiTableColumnFlags_WidthFixed, 54.0f);
        ImGui::TableSetupColumn("上限", ImGuiTableColumnFlags_WidthFixed, 68.0f);
        ImGui::TableSetupColumn("立绘状态", ImGuiTableColumnFlags_WidthStretch, 1.2f);
        ImGui::TableSetupColumn("操作", ImGuiTableColumnFlags_WidthFixed, 108.0f);
        ImGui::TableHeadersRow();

        for (int i = 0; i < (int)ops.size(); ++i)
        {
            const auto &op = ops[i];
            if (g_specGroupFilter > 0 && op.group != kGroupKeys[g_specGroupFilter])
                continue;
            if (!needle.empty() &&
                !ContainsNoCase(op.name, needle) &&
                !ContainsNoCase(op.char_id, needle) &&
                !ContainsNoCase(op.appellation, needle) &&
                !ContainsNoCase(op.profession_cn, needle))
                continue;

            ImGui::TableNextRow();
            ImGui::PushID(i);

            ImGui::TableSetColumnIndex(0);
            ImGui::Text("%s (%s)", op.name.c_str(), op.char_id.c_str());

            ImGui::TableSetColumnIndex(1);
            ImGui::TextColored(op.stars >= 6 ? ui::kWarn : (op.stars == 5 ? ui::kAccent : ui::kText),
                               "%d★", op.stars);

            ImGui::TableSetColumnIndex(2);
            ImGui::TextUnformatted(op.profession_cn.c_str());

            ImGui::TableSetColumnIndex(3);
            ImGui::Text("精%d Lv.%d", op.max_evolve, op.max_level);

            ImGui::TableSetColumnIndex(4);
            if (op.has_missing_e2_art)
                ImGui::TextColored(ui::kWarn, "缺E2立绘(自动回退)");
            else
                ImGui::TextColored(ui::kOk, "完整");

            ImGui::TableSetColumnIndex(5);
            if (ui::Primary("免费精二入队"))
            {
                ak::json::Value req = ak::json::Value::MakeObject();
                req["action"]  = "inject_char";
                req["char_id"] = op.char_id;
                req["free"]    = true;
                ak::gm_store::MutateTroop(req);
            }
            ImGui::PopID();
        }
        ImGui::EndTable();
    }
    ImGui::EndChild();

    // ---- Lower: Roguelike SL Snapshots ----
    ImGui::BeginChild("##rlv2_sl_sec", ImVec2(0, 0), ImGuiChildFlags_Border);
    ImGui::TextColored(ui::kAccent, "肉鸽 SL 快照管理 (%d 份)", (int)snaps.size());

    ImGui::SetNextItemWidth(260.0f);
    ImGui::InputTextWithHint("##snap_name", "快照备注名（留空自动命名）", g_snapNameBuf, sizeof(g_snapNameBuf));
    ImGui::SameLine();
    if (ui::Primary("保存当前快照"))
    {
        ak::gm_store::SaveSnapshot(g_snapNameBuf);
        g_snapNameBuf[0] = '\0';
    }
    ImGui::SameLine();
    if (ui::Secondary("刷新快照列表"))
        ak::gm_store::RefreshSnapshots(false);

    if (ImGui::BeginTable("##sl_snaps_tbl", 5,
                          ImGuiTableFlags_RowBg | ImGuiTableFlags_ScrollY | ImGuiTableFlags_SizingStretchProp))
    {
        ImGui::TableSetupScrollFreeze(0, 1);
        ImGui::TableSetupColumn("名称", ImGuiTableColumnFlags_WidthStretch, 1.8f);
        ImGui::TableSetupColumn("类型", ImGuiTableColumnFlags_WidthFixed, 54.0f);
        ImGui::TableSetupColumn("进度", ImGuiTableColumnFlags_WidthStretch, 1.1f);
        ImGui::TableSetupColumn("资源", ImGuiTableColumnFlags_WidthStretch, 1.3f);
        ImGui::TableSetupColumn("操作", ImGuiTableColumnFlags_WidthFixed, 112.0f);
        ImGui::TableHeadersRow();

        for (int i = 0; i < (int)snaps.size(); ++i)
        {
            const auto &sn = snaps[i];
            ImGui::TableNextRow();
            ImGui::PushID(20000 + i);

            ImGui::TableSetColumnIndex(0);
            ImGui::TextUnformatted(sn.name.c_str());

            ImGui::TableSetColumnIndex(1);
            ImGui::TextColored(sn.is_auto ? ui::kDim : ui::kAccent, "%s", sn.is_auto ? "自动" : "手动");

            ImGui::TableSetColumnIndex(2);
            ImGui::Text("%s Z%d N%d", sn.theme.c_str(), sn.zone, sn.mode_grade);

            ImGui::TableSetColumnIndex(3);
            ImGui::Text("锭%d 望%d 藏%d 人%d", sn.gold, sn.hope, sn.relic_count, sn.char_count);

            ImGui::TableSetColumnIndex(4);
            if (ui::Primary("读档"))
                ak::gm_store::RestoreSnapshot(sn.id);
            ImGui::SameLine();
            if (ui::Secondary("删除"))
                ak::gm_store::DeleteSnapshot(sn.id);

            ImGui::PopID();
        }
        ImGui::EndTable();
    }
    ImGui::EndChild();
}

// ============================================================================
//  Tab 5: 立绘替换
// ============================================================================
void DrawIllustTab()
{
    auto st = ak::illust_fallback::GetStatus();
    if (!g_illustDirInit)
    {
        CopyToBuf(g_illustDirBuf, sizeof(g_illustDirBuf), st.custom_dir);
        g_illustDirInit = true;
    }

    DrawToastBar();

    ui::Dot(st.hooks_installed ? ui::kOk : ui::kWarn);
    ImGui::SameLine(0, 6);
    ImGui::Text("原生 C++ 立绘回退 & 本地 PNG 替换 — %s",
                st.hooks_installed ? "IL2CPP 钩子已激活" : "配置已就绪（等待 IL2CPP）");
    ImGui::Separator();

    bool en = st.enabled;
    if (ImGui::Checkbox("启用立绘回退 / PNG 替换", &en))
        ak::illust_fallback::SetEnabled(en);
    ImGui::SameLine(0, 16);
    if (ui::Primary("重载 PNG 缓存 & 配置"))
        ak::illust_fallback::ReloadConfigAndClearCache();
    ImGui::SameLine();
    if (ui::Secondary("仅清空 Sprite 缓存"))
        ak::illust_fallback::ClearCache();

    ImGui::SetNextItemWidth(420.0f);
    ImGui::InputText("自定义立绘目录", g_illustDirBuf, sizeof(g_illustDirBuf));
    ImGui::SameLine();
    if (ui::Secondary("应用目录"))
        ak::illust_fallback::SetCustomDir(g_illustDirBuf);

    if (ui::GridBegin("##illust_info", 92.0f))
    {
        char buf[128];
        ui::GridRow();
        ImGui::TableSetColumnIndex(0); ui::GridLabel("配置文件");
        ImGui::TableSetColumnIndex(1); ui::GridText(st.config_path.empty() ? "(内置默认)" : st.config_path.c_str(), ui::kDim);
        ImGui::TableSetColumnIndex(2); ui::GridLabel("命中统计");
        ImGui::TableSetColumnIndex(3);
        _snprintf_s(buf, sizeof(buf), _TRUNCATE, "回退=%llu | PNG替换=%llu | 缓存=%llu",
                    (unsigned long long)st.fallback_hits,
                    (unsigned long long)st.custom_png_hits,
                    (unsigned long long)st.cached_sprites);
        ui::GridText(buf, ui::kOk);

        ui::GridRow();
        ImGui::TableSetColumnIndex(0); ui::GridLabel("Amiya E1");
        ImGui::TableSetColumnIndex(1); ui::GridText(st.default_e1.c_str(), ui::kAccent);
        ImGui::TableSetColumnIndex(2); ui::GridLabel("Amiya E2");
        ImGui::TableSetColumnIndex(3); ui::GridText(st.default_e2.c_str(), ui::kAccent);
        ui::GridEnd();
    }

    if (!st.last_error.empty())
        ImGui::TextColored(ui::kBad, "最近错误: %s", st.last_error.c_str());

    ImGui::Separator();

    // Two panes: discovered PNGs + overrides on left, recent event log on right
    if (ImGui::BeginTable("##illust_split", 2, ImGuiTableFlags_Resizable | ImGuiTableFlags_BordersInnerV))
    {
        ImGui::TableSetupColumn("pngs",   ImGuiTableColumnFlags_WidthStretch, 1.0f);
        ImGui::TableSetupColumn("events", ImGuiTableColumnFlags_WidthStretch, 1.3f);
        ImGui::TableNextRow();

        ImGui::TableSetColumnIndex(0);
        ImGui::Text("已发现本地 PNG (%d 个) & 覆盖映射 (%d 条) | 变换 (%llu 条)",
                    (int)st.discovered_pngs.size(), (int)st.overrides.size(),
                    (unsigned long long)st.transform_count);
        float h = std::max(140.0f, ImGui::GetContentRegionAvail().y - 4.0f);
        ImGui::BeginChild("##png_list", ImVec2(0, h), ImGuiChildFlags_Border);
        if (st.discovered_pngs.empty())
        {
            ImGui::TextDisabled("(目录内暂未发现 .png 文件)");
        }
        else
        {
            for (const auto &f : st.discovered_pngs)
            {
                ImGui::BulletText("%s  (%.1f KB)", f.filename.c_str(), (double)f.size_bytes / 1024.0);
            }
        }
        if (!st.overrides.empty())
        {
            ImGui::Separator();
            ImGui::TextDisabled("illust_fallback.json overrides:");
            for (const auto &[k, v] : st.overrides)
                ImGui::TextColored(ui::kAccent, "  %s -> %s", k.c_str(), v.c_str());
        }
        ImGui::EndChild();

        ImGui::TableSetColumnIndex(1);
        ImGui::Text("近期缺失回退 / 替换事件 (%d 条)", (int)st.recent_events.size());
        ImGui::BeginChild("##illust_events", ImVec2(0, h), ImGuiChildFlags_Border);
        for (const auto &ev : st.recent_events)
        {
            ImVec4 col = ui::kDim;
            if (ev.kind == "PNG")           col = ui::kOk;
            else if (ev.kind == "FALLBACK") col = ui::kWarn;
            else if (ev.kind == "WARN")     col = ui::kBad;
            ImGui::TextColored(col, "[%s][%s]", ev.time_str.c_str(), ev.kind.c_str());
            ImGui::SameLine(0, 6);
            if (!ev.illust_id.empty())
                ImGui::TextWrapped("%s: %s", ev.illust_id.c_str(), ev.detail.c_str());
            else
                ImGui::TextWrapped("%s", ev.detail.c_str());
        }
        ImGui::EndChild();

        ImGui::EndTable();
    }
}

// ============================================================================
//  Tab 6: IL2CPP 工具箱 & 状态同步
// ============================================================================
void DrawTrainerSyncSubTab()
{
    auto st = ak::battle_trainer::GetState();
    const bool officialStandalone = IsOfficialStandalone();
    const bool offline = IsStandaloneOffline();
    const bool trainerAllowed = (!officialStandalone && ak::battle_trainer::IsTrainerAllowed());
    if (!offline)
        DrawToastBar();

    if (officialStandalone)
    {
        ui::Dot(st.hooks_installed ? ui::kOk : ui::kWarn);
        ImGui::SameLine(0, 6);
        ImGui::TextColored(ui::kOk,
                           "官服独立安全模式（已禁用战斗修改器写钩子与 F7–F10 热键，仅保留只读 DPS 统计与战况桥 | 遥测钩子=%d/%d | 战斗中=%s）",
                           st.active_hooks, st.total_hooks,
                           st.in_battle ? "是" : "否");
    }
    else if (!trainerAllowed)
    {
        ui::Dot(st.hooks_installed ? ui::kOk : ui::kWarn);
        ImGui::SameLine(0, 6);
        ImGui::TextColored(ui::kWarn,
                           "战斗修改器写钩子已在配置中禁用（仅保留只读 DPS 遥测 | 遥测钩子=%d/%d | 战斗中=%s）",
                           st.active_hooks, st.total_hooks,
                           st.in_battle ? "是" : "否");
    }
    else if (offline)
    {
        ui::Dot(st.hooks_installed ? ui::kOk : ui::kWarn);
        ImGui::SameLine(0, 6);
        ImGui::TextColored(ui::kOk,
                           "本地独立战斗修改器（离线模式，无 :8444 通信 | IL2CPP 钩子=%d/%d | 战斗中=%s | 已执行=%llu）",
                           st.active_hooks, st.total_hooks,
                           st.in_battle ? "是" : "否",
                           (unsigned long long)st.commands_executed);
    }
    else
    {
        ui::Dot(st.synced ? ui::kOk : ui::kWarn);
        ImGui::SameLine(0, 6);
        ImGui::Text(":8444 TrainerState 双向同步 (rev=#%d | IL2CPP 钩子=%d/%d | 战斗中=%s | 待处理=%d | 已执行=%llu)",
                    st.revision, st.active_hooks, st.total_hooks,
                    st.in_battle ? "是" : "否",
                    st.pending_count,
                    (unsigned long long)st.commands_executed);
    }
    if (!st.hook_summary.empty())
        ImGui::TextDisabled("%s", st.hook_summary.c_str());
    if (!st.last_error.empty())
        ImGui::TextColored(ui::kWarn, "提示: %s", st.last_error.c_str());

    if (trainerAllowed)
    {
        if (!offline)
        {
            if (ui::Secondary("从 :8444 拉取"))
                ak::gm_store::SyncTrainerState(false);
            ImGui::SameLine();
            if (ui::Primary("推送当前状态到 :8444"))
                ak::gm_store::PushTrainerState(ak::battle_trainer::ToAdminJsonValue());
            ImGui::SameLine();
        }
        if (ui::Danger("清场秒杀全敌"))
        {
            if (offline)
            {
                ak::battle_trainer::TriggerKillAllEnemies();
            }
            else
            {
                ak::json::Value p = ak::json::Value::MakeObject();
                p["command"] = "kill_all_enemies";
                ak::gm_store::PushTrainerState(p);
            }
        }
        ImGui::SameLine();
        if (ui::Primary("直接战斗胜利"))
        {
            if (offline)
            {
                ak::battle_trainer::TriggerWinBattle();
            }
            else
            {
                ak::json::Value p = ak::json::Value::MakeObject();
                p["command"] = "win_battle";
                ak::gm_store::PushTrainerState(p);
            }
        }
        ImGui::SameLine();
        if (ui::Secondary("全部重置"))
        {
            ak::battle_trainer::ResetLocalDefaults();
            if (!offline)
            {
                ak::json::Value p = ak::json::Value::MakeObject();
                p["reset"] = true;
                ak::gm_store::PushTrainerState(p);
            }
        }
        ImGui::SameLine();
    }
    if (ui::Secondary("重载立绘"))
    {
        if (offline)
        {
            ak::illust_fallback::ReloadConfigAndClearCache();
        }
        else
        {
            ak::json::Value p = ak::json::Value::MakeObject();
            p["command"] = "reload_illusts";
            ak::gm_store::PushTrainerState(p);
        }
    }

    if (trainerAllowed)
    {
        ImGui::Separator();

        auto pushBoolField = [offline](const char *key, bool val) {
            if (offline) return;
            ak::json::Value p = ak::json::Value::MakeObject();
            p[key] = val;
            ak::gm_store::PushTrainerState(p);
        };

        bool localChanged = false;
        auto flagBox = [&](const char *label, const char *key, bool &field) {
            if (ImGui::Checkbox(label, &field))
            {
                localChanged = true;
                pushBoolField(key, field);
            }
        };

        if (ImGui::BeginTable("##trainer_flags", 3, ImGuiTableFlags_SizingStretchSame))
        {
            ImGui::TableNextRow();
            ImGui::TableSetColumnIndex(0);
            flagBox("零费用 (zero_cost)",                 "zero_cost",           st.zero_cost);
            flagBox("零部署位 (zero_deploy_cnt)",          "zero_deploy_cnt",     st.zero_deploy_cnt);
            flagBox("任意地形部署 (deploy_everywhere)",     "deploy_everywhere",   st.deploy_everywhere);
            flagBox("零再部署冷却 (zero_cooldown)",         "zero_cooldown",       st.zero_cooldown);
            flagBox("无限召唤物 (unlimited_token)",         "unlimited_token",     st.unlimited_token);
            flagBox("无限技力 (no_sp)",                    "no_sp",               st.no_sp);
            flagBox("随时撤退 (withdraw_everything)",       "withdraw_everything", st.withdraw_everything);

            ImGui::TableSetColumnIndex(1);
            flagBox("全员治疗 (heal_everyone)",            "heal_everyone",       st.heal_everyone);
            flagBox("无限弹药 (unlimited_ammo)",           "unlimited_ammo",      st.unlimited_ammo);
            flagBox("一击必杀 (instant_kill)",             "instant_kill",        st.instant_kill);
            flagBox("我方无敌 (god_mode)",                 "god_mode",            st.god_mode);
            flagBox("暂停部署 (pause_deploy)",             "pause_deploy",        st.pause_deploy);
            flagBox("全图射程 (global_range)",             "global_range",        st.global_range);

            ImGui::TableSetColumnIndex(2);
            flagBox("全员对空 (anti_air)",                 "anti_air",            st.anti_air);
            flagBox("真群攻 (true_aoe)",                   "true_aoe",            st.true_aoe);
            flagBox("无禁用卡位 (no_ban_card)",            "no_ban_card",         st.no_ban_card);
            flagBox("允许重复干员 (allow_dup_char)",        "allow_dup_char",      st.allow_dup_char);
            flagBox("自动开技能 (auto_skill)",             "auto_skill",          st.auto_skill);
            flagBox("全图视野 (vision)",                   "vision",              st.vision);
            ImGui::EndTable();
        }

        ImGui::Separator();
        ImGui::SetNextItemWidth(220.0f);
        if (ImGui::SliderFloat("伤害倍率 (damage_mult)", &st.damage_mult, 0.1f, 100.0f, "%.2fx"))
            localChanged = true;
        if (ImGui::IsItemDeactivatedAfterEdit() && !offline)
        {
            ak::json::Value p = ak::json::Value::MakeObject();
            p["damage_mult"] = (double)st.damage_mult;
            ak::gm_store::PushTrainerState(p);
        }
        ImGui::SameLine(0, 20);
        ImGui::SetNextItemWidth(220.0f);
        if (ImGui::SliderFloat("倍速倍率 (speed_mult)", &st.speed_mult, 0.25f, 8.0f, "%.2fx"))
            localChanged = true;
        if (ImGui::IsItemDeactivatedAfterEdit() && !offline)
        {
            ak::json::Value p = ak::json::Value::MakeObject();
            p["speed_mult"] = (double)st.speed_mult;
            ak::gm_store::PushTrainerState(p);
        }

        if (localChanged)
            ak::battle_trainer::UpdateControls(st);

        ImGui::Separator();
        bool enableHotkeys = st.enable_hotkeys;
        if (ImGui::Checkbox("局内快捷热键 (F7 开关 / F8 倍速 / F9 清场 / F10 胜利)", &enableHotkeys))
        {
            st.enable_hotkeys = enableHotkeys;
            ak::battle_trainer::UpdateControls(st);
        }
        ImGui::SameLine(0, 12);
        ImGui::TextColored(st.enabled ? ui::kOk : ui::kWarn,
                           "[%s | %.2fx]", st.enabled ? "已启用" : "已暂停", st.speed_mult);
        ImGui::TextDisabled("  F7 开关修改器 | F8 倍速循环 (1x->2x->4x->1x) | F9 秒杀全敌 | F10 直接胜利 (仅战斗中且 ImGui 未捕获键盘时生效)");
    }

    ImGui::Separator();
    ImGui::TextColored(ui::kAccent, offline ? "实时 DPS 浮窗 (本地)" : "实时 DPS 浮窗 & 干员魔改注入");
    bool dpsVis = ak::dps_meter::IsVisible();
    if (ImGui::Checkbox("显示实时 DPS 浮窗 (F6)", &dpsVis))
        ak::dps_meter::SetVisible(dpsVis);
    if (!offline)
    {
        ImGui::SameLine(0, 18);
        bool autoUp = ak::dps_meter::IsAutoUpload();
        if (ImGui::Checkbox("战后自动上报战报至 :8444", &autoUp))
            ak::dps_meter::SetAutoUpload(autoUp);
        ImGui::SameLine(0, 14);
        if (ui::Primary("立即上报战报"))
            ak::dps_meter::UploadNow();
    }
    ImGui::SameLine();
    if (ui::Secondary("清空 DPS 统计"))
        ak::dps_meter::Reset();

    if (ak::local_bridge::IsRunning())
    {
        std::string bridgeUrl = ak::local_bridge::GetUrl();
        ui::Dot(ui::kOk);
        ImGui::SameLine(0, 6);
        ImGui::TextDisabled("外置战况桥: %s (官服/私服通用)", bridgeUrl.c_str());
        ImGui::SameLine(0, 10);
        if (ui::Primary("浏览器打开"))
        {
            std::wstring urlW = WideFromUtf8(bridgeUrl);
            ShellExecuteW(nullptr, L"open", urlW.c_str(), nullptr, nullptr, SW_SHOWNORMAL);
        }
        std::string uiDir = ak::local_bridge::GetUiDir();
        if (!uiDir.empty())
        {
            size_t slash = uiDir.find_last_of("\\/");
            if (slash != std::string::npos)
            {
                std::wstring compExeW = WideFromUtf8(uiDir.substr(0, slash) + "\\ak-companion\\build\\ak-companion.exe");
                DWORD attr = GetFileAttributesW(compExeW.c_str());
                if (attr != INVALID_FILE_ATTRIBUTES && !(attr & FILE_ATTRIBUTE_DIRECTORY))
                {
                    ImGui::SameLine(0, 6);
                    if (ui::Primary("启动伴侣壳"))
                    {
                        std::wstring argW = WideFromUtf8("--mode console --url " + bridgeUrl);
                        ShellExecuteW(nullptr, L"open", compExeW.c_str(), argW.c_str(), nullptr, SW_SHOWNORMAL);
                    }
                }
            }
        }
    }

    if (!offline)
    {
    {
        auto ms = ak::op_mods::GetSummary();
        ui::Dot(ms.il2cpp_ready ? (ms.rule_count > 0 ? ui::kOk : ui::kAccent) : ui::kWarn);
        ImGui::SameLine(0, 6);
        ImGui::Text("干员魔改注入状态: 规则=%d | rev=#%d | 本局注入=%d | 已解析属性=%d",
                    ms.rule_count, ms.revision, ms.injected_unit_count, ms.resolved_attr_types);
        if (ImGui::IsItemHovered() && !ms.active_char_ids.empty())
        {
            ImGui::BeginTooltip();
            ImGui::TextColored(ui::kAccent, "已启用魔改干员 (%d):", (int)ms.active_char_ids.size());
            for (const auto &cid : ms.active_char_ids)
                ImGui::BulletText("%s", cid.c_str());
            ImGui::EndTooltip();
        }
        ImGui::SameLine(0, 12);
        if (ui::Secondary("刷新魔改规则"))
            ak::gm_store::RefreshModSummary(false);
    }

    {
        auto ss = ak::story_injector::GetSummary();
        const bool hasAny = (ss.scene_override_count > 0 || ss.choice_override_count > 0 || ss.char_name_count > 0);
        ui::Dot(ss.il2cpp_ready ? (hasAny ? ui::kOk : ui::kAccent) : ui::kWarn);
        ImGui::SameLine(0, 6);
        ImGui::Text("工坊热注入 (S3): 剧情包=%s | 场景=%d / 选项=%d | Hook=%d/%d (命中 %llu/%llu) | 自定义干员名=%d",
                    ss.active_story_id.empty() ? "无" : ss.active_story_id.c_str(),
                    ss.scene_override_count,
                    ss.choice_override_count,
                    ss.active_hooks,
                    ss.total_hooks,
                    (unsigned long long)ss.scene_hits,
                    (unsigned long long)ss.choice_hits,
                    ss.char_name_count);
        if (ImGui::IsItemHovered())
        {
            ImGui::BeginTooltip();
            ImGui::TextColored(ui::kAccent, "S3 肉鸽剧情/文案热注入 (rev=#%d)", ss.revision);
            ImGui::Text("IL2CPP 就绪: %s | Hook 安装: %s",
                        ss.il2cpp_ready ? "是" : "否",
                        ss.hooks_installed ? "已尝试" : "未执行");
            ImGui::Text("激活剧情包: %s",
                        ss.active_story_id.empty() ? "(无)" : ss.active_story_id.c_str());
            ImGui::Text("场景覆盖: %d (命中 %llu) | 选项覆盖: %d (命中 %llu)",
                        ss.scene_override_count, (unsigned long long)ss.scene_hits,
                        ss.choice_override_count, (unsigned long long)ss.choice_hits);
            ImGui::Text("自定义干员显示名: %d", ss.char_name_count);
            ImGui::EndTooltip();
        }
        ImGui::SameLine(0, 12);
        if (ui::Secondary("刷新工坊热注入"))
            ak::gm_store::RefreshStudioRuntime(false);
    }

    {
        auto ls = ak::level_injector::GetSummary();
        const bool hasBindings = (ls.binding_count > 0);
        ui::Dot(ls.il2cpp_ready ? (hasBindings ? ui::kOk : ui::kAccent) : ui::kWarn);
        ImGui::SameLine(0, 6);
        ImGui::Text("关卡热注入 (S5): 绑定=%d | Hook=%d/%d | %s | 命中/错误=%llu/%llu",
                    ls.binding_count,
                    ls.active_hooks,
                    ls.total_hooks,
                    ls.deserialize_mode.empty() ? "未解析" : ls.deserialize_mode.c_str(),
                    (unsigned long long)ls.inject_hits,
                    (unsigned long long)ls.inject_errors);
        if (ImGui::IsItemHovered())
        {
            ImGui::BeginTooltip();
            ImGui::TextColored(ui::kAccent, "S5 真引擎关卡 JSON 热注入 (rev=#%d)", ls.revision);
            ImGui::Text("IL2CPP 就绪: %s | Hook 安装: %s (%d/%d)",
                        ls.il2cpp_ready ? "是" : "否",
                        ls.hooks_installed ? "已尝试" : "未执行",
                        ls.active_hooks, ls.total_hooks);
            ImGui::Text("反序列化模式: %s",
                        ls.deserialize_mode.empty() ? "(未解析)" : ls.deserialize_mode.c_str());
            ImGui::Text("绑定载体数: %d | 命中 %llu | 错误 %llu",
                        ls.binding_count,
                        (unsigned long long)ls.inject_hits,
                        (unsigned long long)ls.inject_errors);
            ImGui::Text("最近注入关卡: %s",
                        ls.last_injected_key.empty() ? "(无)" : ls.last_injected_key.c_str());
            if (!ls.last_error.empty())
                ImGui::TextColored(ui::kWarn, "最近错误: %s", ls.last_error.c_str());
            ImGui::EndTooltip();
        }
        ImGui::SameLine(0, 12);
        if (ui::Secondary("刷新关卡热注入"))
            ak::gm_store::RefreshLevelRuntime(false);
        if (!ls.last_injected_key.empty())
            ImGui::TextDisabled("  最近注入关卡: %s", ls.last_injected_key.c_str());
    }
    } // !offline

    if (!st.recent_commands.empty())
    {
        ImGui::Separator();
        ImGui::Text(offline ? "近期本地命令 (%d 条)" : "近期同步命令 (%d 条)",
                    (int)st.recent_commands.size());
        ImGui::BeginChild("##trainer_cmds", ImVec2(0, 90.0f), ImGuiChildFlags_Border);
        for (auto it = st.recent_commands.rbegin(); it != st.recent_commands.rend(); ++it)
        {
            ImGui::TextColored(it->handled ? ui::kOk : ui::kWarn,
                               "[%s] %s (%s)",
                               it->handled ? "已执行/ACK" : "待用户钩子",
                               it->command.c_str(), it->id.c_str());
        }
        ImGui::EndChild();
    }
}

void DrawToolboxAndSyncTab()
{
    if (ImGui::BeginTabBar("##ak_tab6_sub"))
    {
        if (ImGui::BeginTabItem("IL2CPP 工具箱"))
        {
            ToolboxBridge_DrawTab();
            ImGui::EndTabItem();
        }
        if (ImGui::BeginTabItem("状态同步 & 扩展槽 (:8444)"))
        {
            DrawTrainerSyncSubTab();
            ImGui::EndTabItem();
        }
        ImGui::EndTabBar();
    }
}

} // namespace

void DrawTabs()
{
    if (IsOfficialStandalone())
    {
        if (ImGui::BeginTabItem("实时战况 & 桥接"))
        {
            DrawTrainerSyncSubTab();
            ImGui::EndTabItem();
        }
        if (ImGui::BeginTabItem("立绘替换"))
        {
            DrawIllustTab();
            ImGui::EndTabItem();
        }
        if (ImGui::BeginTabItem("IL2CPP 工具箱 (只读)"))
        {
            ToolboxBridge_DrawTab(true);
            ImGui::EndTabItem();
        }
        return;
    }

    if (IsStandaloneOffline())
    {
        if (ImGui::BeginTabItem(ak::battle_trainer::IsTrainerAllowed() ? "战斗修改器" : "实时战况 & 桥接"))
        {
            DrawTrainerSyncSubTab();
            ImGui::EndTabItem();
        }
        if (ImGui::BeginTabItem("立绘替换"))
        {
            DrawIllustTab();
            ImGui::EndTabItem();
        }
        if (ImGui::BeginTabItem("IL2CPP 工具箱"))
        {
            ToolboxBridge_DrawTab(false);
            ImGui::EndTabItem();
        }
        return;
    }

    if (ImGui::BeginTabItem("总览与联动"))
    {
        DrawOverviewTab();
        ImGui::EndTabItem();
    }
    if (ImGui::BeginTabItem("肉鸽构筑"))
    {
        DrawRlv2BuilderTab();
        ImGui::EndTabItem();
    }
    if (ImGui::BeginTabItem("藏品与套装"))
    {
        DrawRelicsTab();
        ImGui::EndTabItem();
    }
    if (ImGui::BeginTabItem("特殊干员 & SL"))
    {
        DrawSpecialOpsAndSlTab();
        ImGui::EndTabItem();
    }
    if (ImGui::BeginTabItem("立绘替换"))
    {
        DrawIllustTab();
        ImGui::EndTabItem();
    }
    if (ImGui::BeginTabItem("IL2CPP 工具箱"))
    {
        DrawToolboxAndSyncTab();
        ImGui::EndTabItem();
    }
    if (ImGui::BeginTabItem("7. 肉鸽导演"))
    {
        ak::ui_director::DrawDirectorTab();
        ImGui::EndTabItem();
    }
}

} // namespace ak::panel
