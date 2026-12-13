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
 * Supports rock-steady 1st Person (zero vertical pedaling bob), dynamic Chase, and scenic
 * Alpine Drone cameras plus an automatic warm bike headlight SpotLight for Alpine Night & Tunnels.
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
    void HandlePoseUpdated(const FAlpenRideRiderPose& Pose);
    void HandleWeatherUpdated(const FAlpenRideWeatherState& Weather);
    ACesiumGeoreference* FindGeoreference() const;

    FAlpenRideRiderPose TargetPose;
    bool bHasPose = false;
    bool bInitialized = false;
    float DroneAngleRad = 0.0f;
    float CurrentTimeOfDayHours = 9.0f;
    FVector SmoothPos = FVector::ZeroVector;
    FRotator SmoothRot = FRotator::ZeroRotator;
};
