// local_bridge.cpp — Single-threaded non-blocking WinSock2 HTTP/1.1 + SSE bridge
#include "local_bridge.h"
#include "battle_trainer.h"
#include "dps_meter.h"
#include "gm_store.h"
#include "illust_fallback.h"
#include "mini_json.h"
#include "core/log.h"

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#ifndef SO_EXCLUSIVEADDRUSE
#define SO_EXCLUSIVEADDRUSE ((int)(~SO_REUSEADDR))
#endif

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <mutex>
#include <random>
#include <sstream>
#include <string>
#include <vector>

namespace ak::local_bridge {

namespace {

constexpr uint16_t kDefaultPort         = 18445;
constexpr uint16_t kPortScanCount       = 12;
constexpr size_t   kMaxReqBytes         = 64 * 1024;
constexpr size_t   kMaxSseClients       = 8;
constexpr size_t   kMaxPendingConns     = 24;
constexpr size_t   kMaxSseTxBacklog     = 256 * 1024;
constexpr uint64_t kPendingReadTimeout  = 5000;
constexpr uint64_t kPendingWriteTimeout = 15000;

struct PendingConn {
    SOCKET      sock = INVALID_SOCKET;
    std::string rx;
    std::string tx;
    size_t      tx_off = 0;
    bool        sending = false;
    bool        tx_tried = false;
    uint64_t    accepted_ms = 0;
    uint64_t    last_activity_ms = 0;
};

struct SseClient {
    SOCKET      sock = INVALID_SOCKET;
    std::string tx;
    size_t      tx_off = 0;
    uint64_t    last_ping_ms = 0;
};

enum class ParseState {
    Incomplete,
    Complete,
    BadRequest,
    PayloadTooLarge,
    NotImplemented,
};

struct ParsedHttpReq {
    std::string method;
    std::string target;
    std::string path;
    std::string origin;
    std::string bridge_token;
    size_t      content_length = 0;
    std::string body;
};

struct HttpReply {
    int         code = 200;
    const char *status = "OK";
    const char *content_type = "application/json; charset=utf-8";
    std::string body;
};

std::mutex            g_mu;
HANDLE                g_thread = nullptr;
std::atomic<bool>     g_stop{false};
std::atomic<bool>     g_running{false};
std::atomic<bool>     g_shutdownClean{true};
std::atomic<uint16_t> g_port{0};

std::string g_modeStr   = "full";
bool        g_standaloneMode = false;
std::string g_adminUrl  = "http://127.0.0.1:8444";
std::string g_uiDir;
std::string g_repoRoot;
std::string g_stateFilePath;
std::string g_sessionToken;

std::string Utf8FromWide(const std::wstring &w)
{
    if (w.empty()) return {};
    int n = WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    if (n <= 0) return {};
    std::string out((size_t)n, '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.data(), (int)w.size(), out.data(), n, nullptr, nullptr);
    return out;
}

std::wstring WideFromUtf8(const std::string &s)
{
    if (s.empty()) return {};
    int n = MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), nullptr, 0);
    if (n <= 0) return {};
    std::wstring out((size_t)n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.data(), (int)s.size(), out.data(), n);
    return out;
}

std::string ToLowerAscii(const std::string &s)
{
    std::string out = s;
    for (char &c : out)
        c = (char)std::tolower((unsigned char)c);
    return out;
}

std::string TrimAsciiWs(const std::string &s)
{
    size_t b = 0;
    while (b < s.size() && (s[b] == ' ' || s[b] == '\t'))
        ++b;
    size_t e = s.size();
    while (e > b && (s[e - 1] == ' ' || s[e - 1] == '\t'))
        --e;
    return s.substr(b, e - b);
}

bool ConstantTimeEquals(const std::string &a, const std::string &b)
{
    if (a.empty() || a.size() != b.size())
        return false;
    unsigned char diff = 0;
    for (size_t i = 0; i < a.size(); ++i)
        diff |= (unsigned char)(a[i] ^ b[i]);
    return diff == 0;
}

bool FillSecureRandomBytes(uint8_t *buf, size_t len)
{
    // Primary: bcrypt.dll BCryptGenRandom(..., BCRYPT_USE_SYSTEM_PREFERRED_RNG = 0x2)
    using BCryptGenRandomFn = LONG(WINAPI *)(void *, unsigned char *, unsigned long, unsigned long);
    if (HMODULE hBcrypt = LoadLibraryW(L"bcrypt.dll"))
    {
        auto fn = reinterpret_cast<BCryptGenRandomFn>(GetProcAddress(hBcrypt, "BCryptGenRandom"));
        bool ok = (fn && fn(nullptr, buf, (unsigned long)len, 0x00000002UL) == 0);
        FreeLibrary(hBcrypt);
        if (ok)
            return true;
    }

    // Secondary: advapi32.dll SystemFunction036 (RtlGenRandom)
    using RtlGenRandomFn = BOOLEAN(WINAPI *)(PVOID, ULONG);
    if (HMODULE hAdv = LoadLibraryW(L"advapi32.dll"))
    {
        auto fn = reinterpret_cast<RtlGenRandomFn>(GetProcAddress(hAdv, "SystemFunction036"));
        bool ok = (fn && fn(buf, (ULONG)len) != 0);
        FreeLibrary(hAdv);
        if (ok)
            return true;
    }
    return false;
}

std::string GenerateSessionTokenHex()
{
    uint8_t raw[16] = {};
    if (!FillSecureRandomBytes(raw, sizeof(raw)))
    {
        // High-entropy fallback if both Win32 CSPRNG DLLs failed to load
        LARGE_INTEGER qpc = {};
        QueryPerformanceCounter(&qpc);
        std::random_device rd;
        std::seed_seq seq{
            (uint32_t)rd(),
            (uint32_t)rd(),
            (uint32_t)GetCurrentProcessId(),
            (uint32_t)GetCurrentThreadId(),
            (uint32_t)(qpc.QuadPart & 0xFFFFFFFFu),
            (uint32_t)((qpc.QuadPart >> 32) & 0xFFFFFFFFu),
            (uint32_t)(GetTickCount64() & 0xFFFFFFFFu),
        };
        std::mt19937_64 rng(seq);
        uint64_t r0 = rng();
        uint64_t r1 = rng();
        std::memcpy(raw, &r0, 8);
        std::memcpy(raw + 8, &r1, 8);
    }
    static constexpr char kHex[] = "0123456789abcdef";
    std::string hex;
    hex.reserve(32);
    for (uint8_t b : raw)
    {
        hex.push_back(kHex[(b >> 4) & 0x0F]);
        hex.push_back(kHex[b & 0x0F]);
    }
    return hex;
}

bool DirExistsUtf8(const std::string &path)
{
    if (path.empty()) return false;
    std::wstring w = WideFromUtf8(path);
    DWORD attr = GetFileAttributesW(w.c_str());
    return attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY) != 0;
}

