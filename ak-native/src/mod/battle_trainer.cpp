// battle_trainer.cpp — M4 IL2CPP in-battle trainer hooks & :8444 TrainerState sync
#include "battle_trainer.h"
#include "dps_meter.h"
#include "illust_fallback.h"
#include "operator_mod_runtime.h"
#include "core/log.h"
#include "hook/il2cpp_hook.h"
#include "il2cpp/il2cpp_runtime.h"

#include <windows.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstring>
#include <mutex>
#include <string>
#include <unordered_set>
#include <vector>

namespace ir = il2cpp::runtime;
namespace ih = il2cpp::hook;

namespace ak::battle_trainer {

namespace {

// Lock-free mirror read directly on hot battle detours (zero mutex contention)
struct FastFlags {
    std::atomic<bool>  enabled{false};
    std::atomic<bool>  zero_cost{false};
    std::atomic<bool>  zero_deploy_cnt{false};
    std::atomic<bool>  deploy_everywhere{false};
    std::atomic<bool>  zero_cooldown{false};
    std::atomic<bool>  unlimited_token{false};
    std::atomic<bool>  no_sp{false};
    std::atomic<bool>  withdraw_everything{false};
    std::atomic<bool>  heal_everyone{false};
    std::atomic<bool>  unlimited_ammo{false};
    std::atomic<bool>  instant_kill{false};
    std::atomic<bool>  god_mode{false};
    std::atomic<float> damage_mult{1.0f};
    std::atomic<float> speed_mult{1.0f};
    std::atomic<bool>  pause_deploy{false};
    std::atomic<bool>  global_range{false};
    std::atomic<bool>  anti_air{false};
    std::atomic<bool>  true_aoe{false};
    std::atomic<bool>  no_ban_card{false};
    std::atomic<bool>  allow_dup_char{false};
    std::atomic<bool>  auto_skill{false};
    std::atomic<bool>  vision{false};
};

std::mutex                      g_mu;
std::mutex                      g_hotkeyMu;
TrainerState                    g_state;
FastFlags                       g_fast;
std::atomic<bool>               g_standaloneMode{false};
std::atomic<bool>               g_trainerAllowed{false};
UserTickCallback                g_userTickCb = nullptr;
UserCommandCallback             g_userCmdCb = nullptr;
std::unordered_set<std::string> g_seenUnhandledCmds;

// Battle runtime state (Unity main thread)
std::atomic<Il2CppObject *> g_battleCtrl{nullptr};
std::atomic<bool>           g_pendingKillAll{false};
std::atomic<bool>           g_pendingWinBattle{false};
std::atomic<bool>           g_hooksInstalled{false};
std::atomic<bool>           g_metaReady{false};
std::atomic<bool>           g_wantCaptureKeyboard{false};
std::atomic<int>            g_inFlightDetours{0};
int32_t                     g_fixedTickCounter = 0;
bool                        g_hotkeyDown[4] = { false, false, false, false };

struct DetourScope {
    std::atomic<int> &cnt;
    explicit DetourScope(std::atomic<int> &c) : cnt(c) { cnt.fetch_add(1, std::memory_order_acq_rel); }
    ~DetourScope() { cnt.fetch_sub(1, std::memory_order_acq_rel); }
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

// Fixed-point FP scale (verified dynamically via Torappu.FP::FromFloat(1.0f))
int64_t g_fpOneRaw = (1LL << 32);
int32_t g_modValueSize = 8; // 8 = Torappu.FP (int64_t Q32.32), 4 = float

// Reflected helper classes & methods (zero hardcoded offsets)
Il2CppClass *g_clsCharacter = nullptr;
Il2CppClass *g_clsEnemy = nullptr;
Il2CppClass *g_clsTargetSelector = nullptr;
Il2CppClass *g_clsBattleCtrl = nullptr;

MethodInfo *g_miBcGetUnitMgr = nullptr;
MethodInfo *g_miBcGetIsPaused = nullptr;
MethodInfo *g_miBcGetIsFinished = nullptr;
MethodInfo *g_miBcMarkAlwaysWin = nullptr;
MethodInfo *g_miBcFinishGame = nullptr;
MethodInfo *g_miBcSetTimeScale = nullptr;
MethodInfo *g_miUmGetEnemies = nullptr;
MethodInfo *g_miUmGetEnemyCnt = nullptr;
MethodInfo *g_miUmGetCharacters = nullptr;
MethodInfo *g_miBobjGetSide = nullptr;
MethodInfo *g_miEntGetIsAlive = nullptr;
MethodInfo *g_miEntSetHpInternal = nullptr;
MethodInfo *g_miEntOnHpZero = nullptr;
MethodInfo *g_miEntFinishMe = nullptr;
MethodInfo *g_miCharGetSkill = nullptr;
MethodInfo *g_miCharIsInSkill = nullptr;
MethodInfo *g_miCharTriggerAutoSkill = nullptr;
MethodInfo *g_miSkillGetSpEnough = nullptr;
MethodInfo *g_miModGetIsDamage = nullptr;
MethodInfo *g_miModGetIsElemDamage = nullptr;
MethodInfo *g_miModGetValue = nullptr;
MethodInfo *g_miModSetValue = nullptr;
MethodInfo *g_miTsGetOwner = nullptr;

// Original detour trampolines (all carry trailing const MethodInfo*)
using BcFixedUpdateFn     = void (*)(Il2CppObject *self, const MethodInfo *method);
using BcUpdateFn          = void (*)(Il2CppObject *self, const MethodInfo *method);
using BcDoFinishGameFn    = void (*)(Il2CppObject *self, int32_t result, uint8_t silent, const MethodInfo *method);
using BcOnUnitBornFn      = void (*)(Il2CppObject *self, Il2CppObject *unit, const MethodInfo *method);
using BcOnCharFinishedFn  = void (*)(Il2CppObject *self, Il2CppObject *ch, int32_t reason, const MethodInfo *method);
using BcGetAvailCntFn     = int32_t (*)(Il2CppObject *self, int32_t side, const MethodInfo *method);
using BcSetTimeScaleFn    = void (*)(Il2CppObject *self, float scale, const MethodInfo *method);
using BcBool0Fn           = bool (*)(Il2CppObject *self, const MethodInfo *method);
using CostIsEnoughFn      = bool (*)(Il2CppObject *self, int32_t costToConsume, int32_t side, const MethodInfo *method);
using CardGetIntFn        = int32_t (*)(Il2CppObject *self, const MethodInfo *method);
using CardGetBoolFn       = bool (*)(Il2CppObject *self, const MethodInfo *method);
using CardGetFpFn         = int64_t (*)(Il2CppObject *self, const MethodInfo *method);
using TileCheck2Fn        = bool (*)(Il2CppObject *self, uintptr_t a1, uintptr_t a2, const MethodInfo *method);
using TileCheck1Fn        = bool (*)(Il2CppObject *self, uintptr_t a1, const MethodInfo *method);
using SkillReduceSpFn     = bool (*)(Il2CppObject *self, int32_t delta, const MethodInfo *method);
using SkillIsAutoFn       = bool (*)(Il2CppObject *self, uintptr_t a1, const MethodInfo *method);
using LimitConsumeFn      = void (*)(Il2CppObject *self, int32_t count, uint8_t triggerConsumeEvt, const MethodInfo *method);
using EntApplyModFn       = bool (*)(Il2CppObject *self, void *mod, uint8_t force, const MethodInfo *method);
using FogMarkNotInViewFn  = void (*)(Il2CppObject *self, uintptr_t a1, const MethodInfo *method);
using LimitMaxNumFn       = int32_t (*)(int32_t maxNum, int32_t blockNum, uint8_t allowZeroBlockCntLimit, const MethodInfo *method);

void *g_origBcFixedUpdateRaw       = nullptr;
void *g_origBcUpdateRaw            = nullptr;
void *g_origBcDoFinishRaw          = nullptr;
void *g_origBcOnUnitBornRaw        = nullptr;
void *g_origBcOnCharFinishedRaw    = nullptr;
void *g_origBcGetAvailCntRaw       = nullptr;
void *g_origBcSetTimeScaleRaw      = nullptr;
void *g_origBcDisableDragRaw       = nullptr;
void *g_origBcDisableDragForcedRaw = nullptr;
void *g_origCostIsEnoughRaw        = nullptr;
void *g_origCardGetCostRaw         = nullptr;
void *g_origTokGetCostRaw          = nullptr;
void *g_origCardDontOccupyRaw      = nullptr;
void *g_origCardDontOccupyMaxRaw   = nullptr;
void *g_origCardRespawnRemRaw      = nullptr;
void *g_origCardRespawnValidRaw    = nullptr;
void *g_origCardGetStateRaw        = nullptr;
void *g_origCardIsAvailRaw         = nullptr;
void *g_origCardIsMaxDeployedRaw   = nullptr;
void *g_origCardRemCntRaw          = nullptr;
void *g_origTokIsMaxDeployedRaw    = nullptr;
void *g_origTokReadyToSpawnRaw     = nullptr;
void *g_origTokCardPolicyRaw       = nullptr;
void *g_origTileBuildableTypeRaw   = nullptr;
void *g_origTileCheckBuildRaw      = nullptr;
void *g_origTileCheckExtraRaw      = nullptr;
void *g_origEntGetSpRaw            = nullptr;
void *g_origSkillSpEnoughRaw       = nullptr;
void *g_origSkillNoSpRaw           = nullptr;
void *g_origSkillSpZeroRaw         = nullptr;
void *g_origSkillAvailCntRaw       = nullptr;
void *g_origSkillIsUsedUpRaw       = nullptr;
void *g_origSkillReduceSpRaw       = nullptr;
void *g_origSkillIsAutoRaw         = nullptr;
void *g_origCharWithdrawableRaw    = nullptr;
void *g_origCharManualWithdrawRaw  = nullptr;
void *g_origTrapWithdrawableRaw    = nullptr;
void *g_origLimitConsumeRaw        = nullptr;
void *g_origCounterMaxCntRaw       = nullptr;
void *g_origEntApplyModRaw         = nullptr;
void *g_origEntIsHealFreeRaw       = nullptr;
void *g_origEntCanRecoverHpRaw     = nullptr;
void *g_origTsIgnoreRangeRaw       = nullptr;
void *g_origTsIgnoreLayerRaw       = nullptr;
void *g_origTsIgnoreCamoRaw        = nullptr;
void *g_origAdvSelTargetMotionRaw  = nullptr;
void *g_origAdvSelMaxTargetRaw     = nullptr;
void *g_origLimitMaxNumRaw         = nullptr;
void *g_origFogMarkNotInViewRaw    = nullptr;

void SyncFastFromStateLocked()
{
    g_fast.enabled.store(g_state.enabled, std::memory_order_relaxed);
    g_fast.zero_cost.store(g_state.zero_cost, std::memory_order_relaxed);
    g_fast.zero_deploy_cnt.store(g_state.zero_deploy_cnt, std::memory_order_relaxed);
    g_fast.deploy_everywhere.store(g_state.deploy_everywhere, std::memory_order_relaxed);
    g_fast.zero_cooldown.store(g_state.zero_cooldown, std::memory_order_relaxed);
    g_fast.unlimited_token.store(g_state.unlimited_token, std::memory_order_relaxed);
    g_fast.no_sp.store(g_state.no_sp, std::memory_order_relaxed);
    g_fast.withdraw_everything.store(g_state.withdraw_everything, std::memory_order_relaxed);
    g_fast.heal_everyone.store(g_state.heal_everyone, std::memory_order_relaxed);
    g_fast.unlimited_ammo.store(g_state.unlimited_ammo, std::memory_order_relaxed);
    g_fast.instant_kill.store(g_state.instant_kill, std::memory_order_relaxed);
    g_fast.god_mode.store(g_state.god_mode, std::memory_order_relaxed);
    g_fast.damage_mult.store(g_state.damage_mult, std::memory_order_relaxed);
    g_fast.speed_mult.store(g_state.speed_mult, std::memory_order_relaxed);
    g_fast.pause_deploy.store(g_state.pause_deploy, std::memory_order_relaxed);
    g_fast.global_range.store(g_state.global_range, std::memory_order_relaxed);
    g_fast.anti_air.store(g_state.anti_air, std::memory_order_relaxed);
    g_fast.true_aoe.store(g_state.true_aoe, std::memory_order_relaxed);
    g_fast.no_ban_card.store(g_state.no_ban_card, std::memory_order_relaxed);
    g_fast.allow_dup_char.store(g_state.allow_dup_char, std::memory_order_relaxed);
    g_fast.auto_skill.store(g_state.auto_skill, std::memory_order_relaxed);
    g_fast.vision.store(g_state.vision, std::memory_order_relaxed);
}

void RecordCommandLocked(const std::string &id, const std::string &command,
                         int64_t ts, bool handled)
{
    g_state.last_command = command;
    if (handled)
        ++g_state.commands_executed;
    g_state.recent_commands.push_back(PendingCommand{id, command, ts, handled});
    if (g_state.recent_commands.size() > 24)
        g_state.recent_commands.erase(g_state.recent_commands.begin());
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
        Log("[battle_trainer] WARN: invoke exc: %s", msg);
        return nullptr;
    }
    return ret;
}

bool UnboxBool(Il2CppObject *obj, bool fallback = false)
{
    if (!obj || !ir::Api().il2cpp_object_unbox)
        return fallback;
    void *p = ir::Api().il2cpp_object_unbox(obj);
    if (!p) return fallback;
    uint8_t b = 0;
    std::memcpy(&b, p, sizeof(b));
    return b != 0;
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

Il2CppObject *InvokeVirtualChecked(MethodInfo *mi, Il2CppObject *obj, void **params)
{
    if (!mi || !obj)
        return nullptr;
    Il2CppApi &api = ir::Api();
    MethodInfo *target = mi;
    if (api.il2cpp_object_get_virtual_method)
    {
        if (MethodInfo *virt = api.il2cpp_object_get_virtual_method(obj, mi))
            target = virt;
    }
    return InvokeChecked(target, obj, params);
}

bool IsEntityAlly(Il2CppObject *ent)
{
    if (!g_metaReady.load(std::memory_order_acquire) || !ent)
        return false;
    if (g_miBobjGetSide)
        return UnboxInt32(InvokeVirtualChecked(g_miBobjGetSide, ent, nullptr), 0) == 1; // SideType.ALLY
    return IsInstanceOf(ent, g_clsCharacter);
}

bool IsTargetSelectorPlayerOwned(Il2CppObject *ts)
{
    if (!g_metaReady.load(std::memory_order_acquire) || !ts || !g_miTsGetOwner)
        return false;
    Il2CppObject *owner = InvokeChecked(g_miTsGetOwner, ts, nullptr);
    return IsEntityAlly(owner);
}

int64_t FloatToFp(float v)
{
    double scaled = (double)v * (double)g_fpOneRaw;
    if (scaled > (double)INT64_MAX * 0.5) return INT64_MAX / 2;
    if (scaled < (double)INT64_MIN * 0.5) return INT64_MIN / 2;
    return (int64_t)std::llround(scaled);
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
        if (!mname || strcmp(mname, name) != 0) continue;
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

Il2CppClass *FindNestedClass(Il2CppClass *parentCls, const char *nestedName)
{
    if (!parentCls || !nestedName) return nullptr;
    Il2CppApi &api = ir::Api();
    if (api.il2cpp_class_get_nested_types && api.il2cpp_class_get_name)
    {
        void *iter = nullptr;
        while (Il2CppClass *nested = api.il2cpp_class_get_nested_types(parentCls, &iter))
        {
            const char *nm = api.il2cpp_class_get_name(nested);
            if (nm && strcmp(nm, nestedName) == 0)
                return nested;
        }
    }
    // Fallback: scan declaring image by declaring_type pointer
    if (api.il2cpp_class_get_image && api.il2cpp_image_get_class_count &&
        api.il2cpp_image_get_class && api.il2cpp_class_get_declaring_type && api.il2cpp_class_get_name)
    {
        Il2CppImage *img = api.il2cpp_class_get_image(parentCls);
        if (img)
        {
            size_t cnt = api.il2cpp_image_get_class_count(img);
            for (size_t i = 0; i < cnt; ++i)
            {
                Il2CppClass *k = api.il2cpp_image_get_class(img, i);
                if (!k) continue;
                if (api.il2cpp_class_get_declaring_type(k) == parentCls)
                {
                    const char *nm = api.il2cpp_class_get_name(k);
                    if (nm && strcmp(nm, nestedName) == 0)
                        return k;
                }
            }
        }
    }
    return nullptr;
}

MethodInfo *FindConcreteMethodInHierarchy(Il2CppClass *klass, const char *name, int argc)
{
    Il2CppApi &api = ir::Api();
    for (Il2CppClass *c = klass; c; c = api.il2cpp_class_get_parent ? api.il2cpp_class_get_parent(c) : nullptr)
    {
        if (MethodInfo *mi = FindConcreteMethod(c, name, argc))
            return mi;
    }
    return nullptr;
}

FieldInfo *FindFieldInHierarchy(Il2CppClass *klass, const char *name)
{
    if (!klass || !name) return nullptr;
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_class_get_field_from_name)
        return nullptr;
    for (Il2CppClass *c = klass; c; c = api.il2cpp_class_get_parent ? api.il2cpp_class_get_parent(c) : nullptr)
    {
        if (FieldInfo *fi = api.il2cpp_class_get_field_from_name(c, name))
            return fi;
    }
    return nullptr;
}

// Snapshot items from List<T>, DoubleBufferedList<T>, ListSet<T>, ListEnumerable<T>, or IEnumerable
void SnapshotListItems(Il2CppObject *listObj, std::vector<Il2CppObject *> &out, std::string *diagOut)
{
    out.clear();
    if (!listObj)
    {
        if (diagOut) *diagOut = "null";
        return;
    }
    Il2CppApi &api = ir::Api();
    if (!api.il2cpp_object_get_class)
    {
        if (diagOut) *diagOut = "no_api";
        return;
    }

    Il2CppObject *curObj = listObj;
    Il2CppClass *curCls = api.il2cpp_object_get_class(curObj);
    if (!curCls)
    {
        if (diagOut) *diagOut = "null_cls";
        return;
    }

    std::string origName = ir::ClassFullName(curCls);
    bool isValType = api.il2cpp_class_is_valuetype ? api.il2cpp_class_is_valuetype(curCls) : false;

    static const char *kInnerFields[] = { "m_internalList", "m_items", "m_list", "list" };
    for (int hop = 0; hop < 2 && curObj && curCls; ++hop)
    {
        Il2CppObject *inner = nullptr;
        if (api.il2cpp_field_get_value)
        {
            for (const char *fname : kInnerFields)
            {
                if (FieldInfo *fi = FindFieldInHierarchy(curCls, fname))
                {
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
                void *target = (isValType && api.il2cpp_object_unbox) ? api.il2cpp_object_unbox(curObj) : (void *)curObj;
                Il2CppObject *cand = InvokeChecked(miInner, target, nullptr);
                if (cand && cand != curObj)
                    inner = cand;
            }
        }
        if (!inner)
            break;
        curObj = inner;
        curCls = api.il2cpp_object_get_class(curObj);
        isValType = (curCls && api.il2cpp_class_is_valuetype) ? api.il2cpp_class_is_valuetype(curCls) : false;
    }

    std::string curName = curCls ? ir::ClassFullName(curCls) : "null_cls";
    if (!curObj || !curCls)
    {
        if (diagOut) *diagOut = origName + " -> " + curName + " (unwrap_null)";
        return;
    }

    void *target = (isValType && api.il2cpp_object_unbox) ? api.il2cpp_object_unbox(curObj) : (void *)curObj;

    // Path A: indexable (get_Count / get_count + get_Item)
    MethodInfo *miCount = FindConcreteMethodInHierarchy(curCls, "get_Count", 0);
    if (!miCount) miCount = FindConcreteMethodInHierarchy(curCls, "get_count", 0);
    MethodInfo *miItem = FindConcreteMethodInHierarchy(curCls, "get_Item", 1);
    if (miCount && miItem)
    {
        int32_t count = std::clamp(UnboxInt32(InvokeChecked(miCount, target, nullptr), 0), 0, 4096);
        out.reserve((size_t)count);
        for (int32_t i = 0; i < count; ++i)
        {
            int32_t idx = i;
            void *params[1] = { &idx };
            if (Il2CppObject *item = InvokeChecked(miItem, target, params))
                out.push_back(item);
        }
        if (diagOut)
            *diagOut = origName + " -> " + curName + " (index,vt=" + std::to_string((int)isValType) + ")";
        return;
    }

    // Path B: enumerator fallback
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
            MethodInfo *miMoveNext = enCls ? FindConcreteMethodInHierarchy(enCls, "MoveNext", 0) : nullptr;
            MethodInfo *miCurrent = enCls ? FindConcreteMethodInHierarchy(enCls, "get_Current", 0) : nullptr;
            MethodInfo *miDispose = enCls ? FindConcreteMethodInHierarchy(enCls, "Dispose", 0) : nullptr;
            if (miMoveNext && miCurrent)
            {
                for (int step = 0; step < 4096; ++step)
                {
                    if (!UnboxBool(InvokeChecked(miMoveNext, enTarget, nullptr), false))
                        break;
                    if (Il2CppObject *item = InvokeChecked(miCurrent, enTarget, nullptr))
                        out.push_back(item);
                }
            }
            if (miDispose)
                InvokeChecked(miDispose, enTarget, nullptr);
            if (diagOut)
                *diagOut = origName + " -> " + curName + " (enum,vt=" + std::to_string((int)isValType) + ")";
            return;
        }
    }

    if (diagOut)
        *diagOut = origName + " -> " + curName + " (unresolved,vt=" + std::to_string((int)isValType) + ")";
}

bool KillEnemyItem(Il2CppObject *enemyObj)
{
    if (!enemyObj || !g_miEntGetIsAlive) return false;
    if (!UnboxBool(InvokeVirtualChecked(g_miEntGetIsAlive, enemyObj, nullptr), false))
        return false;

    uint8_t bTrue = 1, bFalse = 0;
    if (g_miEntSetHpInternal)
    {
        int64_t zeroFp = 0;
        void *p[4] = { &zeroFp, &bTrue, &bFalse, &bTrue };
        InvokeVirtualChecked(g_miEntSetHpInternal, enemyObj, p);
    }
    if (UnboxBool(InvokeVirtualChecked(g_miEntGetIsAlive, enemyObj, nullptr), false) && g_miEntOnHpZero)
    {
        void *p[2] = { &bFalse, &bTrue };
        InvokeVirtualChecked(g_miEntOnHpZero, enemyObj, p);
    }
    if (UnboxBool(InvokeVirtualChecked(g_miEntGetIsAlive, enemyObj, nullptr), false) && g_miEntFinishMe)
    {
        int32_t reason = 2; // Entity.FinishReason.HP_ZERO = 2
        void *p[1] = { &reason };
        InvokeVirtualChecked(g_miEntFinishMe, enemyObj, p);
    }
    return true;
}

void TriggerCharSkillItem(Il2CppObject *charObj)
{
    if (!charObj || !g_miCharGetSkill || !g_miCharTriggerAutoSkill)
        return;
    if (g_miEntGetIsAlive && !UnboxBool(InvokeVirtualChecked(g_miEntGetIsAlive, charObj, nullptr), false))
        return;
    if (g_miCharIsInSkill && UnboxBool(InvokeChecked(g_miCharIsInSkill, charObj, nullptr), false))
        return;
    Il2CppObject *skillObj = InvokeChecked(g_miCharGetSkill, charObj, nullptr);
    if (!skillObj) return;
    if (g_miSkillGetSpEnough && !UnboxBool(InvokeChecked(g_miSkillGetSpEnough, skillObj, nullptr), false))
        return;
    InvokeChecked(g_miCharTriggerAutoSkill, charObj, nullptr);
}

void ExecutePendingCommandsOnBattleThread(Il2CppObject *bc)
{
    if (!bc) return;

    if (g_miBcGetIsFinished && UnboxBool(InvokeChecked(g_miBcGetIsFinished, bc, nullptr), false))
    {
        g_pendingKillAll.store(false, std::memory_order_release);
        g_pendingWinBattle.store(false, std::memory_order_release);
        if (g_battleCtrl.load(std::memory_order_relaxed) == bc)
            g_battleCtrl.store(nullptr, std::memory_order_release);
        return;
    }

    if (g_pendingKillAll.exchange(false, std::memory_order_acq_rel))
    {
        if (g_miBcGetUnitMgr && g_miUmGetEnemies)
        {
            Il2CppObject *um = InvokeChecked(g_miBcGetUnitMgr, bc, nullptr);
            if (um)
            {
                Il2CppObject *enemies = InvokeChecked(g_miUmGetEnemies, um, nullptr);
                std::vector<Il2CppObject *> items;
                std::string diag;
                SnapshotListItems(enemies, items, &diag);
                int killed = 0;
                for (auto it = items.rbegin(); it != items.rend(); ++it)
                {
                    if (KillEnemyItem(*it))
                        ++killed;
                }
                int32_t enemyCnt = g_miUmGetEnemyCnt
                                       ? UnboxInt32(InvokeChecked(g_miUmGetEnemyCnt, um, nullptr), -1)
                                       : -1;
                Log("[battle_trainer] kill_all_enemies: %s snapshot=%zu enemyCnt=%d killed=%d",
                    diag.c_str(), items.size(), enemyCnt, killed);
            }
        }
    }

    if (g_pendingWinBattle.exchange(false, std::memory_order_acq_rel))
    {
        bool isPaused = g_miBcGetIsPaused
                            ? UnboxBool(InvokeChecked(g_miBcGetIsPaused, bc, nullptr), false)
                            : false;
        if (g_miBcMarkAlwaysWin)
        {
            uint8_t yes = 1;
            void *p[1] = { &yes };
            InvokeChecked(g_miBcMarkAlwaysWin, bc, p);
        }
        if (g_miBcFinishGame)
        {
            int32_t winResult = 1; // BattleController.GameResult.WIN = 1
            uint8_t silent = 0;
            void *p[3] = { &winResult, &silent, nullptr }; // nullptr System.Action callback
            InvokeChecked(g_miBcFinishGame, bc, p);
            Log("[battle_trainer] win_battle executed (isPaused=%d)", (int)isPaused);
        }
        if (g_miBcGetIsFinished && UnboxBool(InvokeChecked(g_miBcGetIsFinished, bc, nullptr), false))
        {
            if (g_battleCtrl.load(std::memory_order_relaxed) == bc)
                g_battleCtrl.store(nullptr, std::memory_order_release);
        }
    }
}

// ============================================================================
//  IL2CPP Detour Handlers (Unity x64 ABI with trailing const MethodInfo*)
// ============================================================================

void DetourBcFixedUpdate(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    BcFixedUpdateFn orig = LoadTramp<BcFixedUpdateFn>(g_origBcFixedUpdateRaw);
    if (!g_metaReady.load(std::memory_order_acquire))
    {
        if (orig) orig(self, method);
        return;
    }
    bool isFinished = false;
    if (self && g_miBcGetIsFinished)
        isFinished = UnboxBool(InvokeChecked(g_miBcGetIsFinished, self, nullptr), false);

    if (isFinished)
    {
        if (g_battleCtrl.load(std::memory_order_relaxed) == self)
        {
            ak::dps_meter::OnBattleEnd(false);
            if (g_trainerAllowed.load(std::memory_order_relaxed))
                ak::op_mods::OnBattleEnd();
            g_battleCtrl.store(nullptr, std::memory_order_release);
            g_pendingKillAll.store(false, std::memory_order_release);
            g_pendingWinBattle.store(false, std::memory_order_release);
        }
        if (orig) orig(self, method);
        return;
    }

    g_battleCtrl.store(self, std::memory_order_release);
    ak::dps_meter::OnBattleTick(self);
    if (orig) orig(self, method);
    if (g_trainerAllowed.load(std::memory_order_relaxed) &&
        g_fast.enabled.load(std::memory_order_relaxed) && self)
    {
        ExecutePendingCommandsOnBattleThread(self);

        if (g_fast.auto_skill.load(std::memory_order_relaxed) && (++g_fixedTickCounter % 15 == 0))
        {
            if (g_miBcGetUnitMgr && g_miUmGetCharacters)
            {
                Il2CppObject *um = InvokeChecked(g_miBcGetUnitMgr, self, nullptr);
                if (um)
                {
                    Il2CppObject *chars = InvokeChecked(g_miUmGetCharacters, um, nullptr);
                    std::vector<Il2CppObject *> items;
                    SnapshotListItems(chars, items, nullptr);
                    for (auto it = items.rbegin(); it != items.rend(); ++it)
                        TriggerCharSkillItem(*it);
                }
            }
        }
    }
}

void DetourBcUpdate(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    BcUpdateFn orig = LoadTramp<BcUpdateFn>(g_origBcUpdateRaw);
    if (!g_metaReady.load(std::memory_order_acquire))
    {
        if (orig) orig(self, method);
        return;
    }
    bool isFinished = false;
    if (self && g_miBcGetIsFinished)
        isFinished = UnboxBool(InvokeChecked(g_miBcGetIsFinished, self, nullptr), false);

    if (isFinished)
    {
        if (g_battleCtrl.load(std::memory_order_relaxed) == self)
        {
            ak::dps_meter::OnBattleEnd(false);
            if (g_trainerAllowed.load(std::memory_order_relaxed))
                ak::op_mods::OnBattleEnd();
            g_battleCtrl.store(nullptr, std::memory_order_release);
            g_pendingKillAll.store(false, std::memory_order_release);
            g_pendingWinBattle.store(false, std::memory_order_release);
        }
        if (orig) orig(self, method);
        return;
    }

    g_battleCtrl.store(self, std::memory_order_release);
    ak::dps_meter::OnBattleTick(self);
    if (orig) orig(self, method);
    if (g_trainerAllowed.load(std::memory_order_relaxed) &&
        g_fast.enabled.load(std::memory_order_relaxed) && self &&
        (g_pendingKillAll.load(std::memory_order_relaxed) ||
         g_pendingWinBattle.load(std::memory_order_relaxed)))
    {
        ExecutePendingCommandsOnBattleThread(self);
    }
}

void DetourBcDoFinishGame(Il2CppObject *self, int32_t result, uint8_t silent, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_battleCtrl.load(std::memory_order_relaxed) == self)
    {
        ak::dps_meter::OnBattleEnd(result == 1);
        if (g_trainerAllowed.load(std::memory_order_relaxed))
            ak::op_mods::OnBattleEnd();
        g_battleCtrl.store(nullptr, std::memory_order_release);
        g_pendingKillAll.store(false, std::memory_order_release);
        g_pendingWinBattle.store(false, std::memory_order_release);
    }
    if (auto orig = LoadTramp<BcDoFinishGameFn>(g_origBcDoFinishRaw))
        orig(self, result, silent, method);
}

void DetourBcOnUnitBorn(Il2CppObject *self, Il2CppObject *unit, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (auto orig = LoadTramp<BcOnUnitBornFn>(g_origBcOnUnitBornRaw))
        orig(self, unit, method);
    ak::dps_meter::OnUnitBorn(unit);
    if (g_trainerAllowed.load(std::memory_order_relaxed))
        ak::op_mods::OnUnitBorn(unit);
}

void DetourBcOnCharFinished(Il2CppObject *self, Il2CppObject *ch, int32_t reason, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    ak::dps_meter::OnUnitFinished(ch);
    if (auto orig = LoadTramp<BcOnCharFinishedFn>(g_origBcOnCharFinishedRaw))
        orig(self, ch, reason, method);
}

int32_t DetourBcGetAvailCnt(Il2CppObject *self, int32_t side, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_deploy_cnt.load(std::memory_order_relaxed))
        return 99;
    auto orig = LoadTramp<BcGetAvailCntFn>(g_origBcGetAvailCntRaw);
    return orig ? orig(self, side, method) : 0;
}

