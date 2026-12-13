#include "AlpenRideCameraPawn.h"
#include "AlpenRideBridgeSubsystem.h"
#include "AlpenRideRoadBuilderActor.h"
#include "Camera/CameraComponent.h"
#include "Components/SpotLightComponent.h"
#include "Engine/GameInstance.h"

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

void AAlpenRideCameraPawn::Tick(float DeltaTime)
{
    Super::Tick(DeltaTime);
    if (!bHasPose) return;

    const FVector BaseWorld = AAlpenRideRoadBuilderActor::Wgs84ToUnrealCm(
        TargetPose.Latitude,
        TargetPose.Longitude,
        TargetPose.ElevationM,
        OriginLat,
        OriginLon,
        OriginElevationM);

    // Compass headingRad (0=North, +PI/2=East) -> UE5 world yaw (+X=East, -Y=North)
    const float YawDeg = FMath::RadiansToDegrees(TargetPose.HeadingRad) - 90.0f;
    const float PitchDeg = FMath::RadiansToDegrees(FMath::Atan(FMath::Clamp(TargetPose.Grade, -0.35f, 0.35f)));
    const FRotator RoadRot(PitchDeg, YawDeg, 0.0f);
    const FVector Forward = RoadRot.Vector();
    const FVector Right = FRotationMatrix(RoadRot).GetScaledAxis(EAxis::Y);

    // Swiss right-hand lane (+65 cm right)
    const FVector BikeWorld = BaseWorld + Right * 65.0f;

    FVector DesiredPos = BikeWorld;
    FRotator DesiredRot = RoadRot;

    if (TargetPose.CameraMode == TEXT("chase"))
    {
        DesiredPos = BikeWorld - Forward * 325.0f + FVector(0, 0, 178.0f);
        const FVector LookTarget = BikeWorld + Forward * 1200.0f + FVector(0, 0, 108.0f);
        DesiredRot = (LookTarget - DesiredPos).Rotation();
    }
    else if (TargetPose.CameraMode == TEXT("drone"))
    {
        DroneAngleRad += DeltaTime * 0.16f;
        DesiredPos = BikeWorld + FVector(FMath::Cos(DroneAngleRad) * 1600.0f, FMath::Sin(DroneAngleRad) * 1600.0f, 850.0f);
        const FVector LookTarget = BikeWorld + Forward * 400.0f + FVector(0, 0, 110.0f);
        DesiredRot = (LookTarget - DesiredPos).Rotation();
    }
    else
    {
        // Rock-steady 1st-person cyclist eye level (142 cm above road, zero pedaling bob)
        DesiredPos = BikeWorld + FVector(0, 0, 142.0f);
        DesiredRot = FRotator(PitchDeg - 1.2f, YawDeg, FMath::RadiansToDegrees(-TargetPose.LeanAngleRad * 0.30f));
    }

    if (!bInitialized)
    {
        SmoothPos = DesiredPos;
        SmoothRot = DesiredRot;
        bInitialized = true;
    }
    else
    {
        const float InterpSpeed = (TargetPose.CameraMode == TEXT("cockpit")) ? 14.0f : 7.5f;
        SmoothPos = FMath::VInterpTo(SmoothPos, DesiredPos, DeltaTime, InterpSpeed);
        SmoothRot = FMath::RInterpTo(SmoothRot, DesiredRot, DeltaTime, InterpSpeed);
    }

    SetActorLocationAndRotation(SmoothPos, SmoothRot);

    const float TargetFov = (TargetPose.CameraMode == TEXT("cockpit"))
        ? 62.0f + FMath::Min(10.0f, TargetPose.SpeedMs * 0.32f)
        : 56.0f;
    Camera->FieldOfView = FMath::FInterpTo(Camera->FieldOfView, TargetFov, DeltaTime, 4.0f);

    const bool bInTunnel = (TargetPose.Structure == TEXT("tunnel"));
    const bool bIsNight = (CurrentTimeOfDayHours < 6.5f || CurrentTimeOfDayHours > 19.6f);
    BikeHeadlight->SetIntensity((bInTunnel || bIsNight) ? 28000.0f : 0.0f);
}
