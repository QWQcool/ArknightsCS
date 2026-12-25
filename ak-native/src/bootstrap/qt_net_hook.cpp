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

const char *const kTargetHosts[] = {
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

volatile LONG   g_enabled = 0;
volatile LONG   g_qtFound = 0;
volatile LONG   g_qtHooksInstalled = 0;
volatile LONG   g_curlFound = 0;
volatile LONG   g_curlHooksInstalled = 0;
volatile LONG   g_hookCount = 0;
volatile LONG64 g_redirectCount = 0;
char            g_targetServer[256] = { 0 };
char            g_note[256] = "Wave 2 idle";
bool            g_qtTried = false;
bool            g_curlTried = false;

bool RewriteUrl(const char *url, char *out, size_t outCap)
{
    if (!url || !out || outCap == 0 || !g_targetServer[0])
        return false;

    const char *sep = strstr(url, "://");
    if (!sep) return false;

    const char *hostStart = sep + 3;
    const char *pathStart = strchr(hostStart, '/');
    if (!pathStart) pathStart = url + strlen(url);
    if (pathStart <= hostStart) return false;

    const char *hostEnd = pathStart;
    const char *colon = (const char *)memchr(hostStart, ':', (size_t)(pathStart - hostStart));
    if (colon) hostEnd = colon;

    size_t hostLen = (size_t)(hostEnd - hostStart);
    if (hostLen == 0 || hostLen >= 128) return false;

    char host[128];
    for (size_t i = 0; i < hostLen; ++i)
        host[i] = (char)tolower((unsigned char)hostStart[i]);
    host[hostLen] = 0;

    bool matched = false;
    for (size_t i = 0; i < sizeof(kTargetHosts) / sizeof(kTargetHosts[0]); ++i)
    {
        if (strcmp(host, kTargetHosts[i]) == 0)
        {
            matched = true;
            break;
        }
    }
    if (!matched) return false;

    size_t baseLen = strlen(g_targetServer);
    while (baseLen > 0 && g_targetServer[baseLen - 1] == '/')
        --baseLen;
    size_t pathLen = strlen(pathStart);
    if (baseLen + pathLen + 1 > outCap)
        return false;

    memcpy(out, g_targetServer, baseLen);
    memcpy(out + baseLen, pathStart, pathLen + 1);
    return true;
}

void UpdateNote()
{
    int totalHooks = (int)InterlockedCompareExchange(&g_hookCount, 0, 0);
    int qtOk = (int)InterlockedCompareExchange(&g_qtHooksInstalled, 0, 0);
    int curlOk = (int)InterlockedCompareExchange(&g_curlHooksInstalled, 0, 0);
    long long hits = (long long)InterlockedCompareExchange64(&g_redirectCount, 0, 0);
    _snprintf_s(g_note, sizeof(g_note), _TRUNCATE,
                "hooks=%d (qt5=%s, libcurl=%s) redirected=%lld",
                totalHooks, qtOk ? "active" : "wait", curlOk ? "active" : "wait", hits);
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

QNetReqSetUrlFn   g_origSetUrl = nullptr;
QNamCreateReqFn   g_origCreateReq = nullptr;
QSslSetVerifyFn   g_origSetVerify = nullptr;

bool ExtractQUrlUtf8(const void *qurl, char *out, size_t outCap)
{
    if (!qurl || !out || outCap == 0 || !g_qurlToString || !g_qstrToUtf8 || !g_qbaConstData ||
        !g_qstrDtor || !g_qbaDtor)
        return false;

    alignas(16) uint8_t qstr[64] = {};
    alignas(16) uint8_t qba[64] = {};
    g_qurlToString(qurl, qstr, 0);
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
    g_qstrDtor(qstr);
    return ok;
}

bool TryRewriteQUrlToBuffer(const void *srcUrl, void *dstQUrlBuf, char *rewrittenBuf, size_t rewrittenCap)
{
    char origBuf[2048];
    if (!ExtractQUrlUtf8(srcUrl, origBuf, sizeof(origBuf)))
        return false;
    if (!RewriteUrl(origBuf, rewrittenBuf, rewrittenCap))
        return false;

    alignas(16) uint8_t qstr[64] = {};
    g_qstrFromUtf8(qstr, rewrittenBuf, (int)strlen(rewrittenBuf));
    g_qurlCtor(dstQUrlBuf, qstr, 0 /* TolerantMode */);
    g_qstrDtor(qstr);
    return true;
}

void DetourQNetReqSetUrl(void *reqThis, const void *qurlRef)
{
    if (InterlockedCompareExchange(&g_enabled, 0, 0) && qurlRef && g_qstrFromUtf8 && g_qurlCtor && g_qurlDtor && g_qstrDtor)
    {
        alignas(16) uint8_t newUrl[64] = {};
        char rewritten[2048];
        if (TryRewriteQUrlToBuffer(qurlRef, newUrl, rewritten, sizeof(rewritten)))
        {
            InterlockedIncrement64(&g_redirectCount);
            UpdateNote();
            LogRaw("[qt_net] setUrl redirected -> %s", rewritten);
            g_origSetUrl(reqThis, newUrl);
            g_qurlDtor(newUrl);
            return;
        }
    }
    g_origSetUrl(reqThis, qurlRef);
}

void *DetourQNamCreateRequest(void *namThis, int op, const void *reqRef, void *ioDev)
{
    if (InterlockedCompareExchange(&g_enabled, 0, 0) && reqRef && g_reqGetUrl && g_reqCopyCtor && g_reqDtor &&
        g_origSetUrl && g_qstrFromUtf8 && g_qurlCtor && g_qurlDtor && g_qstrDtor)
    {
        alignas(16) uint8_t oldUrl[64] = {};
        g_reqGetUrl(reqRef, oldUrl);
        alignas(16) uint8_t newUrl[64] = {};
        char rewritten[2048];
        bool changed = TryRewriteQUrlToBuffer(oldUrl, newUrl, rewritten, sizeof(rewritten));
        g_qurlDtor(oldUrl);
        if (changed)
        {
            alignas(16) uint8_t reqCopy[64] = {};
            g_reqCopyCtor(reqCopy, reqRef);
            g_origSetUrl(reqCopy, newUrl);
            g_qurlDtor(newUrl);
            InterlockedIncrement64(&g_redirectCount);
            UpdateNote();
            LogRaw("[qt_net] createRequest redirected -> %s", rewritten);
            void *reply = g_origCreateReq(namThis, op, reqCopy, ioDev);
            g_reqDtor(reqCopy);
            return reply;
        }
    }
    return g_origCreateReq(namThis, op, reqRef, ioDev);
}

void DetourQSslSetPeerVerifyMode(void *sslCfgThis, int mode)
{
    if (InterlockedCompareExchange(&g_enabled, 0, 0))
        mode = 0; // QSslSocket::VerifyNone
    g_origSetVerify(sslCfgThis, mode);
}

void TryAttachQt5()
{
    if (!g_enabled || g_qtHooksInstalled || g_qtTried) return;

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

    if (!g_qurlToString || !g_qstrToUtf8 || !g_qbaConstData || !g_qstrFromUtf8 ||
        !g_qurlCtor || !g_qurlDtor || !g_qstrDtor || !g_qbaDtor)
    {
        LogRaw("[qt_net] WARN: missing required Qt5Core exports; skipping Qt5 hooks");
        UpdateNote();
        return;
    }

    int installed = 0;
    void *fnSetUrl = (void *)GetProcAddress(hQt5Net, "?setUrl@QNetworkRequest@@QEAAXAEBVQUrl@@@Z");
    if (fnSetUrl)
    {
        g_origSetUrl = (QNetReqSetUrlFn)BootDetour_Install(fnSetUrl, (void *)DetourQNetReqSetUrl);
        if (g_origSetUrl) { ++installed; InterlockedIncrement(&g_hookCount); }
    }

    void *fnCreateReq = (void *)GetProcAddress(
        hQt5Net, "?createRequest@QNetworkAccessManager@@MEAAPEAVQNetworkReply@@W4Operation@1@AEBVQNetworkRequest@@PEAVQIODevice@@@Z");
    if (fnCreateReq && g_reqCopyCtor && g_reqDtor && g_reqGetUrl && g_origSetUrl)
    {
        g_origCreateReq = (QNamCreateReqFn)BootDetour_Install(fnCreateReq, (void *)DetourQNamCreateRequest);
        if (g_origCreateReq) { ++installed; InterlockedIncrement(&g_hookCount); }
    }

    void *fnSetVerify = (void *)GetProcAddress(hQt5Net, "?setPeerVerifyMode@QSslConfiguration@@QEAAXW4PeerVerifyMode@QSslSocket@@@Z");
    if (fnSetVerify)
    {
        g_origSetVerify = (QSslSetVerifyFn)BootDetour_Install(fnSetVerify, (void *)DetourQSslSetPeerVerifyMode);
        if (g_origSetVerify) { ++installed; InterlockedIncrement(&g_hookCount); }
    }

    if (installed > 0)
    {
        InterlockedExchange(&g_qtHooksInstalled, 1);
        LogRaw("[qt_net] installed %d Qt5Network inline detour(s) (target=%s)", installed, g_targetServer);
    }
    UpdateNote();
}

// ============================================================================
// Group B: libcurl.dll curl_easy_setopt detour (U8SDK.dll / hgdownloadsdk.dll)
// ============================================================================
constexpr int kCurlOptUrl = 10002;
constexpr int kCurlOptSslVerifyPeer = 64;
constexpr int kCurlOptSslVerifyHost = 81;

using CurlEasySetOptFn = int (*)(void *curl, int option, uintptr_t arg);
CurlEasySetOptFn g_origCurlSetOpt = nullptr;

int DetourCurlEasySetOpt(void *curl, int option, uintptr_t arg)
{
    if (InterlockedCompareExchange(&g_enabled, 0, 0) && option == kCurlOptUrl && arg != 0)
    {
        const char *url = (const char *)arg;
        char rewritten[2048];
        if (RewriteUrl(url, rewritten, sizeof(rewritten)))
        {
            InterlockedIncrement64(&g_redirectCount);
            UpdateNote();
            LogRaw("[libcurl] CURLOPT_URL redirected -> %s", rewritten);
            int rc = g_origCurlSetOpt(curl, kCurlOptUrl, (uintptr_t)rewritten);
            g_origCurlSetOpt(curl, kCurlOptSslVerifyPeer, 0);
            g_origCurlSetOpt(curl, kCurlOptSslVerifyHost, 0);
            return rc;
        }
    }
    return g_origCurlSetOpt(curl, option, arg);
}

void TryAttachLibCurl()
{
    if (!g_enabled || g_curlHooksInstalled || g_curlTried) return;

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

    g_origCurlSetOpt = (CurlEasySetOptFn)BootDetour_Install(fnSetOpt, (void *)DetourCurlEasySetOpt);
    if (g_origCurlSetOpt)
    {
        InterlockedExchange(&g_curlHooksInstalled, 1);
        InterlockedIncrement(&g_hookCount);
        LogRaw("[libcurl] curl_easy_setopt detour installed @ %p", fnSetOpt);
    }
    else
    {
        LogRaw("[libcurl] WARN: curl_easy_setopt detour failed @ %p", fnSetOpt);
    }
    UpdateNote();
}

} // namespace

bool AkQtNetHook_Install(const AkConfig *cfg)
{
    if (!cfg || !cfg->enable_net_redirect)
    {
        InterlockedExchange(&g_enabled, 0);
        _snprintf_s(g_note, sizeof(g_note), _TRUNCATE, "Disabled by ak_native.ini");
        LogRaw("[qt_net] skipped (enable_net_redirect=0)");
        return false;
    }

    strncpy(g_targetServer, cfg->server_url, sizeof(g_targetServer) - 1);
    g_targetServer[sizeof(g_targetServer) - 1] = 0;
    size_t n = strlen(g_targetServer);
    while (n > 0 && g_targetServer[n - 1] == '/') g_targetServer[--n] = 0;

    InterlockedExchange(&g_enabled, 1);
    TryAttachQt5();
    TryAttachLibCurl();
    UpdateNote();
    LogRaw("[qt_net] armed (%s, target=%s)", g_note, g_targetServer);
    return true;
}

void AkQtNetHook_Poll()
{
    if (!InterlockedCompareExchange(&g_enabled, 0, 0)) return;
    if (!g_qtHooksInstalled && !g_qtTried) TryAttachQt5();
    if (!g_curlHooksInstalled && !g_curlTried) TryAttachLibCurl();
}

void AkQtNetHook_Shutdown()
{
    int restored = BootDetour_RemoveAll();
    LogRaw("[qt_net] shutdown (restored %d early detour(s))", restored);
    g_origSetUrl = nullptr;
    g_origCreateReq = nullptr;
    g_origSetVerify = nullptr;
    g_origCurlSetOpt = nullptr;
    g_qtTried = false;
    g_curlTried = false;
    InterlockedExchange(&g_qtHooksInstalled, 0);
    InterlockedExchange(&g_curlHooksInstalled, 0);
    InterlockedExchange(&g_hookCount, 0);
    InterlockedExchange(&g_enabled, 0);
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
    strncpy(out->target_server, g_targetServer, sizeof(out->target_server) - 1);
    strncpy(out->note, g_note, sizeof(out->note) - 1);
}
