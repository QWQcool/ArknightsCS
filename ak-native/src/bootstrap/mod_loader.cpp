// mod_loader.cpp — Race-free shadow-copy loader & hot reloader for ak_mod.dll
#include "mod_loader.h"
#include "mod_config.h"

#include <windows.h>
#include <cstdio>
#include <cstring>

extern void LogRaw(const char *fmt, ...);

namespace
{

SRWLOCK           g_rwLock = SRWLOCK_INIT;
CRITICAL_SECTION  g_lifecycleLock;
volatile LONG     g_lifecycleLockState = 0; // 0=uninit, 1=initing, 2=ready
volatile LONG     g_loaderStopping = 0;
AkBootApi         g_api = {};
HMODULE           g_hMod = nullptr;
volatile LONG     g_modActive = 0;
volatile LONG     g_generation = 0;

AkModInitFn         g_fnInit = nullptr;
AkModTickFn         g_fnTick = nullptr;
AkModOnGameThreadFn g_fnOnGameThread = nullptr;
AkModDrawTabsFn     g_fnDrawTabs = nullptr;
AkModOnFrameFn      g_fnOnFrame = nullptr;
AkModShutdownFn     g_fnShutdown = nullptr;

wchar_t           g_shadowPathW[MAX_PATH] = { 0 };
char              g_sourcePathA[512] = { 0 };
char              g_shadowPathA[512] = { 0 };
char              g_lastError[256] = { 0 };

CRITICAL_SECTION *EnsureLifecycleLock()
{
    if (InterlockedCompareExchange(&g_lifecycleLockState, 1, 0) == 0)
    {
        InitializeCriticalSection(&g_lifecycleLock);
        InterlockedExchange(&g_lifecycleLockState, 2);
    }
    while (InterlockedCompareExchange(&g_lifecycleLockState, 2, 2) != 2)
        Sleep(0);
    return &g_lifecycleLock;
}

void ClearLastError()
{
    AcquireSRWLockExclusive(&g_rwLock);
    g_lastError[0] = 0;
    ReleaseSRWLockExclusive(&g_rwLock);
}

void SetErr(const char *fmt, ...)
{
    char buf[256] = { 0 };
    va_list ap;
    va_start(ap, fmt);
    _vsnprintf_s(buf, sizeof(buf), _TRUNCATE, fmt, ap);
    va_end(ap);

    AcquireSRWLockExclusive(&g_rwLock);
    strncpy(g_lastError, buf, sizeof(g_lastError) - 1);
    g_lastError[sizeof(g_lastError) - 1] = 0;
    ReleaseSRWLockExclusive(&g_rwLock);

    LogRaw("[loader] ERROR: %s", buf);
}

bool IsAbsPathW(const wchar_t *p)
{
    if (!p || !p[0]) return false;
    if ((p[1] == L':') && (p[2] == L'\\' || p[2] == L'/')) return true;
    if (p[0] == L'\\' && p[1] == L'\\') return true;
    return false;
}

bool FileExistsW(const wchar_t *p)
{
    DWORD a = GetFileAttributesW(p);
    return a != INVALID_FILE_ATTRIBUTES && !(a & FILE_ATTRIBUTE_DIRECTORY);
}

bool ResolveModSourceW(const AkConfig *cfg, wchar_t *outW, int cap)
{
    wchar_t reqW[MAX_PATH] = { 0 };
    if (cfg && cfg->mod_dll_path[0])
        MultiByteToWideChar(CP_UTF8, 0, cfg->mod_dll_path, -1, reqW, MAX_PATH);
    else
        wcscpy_s(reqW, MAX_PATH, L"ak_mod.dll");

    if (IsAbsPathW(reqW))
    {
        if (FileExistsW(reqW))
        {
            wcscpy_s(outW, (size_t)cap, reqW);
            return true;
        }
        return false;
    }

    // Try base_dir\reqW, %AK_NATIVE_DIR%\reqW, CWD\reqW
    wchar_t cand[MAX_PATH] = { 0 };
    if (cfg && cfg->base_dir[0])
    {
        wchar_t baseW[MAX_PATH] = { 0 };
        MultiByteToWideChar(CP_UTF8, 0, cfg->base_dir, -1, baseW, MAX_PATH);
        _snwprintf_s(cand, MAX_PATH, _TRUNCATE, L"%s\\%s", baseW, reqW);
        if (FileExistsW(cand))
        {
            wcscpy_s(outW, (size_t)cap, cand);
            return true;
        }
    }

    wchar_t envW[MAX_PATH] = { 0 };
    if (GetEnvironmentVariableW(MOD_DIR_ENV, envW, MAX_PATH) > 0 && envW[0])
    {
        _snwprintf_s(cand, MAX_PATH, _TRUNCATE, L"%s\\%s", envW, reqW);
        if (FileExistsW(cand))
        {
            wcscpy_s(outW, (size_t)cap, cand);
            return true;
        }
    }

    wchar_t cwdW[MAX_PATH] = { 0 };
    if (GetCurrentDirectoryW(MAX_PATH, cwdW) > 0 && cwdW[0])
    {
        _snwprintf_s(cand, MAX_PATH, _TRUNCATE, L"%s\\%s", cwdW, reqW);
        if (FileExistsW(cand))
        {
            wcscpy_s(outW, (size_t)cap, cand);
            return true;
        }
    }

    return false;
}

typedef int (*AkModIsShutdownCleanFn)(void);

bool UnloadCurrentInternal()
{
    HMODULE oldMod = nullptr;
    AkModShutdownFn oldShutdown = nullptr;
    wchar_t oldShadow[MAX_PATH] = { 0 };

    // Step 1: Atomically detach render-thread & tick callers under exclusive lock.
    InterlockedExchange(&g_modActive, 0);
    AcquireSRWLockExclusive(&g_rwLock);
    oldMod = g_hMod;
    oldShutdown = g_fnShutdown;
    g_hMod = nullptr;
    g_fnInit = nullptr;
    g_fnTick = nullptr;
    g_fnOnGameThread = nullptr;
    g_fnDrawTabs = nullptr;
    g_fnOnFrame = nullptr;
    g_fnShutdown = nullptr;
    wcscpy_s(oldShadow, MAX_PATH, g_shadowPathW);
    g_shadowPathW[0] = 0;
    g_shadowPathA[0] = 0;
    ReleaseSRWLockExclusive(&g_rwLock);

    if (!oldMod) return true;

    // Step 2: Shut down and FreeLibrary OUTSIDE the render-thread lock so
    // the game never stutters while ak_mod cleans up threads/hooks.
    if (oldShutdown)
    {
        LogRaw("[loader] Calling AkMod_Shutdown() (gen=%ld)...", (long)g_generation);
        oldShutdown();
    }

    // N-P0-2 / N-P0-3: Verify clean shutdown before unloading live code pages.
    auto fnIsShutdownClean = (AkModIsShutdownCleanFn)GetProcAddress(oldMod, "AkMod_IsShutdownClean");
    if (fnIsShutdownClean && fnIsShutdownClean() == 0)
    {
        SetErr("AkMod_IsShutdownClean() returned 0 for %p; skipping FreeLibrary & shadow delete to prevent UAF",
               (void *)oldMod);
        return false;
    }

    BOOL freed = FreeLibrary(oldMod);
    LogRaw("[loader] FreeLibrary(%p) = %d (err=%lu)", (void *)oldMod, (int)freed,
           freed ? 0UL : (unsigned long)GetLastError());

    if (oldShadow[0])
    {
        if (DeleteFileW(oldShadow))
            LogRaw("[loader] Deleted previous shadow copy: %ls", oldShadow);
    }
    return true;
}

} // namespace

