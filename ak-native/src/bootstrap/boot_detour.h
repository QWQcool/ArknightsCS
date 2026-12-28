// boot_detour.h — Lean zero-STL x64 inline detour helper for ak_bootstrap.dll
#pragma once

bool  BootDetour_Install(void *target, void *detour, void **outTramp);
void *BootDetour_Install(void *target, void *detour);
bool  BootDetour_Remove(void *target);
int   BootDetour_RemoveAll();
