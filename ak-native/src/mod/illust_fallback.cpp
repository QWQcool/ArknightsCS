// illust_fallback.cpp — Native IL2CPP illust fallback & local RGBA PNG sprite loader
#include "illust_fallback.h"
#include "mini_json.h"
#include "core/log.h"

#include "hook/il2cpp_hook.h"
#include "il2cpp/il2cpp_runtime.h"

#include <windows.h>

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <deque>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <unordered_map>
#include <vector>

namespace fs = std::filesystem;
namespace ir = il2cpp::runtime;
namespace ih = il2cpp::hook;

namespace ak::illust_fallback {

namespace {

constexpr size_t kMaxRecentEvents = 30;
constexpr uint32_t kFieldAttributeStatic = 0x0010;

struct SpriteCacheEntry {
    Il2CppObject *sprite = nullptr;
    uint32_t      tex_handle = 0;
    uint32_t      sprite_handle = 0;
    int           width = 0;
    int           height = 0;
};

struct ActiveLoad {
    bool        valid = false;
    std::string char_id;
    std::string illust_id;
    bool        was_missing = false;
};

thread_local ActiveLoad t_activeLoad;
thread_local bool       t_inABLoad = false;
thread_local bool       t_inCtrlLoad = false;

struct ScopedBoolFlag {
    bool &flag;
    explicit ScopedBoolFlag(bool &f) : flag(f) { flag = true; }
    ~ScopedBoolFlag() { flag = false; }
    ScopedBoolFlag(const ScopedBoolFlag &) = delete;
    ScopedBoolFlag &operator=(const ScopedBoolFlag &) = delete;
};

struct ScopedActiveLoadReset {
    ActiveLoad &slot;
    explicit ScopedActiveLoadReset(ActiveLoad &s) : slot(s) { slot = ActiveLoad{}; }
    ~ScopedActiveLoadReset() { slot = ActiveLoad{}; }
    ScopedActiveLoadReset(const ScopedActiveLoadReset &) = delete;
    ScopedActiveLoadReset &operator=(const ScopedActiveLoadReset &) = delete;
};

std::mutex                                          g_mu;
Config                                              g_cfg;
Status                                              g_status;
std::string                                         g_baseDir;
std::string                                         g_iniCustomDir;
std::atomic<bool>                                   g_enabled{true};
std::unordered_map<std::string, SpriteCacheEntry>   g_spriteCache;
std::vector<uint32_t>                               g_pendingFreeHandles;
std::deque<IllustEvent>                             g_events;
std::atomic<int>                                    g_inFlightDetours{0};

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

// Cached IL2CPP method pointers & detours
using ABLoadInstanceFn = Il2CppObject *(*)(Il2CppObject *self, Il2CppString *pathStr, const MethodInfo *method);
using ABLoadStaticFn   = Il2CppObject *(*)(Il2CppString *pathStr, const MethodInfo *method);
using CtrlLoadInstFn   = Il2CppObject *(*)(Il2CppObject *self, void *skinArg, Il2CppObject *parent, const MethodInfo *method);
using CtrlLoadStaticFn = Il2CppObject *(*)(void *skinArg, Il2CppObject *parent, const MethodInfo *method);

void *g_origABLoadInstRaw   = nullptr;
void *g_origABLoadStaticRaw = nullptr;
void *g_origCtrlInstRaw     = nullptr;
void *g_origCtrlStaticRaw   = nullptr;

MethodInfo      *g_miCheckExists    = nullptr;
bool             g_checkExistsInst  = true;

Il2CppClass     *g_skinClass        = nullptr;
bool             g_skinIsValueType  = true;
int32_t          g_skinValueSize    = 0;

// Cached UnityEngine classes/methods for PNG -> Sprite
Il2CppClass     *g_clsByte          = nullptr;
Il2CppClass     *g_clsTex2D         = nullptr;
Il2CppClass     *g_clsImgConv       = nullptr;
Il2CppClass     *g_clsSprite        = nullptr;
MethodInfo      *g_miTexCtor        = nullptr;
MethodInfo      *g_miTexWidth       = nullptr;
MethodInfo      *g_miTexHeight      = nullptr;
MethodInfo      *g_miLoadImage      = nullptr;
MethodInfo      *g_miSpriteCreate4  = nullptr;
MethodInfo      *g_miSpriteCreate8  = nullptr;
MethodInfo      *g_miImgSetSprite   = nullptr;
MethodInfo      *g_miImgSetMaterial = nullptr;
MethodInfo      *g_miImgSetAspect   = nullptr;

// Optional cached RectTransform APIs for custom PNG transforms (strictly guarded)
MethodInfo      *g_miImgGetRectTransform = nullptr;
MethodInfo      *g_miRtGetAnchoredPos    = nullptr;
MethodInfo      *g_miRtSetAnchoredPos    = nullptr;
MethodInfo      *g_miRtSetLocalScale     = nullptr;
bool             g_rtApiChecked          = false;
bool             g_rtApiReady            = false;

// ---- UTF-8 / Path helpers ----

std::wstring Utf8ToWide(const std::string &s)
{
    if (s.empty()) return L"";
    int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0);
    if (n <= 0) return L"";
    std::wstring w((size_t)n, L'\0');
    MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), w.data(), n);
    return w;
}

std::string WideToUtf8(const std::wstring &w)
{
    if (w.empty()) return "";
    int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), nullptr, 0, nullptr, nullptr);
    if (n <= 0) return "";
    std::string s((size_t)n, '\0');
    WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), s.data(), n, nullptr, nullptr);
    return s;
}

std::string NowTimeStr()
{
    SYSTEMTIME st;
    GetLocalTime(&st);
    char buf[16];
    _snprintf_s(buf, sizeof(buf), _TRUNCATE, "%02u:%02u:%02u", st.wHour, st.wMinute, st.wSecond);
    return std::string(buf);
}

void PushEventLocked(const std::string &kind, const std::string &illustId, const std::string &detail)
{
    g_events.push_front(IllustEvent{NowTimeStr(), kind, illustId, detail});
    while (g_events.size() > kMaxRecentEvents)
        g_events.pop_back();
    if (!illustId.empty())
        g_status.last_illust = illustId;
}

void PushEvent(const std::string &kind, const std::string &illustId, const std::string &detail)
{
    std::lock_guard<std::mutex> lk(g_mu);
    PushEventLocked(kind, illustId, detail);
}

bool FileExistsUtf8(const std::string &pathUtf8)
{
    if (pathUtf8.empty()) return false;
    std::error_code ec;
    return fs::is_regular_file(fs::path(Utf8ToWide(pathUtf8)), ec);
}

bool DirExistsUtf8(const std::string &pathUtf8)
{
    if (pathUtf8.empty()) return false;
    std::error_code ec;
    return fs::is_directory(fs::path(Utf8ToWide(pathUtf8)), ec);
}

