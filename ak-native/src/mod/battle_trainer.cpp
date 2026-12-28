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
#include <unordered_set>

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
    std::atomic<bool>  pause_deploy{true};
    std::atomic<bool>  global_range{false};
    std::atomic<bool>  anti_air{false};
    std::atomic<bool>  true_aoe{false};
    std::atomic<bool>  no_ban_card{false};
    std::atomic<bool>  allow_dup_char{false};
    std::atomic<bool>  auto_skill{false};
    std::atomic<bool>  vision{true};
};

std::mutex                      g_mu;
TrainerState                    g_state;
FastFlags                       g_fast;
UserTickCallback                g_userTickCb = nullptr;
UserCommandCallback             g_userCmdCb = nullptr;
std::unordered_set<std::string> g_seenUnhandledCmds;

// Battle runtime state (Unity main thread)
std::atomic<Il2CppObject *> g_battleCtrl{nullptr};
std::atomic<bool>           g_pendingKillAll{false};
std::atomic<bool>           g_pendingWinBattle{false};
std::atomic<bool>           g_hooksInstalled{false};
std::atomic<bool>           g_wantCaptureKeyboard{false};
std::atomic<int>            g_inFlightDetours{0};
int32_t                     g_fixedTickCounter = 0;
bool                        g_hotkeyDown[4] = { false, false, false, false };

struct DetourScope {
    std::atomic<int> &cnt;
    explicit DetourScope(std::atomic<int> &c) : cnt(c) { cnt.fetch_add(1, std::memory_order_acq_rel); }
    ~DetourScope() { cnt.fetch_sub(1, std::memory_order_acq_rel); }
};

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
MethodInfo *g_miUmGetCharacters = nullptr;
MethodInfo *g_miEntGetIsAlive = nullptr;
MethodInfo *g_miEntSetHpDirectly = nullptr;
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
using BcDoFinishGameFn    = void (*)(Il2CppObject *self, uintptr_t a1, uintptr_t a2, const MethodInfo *method);
using BcOnUnitBornFn      = void (*)(Il2CppObject *self, Il2CppObject *unit, const MethodInfo *method);
using BcGetAvailCntFn     = int32_t (*)(Il2CppObject *self, uintptr_t side, const MethodInfo *method);
using BcSetTimeScaleFn    = void (*)(Il2CppObject *self, float scale, const MethodInfo *method);
using BcBool0Fn           = bool (*)(Il2CppObject *self, const MethodInfo *method);
using CostIsEnoughFn      = bool (*)(Il2CppObject *self, uintptr_t side, uintptr_t cost, const MethodInfo *method);
using CardGetIntFn        = int32_t (*)(Il2CppObject *self, const MethodInfo *method);
using CardGetBoolFn       = bool (*)(Il2CppObject *self, const MethodInfo *method);
using CardGetFpFn         = int64_t (*)(Il2CppObject *self, const MethodInfo *method);
using TileCheck2Fn        = bool (*)(Il2CppObject *self, uintptr_t a1, uintptr_t a2, const MethodInfo *method);
using TileCheck1Fn        = bool (*)(Il2CppObject *self, uintptr_t a1, const MethodInfo *method);
using SkillReduceSpFn     = void (*)(Il2CppObject *self, uintptr_t delta, const MethodInfo *method);
using SkillIsAutoFn       = bool (*)(Il2CppObject *self, uintptr_t a1, const MethodInfo *method);
using LimitConsumeFn      = void (*)(Il2CppObject *self, uintptr_t a1, uintptr_t a2, const MethodInfo *method);
using EntApplyModFn       = void (*)(Il2CppObject *self, Il2CppObject *mod, uintptr_t a2, const MethodInfo *method);
using FogMarkNotInViewFn  = void (*)(Il2CppObject *self, uintptr_t a1, const MethodInfo *method);

