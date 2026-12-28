// level_injector.cpp — Pure-reflection true-engine LevelData JSON hot-injector
#include "level_injector.h"
#include "core/log.h"
#include "hook/il2cpp_hook.h"
#include "il2cpp/il2cpp_runtime.h"

#include <windows.h>

#include <atomic>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>

namespace ir = il2cpp::runtime;
namespace ih = il2cpp::hook;

namespace ak::level_injector {

namespace {

// ECMA-335 MethodAttributes.Static / FieldAttributes.Static
constexpr uint32_t kMethodAttributeStatic = 0x0010u;
constexpr uint32_t kFieldAttributeStatic  = 0x0010u;

// Static x64 IL2CPP ABI has NO `self` pointer: (Il2CppString *levelId, const MethodInfo *method)
using LoadLevelFn = Il2CppObject *(*)(Il2CppString *levelId, const MethodInfo *method);

enum class ParseParamKind {
    None,
    String,
    TextAsset,
};

struct DetourScope {
    std::atomic<int> &cnt;
    explicit DetourScope(std::atomic<int> &c) : cnt(c) { cnt.fetch_add(1, std::memory_order_acq_rel); }
    ~DetourScope() { cnt.fetch_sub(1, std::memory_order_acq_rel); }
};

struct ReentrancyGuard {
    bool &flag;
    explicit ReentrancyGuard(bool &f) : flag(f) { flag = true; }
    ~ReentrancyGuard() { flag = false; }
};

std::mutex                                                      g_mu;
std::unordered_map<std::string, std::shared_ptr<const LevelBinding>> g_byLevelKey;
std::unordered_map<std::string, std::shared_ptr<const LevelBinding>> g_byBasename;
std::unordered_map<std::string, std::shared_ptr<const LevelBinding>> g_byStageId;
int                                                             g_revision = 0;
int                                                             g_bindingCount = 0;
int                                                             g_activeHooks = 0;
int                                                             g_totalHooks = 0;
int                                                             g_lastLoggedRev = -1;
int                                                             g_lastLoggedBindings = -1;
std::string                                                     g_lastInjectedKey;
std::string                                                     g_lastError;
std::string                                                     g_deserializeMode;

std::atomic<bool>     g_hasBindings{false};
std::atomic<bool>     g_il2cppReady{false};
std::atomic<bool>     g_hooksInstalled{false};
std::atomic<uint64_t> g_injectHits{0};
std::atomic<uint64_t> g_injectErrors{0};
std::atomic<int>      g_inFlightDetours{0};

// Reflected IL2CPP handles (zero hardcoded struct offsets)
std::mutex             g_gcHandleMu;
Il2CppClass           *g_clsLevelData         = nullptr;
Il2CppClass           *g_clsTextAsset         = nullptr;
MethodInfo            *g_miParseLevelData     = nullptr;
MethodInfo            *g_miTextAssetCtor      = nullptr;
MethodInfo            *g_miJsonDeserialize    = nullptr;
MethodInfo            *g_miLevelDataGetMapData = nullptr;
FieldInfo             *g_fiLevelDataMapData   = nullptr;
ParseParamKind         g_parseParamKind       = ParseParamKind::None;
std::atomic<uint32_t>  g_typeObjGcHandle{0};
std::atomic<bool>      g_typeObjGcHandleValid{false};

// Detour trampoline and target address (restored centrally via RestoreAllDetours)
void *g_origLoadLevelRaw = nullptr;
void *g_hookTarget = nullptr;

template <typename Fn>
inline Fn LoadTramp(void *const &slot)
{
    return reinterpret_cast<Fn>(__atomic_load_n(&slot, __ATOMIC_ACQUIRE));
}

inline void ClearTramp(void *&slot)
{
    __atomic_store_n(&slot, nullptr, __ATOMIC_RELEASE);
}

std::string NormalizeLevelKey(const std::string &raw)
{
    size_t start = 0;
    size_t end = raw.size();
    auto isWs = [](unsigned char c) {
        return c == ' ' || c == '\t' || c == '\r' || c == '\n';
    };
    while (start < end && isWs((unsigned char)raw[start])) ++start;
    while (end > start && isWs((unsigned char)raw[end - 1])) --end;

    std::string out;
    out.reserve(end - start);
    for (size_t i = start; i < end; ++i)
    {
        char c = raw[i];
        if (c == '\\') c = '/';
        else if (c >= 'A' && c <= 'Z') c = (char)(c - 'A' + 'a');
        out.push_back(c);
    }

    while (!out.empty() && out.front() == '/')
        out.erase(0, 1);

    if (out.rfind("levels/", 0) == 0)
    {
        out.erase(0, 7);
        while (!out.empty() && out.front() == '/')
            out.erase(0, 1);
    }

    if (out.size() >= 5 && out.compare(out.size() - 5, 5, ".json") == 0)
        out.resize(out.size() - 5);

    return out;
}

std::string ExtractBasename(const std::string &normKey)
{
    size_t pos = normKey.rfind('/');
    if (pos == std::string::npos)
        return normKey;
    if (pos + 1 >= normKey.size())
        return {};
    return normKey.substr(pos + 1);
}

std::string Il2CppStringToUtf8(Il2CppObject *strObj)
{
    if (!strObj) return {};
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_string_chars || !api.il2cpp_string_length)
        return {};
    auto *str = reinterpret_cast<Il2CppString *>(strObj);
    const Il2CppChar *chars = api.il2cpp_string_chars(str);
    int32_t len = api.il2cpp_string_length(str);
    if (!chars || len <= 0)
        return {};
    static_assert(sizeof(Il2CppChar) == sizeof(wchar_t), "Il2CppChar must match wchar_t");
    const auto *wchars = reinterpret_cast<const wchar_t *>(chars);
    int utf8Len = WideCharToMultiByte(CP_UTF8, 0, wchars, len, nullptr, 0, nullptr, nullptr);
    if (utf8Len <= 0)
        return {};
    std::string out((size_t)utf8Len, '\0');
    WideCharToMultiByte(CP_UTF8, 0, wchars, len, out.data(), utf8Len, nullptr, nullptr);
    return out;
}

Il2CppString *Utf8ToIl2CppString(const std::string &s)
{
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_string_new)
        return nullptr;
    return api.il2cpp_string_new(s.c_str());
}

