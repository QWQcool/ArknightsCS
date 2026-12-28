// operator_mod_runtime.cpp — Pure-reflection IL2CPP operator stat injector
#include "operator_mod_runtime.h"
#include "core/log.h"
#include "il2cpp/il2cpp_runtime.h"

#include <windows.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <mutex>
#include <unordered_map>
#include <unordered_set>

namespace ir = il2cpp::runtime;

namespace ak::op_mods {

namespace {

constexpr uint32_t kFieldAttrStatic  = 0x0010u;
constexpr uint32_t kFieldAttrLiteral = 0x0040u;

enum class NumKind : int {
    Unknown  = 0,
    Fp64     = 1,
    Float32  = 2,
    Double64 = 3,
    Int32    = 4,
    Bool8    = 5,
};

enum class EntityIdKind : int {
    None   = 0,
    String = 1,
    Int32  = 2,
    UInt32 = 3,
    Int64  = 4,
    UInt64 = 5,
};

struct AttrIds {
    bool    has_max_hp           = false; int32_t max_hp           = 0;
    bool    has_atk              = false; int32_t atk              = 0;
    bool    has_def              = false; int32_t def              = 0;
    bool    has_magic_resistance = false; int32_t magic_resistance = 0;
    bool    has_cost             = false; int32_t cost             = 0;
    bool    has_block_cnt        = false; int32_t block_cnt        = 0;
    bool    has_attack_speed     = false; int32_t attack_speed     = 0;
    bool    has_respawn_time     = false; int32_t respawn_time     = 0;
    bool    has_base_attack_time = false; int32_t base_attack_time = 0;
    int     resolved_count       = 0;
};

std::mutex                                     g_mu;
std::unordered_map<std::string, OperatorModRule> g_rules;
std::unordered_set<std::string>                g_patchedUnits;
int                                            g_revision = 0;
std::atomic<int>                               g_activeCount{0};
std::atomic<int>                               g_injectedUnitCount{0};
std::atomic<bool>                              g_il2cppReady{false};
std::atomic<bool>                              g_loggedCardMiss{false};
int64_t                                        g_fpOneRaw = (1LL << 32);

// Reflected IL2CPP handles (zero hardcoded struct offsets)
Il2CppClass *g_clsCharacter          = nullptr;
MethodInfo  *g_miCharGetId           = nullptr;
MethodInfo  *g_miCharGetIsPlayer     = nullptr;
MethodInfo  *g_miCharGetSkill        = nullptr;
MethodInfo  *g_miEntGetAttributes    = nullptr;
MethodInfo  *g_miEntGetId            = nullptr;
MethodInfo  *g_miEntGetHp            = nullptr;
MethodInfo  *g_miEntGetMaxHp         = nullptr;
MethodInfo  *g_miEntSetHpDirectly    = nullptr;
MethodInfo  *g_miAttrGetRawValue     = nullptr;
MethodInfo  *g_miAttrGetValue        = nullptr;
MethodInfo  *g_miAttrOverwriteRaw    = nullptr;
MethodInfo  *g_miAttrMarkDirty       = nullptr;

// Optional cached Deck.Card -> characterId reflection handles
std::mutex        g_cardProbeMu;
std::atomic<bool> g_cardLookupProbed{false};
MethodInfo       *g_miCardGetCharId  = nullptr;
MethodInfo       *g_miCardGetData    = nullptr;
MethodInfo       *g_miCardDataGetId  = nullptr;
Il2CppClass      *g_clsCardData      = nullptr;
FieldInfo        *g_fiCardDataCharId = nullptr;

// Detected numeric ABI kinds
NumKind      g_attrReadKind      = NumKind::Unknown;
NumKind      g_attrWriteValKind  = NumKind::Unknown;
NumKind      g_attrWriteArg2Kind = NumKind::Unknown;
NumKind      g_maxHpRetKind      = NumKind::Unknown;
NumKind      g_setHpArgKind      = NumKind::Unknown;
EntityIdKind g_entIdKind         = EntityIdKind::None;
bool         g_readUsesRawValue  = true;
AttrIds g_attrs;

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
        ArkLogThrottled(0x4F504D31u, "[op_mods] WARN: invoke exc: %s", msg);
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

bool IsByRefType(Il2CppType *type)
{
    if (!type) return false;
    Il2CppApi &api = ir::Api();
    if (api.il2cpp_type_get_type && api.il2cpp_type_get_type(type) == IL2CPP_TYPE_BYREF)
        return true;
    if (api.il2cpp_type_get_name)
    {
        // Note: ownership of il2cpp_type_get_name varies across Unity versions; do not free.
        if (const char *nm = api.il2cpp_type_get_name(type))
        {
            size_t len = std::strlen(nm);
            if (len > 0 && nm[len - 1] == '&')
                return true;
        }
    }
    return false;
}

bool IsClassValueType(Il2CppClass *cls)
{
    Il2CppApi &api = ir::Api();
    return cls && api.il2cpp_class_is_valuetype && api.il2cpp_class_is_valuetype(cls);
}

bool IsValueParam(MethodInfo *mi, uint32_t idx)
{
    Il2CppApi &api = ir::Api();
    if (!mi || !api.il2cpp_method_get_param || !api.il2cpp_type_get_type)
        return false;
    Il2CppType *pt = api.il2cpp_method_get_param(mi, idx);
    if (!pt || IsByRefType(pt))
        return false;
    int t = api.il2cpp_type_get_type(pt);
    switch (t)
    {
    case IL2CPP_TYPE_BOOLEAN:
    case IL2CPP_TYPE_CHAR:
    case IL2CPP_TYPE_I1:
    case IL2CPP_TYPE_U1:
    case IL2CPP_TYPE_I2:
    case IL2CPP_TYPE_U2:
    case IL2CPP_TYPE_I4:
    case IL2CPP_TYPE_U4:
    case IL2CPP_TYPE_I8:
    case IL2CPP_TYPE_U8:
    case IL2CPP_TYPE_R4:
    case IL2CPP_TYPE_R8:
    case IL2CPP_TYPE_I:
    case IL2CPP_TYPE_U:
        return true;
    case IL2CPP_TYPE_ENUM:
    case IL2CPP_TYPE_VALUETYPE:
        if (!api.il2cpp_class_from_type)
            return false;
        return IsClassValueType(api.il2cpp_class_from_type(pt));
    default:
        return false;
    }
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

int32_t ClampToInt32(double v)
{
    if (!std::isfinite(v)) return 0;
    if (v >= (double)INT32_MAX) return INT32_MAX;
    if (v <= (double)INT32_MIN) return INT32_MIN;
    return (int32_t)std::llround(v);
}

NumKind DetectNumKind(Il2CppType *type)
{
    if (!type || IsByRefType(type)) return NumKind::Unknown;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_type_get_type) return NumKind::Unknown;

    int t = api.il2cpp_type_get_type(type);
    switch (t)
    {
    case IL2CPP_TYPE_BOOLEAN: return NumKind::Bool8;
    case IL2CPP_TYPE_R4:      return NumKind::Float32;
    case IL2CPP_TYPE_R8:      return NumKind::Double64;
    case IL2CPP_TYPE_I4:
    case IL2CPP_TYPE_U4:      return NumKind::Int32;
    case IL2CPP_TYPE_ENUM:
        if (api.il2cpp_class_from_type && api.il2cpp_class_value_size)
        {
            if (Il2CppClass *cls = api.il2cpp_class_from_type(type))
            {
                if (IsClassValueType(cls))
                {
                    uint32_t align = 0;
                    int32_t sz = api.il2cpp_class_value_size(cls, &align);
                    if (sz == 4) return NumKind::Int32;
                }
            }
        }
        return NumKind::Unknown;
    case IL2CPP_TYPE_VALUETYPE:
        if (api.il2cpp_class_from_type && api.il2cpp_class_value_size)
        {
            if (Il2CppClass *cls = api.il2cpp_class_from_type(type))
            {
                if (IsClassValueType(cls))
                {
                    uint32_t align = 0;
                    int32_t sz = api.il2cpp_class_value_size(cls, &align);
                    const char *nm = api.il2cpp_class_get_name ? api.il2cpp_class_get_name(cls) : nullptr;
                    const char *ns = api.il2cpp_class_get_namespace ? api.il2cpp_class_get_namespace(cls) : nullptr;
                    if (sz == 8 && nm && std::strcmp(nm, "FP") == 0 &&
                        (!ns || std::strcmp(ns, "Torappu") == 0))
                        return NumKind::Fp64;
                    if (sz == 4 && nm && std::strcmp(nm, "Single") == 0 &&
                        ns && std::strcmp(ns, "System") == 0)
                        return NumKind::Float32;
                    if (sz == 8 && nm && std::strcmp(nm, "Double") == 0 &&
                        ns && std::strcmp(ns, "System") == 0)
                        return NumKind::Double64;
                    if (sz == 4 && nm && (std::strcmp(nm, "Int32") == 0 || std::strcmp(nm, "UInt32") == 0) &&
                        ns && std::strcmp(ns, "System") == 0)
                        return NumKind::Int32;
                    if (sz == 1 && nm && std::strcmp(nm, "Boolean") == 0 &&
                        ns && std::strcmp(ns, "System") == 0)
                        return NumKind::Bool8;
                }
            }
        }
        return NumKind::Unknown;
    default:
        return NumKind::Unknown;
    }
}

const char *NumKindName(NumKind k)
{
    switch (k)
    {
    case NumKind::Fp64:     return "FP64";
    case NumKind::Float32:  return "float";
    case NumKind::Double64: return "double";
    case NumKind::Int32:    return "int32";
    case NumKind::Bool8:    return "bool";
    default:                return "unknown";
    }
}

bool UnboxNumeric(Il2CppObject *boxed, NumKind kind, double &outVal)
{
    if (!boxed || !ir::Api().il2cpp_object_unbox)
        return false;
    void *p = ir::Api().il2cpp_object_unbox(boxed);
    if (!p) return false;

    switch (kind)
    {
    case NumKind::Fp64:
    {
        int64_t raw = 0;
        std::memcpy(&raw, p, sizeof(raw));
        outVal = (double)raw / (double)(g_fpOneRaw > 0 ? g_fpOneRaw : (1LL << 32));
        return true;
    }
    case NumKind::Float32:
    {
        float f = 0.0f;
        std::memcpy(&f, p, sizeof(f));
        outVal = (double)f;
        return true;
    }
    case NumKind::Double64:
    {
        double d = 0.0;
        std::memcpy(&d, p, sizeof(d));
        outVal = d;
        return true;
    }
    case NumKind::Int32:
    {
        int32_t i = 0;
        std::memcpy(&i, p, sizeof(i));
        outVal = (double)i;
        return true;
    }
    default:
        return false;
    }
}

int64_t DoubleToFp(double v)
{
    double scale = (double)(g_fpOneRaw > 0 ? g_fpOneRaw : (1LL << 32));
    double scaled = v * scale;
    if (scaled > (double)INT64_MAX * 0.5) return INT64_MAX / 2;
    if (scaled < (double)INT64_MIN * 0.5) return INT64_MIN / 2;
    return (int64_t)std::llround(scaled);
}

void StoreEnumIfMatch(const char *name, int32_t val, AttrIds &out)
{
    auto set = [&](bool &flag, int32_t &dst) {
        if (!flag) { flag = true; dst = val; ++out.resolved_count; }
    };
    if (std::strcmp(name, "MAX_HP") == 0)                set(out.has_max_hp, out.max_hp);
    else if (std::strcmp(name, "ATK") == 0)              set(out.has_atk, out.atk);
    else if (std::strcmp(name, "DEF") == 0)              set(out.has_def, out.def);
    else if (std::strcmp(name, "MAGIC_RESISTANCE") == 0) set(out.has_magic_resistance, out.magic_resistance);
    else if (std::strcmp(name, "COST") == 0)             set(out.has_cost, out.cost);
    else if (std::strcmp(name, "BLOCK_CNT") == 0)        set(out.has_block_cnt, out.block_cnt);
    else if (std::strcmp(name, "ATTACK_SPEED") == 0)     set(out.has_attack_speed, out.attack_speed);
    else if (std::strcmp(name, "RESPAWN_TIME") == 0)     set(out.has_respawn_time, out.respawn_time);
    else if (std::strcmp(name, "BASE_ATTACK_TIME") == 0) set(out.has_base_attack_time, out.base_attack_time);
}

AttrIds ResolveAttributeTypes()
{
    AttrIds ids;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_class_get_fields || !api.il2cpp_field_static_get_value || !api.il2cpp_field_get_name)
        return ids;