std::string ResolvePathFromBase(const std::string &baseDir, const std::string &relOrAbs)
{
    if (relOrAbs.empty()) return "";
    fs::path p(Utf8ToWide(relOrAbs));
    if (p.is_absolute()) return WideToUtf8(p.lexically_normal().wstring());
    if (!baseDir.empty())
    {
        fs::path b(Utf8ToWide(baseDir));
        fs::path c1 = (b / p).lexically_normal();
        std::error_code ec;
        if (fs::exists(c1, ec)) return WideToUtf8(c1.wstring());
        // Walk up up to 2 parents so ak-native/build can locate repo-root assets/custom_illusts
        fs::path up1 = (b.parent_path() / p).lexically_normal();
        if (fs::exists(up1, ec)) return WideToUtf8(up1.wstring());
        fs::path up2 = (b.parent_path().parent_path() / p).lexically_normal();
        if (fs::exists(up2, ec)) return WideToUtf8(up2.wstring());
        return WideToUtf8(c1.wstring());
    }
    return WideToUtf8(p.lexically_normal().wstring());
}

bool ReadFileToString(const std::string &pathUtf8, std::string &out)
{
    std::ifstream f(fs::path(Utf8ToWide(pathUtf8)), std::ios::binary);
    if (!f) return false;
    f.seekg(0, std::ios::end);
    std::streamoff sz = f.tellg();
    if (sz < 0 || sz > 32 * 1024 * 1024) return false;
    f.seekg(0, std::ios::beg);
    out.resize((size_t)sz);
    if (sz > 0)
        f.read(out.data(), sz);
    return f.good() || f.eof();
}

bool ReadFileToBytes(const std::string &pathUtf8, std::vector<uint8_t> &out)
{
    std::ifstream f(fs::path(Utf8ToWide(pathUtf8)), std::ios::binary);
    if (!f) return false;
    f.seekg(0, std::ios::end);
    std::streamoff sz = f.tellg();
    if (sz <= 0 || sz > 32 * 1024 * 1024) return false;
    f.seekg(0, std::ios::beg);
    out.resize((size_t)sz);
    f.read((char *)out.data(), sz);
    return f.good() || f.eof();
}

bool EndsWithNoCase(const std::string &s, const char *suffix)
{
    size_t slen = std::strlen(suffix);
    if (s.size() < slen) return false;
    size_t off = s.size() - slen;
    for (size_t i = 0; i < slen; ++i)
    {
        if (std::tolower((unsigned char)s[off + i]) != std::tolower((unsigned char)suffix[i]))
            return false;
    }
    return true;
}

bool StartsWithNoCase(const std::string &s, const char *prefix)
{
    size_t plen = std::strlen(prefix);
    if (s.size() < plen) return false;
    for (size_t i = 0; i < plen; ++i)
    {
        if (std::tolower((unsigned char)s[i]) != std::tolower((unsigned char)prefix[i]))
            return false;
    }
    return true;
}

void ScanDiscoveredPngsLocked()
{
    g_status.discovered_pngs.clear();
    if (g_cfg.custom_illust_dir.empty() || !DirExistsUtf8(g_cfg.custom_illust_dir))
        return;

    std::error_code ec;
    for (const auto &entry : fs::directory_iterator(fs::path(Utf8ToWide(g_cfg.custom_illust_dir)), ec))
    {
        if (ec) break;
        if (!entry.is_regular_file(ec)) continue;
        std::string fname = WideToUtf8(entry.path().filename().wstring());
        if (!EndsWithNoCase(fname, ".png")) continue;
        uint64_t fsz = (uint64_t)entry.file_size(ec);
        g_status.discovered_pngs.push_back(DiscoveredPng{std::move(fname), fsz});
    }
    std::sort(g_status.discovered_pngs.begin(), g_status.discovered_pngs.end(),
              [](const DiscoveredPng &a, const DiscoveredPng &b) { return a.filename < b.filename; });
}

void LoadJsonConfigLocked(bool iniEnabled)
{
    Config cfg;
    cfg.enabled = iniEnabled;
    cfg.custom_illust_dir = ResolvePathFromBase(g_baseDir, g_iniCustomDir.empty() ? "assets/custom_illusts" : g_iniCustomDir);
    cfg.overrides["illust_char_618_acrbot_2"] = "_placeholder.png";

    // Candidate JSON config files in priority order
    std::vector<std::string> candidates;
    if (!cfg.custom_illust_dir.empty())
    {
        fs::path p = fs::path(Utf8ToWide(cfg.custom_illust_dir)) / L"illust_fallback.json";
        candidates.push_back(WideToUtf8(p.lexically_normal().wstring()));
    }
    candidates.push_back(ResolvePathFromBase(g_baseDir, "patches/illust_fallback.json"));

    std::string chosenPath;
    std::string rawJson;
    for (const auto &cand : candidates)
    {
        if (FileExistsUtf8(cand) && ReadFileToString(cand, rawJson))
        {
            chosenPath = cand;
            break;
        }
    }

    if (!chosenPath.empty())
    {
        ak::json::Value root;
        std::string parseErr;
        if (ak::json::Parse(rawJson, root, &parseErr) && root.IsObject())
        {
            cfg.config_path = chosenPath;
            if (root.Has("enabled"))
                cfg.enabled = iniEnabled && root.GetBool("enabled", true);
            std::string e1 = root.GetString("default_fallback_e1");
            if (!e1.empty()) cfg.default_fallback_e1 = e1;
            std::string e2 = root.GetString("default_fallback_e2");
            if (!e2.empty()) cfg.default_fallback_e2 = e2;
            std::string jsonDir = root.GetString("custom_illust_dir");
            if (!jsonDir.empty() && !DirExistsUtf8(cfg.custom_illust_dir))
            {
                std::string resolved = ResolvePathFromBase(g_baseDir, jsonDir);
                if (DirExistsUtf8(resolved))
                    cfg.custom_illust_dir = resolved;
            }
            cfg.missing_use_placeholder_png = root.GetBool("missing_use_placeholder_png", false);
            std::string ph = root.GetString("placeholder_png");
            if (!ph.empty()) cfg.placeholder_png = ph;

            if (const auto *ov = root.GetObj("overrides"))
            {
                cfg.overrides.clear();
                for (const auto &[k, val] : *ov)
                {
                    if (val.IsString() && !val.s_val.empty())
                        cfg.overrides[k] = val.s_val;
                }
            }
            if (const auto *tr = root.GetObj("transforms"))
            {
                cfg.transforms.clear();
                for (const auto &[k, val] : *tr)
                {
                    if (k.empty() || !val.IsObject())
                        continue;
                    IllustTransform t;
                    float ox = val.GetFloat("offset_x", 0.0f);
                    float oy = val.GetFloat("offset_y", 0.0f);
                    float sc = val.GetFloat("scale", 1.0f);
                    if (std::isfinite(ox)) t.offset_x = std::clamp(ox, -4096.0f, 4096.0f);
                    if (std::isfinite(oy)) t.offset_y = std::clamp(oy, -4096.0f, 4096.0f);
                    if (std::isfinite(sc) && sc > 0.0f) t.scale = std::clamp(sc, 0.05f, 10.0f);
                    t.flip_x = val.GetBool("flip_x", false);
                    cfg.transforms[k] = t;
                }
            }
            Log("[illust_fallback] loaded config from %s (overrides=%d, transforms=%d)",
                chosenPath.c_str(), (int)cfg.overrides.size(), (int)cfg.transforms.size());
        }
        else
        {
            Log("[illust_fallback] WARN: failed to parse %s: %s", chosenPath.c_str(), parseErr.c_str());
        }
    }
    else
    {
        Log("[illust_fallback] no illust_fallback.json found; using built-in Amiya defaults");
    }

    g_cfg = std::move(cfg);
    g_enabled.store(g_cfg.enabled);
    g_status.enabled = g_cfg.enabled;
    g_status.config_path = g_cfg.config_path;
    g_status.custom_dir = g_cfg.custom_illust_dir;
    g_status.default_e1 = g_cfg.default_fallback_e1;
    g_status.default_e2 = g_cfg.default_fallback_e2;
    g_status.missing_use_placeholder_png = g_cfg.missing_use_placeholder_png;
    g_status.placeholder_png = g_cfg.placeholder_png;
    g_status.overrides = g_cfg.overrides;
    g_status.transforms = g_cfg.transforms;
    g_status.transform_count = g_cfg.transforms.size();
    ScanDiscoveredPngsLocked();
}

