// admin_client.cpp — WinHTTP helper + background request worker for 127.0.0.1:8444
#include "admin_client.h"
#include "core/log.h"

#include <windows.h>
#include <winhttp.h>

#include <atomic>
#include <condition_variable>
#include <cstdio>
#include <deque>
#include <mutex>
#include <vector>

namespace ak::admin_client {

namespace {

struct PendingReq {
    std::string      baseUrl;
    uint64_t         generation = 0;
    std::string      method;
    std::string      path;
    std::string      body;
    ResponseCallback cb;
};

std::mutex              g_mu;
std::condition_variable g_cv;
std::deque<PendingReq>  g_queue;
HANDLE                  g_workerHandle = nullptr;
std::atomic<bool>       g_running{false};
uint64_t                g_urlGen = 1;
bool                    g_workerBusy = false;

ClientStatus            g_status;

std::wstring Utf8ToWide(const std::string &s)
{
    if (s.empty()) return L"";
    int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0);
    if (n <= 0) return L"";
    std::wstring w((size_t)n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), w.data(), n);
    return w;
}

HttpResponse ExecuteRequest(const std::string &baseUrl, const std::string &method,
                            const std::string &path, const std::string &jsonBody,
                            bool abortOnStop)
{
    HttpResponse res;

    if (abortOnStop && !g_running.load(std::memory_order_acquire))
    {
        res.error = "aborted during shutdown";
        return res;
    }

    std::string fullUrl = baseUrl;
    while (!fullUrl.empty() && fullUrl.back() == '/') fullUrl.pop_back();
    if (!path.empty() && path.front() != '/') fullUrl.push_back('/');
    fullUrl += path;

    std::wstring fullUrlW = Utf8ToWide(fullUrl);
    URL_COMPONENTSW comps = {};
    comps.dwStructSize = sizeof(comps);
    wchar_t hostBuf[256]   = {};
    wchar_t pathBuf[2048]  = {};
    wchar_t extraBuf[2048] = {};
    comps.lpszHostName      = hostBuf;
    comps.dwHostNameLength  = 256;
    comps.lpszUrlPath       = pathBuf;
    comps.dwUrlPathLength   = 2048;
    comps.lpszExtraInfo     = extraBuf;
    comps.dwExtraInfoLength = 2048;

    if (!WinHttpCrackUrl(fullUrlW.c_str(), (DWORD)fullUrlW.size(), 0, &comps))
    {
        res.error = "WinHttpCrackUrl failed for " + fullUrl;
        return res;
    }

    std::wstring objectName;
    if (comps.dwUrlPathLength > 0)
        objectName.append(pathBuf, comps.dwUrlPathLength);
    else
        objectName = L"/";
    if (comps.dwExtraInfoLength > 0)
        objectName.append(extraBuf, comps.dwExtraInfoLength);

    HINTERNET hSession = WinHttpOpen(L"ArknightsCS-Native/1.0",
                                     WINHTTP_ACCESS_TYPE_NO_PROXY,
                                     WINHTTP_NO_PROXY_NAME,
                                     WINHTTP_NO_PROXY_BYPASS, 0);
    if (!hSession)
    {
        res.error = "WinHttpOpen failed (err=" + std::to_string(GetLastError()) + ")";
        return res;
    }

    // Bounded timeouts ensure synchronous WinHTTP calls exit promptly during shutdown
    // without illegal cross-thread WinHttpCloseHandle().
    WinHttpSetTimeouts(hSession, 1500, 1500, 2000, 2000);

    HINTERNET hConnect = WinHttpConnect(hSession, hostBuf, comps.nPort, 0);
    if (!hConnect)
    {
        res.error = "WinHttpConnect failed (err=" + std::to_string(GetLastError()) + ")";
        WinHttpCloseHandle(hSession);
        return res;
    }

    DWORD reqFlags = (comps.nScheme == INTERNET_SCHEME_HTTPS) ? WINHTTP_FLAG_SECURE : 0;
    std::wstring verbW = Utf8ToWide(method.empty() ? "GET" : method);
    HINTERNET hReq = WinHttpOpenRequest(hConnect, verbW.c_str(),
                                        objectName.c_str(),
                                        nullptr, WINHTTP_NO_REFERER,
                                        WINHTTP_DEFAULT_ACCEPT_TYPES, reqFlags);
    if (!hReq)
    {
        res.error = "WinHttpOpenRequest failed (err=" + std::to_string(GetLastError()) + ")";
        WinHttpCloseHandle(hConnect);
        WinHttpCloseHandle(hSession);
        return res;
    }

    if (abortOnStop && !g_running.load(std::memory_order_acquire))
    {
        WinHttpCloseHandle(hReq);
        WinHttpCloseHandle(hConnect);
        WinHttpCloseHandle(hSession);
        res.error = "aborted during shutdown";
        return res;
    }

    const bool hasBody = (method == "POST" || method == "PUT" || method == "PATCH");
    const wchar_t *headers = hasBody
                                 ? L"Content-Type: application/json; charset=utf-8\r\nAccept: application/json\r\n"
                                 : L"Accept: application/json\r\n";
    DWORD headersLen = (DWORD)-1L;
    LPVOID bodyPtr = (hasBody && !jsonBody.empty()) ? (LPVOID)jsonBody.data() : WINHTTP_NO_REQUEST_DATA;
    DWORD bodyLen = hasBody ? (DWORD)jsonBody.size() : 0;

    BOOL sent = WinHttpSendRequest(hReq, headers, headersLen, bodyPtr, bodyLen, bodyLen, 0);
    if (sent)
        sent = WinHttpReceiveResponse(hReq, nullptr);

    if (!sent)
    {
        res.error = "WinHTTP send/recv failed (err=" + std::to_string(GetLastError()) + ")";
    }
    else
    {
        DWORD statusCode = 0;
        DWORD statusSize = sizeof(statusCode);
        if (WinHttpQueryHeaders(hReq, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
                                WINHTTP_HEADER_NAME_BY_INDEX, &statusCode, &statusSize,
                                WINHTTP_NO_HEADER_INDEX))
        {
            res.status_code = (int)statusCode;
        }

        constexpr size_t kMaxRespBytes = 4 * 1024 * 1024;
        bool readOk = true;
        std::string readErr;
        std::string respBody;
        for (;;)
        {
            if (abortOnStop && !g_running.load(std::memory_order_acquire))
            {
                readOk = false;
                readErr = "aborted during shutdown";
                break;
            }
            DWORD avail = 0;
            if (!WinHttpQueryDataAvailable(hReq, &avail))
            {
                readOk = false;
                readErr = "WinHttpQueryDataAvailable failed (err=" + std::to_string(GetLastError()) + ")";
                break;
            }
            if (avail == 0)
                break;
            if (respBody.size() + (size_t)avail > kMaxRespBytes)
            {
                readOk = false;
                readErr = "HTTP response exceeded 4 MiB limit";
                break;
            }
            std::vector<char> chunk(avail);
            DWORD readBytes = 0;
            if (!WinHttpReadData(hReq, chunk.data(), avail, &readBytes))
            {
                readOk = false;
                readErr = "WinHttpReadData failed (err=" + std::to_string(GetLastError()) + ")";
                break;
            }
            if (readBytes == 0)
                break;
            respBody.append(chunk.data(), readBytes);
        }
        res.body = std::move(respBody);
        if (!readOk)
        {
            res.ok = false;
            res.error = std::move(readErr);
        }
        else
        {
            res.ok = (res.status_code >= 200 && res.status_code < 300);
            if (!res.ok && res.error.empty())
                res.error = "HTTP " + std::to_string(res.status_code);
        }
    }

    // All WinHTTP handles are owned and closed strictly on the executing thread.
    WinHttpCloseHandle(hReq);
    WinHttpCloseHandle(hConnect);
    WinHttpCloseHandle(hSession);
    return res;
}