    Il2CppClass *cls = ir::FindClass("Torappu.AttributeType");
    if (!cls)
        cls = ir::FindClass("Torappu.Battle.AttributeType");
    if (!cls)
    {
        Log("[op_mods] WARN: Torappu.AttributeType not found");
        return ids;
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
        StoreEnumIfMatch(fname, val, ids);
    }
    return ids;
}

bool ReadAttrValue(Il2CppObject *attrs, int32_t attrType, double &outVal)
{
    MethodInfo *mi = g_readUsesRawValue ? g_miAttrGetRawValue : g_miAttrGetValue;
    if (!attrs || !mi || g_attrReadKind == NumKind::Unknown)
        return false;
    void *p[1] = { &attrType };
    Il2CppObject *boxed = InvokeChecked(mi, attrs, p);
    return UnboxNumeric(boxed, g_attrReadKind, outVal);
}

bool WriteAttrValue(Il2CppObject *attrs, int32_t attrType, double newVal)
{
    if (!attrs || !g_miAttrOverwriteRaw ||
        g_attrWriteValKind == NumKind::Unknown ||
        g_attrWriteArg2Kind == NumKind::Unknown ||
        !std::isfinite(newVal))
        return false;

    int64_t fpVal = DoubleToFp(newVal);
    float fVal = (float)newVal;
    double dVal = newVal;
    int32_t iVal = ClampToInt32(newVal);

    void *valPtr = nullptr;
    switch (g_attrWriteValKind)
    {
    case NumKind::Fp64:     valPtr = &fpVal; break;
    case NumKind::Float32:  valPtr = &fVal;  break;
    case NumKind::Double64: valPtr = &dVal;  break;
    case NumKind::Int32:    valPtr = &iVal;  break;
    default: return false;
    }

    uint8_t bForce = 1;
    int32_t iForce = 1;
    int64_t fpZero = 0;
    float   fZero  = 0.0f;
    double  dZero  = 0.0;
    void *arg2Ptr = nullptr;
    switch (g_attrWriteArg2Kind)
    {
    case NumKind::Bool8:    arg2Ptr = &bForce; break;
    case NumKind::Int32:    arg2Ptr = &iForce; break;
    case NumKind::Fp64:     arg2Ptr = &fpZero; break;
    case NumKind::Float32:  arg2Ptr = &fZero;  break;
    case NumKind::Double64: arg2Ptr = &dZero;  break;
    default: return false;
    }

    void *p[3] = { &attrType, valPtr, arg2Ptr };
    InvokeChecked(g_miAttrOverwriteRaw, attrs, p);

    if (g_miAttrMarkDirty)
    {
        void *dp[1] = { &attrType };
        InvokeChecked(g_miAttrMarkDirty, attrs, dp);
    }
    return true;
}

void ProbeCardCharIdReflection(Il2CppObject *card)
{
    if (!card || g_cardLookupProbed.load(std::memory_order_acquire))
        return;

    std::lock_guard<std::mutex> lk(g_cardProbeMu);
    if (g_cardLookupProbed.load(std::memory_order_relaxed))
        return;

    Il2CppApi &api = ir::Api();
    if (api.il2cpp_object_get_class)
    {
        if (Il2CppClass *cardCls = api.il2cpp_object_get_class(card))
        {
            g_miCardGetCharId = FindConcreteMethod(cardCls, "get_characterId", 0);
            if (!g_miCardGetCharId)
                g_miCardGetCharId = FindConcreteMethod(cardCls, "get_charId", 0);

            if (!g_miCardGetCharId)
            {
                g_miCardGetData = FindConcreteMethod(cardCls, "get_data", 0);
                if (!g_miCardGetData)
                    g_miCardGetData = FindConcreteMethod(cardCls, "get_cardData", 0);
                if (g_miCardGetData && api.il2cpp_method_get_return_type && api.il2cpp_class_from_type)
                {
                    if (Il2CppType *rt = api.il2cpp_method_get_return_type(g_miCardGetData))
                    {
                        if (Il2CppClass *dataCls = api.il2cpp_class_from_type(rt))
                        {
                            g_clsCardData = dataCls;
                            g_miCardDataGetId = FindConcreteMethod(dataCls, "get_charId", 0);
                            if (!g_miCardDataGetId)
                                g_miCardDataGetId = FindConcreteMethod(dataCls, "get_characterId", 0);
                            if (!g_miCardDataGetId)
                            {
                                FieldInfo *fi = ir::ClassField(dataCls, "charId");
                                if (!fi)
                                    fi = ir::ClassField(dataCls, "characterId");
                                if (fi && IsInstanceStringField(fi))
                                    g_fiCardDataCharId = fi;
                            }
                        }
                    }
                }
            }
        }
    }

    // Publish probed flag with release semantics strictly AFTER all reflection pointers are populated.
    g_cardLookupProbed.store(true, std::memory_order_release);

    if (!g_miCardGetCharId && !g_miCardDataGetId && !g_fiCardDataCharId &&
        !g_loggedCardMiss.exchange(true))
    {
        Log("[op_mods] INFO: Deck.Card charId accessor unavailable; card-level adjustments skipped");
    }
}

std::string TryGetCardCharId(Il2CppObject *card)
{
    if (!card) return {};
    if (!g_cardLookupProbed.load(std::memory_order_acquire))
        ProbeCardCharIdReflection(card);

    if (g_miCardGetCharId)
    {
        Il2CppObject *s = InvokeChecked(g_miCardGetCharId, card, nullptr);
        return Il2CppStringToUtf8(s);
    }
    if (g_miCardGetData && (g_miCardDataGetId || g_fiCardDataCharId))
    {
        Il2CppObject *data = InvokeChecked(g_miCardGetData, card, nullptr);
        if (!data) return {};
        if (g_miCardDataGetId)
            return Il2CppStringToUtf8(InvokeChecked(g_miCardDataGetId, data, nullptr));
        if (g_fiCardDataCharId && IsInstanceOf(data, g_clsCardData) &&
            IsInstanceStringField(g_fiCardDataCharId))
            return Il2CppStringToUtf8(ir::ReadFieldObject(data, g_fiCardDataCharId));
        return {};
    }
    return {};
}

bool LookupRule(const std::string &charId, OperatorModRule &outRule)
{
    if (charId.empty()) return false;
    std::lock_guard<std::mutex> lk(g_mu);
    auto it = g_rules.find(charId);
    if (it == g_rules.end() || !it->second.enabled)
        return false;
    outRule = it->second;
    return true;
}

} // namespace

