#include "AlpenRideLivingWorldActor.h"
#include "AlpenRideBridgeSubsystem.h"
#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideMathHelpers.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Components/StaticMeshComponent.h"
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
    CarBodyWhiteISM = MakeTrafficISM(TEXT("TrafficWhiteVans"), true);
    PostBusYellowISM = MakeTrafficISM(TEXT("TrafficSwissPostBus"), true);
    PostBusStripeRedISM = MakeTrafficISM(TEXT("TrafficPostBusRedStripe"), false);
    VehicleCabinGlassISM = MakeTrafficISM(TEXT("TrafficCabinGlass"), false);
    VehicleWheelISM = MakeTrafficISM(TEXT("TrafficWheels"), false);
    VehicleHeadlightISM = MakeTrafficISM(TEXT("TrafficHeadlights"), false);
    VehicleTaillightISM = MakeTrafficISM(TEXT("TrafficTaillights"), false);

    // 3D Articulated Pacing / Ghost Cyclist hierarchy
    PacerRoot = CreateDefaultSubobject<USceneComponent>(TEXT("PacerCyclistRoot"));
    PacerRoot->SetupAttachment(Root);
    PacerRoot->SetVisibility(false, true);

    PacerRearWheel = CreateDefaultSubobject<USceneComponent>(TEXT("PacerRearWheel"));
    PacerRearWheel->SetupAttachment(PacerRoot);
    PacerRearWheel->SetRelativeLocation(FVector(-52.0f, 0.0f, 34.0f));

    PacerFrontWheel = CreateDefaultSubobject<USceneComponent>(TEXT("PacerFrontWheel"));
    PacerFrontWheel->SetupAttachment(PacerRoot);
    PacerFrontWheel->SetRelativeLocation(FVector(52.0f, 0.0f, 34.0f));

    PacerLeftThigh = CreateDefaultSubobject<USceneComponent>(TEXT("PacerLeftThigh"));
    PacerLeftThigh->SetupAttachment(PacerRoot);
    PacerLeftThigh->SetRelativeLocation(FVector(-18.0f, -11.0f, 96.0f));

    PacerLeftShin = CreateDefaultSubobject<USceneComponent>(TEXT("PacerLeftShin"));
    PacerLeftShin->SetupAttachment(PacerLeftThigh);
    PacerLeftShin->SetRelativeLocation(FVector(0.0f, 0.0f, -42.0f));

    PacerRightThigh = CreateDefaultSubobject<USceneComponent>(TEXT("PacerRightThigh"));
    PacerRightThigh->SetupAttachment(PacerRoot);
    PacerRightThigh->SetRelativeLocation(FVector(-18.0f, 11.0f, 96.0f));

    PacerRightShin = CreateDefaultSubobject<USceneComponent>(TEXT("PacerRightShin"));
    PacerRightShin->SetupAttachment(PacerRightThigh);
    PacerRightShin->SetRelativeLocation(FVector(0.0f, 0.0f, -42.0f));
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

UStaticMeshComponent* AAlpenRideLivingWorldActor::AddPacerPart(
    USceneComponent* Parent, const TCHAR* Name, const TCHAR* ShapePath,
    const FVector& RelPos, const FRotator& RelRot, const FVector& RelScale,
    UMaterialInterface* Mat)
{
    if (!Parent) return nullptr;
    UStaticMesh* Mesh = LoadObject<UStaticMesh>(nullptr, ShapePath);
    if (!Mesh) return nullptr;
    UStaticMeshComponent* Comp = NewObject<UStaticMeshComponent>(this, Name);
    Comp->SetStaticMesh(Mesh);
    Comp->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    Comp->SetCastShadow(true);
    if (Mat) Comp->SetMaterial(0, Mat);
    Comp->SetupAttachment(Parent);
    Comp->SetRelativeLocation(RelPos);
    Comp->SetRelativeRotation(RelRot);
    Comp->SetRelativeScale3D(RelScale);
    Comp->RegisterComponent();
    return Comp;
}

