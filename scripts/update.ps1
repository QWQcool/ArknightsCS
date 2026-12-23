$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot

Write-Host "==> Resetting local patches in server/..." -ForegroundColor Cyan
python (Join-Path $Root "patches\apply_patches.py") --reset
if ($LASTEXITCODE -ne 0) { throw "patch reset failed" }

Write-Host "==> Updating submodules from upstream..." -ForegroundColor Cyan
git -C $Root submodule update --remote --merge
if ($LASTEXITCODE -ne 0) { throw "git submodule update failed" }

Write-Host "==> Re-applying roguelike & compatibility patches..." -ForegroundColor Cyan
python (Join-Path $Root "patches\apply_patches.py")
if ($LASTEXITCODE -ne 0) { throw "patch re-apply failed" }

Write-Host "==> Update complete! If upstream dependencies changed, re-run .\scripts\setup.ps1" -ForegroundColor Green
