// story_injector.cpp — Pure-reflection roguelike story/choice UI hot-injector
#include "story_injector.h"
#include "dps_meter.h"
#include "core/log.h"
#include "hook/il2cpp_hook.h"
#include "il2cpp/il2cpp_runtime.h"

#include <windows.h>

#include <atomic>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_map>

namespace ir = il2cpp::runtime;
namespace ih = il2cpp::hook;

namespace ak::story_injector {

namespace {

constexpr uint32_t kFieldAttrStatic = 0x0010u;

using GetStringFn = Il2CppString *(*)(Il2CppObject *self, const MethodInfo *method);

struct DetourScope {
    std::atomic<int> &cnt;
    explicit DetourScope(std::atomic<int> &c) : cnt(c) { cnt.fetch_add(1, std::memory_order_acq_rel); }
    ~DetourScope() { cnt.fetch_sub(1, std::memory_order_acq_rel); }
};

std::mutex                                      g_mu;
std::unordered_map<std::string, SceneOverride>  g_sceneOverrides;
std::unordered_map<std::string, ChoiceOverride> g_choiceOverrides;
std::unordered_map<std::string, std::string>    g_charNames;
int                                             g_revision = 0;
std::string                                     g_activeStoryId;
int                                             g_activeHooks = 0;
int                                             g_totalHooks = 0;
int                                             g_lastLoggedRev = -1;
size_t                                          g_lastLoggedScenes = 0;
size_t                                          g_lastLoggedChoices = 0;
size_t                                          g_lastLoggedNames = 0;
std::string                                     g_lastLoggedStoryId;

std::atomic<bool>     g_hasOverrides{false};
std::atomic<bool>     g_il2cppReady{false};
std::atomic<bool>     g_hooksInstalled{false};
std::atomic<uint64_t> g_sceneHits{0};
std::atomic<uint64_t> g_choiceHits{0};
std::atomic<int>      g_inFlightDetours{0};

// Reflected IL2CPP handles (zero hardcoded offsets)
MethodInfo                  *g_miSceneGetId         = nullptr;
MethodInfo                  *g_miModelGetChoiceData = nullptr;
std::atomic<Il2CppClass *>   g_clsChoiceData{nullptr};
std::atomic<FieldInfo *>     g_fiChoiceDataId{nullptr};

// Detour trampolines and target addresses (for clean removal in Shutdown)
std::atomic<GetStringFn> g_origSceneGetTitle{nullptr};
std::atomic<GetStringFn> g_origSceneGetContent{nullptr};
std::atomic<GetStringFn> g_origChoiceGetTitle{nullptr};
std::atomic<GetStringFn> g_origChoiceGetContent{nullptr};
std::atomic<GetStringFn> g_origChoiceGetHint{nullptr};

void *g_hookTargets[5] = {};

Il2CppObject *InvokeChecked(MethodInfo *mi, void *obj, void **params)
{
    if (!mi || !ir::Api().il2cpp_runtime_invoke)
        return nullptr;
    Il2CppException *exc = nullptr;
    Il2CppObject *ret = ir::Api().il2cpp_runtime_invoke(mi, obj, params, &exc);
    if (exc)
    {
        char msg[256] = {};
        if (ir::Api().il2cpp_format_exception)
            ir::Api().il2cpp_format_exception(exc, msg, (int)sizeof(msg));
        ArkLogThrottled(0x53544F31u, "[story_injector] WARN: invoke exc: %s", msg);
        return nullptr;
    }
    return ret;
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

MethodInfo *FindConcreteMethod(Il2CppClass *klass, const char *name, int argc)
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
        if (!mname || std::strcmp(mname, name) != 0) continue;
        if (argc >= 0 && api.il2cpp_method_get_param_count &&
            (int)api.il2cpp_method_get_param_count(mi) != argc)
            continue;
        if (api.il2cpp_method_is_generic && api.il2cpp_method_is_generic(mi))
            continue;
        if (((MethodInfoHeader *)mi)->methodPointer == nullptr)
            continue;
        return mi;
    }
    return nullptr;
}

bool IsInstanceOf(Il2CppObject *obj, Il2CppClass *baseCls)
{
    if (!obj || !baseCls) return false;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_object_get_class || !api.il2cpp_class_is_assignable_from)
        return false;
    Il2CppClass *objCls = api.il2cpp_object_get_class(obj);
    return objCls && api.il2cpp_class_is_assignable_from(baseCls, objCls);
}

