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

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <mutex>
#include <sstream>
#include <string>
#include <vector>

namespace ak::local_bridge {

namespace {

constexpr uint16_t kDefaultPort      = 18445;
constexpr uint16_t kPortScanCount    = 12;
constexpr size_t   kMaxReqBytes      = 64 * 1024;
constexpr size_t   kMaxSseClients    = 8;
constexpr size_t   kMaxPendingConns  = 24;

struct PendingConn {
    SOCKET      sock = INVALID_SOCKET;
    std::string rx;
    uint64_t    accepted_ms = 0;
};

struct SseClient {
    SOCKET   sock = INVALID_SOCKET;
    uint64_t last_ping_ms = 0;
};

std::mutex        g_mu;
HANDLE            g_thread = nullptr;
std::atomic<bool> g_stop{false};
std::atomic<bool> g_running{false};
std::atomic<bool> g_shutdownClean{true};
std::atomic<uint16_t> g_port{0};
SOCKET            g_listenSock = INVALID_SOCKET;

std::string g_modeStr   = "full";
std::string g_adminUrl  = "http://127.0.0.1:8444";
std::string g_uiDir;
std::string g_repoRoot;
std::string g_stateFilePath;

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

void WriteBridgeStateFile(uint16_t port)
{
    std::string appDir = ResolveLocalAppDataDir();
    g_stateFilePath = appDir + "\\bridge_state.json";

    ak::json::Value st = ak::json::Value::MakeObject();
    st["pid"]       = (int64_t)GetCurrentProcessId();
    st["port"]      = (int)port;
    st["url"]       = "http://127.0.0.1:" + std::to_string(port);
    st["mode"]      = g_modeStr;
    st["admin_url"] = g_adminUrl;
    st["ui_dir"]    = g_uiDir;

    std::string body = ak::json::Dump(st);
    std::wstring tmpW = WideFromUtf8(g_stateFilePath + ".tmp");
    std::wstring dstW = WideFromUtf8(g_stateFilePath);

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
    if (g_stateFilePath.empty()) return;
    // Only delete if we still own it (avoid clobbering another active instance)
    std::wstring dstW = WideFromUtf8(g_stateFilePath);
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

bool SendAllNonBlocking(SOCKET s, const char *data, size_t len)
{
    size_t sent = 0;
    int retries = 0;
    while (sent < len)
    {
        int n = send(s, data + sent, (int)std::min<size_t>(len - sent, 32768), 0);
        if (n > 0)
        {
            sent += (size_t)n;
            retries = 0;
        }
        else if (n == SOCKET_ERROR)
        {
            int err = WSAGetLastError();
            if (err == WSAEWOULDBLOCK && retries < 25)
            {
                ++retries;
                Sleep(2);
                continue;
            }
            return false;
        }
        else
        {
            return false;
        }
    }
    return true;
}

void SendHttpResponse(SOCKET s, int code, const char *status, const char *contentType,
                      const std::string &body, bool closeAfter = true)
{
    char hdr[512];
    int n = std::snprintf(
        hdr, sizeof(hdr),
        "HTTP/1.1 %d %s\r\n"
        "Content-Type: %s\r\n"
        "Content-Length: %zu\r\n"
        "Access-Control-Allow-Origin: *\r\n"
        "Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS\r\n"
        "Access-Control-Allow-Headers: Content-Type\r\n"
        "Cache-Control: no-store\r\n"
        "Connection: %s\r\n"
        "\r\n",
        code, status, contentType, body.size(),
        closeAfter ? "close" : "keep-alive");
    if (n > 0)
        SendAllNonBlocking(s, hdr, (size_t)n);
    if (!body.empty())
        SendAllNonBlocking(s, body.data(), body.size());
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

std::string BuildSnapshotPayload()
{
    std::string mode, adminUrl;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        mode     = g_modeStr;
        adminUrl = g_adminUrl;
    }

    ak::json::Value root = ak::dps_meter::BuildLiveSnapshotJsonValue(mode, adminUrl);
    root["bridge_port"] = (int)g_port.load(std::memory_order_relaxed);
    root["pid"]         = (int64_t)GetCurrentProcessId();

    // Embed live battle trainer state so external UI can control both Standalone & Private Server
    auto ts = ak::battle_trainer::GetState();
    ak::json::Value tr = ak::battle_trainer::ToAdminJsonValue();
    tr["enabled"]          = ts.enabled;
    tr["enable_hotkeys"]   = ts.enable_hotkeys;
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
    {
        std::lock_guard<std::mutex> lk(g_mu);
        mode     = g_modeStr;
        adminUrl = g_adminUrl;
        uiDir    = g_uiDir;
    }
    ak::json::Value st = ak::json::Value::MakeObject();
    st["ok"]          = true;
    st["schema"]      = 1;
    st["mode"]        = mode;
    st["port"]        = (int)g_port.load(std::memory_order_relaxed);
    st["pid"]         = (int64_t)GetCurrentProcessId();
    st["admin_url"]   = adminUrl;
    st["ui_ready"]    = !uiDir.empty();
    st["hud_visible"] = ak::dps_meter::IsVisible();
    return ak::json::Dump(st);
}

std::string HandleTrainerStatePost(const std::string &body)
{
    ak::json::Value req;
    std::string err;
    if (!ak::json::Parse(body, req, &err) || !req.IsObject())
        return "{\"ok\":false,\"error\":\"invalid_json\"}";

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

    return "{\"ok\":true}";
}

std::string HandleTrainerCommandPost(const std::string &body)
{
    ak::json::Value req;
    if (!ak::json::Parse(body, req) || !req.IsObject())
        return "{\"ok\":false,\"error\":\"invalid_json\"}";

    std::string cmd = req.GetString("command");
    bool ok = false;
    if (cmd == "kill_all_enemies")
        ok = ak::battle_trainer::TriggerKillAllEnemies();
    else if (cmd == "win_battle")
        ok = ak::battle_trainer::TriggerWinBattle();
    else if (cmd == "reset_defaults")
    {
        ak::battle_trainer::ResetLocalDefaults();
        ok = true;
    }
    else if (cmd == "reload_illusts")
    {
        ak::illust_fallback::ReloadConfigAndClearCache();
        ok = true;
    }
    else
        return "{\"ok\":false,\"error\":\"unknown_command\"}";

    ak::json::Value resp = ak::json::Value::MakeObject();
    resp["ok"]      = ok;
    resp["command"] = cmd;
    return ak::json::Dump(resp);
}

// Returns true if socket was upgraded to SSE (caller must NOT close it).
bool HandleHttpRequest(SOCKET sock, const std::string &raw, std::vector<SseClient> &sseClients)
{
    size_t hdrEnd = raw.find("\r\n\r\n");
    if (hdrEnd == std::string::npos)
    {
        SendHttpResponse(sock, 400, "Bad Request", "application/json", "{\"ok\":false}");
        return false;
    }

    size_t lineEnd = raw.find("\r\n");
    std::string reqLine = raw.substr(0, lineEnd);
    std::string method, target;
    {
        size_t sp1 = reqLine.find(' ');
        if (sp1 == std::string::npos)
        {
            SendHttpResponse(sock, 400, "Bad Request", "application/json", "{\"ok\":false}");
            return false;
        }
        method = reqLine.substr(0, sp1);
        size_t sp2 = reqLine.find(' ', sp1 + 1);
        target = (sp2 == std::string::npos) ? reqLine.substr(sp1 + 1) : reqLine.substr(sp1 + 1, sp2 - sp1 - 1);
    }

    std::string path = target;
    size_t qpos = path.find('?');
    if (qpos != std::string::npos)
        path = path.substr(0, qpos);

    std::string body = raw.substr(hdrEnd + 4);

    if (method == "OPTIONS")
    {
        SendHttpResponse(sock, 204, "No Content", "text/plain", "");
        return false;
    }

    if (method == "GET" && path == "/api/live/status")
    {
        SendHttpResponse(sock, 200, "OK", "application/json; charset=utf-8", BuildStatusPayload());
        return false;
    }

    if (method == "GET" && path == "/api/live/snapshot")
    {
        SendHttpResponse(sock, 200, "OK", "application/json; charset=utf-8", BuildSnapshotPayload());
        return false;
    }

    if (method == "GET" && path == "/api/live/stream")
    {
        if (sseClients.size() >= kMaxSseClients)
        {
            closesocket(sseClients.front().sock);
            sseClients.erase(sseClients.begin());
        }
        const char *sseHdr =
            "HTTP/1.1 200 OK\r\n"
            "Content-Type: text/event-stream; charset=utf-8\r\n"
            "Cache-Control: no-cache\r\n"
            "Connection: keep-alive\r\n"
            "Access-Control-Allow-Origin: *\r\n"
            "\r\n";
        if (!SendAllNonBlocking(sock, sseHdr, std::strlen(sseHdr)))
            return false;

        std::string initEvt = "event: snapshot\ndata: " + BuildSnapshotPayload() + "\n\n";
        if (!SendAllNonBlocking(sock, initEvt.data(), initEvt.size()))
            return false;

        sseClients.push_back(SseClient{sock, GetTickCount64()});
        return true;
    }

    if (method == "POST" && path == "/api/live/dps/reset")
    {
        ak::dps_meter::Reset();
        SendHttpResponse(sock, 200, "OK", "application/json; charset=utf-8", "{\"ok\":true}");
        return false;
    }

    if (method == "POST" && path == "/api/live/dps/hud")
    {
        ak::json::Value req;
        if (ak::json::Parse(body, req) && req.IsObject() && req.Has("visible"))
            ak::dps_meter::SetVisible(req.GetBool("visible", true));
        else
            ak::dps_meter::SetVisible(!ak::dps_meter::IsVisible());
        ak::json::Value resp = ak::json::Value::MakeObject();
        resp["ok"]      = true;
        resp["visible"] = ak::dps_meter::IsVisible();
        SendHttpResponse(sock, 200, "OK", "application/json; charset=utf-8", ak::json::Dump(resp));
        return false;
    }

    if (method == "POST" && path == "/api/live/trainer/state")
    {
        SendHttpResponse(sock, 200, "OK", "application/json; charset=utf-8", HandleTrainerStatePost(body));
        return false;
    }

    if (method == "POST" && path == "/api/live/trainer/command")
    {
        SendHttpResponse(sock, 200, "OK", "application/json; charset=utf-8", HandleTrainerCommandPost(body));
        return false;
    }

    if (method == "GET" && path == "/api/live/history")
    {
        SendHttpResponse(sock, 200, "OK", "application/json; charset=utf-8", ak::dps_meter::ListLocalHistoryJson());
        return false;
    }

    const std::string histPrefix = "/api/live/history/";
    if (path.rfind(histPrefix, 0) == 0)
    {
        std::string id = path.substr(histPrefix.size());
        if (method == "GET")
        {
            std::string doc = ak::dps_meter::ReadLocalHistoryJson(id);
            if (doc.empty())
                SendHttpResponse(sock, 404, "Not Found", "application/json; charset=utf-8", "{\"ok\":false,\"error\":\"not_found\"}");
            else
                SendHttpResponse(sock, 200, "OK", "application/json; charset=utf-8", doc);
            return false;
        }
        if (method == "DELETE")
        {
            bool del = ak::dps_meter::DeleteLocalHistory(id);
            SendHttpResponse(sock, del ? 200 : 404, del ? "OK" : "Not Found",
                             "application/json; charset=utf-8",
                             del ? "{\"ok\":true}" : "{\"ok\":false,\"error\":\"not_found\"}");
            return false;
        }
    }

    // Serve static Web UI files from ak-ui/
    if (method == "GET")
    {
        std::string uiDir;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            uiDir = g_uiDir;
        }
        std::string rel = (path == "/" || path.empty()) ? "index.html" : path.substr(1);
        if (!uiDir.empty() && IsSafeRelPath(rel))
        {
            std::string full = uiDir + "\\";
            for (char c : rel)
                full.push_back(c == '/' ? '\\' : c);
            std::string content;
            if (ReadFileBytes(full, content))
            {
                SendHttpResponse(sock, 200, "OK", GuessContentType(rel), content);
                return false;
            }
        }
        if (path == "/" || path.empty())
        {
            const std::string fallback =
                "<!doctype html><meta charset=utf-8><title>ArknightsCS Local Bridge</title>"
                "<body style='background:#0b0f17;color:#e5eef9;font-family:sans-serif;padding:24px'>"
                "<h2>ArknightsCS Local Bridge Ready</h2>"
                "<p>UI assets folder (<code>ak-ui/index.html</code>) not found, but API is live:</p>"
                "<ul><li><a style='color:#38bdf8' href='/api/live/status'>/api/live/status</a></li>"
                "<li><a style='color:#38bdf8' href='/api/live/snapshot'>/api/live/snapshot</a></li></ul></body>";
            SendHttpResponse(sock, 200, "OK", "text/html; charset=utf-8", fallback);
            return false;
        }
    }

    SendHttpResponse(sock, 404, "Not Found", "application/json; charset=utf-8", "{\"ok\":false,\"error\":\"not_found\"}");
    return false;
}

bool RequestComplete(const std::string &rx)
{
    size_t hdrEnd = rx.find("\r\n\r\n");
    if (hdrEnd == std::string::npos)
        return false;

    size_t contentLen = 0;
    std::string hdr = rx.substr(0, hdrEnd);
    std::string lower = hdr;
    for (char &c : lower)
        c = (char)std::tolower((unsigned char)c);
    size_t clPos = lower.find("content-length:");
    if (clPos != std::string::npos)
    {
        size_t valStart = clPos + 15;
        while (valStart < lower.size() && (lower[valStart] == ' ' || lower[valStart] == '\t'))
            ++valStart;
        contentLen = (size_t)std::strtoull(lower.c_str() + valStart, nullptr, 10);
    }
    return rx.size() >= hdrEnd + 4 + contentLen;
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

    SOCKET lsock = INVALID_SOCKET;
    uint16_t boundPort = 0;
    for (uint16_t i = 0; i < kPortScanCount && !g_stop.load(std::memory_order_acquire); ++i)
    {
        uint16_t cand = (uint16_t)(kDefaultPort + i);
        SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
        if (s == INVALID_SOCKET)
            continue;
        BOOL reuse = TRUE;
        setsockopt(s, SOL_SOCKET, SO_REUSEADDR, (const char *)&reuse, sizeof(reuse));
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

    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_listenSock = lsock;
    }
    g_port.store(boundPort, std::memory_order_release);
    g_running.store(true, std::memory_order_release);
    WriteBridgeStateFile(boundPort);
    Log("[local_bridge] listening on http://127.0.0.1:%u (mode=%s, ui_dir=%s)",
        (unsigned)boundPort, g_modeStr.c_str(), g_uiDir.empty() ? "<none>" : g_uiDir.c_str());

    std::vector<PendingConn> pending;
    std::vector<SseClient>   sseClients;
    uint64_t lastPushMs = 0;

    while (!g_stop.load(std::memory_order_acquire))
    {
        fd_set rfds;
        FD_ZERO(&rfds);
        FD_SET(lsock, &rfds);
        for (const auto &pc : pending)
            FD_SET(pc.sock, &rfds);
        for (const auto &sc : sseClients)
            FD_SET(sc.sock, &rfds);

        timeval tv = {};
        tv.tv_sec  = 0;
        tv.tv_usec = 80 * 1000; // 80ms tick

        int ready = select(0, &rfds, nullptr, nullptr, &tv);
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
                    pending.push_back(PendingConn{cs, {}, nowMs});
                }
            }
        }

