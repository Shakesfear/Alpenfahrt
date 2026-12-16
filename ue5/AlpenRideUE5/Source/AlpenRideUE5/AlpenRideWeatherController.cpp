#include "AlpenRideWeatherController.h"
#include "AlpenRideBridgeSubsystem.h"
#include "CesiumGeoreference.h"
#include "Engine/DirectionalLight.h"
#include "Components/DirectionalLightComponent.h"
#include "Engine/SkyLight.h"
#include "Components/SkyLightComponent.h"
#include "Components/SkyAtmosphereComponent.h"
#include "Engine/ExponentialHeightFog.h"
#include "Components/ExponentialHeightFogComponent.h"
#include "Engine/PostProcessVolume.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Engine/StaticMesh.h"
#include "Materials/MaterialParameterCollection.h"
#include "Materials/MaterialParameterCollectionInstance.h"
#include "Materials/MaterialInterface.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Engine/GameInstance.h"
#include "Engine/World.h"
#include "GameFramework/PlayerController.h"
#include "GameFramework/Pawn.h"
#include "EngineUtils.h"

AAlpenRideWeatherController::AAlpenRideWeatherController()
{
    PrimaryActorTick.bCanEverTick = true;

    USceneComponent* Root = CreateDefaultSubobject<USceneComponent>(TEXT("WeatherRoot"));
    SetRootComponent(Root);

    StarfieldISM = CreateDefaultSubobject<UInstancedStaticMeshComponent>(TEXT("AlpineStarfieldISM"));
    StarfieldISM->SetupAttachment(Root);
    StarfieldISM->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    StarfieldISM->SetCastShadow(false);
    StarfieldISM->bAffectDistanceFieldLighting = false;
    StarfieldISM->bDisallowNanite = true;
    StarfieldISM->bNeverDistanceCull = true;
    StarfieldISM->SetBoundsScale(1000.0f);
    StarfieldISM->SetVisibility(false);

    MoonMesh = CreateDefaultSubobject<UStaticMeshComponent>(TEXT("AlpineMoonMesh"));
    MoonMesh->SetupAttachment(Root);
    MoonMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    MoonMesh->SetCastShadow(false);
    MoonMesh->bNeverDistanceCull = true;
    MoonMesh->SetBoundsScale(1000.0f);
    MoonMesh->SetVisibility(false);

    NightSkyDome = CreateDefaultSubobject<UStaticMeshComponent>(TEXT("AlpineNightSkyDome"));
    NightSkyDome->SetupAttachment(Root);
    NightSkyDome->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    NightSkyDome->SetCastShadow(false);
    NightSkyDome->bAffectDistanceFieldLighting = false;
    NightSkyDome->bNeverDistanceCull = true;
    NightSkyDome->SetBoundsScale(10000.0f);
    NightSkyDome->SetVisibility(false);

    PrecipISM = CreateDefaultSubobject<UInstancedStaticMeshComponent>(TEXT("AlpinePrecipISM"));
    PrecipISM->SetupAttachment(Root);
    PrecipISM->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    PrecipISM->SetCastShadow(false);
    PrecipISM->bAffectDistanceFieldLighting = false;
    PrecipISM->bDisallowNanite = true;
    PrecipISM->bNeverDistanceCull = true;
    PrecipISM->SetBoundsScale(100.0f);
    PrecipISM->SetVisibility(false);
}

