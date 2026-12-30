// dps_meter.cpp — Live per-operator DPS engine, ImGui HUD, telemetry snapshot & offline history
#include "dps_meter.h"
#include "gm_store.h"
#include "mini_json.h"
#include "operator_mod_runtime.h"
#include "core/log.h"
#include "core/uikit.h"
#include "il2cpp/il2cpp_runtime.h"

#include <windows.h>
#include <imgui.h>

#include <algorithm>
#include <atomic>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <deque>
#include <fstream>
#include <mutex>
#include <sstream>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace ir = il2cpp::runtime;

namespace ak::dps_meter {

namespace {

constexpr uint32_t kFieldAttrStatic    = 0x0010u;
constexpr uint32_t kFieldAttrLiteral   = 0x0040u;
constexpr double   kRecentWindowSec          = 5.0;
constexpr size_t   kMaxRecentSamples         = 8192;
constexpr size_t   kMaxTimelinePoints        = 1800;
constexpr size_t   kMaxLiveSseTimelinePoints = 600;
constexpr size_t   kMaxSkillWindows          = 256;
constexpr size_t   kMaxLiveEnemies           = 48;
constexpr size_t   kMaxLocalHistory          = 100;

enum class MetricCategory : int {
    Damage  = 0,
    Healing = 1,
    Taken   = 2,
};

enum class RateMode : int {
    FullBattle = 0,
    ActiveTime = 1,
    Recent5s   = 2,
};

struct OpStats {
    double phys_dmg      = 0.0;
    double arts_dmg      = 0.0;
    double true_dmg      = 0.0;
    double elem_dmg      = 0.0;
    double effective_dmg = 0.0;
    double overkill_dmg  = 0.0;
    double skill_dmg     = 0.0;
    double skill_sec     = 0.0;
    double heal          = 0.0;
    double dmg_taken     = 0.0;
    int    hits          = 0;
    int    skill_hits    = 0;

    double TotalDamage() const
    {
        return phys_dmg + arts_dmg + true_dmg + elem_dmg;
    }

    double TotalOutput() const
    {
        return TotalDamage() + heal;
    }

    bool HasActivity() const
    {
        return TotalOutput() > 0.001 || dmg_taken > 0.001;
    }

    void AddFrom(const OpStats &o)
    {
        phys_dmg      += o.phys_dmg;
        arts_dmg      += o.arts_dmg;
        true_dmg      += o.true_dmg;
        elem_dmg      += o.elem_dmg;
        effective_dmg += o.effective_dmg;
        overkill_dmg  += o.overkill_dmg;
        skill_dmg     += o.skill_dmg;
        skill_sec      = std::max(skill_sec, o.skill_sec);
        heal          += o.heal;
        dmg_taken     += o.dmg_taken;
        hits          += o.hits;
        skill_hits    += o.skill_hits;
    }
};

struct SourceEntry {
    std::string owner_id;
    std::string source_id;
    bool        is_token = false;
    OpStats     stats;
};

struct UnitIdentity {
    std::string owner_id;
    std::string source_id;
    std::string owner_name;
    std::string source_name;
    int32_t     inst_uid = 0;
    bool        is_token = false;
};

struct OpenInterval {
    std::string owner_id;
    std::string source_key;
    double      start_sec = 0.0;
};

struct ClosedInterval {
    std::string owner_id;
    std::string source_key;
    double      start_sec = 0.0;
    double      end_sec   = 0.0;
};

struct RecentSample {
    double      t = 0.0;
    std::string owner_id;
    std::string source_key;
    double      dmg   = 0.0;
    double      heal  = 0.0;
    double      taken = 0.0;
};

struct TimelinePoint {
    double t             = 0.0;
    double dps5          = 0.0;
    double dps           = 0.0;
    double hps5          = 0.0;
    double dtps5         = 0.0;
    int    enemies       = 0;
    int    active_skills = 0;
};

struct SkillWindow {
    std::string char_id;
    std::string source_id;
    std::string name;
    bool        is_token  = false;
    double      start_sec = 0.0;
    double      end_sec   = 0.0;
    double      dmg       = 0.0;
    bool        active    = false;
};

struct OpenSkillWindow {
    std::string owner_id;
    std::string source_id;
    bool        is_token        = false;
    double      start_sec       = 0.0;
    double      start_total_dmg = 0.0;
};

struct LiveEnemyInfo {
    std::string id;
    std::string name;
    double      hp      = 0.0;
    double      max_hp  = 0.0;
    bool        is_boss = false;
};

struct SummonBreakdown {
    std::string source_id;
    std::string display_name;
    double      dmg  = 0.0;
    double      heal = 0.0;
};

struct DisplayRow {
    std::string                  row_id;
    std::string                  owner_id;
    std::string                  source_id;
    std::string                  display_name;
    std::string                  owner_display_name;
    bool                         is_token = false;
    OpStats                      stats;
    double                       active_sec    = 0.0;
    double                       recent_val    = 0.0;
    double                       primary_total = 0.0;
    double                       primary_rate  = 0.0;
    std::vector<SummonBreakdown> summons;
};

std::string MakeSourceKey(const std::string &ownerId, const std::string &sourceId)
{
    return ownerId + "\x1f" + sourceId;
}

std::mutex                                   g_mu;
std::unordered_map<std::string, SourceEntry> g_sources;
std::unordered_map<std::string, std::string> g_customCharNames;
std::unordered_map<std::string, std::string> g_charNameCache;
std::unordered_map<int32_t, OpenInterval>    g_openIntervals;
std::vector<ClosedInterval>                  g_closedIntervals;
std::deque<RecentSample>                         g_recentSamples;
std::vector<TimelinePoint>                       g_timeline;
std::vector<LiveEnemyInfo>                       g_enemies;
std::unordered_map<std::string, OpenSkillWindow> g_openSkills;
std::vector<SkillWindow>                         g_skillWindows;

bool          g_inBattle        = false;
bool          g_isPaused        = false;
bool          g_lastVictory     = true;
std::string   g_stageId         = "unknown_stage";
double        g_rawGameTimeSec  = 0.0;
double        g_baseGameTimeSec = 0.0;
double        g_durationSec     = 0.0;
double        g_lastSampleSec   = -1.0; // 0.25s skill/enemy sampler
double        g_lastTimelineSec = -1.0; // 1.0s timeline sampler
Il2CppObject *g_activeBc        = nullptr;

MetricCategory g_category     = MetricCategory::Damage;
RateMode       g_rateMode     = RateMode::FullBattle;
bool           g_mergeSummons = true;

std::atomic<bool> g_visible{false};
std::atomic<bool> g_autoUpload{true};
std::atomic<bool> g_offlineMode{false};
std::atomic<bool> g_inBattleAtomic{false};
std::atomic<bool> g_il2cppReady{false};
std::atomic<bool> g_stageIdReady{false};
bool              g_f6Down = false;

int64_t g_fpOneRaw         = (1LL << 32);
int32_t g_deltaValSize     = 8;
int32_t g_valueValSize     = 8;
int32_t g_fixedTimeValSize = 8;
int32_t g_createdTimeSz    = 8;
int32_t g_hpValSize        = 8;

// Verified v2.8.01 Torappu.Battle.DamageType defaults
int32_t g_dmgPhys  = 1;
int32_t g_dmgMagic = 2;
int32_t g_dmgPure  = 3;
int32_t g_dmgElem  = 5;

// Reflected IL2CPP handles (zero hardcoded offsets)
Il2CppClass *g_clsCharacter        = nullptr;
Il2CppClass *g_clsToken            = nullptr;
Il2CppClass *g_clsEntity           = nullptr;
Il2CppClass *g_clsEnemy            = nullptr;
Il2CppClass *g_clsBattleCharData   = nullptr;
Il2CppClass *g_clsBattleEntityData = nullptr;

MethodInfo  *g_miCharGetId          = nullptr;
MethodInfo  *g_miCharGetIsPlayer    = nullptr;
MethodInfo  *g_miCharGetIsToken     = nullptr;
MethodInfo  *g_miCharGetData        = nullptr;
MethodInfo  *g_miCharGetCreatedTime = nullptr;
MethodInfo  *g_miCharGetIsInSkill   = nullptr;
MethodInfo  *g_miTokGetIsEnemySide  = nullptr;
MethodInfo  *g_miUnitFetchHost      = nullptr;
MethodInfo  *g_miBobjGetInstUid     = nullptr;
MethodInfo  *g_miBobjGetSide        = nullptr;

MethodInfo  *g_miEntGetHp           = nullptr;
MethodInfo  *g_miEntGetMaxHp        = nullptr;
MethodInfo  *g_miEntGetIsAlive      = nullptr;
MethodInfo  *g_miEntGetId           = nullptr;
MethodInfo  *g_miEnemyGetData       = nullptr;
MethodInfo  *g_miEnemyGetIsBoss     = nullptr;

FieldInfo   *g_fiDataNameCn         = nullptr;
FieldInfo   *g_fiDataNameEn         = nullptr;
FieldInfo   *g_fiDataTokenOrHostKey = nullptr;

MethodInfo  *g_miModGetSource       = nullptr;
MethodInfo  *g_miModGetOrigSource   = nullptr;
MethodInfo  *g_miModGetTarget       = nullptr;
MethodInfo  *g_miModGetFinalDelta   = nullptr;
MethodInfo  *g_miModGetValue        = nullptr;
MethodInfo  *g_miModGetIsCancelled  = nullptr;
MethodInfo  *g_miModGetIsDamage     = nullptr;
MethodInfo  *g_miModGetIsElemDmg    = nullptr;
MethodInfo  *g_miModGetIsHeal       = nullptr;
MethodInfo  *g_miModGetIsElemHeal   = nullptr;
MethodInfo  *g_miModGetDamageType   = nullptr;

MethodInfo  *g_miBcGetFixedPlayTime     = nullptr; // static
MethodInfo  *g_miBcGetFixedFrameCnt     = nullptr; // static
MethodInfo  *g_miBcGetIsPaused          = nullptr;
MethodInfo  *g_miBcGetIsPausedOrNotPlay = nullptr;
MethodInfo  *g_miBcGetUnitMgr           = nullptr;
MethodInfo  *g_miUmGetCharacters        = nullptr;
MethodInfo  *g_miUmGetEnemies           = nullptr;

MethodInfo  *g_miBcGetStageId   = nullptr;
MethodInfo  *g_miBcGetStageData = nullptr;
Il2CppClass *g_clsStageData     = nullptr;
MethodInfo  *g_miSdGetStageId   = nullptr;
FieldInfo   *g_fiSdStageId      = nullptr;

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
        ArkLogThrottled(0x44505331u, "[dps_meter] WARN: invoke exc: %s", msg);
        return nullptr;
    }
    return ret;
}

Il2CppObject *InvokeVirtualChecked(MethodInfo *mi, Il2CppObject *obj, void **params)
{
    if (!mi || !obj)
        return nullptr;
    MethodInfo *targetMi = mi;
    if (ir::Api().il2cpp_object_get_virtual_method)
    {
        if (MethodInfo *vmi = ir::Api().il2cpp_object_get_virtual_method(obj, mi))
            targetMi = vmi;
    }
    return InvokeChecked(targetMi, obj, params);
}

bool UnboxBool(Il2CppObject *obj, bool fallback = false)
{
    if (!obj || !ir::Api().il2cpp_object_unbox)
        return fallback;
    void *p = ir::Api().il2cpp_object_unbox(obj);
    return p ? ((*(const uint8_t *)p) != 0) : fallback;
}