bool IsInstanceStringField(FieldInfo *fi)
{
    if (!fi) return false;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_field_get_flags || !api.il2cpp_field_get_type || !api.il2cpp_type_get_type)
        return false;
    if ((api.il2cpp_field_get_flags(fi) & kFieldAttrStatic) != 0)
        return false;
    Il2CppType *ft = api.il2cpp_field_get_type(fi);
    return ft && api.il2cpp_type_get_type(ft) == IL2CPP_TYPE_STRING;
}

FieldInfo *FindIdFieldWithHierarchy(Il2CppClass *klass)
{
    Il2CppApi &api = ir::Api();
    if (!klass || !api.il2cpp_class_get_field_from_name)
        return nullptr;
    Il2CppClass *cur = klass;
    for (int depth = 0; cur && depth < 8; ++depth)
    {
        if (FieldInfo *fi = api.il2cpp_class_get_field_from_name(cur, "id"))
            return IsInstanceStringField(fi) ? fi : nullptr;
        if (!api.il2cpp_class_get_parent)
            break;
        cur = api.il2cpp_class_get_parent(cur);
    }
    return nullptr;
}

std::string ReadChoiceDataId(Il2CppObject *choiceData)
{
    if (!choiceData) return {};
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_field_get_value)
        return {};

    FieldInfo *fi = nullptr;
    FieldInfo *cached = g_fiChoiceDataId.load(std::memory_order_acquire);
    Il2CppClass *baseCls = g_clsChoiceData.load(std::memory_order_acquire);
    if (cached && baseCls && IsInstanceOf(choiceData, baseCls))
    {
        fi = cached;
    }
    else if (api.il2cpp_object_get_class)
    {
        Il2CppClass *objCls = api.il2cpp_object_get_class(choiceData);
        fi = FindIdFieldWithHierarchy(objCls);
    }
    if (!fi || !IsInstanceStringField(fi))
        return {};

    Il2CppString *idStr = nullptr;
    api.il2cpp_field_get_value(choiceData, fi, &idStr);
    return Il2CppStringToUtf8(reinterpret_cast<Il2CppObject *>(idStr));
}

std::string LookupSceneReplacement(Il2CppObject *self, bool wantTitle)
{
    if (!self || !g_hasOverrides.load(std::memory_order_acquire) || !g_miSceneGetId)
        return {};
    std::string sceneId = Il2CppStringToUtf8(InvokeChecked(g_miSceneGetId, self, nullptr));
    if (sceneId.empty())
        return {};

    std::lock_guard<std::mutex> lk(g_mu);
    auto it = g_sceneOverrides.find(sceneId);
    if (it == g_sceneOverrides.end())
        return {};
    return wantTitle ? it->second.title : it->second.body;
}

std::string LookupChoiceReplacement(Il2CppObject *self, int fieldKind)
{
    if (!self || !g_hasOverrides.load(std::memory_order_acquire) || !g_miModelGetChoiceData)
        return {};
    Il2CppObject *choiceData = InvokeChecked(g_miModelGetChoiceData, self, nullptr);
    std::string choiceId = ReadChoiceDataId(choiceData);
    if (choiceId.empty())
        return {};

    std::lock_guard<std::mutex> lk(g_mu);
    auto it = g_choiceOverrides.find(choiceId);
    if (it == g_choiceOverrides.end())
        return {};
    if (fieldKind == 0) return it->second.title;
    if (fieldKind == 1) return it->second.content;
    return it->second.hint;
}

Il2CppString *DetourSceneGetTitle(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    std::string rep = LookupSceneReplacement(self, true);
    if (!rep.empty())
    {
        if (Il2CppString *s = Utf8ToIl2CppString(rep))
        {
            g_sceneHits.fetch_add(1, std::memory_order_relaxed);
            return s;
        }
    }
    GetStringFn orig = g_origSceneGetTitle.load(std::memory_order_acquire);
    return orig ? orig(self, method) : nullptr;
}