void WorkerLoop()
{
    while (g_running.load(std::memory_order_acquire))
    {
        PendingReq req;
        bool staleBeforeSend = false;
        {
            std::unique_lock<std::mutex> lk(g_mu);
            g_cv.wait(lk, []() { return !g_running.load(std::memory_order_acquire) || !g_queue.empty(); });
            if (!g_running.load(std::memory_order_acquire)) break;
            req = std::move(g_queue.front());
            g_queue.pop_front();
            if (req.generation != g_urlGen)
            {
                staleBeforeSend = true;
                g_status.busy = !g_queue.empty();
            }
            else
            {
                g_workerBusy = true;
                g_status.busy = true;
                g_status.last_method = req.method;
                g_status.last_endpoint = req.path;
            }
        }

        if (staleBeforeSend)
        {
            if (req.cb && g_running.load(std::memory_order_acquire))
            {
                HttpResponse fail;
                fail.ok = false;
                fail.error = "cancelled: admin URL changed";
                req.cb(fail);
            }
            continue;
        }

        HttpResponse resp = ExecuteRequest(req.baseUrl, req.method, req.path, req.body, true);

        bool staleAfterRecv = false;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            g_workerBusy = false;
            g_status.busy = !g_queue.empty();
            staleAfterRecv = (req.generation != g_urlGen);
            if (!staleAfterRecv)
            {
                g_status.last_ok = resp.ok;
                g_status.last_status_code = resp.status_code;
                g_status.last_body = resp.body.size() > 2048 ? resp.body.substr(0, 2048) : resp.body;
                g_status.last_error = resp.error;
            }
        }

        if (req.cb && g_running.load(std::memory_order_acquire))
        {
            if (staleAfterRecv)
            {
                HttpResponse fail;
                fail.ok = false;
                fail.error = "cancelled: admin URL changed";
                req.cb(fail);
            }
            else
            {
                req.cb(resp);
            }
        }
    }
}

