param(
    [string]$HostAddr = "127.0.0.1",
    [int]$Port = 8443,
    [switch]$Reload
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $Root "server"
$VenvPy = Join-Path $ServerDir ".venv\Scripts\python.exe"

if (-not (Test-Path $VenvPy)) {
    throw "server/.venv not found. Run .\scripts\setup.ps1 first."
}

$argsList = @("-m", "uvicorn", "openbachelors.app:app", "--host", $HostAddr, "--port", "$Port")
if ($Reload) {
    $argsList += "--reload"
}

Write-Host "==> Starting OpenBachelorS on http://${HostAddr}:${Port} (Swagger: /docs)" -ForegroundColor Cyan
Push-Location $ServerDir
try {
    & $VenvPy @argsList
} finally {
    Pop-Location
}
