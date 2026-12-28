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

std::mutex               g_mu;
Status                   g_status;
std::vector<std::string> g_bypassRules;
std::atomic<bool>        g_enabledFast{false};

std::string ToLowerAscii(const std::string &s)
{
    std::string out = s;
    std::transform(out.begin(), out.end(), out.begin(),
                   [](unsigned char c) { return (char)std::tolower(c); });
    return out;
}

bool ContainsIgnoreCase(const std::string &hay, const char *needle)
{
    size_t nlen = strlen(needle);
    if (nlen == 0 || hay.size() < nlen) return false;
    for (size_t i = 0; i + nlen <= hay.size(); ++i)
    {
        bool match = true;
        for (size_t j = 0; j < nlen; ++j)
        {
            if (std::tolower((unsigned char)hay[i + j]) != std::tolower((unsigned char)needle[j]))
            {
                match = false;
                break;
            }
        }
        if (match) return true;
    }
    return false;
}

bool EndsWithIgnoreCase(const std::string &s, const char *suffix)
{
    size_t slen = strlen(suffix);
    if (s.size() < slen) return false;
    size_t off = s.size() - slen;
    for (size_t i = 0; i < slen; ++i)
    {
        if (std::tolower((unsigned char)s[off + i]) != std::tolower((unsigned char)suffix[i]))
            return false;
    }
    return true;
}

void ParseBypassRulesLocked(const char *csv)
{
    g_bypassRules.clear();
    if (!csv || !csv[0]) return;
    std::string raw(csv);
    size_t start = 0;
    while (start <= raw.size())
    {
        size_t comma = raw.find(',', start);
        if (comma == std::string::npos) comma = raw.size();
        size_t a = start, b = comma;
        while (a < b && (raw[a] == ' ' || raw[a] == '\t' || raw[a] == '\r' || raw[a] == '\n')) ++a;
        while (b > a && (raw[b - 1] == ' ' || raw[b - 1] == '\t' || raw[b - 1] == '\r' || raw[b - 1] == '\n')) --b;
        if (b > a)
            g_bypassRules.push_back(ToLowerAscii(raw.substr(a, b - a)));
        if (comma == raw.size()) break;
        start = comma + 1;
    }
}

bool MatchesCustomBypassLocked(const std::string &host)
{
    for (const auto &rule : g_bypassRules)
    {
        if (rule.empty()) continue;
        if (rule[0] == '.')
        {
            if (host.size() >= rule.size() &&
                host.compare(host.size() - rule.size(), rule.size(), rule) == 0)
                return true;
        }
        else if (host == rule)
        {
            return true;
        }
    }
    return false;
}

bool IsStaticAssetBypass(const std::string &host, const std::string &suffix)
{
    bool isAssetHost =
        host == "ak.hycdn.cn" ||
        EndsWithIgnoreCase(host, ".hycdn.cn") ||
        host == "ak-fs.hypergryph.com" ||
        EndsWithIgnoreCase(host, ".hdslb.com");
    if (!isAssetHost || suffix.empty())
        return false;

    size_t cut = suffix.find_first_of("?#");
    std::string path = (cut == std::string::npos) ? suffix : suffix.substr(0, cut);
    if (ContainsIgnoreCase(path, "/assetbundle/"))
        return true;

    static const char *const kExts[] = {
        ".ab", ".dat", ".zip", ".mp4", ".usm", ".wem", ".pck", ".png", ".jpg"
    };
    for (const char *ext : kExts)
    {
        if (EndsWithIgnoreCase(path, ext))
            return true;
    }
    return false;
}

bool StartsWithIgnoreCase(const std::string &s, const char *prefix)
{
    size_t plen = strlen(prefix);
    if (s.size() < plen) return false;
    for (size_t i = 0; i < plen; ++i)
    {
        if (std::tolower((unsigned char)s[i]) != std::tolower((unsigned char)prefix[i]))
            return false;
    }
    return true;
}