void DetourBcSetTimeScale(Il2CppObject *self, float scale, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && scale > 0.01f)
    {
        float mult = g_fast.speed_mult.load(std::memory_order_relaxed);
        if (std::fabs(mult - 1.0f) > 0.01f)
            scale = std::clamp(scale * mult, 0.1f, 20.0f);
    }
    if (auto orig = LoadTramp<BcSetTimeScaleFn>(g_origBcSetTimeScaleRaw))
        orig(self, scale, method);
}

bool DetourBcDisableDrag(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.pause_deploy.load(std::memory_order_relaxed))
        return false;
    auto orig = LoadTramp<BcBool0Fn>(g_origBcDisableDragRaw);
    return orig ? orig(self, method) : false;
}

bool DetourBcDisableDragForced(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.pause_deploy.load(std::memory_order_relaxed))
        return false;
    auto orig = LoadTramp<BcBool0Fn>(g_origBcDisableDragForcedRaw);
    return orig ? orig(self, method) : false;
}

bool DetourCostIsEnough(Il2CppObject *self, int32_t costToConsume, int32_t side, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_cost.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<CostIsEnoughFn>(g_origCostIsEnoughRaw);
    return orig ? orig(self, costToConsume, side, method) : false;
}

int32_t DetourCardGetCost(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_cost.load(std::memory_order_relaxed))
        return 0;
    auto orig = LoadTramp<CardGetIntFn>(g_origCardGetCostRaw);
    return orig ? ak::op_mods::AdjustCardCost(self, orig(self, method)) : 0;
}

