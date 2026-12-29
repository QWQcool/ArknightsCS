# launch-companion.ps1 — Launch the unified ArknightsCS WebView2 Shell (Launcher / Console / SideRail / HUD)
param(
    [ValidateSet("Launcher", "Console", "Rail", "Hud")]
    [string]$Mode = "Console",
    [string]$Url = ""
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$RootExe = Join-Path $Root "ArknightsCS.exe"
$BuildPrimaryExe = Join-Path $Root "ak-companion\build\ArknightsCS.exe"
$LegacyExe = Join-Path $Root "ak-companion\build\ak-companion.exe"

function Test-PeImportsWebView2Loader([string]$ExePath) {
    try {
        $bytes = [System.IO.File]::ReadAllBytes($ExePath)
        if ($bytes.Length -lt 0x100 -or $bytes[0] -ne 0x4D -or $bytes[1] -ne 0x5A) { return $false }
        $peOff = [int][System.BitConverter]::ToUInt32($bytes, 0x3C)
        if ($peOff -lt 0x40 -or ($peOff + 0x108) -gt $bytes.Length) { return $false }
        $numSections = [int][System.BitConverter]::ToUInt16($bytes, $peOff + 6)
        $optSize = [int][System.BitConverter]::ToUInt16($bytes, $peOff + 20)
        $optOff = $peOff + 24
        if ([System.BitConverter]::ToUInt16($bytes, $optOff) -ne 0x020B) { return $false }
        $impRva = [System.BitConverter]::ToUInt32($bytes, $optOff + 120)
        if ($impRva -eq 0) { return $false }
        $secTableOff = $optOff + $optSize
        $sections = @()
        for ($s = 0; $s -lt $numSections; $s++) {
            $so = $secTableOff + ($s * 40)
            if (($so + 40) -gt $bytes.Length) { break }
            $vSize = [System.BitConverter]::ToUInt32($bytes, $so + 8)
            $vAddr = [System.BitConverter]::ToUInt32($bytes, $so + 12)
            $rawSize = [System.BitConverter]::ToUInt32($bytes, $so + 16)
            $rawPtr = [System.BitConverter]::ToUInt32($bytes, $so + 20)
            $sections += [PSCustomObject]@{ VAddr = [int64]$vAddr; Span = [Math]::Max([int64]$vSize, [int64]$rawSize); RawPtr = [int64]$rawPtr }
        }
        $rvaToOff = {
            param([int64]$rva)
            foreach ($sec in $sections) {
                if ($rva -ge $sec.VAddr -and $rva -lt ($sec.VAddr + $sec.Span)) { return [int]($sec.RawPtr + ($rva - $sec.VAddr)) }
            }
            return -1
        }
        $descOff = & $rvaToOff ([int64]$impRva)
        if ($descOff -lt 0) { return $false }
        for ($idx = 0; $idx -lt 512; $idx++) {
            $o = $descOff + ($idx * 20)
            if (($o + 20) -gt $bytes.Length) { break }
            $orig = [System.BitConverter]::ToUInt32($bytes, $o)
            $nameRva = [System.BitConverter]::ToUInt32($bytes, $o + 12)
            $ft = [System.BitConverter]::ToUInt32($bytes, $o + 16)
            if ($orig -eq 0 -and $nameRva -eq 0 -and $ft -eq 0) { break }
            if ($nameRva -eq 0) { continue }
            $no = & $rvaToOff ([int64]$nameRva)
            if ($no -lt 0 -or $no -ge $bytes.Length) { continue }
            $eo = $no
            while ($eo -lt $bytes.Length -and $bytes[$eo] -ne 0 -and ($eo - $no) -lt 260) { $eo++ }
            if ($eo -gt $no) {
                $name = [System.Text.Encoding]::ASCII.GetString($bytes, $no, $eo - $no)
                if ($name -ieq "WebView2Loader.dll") { return $true }
            }
        }
    } catch {}
    return $false
}

function Resolve-CompanionExe {
    foreach ($cand in @($RootExe, $BuildPrimaryExe, $LegacyExe)) {
        if (Test-Path -LiteralPath $cand -PathType Leaf) {
            if (Test-PeImportsWebView2Loader $cand) {
                $loaderPath = Join-Path (Split-Path -Parent $cand) "WebView2Loader.dll"
                if (-not (Test-Path -LiteralPath $loaderPath -PathType Leaf)) {
                    Write-Warning "Skipping $cand because it dynamically imports WebView2Loader.dll which is missing beside it."
                    continue
                }
            }
            return $cand
        }
    }
    return $null
}

if ($Url -and ($Url -notmatch '^http://(127\.0\.0\.1|localhost):\d{1,5}/?$')) {
    throw "Invalid -Url '$Url': only loopback http://127.0.0.1:<port> or http://localhost:<port> is permitted."
}

$Exe = Resolve-CompanionExe
if (-not $Exe) {
    Write-Host "[companion] Binary not built yet; building now..." -ForegroundColor Yellow
    & (Join-Path $PSScriptRoot "build-companion.ps1")
    $Exe = Resolve-CompanionExe
    if (-not $Exe) {
        throw "ArknightsCS.exe not found after running build-companion.ps1"
    }
}

$argsList = @("--mode", $Mode.ToLowerInvariant())
if ($Url) {
    $argsList += @("--url", $Url)
}

Write-Host "[companion] Launching $Exe $($argsList -join ' ')" -ForegroundColor Cyan
Start-Process -FilePath $Exe -ArgumentList $argsList
