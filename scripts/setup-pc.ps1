param(
    [string]$ExePath = "",
    [ValidateSet("Both", "Frida", "Native", "Standalone")]
    [string]$Mode = "Both",
    [switch]$DisableImgui,
    [switch]$NoBattleTrainer,
    [string]$ServerUrl = "http://127.0.0.1:8443",
    [string]$AdminUrl = "http://127.0.0.1:8444",
    [switch]$SyncIniOnly
)

# Patches the Windows PC Arknights client (Official or Bilibili) by modifying
# hgdownloadsdk.dll's PE import table from a preserved hgdownloadsdk.dll.bak backup.
# Modes:
#   Both       (default): imports florida-17.9.1.dll (proxy) + ak_bootstrap.dll (native ImGui GM + illust fallback + IL2CPP toolbox)
#   Frida               : imports florida-17.9.1.dll only
#   Native              : imports ak_bootstrap.dll only (zero Frida, private server)
#   Standalone          : imports ak_bootstrap.dll only (official/Bilibili server, no net redirect / no :8444 sync)
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$ServerPy = Join-Path $Root "ak-server\.venv\Scripts\python.exe"
$ClientDir = Join-Path $Root "client"
$NativeBuildDir = Join-Path $Root "ak-native\build"
$CustomIllustDir = Join-Path $Root "assets\custom_illusts"

if (-not (Test-Path $ServerPy)) {
    throw "ak-server/.venv not found. Run .\scripts\setup.ps1 first."
}

$NeedFrida = ($Mode -eq "Both" -or $Mode -eq "Frida")
$NeedNative = ($Mode -eq "Both" -or $Mode -eq "Native" -or $Mode -eq "Standalone")

function Test-ValidPe64Dll([string]$FilePath) {
    if (-not (Test-Path -LiteralPath $FilePath -PathType Leaf)) {
        return $false
    }
    $fs = $null
    try {
        $info = Get-Item -LiteralPath $FilePath -ErrorAction Stop
        if ($info.Length -lt 4096) {
            return $false
        }
        $fs = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        $dos = New-Object byte[] 64
        if ($fs.Read($dos, 0, 64) -lt 64) {
            return $false
        }
        if ($dos[0] -ne 0x4D -or $dos[1] -ne 0x5A) {
            return $false
        }
        $eLfanew = [System.BitConverter]::ToInt32($dos, 0x3C)
        if ($eLfanew -lt 0x40 -or ($eLfanew + 24) -gt $info.Length) {
            return $false
        }
        [void]$fs.Seek($eLfanew, [System.IO.SeekOrigin]::Begin)
        $peHdr = New-Object byte[] 6
        if ($fs.Read($peHdr, 0, 6) -lt 6) {
            return $false
        }
        if ($peHdr[0] -ne 0x50 -or $peHdr[1] -ne 0x45 -or $peHdr[2] -ne 0x00 -or $peHdr[3] -ne 0x00) {
            return $false
        }
        $machine = [System.BitConverter]::ToUInt16($peHdr, 4)
        return ($machine -eq 0x8664)
    } catch {
        return $false
    } finally {
        if ($fs) { $fs.Dispose() }
    }
}

if ($NeedNative -and (-not $SyncIniOnly)) {
    $BootDll = Join-Path $NativeBuildDir "ak_bootstrap.dll"
    $ModDll = Join-Path $NativeBuildDir "ak_mod.dll"
    if (-not (Test-Path $BootDll) -or -not (Test-Path $ModDll)) {
        Write-Host "==> Native DLLs missing; building ak-native first..." -ForegroundColor Cyan
        & (Join-Path $Root "scripts\build-native.ps1")
        if ($LASTEXITCODE -ne 0) { throw "build-native.ps1 failed" }
    }
}

$ResolvedExe = ""
if ($ExePath) {
    if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
        throw "Arknights.exe not found at: $ExePath"
    }
    $ResolvedExe = (Resolve-Path -LiteralPath $ExePath).Path
} else {
    Write-Host "==> Select Arknights.exe in the popup dialog..." -ForegroundColor Cyan
    $ResolvedExe = & $ServerPy -c "from tkinter.filedialog import askopenfilename; print(askopenfilename(filetypes=[('Arknights', 'Arknights.exe')]))"
    $ResolvedExe = ($ResolvedExe | Out-String).Trim()
    if (-not $ResolvedExe) {
        throw "No Arknights.exe selected."
    }
}

