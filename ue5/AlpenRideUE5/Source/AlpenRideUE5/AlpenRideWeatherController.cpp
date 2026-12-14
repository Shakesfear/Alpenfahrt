#include "AlpenRideWeatherController.h"
#include "AlpenRideBridgeSubsystem.h"
#include "Engine/DirectionalLight.h"
#include "Components/DirectionalLightComponent.h"
#include "Engine/SkyLight.h"
#include "Components/SkyLightComponent.h"
#include "Components/SkyAtmosphereComponent.h"
#include "Engine/ExponentialHeightFog.h"
#include "Components/ExponentialHeightFogComponent.h"
#include "Engine/PostProcessVolume.h"
#include "Engine/GameInstance.h"
#include "Engine/World.h"
#include "GameFramework/PlayerController.h"
#include "GameFramework/Pawn.h"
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
        if (!SkyLight)
        {
            for (TActorIterator<ASkyLight> It(World); It; ++It)
            {
                SkyLight = *It;
                break;
            }
        }
        if (!SkyAtmosphere)
        {
            for (TActorIterator<ASkyAtmosphere> It(World); It; ++It)
            {
                SkyAtmosphere = *It;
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
        if (!PostProcessVolume)
        {
            for (TActorIterator<APostProcessVolume> It(World); It; ++It)
            {
                PostProcessVolume = *It;
                break;
            }
        }
    }

    if (UGameInstance* GI = GetGameInstance())
    {
        if (UAlpenRideBridgeSubsystem* Bridge = GI->GetSubsystem<UAlpenRideBridgeSubsystem>())
        {
            Bridge->OnWeatherUpdated.AddUObject(this, &AAlpenRideWeatherController::ApplyWeather);
            Bridge->OnRiderPoseUpdated.AddUObject(this, &AAlpenRideWeatherController::HandlePoseUpdated);
            ApplyWeather(Bridge->GetLatestWeather());
        }
    }
}

void AAlpenRideWeatherController::ApplyCurrentWeather()
{
    ApplyWeather(CachedWeather);
}

void AAlpenRideWeatherController::HandlePoseUpdated(const FAlpenRideRiderPose& /*Pose*/)
{
    if (!HeightFog) return;
    UWorld* World = GetWorld();
    if (!World) return;
    if (APlayerController* PC = World->GetFirstPlayerController())
    {
        if (APawn* Pawn = PC->GetPawn())
        {
            const double RiderZ = Pawn->GetActorLocation().Z;
            if (FMath::Abs(RiderZ - LastFogAnchorZ) > 1200.0)
            {
                LastFogAnchorZ = RiderZ;
                HeightFog->SetActorLocation(FVector(0.0, 0.0, RiderZ - 250.0));
            }
        }
    }
}

