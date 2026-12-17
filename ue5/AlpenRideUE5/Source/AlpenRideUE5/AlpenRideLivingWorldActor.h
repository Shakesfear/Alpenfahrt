#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "AlpenRideTypes.h"
#include "AlpenRideLivingWorldActor.generated.h"

class UInstancedStaticMeshComponent;
class USceneComponent;
class UStaticMeshComponent;
class USpotLightComponent;
class UMaterialInterface;
class UMaterialInstanceDynamic;
class AAlpenRideRoadBuilderActor;
class UAlpenRideCyclistComponent;

struct FSwissTrafficVehicle
{
    double DistanceM = 0.0;
    float Direction = -1.0f; // -1 = oncoming lane, +1 = overtaking/same lane
    float SpeedMs = 14.0f;
    uint8 Style = 0;         // 0=Silver Sedan, 1=Dark Sedan, 2=White Van, 3=Yellow Swiss PostBus
};

/**
 * Brings the Swiss cycling world to life inside UE 5.9 (#7):
 * 1. Spline-following AI Swiss Traffic (silver/dark sedans, white vans, and iconic yellow
 *    Swiss PostAuto / PostBus on passes & cantonal roads, with automatic dusk/night/tunnel lights)
 * 2. Articulated 3D Pacing / Ghost Cyclist riding ahead along the route at realistic tempo!
 */
UCLASS()
class ALPENRIDEUE5_API AAlpenRideLivingWorldActor : public AActor
{
    GENERATED_BODY()

public:
    AAlpenRideLivingWorldActor();

    // Sculpted Multi-Material Swiss Vehicle ISMs (zero per-car actor overhead, real automotive PBR!)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<UInstancedStaticMeshComponent> CarBodySilverISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<UInstancedStaticMeshComponent> CarBodyDarkISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<UInstancedStaticMeshComponent> CarBodyBlueISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<UInstancedStaticMeshComponent> CarBodyWhiteISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<UInstancedStaticMeshComponent> PostBusYellowISM;

    // Dynamic vehicle headlight beams for the 2 closest oncoming/nearby vehicles at night & inside tunnels!
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<USpotLightComponent> TrafficHeadlightA;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<USpotLightComponent> TrafficHeadlightB;

    // Legacy cube fallback ISMs (unused when sculpted SM_Swiss* StaticMeshes are present)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<UInstancedStaticMeshComponent> PostBusStripeRedISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<UInstancedStaticMeshComponent> VehicleCabinGlassISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<UInstancedStaticMeshComponent> VehicleWheelISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<UInstancedStaticMeshComponent> VehicleHeadlightISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<UInstancedStaticMeshComponent> VehicleTaillightISM;

    // 3D Anthropometric & Biomechanical IK AI Pacing Cyclist (optional)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Pacer")
    TObjectPtr<UAlpenRideCyclistComponent> PacerCyclistComp;

    // 3D Electric-Cyan PR Phantom Ghost Cyclist (paces fastest recorded ride on route; hidden during workouts)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Ghost")
    TObjectPtr<UAlpenRideCyclistComponent> GhostCyclistComp;

    // Floating glowing cyan diamond beacon above the PR Phantom Ghost helmet so it stands out immediately
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Ghost")
    TObjectPtr<UStaticMeshComponent> GhostBeaconMesh;

    // Glowing 3D Overhead Workout Section Transition Arch (visible in final 15s before each interval)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Workout")
    TObjectPtr<USceneComponent> WorkoutArchRoot;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Workout")
    TObjectPtr<UStaticMeshComponent> WorkoutArchLeftPillar;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Workout")
    TObjectPtr<UStaticMeshComponent> WorkoutArchRightPillar;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Workout")
    TObjectPtr<UStaticMeshComponent> WorkoutArchTopBeam;

protected:
    virtual void BeginPlay() override;
    virtual void Tick(float DeltaTime) override;

private:
    void BuildAssetsAndPacerMesh();
    UMaterialInstanceDynamic* MakeColorMat(const FLinearColor& Color);
    static FLinearColor GetZoneLinearColor(int32 Zone);

    void HandleRouteLoaded(const FAlpenRideRouteData& Route);
    void HandlePoseUpdated(const FAlpenRideRiderPose& Pose);
    void HandleWeatherUpdated(const FAlpenRideWeatherState& Weather);
    void HandleProfileUpdated(const FAlpenRideRiderProfile& Profile);
    void SeedTrafficAroundRider(double CenterDistM);
    void ClearAllTrafficInstances();
    void UpdateTraffic(float DeltaTime);
    void UpdatePacerCyclist(float DeltaTime);
    void SetGhostVisible(bool bVisible);
    void UpdatePrGhostCyclist(float DeltaTime);
    void UpdateWorkoutArch();

    TWeakObjectPtr<AAlpenRideRoadBuilderActor> CachedRoadBuilder;
    TArray<FSwissTrafficVehicle> Vehicles;

    double RouteTotalDistanceM = 0.0;
    double RiderDistanceM = 0.0;
    float RiderSpeedMs = 0.0f;
    float CurrentTimeOfDayHours = 9.0f;
    bool bHasRoute = false;
    bool bAssetsBuilt = false;
    bool bUsingSculptedVehicles = false;

    double PacerDistanceM = 35.0;

    UPROPERTY()
    TObjectPtr<UMaterialInstanceDynamic> WorkoutArchBeamMat;

    bool bWorkoutArchActive = false;
    double WorkoutArchDistM = -1.0;
    int32 WorkoutArchZone = 2;

    bool bShowTraffic = true;
    bool bShowOtherRiders = true;
    bool bShowPrGhost = false;
    bool bGhostCurrentlyVisible = false;
    double TargetPrGhostDistM = -1.0;
    double SmoothPrGhostDistM = -1.0;
    float PrGhostSpeedMs = 0.0f;
    float GhostBeaconTimeSec = 0.0f;
};