int UpdateFromActiveModsJson(const ak::json::Value &root)
{
    if (!root.IsObject())
        return g_activeCount.load(std::memory_order_relaxed);

    int rev = root.GetInt("revision", 0);
    std::unordered_map<std::string, OperatorModRule> next;

    if (const auto *modsObj = root.GetObj("mods"))
    {
        for (const auto &[cid, val] : *modsObj)
        {
            if (cid.empty() || !val.IsObject()) continue;
            OperatorModRule rule;
            rule.enabled       = val.GetBool("enabled", true);
            if (!rule.enabled) continue;
            rule.hp_mult       = std::clamp(val.GetFloat("hp_mult", 1.0f), 0.01f, 1000.0f);
            rule.atk_mult      = std::clamp(val.GetFloat("atk_mult", 1.0f), 0.01f, 1000.0f);
            rule.def_mult      = std::clamp(val.GetFloat("def_mult", 1.0f), 0.01f, 1000.0f);
            rule.res_add       = std::clamp(val.GetFloat("res_add", 0.0f), -100.0f, 100.0f);
            rule.cost_delta    = std::clamp(val.GetInt("cost_delta", 0), -999, 999);
            rule.block_add     = std::clamp(val.GetInt("block_add", 0), -99, 99);
            rule.atk_speed_add = std::clamp(val.GetFloat("atk_speed_add", 0.0f), -90.0f, 1000.0f);
            rule.respawn_mult  = std::clamp(val.GetFloat("respawn_mult", 1.0f), 0.01f, 100.0f);
            rule.sp_cost_mult  = std::clamp(val.GetFloat("sp_cost_mult", 1.0f), 0.01f, 100.0f);
            rule.init_sp_add   = std::clamp(val.GetInt("init_sp_add", 0), -999, 999);
            next.emplace(cid, rule);
        }
    }

    int enabledCount = (int)next.size();
    bool changed = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (rev != g_revision || next.size() != g_rules.size())
            changed = true;
        g_revision = rev;
        g_rules = std::move(next);
    }
    g_activeCount.store(enabledCount, std::memory_order_release);

    if (changed)
        Log("[op_mods] synced active mods (rev=%d, enabled=%d)", rev, enabledCount);
    return enabledCount;
}

