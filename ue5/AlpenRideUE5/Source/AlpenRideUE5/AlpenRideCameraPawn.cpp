#include "AlpenRideCameraPawn.h"
#include "AlpenRideBridgeSubsystem.h"
#include "AlpenRideRoadBuilderActor.h"
#include "CesiumGeoreference.h"
#include "Camera/CameraComponent.h"
#include "Components/SpotLightComponent.h"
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
    BikeHeadlight->SetRelativeRotation(FRotator(-4.5f, 0.0f, 0.0f));
    BikeHeadlight->SetLightColor(FLinearColor(1.0f, 0.94f, 0.82f));
    BikeHeadlight->SetAttenuationRadius(6500.0f);
    BikeHeadlight->SetOuterConeAngle(34.0f);
    BikeHeadlight->SetInnerConeAngle(18.0f);
    BikeHeadlight->SetIntensity(0.0f);
}

void AAlpenRideCameraPawn::BeginPlay()
{
    Super::BeginPlay();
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

    const FVector TraceStart = ApproxWorldPos + FVector(0.0, 0.0, 3000.0);
    const FVector TraceEnd = ApproxWorldPos - FVector(0.0, 0.0, 3000.0);

    FHitResult Hit;
    if (World->LineTraceSingleByChannel(Hit, TraceStart, TraceEnd, ECC_Visibility, QueryParams))
    {
        if (FMath::Abs(Hit.Location.Z - ApproxWorldPos.Z) < 2000.0)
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

    // Match the +28cm swissALTI3D-grounded PBR Swiss road height cleanly (bridges stay elevated)!
    double TerrainZ = BaseWorld.Z;
    if (SampleCesiumGroundZ(BaseWorld, TerrainZ))
    {
        const double SafeRoadZ = (TargetPose.Structure == TEXT("bridge"))
            ? FMath::Max(BaseWorld.Z + 28.0, TerrainZ + 28.0)
            : (TerrainZ + 28.0);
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
        BaseWorld.Z += 28.0;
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

    // Smooth dead-reckoning extrapolation between 60 Hz WebSocket pose packets eliminates 90-120 FPS micro-judder!
    const FVector ExtrapolatedBase = BaseWorld + Forward * (FMath::Clamp(TargetPose.SpeedMs, 0.0f, 35.0f) * 100.0f * TimeSinceLastPoseSec);

    // Crisp Swiss right-hand cycling lane (+80 cm right of centerline, right beside the yellow Radstreifen)
    const FVector BikeWorld = ExtrapolatedBase + Right * 80.0f;

    FVector DesiredPos = BikeWorld;
    FRotator DesiredRot = RoadRot;

    if (TargetPose.CameraMode == TEXT("chase"))
    {
        DesiredPos = BikeWorld - Forward * 360.0f + FVector(0, 0, 220.0f);
        const FVector LookTarget = BikeWorld + Forward * 1800.0f + FVector(0, 0, 120.0f);
        DesiredRot = (LookTarget - DesiredPos).Rotation();
    }
    else if (TargetPose.CameraMode == TEXT("drone"))
    {
        DroneAngleRad += DeltaTime * 0.14f;
        DesiredPos = BikeWorld + FVector(FMath::Cos(DroneAngleRad) * 2800.0f, FMath::Sin(DroneAngleRad) * 2800.0f, 1400.0f);
        const FVector LookTarget = BikeWorld + Forward * 600.0f + FVector(0, 0, 120.0f);
        DesiredRot = (LookTarget - DesiredPos).Rotation();
    }
    else
    {
        // Rock-steady 1st-person cyclist eye level (148 cm above our crisp 2K PBR Swiss asphalt road!)
        DesiredPos = BikeWorld + FVector(0, 0, 148.0f);
        DesiredRot = FRotator(RoadRot.Pitch - 2.4f, RoadRot.Yaw, FMath::RadiansToDegrees(-TargetPose.LeanAngleRad * 0.25f));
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
        const float InterpSpeed = (TargetPose.CameraMode == TEXT("cockpit")) ? 14.0f : 7.5f;
        SmoothPos = FMath::VInterpTo(SmoothPos, DesiredPos, DeltaTime, InterpSpeed);
        SmoothRot = FMath::RInterpTo(SmoothRot, DesiredRot, DeltaTime, InterpSpeed);
    }

    SetActorLocationAndRotation(SmoothPos, SmoothRot);

    const float TargetFov = (TargetPose.CameraMode == TEXT("cockpit"))
        ? 64.0f + FMath::Min(10.0f, TargetPose.SpeedMs * 0.32f)
        : 58.0f;
    Camera->FieldOfView = FMath::FInterpTo(Camera->FieldOfView, TargetFov, DeltaTime, 4.0f);

    const bool bInTunnel = (TargetPose.Structure == TEXT("tunnel"));
    const bool bIsNight = (CurrentTimeOfDayHours < 6.5f || CurrentTimeOfDayHours > 19.6f);
    BikeHeadlight->SetIntensity((bInTunnel || bIsNight) ? 34000.0f : 0.0f);
}
