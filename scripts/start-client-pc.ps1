param(
    [switch]$NoProxy,
    [switch]$DumpJson,
    [switch]$NoCli,
    [switch]$NoIllustFallback,
    [switch]$SelfTestIllust,
    [string]$ServerHost = "",
    [int]$ServerPort = 0
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$ClientDir = Join-Path $Root "client"
$VenvPy = Join-Path $ClientDir ".venv\Scripts\python.exe"
$LauncherPy = Join-Path $Root "patches\client_launcher.py"

if (-not (Test-Path $VenvPy)) {
    throw "client/.venv/Scripts/python.exe not found. Run .\scripts\setup.ps1 first."
}

if (-not (Test-Path $LauncherPy)) {
    throw "patches/client_launcher.py not found."
}

$argsList = @("--attach_pc")
if ($NoProxy) { $argsList += "--no_proxy" }
if ($DumpJson) { $argsList += "--dump_json" }
if ($NoCli) { $argsList += "--no_cli" }
if ($NoIllustFallback) { $argsList += "--no_illust_fallback" }
if ($SelfTestIllust) { $argsList += "--self_test_illust" }
if (-not [string]::IsNullOrWhiteSpace($ServerHost)) { $argsList += @("--server_host", $ServerHost) }
if ($ServerPort -gt 0) { $argsList += @("--server_port", "$ServerPort") }

Write-Host "==> Launching OpenBachelorC (Windows PC attach mode)..." -ForegroundColor Cyan
Push-Location $ClientDir
try {
    & $VenvPy -u $LauncherPy @argsList
} finally {
    Pop-Location
}
