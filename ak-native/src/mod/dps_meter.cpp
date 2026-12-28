// dps_meter.cpp — Live per-operator DPS HUD overlay & async battle report uploader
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
#include <cmath>
#include <cstdio>
#include <cstring>
#include <deque>
#include <mutex>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace ir = il2cpp::runtime;

namespace ak::dps_meter {

namespace {

constexpr uint32_t kFieldAttrStatic  = 0x0010u;
constexpr uint32_t kFieldAttrLiteral = 0x0040u;
constexpr double   kRecentWindowSec  = 5.0;
constexpr size_t   kMaxRecentSamples = 8192;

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
    double phys_dmg  = 0.0;
    double arts_dmg  = 0.0;
    double true_dmg  = 0.0;
    double elem_dmg  = 0.0;
    double heal      = 0.0;
    double dmg_taken = 0.0;
    int    hits      = 0;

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
        phys_dmg  += o.phys_dmg;
        arts_dmg  += o.arts_dmg;
        true_dmg  += o.true_dmg;
        elem_dmg  += o.elem_dmg;
        heal      += o.heal;
        dmg_taken += o.dmg_taken;
        hits      += o.hits;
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
    double                       active_sec = 0.0;
    double                       recent_val = 0.0;
    double                       primary_total = 0.0;
    double                       primary_rate = 0.0;
    std::vector<SummonBreakdown> summons;
};

std::string MakeSourceKey(const std::string &ownerId, const std::string &sourceId)
{
    return ownerId + "\x1f" + sourceId;
}

std::mutex                                      g_mu;
std::unordered_map<std::string, SourceEntry>    g_sources;       // keyed by MakeSourceKey(owner, source)
std::unordered_map<std::string, std::string>    g_customCharNames;
std::unordered_map<std::string, std::string>    g_charNameCache; // char_id / token_id -> nameCn (from game memory)
std::unordered_map<int32_t, OpenInterval>       g_openIntervals; // inst_uid -> active deploy interval
std::vector<ClosedInterval>                     g_closedIntervals;
std::deque<RecentSample>                        g_recentSamples;

bool          g_inBattle        = false;
bool          g_isPaused        = false;
bool          g_lastVictory     = true;
std::string   g_stageId         = "unknown_stage";
double        g_rawGameTimeSec  = 0.0;
double        g_baseGameTimeSec = 0.0;
double        g_durationSec     = 0.0;
Il2CppObject *g_activeBc        = nullptr;

// UI view options (all toggleable live in HUD without losing underlying data)
MetricCategory g_category     = MetricCategory::Damage;
RateMode       g_rateMode     = RateMode::FullBattle;
bool           g_mergeSummons = true;

std::atomic<bool> g_visible{true};
std::atomic<bool> g_autoUpload{true};
std::atomic<bool> g_offlineMode{false};
std::atomic<bool> g_il2cppReady{false};
std::atomic<bool> g_stageIdReady{false};
bool              g_f6Down = false;

int64_t g_fpOneRaw         = (1LL << 32);
int32_t g_deltaValSize     = 8; // 8 = FP Q32.32, 4 = float
int32_t g_valueValSize     = 8;
int32_t g_fixedTimeValSize = 8;
int32_t g_createdTimeSz    = 8;

// Verified v2.8.01 Torappu.Battle.DamageType defaults (NONE=0, PHYSICAL=1, MAGICAL=2, PURE=3, HEAL=4, ELEMENT=5)
int32_t g_dmgPhys  = 1;
int32_t g_dmgMagic = 2;
int32_t g_dmgPure  = 3;
int32_t g_dmgElem  = 5;

// Reflected IL2CPP handles (zero hardcoded offsets)
Il2CppClass *g_clsCharacter        = nullptr;
Il2CppClass *g_clsToken            = nullptr;
Il2CppClass *g_clsBattleCharData   = nullptr;
Il2CppClass *g_clsBattleEntityData = nullptr;

MethodInfo  *g_miCharGetId          = nullptr;
MethodInfo  *g_miCharGetIsPlayer    = nullptr;
MethodInfo  *g_miCharGetIsToken     = nullptr;
MethodInfo  *g_miCharGetData        = nullptr;
MethodInfo  *g_miCharGetCreatedTime = nullptr;
MethodInfo  *g_miTokGetIsEnemySide  = nullptr;
MethodInfo  *g_miUnitFetchHost      = nullptr;
MethodInfo  *g_miBobjGetInstUid     = nullptr;
MethodInfo  *g_miBobjGetSide        = nullptr;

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

// Battle clock & pause reflection
MethodInfo  *g_miBcGetFixedPlayTime     = nullptr; // static
MethodInfo  *g_miBcGetFixedFrameCnt     = nullptr; // static
MethodInfo  *g_miBcGetIsPaused          = nullptr; // instance
MethodInfo  *g_miBcGetIsPausedOrNotPlay = nullptr; // instance

// Optional stage ID reflection
MethodInfo  *g_miBcGetStageId   = nullptr;
MethodInfo  *g_miBcGetStageData = nullptr;
Il2CppClass *g_clsStageData     = nullptr;
MethodInfo  *g_miSdGetStageId   = nullptr;
FieldInfo   *g_fiSdStageId      = nullptr;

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
    // Verified Arknights v2.8.01 values: NONE=0, PHYSICAL=1, MAGICAL=2, PURE=3, HEAL=4, ELEMENT=5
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

void ReadCharDataFields(Il2CppObject *charObj, std::string &outName, std::string &outHostKey)
{
    outName.clear();
    outHostKey.clear();
    if (!charObj || !g_miCharGetData)
        return;
    Il2CppObject *data = InvokeChecked(g_miCharGetData, charObj, nullptr);
    if (!data)
        return;
    if (g_fiDataNameCn && (!g_clsBattleEntityData || IsInstanceOf(data, g_clsBattleEntityData)))
        outName = Il2CppStringToUtf8(ir::ReadFieldObject(data, g_fiDataNameCn));
    if (outName.empty() && g_fiDataNameEn && (!g_clsBattleEntityData || IsInstanceOf(data, g_clsBattleEntityData)))
        outName = Il2CppStringToUtf8(ir::ReadFieldObject(data, g_fiDataNameEn));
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

    // Token / summon: reject enemy tokens immediately
    if (g_clsToken && g_miTokGetIsEnemySide && IsInstanceOf(obj, g_clsToken))
    {
        if (UnboxBool(InvokeChecked(g_miTokGetIsEnemySide, obj, nullptr), false))
            return false;
    }

    bool isAlly = isPlayer;
    if (!isAlly && g_miBobjGetSide)
    {
        int32_t side = UnboxInt32(InvokeVirtualChecked(g_miBobjGetSide, obj, nullptr), 0);
        if (side == 1) // Torappu.Battle.SideType.ALLY == 1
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
        // Only track unhosted tokens if flagged as player character (ignore neutral map traps)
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

void CloseAllOpenIntervalsLocked(double endGameSec)
{
    for (const auto &[uid, iv] : g_openIntervals)
    {
        if (endGameSec > iv.start_sec)
            g_closedIntervals.push_back(ClosedInterval{iv.owner_id, iv.source_key, iv.start_sec, endGameSec});
    }
    g_openIntervals.clear();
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
        item["heal"]      = Round1(st.heal);
        item["dmg_taken"] = Round1(st.dmg_taken);
        item["hits"]      = st.hits;
        ops.Push(std::move(item));
    }
    root["operators"] = std::move(ops);
    return root;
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
    g_clsBattleCharData   = ir::FindClass("Torappu.Battle.BattleCharacterData");
    g_clsBattleEntityData = ir::FindClass("Torappu.Battle.BattleEntityData");
    Il2CppClass *clsMod   = ir::FindClass("Torappu.Battle.Modifier");
    Il2CppClass *clsBc    = ir::FindClass("Torappu.Battle.BattleController");

    g_miCharGetId          = FindConcreteMethod(g_clsCharacter, "get_characterId", 0);
    g_miCharGetIsPlayer    = FindConcreteMethod(g_clsCharacter, "get_isPlayerCharacter", 0);
    g_miCharGetIsToken     = FindConcreteMethod(g_clsCharacter, "get_isToken", 0);
    g_miCharGetData        = FindConcreteMethod(g_clsCharacter, "get_data", 0);
    g_miCharGetCreatedTime = FindConcreteMethodInHierarchy(g_clsCharacter, "get_createdTime", 0);
    g_miTokGetIsEnemySide  = FindConcreteMethod(g_clsToken, "get_isEnemySideToken", 0);
    g_miUnitFetchHost      = FindConcreteMethodInHierarchy(g_clsCharacter, "FetchHost", 0);
    g_miBobjGetInstUid     = FindConcreteMethodInHierarchy(g_clsCharacter, "get_instanceUid", 0);
    g_miBobjGetSide        = FindConcreteMethodInHierarchy(g_clsCharacter, "get_side", 0);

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

    g_deltaValSize     = g_miModGetFinalDelta   ? DetectReturnValueSize(g_miModGetFinalDelta)   : 0;
    g_valueValSize     = g_miModGetValue        ? DetectReturnValueSize(g_miModGetValue)        : 0;
    g_fixedTimeValSize = g_miBcGetFixedPlayTime ? DetectReturnValueSize(g_miBcGetFixedPlayTime) : 0;
    g_createdTimeSz    = g_miCharGetCreatedTime ? DetectReturnValueSize(g_miCharGetCreatedTime) : 0;

    ResolveDamageTypeEnum();
    ResolveStageIdReflection();
    g_stageIdReady.store(true, std::memory_order_release);

    bool hasValAccessor = (g_miModGetFinalDelta && g_deltaValSize != 0) ||
                          (g_miModGetValue && g_valueValSize != 0);
    bool ready = (g_clsCharacter && g_miCharGetId && hasValAccessor &&
                  (g_miModGetSource || g_miModGetOrigSource));
    g_il2cppReady.store(ready, std::memory_order_release);

    Log("[dps_meter] IL2CPP ready=%d deltaSz=%d valSz=%d dmgEnum=(phys=%d magic=%d pure=%d elem=%d) "
        "clock=(fixedTime=%s/%d frame=%s pause=%s) names=(nameCn=%s hostKey=%s fetchHost=%s)",
        ready ? 1 : 0,
        g_deltaValSize,
        g_valueValSize,
        g_dmgPhys, g_dmgMagic, g_dmgPure, g_dmgElem,
        g_miBcGetFixedPlayTime ? "ok" : "miss", g_fixedTimeValSize,
        g_miBcGetFixedFrameCnt ? "ok" : "miss",
        g_miBcGetIsPaused ? "ok" : "miss",
        g_fiDataNameCn ? "ok" : "miss",
        g_fiDataTokenOrHostKey ? "ok" : "miss",
        g_miUnitFetchHost ? "ok" : "miss");
}

void OnBattleTick(Il2CppObject *bc)
{
    bool paused = ReadBattlePaused(bc);
    double gameTime = ReadGameTimeSec();
    bool started = false;

    {
        std::lock_guard<std::mutex> lk(g_mu);
        bool bcChanged = (bc && g_activeBc && bc != g_activeBc);
        bool clockRewound = (g_inBattle && gameTime >= 0.0 && gameTime + 1.0 < g_rawGameTimeSec);
        if (!g_inBattle || bcChanged || clockRewound)
        {
            g_sources.clear();
            g_openIntervals.clear();
            g_closedIntervals.clear();
            g_recentSamples.clear();
            g_inBattle        = true;
            g_isPaused        = paused;
            g_lastVictory     = true;
            g_rawGameTimeSec  = (gameTime >= 0.0) ? gameTime : 0.0;
            g_baseGameTimeSec = g_rawGameTimeSec;
            g_durationSec     = 0.0;
            g_activeBc        = bc;
            started           = true;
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
        ak::op_mods::OnBattleStart();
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
        if (endSec > it->second.start_sec)
            g_closedIntervals.push_back(ClosedInterval{it->second.owner_id, it->second.source_key, it->second.start_sec, endSec});
        g_openIntervals.erase(it);
    }
}

void OnModifierApplied(Il2CppObject *target, Il2CppObject *mod)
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

    // Prefer direct source first so Token/summon identity is preserved while owner resolves to host;
    // fall back to originalSource when source is a non-Character (e.g., Projectile / Buff).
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

    // Target attribution (damage taken by player operator / summon)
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

    double gameTime = ReadGameTimeSec();
    double srcCreatedSec = -1.0;
    double dstCreatedSec = -1.0;

    // Only read createdTime if needed (avoid extra invokes on hot path when already tracked)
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
                srcCreatedSec = std::clamp(TryReadCreatedTimeSec(srcObj, nowSec), g_baseGameTimeSec, nowSec);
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
            ++s.hits;

            if (dmgAdded > 0.0 || healAdded > 0.0)
            {
                g_recentSamples.push_back(RecentSample{nowSec, srcIdent.owner_id, skey, dmgAdded, healAdded, 0.0});
            }
        }

        if (trackTaken)
        {
            CacheNamesLocked(dstIdent);
            std::string skey = MakeSourceKey(dstIdent.owner_id, dstIdent.source_id);
            if (dstIdent.inst_uid != 0 && g_openIntervals.find(dstIdent.inst_uid) == g_openIntervals.end())
            {
                dstCreatedSec = std::clamp(TryReadCreatedTimeSec(dstObj, nowSec), g_baseGameTimeSec, nowSec);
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
    ak::json::Value report;
    double dur = 0.0;
    int opCount = 0;

    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_inBattle)
            return;
        if (gameTime >= 0.0 && gameTime > g_rawGameTimeSec)
            g_rawGameTimeSec = gameTime;
        g_durationSec = std::max(0.0, g_rawGameTimeSec - g_baseGameTimeSec);
        CloseAllOpenIntervalsLocked(g_rawGameTimeSec);
        g_inBattle    = false;
        g_isPaused    = false;
        g_lastVictory = victory;
        g_activeBc    = nullptr;
        dur           = g_durationSec;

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
        if (!g_offlineMode.load(std::memory_order_relaxed) &&
            g_autoUpload.load(std::memory_order_relaxed) &&
            anyActivity)
        {
            report = BuildReportJsonLocked(victory);
            shouldUpload = true;
        }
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
    g_sources.clear();
    g_closedIntervals.clear();
    g_recentSamples.clear();
    if (g_inBattle)
    {
        g_baseGameTimeSec = g_rawGameTimeSec;
        g_durationSec = 0.0;
        for (auto &[uid, iv] : g_openIntervals)
            iv.start_sec = g_rawGameTimeSec;
    }
    else
    {
        g_openIntervals.clear();
        g_durationSec = 0.0;
    }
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

void DrawOverlay()
{
    if (!ImGui::GetCurrentContext())
        return;

    // Edge-triggered VK_F6 toggle (only when foreground & ImGui not typing)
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
        elapsed      = g_durationSec; // strictly game-clock seconds (freezes on pause!)
        cat          = g_category;
        rateMode     = g_rateMode;
        mergeSummons = g_mergeSummons;

        const double nowSec  = g_rawGameTimeSec;
        const double baseSec = g_baseGameTimeSec;
        const double recentCutoff = nowSec - kRecentWindowSec;

        // Aggregate recent 5s window by owner or source key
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

    // Filter to active category & compute primary metric + rate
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
        {
            r.primary_rate = metricTotal / fullDiv;
        }
        else if (rateMode == RateMode::ActiveTime)
        {
            double activeDiv = (r.active_sec >= 0.5) ? r.active_sec : fullDiv;
            r.primary_rate = metricTotal / activeDiv;
        }
        else
        {
            r.primary_rate = r.recent_val / recentDiv;
        }
        teamPrimaryTotal += metricTotal;
        filtered.push_back(std::move(r));
    }

    std::sort(filtered.begin(), filtered.end(), [rateMode](const DisplayRow &a, const DisplayRow &b) {
        if (rateMode == RateMode::Recent5s)
        {
            if (std::fabs(a.primary_rate - b.primary_rate) > 0.01)
                return a.primary_rate > b.primary_rate;
        }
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

        // Compact mode toolbar (Category | Rate basis | Summon attribution)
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
        if (ImGui::IsItemHovered())
        {
            ImGui::BeginTooltip();
            ImGui::TextUnformatted(mergeSummons
                ? "当前: 召唤物伤害/治疗自动并入本体干员 (点击切换为单独一行)"
                : "当前: 召唤物单独一行显示 (点击切换为自动并入本体)");
            ImGui::EndTooltip();
        }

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
                    char fDpsBuf[24], aDpsBuf[24];
                    FormatCompact(opFullDps, fDpsBuf, sizeof(fDpsBuf));
                    FormatCompact(opActDps, aDpsBuf, sizeof(aDpsBuf));

                    ImGui::BeginTooltip();
                    ImGui::TextColored(ui::kAccent, "%s [%s]  命中=%d",
                                       op.display_name.c_str(), op.source_id.c_str(), st.hits);
                    if (op.is_token && op.owner_id != op.source_id)
                        ImGui::TextDisabled("归属干员: %s [%s]", op.owner_display_name.c_str(), op.owner_id.c_str());
                    ImGui::TextDisabled("在场时长: %.1fs / 全场 %.1fs  |  全场 %s/s  在场 %s/s",
                                        op.active_sec > 0.0 ? op.active_sec : elapsed, elapsed, fDpsBuf, aDpsBuf);
                    ImGui::Separator();
                    ImGui::Text("物理: %.0f  法术: %.0f  真伤: %.0f", st.phys_dmg, st.arts_dmg, st.true_dmg);
                    ImGui::Text("元素: %.0f  治疗: %.0f  承伤: %.0f", st.elem_dmg, st.heal, st.dmg_taken);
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

void SetVisible(bool visible)
{
    g_visible.store(visible, std::memory_order_relaxed);
}

bool IsVisible()
{
    return g_visible.load(std::memory_order_relaxed);
}

void SetAutoUpload(bool enabled)
{
    g_autoUpload.store(enabled, std::memory_order_relaxed);
}

bool IsAutoUpload()
{
    return g_autoUpload.load(std::memory_order_relaxed);
}

void SetOfflineMode(bool offline)
{
    g_offlineMode.store(offline, std::memory_order_relaxed);
}

bool IsOfflineMode()
{
    return g_offlineMode.load(std::memory_order_relaxed);
}

void Shutdown()
{
    g_stageIdReady.store(false, std::memory_order_release);
    g_il2cppReady.store(false, std::memory_order_release);
    g_f6Down = false;

    g_clsCharacter             = nullptr;
    g_clsToken                 = nullptr;
    g_clsBattleCharData        = nullptr;
    g_clsBattleEntityData      = nullptr;
    g_miCharGetId              = nullptr;
    g_miCharGetIsPlayer        = nullptr;
    g_miCharGetIsToken         = nullptr;
    g_miCharGetData            = nullptr;
    g_miCharGetCreatedTime     = nullptr;
    g_miTokGetIsEnemySide      = nullptr;
    g_miUnitFetchHost          = nullptr;
    g_miBobjGetInstUid         = nullptr;
    g_miBobjGetSide            = nullptr;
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
    g_miBcGetStageId           = nullptr;
    g_miBcGetStageData         = nullptr;
    g_clsStageData             = nullptr;
    g_miSdGetStageId           = nullptr;
    g_fiSdStageId              = nullptr;

    std::lock_guard<std::mutex> lk(g_mu);
    g_sources.clear();
    g_customCharNames.clear();
    g_charNameCache.clear();
    g_openIntervals.clear();
    g_closedIntervals.clear();
    g_recentSamples.clear();
    g_inBattle        = false;
    g_isPaused        = false;
    g_activeBc        = nullptr;
    g_rawGameTimeSec  = 0.0;
    g_baseGameTimeSec = 0.0;
    g_durationSec     = 0.0;
    g_stageId         = "unknown_stage";
    Log("[dps_meter] shutdown");
}

} // namespace ak::dps_meter
