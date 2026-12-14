#include "AlpenRideCameraPawn.h"
#include "AlpenRideBridgeSubsystem.h"
#include "AlpenRideRoadBuilderActor.h"
#include "CesiumGeoreference.h"
#include "Camera/CameraComponent.h"
#include "Components/SpotLightComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Engine/StaticMesh.h"
#include "Materials/MaterialInterface.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Engine/GameInstance.h"
#include "Engine/World.h"
#include "UnrealEngine.h"
#include "RHI.h"

AAlpenRideCameraPawn::AAlpenRideCameraPawn()
{
    PrimaryActorTick.bCanEverTick = true;
    AutoPossessPlayer = EAutoReceiveInput::Player0;

    USceneComponent* Root = CreateDefaultSubobject<USceneComponent>(TEXT("Root"));
    SetRootComponent(Root);

    Camera = CreateDefaultSubobject<UCameraComponent>(TEXT("RiderCamera"));
    Camera->SetupAttachment(Root);
    Camera->FieldOfView = 64.0f;

    BikeHeadlight = CreateDefaultSubobject<USpotLightComponent>(TEXT("BikeHeadlight"));
    BikeHeadlight->SetupAttachment(Camera);
    BikeHeadlight->SetRelativeLocation(FVector(50.0f, 0.0f, -48.0f));
    BikeHeadlight->SetRelativeRotation(FRotator(-6.0f, 0.0f, 0.0f));
    BikeHeadlight->SetLightColor(FLinearColor(1.0f, 0.95f, 0.85f));
    BikeHeadlight->SetAttenuationRadius(11000.0f);
    BikeHeadlight->SetOuterConeAngle(38.0f);
    BikeHeadlight->SetInnerConeAngle(16.0f);
    BikeHeadlight->bUseInverseSquaredFalloff = false;
    BikeHeadlight->SetIntensity(0.0f);

    // 1st-Person Handlebar Cockpit root attached to Camera
    CockpitRoot = CreateDefaultSubobject<USceneComponent>(TEXT("CockpitRoot"));
    CockpitRoot->SetupAttachment(Camera);
    CockpitRoot->SetRelativeLocation(FVector(46.0f, 0.0f, -24.0f));
    CockpitRoot->SetVisibility(false, true);

    // 3rd-Person Road Bike + Pedaling Swiss Cyclist Avatar (positioned in world space at BikeWorld)
    CyclistRoot = CreateDefaultSubobject<USceneComponent>(TEXT("CyclistRoot"));
    CyclistRoot->SetupAttachment(Root);
    CyclistRoot->SetUsingAbsoluteLocation(true);
    CyclistRoot->SetUsingAbsoluteRotation(true);
    CyclistRoot->SetVisibility(false, true);

    RearWheelPivot = CreateDefaultSubobject<USceneComponent>(TEXT("RearWheelPivot"));
    RearWheelPivot->SetupAttachment(CyclistRoot);
    RearWheelPivot->SetRelativeLocation(FVector(-52.0f, 0.0f, 34.0f));

    FrontWheelPivot = CreateDefaultSubobject<USceneComponent>(TEXT("FrontWheelPivot"));
    FrontWheelPivot->SetupAttachment(CyclistRoot);
    FrontWheelPivot->SetRelativeLocation(FVector(52.0f, 0.0f, 34.0f));

    RiderTorsoPivot = CreateDefaultSubobject<USceneComponent>(TEXT("RiderTorsoPivot"));
    RiderTorsoPivot->SetupAttachment(CyclistRoot);
    RiderTorsoPivot->SetRelativeLocation(FVector(-18.0f, 0.0f, 102.0f));

    LeftThighPivot = CreateDefaultSubobject<USceneComponent>(TEXT("LeftThighPivot"));
    LeftThighPivot->SetupAttachment(CyclistRoot);
    LeftThighPivot->SetRelativeLocation(FVector(-18.0f, -11.0f, 96.0f));

    LeftShinPivot = CreateDefaultSubobject<USceneComponent>(TEXT("LeftShinPivot"));
    LeftShinPivot->SetupAttachment(LeftThighPivot);
    LeftShinPivot->SetRelativeLocation(FVector(0.0f, 0.0f, -42.0f));

    RightThighPivot = CreateDefaultSubobject<USceneComponent>(TEXT("RightThighPivot"));
    RightThighPivot->SetupAttachment(CyclistRoot);
    RightThighPivot->SetRelativeLocation(FVector(-18.0f, 11.0f, 96.0f));

    RightShinPivot = CreateDefaultSubobject<USceneComponent>(TEXT("RightShinPivot"));
    RightShinPivot->SetupAttachment(RightThighPivot);
    RightShinPivot->SetRelativeLocation(FVector(0.0f, 0.0f, -42.0f));
}

