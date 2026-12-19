<#
.SYNOPSIS
  Summarizes UE 5.9 4K (3840x2160) rendering performance & regression warnings from AlpenRideUE5.log.
.EXAMPLE
  .\scripts\benchmark-ue5-4k.ps1
  .\scripts\benchmark-ue5-4k.ps1 -Ue5LogPath "ue5\AlpenRideUE5\Saved\Logs\AlpenRideUE5.log"
#>
param(
  [string]$Ue5LogPath = '',
  [string]$OutJson = ''
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot

if (-not $Ue5LogPath) {
  $candidates = @(
    (Join-Path $RepoRoot 'ue5\AlpenRideUE5\Binaries\Packaged\Windows\AlpenRideUE5\Saved\Logs\AlpenRideUE5.log'),
    (Join-Path $RepoRoot 'ue5\AlpenRideUE5\Saved\Logs\AlpenRideUE5.log')
  ) | Where-Object { Test-Path $_ } | Sort-Object { (Get-Item $_).LastWriteTime } -Descending
  $Ue5LogPath = $candidates | Select-Object -First 1
}

if (-not $Ue5LogPath -or -not (Test-Path $Ue5LogPath)) {
  Write-Host '[Benchmark UE5 4K] No UE5 log file found yet. Launch UE5 on the workstation first or pass -Ue5LogPath.' -ForegroundColor Yellow
  exit 0
}

$lines = Get-Content -LiteralPath $Ue5LogPath
$hitchMs = @()
foreach ($ln in $lines) {
  if ($ln -match '\[AlpenRideUE5\] Hitch ([0-9]+(?:\.[0-9]+)?)ms') {
    $hitchMs += [double]$Matches[1]
  }
}

$vsmOverflow = @($lines | Where-Object { $_ -match 'Virtual Shadow Map.*overflow|page pool' }).Count
$texPoolWarn = @($lines | Where-Object { $_ -match 'Texture Streaming Pool Over' }).Count
$shaderWarn = @($lines | Where-Object { $_ -match 'Failed to compile|Material.*error' }).Count
$arfChunks = @($lines | Where-Object { $_ -match 'Decoded ARF1 binary forest off-thread' }).Count
$majorHitches = @($hitchMs | Where-Object { $_ -ge 200.0 }).Count
$minorHitches = @($hitchMs | Where-Object { $_ -ge 30.0 -and $_ -lt 200.0 }).Count
$maxHitch = if ($hitchMs.Count -gt 0) { ($hitchMs | Measure-Object -Maximum).Maximum } else { 0.0 }

$report = [ordered]@{
  timestamp = (Get-Date).ToUniversalTime().ToString('o')
  target = '3840x2160 (4K 16:9, locked 60 FPS)'
  logPath = $Ue5LogPath
  lineCount = $lines.Count
  hitchesOver30ms = $minorHitches
  hitchesOver200ms = $majorHitches
  maxHitchMs = [Math]::Round($maxHitch, 2)
  vsmPoolOverflowWarnings = $vsmOverflow
  texturePoolWarnings = $texPoolWarn
  shaderCompileErrors = $shaderWarn
  arf1ChunksLoaded = $arfChunks
  exitGatePassed = ($majorHitches -eq 0 -and $vsmOverflow -eq 0 -and $shaderWarn -eq 0)
}

if (-not $OutJson) {
  $benchDir = Join-Path $RepoRoot 'data\benchmarks'
  New-Item -ItemType Directory -Force -Path $benchDir | Out-Null
  $OutJson = Join-Path $benchDir 'ue5-4k-latest.json'
}
$report | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $OutJson -Encoding UTF8
Write-Host ($report | ConvertTo-Json -Depth 4)
Write-Host "[Benchmark UE5 4K] Saved report -> $OutJson" -ForegroundColor Cyan
if (-not $report.exitGatePassed) { exit 1 }