if ($SyncIniOnly) {
    $GameDir = Split-Path -Parent $ResolvedExe
    $IniPath = Join-Path $GameDir "ak_native.ini"
    if (-not (Test-Path -LiteralPath $IniPath -PathType Leaf)) {
        throw "ak_native.ini not found for -SyncIniOnly: $IniPath"
    }
    $text = Get-Content -LiteralPath $IniPath -Raw -Encoding UTF8
    $updated = [regex]::Replace($text, '(?m)^server_url=.*$', "server_url=$ServerUrl")
    $updated = [regex]::Replace($updated, '(?m)^admin_url=.*$', "admin_url=$AdminUrl")
    if ($updated -ne $text) {
        $tmpIni = Join-Path $GameDir (".ak_native.ini." + $PID + ".tmp")
        try {
            [System.IO.File]::WriteAllText($tmpIni, $updated, (New-Object System.Text.UTF8Encoding($false)))
            [System.IO.File]::Replace($tmpIni, $IniPath, $null)
        } finally {
            if (Test-Path -LiteralPath $tmpIni -PathType Leaf) {
                Remove-Item -LiteralPath $tmpIni -Force -ErrorAction SilentlyContinue
            }
        }
        Write-Host "[OK] Synced ak_native.ini -> server_url=$ServerUrl, admin_url=$AdminUrl" -ForegroundColor Green
    }
    exit 0
}

$GameDir = Split-Path -Parent $ResolvedExe
$VictimDll = Join-Path $GameDir "hgdownloadsdk.dll"
$BakDll = Join-Path $GameDir "hgdownloadsdk.dll.bak"
if ((Test-Path -LiteralPath $BakDll -PathType Leaf) -and (-not (Test-ValidPe64Dll $BakDll))) {
    if (-not (Test-ValidPe64Dll $VictimDll)) {
        throw "Both $BakDll and $VictimDll failed x64 PE validation; refusing to overwrite backup."
    }
}
if ((-not (Test-Path -LiteralPath $BakDll -PathType Leaf)) -and (-not (Test-ValidPe64Dll $VictimDll))) {
    throw "Backup $BakDll is missing and $VictimDll is not a valid x64 PE DLL."
}

Write-Host "==> Patching Windows PC client (Mode=$Mode): $ResolvedExe" -ForegroundColor Cyan

$EnableImguiInt = if ($DisableImgui) { 0 } else { 1 }
$DisableBattleTrainerInt = if ($NoBattleTrainer) { 1 } else { 0 }
$PatchScript = @'
import hashlib
import json
import lzma
import os
import shutil
import struct
import sys
import time
from pathlib import Path
import lief

ak_exe = Path(sys.argv[1])
mode = sys.argv[2]
root = Path(sys.argv[3])
enable_imgui = int(sys.argv[4])
server_url = sys.argv[5] if len(sys.argv) > 5 and sys.argv[5] else "http://127.0.0.1:8443"
admin_url = sys.argv[6] if len(sys.argv) > 6 and sys.argv[6] else "http://127.0.0.1:8444"
disable_battle_trainer = int(sys.argv[7]) if len(sys.argv) > 7 else 0

game_dir = ak_exe.parent
victim = game_dir / "hgdownloadsdk.dll"
bak = game_dir / "hgdownloadsdk.dll.bak"
bak_prev = game_dir / "hgdownloadsdk.dll.bak.prev"
manifest_path = game_dir / ".ak_patch_manifest.json"
frida_dll_name = "florida-17.9.1.dll"
INJECTED_DLL_NAMES = {frida_dll_name.lower(), "ak_bootstrap.dll"}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def is_valid_pe64_header(path: Path) -> bool:
    if not path.is_file():
        return False
    size = path.stat().st_size
    if size < 4096:
        return False
    try:
        with open(path, "rb") as f:
            dos = f.read(64)
            if len(dos) < 64 or dos[:2] != b"MZ":
                return False
            e_lfanew = struct.unpack_from("<I", dos, 0x3C)[0]
            if e_lfanew < 0x40 or e_lfanew + 24 > size:
                return False
            f.seek(e_lfanew)
            pe_hdr = f.read(6)
            if len(pe_hdr) < 6 or pe_hdr[:4] != b"PE\x00\x00":
                return False
            machine = struct.unpack_from("<H", pe_hdr, 4)[0]
            return machine == 0x8664
    except OSError:
        return False


def parse_valid_pe64(path: Path):
    if not is_valid_pe64_header(path):
        return None
    pe_obj = lief.PE.parse(path)
    if pe_obj is None:
        return None
    if not str(pe_obj.header.machine).endswith("AMD64"):
        return None
    return pe_obj


def has_injected_imports(pe_obj) -> bool:
    if pe_obj is None:
        return False
    for imp in pe_obj.imports:
        name = (imp.name or "").lower()
        if name in INJECTED_DLL_NAMES or name.startswith("florida-") or name.startswith("frida-"):
            return True
    return False


