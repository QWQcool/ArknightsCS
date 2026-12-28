// net_redirect.cpp — Wave 2 IL2CPP network redirect & certificate bypass
#include "net_redirect.h"
#include "core/log.h"
#include "hook/il2cpp_hook.h"
#include "il2cpp/il2cpp_runtime.h"

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cstring>
#include <deque>
#include <mutex>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace ir = il2cpp::runtime;
namespace ih = il2cpp::hook;

namespace ak::net_redirect {

namespace {

constexpr size_t kMaxTrackedRequests = 512;
constexpr size_t kMaxTrackedHosts    = 128;

std::mutex               g_mu;
Status                   g_status;
std::vector<std::string> g_bypassRules;
std::atomic<bool>        g_enabledFast{false};
std::atomic<int>         g_inFlightDetours{0};
std::atomic<uint64_t>    g_redirectedCountFast{0};

// Lightweight mutex protecting redirected UnityWebRequest* / certHandler / host sets
std::mutex                           g_redirMu;
std::string                          g_targetServerHost;
bool                                 g_serverIsHttps = false;
std::unordered_set<void *>           g_redirectedRequests;
std::deque<void *>                   g_redirectedRequestsOrder;
std::unordered_map<void *, void *>   g_certHandlerToUwr;
std::deque<void *>                   g_certHandlerOrder;
std::unordered_set<std::string>      g_redirectedHosts;

// Reflection helpers resolved BEFORE installing detours
MethodInfo *g_miUriGetHost   = nullptr;
MethodInfo *g_miUriToString  = nullptr;
MethodInfo *g_miInlandGetUrl = nullptr;
FieldInfo  *g_fiInlandUrl    = nullptr;

struct ScopedInFlight {
    std::atomic<int> &cnt;
    explicit ScopedInFlight(std::atomic<int> &c) : cnt(c) { cnt.fetch_add(1, std::memory_order_acq_rel); }
    ~ScopedInFlight() { cnt.fetch_sub(1, std::memory_order_acq_rel); }
};

template <typename Fn>
inline Fn LoadTramp(void *const &slot)
{
    return reinterpret_cast<Fn>(__atomic_load_n(&slot, __ATOMIC_ACQUIRE));
}

inline void ClearTramp(void *&slot)
{
    __atomic_store_n(&slot, nullptr, __ATOMIC_RELEASE);
}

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

    size_t authEnd = url.find_first_of("/?#", hostStart);
    if (authEnd == std::string::npos) authEnd = url.size();
    if (authEnd <= hostStart) return false;

    // Strip optional user:pass@ prefix inside authority before host extraction
    size_t effHostStart = hostStart;
    size_t atPos = url.rfind('@', authEnd - 1);
    if (atPos != std::string::npos && atPos >= hostStart)
        effHostStart = atPos + 1;
    if (effHostStart >= authEnd) return false;

    size_t hostEnd = authEnd;
    if (url[effHostStart] == '[')
    {
        size_t rb = url.find(']', effHostStart);
        if (rb == std::string::npos || rb >= authEnd) return false;
        hostEnd = rb + 1;
    }
    else
    {
        size_t colon = url.find(':', effHostStart);
        if (colon != std::string::npos && colon < authEnd)
            hostEnd = colon;
    }