void OnIl2CppReady(int64_t fpOneRaw)
{
    if (fpOneRaw > 0) g_fpOneRaw = fpOneRaw;

    g_clsCharacter = ir::FindClass("Torappu.Battle.Character");
    Il2CppClass *clsEntity = ir::FindClass("Torappu.Battle.Entity");
    Il2CppClass *clsAttrs  = ir::FindClass("Torappu.Battle.Attributes");

    g_miCharGetId        = FindConcreteMethod(g_clsCharacter, "get_characterId", 0);
    g_miCharGetIsPlayer  = FindConcreteMethod(g_clsCharacter, "get_isPlayerCharacter", 0);
    g_miCharGetSkill     = FindConcreteMethod(g_clsCharacter, "get_skill", 0);

    g_miEntGetAttributes = FindConcreteMethod(clsEntity, "get_attributes", 0);
    g_miEntGetId         = FindConcreteMethod(clsEntity, "get_id", 0);
    g_miEntGetHp         = FindConcreteMethod(clsEntity, "get_hp", 0);
    g_miEntGetMaxHp      = FindConcreteMethod(clsEntity, "get_maxHp", 0);
    g_miEntSetHpDirectly = FindConcreteMethod(clsEntity, "SetHpDirectly", 1);

    g_miAttrGetRawValue  = FindConcreteMethod(clsAttrs, "GetRawValue", 1);
    g_miAttrGetValue     = FindConcreteMethod(clsAttrs, "GetValue", 1);
    g_miAttrOverwriteRaw = FindConcreteMethod(clsAttrs, "OverwriteRawData", 3);
    g_miAttrMarkDirty    = FindConcreteMethod(clsAttrs, "MarkAttributeDirty", 1);

    // Reject byref/reference param 0 on AttributeType methods before calling runtime_invoke.
    if (g_miAttrGetRawValue && !IsValueParam(g_miAttrGetRawValue, 0))
        g_miAttrGetRawValue = nullptr;
    if (g_miAttrGetValue && !IsValueParam(g_miAttrGetValue, 0))
        g_miAttrGetValue = nullptr;
    if (g_miAttrOverwriteRaw && !IsValueParam(g_miAttrOverwriteRaw, 0))
        g_miAttrOverwriteRaw = nullptr;
    if (g_miAttrMarkDirty && !IsValueParam(g_miAttrMarkDirty, 0))
        g_miAttrMarkDirty = nullptr;

    Il2CppApi &api = ir::Api();
    g_entIdKind = EntityIdKind::None;
    if (g_miEntGetId && api.il2cpp_method_get_return_type && api.il2cpp_type_get_type)
    {
        if (Il2CppType *rt = api.il2cpp_method_get_return_type(g_miEntGetId))
        {
            if (!IsByRefType(rt))
            {
                switch (api.il2cpp_type_get_type(rt))
                {
                case IL2CPP_TYPE_STRING: g_entIdKind = EntityIdKind::String; break;
                case IL2CPP_TYPE_I4:     g_entIdKind = EntityIdKind::Int32;  break;
                case IL2CPP_TYPE_U4:     g_entIdKind = EntityIdKind::UInt32; break;
                case IL2CPP_TYPE_I8:     g_entIdKind = EntityIdKind::Int64;  break;
                case IL2CPP_TYPE_U8:     g_entIdKind = EntityIdKind::UInt64; break;
                default:                 g_entIdKind = EntityIdKind::None;   break;
                }
            }
        }
    }

    g_attrReadKind      = NumKind::Unknown;
    g_attrWriteValKind  = NumKind::Unknown;
    g_attrWriteArg2Kind = NumKind::Unknown;
    g_maxHpRetKind      = NumKind::Unknown;
    g_setHpArgKind      = NumKind::Unknown;

    g_readUsesRawValue = (g_miAttrGetRawValue != nullptr);
    MethodInfo *miRead = g_readUsesRawValue ? g_miAttrGetRawValue : g_miAttrGetValue;
    if (miRead && api.il2cpp_method_get_return_type)
        g_attrReadKind = DetectNumKind(api.il2cpp_method_get_return_type(miRead));

    if (g_miAttrOverwriteRaw && api.il2cpp_method_get_param)
    {
        g_attrWriteValKind  = DetectNumKind(api.il2cpp_method_get_param(g_miAttrOverwriteRaw, 1));
        g_attrWriteArg2Kind = DetectNumKind(api.il2cpp_method_get_param(g_miAttrOverwriteRaw, 2));
    }

    if (g_miEntGetMaxHp && api.il2cpp_method_get_return_type)
        g_maxHpRetKind = DetectNumKind(api.il2cpp_method_get_return_type(g_miEntGetMaxHp));
    if (g_miEntSetHpDirectly && api.il2cpp_method_get_param)
        g_setHpArgKind = DetectNumKind(api.il2cpp_method_get_param(g_miEntSetHpDirectly, 0));

    g_attrs = ResolveAttributeTypes();
    {
        std::lock_guard<std::mutex> clk(g_cardProbeMu);
        g_cardLookupProbed.store(false, std::memory_order_release);
        g_loggedCardMiss.store(false, std::memory_order_release);
        g_miCardGetCharId  = nullptr;
        g_miCardGetData    = nullptr;
        g_miCardDataGetId  = nullptr;
        g_clsCardData      = nullptr;
        g_fiCardDataCharId = nullptr;
    }

    bool ready = (g_clsCharacter && g_miCharGetId && g_miEntGetAttributes &&
                  miRead && g_miAttrOverwriteRaw &&
                  g_attrReadKind != NumKind::Unknown &&
                  g_attrWriteValKind != NumKind::Unknown &&
                  g_attrWriteArg2Kind != NumKind::Unknown &&
                  g_attrs.resolved_count > 0);
    g_il2cppReady.store(ready, std::memory_order_release);

    Log("[op_mods] IL2CPP ready=%d attrs=%d/9 read=%s(%s) write=(%s,%s) setHp=%s entId=%d charId=%s isPlayer=%s skill=%s",
        ready ? 1 : 0,
        g_attrs.resolved_count,
        g_readUsesRawValue ? "GetRawValue" : "GetValue",
        NumKindName(g_attrReadKind),
        NumKindName(g_attrWriteValKind),
        NumKindName(g_attrWriteArg2Kind),
        NumKindName(g_setHpArgKind),
        (int)g_entIdKind,
        g_miCharGetId ? "ok" : "miss",
        g_miCharGetIsPlayer ? "ok" : "miss",
        g_miCharGetSkill ? "ok" : "miss");
}

