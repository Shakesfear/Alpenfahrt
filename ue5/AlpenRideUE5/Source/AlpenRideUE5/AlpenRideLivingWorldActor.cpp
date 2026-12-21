#include "AlpenRideLivingWorldActor.h"
#include "AlpenRideBridgeSubsystem.h"
#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideCyclistComponent.h"
#include "AlpenRideMathHelpers.h"
#include "Cesium3DTileset.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Components/SpotLightComponent.h"
#include "Engine/StaticMesh.h"
#include "Engine/GameInstance.h"
#include "Engine/World.h"
#include "Materials/MaterialInterface.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "EngineUtils.h"

AAlpenRideLivingWorldActor::AAlpenRideLivingWorldActor()
{
    PrimaryActorTick.bCanEverTick = true;

    USceneComponent* Root = CreateDefaultSubobject<USceneComponent>(TEXT("LivingWorldRoot"));
    SetRootComponent(Root);

    auto MakeTrafficISM = [&](const TCHAR* Name, bool bShadow) -> UInstancedStaticMeshComponent*
    {
        UInstancedStaticMeshComponent* C = CreateDefaultSubobject<UInstancedStaticMeshComponent>(Name);
        C->SetupAttachment(Root);
        C->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        C->SetCastShadow(bShadow);
        C->bAffectDistanceFieldLighting = false;
        C->bDisallowNanite = true;
        C->SetCullDistances(0, 120000); // Visible out to 1.2 km!
        return C;
    };

    CarBodySilverISM = MakeTrafficISM(TEXT("TrafficSilverCars"), true);
    CarBodyDarkISM = MakeTrafficISM(TEXT("TrafficDarkCars"), true);
    CarBodyBlueISM = MakeTrafficISM(TEXT("TrafficBlueCars"), true);
    CarBodyWhiteISM = MakeTrafficISM(TEXT("TrafficWhiteVans"), true);
    PostBusYellowISM = MakeTrafficISM(TEXT("TrafficSwissPostBus"), true);
    PostBusStripeRedISM = MakeTrafficISM(TEXT("TrafficPostBusRedStripe"), false);
    VehicleCabinGlassISM = MakeTrafficISM(TEXT("TrafficCabinGlass"), false);
    VehicleWheelISM = MakeTrafficISM(TEXT("TrafficWheels"), false);
    VehicleHeadlightISM = MakeTrafficISM(TEXT("TrafficHeadlights"), false);
    VehicleTaillightISM = MakeTrafficISM(TEXT("TrafficTaillights"), false);

    auto MakeTrafficBeam = [&](const TCHAR* Name) -> USpotLightComponent*
    {
        USpotLightComponent* L = CreateDefaultSubobject<USpotLightComponent>(Name);
        L->SetupAttachment(Root);
        L->SetLightColor(FLinearColor(1.0f, 0.96f, 0.86f));
        L->SetAttenuationRadius(12000.0f);
        L->SetOuterConeAngle(42.0f);
        L->SetInnerConeAngle(16.0f);
        L->bUseInverseSquaredFalloff = false;
        L->SetVolumetricScatteringIntensity(0.45f);
        L->SetCastShadows(false);
        L->SetIntensity(0.0f);
        return L;
    };
    TrafficHeadlightA = MakeTrafficBeam(TEXT("TrafficHeadlightBeamA"));
    TrafficHeadlightB = MakeTrafficBeam(TEXT("TrafficHeadlightBeamB"));

    auto MakeWildlifeISM = [&](const TCHAR* Name, bool bShadow, int32 EndCullCm) -> UInstancedStaticMeshComponent*
    {
        UInstancedStaticMeshComponent* C = CreateDefaultSubobject<UInstancedStaticMeshComponent>(Name);
        C->SetupAttachment(Root);
        C->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        C->SetCastShadow(bShadow);
        C->bAffectDistanceFieldLighting = false;
        C->bDisallowNanite = true;
        C->SetCullDistances(0, EndCullCm);
        return C;
    };
    BirdBodyISM = MakeWildlifeISM(TEXT("AlpineBirdBody"), false, 60000);
    BirdWingLISM = MakeWildlifeISM(TEXT("AlpineBirdWingL"), false, 60000);
    BirdWingRISM = MakeWildlifeISM(TEXT("AlpineBirdWingR"), false, 60000);
    CowBodyBrownISM = MakeWildlifeISM(TEXT("SwissCowBodyBrown"), true, 38000);
    CowBodyCreamISM = MakeWildlifeISM(TEXT("SwissCowBodyCream"), true, 38000);
    AnimalHeadBrownISM = MakeWildlifeISM(TEXT("SwissAnimalHeadBrown"), true, 38000);
    AnimalHeadCreamISM = MakeWildlifeISM(TEXT("SwissAnimalHeadCream"), true, 38000);
    AnimalLegDarkISM = MakeWildlifeISM(TEXT("SwissAnimalLegDark"), false, 28000);
    CowBellBrassISM = MakeWildlifeISM(TEXT("SwissCowBellBrass"), false, 18000);
    SheepBodyWhiteISM = MakeWildlifeISM(TEXT("AlpineSheepBodyWhite"), true, 32000);

    // 3D Biomechanical IK AI Pacing Cyclist
    PacerCyclistComp = CreateDefaultSubobject<UAlpenRideCyclistComponent>(TEXT("PacerCyclistComp"));
    PacerCyclistComp->CreateSubobjects(this, Root, TEXT("PacerCyclist"));

    // 3D Electric-Cyan PR Phantom Ghost Cyclist (fastest route pace, hidden in workouts)
    GhostCyclistComp = CreateDefaultSubobject<UAlpenRideCyclistComponent>(TEXT("GhostCyclistComp"));
    GhostCyclistComp->CreateSubobjects(this, Root, TEXT("GhostCyclist"));

    GhostBeaconMesh = CreateDefaultSubobject<UStaticMeshComponent>(TEXT("GhostBeaconMesh"));
    GhostBeaconMesh->SetupAttachment(Root);
    GhostBeaconMesh->SetUsingAbsoluteLocation(true);
    GhostBeaconMesh->SetUsingAbsoluteRotation(true);
    GhostBeaconMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    GhostBeaconMesh->SetCastShadow(false);
    GhostBeaconMesh->bAffectDistanceFieldLighting = false;
    GhostBeaconMesh->SetVisibility(false);

    // Glowing 3D Overhead Workout Section Arch (projects on the road ahead during final 15s of an interval)
    WorkoutArchRoot = CreateDefaultSubobject<USceneComponent>(TEXT("WorkoutArchRoot"));
    WorkoutArchRoot->SetupAttachment(Root);
    WorkoutArchRoot->SetVisibility(false, true);

    auto MakeArchPart = [&](const TCHAR* Name) -> UStaticMeshComponent*
    {
        UStaticMeshComponent* M = CreateDefaultSubobject<UStaticMeshComponent>(Name);
        M->SetupAttachment(WorkoutArchRoot);
        M->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        M->SetCastShadow(false);
        M->bAffectDistanceFieldLighting = false;
        return M;
    };
    WorkoutArchLeftPillar = MakeArchPart(TEXT("WorkoutArchLeftPillar"));
    WorkoutArchRightPillar = MakeArchPart(TEXT("WorkoutArchRightPillar"));
    WorkoutArchTopBeam = MakeArchPart(TEXT("WorkoutArchTopBeam"));
}

FLinearColor AAlpenRideLivingWorldActor::GetZoneLinearColor(int32 Zone)
{
    switch (Zone)
    {
    case 1: return FLinearColor(0.55f, 0.62f, 0.72f); // Z1 Recovery (Cool Slate)
    case 2: return FLinearColor(0.12f, 0.68f, 0.98f); // Z2 Endurance (Alpine Sky Blue)
    case 3: return FLinearColor(0.18f, 0.85f, 0.45f); // Z3 Tempo (Emerald)
    case 4: return FLinearColor(0.98f, 0.78f, 0.08f); // Z4 Threshold (Swiss Gold)
    case 5: return FLinearColor(0.98f, 0.44f, 0.08f); // Z5 VO2max (Burnt Orange)
    case 6: return FLinearColor(0.96f, 0.16f, 0.28f); // Z6 Anaerobic (Crimson)
    default: return FLinearColor(0.70f, 0.28f, 0.98f); // Z7 Neuromuscular (Violet)
    }
}

