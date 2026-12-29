# launch-companion.ps1 — Launch the unified ArknightsCS WebView2 Shell (Launcher / Console / SideRail / HUD)
param(
    [ValidateSet("Launcher", "Console", "Rail", "Hud")]
    [string]$Mode = "Console",
    [string]$Url = ""
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$PrimaryExe = Join-Path $Root "ak-companion\build\ArknightsCS.exe"
$LegacyExe = Join-Path $Root "ak-companion\build\ak-companion.exe"

$Exe = if (Test-Path -LiteralPath $PrimaryExe -PathType Leaf) {
    $PrimaryExe
} elseif (Test-Path -LiteralPath $LegacyExe -PathType Leaf) {
    $LegacyExe
} else {
    Write-Host "[companion] Binary not built yet; building now..." -ForegroundColor Yellow
    & (Join-Path $PSScriptRoot "build-companion.ps1")
    if (Test-Path -LiteralPath $PrimaryExe -PathType Leaf) { $PrimaryExe } else { $LegacyExe }
}

$argsList = @("--mode", $Mode.ToLowerInvariant())
if ($Url) {
    $argsList += @("--url", $Url)
}

Write-Host "[companion] Launching $Exe $($argsList -join ' ')" -ForegroundColor Cyan
Start-Process -FilePath $Exe -ArgumentList $argsList
