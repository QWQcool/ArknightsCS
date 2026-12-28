param(
    [switch]$Clean,
    [ValidateSet("All", "Bootstrap", "Mod")]
    [string]$Target = "All"
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$NativeBuild = Join-Path $Root "ak-native\build.ps1"

if (-not (Test-Path $NativeBuild)) {
    throw "ak-native/build.ps1 not found."
}

$global:LASTEXITCODE = 0
$argsMap = @{ Target = $Target }
if ($Clean) { $argsMap["Clean"] = $true }
& $NativeBuild @argsMap
if ($LASTEXITCODE -ne 0) {
    throw "ak-native build failed with exit code $LASTEXITCODE"
}
