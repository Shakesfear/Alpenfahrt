<#
.SYNOPSIS
  Launches the full AlpenRide Option 2 Workstation Stack on your RTX 5090:
    1) C# .NET 9 AlpenRide.Api (LAN HTTPS :3443 + /ws/sim + /ws/ps WebRTC signaling)
    2) Native UE 5.9 AlpenRideUE5.exe (Nanite + Hardware Ray-Traced Lumen + Pixel Streaming 2)

.EXAMPLE
  .\start-ue5-workstation.ps1
  .\start-ue5-workstation.ps1 -ResX 5120 -ResY 1440 -Codec AV1
  .\start-ue5-workstation.ps1 -ResX 2560 -ResY 1440 -Codec H264
#>
param(
  [string]$Ue5Root = '',
  [int]$ResX = 3840,
  [int]$ResY = 2160,
  [string]$Codec = 'H264',
  [switch]$RebuildWeb,
  [switch]$RebuildUe5,
  [switch]$UseEditor,
  [switch]$ShowWindow,
  [switch]$LowGpu
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RepoRoot

# 1. Auto-detect Unreal Engine 5.x installation (registry + common folders)
if (-not $Ue5Root) {
  $candidates = @()
  try {
    $regBuilds = Get-ItemProperty 'HKCU:\SOFTWARE\Epic Games\Unreal Engine\Builds' -ErrorAction SilentlyContinue
    if ($regBuilds) {
      $regBuilds.PSObject.Properties | Where-Object { $_.Name -notlike 'PS*' } | ForEach-Object {
        $candidates += $_.Value
      }
    }
  } catch {}
  $candidates += @(
    "$env:USERPROFILE\Epic Games\UE_5.9",
    'D:\Epic Games\UE_5.9',
    'C:\Program Files\Epic Games\UE_5.9'
  )
  $Ue5Root = $candidates | Where-Object { $_ -and (Test-Path (Join-Path $_ 'Engine\Build\BatchFiles\Build.bat')) } | Select-Object -First 1
}

if (-not $Ue5Root) {
  Write-Host '[AlpenRide UE5] Unreal Engine 5 was not found. Pass -Ue5Root "<path>".' -ForegroundColor Yellow
  exit 1
}

$BuildBat = Join-Path $Ue5Root 'Engine\Build\BatchFiles\Build.bat'
$UProject = Join-Path $RepoRoot 'ue5\AlpenRideUE5\AlpenRideUE5.uproject'
$Ue5EditorDll = Join-Path $RepoRoot 'ue5\AlpenRideUE5\Binaries\Win64\UnrealEditor-AlpenRideUE5.dll'
$Ue5EditorCmd = Join-Path $Ue5Root 'Engine\Binaries\Win64\UnrealEditor-Cmd.exe'
$PackagedExe = Join-Path $RepoRoot 'ue5\AlpenRideUE5\Binaries\Packaged\Windows\AlpenRideUE5\Binaries\Win64\AlpenRideUE5.exe'
$Ue5LogFile = Join-Path $RepoRoot 'ue5\AlpenRideUE5\Saved\Logs\AlpenRideUE5.log'
$UsePackaged = (-not $UseEditor) -and (-not $RebuildUe5) -and (Test-Path $PackagedExe)

# 2. Ensure production web app & C# API Release build are ready
$DistIndex = Join-Path $RepoRoot 'apps\web\dist\index.html'
$ApiDll = Join-Path $RepoRoot 'backend\src\AlpenRide.Api\bin\Release\net9.0\AlpenRide.Api.dll'
if ($RebuildWeb -or -not (Test-Path $DistIndex)) {
  Write-Host '[AlpenRide] Building web frontend...' -ForegroundColor Cyan
  npm run build --workspace=@swiss-cycling/ble
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  npm run build --workspace=@swiss-cycling/web
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
if ($RebuildWeb -or -not (Test-Path $ApiDll)) {
  Write-Host '[AlpenRide] Building C# AlpenRide.Api (Release)...' -ForegroundColor Cyan
  dotnet build backend/src/AlpenRide.Api/AlpenRide.Api.csproj -c Release
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

# 3. Compile AlpenRideUE5Editor C++ module on first run (or when -RebuildUe5 is passed)
if (-not $UsePackaged -and ($RebuildUe5 -or -not (Test-Path $Ue5EditorDll))) {
  Write-Host "[AlpenRide UE5] Compiling AlpenRideUE5Editor module with $Ue5Root..." -ForegroundColor Cyan
  & $BuildBat AlpenRideUE5Editor Win64 Development "-Project=$UProject" -WaitMutex
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

# 4. Start C# AlpenRide.Api LAN HTTPS Host if port 3001 is not already listening
$apiRunning = $false
try {
  $null = Invoke-RestMethod http://127.0.0.1:3001/api/health -TimeoutSec 2
  $apiRunning = $true
} catch {
  $apiRunning = $false
}

$apiProc = $null
if (-not $apiRunning) {
  Write-Host '[AlpenRide] Starting C# LAN HTTPS Workstation Host (HTTPS :3443, HTTP :3001)...' -ForegroundColor Green
  $env:LAN_HOST = '1'
  $env:PORT = '3001'
  $env:HTTPS_PORT = '3443'
  $env:CYCLING_DB_PATH = (Join-Path $RepoRoot 'data\cycling-cache.sqlite')
  $env:WEB_DIST_DIR = (Join-Path $RepoRoot 'apps\web\dist')
  $apiProc = Start-Process -FilePath 'dotnet' -ArgumentList "`"$ApiDll`"" -PassThru -NoNewWindow
  for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Milliseconds 300
    try {
      $null = Invoke-RestMethod http://127.0.0.1:3001/api/health -TimeoutSec 1
      break
    } catch {}
  }
}

$env:ALPENRIDE_API_URL = 'http://127.0.0.1:3001'
$env:ALPENRIDE_WS_URL = 'ws://127.0.0.1:3001/ws/sim?role=ue5'

# NVENC H.264 hardware caps at 4096px width; automatically promote super-ultrawide (>4096px) to hardware AV1 (up to 8192px on RTX 5090)!
if ($ResX -gt 4096 -and $Codec -eq 'H264') {
  Write-Host "[AlpenRide UE5] Width ${ResX}px exceeds NVENC H.264 4096px limit — switching to hardware AV1." -ForegroundColor Yellow
  $Codec = 'AV1'
}

# Broadcast-grade 4K ladder (12-40 Mbps > 4MP, 8-28 Mbps <= 4MP) with locked TargetBitrate so WebRTC does not
# continuously reconfigure NVENC (avoids NVIDIA D3D12 H.264 nvEncReconfigureEncoder leak #6241525 after ~40 min!)
$TotalPixels = [long]$ResX * [long]$ResY
$MinBitrate = if ($TotalPixels -gt 4000000) { 12000000 } else { 8000000 }
$MaxBitrate = if ($TotalPixels -gt 4000000) { 40000000 } else { 28000000 }
$TargetBitrate = if ($TotalPixels -gt 4000000) { 28000000 } else { 18000000 }

Write-Host ''
$LaunchLabel = if ($UsePackaged) { 'Standalone AlpenRideUE5.exe' } else { 'UnrealEditor-Cmd.exe -game' }
Write-Host "[AlpenRide UE5] Launching $LaunchLabel — UE 5.9 Pixel Streaming 2 ($ResX x $ResY, $Codec, target $([Math]::Round($TargetBitrate/1e6)) Mbps, $([Math]::Round($MinBitrate/1e6))-$([Math]::Round($MaxBitrate/1e6)) Mbps)..." -ForegroundColor Green
Write-Host '  Open the HTTPS LAN URL printed above by AlpenRide.Api and click "UE5 Workstation Stream".' -ForegroundColor Cyan
Write-Host ''

$ueArgs = @()
if (-not $UsePackaged) {
  $ueArgs += @(
    $UProject,
    '/Engine/Maps/Entry',
    '-game'
  )
}
$CodecPrefs = if ($Codec -eq 'H264') { 'H264,VP9,VP8' } else { "$Codec,H264,VP9,VP8" }
$ueArgs += @(
  "-ResX=$ResX",
  "-ResY=$ResY",
  '-ForceRes',
  '-PixelStreamingConnectionURL=ws://127.0.0.1:3001/ws/ps/streamer',
  "-PixelStreamingEncoderCodec=$Codec",
  "-PixelStreamingEncoderTargetBitrate=$TargetBitrate",
  "-PixelStreamingWebRTCCodecPreferences=$CodecPrefs",
  '-PixelStreamingWebRTCNegotiateCodecs=true',
  '-PixelStreamingWebRTCDisableFrameDropper=true',
  '-AVCodecs.NvEnc.D3D12UsesCUDA=true',
  "-ExecCmds=`"PixelStreaming2.CaptureUseFence 1, PixelStreaming2.Encoder.TargetBitrate $TargetBitrate, PixelStreaming2.WebRTC.DisableFrameDropper 1`"",
  "-PixelStreamingWebRTCMinBitrate=$MinBitrate",
  "-PixelStreamingWebRTCMaxBitrate=$MaxBitrate",
  '-AllowPixelStreamingCommands',
  "-AbsLog=$Ue5LogFile"
)
if (-not $UsePackaged) {
  $ueArgs += @('-stdout', '-FullStdOutLogOutput')
}
if (-not $ShowWindow) {
  $ueArgs += '-RenderOffScreen'
}
if ($LowGpu) {
  Write-Host '[AlpenRide UE5] -LowGpu enabled: switching to Software Lumen fallback & coarser Volumetric Fog grid.' -ForegroundColor Yellow
  $ueArgs += @(
    '-ini:Engine:[/Script/Engine.RendererSettings]:r.RayTracing=0',
    '-ini:Engine:[/Script/Engine.RendererSettings]:r.Lumen.HardwareRayTracing=0',
    '-ini:Engine:[/Script/Engine.RendererSettings]:r.Lumen.Reflections.HardwareRayTracing=0',
    '-ini:Engine:[/Script/Engine.RendererSettings]:r.VolumetricFog.GridPixelSize=16',
    '-ini:Engine:[/Script/Engine.RendererSettings]:r.VolumetricFog.GridSizeZ=64'
  )
}

$ueExitCode = 0
$ueProc = $null
try {
  if ($UsePackaged) {
    $ueProc = Start-Process -FilePath $PackagedExe -ArgumentList $ueArgs -PassThru
    $ueProc.WaitForExit()
    $ueExitCode = $ueProc.ExitCode
  } else {
    & $Ue5EditorCmd @ueArgs
    $ueExitCode = $LASTEXITCODE
  }
} finally {
  if ($ueProc -and -not $ueProc.HasExited) {
    Stop-Process -Id $ueProc.Id -Force -ErrorAction SilentlyContinue
  }
  if ($apiProc -and -not $apiProc.HasExited) {
    Stop-Process -Id $apiProc.Id -Force -ErrorAction SilentlyContinue
  }
}
exit $ueExitCode
