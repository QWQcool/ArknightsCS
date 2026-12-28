// net_redirect.h — IL2CPP/Unity network URL redirect & SSL bypass module
// ============================================================================
// Wave 2 fills exact IL2CPP method hooks from docs/il2cpp_hooks_spec.md
// (e.g. Torappu.Network / UnityEngine.Networking.UnityWebRequest / cert handler).
// ============================================================================
#pragma once

#include <cstdint>
#include <string>
#include "ak_abi.h"

namespace ak::net_redirect {

struct Status {
    bool        enabled = false;
    bool        hooks_installed = false;
    bool        redirect_asset = false;
    int         hook_count = 0;
    std::string server_url;
    uint64_t    redirected_count = 0;
    uint64_t    bypassed_count = 0;
    std::string last_original_url;
    std::string last_rewritten_url;
    std::string last_error;
};

bool   Init(const AkConfig *cfg);
int    InFlightCount();
void   Shutdown();
void   SetEnabled(bool enabled);
void   SetRedirectAsset(bool enabled);
void   SetServerUrl(const std::string &url);
Status GetStatus();

// Helper for Wave 2 hooks: rewrites official Hypergryph / Bilibili URLs to server_url.
// Returns true and populates outUrl if rewritten.
bool   RewriteUrlIfMatched(const std::string &url, std::string &outUrl);

} // namespace ak::net_redirect
