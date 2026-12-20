#include "AlpenRideLivingWorldActor.h"
#include "AlpenRideBridgeSubsystem.h"
#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideCyclistComponent.h"
#include "AlpenRideMathHelpers.h"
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
}

void AAlpenRideLivingWorldActor::HandlePoseUpdated(const FAlpenRideRiderPose& Pose)
{
    const bool bJump = FMath::Abs(Pose.DistanceM - RiderDistanceM) > 120.0;
    RiderDistanceM = Pose.DistanceM;
    RiderSpeedMs = Pose.SpeedMs;
    bShowTraffic = Pose.bShowTraffic;
    bShowOtherRiders = Pose.bShowOtherRiders;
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
    UpdateTraffic(SafeDt);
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