int32_t UnboxInt32(Il2CppObject *obj, int32_t fallback = 0)
{
    if (!obj || !ir::Api().il2cpp_object_unbox)
        return fallback;
    void *p = ir::Api().il2cpp_object_unbox(obj);
    if (!p) return fallback;
    int32_t v = 0;
    std::memcpy(&v, p, sizeof(v));
    return v;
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

MethodInfo *FindConcreteMethodInHierarchy(Il2CppClass *klass, const char *name, int argc)
{
    Il2CppApi &api = ir::Api();
    for (Il2CppClass *cur = klass; cur != nullptr;
         cur = api.il2cpp_class_get_parent ? api.il2cpp_class_get_parent(cur) : nullptr)
    {
        if (MethodInfo *mi = FindConcreteMethod(cur, name, argc))
            return mi;
    }
    return nullptr;
}

FieldInfo *FindFieldInHierarchy(Il2CppClass *klass, const char *name)
{
    if (!klass || !name) return nullptr;
    Il2CppApi &api = ir::Api();
    for (Il2CppClass *cur = klass; cur != nullptr;
         cur = api.il2cpp_class_get_parent ? api.il2cpp_class_get_parent(cur) : nullptr)
    {
        if (FieldInfo *fi = ir::ClassField(cur, name))
            return fi;
    }
    return nullptr;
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

// Returns: 8 = Torappu.FP (Q32.32), 4 = System.Single (float), -8 = System.Double, 0 = unsupported
int32_t DetectReturnValueSize(MethodInfo *mi)
{
    Il2CppApi &api = ir::Api();
    if (!mi || !api.il2cpp_method_get_return_type || !api.il2cpp_type_get_type)
        return 0;
    Il2CppType *rt = api.il2cpp_method_get_return_type(mi);
    if (!rt) return 0;
    int t = api.il2cpp_type_get_type(rt);
    if (t == IL2CPP_TYPE_R4)
        return 4;
    if (t == IL2CPP_TYPE_VALUETYPE)
    {
        if (!api.il2cpp_class_from_type || !api.il2cpp_class_is_valuetype || !api.il2cpp_class_value_size)
            return 0;
        Il2CppClass *rcls = api.il2cpp_class_from_type(rt);
        if (!rcls || !api.il2cpp_class_is_valuetype(rcls))
            return 0;
        uint32_t align = 0;
        int32_t sz = api.il2cpp_class_value_size(rcls, &align);
        const char *nm = api.il2cpp_class_get_name ? api.il2cpp_class_get_name(rcls) : nullptr;
        const char *ns = api.il2cpp_class_get_namespace ? api.il2cpp_class_get_namespace(rcls) : nullptr;
        if (sz == 8 && nm && std::strcmp(nm, "FP") == 0 && (!ns || std::strcmp(ns, "Torappu") == 0))
            return 8;
        if (sz == 4 && nm && std::strcmp(nm, "Single") == 0 && ns && std::strcmp(ns, "System") == 0)
            return 4;
        if (sz == 8 && nm && std::strcmp(nm, "Double") == 0 && ns && std::strcmp(ns, "System") == 0)
            return -8;
    }
    return 0;
}

bool UnboxFpOrFloat(Il2CppObject *boxed, int32_t valSize, double &outVal)
{
    if (!boxed || !ir::Api().il2cpp_object_unbox)
        return false;
    void *p = ir::Api().il2cpp_object_unbox(boxed);
    if (!p) return false;
    if (valSize == 8)
    {
        int64_t raw = 0;
        std::memcpy(&raw, p, sizeof(raw));
        outVal = (double)raw / (double)(g_fpOneRaw > 0 ? g_fpOneRaw : (1LL << 32));
        return std::isfinite(outVal);
    }
    if (valSize == 4)
    {
        float f = 0.0f;
        std::memcpy(&f, p, sizeof(f));
        outVal = (double)f;
        return std::isfinite(outVal);
    }
    if (valSize == -8)
    {
        double d = 0.0;
        std::memcpy(&d, p, sizeof(d));
        outVal = d;
        return std::isfinite(outVal);
    }
    return false;
}

// Safe snapshot of List<T>, DoubleBufferedList<T>, ListSet<T>, ValueType ListEnumerable<T>, or IEnumerable
void SnapshotObjectList(Il2CppObject *listObj, std::vector<Il2CppObject *> &out, int maxItems = 256)
{
    out.clear();
    if (!listObj || maxItems <= 0)
        return;

    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_object_get_class)
        return;

    Il2CppObject *curObj = listObj;
    Il2CppClass *curCls = api.il2cpp_object_get_class(curObj);
    if (!curCls)
        return;

    bool isValType = api.il2cpp_class_is_valuetype ? api.il2cpp_class_is_valuetype(curCls) : false;

    static const char *kInnerFields[] = { "m_internalList", "m_items", "m_list", "list", "_list" };
    for (int hop = 0; hop < 2 && curObj && curCls; ++hop)
    {
        Il2CppObject *inner = nullptr;
        if (api.il2cpp_field_get_value)
        {
            for (const char *fname : kInnerFields)
            {
                if (FieldInfo *fi = FindFieldInHierarchy(curCls, fname))
                {
                    if (api.il2cpp_field_get_flags && (api.il2cpp_field_get_flags(fi) & kFieldAttrStatic) != 0)
                        continue;
                    if (api.il2cpp_field_get_type && api.il2cpp_class_from_type && api.il2cpp_class_is_valuetype)
                    {
                        Il2CppType *ft = api.il2cpp_field_get_type(fi);
                        Il2CppClass *fcls = ft ? api.il2cpp_class_from_type(ft) : nullptr;
                        if (fcls && api.il2cpp_class_is_valuetype(fcls))
                            continue;
                    }
                    Il2CppObject *cand = nullptr;
                    api.il2cpp_field_get_value(curObj, fi, &cand);
                    if (cand && cand != curObj)
                    {
                        inner = cand;
                        break;
                    }
                }
            }
        }
        if (!inner)
        {
            if (MethodInfo *miInner = FindConcreteMethodInHierarchy(curCls, "GetInternalList", 0))
            {
                void *unwrapTarget = (isValType && api.il2cpp_object_unbox)
                                         ? api.il2cpp_object_unbox(curObj)
                                         : (void *)curObj;
                if (unwrapTarget)
                {
                    Il2CppObject *cand = InvokeChecked(miInner, unwrapTarget, nullptr);
                    if (cand && cand != curObj)
                        inner = cand;
                }
            }
        }
        if (!inner)
            break;
        curObj = inner;
        curCls = api.il2cpp_object_get_class(curObj);
        isValType = (curCls && api.il2cpp_class_is_valuetype) ? api.il2cpp_class_is_valuetype(curCls) : false;
    }

    if (!curObj || !curCls)
        return;

    void *target = (isValType && api.il2cpp_object_unbox) ? api.il2cpp_object_unbox(curObj) : (void *)curObj;
    if (!target)
        return;

    // Path A: indexable (get_Count / get_count + get_Item)
    MethodInfo *miCount = FindConcreteMethodInHierarchy(curCls, "get_Count", 0);
    if (!miCount) miCount = FindConcreteMethodInHierarchy(curCls, "get_count", 0);
    MethodInfo *miItem = FindConcreteMethodInHierarchy(curCls, "get_Item", 1);
    if (miCount && miItem)
    {
        int32_t cnt = std::clamp(UnboxInt32(InvokeChecked(miCount, target, nullptr), 0), 0, maxItems);
        out.reserve((size_t)cnt);
        for (int32_t i = 0; i < cnt; ++i)
        {
            int32_t idx = i;
            void *p[1] = { &idx };
            if (Il2CppObject *elem = InvokeChecked(miItem, target, p))
                out.push_back(elem);
        }
        return;
    }

    // Path B: enumerator fallback (supports ValueType & reference enumerators)
    MethodInfo *miGetEnum = FindConcreteMethodInHierarchy(curCls, "GetEnumerator", 0);
    if (!miGetEnum)
        miGetEnum = FindConcreteMethodInHierarchy(curCls, "System.Collections.IEnumerable.GetEnumerator", 0);
    if (miGetEnum)
    {
        if (Il2CppObject *en = InvokeChecked(miGetEnum, target, nullptr))
        {
            Il2CppClass *enCls = api.il2cpp_object_get_class(en);
            bool enValType = (enCls && api.il2cpp_class_is_valuetype) ? api.il2cpp_class_is_valuetype(enCls) : false;
            void *enTarget = (enValType && api.il2cpp_object_unbox) ? api.il2cpp_object_unbox(en) : (void *)en;
            if (enCls && enTarget)
            {
                MethodInfo *miMoveNext = FindConcreteMethodInHierarchy(enCls, "MoveNext", 0);
                MethodInfo *miCurrent  = FindConcreteMethodInHierarchy(enCls, "get_Current", 0);
                MethodInfo *miDispose  = FindConcreteMethodInHierarchy(enCls, "Dispose", 0);
                if (miMoveNext && miCurrent)
                {
                    for (int step = 0; step < maxItems; ++step)
                    {
                        if (!UnboxBool(InvokeChecked(miMoveNext, enTarget, nullptr), false))
                            break;
                        if (Il2CppObject *elem = InvokeChecked(miCurrent, enTarget, nullptr))
                            out.push_back(elem);
                    }
                }
                if (miDispose)
                    InvokeChecked(miDispose, enTarget, nullptr);
            }
        }
    }
}

double ReadGameTimeSec()
{
    if (g_miBcGetFixedPlayTime && g_fixedTimeValSize != 0)
    {
        double t = 0.0;
        if (UnboxFpOrFloat(InvokeChecked(g_miBcGetFixedPlayTime, nullptr, nullptr), g_fixedTimeValSize, t))
            return std::max(0.0, t);
    }
    if (g_miBcGetFixedFrameCnt)
    {
        int32_t frames = UnboxInt32(InvokeChecked(g_miBcGetFixedFrameCnt, nullptr, nullptr), -1);
        if (frames >= 0)
            return (double)frames / 30.0;
    }
    return -1.0;
}

bool ReadBattlePaused(Il2CppObject *bc)
{
    if (!bc) return false;
    if (g_miBcGetIsPaused && UnboxBool(InvokeChecked(g_miBcGetIsPaused, bc, nullptr), false))
        return true;
    if (g_miBcGetIsPausedOrNotPlay && UnboxBool(InvokeChecked(g_miBcGetIsPausedOrNotPlay, bc, nullptr), false))
        return true;
    return false;
}

void ResolveDamageTypeEnum()
{
    g_dmgPhys  = 1;
    g_dmgMagic = 2;
    g_dmgPure  = 3;
    g_dmgElem  = 5;

    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_class_get_fields || !api.il2cpp_field_static_get_value || !api.il2cpp_field_get_name)
        return;

    Il2CppClass *cls = ir::FindClass("Torappu.Battle.DamageType");
    if (!cls)
        cls = ir::FindClass("Torappu.DamageType");
    if (!cls)
    {
        Log("[dps_meter] INFO: DamageType enum not found; using fallback 1/2/3/5");
        return;
    }

    void *iter = nullptr;
    while (FieldInfo *fi = api.il2cpp_class_get_fields(cls, &iter))
    {
        if (!fi) continue;
        const char *fname = api.il2cpp_field_get_name(fi);
        if (!fname || std::strcmp(fname, "value__") == 0) continue;

        bool isConst = false;
        if (api.il2cpp_field_is_literal && api.il2cpp_field_is_literal(fi))
            isConst = true;
        if (!isConst && api.il2cpp_field_get_flags)
        {
            uint32_t flags = api.il2cpp_field_get_flags(fi);
            if ((flags & (kFieldAttrStatic | kFieldAttrLiteral)) != 0)
                isConst = true;
        }
        if (!isConst) continue;

        uint8_t buf[8] = {};
        api.il2cpp_field_static_get_value(fi, buf);
        int32_t val = 0;
        if (api.il2cpp_field_get_type && api.il2cpp_type_get_type)
        {
            int te = api.il2cpp_type_get_type(api.il2cpp_field_get_type(fi));
            if (te == IL2CPP_TYPE_I1)      val = (int32_t)(*(const int8_t *)buf);
            else if (te == IL2CPP_TYPE_U1) val = (int32_t)(*(const uint8_t *)buf);
            else if (te == IL2CPP_TYPE_I2) val = (int32_t)(*(const int16_t *)buf);
            else if (te == IL2CPP_TYPE_U2) val = (int32_t)(*(const uint16_t *)buf);
            else if (te == IL2CPP_TYPE_I8) val = (int32_t)(*(const int64_t *)buf);
            else if (te == IL2CPP_TYPE_U8) val = (int32_t)(*(const uint64_t *)buf);
            else                           std::memcpy(&val, buf, sizeof(val));
        }
        else
        {
            std::memcpy(&val, buf, sizeof(val));
        }
        if (std::strcmp(fname, "PHYSICAL") == 0)
            g_dmgPhys = val;
        else if (std::strcmp(fname, "MAGICAL") == 0 || std::strcmp(fname, "MAGIC") == 0)
            g_dmgMagic = val;
        else if (std::strcmp(fname, "PURE") == 0 || std::strcmp(fname, "TRUE") == 0)
            g_dmgPure = val;
        else if (std::strcmp(fname, "ELEMENT") == 0 || std::strcmp(fname, "ELEMENTAL") == 0)
            g_dmgElem = val;
    }
}

void ResolveStageIdReflection()
{
    g_miBcGetStageId   = nullptr;
    g_miBcGetStageData = nullptr;
    g_clsStageData     = nullptr;
    g_miSdGetStageId   = nullptr;
    g_fiSdStageId      = nullptr;

    Il2CppClass *clsBc = ir::FindClass("Torappu.Battle.BattleController");
    if (!clsBc) return;

    g_miBcGetStageId = FindConcreteMethod(clsBc, "get_stageId", 0);
    if (!g_miBcGetStageId)
        g_miBcGetStageId = FindConcreteMethod(clsBc, "get_curStageId", 0);
    if (g_miBcGetStageId) return;

    g_miBcGetStageData = FindConcreteMethod(clsBc, "get_stageData", 0);
    if (!g_miBcGetStageData) return;

    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_method_get_return_type || !api.il2cpp_class_from_type)
        return;
    Il2CppType *rt = api.il2cpp_method_get_return_type(g_miBcGetStageData);
    if (!rt) return;
    Il2CppClass *sdCls = api.il2cpp_class_from_type(rt);
    if (!sdCls) return;

    g_clsStageData = sdCls;
    g_miSdGetStageId = FindConcreteMethod(sdCls, "get_stageId", 0);
    if (!g_miSdGetStageId)
    {
        FieldInfo *fi = ir::ClassField(sdCls, "stageId");
        if (fi && IsInstanceStringField(fi))
            g_fiSdStageId = fi;
    }
}

std::string TryReadStageId(Il2CppObject *bc)
{
    if (!bc || !g_stageIdReady.load(std::memory_order_acquire))
        return "unknown_stage";
    std::string sid;
    if (g_miBcGetStageId)
        sid = Il2CppStringToUtf8(InvokeChecked(g_miBcGetStageId, bc, nullptr));
    else if (g_miBcGetStageData && (g_miSdGetStageId || g_fiSdStageId))
    {
        Il2CppObject *sd = InvokeChecked(g_miBcGetStageData, bc, nullptr);
        if (sd)
        {
            if (g_miSdGetStageId)
                sid = Il2CppStringToUtf8(InvokeChecked(g_miSdGetStageId, sd, nullptr));
            else if (g_fiSdStageId && IsInstanceOf(sd, g_clsStageData) &&
                     IsInstanceStringField(g_fiSdStageId))
                sid = Il2CppStringToUtf8(ir::ReadFieldObject(sd, g_fiSdStageId));
        }
    }
    return sid.empty() ? "unknown_stage" : sid;
}

void ReadEntityDataName(Il2CppObject *data, std::string &outName)
{
    outName.clear();
    if (!data) return;
    if (g_fiDataNameCn && (!g_clsBattleEntityData || IsInstanceOf(data, g_clsBattleEntityData)))
        outName = Il2CppStringToUtf8(ir::ReadFieldObject(data, g_fiDataNameCn));
    if (outName.empty() && g_fiDataNameEn && (!g_clsBattleEntityData || IsInstanceOf(data, g_clsBattleEntityData)))
        outName = Il2CppStringToUtf8(ir::ReadFieldObject(data, g_fiDataNameEn));
}

void ReadCharDataFields(Il2CppObject *charObj, std::string &outName, std::string &outHostKey)
{
    outName.clear();
    outHostKey.clear();
    if (!charObj || !g_miCharGetData)
        return;
    Il2CppObject *data = InvokeChecked(g_miCharGetData, charObj, nullptr);
    if (!data) return;
    ReadEntityDataName(data, outName);
    if (g_fiDataTokenOrHostKey && (!g_clsBattleCharData || IsInstanceOf(data, g_clsBattleCharData)))
        outHostKey = Il2CppStringToUtf8(ir::ReadFieldObject(data, g_fiDataTokenOrHostKey));
}

