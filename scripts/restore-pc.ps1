param(
    [string]$ExePath = ""
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot

$ResolvedExe = $ExePath
if (-not $ResolvedExe) {
    foreach ($candidate in @(
        (Join-Path $Root "ak_exe_filepath.txt"),
        (Join-Path $Root "client\ak_exe_filepath.txt")
    )) {
        if (Test-Path -LiteralPath $candidate) {
            $ResolvedExe = (Get-Content -LiteralPath $candidate -Raw).Trim()
            if ($ResolvedExe) { break }
        }
    }
}

if (-not $ResolvedExe) {
    throw "No recorded Arknights.exe path found. Pass -ExePath '<path>\Arknights.exe'."
}
$ResolvedExe = $ResolvedExe.Trim().Trim('"')
if ($ResolvedExe.StartsWith("\\") -or $ResolvedExe.StartsWith("//") -or ((Split-Path -Leaf $ResolvedExe) -ine "Arknights.exe")) {
    throw "Invalid Arknights.exe path: $ResolvedExe"
}

$GameDir = Split-Path -Parent $ResolvedExe
$Victim = Join-Path $GameDir "hgdownloadsdk.dll"
$Bak = Join-Path $GameDir "hgdownloadsdk.dll.bak"
$BakPrev = Join-Path $GameDir "hgdownloadsdk.dll.bak.prev"
$ManifestPath = Join-Path $GameDir ".ak_patch_manifest.json"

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

function Test-DllContainsAscii([string]$FilePath, [string]$Needle) {
    $bytes = [System.IO.File]::ReadAllBytes($FilePath)
    $text = [System.Text.Encoding]::GetEncoding(28591).GetString($bytes)
    return $text.Contains($Needle)
}

if (-not (Test-Path -LiteralPath $Bak -PathType Leaf)) {
    throw "Backup not found: $Bak"
}
if (-not (Test-ValidPe64Dll $Bak)) {
    $prevHint = if (Test-ValidPe64Dll $BakPrev) { " A valid previous backup exists at: $BakPrev" } else { "" }
    throw "Backup failed x64 PE validation: $Bak.$prevHint Refusing to restore."
}
if ((Test-DllContainsAscii -FilePath $Bak -Needle "_ak_bootstrap_init") -or
    (Test-DllContainsAscii -FilePath $Bak -Needle "_frida_application_query_options_deserialize")) {
    throw "Backup $Bak appears to already be patched; refusing to restore."
}

Write-Host "==> Restoring original hgdownloadsdk.dll from validated backup..." -ForegroundColor Cyan
$tmpVictim = Join-Path $GameDir (".hgdownloadsdk.dll.restore." + $PID + ".tmp")
try {
    Copy-Item -LiteralPath $Bak -Destination $tmpVictim -Force
    if (-not (Test-ValidPe64Dll $tmpVictim)) {
        throw "Temporary restored copy failed x64 PE validation."
    }
    if (Test-Path -LiteralPath $Victim -PathType Leaf) {
        [System.IO.File]::Replace($tmpVictim, $Victim, [NullString]::Value)
    } else {
        Move-Item -LiteralPath $tmpVictim -Destination $Victim -Force
    }
} finally {
    if (Test-Path -LiteralPath $tmpVictim -PathType Leaf) {
        Remove-Item -LiteralPath $tmpVictim -Force -ErrorAction SilentlyContinue
    }
}

$manifestUsed = $false
if (Test-Path -LiteralPath $ManifestPath -PathType Leaf) {
    try {
        $manifest = Get-Content -LiteralPath $ManifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $entries = @()
        if ($manifest.installed_files) {
            $entries += @($manifest.installed_files)
        }
        $logEntries = @()
        if ($manifest.runtime_logs) {
            $logEntries += @($manifest.runtime_logs)
        }
        foreach ($entry in $entries) {
            $fname = ""
            $expectedSha = ""
            $kind = ""
            if ($entry -is [string]) {
                $fname = $entry
            } elseif ($entry -and $entry.name) {
                $fname = [string]$entry.name
                $expectedSha = [string]$entry.sha256
                $kind = [string]$entry.kind
            }
            if ([string]::IsNullOrWhiteSpace($fname) -or $fname.Contains('\') -or $fname.Contains('/') -or $fname.Contains('..')) {
                continue
            }
            if ($fname -ieq "hgdownloadsdk.dll" -or $fname -like "hgdownloadsdk.dll.bak*") {
                continue
            }
            $fp = Join-Path $GameDir $fname
            if (-not (Test-Path -LiteralPath $fp -PathType Leaf)) {
                continue
            }
            if ($kind -eq "dll" -and (-not [string]::IsNullOrWhiteSpace($expectedSha))) {
                $actualSha = (Get-FileHash -LiteralPath $fp -Algorithm SHA256).Hash
                if ($actualSha -ine $expectedSha) {
                    Write-Warning "Skipping $fname because SHA256 does not match manifest (preserving modified/unrelated file)."
                    continue
                }
            }
            Remove-Item -LiteralPath $fp -Force
            Write-Host "    removed $fname (from manifest)" -ForegroundColor DarkGray
        }
        foreach ($logName in $logEntries) {
            $ln = [string]$logName
            if ([string]::IsNullOrWhiteSpace($ln) -or $ln.Contains('\') -or $ln.Contains('/') -or $ln.Contains('..')) {
                continue
            }
            $lp = Join-Path $GameDir $ln
            if (Test-Path -LiteralPath $lp -PathType Leaf) {
                Remove-Item -LiteralPath $lp -Force
                Write-Host "    removed $ln" -ForegroundColor DarkGray
            }
        }
        Remove-Item -LiteralPath $ManifestPath -Force
        $manifestUsed = $true
    } catch {
        Write-Warning "Failed to parse $ManifestPath ($_); falling back to minimal safe cleanup."
    }
}

if (-not $manifestUsed) {
    foreach ($extra in @("ak_bootstrap.dll", "ak_native.ini")) {
        $fp = Join-Path $GameDir $extra
        if (Test-Path -LiteralPath $fp -PathType Leaf) {
            Remove-Item -LiteralPath $fp -Force
            Write-Host "    removed $extra" -ForegroundColor DarkGray
        }
    }
}

foreach ($txt in @(
    (Join-Path $Root "ak_exe_filepath.txt"),
    (Join-Path $Root "client\ak_exe_filepath.txt")
)) {
    if (Test-Path -LiteralPath $txt) {
        Remove-Item -LiteralPath $txt -Force
    }
}

Write-Host "==> Official/Bilibili Windows PC client cleanly restored!" -ForegroundColor Green
exit 0
