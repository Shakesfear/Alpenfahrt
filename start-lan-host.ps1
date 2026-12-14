<#
.SYNOPSIS
  Starts AlpenRide on this workstation so a remote laptop at your smart trainer
  can open it over LAN HTTPS (required for Web Bluetooth: Tacx NEO Bike + Garmin HRM-Pro Plus).

.EXAMPLE
  .\start-lan-host.ps1
  .\start-lan-host.ps1 -Rebuild
#>
param(
  [switch]$Rebuild,
  [int]$HttpPort = 3001,
  [int]$HttpsPort = 3443
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RepoRoot

$DistIndex = Join-Path $RepoRoot 'apps\web\dist\index.html'
$ApiDll = Join-Path $RepoRoot 'backend\src\AlpenRide.Api\bin\Release\net9.0\AlpenRide.Api.dll'

if ($Rebuild -or -not (Test-Path $DistIndex)) {
  Write-Host '[AlpenRide] Building production web frontend (apps/web/dist)...' -ForegroundColor Cyan
  npm run build --workspace=@swiss-cycling/ble
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  npm run build --workspace=@swiss-cycling/web
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if ($Rebuild -or -not (Test-Path $ApiDll)) {
  Write-Host '[AlpenRide] Building C# AlpenRide.Api (Release)...' -ForegroundColor Cyan
  dotnet build backend/src/AlpenRide.Api/AlpenRide.Api.csproj -c Release
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

# Helpful one-time Windows Firewall notice
Write-Host ''
Write-Host 'If your laptop cannot connect, allow ports in an Admin PowerShell once:' -ForegroundColor Yellow
Write-Host "  New-NetFirewallRule -DisplayName 'AlpenRide LAN HTTPS' -Direction Inbound -Protocol TCP -LocalPort $HttpsPort,$HttpPort -Action Allow" -ForegroundColor DarkGray
Write-Host ''

$env:LAN_HOST = '1'
$env:PORT = "$HttpPort"
$env:HTTPS_PORT = "$HttpsPort"
$env:CYCLING_DB_PATH = (Join-Path $RepoRoot 'apps\api\data\cycling-cache.sqlite')
$env:WEB_DIST_DIR = (Join-Path $RepoRoot 'apps\web\dist')

dotnet $ApiDll
