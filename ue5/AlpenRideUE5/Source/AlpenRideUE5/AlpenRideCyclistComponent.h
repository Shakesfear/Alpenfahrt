#pragma once

#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "AlpenRideTypes.h"
#include "AlpenRideCyclistComponent.generated.h"

class USceneComponent;
class UProceduralMeshComponent;
class UInstancedStaticMeshComponent;
class USkeletalMeshComponent;
class USkeletalMesh;
class UAlpenRideCyclistAnimInstance;
class UMaterialInterface;
class UMaterialInstanceDynamic;

enum class EBikeArchetype : uint8
{
    AeroRoad = 0,
    AlpineClimber = 1,
    SwissGravel = 2,
    TimeTrial = 3,
};

/**
 * Scientifically calibrated anthropometric & bike-fit parameters derived from rider HeightCm & WeightKg
 * using Winter / Drillis-Contini human body segment proportions, Du Bois / BMI somatotype volume scaling,
 * and Greg LeMond's 88.3% inseam bike-fit formula.
 */
struct FAlpenRideAnthropometry
{
    float HeightCm = 178.0f;
    float WeightKg = 75.0f;
    float Bmi = 23.67f;
    float MassRatio = 1.066f;

    // Anatomical segment lengths (cm)
    float InseamCm = 84.0f;
    float ThighLenCm = 43.6f;
    float ShinLenCm = 42.0f;
    float CleatToAnkleCm = 10.7f;
    float ShoeLenCm = 26.3f;
    float TorsoLenCm = 52.0f;
    float UpperArmLenCm = 32.8f;
    float ForearmLenCm = 29.5f;
    float HeadScale = 1.0f;

    // Regional anatomical girth/width multipliers (BMI-driven volume scaling)
    float ThighGirth = 1.03f;
    float CalfGirth = 1.03f;
    float WaistGirth = 1.04f;
    float BellyDepthCm = 0.0f;
    float ChestGirth = 1.03f;
    float ArmGirth = 1.03f;
    float ShoulderHalfW = 19.6f;
    float HipHalfW = 10.2f;

    // Custom-fitted road bike geometry (cm, 700c wheel radius = 34.0 cm)
    float WheelRadiusCm = 34.0f;
    float CrankLenCm = 17.25f;
    float SaddleToBBCm = 74.2f;
    float FrameReachCm = 40.3f;
    float FrameStackCm = 56.6f;
    float StemLenCm = 10.5f;
    float BarHalfWCm = 20.4f;
    float RearAxleX = -44.0f;
    float FrontAxleX = 57.5f;
    FVector BottomBracket = FVector(-3.0f, 0.0f, 27.5f);
    FVector SaddleTop = FVector(-24.0f, 0.0f, 98.6f);
    FVector HeadTubeTop = FVector(37.3f, 0.0f, 84.1f);
    FVector HeadTubeBot = FVector(41.5f, 0.0f, 70.2f);
    FVector BarClamp = FVector(47.2f, 0.0f, 88.2f);

    // Weight/size biomechanical modifiers
    float UprightsOffsetDeg = 0.0f;   // Higher BMI subtly opens hip angle at TDC
    float KneeTdcClearanceCm = 0.0f;  // Lateral knee tracking clearance at TDC
    float SwayInertiaScale = 1.0f;    // Lighter climbers rock snappier; heavier riders rock smoother
    float EyeHeightSeatedCm = 148.0f; // 1st-person camera eye level matching rider height
};

enum class ECyclistApparelTier : uint8
{
    Summer = 0,
    CoolSpringAutumn = 1,
    RainShell = 2,
    WinterThermal = 3,
};

/**
 * Continuous biomechanical posture & crank state (smoothly damped across Seated Hoods,
 * Aero Drops, Standing "Danseuse" Climb, and Freewheel Coasting with outside-foot corner drop).
 */
