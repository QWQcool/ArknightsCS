// net_redirect.cpp — IL2CPP network redirect skeleton & URL rewriter
#include "net_redirect.h"
#include "core/log.h"

#include <algorithm>
#include <mutex>
#include <vector>

namespace ak::net_redirect {

namespace {

std::mutex g_mu;
Status     g_status;

// Domains redirected to local ArknightsCS server (matches client/launcher rules)
const std::vector<std::string> &TargetHosts()
{
    static const std::vector<std::string> kHosts = {
        "ak-gs-gf.hypergryph.com",
        "ak-as-gf.hypergryph.com",
        "ak-gs-b.hypergryph.com",
        "ak-as-b.hypergryph.com",
        "ak-conf.hypergryph.com",
        "as.hypergryph.com",
        "gs.arknights.global",
        "as.arknights.global",
        "passport.arknights.global",
    };
    return kHosts;
}

bool ExtractSchemeHostPort(const std::string &url, size_t &hostStart, size_t &pathStart)
{
    size_t sep = url.find("://");
    if (sep == std::string::npos) return false;
    hostStart = sep + 3;
    pathStart = url.find('/', hostStart);
    if (pathStart == std::string::npos) pathStart = url.size();
    return pathStart > hostStart;
}

} // namespace

bool Init(const AkConfig *cfg)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_status = Status{};
    g_status.enabled = (cfg && cfg->enable_net_redirect != 0);
    g_status.server_url = (cfg && cfg->server_url[0]) ? cfg->server_url : "http://127.0.0.1:8443";
    while (!g_status.server_url.empty() && g_status.server_url.back() == '/')
        g_status.server_url.pop_back();

    if (!g_status.enabled)
    {
        Log("[net_redirect] disabled by config");
        return true;
    }

    // TODO(Wave2): Install IL2CPP detours from docs/il2cpp_hooks_spec.md:
    //   - UnityWebRequest.set_url / InternalSetUrl -> RewriteUrlIfMatched()
    //   - CertificateHandler.ValidateCertificate -> return true when redirected
    //   - Torappu.Network router / config endpoint override
    // Set g_status.hooks_installed = true once detours succeed.
    g_status.hooks_installed = false;
    g_status.last_error.clear();
    Log("[net_redirect] initialized (target=%s; Wave 2 IL2CPP hooks pending)",
        g_status.server_url.c_str());
    return true;
}

void Shutdown()
{
    std::lock_guard<std::mutex> lk(g_mu);
    // Individual detours are restored centrally by il2cpp::hook::RemoveAllDetours()
    // during AkMod_Shutdown(); reset module state cleanly here.
    g_status.hooks_installed = false;
    g_status.enabled = false;
    Log("[net_redirect] shutdown");
}

void SetEnabled(bool enabled)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_status.enabled = enabled;
    Log("[net_redirect] enabled=%d", enabled ? 1 : 0);
}

void SetServerUrl(const std::string &url)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_status.server_url = url;
    while (!g_status.server_url.empty() && g_status.server_url.back() == '/')
        g_status.server_url.pop_back();
    Log("[net_redirect] server_url updated -> %s", g_status.server_url.c_str());
}

Status GetStatus()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_status;
}

bool RewriteUrlIfMatched(const std::string &url, std::string &outUrl)
{
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_status.enabled || g_status.server_url.empty())
        return false;

    size_t hostStart = 0, pathStart = 0;
    if (!ExtractSchemeHostPort(url, hostStart, pathStart))
        return false;

    std::string hostPort = url.substr(hostStart, pathStart - hostStart);
    std::string host = hostPort;
    size_t colon = host.find(':');
    if (colon != std::string::npos) host.resize(colon);
    std::transform(host.begin(), host.end(), host.begin(),
                   [](unsigned char c) { return (char)std::tolower(c); });

    bool matched = false;
    for (const auto &h : TargetHosts())
    {
        if (host == h) { matched = true; break; }
    }
    if (!matched) return false;

    std::string suffix = (pathStart < url.size()) ? url.substr(pathStart) : "";
    outUrl = g_status.server_url + suffix;
    ++g_status.redirected_count;
    g_status.last_original_url = url;
    g_status.last_rewritten_url = outUrl;
    return true;
}

} // namespace ak::net_redirect