void AAlpenRideWeatherController::BuildStarfieldAndPrecip()
{
    if (bBuiltSkyEffects) return;
    bBuiltSkyEffects = true;

    WeatherMPC = LoadObject<UMaterialParameterCollection>(
        nullptr, TEXT("/Game/AlpenRide/Materials/MPC_AlpenWeather.MPC_AlpenWeather"));

    UStaticMesh* Sphere = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Sphere.Sphere"));
    UStaticMesh* DomeMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_AlpineNightSkyDome.SM_AlpineNightSkyDome"));
    UStaticMesh* PrecipQuad = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_PrecipQuad.SM_PrecipQuad"));
    UMaterialInterface* SkyDomeMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_AlpineNightSkyDome.M_AlpineNightSkyDome"));
    SnowflakeMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_AlpineSnowflake.M_AlpineSnowflake"));
    RainStreakMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_AlpineRainStreak.M_AlpineRainStreak"));
    UMaterialInterface* StarMat = LoadObject<UMaterialInterface>(
        nullptr, TEXT("/Game/AlpenRide/Materials/M_AlpineStar.M_AlpineStar"));
    UMaterialInterface* PrecipMat = LoadObject<UMaterialInterface>(
        nullptr, TEXT("/Game/AlpenRide/Materials/M_AlpinePrecip.M_AlpinePrecip"));

    if (DomeMesh && SkyDomeMat && NightSkyDome)
    {
        NightSkyDome->SetStaticMesh(DomeMesh);
        NightSkyDome->SetMaterial(0, SkyDomeMat);
        // 100cm radius sky dome scaled 45,000x = 45km radius strictly behind all Swiss Alps!
        NightSkyDome->SetRelativeScale3D(FVector(45000.0f));
        bHasSkyDome = true;
    }

    if (Sphere && StarfieldISM)
    {
        StarfieldISM->SetStaticMesh(Sphere);
        if (StarMat) StarfieldISM->SetMaterial(0, StarMat);

        // 760 crisp Alpine night stars (520 distributed over the sky hemisphere + 240 dense along a tilted Milky Way band!)
        // Place at 48 km (4,800,000 cm) so stars sit strictly BEHIND distant Swiss Alpine peaks in reversed-Z depth!
        constexpr double StarDistCm = 4800000.0;
        TArray<FTransform> StarXforms;
        StarXforms.Reserve(760);

        for (int32 i = 0; i < 760; ++i)
        {
            uint32 h = static_cast<uint32>(i * 747796405u + 2891336453u);
            h = ((h >> ((h >> 28u) + 4u)) ^ h) * 277803737u;
            h = (h >> 22u) ^ h;

            const float U1 = static_cast<float>(h & 0xFFFFu) / 65535.0f;
            const float U2 = static_cast<float>((h >> 16) & 0xFFFFu) / 65535.0f;

            FVector Dir;
            if (i < 520)
            {
                // Uniform upper-hemisphere star distribution (altitude 6 deg .. 89 deg)
                const float SinEl = 0.10f + U1 * 0.895f;
                const float CosEl = FMath::Sqrt(FMath::Max(0.0f, 1.0f - SinEl * SinEl));
                const float Az = U2 * 2.0f * PI;
                Dir = FVector(CosEl * FMath::Cos(Az), CosEl * FMath::Sin(Az), SinEl);
            }
            else
            {
                // Tilted Swiss Alpine Milky Way band sweeping NE -> SW across the zenith
                const float Along = (U1 - 0.5f) * PI * 0.92f;
                const float Spread = ((U2 - 0.5f) + (((h >> 8) & 0xFF) / 255.0f - 0.5f)) * 0.22f;
                FVector Local(FMath::Sin(Along), FMath::Sin(Spread), FMath::Cos(Along) * FMath::Cos(Spread));
                Dir = FRotator(18.0f, 38.0f, 24.0f).RotateVector(Local).GetSafeNormal();
                if (Dir.Z < 0.08f) Dir.Z = FMath::Abs(Dir.Z) + 0.12f;
                Dir.Normalize();
            }

            // Varying apparent star magnitudes (crisp pinpoints + ~32 brighter 1st-magnitude beacon stars)
            const float MagRand = static_cast<float>((h >> 4) & 0xFFu) / 255.0f;
            const float StarScale = (i % 24 == 0)
                ? (145.0f + MagRand * 95.0f)
                : (65.0f + MagRand * 65.0f);
            StarXforms.Add(FTransform(FRotator::ZeroRotator, Dir * StarDistCm, FVector(StarScale)));
        }
        StarfieldISM->AddInstances(StarXforms, false);
    }

    if (Sphere && MoonMesh)
    {
        MoonMesh->SetStaticMesh(Sphere);
        if (PrecipMat)
        {
            UMaterialInstanceDynamic* MoonDyn = UMaterialInstanceDynamic::Create(PrecipMat, this);
            if (MoonDyn)
            {
                MoonDyn->SetVectorParameterValue(TEXT("PrecipColor"), FLinearColor(10.0f, 10.6f, 12.2f, 1.0f));
                MoonMesh->SetMaterial(0, MoonDyn);
            }
        }
        // High luminous Alpine Moon in the SSW night sky (45 km away, behind all mountains)
        const FVector MoonDir = FVector(-0.45f, 0.58f, 0.68f).GetSafeNormal();
        MoonMesh->SetRelativeLocation(MoonDir * 4500000.0);
        MoonMesh->SetRelativeScale3D(FVector(1750.0f));
    }

    if ((PrecipQuad || Sphere) && PrecipISM)
    {
        PrecipISM->SetStaticMesh(PrecipQuad ? PrecipQuad : Sphere);
        if (SnowflakeMat)
        {
            PrecipISM->SetMaterial(0, SnowflakeMat);
        }
        else if (PrecipMat)
        {
            PrecipMatDyn = UMaterialInstanceDynamic::Create(PrecipMat, this);
            if (PrecipMatDyn)
            {
                PrecipISM->SetMaterial(0, PrecipMatDyn);
            }
        }

        constexpr int32 NumParticles = 900;
        PrecipRelOffsets.Reserve(NumParticles);
        PrecipSpeeds.Reserve(NumParticles);
        PrecipPhases.Reserve(NumParticles);
        TArray<FTransform> InitXforms;
        InitXforms.Reserve(NumParticles);

        for (int32 i = 0; i < NumParticles; ++i)
        {
            uint32 h = static_cast<uint32>(i * 2654435761u ^ 0x9e3779b9u);
            h ^= h >> 16;
            const float X = ((static_cast<float>(h & 0x3FFu) / 1023.0f) - 0.5f) * 1800.0f;
            const float Y = ((static_cast<float>((h >> 10) & 0x3FFu) / 1023.0f) - 0.5f) * 1800.0f;
            const float Z = ((static_cast<float>((h >> 20) & 0x3FFu) / 1023.0f) - 0.30f) * 1000.0f;
            PrecipRelOffsets.Add(FVector(X, Y, Z));
            PrecipSpeeds.Add(0.65f + static_cast<float>(h & 0x3Fu) / 110.0f);
            PrecipPhases.Add(static_cast<float>((h >> 6) & 0xFFu) * 0.025f);
            InitXforms.Add(FTransform(FRotator::ZeroRotator, FVector(X, Y, Z), FVector(0.085f)));
        }
        PrecipISM->AddInstances(InitXforms, false);
    }
}