void ModLoader_Init(const AkBootApi *apiTemplate)
{
    CRITICAL_SECTION *lk = EnsureLifecycleLock();
    EnterCriticalSection(lk);
    InterlockedExchange(&g_loaderStopping, 0);
    if (apiTemplate)
        g_api = *apiTemplate;
    ClearLastError();
    LeaveCriticalSection(lk);
}

bool ModLoader_LoadOrReload(const AkConfig *cfg)
{
    CRITICAL_SECTION *lk = EnsureLifecycleLock();
    EnterCriticalSection(lk);

    if (InterlockedCompareExchange(&g_loaderStopping, 0, 0) != 0)
    {
        LeaveCriticalSection(lk);
        LogRaw("[loader] Skipping reload because loader is shutting down");
        return false;
    }

    if (!UnloadCurrentInternal())
    {
        LeaveCriticalSection(lk);
        LogRaw("[loader] ERROR: Previous ak_mod.dll did not shut down cleanly; aborting reload to prevent UAF");
        return false;
    }
    ClearLastError();

    wchar_t srcW[MAX_PATH] = { 0 };
    if (!ResolveModSourceW(cfg, srcW, MAX_PATH))
    {
        SetErr("ak_mod.dll not found (configured: %s, base: %s)",
               cfg ? cfg->mod_dll_path : "?", cfg ? cfg->base_dir : "?");
        LeaveCriticalSection(lk);
        return false;
    }

    char srcPathA[512] = { 0 };
    WideCharToMultiByte(CP_UTF8, 0, srcW, -1, srcPathA, sizeof(srcPathA), nullptr, nullptr);
    AcquireSRWLockExclusive(&g_rwLock);
    strncpy(g_sourcePathA, srcPathA, sizeof(g_sourcePathA) - 1);
    g_sourcePathA[sizeof(g_sourcePathA) - 1] = 0;
    ReleaseSRWLockExclusive(&g_rwLock);

    LONG gen = InterlockedIncrement(&g_generation);
    wchar_t tempDir[MAX_PATH] = { 0 };
    if (GetTempPathW(MAX_PATH, tempDir) == 0)
        wcscpy_s(tempDir, MAX_PATH, L".\\");

    wchar_t dstW[MAX_PATH] = { 0 };
    _snwprintf_s(dstW, MAX_PATH, _TRUNCATE, L"%sak_mod_%lu_%ld.dll",
                 tempDir, (unsigned long)GetCurrentProcessId(), (long)gen);

    if (!CopyFileW(srcW, dstW, FALSE))
    {
        SetErr("Shadow copy failed (%s -> %ls, err=%lu)",
               srcPathA, dstW, (unsigned long)GetLastError());
        LeaveCriticalSection(lk);
        return false;
    }

    HMODULE hMod = LoadLibraryW(dstW);
    if (!hMod)
    {
        DWORD err = GetLastError();
        DeleteFileW(dstW);
        SetErr("LoadLibraryW(%ls) failed err=%lu%s", dstW, (unsigned long)err,
               err == 126 ? " (missing dependency)" :
               err == 193 ? " (wrong architecture)" : "");
        LeaveCriticalSection(lk);
        return false;
    }

    auto fnInit         = (AkModInitFn)GetProcAddress(hMod, "AkMod_Init");
    auto fnTick         = (AkModTickFn)GetProcAddress(hMod, "AkMod_Tick");
    auto fnOnGameThread = (AkModOnGameThreadFn)GetProcAddress(hMod, "AkMod_OnGameThread");
    auto fnDrawTabs     = (AkModDrawTabsFn)GetProcAddress(hMod, "AkMod_DrawTabs");
    auto fnOnFrame      = (AkModOnFrameFn)GetProcAddress(hMod, "AkMod_OnFrame");
    auto fnShutdown     = (AkModShutdownFn)GetProcAddress(hMod, "AkMod_Shutdown");

    if (!fnInit || !fnTick || !fnDrawTabs || !fnShutdown)
    {
        SetErr("ak_mod.dll missing required exports (Init=%p Tick=%p Draw=%p Shutdown=%p)",
               (void *)fnInit, (void *)fnTick, (void *)fnDrawTabs, (void *)fnShutdown);
        FreeLibrary(hMod);
        DeleteFileW(dstW);
        LeaveCriticalSection(lk);
        return false;
    }

    if (InterlockedCompareExchange(&g_loaderStopping, 0, 0) != 0)
    {
        FreeLibrary(hMod);
        DeleteFileW(dstW);
        LeaveCriticalSection(lk);
        LogRaw("[loader] Aborting load before AkMod_Init (shutdown in progress)");
        return false;
    }

    // Refresh live ImGuiContext snapshot in API before calling AkMod_Init
    AkBootApi initApi = g_api;
    if (initApi.get_imgui_ctx)
        initApi.imgui_ctx = initApi.get_imgui_ctx();

    LogRaw("[loader] Loaded gen=%ld @ %p from shadow %ls", (long)gen, (void *)hMod, dstW);

    int ok = fnInit(&initApi);
    if (!ok || InterlockedCompareExchange(&g_loaderStopping, 0, 0) != 0)
    {
        if (!ok)
            SetErr("AkMod_Init returned 0 (ABI mismatch or init failure)");
        else
            LogRaw("[loader] Shutdown requested during AkMod_Init; unwinding newly loaded mod");
        fnShutdown();
        auto fnIsShutdownClean = (AkModIsShutdownCleanFn)GetProcAddress(hMod, "AkMod_IsShutdownClean");
        if (fnIsShutdownClean && fnIsShutdownClean() == 0)
        {
            SetErr("AkMod_Shutdown unclean after init unwind for %p; keeping mapped to prevent UAF", (void *)hMod);
            LeaveCriticalSection(lk);
            return false;
        }
        FreeLibrary(hMod);
        DeleteFileW(dstW);
        LeaveCriticalSection(lk);
        return false;
    }

    AcquireSRWLockExclusive(&g_rwLock);
    g_hMod = hMod;
    g_fnInit = fnInit;
    g_fnTick = fnTick;
    g_fnOnGameThread = fnOnGameThread;
    g_fnDrawTabs = fnDrawTabs;
    g_fnOnFrame = fnOnFrame;
    g_fnShutdown = fnShutdown;
    wcscpy_s(g_shadowPathW, MAX_PATH, dstW);
    WideCharToMultiByte(CP_UTF8, 0, dstW, -1, g_shadowPathA, sizeof(g_shadowPathA), nullptr, nullptr);
    InterlockedExchange(&g_modActive, 1);
    ReleaseSRWLockExclusive(&g_rwLock);

    LeaveCriticalSection(lk);

    LogRaw("[loader] ak_mod.dll gen=%ld initialized OK (OnGameThread=%p OnFrame=%p)",
           (long)gen, (void *)fnOnGameThread, (void *)fnOnFrame);
    return true;
}

