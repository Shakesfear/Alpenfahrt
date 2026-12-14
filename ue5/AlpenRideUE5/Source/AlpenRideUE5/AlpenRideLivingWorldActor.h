#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "AlpenRideTypes.h"
#include "AlpenRideLivingWorldActor.generated.h"

class UInstancedStaticMeshComponent;
class USceneComponent;
class UStaticMeshComponent;
class UMaterialInterface;
class UMaterialInstanceDynamic;
class AAlpenRideRoadBuilderActor;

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

    // Instanced Swiss Vehicle Meshes (zero per-car actor overhead!)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<UInstancedStaticMeshComponent> CarBodySilverISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<UInstancedStaticMeshComponent> CarBodyDarkISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<UInstancedStaticMeshComponent> CarBodyWhiteISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Traffic")
    TObjectPtr<UInstancedStaticMeshComponent> PostBusYellowISM;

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

    // 3D Articulated Pacing / Ghost Cyclist
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Pacer")
    TObjectPtr<USceneComponent> PacerRoot;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Pacer")
    TObjectPtr<USceneComponent> PacerFrontWheel;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Pacer")
    TObjectPtr<USceneComponent> PacerRearWheel;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Pacer")
    TObjectPtr<USceneComponent> PacerLeftThigh;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Pacer")
    TObjectPtr<USceneComponent> PacerLeftShin;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Pacer")
    TObjectPtr<USceneComponent> PacerRightThigh;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Pacer")
    TObjectPtr<USceneComponent> PacerRightShin;

protected:
    virtual void BeginPlay() override;
    virtual void Tick(float DeltaTime) override;

private:
    void BuildAssetsAndPacerMesh();
    UMaterialInstanceDynamic* MakeColorMat(const FLinearColor& Color);
    UStaticMeshComponent* AddPacerPart(
        USceneComponent* Parent, const TCHAR* Name, const TCHAR* ShapePath,
        const FVector& RelPos, const FRotator& RelRot, const FVector& RelScale,
        UMaterialInterface* Mat);

    void HandleRouteLoaded(const FAlpenRideRouteData& Route);
    void HandlePoseUpdated(const FAlpenRideRiderPose& Pose);
    void HandleWeatherUpdated(const FAlpenRideWeatherState& Weather);
    void SeedTrafficAroundRider(double CenterDistM);
    void UpdateTraffic(float DeltaTime);
    void UpdatePacerCyclist(float DeltaTime);

    TWeakObjectPtr<AAlpenRideRoadBuilderActor> CachedRoadBuilder;
    TArray<FSwissTrafficVehicle> Vehicles;

    double RouteTotalDistanceM = 0.0;
    double RiderDistanceM = 0.0;
    float RiderSpeedMs = 0.0f;
    float CurrentTimeOfDayHours = 9.0f;
    bool bHasRoute = false;
    bool bAssetsBuilt = false;

    double PacerDistanceM = 35.0;
    float PacerCrankRad = 0.0f;
    float PacerWheelDeg = 0.0f;
};
