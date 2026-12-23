param(
    [string]$ExePath = ""
)

# Patches the official Windows PC Arknights client by picking Arknights.exe via a GUI dialog
# (or directly via -ExePath). Backs up the original DLL to *.bak so .\scripts\restore-pc.ps1
# can cleanly restore it.
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
$ClientDir = Join-Path $Root "client"
$VenvPy = Join-Path $ClientDir ".venv\Scripts\python.exe"

if (-not (Test-Path $VenvPy)) {
    throw "client/.venv not found. Run .\scripts\setup.ps1 first."
}

$ResolvedExe = ""
if ($ExePath) {
    if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
        throw "Arknights.exe not found at: $ExePath"
    }
    $ResolvedExe = (Resolve-Path -LiteralPath $ExePath).Path
    Write-Host "==> Installing local PC patch for: $ResolvedExe" -ForegroundColor Cyan
} else {
    Write-Host "==> Select Arknights.exe in the popup dialog to install the local PC patch..." -ForegroundColor Cyan
}

Push-Location $ClientDir
try {
    if ($ResolvedExe) {
        & $VenvPy -c "import sys, tkinter.filedialog as fd; sys.path.insert(0, 'src/launcher/openbachelorc'); fd.askopenfilename = lambda **kw: sys.argv[1]; import setup_pc; setup_pc.main()" $ResolvedExe
    } else {
        & $VenvPy "src\launcher\openbachelorc\setup_pc.py"
    }
} finally {
    Pop-Location
}
