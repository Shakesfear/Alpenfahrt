#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "AlpenRideTypes.h"
#include "AlpenRideMathHelpers.h"
#include "AlpenRideRoadBuilderActor.generated.h"

class UProceduralMeshComponent;
class UInstancedStaticMeshComponent;
class UMaterialInterface;
class UMaterialInstanceDynamic;
class UMaterialParameterCollection;
class UTexture2D;
class UAlpenRideSideRoadComponent;
class UAlpenRideWaterComponent;
class UAlpenRideFoliageComponent;

struct FRoadChunkSlot
{
    UProceduralMeshComponent* RoadMesh = nullptr;
    UProceduralMeshComponent* StructureMesh = nullptr;
    UProceduralMeshComponent* MarkingsMesh = nullptr;
    UProceduralMeshComponent* SnowbankMesh = nullptr;
    int32 ChunkIndex = INDEX_NONE;
    bool bDirty = true;
};

/**
 * Coordinates the persistent 16-slot 200m chunked PBR Swiss Road Corridor (cambered asphalt,
 * Via Tremola cobblestone, gravel, 3D concrete/stone bridges, vaulted alpine tunnels with warm
 * ceiling lights, Veloland Schweiz signposts, kilometer stones, dry-stone pass walls, guardrails,
 * and pasture wire fences) while delegating side roads, 3D lakes/rivers, and async binary Nanite
 * forests/meadows to modular UActorComponents.
 */
UCLASS()
class ALPENRIDEUE5_API AAlpenRideRoadBuilderActor : public AActor
{
    GENERATED_BODY()

public:
    AAlpenRideRoadBuilderActor();

    static constexpr double SwissGeoidUndulationM = AlpenRideMath::SwissGeoidUndulationM;
    static constexpr int32 NumRoadChunks = 16;
    static constexpr double ChunkLenM = 200.0;

    // Modular Scene Components (#8 refactor)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Components")
    TObjectPtr<UAlpenRideSideRoadComponent> SideRoadComp;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Components")
    TObjectPtr<UAlpenRideWaterComponent> WaterComp;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Components")
    TObjectPtr<UAlpenRideFoliageComponent> FoliageComp;

    // Persistent 16-slot 200m chunked road meshes (#3)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TArray<TObjectPtr<UProceduralMeshComponent>> ChunkRoadMeshes;

    // Dedicated shadow-casting bridge & vaulted tunnel structures (prevents sunlight blasting through tunnel roofs!)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TArray<TObjectPtr<UProceduralMeshComponent>> ChunkStructureMeshes;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TArray<TObjectPtr<UProceduralMeshComponent>> ChunkMarkingsMeshes;

    // Sculpted 3D plowed snowbanks (Schneewaelle) emitted when SnowDepthM > 0.10m
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Winter")
    TArray<TObjectPtr<UProceduralMeshComponent>> ChunkSnowbankMeshes;

    // Roadside furniture & Swiss cycling landmarks (#5)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TObjectPtr<UInstancedStaticMeshComponent> RoadsideBollards;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TObjectPtr<UInstancedStaticMeshComponent> GuardrailPosts;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TObjectPtr<UInstancedStaticMeshComponent> GuardrailBeams;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TObjectPtr<UInstancedStaticMeshComponent> FencePosts;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TObjectPtr<UInstancedStaticMeshComponent> FenceRails;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Landmarks")
    TObjectPtr<UInstancedStaticMeshComponent> PassStoneWalls;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Landmarks")
    TObjectPtr<UInstancedStaticMeshComponent> VelolandPosts;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Landmarks")
    TObjectPtr<UInstancedStaticMeshComponent> VelolandPlates;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Landmarks")
    TObjectPtr<UInstancedStaticMeshComponent> KilometerStones;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Landmarks")
    TObjectPtr<UInstancedStaticMeshComponent> Streetlights;

