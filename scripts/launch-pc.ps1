[CmdletBinding()]
param(
    [string]$ExePath = "",
    [ValidateSet("Both", "Frida", "Native", "Standalone")]
    [string]$Mode = "Both",
    [string]$HostAddr = "",
    [int]$Port = 0,
    [int]$AdminPort = 0,
    [switch]$NoAdmin,
    [switch]$DisableImgui,
    [switch]$NoBattleTrainer,
    [switch]$Reload,
    [switch]$NoProxy,
    [switch]$DumpJson,
    [switch]$NoCli,
    [switch]$NoIllustFallback,
    [switch]$SelfTestIllust,
    [switch]$KeepServer,
    [switch]$CheckOnly,
    [switch]$CheckSymbols,
    [switch]$SkipSetupCheck
)

$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $Root "ak-server"
$ClientDir = Join-Path $Root "client"
$NativeBuildDir = Join-Path $Root "ak-native\build"
$ServerPy = Join-Path $ServerDir ".venv\Scripts\python.exe"
$ClientPy = Join-Path $ClientDir ".venv\Scripts\python.exe"
$SetupScript = Join-Path $Root "scripts\setup.ps1"
$SetupPcScript = Join-Path $Root "scripts\setup-pc.ps1"
$StartServerScript = Join-Path $Root "scripts\start-server.ps1"
$StartClientScript = Join-Path $Root "scripts\start-client-pc.ps1"
$SyncGamedataScript = Join-Path $Root "scripts\sync-gamedata.py"
$BuildNativeScript = Join-Path $Root "scripts\build-native.ps1"
$RootSavedExeFile = Join-Path $Root "ak_exe_filepath.txt"
$ClientSavedExeFile = Join-Path $ClientDir "ak_exe_filepath.txt"
$ServerConfigFile = Join-Path $ServerDir "conf\config.json"
$ClientConfigFile = Join-Path $ClientDir "conf\config.json"
$SetupPcPy = Join-Path $ClientDir "src\launcher\openbachelorc\setup_pc.py"
$PcConstPy = Join-Path $ClientDir "src\launcher\openbachelorc\pc_const.py"
$NativeBootDll = Join-Path $NativeBuildDir "ak_bootstrap.dll"
$NativeModDll = Join-Path $NativeBuildDir "ak_mod.dll"

$CanonicalModeMap = @{
    "both"       = "Both"
    "frida"      = "Frida"
    "native"     = "Native"
    "standalone" = "Standalone"
}
$modeKey = if ($null -ne $Mode) { $Mode.Trim().ToLowerInvariant() } else { "" }
if (-not $CanonicalModeMap.ContainsKey($modeKey)) {
    throw "无效的 -Mode '$Mode'，仅支持: Both, Frida, Native, Standalone。"
}
$Mode = $CanonicalModeMap[$modeKey]

$IsStandalone = ($Mode -ceq "Standalone")
$NeedFrida = ($Mode -ceq "Both" -or $Mode -ceq "Frida")
$NeedNative = ($Mode -ceq "Both" -or $Mode -ceq "Native" -or $IsStandalone)
$CustomIllustDir = Join-Path $Root "assets\custom_illusts"
$RuntimePortsDir = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)) "ArknightsCS"
$RuntimePortsFile = Join-Path $RuntimePortsDir "runtime_ports.json"
$WroteRuntimePorts = $false

function Get-PowerShellExe {
    $pwshCmd = Get-Command pwsh -ErrorAction SilentlyContinue
    if ($pwshCmd -and $pwshCmd.Source) {
        return $pwshCmd.Source
    }
    return "powershell.exe"
}

function Normalize-PathString([string]$PathValue) {
    if ([string]::IsNullOrWhiteSpace($PathValue)) {
        return ""
    }
    try {
        return [System.IO.Path]::GetFullPath($PathValue.Trim().Trim('"'))
    } catch {
        return $PathValue.Trim().Trim('"')
    }
}

function Get-ClientType([string]$Exe) {
    if ($Exe -match "bilibili") {
        return "Bilibili PC"
    }
    return "Official/Windows PC"
}

function Read-SavedExePath([string]$FilePath) {
    if (Test-Path -LiteralPath $FilePath -PathType Leaf) {
        $raw = (Get-Content -LiteralPath $FilePath -Raw -Encoding UTF8 -ErrorAction SilentlyContinue)
        if (-not [string]::IsNullOrWhiteSpace($raw)) {
            return $raw.Trim().Trim('"')
        }
    }
    return ""
}

function Read-AnySavedExePath {
    foreach ($candidate in @($RootSavedExeFile, $ClientSavedExeFile)) {
        $val = Read-SavedExePath -FilePath $candidate
        if (-not [string]::IsNullOrWhiteSpace($val)) {
            return @{ Path = $val; Source = (Split-Path -Leaf $candidate) }
        }
    }
    return @{ Path = ""; Source = "" }
}

function Test-ValidLocalArknightsExe([string]$PathValue) {
    if ([string]::IsNullOrWhiteSpace($PathValue)) {
        return $false
    }
    $trimmed = $PathValue.Trim().Trim('"')
    if ($trimmed.StartsWith("\\") -or $trimmed.StartsWith("//")) {
        return $false
    }
    if (-not (Test-Path -LiteralPath $trimmed -PathType Leaf)) {
        return $false
    }
    try {
        $item = Get-Item -LiteralPath $trimmed -Force -ErrorAction Stop
        if ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
            return $false
        }
        $resolved = (Resolve-Path -LiteralPath $trimmed -ErrorAction Stop).Path
        if ($resolved.StartsWith("\\") -or $resolved.StartsWith("//")) {
            return $false
        }
        return ((Split-Path -Leaf $resolved) -ieq "Arknights.exe")
    } catch {
        return $false
    }
}

function Find-ArknightsExe([string]$ExplicitPath) {
    # 1. Explicit -ExePath
    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        if (-not (Test-ValidLocalArknightsExe $ExplicitPath)) {
            throw "指定的 Arknights.exe 无效（必须为本地常规 Arknights.exe 文件）: $ExplicitPath"
        }
        $resolved = (Resolve-Path -LiteralPath $ExplicitPath).Path
        return @{ Path = $resolved; Source = "参数 -ExePath" }
    }

    # 2. Saved path in ak_exe_filepath.txt or client/ak_exe_filepath.txt
    foreach ($entry in @(
        @{ File = $RootSavedExeFile; Label = "ak_exe_filepath.txt" },
        @{ File = $ClientSavedExeFile; Label = "client/ak_exe_filepath.txt" }
    )) {
        $saved = Read-SavedExePath -FilePath $entry.File
        if (Test-ValidLocalArknightsExe $saved) {
            $resolved = (Resolve-Path -LiteralPath $saved).Path
            return @{ Path = $resolved; Source = $entry.Label }
        }
    }

    # 3. Windows Uninstall Registry
    $regRoots = @(
        "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*",
        "HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*",
        "HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*"
    )
    foreach ($regRoot in $regRoots) {
        $entries = Get-ItemProperty -Path $regRoot -ErrorAction SilentlyContinue
        foreach ($entry in $entries) {
            $displayName = [string]$entry.DisplayName
            $installLoc = [string]$entry.InstallLocation
            $isMatch = ($displayName -match "Arknights|明日方舟|Hypergryph|鹰角") -or ($installLoc -match "Arknights")
            if (-not $isMatch -or [string]::IsNullOrWhiteSpace($installLoc)) {
                continue
            }
            $baseDir = $installLoc.Trim().Trim('"').TrimEnd('\', '/')
            $candidates = @(
                (Join-Path $baseDir "games\Arknights\Arknights.exe"),
                (Join-Path $baseDir "Arknights.exe")
            )
            foreach ($cand in $candidates) {
                if (Test-ValidLocalArknightsExe $cand) {
                    $resolved = (Resolve-Path -LiteralPath $cand).Path
                    return @{ Path = $resolved; Source = "注册表 ($displayName)" }
                }
            }
        }
    }

    # 4. Common install paths across all local FileSystem drives
    $relPaths = @(
        "Program Files\Arknights bilibili\games\Arknights\Arknights.exe",
        "Program Files\Hypergryph Launcher\games\Arknights\Arknights.exe",
        "Program Files (x86)\Arknights bilibili\games\Arknights\Arknights.exe",
        "Program Files (x86)\Hypergryph Launcher\games\Arknights\Arknights.exe",
        "Arknights bilibili\games\Arknights\Arknights.exe",
        "Hypergryph Launcher\games\Arknights\Arknights.exe",
        "Games\Arknights\Arknights.exe",
        "Arknights\Arknights.exe"
    )
    $drives = Get-PSDrive -PSProvider FileSystem -ErrorAction SilentlyContinue
    foreach ($drive in $drives) {
        if ([string]::IsNullOrWhiteSpace($drive.Root)) {
            continue
        }
        foreach ($rel in $relPaths) {
            $cand = Join-Path $drive.Root $rel
            if (Test-ValidLocalArknightsExe $cand) {
                $resolved = (Resolve-Path -LiteralPath $cand).Path
                return @{ Path = $resolved; Source = "常见目录扫描 ($($drive.Name):)" }
            }
        }
    }

    return $null
}

