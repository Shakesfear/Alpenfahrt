#include "AlpenRideCameraPawn.h"
#include "AlpenRideBridgeSubsystem.h"
#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideCyclistComponent.h"
#include "AlpenRideCyclistAnimInstance.h"
#include "AlpenRideMathHelpers.h"
#include "CesiumGeoreference.h"
#include "Cesium3DTileset.h"
#include "Camera/CameraComponent.h"
#include "Components/SpotLightComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Components/SkeletalMeshComponent.h"
#include "Components/TextRenderComponent.h"
#include "Engine/SkeletalMesh.h"
#include "ProceduralMeshComponent.h"
#include "Engine/CanvasRenderTarget2D.h"
#include "Engine/Canvas.h"
#include "Engine/Font.h"
#include "Fonts/SlateFontInfo.h"
#include "CanvasItem.h"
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

    // Phase 2: 1st-Person Gloved Hands & Forearms mounted directly on CockpitRoot (synced to SM_AeroCockpit hoods!)
    CockpitHandsMesh = CreateDefaultSubobject<USkeletalMeshComponent>(TEXT("CockpitHandsMesh"));
    CockpitHandsMesh->SetupAttachment(CockpitRoot);
    CockpitHandsMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    CockpitHandsMesh->SetCastShadow(true);
    CockpitHandsMesh->bVisibleInRayTracing = false;
    CockpitHandsMesh->VisibilityBasedAnimTickOption = EVisibilityBasedAnimTickOption::OnlyTickPoseWhenRendered;
    CockpitHandsMesh->bEnableUpdateRateOptimizations = false;
    CockpitHandsMesh->SetAnimationMode(EAnimationMode::AnimationBlueprint);
    CockpitHandsMesh->SetAnimInstanceClass(UAlpenRideCyclistAnimInstance::StaticClass());
    CockpitHandsMesh->AddTickPrerequisiteActor(this);
    CockpitHandsMesh->SetVisibility(false);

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
        BuildHeadUnitScreen();
    }
    else
    {
        AddPart(CockpitRoot, TEXT("Ck_Stem"), Cube, FVector(-6.0f, 0.0f, -2.0f), FRotator(8.0f, 0.0f, 0.0f), FVector(0.14f, 0.034f, 0.032f), MatCarbon);
        AddPart(CockpitRoot, TEXT("Ck_BarCenter"), Cyl, FVector(0.0f, 0.0f, 0.0f), FRotator(0.0f, 0.0f, 90.0f), FVector(0.032f, 0.032f, 0.44f), MatTape);
        AddPart(CockpitRoot, TEXT("Ck_GpsBody"), Cube, FVector(8.5f, 0.0f, 1.8f), FRotator(-24.0f, 0.0f, 0.0f), FVector(0.095f, 0.062f, 0.014f), MatCarbon);
        BuildHeadUnitScreen();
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
        CyclistComp->SetForceHeroLod(true);
        CyclistComp->SetCyclistVisible(false);
    }

    // === 3. 1ST-PERSON GLOVED HANDS & WEATHER-SYNCED FOREARMS ON HANDLEBAR ===
    InitializeCockpitHands();

    CockpitRoot->SetVisibility(false, true);
}

void AAlpenRideCameraPawn::InitializeCockpitHands()
{
    if (!CockpitHandsMesh) return;
    LoadedCockpitHandsAsset = LoadObject<USkeletalMesh>(
        nullptr, TEXT("/Game/AlpenRide/Meshes/SK_CockpitHands.SK_CockpitHands"));
    if (!LoadedCockpitHandsAsset)
    {
        CockpitHandsMesh->SetHiddenInGame(true);
        UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] SK_CockpitHands not found; 1st-person hands disabled."));
        return;
    }

    CockpitHandsMesh->SetSkeletalMesh(LoadedCockpitHandsAsset);
    CockpitHandsMesh->SetAnimationMode(EAnimationMode::AnimationBlueprint);
    CockpitHandsMesh->SetAnimInstanceClass(UAlpenRideCyclistAnimInstance::StaticClass());
    CockpitHandsMesh->InitAnim(true);
    CockpitHandsMesh->SetRelativeLocationAndRotation(FVector::ZeroVector, FRotator::ZeroRotator);
    CockpitHandsMesh->SetRelativeScale3D(FVector(1.0f));
    CockpitHandsMesh->SetHiddenInGame(false);

    const FReferenceSkeleton& RefSkel = LoadedCockpitHandsAsset->GetRefSkeleton();
    const int32 N = RefSkel.GetNum();
    HandsRefParents.SetNum(N);
    HandsRefLocal.SetNum(N);
    HandsRefCS.SetNum(N);
    HandsWorkCS.SetNum(N);
    HandsWorkLocal.SetNum(N);

    const TArray<FTransform>& RefPoses = RefSkel.GetRefBonePose();
    for (int32 i = 0; i < N; ++i)
    {
        HandsRefParents[i] = RefSkel.GetParentIndex(i);
        HandsRefLocal[i] = RefPoses[i];
        HandsRefCS[i] = (HandsRefParents[i] == INDEX_NONE)
            ? HandsRefLocal[i]
            : (HandsRefLocal[i] * HandsRefCS[HandsRefParents[i]]);
        HandsWorkCS[i] = HandsRefCS[i];
        HandsWorkLocal[i] = HandsRefLocal[i];
    }

    auto FindIdx = [&](const TCHAR* Name) -> int32 { return RefSkel.FindBoneIndex(FName(Name)); };
    HIdxForearmL = FindIdx(TEXT("forearm_l"));
    HIdxHandL    = FindIdx(TEXT("hand_l"));
    HIdxIndexL   = FindIdx(TEXT("index_l"));
    HIdxMiddleL  = FindIdx(TEXT("middle_l"));
    HIdxThumbL   = FindIdx(TEXT("thumb_l"));
    HIdxForearmR = FindIdx(TEXT("forearm_r"));
    HIdxHandR    = FindIdx(TEXT("hand_r"));
    HIdxIndexR   = FindIdx(TEXT("index_r"));
    HIdxMiddleR  = FindIdx(TEXT("middle_r"));
    HIdxThumbR   = FindIdx(TEXT("thumb_r"));

    bCockpitHandsReady = (HIdxHandL != INDEX_NONE && HIdxHandR != INDEX_NONE);
    SyncCockpitHandsMaterials();
    UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Mounted 1st-Person SK_CockpitHands (%d bones, live gear-shift finger flicks active)."), N);
}

