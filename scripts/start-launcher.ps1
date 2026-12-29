# start-launcher.ps1 — Launch the unified ArknightsCS Full-Bleed Minimal Spine Launcher
param(
    [string]$Url = ""
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$RootExe = Join-Path $Root "ArknightsCS.exe"
$BuildPrimaryExe = Join-Path $Root "ak-companion\build\ArknightsCS.exe"
$LegacyExe = Join-Path $Root "ak-companion\build\ak-companion.exe"

function Resolve-LauncherExe {
    foreach ($cand in @($RootExe, $BuildPrimaryExe, $LegacyExe)) {
        if (Test-Path -LiteralPath $cand -PathType Leaf) {
            return $cand
        }
    }
    return $null
}

$Exe = Resolve-LauncherExe
if (-not $Exe) {
    Write-Host "[launcher] ArknightsCS.exe not built yet; building now..." -ForegroundColor Yellow
    & (Join-Path $PSScriptRoot "build-companion.ps1")
    $Exe = Resolve-LauncherExe
    if (-not $Exe) {
        throw "ArknightsCS.exe not found after running build-companion.ps1"
    }
}

$argsList = @("--mode", "launcher")
if ($Url) {
    $argsList += @("--url", $Url)
}

Write-Host "[launcher] Launching $Exe $($argsList -join ' ')" -ForegroundColor Cyan
Start-Process -FilePath $Exe -ArgumentList $argsList
