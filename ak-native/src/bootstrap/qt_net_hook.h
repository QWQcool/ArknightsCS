// qt_net_hook.h — Early Qt5Network.dll network redirect hook (bootstrap stage)
// ============================================================================
// Installed early in ak_bootstrap.dll before the launcher/SDK performs Qt5
// HTTPS requests (Bilibili / Hypergryph login & update checks).
// Wave 2 fills in exact MSVC mangled symbols from docs/il2cpp_hooks_spec.md.
// ============================================================================
#pragma once

#include <stdint.h>
#include "ak_abi.h"

struct AkQtNetStatus {
    int      enabled;
    int      qt5_module_found;
    int      hooks_installed;
    uint64_t redirected_count;
    char     target_server[256];
    char     note[256];
};

bool AkQtNetHook_Install(const AkConfig *cfg);
void AkQtNetHook_UpdateConfig(const AkConfig *cfg);
void AkQtNetHook_Poll();
void AkQtNetHook_Shutdown();
void AkQtNetHook_GetStatus(AkQtNetStatus *out);
