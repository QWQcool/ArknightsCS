# build-companion.ps1 — Build unified WebView2 Launcher & Companion Shell (root ArknightsCS.exe + ak-companion/build copies)
param(
    [switch]$DebugBuild,
    [switch]$UseGnu
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$CrateDir = Join-Path $Root "ak-companion"
$OutDir = Join-Path $CrateDir "build"

function Test-PeX64Binary {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Path,
        [switch]$RequireResources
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
            if ($RequireResources) {
                throw "PE verification failed: resource table (.rsrc) is empty in $Path (embedded app icon/version required)"
            }
            Write-Warning "PE resource table (.rsrc) is empty in $Path (embedded app icon may be missing)"
        }
    } finally {
        $stream.Dispose()
    }
}

function Get-Pe64ImportedDlls {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Path
    )
    $result = New-Object System.Collections.Generic.List[string]
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    if ($bytes.Length -lt 0x100) { return @() }
    if ($bytes[0] -ne 0x4D -or $bytes[1] -ne 0x5A) { return @() }
    $peOff = [int][System.BitConverter]::ToUInt32($bytes, 0x3C)
    if ($peOff -lt 0x40 -or ($peOff + 0x108) -gt $bytes.Length) { return @() }
    if ($bytes[$peOff] -ne 0x50 -or $bytes[$peOff + 1] -ne 0x45 -or $bytes[$peOff + 2] -ne 0 -or $bytes[$peOff + 3] -ne 0) { return @() }
    $numSections = [int][System.BitConverter]::ToUInt16($bytes, $peOff + 6)
    $optSize = [int][System.BitConverter]::ToUInt16($bytes, $peOff + 20)
    $optOff = $peOff + 24
    if ([System.BitConverter]::ToUInt16($bytes, $optOff) -ne 0x020B) { return @() }
    # DataDirectory[1] (Import Table) starts at optOff + 112 + 8 = optOff + 120 in PE32+
    $impRva = [System.BitConverter]::ToUInt32($bytes, $optOff + 120)
    if ($impRva -eq 0) { return @() }

    $secTableOff = $optOff + $optSize
    $sections = @()
    for ($s = 0; $s -lt $numSections; $s++) {
        $so = $secTableOff + ($s * 40)
        if (($so + 40) -gt $bytes.Length) { break }
        $vSize = [System.BitConverter]::ToUInt32($bytes, $so + 8)
        $vAddr = [System.BitConverter]::ToUInt32($bytes, $so + 12)
        $rawSize = [System.BitConverter]::ToUInt32($bytes, $so + 16)
        $rawPtr = [System.BitConverter]::ToUInt32($bytes, $so + 20)
        $span = [Math]::Max([int64]$vSize, [int64]$rawSize)
        $sections += [PSCustomObject]@{ VAddr = [int64]$vAddr; Span = $span; RawPtr = [int64]$rawPtr }
    }

    $rvaToOff = {
        param([int64]$rva)
        foreach ($sec in $sections) {
            if ($rva -ge $sec.VAddr -and $rva -lt ($sec.VAddr + $sec.Span)) {
                return [int]($sec.RawPtr + ($rva - $sec.VAddr))
            }
        }
        return -1
    }

    $descOff = & $rvaToOff ([int64]$impRva)
    if ($descOff -lt 0) { return @() }
    for ($idx = 0; $idx -lt 512; $idx++) {
        $o = $descOff + ($idx * 20)
        if (($o + 20) -gt $bytes.Length) { break }
        $origFirstThunk = [System.BitConverter]::ToUInt32($bytes, $o)
        $nameRva = [System.BitConverter]::ToUInt32($bytes, $o + 12)
        $firstThunk = [System.BitConverter]::ToUInt32($bytes, $o + 16)
        if ($origFirstThunk -eq 0 -and $nameRva -eq 0 -and $firstThunk -eq 0) { break }
        if ($nameRva -eq 0) { continue }
        $nameOff = & $rvaToOff ([int64]$nameRva)
        if ($nameOff -lt 0 -or $nameOff -ge $bytes.Length) { continue }
        $endOff = $nameOff
        while ($endOff -lt $bytes.Length -and $bytes[$endOff] -ne 0 -and ($endOff - $nameOff) -lt 260) {
            $endOff++
        }
        if ($endOff -gt $nameOff) {
            $dllName = [System.Text.Encoding]::ASCII.GetString($bytes, $nameOff, $endOff - $nameOff)
            [void]$result.Add($dllName)
        }
    }
    return $result.ToArray()
}

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    throw "Rust toolchain (cargo) not found on PATH. Install from https://rustup.rs"
}

