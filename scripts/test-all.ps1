param(
    [switch]$AllRoguelike,
    [switch]$CleanNative,
    [switch]$NativeSmoke
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $Root "ak-server"
$ServerPy = Join-Path $ServerDir ".venv\Scripts\python.exe"
if (-not (Test-Path -LiteralPath $ServerPy)) {
    throw "Server Python virtual environment not found: $ServerPy"
}
$TotalSteps = if ($NativeSmoke) { 6 } else { 5 }
$CheckedPorts = if ($NativeSmoke) { @(31416, 18444) } else { @(31416) }
$PreExistingListeners = @{}
foreach ($p in $CheckedPorts) {
    $existing = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue
    if ($existing) {
        $PreExistingListeners[$p] = @($existing | Select-Object -ExpandProperty OwningProcess -Unique)
    }
}

Write-Host "=== [1/$TotalSteps] Checking gamedata tables & versions ===" -ForegroundColor Cyan
& $ServerPy (Join-Path $Root "scripts\sync-gamedata.py") --check
if ($LASTEXITCODE -ne 0) { throw "sync-gamedata.py --check failed" }

Write-Host "`n=== [2/$TotalSteps] Building & verifying ak-native Dual-DLL ===" -ForegroundColor Cyan
$buildArgs = @{}
if ($CleanNative) { $buildArgs["Clean"] = $true }
& (Join-Path $Root "scripts\build-native.ps1") @buildArgs
if ($LASTEXITCODE -ne 0) { throw "build-native.ps1 failed" }

$peCheckPy = @'
import sys
from pathlib import Path
import lief

root = Path(sys.argv[1])
boot = root / 'ak-native' / 'build' / 'ak_bootstrap.dll'
mod = root / 'ak-native' / 'build' / 'ak_mod.dll'
for path, required in [
    (boot, {'_ak_bootstrap_init', 'AkBoot_RequestReload', 'AkBoot_IsLoaded', 'AkBoot_GetAbiVersion'}),
    (mod, {'AkMod_Init', 'AkMod_Tick', 'AkMod_OnGameThread', 'AkMod_OnFrame', 'AkMod_DrawTabs', 'AkMod_Shutdown'}),
]:
    pe = lief.PE.parse(path)
    assert pe is not None, f'Failed to parse {path}'
    assert str(pe.header.machine).endswith('AMD64'), f'Unexpected arch: {pe.header.machine}'
    exports = {e.name for e in pe.exported_functions}
    missing = required - exports
    assert not missing, f'{path.name} missing exports: {missing}'
    imports = sorted({i.name.lower() for i in pe.imports})
    bad = [x for x in imports if any(k in x for k in ('libstdc++', 'libgcc', 'winpthread', 'd3dcompiler'))]
    assert not bad, f'{path.name} has unexpected dynamic runtime deps: {bad}'
    print(f'[OK] {path.name}: {path.stat().st_size/1024:.1f} KB, exports={sorted(exports)}, imports={imports}')
'@
& $ServerPy -c $peCheckPy $Root
if ($LASTEXITCODE -ne 0) { throw "PE verification failed" }

Write-Host "`n=== [3/$TotalSteps] Running all pytest suites (Admin / Save Importer / Gamedata Sync) ===" -ForegroundColor Cyan
Push-Location $ServerDir
try {
    & $ServerPy -m pytest tests -v
    if ($LASTEXITCODE -ne 0) { throw "pytest suite failed" }
} finally {
    Pop-Location
}

Write-Host "`n=== [4/$TotalSteps] Running Roguelike simulation regression tests ===" -ForegroundColor Cyan
$rlArgs = @{}
if ($AllRoguelike) { $rlArgs["All"] = $true }
& (Join-Path $Root "scripts\test-roguelike.ps1") @rlArgs
if ($LASTEXITCODE -ne 0) { throw "test-roguelike.ps1 failed" }

Write-Host "`n=== [5/$TotalSteps] Running ak-companion Rust unit tests ===" -ForegroundColor Cyan
$cargoCmd = Get-Command cargo -ErrorAction SilentlyContinue
if (-not $cargoCmd) {
    throw "cargo not found on PATH; cannot run ak-companion Rust unit tests"
}
& cargo test --locked --manifest-path (Join-Path $Root "ak-companion\Cargo.toml")
if ($LASTEXITCODE -ne 0) { throw "ak-companion cargo test --locked failed" }

if ($NativeSmoke) {
    Write-Host "`n=== [6/$TotalSteps] Native Dual-DLL headless smoke test (ABI v3 + hot reload) ===" -ForegroundColor Cyan
    $smokePort = 18444
    $smokeDir = Join-Path $env:TEMP ("akcs_native_smoke_" + [guid]::NewGuid().ToString("N"))
    $adminProc = $null
    try {
        New-Item -ItemType Directory -Path $smokeDir -Force | Out-Null
        $bootSrc = Join-Path $Root "ak-native\build\ak_bootstrap.dll"
        $modSrc = Join-Path $Root "ak-native\build\ak_mod.dll"
        Copy-Item -LiteralPath $bootSrc -Destination (Join-Path $smokeDir "ak_bootstrap.dll") -Force
        $iniContent = @(
            "[native]"
            "enable_imgui=0"
            "enable_net_redirect=0"
            "enable_illust_fallback=0"
            "enable_battle_trainer=1"
            "admin_url=http://127.0.0.1:$smokePort"
            "mod_dll_path=$modSrc"
            "native_delay_ms=100"
        ) -join "`r`n"
        [System.IO.File]::WriteAllText((Join-Path $smokeDir "ak_native.ini"), $iniContent + "`r`n", (New-Object System.Text.UTF8Encoding($false)))

        $adminProc = Start-Process -FilePath $ServerPy `
            -ArgumentList @("-m", "uvicorn", "openbachelors.admin_app:app", "--host", "127.0.0.1", "--port", "$smokePort") `
            -WorkingDirectory $ServerDir `
            -PassThru -NoNewWindow

        $ready = $false
        $deadline = (Get-Date).AddSeconds(15)
        while ((Get-Date) -lt $deadline) {
            if ($adminProc.HasExited) {
                throw "Smoke admin_app exited early (exit=$($adminProc.ExitCode))"
            }
            try {
                $resp = Invoke-WebRequest -Uri "http://127.0.0.1:${smokePort}/api/admin/status" -UseBasicParsing -TimeoutSec 2
                if ($resp.StatusCode -eq 200) {
                    $ready = $true
                    break
                }
            } catch {
                Start-Sleep -Milliseconds 200
            }
        }
        if (-not $ready) {
            throw "Timed out waiting for smoke admin_app on 127.0.0.1:$smokePort"
        }
        Write-Host "[OK] Smoke admin_app ready on http://127.0.0.1:$smokePort" -ForegroundColor Green

        $smokePy = @'
import ctypes
import sys
import time
from pathlib import Path

smoke_dir = Path(sys.argv[1])
boot_path = smoke_dir / 'ak_bootstrap.dll'
dll = ctypes.CDLL(str(boot_path))
dll.AkBoot_GetAbiVersion.restype = ctypes.c_int
dll._ak_bootstrap_init.restype = ctypes.c_int
dll.AkBoot_IsLoaded.restype = ctypes.c_int
dll.AkBoot_RequestReload.restype = None

abi = dll.AkBoot_GetAbiVersion()
assert abi == 3, f'Expected ABI v3, got {abi}'
init_rc = dll._ak_bootstrap_init()
assert init_rc == 3, f'Expected _ak_bootstrap_init() == 3, got {init_rc}'

def wait_loaded(label: str, timeout: float = 5.0) -> None:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if dll.AkBoot_IsLoaded() == 1:
            return
        time.sleep(0.05)
    raise AssertionError(f'Timed out waiting for AkBoot_IsLoaded() == 1 ({label})')

def wait_log_marker(marker: str, timeout: float = 5.0) -> str:
    log_path = smoke_dir / 'ak_native.log'
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if log_path.exists():
            try:
                text = log_path.read_text(encoding='utf-8', errors='replace')
            except PermissionError:
                time.sleep(0.05)
                continue
            if marker in text:
                return text
        time.sleep(0.05)
    try:
        tail = log_path.read_text(encoding='utf-8', errors='replace')[-500:] if log_path.exists() else '<missing>'
    except OSError as exc:
        tail = f'<unreadable: {exc}>'
    raise AssertionError(f'Timed out waiting for log marker {marker!r}; tail={tail!r}')

wait_loaded('initial')
wait_log_marker('gen=1 initialized OK', timeout=5.0)
wait_log_marker('[local_bridge] listening on http://127.0.0.1:', timeout=5.0)
dll.AkBoot_RequestReload()
wait_loaded('after reload')
log_text = wait_log_marker('gen=2 initialized OK', timeout=5.0)
import re, json, urllib.request
bad_lines = [
    ln for ln in log_text.splitlines()
    if '[err]' in ln.lower()
    or 'failed' in re.sub(r'\b(?:restore)?failed=0\b', '', ln, flags=re.IGNORECASE).lower()
]
assert not bad_lines, f'Unexpected error/failure lines in ak_native.log: {bad_lines}'
assert 'AkMod_Shutdown complete (clean=1' in log_text, 'Expected clean AkMod_Shutdown during reload'
assert '[local_bridge] stopped cleanly' in log_text, 'Expected clean local_bridge stop during reload'

# Verify gen=2 local_bridge HTTP endpoints & static UI serving
wait_log_marker('[local_bridge] stopped cleanly', timeout=3.0)
def wait_bridge_url(timeout: float = 5.0) -> str:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        txt = wait_log_marker('gen=2 initialized OK', timeout=1.0)
        matches = re.findall(r'\[local_bridge\] listening on (http://127\.0\.0\.1:\d+)', txt)
        if len(matches) >= 2:
            return matches[-1]
        time.sleep(0.05)
    raise AssertionError('Timed out waiting for gen=2 local_bridge port')

bridge_url = wait_bridge_url()
local_opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
with local_opener.open(bridge_url + '/api/live/status', timeout=3) as r:
    st = json.loads(r.read().decode('utf-8'))
    assert st.get('ok') is True and st.get('ui_ready') is True, f'Unexpected bridge status: {st}'
with local_opener.open(bridge_url + '/api/live/snapshot', timeout=3) as r:
    snap = json.loads(r.read().decode('utf-8'))
    assert snap.get('schema') == 1 and 'team' in snap and 'trainer' in snap, f'Unexpected snapshot: {snap}'
with local_opener.open(bridge_url + '/', timeout=3) as r:
    html = r.read().decode('utf-8')
    assert 'ArknightsCS' in html, 'Expected ak-ui/index.html from local_bridge'
req = urllib.request.Request(bridge_url + '/api/live/dps/reset', data=b'{}', method='POST')
with local_opener.open(req, timeout=3) as r:
    assert json.loads(r.read().decode('utf-8')).get('ok') is True
print(f'[OK] Native smoke passed: abi={abi}, loaded=1, reload gen=2 OK, bridge={bridge_url}, log_bytes={len(log_text)}')
'@
        & $ServerPy -c $smokePy $smokeDir
        if ($LASTEXITCODE -ne 0) {
            $logPath = Join-Path $smokeDir "ak_native.log"
            if (Test-Path -LiteralPath $logPath) {
                Write-Host "--- ak_native.log tail ---" -ForegroundColor DarkYellow
                Get-Content -LiteralPath $logPath -Tail 30
            }
            throw "Native Dual-DLL smoke test failed"
        }
    } finally {
        if ($adminProc -and -not $adminProc.HasExited) {
            Stop-Process -Id $adminProc.Id -Force -ErrorAction SilentlyContinue
            Wait-Process -Id $adminProc.Id -Timeout 5 -ErrorAction SilentlyContinue
        }
        if (Test-Path -LiteralPath $smokeDir) {
            Start-Sleep -Milliseconds 200
            Remove-Item -LiteralPath $smokeDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    }
}

$lingeringPorts = @()
foreach ($p in $CheckedPorts) {
    $current = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue
    if ($current) {
        $prePids = if ($PreExistingListeners.ContainsKey($p)) { $PreExistingListeners[$p] } else { @() }
        $newListeners = @($current | Where-Object { $_.OwningProcess -notin $prePids })
        if ($newListeners.Count -gt 0) {
            $lingeringPorts += $p
        }
    }
}
if ($lingeringPorts.Count -gt 0) {
    $ports = ($lingeringPorts | Sort-Object -Unique) -join ","
    throw "Lingering listeners created during test run found on ports $ports"
}

Write-Host "`n==> ALL AUTOMATED CHECKS PASSED!" -ForegroundColor Green