std::atomic<BcFixedUpdateFn>    g_origBcFixedUpdate{nullptr};
std::atomic<BcDoFinishGameFn>   g_origBcDoFinish{nullptr};
std::atomic<BcOnUnitBornFn>     g_origBcOnUnitBorn{nullptr};
std::atomic<BcGetAvailCntFn>    g_origBcGetAvailCnt{nullptr};
std::atomic<BcSetTimeScaleFn>   g_origBcSetTimeScale{nullptr};
std::atomic<BcBool0Fn>          g_origBcDisableDrag{nullptr};
std::atomic<BcBool0Fn>          g_origBcDisableDragForced{nullptr};
std::atomic<CostIsEnoughFn>     g_origCostIsEnough{nullptr};
std::atomic<CardGetIntFn>       g_origCardGetCost{nullptr};
std::atomic<CardGetBoolFn>      g_origCardDontOccupy{nullptr};
std::atomic<CardGetBoolFn>      g_origCardDontOccupyMax{nullptr};
std::atomic<CardGetFpFn>        g_origCardRespawnRem{nullptr};
std::atomic<CardGetBoolFn>      g_origCardRespawnValid{nullptr};
std::atomic<CardGetBoolFn>      g_origCardIsAvail{nullptr};
std::atomic<CardGetBoolFn>      g_origCardIsMaxDeployed{nullptr};
std::atomic<CardGetBoolFn>      g_origTokIsMaxDeployed{nullptr};
std::atomic<CardGetIntFn>       g_origTokMaxDeploy{nullptr};
std::atomic<CardGetIntFn>       g_origTokMaxStack{nullptr};
std::atomic<TileCheck2Fn>       g_origTileCheckBuild{nullptr};
std::atomic<TileCheck1Fn>       g_origTileCheckExtra{nullptr};
std::atomic<BcBool0Fn>          g_origSkillSpEnough{nullptr};
std::atomic<BcBool0Fn>          g_origSkillNoSp{nullptr};
std::atomic<BcBool0Fn>          g_origSkillSpZero{nullptr};
std::atomic<SkillReduceSpFn>    g_origSkillReduceSp{nullptr};
std::atomic<SkillIsAutoFn>      g_origSkillIsAuto{nullptr};
std::atomic<BcBool0Fn>          g_origCharWithdrawable{nullptr};
std::atomic<BcBool0Fn>          g_origCharManualWithdraw{nullptr};
std::atomic<LimitConsumeFn>     g_origLimitConsume{nullptr};
std::atomic<EntApplyModFn>      g_origEntApplyMod{nullptr};
std::atomic<BcBool0Fn>          g_origEntIsHealFree{nullptr};
std::atomic<BcBool0Fn>          g_origEntCanRecoverHp{nullptr};
std::atomic<BcBool0Fn>          g_origTsIgnoreRange{nullptr};
std::atomic<BcBool0Fn>          g_origTsIgnoreLayer{nullptr};
std::atomic<BcBool0Fn>          g_origTsIgnoreCamo{nullptr};
std::atomic<FogMarkNotInViewFn> g_origFogMarkNotInView{nullptr};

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