void ModLoader_Tick()
{
    if (!InterlockedCompareExchange(&g_modActive, 0, 0)) return;
    AcquireSRWLockShared(&g_rwLock);
    if (g_modActive && g_fnTick)
        g_fnTick();
    ReleaseSRWLockShared(&g_rwLock);
}

void ModLoader_OnFrame()
{
    if (!InterlockedCompareExchange(&g_modActive, 0, 0)) return;
    if (!TryAcquireSRWLockShared(&g_rwLock)) return;
    if (g_modActive && g_fnOnFrame)
        g_fnOnFrame();
    ReleaseSRWLockShared(&g_rwLock);
}

void ModLoader_DrawTabs()
{
    if (!InterlockedCompareExchange(&g_modActive, 0, 0)) return;
    if (!TryAcquireSRWLockShared(&g_rwLock)) return;
    if (g_modActive && g_fnDrawTabs)
        g_fnDrawTabs();
    ReleaseSRWLockShared(&g_rwLock);
}

bool ModLoader_Shutdown()
{
    InterlockedExchange(&g_loaderStopping, 1);
    CRITICAL_SECTION *lk = EnsureLifecycleLock();
    EnterCriticalSection(lk);
    bool clean = UnloadCurrentInternal();
    LeaveCriticalSection(lk);
    return clean;
}

uint32_t ModLoader_Generation()
{
    return (uint32_t)InterlockedCompareExchange(&g_generation, 0, 0);
}

int ModLoader_IsLoaded()
{
    return InterlockedCompareExchange(&g_modActive, 0, 0) != 0 ? 1 : 0;
}

void ModLoader_GetStatus(AkModLoaderStatus *out)
{
    if (!out) return;
    memset(out, 0, sizeof(*out));
    AcquireSRWLockShared(&g_rwLock);
    out->loaded = g_modActive ? 1 : 0;
    out->generation = (uint32_t)g_generation;
    strncpy(out->source_path, g_sourcePathA, sizeof(out->source_path) - 1);
    strncpy(out->shadow_path, g_shadowPathA, sizeof(out->shadow_path) - 1);
    strncpy(out->last_error, g_lastError, sizeof(out->last_error) - 1);
    ReleaseSRWLockShared(&g_rwLock);
}
