#pragma once

#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "AlpenRideTypes.h"
#include "AlpenRideMathHelpers.h"
#include "AlpenRideFoliageComponent.generated.h"

class UInstancedStaticMeshComponent;
class UMaterialInterface;
class ACesiumGeoreference;
class AAlpenRideRoadBuilderActor;

USTRUCT()
struct FSavedDeciduousMaterialSet
{
    GENERATED_BODY()

    UPROPERTY()
    TArray<TObjectPtr<UMaterialInterface>> Materials;
};

/**
 * Modular component owning all UE 5.9 Nanite 3D botanical forests (Fir, Pine, Broadleaf,
 * Village Orchard trees), shrubs, ferns, alpine rocks, wildflowers, and the 90,000-instance
 * continuous Swiss meadow/crop carpet.
 *
 * Streams compact binary ARF1 forest chunks off-thread via AsyncTask (eliminating 400ms
 * GameThread JSON hitches) and places distant (>260m) DTM2-verified trees with ZERO raycasts!
 */
UCLASS(ClassGroup=(AlpenRide), meta=(BlueprintSpawnableComponent))
class ALPENRIDEUE5_API UAlpenRideFoliageComponent : public UActorComponent
{
    GENERATED_BODY()

public:
    UAlpenRideFoliageComponent();

    void CreateSubobjects(AActor* Owner, USceneComponent* Root);
    void EnsureAssetsLoaded();
    /** Hides summer grasses/flowers & strips deciduous leaves to bare winter branches when snow > 0.15m. */
    void SetWinterState(float SnowDepthM);
    void ResetForRoute(int32 StationCount, const FString& RouteId);
    void HandleBigJump(
        int32 StationCount,
        const FString& RouteId,
        double NewRiderDistM,
        const FAlpenRideRouteData& Route);
    void HandleOriginRebase(
        int32 StationCount,
        const FString& RouteId,
        double NewRiderDistM,
        ACesiumGeoreference* Georef);

    void SetSceneFoliageItems(TArray<FPendingFoliageItem>&& InNonTreeFoliage, ACesiumGeoreference* Georef);
    void InvalidateGrassForSideRoads(int32 StationCount, const AAlpenRideRoadBuilderActor& RoadBuilder);
    void FetchForestChunkBinary(const FString& RouteId, double CenterDistM);
    void MaybeTriggerForestFetch(const FString& RouteId, double RiderDistM);
    void DrainIncomingForestQueue(const FAlpenRideRouteData& Route);

    void TickTimers(float DeltaTime);
    void StreamRollingRoadsideGrass(
        const AAlpenRideRoadBuilderActor& RoadBuilder,
        const FAlpenRideRouteData& Route,
        double RiderDistM);
    void ReverifyNearFoliage(const FVector& RefPos);
    void ReverifyNearTrees(const FVector& RefPos);
    void StreamGroundedFoliageNearRider(
        const AAlpenRideRoadBuilderActor& RoadBuilder,
        const FVector& RefPos,
        double RiderDistM);

    bool HasWorkPending() const { return PendingItems.Num() > 0 || IncomingRawTrees.Num() > IncomingDrainCursor; }
    int32 GetPendingCount() const { return PendingItems.Num(); }
    bool IsForestFetchInFlight() const { return bForestFetchInFlight; }
    bool HasStartedForestFetch() const { return LastForestFetchDistM > -1e8; }
    int32 GetIncomingTreeCount() const { return FMath::Max(0, IncomingRawTrees.Num() - IncomingDrainCursor); }
    int32 GetTreesPlacedCount() const { return PlacedTreeCount; }
    int32 GetTreesPendingCount() const;
    bool IsBulkLoadingTrees() const { return IncomingRawTrees.Num() > IncomingDrainCursor || UnplacedTreeEstimate > 120; }

    // Real photo-scanned Poly Haven 3D botanical meshes
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> FirTreesA;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> FirTreesB;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> YoungFirs;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> PineTreesA;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> PineTreesB;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> BroadleafTreesA;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> BroadleafTreesB;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> BeechCanopyTrees;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> PineSaplingTrees;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> OrchardTrees;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> RoadsideShrubs;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> HedgeShrubs;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> ForestShrubA;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> ForestShrubB;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> ForestFerns;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> GrassClumps;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> DenseGrassB;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> MeadowGrassC;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> TallMeadowD;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> WildflowersA;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> WildflowersB;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> AlpineRocks;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> AlpineBoulders;

private:
    FVector GetComponentPivotOffsetLocal(const UInstancedStaticMeshComponent* Comp) const;
    void ClearAllTreeInstances();
    void ClearAllGrassAndNearFoliage();

    FString ActiveRouteId;
    uint32 ForestGeneration = 0;
    double LastForestFetchDistM = -1e9;
    bool bForestFetchInFlight = false;

    TSet<int64> SeenTreeCells;
    TArray<FPendingFoliageItem> IncomingRawTrees;
    int32 IncomingDrainCursor = 0;

    TArray<FPendingFoliageItem> PendingItems;
    int32 FoliageScanCursor = 0;

    TArray<uint8> StationGrassSeeded;
    double LastGrassMaxEleM = 2150.0;
    float GrassSettleTimerSec = 0.9f;
    bool bWinterBareActive = false;

    UPROPERTY()
    TObjectPtr<UMaterialInterface> BareDeciduousLeafMat;

    UPROPERTY()
    TMap<FName, FSavedDeciduousMaterialSet> SavedSummerDecidMats;

    int32 GrassPoolCursors[6] = { 0, 0, 0, 0, 0, 0 };
    int32 GrassVerifyCursor = 0;
    int32 NearFoliageVerifyCursor = 0;
    int32 TreeVerifyCursor = 0;
    int32 TreeNearScanCursor = 0;

    TArray<FRoadsideGrassSlot> GrassSlots[6];
    TArray<FGroundedFoliageRef> PlacedNearFoliage;
    TArray<FGroundedFoliageRef> PlacedTrees;

    int32 PlacedTreeCount = 0;
    int32 PlacedFoliageCount = 0;
    int32 UnplacedTreeEstimate = 0;
    float TimeSinceLastTreeCommitSec = 0.0f;
};