bool IsTargetSelectorPlayerOwned(Il2CppObject *ts)
{
    if (!ts || !g_miTsGetOwner || !g_clsCharacter)
        return false;
    Il2CppObject *owner = InvokeChecked(g_miTsGetOwner, ts, nullptr);
    return IsInstanceOf(owner, g_clsCharacter);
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

// Helper to iterate C# List<T> via reflection (get_Count / get_Item)
void ForEachListItem(Il2CppObject *listObj, void (*cb)(Il2CppObject *item))
{
    if (!listObj || !cb || !ir::Api().il2cpp_object_get_class)
        return;
    Il2CppClass *listCls = ir::Api().il2cpp_object_get_class(listObj);
    if (!listCls) return;
    MethodInfo *miCount = FindConcreteMethod(listCls, "get_Count", 0);
    MethodInfo *miItem = FindConcreteMethod(listCls, "get_Item", 1);
    if (!miCount || !miItem) return;

    int32_t count = UnboxInt32(InvokeChecked(miCount, listObj, nullptr), 0);
    // Snapshot backward so removing/finishing units during iteration stays safe
    for (int32_t i = count - 1; i >= 0; --i)
    {
        int32_t idx = i;
        void *params[1] = { &idx };
        Il2CppObject *item = InvokeChecked(miItem, listObj, params);
        if (item) cb(item);
    }
}

void KillEnemyItem(Il2CppObject *enemyObj)
{
    if (!enemyObj || !g_miEntGetIsAlive) return;
    if (!UnboxBool(InvokeChecked(g_miEntGetIsAlive, enemyObj, nullptr), false))
        return;
    if (g_miEntSetHpDirectly)
    {
        int64_t zeroFp = 0;
        void *p[1] = { &zeroFp };
        InvokeChecked(g_miEntSetHpDirectly, enemyObj, p);
    }
    if (g_miEntFinishMe)
    {
        int32_t reason = 1; // KILLED
        void *p[1] = { &reason };
        InvokeChecked(g_miEntFinishMe, enemyObj, p);
    }
}

void TriggerCharSkillItem(Il2CppObject *charObj)
{
    if (!charObj || !g_miCharGetSkill || !g_miCharTriggerAutoSkill)
        return;
    if (g_miEntGetIsAlive && !UnboxBool(InvokeChecked(g_miEntGetIsAlive, charObj, nullptr), false))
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

    if (g_pendingKillAll.exchange(false, std::memory_order_acq_rel))
    {
        if (g_miBcGetUnitMgr && g_miUmGetEnemies)
        {
            Il2CppObject *um = InvokeChecked(g_miBcGetUnitMgr, bc, nullptr);
            if (um)
            {
                Il2CppObject *enemies = InvokeChecked(g_miUmGetEnemies, um, nullptr);
                ForEachListItem(enemies, KillEnemyItem);
                Log("[battle_trainer] kill_all_enemies executed");
            }
        }
    }

    if (g_pendingWinBattle.exchange(false, std::memory_order_acq_rel))
    {
        if (g_miBcMarkAlwaysWin)
        {
            uint8_t yes = 1;
            void *p[1] = { &yes };
            InvokeChecked(g_miBcMarkAlwaysWin, bc, p);
        }
        if (g_miBcFinishGame)
        {
            uint8_t win = 1;
            int32_t z1 = 0, z2 = 0;
            void *p[3] = { &win, &z1, &z2 };
            InvokeChecked(g_miBcFinishGame, bc, p);
            Log("[battle_trainer] win_battle executed");
        }
    }
}

// ============================================================================
//  IL2CPP Detour Handlers (Unity x64 ABI with trailing const MethodInfo*)
// ============================================================================

void DetourBcFixedUpdate(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    BcFixedUpdateFn orig = g_origBcFixedUpdate.load(std::memory_order_acquire);
    bool isFinished = false;
    if (self && g_miBcGetIsFinished)
        isFinished = UnboxBool(InvokeChecked(g_miBcGetIsFinished, self, nullptr), false);

    if (isFinished)
    {
        if (g_battleCtrl.load(std::memory_order_relaxed) == self)
        {
            ak::dps_meter::OnBattleEnd(false);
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
    if (g_fast.enabled.load(std::memory_order_relaxed) && self)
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
                    ForEachListItem(chars, TriggerCharSkillItem);
                }
            }
        }
    }
    if (orig) orig(self, method);
}

void DetourBcDoFinishGame(Il2CppObject *self, uintptr_t a1, uintptr_t a2, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_battleCtrl.load(std::memory_order_relaxed) == self)
    {
        ak::dps_meter::OnBattleEnd(true);
        ak::op_mods::OnBattleEnd();
        g_battleCtrl.store(nullptr, std::memory_order_release);
        g_pendingKillAll.store(false, std::memory_order_release);
        g_pendingWinBattle.store(false, std::memory_order_release);
    }
    if (auto orig = g_origBcDoFinish.load(std::memory_order_acquire))
        orig(self, a1, a2, method);
}

void DetourBcOnUnitBorn(Il2CppObject *self, Il2CppObject *unit, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (auto orig = g_origBcOnUnitBorn.load(std::memory_order_acquire))
        orig(self, unit, method);
    ak::op_mods::OnUnitBorn(unit);
}

int32_t DetourBcGetAvailCnt(Il2CppObject *self, uintptr_t side, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_deploy_cnt.load(std::memory_order_relaxed))
        return 99;
    auto orig = g_origBcGetAvailCnt.load(std::memory_order_acquire);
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
    if (auto orig = g_origBcSetTimeScale.load(std::memory_order_acquire))
        orig(self, scale, method);
}

bool DetourBcDisableDrag(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.pause_deploy.load(std::memory_order_relaxed))
        return false;
    auto orig = g_origBcDisableDrag.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

bool DetourBcDisableDragForced(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.pause_deploy.load(std::memory_order_relaxed))
        return false;
    auto orig = g_origBcDisableDragForced.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

bool DetourCostIsEnough(Il2CppObject *self, uintptr_t side, uintptr_t cost, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_cost.load(std::memory_order_relaxed))
        return true;
    auto orig = g_origCostIsEnough.load(std::memory_order_acquire);
    return orig ? orig(self, side, cost, method) : false;
}

int32_t DetourCardGetCost(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_cost.load(std::memory_order_relaxed))
        return 0;
    auto orig = g_origCardGetCost.load(std::memory_order_acquire);
    return orig ? ak::op_mods::AdjustCardCost(self, orig(self, method)) : 0;
}

