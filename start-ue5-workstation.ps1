<#
.SYNOPSIS
  Launches the full AlpenRide Option 2 Workstation Stack on your RTX 5090:
    1) C# .NET 9 AlpenRide.Api (LAN HTTPS :3443 + /ws/sim + /ws/ps WebRTC signaling)
    2) Unreal Engine 5.5 AlpenRideUE5 (Nanite + Hardware Ray-Traced Lumen + Cesium + Pixel Streaming 2)

.EXAMPLE
  .\start-ue5-workstation.ps1
  .\start-ue5-workstation.ps1 -Ue5Root "D:\Epic Games\UE_5.5" -ResX 2560 -ResY 1440
#>
param(
  [string]$Ue5Root = '',
  [int]$ResX = 1920,
  [int]$ResY = 1080,
  [string]$Codec = 'AV1',
  [switch]$RebuildWeb,
  [switch]$RebuildUe5
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $RepoRoot

# 1. Auto-detect Unreal Engine 5.5+ installation
if (-not $Ue5Root) {
  $candidates = @(
    'D:\Epic Games\UE_5.5',
    'C:\Program Files\Epic Games\UE_5.5',
    'D:\Epic Games\UE_5.6',
    'C:\Program Files\Epic Games\UE_5.6',
    'D:\Epic Games\UE_5.4',
    'C:\Program Files\Epic Games\UE_5.4'
  )
  $Ue5Root = $candidates | Where-Object { Test-Path (Join-Path $_ 'Engine\Binaries\Win64\UnrealEditor.exe') } | Select-Object -First 1
}

if (-not $Ue5Root -or -not (Test-Path (Join-Path $Ue5Root 'Engine\Binaries\Win64\UnrealEditor.exe'))) {
  Write-Host ''
  Write-Host '[AlpenRide UE5] Unreal Engine 5.5 was not found on this workstation yet.' -ForegroundColor Yellow
  Write-Host 'Quick 3-minute install:' -ForegroundColor Cyan
  Write-Host '  1. Install Epic Games Launcher -> Unreal Engine -> Install UE 5.5 (recommended: D:\Epic Games\UE_5.5)'
  Write-Host '  2. In Fab / Epic Marketplace, add the free "Cesium for Unreal" plugin and install it to UE 5.5'
  Write-Host '  3. Re-run: .\start-ue5-workstation.ps1'
  Write-Host ''
  Write-Host 'See ue5\README.md for full details.' -ForegroundColor DarkGray
  exit 1
}

$UnrealEditor = Join-Path $Ue5Root 'Engine\Binaries\Win64\UnrealEditor.exe'
$UnrealBuildTool = Join-Path $Ue5Root 'Engine\Binaries\DotNET\UnrealBuildTool\UnrealBuildTool.dll'
$UProject = Join-Path $RepoRoot 'ue5\AlpenRideUE5\AlpenRideUE5.uproject'
$SetupPy = Join-Path $RepoRoot 'ue5\AlpenRideUE5\Content\Python\setup_alpenride_level.py'
$MapAsset = Join-Path $RepoRoot 'ue5\AlpenRideUE5\Content\Maps\SwissPassMain.umap'
$Ue5Bin = Join-Path $RepoRoot 'ue5\AlpenRideUE5\Binaries\Win64\UnrealEditor-AlpenRideUE5.dll'

# 2. Ensure production web app & C# API Release build are ready
$DistIndex = Join-Path $RepoRoot 'apps\web\dist\index.html'
$ApiDll = Join-Path $RepoRoot 'backend\src\AlpenRide.Api\bin\Release\net9.0\AlpenRide.Api.dll'
if ($RebuildWeb -or -not (Test-Path $DistIndex)) {
  Write-Host '[AlpenRide] Building web frontend...' -ForegroundColor Cyan
  npm run build --workspace=@swiss-cycling/web
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
if ($RebuildWeb -or -not (Test-Path $ApiDll)) {
  Write-Host '[AlpenRide] Building C# AlpenRide.Api (Release)...' -ForegroundColor Cyan
  dotnet build backend/src/AlpenRide.Api/AlpenRide.Api.csproj -c Release
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

# 3. Compile AlpenRideUE5 C++ module on first run (or when -RebuildUe5 is passed)
if ($RebuildUe5 -or -not (Test-Path $Ue5Bin)) {
  Write-Host "[AlpenRide UE5] Compiling AlpenRideUE5Editor C++ module with $Ue5Root..." -ForegroundColor Cyan
  dotnet $UnrealBuildTool AlpenRideUE5Editor Win64 Development "-Project=$UProject" -WaitMutex -NoHotReload
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

# 4. Auto-generate /Game/Maps/SwissPassMain via UE5 Editor Python on first run
if (-not (Test-Path $MapAsset)) {
  Write-Host '[AlpenRide UE5] Generating SwissPassMain level (Cesium + Lumen + AlpenRide actors)...' -ForegroundColor Cyan
  & $UnrealEditor $UProject -ExecutePythonScript="$SetupPy" -Unattended -NoSplash -NullRHI
  if ($LASTEXITCODE -ne 0) {
    Write-Host '[AlpenRide UE5] Headless Python setup exited with warning; you can also run setup_alpenride_level.py inside UE5 Editor.' -ForegroundColor Yellow
  }
}

# 5. Start C# AlpenRide.Api LAN HTTPS Host if port 3001 is not already listening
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
  $env:WEB_DIST_DIR = (Join-Path $RepoRoot 'apps\web\dist')
  $apiProc = Start-Process -FilePath 'dotnet' -ArgumentList $ApiDll -PassThru -NoNewWindow
  Start-Sleep -Seconds 2
}

Write-Host ''
Write-Host "[AlpenRide UE5] Launching RTX 5090 Pixel Streaming 2 ($ResX x $ResY, $Codec)..." -ForegroundColor Green
Write-Host '  On your trainer laptop, open https://<WORKSTATION-IP>:3443/ and click "UE5 RTX 5090 Stream".' -ForegroundColor Cyan
Write-Host ''

try {
  & $UnrealEditor $UProject '/Game/Maps/SwissPassMain' -game `
    -ResX=$ResX -ResY=$ResY -ForceRes `
    -PixelStreamingURL='ws://127.0.0.1:3001/ws/ps/streamer' `
    -PixelStreamingEncoderCodec=$Codec `
    -AllowPixelStreamingCommands
} finally {
  if ($apiProc -and -not $apiProc.HasExited) {
    Stop-Process -Id $apiProc.Id -Force -ErrorAction SilentlyContinue
  }
}
