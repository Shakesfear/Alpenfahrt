#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "AlpenRideTypes.h"
#include "AlpenRideRoadBuilderActor.generated.h"

class UProceduralMeshComponent;
class UInstancedStaticMeshComponent;
class UMaterialInstanceDynamic;

struct FPendingFoliageItem
{
    double Lat = 0.0;
    double Lon = 0.0;
    double Ele = 0.0;
    FVector CachedUnrealPos = FVector::ZeroVector;
    int32 Kind = 0; // Trees: 0=FirA, 1=FirB, 2=PineA, 3=PineB, 4=BroadleafA, 5=BroadleafB | Foliage: 0=Shrub, 1=Fern, 2=Rock, 3=GrassA, 4=Hedge, 5=GrassB
    float Scale = 1.0f;
    float YawDeg = 0.0f;
    bool bIsTree = true;
    bool bPlaced = false;
};

struct FPendingSideRoad
{
    float WidthM = 5.0f;
    FVector CachedMidUnreal = FVector::ZeroVector;
    TArray<FVector> CachedUnrealPts;
    TArray<FVector> Wgs84LonLatEle; // X=Lon, Y=Lat, Z=EleM
};

/**
 * Builds crisp photo-scanned 2K PBR Swiss Roads (asphalt, Via Tremola cobblestone, gravel,
 * crisp white/yellow lane markings, dry-stone embankments, W-beam guardrails, retro-reflective
 * bollards, and surrounding OSM junctions/forks) plus real photo-scanned Poly Haven 3D botanical
 * forests (Fir, Pine, Broadleaf), shrubs, ferns, 3D grass clumps, and alpine boulders grounded
 * dynamically onto the official swisstopo swissALTI3D Cesium terrain!
 */
struct FPendingWaterPoly
{
    FString Kind;
    TArray<FVector> Wgs84LonLatEle;
    TArray<FVector> CachedUnrealRing;
    FVector CachedCenter = FVector::ZeroVector;
};

struct FGroundedFoliageRef
{
    UInstancedStaticMeshComponent* Comp = nullptr;
    int32 InstanceIdx = -1;
    FVector WorldXY = FVector::ZeroVector;
    double CurrentZ = 0.0;
    float CurrentNormalZ = 1.0f;
    float Scale = 1.0f;
    float YawDeg = 0.0f;
    float SinkCm = 12.0f;
    float MeshMinZ = 0.0f;
    float NormalBlend = 0.35f;
    bool bIsTree = false;
    bool bIsBroadleaf = false;
    bool bNearVerified = false;
};

struct FRoadsideGrassSlot
{
    uint8 VariantIdx = 0; // 0=GrassA, 1=GrassB(tall), 2=MeadowC, 3=TallD, 4=Dandelion, 5=Celandine
    int32 InstanceIdx = -1;
    double StationDistM = -1e9;
    FVector WorldPos = FVector::ZeroVector;
    float Scale = 1.0f;
    float YawDeg = 0.0f;
    bool bActive = false;
};

UCLASS()
class ALPENRIDEUE5_API AAlpenRideRoadBuilderActor : public AActor
{
    GENERATED_BODY()

public:
    AAlpenRideRoadBuilderActor();

    // Official swisstopo ch.swisstopo.terrain.3d & swissbuildings3d.3d store LN02 orthometric heights directly (+0.0m!)
    static constexpr double SwissGeoidUndulationM = 0.0;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TObjectPtr<UProceduralMeshComponent> RoadMesh;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TObjectPtr<UProceduralMeshComponent> RoadMarkingsMesh;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Road")
    TObjectPtr<UProceduralMeshComponent> SideRoadsMesh;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Water")
    TObjectPtr<UProceduralMeshComponent> WaterMesh;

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
    TObjectPtr<UInstancedStaticMeshComponent> RoadsideShrubs;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Foliage")
    TObjectPtr<UInstancedStaticMeshComponent> HedgeShrubs;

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
    TObjectPtr<UMaterialInterface> GuardrailMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> FenceWoodMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> GrassVergeMaterial;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Materials")
    TObjectPtr<UMaterialInterface> WaterMaterial;