    // Phase 1 authentic Swiss winter pass hardware
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Winter")
    TObjectPtr<UInstancedStaticMeshComponent> SnowPoles;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Winter")
    TObjectPtr<UInstancedStaticMeshComponent> GritBoxes;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Winter")
    TObjectPtr<UInstancedStaticMeshComponent> AvalancheFences;

    // Phase 2 hanging Alpine icicles on tunnel portals & bridges
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Winter")
    TObjectPtr<UInstancedStaticMeshComponent> IcicleClusters;

    // Snow Ultra: scattered crusty plowed snow clods & frost-tipped dry winter grass stalks along snowbanks
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Winter")
    TObjectPtr<UInstancedStaticMeshComponent> SnowClods;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Winter")
    TObjectPtr<UInstancedStaticMeshComponent> WinterDryGrass;

    // Non-Winter Phase 3 authentic Swiss roadscape & village vernacular
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Vernacular")
    TObjectPtr<UInstancedStaticMeshComponent> WanderwegPosts;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Vernacular")
    TObjectPtr<UInstancedStaticMeshComponent> PostAutoShelters;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Vernacular")
    TObjectPtr<UInstancedStaticMeshComponent> VillageFountains;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Vernacular")
    TObjectPtr<UInstancedStaticMeshComponent> OrtstafelSigns;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Vernacular")
    TObjectPtr<UInstancedStaticMeshComponent> StreetlampPools;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> StreetlampPoolMaterial;

    // Materials
    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> AsphaltMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> CobblestoneMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> GravelMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> RetainingWallMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> TunnelConcreteMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> TunnelLightMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> WhitePaintMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> YellowPaintMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> VelolandRedMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> GuardrailMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> FenceWoodMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> GrassVergeMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> UrbanCurbMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> AlpineShoulderMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> WaterMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> SnowbankMaterial;

    static FVector Wgs84ToUnrealCm(
        double Lat, double Lon, double EleM,
        double OriginLat, double OriginLon, double OriginEleM);

    /** Returns the exact grounded road deck Z (cm) at DistanceM, guarding against stale/mismatched routes (>150m XY mismatch). */
    bool SampleGroundedRoadZ(double DistanceM, const FVector& QueryWorldPos, double& OutRoadZ) const;

    /** Samples full grounded position, tangent frame, width, road class, structure & elevation for traffic / pacing cyclist! */
    bool SampleRouteFrame(
        double DistanceM,
        FVector& OutPos,
        FVector& OutForward,
        FVector& OutRight,
        float& OutHalfWCm,
        FString& OutRoadClass,
        FString& OutSurface,
        FString& OutStructure,
        double& OutElevationM) const;

    // Read-only accessors for UAlpenRideFoliageComponent
    const TArray<FVector>& GetCachedRoadCenters() const { return CachedRoadCenters; }
    const TArray<FVector>& GetCachedRoadRights() const { return CachedRoadRights; }
    const TArray<uint8>& GetStationGrounded() const { return StationGrounded; }
    int32 FindStationIndexNearDist(double DistM) const;
    bool IsTooCloseToMainRoad(const FVector& WorldPt, float ExtraClearanceCm) const;
    bool IsTooCloseToAnyRoad(const FVector& WorldPt, int32 CenterStationIdx, float ExtraClearanceCm) const;
    bool IsNearAnySideRoad(const FVector& WorldPt, float ExtraClearanceCm) const;
    bool IsCrossJunctionAt(const FVector& WorldPt, const FVector& RoadFwd2D, float ExtraClearanceCm) const;
    bool IsWaterSettled() const;
    bool IsPointInOrNearWater(const FVector& WorldPt, float MarginCm) const;
    bool IsPointInOpenLake(const FVector& WorldPt, float ShoreClearanceCm) const;
    void FindOpenLakeSpawnPoints(const FVector& RefPos, float MaxDistCm, float ShoreClearanceCm, TArray<FVector>& OutPoints) const;

protected:
    virtual void BeginPlay() override;
    virtual void Tick(float DeltaTime) override;

private:
    void HandleRouteLoaded(const FAlpenRideRouteData& Route);
    void HandlePoseUpdated(const FAlpenRideRiderPose& Pose);
    void HandleWeatherUpdated(const FAlpenRideWeatherState& Weather);
    void InitSnowDeformTexture();
    void ClearSnowDeformTexture();
    void UpdateSnowDeform(const FVector& RiderWorldPos, float DeltaTime);
    void RebaseGeoreferenceOrigin(double NewLon, double NewLat, double NewEleM);
    void RebuildStationWorldCoords(class ACesiumGeoreference* Georef);
    void FetchUe5SceneData(const FString& RouteId);

