// gm_store.h — Thread-safe snapshot cache & async action dispatcher for :8444 Admin API
// ============================================================================
// Every network operation runs on ak::admin_client's dedicated WinHTTP worker
// thread so the DX11/ImGui render thread NEVER blocks.
// All endpoints and JSON field names match ak-server/src/openbachelors/admin/router.py.
// ============================================================================
#pragma once

#include <cstdint>
#include <string>
#include <vector>

#include "mini_json.h"

namespace ak::gm_store {

struct AdminConfig {
    int64_t     faketime = -1;
    bool        include_special_ops_in_box = true;
    bool        auto_sl = false;
    std::string crisis_v2_season;
    std::string tower_season;
};

struct ServerStatus {
    bool                     connected = false;
    int                      game_port = 8443;
    int                      admin_port = 8444;
    std::vector<std::string> players;
    std::string              default_player;
    std::string              selected_player;
    int                      trainer_enabled_count = 0;
    AdminConfig              config;
    std::string              last_error;
};

struct Rlv2RelicItem {
    std::string index;
    std::string id;
    std::string name;
    std::string usage;
    std::string desc;
    std::string type;
    std::string sub_type;
    std::string rarity;
    int         count = 1;
    int         layer = 1;
};

struct Rlv2TroopChar {
    std::string inst_id;
    std::string char_id;
    std::string name;
    std::string rarity;
    std::string profession;
    std::string profession_cn;
    int         evolve = 0;
    int         level = 1;
    std::string type;
    int         population = 0;
};

struct Rlv2ModuleSummary {
    bool has_dice = false;              int dice = 0;
    bool has_sanity = false;            int sanity = 0;
    bool has_chaos = false;             int chaos = 0; int chaos_level = 0;
    bool has_anti_interference = false; int anti_interference = 0;
    bool has_fragment = false;          int fragment_count = 0; int fragment_total = 0;
    bool has_inspiration = false;       int inspiration = 0;
    bool has_copper = false;            int copper_count = 0; int copper_refresh = 0;
    bool has_action_point = false;      int action_point = 0;
    std::vector<std::string> keys;
};

struct Rlv2State {
    bool                       loaded = false;
    bool                       active = false;
    uint64_t                   player_gen = 0;
    std::string                player_id;
    std::string                theme;
    std::string                theme_name;
    std::string                mode;
    int                        mode_grade = 0;
    std::string                state;
    int                        zone = 0;
    int                        gold = 0;
    int                        hope = 0;
    int                        hp_current = 0;
    int                        hp_max = 0;
    int                        shield = 0;
    int                        capacity = 0;
    int                        population_cost = 0;
    int                        population_max = 0;
    int                        level = 1;
    int                        exp = 0;
    Rlv2ModuleSummary          module_summary;
    std::vector<Rlv2RelicItem> relics;
    std::vector<Rlv2TroopChar> troop_chars;
    std::vector<std::string>   pending_types;
    int                        recruit_ticket_count = 0;
};

struct Rlv2Preset {
    std::string              id;
    std::string              name;
    std::string              desc;
    std::vector<std::string> relic_ids;
    std::vector<std::string> relic_names;
};

struct Rlv2EndingItem {
    std::string id;
    std::string name;
    std::string desc;
    int         trigger_relic_count = 0;
};

struct CustomPresetItem {
    std::string              id;
    std::string              name;
    std::string              theme;
    std::string              desc;
    std::vector<std::string> relic_ids;
};

struct ProfileSlotItem {
    std::string slot_id;
    std::string name;
    std::string kind;
    std::string note;
    int         char_count = 0;
    int64_t     updated_at = 0;
};

struct RelicCatalogSnapshot {
    std::string                theme = "rogue_5";
    std::string                query;
    int                        total = 0;
    std::vector<Rlv2RelicItem> items;
};

struct SpecialOpItem {
    std::string char_id;
    std::string name;
    std::string appellation;
    std::string rarity;
    int         stars = 3;
    std::string profession;
    std::string profession_cn;
    int         skills_count = 0;
    int         max_evolve = 0;
    int         max_level = 1;
    bool        has_missing_e2_art = false;
    std::string group; // "elite_6star" | "elite_5star" | "special_npc" | "reserve"
};

struct SnapshotItem {
    std::string id;
    std::string player_id;
    std::string name;
    bool        is_auto = false;
    std::string reason;
    std::string theme;
    std::string mode;
    int         mode_grade = 0;
    int         zone = 0;
    int         gold = 0;
    int         hope = 0;
    int         hp_current = 0;
    int         hp_max = 0;
    int         shield = 0;
    int         relic_count = 0;
    int         char_count = 0;
    int64_t     created_at = 0;
};

struct ToastNotice {
    bool        ok = true;
    std::string message;
    uint64_t    seq = 0;
};

// Lifecycle
void Init();
void OnWorkerTick();
void StopCallbacks();
void Shutdown();

// Player selection
void        SetSelectedPlayer(const std::string &playerId);
std::string GetSelectedPlayer();
uint64_t    GetPlayerGeneration();
void        OnAdminUrlChanged();

// Async API operations (all safe to call from ImGui render thread)
void RefreshStatusAndConfig(bool quiet = false);
void UpdateConfig(const ak::json::Value &patch);
void RefreshRlv2State(bool quiet = false);
void MutateRlv2Property(const ak::json::Value &patch);
void SearchRelics(const std::string &theme, const std::string &query);
void RefreshPresets(const std::string &theme);
void RefreshEndings(const std::string &theme);
void LockEnding(const std::string &endingId, bool grantTriggerRelics);
void RefreshCustomPresets(const std::string &theme);
void SaveCustomPreset(const std::string &name, const std::string &theme,
                      const std::vector<std::string> &relicIds);
void ApplyCustomPreset(const std::string &presetId);
void DeleteCustomPreset(const std::string &presetId);
void MutateRelics(const ak::json::Value &req);
void RefreshSpecialOps(bool quiet = false);
void MutateTroop(const ak::json::Value &req);
void GrantTicketOrRefreshShop(const ak::json::Value &req);
void RefreshSnapshots(bool quiet = false);
void SaveSnapshot(const std::string &name);
void RestoreSnapshot(const std::string &snapId);
void DeleteSnapshot(const std::string &snapId);
void RefreshProfileSlots(bool quiet = false);
void SaveProfileSlot(const std::string &name, const std::string &note);
void ActivateProfileSlot(const std::string &slotId);
void UnlockAllStages();
void GrantUnlimitedCurrencies();
void RefreshModSummary(bool quiet = true);
void RefreshStudioRuntime(bool quiet = true);
void RefreshLevelRuntime(bool quiet = true);
void PostBattleReport(const ak::json::Value &report);
void SyncTrainerState(bool quiet = false);
void PushTrainerState(const ak::json::Value &patch);
void AckCommands(const std::vector<std::string> &ids);

// Thread-safe snapshot getters for ImGui
ServerStatus                  GetServerStatus();
Rlv2State                     GetRlv2State();
RelicCatalogSnapshot          GetRelicCatalog();
std::vector<Rlv2Preset>       GetPresets();
std::string                   GetPresetsTheme();
std::vector<Rlv2EndingItem>   GetEndings();
std::string                   GetEndingsTheme();
std::vector<CustomPresetItem> GetCustomPresets();
std::vector<SpecialOpItem>    GetSpecialOps();
std::vector<SnapshotItem>     GetSnapshots();
std::vector<ProfileSlotItem>  GetProfileSlots();
int                           GetActiveModCount();
ToastNotice                   GetLastToast();
void                          ClearToast();

} // namespace ak::gm_store