bool InspectPlayerUnit(Il2CppObject *obj, UnitIdentity &out)
{
    if (!obj || !g_clsCharacter || !g_miCharGetId)
        return false;
    if (!IsInstanceOf(obj, g_clsCharacter))
        return false;

    std::string cid = Il2CppStringToUtf8(InvokeChecked(g_miCharGetId, obj, nullptr));
    if (cid.empty())
        return false;

    bool isToken = false;
    if (g_miCharGetIsToken)
        isToken = UnboxBool(InvokeChecked(g_miCharGetIsToken, obj, nullptr), false);
    if (!isToken && g_clsToken && IsInstanceOf(obj, g_clsToken))
        isToken = true;

    bool isPlayer = g_miCharGetIsPlayer
                        ? UnboxBool(InvokeChecked(g_miCharGetIsPlayer, obj, nullptr), false)
                        : false;

    std::string dispName, hostKey;
    ReadCharDataFields(obj, dispName, hostKey);

    int32_t instUid = 0;
    if (g_miBobjGetInstUid)
        instUid = UnboxInt32(InvokeVirtualChecked(g_miBobjGetInstUid, obj, nullptr), 0);

    if (!isToken)
    {
        if (!isPlayer)
            return false;
        out.owner_id    = cid;
        out.source_id   = cid;
        out.owner_name  = dispName;
        out.source_name = dispName;
        out.inst_uid    = instUid;
        out.is_token    = false;
        return true;
    }

    if (g_clsToken && g_miTokGetIsEnemySide && IsInstanceOf(obj, g_clsToken))
    {
        if (UnboxBool(InvokeChecked(g_miTokGetIsEnemySide, obj, nullptr), false))
            return false;
    }

    bool isAlly = isPlayer;
    if (!isAlly && g_miBobjGetSide)
    {
        int32_t side = UnboxInt32(InvokeVirtualChecked(g_miBobjGetSide, obj, nullptr), 0);
        if (side == 1)
            isAlly = true;
    }

    std::string ownerId;
    std::string ownerName;
    if (g_miUnitFetchHost)
    {
        Il2CppObject *host = InvokeVirtualChecked(g_miUnitFetchHost, obj, nullptr);
        if (host && host != obj && IsInstanceOf(host, g_clsCharacter))
        {
            bool hostPlayer = !g_miCharGetIsPlayer ||
                              UnboxBool(InvokeChecked(g_miCharGetIsPlayer, host, nullptr), false);
            if (hostPlayer)
            {
                ownerId = Il2CppStringToUtf8(InvokeChecked(g_miCharGetId, host, nullptr));
                std::string dummyHostKey;
                ReadCharDataFields(host, ownerName, dummyHostKey);
                isAlly = true;
            }
        }
    }

    if (ownerId.empty() && !hostKey.empty() && isAlly)
        ownerId = hostKey;

    if (ownerId.empty())
    {
        if (!isPlayer)
            return false;
        ownerId   = cid;
        ownerName = dispName;
    }

    out.owner_id    = std::move(ownerId);
    out.source_id   = std::move(cid);
    out.owner_name  = std::move(ownerName);
    out.source_name = std::move(dispName);
    out.inst_uid    = instUid;
    out.is_token    = true;
    return true;
}

double TryReadCreatedTimeSec(Il2CppObject *obj, double fallbackSec)
{
    if (!obj || !g_miCharGetCreatedTime || g_createdTimeSz == 0)
        return fallbackSec;
    double t = 0.0;
    if (UnboxFpOrFloat(InvokeVirtualChecked(g_miCharGetCreatedTime, obj, nullptr), g_createdTimeSz, t) && t >= 0.0)
        return t;
    return fallbackSec;
}

bool IsUnitInSkillState(Il2CppObject *obj, bool isToken)
{
    if (!obj || !g_miCharGetIsInSkill)
        return false;
    if (UnboxBool(InvokeChecked(g_miCharGetIsInSkill, obj, nullptr), false))
        return true;
    if (isToken && g_miUnitFetchHost)
    {
        Il2CppObject *host = InvokeVirtualChecked(g_miUnitFetchHost, obj, nullptr);
        if (host && host != obj && IsInstanceOf(host, g_clsCharacter))
            return UnboxBool(InvokeChecked(g_miCharGetIsInSkill, host, nullptr), false);
    }
    return false;
}

void CacheNamesLocked(const UnitIdentity &u)
{
    if (!u.source_id.empty() && !u.source_name.empty())
        g_charNameCache[u.source_id] = u.source_name;
    if (!u.owner_id.empty() && !u.owner_name.empty())
        g_charNameCache[u.owner_id] = u.owner_name;
}

std::string ResolveNameLocked(const std::string &id)
{
    if (auto it = g_customCharNames.find(id); it != g_customCharNames.end() && !it->second.empty())
        return it->second;
    if (auto it = g_charNameCache.find(id); it != g_charNameCache.end() && !it->second.empty())
        return it->second;
    return id;
}

void PruneRecentLocked(double nowGameSec)
{
    double cutoff = nowGameSec - kRecentWindowSec;
    while (!g_recentSamples.empty() && g_recentSamples.front().t < cutoff)
        g_recentSamples.pop_front();
    while (g_recentSamples.size() > kMaxRecentSamples)
        g_recentSamples.pop_front();
}

void CloseSkillWindowLocked(const std::string &skey, const OpenSkillWindow &open, double elapsed)
{
    double endSec = std::max(open.start_sec, elapsed);
    if (endSec - open.start_sec < 0.15 || g_skillWindows.size() >= kMaxSkillWindows)
        return;
    double curTotalDmg = 0.0;
    if (auto it = g_sources.find(skey); it != g_sources.end())
        curTotalDmg = it->second.stats.TotalDamage();
    double dmg = std::max(0.0, curTotalDmg - open.start_total_dmg);
    const std::string &nameKey = !open.source_id.empty() ? open.source_id : open.owner_id;
    g_skillWindows.push_back(SkillWindow{
        open.owner_id,
        open.source_id,
        ResolveNameLocked(nameKey),
        open.is_token,
        open.start_sec,
        endSec,
        dmg,
        false
    });
}

void CloseAllOpenIntervalsLocked(double endGameSec)
{
    for (const auto &[uid, iv] : g_openIntervals)
    {
        if (endGameSec > iv.start_sec)
            g_closedIntervals.push_back(ClosedInterval{iv.owner_id, iv.source_key, iv.start_sec, endGameSec});
    }
    g_openIntervals.clear();

    if (!g_openSkills.empty())
    {
        double elapsed = std::max(0.0, endGameSec - g_baseGameTimeSec);
        std::vector<std::pair<std::string, OpenSkillWindow>> pending;
        pending.reserve(g_openSkills.size());
        for (const auto &[skey, open] : g_openSkills)
            pending.emplace_back(skey, open);
        std::sort(pending.begin(), pending.end(), [](const auto &a, const auto &b) {
            if (std::fabs(a.second.start_sec - b.second.start_sec) > 1e-6)
                return a.second.start_sec < b.second.start_sec;
            return a.first < b.first;
        });
        for (const auto &[skey, open] : pending)
            CloseSkillWindowLocked(skey, open, elapsed);
        g_openSkills.clear();
    }
}

void ResetLocked(bool preserveOpenDeployments)
{
    g_sources.clear();
    g_closedIntervals.clear();
    g_recentSamples.clear();
    g_timeline.clear();
    g_openSkills.clear();
    g_skillWindows.clear();
    if (preserveOpenDeployments)
    {
        g_baseGameTimeSec = g_rawGameTimeSec;
        g_durationSec     = 0.0;
        g_lastTimelineSec = g_rawGameTimeSec;
        for (auto &[uid, iv] : g_openIntervals)
            iv.start_sec = g_rawGameTimeSec;
    }
    else
    {
        g_openIntervals.clear();
        g_durationSec = 0.0;
    }
}

void AppendTimelinePointLocked()
{
    double fullDiv   = std::max(1.0, g_durationSec);
    double recentDiv = std::clamp(g_durationSec, 1.0, kRecentWindowSec);
    double cutoff    = g_rawGameTimeSec - kRecentWindowSec;

    double totDmg = 0.0;
    for (const auto &[k, e] : g_sources)
        totDmg += e.stats.TotalDamage();

    double rDmg = 0.0, rHeal = 0.0, rTak = 0.0;
    for (const auto &sp : g_recentSamples)
    {
        if (sp.t < cutoff) continue;
        rDmg  += sp.dmg;
        rHeal += sp.heal;
        rTak  += sp.taken;
    }

    if (g_timeline.size() >= kMaxTimelinePoints)
        g_timeline.erase(g_timeline.begin());
    g_timeline.push_back(TimelinePoint{
        g_durationSec,
        rDmg / recentDiv,
        totDmg / fullDiv,
        rHeal / recentDiv,
        rTak / recentDiv,
        (int)g_enemies.size(),
        (int)g_openSkills.size()
    });
}

double ComputeMergedIntervalDurationLocked(const std::string &targetId, bool byOwner,
                                           double baseSec, double nowSec)
{
    std::vector<std::pair<double, double>> spans;
    spans.reserve(8);

    auto collect = [&](const std::string &oid, const std::string &skey, double s, double e) {
        if (byOwner ? (oid != targetId) : (skey != targetId))
            return;
        double a = std::max(s, baseSec);
        double b = std::min(e, nowSec);
        if (b > a)
            spans.emplace_back(a, b);
    };

    for (const auto &iv : g_closedIntervals)
        collect(iv.owner_id, iv.source_key, iv.start_sec, iv.end_sec);
    for (const auto &[uid, iv] : g_openIntervals)
        collect(iv.owner_id, iv.source_key, iv.start_sec, nowSec);

    if (spans.empty())
        return 0.0;

    std::sort(spans.begin(), spans.end());
    double total = 0.0;
    double curStart = spans[0].first;
    double curEnd   = spans[0].second;
    for (size_t i = 1; i < spans.size(); ++i)
    {
        if (spans[i].first <= curEnd)
        {
            if (spans[i].second > curEnd)
                curEnd = spans[i].second;
        }
        else
        {
            total += (curEnd - curStart);
            curStart = spans[i].first;
            curEnd   = spans[i].second;
        }
    }
    total += (curEnd - curStart);
    return total;
}

bool IsProcessForeground()
{
    HWND fg = GetForegroundWindow();
    if (!fg) return false;
    DWORD fgPid = 0;
    GetWindowThreadProcessId(fg, &fgPid);
    return fgPid == GetCurrentProcessId();
}

double Round1(double v)
{
    if (!std::isfinite(v)) return 0.0;
    return std::round(v * 10.0) / 10.0;
}

void FormatCompact(double val, char *buf, size_t cap)
{
    double av = std::fabs(val);
    if (av >= 1000000.0)
        std::snprintf(buf, cap, "%.2fM", val / 1000000.0);
    else if (av >= 10000.0)
        std::snprintf(buf, cap, "%.1fk", val / 1000.0);
    else if (av >= 1000.0)
        std::snprintf(buf, cap, "%.2fk", val / 1000.0);
    else
        std::snprintf(buf, cap, "%.0f", val);
}

std::string TruncateUtf8Cols(const std::string &s, size_t maxCols)
{
    size_t cols = 0;
    size_t i = 0;
    size_t cutBeforeEllipsis = 0;
    while (i < s.size())
    {
        unsigned char c = (unsigned char)s[i];
        size_t charLen = 1;
        size_t charCols = 1;
        if ((c & 0x80u) == 0)
        {
            charLen = 1;
            charCols = 1;
        }
        else if ((c & 0xE0u) == 0xC0u)
        {
            charLen = 2;
            charCols = 2;
        }
        else if ((c & 0xF0u) == 0xE0u)
        {
            charLen = 3;
            charCols = 2;
        }
        else if ((c & 0xF8u) == 0xF0u)
        {
            charLen = 4;
            charCols = 2;
        }
        if (i + charLen > s.size())
            charLen = s.size() - i;

        if (cols + charCols + 2 <= maxCols)
            cutBeforeEllipsis = i + charLen;
        if (cols + charCols > maxCols)
            return s.substr(0, cutBeforeEllipsis) + "..";

        cols += charCols;
        i += charLen;
    }
    return s;
}

std::wstring ResolveHistoryDirW()
{
    wchar_t buf[MAX_PATH] = {};
    DWORD n = GetEnvironmentVariableW(L"LOCALAPPDATA", buf, MAX_PATH);
    std::wstring base;
    if (n > 0 && n < MAX_PATH)
        base = std::wstring(buf, n) + L"\\ArknightsCS";
    else
    {
        DWORD tn = GetTempPathW(MAX_PATH, buf);
        base = (tn > 0 && tn < MAX_PATH ? std::wstring(buf, tn) : L"C:\\Temp\\") + L"ArknightsCS";
    }
    CreateDirectoryW(base.c_str(), nullptr);
    std::wstring hist = base + L"\\battle_history";
    CreateDirectoryW(hist.c_str(), nullptr);
    return hist;
}

bool IsValidHistoryId(const std::string &id)
{
    if (id.empty() || id.size() > 96) return false;
    for (char c : id)
    {
        if (!std::isalnum((unsigned char)c) && c != '_' && c != '-' && c != '.')
            return false;
    }
    if (id.find("..") != std::string::npos) return false;
    return true;
}

std::string SanitizeStageSlug(const std::string &stage)
{
    std::string out;
    out.reserve(std::min<size_t>(stage.size(), 32));
    for (char c : stage)
    {
        if (std::isalnum((unsigned char)c) || c == '_' || c == '-')
            out.push_back(c);
        else if (out.empty() || out.back() != '_')
            out.push_back('_');
        if (out.size() >= 32) break;
    }
    return out.empty() ? "stage" : out;
}

ak::json::Value BuildTimelineJsonLocked(size_t maxPoints = 0)
{
    ak::json::Value tlArr = ak::json::Value::MakeArray();
    size_t startIdx = 0;
    if (maxPoints > 0 && g_timeline.size() > maxPoints)
        startIdx = g_timeline.size() - maxPoints;
    for (size_t i = startIdx; i < g_timeline.size(); ++i)
    {
        const auto &pt = g_timeline[i];
        ak::json::Value p = ak::json::Value::MakeObject();
        p["t"]             = Round1(pt.t);
        p["dps5"]          = Round1(pt.dps5);
        p["dps"]           = Round1(pt.dps);
        p["hps5"]          = Round1(pt.hps5);
        p["dtps5"]         = Round1(pt.dtps5);
        p["enemies"]       = pt.enemies;
        p["active_skills"] = pt.active_skills;
        tlArr.Push(std::move(p));
    }
    return tlArr;
}

