param(
    [switch]$SkipServer,
    [switch]$SkipGamedata,
    [switch]$SkipNative,
    [switch]$SkipClient,
    [switch]$RebuildNative
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $Root "ak-server"
$ClientDir = Join-Path $Root "client"

function Setup-Venv([string]$Dir, [string]$Label) {
    $VenvDir = Join-Path $Dir ".venv"
    $VenvPy = Join-Path $VenvDir "Scripts\python.exe"
    if (-not (Test-Path $VenvPy)) {
        Write-Host "==> Creating $Label venv ($VenvDir)..." -ForegroundColor Cyan
        python -m venv $VenvDir
        if ($LASTEXITCODE -ne 0) { throw "Failed to create venv in $Dir" }
    } else {
        Write-Host "==> Reusing existing $Label venv ($VenvDir)" -ForegroundColor DarkGray
    }

    Write-Host "==> Installing $Label dependencies (pip install -e .)..." -ForegroundColor Cyan
    Push-Location $Dir
    try {
        & $VenvPy -m pip install -e .
        if ($LASTEXITCODE -ne 0) { throw "pip install -e . failed in $Dir" }
    } finally {
        Pop-Location
    }
}

# 1. Self-maintained ak-server venv
if (-not $SkipServer) {
    Setup-Venv -Dir $ServerDir -Label "ak-server"
}

# 2. Sync official excel tables if missing
if (-not $SkipGamedata) {
    $ExcelCheck = Join-Path $ServerDir "res\excel\character_table.json"
    if (-not (Test-Path $ExcelCheck)) {
        Write-Host "==> ak-server/res/excel missing; syncing from community gamedata mirror..." -ForegroundColor Cyan
        python (Join-Path $Root "scripts\sync-gamedata.py") --from-github --update-version
        if ($LASTEXITCODE -ne 0) { throw "sync-gamedata.py failed" }
    } else {
        python (Join-Path $Root "scripts\sync-gamedata.py") --check
        if ($LASTEXITCODE -ne 0) { throw "sync-gamedata.py --check failed" }
    }
}

# 3. Native C++ Dual-DLL (ak_bootstrap.dll + ak_mod.dll)
if (-not $SkipNative) {
    $NativeBuildDir = Join-Path $Root "ak-native\build"
    $BootDll = Join-Path $NativeBuildDir "ak_bootstrap.dll"
    $ModDll = Join-Path $NativeBuildDir "ak_mod.dll"
    if ((-not $RebuildNative) -and (Test-Path -LiteralPath $BootDll -PathType Leaf) -and (Test-Path -LiteralPath $ModDll -PathType Leaf)) {
        Write-Host "==> Reusing prebuilt ak-native Dual-DLL (ak_bootstrap.dll & ak_mod.dll; pass -RebuildNative to recompile)" -ForegroundColor DarkGray
    } else {
        Write-Host "==> Building ak-native Dual-DLL (ak_bootstrap.dll + ak_mod.dll)..." -ForegroundColor Cyan
        & (Join-Path $Root "scripts\build-native.ps1")
        if ($LASTEXITCODE -ne 0) { throw "build-native.ps1 failed" }
    }
}

# 4. Optional OpenBachelorC client submodule (for local proxy launch)
if (-not $SkipClient) {
    if (-not (Test-Path (Join-Path $ClientDir "pyproject.toml"))) {
        Write-Host "==> Initializing client submodule..." -ForegroundColor Cyan
        git -C $Root submodule update --init --recursive client
        if ($LASTEXITCODE -ne 0) { throw "git submodule update client failed" }
    }
    Setup-Venv -Dir $ClientDir -Label "client"
}

Write-Host "==> ArknightsCS setup complete!" -ForegroundColor Green