UMaterialInstanceDynamic* AAlpenRideCameraPawn::MakeColorMat(const FLinearColor& Color)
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

UStaticMeshComponent* AAlpenRideCameraPawn::AddPart(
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
    Comp->SetCastShadow(Parent != CockpitRoot);
    if (Mat) Comp->SetMaterial(0, Mat);
    Comp->SetupAttachment(Parent);
    Comp->SetRelativeLocation(RelPos);
    Comp->SetRelativeRotation(RelRot);
    Comp->SetRelativeScale3D(RelScale);
    Comp->RegisterComponent();
    return Comp;
}

void AAlpenRideCameraPawn::BuildCockpitAndCyclistMeshes()
{
    if (bMeshesBuilt) return;
    bMeshesBuilt = true;

    const TCHAR* Cube = TEXT("/Engine/BasicShapes/Cube.Cube");
    const TCHAR* Cyl = TEXT("/Engine/BasicShapes/Cylinder.Cylinder");
    const TCHAR* Sphere = TEXT("/Engine/BasicShapes/Sphere.Sphere");

    UMaterialInstanceDynamic* MatCarbon = MakeColorMat(FLinearColor(0.045f, 0.048f, 0.055f));
    UMaterialInstanceDynamic* MatTape = MakeColorMat(FLinearColor(0.08f, 0.085f, 0.095f));
    UMaterialInstanceDynamic* MatSilver = MakeColorMat(FLinearColor(0.68f, 0.71f, 0.75f));
    UMaterialInstanceDynamic* MatScreen = MakeColorMat(FLinearColor(0.03f, 0.24f, 0.36f));
    UMaterialInstanceDynamic* MatSwissRed = MakeColorMat(FLinearColor(0.84f, 0.06f, 0.08f));
    UMaterialInstanceDynamic* MatWhite = MakeColorMat(FLinearColor(0.94f, 0.95f, 0.97f));
    UMaterialInstanceDynamic* MatBib = MakeColorMat(FLinearColor(0.05f, 0.055f, 0.07f));
    UMaterialInstanceDynamic* MatSkin = MakeColorMat(FLinearColor(0.78f, 0.56f, 0.44f));
    UMaterialInstanceDynamic* MatTire = MakeColorMat(FLinearColor(0.025f, 0.025f, 0.028f));

    // === 1. 1ST-PERSON CARBON AERO HANDLEBAR & GPS COMPUTER COCKPIT ===
    // Stem + out-front mount
    AddPart(CockpitRoot, TEXT("Ck_Stem"), Cube, FVector(-6.0f, 0.0f, -2.0f), FRotator(8.0f, 0.0f, 0.0f), FVector(0.14f, 0.034f, 0.032f), MatCarbon);
    AddPart(CockpitRoot, TEXT("Ck_BarCenter"), Cyl, FVector(0.0f, 0.0f, 0.0f), FRotator(0.0f, 0.0f, 90.0f), FVector(0.032f, 0.032f, 0.44f), MatTape);
    // Out-front GPS Head-Unit (Garmin Edge / Wahoo style)
    AddPart(CockpitRoot, TEXT("Ck_GpsBody"), Cube, FVector(8.5f, 0.0f, 1.8f), FRotator(-24.0f, 0.0f, 0.0f), FVector(0.095f, 0.062f, 0.014f), MatCarbon);
    AddPart(CockpitRoot, TEXT("Ck_GpsScreen"), Cube, FVector(8.6f, 0.0f, 2.55f), FRotator(-24.0f, 0.0f, 0.0f), FVector(0.078f, 0.050f, 0.004f), MatScreen);
    // Left & Right forward aero horns + ergonomic brake hoods + levers
    for (const float Side : { -1.0f, 1.0f })
    {
        const FString Suffix = (Side < 0.0f) ? TEXT("L") : TEXT("R");
        AddPart(CockpitRoot, *FString::Printf(TEXT("Ck_Reach_%s"), *Suffix), Cyl,
            FVector(5.5f, Side * 21.5f, 0.4f), FRotator(90.0f, 0.0f, 0.0f), FVector(0.028f, 0.028f, 0.12f), MatTape);
        AddPart(CockpitRoot, *FString::Printf(TEXT("Ck_Hood_%s"), *Suffix), Cube,
            FVector(11.5f, Side * 21.5f, 3.2f), FRotator(22.0f, 0.0f, 0.0f), FVector(0.072f, 0.036f, 0.088f), MatCarbon);
        AddPart(CockpitRoot, *FString::Printf(TEXT("Ck_Lever_%s"), *Suffix), Cube,
            FVector(14.5f, Side * 21.2f, -3.5f), FRotator(-14.0f, 0.0f, 0.0f), FVector(0.016f, 0.012f, 0.11f), MatSilver);
        AddPart(CockpitRoot, *FString::Printf(TEXT("Ck_Drop_%s"), *Suffix), Cyl,
            FVector(7.0f, Side * 21.5f, -7.5f), FRotator(10.0f, 0.0f, 0.0f), FVector(0.024f, 0.024f, 0.13f), MatTape);
    }

    // === 2. 3RD-PERSON CARBON ROAD BIKE + ANIMATED SWISS-JERSEY CYCLIST ===
    // Wheels (rim + tire + 4 spoke bars per wheel so spinning is unmistakably visible!)
    auto BuildWheel = [&](USceneComponent* Pivot, const TCHAR* Prefix)
    {
        AddPart(Pivot, *FString::Printf(TEXT("%s_Tire"), Prefix), Cyl, FVector::ZeroVector, FRotator(0.0f, 0.0f, 90.0f), FVector(0.68f, 0.68f, 0.032f), MatTire);
        AddPart(Pivot, *FString::Printf(TEXT("%s_Rim"), Prefix), Cyl, FVector::ZeroVector, FRotator(0.0f, 0.0f, 90.0f), FVector(0.58f, 0.58f, 0.036f), MatCarbon);
        AddPart(Pivot, *FString::Printf(TEXT("%s_Hub"), Prefix), Cyl, FVector::ZeroVector, FRotator(0.0f, 0.0f, 90.0f), FVector(0.10f, 0.10f, 0.08f), MatSilver);
        AddPart(Pivot, *FString::Printf(TEXT("%s_SpokeA"), Prefix), Cube, FVector::ZeroVector, FRotator(0.0f, 0.0f, 0.0f), FVector(0.56f, 0.042f, 0.015f), MatSilver);
        AddPart(Pivot, *FString::Printf(TEXT("%s_SpokeB"), Prefix), Cube, FVector::ZeroVector, FRotator(90.0f, 0.0f, 0.0f), FVector(0.56f, 0.042f, 0.015f), MatSilver);
    };
    BuildWheel(RearWheelPivot, TEXT("Bk_Rear"));
    BuildWheel(FrontWheelPivot, TEXT("Bk_Front"));

    // Carbon aero frame tubes
    AddPart(CyclistRoot, TEXT("Bk_DownTube"), Cube, FVector(18.0f, 0.0f, 58.0f), FRotator(42.0f, 0.0f, 0.0f), FVector(0.68f, 0.042f, 0.052f), MatSwissRed);
    AddPart(CyclistRoot, TEXT("Bk_TopTube"), Cube, FVector(12.0f, 0.0f, 84.0f), FRotator(6.0f, 0.0f, 0.0f), FVector(0.58f, 0.038f, 0.040f), MatSwissRed);
    AddPart(CyclistRoot, TEXT("Bk_SeatTube"), Cube, FVector(-14.0f, 0.0f, 62.0f), FRotator(-16.0f, 0.0f, 0.0f), FVector(0.042f, 0.038f, 0.68f), MatCarbon);
    AddPart(CyclistRoot, TEXT("Bk_ChainStayL"), Cube, FVector(-29.0f, -5.0f, 32.0f), FRotator(-4.0f, 0.0f, 0.0f), FVector(0.46f, 0.022f, 0.028f), MatCarbon);
    AddPart(CyclistRoot, TEXT("Bk_ChainStayR"), Cube, FVector(-29.0f, 5.0f, 32.0f), FRotator(-4.0f, 0.0f, 0.0f), FVector(0.46f, 0.022f, 0.028f), MatCarbon);
    AddPart(CyclistRoot, TEXT("Bk_SeatStayL"), Cube, FVector(-34.0f, -5.0f, 58.0f), FRotator(52.0f, 0.0f, 0.0f), FVector(0.56f, 0.018f, 0.022f), MatCarbon);
    AddPart(CyclistRoot, TEXT("Bk_SeatStayR"), Cube, FVector(-34.0f, 5.0f, 58.0f), FRotator(52.0f, 0.0f, 0.0f), FVector(0.56f, 0.018f, 0.022f), MatCarbon);
    AddPart(CyclistRoot, TEXT("Bk_ForkL"), Cube, FVector(46.0f, -5.0f, 58.0f), FRotator(-18.0f, 0.0f, 0.0f), FVector(0.034f, 0.020f, 0.52f), MatCarbon);
    AddPart(CyclistRoot, TEXT("Bk_ForkR"), Cube, FVector(46.0f, 5.0f, 58.0f), FRotator(-18.0f, 0.0f, 0.0f), FVector(0.034f, 0.020f, 0.52f), MatCarbon);
    AddPart(CyclistRoot, TEXT("Bk_Saddle"), Cube, FVector(-22.0f, 0.0f, 97.0f), FRotator::ZeroRotator, FVector(0.27f, 0.14f, 0.04f), MatCarbon);
    AddPart(CyclistRoot, TEXT("Bk_Handlebar"), Cyl, FVector(44.0f, 0.0f, 92.0f), FRotator(0.0f, 0.0f, 90.0f), FVector(0.030f, 0.030f, 0.44f), MatTape);

    // Cyclist pelvis/bib shorts
    AddPart(CyclistRoot, TEXT("Rd_Pelvis"), Sphere, FVector(-20.0f, 0.0f, 102.0f), FRotator::ZeroRotator, FVector(0.24f, 0.30f, 0.20f), MatBib);

    // Cyclist torso (Swiss red jersey + white Swiss cross on back + shoulders + arms + aero helmet)
    AddPart(RiderTorsoPivot, TEXT("Rd_Torso"), Cube, FVector(22.0f, 0.0f, 22.0f), FRotator(-42.0f, 0.0f, 0.0f), FVector(0.24f, 0.34f, 0.52f), MatSwissRed);
    AddPart(RiderTorsoPivot, TEXT("Rd_CrossV"), Cube, FVector(9.0f, 0.0f, 30.0f), FRotator(-42.0f, 0.0f, 0.0f), FVector(0.02f, 0.045f, 0.16f), MatWhite);
    AddPart(RiderTorsoPivot, TEXT("Rd_CrossH"), Cube, FVector(9.0f, 0.0f, 30.0f), FRotator(-42.0f, 0.0f, 0.0f), FVector(0.02f, 0.16f, 0.045f), MatWhite);
    AddPart(RiderTorsoPivot, TEXT("Rd_Head"), Sphere, FVector(44.0f, 0.0f, 44.0f), FRotator::ZeroRotator, FVector(0.21f, 0.18f, 0.21f), MatSkin);
    AddPart(RiderTorsoPivot, TEXT("Rd_Helmet"), Sphere, FVector(43.0f, 0.0f, 49.0f), FRotator(-15.0f, 0.0f, 0.0f), FVector(0.29f, 0.21f, 0.17f), MatWhite);
    for (const float Side : { -1.0f, 1.0f })
    {
        const FString S = (Side < 0.0f) ? TEXT("L") : TEXT("R");
        AddPart(RiderTorsoPivot, *FString::Printf(TEXT("Rd_Arm_%s"), *S), Cyl,
            FVector(46.0f, Side * 19.0f, 12.0f), FRotator(38.0f, 0.0f, 0.0f), FVector(0.085f, 0.085f, 0.50f), MatSkin);
        AddPart(RiderTorsoPivot, *FString::Printf(TEXT("Rd_Sleeve_%s"), *S), Cyl,
            FVector(38.0f, Side * 19.0f, 26.0f), FRotator(38.0f, 0.0f, 0.0f), FVector(0.10f, 0.10f, 0.20f), MatSwissRed);
    }

    // Articulated pedaling legs (thighs + shins + white road cycling shoes)
    AddPart(LeftThighPivot, TEXT("Rd_ThighL"), Cyl, FVector(0.0f, 0.0f, -21.0f), FRotator::ZeroRotator, FVector(0.135f, 0.135f, 0.42f), MatBib);
    AddPart(LeftShinPivot, TEXT("Rd_ShinL"), Cyl, FVector(0.0f, 0.0f, -20.0f), FRotator::ZeroRotator, FVector(0.095f, 0.095f, 0.40f), MatSkin);
    AddPart(LeftShinPivot, TEXT("Rd_ShoeL"), Cube, FVector(6.0f, 0.0f, -41.0f), FRotator::ZeroRotator, FVector(0.25f, 0.10f, 0.08f), MatWhite);

    AddPart(RightThighPivot, TEXT("Rd_ThighR"), Cyl, FVector(0.0f, 0.0f, -21.0f), FRotator::ZeroRotator, FVector(0.135f, 0.135f, 0.42f), MatBib);
    AddPart(RightShinPivot, TEXT("Rd_ShinR"), Cyl, FVector(0.0f, 0.0f, -20.0f), FRotator::ZeroRotator, FVector(0.095f, 0.095f, 0.40f), MatSkin);
    AddPart(RightShinPivot, TEXT("Rd_ShoeR"), Cube, FVector(6.0f, 0.0f, -41.0f), FRotator::ZeroRotator, FVector(0.25f, 0.10f, 0.08f), MatWhite);

    CockpitRoot->SetVisibility(false, true);
    CyclistRoot->SetVisibility(false, true);
}

