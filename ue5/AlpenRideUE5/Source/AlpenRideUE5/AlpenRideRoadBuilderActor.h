#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "AlpenRideTypes.h"
#include "AlpenRideRoadBuilderActor.generated.h"

class UProceduralMeshComponent;
class ACesiumGeoreference;

/**
 * Syncs CesiumGeoreference to the active Swiss route's WGS84 origin and builds a razor-sharp
 * crowned road corridor mesh (asphalt, cobblestone, gravel) directly aligned to the route
 * so tire-level road surfaces stay crisp above Cesium / Google Photorealistic 3D Tiles.
 */
UCLASS()
class ALPENRIDEUE5_API AAlpenRideRoadBuilderActor : public AActor
{
    GENERATED_BODY()

public:
    AAlpenRideRoadBuilderActor();

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TObjectPtr<UProceduralMeshComponent> RoadMesh;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> AsphaltMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> CobblestoneMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> GravelMaterial;

protected:
    virtual void BeginPlay() override;

private:
    void HandleRouteLoaded(const FAlpenRideRouteData& Route);
    ACesiumGeoreference* FindGeoreference() const;
};