void AAlpenRideWeatherController::ApplyWeather(const FAlpenRideWeatherState& Weather)
{
    CachedWeather = Weather;

    const float Hour = FMath::Clamp(Weather.TimeOfDayHours, 0.0f, 24.0f);
    // Swiss latitude (~46.6 deg N): Sunrise ~6:00, Solar Noon ~13:00 (+58 deg), Sunset ~20:00, Night below horizon (-18 deg)
    const float SunAngle = ((Hour - 6.0f) / 14.0f) * PI;
    float ElevDeg = FMath::Sin(SunAngle) * 58.0f;
    if (Hour < 5.75f || Hour > 20.25f)
    {
        ElevDeg = FMath::Min(ElevDeg, -14.0f);
    }
    const float AzimDeg = 102.0f + (Hour - 6.0f) * 11.5f;

    // Daylight [0..1]: 0 at true night (Elev <= -6 deg), 1 above +12 deg
    const float Daylight = FMath::Clamp((ElevDeg + 6.0f) / 18.0f, 0.0f, 1.0f);
    // Golden Hour peak around Elev 2..12 deg
    const float Golden = FMath::Clamp(1.0f - FMath::Abs(ElevDeg - 6.5f) / 11.5f, 0.0f, 1.0f) * FMath::Clamp((ElevDeg + 4.0f) / 6.0f, 0.0f, 1.0f);

    const bool bIsStorm = (Weather.Preset == TEXT("thunderstorm"));
    const bool bIsFog = (Weather.Preset == TEXT("valley_fog"));
    const bool bIsSnow = (Weather.Preset == TEXT("high_pass_snow"));
    const bool bIsFoehn = (Weather.Preset == TEXT("foehn"));
    const bool bIsNight = (Weather.Preset == TEXT("alpine_night")) || (Daylight < 0.08f);

    const float Cloud = FMath::Clamp(Weather.CloudCover, 0.0f, 1.0f);
    const float FogFrac = FMath::Clamp(Weather.FogDensity, 0.0f, 1.0f);

    // 1. Directional Sun Light (UE5 Atmosphere Sun: negative pitch points DOWN from sky, positive pitch puts sun BELOW horizon for true night!)
    if (SunLight && SunLight->GetLightComponent())
    {
        UDirectionalLightComponent* DLC = Cast<UDirectionalLightComponent>(SunLight->GetLightComponent());
        const float Pitch = bIsNight ? 16.0f : -FMath::Clamp(ElevDeg, -10.0f, 75.0f);
        SunLight->SetActorRotation(FRotator(Pitch, AzimDeg, 0.0f));
        if (DLC)
        {
            FLinearColor DayCol = FMath::Lerp(FLinearColor(1.0f, 0.96f, 0.90f), FLinearColor(1.0f, 0.45f, 0.16f), Golden * 0.85f);
            if (bIsStorm)
            {
                DayCol = FLinearColor(0.62f, 0.70f, 0.82f);
            }
            else if (bIsSnow)
            {
                DayCol = FLinearColor(0.84f, 0.91f, 1.0f);
            }
            else if (bIsFog)
            {
                DayCol = FLinearColor(0.92f, 0.94f, 0.96f);
            }

            const FLinearColor NightCol(0.35f, 0.48f, 0.82f);
            DLC->SetLightColor(FMath::Lerp(NightCol, DayCol, Daylight));

            float DayLux = 10.5f * (1.0f - Cloud * 0.65f);
            if (bIsFoehn) DayLux = 12.2f;
            else if (bIsStorm) DayLux = 1.4f;
            else if (bIsFog) DayLux = 2.6f;
            else if (bIsSnow) DayLux = 3.8f;

            const float FinalLux = bIsNight ? 0.04f : FMath::Lerp(0.15f, DayLux, Daylight);
            DLC->SetIntensity(FinalLux);
            DLC->MarkRenderStateDirty();
        }
    }

    // 2. SkyLight ambient bounce (re-capture so sky dome & shaded chalets match time of day + storms immediately!)
    if (SkyLight && SkyLight->GetLightComponent())
    {
        USkyLightComponent* SLC = SkyLight->GetLightComponent();
        float SkyIntensity = FMath::Lerp(0.16f, 1.85f, Daylight);
        FLinearColor LowerBounce = FMath::Lerp(FLinearColor(0.03f, 0.05f, 0.12f, 1.0f), FLinearColor(0.26f, 0.30f, 0.25f, 1.0f), Daylight);

        if (bIsStorm && !bIsNight)
        {
            SkyIntensity = 0.58f;
            LowerBounce = FLinearColor(0.10f, 0.13f, 0.17f, 1.0f);
        }
        else if (bIsFog && !bIsNight)
        {
            SkyIntensity = 1.50f;
            LowerBounce = FLinearColor(0.55f, 0.59f, 0.63f, 1.0f);
        }
        else if (bIsSnow && !bIsNight)
        {
            SkyIntensity = 1.65f;
            LowerBounce = FLinearColor(0.62f, 0.68f, 0.76f, 1.0f);
        }
        else if (Golden > 0.35f && !bIsNight)
        {
            SkyIntensity = FMath::Lerp(SkyIntensity, 1.25f, Golden);
            LowerBounce = FMath::Lerp(LowerBounce, FLinearColor(0.36f, 0.22f, 0.13f, 1.0f), Golden);
        }

        SLC->LowerHemisphereColor = LowerBounce;
        SLC->SetIntensity(SkyIntensity);
        SLC->RecaptureSky();
    }

    // 3. Altitude-Tracking Exponential Height Fog (always anchored at rider Z so fog/storm/snow works at 400m AND 2,300m!)
    if (HeightFog && HeightFog->GetComponent())
    {
        if (UWorld* World = GetWorld())
        {
            if (APlayerController* PC = World->GetFirstPlayerController())
            {
                if (APawn* Pawn = PC->GetPawn())
                {
                    LastFogAnchorZ = Pawn->GetActorLocation().Z;
                    HeightFog->SetActorLocation(FVector(0.0, 0.0, LastFogAnchorZ - 250.0));
                }
            }
        }

        UExponentialHeightFogComponent* Fog = HeightFog->GetComponent();
        float Density = FMath::Lerp(0.0006f, 0.045f, FogFrac);
        float Falloff = FMath::Lerp(0.045f, 0.002f, FMath::Max(FogFrac, Cloud * 0.7f));
        float StartDistCm = FMath::Lerp(2200.0f, 250.0f, FogFrac);
        float MaxOpacity = FMath::Lerp(0.62f, 0.96f, FogFrac);

        FLinearColor FogCol = FMath::Lerp(FLinearColor(0.58f, 0.76f, 0.96f), FLinearColor(1.0f, 0.54f, 0.25f), Golden * 0.85f);
        if (bIsNight)
        {
            FogCol = FLinearColor(0.025f, 0.045f, 0.11f);
            Density = FMath::Max(Density, 0.0035f);
            Falloff = 0.006f;
            MaxOpacity = 0.90f;
            StartDistCm = 1000.0f;
        }
        else if (bIsStorm)
        {
            FogCol = FLinearColor(0.16f, 0.20f, 0.27f);
            Density = FMath::Max(Density, 0.018f);
            Falloff = 0.002f;
            MaxOpacity = 0.90f;
            StartDistCm = 500.0f;
        }
        else if (bIsFog)
        {
            FogCol = FLinearColor(0.84f, 0.88f, 0.92f);
            Density = FMath::Max(Density, 0.048f);
            Falloff = 0.0015f;
            MaxOpacity = 0.96f;
            StartDistCm = 180.0f;
        }
        else if (bIsSnow)
        {
            FogCol = FLinearColor(0.86f, 0.91f, 0.98f);
            Density = FMath::Max(Density, 0.032f);
            Falloff = 0.002f;
            MaxOpacity = 0.94f;
            StartDistCm = 260.0f;
        }
        else if (bIsFoehn)
        {
            FogCol = FLinearColor(0.52f, 0.74f, 1.0f);
            Density = 0.0002f;
            Falloff = 0.08f;
            MaxOpacity = 0.40f;
            StartDistCm = 4000.0f;
        }

        Fog->SetFogDensity(Density);
        Fog->SetFogHeightFalloff(Falloff);
        Fog->SetStartDistance(StartDistCm);
        Fog->SetFogMaxOpacity(MaxOpacity);
        Fog->SetFogInscatteringColor(FogCol);
        Fog->SetVolumetricFog(true);
        Fog->MarkRenderStateDirty();
    }

    // 4. PostProcessVolume fixed-range exposure & cinematic color grading (prevents AutoExposure from erasing Night & Thunderstorms!)
    if (PostProcessVolume)
    {
        FPostProcessSettings& S = PostProcessVolume->Settings;
        S.bOverride_AutoExposureMinBrightness = true;
        S.bOverride_AutoExposureMaxBrightness = true;
        S.bOverride_AutoExposureBias = true;
        S.bOverride_SceneColorTint = true;

        // Tight physical EV clamp so night stays dark and storms stay moody instead of auto-brightening back to midday!
        S.AutoExposureMinBrightness = 0.75f;
        S.AutoExposureMaxBrightness = 2.20f;

        float EvBias = FMath::Lerp(-1.35f, 0.20f, Daylight);
        FLinearColor Tint = FLinearColor::White;
        if (bIsNight)
        {
            EvBias = -1.35f;
            Tint = FLinearColor(0.76f, 0.84f, 1.0f);
        }
        else if (bIsStorm)
        {
            EvBias = -0.65f;
            Tint = FLinearColor(0.82f, 0.88f, 0.96f);
        }
        else if (bIsFog)
        {
            EvBias = 0.05f;
            Tint = FLinearColor(0.95f, 0.97f, 1.0f);
        }
        else if (bIsSnow)
        {
            EvBias = 0.10f;
            Tint = FLinearColor(0.92f, 0.96f, 1.0f);
        }
        else if (Golden > 0.35f)
        {
            EvBias = -0.10f;
            Tint = FMath::Lerp(FLinearColor::White, FLinearColor(1.0f, 0.88f, 0.76f), Golden * 0.75f);
        }
        else if (bIsFoehn)
        {
            EvBias = 0.25f;
        }

        S.AutoExposureBias = EvBias;
        S.SceneColorTint = Tint;
    }

    UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Weather applied: preset=%s time=%.2fh elev=%.1fdeg fog=%.2f cloud=%.2f night=%d"),
        *Weather.Preset, Hour, ElevDeg, FogFrac, Cloud, bIsNight ? 1 : 0);
}