int32_t DetourTokGetCost(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_cost.load(std::memory_order_relaxed))
        return 0;
    auto orig = LoadTramp<CardGetIntFn>(g_origTokGetCostRaw);
    return orig ? ak::op_mods::AdjustCardCost(self, orig(self, method)) : 0;
}

bool DetourCardDontOccupy(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_deploy_cnt.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<CardGetBoolFn>(g_origCardDontOccupyRaw);
    return orig ? orig(self, method) : false;
}

bool DetourCardDontOccupyMax(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_deploy_cnt.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<CardGetBoolFn>(g_origCardDontOccupyMaxRaw);
    return orig ? orig(self, method) : false;
}

int64_t DetourCardRespawnRem(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_cooldown.load(std::memory_order_relaxed))
        return 0;
    auto orig = LoadTramp<CardGetFpFn>(g_origCardRespawnRemRaw);
    return orig ? orig(self, method) : 0;
}

bool DetourCardRespawnValid(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_cooldown.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<CardGetBoolFn>(g_origCardRespawnValidRaw);
    return orig ? orig(self, method) : false;
}

int32_t DetourCardGetState(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    auto orig = LoadTramp<CardGetIntFn>(g_origCardGetStateRaw);
    int32_t st = orig ? orig(self, method) : 0;
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_cooldown.load(std::memory_order_relaxed) &&
        st == 3 /* Card.State.RESPAWNING */)
        return 1; // Card.State.READY
    return st;
}