// Match: ^arts/characters/([^/]+)/(illust_[^/]+)$ (case-insensitive)
bool ParseCharacterIllustPath(const std::string &rawPath, std::string &outCharId, std::string &outIllustId)
{
    static constexpr const char kPrefix[] = "arts/characters/";
    static constexpr size_t kPrefixLen = sizeof(kPrefix) - 1;
    if (!StartsWithNoCase(rawPath, kPrefix))
        return false;

    size_t slash = rawPath.find('/', kPrefixLen);
    if (slash == std::string::npos || slash == kPrefixLen)
        return false;
    // Reject deeper subpaths
    if (rawPath.find('/', slash + 1) != std::string::npos)
        return false;

    std::string charId = rawPath.substr(kPrefixLen, slash - kPrefixLen);
    std::string illustId = rawPath.substr(slash + 1);
    if (charId.empty() || !StartsWithNoCase(illustId, "illust_"))
        return false;

    outCharId = std::move(charId);
    outIllustId = std::move(illustId);
    return true;
}

// ---- IL2CPP Reflection Helpers ----

bool TypeNameMatches(Il2CppType *t, const char *expected)
{
    if (!expected || !*expected) return true;
    Il2CppApi &api = ir::Api();
    if (!t || !api.il2cpp_type_get_name) return true;
    const char *nm = api.il2cpp_type_get_name(t);
    if (!nm) return false;
    if (std::strcmp(nm, expected) == 0) return true;
    // Handle ref/byref suffix '&' or namespace-stripped matches
    std::string s(nm);
    if (!s.empty() && s.back() == '&') s.pop_back();
    return s == expected;
}

// Enumerate methods across class + base hierarchy, skipping generic definitions and null code pointers.
MethodInfo *FindConcreteMethod(Il2CppClass *klass, const char *name, int paramCount,
                               const char *const *paramTypeNames = nullptr)
{
    Il2CppApi &api = ir::Api();
    if (!klass || !name || !api.il2cpp_class_get_methods)
        return nullptr;

    for (Il2CppClass *cur = klass; cur != nullptr;
         cur = api.il2cpp_class_get_parent ? api.il2cpp_class_get_parent(cur) : nullptr)
    {
        void *iter = nullptr;
        while (MethodInfo *m = api.il2cpp_class_get_methods(cur, &iter))
        {
            const char *mn = api.il2cpp_method_get_name ? api.il2cpp_method_get_name(m) : nullptr;
            if (!mn || std::strcmp(mn, name) != 0)
                continue;
            if (paramCount >= 0 && api.il2cpp_method_get_param_count)
            {
                if ((int)api.il2cpp_method_get_param_count(m) != paramCount)
                    continue;
            }
            if (api.il2cpp_method_is_generic && api.il2cpp_method_is_generic(m))
                continue;
            if (((MethodInfoHeader *)m)->methodPointer == nullptr)
                continue;

            if (paramTypeNames && paramCount > 0 && api.il2cpp_method_get_param)
            {
                bool allOk = true;
                for (int i = 0; i < paramCount; ++i)
                {
                    if (!paramTypeNames[i]) continue;
                    Il2CppType *pt = api.il2cpp_method_get_param(m, (uint32_t)i);
                    if (!TypeNameMatches(pt, paramTypeNames[i]))
                    {
                        allOk = false;
                        break;
                    }
                }
                if (!allOk) continue;
            }
            return m;
        }
    }
    return nullptr;
}

Il2CppObject *InvokeChecked(MethodInfo *method, void *obj, void **params, std::string *errOut = nullptr)
{
    Il2CppApi &api = ir::Api();
    if (!method || !api.il2cpp_runtime_invoke)
    {
        if (errOut) *errOut = "il2cpp_runtime_invoke unavailable";
        return nullptr;
    }
    Il2CppException *exc = nullptr;
    Il2CppObject *ret = api.il2cpp_runtime_invoke(method, obj, params, &exc);
    if (exc)
    {
        if (errOut)
        {
            char msg[256] = {};
            if (api.il2cpp_format_exception)
                api.il2cpp_format_exception(exc, msg, (int)sizeof(msg) - 1);
            *errOut = msg[0] ? std::string(msg) : "managed exception";
        }
        return nullptr;
    }
    return ret;
}

std::string ReadStringFieldAt(void *basePtr, Il2CppClass *cls, FieldInfo *field, bool isValueType, int32_t valSize)
{
    Il2CppApi &api = ir::Api();
    if (!basePtr || !cls || !field || !api.il2cpp_field_get_offset) return "";
    size_t off = api.il2cpp_field_get_offset(field);
    if (isValueType)
    {
        if (off < sizeof(Il2CppObject)) return "";
        off -= sizeof(Il2CppObject);
        if (valSize > 0 && off + sizeof(void *) > (size_t)valSize) return "";
    }
    void *slot = (uint8_t *)basePtr + off;
    if (IsBadReadPtr(slot, sizeof(void *))) return "";
    Il2CppObject *strObj = nullptr;
    std::memcpy(&strObj, slot, sizeof(strObj));
    if (!strObj || IsBadReadPtr(strObj, sizeof(Il2CppObject))) return "";
    return ir::DotNetStringToUtf8(strObj);
}

void ExtractSkinIds(void *skinArg, std::string &outCharId, std::string &outIllustId)
{
    outCharId.clear();
    outIllustId.clear();
    if (!skinArg || !g_skinClass) return;
    // If CharUISkinStruct were a tiny <=8B struct passed by value in register, don't dereference it
    if (g_skinIsValueType && (g_skinValueSize == 1 || g_skinValueSize == 2 ||
                              g_skinValueSize == 4 || g_skinValueSize == 8))
        return;

    Il2CppApi &api = ir::Api();
    auto readByName = [&](const char *fname) -> std::string {
        if (!api.il2cpp_class_get_field_from_name) return "";
        FieldInfo *f = api.il2cpp_class_get_field_from_name(g_skinClass, fname);
        if (!f) return "";
        return ReadStringFieldAt(skinArg, g_skinClass, f, g_skinIsValueType, g_skinValueSize);
    };

    outCharId   = readByName("charId");
    outIllustId = readByName("illustId");
    std::string skinId = readByName("skinId");
    if (outCharId.empty() && !skinId.empty())
    {
        size_t cut = skinId.find_first_of("#@");
        outCharId = (cut == std::string::npos) ? skinId : skinId.substr(0, cut);
    }

    if ((outCharId.empty() || outIllustId.empty()) && api.il2cpp_class_get_fields)
    {
        void *iter = nullptr;
        while (FieldInfo *f = api.il2cpp_class_get_fields(g_skinClass, &iter))
        {
            if (api.il2cpp_field_get_flags && (api.il2cpp_field_get_flags(f) & kFieldAttributeStatic))
                continue;
            Il2CppType *ft = api.il2cpp_field_get_type ? api.il2cpp_field_get_type(f) : nullptr;
            if (!TypeNameMatches(ft, "System.String"))
                continue;
            std::string s = ReadStringFieldAt(skinArg, g_skinClass, f, g_skinIsValueType, g_skinValueSize);
            if (s.empty()) continue;
            if (outIllustId.empty() && StartsWithNoCase(s, "illust_"))
            {
                outIllustId = s;
            }
            else if (outCharId.empty() && StartsWithNoCase(s, "char_"))
            {
                size_t cut = s.find_first_of("#@");
                outCharId = (cut == std::string::npos) ? s : s.substr(0, cut);
            }
        }
    }
}