void AAlpenRideWeatherController::BeginPlay()
{
    Super::BeginPlay();
    BuildStarfieldAndPrecip();

    if (UWorld* World = GetWorld())
    {
        if (!SunLight)
        {
            for (TActorIterator<ADirectionalLight> It(World); It; ++It) { SunLight = *It; break; }
        }
        if (!SkyLight)
        {
            for (TActorIterator<ASkyLight> It(World); It; ++It) { SkyLight = *It; break; }
        }
        if (!SkyAtmosphere)
        {
            for (TActorIterator<ASkyAtmosphere> It(World); It; ++It) { SkyAtmosphere = *It; break; }
        }
        if (!HeightFog)
        {
            for (TActorIterator<AExponentialHeightFog> It(World); It; ++It) { HeightFog = *It; break; }
        }
        if (!PostProcessVolume)
        {
            for (TActorIterator<APostProcessVolume> It(World); It; ++It) { PostProcessVolume = *It; break; }
        }
    }

    if (UGameInstance* GI = GetGameInstance())
    {
        if (UAlpenRideBridgeSubsystem* Bridge = GI->GetSubsystem<UAlpenRideBridgeSubsystem>())
        {
            Bridge->OnWeatherUpdated.AddUObject(this, &AAlpenRideWeatherController::ApplyWeather);
            Bridge->OnRouteLoaded.AddUObject(this, &AAlpenRideWeatherController::HandleRouteLoaded);
            Bridge->OnRiderPoseUpdated.AddUObject(this, &AAlpenRideWeatherController::HandlePoseUpdated);
            if (Bridge->HasActiveRoute())
            {
                RouteOriginElevationM = Bridge->GetActiveRoute().OriginElevationM;
            }
            ApplyWeather(Bridge->GetLatestWeather());
        }
    }
}

void AAlpenRideWeatherController::ApplyCurrentWeather()
{
    ApplyWeather(CachedWeather);
}

void AAlpenRideWeatherController::HandleRouteLoaded(const FAlpenRideRouteData& Route)
{
    RouteOriginElevationM = Route.OriginElevationM;
    RiderElevationM = Route.OriginElevationM;
    UpdateWeatherMPC();
}

