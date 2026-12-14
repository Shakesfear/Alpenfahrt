#include "AlpenRideGameMode.h"
#include "AlpenRideCameraPawn.h"
#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideWeatherController.h"
#include "CesiumGeoreference.h"
#include "Cesium3DTileset.h"
#include "CesiumUrlTemplateRasterOverlay.h"
#include "Engine/Engine.h"
#include "Engine/World.h"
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

AAlpenRideGameMode::AAlpenRideGameMode()
{
    DefaultPawnClass = AAlpenRideCameraPawn::StaticClass();
}

void AAlpenRideGameMode::StartPlay()
{
    Super::StartPlay();

    UWorld* World = GetWorld();
    if (!World) return;

    FActorSpawnParameters Params;
    Params.SpawnCollisionHandlingOverride = ESpawnActorCollisionHandlingMethod::AlwaysSpawn;

    // 1. UE 5.9 Physical SkyAtmosphere (Rayleigh + Mie Swiss High-Altitude Scattering)
    ASkyAtmosphere* SkyAtmo = World->SpawnActor<ASkyAtmosphere>(FVector::ZeroVector, FRotator::ZeroRotator, Params);

    // 2. Physically-Based Alpine Directional Sun Light (Atmosphere Sun + Soft Shadows + God Rays)
    ADirectionalLight* Sun = World->SpawnActor<ADirectionalLight>(
        FVector(0.0f, 0.0f, 500.0f),
        FRotator(-35.0f, 134.0f, 0.0f),
        Params);
    if (Sun)
    {
        if (UDirectionalLightComponent* DLC = Cast<UDirectionalLightComponent>(Sun->GetLightComponent()))
        {
            DLC->SetMobility(EComponentMobility::Movable);
            DLC->SetIntensity(9.5f);
            DLC->SetLightColor(FLinearColor(1.0f, 0.96f, 0.90f));
            DLC->SetAtmosphereSunLight(true);
            DLC->SetAtmosphereSunLightIndex(0);
            DLC->LightSourceAngle = 1.35f;
            DLC->SetVolumetricScatteringIntensity(1.25f);
            DLC->bEnableLightShaftOcclusion = true;
            DLC->bEnableLightShaftBloom = true;
            DLC->CastShadows = true;
            DLC->DynamicShadowDistanceMovableLight = 32000.0f;
            DLC->DynamicShadowCascades = 4;
            DLC->CascadeDistributionExponent = 2.6f;
            DLC->ShadowBias = 0.5f;
            DLC->ShadowSlopeBias = 0.6f;
        }
    }

    // 3. Real-Time Capturing SkyLight with Alpine Bounce (natural luminous shadows)
    ASkyLight* SkyLight = World->SpawnActor<ASkyLight>(FVector(0.0f, 0.0f, 600.0f), FRotator::ZeroRotator, Params);
    if (SkyLight && SkyLight->GetLightComponent())
    {
        USkyLightComponent* SLC = SkyLight->GetLightComponent();
        SLC->SetMobility(EComponentMobility::Movable);
        SLC->SourceType = ESkyLightSourceType::SLS_CapturedScene;
        SLC->bRealTimeCapture = true;
        SLC->bLowerHemisphereIsBlack = false;
        SLC->LowerHemisphereColor = FLinearColor(0.26f, 0.30f, 0.25f, 1.0f);
        SLC->SetIntensity(1.85f);
        SLC->RecaptureSky();
    }

    // 4. Ray-Marched 3D Volumetric Alpine Clouds (weather-driven M_AlpenVolumetricCloud with fallback)
    AVolumetricCloud* Clouds = World->SpawnActor<AVolumetricCloud>(FVector::ZeroVector, FRotator::ZeroRotator, Params);
    if (Clouds)
    {
        if (UVolumetricCloudComponent* VCC = Clouds->FindComponentByClass<UVolumetricCloudComponent>())
        {
            VCC->SetLayerBottomAltitude(2.4f); // Real Swiss Alpine cumulus base ~2,400m above valley
            VCC->SetLayerHeight(5.2f);
            VCC->SetTracingStartMaxDistance(180.0f);
            VCC->SetTracingMaxDistance(120.0f);
            UMaterialInterface* CloudMat = LoadObject<UMaterialInterface>(
                nullptr, TEXT("/Game/AlpenRide/Materials/M_AlpenVolumetricCloud.M_AlpenVolumetricCloud"));
            if (!CloudMat)
            {
                CloudMat = LoadObject<UMaterialInterface>(
                    nullptr, TEXT("/Engine/EngineSky/VolumetricClouds/m_SimpleVolumetricCloud_Inst.m_SimpleVolumetricCloud_Inst"));
            }
            if (CloudMat)
            {
                VCC->SetMaterial(CloudMat);
            }
        }
    }

    // 5. Crisp Swiss Alpine Aerial Perspective Height Fog
    AExponentialHeightFog* Fog = World->SpawnActor<AExponentialHeightFog>(
        FVector(0.0f, 0.0f, -4000.0f), FRotator::ZeroRotator, Params);
    if (Fog && Fog->GetComponent())
    {
        Fog->GetComponent()->SetFogDensity(0.0008f);
        Fog->GetComponent()->SetFogHeightFalloff(0.08f);
        Fog->GetComponent()->SetFogInscatteringColor(FLinearColor(0.62f, 0.77f, 0.95f));
        Fog->GetComponent()->SetVolumetricFog(true);
        Fog->GetComponent()->SetVolumetricFogScatteringDistribution(0.30f);
    }

    // 6. Unbound Hardware Lumen Filmic PostProcessVolume (zero motion blur for razor-sharp cycling stream!)
    APostProcessVolume* PPV = World->SpawnActor<APostProcessVolume>(FVector::ZeroVector, FRotator::ZeroRotator, Params);
    if (PPV)
    {
        PPV->bUnbound = true;
        PPV->Settings.bOverride_AutoExposureBias = true;
        PPV->Settings.AutoExposureBias = 0.20f;
        PPV->Settings.bOverride_BloomIntensity = true;
        PPV->Settings.BloomIntensity = 0.30f;
        PPV->Settings.bOverride_MotionBlurAmount = true;
        PPV->Settings.MotionBlurAmount = 0.0f;
    }

    // Silence yellow dev HUD warnings (e.g. RT pool) so the RTX 5090 stream is 100% cinematic
    if (GEngine)
    {
        GEngine->Exec(World, TEXT("DisableAllScreenMessages"));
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
        SwissTerrain->SetMaximumScreenSpaceError(6.5); // High-precision Alpine terrain contours on RTX 5090 (patched zero-thrash collision!)
        SwissTerrain->PreloadAncestors = true;
        SwissTerrain->PreloadSiblings = false;
        SwissTerrain->EnableFrustumCulling = true;
        SwissTerrain->EnableFogCulling = true;
        SwissTerrain->EnforceCulledScreenSpaceError = true;
        SwissTerrain->CulledScreenSpaceError = 48.0;
        SwissTerrain->LoadingDescendantLimit = 28;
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
            SwissImage->MinimumLevel = 0;
            SwissImage->MaximumLevel = 18; // Ultra-crisp 10cm SWISSIMAGE aerial fidelity on RTX 5090!
            SwissImage->SetMaximumScreenSpaceError(2.5);
            SwissImage->TileWidth = 256;
            SwissImage->TileHeight = 256;
            SwissImage->bAutoActivate = false;
            SwissImage->RegisterComponent();
            SwissImage->Activate(true);
        }

        SwissTerrain->RefreshTileset();
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Spawned official swisstopo swissALTI3D terrain + 10cm SWISSIMAGE ({reverseY}) aerial overlay!"));
    }

    // 9. Official swisstopo swissBUILDINGS3D with custom triplanar 2K Swiss Plaster/Window/Shutter + Terracotta Roof shader!
    ACesium3DTileset* SwissBuildings = World->SpawnActor<ACesium3DTileset>(
        FVector::ZeroVector, FRotator::ZeroRotator, Params);
    if (SwissBuildings)
    {
        SwissBuildings->SetTilesetSource(ETilesetSource::FromUrl);
        SwissBuildings->SetUrl(TEXT("https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/tileset.json"));
        SwissBuildings->SetCreatePhysicsMeshes(false); // Keep terrain collision clean for road/tree snapping
        SwissBuildings->SetMaximumScreenSpaceError(6.5); // Crisp Swiss chalets & village skylines on RTX 5090!
        SwissBuildings->PreloadAncestors = true;
        SwissBuildings->PreloadSiblings = false;
        SwissBuildings->EnableFrustumCulling = true;
        SwissBuildings->EnableFogCulling = true;
        SwissBuildings->LoadingDescendantLimit = 6;
        SwissBuildings->MaximumSimultaneousTileLoads = 8;
        SwissBuildings->MaximumCachedBytes = 1LL * 1024LL * 1024LL * 1024LL;
        if (UMaterialInterface* SwissBldgMat = LoadObject<UMaterialInterface>(
            nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissBuildings3D.M_SwissBuildings3D")))
        {
            SwissBuildings->SetMaterial(SwissBldgMat);
            UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Applied custom triplanar Swiss Architecture PBR shader (M_SwissBuildings3D) to swissBUILDINGS3D!"));
        }
        SwissBuildings->RefreshTileset();
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Spawned official swisstopo swissBUILDINGS3D 3D Tiles!"));
    }

    // 10. Crisp Photo-Scanned PBR Swiss Road Corridor + Side Roads + Real Poly Haven 3D Botanical Forests & Grass
    World->SpawnActor<AAlpenRideRoadBuilderActor>(FVector::ZeroVector, FRotator::ZeroRotator, Params);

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
        WeatherCtrl->ApplyCurrentWeather();
    }

    UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Spawned UE 5.9 AAA Swiss Alpine Stack (swissALTI3D + SWISSIMAGE 10cm + swissBUILDINGS3D + PBR Roads + Real 3D Forests)!"));
}
