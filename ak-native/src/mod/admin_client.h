// admin_client.h — WinHTTP client for local ArknightsCS Admin/GM API (:8444)
// ============================================================================
// Never call synchronous Get/PostJson/Delete on the DX11 render thread!
// Use GetAsync / PostJsonAsync / DeleteAsync from ImGui handlers; results are
// stored safely and callbacks run on the dedicated background HTTP worker.
// ============================================================================
#pragma once

#include <functional>
#include <string>

namespace ak::admin_client {

struct HttpResponse {
    bool        ok = false;
    int         status_code = 0;
    std::string body;
    std::string error;
};

struct ClientStatus {
    std::string admin_url;
    bool        busy = false;
    bool        last_ok = false;
    int         last_status_code = 0;
    std::string last_method;
    std::string last_endpoint;
    std::string last_body;
    std::string last_error;
};

bool         Init(const std::string &adminUrl);
void         Shutdown();
bool         IsShutdownClean();
void         SetAdminUrl(const std::string &adminUrl);
std::string  GetAdminUrl();

// Percent-encode a UTF-8 string for URL query parameters or path segments
std::string  UrlEncode(const std::string &utf8);

// Blocking WinHTTP calls (call ONLY from worker / non-render threads)
HttpResponse Request(const std::string &method, const std::string &path,
                     const std::string &jsonBody = "");
HttpResponse Get(const std::string &path);
HttpResponse PostJson(const std::string &path, const std::string &jsonBody);
HttpResponse Delete(const std::string &path);

// Non-blocking async dispatch (safe from ImGui render thread)
using ResponseCallback = std::function<void(const HttpResponse &)>;
void         RequestAsync(const std::string &method, const std::string &path,
                          const std::string &jsonBody, ResponseCallback cb = nullptr);
void         GetAsync(const std::string &path, ResponseCallback cb = nullptr);
void         PostJsonAsync(const std::string &path, const std::string &jsonBody,
                           ResponseCallback cb = nullptr);
void         DeleteAsync(const std::string &path, ResponseCallback cb = nullptr);

ClientStatus GetStatus();

} // namespace ak::admin_client
