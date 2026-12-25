// net_redirect.cpp — Wave 2 IL2CPP network redirect & certificate bypass
#include "net_redirect.h"
#include "core/log.h"
#include "hook/il2cpp_hook.h"
#include "il2cpp/il2cpp_runtime.h"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cstring>
#include <mutex>
#include <vector>

namespace ir = il2cpp::runtime;
namespace ih = il2cpp::hook;

namespace ak::net_redirect {

namespace {

std::mutex        g_mu;
Status            g_status;
std::atomic<bool> g_enabledFast{false};

// Target hosts redirected to local ArknightsCS server (CN official + Bilibili + Global)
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
        "ak-conf.arknights.global",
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

MethodInfo *FindConcreteMethod(Il2CppClass *klass, const char *name, int argc)
{
    if (!klass || !name) return nullptr;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_class_get_methods)
        return ir::ClassMethod(klass, name, argc);

    void *iter = nullptr;
    while (MethodInfo *mi = api.il2cpp_class_get_methods(klass, &iter))
    {
        if (!mi) continue;
        const char *mname = api.il2cpp_method_get_name ? api.il2cpp_method_get_name(mi) : nullptr;
        if (!mname || strcmp(mname, name) != 0) continue;
        if (argc >= 0 && api.il2cpp_method_get_param_count &&
            (int)api.il2cpp_method_get_param_count(mi) != argc)
            continue;
        if (api.il2cpp_method_is_generic && api.il2cpp_method_is_generic(mi))
            continue;
        if (((MethodInfoHeader *)mi)->methodPointer == nullptr)
            continue;
        return mi;
    }
    return nullptr;
}

// ---- IL2CPP detour trampolines (trailing MethodInfo* matches Unity x64 ABI) ----
using SetUrlInstFn     = void (*)(void *self, Il2CppString *url, const MethodInfo *method);
using CertValidateFn   = bool (*)(void *self, void *certData, const MethodInfo *method);
using CheckDomainFn    = bool (*)(Il2CppString *host, const MethodInfo *method);

SetUrlInstFn   g_origInternalSetUrl = nullptr;
CertValidateFn g_origValidateCert = nullptr;
CertValidateFn g_origInlandCertValid = nullptr;
CheckDomainFn  g_origCheckDomainProtected = nullptr;

void DetourInternalSetUrl(void *self, Il2CppString *urlObj, const MethodInfo *method)
{
    if (g_enabledFast.load(std::memory_order_relaxed) && urlObj)
    {
        std::string orig = ir::DotNetStringToUtf8((Il2CppObject *)urlObj);
        std::string rewritten;
        if (!orig.empty() && RewriteUrlIfMatched(orig, rewritten))
        {
            if (ir::Api().il2cpp_string_new)
            {
                Il2CppString *newStr = ir::Api().il2cpp_string_new(rewritten.c_str());
                if (newStr)
                {
                    Log("[net_redirect] UnityWebRequest -> %s", rewritten.c_str());
                    g_origInternalSetUrl(self, newStr, method);
                    return;
                }
            }
        }
    }
    g_origInternalSetUrl(self, urlObj, method);
}

bool DetourValidateCertificate(void *self, void *certData, const MethodInfo *method)
{
    if (g_enabledFast.load(std::memory_order_relaxed))
        return true;
    return g_origValidateCert ? g_origValidateCert(self, certData, method) : true;
}

bool DetourInlandCertValid(void *self, void *certData, const MethodInfo *method)
{
    if (g_enabledFast.load(std::memory_order_relaxed))
        return true;
    return g_origInlandCertValid ? g_origInlandCertValid(self, certData, method) : true;
}

bool DetourCheckDomainProtected(Il2CppString *host, const MethodInfo *method)
{
    if (g_enabledFast.load(std::memory_order_relaxed))
        return false;
    return g_origCheckDomainProtected ? g_origCheckDomainProtected(host, method) : false;
}

} // namespace