ak::json::Value BuildSkillWindowsJsonLocked(double currentElapsed)
{
    std::vector<SkillWindow> all;
    all.reserve(g_skillWindows.size() + g_openSkills.size());
    for (const auto &w : g_skillWindows)
    {
        SkillWindow copy = w;
        const std::string &nameKey = !copy.source_id.empty() ? copy.source_id : copy.char_id;
        std::string resolved = ResolveNameLocked(nameKey);
        if (!resolved.empty())
            copy.name = std::move(resolved);
        copy.active = false;
        all.push_back(std::move(copy));
    }
    for (const auto &[skey, open] : g_openSkills)
    {
        double endSec = std::max(open.start_sec, currentElapsed);
        double curTotalDmg = 0.0;
        if (auto it = g_sources.find(skey); it != g_sources.end())
            curTotalDmg = it->second.stats.TotalDamage();
        double dmg = std::max(0.0, curTotalDmg - open.start_total_dmg);
        const std::string &nameKey = !open.source_id.empty() ? open.source_id : open.owner_id;
        all.push_back(SkillWindow{
            open.owner_id,
            open.source_id,
            ResolveNameLocked(nameKey),
            open.is_token,
            open.start_sec,
            endSec,
            dmg,
            true
        });
    }
    std::sort(all.begin(), all.end(), [](const SkillWindow &a, const SkillWindow &b) {
        if (std::fabs(a.start_sec - b.start_sec) > 1e-6)
            return a.start_sec < b.start_sec;
        if (a.char_id != b.char_id)
            return a.char_id < b.char_id;
        return a.source_id < b.source_id;
    });

    ak::json::Value arr = ak::json::Value::MakeArray();
    for (const auto &w : all)
    {
        ak::json::Value obj = ak::json::Value::MakeObject();
        obj["char_id"]   = w.char_id;
        obj["source_id"] = w.source_id;
        obj["name"]      = w.name;
        obj["is_token"]  = w.is_token;
        obj["start_sec"] = Round1(w.start_sec);
        obj["end_sec"]   = Round1(w.end_sec);
        obj["dmg"]       = Round1(w.dmg);
        obj["active"]    = w.active;
        arr.Push(std::move(obj));
    }
    return arr;
}

// Build complete snapshot payload (shared by live SSE/REST and local history archive)
ak::json::Value BuildSnapshotValueLocked(const std::string &modeStr, const std::string &adminUrl,
                                         bool includeEnemies)
{
    const double nowSec    = g_rawGameTimeSec;
    const double baseSec   = g_baseGameTimeSec;
    const double elapsed   = std::max(0.0, g_durationSec);
    const double fullDiv   = std::max(1.0, elapsed);
    const double recentDiv = std::clamp(elapsed, 1.0, kRecentWindowSec);
    const double cutoff    = nowSec - kRecentWindowSec;

    std::unordered_map<std::string, double> recentDmgBySrc;
    std::unordered_map<std::string, double> recentHealBySrc;
    std::unordered_map<std::string, double> recentTakenBySrc;
    double teamRecentDmg = 0.0, teamRecentHeal = 0.0, teamRecentTaken = 0.0;

    for (const auto &sp : g_recentSamples)
    {
        if (sp.t < cutoff) continue;
        if (sp.dmg > 0.0)   { recentDmgBySrc[sp.source_key]   += sp.dmg;   teamRecentDmg   += sp.dmg; }
        if (sp.heal > 0.0)  { recentHealBySrc[sp.source_key]  += sp.heal;  teamRecentHeal  += sp.heal; }
        if (sp.taken > 0.0) { recentTakenBySrc[sp.source_key] += sp.taken; teamRecentTaken += sp.taken; }
    }

    double teamTotalDmg = 0.0, teamEffDmg = 0.0, teamOverkill = 0.0;
    double teamHeal = 0.0, teamTaken = 0.0;

    ak::json::Value srcArr = ak::json::Value::MakeArray();
    for (const auto &[skey, entry] : g_sources)
    {
        if (!entry.stats.HasActivity()) continue;
        const OpStats &s = entry.stats;
        double td = s.TotalDamage();
        teamTotalDmg += td;
        teamEffDmg   += s.effective_dmg;
        teamOverkill += s.overkill_dmg;
        teamHeal     += s.heal;
        teamTaken    += s.dmg_taken;

        double srcActive = ComputeMergedIntervalDurationLocked(skey, false, baseSec, nowSec);
        double ownActive = ComputeMergedIntervalDurationLocked(entry.owner_id, true, baseSec, nowSec);

        ak::json::Value item = ak::json::Value::MakeObject();
        item["source_key"]       = skey;
        item["owner_id"]         = entry.owner_id;
        item["source_id"]        = entry.source_id;
        item["owner_name"]       = ResolveNameLocked(entry.owner_id);
        item["source_name"]      = ResolveNameLocked(entry.source_id);
        item["is_token"]         = entry.is_token;
        item["phys"]             = Round1(s.phys_dmg);
        item["arts"]             = Round1(s.arts_dmg);
        item["true_dmg"]         = Round1(s.true_dmg);
        item["elem"]             = Round1(s.elem_dmg);
        item["total_dmg"]        = Round1(td);
        item["eff_dmg"]          = Round1(s.effective_dmg);
        item["overkill"]         = Round1(s.overkill_dmg);
        item["skill_dmg"]        = Round1(s.skill_dmg);
        item["skill_sec"]        = Round1(s.skill_sec);
        item["heal"]             = Round1(s.heal);
        item["taken"]            = Round1(s.dmg_taken);
        item["hits"]             = s.hits;
        item["skill_hits"]       = s.skill_hits;
        item["active_sec"]       = Round1(srcActive);
        item["owner_active_sec"] = Round1(ownActive);
        item["recent_dmg_5s"]    = Round1(recentDmgBySrc[skey]);
        item["recent_heal_5s"]   = Round1(recentHealBySrc[skey]);
        item["recent_taken_5s"]  = Round1(recentTakenBySrc[skey]);
        srcArr.Push(std::move(item));
    }

    ak::json::Value team = ak::json::Value::MakeObject();
    team["total_dmg"]      = Round1(teamTotalDmg);
    team["total_eff_dmg"]  = Round1(teamEffDmg);
    team["total_overkill"] = Round1(teamOverkill);
    team["total_heal"]     = Round1(teamHeal);
    team["total_taken"]    = Round1(teamTaken);
    team["dps_full"]       = Round1(teamTotalDmg / fullDiv);
    team["dps_5s"]         = Round1(teamRecentDmg / recentDiv);
    team["hps_full"]       = Round1(teamHeal / fullDiv);
    team["hps_5s"]         = Round1(teamRecentHeal / recentDiv);
    team["dtps_full"]      = Round1(teamTaken / fullDiv);
    team["dtps_5s"]        = Round1(teamRecentTaken / recentDiv);

    ak::json::Value tlArr = BuildTimelineJsonLocked(includeEnemies ? kMaxLiveSseTimelinePoints : 0);

    ak::json::Value root = ak::json::Value::MakeObject();
    root["schema"]        = 1;
    root["mode"]          = modeStr;
    root["admin_url"]     = adminUrl;
    root["in_battle"]     = g_inBattle;
    root["is_paused"]     = g_isPaused;
    root["last_victory"]  = g_lastVictory;
    root["stage_id"]      = g_stageId.empty() ? "unknown_stage" : g_stageId;
    root["duration_sec"]  = Round1(elapsed);
    root["raw_game_time"] = Round1(nowSec);
    root["recent_div"]    = Round1(recentDiv);
    root["hud_visible"]   = g_visible.load(std::memory_order_relaxed);
    root["team"]          = std::move(team);
    root["sources"]       = std::move(srcArr);
    root["timeline"]      = std::move(tlArr);
    root["skill_windows"] = BuildSkillWindowsJsonLocked(elapsed);

    if (includeEnemies)
    {
        ak::json::Value enArr = ak::json::Value::MakeArray();
        for (const auto &e : g_enemies)
        {
            ak::json::Value eo = ak::json::Value::MakeObject();
            eo["id"]      = e.id;
            eo["name"]    = e.name;
            eo["hp"]      = Round1(e.hp);
            eo["max_hp"]  = Round1(e.max_hp);
            eo["is_boss"] = e.is_boss;
            enArr.Push(std::move(eo));
        }
        root["enemies"] = std::move(enArr);
    }

    return root;
}

void WriteLocalHistoryFile(const std::string &recordId, const std::string &jsonText)
{
    std::wstring dirW = ResolveHistoryDirW();
    std::wstring dstW = dirW + L"\\" + WideFromUtf8(recordId) + L".json";
    std::wstring tmpW = dstW + L".tmp";

    HANDLE h = CreateFileW(tmpW.c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr,
                           CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (h != INVALID_HANDLE_VALUE)
    {
        DWORD written = 0;
        WriteFile(h, jsonText.data(), (DWORD)jsonText.size(), &written, nullptr);
        CloseHandle(h);
        MoveFileExW(tmpW.c_str(), dstW.c_str(), MOVEFILE_REPLACE_EXISTING);
    }

    // Prune oldest records beyond kMaxLocalHistory
    std::vector<std::wstring> files;
    WIN32_FIND_DATAW fd = {};
    HANDLE hf = FindFirstFileW((dirW + L"\\*.json").c_str(), &fd);
    if (hf != INVALID_HANDLE_VALUE)
    {
        do
        {
            if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY))
                files.push_back(fd.cFileName);
        } while (FindNextFileW(hf, &fd));
        FindClose(hf);
    }
    if (files.size() > kMaxLocalHistory)
    {
        std::sort(files.begin(), files.end()); // timestamp prefix -> oldest first
        size_t toDel = files.size() - kMaxLocalHistory;
        for (size_t i = 0; i < toDel; ++i)
            DeleteFileW((dirW + L"\\" + files[i]).c_str());
    }
}

// Report JSON aggregates by owner_id for full compatibility with :8444 /api/admin/reports
ak::json::Value BuildReportJsonLocked(bool victory)
{
    std::unordered_map<std::string, OpStats> byOwner;
    for (const auto &[skey, entry] : g_sources)
    {
        if (!entry.stats.HasActivity())
            continue;
        byOwner[entry.owner_id].AddFrom(entry.stats);
    }

    std::vector<std::pair<std::string, OpStats>> rows;
    rows.reserve(byOwner.size());
    for (auto &[cid, st] : byOwner)
        rows.emplace_back(cid, st);
    std::sort(rows.begin(), rows.end(), [](const auto &a, const auto &b) {
        return a.second.TotalOutput() > b.second.TotalOutput();
    });

    ak::json::Value root = ak::json::Value::MakeObject();
    root["stage_id"]     = g_stageId.empty() ? "unknown_stage" : g_stageId;
    root["mode"]         = "battle";
    root["duration_sec"] = Round1(std::max(0.0, g_durationSec));
    root["victory"]      = victory;
    root["source"]       = "ak_mod";
    root["note"]         = "";

    ak::json::Value ops = ak::json::Value::MakeArray();
    for (const auto &[cid, st] : rows)
    {
        ak::json::Value item = ak::json::Value::MakeObject();
        item["char_id"]   = cid;
        item["phys_dmg"]  = Round1(st.phys_dmg);
        item["arts_dmg"]  = Round1(st.arts_dmg);
        item["true_dmg"]  = Round1(st.true_dmg);
        item["elem_dmg"]  = Round1(st.elem_dmg);
        item["eff_dmg"]   = Round1(st.effective_dmg);
        item["overkill"]  = Round1(st.overkill_dmg);
        item["skill_dmg"] = Round1(st.skill_dmg);
        item["skill_sec"] = Round1(st.skill_sec);
        item["heal"]      = Round1(st.heal);
        item["dmg_taken"] = Round1(st.dmg_taken);
        item["hits"]      = st.hits;
        ops.Push(std::move(item));
    }
    root["operators"]     = std::move(ops);
    root["timeline"]      = BuildTimelineJsonLocked(0);
    root["skill_windows"] = BuildSkillWindowsJsonLocked(std::max(0.0, g_durationSec));
    return root;
}

void SampleLiveUnitsOnTick(Il2CppObject *bc, double dtSec)
{
    if (!bc || !g_miBcGetUnitMgr)
        return;
    Il2CppObject *um = InvokeChecked(g_miBcGetUnitMgr, bc, nullptr);
    if (!um) return;

    // 1. Sample active skill state & cast intervals on deployed player characters
    if (g_miUmGetCharacters && g_miCharGetIsInSkill && dtSec >= 0.0)
    {
        Il2CppObject *chars = InvokeChecked(g_miUmGetCharacters, um, nullptr);
        std::vector<Il2CppObject *> list;
        SnapshotObjectList(chars, list, 64);

        std::vector<UnitIdentity> allUnits;
        std::unordered_map<std::string, UnitIdentity> activeSkills;
        allUnits.reserve(list.size());
        for (Il2CppObject *ch : list)
        {
            UnitIdentity ident;
            if (!InspectPlayerUnit(ch, ident))
                continue;
            if (IsUnitInSkillState(ch, ident.is_token))
            {
                std::string skey = MakeSourceKey(ident.owner_id, ident.source_id);
                activeSkills.try_emplace(std::move(skey), ident);
            }
            allUnits.push_back(std::move(ident));
        }

        double addDt = (dtSec > 0.0 && dtSec <= 1.0) ? dtSec : 0.0;
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_inBattle)
        {
            for (const auto &u : allUnits)
                CacheNamesLocked(u);

            double elapsed = std::max(0.0, g_rawGameTimeSec - g_baseGameTimeSec);

            for (auto it = g_openSkills.begin(); it != g_openSkills.end(); )
            {
                if (activeSkills.find(it->first) == activeSkills.end())
                {
                    CloseSkillWindowLocked(it->first, it->second, elapsed);
                    it = g_openSkills.erase(it);
                }
                else
                {
                    ++it;
                }
            }

            for (const auto &[skey, ident] : activeSkills)
            {
                SourceEntry &entry = g_sources[skey];
                if (entry.source_id.empty())
                {
                    entry.owner_id  = ident.owner_id;
                    entry.source_id = ident.source_id;
                    entry.is_token  = ident.is_token;
                }
                if (addDt > 0.0)
                    entry.stats.skill_sec += addDt;

                if (g_openSkills.find(skey) == g_openSkills.end())
                {
                    g_openSkills.emplace(skey, OpenSkillWindow{
                        ident.owner_id,
                        ident.source_id,
                        ident.is_token,
                        elapsed,
                        entry.stats.TotalDamage()
                    });
                }
            }
        }
    }

    // 2. Snapshot alive enemies (for SideRail / Console enemy HP panel)
    if (g_miUmGetEnemies && g_miEntGetHp && g_hpValSize != 0)
    {
        Il2CppObject *enemiesObj = InvokeChecked(g_miUmGetEnemies, um, nullptr);
        std::vector<Il2CppObject *> list;
        SnapshotObjectList(enemiesObj, list, 128);

        std::vector<LiveEnemyInfo> snap;
        snap.reserve(std::min<size_t>(list.size(), kMaxLiveEnemies));
        for (Il2CppObject *en : list)
        {
            if (!en) continue;
            if (g_miEntGetIsAlive && !UnboxBool(InvokeVirtualChecked(g_miEntGetIsAlive, en, nullptr), false))
                continue;

            double hp = 0.0, maxHp = 0.0;
            if (!UnboxFpOrFloat(InvokeChecked(g_miEntGetHp, en, nullptr), g_hpValSize, hp) || hp <= 0.001)
                continue;
            if (g_miEntGetMaxHp)
                UnboxFpOrFloat(InvokeVirtualChecked(g_miEntGetMaxHp, en, nullptr), g_hpValSize, maxHp);
            if (maxHp < hp) maxHp = hp;

            std::string eid = g_miEntGetId
                                  ? Il2CppStringToUtf8(InvokeVirtualChecked(g_miEntGetId, en, nullptr))
                                  : "";
            std::string ename;
            if (g_miEnemyGetData && (!g_clsEnemy || IsInstanceOf(en, g_clsEnemy)))
            {
                Il2CppObject *ed = InvokeChecked(g_miEnemyGetData, en, nullptr);
                ReadEntityDataName(ed, ename);
            }
            if (ename.empty()) ename = eid.empty() ? "Enemy" : eid;

            bool isBoss = (g_miEnemyGetIsBoss && (!g_clsEnemy || IsInstanceOf(en, g_clsEnemy)))
                              ? UnboxBool(InvokeChecked(g_miEnemyGetIsBoss, en, nullptr), false)
                              : false;

            snap.push_back(LiveEnemyInfo{std::move(eid), std::move(ename), hp, maxHp, isBoss});
        }
        std::sort(snap.begin(), snap.end(), [](const LiveEnemyInfo &a, const LiveEnemyInfo &b) {
            if (a.is_boss != b.is_boss) return a.is_boss > b.is_boss;
            if (std::fabs(a.max_hp - b.max_hp) > 1.0) return a.max_hp > b.max_hp;
            return a.hp > b.hp;
        });
        if (snap.size() > kMaxLiveEnemies)
            snap.resize(kMaxLiveEnemies);

        std::lock_guard<std::mutex> lk(g_mu);
        g_enemies = std::move(snap);
    }
}

