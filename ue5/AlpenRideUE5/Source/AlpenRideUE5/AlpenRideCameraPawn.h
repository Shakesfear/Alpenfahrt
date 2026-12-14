#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Pawn.h"
#include "AlpenRideTypes.h"
#include "AlpenRideCameraPawn.generated.h"

class UCameraComponent;
class USpotLightComponent;
class ACesiumGeoreference;

/**
 * Driven at 60-120 FPS by incoming WebSocket RiderPose telemetry from the laptop browser.
 * Uses CesiumGeoreference WGS84 double-precision coordinates + vertical physics LineTrace snapping
 * onto Google Photorealistic 3D Tiles (so the cyclist stays locked cleanly onto real Swiss roads!),
 * with rock-steady 1st Person (zero pedaling bob), Chase, and Drone cameras.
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

protected:
    virtual void BeginPlay() override;
    virtual void Tick(float DeltaTime) override;

private:
    void HandleRouteLoaded(const FAlpenRideRouteData& Route);
    void HandlePoseUpdated(const FAlpenRideRiderPose& Pose);
    void HandleWeatherUpdated(const FAlpenRideWeatherState& Weather);
    bool SampleCesiumGroundZ(const FVector& ApproxWorldPos, double& OutGroundZCm) const;

    double OriginLat = 46.5284;
    double OriginLon = 8.6092;
    double OriginElevationM = 1175.0;

    // Approximate Swiss EGM96/EGM2008 geoid undulation (ellipsoidal = orthometric + ~49m)
    static constexpr double SwissGeoidUndulationM = 49.0;

    FAlpenRideRiderPose TargetPose;
    bool bHasPose = false;
    bool bInitialized = false;
    bool bHasSmoothedGround = false;
    double SmoothedGroundZCm = 0.0;
    float TimeSinceLastPoseSec = 0.0f;
    float DroneAngleRad = 0.0f;
    float CurrentTimeOfDayHours = 9.0f;
    FVector SmoothPos = FVector(65.0f, 0.0f, 150.0f);
    FRotator SmoothRot = FRotator(-2.0f, -90.0f, 0.0f);
};
