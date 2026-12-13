#include "AlpenRideCameraPawn.h"
#include "AlpenRideBridgeSubsystem.h"
#include "AlpenRideRoadBuilderActor.h"
#include "CesiumGeoreference.h"
#include "Camera/CameraComponent.h"
#include "Components/SpotLightComponent.h"
#include "Engine/GameInstance.h"
#include "Engine/World.h"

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

    // Re-center Cesium double-precision WGS84 Georeference right on this Swiss route's start!
    if (ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(GetWorld()))
    {
        Georef->SetOriginLongitudeLatitudeHeight(
            FVector(OriginLon, OriginLat, OriginElevationM + SwissGeoidUndulationM));
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] CesiumGeoreference origin set to (lon=%.6f, lat=%.6f, h=%.1f m)"),
            OriginLon, OriginLat, OriginElevationM + SwissGeoidUndulationM);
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
                FVector(Route.Stations[0].Longitude, Route.Stations[0].Latitude, Route.Stations[0].ElevationM + SwissGeoidUndulationM));
            P1 = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                FVector(Route.Stations[1].Longitude, Route.Stations[1].Latitude, Route.Stations[1].ElevationM + SwissGeoidUndulationM));
        }

        const FVector Fwd = (P1 - P0).GetSafeNormal();
        SmoothPos = P0 + FVector(0, 0, 180.0f);
        SmoothRot = Fwd.Rotation();
        SmoothRot.Pitch -= 2.5f;
        SetActorLocationAndRotation(SmoothPos, SmoothRot);
    }
}

void AAlpenRideCameraPawn::HandlePoseUpdated(const FAlpenRideRiderPose& Pose)
{
    TargetPose = Pose;
    bHasPose = true;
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

    // Trace from +250m above to -250m below to reliably find Google Photorealistic 3D Tiles surface
    const FVector TraceStart = ApproxWorldPos + FVector(0.0, 0.0, 25000.0);
    const FVector TraceEnd = ApproxWorldPos - FVector(0.0, 0.0, 25000.0);

    FHitResult Hit;
    if (World->LineTraceSingleByChannel(Hit, TraceStart, TraceEnd, ECC_Visibility, QueryParams))
    {
        if (FMath::Abs(Hit.Location.Z - ApproxWorldPos.Z) < 12000.0)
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

    ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(GetWorld());
    FVector BaseWorld;
    if (Georef)
    {
        BaseWorld = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
            FVector(TargetPose.Longitude, TargetPose.Latitude, TargetPose.ElevationM + SwissGeoidUndulationM));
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

    // 3-point forward-safe ground snap onto Google Photorealistic 3D Tiles so the camera NEVER clips photogrammetry slopes!
    double HitZ0 = 0.0, HitZ1 = 0.0, HitZ2 = 0.0;
    const bool bHit0 = SampleCesiumGroundZ(BaseWorld, HitZ0);
    const bool bHit1 = SampleCesiumGroundZ(BaseWorld + FlatFwd * 450.0, HitZ1);
    const bool bHit2 = SampleCesiumGroundZ(BaseWorld + FlatFwd * 900.0, HitZ2);

    if (bHit0 || bHit1 || bHit2)
    {
        double SafeGroundZ = bHit0 ? HitZ0 : (bHit1 ? HitZ1 : HitZ2);
        if (bHit1) SafeGroundZ = FMath::Max(SafeGroundZ, HitZ1 - 60.0);
        if (bHit2) SafeGroundZ = FMath::Max(SafeGroundZ, HitZ2 - 140.0);

        if (!bHasSmoothedGround)
        {
            SmoothedGroundZCm = SafeGroundZ;
            bHasSmoothedGround = true;
        }
        else
        {
            SmoothedGroundZCm = FMath::FInterpTo(SmoothedGroundZCm, SafeGroundZ, DeltaTime, 8.0);
        }
        BaseWorld.Z = SmoothedGroundZCm;
    }

    // Stay centered cleanly in Swiss right-hand lane (+55 cm right of GPS road centerline)
    const FVector BikeWorld = BaseWorld + Right * 55.0f;

    FVector DesiredPos = BikeWorld;
    FRotator DesiredRot = RoadRot;

    if (TargetPose.CameraMode == TEXT("chase"))
    {
        DesiredPos = BikeWorld - Forward * 420.0f + FVector(0, 0, 320.0f);
        const FVector LookTarget = BikeWorld + Forward * 2200.0f + FVector(0, 0, 160.0f);
        DesiredRot = (LookTarget - DesiredPos).Rotation();
    }
    else if (TargetPose.CameraMode == TEXT("drone"))
    {
        DroneAngleRad += DeltaTime * 0.14f;
        DesiredPos = BikeWorld + FVector(FMath::Cos(DroneAngleRad) * 3200.0f, FMath::Sin(DroneAngleRad) * 3200.0f, 1600.0f);
        const FVector LookTarget = BikeWorld + Forward * 600.0f + FVector(0, 0, 140.0f);
        DesiredRot = (LookTarget - DesiredPos).Rotation();
    }
    else
    {
        // Clean elevated 1st-person road-clearance height (255 cm) so coarse photogrammetry tiles never clip the lens
        DesiredPos = BikeWorld + FVector(0, 0, 255.0f);
        DesiredRot = FRotator(RoadRot.Pitch - 2.0f, RoadRot.Yaw, FMath::RadiansToDegrees(-TargetPose.LeanAngleRad * 0.25f));
    }

    if (!bInitialized)
    {
        SmoothPos = DesiredPos;
        SmoothRot = DesiredRot;
        bInitialized = true;
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Camera initialized: mode=%s pos=(%.0f,%.0f,%.0f) rot=(P=%.1f,Y=%.1f) groundSnap=%s"),
            *TargetPose.CameraMode, SmoothPos.X, SmoothPos.Y, SmoothPos.Z, SmoothRot.Pitch, SmoothRot.Yaw,
            bHasSmoothedGround ? TEXT("HIT") : TEXT("GPS"));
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
