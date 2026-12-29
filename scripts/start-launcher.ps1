# start-launcher.ps1 — Launch the unified ArknightsCS Clear-Sky Anime GUI Launcher
param(
    [string]$Url = ""
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Exe = Join-Path $Root "ak-companion\build\ArknightsCS.exe"

if (-not (Test-Path -LiteralPath $Exe -PathType Leaf)) {
    Write-Host "[launcher] ArknightsCS.exe not built yet; building now..." -ForegroundColor Yellow
    & (Join-Path $PSScriptRoot "build-companion.ps1")
}

$argsList = @("--mode", "launcher")
if ($Url) {
    $argsList += @("--url", $Url)
}

Write-Host "[launcher] Launching $Exe $($argsList -join ' ')" -ForegroundColor Cyan
Start-Process -FilePath $Exe -ArgumentList $argsList
