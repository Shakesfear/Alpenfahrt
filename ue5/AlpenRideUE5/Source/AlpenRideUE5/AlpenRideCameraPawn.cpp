#include "AlpenRideCameraPawn.h"
#include "AlpenRideBridgeSubsystem.h"
#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideCyclistComponent.h"
#include "CesiumGeoreference.h"
#include "Cesium3DTileset.h"
#include "Camera/CameraComponent.h"
#include "Components/SpotLightComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Components/TextRenderComponent.h"
#include "Engine/StaticMesh.h"
#include "Materials/MaterialInterface.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Engine/GameInstance.h"
#include "Engine/World.h"
#include "EngineUtils.h"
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
    Camera->FieldOfView = 66.0f;
    Camera->bOverrideAspectRatioAxisConstraint = true;
    Camera->AspectRatioAxisConstraint = EAspectRatioAxisConstraint::AspectRatio_MaintainXFOV;

    BikeHeadlight = CreateDefaultSubobject<USpotLightComponent>(TEXT("BikeHeadlight"));
    BikeHeadlight->SetupAttachment(Root);
    BikeHeadlight->SetUsingAbsoluteLocation(true);
    BikeHeadlight->SetUsingAbsoluteRotation(true);
    BikeHeadlight->SetCastShadows(false);
    BikeHeadlight->SetLightColor(FLinearColor(1.0f, 0.96f, 0.88f));
    BikeHeadlight->SetAttenuationRadius(14500.0f);
    BikeHeadlight->SetOuterConeAngle(44.0f);
    BikeHeadlight->SetInnerConeAngle(15.0f);
    BikeHeadlight->bUseInverseSquaredFalloff = false;
    BikeHeadlight->SetVolumetricScatteringIntensity(0.45f);
    BikeHeadlight->SetIntensity(0.0f);

    // 1st-Person Sculpted Carbon Aero Handlebar & Live 3D GPS Bike Computer
    CockpitRoot = CreateDefaultSubobject<USceneComponent>(TEXT("CockpitRoot"));
    CockpitRoot->SetupAttachment(Camera);
    CockpitRoot->SetRelativeLocation(FVector(42.0f, 0.0f, -18.5f));
    CockpitRoot->SetVisibility(false, true);

    GpsHudText = CreateDefaultSubobject<UTextRenderComponent>(TEXT("GpsHudText"));
    GpsHudText->SetupAttachment(CockpitRoot);
    GpsHudText->SetRelativeLocation(FVector(9.3f, 0.0f, 3.25f));
    GpsHudText->SetRelativeRotation(FRotator(68.0f, 180.0f, 0.0f));
    GpsHudText->SetWorldSize(0.92f);
    GpsHudText->SetHorizontalAlignment(EHTA_Center);
    GpsHudText->SetVerticalAlignment(EVRTA_TextCenter);
    GpsHudText->SetTextRenderColor(FColor(115, 240, 255, 255));
    GpsHudText->SetText(FText::FromString(TEXT("240 W  Z3\n0.0 km/h | 0 rpm\n+0.0% | 1175 m")));
    GpsHudText->SetVisibility(false);

    // 3rd-Person Anthropometric Road Bike + Biomechanical 2-Bone IK Swiss Cyclist Component
    CyclistComp = CreateDefaultSubobject<UAlpenRideCyclistComponent>(TEXT("PlayerCyclistComp"));
    CyclistComp->CreateSubobjects(this, Root, TEXT("PlayerCyclist"));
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

    UMaterialInstanceDynamic* MatCarbon = MakeColorMat(FLinearColor(0.045f, 0.048f, 0.055f));
    UMaterialInstanceDynamic* MatTape = MakeColorMat(FLinearColor(0.08f, 0.085f, 0.095f));
    UMaterialInstanceDynamic* MatSilver = MakeColorMat(FLinearColor(0.68f, 0.71f, 0.75f));
    UMaterialInstanceDynamic* MatScreen = MakeColorMat(FLinearColor(0.03f, 0.24f, 0.36f));

    // === 1. 1ST-PERSON SCULPTED CARBON AERO HANDLEBAR & LIVE GPS COMPUTER COCKPIT ===
    if (UStaticMesh* SculptedCockpit = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_AeroCockpit.SM_AeroCockpit")))
    {
        UStaticMeshComponent* Comp = NewObject<UStaticMeshComponent>(this, TEXT("Ck_SculptedAeroBar"));
        Comp->SetStaticMesh(SculptedCockpit);
        Comp->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        Comp->SetCastShadow(true); // Real 1st-person handlebar shadow on sunlit Swiss asphalt!
        Comp->SetupAttachment(CockpitRoot);
        Comp->SetRelativeLocation(FVector::ZeroVector);
        Comp->SetRelativeRotation(FRotator::ZeroRotator);
        Comp->SetRelativeScale3D(FVector(1.0f));
        Comp->RegisterComponent();
        AddPart(CockpitRoot, TEXT("Ck_GpsScreen"), Cube, FVector(9.6f, 0.0f, 3.05f), FRotator(-22.0f, 0.0f, 0.0f), FVector(0.078f, 0.052f, 0.003f), MatScreen);
    }
    else
    {
        AddPart(CockpitRoot, TEXT("Ck_Stem"), Cube, FVector(-6.0f, 0.0f, -2.0f), FRotator(8.0f, 0.0f, 0.0f), FVector(0.14f, 0.034f, 0.032f), MatCarbon);
        AddPart(CockpitRoot, TEXT("Ck_BarCenter"), Cyl, FVector(0.0f, 0.0f, 0.0f), FRotator(0.0f, 0.0f, 90.0f), FVector(0.032f, 0.032f, 0.44f), MatTape);
        AddPart(CockpitRoot, TEXT("Ck_GpsBody"), Cube, FVector(8.5f, 0.0f, 1.8f), FRotator(-24.0f, 0.0f, 0.0f), FVector(0.095f, 0.062f, 0.014f), MatCarbon);
        AddPart(CockpitRoot, TEXT("Ck_GpsScreen"), Cube, FVector(8.6f, 0.0f, 2.55f), FRotator(-24.0f, 0.0f, 0.0f), FVector(0.078f, 0.050f, 0.004f), MatScreen);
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
    }

    // === 2. 3RD-PERSON ANTHROPOMETRIC ROAD BIKE + BIOMECHANICAL IK CYCLIST ===
    if (CyclistComp)
    {
        CyclistComp->InitializeVisuals(
            FLinearColor(0.84f, 0.05f, 0.08f), // Swiss National Team Crimson Jersey
            FLinearColor(0.84f, 0.05f, 0.08f), // Swiss Red Aero Carbon Frame Accent
            true);
        CyclistComp->SetCyclistVisible(false);
    }

    CockpitRoot->SetVisibility(false, true);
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
            Bridge->OnRiderProfileUpdated.AddUObject(this, &AAlpenRideCameraPawn::HandleProfileUpdated);
            HandleProfileUpdated(Bridge->GetLatestProfile());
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
    const double NowSec = FPlatformTime::Seconds();
    if (bHasPose && PrevPoseTimeSec > 0.0)
    {
        const double Dt = FMath::Clamp(NowSec - PrevPoseTimeSec, 0.008, 0.25);
        const float DH = FMath::UnwindRadians(Pose.HeadingRad - PrevPoseHeadingRad);
        const float RawYawRate = static_cast<float>(DH / Dt);
        PoseYawRateRadPerSec = FMath::Lerp(PoseYawRateRadPerSec, FMath::Clamp(RawYawRate, -0.95f, 0.95f), 0.35f);
    }
    PrevPoseHeadingRad = Pose.HeadingRad;
    PrevPoseTimeSec = NowSec;
    TargetPose = Pose;
    bHasPose = true;
    TimeSinceLastPoseSec = 0.0f;
}

