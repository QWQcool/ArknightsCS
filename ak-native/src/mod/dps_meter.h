// dps_meter.h — Real-time combat DPS & damage-taken meter + :8444 battle reporter
// ============================================================================
// Pure IL2CPP reflection on Torappu.Battle.Modifier. Tracks per-operator
// physical/arts/true/elemental damage, healing, damage taken, and hit counts,
// draws a sleek ImGui HUD overlay (toggleable with F6), and posts completed
// battle reports asynchronously to /api/admin/reports via ak::gm_store.
// ============================================================================
#pragma once

#include <cstdint>
#include <string>
#include <unordered_map>

#include "il2cpp/il2cpp_types.h"

namespace ak::dps_meter {

void OnIl2CppReady(int64_t fpOneRaw, int32_t modValueSize);
void OnBattleTick(Il2CppObject *bc);
void OnUnitBorn(Il2CppObject *unit);
void OnUnitFinished(Il2CppObject *unit);
void OnModifierApplied(Il2CppObject *target, Il2CppObject *mod);
void OnBattleEnd(bool victory);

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

void Shutdown();

} // namespace ak::dps_meter