bool FileExistsUtf8(const std::string &path)
{
    if (path.empty()) return false;
    std::wstring w = WideFromUtf8(path);
    DWORD attr = GetFileAttributesW(w.c_str());
    return attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_DIRECTORY) == 0;
}

std::string ParentDir(const std::string &p)
{
    size_t pos = p.find_last_of("\\/");
    if (pos == std::string::npos) return {};
    return p.substr(0, pos);
}

std::string ResolveLocalAppDataDir()
{
    wchar_t buf[MAX_PATH] = {};
    DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", buf, MAX_PATH);
    std::wstring root;
    if (n > 0 && n < MAX_PATH)
    {
        root = std::wstring(buf, n) + L"\\ArknightsCS";
    }
    else
    {
        DWORD tn = GetTempPathW(MAX_PATH, buf);
        root = (tn > 0 && tn < MAX_PATH ? std::wstring(buf, tn) : L"C:\\Temp\\") + L"ArknightsCS";
    }
    CreateDirectoryW(root.c_str(), nullptr);
    return Utf8FromWide(root);
}

void ResolveUiDirectories(const AkConfig *cfg)
{
    g_uiDir.clear();
    g_repoRoot.clear();

    std::vector<std::string> candidates;
    if (cfg && cfg->mod_dll_path[0])
    {
        // e.g. D:\ArknightsCS\ak-native\build\ak_mod.dll -> D:\ArknightsCS
        std::string p1 = ParentDir(cfg->mod_dll_path); // build
        std::string p2 = ParentDir(p1);                // ak-native
        std::string p3 = ParentDir(p2);                // repo root
        if (!p3.empty())
        {
            candidates.push_back(p3 + "\\ak-ui");
            if (DirExistsUtf8(p3 + "\\ak-ui"))
                g_repoRoot = p3;
        }
        if (!p2.empty())
            candidates.push_back(p2 + "\\ak-ui");
    }
    if (cfg && cfg->base_dir[0])
        candidates.push_back(std::string(cfg->base_dir) + "\\ak-ui");

    for (const auto &c : candidates)
    {
        if (FileExistsUtf8(c + "\\index.html"))
        {
            g_uiDir = c;
            if (g_repoRoot.empty())
                g_repoRoot = ParentDir(c);
            break;
        }
    }
}

void WriteBridgeStateFile(uint16_t port, const std::string &token)
{
    std::string mode, adminUrl, uiDir;
    bool standalone = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        mode       = g_modeStr;
        standalone = g_standaloneMode;
        adminUrl   = g_adminUrl;
        uiDir      = g_uiDir;
    }

    std::string appDir = ResolveLocalAppDataDir();
    std::string statePath = appDir + "\\bridge_state.json";
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_stateFilePath = statePath;
    }

    ak::json::Value st = ak::json::Value::MakeObject();
    st["pid"]             = (int64_t)GetCurrentProcessId();
    st["port"]            = (int)port;
    st["url"]             = "http://127.0.0.1:" + std::to_string(port);
    st["mode"]            = mode;
    st["standalone_mode"] = standalone;
    st["admin_url"]       = adminUrl;
    st["ui_dir"]          = uiDir;
    st["token"]           = token;

    std::string body = ak::json::Dump(st);
    std::wstring tmpW = WideFromUtf8(statePath + ".tmp");
    std::wstring dstW = WideFromUtf8(statePath);

    HANDLE h = CreateFileW(tmpW.c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr,
                           CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h != INVALID_HANDLE_VALUE)
    {
        DWORD written = 0;
        WriteFile(h, body.data(), (DWORD)body.size(), &written, nullptr);
        CloseHandle(h);
        MoveFileExW(tmpW.c_str(), dstW.c_str(), MOVEFILE_REPLACE_EXISTING);
    }
}

void CleanupBridgeStateFile()
{
    std::string statePath;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        statePath = g_stateFilePath;
    }
    if (statePath.empty()) return;
    // Only delete if we still own it (avoid clobbering another active instance)
    std::wstring dstW = WideFromUtf8(statePath);
    std::ifstream ifs(dstW.c_str(), std::ios::binary);
    if (ifs)
    {
        std::ostringstream ss;
        ss << ifs.rdbuf();
        ifs.close();
        ak::json::Value v;
        if (ak::json::Parse(ss.str(), v) && v.IsObject())
        {
            if (v.GetInt64("pid", -1) != (int64_t)GetCurrentProcessId())
                return;
        }
    }
    DeleteFileW(dstW.c_str());
}

void SetNonBlocking(SOCKET s)
{
    u_long mode = 1;
    ioctlsocket(s, FIONBIO, &mode);
}

// Non-blocking drain of per-connection tx buffer; returns false on fatal socket error.
bool FlushTx(SOCKET s, std::string &tx, size_t &off, bool *outProgress = nullptr)
{
    if (outProgress) *outProgress = false;
    while (off < tx.size())
    {
        int chunk = (int)std::min<size_t>(tx.size() - off, 32768);
        int n = send(s, tx.data() + off, chunk, 0);
        if (n > 0)
        {
            off += (size_t)n;
            if (outProgress) *outProgress = true;
        }
        else if (n == SOCKET_ERROR)
        {
            int err = WSAGetLastError();
            if (err == WSAEWOULDBLOCK)
                break;
            return false;
        }
        else
        {
            return false;
        }
    }
    if (off >= tx.size())
    {
        tx.clear();
        off = 0;
    }
    else if (off >= 65536)
    {
        tx.erase(0, off);
        off = 0;
    }
    return true;
}

