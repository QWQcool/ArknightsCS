// boot_main.cpp — ak_bootstrap.dll entry point (Scheme C Improved Dual-DLL)
// ============================================================================
// Loaded by Windows Ldr via hgdownloadsdk.dll's PE import table referencing
// `_ak_bootstrap_init`. Owns:
//   - Unified logging (file ak_native.log + lock-free ring buffer)
//   - ak_native.ini configuration parsing
//   - Early Qt5Network.dll hook (qt_net_hook.cpp)
//   - Optional DX11 Present + ImGui 1.91.0 overlay (ONLY when enable_imgui != 0)
//   - Exit guard (WM_CLOSE/WM_DESTROY subclass + watchdog)
//   - Shadow-copy hot reloader for ak_mod.dll (Ctrl+Alt+Shift+R or Status button)
// ============================================================================
#include <windows.h>
#include <cstdarg>
#include <cstdio>
#include <cstring>

#include <imgui.h>

#include "ak_abi.h"
#include "mod_config.h"
#include "boot_config.h"
#include "exit_guard.h"
#include "log_buffer.h"
#include "mod_loader.h"
#include "qt_net_hook.h"
#include "ui/log_panel.h"
#include "ui/ui_api.h"

void LogRaw(const char *fmt, ...);
void Log(const char *fmt, ...);

