// toolbox_bridge.cpp — Bridges vendored il2cpp-mod-template core/* & panels/*
#include "toolbox_bridge.h"

#include <imgui.h>

#include "mod_config.h"
#include "mod_state.h"
#include "core/config.h"
#include "core/hotkey.h"
#include "core/log.h"
#include "core/reflect.h"
#include "core/taskbus.h"
#include "panels/panels.h"

namespace
{
volatile LONG g_toolboxReady = 0;
int           g_indexedClasses = 0;
}

void ToolboxBridge_OnIl2CppReady()
{
    g_indexedClasses = ArkReflectBuildIndex();
    Log("[toolbox] IL2CPP class index built: %d classes", g_indexedClasses);
    ArkCfgLoad();
    InterlockedExchange(&g_toolboxReady, 1);
}

void ToolboxBridge_OnFrame()
{
    ArkHotkeyPoll();
}

void ToolboxBridge_OnWorkerSecond()
{
    if (!InterlockedCompareExchange(&g_toolboxReady, 0, 0))
        return;

    ArkWatchRefresh();
    if (ArkCfgTakeDirty())
        ArkCfgSave();
}

void ToolboxBridge_OnGameThread()
{
    if (ArkTaskBusIsMainThread() && ArkMainTaskPending() > 0)
        ArkMainTaskPump();

    if (ArkTaskPending() > 0)
        ArkTaskPump();

    const AkConfig *cfg = ak::mod::GetConfig();
    if (!cfg || cfg->standalone_mode == 0)
        ArkWatchApplyWrites();
}

void ToolboxBridge_DrawTab(bool readOnly)
{
    if (!InterlockedCompareExchange(&g_toolboxReady, 0, 0))
    {
        ImGui::TextColored(ImVec4(0.95f, 0.70f, 0.30f, 1.0f),
                           "正在等待 GameAssembly.dll / IL2CPP Domain 就绪...");
        ImGui::TextDisabled("就绪后自动建立类索引，支持类浏览器 / 对象检查器 / 方法调用 / 字段监视 / 热键 / Dumper。");
        return;
    }

    const AkConfig *cfg = ak::mod::GetConfig();
    const bool isReadOnly = readOnly || (cfg && cfg->standalone_mode != 0);
    if (isReadOnly)
    {
        ImGui::TextColored(ImVec4(0.45f, 0.85f, 0.55f, 1.0f),
                           "官服独立安全模式：IL2CPP 工具箱为只读模式（已隐藏对象修改、方法调用、字段监视与热键写控件）。");
        ImGui::Separator();
    }

    if (ImGui::BeginTabBar("##ak_toolbox_tabs", ImGuiTabBarFlags_Reorderable))
    {
        if (ImGui::BeginTabItem("类浏览器")) { ArkPanelClassBrowser(); ImGui::EndTabItem(); }
        if (!isReadOnly)
        {
            if (ImGui::BeginTabItem("对象"))     { ArkPanelObjects();      ImGui::EndTabItem(); }
            if (ImGui::BeginTabItem("调用"))     { ArkPanelInvoke();       ImGui::EndTabItem(); }
            if (ImGui::BeginTabItem("字段监视")) { ArkPanelWatch();        ImGui::EndTabItem(); }
            if (ImGui::BeginTabItem("热键"))     { ArkPanelHotkeys();      ImGui::EndTabItem(); }
        }
        if (ImGui::BeginTabItem("Dumper"))   { ArkPanelDumper();       ImGui::EndTabItem(); }
        if (!isReadOnly && ImGui::BeginTabItem("工具配置"))
        {
            ImGui::TextDisabled("ArkCfgRegister() 配置项 —— 自动持久化到 %ls", MOD_TOOLS_INI);
            ImGui::Separator();
            if (ArkCfgDrawAll(nullptr) == 0)
                ImGui::TextDisabled("暂无已注册的工具配置项。");
            ImGui::EndTabItem();
        }
        ImGui::EndTabBar();
    }
}

void ToolboxBridge_Shutdown()
{
    if (InterlockedExchange(&g_toolboxReady, 0) == 1)
    {
        ArkCfgSave();
        ArkObjShutdown();
        ArkWatchClearAll();
    }
}

int ToolboxBridge_ClassCount()
{
    return g_indexedClasses;
}