bool Init(const AkConfig *cfg)
{
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_status = Status{};
        g_status.enabled = (cfg && cfg->enable_net_redirect != 0);
        g_status.server_url = (cfg && cfg->server_url[0]) ? cfg->server_url : "http://127.0.0.1:8443";
        while (!g_status.server_url.empty() && g_status.server_url.back() == '/')
            g_status.server_url.pop_back();
        g_enabledFast.store(g_status.enabled, std::memory_order_relaxed);
    }

    if (!g_enabledFast.load(std::memory_order_relaxed))
    {
        Log("[net_redirect] disabled by config");
        return true;
    }

    if (!ir::Ready())
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_status.last_error = "IL2CPP not ready";
        Log("[net_redirect] WARN: IL2CPP not ready; skipping hooks");
        return false;
    }

    int count = 0;

    // 1. UnityEngine.Networking.UnityWebRequest::InternalSetUrl (fallback set_url)
    if (Il2CppClass *uwrCls = ir::FindClass("UnityEngine.Networking.UnityWebRequest"))
    {
        MethodInfo *miUrl = FindConcreteMethod(uwrCls, "InternalSetUrl", 1);
        if (!miUrl) miUrl = FindConcreteMethod(uwrCls, "set_url", 1);
        if (miUrl)
        {
            void *addr = ((MethodInfoHeader *)miUrl)->methodPointer;
            g_origInternalSetUrl = (SetUrlInstFn)ih::Detour(addr, (void *)DetourInternalSetUrl);
            if (g_origInternalSetUrl)
            {
                ++count;
                Log("[net_redirect] hooked UnityWebRequest::InternalSetUrl @ %p", addr);
            }
        }
    }

    // 2. UnityEngine.Networking.CertificateHandler::ValidateCertificate
    if (Il2CppClass *certCls = ir::FindClass("UnityEngine.Networking.CertificateHandler"))
    {
        MethodInfo *miVal = FindConcreteMethod(certCls, "ValidateCertificate", 1);
        if (miVal)
        {
            void *addr = ((MethodInfoHeader *)miVal)->methodPointer;
            g_origValidateCert = (CertValidateFn)ih::Detour(addr, (void *)DetourValidateCertificate);
            if (g_origValidateCert)
            {
                ++count;
                Log("[net_redirect] hooked CertificateHandler::ValidateCertificate @ %p", addr);
            }
        }
    }

    // 3. Torappu.Network.Certificate.TorappuInlandCertValidator::CheckIfCertValid
    if (Il2CppClass *inlandCls = ir::FindClass("Torappu.Network.Certificate.TorappuInlandCertValidator"))
    {
        MethodInfo *miCheck = FindConcreteMethod(inlandCls, "CheckIfCertValid", 1);
        if (miCheck)
        {
            void *addr = ((MethodInfoHeader *)miCheck)->methodPointer;
            g_origInlandCertValid = (CertValidateFn)ih::Detour(addr, (void *)DetourInlandCertValid);
            if (g_origInlandCertValid)
            {
                ++count;
                Log("[net_redirect] hooked TorappuInlandCertValidator::CheckIfCertValid @ %p", addr);
            }
        }
    }

    // 4. Torappu.Network.Certificate.CertificateHandlerFactory::CheckDomainProtected
    if (Il2CppClass *factoryCls = ir::FindClass("Torappu.Network.Certificate.CertificateHandlerFactory"))
    {
        MethodInfo *miDom = FindConcreteMethod(factoryCls, "CheckDomainProtected", 1);
        if (miDom)
        {
            void *addr = ((MethodInfoHeader *)miDom)->methodPointer;
            g_origCheckDomainProtected = (CheckDomainFn)ih::Detour(addr, (void *)DetourCheckDomainProtected);
            if (g_origCheckDomainProtected)
            {
                ++count;
                Log("[net_redirect] hooked CertificateHandlerFactory::CheckDomainProtected @ %p", addr);
            }
        }
    }

    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_status.hooks_installed = (count > 0);
        g_status.hook_count = count;
        if (count == 0)
            g_status.last_error = "No Wave 2 IL2CPP hooks installed";
        else
            g_status.last_error.clear();
        Log("[net_redirect] Wave 2 initialized (%d/4 IL2CPP hook(s) active, target=%s)",
            count, g_status.server_url.c_str());
    }
    return count > 0;
}

void Shutdown()
{
    g_enabledFast.store(false, std::memory_order_relaxed);
    std::lock_guard<std::mutex> lk(g_mu);
    // Individual detours are restored centrally by il2cpp::hook::RemoveAllDetours()
    g_origInternalSetUrl = nullptr;
    g_origValidateCert = nullptr;
    g_origInlandCertValid = nullptr;
    g_origCheckDomainProtected = nullptr;
    g_status.hooks_installed = false;
    g_status.hook_count = 0;
    g_status.enabled = false;
    Log("[net_redirect] shutdown");
}

void SetEnabled(bool enabled)
{
    g_enabledFast.store(enabled, std::memory_order_relaxed);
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