void AAlpenRideCameraPawn::SyncCockpitHandsMaterials()
{
    if (!CockpitHandsMesh || !bCockpitHandsReady || !CyclistComp) return;

    auto BindSlot = [&](const FName& SlotName, UMaterialInterface* Mat)
    {
        if (!Mat) return;
        const int32 Idx = CockpitHandsMesh->GetMaterialIndex(SlotName);
        if (Idx != INDEX_NONE)
        {
            CockpitHandsMesh->SetMaterial(Idx, Mat);
        }
    };

    BindSlot(TEXT("MatArmLower"), CyclistComp->GetActiveSleeveMaterial());
    BindSlot(TEXT("MatGlove"), CyclistComp->GetGloveMaterial());
    BindSlot(TEXT("MatGloveAccent"), CyclistComp->GetJerseyMaterial());
}

void AAlpenRideCameraPawn::UpdateCockpitHandsAnimation(float DeltaTime)
{
    if (!bCockpitHandsReady || !CockpitHandsMesh) return;
    UAlpenRideCyclistAnimInstance* AnimInst = Cast<UAlpenRideCyclistAnimInstance>(CockpitHandsMesh->GetAnimInstance());
    if (!AnimInst || HandsRefCS.Num() == 0) return;

    const float Dt = FMath::Clamp(DeltaTime, 0.001f, 0.1f);

    // 1. Detect front/rear gear-shift events from TargetPose.GearLabel ("50x21" -> "50x19")!
    if (!TargetPose.GearLabel.IsEmpty() && TargetPose.GearLabel != LastObservedGearLabel)
    {
        int32 SepIdx = INDEX_NONE;
        if (TargetPose.GearLabel.FindChar(TEXT('x'), SepIdx) || TargetPose.GearLabel.FindChar(TEXT('X'), SepIdx))
        {
            const int32 Front = FCString::Atoi(*TargetPose.GearLabel.Left(SepIdx));
            const int32 Rear = FCString::Atoi(*TargetPose.GearLabel.Mid(SepIdx + 1));
            if (!LastObservedGearLabel.IsEmpty())
            {
                if (Rear != LastRearGearTeeth && Rear > 0)
                {
                    RightShiftFlickTimer = 0.28f;
                }
                if (Front != LastFrontGearTeeth && Front > 0)
                {
                    LeftShiftFlickTimer = 0.30f;
                }
            }
            if (Front > 0) LastFrontGearTeeth = Front;
            if (Rear > 0) LastRearGearTeeth = Rear;
        }
        LastObservedGearLabel = TargetPose.GearLabel;
    }

    LeftShiftFlickTimer = FMath::Max(0.0f, LeftShiftFlickTimer - Dt);
    RightShiftFlickTimer = FMath::Max(0.0f, RightShiftFlickTimer - Dt);

    // 2. Smooth grip zone blending (Hoods <-> Aero Drops <-> Relaxed Climbing Tops) & out-of-saddle bar sway!
    const bool bWantsDrops = (TargetPose.Posture == TEXT("drops") || TargetPose.Posture == TEXT("aero_tuck") || TargetPose.SpeedMs > 11.8f);
    const bool bWantsStand = (TargetPose.CadenceRpm > 30.0f && TargetPose.Grade > 0.068f && TargetPose.SpeedMs < 7.0f);
    const bool bWantsTops = (!bWantsDrops && !bWantsStand && TargetPose.Grade > 0.045f && TargetPose.PowerW < RiderFtpW * 0.68f);

    const float Alpha = 1.0f - FMath::Exp(-Dt * 4.0f);
    SmoothCockpitDropsW += ((bWantsDrops ? 1.0f : 0.0f) - SmoothCockpitDropsW) * Alpha;
    SmoothCockpitTopsW += ((bWantsTops ? 1.0f : 0.0f) - SmoothCockpitTopsW) * Alpha;
    SmoothCockpitStandW += ((bWantsStand ? 1.0f : 0.0f) - SmoothCockpitStandW) * Alpha;

    if (TargetPose.CadenceRpm > 5.0f)
    {
        CockpitCrankPhaseRad = FMath::Fmod(CockpitCrankPhaseRad + (TargetPose.CadenceRpm / 60.0f) * 2.0f * PI * Dt, 2.0f * PI);
    }

    const int32 N = HandsRefCS.Num();
    for (int32 i = 0; i < N; ++i)
    {
        HandsWorkCS[i] = HandsRefCS[i];
    }

    auto PoseHandSide = [&](float Side, int32 IdxArm, int32 IdxHand, int32 IdxIdx, int32 IdxMid, int32 IdxThumb, float FlickTimer)
    {
        if (IdxArm == INDEX_NONE || IdxHand == INDEX_NONE) return;

        // Exact rigid forearm span from SK_CockpitHands RefPose -> guarantees 0.000 mm forearm stretch (no Elasto-Man!)
        const FVector RefForearmSpan = HandsRefCS[IdxHand].GetLocation() - HandsRefCS[IdxArm].GetLocation();

        const FVector DropsOff(-2.6, Side * 0.4, -9.8);
        const FVector TopsOff(-6.2, -Side * 6.8, -1.4);
        const float ClimbPull = FMath::Sin(CockpitCrankPhaseRad + (Side > 0.0f ? 0.0f : PI)) * 0.85f * SmoothCockpitStandW;
        FVector BaseArmShift = DropsOff * SmoothCockpitDropsW + TopsOff * SmoothCockpitTopsW + FVector(ClimbPull, 0.0, 0.0);

        FRotator ArmDeltaRot(
            SmoothCockpitDropsW * -14.0f + SmoothCockpitTopsW * 6.0f,
            SmoothCockpitTopsW * (-Side * 18.0f),
            SmoothCockpitDropsW * (Side * 8.0f));
        FRotator WristLocalRot(
            SmoothCockpitDropsW * -6.0f + SmoothCockpitTopsW * -12.0f,
            SmoothCockpitTopsW * (-Side * 10.0f),
            0.0f);
        float FistCurlDeg = 0.0f;

        // Mirror Phase 3 Drink & Victory Salute as rigid natural 1st-person arm rotations (zero stretch!)
        const float DrinkNorm = CyclistComp ? CyclistComp->GetDrinkNormalized() : -1.0f;
        const float CelebNorm = CyclistComp ? CyclistComp->GetCelebrateNormalized() : -1.0f;
        if (CelebNorm >= 0.0f)
        {
            const float Cw = FMath::SmoothStep(0.0f, 0.22f, CelebNorm) * (1.0f - FMath::SmoothStep(0.76f, 1.0f, CelebNorm));
            const float Pump = FMath::Sin(CelebNorm * 4.0f * PI) * 1.5f * Cw;
            // Frame both forearms & closed fists cleanly inside the 1st-person view rising from the bottom corners
            // (slightly inward & upward above the hoods — natural Tour de France fist-pump, zero edge-clipping!)
            BaseArmShift = FMath::Lerp(BaseArmShift, FVector(-1.5, -Side * 1.8, 3.8 + Pump), static_cast<double>(Cw));
            ArmDeltaRot = FMath::Lerp(ArmDeltaRot, FRotator(22.0f + Pump * 1.2f, -Side * 10.0f, -Side * 14.0f), Cw);
            WristLocalRot = FMath::Lerp(WristLocalRot, FRotator(4.0f, -Side * 6.0f, 0.0f), Cw);
            FistCurlDeg = 22.0f * Cw;
        }
        else if (Side > 0.0f && DrinkNorm >= 0.0f)
        {
            // Right forearm releases hood rigidly downward toward downtube bidon & lifts smoothly back to hood
            const float Dw = FMath::SmoothStep(0.0f, 0.20f, DrinkNorm) * (1.0f - FMath::SmoothStep(0.80f, 1.0f, DrinkNorm));
            BaseArmShift = FMath::Lerp(BaseArmShift, FVector(-6.0, -4.5, -10.0), static_cast<double>(Dw));
            ArmDeltaRot = FMath::Lerp(ArmDeltaRot, FRotator(-26.0f, -18.0f, -14.0f), Dw);
            WristLocalRot = FMath::Lerp(WristLocalRot, FRotator(-8.0f, -8.0f, 0.0f), Dw);
            FistCurlDeg = 36.0f * Dw;
        }

        const FQuat ArmDeltaQ(ArmDeltaRot);
        const FVector NewArmPos = HandsRefCS[IdxArm].GetLocation() + BaseArmShift;
        HandsWorkCS[IdxArm] = FTransform(ArmDeltaQ * HandsRefCS[IdxArm].GetRotation(), NewArmPos, HandsRefCS[IdxArm].GetScale3D());

        // Chain Hand rigidly at exact RefForearmSpan rotated by ArmDeltaQ -> ZERO forearm stretch!
        const FVector NewHandPos = NewArmPos + ArmDeltaQ.RotateVector(RefForearmSpan);
        const FQuat HandDeltaQ = ArmDeltaQ * FQuat(WristLocalRot);
        HandsWorkCS[IdxHand] = FTransform(HandDeltaQ * HandsRefCS[IdxHand].GetRotation(), NewHandPos, HandsRefCS[IdxHand].GetScale3D());

        const float FlickPhase = (FlickTimer > 0.0f) ? FMath::Sin(FMath::Clamp(FlickTimer / 0.28f, 0.0f, 1.0f) * PI) : 0.0f;
        const FQuat IndexFlickQ(FRotator(-FlickPhase * 15.0f - FistCurlDeg, -Side * FlickPhase * 22.0f, 0.0f));
        const FQuat MidFlickQ(FRotator(-FlickPhase * 12.0f - FistCurlDeg, -Side * FlickPhase * 18.0f, 0.0f));
        // Keep thumb tucked naturally alongside the curled index finger (no awkward sideways splay!)
        const FQuat ThumbCurlQ(FRotator(-FistCurlDeg * 0.35f, 0.0f, Side * FistCurlDeg * 0.25f));

        auto ChainFinger = [&](int32 FingerIdx, const FQuat& ExtraQ)
        {
            if (FingerIdx == INDEX_NONE) return;
            const FVector RefOff = HandsRefCS[FingerIdx].GetLocation() - HandsRefCS[IdxHand].GetLocation();
            const FVector NewFPos = HandsWorkCS[IdxHand].GetLocation() + HandDeltaQ.RotateVector(RefOff);
            const FQuat FinalQ = HandDeltaQ * ExtraQ;
            HandsWorkCS[FingerIdx] = FTransform(FinalQ * HandsRefCS[FingerIdx].GetRotation(), NewFPos, HandsRefCS[FingerIdx].GetScale3D());
        };

        ChainFinger(IdxIdx, IndexFlickQ);
        ChainFinger(IdxMid, MidFlickQ);
        ChainFinger(IdxThumb, ThumbCurlQ);
    };

    PoseHandSide(-1.0f, HIdxForearmL, HIdxHandL, HIdxIndexL, HIdxMiddleL, HIdxThumbL, LeftShiftFlickTimer);
    PoseHandSide( 1.0f, HIdxForearmR, HIdxHandR, HIdxIndexR, HIdxMiddleR, HIdxThumbR, RightShiftFlickTimer);

    for (int32 i = 0; i < N; ++i)
    {
        const int32 P = HandsRefParents[i];
        HandsWorkLocal[i] = (P == INDEX_NONE) ? HandsWorkCS[i] : HandsWorkCS[i].GetRelativeTransform(HandsWorkCS[P]);
        HandsWorkLocal[i].NormalizeRotation();
    }
    AnimInst->SetTargetLocalBoneTransforms(HandsWorkLocal);
}

