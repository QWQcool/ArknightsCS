// qt_net_hook.cpp — Early Qt5Network.dll hook stub ready for Wave 2 symbols
// ============================================================================
// Why this lives in ak_bootstrap.dll instead of ak_mod.dll:
//   hgdownloadsdk.dll loads ak_bootstrap.dll at process startup BEFORE Qt5
//   launcher/SDK components finish initializing, allowing early URL redirect
//   and TLS bypass before the first SDK login/config request leaves the client.
//
// Wave 2 Extension Point (docs/il2cpp_hooks_spec.md):
//   1. Fill exact MSVC mangled export names for Qt5Network.dll:
//        - QNetworkAccessManager::createRequest(...)
//        - QNetworkRequest::setUrl(QUrl const&)
//        - QSslConfiguration / QSslSocket verification bypass (if needed)
//   2. Patch via x64 inline detour & store original bytes for AkQtNetHook_Shutdown().
//   3. Rewrite target Hypergryph / Bilibili hostnames to g_targetServer.
// ============================================================================
#include "qt_net_hook.h"

#include <windows.h>
#include <cstdio>
#include <cstring>

extern void LogRaw(const char *fmt, ...);

namespace
{

volatile LONG g_enabled = 0;
volatile LONG g_qtFound = 0;
volatile LONG g_hooksInstalled = 0;
volatile LONG64 g_redirectCount = 0;
char g_targetServer[256] = { 0 };
char g_note[256] = "Wave 2 stub (waiting for mangled Qt5Network.dll symbols)";
bool g_loggedOnce = false;

void TryAttachQt5()
{
    if (!g_enabled || g_hooksInstalled) return;

    HMODULE hQt5Net = GetModuleHandleW(L"Qt5Network.dll");
    if (!hQt5Net)
        return;

    if (InterlockedExchange(&g_qtFound, 1) == 0)
    {
        LogRaw("[qt_net] Qt5Network.dll detected @ %p (target=%s)", (void *)hQt5Net, g_targetServer);
    }

    // TODO(Wave2): Resolve exact MSVC mangled exports from docs/il2cpp_hooks_spec.md:
    //   void *fnSetUrl = (void *)GetProcAddress(hQt5Net, "<mangled QNetworkRequest::setUrl>");
    //   void *fnCreateReq = (void *)GetProcAddress(hQt5Net, "<mangled QNetworkAccessManager::createRequest>");
    // Install inline x64 detour redirecting official Hypergryph/Bilibili domains to g_targetServer,
    // and set InterlockedExchange(&g_hooksInstalled, 1).
    if (!g_loggedOnce)
    {
        g_loggedOnce = true;
        _snprintf_s(g_note, sizeof(g_note), _TRUNCATE,
                    "Qt5Network.dll @ %p detected; Wave 2 detour pending", (void *)hQt5Net);
        LogRaw("[qt_net] %s", g_note);
    }
}

} // namespace

bool AkQtNetHook_Install(const AkConfig *cfg)
{
    if (!cfg || !cfg->enable_net_redirect)
    {
        InterlockedExchange(&g_enabled, 0);
        _snprintf_s(g_note, sizeof(g_note), _TRUNCATE, "Disabled by ak_native.ini");
        LogRaw("[qt_net] skipped (enable_net_redirect=0)");
        return false;
    }

    strncpy(g_targetServer, cfg->server_url, sizeof(g_targetServer) - 1);
    g_targetServer[sizeof(g_targetServer) - 1] = 0;
    InterlockedExchange(&g_enabled, 1);

    TryAttachQt5();
    if (!g_qtFound)
    {
        _snprintf_s(g_note, sizeof(g_note), _TRUNCATE,
                    "Armed for Qt5Network.dll (target=%s)", g_targetServer);
        LogRaw("[qt_net] %s", g_note);
    }
    return true;
}

void AkQtNetHook_Poll()
{
    if (g_enabled && !g_hooksInstalled)
        TryAttachQt5();
}

void AkQtNetHook_Shutdown()
{
    // TODO(Wave2): Restore any Qt5Network.dll inline detours here before unload.
    InterlockedExchange(&g_hooksInstalled, 0);
    InterlockedExchange(&g_enabled, 0);
    g_loggedOnce = false;
}

void AkQtNetHook_GetStatus(AkQtNetStatus *out)
{
    if (!out) return;
    memset(out, 0, sizeof(*out));
    out->enabled = (int)InterlockedCompareExchange(&g_enabled, 0, 0);
    out->qt5_module_found = (int)InterlockedCompareExchange(&g_qtFound, 0, 0);
    out->hooks_installed = (int)InterlockedCompareExchange(&g_hooksInstalled, 0, 0);
    out->redirected_count = (uint64_t)InterlockedCompareExchange64(&g_redirectCount, 0, 0);
    strncpy(out->target_server, g_targetServer, sizeof(out->target_server) - 1);
    strncpy(out->note, g_note, sizeof(out->note) - 1);
}