Il2CppObject *InvokeChecked(MethodInfo *mi, void *obj, void **params, std::string *errOut)
{
    if (!mi || !ir::Api().il2cpp_runtime_invoke)
    {
        if (errOut) *errOut = "il2cpp_runtime_invoke unavailable";
        return nullptr;
    }
    Il2CppException *exc = nullptr;
    Il2CppObject *ret = ir::Api().il2cpp_runtime_invoke(mi, obj, params, &exc);
    if (exc)
    {
        char msg[256] = {};
        if (ir::Api().il2cpp_format_exception)
            ir::Api().il2cpp_format_exception(exc, msg, (int)sizeof(msg));
        if (errOut)
            *errOut = msg[0] ? std::string(msg) : std::string("managed exception");
        return nullptr;
    }
    return ret;
}

bool IsMethodStatic(MethodInfo *mi)
{
    if (!mi) return false;
    Il2CppApi &api = ir::Api();
    if (api.il2cpp_method_is_instance && api.il2cpp_method_is_instance(mi))
        return false;
    if (api.il2cpp_method_get_flags)
    {
        uint32_t iflags = 0;
        uint32_t flags = api.il2cpp_method_get_flags(mi, &iflags);
        return (flags & kMethodAttributeStatic) != 0u;
    }
    if (api.il2cpp_method_is_instance)
        return !api.il2cpp_method_is_instance(mi);
    return false;
}

Il2CppClass *GetParamClass(MethodInfo *mi, uint32_t idx)
{
    Il2CppApi &api = ir::Api();
    if (!mi || !api.il2cpp_method_get_param)
        return nullptr;
    Il2CppType *pt = api.il2cpp_method_get_param(mi, idx);
    if (!pt) return nullptr;
    if (api.il2cpp_class_from_type)
        return api.il2cpp_class_from_type(pt);
    if (api.il2cpp_class_from_il2cpp_type)
        return api.il2cpp_class_from_il2cpp_type(pt);
    if (api.il2cpp_type_get_class_or_element_class)
        return api.il2cpp_type_get_class_or_element_class(pt);
    return nullptr;
}

bool IsParamClass(MethodInfo *mi, uint32_t idx, const char *wantNs, const char *wantName)
{
    Il2CppApi &api = ir::Api();
    if (!mi || !wantName || !api.il2cpp_method_get_param)
        return false;
    Il2CppType *pt = api.il2cpp_method_get_param(mi, idx);
    if (!pt) return false;

    if (wantNs && std::strcmp(wantNs, "System") == 0 && std::strcmp(wantName, "String") == 0)
    {
        if (api.il2cpp_type_get_type && api.il2cpp_type_get_type(pt) == IL2CPP_TYPE_STRING)
            return true;
    }

    Il2CppClass *pcls = GetParamClass(mi, idx);
    if (!pcls || !api.il2cpp_class_get_name)
        return false;
    const char *cname = api.il2cpp_class_get_name(pcls);
    if (!cname || std::strcmp(cname, wantName) != 0)
        return false;
    if (wantNs && wantNs[0] && api.il2cpp_class_get_namespace)
    {
        const char *cns = api.il2cpp_class_get_namespace(pcls);
        if (!cns || std::strcmp(cns, wantNs) != 0)
            return false;
    }
    return true;
}

