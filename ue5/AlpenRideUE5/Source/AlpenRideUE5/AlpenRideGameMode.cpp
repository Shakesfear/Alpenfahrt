#include "AlpenRideGameMode.h"
#include "AlpenRideCameraPawn.h"
#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideLivingWorldActor.h"
#include "AlpenRideWeatherController.h"
#include "AlpenRideMathHelpers.h"
#include "CesiumGeoreference.h"
#include "Cesium3DTileset.h"
#include "CesiumUrlTemplateRasterOverlay.h"
#include "Engine/Engine.h"
#include "Engine/World.h"
#include "GameFramework/WorldSettings.h"
#include "Engine/DirectionalLight.h"
#include "Components/DirectionalLightComponent.h"
#include "Engine/SkyLight.h"
#include "Components/SkyLightComponent.h"
#include "Components/SkyAtmosphereComponent.h"
#include "Components/VolumetricCloudComponent.h"
#include "Engine/ExponentialHeightFog.h"
#include "Components/ExponentialHeightFogComponent.h"
#include "Engine/PostProcessVolume.h"
#include "Materials/MaterialInterface.h"
#include "HAL/PlatformApplicationMisc.h"

AAlpenRideGameMode::AAlpenRideGameMode()
{
    DefaultPawnClass = AAlpenRideCameraPawn::StaticClass();
}