UMaterialInstanceDynamic* AAlpenRideLivingWorldActor::MakeColorMat(const FLinearColor& Color)
{
    UMaterialInterface* Base = LoadObject<UMaterialInterface>(
        nullptr, TEXT("/Engine/BasicShapes/BasicShapeMaterial.BasicShapeMaterial"));
    if (!Base) return nullptr;
    UMaterialInstanceDynamic* Dyn = UMaterialInstanceDynamic::Create(Base, this);
    if (Dyn)
    {
        Dyn->SetVectorParameterValue(TEXT("Color"), Color);
    }
    return Dyn;
}

void AAlpenRideLivingWorldActor::BuildAssetsAndPacerMesh()
{
    if (bAssetsBuilt) return;
    bAssetsBuilt = true;

    // Load sculpted Swiss fleet meshes directly (note: Blender GLBs under /Game/AlpenRide/Meshes/FleetAndProps/
    // imported as multi-part StaticMeshes and need joining before replacing SM_Swiss*).
    UStaticMesh* SedanMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_SwissSedan.SM_SwissSedan"));
    UStaticMesh* VanMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_SwissVan.SM_SwissVan"));
    UStaticMesh* PostBusMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_SwissPostBus.SM_SwissPostBus"));

    if (SedanMesh && VanMesh && PostBusMesh)
    {
        bUsingSculptedVehicles = true;
        UMaterialInterface* PaintDark = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_VehPaintAnthracite.M_VehPaintAnthracite"));
        UMaterialInterface* PaintBlue = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_VehPaintAlpineBlue.M_VehPaintAlpineBlue"));
        CarBodySilverISM->SetStaticMesh(SedanMesh);
        CarBodyDarkISM->SetStaticMesh(SedanMesh);
        if (PaintDark) CarBodyDarkISM->SetMaterial(0, PaintDark);
        if (CarBodyBlueISM)
        {
            CarBodyBlueISM->SetStaticMesh(SedanMesh);
            if (PaintBlue) CarBodyBlueISM->SetMaterial(0, PaintBlue);
        }
        CarBodyWhiteISM->SetStaticMesh(VanMesh);
        PostBusYellowISM->SetStaticMesh(PostBusMesh);
    }
    else
    {
        const TCHAR* CubePath = TEXT("/Engine/BasicShapes/Cube.Cube");
        const TCHAR* CylPath = TEXT("/Engine/BasicShapes/Cylinder.Cylinder");
        UStaticMesh* Cube = LoadObject<UStaticMesh>(nullptr, CubePath);
        UStaticMesh* Cyl = LoadObject<UStaticMesh>(nullptr, CylPath);

        UMaterialInterface* MatSilver = MakeColorMat(FLinearColor(0.56f, 0.59f, 0.62f));
        UMaterialInterface* MatDark = MakeColorMat(FLinearColor(0.08f, 0.10f, 0.14f));
        UMaterialInterface* MatWhite = MakeColorMat(FLinearColor(0.84f, 0.85f, 0.86f));
        UMaterialInterface* MatPostYellow = MakeColorMat(FLinearColor(0.96f, 0.72f, 0.02f));
        UMaterialInterface* MatPostRed = MakeColorMat(FLinearColor(0.82f, 0.06f, 0.08f));
        UMaterialInterface* MatGlass = MakeColorMat(FLinearColor(0.04f, 0.06f, 0.09f));
        UMaterialInterface* MatTire = MakeColorMat(FLinearColor(0.025f, 0.025f, 0.028f));
        UMaterialInterface* MatHeadlight = LoadObject<UMaterialInterface>(
            nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissTunnelLight.M_SwissTunnelLight"));
        if (!MatHeadlight) MatHeadlight = MakeColorMat(FLinearColor(1.0f, 0.96f, 0.85f));
        UMaterialInterface* MatTaillight = MakeColorMat(FLinearColor(0.92f, 0.04f, 0.03f));

        auto SetupISM = [](UInstancedStaticMeshComponent* Comp, UStaticMesh* Mesh, UMaterialInterface* Mat)
        {
            if (Comp && Mesh)
            {
                Comp->SetStaticMesh(Mesh);
                if (Mat) Comp->SetMaterial(0, Mat);
            }
        };

        SetupISM(CarBodySilverISM, Cube, MatSilver);
        SetupISM(CarBodyDarkISM, Cube, MatDark);
        SetupISM(CarBodyWhiteISM, Cube, MatWhite);
        SetupISM(PostBusYellowISM, Cube, MatPostYellow);
        SetupISM(PostBusStripeRedISM, Cube, MatPostRed);
        SetupISM(VehicleCabinGlassISM, Cube, MatGlass);
        SetupISM(VehicleWheelISM, Cyl, MatTire);
        SetupISM(VehicleHeadlightISM, Cube, MatHeadlight);
        SetupISM(VehicleTaillightISM, Cube, MatTaillight);
    }

    // Initialize sculpted 3D Alpine Pace-Partner Cyclist (lean 176cm / 68kg climber in cobalt-blue jersey!)
    if (PacerCyclistComp)
    {
        FAlpenRideRiderProfile PacerProfile;
        PacerProfile.HeightCm = 176.0f;
        PacerProfile.WeightKg = 68.0f;
        PacerProfile.FtpW = 285.0f;
        PacerCyclistComp->SetRiderProfile(PacerProfile);
        PacerCyclistComp->InitializeVisuals(
            FLinearColor(0.05f, 0.28f, 0.78f),
            FLinearColor(0.05f, 0.28f, 0.78f),
            false);
        PacerCyclistComp->SetCyclistVisible(false);
    }

    // Initialize Electric-Cyan PR Phantom Ghost Cyclist (scaled to the user's own height & weight via HandleProfileUpdated!)
    if (GhostCyclistComp)
    {
        FAlpenRideRiderProfile GhostProfile;
        GhostCyclistComp->SetRiderProfile(GhostProfile);
        GhostCyclistComp->InitializeVisuals(
            FLinearColor(0.0f, 0.95f, 1.0f),
            FLinearColor(0.35f, 1.0f, 1.0f),
            false);
        GhostCyclistComp->SetCyclistVisible(false);
    }

    if (GhostBeaconMesh)
    {
        if (UStaticMesh* Cube = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cube.Cube")))
        {
            GhostBeaconMesh->SetStaticMesh(Cube);
            if (UMaterialInterface* BeaconMat = MakeColorMat(FLinearColor(0.04f, 1.0f, 1.0f)))
            {
                GhostBeaconMesh->SetMaterial(0, BeaconMat);
            }
            GhostBeaconMesh->SetWorldScale3D(FVector(0.28f, 0.28f, 0.28f));
            GhostBeaconMesh->SetVisibility(false);
        }
    }

    // Build 3D Overhead Workout Section Arch geometry (multi-part GLB swiss_cycling_arch needs joining before swap)
    if (UStaticMesh* Cube = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cube.Cube")))
    {
        UMaterialInterface* PillarMat = MakeColorMat(FLinearColor(0.08f, 0.11f, 0.16f));
        WorkoutArchBeamMat = MakeColorMat(GetZoneLinearColor(2));

        if (WorkoutArchLeftPillar)
        {
            WorkoutArchLeftPillar->SetStaticMesh(Cube);
            if (PillarMat) WorkoutArchLeftPillar->SetMaterial(0, PillarMat);
            WorkoutArchLeftPillar->SetRelativeLocation(FVector(0.0f, -340.0f, 230.0f));
            WorkoutArchLeftPillar->SetRelativeScale3D(FVector(0.28f, 0.28f, 4.6f));
        }
        if (WorkoutArchRightPillar)
        {
            WorkoutArchRightPillar->SetStaticMesh(Cube);
            if (PillarMat) WorkoutArchRightPillar->SetMaterial(0, PillarMat);
            WorkoutArchRightPillar->SetRelativeLocation(FVector(0.0f, 340.0f, 230.0f));
            WorkoutArchRightPillar->SetRelativeScale3D(FVector(0.28f, 0.28f, 4.6f));
        }
        if (WorkoutArchTopBeam)
        {
            WorkoutArchTopBeam->SetStaticMesh(Cube);
            if (WorkoutArchBeamMat) WorkoutArchTopBeam->SetMaterial(0, WorkoutArchBeamMat);
            WorkoutArchTopBeam->SetRelativeLocation(FVector(0.0f, 0.0f, 455.0f));
            WorkoutArchTopBeam->SetRelativeScale3D(FVector(0.40f, 7.2f, 0.52f));
        }
        if (WorkoutArchRoot)
        {
            WorkoutArchRoot->SetVisibility(false, true);
        }
    }

    BuildWildlifeAssets();
}

void AAlpenRideLivingWorldActor::BuildWildlifeAssets()
{
    UStaticMesh* Sphere = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Sphere.Sphere"));
    UStaticMesh* Cube = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cube.Cube"));
    UStaticMesh* Cyl = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cylinder.Cylinder"));

    auto SetupMat = [](UInstancedStaticMeshComponent* Comp, UStaticMesh* Mesh, UMaterialInterface* Mat)
    {
        if (Comp && Mesh)
        {
            Comp->SetStaticMesh(Mesh);
            if (Mat) Comp->SetMaterial(0, Mat);
        }
    };

    // Matte natural Alpine feather & coat palettes (zero neon shine)
    UMaterialInterface* FeatherMat = MakeColorMat(FLinearColor(0.055f, 0.050f, 0.048f));
    UMaterialInterface* BraunviehMat = MakeColorMat(FLinearColor(0.24f, 0.14f, 0.085f));
    UMaterialInterface* FleckviehMat = MakeColorMat(FLinearColor(0.76f, 0.72f, 0.64f));
    UMaterialInterface* DarkHoofMat = MakeColorMat(FLinearColor(0.06f, 0.055f, 0.052f));
    UMaterialInterface* BrassBellMat = MakeColorMat(FLinearColor(0.84f, 0.64f, 0.16f));
    UMaterialInterface* WoolMat = MakeColorMat(FLinearColor(0.82f, 0.80f, 0.75f));

    SetupMat(BirdBodyISM, Sphere, FeatherMat);
    SetupMat(BirdWingLISM, Cube, FeatherMat);
    SetupMat(BirdWingRISM, Cube, FeatherMat);
    SetupMat(CowBodyBrownISM, Sphere, BraunviehMat);
    SetupMat(CowBodyCreamISM, Sphere, FleckviehMat);
    SetupMat(AnimalHeadBrownISM, Sphere, BraunviehMat);
    SetupMat(AnimalHeadCreamISM, Sphere, FleckviehMat);
    SetupMat(AnimalLegDarkISM, Cyl, DarkHoofMat);
    SetupMat(CowBellBrassISM, Cyl, BrassBellMat);
    SetupMat(SheepBodyWhiteISM, Sphere, WoolMat);
}

void AAlpenRideLivingWorldActor::ClearAllWildlifeInstances()
{
    auto ClearOne = [](UInstancedStaticMeshComponent* Comp)
    {
        if (Comp && Comp->GetInstanceCount() > 0) Comp->ClearInstances();
    };
    ClearOne(BirdBodyISM);
    ClearOne(BirdWingLISM);
    ClearOne(BirdWingRISM);
    ClearOne(CowBodyBrownISM);
    ClearOne(CowBodyCreamISM);
    ClearOne(AnimalHeadBrownISM);
    ClearOne(AnimalHeadCreamISM);
    ClearOne(AnimalLegDarkISM);
    ClearOne(CowBellBrassISM);
    ClearOne(SheepBodyWhiteISM);
}

void AAlpenRideLivingWorldActor::SeedBirdsAroundRider(double CenterDistM)
{
    Birds.Reset(18);
    if (RouteTotalDistanceM < 80.0) return;

    // Two soaring thermal flocks of buzzards / Alpine choughs ahead (10 birds total)
    for (int32 f = 0; f < 2; ++f)
    {
        const double AnchorD = FMath::Clamp(CenterDistM + 105.0 + f * 155.0, 20.0, FMath::Max(30.0, RouteTotalDistanceM - 20.0));
        const float AnchorLat = (f == 0) ? -22.0f : 34.0f;
        for (int32 b = 0; b < 5; ++b)
        {
            FAlpineBird Bird;
            Bird.AnchorDistM = AnchorD;
            Bird.AnchorLatM = AnchorLat + (b - 2) * 5.0f;
            Bird.HeightM = 30.0f + f * 16.0f + (b * 4.5f);
            Bird.OrbitRadiusM = 20.0f + b * 6.5f;
            Bird.OrbitSpeedRad = (f == 0 ? 0.34f : -0.29f) * (0.90f + 0.05f * b);
            Bird.PhaseRad = b * 1.256f + f * 0.9f;
            Bird.WingSpanM = 1.65f + (b % 3) * 0.28f;
            Bird.FlapFreqHz = 3.4f + (b % 3) * 0.45f;
            Bird.Species = 0;
            Birds.Add(Bird);
        }
    }

    // One darting meadow swallow/songbird flock (8 nimble birds weaving lower above pastures)
    const double SwAnchor = FMath::Clamp(CenterDistM + 68.0, 15.0, FMath::Max(25.0, RouteTotalDistanceM - 15.0));
    for (int32 b = 0; b < 8; ++b)
    {
        FAlpineBird Bird;
        Bird.AnchorDistM = SwAnchor;
        Bird.AnchorLatM = -8.0f + (b % 4) * 4.2f;
        Bird.HeightM = 9.0f + (b % 3) * 3.8f;
        Bird.OrbitRadiusM = 11.0f + (b % 4) * 3.2f;
        Bird.OrbitSpeedRad = 0.72f + (b % 3) * 0.11f;
        Bird.PhaseRad = b * 0.785f;
        Bird.WingSpanM = 0.72f + (b % 2) * 0.12f;
        Bird.FlapFreqHz = 7.4f + (b % 3) * 0.9f;
        Bird.Species = 1;
        Birds.Add(Bird);
    }
}

void AAlpenRideLivingWorldActor::UpdateBirds(float DeltaTime)
{
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!RB || !BirdBodyISM || !BirdWingLISM || !BirdWingRISM) return;

    const bool bIsNight = (CurrentTimeOfDayHours < 6.2f || CurrentTimeOfDayHours > 20.4f);
    if (bIsNight)
    {
        if (BirdBodyISM->GetInstanceCount() > 0) BirdBodyISM->ClearInstances();
        if (BirdWingLISM->GetInstanceCount() > 0) BirdWingLISM->ClearInstances();
        if (BirdWingRISM->GetInstanceCount() > 0) BirdWingRISM->ClearInstances();
        return;
    }

    if (Birds.Num() == 0)
    {
        SeedBirdsAroundRider(RiderDistanceM);
    }

    // Recycle flocks ahead once the rider passes behind them
    for (FAlpineBird& Bird : Birds)
    {
        if (Bird.AnchorDistM < RiderDistanceM - 95.0)
        {
            const double JumpAhead = (Bird.Species == 0) ? 310.0 : 195.0;
            Bird.AnchorDistM = FMath::Clamp(RiderDistanceM + JumpAhead, 20.0, FMath::Max(30.0, RouteTotalDistanceM - 20.0));
        }
    }

    TArray<FTransform> BodyX, WingLX, WingRX;
    BodyX.Reserve(Birds.Num());
    WingLX.Reserve(Birds.Num());
    WingRX.Reserve(Birds.Num());

    for (int32 i = 0; i < Birds.Num(); ++i)
    {
        const FAlpineBird& B = Birds[i];
        FVector Pos, Fwd, Right;
        float HalfWCm = 250.0f;
        FString RoadClass, Surface, Structure;
        double EleM = 500.0;
        if (!RB->SampleRouteFrame(B.AnchorDistM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM))
        {
            continue;
        }

        const float Theta = B.PhaseRad + WildlifeTimeSec * B.OrbitSpeedRad;
        const float CosT = FMath::Cos(Theta);
        const float SinT = FMath::Sin(Theta);
        const float BobM = (B.Species == 0)
            ? FMath::Sin(WildlifeTimeSec * 0.55f + i * 1.1f) * 2.8f
            : FMath::Sin(WildlifeTimeSec * 1.9f + i * 0.9f) * 2.2f;

        const FVector Anchor = Pos + Right * (B.AnchorLatM * 100.0f) + FVector(0.0, 0.0, (B.HeightM + BobM) * 100.0f);
        const FVector OrbitOffset = (Fwd * CosT + Right * SinT) * (B.OrbitRadiusM * 100.0f);
        const FVector BirdPos = Anchor + OrbitOffset;

        // Forward tangent of orbit (flip sign with OrbitSpeedRad direction)
        const float DirSign = (B.OrbitSpeedRad >= 0.0f) ? 1.0f : -1.0f;
        const FVector Tan = ((-Fwd * SinT + Right * CosT) * DirSign).GetSafeNormal();
        const float PitchDeg = (B.Species == 0)
            ? FMath::Cos(WildlifeTimeSec * 0.55f + i * 1.1f) * 5.0f
            : FMath::Cos(WildlifeTimeSec * 1.9f + i * 0.9f) * 10.0f;
        const float BankDeg = DirSign * (B.Species == 0 ? 22.0f : 32.0f);
        const FRotator BirdRot(PitchDeg, Tan.Rotation().Yaw, BankDeg);
        const FQuat BirdQ = BirdRot.Quaternion();

        // Natural soar-and-flap cycle: soaring hawks glide ~65% of the time with gentle dihedral!
        float WingDeg = 8.0f;
        if (B.Species == 0)
        {
            const float Cycle = FMath::Fmod(WildlifeTimeSec * 0.30f + i * 0.73f, 1.0f);
            if (Cycle < 0.32f)
            {
                WingDeg = 6.0f + FMath::Sin(WildlifeTimeSec * B.FlapFreqHz * 2.0f * PI + i) * 34.0f;
            }
            else
            {
                WingDeg = 9.0f + FMath::Sin(WildlifeTimeSec * 1.1f + i) * 3.5f;
            }
        }
        else
        {
            WingDeg = FMath::Sin(WildlifeTimeSec * B.FlapFreqHz * 2.0f * PI + i * 0.8f) * 42.0f;
        }

        const float SpanCm = B.WingSpanM * 100.0f;
        const float HalfWingCm = SpanCm * 0.5f;
        const float ChordCm = SpanCm * 0.17f;
        const float BodyLenCm = SpanCm * 0.36f;

        BodyX.Add(FTransform(BirdQ, BirdPos, FVector(BodyLenCm * 0.01f, ChordCm * 0.0042f, ChordCm * 0.0040f)));

        const FQuat WingLQ = BirdQ * FRotator(0.0f, 10.0f, -WingDeg).Quaternion();
        const FQuat WingRQ = BirdQ * FRotator(0.0f, -10.0f, WingDeg).Quaternion();
        const FVector WingLPos = BirdPos + WingLQ.RotateVector(FVector(0.0, -HalfWingCm * 0.52f, 0.0));
        const FVector WingRPos = BirdPos + WingRQ.RotateVector(FVector(0.0, HalfWingCm * 0.52f, 0.0));
        const FVector WingScale(ChordCm * 0.01f, HalfWingCm * 0.01f, 0.018f * B.WingSpanM);

        WingLX.Add(FTransform(WingLQ, WingLPos, WingScale));
        WingRX.Add(FTransform(WingRQ, WingRPos, WingScale));
    }

    BirdBodyISM->ClearInstances();
    BirdWingLISM->ClearInstances();
    BirdWingRISM->ClearInstances();
    if (BodyX.Num() > 0)
    {
        BirdBodyISM->AddInstances(BodyX, false);
        BirdWingLISM->AddInstances(WingLX, false);
        BirdWingRISM->AddInstances(WingRX, false);
    }
}

void AAlpenRideLivingWorldActor::UpdateAnimals(float DeltaTime)
{
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    UWorld* World = GetWorld();
    if (!RB || !World || !CowBodyBrownISM || !CowBodyCreamISM || !SheepBodyWhiteISM) return;

    if (!bShowCows)
    {
        if (CowBodyBrownISM->GetInstanceCount() > 0) CowBodyBrownISM->ClearInstances();
        if (CowBodyCreamISM->GetInstanceCount() > 0) CowBodyCreamISM->ClearInstances();
        if (AnimalHeadBrownISM && AnimalHeadBrownISM->GetInstanceCount() > 0) AnimalHeadBrownISM->ClearInstances();
        if (AnimalHeadCreamISM && AnimalHeadCreamISM->GetInstanceCount() > 0) AnimalHeadCreamISM->ClearInstances();
        if (AnimalLegDarkISM && AnimalLegDarkISM->GetInstanceCount() > 0) AnimalLegDarkISM->ClearInstances();
        if (CowBellBrassISM && CowBellBrassISM->GetInstanceCount() > 0) CowBellBrassISM->ClearInstances();
        if (SheepBodyWhiteISM->GetInstanceCount() > 0) SheepBodyWhiteISM->ClearInstances();
        return;
    }

    // Detect floating-origin rebases even when rider distance barely moved
    const TArray<FVector>& Centers = RB->GetCachedRoadCenters();
    if (Centers.Num() > 0)
    {
        if (!bHasTrackedRoadOrigin || FVector::DistSquared(Centers[0], TrackedRoadOriginPt) > 10000.0 * 10000.0)
        {
            bHasTrackedRoadOrigin = true;
            TrackedRoadOriginPt = Centers[0];
            Animals.Reset();
            HerdSlotNextMember.Reset();
            HerdSlotHitCount.Reset();
            HerdSlotRetries.Reset();
            HerdSlotRetryAfterSec.Reset();
            LastHerdSeedSlot = INDEX_NONE;
            ClearAllWildlifeInstances();
        }
    }

    // Prune animals far away OR standing inside newly streamed water polygons!
    const int32 RiderSlot = FMath::FloorToInt(RiderDistanceM / 95.0);
    if (Animals.Num() > 0)
    {
        FVector RiderPos, RiderFwd, RiderRight;
        float DummyW = 250.0f;
        FString RC, Surf, Str;
        double REle = 500.0;
        const bool bHaveRiderPos = RB->SampleRouteFrame(RiderDistanceM, RiderPos, RiderFwd, RiderRight, DummyW, RC, Surf, Str, REle);
        Animals.RemoveAll([&](const FAlpineAnimal& A)
        {
            if (bHaveRiderPos && FVector::DistSquared2D(A.GroundPos, RiderPos) > 42000.0 * 42000.0)
            {
                return true;
            }
            return RB->IsPointInOrNearWater(A.GroundPos, 400.0f);
        });
    }

    // Wait until water polygons finish streaming so we never spawn livestock into lakes/rivers blind after a teleport
    const bool bCanProbeNewHerds = RB->IsWaterSettled();
    const double NowSec = static_cast<double>(WildlifeTimeSec);

    // Incrementally try placing grazing herds along slots [-1 .. +4] around rider (~95 m spacing, max 4 raycasts/frame)
    int32 TracesThisTick = 0;
    FCollisionQueryParams QP(SCENE_QUERY_STAT(AlpenRideAnimalGround), true, this);
    QP.bReturnPhysicalMaterial = false;
    const int32 MaxSlot = FMath::FloorToInt(RouteTotalDistanceM / 95.0);
    for (int32 Slot = FMath::Max(1, RiderSlot - 1); bCanProbeNewHerds && Slot <= FMath::Min(MaxSlot - 1, RiderSlot + 4) && TracesThisTick < 4; ++Slot)
    {
        if (Animals.Num() >= 28) break;
        if (const double* RetryAt = HerdSlotRetryAfterSec.Find(Slot))
        {
            if (NowSec < *RetryAt) continue;
        }

        const double SlotDistM = Slot * 95.0 + ((Slot * 29) % 23);
        FVector Pos, Fwd, Right;
        float HalfWCm = 250.0f;
        FString RoadClass, Surface, Structure;
        double EleM = 500.0;
        if (!RB->SampleRouteFrame(SlotDistM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM)) continue;
        if (Structure == TEXT("tunnel") || Structure == TEXT("bridge"))
        {
            HerdSlotNextMember.Add(Slot, 999);
            continue;
        }

        const bool bSheepHerd = (EleM >= 1150.0) && ((Slot % 2) == 0);
        const int32 HerdCount = bSheepHerd ? 4 : 3;
        int32 NextM = HerdSlotNextMember.FindRef(Slot);
        if (NextM >= HerdCount) continue;

        const float Side = ((Slot & 1) == 0) ? 1.0f : -1.0f;
        const float BaseOffM = 14.0f + ((Slot * 17) % 22);
        const int32 CenterIdx = RB->FindStationIndexNearDist(SlotDistM);
        int32& HitCount = HerdSlotHitCount.FindOrAdd(Slot);

        for (; NextM < HerdCount && TracesThisTick < 4; ++NextM)
        {
            const uint32 H = static_cast<uint32>(Slot * 73856093 ^ NextM * 19349663);
            const float AlongM = ((H & 0xFFu) / 255.0f - 0.5f) * 18.0f;
            const float LatM = BaseOffM + (((H >> 8) & 0xFFu) / 255.0f) * 12.0f;
            const FVector Probe = Pos + Fwd * (AlongM * 100.0f) + Right * (Side * LatM * 100.0f);

            ++TracesThisTick;
            FHitResult Hit;
            if (!AlpenRideMath::TraceVisibleTerrain(
                    World, ACesium3DTileset::StaticClass(),
                    Probe + FVector(0.0, 0.0, 4500.0), Probe - FVector(0.0, 0.0, 4500.0),
                    Pos.Z, 1200.0, QP, Hit, true))
            {
                continue;
            }
            ++HitCount;
            if (Hit.ImpactNormal.Z < 0.80f) continue;
            if (RB->IsPointInOrNearWater(Hit.Location, 550.0f)) continue;
            if (RB->IsTooCloseToAnyRoad(Hit.Location, CenterIdx, 420.0f)) continue;

            FAlpineAnimal A;
            A.GroundPos = Hit.Location;
            A.YawDeg = ((H >> 16) & 0xFFu) / 255.0f * 360.0f;
            A.Scale = bSheepHerd
                ? (0.90f + ((H >> 24) & 0x1Fu) / 31.0f * 0.24f)
                : (0.92f + ((H >> 24) & 0x1Fu) / 31.0f * 0.22f);
            A.GrazePhase = ((H >> 12) & 0xFFu) / 255.0f * 6.283f;
            A.GrazeSpeed = 0.25f + (NextM % 3) * 0.09f;
            A.Kind = bSheepHerd ? 2 : static_cast<uint8>((H >> 4) & 1u);
            Animals.Add(A);
        }

        if (NextM >= HerdCount && HitCount == 0)
        {
            // Zero Cesium terrain hits (tiles likely still streaming after a jump): retry up to 3 times!
            int32& Retries = HerdSlotRetries.FindOrAdd(Slot);
            if (Retries < 3)
            {
                ++Retries;
                HerdSlotNextMember.Add(Slot, 0);
                HerdSlotRetryAfterSec.Add(Slot, NowSec + 1.5);
            }
            else
            {
                HerdSlotNextMember.Add(Slot, HerdCount);
            }
        }
        else
        {
            HerdSlotNextMember.Add(Slot, NextM);
        }
    }

    // Rebuild lightweight animal ISMs at ~15 Hz so grazing head nods stay smooth with near-zero GameThread cost
    AnimalUpdateAccumSec += DeltaTime;
    if (AnimalUpdateAccumSec < 0.066f && CowBodyBrownISM->GetInstanceCount() + CowBodyCreamISM->GetInstanceCount() + SheepBodyWhiteISM->GetInstanceCount() > 0)
    {
        return;
    }
    AnimalUpdateAccumSec = 0.0f;

    TArray<FTransform> CowBrX, CowCrX, HeadBrX, HeadCrX, LegX, BellX, SheepX;
    for (const FAlpineAnimal& A : Animals)
    {
        const FQuat BaseQ(FVector::UpVector, FMath::DegreesToRadians(A.YawDeg));
        const float S = A.Scale;
        const float Graze = 0.5f + 0.5f * FMath::Sin(WildlifeTimeSec * A.GrazeSpeed * 2.0f * PI + A.GrazePhase);

        if (A.Kind == 2) // Alpine woolly sheep
        {
            const FVector BodyPos = A.GroundPos + FVector(0.0, 0.0, 62.0 * S);
            SheepX.Add(FTransform(BaseQ, BodyPos, FVector(1.05f * S, 0.56f * S, 0.54f * S)));

            const FVector HeadLoc = BodyPos + BaseQ.RotateVector(FVector(58.0 * S, 0.0, FMath::Lerp(14.0, -34.0, Graze) * S));
            HeadCrX.Add(FTransform(BaseQ * FRotator(FMath::Lerp(5.0f, 45.0f, Graze), 0.0f, 0.0f).Quaternion(), HeadLoc, FVector(0.34f * S, 0.24f * S, 0.26f * S)));

            for (int32 lx = -1; lx <= 1; lx += 2)
            {
                for (int32 ly = -1; ly <= 1; ly += 2)
                {
                    const FVector LegPos = A.GroundPos + BaseQ.RotateVector(FVector(lx * 30.0 * S, ly * 16.0 * S, 26.0 * S));
                    LegX.Add(FTransform(BaseQ, LegPos, FVector(0.08f * S, 0.08f * S, 0.54f * S)));
                }
            }
        }
        else // Swiss Braunvieh (0) or Fleckvieh (1) cow with nodding head & brass cowbell!
        {
            const FVector BodyPos = A.GroundPos + FVector(0.0, 0.0, 126.0 * S);
            const FTransform BodyXf(BaseQ, BodyPos, FVector(2.15f * S, 0.90f * S, 0.92f * S));
            const FVector HeadLoc = BodyPos + BaseQ.RotateVector(FVector(122.0 * S, 0.0, FMath::Lerp(22.0, -68.0, Graze) * S));
            const FTransform HeadXf(BaseQ * FRotator(FMath::Lerp(-5.0f, 42.0f, Graze), 0.0f, 0.0f).Quaternion(), HeadLoc, FVector(0.62f * S, 0.42f * S, 0.44f * S));
            if (A.Kind == 0)
            {
                CowBrX.Add(BodyXf);
                HeadBrX.Add(HeadXf);
            }
            else
            {
                CowCrX.Add(BodyXf);
                HeadCrX.Add(HeadXf);
            }

            // Iconic brass Swiss cowbell dangling beneath the cow's neck!
            const FVector BellPos = BodyPos + BaseQ.RotateVector(FVector(94.0 * S, 0.0, FMath::Lerp(-36.0, -78.0, Graze) * S));
            BellX.Add(FTransform(BaseQ * FRotator(FMath::Sin(WildlifeTimeSec * 2.2f + A.GrazePhase) * 8.0f, 0.0f, 0.0f).Quaternion(), BellPos, FVector(0.11f * S, 0.13f * S, 0.18f * S)));

            for (int32 lx = -1; lx <= 1; lx += 2)
            {
                for (int32 ly = -1; ly <= 1; ly += 2)
                {
                    const FVector LegPos = A.GroundPos + BaseQ.RotateVector(FVector(lx * 64.0 * S, ly * 28.0 * S, 50.0 * S));
                    LegX.Add(FTransform(BaseQ, LegPos, FVector(0.14f * S, 0.14f * S, 1.02f * S)));
                }
            }
        }
    }

    auto ApplyBatch = [](UInstancedStaticMeshComponent* Comp, const TArray<FTransform>& Xforms)
    {
        if (!Comp) return;
        Comp->ClearInstances();
        if (Xforms.Num() > 0) Comp->AddInstances(Xforms, false);
    };
    ApplyBatch(CowBodyBrownISM, CowBrX);
    ApplyBatch(CowBodyCreamISM, CowCrX);
    ApplyBatch(AnimalHeadBrownISM, HeadBrX);
    ApplyBatch(AnimalHeadCreamISM, HeadCrX);
    ApplyBatch(AnimalLegDarkISM, LegX);
    ApplyBatch(CowBellBrassISM, BellX);
    ApplyBatch(SheepBodyWhiteISM, SheepX);
}

void AAlpenRideLivingWorldActor::BeginPlay()
{
    Super::BeginPlay();
    BuildAssetsAndPacerMesh();

    if (UGameInstance* GI = GetGameInstance())
    {
        if (UAlpenRideBridgeSubsystem* Bridge = GI->GetSubsystem<UAlpenRideBridgeSubsystem>())
        {
            Bridge->OnRouteLoaded.AddUObject(this, &AAlpenRideLivingWorldActor::HandleRouteLoaded);
            Bridge->OnRiderPoseUpdated.AddUObject(this, &AAlpenRideLivingWorldActor::HandlePoseUpdated);
            Bridge->OnWeatherUpdated.AddUObject(this, &AAlpenRideLivingWorldActor::HandleWeatherUpdated);
            Bridge->OnRiderProfileUpdated.AddUObject(this, &AAlpenRideLivingWorldActor::HandleProfileUpdated);
            if (Bridge->HasActiveRoute())
            {
                HandleRouteLoaded(Bridge->GetActiveRoute());
            }
            HandleProfileUpdated(Bridge->GetLatestProfile());
        }
    }
}

void AAlpenRideLivingWorldActor::SeedTrafficAroundRider(double CenterDistM)
{
    Vehicles.Reset(14);
    for (int32 i = 0; i < 14; ++i)
    {
        FSwissTrafficVehicle V;
        // Spread traffic organically across [-550m .. +1,150m] around rider
        const double OffsetM = -520.0 + static_cast<double>(i) * 124.0 + ((i % 3) * 17.0);
        V.DistanceM = FMath::Clamp(CenterDistM + OffsetM, 10.0, FMath::Max(20.0, RouteTotalDistanceM - 10.0));
        V.Direction = (i % 3 == 0) ? 1.0f : -1.0f; // Mostly natural oncoming Swiss valley/pass traffic + occasional overtaker
        V.SpeedMs = 11.5f + static_cast<float>((i * 7) % 7) * 1.15f;
        // 1 iconic Swiss PostBus per 7 vehicles; mix of Silver (0), Anthracite (1), Alpine Blue (4), White Sprinter Van (2)!
        V.Style = (i == 4 || i == 11) ? 3 : static_cast<uint8>((i % 4 == 3) ? 4 : (i % 3));
        if (V.Style == 3)
        {
            V.SpeedMs = 10.2f;
            V.Direction = -1.0f;
        }
        Vehicles.Add(V);
    }
}

void AAlpenRideLivingWorldActor::HandleRouteLoaded(const FAlpenRideRouteData& Route)
{
    RouteTotalDistanceM = Route.TotalDistanceM;
    bHasRoute = Route.Stations.Num() >= 2 && RouteTotalDistanceM > 50.0;
    RiderDistanceM = 0.0;
    PacerDistanceM = FMath::Min(42.0, RouteTotalDistanceM * 0.5);
    SmoothPrGhostDistM = -1.0;
    SetGhostVisible(false);
    SeedTrafficAroundRider(0.0);
    SeedBirdsAroundRider(0.0);
    Animals.Reset();
    HerdSlotNextMember.Reset();
    HerdSlotHitCount.Reset();
    HerdSlotRetries.Reset();
    HerdSlotRetryAfterSec.Reset();
    bHasTrackedRoadOrigin = false;
    ClearAllWildlifeInstances();
}

void AAlpenRideLivingWorldActor::HandlePoseUpdated(const FAlpenRideRiderPose& Pose)
{
    const bool bJump = FMath::Abs(Pose.DistanceM - RiderDistanceM) > 120.0;
    RiderDistanceM = Pose.DistanceM;
    RiderSpeedMs = Pose.SpeedMs;
    bShowTraffic = Pose.bShowTraffic;
    bShowOtherRiders = Pose.bShowOtherRiders;
    bShowCows = Pose.bShowCows;
    bShowPrGhost = Pose.bShowPrGhost && !Pose.bWorkoutActive && Pose.PrGhostDistM >= 0.0;
    TargetPrGhostDistM = Pose.PrGhostDistM;
    PrGhostSpeedMs = Pose.PrGhostSpeedMs;
    if (!bShowPrGhost)
    {
        SmoothPrGhostDistM = -1.0;
    }
    bWorkoutArchActive = Pose.bWorkoutActive && Pose.WorkoutArchDistM >= 0.0;
    WorkoutArchDistM = Pose.WorkoutArchDistM;
    if (Pose.WorkoutNextZone >= 1 && Pose.WorkoutNextZone <= 7)
    {
        if (WorkoutArchZone != Pose.WorkoutNextZone && WorkoutArchBeamMat)
        {
            WorkoutArchBeamMat->SetVectorParameterValue(TEXT("Color"), GetZoneLinearColor(Pose.WorkoutNextZone));
        }
        WorkoutArchZone = Pose.WorkoutNextZone;
    }
    if (bJump && bHasRoute)
    {
        SeedTrafficAroundRider(RiderDistanceM);
        SeedBirdsAroundRider(RiderDistanceM);
        Animals.Reset();
        HerdSlotNextMember.Reset();
    HerdSlotHitCount.Reset();
    HerdSlotRetries.Reset();
    HerdSlotRetryAfterSec.Reset();
        ClearAllWildlifeInstances();
        PacerDistanceM = FMath::Clamp(RiderDistanceM + 45.0, 5.0, FMath::Max(10.0, RouteTotalDistanceM - 5.0));
    }
}

void AAlpenRideLivingWorldActor::HandleWeatherUpdated(const FAlpenRideWeatherState& Weather)
{
    CurrentTimeOfDayHours = Weather.TimeOfDayHours;
}

void AAlpenRideLivingWorldActor::HandleProfileUpdated(const FAlpenRideRiderProfile& Profile)
{
    if (GhostCyclistComp)
    {
        GhostCyclistComp->SetRiderProfile(Profile);
    }
}

void AAlpenRideLivingWorldActor::Tick(float DeltaTime)
{
    Super::Tick(DeltaTime);
    if (!bHasRoute) return;

    if (!CachedRoadBuilder.IsValid())
    {
        if (UWorld* World = GetWorld())
        {
            for (TActorIterator<AAlpenRideRoadBuilderActor> It(World); It; ++It)
            {
                CachedRoadBuilder = *It;
                break;
            }
        }
    }
    if (!CachedRoadBuilder.IsValid()) return;

    const double LW0 = FPlatformTime::Seconds();
    const float SafeDt = FMath::Clamp(DeltaTime, 0.0f, 0.1f);
    WildlifeTimeSec += SafeDt;
    UpdateTraffic(SafeDt);
    UpdateBirds(SafeDt);
    UpdateAnimals(SafeDt);
    UpdatePacerCyclist(SafeDt);
    UpdatePrGhostCyclist(SafeDt);
    UpdateWorkoutArch();
    const double LWMs = (FPlatformTime::Seconds() - LW0) * 1000.0;
    if (LWMs >= 15.0)
    {
        UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] LivingWorldTick %.1fms"), LWMs);
    }
}

void AAlpenRideLivingWorldActor::ClearAllTrafficInstances()
{
    auto ClearOne = [](UInstancedStaticMeshComponent* Comp)
    {
        if (Comp && Comp->GetInstanceCount() > 0) Comp->ClearInstances();
    };
    ClearOne(CarBodySilverISM);
    ClearOne(CarBodyDarkISM);
    ClearOne(CarBodyBlueISM);
    ClearOne(CarBodyWhiteISM);
    ClearOne(PostBusYellowISM);
    ClearOne(PostBusStripeRedISM);
    ClearOne(VehicleCabinGlassISM);
    ClearOne(VehicleWheelISM);
    ClearOne(VehicleHeadlightISM);
    ClearOne(VehicleTaillightISM);
    if (TrafficHeadlightA) TrafficHeadlightA->SetIntensity(0.0f);
    if (TrafficHeadlightB) TrafficHeadlightB->SetIntensity(0.0f);
}

void AAlpenRideLivingWorldActor::UpdateTraffic(float DeltaTime)
{
    if (!bShowTraffic)
    {
        ClearAllTrafficInstances();
        return;
    }
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!RB || Vehicles.Num() == 0) return;

    TArray<FTransform> SilverX, DarkX, BlueX, WhiteX, BusX, BusStripeX, GlassX, WheelX, HeadX, TailX;
    const bool bLightsOnGlobal = (CurrentTimeOfDayHours < 7.0f || CurrentTimeOfDayHours > 19.2f);
    struct FBeamCand { double DistAbs; FVector Pos; FRotator Rot; };
    TArray<FBeamCand> BeamCands;

    for (FSwissTrafficVehicle& V : Vehicles)
    {
        V.DistanceM += static_cast<double>(V.Direction * V.SpeedMs * DeltaTime);

        // Recycle smoothly into active corridor [-600m .. +1,250m] around cyclist (hide instead of piling up at ends)
        if (V.DistanceM < RiderDistanceM - 620.0)
        {
            const double Candidate = RiderDistanceM + 950.0 + FMath::Fmod(V.SpeedMs * 31.0, 260.0);
            V.DistanceM = (RouteTotalDistanceM > 100.0 && Candidate > RouteTotalDistanceM - 5.0)
                ? FMath::Fmod(Candidate, RouteTotalDistanceM - 10.0) + 5.0
                : Candidate;
        }
        else if (V.DistanceM > RiderDistanceM + 1280.0)
        {
            const double Candidate = RiderDistanceM - 480.0 - FMath::Fmod(V.SpeedMs * 19.0, 120.0);
            V.DistanceM = (RouteTotalDistanceM > 100.0 && Candidate < 5.0)
                ? RouteTotalDistanceM - 5.0 - FMath::Fmod(-Candidate, RouteTotalDistanceM - 10.0)
                : Candidate;
        }

        // Stay cleanly clear of cyclist longitudinal overlap on same-lane overtakes
        const double RelDistM = V.DistanceM - RiderDistanceM;
        if (FMath::Abs(RelDistM) < 7.5 && V.Direction > 0.0f) continue;

        FVector Pos, Fwd, Right;
        float HalfWCm = 300.0f;
        FString RoadClass, Surface, Structure;
        double EleM = 500.0;
        if (!RB->SampleRouteFrame(V.DistanceM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM))
        {
            continue;
        }

        // Only spawn Swiss vehicles on genuine paved multi-lane/cantonal/pass roads (keep narrow agricultural lanes peaceful!)
        const bool bIsPostBus = (V.Style == 3);
        const bool bPavedSurface = (Surface != TEXT("gravel") && Surface != TEXT("cobblestone"));
        const bool bMajorClass =
            RoadClass == TEXT("motorway") || RoadClass == TEXT("trunk") ||
            RoadClass == TEXT("primary") || RoadClass == TEXT("secondary") ||
            RoadClass == TEXT("tertiary") || RoadClass == TEXT("unclassified");
        const bool bAllowPassBus = bIsPostBus && bPavedSurface && EleM > 1100.0 && HalfWCm >= 220.0f;
        if (!bAllowPassBus && (!bMajorClass || !bPavedSurface || HalfWCm < 255.0f))
        {
            continue;
        }

        // Smooth lateral overtake blend across [34m..52m] instead of single-frame snap at 42m
        const float NormalLane = FMath::Max(65.0f, HalfWCm * 0.32f);
        const float PassLane = -FMath::Max(95.0f, HalfWCm * 0.34f);
        const float PassAlpha = 1.0f - FMath::SmoothStep(34.0f, 52.0f, static_cast<float>(FMath::Abs(RelDistM)));
        const float LaneLatCm = (V.Direction < 0.0f)
            ? -FMath::Max(125.0f, HalfWCm * 0.48f)
            : FMath::Lerp(NormalLane, PassLane, PassAlpha);

        const FVector TravelFwd = (V.Direction >= 0.0f) ? Fwd : -Fwd;
        const FVector TravelRight = (V.Direction >= 0.0f) ? Right : -Right;
        const FRotator VehRot = TravelFwd.Rotation();
        const FQuat VehQ = VehRot.Quaternion();
        const FVector GroundCenter = Pos + Right * LaneLatCm;

        const bool bLightsOn = bLightsOnGlobal || (Structure == TEXT("tunnel"));

        if (bUsingSculptedVehicles)
        {
            const FTransform VehXform(VehQ, GroundCenter, FVector(1.0f));
            if (bIsPostBus)           BusX.Add(VehXform);
            else if (V.Style == 2)    WhiteX.Add(VehXform);
            else if (V.Style == 4)    BlueX.Add(VehXform);
            else if (V.Style == 1)    DarkX.Add(VehXform);
            else                      SilverX.Add(VehXform);

            if (bLightsOn && FMath::Abs(RelDistM) < 260.0)
            {
                const float NoseOff = bIsPostBus ? 520.0f : (V.Style == 2 ? 270.0f : 225.0f);
                const float BeamZ = bIsPostBus ? 92.0f : (V.Style == 2 ? 88.0f : 72.0f);
                FRotator BeamRot = TravelFwd.Rotation();
                BeamRot.Pitch -= 4.5f;
                BeamCands.Add({ FMath::Abs(RelDistM), GroundCenter + TravelFwd * NoseOff + FVector(0, 0, BeamZ), BeamRot });
            }
            continue;
        }

        if (bIsPostBus)
        {
            // Iconic Swiss Yellow PostAuto / PostBus (~9.6m long x 2.45m wide x 3.1m tall)
            const FVector BodyPos = GroundCenter + FVector(0, 0, 178.0);
            BusX.Add(FTransform(VehQ, BodyPos, FVector(9.6f, 2.45f, 2.75f)));
            BusStripeX.Add(FTransform(VehQ, GroundCenter + FVector(0, 0, 108.0), FVector(9.64f, 2.48f, 0.24f)));
            GlassX.Add(FTransform(VehQ, GroundCenter + FVector(0, 0, 224.0), FVector(9.66f, 2.49f, 1.05f)));
            // 4 large bus wheels
            for (const float XOff : { -310.0f, 305.0f })
                for (const float YOff : { -118.0f, 118.0f })
                {
                    const FVector WPos = GroundCenter + TravelFwd * XOff + TravelRight * YOff + FVector(0, 0, 48.0);
                    WheelX.Add(FTransform(VehQ * FQuat(FRotator(0.0f, 0.0f, 90.0f)), WPos, FVector(0.95f, 0.95f, 0.28f)));
                }
            // Front headlights & rear taillights
            for (const float YOff : { -92.0f, 92.0f })
            {
                if (bLightsOn)
                {
                    HeadX.Add(FTransform(VehQ, GroundCenter + TravelFwd * 482.0f + TravelRight * YOff + FVector(0, 0, 88.0), FVector(0.08f, 0.30f, 0.16f)));
                }
                TailX.Add(FTransform(VehQ, GroundCenter - TravelFwd * 482.0f + TravelRight * YOff + FVector(0, 0, 92.0), FVector(0.08f, 0.28f, 0.18f)));
            }
        }
        else if (V.Style == 2)
        {
            // White Swiss delivery/utility van (~5.3m long x 2.0m wide x 2.25m tall)
            WhiteX.Add(FTransform(VehQ, GroundCenter + FVector(0, 0, 128.0), FVector(5.3f, 2.02f, 1.88f)));
            GlassX.Add(FTransform(VehQ, GroundCenter + TravelFwd * 155.0f + FVector(0, 0, 165.0), FVector(1.55f, 2.05f, 0.72f)));
            for (const float XOff : { -165.0f, 168.0f })
                for (const float YOff : { -96.0f, 96.0f })
                {
                    const FVector WPos = GroundCenter + TravelFwd * XOff + TravelRight * YOff + FVector(0, 0, 36.0);
                    WheelX.Add(FTransform(VehQ * FQuat(FRotator(0.0f, 0.0f, 90.0f)), WPos, FVector(0.72f, 0.72f, 0.22f)));
                }
            for (const float YOff : { -74.0f, 74.0f })
            {
                if (bLightsOn)
                {
                    HeadX.Add(FTransform(VehQ, GroundCenter + TravelFwd * 267.0f + TravelRight * YOff + FVector(0, 0, 76.0), FVector(0.06f, 0.26f, 0.14f)));
                }
                TailX.Add(FTransform(VehQ, GroundCenter - TravelFwd * 267.0f + TravelRight * YOff + FVector(0, 0, 80.0), FVector(0.06f, 0.22f, 0.22f)));
            }
        }
        else
        {
            // Sleek European passenger sedan / station wagon (~4.55m long x 1.84m wide)
            TArray<FTransform>& BodyList = (V.Style == 0) ? SilverX : DarkX;
            BodyList.Add(FTransform(VehQ, GroundCenter + FVector(0, 0, 68.0), FVector(4.55f, 1.84f, 0.74f)));
            BodyList.Add(FTransform(VehQ, GroundCenter - TravelFwd * 22.0f + FVector(0, 0, 122.0), FVector(2.45f, 1.58f, 0.56f)));
            GlassX.Add(FTransform(VehQ, GroundCenter - TravelFwd * 18.0f + FVector(0, 0, 122.0), FVector(2.50f, 1.61f, 0.44f)));
            for (const float XOff : { -138.0f, 142.0f })
                for (const float YOff : { -88.0f, 88.0f })
                {
                    const FVector WPos = GroundCenter + TravelFwd * XOff + TravelRight * YOff + FVector(0, 0, 33.0);
                    WheelX.Add(FTransform(VehQ * FQuat(FRotator(0.0f, 0.0f, 90.0f)), WPos, FVector(0.66f, 0.66f, 0.21f)));
                }
            for (const float YOff : { -68.0f, 68.0f })
            {
                if (bLightsOn)
                {
                    HeadX.Add(FTransform(VehQ, GroundCenter + TravelFwd * 229.0f + TravelRight * YOff + FVector(0, 0, 68.0), FVector(0.06f, 0.26f, 0.12f)));
                }
                TailX.Add(FTransform(VehQ, GroundCenter - TravelFwd * 229.0f + TravelRight * YOff + FVector(0, 0, 72.0), FVector(0.06f, 0.26f, 0.12f)));
            }
        }
    }

    auto ApplyISM = [](UInstancedStaticMeshComponent* Comp, const TArray<FTransform>& Xforms)
    {
        if (!Comp) return;
        const int32 Existing = Comp->GetInstanceCount();
        const int32 Needed = Xforms.Num();
        if (Needed == 0)
        {
            if (Existing > 0) Comp->ClearInstances();
            return;
        }
        // Update instance transforms in place when counts match to avoid rebuilding ISM buffers every tick
        if (Existing == Needed)
        {
            Comp->BatchUpdateInstancesTransforms(0, Xforms, false, true, true);
        }
        else
        {
            Comp->ClearInstances();
            Comp->AddInstances(Xforms, false);
        }
    };

    ApplyISM(CarBodySilverISM, SilverX);
    ApplyISM(CarBodyDarkISM, DarkX);
    ApplyISM(CarBodyBlueISM, BlueX);
    ApplyISM(CarBodyWhiteISM, WhiteX);
    ApplyISM(PostBusYellowISM, BusX);
    ApplyISM(PostBusStripeRedISM, BusStripeX);
    ApplyISM(VehicleCabinGlassISM, GlassX);
    ApplyISM(VehicleWheelISM, WheelX);
    ApplyISM(VehicleHeadlightISM, HeadX);
    ApplyISM(VehicleTaillightISM, TailX);

    // Position the 2 closest real dynamic traffic headlight beams at night / inside tunnels!
    BeamCands.Sort([](const FBeamCand& A, const FBeamCand& B) { return A.DistAbs < B.DistAbs; });
    USpotLightComponent* Beams[2] = { TrafficHeadlightA.Get(), TrafficHeadlightB.Get() };
    for (int32 b = 0; b < 2; ++b)
    {
        if (!Beams[b]) continue;
        if (b < BeamCands.Num())
        {
            Beams[b]->SetWorldLocationAndRotation(BeamCands[b].Pos, BeamCands[b].Rot);
            Beams[b]->SetIntensity(28.0f);
        }
        else
        {
            Beams[b]->SetIntensity(0.0f);
        }
    }
}

