param(
    [switch]$NoAdmin,
    [switch]$NoCli,
    [switch]$NativeOnly
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$ServerScript = Join-Path $Root "scripts\start-server.ps1"
$ClientScript = Join-Path $Root "scripts\start-client-pc.ps1"

$serverArgs = @("-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $ServerScript)
if ($NoAdmin) { $serverArgs += "-NoAdmin" }

Write-Host "==> Starting ak-server (:8443) + Web GM (:8444)..." -ForegroundColor Cyan
$serverProc = Start-Process -FilePath "pwsh.exe" -WorkingDirectory $Root -ArgumentList $serverArgs -PassThru -NoNewWindow

try {
    $ready = $false
    for ($i = 0; $i -lt 40; $i++) {
        try {
            $r = Invoke-WebRequest -Uri "http://127.0.0.1:8443/docs" -UseBasicParsing -TimeoutSec 2
            if ($r.StatusCode -eq 200) { $ready = $true; break }
        } catch {
            Start-Sleep -Milliseconds 250
        }
    }
    if (-not $ready) {
        throw "ak-server failed to become ready on http://127.0.0.1:8443"
    }
    if (-not $NoAdmin) {
        Write-Host "==> Web GM Console ready: http://127.0.0.1:8444" -ForegroundColor Green
    }

    if ($NativeOnly) {
        $exeTxt = Join-Path $Root "ak_exe_filepath.txt"
        if (-not (Test-Path $exeTxt)) {
            throw "ak_exe_filepath.txt not found. Run .\scripts\setup-pc.ps1 first."
        }
        $akExe = (Get-Content -LiteralPath $exeTxt -Raw).Trim()
        Write-Host "==> Launching Arknights.exe directly (NativeOnly mode)..." -ForegroundColor Cyan
        $gameProc = Start-Process -FilePath $akExe -WorkingDirectory (Split-Path -Parent $akExe) -PassThru
        Write-Host "==> Game running (PID $($gameProc.Id)). Press Ctrl+C here to stop servers." -ForegroundColor Yellow
        $gameProc.WaitForExit()
    } else {
        $cArgs = @{}
        if ($NoCli) { $cArgs["NoCli"] = $true }
        & $ClientScript @cArgs
    }
} finally {
    if ($serverProc -and -not $serverProc.HasExited) {
        Write-Host "==> Stopping ak-server..." -ForegroundColor Yellow
        Stop-Process -Id $serverProc.Id -Force -ErrorAction SilentlyContinue
    }
}