Il2CppString *DetourSceneGetContent(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    std::string rep = LookupSceneReplacement(self, false);
    if (!rep.empty())
    {
        if (Il2CppString *s = Utf8ToIl2CppString(rep))
        {
            g_sceneHits.fetch_add(1, std::memory_order_relaxed);
            return s;
        }
    }
    GetStringFn orig = g_origSceneGetContent.load(std::memory_order_acquire);
    return orig ? orig(self, method) : nullptr;
}

Il2CppString *DetourChoiceGetTitle(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    std::string rep = LookupChoiceReplacement(self, 0);
    if (!rep.empty())
    {
        if (Il2CppString *s = Utf8ToIl2CppString(rep))
        {
            g_choiceHits.fetch_add(1, std::memory_order_relaxed);
            return s;
        }
    }
    GetStringFn orig = g_origChoiceGetTitle.load(std::memory_order_acquire);
    return orig ? orig(self, method) : nullptr;
}

Il2CppString *DetourChoiceGetContent(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    std::string rep = LookupChoiceReplacement(self, 1);
    if (!rep.empty())
    {
        if (Il2CppString *s = Utf8ToIl2CppString(rep))
        {
            g_choiceHits.fetch_add(1, std::memory_order_relaxed);
            return s;
        }
    }
    GetStringFn orig = g_origChoiceGetContent.load(std::memory_order_acquire);
    return orig ? orig(self, method) : nullptr;
}

Il2CppString *DetourChoiceGetHint(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    std::string rep = LookupChoiceReplacement(self, 2);
    if (!rep.empty())
    {
        if (Il2CppString *s = Utf8ToIl2CppString(rep))
        {
            g_choiceHits.fetch_add(1, std::memory_order_relaxed);
            return s;
        }
    }
    GetStringFn orig = g_origChoiceGetHint.load(std::memory_order_acquire);
    return orig ? orig(self, method) : nullptr;
}

template <typename Fn>
bool TryHook(Il2CppClass *cls, const char *methodName, int argc, void *detourFn,
             std::atomic<Fn> &outOrig, void *&outTarget, int &active, int &total)
{
    ++total;
    if (!cls) return false;
    MethodInfo *mi = FindConcreteMethod(cls, methodName, argc);
    if (!mi)
    {
        Log("[story_injector] skip %s::%s(%d) (method not found)",
            ir::Api().il2cpp_class_get_name ? ir::Api().il2cpp_class_get_name(cls) : "?",
            methodName, argc);
        return false;
    }
    void *addr = ((MethodInfoHeader *)mi)->methodPointer;
    void *tramp = ih::Detour(addr, detourFn);
    if (!tramp)
    {
        Log("[story_injector] skip %s::%s(%d) (detour failed @ %p)",
            ir::Api().il2cpp_class_get_name ? ir::Api().il2cpp_class_get_name(cls) : "?",
            methodName, argc, addr);
        return false;
    }
    outOrig.store((Fn)tramp, std::memory_order_release);
    outTarget = addr;
    ++active;
    return true;
}

} // namespace