MethodInfo *FindStaticMethod1(Il2CppClass *klass, const char *name,
                              const char *p0Ns, const char *p0Name,
                              bool *outSawNonStatic = nullptr)
{
    if (outSawNonStatic) *outSawNonStatic = false;
    if (!klass || !name) return nullptr;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_class_get_methods)
        return nullptr;

    void *iter = nullptr;
    while (MethodInfo *mi = api.il2cpp_class_get_methods(klass, &iter))
    {
        if (!mi) continue;
        const char *mname = api.il2cpp_method_get_name ? api.il2cpp_method_get_name(mi) : nullptr;
        if (!mname || std::strcmp(mname, name) != 0) continue;
        if (!api.il2cpp_method_get_param_count || api.il2cpp_method_get_param_count(mi) != 1u)
            continue;
        if (api.il2cpp_method_is_generic && api.il2cpp_method_is_generic(mi))
            continue;
        if (((MethodInfoHeader *)mi)->methodPointer == nullptr)
            continue;
        if (!IsParamClass(mi, 0, p0Ns, p0Name))
            continue;
        if (!IsMethodStatic(mi))
        {
            if (outSawNonStatic) *outSawNonStatic = true;
            continue;
        }
        return mi;
    }
    return nullptr;
}

MethodInfo *FindStaticMethod2(Il2CppClass *klass, const char *name,
                              const char *p0Ns, const char *p0Name,
                              const char *p1Ns, const char *p1Name)
{
    if (!klass || !name) return nullptr;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_class_get_methods)
        return nullptr;

    void *iter = nullptr;
    while (MethodInfo *mi = api.il2cpp_class_get_methods(klass, &iter))
    {
        if (!mi) continue;
        const char *mname = api.il2cpp_method_get_name ? api.il2cpp_method_get_name(mi) : nullptr;
        if (!mname || std::strcmp(mname, name) != 0) continue;
        if (!api.il2cpp_method_get_param_count || api.il2cpp_method_get_param_count(mi) != 2u)
            continue;
        if (api.il2cpp_method_is_generic && api.il2cpp_method_is_generic(mi))
            continue;
        if (((MethodInfoHeader *)mi)->methodPointer == nullptr)
            continue;
        if (!IsMethodStatic(mi))
            continue;
        if (!IsParamClass(mi, 0, p0Ns, p0Name))
            continue;
        if (!IsParamClass(mi, 1, p1Ns, p1Name))
            continue;
        return mi;
    }
    return nullptr;
}

MethodInfo *FindInstanceCtor1(Il2CppClass *klass, const char *p0Ns, const char *p0Name)
{
    if (!klass) return nullptr;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_class_get_methods)
        return nullptr;

    void *iter = nullptr;
    while (MethodInfo *mi = api.il2cpp_class_get_methods(klass, &iter))
    {
        if (!mi) continue;
        const char *mname = api.il2cpp_method_get_name ? api.il2cpp_method_get_name(mi) : nullptr;
        if (!mname || std::strcmp(mname, ".ctor") != 0) continue;
        if (!api.il2cpp_method_get_param_count || api.il2cpp_method_get_param_count(mi) != 1u)
            continue;
        if (api.il2cpp_method_is_generic && api.il2cpp_method_is_generic(mi))
            continue;
        if (((MethodInfoHeader *)mi)->methodPointer == nullptr)
            continue;
        if (IsMethodStatic(mi))
            continue;
        if (!IsParamClass(mi, 0, p0Ns, p0Name))
            continue;
        return mi;
    }
    return nullptr;
}