bool IsAllowedLoopbackOrigin(const std::string &origin, uint16_t boundPort)
{
    if (origin.empty() || boundPort == 0)
        return false;
    std::string lower = ToLowerAscii(origin);
    std::string portStr = std::to_string(boundPort);
    return lower == ("http://127.0.0.1:" + portStr) ||
           lower == ("http://localhost:" + portStr);
}

std::string FormatHttpResponse(int code, const char *status, const char *contentType,
                               const std::string &body, const std::string &reqOrigin,
                               uint16_t boundPort, bool closeAfter = true)
{
    std::string out;
    out.reserve(512 + body.size());
    char first[128];
    std::snprintf(first, sizeof(first), "HTTP/1.1 %d %s\r\n", code, status);
    out += first;
    out += "Content-Type: ";
    out += contentType;
    out += "\r\n";
    out += "Content-Length: " + std::to_string(body.size()) + "\r\n";
    if (!reqOrigin.empty() && IsAllowedLoopbackOrigin(reqOrigin, boundPort))
    {
        out += "Access-Control-Allow-Origin: " + reqOrigin + "\r\n";
        out += "Vary: Origin\r\n";
    }
    out += "Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS\r\n";
    out += "Access-Control-Allow-Headers: Content-Type, X-Ak-Bridge-Token\r\n";
    out += "Cache-Control: no-store\r\n";
    out += closeAfter ? "Connection: close\r\n" : "Connection: keep-alive\r\n";
    out += "\r\n";
    out += body;
    return out;
}

void QueueHttpResponse(PendingConn &pc, int code, const char *status, const char *contentType,
                       const std::string &body, const std::string &reqOrigin, uint16_t boundPort)
{
    pc.tx = FormatHttpResponse(code, status, contentType, body, reqOrigin, boundPort, true);
    pc.tx_off = 0;
    pc.sending = true;
    pc.tx_tried = false;
}

std::string InjectBridgeTokenMeta(const std::string &html, const std::string &token)
{
    if (token.empty())
        return html;
    std::string meta = "  <meta name=\"ak-bridge-token\" content=\"" + token + "\" />\n";
    std::string lower = ToLowerAscii(html);
    size_t pos = lower.find("</head>");
    if (pos != std::string::npos)
    {
        std::string out;
        out.reserve(html.size() + meta.size());
        out.append(html, 0, pos);
        out.append(meta);
        out.append(html, pos, std::string::npos);
        return out;
    }
    size_t headPos = lower.find("<head>");
    if (headPos != std::string::npos)
    {
        size_t ins = headPos + 6;
        std::string out;
        out.reserve(html.size() + meta.size());
        out.append(html, 0, ins);
        out.push_back('\n');
        out.append(meta);
        out.append(html, ins, std::string::npos);
        return out;
    }
    return meta + html;
}

const char *GuessContentType(const std::string &path)
{
    auto endsWith = [&](const char *ext) {
        size_t el = std::strlen(ext);
        if (path.size() < el) return false;
        for (size_t i = 0; i < el; ++i)
        {
            if (std::tolower((unsigned char)path[path.size() - el + i]) != std::tolower((unsigned char)ext[i]))
                return false;
        }
        return true;
    };
    if (endsWith(".html") || endsWith(".htm")) return "text/html; charset=utf-8";
    if (endsWith(".js") || endsWith(".mjs"))   return "application/javascript; charset=utf-8";
    if (endsWith(".css"))                      return "text/css; charset=utf-8";
    if (endsWith(".json"))                     return "application/json; charset=utf-8";
    if (endsWith(".svg"))                      return "image/svg+xml";
    if (endsWith(".png"))                      return "image/png";
    if (endsWith(".jpg") || endsWith(".jpeg")) return "image/jpeg";
    if (endsWith(".webp"))                     return "image/webp";
    if (endsWith(".ico"))                      return "image/x-icon";
    if (endsWith(".woff2"))                    return "font/woff2";
    return "application/octet-stream";
}

bool IsSafeRelPath(const std::string &rel)
{
    if (rel.empty() || rel.size() > 260) return false;
    if (rel.find("..") != std::string::npos) return false;
    if (rel.find(':') != std::string::npos) return false;
    if (rel.find('\\') != std::string::npos) return false;
    for (char c : rel)
    {
        if ((unsigned char)c < 0x20) return false;
    }
    return true;
}

bool ReadFileBytes(const std::string &pathUtf8, std::string &out, size_t maxBytes = 8 * 1024 * 1024)
{
    std::wstring w = WideFromUtf8(pathUtf8);
    HANDLE h = CreateFileW(w.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE,
                           nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h == INVALID_HANDLE_VALUE)
        return false;
    LARGE_INTEGER sz = {};
    if (!GetFileSizeEx(h, &sz) || sz.QuadPart < 0 || (uint64_t)sz.QuadPart > maxBytes)
    {
        CloseHandle(h);
        return false;
    }
    out.resize((size_t)sz.QuadPart);
    DWORD total = 0;
    while (total < (DWORD)sz.QuadPart)
    {
        DWORD got = 0;
        if (!ReadFile(h, out.data() + total, (DWORD)sz.QuadPart - total, &got, nullptr) || got == 0)
            break;
        total += got;
    }
    CloseHandle(h);
    out.resize(total);
    return true;
}

