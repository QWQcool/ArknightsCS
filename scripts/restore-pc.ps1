$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$ClientDir = Join-Path $Root "client"
$VenvPy = Join-Path $ClientDir ".venv\Scripts\python.exe"

if (-not (Test-Path $VenvPy)) {
    throw "client/.venv not found. Run .\scripts\setup.ps1 first."
}

Write-Host "==> Restoring official Windows PC client DLL from backup..." -ForegroundColor Cyan
Push-Location $ClientDir
try {
    & $VenvPy "src\launcher\openbachelorc\unset_pc.py"
} finally {
    Pop-Location
}
