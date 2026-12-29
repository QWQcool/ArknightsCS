// toolbox_bridge.h — Integrates il2cpp-mod-template core/* and panels/* into ak_mod.dll
#pragma once

void ToolboxBridge_OnIl2CppReady();
void ToolboxBridge_OnFrame();
void ToolboxBridge_OnWorkerSecond();
void ToolboxBridge_OnGameThread();
void ToolboxBridge_DrawTab(bool readOnly = false);
void ToolboxBridge_Shutdown();
int  ToolboxBridge_ClassCount();