def atomic_copy(src: Path, dst: Path) -> None:
    tmp = dst.parent / f".{dst.name}.{os.getpid()}.tmp"
    try:
        shutil.copy2(src, tmp)
        os.replace(tmp, dst)
    except Exception:
        tmp.unlink(missing_ok=True)
        raise


def atomic_write_bytes(dst: Path, data: bytes) -> None:
    tmp = dst.parent / f".{dst.name}.{os.getpid()}.tmp"
    try:
        tmp.write_bytes(data)
        os.replace(tmp, dst)
    except Exception:
        tmp.unlink(missing_ok=True)
        raise


def atomic_write_text(dst: Path, text: str) -> None:
    atomic_write_bytes(dst, text.encode("utf-8"))


if not victim.is_file() and not bak.is_file():
    raise SystemExit(f"err: hgdownloadsdk.dll not found in {game_dir}")

pe_victim = parse_valid_pe64(victim)
victim_patched = has_injected_imports(pe_victim) if pe_victim is not None else False
pe_bak = parse_valid_pe64(bak)
bak_patched = has_injected_imports(pe_bak) if pe_bak is not None else False

if not bak.is_file():
    if pe_victim is None:
        raise SystemExit(f"err: {victim} is not a valid x64 PE DLL and no backup exists")
    if victim_patched:
        raise SystemExit(
            f"err: refusing to copy already-patched {victim.name} over missing {bak.name}; "
            "restore the official DLL first"
        )
    atomic_copy(victim, bak)
    pe_bak = parse_valid_pe64(bak)
    bak_patched = False
else:
    if pe_bak is None or bak_patched:
        if pe_victim is not None and not victim_patched:
            corrupt_bak = game_dir / "hgdownloadsdk.dll.bak.corrupt"
            try:
                atomic_copy(bak, corrupt_bak)
            except Exception:
                pass
            atomic_copy(victim, bak)
            pe_bak = parse_valid_pe64(bak)
            bak_patched = False
            print(f"[WARN] Replaced invalid/patched {bak.name} with clean {victim.name} (old copy saved to {corrupt_bak.name})")
        else:
            raise SystemExit(
                f"err: existing {bak.name} is invalid or already patched, and {victim.name} is not a clean unpatched x64 PE DLL"
            )
    elif pe_victim is not None and not victim_patched:
        cur_sha = sha256_file(victim)
        bak_sha = sha256_file(bak)
        if cur_sha != bak_sha:
            atomic_copy(bak, bak_prev)
            atomic_copy(victim, bak)
            pe_bak = parse_valid_pe64(bak)
            print(f"[OK] Detected updated clean {victim.name}; refreshed {bak.name} (previous backup preserved as {bak_prev.name})")

pe = parse_valid_pe64(bak)
if pe is None or has_injected_imports(pe):
    raise SystemExit(f"err: failed to parse clean original backup {bak}")

original_dll_sha256 = sha256_file(bak)

prev_manifest_files: set[str] = set()
if manifest_path.is_file():
    try:
        prev_m = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
        for entry in prev_m.get("installed_files") or []:
            if isinstance(entry, str):
                prev_manifest_files.add(entry)
            elif isinstance(entry, dict) and entry.get("name"):
                prev_manifest_files.add(str(entry["name"]))
    except Exception:
        pass

need_frida = mode in ("Both", "Frida")
need_native = mode in ("Both", "Native", "Standalone")

installed_files: list[dict[str, str]] = []

frida_dst = game_dir / frida_dll_name
if need_frida:
    frida_xz = root / "client" / "frida-gadget" / "frida-gadget-17.9.1-windows-x86_64.dll.xz"
    if not frida_xz.is_file():
        raise SystemExit(f"err: missing {frida_xz}")
    with lzma.open(frida_xz) as f:
        atomic_write_bytes(frida_dst, f.read())
    imp = pe.add_import(frida_dll_name)
    imp.add_entry("_frida_application_query_options_deserialize")
    installed_files.append({
        "name": frida_dll_name,
        "sha256": sha256_file(frida_dst),
        "kind": "dll",
    })
elif frida_dst.is_file() and (not prev_manifest_files or frida_dll_name in prev_manifest_files):
    frida_dst.unlink()

