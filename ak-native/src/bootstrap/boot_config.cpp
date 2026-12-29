// boot_config.cpp — Parse ak_native.ini cleanly without STL dependencies
#include "boot_config.h"
#include "mod_config.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cctype>

namespace
{

void CopyStr(char *dst, size_t cap, const char *src)
{
    if (!dst || cap == 0) return;
    if (!src) { dst[0] = 0; return; }
    strncpy(dst, src, cap - 1);
    dst[cap - 1] = 0;
}

void TrimInPlace(char *s)
{
    if (!s) return;
    char *p = s;
    while (*p == ' ' || *p == '\t' || *p == '\r' || *p == '\n')
        ++p;
    if (p != s)
        memmove(s, p, strlen(p) + 1);
    size_t n = strlen(s);
    while (n > 0 && (s[n - 1] == ' ' || s[n - 1] == '\t' || s[n - 1] == '\r' || s[n - 1] == '\n'))
        s[--n] = 0;
}

void StripTrailingSlashesW(wchar_t *p)
{
    if (!p) return;
    size_t n = wcslen(p);
    while (n > 1 && (p[n - 1] == L'\\' || p[n - 1] == L'/'))
    {
        if (n == 3 && p[1] == L':') break; // keep "C:\"
        p[--n] = 0;
    }
}

int ParseBool(const char *v, int fallback)
{
    if (!v || !v[0]) return fallback;
    if (_stricmp(v, "1") == 0 || _stricmp(v, "true") == 0 ||
        _stricmp(v, "yes") == 0 || _stricmp(v, "on") == 0)
        return 1;
    if (_stricmp(v, "0") == 0 || _stricmp(v, "false") == 0 ||
        _stricmp(v, "no") == 0 || _stricmp(v, "off") == 0)
        return 0;
    return fallback;
}

int ParseToggleKey(const char *v, int fallback)
{
    if (!v || !v[0]) return fallback;
    if (_stricmp(v, "INSERT") == 0 || _stricmp(v, "INS") == 0) return VK_INSERT;
    if (_stricmp(v, "HOME") == 0)   return VK_HOME;
    if (_stricmp(v, "END") == 0)    return VK_END;
    if (_stricmp(v, "DELETE") == 0 || _stricmp(v, "DEL") == 0) return VK_DELETE;
    if (_stricmp(v, "PGUP") == 0)   return VK_PRIOR;
    if (_stricmp(v, "PGDN") == 0)   return VK_NEXT;
    if ((v[0] == 'F' || v[0] == 'f') && isdigit((unsigned char)v[1]))
    {
        int fn = atoi(v + 1);
        if (fn >= 1 && fn <= 24) return VK_F1 + (fn - 1);
    }
    char *end = nullptr;
    long parsed = strtol(v, &end, 0);
    if (end && end != v && parsed > 0 && parsed < 256)
        return (int)parsed;
    return fallback;
}

void ResolveBaseDirW(HMODULE selfMod, wchar_t *out, int cap)
{
    out[0] = 0;
    if (selfMod && GetModuleFileNameW(selfMod, out, (DWORD)cap) > 0)
    {
        wchar_t *slash = wcsrchr(out, L'\\');
        if (slash) *slash = 0;
        else out[0] = 0;
    }
    if (!out[0] && GetEnvironmentVariableW(MOD_DIR_ENV, out, (DWORD)cap) == 0)
        out[0] = 0;
    if (!out[0] && GetCurrentDirectoryW((DWORD)cap, out) == 0)
        out[0] = 0;
    if (!out[0])
        wcscpy_s(out, (size_t)cap, L".");
    StripTrailingSlashesW(out);
}

bool ParseIniFile(const wchar_t *iniPath, AkConfig *cfg)
{
    FILE *f = nullptr;
    if (_wfopen_s(&f, iniPath, L"r") != 0 || !f)
        return false;

    char line[1024];
    while (fgets(line, sizeof(line), f))
    {
        // Strip UTF-8 BOM if present on first line
        char *p = line;
        if ((unsigned char)p[0] == 0xEF && (unsigned char)p[1] == 0xBB && (unsigned char)p[2] == 0xBF)
            p += 3;

        // Strip inline comments (# or ;)
        for (char *c = p; *c; ++c)
        {
            if (*c == '#' || *c == ';')
            {
                *c = 0;
                break;
            }
        }
        TrimInPlace(p);
        if (!p[0] || p[0] == '[') continue;

        char *eq = strchr(p, '=');
        if (!eq) continue;
        *eq = 0;
        char *k = p;
        char *v = eq + 1;
        TrimInPlace(k);
        TrimInPlace(v);
        if (!k[0]) continue;

        if (_stricmp(k, "server_url") == 0)
            CopyStr(cfg->server_url, sizeof(cfg->server_url), v);
        else if (_stricmp(k, "admin_url") == 0)
            CopyStr(cfg->admin_url, sizeof(cfg->admin_url), v);
        else if (_stricmp(k, "custom_illust_dir") == 0)
            CopyStr(cfg->custom_illust_dir, sizeof(cfg->custom_illust_dir), v);
        else if (_stricmp(k, "mod_dll_path") == 0)
            CopyStr(cfg->mod_dll_path, sizeof(cfg->mod_dll_path), v);
        else if (_stricmp(k, "enable_imgui") == 0)
            cfg->enable_imgui = ParseBool(v, cfg->enable_imgui);
        else if (_stricmp(k, "enable_net_redirect") == 0)
            cfg->enable_net_redirect = ParseBool(v, cfg->enable_net_redirect);
        else if (_stricmp(k, "enable_illust_fallback") == 0)
            cfg->enable_illust_fallback = ParseBool(v, cfg->enable_illust_fallback);
        else if (_stricmp(k, "enable_battle_trainer") == 0)
            cfg->enable_battle_trainer = ParseBool(v, cfg->enable_battle_trainer);
        else if (_stricmp(k, "native_delay_ms") == 0)
        {
            int d = atoi(v);
            if (d >= 0 && d <= 60000) cfg->native_delay_ms = d;
        }
        else if (_stricmp(k, "toggle_key") == 0)
            cfg->toggle_key = ParseToggleKey(v, cfg->toggle_key);
        else if (_stricmp(k, "redirect_asset") == 0)
            cfg->redirect_asset = ParseBool(v, cfg->redirect_asset);
        else if (_stricmp(k, "net_bypass_hosts") == 0)
            CopyStr(cfg->net_bypass_hosts, sizeof(cfg->net_bypass_hosts), v);
        else if (_stricmp(k, "enable_admin_sync") == 0)
            cfg->enable_admin_sync = ParseBool(v, cfg->enable_admin_sync);
        else if (_stricmp(k, "standalone_mode") == 0)
            cfg->standalone_mode = ParseBool(v, cfg->standalone_mode);
    }

    fclose(f);
    if (cfg->standalone_mode != 0)
    {
        cfg->enable_net_redirect = 0;
        cfg->enable_admin_sync = 0;
        cfg->enable_battle_trainer = 0;
    }
    return true;
}

} // namespace

