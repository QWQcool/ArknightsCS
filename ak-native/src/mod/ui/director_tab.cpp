// director_tab.cpp — ImGui Tab 7 ("7. 肉鸽导演") Live Roguelike Director Panel
// ============================================================================
// Pure non-blocking ImGui UI backed by ak::director_store. All network calls
// run asynchronously on ak::admin_client's WinHTTP worker thread.
// Uses only BMP glyphs guaranteed in ak_bootstrap's CJK+symbols font atlas.
// ============================================================================
#include "ui/director_tab.h"

#include <imgui.h>

#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#include "admin_client.h"
#include "director_store.h"
#include "gm_store.h"
#include "core/uikit.h"

namespace ak::ui_director {

namespace {

struct BuiltinPresetDef {
    const char *id;
    const char *name;
    const char *subtitle;
};

constexpr BuiltinPresetDef kOfficialPresets[] = {
    { "official_diamond",        "经典菱形双路",   "双路分叉再汇合至首领，平衡探索与作战" },
    { "official_wide_explore",   "三线宽域探索",   "三条平行分支，事件与宝藏节点丰富" },
    { "official_elite_gauntlet", "高危精英走廊",   "连续紧急作战与高压构筑检验路线" },
    { "official_trade_haven",    "商贸奇遇休整线", "商店、不期而遇与营地密集，适合发育" },
    { "official_boss_express",   "速通直击 Boss 线", "极简路径直达首领节点，快速推进" },
};

// Persistent UI state (safe POD/static across frames)
bool        g_autoFetched       = false;
std::string g_lastPlayer;
uint64_t    g_lastPlayerGen     = 0;
std::string g_lastAdminUrl;

char        g_seedBuf[128]      = {};
std::string g_lastSyncedSeed;
bool        g_seedSynced        = false;
bool        g_applySeedToRules  = true;

bool        g_zoneClearOnBoss   = true;
int         g_zoneEndingIdx     = 0;

int         g_spliceGold        = 50;
int         g_spliceHope        = 5;
bool        g_spliceClearOnWin  = true;

int         g_switchEndingIdx   = 0;
std::string g_lastSyncedEnding;
bool        g_endingSynced      = false;

char        g_archiveTitleBuf[128] = {};

void CopyToBuf(char *dst, size_t cap, const std::string &src)
{
    if (!dst || cap == 0) return;
    std::strncpy(dst, src.c_str(), cap - 1);
    dst[cap - 1] = '\0';
}

int FindEndingIndex(const std::vector<ak::director_store::EndingOption> &endings,
                    const std::string &endingId)
{
    if (endingId.empty())
        return 0;
    for (int i = 0; i < (int)endings.size(); ++i)
    {
        if (endings[i].id == endingId)
            return i;
    }
    return 0;
}

std::string FormatEndingLabel(const ak::director_store::EndingOption &opt)
{
    std::string label = opt.name.empty() ? opt.id : opt.name;
    if (!opt.id.empty() && opt.name != opt.id)
        label += " (" + opt.id + ")";
    if (!opt.boss_stage.empty())
        label += " [" + opt.boss_stage + "]";
    return label;
}

void DrawEndingCombo(const char *comboLabel,
                     const std::vector<ak::director_store::EndingOption> &endings,
                     const std::string &fallbackEnding,
                     int &selectedIdx,
                     std::string &outEndingId,
                     float width)
{
    ImGui::SetNextItemWidth(width);
    if (endings.empty())
    {
        outEndingId = fallbackEnding;
        const char *preview = fallbackEnding.empty() ? "(保持当前结局)" : fallbackEnding.c_str();
        if (ImGui::BeginCombo(comboLabel, preview))
        {
            ImGui::Selectable(preview, true);
            ImGui::EndCombo();
        }
        return;
    }

    if (selectedIdx < 0 || selectedIdx >= (int)endings.size())
        selectedIdx = 0;

    std::string preview = FormatEndingLabel(endings[selectedIdx]);
    if (ImGui::BeginCombo(comboLabel, preview.c_str()))
    {
        for (int i = 0; i < (int)endings.size(); ++i)
        {
            const bool isSel = (selectedIdx == i);
            std::string itemLabel = FormatEndingLabel(endings[i]) + "##end_" + std::to_string(i);
            if (ImGui::Selectable(itemLabel.c_str(), isSel))
                selectedIdx = i;
            if (isSel)
                ImGui::SetItemDefaultFocus();
        }
        ImGui::EndCombo();
    }
    outEndingId = endings[selectedIdx].id;
}

const ak::director_store::PresetSummary *FindPresetMeta(
    const std::vector<ak::director_store::PresetSummary> &presets,
    const char *presetId)
{
    for (const auto &p : presets)
    {
        if (p.id == presetId)
            return &p;
    }
    return nullptr;
}

} // namespace

void DrawDirectorTab()
{
    const std::string activePlayer = ak::gm_store::GetSelectedPlayer();
    const uint64_t curGen          = ak::gm_store::GetPlayerGeneration();
    const std::string curAdminUrl  = ak::admin_client::GetAdminUrl();

    if (!g_autoFetched || g_lastPlayer != activePlayer ||
        g_lastPlayerGen != curGen || g_lastAdminUrl != curAdminUrl)
    {
        g_autoFetched   = true;
        g_lastPlayer    = activePlayer;
        g_lastPlayerGen = curGen;
        g_lastAdminUrl  = curAdminUrl;
        g_seedBuf[0]    = '\0';
        g_lastSyncedSeed.clear();
        g_lastSyncedEnding.clear();
        g_seedSynced    = false;
        g_endingSynced  = false;
        ak::director_store::ResetForPlayerSwitch();
        ak::director_store::RefreshLive(activePlayer);
    }

    const ak::director_store::LiveRunSnapshot snap = ak::director_store::GetSnapshot();

    // Sync seed & ending editors when fresh server data arrives for the current player generation
    if (snap.fetched && snap.player_gen == curGen && (!g_seedSynced || snap.seed != g_lastSyncedSeed))
    {
        CopyToBuf(g_seedBuf, sizeof(g_seedBuf), snap.seed);
        g_lastSyncedSeed = snap.seed;
        g_seedSynced     = true;
    }
    if (snap.fetched && snap.player_gen == curGen && (!g_endingSynced || snap.to_ending != g_lastSyncedEnding))
    {
        int idx = FindEndingIndex(snap.endings, snap.to_ending);
        g_zoneEndingIdx    = idx;
        g_switchEndingIdx  = idx;
        g_lastSyncedEnding = snap.to_ending;
        g_endingSynced     = true;
    }

    // ---- Feedback / Toast Bar ----
    if (!snap.last_status_msg.empty())
    {
        ui::Dot(snap.last_status_ok ? ui::kOk : ui::kBad);
        ImGui::SameLine(0, 6);
        ImGui::PushTextWrapPos(ImGui::GetCursorPosX() + ImGui::GetContentRegionAvail().x - 36.0f);
        ImGui::TextColored(snap.last_status_ok ? ui::kOk : ui::kBad, "%s", snap.last_status_msg.c_str());
        ImGui::PopTextWrapPos();
        ImGui::SameLine();
        if (ImGui::SmallButton("×##dir_clear_status"))
            ak::director_store::ClearStatus();
        ImGui::Separator();
    }

    // ========================================================================
    // 顶部状态条（刷新 + 玩家 + 主题 + 当前层 + 光标节点 + 已热插线次数 + 种子）
    // ========================================================================
    const std::string displayPlayer = !snap.player_id.empty()
        ? snap.player_id
        : (activePlayer.empty() ? "(默认玩家)" : activePlayer);

    ui::Dot(snap.active ? ui::kOk : ui::kWarn);
    ImGui::SameLine(0, 6);
    if (snap.active)
    {
        ImGui::Text("肉鸽实时导演 — 玩家: %s | 主题: %s (%s N%d) | Zone %d (共 %d 层) | 光标: %s | 已热插线: %d 次",
                    displayPlayer.c_str(),
                    snap.theme.empty() ? "-" : snap.theme.c_str(),
                    snap.mode.empty() ? "-" : snap.mode.c_str(),
                    snap.mode_grade,
                    snap.cursor_zone,
                    snap.zone_count,
                    snap.cursor_node_id.empty() ? "—" : snap.cursor_node_id.c_str(),
                    snap.spliced_count);
    }
    else
    {
        ImGui::Text("肉鸽实时导演 — 玩家: %s | 状态: 未在集成战略对局内", displayPlayer.c_str());
    }

    if (ui::Secondary("刷新导演状态##dir_refresh"))
    {
        g_seedSynced   = false;
        g_endingSynced = false;
        ak::director_store::RefreshLive(activePlayer);
    }
    if (snap.loading)
    {
        ImGui::SameLine(0, 10);
        ImGui::TextColored(ui::kAccent, "正在与 :8444 同步...");
    }

    if (snap.active)
    {
        if (ui::GridBegin("##dir_live_kpi", 76.0f))
        {
            char buf[128];
            ui::GridRow();
            ImGui::TableSetColumnIndex(0); ui::GridLabel("当前位置");
            ImGui::TableSetColumnIndex(1);
            _snprintf_s(buf, sizeof(buf), _TRUNCATE, "Zone %d → 下一层 Zone %d | 节点 %s | 状态 %s",
                        snap.cursor_zone, snap.next_zone_idx,
                        snap.cursor_node_id.empty() ? "—" : snap.cursor_node_id.c_str(),
                        snap.state.empty() ? "-" : snap.state.c_str());
            ui::GridText(buf, ui::kAccent);

            ImGui::TableSetColumnIndex(2); ui::GridLabel("目标结局");
            ImGui::TableSetColumnIndex(3);
            _snprintf_s(buf, sizeof(buf), _TRUNCATE, "%s | 热插线 %d 次 | 藏品 %d / 干员 %d",
                        snap.to_ending.empty() ? "(默认)" : snap.to_ending.c_str(),
                        snap.spliced_count, snap.relic_count, snap.char_count);
            ui::GridText(buf, ui::kOk);

            ui::GridRow();
            ImGui::TableSetColumnIndex(0); ui::GridLabel("对局资源");
            ImGui::TableSetColumnIndex(1);
            _snprintf_s(buf, sizeof(buf), _TRUNCATE, "源石锭 %d | 希望 %d | HP %d/%d | 护盾 %d | 编制 %d",
                        snap.gold, snap.hope, snap.hp_current, snap.hp_max, snap.shield, snap.capacity);
            ui::GridText(buf, ui::kWarn);

            ImGui::TableSetColumnIndex(2); ui::GridLabel("当前种子");
            ImGui::TableSetColumnIndex(3);
            ui::GridText(snap.seed.empty() ? "(默认随机)" : snap.seed.c_str(), ui::kText);
            ui::GridEnd();
        }
    }
    else
    {
        ImGui::Spacing();
        ImGui::TextColored(ui::kWarn,
                           "⚠ 进入任意集成战略对局后即可实时导演（下方仍可提前预设下局随机种子）。");
    }

    // Seed editor bar (always available even when out of run)
    ImGui::Spacing();
    ImGui::AlignTextToFramePadding();
    ui::Dim("随机种子");
    ImGui::SameLine(0, 8);
    ImGui::SetNextItemWidth(220.0f);
    ImGui::InputTextWithHint("##dir_seed_input", "输入固定种子 (留空=随机)", g_seedBuf, sizeof(g_seedBuf));
    ImGui::SameLine(0, 8);
    ImGui::Checkbox("同时写入下局规则##dir_seed_rules", &g_applySeedToRules);
    ImGui::SameLine(0, 8);
    ImGui::BeginDisabled(snap.loading);
    if (ui::Primary("应用种子##dir_seed_apply"))
    {
        ak::director_store::SetSeed(activePlayer, g_seedBuf, g_applySeedToRules);
    }
    ImGui::SameLine();
    if (ui::Secondary("恢复随机##dir_seed_clear"))
    {
        g_seedBuf[0] = '\0';
        g_lastSyncedSeed.clear();
        g_seedSynced = false;
        ak::director_store::SetSeed(activePlayer, "", g_applySeedToRules);
    }
    ImGui::EndDisabled();

    ImGui::Separator();

    // ========================================================================
    // 区块 1：下一层（Zone N+1）5 套官方拓扑预设一键编排
    // ========================================================================
    const int targetZone = snap.active ? snap.next_zone_idx : (snap.cursor_zone + 1);
    ImGui::TextColored(ui::kAccent, "区块 1：下一层（Zone %d）5 套官方拓扑预设一键编排", targetZone);

    ImGui::Checkbox("Boss 节点打完即通关##dir_zone_clear_boss", &g_zoneClearOnBoss);
    ImGui::SameLine(0, 16);
    std::string zoneEndingId;
    DrawEndingCombo("目标结局##dir_zone_ending", snap.endings, snap.to_ending,
                    g_zoneEndingIdx, zoneEndingId, 280.0f);

    ImGui::BeginDisabled(!snap.active || snap.loading);
    if (ImGui::BeginTable("##dir_preset_grid", 2, ImGuiTableFlags_SizingStretchSame))
    {
        for (int i = 0; i < (int)(sizeof(kOfficialPresets) / sizeof(kOfficialPresets[0])); ++i)
        {
            if (i % 2 == 0)
                ImGui::TableNextRow();
            ImGui::TableSetColumnIndex(i % 2);

            const auto &def  = kOfficialPresets[i];
            const auto *meta = FindPresetMeta(snap.presets, def.id);
            const std::string displayName = (meta && !meta->name.empty()) ? meta->name : def.name;
            const std::string subtitle    = (meta && !meta->subtitle.empty()) ? meta->subtitle : def.subtitle;

            char btnLabel[256];
            if (meta && meta->node_count > 0)
            {
                _snprintf_s(btnLabel, sizeof(btnLabel), _TRUNCATE,
                            "%s (%d 节点)##preset_%s", displayName.c_str(), meta->node_count, def.id);
            }
            else
            {
                _snprintf_s(btnLabel, sizeof(btnLabel), _TRUNCATE,
                            "%s##preset_%s", displayName.c_str(), def.id);
            }

            const bool clicked = (i == 0 || i == 4)
                ? ui::Primary(btnLabel, ImVec2(-1.0f, 30.0f))
                : ui::Secondary(btnLabel, ImVec2(-1.0f, 30.0f));
            if (ImGui::IsItemHovered() && !subtitle.empty())
            {
                ImGui::BeginTooltip();
                ImGui::TextColored(ui::kAccent, "%s (%s)", displayName.c_str(), def.id);
                ImGui::TextUnformatted(subtitle.c_str());
                ImGui::EndTooltip();
            }
            if (clicked)
            {
                ak::director_store::ApplyZonePreset(activePlayer, targetZone, def.id,
                                                    g_zoneClearOnBoss, zoneEndingId);
            }
        }
        ImGui::EndTable();
    }
    ImGui::EndDisabled();
    ui::Dim("说明：修改下一层后，清完本层出口进入下层即无缝生效。");

    ImGui::Separator();

    // ========================================================================
    // 区块 2：当前层临时热插线（Hot-Splice）
    // ========================================================================
    ImGui::TextColored(ui::kAccent, "区块 2：当前层（Zone %d）临时热插线（Hot-Splice）", snap.cursor_zone);

    ImGui::SetNextItemWidth(170.0f);
    ImGui::SliderInt("附加源石锭##dir_splice_gold", &g_spliceGold, 0, 200);
    ImGui::SameLine(0, 14);
    ImGui::SetNextItemWidth(150.0f);
    ImGui::SliderInt("附加希望##dir_splice_hope", &g_spliceHope, 0, 20);
    ImGui::SameLine(0, 14);
    ImGui::Checkbox("打完立即触发通关结算##dir_splice_clear", &g_spliceClearOnWin);

    ImGui::BeginDisabled(!snap.active || snap.loading);
    if (ImGui::BeginTable("##dir_splice_btns", 3, ImGuiTableFlags_SizingStretchSame))
    {
        ImGui::TableNextRow();

        ImGui::TableSetColumnIndex(0);
        if (ui::Danger("◆ 插直通终局 Boss 捷径##splice_boss", ImVec2(-1.0f, 32.0f)))
        {
            ak::director_store::SpliceShortcut(activePlayer, snap.cursor_zone, "boss_shortcut",
                                               g_spliceClearOnWin, zoneEndingId,
                                               g_spliceGold, g_spliceHope);
        }

        ImGui::TableSetColumnIndex(1);
        if (ui::Primary("● 临时插藏品商店##splice_shop", ImVec2(-1.0f, 32.0f)))
        {
            ak::director_store::SpliceShortcut(activePlayer, snap.cursor_zone, "relic_shop",
                                               false, "",
                                               g_spliceGold, g_spliceHope);
        }

        ImGui::TableSetColumnIndex(2);
        if (ui::Primary("★ 临时插免费招募补给##splice_recruit", ImVec2(-1.0f, 32.0f)))
        {
            ak::director_store::SpliceShortcut(activePlayer, snap.cursor_zone, "recruit_supply",
                                               false, "",
                                               g_spliceGold, g_spliceHope);
        }

        ImGui::EndTable();
    }
    ImGui::EndDisabled();

    ImGui::PushTextWrapPos(0.0f);
    ImGui::TextColored(ui::kWarn,
                       "⚠ 当前层插边已写入服务端；退回肉鸽大厅再点继续探索（或走完当前节点）即可刷新显示新路线。");
    ImGui::PopTextWrapPos();

    ImGui::Separator();

    // ========================================================================
    // 区块 3：多结局切换 & 种子地图档案库
    // ========================================================================
    ImGui::TextColored(ui::kAccent, "区块 3：多结局切换 & 种子地图档案库");

    std::string switchEndingId;
    DrawEndingCombo("选择目标结局##dir_switch_ending", snap.endings, snap.to_ending,
                    g_switchEndingIdx, switchEndingId, 280.0f);
    ImGui::SameLine(0, 8);
    ImGui::BeginDisabled(!snap.active || snap.loading);
    if (ui::Secondary("切换结局##dir_do_switch"))
    {
        ak::director_store::SwitchEnding(activePlayer, switchEndingId, false);
    }
    ImGui::SameLine(0, 8);
    if (ui::Danger("★ 立即结算并归档胜利##dir_do_settle"))
    {
        ak::director_store::SwitchEnding(activePlayer, switchEndingId, true);
    }
    ImGui::EndDisabled();

    ImGui::Spacing();
    ImGui::SetNextItemWidth(300.0f);
    ImGui::InputTextWithHint("档案标题##dir_archive_title", "例如：萨卡兹N15爽局高产种",
                             g_archiveTitleBuf, sizeof(g_archiveTitleBuf));
    ImGui::SameLine(0, 8);
    ImGui::BeginDisabled(!snap.active || snap.loading);
    if (ui::Primary("✓ 收藏当前种子地图到档案库##dir_save_archive"))
    {
        ak::director_store::SaveArchive(activePlayer, g_archiveTitleBuf);
    }
    ImGui::EndDisabled();
    ui::Dim("提示：收藏后的种子地图可在 Web GM 一键转为可编辑地图包继续魔改。");
}

} // namespace ak::ui_director
