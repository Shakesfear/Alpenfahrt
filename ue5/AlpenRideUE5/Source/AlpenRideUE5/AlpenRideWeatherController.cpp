#include "AlpenRideWeatherController.h"
#include "AlpenRideBridgeSubsystem.h"
#include "Engine/DirectionalLight.h"
#include "Components/DirectionalLightComponent.h"
#include "Engine/ExponentialHeightFog.h"
#include "Components/ExponentialHeightFogComponent.h"
#include "Engine/GameInstance.h"
#include "EngineUtils.h"

AAlpenRideWeatherController::AAlpenRideWeatherController()
{
    PrimaryActorTick.bCanEverTick = false;
}

void AAlpenRideWeatherController::BeginPlay()
{
    Super::BeginPlay();

    if (UWorld* World = GetWorld())
    {
        if (!SunLight)
        {
            for (TActorIterator<ADirectionalLight> It(World); It; ++It)
            {
                SunLight = *It;
                break;
            }
        }
        if (!HeightFog)
        {
            for (TActorIterator<AExponentialHeightFog> It(World); It; ++It)
            {
                HeightFog = *It;
                break;
            }
        }
    }

    if (UGameInstance* GI = GetGameInstance())
    {
        if (UAlpenRideBridgeSubsystem* Bridge = GI->GetSubsystem<UAlpenRideBridgeSubsystem>())
        {
            Bridge->OnWeatherUpdated.AddUObject(this, &AAlpenRideWeatherController::ApplyWeather);
            ApplyWeather(Bridge->GetLatestWeather());
        }
    }
}

void AAlpenRideWeatherController::ApplyWeather(const FAlpenRideWeatherState& Weather)
{
    // Swiss latitude (~46.6 deg N) solar arc matching AlpenRide SkyAtmosphere.ts
    const float SunAngle = ((Weather.TimeOfDayHours - 6.0f) / 14.0f) * PI;
    const float ElevDeg = FMath::RadiansToDegrees(FMath::Sin(SunAngle) * 1.02f);
    const float AzimDeg = 112.0f + (Weather.TimeOfDayHours - 6.0f) * 9.2f;
    const float Daylight = FMath::Clamp((FMath::Sin(FMath::DegreesToRadians(ElevDeg)) + 0.08f) / 0.34f, 0.0f, 1.0f);
    const float Golden = FMath::Clamp(1.0f - FMath::Abs(ElevDeg - 8.5f) / 14.0f, 0.0f, 1.0f);

    if (SunLight && SunLight->GetLightComponent())
    {
        UDirectionalLightComponent* DLC = Cast<UDirectionalLightComponent>(SunLight->GetLightComponent());
        const float Pitch = (Daylight > 0.02f) ? -FMath::Max(1.5f, ElevDeg) : -38.0f; // High cool moon at night
        SunLight->SetActorRotation(FRotator(Pitch, AzimDeg, 0.0f));
        if (DLC)
        {
            const FLinearColor DayCol = FMath::Lerp(FLinearColor(1.0f, 0.96f, 0.89f), FLinearColor(1.0f, 0.56f, 0.24f), Golden * 0.78f);
            const FLinearColor NightMoonCol(0.56f, 0.68f, 0.92f);
            DLC->SetLightColor(FMath::Lerp(NightMoonCol, DayCol, Daylight));
            const float ClearLux = FMath::Lerp(0.35f, 10.5f * (1.0f - Weather.CloudCover * 0.62f), Daylight);
            DLC->SetIntensity(ClearLux);
        }
    }

    if (HeightFog && HeightFog->GetComponent())
    {
        UExponentialHeightFogComponent* Fog = HeightFog->GetComponent();
        Fog->SetFogDensity(FMath::Lerp(0.004f, 0.055f, FMath::Clamp(Weather.FogDensity, 0.0f, 1.0f)));
        Fog->SetVolumetricFog(true);
    }
}