bool DetourCardIsAvail(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.no_ban_card.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<CardGetBoolFn>(g_origCardIsAvailRaw);
    return orig ? orig(self, method) : false;
}

bool DetourCardIsMaxDeployed(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.allow_dup_char.load(std::memory_order_relaxed))
        return false;
    auto orig = LoadTramp<CardGetBoolFn>(g_origCardIsMaxDeployedRaw);
    return orig ? orig(self, method) : false;
}

int32_t DetourCardRemCnt(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.unlimited_token.load(std::memory_order_relaxed))
        return 999;
    auto orig = LoadTramp<CardGetIntFn>(g_origCardRemCntRaw);
    return orig ? orig(self, method) : 0;
}

bool DetourTokIsMaxDeployed(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.unlimited_token.load(std::memory_order_relaxed))
        return false;
    auto orig = LoadTramp<CardGetBoolFn>(g_origTokIsMaxDeployedRaw);
    return orig ? orig(self, method) : false;
}

bool DetourTokReadyToSpawn(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.unlimited_token.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<CardGetBoolFn>(g_origTokReadyToSpawnRaw);
    return orig ? orig(self, method) : false;
}

int32_t DetourTokCardPolicy(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.unlimited_token.load(std::memory_order_relaxed))
        return 2; // Card.CardPolicy.QUEUED
    auto orig = LoadTramp<CardGetIntFn>(g_origTokCardPolicyRaw);
    return orig ? orig(self, method) : 0;
}

int32_t DetourTileBuildableType(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.deploy_everywhere.load(std::memory_order_relaxed))
        return 3; // BuildableType.ALL
    auto orig = LoadTramp<CardGetIntFn>(g_origTileBuildableTypeRaw);
    return orig ? orig(self, method) : 0;
}

bool DetourTileCheckBuild(Il2CppObject *self, uintptr_t a1, uintptr_t a2, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.deploy_everywhere.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<TileCheck2Fn>(g_origTileCheckBuildRaw);
    return orig ? orig(self, a1, a2, method) : false;
}

bool DetourTileCheckExtra(Il2CppObject *self, uintptr_t a1, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.deploy_everywhere.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<TileCheck1Fn>(g_origTileCheckExtraRaw);
    return orig ? orig(self, a1, method) : false;
}

int64_t DetourEntGetSp(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.no_sp.load(std::memory_order_relaxed) &&
        IsEntityAlly(self))
        return FloatToFp(99999.0f);
    auto orig = LoadTramp<CardGetFpFn>(g_origEntGetSpRaw);
    return orig ? orig(self, method) : 0;
}

bool DetourSkillSpEnough(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.no_sp.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<BcBool0Fn>(g_origSkillSpEnoughRaw);
    return orig ? orig(self, method) : false;
}

bool DetourSkillNoSp(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.no_sp.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<BcBool0Fn>(g_origSkillNoSpRaw);
    return orig ? orig(self, method) : false;
}

bool DetourSkillSpZero(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.no_sp.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<BcBool0Fn>(g_origSkillSpZeroRaw);
    return orig ? orig(self, method) : false;
}

int32_t DetourSkillAvailCnt(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.no_sp.load(std::memory_order_relaxed))
        return 9;
    auto orig = LoadTramp<CardGetIntFn>(g_origSkillAvailCntRaw);
    return orig ? orig(self, method) : 0;
}

bool DetourSkillIsUsedUp(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.no_sp.load(std::memory_order_relaxed))
        return false;
    auto orig = LoadTramp<BcBool0Fn>(g_origSkillIsUsedUpRaw);
    return orig ? orig(self, method) : false;
}

bool DetourSkillReduceSp(Il2CppObject *self, int32_t delta, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.no_sp.load(std::memory_order_relaxed))
        return false;
    auto orig = LoadTramp<SkillReduceSpFn>(g_origSkillReduceSpRaw);
    return orig ? orig(self, delta, method) : false;
}

bool DetourSkillIsAuto(Il2CppObject *self, uintptr_t a1, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.auto_skill.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<SkillIsAutoFn>(g_origSkillIsAutoRaw);
    return orig ? orig(self, a1, method) : false;
}

bool DetourCharWithdrawable(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.withdraw_everything.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<BcBool0Fn>(g_origCharWithdrawableRaw);
    return orig ? orig(self, method) : false;
}

bool DetourCharManualWithdraw(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.withdraw_everything.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<BcBool0Fn>(g_origCharManualWithdrawRaw);
    return orig ? orig(self, method) : false;
}

bool DetourTrapWithdrawable(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.withdraw_everything.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<BcBool0Fn>(g_origTrapWithdrawableRaw);
    return orig ? orig(self, method) : false;
}

void DetourLimitConsume(Il2CppObject *self, int32_t count, uint8_t triggerConsumeEvt, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.unlimited_ammo.load(std::memory_order_relaxed))
        return;
    if (auto orig = LoadTramp<LimitConsumeFn>(g_origLimitConsumeRaw))
        orig(self, count, triggerConsumeEvt, method);
}

int32_t DetourCounterMaxCnt(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.unlimited_ammo.load(std::memory_order_relaxed))
        return 99999;
    auto orig = LoadTramp<CardGetIntFn>(g_origCounterMaxCntRaw);
    return orig ? orig(self, method) : 0;
}

bool DetourEntApplyMod(Il2CppObject *self, void *mod, uint8_t force, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_trainerAllowed.load(std::memory_order_relaxed) &&
        g_metaReady.load(std::memory_order_acquire) &&
        g_fast.enabled.load(std::memory_order_relaxed) && self && mod &&
        g_miModGetIsDamage && g_miModGetValue && g_miModSetValue &&
        (g_modValueSize == 8 || g_modValueSize == 4))
    {
        bool god = g_fast.god_mode.load(std::memory_order_relaxed);
        bool ik = g_fast.instant_kill.load(std::memory_order_relaxed);
        float mult = g_fast.damage_mult.load(std::memory_order_relaxed);
        if (god || ik || std::fabs(mult - 1.0f) > 0.01f)
        {
            bool isDmg = UnboxBool(InvokeChecked(g_miModGetIsDamage, mod, nullptr), false);
            if (!isDmg && g_miModGetIsElemDamage)
                isDmg = UnboxBool(InvokeChecked(g_miModGetIsElemDamage, mod, nullptr), false);

            if (isDmg)
            {
                if (god && IsEntityAlly(self))
                {
                    if (g_modValueSize == 8)
                    {
                        int64_t zeroFp = 0;
                        void *p[1] = { &zeroFp };
                        InvokeChecked(g_miModSetValue, mod, p);
                    }
                    else if (g_modValueSize == 4)
                    {
                        float zeroF = 0.0f;
                        void *p[1] = { &zeroF };
                        InvokeChecked(g_miModSetValue, mod, p);
                    }
                    return false;
                }
                if (IsInstanceOf(self, g_clsEnemy))
                {
                    if (ik)
                    {
                        if (g_modValueSize == 8)
                        {
                            int64_t bigFp = FloatToFp(9999999.0f);
                            void *p[1] = { &bigFp };
                            InvokeChecked(g_miModSetValue, mod, p);
                        }
                        else if (g_modValueSize == 4)
                        {
                            float bigF = 9999999.0f;
                            void *p[1] = { &bigF };
                            InvokeChecked(g_miModSetValue, mod, p);
                        }
                    }
                    else if (std::fabs(mult - 1.0f) > 0.01f)
                    {
                        Il2CppObject *valObj = InvokeChecked(g_miModGetValue, mod, nullptr);
                        if (valObj && ir::Api().il2cpp_object_unbox)
                        {
                            if (void *pUnbox = ir::Api().il2cpp_object_unbox(valObj))
                            {
                                if (g_modValueSize == 8)
                                {
                                    int64_t raw = 0;
                                    std::memcpy(&raw, pUnbox, sizeof(raw));
                                    double prod = (double)raw * (double)mult;
                                    int64_t scaled = 0;
                                    if (!std::isfinite(prod))
                                        scaled = (prod < 0.0) ? (INT64_MIN / 2) : (INT64_MAX / 2);
                                    else if (prod > (double)INT64_MAX * 0.5)
                                        scaled = INT64_MAX / 2;
                                    else if (prod < (double)INT64_MIN * 0.5)
                                        scaled = INT64_MIN / 2;
                                    else
                                        scaled = (int64_t)std::llround(prod);
                                    void *p[1] = { &scaled };
                                    InvokeChecked(g_miModSetValue, mod, p);
                                }
                                else if (g_modValueSize == 4)
                                {
                                    float fval = 0.0f;
                                    std::memcpy(&fval, pUnbox, sizeof(fval));
                                    float scaled = fval * mult;
                                    void *p[1] = { &scaled };
                                    InvokeChecked(g_miModSetValue, mod, p);
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    double hpBefore = ak::dps_meter::CaptureTargetHp(self);
    bool applied = false;
    if (auto orig = LoadTramp<EntApplyModFn>(g_origEntApplyModRaw))
        applied = orig(self, mod, force, method);
    ak::dps_meter::OnModifierApplied(self, static_cast<Il2CppObject *>(mod), hpBefore);
    return applied;
}

bool DetourEntIsHealFree(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.heal_everyone.load(std::memory_order_relaxed))
        return false;
    auto orig = LoadTramp<BcBool0Fn>(g_origEntIsHealFreeRaw);
    return orig ? orig(self, method) : false;
}

bool DetourEntCanRecoverHp(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.heal_everyone.load(std::memory_order_relaxed))
        return true;
    auto orig = LoadTramp<BcBool0Fn>(g_origEntCanRecoverHpRaw);
    return orig ? orig(self, method) : false;
}

bool DetourTsIgnoreRange(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.global_range.load(std::memory_order_relaxed) &&
        IsTargetSelectorPlayerOwned(self))
        return true;
    auto orig = LoadTramp<BcBool0Fn>(g_origTsIgnoreRangeRaw);
    return orig ? orig(self, method) : false;
}

bool DetourTsIgnoreLayer(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.anti_air.load(std::memory_order_relaxed) &&
        IsTargetSelectorPlayerOwned(self))
        return true;
    auto orig = LoadTramp<BcBool0Fn>(g_origTsIgnoreLayerRaw);
    return orig ? orig(self, method) : false;
}

bool DetourTsIgnoreCamo(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.vision.load(std::memory_order_relaxed) &&
        IsTargetSelectorPlayerOwned(self))
        return true;
    auto orig = LoadTramp<BcBool0Fn>(g_origTsIgnoreCamoRaw);
    return orig ? orig(self, method) : false;
}

int32_t DetourAdvSelTargetMotion(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.anti_air.load(std::memory_order_relaxed) &&
        IsTargetSelectorPlayerOwned(self))
        return 3; // MotionMask.ALL
    auto orig = LoadTramp<CardGetIntFn>(g_origAdvSelTargetMotionRaw);
    return orig ? orig(self, method) : 0;
}

int32_t DetourAdvSelMaxTarget(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.true_aoe.load(std::memory_order_relaxed) &&
        IsTargetSelectorPlayerOwned(self))
        return 128;
    auto orig = LoadTramp<CardGetIntFn>(g_origAdvSelMaxTargetRaw);
    return orig ? orig(self, method) : 0;
}

