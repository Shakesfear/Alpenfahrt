#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "AlpenRideTypes.h"
#include "AlpenRideRoadBuilderActor.generated.h"

class UProceduralMeshComponent;
class UInstancedStaticMeshComponent;
class UMaterialInstanceDynamic;

/**
 * Builds the Swiss Alpine Pass Road Corridor (crowned asphalt, crisp white/yellow Swiss lane
 * markings, Via Tremola cobblestone, gravel, stone embankments, W-beam guardrails, retro-reflective
 * bollards, single-valued carved alpine heightfield terrain with meadow/granite/snow biomes,
 * boulders, and multi-tiered spruce forests) in exact local Swiss ENU coordinates (1 UE unit = 1 cm).
 */
UCLASS()
class ALPENRIDEUE5_API AAlpenRideRoadBuilderActor : public AActor
{
    GENERATED_BODY()

public:
    AAlpenRideRoadBuilderActor();

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TObjectPtr<UProceduralMeshComponent> RoadMesh;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TObjectPtr<UProceduralMeshComponent> RoadMarkingsMesh;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Terrain")
    TObjectPtr<UProceduralMeshComponent> TerrainMesh;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Nature")
    TObjectPtr<UInstancedStaticMeshComponent> PineTrunks;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Nature")
    TObjectPtr<UInstancedStaticMeshComponent> PineCanopies;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Nature")
    TObjectPtr<UInstancedStaticMeshComponent> AlpineRocks;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TObjectPtr<UInstancedStaticMeshComponent> RoadsideBollards;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TObjectPtr<UInstancedStaticMeshComponent> GuardrailPosts;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TObjectPtr<UInstancedStaticMeshComponent> GuardrailBeams;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> AsphaltMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> CobblestoneMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> GravelMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> RetainingWallMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> WhitePaintMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> YellowPaintMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> MeadowTerrainMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> GraniteTerrainMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> SnowTerrainMaterial;

    static FVector Wgs84ToUnrealCm(
        double Lat, double Lon, double EleM,
        double OriginLat, double OriginLon, double OriginEleM);

protected:
    virtual void BeginPlay() override;

private:
    void HandleRouteLoaded(const FAlpenRideRouteData& Route);
    void BuildFallbackRouteIfEmpty();
    void EnsureMaterials();
    UMaterialInstanceDynamic* MakeTintedMaterial(const FLinearColor& Color);
};