bool IsLevelDataObject(Il2CppObject *obj, std::string *actualNameOut)
{
    if (!obj || !g_clsLevelData)
        return false;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_object_get_class)
        return false;
    Il2CppClass *objCls = api.il2cpp_object_get_class(obj);
    if (!objCls)
        return false;

    bool match = false;
    if (api.il2cpp_class_is_assignable_from)
    {
        match = api.il2cpp_class_is_assignable_from(g_clsLevelData, objCls);
    }
    else
    {
        Il2CppClass *cur = objCls;
        for (int depth = 0; cur && depth < 8; ++depth)
        {
            if (cur == g_clsLevelData)
            {
                match = true;
                break;
            }
            if (!api.il2cpp_class_get_parent)
                break;
            cur = api.il2cpp_class_get_parent(cur);
        }
    }

    if (!match && actualNameOut)
    {
        const char *cname = api.il2cpp_class_get_name ? api.il2cpp_class_get_name(objCls) : "?";
        *actualNameOut = cname ? cname : "?";
    }
    return match;
}

void ResolveLevelDataMapDataAccessor(Il2CppClass *levelDataCls,
                                     MethodInfo *&outGetter,
                                     FieldInfo *&outField)
{
    outGetter = nullptr;
    outField = nullptr;
    if (!levelDataCls) return;
    Il2CppApi &api = ir::Api();
    Il2CppClass *cur = levelDataCls;
    for (int depth = 0; cur && depth < 8; ++depth)
    {
        if (api.il2cpp_class_get_property_from_name && api.il2cpp_property_get_get_method)
        {
            if (PropertyInfo *prop = api.il2cpp_class_get_property_from_name(cur, "mapData"))
            {
                MethodInfo *gm = api.il2cpp_property_get_get_method(prop);
                if (gm && !IsMethodStatic(gm) &&
                    (!api.il2cpp_method_get_param_count || api.il2cpp_method_get_param_count(gm) == 0u) &&
                    ((MethodInfoHeader *)gm)->methodPointer != nullptr)
                {
                    outGetter = gm;
                    return;
                }
            }
        }
        if (MethodInfo *gm = api.il2cpp_class_get_method_from_name
                ? api.il2cpp_class_get_method_from_name(cur, "get_mapData", 0)
                : nullptr)
        {
            if (!IsMethodStatic(gm) &&
                (!api.il2cpp_method_is_generic || !api.il2cpp_method_is_generic(gm)) &&
                ((MethodInfoHeader *)gm)->methodPointer != nullptr)
            {
                outGetter = gm;
                return;
            }
        }
        if (api.il2cpp_class_get_field_from_name)
        {
            if (FieldInfo *fi = api.il2cpp_class_get_field_from_name(cur, "mapData"))
            {
                bool isStatic = api.il2cpp_field_get_flags &&
                                ((api.il2cpp_field_get_flags(fi) & kFieldAttributeStatic) != 0);
                if (!isStatic)
                {
                    outField = fi;
                    return;
                }
            }
        }
        if (!api.il2cpp_class_get_parent)
            break;
        cur = api.il2cpp_class_get_parent(cur);
    }
}

bool HasNonNullMapData(Il2CppObject *levelDataObj, std::string &errOut)
{
    if (!levelDataObj)
    {
        errOut = "LevelData object is null";
        return false;
    }

    MethodInfo *miGet = g_miLevelDataGetMapData;
    FieldInfo *fi = g_fiLevelDataMapData;
    if (!miGet && !fi)
    {
        Il2CppApi &api = ir::Api();
        if (api.il2cpp_object_get_class)
            ResolveLevelDataMapDataAccessor(api.il2cpp_object_get_class(levelDataObj), miGet, fi);
    }

    if (miGet)
    {
        std::string invokeErr;
        Il2CppObject *mapData = InvokeChecked(miGet, levelDataObj, nullptr, &invokeErr);
        if (!mapData)
        {
            errOut = invokeErr.empty()
                ? "deserialized LevelData.mapData getter returned null"
                : ("LevelData.mapData getter threw: " + invokeErr);
            return false;
        }
        return true;
    }
    if (fi)
    {
        Il2CppObject *mapData = ir::ReadFieldObject(levelDataObj, fi);
        if (!mapData)
        {
            errOut = "deserialized LevelData.mapData field is null";
            return false;
        }
        return true;
    }

    errOut = "Torappu.LevelData.mapData field/property not found";
    return false;
}

Il2CppObject *GetLevelDataTypeObject()
{
    Il2CppApi &api = ir::Api();
    {
        std::lock_guard<std::mutex> lk(g_gcHandleMu);
        if (g_typeObjGcHandleValid.load(std::memory_order_acquire) && api.il2cpp_gchandle_get_target)
        {
            uint32_t handle = g_typeObjGcHandle.load(std::memory_order_acquire);
            if (handle != 0)
            {
                if (Il2CppObject *pinned = api.il2cpp_gchandle_get_target(handle))
                    return pinned;
            }
        }
    }
    if (g_clsLevelData && api.il2cpp_class_get_type && api.il2cpp_type_get_object)
    {
        if (Il2CppType *t = api.il2cpp_class_get_type(g_clsLevelData))
            return api.il2cpp_type_get_object(t);
    }
    return nullptr;
}

