[CmdletBinding()]
param(
    [string]$ExePath = "",
    [string]$HostAddr = "",
    [int]$Port = 0,
    [switch]$Reload,
    [switch]$NoProxy,
    [switch]$DumpJson,
    [switch]$NoCli,
    [switch]$NoIllustFallback,
    [switch]$SelfTestIllust,
    [switch]$KeepServer,
    [switch]$CheckOnly,
    [switch]$SkipSetupCheck
)

$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$ServerDir = Join-Path $Root "server"
$ClientDir = Join-Path $Root "client"
$ServerPy = Join-Path $ServerDir ".venv\Scripts\python.exe"
$ClientPy = Join-Path $ClientDir ".venv\Scripts\python.exe"
$SetupScript = Join-Path $Root "scripts\setup.ps1"
$SetupPcScript = Join-Path $Root "scripts\setup-pc.ps1"
$StartServerScript = Join-Path $Root "scripts\start-server.ps1"
$StartClientScript = Join-Path $Root "scripts\start-client-pc.ps1"
$PatchScript = Join-Path $Root "patches\apply_patches.py"
$SavedExeFile = Join-Path $ClientDir "ak_exe_filepath.txt"
$ClientConfigFile = Join-Path $ClientDir "conf\config.json"
$SetupPcPy = Join-Path $ClientDir "src\launcher\openbachelorc\setup_pc.py"
$PcConstPy = Join-Path $ClientDir "src\launcher\openbachelorc\pc_const.py"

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