bool DetourCardDontOccupy(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_deploy_cnt.load(std::memory_order_relaxed))
        return true;
    auto orig = g_origCardDontOccupy.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

bool DetourCardDontOccupyMax(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_deploy_cnt.load(std::memory_order_relaxed))
        return true;
    auto orig = g_origCardDontOccupyMax.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

int64_t DetourCardRespawnRem(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_cooldown.load(std::memory_order_relaxed))
        return 0;
    auto orig = g_origCardRespawnRem.load(std::memory_order_acquire);
    return orig ? orig(self, method) : 0;
}

bool DetourCardRespawnValid(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.zero_cooldown.load(std::memory_order_relaxed))
        return true;
    auto orig = g_origCardRespawnValid.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

bool DetourCardIsAvail(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.no_ban_card.load(std::memory_order_relaxed))
        return true;
    auto orig = g_origCardIsAvail.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

bool DetourCardIsMaxDeployed(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.allow_dup_char.load(std::memory_order_relaxed))
        return false;
    auto orig = g_origCardIsMaxDeployed.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

bool DetourTokIsMaxDeployed(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.unlimited_token.load(std::memory_order_relaxed))
        return false;
    auto orig = g_origTokIsMaxDeployed.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

int32_t DetourTokMaxDeploy(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.unlimited_token.load(std::memory_order_relaxed))
        return 99;
    auto orig = g_origTokMaxDeploy.load(std::memory_order_acquire);
    return orig ? orig(self, method) : 0;
}

int32_t DetourTokMaxStack(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.unlimited_token.load(std::memory_order_relaxed))
        return 99;
    auto orig = g_origTokMaxStack.load(std::memory_order_acquire);
    return orig ? orig(self, method) : 0;
}

bool DetourTileCheckBuild(Il2CppObject *self, uintptr_t a1, uintptr_t a2, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.deploy_everywhere.load(std::memory_order_relaxed))
        return true;
    auto orig = g_origTileCheckBuild.load(std::memory_order_acquire);
    return orig ? orig(self, a1, a2, method) : false;
}

bool DetourTileCheckExtra(Il2CppObject *self, uintptr_t a1, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.deploy_everywhere.load(std::memory_order_relaxed))
        return true;
    auto orig = g_origTileCheckExtra.load(std::memory_order_acquire);
    return orig ? orig(self, a1, method) : false;
}

bool DetourSkillSpEnough(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.no_sp.load(std::memory_order_relaxed))
        return true;
    auto orig = g_origSkillSpEnough.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

bool DetourSkillNoSp(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.no_sp.load(std::memory_order_relaxed))
        return true;
    auto orig = g_origSkillNoSp.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

bool DetourSkillSpZero(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.no_sp.load(std::memory_order_relaxed))
        return true;
    auto orig = g_origSkillSpZero.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

void DetourSkillReduceSp(Il2CppObject *self, uintptr_t delta, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.no_sp.load(std::memory_order_relaxed))
        return;
    if (auto orig = g_origSkillReduceSp.load(std::memory_order_acquire))
        orig(self, delta, method);
}

bool DetourSkillIsAuto(Il2CppObject *self, uintptr_t a1, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.auto_skill.load(std::memory_order_relaxed))
        return true;
    auto orig = g_origSkillIsAuto.load(std::memory_order_acquire);
    return orig ? orig(self, a1, method) : false;
}

bool DetourCharWithdrawable(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.withdraw_everything.load(std::memory_order_relaxed))
        return true;
    auto orig = g_origCharWithdrawable.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

bool DetourCharManualWithdraw(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.withdraw_everything.load(std::memory_order_relaxed))
        return true;
    auto orig = g_origCharManualWithdraw.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

void DetourLimitConsume(Il2CppObject *self, uintptr_t a1, uintptr_t a2, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.unlimited_ammo.load(std::memory_order_relaxed))
        return;
    if (auto orig = g_origLimitConsume.load(std::memory_order_acquire))
        orig(self, a1, a2, method);
}

void DetourEntApplyMod(Il2CppObject *self, Il2CppObject *mod, uintptr_t a2, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && self && mod &&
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
                if (god && IsInstanceOf(self, g_clsCharacter))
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
                    return;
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
    if (auto orig = g_origEntApplyMod.load(std::memory_order_acquire))
        orig(self, mod, a2, method);
    ak::dps_meter::OnModifierApplied(self, mod);
}

bool DetourEntIsHealFree(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.heal_everyone.load(std::memory_order_relaxed))
        return false;
    auto orig = g_origEntIsHealFree.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

