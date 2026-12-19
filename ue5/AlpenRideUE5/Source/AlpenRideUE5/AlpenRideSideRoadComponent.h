#pragma once

#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "AlpenRideMathHelpers.h"
#include "AlpenRideSideRoadComponent.generated.h"

class UProceduralMeshComponent;
class UMaterialInterface;
class ACesiumGeoreference;

/**
 * Modular component owning surrounding Swiss side-roads, junctions & forks grounded onto
 * official swisstopo DTM2 / swissALTI3D Cesium terrain.
 */
UCLASS(ClassGroup=(AlpenRide), meta=(BlueprintSpawnableComponent))
class ALPENRIDEUE5_API UAlpenRideSideRoadComponent : public UActorComponent
{
    GENERATED_BODY()

public:
    UAlpenRideSideRoadComponent();

    void CreateSubobjects(AActor* Owner, USceneComponent* Root);
    void ResetForRoute();
    void SetSideRoads(TArray<FPendingSideRoad>&& InSideRoads, ACesiumGeoreference* Georef);
    void ReprojectToGeoref(ACesiumGeoreference* Georef);
    void BuildGeometry(const FVector& RefPos, UMaterialInterface* AsphaltMat);
    bool IsNearAnySideRoad(const FVector& WorldPt, float ExtraClearanceCm) const;
    bool HasPendingSideRoads() const { return PendingSideRoads.Num() > 0; }
    int32 GetSideRoadCount() const { return PendingSideRoads.Num(); }

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|SideRoads")
    TObjectPtr<UProceduralMeshComponent> SideRoadsMesh;

private:
    TArray<FPendingSideRoad> PendingSideRoads;
    FVector LastSideRoadBuildPos = FVector(1e9, 1e9, 0.0);
    int32 LastSideRoadVertCount = -1;
    double LastSideRoadZChecksum = 0.0;
    int32 SideRoadSettlePasses = 0;
};