struct FAlpenRideCyclistState
{
    float StandWeight = 0.0f;
    float DropsWeight = 0.0f;
    float TopsWeight = 0.0f;
    float SuperTuckWeight = 0.0f;
    float StandstillWeight = 0.0f;
    float CoastWeight = 0.0f;
    float EffortLevel = 0.35f;
    float FatigueLevel = 0.0f;
    float SweatLevel = 0.0f;
    float WindFlutter = 0.0f;
    float SmoothLeanRad = 0.0f;
    float BreathPhaseRad = 0.0f;
    float CrankAngleRad = 0.0f;
    float WheelAngleDeg = 0.0f;
    float ElapsedSec = 0.0f;
    // Phase 3 Expressive Gesture Timers
    float DrinkElapsedSec = -1.0f;       // 0..4.6 s active bidon hydration sequence (<0 = inactive)
    float NextAutoDrinkSec = 58.0f;      // Periodic low-grade recovery hydration reminder
    float CelebrateElapsedSec = -1.0f;   // 0..3.6 s hands-up pass summit / finish victory salute
    float ShoulderCheckTimer = 0.0f;     // 0..1.25 s glance over left/right shoulder for passing traffic
    float ShoulderCheckSide = -1.0f;     // -1 = left shoulder check, +1 = right
    float WaveTimer = 0.0f;              // 0..1.4 s friendly nod/wave to oncoming cyclist
    float BrowWipeTimer = 0.0f;          // 0..1.7 s quick climbing sweat brow wipe
    float ClimbEffortAccumSec = 0.0f;    // Tracks sustained climbing duration for summit salute & brow wipe
    float ClimbElevGainApproxM = 0.0f;   // Tracks continuous climbing elevation gain for Passhöhe crest detection
};

/**
 * Intricate, anatomically sculpted 3D road bike & biomechanical cyclist component with:
 * - Full Height & Weight anthropometric proportions + LeMond custom bike-fit frame sizing (XS–XXL)
 * - Rotating 52T crankset, forged crank arms (165–175mm), and level clipless pedals
 * - Exact analytical 2-bone Leg IK (Hip -> Knee -> Ankle -> Cleat locked to pedal spindle)
 * - Biomechanical 360° ankling + freewheel outside-foot corner drop
 * - Multi-segment articulated spine (Pelvis -> Lumbar/Ribcage with live breathing -> Stabilized Head)
 * - Exact 3D 2-bone Arm IK locked onto steered brake hoods or curved aero drops
 * - Sculpted multi-ring procedural meshes (hollow spoked 700c aero wheels, disc rotors, cassette,
 *   chain, dual water bottles, aero helmet with vents & visor, Swiss national jersey with pockets & cross)
 */
UCLASS(ClassGroup=(AlpenRide), meta=(BlueprintSpawnableComponent))
class ALPENRIDEUE5_API UAlpenRideCyclistComponent : public UActorComponent
{
    GENERATED_BODY()

public:
    UAlpenRideCyclistComponent();

    static FAlpenRideAnthropometry ComputeAnthropometry(float HeightCm, float WeightKg);

    /** Creates the scene hierarchy attached to ParentRoot (must be called in owner's constructor). */
    void CreateSubobjects(AActor* Owner, USceneComponent* ParentRoot, const FString& NamePrefix);

    /** Configures visual theme (e.g. Swiss Red for player, Alpine Cobalt Blue for pacer) and builds procedural geometry. */
    void InitializeVisuals(const FLinearColor& JerseyColor, const FLinearColor& FrameAccentColor, bool bShowSwissCross);

    /** Updates rider height/weight and rebuilds custom-fitted bike frame & anatomical limb meshes when changed. */
    void SetRiderProfile(const FAlpenRideRiderProfile& Profile);

    /** Switches cyclist into crisp translucent holographic cyan Fresnel PR Ghost mode! */
    void SetGhostHologramMode(bool bGhost);

    /** Forces full-detail LOD0 on the player cyclist so orbiting Drone cameras never pop/flicker LODs. */
    void SetForceHeroLod(bool bForce);

    /** Selects one of the 4 Swiss bike archetypes (AeroRoad, AlpineClimber, SwissGravel, TimeTrial) and rebuilds bike meshes. */
    void SetBikeArchetype(EBikeArchetype InArchetype);
    EBikeArchetype GetBikeArchetype() const { return BikeArchetype; }

    /** Updates live gearing (e.g. "50x21") to translate the 12-speed rear derailleur & scale animated chain velocity. */
    void SetGearLabel(const FString& InGearLabel);

    /** Switches rear radar taillight into fast-pulse alert mode when traffic approaches from behind. */
    void SetTrafficApproaching(bool bApproaching) { bTrafficApproaching = bApproaching; }

