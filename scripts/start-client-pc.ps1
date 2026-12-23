param(
    [switch]$NoProxy,
    [switch]$DumpJson
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$ClientDir = Join-Path $Root "client"
$MainExe = Join-Path $ClientDir ".venv\Scripts\main.exe"

if (-not (Test-Path $MainExe)) {
    throw "client/.venv/Scripts/main.exe not found. Run .\scripts\setup.ps1 first."
}

$argsList = @("--attach_pc")
if ($NoProxy) { $argsList += "--no_proxy" }
if ($DumpJson) { $argsList += "--dump_json" }

Write-Host "==> Launching OpenBachelorC (Windows PC attach mode)..." -ForegroundColor Cyan
Push-Location $ClientDir
try {
    & $MainExe @argsList
} finally {
    Pop-Location
}
