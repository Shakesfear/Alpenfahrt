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

struct FAlpineBird
{
    double AnchorDistM = 0.0;
    float AnchorLatM = 0.0f;
    float HeightM = 45.0f;
    float OrbitRadiusM = 28.0f;
    float OrbitSpeedRad = 0.35f;
    float PhaseRad = 0.0f;
    float WingSpanM = 1.6f;
    float FlapFreqHz = 3.8f;
    uint8 Species = 0; // 0=Soaring buzzard/chough, 1=Darting meadow swallow
};

struct FAlpineAnimal
{
    FVector GroundPos = FVector::ZeroVector;
    FVector GroundNormal = FVector::UpVector;
    float YawDeg = 0.0f;
    float Scale = 1.0f;
    float GrazePhase = 0.0f;
    float GrazeSpeed = 0.32f;
    uint8 Species = 0; // 0=Swiss cow, 1=Alpine sheep
    uint8 Breed = 0;   // Cow: 0=Braunvieh, 1=Fleckvieh, 2=Holstein | Sheep: 0=White, 1=Valais Blacknose
    uint8 Pose = 0;    // Cow: 0=Standing, 1=Grazing, 2=Resting | Sheep: 0=Standing, 1=Grazing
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

    // Phase 3 Swiss municipal orange snowplow (Schneepflug) active when SnowDepthM > 0.15m
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Winter")
    TObjectPtr<UInstancedStaticMeshComponent> SnowplowISM;

    // Snow Ultra Improvement #3b: Kicked-up translucent slush & snow powder plumes behind winter traffic wheels
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Winter")
    TObjectPtr<UInstancedStaticMeshComponent> TireSprayISM;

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

    // Articulated Alpine Birds (body + flapping left/right wings) & Grazing Swiss Meadow Animals
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> BirdBodyISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> BirdWingLISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> BirdWingRISM;

    // Sculpted Multi-Material Alpine Livestock ISMs (3 cow breeds x 3 poses + 2 sheep breeds x 2 poses)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> CowBraunStandISM;
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> CowBraunGrazeISM;
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> CowBraunRestISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> CowFleckStandISM;
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> CowFleckGrazeISM;
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> CowFleckRestISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> CowHolstStandISM;
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> CowHolstGrazeISM;
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> CowHolstRestISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> SheepWhiteStandISM;
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> SheepWhiteGrazeISM;
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> SheepBlackStandISM;
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Wildlife")
    TObjectPtr<UInstancedStaticMeshComponent> SheepBlackGrazeISM;

    // Phase 1 Non-Winter: Swiss summer hay bales (Heuballen) & terraced lake-slope vineyard rows (Rebberge)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NonWinter")
    TObjectPtr<UInstancedStaticMeshComponent> HayBalesISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NonWinter")
    TObjectPtr<UInstancedStaticMeshComponent> VineyardRowsISM;

    // Phase 2 Non-Winter: Wind-heeling Swiss lake sailboats & iconic white Zuerichsee passenger Kursschiff steamer
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NonWinter")
    TObjectPtr<UInstancedStaticMeshComponent> SailboatsISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NonWinter")
    TObjectPtr<UInstancedStaticMeshComponent> LakeSteamersISM;

    // Phase 3 Non-Winter: weathered larch-timber Swiss Alpine mountain hay barns (Maiensaess)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NonWinter")
    TObjectPtr<UInstancedStaticMeshComponent> MaiensassBarnsISM;

    // Phase 4 Non-Winter: colourful thermaling Swiss Alpine paragliders
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NonWinter")
    TObjectPtr<UInstancedStaticMeshComponent> ParaglidersRedISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NonWinter")
    TObjectPtr<UInstancedStaticMeshComponent> ParaglidersBlueISM;

    // Phase 5 Non-Winter: fluttering summer meadow butterflies & multi-rider Swiss club peloton!
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NonWinter")
    TObjectPtr<UInstancedStaticMeshComponent> ButterflyISM;