    /** Phase 3 Expressive Athlete AI Triggers (hotkey D/V, situational traffic/peloton, or summit crest). */
    void TriggerDrink();
    void TriggerCelebrate();
    void TriggerShoulderCheck(float SideSign = -1.0f);
    void TriggerWave();
    void SetHeartRateBpm(int32 InHeartRateBpm) { CurrentHeartRateBpm = InHeartRateBpm; }

    bool IsDrinking() const { return State.DrinkElapsedSec >= 0.0f; }
    bool IsCelebrating() const { return State.CelebrateElapsedSec >= 0.0f; }
    float GetDrinkNormalized() const { return (State.DrinkElapsedSec >= 0.0f) ? FMath::Clamp(State.DrinkElapsedSec / 4.6f, 0.0f, 1.0f) : -1.0f; }
    float GetCelebrateNormalized() const { return (State.CelebrateElapsedSec >= 0.0f) ? FMath::Clamp(State.CelebrateElapsedSec / 3.6f, 0.0f, 1.0f) : -1.0f; }
    float GetStandstillWeight() const { return State.StandstillWeight; }
    float GetSuperTuckWeight() const { return State.SuperTuckWeight; }

    /** Helper exposing the active sleeve/glove/accent materials so 1st-person cockpit hands stay 100% weather-synced! */
    UMaterialInterface* GetActiveSleeveMaterial() const;
    UMaterialInterface* GetGloveMaterial() const { return MatGlove; }
    UMaterialInterface* GetJerseyMaterial() const { return MatJersey; }

    /** Automatically adapts cyclist apparel tier (Summer / Cool Warmers / Rain Shell / Winter Thermal) & eyewear tint to live weather. */
    void SetWeatherState(const FAlpenRideWeatherState& Weather);

    /** Switches eyewear lenses to clear when entering Alpine tunnels/galleries. */
    void SetInTunnel(bool bTunnel);

    /** Shows or hides the entire 3D bike + cyclist hierarchy. */
    void SetCyclistVisible(bool bVisible);
    bool IsCyclistVisible() const { return bIsVisible; }

    /** Exact world position just in front of the rider's mouth (for 3rd-person cold-air breath sync). */
    bool GetMouthWorldLocation(FVector& OutWorldPos, FVector& OutForwardDir) const;

    ECyclistApparelTier GetApparelTier() const { return ActiveApparelTier; }

    /** Places the cyclist root in world space and advances full biomechanical IK for this frame. */
    void UpdateKinematics(
        float DeltaTime,
        const FVector& BikeWorldPos,
        const FRotator& RoadRot,
        float SpeedMs,
        float CadenceRpm,
        float PowerW,
        float Grade,
        float LeanAngleRad,
        const FString& Posture);

    const FAlpenRideAnthropometry& GetAnthropometry() const { return Anthro; }
    float GetStandWeight() const { return State.StandWeight; }
    float GetEyeHeightCm() const { return Anthro.EyeHeightSeatedCm + State.StandWeight * 14.0f - State.DropsWeight * 11.0f; }

private:
    void EnsureMaterials();
    void InitializeSkeletalRider();
    void ApplySkeletalMaterials();
    void UpdateSkeletalRiderPose(
        float SafeSpeed,
        float ActiveFactor,
        float BreathWave,
        float DoubleFreqBob,
        float PedalPushWave,
        float BikeRockDeg,
        const FVector& PelvisPos,
        const FRotator& PelvisRot,
        float SpineForwardLeanFromVertDeg,
        float SpinePitchDeg,
        float SpineTwistYawDeg,
        float SpineCounterRollDeg,
        float HeadYawDeg,
        float HeadRollDeg,
        const FTransform& SteerXf);
    void RebuildAllMeshes();
    void BuildBikeFrameMesh();
    void BuildWheelMesh(UProceduralMeshComponent* WheelMesh, bool bIsRear);
    void BuildCranksetMesh();
    void BuildSteerCockpitMesh();
    void BuildDerailleurMesh();
    void BuildDowntubeBidonMesh();
    void BuildWheelBlurDisc(UProceduralMeshComponent* BlurMesh);
    void InitializeRearSpray();
    void UpdateDrivetrainAndEffects(float Dt, float SafeSpeed, float SafeCadence, bool bCoasting);
    void BuildPelvisMesh();
    void BuildTorsoMesh();
    void BuildHeadHelmetMesh();
    void BuildThighMesh(UProceduralMeshComponent* Mesh, float Side);
    void BuildShinMesh(UProceduralMeshComponent* Mesh, float Side);
    void BuildShoeMesh(UProceduralMeshComponent* Mesh, float Side);
    void BuildUpperArmMesh(UProceduralMeshComponent* Mesh, float Side);
    void BuildForearmMesh(UProceduralMeshComponent* Mesh, float Side);

