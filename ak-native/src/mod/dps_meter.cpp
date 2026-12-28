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
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>

namespace ir = il2cpp::runtime;

namespace ak::dps_meter {

namespace {

constexpr uint32_t kFieldAttrStatic  = 0x0010u;
constexpr uint32_t kFieldAttrLiteral = 0x0040u;

struct OpStats {
    double phys_dmg  = 0.0;
    double arts_dmg  = 0.0;
    double true_dmg  = 0.0;
    double elem_dmg  = 0.0;
    double heal      = 0.0;
    double dmg_taken = 0.0;
    int    hits      = 0;

    double TotalOutput() const
    {
        return phys_dmg + arts_dmg + true_dmg + elem_dmg + heal;
    }

    bool HasActivity() const
    {
        return TotalOutput() > 0.001 || dmg_taken > 0.001;
    }
};

struct RankedOp {
    std::string char_id;
    std::string display_name;
    OpStats     stats;
};

std::mutex                                   g_mu;
std::unordered_map<std::string, OpStats>     g_stats;
std::unordered_map<std::string, std::string> g_customCharNames;
bool                                    g_inBattle = false;
bool                                    g_lastVictory = true;
std::string                             g_stageId = "unknown_stage";
uint64_t                                g_startTickMs = 0;
double                                  g_durationSec = 0.0;
Il2CppObject                           *g_activeBc = nullptr;

std::atomic<bool> g_visible{true};
std::atomic<bool> g_autoUpload{true};
std::atomic<bool> g_il2cppReady{false};
std::atomic<bool> g_stageIdReady{false};
bool              g_f6Down = false;

int64_t g_fpOneRaw = (1LL << 32);
int32_t g_deltaValSize = 8; // 8 = FP Q32.32, 4 = float
int32_t g_valueValSize = 8;
int32_t g_dmgPhys  = 0;
int32_t g_dmgMagic = 1;
int32_t g_dmgPure  = 2;

// Reflected IL2CPP handles (zero hardcoded offsets)
Il2CppClass *g_clsCharacter        = nullptr;
MethodInfo  *g_miCharGetId         = nullptr;
MethodInfo  *g_miCharGetIsPlayer   = nullptr;
MethodInfo  *g_miModGetSource      = nullptr;
MethodInfo  *g_miModGetOrigSource  = nullptr;
MethodInfo  *g_miModGetTarget      = nullptr;
MethodInfo  *g_miModGetFinalDelta  = nullptr;
MethodInfo  *g_miModGetValue       = nullptr;
MethodInfo  *g_miModGetIsCancelled = nullptr;
MethodInfo  *g_miModGetIsDamage    = nullptr;
MethodInfo  *g_miModGetIsElemDmg   = nullptr;
MethodInfo  *g_miModGetIsHeal      = nullptr;
MethodInfo  *g_miModGetIsElemHeal  = nullptr;
MethodInfo  *g_miModGetDamageType  = nullptr;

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
        return true;
    }
    if (valSize == 4)
    {
        float f = 0.0f;
        std::memcpy(&f, p, sizeof(f));
        outVal = (double)f;
        return true;
    }
    return false;
}