bool DrawPillButton(const char *label, bool active)
{
    if (active)
    {
        ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.18f, 0.44f, 0.66f, 0.92f));
        ImGui::PushStyleColor(ImGuiCol_ButtonHovered, ImVec4(0.24f, 0.54f, 0.78f, 0.96f));
        ImGui::PushStyleColor(ImGuiCol_ButtonActive, ImVec4(0.15f, 0.38f, 0.58f, 1.0f));
        ImGui::PushStyleColor(ImGuiCol_Text, ImVec4(0.96f, 0.98f, 1.0f, 1.0f));
    }
    else
    {
        ImGui::PushStyleColor(ImGuiCol_Button, ImVec4(0.16f, 0.19f, 0.24f, 0.78f));
        ImGui::PushStyleColor(ImGuiCol_ButtonHovered, ImVec4(0.23f, 0.28f, 0.35f, 0.90f));
        ImGui::PushStyleColor(ImGuiCol_ButtonActive, ImVec4(0.28f, 0.34f, 0.44f, 1.0f));
        ImGui::PushStyleColor(ImGuiCol_Text, ImVec4(0.68f, 0.73f, 0.80f, 1.0f));
    }
    bool clicked = ImGui::SmallButton(label);
    ImGui::PopStyleColor(4);
    return clicked;
}

} // namespace

void OnIl2CppReady(int64_t fpOneRaw, int32_t modValueSize)
{
    if (fpOneRaw > 0) g_fpOneRaw = fpOneRaw;
    if (modValueSize == 4 || modValueSize == 8)
    {
        g_deltaValSize = modValueSize;
        g_valueValSize = modValueSize;
    }

    g_clsCharacter        = ir::FindClass("Torappu.Battle.Character");
    g_clsToken            = ir::FindClass("Torappu.Battle.Token");
    g_clsEntity           = ir::FindClass("Torappu.Battle.Entity");
    g_clsEnemy            = ir::FindClass("Torappu.Battle.Enemy");
    g_clsBattleCharData   = ir::FindClass("Torappu.Battle.BattleCharacterData");
    g_clsBattleEntityData = ir::FindClass("Torappu.Battle.BattleEntityData");
    Il2CppClass *clsMod   = ir::FindClass("Torappu.Battle.Modifier");
    Il2CppClass *clsBc    = ir::FindClass("Torappu.Battle.BattleController");
    Il2CppClass *clsUm    = ir::FindClass("Torappu.Battle.UnitManager");

    g_miCharGetId          = FindConcreteMethod(g_clsCharacter, "get_characterId", 0);
    g_miCharGetIsPlayer    = FindConcreteMethod(g_clsCharacter, "get_isPlayerCharacter", 0);
    g_miCharGetIsToken     = FindConcreteMethod(g_clsCharacter, "get_isToken", 0);
    g_miCharGetData        = FindConcreteMethod(g_clsCharacter, "get_data", 0);
    g_miCharGetCreatedTime = FindConcreteMethodInHierarchy(g_clsCharacter, "get_createdTime", 0);
    g_miCharGetIsInSkill   = FindConcreteMethod(g_clsCharacter, "get_isInSkillState", 0);
    g_miTokGetIsEnemySide  = FindConcreteMethod(g_clsToken, "get_isEnemySideToken", 0);
    g_miUnitFetchHost      = FindConcreteMethodInHierarchy(g_clsCharacter, "FetchHost", 0);
    g_miBobjGetInstUid     = FindConcreteMethodInHierarchy(g_clsCharacter, "get_instanceUid", 0);
    g_miBobjGetSide        = FindConcreteMethodInHierarchy(g_clsCharacter, "get_side", 0);

    g_miEntGetHp           = FindConcreteMethodInHierarchy(g_clsEntity, "get_hp", 0);
    g_miEntGetMaxHp        = FindConcreteMethodInHierarchy(g_clsEntity, "get_maxHp", 0);
    g_miEntGetIsAlive      = FindConcreteMethodInHierarchy(g_clsEntity, "get_isAlive", 0);
    g_miEntGetId           = FindConcreteMethodInHierarchy(g_clsEntity, "get_id", 0);
    g_miEnemyGetData       = FindConcreteMethod(g_clsEnemy, "get_data", 0);
    g_miEnemyGetIsBoss     = FindConcreteMethod(g_clsEnemy, "get_isBoss", 0);

    g_fiDataNameCn         = FindFieldInHierarchy(g_clsBattleCharData ? g_clsBattleCharData : g_clsBattleEntityData, "nameCn");
    if (g_fiDataNameCn && !IsInstanceStringField(g_fiDataNameCn))
        g_fiDataNameCn = nullptr;
    g_fiDataNameEn         = FindFieldInHierarchy(g_clsBattleCharData ? g_clsBattleCharData : g_clsBattleEntityData, "nameEn");
    if (g_fiDataNameEn && !IsInstanceStringField(g_fiDataNameEn))
        g_fiDataNameEn = nullptr;
    g_fiDataTokenOrHostKey = FindFieldInHierarchy(g_clsBattleCharData, "tokenOrHostKey");
    if (g_fiDataTokenOrHostKey && !IsInstanceStringField(g_fiDataTokenOrHostKey))
        g_fiDataTokenOrHostKey = nullptr;

    g_miModGetSource       = FindConcreteMethod(clsMod, "get_source", 0);
    g_miModGetOrigSource   = FindConcreteMethod(clsMod, "get_originalSource", 0);
    g_miModGetTarget       = FindConcreteMethod(clsMod, "get_target", 0);
    g_miModGetFinalDelta   = FindConcreteMethod(clsMod, "get_finalDelta", 0);
    g_miModGetValue        = FindConcreteMethod(clsMod, "get_value", 0);
    g_miModGetIsCancelled  = FindConcreteMethod(clsMod, "get_isCancelled", 0);
    g_miModGetIsDamage     = FindConcreteMethod(clsMod, "get_isDamage", 0);
    g_miModGetIsElemDmg    = FindConcreteMethod(clsMod, "get_isElementDamage", 0);
    g_miModGetIsHeal       = FindConcreteMethod(clsMod, "get_isHeal", 0);
    g_miModGetIsElemHeal   = FindConcreteMethod(clsMod, "get_isElementHeal", 0);
    g_miModGetDamageType   = FindConcreteMethod(clsMod, "get_damageType", 0);

    g_miBcGetFixedPlayTime     = FindConcreteMethod(clsBc, "get_fixedPlayTime", 0);
    g_miBcGetFixedFrameCnt     = FindConcreteMethod(clsBc, "get_fixedFrameCnt", 0);
    g_miBcGetIsPaused          = FindConcreteMethod(clsBc, "get_isPaused", 0);
    g_miBcGetIsPausedOrNotPlay = FindConcreteMethod(clsBc, "get_isPausedOrNotPlaying", 0);
    g_miBcGetUnitMgr           = FindConcreteMethod(clsBc, "get_unitManager", 0);
    g_miUmGetCharacters        = FindConcreteMethod(clsUm, "get_characters", 0);
    g_miUmGetEnemies           = FindConcreteMethod(clsUm, "get_enemies", 0);

    g_deltaValSize     = g_miModGetFinalDelta   ? DetectReturnValueSize(g_miModGetFinalDelta)   : 0;
    g_valueValSize     = g_miModGetValue        ? DetectReturnValueSize(g_miModGetValue)        : 0;
    g_fixedTimeValSize = g_miBcGetFixedPlayTime ? DetectReturnValueSize(g_miBcGetFixedPlayTime) : 0;
    g_createdTimeSz    = g_miCharGetCreatedTime ? DetectReturnValueSize(g_miCharGetCreatedTime) : 0;
    g_hpValSize        = g_miEntGetHp           ? DetectReturnValueSize(g_miEntGetHp)           : 0;

    ResolveDamageTypeEnum();
    ResolveStageIdReflection();
    g_stageIdReady.store(true, std::memory_order_release);

    bool hasValAccessor = (g_miModGetFinalDelta && g_deltaValSize != 0) ||
                          (g_miModGetValue && g_valueValSize != 0);
    bool ready = (g_clsCharacter && g_miCharGetId && hasValAccessor &&
                  (g_miModGetSource || g_miModGetOrigSource));
    g_il2cppReady.store(ready, std::memory_order_release);

    Log("[dps_meter] IL2CPP ready=%d deltaSz=%d valSz=%d hpSz=%d dmgEnum=(phys=%d magic=%d pure=%d elem=%d) "
        "clock=(fixedTime=%s/%d pause=%s) names=(nameCn=%s hostKey=%s fetchHost=%s) skill=%s enemy=%s",
        ready ? 1 : 0,
        g_deltaValSize,
        g_valueValSize,
        g_hpValSize,
        g_dmgPhys, g_dmgMagic, g_dmgPure, g_dmgElem,
        g_miBcGetFixedPlayTime ? "ok" : "miss", g_fixedTimeValSize,
        g_miBcGetIsPaused ? "ok" : "miss",
        g_fiDataNameCn ? "ok" : "miss",
        g_fiDataTokenOrHostKey ? "ok" : "miss",
        g_miUnitFetchHost ? "ok" : "miss",
        g_miCharGetIsInSkill ? "ok" : "miss",
        g_miEnemyGetData ? "ok" : "miss");
}

double CaptureTargetHp(Il2CppObject *target)
{
    if (!g_il2cppReady.load(std::memory_order_acquire) || !target || !g_miEntGetHp || g_hpValSize == 0)
        return -1.0;
    if (g_clsEntity && !IsInstanceOf(target, g_clsEntity))
        return -1.0;
    double hp = 0.0;
    if (UnboxFpOrFloat(InvokeChecked(g_miEntGetHp, target, nullptr), g_hpValSize, hp))
        return std::max(0.0, hp);
    return -1.0;
}

void OnBattleTick(Il2CppObject *bc)
{
    bool paused = ReadBattlePaused(bc);
    double gameTime = ReadGameTimeSec();
    bool started = false;
    bool needUnitSample = false;
    bool needTimelinePoint = false;
    double unitSampleDt = 0.0;

    {
        std::lock_guard<std::mutex> lk(g_mu);
        bool bcChanged = (bc && g_activeBc && bc != g_activeBc);
        bool clockRewound = (g_inBattle && gameTime >= 0.0 && gameTime + 1.0 < g_rawGameTimeSec);
        if (!g_inBattle || bcChanged || clockRewound)
        {
            ResetLocked(false);
            g_enemies.clear();
            g_inBattle        = true;
            g_isPaused        = paused;
            g_lastVictory     = true;
            g_rawGameTimeSec  = (gameTime >= 0.0) ? gameTime : 0.0;
            g_baseGameTimeSec = g_rawGameTimeSec;
            g_durationSec     = 0.0;
            g_lastSampleSec   = g_rawGameTimeSec;
            g_lastTimelineSec = g_rawGameTimeSec;
            g_activeBc        = bc;
            started           = true;
            needUnitSample    = true;
            unitSampleDt      = 0.0;
            g_timeline.push_back(TimelinePoint{0.0, 0.0, 0.0, 0.0, 0.0, 0, 0});
            g_inBattleAtomic.store(true, std::memory_order_release);
        }
        else
        {
            if (bc && !g_activeBc)
                g_activeBc = bc;
            g_isPaused = paused;
            if (!paused && gameTime >= 0.0)
            {
                if (gameTime > g_rawGameTimeSec)
                {
                    g_rawGameTimeSec = gameTime;
                    PruneRecentLocked(g_rawGameTimeSec);
                }
                g_durationSec = std::max(0.0, g_rawGameTimeSec - g_baseGameTimeSec);

                if (g_lastSampleSec < 0.0 || g_rawGameTimeSec - g_lastSampleSec >= 0.25)
                {
                    unitSampleDt = (g_lastSampleSec >= 0.0) ? (g_rawGameTimeSec - g_lastSampleSec) : 0.0;
                    g_lastSampleSec = g_rawGameTimeSec;
                    needUnitSample = true;
                }

                if (g_lastTimelineSec < 0.0 || g_rawGameTimeSec - g_lastTimelineSec >= 1.0)
                {
                    g_lastTimelineSec = g_rawGameTimeSec;
                    needTimelinePoint = true;
                }
            }
        }
    }

    if (started)
    {
        std::string sid = TryReadStageId(bc);
        {
            std::lock_guard<std::mutex> lk(g_mu);
            g_stageId = std::move(sid);
        }
        if (!g_offlineMode.load(std::memory_order_relaxed))
            ak::op_mods::OnBattleStart();
    }

    if (needUnitSample && !paused)
        SampleLiveUnitsOnTick(bc, unitSampleDt);

    if (needTimelinePoint && !paused)
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_inBattle)
            AppendTimelinePointLocked();
    }
}

