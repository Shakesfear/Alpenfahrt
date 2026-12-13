#include "AlpenRideGameMode.h"
#include "AlpenRideCameraPawn.h"
#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideWeatherController.h"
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

    // 1. Physically-Based Alpine Directional Sun Light (Atmosphere Sun + Volumetric Scattering)
    ADirectionalLight* Sun = World->SpawnActor<ADirectionalLight>(
        FVector(0.0f, 0.0f, 500.0f),
        FRotator(-30.0f, 138.0f, 0.0f),
        Params);
    if (Sun)
    {
        if (UDirectionalLightComponent* DLC = Cast<UDirectionalLightComponent>(Sun->GetLightComponent()))
        {
            DLC->SetMobility(EComponentMobility::Movable);
            DLC->SetIntensity(10.0f);
            DLC->SetLightColor(FLinearColor(1.0f, 0.96f, 0.89f));
            DLC->SetAtmosphereSunLight(true);
            DLC->SetVolumetricScatteringIntensity(1.6f);
            DLC->CastShadows = true;
        }
    }

    // 2. UE 5.9 Physical SkyAtmosphere (Rayleigh + Mie Swiss High-Altitude Scattering)
    World->SpawnActor<ASkyAtmosphere>(FVector::ZeroVector, FRotator::ZeroRotator, Params);

    // 3. Real-Time Capturing SkyLight for Hardware Ray-Traced Lumen Sky Bounce
    ASkyLight* SkyLight = World->SpawnActor<ASkyLight>(FVector(0.0f, 0.0f, 600.0f), FRotator::ZeroRotator, Params);
    if (SkyLight && SkyLight->GetLightComponent())
    {
        SkyLight->GetLightComponent()->SetMobility(EComponentMobility::Movable);
        SkyLight->GetLightComponent()->bRealTimeCapture = true;
        SkyLight->GetLightComponent()->SetIntensity(1.1f);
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

    // 5. Volumetric Swiss Valley Hochnebel Height Fog
    AExponentialHeightFog* Fog = World->SpawnActor<AExponentialHeightFog>(
        FVector(0.0f, 0.0f, -2000.0f), FRotator::ZeroRotator, Params);
    if (Fog && Fog->GetComponent())
    {
        Fog->GetComponent()->SetFogDensity(0.0045f);
        Fog->GetComponent()->SetVolumetricFog(true);
        Fog->GetComponent()->SetVolumetricFogScatteringDistribution(0.35f);
    }

    // 6. Unbound Hardware Lumen PostProcessVolume
    APostProcessVolume* PPV = World->SpawnActor<APostProcessVolume>(FVector::ZeroVector, FRotator::ZeroRotator, Params);
    if (PPV)
    {
        PPV->bUnbound = true;
        PPV->Settings.bOverride_AutoExposureBias = true;
        PPV->Settings.AutoExposureBias = 0.25f;
    }

    // 7. Spawn AlpenRide Road/Terrain/Forest Builder & Live Weather Controller
    World->SpawnActor<AAlpenRideRoadBuilderActor>(FVector::ZeroVector, FRotator::ZeroRotator, Params);
    AAlpenRideWeatherController* WeatherCtrl = World->SpawnActor<AAlpenRideWeatherController>(
        FVector::ZeroVector, FRotator::ZeroRotator, Params);
    if (WeatherCtrl)
    {
        WeatherCtrl->SunLight = Sun;
        WeatherCtrl->HeightFog = Fog;
    }

    UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Spawned full UE 5.9 Hardware Lumen Swiss Alpine world!"));
}
