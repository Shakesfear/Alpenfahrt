#include "AlpenRideWeatherController.h"
#include "AlpenRideBuildingFacadeAnalyzer.h"
#include "AlpenRideBridgeSubsystem.h"
#include "AlpenRideCameraPawn.h"
#include "AlpenRideCyclistComponent.h"
#include "AlpenRideMathHelpers.h"
#include "CesiumGeoreference.h"
#include "Cesium3DTileset.h"
#include "Engine/Texture2D.h"
#include "HttpModule.h"
#include "Interfaces/IHttpRequest.h"
#include "Interfaces/IHttpResponse.h"
#include "Async/Async.h"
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
#include "Misc/DateTime.h"

namespace
{
    // Unified moon direction matching M_AlpineNightSkyDome so disc, halo, and moonlight shadows align identically.
    const FVector GUnifiedMoonDir = FVector(-0.42f, 0.56f, 0.58f).GetSafeNormal();
}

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

    SpindriftISM = CreateDefaultSubobject<UInstancedStaticMeshComponent>(TEXT("AlpineSpindriftISM"));
    SpindriftISM->SetupAttachment(Root);
    SpindriftISM->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    SpindriftISM->SetCastShadow(false);
    SpindriftISM->bAffectDistanceFieldLighting = false;
    SpindriftISM->bDisallowNanite = true;
    SpindriftISM->bNeverDistanceCull = true;
    SpindriftISM->SetBoundsScale(100.0f);
    SpindriftISM->SetVisibility(false);

    BreathISM = CreateDefaultSubobject<UInstancedStaticMeshComponent>(TEXT("RiderBreathISM"));
    BreathISM->SetupAttachment(Root);
    BreathISM->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    BreathISM->SetCastShadow(false);
    BreathISM->bAffectDistanceFieldLighting = false;
    BreathISM->bDisallowNanite = true;
    BreathISM->bNeverDistanceCull = true;
    BreathISM->SetBoundsScale(20.0f);
    BreathISM->SetVisibility(false);

    LightningBoltMesh = CreateDefaultSubobject<UStaticMeshComponent>(TEXT("AlpineLightningBoltMesh"));
    LightningBoltMesh->SetupAttachment(Root);
    LightningBoltMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    LightningBoltMesh->SetCastShadow(false);
    LightningBoltMesh->bAffectDistanceFieldLighting = false;
    LightningBoltMesh->bNeverDistanceCull = true;
    LightningBoltMesh->SetBoundsScale(10000.0f);
    LightningBoltMesh->SetVisibility(false);

    RainbowArcMesh = CreateDefaultSubobject<UStaticMeshComponent>(TEXT("AlpineRainbowArcMesh"));
    RainbowArcMesh->SetupAttachment(Root);
    RainbowArcMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    RainbowArcMesh->SetCastShadow(false);
    RainbowArcMesh->bAffectDistanceFieldLighting = false;
    RainbowArcMesh->bNeverDistanceCull = true;
    RainbowArcMesh->SetBoundsScale(10000.0f);
    RainbowArcMesh->SetVisibility(false);

    SeasonalParticleISM = CreateDefaultSubobject<UInstancedStaticMeshComponent>(TEXT("AlpineSeasonalParticleISM"));
    SeasonalParticleISM->SetupAttachment(Root);
    SeasonalParticleISM->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    SeasonalParticleISM->SetCastShadow(false);
    SeasonalParticleISM->bAffectDistanceFieldLighting = false;
    SeasonalParticleISM->bDisallowNanite = true;
    SeasonalParticleISM->bNeverDistanceCull = true;
    SeasonalParticleISM->SetBoundsScale(100.0f);
    SeasonalParticleISM->SetVisibility(false);

    auto MakeSkyISM = [&](const TCHAR* Name, float BoundsSc) -> UInstancedStaticMeshComponent*
    {
        UInstancedStaticMeshComponent* C = CreateDefaultSubobject<UInstancedStaticMeshComponent>(Name);
        C->SetupAttachment(Root);
        C->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        C->SetCastShadow(false);
        C->bAffectDistanceFieldLighting = false;
        C->bDisallowNanite = true;
        C->bNeverDistanceCull = true;
        C->SetBoundsScale(BoundsSc);
        C->SetVisibility(false);
        return C;
    };
    FogDeckISM    = MakeSkyISM(TEXT("HochnebelFogDeckISM"), 2000.0f);
    LenticularISM = MakeSkyISM(TEXT("FoehnLenticularISM"), 10000.0f);
    FireflyISM    = MakeSkyISM(TEXT("SummerFireflyISM"), 200.0f);
    TreeShedISM   = MakeSkyISM(TEXT("WinterTreeSnowShedISM"), 200.0f);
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
        // High luminous Alpine Moon matching M_AlpineNightSkyDome & moonlight DirectionalLight (45 km away, behind all peaks)
        MoonMesh->SetRelativeLocation(GUnifiedMoonDir * 4500000.0);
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

        constexpr int32 NumParticles = 3200;
        PrecipRelOffsets.Reserve(NumParticles);
        PrecipSpeeds.Reserve(NumParticles);
        PrecipPhases.Reserve(NumParticles);
        TArray<FTransform> InitXforms;
        InitXforms.Reserve(NumParticles);

        for (int32 i = 0; i < NumParticles; ++i)
        {
            uint32 h = static_cast<uint32>(i * 2654435761u ^ 0x9e3779b9u);
            h ^= h >> 16;
            const float X = ((static_cast<float>(h & 0x3FFu) / 1023.0f) - 0.5f) * 2400.0f;
            const float Y = ((static_cast<float>((h >> 10) & 0x3FFu) / 1023.0f) - 0.5f) * 2400.0f;
            const float Z = ((static_cast<float>((h >> 20) & 0x3FFu) / 1023.0f) - 0.25f) * 1200.0f;
            PrecipRelOffsets.Add(FVector(X, Y, Z));
            PrecipSpeeds.Add(0.55f + static_cast<float>(h & 0x3Fu) / 96.0f);
            PrecipPhases.Add(static_cast<float>((h >> 6) & 0xFFu) * 0.025f);
            InitXforms.Add(FTransform(FRotator::ZeroRotator, FVector(X, Y, Z), FVector(0.036f)));
        }
        PrecipISM->AddInstances(InitXforms, false);
    }

    if ((PrecipQuad || Sphere) && SpindriftISM)
    {
        UStaticMesh* Quad = PrecipQuad ? PrecipQuad : Sphere;
        SpindriftISM->SetStaticMesh(Quad);
        if (UMaterialInterface* SpinMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_AlpineSpindrift.M_AlpineSpindrift")))
        {
            SpindriftISM->SetMaterial(0, SpinMat);
        }
        constexpr int32 NumSpin = 96;
        SpindriftOffsets.Reserve(NumSpin);
        SpindriftPhases.Reserve(NumSpin);
        TArray<FTransform> SX;
        SX.Reserve(NumSpin);
        for (int32 i = 0; i < NumSpin; ++i)
        {
            uint32 h = static_cast<uint32>(i * 747796405u ^ 0x517cc1b7u);
            h ^= h >> 15;
            const float X = ((static_cast<float>(h & 0x3FFu) / 1023.0f) - 0.15f) * 2800.0f;
            const float Y = ((static_cast<float>((h >> 10) & 0x3FFu) / 1023.0f) - 0.5f) * 1400.0f;
            const float Z = -140.0f + static_cast<float>((h >> 20) & 0xFFu) / 255.0f * 130.0f;
            SpindriftOffsets.Add(FVector(X, Y, Z));
            SpindriftPhases.Add(static_cast<float>(h & 0xFFu) * 0.0246f);
            SX.Add(FTransform(FRotator::ZeroRotator, FVector(X, Y, Z), FVector(1.8f, 0.35f, 0.35f)));
        }
        SpindriftISM->AddInstances(SX, false);
    }

    if ((PrecipQuad || Sphere) && BreathISM)
    {
        BreathISM->SetStaticMesh(PrecipQuad ? PrecipQuad : Sphere);
        if (UMaterialInterface* BrMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_RiderBreath.M_RiderBreath")))
        {
            BreathISM->SetMaterial(0, BrMat);
        }
        TArray<FTransform> BX;
        BX.Reserve(6);
        for (int32 i = 0; i < 6; ++i)
        {
            BX.Add(FTransform(FRotator::ZeroRotator, FVector(120.0f, 0.0f, 20.0f), FVector(0.01f)));
        }
        BreathISM->AddInstances(BX, false);
    }

    if (LightningBoltMesh)
    {
        if (UStaticMesh* BoltMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_AlpineLightningBolt.SM_AlpineLightningBolt")))
        {
            LightningBoltMesh->SetStaticMesh(BoltMesh);
        }
        if (UMaterialInterface* BoltMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_AlpineLightning.M_AlpineLightning")))
        {
            LightningBoltMesh->SetMaterial(0, BoltMat);
        }
        LightningBoltMesh->SetVisibility(false);
    }

    if (RainbowArcMesh)
    {
        if (UStaticMesh* ArcMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_AlpineRainbowArc.SM_AlpineRainbowArc")))
        {
            RainbowArcMesh->SetStaticMesh(ArcMesh);
        }
        if (UMaterialInterface* ArcMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_AlpineRainbow.M_AlpineRainbow")))
        {
            RainbowArcMesh->SetMaterial(0, ArcMat);
        }
        RainbowArcMesh->SetVisibility(false);
    }

    AutumnLeafMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_AutumnLeaf.M_AutumnLeaf"));
    SpringPetalMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SpringPetal.M_SpringPetal"));
    SunlitPollenMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SunlitPollen.M_SunlitPollen"));
    if ((PrecipQuad || Sphere) && SeasonalParticleISM)
    {
        SeasonalParticleISM->SetStaticMesh(PrecipQuad ? PrecipQuad : Sphere);
        if (IsValid(AutumnLeafMat)) SeasonalParticleISM->SetMaterial(0, AutumnLeafMat);
        constexpr int32 NumSeas = 72;
        SeasonalOffsets.Reserve(NumSeas);
        SeasonalPhases.Reserve(NumSeas);
        TArray<FTransform> SX;
        SX.Reserve(NumSeas);
        for (int32 i = 0; i < NumSeas; ++i)
        {
            uint32 h = static_cast<uint32>(i * 1597334677u ^ 0x45d9f3bu);
            h ^= h >> 16;
            const float X = ((static_cast<float>(h & 0x3FFu) / 1023.0f) - 0.15f) * 2600.0f;
            const float Y = ((static_cast<float>((h >> 10) & 0x3FFu) / 1023.0f) - 0.5f) * 2200.0f;
            const float Z = ((static_cast<float>((h >> 20) & 0x3FFu) / 1023.0f) - 0.25f) * 900.0f;
            SeasonalOffsets.Add(FVector(X, Y, Z));
            SeasonalPhases.Add(static_cast<float>(h & 0xFFu) * 0.0246f);
            SX.Add(FTransform(FRotator::ZeroRotator, FVector(X, Y, Z), FVector(0.10f)));
        }
        SeasonalParticleISM->AddInstances(SX, false);
    }

    // Phase 4: Hochnebel cloud-sea wisps, Foehn lenticular lenses & summer-night meadow fireflies
    if (PrecipQuad && FogDeckISM)
    {
        FogDeckISM->SetStaticMesh(PrecipQuad);
        if (UMaterialInterface* FogMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_HochnebelCloudBank.M_HochnebelCloudBank")))
        {
            FogDeckISM->SetMaterial(0, FogMat);
        }
        constexpr int32 NumFog = 36;
        FogDeckOffsets.Reserve(NumFog);
        FogDeckScales.Reserve(NumFog);
        TArray<FTransform> FX;
        FX.Reserve(NumFog);
        for (int32 i = 0; i < NumFog; ++i)
        {
            const float Ang = (static_cast<float>(i) / static_cast<float>(NumFog)) * 2.0f * PI + (i % 3) * 0.19f;
            const float DistCm = 16000.0f + static_cast<float>((i * 73) % 100) * 820.0f;
            const float ZOff = -1200.0f + static_cast<float>((i * 41) % 100) * 65.0f;
            const FVector Pos(FMath::Cos(Ang) * DistCm, FMath::Sin(Ang) * DistCm, ZOff);
            const float Sc = 85.0f + static_cast<float>((i * 29) % 70);
            FogDeckOffsets.Add(Pos);
            FogDeckScales.Add(Sc);
            FX.Add(FTransform(FRotator::ZeroRotator, Pos, FVector(Sc, Sc, Sc * 0.34f)));
        }
        FogDeckISM->AddInstances(FX, false);
    }

    if (LenticularISM)
    {
        if (UStaticMesh* LenMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_FoehnLenticular.SM_FoehnLenticular")))
        {
            LenticularISM->SetStaticMesh(LenMesh);
        }
        constexpr int32 NumLen = 10;
        LenticularOffsets.Reserve(NumLen);
        LenticularScales.Reserve(NumLen);
        TArray<FTransform> LX;
        LX.Reserve(NumLen);
        for (int32 i = 0; i < NumLen; ++i)
        {
            const float Ang = (static_cast<float>(i) / static_cast<float>(NumLen)) * 2.0f * PI + 0.25f;
            const float DistCm = 185000.0f + static_cast<float>((i * 37) % 100) * 2400.0f; // 1.85 .. 4.25 km
            const float AltCm = 52000.0f + static_cast<float>((i * 53) % 100) * 680.0f;    // 520 .. 1,200 m above rider
            const FVector Pos(FMath::Cos(Ang) * DistCm, FMath::Sin(Ang) * DistCm, AltCm);
            const FVector Sc(16.0f + (i % 4) * 4.5f, 13.0f + (i % 3) * 3.5f, 9.0f + (i % 3) * 2.5f);
            LenticularOffsets.Add(Pos);
            LenticularScales.Add(Sc);
            LX.Add(FTransform(FRotator(0.0f, FMath::RadiansToDegrees(Ang) + 72.0f, 0.0f), Pos, Sc));
        }
        LenticularISM->AddInstances(LX, false);
    }

    if (PrecipQuad && FireflyISM)
    {
        FireflyISM->SetStaticMesh(PrecipQuad);
        if (UMaterialInterface* FlyMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SummerFirefly.M_SummerFirefly")))
        {
            FireflyISM->SetMaterial(0, FlyMat);
        }
        constexpr int32 NumFlies = 64;
        FireflyOffsets.Reserve(NumFlies);
        FireflyPhases.Reserve(NumFlies);
        TArray<FTransform> FlX;
        FlX.Reserve(NumFlies);
        for (int32 i = 0; i < NumFlies; ++i)
        {
            uint32 h = static_cast<uint32>(i * 2246822519u ^ 0x32664899u);
            h ^= h >> 15;
            const float X = ((static_cast<float>(h & 0x3FFu) / 1023.0f) - 0.15f) * 3800.0f;
            const float Y = ((static_cast<float>((h >> 10) & 0x3FFu) / 1023.0f) - 0.5f) * 3600.0f;
            const float Z = -125.0f + static_cast<float>((h >> 20) & 0xFFu) / 255.0f * 320.0f;
            FireflyOffsets.Add(FVector(X, Y, Z));
            FireflyPhases.Add(static_cast<float>(h & 0xFFu) * 0.0246f);
            FlX.Add(FTransform(FRotator::ZeroRotator, FVector(X, Y, Z), FVector(0.095f)));
        }
        FireflyISM->AddInstances(FlX, false);
    }

    if (PrecipQuad && TreeShedISM)
    {
        TreeShedISM->SetStaticMesh(PrecipQuad);
        if (UMaterialInterface* ShedMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_TireSnowSpray.M_TireSnowSpray")))
        {
            TreeShedISM->SetMaterial(0, ShedMat);
        }
        constexpr int32 NumShed = 24;
        TreeShedOffsets.Reserve(NumShed);
        TreeShedPhases.Reserve(NumShed);
        TArray<FTransform> ShX;
        ShX.Reserve(NumShed);
        for (int32 i = 0; i < NumShed; ++i)
        {
            const float Side = (i % 2 == 0) ? 1.0f : -1.0f;
            const float X = 400.0f + static_cast<float>((i * 89) % 100) * 28.0f;
            const float Y = Side * (620.0f + static_cast<float>((i * 53) % 100) * 18.0f);
            const float Z = 360.0f + static_cast<float>((i * 37) % 100) * 6.5f;
            TreeShedOffsets.Add(FVector(X, Y, Z));
            TreeShedPhases.Add(static_cast<float>(i) * 0.42f);
            ShX.Add(FTransform(FRotator::ZeroRotator, FVector(X, Y, Z), FVector(1.4f)));
        }
        TreeShedISM->AddInstances(ShX, false);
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
                const FAlpenRideRouteData& ActiveRoute = Bridge->GetActiveRoute();
                RouteOriginLat = ActiveRoute.OriginLat;
                RouteOriginLon = ActiveRoute.OriginLon;
                RouteOriginElevationM = ActiveRoute.OriginElevationM;
            }
            ApplyWeather(Bridge->GetLatestWeather());
        }
    }
}

void AAlpenRideWeatherController::ApplyCurrentWeather()
{
    ApplyWeather(CachedWeather);
}

void AAlpenRideWeatherController::InitGwrStreaming(ACesium3DTileset* BuildingsTileset)
{
    if (!BuildingsTileset) return;
    constexpr int32 TexSize = 1024;
    if (!GwrRuntimeTex)
    {
        GwrRuntimeTex = UTexture2D::CreateTransient(TexSize, TexSize, PF_R8G8B8A8, TEXT("GwrRuntimeAttrTex"));
        if (GwrRuntimeTex)
        {
            GwrRuntimeTex->SRGB = false;
            GwrRuntimeTex->Filter = TF_Nearest;
            GwrRuntimeTex->AddressX = TA_Clamp;
            GwrRuntimeTex->AddressY = TA_Clamp;
            GwrRuntimeTex->NeverStream = true;
            if (FTexturePlatformData* PlatformData = GwrRuntimeTex->GetPlatformData())
            {
                if (PlatformData->Mips.Num() > 0)
                {
                    FTexture2DMipMap& Mip = PlatformData->Mips[0];
                    if (void* Data = Mip.BulkData.Lock(LOCK_READ_WRITE))
                    {
                        FMemory::Memzero(Data, TexSize * TexSize * 4);
                    }
                    Mip.BulkData.Unlock();
                }
            }
            GwrRuntimeTex->UpdateResource();
        }
    }

    if (!BuildingLifecycleReceiver)
    {
        BuildingLifecycleReceiver = NewObject<UAlpenRideBuildingLifecycleReceiver>(this, TEXT("SwissBuildingFacadeAnalyzer"));
    }
    if (BuildingLifecycleReceiver)
    {
        BuildingLifecycleReceiver->GwrRuntimeTex = GwrRuntimeTex;
        BuildingsTileset->SetLifecycleEventReceiver(BuildingLifecycleReceiver);
        UE_LOG(LogTemp, Log, TEXT("[AlpenFacade] Attached geometry-baked Swiss building facade analyzer lifecycle receiver to swissBUILDINGS3D!"));
    }

    if (UMaterialInterface* BaseMat = BuildingsTileset->GetMaterial())
    {
        GwrBuildingsMID = UMaterialInstanceDynamic::Create(BaseMat, BuildingsTileset);
        if (GwrBuildingsMID && GwrRuntimeTex)
        {
            GwrBuildingsMID->SetTextureParameterValue(TEXT("GwrAttrTex"), GwrRuntimeTex);
            BuildingsTileset->SetMaterial(GwrBuildingsMID);
            UE_LOG(LogTemp, Log, TEXT("[AlpenGWR] Bound live nationwide GwrAttrTex (1024x1024 PF_R8G8B8A8) to swissBUILDINGS3D!"));
        }
    }
    BuildingsTileset->RefreshTileset();

    bHasGwrTile = false;
    LastGwrFetchLat = 999.0;
    LastGwrFetchLon = 999.0;
}

void AAlpenRideWeatherController::MaybeFetchGwrTile(double Lat, double Lon)
{
    if (!GwrRuntimeTex || bGwrFetchInFlight) return;
    if (Lat < 45.7 || Lat > 47.9 || Lon < 5.8 || Lon > 10.6) return;

    if (bHasGwrTile)
    {
        const double DLatM = (Lat - LastGwrFetchLat) * 111320.0;
        const double DLonM = (Lon - LastGwrFetchLon) * 111320.0 * FMath::Max(0.2, FMath::Cos(FMath::DegreesToRadians(Lat)));
        if (DLatM * DLatM + DLonM * DLonM < 550.0 * 550.0) return;
    }

    bGwrFetchInFlight = true;
    LastGwrFetchLat = Lat;
    LastGwrFetchLon = Lon;
    const uint32 ReqGen = ++GwrRequestGen;
    const double RefEle = RiderElevationM;

    const FString Url = FString::Printf(
        TEXT("%s/api/gwr/tile?lat=%.6f&lon=%.6f&halfM=1280&size=1024"),
        *AlpenRideMath::GetApiBaseUrl(), Lat, Lon);

    TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Req = FHttpModule::Get().CreateRequest();
    Req->SetURL(Url);
    Req->SetVerb(TEXT("GET"));
    Req->SetTimeout(12.0f);

    TWeakObjectPtr<AAlpenRideWeatherController> WeakSelf(this);
    Req->OnProcessRequestComplete().BindLambda(
        [WeakSelf, ReqGen, RefEle](FHttpRequestPtr, FHttpResponsePtr Resp, bool bOk)
        {
            const bool bValid = bOk && Resp.IsValid() && Resp->GetResponseCode() == 200;
            TArray<uint8> Bytes;
            double MinLat = 0, MaxLat = 0, MinLon = 0, MaxLon = 0;
            int32 Size = 0, Count = 0;
            if (bValid)
            {
                MinLat = FCString::Atod(*Resp->GetHeader(TEXT("X-Gwr-MinLat")));
                MaxLat = FCString::Atod(*Resp->GetHeader(TEXT("X-Gwr-MaxLat")));
                MinLon = FCString::Atod(*Resp->GetHeader(TEXT("X-Gwr-MinLon")));
                MaxLon = FCString::Atod(*Resp->GetHeader(TEXT("X-Gwr-MaxLon")));
                Size = FCString::Atoi(*Resp->GetHeader(TEXT("X-Gwr-Size")));
                Count = FCString::Atoi(*Resp->GetHeader(TEXT("X-Gwr-Count")));
                Bytes = Resp->GetContent();
            }

            AsyncTask(ENamedThreads::GameThread,
                [WeakSelf, ReqGen, RefEle, bValid, MinLat, MaxLat, MinLon, MaxLon, Size, Count, Data = MoveTemp(Bytes)]() mutable
                {
                    AAlpenRideWeatherController* Self = WeakSelf.Get();
                    if (!Self || Self->GwrRequestGen != ReqGen) return;
                    Self->bGwrFetchInFlight = false;

                    if (!bValid || !Self->GwrRuntimeTex || Size != 1024 || Data.Num() != 1024 * 1024 * 4)
                    {
                        return;
                    }
                    if (FTexturePlatformData* PlatformData = Self->GwrRuntimeTex->GetPlatformData())
                    {
                        if (PlatformData->Mips.Num() > 0)
                        {
                            FTexture2DMipMap& Mip = PlatformData->Mips[0];
                            if (void* Dest = Mip.BulkData.Lock(LOCK_READ_WRITE))
                            {
                                FMemory::Memcpy(Dest, Data.GetData(), Data.Num());
                            }
                            Mip.BulkData.Unlock();
                            Self->GwrRuntimeTex->UpdateResource();
                        }
                    }

                    Self->GwrMinLat = MinLat;
                    Self->GwrMaxLat = MaxLat;
                    Self->GwrMinLon = MinLon;
                    Self->GwrMaxLon = MaxLon;
                    Self->GwrRefEleM = RefEle;
                    Self->bHasGwrTile = true;
                    Self->UpdateGwrMapMPC(true);
                    UE_LOG(LogTemp, Log, TEXT("[AlpenGWR] Streamed live GWR tile (%.5f,%.5f..%.5f,%.5f): %d real Swiss buildings"),
                        MinLat, MinLon, MaxLat, MaxLon, Count);
                });
        });
    Req->ProcessRequest();
}

void AAlpenRideWeatherController::HandleRouteLoaded(const FAlpenRideRouteData& Route)
{
    RouteOriginLat = Route.OriginLat;
    RouteOriginLon = Route.OriginLon;
    RouteOriginElevationM = Route.OriginElevationM;
    RiderElevationM = Route.OriginElevationM;
    bHasGwrTile = false;
    LastGwrFetchLat = 999.0;
    LastGwrFetchLon = 999.0;
    ApplyWeather(CachedWeather);
    MaybeFetchGwrTile(Route.OriginLat, Route.OriginLon);
}

void AAlpenRideWeatherController::ComputeAlpineSolarAngles(
    float LocalHour,
    bool bUseLiveDate,
    float& OutElevDeg,
    float& OutAzimDeg) const
{
    // Geographic NOAA solar position from active route lat/lon:
    // Apr 22 for spring, Jul 15 for summer, Oct 18 for autumn, Mar 15 for march_thaw, Jan 20 for deep winter, live calendar when live.
    const FDateTime Now = FDateTime::Now();
    const bool bIsThaw = (CachedWeather.Preset == TEXT("march_thaw"));
    const bool bIsDeepWinter = !bUseLiveDate && AlpenRideIsWinterPreset(CachedWeather.Preset) && !bIsThaw;
    const bool bIsSpring = !bUseLiveDate && (CachedWeather.Preset == TEXT("spring_blossom") || CachedWeather.SeasonPhase == TEXT("spring"));
    const bool bIsAutumn = !bUseLiveDate && (CachedWeather.Preset == TEXT("golden_autumn") || CachedWeather.SeasonPhase == TEXT("autumn"));
    const int32 DayOfYear = bUseLiveDate
        ? FMath::Clamp(Now.GetDayOfYear(), 1, 365)
        : (bIsThaw ? 74 : (bIsDeepWinter ? 20 : (bIsSpring ? 112 : (bIsAutumn ? 291 : 196))));
    const int32 Month = bUseLiveDate
        ? Now.GetMonth()
        : (bIsThaw ? 3 : (bIsDeepWinter ? 1 : (bIsSpring ? 4 : (bIsAutumn ? 10 : 7))));
    const float UtcOffsetHours = (Month >= 4 && Month <= 10) ? 2.0f : 1.0f; // CEST / CET approximation for Switzerland

    const double B = (2.0 * PI * (static_cast<double>(DayOfYear) - 81.0)) / 365.0;
    const double EotMin = 9.87 * FMath::Sin(2.0 * B) - 7.53 * FMath::Cos(B) - 1.5 * FMath::Sin(B);
    const double DeclRad = FMath::DegreesToRadians(23.44 * FMath::Sin(B));
    const double LatRad = FMath::DegreesToRadians(FMath::Clamp(RouteOriginLat, -85.0, 85.0));

    const double LstmDeg = 15.0 * static_cast<double>(UtcOffsetHours);
    const double TcMin = 4.0 * (RouteOriginLon - LstmDeg) + EotMin;
    const double SolarTimeHours = static_cast<double>(LocalHour) + TcMin / 60.0;
    const double HraRad = FMath::DegreesToRadians(15.0 * (SolarTimeHours - 12.0));

    const double SinElev = FMath::Clamp(
        FMath::Sin(LatRad) * FMath::Sin(DeclRad) + FMath::Cos(LatRad) * FMath::Cos(DeclRad) * FMath::Cos(HraRad),
        -1.0,
        1.0);
    const double ElevRad = FMath::Asin(SinElev);
    const double CosElev = FMath::Max(0.001, FMath::Cos(ElevRad));
    const double CosAz = FMath::Clamp(
        (FMath::Sin(DeclRad) - FMath::Sin(LatRad) * SinElev) / (FMath::Cos(LatRad) * CosElev),
        -1.0,
        1.0);
    double AzimDeg = FMath::RadiansToDegrees(FMath::Acos(CosAz));
    if (HraRad > 0.0)
    {
        AzimDeg = 360.0 - AzimDeg;
    }

    OutElevDeg = static_cast<float>(FMath::RadiansToDegrees(ElevRad));
    OutAzimDeg = static_cast<float>(AzimDeg);
}

void AAlpenRideWeatherController::HandlePoseUpdated(const FAlpenRideRiderPose& Pose)
{
    const double PrevEleM = RiderElevationM;
    RiderElevationM = Pose.ElevationM;
    RiderPowerW = FMath::Max(0.0f, Pose.PowerW);
    RiderSpeedMs = FMath::Max(0.0f, Pose.SpeedMs);
    MaybeFetchGwrTile(Pose.Latitude, Pose.Longitude);
    // Re-evaluate snowline / rain-vs-snow transition when climbing or descending significantly
    if (FMath::Abs(RiderElevationM - PrevEleM) > 25.0)
    {
        const bool bIsWinterPreset = AlpenRideIsWinterPreset(CachedWeather.Preset);
        const bool bNextSnow = (CachedWeather.Preset == TEXT("high_pass_snow")
            || CachedWeather.Preset == TEXT("winter_blizzard")
            || CachedWeather.Preset == TEXT("winter_alpenglow"))
            || (!bIsWinterPreset && RiderElevationM >= CachedWeather.FreezingLevelM - 150.0);
        if (bNextSnow != bPrecipIsSnow)
        {
            bPrecipIsSnow = bNextSnow;
            if (PrecipISM)
            {
                if (bPrecipIsSnow && SnowflakeMat) PrecipISM->SetMaterial(0, SnowflakeMat);
                else if (!bPrecipIsSnow && RainStreakMat) PrecipISM->SetMaterial(0, RainStreakMat);
            }
        }
        UpdateWeatherMPC();
    }
    if (!HeightFog) return;
    UWorld* World = GetWorld();
    if (!World) return;
    if (APlayerController* PC = World->GetFirstPlayerController())
    {
        if (APawn* Pawn = PC->GetPawn())
        {
            const double RiderZ = Pawn->GetActorLocation().Z;
            double ActiveOriginEleM = RouteOriginElevationM;
            if (ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(World))
            {
                ActiveOriginEleM = Georef->GetOriginHeight();
            }
            const bool bIsFog = (CachedWeather.Preset == TEXT("valley_fog"));
            const float FogFrac = FMath::Clamp(CachedWeather.FogDensity, 0.0f, 1.0f);
            const double FogTopWorldZ = (static_cast<double>(CachedWeather.FogTopElevationM) - ActiveOriginEleM) * 100.0;
            const bool bValleyInversion = bIsFog || (FogFrac > 0.15f && CachedWeather.FogTopElevationM > 100.0f);
            const double DesiredFogZ = bValleyInversion ? FMath::Min(RiderZ - 250.0, FogTopWorldZ) : (RiderZ - 250.0);
            if (FMath::Abs(DesiredFogZ - LastFogAnchorZ) > 1200.0)
            {
                LastFogAnchorZ = DesiredFogZ;
                HeightFog->SetActorLocation(FVector(0.0, 0.0, LastFogAnchorZ));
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

    const bool bIsWinterPreset = AlpenRideIsWinterPreset(CachedWeather.Preset);
    const bool bIsBluebird = (CachedWeather.Preset == TEXT("winter_bluebird"));
    const bool bIsBlizzard = (CachedWeather.Preset == TEXT("winter_blizzard"));
    const bool bIsThaw = (CachedWeather.Preset == TEXT("march_thaw"));
    const bool bIsAlpenglow = (CachedWeather.Preset == TEXT("winter_alpenglow"));
    const bool bIsSnowPreset = (CachedWeather.Preset == TEXT("high_pass_snow"));
    const bool bIsLive = (CachedWeather.Preset == TEXT("live"));
    const bool bIsStorm = (CachedWeather.Preset == TEXT("thunderstorm"));
    const bool bIsFog = (CachedWeather.Preset == TEXT("valley_fog"));

    // Compute world-space Z (cm relative to CesiumGeoreference origin) for the live Freezing Level (Nullgradgrenze)!
    double EffectiveFreezeM = (CachedWeather.FreezingLevelM > 100.0f) ? CachedWeather.FreezingLevelM : 2600.0;
    if (bIsWinterPreset)
    {
        EffectiveFreezeM = FMath::Min(EffectiveFreezeM, RiderElevationM - (bIsThaw ? 45.0 : 150.0));
    }

    const float Hour = FMath::Clamp(CachedWeather.TimeOfDayHours, 0.0f, 24.0f);
    float ElevDeg = 0.0f;
    float AzimDeg = 180.0f;
    ComputeAlpineSolarAngles(Hour, bIsLive, ElevDeg, AzimDeg);
    const float Daylight = FMath::Clamp((ElevDeg + 6.0f) / 18.0f, 0.0f, 1.0f);
    const float NightGlow = (CachedWeather.Preset == TEXT("alpine_night")) ? 1.0f : FMath::Clamp(1.0f - Daylight * 1.35f, 0.0f, 1.0f);

    double ActiveOriginEleM = RouteOriginElevationM;
    if (ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(World))
    {
        ActiveOriginEleM = Georef->GetOriginHeight();
    }
    const float SnowLineZCm = static_cast<float>((EffectiveFreezeM - ActiveOriginEleM) * 100.0);
    const float SnowDepthM = (bIsWinterPreset && CachedWeather.SnowDepthM < 0.05f)
        ? AlpenRideDefaultWinterSnowDepthM(CachedWeather.Preset)
        : FMath::Clamp(CachedWeather.SnowDepthM, 0.0f, 5.0f);
    const float SnowAmount = (bIsWinterPreset || (bIsLive && (EffectiveFreezeM < 2200.0 || SnowDepthM > 0.05f))) ? 1.0f : 0.85f;
    const float Wetness = bIsStorm ? 0.92f : (bIsThaw ? FMath::Max(0.74f, FMath::Clamp(CachedWeather.Wetness, 0.0f, 1.0f)) : FMath::Clamp(CachedWeather.Wetness, 0.0f, 1.0f));

    Inst->SetVectorParameterValue(TEXT("SnowParams"), FLinearColor(SnowLineZCm, SnowAmount, Wetness, NightGlow));

    // Phase 0: Continuous physical snowpack, road clear state, winter FX & sun direction vector for aspect melt
    float RoadPlowStateIdx = 0.0f;
    if (CachedWeather.RoadClearState == TEXT("damp_salt")) RoadPlowStateIdx = 1.0f;
    else if (CachedWeather.RoadClearState == TEXT("slush")) RoadPlowStateIdx = 2.0f;
    else if (CachedWeather.RoadClearState == TEXT("packed_snow")) RoadPlowStateIdx = 3.0f;
    else if (CachedWeather.RoadClearState == TEXT("black_ice")) RoadPlowStateIdx = 4.0f;
    else if (bIsBlizzard || bIsBluebird) RoadPlowStateIdx = 3.0f;
    else if (bIsSnowPreset || bIsThaw) RoadPlowStateIdx = 2.0f;
    else if (bIsAlpenglow) RoadPlowStateIdx = 1.0f;

    const float SlushWetness = (RoadPlowStateIdx == 2.0f)
        ? FMath::Max(0.62f, Wetness)
        : ((RoadPlowStateIdx == 1.0f || RoadPlowStateIdx == 4.0f) ? FMath::Max(0.32f, Wetness * 0.85f) : (SnowDepthM > 0.05f ? Wetness * 0.45f : 0.0f));
    const float SnowAgeFactor = bIsThaw
        ? FMath::Max(0.58f, FMath::Clamp((CachedWeather.SnowAgeHours - 2.0f) / 120.0f, 0.0f, 1.0f))
        : FMath::Clamp((CachedWeather.SnowAgeHours - 2.0f) / 120.0f, 0.0f, 1.0f);
    Inst->SetVectorParameterValue(TEXT("WinterParams"), FLinearColor(SnowDepthM, SlushWetness, SnowAgeFactor, RoadPlowStateIdx));

    // Drive live wind waves on grass/trees/water + dynamic Volumetric Alpine Cloud coverage!
    const float WindSpd = FMath::Clamp(CachedWeather.WindSpeedMs, 0.0f, 25.0f);
    const float WindDirRad = FMath::DegreesToRadians(CachedWeather.WindFromDeg);
    const float TempC = (bIsWinterPreset && !bIsThaw) ? FMath::Min(CachedWeather.TemperatureC, -1.5f) : CachedWeather.TemperatureC;
    const float SpindriftIntensity = (SnowDepthM > 0.08f)
        ? FMath::Clamp((WindSpd - 2.2f) / 10.5f, 0.0f, 1.0f) * (bIsBlizzard ? 1.0f : FMath::Lerp(1.0f, 0.35f, SnowAgeFactor))
        : 0.0f;
    const float LakeIceFrac = (bIsWinterPreset && CachedWeather.LakeIceFraction < 0.01f)
        ? (bIsBlizzard ? 0.80f : (bIsBluebird ? 0.72f : (bIsAlpenglow ? 0.58f : (bIsThaw ? 0.18f : 0.45f))))
        : FMath::Clamp(CachedWeather.LakeIceFraction, 0.0f, 1.0f);
    const float BreathIntensity = FMath::Clamp((6.0f - TempC) / 18.0f, 0.0f, 1.0f);
    const float RimeFrostAmount = (TempC <= 0.0f && (CachedWeather.HumidityPct >= 75.0f || bIsBlizzard || bIsSnowPreset || bIsAlpenglow || CachedWeather.SnowfallCmH > 0.1f))
        ? FMath::Clamp((-TempC / 8.0f) * 0.65f + (CachedWeather.SnowfallCmH > 0.1f ? 0.35f : 0.0f), 0.0f, 1.0f)
        : 0.0f;
    Inst->SetVectorParameterValue(TEXT("WinterFXParams"), FLinearColor(SpindriftIntensity, LakeIceFrac, BreathIntensity, RimeFrostAmount));

    FVector ToSunDir(0.0f, -0.78f, 0.62f);
    if (SunLight)
    {
        ToSunDir = -SunLight->GetActorForwardVector().GetSafeNormal();
    }
    Inst->SetVectorParameterValue(TEXT("WinterSunDir"), FLinearColor(ToSunDir.X, ToSunDir.Y, ToSunDir.Z, Daylight));

    float CloudCover = FMath::Clamp(CachedWeather.CloudCover, 0.0f, 1.0f);
    if (bIsStorm) CloudCover = FMath::Max(CloudCover, 0.92f);
    else if (bIsBlizzard) CloudCover = FMath::Max(CloudCover, 0.98f);
    else if (bIsFog) CloudCover = FMath::Max(CloudCover, 0.72f);
    else if (bIsSnowPreset) CloudCover = FMath::Max(CloudCover, 0.82f);
    else if (bIsBluebird) CloudCover = FMath::Min(CloudCover, 0.12f);

    Inst->SetVectorParameterValue(TEXT("WindCloudParams"), FLinearColor(WindSpd, WindDirRad, CloudCover, ElevDeg));
    double RoadZCm = LastRoadZCm;
    if (APlayerController* PC = World->GetFirstPlayerController())
    {
        if (APawn* Pawn = PC->GetPawn())
        {
            RoadZCm = Pawn->GetActorLocation().Z - 165.0;
            LastRoadZCm = RoadZCm;
        }
    }
    Inst->SetVectorParameterValue(TEXT("RegionParams"), FLinearColor(static_cast<float>(ActiveOriginEleM), static_cast<float>(RiderElevationM), static_cast<float>(RoadZCm), 0.0f));
    // Seasonal & Non-Winter Phase 0 MPC parameters
    const float SpringBlend = (!bIsWinterPreset && (CachedWeather.Preset == TEXT("spring_blossom") || CachedWeather.SeasonPhase == TEXT("spring"))) ? 1.0f : 0.0f;
    const float AutumnBlend = (!bIsWinterPreset && (CachedWeather.Preset == TEXT("golden_autumn") || CachedWeather.Preset == TEXT("autumn") || CachedWeather.SeasonPhase == TEXT("autumn"))) ? 1.0f : 0.0f;
    const float DewMorning = (!bIsWinterPreset && (CachedWeather.Preset == TEXT("alpine_morning") || CachedWeather.Preset == TEXT("spring_blossom") || (Hour >= 5.5f && Hour <= 9.5f && CachedWeather.HumidityPct >= 55.0f)))
        ? 0.85f
        : 0.0f;
    const float RainbowStrength = (!bIsWinterPreset && (CachedWeather.Preset == TEXT("after_storm_rainbow") || CachedWeather.RainbowIntensity > 0.05f))
        ? FMath::Max(CachedWeather.Preset == TEXT("after_storm_rainbow") ? 0.92f : 0.0f, FMath::Clamp(CachedWeather.RainbowIntensity, 0.0f, 1.0f))
        : 0.0f;
    const bool bRainingNow = !bIsWinterPreset && (bIsStorm || (CachedWeather.PrecipitationMmH > 0.25f && RiderElevationM < EffectiveFreezeM - 100.0));
    const float RainRippleRate = bRainingNow
        ? FMath::Clamp(bIsStorm ? 0.95f : (CachedWeather.PrecipitationMmH / 8.0f), 0.15f, 1.0f)
        : 0.0f;
    const float HeatShimmer = (!bIsWinterPreset && CachedWeather.TemperatureC >= 20.0f && Daylight > 0.5f)
        ? FMath::Clamp((CachedWeather.TemperatureC - 19.0f) / 14.0f, 0.0f, 1.0f)
        : 0.0f;

    Inst->SetVectorParameterValue(TEXT("SeasonParams"), FLinearColor(AutumnBlend, AutumnBlend, 0.0f, 1.0f - AutumnBlend * 0.65f));
    Inst->SetVectorParameterValue(TEXT("NonWinterParams"), FLinearColor(SpringBlend, AutumnBlend, DewMorning, RainbowStrength));
    Inst->SetVectorParameterValue(TEXT("StormFXParams"), FLinearColor(LightningFlashStrength, RainRippleRate, HeatShimmer, 0.72f));
    UpdateGwrMapMPC(true);
}

void AAlpenRideWeatherController::UpdateGwrMapMPC(bool bForce)
{
    UWorld* World = GetWorld();
    if (!World || !WeatherMPC) return;
    ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(World);
    if (!Georef) return;

    const double OrigLat = Georef->GetOriginLatitude();
    const double OrigLon = Georef->GetOriginLongitude();
    const double OrigEle = Georef->GetOriginHeight();
    double CurRoadZCm = LastRoadZCm;
    if (APlayerController* PC = World->GetFirstPlayerController())
    {
        if (APawn* Pawn = PC->GetPawn())
        {
            CurRoadZCm = Pawn->GetActorLocation().Z - 165.0;
        }
    }
    if (!bForce &&
        FMath::Abs(OrigLat - LastGwrOriginLat) < 1e-6 &&
        FMath::Abs(OrigLon - LastGwrOriginLon) < 1e-6 &&
        FMath::Abs(OrigEle - LastGwrOriginEle) < 0.5 &&
        FMath::Abs(CurRoadZCm - LastRoadZCm) < 60.0)
    {
        return;
    }

    UMaterialParameterCollectionInstance* Inst = World->GetParameterCollectionInstance(WeatherMPC);
    if (!Inst) return;

    LastGwrOriginLat = OrigLat;
    LastGwrOriginLon = OrigLon;
    LastGwrOriginEle = OrigEle;
    LastRoadZCm = CurRoadZCm;
    Inst->SetVectorParameterValue(TEXT("RegionParams"), FLinearColor(static_cast<float>(OrigEle), static_cast<float>(RiderElevationM), static_cast<float>(CurRoadZCm), 0.0f));

    // Live nationwide GWR tile bounds (falls back cleanly to procedural archetypes when bHasGwrTile=false!)
    if (!bHasGwrTile)
    {
        Inst->SetVectorParameterValue(TEXT("GwrBasisU"), FLinearColor(0.0f, 0.0f, 0.0f, 0.0f));
        Inst->SetVectorParameterValue(TEXT("GwrBasisV"), FLinearColor(0.0f, 0.0f, 0.0f, 0.0f));
        return;
    }

    const FVector SW = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(FVector(GwrMinLon, GwrMinLat, GwrRefEleM));
    const FVector SE = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(FVector(GwrMaxLon, GwrMinLat, GwrRefEleM));
    const FVector NW = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(FVector(GwrMinLon, GwrMaxLat, GwrRefEleM));

    const FVector2D AxisU(SE.X - SW.X, SE.Y - SW.Y);
    const FVector2D AxisV(NW.X - SW.X, NW.Y - SW.Y);
    const double LenU2 = FMath::Max(1.0, AxisU.SizeSquared());
    const double LenV2 = FMath::Max(1.0, AxisV.SizeSquared());

    Inst->SetVectorParameterValue(
        TEXT("GwrBasisU"),
        FLinearColor(static_cast<float>(SW.X), static_cast<float>(SW.Y),
            static_cast<float>(AxisU.X / LenU2), static_cast<float>(AxisU.Y / LenU2)));
    Inst->SetVectorParameterValue(
        TEXT("GwrBasisV"),
        FLinearColor(static_cast<float>(AxisV.X / LenV2), static_cast<float>(AxisV.Y / LenV2),
            1.0f, 0.0f));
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
    UpdateGwrMapMPC(false);
    // Deferred deterministic SkyLight cubemap recapture AFTER NightSkyDome/Sun/Atmosphere render state updates!
    if (PendingSkyRecaptureFrames > 0)
    {
        --PendingSkyRecaptureFrames;
        if (PendingSkyRecaptureFrames == 0 && SkyLight && SkyLight->GetLightComponent())
        {
            SkyLight->GetLightComponent()->RecaptureSky();
        }
    }
    // Keep starfield dome, moon, rainbow, lightning, seasonal particles, sky decks, fireflies & precipitation centered around cyclist!
    if (bNightStarsVisible || bPrecipActive || bWinterFxActive || bRainbowVisible || bLightningActive || SeasonalParticleMode > 0
        || bFogDeckActive || bLenticularActive || bFirefliesActive)
    {
        SetActorLocation(CamPos);
    }

    SkyFxTimeSec += DeltaTime;
    if (bFogDeckActive && FogDeckISM && FogDeckOffsets.Num() > 0)
    {
        const float CamYaw = PC->GetControlRotation().Yaw;
        const float DeckDeltaCm = bFogDeckIsMorningMist
            ? -220.0f
            : FMath::Clamp(static_cast<float>((CachedWeather.FogTopElevationM - RiderElevationM) * 100.0), -18000.0f, 18000.0f);
        TArray<FTransform> FX;
        FX.SetNumUninitialized(FogDeckOffsets.Num());
        for (int32 i = 0; i < FogDeckOffsets.Num(); ++i)
        {
            const FVector& Base = FogDeckOffsets[i];
            const float DriftX = FMath::Sin(SkyFxTimeSec * 0.06f + i * 0.7f) * 1600.0f;
            const float DriftY = FMath::Cos(SkyFxTimeSec * 0.05f + i * 0.9f) * 1600.0f;
            const float Z = DeckDeltaCm + (bFogDeckIsMorningMist ? (Base.Z * 0.14f) : (Base.Z * 0.45f));
            const float Sc = FogDeckScales[i] * (bFogDeckIsMorningMist ? 0.55f : 1.0f);
            FX[i] = FTransform(FRotator(0.0f, CamYaw + 90.0f, 0.0f), FVector(Base.X + DriftX, Base.Y + DriftY, Z), FVector(Sc, Sc, Sc * 0.34f));
        }
        FogDeckISM->BatchUpdateInstancesTransforms(0, FX, false, true, true);
    }

    if (bLenticularActive && LenticularISM && LenticularOffsets.Num() > 0)
    {
        const float WindRad = FMath::DegreesToRadians(CachedWeather.WindFromDeg);
        const float DriftYaw = FMath::RadiansToDegrees(WindRad) + 90.0f;
        TArray<FTransform> LX;
        LX.SetNumUninitialized(LenticularOffsets.Num());
        for (int32 i = 0; i < LenticularOffsets.Num(); ++i)
        {
            const FVector& Base = LenticularOffsets[i];
            const float Sway = FMath::Sin(SkyFxTimeSec * 0.035f + i * 1.1f) * 4200.0f;
            LX[i] = FTransform(FRotator(0.0f, DriftYaw + (i % 3) * 14.0f, 0.0f), Base + FVector(Sway, -Sway * 0.4f, 0.0f), LenticularScales[i]);
        }
        LenticularISM->BatchUpdateInstancesTransforms(0, LX, false, true, true);
    }

    if (bFirefliesActive && FireflyISM && FireflyOffsets.Num() > 0)
    {
        const float CamYaw = PC->GetControlRotation().Yaw;
        const FRotator FaceRot(0.0f, CamYaw + 90.0f, 0.0f);
        TArray<FTransform> FlX;
        FlX.SetNumUninitialized(FireflyOffsets.Num());
        for (int32 i = 0; i < FireflyOffsets.Num(); ++i)
        {
            const FVector& Base = FireflyOffsets[i];
            const float Ph = FireflyPhases[i];
            const FVector Hover(
                FMath::Sin(SkyFxTimeSec * 0.72f + Ph) * 165.0f,
                FMath::Cos(SkyFxTimeSec * 0.61f + Ph * 1.3f) * 165.0f,
                FMath::Sin(SkyFxTimeSec * 1.15f + Ph * 1.7f) * 58.0f);
            const float Sc = 0.080f + (i % 4) * 0.018f;
            FlX[i] = FTransform(FaceRot, Base + Hover, FVector(Sc));
        }
        FireflyISM->BatchUpdateInstancesTransforms(0, FlX, false, true, true);
    }

    if (SeasonalParticleMode > 0 && SeasonalParticleISM && SeasonalOffsets.Num() > 0)
    {
        SeasonalTimeSec += DeltaTime;
        const float WindSpd = FMath::Max(1.6f, FMath::Clamp(CachedWeather.WindSpeedMs, 0.0f, 22.0f));
        const float WindRad = FMath::DegreesToRadians(CachedWeather.WindFromDeg);
        const FVector WindDir(-FMath::Sin(WindRad), FMath::Cos(WindRad), 0.0f);
        const bool bIsPollen = (SeasonalParticleMode == 3);
        const bool bIsLeaf = (SeasonalParticleMode == 2);
        const float FallRate = bIsPollen ? 8.0f : (bIsLeaf ? 74.0f : 42.0f);
        const float DriftMul = bIsPollen ? 22.0f : (bIsLeaf ? 76.0f : 52.0f);

        TArray<FTransform> SX;
        SX.SetNumUninitialized(SeasonalOffsets.Num());
        for (int32 i = 0; i < SeasonalOffsets.Num(); ++i)
        {
            FVector& P = SeasonalOffsets[i];
            const float Ph = SeasonalPhases[i];
            P.X += (WindDir.X * WindSpd * DriftMul + FMath::Sin(SeasonalTimeSec * 1.4f + Ph) * 48.0f) * DeltaTime;
            P.Y += (WindDir.Y * WindSpd * DriftMul + FMath::Cos(SeasonalTimeSec * 1.2f + Ph * 1.3f) * 48.0f) * DeltaTime;
            P.Z += (bIsPollen ? FMath::Sin(SeasonalTimeSec * 0.9f + Ph) * 18.0f : -FallRate * (0.75f + (i % 5) * 0.12f)) * DeltaTime;
            if (P.Z < -220.0f) P.Z += 900.0f; else if (P.Z > 680.0f) P.Z -= 900.0f;
            if (P.X > 2000.0f) P.X -= 2600.0f; else if (P.X < -600.0f) P.X += 2600.0f;
            if (P.Y > 1100.0f) P.Y -= 2200.0f; else if (P.Y < -1100.0f) P.Y += 2200.0f;

            const FRotator Rot = bIsPollen
                ? FRotator::ZeroRotator
                : FRotator(SeasonalTimeSec * 75.0f + Ph * 80.0f, SeasonalTimeSec * 95.0f + Ph * 60.0f, FMath::Sin(SeasonalTimeSec * 2.4f + Ph) * 45.0f);
            const float Sc = bIsPollen ? (0.045f + (i % 4) * 0.014f) : (bIsLeaf ? (0.11f + (i % 4) * 0.03f) : (0.07f + (i % 3) * 0.02f));
            SX[i] = FTransform(Rot, P, FVector(Sc));
        }
        SeasonalParticleISM->BatchUpdateInstancesTransforms(0, SX, false, true, true);
    }

    // Phase 0 Non-Winter: Real-time 3D Alpine thunderstorm lightning bolt + sheet sky flash
    if (bLightningActive)
    {
        LightningAgeSec += DeltaTime;
        LightningCooldownSec -= DeltaTime;
        if (LightningCooldownSec <= 0.0f)
        {
            LightningAgeSec = 0.0f;
            LightningSeed = LightningSeed * 1664525u + 1013904223u;
            const float R1 = static_cast<float>((LightningSeed >> 8) & 0xFFFFu) / 65535.0f;
            LightningSeed = LightningSeed * 1664525u + 1013904223u;
            const float R2 = static_cast<float>((LightningSeed >> 8) & 0xFFFFu) / 65535.0f;
            const float Rate = FMath::Max(0.35f, CachedWeather.Preset == TEXT("thunderstorm") ? 0.85f : CachedWeather.LightningRate);
            LightningCooldownSec = (3.4f + R1 * 4.4f) / Rate;

            if (LightningBoltMesh)
            {
                const float CamYaw = PC->GetControlRotation().Yaw;
                const float OffsetYaw = (R2 - 0.5f) * 44.0f;
                const float StrikeYawRad = FMath::DegreesToRadians(CamYaw + OffsetYaw);
                const float DistCm = 68000.0f + R1 * 58000.0f; // 680 .. 1,260 m ahead so bolt pierces storm fog cleanly!
                const FVector BoltRel(FMath::Cos(StrikeYawRad) * DistCm, FMath::Sin(StrikeYawRad) * DistCm, -14000.0f);
                LightningBoltMesh->SetRelativeLocation(BoltRel);
                LightningBoltMesh->SetRelativeRotation(FRotator(0.0f, CamYaw + OffsetYaw + 90.0f + R1 * 35.0f, (R2 - 0.5f) * 8.0f));
                const float ScaleXZ = 0.60f + R1 * 0.35f;
                LightningBoltMesh->SetRelativeScale3D(FVector(ScaleXZ, ScaleXZ, 0.78f + R2 * 0.25f));
                LightningBoltMesh->SetVisibility(true);
                UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Lightning strike @ %.0fm (yawOff=%.1fdeg)"), DistCm * 0.01f, OffsetYaw);
            }
        }

        // Authentic double-stroke Alpine lightning flicker envelope (stroke 1 -> brief dark -> bright restrike -> decay)
        float Flash = 0.0f;
        if (LightningAgeSec < 0.075f)
        {
            Flash = 0.92f;
        }
        else if (LightningAgeSec < 0.135f)
        {
            Flash = 0.14f;
        }
        else if (LightningAgeSec < 0.255f)
        {
            Flash = 1.0f;
        }
        else if (LightningAgeSec < 0.52f)
        {
            Flash = FMath::Exp(-(LightningAgeSec - 0.255f) * 11.5f);
        }
        else if (LightningBoltMesh && LightningBoltMesh->IsVisible())
        {
            LightningBoltMesh->SetVisibility(false);
        }

        if (FMath::Abs(Flash - LightningFlashStrength) > 0.005f || Flash > 0.0f)
        {
            LightningFlashStrength = Flash;
            if (WeatherMPC)
            {
                if (UMaterialParameterCollectionInstance* Inst = World->GetParameterCollectionInstance(WeatherMPC))
                {
                    const float RainRate = FMath::Clamp(CachedWeather.Preset == TEXT("thunderstorm") ? 0.95f : (CachedWeather.PrecipitationMmH / 8.0f), 0.15f, 1.0f);
                    Inst->SetVectorParameterValue(TEXT("StormFXParams"), FLinearColor(LightningFlashStrength, RainRate, 0.0f, 0.72f));
                }
            }
            if (SunLight && SunLight->GetLightComponent())
            {
                SunLight->GetLightComponent()->SetIntensity(BaseSunLux + LightningFlashStrength * 9.5f);
            }
            if (SkyLight && SkyLight->GetLightComponent())
            {
                SkyLight->GetLightComponent()->SetIntensity(BaseSkyIntensity + LightningFlashStrength * 2.2f);
            }
        }
    }

    if (bWinterFxActive && SpindriftISM && SpindriftOffsets.Num() > 0)
    {
        const float WindSpd = FMath::Max(2.2f, FMath::Clamp(CachedWeather.WindSpeedMs, 0.0f, 25.0f));
        const float WindRad = FMath::DegreesToRadians(CachedWeather.WindFromDeg);
        const FVector WindDir(-FMath::Sin(WindRad), FMath::Cos(WindRad), 0.0f);
        const float DriftSpeed = WindSpd * 105.0f;
        const FRotator RibbonRot = WindDir.Rotation();
        TArray<FTransform> SX;
        SX.SetNumUninitialized(SpindriftOffsets.Num());
        for (int32 i = 0; i < SpindriftOffsets.Num(); ++i)
        {
            FVector& P = SpindriftOffsets[i];
            const float Ph = SpindriftPhases[i];
            P.X += (WindDir.X * DriftSpeed + FMath::Sin(PrecipTimeSec * 1.4f + Ph) * 35.0f) * DeltaTime;
            P.Y += (WindDir.Y * DriftSpeed + FMath::Cos(PrecipTimeSec * 1.2f + Ph) * 35.0f) * DeltaTime;
            if (P.X > 2200.0f) P.X -= 4200.0f; else if (P.X < -2000.0f) P.X += 4200.0f;
            if (P.Y > 1100.0f) P.Y -= 2200.0f; else if (P.Y < -1100.0f) P.Y += 2200.0f;
            const float ZBob = P.Z + FMath::Sin(PrecipTimeSec * 2.1f + Ph) * 26.0f;
            const float Len = 1.6f + (i % 5) * 0.55f + (WindSpd * 0.08f);
            SX[i] = FTransform(FRotator(0.0f, RibbonRot.Yaw, 90.0f), FVector(P.X, P.Y, ZBob), FVector(Len, 0.55f, 0.28f));
        }
        SpindriftISM->BatchUpdateInstancesTransforms(0, SX, false, true, true);
    }

    if (bWinterFxActive && BreathISM)
    {
        BreathTimeSec += DeltaTime;
        const float EffortRate = FMath::Lerp(0.32f, 0.85f, FMath::Clamp(RiderPowerW / 320.0f, 0.0f, 1.0f));
        FVector Fwd = PC->GetControlRotation().Vector().GetSafeNormal();
        FVector Right = FVector::CrossProduct(FVector::UpVector, Fwd).GetSafeNormal();

        // In 3rd-Person Chase / Drone view, anchor cold-air breath vapor directly to the cyclist's exact mouth socket!
        bool bUse3pMouth = false;
        FVector MouthRelOrigin = FVector::ZeroVector;
        if (const AAlpenRideCameraPawn* CamPawn = Cast<AAlpenRideCameraPawn>(PC->GetPawn()))
        {
            FVector MouthWorld, RiderFwd;
            if (CamPawn->CyclistComp && CamPawn->CyclistComp->GetMouthWorldLocation(MouthWorld, RiderFwd))
            {
                bUse3pMouth = true;
                MouthRelOrigin = MouthWorld - GetActorLocation();
                Fwd = RiderFwd.GetSafeNormal();
                Right = FVector::CrossProduct(FVector::UpVector, Fwd).GetSafeNormal();
            }
        }

        TArray<FTransform> BX;
        BX.SetNumUninitialized(6);
        for (int32 i = 0; i < 6; ++i)
        {
            const float Life = FMath::Fmod(BreathTimeSec * EffortRate + static_cast<float>(i) / 6.0f, 1.0f);
            FVector LocalPos;
            float Scale;
            if (bUse3pMouth)
            {
                // Vapor plume exhales briefly ahead then streams back past the helmet & rises in cold Alpine air!
                const float DriftBack = 8.0f - Life * (45.0f + FMath::Clamp(RiderSpeedMs * 8.0f, 0.0f, 95.0f));
                const float LiftZ = 2.0f + Life * 36.0f;
                const float SideY = FMath::Sin(Life * 6.0f + i) * 7.5f;
                Scale = FMath::Lerp(0.06f, 0.34f, Life) * FMath::Clamp(1.0f - FMath::Max(0.0f, Life - 0.55f) * 2.2f, 0.0f, 1.0f);
                LocalPos = MouthRelOrigin + Fwd * DriftBack + Right * SideY + FVector(0.0, 0.0, LiftZ);
            }
            else
            {
                const float DistFwd = 95.0f + Life * 155.0f;
                const float LiftZ = -18.0f + Life * 44.0f;
                const float SideY = FMath::Sin(Life * 5.0f + i) * 8.0f;
                Scale = FMath::Lerp(0.08f, 0.42f, Life) * FMath::Clamp(1.0f - FMath::Max(0.0f, Life - 0.55f) * 2.2f, 0.0f, 1.0f);
                LocalPos = Fwd * DistFwd + Right * SideY + FVector(0.0, 0.0, LiftZ);
            }
            BX[i] = FTransform(Fwd.Rotation(), LocalPos, FVector(FMath::Max(0.005f, Scale)));
        }
        BreathISM->BatchUpdateInstancesTransforms(0, BX, false, true, true);
    }

    if (bPrecipActive && PrecipISM && PrecipRelOffsets.Num() > 0)
    {
        PrecipTimeSec += DeltaTime;
        const float FallSpeedCmS = bPrecipIsSnow ? 132.0f : 1550.0f;
        const float WindCmS = FMath::Clamp(CachedWeather.WindSpeedMs, 0.0f, 25.0f) * (bPrecipIsSnow ? 48.0f : 65.0f);
        const float WindRad = FMath::DegreesToRadians(CachedWeather.WindFromDeg);
        // Meteorological WindFromDeg is the bearing wind blows FROM, so particles drift opposite (+180 deg)
        const FVector WindVec(-FMath::Sin(WindRad) * WindCmS, FMath::Cos(WindRad) * WindCmS, 0.0f);

        TArray<FTransform> Xforms;
        Xforms.SetNumUninitialized(PrecipRelOffsets.Num());
        for (int32 i = 0; i < PrecipRelOffsets.Num(); ++i)
        {
            FVector& P = PrecipRelOffsets[i];
            const float Phase = PrecipPhases[i];
            // 3 natural depth/size tiers for snow: 70% fine powder, 25% mid flakes, 5% soft close bokeh flakes
            float TierScale = 0.036f;
            if (bPrecipIsSnow)
            {
                const int32 Bucket = i % 20;
                const float Sub = static_cast<float>((i * 37) % 100) / 100.0f;
                if (Bucket == 0)      TierScale = 0.074f + Sub * 0.026f;
                else if (Bucket < 6)  TierScale = 0.048f + Sub * 0.026f;
                else                  TierScale = 0.026f + Sub * 0.020f;
            }
            const float SizeFallMul = bPrecipIsSnow ? (0.68f + TierScale * 8.0f) : 1.0f;
            const float Spd = PrecipSpeeds[i] * SizeFallMul;

            P.Z -= FallSpeedCmS * Spd * DeltaTime;
            if (bPrecipIsSnow)
            {
                const float SwirlX = FMath::Sin(PrecipTimeSec * 1.9f + Phase) * 44.0f + FMath::Sin(PrecipTimeSec * 0.7f + Phase * 2.3f) * 28.0f;
                const float SwirlY = FMath::Cos(PrecipTimeSec * 1.6f + Phase * 1.1f) * 44.0f + FMath::Cos(PrecipTimeSec * 0.6f + Phase * 1.9f) * 28.0f;
                P.X += (WindVec.X + SwirlX) * DeltaTime;
                P.Y += (WindVec.Y + SwirlY) * DeltaTime;
            }
            else
            {
                P.X += WindVec.X * DeltaTime;
                P.Y += WindVec.Y * DeltaTime;
            }

            if (P.Z < -300.0f) P.Z += 1200.0f;
            if (P.X > 1200.0f) P.X -= 2400.0f; else if (P.X < -1200.0f) P.X += 2400.0f;
            if (P.Y > 1200.0f) P.Y -= 2400.0f; else if (P.Y < -1200.0f) P.Y += 2400.0f;

            if (bPrecipIsSnow)
            {
                // Snow Ultra Improvement #5: Velocity-stretched anisotropic flakes aligned with riding/wind motion!
                const float VelStretch = FMath::Clamp(1.0f + RiderSpeedMs * 0.085f + FMath::Clamp(CachedWeather.WindSpeedMs, 0.0f, 22.0f) * 0.045f, 1.0f, 2.35f);
                const float StreakPitch = FMath::Clamp(RiderSpeedMs * 3.2f, 0.0f, 48.0f);
                const FRotator TumbleRot(
                    StreakPitch + FMath::Sin(PrecipTimeSec * 1.1f + Phase) * 18.0f,
                    PrecipTimeSec * 18.0f + Phase * 40.0f,
                    FMath::Cos(PrecipTimeSec * 0.9f + Phase) * 18.0f);
                Xforms[i] = FTransform(TumbleRot, P, FVector(TierScale, TierScale * 0.92f, TierScale * VelStretch));
            }
            else
            {
                const float SizeVar = 0.65f + (i % 7) * 0.11f;
                Xforms[i] = FTransform(FRotator(12.0f, 0.0f, 0.0f), P, FVector(0.036f, 0.036f, 0.72f) * SizeVar);
            }
        }
        PrecipISM->BatchUpdateInstancesTransforms(0, Xforms, false, true, true);
    }

    // Snow Ultra Improvement #6: Wind-shedding snow puffs drifting gently down from snow-laden roadside conifers!
    if (bTreeShedActive && TreeShedISM && TreeShedOffsets.Num() > 0)
    {
        const float CamYaw = PC->GetControlRotation().Yaw;
        const FRotator FaceRot(0.0f, CamYaw + 90.0f, 0.0f);
        const float WindSpd = FMath::Max(2.2f, FMath::Clamp(CachedWeather.WindSpeedMs, 0.0f, 22.0f));
        const float WindRad = FMath::DegreesToRadians(CachedWeather.WindFromDeg);
        const FVector WindDir(-FMath::Sin(WindRad), FMath::Cos(WindRad), 0.0f);
        TArray<FTransform> ShX;
        ShX.SetNumUninitialized(TreeShedOffsets.Num());
        for (int32 i = 0; i < TreeShedOffsets.Num(); ++i)
        {
            const float Life = FMath::Fmod(SkyFxTimeSec * (0.14f + (i % 4) * 0.03f) + TreeShedPhases[i], 1.0f);
            const FVector& Base = TreeShedOffsets[i];
            const FVector Pos = Base + WindDir * (Life * WindSpd * 95.0f) - FVector(0.0, 0.0, Life * Life * 480.0f);
            const float Sc = FMath::Lerp(0.65f, 2.25f, Life) * FMath::Clamp((1.0f - Life) * 2.5f, 0.05f, 1.0f);
            ShX[i] = FTransform(FaceRot, Pos, FVector(Sc));
        }
        TreeShedISM->BatchUpdateInstancesTransforms(0, ShX, false, true, true);
    }
}

void AAlpenRideWeatherController::ApplyWeather(const FAlpenRideWeatherState& Weather)
{
    CachedWeather = Weather;
    UpdateWeatherMPC();

    const float Hour = FMath::Clamp(Weather.TimeOfDayHours, 0.0f, 24.0f);
    const bool bIsLive = (Weather.Preset == TEXT("live"));
    float ElevDeg = 0.0f;
    float AzimDeg = 180.0f;
    ComputeAlpineSolarAngles(Hour, bIsLive, ElevDeg, AzimDeg);

    const float Daylight = FMath::Clamp((ElevDeg + 6.0f) / 18.0f, 0.0f, 1.0f);
    const float Golden = FMath::Clamp(1.0f - FMath::Abs(ElevDeg - 6.5f) / 11.5f, 0.0f, 1.0f) * FMath::Clamp((ElevDeg + 4.0f) / 6.0f, 0.0f, 1.0f);

    const bool bIsStorm = (Weather.Preset == TEXT("thunderstorm"));
    const bool bIsFog = (Weather.Preset == TEXT("valley_fog"));
    const bool bIsSpring = (Weather.Preset == TEXT("spring_blossom"));
    const bool bIsRainbowPreset = (Weather.Preset == TEXT("after_storm_rainbow"));
    const bool bIsAutumn = (Weather.Preset == TEXT("golden_autumn"));
    const bool bIsWinterPreset = AlpenRideIsWinterPreset(Weather.Preset);
    const bool bIsBluebird = (Weather.Preset == TEXT("winter_bluebird"));
    const bool bIsBlizzard = (Weather.Preset == TEXT("winter_blizzard"));
    const bool bIsThaw = (Weather.Preset == TEXT("march_thaw"));
    const bool bIsAlpenglow = (Weather.Preset == TEXT("winter_alpenglow"));
    const bool bIsSnow = (Weather.Preset == TEXT("high_pass_snow"));
    CurrentSnowDepthM = (bIsWinterPreset && Weather.SnowDepthM < 0.05f)
        ? AlpenRideDefaultWinterSnowDepthM(Weather.Preset)
        : FMath::Clamp(Weather.SnowDepthM, 0.0f, 5.0f);
    bWinterFxActive = (CurrentSnowDepthM > 0.12f) || bIsWinterPreset;
    if (SpindriftISM) SpindriftISM->SetVisibility(bWinterFxActive && !bIsThaw);
    if (BreathISM) BreathISM->SetVisibility(bWinterFxActive && !bIsThaw);
    bTreeShedActive = bWinterFxActive && !bIsThaw && (CurrentSnowDepthM > 0.25f) && (Weather.WindSpeedMs >= 2.2f);
    if (TreeShedISM) TreeShedISM->SetVisibility(bTreeShedActive);
    const bool bIsFoehn = (Weather.Preset == TEXT("foehn"));
    const bool bIsNight = (Weather.Preset == TEXT("alpine_night")) || (Daylight < 0.08f);

    uint8 NextSeasMode = 0;
    if (!bIsWinterPreset && !bIsStorm && !bIsNight)
    {
        if (bIsAutumn || Weather.SeasonPhase == TEXT("autumn")) NextSeasMode = 2;
        else if (bIsSpring || Weather.SeasonPhase == TEXT("spring")) NextSeasMode = 1;
        else if (Weather.Preset == TEXT("golden_hour") || Weather.Preset == TEXT("alpine_morning") || bIsRainbowPreset) NextSeasMode = 3;
    }
    if (NextSeasMode != SeasonalParticleMode)
    {
        SeasonalParticleMode = NextSeasMode;
        if (SeasonalParticleISM)
        {
            if (SeasonalParticleMode == 1 && IsValid(SpringPetalMat)) SeasonalParticleISM->SetMaterial(0, SpringPetalMat);
            else if (SeasonalParticleMode == 2 && IsValid(AutumnLeafMat)) SeasonalParticleISM->SetMaterial(0, AutumnLeafMat);
            else if (SeasonalParticleMode == 3 && IsValid(SunlitPollenMat)) SeasonalParticleISM->SetMaterial(0, SunlitPollenMat);
            SeasonalParticleISM->SetVisibility(SeasonalParticleMode > 0);
        }
    }

    const bool bNextLightning = !bIsWinterPreset && (bIsStorm || Weather.LightningRate > 0.08f);
    if (bNextLightning && !bLightningActive)
    {
        LightningCooldownSec = 1.4f;
        LightningAgeSec = 99.0f;
        LightningFlashStrength = 0.0f;
    }
    bLightningActive = bNextLightning;
    if (!bLightningActive)
    {
        LightningFlashStrength = 0.0f;
        if (LightningBoltMesh) LightningBoltMesh->SetVisibility(false);
    }

    // Phase 4 Non-Winter sky & night-meadow systems
    bFogDeckActive = !bIsWinterPreset && (bIsFog || Weather.Preset == TEXT("alpine_morning"));
    bFogDeckIsMorningMist = !bIsFog;
    if (FogDeckISM) FogDeckISM->SetVisibility(bFogDeckActive);

    bLenticularActive = !bIsWinterPreset && !bIsNight && (bIsFoehn || Weather.Preset == TEXT("golden_hour"));
    if (LenticularISM) LenticularISM->SetVisibility(bLenticularActive);

    bFirefliesActive = !bIsWinterPreset && bIsNight && (RiderElevationM < 1300.0) && (Weather.TemperatureC >= 4.0f);
    if (FireflyISM) FireflyISM->SetVisibility(bFirefliesActive);

    const float RainbowStrength = (!bIsWinterPreset && (bIsRainbowPreset || Weather.RainbowIntensity > 0.05f))
        ? FMath::Max(bIsRainbowPreset ? 0.92f : 0.0f, FMath::Clamp(Weather.RainbowIntensity, 0.0f, 1.0f))
        : 0.0f;
    bRainbowVisible = (RainbowStrength > 0.05f) && !bIsNight;
    if (RainbowArcMesh)
    {
        RainbowArcMesh->SetVisibility(bRainbowVisible);
        if (bRainbowVisible)
        {
            float BowYaw = AzimDeg;
            if (bIsRainbowPreset)
            {
                if (!bRainbowYawLocked)
                {
                    if (UWorld* World = GetWorld())
                    {
                        if (APlayerController* PC = World->GetFirstPlayerController())
                        {
                            const float CamYaw = PC->GetControlRotation().Yaw;
                            const float DeltaYaw = FMath::FindDeltaAngleDegrees(CamYaw, AzimDeg);
                            LockedRainbowYawDeg = (FMath::Abs(DeltaYaw) <= 52.0f) ? AzimDeg : (CamYaw + 6.0f);
                            bRainbowYawLocked = true;
                        }
                    }
                }
                if (bRainbowYawLocked) BowYaw = LockedRainbowYawDeg;
            }
            else
            {
                bRainbowYawLocked = false;
            }
            const float BowPitch = -FMath::Clamp(ElevDeg, 10.0f, 20.0f);
            RainbowArcMesh->SetRelativeLocation(FVector::ZeroVector);
            RainbowArcMesh->SetRelativeRotation(FRotator(BowPitch, BowYaw, 0.0f));
        }
        else
        {
            bRainbowYawLocked = false;
        }
    }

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

    bPrecipIsSnow = bIsSnow || bIsBlizzard || bIsAlpenglow || (!bIsWinterPreset && RiderElevationM >= Weather.FreezingLevelM - 150.0);
    bPrecipActive = bIsSnow || bIsBlizzard || bIsAlpenglow || bIsStorm || (!bIsBluebird && !bIsThaw && !bIsRainbowPreset && Weather.PrecipitationMmH > 0.15f);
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

    // 1. Directional Sun Light (At night: moonlight aligned strictly to M_AlpineNightSkyDome & MoonMesh!)
    if (SunLight && SunLight->GetLightComponent())
    {
        UDirectionalLightComponent* DLC = Cast<UDirectionalLightComponent>(SunLight->GetLightComponent());
        if (bIsNight)
        {
            SunLight->SetActorRotation((-GUnifiedMoonDir).Rotation());
        }
        else
        {
            const float Pitch = -FMath::Clamp(ElevDeg, -10.0f, 75.0f);
            SunLight->SetActorRotation(FRotator(Pitch, AzimDeg, 0.0f));
        }
        if (DLC)
        {
            FLinearColor DayCol = FMath::Lerp(FLinearColor(0.99f, 0.99f, 0.97f), FLinearColor(1.0f, 0.56f, 0.24f), Golden * 0.82f);
            if (bIsStorm) DayCol = FLinearColor(0.62f, 0.70f, 0.82f);
            else if (bIsSpring) DayCol = FLinearColor(1.0f, 0.99f, 0.94f);
            else if (bIsRainbowPreset) DayCol = FLinearColor(1.0f, 0.84f, 0.62f);
            else if (bIsAutumn) DayCol = FLinearColor(1.0f, 0.82f, 0.56f);
            else if (bIsBlizzard) DayCol = FLinearColor(0.84f, 0.90f, 0.98f);
            else if (bIsBluebird) DayCol = FLinearColor(1.0f, 0.99f, 0.96f);
            else if (bIsAlpenglow) DayCol = FLinearColor(1.0f, 0.50f, 0.34f);
            else if (bIsThaw) DayCol = FLinearColor(1.0f, 0.96f, 0.89f);
            else if (bIsSnow) DayCol = FLinearColor(0.95f, 0.97f, 1.0f);
            else if (bIsFog) DayCol = FLinearColor(0.92f, 0.94f, 0.96f);

            const FLinearColor NightCol(0.38f, 0.54f, 0.88f);
            DLC->SetLightColor(bIsNight ? NightCol : FMath::Lerp(NightCol, DayCol, Daylight));

            float DayLux = 12.8f * (1.0f - Cloud * 0.54f);
            if (bIsFoehn) DayLux = 14.5f;
            else if (bIsSpring) DayLux = 13.8f;
            else if (bIsRainbowPreset) DayLux = 10.6f;
            else if (bIsAutumn) DayLux = 11.4f;
            else if (bIsBluebird) DayLux = 15.2f;
            else if (bIsThaw) DayLux = 13.8f;
            else if (bIsAlpenglow) DayLux = 9.4f;
            else if (bIsStorm) DayLux = 1.6f;
            else if (bIsFog) DayLux = 3.2f;
            else if (bIsBlizzard) DayLux = 3.6f;
            else if (bIsSnow) DayLux = 7.6f;

            const float FinalLux = bIsNight ? 0.24f : FMath::Lerp(bIsAlpenglow ? 2.4f : 0.35f, DayLux, Daylight);
            BaseSunLux = FinalLux;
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
        else if (bIsSpring && !bIsNight)
        {
            SkyIntensity = 1.88f;
            LowerBounce = FLinearColor(0.20f, 0.28f, 0.14f, 1.0f);
        }
        else if (bIsRainbowPreset && !bIsNight)
        {
            SkyIntensity = 1.38f;
            LowerBounce = FLinearColor(0.24f, 0.23f, 0.22f, 1.0f);
        }
        else if (bIsAutumn && !bIsNight)
        {
            SkyIntensity = 1.56f;
            LowerBounce = FLinearColor(0.30f, 0.22f, 0.12f, 1.0f);
        }
        else if (bIsFog && !bIsNight)
        {
            SkyIntensity = 1.15f;
            LowerBounce = FLinearColor(0.40f, 0.44f, 0.48f, 1.0f);
        }
        else if (bIsBluebird && !bIsNight)
        {
            SkyIntensity = 1.55f;
            LowerBounce = FLinearColor(0.34f, 0.50f, 0.80f, 1.0f);
        }
        else if (bIsBlizzard && !bIsNight)
        {
            SkyIntensity = 1.02f;
            LowerBounce = FLinearColor(0.40f, 0.48f, 0.62f, 1.0f);
        }
        else if (bIsAlpenglow)
        {
            SkyIntensity = 1.18f;
            LowerBounce = FLinearColor(0.28f, 0.32f, 0.62f, 1.0f);
        }
        else if (bIsThaw && !bIsNight)
        {
            SkyIntensity = 1.52f;
            LowerBounce = FLinearColor(0.26f, 0.34f, 0.48f, 1.0f);
        }
        else if (bIsSnow && !bIsNight)
        {
            // Crisp Rayleigh blue sky bounce into snow shadows (replaces flat grey overcast!)
            SkyIntensity = 1.08f;
            LowerBounce = FLinearColor(0.28f, 0.42f, 0.68f, 1.0f);
        }
        else if (Golden > 0.35f && !bIsNight)
        {
            SkyIntensity = FMath::Lerp(SkyIntensity, 1.42f, Golden);
            LowerBounce = FMath::Lerp(LowerBounce, FLinearColor(0.34f, 0.22f, 0.12f, 1.0f), Golden);
        }

        BaseSkyIntensity = SkyIntensity;
        SLC->bRealTimeCapture = false; // Deterministic deferred RecaptureSky() prevents night->day black-cubemap stalls!
        SLC->bLowerHemisphereIsBlack = false;
        SLC->LowerHemisphereColor = LowerBounce;
        SLC->SetIntensity(SkyIntensity);
        SLC->MarkRenderStateDirty();
        PendingSkyRecaptureFrames = 4; // Capture once 4 frames later after NightSkyDome & SkyAtmosphere flush!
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

    // 3. Altitude-Tracking Exponential Height Fog (tracks FogTopElevationM for authentic Swiss Hochnebel inversions!)
    if (HeightFog && HeightFog->GetComponent())
    {
        double ActiveOriginEleM = RouteOriginElevationM;
        if (UWorld* World = GetWorld())
        {
            if (ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(World))
            {
                ActiveOriginEleM = Georef->GetOriginHeight();
            }
            if (APlayerController* PC = World->GetFirstPlayerController())
            {
                if (APawn* Pawn = PC->GetPawn())
                {
                    const double RiderZ = Pawn->GetActorLocation().Z;
                    const double FogTopWorldZ = (static_cast<double>(Weather.FogTopElevationM) - ActiveOriginEleM) * 100.0;
                    const bool bValleyInversion = bIsFog || (FogFrac > 0.15f && Weather.FogTopElevationM > 100.0f);
                    LastFogAnchorZ = bValleyInversion ? FMath::Min(RiderZ - 250.0, FogTopWorldZ) : (RiderZ - 250.0);
                    HeightFog->SetActorLocation(FVector(0.0, 0.0, LastFogAnchorZ));
                }
            }
        }

        UExponentialHeightFogComponent* Fog = HeightFog->GetComponent();
        float Density = FMath::Lerp(0.00036f, 0.042f, FogFrac);
        float Falloff = FMath::Lerp(0.10f, 0.002f, FMath::Max(FogFrac, Cloud * 0.65f));
        if (bIsFog && Weather.FogTopElevationM > 100.0f && RiderElevationM > Weather.FogTopElevationM)
        {
            // Above the inversion deck, keep falloff crisp so distant peaks pierce cleanly above the valley cloud sea.
            Falloff = 0.065f;
        }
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
        else if (bIsBluebird)
        {
            FogCol = FLinearColor(0.58f, 0.78f, 1.0f);
            Density = 0.00055f;
            Falloff = 0.095f;
            MaxOpacity = 0.42f;
            StartDistCm = 14000.0f;
        }
        else if (bIsBlizzard)
        {
            FogCol = FLinearColor(0.82f, 0.88f, 0.96f);
            Density = 0.026f;
            Falloff = 0.003f;
            MaxOpacity = 0.92f;
            StartDistCm = 350.0f;
        }
        else if (bIsAlpenglow)
        {
            FogCol = FLinearColor(0.95f, 0.60f, 0.52f);
            Density = 0.0022f;
            Falloff = 0.042f;
            MaxOpacity = 0.58f;
            StartDistCm = 5200.0f;
        }
        else if (bIsThaw)
        {
            FogCol = FLinearColor(0.76f, 0.84f, 0.93f);
            Density = 0.0014f;
            Falloff = 0.060f;
            MaxOpacity = 0.48f;
            StartDistCm = 9000.0f;
        }
        else if (bIsSnow)
        {
            // Keep Alpine winter depth readable so snowy forests & peaks stand out behind light snowfall
            FogCol = FLinearColor(0.76f, 0.85f, 0.96f);
            Density = 0.0068f;
            Falloff = 0.018f;
            MaxOpacity = 0.72f;
            StartDistCm = 2400.0f;
        }
        else if (bIsSpring)
        {
            FogCol = FLinearColor(0.66f, 0.80f, 0.96f);
            Density = 0.00028f;
            Falloff = 0.11f;
            MaxOpacity = 0.42f;
            StartDistCm = 18000.0f;
        }
        else if (bIsRainbowPreset)
        {
            FogCol = FLinearColor(0.64f, 0.66f, 0.72f);
            Density = 0.0016f;
            Falloff = 0.048f;
            MaxOpacity = 0.56f;
            StartDistCm = 7500.0f;
        }
        else if (bIsAutumn)
        {
            FogCol = FLinearColor(0.84f, 0.76f, 0.66f);
            Density = 0.00095f;
            Falloff = 0.062f;
            MaxOpacity = 0.52f;
            StartDistCm = 11000.0f;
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
        Fog->SetVolumetricFogDistance(32000.0f);
        Fog->MarkRenderStateDirty();
    }

    // 4. PostProcessVolume ACES Filmic Color Grading & Crisp Exposure
    if (PostProcessVolume)
    {
        FPostProcessSettings& S = PostProcessVolume->Settings;
        S.bOverride_AutoExposureMethod = true;
        S.AutoExposureMethod = EAutoExposureMethod::AEM_Histogram;
        S.bOverride_AutoExposureSpeedUp = true;
        S.AutoExposureSpeedUp = 2.6f;
        S.bOverride_AutoExposureSpeedDown = true;
        S.AutoExposureSpeedDown = 1.4f;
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
        else if (bIsBluebird)
        {
            EvBias = -0.35f;
            S.FilmToe = 0.42f;
            Tint = FLinearColor(0.96f, 0.99f, 1.03f);
            Sat = 1.14;
            Con = 1.12;
        }
        else if (bIsBlizzard)
        {
            EvBias = -0.18f;
            S.FilmToe = 0.44f;
            Tint = FLinearColor(0.92f, 0.96f, 1.02f);
            Sat = 0.92;
            Con = 1.08;
        }
        else if (bIsAlpenglow)
        {
            EvBias = 0.32f;
            S.FilmToe = 0.36f;
            Tint = FLinearColor(1.0f, 0.90f, 0.86f);
            Sat = 1.22;
            Con = 1.08;
            Gamma = FVector4(1.02, 0.99, 0.98, 1.0);
        }
        else if (bIsThaw)
        {
            EvBias = -0.10f;
            S.FilmToe = 0.42f;
            Tint = FLinearColor(1.0f, 0.99f, 0.96f);
            Sat = 1.08;
            Con = 1.08;
        }
        else if (bIsSnow)
        {
            EvBias = -0.22f;
            S.FilmToe = 0.40f;
            Tint = FLinearColor(0.94f, 0.97f, 1.02f);
            Sat = 1.08;
            Con = 1.12;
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
        else if (bIsSpring)
        {
            EvBias = 0.06f;
            Tint = FLinearColor(0.99f, 1.01f, 0.98f);
            Sat = 1.12;
            Con = 1.05;
        }
        else if (bIsRainbowPreset)
        {
            EvBias = 0.18f;
            S.FilmToe = 0.40f;
            Tint = FLinearColor(1.0f, 0.96f, 0.92f);
            Sat = 1.16;
            Con = 1.08;
        }
        else if (bIsAutumn)
        {
            EvBias = 0.14f;
            S.FilmToe = 0.40f;
            Tint = FLinearColor(1.02f, 0.96f, 0.88f);
            Sat = 1.18;
            Con = 1.08;
            Gamma = FVector4(1.02, 1.00, 0.96, 1.0);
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