// Strict RFC-safe HTTP/1.1 framing parser (T5-P0-5)
ParseState ParseHttpRequest(const std::string &rx, ParsedHttpReq &out)
{
    out = ParsedHttpReq{};
    size_t hdrEnd = rx.find("\r\n\r\n");
    if (hdrEnd == std::string::npos)
    {
        if (rx.size() > kMaxReqBytes)
            return ParseState::PayloadTooLarge;
        return ParseState::Incomplete;
    }
    if (hdrEnd + 4 > kMaxReqBytes)
        return ParseState::PayloadTooLarge;

    size_t lineEnd = rx.find("\r\n");
    if (lineEnd == std::string::npos || lineEnd > hdrEnd)
        return ParseState::BadRequest;

    // Parse request line: METHOD SP TARGET [SP HTTP/1.x]
    std::string reqLine = rx.substr(0, lineEnd);
    for (char c : reqLine)
    {
        if (c == '\0' || c == '\r' || c == '\n')
            return ParseState::BadRequest;
    }
    size_t sp1 = reqLine.find(' ');
    if (sp1 == std::string::npos || sp1 == 0)
        return ParseState::BadRequest;
    out.method = reqLine.substr(0, sp1);
    for (char c : out.method)
    {
        if (c < 'A' || c > 'Z')
            return ParseState::BadRequest;
    }
    size_t sp2 = reqLine.find(' ', sp1 + 1);
    out.target = (sp2 == std::string::npos)
                     ? reqLine.substr(sp1 + 1)
                     : reqLine.substr(sp1 + 1, sp2 - sp1 - 1);
    if (out.target.empty() || (out.target[0] != '/' && out.target != "*"))
        return ParseState::BadRequest;

    out.path = out.target;
    size_t qpos = out.path.find('?');
    if (qpos != std::string::npos)
        out.path = out.path.substr(0, qpos);

    // Strictly iterate header lines AFTER the first "\r\n" up to hdrEnd
    bool hasContentLength = false;
    bool hasOrigin = false;
    size_t contentLen = 0;

    size_t pos = lineEnd + 2;
    while (pos < hdrEnd)
    {
        size_t nextEnd = rx.find("\r\n", pos);
        if (nextEnd == std::string::npos || nextEnd > hdrEnd)
            nextEnd = hdrEnd;

        std::string line = rx.substr(pos, nextEnd - pos);
        pos = (nextEnd < hdrEnd) ? (nextEnd + 2) : hdrEnd;

        size_t colon = line.find(':');
        if (colon == std::string::npos || colon == 0)
            return ParseState::BadRequest;

        std::string rawName = line.substr(0, colon);
        // Reject whitespace or control characters in header field name
        for (char c : rawName)
        {
            if ((unsigned char)c <= 0x20 || (unsigned char)c >= 0x7F)
                return ParseState::BadRequest;
        }
        std::string name = ToLowerAscii(rawName);
        std::string val  = TrimAsciiWs(line.substr(colon + 1));
        for (char c : val)
        {
            if (c == '\0' || c == '\r' || c == '\n')
                return ParseState::BadRequest;
        }

        if (name == "transfer-encoding")
        {
            return ParseState::NotImplemented;
        }
        else if (name == "content-length")
        {
            if (hasContentLength || val.empty())
                return ParseState::BadRequest;
            size_t parsed = 0;
            for (char c : val)
            {
                if (c < '0' || c > '9')
                    return ParseState::BadRequest;
                size_t digit = (size_t)(c - '0');
                if (parsed > (kMaxReqBytes - digit) / 10)
                    return ParseState::PayloadTooLarge;
                parsed = parsed * 10 + digit;
            }
            if (parsed > kMaxReqBytes || parsed > kMaxReqBytes - (hdrEnd + 4))
                return ParseState::PayloadTooLarge;
            hasContentLength = true;
            contentLen = parsed;
        }
        else if (name == "origin")
        {
            if (hasOrigin && out.origin != val)
                return ParseState::BadRequest;
            hasOrigin = true;
            out.origin = val;
        }
        else if (name == "x-ak-bridge-token")
        {
            out.bridge_token = val;
        }
    }

    const size_t bodyStart = hdrEnd + 4;
    const size_t availBody = rx.size() - bodyStart;
    if (availBody < contentLen)
        return ParseState::Incomplete;

    out.content_length = contentLen;
    out.body.assign(rx, bodyStart, contentLen);
    return ParseState::Complete;
}

std::string BuildSnapshotPayload()
{
    std::string mode, adminUrl;
    bool standalone = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        mode       = g_modeStr;
        standalone = g_standaloneMode;
        adminUrl   = g_adminUrl;
    }

    ak::json::Value root = ak::dps_meter::BuildLiveSnapshotJsonValue(mode, adminUrl);
    root["bridge_port"]     = (int)g_port.load(std::memory_order_relaxed);
    root["pid"]             = (int64_t)GetCurrentProcessId();
    root["standalone_mode"] = standalone;

    // Embed live battle trainer state (read-only metadata in standalone mode)
    auto ts = ak::battle_trainer::GetState();
    ak::json::Value tr = ak::battle_trainer::ToAdminJsonValue();
    tr["enabled"]          = ts.enabled;
    tr["enable_hotkeys"]   = ts.enable_hotkeys;
    tr["read_only"]        = (standalone || !ak::battle_trainer::IsTrainerAllowed());
    tr["il2cpp_ready"]     = ts.il2cpp_ready;
    tr["hooks_installed"]  = ts.hooks_installed;
    tr["active_hooks"]     = ts.active_hooks;
    tr["total_hooks"]      = ts.total_hooks;
    tr["in_battle"]        = ts.in_battle;
    tr["commands_executed"]= (int64_t)ts.commands_executed;
    tr["last_command"]     = ts.last_command;
    root["trainer"]        = std::move(tr);

    return ak::json::Dump(root);
}

std::string BuildStatusPayload()
{
    std::string mode, adminUrl, uiDir;
    bool standalone = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        mode       = g_modeStr;
        standalone = g_standaloneMode;
        adminUrl   = g_adminUrl;
        uiDir      = g_uiDir;
    }
    ak::json::Value st = ak::json::Value::MakeObject();
    st["ok"]              = true;
    st["schema"]          = 1;
    st["mode"]            = mode;
    st["standalone_mode"] = standalone;
    st["trainer_allowed"] = (!standalone && ak::battle_trainer::IsTrainerAllowed());
    st["port"]            = (int)g_port.load(std::memory_order_relaxed);
    st["pid"]             = (int64_t)GetCurrentProcessId();
    st["admin_url"]       = adminUrl;
    st["ui_ready"]        = !uiDir.empty();
    st["hud_visible"]     = ak::dps_meter::IsVisible();
    return ak::json::Dump(st);
}

