# launch-companion.ps1 — Launch the unified ArknightsCS WebView2 Shell (Launcher / Console / SideRail / HUD)
param(
    [ValidateSet("Launcher", "Console", "Rail", "Hud")]
    [string]$Mode = "Console",
    [string]$Url = ""
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$RootExe = Join-Path $Root "ArknightsCS.exe"
$BuildPrimaryExe = Join-Path $Root "ak-companion\build\ArknightsCS.exe"
$LegacyExe = Join-Path $Root "ak-companion\build\ak-companion.exe"

function Resolve-CompanionExe {
    foreach ($cand in @($RootExe, $BuildPrimaryExe, $LegacyExe)) {
        if (Test-Path -LiteralPath $cand -PathType Leaf) {
            return $cand
        }
    }
    return $null
}

$Exe = Resolve-CompanionExe
if (-not $Exe) {
    Write-Host "[companion] Binary not built yet; building now..." -ForegroundColor Yellow
    & (Join-Path $PSScriptRoot "build-companion.ps1")
    $Exe = Resolve-CompanionExe
    if (-not $Exe) {
        throw "ArknightsCS.exe not found after running build-companion.ps1"
    }
}

$argsList = @("--mode", $Mode.ToLowerInvariant())
if ($Url) {
    $argsList += @("--url", $Url)
}

Write-Host "[companion] Launching $Exe $($argsList -join ' ')" -ForegroundColor Cyan
Start-Process -FilePath $Exe -ArgumentList $argsList