function Get-FridaAndVictimNames {
    $fridaVersion = "17.9.1"
    $victimDll = "hgdownloadsdk.dll"

    if (Test-Path -LiteralPath $SetupPcPy -PathType Leaf) {
        $setupContent = Get-Content -LiteralPath $SetupPcPy -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
        $m = [regex]::Match($setupContent, 'FRIDA_VERSION\s*=\s*"([^"]+)"')
        if ($m.Success) {
            $fridaVersion = $m.Groups[1].Value
        }
    }

    if (Test-Path -LiteralPath $PcConstPy -PathType Leaf) {
        $constContent = Get-Content -LiteralPath $PcConstPy -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
        $m2 = [regex]::Match($constContent, 'VICTIM_DLL_FILENAME\s*=\s*"([^"]+)"')
        if ($m2.Success) {
            $victimDll = $m2.Groups[1].Value
        }
    }

    return @{
        FridaVersion = $fridaVersion
        FridaDllName = "florida-$fridaVersion.dll"
        VictimDllName = $victimDll
    }
}

function Inspect-PcPatchDlls([string]$VictimPath, [string]$BackupPath, [string]$FridaName) {
    $inspectPy = @'
import json
import struct
import sys
from pathlib import Path
import lief

victim_path = Path(sys.argv[1])
bak_path = Path(sys.argv[2])
frida_name = sys.argv[3].lower()
injected_names = {frida_name, "ak_bootstrap.dll"}

def inspect_pe64(path: Path):
    res = {
        "exists": path.is_file(),
        "valid_pe64": False,
        "imports": [],
        "has_frida": False,
        "has_native": False,
        "has_injected": False,
    }
    if not path.is_file():
        return res
    try:
        size = path.stat().st_size
        if size < 4096:
            return res
        with open(path, "rb") as f:
            dos = f.read(64)
            if len(dos) < 64 or dos[:2] != b"MZ":
                return res
            e_lfanew = struct.unpack_from("<I", dos, 0x3C)[0]
            if e_lfanew < 0x40 or e_lfanew + 24 > size:
                return res
            f.seek(e_lfanew)
            pe_hdr = f.read(6)
            if len(pe_hdr) < 6 or pe_hdr[:4] != b"PE\x00\x00":
                return res
            if struct.unpack_from("<H", pe_hdr, 4)[0] != 0x8664:
                return res
        pe_obj = lief.PE.parse(path)
        if pe_obj is None or not str(pe_obj.header.machine).endswith("AMD64"):
            return res
        imps = sorted({(imp.name or "").lower() for imp in pe_obj.imports if imp.name})
        has_frida = frida_name in imps
        has_native = "ak_bootstrap.dll" in imps
        has_injected = any(
            n in injected_names or n.startswith("florida-") or n.startswith("frida-")
            for n in imps
        )
        res.update({
            "valid_pe64": True,
            "imports": imps,
            "has_frida": has_frida,
            "has_native": has_native,
            "has_injected": has_injected,
        })
    except Exception:
        pass
    return res

print(json.dumps({
    "victim": inspect_pe64(victim_path),
    "backup": inspect_pe64(bak_path),
}))
'@
    $jsonOut = $inspectPy | & $ServerPy - $VictimPath $BackupPath $FridaName
    if ($LASTEXITCODE -ne 0 -or [string]::IsNullOrWhiteSpace(($jsonOut | Out-String))) {
        throw "PE 导入表校验脚本执行失败，无法验证 $VictimPath / $BackupPath。"
    }
    return (($jsonOut | Out-String).Trim() | ConvertFrom-Json)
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
        Write-Warning "同步更新补丁清单 INI 哈希失败: $_"
    }
}

