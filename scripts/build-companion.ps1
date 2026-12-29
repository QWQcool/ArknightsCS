# build-companion.ps1 — Build unified WebView2 Launcher & Companion Shell (ArknightsCS.exe + ak-companion.exe)
param(
    [switch]$DebugBuild
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$CrateDir = Join-Path $Root "ak-companion"
$OutDir = Join-Path $CrateDir "build"

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    throw "Rust toolchain (cargo) not found on PATH. Install from https://rustup.rs"
}

Push-Location $CrateDir
try {
    $profile = if ($DebugBuild) { "debug" } else { "release" }
    $toolchains = (& rustup toolchain list 2>$null | Out-String)
    $useGnu = $toolchains -match 'stable-x86_64-pc-windows-gnu'
    $cargoArgs = @()
    if ($useGnu) {
        $cargoArgs += "+stable-x86_64-pc-windows-gnu"
        $zigExe = Get-ChildItem (Join-Path $Root "tools") -Recurse -Filter zig.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty FullName
        if ($zigExe) {
            $shimDir = Join-Path $CrateDir "target\shim"
            New-Item -ItemType Directory -Force -Path $shimDir | Out-Null
            $shimExe = Join-Path $shimDir "dlltool.exe"
            if (-not (Test-Path -LiteralPath $shimExe)) {
                $shimC = Join-Path $shimDir "dlltool_shim.c"
                $escapedZig = $zigExe.Replace('\', '\\')
                @"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <process.h>
int main(int argc, char **argv) {
    const char **nargv = (const char **)malloc((size_t)(argc + 4) * sizeof(char *));
    int k = 0;
    nargv[k++] = "$escapedZig";
    nargv[k++] = "dlltool";
    for (int i = 1; i < argc; ++i) {
        if (strcmp(argv[i], "--temp-prefix") == 0) {
            nargv[k++] = "-t";
        } else {
            nargv[k++] = argv[i];
        }
    }
    nargv[k] = NULL;
    return (int)_spawnv(_P_WAIT, "$escapedZig", nargv);
}
"@ | Set-Content -LiteralPath $shimC -Encoding ASCII
                & $zigExe cc -target x86_64-windows-gnu -O2 $shimC -o $shimExe
                if ($LASTEXITCODE -ne 0) { throw "Failed to build dlltool shim" }
            }
            $env:PATH = "$shimDir;$env:PATH"
            $rustLld = Join-Path $env:USERPROFILE ".rustup\toolchains\stable-x86_64-pc-windows-gnu\lib\rustlib\x86_64-pc-windows-gnu\bin\rust-lld.exe"
            if (Test-Path -LiteralPath $rustLld) {
                $env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = $rustLld
            }
        }
    }
    $cargoArgs += "build"
    if (-not $DebugBuild) { $cargoArgs += "--release" }
    Write-Host "[companion] Building unified ArknightsCS.exe ($profile, gnu=$useGnu)..." -ForegroundColor Cyan
    & cargo @cargoArgs
    if ($LASTEXITCODE -ne 0) {
        throw "cargo build failed with exit code $LASTEXITCODE"
    }

    $srcExe = Join-Path $CrateDir "target\$profile\ak-companion.exe"
    if (-not (Test-Path -LiteralPath $srcExe)) {
        throw "Built binary not found at $srcExe"
    }
    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

    $primaryExe = Join-Path $OutDir "ArknightsCS.exe"
    $compatExe = Join-Path $OutDir "ak-companion.exe"
    Copy-Item -LiteralPath $srcExe -Destination $primaryExe -Force
    Copy-Item -LiteralPath $srcExe -Destination $compatExe -Force

    $loaderDll = Get-ChildItem (Join-Path $CrateDir "target\$profile") -Recurse -Filter "WebView2Loader.dll" -ErrorAction SilentlyContinue |
        Where-Object { $_.Directory.Name -eq "x64" } |
        Select-Object -First 1 -ExpandProperty FullName
    if ($loaderDll) {
        Copy-Item -LiteralPath $loaderDll -Destination (Join-Path $OutDir "WebView2Loader.dll") -Force
        Write-Host ("[OK] Copied x64 WebView2Loader.dll ({0:N1} KB)" -f ((Get-Item -LiteralPath $loaderDll).Length / 1KB)) -ForegroundColor Green
    } elseif (Test-Path -LiteralPath (Join-Path $OutDir "WebView2Loader.dll")) {
        Write-Host "[OK] Preserved existing WebView2Loader.dll in $OutDir" -ForegroundColor Green
    } else {
        Write-Host "[WARN] WebView2Loader.dll not found under target\$profile" -ForegroundColor Yellow
    }

    $sz = (Get-Item -LiteralPath $primaryExe).Length
    Write-Host ("[OK] Built {0} ({1:N1} KB)" -f $primaryExe, ($sz / 1KB)) -ForegroundColor Green
    Write-Host ("[OK] Synced backward-compatible copy {0} ({1:N1} KB)" -f $compatExe, ($sz / 1KB)) -ForegroundColor Green
} finally {
    Pop-Location
}