DWORD WINAPI WorkerThreadProc(LPVOID)
{
    WorkerLoop();
    return 0;
}

} // namespace

std::string UrlEncode(const std::string &utf8)
{
    static const char kHex[] = "0123456789ABCDEF";
    std::string out;
    out.reserve(utf8.size() * 2);
    for (unsigned char c : utf8)
    {
        if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') ||
            (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~')
        {
            out.push_back((char)c);
        }
        else
        {
            out.push_back('%');
            out.push_back(kHex[(c >> 4) & 0x0F]);
            out.push_back(kHex[c & 0x0F]);
        }
    }
    return out;
}

bool Init(const std::string &adminUrl)
{
    Shutdown();
    if (!IsShutdownClean())
    {
        Log("[admin_client] ERROR: previous worker thread still running; refusing Init");
        return false;
    }

    std::string initUrl;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_status = ClientStatus{};
        g_status.admin_url = adminUrl.empty() ? "http://127.0.0.1:8444" : adminUrl;
        while (!g_status.admin_url.empty() && g_status.admin_url.back() == '/')
            g_status.admin_url.pop_back();
        initUrl = g_status.admin_url;
        ++g_urlGen;
        g_workerBusy = false;
        g_queue.clear();
    }
    g_running.store(true, std::memory_order_release);
    HANDLE th = CreateThread(nullptr, 0, WorkerThreadProc, nullptr, 0, nullptr);
    if (!th)
    {
        g_running.store(false, std::memory_order_release);
        Log("[admin_client] ERROR: failed to spawn worker thread (err=%lu)", (unsigned long)GetLastError());
        return false;
    }
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_workerHandle = th;
    }
    Log("[admin_client] initialized (url=%s)", initUrl.c_str());
    return true;
}