std::shared_ptr<const LevelBinding> LookupBinding(const std::string &normKey)
{
    if (normKey.empty())
        return nullptr;
    const std::string base = ExtractBasename(normKey);

    std::lock_guard<std::mutex> lk(g_mu);
    if (auto it = g_byLevelKey.find(normKey); it != g_byLevelKey.end())
        return it->second;
    if (!base.empty())
    {
        if (auto it = g_byBasename.find(base); it != g_byBasename.end())
            return it->second;
    }
    if (auto it = g_byStageId.find(normKey); it != g_byStageId.end())
        return it->second;
    return nullptr;
}

Il2CppObject *DeserializeLevelJson(const std::string &levelJson,
                                   const char *&usedModeOut,
                                   std::string &errOut)
{
    usedModeOut = "none";
    errOut.clear();

    Il2CppApi &api = ir::Api();
    Il2CppString *jsonStr = Utf8ToIl2CppString(levelJson);
    if (!jsonStr)
    {
        errOut = "il2cpp_string_new(level_json) returned null";
        return nullptr;
    }

    // Strategy 1: Torappu.Battle.LevelUtils::ParseLevelData(String | TextAsset)
    if (g_miParseLevelData && g_parseParamKind != ParseParamKind::None)
    {
        std::string s1Err;
        Il2CppObject *argObj = nullptr;
        if (g_parseParamKind == ParseParamKind::String)
        {
            argObj = reinterpret_cast<Il2CppObject *>(jsonStr);
        }
        else if (g_parseParamKind == ParseParamKind::TextAsset)
        {
            if (g_clsTextAsset && g_miTextAssetCtor && api.il2cpp_object_new)
            {
                Il2CppObject *ta = api.il2cpp_object_new(g_clsTextAsset);
                if (!ta)
                {
                    s1Err = "il2cpp_object_new(TextAsset) failed";
                }
                else
                {
                    void *ctorArgs[1] = { jsonStr };
                    InvokeChecked(g_miTextAssetCtor, ta, ctorArgs, &s1Err);
                    if (s1Err.empty())
                        argObj = ta;
                }
            }
            else
            {
                s1Err = "TextAsset constructor unavailable";
            }
        }

        if (argObj)
        {
            void *parseArgs[1] = { argObj };
            Il2CppObject *res = InvokeChecked(g_miParseLevelData, nullptr, parseArgs, &s1Err);
            if (res)
            {
                std::string actualCls;
                if (IsLevelDataObject(res, &actualCls))
                {
                    usedModeOut = (g_parseParamKind == ParseParamKind::String)
                        ? "ParseLevelData(String)"
                        : "ParseLevelData(TextAsset)";
                    return res;
                }
                s1Err = "ParseLevelData returned non-LevelData: " + actualCls;
            }
            else if (s1Err.empty())
            {
                s1Err = "ParseLevelData returned null";
            }
        }
        errOut = s1Err;
    }

    // Strategy 2 (fallback): Newtonsoft.Json.JsonConvert::DeserializeObject(String, Type)
    if (g_miJsonDeserialize)
    {
        std::string s2Err;
        Il2CppObject *typeObj = GetLevelDataTypeObject();
        if (!typeObj)
        {
            s2Err = "System.Type(LevelData) unavailable";
        }
        else
        {
            void *dsArgs[2] = { jsonStr, typeObj };
            Il2CppObject *res = InvokeChecked(g_miJsonDeserialize, nullptr, dsArgs, &s2Err);
            if (res)
            {
                std::string actualCls;
                if (IsLevelDataObject(res, &actualCls))
                {
                    usedModeOut = "JsonConvert(String,Type)";
                    return res;
                }
                s2Err = "JsonConvert returned non-LevelData: " + actualCls;
            }
            else if (s2Err.empty())
            {
                s2Err = "JsonConvert returned null";
            }
        }
        if (!errOut.empty()) errOut += "; ";
        errOut += s2Err;
    }

    if (errOut.empty())
        errOut = "no usable LevelData deserializer available";
    return nullptr;
}