void AAlpenRideLivingWorldActor::UpdatePacerCyclist(float DeltaTime)
{
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!RB || !PacerCyclistComp) return;
    if (!bShowOtherRiders)
    {
        PacerCyclistComp->SetCyclistVisible(false);
        return;
    }

    // Gentle pacing cyclist riding ahead on the road (~1.03x rider pace when moving, or steady 25 km/h when warming up, softly rubber-banded within -30m..+135m)
    const float BaseSpeedMs = (RiderSpeedMs > 1.5f) ? FMath::Clamp(RiderSpeedMs * 1.03f, 3.0f, 16.0f) : 7.0f;
    const double GapM = PacerDistanceM - RiderDistanceM;
    float TargetSpeedMs = BaseSpeedMs;
    if (GapM > 110.0) TargetSpeedMs *= 0.80f;
    else if (GapM < 18.0) TargetSpeedMs *= 1.15f;

    PacerDistanceM += static_cast<double>(TargetSpeedMs * DeltaTime);
    if (PacerDistanceM > RouteTotalDistanceM - 10.0)
    {
        PacerDistanceM = FMath::Max(10.0, RiderDistanceM + 25.0);
    }

    FVector Pos, Fwd, Right;
    float HalfWCm = 250.0f;
    FString RoadClass, Surface, Structure;
    double EleM = 500.0;
    if (!RB->SampleRouteFrame(PacerDistanceM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM))
    {
        PacerCyclistComp->SetCyclistVisible(false);
        return;
    }

    PacerCyclistComp->SetCyclistVisible(true);

    // Sit neatly inside the right-hand cycling strip (offset slightly from rider if side-by-side!)
    const float LatCm = FMath::Clamp(HalfWCm * 0.42f, 55.0f, 110.0f);
    const FVector BikePos = Pos + Right * LatCm + FVector(0.0, 0.0, 2.0);
    const float PacerGrade = FMath::Clamp(static_cast<float>(Fwd.Z), -0.20f, 0.20f);
    const float PacerPowerW = FMath::Clamp(190.0f + FMath::Max(0.0f, PacerGrade) * 1800.0f, 160.0f, 360.0f);
    const FString PacerPosture = (PacerGrade > 0.07f) ? TEXT("climbing") : (TargetSpeedMs > 11.5f ? TEXT("drops") : TEXT("hoods"));

    PacerCyclistComp->UpdateKinematics(
        DeltaTime,
        BikePos,
        Fwd.Rotation(),
        TargetSpeedMs,
        86.0f,
        PacerPowerW,
        PacerGrade,
        0.0f,
        PacerPosture);
}