void BootConfigInitDefaults(AkConfig *cfg)
{
    if (!cfg) return;
    memset(cfg, 0, sizeof(*cfg));
    CopyStr(cfg->server_url, sizeof(cfg->server_url), "http://127.0.0.1:8443");
    CopyStr(cfg->admin_url, sizeof(cfg->admin_url), "http://127.0.0.1:8444");
    CopyStr(cfg->custom_illust_dir, sizeof(cfg->custom_illust_dir), "assets/custom_illusts");
    CopyStr(cfg->mod_dll_path, sizeof(cfg->mod_dll_path), "ak_mod.dll");
    CopyStr(cfg->base_dir, sizeof(cfg->base_dir), ".");
    cfg->enable_imgui = 1;
    cfg->enable_net_redirect = 1;
    cfg->enable_illust_fallback = 1;
    cfg->enable_battle_trainer = 1;
    cfg->native_delay_ms = 1500;
    cfg->toggle_key = VK_INSERT;
    cfg->redirect_asset = 0;
    cfg->net_bypass_hosts[0] = 0;
    cfg->enable_admin_sync = 1;
    cfg->standalone_mode = 0;
}

bool BootConfigLoad(HMODULE selfMod, AkConfig *cfg, char *loadedPathUtf8, int loadedPathCap)
{
    if (!cfg) return false;
    BootConfigInitDefaults(cfg);
    if (loadedPathUtf8 && loadedPathCap > 0) loadedPathUtf8[0] = 0;

    wchar_t baseW[MAX_PATH] = { 0 };
    ResolveBaseDirW(selfMod, baseW, MAX_PATH);
    WideCharToMultiByte(CP_UTF8, 0, baseW, -1, cfg->base_dir, (int)sizeof(cfg->base_dir), nullptr, nullptr);
    if (!cfg->base_dir[0])
        CopyStr(cfg->base_dir, sizeof(cfg->base_dir), ".");

    // Candidate directories in priority order: DLL dir -> AK_NATIVE_DIR -> CWD
    wchar_t dirs[3][MAX_PATH] = {};
    int nDirs = 0;
    wcscpy_s(dirs[nDirs++], MAX_PATH, baseW);

    wchar_t envW[MAX_PATH] = { 0 };
    if (GetEnvironmentVariableW(MOD_DIR_ENV, envW, MAX_PATH) > 0 && envW[0])
    {
        StripTrailingSlashesW(envW);
        wcscpy_s(dirs[nDirs++], MAX_PATH, envW);
    }

    wchar_t cwdW[MAX_PATH] = { 0 };
    if (GetCurrentDirectoryW(MAX_PATH, cwdW) > 0 && cwdW[0])
    {
        StripTrailingSlashesW(cwdW);
        wcscpy_s(dirs[nDirs++], MAX_PATH, cwdW);
    }

    for (int i = 0; i < nDirs; ++i)
    {
        wchar_t iniW[MAX_PATH] = { 0 };
        _snwprintf_s(iniW, MAX_PATH, _TRUNCATE, L"%s\\%s", dirs[i], MOD_CONFIG_INI);
        DWORD attr = GetFileAttributesW(iniW);
        if (attr == INVALID_FILE_ATTRIBUTES || (attr & FILE_ATTRIBUTE_DIRECTORY))
            continue;
        if (ParseIniFile(iniW, cfg))
        {
            if (loadedPathUtf8 && loadedPathCap > 0)
            {
                WideCharToMultiByte(CP_UTF8, 0, iniW, -1, loadedPathUtf8, loadedPathCap, nullptr, nullptr);
            }
            return true;
        }
    }
    return false;
}

const char *BootVkToName(int vk, char *buf, int cap)
{
    if (!buf || cap <= 0) return "";
    switch (vk)
    {
    case VK_INSERT: CopyStr(buf, (size_t)cap, "INSERT"); return buf;
    case VK_HOME:   CopyStr(buf, (size_t)cap, "HOME");   return buf;
    case VK_END:    CopyStr(buf, (size_t)cap, "END");    return buf;
    case VK_DELETE: CopyStr(buf, (size_t)cap, "DELETE"); return buf;
    case VK_PRIOR:  CopyStr(buf, (size_t)cap, "PGUP");   return buf;
    case VK_NEXT:   CopyStr(buf, (size_t)cap, "PGDN");   return buf;
    default: break;
    }
    if (vk >= VK_F1 && vk <= VK_F24)
    {
        _snprintf_s(buf, (size_t)cap, _TRUNCATE, "F%d", vk - VK_F1 + 1);
        return buf;
    }
    _snprintf_s(buf, (size_t)cap, _TRUNCATE, "0x%02X", vk & 0xFF);
    return buf;
}