void OnUnitBorn(Il2CppObject *unit)
{
    if (g_activeCount.load(std::memory_order_acquire) == 0 || !unit)
        return;
    if (!g_il2cppReady.load(std::memory_order_acquire))
        return;
    if (!IsInstanceOf(unit, g_clsCharacter))
        return;
    if (g_miCharGetIsPlayer && !UnboxBool(InvokeChecked(g_miCharGetIsPlayer, unit, nullptr), false))
        return;

    std::string charId = Il2CppStringToUtf8(InvokeChecked(g_miCharGetId, unit, nullptr));
    if (charId.empty())
        return;

    std::string unitKey;
    if (g_miEntGetId && g_entIdKind != EntityIdKind::None)
    {
        if (Il2CppObject *idObj = InvokeChecked(g_miEntGetId, unit, nullptr))
        {
            if (g_entIdKind == EntityIdKind::String)
            {
                std::string s = Il2CppStringToUtf8(idObj);
                if (!s.empty())
                    unitKey = "s:" + s;
            }
            else if (ir::Api().il2cpp_object_unbox)
            {
                if (void *p = ir::Api().il2cpp_object_unbox(idObj))
                {
                    switch (g_entIdKind)
                    {
                    case EntityIdKind::Int32:  { int32_t v = 0;  std::memcpy(&v, p, sizeof(v)); unitKey = "i:" + std::to_string(v); break; }
                    case EntityIdKind::UInt32: { uint32_t v = 0; std::memcpy(&v, p, sizeof(v)); unitKey = "u:" + std::to_string(v); break; }
                    case EntityIdKind::Int64:  { int64_t v = 0;  std::memcpy(&v, p, sizeof(v)); unitKey = "l:" + std::to_string(v); break; }
                    case EntityIdKind::UInt64: { uint64_t v = 0; std::memcpy(&v, p, sizeof(v)); unitKey = "q:" + std::to_string(v); break; }
                    default: break;
                    }
                }
            }
        }
    }
    if (unitKey.empty())
        unitKey = "ptr:" + std::to_string((uintptr_t)unit);

    OperatorModRule rule;
    bool alreadyPatched = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        auto it = g_rules.find(charId);
        if (it == g_rules.end() || !it->second.enabled)
            return;
        if (g_patchedUnits.find(unitKey) != g_patchedUnits.end())
            alreadyPatched = true;
        else
            rule = it->second;
    }
    if (alreadyPatched)
        return;

    Il2CppObject *attrs = InvokeChecked(g_miEntGetAttributes, unit, nullptr);
    if (!attrs)
        return;

    bool appliedAny = false;
    double cur = 0.0;

    if (g_attrs.has_max_hp && std::fabs(rule.hp_mult - 1.0f) > 1e-4f)
    {
        if (ReadAttrValue(attrs, g_attrs.max_hp, cur))
        {
            double nextMaxHp = std::max(1.0, cur * (double)rule.hp_mult);
            if (WriteAttrValue(attrs, g_attrs.max_hp, nextMaxHp))
            {
                appliedAny = true;
                if (g_miEntSetHpDirectly && g_setHpArgKind != NumKind::Unknown)
                {
                    double targetHp = nextMaxHp;
                    if (g_miEntGetMaxHp && g_maxHpRetKind != NumKind::Unknown)
                    {
                        double liveMax = 0.0;
                        if (UnboxNumeric(InvokeChecked(g_miEntGetMaxHp, unit, nullptr), g_maxHpRetKind, liveMax) &&
                            liveMax > 0.0)
                            targetHp = liveMax;
                    }
                    int64_t fpHp = DoubleToFp(targetHp);
                    float fHp = (float)targetHp;
                    double dHp = targetHp;
                    int32_t iHp = ClampToInt32(targetHp);
                    void *hpPtr = &fpHp;
                    if (g_setHpArgKind == NumKind::Float32)       hpPtr = &fHp;
                    else if (g_setHpArgKind == NumKind::Double64) hpPtr = &dHp;
                    else if (g_setHpArgKind == NumKind::Int32)    hpPtr = &iHp;
                    void *p[1] = { hpPtr };
                    InvokeChecked(g_miEntSetHpDirectly, unit, p);
                }
            }
        }
    }

    if (g_attrs.has_atk && std::fabs(rule.atk_mult - 1.0f) > 1e-4f)
    {
        if (ReadAttrValue(attrs, g_attrs.atk, cur))
            appliedAny |= WriteAttrValue(attrs, g_attrs.atk, std::max(0.0, cur * (double)rule.atk_mult));
    }

    if (g_attrs.has_def && std::fabs(rule.def_mult - 1.0f) > 1e-4f)
    {
        if (ReadAttrValue(attrs, g_attrs.def, cur))
            appliedAny |= WriteAttrValue(attrs, g_attrs.def, std::max(0.0, cur * (double)rule.def_mult));
    }

    if (g_attrs.has_magic_resistance && std::fabs(rule.res_add) > 1e-4f)
    {
        if (ReadAttrValue(attrs, g_attrs.magic_resistance, cur))
            appliedAny |= WriteAttrValue(attrs, g_attrs.magic_resistance, std::clamp(cur + (double)rule.res_add, 0.0, 100.0));
    }

    if (g_attrs.has_block_cnt && rule.block_add != 0)
    {
        if (ReadAttrValue(attrs, g_attrs.block_cnt, cur))
            appliedAny |= WriteAttrValue(attrs, g_attrs.block_cnt, std::max(0.0, cur + (double)rule.block_add));
    }

    if (g_attrs.has_attack_speed && std::fabs(rule.atk_speed_add) > 1e-4f)
    {
        if (ReadAttrValue(attrs, g_attrs.attack_speed, cur))
            appliedAny |= WriteAttrValue(attrs, g_attrs.attack_speed, std::max(10.0, cur + (double)rule.atk_speed_add));
    }

    if (g_attrs.has_cost && rule.cost_delta != 0)
    {
        if (ReadAttrValue(attrs, g_attrs.cost, cur))
            appliedAny |= WriteAttrValue(attrs, g_attrs.cost, std::max(0.0, cur + (double)rule.cost_delta));
    }

    if (g_attrs.has_respawn_time && std::fabs(rule.respawn_mult - 1.0f) > 1e-4f)
    {
        if (ReadAttrValue(attrs, g_attrs.respawn_time, cur))
            appliedAny |= WriteAttrValue(attrs, g_attrs.respawn_time, std::max(0.5, cur * (double)rule.respawn_mult));
    }

    if (appliedAny)
    {
        bool newlyInserted = false;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            newlyInserted = g_patchedUnits.insert(unitKey).second;
        }
        if (newlyInserted)
            g_injectedUnitCount.fetch_add(1, std::memory_order_relaxed);
        Log("[op_mods] applied mod to %s (%s) (hp=%.2fx atk=%.2fx def=%.2fx res=%+.1f blk=%+d aspd=%+.1f)",
            charId.c_str(), unitKey.c_str(), rule.hp_mult, rule.atk_mult, rule.def_mult,
            rule.res_add, rule.block_add, rule.atk_speed_add);
    }
}