namespace
{

HMODULE          g_bootMod = nullptr;
CRITICAL_SECTION g_logLock;
bool             g_logLockInit = false;
HANDLE           g_instanceMutex = nullptr;
HANDLE           g_workerThread = nullptr;

volatile LONG    g_bootLoaded = 0;
volatile LONG    g_workerStop = 0;
volatile LONG    g_reloadRequested = 0;
volatile LONG    g_shutdownDone = 0;
volatile LONG    g_dx11Enabled = 0;

SRWLOCK          g_cfgLock = SRWLOCK_INIT;
AkConfig         g_cfg = {};
char             g_iniPathA[MAX_PATH] = { 0 };
wchar_t          g_logPathW[MAX_PATH] = { 0 };
HWND             g_headlessHwnd = nullptr;

bool IsGameProcessForeground()
{
    HWND fg = GetForegroundWindow();
    if (!fg) return false;
    DWORD fgPid = 0;
    GetWindowThreadProcessId(fg, &fgPid);
    return fgPid == GetCurrentProcessId();
}

void UpdateLogPath()
{
    char baseDirA[sizeof(g_cfg.base_dir)] = { 0 };
    AcquireSRWLockShared(&g_cfgLock);
    strncpy(baseDirA, g_cfg.base_dir, sizeof(baseDirA) - 1);
    ReleaseSRWLockShared(&g_cfgLock);

    wchar_t baseW[MAX_PATH] = { 0 };
    if (baseDirA[0])
        MultiByteToWideChar(CP_UTF8, 0, baseDirA, -1, baseW, MAX_PATH);
    if (!baseW[0])
        GetTempPathW(MAX_PATH, baseW);
    size_t n = wcslen(baseW);
    while (n > 1 && (baseW[n - 1] == L'\\' || baseW[n - 1] == L'/'))
        baseW[--n] = 0;
    _snwprintf_s(g_logPathW, MAX_PATH, _TRUNCATE, L"%s\\%s", baseW, MOD_LOG_FILE);
}

void WriteLogLine(int explicitLevel, const char *line)
{
    if (!line) return;

    if (g_logLockInit && g_logPathW[0])
    {
        EnterCriticalSection(&g_logLock);
        FILE *f = nullptr;
        if (_wfopen_s(&f, g_logPathW, L"a") == 0 && f)
        {
            SYSTEMTIME st;
            GetLocalTime(&st);
            fprintf(f, "[%02u:%02u:%02u.%03u][pid=%lu][tid=%lu] %s\n",
                    st.wHour, st.wMinute, st.wSecond, st.wMilliseconds,
                    (unsigned long)GetCurrentProcessId(),
                    (unsigned long)GetCurrentThreadId(),
                    line);
            fclose(f);
        }
        LeaveCriticalSection(&g_logLock);
    }

    LogBufWriteLevel(line, explicitLevel);
}

BOOL CALLBACK FindProcessWindowProc(HWND hwnd, LPARAM lp)
{
    DWORD pid = 0;
    GetWindowThreadProcessId(hwnd, &pid);
    if (pid == GetCurrentProcessId() && IsWindowVisible(hwnd) && GetWindow(hwnd, GW_OWNER) == nullptr)
    {
        *(HWND *)lp = hwnd;
        return FALSE;
    }
    return TRUE;
}

HWND DiscoverGameHwnd()
{
    HWND hw = UiGameHwnd();
    if (hw && IsWindow(hw)) return hw;
    if (g_headlessHwnd && IsWindow(g_headlessHwnd)) return g_headlessHwnd;
    HWND found = nullptr;
    EnumWindows(FindProcessWindowProc, (LPARAM)&found);
    if (found) g_headlessHwnd = found;
    return g_headlessHwnd;
}

// ---- AkBootApi callbacks ----
void *BootGetImGuiCtx()
{
    return g_dx11Enabled ? UiImGuiContext() : nullptr;
}

void BootLogRawSink(const char *msg)
{
    WriteLogLine(-1, msg ? msg : "(null)");
}

void BootEnqueueLogSink(int level, const char *msg)
{
    WriteLogLine(level, msg ? msg : "(null)");
}

int BootIsDx11Active()
{
    return (g_dx11Enabled && UiIsReady()) ? 1 : 0;
}

void *BootGetGameHwnd()
{
    return (void *)DiscoverGameHwnd();
}

const AkConfig *BootGetConfig()
{
    return &g_cfg;
}

int BootIsPanelVisible()
{
    return g_dx11Enabled ? (UiPanelVisible() ? 1 : 0) : 0;
}

void BootTogglePanel()
{
    if (g_dx11Enabled) UiTogglePanel();
}

// ---- ImGui panel callbacks (render thread) ----
void BootPanelBegin(bool *open)
{
    ImGui::SetNextWindowSize(ImVec2(MOD_PANEL_W, MOD_PANEL_H), ImGuiCond_FirstUseEver);
    ImGui::SetNextWindowBgAlpha(0.93f);
    int toggleKey = VK_INSERT;
    AcquireSRWLockShared(&g_cfgLock);
    toggleKey = g_cfg.toggle_key;
    ReleaseSRWLockShared(&g_cfgLock);
    char title[128];
    char keyName[32];
    BootVkToName(toggleKey, keyName, sizeof(keyName));
    _snprintf_s(title, sizeof(title), _TRUNCATE, "ArknightsCS Native [%s]###ak_native_main", keyName);
    ImGui::Begin(title, open, ImGuiWindowFlags_NoCollapse | ImGuiWindowFlags_NoSavedSettings);
    ImGui::PushTextWrapPos(0.0f);
}

void DrawStatusTab()
{
    AkModLoaderStatus modSt = {};
    ModLoader_GetStatus(&modSt);
    AkQtNetStatus qtSt = {};
    AkQtNetHook_GetStatus(&qtSt);
    AkConfig cfgSnap = {};
    char iniSnap[MAX_PATH] = { 0 };
    AcquireSRWLockShared(&g_cfgLock);
    cfgSnap = g_cfg;
    strncpy(iniSnap, g_iniPathA, sizeof(iniSnap) - 1);
    ReleaseSRWLockShared(&g_cfgLock);

    ImGui::TextColored(ImVec4(0.45f, 0.85f, 0.55f, 1.0f),
                       "ArknightsCS Native Dual-DLL (Scheme C Improved) | ABI v%d", AK_ABI_VERSION);
    ImGui::SameLine();
    if (ImGui::Button("热重载 ak_mod.dll (Ctrl+Alt+Shift+R)"))
        InterlockedExchange(&g_reloadRequested, 1);

    ImGui::Separator();
    ImGui::Text("ak_mod.dll 状态 : %s (Generation #%u)",
                modSt.loaded ? "已加载" : "未加载", (unsigned)modSt.generation);
    ImGui::Text("源路径          : %s", modSt.source_path[0] ? modSt.source_path : "(未解析)");
    ImGui::Text("Shadow 副本     : %s", modSt.shadow_path[0] ? modSt.shadow_path : "(无)");
    if (modSt.last_error[0])
        ImGui::TextColored(ImVec4(1.0f, 0.42f, 0.42f, 1.0f), "最后错误        : %s", modSt.last_error);

    ImGui::Separator();
    ImGui::Text("DX11 Overlay    : %s | Frames: %lu | HWND: %p",
                UiIsReady() ? "Active" : "Waiting", UiFrameCount(), (void *)DiscoverGameHwnd());
    ImGui::Text("Qt5Network Hook : %s | Module=%s | Hooks=%s",
                qtSt.enabled ? "Enabled" : "Disabled",
                qtSt.qt5_module_found ? "Found" : "Not loaded",
                qtSt.hooks_installed ? "Active" : "Pending");
    ImGui::TextDisabled("  %s", qtSt.note);

    ImGui::Separator();
    ImGui::Text("配置文件        : %s", iniSnap[0] ? iniSnap : "(默认配置，未找到 ak_native.ini)");
    if (cfgSnap.standalone_mode != 0)
        ImGui::TextColored(ImVec4(0.45f, 0.85f, 0.55f, 1.0f),
                           "运行模式        : 独立/官服模式 (无私服/无 :8444/禁写修改器)");
    ImGui::Text("  server_url           = %s", cfgSnap.server_url);
    ImGui::Text("  admin_url            = %s", cfgSnap.admin_url);
    ImGui::Text("  custom_illust_dir    = %s", cfgSnap.custom_illust_dir);
    ImGui::Text("  mod_dll_path         = %s", cfgSnap.mod_dll_path);
    ImGui::Text("  base_dir             = %s", cfgSnap.base_dir);
    ImGui::Text("  switches             = imgui:%d standalone:%d admin_sync:%d net:%d illust:%d trainer:%d delay:%dms",
                cfgSnap.enable_imgui, cfgSnap.standalone_mode, cfgSnap.enable_admin_sync,
                cfgSnap.enable_net_redirect, cfgSnap.enable_illust_fallback,
                cfgSnap.enable_battle_trainer, cfgSnap.native_delay_ms);
}

void BootPanelDraw()
{
    if (ImGui::BeginTabBar("##ak_main_tabs", ImGuiTabBarFlags_Reorderable))
    {
        if (ImGui::BeginTabItem("状态"))
        {
            DrawStatusTab();
            ImGui::EndTabItem();
        }
        if (ImGui::BeginTabItem("日志"))
        {
            LogPanelDraw();
            ImGui::EndTabItem();
        }
        ModLoader_DrawTabs();
        ImGui::EndTabBar();
    }
}

void BootPanelEnd()
{
    const ImVec2 wp = ImGui::GetWindowPos();
    const ImVec2 ws = ImGui::GetWindowSize();
    UiSetPanelRect(wp.x, wp.y, wp.x + ws.x, wp.y + ws.y);
    ImGui::PopTextWrapPos();
    ImGui::End();
}

void BootFrameHook()
{
    ModLoader_OnFrame();
}

// ---- Shutdown & exit guard ----
void BootShutdownAll(bool fromExitGuard)
{
    if (InterlockedExchange(&g_shutdownDone, 1) == 1)
        return;

    LogRaw("[boot] ===== Shutdown begin (fromExitGuard=%d) =====", fromExitGuard ? 1 : 0);

    if (fromExitGuard && g_dx11Enabled)
        UiExitFastPath();

    ExitGuard_Detach();

    InterlockedExchange(&g_workerStop, 1);
    bool workerStopped = true;
    HANDLE worker = (HANDLE)InterlockedCompareExchangePointer((PVOID *)&g_workerThread, nullptr, nullptr);
    if (worker)
    {
        if (GetCurrentThreadId() != GetThreadId(worker))
        {
            DWORD waitRc = WaitForSingleObject(worker, 10000);
            if (waitRc == WAIT_OBJECT_0)
            {
                if (InterlockedCompareExchangePointer((PVOID *)&g_workerThread, nullptr, worker) == worker)
                    CloseHandle(worker);
            }
            else
            {
                workerStopped = false;
                LogRaw("[boot] WARN: BootWorkerThread did not exit within 10s (rc=%lu)", (unsigned long)waitRc);
            }
        }
        else
        {
            workerStopped = false;
            LogRaw("[boot] WARN: BootShutdownAll called on BootWorkerThread itself");
        }
    }

    bool modClean = ModLoader_Shutdown();
    AkQtNetHook_Shutdown();

    if (g_dx11Enabled)
    {
        if (workerStopped && modClean)
        {
            UiShutdown();
        }
        else
        {
            LogRaw("[boot] WARN: skipping UiShutdown() to avoid ImGuiContext UAF (workerStopped=%d modClean=%d)",
                   workerStopped ? 1 : 0, modClean ? 1 : 0);
            UiDetachNoWait();
        }
    }

    InterlockedExchange(&g_bootLoaded, 0);

    if (g_instanceMutex)
    {
        ReleaseMutex(g_instanceMutex);
        CloseHandle(g_instanceMutex);
        g_instanceMutex = nullptr;
    }

    LogRaw("[boot] ===== Shutdown complete =====");
}

void BootExitCleanup()
{
    BootShutdownAll(true);
}

bool ClaimSingleInstance()
{
    wchar_t name[96] = { 0 };
    _snwprintf_s(name, 96, _TRUNCATE, L"%s%lu", MOD_LOCK_PREFIX, (unsigned long)GetCurrentProcessId());
    g_instanceMutex = CreateMutexW(nullptr, TRUE, name);
    if (!g_instanceMutex)
        return true; // best effort
    if (GetLastError() == ERROR_ALREADY_EXISTS)
    {
        CloseHandle(g_instanceMutex);
        g_instanceMutex = nullptr;
        return false;
    }
    return true;
}

AkBootApi BuildBootApi()
{
    AkBootApi api = {};
    api.abi_version = AK_ABI_VERSION;
    api.struct_size = (uint32_t)sizeof(AkBootApi);
    api.imgui_ctx = BootGetImGuiCtx();
    api.get_imgui_ctx = &BootGetImGuiCtx;

    ImGuiMemAllocFunc allocFn = nullptr;
    ImGuiMemFreeFunc  freeFn  = nullptr;
    void             *allocUd = nullptr;
    ImGui::GetAllocatorFunctions(&allocFn, &freeFn, &allocUd);
    api.imgui_alloc = (AkImGuiAllocFn)allocFn;
    api.imgui_free = (AkImGuiFreeFn)freeFn;
    api.imgui_alloc_user_data = allocUd;

    api.log_raw = &BootLogRawSink;
    api.enqueue_log = &BootEnqueueLogSink;
    api.is_dx11_active = &BootIsDx11Active;
    api.get_game_hwnd = &BootGetGameHwnd;
    api.get_config = &BootGetConfig;
    api.request_reload = []() { InterlockedExchange(&g_reloadRequested, 1); };
    api.get_generation = &ModLoader_Generation;
    api.is_panel_visible = &BootIsPanelVisible;
    api.toggle_panel = &BootTogglePanel;
    return api;
}

DWORD WINAPI BootWorkerThread(LPVOID)
{
    AkConfig initCfg = {};
    char initIniA[MAX_PATH] = { 0 };
    bool hasIni = BootConfigLoad(g_bootMod, &initCfg, initIniA, sizeof(initIniA));
    AcquireSRWLockExclusive(&g_cfgLock);
    g_cfg = initCfg;
    strncpy(g_iniPathA, initIniA, sizeof(g_iniPathA) - 1);
    g_iniPathA[sizeof(g_iniPathA) - 1] = 0;
    ReleaseSRWLockExclusive(&g_cfgLock);
    UpdateLogPath();

    LogRaw("=== ak_bootstrap.dll started (ABI v%d, pid=%lu) ===",
           AK_ABI_VERSION, (unsigned long)GetCurrentProcessId());
    LogRaw("[boot] config=%s base_dir=%s server=%s admin=%s imgui=%d standalone=%d admin_sync=%d net=%d trainer=%d",
           hasIni ? initIniA : "(defaults)", initCfg.base_dir,
           initCfg.server_url, initCfg.admin_url, initCfg.enable_imgui,
           initCfg.standalone_mode, initCfg.enable_admin_sync,
           initCfg.enable_net_redirect, initCfg.enable_battle_trainer);

    // 1. Register exit guard handler BEFORE installing DX11 overlay
    ExitGuard_SetHandler(&BootExitCleanup);

    // 2. Early Qt5Network hook
    AkQtNetHook_Install(&initCfg);

    // 3. Conditionally install DX11 Present + ImGui overlay ONLY when enable_imgui != 0
    if (initCfg.enable_imgui != 0)
    {
        InterlockedExchange(&g_dx11Enabled, 1);
        UiSetToggleKey(initCfg.toggle_key);
        UiSetHooks(BootPanelBegin, BootPanelDraw, BootPanelEnd);
        UiSetOverlayDrawHook(BootFrameHook);
        if (UiOverlayInstall())
        {
            char keyName[32];
            BootVkToName(initCfg.toggle_key, keyName, sizeof(keyName));
            LogRaw("[boot] DX11 ImGui overlay installed (press %s to toggle)", keyName);
        }
        else
        {
            LogRaw("[boot] WARN: DX11 overlay install failed; continuing without overlay");
            InterlockedExchange(&g_dx11Enabled, 0);
        }
    }
    else
    {
        InterlockedExchange(&g_dx11Enabled, 0);
        LogRaw("[boot] enable_imgui=0: skipping DX11/ImGui hook completely (headless / Web-GM-only mode)");
    }

    // 4. Initialize shadow-copy hot reloader and load ak_mod.dll
    AkBootApi api = BuildBootApi();
    ModLoader_Init(&api);
    ModLoader_LoadOrReload(&initCfg);

    // 5. Main worker loop (100ms slice):
    //    - Poll Qt5Network late load
    //    - Watch Ctrl+Alt+Shift+R hotkey for hot reload (foreground game process only)
    //    - Service reload requests (re-reads ak_native.ini + reloads ak_mod.dll)
    //    - Drive AkMod_Tick()
    bool prevReloadChord = false;
    while (!InterlockedCompareExchange(&g_workerStop, 0, 0))
    {
        Sleep(100);
        if (InterlockedCompareExchange(&g_workerStop, 0, 0))
            break;

        AkQtNetHook_Poll();

        // Edge-detect Ctrl+Alt+Shift+R only when this game process is in the foreground
        bool ctrl  = (GetAsyncKeyState(VK_CONTROL) & 0x8000) != 0;
        bool alt   = (GetAsyncKeyState(VK_MENU) & 0x8000) != 0;
        bool shift = (GetAsyncKeyState(VK_SHIFT) & 0x8000) != 0;
        bool keyR  = (GetAsyncKeyState('R') & 0x8000) != 0;
        bool chord = ctrl && alt && shift && keyR;
        if (chord && !prevReloadChord && IsGameProcessForeground())
        {
            LogRaw("[boot] Ctrl+Alt+Shift+R detected -> scheduling ak_mod.dll hot reload");
            InterlockedExchange(&g_reloadRequested, 1);
        }
        prevReloadChord = chord;

        if (InterlockedExchange(&g_reloadRequested, 0) == 1)
        {
            LogRaw("[boot] Hot reloading ak_mod.dll...");
            AkConfig prevCfg = {};
            AcquireSRWLockShared(&g_cfgLock);
            prevCfg = g_cfg;
            ReleaseSRWLockShared(&g_cfgLock);

            // Re-read ak_native.ini so config edits apply on reload (preserve DX11 hook state & standalone latch)
            AkConfig nextCfg = {};
            char nextIniA[MAX_PATH] = { 0 };
            if (BootConfigLoad(g_bootMod, &nextCfg, nextIniA, sizeof(nextIniA)))
            {
                nextCfg.enable_imgui = prevCfg.enable_imgui;
                if (prevCfg.standalone_mode != 0 && nextCfg.standalone_mode == 0)
                {
                    LogRaw("[boot] WARN: refusing to downgrade standalone_mode 1 -> 0 during hot reload; keeping standalone safety enabled");
                    nextCfg.standalone_mode = 1;
                    nextCfg.enable_net_redirect = 0;
                    nextCfg.enable_admin_sync = 0;
                    nextCfg.enable_battle_trainer = 0;
                }
                AcquireSRWLockExclusive(&g_cfgLock);
                g_cfg = nextCfg;
                strncpy(g_iniPathA, nextIniA, sizeof(g_iniPathA) - 1);
                g_iniPathA[sizeof(g_iniPathA) - 1] = 0;
                ReleaseSRWLockExclusive(&g_cfgLock);
            }
            else
            {
                LogRaw("[boot] WARN: BootConfigLoad failed during hot reload; preserving previous configuration");
            }

            AkConfig reloadCfg = {};
            AcquireSRWLockShared(&g_cfgLock);
            reloadCfg = g_cfg;
            ReleaseSRWLockShared(&g_cfgLock);

            UiSetToggleKey(reloadCfg.toggle_key);
            AkQtNetHook_UpdateConfig(&reloadCfg);
            ModLoader_LoadOrReload(&reloadCfg);
        }

        ModLoader_Tick();
    }

    LogRaw("[boot] Worker thread exiting");
    return 0;
}

} // namespace