void AAlpenRideCameraPawn::BuildHeadUnitScreen()
{
    const TCHAR* Cube = TEXT("/Engine/BasicShapes/Cube.Cube");
    const TCHAR* Cyl = TEXT("/Engine/BasicShapes/Cylinder.Cylinder");
    UMaterialInstanceDynamic* MatBezel = MakeColorMat(FLinearColor::FromSRGBColor(FColor(18, 22, 30, 255)));

    // Tilted 45 deg back toward the rider's eyes so the GPS display is crisp and face-on!
    const FVector ScreenCenter(9.6f, 0.0f, 5.55f);
    const FVector ScreenNormal(-0.70710678f, 0.0f, 0.70710678f);
    const FVector ScreenRight(0.0f, 1.0f, 0.0f);
    const FVector ScreenUp(0.70710678f, 0.0f, 0.70710678f);
    const float HalfW = 5.4f;    // 10.8 cm wide (matches 16:10 = 512x320)
    const float HalfH = 3.375f;  // 6.75 cm tall

    // Solid carbon bezel behind the screen + recessed mount stub (strictly behind bezel, ZERO screen penetration!)
    AddPart(CockpitRoot, TEXT("Ck_GpsMountStub"), Cyl, FVector(10.65f, 0.0f, 3.05f), FRotator::ZeroRotator, FVector(0.018f, 0.018f, 0.015f), MatBezel);
    AddPart(CockpitRoot, TEXT("Ck_GpsTiltedBezel"), Cube, ScreenCenter - ScreenNormal * 0.48f, FRotator(45.0f, 0.0f, 0.0f), FVector(0.0755f, 0.116f, 0.0085f), MatBezel);

    // Load UE5's built-in crisp vector TrueType Roboto font (rasterizes razor-sharp at native 1024x640!)
    if (!HeadUnitRobotoFont)
    {
        HeadUnitRobotoFont = LoadObject<UFont>(nullptr, TEXT("/Engine/EngineFonts/Roboto.Roboto"));
    }

    UMaterialInterface* BaseScreenMat = LoadObject<UMaterialInterface>(
        nullptr, TEXT("/Game/AlpenRide/Materials/M_GpsHeadUnitScreen.M_GpsHeadUnitScreen"));
    if (!BaseScreenMat)
    {
        UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] M_GpsHeadUnitScreen not found; keeping fallback UTextRenderComponent."));
        return;
    }

    // High-DPI 1024x640 Retina canvas with auto-mipmaps & trilinear filtering for razor-sharp angled text!
    HeadUnitCanvas = UCanvasRenderTarget2D::CreateCanvasRenderTarget2D(
        this, UCanvasRenderTarget2D::StaticClass(), 1024, 640);
    if (!HeadUnitCanvas)
    {
        return;
    }
    HeadUnitCanvas->bAutoGenerateMips = true;
    HeadUnitCanvas->AddressX = TA_Clamp;
    HeadUnitCanvas->AddressY = TA_Clamp;
    HeadUnitCanvas->Filter = TF_Trilinear;
    HeadUnitCanvas->ClearColor = FLinearColor::FromSRGBColor(FColor(9, 15, 29, 255));
    HeadUnitCanvas->OnCanvasRenderTargetUpdate.AddDynamic(this, &AAlpenRideCameraPawn::HandleHeadUnitCanvasUpdate);

    HeadUnitMat = UMaterialInstanceDynamic::Create(BaseScreenMat, this);
    if (HeadUnitMat)
    {
        HeadUnitMat->SetTextureParameterValue(TEXT("ScreenTex"), HeadUnitCanvas);
    }

    GpsScreenMesh = NewObject<UProceduralMeshComponent>(this, TEXT("Ck_GpsScreenQuad"));
    GpsScreenMesh->SetupAttachment(CockpitRoot);
    GpsScreenMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    GpsScreenMesh->SetCastShadow(false);

    TArray<FVector> Verts;
    Verts.Reserve(4);
    Verts.Add(ScreenCenter - ScreenRight * HalfW + ScreenUp * HalfH); // 0: Top-Left
    Verts.Add(ScreenCenter + ScreenRight * HalfW + ScreenUp * HalfH); // 1: Top-Right
    Verts.Add(ScreenCenter - ScreenRight * HalfW - ScreenUp * HalfH); // 2: Bottom-Left
    Verts.Add(ScreenCenter + ScreenRight * HalfW - ScreenUp * HalfH); // 3: Bottom-Right

    TArray<int32> Tris;
    AlpenRideMath::AddOrientedQuad(Tris, Verts, 0, 1, 2, 3, ScreenNormal);

    TArray<FVector> Normals = { ScreenNormal, ScreenNormal, ScreenNormal, ScreenNormal };
    TArray<FVector2D> UVs = {
        FVector2D(0.0, 0.0),
        FVector2D(1.0, 0.0),
        FVector2D(0.0, 1.0),
        FVector2D(1.0, 1.0)
    };
    TArray<FLinearColor> Colors;
    TArray<FProcMeshTangent> Tangents;
    GpsScreenMesh->CreateMeshSection_LinearColor(0, Verts, Tris, Normals, UVs, Colors, Tangents, false);
    if (HeadUnitMat)
    {
        GpsScreenMesh->SetMaterial(0, HeadUnitMat);
    }
    GpsScreenMesh->RegisterComponent();

    if (GpsHudText)
    {
        GpsHudText->SetVisibility(false);
    }
    HeadUnitCanvas->FastUpdateResource();
}

