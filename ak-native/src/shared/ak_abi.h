// ak_abi.h — Shared C-ABI contract between ak_bootstrap.dll and ak_mod.dll
// ============================================================================
// Scheme C Improved Dual-DLL Architecture:
//   - ak_bootstrap.dll: loaded by Windows Ldr via hgdownloadsdk.dll PE import
//     (_ak_bootstrap_init). Owns ak_native.ini parsing, early Qt5Network hook,
//     optional DX11 Present/ImGui 1.91.0 overlay, exit_guard, lock-free log
//     ring buffer, and shadow-copy hot-reloading of ak_mod.dll.
//   - ak_mod.dll: shadow-copied to %TEMP%\ak_mod_<pid>_<gen>.dll and loaded
//     via LoadLibraryW. Owns full C++20 STL, il2cpp_core, Arknights hooks
//     (net_redirect, illust_fallback, battle_trainer), WinHTTP admin client,
//     and ImGui panels (sharing bootstrap's ImGuiContext + allocator functions).
// ============================================================================
#pragma once

#include <stddef.h>
#include <stdint.h>

#define AK_ABI_VERSION 3

#ifdef __cplusplus
extern "C" {
#endif

typedef enum AkLogLevel {
    AK_LOG_INFO  = 0,
    AK_LOG_OK    = 1,
    AK_LOG_WARN  = 2,
    AK_LOG_ERROR = 3,
} AkLogLevel;

typedef struct AkConfig {
    char    server_url[256];          // Default: "http://127.0.0.1:8443"
    char    admin_url[256];           // Default: "http://127.0.0.1:8444"
    char    custom_illust_dir[512];   // Default: "assets/custom_illusts"
    char    mod_dll_path[512];        // Default: "ak_mod.dll"
    char    base_dir[512];            // Resolved UTF-8 dir of ak_bootstrap.dll (no trailing slash)
    int32_t enable_imgui;             // Default: 1 (0 = headless / skip DX11 hook)
    int32_t enable_net_redirect;      // Default: 1
    int32_t enable_illust_fallback;   // Default: 1
    int32_t enable_battle_trainer;    // Default: 1
    int32_t native_delay_ms;          // Default: 1500
    int32_t toggle_key;               // Default: 0x2D (VK_INSERT)
    int32_t redirect_asset;           // Default: 0 (1 = also redirect static asset/media CDN URLs)
    char    net_bypass_hosts[512];    // Comma-separated extra hosts or .suffixes to bypass
    int32_t enable_admin_sync;        // Default: 1 (0 = disable :8444 polling & admin_client)
    int32_t standalone_mode;          // Default: 0 (1 = official-server client-only mode: forces net_redirect=0, admin_sync=0)
} AkConfig;

typedef void* (*AkImGuiAllocFn)(size_t sz, void* user_data);
typedef void  (*AkImGuiFreeFn)(void* ptr, void* user_data);

typedef struct AkBootApi {
    uint32_t        abi_version;              // Must equal AK_ABI_VERSION
    uint32_t        struct_size;              // sizeof(AkBootApi)
    void*           imgui_ctx;                // Snapshot of ImGuiContext* at init (may be NULL early)
    void*         (*get_imgui_ctx)(void);     // Dynamic getter for live ImGuiContext*
    AkImGuiAllocFn  imgui_alloc;              // Bootstrap's ImGuiMemAllocFunc (for DLL heap safety)
    AkImGuiFreeFn   imgui_free;               // Bootstrap's ImGuiMemFreeFunc  (for DLL heap safety)
    void*           imgui_alloc_user_data;    // Bootstrap's allocator user_data
    void          (*log_raw)(const char* msg);
    int           (*is_dx11_active)(void);
    void*         (*get_game_hwnd)(void);     // Cast to HWND
    const AkConfig* (*get_config)(void);
    void          (*request_reload)(void);
    void          (*enqueue_log)(int level, const char* msg);
    uint32_t      (*get_generation)(void);    // Current hot-reload generation (1, 2, ...)
    int           (*is_panel_visible)(void);
    void          (*toggle_panel)(void);
} AkBootApi;

// ---- ak_mod.dll exported C-ABI function signatures ----
typedef int  (*AkModInitFn)(const AkBootApi* api);
typedef void (*AkModTickFn)(void);
typedef void (*AkModOnGameThreadFn)(void);
typedef void (*AkModDrawTabsFn)(void);
typedef void (*AkModOnFrameFn)(void);
typedef void (*AkModShutdownFn)(void);

#ifdef __cplusplus
} // extern "C"
#endif
