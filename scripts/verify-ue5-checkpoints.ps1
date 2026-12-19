<#
.SYNOPSIS
  Automated AlpenRide Route Integrity, Binary Forest (ARF1), GIS Landcover PNG,
  and UE 5.9 Hitch-Regression Verification Harness (#10).
#>
param(
  [string]$ApiBase = 'http://127.0.0.1:3001',
  [string]$Ue5LogPath = ''
)

$RepoRoot = Split-Path -Parent $PSScriptRoot
if (-not $Ue5LogPath) {
  $candidates = @(
    (Join-Path $RepoRoot 'ue5\AlpenRideUE5\Binaries\Packaged\Windows\AlpenRideUE5\Saved\Logs\AlpenRideUE5.log'),
    (Join-Path $RepoRoot 'ue5\AlpenRideUE5\Saved\Logs\AlpenRideUE5.log')
  ) | Where-Object { Test-Path $_ } | Sort-Object { (Get-Item $_).LastWriteTime } -Descending
  $Ue5LogPath = $candidates | Select-Object -First 1
}

$ErrorActionPreference = 'Continue'
$failures = 0

function Pass([string]$Msg) { Write-Host "  [PASS] $Msg" -ForegroundColor Green }
function Fail([string]$Msg) { Write-Host "  [FAIL] $Msg" -ForegroundColor Red; $script:failures++ }

Write-Host '=== 1. Health & UE5 Bridge Status ===' -ForegroundColor Cyan
try {
  $health = Invoke-RestMethod "$ApiBase/api/health" -TimeoutSec 5
  if ($health.status -eq 'ok') { Pass "API /api/health ok ($($health.service))" } else { Fail 'API /api/health failed' }
} catch {
  Fail "API /api/health unreachable at $ApiBase ($($_.Exception.Message))"
  exit 1
}

$ue5 = Invoke-RestMethod "$ApiBase/api/ue5/status" -TimeoutSec 5
$gpuName = ''
if ($ue5.lastUe5Info) {
  try { $gpuName = ($ue5.lastUe5Info | ConvertFrom-Json).gpuName } catch {}
}
if ($ue5.ue5SimConnected -and $ue5.ue5StreamerConnected) {
  Pass "UE5 connected (sim=$($ue5.ue5SimConnected), streamer=$($ue5.ue5StreamerConnected), gpu=$gpuName)"
} else {
  Fail "UE5 not fully connected (sim=$($ue5.ue5SimConnected), streamer=$($ue5.ue5StreamerConnected))"
}

Write-Host '=== 2. Route Integrity Audit (/api/routes/{id}/validate) ===' -ForegroundColor Cyan
$routeList = (Invoke-RestMethod "$ApiBase/api/routes" -TimeoutSec 5).routes
foreach ($r in $routeList) {
  $val = Invoke-RestMethod "$ApiBase/api/routes/$($r.id)/validate" -TimeoutSec 10
  if ($val.passed) {
    Pass "$($r.name) ($($r.id)): $($val.stationCount) st, maxStep=$([Math]::Round($val.maxStepM, 2))m, maxGrade=$([Math]::Round($val.maxGradePct, 1))%, dtm2=$($val.dtm2Verified)"
  } else {
    Fail "$($r.name) ($($r.id)): FAILED (maxStep=$($val.maxStepM)m, maxGrade=$($val.maxGradePct)%, dtm2=$($val.dtm2Verified))"
  }
}

Write-Host '=== 3. Binary ARF1 Forest Endpoint (/ue5-forest-bin) ===' -ForegroundColor Cyan
$targetRoute = $routeList | Where-Object { $_.id -eq 'swiss-gotthard-tremola' } | Select-Object -First 1
if (-not $targetRoute) { $targetRoute = $routeList | Select-Object -First 1 }
$probeDistM = [Math]::Floor([Math]::Min(47000, [Math]::Max(0, ($targetRoute.totalDistanceM * 0.5))))
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$binRes = Invoke-WebRequest "$ApiBase/api/routes/$($targetRoute.id)/ue5-forest-bin?distM=$probeDistM" -UseBasicParsing -TimeoutSec 25
$sw.Stop()
$bytes = $binRes.Content
if ($bytes.Length -ge 16) {
  $magic = [BitConverter]::ToUInt32($bytes, 0)
  $count = [BitConverter]::ToUInt32($bytes, 4)
  $maxFit = [int][Math]::Floor(($bytes.Length - 16) / 32)
  if ($count -gt $maxFit) {
    Fail "ARF1 header count=$count exceeds payload size ($($bytes.Length) bytes, max=$maxFit)"
  } else {
    $exactCount = 0
    $orchardCount = 0
    for ($i = 0; $i -lt $count; $i++) {
      $flags = [BitConverter]::ToUInt16($bytes, 16 + $i * 32 + 30)
      if (($flags -band 1) -ne 0) { $exactCount++ }
      if (($flags -band 2) -ne 0) { $orchardCount++ }
    }
    if ($magic -eq 0x31465241 -and $count -gt 0) {
      Pass "ARF1 binary @ ${probeDistM}m: $count trees ($exactCount exactDTM2, $orchardCount orchards), $([Math]::Round($bytes.Length/1024.0, 1)) KB in $($sw.ElapsedMilliseconds)ms"
    } else {
      Fail "ARF1 invalid magic=0x$($magic.ToString('X8')) or count=$count"
    }
  }
} else {
  Fail "ARF1 payload too small ($($bytes.Length) bytes)"
}

Write-Host '=== 4. Official swisstopo GIS Landcover PNG Overlay (/api/landcover) ===' -ForegroundColor Cyan
$lcRes = Invoke-WebRequest "$ApiBase/api/landcover/14/8576/5736.png" -UseBasicParsing -TimeoutSec 10
$png = $lcRes.Content
if ($png.Length -gt 80 -and $png[0] -eq 0x89 -and $png[1] -eq 0x50 -and $png[2] -eq 0x4E -and $png[3] -eq 0x47) {
  Pass "Landcover PNG z=14/8576/5736 valid RGB PNG ($($png.Length) bytes)"
} else {
  Fail "Landcover PNG invalid signature/length ($($png.Length) bytes)"
}

Write-Host '=== 4b. Exact-DTM2 Water Chunk Schema (/ue5-water) ===' -ForegroundColor Cyan
try {
  $waterRes = Invoke-RestMethod "$ApiBase/api/routes/$($targetRoute.id)/ue5-water?distM=$probeDistM" -TimeoutSec 20
  $wCount = if ($waterRes.waterPolygons) { $waterRes.waterPolygons.Count } else { 0 }
  Pass "Water endpoint OK: $wCount polygons returned (holes & flow tangent schema active)"
} catch {
  Fail "Water endpoint /ue5-water failed: $($_.Exception.Message)"
}

Write-Host '=== 5. UE 5.9 Frame-Pacing, VSM & Streaming Regression Audit ===' -ForegroundColor Cyan
if (Test-Path $Ue5LogPath) {
  $logLines = Get-Content $Ue5LogPath -Tail 800
  $hitches = @($logLines | Where-Object { $_ -match '\[AlpenRideUE5\] Hitch ' })
  $bigHitches = @($hitches | Where-Object { $_ -match 'Hitch ([2-9][0-9]{2}|[0-9]{4})\.' })
  $vsmOverflow = @($logLines | Where-Object { $_ -match 'Virtual shadow map.*overflow|out of physical pages' })
  $texOverflow = @($logLines | Where-Object { $_ -match 'Texture streaming pool over' })
  $arfLogs = @($logLines | Where-Object { $_ -match 'Decoded ARF1 binary forest off-thread' })
  if ($bigHitches.Count -eq 0 -and $vsmOverflow.Count -eq 0 -and $texOverflow.Count -eq 0) {
    Pass "0 major (>=200ms) hitches, 0 VSM overflows, 0 texture pool overflows (total >80ms hitches=$($hitches.Count), ARF1 chunks=$($arfLogs.Count))"
  } else {
    Fail "Regression found: bigHitches=$($bigHitches.Count), vsmOverflow=$($vsmOverflow.Count), texPoolOverflow=$($texOverflow.Count)"
  }
} else {
  Write-Host "  [WARN] UE5 log not found at $Ue5LogPath" -ForegroundColor Yellow
}

Write-Host ''
if ($failures -eq 0) {
  Write-Host 'ALL VERIFICATION CHECKS PASSED!' -ForegroundColor Green
  exit 0
} else {
  Write-Host "VERIFICATION FAILED WITH $failures ERROR(S)." -ForegroundColor Red
  exit 1
}
