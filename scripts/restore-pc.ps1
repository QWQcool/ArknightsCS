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

$GameDir = Split-Path -Parent $ResolvedExe
$Victim = Join-Path $GameDir "hgdownloadsdk.dll"
$Bak = Join-Path $GameDir "hgdownloadsdk.dll.bak"

if (-not (Test-Path -LiteralPath $Bak)) {
    throw "Backup not found: $Bak"
}

Write-Host "==> Restoring original hgdownloadsdk.dll from backup..." -ForegroundColor Cyan
Copy-Item -LiteralPath $Bak -Destination $Victim -Force

foreach ($extra in @("florida-17.9.1.dll", "ak_bootstrap.dll", "ak_mod.dll", "ak_native.ini", "ak_native.log")) {
    $fp = Join-Path $GameDir $extra
    if (Test-Path -LiteralPath $fp) {
        Remove-Item -LiteralPath $fp -Force
        Write-Host "    removed $extra" -ForegroundColor DarkGray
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