bool EnsureUnitySpriteApiResolved()
{
    if (g_clsTex2D && g_miTexCtor && g_miLoadImage && (g_miSpriteCreate4 || g_miSpriteCreate8))
        return true;

    Il2CppApi &api = ir::Api();
    if (!g_clsByte)
    {
        if (api.il2cpp_get_corlib && api.il2cpp_class_from_name)
            g_clsByte = api.il2cpp_class_from_name(api.il2cpp_get_corlib(), "System", "Byte");
        if (!g_clsByte)
            g_clsByte = ir::FindClass("System.Byte");
    }
    if (!g_clsTex2D)   g_clsTex2D   = ir::FindClass("UnityEngine.Texture2D");
    if (!g_clsImgConv) g_clsImgConv = ir::FindClass("UnityEngine.ImageConversion");
    if (!g_clsSprite)  g_clsSprite  = ir::FindClass("UnityEngine.Sprite");

    if (!g_clsByte || !g_clsTex2D || !g_clsImgConv || !g_clsSprite)
        return false;

    if (!g_miTexCtor)
    {
        const char *ctorParams[2] = {"System.Int32", "System.Int32"};
        g_miTexCtor = FindConcreteMethod(g_clsTex2D, ".ctor", 2, ctorParams);
    }
    if (!g_miTexWidth)  g_miTexWidth  = FindConcreteMethod(g_clsTex2D, "get_width", 0);
    if (!g_miTexHeight) g_miTexHeight = FindConcreteMethod(g_clsTex2D, "get_height", 0);
    if (!g_miLoadImage)
    {
        const char *loadParams[3] = {"UnityEngine.Texture2D", "System.Byte[]", "System.Boolean"};
        g_miLoadImage = FindConcreteMethod(g_clsImgConv, "LoadImage", 3, loadParams);
        if (!g_miLoadImage)
            g_miLoadImage = FindConcreteMethod(g_clsImgConv, "LoadImage", 3);
    }
    if (!g_miSpriteCreate4)
    {
        const char *c4Params[4] = {"UnityEngine.Texture2D", "UnityEngine.Rect", "UnityEngine.Vector2", "System.Single"};
        g_miSpriteCreate4 = FindConcreteMethod(g_clsSprite, "Create", 4, c4Params);
    }
    if (!g_miSpriteCreate8)
        g_miSpriteCreate8 = FindConcreteMethod(g_clsSprite, "CreateSprite_Injected", 8);

    return g_miTexCtor && g_miTexWidth && g_miTexHeight && g_miLoadImage &&
           (g_miSpriteCreate4 || g_miSpriteCreate8);
}

bool EnsureImageSettersResolved(Il2CppObject *imgObj)
{
    if (g_miImgSetSprite) return true;
    Il2CppApi &api = ir::Api();
    Il2CppClass *imgCls = nullptr;
    if (imgObj)
        imgCls = api.il2cpp_object_get_class ? api.il2cpp_object_get_class(imgObj) : imgObj->klass;
    if (!imgCls)
        imgCls = ir::FindClass("UnityEngine.UI.Image");
    if (!imgCls) return false;

    g_miImgSetSprite   = FindConcreteMethod(imgCls, "set_sprite", 1);
    g_miImgSetMaterial = FindConcreteMethod(imgCls, "set_material", 1);
    g_miImgSetAspect   = FindConcreteMethod(imgCls, "set_preserveAspect", 1);
    return g_miImgSetSprite != nullptr;
}

bool EnsureRectTransformApiResolved(Il2CppObject *imgObj)
{
    if (g_rtApiChecked)
        return g_rtApiReady;
    g_rtApiChecked = true;
    g_rtApiReady = false;

    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_class_value_size || !api.il2cpp_object_unbox)
        return false;

    Il2CppClass *vec2Cls = ir::FindClass("UnityEngine.Vector2");
    Il2CppClass *vec3Cls = ir::FindClass("UnityEngine.Vector3");
    if (!vec2Cls || !vec3Cls)
        return false;

    uint32_t align2 = 0, align3 = 0;
    int32_t sz2 = api.il2cpp_class_value_size(vec2Cls, &align2);
    int32_t sz3 = api.il2cpp_class_value_size(vec3Cls, &align3);
    if (sz2 != 8 || sz3 != 12)
        return false;

    Il2CppClass *imgCls = nullptr;
    if (imgObj)
        imgCls = api.il2cpp_object_get_class ? api.il2cpp_object_get_class(imgObj) : imgObj->klass;
    if (!imgCls)
        imgCls = ir::FindClass("UnityEngine.UI.Image");
    Il2CppClass *rtCls = ir::FindClass("UnityEngine.RectTransform");
    if (!imgCls || !rtCls)
        return false;

    const char *vec2Param[1] = {"UnityEngine.Vector2"};
    const char *vec3Param[1] = {"UnityEngine.Vector3"};
    g_miImgGetRectTransform = FindConcreteMethod(imgCls, "get_rectTransform", 0);
    g_miRtGetAnchoredPos    = FindConcreteMethod(rtCls, "get_anchoredPosition", 0);
    g_miRtSetAnchoredPos    = FindConcreteMethod(rtCls, "set_anchoredPosition", 1, vec2Param);
    g_miRtSetLocalScale     = FindConcreteMethod(rtCls, "set_localScale", 1, vec3Param);

    g_rtApiReady = (g_miImgGetRectTransform != nullptr) &&
                   (g_miRtSetLocalScale != nullptr || (g_miRtGetAnchoredPos != nullptr && g_miRtSetAnchoredPos != nullptr));
    return g_rtApiReady;
}

bool LookupIllustTransform(const std::string &charId, const std::string &illustId,
                           const std::string &pngFilename, IllustTransform &outTr)
{
    std::lock_guard<std::mutex> lk(g_mu);
    if (g_cfg.transforms.empty())
        return false;
    if (!illustId.empty())
    {
        auto it = g_cfg.transforms.find(illustId);
        if (it != g_cfg.transforms.end()) { outTr = it->second; return true; }
    }
    if (!charId.empty())
    {
        auto it = g_cfg.transforms.find(charId);
        if (it != g_cfg.transforms.end()) { outTr = it->second; return true; }
    }
    if (!pngFilename.empty())
    {
        auto it = g_cfg.transforms.find(pngFilename);
        if (it != g_cfg.transforms.end()) { outTr = it->second; return true; }
    }
    return false;
}

