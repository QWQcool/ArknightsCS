// mod_main.cpp — ak_mod.dll lifecycle, ImGui DLL boundary sync, and IL2CPP bootstrap
// ============================================================================
// Loaded by ak_bootstrap.dll via shadow-copied LoadLibraryW (%TEMP%\ak_mod_<pid>_<gen>.dll).
// Because the Windows loader manages CRT/TLS for ak_mod.dll, full C++20 STL,
// std::thread, std::mutex, WinHTTP, and exceptions are available cleanly.
//
// CRITICAL IMGUI DLL BOUNDARY:
//   SyncImGuiFromBootstrap() synchronizes BOTH ImGui::SetAllocatorFunctions()
//   and ImGui::SetCurrentContext() from AkBootApi so ImGui allocations inside
//   ak_mod.dll always use ak_bootstrap.dll's heap and shared ImGuiContext.
// ============================================================================
#include <windows.h>
#include <atomic>
#include <cstdarg>
#include <cstdio>
#include <cstring>

#include <imgui.h>

#include "ak_abi.h"
#include "mod_config.h"
#include "mod_state.h"
#include "admin_client.h"
#include "battle_trainer.h"
#include "dps_meter.h"
#include "gm_store.h"
#include "illust_fallback.h"
#include "level_injector.h"
#include "net_redirect.h"
#include "story_injector.h"
#include "toolbox_bridge.h"
#include "ui/ak_panel.h"

#include "il2cpp/il2cpp_runtime.h"
#include "hook/il2cpp_hook.h"
#include "core/guard.h"
#include "core/log.h"
#include "core/taskbus.h"

namespace ir = il2cpp::runtime;
namespace ih = il2cpp::hook;

extern "C" void AkMod_OnGameThread(void);