        // Service pending HTTP requests
        for (size_t i = 0; i < pending.size(); )
        {
            PendingConn &pc = pending[i];
            bool closeIt = false;
            if (ready > 0 && FD_ISSET(pc.sock, &rfds))
            {
                char buf[4096];
                int n = recv(pc.sock, buf, sizeof(buf), 0);
                if (n > 0)
                {
                    pc.rx.append(buf, (size_t)n);
                    if (pc.rx.size() > kMaxReqBytes)
                        closeIt = true;
                    else if (RequestComplete(pc.rx))
                    {
                        bool upgraded = HandleHttpRequest(pc.sock, pc.rx, sseClients);
                        if (upgraded)
                        {
                            pending.erase(pending.begin() + (ptrdiff_t)i);
                            continue;
                        }
                        closeIt = true;
                    }
                }
                else if (n == 0 || WSAGetLastError() != WSAEWOULDBLOCK)
                {
                    closeIt = true;
                }
            }
            if (!closeIt && nowMs - pc.accepted_ms > 5000)
                closeIt = true;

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

        // Detect closed SSE clients
        for (size_t i = 0; i < sseClients.size(); )
        {
            if (ready > 0 && FD_ISSET(sseClients[i].sock, &rfds))
            {
                char tmp[64];
                int n = recv(sseClients[i].sock, tmp, sizeof(tmp), 0);
                if (n <= 0 && (n == 0 || WSAGetLastError() != WSAEWOULDBLOCK))
                {
                    closesocket(sseClients[i].sock);
                    sseClients.erase(sseClients.begin() + (ptrdiff_t)i);
                    continue;
                }
            }
            ++i;
        }

        // Broadcast SSE snapshots (200ms in battle, 1000ms idle)
        if (!sseClients.empty())
        {
            uint64_t intervalMs = ak::dps_meter::IsInBattle() ? 200ULL : 1000ULL;
            if (nowMs - lastPushMs >= intervalMs)
            {
                lastPushMs = nowMs;
                std::string frame = "event: snapshot\ndata: " + BuildSnapshotPayload() + "\n\n";
                for (size_t i = 0; i < sseClients.size(); )
                {
                    if (!SendAllNonBlocking(sseClients[i].sock, frame.data(), frame.size()))
                    {
                        closesocket(sseClients[i].sock);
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

    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_listenSock != INVALID_SOCKET)
        {
            closesocket(g_listenSock);
            g_listenSock = INVALID_SOCKET;
        }
    }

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
    g_modeStr  = (cfg && (cfg->standalone_mode != 0 || cfg->enable_admin_sync == 0)) ? "standalone" : "full";
    g_adminUrl = (cfg && cfg->admin_url[0]) ? std::string(cfg->admin_url) : "http://127.0.0.1:8444";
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
        if (g_listenSock != INVALID_SOCKET)
        {
            closesocket(g_listenSock);
            g_listenSock = INVALID_SOCKET;
        }
        th = g_thread;
    }

    if (th)
    {
        DWORD wr = WaitForSingleObject(th, 3000);
        if (wr == WAIT_OBJECT_0)
        {
            std::lock_guard<std::mutex> lk(g_mu);
            CloseHandle(g_thread);
            g_thread = nullptr;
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
