#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Pawn.h"
#include "AlpenRideTypes.h"
#include "AlpenRideCameraPawn.generated.h"

class UCameraComponent;
class USpotLightComponent;
class USceneComponent;
class UStaticMeshComponent;
class UMaterialInstanceDynamic;
class ACesiumGeoreference;
class AAlpenRideRoadBuilderActor;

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

    // 1st-Person Carbon Aero Handlebar & GPS Head-Unit Cockpit (toggled by Handlebar Cockpit button)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Cockpit")
    TObjectPtr<USceneComponent> CockpitRoot;

    // 3rd-Person Road Bike + Pedaling Swiss-Jersey Cyclist Avatar (visible in Chase & Drone modes)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Avatar")
    TObjectPtr<USceneComponent> CyclistRoot;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Avatar")
    TObjectPtr<USceneComponent> FrontWheelPivot;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Avatar")
    TObjectPtr<USceneComponent> RearWheelPivot;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Avatar")
    TObjectPtr<USceneComponent> RiderTorsoPivot;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Avatar")
    TObjectPtr<USceneComponent> LeftThighPivot;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Avatar")
    TObjectPtr<USceneComponent> LeftShinPivot;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Avatar")
    TObjectPtr<USceneComponent> RightThighPivot;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Avatar")
    TObjectPtr<USceneComponent> RightShinPivot;

protected:
    virtual void BeginPlay() override;
    virtual void Tick(float DeltaTime) override;

private:
    void BuildCockpitAndCyclistMeshes();
    UStaticMeshComponent* AddPart(
        USceneComponent* Parent, const TCHAR* Name, const TCHAR* ShapePath,
        const FVector& RelPos, const FRotator& RelRot, const FVector& RelScale,
        UMaterialInterface* Mat);
    UMaterialInstanceDynamic* MakeColorMat(const FLinearColor& Color);

    void HandleRouteLoaded(const FAlpenRideRouteData& Route);
    void HandlePoseUpdated(const FAlpenRideRiderPose& Pose);
    void HandleWeatherUpdated(const FAlpenRideWeatherState& Weather);
    bool SampleCesiumGroundZ(const FVector& ApproxWorldPos, double& OutGroundZCm) const;

    double OriginLat = 46.5284;
    double OriginLon = 8.6092;
    double OriginElevationM = 1175.0;

    static constexpr double SwissGeoidUndulationM = 0.0;

    FAlpenRideRiderPose TargetPose;
    bool bHasPose = false;
    bool bInitialized = false;
    bool bHasSmoothedGround = false;
    bool bMeshesBuilt = false;
    double SmoothedGroundZCm = 0.0;
    float TimeSinceLastPoseSec = 0.0f;
    float DroneAngleRad = 0.0f;
    float CrankAngleRad = 0.0f;
    float WheelAngleDeg = 0.0f;
    float CurrentTimeOfDayHours = 9.0f;
    FVector SmoothPos = FVector(65.0f, 0.0f, 150.0f);
    FRotator SmoothRot = FRotator(-2.0f, -90.0f, 0.0f);
    TWeakObjectPtr<AAlpenRideRoadBuilderActor> CachedRoadBuilder;
};