namespace
{

HMODULE       g_selfMod = nullptr;
AkBootApi     g_api = {};
AkConfig      g_cfg = {};
bool          g_apiValid = false;

HANDLE        g_initThread = nullptr;
volatile LONG g_stop = 0;
volatile LONG g_shutdownDone = 0;
volatile LONG g_il2cppReady = 0;
volatile LONG g_exportsResolved = 0;
volatile LONG g_classFromNameHits = 0;
volatile LONG g_classFromNameInFlight = 0;
volatile LONG g_imguiSynced = 0;
volatile LONG g_imguiAllocSynced = 0;

char          g_statusText[128] = "initializing";

using ClassFromNameFn = Il2CppClass *(*)(Il2CppImage *, const char *, const char *);
std::atomic<ClassFromNameFn> g_origClassFromName{nullptr};

void SetStatusText(const char *s)
{
    if (!s) return;
    strncpy(g_statusText, s, sizeof(g_statusText) - 1);
    g_statusText[sizeof(g_statusText) - 1] = 0;
}

// Synchronize ImGui allocator functions + ImGuiContext* across the DLL boundary.
// Safe to call repeatedly (O(1) fast check on render thread).
bool SyncImGuiFromBootstrap()
{
    if (!g_apiValid) return false;

    if (!InterlockedCompareExchange(&g_imguiAllocSynced, 0, 0) &&
        g_api.imgui_alloc && g_api.imgui_free)
    {
        ImGui::SetAllocatorFunctions((ImGuiMemAllocFunc)g_api.imgui_alloc,
                                     (ImGuiMemFreeFunc)g_api.imgui_free,
                                     g_api.imgui_alloc_user_data);
        InterlockedExchange(&g_imguiAllocSynced, 1);
    }

    void *ctx = g_api.get_imgui_ctx ? g_api.get_imgui_ctx() : g_api.imgui_ctx;
    if (!ctx) return false;

    if ((void *)ImGui::GetCurrentContext() != ctx)
    {
        ImGui::SetCurrentContext((ImGuiContext *)ctx);
        if (!IMGUI_CHECKVERSION())
            Log("[mod] WARN: IMGUI_CHECKVERSION mismatch across DLL boundary!");
        InterlockedExchange(&g_imguiSynced, 1);
        Log("[mod] ImGui context synced across DLL boundary: ctx=%p alloc=%p",
            ctx, (void *)g_api.imgui_alloc);
    }
    return true;
}

void ModHookLogAdapter(const char *line)
{
    Log("[il2cpp_hook] %s", line ? line : "");
}

int CountResolvedExports()
{
    void **p = (void **)&ir::Api();
    int n = 0;
    for (size_t i = 0; i < sizeof(Il2CppApi) / sizeof(void *); ++i)
        if (p[i]) ++n;
    return n;
}

bool InterruptibleSleepMs(int ms)
{
    int elapsed = 0;
    while (elapsed < ms)
    {
        if (InterlockedCompareExchange(&g_stop, 0, 0))
            return false;
        int step = (ms - elapsed) > 100 ? 100 : (ms - elapsed);
        Sleep((DWORD)step);
        elapsed += step;
    }
    return !InterlockedCompareExchange(&g_stop, 0, 0);
}

bool WaitForGameAssembly()
{
    const int maxSteps = MOD_GAME_MODULE_WAIT * 5; // 200ms per step
    for (int i = 0; i < maxSteps; ++i)
    {
        if (InterlockedCompareExchange(&g_stop, 0, 0))
            return false;
        if (GetModuleHandleA(MOD_GAME_MODULE) != nullptr)
            return true;
        if (i > 0 && i % 25 == 0)
            Log("[mod] waiting for %s (%ds)...", MOD_GAME_MODULE, i / 5);
        Sleep(200);
    }
    return GetModuleHandleA(MOD_GAME_MODULE) != nullptr;
}

// Game-thread entry hook (il2cpp_class_from_name)
Il2CppClass *DetourClassFromName(Il2CppImage *image, const char *ns, const char *name)
{
    struct InFlightScope {
        InFlightScope()  { InterlockedIncrement(&g_classFromNameInFlight); }
        ~InFlightScope() { InterlockedDecrement(&g_classFromNameInFlight); }
    } scope;
    InterlockedIncrement(&g_classFromNameHits);
    AkMod_OnGameThread();
    ClassFromNameFn orig = g_origClassFromName.load(std::memory_order_acquire);
    return orig ? orig(image, ns, name) : nullptr;
}

DWORD WINAPI ModWorkerThread(LPVOID)
{
    Log("[mod] worker thread started (gen=%u)",
        g_api.get_generation ? g_api.get_generation() : 0U);

    // 1. Admin client, GM state store, TrainerState, and illust config start immediately
    //    (works cleanly even in headless mode before GameAssembly.dll loads!)
    if (InterlockedCompareExchange(&g_stop, 0, 0))
        return 0;
    ak::admin_client::Init(g_cfg.admin_url);
    ak::battle_trainer::Init(&g_cfg);
    ak::illust_fallback::InitConfig(&g_cfg);
    if (InterlockedCompareExchange(&g_stop, 0, 0))
        return 0;
    ak::gm_store::Init();

    // 2. Wait for GameAssembly.dll
    SetStatusText("waiting for GameAssembly.dll");
    if (!WaitForGameAssembly())
    {
        if (!InterlockedCompareExchange(&g_stop, 0, 0))
        {
            SetStatusText("GameAssembly.dll timeout");
            Log("[mod] WARN: %s not loaded within %ds", MOD_GAME_MODULE, MOD_GAME_MODULE_WAIT);
        }
        return 0;
    }
    Log("[mod] %s @ %p", MOD_GAME_MODULE, (void *)GetModuleHandleA(MOD_GAME_MODULE));

    // 3. Honor configured native_delay_ms
    if (g_cfg.native_delay_ms > 0)
    {
        SetStatusText("native_delay_ms");
        if (!InterruptibleSleepMs(g_cfg.native_delay_ms))
            return 0;
    }

    // 4. Resolve IL2CPP exports
    SetStatusText("il2cpp::runtime::Init");
    if (!ir::Init(MOD_GAME_MODULE))
    {
        SetStatusText("il2cpp Init failed");
        Log("[mod] ERROR: il2cpp::runtime::Init(%s) failed", MOD_GAME_MODULE);
        return 0;
    }
    int resolved = CountResolvedExports();
    InterlockedExchange(&g_exportsResolved, resolved);
    Log("[mod] il2cpp exports resolved: %d", resolved);

    // 5. Wait for Unity IL2CPP domain
    SetStatusText("waiting for IL2CPP domain");
    for (int i = 0; i < 240 && ir::Domain() == nullptr; ++i)
    {
        if (InterlockedCompareExchange(&g_stop, 0, 0))
            return 0;
        Sleep(200);
    }
    if (!ir::EnsureAttached())
    {
        SetStatusText("domain attach failed");
        Log("[mod] ERROR: il2cpp::runtime::EnsureAttached() failed");
        return 0;
    }
    Log("[mod] IL2CPP domain attached: domain=%p thread=%p",
        (void *)ir::Domain(), (void *)ir::Api().il2cpp_thread_current());

    if (!InterlockedCompareExchange(&g_stop, 0, 0))
    {
        // 6. Install class_from_name game-thread detour
        if (ir::Api().il2cpp_class_from_name)
        {
            void *fn = (void *)ir::Api().il2cpp_class_from_name;
            auto tramp = (ClassFromNameFn)ih::Detour(fn, (void *)DetourClassFromName);
            g_origClassFromName.store(tramp, std::memory_order_release);
            if (tramp)
                Log("[mod] class_from_name detour installed @ %p -> tramp %p", fn, (void *)tramp);
            else
                Log("[mod] WARN: class_from_name detour failed @ %p", fn);
        }

        // 7. Build IL2CPP Toolbox index & load tools config
        SetStatusText("building class index");
        ToolboxBridge_OnIl2CppReady();

        // 8. Initialize IL2CPP-dependent feature modules
        if (!InterlockedCompareExchange(&g_stop, 0, 0))
        {
            SetStatusText("initializing modules");
            ak::net_redirect::Init(&g_cfg);
            ak::illust_fallback::InstallHooks();
            ak::battle_trainer::OnIl2CppReady();
            ak::story_injector::OnIl2CppReady();
            ak::level_injector::OnIl2CppReady();

            SetStatusText("ready");
            InterlockedExchange(&g_il2cppReady, 1);
            Log("[mod] ===== ak_mod.dll ready (gen=%u) =====",
                g_api.get_generation ? g_api.get_generation() : 0U);
        }
    }

    // 9. Worker maintenance loop (attached to IL2CPP domain):
    //    - 100ms slice: pump Worker-eligible ArkTaskBus tasks
    //    - 1s slice: refresh Watch panel & persist dirty ArkCfg
    int subTicks = 0;
    while (!InterlockedCompareExchange(&g_stop, 0, 0))
    {
        Sleep(100);
        if (InterlockedCompareExchange(&g_stop, 0, 0))
            break;

        if (ArkTaskPending() > 0)
            ArkTaskPump();

        // Capture Unity main thread TID from game HWND if not set yet
        if (ArkTaskBusMainThread() == 0 && g_api.get_game_hwnd)
        {
            HWND hw = (HWND)g_api.get_game_hwnd();
            if (hw && IsWindow(hw))
            {
                DWORD tid = 0;
                GetWindowThreadProcessId(hw, &tid);
                if (tid)
                {
                    ArkTaskBusSetMainThread(tid);
                    Log("[mod] Unity main thread TID captured from HWND: %lu", (unsigned long)tid);
                }
            }
        }

        if (++subTicks >= 10)
        {
            subTicks = 0;
            ToolboxBridge_OnWorkerSecond();
        }
    }

    ak::illust_fallback::FlushPendingGCHandles();
    ak::level_injector::FlushGCHandles();
    ir::Detach();
    Log("[mod] worker thread detached from IL2CPP and exiting");
    return 0;
}

} // namespace