// Static IL2CPP method: no `self` pointer!
int32_t DetourLimitMaxNum(int32_t maxNum, int32_t blockNum, uint8_t allowZeroBlockCntLimit, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.true_aoe.load(std::memory_order_relaxed))
        return 128;
    auto orig = LoadTramp<LimitMaxNumFn>(g_origLimitMaxNumRaw);
    return orig ? orig(maxNum, blockNum, allowZeroBlockCntLimit, method) : maxNum;
}

void DetourFogMarkNotInView(Il2CppObject *self, uintptr_t a1, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.vision.load(std::memory_order_relaxed))
        return;
    if (auto orig = LoadTramp<FogMarkNotInViewFn>(g_origFogMarkNotInViewRaw))
        orig(self, a1, method);
}

bool TryHook(Il2CppClass *cls, const char *methodName, int argc, void *detourFn,
             void *&outOrigRaw, int &active, int &total)
{
    ++total;
    if (!cls) return false;
    MethodInfo *mi = FindConcreteMethod(cls, methodName, argc);
    if (!mi)
    {
        Log("[battle_trainer] skip %s::%s(%d) (method not found)",
            ir::Api().il2cpp_class_get_name ? ir::Api().il2cpp_class_get_name(cls) : "?",
            methodName, argc);
        return false;
    }
    void *addr = ((MethodInfoHeader *)mi)->methodPointer;
    if (!ih::InstallDetour(addr, detourFn, &outOrigRaw))
    {
        Log("[battle_trainer] skip %s::%s(%d) (detour failed @ %p)",
            ir::Api().il2cpp_class_get_name ? ir::Api().il2cpp_class_get_name(cls) : "?",
            methodName, argc, addr);
        return false;
    }
    ++active;
    return true;
}