HttpReply HandleTrainerStatePost(const std::string &body, bool standalone)
{
    if (standalone || !ak::battle_trainer::IsTrainerAllowed())
    {
        return HttpReply{403, "Forbidden", "application/json; charset=utf-8",
                         "{\"ok\":false,\"error\":\"disabled_in_standalone_mode\"}"};
    }

    ak::json::Value req;
    std::string err;
    if (!ak::json::Parse(body, req, &err) || !req.IsObject())
    {
        return HttpReply{400, "Bad Request", "application/json; charset=utf-8",
                         "{\"ok\":false,\"error\":\"invalid_json\"}"};
    }

    auto st = ak::battle_trainer::GetState();
    auto setBool = [&](const char *k, bool &dst) {
        if (const auto *v = req.Find(k))
            dst = v->AsBool(dst);
    };
    setBool("enabled",             st.enabled);
    setBool("enable_hotkeys",      st.enable_hotkeys);
    setBool("zero_cost",           st.zero_cost);
    setBool("zero_deploy_cnt",     st.zero_deploy_cnt);
    setBool("deploy_everywhere",   st.deploy_everywhere);
    setBool("zero_cooldown",       st.zero_cooldown);
    setBool("unlimited_token",     st.unlimited_token);
    setBool("no_sp",               st.no_sp);
    setBool("withdraw_everything", st.withdraw_everything);
    setBool("heal_everyone",       st.heal_everyone);
    setBool("unlimited_ammo",      st.unlimited_ammo);
    setBool("instant_kill",        st.instant_kill);
    setBool("god_mode",            st.god_mode);
    setBool("pause_deploy",        st.pause_deploy);
    setBool("global_range",        st.global_range);
    setBool("anti_air",            st.anti_air);
    setBool("true_aoe",            st.true_aoe);
    setBool("no_ban_card",         st.no_ban_card);
    setBool("allow_dup_char",      st.allow_dup_char);
    setBool("auto_skill",          st.auto_skill);
    setBool("vision",              st.vision);

    if (const auto *v = req.Find("damage_mult"))
        st.damage_mult = std::clamp(v->AsFloat(st.damage_mult), 0.1f, 100.0f);
    if (const auto *v = req.Find("speed_mult"))
        st.speed_mult = std::clamp(v->AsFloat(st.speed_mult), 0.25f, 10.0f);

    ak::battle_trainer::UpdateControls(st);

    // In Full mode, mirror updates to :8444 admin store as well
    if (!ak::dps_meter::IsOfflineMode())
        ak::gm_store::PushTrainerState(req);

    return HttpReply{200, "OK", "application/json; charset=utf-8", "{\"ok\":true}"};
}

HttpReply HandleTrainerCommandPost(const std::string &body, bool standalone)
{
    ak::json::Value req;
    if (!ak::json::Parse(body, req) || !req.IsObject())
    {
        return HttpReply{400, "Bad Request", "application/json; charset=utf-8",
                         "{\"ok\":false,\"error\":\"invalid_json\"}"};
    }

    std::string cmd = req.GetString("command");
    if (cmd == "reload_illusts")
    {
        ak::illust_fallback::ReloadConfigAndClearCache();
        ak::json::Value resp = ak::json::Value::MakeObject();
        resp["ok"]      = true;
        resp["command"] = cmd;
        return HttpReply{200, "OK", "application/json; charset=utf-8", ak::json::Dump(resp)};
    }

    if (cmd != "kill_all_enemies" && cmd != "win_battle" && cmd != "reset_defaults")
    {
        return HttpReply{400, "Bad Request", "application/json; charset=utf-8",
                         "{\"ok\":false,\"error\":\"unknown_command\"}"};
    }

    if (standalone || !ak::battle_trainer::IsTrainerAllowed())
    {
        return HttpReply{403, "Forbidden", "application/json; charset=utf-8",
                         "{\"ok\":false,\"error\":\"disabled_in_standalone_mode\"}"};
    }

    bool ok = false;
    if (cmd == "kill_all_enemies")
    {
        ok = ak::battle_trainer::TriggerKillAllEnemies();
    }
    else if (cmd == "win_battle")
    {
        ok = ak::battle_trainer::TriggerWinBattle();
    }
    else if (cmd == "reset_defaults")
    {
        ak::battle_trainer::ResetLocalDefaults();
        if (!ak::dps_meter::IsOfflineMode())
        {
            ak::json::Value p = ak::json::Value::MakeObject();
            p["reset"] = true;
            ak::gm_store::PushTrainerState(p);
        }
        ok = true;
    }

    ak::json::Value resp = ak::json::Value::MakeObject();
    resp["ok"]      = ok;
    resp["command"] = cmd;
    if (!ok)
    {
        resp["error"] = "not_in_battle";
        return HttpReply{409, "Conflict", "application/json; charset=utf-8", ak::json::Dump(resp)};
    }
    return HttpReply{200, "OK", "application/json; charset=utf-8", ak::json::Dump(resp)};
}