bool IsIdentityTransform(const IllustTransform &t)
{
    return std::fabs(t.offset_x) < 1e-3f &&
           std::fabs(t.offset_y) < 1e-3f &&
           std::fabs(t.scale - 1.0f) < 1e-3f &&
           !t.flip_x;
}

bool ApplyTransformToImageIfSafe(Il2CppObject *img, const IllustTransform &tr, std::string &detailOut)
{
    if (!img || IsIdentityTransform(tr))
        return false;
    if (!EnsureRectTransformApiResolved(img) || !g_miImgGetRectTransform)
        return false;

    std::string excErr;
    Il2CppObject *rt = InvokeChecked(g_miImgGetRectTransform, img, nullptr, &excErr);
    if (!rt || !excErr.empty())
        return false;

    bool appliedAny = false;
    if (g_miRtSetLocalScale && (std::fabs(tr.scale - 1.0f) >= 1e-3f || tr.flip_x))
    {
        float sx = tr.flip_x ? -tr.scale : tr.scale;
        alignas(16) float scaleVec[4] = { sx, tr.scale, 1.0f, 0.0f };
        void *scaleArgs[1] = { scaleVec };
        excErr.clear();
        InvokeChecked(g_miRtSetLocalScale, rt, scaleArgs, &excErr);
        if (excErr.empty())
            appliedAny = true;
    }

    if (g_miRtGetAnchoredPos && g_miRtSetAnchoredPos &&
        (std::fabs(tr.offset_x) >= 1e-3f || std::fabs(tr.offset_y) >= 1e-3f))
    {
        excErr.clear();
        Il2CppObject *posObj = InvokeChecked(g_miRtGetAnchoredPos, rt, nullptr, &excErr);
        if (posObj && excErr.empty() && ir::Api().il2cpp_object_unbox)
        {
            const float *curPos = (const float *)ir::Api().il2cpp_object_unbox(posObj);
            if (curPos && !IsBadReadPtr(curPos, 2 * sizeof(float)) &&
                std::isfinite(curPos[0]) && std::isfinite(curPos[1]))
            {
                alignas(16) float nextPos[4] = { curPos[0] + tr.offset_x, curPos[1] + tr.offset_y, 0.0f, 0.0f };
                void *posArgs[1] = { nextPos };
                excErr.clear();
                InvokeChecked(g_miRtSetAnchoredPos, rt, posArgs, &excErr);
                if (excErr.empty())
                    appliedAny = true;
            }
        }
    }

    if (appliedAny)
    {
        char tBuf[128];
        _snprintf_s(tBuf, sizeof(tBuf), _TRUNCATE, " [dx=%.1f dy=%.1f s=%.2f%s]",
                    tr.offset_x, tr.offset_y, tr.scale, tr.flip_x ? " flipX" : "");
        detailOut = tBuf;
    }
    return appliedAny;
}

bool LoadCustomSpriteOnMainThread(const std::string &pngPath, SpriteCacheEntry &outEntry, std::string &errOut)
{
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_spriteCache.find(pngPath);
        if (it != g_spriteCache.end() && it->second.sprite != nullptr)
        {
            outEntry = it->second;
            return true;
        }
    }

    if (!EnsureUnitySpriteApiResolved())
    {
        errOut = "UnityEngine Texture2D/ImageConversion/Sprite APIs unavailable";
        return false;
    }

    std::vector<uint8_t> pngBytes;
    if (!ReadFileToBytes(pngPath, pngBytes) || pngBytes.empty())
    {
        errOut = "Failed to read PNG file: " + pngPath;
        return false;
    }

    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_array_new || !api.il2cpp_object_new ||
        !api.il2cpp_gchandle_new || !api.il2cpp_gchandle_get_target || !api.il2cpp_gchandle_free)
    {
        errOut = "Core IL2CPP allocation/gchandle exports missing";
        return false;
    }

    // Build System.Byte[]
    _Il2CppArray *byteArr = api.il2cpp_array_new(g_clsByte, (il2cpp_array_size_t)pngBytes.size());
    if (!byteArr)
    {
        errOut = "il2cpp_array_new(System.Byte) failed";
        return false;
    }
    std::memcpy((uint8_t *)byteArr + sizeof(_Il2CppArray), pngBytes.data(), pngBytes.size());

    // Allocate & construct Texture2D(2, 2)
    Il2CppObject *tex = api.il2cpp_object_new(g_clsTex2D);
    if (!tex)
    {
        errOut = "il2cpp_object_new(Texture2D) failed";
        return false;
    }
    int32_t initW = 2;
    int32_t initH = 2;
    void *ctorArgs[2] = { &initW, &initH };
    std::string excErr;
    InvokeChecked(g_miTexCtor, tex, ctorArgs, &excErr);
    if (!excErr.empty())
    {
        errOut = "Texture2D..ctor threw: " + excErr;
        return false;
    }

    // ImageConversion.LoadImage(tex, byteArr, false)
    uint8_t markNonReadable = 0;
    void *loadArgs[3] = { tex, byteArr, &markNonReadable };
    Il2CppObject *loadedObj = InvokeChecked(g_miLoadImage, nullptr, loadArgs, &excErr);
    if (!excErr.empty() || !loadedObj || !api.il2cpp_object_unbox)
    {
        errOut = excErr.empty() ? "ImageConversion.LoadImage returned null" : ("LoadImage threw: " + excErr);
        return false;
    }
    bool loaded = (*(const uint8_t *)api.il2cpp_object_unbox(loadedObj)) != 0;
    if (!loaded)
    {
        errOut = "ImageConversion.LoadImage returned false for " + pngPath;
        return false;
    }

    int32_t w = ir::UnboxInt(InvokeChecked(g_miTexWidth, tex, nullptr));
    int32_t h = ir::UnboxInt(InvokeChecked(g_miTexHeight, tex, nullptr));
    if (w <= 0 || h <= 0)
    {
        errOut = "Decoded PNG has invalid dimensions";
        return false;
    }

    alignas(16) float rectBuf[8]   = { 0.0f, 0.0f, (float)w, (float)h, 0.0f, 0.0f, 0.0f, 0.0f };
    alignas(16) float pivotBuf[4]  = { 0.5f, 0.5f, 0.0f, 0.0f };
    alignas(16) float borderBuf[8] = { 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
    float ppu = 100.0f;

    Il2CppObject *sprite = nullptr;
    if (g_miSpriteCreate4)
    {
        void *c4Args[4] = { tex, rectBuf, pivotBuf, &ppu };
        excErr.clear();
        sprite = InvokeChecked(g_miSpriteCreate4, nullptr, c4Args, &excErr);
    }
    if (!sprite && g_miSpriteCreate8)
    {
        uint32_t extrude = 0;
        int32_t  meshType = 0;
        uint8_t  genFallbackPhysics = 0;
        void *c8Args[8] = { tex, rectBuf, pivotBuf, &ppu, &extrude, &meshType, borderBuf, &genFallbackPhysics };
        excErr.clear();
        sprite = InvokeChecked(g_miSpriteCreate8, nullptr, c8Args, &excErr);
    }

    if (!sprite)
    {
        errOut = excErr.empty() ? "Sprite.Create returned null" : ("Sprite.Create threw: " + excErr);
        return false;
    }

    SpriteCacheEntry entry;
    entry.sprite        = sprite;
    entry.tex_handle    = api.il2cpp_gchandle_new(tex, true);
    entry.sprite_handle = api.il2cpp_gchandle_new(sprite, true);
    entry.width         = w;
    entry.height        = h;

    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_spriteCache[pngPath] = entry;
        g_status.cached_sprites = g_spriteCache.size();
    }
    outEntry = entry;
    return true;
}

