# Patches the official Windows PC Arknights client by picking Arknights.exe via a GUI dialog.
# Backs up the original DLL to *.bak so .\scripts\restore-pc.ps1 can cleanly restore it.
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$ClientDir = Join-Path $Root "client"
$VenvPy = Join-Path $ClientDir ".venv\Scripts\python.exe"

if (-not (Test-Path $VenvPy)) {
    throw "client/.venv not found. Run .\scripts\setup.ps1 first."
}

Write-Host "==> Select Arknights.exe in the popup dialog to install the local PC patch..." -ForegroundColor Cyan
Push-Location $ClientDir
try {
    & $VenvPy "src\launcher\openbachelorc\setup_pc.py"
} finally {
    Pop-Location
}