// Returns true if socket was upgraded to SSE (caller must remove pc from pending WITHOUT closing sock).
bool HandleHttpRequest(PendingConn &pc, const ParsedHttpReq &req,
                       std::vector<SseClient> &sseClients,
                       uint16_t boundPort, const std::string &sessionToken, bool standalone)
{
    const bool hasForeignOrigin = !req.origin.empty() && !IsAllowedLoopbackOrigin(req.origin, boundPort);

    if (req.method == "OPTIONS")
    {
        if (hasForeignOrigin)
        {
            QueueHttpResponse(pc, 403, "Forbidden", "application/json; charset=utf-8",
                              "{\"ok\":false,\"error\":\"forbidden_origin\"}", "", boundPort);
            return false;
        }
        QueueHttpResponse(pc, 204, "No Content", "text/plain", "", req.origin, boundPort);
        return false;
    }

    // T5-P0-4: Enforce non-foreign Origin + per-session token on ALL mutating requests (POST / DELETE).
    if (req.method == "POST" || req.method == "DELETE")
    {
        if (hasForeignOrigin)
        {
            QueueHttpResponse(pc, 403, "Forbidden", "application/json; charset=utf-8",
                              "{\"ok\":false,\"error\":\"forbidden_origin\"}", "", boundPort);
            return false;
        }
        if (!ConstantTimeEquals(req.bridge_token, sessionToken))
        {
            QueueHttpResponse(pc, 403, "Forbidden", "application/json; charset=utf-8",
                              "{\"ok\":false,\"error\":\"invalid_bridge_token\"}", req.origin, boundPort);
            return false;
        }
    }

    if (req.method == "GET" && req.path == "/api/live/status")
    {
        QueueHttpResponse(pc, 200, "OK", "application/json; charset=utf-8",
                          BuildStatusPayload(), req.origin, boundPort);
        return false;
    }

    if (req.method == "GET" && req.path == "/api/live/snapshot")
    {
        QueueHttpResponse(pc, 200, "OK", "application/json; charset=utf-8",
                          BuildSnapshotPayload(), req.origin, boundPort);
        return false;
    }

    if (req.method == "GET" && req.path == "/api/live/stream")
    {
        if (hasForeignOrigin)
        {
            QueueHttpResponse(pc, 403, "Forbidden", "application/json; charset=utf-8",
                              "{\"ok\":false,\"error\":\"forbidden_origin\"}", "", boundPort);
            return false;
        }
        if (sseClients.size() >= kMaxSseClients)
        {
            closesocket(sseClients.front().sock);
            sseClients.erase(sseClients.begin());
        }

        std::string sseInit =
            "HTTP/1.1 200 OK\r\n"
            "Content-Type: text/event-stream; charset=utf-8\r\n"
            "Cache-Control: no-cache\r\n"
            "Connection: keep-alive\r\n";
        if (!req.origin.empty() && IsAllowedLoopbackOrigin(req.origin, boundPort))
        {
            sseInit += "Access-Control-Allow-Origin: " + req.origin + "\r\n";
            sseInit += "Vary: Origin\r\n";
        }
        sseInit += "\r\n";
        sseInit += "event: snapshot\ndata: " + BuildSnapshotPayload() + "\n\n";

        SseClient sc;
        sc.sock         = pc.sock;
        sc.tx           = std::move(sseInit);
        sc.tx_off       = 0;
        sc.last_ping_ms = GetTickCount64();
        if (!FlushTx(sc.sock, sc.tx, sc.tx_off))
        {
            pc.tx.clear();
            pc.tx_off = 0;
            pc.sending = true;
            pc.tx_tried = true;
            return false;
        }

        sseClients.push_back(std::move(sc));
        return true;
    }

    if (req.method == "POST" && req.path == "/api/live/dps/reset")
    {
        ak::dps_meter::Reset();
        QueueHttpResponse(pc, 200, "OK", "application/json; charset=utf-8",
                          "{\"ok\":true}", req.origin, boundPort);
        return false;
    }

    if (req.method == "POST" && req.path == "/api/live/dps/hud")
    {
        ak::json::Value bodyObj;
        if (ak::json::Parse(req.body, bodyObj) && bodyObj.IsObject() && bodyObj.Has("visible"))
            ak::dps_meter::SetVisible(bodyObj.GetBool("visible", true));
        else
            ak::dps_meter::SetVisible(!ak::dps_meter::IsVisible());
        ak::json::Value resp = ak::json::Value::MakeObject();
        resp["ok"]      = true;
        resp["visible"] = ak::dps_meter::IsVisible();
        QueueHttpResponse(pc, 200, "OK", "application/json; charset=utf-8",
                          ak::json::Dump(resp), req.origin, boundPort);
        return false;
    }

    if (req.method == "POST" && req.path == "/api/live/trainer/state")
    {
        HttpReply r = HandleTrainerStatePost(req.body, standalone);
        QueueHttpResponse(pc, r.code, r.status, r.content_type, r.body, req.origin, boundPort);
        return false;
    }

    if (req.method == "POST" && req.path == "/api/live/trainer/command")
    {
        HttpReply r = HandleTrainerCommandPost(req.body, standalone);
        QueueHttpResponse(pc, r.code, r.status, r.content_type, r.body, req.origin, boundPort);
        return false;
    }

    if (req.method == "GET" && req.path == "/api/live/history")
    {
        QueueHttpResponse(pc, 200, "OK", "application/json; charset=utf-8",
                          ak::dps_meter::ListLocalHistoryJson(), req.origin, boundPort);
        return false;
    }

    const std::string histPrefix = "/api/live/history/";
    if (req.path.rfind(histPrefix, 0) == 0)
    {
        std::string id = req.path.substr(histPrefix.size());
        if (req.method == "GET")
        {
            std::string doc = ak::dps_meter::ReadLocalHistoryJson(id);
            if (doc.empty())
                QueueHttpResponse(pc, 404, "Not Found", "application/json; charset=utf-8",
                                  "{\"ok\":false,\"error\":\"not_found\"}", req.origin, boundPort);
            else
                QueueHttpResponse(pc, 200, "OK", "application/json; charset=utf-8",
                                  doc, req.origin, boundPort);
            return false;
        }
        if (req.method == "DELETE")
        {
            bool del = ak::dps_meter::DeleteLocalHistory(id);
            QueueHttpResponse(pc, del ? 200 : 404, del ? "OK" : "Not Found",
                              "application/json; charset=utf-8",
                              del ? "{\"ok\":true}" : "{\"ok\":false,\"error\":\"not_found\"}",
                              req.origin, boundPort);
            return false;
        }
    }

    // Serve static Web UI files from ak-ui/
    if (req.method == "GET")
    {
        std::string uiDir;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            uiDir = g_uiDir;
        }
        std::string rel = (req.path == "/" || req.path.empty()) ? "index.html" : req.path.substr(1);
        const bool isIndexHtml = (ToLowerAscii(rel) == "index.html");
        if (!uiDir.empty() && IsSafeRelPath(rel))
        {
            std::string full = uiDir + "\\";
            for (char c : rel)
                full.push_back(c == '/' ? '\\' : c);
            std::string content;
            if (ReadFileBytes(full, content))
            {
                if (isIndexHtml)
                    content = InjectBridgeTokenMeta(content, sessionToken);
                QueueHttpResponse(pc, 200, "OK", GuessContentType(rel), content, req.origin, boundPort);
                return false;
            }
        }
        if (req.path == "/" || req.path.empty())
        {
            std::string fallback =
                "<!doctype html><head><meta charset=utf-8>"
                "<title>ArknightsCS Local Bridge</title></head>"
                "<body style='background:#0b0f17;color:#e5eef9;font-family:sans-serif;padding:24px'>"
                "<h2>ArknightsCS Local Bridge Ready</h2>"
                "<p>UI assets folder (<code>ak-ui/index.html</code>) not found, but API is live:</p>"
                "<ul><li><a style='color:#38bdf8' href='/api/live/status'>/api/live/status</a></li>"
                "<li><a style='color:#38bdf8' href='/api/live/snapshot'>/api/live/snapshot</a></li></ul></body>";
            fallback = InjectBridgeTokenMeta(fallback, sessionToken);
            QueueHttpResponse(pc, 200, "OK", "text/html; charset=utf-8", fallback, req.origin, boundPort);
            return false;
        }
    }

    QueueHttpResponse(pc, 404, "Not Found", "application/json; charset=utf-8",
                      "{\"ok\":false,\"error\":\"not_found\"}", req.origin, boundPort);
    return false;
}