    outHost = url.substr(effHostStart, hostEnd - effHostStart);
    std::transform(outHost.begin(), outHost.end(), outHost.begin(),
                   [](unsigned char c) { return (char)std::tolower(c); });
    outSuffix = (authEnd < url.size()) ? url.substr(authEnd) : "";
    return !outHost.empty();
}

std::string SanitizeUrlForLog(const std::string &url)
{
    if (url.empty()) return "";
    size_t cut = url.find_first_of("?#");
    std::string base = (cut == std::string::npos) ? url : url.substr(0, cut);
    size_t schemeEnd = base.find("://");
    if (schemeEnd != std::string::npos)
    {
        size_t authStart = schemeEnd + 3;
        size_t pathStart = base.find('/', authStart);
        size_t authEnd = (pathStart == std::string::npos) ? base.size() : pathStart;
        if (authEnd > authStart)
        {
            size_t atPos = base.rfind('@', authEnd - 1);
            if (atPos != std::string::npos && atPos >= authStart)
                base.erase(authStart, (atPos + 1) - authStart);
        }
    }
    return base;
}

void UpdateTargetServerLocked(const std::string &serverUrl)
{
    std::string host, suffix;
    bool isHttps = StartsWithIgnoreCase(serverUrl, "https://");
    bool ok = ExtractHttpHostAndSuffix(serverUrl, host, suffix);

    std::lock_guard<std::mutex> rlk(g_redirMu);
    g_serverIsHttps = isHttps;
    g_targetServerHost = ok ? host : "";
}

void MarkRedirectedRequest(void *uwr)
{
    if (!uwr) return;
    std::lock_guard<std::mutex> lk(g_redirMu);
    if (g_redirectedRequests.insert(uwr).second)
    {
        g_redirectedRequestsOrder.push_back(uwr);
        while (g_redirectedRequestsOrder.size() > kMaxTrackedRequests)
        {
            void *old = g_redirectedRequestsOrder.front();
            g_redirectedRequestsOrder.pop_front();
            g_redirectedRequests.erase(old);
        }
    }
}

void UnmarkRedirectedRequest(void *uwr)
{
    if (!uwr) return;
    std::lock_guard<std::mutex> lk(g_redirMu);
    g_redirectedRequests.erase(uwr);
}

void LinkCertHandlerToRequest(void *certHandler, void *uwr)
{
    if (!certHandler || !uwr) return;
    std::lock_guard<std::mutex> lk(g_redirMu);
    auto it = g_certHandlerToUwr.find(certHandler);
    if (it == g_certHandlerToUwr.end())
    {
        g_certHandlerToUwr.emplace(certHandler, uwr);
        g_certHandlerOrder.push_back(certHandler);
        while (g_certHandlerOrder.size() > kMaxTrackedRequests)
        {
            void *old = g_certHandlerOrder.front();
            g_certHandlerOrder.pop_front();
            g_certHandlerToUwr.erase(old);
        }
    }
    else
    {
        it->second = uwr;
    }
}

bool IsHostEqualTarget(const std::string &hostLower)
{
    if (hostLower.empty()) return false;
    std::lock_guard<std::mutex> lk(g_redirMu);
    return !g_targetServerHost.empty() && hostLower == g_targetServerHost;
}

bool IsUriForLocalServer(void *uriObj)
{
    if (!uriObj) return false;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_runtime_invoke) return false;

    std::string host;
    if (g_miUriGetHost)
    {
        Il2CppException *exc = nullptr;
        Il2CppObject *hObj = api.il2cpp_runtime_invoke(g_miUriGetHost, uriObj, nullptr, &exc);
        if (!exc && hObj)
            host = ToLowerAscii(ir::DotNetStringToUtf8(hObj));
    }
    if (host.empty() && g_miUriToString)
    {
        Il2CppException *exc = nullptr;
        Il2CppObject *sObj = api.il2cpp_runtime_invoke(g_miUriToString, uriObj, nullptr, &exc);
        if (!exc && sObj)
        {
            std::string full = ir::DotNetStringToUtf8(sObj);
            std::string h, suf;
            if (ExtractHttpHostAndSuffix(full, h, suf))
                host = std::move(h);
        }
    }
    return IsHostEqualTarget(host);
}

bool IsCertHandlerForRedirectedRequest(void *certHandler)
{
    if (!certHandler) return false;
    {
        std::lock_guard<std::mutex> lk(g_redirMu);
        if (!g_serverIsHttps)
            return false;
        auto it = g_certHandlerToUwr.find(certHandler);
        if (it != g_certHandlerToUwr.end() && g_redirectedRequests.count(it->second) > 0)
            return true;
    }

    // Fallback: inspect cached URL/host property or field on validator instance if present
    Il2CppApi &api = ir::Api();
    std::string raw;
    if (g_miInlandGetUrl && api.il2cpp_runtime_invoke)
    {
        Il2CppException *exc = nullptr;
        Il2CppObject *sObj = api.il2cpp_runtime_invoke(g_miInlandGetUrl, certHandler, nullptr, &exc);
        if (!exc && sObj)
            raw = ir::DotNetStringToUtf8(sObj);
    }
    else if (g_fiInlandUrl && api.il2cpp_field_get_value_object)
    {
        Il2CppObject *sObj = api.il2cpp_field_get_value_object(g_fiInlandUrl, (Il2CppObject *)certHandler);
        if (sObj)
            raw = ir::DotNetStringToUtf8(sObj);
    }
    if (!raw.empty())
    {
        std::string h, suf;
        if (ExtractHttpHostAndSuffix(raw, h, suf))
            return IsHostEqualTarget(h);
        return IsHostEqualTarget(ToLowerAscii(raw));
    }
    return false;
}