bool DetourEntCanRecoverHp(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.heal_everyone.load(std::memory_order_relaxed))
        return true;
    auto orig = g_origEntCanRecoverHp.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

bool DetourTsIgnoreRange(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.global_range.load(std::memory_order_relaxed) &&
        IsTargetSelectorPlayerOwned(self))
        return true;
    auto orig = g_origTsIgnoreRange.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

bool DetourTsIgnoreLayer(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.anti_air.load(std::memory_order_relaxed) &&
        IsTargetSelectorPlayerOwned(self))
        return true;
    auto orig = g_origTsIgnoreLayer.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

bool DetourTsIgnoreCamo(Il2CppObject *self, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.vision.load(std::memory_order_relaxed) &&
        IsTargetSelectorPlayerOwned(self))
        return true;
    auto orig = g_origTsIgnoreCamo.load(std::memory_order_acquire);
    return orig ? orig(self, method) : false;
}

void DetourFogMarkNotInView(Il2CppObject *self, uintptr_t a1, const MethodInfo *method)
{
    DetourScope scope(g_inFlightDetours);
    if (g_fast.enabled.load(std::memory_order_relaxed) && g_fast.vision.load(std::memory_order_relaxed))
        return;
    if (auto orig = g_origFogMarkNotInView.load(std::memory_order_acquire))
        orig(self, a1, method);
}

template <typename Fn>
bool TryHook(Il2CppClass *cls, const char *methodName, int argc, void *detourFn,
             std::atomic<Fn> &outOrig, int &active, int &total)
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
    void *tramp = ih::Detour(addr, detourFn);
    if (!tramp)
    {
        Log("[battle_trainer] skip %s::%s(%d) (detour failed @ %p)",
            ir::Api().il2cpp_class_get_name ? ir::Api().il2cpp_class_get_name(cls) : "?",
            methodName, argc, addr);
        return false;
    }
    outOrig.store((Fn)tramp, std::memory_order_release);
    ++active;
    return true;
}