void AAlpenRideLivingWorldActor::SetGhostVisible(bool bVisible)
{
    if (GhostCyclistComp)
    {
        GhostCyclistComp->SetCyclistVisible(bVisible);
    }
    if (GhostBeaconMesh && GhostBeaconMesh->IsVisible() != bVisible)
    {
        GhostBeaconMesh->SetVisibility(bVisible);
    }
    if (bGhostCurrentlyVisible != bVisible)
    {
        bGhostCurrentlyVisible = bVisible;
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] PR Ghost %s (ghost=%.1fm, rider=%.1fm, speed=%.1fm/s)"),
            bVisible ? TEXT("VISIBLE") : TEXT("HIDDEN"),
            SmoothPrGhostDistM,
            RiderDistanceM,
            PrGhostSpeedMs);
    }
}

void AAlpenRideLivingWorldActor::UpdatePrGhostCyclist(float DeltaTime)
{
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!RB || !GhostCyclistComp) return;

    if (!bShowPrGhost || TargetPrGhostDistM < 0.0 || TargetPrGhostDistM > RouteTotalDistanceM)
    {
        SetGhostVisible(false);
        return;
    }

    if (SmoothPrGhostDistM < 0.0 || FMath::Abs(TargetPrGhostDistM - SmoothPrGhostDistM) > 45.0)
    {
        SmoothPrGhostDistM = TargetPrGhostDistM;
    }
    else
    {
        SmoothPrGhostDistM = FMath::FInterpTo(SmoothPrGhostDistM, TargetPrGhostDistM, DeltaTime, 12.0);
    }

    FVector Pos, Fwd, Right;
    float HalfWCm = 250.0f;
    FString RoadClass, Surface, Structure;
    double EleM = 500.0;
    if (!RB->SampleRouteFrame(SmoothPrGhostDistM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM))
    {
        SetGhostVisible(false);
        return;
    }

    const bool bInRange = FMath::Abs(SmoothPrGhostDistM - RiderDistanceM) < 1200.0;
    if (!bInRange)
    {
        SetGhostVisible(false);
        return;
    }

    SetGhostVisible(true);
    // Ride cleanly ~92-112 cm left of the player's +80 cm right-hand line so the ghost is easy to spot without clipping
    const float LatCm = -FMath::Clamp(HalfWCm * 0.14f, 12.0f, 32.0f);
    const FVector BikePos = Pos + Right * LatCm + FVector(0.0, 0.0, 2.0);
    const float GhostGrade = FMath::Clamp(static_cast<float>(Fwd.Z), -0.20f, 0.20f);
    const float GhostCadence = (PrGhostSpeedMs > 1.0f) ? FMath::Clamp(66.0f + PrGhostSpeedMs * 2.2f, 62.0f, 102.0f) : 0.0f;
    const float GhostPowerW = FMath::Clamp(150.0f + FMath::Max(0.0f, GhostGrade) * 1800.0f, 110.0f, 420.0f);
    const FString GhostPosture = (GhostGrade > 0.075f) ? TEXT("climbing") : (PrGhostSpeedMs > 11.5f ? TEXT("drops") : TEXT("hoods"));

    GhostCyclistComp->UpdateKinematics(
        DeltaTime,
        BikePos,
        Fwd.Rotation(),
        PrGhostSpeedMs,
        GhostCadence,
        GhostPowerW,
        GhostGrade,
        0.0f,
        GhostPosture);

    if (GhostBeaconMesh)
    {
        GhostBeaconTimeSec += DeltaTime;
        const float BobCm = (PrGhostSpeedMs > 0.1f) ? FMath::Sin(GhostBeaconTimeSec * 4.0f) * 6.0f : 0.0f;
        GhostBeaconMesh->SetWorldLocationAndRotation(
            BikePos + FVector(0.0, 0.0, 232.0f + BobCm),
            FRotator(45.0f, FMath::Fmod(GhostBeaconTimeSec * 85.0f, 360.0f), 45.0f));
    }
}