void AAlpenRideCameraPawn::HandleHeadUnitCanvasUpdate(UCanvas* Canvas, int32 Width, int32 Height)
{
    if (!Canvas || Width <= 0 || Height <= 0 || !GEngine) return;

    UFont* VectorFont = HeadUnitRobotoFont.Get();
    UFont* FallbackLg = GEngine->GetLargeFont();
    UFont* FallbackMd = GEngine->GetMediumFont();
    if (!FallbackLg) FallbackLg = FallbackMd;
    if (!FallbackMd) FallbackMd = FallbackLg;
    if (!VectorFont && !FallbackLg) return;

    const float Sx = static_cast<float>(Width) / 512.0f;  // 2.0 at 1024x640
    const float Sy = static_cast<float>(Height) / 320.0f; // 2.0 at 1024x640

    auto DrawRect = [Canvas, Sx, Sy](float X, float Y, float W, float H, const FColor& Col, float LumBoost = 1.0f)
    {
        FLinearColor Lin = FLinearColor::FromSRGBColor(Col) * LumBoost;
        Lin.A = 1.0f;
        FCanvasTileItem Tile(FVector2D(X * Sx, Y * Sy), FVector2D(W * Sx, H * Sy), Lin);
        Tile.BlendMode = SE_BLEND_Opaque;
        Canvas->DrawItem(Tile);
    };

    // Crisp native TrueType vector glyph renderer (ZERO bitmap font upscaling blur!)
    auto DrawVectorText = [Canvas, VectorFont, FallbackLg, FallbackMd, Sx, Sy](
        const FString& Text, float X, float Y, int32 PtSizeAt512, float MaxWidthAt512,
        const FColor& Col, bool bBold, bool bCenterX, bool bCenterY, float LumBoost = 1.25f)
    {
        if (Text.IsEmpty()) return;
        FLinearColor Lin = FLinearColor::FromSRGBColor(Col) * LumBoost;
        Lin.A = 1.0f;

        if (VectorFont)
        {
            int32 Pt = FMath::Max(12, FMath::RoundToInt(static_cast<float>(PtSizeAt512) * Sy));
            FSlateFontInfo FontInfo(VectorFont, Pt, bBold ? FName("Bold") : FName("Regular"));
            FCanvasTextItem Item(FVector2D(X * Sx, Y * Sy), FText::FromString(Text), FontInfo, Lin);
            Item.bCentreX = bCenterX;
            Item.bCentreY = bCenterY;
            if (PtSizeAt512 >= 24)
            {
                Item.EnableShadow(FLinearColor(0.0f, 0.0f, 0.0f, 0.65f), FVector2D(1.5f, 1.5f));
            }
            Item.BlendMode = SE_BLEND_Translucent;

            // Shrink point size cleanly if string exceeds column budget (keeping Scale = 1.0 native vector crispness!)
            const float MaxW = MaxWidthAt512 * Sx;
            if (MaxW > 0.0f)
            {
                const float EstW = static_cast<float>(Text.Len()) * static_cast<float>(Pt) * (bBold ? 0.66f : 0.58f);
                if (EstW > MaxW)
                {
                    Pt = FMath::Max(12, FMath::FloorToInt(static_cast<float>(Pt) * (MaxW / EstW)));
                    Item.SlateFontInfo = FSlateFontInfo(VectorFont, Pt, bBold ? FName("Bold") : FName("Regular"));
                }
            }
            Canvas->DrawItem(Item);
            return;
        }

        // Legacy fallback only if Engine Roboto font is missing
        UFont* F = bBold ? FallbackLg : FallbackMd;
        if (!F) return;
        float RawW = 0.0f, RawH = 0.0f;
        Canvas->TextSize(F, Text, RawW, RawH);
        float S = (static_cast<float>(PtSizeAt512) / 14.0f) * Sy;
        if (MaxWidthAt512 > 0.0f && RawW * S > MaxWidthAt512 * Sx)
        {
            S = FMath::Max(0.45f, S * ((MaxWidthAt512 * Sx) / FMath::Max(1.0f, RawW * S)));
        }
        FCanvasTextItem Item(FVector2D(X * Sx, Y * Sy), FText::FromString(Text), F, Lin);
        Item.Scale = FVector2D(S, S);
        Item.bCentreX = bCenterX;
        Item.bCentreY = bCenterY;
        Item.BlendMode = SE_BLEND_Translucent;
        Canvas->DrawItem(Item);
    };

    auto FormatClock = [](int32 TotalSec) -> FString
    {
        const int32 S = FMath::Max(0, TotalSec);
        const int32 Hrs = S / 3600;
        const int32 Mins = (S % 3600) / 60;
        const int32 Secs = S % 60;
        if (Hrs > 0) return FString::Printf(TEXT("%d:%02d:%02d"), Hrs, Mins, Secs);
        return FString::Printf(TEXT("%02d:%02d"), Mins, Secs);
    };

    // Virtual 512x320 layout coordinates automatically scaled 2x onto crisp 1024x640 Retina canvas!
    const float W = 512.0f;
    const float H = 320.0f;

    // 1. Background & crisp frame (deep Garmin/Wahoo navy, bright borders/dividers)
    DrawRect(0, 0, W, H, FColor(10, 16, 30));
    DrawRect(0, 0, W, 3, FColor(78, 106, 146), 1.15f);
    DrawRect(0, H - 3, W, 3, FColor(78, 106, 146), 1.15f);
    DrawRect(0, 0, 3, H, FColor(78, 106, 146), 1.15f);
    DrawRect(W - 3, 0, 3, H, FColor(78, 106, 146), 1.15f);

    // Compute zone info
    const float Ratio = TargetPose.PowerW / FMath::Max(80.0f, RiderFtpW);
    const TCHAR* ZoneLabel = TEXT("Z1");
    FColor ZoneColor(206, 224, 240);
    FColor ZoneBg(36, 52, 74);
    if (Ratio >= 1.21f)      { ZoneLabel = TEXT("Z6+"); ZoneColor = FColor(255, 118, 110); ZoneBg = FColor(152, 32, 34); }
    else if (Ratio >= 1.06f) { ZoneLabel = TEXT("Z5");  ZoneColor = FColor(255, 168, 96);  ZoneBg = FColor(146, 54, 20); }
    else if (Ratio >= 0.91f) { ZoneLabel = TEXT("Z4");  ZoneColor = FColor(253, 224, 71);  ZoneBg = FColor(132, 76, 20); }
    else if (Ratio >= 0.76f) { ZoneLabel = TEXT("Z3");  ZoneColor = FColor(110, 238, 165); ZoneBg = FColor(22, 104, 54); }
    else if (Ratio >= 0.56f) { ZoneLabel = TEXT("Z2");  ZoneColor = FColor(102, 212, 255); ZoneBg = FColor(14, 92, 138); }

    // 2. Top status bar (y: 3..55) — bold high-contrast typography readable at saddle distance
    DrawRect(3, 3, W - 6, 52, FColor(20, 33, 58));
    DrawRect(14, 14, 30, 30, FColor(220, 38, 38), 1.25f);
    DrawVectorText(TEXT("+"), 29, 28, 24, 28, FColor::White, true, true, true, 1.35f);
    DrawVectorText(TEXT("ALPENRIDE"), 54, 29, 21, 192, FColor(246, 250, 255), true, false, true, 1.30f);

    // Zone pill
    DrawRect(256, 10, 84, 37, ZoneBg, 1.20f);
    DrawVectorText(ZoneLabel, 298, 28, 20, 76, ZoneColor, true, true, true, 1.35f);

    // Gear / ERG badge
    FString GearText = TargetPose.bErgActive
        ? TEXT("ERG MODE")
        : TargetPose.GearLabel.Replace(TEXT("\u00D7"), TEXT("x"));
    if (GearText.IsEmpty()) GearText = TEXT("50x17");
    DrawRect(350, 10, 148, 37, TargetPose.bErgActive ? FColor(225, 29, 72) : FColor(38, 55, 82), 1.20f);
    DrawVectorText(GearText, 424, 28, 20, 138, FColor(248, 250, 252), true, true, true, 1.35f);

    // 3. Middle Primary Row (y: 58..206): POWER | SPEED | CADENCE
    const float ColW = W / 3.0f;
    DrawRect(ColW - 1, 64, 2, 134, FColor(68, 92, 128), 1.15f);
    DrawRect(ColW * 2.0f - 1, 64, 2, 134, FColor(68, 92, 128), 1.15f);

    // Col 1: POWER
    const float C1 = ColW * 0.5f;
    DrawVectorText(TEXT("POWER"), C1, 75, 17, 152, FColor(208, 222, 238), true, true, true, 1.25f);
    DrawVectorText(FString::Printf(TEXT("%.0f"), TargetPose.PowerW), C1 - 12, 125, 44, 122, ZoneColor, true, true, true, 1.35f);
    DrawVectorText(TEXT("W"), C1 + 58, 136, 18, 28, FColor(210, 224, 240), true, true, true, 1.25f);
    if (TargetPose.bWorkoutActive && TargetPose.WorkoutTargetW > 0.5f)
    {
        DrawVectorText(FString::Printf(TEXT("TGT %.0fW"), TargetPose.WorkoutTargetW), C1, 182, 17, 154, FColor(253, 224, 71), true, true, true, 1.30f);
    }
    else
    {
        const FString AvgP = (TargetPose.AvgPowerW >= 0.0f)
            ? FString::Printf(TEXT("AVG %.0fW"), TargetPose.AvgPowerW)
            : TEXT("AVG --");
        DrawVectorText(AvgP, C1, 182, 17, 154, FColor(226, 234, 246), true, true, true, 1.25f);
    }

    // Col 2: SPEED
    const float C2 = ColW * 1.5f;
    const float Kmh = TargetPose.SpeedMs * 3.6f;
    DrawVectorText(TEXT("SPEED"), C2, 75, 17, 152, FColor(208, 222, 238), true, true, true, 1.25f);
    DrawVectorText(FString::Printf(TEXT("%.1f"), Kmh), C2, 120, 42, 152, FColor(250, 252, 255), true, true, true, 1.35f);
    DrawVectorText(TEXT("km/h"), C2, 155, 15, 110, FColor(208, 222, 238), true, true, true, 1.22f);
    const FString AvgS = (TargetPose.AvgSpeedKmh >= 0.0f)
        ? FString::Printf(TEXT("AVG %.1f"), TargetPose.AvgSpeedKmh)
        : TEXT("AVG --");
    DrawVectorText(AvgS, C2, 182, 17, 154, FColor(226, 234, 246), true, true, true, 1.25f);

    // Col 3: CADENCE
    const float C3 = ColW * 2.5f;
    DrawVectorText(TEXT("CADENCE"), C3, 75, 17, 152, FColor(208, 222, 238), true, true, true, 1.25f);
    DrawVectorText(FString::Printf(TEXT("%.0f"), TargetPose.CadenceRpm), C3 - 10, 125, 44, 114, FColor(250, 252, 255), true, true, true, 1.35f);
    DrawVectorText(TEXT("rpm"), C3 + 52, 136, 17, 46, FColor(210, 224, 240), true, true, true, 1.25f);
    const FString AvgR = (TargetPose.AvgCadenceRpm >= 0.0f)
        ? FString::Printf(TEXT("AVG %.0f"), TargetPose.AvgCadenceRpm)
        : TEXT("AVG --");
    DrawVectorText(AvgR, C3, 182, 17, 154, FColor(226, 234, 246), true, true, true, 1.25f);

    // Horizontal divider
    DrawRect(12, 206, W - 24, 2, FColor(68, 92, 128), 1.15f);

    // 4. Bottom Secondary Row (y: 214..312): TIME | GRADE | DIST | HR
    const float BotW = W * 0.25f;
    for (int32 i = 1; i < 4; ++i)
    {
        DrawRect(BotW * i - 1, 220, 2, 82, FColor(68, 92, 128), 1.15f);
    }

    const float B1 = BotW * 0.5f;
    const bool bShowBlockTime = TargetPose.bWorkoutActive && TargetPose.WorkoutTargetW > 0.5f;
    DrawVectorText(bShowBlockTime ? TEXT("BLOCK") : TEXT("TIME"), B1, 233, 16, 114, FColor(208, 222, 238), true, true, true, 1.25f);
    const FString TimeStr = bShowBlockTime
        ? FormatClock(TargetPose.WorkoutBlockRemainingSec)
        : FormatClock(TargetPose.TotalElapsedSec);
    DrawVectorText(TimeStr, B1, 276, 27, 116, FColor(250, 252, 255), true, true, true, 1.35f);

    const float B2 = BotW * 1.5f;
    const float GradePct = TargetPose.Grade * 100.0f;
    const FColor GradeCol = (GradePct >= 8.0f) ? FColor(251, 113, 133)
                          : (GradePct < -1.0f) ? FColor(92, 208, 255)
                          : FColor(250, 252, 255);
    DrawVectorText(TEXT("GRADE"), B2, 233, 16, 114, FColor(208, 222, 238), true, true, true, 1.25f);
    DrawVectorText(FString::Printf(TEXT("%+.1f%%"), GradePct), B2, 276, 27, 116, GradeCol, true, true, true, 1.35f);

    const float B3 = BotW * 2.5f;
    const double DistKm = TargetPose.DistanceM * 0.001;
    DrawVectorText(TEXT("DIST"), B3, 233, 16, 114, FColor(208, 222, 238), true, true, true, 1.25f);
    DrawVectorText(FString::Printf(TEXT("%.1f km"), DistKm), B3, 276, 25, 116, FColor(250, 252, 255), true, true, true, 1.35f);

    const float B4 = BotW * 3.5f;
    const bool bHasHr = TargetPose.HeartRateBpm > 0;
    DrawVectorText(TEXT("HR"), B4, 233, 16, 114, FColor(208, 222, 238), true, true, true, 1.25f);
    DrawVectorText(
        bHasHr ? FString::Printf(TEXT("%d"), TargetPose.HeartRateBpm) : TEXT("--"),
        B4, 276, 28, 112,
        bHasHr ? FColor(251, 113, 133) : FColor(168, 184, 204),
        true, true, true, 1.35f);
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
            Bridge->OnCyclistAction.AddUObject(this, &AAlpenRideCameraPawn::HandleCyclistAction);
            HandleProfileUpdated(Bridge->GetLatestProfile());
            HandleWeatherUpdated(Bridge->GetLatestWeather());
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
    bHasSmoothedBikeWorld = false;
    SmoothedDroneDistCm = 500.0f;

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
    if (CyclistComp)
    {
        CyclistComp->SetWeatherState(Weather);
    }
    SyncCockpitHandsMaterials();
}

