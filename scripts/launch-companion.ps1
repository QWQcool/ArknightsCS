# launch-companion.ps1 — Launch the external WebView2 Companion UI (Official Standalone & Private Server)
param(
    [ValidateSet("Console", "Rail", "Hud")]
    [string]$Mode = "Console",
    [string]$Url = ""
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$Exe = Join-Path $Root "ak-companion\build\ak-companion.exe"

if (-not (Test-Path -LiteralPath $Exe)) {
    Write-Host "[companion] Binary not built yet; building now..." -ForegroundColor Yellow
    & (Join-Path $PSScriptRoot "build-companion.ps1")
}

$argsList = @("--mode", $Mode.ToLowerInvariant())
if ($Url) {
    $argsList += @("--url", $Url)
}

Write-Host "[companion] Launching $Exe $($argsList -join ' ')" -ForegroundColor Cyan
Start-Process -FilePath $Exe -ArgumentList $argsList