void UpdateFromRuntimeJson(const ak::json::Value &root)
{
    if (!root.IsObject())
        return;

    int rev = root.GetInt("revision", 0);
    std::string activeStoryId = root.GetString("active_story_id", "");

    std::unordered_map<std::string, SceneOverride> scenes;
    if (const auto *so = root.GetObj("scene_overrides"))
    {
        for (const auto &[sceneId, val] : *so)
        {
            if (sceneId.empty() || !val.IsObject())
                continue;
            SceneOverride ov;
            ov.title = val.GetString("title", "");
            ov.body  = val.GetString("body", "");
            if (!ov.title.empty() || !ov.body.empty())
                scenes[sceneId] = std::move(ov);
        }
    }

    std::unordered_map<std::string, ChoiceOverride> choices;
    if (const auto *co = root.GetObj("choice_overrides"))
    {
        for (const auto &[choiceId, val] : *co)
        {
            if (choiceId.empty() || !val.IsObject())
                continue;
            ChoiceOverride ov;
            ov.title   = val.GetString("title", "");
            ov.content = val.GetString("content", "");
            ov.hint    = val.GetString("hint", "");
            if (!ov.title.empty() || !ov.content.empty() || !ov.hint.empty())
                choices[choiceId] = std::move(ov);
        }
    }

    std::unordered_map<std::string, std::string> charNames;
    if (const auto *cn = root.GetObj("char_names"))
    {
        for (const auto &[charId, val] : *cn)
        {
            if (charId.empty() || !val.IsString())
                continue;
            std::string display = val.AsString();
            if (!display.empty())
                charNames[charId] = std::move(display);
        }
    }

    bool hasAny = (!scenes.empty() || !choices.empty());
    bool shouldLog = false;
    size_t loggedScenes = 0;
    size_t loggedChoices = 0;
    size_t loggedNames = 0;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_revision        = rev;
        g_activeStoryId   = activeStoryId;
        g_sceneOverrides  = std::move(scenes);
        g_choiceOverrides = std::move(choices);
        g_charNames       = charNames;

        if (g_lastLoggedRev != rev ||
            g_lastLoggedStoryId != activeStoryId ||
            g_lastLoggedScenes != g_sceneOverrides.size() ||
            g_lastLoggedChoices != g_choiceOverrides.size() ||
            g_lastLoggedNames != g_charNames.size())
        {
            g_lastLoggedRev     = rev;
            g_lastLoggedStoryId = activeStoryId;
            g_lastLoggedScenes  = g_sceneOverrides.size();
            g_lastLoggedChoices = g_choiceOverrides.size();
            g_lastLoggedNames   = g_charNames.size();
            loggedScenes        = g_lastLoggedScenes;
            loggedChoices       = g_lastLoggedChoices;
            loggedNames         = g_lastLoggedNames;
            shouldLog           = true;
        }
    }
    g_hasOverrides.store(hasAny, std::memory_order_release);

    // Forward custom operator display names to DPS HUD outside our mutex.
    ak::dps_meter::UpdateCustomCharNames(charNames);

    if (shouldLog)
    {
        Log("[story_injector] runtime updated rev=%d story='%s' scenes=%zu choices=%zu char_names=%zu",
            rev, activeStoryId.c_str(),
            loggedScenes, loggedChoices, loggedNames);
    }
}

void OnIl2CppReady()
{
    if (g_hooksInstalled.exchange(true))
        return;

    Il2CppApi &api = ir::Api();
    int active = 0;
    int total = 0;

    Il2CppClass *clsScene = ir::FindClass("Torappu.UI.Roguelike.RoguelikeChoiceScene");
    Il2CppClass *clsModel = ir::FindClass("Torappu.UI.Roguelike.RoguelikeDefaultChoiceModel");
    Il2CppClass *clsChoiceData = ir::FindClass("Torappu.RoguelikeChoiceData");
    g_clsChoiceData.store(clsChoiceData, std::memory_order_release);

    g_miSceneGetId         = FindConcreteMethod(clsScene, "get_sceneId", 0);
    g_miModelGetChoiceData = FindConcreteMethod(clsModel, "get_choiceData", 0);
    g_fiChoiceDataId.store(FindIdFieldWithHierarchy(clsChoiceData), std::memory_order_release);

    const bool canAllocStr = (api.il2cpp_string_new != nullptr);
    if (!canAllocStr)
    {
        total = 5;
        Log("[story_injector] WARN: il2cpp_string_new unavailable; skipping story hooks");
    }
    else
    {
        if (clsScene && g_miSceneGetId)
        {
            TryHook(clsScene, "get_dialogTitle", 0, (void *)DetourSceneGetTitle,
                    g_origSceneGetTitle, g_hookTargets[0], active, total);
            TryHook(clsScene, "get_dialogContent", 0, (void *)DetourSceneGetContent,
                    g_origSceneGetContent, g_hookTargets[1], active, total);
        }
        else
        {
            total += 2;
            Log("[story_injector] skip RoguelikeChoiceScene hooks (cls=%p get_sceneId=%p)",
                (void *)clsScene, (void *)g_miSceneGetId);
        }

        if (clsModel && g_miModelGetChoiceData)
        {
            TryHook(clsModel, "get_choiceTitle", 0, (void *)DetourChoiceGetTitle,
                    g_origChoiceGetTitle, g_hookTargets[2], active, total);
            TryHook(clsModel, "get_choiceContent", 0, (void *)DetourChoiceGetContent,
                    g_origChoiceGetContent, g_hookTargets[3], active, total);
            TryHook(clsModel, "get_choiceHint", 0, (void *)DetourChoiceGetHint,
                    g_origChoiceGetHint, g_hookTargets[4], active, total);
        }
        else
        {
            total += 3;
            Log("[story_injector] skip RoguelikeDefaultChoiceModel hooks (cls=%p get_choiceData=%p)",
                (void *)clsModel, (void *)g_miModelGetChoiceData);
        }
    }

    const bool ready = canAllocStr && (clsScene != nullptr || clsModel != nullptr);
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_activeHooks = active;
        g_totalHooks  = total;
    }
    g_il2cppReady.store(ready, std::memory_order_release);

    Log("[story_injector] IL2CPP ready=%d hooks=%d/%d sceneGetId=%s choiceData=%s choiceIdField=%s stringNew=%s",
        ready ? 1 : 0, active, total,
        g_miSceneGetId ? "ok" : "miss",
        g_miModelGetChoiceData ? "ok" : "miss",
        g_fiChoiceDataId.load(std::memory_order_relaxed) ? "ok" : "fallback",
        canAllocStr ? "ok" : "miss");
}