int32_t AdjustCardCost(Il2CppObject *card, int32_t origCost)
{
    if (g_activeCount.load(std::memory_order_acquire) == 0 || !card)
        return origCost;
    if (!g_il2cppReady.load(std::memory_order_acquire))
        return origCost;
    std::string charId = TryGetCardCharId(card);
    OperatorModRule rule;
    if (!LookupRule(charId, rule) || rule.cost_delta == 0)
        return origCost;
    return std::max(0, origCost + rule.cost_delta);
}

int64_t AdjustCardRespawnFp(Il2CppObject *card, int64_t origFp)
{
    if (g_activeCount.load(std::memory_order_acquire) == 0 || !card || origFp <= 0)
        return origFp;
    if (!g_il2cppReady.load(std::memory_order_acquire))
        return origFp;
    std::string charId = TryGetCardCharId(card);
    OperatorModRule rule;
    if (!LookupRule(charId, rule) || std::fabs(rule.respawn_mult - 1.0f) <= 1e-4f)
        return origFp;
    double scaled = (double)origFp * (double)rule.respawn_mult;
    return std::max<int64_t>(0, (int64_t)std::llround(scaled));
}

void OnBattleStart()
{
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_patchedUnits.clear();
    }
    g_injectedUnitCount.store(0, std::memory_order_relaxed);
}