void AAlpenRideGameMode::StartPlay()
{
    Super::StartPlay();

    // Prevent Windows screensaver & display sleep on the workstation host during long indoor rides
    FPlatformApplicationMisc::ControlScreensaver(FGenericPlatformApplicationMisc::EScreenSaverAction::Disable);

    UWorld* World = GetWorld();
    if (!World) return;

    // Recommended by Cesium for Unreal: allow large georeferenced worlds without bounds clipping
    if (AWorldSettings* WS = World->GetWorldSettings())
    {
        WS->bEnableWorldBoundsChecks = false;
    }

    FActorSpawnParameters Params;
    Params.SpawnCollisionHandlingOverride = ESpawnActorCollisionHandlingMethod::AlwaysSpawn;

    // 1. UE 5.9 Physical SkyAtmosphere (Crisp Swiss High-Altitude Rayleigh + Low-Haze Mie Scattering)
    ASkyAtmosphere* SkyAtmo = World->SpawnActor<ASkyAtmosphere>(FVector::ZeroVector, FRotator::ZeroRotator, Params);
    if (SkyAtmo && SkyAtmo->GetComponent())
    {
        SkyAtmo->GetComponent()->SetMieScatteringScale(0.0022f);
        SkyAtmo->GetComponent()->SetAerialPespectiveViewDistanceScale(0.65f);
    }

    // 2. Physically-Based Alpine Directional Sun Light (Crisp High-Contrast Sun + Contact Shadows + God Rays)
    ADirectionalLight* Sun = World->SpawnActor<ADirectionalLight>(
        FVector(0.0f, 0.0f, 500.0f),
        FRotator(-35.0f, 134.0f, 0.0f),
        Params);
    if (Sun)
    {
        if (UDirectionalLightComponent* DLC = Cast<UDirectionalLightComponent>(Sun->GetLightComponent()))
        {
            DLC->SetMobility(EComponentMobility::Movable);
            DLC->SetIntensity(14.0f);
            DLC->SetLightColor(FLinearColor(1.0f, 0.95f, 0.88f));
            DLC->SetAtmosphereSunLight(true);
            DLC->SetAtmosphereSunLightIndex(0);
            DLC->LightSourceAngle = 0.72f;
            DLC->SetVolumetricScatteringIntensity(0.85f);
            DLC->CastShadows = true;
            DLC->ContactShadowLength = 0.08f;
            DLC->ContactShadowCastingIntensity = 0.85f;
        }
    }

    // 3. Real-Time Capturing SkyLight (Balanced Alpine shadow depth — NOT washed out!)
    ASkyLight* SkyLight = World->SpawnActor<ASkyLight>(FVector(0.0f, 0.0f, 600.0f), FRotator::ZeroRotator, Params);
    if (SkyLight && SkyLight->GetLightComponent())
    {
        USkyLightComponent* SLC = SkyLight->GetLightComponent();
        SLC->SetMobility(EComponentMobility::Movable);
        SLC->SourceType = ESkyLightSourceType::SLS_CapturedScene;
        SLC->bRealTimeCapture = false; // Deterministic SkyLight recapture via AlpenRideWeatherController!
        SLC->bLowerHemisphereIsBlack = false;
        SLC->LowerHemisphereColor = FLinearColor(0.16f, 0.19f, 0.15f, 1.0f);
        SLC->SetIntensity(1.12f);
        SLC->RecaptureSky();
    }

    // 4. Ray-Marched 3D Volumetric Alpine Clouds (Engine multi-scattering material — avoids NaN blackouts from custom MD_VOLUME!)
    AVolumetricCloud* Clouds = World->SpawnActor<AVolumetricCloud>(FVector::ZeroVector, FRotator::ZeroRotator, Params);
    if (Clouds)
    {
        if (UVolumetricCloudComponent* VCC = Clouds->FindComponentByClass<UVolumetricCloudComponent>())
        {
            VCC->SetLayerBottomAltitude(2.8f);
            VCC->SetLayerHeight(5.0f);
            if (UMaterialInterface* CloudMat = LoadObject<UMaterialInterface>(
                nullptr, TEXT("/Engine/EngineSky/VolumetricClouds/m_SimpleVolumetricCloud_Inst.m_SimpleVolumetricCloud_Inst")))
            {
                VCC->SetMaterial(CloudMat);
            }
        }
    }

    // 5. Crisp Swiss Alpine Aerial Perspective Height Fog (clear foreground, subtle distant mountain haze!)
    AExponentialHeightFog* Fog = World->SpawnActor<AExponentialHeightFog>(
        FVector(0.0f, 0.0f, -4000.0f), FRotator::ZeroRotator, Params);
    if (Fog && Fog->GetComponent())
    {
        Fog->GetComponent()->SetFogDensity(0.00028f);
        Fog->GetComponent()->SetFogHeightFalloff(0.12f);
        Fog->GetComponent()->SetStartDistance(18000.0f);
        Fog->GetComponent()->SetFogMaxOpacity(0.42f);
        Fog->GetComponent()->SetFogInscatteringColor(FLinearColor(0.50f, 0.72f, 0.96f));
        Fog->GetComponent()->SetVolumetricFog(true);
        Fog->GetComponent()->SetVolumetricFogDistance(32000.0f);
        Fog->GetComponent()->SetVolumetricFogScatteringDistribution(0.25f);
    }

    // 6. Cinematic ACES Filmic PostProcessVolume (rich contrast, vivid Alpine color, SSAO grounding, smooth eye adaptation, zero motion blur!)
    APostProcessVolume* PPV = World->SpawnActor<APostProcessVolume>(FVector::ZeroVector, FRotator::ZeroRotator, Params);
    if (PPV)
    {
        PPV->bUnbound = true;
        FPostProcessSettings& S = PPV->Settings;
        S.bOverride_AutoExposureMethod = true;
        S.AutoExposureMethod = EAutoExposureMethod::AEM_Histogram;
        S.bOverride_AutoExposureSpeedUp = true;
        S.AutoExposureSpeedUp = 2.6f;
        S.bOverride_AutoExposureSpeedDown = true;
        S.AutoExposureSpeedDown = 1.4f;
        S.bOverride_AutoExposureBias = true;
        S.AutoExposureBias = -0.05f;
        S.bOverride_BloomIntensity = true;
        S.BloomIntensity = 0.18f;
        S.bOverride_MotionBlurAmount = true;
        S.MotionBlurAmount = 0.0f;
        S.bOverride_ColorSaturation = true;
        S.ColorSaturation = FVector4(1.16, 1.16, 1.16, 1.0);
        S.bOverride_ColorContrast = true;
        S.ColorContrast = FVector4(1.10, 1.10, 1.10, 1.0);
        S.bOverride_ColorGamma = true;
        S.ColorGamma = FVector4(0.97, 0.98, 1.00, 1.0);
        S.bOverride_FilmSlope = true;
        S.FilmSlope = 0.90f;
        S.bOverride_FilmToe = true;
        S.FilmToe = 0.55f;
        S.bOverride_AmbientOcclusionIntensity = true;
        S.AmbientOcclusionIntensity = 0.65f;
        S.bOverride_AmbientOcclusionRadius = true;
        S.AmbientOcclusionRadius = 180.0f;
        S.bOverride_VignetteIntensity = true;
        S.VignetteIntensity = 0.18f;
    }

    // Hide viewport-corner debug text in streamed video (VSM/texture warnings still log to AlpenRideUE5.log!)
    if (GEngine)
    {
        GEngine->Exec(World, TEXT("DisableAllScreenMessages"));
        // Synchronize DX12 render thread with PixelCapture/NVENC under Software Lumen to prevent torn/corrupt 4K frames
        GEngine->Exec(World, TEXT("PixelStreaming2.CaptureUseFence 1"));
    }

    // 7. Cesium Georeference centered on Switzerland (swisstopo terrain & buildings use orthometric height directly: +0.0m!)
    ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(World);
    if (Georef)
    {
        Georef->SetOriginLongitudeLatitudeHeight(FVector(8.6092, 46.5284, 1175.0));
    }

    // 8. Official swisstopo 50cm swissALTI3D Quantized-Mesh Terrain + 10cm SWISSIMAGE Aerial Orthophoto!
    // Zero melted Google photogrammetry blobs — razor-sharp real Swiss Alps, fields, rivers, and valleys!
    ACesium3DTileset* SwissTerrain = World->SpawnActor<ACesium3DTileset>(
        FVector::ZeroVector, FRotator::ZeroRotator, Params);
    if (SwissTerrain)
    {
        SwissTerrain->SetTilesetSource(ETilesetSource::FromUrl);
        SwissTerrain->SetUrl(TEXT("https://3d.geo.admin.ch/ch.swisstopo.terrain.3d/v1/layer.json"));
        SwissTerrain->SetCreatePhysicsMeshes(true); // Ground trees, grass, side roads & camera onto swissALTI3D (zero-thrash with patched Cesium3DTileset)
        SwissTerrain->SetMaximumScreenSpaceError(10.0); // Keep distant Alpine ridges true to DTM2 height without coarse sag under trees
        SwissTerrain->PreloadAncestors = true;
        SwissTerrain->PreloadSiblings = false;
        SwissTerrain->EnableFrustumCulling = true; // Pair with budgeted QueryOnly collision gating in Cesium3DTileset
        SwissTerrain->EnableFogCulling = false; // Never cull low-elevation Swiss valleys under ExponentialHeightFog!
        SwissTerrain->EnforceCulledScreenSpaceError = true;
        SwissTerrain->CulledScreenSpaceError = 28.0;
        SwissTerrain->LoadingDescendantLimit = 6;
        SwissTerrain->MaximumSimultaneousTileLoads = 6;
        SwissTerrain->MaximumCachedBytes = 3LL * 1024LL * 1024LL * 1024LL;

        if (UMaterialInterface* TerrainMat = LoadObject<UMaterialInterface>(
            nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissTerrainDetail.M_SwissTerrainDetail")))
        {
            SwissTerrain->SetMaterial(TerrainMat);
            UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Applied slope-aware triplanar Alpine Cliff & Grass PBR shader (M_SwissTerrainDetail) to swissALTI3D!"));
        }

        UCesiumUrlTemplateRasterOverlay* SwissImage = NewObject<UCesiumUrlTemplateRasterOverlay>(
            SwissTerrain, TEXT("SwissImage10cmOverlay"));
        if (SwissImage)
        {
            // CRITICAL: Cesium {y} is TMS south-up; swisstopo WMTS WebMercator is XYZ north-down -> MUST use {reverseY}!
            SwissImage->TemplateUrl = TEXT("https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{reverseY}.jpeg");
            SwissImage->Projection = ECesiumUrlTemplateRasterOverlayProjection::WebMercator;
            SwissImage->MaterialLayerKey = TEXT("Overlay0");
            SwissImage->MinimumLevel = 0;
            SwissImage->MaximumLevel = 18; // Crisp 20cm SWISSIMAGE aerial fidelity (4x fewer turn-in tiles than z=19)
            SwissImage->SetMaximumScreenSpaceError(3.5);
            SwissImage->TileWidth = 256;
            SwissImage->TileHeight = 256;
            SwissImage->bAutoActivate = false;
            SwissImage->RegisterComponent();
            SwissImage->Activate(true);
        }

        // Official swisstopo GIS Landcover PNG Mask Overlay (Overlay1: R=Forest, G=Road|Building, B=RockScree/Water!)
        // BBox-culled strictly to Switzerland (5.90..10.55 E, 45.75..47.85 N) via bSpecifyTilingScheme + {westDegrees}/{southDegrees}/{eastDegrees}/{northDegrees}
        // so ZERO global tiles are requested and local ephemeral ports stay completely idle! Set ALPENRIDE_ENABLE_LANDCOVER_OVERLAY=0 to disable.
        if (FPlatformMisc::GetEnvironmentVariable(TEXT("ALPENRIDE_ENABLE_LANDCOVER_OVERLAY")) != TEXT("0"))
        {
            UCesiumUrlTemplateRasterOverlay* LandcoverMask = NewObject<UCesiumUrlTemplateRasterOverlay>(
                SwissTerrain, TEXT("SwissLandcoverMaskOverlay"));
            if (LandcoverMask)
            {
                LandcoverMask->TemplateUrl = FString::Printf(
                    TEXT("%s/api/landcover-bbox.png?w={westDegrees}&s={southDegrees}&e={eastDegrees}&n={northDegrees}"),
                    *AlpenRideMath::GetApiBaseUrl());
                LandcoverMask->Projection = ECesiumUrlTemplateRasterOverlayProjection::WebMercator;
                LandcoverMask->MaterialLayerKey = TEXT("Overlay1");
                LandcoverMask->bSpecifyTilingScheme = true;
                LandcoverMask->RectangleWest = 5.90;
                LandcoverMask->RectangleSouth = 45.75;
                LandcoverMask->RectangleEast = 10.55;
                LandcoverMask->RectangleNorth = 47.85;
                LandcoverMask->RootTilesX = 1;
                LandcoverMask->RootTilesY = 1;
                LandcoverMask->MinimumLevel = 0;
                LandcoverMask->MaximumLevel = 9;
                LandcoverMask->SetMaximumScreenSpaceError(8.0);
                LandcoverMask->TileWidth = 256;
                LandcoverMask->TileHeight = 256;
                LandcoverMask->bAutoActivate = false;
                LandcoverMask->RegisterComponent();
                LandcoverMask->Activate(true);
            }
        }

        SwissTerrain->RefreshTileset();
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Spawned official swisstopo swissALTI3D terrain + 10cm SWISSIMAGE (Overlay0) + GIS Landcover PNG (Overlay1)!"));
    }

    // 9. Official swisstopo swissBUILDINGS3D with custom triplanar 2K Swiss Plaster/Window/Shutter + Terracotta Roof shader!
    ACesium3DTileset* SwissBuildings = World->SpawnActor<ACesium3DTileset>(
        FVector::ZeroVector, FRotator::ZeroRotator, Params);
    if (SwissBuildings)
    {
        SwissBuildings->SetTilesetSource(ETilesetSource::FromUrl);
        SwissBuildings->SetUrl(TEXT("https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/tileset.json"));
        SwissBuildings->SetCreatePhysicsMeshes(false); // Keep terrain collision clean for road/tree snapping
        SwissBuildings->SetMaximumScreenSpaceError(12.0); // Crisp Swiss villages without dense tile churn on hairpins
        SwissBuildings->PreloadAncestors = true;
        SwissBuildings->PreloadSiblings = false;
        SwissBuildings->EnableFrustumCulling = true;
        SwissBuildings->EnableFogCulling = false;
        SwissBuildings->EnforceCulledScreenSpaceError = true;
        SwissBuildings->CulledScreenSpaceError = 48.0;
        SwissBuildings->LoadingDescendantLimit = 5;
        SwissBuildings->MaximumSimultaneousTileLoads = 5;
        SwissBuildings->MaximumCachedBytes = 2LL * 1024LL * 1024LL * 1024LL;
        if (UMaterialInterface* SwissBldgMat = LoadObject<UMaterialInterface>(
            nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissBuildings3D.M_SwissBuildings3D")))
        {
            SwissBuildings->SetMaterial(SwissBldgMat);
            UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Applied custom triplanar Swiss Architecture PBR shader (M_SwissBuildings3D) to swissBUILDINGS3D!"));
        }
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Spawned official swisstopo swissBUILDINGS3D 3D Tiles (refresh deferred to InitGwrStreaming + FacadeAnalyzer)!"));
    }

    // 10. Crisp Photo-Scanned PBR Swiss Road Corridor + Side Roads + Real Poly Haven 3D Botanical Forests & Grass
    World->SpawnActor<AAlpenRideRoadBuilderActor>(FVector::ZeroVector, FRotator::ZeroRotator, Params);

    // 10b. Living Swiss World: Spline-following AI Swiss Traffic (Sedans, Vans, Yellow PostBus) & 3D Pacing Cyclist (#7)
    World->SpawnActor<AAlpenRideLivingWorldActor>(FVector::ZeroVector, FRotator::ZeroRotator, Params);

    // 11. Live Swiss Weather & Sun Controller
    AAlpenRideWeatherController* WeatherCtrl = World->SpawnActor<AAlpenRideWeatherController>(
        FVector::ZeroVector, FRotator::ZeroRotator, Params);
    if (WeatherCtrl)
    {
        WeatherCtrl->SunLight = Sun;
        WeatherCtrl->SkyLight = SkyLight;
        WeatherCtrl->SkyAtmosphere = SkyAtmo;
        WeatherCtrl->HeightFog = Fog;
        WeatherCtrl->PostProcessVolume = PPV;
        WeatherCtrl->InitGwrStreaming(SwissBuildings);
        WeatherCtrl->ApplyCurrentWeather();
    }

    UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Spawned UE 5.9 AAA Swiss Alpine Stack (swissALTI3D + SWISSIMAGE 10cm + swissBUILDINGS3D + PBR Roads + Real 3D Forests)!"));
}

void AAlpenRideGameMode::EndPlay(const EEndPlayReason::Type EndPlayReason)
{
    FPlatformApplicationMisc::ControlScreensaver(FGenericPlatformApplicationMisc::EScreenSaverAction::Enable);
    Super::EndPlay(EndPlayReason);
}