function Write-RuntimePortsState([string]$ServerHostVal, [int]$ServerPortVal, [int]$AdminPortVal, [bool]$AdminEnabledVal, [int]$ServerPidVal, [int]$AdminPidVal) {
    $effectiveAdmin = if ($AdminEnabledVal) { $AdminPortVal } else { 0 }
    try {
        New-Item -ItemType Directory -Path $RuntimePortsDir -Force | Out-Null
        $payload = [ordered]@{
            schema        = 1
            server_host   = $ServerHostVal
            server_port   = $ServerPortVal
            admin_port    = $effectiveAdmin
            admin_enabled = $AdminEnabledVal
            server_pid    = $ServerPidVal
            admin_pid     = $AdminPidVal
            launcher_pid  = $PID
            updated_at    = [int][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
        } | ConvertTo-Json -Depth 4
        $tmpFile = Join-Path $RuntimePortsDir (".runtime_ports." + $PID + "." + [guid]::NewGuid().ToString("N") + ".tmp")
        try {
            [System.IO.File]::WriteAllText($tmpFile, $payload + "`n", (New-Object System.Text.UTF8Encoding($false)))
            if (Test-Path -LiteralPath $RuntimePortsFile -PathType Leaf) {
                [System.IO.File]::Replace($tmpFile, $RuntimePortsFile, [NullString]::Value)
            } else {
                Move-Item -LiteralPath $tmpFile -Destination $RuntimePortsFile -Force
            }
            $script:WroteRuntimePorts = $true
        } finally {
            if (Test-Path -LiteralPath $tmpFile -PathType Leaf) {
                Remove-Item -LiteralPath $tmpFile -Force -ErrorAction SilentlyContinue
            }
        }
    } catch {
        Write-Warning "写入 runtime_ports.json 失败: $_"
    }
    Write-Host "[AK_RUNTIME_PORTS] server=$ServerPortVal admin=$effectiveAdmin" -ForegroundColor DarkCyan
}

function Clear-OwnedRuntimePortsState {
    if (-not $script:WroteRuntimePorts) { return }
    if (-not (Test-Path -LiteralPath $RuntimePortsFile -PathType Leaf)) { return }
    try {
        $obj = Get-Content -LiteralPath $RuntimePortsFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ([int]$obj.launcher_pid -eq $PID) {
            Remove-Item -LiteralPath $RuntimePortsFile -Force -ErrorAction SilentlyContinue
        }
    } catch {
        # Best effort cleanup only
    }
}

function Test-DirectoryWritable([string]$DirPath) {
    $probe = Join-Path $DirPath (".akcs_write_test_" + [guid]::NewGuid().ToString("N") + ".tmp")
    try {
        [System.IO.File]::WriteAllBytes($probe, [byte[]]@())
        Remove-Item -LiteralPath $probe -Force -ErrorAction SilentlyContinue
        return $true
    } catch {
        return $false
    }
}

function Test-IsElevated {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Test-ServerReady([string]$TargetHost, [int]$TargetPort) {
    if (-not (Test-TcpOpen -TargetHost $TargetHost -TargetPort $TargetPort -TimeoutMs 150)) {
        return $false
    }
    $resp = $null
    $reader = $null
    try {
        $req = [System.Net.HttpWebRequest]::Create("http://${TargetHost}:${TargetPort}/openapi.json")
        $req.Method = "GET"
        $req.Proxy = $null
        $req.Timeout = 2000
        $req.ReadWriteTimeout = 2000
        $resp = [System.Net.HttpWebResponse]$req.GetResponse()
        if ([int]$resp.StatusCode -ne 200) {
            return $false
        }
        $reader = New-Object System.IO.StreamReader($resp.GetResponseStream(), [System.Text.Encoding]::UTF8)
        $body = $reader.ReadToEnd()
        return ($body.Contains('"/account/login"') -or $body.Contains('"/rlv2/"'))
    } catch {
        return $false
    } finally {
        if ($reader) { $reader.Close() }
        if ($resp) { $resp.Close() }
    }
}

function Test-AdminReady([int]$TargetPort) {
    if (-not (Test-TcpOpen -TargetHost "127.0.0.1" -TargetPort $TargetPort -TimeoutMs 150)) {
        return $false
    }
    $resp = $null
    $reader = $null
    try {
        $req = [System.Net.HttpWebRequest]::Create("http://127.0.0.1:${TargetPort}/api/admin/status")
        $req.Method = "GET"
        $req.Proxy = $null
        $req.Timeout = 1500
        $req.ReadWriteTimeout = 1500
        $resp = [System.Net.HttpWebResponse]$req.GetResponse()
        if ([int]$resp.StatusCode -ne 200) {
            return $false
        }
        $reader = New-Object System.IO.StreamReader($resp.GetResponseStream(), [System.Text.Encoding]::UTF8)
        $body = $reader.ReadToEnd()
        $obj = $body | ConvertFrom-Json
        return (($obj.ok -eq $true) -and ($null -ne $obj.admin_port))
    } catch {
        return $false
    } finally {
        if ($reader) { $reader.Close() }
        if ($resp) { $resp.Close() }
    }
}

function Get-PortOwner([int]$TargetPort) {
    $pattern = "^\s*TCP\s+\S+:($TargetPort)\s+\S+\s+LISTENING\s+(\d+)\s*$"
    $lines = netstat -ano -p TCP 2>$null
    foreach ($line in $lines) {
        $m = [regex]::Match([string]$line, $pattern)
        if ($m.Success) {
            $ownerPid = [int]$m.Groups[2].Value
            $proc = Get-Process -Id $ownerPid -ErrorAction SilentlyContinue
            if ($proc -and -not [string]::IsNullOrWhiteSpace($proc.ProcessName)) {
                return "$($proc.ProcessName).exe (PID $ownerPid)"
            }
            return "PID $ownerPid"
        }
    }
    return "未知进程"
}

function Test-TcpOpen([string]$TargetHost, [int]$TargetPort, [int]$TimeoutMs = 250) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect($TargetHost, $TargetPort, $null, $null)
        if (-not $iar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
            return $false
        }
        $client.EndConnect($iar)
        return $true
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

function Resolve-ActiveServerTarget([string]$TargetHost, [int]$ConfiguredPort, [bool]$ExplicitPort) {
    if ($ExplicitPort) {
        if (Test-ServerReady -TargetHost $TargetHost -TargetPort $ConfiguredPort) {
            return @{ State = "REUSE"; Port = $ConfiguredPort; ConflictPort = 0; ConflictOwner = "" }
        }
        if (Test-TcpOpen -TargetHost $TargetHost -TargetPort $ConfiguredPort) {
            $owner = Get-PortOwner -TargetPort $ConfiguredPort
            return @{ State = "CONFLICT"; Port = $ConfiguredPort; ConflictPort = $ConfiguredPort; ConflictOwner = $owner }
        }
        return @{ State = "START"; Port = $ConfiguredPort; ConflictPort = 0; ConflictOwner = "" }
    }

    $preferred = @($ConfiguredPort, 18443, 18445, 18446, 28443)
    $candidates = New-Object System.Collections.Generic.List[int]
    foreach ($p in ($preferred + (18447..18499))) {
        if (-not $candidates.Contains([int]$p)) {
            [void]$candidates.Add([int]$p)
        }
    }

    $reuseList = New-Object System.Collections.Generic.List[int]
    foreach ($p in $preferred) {
        if (-not $reuseList.Contains([int]$p)) {
            [void]$reuseList.Add([int]$p)
        }
    }
    foreach ($cand in $reuseList) {
        if (Test-ServerReady -TargetHost $TargetHost -TargetPort $cand) {
            return @{ State = "REUSE"; Port = $cand; ConflictPort = 0; ConflictOwner = "" }
        }
    }

    if (-not (Test-TcpOpen -TargetHost $TargetHost -TargetPort $ConfiguredPort)) {
        return @{ State = "START"; Port = $ConfiguredPort; ConflictPort = 0; ConflictOwner = "" }
    }

    $conflictOwner = Get-PortOwner -TargetPort $ConfiguredPort
    foreach ($cand in $candidates) {
        if ($cand -eq $ConfiguredPort) {
            continue
        }
        if (-not (Test-TcpOpen -TargetHost $TargetHost -TargetPort $cand)) {
            return @{
                State = "FALLBACK_START"
                Port = $cand
                ConflictPort = $ConfiguredPort
                ConflictOwner = $conflictOwner
            }
        }
    }

    return @{ State = "CONFLICT"; Port = $ConfiguredPort; ConflictPort = $ConfiguredPort; ConflictOwner = $conflictOwner }
}

function Resolve-ActiveAdminTarget([int]$ConfiguredAdminPort, [bool]$ExplicitAdminPort, [int]$AvoidPort) {
    if ($ExplicitAdminPort) {
        if ($ConfiguredAdminPort -eq $AvoidPort) {
            return @{ State = "CONFLICT"; Port = $ConfiguredAdminPort; ConflictPort = $ConfiguredAdminPort; ConflictOwner = "与游戏端口 $AvoidPort 重叠" }
        }
        if (Test-AdminReady -TargetPort $ConfiguredAdminPort) {
            return @{ State = "REUSE"; Port = $ConfiguredAdminPort; ConflictPort = 0; ConflictOwner = "" }
        }
        if (Test-TcpOpen -TargetHost "127.0.0.1" -TargetPort $ConfiguredAdminPort) {
            $owner = Get-PortOwner -TargetPort $ConfiguredAdminPort
            return @{ State = "CONFLICT"; Port = $ConfiguredAdminPort; ConflictPort = $ConfiguredAdminPort; ConflictOwner = $owner }
        }
        return @{ State = "START"; Port = $ConfiguredAdminPort; ConflictPort = 0; ConflictOwner = "" }
    }

    $preferred = @($ConfiguredAdminPort, 18444, 18454, 18455, 28444)
    foreach ($cand in $preferred) {
        if ($cand -eq $AvoidPort) { continue }
        if (Test-AdminReady -TargetPort $cand) {
            return @{ State = "REUSE"; Port = $cand; ConflictPort = 0; ConflictOwner = "" }
        }
    }

    if (($ConfiguredAdminPort -ne $AvoidPort) -and (-not (Test-TcpOpen -TargetHost "127.0.0.1" -TargetPort $ConfiguredAdminPort))) {
        return @{ State = "START"; Port = $ConfiguredAdminPort; ConflictPort = 0; ConflictOwner = "" }
    }

    $conflictOwner = Get-PortOwner -TargetPort $ConfiguredAdminPort
    foreach ($cand in ($preferred + (18456..18479))) {
        if ($cand -eq $ConfiguredAdminPort -or $cand -eq $AvoidPort) { continue }
        if (-not (Test-TcpOpen -TargetHost "127.0.0.1" -TargetPort $cand)) {
            return @{
                State = "FALLBACK_START"
                Port = $cand
                ConflictPort = $ConfiguredAdminPort
                ConflictOwner = $conflictOwner
            }
        }
    }

    return @{ State = "CONFLICT"; Port = $ConfiguredAdminPort; ConflictPort = $ConfiguredAdminPort; ConflictOwner = $conflictOwner }
}

function Resolve-ServerEndpoint {
    $resolvedHost = $HostAddr
    $resolvedPort = $Port
    $resolvedAdminPort = $AdminPort
    $resolvedAdminHost = ""

    foreach ($cfgFile in @($ServerConfigFile, $ClientConfigFile)) {
        if (-not (Test-Path -LiteralPath $cfgFile -PathType Leaf)) { continue }
        try {
            $cfg = Get-Content -LiteralPath $cfgFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ([string]::IsNullOrWhiteSpace($resolvedHost) -and -not [string]::IsNullOrWhiteSpace([string]$cfg.host)) {
                $resolvedHost = [string]$cfg.host
            }
            if ($resolvedPort -le 0 -and $cfg.port -gt 0) {
                $resolvedPort = [int]$cfg.port
            }
            if ($resolvedAdminPort -le 0 -and $cfg.admin_port -gt 0) {
                $resolvedAdminPort = [int]$cfg.admin_port
            }
            if ([string]::IsNullOrWhiteSpace($resolvedAdminHost) -and -not [string]::IsNullOrWhiteSpace([string]$cfg.admin_host)) {
                $resolvedAdminHost = [string]$cfg.admin_host
            }
        } catch {
            Write-Warning "读取 $cfgFile 失败，将回退默认端口。"
        }
    }

    if ([string]::IsNullOrWhiteSpace($resolvedHost)) { $resolvedHost = "127.0.0.1" }
    if ($resolvedPort -le 0) { $resolvedPort = 8443 }
    if ($resolvedAdminPort -le 0) { $resolvedAdminPort = 8444 }
    if ([string]::IsNullOrWhiteSpace($resolvedAdminHost)) { $resolvedAdminHost = "127.0.0.1" }

    return @{ Host = $resolvedHost; Port = $resolvedPort; AdminPort = $resolvedAdminPort; AdminHost = $resolvedAdminHost }
}

function Invoke-SetupPcWithOptionalElevation([string]$TargetExe, [string]$GameDirPath, [string]$GameUrl, [string]$AdminUrl, [switch]$SyncIniOnly) {
    $currentPsExe = (Get-Process -Id $PID).Path
    if (-not (Test-DirectoryWritable $GameDirPath) -and -not (Test-IsElevated)) {
        $actionLabel = if ($SyncIniOnly) { "同步 ak_native.ini 端口" } else { "执行 setup-pc.ps1" }
        Write-Host "==> 游戏目录需要管理员权限，正在请求 UAC 提权$actionLabel..." -ForegroundColor Yellow
        $elevArgs = @(
            "-NoProfile",
            "-ExecutionPolicy", "Bypass",
            "-File", "`"$SetupPcScript`"",
            "-ExePath", "`"$TargetExe`"",
            "-Mode", $Mode,
            "-ServerUrl", "`"$GameUrl`"",
            "-AdminUrl", "`"$AdminUrl`""
        )
        if ($DisableImgui) { $elevArgs += "-DisableImgui" }
        if ($NoBattleTrainer) { $elevArgs += "-NoBattleTrainer" }
        if ($SyncIniOnly) { $elevArgs += "-SyncIniOnly" }
        $elevProc = Start-Process -FilePath $currentPsExe -Verb RunAs -Wait -PassThru -ArgumentList $elevArgs
        if ($elevProc.ExitCode -ne 0) {
            throw "提权执行 setup-pc.ps1 失败 (exit=$($elevProc.ExitCode))"
        }
    } else {
        $setupPcArgs = @{
            ExePath = $TargetExe
            Mode = $Mode
            ServerUrl = $GameUrl
            AdminUrl = $AdminUrl
        }
        if ($DisableImgui) { $setupPcArgs.DisableImgui = $true }
        if ($NoBattleTrainer) { $setupPcArgs.NoBattleTrainer = $true }
        if ($SyncIniOnly) { $setupPcArgs.SyncIniOnly = $true }
        & $SetupPcScript @setupPcArgs
        if ($LASTEXITCODE -ne 0) {
            throw "setup-pc.ps1 执行失败 (exit=$LASTEXITCODE)"
        }
    }
}

function Sync-NativeIniEndpoints([string]$IniPath, [string]$GameUrl, [string]$AdminUrl, [string]$TargetExe, [string]$GameDirPath) {
    if (-not (Test-Path -LiteralPath $IniPath -PathType Leaf)) {
        throw "缺少 $IniPath，无法同步端口配置。"
    }
    $text = Get-Content -LiteralPath $IniPath -Raw -Encoding UTF8
    $updated = Set-IniKeyValue -Content $text -Key "server_url" -Value $GameUrl
    $updated = Set-IniKeyValue -Content $updated -Key "admin_url" -Value $AdminUrl
    if ($updated -ne $text) {
        if (-not (Test-DirectoryWritable $GameDirPath) -and -not (Test-IsElevated)) {
            Invoke-SetupPcWithOptionalElevation -TargetExe $TargetExe -GameDirPath $GameDirPath -GameUrl $GameUrl -AdminUrl $AdminUrl -SyncIniOnly
        } else {
            $tmpIni = Join-Path $GameDirPath (".ak_native.ini." + $PID + "." + [guid]::NewGuid().ToString("N") + ".tmp")
            try {
                [System.IO.File]::WriteAllText($tmpIni, $updated, (New-Object System.Text.UTF8Encoding($false)))
                [System.IO.File]::Replace($tmpIni, $IniPath, [NullString]::Value)
            } finally {
                if (Test-Path -LiteralPath $tmpIni -PathType Leaf) {
                    Remove-Item -LiteralPath $tmpIni -Force -ErrorAction SilentlyContinue
                }
            }
            Update-ManifestIniHash -GameDirPath $GameDirPath -IniFilePath $IniPath -GameUrlValue $GameUrl -AdminUrlValue $AdminUrl
        }
    }
    $verifyText = Get-Content -LiteralPath $IniPath -Raw -Encoding UTF8
    if (($verifyText -notmatch "(?m)^server_url=$([regex]::Escape($GameUrl))\r?$") -or
        ($verifyText -notmatch "(?m)^admin_url=$([regex]::Escape($AdminUrl))\r?$")) {
        throw "同步 $IniPath 端口配置校验失败（期望 game=$GameUrl, admin=$AdminUrl）。"
    }
    if ($updated -ne $text) {
        Write-Host "[OK] 已同步 ak_native.ini 端口 -> game=$GameUrl, admin=$AdminUrl" -ForegroundColor DarkCyan
    }
}

Write-Host "=== ArknightsCS PC 智能启动器 (Mode=$Mode) ===" -ForegroundColor Cyan

# Step 1: Check virtual environments
$hasServerPy = Test-Path -LiteralPath $ServerPy -PathType Leaf
$hasClientPy = (-not $NeedFrida) -or (Test-Path -LiteralPath $ClientPy -PathType Leaf)
if (-not $hasServerPy -or -not $hasClientPy) {
    if ($CheckOnly) {
        Write-Host "[MISSING] 虚拟环境不完整: ak-server/.venv=$hasServerPy, client/.venv=$(Test-Path -LiteralPath $ClientPy -PathType Leaf)" -ForegroundColor Red
        exit 1
    }
    Write-Host "==> 未检测到完整虚拟环境，正在运行 setup.ps1..." -ForegroundColor Yellow
    & $SetupScript
    if ($LASTEXITCODE -ne 0) {
        throw "setup.ps1 执行失败 (exit=$LASTEXITCODE)"
    }
} else {
    $venvMsg = if ($NeedFrida) { "ak-server/.venv & client/.venv 就绪" } else { "ak-server/.venv 就绪 (Native 模式)" }
    Write-Host "[OK] 虚拟环境: $venvMsg" -ForegroundColor Green
}

# Step 2: Check gamedata & ak-native binaries
if (-not $SkipSetupCheck) {
    if ((-not $IsStandalone) -and (Test-Path -LiteralPath $SyncGamedataScript -PathType Leaf)) {
        $gdOut = & $ServerPy $SyncGamedataScript --check 2>&1
        $gdRc = $LASTEXITCODE
        if ($gdRc -ne 0) {
            if ($CheckOnly) {
                Write-Host "[MISSING] 游戏数据表未就绪 (ak-server/res/excel/):" -ForegroundColor Red
                $gdOut | ForEach-Object { Write-Host "  $_" -ForegroundColor DarkYellow }
                exit 1
            }
            Write-Host "==> 检测到 ak-server/res/excel/ 缺失，正在通过 scripts/sync-gamedata.py 同步..." -ForegroundColor Yellow
            & $ServerPy $SyncGamedataScript --from-github
            if ($LASTEXITCODE -ne 0) {
                throw "sync-gamedata.py 同步失败 (exit=$LASTEXITCODE)。可手动传 --from-dir 指定本地数据目录。"
            }
        } else {
            Write-Host "[OK] 游戏数据表: ak-server/res/excel/ 就绪" -ForegroundColor Green
        }
    } elseif ($IsStandalone) {
        Write-Host "[SKIP] Standalone 官服独立模式无需本地游戏数据表" -ForegroundColor DarkGray
    }

    if ($NeedNative) {
        $hasBoot = Test-Path -LiteralPath $NativeBootDll -PathType Leaf
        $hasMod = Test-Path -LiteralPath $NativeModDll -PathType Leaf
        if (-not $hasBoot -or -not $hasMod) {
            if ($CheckOnly) {
                Write-Host "[MISSING] 原生双 DLL 未编译: ak_bootstrap.dll=$hasBoot, ak_mod.dll=$hasMod" -ForegroundColor Red
                exit 1
            }
            Write-Host "==> 检测到 ak-native 产物缺失，正在运行 scripts/build-native.ps1..." -ForegroundColor Yellow
            & $BuildNativeScript
            if ($LASTEXITCODE -ne 0) {
                throw "build-native.ps1 编译失败 (exit=$LASTEXITCODE)"
            }
        } else {
            Write-Host "[OK] 原生 C++ 双 DLL: ak_bootstrap.dll & ak_mod.dll 就绪" -ForegroundColor Green
        }
    }
} else {
    Write-Host "[SKIP] 已跳过数据表与原生构建检查 (-SkipSetupCheck)" -ForegroundColor DarkGray
}

# Step 3: Resolve game & admin ports BEFORE patching/elevation
$ConnectHost = "127.0.0.1"
$ResolvedHost = "127.0.0.1"
$ResolvedAdminHost = "127.0.0.1"
$ActivePort = 8443
$ActiveAdminPort = 8444
$target = @{ State = "STANDALONE"; Port = 0; ConflictPort = 0; ConflictOwner = "" }
$adminTarget = $null
if (-not $IsStandalone) {
    $endpoint = Resolve-ServerEndpoint
    $ResolvedHost = $endpoint.Host
    $ConnectHost = if ($ResolvedHost -in @("0.0.0.0", "::", "*")) { "127.0.0.1" } else { $ResolvedHost }
    $ConfiguredPort = $endpoint.Port
    $ConfiguredAdminPort = $endpoint.AdminPort
    $ResolvedAdminHost = $endpoint.AdminHost
    $ExplicitPort = ($Port -gt 0)
    $ExplicitAdminPort = ($AdminPort -gt 0)

    if ((-not $NoAdmin) -and $ExplicitPort -and $ExplicitAdminPort -and ($Port -eq $AdminPort)) {
        throw "显式指定的游戏端口 ($Port) 与管理端口 ($AdminPort) 不能相同。"
    }

    $target = Resolve-ActiveServerTarget -TargetHost $ConnectHost -ConfiguredPort $ConfiguredPort -ExplicitPort $ExplicitPort
    $ActivePort = [int]$target.Port

    if (-not $NoAdmin) {
        $adminTarget = Resolve-ActiveAdminTarget -ConfiguredAdminPort $ConfiguredAdminPort -ExplicitAdminPort $ExplicitAdminPort -AvoidPort $ActivePort
        $ActiveAdminPort = [int]$adminTarget.Port
        if ($ActiveAdminPort -eq $ActivePort) {
            $adminTarget = @{ State = "CONFLICT"; Port = $ActiveAdminPort; ConflictPort = $ActiveAdminPort; ConflictOwner = "与游戏端口 $ActivePort 重叠" }
        }
    }
}
$TargetGameUrl = "http://${ConnectHost}:${ActivePort}"
$TargetAdminUrl = "http://127.0.0.1:${ActiveAdminPort}"

# Step 4: Auto-detect Arknights.exe
$exeInfo = Find-ArknightsExe -ExplicitPath $ExePath
if ($null -eq $exeInfo) {
    if ($CheckOnly) {
        Write-Host "[MISSING] 未能自动定位 Arknights.exe" -ForegroundColor Red
        exit 1
    }
    Write-Host "==> 未能自动定位 Arknights.exe，将弹出窗口选择路径并安装补丁..." -ForegroundColor Yellow
    $setupPcArgs = @{ Mode = $Mode; ServerUrl = $TargetGameUrl; AdminUrl = $TargetAdminUrl }
    if ($DisableImgui) { $setupPcArgs.DisableImgui = $true }
    if ($NoBattleTrainer) { $setupPcArgs.NoBattleTrainer = $true }
    & $SetupPcScript @setupPcArgs
    if ($LASTEXITCODE -ne 0) {
        throw "setup-pc.ps1 执行失败 (exit=$LASTEXITCODE)"
    }
    $savedAfterDialog = (Read-AnySavedExePath).Path
    if ([string]::IsNullOrWhiteSpace($savedAfterDialog) -or -not (Test-Path -LiteralPath $savedAfterDialog -PathType Leaf)) {
        throw "未获取到有效的 Arknights.exe 路径。"
    }
    $exeInfo = @{ Path = (Resolve-Path -LiteralPath $savedAfterDialog).Path; Source = "弹窗选择" }
}

$DetectedExe = $exeInfo.Path
$GameDir = Split-Path -Parent $DetectedExe
$ClientType = Get-ClientType $DetectedExe
Write-Host "[OK] 检测到游戏客户端 ($ClientType): $DetectedExe" -ForegroundColor Green
Write-Host "     识别来源: $($exeInfo.Source)" -ForegroundColor DarkGray

if ($CheckSymbols) {
    $VerifySymbolsScript = Join-Path $Root "scripts\verify-client-symbols.py"
    & $ServerPy $VerifySymbolsScript --exe $DetectedExe --quiet
    if ($LASTEXITCODE -eq 0) {
        Write-Host "[OK] 客户端符号哨兵校验通过" -ForegroundColor Green
    } else {
        Write-Host "[WARN] 客户端符号哨兵发现不匹配（请运行 python scripts\verify-client-symbols.py 查看详情）" -ForegroundColor Yellow
        if ($CheckOnly) {
            exit 1
        }
    }
}

# Step 4: Check PC DLL patch status according to Mode
$dllNames = Get-FridaAndVictimNames
$FridaDllName = $dllNames.FridaDllName
$VictimDllName = $dllNames.VictimDllName
$VictimDllPath = Join-Path $GameDir $VictimDllName
$VictimBakPath = Join-Path $GameDir ($VictimDllName + ".bak")
$FridaDllPath = Join-Path $GameDir $FridaDllName
$GameBootDllPath = Join-Path $GameDir "ak_bootstrap.dll"
$GameIniPath = Join-Path $GameDir "ak_native.ini"

if ((-not (Test-Path -LiteralPath $VictimDllPath -PathType Leaf)) -and (-not (Test-Path -LiteralPath $VictimBakPath -PathType Leaf))) {
    throw "游戏目录中未找到目标 DLL ($VictimDllPath) 且不存在备份 ($VictimBakPath)"
}

function Test-PcPatchStatus {
    $issues = @()
    $insp = Inspect-PcPatchDlls -VictimPath $VictimDllPath -BackupPath $VictimBakPath -FridaName $FridaDllName
    $victimPresent = [bool]$insp.victim.exists
    $victimValidPe = [bool]$insp.victim.valid_pe64
    $hasFridaImport = [bool]$insp.victim.has_frida
    $hasNativeImport = [bool]$insp.victim.has_native
    $victimAnyInjected = [bool]$insp.victim.has_injected

    $bakPresent = [bool]$insp.backup.exists
    $bakValidPe = [bool]$insp.backup.valid_pe64
    $bakHasInjected = [bool]$insp.backup.has_injected
    $bakClean = $bakPresent -and $bakValidPe -and (-not $bakHasInjected)

    if (-not $victimPresent) {
        if ($bakClean) {
            $issues += "缺少目标 DLL $VictimDllName（可从干净备份 $VictimDllName.bak 重建）"
        } else {
            $issues += "缺少目标 DLL $VictimDllName 且无有效干净备份 $VictimDllName.bak"
        }
    } elseif (-not $victimValidPe) {
        $issues += "$VictimDllName 不是有效的 x64 PE DLL"
    }

    if (-not $bakPresent) {
        $issues += "缺少备份 $VictimDllName.bak"
    } elseif (-not $bakValidPe) {
        $issues += "备份 $VictimDllName.bak 不是有效的 x64 PE DLL"
    } elseif ($bakHasInjected) {
        $issues += "备份 $VictimDllName.bak 已被注入修改（非干净原版备份）"
    }

    if ($NeedFrida) {
        if (-not $hasFridaImport) { $issues += "$VictimDllName 未导入 $FridaDllName" }
        if (-not (Test-Path -LiteralPath $FridaDllPath -PathType Leaf)) { $issues += "缺少 $FridaDllName" }
        $clientSaved = Read-SavedExePath -FilePath $ClientSavedExeFile
        if ((Normalize-PathString $clientSaved) -ine (Normalize-PathString $DetectedExe)) {
            $issues += "client/ak_exe_filepath.txt 未指向当前路径"
        }
    } elseif ($hasFridaImport) {
        $issues += "Mode=$Mode 但 $VictimDllName 仍残留 $FridaDllName 导入"
    }

    if ($NeedNative) {
        if (-not $hasNativeImport) { $issues += "$VictimDllName 未导入 ak_bootstrap.dll" }
        if (-not (Test-Path -LiteralPath $GameBootDllPath -PathType Leaf)) {
            $issues += "缺少 ak_bootstrap.dll"
        } elseif (Test-Path -LiteralPath $NativeBootDll -PathType Leaf) {
            $gameBootHash = (Get-FileHash -LiteralPath $GameBootDllPath -Algorithm SHA256).Hash
            $buildBootHash = (Get-FileHash -LiteralPath $NativeBootDll -Algorithm SHA256).Hash
            if ($gameBootHash -ne $buildBootHash) {
                $issues += "游戏目录 ak_bootstrap.dll 与最新编译产物不一致（SHA256 过期）"
            }
        }
        if (-not (Test-Path -LiteralPath $GameIniPath -PathType Leaf)) {
            $issues += "缺少 ak_native.ini"
        } else {
            $iniRaw = Get-Content -LiteralPath $GameIniPath -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
            $expectedNetRedirect = if ($Mode -ceq "Native") { "1" } else { "0" }
            $expectedStandalone = if ($IsStandalone) { "1" } else { "0" }
            $expectedAdminSync = if ($IsStandalone) { "0" } else { "1" }
            $expectedTrainer = if ($NoBattleTrainer) { "0" } else { "1" }
            $expectedImgui = if ($DisableImgui) { "0" } else { "1" }
            if ($iniRaw -notmatch "(?m)^enable_net_redirect=$expectedNetRedirect\r?$") {
                $issues += "ak_native.ini 的 enable_net_redirect 与 Mode=$Mode 不一致（期望 $expectedNetRedirect）"
            }
            if ($iniRaw -notmatch "(?m)^standalone_mode=$expectedStandalone\r?$") {
                $issues += "ak_native.ini 的 standalone_mode 与 Mode=$Mode 不一致（期望 $expectedStandalone）"
            }
            if ($iniRaw -notmatch "(?m)^enable_admin_sync=$expectedAdminSync\r?$") {
                $issues += "ak_native.ini 的 enable_admin_sync 与 Mode=$Mode 不一致（期望 $expectedAdminSync）"
            }
            if ($iniRaw -notmatch "(?m)^enable_battle_trainer=$expectedTrainer\r?$") {
                $issues += "ak_native.ini 的 enable_battle_trainer 与当前开关不一致（期望 $expectedTrainer）"
            }
            if ($iniRaw -notmatch "(?m)^enable_imgui=$expectedImgui\r?$") {
                $issues += "ak_native.ini 的 enable_imgui 与当前开关不一致（期望 $expectedImgui）"
            }
            $modMatch = [regex]::Match($iniRaw, '(?m)^mod_dll_path=([^\r\n]*)$')
            $expectedModPath = Normalize-PathString $NativeModDll
            if (-not $modMatch.Success) {
                $issues += "ak_native.ini 缺少 mod_dll_path 配置"
            } else {
                $configuredModPath = Normalize-PathString $modMatch.Groups[1].Value
                if (($configuredModPath -ine $expectedModPath) -or (-not (Test-Path -LiteralPath $configuredModPath -PathType Leaf))) {
                    $issues += "ak_native.ini 的 mod_dll_path 未指向当前仓库有效 ak_mod.dll（当前=$configuredModPath, 期望=$expectedModPath）"
                }
            }
            $illustMatch = [regex]::Match($iniRaw, '(?m)^custom_illust_dir=([^\r\n]*)$')
            $expectedIllustPath = Normalize-PathString $CustomIllustDir
            if ($illustMatch.Success) {
                $configuredIllust = Normalize-PathString $illustMatch.Groups[1].Value
                if ($configuredIllust -ine $expectedIllustPath) {
                    $issues += "ak_native.ini 的 custom_illust_dir 与当前仓库路径不一致"
                }
            }
        }
        $rootSaved = Read-SavedExePath -FilePath $RootSavedExeFile
        if ((Normalize-PathString $rootSaved) -ine (Normalize-PathString $DetectedExe)) {
            $issues += "ak_exe_filepath.txt 未指向当前路径"
        }
    } elseif ($hasNativeImport) {
        $issues += "Mode=$Mode 但 $VictimDllName 仍残留 ak_bootstrap.dll 导入"
    }

    return @{
        Complete = ($issues.Count -eq 0)
        Issues = $issues
        AnyPatchedImport = $victimAnyInjected
        VictimPresent = $victimPresent
        VictimValidPe = $victimValidPe
        BakPresent = $bakPresent
        BakValidPe = $bakValidPe
        BakClean = $bakClean
    }
}

$patchStatus = Test-PcPatchStatus
if ($patchStatus.Complete) {
    $descParts = @()
    if ($NeedFrida) { $descParts += $FridaDllName }
    if ($NeedNative) { $descParts += "ak_bootstrap.dll + ak_native.ini" }
    Write-Host "[OK] PC 客户端补丁就绪 (Mode=$Mode; $VictimDllName 已导入 $($descParts -join ' + '), .bak 完好)" -ForegroundColor Green
} else {
    $issueText = ($patchStatus.Issues -join "; ")
    if ($CheckOnly) {
        Write-Host "[WARN] PC 客户端补丁不完整 (Mode=$Mode): $issueText" -ForegroundColor Yellow
    } else {
        $runningBeforePatch = Get-Process -Name "Arknights" -ErrorAction SilentlyContinue
        if ($runningBeforePatch) {
            throw "检测到 Arknights.exe 正在运行，无法写入 DLL 补丁。请先关闭游戏后重试。"
        }

        Write-Host "==> 需要安装/修复 PC 客户端补丁 (Mode=$Mode): $issueText" -ForegroundColor Yellow

        # Backup refresh, PE patching, and INI endpoint sync all happen inside setup-pc.ps1 (elevated if needed).
        # Pre-check PE validity so we surface clear diagnostics before elevation.
        if (-not $patchStatus.VictimPresent) {
            if ($patchStatus.BakClean) {
                Write-Host "==> 当前 $VictimDllName 缺失但干净备份 $VictimDllName.bak 完好，将从备份自动重建补丁..." -ForegroundColor Yellow
            } else {
                throw "$VictimDllName 缺失且 $VictimDllName.bak 无效或已被污染，无法自动恢复。"
            }
        } elseif ((-not $patchStatus.AnyPatchedImport) -and $patchStatus.BakPresent) {
            if ($patchStatus.VictimValidPe) {
                $curHash = (Get-FileHash -LiteralPath $VictimDllPath -Algorithm SHA256).Hash
                $bakHash = (Get-FileHash -LiteralPath $VictimBakPath -Algorithm SHA256).Hash
                if ($curHash -ne $bakHash) {
                    Write-Host "==> 检测到游戏可能已更新（$VictimDllName 与旧备份不一致），将在补丁流程中保留 .bak.prev 并刷新 $VictimDllName.bak..." -ForegroundColor Yellow
                }
            } elseif ($patchStatus.BakClean) {
                Write-Host "==> 当前 $VictimDllName 已损坏但干净备份 $VictimDllName.bak 完好，将从备份重新生成补丁（保留原备份）..." -ForegroundColor Yellow
            } else {
                throw "$VictimDllName 与 $VictimDllName.bak 均未通过干净 x64 PE 校验，无法安全修补。"
            }
        } elseif ((-not $patchStatus.BakClean) -and $patchStatus.AnyPatchedImport) {
            throw "备份 $VictimDllName.bak 缺失/损坏/已被注入，且当前 $VictimDllName 已被修补，请先恢复官方原版 $VictimDllName 后重试。"
        }

        Invoke-SetupPcWithOptionalElevation -TargetExe $DetectedExe -GameDirPath $GameDir -GameUrl $TargetGameUrl -AdminUrl $TargetAdminUrl

        $patchStatus = Test-PcPatchStatus
        if (-not $patchStatus.Complete) {
            throw "PC 客户端补丁校验仍未通过: $($patchStatus.Issues -join '; ')"
        }
        Write-Host "[OK] PC 客户端补丁已安装并校验通过 (Mode=$Mode)" -ForegroundColor Green
    }
}

$gameProc = Get-Process -Name "Arknights" -ErrorAction SilentlyContinue

if ($CheckOnly) {
    if ($IsStandalone) {
        Write-Host "[INFO] 运行模式: Standalone 官服独立模式（不连接本地 :8443/:8444）" -ForegroundColor Cyan
    } else {
        if ($target.State -eq "REUSE") {
            Write-Host "[OK] 游戏服务端 (http://${ConnectHost}:${ActivePort}): RUNNING" -ForegroundColor Green
        } elseif ($target.State -eq "FALLBACK_START") {
            Write-Host "[WARN] 默认游戏端口 ${ConnectHost}:$($target.ConflictPort) 已被 $($target.ConflictOwner) 占用" -ForegroundColor Yellow
            Write-Host "[OK] 启动时将自动切换至空闲游戏端口: http://${ConnectHost}:${ActivePort}" -ForegroundColor Green
        } elseif ($target.State -eq "START") {
            Write-Host "[INFO] 游戏服务端 (http://${ConnectHost}:${ActivePort}): STOPPED" -ForegroundColor DarkGray
        } else {
            Write-Host "[ERROR] 游戏端口 ${ConnectHost}:${ActivePort} 已被 $($target.ConflictOwner) 占用" -ForegroundColor Red
        }

        if ($NoAdmin) {
            Write-Host "[INFO] 隔离 Web GM / Admin: DISABLED (-NoAdmin)" -ForegroundColor DarkGray
        } elseif ($adminTarget.State -eq "REUSE") {
            Write-Host "[OK] 隔离 Web GM / Admin (http://127.0.0.1:${ActiveAdminPort}): RUNNING" -ForegroundColor Green
        } elseif ($adminTarget.State -eq "FALLBACK_START") {
            Write-Host "[WARN] 默认管理端口 127.0.0.1:$($adminTarget.ConflictPort) 已被 $($adminTarget.ConflictOwner) 占用" -ForegroundColor Yellow
            Write-Host "[OK] 启动时将自动切换至空闲管理端口: http://127.0.0.1:${ActiveAdminPort}" -ForegroundColor Green
        } elseif ($adminTarget.State -eq "START") {
            Write-Host "[INFO] 隔离 Web GM / Admin (http://127.0.0.1:${ActiveAdminPort}): STOPPED" -ForegroundColor DarkGray
        } else {
            Write-Host "[ERROR] 管理端口 127.0.0.1:${ActiveAdminPort} 已被 $($adminTarget.ConflictOwner) 占用" -ForegroundColor Red
        }
    }

    if ($gameProc) {
        $pids = ($gameProc | Select-Object -ExpandProperty Id) -join ", "
        Write-Host "[WARN] Arknights.exe 状态: RUNNING (PID: $pids)" -ForegroundColor Yellow
    } else {
        Write-Host "[INFO] Arknights.exe 状态: STOPPED" -ForegroundColor DarkGray
    }

    $hasPortConflict = (-not $IsStandalone) -and ($target.State -eq "CONFLICT" -or ((-not $NoAdmin) -and $adminTarget.State -eq "CONFLICT"))
    if ((-not $patchStatus.Complete) -or $hasPortConflict) {
        exit 1
    }
    exit 0
}

$spawnedServer = $null
$spawnedAdmin = $null
try {
    if (-not $IsStandalone) {
        if ($target.State -eq "CONFLICT") {
            throw "游戏端口 ${ConnectHost}:${ActivePort} 已被 $($target.ConflictOwner) 占用，请关闭该程序或指定其他空闲端口。"
        }
        if ((-not $NoAdmin) -and $adminTarget.State -eq "CONFLICT") {
            throw "管理端口 127.0.0.1:${ActiveAdminPort} 已被 $($adminTarget.ConflictOwner) 占用，请关闭该程序或传 -AdminPort / -NoAdmin。"
        }

        $needStartServer = ($target.State -ne "REUSE")
        if (-not $needStartServer) {
            Write-Host "[OK] 复用已运行的 ak-server 游戏服: http://${ConnectHost}:${ActivePort}" -ForegroundColor Green
            if (-not $NoAdmin) {
                if ($adminTarget.State -eq "REUSE") {
                    Write-Host "[OK] 复用已运行的隔离 Web GM: http://127.0.0.1:${ActiveAdminPort}" -ForegroundColor Green
                } else {
                    if ($adminTarget.State -eq "FALLBACK_START") {
                        Write-Host "[WARN] 默认管理端口 127.0.0.1:$($adminTarget.ConflictPort) 已被 $($adminTarget.ConflictOwner) 占用，自动切换至 127.0.0.1:${ActiveAdminPort}" -ForegroundColor Yellow
                    }
                    $adminProcArgs = @("-m", "uvicorn", "openbachelors.admin_app:app", "--host", $ResolvedAdminHost, "--port", "$ActiveAdminPort")
                    if ($Reload) { $adminProcArgs += "--reload" }
                    Write-Host "==> 游戏服已运行但 Web GM 未就绪，正在启动隔离 Web GM (${ResolvedAdminHost}:${ActiveAdminPort})..." -ForegroundColor Cyan
                    $spawnedAdmin = Start-Process -FilePath $ServerPy -ArgumentList $adminProcArgs -WorkingDirectory $ServerDir -PassThru
                    $adminWait = (Get-Date).AddSeconds(15)
                    $adminOk = $false
                    while ((Get-Date) -lt $adminWait) {
                        if ($spawnedAdmin.HasExited) {
                            throw "隔离 Web GM 进程提前退出 (exit=$($spawnedAdmin.ExitCode))。"
                        }
                        if (Test-AdminReady -TargetPort $ActiveAdminPort) { $adminOk = $true; break }
                        Start-Sleep -Milliseconds 200
                    }
                    if ($adminOk) {
                        Write-Host "[OK] 隔离 Web GM 控制台已就绪: http://127.0.0.1:${ActiveAdminPort}" -ForegroundColor Green
                    } else {
                        throw "等待隔离 Web GM 就绪超时 (15s): http://127.0.0.1:${ActiveAdminPort}/api/admin/status"
                    }
                }
            }
        } else {
            if ($target.State -eq "FALLBACK_START") {
                Write-Host "[WARN] 默认游戏端口 ${ConnectHost}:$($target.ConflictPort) 已被 $($target.ConflictOwner) 占用，自动切换至 ${ConnectHost}:${ActivePort}" -ForegroundColor Yellow
            }
            if ((-not $NoAdmin) -and $adminTarget.State -eq "FALLBACK_START") {
                Write-Host "[WARN] 默认管理端口 127.0.0.1:$($adminTarget.ConflictPort) 已被 $($adminTarget.ConflictOwner) 占用，自动切换至 127.0.0.1:${ActiveAdminPort}" -ForegroundColor Yellow
            }

            $psExe = Get-PowerShellExe
            $serverArgs = @(
                "-NoProfile",
                "-ExecutionPolicy", "Bypass",
                "-File", "`"$StartServerScript`"",
                "-HostAddr", $ResolvedHost,
                "-Port", "$ActivePort",
                "-AdminHost", $ResolvedAdminHost,
                "-AdminPort", "$ActiveAdminPort"
            )
            if ($Reload) { $serverArgs += "-Reload" }
            if ($NoAdmin -or ($adminTarget.State -eq "REUSE")) { $serverArgs += "-NoAdmin" }

            $gmLabel = if (-not $NoAdmin) { "Web GM: http://127.0.0.1:${ActiveAdminPort}" } else { "Web GM: disabled" }
            Write-Host "==> 正在新窗口启动 ak-server (游戏: http://${ConnectHost}:${ActivePort} | $gmLabel)..." -ForegroundColor Cyan
            $spawnedServer = Start-Process -FilePath $psExe -ArgumentList $serverArgs -WorkingDirectory $Root -PassThru

            $ready = $false
            $deadline = (Get-Date).AddSeconds(30)
            while ((Get-Date) -lt $deadline) {
                if ($spawnedServer.HasExited) {
                    throw "本地服务端窗口已提前退出 (exit=$($spawnedServer.ExitCode))。"
                }
                if (Test-ServerReady -TargetHost $ConnectHost -TargetPort $ActivePort) {
                    $ready = $true
                    break
                }
                Start-Sleep -Milliseconds 300
            }
            if (-not $ready) {
                throw "等待本地服务端就绪超时 (30s): http://${ConnectHost}:${ActivePort}/openapi.json"
            }
            Write-Host "[OK] 游戏服务端已就绪: http://${ConnectHost}:${ActivePort} (Swagger: /docs)" -ForegroundColor Green
            if (-not $NoAdmin) {
                $adminWait = (Get-Date).AddSeconds(10)
                $adminOk = $false
                while ((Get-Date) -lt $adminWait) {
                    if (Test-AdminReady -TargetPort $ActiveAdminPort) { $adminOk = $true; break }
                    Start-Sleep -Milliseconds 200
                }
                if ($adminOk) {
                    Write-Host "[OK] 隔离 Web GM 控制台已就绪: http://127.0.0.1:${ActiveAdminPort}" -ForegroundColor Green
                } else {
                    Write-Host "[INFO] 隔离 Web GM 地址: http://127.0.0.1:${ActiveAdminPort} (初始化中)" -ForegroundColor DarkYellow
                }
            }
        }

        # Publish dynamically negotiated active ports for the Rust launcher/companion shell
        $srvPid = if ($spawnedServer) { [int]$spawnedServer.Id } else { 0 }
        $admPid = if ($spawnedAdmin) { [int]$spawnedAdmin.Id } else { 0 }
        Write-RuntimePortsState -ServerHostVal $ConnectHost -ServerPortVal $ActivePort -AdminPortVal $ActiveAdminPort -AdminEnabledVal (-not $NoAdmin) -ServerPidVal $srvPid -AdminPidVal $admPid

        # Sync ak_native.ini if ports fell back or changed (fails fast if write fails)
        if ($NeedNative) {
            Sync-NativeIniEndpoints -IniPath $GameIniPath -GameUrl $TargetGameUrl -AdminUrl $TargetAdminUrl -TargetExe $DetectedExe -GameDirPath $GameDir
        }
    } else {
        Write-Host "[SKIP] Standalone 官服独立模式: 跳过启动本地 :8443 游戏服与 :8444 Web GM" -ForegroundColor Cyan
    }

    # Step 6: Check running Arknights.exe & launch client
    $existingGame = Get-Process -Name "Arknights" -ErrorAction SilentlyContinue
    if ($existingGame) {
        Write-Host "[WARN] 检测到 Arknights.exe 正在运行。" -ForegroundColor Yellow
        $ans = Read-Host "Arknights.exe is already running. Close existing instance and relaunch? [y/N]"
        if ($ans -match "^[yY]$") {
            $existingGame | Stop-Process -Force -ErrorAction SilentlyContinue
            Start-Sleep -Seconds 1
        } else {
            Write-Host "已取消启动。" -ForegroundColor Yellow
            exit 0
        }
    }

    if (-not (Test-ValidLocalArknightsExe $DetectedExe)) {
        throw "启动前校验失败：目标不是有效的本地 Arknights.exe ($DetectedExe)"
    }

    if (-not $NeedFrida) {
        if ($IsStandalone) {
            Write-Host "==> 正在以官服独立模式启动 Arknights.exe (Mode=Standalone, 无私服重定向)..." -ForegroundColor Cyan
            $launched = Start-Process -FilePath $DetectedExe -WorkingDirectory $GameDir -PassThru
            if (-not $launched -or $launched.HasExited) {
                throw "Arknights.exe 启动失败或立即退出。"
            }
            Write-Host "[AK_LAUNCH_READY] mode=$Mode pid=$($launched.Id)" -ForegroundColor Green
            Write-Host "==> 游戏已启动 (PID $($launched.Id))；直连官服/B服，按 Insert 打开离线战斗修改器/立绘替换/IL2CPP 工具箱，Ctrl+Shift+R 热重载 ak_mod.dll。" -ForegroundColor Green
        } else {
            Write-Host "==> 正在以纯原生模式直接启动 Arknights.exe (Mode=Native)..." -ForegroundColor Cyan
            $launched = Start-Process -FilePath $DetectedExe -WorkingDirectory $GameDir -PassThru
            if (-not $launched -or $launched.HasExited) {
                throw "Arknights.exe 启动失败或立即退出。"
            }
            Write-Host "[AK_LAUNCH_READY] mode=$Mode pid=$($launched.Id)" -ForegroundColor Green
            Write-Host "==> 游戏已启动 (PID $($launched.Id))；按 Insert 打开游戏内中文 GM，Ctrl+Shift+R 热重载 ak_mod.dll。" -ForegroundColor Green
        }
        $launched.WaitForExit()
    } else {
        $clientParams = @{
            ServerHost = $ConnectHost
            ServerPort = $ActivePort
        }
        if ($NoProxy) { $clientParams.NoProxy = $true }
        if ($DumpJson) { $clientParams.DumpJson = $true }
        if ($NoCli) { $clientParams.NoCli = $true }
        if ($NoIllustFallback) { $clientParams.NoIllustFallback = $true }
        if ($SelfTestIllust) { $clientParams.SelfTestIllust = $true }

        Write-Host "==> 正在启动 OpenBachelorC PC 客户端启动器 (Mode=$Mode)..." -ForegroundColor Cyan
        & $StartClientScript @clientParams
        if ($LASTEXITCODE -ne 0) {
            exit $LASTEXITCODE
        }
    }
} finally {
    # Step 7: Cleanup spawned server process tree unless -KeepServer
    if ($KeepServer -and ($spawnedAdmin -or $spawnedServer)) {
        Write-Host "==> -KeepServer 已启用，保留后台服务端继续运行。" -ForegroundColor DarkGray
    } else {
        if ($spawnedAdmin -and (-not $spawnedAdmin.HasExited)) {
            Write-Host "==> 正在关闭本次启动的隔离 Web GM 进程..." -ForegroundColor DarkGray
            & taskkill /PID $spawnedAdmin.Id /T /F 2>$null | Out-Null
        }
        if ($spawnedServer -and (-not $spawnedServer.HasExited)) {
            Write-Host "==> 正在关闭本次启动的本地服务端窗口 (含隔离 Web GM)..." -ForegroundColor DarkGray
            & taskkill /PID $spawnedServer.Id /T /F 2>$null | Out-Null
        }
        if ($spawnedAdmin -or $spawnedServer) {
            Clear-OwnedRuntimePortsState
        }
    }
}