void AAlpenRideLivingWorldActor::BuildAssetsAndPacerMesh()
{
    if (bAssetsBuilt) return;
    bAssetsBuilt = true;

    const TCHAR* CubePath = TEXT("/Engine/BasicShapes/Cube.Cube");
    const TCHAR* CylPath = TEXT("/Engine/BasicShapes/Cylinder.Cylinder");
    const TCHAR* SpherePath = TEXT("/Engine/BasicShapes/Sphere.Sphere");

    UStaticMesh* Cube = LoadObject<UStaticMesh>(nullptr, CubePath);
    UStaticMesh* Cyl = LoadObject<UStaticMesh>(nullptr, CylPath);

    // Authentic Swiss vehicle palette (metallic Alpine silver, anthracite, crisp white van, iconic PostAuto yellow!)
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

    // Build sculpted 3D Alpine Pace-Partner Cyclist (alpine cobalt-blue jersey + white helmet so distinct from rider!)
    UMaterialInterface* MatCarbon = MakeColorMat(FLinearColor(0.045f, 0.048f, 0.055f));
    UMaterialInterface* MatPacerBlue = MakeColorMat(FLinearColor(0.05f, 0.28f, 0.74f));
    UMaterialInterface* MatBib = MakeColorMat(FLinearColor(0.05f, 0.055f, 0.07f));
    UMaterialInterface* MatSkin = MakeColorMat(FLinearColor(0.78f, 0.56f, 0.44f));

    auto BuildWheel = [&](USceneComponent* Pivot, const TCHAR* Prefix)
    {
        AddPacerPart(Pivot, *FString::Printf(TEXT("%s_Tire"), Prefix), CylPath, FVector::ZeroVector, FRotator(0.0f, 0.0f, 90.0f), FVector(0.68f, 0.68f, 0.024f), MatTire);
        AddPacerPart(Pivot, *FString::Printf(TEXT("%s_Rim"), Prefix), CylPath, FVector::ZeroVector, FRotator(0.0f, 0.0f, 90.0f), FVector(0.58f, 0.58f, 0.026f), MatCarbon);
    };
    BuildWheel(PacerRearWheel, TEXT("Pc_Rear"));
    BuildWheel(PacerFrontWheel, TEXT("Pc_Front"));

    // Road frame
    AddPacerPart(PacerRoot, TEXT("Pc_DownTube"), CylPath, FVector(18.0f, 0.0f, 58.0f), FRotator(-48.0f, 0.0f, 0.0f), FVector(0.042f, 0.034f, 0.68f), MatPacerBlue);
    AddPacerPart(PacerRoot, TEXT("Pc_TopTube"), CylPath, FVector(12.0f, 0.0f, 84.0f), FRotator(84.0f, 0.0f, 0.0f), FVector(0.034f, 0.032f, 0.58f), MatPacerBlue);
    AddPacerPart(PacerRoot, TEXT("Pc_SeatTube"), CylPath, FVector(-14.0f, 0.0f, 62.0f), FRotator(-16.0f, 0.0f, 0.0f), FVector(0.034f, 0.032f, 0.68f), MatCarbon);
    AddPacerPart(PacerRoot, TEXT("Pc_ForkL"), CylPath, FVector(46.0f, -4.5f, 58.0f), FRotator(-18.0f, 0.0f, 0.0f), FVector(0.024f, 0.018f, 0.52f), MatCarbon);
    AddPacerPart(PacerRoot, TEXT("Pc_ForkR"), CylPath, FVector(46.0f, 4.5f, 58.0f), FRotator(-18.0f, 0.0f, 0.0f), FVector(0.024f, 0.018f, 0.52f), MatCarbon);
    AddPacerPart(PacerRoot, TEXT("Pc_Handlebar"), CylPath, FVector(47.0f, 0.0f, 92.0f), FRotator(0.0f, 0.0f, 90.0f), FVector(0.026f, 0.026f, 0.42f), MatCarbon);

    // Sculpted cyclist body
    AddPacerPart(PacerRoot, TEXT("Pc_Pelvis"), SpherePath, FVector(-19.0f, 0.0f, 102.0f), FRotator(-15.0f, 0.0f, 0.0f), FVector(0.22f, 0.25f, 0.18f), MatBib);
    AddPacerPart(PacerRoot, TEXT("Pc_Waist"), SpherePath, FVector(-8.0f, 0.0f, 113.0f), FRotator(-42.0f, 0.0f, 0.0f), FVector(0.22f, 0.25f, 0.30f), MatPacerBlue);
    AddPacerPart(PacerRoot, TEXT("Pc_Chest"), SpherePath, FVector(7.0f, 0.0f, 126.0f), FRotator(-50.0f, 0.0f, 0.0f), FVector(0.25f, 0.31f, 0.36f), MatPacerBlue);
    AddPacerPart(PacerRoot, TEXT("Pc_Stripe"), CubePath, FVector(-3.0f, 0.0f, 134.0f), FRotator(-46.0f, 0.0f, 0.0f), FVector(0.016f, 0.24f, 0.055f), MatWhite);
    AddPacerPart(PacerRoot, TEXT("Pc_Head"), SpherePath, FVector(28.0f, 0.0f, 146.0f), FRotator::ZeroRotator, FVector(0.18f, 0.16f, 0.19f), MatSkin);
    AddPacerPart(PacerRoot, TEXT("Pc_Helmet"), SpherePath, FVector(27.0f, 0.0f, 151.0f), FRotator(-14.0f, 0.0f, 0.0f), FVector(0.27f, 0.19f, 0.15f), MatWhite);

    for (const float Side : { -1.0f, 1.0f })
    {
        const FString S = (Side < 0.0f) ? TEXT("L") : TEXT("R");
        AddPacerPart(PacerRoot, *FString::Printf(TEXT("Pc_ArmU_%s"), *S), CylPath, FVector(24.0f, Side * 18.0f, 120.0f), FRotator(34.0f, 0.0f, 0.0f), FVector(0.082f, 0.082f, 0.26f), MatPacerBlue);
        AddPacerPart(PacerRoot, *FString::Printf(TEXT("Pc_ArmF_%s"), *S), CylPath, FVector(40.0f, Side * 19.5f, 102.0f), FRotator(52.0f, 0.0f, 0.0f), FVector(0.068f, 0.068f, 0.25f), MatSkin);
    }

    auto BuildLeg = [&](USceneComponent* ThighP, USceneComponent* ShinP, const TCHAR* S)
    {
        AddPacerPart(ThighP, *FString::Printf(TEXT("Pc_Thigh_%s"), S), CylPath, FVector(0.0f, 0.0f, -18.0f), FRotator::ZeroRotator, FVector(0.125f, 0.115f, 0.36f), MatBib);
        AddPacerPart(ShinP, *FString::Printf(TEXT("Pc_Calf_%s"), S), CylPath, FVector(0.0f, 0.0f, -18.0f), FRotator::ZeroRotator, FVector(0.090f, 0.085f, 0.34f), MatSkin);
        AddPacerPart(ShinP, *FString::Printf(TEXT("Pc_Shoe_%s"), S), SpherePath, FVector(6.5f, 0.0f, -40.0f), FRotator::ZeroRotator, FVector(0.24f, 0.095f, 0.085f), MatWhite);
    };
    BuildLeg(PacerLeftThigh, PacerLeftShin, TEXT("L"));
    BuildLeg(PacerRightThigh, PacerRightShin, TEXT("R"));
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
            if (Bridge->HasActiveRoute())
            {
                HandleRouteLoaded(Bridge->GetActiveRoute());
            }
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
        // 1 iconic Swiss PostBus per 7 vehicles!
        V.Style = (i == 4 || i == 11) ? 3 : static_cast<uint8>(i % 3);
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
    SeedTrafficAroundRider(0.0);
}