void OnUnitBorn(Il2CppObject *unit)
{
    if (!g_il2cppReady.load(std::memory_order_acquire) || !unit)
        return;

    UnitIdentity ident;
    if (!InspectPlayerUnit(unit, ident))
        return;

    double gameTime = ReadGameTimeSec();
    std::lock_guard<std::mutex> lk(g_mu);
    CacheNamesLocked(ident);
    if (!g_inBattle)
        return;

    double nowSec = (gameTime >= 0.0) ? std::max(gameTime, g_rawGameTimeSec) : g_rawGameTimeSec;
    if (ident.inst_uid != 0)
    {
        std::string skey = MakeSourceKey(ident.owner_id, ident.source_id);
        g_openIntervals[ident.inst_uid] = OpenInterval{ident.owner_id, skey, nowSec};
    }
}

void OnUnitFinished(Il2CppObject *unit)
{
    if (!g_il2cppReady.load(std::memory_order_acquire) || !unit)
        return;

    int32_t instUid = 0;
    if (g_miBobjGetInstUid && IsInstanceOf(unit, g_clsCharacter))
        instUid = UnboxInt32(InvokeVirtualChecked(g_miBobjGetInstUid, unit, nullptr), 0);
    if (instUid == 0)
        return;

    double gameTime = ReadGameTimeSec();
    std::lock_guard<std::mutex> lk(g_mu);
    auto it = g_openIntervals.find(instUid);
    if (it != g_openIntervals.end())
    {
        double endSec = (gameTime >= 0.0) ? std::max(gameTime, g_rawGameTimeSec) : g_rawGameTimeSec;
        std::string finishedSkey = it->second.source_key;
        if (endSec > it->second.start_sec)
            g_closedIntervals.push_back(ClosedInterval{it->second.owner_id, finishedSkey, it->second.start_sec, endSec});
        g_openIntervals.erase(it);

        bool stillDeployed = false;
        for (const auto &[otherUid, oiv] : g_openIntervals)
        {
            if (oiv.source_key == finishedSkey)
            {
                stillDeployed = true;
                break;
            }
        }
        if (!stillDeployed)
        {
            if (auto skit = g_openSkills.find(finishedSkey); skit != g_openSkills.end())
            {
                double elapsed = std::max(0.0, endSec - g_baseGameTimeSec);
                CloseSkillWindowLocked(skit->first, skit->second, elapsed);
                g_openSkills.erase(skit);
            }
        }
    }
}

void OnModifierApplied(Il2CppObject *target, Il2CppObject *mod, double targetHpBefore)
{
    if (!g_il2cppReady.load(std::memory_order_acquire) || !mod)
        return;

    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_inBattle)
            return;
    }

    if (g_miModGetIsCancelled && UnboxBool(InvokeChecked(g_miModGetIsCancelled, mod, nullptr), false))
        return;

    bool isElemDmg  = g_miModGetIsElemDmg  && UnboxBool(InvokeChecked(g_miModGetIsElemDmg, mod, nullptr), false);
    bool isDmg      = g_miModGetIsDamage   && UnboxBool(InvokeChecked(g_miModGetIsDamage, mod, nullptr), false);
    bool isHeal     = g_miModGetIsHeal     && UnboxBool(InvokeChecked(g_miModGetIsHeal, mod, nullptr), false);
    bool isElemHeal = g_miModGetIsElemHeal && UnboxBool(InvokeChecked(g_miModGetIsElemHeal, mod, nullptr), false);
    if (!isElemDmg && !isDmg && !isHeal && !isElemHeal)
        return;

    double signedVal = 0.0;
    bool gotVal = false;
    if (g_miModGetFinalDelta)
        gotVal = UnboxFpOrFloat(InvokeChecked(g_miModGetFinalDelta, mod, nullptr), g_deltaValSize, signedVal);
    if (!gotVal && g_miModGetValue)
        gotVal = UnboxFpOrFloat(InvokeChecked(g_miModGetValue, mod, nullptr), g_valueValSize, signedVal);
    if (!gotVal)
        return;

    double amount = std::fabs(signedVal);
    if (!std::isfinite(amount) || amount <= 0.001)
        return;

    Il2CppObject *srcObj = nullptr;
    UnitIdentity srcIdent;
    bool srcIsPlayer = false;
    if (g_miModGetSource)
    {
        Il2CppObject *cand = InvokeChecked(g_miModGetSource, mod, nullptr);
        if (InspectPlayerUnit(cand, srcIdent))
        {
            srcObj = cand;
            srcIsPlayer = true;
        }
    }
    if (!srcIsPlayer && g_miModGetOrigSource)
    {
        Il2CppObject *cand = InvokeChecked(g_miModGetOrigSource, mod, nullptr);
        if (InspectPlayerUnit(cand, srcIdent))
        {
            srcObj = cand;
            srcIsPlayer = true;
        }
    }

    int32_t dmgType = g_dmgPhys;
    if (srcIsPlayer && !isElemDmg && isDmg && g_miModGetDamageType)
        dmgType = UnboxInt32(InvokeChecked(g_miModGetDamageType, mod, nullptr), g_dmgPhys);

    Il2CppObject *dstObj = nullptr;
    UnitIdentity dstIdent;
    bool trackTaken = false;
    if (isDmg || isElemDmg)
    {
        Il2CppObject *dst = target;
        if (!dst && g_miModGetTarget)
            dst = InvokeChecked(g_miModGetTarget, mod, nullptr);
        if (InspectPlayerUnit(dst, dstIdent))
        {
            dstObj = dst;
            trackTaken = true;
        }
    }

    if (!srcIsPlayer && !trackTaken)
        return;

    double effDmg = 0.0;
    double ovkDmg = 0.0;
    bool inSkill  = false;
    if (srcIsPlayer)
    {
        inSkill = IsUnitInSkillState(srcObj, srcIdent.is_token);
        if (isDmg || isElemDmg)
        {
            if (!trackTaken && target && targetHpBefore >= 0.0)
            {
                double hpAfter = CaptureTargetHp(target);
                if (hpAfter >= 0.0)
                {
                    double hpDrop = std::max(0.0, targetHpBefore - std::max(0.0, hpAfter));
                    effDmg = std::min(amount, hpDrop);
                    if (hpAfter <= 0.001 && amount > hpDrop)
                        ovkDmg = amount - hpDrop;
                }
                else
                {
                    effDmg = amount;
                }
            }
            else
            {
                effDmg = amount;
            }
        }
    }

    double gameTime = ReadGameTimeSec();

    // T5-P1-7: Invoke IL2CPP TryReadCreatedTimeSec BEFORE acquiring g_mu so we never hold
    // g_mu across managed runtime calls (avoids render/bridge thread stalls and deadlocks).
    bool needSrcCreated = false;
    bool needDstCreated = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_inBattle)
            return;
        if (srcIsPlayer && srcIdent.inst_uid != 0 &&
            g_openIntervals.find(srcIdent.inst_uid) == g_openIntervals.end())
            needSrcCreated = true;
        if (trackTaken && dstIdent.inst_uid != 0 &&
            g_openIntervals.find(dstIdent.inst_uid) == g_openIntervals.end())
            needDstCreated = true;
    }
    double srcCreatedRaw = needSrcCreated ? TryReadCreatedTimeSec(srcObj, -1.0) : -1.0;
    double dstCreatedRaw = needDstCreated ? TryReadCreatedTimeSec(dstObj, -1.0) : -1.0;

    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_inBattle)
            return;

        if (gameTime >= 0.0 && gameTime > g_rawGameTimeSec)
        {
            g_rawGameTimeSec = gameTime;
            g_durationSec = std::max(0.0, g_rawGameTimeSec - g_baseGameTimeSec);
        }
        double nowSec = g_rawGameTimeSec;

        if (srcIsPlayer)
        {
            CacheNamesLocked(srcIdent);
            std::string skey = MakeSourceKey(srcIdent.owner_id, srcIdent.source_id);
            if (srcIdent.inst_uid != 0 && g_openIntervals.find(srcIdent.inst_uid) == g_openIntervals.end())
            {
                double rawCreated = (srcCreatedRaw >= 0.0) ? srcCreatedRaw : nowSec;
                double srcCreatedSec = std::clamp(rawCreated, g_baseGameTimeSec, nowSec);
                g_openIntervals[srcIdent.inst_uid] = OpenInterval{srcIdent.owner_id, skey, srcCreatedSec};
            }

            SourceEntry &entry = g_sources[skey];
            if (entry.source_id.empty())
            {
                entry.owner_id  = srcIdent.owner_id;
                entry.source_id = srcIdent.source_id;
                entry.is_token  = srcIdent.is_token;
            }
            OpStats &s = entry.stats;
            double dmgAdded  = 0.0;
            double healAdded = 0.0;
            if (isElemDmg || (isDmg && dmgType == g_dmgElem))
            {
                s.elem_dmg += amount;
                dmgAdded = amount;
            }
            else if (isDmg)
            {
                if (dmgType == g_dmgMagic)     s.arts_dmg += amount;
                else if (dmgType == g_dmgPure) s.true_dmg += amount;
                else                           s.phys_dmg += amount;
                dmgAdded = amount;
            }
            else if (isHeal || isElemHeal)
            {
                s.heal += amount;
                healAdded = amount;
            }
            if (dmgAdded > 0.0)
            {
                s.effective_dmg += effDmg;
                s.overkill_dmg  += ovkDmg;
                if (inSkill)
                {
                    s.skill_dmg += dmgAdded;
                    ++s.skill_hits;
                }
            }
            ++s.hits;

            if (dmgAdded > 0.0 || healAdded > 0.0)
                g_recentSamples.push_back(RecentSample{nowSec, srcIdent.owner_id, skey, dmgAdded, healAdded, 0.0});
        }

        if (trackTaken)
        {
            CacheNamesLocked(dstIdent);
            std::string skey = MakeSourceKey(dstIdent.owner_id, dstIdent.source_id);
            if (dstIdent.inst_uid != 0 && g_openIntervals.find(dstIdent.inst_uid) == g_openIntervals.end())
            {
                double rawCreated = (dstCreatedRaw >= 0.0) ? dstCreatedRaw : nowSec;
                double dstCreatedSec = std::clamp(rawCreated, g_baseGameTimeSec, nowSec);
                g_openIntervals[dstIdent.inst_uid] = OpenInterval{dstIdent.owner_id, skey, dstCreatedSec};
            }
            SourceEntry &entry = g_sources[skey];
            if (entry.source_id.empty())
            {
                entry.owner_id  = dstIdent.owner_id;
                entry.source_id = dstIdent.source_id;
                entry.is_token  = dstIdent.is_token;
            }
            entry.stats.dmg_taken += amount;
            g_recentSamples.push_back(RecentSample{nowSec, dstIdent.owner_id, skey, 0.0, 0.0, amount});
        }

        PruneRecentLocked(nowSec);
    }
}

void OnBattleEnd(bool victory)
{
    double gameTime = ReadGameTimeSec();
    bool shouldUpload = false;
    bool shouldSaveLocal = false;
    ak::json::Value report;
    std::string localId;
    std::string localJson;
    double dur = 0.0;
    int opCount = 0;

    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_inBattle)
            return;
        if (gameTime >= 0.0 && gameTime > g_rawGameTimeSec)
            g_rawGameTimeSec = gameTime;
        g_durationSec = std::max(0.0, g_rawGameTimeSec - g_baseGameTimeSec);
        if (g_durationSec > 0.0 && (g_timeline.empty() || g_durationSec - g_timeline.back().t >= 0.25))
            AppendTimelinePointLocked();
        CloseAllOpenIntervalsLocked(g_rawGameTimeSec);
        g_inBattle    = false;
        g_isPaused    = false;
        g_lastVictory = victory;
        g_activeBc    = nullptr;
        g_enemies.clear();
        g_inBattleAtomic.store(false, std::memory_order_release);
        dur = g_durationSec;

        bool anyActivity = false;
        std::unordered_map<std::string, bool> seenOwners;
        for (const auto &[skey, entry] : g_sources)
        {
            if (entry.stats.HasActivity())
            {
                anyActivity = true;
                seenOwners[entry.owner_id] = true;
            }
        }
        opCount = (int)seenOwners.size();
        if (anyActivity)
        {
            // Persist local offline history in BOTH Standalone & Full modes
            std::time_t nowT = std::time(nullptr);
            std::tm localTm = {};
            localtime_s(&localTm, &nowT);
            char tsBuf[32];
            std::snprintf(tsBuf, sizeof(tsBuf), "%04d%02d%02d_%02d%02d%02d",
                          localTm.tm_year + 1900, localTm.tm_mon + 1, localTm.tm_mday,
                          localTm.tm_hour, localTm.tm_min, localTm.tm_sec);
            localId = std::string(tsBuf) + "_" + SanitizeStageSlug(g_stageId);

            std::string modeStr = g_offlineMode.load(std::memory_order_relaxed) ? "standalone" : "full";
            ak::json::Value rec = BuildSnapshotValueLocked(modeStr, "", false);
            rec["id"]       = localId;
            rec["saved_at"] = (int64_t)nowT;
            rec["victory"]  = victory;
            localJson       = ak::json::Dump(rec);
            shouldSaveLocal = true;

            if (!g_offlineMode.load(std::memory_order_relaxed) &&
                g_autoUpload.load(std::memory_order_relaxed))
            {
                report = BuildReportJsonLocked(victory);
                shouldUpload = true;
            }
        }
    }

    if (shouldSaveLocal)
    {
        WriteLocalHistoryFile(localId, localJson);
        Log("[dps_meter] saved local battle history: %s (victory=%d, dur=%.1fs, ops=%d)",
            localId.c_str(), victory ? 1 : 0, dur, opCount);
    }

    if (shouldUpload)
    {
        Log("[dps_meter] battle ended (victory=%d, dur=%.1fs, ops=%d) -> uploading report",
            victory ? 1 : 0, dur, opCount);
        ak::gm_store::PostBattleReport(report);
    }
}