// ============================================================================
//  Shared logging symbols used by vendored exit_guard / imgui_overlay / log_buffer
// ============================================================================
int LogRawClassify(const char *t)
{
    if (!t) return LV_INFO;
    if (strstr(t, "FATAL") || strstr(t, "FAILED") || strstr(t, "ERROR"))
        return LV_ERROR;
    if (strstr(t, "WARN") || strstr(t, "LOST") || strstr(t, "skip") || strstr(t, "missing"))
        return LV_WARN;
    if (strstr(t, "ok") || strstr(t, "OK") || strstr(t, "installed") || strstr(t, "resolved"))
        return LV_OK;
    return LV_INFO;
}

void LogRaw(const char *fmt, ...)
{
    char line[LOG_LINE_MAX];
    va_list ap;
    va_start(ap, fmt);
    int n = _vsnprintf_s(line, sizeof(line), _TRUNCATE, fmt, ap);
    va_end(ap);
    if (n < 0) return;
    WriteLogLine(-1, line);
}

void Log(const char *fmt, ...)
{
    char line[LOG_LINE_MAX];
    va_list ap;
    va_start(ap, fmt);
    int n = _vsnprintf_s(line, sizeof(line), _TRUNCATE, fmt, ap);
    va_end(ap);
    if (n < 0) return;
    WriteLogLine(-1, line);
}

