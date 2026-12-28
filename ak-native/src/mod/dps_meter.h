// dps_meter.h — Real-time combat DPS & telemetry engine + ImGui HUD + local history
// ============================================================================
// Pure IL2CPP reflection on Torappu.Battle.Modifier, Character, Entity, Enemy,
// and BattleController. Tracks per-operator & per-summon physical/arts/true/
// elemental damage, effective vs overkill damage, skill-period damage & uptime,
// healing, damage taken, hit counts, 1Hz live timeline, live enemy HP roster,
// and offline local battle history (works identically in Standalone & Full).
// ============================================================================
#pragma once

#include <cstdint>
#include <string>
#include <unordered_map>

#include "il2cpp/il2cpp_types.h"
#include "mini_json.h"

namespace ak::dps_meter {

void   OnIl2CppReady(int64_t fpOneRaw, int32_t modValueSize);
void   OnBattleTick(Il2CppObject *bc);
void   OnUnitBorn(Il2CppObject *unit);
void   OnUnitFinished(Il2CppObject *unit);
double CaptureTargetHp(Il2CppObject *target);
void   OnModifierApplied(Il2CppObject *target, Il2CppObject *mod, double targetHpBefore = -1.0);
void   OnBattleEnd(bool victory);

void DrawOverlay();
void Reset();
void UploadNow();
void UpdateCustomCharNames(const std::unordered_map<std::string, std::string> &names);

void SetVisible(bool visible);
bool IsVisible();
void SetAutoUpload(bool enabled);
bool IsAutoUpload();
void SetOfflineMode(bool offline);
bool IsOfflineMode();
bool IsInBattle();

// Structured telemetry & offline history APIs consumed by local_bridge
ak::json::Value BuildLiveSnapshotJsonValue(const std::string &modeStr, const std::string &adminUrl);
std::string     ListLocalHistoryJson();
std::string     ReadLocalHistoryJson(const std::string &id);
bool            DeleteLocalHistory(const std::string &id);

void Shutdown();

} // namespace ak::dps_meter