void AAlpenRideCameraPawn::HandleWeatherUpdated(const FAlpenRideWeatherState& Weather)
{
    CurrentTimeOfDayHours = Weather.TimeOfDayHours;
}

void AAlpenRideCameraPawn::HandleProfileUpdated(const FAlpenRideRiderProfile& Profile)
{
    RiderFtpW = FMath::Max(80.0f, Profile.FtpW);
    if (CyclistComp)
    {
        CyclistComp->SetRiderProfile(Profile);
    }
}

bool AAlpenRideCameraPawn::SampleCesiumGroundZ(const FVector& ApproxWorldPos, double& OutGroundZCm) const
{
    UWorld* World = GetWorld();
    if (!World) return false;

    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideGroundSnap), true, this);
    QueryParams.bReturnPhysicalMaterial = false;

    const FVector TraceStart = ApproxWorldPos + FVector(0.0, 0.0, 8000.0);
    const FVector TraceEnd = ApproxWorldPos - FVector(0.0, 0.0, 8000.0);

    TArray<FHitResult> Hits;
    if (World->LineTraceMultiByChannel(Hits, TraceStart, TraceEnd, ECC_Visibility, QueryParams))
    {
        double BestDiff = 1600.0; // Handles real GPX barometer drift (±16m) while rejecting coarse root-LOD tiles!
        bool bFound = false;
        double BestZ = ApproxWorldPos.Z;
        for (const FHitResult& Hit : Hits)
        {
            if (!Hit.GetActor() || !Hit.GetActor()->IsA(ACesium3DTileset::StaticClass())) continue;
            const double Diff = FMath::Abs(Hit.Location.Z - ApproxWorldPos.Z);
            if (Diff < BestDiff)
            {
                BestDiff = Diff;
                BestZ = Hit.Location.Z;
                bFound = true;
            }
        }
        if (bFound)
        {
            OutGroundZCm = BestZ;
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

    // Match the exact grounded road deck Z from AlpenRideRoadBuilderActor (fallback to clamped Cesium trace +36cm)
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

    double SafeRoadZ = BaseWorld.Z + 36.0;
    bool bGotGround = false;
    if (CachedRoadBuilder.IsValid() && CachedRoadBuilder->SampleGroundedRoadZ(TargetPose.DistanceM, BaseWorld, SafeRoadZ))
    {
        bGotGround = true;
    }
    else
    {
        double TerrainZ = BaseWorld.Z;
        if (SampleCesiumGroundZ(BaseWorld, TerrainZ))
        {
            const double CenterZ = TerrainZ;
            double LeftZ = CenterZ, RightZ = CenterZ;
            if (SampleCesiumGroundZ(BaseWorld - Right * 180.0, LeftZ)) TerrainZ = FMath::Max(TerrainZ, FMath::Min(LeftZ, CenterZ + 55.0));
            if (SampleCesiumGroundZ(BaseWorld + Right * 180.0, RightZ)) TerrainZ = FMath::Max(TerrainZ, FMath::Min(RightZ, CenterZ + 55.0));
            SafeRoadZ = TerrainZ + 36.0;
            bGotGround = true;
        }
    }

    if (bGotGround)
    {
        if (!bHasSmoothedGround || FMath::Abs(SmoothedGroundZCm - SafeRoadZ) > 1500.0)
        {
            SmoothedGroundZCm = SafeRoadZ;
            bHasSmoothedGround = true;
        }
        else
        {
            SmoothedGroundZCm = FMath::FInterpTo(SmoothedGroundZCm, SafeRoadZ, DeltaTime, 14.0);
        }
        BaseWorld.Z = SmoothedGroundZCm;
    }
    else
    {
        BaseWorld.Z = SafeRoadZ;
    }

    // Curvature-aware dead-reckoning extrapolation (uses yaw-rate so tight hairpins don't jitter laterally!)
    const float ExtrapDistCm = FMath::Clamp(TargetPose.SpeedMs, 0.0f, 35.0f) * 100.0f * TimeSinceLastPoseSec;
    const float HalfDeltaYaw = PoseYawRateRadPerSec * TimeSinceLastPoseSec * 0.5f;
    const FVector ExtrapDir = (Forward * FMath::Cos(HalfDeltaYaw) + Right * FMath::Sin(HalfDeltaYaw)).GetSafeNormal();
    const FVector ExtrapolatedBase = BaseWorld + ExtrapDir * ExtrapDistCm;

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
            VibTimeSec += DeltaTime;
            const float LeanRoll = FMath::RadiansToDegrees(-TargetPose.LeanAngleRad * 0.45f);
            // Cobblestone (Via Tremola) & gravel micro-vibration scaled by speed + subtle climbing breathing sway
            const float SpeedFac = FMath::Clamp(TargetPose.SpeedMs / 6.0f, 0.0f, 1.0f);
            const float VibAmpCm = (TargetPose.Surface == TEXT("cobblestone")) ? 0.24f
                                 : (TargetPose.Surface == TEXT("gravel")) ? 0.14f : 0.0f;
            const float VibZ = VibAmpCm * SpeedFac * FMath::Sin(VibTimeSec * 62.0f);
            const float VibY = VibAmpCm * 0.5f * SpeedFac * FMath::Cos(VibTimeSec * 47.0f);
            const float EffortBreath = FMath::Clamp(TargetPose.PowerW / 320.0f, 0.15f, 1.0f) * 0.18f * FMath::Sin(VibTimeSec * 2.1f);
            CockpitRoot->SetRelativeLocation(FVector(42.0f, VibY, -18.5f + VibZ + EffortBreath));
            CockpitRoot->SetRelativeRotation(FRotator(0.0f, 0.0f, LeanRoll));
            if (GpsHudText && (LastHudRefreshSec < 0.0f || (VibTimeSec - LastHudRefreshSec) >= 0.10f))
            {
                LastHudRefreshSec = VibTimeSec;
                const float Kmh = TargetPose.SpeedMs * 3.6f;
                const float GradePct = TargetPose.Grade * 100.0f;
                const float Ratio = TargetPose.PowerW / FMath::Max(80.0f, RiderFtpW);
                const TCHAR* ZoneLabel = TEXT("Z1");
                FColor ZoneColor(168, 198, 214, 255);
                if (Ratio >= 1.21f)      { ZoneLabel = TEXT("Z6+"); ZoneColor = FColor(255, 78, 72, 255); }
                else if (Ratio >= 1.06f) { ZoneLabel = TEXT("Z5");  ZoneColor = FColor(255, 138, 62, 255); }
                else if (Ratio >= 0.91f) { ZoneLabel = TEXT("Z4");  ZoneColor = FColor(255, 204, 72, 255); }
                else if (Ratio >= 0.76f) { ZoneLabel = TEXT("Z3");  ZoneColor = FColor(94, 232, 138, 255); }
                else if (Ratio >= 0.56f) { ZoneLabel = TEXT("Z2");  ZoneColor = FColor(92, 198, 255, 255); }

                FString HudStr;
                if (TargetPose.bWorkoutActive && TargetPose.WorkoutTargetW > 0.5f)
                {
                    const int32 RemSec = FMath::Max(0, TargetPose.WorkoutBlockRemainingSec);
                    const int32 Mins = RemSec / 60;
                    const int32 Secs = RemSec % 60;
                    HudStr = FString::Printf(TEXT("%.0f / %.0fW  %s\n%02d:%02d | %.1f km/h\n%.0f rpm | %+.1f%%\n%.0f m"),
                        TargetPose.PowerW, TargetPose.WorkoutTargetW, ZoneLabel,
                        Mins, Secs, Kmh,
                        TargetPose.CadenceRpm, GradePct, TargetPose.ElevationM);
                }
                else
                {
                    HudStr = FString::Printf(TEXT("%.0f W  %s\n%.1f km/h | %.0f rpm\n%+.1f%% | %.0f m"),
                        TargetPose.PowerW, ZoneLabel, Kmh, TargetPose.CadenceRpm, GradePct, TargetPose.ElevationM);
                }
                GpsHudText->SetTextRenderColor(ZoneColor);
                GpsHudText->SetText(FText::FromString(HudStr));
            }
        }
    }

    if (CyclistComp)
    {
        CyclistComp->SetCyclistVisible(bShow3dCyclist);
        if (bShow3dCyclist)
        {
            CyclistComp->UpdateKinematics(
                DeltaTime,
                BikeWorld + FVector(0.0, 0.0, 2.0),
                RoadRot,
                TargetPose.SpeedMs,
                TargetPose.CadenceRpm,
                TargetPose.PowerW,
                TargetPose.Grade,
                TargetPose.LeanAngleRad,
                TargetPose.Posture);
        }
    }

    const float RiderEyeH = CyclistComp ? CyclistComp->GetEyeHeightCm() : 148.0f;
    FVector DesiredPos = BikeWorld;
    FRotator DesiredRot = RoadRot;

    if (bIsChase)
    {
        // Framed cleanly for both 4K 16:9 and 32:9 (5120x1440) so full bike + Swiss road ahead stay visible!
        DesiredPos = BikeWorld - Forward * 435.0f + FVector(0, 0, RiderEyeH + 54.0f);
        const FVector LookTarget = BikeWorld + Forward * 520.0f + FVector(0, 0, RiderEyeH * 0.42f);
        DesiredRot = (LookTarget - DesiredPos).Rotation();
    }
    else if (bIsDrone)
    {
        DroneAngleRad += DeltaTime * 0.16f;
        DesiredPos = BikeWorld + FVector(FMath::Cos(DroneAngleRad) * 500.0f, FMath::Sin(DroneAngleRad) * 500.0f, 225.0f);
        const FVector LookTarget = BikeWorld + Forward * 25.0f + FVector(0, 0, RiderEyeH * 0.60f);
        DesiredRot = (LookTarget - DesiredPos).Rotation();
    }
    else
    {
        // Rock-steady 1st-person cyclist eye level scaled to rider HeightCm — level Alpine horizon framing!
        DesiredPos = BikeWorld + FVector(0, 0, RiderEyeH);
        DesiredRot = FRotator(RoadRot.Pitch - 0.5f, RoadRot.Yaw, FMath::RadiansToDegrees(-TargetPose.LeanAngleRad * 0.20f));
    }

    // Wall/tunnel camera collision avoidance for chase & drone cameras
    if ((bIsChase || bIsDrone) && GetWorld())
    {
        FHitResult CamHit;
        FCollisionQueryParams CamParams(SCENE_QUERY_STAT(AlpenRideCamCollide), false, this);
        const FVector AnchorPt = BikeWorld + FVector(0.0, 0.0, RiderEyeH * 0.72f);
        if (GetWorld()->LineTraceSingleByChannel(CamHit, AnchorPt, DesiredPos, ECC_Visibility, CamParams))
        {
            DesiredPos = CamHit.Location + CamHit.Normal * 38.0f;
        }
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

    // Generous Alpine vertical FOV across BOTH 16:9 and 32:9 super-ultrawide (5120x1440 -> ~49 deg VFOV, ~124 deg panoramic HFOV!)
    float ViewportAspect = 16.0f / 9.0f;
    if (GEngine && GEngine->GameViewport)
    {
        FVector2D ViewportSize(0.0, 0.0);
        GEngine->GameViewport->GetViewportSize(ViewportSize);
        if (ViewportSize.X > 100.0 && ViewportSize.Y > 100.0)
        {
            ViewportAspect = FMath::Clamp(static_cast<float>(ViewportSize.X / ViewportSize.Y), 1.0f, 4.0f);
        }
    }
    const float TargetVFov = (!bIsChase && !bIsDrone)
        ? 48.5f + FMath::Min(5.0f, TargetPose.SpeedMs * 0.18f)
        : 44.5f;
    const float HalfVFovRad = FMath::DegreesToRadians(TargetVFov * 0.5f);
    const float TargetFov = FMath::Clamp(
        FMath::RadiansToDegrees(2.0f * FMath::Atan(FMath::Tan(HalfVFovRad) * ViewportAspect)),
        60.0f,
        128.0f);
    Camera->FieldOfView = FMath::FInterpTo(Camera->FieldOfView, TargetFov, DeltaTime, 4.0f);

    // Mount bike headlight ahead of the front handlebar (not on Camera) so 3rd-person/drone views never cast rider silhouettes!
    const FVector HeadlightPos = BikeWorld + Forward * 68.0f + FVector(0.0, 0.0, 86.0f);
    const FRotator HeadlightRot(RoadRot.Pitch - 5.0f, RoadRot.Yaw, 0.0f);
    BikeHeadlight->SetWorldLocationAndRotation(HeadlightPos, HeadlightRot);

    const bool bInTunnel = (TargetPose.Structure == TEXT("tunnel"));
    const bool bIsNight = (CurrentTimeOfDayHours < 6.4f || CurrentTimeOfDayHours > 19.75f);
    BikeHeadlight->SetIntensity((bInTunnel || bIsNight) ? 36.0f : 0.0f);
}
