// local_bridge.h — Embedded 127.0.0.1 HTTP + SSE telemetry & control bridge
// ============================================================================
// Runs inside ak_mod.dll with zero external dependencies (WinSock2 only).
// Works identically in Standalone (Official Bilibili/CN client) and Full
// (Private Server) modes so external Web UI / WebView2 Companion shells can
// stream live DPS, timeline charts, enemy HP, local battle history, and send
// trainer/HUD commands without needing Python :8444.
// ============================================================================
#pragma once

#include <cstdint>
#include <string>

#include "ak_abi.h"

namespace ak::local_bridge {

bool        Start(const AkConfig *cfg);
void        Shutdown();
bool        IsShutdownClean();

bool        IsRunning();
uint16_t    GetPort();
std::string GetUrl();
std::string GetUiDir();

} // namespace ak::local_bridge