// ---- Hook 1: ABResourceManager::Load(string) ----

Il2CppObject *HandleABLoad(Il2CppObject *self, Il2CppString *pathStr, const MethodInfo *method, bool isInst)
{
    auto callOrig = [&](Il2CppString *arg) -> Il2CppObject * {
        if (isInst)
        {
            auto orig = LoadTramp<ABLoadInstanceFn>(g_origABLoadInstRaw);
            return orig ? orig(self, arg, method) : nullptr;
        }
        auto orig = LoadTramp<ABLoadStaticFn>(g_origABLoadStaticRaw);
        return orig ? orig(arg, method) : nullptr;
    };

    if (!g_enabled.load(std::memory_order_acquire) || t_inABLoad || !pathStr)
        return callOrig(pathStr);

    ScopedBoolFlag abGuard(t_inABLoad);
    Il2CppString *effectivePath = pathStr;

    std::string rawPath = ir::DotNetStringToUtf8((Il2CppObject *)pathStr);
    std::string charId, illustId;
    if (!rawPath.empty() && ParseCharacterIllustPath(rawPath, charId, illustId))
    {
        bool exists = true;
        if (g_miCheckExists)
        {
            void *params[1] = { pathStr };
            std::string excErr;
            Il2CppObject *ret = InvokeChecked(g_miCheckExists, g_checkExistsInst ? self : nullptr, params, &excErr);
            if (excErr.empty() && ret && ir::Api().il2cpp_object_unbox)
                exists = (*(const uint8_t *)ir::Api().il2cpp_object_unbox(ret)) != 0;
        }

        t_activeLoad.valid = true;
        t_activeLoad.char_id = charId;
        t_activeLoad.illust_id = illustId;
        t_activeLoad.was_missing = !exists;

        if (!exists)
        {
            std::string fallbackPath;
            {
                std::lock_guard<std::mutex> lk(g_mu);
                fallbackPath = EndsWithNoCase(illustId, "_2")
                                   ? g_cfg.default_fallback_e2
                                   : g_cfg.default_fallback_e1;
                ++g_status.fallback_hits;
                PushEventLocked("FALLBACK", illustId, rawPath + " -> " + fallbackPath);
            }
            Log("[illust_fallback] missing %s -> fallback %s", rawPath.c_str(), fallbackPath.c_str());
            if (ir::Api().il2cpp_string_new && !fallbackPath.empty())
            {
                Il2CppString *fbStr = ir::Api().il2cpp_string_new(fallbackPath.c_str());
                if (fbStr) effectivePath = fbStr;
            }
        }
    }

    return callOrig(effectivePath);
}

Il2CppObject *DetourABLoadInst(Il2CppObject *self, Il2CppString *pathStr, const MethodInfo *method)
{
    ScopedInFlight scope(g_inFlightDetours);
    return HandleABLoad(self, pathStr, method, true);
}

Il2CppObject *DetourABLoadStatic(Il2CppString *pathStr, const MethodInfo *method)
{
    ScopedInFlight scope(g_inFlightDetours);
    return HandleABLoad(nullptr, pathStr, method, false);
}

// ---- Hook 2: UICharacterIllustLoader::ControllerOnlyLoadChrIllust(CharUISkinStruct, Transform) ----

Il2CppObject *HandleCtrlLoad(Il2CppObject *self, void *skinArg, Il2CppObject *parent,
                             const MethodInfo *method, bool isInst)
{
    auto callOrig = [&]() -> Il2CppObject * {
        if (isInst)
        {
            auto orig = LoadTramp<CtrlLoadInstFn>(g_origCtrlInstRaw);
            return orig ? orig(self, skinArg, parent, method) : nullptr;
        }
        auto orig = LoadTramp<CtrlLoadStaticFn>(g_origCtrlStaticRaw);
        return orig ? orig(skinArg, parent, method) : nullptr;
    };

    if (!g_enabled.load(std::memory_order_acquire) || t_inCtrlLoad)
        return callOrig();

    ScopedBoolFlag ctrlGuard(t_inCtrlLoad);
    ScopedActiveLoadReset activeGuard(t_activeLoad);

    Il2CppObject *img = callOrig();
    if (img)
    {
        std::string skinCharId, skinIllustId;
        ExtractSkinIds(skinArg, skinCharId, skinIllustId);

        std::string charId   = (t_activeLoad.valid && !t_activeLoad.char_id.empty()) ? t_activeLoad.char_id : skinCharId;
        std::string illustId = (t_activeLoad.valid && !t_activeLoad.illust_id.empty()) ? t_activeLoad.illust_id : skinIllustId;
        bool wasMissing      = t_activeLoad.valid && t_activeLoad.was_missing;

        std::string pngPath = ResolveCustomPng(charId, illustId, wasMissing);
        if (!pngPath.empty())
        {
            SpriteCacheEntry entry;
            std::string err;
            if (LoadCustomSpriteOnMainThread(pngPath, entry, err) && entry.sprite)
            {
                if (EnsureImageSettersResolved(img))
                {
                    void *spArg[1] = { entry.sprite };
                    InvokeChecked(g_miImgSetSprite, img, spArg);

                    if (g_miImgSetMaterial)
                    {
                        void *nullMat[1] = { nullptr };
                        InvokeChecked(g_miImgSetMaterial, img, nullMat);
                    }
                    if (g_miImgSetAspect)
                    {
                        uint8_t preserve = 1;
                        void *paArg[1] = { &preserve };
                        InvokeChecked(g_miImgSetAspect, img, paArg);
                    }

                    std::string tag = !illustId.empty() ? illustId : charId;
                    std::string fname = WideToUtf8(fs::path(Utf8ToWide(pngPath)).filename().wstring());
                    std::string transformNote;
                    IllustTransform tr;
                    if (LookupIllustTransform(charId, illustId, fname, tr))
                    {
                        if (!ApplyTransformToImageIfSafe(img, tr, transformNote) && !IsIdentityTransform(tr))
                        {
                            Log("[illust_fallback] transform metadata recorded for %s (dx=%.1f, dy=%.1f, scale=%.2f, flip_x=%d; RectTransform skipped)",
                                tag.c_str(), tr.offset_x, tr.offset_y, tr.scale, tr.flip_x ? 1 : 0);
                        }
                    }

                    char dimBuf[192];
                    _snprintf_s(dimBuf, sizeof(dimBuf), _TRUNCATE, "%s (%dx%d)%s",
                                fname.c_str(), entry.width, entry.height, transformNote.c_str());
                    {
                        std::lock_guard<std::mutex> lk(g_mu);
                        ++g_status.custom_png_hits;
                        PushEventLocked("PNG", tag, dimBuf);
                    }
                    Log("[illust_fallback] custom PNG applied: %s <- %s (%dx%d)%s",
                        tag.c_str(), pngPath.c_str(), entry.width, entry.height, transformNote.c_str());
                }
            }
            else if (!err.empty())
            {
                {
                    std::lock_guard<std::mutex> lk(g_mu);
                    g_status.last_error = err;
                    PushEventLocked("WARN", !illustId.empty() ? illustId : charId, err);
                }
                Log("[illust_fallback] WARN: custom PNG load failed: %s", err.c_str());
            }
        }
    }

    return img;
}

