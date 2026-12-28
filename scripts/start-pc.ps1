param(
    [switch]$NoAdmin,
    [switch]$NoCli,
    [switch]$NativeOnly,
    [switch]$Standalone,
    [switch]$NoBattleTrainer,
    [switch]$DisableImgui,
    [switch]$CheckOnly,
    [string]$ExePath = ""
)

$ErrorActionPreference = "Stop"
$LaunchScript = Join-Path $PSScriptRoot "launch-pc.ps1"

$params = @{}
if ($NoAdmin) { $params.NoAdmin = $true }
if ($NoCli) { $params.NoCli = $true }
if ($Standalone) { $params.Mode = "Standalone" }
elseif ($NativeOnly) { $params.Mode = "Native" }
if ($NoBattleTrainer) { $params.NoBattleTrainer = $true }
if ($DisableImgui) { $params.DisableImgui = $true }
if ($CheckOnly) { $params.CheckOnly = $true }
if (-not [string]::IsNullOrWhiteSpace($ExePath)) { $params.ExePath = $ExePath }

& $LaunchScript @params
exit $LASTEXITCODE