Il2CppObject *DetourLoadLevel(Il2CppString *levelIdStr, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    thread_local bool t_inDetour = false;
    LoadLevelFn orig = LoadTramp<LoadLevelFn>(g_origLoadLevelRaw);
    if (t_inDetour || !g_hasBindings.load(std::memory_order_acquire) || !levelIdStr)
        return orig ? orig(levelIdStr, method) : nullptr;

    ReentrancyGuard guard(t_inDetour);

    const std::string rawKey = Il2CppStringToUtf8(reinterpret_cast<Il2CppObject *>(levelIdStr));
    const std::string normKey = NormalizeLevelKey(rawKey);
    std::shared_ptr<const LevelBinding> binding = LookupBinding(normKey);
    if (!binding)
        return orig ? orig(levelIdStr, method) : nullptr;

    const char *usedMode = nullptr;
    std::string errMsg;
    Il2CppObject *injected = DeserializeLevelJson(binding->level_json, usedMode, errMsg);
    if (injected && HasNonNullMapData(injected, errMsg))
    {
        g_injectHits.fetch_add(1, std::memory_order_relaxed);
        {
            std::lock_guard<std::mutex> lk(g_mu);
            g_lastInjectedKey = binding->level_key.empty() ? normKey : binding->level_key;
        }
        Log("[level_injector] injected %s -> %s (%zu B) via %s",
            normKey.c_str(),
            binding->custom_level_id.empty() ? "(custom)" : binding->custom_level_id.c_str(),
            binding->level_json.size(),
            usedMode ? usedMode : "?");
        return injected;
    }

    g_injectErrors.fetch_add(1, std::memory_order_relaxed);
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_lastError = errMsg;
    }
    Log("[level_injector] WARN: inject failed for '%s' (%s); falling back to original LoadLevel",
        normKey.c_str(), errMsg.c_str());
    return orig ? orig(levelIdStr, method) : nullptr;
}

} // namespace

void UpdateFromRuntimeJson(const ak::json::Value &root)
{
    if (!root.IsObject())
        return;
    if (root.Has("ok") && !root.GetBool("ok", true))
    {
        Log("[level_injector] WARN: runtime payload returned ok=false; keeping previous bindings");
        return;
    }

    const int rev = root.GetInt("revision", 0);
    std::unordered_map<std::string, std::shared_ptr<const LevelBinding>> byKey;
    std::unordered_map<std::string, std::shared_ptr<const LevelBinding>> byBase;
    std::unordered_map<std::string, std::shared_ptr<const LevelBinding>> byStage;
    int validCount = 0;

    if (const auto *arr = root.GetArray("bindings"))
    {
        for (const auto &it : *arr)
        {
            if (!it.IsObject())
                continue;
            auto b = std::make_shared<LevelBinding>();
            b->stage_id          = it.GetString("stage_id", "");
            b->level_key         = it.GetString("level_key", "");
            b->custom_level_id   = it.GetString("custom_level_id", "");
            b->custom_level_name = it.GetString("custom_level_name", "");
            b->level_json        = it.GetString("level_json", "");

            if (b->level_json.empty())
                continue;

            const std::string normKey = NormalizeLevelKey(b->level_key);
            const std::string normStage = NormalizeLevelKey(b->stage_id);
            if (normKey.empty() && normStage.empty())
                continue;

            if (!normKey.empty())
            {
                byKey[normKey] = b;
                const std::string base = ExtractBasename(normKey);
                if (!base.empty())
                    byBase[base] = b;
            }
            if (!normStage.empty())
                byStage[normStage] = b;
            ++validCount;
        }
    }

    const bool hasAny = (validCount > 0);
    bool shouldLog = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_revision     = rev;
        g_bindingCount = validCount;
        g_byLevelKey   = std::move(byKey);
        g_byBasename   = std::move(byBase);
        g_byStageId    = std::move(byStage);
        if (g_lastLoggedRev != rev || g_lastLoggedBindings != validCount)
        {
            g_lastLoggedRev      = rev;
            g_lastLoggedBindings = validCount;
            shouldLog            = true;
        }
    }
    g_hasBindings.store(hasAny, std::memory_order_release);

    if (shouldLog)
    {
        Log("[level_injector] runtime updated rev=%d bindings=%d", rev, validCount);
    }
}

