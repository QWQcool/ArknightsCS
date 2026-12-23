param(
    [switch]$SkipServer,
    [switch]$SkipClient
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $Root "server"
$ClientDir = Join-Path $Root "client"
$PluginReadme = Join-Path $Root "plugins\roguelike\README.md"

# 1. Initialize submodules if any are missing
if (-not (Test-Path (Join-Path $ServerDir "pyproject.toml")) -or
    -not (Test-Path (Join-Path $ClientDir "pyproject.toml")) -or
    -not (Test-Path $PluginReadme)) {
    Write-Host "==> Initializing submodules..." -ForegroundColor Cyan
    git -C $Root submodule update --init --recursive
    if ($LASTEXITCODE -ne 0) { throw "git submodule update failed" }
}

# 2. Apply roguelike plugin & compatibility patches
if (-not $SkipServer) {
    Write-Host "==> Applying roguelike & compatibility patches..." -ForegroundColor Cyan
    python (Join-Path $Root "patches\apply_patches.py")
    if ($LASTEXITCODE -ne 0) { throw "apply_patches.py failed" }
}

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
        & $VenvPy -m pip install --upgrade pip
        if ($LASTEXITCODE -ne 0) { throw "pip upgrade failed in $Dir" }
        & $VenvPy -m pip install -e .
        if ($LASTEXITCODE -ne 0) { throw "pip install -e . failed in $Dir" }
    } finally {
        Pop-Location
    }
}

# 3. Server venv
if (-not $SkipServer) {
    Setup-Venv -Dir $ServerDir -Label "server"
}

# 4. Client venv
if (-not $SkipClient) {
    Setup-Venv -Dir $ClientDir -Label "client"
}

Write-Host "==> Setup complete!" -ForegroundColor Green