// ============================================================================
//  Unified logging bridge for vendored core/* and panels/* inside ak_mod.dll
// ============================================================================
int LogRawClassify(const char *t)
{
    if (!t) return AK_LOG_INFO;
    if (strstr(t, "FATAL") || strstr(t, "FAILED") || strstr(t, "ERROR"))
        return AK_LOG_ERROR;
    if (strstr(t, "WARN") || strstr(t, "LOST") || strstr(t, "skip") || strstr(t, "missing"))
        return AK_LOG_WARN;
    if (strstr(t, "ok") || strstr(t, "OK") || strstr(t, "installed") || strstr(t, "resolved"))
        return AK_LOG_OK;
    return AK_LOG_INFO;
}

void LogRaw(const char *fmt, ...)
{
    char line[MOD_LOG_LINE_MAX];
    va_list ap;
    va_start(ap, fmt);
    int n = _vsnprintf_s(line, sizeof(line), _TRUNCATE, fmt, ap);
    va_end(ap);
    if (n < 0) return;

    if (g_apiValid && g_api.log_raw)
        g_api.log_raw(line);
    else
        OutputDebugStringA(line);
}

void Log(const char *fmt, ...)
{
    char line[MOD_LOG_LINE_MAX];
    va_list ap;
    va_start(ap, fmt);
    int n = _vsnprintf_s(line, sizeof(line), _TRUNCATE, fmt, ap);
    va_end(ap);
    if (n < 0) return;

    if (g_apiValid && g_api.log_raw)
        g_api.log_raw(line);
    else
        OutputDebugStringA(line);
}