void OnIl2CppReady()
{
    if (g_hooksInstalled.exchange(true))
        return;

    Il2CppApi &api = ir::Api();
    int active = 0;
    int total = 1;

    Il2CppClass *clsLevelUtils = ir::FindClass("Torappu.Battle.LevelUtils");
    g_clsLevelData             = ir::FindClass("Torappu.LevelData");
    g_clsTextAsset             = ir::FindClass("UnityEngine.TextAsset");
    Il2CppClass *clsJsonConv   = ir::FindClass("Newtonsoft.Json.JsonConvert");

    ResolveLevelDataMapDataAccessor(g_clsLevelData, g_miLevelDataGetMapData, g_fiLevelDataMapData);

    // Verify LevelUtils::LoadLevel(string) exists and is static
    bool loadSawNonStatic = false;
    MethodInfo *miLoadLevel = FindStaticMethod1(clsLevelUtils, "LoadLevel", "System", "String", &loadSawNonStatic);

    // Resolve Strategy 1: ParseLevelData(String) preferred, else ParseLevelData(TextAsset)
    g_miParseLevelData = FindStaticMethod1(clsLevelUtils, "ParseLevelData", "System", "String");
    if (g_miParseLevelData)
    {
        g_parseParamKind = ParseParamKind::String;
    }
    else
    {
        MethodInfo *miParseTa = FindStaticMethod1(clsLevelUtils, "ParseLevelData", "UnityEngine", "TextAsset");
        g_miTextAssetCtor = FindInstanceCtor1(g_clsTextAsset, "System", "String");
        if (miParseTa && g_clsTextAsset && g_miTextAssetCtor && api.il2cpp_object_new)
        {
            g_miParseLevelData = miParseTa;
            g_parseParamKind   = ParseParamKind::TextAsset;
        }
        else if (miParseTa)
        {
            Log("[level_injector] WARN: ParseLevelData(TextAsset) found but TextAsset..ctor(String) or il2cpp_object_new missing");
        }
    }

    // Resolve Strategy 2: Newtonsoft.Json.JsonConvert::DeserializeObject(String, Type)
    if (clsJsonConv && g_clsLevelData && api.il2cpp_class_get_type && api.il2cpp_type_get_object)
    {
        g_miJsonDeserialize = FindStaticMethod2(clsJsonConv, "DeserializeObject",
                                                "System", "String",
                                                "System", "Type");
        if (g_miJsonDeserialize)
        {
            if (Il2CppType *t = api.il2cpp_class_get_type(g_clsLevelData))
            {
                if (Il2CppObject *typeObj = api.il2cpp_type_get_object(t))
                {
                    if (api.il2cpp_gchandle_new && api.il2cpp_gchandle_get_target && api.il2cpp_gchandle_free)
                    {
                        uint32_t handle = api.il2cpp_gchandle_new(typeObj, true);
                        if (handle != 0)
                        {
                            std::lock_guard<std::mutex> lk(g_gcHandleMu);
                            g_typeObjGcHandle.store(handle, std::memory_order_release);
                            g_typeObjGcHandleValid.store(true, std::memory_order_release);
                        }
                    }
                }
            }
        }
    }

    const bool hasParse = (g_miParseLevelData != nullptr && g_parseParamKind != ParseParamKind::None);
    const bool hasJson  = (g_miJsonDeserialize != nullptr && g_clsLevelData != nullptr);
    std::string mode;
    if (hasParse && hasJson)
    {
        mode = (g_parseParamKind == ParseParamKind::String)
            ? "ParseLevelData(String)+JsonConvert"
            : "ParseLevelData(TextAsset)+JsonConvert";
    }
    else if (hasParse)
    {
        mode = (g_parseParamKind == ParseParamKind::String)
            ? "ParseLevelData(String)"
            : "ParseLevelData(TextAsset)";
    }
    else if (hasJson)
    {
        mode = "JsonConvert(String,Type)";
    }
    else
    {
        mode = "unavailable";
    }

    const bool canAllocStr = (api.il2cpp_string_new != nullptr);
    if (!canAllocStr)
    {
        Log("[level_injector] WARN: il2cpp_string_new unavailable; skipping LoadLevel hook");
    }
    else if (!miLoadLevel)
    {
        if (loadSawNonStatic)
            Log("[level_injector] WARN: Torappu.Battle.LevelUtils::LoadLevel(String) is non-static; skipping hook safely");
        else
            Log("[level_injector] WARN: Torappu.Battle.LevelUtils::LoadLevel(String) not found (cls=%p); skipping hook",
                (void *)clsLevelUtils);
    }
    else if (!g_clsLevelData || (!hasParse && !hasJson))
    {
        Log("[level_injector] WARN: LevelData/deserializer unavailable (LevelData=%p mode=%s); skipping LoadLevel hook",
            (void *)g_clsLevelData, mode.c_str());
    }
    else
    {
        void *addr = ((MethodInfoHeader *)miLoadLevel)->methodPointer;
        if (ih::InstallDetour(addr, (void *)DetourLoadLevel, &g_origLoadLevelRaw))
        {
            g_hookTarget = addr;
            active       = 1;
        }
        else
        {
            Log("[level_injector] WARN: detour failed for LevelUtils::LoadLevel @ %p", addr);
        }
    }

    const bool ready = (active == 1);
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_activeHooks     = active;
        g_totalHooks      = total;
        g_deserializeMode = mode;
    }
    g_il2cppReady.store(ready, std::memory_order_release);

    const char *mapDataMode = g_miLevelDataGetMapData ? "prop" : (g_fiLevelDataMapData ? "field" : "miss");
    Log("[level_injector] IL2CPP ready=%d hooks=%d/%d mode=%s levelData=%s mapData=%s typePin=%s stringNew=%s",
        ready ? 1 : 0, active, total, mode.c_str(),
        g_clsLevelData ? "ok" : "miss",
        mapDataMode,
        g_typeObjGcHandleValid.load(std::memory_order_acquire) ? "pinned" : "dynamic",
        canAllocStr ? "ok" : "miss");
}