void AAlpenRideCameraPawn::HandleProfileUpdated(const FAlpenRideRiderProfile& Profile)
{
    RiderFtpW = FMath::Max(80.0f, Profile.FtpW);
    if (CyclistComp)
    {
        CyclistComp->SetRiderProfile(Profile);
    }
    SyncCockpitHandsMaterials();
}

void AAlpenRideCameraPawn::HandleCyclistAction(const FString& Action)
{
    if (!CyclistComp) return;
    if (Action == TEXT("drink"))
    {
        CyclistComp->TriggerDrink();
    }
    else if (Action == TEXT("celebrate"))
    {
        CyclistComp->TriggerCelebrate();
    }
    else if (Action == TEXT("wave"))
    {
        CyclistComp->TriggerWave();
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

    FHitResult BestHit;
    if (AlpenRideMath::TraceVisibleTerrain(
            World, ACesium3DTileset::StaticClass(), TraceStart, TraceEnd, ApproxWorldPos.Z, 1600.0, QueryParams, BestHit))
    {
        OutGroundZCm = BestHit.Location.Z;
        return true;
    }
    return false;
}

void AAlpenRideCameraPawn::Tick(float DeltaTime)
{
    Super::Tick(DeltaTime);
    if (!bHasPose) return;

    static double LastTickWallSec = 0.0;
    const double NowWallSec = FPlatformTime::Seconds();
    const double WallMs = (LastTickWallSec > 0.0) ? (NowWallSec - LastTickWallSec) * 1000.0 : 0.0;
    LastTickWallSec = NowWallSec;

    if ((DeltaTime > 0.08f || WallMs > 80.0) && GFrameCounter > 120)
    {
        const float GpuMs = FPlatformTime::ToMilliseconds(RHIGetGPUFrameCycles());
        float TerrainPct = -1.0f, BldgPct = -1.0f;
        if (UWorld* W = GetWorld())
        {
            for (TActorIterator<ACesium3DTileset> It(W); It; ++It)
            {
                const FString U = It->GetUrl();
                if (U.Contains(TEXT("terrain"))) TerrainPct = It->GetLoadProgress();
                else if (U.Contains(TEXT("buildings"))) BldgPct = It->GetLoadProgress();
            }
        }
        UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] Hitch %.1fms (wall=%.1fms) | GPU=%.1f | cesium=(T=%.0f%% B=%.0f%%) | spd=%.1f yawRate=%.2f cockpit=%d mode=%s"),
            DeltaTime * 1000.0f, WallMs, GpuMs, TerrainPct, BldgPct,
            TargetPose.SpeedMs, PoseYawRateRadPerSec, TargetPose.bShowCockpit ? 1 : 0, *TargetPose.CameraMode);
    }
    const double CamT0 = FPlatformTime::Seconds();
    double HudCanvasMs = 0.0;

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
    const FVector RawBikeWorld = ExtrapolatedBase + Right * 80.0f;

    // Velocity-tracked bike position filter: eliminates 60 Hz WebSocket arrival jitter that causes
    // horizontal sawtooth flicker & TSR ghosting when viewed from the side in Drone orbit mode!
    if (!bHasSmoothedBikeWorld || FVector::DistSquared(SmoothedBikeWorld, RawBikeWorld) > 1800.0 * 1800.0)
    {
        SmoothedBikeWorld = RawBikeWorld;
        bHasSmoothedBikeWorld = true;
    }
    else
    {
        const float SafeDt = FMath::Clamp(DeltaTime, 0.001f, 0.05f);
        const float SpeedCmPerSec = FMath::Clamp(TargetPose.SpeedMs, 0.0f, 35.0f) * 100.0f;
        const FVector PredictedBike = SmoothedBikeWorld + ExtrapDir * (SpeedCmPerSec * SafeDt);
        SmoothedBikeWorld = FMath::VInterpTo(PredictedBike, RawBikeWorld, SafeDt, 12.0f);
        SmoothedBikeWorld.Z = FMath::FInterpTo(SmoothedBikeWorld.Z, RawBikeWorld.Z, SafeDt, 16.0f);
    }
    const FVector BikeWorld = SmoothedBikeWorld;

    const bool bIsChase = (TargetPose.CameraMode == TEXT("chase"));
    const bool bIsDrone = (TargetPose.CameraMode == TEXT("drone"));
    const bool bShow3dCockpit = (!bIsChase && !bIsDrone && TargetPose.bShowCockpit);
    const bool bShow3dCyclist = (bIsChase || bIsDrone);

    if (CockpitRoot)
    {
        if (CockpitRoot->IsVisible() != bShow3dCockpit)
        {
            CockpitRoot->SetVisibility(bShow3dCockpit, true);
            if (GpsHudText && HeadUnitCanvas)
            {
                GpsHudText->SetVisibility(false);
            }
            if (bShow3dCockpit)
            {
                LastHudRefreshSec = -1.0f;
            }
        }
        if (bShow3dCockpit)
        {
            VibTimeSec += DeltaTime;
            // UE5 FRotator::Roll is clockwise looking down +X (+Roll tilts right), matching LeanAngleRad > 0 on right turns!
            const float LeanRoll = FMath::RadiansToDegrees(TargetPose.LeanAngleRad * 0.45f);
            // Cobblestone (Via Tremola) & gravel micro-vibration scaled by speed + subtle climbing breathing sway
            const float SpeedFac = FMath::Clamp(TargetPose.SpeedMs / 6.0f, 0.0f, 1.0f);
            const float VibAmpCm = (TargetPose.Surface == TEXT("cobblestone")) ? 0.24f
                                 : (TargetPose.Surface == TEXT("gravel")) ? 0.14f : 0.0f;
            const float VibZ = VibAmpCm * SpeedFac * FMath::Sin(VibTimeSec * 62.0f);
            const float VibY = VibAmpCm * 0.5f * SpeedFac * FMath::Cos(VibTimeSec * 47.0f);
            const float EffortBreath = FMath::Clamp(TargetPose.PowerW / 320.0f, 0.15f, 1.0f) * 0.18f * FMath::Sin(VibTimeSec * 2.1f);
            const float ClimbBarRockDeg = FMath::Sin(CockpitCrankPhaseRad) * 3.2f * SmoothCockpitStandW;
            CockpitRoot->SetRelativeLocation(FVector(42.0f, VibY, -18.5f + VibZ + EffortBreath));
            CockpitRoot->SetRelativeRotation(FRotator(0.0f, 0.0f, LeanRoll + ClimbBarRockDeg));
            UpdateCockpitHandsAnimation(DeltaTime);
            const float RefreshInterval = HeadUnitCanvas ? 0.25f : 0.10f;
            if (LastHudRefreshSec < 0.0f || (VibTimeSec - LastHudRefreshSec) >= RefreshInterval)
            {
                LastHudRefreshSec = VibTimeSec;
                if (HeadUnitCanvas)
                {
                    const double Ht = FPlatformTime::Seconds();
                    HeadUnitCanvas->FastUpdateResource();
                    HudCanvasMs = (FPlatformTime::Seconds() - Ht) * 1000.0;
                }
                else if (GpsHudText)
                {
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
        const FVector DroneUnitDir = FVector(FMath::Cos(DroneAngleRad) * 500.0f, FMath::Sin(DroneAngleRad) * 500.0f, 225.0f).GetSafeNormal();
        float TargetDistCm = 548.0f;
        if (GetWorld())
        {
            FHitResult CamHit;
            FCollisionQueryParams CamParams(SCENE_QUERY_STAT(AlpenRideCamCollide), false, this);
            const FVector AnchorPt = BikeWorld + FVector(0.0, 0.0, RiderEyeH * 0.72f);
            if (GetWorld()->LineTraceSingleByChannel(CamHit, AnchorPt, AnchorPt + DroneUnitDir * TargetDistCm, ECC_Visibility, CamParams))
            {
                TargetDistCm = FMath::Max(220.0f, (CamHit.Location - AnchorPt).Size() - 42.0f);
            }
        }
        // Smoothly filter drone obstacle pull-in/out so roadside poles & bushes never cause camera jump flicker!
        const float DistRate = (TargetDistCm < SmoothedDroneDistCm) ? 14.0f : 3.5f;
        SmoothedDroneDistCm = FMath::FInterpTo(SmoothedDroneDistCm, TargetDistCm, DeltaTime, DistRate);
        DesiredPos = BikeWorld + FVector(0.0, 0.0, RiderEyeH * 0.45f) + DroneUnitDir * SmoothedDroneDistCm;
        const FVector LookTarget = BikeWorld + Forward * 22.0f + FVector(0, 0, RiderEyeH * 0.62f);
        DesiredRot = (LookTarget - DesiredPos).Rotation();
    }
    else
    {
        // Rock-steady 1st-person cyclist eye level scaled to rider HeightCm — level Alpine horizon framing!
        DesiredPos = BikeWorld + FVector(0, 0, RiderEyeH);
        DesiredRot = FRotator(RoadRot.Pitch - 0.5f, RoadRot.Yaw, FMath::RadiansToDegrees(TargetPose.LeanAngleRad * 0.20f));
    }

    // Wall/tunnel camera collision avoidance for Chase camera (Drone handles smooth radius above!)
    if (bIsChase && GetWorld())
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
    else if (bIsDrone)
    {
        // Lock Drone camera directly onto the velocity-smoothed BikeWorld + smoothly filtered orbit radius
        // so the cyclist never judders or TSR-ghosts against the camera while riding at 30-60 km/h!
        SmoothPos = DesiredPos;
        SmoothRot = FMath::RInterpTo(SmoothRot, DesiredRot, DeltaTime, 18.0f);
    }
    else
    {
        const float InterpSpeed = (!bIsChase) ? 14.0f : 12.0f;
        SmoothPos = FMath::VInterpTo(SmoothPos, DesiredPos, DeltaTime, InterpSpeed);
        SmoothRot = FMath::RInterpTo(SmoothRot, DesiredRot, DeltaTime, InterpSpeed);
    }

    // Move camera pawn FIRST, then commit absolute cyclist world transform & pose so child bounds stay 100% crisp!
    SetActorLocationAndRotation(SmoothPos, SmoothRot);

    if (CyclistComp)
    {
        CyclistComp->SetInTunnel(TargetPose.Structure == TEXT("tunnel") || TargetPose.Structure == TEXT("gallery"));
        CyclistComp->SetGearLabel(TargetPose.GearLabel);
        CyclistComp->SetHeartRateBpm(TargetPose.HeartRateBpm);
        CyclistComp->SetCyclistVisible(bShow3dCyclist);
        // Always tick CyclistComp state machine cleanly (even in 1st-person) so D/V gestures & summit tracking stay live!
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

    const double CamTotalMs = (FPlatformTime::Seconds() - CamT0) * 1000.0;
    if (CamTotalMs >= 15.0)
    {
        UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] CameraPawnTick %.1fms (hudCanvas=%.1fms)"), CamTotalMs, HudCanvasMs);
    }
}
