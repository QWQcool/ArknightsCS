param(
    [switch]$AllRoguelike,
    [switch]$CleanNative
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $Root "ak-server"
$ServerPy = Join-Path $ServerDir ".venv\Scripts\python.exe"

Write-Host "=== [1/4] Checking gamedata tables & versions ===" -ForegroundColor Cyan
python (Join-Path $Root "scripts\sync-gamedata.py") --check
if ($LASTEXITCODE -ne 0) { throw "sync-gamedata.py --check failed" }

Write-Host "`n=== [2/4] Building & verifying ak-native Dual-DLL ===" -ForegroundColor Cyan
$buildArgs = @{}
if ($CleanNative) { $buildArgs["Clean"] = $true }
& (Join-Path $Root "scripts\build-native.ps1") @buildArgs
if ($LASTEXITCODE -ne 0) { throw "build-native.ps1 failed" }

& $ServerPy -c @"
from pathlib import Path
import lief

boot = Path(r'$Root\ak-native\build\ak_bootstrap.dll')
mod = Path(r'$Root\ak-native\build\ak_mod.dll')
for path, required in [
    (boot, {'_ak_bootstrap_init', 'AkBoot_RequestReload', 'AkBoot_IsLoaded', 'AkBoot_GetAbiVersion'}),
    (mod, {'AkMod_Init', 'AkMod_Tick', 'AkMod_OnGameThread', 'AkMod_DrawTabs', 'AkMod_Shutdown'}),
]:
    pe = lief.PE.parse(path)
    assert pe is not None, f'Failed to parse {path}'
    assert str(pe.header.machine).endswith('AMD64'), f'Unexpected arch: {pe.header.machine}'
    exports = {e.name for e in pe.exported_functions}
    missing = required - exports
    assert not missing, f'{path.name} missing exports: {missing}'
    imports = sorted({i.name.lower() for i in pe.imports})
    bad = [x for x in imports if any(k in x for k in ('libstdc++', 'libgcc', 'winpthread', 'd3dcompiler'))]
    assert not bad, f'{path.name} has unexpected dynamic runtime deps: {bad}'
    print(f'[OK] {path.name}: {path.stat().st_size/1024:.1f} KB, exports={sorted(exports)}, imports={imports}')
"@
if ($LASTEXITCODE -ne 0) { throw "PE verification failed" }

Write-Host "`n=== [3/4] Running Admin API / Roguelike GM / SL / Web GM pytest suite ===" -ForegroundColor Cyan
Push-Location $ServerDir
try {
    & $ServerPy -m pytest tests/test_admin_rlv2.py -v
    if ($LASTEXITCODE -ne 0) { throw "test_admin_rlv2.py failed" }
} finally {
    Pop-Location
}

Write-Host "`n=== [4/4] Running Roguelike simulation regression tests ===" -ForegroundColor Cyan
$rlArgs = @{}
if ($AllRoguelike) { $rlArgs["All"] = $true }
& (Join-Path $Root "scripts\test-roguelike.ps1") @rlArgs
if ($LASTEXITCODE -ne 0) { throw "test-roguelike.ps1 failed" }

$lingering = Get-NetTCPConnection -LocalPort 8443,8444,31416 -State Listen -ErrorAction SilentlyContinue
if ($lingering) {
    throw "Lingering listeners found on ports 8443/8444/31416"
}

Write-Host "`n==> ALL M0-M3 AUTOMATED CHECKS PASSED!" -ForegroundColor Green