// ============================================================================
//  Internal runtime telemetry accessor (mod_state.h)
// ============================================================================
namespace ak::mod {

RuntimeStats GetRuntimeStats()
{
    RuntimeStats s = {};
    s.il2cpp_ready = InterlockedCompareExchange(&g_il2cppReady, 0, 0) != 0;
    s.exports_resolved = (int)InterlockedCompareExchange(&g_exportsResolved, 0, 0);
    s.class_count = ToolboxBridge_ClassCount();
    s.class_from_name_hits = (long)InterlockedCompareExchange(&g_classFromNameHits, 0, 0);
    s.generation = (g_apiValid && g_api.get_generation) ? g_api.get_generation() : 0U;
    s.imgui_ctx_synced = InterlockedCompareExchange(&g_imguiSynced, 0, 0) != 0;
    strncpy(s.status_text, g_statusText, sizeof(s.status_text) - 1);
    return s;
}

const AkBootApi *GetBootApi() { return g_apiValid ? &g_api : nullptr; }
const AkConfig  *GetConfig()  { return g_apiValid ? &g_cfg : nullptr; }

} // namespace ak::mod

// ============================================================================
//  Exported C-ABI entry points (ak_mod.def)
// ============================================================================
extern "C" {

int AkMod_Init(const AkBootApi *api)
{
    if (!api || api->abi_version != AK_ABI_VERSION)
        return 0;

    g_api = *api;
    if (api->get_config && api->get_config())
        g_cfg = *api->get_config();
    g_apiValid = true;
    InterlockedExchange(&g_stop, 0);
    InterlockedExchange(&g_shutdownDone, 0);

    // Anchor paths to bootstrap's real directory (NOT %TEMP% shadow-copy directory!)
    ArkLogInit(g_selfMod);
    if (g_cfg.base_dir[0])
        ArkSetModuleDirA(g_cfg.base_dir);

    // Sync ImGui allocator + context immediately if already available
    SyncImGuiFromBootstrap();

    // Crash evidence & cross-thread task bus
    ArkGuardInstall();
    ArkTaskBusInit();
    ih::SetLogger(ModHookLogAdapter);

    Log("[mod] AkMod_Init OK (ABI v%u, base_dir=%s, dx11=%d)",
        api->abi_version, g_cfg.base_dir,
        api->is_dx11_active ? api->is_dx11_active() : 0);

    g_initThread = CreateThread(nullptr, 0, ModWorkerThread, nullptr, 0, nullptr);
    if (!g_initThread)
    {
        Log("[mod] ERROR: failed to spawn ModWorkerThread (err=%lu)", (unsigned long)GetLastError());
        return 0;
    }
    return 1;
}

void AkMod_Tick(void)
{
    ak::gm_store::OnWorkerTick();
    ak::battle_trainer::OnWorkerTick();
    // In headless mode (enable_imgui=0), poll hotkeys from worker tick too
    if (g_apiValid && g_api.is_dx11_active && !g_api.is_dx11_active())
        ToolboxBridge_OnFrame();
}

void AkMod_OnGameThread(void)
{
    if (InterlockedCompareExchange(&g_stop, 0, 0))
        return;

    ToolboxBridge_OnGameThread();
    ak::illust_fallback::OnGameThread();
    ak::battle_trainer::OnGameThread();
}

void AkMod_OnFrame(void)
{
    if (InterlockedCompareExchange(&g_stop, 0, 0))
        return;
    if (SyncImGuiFromBootstrap())
    {
        ak::battle_trainer::SetWantCaptureKeyboard(ImGui::GetIO().WantCaptureKeyboard);
        ak::dps_meter::DrawOverlay();
    }
    ToolboxBridge_OnFrame();
}

void AkMod_DrawTabs(void)
{
    if (InterlockedCompareExchange(&g_stop, 0, 0))
        return;
    if (!SyncImGuiFromBootstrap())
        return;

    ak::panel::DrawTabs();
}

void AkMod_Shutdown(void)
{
    if (InterlockedExchange(&g_shutdownDone, 1) == 1)
        return;

    Log("[mod] AkMod_Shutdown begin...");
    InterlockedExchange(&g_stop, 1);

    // 1. Stop async HTTP callbacks immediately so no callback touches modules during teardown.
    ak::gm_store::StopCallbacks();
    ak::admin_client::Shutdown();

    // 2. Join worker thread cleanly (its loops abort on g_stop and flush GC handles before detach).
    if (g_initThread)
    {
        if (GetCurrentThreadId() != GetThreadId(g_initThread))
        {
            DWORD wr = WaitForSingleObject(g_initThread, 5000);
            if (wr != WAIT_OBJECT_0)
                Log("[mod] WARN: ModWorkerThread did not exit within 5000ms (wait=%lu)", (unsigned long)wr);
        }
        CloseHandle(g_initThread);
        g_initThread = nullptr;
    }
    // Close any race where ModWorkerThread entered admin_client::Init() before observing g_stop.
    ak::admin_client::Shutdown();
    ak::gm_store::Shutdown();

    // 3. Restore all IL2CPP inline detours and drain any active detour calls BEFORE clearing pointers or FreeLibrary!
    int restored = ih::RemoveAllDetours();
    Log("[mod] Restored %d IL2CPP inline detour(s)", restored);

    Sleep(60);
    int inFlight = 0;
    for (int i = 0; i < 50; ++i)
    {
        inFlight = ak::story_injector::InFlightCount() +
                   ak::level_injector::InFlightCount() +
                   ak::battle_trainer::InFlightCount() +
                   (int)InterlockedCompareExchange(&g_classFromNameInFlight, 0, 0);
        if (inFlight <= 0)
            break;
        Sleep(10);
    }
    if (inFlight > 0)
        Log("[mod] WARN: %d detour invocation(s) still in-flight after drain timeout", inFlight);

    g_origClassFromName.store(nullptr, std::memory_order_release);

    // 4. Shut down feature modules only after detours are restored and drained.
    ak::level_injector::Shutdown();
    ak::story_injector::Shutdown();
    ak::battle_trainer::Shutdown();
    ak::illust_fallback::Shutdown();
    ak::net_redirect::Shutdown();
    ToolboxBridge_Shutdown();

    // Remove VEH/UEF handlers BEFORE FreeLibrary!
    ArkGuardUninstall();

    // Clear our local ImGui context pointer (bootstrap owns DestroyContext)
    ImGui::SetCurrentContext(nullptr);
    InterlockedExchange(&g_imguiSynced, 0);
    InterlockedExchange(&g_imguiAllocSynced, 0);
    InterlockedExchange(&g_il2cppReady, 0);

    Log("[mod] AkMod_Shutdown complete");
    g_apiValid = false;
}

} // extern "C"

BOOL WINAPI DllMain(HMODULE mod, DWORD reason, LPVOID)
{
    if (reason == DLL_PROCESS_ATTACH)
    {
        g_selfMod = mod;
        DisableThreadLibraryCalls(mod);
    }
    return TRUE;
}
