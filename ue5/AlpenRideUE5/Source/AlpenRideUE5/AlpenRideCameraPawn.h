#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Pawn.h"
#include "AlpenRideTypes.h"
#include "AlpenRideCameraPawn.generated.h"

class UCameraComponent;
class USpotLightComponent;
class USceneComponent;
class UStaticMeshComponent;
class UTextRenderComponent;
class UProceduralMeshComponent;
class USkeletalMeshComponent;
class USkeletalMesh;
class UCanvasRenderTarget2D;
class UCanvas;
class UFont;
class UMaterialInstanceDynamic;
class ACesiumGeoreference;
class AAlpenRideRoadBuilderActor;
class UAlpenRideCyclistComponent;

/**
 * Driven at 60-120 FPS by incoming WebSocket RiderPose telemetry from the laptop browser.
 * Includes a toggleable 1st-Person carbon aero handlebar + GPS computer cockpit and a full
 * animated 3D carbon road bike + pedaling Swiss-jersey cyclist avatar for Chase & Drone cameras!
 */
UCLASS()
class ALPENRIDEUE5_API AAlpenRideCameraPawn : public APawn
{
    GENERATED_BODY()

public:
    AAlpenRideCameraPawn();

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Camera")
    TObjectPtr<UCameraComponent> Camera;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Lighting")
    TObjectPtr<USpotLightComponent> BikeHeadlight;

    // 1st-Person Carbon Aero Handlebar & Live 3D GPS Bike Computer Cockpit
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Cockpit")
    TObjectPtr<USceneComponent> CockpitRoot;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Cockpit")
    TObjectPtr<UTextRenderComponent> GpsHudText;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Cockpit")
    TObjectPtr<UProceduralMeshComponent> GpsScreenMesh;

    // Phase 2: 1st-Person Gloved Hands & Forearms mounted on SM_AeroCockpit with live shifting fingers
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Cockpit")
    TObjectPtr<USkeletalMeshComponent> CockpitHandsMesh;

    UPROPERTY(Transient)
    TObjectPtr<USkeletalMesh> LoadedCockpitHandsAsset;

    UPROPERTY(Transient)
    TObjectPtr<UCanvasRenderTarget2D> HeadUnitCanvas;

    UPROPERTY(Transient)
    TObjectPtr<UFont> HeadUnitRobotoFont;

    UPROPERTY(Transient)
    TObjectPtr<UMaterialInstanceDynamic> HeadUnitMat;

    // 3rd-Person Anthropometric Road Bike + Biomechanical IK Cyclist Avatar (visible in Chase & Drone modes)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Avatar")
    TObjectPtr<UAlpenRideCyclistComponent> CyclistComp;

protected:
    virtual void BeginPlay() override;
    virtual void Tick(float DeltaTime) override;

private:
    void BuildCockpitAndCyclistMeshes();
    void InitializeCockpitHands();
    void SyncCockpitHandsMaterials();
    void UpdateCockpitHandsAnimation(float DeltaTime);
    void BuildHeadUnitScreen();
    UFUNCTION()
    void HandleHeadUnitCanvasUpdate(UCanvas* Canvas, int32 Width, int32 Height);
    UStaticMeshComponent* AddPart(
        USceneComponent* Parent, const TCHAR* Name, const TCHAR* ShapePath,
        const FVector& RelPos, const FRotator& RelRot, const FVector& RelScale,
        UMaterialInterface* Mat);
    UMaterialInstanceDynamic* MakeColorMat(const FLinearColor& Color);

    void HandleRouteLoaded(const FAlpenRideRouteData& Route);
    void HandlePoseUpdated(const FAlpenRideRiderPose& Pose);
    void HandleWeatherUpdated(const FAlpenRideWeatherState& Weather);
    void HandleProfileUpdated(const FAlpenRideRiderProfile& Profile);
    void HandleCyclistAction(const FString& Action);
    bool SampleCesiumGroundZ(const FVector& ApproxWorldPos, double& OutGroundZCm) const;

    double OriginLat = 46.5284;
    double OriginLon = 8.6092;
    double OriginElevationM = 1175.0;

    static constexpr double SwissGeoidUndulationM = 0.0;

    FAlpenRideRiderPose TargetPose;
    bool bHasPose = false;
    bool bInitialized = false;
    bool bHasSmoothedGround = false;
    bool bHasSmoothedBikeWorld = false;
    bool bMeshesBuilt = false;
    double SmoothedGroundZCm = 0.0;
    FVector SmoothedBikeWorld = FVector::ZeroVector;
    float SmoothedDroneDistCm = 500.0f;
    float TimeSinceLastPoseSec = 0.0f;
    float PoseYawRateRadPerSec = 0.0f;
    float PrevPoseHeadingRad = 0.0f;
    double PrevPoseTimeSec = -1.0;
    float VibTimeSec = 0.0f;
    float DroneAngleRad = 0.0f;
    float CurrentTimeOfDayHours = 9.0f;
    float RiderFtpW = 260.0f;
    float LastHudRefreshSec = -1.0f;
    // Phase 2 1st-Person Hands RefSkeleton & Live Shifting Finger State
    bool bCockpitHandsReady = false;
    TArray<int32> HandsRefParents;
    TArray<FTransform> HandsRefLocal;
    TArray<FTransform> HandsRefCS;
    TArray<FTransform> HandsWorkCS;
    TArray<FTransform> HandsWorkLocal;
    int32 HIdxForearmL = INDEX_NONE;
    int32 HIdxHandL = INDEX_NONE;
    int32 HIdxIndexL = INDEX_NONE;
    int32 HIdxMiddleL = INDEX_NONE;
    int32 HIdxThumbL = INDEX_NONE;
    int32 HIdxForearmR = INDEX_NONE;
    int32 HIdxHandR = INDEX_NONE;
    int32 HIdxIndexR = INDEX_NONE;
    int32 HIdxMiddleR = INDEX_NONE;
    int32 HIdxThumbR = INDEX_NONE;
    FString LastObservedGearLabel;
    int32 LastFrontGearTeeth = 50;
    int32 LastRearGearTeeth = 21;
    float LeftShiftFlickTimer = 0.0f;
    float RightShiftFlickTimer = 0.0f;
    float SmoothCockpitDropsW = 0.0f;
    float SmoothCockpitTopsW = 0.0f;
    float SmoothCockpitStandW = 0.0f;
    float CockpitCrankPhaseRad = 0.0f;
    FVector SmoothPos = FVector(65.0f, 0.0f, 150.0f);
    FRotator SmoothRot = FRotator(-2.0f, -90.0f, 0.0f);
    TWeakObjectPtr<AAlpenRideRoadBuilderActor> CachedRoadBuilder;
};
