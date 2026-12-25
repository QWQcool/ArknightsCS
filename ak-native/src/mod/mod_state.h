// mod_state.h — Internal runtime telemetry shared between mod_main.cpp and ui/ak_panel.cpp
#pragma once

#include <cstdint>
#include "ak_abi.h"

namespace ak::mod {

struct RuntimeStats {
    bool     il2cpp_ready;
    int      exports_resolved;
    int      class_count;
    long     class_from_name_hits;
    uint32_t generation;
    bool     imgui_ctx_synced;
    char     status_text[128];
};

RuntimeStats    GetRuntimeStats();
const AkBootApi *GetBootApi();
const AkConfig  *GetConfig();

} // namespace ak::mod
