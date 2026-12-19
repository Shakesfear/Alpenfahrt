<#
.SYNOPSIS
    Compiles shared CC0 PBR texture sets from RawAssets/Textures4K into:
      - WebGPU KTX2 UASTC mipmapped textures (via Khronos KTX-Software `toktx`)
      - UE 5.9 linear BC5 (normal) / BC7 (diffuse, roughness, AO) DDS masters (via DirectXTex `texconv`)
    Also validates every set listed in assets/manifest.json and reports missing lossless PNG sources.

.EXAMPLE
    .\scripts\compile-pbr-textures.ps1 -DryRun
    .\scripts\compile-pbr-textures.ps1 -Target web -WebMaxRes 1024
    .\scripts\compile-pbr-textures.ps1 -Target all
#>
[CmdletBinding()]
param(
    [ValidateSet('all', 'web', 'ue5')]
    [string]$Target = 'all',
    [ValidateSet(1024, 2048, 4096)]
    [int]$WebMaxRes = 1024,
    [switch]$DryRun,
    [switch]$AllowJpgFallback
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RepoRoot = Split-Path -Parent $PSScriptRoot
$ManifestPath = Join-Path $RepoRoot 'assets\manifest.json'
$RawTexRoot = Join-Path $RepoRoot 'ue5\AlpenRideUE5\RawAssets\Textures4K'
$WebOutRoot = Join-Path $RepoRoot 'apps\web\public\assets\textures'
$Ue5OutRoot = Join-Path $RepoRoot 'ue5\AlpenRideUE5\RawAssets\CompiledBC'

if (-not (Test-Path $ManifestPath)) {
    throw "Manifest not found: $ManifestPath"
}

$Manifest = Get-Content -Raw -Path $ManifestPath | ConvertFrom-Json

function Find-ToolPath {
    param([string]$Name, [string[]]$Fallbacks)
    $cmd = Get-Command $Name -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    foreach ($pattern in $Fallbacks) {
        $match = Get-ChildItem -Path $pattern -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($match) { return $match.FullName }
    }
    return $null
}

$ToktxPath = Find-ToolPath -Name 'toktx' -Fallbacks @(
    (Join-Path $env:LOCALAPPDATA 'Programs\KTX-Software\bin\toktx.exe'),
    'C:\Program Files\KTX-Software\bin\toktx.exe'
)
$TexconvPath = Find-ToolPath -Name 'texconv' -Fallbacks @(
    (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\texconv.exe'),
    (Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Packages\Microsoft.DirectXTex.Texconv*\texconv.exe')
)
$MagickPath = Find-ToolPath -Name 'magick' -Fallbacks @('C:\Program Files\ImageMagick*\magick.exe')

Write-Host "[PBR Compiler] Policy: $($Manifest.licensePolicy) | Target: $Target | DryRun: $DryRun"
Write-Host "[PBR Compiler] Tools -> toktx: $(if ($ToktxPath) { $ToktxPath } else { 'MISSING' }) | texconv: $(if ($TexconvPath) { $TexconvPath } else { 'MISSING' }) | magick: $(if ($MagickPath) { $MagickPath } else { 'MISSING' })"

if (-not $DryRun) {
    if (($Target -eq 'all' -or $Target -eq 'web') -and -not $ToktxPath) {
        Write-Warning "toktx not found. Install Khronos KTX-Software (https://github.com/KhronosGroup/KTX-Software/releases) to compile WebGPU KTX2 UASTC textures."
    }
    if (($Target -eq 'all' -or $Target -eq 'ue5') -and -not $TexconvPath) {
        Write-Warning "texconv not found. Install Microsoft DirectXTex (https://github.com/microsoft/DirectXTex/releases) to compile BC5/BC7 DDS textures."
    }
}

$Channels = @(
    @{ Stem = 'diff';  ColorSpace = 'srgb';   Ue5Format = 'BC7_UNORM_SRGB'; KtxAssign = 'srgb' },
    @{ Stem = 'nor';   ColorSpace = 'linear'; Ue5Format = 'BC5_UNORM';      KtxAssign = 'linear' },
    @{ Stem = 'rough'; ColorSpace = 'linear'; Ue5Format = 'BC7_UNORM';      KtxAssign = 'linear' },
    @{ Stem = 'ao';    ColorSpace = 'linear'; Ue5Format = 'BC7_UNORM';      KtxAssign = 'linear' }
)

$TotalSources = 0
$LosslessSources = 0
$MissingSources = 0
$JpgWarnings = 0
$CompiledCount = 0

foreach ($Set in $Manifest.sharedPbrSets) {
    $SetId = $Set.id
    $SrcDir = Join-Path $RawTexRoot $SetId
    Write-Host "`n--- [$SetId] ($($Set.license)) ---"

    foreach ($Ch in $Channels) {
        $Stem = $Ch.Stem
        $PngCandidate = Join-Path $SrcDir "$Stem.png"
        $ExrCandidate = Join-Path $SrcDir "$Stem.exr"
        $JpgCandidate = Join-Path $SrcDir "$Stem.jpg"

        $SourceFile = $null
        $IsLossless = $false
        if (Test-Path $PngCandidate) {
            $SourceFile = $PngCandidate
            $IsLossless = $true
        } elseif (Test-Path $ExrCandidate) {
            $SourceFile = $ExrCandidate
            $IsLossless = $true
        } elseif (Test-Path $JpgCandidate) {
            $SourceFile = $JpgCandidate
            if ($Ch.ColorSpace -eq 'linear') {
                $JpgWarnings++
                Write-Warning "  [$SetId/$Stem] Lossy JPG detected for linear map. Re-run download_4k_assets.py --format png to eliminate DCT ringing."
            }
        } else {
            $MissingSources++
            Write-Warning "  [$SetId/$Stem] Missing source under $SrcDir"
            continue
        }

        $TotalSources++
        if ($IsLossless) { $LosslessSources++ }

        # 1) WebGPU KTX2 UASTC output
        if ($Target -eq 'all' -or $Target -eq 'web') {
            $WebDir = Join-Path $WebOutRoot $SetId
            $KtxOut = Join-Path $WebDir "$Stem.ktx2"
            $RdoLambda = if ($Stem -eq 'nor') { '0.5' } else { '1.0' }
            $ToktxArgs = @(
                '--t2',
                '--encode', 'uastc',
                '--uastc_quality', '2',
                '--uastc_rdo_l', $RdoLambda,
                '--zcmp', '12',
                '--genmipmap',
                '--resize', "${WebMaxRes}x${WebMaxRes}",
                '--assign_oetf', $Ch.KtxAssign
            )
            if ($Stem -eq 'nor') {
                # Keep 3-component RGB tangent-space normals compatible with Three.js MeshStandardMaterial
                $ToktxArgs += @('--normal_mode', '--input_swizzle', 'rgb1')
            }
            $ToktxArgs += @('--', $KtxOut, $SourceFile)

            if ($DryRun) {
                Write-Host "  [DRY-RUN WEB] toktx $($ToktxArgs -join ' ')"
            } elseif (-not $IsLossless -and -not $AllowJpgFallback -and $Ch.ColorSpace -eq 'linear') {
                Write-Host "  [SKIP WEB] $SetId/$Stem (pass -AllowJpgFallback to encode from JPG)"
            } elseif ($ToktxPath) {
                New-Item -ItemType Directory -Force -Path $WebDir | Out-Null
                & $ToktxPath @ToktxArgs
                if ($LASTEXITCODE -ne 0) { throw "toktx failed on $SourceFile (exit $LASTEXITCODE)" }
                $CompiledCount++
            }
        }

        # 2) UE 5.9 BC5/BC7 DDS output
        if ($Target -eq 'all' -or $Target -eq 'ue5') {
            $Ue5Dir = Join-Path $Ue5OutRoot $SetId
            $DdsArgs = @(
                '-f', $Ch.Ue5Format,
                '-m', '0',
                '-y',
                '-o', $Ue5Dir
            )
            if ($Ch.ColorSpace -eq 'srgb') {
                $DdsArgs += @('-srgb')
            }
            $DdsArgs += @($SourceFile)

            if ($DryRun) {
                Write-Host "  [DRY-RUN UE5] texconv $($DdsArgs -join ' ')"
            } elseif (-not $IsLossless -and -not $AllowJpgFallback -and $Ch.ColorSpace -eq 'linear') {
                Write-Host "  [SKIP UE5] $SetId/$Stem (pass -AllowJpgFallback to encode from JPG)"
            } elseif ($TexconvPath) {
                New-Item -ItemType Directory -Force -Path $Ue5Dir | Out-Null
                & $TexconvPath @DdsArgs
                if ($LASTEXITCODE -ne 0) { throw "texconv failed on $SourceFile (exit $LASTEXITCODE)" }
                $CompiledCount++
            }
        }
    }
}

Write-Host "`n[PBR Compiler] Summary: sources=$TotalSources (lossless=$LosslessSources, lossyLinearWarnings=$JpgWarnings, missing=$MissingSources, compiled=$CompiledCount)"
if ($MissingSources -gt 0) {
    Write-Warning "Run download_4k_assets.py --format png to fetch missing sets."
}