void AAlpenRideWeatherController::HandlePoseUpdated(const FAlpenRideRiderPose& Pose)
{
    RiderElevationM = Pose.ElevationM;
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

void AAlpenRideWeatherController::UpdateWeatherMPC()
{
    UWorld* World = GetWorld();
    if (!World || !WeatherMPC) return;
    UMaterialParameterCollectionInstance* Inst = World->GetParameterCollectionInstance(WeatherMPC);
    if (!Inst) return;

    const bool bIsSnowPreset = (CachedWeather.Preset == TEXT("high_pass_snow"));
    const bool bIsLive = (CachedWeather.Preset == TEXT("live"));
    const bool bIsStorm = (CachedWeather.Preset == TEXT("thunderstorm"));
    const bool bIsFog = (CachedWeather.Preset == TEXT("valley_fog"));

    // Compute world-space Z (cm relative to CesiumGeoreference origin) for the live Freezing Level (Nullgradgrenze)!
    double EffectiveFreezeM = (CachedWeather.FreezingLevelM > 100.0f) ? CachedWeather.FreezingLevelM : 2600.0;
    if (bIsSnowPreset)
    {
        EffectiveFreezeM = FMath::Min(EffectiveFreezeM, RiderElevationM - 150.0);
    }

    const float Hour = FMath::Clamp(CachedWeather.TimeOfDayHours, 0.0f, 24.0f);
    const float SunAngle = ((Hour - 6.0f) / 14.0f) * PI;
    float ElevDeg = FMath::Sin(SunAngle) * 58.0f;
    if (Hour < 5.75f || Hour > 20.25f) ElevDeg = FMath::Min(ElevDeg, -14.0f);
    const float Daylight = FMath::Clamp((ElevDeg + 6.0f) / 18.0f, 0.0f, 1.0f);
    const float NightGlow = (CachedWeather.Preset == TEXT("alpine_night")) ? 1.0f : FMath::Clamp(1.0f - Daylight * 1.35f, 0.0f, 1.0f);

    double ActiveOriginEleM = RouteOriginElevationM;
    if (ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(World))
    {
        ActiveOriginEleM = Georef->GetOriginHeight();
    }
    const float SnowLineZCm = static_cast<float>((EffectiveFreezeM - ActiveOriginEleM) * 100.0);
    const float SnowAmount = (bIsSnowPreset || (bIsLive && EffectiveFreezeM < 2200.0)) ? 1.0f : 0.85f;
    const float Wetness = bIsStorm ? 0.92f : FMath::Clamp(CachedWeather.Wetness, 0.0f, 1.0f);

    Inst->SetVectorParameterValue(TEXT("SnowParams"), FLinearColor(SnowLineZCm, SnowAmount, Wetness, NightGlow));

    // Drive live wind waves on grass/trees/water + dynamic Volumetric Alpine Cloud coverage!
    const float WindSpd = FMath::Clamp(CachedWeather.WindSpeedMs, 0.8f, 24.0f);
    const float WindDirRad = FMath::DegreesToRadians(CachedWeather.WindFromDeg);
    float CloudCover = FMath::Clamp(CachedWeather.CloudCover, 0.0f, 1.0f);
    if (bIsStorm) CloudCover = FMath::Max(CloudCover, 0.92f);
    else if (bIsFog) CloudCover = FMath::Max(CloudCover, 0.72f);
    else if (bIsSnowPreset) CloudCover = FMath::Max(CloudCover, 0.82f);

    Inst->SetVectorParameterValue(TEXT("WindCloudParams"), FLinearColor(WindSpd, WindDirRad, CloudCover, ElevDeg));
    Inst->SetVectorParameterValue(TEXT("RegionParams"), FLinearColor(static_cast<float>(ActiveOriginEleM), static_cast<float>(RiderElevationM), 0.0f, 0.0f));
}

void AAlpenRideWeatherController::Tick(float DeltaTime)
{
    Super::Tick(DeltaTime);

    UWorld* World = GetWorld();
    if (!World) return;
    APlayerController* PC = World->GetFirstPlayerController();
    APawn* Pawn = PC ? PC->GetPawn() : nullptr;
    if (!Pawn) return;

    const FVector CamPos = Pawn->GetActorLocation();
    // Deferred deterministic SkyLight cubemap recapture AFTER NightSkyDome/Sun/Atmosphere render state updates!
    if (PendingSkyRecaptureFrames > 0)
    {
        --PendingSkyRecaptureFrames;
        if (PendingSkyRecaptureFrames == 0 && SkyLight && SkyLight->GetLightComponent())
        {
            SkyLight->GetLightComponent()->RecaptureSky();
        }
    }
    // Keep starfield dome, moon & precipitation box centered cleanly around the cyclist!
    if (bNightStarsVisible || bPrecipActive)
    {
        SetActorLocation(CamPos);
    }

    if (bPrecipActive && PrecipISM && PrecipRelOffsets.Num() > 0)
    {
        PrecipTimeSec += DeltaTime;
        const float FallSpeedCmS = bPrecipIsSnow ? 155.0f : 1550.0f;
        const float WindCmS = FMath::Clamp(CachedWeather.WindSpeedMs, 0.0f, 25.0f) * (bPrecipIsSnow ? 38.0f : 65.0f);
        const float WindRad = FMath::DegreesToRadians(CachedWeather.WindFromDeg);
        const FVector WindVec(FMath::Sin(WindRad) * WindCmS, -FMath::Cos(WindRad) * WindCmS, 0.0f);

        const FVector Scale = bPrecipIsSnow ? FVector(0.088f, 0.088f, 0.088f) : FVector(0.036f, 0.036f, 0.72f);
        const FRotator StreakRot = bPrecipIsSnow ? FRotator::ZeroRotator : FRotator(12.0f, 0.0f, 0.0f);

        TArray<FTransform> Xforms;
        Xforms.SetNumUninitialized(PrecipRelOffsets.Num());
        for (int32 i = 0; i < PrecipRelOffsets.Num(); ++i)
        {
            FVector& P = PrecipRelOffsets[i];
            const float Spd = PrecipSpeeds[i];
            P.Z -= FallSpeedCmS * Spd * DeltaTime;
            P.X += (WindVec.X + (bPrecipIsSnow ? FMath::Sin(PrecipTimeSec * 2.2f + PrecipPhases[i]) * 52.0f : 0.0f)) * DeltaTime;
            P.Y += (WindVec.Y + (bPrecipIsSnow ? FMath::Cos(PrecipTimeSec * 1.9f + PrecipPhases[i]) * 52.0f : 0.0f)) * DeltaTime;

            if (P.Z < -300.0f) P.Z += 1000.0f;
            if (P.X > 900.0f) P.X -= 1800.0f; else if (P.X < -900.0f) P.X += 1800.0f;
            if (P.Y > 900.0f) P.Y -= 1800.0f; else if (P.Y < -900.0f) P.Y += 1800.0f;

            const float SizeVar = 0.65f + (i % 7) * 0.11f;
            Xforms[i] = FTransform(StreakRot, P, Scale * SizeVar);
        }
        PrecipISM->BatchUpdateInstancesTransforms(0, Xforms, false, true, true);
    }
}

void AAlpenRideWeatherController::ApplyWeather(const FAlpenRideWeatherState& Weather)
{
    CachedWeather = Weather;
    UpdateWeatherMPC();

    const float Hour = FMath::Clamp(Weather.TimeOfDayHours, 0.0f, 24.0f);
    // Swiss latitude (~46.6 deg N): Sunrise ~6:00, Solar Noon ~13:00 (+58 deg), Sunset ~20:00, Night below horizon (-18 deg)
    const float SunAngle = ((Hour - 6.0f) / 14.0f) * PI;
    float ElevDeg = FMath::Sin(SunAngle) * 58.0f;
    if (Hour < 5.75f || Hour > 20.25f)
    {
        ElevDeg = FMath::Min(ElevDeg, -14.0f);
    }
    const float AzimDeg = 102.0f + (Hour - 6.0f) * 11.5f;

    const float Daylight = FMath::Clamp((ElevDeg + 6.0f) / 18.0f, 0.0f, 1.0f);
    const float Golden = FMath::Clamp(1.0f - FMath::Abs(ElevDeg - 6.5f) / 11.5f, 0.0f, 1.0f) * FMath::Clamp((ElevDeg + 4.0f) / 6.0f, 0.0f, 1.0f);

    const bool bIsStorm = (Weather.Preset == TEXT("thunderstorm"));
    const bool bIsFog = (Weather.Preset == TEXT("valley_fog"));
    const bool bIsSnow = (Weather.Preset == TEXT("high_pass_snow"));
    const bool bIsFoehn = (Weather.Preset == TEXT("foehn"));
    const bool bIsNight = (Weather.Preset == TEXT("alpine_night")) || (Daylight < 0.08f);

    const float Cloud = FMath::Clamp(Weather.CloudCover, 0.0f, 1.0f);
    const float FogFrac = FMath::Clamp(Weather.FogDensity, 0.0f, 1.0f);

    // 0. Alpine Night Procedural 5K Milky Way Dome (replaces TSR-culled spheres) + Soft Translucent Snow/Rain Sprites!
    bNightStarsVisible = bIsNight || (Daylight < 0.22f);
    if (NightSkyDome)
    {
        const bool bShowDome = bNightStarsVisible && bHasSkyDome;
        NightSkyDome->SetVisibility(bShowDome);
        NightSkyDome->SetHiddenInGame(!bShowDome);
        NightSkyDome->MarkRenderStateDirty();
    }
    if (StarfieldISM) StarfieldISM->SetVisibility(bNightStarsVisible && !bHasSkyDome);
    if (MoonMesh) MoonMesh->SetVisibility(bNightStarsVisible && !bHasSkyDome);

    bPrecipIsSnow = bIsSnow || (RiderElevationM >= Weather.FreezingLevelM - 150.0);
    bPrecipActive = bIsSnow || bIsStorm || (Weather.PrecipitationMmH > 0.15f);
    if (PrecipISM)
    {
        PrecipISM->SetVisibility(bPrecipActive);
        if (bPrecipIsSnow && SnowflakeMat) PrecipISM->SetMaterial(0, SnowflakeMat);
        else if (!bPrecipIsSnow && RainStreakMat) PrecipISM->SetMaterial(0, RainStreakMat);
    }
    if (PrecipMatDyn && !SnowflakeMat)
    {
        PrecipMatDyn->SetVectorParameterValue(
            TEXT("PrecipColor"),
            bPrecipIsSnow ? FLinearColor(2.2f, 2.3f, 2.6f, 1.0f) : FLinearColor(0.85f, 0.95f, 1.15f, 1.0f));
    }

    // 1. Directional Sun Light (At night: subtle silver-blue alpine moonlight from SSW so peaks & lake shimmer instead of RGB 0,0,0!)
    if (SunLight && SunLight->GetLightComponent())
    {
        UDirectionalLightComponent* DLC = Cast<UDirectionalLightComponent>(SunLight->GetLightComponent());
        const float Pitch = bIsNight ? -36.0f : -FMath::Clamp(ElevDeg, -10.0f, 75.0f);
        const float UseAzim = bIsNight ? 127.0f : AzimDeg;
        SunLight->SetActorRotation(FRotator(Pitch, UseAzim, 0.0f));
        if (DLC)
        {
            FLinearColor DayCol = FMath::Lerp(FLinearColor(0.99f, 0.99f, 0.97f), FLinearColor(1.0f, 0.56f, 0.24f), Golden * 0.82f);
            if (bIsStorm) DayCol = FLinearColor(0.62f, 0.70f, 0.82f);
            else if (bIsSnow) DayCol = FLinearColor(0.84f, 0.91f, 1.0f);
            else if (bIsFog) DayCol = FLinearColor(0.92f, 0.94f, 0.96f);

            const FLinearColor NightCol(0.38f, 0.54f, 0.88f);
            DLC->SetLightColor(bIsNight ? NightCol : FMath::Lerp(NightCol, DayCol, Daylight));

            float DayLux = 12.8f * (1.0f - Cloud * 0.54f);
            if (bIsFoehn) DayLux = 14.5f;
            else if (bIsStorm) DayLux = 1.6f;
            else if (bIsFog) DayLux = 3.2f;
            else if (bIsSnow) DayLux = 4.5f;

            const float FinalLux = bIsNight ? 0.24f : FMath::Lerp(0.35f, DayLux, Daylight);
            DLC->SetIntensity(FinalLux);
            DLC->MarkRenderStateDirty();
        }
    }

    // 2. SkyLight ambient bounce (open, airy Swiss daylight & luminous Golden Hour — ZERO crushed black urban shadows!)
    if (SkyLight && SkyLight->GetLightComponent())
    {
        USkyLightComponent* SLC = SkyLight->GetLightComponent();
        float SkyIntensity = bIsNight ? 0.28f : FMath::Lerp(0.32f, 1.95f, Daylight);
        FLinearColor LowerBounce = bIsNight
            ? FLinearColor(0.022f, 0.030f, 0.056f, 1.0f)
            : FMath::Lerp(FLinearColor(0.04f, 0.06f, 0.13f, 1.0f), FLinearColor(0.18f, 0.23f, 0.16f, 1.0f), Daylight);

        if (bIsStorm && !bIsNight)
        {
            SkyIntensity = 0.52f;
            LowerBounce = FLinearColor(0.08f, 0.10f, 0.14f, 1.0f);
        }
        else if (bIsFog && !bIsNight)
        {
            SkyIntensity = 1.15f;
            LowerBounce = FLinearColor(0.40f, 0.44f, 0.48f, 1.0f);
        }
        else if (bIsSnow && !bIsNight)
        {
            SkyIntensity = 1.25f;
            LowerBounce = FLinearColor(0.48f, 0.53f, 0.62f, 1.0f);
        }
        else if (Golden > 0.35f && !bIsNight)
        {
            SkyIntensity = FMath::Lerp(SkyIntensity, 1.42f, Golden);
            LowerBounce = FMath::Lerp(LowerBounce, FLinearColor(0.34f, 0.22f, 0.12f, 1.0f), Golden);
        }

        SLC->bRealTimeCapture = false; // Deterministic deferred RecaptureSky() prevents night->day black-cubemap stalls!
        SLC->bLowerHemisphereIsBlack = false;
        SLC->LowerHemisphereColor = LowerBounce;
        SLC->SetIntensity(SkyIntensity);
        SLC->MarkRenderStateDirty();
        SLC->RecaptureSky();
        PendingSkyRecaptureFrames = 4; // Re-capture 4 frames later once NightSkyDome & SkyAtmosphere have flushed!
    }

    // 2b. Soft natural Swiss summer sky scattering (pale bright horizon instead of dark cobalt!)
    if (SkyAtmosphere)
    {
        if (USkyAtmosphereComponent* SAC = SkyAtmosphere->FindComponentByClass<USkyAtmosphereComponent>())
        {
            const float MieScale = bIsFoehn ? 0.0045f : (bIsNight ? 0.0035f : 0.0115f);
            const float RayScale = bIsFoehn ? 0.0331f : 0.0245f;
            SAC->SetMieScatteringScale(MieScale);
            SAC->SetRayleighScatteringScale(RayScale);
            SAC->SetAerialPespectiveViewDistanceScale(bIsFoehn ? 0.85f : 1.25f);
            SAC->MarkRenderStateDirty();
        }
    }

    // 3. Altitude-Tracking Exponential Height Fog (crystal-clear near/mid foreground, subtle distant Alpine blue!)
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
        float Density = FMath::Lerp(0.00036f, 0.042f, FogFrac);
        float Falloff = FMath::Lerp(0.10f, 0.002f, FMath::Max(FogFrac, Cloud * 0.65f));
        float StartDistCm = FMath::Lerp(14000.0f, 250.0f, FogFrac);
        float MaxOpacity = FMath::Lerp(0.54f, 0.95f, FogFrac);

        // Soft bright Swiss summer aerial haze (pale milky sky-blue/white near horizon, NOT electric cobalt!)
        FLinearColor FogCol = FMath::Lerp(FLinearColor(0.68f, 0.76f, 0.86f), FLinearColor(1.0f, 0.56f, 0.28f), Golden * 0.85f);
        if (bIsNight)
        {
            FogCol = FLinearColor(0.010f, 0.016f, 0.036f);
            Density = 0.0010f;
            Falloff = 0.10f; // Keep valley haze low so overhead stars & Milky Way sparkle crystal-clear!
            MaxOpacity = 0.38f;
            StartDistCm = 4500.0f;
        }
        else if (bIsStorm)
        {
            FogCol = FLinearColor(0.14f, 0.18f, 0.25f);
            Density = FMath::Max(Density, 0.016f);
            Falloff = 0.002f;
            MaxOpacity = 0.88f;
            StartDistCm = 800.0f;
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
            Density = FMath::Max(Density, 0.024f);
            Falloff = 0.002f;
            MaxOpacity = 0.90f;
            StartDistCm = 450.0f;
        }
        else if (bIsFoehn)
        {
            FogCol = FLinearColor(0.45f, 0.70f, 1.0f);
            Density = 0.00012f;
            Falloff = 0.14f;
            MaxOpacity = 0.30f;
            StartDistCm = 28000.0f;
        }

        Fog->SetFogDensity(Density);
        Fog->SetFogHeightFalloff(Falloff);
        Fog->SetStartDistance(StartDistCm);
        Fog->SetFogMaxOpacity(MaxOpacity);
        Fog->SetFogInscatteringColor(FogCol);
        Fog->SetVolumetricFog(true);
        Fog->MarkRenderStateDirty();
    }

    // 4. PostProcessVolume ACES Filmic Color Grading & Crisp Exposure
    if (PostProcessVolume)
    {
        FPostProcessSettings& S = PostProcessVolume->Settings;
        S.bOverride_AutoExposureMinBrightness = true;
        S.bOverride_AutoExposureMaxBrightness = true;
        S.bOverride_AutoExposureBias = true;
        S.bOverride_SceneColorTint = true;
        S.bOverride_ColorSaturation = true;
        S.bOverride_ColorContrast = true;
        S.bOverride_ColorGamma = true;
        S.bOverride_FilmSlope = true;
        S.bOverride_FilmToe = true;
        S.bOverride_AmbientOcclusionIntensity = true;
        S.bOverride_AmbientOcclusionRadius = true;

        S.AutoExposureMinBrightness = 0.42f;
        S.AutoExposureMaxBrightness = 2.40f;
        S.FilmSlope = 0.84f;
        S.FilmToe = 0.44f;
        S.AmbientOcclusionIntensity = 0.36f;
        S.AmbientOcclusionRadius = 150.0f;

        // Natural photographic Swiss outdoor camera grade (airy highlights, readable Golden Hour & moonlit night!)
        float EvBias = FMath::Lerp(-0.75f, 0.16f, Daylight);
        FLinearColor Tint = FLinearColor::White;
        double Sat = 0.99;
        double Con = 1.02;
        FVector4 Gamma(1.00, 1.00, 1.00, 1.0);
        if (bIsNight)
        {
            EvBias = -0.78f;
            Tint = FLinearColor(0.82f, 0.89f, 1.0f);
            Sat = 1.04;
            Con = 1.08;
            Gamma = FVector4(0.96, 0.98, 1.02, 1.0);
        }
        else if (bIsStorm)
        {
            EvBias = -0.55f;
            Tint = FLinearColor(0.82f, 0.89f, 0.97f);
            Sat = 0.98;
            Con = 1.12;
            Gamma = FVector4(0.95, 0.96, 0.99, 1.0);
        }
        else if (bIsFog)
        {
            EvBias = -0.08f;
            Tint = FLinearColor(0.95f, 0.97f, 1.0f);
            Sat = 0.96;
            Con = 1.04;
        }
        else if (bIsSnow)
        {
            EvBias = -0.05f;
            Tint = FLinearColor(0.93f, 0.97f, 1.0f);
            Sat = 1.04;
            Con = 1.08;
        }
        else if (Golden > 0.35f)
        {
            // Warm, luminous Golden Hour — road & meadow glow clearly instead of crushing to black!
            EvBias = 0.42f;
            S.FilmToe = 0.38f;
            Tint = FMath::Lerp(FLinearColor::White, FLinearColor(1.0f, 0.91f, 0.80f), Golden * 0.65f);
            Sat = 1.14;
            Con = 1.05;
            Gamma = FVector4(1.02, 1.00, 0.97, 1.0);
        }
        else if (bIsFoehn)
        {
            EvBias = -0.05f;
            Sat = 1.20;
            Con = 1.14;
        }

        S.AutoExposureBias = EvBias;
        S.SceneColorTint = Tint;
        S.ColorSaturation = FVector4(Sat, Sat, Sat, 1.0);
        S.ColorContrast = FVector4(Con, Con, Con, 1.0);
        S.ColorGamma = Gamma;
    }

    UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Weather applied: preset=%s time=%.2fh elev=%.1fdeg freeze=%.0fm stars=%d precip=%d(snow=%d)"),
        *Weather.Preset, Hour, ElevDeg, Weather.FreezingLevelM, bNightStarsVisible ? 1 : 0, bPrecipActive ? 1 : 0, bPrecipIsSnow ? 1 : 0);
}