void AAlpenRideCameraPawn::BeginPlay()
{
    Super::BeginPlay();
    BuildCockpitAndCyclistMeshes();
    SetActorLocationAndRotation(SmoothPos, SmoothRot);

    if (UGameInstance* GI = GetGameInstance())
    {
        if (UAlpenRideBridgeSubsystem* Bridge = GI->GetSubsystem<UAlpenRideBridgeSubsystem>())
        {
            Bridge->OnRouteLoaded.AddUObject(this, &AAlpenRideCameraPawn::HandleRouteLoaded);
            Bridge->OnRiderPoseUpdated.AddUObject(this, &AAlpenRideCameraPawn::HandlePoseUpdated);
            Bridge->OnWeatherUpdated.AddUObject(this, &AAlpenRideCameraPawn::HandleWeatherUpdated);
            if (Bridge->HasActiveRoute())
            {
                HandleRouteLoaded(Bridge->GetActiveRoute());
            }
        }
    }
}

void AAlpenRideCameraPawn::HandleRouteLoaded(const FAlpenRideRouteData& Route)
{
    OriginLat = Route.OriginLat;
    OriginLon = Route.OriginLon;
    OriginElevationM = Route.OriginElevationM;
    bInitialized = false;
    bHasSmoothedGround = false;

    if (ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(GetWorld()))
    {
        Georef->SetOriginLongitudeLatitudeHeight(
            FVector(OriginLon, OriginLat, OriginElevationM + AAlpenRideRoadBuilderActor::SwissGeoidUndulationM));
    }

    if (Route.Stations.Num() >= 2)
    {
        FVector P0 = AAlpenRideRoadBuilderActor::Wgs84ToUnrealCm(
            Route.Stations[0].Latitude, Route.Stations[0].Longitude, Route.Stations[0].ElevationM,
            OriginLat, OriginLon, OriginElevationM);
        FVector P1 = AAlpenRideRoadBuilderActor::Wgs84ToUnrealCm(
            Route.Stations[1].Latitude, Route.Stations[1].Longitude, Route.Stations[1].ElevationM,
            OriginLat, OriginLon, OriginElevationM);

        if (ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(GetWorld()))
        {
            P0 = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                FVector(Route.Stations[0].Longitude, Route.Stations[0].Latitude, Route.Stations[0].ElevationM + AAlpenRideRoadBuilderActor::SwissGeoidUndulationM));
            P1 = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                FVector(Route.Stations[1].Longitude, Route.Stations[1].Latitude, Route.Stations[1].ElevationM + AAlpenRideRoadBuilderActor::SwissGeoidUndulationM));
        }

        const FVector Fwd = (P1 - P0).GetSafeNormal();
        SmoothPos = P0 + FVector(0, 0, 175.0f);
        SmoothRot = Fwd.Rotation();
        SmoothRot.Pitch -= 2.5f;
        SetActorLocationAndRotation(SmoothPos, SmoothRot);
    }
}