void ResolveDamageTypeEnum()
{
    g_dmgPhys  = 0;
    g_dmgMagic = 1;
    g_dmgPure  = 2;

    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_class_get_fields || !api.il2cpp_field_static_get_value || !api.il2cpp_field_get_name)
        return;

    Il2CppClass *cls = ir::FindClass("Torappu.Battle.DamageType");
    if (!cls)
        cls = ir::FindClass("Torappu.DamageType");
    if (!cls)
    {
        Log("[dps_meter] INFO: DamageType enum not found; using fallback 0/1/2");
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
        else if (std::strcmp(fname, "MAGIC") == 0)
            g_dmgMagic = val;
        else if (std::strcmp(fname, "PURE") == 0 || std::strcmp(fname, "TRUE") == 0)
            g_dmgPure = val;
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

bool IsPlayerCharacter(Il2CppObject *obj, std::string &outCharId)
{
    if (!obj || !g_clsCharacter || !g_miCharGetId)
        return false;
    if (!IsInstanceOf(obj, g_clsCharacter))
        return false;
    if (g_miCharGetIsPlayer && !UnboxBool(InvokeChecked(g_miCharGetIsPlayer, obj, nullptr), false))
        return false;
    outCharId = Il2CppStringToUtf8(InvokeChecked(g_miCharGetId, obj, nullptr));
    return !outCharId.empty();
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

ak::json::Value BuildReportJsonLocked(bool victory)
{
    std::vector<RankedOp> rows;
    rows.reserve(g_stats.size());
    for (const auto &[cid, st] : g_stats)
    {
        if (st.HasActivity())
            rows.push_back(RankedOp{cid, {}, st});
    }
    std::sort(rows.begin(), rows.end(), [](const RankedOp &a, const RankedOp &b) {
        return a.stats.TotalOutput() > b.stats.TotalOutput();
    });

    ak::json::Value root = ak::json::Value::MakeObject();
    root["stage_id"]     = g_stageId.empty() ? "unknown_stage" : g_stageId;
    root["mode"]         = "battle";
    root["duration_sec"] = Round1(std::max(0.0, g_durationSec));
    root["victory"]      = victory;
    root["source"]       = "ak_mod";
    root["note"]         = "";

    ak::json::Value ops = ak::json::Value::MakeArray();
    for (const auto &r : rows)
    {
        ak::json::Value item = ak::json::Value::MakeObject();
        item["char_id"]   = r.char_id;
        item["phys_dmg"]  = Round1(r.stats.phys_dmg);
        item["arts_dmg"]  = Round1(r.stats.arts_dmg);
        item["true_dmg"]  = Round1(r.stats.true_dmg);
        item["elem_dmg"]  = Round1(r.stats.elem_dmg);
        item["heal"]      = Round1(r.stats.heal);
        item["dmg_taken"] = Round1(r.stats.dmg_taken);
        item["hits"]      = r.stats.hits;
        ops.Push(std::move(item));
    }
    root["operators"] = std::move(ops);
    return root;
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

    g_clsCharacter = ir::FindClass("Torappu.Battle.Character");
    Il2CppClass *clsMod = ir::FindClass("Torappu.Battle.Modifier");

    g_miCharGetId         = FindConcreteMethod(g_clsCharacter, "get_characterId", 0);
    g_miCharGetIsPlayer   = FindConcreteMethod(g_clsCharacter, "get_isPlayerCharacter", 0);

    g_miModGetSource      = FindConcreteMethod(clsMod, "get_source", 0);
    g_miModGetOrigSource  = FindConcreteMethod(clsMod, "get_originalSource", 0);
    g_miModGetTarget      = FindConcreteMethod(clsMod, "get_target", 0);
    g_miModGetFinalDelta  = FindConcreteMethod(clsMod, "get_finalDelta", 0);
    g_miModGetValue       = FindConcreteMethod(clsMod, "get_value", 0);
    g_miModGetIsCancelled = FindConcreteMethod(clsMod, "get_isCancelled", 0);
    g_miModGetIsDamage    = FindConcreteMethod(clsMod, "get_isDamage", 0);
    g_miModGetIsElemDmg   = FindConcreteMethod(clsMod, "get_isElementDamage", 0);
    g_miModGetIsHeal      = FindConcreteMethod(clsMod, "get_isHeal", 0);
    g_miModGetIsElemHeal  = FindConcreteMethod(clsMod, "get_isElementHeal", 0);
    g_miModGetDamageType  = FindConcreteMethod(clsMod, "get_damageType", 0);

    g_deltaValSize = 0;
    g_valueValSize = 0;
    if (g_miModGetFinalDelta)
        g_deltaValSize = DetectReturnValueSize(g_miModGetFinalDelta);
    if (g_miModGetValue)
        g_valueValSize = DetectReturnValueSize(g_miModGetValue);

    ResolveDamageTypeEnum();
    ResolveStageIdReflection();
    g_stageIdReady.store(true, std::memory_order_release);

    bool hasValAccessor = (g_miModGetFinalDelta && g_deltaValSize != 0) ||
                          (g_miModGetValue && g_valueValSize != 0);
    bool ready = (g_clsCharacter && g_miCharGetId && hasValAccessor &&
                  (g_miModGetSource || g_miModGetOrigSource));
    g_il2cppReady.store(ready, std::memory_order_release);

    Log("[dps_meter] IL2CPP ready=%d deltaSz=%d valSz=%d dmgEnum=(phys=%d magic=%d pure=%d) finalDelta=%s isCancelled=%s",
        ready ? 1 : 0,
        g_deltaValSize,
        g_valueValSize,
        g_dmgPhys, g_dmgMagic, g_dmgPure,
        g_miModGetFinalDelta ? "ok" : "miss",
        g_miModGetIsCancelled ? "ok" : "miss");
}

void OnBattleTick(Il2CppObject *bc)
{
    uint64_t nowMs = GetTickCount64();
    bool started = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_inBattle || (bc && g_activeBc && bc != g_activeBc))
        {
            g_stats.clear();
            g_inBattle = true;
            g_lastVictory = true;
            g_startTickMs = nowMs;
            g_durationSec = 0.0;
            g_activeBc = bc;
            started = true;
        }
        else
        {
            if (bc && !g_activeBc)
                g_activeBc = bc;
            if (g_startTickMs > 0 && nowMs >= g_startTickMs)
                g_durationSec = (double)(nowMs - g_startTickMs) / 1000.0;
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

    // Source attribution (originalSource -> fallback source)
    Il2CppObject *src = nullptr;
    if (g_miModGetOrigSource)
        src = InvokeChecked(g_miModGetOrigSource, mod, nullptr);
    if (!src && g_miModGetSource)
        src = InvokeChecked(g_miModGetSource, mod, nullptr);

    std::string srcCharId;
    bool srcIsPlayer = IsPlayerCharacter(src, srcCharId);

    int32_t dmgType = g_dmgPhys;
    if (srcIsPlayer && !isElemDmg && isDmg && g_miModGetDamageType)
        dmgType = UnboxInt32(InvokeChecked(g_miModGetDamageType, mod, nullptr), g_dmgPhys);

    // Target attribution (damage taken by player operator)
    std::string dstCharId;
    bool trackTaken = false;
    if (isDmg || isElemDmg)
    {
        Il2CppObject *dst = target;
        if (!dst && g_miModGetTarget)
            dst = InvokeChecked(g_miModGetTarget, mod, nullptr);
        trackTaken = IsPlayerCharacter(dst, dstCharId);
    }

    if (!srcIsPlayer && !trackTaken)
        return;

    std::lock_guard<std::mutex> lk(g_mu);
    if (srcIsPlayer)
    {
        OpStats &s = g_stats[srcCharId];
        if (isElemDmg)
            s.elem_dmg += amount;
        else if (isDmg)
        {
            if (dmgType == g_dmgMagic)     s.arts_dmg += amount;
            else if (dmgType == g_dmgPure) s.true_dmg += amount;
            else                           s.phys_dmg += amount;
        }
        else if (isHeal || isElemHeal)
        {
            s.heal += amount;
        }
        ++s.hits;
    }
    if (trackTaken)
    {
        g_stats[dstCharId].dmg_taken += amount;
    }
}

void OnBattleEnd(bool victory)
{
    uint64_t nowMs = GetTickCount64();
    bool shouldUpload = false;
    ak::json::Value report;
    double dur = 0.0;
    int opCount = 0;

    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_inBattle)
            return;
        if (g_startTickMs > 0 && nowMs >= g_startTickMs)
            g_durationSec = (double)(nowMs - g_startTickMs) / 1000.0;
        g_inBattle = false;
        g_lastVictory = victory;
        g_activeBc = nullptr;
        dur = g_durationSec;

        bool anyActivity = false;
        for (const auto &[cid, st] : g_stats)
        {
            if (st.HasActivity())
            {
                anyActivity = true;
                ++opCount;
            }
        }
        if (g_autoUpload.load(std::memory_order_relaxed) && anyActivity)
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
    g_stats.clear();
    if (g_inBattle)
    {
        g_startTickMs = GetTickCount64();
        g_durationSec = 0.0;
    }
    else
    {
        g_durationSec = 0.0;
    }
}

void UploadNow()
{
    bool hasData = false;
    ak::json::Value report;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (g_inBattle && g_startTickMs > 0)
        {
            uint64_t nowMs = GetTickCount64();
            if (nowMs >= g_startTickMs)
                g_durationSec = (double)(nowMs - g_startTickMs) / 1000.0;
        }
        for (const auto &[cid, st] : g_stats)
        {
            if (st.HasActivity())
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

    bool inBattle = false;
    double elapsed = 0.0;
    std::vector<RankedOp> rows;
    double totalOut = 0.0;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        inBattle = g_inBattle;
        elapsed = g_durationSec;
        if (inBattle && g_startTickMs > 0)
        {
            uint64_t nowMs = GetTickCount64();
            if (nowMs >= g_startTickMs)
                elapsed = (double)(nowMs - g_startTickMs) / 1000.0;
        }
        rows.reserve(g_stats.size());
        for (const auto &[cid, st] : g_stats)
        {
            if (!st.HasActivity()) continue;
            totalOut += st.TotalOutput();
            std::string disp = cid;
            if (auto it = g_customCharNames.find(cid);
                it != g_customCharNames.end() && !it->second.empty())
            {
                disp = it->second;
            }
            rows.push_back(RankedOp{cid, std::move(disp), st});
        }
    }

    std::sort(rows.begin(), rows.end(), [](const RankedOp &a, const RankedOp &b) {
        return a.stats.TotalOutput() > b.stats.TotalOutput();
    });
    if (rows.size() > 10)
        rows.resize(10);

    double dpsDiv = std::max(1.0, elapsed);
    double teamDps = totalOut / dpsDiv;

    ImGui::SetNextWindowBgAlpha(0.84f);
    ImGui::SetNextWindowPos(ImVec2(18.0f, 120.0f), ImGuiCond_FirstUseEver);
    ImGui::SetNextWindowSizeConstraints(ImVec2(336.0f, 64.0f), ImVec2(520.0f, 600.0f));
    ImGuiWindowFlags flags = ImGuiWindowFlags_AlwaysAutoResize |
                             ImGuiWindowFlags_NoFocusOnAppearing |
                             ImGuiWindowFlags_NoTitleBar;

    ImGui::PushStyleVar(ImGuiStyleVar_WindowRounding, 6.0f);
    ImGui::PushStyleVar(ImGuiStyleVar_WindowPadding, ImVec2(10.0f, 8.0f));
    ImGui::PushStyleColor(ImGuiCol_WindowBg, ImVec4(0.08f, 0.09f, 0.12f, 0.88f));
    ImGui::PushStyleColor(ImGuiCol_Border, ImVec4(0.28f, 0.34f, 0.44f, 0.72f));

    if (ImGui::Begin("##AkDpsMeter", nullptr, flags))
    {
        char teamDpsBuf[32];
        FormatCompact(teamDps, teamDpsBuf, sizeof(teamDpsBuf));

        ui::Dot(inBattle ? ui::kOk : ui::kDim);
        ImGui::SameLine(0, 5);
        ImGui::TextColored(inBattle ? ui::kOk : ui::kDim, "%s", inBattle ? "战斗中" : "结算");
        ImGui::SameLine(0, 8);
        ImGui::TextDisabled("%.1fs", elapsed);
        ImGui::SameLine(0, 8);
        ImGui::TextColored(ui::kAccent, "%s/s", teamDpsBuf);

        ImGui::SameLine(0, 14);
        if (ImGui::SmallButton("清零##dps_clr"))
            Reset();
        ImGui::SameLine(0, 4);
        if (ImGui::SmallButton("上报##dps_up"))
            UploadNow();
        ImGui::SameLine(0, 4);
        if (ImGui::SmallButton("×##dps_close"))
            g_visible.store(false, std::memory_order_relaxed);

        ImGui::Separator();

        if (rows.empty())
        {
            ImGui::TextDisabled("等待战斗伤害/治疗数据... (F6 隐藏)");
        }
        else
        {
            double maxOut = std::max(1.0, rows.front().stats.TotalOutput());
            constexpr float kBarWidth = 152.0f;
            constexpr float kBarHeight = 12.0f;

            const ImU32 colBg   = IM_COL32(34, 38, 48, 220);
            const ImU32 colPhys = IM_COL32(236, 134, 52, 240);
            const ImU32 colArts = IM_COL32(66, 198, 234, 240);
            const ImU32 colTrue = IM_COL32(244, 206, 72, 240);
            const ImU32 colElem = IM_COL32(186, 108, 240, 240);
            const ImU32 colHeal = IM_COL32(82, 214, 128, 240);

            ImDrawList *dl = ImGui::GetWindowDrawList();
            for (size_t i = 0; i < rows.size(); ++i)
            {
                const auto &op = rows[i];
                const auto &st = op.stats;
                double outVal = st.TotalOutput();
                double opDps = outVal / dpsDiv;

                char dpsBuf[24], totBuf[24], takBuf[24];
                FormatCompact(opDps, dpsBuf, sizeof(dpsBuf));
                FormatCompact(outVal, totBuf, sizeof(totBuf));
                FormatCompact(st.dmg_taken, takBuf, sizeof(takBuf));

                ImGui::PushID((int)i);
                std::string label = TruncateUtf8Cols(op.display_name, 16);
                float rowStartX = ImGui::GetCursorPosX();
                ImGui::AlignTextToFramePadding();
                ImGui::TextUnformatted(label.c_str());
                bool labelHovered = ImGui::IsItemHovered();

                float labelRightX = ImGui::GetItemRectMax().x - ImGui::GetWindowPos().x + ImGui::GetScrollX();
                ImGui::SameLine(std::max(labelRightX + 6.0f, rowStartX + 124.0f));
                ImVec2 pos = ImGui::GetCursorScreenPos();
                pos.y += (ImGui::GetFrameHeight() - kBarHeight) * 0.5f;
                ImVec2 end(pos.x + kBarWidth, pos.y + kBarHeight);
                ImGui::Dummy(ImVec2(kBarWidth, ImGui::GetFrameHeight()));

                dl->AddRectFilled(pos, end, colBg, 3.0f);
                if (outVal > 0.001)
                {
                    float fullW = (float)(kBarWidth * std::clamp(outVal / maxOut, 0.0, 1.0));
                    float x = pos.x;
                    auto seg = [&](double part, ImU32 col) {
                        if (part <= 0.001) return;
                        float w = (float)(fullW * (part / outVal));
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
                    seg(st.heal,     colHeal);
                }

                if (labelHovered || ImGui::IsItemHovered())
                {
                    ImGui::BeginTooltip();
                    if (op.display_name != op.char_id)
                    {
                        ImGui::TextColored(ui::kAccent, "%s [%s] (hits=%d)",
                                           op.display_name.c_str(), op.char_id.c_str(), st.hits);
                    }
                    else
                    {
                        ImGui::TextColored(ui::kAccent, "%s (hits=%d)", op.char_id.c_str(), st.hits);
                    }
                    ImGui::Text("物理: %.0f  法术: %.0f  真伤: %.0f", st.phys_dmg, st.arts_dmg, st.true_dmg);
                    ImGui::Text("元素: %.0f  治疗: %.0f  承伤: %.0f", st.elem_dmg, st.heal, st.dmg_taken);
                    ImGui::EndTooltip();
                }

                ImGui::SameLine(0, 6);
                ImGui::Text("%s/s %s", dpsBuf, totBuf);
                if (st.dmg_taken > 1.0)
                {
                    ImGui::SameLine(0, 5);
                    ImGui::TextColored(ui::kBad, "-%s", takBuf);
                }
                ImGui::PopID();
            }

            ImGui::Spacing();
            ui::Dot(ImVec4(0.93f, 0.53f, 0.20f, 1.0f)); ImGui::SameLine(0, 2); ImGui::TextDisabled("物"); ImGui::SameLine(0, 8);
            ui::Dot(ImVec4(0.26f, 0.78f, 0.92f, 1.0f)); ImGui::SameLine(0, 2); ImGui::TextDisabled("法"); ImGui::SameLine(0, 8);
            ui::Dot(ImVec4(0.96f, 0.81f, 0.28f, 1.0f)); ImGui::SameLine(0, 2); ImGui::TextDisabled("真"); ImGui::SameLine(0, 8);
            ui::Dot(ImVec4(0.73f, 0.42f, 0.94f, 1.0f)); ImGui::SameLine(0, 2); ImGui::TextDisabled("元"); ImGui::SameLine(0, 8);
            ui::Dot(ImVec4(0.32f, 0.84f, 0.50f, 1.0f)); ImGui::SameLine(0, 2); ImGui::TextDisabled("疗"); ImGui::SameLine(0, 12);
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

void Shutdown()
{
    g_stageIdReady.store(false, std::memory_order_release);
    g_il2cppReady.store(false, std::memory_order_release);
    g_f6Down = false;

    g_clsCharacter        = nullptr;
    g_miCharGetId         = nullptr;
    g_miCharGetIsPlayer   = nullptr;
    g_miModGetSource      = nullptr;
    g_miModGetOrigSource  = nullptr;
    g_miModGetTarget      = nullptr;
    g_miModGetFinalDelta  = nullptr;
    g_miModGetValue       = nullptr;
    g_miModGetIsCancelled = nullptr;
    g_miModGetIsDamage    = nullptr;
    g_miModGetIsElemDmg   = nullptr;
    g_miModGetIsHeal      = nullptr;
    g_miModGetIsElemHeal  = nullptr;
    g_miModGetDamageType  = nullptr;
    g_miBcGetStageId      = nullptr;
    g_miBcGetStageData    = nullptr;
    g_clsStageData        = nullptr;
    g_miSdGetStageId      = nullptr;
    g_fiSdStageId         = nullptr;

    std::lock_guard<std::mutex> lk(g_mu);
    g_stats.clear();
    g_customCharNames.clear();
    g_inBattle = false;
    g_activeBc = nullptr;
    g_startTickMs = 0;
    g_durationSec = 0.0;
    g_stageId = "unknown_stage";
    Log("[dps_meter] shutdown");
}

} // namespace ak::dps_meter