void InstallBattleHooks()
{
    if (g_hooksInstalled.exchange(true))
        return;

    const bool allowTrainer = g_trainerAllowed.load(std::memory_order_acquire);

    g_clsBattleCtrl     = ir::FindClass("Torappu.Battle.BattleController");
    g_clsCharacter      = ir::FindClass("Torappu.Battle.Character");
    g_clsEnemy          = ir::FindClass("Torappu.Battle.Enemy");
    Il2CppClass *clsEntity   = ir::FindClass("Torappu.Battle.Entity");
    Il2CppClass *clsMod      = ir::FindClass("Torappu.Battle.Modifier");
    Il2CppClass *clsFp       = ir::FindClass("Torappu.FP");

    // Verify FP Q32.32 scale dynamically (needed by both DPS telemetry and trainer)
    if (clsFp)
    {
        if (MethodInfo *miFromFloat = FindConcreteMethod(clsFp, "FromFloat", 1))
        {
            float one = 1.0f;
            void *p[1] = { &one };
            Il2CppObject *boxed = InvokeChecked(miFromFloat, nullptr, p);
            if (boxed && ir::Api().il2cpp_object_unbox)
            {
                if (void *pUnbox = ir::Api().il2cpp_object_unbox(boxed))
                {
                    int64_t raw = 0;
                    std::memcpy(&raw, pUnbox, sizeof(raw));
                    if (raw > 0) g_fpOneRaw = raw;
                }
            }
        }
    }

    // Read-only telemetry reflection handles (always resolved)
    g_miBcGetIsFinished = FindConcreteMethod(g_clsBattleCtrl, "get_isFinished", 0);
    g_miModGetValue     = FindConcreteMethod(clsMod, "get_value", 0);

    // Detect Modifier::get_value return value size (Torappu.FP 8 bytes vs float 4 bytes)
    g_modValueSize = 0;
    if (g_miModGetValue && ir::Api().il2cpp_method_get_return_type && ir::Api().il2cpp_type_get_type)
    {
        Il2CppApi &api = ir::Api();
        if (Il2CppType *rt = api.il2cpp_method_get_return_type(g_miModGetValue))
        {
            int t = api.il2cpp_type_get_type(rt);
            if (t == IL2CPP_TYPE_R4)
            {
                g_modValueSize = 4;
            }
            else if (t == IL2CPP_TYPE_VALUETYPE && api.il2cpp_class_from_type &&
                     api.il2cpp_class_is_valuetype && api.il2cpp_class_value_size)
            {
                if (Il2CppClass *rcls = api.il2cpp_class_from_type(rt))
                {
                    if (api.il2cpp_class_is_valuetype(rcls))
                    {
                        uint32_t align = 0;
                        int32_t sz = api.il2cpp_class_value_size(rcls, &align);
                        const char *nm = api.il2cpp_class_get_name ? api.il2cpp_class_get_name(rcls) : nullptr;
                        const char *ns = api.il2cpp_class_get_namespace ? api.il2cpp_class_get_namespace(rcls) : nullptr;
                        if (sz == 8 && nm && std::strcmp(nm, "FP") == 0 && (!ns || std::strcmp(ns, "Torappu") == 0))
                            g_modValueSize = 8;
                        else if (sz == 4 && nm && std::strcmp(nm, "Single") == 0 && ns && std::strcmp(ns, "System") == 0)
                            g_modValueSize = 4;
                    }
                }
            }
        }
    }

    Il2CppClass *clsCostMgr  = nullptr;
    Il2CppClass *clsDeck     = nullptr;
    Il2CppClass *clsCard     = nullptr;
    Il2CppClass *clsToken    = nullptr;
    Il2CppClass *clsTile     = nullptr;
    Il2CppClass *clsBasicSk  = nullptr;
    Il2CppClass *clsLimitSk  = nullptr;
    Il2CppClass *clsCounter  = nullptr;
    Il2CppClass *clsTrap     = nullptr;
    Il2CppClass *clsBobj     = nullptr;
    Il2CppClass *clsUnitMgr  = nullptr;
    Il2CppClass *clsAdvSel   = nullptr;
    Il2CppClass *clsBtlUtil  = nullptr;
    Il2CppClass *clsFog      = nullptr;

    if (allowTrainer)
    {
        g_clsTargetSelector = ir::FindClass("Torappu.Battle.TargetSelector");
        clsCostMgr  = ir::FindClass("Torappu.Battle.BattleCostManager");
        clsDeck     = ir::FindClass("Torappu.Battle.Deck");
        clsCard     = FindNestedClass(clsDeck, "Card");
        clsToken    = FindNestedClass(clsDeck, "TokenCard");
        clsTile     = ir::FindClass("Torappu.Battle.Tile");
        clsBasicSk  = ir::FindClass("Torappu.Battle.BasicSkill");
        clsLimitSk  = ir::FindClass("Torappu.Battle.CastSkillWithLimitTimes");
        clsCounter  = ir::FindClass("Torappu.Battle.Abilities.AbilityEventCounter");
        clsTrap     = ir::FindClass("Torappu.Battle.Trap");
        clsBobj     = ir::FindClass("Torappu.Battle.BObject");
        clsUnitMgr  = ir::FindClass("Torappu.Battle.UnitManager");
        clsAdvSel   = ir::FindClass("Torappu.Battle.AdvancedSelector");
        clsBtlUtil  = ir::FindClass("Torappu.Battle.BattleUtil");
        clsFog      = ir::FindClass("Torappu.Battle.ViewRangeFogManager");

        // Resolve trainer write helper methods (ONLY when trainer is explicitly allowed)
        g_miBcGetUnitMgr         = FindConcreteMethod(g_clsBattleCtrl, "get_unitManager", 0);
        g_miBcGetIsPaused        = FindConcreteMethod(g_clsBattleCtrl, "get_isPaused", 0);
        g_miBcMarkAlwaysWin      = FindConcreteMethod(g_clsBattleCtrl, "MarkAlwaysWinWhenFinish", 1);
        g_miBcFinishGame         = FindConcreteMethod(g_clsBattleCtrl, "FinishGame", 3);
        g_miBcSetTimeScale       = FindConcreteMethod(g_clsBattleCtrl, "set_timeScale", 1);
        g_miUmGetEnemies         = FindConcreteMethod(clsUnitMgr, "get_enemies", 0);
        g_miUmGetEnemyCnt        = FindConcreteMethod(clsUnitMgr, "get_enemyCnt", 0);
        g_miUmGetCharacters      = FindConcreteMethod(clsUnitMgr, "get_characters", 0);
        g_miBobjGetSide          = FindConcreteMethod(clsBobj, "get_side", 0);
        g_miEntGetIsAlive        = FindConcreteMethod(clsEntity, "get_isAlive", 0);
        g_miEntSetHpInternal     = FindConcreteMethod(clsEntity, "SetHpInternal", 4);
        g_miEntOnHpZero          = FindConcreteMethod(clsEntity, "OnHpZero", 2);
        g_miEntFinishMe          = FindConcreteMethod(clsEntity, "FinishMe", 1);
        g_miCharGetSkill         = FindConcreteMethod(g_clsCharacter, "get_skill", 0);
        g_miCharIsInSkill        = FindConcreteMethod(g_clsCharacter, "get_isInSkillState", 0);
        g_miCharTriggerAutoSkill = FindConcreteMethod(g_clsCharacter, "TriggerAutoSkill", 0);
        g_miSkillGetSpEnough     = FindConcreteMethod(clsBasicSk, "get_spEnough", 0);
        g_miModGetIsDamage       = FindConcreteMethod(clsMod, "get_isDamage", 0);
        g_miModGetIsElemDamage   = FindConcreteMethod(clsMod, "get_isElementDamage", 0);
        g_miModSetValue          = FindConcreteMethod(clsMod, "set_value", 1);
        g_miTsGetOwner           = FindConcreteMethod(g_clsTargetSelector, "get_owner", 0);

        ak::op_mods::OnIl2CppReady(g_fpOneRaw);
    }

    // Always resolve DPS meter telemetry metadata BEFORE installing any battle hooks!
    ak::dps_meter::OnIl2CppReady(g_fpOneRaw, g_modValueSize);
    g_metaReady.store(true, std::memory_order_release);

    int active = 0, total = 0;
    // Always install the 6 read-only telemetry hooks (strictly passthrough when !allowTrainer)
    TryHook(g_clsBattleCtrl, "FixedUpdate", 0, (void *)DetourBcFixedUpdate, g_origBcFixedUpdateRaw, active, total);
    TryHook(g_clsBattleCtrl, "Update", 0, (void *)DetourBcUpdate, g_origBcUpdateRaw, active, total);
    TryHook(g_clsBattleCtrl, "_DoFinishGame", 2, (void *)DetourBcDoFinishGame, g_origBcDoFinishRaw, active, total);
    TryHook(g_clsBattleCtrl, "OnUnitBorn", 1, (void *)DetourBcOnUnitBorn, g_origBcOnUnitBornRaw, active, total);
    TryHook(g_clsBattleCtrl, "OnCharacterFinished", 2, (void *)DetourBcOnCharFinished, g_origBcOnCharFinishedRaw, active, total);
    TryHook(clsEntity, "ApplyModifier", 2, (void *)DetourEntApplyMod, g_origEntApplyModRaw, active, total);

    // Install all 43 write/cheat detours ONLY when standalone_mode == 0 && enable_battle_trainer != 0
    if (allowTrainer)
    {
        TryHook(g_clsBattleCtrl, "GetRemainingAvailableCharacterCnt", 1, (void *)DetourBcGetAvailCnt, g_origBcGetAvailCntRaw, active, total);
        TryHook(g_clsBattleCtrl, "set_timeScale", 1, (void *)DetourBcSetTimeScale, g_origBcSetTimeScaleRaw, active, total);
        TryHook(g_clsBattleCtrl, "get_disableDragCard", 0, (void *)DetourBcDisableDrag, g_origBcDisableDragRaw, active, total);
        TryHook(g_clsBattleCtrl, "get_disableDragCardForced", 0, (void *)DetourBcDisableDragForced, g_origBcDisableDragForcedRaw, active, total);

        TryHook(clsCostMgr, "IsCostEnough", 2, (void *)DetourCostIsEnough, g_origCostIsEnoughRaw, active, total);
        TryHook(clsCard, "get_cost", 0, (void *)DetourCardGetCost, g_origCardGetCostRaw, active, total);
        TryHook(clsToken, "get_cost", 0, (void *)DetourTokGetCost, g_origTokGetCostRaw, active, total);
        TryHook(clsCard, "get_dontOccupyDeployCnt", 0, (void *)DetourCardDontOccupy, g_origCardDontOccupyRaw, active, total);
        TryHook(clsCard, "get_dontOccupyMaxDeployCnt", 0, (void *)DetourCardDontOccupyMax, g_origCardDontOccupyMaxRaw, active, total);
        TryHook(clsCard, "get_respawnRemainingTime", 0, (void *)DetourCardRespawnRem, g_origCardRespawnRemRaw, active, total);
        TryHook(clsCard, "get_respawnValid", 0, (void *)DetourCardRespawnValid, g_origCardRespawnValidRaw, active, total);
        TryHook(clsCard, "get_state", 0, (void *)DetourCardGetState, g_origCardGetStateRaw, active, total);
        TryHook(clsCard, "get_isAvailable", 0, (void *)DetourCardIsAvail, g_origCardIsAvailRaw, active, total);
        TryHook(clsCard, "get_isMaxDeployed", 0, (void *)DetourCardIsMaxDeployed, g_origCardIsMaxDeployedRaw, active, total);
        TryHook(clsCard, "get_remainingCnt", 0, (void *)DetourCardRemCnt, g_origCardRemCntRaw, active, total);

        TryHook(clsToken, "get_isMaxDeployed", 0, (void *)DetourTokIsMaxDeployed, g_origTokIsMaxDeployedRaw, active, total);
        TryHook(clsToken, "get_readyToSpawn", 0, (void *)DetourTokReadyToSpawn, g_origTokReadyToSpawnRaw, active, total);
        TryHook(clsToken, "get_cardPolicy", 0, (void *)DetourTokCardPolicy, g_origTokCardPolicyRaw, active, total);

        TryHook(clsTile, "get_buildableType", 0, (void *)DetourTileBuildableType, g_origTileBuildableTypeRaw, active, total);
        TryHook(clsTile, "CheckBuildable", 2, (void *)DetourTileCheckBuild, g_origTileCheckBuildRaw, active, total);
        TryHook(clsTile, "CheckExtraBuildable", 1, (void *)DetourTileCheckExtra, g_origTileCheckExtraRaw, active, total);

        TryHook(clsEntity, "get_sp", 0, (void *)DetourEntGetSp, g_origEntGetSpRaw, active, total);
        TryHook(clsBasicSk, "get_spEnough", 0, (void *)DetourSkillSpEnough, g_origSkillSpEnoughRaw, active, total);
        TryHook(clsBasicSk, "get_canCastWithNoSp", 0, (void *)DetourSkillNoSp, g_origSkillNoSpRaw, active, total);
        TryHook(clsBasicSk, "get_spCostZero", 0, (void *)DetourSkillSpZero, g_origSkillSpZeroRaw, active, total);
        TryHook(clsBasicSk, "get_availableCnt", 0, (void *)DetourSkillAvailCnt, g_origSkillAvailCntRaw, active, total);
        TryHook(clsBasicSk, "get_isUsedUp", 0, (void *)DetourSkillIsUsedUp, g_origSkillIsUsedUpRaw, active, total);
        TryHook(clsBasicSk, "ReduceSp", 1, (void *)DetourSkillReduceSp, g_origSkillReduceSpRaw, active, total);
        TryHook(clsBasicSk, "IsAutoSkillTriggerable", 1, (void *)DetourSkillIsAuto, g_origSkillIsAutoRaw, active, total);

        TryHook(g_clsCharacter, "get_withdrawable", 0, (void *)DetourCharWithdrawable, g_origCharWithdrawableRaw, active, total);
        TryHook(g_clsCharacter, "get_manuallyWithdrawable", 0, (void *)DetourCharManualWithdraw, g_origCharManualWithdrawRaw, active, total);
        TryHook(clsTrap, "get_withdrawable", 0, (void *)DetourTrapWithdrawable, g_origTrapWithdrawableRaw, active, total);

        TryHook(clsLimitSk, "ConsumeEventCount", 2, (void *)DetourLimitConsume, g_origLimitConsumeRaw, active, total);
        TryHook(clsCounter, "get_maxCount", 0, (void *)DetourCounterMaxCnt, g_origCounterMaxCntRaw, active, total);

        TryHook(clsEntity, "get_isHealFree", 0, (void *)DetourEntIsHealFree, g_origEntIsHealFreeRaw, active, total);
        TryHook(clsEntity, "get_canRecoverHp", 0, (void *)DetourEntCanRecoverHp, g_origEntCanRecoverHpRaw, active, total);

        TryHook(g_clsTargetSelector, "get_ignoreHitRange", 0, (void *)DetourTsIgnoreRange, g_origTsIgnoreRangeRaw, active, total);
        TryHook(g_clsTargetSelector, "get_ignoreMapLayer", 0, (void *)DetourTsIgnoreLayer, g_origTsIgnoreLayerRaw, active, total);
        TryHook(g_clsTargetSelector, "get_forceIgnoreCamouflage", 0, (void *)DetourTsIgnoreCamo, g_origTsIgnoreCamoRaw, active, total);
        TryHook(clsAdvSel, "get_targetMotion", 0, (void *)DetourAdvSelTargetMotion, g_origAdvSelTargetMotionRaw, active, total);
        TryHook(clsAdvSel, "get_maxTargetNum", 0, (void *)DetourAdvSelMaxTarget, g_origAdvSelMaxTargetRaw, active, total);
        TryHook(clsBtlUtil, "LimitMaxNumToBlockCnt", 3, (void *)DetourLimitMaxNum, g_origLimitMaxNumRaw, active, total);

        TryHook(clsFog, "MarkNotInView", 1, (void *)DetourFogMarkNotInView, g_origFogMarkNotInViewRaw, active, total);
    }

    std::lock_guard<std::mutex> lk(g_mu);
    g_state.hooks_installed = (active > 0);
    g_state.active_hooks = active;
    g_state.total_hooks = total;
    if (allowTrainer)
    {
        g_state.hook_summary = "M4 IL2CPP hooks " + std::to_string(active) + "/" + std::to_string(total) +
                               " (fpScale=" + std::to_string(g_fpOneRaw) +
                               ", modValSz=" + std::to_string(g_modValueSize) + ")";
        Log("[battle_trainer] %s (Card=%s Token=%s side=%s hpInt=%s onZero=%s)",
            g_state.hook_summary.c_str(),
            clsCard ? "ok" : "miss",
            clsToken ? "ok" : "miss",
            g_miBobjGetSide ? "ok" : "miss",
            g_miEntSetHpInternal ? "ok" : "miss",
            g_miEntOnHpZero ? "ok" : "miss");
    }
    else
    {
        g_state.hook_summary = "Read-only telemetry hooks " + std::to_string(active) + "/" + std::to_string(total) +
                               " (write/cheat hooks disabled; fpScale=" + std::to_string(g_fpOneRaw) +
                               ", modValSz=" + std::to_string(g_modValueSize) + ")";
        Log("[battle_trainer] %s", g_state.hook_summary.c_str());
    }
}

} // namespace

bool Init(const AkConfig *cfg)
{
    const bool standalone   = (cfg && cfg->standalone_mode != 0);
    const bool allowTrainer = (!standalone && cfg && cfg->enable_battle_trainer != 0);

    std::lock_guard<std::mutex> lk(g_mu);
    g_standaloneMode.store(standalone, std::memory_order_release);
    g_trainerAllowed.store(allowTrainer, std::memory_order_release);
    g_state = TrainerState{};
    g_state.enabled        = allowTrainer;
    g_state.enable_hotkeys = allowTrainer;
    g_state.pause_deploy   = allowTrainer;
    g_state.vision         = allowTrainer;
    g_seenUnhandledCmds.clear();
    g_battleCtrl.store(nullptr, std::memory_order_release);
    g_pendingKillAll.store(false, std::memory_order_release);
    g_pendingWinBattle.store(false, std::memory_order_release);
    g_hooksInstalled.store(false, std::memory_order_release);
    {
        std::lock_guard<std::mutex> hlk(g_hotkeyMu);
        std::memset(g_hotkeyDown, 0, sizeof(g_hotkeyDown));
    }
    SyncFastFromStateLocked();

    if (!allowTrainer)
    {
        Log("[battle_trainer] write hooks disabled (standalone=%d, enable_battle_trainer=%d); read-only DPS telemetry stays active",
            standalone ? 1 : 0, cfg ? cfg->enable_battle_trainer : 0);
        return true;
    }

    Log("[battle_trainer] initialized (:8444 two-way sync + M4 IL2CPP battle trainer ready)");
    return true;
}

void OnIl2CppReady()
{
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_state.il2cpp_ready = true;
    }
    if (ir::Ready())
        InstallBattleHooks();
}

bool IsProcessForeground()
{
    HWND fg = GetForegroundWindow();
    if (!fg) return false;
    DWORD fgPid = 0;
    GetWindowThreadProcessId(fg, &fgPid);
    return fgPid == GetCurrentProcessId();
}