void AAlpenRideLivingWorldActor::HandlePoseUpdated(const FAlpenRideRiderPose& Pose)
{
    const bool bJump = FMath::Abs(Pose.DistanceM - RiderDistanceM) > 120.0;
    RiderDistanceM = Pose.DistanceM;
    RiderSpeedMs = Pose.SpeedMs;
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

    const float SafeDt = FMath::Clamp(DeltaTime, 0.0f, 0.1f);
    UpdateTraffic(SafeDt);
    UpdatePacerCyclist(SafeDt);
}

void AAlpenRideLivingWorldActor::UpdateTraffic(float DeltaTime)
{
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!RB || Vehicles.Num() == 0) return;

    TArray<FTransform> SilverX, DarkX, WhiteX, BusX, BusStripeX, GlassX, WheelX, HeadX, TailX;
    const bool bLightsOnGlobal = (CurrentTimeOfDayHours < 7.0f || CurrentTimeOfDayHours > 19.2f);

    for (FSwissTrafficVehicle& V : Vehicles)
    {
        V.DistanceM += static_cast<double>(V.Direction * V.SpeedMs * DeltaTime);

        // Recycle smoothly into active corridor [-600m .. +1,250m] around cyclist!
        if (V.DistanceM < RiderDistanceM - 620.0)
        {
            V.DistanceM = FMath::Min(RouteTotalDistanceM - 5.0, RiderDistanceM + 950.0 + FMath::Fmod(V.SpeedMs * 31.0, 260.0));
        }
        else if (V.DistanceM > RiderDistanceM + 1280.0)
        {
            V.DistanceM = FMath::Max(5.0, RiderDistanceM - 480.0 - FMath::Fmod(V.SpeedMs * 19.0, 120.0));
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
        const bool bMajorClass =
            RoadClass == TEXT("motorway") || RoadClass == TEXT("trunk") ||
            RoadClass == TEXT("primary") || RoadClass == TEXT("secondary") ||
            RoadClass == TEXT("tertiary") || RoadClass == TEXT("unclassified");
        const bool bAllowPassBus = bIsPostBus && EleM > 1100.0 && HalfWCm >= 220.0f;
        if (!bAllowPassBus && (!bMajorClass || HalfWCm < 255.0f || Surface == TEXT("gravel") || Surface == TEXT("cobblestone")))
        {
            continue;
        }

        // Drive on Swiss right-hand side: oncoming (-1) sits on cyclist's left lane (-0.48*HalfW); overtaking (+1) passes cleanly on center-left (-0.12*HalfW)
        const float LaneLatCm = (V.Direction < 0.0f)
            ? -FMath::Max(125.0f, HalfWCm * 0.48f)
            : (FMath::Abs(RelDistM) < 42.0 ? -FMath::Max(95.0f, HalfWCm * 0.34f) : FMath::Max(65.0f, HalfWCm * 0.32f));

        const FVector TravelFwd = (V.Direction >= 0.0f) ? Fwd : -Fwd;
        const FVector TravelRight = (V.Direction >= 0.0f) ? Right : -Right;
        const FRotator VehRot = TravelFwd.Rotation();
        const FQuat VehQ = VehRot.Quaternion();
        const FVector GroundCenter = Pos + Right * LaneLatCm;

        const bool bLightsOn = bLightsOnGlobal || (Structure == TEXT("tunnel"));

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
        Comp->ClearInstances();
        if (Xforms.Num() > 0) Comp->AddInstances(Xforms, false);
    };

    ApplyISM(CarBodySilverISM, SilverX);
    ApplyISM(CarBodyDarkISM, DarkX);
    ApplyISM(CarBodyWhiteISM, WhiteX);
    ApplyISM(PostBusYellowISM, BusX);
    ApplyISM(PostBusStripeRedISM, BusStripeX);
    ApplyISM(VehicleCabinGlassISM, GlassX);
    ApplyISM(VehicleWheelISM, WheelX);
    ApplyISM(VehicleHeadlightISM, HeadX);
    ApplyISM(VehicleTaillightISM, TailX);
}