    void MarkChunksDirtyForStationRange(int32 MinStationIdx, int32 MaxStationIdx);
    void UpdateActiveRoadChunks();
    void BuildRoadChunkGeometry(FRoadChunkSlot& Slot, int32 ChunkIdx);
    void RebuildRoadsideFurniture();
    void GroundRoadNearRider();
    void ReportLoadProgress();
    void EnsureAssetsLoaded();
    UMaterialInstanceDynamic* MakeTintedMaterial(const FLinearColor& Color);

    FAlpenRideRouteData CurrentRoute;
    bool bHasRoute = false;
    FVector LastRiderWorldPos = FVector::ZeroVector;
    double LastRiderDistanceM = 0.0;
    bool bHasRiderPos = false;

    float StreamAccumSec = 0.0f;
    float GrassAccumSec = 0.0f;
    float TreeReverifyAccumSec = 0.0f;
    float SideRoadAccumSec = 0.0f;
    float RoadGroundAccumSec = 0.0f;
    float LoadReportAccumSec = 0.0f;
    uint32 LastObservedSideRoadVersion = 0;
    int32 LoadReadyStreak = 0;
    int32 LoadChecksCount = 0;
    int32 LastReportedTreesPlaced = -1;
    int32 ForestIdleTicks = 0;
    bool bLoadReadyReported = true;

    TArray<FRoadChunkSlot> ChunkSlots;
    bool bFurnitureDirty = true;
    int32 LastFurnitureCenterChunk = INDEX_NONE;
    uint32 SceneFetchGeneration = 0;

    TArray<FVector> CachedRoadCenters;
    TArray<double> CachedRawRoadZ;
    TArray<double> StationFloorZ;
    TArray<float> StationCrossSlope; // Subtle terrain-matched cross-slope camber tan(roll), clamped +-5.5%
    TArray<FVector> CachedRoadRights;
    TArray<double> CachedRoadCumLenCm;
    TArray<uint8> StationGrounded;   // 0=ungrounded, 1=far grounded, 2=high-LOD close grounded
    TMap<int64, TArray<int32>> RoadSegGrid; // 25m spatial hash cells for O(1) IsTooCloseToAnyRoad clearance checks
    static constexpr double RoadGridCellCm = 2500.0;
    double LastGroundOffsetCm = 0.0;
    bool bHasGroundOffset = false;
    int32 LocalRoadRefreshCursor = 0;

    // Phase 1: Winter snowpack state & scrolling 256x256 world-locked tire-rut deformation map
    float CurrentSnowDepthM = 0.0f;
    static constexpr int32 SnowDeformRes = 256;
    static constexpr double SnowDeformSpanCm = 2800.0;
    UPROPERTY()
    TObjectPtr<UTexture2D> SnowDeformTex;
    UPROPERTY()
    TObjectPtr<UMaterialParameterCollection> WeatherMPC;
    UPROPERTY()
    TObjectPtr<UMaterialInstanceDynamic> AsphaltMID;
    UPROPERTY()
    TObjectPtr<UMaterialInstanceDynamic> CobblestoneMID;
    TArray<uint8> SnowDeformPixels;
    bool bHasSnowDeformAnchor = false;
    int32 SnowDeformOriginTX = 0;
    int32 SnowDeformOriginTY = 0;
    float SnowDeformAccumSec = 0.0f;
};
