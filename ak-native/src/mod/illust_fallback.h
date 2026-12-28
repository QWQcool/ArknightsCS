// illust_fallback.h — Native C++ character illustration fallback & local PNG override
// ============================================================================
// Replaces patches/illust_fallback.js with native IL2CPP detours:
//   Hook 1: Torappu.Resource.AB.ABResourceManager::Load(System.String)
//           -> CheckExists(path); if missing, falls back to Amiya E1/E2 illust
//   Hook 2: Torappu.UI.UICharacterIllustLoader::ControllerOnlyLoadChrIllust
//           -> Optionally loads local RGBA PNG from custom_illust_dir via
//              Texture2D + ImageConversion.LoadImage + Sprite.Create
//              (with CreateSprite_Injected fallback) + UI.Image setters
// ============================================================================
#pragma once

#include <cstdint>
#include <string>
#include <unordered_map>
#include <vector>

#include "ak_abi.h"

namespace ak::illust_fallback {

struct DiscoveredPng {
    std::string filename;
    uint64_t    size_bytes = 0;
};

struct IllustEvent {
    std::string time_str;
    std::string kind;      // "FALLBACK" | "PNG" | "WARN" | "INFO"
    std::string illust_id;
    std::string detail;
};

struct IllustTransform {
    float offset_x = 0.0f;
    float offset_y = 0.0f;
    float scale    = 1.0f;
    bool  flip_x   = false;
};

struct Config {
    bool        enabled = true;
    std::string default_fallback_e1 = "arts/characters/char_002_amiya/illust_char_002_amiya_1";
    std::string default_fallback_e2 = "arts/characters/char_002_amiya/illust_char_002_amiya_2";
    std::string custom_illust_dir;
    bool        missing_use_placeholder_png = false;
    std::string placeholder_png = "_placeholder.png";
    std::string config_path;
    std::unordered_map<std::string, std::string>     overrides;
    std::unordered_map<std::string, IllustTransform> transforms;
};

struct Status {
    bool                       enabled = false;
    bool                       hooks_installed = false;
    uint64_t                   fallback_hits = 0;
    uint64_t                   custom_png_hits = 0;
    uint64_t                   cached_sprites = 0;
    size_t                     transform_count = 0;
    std::string                config_path;
    std::string                custom_dir;
    std::string                default_e1;
    std::string                default_e2;
    bool                       missing_use_placeholder_png = false;
    std::string                placeholder_png;
    std::string                last_illust;
    std::string                last_error;
    std::unordered_map<std::string, std::string>     overrides;
    std::unordered_map<std::string, IllustTransform> transforms;
    std::vector<DiscoveredPng> discovered_pngs;
    std::vector<IllustEvent>   recent_events;
};

// Early config & PNG scan (safe before GameAssembly.dll loads)
bool   InitConfig(const AkConfig *cfg);
// Install IL2CPP detours (call after il2cpp::runtime is ready & attached)
bool   InstallHooks();
// Convenience combined entry
bool   Init(const AkConfig *cfg);

void   OnGameThread();
void   FlushPendingGCHandles();
int    InFlightCount();
void   Shutdown();

void   SetEnabled(bool enabled);
void   SetCustomDir(const std::string &dir);
void   ClearCache();
void   ReloadConfigAndClearCache();
Status GetStatus();

// Pure filesystem resolver: <illustId>.png -> <charId>.png -> overrides -> placeholder
std::string ResolveCustomPng(const std::string &charId, const std::string &illustId, bool wasMissing);

} // namespace ak::illust_fallback
