// qt_net_hook.cpp — Early Qt5Network.dll + libcurl.dll inline detour hooks (Wave 2)
// ============================================================================
// Verified MSVC x64 mangled symbols against Arknights PC v2.8.01 Qt5Network.dll
// & Qt5Core.dll, plus libcurl.dll curl_easy_setopt (used by U8SDK/hgdownloadsdk).
// Zero STL / zero exceptions to keep ak_bootstrap.dll completely standalone.
// ============================================================================
#include "qt_net_hook.h"
#include "boot_detour.h"

#include <windows.h>
#include <cctype>
#include <cstdint>
#include <cstdio>
#include <cstring>

extern void LogRaw(const char *fmt, ...);

namespace
{

SRWLOCK         g_cfgLock = SRWLOCK_INIT;
volatile LONG   g_enabled = 0;
volatile LONG   g_qtFound = 0;
volatile LONG   g_qtHooksInstalled = 0;
volatile LONG   g_curlFound = 0;
volatile LONG   g_curlHooksInstalled = 0;
volatile LONG   g_hookCount = 0;
volatile LONG64 g_redirectCount = 0;
volatile LONG64 g_bypassedCount = 0;
volatile LONG   g_redirectAsset = 0;
char            g_targetServer[256] = { 0 };
char            g_bypassHosts[512] = { 0 };
char            g_note[256] = "Wave 2 idle";
bool            g_qtTried = false;
bool            g_curlTried = false;

template <typename Fn>
inline Fn LoadOrig(void *const &slot)
{
    return reinterpret_cast<Fn>(
        InterlockedCompareExchangePointer(const_cast<PVOID volatile *>(&slot), nullptr, nullptr));
}

bool EndsWithIgnoreCase(const char *s, size_t len, const char *suffix)
{
    size_t slen = strlen(suffix);
    if (len < slen) return false;
    return _strnicmp(s + (len - slen), suffix, slen) == 0;
}

bool ContainsIgnoreCase(const char *hay, size_t hayLen, const char *needle)
{
    size_t nlen = strlen(needle);
    if (nlen == 0 || hayLen < nlen) return false;
    for (size_t i = 0; i + nlen <= hayLen; ++i)
    {
        if (_strnicmp(hay + i, needle, nlen) == 0)
            return true;
    }
    return false;
}

// N-P1-18: 日志脱敏，剥离 user:pass@、?query、#fragment，只保留 scheme://host[:port]/path
void SanitizeUrlForLog(const char *url, char *out, size_t outCap)
{
    if (!out || outCap == 0)
        return;
    out[0] = 0;
    if (!url || !url[0])
        return;

    size_t w = 0;
    auto pushChar = [&](char ch) {
        if (w + 1 < outCap)
            out[w++] = ch;
    };
    auto pushRange = [&](const char *beg, const char *end) {
        for (const char *p = beg; p < end && w + 1 < outCap; ++p)
            out[w++] = *p;
    };

    const char *schemeSep = strstr(url, "://");
    if (schemeSep)
    {
        const char *authStart = schemeSep + 3;
        pushRange(url, authStart);

        const char *authEnd = authStart;
        while (*authEnd && *authEnd != '/' && *authEnd != '?' && *authEnd != '#')
            ++authEnd;

        // 剥离 user:pass@（取 authority 内最后一个 '@' 之后作为 host[:port]）
        const char *hostStart = authStart;
        for (const char *q = authStart; q < authEnd; ++q)
        {
            if (*q == '@')
                hostStart = q + 1;
        }
        pushRange(hostStart, authEnd);

        // 仅保留路径部分，截断 ?query 和 #fragment
        if (*authEnd == '/')
        {
            const char *pathEnd = authEnd;
            while (*pathEnd && *pathEnd != '?' && *pathEnd != '#')
                ++pathEnd;
            pushRange(authEnd, pathEnd);
        }
    }
    else
    {
        for (const char *p = url; *p && *p != '?' && *p != '#'; ++p)
            pushChar(*p);
    }

    out[w] = 0;
}

// N-P1-19: 结构化拆分 HTTP/HTTPS URL 的 scheme、host、port 与 suffix（最早的 '/'、'?'、'#'）
bool ParseUrlEndpoint(const char *url, bool *outHttps, char *outHost, size_t outHostCap,
                      int *outPort, const char **outSuffix)
{
    if (!url || !outHost || outHostCap < 2)
        return false;

    bool isHttps = false;
    const char *authStart = nullptr;
    if (_strnicmp(url, "http://", 7) == 0)
    {
        isHttps = false;
        authStart = url + 7;
    }
    else if (_strnicmp(url, "https://", 8) == 0)
    {
        isHttps = true;
        authStart = url + 8;
    }
    else
    {
        return false;
    }

    const char *authEnd = authStart;
    while (*authEnd && *authEnd != '/' && *authEnd != '?' && *authEnd != '#')
        ++authEnd;
    if (authEnd <= authStart)
        return false;

    // 跳过可选 userinfo@
    const char *hostStart = authStart;
    for (const char *q = authStart; q < authEnd; ++q)
    {
        if (*q == '@')
            hostStart = q + 1;
    }
    if (hostStart >= authEnd)
        return false;

    const char *hostEnd = authEnd;
    const char *portStart = nullptr;
    if (hostStart[0] == '[')
    {
        const char *rb = (const char *)memchr(hostStart, ']', (size_t)(authEnd - hostStart));
        if (!rb)
            return false;
        hostEnd = rb + 1;
        if (hostEnd < authEnd)
        {
            if (*hostEnd != ':')
                return false;
            portStart = hostEnd + 1;
        }
    }
    else
    {
        const char *colon = (const char *)memchr(hostStart, ':', (size_t)(authEnd - hostStart));
        if (colon)
        {
            hostEnd = colon;
            portStart = colon + 1;
        }
    }

    size_t hostLen = (size_t)(hostEnd - hostStart);
    if (hostLen == 0 || hostLen >= outHostCap)
        return false;

    for (size_t i = 0; i < hostLen; ++i)
        outHost[i] = (char)tolower((unsigned char)hostStart[i]);
    outHost[hostLen] = 0;

    int port = isHttps ? 443 : 80;
    if (portStart && portStart < authEnd)
    {
        int parsed = 0;
        for (const char *p = portStart; p < authEnd; ++p)
        {
            if (*p < '0' || *p > '9')
                return false;
            parsed = parsed * 10 + (*p - '0');
            if (parsed > 65535)
                return false;
        }
        if (parsed <= 0)
            return false;
        port = parsed;
    }

    if (outHttps) *outHttps = isHttps;
    if (outPort) *outPort = port;
    if (outSuffix) *outSuffix = authEnd;
    return true;
}

bool IsUrlMatchingEndpoint(const char *url, const char *targetServer)
{
    bool uHttps = false, tHttps = false;
    char uHost[128] = {}, tHost[128] = {};
    int uPort = 0, tPort = 0;
    if (!ParseUrlEndpoint(url, &uHttps, uHost, sizeof(uHost), &uPort, nullptr))
        return false;
    if (!ParseUrlEndpoint(targetServer, &tHttps, tHost, sizeof(tHost), &tPort, nullptr))
        return false;
    return uHttps == tHttps && uPort == tPort && strcmp(uHost, tHost) == 0;
}

struct NetCfgSnapshot {
    char targetServer[256];
    char bypassHosts[512];
    int  redirectAsset;
};

void SnapshotConfig(NetCfgSnapshot *snap)
{
    memset(snap, 0, sizeof(*snap));
    AcquireSRWLockShared(&g_cfgLock);
    strncpy(snap->targetServer, g_targetServer, sizeof(snap->targetServer) - 1);
    strncpy(snap->bypassHosts, g_bypassHosts, sizeof(snap->bypassHosts) - 1);
    snap->redirectAsset = (int)InterlockedCompareExchange(&g_redirectAsset, 0, 0);
    ReleaseSRWLockShared(&g_cfgLock);
}

bool IsHostInCustomBypass(const char *bypassList, const char *host, size_t hostLen)
{
    const char *p = bypassList;
    while (*p)
    {
        while (*p == ' ' || *p == '\t' || *p == ',') ++p;
        if (!*p) break;
        const char *start = p;
        while (*p && *p != ',') ++p;
        const char *end = p;
        while (end > start && (end[-1] == ' ' || end[-1] == '\t')) --end;
        size_t tokLen = (size_t)(end - start);
        if (tokLen == 0) continue;
        if (start[0] == '.')
        {
            if (hostLen >= tokLen && _strnicmp(host + (hostLen - tokLen), start, tokLen) == 0)
                return true;
        }
        else
        {
            if (hostLen == tokLen && _strnicmp(host, start, tokLen) == 0)
                return true;
        }
    }
    return false;
}

bool IsStaticAssetBypass(int redirectAsset, const char *host, size_t hostLen, const char *suffix)
{
    if (redirectAsset != 0)
        return false;

    bool isAssetHost =
        strcmp(host, "ak.hycdn.cn") == 0 ||
        EndsWithIgnoreCase(host, hostLen, ".hycdn.cn") ||
        strcmp(host, "ak-fs.hypergryph.com") == 0 ||
        EndsWithIgnoreCase(host, hostLen, ".hdslb.com");
    if (!isAssetHost || !suffix || suffix[0] != '/')
        return false;

    const char *pathEnd = suffix;
    while (*pathEnd && *pathEnd != '?' && *pathEnd != '#')
        ++pathEnd;
    size_t pathLen = (size_t)(pathEnd - suffix);
    if (ContainsIgnoreCase(suffix, pathLen, "/assetbundle/"))
        return true;

    static const char *const kExts[] = {
        ".ab", ".dat", ".zip", ".mp4", ".usm", ".wem", ".pck", ".png", ".jpg"
    };
    for (size_t i = 0; i < sizeof(kExts) / sizeof(kExts[0]); ++i)
    {
        if (EndsWithIgnoreCase(suffix, pathLen, kExts[i]))
            return true;
    }
    return false;
}

bool RewriteUrl(const char *url, char *out, size_t outCap, char *outTargetHost = nullptr, size_t outTargetHostCap = 0)
{
    if (!url || !out || outCap == 0)
        return false;

    NetCfgSnapshot cfg;
    SnapshotConfig(&cfg);
    if (!cfg.targetServer[0])
        return false;

    bool uHttps = false;
    char host[128] = {};
    int uPort = 0;
    const char *suffix = nullptr;
    if (!ParseUrlEndpoint(url, &uHttps, host, sizeof(host), &uPort, &suffix))
        return false;

    size_t hostLen = strlen(host);

    // Never redirect loopback traffic
    if (strcmp(host, "127.0.0.1") == 0 ||
        strcmp(host, "localhost") == 0 ||
        strcmp(host, "::1") == 0 ||
        strcmp(host, "[::1]") == 0 ||
        strcmp(host, "0.0.0.0") == 0)
    {
        return false;
    }

    // Never re-rewrite traffic already targeting the configured server (including LAN IPs)
    bool tHttps = false;
    char tHost[128] = {};
    int tPort = 0;
    if (ParseUrlEndpoint(cfg.targetServer, &tHttps, tHost, sizeof(tHost), &tPort, nullptr))
    {
        if (uHttps == tHttps && uPort == tPort && strcmp(host, tHost) == 0)
            return false;
        if (outTargetHost && outTargetHostCap > 0)
        {
            strncpy(outTargetHost, tHost, outTargetHostCap - 1);
            outTargetHost[outTargetHostCap - 1] = 0;
        }
    }

    // Bypass AntiCheatExpert, crash/telemetry, custom bypass hosts, and static asset CDNs
    if (strcmp(host, "anticheatexpert.com") == 0 ||
        EndsWithIgnoreCase(host, hostLen, ".anticheatexpert.com") ||
        EndsWithIgnoreCase(host, hostLen, ".ace.qq.com") ||
        ContainsIgnoreCase(host, hostLen, "crashsight") ||
        strcmp(host, "bugly.qq.com") == 0 ||
        EndsWithIgnoreCase(host, hostLen, ".bugly.qq.com") ||
        IsHostInCustomBypass(cfg.bypassHosts, host, hostLen) ||
        IsStaticAssetBypass(cfg.redirectAsset, host, hostLen, suffix))
    {
        InterlockedIncrement64(&g_bypassedCount);
        return false;
    }

    size_t baseLen = strlen(cfg.targetServer);
    while (baseLen > 0 && cfg.targetServer[baseLen - 1] == '/')
        --baseLen;
    size_t suffixLen = strlen(suffix);
    bool needSlash = (suffix[0] == '?' || suffix[0] == '#');
    size_t totalLen = baseLen + (needSlash ? 1 : 0) + suffixLen;
    if (totalLen + 1 > outCap)
        return false;

    memcpy(out, cfg.targetServer, baseLen);
    size_t pos = baseLen;
    if (needSlash)
        out[pos++] = '/';
    memcpy(out + pos, suffix, suffixLen + 1);
    return true;
}

void UpdateNote()
{
    int enabled = (int)InterlockedCompareExchange(&g_enabled, 0, 0);
    int totalHooks = (int)InterlockedCompareExchange(&g_hookCount, 0, 0);
    int qtOk = (int)InterlockedCompareExchange(&g_qtHooksInstalled, 0, 0);
    int curlOk = (int)InterlockedCompareExchange(&g_curlHooksInstalled, 0, 0);
    long long hits = (long long)InterlockedCompareExchange64(&g_redirectCount, 0, 0);
    long long bypassed = (long long)InterlockedCompareExchange64(&g_bypassedCount, 0, 0);
    char buf[256];
    if (!enabled)
    {
        _snprintf_s(buf, sizeof(buf), _TRUNCATE,
                    "Disabled by ak_native.ini (hooks=%d, redirected=%lld, bypassed=%lld)",
                    totalHooks, hits, bypassed);
    }
    else
    {
        _snprintf_s(buf, sizeof(buf), _TRUNCATE,
                    "hooks=%d (qt5=%s, libcurl=%s) redirected=%lld bypassed=%lld",
                    totalHooks, qtOk ? "active" : "wait", curlOk ? "active" : "wait", hits, bypassed);
    }
    AcquireSRWLockExclusive(&g_cfgLock);
    strncpy(g_note, buf, sizeof(g_note) - 1);
    g_note[sizeof(g_note) - 1] = 0;
    ReleaseSRWLockExclusive(&g_cfgLock);
}

// ============================================================================
// Group A: Qt5Network.dll + Qt5Core.dll exports & detours
// ============================================================================
using QUrlToStringFn     = void *(*)(const void *qurlThis, void *sretQString, unsigned int flags);
using QStringToUtf8Fn    = void *(*)(const void *qstrThis, void *sretQByteArray);
using QByteArrayDataFn   = const char *(*)(const void *qbaThis);
using QStringFromUtf8Fn  = void *(*)(void *sretQString, const char *data, int size);
using QUrlCtorQStrFn     = void *(*)(void *qurlThis, const void *qstrRef, int parsingMode);
using QVoidDtorFn        = void (*)(void *self);
using QNetReqCopyCtorFn  = void *(*)(void *reqThis, const void *otherReq);
using QNetReqGetUrlFn    = void *(*)(const void *reqThis, void *sretQUrl);
using QNetReqSetUrlFn    = void (*)(void *reqThis, const void *qurlRef);
using QNetReqGetSslFn    = void *(*)(const void *reqThis, void *sretSslCfg);
using QNetReqSetSslFn    = void (*)(void *reqThis, const void *sslCfgRef);
using QNamCreateReqFn    = void *(*)(void *namThis, int op, const void *reqRef, void *ioDev);
using QSslSetVerifyFn    = void (*)(void *sslCfgThis, int peerVerifyMode);

QUrlToStringFn    g_qurlToString = nullptr;
QStringToUtf8Fn   g_qstrToUtf8 = nullptr;
QByteArrayDataFn  g_qbaConstData = nullptr;
QStringFromUtf8Fn g_qstrFromUtf8 = nullptr;
QUrlCtorQStrFn    g_qurlCtor = nullptr;
QVoidDtorFn       g_qurlDtor = nullptr;
QVoidDtorFn       g_qstrDtor = nullptr;
QVoidDtorFn       g_qbaDtor = nullptr;
QNetReqCopyCtorFn g_reqCopyCtor = nullptr;
QVoidDtorFn       g_reqDtor = nullptr;
QNetReqGetUrlFn   g_reqGetUrl = nullptr;
QNetReqGetSslFn   g_reqGetSslCfg = nullptr;
QNetReqSetSslFn   g_reqSetSslCfg = nullptr;
QSslSetVerifyFn   g_sslSetVerify = nullptr;
QVoidDtorFn       g_sslCfgDtor = nullptr;

// N-P1-3: 统一以 void* 保存原函数跳板指针，由 BootDetour_Install 在改写目标字节前原子发布。
void *g_origQUrlCtorRaw = nullptr;
void *g_origSetUrlRaw = nullptr;
void *g_origCreateReqRaw = nullptr;

bool ExtractQStringUtf8(const void *qstr, char *out, size_t outCap)
{
    if (!qstr || !out || outCap == 0 || !g_qstrToUtf8 || !g_qbaConstData || !g_qbaDtor)
        return false;

    alignas(16) uint8_t qba[64] = {};
    g_qstrToUtf8(qstr, qba);
    const char *utf8 = g_qbaConstData(qba);
    bool ok = false;
    if (utf8 && utf8[0])
    {
        size_t n = strlen(utf8);
        if (n < outCap)
        {
            memcpy(out, utf8, n + 1);
            ok = true;
        }
    }
    g_qbaDtor(qba);
    return ok;
}

bool ExtractQUrlUtf8(const void *qurl, char *out, size_t outCap)
{
    if (!qurl || !out || outCap == 0 || !g_qurlToString || !g_qstrToUtf8 || !g_qbaConstData ||
        !g_qstrDtor || !g_qbaDtor)
        return false;

    alignas(16) uint8_t qstr[64] = {};
    g_qurlToString(qurl, qstr, 0);
    bool ok = ExtractQStringUtf8(qstr, out, outCap);
    g_qstrDtor(qstr);
    return ok;
}

bool TryRewriteQUrlToBuffer(const void *srcUrl, void *dstQUrlBuf, char *rewrittenBuf, size_t rewrittenCap,
                            char *origOutBuf = nullptr, size_t origOutCap = 0)
{
    char origBuf[2048];
    if (!ExtractQUrlUtf8(srcUrl, origBuf, sizeof(origBuf)))
        return false;
    if (origOutBuf && origOutCap > 0)
    {
        strncpy(origOutBuf, origBuf, origOutCap - 1);
        origOutBuf[origOutCap - 1] = 0;
    }
    if (!RewriteUrl(origBuf, rewrittenBuf, rewrittenCap))
        return false;

    alignas(16) uint8_t qstr[64] = {};
    g_qstrFromUtf8(qstr, rewrittenBuf, (int)strlen(rewrittenBuf));
    QUrlCtorQStrFn origCtor = LoadOrig<QUrlCtorQStrFn>(g_origQUrlCtorRaw);
    (origCtor ? origCtor : g_qurlCtor)(dstQUrlBuf, qstr, 0 /* TolerantMode */);
    g_qstrDtor(qstr);
    return true;
}

// N-P1-9: 仅对定向到本机 HTTPS 目标服务器的单个 QNetworkRequest 副本放宽 TLS 校验，
// 绝不全局破坏非重定向/豁免主机的证书校验。
void ApplyLocalHttpsVerifyNoneIfNeeded(void *reqCopy)
{
    if (!reqCopy || !g_reqGetSslCfg || !g_reqSetSslCfg || !g_sslSetVerify || !g_sslCfgDtor)
        return;
    alignas(16) uint8_t sslCfg[64] = {};
    g_reqGetSslCfg(reqCopy, sslCfg);
    g_sslSetVerify(sslCfg, 0 /* QSslSocket::VerifyNone */);
    g_reqSetSslCfg(reqCopy, sslCfg);
    g_sslCfgDtor(sslCfg);
}

void *DetourQUrlCtor(void *qurlThis, const void *qstrRef, int parsingMode)
{
    QUrlCtorQStrFn origCtor = LoadOrig<QUrlCtorQStrFn>(g_origQUrlCtorRaw);
    if (!origCtor)
        return qurlThis;

    if (InterlockedCompareExchange(&g_enabled, 0, 0) && qstrRef && g_qstrToUtf8 && g_qbaConstData &&
        g_qbaDtor && g_qstrFromUtf8 && g_qstrDtor)
    {
        char origBuf[2048];
        char rewritten[2048];
        if (ExtractQStringUtf8(qstrRef, origBuf, sizeof(origBuf)) &&
            RewriteUrl(origBuf, rewritten, sizeof(rewritten)))
        {
            alignas(16) uint8_t newQStr[64] = {};
            g_qstrFromUtf8(newQStr, rewritten, (int)strlen(rewritten));
            void *ret = origCtor(qurlThis, newQStr, parsingMode);
            g_qstrDtor(newQStr);
            InterlockedIncrement64(&g_redirectCount);
            UpdateNote();
            char origSan[512], rewSan[512];
            SanitizeUrlForLog(origBuf, origSan, sizeof(origSan));
            SanitizeUrlForLog(rewritten, rewSan, sizeof(rewSan));
            LogRaw("[qt_net] QUrl::QUrl %s -> %s", origSan, rewSan);
            return ret;
        }
    }
    return origCtor(qurlThis, qstrRef, parsingMode);
}

void DetourQNetReqSetUrl(void *reqThis, const void *qurlRef)
{
    QNetReqSetUrlFn origSetUrl = LoadOrig<QNetReqSetUrlFn>(g_origSetUrlRaw);
    if (!origSetUrl)
        return;

    if (InterlockedCompareExchange(&g_enabled, 0, 0) && qurlRef && g_qstrFromUtf8 && g_qurlCtor && g_qurlDtor && g_qstrDtor)
    {
        alignas(16) uint8_t newUrl[64] = {};
        char rewritten[2048];
        if (TryRewriteQUrlToBuffer(qurlRef, newUrl, rewritten, sizeof(rewritten)))
        {
            InterlockedIncrement64(&g_redirectCount);
            UpdateNote();
            char rewSan[512];
            SanitizeUrlForLog(rewritten, rewSan, sizeof(rewSan));
            LogRaw("[qt_net] setUrl redirected -> %s", rewSan);
            origSetUrl(reqThis, newUrl);
            g_qurlDtor(newUrl);
            return;
        }
    }
    origSetUrl(reqThis, qurlRef);
}

void *DetourQNamCreateRequest(void *namThis, int op, const void *reqRef, void *ioDev)
{
    QNamCreateReqFn origCreateReq = LoadOrig<QNamCreateReqFn>(g_origCreateReqRaw);
    if (!origCreateReq)
        return nullptr;

    QNetReqSetUrlFn origSetUrl = LoadOrig<QNetReqSetUrlFn>(g_origSetUrlRaw);
    if (InterlockedCompareExchange(&g_enabled, 0, 0) && reqRef && g_reqGetUrl && g_reqCopyCtor && g_reqDtor &&
        origSetUrl && g_qstrFromUtf8 && g_qurlCtor && g_qurlDtor && g_qstrDtor)
    {
        alignas(16) uint8_t oldUrl[64] = {};
        g_reqGetUrl(reqRef, oldUrl);
        alignas(16) uint8_t newUrl[64] = {};
        char origUrlBuf[2048] = {};
        char rewritten[2048] = {};
        bool changed = TryRewriteQUrlToBuffer(oldUrl, newUrl, rewritten, sizeof(rewritten),
                                              origUrlBuf, sizeof(origUrlBuf));
        g_qurlDtor(oldUrl);

        NetCfgSnapshot cfg;
        SnapshotConfig(&cfg);
        const bool targetIsHttps = (_strnicmp(cfg.targetServer, "https://", 8) == 0);
        const bool alreadyTargetingLocal = !changed && origUrlBuf[0] &&
                                           IsUrlMatchingEndpoint(origUrlBuf, cfg.targetServer);

        if (changed)
        {
            alignas(16) uint8_t reqCopy[64] = {};
            g_reqCopyCtor(reqCopy, reqRef);
            origSetUrl(reqCopy, newUrl);
            g_qurlDtor(newUrl);
            if (targetIsHttps)
                ApplyLocalHttpsVerifyNoneIfNeeded(reqCopy);
            InterlockedIncrement64(&g_redirectCount);
            UpdateNote();
            char rewSan[512];
            SanitizeUrlForLog(rewritten, rewSan, sizeof(rewSan));
            LogRaw("[qt_net] createRequest redirected -> %s", rewSan);
            void *reply = origCreateReq(namThis, op, reqCopy, ioDev);
            g_reqDtor(reqCopy);
            return reply;
        }
        if (alreadyTargetingLocal && targetIsHttps &&
            g_reqGetSslCfg && g_reqSetSslCfg && g_sslSetVerify && g_sslCfgDtor)
        {
            // URL 已在 QUrl::QUrl/setUrl 阶段改写为本地 HTTPS 服务，仅对此请求副本禁用证书校验
            alignas(16) uint8_t reqCopy[64] = {};
            g_reqCopyCtor(reqCopy, reqRef);
            ApplyLocalHttpsVerifyNoneIfNeeded(reqCopy);
            void *reply = origCreateReq(namThis, op, reqCopy, ioDev);
            g_reqDtor(reqCopy);
            return reply;
        }
    }
    return origCreateReq(namThis, op, reqRef, ioDev);
}

void TryAttachQt5()
{
    if (!InterlockedCompareExchange(&g_enabled, 0, 0) ||
        InterlockedCompareExchange(&g_qtHooksInstalled, 0, 0) || g_qtTried)
        return;

    HMODULE hQt5Net = GetModuleHandleW(L"Qt5Network.dll");
    HMODULE hQt5Core = GetModuleHandleW(L"Qt5Core.dll");
    if (!hQt5Net || !hQt5Core)
        return;

    if (InterlockedExchange(&g_qtFound, 1) == 0)
        LogRaw("[qt_net] Qt5Network.dll @ %p, Qt5Core.dll @ %p", (void *)hQt5Net, (void *)hQt5Core);

    g_qtTried = true;

    g_qurlToString = (QUrlToStringFn)GetProcAddress(
        hQt5Core, "?toString@QUrl@@QEBA?AVQString@@V?$QUrlTwoFlags@W4UrlFormattingOption@QUrl@@W4ComponentFormattingOption@2@@@@Z");
    g_qstrToUtf8 = (QStringToUtf8Fn)GetProcAddress(hQt5Core, "?toUtf8@QString@@QEGBA?AVQByteArray@@XZ");
    if (!g_qstrToUtf8)
        g_qstrToUtf8 = (QStringToUtf8Fn)GetProcAddress(hQt5Core, "?toUtf8@QString@@QEBA?AVQByteArray@@XZ");
    g_qbaConstData = (QByteArrayDataFn)GetProcAddress(hQt5Core, "?constData@QByteArray@@QEBAPEBDXZ");
    g_qstrFromUtf8 = (QStringFromUtf8Fn)GetProcAddress(hQt5Core, "?fromUtf8@QString@@SA?AV1@PEBDH@Z");
    g_qurlCtor = (QUrlCtorQStrFn)GetProcAddress(hQt5Core, "??0QUrl@@QEAA@AEBVQString@@W4ParsingMode@0@@Z");
    g_qurlDtor = (QVoidDtorFn)GetProcAddress(hQt5Core, "??1QUrl@@QEAA@XZ");
    g_qstrDtor = (QVoidDtorFn)GetProcAddress(hQt5Core, "??1QString@@QEAA@XZ");
    g_qbaDtor = (QVoidDtorFn)GetProcAddress(hQt5Core, "??1QByteArray@@QEAA@XZ");

    g_reqCopyCtor = (QNetReqCopyCtorFn)GetProcAddress(hQt5Net, "??0QNetworkRequest@@QEAA@AEBV0@@Z");
    g_reqDtor = (QVoidDtorFn)GetProcAddress(hQt5Net, "??1QNetworkRequest@@QEAA@XZ");
    g_reqGetUrl = (QNetReqGetUrlFn)GetProcAddress(hQt5Net, "?url@QNetworkRequest@@QEBA?AVQUrl@@XZ");
    g_reqGetSslCfg = (QNetReqGetSslFn)GetProcAddress(hQt5Net, "?sslConfiguration@QNetworkRequest@@QEBA?AVQSslConfiguration@@XZ");
    g_reqSetSslCfg = (QNetReqSetSslFn)GetProcAddress(hQt5Net, "?setSslConfiguration@QNetworkRequest@@QEAAXAEBVQSslConfiguration@@@Z");
    g_sslSetVerify = (QSslSetVerifyFn)GetProcAddress(hQt5Net, "?setPeerVerifyMode@QSslConfiguration@@QEAAXW4PeerVerifyMode@QSslSocket@@@Z");
    g_sslCfgDtor = (QVoidDtorFn)GetProcAddress(hQt5Net, "??1QSslConfiguration@@QEAA@XZ");

    if (!g_qurlToString || !g_qstrToUtf8 || !g_qbaConstData || !g_qstrFromUtf8 ||
        !g_qurlCtor || !g_qurlDtor || !g_qstrDtor || !g_qbaDtor)
    {
        LogRaw("[qt_net] WARN: missing required Qt5Core exports; skipping Qt5 hooks");
        UpdateNote();
        return;
    }

    int installed = 0;
    if (g_qurlCtor && BootDetour_Install((void *)g_qurlCtor, (void *)DetourQUrlCtor, &g_origQUrlCtorRaw))
    {
        ++installed;
        InterlockedIncrement(&g_hookCount);
        LogRaw("[qt_net] hooked Qt5Core!QUrl::QUrl @ %p", (void *)g_qurlCtor);
    }

    void *fnSetUrl = (void *)GetProcAddress(hQt5Net, "?setUrl@QNetworkRequest@@QEAAXAEBVQUrl@@@Z");
    if (fnSetUrl && BootDetour_Install(fnSetUrl, (void *)DetourQNetReqSetUrl, &g_origSetUrlRaw))
    {
        ++installed;
        InterlockedIncrement(&g_hookCount);
    }

    void *fnCreateReq = (void *)GetProcAddress(
        hQt5Net, "?createRequest@QNetworkAccessManager@@MEAAPEAVQNetworkReply@@W4Operation@1@AEBVQNetworkRequest@@PEAVQIODevice@@@Z");
    if (fnCreateReq && g_reqCopyCtor && g_reqDtor && g_reqGetUrl && LoadOrig<QNetReqSetUrlFn>(g_origSetUrlRaw))
    {
        if (BootDetour_Install(fnCreateReq, (void *)DetourQNamCreateRequest, &g_origCreateReqRaw))
        {
            ++installed;
            InterlockedIncrement(&g_hookCount);
        }
    }

    if (installed > 0)
    {
        InterlockedExchange(&g_qtHooksInstalled, 1);
        NetCfgSnapshot cfg;
        SnapshotConfig(&cfg);
        char targetSan[256];
        SanitizeUrlForLog(cfg.targetServer, targetSan, sizeof(targetSan));
        LogRaw("[qt_net] installed %d Qt5Network inline detour(s) (target=%s, per-request SSL=%s)",
               installed, targetSan,
               (g_reqGetSslCfg && g_reqSetSslCfg && g_sslSetVerify && g_sslCfgDtor) ? "ready" : "unavailable");
    }
    UpdateNote();
}

// ============================================================================
// Group B: libcurl.dll curl_easy_setopt detour (U8SDK.dll / hgdownloadsdk.dll)
// ============================================================================
constexpr int kCurlOptUrl = 10002;
constexpr int kCurlOptNoProxy = 10177;
constexpr int kCurlOptSslVerifyPeer = 64;
constexpr int kCurlOptSslVerifyHost = 81;

using CurlEasySetOptFn  = int (*)(void *curl, int option, uintptr_t arg);
using CurlEasyVoidFn    = void (*)(void *curl);

void *g_origCurlSetOptRaw = nullptr;
void *g_origCurlCleanupRaw = nullptr;
void *g_origCurlResetRaw = nullptr;

// N-P1-9: 按 CURL* 句柄跟踪重定向状态，仅在句柄实际重定向到本机服务器时关闭 TLS 校验，
// 当同一句柄后续请求非重定向/豁免 URL（或禁用重定向）时恢复原始/默认校验选项。
constexpr int kMaxTrackedCurlHandles = 256;
struct CurlHandleState {
    void     *handle;
    bool      used;
    bool      redirected;
    bool      hasSavedPeer;
    bool      hasSavedHost;
    uintptr_t savedPeer;
    uintptr_t savedHost;
    ULONGLONG lastTouch;
};

SRWLOCK         g_curlLock = SRWLOCK_INIT;
CurlHandleState g_curlStates[kMaxTrackedCurlHandles] = {};

CurlHandleState *FindOrAllocCurlStateLocked(void *curl, bool create)
{
    if (!curl) return nullptr;
    int freeIdx = -1;
    int oldestIdx = 0;
    ULONGLONG oldestTick = (ULONGLONG)-1;
    for (int i = 0; i < kMaxTrackedCurlHandles; ++i)
    {
        if (g_curlStates[i].used && g_curlStates[i].handle == curl)
            return &g_curlStates[i];
        if (!g_curlStates[i].used && freeIdx < 0)
            freeIdx = i;
        if (g_curlStates[i].used && g_curlStates[i].lastTouch < oldestTick)
        {
            oldestTick = g_curlStates[i].lastTouch;
            oldestIdx = i;
        }
    }
    if (!create) return nullptr;
    int slot = (freeIdx >= 0) ? freeIdx : oldestIdx;
    memset(&g_curlStates[slot], 0, sizeof(g_curlStates[slot]));
    g_curlStates[slot].handle = curl;
    g_curlStates[slot].used = true;
    g_curlStates[slot].savedPeer = 1;
    g_curlStates[slot].savedHost = 2;
    g_curlStates[slot].lastTouch = GetTickCount64();
    return &g_curlStates[slot];
}

void EraseCurlState(void *curl)
{
    if (!curl) return;
    AcquireSRWLockExclusive(&g_curlLock);
    for (int i = 0; i < kMaxTrackedCurlHandles; ++i)
    {
        if (g_curlStates[i].used && g_curlStates[i].handle == curl)
        {
            memset(&g_curlStates[i], 0, sizeof(g_curlStates[i]));
            break;
        }
    }
    ReleaseSRWLockExclusive(&g_curlLock);
}

void ClearAllCurlStates()
{
    AcquireSRWLockExclusive(&g_curlLock);
    memset(g_curlStates, 0, sizeof(g_curlStates));
    ReleaseSRWLockExclusive(&g_curlLock);
}

void DetourCurlEasyCleanup(void *curl)
{
    EraseCurlState(curl);
    CurlEasyVoidFn orig = LoadOrig<CurlEasyVoidFn>(g_origCurlCleanupRaw);
    if (orig) orig(curl);
}

void DetourCurlEasyReset(void *curl)
{
    EraseCurlState(curl);
    CurlEasyVoidFn orig = LoadOrig<CurlEasyVoidFn>(g_origCurlResetRaw);
    if (orig) orig(curl);
}

int DetourCurlEasySetOpt(void *curl, int option, uintptr_t arg)
{
    CurlEasySetOptFn origSetOpt = LoadOrig<CurlEasySetOptFn>(g_origCurlSetOptRaw);
    if (!origSetOpt)
        return 0;

    const bool enabled = (InterlockedCompareExchange(&g_enabled, 0, 0) != 0);

    if (option == kCurlOptUrl)
    {
        if (enabled && arg != 0)
        {
            const char *url = (const char *)arg;
            char rewritten[2048];
            char targetHost[128] = {};
            if (RewriteUrl(url, rewritten, sizeof(rewritten), targetHost, sizeof(targetHost)))
            {
                AcquireSRWLockExclusive(&g_curlLock);
                CurlHandleState *st = FindOrAllocCurlStateLocked(curl, true);
                if (st)
                {
                    st->redirected = true;
                    st->lastTouch = GetTickCount64();
                }
                ReleaseSRWLockExclusive(&g_curlLock);

                InterlockedIncrement64(&g_redirectCount);
                UpdateNote();
                char urlSan[512], rewSan[512];
                SanitizeUrlForLog(url, urlSan, sizeof(urlSan));
                SanitizeUrlForLog(rewritten, rewSan, sizeof(rewSan));
                LogRaw("[libcurl] CURLOPT_URL %s -> %s", urlSan, rewSan);

                int rc = origSetOpt(curl, kCurlOptUrl, (uintptr_t)rewritten);
                char noProxy[256];
                if (targetHost[0] && strcmp(targetHost, "127.0.0.1") != 0 && strcmp(targetHost, "localhost") != 0)
                    _snprintf_s(noProxy, sizeof(noProxy), _TRUNCATE, "127.0.0.1,localhost,%s", targetHost);
                else
                    _snprintf_s(noProxy, sizeof(noProxy), _TRUNCATE, "127.0.0.1,localhost");
                origSetOpt(curl, kCurlOptNoProxy, (uintptr_t)noProxy);
                origSetOpt(curl, kCurlOptSslVerifyPeer, 0);
                origSetOpt(curl, kCurlOptSslVerifyHost, 0);
                return rc;
            }
        }

        // 未重定向（豁免主机、非目标请求或重定向已关闭）：
        // 若该句柄此前被我们重定向过，必须立即恢复其 SSL 证书校验与代理设置。
        bool wasRedirected = false;
        uintptr_t restorePeer = 1;
        uintptr_t restoreHost = 2;
        AcquireSRWLockExclusive(&g_curlLock);
        CurlHandleState *st = FindOrAllocCurlStateLocked(curl, false);
        if (st && st->redirected)
        {
            wasRedirected = true;
            restorePeer = st->hasSavedPeer ? st->savedPeer : 1;
            restoreHost = st->hasSavedHost ? st->savedHost : 2;
            st->redirected = false;
            st->lastTouch = GetTickCount64();
        }
        ReleaseSRWLockExclusive(&g_curlLock);

        if (wasRedirected)
        {
            origSetOpt(curl, kCurlOptSslVerifyPeer, restorePeer);
            origSetOpt(curl, kCurlOptSslVerifyHost, restoreHost);
            origSetOpt(curl, kCurlOptNoProxy, 0);
        }
        return origSetOpt(curl, option, arg);
    }

    if (option == kCurlOptSslVerifyPeer || option == kCurlOptSslVerifyHost)
    {
        bool isRedirected = false;
        AcquireSRWLockExclusive(&g_curlLock);
        CurlHandleState *st = FindOrAllocCurlStateLocked(curl, true);
        if (st)
        {
            if (option == kCurlOptSslVerifyPeer)
            {
                st->hasSavedPeer = true;
                st->savedPeer = arg;
            }
            else
            {
                st->hasSavedHost = true;
                st->savedHost = arg;
            }
            st->lastTouch = GetTickCount64();
            isRedirected = st->redirected;
        }
        ReleaseSRWLockExclusive(&g_curlLock);

        if (enabled && isRedirected)
            return origSetOpt(curl, option, 0);
        return origSetOpt(curl, option, arg);
    }

    return origSetOpt(curl, option, arg);
}

void TryAttachLibCurl()
{
    if (!InterlockedCompareExchange(&g_enabled, 0, 0) ||
        InterlockedCompareExchange(&g_curlHooksInstalled, 0, 0) || g_curlTried)
        return;

    HMODULE hCurl = GetModuleHandleW(L"libcurl.dll");
    if (!hCurl) return;

    if (InterlockedExchange(&g_curlFound, 1) == 0)
        LogRaw("[libcurl] libcurl.dll detected @ %p", (void *)hCurl);

    g_curlTried = true;
    void *fnSetOpt = (void *)GetProcAddress(hCurl, "curl_easy_setopt");
    if (!fnSetOpt)
    {
        LogRaw("[libcurl] WARN: curl_easy_setopt export not found");
        return;
    }

    if (BootDetour_Install(fnSetOpt, (void *)DetourCurlEasySetOpt, &g_origCurlSetOptRaw))
    {
        InterlockedExchange(&g_curlHooksInstalled, 1);
        InterlockedIncrement(&g_hookCount);
        LogRaw("[libcurl] curl_easy_setopt detour installed @ %p", fnSetOpt);

        // 可选挂钩 cleanup/reset，在句柄释放或复位时清理跟踪表条目
        void *fnCleanup = (void *)GetProcAddress(hCurl, "curl_easy_cleanup");
        if (fnCleanup && BootDetour_Install(fnCleanup, (void *)DetourCurlEasyCleanup, &g_origCurlCleanupRaw))
            InterlockedIncrement(&g_hookCount);
        void *fnReset = (void *)GetProcAddress(hCurl, "curl_easy_reset");
        if (fnReset && BootDetour_Install(fnReset, (void *)DetourCurlEasyReset, &g_origCurlResetRaw))
            InterlockedIncrement(&g_hookCount);
    }
    else
    {
        LogRaw("[libcurl] WARN: curl_easy_setopt detour failed @ %p", fnSetOpt);
    }
    UpdateNote();
}

void ApplyConfigSnapshot(const AkConfig *cfg)
{
    AcquireSRWLockExclusive(&g_cfgLock);
    if (cfg)
    {
        strncpy(g_targetServer, cfg->server_url, sizeof(g_targetServer) - 1);
        g_targetServer[sizeof(g_targetServer) - 1] = 0;
        size_t n = strlen(g_targetServer);
        while (n > 0 && g_targetServer[n - 1] == '/')
            g_targetServer[--n] = 0;

        strncpy(g_bypassHosts, cfg->net_bypass_hosts, sizeof(g_bypassHosts) - 1);
        g_bypassHosts[sizeof(g_bypassHosts) - 1] = 0;
        InterlockedExchange(&g_redirectAsset, cfg->redirect_asset ? 1 : 0);
    }
    else
    {
        g_targetServer[0] = 0;
        g_bypassHosts[0] = 0;
        InterlockedExchange(&g_redirectAsset, 0);
    }
    ReleaseSRWLockExclusive(&g_cfgLock);
}

} // namespace