void InstallBattleHooks()
{
    if (g_hooksInstalled.exchange(true))
        return;

    g_clsBattleCtrl     = ir::FindClass("Torappu.Battle.BattleController");
    g_clsCharacter      = ir::FindClass("Torappu.Battle.Character");
    g_clsEnemy          = ir::FindClass("Torappu.Battle.Enemy");
    g_clsTargetSelector = ir::FindClass("Torappu.Battle.TargetSelector");

    Il2CppClass *clsCostMgr  = ir::FindClass("Torappu.Battle.BattleCostManager");
    Il2CppClass *clsDeck     = ir::FindClass("Torappu.Battle.Deck");
    Il2CppClass *clsCard     = FindNestedClass(clsDeck, "Card");
    Il2CppClass *clsToken    = FindNestedClass(clsDeck, "TokenCard");
    Il2CppClass *clsTile     = ir::FindClass("Torappu.Battle.Tile");
    Il2CppClass *clsBasicSk  = ir::FindClass("Torappu.Battle.BasicSkill");
    Il2CppClass *clsLimitSk  = ir::FindClass("Torappu.Battle.CastSkillWithLimitTimes");
    Il2CppClass *clsEntity   = ir::FindClass("Torappu.Battle.Entity");
    Il2CppClass *clsUnitMgr  = ir::FindClass("Torappu.Battle.UnitManager");
    Il2CppClass *clsMod      = ir::FindClass("Torappu.Battle.Modifier");
    Il2CppClass *clsFog      = ir::FindClass("Torappu.Battle.ViewRangeFogManager");
    Il2CppClass *clsFp       = ir::FindClass("Torappu.FP");

    // Verify FP Q32.32 scale dynamically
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

    // Resolve reflection helper methods (no hardcoded offsets!)
    g_miBcGetUnitMgr         = FindConcreteMethod(g_clsBattleCtrl, "get_unitManager", 0);
    g_miBcGetIsPaused        = FindConcreteMethod(g_clsBattleCtrl, "get_isPaused", 0);
    g_miBcGetIsFinished      = FindConcreteMethod(g_clsBattleCtrl, "get_isFinished", 0);
    g_miBcMarkAlwaysWin      = FindConcreteMethod(g_clsBattleCtrl, "MarkAlwaysWinWhenFinish", 1);
    g_miBcFinishGame         = FindConcreteMethod(g_clsBattleCtrl, "FinishGame", 3);
    g_miBcSetTimeScale       = FindConcreteMethod(g_clsBattleCtrl, "set_timeScale", 1);
    g_miUmGetEnemies         = FindConcreteMethod(clsUnitMgr, "get_enemies", 0);
    g_miUmGetCharacters      = FindConcreteMethod(clsUnitMgr, "get_characters", 0);
    g_miEntGetIsAlive        = FindConcreteMethod(clsEntity, "get_isAlive", 0);
    g_miEntSetHpDirectly     = FindConcreteMethod(clsEntity, "SetHpDirectly", 1);
    g_miEntFinishMe          = FindConcreteMethod(clsEntity, "FinishMe", 1);
    g_miCharGetSkill         = FindConcreteMethod(g_clsCharacter, "get_skill", 0);
    g_miCharIsInSkill        = FindConcreteMethod(g_clsCharacter, "get_isInSkillState", 0);
    g_miCharTriggerAutoSkill = FindConcreteMethod(g_clsCharacter, "TriggerAutoSkill", 0);
    g_miSkillGetSpEnough     = FindConcreteMethod(clsBasicSk, "get_spEnough", 0);
    g_miModGetIsDamage       = FindConcreteMethod(clsMod, "get_isDamage", 0);
    g_miModGetIsElemDamage   = FindConcreteMethod(clsMod, "get_isElementDamage", 0);
    g_miModGetValue          = FindConcreteMethod(clsMod, "get_value", 0);
    g_miModSetValue          = FindConcreteMethod(clsMod, "set_value", 1);
    g_miTsGetOwner           = FindConcreteMethod(g_clsTargetSelector, "get_owner", 0);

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

    int active = 0, total = 0;
    TryHook(g_clsBattleCtrl, "FixedUpdate", 0, (void *)DetourBcFixedUpdate, g_origBcFixedUpdate, active, total);
    TryHook(g_clsBattleCtrl, "_DoFinishGame", 2, (void *)DetourBcDoFinishGame, g_origBcDoFinish, active, total);
    TryHook(g_clsBattleCtrl, "OnUnitBorn", 1, (void *)DetourBcOnUnitBorn, g_origBcOnUnitBorn, active, total);
    TryHook(g_clsBattleCtrl, "GetRemainingAvailableCharacterCnt", 1, (void *)DetourBcGetAvailCnt, g_origBcGetAvailCnt, active, total);
    TryHook(g_clsBattleCtrl, "set_timeScale", 1, (void *)DetourBcSetTimeScale, g_origBcSetTimeScale, active, total);
    TryHook(g_clsBattleCtrl, "get_disableDragCard", 0, (void *)DetourBcDisableDrag, g_origBcDisableDrag, active, total);
    TryHook(g_clsBattleCtrl, "get_disableDragCardForced", 0, (void *)DetourBcDisableDragForced, g_origBcDisableDragForced, active, total);

    TryHook(clsCostMgr, "IsCostEnough", 2, (void *)DetourCostIsEnough, g_origCostIsEnough, active, total);
    TryHook(clsCard, "get_cost", 0, (void *)DetourCardGetCost, g_origCardGetCost, active, total);
    TryHook(clsCard, "get_dontOccupyDeployCnt", 0, (void *)DetourCardDontOccupy, g_origCardDontOccupy, active, total);
    TryHook(clsCard, "get_dontOccupyMaxDeployCnt", 0, (void *)DetourCardDontOccupyMax, g_origCardDontOccupyMax, active, total);
    TryHook(clsCard, "get_respawnRemainingTime", 0, (void *)DetourCardRespawnRem, g_origCardRespawnRem, active, total);
    TryHook(clsCard, "get_respawnValid", 0, (void *)DetourCardRespawnValid, g_origCardRespawnValid, active, total);
    TryHook(clsCard, "get_isAvailable", 0, (void *)DetourCardIsAvail, g_origCardIsAvail, active, total);
    TryHook(clsCard, "get_isMaxDeployed", 0, (void *)DetourCardIsMaxDeployed, g_origCardIsMaxDeployed, active, total);

    TryHook(clsToken, "get_isMaxDeployed", 0, (void *)DetourTokIsMaxDeployed, g_origTokIsMaxDeployed, active, total);
    TryHook(clsToken, "get_maxDeployCnt", 0, (void *)DetourTokMaxDeploy, g_origTokMaxDeploy, active, total);
    TryHook(clsToken, "get_maxDeckStackCnt", 0, (void *)DetourTokMaxStack, g_origTokMaxStack, active, total);

    TryHook(clsTile, "CheckBuildable", 2, (void *)DetourTileCheckBuild, g_origTileCheckBuild, active, total);
    TryHook(clsTile, "CheckExtraBuildable", 1, (void *)DetourTileCheckExtra, g_origTileCheckExtra, active, total);

    TryHook(clsBasicSk, "get_spEnough", 0, (void *)DetourSkillSpEnough, g_origSkillSpEnough, active, total);
    TryHook(clsBasicSk, "get_canCastWithNoSp", 0, (void *)DetourSkillNoSp, g_origSkillNoSp, active, total);
    TryHook(clsBasicSk, "get_spCostZero", 0, (void *)DetourSkillSpZero, g_origSkillSpZero, active, total);
    TryHook(clsBasicSk, "ReduceSp", 1, (void *)DetourSkillReduceSp, g_origSkillReduceSp, active, total);
    TryHook(clsBasicSk, "IsAutoSkillTriggerable", 1, (void *)DetourSkillIsAuto, g_origSkillIsAuto, active, total);

    TryHook(g_clsCharacter, "get_withdrawable", 0, (void *)DetourCharWithdrawable, g_origCharWithdrawable, active, total);
    TryHook(g_clsCharacter, "get_manuallyWithdrawable", 0, (void *)DetourCharManualWithdraw, g_origCharManualWithdraw, active, total);

    TryHook(clsLimitSk, "ConsumeEventCount", 2, (void *)DetourLimitConsume, g_origLimitConsume, active, total);

    TryHook(clsEntity, "ApplyModifier", 2, (void *)DetourEntApplyMod, g_origEntApplyMod, active, total);
    TryHook(clsEntity, "get_isHealFree", 0, (void *)DetourEntIsHealFree, g_origEntIsHealFree, active, total);
    TryHook(clsEntity, "get_canRecoverHp", 0, (void *)DetourEntCanRecoverHp, g_origEntCanRecoverHp, active, total);

    TryHook(g_clsTargetSelector, "get_ignoreHitRange", 0, (void *)DetourTsIgnoreRange, g_origTsIgnoreRange, active, total);
    TryHook(g_clsTargetSelector, "get_ignoreMapLayer", 0, (void *)DetourTsIgnoreLayer, g_origTsIgnoreLayer, active, total);
    TryHook(g_clsTargetSelector, "get_forceIgnoreCamouflage", 0, (void *)DetourTsIgnoreCamo, g_origTsIgnoreCamo, active, total);

    TryHook(clsFog, "MarkNotInView", 1, (void *)DetourFogMarkNotInView, g_origFogMarkNotInView, active, total);

    ak::op_mods::OnIl2CppReady(g_fpOneRaw);
    ak::dps_meter::OnIl2CppReady(g_fpOneRaw, g_modValueSize);

    std::lock_guard<std::mutex> lk(g_mu);
    g_state.hooks_installed = (active > 0);
    g_state.active_hooks = active;
    g_state.total_hooks = total;
    g_state.hook_summary = "M4 IL2CPP hooks " + std::to_string(active) + "/" + std::to_string(total) +
                           " (fpScale=" + std::to_string(g_fpOneRaw) +
                           ", modValSz=" + std::to_string(g_modValueSize) + ")";
    Log("[battle_trainer] %s (Card=%s Token=%s)",
        g_state.hook_summary.c_str(),
        clsCard ? "ok" : "miss",
        clsToken ? "ok" : "miss");
}

} // namespace