bool EndsWith(const std::string &s, const char *suffix)
{
    size_t slen = strlen(suffix);
    if (s.size() < slen) return false;
    return s.compare(s.size() - slen, slen, suffix) == 0;
}

bool ExtractHttpHostAndSuffix(const std::string &url, std::string &outHost, std::string &outSuffix)
{
    size_t hostStart = 0;
    if (StartsWithIgnoreCase(url, "http://"))
        hostStart = 7;
    else if (StartsWithIgnoreCase(url, "https://"))
        hostStart = 8;
    else
        return false;

    size_t pathStart = url.find('/', hostStart);
    if (pathStart == std::string::npos) pathStart = url.size();
    if (pathStart <= hostStart) return false;

    size_t hostEnd = pathStart;
    if (url[hostStart] == '[')
    {
        size_t rb = url.find(']', hostStart);
        if (rb == std::string::npos || rb >= pathStart) return false;
        hostEnd = rb + 1;
    }
    else
    {
        size_t colon = url.find(':', hostStart);
        if (colon != std::string::npos && colon < pathStart)
            hostEnd = colon;
    }

    outHost = url.substr(hostStart, hostEnd - hostStart);
    std::transform(outHost.begin(), outHost.end(), outHost.begin(),
                   [](unsigned char c) { return (char)std::tolower(c); });
    outSuffix = (pathStart < url.size()) ? url.substr(pathStart) : "";
    return !outHost.empty();
}

Il2CppClass *FindNestedClass(Il2CppClass *parent, const char *nestedName)
{
    if (!parent || !nestedName) return nullptr;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_class_get_nested_types || !api.il2cpp_class_get_name)
        return nullptr;
    void *iter = nullptr;
    while (Il2CppClass *nt = api.il2cpp_class_get_nested_types(parent, &iter))
    {
        const char *nm = api.il2cpp_class_get_name(nt);
        if (nm && strcmp(nm, nestedName) == 0)
            return nt;
    }
    return nullptr;
}

bool ParamTypeNameEquals(MethodInfo *mi, uint32_t idx, const char *expectedName)
{
    if (!expectedName) return true;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_method_get_param || !api.il2cpp_class_from_type || !api.il2cpp_class_get_name)
        return false;
    Il2CppType *pt = api.il2cpp_method_get_param(mi, idx);
    if (!pt) return false;
    Il2CppClass *pc = api.il2cpp_class_from_type(pt);
    if (!pc) return false;
    const char *nm = api.il2cpp_class_get_name(pc);
    return nm && strcmp(nm, expectedName) == 0;
}

MethodInfo *FindOverload(Il2CppClass *klass, const char *name, int argc,
                         int wantInstance /* -1=any, 0=static, 1=instance */,
                         const char *p0Name = nullptr, const char *p1Name = nullptr)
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
        if (wantInstance >= 0 && api.il2cpp_method_is_instance)
        {
            bool isInst = api.il2cpp_method_is_instance(mi);
            if ((wantInstance == 1) != isInst) continue;
        }
        if (p0Name && !ParamTypeNameEquals(mi, 0, p0Name)) continue;
        if (p1Name && !ParamTypeNameEquals(mi, 1, p1Name)) continue;
        return mi;
    }
    return nullptr;
}

Il2CppString *TryRewriteIl2CppUrl(Il2CppString *urlObj, const char *tag)
{
    if (!g_enabledFast.load(std::memory_order_relaxed) || !urlObj)
        return urlObj;
    std::string orig = ir::DotNetStringToUtf8((Il2CppObject *)urlObj);
    std::string rewritten;
    if (!orig.empty() && RewriteUrlIfMatched(orig, rewritten) && ir::Api().il2cpp_string_new)
    {
        Il2CppString *newStr = ir::Api().il2cpp_string_new(rewritten.c_str());
        if (newStr)
        {
            Log("[net_redirect] %s %s -> %s", tag, orig.c_str(), rewritten.c_str());
            return newStr;
        }
    }
    return urlObj;
}

