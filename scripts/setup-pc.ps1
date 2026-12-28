param(
    [string]$ExePath = "",
    [ValidateSet("Both", "Frida", "Native")]
    [string]$Mode = "Both",
    [switch]$DisableImgui
)

# Patches the Windows PC Arknights client (Official or Bilibili) by modifying
# hgdownloadsdk.dll's PE import table from a preserved hgdownloadsdk.dll.bak backup.
# Modes:
#   Both   (default): imports florida-17.9.1.dll (proxy) + ak_bootstrap.dll (native ImGui GM + illust fallback + IL2CPP toolbox)
#   Frida           : imports florida-17.9.1.dll only
#   Native          : imports ak_bootstrap.dll only (zero Frida)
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
$NeedNative = ($Mode -eq "Both" -or $Mode -eq "Native")

if ($NeedNative) {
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

Write-Host "==> Patching Windows PC client (Mode=$Mode): $ResolvedExe" -ForegroundColor Cyan

$EnableImguiInt = if ($DisableImgui) { 0 } else { 1 }
$PatchScript = @'
import lzma
import shutil
import sys
from pathlib import Path
import lief

ak_exe = Path(sys.argv[1])
mode = sys.argv[2]
root = Path(sys.argv[3])
enable_imgui = int(sys.argv[4])

game_dir = ak_exe.parent
victim = game_dir / "hgdownloadsdk.dll"
bak = game_dir / "hgdownloadsdk.dll.bak"
if not victim.is_file() and not bak.is_file():
    raise SystemExit(f"err: hgdownloadsdk.dll not found in {game_dir}")
if not bak.is_file():
    shutil.copy2(victim, bak)

pe = lief.PE.parse(bak)
if pe is None:
    raise SystemExit(f"err: failed to parse {bak}")

need_frida = mode in ("Both", "Frida")
need_native = mode in ("Both", "Native")

frida_dll_name = "florida-17.9.1.dll"
frida_dst = game_dir / frida_dll_name
if need_frida:
    frida_xz = root / "client" / "frida-gadget" / "frida-gadget-17.9.1-windows-x86_64.dll.xz"
    if not frida_xz.is_file():
        raise SystemExit(f"err: missing {frida_xz}")
    with lzma.open(frida_xz) as f:
        frida_dst.write_bytes(f.read())
    imp = pe.add_import(frida_dll_name)
    imp.add_entry("_frida_application_query_options_deserialize")
elif frida_dst.is_file():
    frida_dst.unlink()

boot_dst = game_dir / "ak_bootstrap.dll"
ini_dst = game_dir / "ak_native.ini"
if need_native:
    boot_src = root / "ak-native" / "build" / "ak_bootstrap.dll"
    mod_src = root / "ak-native" / "build" / "ak_mod.dll"
    illust_dir = root / "assets" / "custom_illusts"
    if not boot_src.is_file() or not mod_src.is_file():
        raise SystemExit("err: ak_bootstrap.dll or ak_mod.dll missing in ak-native/build")
    shutil.copy2(boot_src, boot_dst)
    imp = pe.add_import("ak_bootstrap.dll")
    imp.add_entry("_ak_bootstrap_init")
    enable_net_redirect = 1 if mode == "Native" else 0
    ini_text = (
        "[native]\n"
        "server_url=http://127.0.0.1:8443\n"
        "admin_url=http://127.0.0.1:8444\n"
        f"enable_imgui={enable_imgui}\n"
        f"enable_net_redirect={enable_net_redirect}\n"
        "redirect_asset=0\n"
        "net_bypass_hosts=\n"
        "enable_illust_fallback=1\n"
        "enable_battle_trainer=1\n"
        f"mod_dll_path={mod_src.resolve()}\n"
        f"custom_illust_dir={illust_dir.resolve()}\n"
        "native_delay_ms=1500\n"
        "toggle_key=45\n"
    )
    ini_dst.write_text(ini_text, encoding="utf-8")
else:
    for p in (boot_dst, ini_dst):
        if p.is_file():
            p.unlink()

cfg = lief.PE.Builder.config_t()
cfg.imports = True
cfg.tls = False
pe.write(victim, config=cfg)

# Record target exe path for both root scripts and OpenBachelorC
(root / "ak_exe_filepath.txt").write_text(str(ak_exe), encoding="utf-8")
client_txt = root / "client" / "ak_exe_filepath.txt"
if client_txt.parent.is_dir():
    client_txt.write_text(str(ak_exe), encoding="utf-8")

# Verify written PE imports
check = lief.PE.parse(victim)
imps = [i.name.lower() for i in check.imports]
print(f"[OK] Patched {victim} (backup preserved: {bak.name})")
print(f"[OK] Imported DLLs: {[n for n in (frida_dll_name, 'ak_bootstrap.dll') if n in imps]}")
if need_native:
    print(f"[OK] Wrote {ini_dst} (hot-reload points to ak-native/build/ak_mod.dll, enable_imgui={enable_imgui})")
'@

$PatchScript | & $ServerPy - $ResolvedExe $Mode $Root $EnableImguiInt
if ($LASTEXITCODE -ne 0) { throw "setup-pc patch failed" }