DWORD WINAPI BridgeThreadProc(LPVOID)
{
    WSADATA wsa = {};
    if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0)
    {
        Log("[local_bridge] WARN: WSAStartup failed");
        g_running.store(false, std::memory_order_release);
        return 0;
    }

    std::string sessionToken;
    std::string modeStr, uiDir;
    bool standalone = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        sessionToken = g_sessionToken;
        modeStr      = g_modeStr;
        uiDir        = g_uiDir;
        standalone   = g_standaloneMode;
    }

    SOCKET lsock = INVALID_SOCKET;
    uint16_t boundPort = 0;
    for (uint16_t i = 0; i < kPortScanCount && !g_stop.load(std::memory_order_acquire); ++i)
    {
        uint16_t cand = (uint16_t)(kDefaultPort + i);
        SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
        if (s == INVALID_SOCKET)
            continue;
        // T5-P0-4: Exclusive port ownership on Windows prevents port hijacking & enables multi-instance port scan
        BOOL excl = TRUE;
        setsockopt(s, SOL_SOCKET, SO_EXCLUSIVEADDRUSE, (const char *)&excl, sizeof(excl));
        sockaddr_in addr = {};
        addr.sin_family      = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        addr.sin_port        = htons(cand);
        if (bind(s, (const sockaddr *)&addr, sizeof(addr)) == 0 && listen(s, 16) == 0)
        {
            SetNonBlocking(s);
            lsock = s;
            boundPort = cand;
            break;
        }
        closesocket(s);
    }

    if (lsock == INVALID_SOCKET)
    {
        Log("[local_bridge] WARN: failed to bind any port in %u..%u",
            (unsigned)kDefaultPort, (unsigned)(kDefaultPort + kPortScanCount - 1));
        WSACleanup();
        g_running.store(false, std::memory_order_release);
        return 0;
    }

    g_port.store(boundPort, std::memory_order_release);
    g_running.store(true, std::memory_order_release);
    WriteBridgeStateFile(boundPort, sessionToken);
    Log("[local_bridge] listening on http://127.0.0.1:%u (mode=%s, standalone=%d, ui_dir=%s)",
        (unsigned)boundPort, modeStr.c_str(), standalone ? 1 : 0,
        uiDir.empty() ? "<none>" : uiDir.c_str());

    std::vector<PendingConn> pending;
    std::vector<SseClient>   sseClients;
    uint64_t lastPushMs = 0;

    while (!g_stop.load(std::memory_order_acquire))
    {
        fd_set rfds;
        fd_set wfds;
        FD_ZERO(&rfds);
        FD_ZERO(&wfds);
        FD_SET(lsock, &rfds);

        bool hasWritable = false;
        for (const auto &pc : pending)
        {
            if (pc.sending)
            {
                if (pc.tx_off < pc.tx.size())
                {
                    FD_SET(pc.sock, &wfds);
                    hasWritable = true;
                }
            }
            else
            {
                FD_SET(pc.sock, &rfds);
            }
        }
        for (const auto &sc : sseClients)
        {
            FD_SET(sc.sock, &rfds);
            if (sc.tx_off < sc.tx.size())
            {
                FD_SET(sc.sock, &wfds);
                hasWritable = true;
            }
        }

        timeval tv = {};
        tv.tv_sec  = 0;
        tv.tv_usec = 80 * 1000; // 80ms tick

        int ready = select(0, &rfds, hasWritable ? &wfds : nullptr, nullptr, &tv);
        if (g_stop.load(std::memory_order_acquire))
            break;

        uint64_t nowMs = GetTickCount64();

        if (ready > 0 && FD_ISSET(lsock, &rfds))
        {
            for (;;)
            {
                SOCKET cs = accept(lsock, nullptr, nullptr);
                if (cs == INVALID_SOCKET)
                    break;
                SetNonBlocking(cs);
                if (pending.size() >= kMaxPendingConns)
                {
                    closesocket(cs);
                }
                else
                {
                    PendingConn pc;
                    pc.sock             = cs;
                    pc.accepted_ms      = nowMs;
                    pc.last_activity_ms = nowMs;
                    pending.push_back(std::move(pc));
                }
            }
        }

        // Service pending HTTP requests & queued non-blocking responses
        for (size_t i = 0; i < pending.size(); )
        {
            PendingConn &pc = pending[i];
            bool closeIt = false;

            if (!pc.sending && ready > 0 && FD_ISSET(pc.sock, &rfds))
            {
                char buf[4096];
                int n = recv(pc.sock, buf, sizeof(buf), 0);
                if (n > 0)
                {
                    pc.last_activity_ms = nowMs;
                    pc.rx.append(buf, (size_t)n);
                    ParsedHttpReq parsed;
                    ParseState st = ParseHttpRequest(pc.rx, parsed);
                    if (st == ParseState::Complete)
                    {
                        bool upgraded = HandleHttpRequest(pc, parsed, sseClients,
                                                          boundPort, sessionToken, standalone);
                        if (upgraded)
                        {
                            pending.erase(pending.begin() + (ptrdiff_t)i);
                            continue;
                        }
                    }
                    else if (st == ParseState::BadRequest)
                    {
                        QueueHttpResponse(pc, 400, "Bad Request", "application/json; charset=utf-8",
                                          "{\"ok\":false,\"error\":\"bad_request\"}", "", boundPort);
                    }
                    else if (st == ParseState::PayloadTooLarge)
                    {
                        QueueHttpResponse(pc, 413, "Payload Too Large", "application/json; charset=utf-8",
                                          "{\"ok\":false,\"error\":\"payload_too_large\"}", "", boundPort);
                    }
                    else if (st == ParseState::NotImplemented)
                    {
                        QueueHttpResponse(pc, 501, "Not Implemented", "application/json; charset=utf-8",
                                          "{\"ok\":false,\"error\":\"transfer_encoding_not_supported\"}", "", boundPort);
                    }
                }
                else if (n == 0 || WSAGetLastError() != WSAEWOULDBLOCK)
                {
                    closeIt = true;
                }
            }

            if (!closeIt && pc.sending)
            {
                bool shouldFlush = (!pc.tx_tried) || (ready > 0 && hasWritable && FD_ISSET(pc.sock, &wfds));
                if (shouldFlush)
                {
                    pc.tx_tried = true;
                    bool progressed = false;
                    if (!FlushTx(pc.sock, pc.tx, pc.tx_off, &progressed))
                    {
                        closeIt = true;
                    }
                    else if (progressed)
                    {
                        pc.last_activity_ms = nowMs;
                    }
                }
                if (!closeIt && pc.tx_off >= pc.tx.size())
                {
                    shutdown(pc.sock, SD_SEND);
                    closeIt = true;
                }
            }

            if (!closeIt)
            {
                uint64_t timeout = pc.sending ? kPendingWriteTimeout : kPendingReadTimeout;
                if (nowMs - pc.last_activity_ms > timeout)
                    closeIt = true;
            }

            if (closeIt)
            {
                closesocket(pc.sock);
                pending.erase(pending.begin() + (ptrdiff_t)i);
            }
            else
            {
                ++i;
            }
        }

        // Flush pending SSE tx buffers and detect closed SSE clients
        for (size_t i = 0; i < sseClients.size(); )
        {
            bool dropIt = false;
            if (ready > 0 && FD_ISSET(sseClients[i].sock, &rfds))
            {
                char tmp[64];
                int n = recv(sseClients[i].sock, tmp, sizeof(tmp), 0);
                if (n <= 0 && (n == 0 || WSAGetLastError() != WSAEWOULDBLOCK))
                    dropIt = true;
            }
            if (!dropIt && ready > 0 && hasWritable && FD_ISSET(sseClients[i].sock, &wfds))
            {
                if (!FlushTx(sseClients[i].sock, sseClients[i].tx, sseClients[i].tx_off))
                    dropIt = true;
            }
            if (dropIt)
            {
                closesocket(sseClients[i].sock);
                sseClients.erase(sseClients.begin() + (ptrdiff_t)i);
            }
            else
            {
                ++i;
            }
        }

        // Broadcast SSE snapshots via per-client non-blocking tx queue (200ms in battle, 1000ms idle)
        if (!sseClients.empty())
        {
            uint64_t intervalMs = ak::dps_meter::IsInBattle() ? 200ULL : 1000ULL;
            if (nowMs - lastPushMs >= intervalMs)
            {
                lastPushMs = nowMs;
                std::string frame = "event: snapshot\ndata: " + BuildSnapshotPayload() + "\n\n";
                for (size_t i = 0; i < sseClients.size(); )
                {
                    SseClient &sc = sseClients[i];
                    size_t queued = sc.tx.size() - sc.tx_off;
                    if (queued > kMaxSseTxBacklog)
                    {
                        // Stalled client cannot drain; disconnect cleanly without blocking other clients
                        closesocket(sc.sock);
                        sseClients.erase(sseClients.begin() + (ptrdiff_t)i);
                        continue;
                    }
                    if (queued + frame.size() <= kMaxSseTxBacklog)
                        sc.tx.append(frame);
                    if (!FlushTx(sc.sock, sc.tx, sc.tx_off))
                    {
                        closesocket(sc.sock);
                        sseClients.erase(sseClients.begin() + (ptrdiff_t)i);
                    }
                    else
                    {
                        ++i;
                    }
                }
            }
        }
    }

    for (auto &pc : pending)
        closesocket(pc.sock);
    for (auto &sc : sseClients)
        closesocket(sc.sock);

    // T5-P0-6: Close listening socket strictly on its owning BridgeThreadProc thread
    closesocket(lsock);

    CleanupBridgeStateFile();
    g_port.store(0, std::memory_order_release);
    g_running.store(false, std::memory_order_release);
    WSACleanup();
    Log("[local_bridge] stopped cleanly");
    return 0;
}

} // namespace