void AAlpenRideLivingWorldActor::UpdateWorkoutArch()
{
    if (!WorkoutArchRoot) return;
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!bWorkoutArchActive || !RB || WorkoutArchDistM < 0.0 || WorkoutArchDistM > RouteTotalDistanceM)
    {
        if (WorkoutArchRoot->IsVisible())
        {
            WorkoutArchRoot->SetVisibility(false, true);
        }
        return;
    }

    FVector Pos, Fwd, Right;
    float HalfWCm = 300.0f;
    FString RoadClass, Surface, Structure;
    double EleM = 500.0;
    if (!RB->SampleRouteFrame(WorkoutArchDistM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM))
    {
        WorkoutArchRoot->SetVisibility(false, true);
        return;
    }

    const FRotator ArchRot(0.0f, Fwd.Rotation().Yaw, 0.0f);
    const float WidthScale = FMath::Clamp((HalfWCm * 2.0f + 120.0f) / 720.0f, 0.72f, 1.55f);
    WorkoutArchRoot->SetWorldLocationAndRotation(Pos, ArchRot);
    WorkoutArchRoot->SetWorldScale3D(FVector(1.0f, WidthScale, 1.0f));
    if (!WorkoutArchRoot->IsVisible())
    {
        WorkoutArchRoot->SetVisibility(true, true);
    }
}