    // 3D Anthropometric & Biomechanical IK AI Pacing Cyclist (optional)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Pacer")
    TObjectPtr<UAlpenRideCyclistComponent> PacerCyclistComp;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Pacer")
    TObjectPtr<UAlpenRideCyclistComponent> PelotonRiderAComp;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Pacer")
    TObjectPtr<UAlpenRideCyclistComponent> PelotonRiderBComp;

    // 3D Electric-Cyan PR Phantom Ghost Cyclist (paces fastest recorded ride on route; hidden during workouts)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Ghost")
    TObjectPtr<UAlpenRideCyclistComponent> GhostCyclistComp;

    // Floating glowing cyan diamond beacon above the PR Phantom Ghost helmet so it stands out immediately
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Ghost")
    TObjectPtr<UStaticMeshComponent> GhostBeaconMesh;

    /** Returns active wheel-track stamp world points (X, Y, RadiusCm, Strength) for RT_SnowDeform. */
    void GetActiveDeformStamps(TArray<FVector4>& OutStamps) const;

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
    void UpdateSnowplow(float DeltaTime);
    void BuildWildlifeAssets();
    void SeedBirdsAroundRider(double CenterDistM);
    void ClearAllWildlifeInstances();
    void UpdateBirds(float DeltaTime);
    void UpdateAnimals(float DeltaTime);
    void UpdateAgriculturalProps();
    void UpdateLakeWatercraft(float DeltaTime);
    void UpdateParagliders(float DeltaTime);
    void UpdateButterflies(float DeltaTime);
    void UpdatePacerCyclist(float DeltaTime);
    void SetGhostVisible(bool bVisible);
    void UpdatePrGhostCyclist(float DeltaTime);
    void UpdateWorkoutArch();

    TWeakObjectPtr<AAlpenRideRoadBuilderActor> CachedRoadBuilder;
    TArray<FSwissTrafficVehicle> Vehicles;
    TArray<FAlpineBird> Birds;
    TArray<FAlpineAnimal> Animals;
    TMap<int32, int32> HerdSlotNextMember;
    TMap<int32, int32> HerdSlotHitCount;
    TMap<int32, int32> HerdSlotRetries;
    TMap<int32, double> HerdSlotRetryAfterSec;
    FVector TrackedRoadOriginPt = FVector::ZeroVector;
    bool bHasTrackedRoadOrigin = false;
    float WildlifeTimeSec = 0.0f;
    float AnimalUpdateAccumSec = 0.0f;
    int32 LastHerdSeedSlot = INDEX_NONE;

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
    bool bShowCows = true;
    float CurrentSnowDepthM = 0.0f;
    FString CurrentSeasonPhase = TEXT("summer");
    TSet<int32> AgriSlotsProbed;
    TArray<FTransform> HayBaleXforms;
    TArray<FTransform> VineyardXforms;
    TArray<FTransform> MaiensassXforms;
    bool bAgriInstancesDirty = false;
    bool bPrevHayVisible = true;
    bool bPrevVineVisible = true;
    float CurrentWindSpeedMs = 2.0f;
    float CurrentWindFromDeg = 220.0f;
    bool bStormShelterActive = false;
    bool bFogShelterActive = false;
    float CurrentTemperatureC = 16.0f;
    float ParagliderUpdateAccumSec = 0.0f;
    float ButterflyUpdateAccumSec = 0.0f;
    double PelotonOncomingDistM = 120.0;
    struct FLakeBoat
    {
        FVector AnchorPos = FVector::ZeroVector;
        float HeadingRad = 0.0f;
        float OrbitRadiusCm = 4500.0f;
        float SpeedCmS = 220.0f;
        float PhaseRad = 0.0f;
        bool bIsSteamer = false;
    };
    TArray<FLakeBoat> LakeBoats;
    float LakeBoatRescanAccumSec = 0.0f;
    float LakeBoatUpdateAccumSec = 0.0f;
    double SnowplowDistanceM = 85.0;
    bool bSnowplowSeeded = false;
    bool bSnowShelterActive = false;
    bool bGhostCurrentlyVisible = false;
    double TargetPrGhostDistM = -1.0;
    double SmoothPrGhostDistM = -1.0;
    float PrGhostSpeedMs = 0.0f;
    float GhostBeaconTimeSec = 0.0f;
};
