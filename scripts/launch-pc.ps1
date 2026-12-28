[CmdletBinding()]
param(
    [string]$ExePath = "",
    [ValidateSet("Both", "Frida", "Native")]
    [string]$Mode = "Both",
    [string]$HostAddr = "",
    [int]$Port = 0,
    [int]$AdminPort = 0,
    [switch]$NoAdmin,
    [switch]$DisableImgui,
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

$NeedFrida = ($Mode -eq "Both" -or $Mode -eq "Frida")
$NeedNative = ($Mode -eq "Both" -or $Mode -eq "Native")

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

function Find-ArknightsExe([string]$ExplicitPath) {
    # 1. Explicit -ExePath
    if (-not [string]::IsNullOrWhiteSpace($ExplicitPath)) {
        if (-not (Test-Path -LiteralPath $ExplicitPath -PathType Leaf)) {
            throw "指定的 Arknights.exe 不存在: $ExplicitPath"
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
        if (-not [string]::IsNullOrWhiteSpace($saved) -and (Test-Path -LiteralPath $saved -PathType Leaf)) {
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
                if (Test-Path -LiteralPath $cand -PathType Leaf) {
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
            if (Test-Path -LiteralPath $cand -PathType Leaf -ErrorAction SilentlyContinue) {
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

function Test-DllContainsAscii([string]$FilePath, [string]$Needle) {
    $bytes = [System.IO.File]::ReadAllBytes($FilePath)
    $text = [System.Text.Encoding]::GetEncoding(28591).GetString($bytes)
    return $text.Contains($Needle)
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
        return $body.Contains('"server"')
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
        } catch {
            Write-Warning "读取 $cfgFile 失败，将回退默认端口。"
        }
    }

    if ([string]::IsNullOrWhiteSpace($resolvedHost)) { $resolvedHost = "127.0.0.1" }
    if ($resolvedPort -le 0) { $resolvedPort = 8443 }
    if ($resolvedAdminPort -le 0) { $resolvedAdminPort = 8444 }

    return @{ Host = $resolvedHost; Port = $resolvedPort; AdminPort = $resolvedAdminPort }
}

function Sync-NativeIniEndpoints([string]$IniPath, [string]$GameUrl, [string]$AdminUrl) {
    if (-not (Test-Path -LiteralPath $IniPath -PathType Leaf)) { return }
    try {
        $text = Get-Content -LiteralPath $IniPath -Raw -Encoding UTF8
        $updated = [regex]::Replace($text, '(?m)^server_url=.*$', "server_url=$GameUrl")
        $updated = [regex]::Replace($updated, '(?m)^admin_url=.*$', "admin_url=$AdminUrl")
        if ($updated -ne $text) {
            [System.IO.File]::WriteAllText($IniPath, $updated, (New-Object System.Text.UTF8Encoding($false)))
            Write-Host "[OK] 已同步 ak_native.ini 端口 -> game=$GameUrl, admin=$AdminUrl" -ForegroundColor DarkCyan
        }
    } catch {
        Write-Warning "无法更新 $IniPath 的端口配置（可能缺少写入权限）: $_"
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
    if (Test-Path -LiteralPath $SyncGamedataScript -PathType Leaf) {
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

# Step 3: Auto-detect Arknights.exe
$exeInfo = Find-ArknightsExe -ExplicitPath $ExePath
if ($null -eq $exeInfo) {
    if ($CheckOnly) {
        Write-Host "[MISSING] 未能自动定位 Arknights.exe" -ForegroundColor Red
        exit 1
    }
    Write-Host "==> 未能自动定位 Arknights.exe，将弹出窗口选择路径并安装补丁..." -ForegroundColor Yellow
    $setupPcArgs = @{ Mode = $Mode }
    if ($DisableImgui) { $setupPcArgs.DisableImgui = $true }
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

if (-not (Test-Path -LiteralPath $VictimDllPath -PathType Leaf)) {
    throw "游戏目录中未找到目标 DLL: $VictimDllPath"
}

function Test-PcPatchStatus {
    $issues = @()
    $hasFridaImport = Test-DllContainsAscii -FilePath $VictimDllPath -Needle $FridaDllName
    $hasNativeImport = Test-DllContainsAscii -FilePath $VictimDllPath -Needle "ak_bootstrap.dll"
    $bakPresent = Test-Path -LiteralPath $VictimBakPath -PathType Leaf

    if (-not $bakPresent) { $issues += "缺少备份 $VictimDllName.bak" }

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
            $expectedNetRedirect = if ($Mode -eq "Native") { "1" } else { "0" }
            if ($iniRaw -notmatch "(?m)^enable_net_redirect=$expectedNetRedirect\s*$") {
                $issues += "ak_native.ini 的 enable_net_redirect 与 Mode=$Mode 不一致（期望 $expectedNetRedirect）"
            }
            if ($DisableImgui -and ($iniRaw -match '(?m)^enable_imgui=1\s*$')) {
                $issues += "ak_native.ini 当前 enable_imgui=1（与 -DisableImgui 不一致）"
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
        AnyPatchedImport = ($hasFridaImport -or $hasNativeImport)
        BakPresent = $bakPresent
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

        # Client update guard: refresh stale .bak ONLY if current DLL is unpatched and differs from .bak
        if ((-not $patchStatus.AnyPatchedImport) -and $patchStatus.BakPresent) {
            $curHash = (Get-FileHash -LiteralPath $VictimDllPath -Algorithm SHA256).Hash
            $bakHash = (Get-FileHash -LiteralPath $VictimBakPath -Algorithm SHA256).Hash
            if ($curHash -ne $bakHash) {
                Write-Host "==> 检测到游戏可能已更新（$VictimDllName 与旧备份不一致），正在刷新 $VictimDllName.bak..." -ForegroundColor Yellow
                Copy-Item -LiteralPath $VictimDllPath -Destination $VictimBakPath -Force
            }
        }

        $currentPsExe = (Get-Process -Id $PID).Path
        if (-not (Test-DirectoryWritable $GameDir) -and -not (Test-IsElevated)) {
            Write-Host "==> 游戏目录需要管理员权限，正在请求 UAC 提权执行 setup-pc.ps1..." -ForegroundColor Yellow
            $elevArgs = @(
                "-NoProfile",
                "-ExecutionPolicy", "Bypass",
                "-File", "`"$SetupPcScript`"",
                "-ExePath", "`"$DetectedExe`"",
                "-Mode", $Mode
            )
            if ($DisableImgui) { $elevArgs += "-DisableImgui" }
            $elevProc = Start-Process -FilePath $currentPsExe -Verb RunAs -Wait -PassThru -ArgumentList $elevArgs
            if ($elevProc.ExitCode -ne 0) {
                throw "提权执行 setup-pc.ps1 失败 (exit=$($elevProc.ExitCode))"
            }
        } else {
            $setupPcArgs = @{ ExePath = $DetectedExe; Mode = $Mode }
            if ($DisableImgui) { $setupPcArgs.DisableImgui = $true }
            & $SetupPcScript @setupPcArgs
            if ($LASTEXITCODE -ne 0) {
                throw "setup-pc.ps1 执行失败 (exit=$LASTEXITCODE)"
            }
        }

        $patchStatus = Test-PcPatchStatus
        if (-not $patchStatus.Complete) {
            throw "PC 客户端补丁校验仍未通过: $($patchStatus.Issues -join '; ')"
        }
        Write-Host "[OK] PC 客户端补丁已安装并校验通过 (Mode=$Mode)" -ForegroundColor Green
    }
}

# Step 5: Resolve game & admin ports and check health
$endpoint = Resolve-ServerEndpoint
$ResolvedHost = $endpoint.Host
$ConfiguredPort = $endpoint.Port
$ConfiguredAdminPort = $endpoint.AdminPort
$ExplicitPort = ($Port -gt 0)
$ExplicitAdminPort = ($AdminPort -gt 0)

$target = Resolve-ActiveServerTarget -TargetHost $ResolvedHost -ConfiguredPort $ConfiguredPort -ExplicitPort $ExplicitPort
$ActivePort = [int]$target.Port

$adminTarget = $null
$ActiveAdminPort = $ConfiguredAdminPort
if (-not $NoAdmin) {
    $adminTarget = Resolve-ActiveAdminTarget -ConfiguredAdminPort $ConfiguredAdminPort -ExplicitAdminPort $ExplicitAdminPort -AvoidPort $ActivePort
    $ActiveAdminPort = [int]$adminTarget.Port
}

$gameProc = Get-Process -Name "Arknights" -ErrorAction SilentlyContinue

if ($CheckOnly) {
    if ($target.State -eq "REUSE") {
        Write-Host "[OK] 游戏服务端 (http://${ResolvedHost}:${ActivePort}): RUNNING" -ForegroundColor Green
    } elseif ($target.State -eq "FALLBACK_START") {
        Write-Host "[WARN] 默认游戏端口 ${ResolvedHost}:$($target.ConflictPort) 已被 $($target.ConflictOwner) 占用" -ForegroundColor Yellow
        Write-Host "[OK] 启动时将自动切换至空闲游戏端口: http://${ResolvedHost}:${ActivePort}" -ForegroundColor Green
    } elseif ($target.State -eq "START") {
        Write-Host "[INFO] 游戏服务端 (http://${ResolvedHost}:${ActivePort}): STOPPED" -ForegroundColor DarkGray
    } else {
        Write-Host "[ERROR] 游戏端口 ${ResolvedHost}:${ActivePort} 已被 $($target.ConflictOwner) 占用" -ForegroundColor Red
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

    if ($gameProc) {
        $pids = ($gameProc | Select-Object -ExpandProperty Id) -join ", "
        Write-Host "[WARN] Arknights.exe 状态: RUNNING (PID: $pids)" -ForegroundColor Yellow
    } else {
        Write-Host "[INFO] Arknights.exe 状态: STOPPED" -ForegroundColor DarkGray
    }

    if ($target.State -eq "CONFLICT" -or ((-not $NoAdmin) -and $adminTarget.State -eq "CONFLICT")) {
        exit 1
    }
    exit 0
}

$spawnedServer = $null
try {
    if ($target.State -eq "CONFLICT") {
        throw "游戏端口 ${ResolvedHost}:${ActivePort} 已被 $($target.ConflictOwner) 占用，请关闭该程序或指定其他空闲端口。"
    }
    if ((-not $NoAdmin) -and $adminTarget.State -eq "CONFLICT") {
        throw "管理端口 127.0.0.1:${ActiveAdminPort} 已被 $($adminTarget.ConflictOwner) 占用，请关闭该程序或传 -AdminPort / -NoAdmin。"
    }

    $needStartServer = ($target.State -ne "REUSE")
    if (-not $needStartServer) {
        Write-Host "[OK] 复用已运行的 ak-server 游戏服: http://${ResolvedHost}:${ActivePort}" -ForegroundColor Green
        if (-not $NoAdmin) {
            if ($adminTarget.State -eq "REUSE") {
                Write-Host "[OK] 复用已运行的隔离 Web GM: http://127.0.0.1:${ActiveAdminPort}" -ForegroundColor Green
            } else {
                Write-Host "[INFO] 隔离 Web GM 当前未运行；如需使用请重启服务端或单独运行 openbachelors.admin_app" -ForegroundColor DarkYellow
            }
        }
    } else {
        if ($target.State -eq "FALLBACK_START") {
            Write-Host "[WARN] 默认游戏端口 ${ResolvedHost}:$($target.ConflictPort) 已被 $($target.ConflictOwner) 占用，自动切换至 ${ResolvedHost}:${ActivePort}" -ForegroundColor Yellow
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
            "-AdminPort", "$ActiveAdminPort"
        )
        if ($Reload) { $serverArgs += "-Reload" }
        if ($NoAdmin -or ($adminTarget.State -eq "REUSE")) { $serverArgs += "-NoAdmin" }

        $gmLabel = if (-not $NoAdmin) { "Web GM: http://127.0.0.1:${ActiveAdminPort}" } else { "Web GM: disabled" }
        Write-Host "==> 正在新窗口启动 ak-server (游戏: http://${ResolvedHost}:${ActivePort} | $gmLabel)..." -ForegroundColor Cyan
        $spawnedServer = Start-Process -FilePath $psExe -ArgumentList $serverArgs -WorkingDirectory $Root -PassThru

        $ready = $false
        $deadline = (Get-Date).AddSeconds(30)
        while ((Get-Date) -lt $deadline) {
            if ($spawnedServer.HasExited) {
                throw "本地服务端窗口已提前退出 (exit=$($spawnedServer.ExitCode))。"
            }
            if (Test-ServerReady -TargetHost $ResolvedHost -TargetPort $ActivePort) {
                $ready = $true
                break
            }
            Start-Sleep -Milliseconds 300
        }
        if (-not $ready) {
            throw "等待本地服务端就绪超时 (30s): http://${ResolvedHost}:${ActivePort}/openapi.json"
        }
        Write-Host "[OK] 游戏服务端已就绪: http://${ResolvedHost}:${ActivePort} (Swagger: /docs)" -ForegroundColor Green
        if (-not $NoAdmin) {
            $adminWait = (Get-Date).AddSeconds(5)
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

    # Sync ak_native.ini if ports fell back or changed
    if ($NeedNative) {
        Sync-NativeIniEndpoints -IniPath $GameIniPath -GameUrl "http://${ResolvedHost}:${ActivePort}" -AdminUrl "http://127.0.0.1:${ActiveAdminPort}"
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

    if (-not $NeedFrida) {
        Write-Host "==> 正在以纯原生模式直接启动 Arknights.exe (Mode=Native)..." -ForegroundColor Cyan
        $launched = Start-Process -FilePath $DetectedExe -WorkingDirectory $GameDir -PassThru
        Write-Host "==> 游戏已启动 (PID $($launched.Id))；按 Insert 打开游戏内中文 GM，Ctrl+Shift+R 热重载 ak_mod.dll。" -ForegroundColor Green
        $launched.WaitForExit()
    } else {
        $clientParams = @{
            ServerHost = $ResolvedHost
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
    if ($spawnedServer -and (-not $KeepServer) -and (-not $spawnedServer.HasExited)) {
        Write-Host "==> 正在关闭本次启动的本地服务端窗口 (含隔离 Web GM)..." -ForegroundColor DarkGray
        & taskkill /PID $spawnedServer.Id /T /F 2>$null | Out-Null
    }
}