// ---- IL2CPP detour trampolines (trailing MethodInfo* matches Unity x64 ABI) ----
using SetUrlInstFn      = void (*)(void *self, Il2CppString *url, const MethodInfo *method);
using UwrGetStrFn       = Il2CppObject *(*)(Il2CppString *url, const MethodInfo *method);
using UwrCtorStrStrFn   = void (*)(void *self, Il2CppString *url, Il2CppString *verb, const MethodInfo *method);
using BcIsValidFn       = bool (*)(void *self, void *uri, void *certs, const MethodInfo *method);
using CertValidateFn    = bool (*)(void *self, void *certData, const MethodInfo *method);
using CheckDomainFn     = bool (*)(Il2CppString *host, const MethodInfo *method);
using VerifyRsaStaticFn = bool (*)(Il2CppString *a, Il2CppString *b, Il2CppString *c, const MethodInfo *method);
using VerifyRsaInstFn   = bool (*)(void *self, Il2CppString *a, Il2CppString *b, Il2CppString *c, const MethodInfo *method);
using RsaVerifyHashFn   = bool (*)(void *self, void *rgbHash, Il2CppString *str, void *rgbSig, const MethodInfo *method);

SetUrlInstFn      g_origInternalSetUrl = nullptr;
UwrGetStrFn       g_origUwrGet = nullptr;
UwrCtorStrStrFn   g_origUwrCtor = nullptr;
BcIsValidFn       g_origBcIsValid = nullptr;
CertValidateFn    g_origInlandCertValid = nullptr;
CheckDomainFn     g_origCheckDomainProtected = nullptr;
VerifyRsaStaticFn g_origVerifyMd5RsaStatic = nullptr;
VerifyRsaInstFn   g_origVerifyMd5RsaInst = nullptr;
RsaVerifyHashFn   g_origRsaVerifyHash = nullptr;

void DetourInternalSetUrl(void *self, Il2CppString *urlObj, const MethodInfo *method)
{
    g_origInternalSetUrl(self, TryRewriteIl2CppUrl(urlObj, "InternalSetUrl"), method);
}

Il2CppObject *DetourUwrGet(Il2CppString *urlObj, const MethodInfo *method)
{
    return g_origUwrGet(TryRewriteIl2CppUrl(urlObj, "UnityWebRequest.Get"), method);
}

void DetourUwrCtor(void *self, Il2CppString *urlObj, Il2CppString *verb, const MethodInfo *method)
{
    g_origUwrCtor(self, TryRewriteIl2CppUrl(urlObj, "UnityWebRequest.ctor"), verb, method);
}

bool DetourBcIsValid(void *self, void *uri, void *certs, const MethodInfo *method)
{
    if (g_enabledFast.load(std::memory_order_relaxed))
        return certs != nullptr;
    return g_origBcIsValid ? g_origBcIsValid(self, uri, certs, method) : (certs != nullptr);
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

bool DetourVerifyMd5RsaStatic(Il2CppString *a, Il2CppString *b, Il2CppString *c, const MethodInfo *method)
{
    if (g_enabledFast.load(std::memory_order_relaxed))
        return true;
    return g_origVerifyMd5RsaStatic ? g_origVerifyMd5RsaStatic(a, b, c, method) : true;
}

bool DetourVerifyMd5RsaInst(void *self, Il2CppString *a, Il2CppString *b, Il2CppString *c, const MethodInfo *method)
{
    if (g_enabledFast.load(std::memory_order_relaxed))
        return true;
    return g_origVerifyMd5RsaInst ? g_origVerifyMd5RsaInst(self, a, b, c, method) : true;
}

bool DetourRsaVerifyHash(void *self, void *rgbHash, Il2CppString *str, void *rgbSig, const MethodInfo *method)
{
    if (g_enabledFast.load(std::memory_order_relaxed))
        return true;
    return g_origRsaVerifyHash ? g_origRsaVerifyHash(self, rgbHash, str, rgbSig, method) : true;
}

} // namespace