void AAlpenRideCameraPawn::HandlePoseUpdated(const FAlpenRideRiderPose& Pose)
{
    TargetPose = Pose;
    bHasPose = true;
    TimeSinceLastPoseSec = 0.0f;
}

void AAlpenRideCameraPawn::HandleWeatherUpdated(const FAlpenRideWeatherState& Weather)
{
    CurrentTimeOfDayHours = Weather.TimeOfDayHours;
}

bool AAlpenRideCameraPawn::SampleCesiumGroundZ(const FVector& ApproxWorldPos, double& OutGroundZCm) const
{
    UWorld* World = GetWorld();
    if (!World) return false;

    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideGroundSnap), true, this);
    QueryParams.bReturnPhysicalMaterial = false;

    const FVector TraceStart = ApproxWorldPos + FVector(0.0, 0.0, 25000.0);
    const FVector TraceEnd = ApproxWorldPos - FVector(0.0, 0.0, 25000.0);

    FHitResult Hit;
    if (World->LineTraceSingleByChannel(Hit, TraceStart, TraceEnd, ECC_Visibility, QueryParams))
    {
        if (FMath::Abs(Hit.Location.Z - ApproxWorldPos.Z) < 20000.0)
        {
            OutGroundZCm = Hit.Location.Z;
            return true;
        }
    }
    return false;
}

