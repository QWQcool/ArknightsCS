param(
    [string]$HostAddr = "127.0.0.1",
    [int]$Port = 8443,
    [string]$AdminHost = "127.0.0.1",
    [int]$AdminPort = 8444,
    [switch]$Reload,
    [switch]$NoAdmin
)

$ErrorActionPreference = "Stop"
if ((-not $NoAdmin) -and ($Port -eq $AdminPort)) {
    throw "Game port ($Port) and Admin port ($AdminPort) must not be identical."
}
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

$adminArgs = @("-m", "uvicorn", "openbachelors.admin_app:app", "--host", $AdminHost, "--port", "$AdminPort")
if ($Reload) {
    $adminArgs += "--reload"
}

$adminProc = $null
Push-Location $ServerDir
try {
    if (-not $NoAdmin) {
        $bindNote = if ($AdminHost -eq "127.0.0.1" -or $AdminHost -eq "::1") { "localhost-only" } else { "LAN EXPOSED - CAUTION" }
        Write-Host "==> Starting Isolated Admin / Web GM on http://${AdminHost}:${AdminPort} ($bindNote)" -ForegroundColor Green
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
