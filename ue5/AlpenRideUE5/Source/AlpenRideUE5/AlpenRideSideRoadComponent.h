#pragma once

#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "AlpenRideMathHelpers.h"
#include "AlpenRideSideRoadComponent.generated.h"

class UProceduralMeshComponent;
class UMaterialInterface;
class ACesiumGeoreference;

/**
 * Modular component owning surrounding Swiss normal roads, junctions, forks & tracks grounded onto
 * official swisstopo DTM2 / swissALTI3D Cesium terrain via rolling `/ue5-side-roads?distM=...` chunks.
 * Uses full AABB bounds (never midpoint-only) so long parallel roads beside cycle paths always render
 * clearly and exclude roadside grass, wildflowers, shrubs, and trees!
 */
UCLASS(ClassGroup=(AlpenRide), meta=(BlueprintSpawnableComponent))
class ALPENRIDEUE5_API UAlpenRideSideRoadComponent : public UActorComponent
{
    GENERATED_BODY()

public:
    UAlpenRideSideRoadComponent();

    void CreateSubobjects(AActor* Owner, USceneComponent* Root);
    void ResetForRoute(const FString& RouteId);
    void SetSideRoads(TArray<FPendingSideRoad>&& InSideRoads, ACesiumGeoreference* Georef);
    void ReprojectToGeoref(ACesiumGeoreference* Georef);

    void MaybeTriggerSideRoadFetch(
        const FString& RouteId,
        double RiderDistM,
        UMaterialInterface* AsphaltMat,
        UMaterialInterface* GravelMat);
    void HandleJumpOrRebase(
        const FString& RouteId,
        double NewRiderDistM,
        ACesiumGeoreference* Georef,
        UMaterialInterface* AsphaltMat,
        UMaterialInterface* GravelMat);
    void FetchSideRoadChunk(
        const FString& RouteId,
        double CenterDistM,
        UMaterialInterface* AsphaltMat,
        UMaterialInterface* GravelMat);

    void BuildGeometry(const FVector& RefPos, UMaterialInterface* AsphaltMat, UMaterialInterface* GravelMat);
    bool IsNearAnySideRoad(const FVector& WorldPt, float ExtraClearanceCm) const;
    /** Returns true only when a non-parallel side road crosses/intersects the curb (safe for snowbanks & snow poles). */
    bool IsCrossJunctionAt(const FVector& WorldPt, const FVector& RoadFwd2D, float ExtraClearanceCm) const;
    bool HasPendingSideRoads() const { return PendingSideRoads.Num() > 0; }
    bool IsFetchInFlight() const { return bFetchInFlight; }
    int32 GetSideRoadCount() const { return PendingSideRoads.Num(); }
    uint32 GetSideRoadVersion() const { return SideRoadVersion; }

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|SideRoads")
    TObjectPtr<UProceduralMeshComponent> SideRoadsMesh;

private:
    FString ActiveRouteId;
    uint32 SideRoadGeneration = 0;
    uint32 SideRoadVersion = 0;
    bool bFetchInFlight = false;
    double LastFetchDistM = -1e9;

    TArray<FPendingSideRoad> PendingSideRoads;
    FVector LastSideRoadBuildPos = FVector(1e9, 1e9, 0.0);
    int32 LastSideRoadVertCount = -1;
    double LastSideRoadZChecksum = 0.0;
    int32 SideRoadSettlePasses = 0;
};
