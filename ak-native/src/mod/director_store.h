// director_store.h — Thread-safe async state store for Studio Roguelike Director
// ============================================================================
// Communicates asynchronously with :8444 /api/admin/studio/director/* via
// ak::admin_client's dedicated WinHTTP worker thread — NEVER blocks the DX11
// render thread. All shared state is guarded by std::mutex and returned by
// value to ImGui.
// ============================================================================
#pragma once

#include <string>
#include <vector>

namespace ak::director_store {

struct PresetSummary {
    std::string id;
    std::string name;
    std::string subtitle;
    int         node_count = 0;
};

struct EndingOption {
    std::string id;
    std::string name;
    std::string boss_stage;
    bool        unlocked = false;
};

struct LiveRunSnapshot {
    bool                       fetched = false;
    bool                       active = false;
    bool                       loading = false;
    uint64_t                   player_gen = 0;
    std::string                player_id;
    std::string                theme;
    std::string                mode;
    int                        mode_grade = 0;
    std::string                seed;
    std::string                to_ending;
    std::string                state;
    int                        cursor_zone = 1000;
    std::string                cursor_node_id;
    int                        next_zone_idx = 1001;
    int                        zone_count = 0;
    int                        spliced_count = 0;
    int                        relic_count = 0;
    int                        char_count = 0;
    int                        gold = 0;
    int                        hope = 0;
    int                        hp_current = 0;
    int                        hp_max = 0;
    int                        shield = 0;
    int                        capacity = 0;
    std::vector<PresetSummary> presets;
    std::vector<EndingOption>  endings;
    std::string                last_status_msg;
    bool                       last_status_ok = true;
};

// Lifecycle (safe for hot-reload / clean unload)
void Init();
void StopCallbacks();
void Shutdown();

// Thread-safe snapshot getter for ImGui render thread
LiveRunSnapshot GetSnapshot();
void            ResetForPlayerSwitch();
void            ClearStatus();

// Async Admin API operations (safe to call from ImGui render thread)
void RefreshLive(const std::string &player);
void ApplyZonePreset(const std::string &player, int targetZoneIdx, const std::string &presetId,
                     bool clearOnBoss, const std::string &endingId);
void SpliceShortcut(const std::string &player, int zoneIdx, const std::string &tmpl,
                    bool clearOnWin, const std::string &endingId, int bonusGold, int bonusHope);
void SwitchEnding(const std::string &player, const std::string &endingId, bool triggerVictorySettle);
void SaveArchive(const std::string &player, const std::string &title);
void SetSeed(const std::string &player, const std::string &seed, bool applyToRules);

} // namespace ak::director_store
