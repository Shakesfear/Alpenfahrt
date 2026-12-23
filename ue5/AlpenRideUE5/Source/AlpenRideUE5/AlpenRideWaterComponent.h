#pragma once

#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "AlpenRideMathHelpers.h"
#include "AlpenRideWaterComponent.generated.h"

class UProceduralMeshComponent;
class UMaterialInterface;
class ACesiumGeoreference;

/**
 * Modular component building reflective 3D Swiss lakes, alpine tarns & rivers via 2D ear-clipping
 * triangulation. Streams 7x7 MVT (~12 km x 12 km) exact-DTM2 water chunks asynchronously around the
 * rider so wide lakes like Lake Zurich / Obersee / Lake Lucerne render continuously out to 7.5 km!
 */
UCLASS(ClassGroup=(AlpenRide), meta=(BlueprintSpawnableComponent))
class ALPENRIDEUE5_API UAlpenRideWaterComponent : public UActorComponent
{
    GENERATED_BODY()

public:
    UAlpenRideWaterComponent();

    void CreateSubobjects(AActor* Owner, USceneComponent* Root);
    void ResetForRoute(const FString& RouteId = FString());
    void InvalidateSettle();
    void SetWaterPolys(TArray<FPendingWaterPoly>&& InWaterPolys, ACesiumGeoreference* Georef);
    void ReprojectToGeoref(ACesiumGeoreference* Georef);

    void FetchWaterChunk(const FString& RouteId, double CenterDistM, UMaterialInterface* WaterMat);
    void MaybeTriggerWaterFetch(const FString& RouteId, double RiderDistM, UMaterialInterface* WaterMat);
    void HandleJumpOrRebase(const FString& RouteId, double NewRiderDistM, ACesiumGeoreference* Georef, UMaterialInterface* WaterMat);

    void BuildGeometry(const FVector& RefPos, UMaterialInterface* WaterMat);
    bool HasPendingWater() const { return PendingWaterPolys.Num() > 0; }
    int32 GetWaterCount() const { return PendingWaterPolys.Num(); }
    bool IsWaterFetchInFlight() const { return bWaterFetchInFlight; }
    bool IsWaterSettled() const { return LastWaterFetchDistM > -1e8 && !bWaterFetchInFlight && (PendingWaterPolys.Num() == 0 || WaterSettlePasses >= 1); }
    bool IsPointInOrNearWater(const FVector& WorldPt, float MarginCm) const;
    /** Returns open-water interior points (Z = water surface) strictly >= ShoreClearanceCm from any lake shore or island. */
    void FindOpenLakeSpawnPoints(const FVector& RefPos, float MaxDistCm, float ShoreClearanceCm, TArray<FVector>& OutPoints) const;
    /** True when WorldPt is strictly inside a large lake polygon and at least ShoreClearanceCm from any shore or island edge. */
    bool IsPointInOpenLake(const FVector& WorldPt, float ShoreClearanceCm) const;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Water")
    TObjectPtr<UProceduralMeshComponent> WaterMesh;

private:
    TArray<FPendingWaterPoly> PendingWaterPolys;
    FVector LastWaterBuildPos = FVector(1e9, 1e9, 0.0);
    int32 WaterSettlePasses = 0;

    FString ActiveRouteId;
    uint32 WaterGeneration = 0;
    bool bWaterFetchInFlight = false;
    double LastWaterFetchDistM = -1e9;
};