void OnBattleEnd()
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_patchedUnits.clear();
}

void Shutdown()
{
    g_il2cppReady.store(false, std::memory_order_release);
    g_activeCount.store(0, std::memory_order_release);
    g_injectedUnitCount.store(0, std::memory_order_release);
    {
        std::lock_guard<std::mutex> clk(g_cardProbeMu);
        g_cardLookupProbed.store(false, std::memory_order_release);
        g_loggedCardMiss.store(false, std::memory_order_release);
        g_miCardGetCharId    = nullptr;
        g_miCardGetData      = nullptr;
        g_miCardDataGetId    = nullptr;
        g_clsCardData        = nullptr;
        g_fiCardDataCharId   = nullptr;
    }

    g_clsCharacter       = nullptr;
    g_miCharGetId        = nullptr;
    g_miCharGetIsPlayer  = nullptr;
    g_miCharGetSkill     = nullptr;
    g_miEntGetAttributes = nullptr;
    g_miEntGetId         = nullptr;
    g_miEntGetHp         = nullptr;
    g_miEntGetMaxHp      = nullptr;
    g_miEntSetHpDirectly = nullptr;
    g_miAttrGetRawValue  = nullptr;
    g_miAttrGetValue     = nullptr;
    g_miAttrOverwriteRaw = nullptr;
    g_miAttrMarkDirty    = nullptr;
    g_entIdKind          = EntityIdKind::None;
    g_attrReadKind       = NumKind::Unknown;
    g_attrWriteValKind   = NumKind::Unknown;
    g_attrWriteArg2Kind  = NumKind::Unknown;
    g_maxHpRetKind       = NumKind::Unknown;
    g_setHpArgKind       = NumKind::Unknown;
    g_attrs              = AttrIds{};

    std::lock_guard<std::mutex> lk(g_mu);
    g_rules.clear();
    g_patchedUnits.clear();
    g_revision = 0;
    Log("[op_mods] shutdown");
}

ModRuntimeSummary GetSummary()
{
    ModRuntimeSummary s;
    std::lock_guard<std::mutex> lk(g_mu);
    s.revision = g_revision;
    s.rule_count = (int)g_rules.size();
    s.injected_unit_count = g_injectedUnitCount.load(std::memory_order_relaxed);
    s.il2cpp_ready = g_il2cppReady.load(std::memory_order_relaxed);
    s.resolved_attr_types = g_attrs.resolved_count;
    s.active_char_ids.reserve(g_rules.size());
    for (const auto &[cid, rule] : g_rules)
    {
        if (rule.enabled)
            s.active_char_ids.push_back(cid);
    }
    std::sort(s.active_char_ids.begin(), s.active_char_ids.end());
    return s;
}

} // namespace ak::op_mods