    UMaterialInstanceDynamic* MakeMat(const FLinearColor& Color);
    static void OrientSegmentBetween(
        USceneComponent* Comp,
        const FVector& StartPos,
        const FVector& EndPos,
        const FVector& HintUpAxis);

    // Hierarchy
    UPROPERTY() TObjectPtr<USceneComponent> RootPivot;
    UPROPERTY() TObjectPtr<USceneComponent> BikeRigPivot;      // Counter-rocks ("danseuse") around road contact patch
    UPROPERTY() TObjectPtr<USceneComponent> SteerPivot;        // Pivots around 73° head-tube steering axis
    UPROPERTY() TObjectPtr<USceneComponent> RearWheelPivot;
    UPROPERTY() TObjectPtr<USceneComponent> FrontWheelPivot;
    UPROPERTY() TObjectPtr<USceneComponent> CrankPivot;        // Rotates 52T chainring + left/right forged crank arms
    UPROPERTY() TObjectPtr<USceneComponent> DerailleurPivot;   // Translates laterally across 12-speed cassette cogs!
    UPROPERTY() TObjectPtr<USceneComponent> PelvisPivot;       // Seated/standing pelvis center
    UPROPERTY() TObjectPtr<USceneComponent> SpinePivot;        // Lumbar flexion, counter-twist, counter-roll
    UPROPERTY() TObjectPtr<USceneComponent> RibcagePivot;      // Breathing expansion + chest/shoulders
    UPROPERTY() TObjectPtr<USceneComponent> HeadPivot;         // Vestibular-stabilized head + corner look-ahead

    // Procedural sculpted meshes
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> FrameMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> RearWheelMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> FrontWheelMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> RearSpokeBlurMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> FrontSpokeBlurMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> DerailleurMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> DowntubeBidonMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> CranksetMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> SteerMesh;
    UPROPERTY() TObjectPtr<UInstancedStaticMeshComponent> RearSprayISM;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> PelvisMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> TorsoMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> HeadHelmetMesh;

    UPROPERTY() TObjectPtr<UProceduralMeshComponent> LeftThighMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> LeftShinMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> LeftShoeMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> RightThighMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> RightShinMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> RightShoeMesh;

    UPROPERTY() TObjectPtr<UProceduralMeshComponent> LeftUpperArmMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> LeftForearmMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> RightUpperArmMesh;
    UPROPERTY() TObjectPtr<UProceduralMeshComponent> RightForearmMesh;

    // Phase 0: Unified CC0 Skeletal Cyclist Mesh (SK_AlpenCyclist) + Native C++ AnimInstance
    UPROPERTY() TObjectPtr<USkeletalMeshComponent> CyclistSkelMesh;
    UPROPERTY() TObjectPtr<USkeletalMesh> LoadedCyclistSkelAsset;

    // Materials (reusing cooked PBR assets + dynamic color instances)
    UPROPERTY() TObjectPtr<UMaterialInterface> MatCarbon;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatFrameAccent;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatMetal;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatTire;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatTape;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatJersey;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatBib;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatWhite;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatSkin;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatVisor;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatGlove;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatSwissCross;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatHair;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatWarmer;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatRainShell;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatWinterThermal;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatWinterOvershoe;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatBottle;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatScreen;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatTaillight;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatTanWallTire;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatChain;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatSpokeBlur;
    UPROPERTY() TObjectPtr<UMaterialInterface> MatPrGhost;