bool Start(const AkConfig *cfg)
{
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_thread != nullptr)
        return true;

    g_stop.store(false, std::memory_order_release);
    g_shutdownClean.store(true, std::memory_order_release);
    g_standaloneMode = (cfg && cfg->standalone_mode != 0);
    g_modeStr        = (cfg && (cfg->standalone_mode != 0 || cfg->enable_admin_sync == 0)) ? "standalone" : "full";
    g_adminUrl       = (cfg && cfg->admin_url[0]) ? std::string(cfg->admin_url) : "http://127.0.0.1:8444";
    g_sessionToken   = GenerateSessionTokenHex();
    ResolveUiDirectories(cfg);

    g_thread = CreateThread(nullptr, 0, BridgeThreadProc, nullptr, 0, nullptr);
    if (!g_thread)
    {
        Log("[local_bridge] WARN: CreateThread failed");
        return false;
    }
    return true;
}

void Shutdown()
{
    g_stop.store(true, std::memory_order_release);

    HANDLE th = nullptr;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        th = g_thread;
    }

    // T5-P0-6: Do NOT closesocket() cross-thread; BridgeThreadProc exits within <=80ms select() timeout
    // and closes its own listening socket cleanly.
    if (th)
    {
        DWORD wr = WaitForSingleObject(th, 3000);
        if (wr == WAIT_OBJECT_0)
        {
            std::lock_guard<std::mutex> lk(g_mu);
            if (g_thread == th)
            {
                CloseHandle(g_thread);
                g_thread = nullptr;
            }
            g_shutdownClean.store(true, std::memory_order_release);
        }
        else
        {
            g_shutdownClean.store(false, std::memory_order_release);
            Log("[local_bridge] WARN: bridge thread did not exit within 3000ms (wait=%lu)", (unsigned long)wr);
        }
    }
}

bool IsShutdownClean()
{
    return g_shutdownClean.load(std::memory_order_acquire);
}

bool IsRunning()
{
    return g_running.load(std::memory_order_acquire);
}

uint16_t GetPort()
{
    return g_port.load(std::memory_order_acquire);
}

std::string GetUrl()
{
    uint16_t p = GetPort();
    return p ? ("http://127.0.0.1:" + std::to_string(p)) : std::string();
}

std::string GetUiDir()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_uiDir;
}

} // namespace ak::local_bridge