void PollBattleHotkeys(bool inBattle, bool enableHotkeys)
{
    if (!g_trainerAllowed.load(std::memory_order_acquire) || !inBattle || !enableHotkeys)
    {
        std::lock_guard<std::mutex> hlk(g_hotkeyMu);
        std::memset(g_hotkeyDown, 0, sizeof(g_hotkeyDown));
        return;
    }

    static const int kKeys[4] = { VK_F7, VK_F8, VK_F9, VK_F10 };
    if (g_wantCaptureKeyboard.load(std::memory_order_relaxed) || !IsProcessForeground())
    {
        std::lock_guard<std::mutex> hlk(g_hotkeyMu);
        for (int i = 0; i < 4; ++i)
            g_hotkeyDown[i] = (GetAsyncKeyState(kKeys[i]) & 0x8000) != 0;
        return;
    }

    bool pressed[4] = {};
    {
        std::lock_guard<std::mutex> hlk(g_hotkeyMu);
        for (int i = 0; i < 4; ++i)
        {
            bool down = (GetAsyncKeyState(kKeys[i]) & 0x8000) != 0;
            pressed[i] = down && !g_hotkeyDown[i];
            g_hotkeyDown[i] = down;
        }
    }

    if (pressed[0]) // VK_F7: toggle trainer enabled
    {
        bool nowEnabled = false;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            g_state.enabled = !g_state.enabled;
            nowEnabled = g_state.enabled;
            SyncFastFromStateLocked();
        }
        Log("[battle_trainer] hotkey F7 -> enabled=%d", nowEnabled ? 1 : 0);
    }

    if (pressed[1]) // VK_F8: cycle speed_mult (1.0 -> 2.0 -> 4.0 -> 1.0)
    {
        float nextSpeed = 1.0f;
        bool allowed = false;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            if (g_state.enabled)
            {
                allowed = true;
                if (g_state.speed_mult < 1.5f)      nextSpeed = 2.0f;
                else if (g_state.speed_mult < 3.0f) nextSpeed = 4.0f;
                else                                nextSpeed = 1.0f;
                g_state.speed_mult = nextSpeed;
                SyncFastFromStateLocked();
            }
        }
        if (allowed)
            Log("[battle_trainer] hotkey F8 -> speed_mult=%.1fx", nextSpeed);
    }

    if (pressed[2]) // VK_F9: queue kill_all_enemies
    {
        bool allowed = false;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            if (g_state.enabled)
            {
                allowed = true;
                g_state.last_error.clear();
                RecordCommandLocked("hotkey-f9", "kill_all_enemies", 0, true);
            }
        }
        if (allowed)
        {
            g_pendingKillAll.store(true, std::memory_order_release);
            Log("[battle_trainer] hotkey F9 -> queued kill_all_enemies");
        }
    }

    if (pressed[3]) // VK_F10: queue win_battle
    {
        bool allowed = false;
        {
            std::lock_guard<std::mutex> lk(g_mu);
            if (g_state.enabled)
            {
                allowed = true;
                g_state.last_error.clear();
                RecordCommandLocked("hotkey-f10", "win_battle", 0, true);
            }
        }
        if (allowed)
        {
            g_pendingWinBattle.store(true, std::memory_order_release);
            Log("[battle_trainer] hotkey F10 -> queued win_battle");
        }
    }
}

void OnGameThread()
{
    bool inBattle = (g_battleCtrl.load(std::memory_order_relaxed) != nullptr);
    bool enableHotkeys = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_state.in_battle = inBattle;
        enableHotkeys = g_state.enable_hotkeys;
    }

    if (!g_trainerAllowed.load(std::memory_order_acquire))
        return;

    PollBattleHotkeys(inBattle, enableHotkeys);

    UserTickCallback cb = nullptr;
    TrainerState snap;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        if (!g_state.enabled || !g_userTickCb)
            return;
        cb = g_userTickCb;
        snap = g_state;
        ++g_state.user_tick_count;
    }
    if (cb)
        cb(snap);
}

void OnWorkerTick()
{
    // Periodic :8444 polling is driven centrally by ak::gm_store::OnWorkerTick().
}

void SetWantCaptureKeyboard(bool want)
{
    g_wantCaptureKeyboard.store(want, std::memory_order_relaxed);
}

int InFlightCount()
{
    return g_inFlightDetours.load(std::memory_order_acquire);
}

void Shutdown()
{
    g_trainerAllowed.store(false, std::memory_order_release);
    g_standaloneMode.store(false, std::memory_order_release);
    g_fast.enabled.store(false, std::memory_order_relaxed);
    g_pendingKillAll.store(false, std::memory_order_release);
    g_pendingWinBattle.store(false, std::memory_order_release);
    g_battleCtrl.store(nullptr, std::memory_order_release);
    g_hooksInstalled.store(false, std::memory_order_release);
    g_metaReady.store(false, std::memory_order_release);
    g_wantCaptureKeyboard.store(false, std::memory_order_relaxed);

    ClearTramp(g_origBcFixedUpdateRaw);
    ClearTramp(g_origBcUpdateRaw);
    ClearTramp(g_origBcDoFinishRaw);
    ClearTramp(g_origBcOnUnitBornRaw);
    ClearTramp(g_origBcOnCharFinishedRaw);
    ClearTramp(g_origBcGetAvailCntRaw);
    ClearTramp(g_origBcSetTimeScaleRaw);
    ClearTramp(g_origBcDisableDragRaw);
    ClearTramp(g_origBcDisableDragForcedRaw);
    ClearTramp(g_origCostIsEnoughRaw);
    ClearTramp(g_origCardGetCostRaw);
    ClearTramp(g_origTokGetCostRaw);
    ClearTramp(g_origCardDontOccupyRaw);
    ClearTramp(g_origCardDontOccupyMaxRaw);
    ClearTramp(g_origCardRespawnRemRaw);
    ClearTramp(g_origCardRespawnValidRaw);
    ClearTramp(g_origCardGetStateRaw);
    ClearTramp(g_origCardIsAvailRaw);
    ClearTramp(g_origCardIsMaxDeployedRaw);
    ClearTramp(g_origCardRemCntRaw);
    ClearTramp(g_origTokIsMaxDeployedRaw);
    ClearTramp(g_origTokReadyToSpawnRaw);
    ClearTramp(g_origTokCardPolicyRaw);
    ClearTramp(g_origTileBuildableTypeRaw);
    ClearTramp(g_origTileCheckBuildRaw);
    ClearTramp(g_origTileCheckExtraRaw);
    ClearTramp(g_origEntGetSpRaw);
    ClearTramp(g_origSkillSpEnoughRaw);
    ClearTramp(g_origSkillNoSpRaw);
    ClearTramp(g_origSkillSpZeroRaw);
    ClearTramp(g_origSkillAvailCntRaw);
    ClearTramp(g_origSkillIsUsedUpRaw);
    ClearTramp(g_origSkillReduceSpRaw);
    ClearTramp(g_origSkillIsAutoRaw);
    ClearTramp(g_origCharWithdrawableRaw);
    ClearTramp(g_origCharManualWithdrawRaw);
    ClearTramp(g_origTrapWithdrawableRaw);
    ClearTramp(g_origLimitConsumeRaw);
    ClearTramp(g_origCounterMaxCntRaw);
    ClearTramp(g_origEntApplyModRaw);
    ClearTramp(g_origEntIsHealFreeRaw);
    ClearTramp(g_origEntCanRecoverHpRaw);
    ClearTramp(g_origTsIgnoreRangeRaw);
    ClearTramp(g_origTsIgnoreLayerRaw);
    ClearTramp(g_origTsIgnoreCamoRaw);
    ClearTramp(g_origAdvSelTargetMotionRaw);
    ClearTramp(g_origAdvSelMaxTargetRaw);
    ClearTramp(g_origLimitMaxNumRaw);
    ClearTramp(g_origFogMarkNotInViewRaw);

    ak::dps_meter::Shutdown();
    ak::op_mods::Shutdown();

    std::lock_guard<std::mutex> lk(g_mu);
    g_state.enabled = false;
    g_state.il2cpp_ready = false;
    g_state.hooks_installed = false;
    g_state.active_hooks = 0;
    g_state.in_battle = false;
    g_state.synced = false;
    g_userTickCb = nullptr;
    g_userCmdCb = nullptr;
    g_seenUnhandledCmds.clear();
    Log("[battle_trainer] shutdown");
}

void RegisterUserTickHook(UserTickCallback cb)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_userTickCb = cb;
    Log("[battle_trainer] user tick hook %s", cb ? "registered" : "cleared");
}

void RegisterUserCommandHook(UserCommandCallback cb)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_userCmdCb = cb;
    Log("[battle_trainer] user command hook %s", cb ? "registered" : "cleared");
}

bool HasUserHooks()
{
    std::lock_guard<std::mutex> lk(g_mu);
    return g_userTickCb != nullptr || g_userCmdCb != nullptr;
}

TrainerState GetState()
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_state.in_battle = (g_battleCtrl.load(std::memory_order_relaxed) != nullptr);
    return g_state;
}

bool IsTrainerAllowed()
{
    return g_trainerAllowed.load(std::memory_order_acquire);
}

void UpdateControls(const TrainerState &desired)
{
    if (!g_trainerAllowed.load(std::memory_order_acquire))
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_state.enabled        = false;
        g_state.enable_hotkeys = false;
        g_state.pause_deploy   = false;
        g_state.vision         = false;
        SyncFastFromStateLocked();
        return;
    }
    std::lock_guard<std::mutex> lk(g_mu);
    g_state.enabled             = desired.enabled;
    g_state.zero_cost           = desired.zero_cost;
    g_state.zero_deploy_cnt     = desired.zero_deploy_cnt;
    g_state.deploy_everywhere   = desired.deploy_everywhere;
    g_state.zero_cooldown       = desired.zero_cooldown;
    g_state.unlimited_token     = desired.unlimited_token;
    g_state.no_sp               = desired.no_sp;
    g_state.withdraw_everything = desired.withdraw_everything;
    g_state.heal_everyone       = desired.heal_everyone;
    g_state.unlimited_ammo      = desired.unlimited_ammo;
    g_state.instant_kill        = desired.instant_kill;
    g_state.god_mode            = desired.god_mode;
    g_state.damage_mult         = std::clamp(desired.damage_mult, 0.1f, 1000.0f);
    g_state.speed_mult          = std::clamp(desired.speed_mult, 0.1f, 20.0f);
    g_state.pause_deploy        = desired.pause_deploy;
    g_state.global_range        = desired.global_range;
    g_state.anti_air            = desired.anti_air;
    g_state.true_aoe            = desired.true_aoe;
    g_state.no_ban_card         = desired.no_ban_card;
    g_state.allow_dup_char      = desired.allow_dup_char;
    g_state.auto_skill          = desired.auto_skill;
    g_state.vision              = desired.vision;
    g_state.enable_hotkeys      = desired.enable_hotkeys;
    SyncFastFromStateLocked();
}