Il2CppObject *DetourCtrlInst(Il2CppObject *self, void *skinArg, Il2CppObject *parent, const MethodInfo *method)
{
    ScopedInFlight scope(g_inFlightDetours);
    return HandleCtrlLoad(self, skinArg, parent, method, true);
}

Il2CppObject *DetourCtrlStatic(void *skinArg, Il2CppObject *parent, const MethodInfo *method)
{
    ScopedInFlight scope(g_inFlightDetours);
    return HandleCtrlLoad(nullptr, skinArg, parent, method, false);
}

} // namespace

bool InitConfig(const AkConfig *cfg)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_baseDir      = (cfg && cfg->base_dir[0]) ? cfg->base_dir : ".";
    g_iniCustomDir = (cfg && cfg->custom_illust_dir[0]) ? cfg->custom_illust_dir : "assets/custom_illusts";
    bool iniEnabled = (!cfg || cfg->enable_illust_fallback != 0);

    g_status = Status{};
    g_events.clear();
    LoadJsonConfigLocked(iniEnabled);
    PushEventLocked("INFO", "", "配置已加载 (" + std::to_string(g_status.discovered_pngs.size()) + " 个本地 PNG)");
    Log("[illust_fallback] config ready (enabled=%d, dir=%s, pngs=%d)",
        g_cfg.enabled ? 1 : 0, g_cfg.custom_illust_dir.c_str(), (int)g_status.discovered_pngs.size());
    return true;
}

bool InstallHooks()
{
    if (!ir::Ready())
    {
        Log("[illust_fallback] WARN: InstallHooks called before IL2CPP ready");
        return false;
    }

    bool enabledNow = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_status.hooks_installed)
            return true;
        enabledNow = g_cfg.enabled;
    }

    if (!enabledNow)
    {
        Log("[illust_fallback] disabled by config; skipping IL2CPP detours");
        return true;
    }

    Il2CppApi &api = ir::Api();
    Il2CppClass *abMgrClass  = ir::FindClass("Torappu.Resource.AB.ABResourceManager");
    Il2CppClass *loaderClass = ir::FindClass("Torappu.UI.UICharacterIllustLoader");
    if (!abMgrClass || !loaderClass)
    {
        std::string err = std::string("Missing classes: ABResourceManager=") +
                          (abMgrClass ? "ok" : "null") + ", UICharacterIllustLoader=" +
                          (loaderClass ? "ok" : "null");
        {
            std::lock_guard<std::mutex> lk(g_mu);
            g_status.last_error = err;
            PushEventLocked("WARN", "", err);
        }
        Log("[illust_fallback] WARN: %s", err.c_str());
        return false;
    }

    const char *strParam[1] = {"System.String"};
    MethodInfo *miLoad = FindConcreteMethod(abMgrClass, "Load", 1, strParam);
    g_miCheckExists    = FindConcreteMethod(abMgrClass, "CheckExists", 1, strParam);
    g_checkExistsInst  = (g_miCheckExists && api.il2cpp_method_is_instance)
                             ? api.il2cpp_method_is_instance(g_miCheckExists)
                             : true;

    MethodInfo *miCtrl = FindConcreteMethod(loaderClass, "ControllerOnlyLoadChrIllust", 2);
    if (!miLoad || !miCtrl)
    {
        std::string err = std::string("Missing concrete methods: Load(string)=") +
                          (miLoad ? "ok" : "null") + ", ControllerOnlyLoadChrIllust(2)=" +
                          (miCtrl ? "ok" : "null");
        {
            std::lock_guard<std::mutex> lk(g_mu);
            g_status.last_error = err;
            PushEventLocked("WARN", "", err);
        }
        Log("[illust_fallback] WARN: %s", err.c_str());
        return false;
    }

    // Inspect CharUISkinStruct layout metadata
    g_skinClass = nullptr;
    g_skinIsValueType = true;
    g_skinValueSize = 0;
    if (api.il2cpp_method_get_param && api.il2cpp_class_from_type)
    {
        Il2CppType *p0 = api.il2cpp_method_get_param(miCtrl, 0);
        if (p0) g_skinClass = api.il2cpp_class_from_type(p0);
    }
    if (!g_skinClass)
        g_skinClass = ir::FindClass("Torappu.CharUISkinStruct");
    if (g_skinClass)
    {
        g_skinIsValueType = api.il2cpp_class_is_valuetype ? api.il2cpp_class_is_valuetype(g_skinClass) : true;
        if (g_skinIsValueType && api.il2cpp_class_value_size)
        {
            uint32_t align = 0;
            g_skinValueSize = api.il2cpp_class_value_size(g_skinClass, &align);
        }
    }

    void *loadAddr = ((MethodInfoHeader *)miLoad)->methodPointer;
    void *ctrlAddr = ((MethodInfoHeader *)miCtrl)->methodPointer;
    bool loadIsInst = api.il2cpp_method_is_instance ? api.il2cpp_method_is_instance(miLoad) : true;
    bool ctrlIsInst = api.il2cpp_method_is_instance ? api.il2cpp_method_is_instance(miCtrl) : true;

    // Resolve Sprite/Texture2D metadata BEFORE patching target code bytes
    EnsureUnitySpriteApiResolved();

    void *&loadTrampSlot = loadIsInst ? g_origABLoadInstRaw : g_origABLoadStaticRaw;
    if (!ih::InstallDetour(loadAddr, loadIsInst ? (void *)DetourABLoadInst : (void *)DetourABLoadStatic, &loadTrampSlot))
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_status.last_error = "Detour failed for ABResourceManager::Load(string)";
        PushEventLocked("WARN", "", g_status.last_error);
        Log("[illust_fallback] ERROR: %s @ %p", g_status.last_error.c_str(), loadAddr);
        return false;
    }

    void *&ctrlTrampSlot = ctrlIsInst ? g_origCtrlInstRaw : g_origCtrlStaticRaw;
    if (!ih::InstallDetour(ctrlAddr, ctrlIsInst ? (void *)DetourCtrlInst : (void *)DetourCtrlStatic, &ctrlTrampSlot))
    {
        ih::RemoveDetour(loadAddr);
        ClearTramp(g_origABLoadInstRaw);
        ClearTramp(g_origABLoadStaticRaw);
        std::lock_guard<std::mutex> lk(g_mu);
        g_status.last_error = "Detour failed for UICharacterIllustLoader::ControllerOnlyLoadChrIllust";
        PushEventLocked("WARN", "", g_status.last_error);
        Log("[illust_fallback] ERROR: %s @ %p", g_status.last_error.c_str(), ctrlAddr);
        return false;
    }

    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_status.hooks_installed = true;
        g_status.last_error.clear();
        PushEventLocked("INFO", "", "IL2CPP 立绘回退与 PNG 替换钩子已激活");
    }
    Log("[illust_fallback] IL2CPP hooks installed (Load=%p inst=%d, CtrlLoad=%p inst=%d, skinVT=%d sz=%d)",
        loadAddr, loadIsInst ? 1 : 0, ctrlAddr, ctrlIsInst ? 1 : 0,
        g_skinIsValueType ? 1 : 0, (int)g_skinValueSize);
    return true;
}