void Reset()
{
    std::lock_guard<std::mutex> lk(g_mu);
    ResetLocked(g_inBattle);
    if (g_inBattle)
        g_timeline.push_back(TimelinePoint{0.0, 0.0, 0.0, 0.0, 0.0, (int)g_enemies.size(), 0});
}

void UploadNow()
{
    if (g_offlineMode.load(std::memory_order_relaxed))
        return;

    bool hasData = false;
    ak::json::Value report;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        for (const auto &[skey, entry] : g_sources)
        {
            if (entry.stats.HasActivity())
            {
                hasData = true;
                break;
            }
        }
        if (hasData)
            report = BuildReportJsonLocked(g_lastVictory);
    }

    if (hasData)
        ak::gm_store::PostBattleReport(report);
    else
        Log("[dps_meter] UploadNow skipped (no recorded combat activity)");
}

void UpdateCustomCharNames(const std::unordered_map<std::string, std::string> &names)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_customCharNames = names;
}

ak::json::Value BuildLiveSnapshotJsonValue(const std::string &modeStr, const std::string &adminUrl)
{
    std::lock_guard<std::mutex> lk(g_mu);
    return BuildSnapshotValueLocked(modeStr, adminUrl, true);
}

std::string ListLocalHistoryJson()
{
    std::wstring dirW = ResolveHistoryDirW();
    std::vector<std::wstring> files;
    WIN32_FIND_DATAW fd = {};
    HANDLE hf = FindFirstFileW((dirW + L"\\*.json").c_str(), &fd);
    if (hf != INVALID_HANDLE_VALUE)
    {
        do
        {
            if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY))
                files.push_back(fd.cFileName);
        } while (FindNextFileW(hf, &fd));
        FindClose(hf);
    }
    std::sort(files.begin(), files.end(), std::greater<std::wstring>());

    ak::json::Value arr = ak::json::Value::MakeArray();
    for (size_t i = 0; i < files.size() && i < kMaxLocalHistory; ++i)
    {
        std::wstring fullW = dirW + L"\\" + files[i];
        std::ifstream ifs(fullW.c_str(), std::ios::binary);
        if (!ifs) continue;
        std::ostringstream ss;
        ss << ifs.rdbuf();
        ak::json::Value doc;
        if (!ak::json::Parse(ss.str(), doc) || !doc.IsObject())
            continue;

        std::string fname = Utf8FromWide(files[i]);
        std::string stem = (fname.size() > 5) ? fname.substr(0, fname.size() - 5) : fname;

        ak::json::Value item = ak::json::Value::MakeObject();
        item["id"]           = doc.GetString("id", stem);
        item["saved_at"]     = doc.GetInt64("saved_at", 0);
        item["stage_id"]     = doc.GetString("stage_id", "unknown_stage");
        item["duration_sec"] = doc.GetDouble("duration_sec", 0.0);
        item["victory"]      = doc.GetBool("victory", true);
        item["mode"]         = doc.GetString("mode", "standalone");

        double durSec   = doc.GetDouble("duration_sec", 0.0);
        double totalDmg = 0.0;
        double totalHeal = 0.0;
        double dpsFull  = 0.0;
        bool hasTeamObj = false;
        if (const auto *team = doc.Find("team"); team && team->IsObject())
        {
            hasTeamObj = true;
            totalDmg   = team->GetDouble("total_dmg", 0.0);
            totalHeal  = team->GetDouble("total_heal", 0.0);
            dpsFull    = team->GetDouble("dps_full", 0.0);
        }

        struct OwnSummary {
            std::string name;
            double      dmg    = 0.0;
            double      output = 0.0;
        };
        std::string topOp;
        int opCount = 0;
        ak::json::Value opNamesArr = ak::json::Value::MakeArray();
        if (const auto *srcs = doc.GetArray("sources"))
        {
            std::unordered_map<std::string, OwnSummary> byOwn;
            double sumDmg = 0.0, sumHeal = 0.0;
            for (const auto &s : *srcs)
            {
                if (!s.IsObject()) continue;
                std::string oid = s.GetString("owner_id");
                if (oid.empty()) oid = s.GetString("source_id");
                if (oid.empty()) continue;
                double d = s.GetDouble("total_dmg", 0.0);
                double h = s.GetDouble("heal", 0.0);
                sumDmg  += d;
                sumHeal += h;
                auto &ent = byOwn[oid];
                if (ent.name.empty()) ent.name = s.GetString("owner_name", oid);
                ent.dmg    += d;
                ent.output += (d + h);
            }
            if (!hasTeamObj)
            {
                totalDmg  = Round1(sumDmg);
                totalHeal = Round1(sumHeal);
                dpsFull   = Round1(sumDmg / std::max(1.0, durSec));
            }
            opCount = (int)byOwn.size();
            std::vector<OwnSummary> ranked;
            ranked.reserve(byOwn.size());
            for (auto &[oid, sm] : byOwn)
                ranked.push_back(std::move(sm));
            std::sort(ranked.begin(), ranked.end(), [](const OwnSummary &a, const OwnSummary &b) {
                if (std::fabs(a.dmg - b.dmg) > 0.01) return a.dmg > b.dmg;
                if (std::fabs(a.output - b.output) > 0.01) return a.output > b.output;
                return a.name < b.name;
            });
            if (!ranked.empty())
                topOp = ranked[0].name;
            for (size_t k = 0; k < ranked.size() && k < 13; ++k)
                opNamesArr.Push(ranked[k].name);
        }
        item["total_dmg"]  = totalDmg;
        item["total_heal"] = totalHeal;
        item["dps_full"]   = dpsFull;
        item["op_count"]   = opCount;
        item["top_op"]     = topOp;
        item["mvp_name"]   = topOp;
        item["op_names"]   = std::move(opNamesArr);
        arr.Push(std::move(item));
    }

    ak::json::Value out = ak::json::Value::MakeObject();
    out["ok"]      = true;
    out["records"] = std::move(arr);
    return ak::json::Dump(out);
}

std::string ReadLocalHistoryJson(const std::string &id)
{
    if (!IsValidHistoryId(id))
        return {};
    std::wstring fullW = ResolveHistoryDirW() + L"\\" + WideFromUtf8(id) + L".json";
    std::ifstream ifs(fullW.c_str(), std::ios::binary);
    if (!ifs) return {};
    std::ostringstream ss;
    ss << ifs.rdbuf();
    return ss.str();
}

bool DeleteLocalHistory(const std::string &id)
{
    if (!IsValidHistoryId(id))
        return false;
    std::wstring fullW = ResolveHistoryDirW() + L"\\" + WideFromUtf8(id) + L".json";
    return DeleteFileW(fullW.c_str()) != 0;
}

