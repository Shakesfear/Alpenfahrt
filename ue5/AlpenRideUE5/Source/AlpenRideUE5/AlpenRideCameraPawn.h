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

    // 3rd-Person Anthropometric Road Bike + Biomechanical IK Cyclist Avatar (visible in Chase & Drone modes)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Avatar")
    TObjectPtr<UAlpenRideCyclistComponent> CyclistComp;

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
    void HandleProfileUpdated(const FAlpenRideRiderProfile& Profile);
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
    float PoseYawRateRadPerSec = 0.0f;
    float PrevPoseHeadingRad = 0.0f;
    double PrevPoseTimeSec = -1.0;
    float VibTimeSec = 0.0f;
    float DroneAngleRad = 0.0f;
    float CurrentTimeOfDayHours = 9.0f;
    float RiderFtpW = 260.0f;
    float LastHudRefreshSec = -1.0f;
    FVector SmoothPos = FVector(65.0f, 0.0f, 150.0f);
    FRotator SmoothRot = FRotator(-2.0f, -90.0f, 0.0f);
    TWeakObjectPtr<AAlpenRideRoadBuilderActor> CachedRoadBuilder;
};