bool Init(const AkConfig *cfg)
{
    InitConfig(cfg);
    if (ir::Ready())
        return InstallHooks();
    return true;
}

void FlushPendingGCHandles()
{
    if (!ir::Ready() || !ir::Domain())
        return;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_gchandle_free)
        return;

    // Verify thread attachment BEFORE swapping g_pendingFreeHandles so handles are never lost on attach failure.
    bool attachedTemporarily = false;
    Il2CppThread *th = nullptr;
    if (api.il2cpp_thread_current)
    {
        if (!api.il2cpp_thread_current())
        {
            if (!api.il2cpp_thread_attach)
                return;
            th = api.il2cpp_thread_attach(ir::Domain());
            if (!th)
                return;
            attachedTemporarily = true;
        }
    }

    std::vector<uint32_t> toFree;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_pendingFreeHandles.empty())
        {
            if (attachedTemporarily && th && api.il2cpp_thread_detach)
                api.il2cpp_thread_detach(th);
            return;
        }
        toFree.swap(g_pendingFreeHandles);
    }

    for (uint32_t h : toFree)
    {
        if (h != 0)
            api.il2cpp_gchandle_free(h);
    }

    if (attachedTemporarily && th && api.il2cpp_thread_detach)
        api.il2cpp_thread_detach(th);
}

int InFlightCount()
{
    return g_inFlightDetours.load(std::memory_order_acquire);
}

void OnGameThread()
{
    FlushPendingGCHandles();
}

void Shutdown()
{
    ClearCache();
    FlushPendingGCHandles();
    std::lock_guard<std::mutex> lk(g_mu);
    g_enabled.store(false, std::memory_order_release);
    g_status.hooks_installed = false;
    g_status.enabled = false;
    ClearTramp(g_origABLoadInstRaw);
    ClearTramp(g_origABLoadStaticRaw);
    ClearTramp(g_origCtrlInstRaw);
    ClearTramp(g_origCtrlStaticRaw);
    g_miCheckExists = nullptr;
    g_skinClass = nullptr;
    g_clsByte = nullptr;
    g_clsTex2D = nullptr;
    g_clsImgConv = nullptr;
    g_clsSprite = nullptr;
    g_miTexCtor = nullptr;
    g_miTexWidth = nullptr;
    g_miTexHeight = nullptr;
    g_miLoadImage = nullptr;
    g_miSpriteCreate4 = nullptr;
    g_miSpriteCreate8 = nullptr;
    g_miImgSetSprite = nullptr;
    g_miImgSetMaterial = nullptr;
    g_miImgSetAspect = nullptr;
    g_miImgGetRectTransform = nullptr;
    g_miRtGetAnchoredPos = nullptr;
    g_miRtSetAnchoredPos = nullptr;
    g_miRtSetLocalScale = nullptr;
    g_rtApiChecked = false;
    g_rtApiReady = false;
    Log("[illust_fallback] shutdown");
}

void SetEnabled(bool enabled)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_cfg.enabled = enabled;
    g_enabled.store(enabled);
    g_status.enabled = enabled;
    Log("[illust_fallback] enabled=%d", enabled ? 1 : 0);
}

void SetCustomDir(const std::string &dir)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_cfg.custom_illust_dir = ResolvePathFromBase(g_baseDir, dir);
    g_status.custom_dir = g_cfg.custom_illust_dir;
    ScanDiscoveredPngsLocked();
    PushEventLocked("INFO", "", "更新立绘目录 -> " + g_cfg.custom_illust_dir);
    Log("[illust_fallback] custom_illust_dir=%s (pngs=%d)",
        g_cfg.custom_illust_dir.c_str(), (int)g_status.discovered_pngs.size());
}

void ClearCache()
{
    size_t clearedCount = 0;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        clearedCount = g_spriteCache.size();
        for (const auto &[path, entry] : g_spriteCache)
        {
            if (entry.sprite_handle != 0) g_pendingFreeHandles.push_back(entry.sprite_handle);
            if (entry.tex_handle != 0)    g_pendingFreeHandles.push_back(entry.tex_handle);
        }
        g_spriteCache.clear();
        g_status.cached_sprites = 0;
        ScanDiscoveredPngsLocked();
        PushEventLocked("INFO", "", "已清空 Sprite 缓存 (" + std::to_string(clearedCount) + " 项)");
    }
    Log("[illust_fallback] sprite cache cleared (%llu entries queued for GCHandle release)",
        (unsigned long long)clearedCount);
}

void ReloadConfigAndClearCache()
{
    ClearCache();
    std::lock_guard<std::mutex> lk(g_mu);
    bool keepEnabled = g_cfg.enabled;
    LoadJsonConfigLocked(keepEnabled);
    PushEventLocked("INFO", "", "重载 illust_fallback.json 与 PNG 列表完成");
    Log("[illust_fallback] reloaded config & PNG list (%d PNGs)", (int)g_status.discovered_pngs.size());
}

Status GetStatus()
{
    std::lock_guard<std::mutex> lk(g_mu);
    Status out = g_status;
    out.recent_events.assign(g_events.begin(), g_events.end());
    return out;
}

std::string ResolveCustomPng(const std::string &charId, const std::string &illustId, bool wasMissing)
{
    std::lock_guard<std::mutex> lk(g_mu);
    if (!g_cfg.enabled || g_cfg.custom_illust_dir.empty())
        return "";

    fs::path dir(Utf8ToWide(g_cfg.custom_illust_dir));

    if (!illustId.empty())
    {
        std::string p1 = WideToUtf8((dir / fs::path(Utf8ToWide(illustId + ".png"))).wstring());
        if (FileExistsUtf8(p1)) return p1;
    }
    if (!charId.empty())
    {
        std::string p2 = WideToUtf8((dir / fs::path(Utf8ToWide(charId + ".png"))).wstring());
        if (FileExistsUtf8(p2)) return p2;
    }
    if (!illustId.empty())
    {
        auto it = g_cfg.overrides.find(illustId);
        if (it != g_cfg.overrides.end())
        {
            std::string p3 = ResolvePathFromBase(g_cfg.custom_illust_dir, it->second);
            if (FileExistsUtf8(p3)) return p3;
        }
    }
    if (!charId.empty())
    {
        auto it = g_cfg.overrides.find(charId);
        if (it != g_cfg.overrides.end())
        {
            std::string p4 = ResolvePathFromBase(g_cfg.custom_illust_dir, it->second);
            if (FileExistsUtf8(p4)) return p4;
        }
    }
    if (wasMissing && g_cfg.missing_use_placeholder_png && !g_cfg.placeholder_png.empty())
    {
        std::string p5 = ResolvePathFromBase(g_cfg.custom_illust_dir, g_cfg.placeholder_png);
        if (FileExistsUtf8(p5)) return p5;
    }
    return "";
}

} // namespace ak::illust_fallback
