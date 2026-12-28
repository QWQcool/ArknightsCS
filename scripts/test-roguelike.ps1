param(
    [switch]$All,
    [int]$Port = 31416
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $Root "ak-server"
$VenvPy = Join-Path $ServerDir ".venv\Scripts\python.exe"

if (-not (Test-Path $VenvPy)) {
    throw "ak-server/.venv not found. Run .\scripts\setup.ps1 first."
}

if ($Port -ne 31416) {
    Write-Warning "dev_sim*.py scripts hardcode port 31416; starting server on $Port anyway."
}

$proc = $null
$WorkDir = Join-Path $env:TEMP ("ak_rlv2_test_" + $PID)
$CreatedJunctions = New-Object System.Collections.Generic.List[string]
$PrevPythonPath = $env:PYTHONPATH
$PushedLocation = $false

try {
    if (Test-Path -LiteralPath $WorkDir) {
        throw "Isolated test working directory already exists: $WorkDir"
    }
    New-Item -ItemType Directory -Path $WorkDir -Force | Out-Null

    foreach ($linkName in @("res", "res_en", "data", "src", "tests", "web-gm")) {
        $srcTarget = Join-Path $ServerDir $linkName
        if (-not (Test-Path -LiteralPath $srcTarget -PathType Container)) {
            if ($linkName -in @("res", "data", "src", "tests")) {
                throw "Required directory missing for isolated roguelike test: $srcTarget"
            }
            continue
        }
        $dstLink = Join-Path $WorkDir $linkName
        New-Item -ItemType Junction -Path $dstLink -Target $srcTarget | Out-Null
        [void]$CreatedJunctions.Add($dstLink)
    }

    $srcConf = Join-Path $ServerDir "conf"
    $dstConf = Join-Path $WorkDir "conf"
    if (-not (Test-Path -LiteralPath $srcConf -PathType Container)) {
        throw "Required conf directory missing: $srcConf"
    }
    Copy-Item -LiteralPath $srcConf -Destination $dstConf -Recurse -Force

    $isoCfgPath = Join-Path $dstConf "config.json"
    if (-not (Test-Path -LiteralPath $isoCfgPath -PathType Leaf)) {
        throw "Isolated conf/config.json missing: $isoCfgPath"
    }
    $isoCfg = Get-Content -LiteralPath $isoCfgPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $isoCfg | Add-Member -NotePropertyName "use_db" -NotePropertyValue $false -Force
    $isoCfg | Add-Member -NotePropertyName "multi_user" -NotePropertyValue $true -Force
    $isoCfgJson = ($isoCfg | ConvertTo-Json -Depth 12) + "`r`n"
    [System.IO.File]::WriteAllText($isoCfgPath, $isoCfgJson, (New-Object System.Text.UTF8Encoding($false)))

    foreach ($freshDir in @("sav", "multi_sav", "save", "tmp")) {
        New-Item -ItemType Directory -Path (Join-Path $WorkDir $freshDir) -Force | Out-Null
    }

    Write-Host "==> Isolated roguelike test workspace: $WorkDir (use_db=false, multi_user=true)" -ForegroundColor DarkCyan

    Push-Location $WorkDir
    $PushedLocation = $true

    $proc = Start-Process -FilePath $VenvPy `
        -ArgumentList @("-m", "uvicorn", "openbachelors.app:app", "--host", "127.0.0.1", "--port", "$Port") `
        -WorkingDirectory $WorkDir `
        -PassThru -NoNewWindow

    $ready = $false
    for ($i = 0; $i -lt 40; $i++) {
        if ($proc.HasExited) {
            throw "Isolated roguelike server exited early (exit=$($proc.ExitCode))"
        }
        try {
            $resp = Invoke-WebRequest -Uri "http://127.0.0.1:${Port}/openapi.json" -UseBasicParsing -TimeoutSec 2
            if ($resp.StatusCode -eq 200) { $ready = $true; break }
        } catch {
            Start-Sleep -Milliseconds 250
        }
    }
    if (-not $ready) {
        throw "Server failed to start on http://127.0.0.1:${Port}"
    }

    $env:PYTHONPATH = Join-Path $WorkDir "src"
    $env:PYTHONIOENCODING = "utf-8"

    if ($All) {
        $suites = @(
            @{ Name = "dev_sim rogue_1"; Args = @("tests/dev_sim.py", "rogue_1") },
            @{ Name = "dev_sim rogue_2"; Args = @("tests/dev_sim.py", "rogue_2") },
            @{ Name = "dev_sim rogue_3"; Args = @("tests/dev_sim.py", "rogue_3") },
            @{ Name = "dev_sim rogue_4"; Args = @("tests/dev_sim.py", "rogue_4") },
            @{ Name = "dev_sim rogue_5"; Args = @("tests/dev_sim.py", "rogue_5") },
            @{ Name = "dev_sim rogue_6"; Args = @("tests/dev_sim.py", "rogue_6") },
            @{ Name = "dev_sim_grid (rogue_6)"; Args = @("tests/dev_sim_grid.py") },
            @{ Name = "dev_sim_grid123 (rogue_1-3)"; Args = @("tests/dev_sim_grid123.py") },
            @{ Name = "dev_sim_grid4 (rogue_4)"; Args = @("tests/dev_sim_grid4.py") },
            @{ Name = "dev_sim_grid5 (rogue_5)"; Args = @("tests/dev_sim_grid5.py") }
        )
    } else {
        $suites = @(
            @{ Name = "dev_sim rogue_1"; Args = @("tests/dev_sim.py", "rogue_1") },
            @{ Name = "dev_sim_grid5 (rogue_5)"; Args = @("tests/dev_sim_grid5.py") }
        )
    }

    $failed = @()
    $lastSec = [int][DateTimeOffset]::UtcNow.ToUnixTimeSeconds() - 1
    foreach ($s in $suites) {
        # dev_sim*.py uses int(time.time()) in its session secret; avoid same-second collisions
        $nowSec = [int][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        while ($nowSec -le $lastSec) {
            Start-Sleep -Milliseconds 150
            $nowSec = [int][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        }
        $lastSec = $nowSec

        Write-Host "`n==> Running $($s.Name)..." -ForegroundColor Cyan
        $output = & $VenvPy @($s.Args) 2>&1
        $rc = $LASTEXITCODE
        $output | Select-Object -Last 8 | ForEach-Object { Write-Host $_ }
        if ($rc -ne 0) {
            $failed += $s.Name
        }
    }

    if ($failed.Count -gt 0) {
        Write-Host "`nFailed suites: $($failed -join ', ')" -ForegroundColor Yellow
        if (-not $All) {
            exit 1
        }
        Write-Host "(Note: rogue_3 / rogue_6 grid checks require optional official-topology-data.zip)" -ForegroundColor DarkGray
        exit 1
    }

    Write-Host "`n==> All selected roguelike suites passed!" -ForegroundColor Green
} finally {
    if ($PushedLocation) {
        Pop-Location
    }
    $env:PYTHONPATH = $PrevPythonPath
    if ($proc -and -not $proc.HasExited) {
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
        Wait-Process -Id $proc.Id -Timeout 5 -ErrorAction SilentlyContinue
    }
    # Always unlink directory junctions non-recursively BEFORE removing $WorkDir
    foreach ($jPath in $CreatedJunctions) {
        if (Test-Path -LiteralPath $jPath) {
            try {
                [System.IO.Directory]::Delete($jPath, $false)
            } catch {
                Write-Warning "Failed to unlink test junction $jPath : $_"
            }
        }
    }
    if (Test-Path -LiteralPath $WorkDir) {
        Start-Sleep -Milliseconds 150
        Remove-Item -LiteralPath $WorkDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