void AAlpenRideCameraPawn::Tick(float DeltaTime)
{
    Super::Tick(DeltaTime);
    if (!bHasPose) return;

    if (DeltaTime > 0.08f && GFrameCounter > 120)
    {
        const float GpuMs = FPlatformTime::ToMilliseconds(RHIGetGPUFrameCycles());
        UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] Hitch %.1fms | GPU=%.1fms"),
            DeltaTime * 1000.0f, GpuMs);
    }

    TimeSinceLastPoseSec = FMath::Min(TimeSinceLastPoseSec + DeltaTime, 0.12f);

    ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(GetWorld());
    FVector BaseWorld;
    if (Georef)
    {
        BaseWorld = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
            FVector(TargetPose.Longitude, TargetPose.Latitude, TargetPose.ElevationM + AAlpenRideRoadBuilderActor::SwissGeoidUndulationM));
    }
    else
    {
        BaseWorld = AAlpenRideRoadBuilderActor::Wgs84ToUnrealCm(
            TargetPose.Latitude, TargetPose.Longitude, TargetPose.ElevationM,
            OriginLat, OriginLon, OriginElevationM);
    }

    // Compass headingRad (0=North=-Y, +PI/2=East=+X) -> UE5/Cesium ESU yaw (-90=North, 0=East)
    const float YawDeg = FMath::RadiansToDegrees(TargetPose.HeadingRad) - 90.0f;
    const float PitchDeg = FMath::RadiansToDegrees(FMath::Atan(FMath::Clamp(TargetPose.Grade, -0.35f, 0.35f)));
    FRotator RoadRot(PitchDeg, YawDeg, 0.0f);
    if (Georef)
    {
        RoadRot = Georef->TransformEastSouthUpRotatorToUnreal(RoadRot, BaseWorld);
    }

    const FVector Forward = RoadRot.Vector();
    const FVector FlatFwd = FVector(Forward.X, Forward.Y, 0.0f).GetSafeNormal();
    const FVector Right = FVector::CrossProduct(FVector::UpVector, FlatFwd).GetSafeNormal();

    // 3-point cross-width swissALTI3D ground sample matching the +46cm grounded PBR Swiss road deck!
    double TerrainZ = BaseWorld.Z;
    if (SampleCesiumGroundZ(BaseWorld, TerrainZ))
    {
        double LeftZ = TerrainZ, RightZ = TerrainZ;
        if (SampleCesiumGroundZ(BaseWorld - Right * 280.0, LeftZ)) TerrainZ = FMath::Max(TerrainZ, LeftZ);
        if (SampleCesiumGroundZ(BaseWorld + Right * 280.0, RightZ)) TerrainZ = FMath::Max(TerrainZ, RightZ);

        const double SafeRoadZ = TerrainZ + 46.0;
        if (!bHasSmoothedGround || FMath::Abs(SmoothedGroundZCm - SafeRoadZ) > 1500.0)
        {
            SmoothedGroundZCm = SafeRoadZ;
            bHasSmoothedGround = true;
        }
        else
        {
            SmoothedGroundZCm = FMath::FInterpTo(SmoothedGroundZCm, SafeRoadZ, DeltaTime, 10.0);
        }
        BaseWorld.Z = SmoothedGroundZCm;
    }
    else
    {
        BaseWorld.Z += 46.0;
    }

    // Smooth dead-reckoning extrapolation between 60 Hz WebSocket pose packets eliminates 90-120 FPS micro-judder!
    const FVector ExtrapolatedBase = BaseWorld + Forward * (FMath::Clamp(TargetPose.SpeedMs, 0.0f, 35.0f) * 100.0f * TimeSinceLastPoseSec);

    // Crisp Swiss right-hand cycling lane (+80 cm right of centerline, right beside the yellow Radstreifen)
    const FVector BikeWorld = ExtrapolatedBase + Right * 80.0f;

    const bool bIsChase = (TargetPose.CameraMode == TEXT("chase"));
    const bool bIsDrone = (TargetPose.CameraMode == TEXT("drone"));
    const bool bShow3dCockpit = (!bIsChase && !bIsDrone && TargetPose.bShowCockpit);
    const bool bShow3dCyclist = (bIsChase || bIsDrone);

    if (CockpitRoot)
    {
        if (CockpitRoot->IsVisible() != bShow3dCockpit)
        {
            CockpitRoot->SetVisibility(bShow3dCockpit, true);
        }
        if (bShow3dCockpit)
        {
            const float LeanRoll = FMath::RadiansToDegrees(-TargetPose.LeanAngleRad * 0.45f);
            CockpitRoot->SetRelativeRotation(FRotator(0.0f, 0.0f, LeanRoll));
        }
    }

    if (CyclistRoot)
    {
        if (CyclistRoot->IsVisible() != bShow3dCyclist)
        {
            CyclistRoot->SetVisibility(bShow3dCyclist, true);
        }
        if (bShow3dCyclist)
        {
            const float LeanRoll = FMath::RadiansToDegrees(-TargetPose.LeanAngleRad * 0.65f);
            FRotator BikeRot(RoadRot.Pitch, RoadRot.Yaw, LeanRoll);
            CyclistRoot->SetWorldLocationAndRotation(BikeWorld + FVector(0.0, 0.0, 2.0), BikeRot);

            // Spin wheels & animate pedaling legs from live SpeedMs + CadenceRpm
            const float WheelOmegaDeg = FMath::RadiansToDegrees(FMath::Clamp(TargetPose.SpeedMs, 0.0f, 35.0f) / 0.34f);
            WheelAngleDeg = FMath::Fmod(WheelAngleDeg + WheelOmegaDeg * DeltaTime, 360.0f);
            if (FrontWheelPivot) FrontWheelPivot->SetRelativeRotation(FRotator(-WheelAngleDeg, 0.0f, 0.0f));
            if (RearWheelPivot) RearWheelPivot->SetRelativeRotation(FRotator(-WheelAngleDeg, 0.0f, 0.0f));

            const float CadenceRadS = (FMath::Clamp(TargetPose.CadenceRpm, 0.0f, 140.0f) / 60.0f) * 2.0f * PI;
            CrankAngleRad = FMath::Fmod(CrankAngleRad + CadenceRadS * DeltaTime, 2.0f * PI);

            const bool bClimbing = (TargetPose.Posture == TEXT("climbing"));
            const bool bAero = (TargetPose.Posture == TEXT("aero_tuck") || TargetPose.Posture == TEXT("drops"));
            const float TorsoPitch = bAero ? -16.0f : (bClimbing ? 8.0f : 0.0f);
            const float StandLift = bClimbing ? 10.0f : 0.0f;
            const float RockRoll = bClimbing ? FMath::Sin(CrankAngleRad) * 4.5f : 0.0f;
            if (RiderTorsoPivot)
            {
                RiderTorsoPivot->SetRelativeLocation(FVector(-18.0f, 0.0f, 102.0f + StandLift));
                RiderTorsoPivot->SetRelativeRotation(FRotator(TorsoPitch, 0.0f, RockRoll));
            }

            auto PoseLeg = [&](USceneComponent* Thigh, USceneComponent* Shin, float PhaseRad)
            {
                const float HipPitch = 28.0f + FMath::Sin(PhaseRad) * 26.0f;
                const float KneePitch = -42.0f - FMath::Cos(PhaseRad) * 28.0f;
                if (Thigh) Thigh->SetRelativeRotation(FRotator(HipPitch, 0.0f, 0.0f));
                if (Shin) Shin->SetRelativeRotation(FRotator(KneePitch, 0.0f, 0.0f));
            };
            PoseLeg(LeftThighPivot, LeftShinPivot, CrankAngleRad);
            PoseLeg(RightThighPivot, RightShinPivot, CrankAngleRad + PI);
        }
    }

    FVector DesiredPos = BikeWorld;
    FRotator DesiredRot = RoadRot;

    if (bIsChase)
    {
        DesiredPos = BikeWorld - Forward * 310.0f + FVector(0, 0, 195.0f);
        const FVector LookTarget = BikeWorld + Forward * 1200.0f + FVector(0, 0, 115.0f);
        DesiredRot = (LookTarget - DesiredPos).Rotation();
    }
    else if (bIsDrone)
    {
        DroneAngleRad += DeltaTime * 0.14f;
        DesiredPos = BikeWorld + FVector(FMath::Cos(DroneAngleRad) * 2400.0f, FMath::Sin(DroneAngleRad) * 2400.0f, 1100.0f);
        const FVector LookTarget = BikeWorld + Forward * 350.0f + FVector(0, 0, 110.0f);
        DesiredRot = (LookTarget - DesiredPos).Rotation();
    }
    else
    {
        // Rock-steady 1st-person cyclist eye level (148 cm above our crisp 2K PBR Swiss asphalt road!)
        DesiredPos = BikeWorld + FVector(0, 0, 148.0f);
        DesiredRot = FRotator(RoadRot.Pitch - 2.4f, RoadRot.Yaw, FMath::RadiansToDegrees(-TargetPose.LeanAngleRad * 0.20f));
    }

    if (!bInitialized || FVector::DistSquared(SmoothPos, DesiredPos) > 5000.0 * 5000.0)
    {
        SmoothPos = DesiredPos;
        SmoothRot = DesiredRot;
        if (!bInitialized)
        {
            bInitialized = true;
            UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Camera initialized: mode=%s pos=(%.0f,%.0f,%.0f) rot=(P=%.1f,Y=%.1f)"),
                *TargetPose.CameraMode, SmoothPos.X, SmoothPos.Y, SmoothPos.Z, SmoothRot.Pitch, SmoothRot.Yaw);
        }
    }
    else
    {
        const float InterpSpeed = (!bIsChase && !bIsDrone) ? 14.0f : 8.5f;
        SmoothPos = FMath::VInterpTo(SmoothPos, DesiredPos, DeltaTime, InterpSpeed);
        SmoothRot = FMath::RInterpTo(SmoothRot, DesiredRot, DeltaTime, InterpSpeed);
    }

    SetActorLocationAndRotation(SmoothPos, SmoothRot);

    const float TargetFov = (!bIsChase && !bIsDrone)
        ? 64.0f + FMath::Min(10.0f, TargetPose.SpeedMs * 0.32f)
        : 58.0f;
    Camera->FieldOfView = FMath::FInterpTo(Camera->FieldOfView, TargetFov, DeltaTime, 4.0f);

    const bool bInTunnel = (TargetPose.Structure == TEXT("tunnel"));
    const bool bIsNight = (CurrentTimeOfDayHours < 6.4f || CurrentTimeOfDayHours > 19.75f);
    BikeHeadlight->SetIntensity((bInTunnel || bIsNight) ? 28.0f : 0.0f);
}
