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

$CanonicalModeMap = @{
    "both"       = "Both"
    "frida"      = "Frida"
    "native"     = "Native"
    "standalone" = "Standalone"
}
$modeKey = if ($null -ne $Mode) { $Mode.Trim().ToLowerInvariant() } else { "" }
if (-not $CanonicalModeMap.ContainsKey($modeKey)) {
    throw "Invalid -Mode '$Mode'. Expected one of: Both, Frida, Native, Standalone."
}
$Mode = $CanonicalModeMap[$modeKey]

$NeedFrida = ($Mode -ceq "Both" -or $Mode -ceq "Frida")
$NeedNative = ($Mode -ceq "Both" -or $Mode -ceq "Native" -or $Mode -ceq "Standalone")

function Test-ValidLocalArknightsExe([string]$PathValue) {
    if ([string]::IsNullOrWhiteSpace($PathValue)) { return $false }
    $trimmed = $PathValue.Trim().Trim('"')
    if ($trimmed.StartsWith("\\") -or $trimmed.StartsWith("//")) { return $false }
    if (-not (Test-Path -LiteralPath $trimmed -PathType Leaf)) { return $false }
    try {
        $item = Get-Item -LiteralPath $trimmed -Force -ErrorAction Stop
        if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { return $false }
        $resolved = (Resolve-Path -LiteralPath $trimmed -ErrorAction Stop).Path
        if ($resolved.StartsWith("\\") -or $resolved.StartsWith("//")) { return $false }
        return ((Split-Path -Leaf $resolved) -ieq "Arknights.exe")
    } catch {
        return $false
    }
}

function Set-IniKeyValue([string]$Content, [string]$Key, [string]$Value) {
    $newline = if ($Content.Contains("`r`n")) { "`r`n" } else { "`n" }
    $escapedKey = [regex]::Escape($Key)
    $pattern = "(?m)^$escapedKey=[^\r\n]*"
    if ([regex]::IsMatch($Content, $pattern)) {
        return [regex]::Replace($Content, $pattern, "$Key=$Value")
    }
    if ([regex]::IsMatch($Content, '(?m)^\[native\]\s*$')) {
        return [regex]::Replace($Content, '(?m)^(\[native\][^\r\n]*)', "`$1$newline$Key=$Value", 1)
    }
    $prefix = if ([string]::IsNullOrEmpty($Content)) {
        "[native]$newline"
    } elseif ($Content.EndsWith("`n")) {
        $Content
    } else {
        $Content + $newline
    }
    return "$prefix$Key=$Value$newline"
}

function Update-ManifestIniHash([string]$GameDirPath, [string]$IniFilePath, [string]$GameUrlValue, [string]$AdminUrlValue) {
    $manifestFile = Join-Path $GameDirPath ".ak_patch_manifest.json"
    if (-not (Test-Path -LiteralPath $manifestFile -PathType Leaf)) {
        return
    }
    try {
        $manifest = Get-Content -LiteralPath $manifestFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($manifest.schema -ne "ak_patch_manifest/v1") { return }
        $newHash = (Get-FileHash -LiteralPath $IniFilePath -Algorithm SHA256).Hash.ToLowerInvariant()
        $manifest.server_url = $GameUrlValue
        $manifest.admin_url = $AdminUrlValue
        if ($manifest.installed_files) {
            foreach ($entry in @($manifest.installed_files)) {
                if ($entry -and ($entry.name -ieq "ak_native.ini")) {
                    $entry.sha256 = $newHash
                }
            }
        }
        $jsonOut = ($manifest | ConvertTo-Json -Depth 6) + "`n"
        $tmpManifest = Join-Path $GameDirPath (".ak_patch_manifest." + $PID + "." + [guid]::NewGuid().ToString("N") + ".tmp")
        try {
            [System.IO.File]::WriteAllText($tmpManifest, $jsonOut, (New-Object System.Text.UTF8Encoding($false)))
            [System.IO.File]::Replace($tmpManifest, $manifestFile, [NullString]::Value)
        } finally {
            if (Test-Path -LiteralPath $tmpManifest -PathType Leaf) {
                Remove-Item -LiteralPath $tmpManifest -Force -ErrorAction SilentlyContinue
            }
        }
    } catch {
        Write-Warning "Failed to refresh manifest hash after INI sync: $_"
    }
}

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
    if (-not (Test-ValidLocalArknightsExe $ExePath)) {
        throw "Invalid Arknights.exe path (must be a local non-reparse Arknights.exe): $ExePath"
    }
    $ResolvedExe = (Resolve-Path -LiteralPath $ExePath).Path
} else {
    Write-Host "==> Select Arknights.exe in the popup dialog..." -ForegroundColor Cyan
    $ResolvedExe = & $ServerPy -c "from tkinter.filedialog import askopenfilename; print(askopenfilename(filetypes=[('Arknights', 'Arknights.exe')]))"
    $ResolvedExe = ($ResolvedExe | Out-String).Trim()
    if (-not $ResolvedExe) {
        throw "No Arknights.exe selected."
    }
    if (-not (Test-ValidLocalArknightsExe $ResolvedExe)) {
        throw "Selected path must be a local non-reparse Arknights.exe: $ResolvedExe"
    }
    $ResolvedExe = (Resolve-Path -LiteralPath $ResolvedExe).Path
}

