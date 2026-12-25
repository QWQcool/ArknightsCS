# setup-toolchain.ps1 — Locate or download portable C/C++ x64 Windows toolchain
# ============================================================================
# Resolution order:
#   1. $env:ZIG_EXE
#   2. <RepoRoot>\tools\zig-*\zig.exe
#   3. D:\ArknightsEndifieldCS\tools\zig-*\zig.exe
#   4. zig in PATH
#   5. $env:MINGW\bin\x86_64-w64-mingw32-g++.exe
# If none found (and -NoDownload is not set), downloads portable Zig 0.17.0
# into <RepoRoot>\tools\.
# ============================================================================
param(
    [switch]$Download,
    [switch]$NoDownload,
    [switch]$EmitJson,
    [string]$ZigVersion = "0.17.0"
)

$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$ToolsDir = Join-Path $RepoRoot "tools"

function Get-ZigVersionText([string]$ZigPath) {
    try {
        $ver = (& $ZigPath version 2>$null | Select-Object -First 1)
        if ($ver) { return $ver.Trim() }
    } catch {}
    return "unknown"
}

function Get-GxxVersionText([string]$GxxPath) {
    try {
        $ver = (& $GxxPath --version 2>$null | Select-Object -First 1)
        if ($ver) { return $ver.Trim() }
    } catch {}
    return "unknown"
}

function Resolve-ExistingToolchain {
    # 1. $env:ZIG_EXE
    if ($env:ZIG_EXE -and (Test-Path -LiteralPath $env:ZIG_EXE -PathType Leaf)) {
        $p = (Resolve-Path -LiteralPath $env:ZIG_EXE).Path
        return [ordered]@{
            kind    = "zig"
            zig     = $p
            cxx     = $p
            cc      = $p
            target  = "x86_64-windows-gnu"
            version = (Get-ZigVersionText $p)
            source  = "env:ZIG_EXE"
        }
    }

    # 2. <RepoRoot>\tools\zig-*\zig.exe
    $localZigs = @(Get-ChildItem -Path (Join-Path $ToolsDir "zig-*\zig.exe") -File -ErrorAction SilentlyContinue |
                 Sort-Object FullName -Descending)
    if ($localZigs.Count -gt 0) {
        $p = $localZigs[0].FullName
        return [ordered]@{
            kind    = "zig"
            zig     = $p
            cxx     = $p
            cc      = $p
            target  = "x86_64-windows-gnu"
            version = (Get-ZigVersionText $p)
            source  = "repo:tools"
        }
    }

    # 3. D:\ArknightsEndifieldCS\tools\zig-*\zig.exe
    $siblingZigs = @(Get-ChildItem -Path "D:\ArknightsEndifieldCS\tools\zig-*\zig.exe" -File -ErrorAction SilentlyContinue |
                   Sort-Object FullName -Descending)
    if ($siblingZigs.Count -gt 0) {
        $p = $siblingZigs[0].FullName
        return [ordered]@{
            kind    = "zig"
            zig     = $p
            cxx     = $p
            cc      = $p
            target  = "x86_64-windows-gnu"
            version = (Get-ZigVersionText $p)
            source  = "sibling:ArknightsEndifieldCS"
        }
    }

    # 4. zig in PATH
    $pathZig = Get-Command zig -ErrorAction SilentlyContinue
    if ($pathZig -and $pathZig.Source -and (Test-Path -LiteralPath $pathZig.Source -PathType Leaf)) {
        $p = $pathZig.Source
        return [ordered]@{
            kind    = "zig"
            zig     = $p
            cxx     = $p
            cc      = $p
            target  = "x86_64-windows-gnu"
            version = (Get-ZigVersionText $p)
            source  = "PATH"
        }
    }

    # 5. $env:MINGW\bin\x86_64-w64-mingw32-g++.exe
    if ($env:MINGW) {
        $gxx = Join-Path $env:MINGW "bin\x86_64-w64-mingw32-g++.exe"
        $gcc = Join-Path $env:MINGW "bin\x86_64-w64-mingw32-gcc.exe"
        if ((Test-Path -LiteralPath $gxx -PathType Leaf) -and (Test-Path -LiteralPath $gcc -PathType Leaf)) {
            return [ordered]@{
                kind    = "mingw"
                zig     = ""
                cxx     = (Resolve-Path -LiteralPath $gxx).Path
                cc      = (Resolve-Path -LiteralPath $gcc).Path
                target  = "x86_64-w64-mingw32"
                version = (Get-GxxVersionText $gxx)
                source  = "env:MINGW"
            }
        }
    }

    return $null
}

function Install-PortableZig([string]$Ver) {
    $archiveName = "zig-x86_64-windows-$Ver.zip"
    $url = "https://ziglang.org/download/$Ver/$archiveName"
    if (-not (Test-Path -LiteralPath $ToolsDir)) {
        New-Item -ItemType Directory -Path $ToolsDir -Force | Out-Null
    }
    $zipPath = Join-Path $ToolsDir $archiveName
    $extractRoot = Join-Path $ToolsDir "zig-x86_64-windows-$Ver"

    if (-not $EmitJson) {
        Write-Host "==> Downloading portable Zig $Ver from $url ..." -ForegroundColor Cyan
    }

    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -Uri $url -OutFile $zipPath -UseBasicParsing

    if (-not $EmitJson) {
        Write-Host "==> Extracting $archiveName into $ToolsDir ..." -ForegroundColor Cyan
    }
    Expand-Archive -LiteralPath $zipPath -DestinationPath $ToolsDir -Force
    Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue

    $zigExe = Join-Path $extractRoot "zig.exe"
    if (-not (Test-Path -LiteralPath $zigExe -PathType Leaf)) {
        $found = Get-ChildItem -Path (Join-Path $ToolsDir "zig-*\zig.exe") -File -ErrorAction SilentlyContinue |
                 Sort-Object FullName -Descending | Select-Object -First 1
        if ($found) { $zigExe = $found.FullName }
    }
    if (-not (Test-Path -LiteralPath $zigExe -PathType Leaf)) {
        throw "Downloaded Zig archive did not contain zig.exe under $ToolsDir"
    }

    return [ordered]@{
        kind    = "zig"
        zig     = (Resolve-Path -LiteralPath $zigExe).Path
        cxx     = (Resolve-Path -LiteralPath $zigExe).Path
        cc      = (Resolve-Path -LiteralPath $zigExe).Path
        target  = "x86_64-windows-gnu"
        version = (Get-ZigVersionText $zigExe)
        source  = "downloaded"
    }
}

$tc = $null
if (-not $Download) {
    $tc = Resolve-ExistingToolchain
}

if (-not $tc) {
    if ($NoDownload) {
        throw "No C/C++ toolchain found (checked ZIG_EXE, tools/zig-*, D:\ArknightsEndifieldCS\tools\zig-*, PATH zig, MINGW) and -NoDownload was specified."
    }
    $tc = Install-PortableZig -Ver $ZigVersion
}

if ($EmitJson) {
    $tc | ConvertTo-Json -Compress
} else {
    Write-Host "[toolchain] OK" -ForegroundColor Green
    Write-Host "  Kind    : $($tc.kind) ($($tc.source))"
    Write-Host "  Target  : $($tc.target)"
    Write-Host "  Version : $($tc.version)"
    Write-Host "  C++     : $($tc.cxx)"
    if ($tc.cc -and ($tc.cc -ne $tc.cxx)) {
        Write-Host "  C       : $($tc.cc)"
    }
}
