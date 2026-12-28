[CmdletBinding()]
param(
    [switch]$Enable,
    [switch]$Disable,
    [switch]$ExposeAdmin,
    [switch]$Status
)

$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$ConfigPath = Join-Path $Root "ak-server\conf\config.json"

if ($Enable -and $Disable) {
    throw "Cannot specify both -Enable and -Disable."
}

if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) {
    throw "Config file not found: $ConfigPath"
}

function Get-LanIPv4Addresses {
    $results = @()
    try {
        $addrs = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop | Where-Object {
            $_.IPAddress -notlike "127.*" -and
            $_.IPAddress -notlike "169.254.*" -and
            $_.PrefixOrigin -ne "WellKnown"
        }
        foreach ($a in $addrs) {
            $adapter = Get-NetAdapter -InterfaceIndex $a.InterfaceIndex -ErrorAction SilentlyContinue
            if ($adapter -and $adapter.Status -ne "Up") {
                continue
            }
            $alias = if ($adapter) { $adapter.Name } else { $a.InterfaceAlias }
            $results += [pscustomobject]@{
                IP    = $a.IPAddress
                Alias = $alias
            }
        }
    } catch {
        # Fallback for environments without NetTCPIP cmdlets
        $fallback = [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) |
            Where-Object {
                $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork -and
                $_.IPAddressToString -notlike "127.*" -and
                $_.IPAddressToString -notlike "169.254.*"
            }
        foreach ($ip in $fallback) {
            $results += [pscustomobject]@{
                IP    = $ip.IPAddressToString
                Alias = "NIC"
            }
        }
    }
    return $results | Sort-Object IP -Unique
}

function Save-ConfigJson([object]$Obj, [string]$Path) {
    $json = $Obj | ConvertTo-Json -Depth 10
    [System.IO.File]::WriteAllText($Path, $json + "`r`n", (New-Object System.Text.UTF8Encoding($false)))
}

$cfg = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
$changed = $false
$isWriteMode = ($Enable -or $Disable -or $ExposeAdmin)

if (-not $isWriteMode -or ($Status -and -not $isWriteMode)) {
    Write-Host "=== ArknightsCS LAN Status (Read-Only) ===" -ForegroundColor Cyan
}

if ($Enable) {
    $cfg.host = "0.0.0.0"
    if ($ExposeAdmin) {
        Write-Host "[WARN] -ExposeAdmin enabled: Admin / Web GM API has NO authentication!" -ForegroundColor Red
        Write-Host "[WARN] Only expose admin_host=0.0.0.0 on a trusted private LAN, and run -Disable afterwards." -ForegroundColor Yellow
        $cfg.admin_host = "0.0.0.0"
    } else {
        $cfg.admin_host = "127.0.0.1"
    }
    $changed = $true
    Write-Host "[OK] LAN access ENABLED (game host=0.0.0.0, admin_host=$($cfg.admin_host))" -ForegroundColor Green
} elseif ($Disable) {
    $cfg.host = "127.0.0.1"
    $cfg.admin_host = "127.0.0.1"
    $changed = $true
    Write-Host "[OK] LAN access DISABLED (host=127.0.0.1, admin_host=127.0.0.1)" -ForegroundColor Green
} elseif ($ExposeAdmin) {
    Write-Host "[WARN] -ExposeAdmin enabled: Admin / Web GM API has NO authentication!" -ForegroundColor Red
    Write-Host "[WARN] Only expose admin_host=0.0.0.0 on a trusted private LAN, and run -Disable afterwards." -ForegroundColor Yellow
    $cfg.admin_host = "0.0.0.0"
    $changed = $true
    Write-Host "[OK] Admin host updated to 0.0.0.0 (game host remains $($cfg.host))" -ForegroundColor Yellow
}

if ($changed) {
    Save-ConfigJson -Obj $cfg -Path $ConfigPath
    Write-Host "     Updated: $ConfigPath" -ForegroundColor DarkGray
    Write-Host "     Restart ak-server for the new bind address to take effect." -ForegroundColor DarkYellow
}

$gameHost = if ($cfg.host) { [string]$cfg.host } else { "127.0.0.1" }
$gamePort = if ($cfg.port) { [int]$cfg.port } else { 8443 }
$adminHost = if ($cfg.admin_host) { [string]$cfg.admin_host } else { "127.0.0.1" }
$adminPort = if ($cfg.admin_port) { [int]$cfg.admin_port } else { 8444 }

Write-Host ""
Write-Host "Config : $ConfigPath"
Write-Host "Game   : ${gameHost}:${gamePort} ($(if ($gameHost -eq '0.0.0.0') { 'LAN enabled' } else { 'localhost only' }))"
Write-Host "Admin  : ${adminHost}:${adminPort} ($(if ($adminHost -eq '0.0.0.0') { 'EXPOSED ON LAN - CAUTION' } else { 'localhost only' }))"

$lanIps = @(Get-LanIPv4Addresses)
Write-Host ""
if ($lanIps.Count -gt 0) {
    Write-Host "Active LAN IPv4 addresses:" -ForegroundColor Cyan
    foreach ($entry in $lanIps) {
        Write-Host ("  - {0} ({1}) -> Game: http://{0}:{2}" -f $entry.IP, $entry.Alias, $gamePort)
        if ($adminHost -eq "0.0.0.0") {
            Write-Host ("    Admin/Web GM: http://{0}:{1} (no auth!)" -f $entry.IP, $adminPort) -ForegroundColor Yellow
        }
    }
} else {
    Write-Host "No active non-loopback IPv4 addresses detected." -ForegroundColor Yellow
}

Write-Host ""
Write-Host "Optional Windows Firewall commands (NOT executed automatically; run in elevated PowerShell if needed):" -ForegroundColor DarkCyan
Write-Host "  New-NetFirewallRule -DisplayName 'ArknightsCS Game ($gamePort)' -Direction Inbound -Protocol TCP -LocalPort $gamePort -Action Allow -Profile Private"
if ($adminHost -eq "0.0.0.0") {
    Write-Host "  New-NetFirewallRule -DisplayName 'ArknightsCS Admin ($adminPort)' -Direction Inbound -Protocol TCP -LocalPort $adminPort -Action Allow -Profile Private" -ForegroundColor Yellow
}
Write-Host "To remove later:" -ForegroundColor DarkCyan
Write-Host "  Remove-NetFirewallRule -DisplayName 'ArknightsCS Game ($gamePort)'"
if ($adminHost -eq "0.0.0.0") {
    Write-Host "  Remove-NetFirewallRule -DisplayName 'ArknightsCS Admin ($adminPort)'" -ForegroundColor Yellow
}