void Shutdown()
{
    g_running.store(false, std::memory_order_release);
    HANDLE workerToJoin = nullptr;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_queue.clear();
        g_status.busy = g_workerBusy;
        workerToJoin = g_workerHandle;
    }
    g_cv.notify_all();
    if (workerToJoin)
    {
        if (GetCurrentThreadId() != GetThreadId(workerToJoin))
        {
            DWORD wr = WaitForSingleObject(workerToJoin, 5000);
            if (wr == WAIT_OBJECT_0)
            {
                std::lock_guard<std::mutex> lk(g_mu);
                if (g_workerHandle == workerToJoin)
                {
                    CloseHandle(g_workerHandle);
                    g_workerHandle = nullptr;
                    g_workerBusy = false;
                    g_status.busy = false;
                }
                Log("[admin_client] shutdown");
            }
            else
            {
                Log("[admin_client] WARN: worker thread did not exit within 5000ms (wait=%lu); keeping handle",
                    (unsigned long)wr);
            }
        }
        else
        {
            Log("[admin_client] WARN: Shutdown called on worker thread itself; keeping handle");
        }
    }
}

bool IsShutdownClean()
{
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_workerHandle)
        return true;
    if (GetCurrentThreadId() != GetThreadId(g_workerHandle) &&
        WaitForSingleObject(g_workerHandle, 0) == WAIT_OBJECT_0)
    {
        CloseHandle(g_workerHandle);
        g_workerHandle = nullptr;
        g_workerBusy = false;
        g_status.busy = false;
        return true;
    }
    return false;
}

void SetAdminUrl(const std::string &adminUrl)
{
    std::string normalized = adminUrl;
    while (!normalized.empty() && normalized.back() == '/')
        normalized.pop_back();

    std::deque<PendingReq> cancelled;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (normalized == g_status.admin_url)
            return;
        g_status.admin_url = normalized;
        ++g_urlGen;
        cancelled.swap(g_queue);
        g_status.busy = g_workerBusy;
    }

    if (!cancelled.empty())
    {
        HttpResponse fail;
        fail.ok = false;
        fail.error = "cancelled: admin URL changed";
        for (auto &req : cancelled)
        {
            if (req.cb)
                req.cb(fail);
        }
    }
}

std::string GetAdminUrl()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_status.admin_url;
}

HttpResponse Request(const std::string &method, const std::string &path,
                     const std::string &jsonBody)
{
    std::string url = GetAdminUrl();
    return ExecuteRequest(url, method, path, jsonBody, false);
}

HttpResponse Get(const std::string &path)
{
    return Request("GET", path, "");
}

HttpResponse PostJson(const std::string &path, const std::string &jsonBody)
{
    return Request("POST", path, jsonBody);
}

HttpResponse Delete(const std::string &path)
{
    return Request("DELETE", path, "");
}

void RequestAsync(const std::string &method, const std::string &path,
                  const std::string &jsonBody, ResponseCallback cb)
{
    const char *rejectErr = nullptr;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_running.load(std::memory_order_acquire))
            rejectErr = "admin_client stopped";
        else if (g_queue.size() >= 64)
            rejectErr = "queue full";
        else
        {
            g_queue.push_back(PendingReq{g_status.admin_url, g_urlGen, method, path, jsonBody, std::move(cb)});
            g_status.busy = true;
        }
    }
    if (rejectErr)
    {
        if (cb)
        {
            HttpResponse fail;
            fail.ok = false;
            fail.error = rejectErr;
            cb(fail);
        }
        return;
    }
    g_cv.notify_one();
}

void GetAsync(const std::string &path, ResponseCallback cb)
{
    RequestAsync("GET", path, "", std::move(cb));
}

void PostJsonAsync(const std::string &path, const std::string &jsonBody, ResponseCallback cb)
{
    RequestAsync("POST", path, jsonBody, std::move(cb));
}

void DeleteAsync(const std::string &path, ResponseCallback cb)
{
    RequestAsync("DELETE", path, "", std::move(cb));
}

ClientStatus GetStatus()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_status;
}

} // namespace ak::admin_client