StoryInjectorSummary GetSummary()
{
    StoryInjectorSummary s;
    s.il2cpp_ready    = g_il2cppReady.load(std::memory_order_acquire);
    s.hooks_installed = g_hooksInstalled.load(std::memory_order_acquire);
    s.scene_hits      = g_sceneHits.load(std::memory_order_relaxed);
    s.choice_hits     = g_choiceHits.load(std::memory_order_relaxed);

    std::lock_guard<std::mutex> lk(g_mu);
    s.active_hooks          = g_activeHooks;
    s.total_hooks           = g_totalHooks;
    s.revision              = g_revision;
    s.active_story_id       = g_activeStoryId;
    s.scene_override_count  = (int)g_sceneOverrides.size();
    s.choice_override_count = (int)g_choiceOverrides.size();
    s.char_name_count       = (int)g_charNames.size();
    return s;
}

std::string LookupCharName(const std::string &charId)
{
    if (charId.empty())
        return {};
    std::lock_guard<std::mutex> lk(g_mu);
    auto it = g_charNames.find(charId);
    return (it != g_charNames.end()) ? it->second : std::string{};
}

int InFlightCount()
{
    return g_inFlightDetours.load(std::memory_order_acquire);
}

void Shutdown()
{
    g_hasOverrides.store(false, std::memory_order_release);
    g_il2cppReady.store(false, std::memory_order_release);
    g_hooksInstalled.store(false, std::memory_order_release);

    // Restore our inline detours before clearing trampoline pointers.
    for (void *&target : g_hookTargets)
    {
        if (target)
        {
            ih::RemoveDetour(target);
            target = nullptr;
        }
    }

    g_origSceneGetTitle.store(nullptr, std::memory_order_release);
    g_origSceneGetContent.store(nullptr, std::memory_order_release);
    g_origChoiceGetTitle.store(nullptr, std::memory_order_release);
    g_origChoiceGetContent.store(nullptr, std::memory_order_release);
    g_origChoiceGetHint.store(nullptr, std::memory_order_release);

    g_miSceneGetId         = nullptr;
    g_miModelGetChoiceData = nullptr;
    g_clsChoiceData.store(nullptr, std::memory_order_release);
    g_fiChoiceDataId.store(nullptr, std::memory_order_release);

    g_sceneHits.store(0, std::memory_order_relaxed);
    g_choiceHits.store(0, std::memory_order_relaxed);

    std::lock_guard<std::mutex> lk(g_mu);
    g_sceneOverrides.clear();
    g_choiceOverrides.clear();
    g_charNames.clear();
    g_revision          = 0;
    g_activeStoryId.clear();
    g_activeHooks       = 0;
    g_totalHooks        = 0;
    g_lastLoggedRev     = -1;
    g_lastLoggedScenes  = 0;
    g_lastLoggedChoices = 0;
    g_lastLoggedNames   = 0;
    g_lastLoggedStoryId.clear();
    Log("[story_injector] shutdown");
}

} // namespace ak::story_injector
