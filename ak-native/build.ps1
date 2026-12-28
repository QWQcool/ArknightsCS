# build.ps1 — Build Scheme C Improved Dual-DLLs (ak_bootstrap.dll + ak_mod.dll)
# ============================================================================
# Usage:
#   .\ak-native\build.ps1                    # Incremental build of both DLLs
#   .\ak-native\build.ps1 -Clean             # Clean rebuild of both DLLs
#   .\ak-native\build.ps1 -Target Bootstrap  # Build ak_bootstrap.dll only
#   .\ak-native\build.ps1 -Target Mod        # Build ak_mod.dll only
# ============================================================================
param(
    [switch]$Clean,
    [ValidateSet("All", "Bootstrap", "Mod")]
    [string]$Target = "All"
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$RepoRoot        = Split-Path -Parent $PSScriptRoot
$SetupToolchain  = Join-Path $RepoRoot "scripts\setup-toolchain.ps1"
$BuildDir        = Join-Path $PSScriptRoot "build"
$ObjImGuiDir     = Join-Path $BuildDir "obj\imgui"
$ObjBootDir      = Join-Path $BuildDir "obj\bootstrap"
$ObjModDir       = Join-Path $BuildDir "obj\mod"

$Il2CppDir       = "il2cpp_core"
$ImGuiDir        = "third_party/imgui/imgui-1.91.0"

if (-not (Test-Path "$ImGuiDir/imgui.cpp")) {
    throw "ImGui source not found at $ImGuiDir"
}
if (-not (Test-Path "$Il2CppDir/src/il2cpp/il2cpp_api.cpp")) {
    throw "il2cpp_core source not found at $Il2CppDir"
}

# ---- Resolve toolchain via scripts/setup-toolchain.ps1 ----
$tcJson = (& $SetupToolchain -EmitJson | Out-String).Trim()
if (-not $tcJson) {
    throw "Failed to resolve C/C++ toolchain via $SetupToolchain"
}
$tc = $tcJson | ConvertFrom-Json
Write-Host "[build] Toolchain: $($tc.kind) $($tc.version) ($($tc.source)) -> $($tc.target)" -ForegroundColor Cyan

if ($Clean) {
    if (Test-Path $BuildDir) { Remove-Item -Recurse -Force $BuildDir }
}
New-Item -ItemType Directory -Force -Path $BuildDir, $ObjImGuiDir, $ObjBootDir, $ObjModDir | Out-Null

# ---- Compiler wrapper helpers ----
function Invoke-Compile {
    param(
        [string]$Label,
        [string]$Lang,       # "cpp" or "c"
        [string]$Src,
        [string]$Obj,
        [string[]]$Flags,
        [string[]]$Includes,
        [datetime]$NewestHeaderTime
    )

    $newestDep = (Get-Item $Src).LastWriteTime
    if ($NewestHeaderTime -gt $newestDep) { $newestDep = $NewestHeaderTime }
    $srcDir = Split-Path -Parent $Src
    if ($srcDir -and (Test-Path $srcDir)) {
        foreach ($h in (Get-ChildItem -Path $srcDir -Filter *.h -File -ErrorAction SilentlyContinue)) {
            if ($h.LastWriteTime -gt $newestDep) { $newestDep = $h.LastWriteTime }
        }
    }

    if ((Test-Path $Obj) -and ((Get-Item $Obj).LastWriteTime -ge $newestDep)) {
        Write-Host "  skip  $Label" -ForegroundColor DarkGray
        return
    }

    Write-Host "  CC    $Label" -ForegroundColor Cyan
    if ($tc.kind -eq "zig") {
        $sub = if ($Lang -eq "c") { "cc" } else { "c++" }
        $out = & $tc.zig $sub "-target" $tc.target @Flags @Includes "-c" $Src "-o" $Obj 2>&1 | Out-String
    } else {
        $exe = if ($Lang -eq "c") { $tc.cc } else { $tc.cxx }
        $out = & $exe @Flags @Includes "-c" $Src "-o" $Obj 2>&1 | Out-String
    }
    if ($out.Trim()) { Write-Host $out.TrimEnd() }
    if ($LASTEXITCODE -ne 0) {
        throw "Compile failed for $Label ($Src)"
    }
}

function Invoke-LinkDll {
    param(
        [string]$OutDll,
        [string[]]$Objs,
        [string]$DefFile,
        [string[]]$LinkFlags,
        [string[]]$Libs
    )

    $defArg = (Resolve-Path $DefFile).Path
    $newestInput = (Get-Item $defArg).LastWriteTime
    $buildScriptTime = (Get-Item (Join-Path $PSScriptRoot "build.ps1")).LastWriteTime
    if ($buildScriptTime -gt $newestInput) { $newestInput = $buildScriptTime }
    foreach ($obj in $Objs) {
        if (-not (Test-Path $obj)) {
            $newestInput = [datetime]::MaxValue
            break
        }
        $objTime = (Get-Item $obj).LastWriteTime
        if ($objTime -gt $newestInput) { $newestInput = $objTime }
    }
    if ((Test-Path $OutDll) -and ((Get-Item $OutDll).LastWriteTime -ge $newestInput)) {
        Write-Host "  skip  LINK $(Split-Path -Leaf $OutDll)" -ForegroundColor DarkGray
        return
    }

    Write-Host "  LINK  $(Split-Path -Leaf $OutDll)" -ForegroundColor Magenta
    if ($tc.kind -eq "zig") {
        $out = & $tc.zig "c++" "-target" $tc.target "-shared" "-o" $OutDll @Objs @LinkFlags $defArg @Libs 2>&1 | Out-String
    } else {
        $out = & $tc.cxx "-shared" "-o" $OutDll @Objs @LinkFlags $defArg @Libs 2>&1 | Out-String
    }
    if ($out.Trim()) { Write-Host $out.TrimEnd() }
    if ($LASTEXITCODE -ne 0) {
        throw "Link failed for $OutDll"
    }
}

function Get-NewestTime([string[]]$Paths) {
    $newest = [datetime]::MinValue
    foreach ($p in $Paths) {
        if (-not (Test-Path $p)) { continue }
        $item = Get-Item $p
        if ($item.PSIsContainer) {
            foreach ($f in (Get-ChildItem -Path $p -Filter *.h -File -Recurse -ErrorAction SilentlyContinue)) {
                if ($f.LastWriteTime -gt $newest) { $newest = $f.LastWriteTime }
            }
        } else {
            if ($item.LastWriteTime -gt $newest) { $newest = $item.LastWriteTime }
        }
    }
    return $newest
}

# ---- Header timestamp anchors (prevent struct/ABI drift across TUs) ----
$ImGuiHdrTime = Get-NewestTime @($ImGuiDir)
$SharedHdrTime = Get-NewestTime @("src/shared", $ImGuiDir)
$BootHdrTime = Get-NewestTime @("src/shared", "src/bootstrap", $ImGuiDir)
$ModHdrTime = Get-NewestTime @("src/shared", "src/mod", "$Il2CppDir/src", $ImGuiDir)

# ---- Toolchain-specific warning/macro hygiene ----
$WinVerDef = if ($tc.kind -eq "zig") { @() } else { @("-D_WIN32_WINNT=0x0601") }
$ClangWarn = if ($tc.kind -eq "zig") { @("-Wno-nontrivial-memcall", "-Wno-uninitialized-const-pointer") } else { @() }

# ---- Common ImGui Core Flags (IDENTICAL across both DLLs for ABI parity!) ----
$ImGuiFlags = @(
    "-O2", "-std=c++17", "-Wall", "-Wno-unused-function",
    "-fno-exceptions", "-fno-rtti", "-ffunction-sections", "-fdata-sections",
    "-DWIN32_LEAN_AND_MEAN", "-DUNICODE", "-D_UNICODE"
) + $WinVerDef + $ClangWarn
$ImGuiInc = @("-I$ImGuiDir", "-Isrc/shared")

$imguiCoreUnits = [ordered]@{
    "imgui"         = "$ImGuiDir/imgui.cpp"
    "imgui_draw"    = "$ImGuiDir/imgui_draw.cpp"
    "imgui_widgets" = "$ImGuiDir/imgui_widgets.cpp"
    "imgui_tables"  = "$ImGuiDir/imgui_tables.cpp"
}

$imguiCoreObjs = @()
foreach ($name in $imguiCoreUnits.Keys) {
    $obj = Join-Path $ObjImGuiDir "$name.o"
    $imguiCoreObjs += $obj
    Invoke-Compile -Label "imgui/$name" -Lang "cpp" -Src $imguiCoreUnits[$name] -Obj $obj `
                   -Flags $ImGuiFlags -Includes $ImGuiInc -NewestHeaderTime $ImGuiHdrTime
}

$builtTargets = @()

# ============================================================================
#  Target 1: ak_bootstrap.dll (lean, no STL, static CRT/libgcc)
# ============================================================================
if ($Target -eq "All" -or $Target -eq "Bootstrap") {
    $BootFlags = @(
        "-O2", "-std=c++17", "-Wall", "-Wno-unused-function",
        "-fno-exceptions", "-fno-rtti", "-ffunction-sections", "-fdata-sections",
        "-DWIN32_LEAN_AND_MEAN", "-DUNICODE", "-D_UNICODE"
    ) + $WinVerDef + $ClangWarn
    $BootInc = @("-I$ImGuiDir", "-Isrc/shared", "-Isrc/bootstrap")

    $bootUnits = [ordered]@{
        "boot_main"       = "src/bootstrap/boot_main.cpp"
        "boot_config"     = "src/bootstrap/boot_config.cpp"
        "boot_detour"     = "src/bootstrap/boot_detour.cpp"
        "qt_net_hook"     = "src/bootstrap/qt_net_hook.cpp"
        "mod_loader"      = "src/bootstrap/mod_loader.cpp"
        "exit_guard"      = "src/bootstrap/exit_guard.cpp"
        "log_buffer"      = "src/bootstrap/log_buffer.cpp"
        "imgui_overlay"   = "src/bootstrap/ui/imgui_overlay.cpp"
        "log_panel"       = "src/bootstrap/ui/log_panel.cpp"
        "imgui_impl_dx11" = "$ImGuiDir/backends/imgui_impl_dx11.cpp"
    }

    $bootObjs = @() + $imguiCoreObjs
    foreach ($name in $bootUnits.Keys) {
        $obj = Join-Path $ObjBootDir "$name.o"
        $bootObjs += $obj
        Invoke-Compile -Label "boot/$name" -Lang "cpp" -Src $bootUnits[$name] -Obj $obj `
                       -Flags $BootFlags -Includes $BootInc -NewestHeaderTime $BootHdrTime
    }

    $bootOut = Join-Path $BuildDir "ak_bootstrap.dll"
    $bootLinkFlags = if ($tc.kind -eq "zig") {
        @("-Wl,--gc-sections", "-Wl,--subsystem,windows", "-s")
    } else {
        @("-static", "-Wl,--gc-sections", "-Wl,--exclude-all-symbols", "-Wl,--subsystem,windows", "-s")
    }
    $bootLibs = @("-ld3d11", "-ldxgi", "-lgdi32", "-luser32")
    Invoke-LinkDll -OutDll $bootOut -Objs $bootObjs -DefFile "src/bootstrap/ak_bootstrap.def" `
                   -LinkFlags $bootLinkFlags -Libs $bootLibs
    $builtTargets += $bootOut
}

# ============================================================================
#  Target 2: ak_mod.dll (full C++20 STL + il2cpp_core + WinHTTP + Toolbox)
# ============================================================================
if ($Target -eq "All" -or $Target -eq "Mod") {
    $ModFlags = @(
        "-O2", "-std=c++20", "-Wall", "-Wno-unused-function",
        "-ffunction-sections", "-fdata-sections",
        "-DWIN32_LEAN_AND_MEAN", "-DUNICODE", "-D_UNICODE"
    ) + $WinVerDef + $ClangWarn
    $ModCFlags = @(
        "-O2", "-std=c11", "-Wall", "-ffunction-sections", "-fdata-sections",
        "-DWIN32_LEAN_AND_MEAN"
    ) + $WinVerDef
    $ModInc = @("-I$Il2CppDir/src", "-I$ImGuiDir", "-Isrc/shared", "-Isrc/mod")

    $modUnits = [ordered]@{
        # ---- il2cpp_core ----
        "il2cpp_api"            = @{ lang = "cpp"; src = "$Il2CppDir/src/il2cpp/il2cpp_api.cpp" }
        "il2cpp_runtime"        = @{ lang = "cpp"; src = "$Il2CppDir/src/il2cpp/il2cpp_runtime.cpp" }
        "il2cpp_hook"           = @{ lang = "cpp"; src = "$Il2CppDir/src/hook/il2cpp_hook.cpp" }
        "il2cpp_module_windows" = @{ lang = "c";   src = "$Il2CppDir/src/platform/il2cpp_module_windows.c" }
        # ---- ArknightsCS modular features ----
        "mod_main"              = @{ lang = "cpp"; src = "src/mod/mod_main.cpp" }
        "net_redirect"          = @{ lang = "cpp"; src = "src/mod/net_redirect.cpp" }
        "illust_fallback"       = @{ lang = "cpp"; src = "src/mod/illust_fallback.cpp" }
        "battle_trainer"        = @{ lang = "cpp"; src = "src/mod/battle_trainer.cpp" }
        "operator_mod_runtime"  = @{ lang = "cpp"; src = "src/mod/operator_mod_runtime.cpp" }
        "dps_meter"             = @{ lang = "cpp"; src = "src/mod/dps_meter.cpp" }
        "story_injector"        = @{ lang = "cpp"; src = "src/mod/story_injector.cpp" }
        "level_injector"        = @{ lang = "cpp"; src = "src/mod/level_injector.cpp" }
        "local_bridge"          = @{ lang = "cpp"; src = "src/mod/local_bridge.cpp" }
        "admin_client"          = @{ lang = "cpp"; src = "src/mod/admin_client.cpp" }
        "gm_store"              = @{ lang = "cpp"; src = "src/mod/gm_store.cpp" }
        "director_store"        = @{ lang = "cpp"; src = "src/mod/director_store.cpp" }
        "toolbox_bridge"        = @{ lang = "cpp"; src = "src/mod/toolbox_bridge.cpp" }
        "ak_panel"              = @{ lang = "cpp"; src = "src/mod/ui/ak_panel.cpp" }
        "director_tab"          = @{ lang = "cpp"; src = "src/mod/ui/director_tab.cpp" }
        # ---- Vendored il2cpp-mod-template core/* ----
        "core_paths"            = @{ lang = "cpp"; src = "src/mod/core/paths.cpp" }
        "core_taskbus"          = @{ lang = "cpp"; src = "src/mod/core/taskbus.cpp" }
        "core_guard"            = @{ lang = "cpp"; src = "src/mod/core/guard.cpp" }
        "core_reflect"          = @{ lang = "cpp"; src = "src/mod/core/reflect.cpp" }
        "core_inspect"          = @{ lang = "cpp"; src = "src/mod/core/inspect.cpp" }
        "core_invoke"           = @{ lang = "cpp"; src = "src/mod/core/invoke.cpp" }
        "core_gcobj"            = @{ lang = "cpp"; src = "src/mod/core/gcobj.cpp" }
        "core_config"           = @{ lang = "cpp"; src = "src/mod/core/config.cpp" }
        "core_hotkey"           = @{ lang = "cpp"; src = "src/mod/core/hotkey.cpp" }
        "core_dumper"           = @{ lang = "cpp"; src = "src/mod/core/dumper.cpp" }
        # ---- Vendored il2cpp-mod-template panels/* ----
        "panel_classbrowser"    = @{ lang = "cpp"; src = "src/mod/panels/classbrowser.cpp" }
        "panel_objects"         = @{ lang = "cpp"; src = "src/mod/panels/objects.cpp" }
        "panel_invoke"          = @{ lang = "cpp"; src = "src/mod/panels/invoke.cpp" }
        "panel_watch"           = @{ lang = "cpp"; src = "src/mod/panels/watch.cpp" }
        "panel_hotkeys"         = @{ lang = "cpp"; src = "src/mod/panels/hotkeys.cpp" }
        "panel_dumper"          = @{ lang = "cpp"; src = "src/mod/panels/dumper.cpp" }
    }

    $modObjs = @() + $imguiCoreObjs
    foreach ($name in $modUnits.Keys) {
        $u = $modUnits[$name]
        $obj = Join-Path $ObjModDir "$name.o"
        $modObjs += $obj
        $fl = if ($u.lang -eq "c") { $ModCFlags } else { $ModFlags }
        Invoke-Compile -Label "mod/$name" -Lang $u.lang -Src $u.src -Obj $obj `
                       -Flags $fl -Includes $ModInc -NewestHeaderTime $ModHdrTime
    }

    $modOut = Join-Path $BuildDir "ak_mod.dll"
    $modLinkFlags = if ($tc.kind -eq "zig") {
        @("-Wl,--gc-sections", "-Wl,--subsystem,windows", "-s")
    } else {
        @("-static", "-Wl,--gc-sections", "-Wl,--exclude-all-symbols", "-Wl,--subsystem,windows", "-s")
    }
    $modLibs = @("-lwinhttp", "-lws2_32", "-lole32", "-luser32", "-lgdi32", "-lshell32")
    Invoke-LinkDll -OutDll $modOut -Objs $modObjs -DefFile "src/mod/ak_mod.def" `
                   -LinkFlags $modLinkFlags -Libs $modLibs
    $builtTargets += $modOut
}

Write-Host ""
Write-Host "[OK] Build succeeded:" -ForegroundColor Green
foreach ($outFile in $builtTargets) {
    $sz = (Get-Item $outFile).Length
    Write-Host ("  - {0}  ({1:N1} KB)" -f $outFile, ($sz / 1KB)) -ForegroundColor Green
}