LevelInjectorSummary GetSummary()
{
    LevelInjectorSummary s;
    s.il2cpp_ready    = g_il2cppReady.load(std::memory_order_acquire);
    s.hooks_installed = g_hooksInstalled.load(std::memory_order_acquire);
    s.inject_hits     = g_injectHits.load(std::memory_order_relaxed);
    s.inject_errors   = g_injectErrors.load(std::memory_order_relaxed);

    std::lock_guard<std::mutex> lk(g_mu);
    s.active_hooks      = g_activeHooks;
    s.total_hooks       = g_totalHooks;
    s.revision          = g_revision;
    s.binding_count     = g_bindingCount;
    s.last_injected_key = g_lastInjectedKey;
    s.last_error        = g_lastError;
    s.deserialize_mode  = g_deserializeMode;
    return s;
}

void FlushGCHandles()
{
    if (!g_typeObjGcHandleValid.load(std::memory_order_acquire))
        return;
    if (!ir::Ready() || ir::Domain() == nullptr)
        return;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_gchandle_free)
        return;

    // Verify thread attachment BEFORE taking ownership of the handle so a failed attach never leaks it.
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

    uint32_t handle = 0;
    {
        std::lock_guard<std::mutex> lk(g_gcHandleMu);
        if (!g_typeObjGcHandleValid.exchange(false, std::memory_order_acq_rel))
        {
            if (attachedTemporarily && th && api.il2cpp_thread_detach)
                api.il2cpp_thread_detach(th);
            return;
        }
        handle = g_typeObjGcHandle.exchange(0, std::memory_order_acq_rel);
    }

    if (handle != 0)
        api.il2cpp_gchandle_free(handle);

    if (attachedTemporarily && th && api.il2cpp_thread_detach)
        api.il2cpp_thread_detach(th);
}

int InFlightCount()
{
    return g_inFlightDetours.load(std::memory_order_acquire);
}

void Shutdown()
{
    g_hasBindings.store(false, std::memory_order_release);
    g_il2cppReady.store(false, std::memory_order_release);
    g_hooksInstalled.store(false, std::memory_order_release);

    // Inline detour is restored & drained centrally by AkMod_Shutdown via RestoreAllDetours().
    g_hookTarget = nullptr;
    ClearTramp(g_origLoadLevelRaw);

    FlushGCHandles();

    g_clsLevelData          = nullptr;
    g_clsTextAsset          = nullptr;
    g_miParseLevelData      = nullptr;
    g_miTextAssetCtor       = nullptr;
    g_miJsonDeserialize     = nullptr;
    g_miLevelDataGetMapData = nullptr;
    g_fiLevelDataMapData    = nullptr;
    g_parseParamKind        = ParseParamKind::None;

    g_injectHits.store(0, std::memory_order_relaxed);
    g_injectErrors.store(0, std::memory_order_relaxed);

    std::lock_guard<std::mutex> lk(g_mu);
    g_byLevelKey.clear();
    g_byBasename.clear();
    g_byStageId.clear();
    g_revision           = 0;
    g_bindingCount       = 0;
    g_activeHooks        = 0;
    g_totalHooks         = 0;
    g_lastLoggedRev      = -1;
    g_lastLoggedBindings = -1;
    g_lastInjectedKey.clear();
    g_lastError.clear();
    g_deserializeMode.clear();
    Log("[level_injector] shutdown");
}

} // namespace ak::level_injector