    // UPROPERTY-rooted MIDs for live zero-alloc Phase 1/2/4 physiology/wind/eyewear/drivetrain/studio updates
    UPROPERTY() TObjectPtr<UMaterialInstanceDynamic> SkinDynMat;
    UPROPERTY() TObjectPtr<UMaterialInstanceDynamic> JerseyDynMat;
    UPROPERTY() TObjectPtr<UMaterialInstanceDynamic> FrameAccentDynMat;
    UPROPERTY() TObjectPtr<UMaterialInstanceDynamic> HelmetDynMat;
    UPROPERTY() TObjectPtr<UMaterialInstanceDynamic> HairDynMat;
    UPROPERTY() TObjectPtr<UMaterialInstanceDynamic> WarmerDynMat;
    UPROPERTY() TObjectPtr<UMaterialInstanceDynamic> RainShellDynMat;
    UPROPERTY() TObjectPtr<UMaterialInstanceDynamic> WinterThermalDynMat;
    UPROPERTY() TObjectPtr<UMaterialInstanceDynamic> VisorDynMat;
    UPROPERTY() TObjectPtr<UMaterialInstanceDynamic> ChainDynMat;
    UPROPERTY() TObjectPtr<UMaterialInstanceDynamic> SpokeBlurDynMat;
    UPROPERTY() TObjectPtr<UMaterialInstanceDynamic> TaillightDynMat;

    ECyclistApparelTier ActiveApparelTier = ECyclistApparelTier::Summer;
    ECyclistApparelTier WeatherComputedTier = ECyclistApparelTier::Summer;
    EBikeArchetype BikeArchetype = EBikeArchetype::AeroRoad;
    bool bGhostHologramMode = false;
    float CurrentTempC = 18.0f;
    float CurrentWindSpeedMs = 2.0f;
    float CurrentWetness = 0.0f;
    bool bWeatherWantsClearLens = false;
    bool bInTunnel = false;
    bool bTrafficApproaching = false;

    // Live 12-speed drivetrain state
    int32 FrontChainringTeeth = 50;
    int32 RearCassetteTeeth = 21;
    float SmoothDerailleurNorm = 0.45f; // 0 = 11T outer small cog, 1 = 34T inner climbing cog
    float ChainScrollPhase = 0.0f;
    float RearSprayTimeSec = 0.0f;
    bool bRearSprayReady = false;
    int32 CurrentHeartRateBpm = -1;
    FVector DowntubeBidonRestPos = FVector(12.0, 0.0, 46.0);
    FRotator DowntubeBidonRestRot = FRotator(42.0f, 0.0f, 0.0f);

    // Cached RefSkeleton data for exact Ref-Pose Delta Basis IK (zero twist / zero string lookup per frame)
    bool bUsingSkeletalRider = false;
    TArray<int32> RefBoneParents;
    TArray<FTransform> RefBoneLocal;
    TArray<FTransform> RefBoneCS;
    TArray<FTransform> WorkPoseCS;
    TArray<FTransform> WorkPoseLocal;

    int32 IdxRoot = INDEX_NONE;
    int32 IdxPelvis = INDEX_NONE;
    int32 IdxSpine1 = INDEX_NONE;
    int32 IdxSpine2 = INDEX_NONE;
    int32 IdxSpine3 = INDEX_NONE;
    int32 IdxNeck = INDEX_NONE;
    int32 IdxHead = INDEX_NONE;
    int32 IdxPonytail = INDEX_NONE;
    int32 IdxClavL = INDEX_NONE;
    int32 IdxUpArmL = INDEX_NONE;
    int32 IdxLoArmL = INDEX_NONE;
    int32 IdxHandL = INDEX_NONE;
    int32 IdxIndexL = INDEX_NONE;
    int32 IdxClavR = INDEX_NONE;
    int32 IdxUpArmR = INDEX_NONE;
    int32 IdxLoArmR = INDEX_NONE;
    int32 IdxHandR = INDEX_NONE;
    int32 IdxIndexR = INDEX_NONE;
    int32 IdxThighL = INDEX_NONE;
    int32 IdxCalfL = INDEX_NONE;
    int32 IdxFootL = INDEX_NONE;
    int32 IdxToeL = INDEX_NONE;
    int32 IdxThighR = INDEX_NONE;
    int32 IdxCalfR = INDEX_NONE;
    int32 IdxFootR = INDEX_NONE;
    int32 IdxToeR = INDEX_NONE;

    FLinearColor ThemeJerseyColor = FLinearColor(0.84f, 0.05f, 0.08f);
    FLinearColor ThemeFrameColor = FLinearColor(0.84f, 0.05f, 0.08f);
    bool bThemeSwissCross = true;
    bool bInitialized = false;
    bool bIsVisible = false;

    FAlpenRideRiderProfile CurrentProfile;
    FAlpenRideAnthropometry Anthro;
    FAlpenRideCyclistState State;
};