Push-Location $CrateDir
try {
    $profile = if ($DebugBuild) { "debug" } else { "release" }
    $toolchains = (& rustup toolchain list 2>$null | Out-String)
    $hasMsvc = $toolchains -match 'x86_64-pc-windows-msvc'
    $hasGnu = $toolchains -match 'stable-x86_64-pc-windows-gnu'

    # Prefer MSVC for single-file static WebView2Loader linkage; fall back to GNU only if MSVC is absent or -UseGnu is requested.
    $useGnuToolchain = $false
    $cargoArgs = @()
    if ($UseGnu) {
        if (-not $hasGnu) {
            throw "-UseGnu was specified, but stable-x86_64-pc-windows-gnu toolchain is not installed."
        }
        $useGnuToolchain = $true
    } elseif (-not $hasMsvc -and $hasGnu) {
        $useGnuToolchain = $true
    }

    if ($useGnuToolchain) {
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

    $prevReqRes = $env:AK_REQUIRE_RESOURCES
    if (-not $DebugBuild) {
        $env:AK_REQUIRE_RESOURCES = "1"
    }
    try {
        $cargoArgs += @("build", "--locked")
        if (-not $DebugBuild) { $cargoArgs += "--release" }
        Write-Host "[companion] Building unified ArknightsCS.exe ($profile, gnu=$useGnuToolchain)..." -ForegroundColor Cyan
        & cargo @cargoArgs
        if ($LASTEXITCODE -ne 0) {
            throw "cargo build failed with exit code $LASTEXITCODE"
        }
    } finally {
        $env:AK_REQUIRE_RESOURCES = $prevReqRes
    }

    $srcExe = Join-Path $CrateDir "target\$profile\ak-companion.exe"
    if (-not (Test-Path -LiteralPath $srcExe)) {
        throw "Built binary not found at $srcExe"
    }
    Test-PeX64Binary -Path $srcExe -RequireResources:(-not $DebugBuild)

    $importedDlls = @(Get-Pe64ImportedDlls -Path $srcExe)
    $needsExternalLoader = $useGnuToolchain -or (@($importedDlls | Where-Object { $_ -ieq "WebView2Loader.dll" }).Count -gt 0)

    New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

    $rootExe = Join-Path $Root "ArknightsCS.exe"
    $buildPrimaryExe = Join-Path $OutDir "ArknightsCS.exe"
    $compatExe = Join-Path $OutDir "ak-companion.exe"

    Copy-Item -LiteralPath $srcExe -Destination $rootExe -Force
    Copy-Item -LiteralPath $srcExe -Destination $buildPrimaryExe -Force
    Copy-Item -LiteralPath $srcExe -Destination $compatExe -Force

    foreach ($dest in @($rootExe, $buildPrimaryExe, $compatExe)) {
        Test-PeX64Binary -Path $dest -RequireResources:(-not $DebugBuild)
    }

    $hRoot = (Get-FileHash -LiteralPath $rootExe -Algorithm SHA256).Hash
    $hBuild = (Get-FileHash -LiteralPath $buildPrimaryExe -Algorithm SHA256).Hash
    $hCompat = (Get-FileHash -LiteralPath $compatExe -Algorithm SHA256).Hash
    if ($hRoot -ne $hBuild -or $hRoot -ne $hCompat) {
        throw "Copied binaries do not share identical SHA-256 hashes!"
    }

    if ($needsExternalLoader) {
        $loaderDll = Get-ChildItem (Join-Path $CrateDir "target\$profile") -Recurse -Filter "WebView2Loader.dll" -ErrorAction SilentlyContinue |
            Where-Object { $_.Directory.Name -ieq "x64" } |
            Select-Object -First 1 -ExpandProperty FullName
        if (-not $loaderDll) {
            throw "Executable dynamically imports WebView2Loader.dll (gnu=$useGnuToolchain), but matching x64 WebView2Loader.dll was not found under target\$profile!"
        }
        Test-PeX64Binary -Path $loaderDll
        foreach ($dllDir in @($Root, $OutDir)) {
            $dstDll = Join-Path $dllDir "WebView2Loader.dll"
            Copy-Item -LiteralPath $loaderDll -Destination $dstDll -Force
            Test-PeX64Binary -Path $dstDll
        }
        Write-Host ("[OK] Copied x64 WebView2Loader.dll ({0:N1} KB) beside root & build executables" -f ((Get-Item -LiteralPath $loaderDll).Length / 1KB)) -ForegroundColor Green
    } else {
        Write-Host "[OK] Verified static WebView2Loader linkage (no external WebView2Loader.dll required)" -ForegroundColor Green
    }

    $sz = (Get-Item -LiteralPath $rootExe).Length
    Write-Host ("[OK] Verified PE32+ x64 primary entry point: {0} ({1:N1} KB, SHA256={2})" -f $rootExe, ($sz / 1KB), $hRoot.Substring(0, 12)) -ForegroundColor Green
    Write-Host ("[OK] Synced build copy: {0} ({1:N1} KB)" -f $buildPrimaryExe, ($sz / 1KB)) -ForegroundColor Green
    Write-Host ("[OK] Synced backward-compatible copy: {0} ({1:N1} KB)" -f $compatExe, ($sz / 1KB)) -ForegroundColor Green
} finally {
    Pop-Location
}
