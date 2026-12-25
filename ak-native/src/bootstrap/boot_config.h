// boot_config.h — ak_native.ini loader and directory resolution for ak_bootstrap.dll
#pragma once

#include <windows.h>
#include "ak_abi.h"

void BootConfigInitDefaults(AkConfig *cfg);

// Resolves base_dir (DLL dir -> AK_NATIVE_DIR -> CWD -> ".") and loads ak_native.ini
// if present. Returns true if an ini file was found and parsed.
bool BootConfigLoad(HMODULE selfMod, AkConfig *cfg, char *loadedPathUtf8, int loadedPathCap);

// Format a Win32 VK code to a short human-readable label (e.g. "INSERT", "F1", "0x2D").
const char *BootVkToName(int vk, char *buf, int cap);