void ResetLocalDefaults()
{
    const bool allowTrainer = g_trainerAllowed.load(std::memory_order_acquire);
    std::lock_guard<std::mutex> lk(g_mu);
    g_state.zero_cost           = false;
    g_state.zero_deploy_cnt     = false;
    g_state.deploy_everywhere   = false;
    g_state.zero_cooldown       = false;
    g_state.unlimited_token     = false;
    g_state.no_sp               = false;
    g_state.withdraw_everything = false;
    g_state.heal_everyone       = false;
    g_state.unlimited_ammo      = false;
    g_state.instant_kill        = false;
    g_state.god_mode            = false;
    g_state.damage_mult         = 1.0f;
    g_state.speed_mult          = 1.0f;
    g_state.pause_deploy        = allowTrainer;
    g_state.global_range        = false;
    g_state.anti_air            = false;
    g_state.true_aoe            = false;
    g_state.no_ban_card         = false;
    g_state.allow_dup_char      = false;
    g_state.auto_skill          = false;
    g_state.vision              = allowTrainer;
    if (!allowTrainer)
    {
        g_state.enabled        = false;
        g_state.enable_hotkeys = false;
    }
    SyncFastFromStateLocked();
    Log("[battle_trainer] toggles reset to %s defaults", allowTrainer ? "server" : "safe read-only");
}

bool TriggerKillAllEnemies()
{
    if (!g_trainerAllowed.load(std::memory_order_acquire))
    {
        Log("[battle_trainer] 'kill_all_enemies' rejected (trainer write hooks disabled)");
        return false;
    }
    bool inBattle = (g_battleCtrl.load(std::memory_order_relaxed) != nullptr);
    if (inBattle)
    {
        g_pendingKillAll.store(true, std::memory_order_release);
        Log("[battle_trainer] local trigger 'kill_all_enemies' queued for next battle tick");
        std::lock_guard<std::mutex> lk(g_mu);
        g_state.last_error.clear();
        RecordCommandLocked("local", "kill_all_enemies", (int64_t)GetTickCount64(), true);
        return true;
    }
    Log("[battle_trainer] local 'kill_all_enemies' ignored (not currently in battle)");
    std::lock_guard<std::mutex> lk(g_mu);
    g_state.last_error = "当前不在战斗中 (kill_all_enemies)";
    RecordCommandLocked("local", "kill_all_enemies", (int64_t)GetTickCount64(), false);
    return false;
}

bool TriggerWinBattle()
{
    if (!g_trainerAllowed.load(std::memory_order_acquire))
    {
        Log("[battle_trainer] 'win_battle' rejected (trainer write hooks disabled)");
        return false;
    }
    bool inBattle = (g_battleCtrl.load(std::memory_order_relaxed) != nullptr);
    if (inBattle)
    {
        g_pendingWinBattle.store(true, std::memory_order_release);
        Log("[battle_trainer] local trigger 'win_battle' queued for next battle tick");
        std::lock_guard<std::mutex> lk(g_mu);
        g_state.last_error.clear();
        RecordCommandLocked("local", "win_battle", (int64_t)GetTickCount64(), true);
        return true;
    }
    Log("[battle_trainer] local 'win_battle' ignored (not currently in battle)");
    std::lock_guard<std::mutex> lk(g_mu);
    g_state.last_error = "当前不在战斗中 (win_battle)";
    RecordCommandLocked("local", "win_battle", (int64_t)GetTickCount64(), false);
    return false;
}

ak::json::Value ToAdminJsonValue()
{
    std::lock_guard<std::mutex> lk(g_mu);
    ak::json::Value obj = ak::json::Value::MakeObject();
    obj["zero_cost"]           = g_state.zero_cost;
    obj["zero_deploy_cnt"]     = g_state.zero_deploy_cnt;
    obj["deploy_everywhere"]   = g_state.deploy_everywhere;
    obj["zero_cooldown"]       = g_state.zero_cooldown;
    obj["unlimited_token"]     = g_state.unlimited_token;
    obj["no_sp"]               = g_state.no_sp;
    obj["withdraw_everything"] = g_state.withdraw_everything;
    obj["heal_everyone"]       = g_state.heal_everyone;
    obj["unlimited_ammo"]      = g_state.unlimited_ammo;
    obj["instant_kill"]        = g_state.instant_kill;
    obj["god_mode"]            = g_state.god_mode;
    obj["damage_mult"]         = (double)g_state.damage_mult;
    obj["speed_mult"]          = (double)g_state.speed_mult;
    obj["pause_deploy"]        = g_state.pause_deploy;
    obj["global_range"]        = g_state.global_range;
    obj["anti_air"]            = g_state.anti_air;
    obj["true_aoe"]            = g_state.true_aoe;
    obj["no_ban_card"]         = g_state.no_ban_card;
    obj["allow_dup_char"]      = g_state.allow_dup_char;
    obj["auto_skill"]          = g_state.auto_skill;
    obj["vision"]              = g_state.vision;
    return obj;
}

std::string ToAdminJson()
{
    return ak::json::Dump(ToAdminJsonValue());
}

bool ApplyAdminJsonValue(const ak::json::Value &root)
{
    if (!root.IsObject() || !g_trainerAllowed.load(std::memory_order_acquire))
        return false;

    std::lock_guard<std::mutex> lk(g_mu);
    if (root.Has("revision"))            g_state.revision            = root.GetInt("revision", g_state.revision);
    if (root.Has("zero_cost"))           g_state.zero_cost           = root.GetBool("zero_cost", g_state.zero_cost);
    if (root.Has("zero_deploy_cnt"))     g_state.zero_deploy_cnt     = root.GetBool("zero_deploy_cnt", g_state.zero_deploy_cnt);
    if (root.Has("deploy_everywhere"))   g_state.deploy_everywhere   = root.GetBool("deploy_everywhere", g_state.deploy_everywhere);
    if (root.Has("zero_cooldown"))       g_state.zero_cooldown       = root.GetBool("zero_cooldown", g_state.zero_cooldown);
    if (root.Has("unlimited_token"))     g_state.unlimited_token     = root.GetBool("unlimited_token", g_state.unlimited_token);
    if (root.Has("no_sp"))               g_state.no_sp               = root.GetBool("no_sp", g_state.no_sp);
    if (root.Has("withdraw_everything")) g_state.withdraw_everything = root.GetBool("withdraw_everything", g_state.withdraw_everything);
    if (root.Has("heal_everyone"))       g_state.heal_everyone       = root.GetBool("heal_everyone", g_state.heal_everyone);
    if (root.Has("unlimited_ammo"))      g_state.unlimited_ammo      = root.GetBool("unlimited_ammo", g_state.unlimited_ammo);
    if (root.Has("instant_kill"))        g_state.instant_kill        = root.GetBool("instant_kill", g_state.instant_kill);
    if (root.Has("god_mode"))            g_state.god_mode            = root.GetBool("god_mode", g_state.god_mode);
    if (root.Has("damage_mult"))         g_state.damage_mult         = std::clamp(root.GetFloat("damage_mult", g_state.damage_mult), 0.1f, 1000.0f);
    if (root.Has("speed_mult"))          g_state.speed_mult          = std::clamp(root.GetFloat("speed_mult", g_state.speed_mult), 0.1f, 20.0f);
    if (root.Has("pause_deploy"))        g_state.pause_deploy        = root.GetBool("pause_deploy", g_state.pause_deploy);
    if (root.Has("global_range"))        g_state.global_range        = root.GetBool("global_range", g_state.global_range);
    if (root.Has("anti_air"))            g_state.anti_air            = root.GetBool("anti_air", g_state.anti_air);
    if (root.Has("true_aoe"))            g_state.true_aoe            = root.GetBool("true_aoe", g_state.true_aoe);
    if (root.Has("no_ban_card"))         g_state.no_ban_card         = root.GetBool("no_ban_card", g_state.no_ban_card);
    if (root.Has("allow_dup_char"))      g_state.allow_dup_char      = root.GetBool("allow_dup_char", g_state.allow_dup_char);
    if (root.Has("auto_skill"))          g_state.auto_skill          = root.GetBool("auto_skill", g_state.auto_skill);
    if (root.Has("vision"))              g_state.vision              = root.GetBool("vision", g_state.vision);

    if (const auto *pending = root.GetArray("pending_commands"))
        g_state.pending_count = (int32_t)pending->size();
    else
        g_state.pending_count = 0;

    g_state.synced = true;
    g_state.last_error.clear();
    SyncFastFromStateLocked();
    return true;
}

bool ApplyAdminJson(const std::string &jsonStr)
{
    ak::json::Value root;
    if (!ak::json::Parse(jsonStr, root))
        return false;
    return ApplyAdminJsonValue(root);
}

bool HandlePendingCommand(const std::string &id, const std::string &command,
                          int64_t ts, const ak::json::Value &payload)
{
    if (command == "reload_illusts")
    {
        Log("[battle_trainer] executing built-in command 'reload_illusts' (id=%s)", id.c_str());
        ak::illust_fallback::ReloadConfigAndClearCache();
        std::lock_guard<std::mutex> lk(g_mu);
        RecordCommandLocked(id, command, ts, true);
        return true;
    }

    if (!g_trainerAllowed.load(std::memory_order_acquire))
    {
        Log("[battle_trainer] rejecting command '%s' (trainer write hooks disabled)", command.c_str());
        return false;
    }

    if (command == "kill_all_enemies")
    {
        bool inBattle = (g_battleCtrl.load(std::memory_order_relaxed) != nullptr);
        if (inBattle)
        {
            g_pendingKillAll.store(true, std::memory_order_release);
            Log("[battle_trainer] queued 'kill_all_enemies' for next battle tick (id=%s)", id.c_str());
        }
        else
        {
            Log("[battle_trainer] 'kill_all_enemies' acked (not currently in battle, id=%s)", id.c_str());
        }
        std::lock_guard<std::mutex> lk(g_mu);
        if (!inBattle) g_state.last_error = "当前不在战斗中 (kill_all_enemies)";
        else g_state.last_error.clear();
        RecordCommandLocked(id, command, ts, true);
        return true;
    }

    if (command == "win_battle")
    {
        bool inBattle = (g_battleCtrl.load(std::memory_order_relaxed) != nullptr);
        if (inBattle)
        {
            g_pendingWinBattle.store(true, std::memory_order_release);
            Log("[battle_trainer] queued 'win_battle' for next battle tick (id=%s)", id.c_str());
        }
        else
        {
            Log("[battle_trainer] 'win_battle' acked (not currently in battle, id=%s)", id.c_str());
        }
        std::lock_guard<std::mutex> lk(g_mu);
        if (!inBattle) g_state.last_error = "当前不在战斗中 (win_battle)";
        else g_state.last_error.clear();
        RecordCommandLocked(id, command, ts, true);
        return true;
    }

    UserCommandCallback cb = nullptr;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        cb = g_userCmdCb;
    }

    if (cb)
    {
        bool ok = cb(command, payload);
        if (ok)
        {
            Log("[battle_trainer] user hook handled command '%s' (id=%s)", command.c_str(), id.c_str());
            std::lock_guard<std::mutex> lk(g_mu);
            RecordCommandLocked(id, command, ts, true);
            return true;
        }
    }

    std::lock_guard<std::mutex> lk(g_mu);
    if (g_seenUnhandledCmds.insert(id).second)
    {
        Log("[battle_trainer] pending command '%s' (id=%s) awaiting local user hook",
            command.c_str(), id.c_str());
        RecordCommandLocked(id, command, ts, false);
    }
    return false;
}

} // namespace ak::battle_trainer
