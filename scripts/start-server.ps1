param(
    [string]$HostAddr = "127.0.0.1",
    [int]$Port = 8443,
    [int]$AdminPort = 8444,
    [switch]$Reload,
    [switch]$NoAdmin
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $Root "ak-server"
$VenvPy = Join-Path $ServerDir ".venv\Scripts\python.exe"

if (-not (Test-Path $VenvPy)) {
    throw "ak-server/.venv not found. Run .\scripts\setup.ps1 first."
}

$gameArgs = @("-m", "uvicorn", "openbachelors.app:app", "--host", $HostAddr, "--port", "$Port")
if ($Reload) {
    $gameArgs += "--reload"
}

$adminArgs = @("-m", "uvicorn", "openbachelors.admin_app:app", "--host", "127.0.0.1", "--port", "$AdminPort")
if ($Reload) {
    $adminArgs += "--reload"
}

$adminProc = $null
Push-Location $ServerDir
try {
    if (-not $NoAdmin) {
        Write-Host "==> Starting Isolated Admin / Web GM on http://127.0.0.1:${AdminPort} (localhost-only)" -ForegroundColor Green
        $adminProc = Start-Process -FilePath $VenvPy `
            -ArgumentList $adminArgs `
            -WorkingDirectory $ServerDir `
            -PassThru -NoNewWindow
    } else {
        Write-Host "==> Admin / Web GM disabled (-NoAdmin)" -ForegroundColor Yellow
    }

    Write-Host "==> Starting OpenBachelorS Game Server on http://${HostAddr}:${Port} (Swagger: /docs)" -ForegroundColor Cyan
    & $VenvPy @gameArgs
} finally {
    Pop-Location
    if ($adminProc -and -not $adminProc.HasExited) {
        Write-Host "`n==> Stopping Admin / Web GM server (PID $($adminProc.Id))..." -ForegroundColor DarkGray
        Stop-Process -Id $adminProc.Id -Force -ErrorAction SilentlyContinue
        Wait-Process -Id $adminProc.Id -Timeout 5 -ErrorAction SilentlyContinue
    }
}