bool Init(const AkConfig *cfg)
{
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_status = Status{};
        g_status.enabled = (cfg && cfg->enable_net_redirect != 0);
        g_status.redirect_asset = (cfg && cfg->redirect_asset != 0);
        g_status.server_url = (cfg && cfg->server_url[0]) ? cfg->server_url : "http://127.0.0.1:8443";
        while (!g_status.server_url.empty() && g_status.server_url.back() == '/')
            g_status.server_url.pop_back();
        ParseBypassRulesLocked(cfg ? cfg->net_bypass_hosts : nullptr);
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

    Il2CppClass *uwrCls = ir::FindClass("UnityEngine.Networking.UnityWebRequest");
    // 1. UnityWebRequest::InternalSetUrl(string) (fallback set_url(string))
    if (MethodInfo *mi = FindOverload(uwrCls, "InternalSetUrl", 1, 1, "String"))
    {
        void *addr = ((MethodInfoHeader *)mi)->methodPointer;
        g_origInternalSetUrl = (SetUrlInstFn)ih::Detour(addr, (void *)DetourInternalSetUrl);
        if (g_origInternalSetUrl) { ++count; Log("[net_redirect] hooked UnityWebRequest::InternalSetUrl(string) @ %p", addr); }
        else Log("[net_redirect] skip UnityWebRequest::InternalSetUrl(string) (detour failed @ %p)", addr);
    }
    else if (MethodInfo *miFb = FindOverload(uwrCls, "set_url", 1, 1, "String"))
    {
        void *addr = ((MethodInfoHeader *)miFb)->methodPointer;
        g_origInternalSetUrl = (SetUrlInstFn)ih::Detour(addr, (void *)DetourInternalSetUrl);
        if (g_origInternalSetUrl) { ++count; Log("[net_redirect] hooked UnityWebRequest::set_url(string) @ %p", addr); }
        else Log("[net_redirect] skip UnityWebRequest::set_url(string) (detour failed @ %p)", addr);
    }
    else
    {
        Log("[net_redirect] skip UnityWebRequest::InternalSetUrl(string) (not found)");
    }

    // 2. UnityWebRequest::Get(string) (static)
    if (MethodInfo *mi = FindOverload(uwrCls, "Get", 1, 0, "String"))
    {
        void *addr = ((MethodInfoHeader *)mi)->methodPointer;
        g_origUwrGet = (UwrGetStrFn)ih::Detour(addr, (void *)DetourUwrGet);
        if (g_origUwrGet) { ++count; Log("[net_redirect] hooked UnityWebRequest::Get(string) @ %p", addr); }
        else Log("[net_redirect] skip UnityWebRequest::Get(string) (detour failed @ %p)", addr);
    }
    else
    {
        Log("[net_redirect] skip UnityWebRequest::Get(string) (not found)");
    }

    // 3. UnityWebRequest::.ctor(string, string) (instance)
    if (MethodInfo *mi = FindOverload(uwrCls, ".ctor", 2, 1, "String", "String"))
    {
        void *addr = ((MethodInfoHeader *)mi)->methodPointer;
        g_origUwrCtor = (UwrCtorStrStrFn)ih::Detour(addr, (void *)DetourUwrCtor);
        if (g_origUwrCtor) { ++count; Log("[net_redirect] hooked UnityWebRequest::.ctor(string,string) @ %p", addr); }
        else Log("[net_redirect] skip UnityWebRequest::.ctor(string,string) (detour failed @ %p)", addr);
    }
    else
    {
        Log("[net_redirect] skip UnityWebRequest::.ctor(string,string) (not found)");
    }

    Il2CppClass *factoryCls = ir::FindClass("Torappu.Network.Certificate.CertificateHandlerFactory");
    // 4. CertificateHandlerFactory.BouncyCastleCertVerifyer::IsValid(Uri, X509CertificateStructure[])
    if (Il2CppClass *bcCls = FindNestedClass(factoryCls, "BouncyCastleCertVerifyer"))
    {
        if (MethodInfo *mi = FindOverload(bcCls, "IsValid", 2, 1, "Uri", nullptr))
        {
            void *addr = ((MethodInfoHeader *)mi)->methodPointer;
            g_origBcIsValid = (BcIsValidFn)ih::Detour(addr, (void *)DetourBcIsValid);
            if (g_origBcIsValid) { ++count; Log("[net_redirect] hooked BouncyCastleCertVerifyer::IsValid @ %p", addr); }
            else Log("[net_redirect] skip BouncyCastleCertVerifyer::IsValid (detour failed @ %p)", addr);
        }
        else
        {
            Log("[net_redirect] skip BouncyCastleCertVerifyer::IsValid (method not found)");
        }
    }
    else
    {
        Log("[net_redirect] skip BouncyCastleCertVerifyer::IsValid (nested class not found)");
    }

    // 5. Torappu.Network.Certificate.TorappuInlandCertValidator::CheckIfCertValid
    if (Il2CppClass *inlandCls = ir::FindClass("Torappu.Network.Certificate.TorappuInlandCertValidator"))
    {
        if (MethodInfo *mi = FindOverload(inlandCls, "CheckIfCertValid", 1, 1))
        {
            void *addr = ((MethodInfoHeader *)mi)->methodPointer;
            g_origInlandCertValid = (CertValidateFn)ih::Detour(addr, (void *)DetourInlandCertValid);
            if (g_origInlandCertValid) { ++count; Log("[net_redirect] hooked TorappuInlandCertValidator::CheckIfCertValid @ %p", addr); }
            else Log("[net_redirect] skip TorappuInlandCertValidator::CheckIfCertValid (detour failed @ %p)", addr);
        }
        else
        {
            Log("[net_redirect] skip TorappuInlandCertValidator::CheckIfCertValid (not found)");
        }
    }
    else
    {
        Log("[net_redirect] skip TorappuInlandCertValidator::CheckIfCertValid (class not found)");
    }

    // 6. Torappu.Network.Certificate.CertificateHandlerFactory::CheckDomainProtected
    if (MethodInfo *mi = FindOverload(factoryCls, "CheckDomainProtected", 1, -1))
    {
        void *addr = ((MethodInfoHeader *)mi)->methodPointer;
        g_origCheckDomainProtected = (CheckDomainFn)ih::Detour(addr, (void *)DetourCheckDomainProtected);
        if (g_origCheckDomainProtected) { ++count; Log("[net_redirect] hooked CertificateHandlerFactory::CheckDomainProtected @ %p", addr); }
        else Log("[net_redirect] skip CertificateHandlerFactory::CheckDomainProtected (detour failed @ %p)", addr);
    }
    else
    {
        Log("[net_redirect] skip CertificateHandlerFactory::CheckDomainProtected (not found)");
    }

    // 7. Torappu.CryptUtils::VerifySignMD5RSA(string, string, string)
    if (Il2CppClass *cryptCls = ir::FindClass("Torappu.CryptUtils"))
    {
        if (MethodInfo *mi = FindOverload(cryptCls, "VerifySignMD5RSA", 3, -1, "String", "String"))
        {
            void *addr = ((MethodInfoHeader *)mi)->methodPointer;
            bool isInst = ir::Api().il2cpp_method_is_instance && ir::Api().il2cpp_method_is_instance(mi);
            if (isInst)
            {
                g_origVerifyMd5RsaInst = (VerifyRsaInstFn)ih::Detour(addr, (void *)DetourVerifyMd5RsaInst);
                if (g_origVerifyMd5RsaInst) { ++count; Log("[net_redirect] hooked CryptUtils::VerifySignMD5RSA(inst) @ %p", addr); }
                else Log("[net_redirect] skip CryptUtils::VerifySignMD5RSA(inst) (detour failed @ %p)", addr);
            }
            else
            {
                g_origVerifyMd5RsaStatic = (VerifyRsaStaticFn)ih::Detour(addr, (void *)DetourVerifyMd5RsaStatic);
                if (g_origVerifyMd5RsaStatic) { ++count; Log("[net_redirect] hooked CryptUtils::VerifySignMD5RSA(static) @ %p", addr); }
                else Log("[net_redirect] skip CryptUtils::VerifySignMD5RSA(static) (detour failed @ %p)", addr);
            }
        }
        else
        {
            Log("[net_redirect] skip CryptUtils::VerifySignMD5RSA (not found)");
        }
    }
    else
    {
        Log("[net_redirect] skip CryptUtils::VerifySignMD5RSA (class not found)");
    }

    // 8. System.Security.Cryptography.RSACryptoServiceProvider::VerifyHash(byte[], string, byte[])
    if (Il2CppClass *rsaCls = ir::FindClass("System.Security.Cryptography.RSACryptoServiceProvider"))
    {
        if (MethodInfo *mi = FindOverload(rsaCls, "VerifyHash", 3, 1, nullptr, "String"))
        {
            void *addr = ((MethodInfoHeader *)mi)->methodPointer;
            g_origRsaVerifyHash = (RsaVerifyHashFn)ih::Detour(addr, (void *)DetourRsaVerifyHash);
            if (g_origRsaVerifyHash) { ++count; Log("[net_redirect] hooked RSACryptoServiceProvider::VerifyHash @ %p", addr); }
            else Log("[net_redirect] skip RSACryptoServiceProvider::VerifyHash (detour failed @ %p)", addr);
        }
        else
        {
            Log("[net_redirect] skip RSACryptoServiceProvider::VerifyHash (not found)");
        }
    }
    else
    {
        Log("[net_redirect] skip RSACryptoServiceProvider::VerifyHash (class not found)");
    }

    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_status.hooks_installed = (count > 0);
        g_status.hook_count = count;
        if (count == 0)
            g_status.last_error = "No Wave 2 IL2CPP hooks installed";
        else
            g_status.last_error.clear();
        Log("[net_redirect] Wave 2 initialized (%d/8 IL2CPP hook(s) active, target=%s)",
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
    g_origUwrGet = nullptr;
    g_origUwrCtor = nullptr;
    g_origBcIsValid = nullptr;
    g_origInlandCertValid = nullptr;
    g_origCheckDomainProtected = nullptr;
    g_origVerifyMd5RsaStatic = nullptr;
    g_origVerifyMd5RsaInst = nullptr;
    g_origRsaVerifyHash = nullptr;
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

void SetRedirectAsset(bool enabled)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_status.redirect_asset = enabled;
    Log("[net_redirect] redirect_asset=%d", enabled ? 1 : 0);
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

    std::string host, suffix;
    if (!ExtractHttpHostAndSuffix(url, host, suffix))
        return false;

    // Never redirect loopback traffic
    if (host == "127.0.0.1" || host == "localhost" || host == "::1" ||
        host == "[::1]" || host == "0.0.0.0")
    {
        return false;
    }

    // Bypass AntiCheatExpert, crash/telemetry, custom bypass hosts, and static asset CDNs
    if (host == "anticheatexpert.com" ||
        EndsWith(host, ".anticheatexpert.com") ||
        EndsWith(host, ".ace.qq.com") ||
        ContainsIgnoreCase(host, "crashsight") ||
        host == "bugly.qq.com" ||
        EndsWith(host, ".bugly.qq.com") ||
        MatchesCustomBypassLocked(host) ||
        (!g_status.redirect_asset && IsStaticAssetBypass(host, suffix)))
    {
        ++g_status.bypassed_count;
        return false;
    }

    outUrl = g_status.server_url + suffix;
    ++g_status.redirected_count;
    g_status.last_original_url = url;
    g_status.last_rewritten_url = outUrl;
    return true;
}

} // namespace ak::net_redirect