bool IsHostBypassedLocked(const std::string &host)
{
    if (host == "127.0.0.1" || host == "localhost" || host == "::1" ||
        host == "[::1]" || host == "0.0.0.0")
        return true;
    if (host == "anticheatexpert.com" ||
        EndsWith(host, ".anticheatexpert.com") ||
        EndsWith(host, ".ace.qq.com") ||
        ContainsIgnoreCase(host, "crashsight") ||
        host == "bugly.qq.com" ||
        EndsWith(host, ".bugly.qq.com") ||
        MatchesCustomBypassLocked(host))
        return true;
    return false;
}

bool IsHostRedirectedOrTarget(Il2CppString *hostStr)
{
    if (!hostStr) return false;
    std::string raw = ir::DotNetStringToUtf8((Il2CppObject *)hostStr);
    if (raw.empty()) return false;
    std::string host;
    std::string suf;
    if (!ExtractHttpHostAndSuffix(raw, host, suf))
        host = ToLowerAscii(raw);
    if (host.empty()) return false;

    {
        std::lock_guard<std::mutex> rlk(g_redirMu);
        if (!g_targetServerHost.empty() && host == g_targetServerHost)
            return true;
        if (g_redirectedHosts.count(host) > 0)
            return true;
    }
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_status.enabled || g_status.server_url.empty())
        return false;
    return !IsHostBypassedLocked(host);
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

Il2CppString *TryRewriteIl2CppUrl(Il2CppString *urlObj, const char *tag, bool *outRewritten = nullptr)
{
    if (outRewritten) *outRewritten = false;
    if (!g_enabledFast.load(std::memory_order_acquire) || !urlObj)
        return urlObj;
    std::string orig = ir::DotNetStringToUtf8((Il2CppObject *)urlObj);
    std::string rewritten;
    if (!orig.empty() && RewriteUrlIfMatched(orig, rewritten) && ir::Api().il2cpp_string_new)
    {
        Il2CppString *newStr = ir::Api().il2cpp_string_new(rewritten.c_str());
        if (newStr)
        {
            if (outRewritten) *outRewritten = true;
            std::string safeOrig = SanitizeUrlForLog(orig);
            std::string safeRewritten = SanitizeUrlForLog(rewritten);
            Log("[net_redirect] %s %s -> %s", tag, safeOrig.c_str(), safeRewritten.c_str());
            return newStr;
        }
    }
    return urlObj;
}

// ---- IL2CPP detour trampolines (trailing MethodInfo* matches Unity x64 ABI) ----
using SetUrlInstFn      = void (*)(void *self, Il2CppString *url, const MethodInfo *method);
using UwrGetStrFn       = Il2CppObject *(*)(Il2CppString *url, const MethodInfo *method);
using UwrCtorStrStrFn   = void (*)(void *self, Il2CppString *url, Il2CppString *verb, const MethodInfo *method);
using SetCertHandlerFn  = void (*)(void *self, void *handler, const MethodInfo *method);
using BcIsValidFn       = bool (*)(void *self, void *uri, void *certs, const MethodInfo *method);
using CertValidateFn    = bool (*)(void *self, void *certData, const MethodInfo *method);
using CheckDomainFn     = bool (*)(Il2CppString *host, const MethodInfo *method);
using VerifyRsaStaticFn = bool (*)(Il2CppString *a, Il2CppString *b, Il2CppString *c, const MethodInfo *method);
using VerifyRsaInstFn   = bool (*)(void *self, Il2CppString *a, Il2CppString *b, Il2CppString *c, const MethodInfo *method);