// ============================================================================
//  Exported C-ABI symbols (ak_bootstrap.def)
// ============================================================================
extern "C" {

// Anchor export imported by hgdownloadsdk.dll (patched via LIEF in setup-pc.ps1)
int _ak_bootstrap_init(void)
{
    return AK_ABI_VERSION;
}

void AkBoot_RequestReload(void)
{
    InterlockedExchange(&g_reloadRequested, 1);
}

int AkBoot_IsLoaded(void)
{
    return InterlockedCompareExchange(&g_bootLoaded, 0, 0) != 0 ? 1 : 0;
}

int AkBoot_GetAbiVersion(void)
{
    return AK_ABI_VERSION;
}

} // extern "C"

// ============================================================================
//  DllMain — Strictly minimal (never load DLLs or block inside loader lock)
// ============================================================================
BOOL WINAPI DllMain(HMODULE mod, DWORD reason, LPVOID reserved)
{
    if (reason == DLL_PROCESS_ATTACH)
    {
        g_bootMod = mod;
        DisableThreadLibraryCalls(mod);
        InitializeCriticalSection(&g_logLock);
        g_logLockInit = true;

        if (!ClaimSingleInstance())
            return TRUE;

        InterlockedExchange(&g_bootLoaded, 1);
        g_workerThread = CreateThread(nullptr, 0, BootWorkerThread, nullptr, 0, nullptr);
    }
    else if (reason == DLL_PROCESS_DETACH)
    {
        // NEVER wait on threads or call FreeLibrary inside DllMain (Windows loader lock)!
        // Full cleanup runs on ExitGuard's independent thread on WM_CLOSE/WM_DESTROY;
        // here we only signal stop and run the fast, non-blocking DX11/hook unpatch.
        InterlockedExchange(&g_workerStop, 1);
        InterlockedExchange(&g_bootLoaded, 0);
        if (g_dx11Enabled)
            UiDetachNoWait();
        if (reserved == nullptr && g_instanceMutex)
        {
            ReleaseMutex(g_instanceMutex);
            CloseHandle(g_instanceMutex);
            g_instanceMutex = nullptr;
        }
    }
    return TRUE;
}
