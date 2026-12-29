# build-companion.ps1 — Build unified WebView2 Launcher & Companion Shell (root ArknightsCS.exe + ak-companion/build copies)
param(
    [switch]$DebugBuild
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$CrateDir = Join-Path $Root "ak-companion"
$OutDir = Join-Path $CrateDir "build"

function Test-PeX64Binary {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Path
    )
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "PE verification failed: file not found: $Path"
    }
    $stream = [System.IO.File]::OpenRead($Path)
    try {
        if ($stream.Length -lt 64) {
            throw "PE verification failed: file too small ($($stream.Length) bytes): $Path"
        }
        $dos = New-Object byte[] 64
        $null = $stream.Read($dos, 0, 64)
        if ($dos[0] -ne 0x4D -or $dos[1] -ne 0x5A) {
            throw "PE verification failed: missing MZ signature: $Path"
        }
        $peOffset = [System.BitConverter]::ToUInt32($dos, 0x3C)
        if ($peOffset + 160 -gt $stream.Length) {
            throw "PE verification failed: invalid e_lfanew ($peOffset): $Path"
        }
        $null = $stream.Seek([int64]$peOffset, [System.IO.SeekOrigin]::Begin)
        $peHdr = New-Object byte[] 160
        $null = $stream.Read($peHdr, 0, 160)
        if ($peHdr[0] -ne 0x50 -or $peHdr[1] -ne 0x45 -or $peHdr[2] -ne 0x00 -or $peHdr[3] -ne 0x00) {
            throw "PE verification failed: missing PE\0\0 signature: $Path"
        }
        $machine = [System.BitConverter]::ToUInt16($peHdr, 4)
        $optMagic = [System.BitConverter]::ToUInt16($peHdr, 24)
        if ($machine -ne 0x8664) {
            throw ("PE verification failed: expected x64 machine 0x8664, got 0x{0:X4}: {1}" -f $machine, $Path)
        }
        if ($optMagic -ne 0x020B) {
            throw ("PE verification failed: expected PE32+ magic 0x020B, got 0x{0:X4}: {1}" -f $optMagic, $Path)
        }
        $resRva = [System.BitConverter]::ToUInt32($peHdr, 152)
        $resSize = [System.BitConverter]::ToUInt32($peHdr, 156)
        if ($resRva -eq 0 -or $resSize -eq 0) {
            Write-Warning "PE resource table (.rsrc) is empty in $Path (embedded app icon may be missing)"
        }
    } finally {
        $stream.Dispose()
    }
}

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
    Test-PeX64Binary -Path $srcExe

    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

    $rootExe = Join-Path $Root "ArknightsCS.exe"
    $buildPrimaryExe = Join-Path $OutDir "ArknightsCS.exe"
    $compatExe = Join-Path $OutDir "ak-companion.exe"

    Copy-Item -LiteralPath $srcExe -Destination $rootExe -Force
    Copy-Item -LiteralPath $srcExe -Destination $buildPrimaryExe -Force
    Copy-Item -LiteralPath $srcExe -Destination $compatExe -Force

    foreach ($dest in @($rootExe, $buildPrimaryExe, $compatExe)) {
        Test-PeX64Binary -Path $dest
    }

    $hRoot = (Get-FileHash -LiteralPath $rootExe -Algorithm SHA256).Hash
    $hBuild = (Get-FileHash -LiteralPath $buildPrimaryExe -Algorithm SHA256).Hash
    $hCompat = (Get-FileHash -LiteralPath $compatExe -Algorithm SHA256).Hash
    if ($hRoot -ne $hBuild -or $hRoot -ne $hCompat) {
        throw "Copied binaries do not share identical SHA-256 hashes!"
    }

    $loaderDll = Get-ChildItem (Join-Path $CrateDir "target\$profile") -Recurse -Filter "WebView2Loader.dll" -ErrorAction SilentlyContinue |
        Where-Object { $_.Directory.Name -eq "x64" } |
        Select-Object -First 1 -ExpandProperty FullName
    if ($loaderDll) {
        Copy-Item -LiteralPath $loaderDll -Destination (Join-Path $OutDir "WebView2Loader.dll") -Force
        Write-Host ("[OK] Copied x64 WebView2Loader.dll ({0:N1} KB) to {1}" -f ((Get-Item -LiteralPath $loaderDll).Length / 1KB), $OutDir) -ForegroundColor Green
    } elseif (Test-Path -LiteralPath (Join-Path $OutDir "WebView2Loader.dll")) {
        Write-Host "[OK] Preserved existing WebView2Loader.dll in $OutDir (MSVC build statically links WebView2Loader)" -ForegroundColor Green
    } else {
        Write-Host "[OK] WebView2Loader statically linked (no external WebView2Loader.dll required)" -ForegroundColor Green
    }

    $sz = (Get-Item -LiteralPath $rootExe).Length
    Write-Host ("[OK] Verified PE32+ x64 primary entry point: {0} ({1:N1} KB, SHA256={2})" -f $rootExe, ($sz / 1KB), $hRoot.Substring(0, 12)) -ForegroundColor Green
    Write-Host ("[OK] Synced build copy: {0} ({1:N1} KB)" -f $buildPrimaryExe, ($sz / 1KB)) -ForegroundColor Green
    Write-Host ("[OK] Synced backward-compatible copy: {0} ({1:N1} KB)" -f $compatExe, ($sz / 1KB)) -ForegroundColor Green
} finally {
    Pop-Location
}