void AAlpenRideLivingWorldActor::UpdatePacerCyclist(float DeltaTime)
{
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!RB || !PacerRoot) return;

    // Gentle pacing cyclist riding ahead on the road (~1.04x rider pace when moving, or steady 25 km/h when warming up, softly rubber-banded within -30m..+135m)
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
        PacerRoot->SetVisibility(false, true);
        return;
    }

    if (!PacerRoot->IsVisible())
    {
        PacerRoot->SetVisibility(true, true);
    }

    // Sit neatly inside the right-hand cycling strip (offset slightly from rider if side-by-side!)
    const float LatCm = FMath::Clamp(HalfWCm * 0.42f, 55.0f, 110.0f);
    const FVector BikePos = Pos + Right * LatCm + FVector(0.0, 0.0, 2.0);
    PacerRoot->SetWorldLocationAndRotation(BikePos, Fwd.Rotation());

    // Animate spinning wheels & smooth 86 RPM pedaling cadence
    const float WheelOmegaDeg = FMath::RadiansToDegrees(TargetSpeedMs / 0.34f);
    PacerWheelDeg = FMath::Fmod(PacerWheelDeg + WheelOmegaDeg * DeltaTime, 360.0f);
    if (PacerFrontWheel) PacerFrontWheel->SetRelativeRotation(FRotator(-PacerWheelDeg, 0.0f, 0.0f));
    if (PacerRearWheel) PacerRearWheel->SetRelativeRotation(FRotator(-PacerWheelDeg, 0.0f, 0.0f));

    const float CadenceRadS = (86.0f / 60.0f) * 2.0f * PI;
    PacerCrankRad = FMath::Fmod(PacerCrankRad + CadenceRadS * DeltaTime, 2.0f * PI);
    auto PoseLeg = [](USceneComponent* Thigh, USceneComponent* Shin, float PhaseRad)
    {
        if (Thigh) Thigh->SetRelativeRotation(FRotator(28.0f + FMath::Sin(PhaseRad) * 26.0f, 0.0f, 0.0f));
        if (Shin) Shin->SetRelativeRotation(FRotator(-42.0f - FMath::Cos(PhaseRad) * 28.0f, 0.0f, 0.0f));
    };
    PoseLeg(PacerLeftThigh, PacerLeftShin, PacerCrankRad);
    PoseLeg(PacerRightThigh, PacerRightShin, PacerCrankRad + PI);
}