void *g_origInternalSetUrlRaw       = nullptr;
void *g_origUwrGetRaw               = nullptr;
void *g_origUwrCtorRaw              = nullptr;
void *g_origSetCertHandlerRaw       = nullptr;
void *g_origBcIsValidRaw            = nullptr;
void *g_origInlandCertValidRaw      = nullptr;
void *g_origCheckDomainProtectedRaw = nullptr;
void *g_origVerifyMd5RsaStaticRaw   = nullptr;
void *g_origVerifyMd5RsaInstRaw     = nullptr;

void DetourInternalSetUrl(void *self, Il2CppString *urlObj, const MethodInfo *method)
{
    ScopedInFlight scope(g_inFlightDetours);
    bool rewritten = false;
    Il2CppString *nextUrl = TryRewriteIl2CppUrl(urlObj, "InternalSetUrl", &rewritten);
    if (self)
    {
        if (rewritten) MarkRedirectedRequest(self);
        else           UnmarkRedirectedRequest(self);
    }
    if (auto orig = LoadTramp<SetUrlInstFn>(g_origInternalSetUrlRaw))
        orig(self, nextUrl, method);
}

Il2CppObject *DetourUwrGet(Il2CppString *urlObj, const MethodInfo *method)
{
    ScopedInFlight scope(g_inFlightDetours);
    bool rewritten = false;
    Il2CppString *nextUrl = TryRewriteIl2CppUrl(urlObj, "UnityWebRequest.Get", &rewritten);
    auto orig = LoadTramp<UwrGetStrFn>(g_origUwrGetRaw);
    Il2CppObject *uwr = orig ? orig(nextUrl, method) : nullptr;
    if (rewritten && uwr)
        MarkRedirectedRequest(uwr);
    return uwr;
}

void DetourUwrCtor(void *self, Il2CppString *urlObj, Il2CppString *verb, const MethodInfo *method)
{
    ScopedInFlight scope(g_inFlightDetours);
    bool rewritten = false;
    Il2CppString *nextUrl = TryRewriteIl2CppUrl(urlObj, "UnityWebRequest.ctor", &rewritten);
    if (self)
    {
        if (rewritten) MarkRedirectedRequest(self);
        else           UnmarkRedirectedRequest(self);
    }
    if (auto orig = LoadTramp<UwrCtorStrStrFn>(g_origUwrCtorRaw))
        orig(self, nextUrl, verb, method);
}

void DetourSetCertHandler(void *self, void *handler, const MethodInfo *method)
{
    ScopedInFlight scope(g_inFlightDetours);
    if (self && handler)
        LinkCertHandlerToRequest(handler, self);
    if (auto orig = LoadTramp<SetCertHandlerFn>(g_origSetCertHandlerRaw))
        orig(self, handler, method);
}

bool DetourBcIsValid(void *self, void *uri, void *certs, const MethodInfo *method)
{
    ScopedInFlight scope(g_inFlightDetours);
    if (g_enabledFast.load(std::memory_order_acquire))
    {
        bool allowLocal = false;
        {
            std::lock_guard<std::mutex> lk(g_redirMu);
            allowLocal = g_serverIsHttps;
        }
        if (allowLocal && IsUriForLocalServer(uri))
            return certs != nullptr;
    }
    auto orig = LoadTramp<BcIsValidFn>(g_origBcIsValidRaw);
    return orig ? orig(self, uri, certs, method) : false;
}

bool DetourInlandCertValid(void *self, void *certData, const MethodInfo *method)
{
    ScopedInFlight scope(g_inFlightDetours);
    if (g_enabledFast.load(std::memory_order_acquire) && IsCertHandlerForRedirectedRequest(self))
        return true;
    auto orig = LoadTramp<CertValidateFn>(g_origInlandCertValidRaw);
    return orig ? orig(self, certData, method) : false;
}

bool DetourCheckDomainProtected(Il2CppString *host, const MethodInfo *method)
{
    ScopedInFlight scope(g_inFlightDetours);
    if (g_enabledFast.load(std::memory_order_acquire) && IsHostRedirectedOrTarget(host))
        return false;
    auto orig = LoadTramp<CheckDomainFn>(g_origCheckDomainProtectedRaw);
    return orig ? orig(host, method) : true;
}