bool Init(const AkConfig *cfg)
{
    std::lock_guard<std::mutex> lk(g_mu);
    g_state = TrainerState{};
    g_state.enabled = (!cfg || cfg->enable_battle_trainer != 0);
    g_seenUnhandledCmds.clear();
    g_battleCtrl.store(nullptr, std::memory_order_release);
    g_pendingKillAll.store(false, std::memory_order_release);
    g_pendingWinBattle.store(false, std::memory_order_release);
    g_hooksInstalled.store(false, std::memory_order_release);
    std::memset(g_hotkeyDown, 0, sizeof(g_hotkeyDown));
    SyncFastFromStateLocked();

    if (!g_state.enabled)
    {
        Log("[battle_trainer] disabled by config");
        return true;
    }

    Log("[battle_trainer] initialized (:8444 two-way sync + M4 IL2CPP battle trainer ready)");
    return true;
}

void OnIl2CppReady()
{
    bool enabled = false;
    {
        std::lock_guard<std::mutex> lk(g_mu);
        g_state.il2cpp_ready = true;
        enabled = g_state.enabled;
    }
    if (enabled && ir::Ready())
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
    if (!inBattle || !enableHotkeys)
    {
        std::memset(g_hotkeyDown, 0, sizeof(g_hotkeyDown));
        return;
    }

    if (g_wantCaptureKeyboard.load(std::memory_order_relaxed) || !IsProcessForeground())
    {
        static const int kKeys[4] = { VK_F7, VK_F8, VK_F9, VK_F10 };
        for (int i = 0; i < 4; ++i)
            g_hotkeyDown[i] = (GetAsyncKeyState(kKeys[i]) & 0x8000) != 0;
        return;
    }

    static const int kKeys[4] = { VK_F7, VK_F8, VK_F9, VK_F10 };
    bool pressed[4] = {};
    for (int i = 0; i < 4; ++i)
    {
        bool down = (GetAsyncKeyState(kKeys[i]) & 0x8000) != 0;
        pressed[i] = down && !g_hotkeyDown[i];
        g_hotkeyDown[i] = down;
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
    g_fast.enabled.store(false, std::memory_order_relaxed);
    g_pendingKillAll.store(false, std::memory_order_release);
    g_pendingWinBattle.store(false, std::memory_order_release);
    g_battleCtrl.store(nullptr, std::memory_order_release);
    g_hooksInstalled.store(false, std::memory_order_release);
    g_wantCaptureKeyboard.store(false, std::memory_order_relaxed);

    g_origBcFixedUpdate.store(nullptr, std::memory_order_release);
    g_origBcDoFinish.store(nullptr, std::memory_order_release);
    g_origBcOnUnitBorn.store(nullptr, std::memory_order_release);
    g_origBcGetAvailCnt.store(nullptr, std::memory_order_release);
    g_origBcSetTimeScale.store(nullptr, std::memory_order_release);
    g_origBcDisableDrag.store(nullptr, std::memory_order_release);
    g_origBcDisableDragForced.store(nullptr, std::memory_order_release);
    g_origCostIsEnough.store(nullptr, std::memory_order_release);
    g_origCardGetCost.store(nullptr, std::memory_order_release);
    g_origCardDontOccupy.store(nullptr, std::memory_order_release);
    g_origCardDontOccupyMax.store(nullptr, std::memory_order_release);
    g_origCardRespawnRem.store(nullptr, std::memory_order_release);
    g_origCardRespawnValid.store(nullptr, std::memory_order_release);
    g_origCardIsAvail.store(nullptr, std::memory_order_release);
    g_origCardIsMaxDeployed.store(nullptr, std::memory_order_release);
    g_origTokIsMaxDeployed.store(nullptr, std::memory_order_release);
    g_origTokMaxDeploy.store(nullptr, std::memory_order_release);
    g_origTokMaxStack.store(nullptr, std::memory_order_release);
    g_origTileCheckBuild.store(nullptr, std::memory_order_release);
    g_origTileCheckExtra.store(nullptr, std::memory_order_release);
    g_origSkillSpEnough.store(nullptr, std::memory_order_release);
    g_origSkillNoSp.store(nullptr, std::memory_order_release);
    g_origSkillSpZero.store(nullptr, std::memory_order_release);
    g_origSkillReduceSp.store(nullptr, std::memory_order_release);
    g_origSkillIsAuto.store(nullptr, std::memory_order_release);
    g_origCharWithdrawable.store(nullptr, std::memory_order_release);
    g_origCharManualWithdraw.store(nullptr, std::memory_order_release);
    g_origLimitConsume.store(nullptr, std::memory_order_release);
    g_origEntApplyMod.store(nullptr, std::memory_order_release);
    g_origEntIsHealFree.store(nullptr, std::memory_order_release);
    g_origEntCanRecoverHp.store(nullptr, std::memory_order_release);
    g_origTsIgnoreRange.store(nullptr, std::memory_order_release);
    g_origTsIgnoreLayer.store(nullptr, std::memory_order_release);
    g_origTsIgnoreCamo.store(nullptr, std::memory_order_release);
    g_origFogMarkNotInView.store(nullptr, std::memory_order_release);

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

void UpdateControls(const TrainerState &desired)
{
    std::lock_guard<std::mutex> lk(g_mu);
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
    g_state.pause_deploy        = true;
    g_state.global_range        = false;
    g_state.anti_air            = false;
    g_state.true_aoe            = false;
    g_state.no_ban_card         = false;
    g_state.allow_dup_char      = false;
    g_state.auto_skill          = false;
    g_state.vision              = true;
    SyncFastFromStateLocked();
    Log("[battle_trainer] toggles reset to server defaults");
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
    if (!root.IsObject())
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