function Read-SavedExePath {
    if (Test-Path -LiteralPath $SavedExeFile -PathType Leaf) {
        $raw = (Get-Content -LiteralPath $SavedExeFile -Raw -Encoding UTF8 -ErrorAction SilentlyContinue)
        if (-not [string]::IsNullOrWhiteSpace($raw)) {
            return $raw.Trim().Trim('"')
        }
    }
    return ""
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

    # 2. Saved path in client/ak_exe_filepath.txt
    $saved = Read-SavedExePath
    if (-not [string]::IsNullOrWhiteSpace($saved) -and (Test-Path -LiteralPath $saved -PathType Leaf)) {
        $resolved = (Resolve-Path -LiteralPath $saved).Path
        return @{ Path = $resolved; Source = "client/ak_exe_filepath.txt" }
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

    $preferred = @($ConfiguredPort, 18443, 18444, 18445, 28443)
    $candidates = New-Object System.Collections.Generic.List[int]
    foreach ($p in ($preferred + (18446..18499))) {
        if (-not $candidates.Contains([int]$p)) {
            [void]$candidates.Add([int]$p)
        }
    }

    # First pass: reuse any already-running OpenBachelorS on preferred ports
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

    # Second pass: prefer configured port, else fall back to first free candidate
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

function Test-TcpOpen([string]$TargetHost, [int]$TargetPort) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect($TargetHost, $TargetPort, $null, $null)
        if (-not $iar.AsyncWaitHandle.WaitOne(500, $false)) {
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

function Resolve-ServerEndpoint {
    $resolvedHost = $HostAddr
    $resolvedPort = $Port

    if (([string]::IsNullOrWhiteSpace($resolvedHost) -or $resolvedPort -le 0) -and (Test-Path -LiteralPath $ClientConfigFile -PathType Leaf)) {
        try {
            $cfg = Get-Content -LiteralPath $ClientConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
            if ([string]::IsNullOrWhiteSpace($resolvedHost) -and -not [string]::IsNullOrWhiteSpace([string]$cfg.host)) {
                $resolvedHost = [string]$cfg.host
            }
            if ($resolvedPort -le 0 -and $cfg.port -gt 0) {
                $resolvedPort = [int]$cfg.port
            }
        } catch {
            Write-Warning "读取 client/conf/config.json 失败，使用默认地址 127.0.0.1:8443。"
        }
    }

    if ([string]::IsNullOrWhiteSpace($resolvedHost)) {
        $resolvedHost = "127.0.0.1"
    }
    if ($resolvedPort -le 0) {
        $resolvedPort = 8443
    }

    return @{ Host = $resolvedHost; Port = $resolvedPort }
}

Write-Host "=== ArknightsCS PC 智能启动器 ===" -ForegroundColor Cyan

# Step 1: Check virtual environments
$hasServerPy = Test-Path -LiteralPath $ServerPy -PathType Leaf
$hasClientPy = Test-Path -LiteralPath $ClientPy -PathType Leaf
if (-not $hasServerPy -or -not $hasClientPy) {
    if ($CheckOnly) {
        Write-Host "[MISSING] 虚拟环境不完整: server/.venv=$hasServerPy, client/.venv=$hasClientPy" -ForegroundColor Red
        exit 1
    }
    Write-Host "==> 未检测到完整虚拟环境，正在运行 setup.ps1..." -ForegroundColor Yellow
    & $SetupScript
    if ($LASTEXITCODE -ne 0) {
        throw "setup.ps1 执行失败 (exit=$LASTEXITCODE)"
    }
} else {
    Write-Host "[OK] 虚拟环境: server/.venv & client/.venv 就绪" -ForegroundColor Green
}

# Step 2: Check patches
if (-not $SkipSetupCheck) {
    if (-not (Test-Path -LiteralPath $PatchScript -PathType Leaf)) {
        throw "未找到补丁脚本: $PatchScript"
    }
    $patchCheckOut = & $ServerPy $PatchScript --check 2>&1
    $patchRc = $LASTEXITCODE
    if ($patchRc -ne 0) {
        if ($CheckOnly) {
            Write-Host "[MISSING] 补丁未完全应用:" -ForegroundColor Red
            $patchCheckOut | ForEach-Object { Write-Host "  $_" -ForegroundColor DarkYellow }
            exit 1
        }
        Write-Host "==> 检测到补丁未完全应用，正在自动应用 patches/apply_patches.py..." -ForegroundColor Yellow
        & $ServerPy $PatchScript
        if ($LASTEXITCODE -ne 0) {
            throw "apply_patches.py 执行失败 (exit=$LASTEXITCODE)"
        }
    } else {
        Write-Host "[OK] 服务端/肉鸽/B服补丁已应用" -ForegroundColor Green
    }
} else {
    Write-Host "[SKIP] 已跳过补丁检查 (-SkipSetupCheck)" -ForegroundColor DarkGray
}

# Step 3: Auto-detect Arknights.exe
$exeInfo = Find-ArknightsExe -ExplicitPath $ExePath
if ($null -eq $exeInfo) {
    if ($CheckOnly) {
        Write-Host "[MISSING] 未能自动定位 Arknights.exe" -ForegroundColor Red
        exit 1
    }
    Write-Host "==> 未能自动定位 Arknights.exe，将弹出窗口选择路径并安装补丁..." -ForegroundColor Yellow
    & $SetupPcScript
    if ($LASTEXITCODE -ne 0) {
        throw "setup-pc.ps1 执行失败 (exit=$LASTEXITCODE)"
    }
    $savedAfterDialog = Read-SavedExePath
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

# Step 4: Check PC DLL patch status
$dllNames = Get-FridaAndVictimNames
$FridaDllName = $dllNames.FridaDllName
$VictimDllName = $dllNames.VictimDllName
$VictimDllPath = Join-Path $GameDir $VictimDllName
$VictimBakPath = Join-Path $GameDir ($VictimDllName + ".bak")
$FridaDllPath = Join-Path $GameDir $FridaDllName

if (-not (Test-Path -LiteralPath $VictimDllPath -PathType Leaf)) {
    throw "游戏目录中未找到目标 DLL: $VictimDllPath"
}

$dllPatched = Test-DllContainsAscii -FilePath $VictimDllPath -Needle $FridaDllName
$fridaPresent = Test-Path -LiteralPath $FridaDllPath -PathType Leaf
$bakPresent = Test-Path -LiteralPath $VictimBakPath -PathType Leaf
$savedExe = Read-SavedExePath
$savedMatches = ((Normalize-PathString $savedExe) -ne "") -and ((Normalize-PathString $savedExe) -ieq (Normalize-PathString $DetectedExe))

$patchComplete = $dllPatched -and $fridaPresent -and $bakPresent -and $savedMatches
if ($patchComplete) {
    Write-Host "[OK] PC 客户端补丁就绪 ($VictimDllName 已导入 $FridaDllName，.bak 与 gadget 均存在)" -ForegroundColor Green
} else {
    $issues = @()
    if (-not $dllPatched) { $issues += "$VictimDllName 未导入 $FridaDllName" }
    if (-not $fridaPresent) { $issues += "缺少 $FridaDllName" }
    if (-not $bakPresent) { $issues += "缺少备份 $VictimDllName.bak" }
    if (-not $savedMatches) { $issues += "client/ak_exe_filepath.txt 未指向当前路径" }
    $issueText = ($issues -join "; ")

    if ($CheckOnly) {
        Write-Host "[WARN] PC 客户端补丁不完整: $issueText" -ForegroundColor Yellow
    } else {
        $runningBeforePatch = Get-Process -Name "Arknights" -ErrorAction SilentlyContinue
        if ($runningBeforePatch) {
            throw "检测到 Arknights.exe 正在运行，无法写入 DLL 补丁。请先关闭游戏后重试。"
        }

        Write-Host "==> 需要安装/修复 PC 客户端补丁: $issueText" -ForegroundColor Yellow

        # Client update guard: refresh stale .bak if launcher updated the unpatched DLL
        if ((-not $dllPatched) -and $bakPresent) {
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
                "-ExePath", "`"$DetectedExe`""
            )
            $elevProc = Start-Process -FilePath $currentPsExe -Verb RunAs -Wait -PassThru -ArgumentList $elevArgs
            if ($elevProc.ExitCode -ne 0) {
                throw "提权执行 setup-pc.ps1 失败 (exit=$($elevProc.ExitCode))"
            }
        } else {
            & $SetupPcScript -ExePath $DetectedExe
            if ($LASTEXITCODE -ne 0) {
                throw "setup-pc.ps1 执行失败 (exit=$LASTEXITCODE)"
            }
        }

        # Re-verify patch result
        $dllPatched = Test-DllContainsAscii -FilePath $VictimDllPath -Needle $FridaDllName
        $fridaPresent = Test-Path -LiteralPath $FridaDllPath -PathType Leaf
        $bakPresent = Test-Path -LiteralPath $VictimBakPath -PathType Leaf
        $savedExe = Read-SavedExePath
        $savedMatches = ((Normalize-PathString $savedExe) -ne "") -and ((Normalize-PathString $savedExe) -ieq (Normalize-PathString $DetectedExe))
        if (-not ($dllPatched -and $fridaPresent -and $bakPresent -and $savedMatches)) {
            throw "PC 客户端补丁校验仍未通过: dllPatched=$dllPatched, fridaPresent=$fridaPresent, bakPresent=$bakPresent, savedMatches=$savedMatches"
        }
        Write-Host "[OK] PC 客户端补丁已安装并校验通过" -ForegroundColor Green
    }
}

# Step 5: Resolve server host/port & check health
$endpoint = Resolve-ServerEndpoint
$ResolvedHost = $endpoint.Host
$ConfiguredPort = $endpoint.Port
$ExplicitPort = ($Port -gt 0)
$target = Resolve-ActiveServerTarget -TargetHost $ResolvedHost -ConfiguredPort $ConfiguredPort -ExplicitPort $ExplicitPort
$ActivePort = [int]$target.Port
$gameProc = Get-Process -Name "Arknights" -ErrorAction SilentlyContinue

if ($CheckOnly) {
    if ($target.State -eq "REUSE") {
        Write-Host "[OK] 本地服务端 (http://${ResolvedHost}:${ActivePort}): RUNNING" -ForegroundColor Green
    } elseif ($target.State -eq "FALLBACK_START") {
        Write-Host "[WARN] 默认端口 ${ResolvedHost}:$($target.ConflictPort) 已被 $($target.ConflictOwner) 占用" -ForegroundColor Yellow
        Write-Host "[OK] 启动时将自动切换至空闲端口: http://${ResolvedHost}:${ActivePort}" -ForegroundColor Green
    } elseif ($target.State -eq "START") {
        Write-Host "[INFO] 本地服务端 (http://${ResolvedHost}:${ActivePort}): STOPPED" -ForegroundColor DarkGray
    } else {
        Write-Host "[ERROR] 端口 ${ResolvedHost}:${ActivePort} 已被 $($target.ConflictOwner) 占用" -ForegroundColor Red
    }

    if ($gameProc) {
        $pids = ($gameProc | Select-Object -ExpandProperty Id) -join ", "
        Write-Host "[WARN] Arknights.exe 状态: RUNNING (PID: $pids)" -ForegroundColor Yellow
    } else {
        Write-Host "[INFO] Arknights.exe 状态: STOPPED" -ForegroundColor DarkGray
    }

    if ($target.State -eq "CONFLICT") {
        exit 1
    }
    exit 0
}

$spawnedServer = $null
try {
    if ($target.State -eq "CONFLICT") {
        throw "端口 ${ResolvedHost}:${ActivePort} 已被 $($target.ConflictOwner) 占用，请关闭该程序或指定其他空闲端口。"
    } elseif ($target.State -eq "REUSE") {
        Write-Host "[OK] Reusing running OpenBachelorS on http://${ResolvedHost}:${ActivePort}" -ForegroundColor Green
    } else {
        if ($target.State -eq "FALLBACK_START") {
            Write-Host "[WARN] 默认端口 ${ResolvedHost}:$($target.ConflictPort) 已被 $($target.ConflictOwner) 占用，自动切换至空闲端口 ${ResolvedHost}:${ActivePort}" -ForegroundColor Yellow
        }

        $psExe = Get-PowerShellExe
        $serverArgs = @(
            "-NoProfile",
            "-ExecutionPolicy", "Bypass",
            "-File", "`"$StartServerScript`"",
            "-HostAddr", $ResolvedHost,
            "-Port", "$ActivePort"
        )
        if ($Reload) {
            $serverArgs += "-Reload"
        }

        Write-Host "==> 正在新窗口启动本地服务端 (http://${ResolvedHost}:${ActivePort})..." -ForegroundColor Cyan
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
        Write-Host "[OK] 本地服务端已就绪: http://${ResolvedHost}:${ActivePort} (Swagger: /docs)" -ForegroundColor Green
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

    $clientParams = @{
        ServerHost = $ResolvedHost
        ServerPort = $ActivePort
    }
    if ($NoProxy) { $clientParams.NoProxy = $true }
    if ($DumpJson) { $clientParams.DumpJson = $true }
    if ($NoCli) { $clientParams.NoCli = $true }
    if ($NoIllustFallback) { $clientParams.NoIllustFallback = $true }
    if ($SelfTestIllust) { $clientParams.SelfTestIllust = $true }

    Write-Host "==> 正在启动 OpenBachelorC PC 客户端启动器..." -ForegroundColor Cyan
    & $StartClientScript @clientParams
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
} finally {
    # Step 7: Cleanup spawned server process tree unless -KeepServer
    if ($spawnedServer -and (-not $KeepServer) -and (-not $spawnedServer.HasExited)) {
        Write-Host "==> 正在关闭本次启动的本地服务端窗口..." -ForegroundColor DarkGray
        & taskkill /PID $spawnedServer.Id /T /F 2>$null | Out-Null
    }
}
