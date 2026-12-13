#include "AlpenRideGameMode.h"
#include "AlpenRideCameraPawn.h"
#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideWeatherController.h"
#include "CesiumGeoreference.h"
#include "Cesium3DTileset.h"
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
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"

namespace
{
    FString ResolveCesiumIonToken()
    {
        FString Token = FPlatformMisc::GetEnvironmentVariable(TEXT("CESIUM_ION_TOKEN")).TrimStartAndEnd();
        if (!Token.IsEmpty())
        {
            return Token;
        }
        const FString TokenFile = FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("cesium_ion_token.txt"));
        if (FFileHelper::LoadFileToString(Token, *TokenFile))
        {
            Token = Token.TrimStartAndEnd();
        }
        return Token;
    }
}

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

    // 1. UE 5.9 Physical SkyAtmosphere first (Rayleigh + Mie Swiss High-Altitude Scattering)
    World->SpawnActor<ASkyAtmosphere>(FVector::ZeroVector, FRotator::ZeroRotator, Params);

    // 2. Physically-Based Alpine Directional Sun Light (Atmosphere Sun + Soft Penumbra + Volumetric Shafts)
    ADirectionalLight* Sun = World->SpawnActor<ADirectionalLight>(
        FVector(0.0f, 0.0f, 500.0f),
        FRotator(-36.0f, 132.0f, 0.0f),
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
            DLC->LightSourceAngle = 1.4f;
            DLC->SetVolumetricScatteringIntensity(1.3f);
            DLC->bEnableLightShaftOcclusion = true;
            DLC->bEnableLightShaftBloom = true;
            DLC->CastShadows = true;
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
        SLC->LowerHemisphereColor = FLinearColor(0.16f, 0.20f, 0.16f, 1.0f);
        SLC->SetIntensity(1.55f);
        SLC->RecaptureSky();
    }

    // 4. Ray-Marched 3D Volumetric Alpine Clouds
    AVolumetricCloud* Clouds = World->SpawnActor<AVolumetricCloud>(FVector::ZeroVector, FRotator::ZeroRotator, Params);
    if (Clouds)
    {
        if (UVolumetricCloudComponent* VCC = Clouds->FindComponentByClass<UVolumetricCloudComponent>())
        {
            if (UMaterialInterface* CloudMat = LoadObject<UMaterialInterface>(
                nullptr, TEXT("/Engine/EngineSky/VolumetricClouds/m_SimpleVolumetricCloud_Inst.m_SimpleVolumetricCloud_Inst")))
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
        Fog->GetComponent()->SetFogDensity(0.0009f);
        Fog->GetComponent()->SetFogHeightFalloff(0.08f);
        Fog->GetComponent()->SetFogInscatteringColor(FLinearColor(0.62f, 0.77f, 0.95f));
        Fog->GetComponent()->SetVolumetricFog(true);
        Fog->GetComponent()->SetVolumetricFogScatteringDistribution(0.30f);
    }

    // 6. Unbound Hardware Lumen Filmic PostProcessVolume
    APostProcessVolume* PPV = World->SpawnActor<APostProcessVolume>(FVector::ZeroVector, FRotator::ZeroRotator, Params);
    if (PPV)
    {
        PPV->bUnbound = true;
        PPV->Settings.bOverride_AutoExposureBias = true;
        PPV->Settings.AutoExposureBias = 0.25f;
        PPV->Settings.bOverride_BloomIntensity = true;
        PPV->Settings.BloomIntensity = 0.38f;
    }

    // 7. Cesium for Unreal Georeference + Google Photorealistic 3D Tiles (when CESIUM_ION_TOKEN is configured!)
    const FString CesiumToken = ResolveCesiumIonToken();
    const bool bHasCesiumToken = !CesiumToken.IsEmpty();

    ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(World);
    if (Georef)
    {
        // Default origin: St. Gotthard Pass / Airolo (WGS84 ellipsoidal height = orthometric + ~49m in Switzerland)
        Georef->SetOriginLongitudeLatitudeHeight(FVector(8.6092, 46.5284, 1175.0 + 49.0));
    }

    if (bHasCesiumToken)
    {
        ACesium3DTileset* GoogleTiles = World->SpawnActor<ACesium3DTileset>(
            FVector::ZeroVector, FRotator::ZeroRotator, Params);
        if (GoogleTiles)
        {
            GoogleTiles->SetTilesetSource(ETilesetSource::FromCesiumIon);
            GoogleTiles->SetIonAssetID(2275207); // Google Photorealistic 3D Tiles on Cesium ion
            GoogleTiles->SetIonAccessToken(CesiumToken);
            GoogleTiles->SetCreatePhysicsMeshes(true); // Enables exact wheel-to-asphalt vertical raycast snapping!
            GoogleTiles->SetMaximumScreenSpaceError(1.5); // Maximum photorealistic LOD on RTX 5090 32GB!
            GoogleTiles->PreloadAncestors = true;
            GoogleTiles->PreloadSiblings = true;
            GoogleTiles->LoadingDescendantLimit = 64;
            GoogleTiles->MaximumCachedBytes = 4LL * 1024LL * 1024LL * 1024LL; // 4 GB tile cache on 64 GB workstation
            GoogleTiles->RefreshTileset();
            UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Spawned Cesium Google Photorealistic 3D Tiles (Asset 2275207, SSE=1.5)!"));
        }
    }
    else
    {
        UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] CESIUM_ION_TOKEN not set — using procedural Swiss world fallback."));
    }

    // 8. Spawn procedural Swiss Road Builder (automatically hides itself when Google Photorealistic 3D Tiles are active)
    AAlpenRideRoadBuilderActor* RoadBuilder = World->SpawnActor<AAlpenRideRoadBuilderActor>(
        FVector::ZeroVector, FRotator::ZeroRotator, Params);
    if (RoadBuilder && bHasCesiumToken)
    {
        RoadBuilder->SetActorHiddenInGame(true);
        RoadBuilder->SetActorEnableCollision(false);
    }

    // 9. Spawn Live Swiss Weather & Sun Controller
    AAlpenRideWeatherController* WeatherCtrl = World->SpawnActor<AAlpenRideWeatherController>(
        FVector::ZeroVector, FRotator::ZeroRotator, Params);
    if (WeatherCtrl)
    {
        WeatherCtrl->SunLight = Sun;
        WeatherCtrl->HeightFog = Fog;
    }

    UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Spawned UE 5.9 Hardware Lumen Swiss Alpine world (Cesium=%s)!"),
        bHasCesiumToken ? TEXT("GOOGLE_3D_TILES") : TEXT("PROCEDURAL_FALLBACK"));
}