    static FVector Wgs84ToUnrealCm(
        double Lat, double Lon, double EleM,
        double OriginLat, double OriginLon, double OriginEleM);

    /** Returns the exact grounded road deck Z (cm) at DistanceM, interpolated between stations. */
    bool SampleGroundedRoadZ(double DistanceM, double& OutRoadZ) const;

protected:
    virtual void BeginPlay() override;
    virtual void Tick(float DeltaTime) override;

private:
    void HandleRouteLoaded(const FAlpenRideRouteData& Route);
    void HandlePoseUpdated(const FAlpenRideRiderPose& Pose);
    void FetchUe5SceneData(const FString& RouteId);
    void FetchUe5ForestChunk(const FString& RouteId, double CenterDistM);
    void BuildRoadWindowGeometry();
    void GroundRoadNearRider();
    void StreamRollingRoadsideGrass();
    void ReverifyNearFoliage();
    void ReverifyNearTrees();
    void BuildSideRoadsGeometry();
    void BuildWaterGeometry();
    void StreamGroundedFoliageNearRider();
    void EnsureAssetsLoaded();
    int32 FindStationIndexNearDist(double DistM) const;
    bool IsTooCloseToAnyRoad(const FVector& WorldPt, int32 CenterStationIdx, float ExtraClearanceCm) const;
    bool IsNearAnySideRoad(const FVector& WorldPt, float ExtraClearanceCm) const;
    FVector GetComponentPivotOffsetLocal(const UInstancedStaticMeshComponent* Comp) const;
    UMaterialInstanceDynamic* MakeTintedMaterial(const FLinearColor& Color);

    FAlpenRideRouteData CurrentRoute;
    bool bHasRoute = false;
    FVector LastRiderWorldPos = FVector::ZeroVector;
    double LastRiderDistanceM = 0.0;
    bool bHasRiderPos = false;
    float StreamAccumSec = 0.0f;
    float GrassAccumSec = 0.0f;
    float SideRoadAccumSec = 0.0f;
    float RoadGroundAccumSec = 0.0f;
    FVector LastSideRoadBuildPos = FVector(1e9, 1e9, 0.0);
    int32 LastSideRoadVertCount = -1;
    int32 SideRoadSettlePasses = 0;
    int32 FoliageScanCursor = 0;

    TArray<FVector> CachedRoadCenters;
    TArray<double> CachedRawRoadZ;
    TArray<double> StationFloorZ;
    TArray<FVector> CachedRoadRights;
    TArray<double> CachedRoadCumLenCm;
    TArray<uint8> StationGrounded; // 0=ungrounded, 1=far grounded, 2=high-LOD close grounded
    TArray<uint8> StationGrassSeeded;
    double LastGroundOffsetCm = 0.0;
    bool bHasGroundOffset = false;
    int32 LastRoadWindowStart = -1;
    int32 LastRoadWindowEnd = -1;
    bool bRoadWindowDirty = false;
    double LastGrassClearDistM = -1e9;
    double LastGrassMaxEleM = 2150.0;
    float GrassSettleTimerSec = 1.5f;
    int32 LocalRoadRefreshCursor = 0;
    double LastForestFetchDistM = -1e9;
    bool bForestFetchInFlight = false;
    TSet<int64> SeenTreeCells;
    int32 GrassPoolCursors[6] = { 0, 0, 0, 0, 0, 0 };
    int32 GrassVerifyCursor = 0;
    int32 NearFoliageVerifyCursor = 0;
    int32 TreeVerifyCursor = 0;
    int32 TreeNearScanCursor = 0;

    TArray<FRoadsideGrassSlot> GrassSlots[6];
    TArray<FGroundedFoliageRef> PlacedNearFoliage;
    TArray<FGroundedFoliageRef> PlacedTrees;

    TArray<FPendingFoliageItem> PendingItems;
    TArray<FPendingSideRoad> PendingSideRoads;
    TArray<FPendingWaterPoly> PendingWaterPolys;
    FVector LastWaterBuildPos = FVector(1e9, 1e9, 0.0);
    int32 WaterSettlePasses = 0;
    int32 PlacedTreeCount = 0;
    int32 PlacedFoliageCount = 0;
};
