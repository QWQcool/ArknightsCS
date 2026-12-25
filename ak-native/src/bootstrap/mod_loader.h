// mod_loader.h — Shadow-copy hot reloader for ak_mod.dll
// ============================================================================
// Copies ak_mod.dll to %TEMP%\ak_mod_<pid>_<gen>.dll before LoadLibraryW so
// rebuilding ak-native/build/ak_mod.dll never fails with Windows file locking.
// Coordinates safely with the render thread via SRWLOCK so hot reload never
// deadlocks or dereferences freed code pages.
// ============================================================================
#pragma once

#include <stdint.h>
#include "ak_abi.h"

struct AkModLoaderStatus {
    int      loaded;
    uint32_t generation;
    char     source_path[512];
    char     shadow_path[512];
    char     last_error[256];
};

void ModLoader_Init(const AkBootApi *apiTemplate);
bool ModLoader_LoadOrReload(const AkConfig *cfg);
void ModLoader_Tick();
void ModLoader_OnFrame();
void ModLoader_DrawTabs();
void ModLoader_Shutdown();

uint32_t ModLoader_Generation();
int      ModLoader_IsLoaded();
void     ModLoader_GetStatus(AkModLoaderStatus *out);