if ($SyncIniOnly) {
    $GameDir = Split-Path -Parent $ResolvedExe
    $IniPath = Join-Path $GameDir "ak_native.ini"
    if (-not (Test-Path -LiteralPath $IniPath -PathType Leaf)) {
        throw "ak_native.ini not found for -SyncIniOnly: $IniPath"
    }
    $text = Get-Content -LiteralPath $IniPath -Raw -Encoding UTF8
    $updated = Set-IniKeyValue -Content $text -Key "server_url" -Value $ServerUrl
    $updated = Set-IniKeyValue -Content $updated -Key "admin_url" -Value $AdminUrl
    if ($updated -ne $text) {
        $tmpIni = Join-Path $GameDir (".ak_native.ini." + $PID + "." + [guid]::NewGuid().ToString("N") + ".tmp")
        try {
            [System.IO.File]::WriteAllText($tmpIni, $updated, (New-Object System.Text.UTF8Encoding($false)))
            [System.IO.File]::Replace($tmpIni, $IniPath, [NullString]::Value)
        } finally {
            if (Test-Path -LiteralPath $tmpIni -PathType Leaf) {
                Remove-Item -LiteralPath $tmpIni -Force -ErrorAction SilentlyContinue
            }
        }
        Update-ManifestIniHash -GameDirPath $GameDir -IniFilePath $IniPath -GameUrlValue $ServerUrl -AdminUrlValue $AdminUrl
        Write-Host "[OK] Synced ak_native.ini -> server_url=$ServerUrl, admin_url=$AdminUrl" -ForegroundColor Green
    }
    $verifyText = Get-Content -LiteralPath $IniPath -Raw -Encoding UTF8
    if (($verifyText -notmatch "(?m)^server_url=$([regex]::Escape($ServerUrl))\r?$") -or
        ($verifyText -notmatch "(?m)^admin_url=$([regex]::Escape($AdminUrl))\r?$")) {
        throw "Verification failed for ak_native.ini endpoints (expected server_url=$ServerUrl, admin_url=$AdminUrl)"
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

VALID_MODES = ("Both", "Frida", "Native", "Standalone")
if mode not in VALID_MODES:
    raise SystemExit(f"err: invalid mode {mode!r}; expected exact one of {VALID_MODES}")
if ak_exe.name.lower() != "arknights.exe":
    raise SystemExit(f"err: target executable must be Arknights.exe, got {ak_exe.name!r}")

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

prev_manifest_valid = False
prev_manifest_entries: dict[str, dict[str, str]] = {}
if manifest_path.is_file():
    try:
        prev_m = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
        if (
            isinstance(prev_m, dict)
            and prev_m.get("schema") == "ak_patch_manifest/v1"
            and isinstance(prev_m.get("installed_files"), list)
        ):
            for entry in prev_m["installed_files"]:
                if isinstance(entry, dict) and isinstance(entry.get("name"), str) and entry["name"].strip():
                    fname = entry["name"].strip()
                    prev_manifest_entries[fname.lower()] = {
                        "name": fname,
                        "sha256": str(entry.get("sha256") or "").strip().lower(),
                        "kind": str(entry.get("kind") or "").strip().lower(),
                    }
            prev_manifest_valid = True
    except Exception:
        prev_manifest_valid = False
        prev_manifest_entries = {}

need_frida = mode in ("Both", "Frida")
need_native = mode in ("Both", "Native", "Standalone")

installed_files: list[dict[str, str]] = []
staged_replacements: list[tuple[Path, Path]] = []  # (tmp_path, live_dst)
rollback_backups: list[tuple[Path, Path | None]] = []  # (live_dst, backup_tmp_or_None_if_new)

frida_dst = game_dir / frida_dll_name
boot_dst = game_dir / "ak_bootstrap.dll"
ini_dst = game_dir / "ak_native.ini"
victim_tmp = game_dir / f".{victim.name}.patch.{os.getpid()}.tmp"

def _stage_tmp(dst: Path, tag: str) -> Path:
    return dst.parent / f".{dst.name}.{tag}.{os.getpid()}.tmp"

try:
    # Phase 1: Stage and validate EVERY replacement dependency BEFORE touching any live files.
    if need_frida:
        frida_xz = root / "client" / "frida-gadget" / "frida-gadget-17.9.1-windows-x86_64.dll.xz"
        if not frida_xz.is_file():
            raise SystemExit(f"err: missing {frida_xz}")
        frida_tmp = _stage_tmp(frida_dst, "stage")
        with lzma.open(frida_xz) as f:
            frida_tmp.write_bytes(f.read())
        if parse_valid_pe64(frida_tmp) is None:
            frida_tmp.unlink(missing_ok=True)
            raise SystemExit(f"err: extracted {frida_dll_name} failed x64 PE validation")
        staged_replacements.append((frida_tmp, frida_dst))
        imp = pe.add_import(frida_dll_name)
        imp.add_entry("_frida_application_query_options_deserialize")
        installed_files.append({
            "name": frida_dll_name,
            "sha256": sha256_file(frida_tmp),
            "kind": "dll",
        })

    if need_native:
        boot_src = root / "ak-native" / "build" / "ak_bootstrap.dll"
        mod_src = root / "ak-native" / "build" / "ak_mod.dll"
        illust_dir = root / "assets" / "custom_illusts"
        if not boot_src.is_file() or not mod_src.is_file():
            raise SystemExit("err: ak_bootstrap.dll or ak_mod.dll missing in ak-native/build")
        boot_tmp = _stage_tmp(boot_dst, "stage")
        shutil.copy2(boot_src, boot_tmp)
        if parse_valid_pe64(boot_tmp) is None:
            boot_tmp.unlink(missing_ok=True)
            raise SystemExit("err: staged ak_bootstrap.dll failed x64 PE validation")
        staged_replacements.append((boot_tmp, boot_dst))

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
        ini_tmp = _stage_tmp(ini_dst, "stage")
        ini_tmp.write_bytes(ini_text.encode("utf-8"))
        staged_replacements.append((ini_tmp, ini_dst))
        installed_files.append({
            "name": "ak_bootstrap.dll",
            "sha256": sha256_file(boot_tmp),
            "kind": "dll",
        })
        installed_files.append({
            "name": "ak_native.ini",
            "sha256": sha256_file(ini_tmp),
            "kind": "config",
        })

    # Phase 2: Build and verify the replacement victim DLL before committing anything.
    cfg = lief.PE.Builder.config_t()
    cfg.imports = True
    cfg.tls = False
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

    # Phase 3: Commit dependencies first, then commit victim DLL, with full rollback on error.
    commit_plan = list(staged_replacements) + [(victim_tmp, victim)]
    for tmp_src, live_dst in commit_plan:
        rb_copy: Path | None = None
        if live_dst.is_file():
            rb_copy = _stage_tmp(live_dst, "rollback")
            shutil.copy2(live_dst, rb_copy)
        rollback_backups.append((live_dst, rb_copy))
        os.replace(tmp_src, live_dst)
except BaseException:
    for tmp_src, _ in staged_replacements:
        tmp_src.unlink(missing_ok=True)
    victim_tmp.unlink(missing_ok=True)
    for live_dst, rb_copy in reversed(rollback_backups):
        try:
            if rb_copy is not None and rb_copy.is_file():
                os.replace(rb_copy, live_dst)
            elif rb_copy is None:
                live_dst.unlink(missing_ok=True)
        except OSError:
            pass
    for _, rb_copy in rollback_backups:
        if rb_copy is not None:
            rb_copy.unlink(missing_ok=True)
    raise
else:
    for _, rb_copy in rollback_backups:
        if rb_copy is not None:
            rb_copy.unlink(missing_ok=True)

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

# Phase 4: ONLY after victim DLL & new manifest are committed, remove obsolete dependencies
# that were strictly owned by the previous valid manifest with matching SHA-256 hashes.
obsolete_candidates: list[Path] = []
if not need_frida:
    obsolete_candidates.append(frida_dst)
if not need_native:
    obsolete_candidates.extend([boot_dst, ini_dst])

for obs in obsolete_candidates:
    if not obs.is_file():
        continue
    if not prev_manifest_valid:
        print(f"[WARN] Skipping removal of {obs.name}: no valid previous patch manifest to verify ownership")
        continue
    prev_entry = prev_manifest_entries.get(obs.name.lower())
    if not prev_entry:
        print(f"[WARN] Skipping removal of {obs.name}: not owned by previous patch manifest")
        continue
    expected_sha = prev_entry.get("sha256", "")
    if not expected_sha:
        print(f"[WARN] Skipping removal of {obs.name}: previous manifest entry has no SHA-256 hash")
        continue
    actual_sha = sha256_file(obs).lower()
    if actual_sha != expected_sha:
        print(f"[WARN] Skipping removal of {obs.name}: SHA-256 mismatch (preserving modified/unrelated file)")
        continue
    obs.unlink()
    print(f"[OK] Removed obsolete dependency: {obs.name}")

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