bool AkQtNetHook_Install(const AkConfig *cfg)
{
    ApplyConfigSnapshot(cfg);

    if (!cfg || !cfg->enable_net_redirect || !cfg->server_url[0])
    {
        InterlockedExchange(&g_enabled, 0);
        UpdateNote();
        LogRaw("[qt_net] skipped (enable_net_redirect=0)");
        return false;
    }

    InterlockedExchange(&g_enabled, 1);
    TryAttachQt5();
    TryAttachLibCurl();
    UpdateNote();

    NetCfgSnapshot snap;
    SnapshotConfig(&snap);
    char targetSan[256];
    SanitizeUrlForLog(snap.targetServer, targetSan, sizeof(targetSan));
    char noteSnap[256] = {};
    AcquireSRWLockShared(&g_cfgLock);
    strncpy(noteSnap, g_note, sizeof(noteSnap) - 1);
    ReleaseSRWLockShared(&g_cfgLock);
    LogRaw("[qt_net] armed (%s, target=%s)", noteSnap, targetSan);
    return true;
}

void AkQtNetHook_UpdateConfig(const AkConfig *cfg)
{
    ApplyConfigSnapshot(cfg);

    const bool enable = (cfg && cfg->enable_net_redirect != 0 && cfg->server_url[0] != 0);
    InterlockedExchange(&g_enabled, enable ? 1 : 0);
    if (enable)
    {
        TryAttachQt5();
        TryAttachLibCurl();
    }
    UpdateNote();

    NetCfgSnapshot snap;
    SnapshotConfig(&snap);
    char targetSan[256];
    SanitizeUrlForLog(snap.targetServer, targetSan, sizeof(targetSan));
    LogRaw("[qt_net] config reloaded: enabled=%d target=%s redirect_asset=%d",
           enable ? 1 : 0, targetSan[0] ? targetSan : "(empty)", snap.redirectAsset);
}