void DrawOverlay()
{
    if (!ImGui::GetCurrentContext())
        return;

    bool down = (GetAsyncKeyState(VK_F6) & 0x8000) != 0;
    bool pressed = down && !g_f6Down;
    g_f6Down = down;
    if (pressed && IsProcessForeground() && !ImGui::GetIO().WantCaptureKeyboard)
        g_visible.store(!g_visible.load(std::memory_order_relaxed), std::memory_order_relaxed);

    if (!g_visible.load(std::memory_order_relaxed))
        return;

    const bool offline = g_offlineMode.load(std::memory_order_relaxed);
    bool inBattle = false;
    bool isPaused = false;
    double elapsed = 0.0;
    MetricCategory cat = MetricCategory::Damage;
    RateMode rateMode = RateMode::FullBattle;
    bool mergeSummons = true;
    std::vector<DisplayRow> rows;
    double teamPrimaryTotal = 0.0;
    double teamRecentTotal = 0.0;

    {
        std::lock_guard<std::mutex> lk(g_mu);
        inBattle     = g_inBattle;
        isPaused     = g_isPaused;
        elapsed      = g_durationSec;
        cat          = g_category;
        rateMode     = g_rateMode;
        mergeSummons = g_mergeSummons;

        const double nowSec  = g_rawGameTimeSec;
        const double baseSec = g_baseGameTimeSec;
        const double recentCutoff = nowSec - kRecentWindowSec;

        std::unordered_map<std::string, double> recentMap;
        for (const auto &sp : g_recentSamples)
        {
            if (sp.t < recentCutoff) continue;
            double v = (cat == MetricCategory::Damage)  ? sp.dmg
                     : (cat == MetricCategory::Healing) ? sp.heal
                                                        : sp.taken;
            if (v <= 0.0) continue;
            const std::string &k = mergeSummons ? sp.owner_id : sp.source_key;
            recentMap[k] += v;
            teamRecentTotal += v;
        }

        if (mergeSummons)
        {
            std::unordered_map<std::string, DisplayRow> merged;
            for (const auto &[skey, entry] : g_sources)
            {
                if (!entry.stats.HasActivity()) continue;
                DisplayRow &r = merged[entry.owner_id];
                if (r.row_id.empty())
                {
                    r.row_id             = entry.owner_id;
                    r.owner_id           = entry.owner_id;
                    r.source_id          = entry.owner_id;
                    r.display_name       = ResolveNameLocked(entry.owner_id);
                    r.owner_display_name = r.display_name;
                    r.is_token           = false;
                }
                r.stats.AddFrom(entry.stats);
                if (entry.is_token && (entry.stats.TotalDamage() > 0.001 || entry.stats.heal > 0.001))
                {
                    r.summons.push_back(SummonBreakdown{
                        entry.source_id,
                        ResolveNameLocked(entry.source_id),
                        entry.stats.TotalDamage(),
                        entry.stats.heal
                    });
                }
            }
            rows.reserve(merged.size());
            for (auto &[oid, r] : merged)
            {
                r.active_sec = ComputeMergedIntervalDurationLocked(oid, true, baseSec, nowSec);
                if (auto it = recentMap.find(oid); it != recentMap.end())
                    r.recent_val = it->second;
                rows.push_back(std::move(r));
            }
        }
        else
        {
            rows.reserve(g_sources.size());
            for (const auto &[skey, entry] : g_sources)
            {
                if (!entry.stats.HasActivity()) continue;
                DisplayRow r;
                r.row_id             = skey;
                r.owner_id           = entry.owner_id;
                r.source_id          = entry.source_id;
                r.is_token           = entry.is_token;
                r.owner_display_name = ResolveNameLocked(entry.owner_id);
                std::string srcName  = ResolveNameLocked(entry.source_id);
                r.display_name       = entry.is_token ? ("[召]" + srcName) : srcName;
                r.stats              = entry.stats;
                r.active_sec         = ComputeMergedIntervalDurationLocked(skey, false, baseSec, nowSec);
                if (auto it = recentMap.find(skey); it != recentMap.end())
                    r.recent_val = it->second;
                rows.push_back(std::move(r));
            }
        }
    }

    const double fullDiv   = std::max(1.0, elapsed);
    const double recentDiv = std::clamp(elapsed, 1.0, kRecentWindowSec);

    std::vector<DisplayRow> filtered;
    filtered.reserve(rows.size());
    for (auto &r : rows)
    {
        double metricTotal = (cat == MetricCategory::Damage)  ? r.stats.TotalDamage()
                           : (cat == MetricCategory::Healing) ? r.stats.heal
                                                              : r.stats.dmg_taken;
        if (metricTotal <= 0.001 && r.recent_val <= 0.001)
            continue;

        r.primary_total = metricTotal;
        if (rateMode == RateMode::FullBattle)
            r.primary_rate = metricTotal / fullDiv;
        else if (rateMode == RateMode::ActiveTime)
            r.primary_rate = metricTotal / ((r.active_sec >= 0.5) ? r.active_sec : fullDiv);
        else
            r.primary_rate = r.recent_val / recentDiv;

        teamPrimaryTotal += metricTotal;
        filtered.push_back(std::move(r));
    }

    std::sort(filtered.begin(), filtered.end(), [rateMode](const DisplayRow &a, const DisplayRow &b) {
        if (rateMode == RateMode::Recent5s && std::fabs(a.primary_rate - b.primary_rate) > 0.01)
            return a.primary_rate > b.primary_rate;
        return a.primary_total > b.primary_total;
    });
    if (filtered.size() > 10)
        filtered.resize(10);

    double teamRate = (rateMode == RateMode::Recent5s)
                          ? (teamRecentTotal / recentDiv)
                          : (teamPrimaryTotal / fullDiv);

    ImGui::SetNextWindowBgAlpha(0.86f);
    ImGui::SetNextWindowPos(ImVec2(18.0f, 120.0f), ImGuiCond_FirstUseEver);
    ImGui::SetNextWindowSizeConstraints(ImVec2(420.0f, 76.0f), ImVec2(560.0f, 640.0f));
    ImGuiWindowFlags flags = ImGuiWindowFlags_AlwaysAutoResize |
                             ImGuiWindowFlags_NoFocusOnAppearing |
                             ImGuiWindowFlags_NoTitleBar;

    ImGui::PushStyleVar(ImGuiStyleVar_WindowRounding, 6.0f);
    ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(10.0f, 8.0f));
    ImGui::PushStyleColor(ImGuiCol_WindowBg, ImVec4(0.08f, 0.09f, 0.12f, 0.90f));
    ImGui::PushStyleColor(ImGuiCol_Border, ImVec4(0.28f, 0.34f, 0.44f, 0.72f));

    if (ImGui::Begin("##AkDpsMeter", nullptr, flags))
    {
        char teamRateBuf[32];
        FormatCompact(teamRate, teamRateBuf, sizeof(teamRateBuf));

        ImVec4 statusCol = !inBattle ? ui::kDim : (isPaused ? ui::kWarn : ui::kOk);
        const char *statusText = !inBattle ? "结算" : (isPaused ? "已暂停" : "战斗中");
        const char *rateUnit = (cat == MetricCategory::Healing) ? "HPS" : "DPS";

        ui::Dot(statusCol);
        ImGui::SameLine(0, 5);
        ImGui::TextColored(statusCol, "%s", statusText);
        ImGui::SameLine(0, 8);
        ImGui::TextDisabled("%.1fs", elapsed);
        ImGui::SameLine(0, 8);
        ImGui::TextColored(ui::kAccent, "%s/s", teamRateBuf);
        ImGui::SameLine(0, 3);
        ImGui::TextDisabled("%s", rateUnit);

        ImGui::SameLine(0, 12);
        if (ImGui::SmallButton("清零##dps_clr"))
            Reset();
        if (!offline)
        {
            ImGui::SameLine(0, 4);
            if (ImGui::SmallButton("上报##dps_up"))
                UploadNow();
        }
        ImGui::SameLine(0, 4);
        if (ImGui::SmallButton("×##dps_close"))
            g_visible.store(false, std::memory_order_relaxed);

        MetricCategory newCat = cat;
        RateMode newRate = rateMode;
        bool newMerge = mergeSummons;

        if (DrawPillButton("伤害##cat_dmg", cat == MetricCategory::Damage))
            newCat = MetricCategory::Damage;
        ImGui::SameLine(0, 3);
        if (DrawPillButton("治疗##cat_heal", cat == MetricCategory::Healing))
            newCat = MetricCategory::Healing;
        ImGui::SameLine(0, 3);
        if (DrawPillButton("承伤##cat_tak", cat == MetricCategory::Taken))
            newCat = MetricCategory::Taken;

        ImGui::SameLine(0, 9);
        if (DrawPillButton("全场##rate_full", rateMode == RateMode::FullBattle))
            newRate = RateMode::FullBattle;
        ImGui::SameLine(0, 3);
        if (DrawPillButton("在场##rate_act", rateMode == RateMode::ActiveTime))
            newRate = RateMode::ActiveTime;
        ImGui::SameLine(0, 3);
        if (DrawPillButton("近5秒##rate_5s", rateMode == RateMode::Recent5s))
            newRate = RateMode::Recent5s;

        ImGui::SameLine(0, 9);
        if (DrawPillButton(mergeSummons ? "合召唤##sum_tog" : "拆召唤##sum_tog", mergeSummons))
            newMerge = !mergeSummons;

        if (newCat != cat || newRate != rateMode || newMerge != mergeSummons)
        {
            std::lock_guard<std::mutex> lk(g_mu);
            g_category     = newCat;
            g_rateMode     = newRate;
            g_mergeSummons = newMerge;
        }

        ImGui::Separator();

        if (filtered.empty())
        {
            ImGui::TextDisabled("等待战斗数据... (F6 隐藏)");
        }
        else
        {
            double maxBarRef = 1.0;
            for (const auto &r : filtered)
            {
                double ref = (rateMode == RateMode::Recent5s) ? r.primary_rate : r.primary_total;
                if (ref > maxBarRef) maxBarRef = ref;
            }
            double shareDenom = (rateMode == RateMode::Recent5s)
                                    ? std::max(0.001, teamRecentTotal / recentDiv)
                                    : std::max(0.001, teamPrimaryTotal);

            constexpr float kNameColW  = 112.0f;
            constexpr float kBarWidth  = 136.0f;
            constexpr float kBarHeight = 12.0f;

            const ImU32 colBg    = IM_COL32(34, 38, 48, 220);
            const ImU32 colPhys  = IM_COL32(236, 134, 52, 240);
            const ImU32 colArts  = IM_COL32(66, 198, 234, 240);
            const ImU32 colTrue  = IM_COL32(244, 206, 72, 240);
            const ImU32 colElem  = IM_COL32(186, 108, 240, 240);
            const ImU32 colHeal  = IM_COL32(82, 214, 128, 240);
            const ImU32 colTaken = IM_COL32(232, 86, 86, 240);

            ImDrawList *dl = ImGui::GetWindowDrawList();
            for (size_t i = 0; i < filtered.size(); ++i)
            {
                const auto &op = filtered[i];
                const auto &st = op.stats;

                char rateBuf[24], totBuf[24], metricLine[64];
                FormatCompact(op.primary_rate, rateBuf, sizeof(rateBuf));
                FormatCompact(op.primary_total, totBuf, sizeof(totBuf));
                double shareVal = (rateMode == RateMode::Recent5s) ? op.primary_rate : op.primary_total;
                double pct = std::clamp(shareVal / shareDenom * 100.0, 0.0, 100.0);
                std::snprintf(metricLine, sizeof(metricLine), "%6s/s %6s %3.0f%%", rateBuf, totBuf, pct);

                ImGui::PushID((int)i);
                float rowStartX = ImGui::GetCursorPosX();
                std::string label = TruncateUtf8Cols(op.display_name, 14);
                ImGui::AlignTextToFramePadding();
                if (op.is_token)
                    ImGui::TextColored(ImVec4(0.76f, 0.84f, 0.96f, 1.0f), "%s", label.c_str());
                else
                    ImGui::TextUnformatted(label.c_str());
                bool labelHovered = ImGui::IsItemHovered();

                ImGui::SameLine();
                ImGui::SetCursorPosX(rowStartX + kNameColW + 6.0f);
                ImVec2 pos = ImGui::GetCursorScreenPos();
                pos.y += (ImGui::GetFrameHeight() - kBarHeight) * 0.5f;
                ImVec2 end(pos.x + kBarWidth, pos.y + kBarHeight);
                ImGui::Dummy(ImVec2(kBarWidth, ImGui::GetFrameHeight()));
                bool barHovered = ImGui::IsItemHovered();

                dl->AddRectFilled(pos, end, colBg, 3.0f);
                double barVal = (rateMode == RateMode::Recent5s) ? op.primary_rate : op.primary_total;
                if (barVal > 0.001)
                {
                    float fullW = (float)(kBarWidth * std::clamp(barVal / maxBarRef, 0.0, 1.0));
                    if (cat == MetricCategory::Damage && st.TotalDamage() > 0.001)
                    {
                        double dmgSum = st.TotalDamage();
                        float x = pos.x;
                        auto seg = [&](double part, ImU32 col) {
                            if (part <= 0.001) return;
                            float w = (float)(fullW * (part / dmgSum));
                            if (w < 1.0f) w = 1.0f;
                            float x2 = std::min(pos.x + fullW, x + w);
                            if (x2 > x)
                                dl->AddRectFilled(ImVec2(x, pos.y), ImVec2(x2, end.y), col, 2.0f);
                            x = x2;
                        };
                        seg(st.phys_dmg, colPhys);
                        seg(st.arts_dmg, colArts);
                        seg(st.true_dmg, colTrue);
                        seg(st.elem_dmg, colElem);
                    }
                    else
                    {
                        ImU32 fillCol = (cat == MetricCategory::Healing) ? colHeal : colTaken;
                        dl->AddRectFilled(pos, ImVec2(pos.x + fullW, end.y), fillCol, 2.0f);
                    }
                }

                ImGui::SameLine();
                ImGui::SetCursorPosX(rowStartX + kNameColW + kBarWidth + 14.0f);
                ImGui::TextUnformatted(metricLine);
                bool numHovered = ImGui::IsItemHovered();

                if (labelHovered || barHovered || numHovered)
                {
                    double opFullDps = st.TotalDamage() / fullDiv;
                    double opActDiv  = (op.active_sec >= 0.5) ? op.active_sec : fullDiv;
                    double opActDps  = st.TotalDamage() / opActDiv;
                    double skPct     = (st.TotalDamage() > 0.001) ? (st.skill_dmg / st.TotalDamage() * 100.0) : 0.0;
                    double ovkPct    = (st.TotalDamage() > 0.001) ? (st.overkill_dmg / st.TotalDamage() * 100.0) : 0.0;
                    char fDpsBuf[24], aDpsBuf[24];
                    FormatCompact(opFullDps, fDpsBuf, sizeof(fDpsBuf));
                    FormatCompact(opActDps, aDpsBuf, sizeof(aDpsBuf));

                    ImGui::BeginTooltip();
                    ImGui::TextColored(ui::kAccent, "%s [%s]  命中=%d",
                                       op.display_name.c_str(), op.source_id.c_str(), st.hits);
                    if (op.is_token && op.owner_id != op.source_id)
                        ImGui::TextDisabled("归属干员: %s [%s]", op.owner_display_name.c_str(), op.owner_id.c_str());
                    ImGui::TextDisabled("在场: %.1fs / 全场 %.1fs  |  全场 %s/s  在场 %s/s",
                                        op.active_sec > 0.0 ? op.active_sec : elapsed, elapsed, fDpsBuf, aDpsBuf);
                    ImGui::Separator();
                    ImGui::Text("物理: %.0f  法术: %.0f  真伤: %.0f", st.phys_dmg, st.arts_dmg, st.true_dmg);
                    ImGui::Text("元素: %.0f  治疗: %.0f  承伤: %.0f", st.elem_dmg, st.heal, st.dmg_taken);
                    ImGui::Text("有效: %.0f  溢出: %.0f (%.1f%%)  技能期: %.0f (%.1f%%)",
                                st.effective_dmg, st.overkill_dmg, ovkPct, st.skill_dmg, skPct);
                    if (!op.summons.empty())
                    {
                        ImGui::Separator();
                        ImGui::TextDisabled("已并入召唤物:");
                        for (const auto &sm : op.summons)
                        {
                            char sd[24], sh[24];
                            FormatCompact(sm.dmg, sd, sizeof(sd));
                            FormatCompact(sm.heal, sh, sizeof(sh));
                            if (sm.heal > 0.001)
                                ImGui::Text("  └ %s: 伤 %s / 疗 %s", sm.display_name.c_str(), sd, sh);
                            else
                                ImGui::Text("  └ %s: 伤 %s", sm.display_name.c_str(), sd);
                        }
                    }
                    ImGui::EndTooltip();
                }

                ImGui::PopID();
            }

            ImGui::Spacing();
            if (cat == MetricCategory::Damage)
            {
                ui::Dot(ImVec4(0.93f, 0.53f, 0.20f, 1.0f)); ImGui::SameLine(0, 2); ImGui::TextDisabled("物"); ImGui::SameLine(0, 8);
                ui::Dot(ImVec4(0.26f, 0.78f, 0.92f, 1.0f)); ImGui::SameLine(0, 2); ImGui::TextDisabled("法"); ImGui::SameLine(0, 8);
                ui::Dot(ImVec4(0.96f, 0.81f, 0.28f, 1.0f)); ImGui::SameLine(0, 2); ImGui::TextDisabled("真"); ImGui::SameLine(0, 8);
                ui::Dot(ImVec4(0.73f, 0.42f, 0.94f, 1.0f)); ImGui::SameLine(0, 2); ImGui::TextDisabled("元"); ImGui::SameLine(0, 12);
            }
            else if (cat == MetricCategory::Healing)
            {
                ui::Dot(ImVec4(0.32f, 0.84f, 0.50f, 1.0f)); ImGui::SameLine(0, 2); ImGui::TextDisabled("治疗量 / HPS"); ImGui::SameLine(0, 12);
            }
            else
            {
                ui::Dot(ImVec4(0.91f, 0.34f, 0.34f, 1.0f)); ImGui::SameLine(0, 2); ImGui::TextDisabled("承伤 / DTPS"); ImGui::SameLine(0, 12);
            }
            ImGui::TextDisabled("F6 显隐");
        }
    }
    ImGui::End();

    ImGui::PopStyleColor(2);
    ImGui::PopStyleVar(2);
}

void SetVisible(bool visible)       { g_visible.store(visible, std::memory_order_relaxed); }
bool IsVisible()                    { return g_visible.load(std::memory_order_relaxed); }
void SetAutoUpload(bool enabled)    { g_autoUpload.store(enabled, std::memory_order_relaxed); }
bool IsAutoUpload()                 { return g_autoUpload.load(std::memory_order_relaxed); }
void SetOfflineMode(bool offline)   { g_offlineMode.store(offline, std::memory_order_relaxed); }
bool IsOfflineMode()                { return g_offlineMode.load(std::memory_order_relaxed); }
bool IsInBattle()                   { return g_inBattleAtomic.load(std::memory_order_acquire); }

void Shutdown()
{
    g_stageIdReady.store(false, std::memory_order_release);
    g_il2cppReady.store(false, std::memory_order_release);
    g_inBattleAtomic.store(false, std::memory_order_release);
    g_f6Down = false;

    g_clsCharacter             = nullptr;
    g_clsToken                 = nullptr;
    g_clsEntity                = nullptr;
    g_clsEnemy                 = nullptr;
    g_clsBattleCharData        = nullptr;
    g_clsBattleEntityData      = nullptr;
    g_miCharGetId              = nullptr;
    g_miCharGetIsPlayer        = nullptr;
    g_miCharGetIsToken         = nullptr;
    g_miCharGetData            = nullptr;
    g_miCharGetCreatedTime     = nullptr;
    g_miCharGetIsInSkill       = nullptr;
    g_miTokGetIsEnemySide      = nullptr;
    g_miUnitFetchHost          = nullptr;
    g_miBobjGetInstUid         = nullptr;
    g_miBobjGetSide            = nullptr;
    g_miEntGetHp               = nullptr;
    g_miEntGetMaxHp            = nullptr;
    g_miEntGetIsAlive          = nullptr;
    g_miEntGetId               = nullptr;
    g_miEnemyGetData           = nullptr;
    g_miEnemyGetIsBoss         = nullptr;
    g_fiDataNameCn             = nullptr;
    g_fiDataNameEn             = nullptr;
    g_fiDataTokenOrHostKey     = nullptr;
    g_miModGetSource           = nullptr;
    g_miModGetOrigSource       = nullptr;
    g_miModGetTarget           = nullptr;
    g_miModGetFinalDelta       = nullptr;
    g_miModGetValue            = nullptr;
    g_miModGetIsCancelled      = nullptr;
    g_miModGetIsDamage         = nullptr;
    g_miModGetIsElemDmg        = nullptr;
    g_miModGetIsHeal           = nullptr;
    g_miModGetIsElemHeal       = nullptr;
    g_miModGetDamageType       = nullptr;
    g_miBcGetFixedPlayTime     = nullptr;
    g_miBcGetFixedFrameCnt     = nullptr;
    g_miBcGetIsPaused          = nullptr;
    g_miBcGetIsPausedOrNotPlay = nullptr;
    g_miBcGetUnitMgr           = nullptr;
    g_miUmGetCharacters        = nullptr;
    g_miUmGetEnemies           = nullptr;
    g_miBcGetStageId           = nullptr;
    g_miBcGetStageData         = nullptr;
    g_clsStageData             = nullptr;
    g_miSdGetStageId           = nullptr;
    g_fiSdStageId              = nullptr;

    std::lock_guard<std::mutex> lk(g_mu);
    ResetLocked(false);
    g_customCharNames.clear();
    g_charNameCache.clear();
    g_enemies.clear();
    g_inBattle        = false;
    g_isPaused        = false;
    g_activeBc        = nullptr;
    g_rawGameTimeSec  = 0.0;
    g_baseGameTimeSec = 0.0;
    g_durationSec     = 0.0;
    g_lastSampleSec   = -1.0;
    g_lastTimelineSec = -1.0;
    g_stageId         = "unknown_stage";
    Log("[dps_meter] shutdown");
}

} // namespace ak::dps_meter