boot_dst = game_dir / "ak_bootstrap.dll"
ini_dst = game_dir / "ak_native.ini"
if need_native:
    boot_src = root / "ak-native" / "build" / "ak_bootstrap.dll"
    mod_src = root / "ak-native" / "build" / "ak_mod.dll"
    illust_dir = root / "assets" / "custom_illusts"
    if not boot_src.is_file() or not mod_src.is_file():
        raise SystemExit("err: ak_bootstrap.dll or ak_mod.dll missing in ak-native/build")
    atomic_copy(boot_src, boot_dst)
    imp = pe.add_import("ak_bootstrap.dll")
    imp.add_entry("_ak_bootstrap_init")
    standalone_mode = 1 if mode == "Standalone" else 0
    enable_admin_sync = 0 if mode == "Standalone" else 1
    enable_net_redirect = 1 if mode == "Native" else 0
    enable_battle_trainer = 0 if disable_battle_trainer else 1
    ini_text = (
        "[native]\n"
        f"server_url={server_url}\n"
        f"admin_url={admin_url}\n"
        f"standalone_mode={standalone_mode}\n"
        f"enable_admin_sync={enable_admin_sync}\n"
        f"enable_imgui={enable_imgui}\n"
        f"enable_net_redirect={enable_net_redirect}\n"
        "redirect_asset=0\n"
        "net_bypass_hosts=\n"
        "enable_illust_fallback=1\n"
        f"enable_battle_trainer={enable_battle_trainer}\n"
        f"mod_dll_path={mod_src.resolve()}\n"
        f"custom_illust_dir={illust_dir.resolve()}\n"
        "native_delay_ms=1500\n"
        "toggle_key=45\n"
    )
    atomic_write_text(ini_dst, ini_text)
    installed_files.append({
        "name": "ak_bootstrap.dll",
        "sha256": sha256_file(boot_dst),
        "kind": "dll",
    })
    installed_files.append({
        "name": "ak_native.ini",
        "sha256": sha256_file(ini_dst),
        "kind": "config",
    })
else:
    for p in (boot_dst, ini_dst):
        if p.is_file() and (not prev_manifest_files or p.name in prev_manifest_files):
            p.unlink()

cfg = lief.PE.Builder.config_t()
cfg.imports = True
cfg.tls = False

victim_tmp = game_dir / f".{victim.name}.patch.{os.getpid()}.tmp"
try:
    pe.write(str(victim_tmp), config=cfg)
    check = parse_valid_pe64(victim_tmp)
    if check is None:
        raise SystemExit(f"err: patched PE verification failed for {victim_tmp}")
    imps = [i.name.lower() for i in check.imports]
    if need_frida and frida_dll_name.lower() not in imps:
        raise SystemExit(f"err: patched PE missing expected import {frida_dll_name}")
    if need_native and "ak_bootstrap.dll" not in imps:
        raise SystemExit("err: patched PE missing expected import ak_bootstrap.dll")
    if (not need_frida) and frida_dll_name.lower() in imps:
        raise SystemExit(f"err: patched PE unexpectedly imports {frida_dll_name}")
    if (not need_native) and "ak_bootstrap.dll" in imps:
        raise SystemExit("err: patched PE unexpectedly imports ak_bootstrap.dll")
    os.replace(victim_tmp, victim)
except Exception:
    victim_tmp.unlink(missing_ok=True)
    raise

patched_dll_sha256 = sha256_file(victim)
manifest = {
    "schema": "ak_patch_manifest/v1",
    "mode": mode,
    "updated_at": int(time.time()),
    "victim_dll": victim.name,
    "backup_dll": bak.name,
    "original_dll_sha256": original_dll_sha256,
    "patched_dll_sha256": patched_dll_sha256,
    "server_url": server_url,
    "admin_url": admin_url,
    "installed_files": installed_files,
    "runtime_logs": ["ak_native.log"] if need_native else [],
}
atomic_write_text(manifest_path, json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")

# Record target exe path for both root scripts and OpenBachelorC
(root / "ak_exe_filepath.txt").write_text(str(ak_exe), encoding="utf-8")
client_txt = root / "client" / "ak_exe_filepath.txt"
if client_txt.parent.is_dir():
    client_txt.write_text(str(ak_exe), encoding="utf-8")

print(f"[OK] Patched {victim} (backup preserved: {bak.name}, sha256={original_dll_sha256[:12]})")
print(f"[OK] Imported DLLs: {[n for n in (frida_dll_name, 'ak_bootstrap.dll') if n in imps]}")
print(f"[OK] Wrote manifest: {manifest_path.name} ({len(installed_files)} installed files)")
if need_native:
    print(f"[OK] Wrote {ini_dst} (server={server_url}, admin={admin_url}, enable_imgui={enable_imgui})")
'@

$PatchScript | & $ServerPy - $ResolvedExe $Mode $Root $EnableImguiInt $ServerUrl $AdminUrl $DisableBattleTrainerInt
if ($LASTEXITCODE -ne 0) { throw "setup-pc patch failed" }