void AkQtNetHook_Poll()
{
    if (!InterlockedCompareExchange(&g_enabled, 0, 0)) return;
    if (!InterlockedCompareExchange(&g_qtHooksInstalled, 0, 0) && !g_qtTried) TryAttachQt5();
    if (!InterlockedCompareExchange(&g_curlHooksInstalled, 0, 0) && !g_curlTried) TryAttachLibCurl();
}

void AkQtNetHook_Shutdown()
{
    InterlockedExchange(&g_enabled, 0);
    int restored = BootDetour_RemoveAll();
    LogRaw("[qt_net] shutdown (restored %d early detour(s))", restored);
    InterlockedExchangePointer(&g_origQUrlCtorRaw, nullptr);
    InterlockedExchangePointer(&g_origSetUrlRaw, nullptr);
    InterlockedExchangePointer(&g_origCreateReqRaw, nullptr);
    InterlockedExchangePointer(&g_origCurlSetOptRaw, nullptr);
    InterlockedExchangePointer(&g_origCurlCleanupRaw, nullptr);
    InterlockedExchangePointer(&g_origCurlResetRaw, nullptr);
    ClearAllCurlStates();
    g_qtTried = false;
    g_curlTried = false;
    InterlockedExchange(&g_qtHooksInstalled, 0);
    InterlockedExchange(&g_curlHooksInstalled, 0);
    InterlockedExchange(&g_hookCount, 0);
    UpdateNote();
}

void AkQtNetHook_GetStatus(AkQtNetStatus *out)
{
    if (!out) return;
    memset(out, 0, sizeof(*out));
    out->enabled = (int)InterlockedCompareExchange(&g_enabled, 0, 0);
    out->qt5_module_found = (int)InterlockedCompareExchange(&g_qtFound, 0, 0);
    out->hooks_installed = (InterlockedCompareExchange(&g_qtHooksInstalled, 0, 0) ||
                            InterlockedCompareExchange(&g_curlHooksInstalled, 0, 0)) ? 1 : 0;
    out->redirected_count = (uint64_t)InterlockedCompareExchange64(&g_redirectCount, 0, 0);
    AcquireSRWLockShared(&g_cfgLock);
    strncpy(out->target_server, g_targetServer, sizeof(out->target_server) - 1);
    strncpy(out->note, g_note, sizeof(out->note) - 1);
    ReleaseSRWLockShared(&g_cfgLock);
}
