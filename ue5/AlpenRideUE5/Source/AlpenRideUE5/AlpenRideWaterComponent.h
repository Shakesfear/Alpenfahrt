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
 * triangulation grounded dynamically onto swissALTI3D basin elevations.
 */
UCLASS(ClassGroup=(AlpenRide), meta=(BlueprintSpawnableComponent))
class ALPENRIDEUE5_API UAlpenRideWaterComponent : public UActorComponent
{
    GENERATED_BODY()

public:
    UAlpenRideWaterComponent();

    void CreateSubobjects(AActor* Owner, USceneComponent* Root);
    void ResetForRoute();
    void InvalidateSettle();
    void SetWaterPolys(TArray<FPendingWaterPoly>&& InWaterPolys, ACesiumGeoreference* Georef);
    void ReprojectToGeoref(ACesiumGeoreference* Georef);
    void BuildGeometry(const FVector& RefPos, UMaterialInterface* WaterMat);
    bool HasPendingWater() const { return PendingWaterPolys.Num() > 0; }
    int32 GetWaterCount() const { return PendingWaterPolys.Num(); }

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Water")
    TObjectPtr<UProceduralMeshComponent> WaterMesh;

private:
    TArray<FPendingWaterPoly> PendingWaterPolys;
    FVector LastWaterBuildPos = FVector(1e9, 1e9, 0.0);
    int32 WaterSettlePasses = 0;
};