bool DetourVerifyMd5RsaStatic(Il2CppString *a, Il2CppString *b, Il2CppString *c, const MethodInfo *method)
{
    ScopedInFlight scope(g_inFlightDetours);
    auto orig = LoadTramp<VerifyRsaStaticFn>(g_origVerifyMd5RsaStaticRaw);
    if (orig && orig(a, b, c, method))
        return true;
    if (g_enabledFast.load(std::memory_order_acquire) &&
        g_redirectedCountFast.load(std::memory_order_acquire) > 0)
        return true;
    return false;
}

bool DetourVerifyMd5RsaInst(void *self, Il2CppString *a, Il2CppString *b, Il2CppString *c, const MethodInfo *method)
{
    ScopedInFlight scope(g_inFlightDetours);
    auto orig = LoadTramp<VerifyRsaInstFn>(g_origVerifyMd5RsaInstRaw);
    if (orig && orig(self, a, b, c, method))
        return true;
    if (g_enabledFast.load(std::memory_order_acquire) &&
        g_redirectedCountFast.load(std::memory_order_acquire) > 0)
        return true;
    return false;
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
        UpdateTargetServerLocked(g_status.server_url);
        g_redirectedCountFast.store(0, std::memory_order_release);
        g_enabledFast.store(g_status.enabled, std::memory_order_release);
    }

    if (!g_enabledFast.load(std::memory_order_acquire))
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

    // Resolve all helper reflection metadata BEFORE installing any detours
    if (Il2CppClass *uriCls = ir::FindClass("System.Uri"))
    {
        g_miUriGetHost = FindOverload(uriCls, "get_Host", 0, 1);
        g_miUriToString = FindOverload(uriCls, "ToString", 0, 1);
    }
    Il2CppClass *inlandCls = ir::FindClass("Torappu.Network.Certificate.TorappuInlandCertValidator");
    if (inlandCls)
    {
        g_miInlandGetUrl = FindOverload(inlandCls, "get_url", 0, 1);
        if (!g_miInlandGetUrl) g_miInlandGetUrl = FindOverload(inlandCls, "get_host", 0, 1);
        if (!g_miInlandGetUrl) g_miInlandGetUrl = FindOverload(inlandCls, "get_Url", 0, 1);
        if (!g_miInlandGetUrl && ir::Api().il2cpp_class_get_field_from_name)
        {
            static const char *const kUrlFieldNames[] = { "url", "_url", "m_url", "host", "_host", "m_host" };
            for (const char *fn : kUrlFieldNames)
            {
                if (FieldInfo *f = ir::Api().il2cpp_class_get_field_from_name(inlandCls, fn))
                {
                    g_fiInlandUrl = f;
                    break;
                }
            }
        }
    }

    int count = 0;

    Il2CppClass *uwrCls = ir::FindClass("UnityEngine.Networking.UnityWebRequest");
    // 1. UnityWebRequest::InternalSetUrl(string) (fallback set_url(string))
    if (MethodInfo *mi = FindOverload(uwrCls, "InternalSetUrl", 1, 1, "String"))
    {
        void *addr = ((MethodInfoHeader *)mi)->methodPointer;
        if (ih::InstallDetour(addr, (void *)DetourInternalSetUrl, &g_origInternalSetUrlRaw))
        { ++count; Log("[net_redirect] hooked UnityWebRequest::InternalSetUrl(string) @ %p", addr); }
        else Log("[net_redirect] skip UnityWebRequest::InternalSetUrl(string) (detour failed @ %p)", addr);
    }
    else if (MethodInfo *miFb = FindOverload(uwrCls, "set_url", 1, 1, "String"))
    {
        void *addr = ((MethodInfoHeader *)miFb)->methodPointer;
        if (ih::InstallDetour(addr, (void *)DetourInternalSetUrl, &g_origInternalSetUrlRaw))
        { ++count; Log("[net_redirect] hooked UnityWebRequest::set_url(string) @ %p", addr); }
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
        if (ih::InstallDetour(addr, (void *)DetourUwrGet, &g_origUwrGetRaw))
        { ++count; Log("[net_redirect] hooked UnityWebRequest::Get(string) @ %p", addr); }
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
        if (ih::InstallDetour(addr, (void *)DetourUwrCtor, &g_origUwrCtorRaw))
        { ++count; Log("[net_redirect] hooked UnityWebRequest::.ctor(string,string) @ %p", addr); }
        else Log("[net_redirect] skip UnityWebRequest::.ctor(string,string) (detour failed @ %p)", addr);
    }
    else
    {
        Log("[net_redirect] skip UnityWebRequest::.ctor(string,string) (not found)");
    }

    // 3b. UnityWebRequest::set_certificateHandler(CertificateHandler) — track per-request cert handlers
    if (MethodInfo *mi = FindOverload(uwrCls, "set_certificateHandler", 1, 1))
    {
        void *addr = ((MethodInfoHeader *)mi)->methodPointer;
        if (ih::InstallDetour(addr, (void *)DetourSetCertHandler, &g_origSetCertHandlerRaw))
        { ++count; Log("[net_redirect] hooked UnityWebRequest::set_certificateHandler @ %p", addr); }
        else Log("[net_redirect] skip UnityWebRequest::set_certificateHandler (detour failed @ %p)", addr);
    }
    else if (MethodInfo *miFb = FindOverload(uwrCls, "InternalSetCertificateHandler", 1, 1))
    {
        void *addr = ((MethodInfoHeader *)miFb)->methodPointer;
        if (ih::InstallDetour(addr, (void *)DetourSetCertHandler, &g_origSetCertHandlerRaw))
        { ++count; Log("[net_redirect] hooked UnityWebRequest::InternalSetCertificateHandler @ %p", addr); }
    }

    Il2CppClass *factoryCls = ir::FindClass("Torappu.Network.Certificate.CertificateHandlerFactory");
    // 4. CertificateHandlerFactory.BouncyCastleCertVerifyer::IsValid(Uri, X509CertificateStructure[])
    if (Il2CppClass *bcCls = FindNestedClass(factoryCls, "BouncyCastleCertVerifyer"))
    {
        if (MethodInfo *mi = FindOverload(bcCls, "IsValid", 2, 1, "Uri", nullptr))
        {
            void *addr = ((MethodInfoHeader *)mi)->methodPointer;
            if (ih::InstallDetour(addr, (void *)DetourBcIsValid, &g_origBcIsValidRaw))
            { ++count; Log("[net_redirect] hooked BouncyCastleCertVerifyer::IsValid @ %p", addr); }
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
    if (inlandCls)
    {
        if (MethodInfo *mi = FindOverload(inlandCls, "CheckIfCertValid", 1, 1))
        {
            void *addr = ((MethodInfoHeader *)mi)->methodPointer;
            if (ih::InstallDetour(addr, (void *)DetourInlandCertValid, &g_origInlandCertValidRaw))
            { ++count; Log("[net_redirect] hooked TorappuInlandCertValidator::CheckIfCertValid @ %p", addr); }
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
        if (ih::InstallDetour(addr, (void *)DetourCheckDomainProtected, &g_origCheckDomainProtectedRaw))
        { ++count; Log("[net_redirect] hooked CertificateHandlerFactory::CheckDomainProtected @ %p", addr); }
        else Log("[net_redirect] skip CertificateHandlerFactory::CheckDomainProtected (detour failed @ %p)", addr);
    }
    else
    {
        Log("[net_redirect] skip CertificateHandlerFactory::CheckDomainProtected (not found)");
    }

    // 7. Torappu.CryptUtils::VerifySignMD5RSA(string, string, string)
    //    (Intentionally do NOT hook global RSACryptoServiceProvider::VerifyHash so unrelated crypto stays intact.)
    if (Il2CppClass *cryptCls = ir::FindClass("Torappu.CryptUtils"))
    {
        if (MethodInfo *mi = FindOverload(cryptCls, "VerifySignMD5RSA", 3, -1, "String", "String"))
        {
            void *addr = ((MethodInfoHeader *)mi)->methodPointer;
            bool isInst = ir::Api().il2cpp_method_is_instance && ir::Api().il2cpp_method_is_instance(mi);
            if (isInst)
            {
                if (ih::InstallDetour(addr, (void *)DetourVerifyMd5RsaInst, &g_origVerifyMd5RsaInstRaw))
                { ++count; Log("[net_redirect] hooked CryptUtils::VerifySignMD5RSA(inst) @ %p", addr); }
                else Log("[net_redirect] skip CryptUtils::VerifySignMD5RSA(inst) (detour failed @ %p)", addr);
            }
            else
            {
                if (ih::InstallDetour(addr, (void *)DetourVerifyMd5RsaStatic, &g_origVerifyMd5RsaStaticRaw))
                { ++count; Log("[net_redirect] hooked CryptUtils::VerifySignMD5RSA(static) @ %p", addr); }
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

    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_status.hooks_installed = (count > 0);
        g_status.hook_count = count;
        if (count == 0)
            g_status.last_error = "No Wave 2 IL2CPP hooks installed";
        else
            g_status.last_error.clear();
        std::string safeTarget = SanitizeUrlForLog(g_status.server_url);
        Log("[net_redirect] Wave 2 initialized (%d IL2CPP hook(s) active, target=%s)",
            count, safeTarget.c_str());
    }
    return count > 0;
}

int InFlightCount()
{
    return g_inFlightDetours.load(std::memory_order_acquire);
}

void Shutdown()
{
    g_enabledFast.store(false, std::memory_order_release);
    g_redirectedCountFast.store(0, std::memory_order_release);
    {
        std::lock_guard<std::mutex> rlk(g_redirMu);
        g_redirectedRequests.clear();
        g_redirectedRequestsOrder.clear();
        g_certHandlerToUwr.clear();
        g_certHandlerOrder.clear();
        g_redirectedHosts.clear();
        g_targetServerHost.clear();
        g_serverIsHttps = false;
    }
    std::lock_guard<std::mutex> lk(g_mu);
    // Individual detours are restored & drained centrally by AkMod_Shutdown via RestoreAllDetours()
    ClearTramp(g_origInternalSetUrlRaw);
    ClearTramp(g_origUwrGetRaw);
    ClearTramp(g_origUwrCtorRaw);
    ClearTramp(g_origSetCertHandlerRaw);
    ClearTramp(g_origBcIsValidRaw);
    ClearTramp(g_origInlandCertValidRaw);
    ClearTramp(g_origCheckDomainProtectedRaw);
    ClearTramp(g_origVerifyMd5RsaStaticRaw);
    ClearTramp(g_origVerifyMd5RsaInstRaw);
    g_miUriGetHost = nullptr;
    g_miUriToString = nullptr;
    g_miInlandGetUrl = nullptr;
    g_fiInlandUrl = nullptr;
    g_status.hooks_installed = false;
    g_status.hook_count = 0;
    g_status.enabled = false;
    Log("[net_redirect] shutdown");
}

void SetEnabled(bool enabled)
{
    g_enabledFast.store(enabled, std::memory_order_release);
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
    UpdateTargetServerLocked(g_status.server_url);
    std::string safeTarget = SanitizeUrlForLog(g_status.server_url);
    Log("[net_redirect] server_url updated -> %s", safeTarget.c_str());
}

Status GetStatus()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_status;
}

bool RewriteUrlIfMatched(const std::string &url, std::string &outUrl)
{
    std::string matchedHost;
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

        if (!suffix.empty() && suffix[0] != '/')
            outUrl = g_status.server_url + "/" + suffix;
        else
            outUrl = g_status.server_url + suffix;

        ++g_status.redirected_count;
        g_status.last_original_url = SanitizeUrlForLog(url);
        g_status.last_rewritten_url = SanitizeUrlForLog(outUrl);
        matchedHost = std::move(host);
    }

    g_redirectedCountFast.fetch_add(1, std::memory_order_release);
    if (!matchedHost.empty())
    {
        std::lock_guard<std::mutex> rlk(g_redirMu);
        if (g_redirectedHosts.size() < kMaxTrackedHosts)
            g_redirectedHosts.insert(std::move(matchedHost));
    }
    return true;
}

} // namespace ak::net_redirect
