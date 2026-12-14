#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideBridgeSubsystem.h"
#include "CesiumGeoreference.h"
#include "Cesium3DTileset.h"
#include "ProceduralMeshComponent.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Engine/GameInstance.h"
#include "Engine/StaticMesh.h"
#include "Engine/World.h"
#include "Materials/MaterialInterface.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "HttpModule.h"
#include "Interfaces/IHttpRequest.h"
#include "Interfaces/IHttpResponse.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Algo/Reverse.h"

namespace
{
    // In UE5 Left-Handed Z-Up, CCW front-face (viewed from +Z) satisfies Cross(C - A, B - A).Z > 0
    inline void AddUpwardTri(
        TArray<int32>& Tris,
        const TArray<FVector>& Verts,
        int32 A, int32 B, int32 C)
    {
        const FVector Cross = FVector::CrossProduct(Verts[C] - Verts[A], Verts[B] - Verts[A]);
        if (Cross.Z >= 0.0f)
        {
            Tris.Add(A);
            Tris.Add(B);
            Tris.Add(C);
        }
        else
        {
            Tris.Add(A);
            Tris.Add(C);
            Tris.Add(B);
        }
    }

    inline void AddQuadUpward(
        TArray<int32>& Tris,
        const TArray<FVector>& Verts,
        int32 V00, int32 V10, int32 V01, int32 V11)
    {
        AddUpwardTri(Tris, Verts, V00, V01, V10);
        AddUpwardTri(Tris, Verts, V01, V11, V10);
    }

    inline void ComputeSmoothNormals(
        const TArray<FVector>& Verts,
        const TArray<int32>& Tris,
        TArray<FVector>& OutNormals)
    {
        OutNormals.Init(FVector::ZeroVector, Verts.Num());
        for (int32 i = 0; i + 2 < Tris.Num(); i += 3)
        {
            const int32 A = Tris[i];
            const int32 B = Tris[i + 1];
            const int32 C = Tris[i + 2];
            const FVector N = FVector::CrossProduct(Verts[C] - Verts[A], Verts[B] - Verts[A]);
            OutNormals[A] += N;
            OutNormals[B] += N;
            OutNormals[C] += N;
        }
        for (FVector& N : OutNormals)
        {
            N = N.IsNearlyZero() ? FVector::UpVector : N.GetSafeNormal();
        }
    }

    inline double DistSqPointToSegment2D(const FVector2D& P, const FVector2D& A, const FVector2D& B)
    {
        const FVector2D AB = B - A;
        const double LenSq = AB.SizeSquared();
        const double T = (LenSq > 1.0) ? FMath::Clamp(FVector2D::DotProduct(P - A, AB) / LenSq, 0.0, 1.0) : 0.0;
        return FVector2D::DistSquared(P, A + AB * T);
    }

    // Deeply roots tree trunks on flat ground AND steep Alpine slopes and compensates baked glTF collection XY pivot offsets!
    inline FTransform ComputeGroundedTreeTransform(
        const FVector& HitLoc,
        const FVector& HitNormal,
        float YawDeg,
        float Scale,
        float MeshMinZ,
        bool bIsBroadleaf,
        const FVector& PivotOffsetLocal)
    {
        const float SafeMinZ = FMath::Max(0.0f, MeshMinZ);
        const float Nz = FMath::Clamp(HitNormal.Z, 0.42f, 1.0f);
        const float SinSlope = FMath::Sqrt(FMath::Max(0.0f, 1.0f - Nz * Nz));
        const float SlopeRatio = SinSlope / Nz;
        const float BaseSinkCm = bIsBroadleaf
            ? FMath::Max(26.0f, 24.0f * Scale)
            : FMath::Max(58.0f, 48.0f * Scale);
        const float SlopeSinkCm = bIsBroadleaf
            ? FMath::Min(95.0f, 70.0f * Scale * SlopeRatio)
            : FMath::Min(195.0f, 120.0f * Scale * SlopeRatio);
        const float TotalSinkCm = SafeMinZ * Scale + BaseSinkCm + SlopeSinkCm;
        const FQuat YawQ(FVector::UpVector, FMath::DegreesToRadians(YawDeg));
        const FVector TargetGroundPos = HitLoc - FVector(0.0, 0.0, TotalSinkCm);
        const FVector Pos = TargetGroundPos - YawQ.RotateVector(PivotOffsetLocal * Scale);
        return FTransform(YawQ, Pos, FVector(Scale));
    }

    inline UInstancedStaticMeshComponent* MakeFoliageISM(
        AActor* Owner, USceneComponent* Root, const TCHAR* Name, bool bCastShadow, int32 EndCullCm)
    {
        UInstancedStaticMeshComponent* Comp = Owner->CreateDefaultSubobject<UInstancedStaticMeshComponent>(Name);
        Comp->SetupAttachment(Root);
        Comp->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        Comp->SetCastShadow(bCastShadow);
        Comp->bAffectDistanceFieldLighting = false;
        Comp->bDisallowNanite = false; // Full UE 5.9 Nanite Foliage for 1M-6.8M tri Poly Haven trees & lush grass!
        Comp->SetCullDistances(0, EndCullCm);
        return Comp;
    }
}

AAlpenRideRoadBuilderActor::AAlpenRideRoadBuilderActor()
{
    PrimaryActorTick.bCanEverTick = true;

    USceneComponent* Root = CreateDefaultSubobject<USceneComponent>(TEXT("Root"));
    SetRootComponent(Root);

    RoadMesh = CreateDefaultSubobject<UProceduralMeshComponent>(TEXT("RoadCorridorMesh"));
    RoadMesh->SetupAttachment(Root);
    RoadMesh->bUseAsyncCooking = false;
    RoadMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision); // Keep terrain traces purely on swissALTI3D!
    RoadMesh->SetCastShadow(false);

    RoadMarkingsMesh = CreateDefaultSubobject<UProceduralMeshComponent>(TEXT("SwissRoadMarkingsMesh"));
    RoadMarkingsMesh->SetupAttachment(Root);
    RoadMarkingsMesh->bUseAsyncCooking = false;
    RoadMarkingsMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    RoadMarkingsMesh->SetCastShadow(false);

    SideRoadsMesh = CreateDefaultSubobject<UProceduralMeshComponent>(TEXT("SwissSideRoadsMesh"));
    SideRoadsMesh->SetupAttachment(Root);
    SideRoadsMesh->bUseAsyncCooking = false;
    SideRoadsMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    SideRoadsMesh->SetCastShadow(false);

    WaterMesh = CreateDefaultSubobject<UProceduralMeshComponent>(TEXT("SwissAlpineWaterMesh"));
    WaterMesh->SetupAttachment(Root);
    WaterMesh->bUseAsyncCooking = false;
    WaterMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    WaterMesh->SetCastShadow(false);

    // Full Nanite Foliage draw distances: 2.4km distant Alpine hillside forests + 10k dense wind-swaying meadow!
    FirTreesA = MakeFoliageISM(this, Root, TEXT("FirTreesA"), true, 240000);
    FirTreesB = MakeFoliageISM(this, Root, TEXT("FirTreesB"), true, 240000);
    PineTreesA = MakeFoliageISM(this, Root, TEXT("PineTreesA"), true, 240000);
    PineTreesB = MakeFoliageISM(this, Root, TEXT("PineTreesB"), true, 240000);
    BroadleafTreesA = MakeFoliageISM(this, Root, TEXT("BroadleafTreesA"), true, 240000);
    BroadleafTreesB = MakeFoliageISM(this, Root, TEXT("BroadleafTreesB"), true, 240000);
    RoadsideShrubs = MakeFoliageISM(this, Root, TEXT("RoadsideShrubs"), false, 32000);
    HedgeShrubs = MakeFoliageISM(this, Root, TEXT("HedgeShrubs"), false, 36000);
    ForestFerns = MakeFoliageISM(this, Root, TEXT("ForestFerns"), false, 20000);
    GrassClumps = MakeFoliageISM(this, Root, TEXT("GrassClumps"), false, 14000);
    DenseGrassB = MakeFoliageISM(this, Root, TEXT("DenseGrassB"), false, 14000);
    MeadowGrassC = MakeFoliageISM(this, Root, TEXT("MeadowGrassC"), false, 14000);
    TallMeadowD = MakeFoliageISM(this, Root, TEXT("TallMeadowD"), false, 14000);
    for (UInstancedStaticMeshComponent* G : { GrassClumps.Get(), DenseGrassB.Get(), MeadowGrassC.Get(), TallMeadowD.Get() })
    {
        if (G)
        {
            G->WorldPositionOffsetDisableDistance = 6500; // Crisp live wind wave up to 65m; zero distant VSM thrash!
            G->bVisibleInRayTracing = false;              // Prevent 10k tiny grass tufts from triggering RTAS SBT rebuild hitches!
        }
    }
    AlpineRocks = MakeFoliageISM(this, Root, TEXT("AlpineRocks"), true, 32000);

    RoadsideBollards = MakeFoliageISM(this, Root, TEXT("SwissBollards"), false, 28000);
    GuardrailPosts = MakeFoliageISM(this, Root, TEXT("GuardrailPosts"), false, 25000);
    GuardrailBeams = MakeFoliageISM(this, Root, TEXT("GuardrailBeams"), false, 25000);
}

FVector AAlpenRideRoadBuilderActor::Wgs84ToUnrealCm(
    double Lat, double Lon, double EleM,
    double OriginLat, double OriginLon, double OriginEleM)
{
    const double CosLat = FMath::Max(0.2, FMath::Cos(FMath::DegreesToRadians(OriginLat)));
    const double EastM = (Lon - OriginLon) * 111320.0 * CosLat;
    const double NorthM = (Lat - OriginLat) * 111320.0;
    const double UpM = EleM - OriginEleM;
    return FVector(EastM * 100.0, -NorthM * 100.0, UpM * 100.0);
}

UMaterialInstanceDynamic* AAlpenRideRoadBuilderActor::MakeTintedMaterial(const FLinearColor& Color)
{
    UMaterialInterface* Base = LoadObject<UMaterialInterface>(
        nullptr, TEXT("/Engine/BasicShapes/BasicShapeMaterial.BasicShapeMaterial"));
    if (!Base) return nullptr;
    UMaterialInstanceDynamic* Dyn = UMaterialInstanceDynamic::Create(Base, this);
    if (Dyn)
    {
        Dyn->SetVectorParameterValue(TEXT("Color"), Color);
    }
    return Dyn;
}

void AAlpenRideRoadBuilderActor::EnsureAssetsLoaded()
{
    // Load our imported 2K photo-scanned Poly Haven PBR Materials (with clean fallback if missing)
    if (!AsphaltMaterial)
        AsphaltMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissAsphalt.M_SwissAsphalt"));
    if (!AsphaltMaterial) AsphaltMaterial = MakeTintedMaterial(FLinearColor(0.20f, 0.21f, 0.23f));

    if (!CobblestoneMaterial)
        CobblestoneMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissCobblestone.M_SwissCobblestone"));
    if (!CobblestoneMaterial) CobblestoneMaterial = MakeTintedMaterial(FLinearColor(0.35f, 0.33f, 0.30f));

    if (!RetainingWallMaterial)
        RetainingWallMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissStoneWall.M_SwissStoneWall"));
    if (!RetainingWallMaterial) RetainingWallMaterial = MakeTintedMaterial(FLinearColor(0.34f, 0.33f, 0.30f));

    if (!GravelMaterial) GravelMaterial = RetainingWallMaterial;

    if (!WhitePaintMaterial)
        WhitePaintMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissPaintWhite.M_SwissPaintWhite"));
    if (!WhitePaintMaterial) WhitePaintMaterial = MakeTintedMaterial(FLinearColor(0.95f, 0.96f, 0.97f));

    if (!YellowPaintMaterial)
        YellowPaintMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissPaintYellow.M_SwissPaintYellow"));
    if (!YellowPaintMaterial) YellowPaintMaterial = MakeTintedMaterial(FLinearColor(0.96f, 0.72f, 0.06f));

    if (!GuardrailMaterial)
        GuardrailMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissGuardrail.M_SwissGuardrail"));
    if (!GuardrailMaterial) GuardrailMaterial = MakeTintedMaterial(FLinearColor(0.62f, 0.65f, 0.69f));

    if (!GrassVergeMaterial)
        GrassVergeMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissGrass.M_SwissGrass"));
    if (!GrassVergeMaterial) GrassVergeMaterial = MakeTintedMaterial(FLinearColor(0.18f, 0.30f, 0.11f));

    if (!WaterMaterial)
        WaterMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissAlpineWater.M_SwissAlpineWater"));
    if (!WaterMaterial) WaterMaterial = MakeTintedMaterial(FLinearColor(0.03f, 0.14f, 0.19f));

    // Load our real photo-scanned Poly Haven 3D botanical foliage & rock StaticMeshes!
    auto AssignMesh = [](UInstancedStaticMeshComponent* Comp, const TCHAR* AssetPath)
    {
        if (Comp && !Comp->GetStaticMesh())
        {
            if (UStaticMesh* Mesh = LoadObject<UStaticMesh>(nullptr, AssetPath))
            {
                Comp->SetStaticMesh(Mesh);
            }
        }
    };

    AssignMesh(FirTreesA, TEXT("/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/StaticMeshes/fir_tree_01_a_LOD0.fir_tree_01_a_LOD0"));
    AssignMesh(FirTreesB, TEXT("/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/StaticMeshes/fir_tree_01_b_LOD0.fir_tree_01_b_LOD0"));
    AssignMesh(PineTreesA, TEXT("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/StaticMeshes/pine_tree_01_a_LOD0.pine_tree_01_a_LOD0"));
    AssignMesh(PineTreesB, TEXT("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/StaticMeshes/pine_tree_01_b_LOD0.pine_tree_01_b_LOD0"));
    AssignMesh(BroadleafTreesA, TEXT("/Game/AlpenRide/Foliage/island_tree_01/island_tree_01_1k/StaticMeshes/island_tree_01_1k.island_tree_01_1k"));
    AssignMesh(BroadleafTreesB, TEXT("/Game/AlpenRide/Foliage/island_tree_02/island_tree_02_1k/StaticMeshes/island_tree_02_1k.island_tree_02_1k"));
    AssignMesh(RoadsideShrubs, TEXT("/Game/AlpenRide/Foliage/shrub_02/shrub_02/StaticMeshes/shrub_02_a.shrub_02_a"));
    AssignMesh(HedgeShrubs, TEXT("/Game/AlpenRide/Foliage/shrub_03/shrub_03_1k/StaticMeshes/shrub_03_a.shrub_03_a"));
    AssignMesh(ForestFerns, TEXT("/Game/AlpenRide/Foliage/fern_02/fern_02/StaticMeshes/fern_02_a.fern_02_a"));
    // All 4 Nanite-enabled lush Swiss alpine meadow grass variants (with corrected /FoliageInstances/MI_Grass* bindings!)
    AssignMesh(GrassClumps, TEXT("/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/StaticMeshes/grass_medium_01_large_a_LOD0.grass_medium_01_large_a_LOD0"));
    AssignMesh(DenseGrassB, TEXT("/Game/AlpenRide/Foliage/grass_medium_02/grass_medium_02_1k/StaticMeshes/grass_medium_02_e.grass_medium_02_e"));
    AssignMesh(MeadowGrassC, TEXT("/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/StaticMeshes/grass_medium_01_large_b_LOD0.grass_medium_01_large_b_LOD0"));
    AssignMesh(TallMeadowD, TEXT("/Game/AlpenRide/Foliage/grass_medium_02/grass_medium_02_1k/StaticMeshes/grass_medium_02_d.grass_medium_02_d"));
    if (UMaterialInterface* Grass1Mat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/FoliageInstances/MI_Grass1.MI_Grass1")))
    {
        if (GrassClumps) GrassClumps->SetMaterial(0, Grass1Mat);
        if (MeadowGrassC) MeadowGrassC->SetMaterial(0, Grass1Mat);
    }
    if (UMaterialInterface* Grass2Mat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/FoliageInstances/MI_Grass2.MI_Grass2")))
    {
        if (DenseGrassB) DenseGrassB->SetMaterial(0, Grass2Mat);
        if (TallMeadowD) TallMeadowD->SetMaterial(0, Grass2Mat);
    }
    AssignMesh(AlpineRocks, TEXT("/Game/AlpenRide/Foliage/rock_07/rock_07/StaticMeshes/rock_07.rock_07"));

    if (UStaticMesh* Cube = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cube.Cube")))
    {
        if (!RoadsideBollards->GetStaticMesh())
        {
            RoadsideBollards->SetStaticMesh(Cube);
            RoadsideBollards->SetMaterial(0, WhitePaintMaterial);
        }
        if (!GuardrailPosts->GetStaticMesh())
        {
            GuardrailPosts->SetStaticMesh(Cube);
            GuardrailPosts->SetMaterial(0, GuardrailMaterial);
        }
        if (!GuardrailBeams->GetStaticMesh())
        {
            GuardrailBeams->SetStaticMesh(Cube);
            GuardrailBeams->SetMaterial(0, GuardrailMaterial);
        }
    }
}

void AAlpenRideRoadBuilderActor::BeginPlay()
{
    Super::BeginPlay();
    EnsureAssetsLoaded();

    if (UGameInstance* GI = GetGameInstance())
    {
        if (UAlpenRideBridgeSubsystem* Bridge = GI->GetSubsystem<UAlpenRideBridgeSubsystem>())
        {
            Bridge->OnRouteLoaded.AddUObject(this, &AAlpenRideRoadBuilderActor::HandleRouteLoaded);
            Bridge->OnRiderPoseUpdated.AddUObject(this, &AAlpenRideRoadBuilderActor::HandlePoseUpdated);
            if (Bridge->HasActiveRoute())
            {
                HandleRouteLoaded(Bridge->GetActiveRoute());
            }
        }
    }
}

void AAlpenRideRoadBuilderActor::HandlePoseUpdated(const FAlpenRideRiderPose& Pose)
{
    const bool bBigJump = bHasRiderPos && FMath::Abs(Pose.DistanceM - LastRiderDistanceM) > 100.0;
    LastRiderDistanceM = Pose.DistanceM;
    if (ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(GetWorld()))
    {
        LastRiderWorldPos = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
            FVector(Pose.Longitude, Pose.Latitude, Pose.ElevationM + SwissGeoidUndulationM));
        bHasRiderPos = true;
    }

    // On profile scrub / route jump, invalidate local grounding & near foliage so high-LOD swissALTI3D settles cleanly!
    if (bBigJump && bHasRoute)
    {
        StationGrounded.Init(0, CurrentRoute.Stations.Num());
        StationGrassSeeded.Init(0, CurrentRoute.Stations.Num());
        if (GrassClumps) GrassClumps->ClearInstances();
        if (DenseGrassB) DenseGrassB->ClearInstances();
        if (MeadowGrassC) MeadowGrassC->ClearInstances();
        if (TallMeadowD) TallMeadowD->ClearInstances();
        if (RoadsideShrubs) RoadsideShrubs->ClearInstances();
        if (HedgeShrubs) HedgeShrubs->ClearInstances();
        if (ForestFerns) ForestFerns->ClearInstances();
        if (AlpineRocks) AlpineRocks->ClearInstances();
        for (int32 v = 0; v < 4; ++v)
        {
            GrassSlots[v].Reset();
            GrassPoolCursors[v] = 0;
        }
        GrassVerifyCursor = 0;
        PlacedNearFoliage.Reset();
        NearFoliageVerifyCursor = 0;
        WaterSettlePasses = 0;
        LastWaterBuildPos = FVector(1e9, 1e9, 0.0);
        for (FPendingFoliageItem& Item : PendingItems)
        {
            if (!Item.bIsTree) Item.bPlaced = false;
        }
        LastGrassClearDistM = LastRiderDistanceM;
        GrassSettleTimerSec = 0.9f;
        bRoadWindowDirty = true;

        // If rider jumped > 900m, reset distant trees & fetch a fresh high-density Swiss forest chunk right around the new km!
        if (FMath::Abs(LastRiderDistanceM - LastForestFetchDistM) > 900.0)
        {
            if (FirTreesA) FirTreesA->ClearInstances();
            if (FirTreesB) FirTreesB->ClearInstances();
            if (PineTreesA) PineTreesA->ClearInstances();
            if (PineTreesB) PineTreesB->ClearInstances();
            if (BroadleafTreesA) BroadleafTreesA->ClearInstances();
            if (BroadleafTreesB) BroadleafTreesB->ClearInstances();
            SeenTreeCells.Reset();
            PlacedTrees.Reset();
            TreeVerifyCursor = 0;
            TreeNearScanCursor = 0;
            PlacedTreeCount = 0;
            PendingItems.RemoveAll([](const FPendingFoliageItem& It) { return It.bIsTree; });
            FoliageScanCursor = 0;
            LastForestFetchDistM = -1e9;
            FetchUe5ForestChunk(CurrentRoute.RouteId, LastRiderDistanceM);
        }
        else
        {
            // Force immediate high-LOD re-grounding of existing nearby trees around the new scrubbed position!
            for (FGroundedFoliageRef& Ref : PlacedTrees)
            {
                Ref.bNearVerified = false;
            }
            TreeNearScanCursor = 0;
        }
    }
}

FVector AAlpenRideRoadBuilderActor::GetComponentPivotOffsetLocal(const UInstancedStaticMeshComponent* Comp) const
{
    // Poly Haven multi-variant glTF collections bake side-by-side layout translations (up to +-600cm!) into UE5 StaticMesh vertices!
    // Compensating each mesh's exact local trunk/base offset keeps every tree, shrub, fern, and grass tuft locked to its raycast hit!
    if (!Comp) return FVector::ZeroVector;
    if (Comp == FirTreesB.Get())      return FVector(600.0, 0.0, 0.0);
    if (Comp == PineTreesA.Get())     return FVector(-600.0, 0.0, 0.0);
    if (Comp == PineTreesB.Get())     return FVector(100.0, 0.0, 0.0);
    if (Comp == RoadsideShrubs.Get()) return FVector(-155.0, -2.0, 0.0);
    if (Comp == ForestFerns.Get())    return FVector(0.0, 100.0, 0.0);
    if (Comp == GrassClumps.Get())    return FVector(-239.4, 0.6, 0.0);
    if (Comp == DenseGrassB.Get())    return FVector(107.7, 4.1, 0.0);
    if (Comp == MeadowGrassC.Get())   return FVector(-200.4, 0.4, 0.0);
    if (Comp == TallMeadowD.Get())    return FVector(76.7, 2.7, 0.0);
    return FVector::ZeroVector;
}

int32 AAlpenRideRoadBuilderActor::FindStationIndexNearDist(double DistM) const
{
    const int32 N = CurrentRoute.Stations.Num();
    if (N < 2) return 0;
    if (DistM <= 0.0) return 0;
    int32 Lo = 0, Hi = N - 1;
    while (Lo < Hi)
    {
        const int32 Mid = (Lo + Hi) / 2;
        if (CurrentRoute.Stations[Mid].DistanceM < DistM) Lo = Mid + 1;
        else Hi = Mid;
    }
    return Lo;
}

bool AAlpenRideRoadBuilderActor::IsTooCloseToAnyRoad(
    const FVector& WorldPt, int32 CenterStationIdx, float ExtraClearanceCm) const
{
    const int32 N = CachedRoadCenters.Num();
    if (N < 2 || CurrentRoute.Stations.Num() != N) return false;

    const FVector2D P(WorldPt.X, WorldPt.Y);

    // 1. Check exact 2D distance to ALL main-route segments within +-450m (handles S-bends, hairpins, switchbacks!)
    const int32 ClampedCenter = FMath::Clamp(CenterStationIdx, 0, N - 1);
    const int32 SegStart = FMath::Max(0, ClampedCenter - 45);
    const int32 SegEnd = FMath::Min(N - 2, ClampedCenter + 45);
    for (int32 j = SegStart; j <= SegEnd; ++j)
    {
        const FVector& A = CachedRoadCenters[j];
        const FVector& B = CachedRoadCenters[j + 1];
        const double SegHalfW = FMath::Max(
            280.0,
            static_cast<double>(FMath::Max(CurrentRoute.Stations[j].RoadWidthM, CurrentRoute.Stations[j + 1].RoadWidthM)) * 50.0);
        const double MinClear = SegHalfW + static_cast<double>(ExtraClearanceCm);
        if (DistSqPointToSegment2D(P, FVector2D(A.X, A.Y), FVector2D(B.X, B.Y)) < MinClear * MinClear)
        {
            return true;
        }
    }

    // 2. Check exact 2D distance to nearby side roads & forks so grass/trees NEVER spawn across junctions!
    constexpr double SideMidCheckSq = 28000.0 * 28000.0;
    for (const FPendingSideRoad& SR : PendingSideRoads)
    {
        const int32 M = SR.CachedUnrealPts.Num();
        if (M < 2) continue;
        const double MDx = SR.CachedMidUnreal.X - P.X;
        const double MDy = SR.CachedMidUnreal.Y - P.Y;
        if (MDx * MDx + MDy * MDy > SideMidCheckSq) continue;

        const double SideHalfW = FMath::Max(160.0, static_cast<double>(SR.WidthM) * 48.0);
        const double MinClear = SideHalfW + static_cast<double>(ExtraClearanceCm);
        const double MinClearSq = MinClear * MinClear;
        for (int32 m = 0; m < M - 1; ++m)
        {
            const FVector& A = SR.CachedUnrealPts[m];
            const FVector& B = SR.CachedUnrealPts[m + 1];
            if (DistSqPointToSegment2D(P, FVector2D(A.X, A.Y), FVector2D(B.X, B.Y)) < MinClearSq)
            {
                return true;
            }
        }
    }

    return false;
}

bool AAlpenRideRoadBuilderActor::SampleGroundedRoadZ(double DistanceM, double& OutRoadZ) const
{
    const int32 N = CachedRoadCenters.Num();
    if (!bHasRoute || N < 2 || CurrentRoute.Stations.Num() != N || StationGrounded.Num() != N)
    {
        return false;
    }
    int32 Lo = 0, Hi = N - 1;
    while (Lo < Hi)
    {
        const int32 Mid = (Lo + Hi) / 2;
        if (CurrentRoute.Stations[Mid].DistanceM < DistanceM) Lo = Mid + 1;
        else Hi = Mid;
    }
    const int32 I1 = FMath::Clamp(Lo, 1, N - 1);
    const int32 I0 = I1 - 1;
    if (StationGrounded[I0] == 0 && StationGrounded[I1] == 0)
    {
        return false;
    }
    const double D0 = CurrentRoute.Stations[I0].DistanceM;
    const double D1 = CurrentRoute.Stations[I1].DistanceM;
    const double Alpha = (D1 > D0 + 1e-3) ? FMath::Clamp((DistanceM - D0) / (D1 - D0), 0.0, 1.0) : 0.0;
    OutRoadZ = FMath::Lerp(CachedRoadCenters[I0].Z, CachedRoadCenters[I1].Z, Alpha);
    return true;
}

void AAlpenRideRoadBuilderActor::HandleRouteLoaded(const FAlpenRideRouteData& Route)
{
    EnsureAssetsLoaded();
    if (Route.Stations.Num() < 2) return;

    CurrentRoute = Route;
    bHasRoute = true;
    PlacedTreeCount = 0;
    PlacedFoliageCount = 0;
    LastSideRoadVertCount = -1;
    LastSideRoadBuildPos = FVector(1e9, 1e9, 0.0);
    SideRoadSettlePasses = 0;
    FoliageScanCursor = 0;
    LastRoadWindowStart = -1;
    LastRoadWindowEnd = -1;
    bRoadWindowDirty = true;
    RoadGroundAccumSec = 0.0f;
    PendingItems.Reset();
    PendingSideRoads.Reset();
    PendingWaterPolys.Reset();
    LastWaterBuildPos = FVector(1e9, 1e9, 0.0);
    WaterSettlePasses = 0;

    RoadMesh->ClearAllMeshSections();
    RoadMarkingsMesh->ClearAllMeshSections();
    SideRoadsMesh->ClearAllMeshSections();
    if (WaterMesh) WaterMesh->ClearAllMeshSections();
    FirTreesA->ClearInstances();
    FirTreesB->ClearInstances();
    PineTreesA->ClearInstances();
    PineTreesB->ClearInstances();
    BroadleafTreesA->ClearInstances();
    BroadleafTreesB->ClearInstances();
    RoadsideShrubs->ClearInstances();
    HedgeShrubs->ClearInstances();
    ForestFerns->ClearInstances();
    GrassClumps->ClearInstances();
    DenseGrassB->ClearInstances();
    if (MeadowGrassC) MeadowGrassC->ClearInstances();
    if (TallMeadowD) TallMeadowD->ClearInstances();
    AlpineRocks->ClearInstances();
    RoadsideBollards->ClearInstances();
    GuardrailPosts->ClearInstances();
    GuardrailBeams->ClearInstances();

    ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(GetWorld());
    if (Georef)
    {
        Georef->SetOriginLongitudeLatitudeHeight(
            FVector(Route.OriginLon, Route.OriginLat, Route.OriginElevationM + SwissGeoidUndulationM));
    }

    const int32 N = Route.Stations.Num();
    CachedRoadCenters.Reset(N);
    CachedRawRoadZ.Reset(N);
    StationFloorZ.Reset(N);
    CachedRoadRights.Reset(N);
    CachedRoadCumLenCm.SetNumUninitialized(N);
    StationGrounded.Init(0, N);
    StationGrassSeeded.Init(0, N);
    LastGroundOffsetCm = 0.0;
    bHasGroundOffset = false;
    LastGrassClearDistM = -1e9;
    GrassSettleTimerSec = 0.9f;
    LocalRoadRefreshCursor = 0;
    for (int32 v = 0; v < 4; ++v)
    {
        GrassSlots[v].Reset();
        GrassPoolCursors[v] = 0;
    }
    GrassVerifyCursor = 0;
    PlacedNearFoliage.Reset();
    NearFoliageVerifyCursor = 0;
    PlacedTrees.Reset();
    TreeVerifyCursor = 0;
    TreeNearScanCursor = 0;
    LastForestFetchDistM = -1e9;
    bForestFetchInFlight = false;
    SeenTreeCells.Reset();

    // +36cm vertical lift above crest-checked 5-point swissALTI3D max keeps asphalt 100% clear of convex terrain humps!
    constexpr double RoadLiftCm = 36.0;

    for (const FAlpenRideStation& St : Route.Stations)
    {
        FVector P = Georef
            ? Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                FVector(St.Longitude, St.Latitude, St.ElevationM + SwissGeoidUndulationM))
            : Wgs84ToUnrealCm(St.Latitude, St.Longitude, St.ElevationM, Route.OriginLat, Route.OriginLon, Route.OriginElevationM);
        StationFloorZ.Add(P.Z);
        P.Z += RoadLiftCm;
        CachedRoadCenters.Add(P);
        CachedRawRoadZ.Add(P.Z);
    }

    for (int32 i = 0; i < N; ++i)
    {
        const FVector Prev = CachedRoadCenters[FMath::Max(0, i - 1)];
        const FVector Next = CachedRoadCenters[FMath::Min(N - 1, i + 1)];
        const FVector FlatFwd = FVector(Next.X - Prev.X, Next.Y - Prev.Y, 0.0f).GetSafeNormal();
        CachedRoadRights.Add(FVector::CrossProduct(FVector::UpVector, FlatFwd).GetSafeNormal());
    }

    // Compute double-precision cumulative physical 3D arc length (cm) so road UVs NEVER stretch even on 100+ km routes!
    CachedRoadCumLenCm[0] = 0.0;
    for (int32 i = 1; i < N; ++i)
    {
        CachedRoadCumLenCm[i] = CachedRoadCumLenCm[i - 1] + FVector::Dist(CachedRoadCenters[i - 1], CachedRoadCenters[i]);
    }

    BuildRoadWindowGeometry();

    UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Initialized rolling PBR Swiss road '%s': %d stations — fetching real Swiss forests & side roads..."),
        *Route.Name, N);

    // Fetch real Swiss forest tree placements, roadside foliage & surrounding junctions from local C# AlpenRide.Api!
    FetchUe5SceneData(Route.RouteId);
    FetchUe5ForestChunk(Route.RouteId, LastRiderDistanceM);
}

void AAlpenRideRoadBuilderActor::BuildRoadWindowGeometry()
{
    const int32 N = CachedRoadCenters.Num();
    if (N < 2 || CurrentRoute.Stations.Num() != N) return;

    // Locate rider station index via binary search on DistanceM
    int32 CenterIdx = 0;
    if (LastRiderDistanceM > 0.0)
    {
        int32 Lo = 0, Hi = N - 1;
        while (Lo < Hi)
        {
            const int32 Mid = (Lo + Hi) / 2;
            if (CurrentRoute.Stations[Mid].DistanceM < LastRiderDistanceM) Lo = Mid + 1;
            else Hi = Mid;
        }
        CenterIdx = Lo;
    }

    // Generous rolling window: -350m behind rider to +2,200m ahead (always crisp, <0.4ms rebuild even on 100km routes!)
    const double MinDistM = FMath::Max(0.0, CurrentRoute.Stations[CenterIdx].DistanceM - 350.0);
    const double MaxDistM = CurrentRoute.Stations[CenterIdx].DistanceM + 2200.0;

    int32 StartIdx = CenterIdx;
    while (StartIdx > 0 && CurrentRoute.Stations[StartIdx].DistanceM > MinDistM) --StartIdx;
    int32 EndIdx = CenterIdx;
    while (EndIdx < N - 1 && CurrentRoute.Stations[EndIdx].DistanceM < MaxDistM) ++EndIdx;

    if (!bRoadWindowDirty &&
        LastRoadWindowStart >= 0 &&
        StartIdx >= LastRoadWindowStart &&
        EndIdx <= LastRoadWindowEnd)
    {
        return; // Rider is well inside already-built grounded window
    }

    // Pad window slightly so we only rebuild every ~200m of riding
    const double PadMinM = FMath::Max(0.0, MinDistM - 150.0);
    const double PadMaxM = MaxDistM + 300.0;
    while (StartIdx > 0 && CurrentRoute.Stations[StartIdx].DistanceM > PadMinM) --StartIdx;
    while (EndIdx < N - 1 && CurrentRoute.Stations[EndIdx].DistanceM < PadMaxM) ++EndIdx;

    LastRoadWindowStart = StartIdx;
    LastRoadWindowEnd = EndIdx;
    bRoadWindowDirty = false;

    RoadMesh->ClearAllMeshSections();
    RoadMarkingsMesh->ClearAllMeshSections();
    RoadsideBollards->ClearInstances();

    const TArray<FVector>& Centers = CachedRoadCenters;
    const TArray<FVector>& Rights = CachedRoadRights;

    // 1. Photo-Scanned 2K PBR Road Surface (Asphalt, Via Tremola Cobblestone, Gravel) with FP16-safe wrapped V UVs!
    auto BuildSurfaceSection = [&](int32 SectionIdx, const FString& TargetSurf, UMaterialInterface* Mat)
    {
        TArray<FVector> Verts;
        TArray<int32> Tris;
        TArray<FVector> Normals;
        TArray<FVector2D> UVs;

        constexpr double RoadUVScale = 0.0022;
        for (int32 i = StartIdx; i < EndIdx; ++i)
        {
            const FAlpenRideStation& S0 = CurrentRoute.Stations[i];
            const FAlpenRideStation& S1 = CurrentRoute.Stations[i + 1];
            const bool bMatches = (TargetSurf == TEXT("asphalt"))
                ? (S0.Surface != TEXT("cobblestone") && S0.Surface != TEXT("gravel"))
                : (S0.Surface == TargetSurf);
            if (!bMatches) continue;

            const FVector C0 = Centers[i];
            const FVector C1 = Centers[i + 1];
            if (FVector::DistSquared2D(C0, C1) < 400.0f) continue; // Skip degenerate <20cm duplicate stations

            const FVector R0 = Rights[i];
            const FVector R1 = Rights[i + 1];
            const float HalfW0 = FMath::Max(280.0f, S0.RoadWidthM * 50.0f);
            const float HalfW1 = FMath::Max(280.0f, S1.RoadWidthM * 50.0f);
            const float CrownCm = 5.0f;

            // Wrap V0 into [0, 1) per segment so UE5 FP16 vertex UVs keep sub-millimeter precision even at km 65+!
            const double V0Full = CachedRoadCumLenCm[i] * RoadUVScale;
            const double SegDeltaV = (CachedRoadCumLenCm[i + 1] - CachedRoadCumLenCm[i]) * RoadUVScale;
            const float V0 = static_cast<float>(FMath::Fmod(V0Full, 1.0));
            const float V1 = V0 + static_cast<float>(SegDeltaV);

            const int32 Base = Verts.Num();
            Verts.Add(C0 - R0 * HalfW0);
            Verts.Add(C0 + FVector(0, 0, CrownCm));
            Verts.Add(C0 + R0 * HalfW0);
            Verts.Add(C1 - R1 * HalfW1);
            Verts.Add(C1 + FVector(0, 0, CrownCm));
            Verts.Add(C1 + R1 * HalfW1);

            UVs.Add(FVector2D(0.0f, V0));
            UVs.Add(FVector2D(0.5f, V0));
            UVs.Add(FVector2D(1.0f, V0));
            UVs.Add(FVector2D(0.0f, V1));
            UVs.Add(FVector2D(0.5f, V1));
            UVs.Add(FVector2D(1.0f, V1));

            AddQuadUpward(Tris, Verts, Base + 0, Base + 3, Base + 1, Base + 4);
            AddQuadUpward(Tris, Verts, Base + 1, Base + 4, Base + 2, Base + 5);
        }

        if (Verts.Num() > 0)
        {
            ComputeSmoothNormals(Verts, Tris, Normals);
            RoadMesh->CreateMeshSection_LinearColor(
                SectionIdx, Verts, Tris, Normals, UVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            if (Mat) RoadMesh->SetMaterial(SectionIdx, Mat);
        }
    };

    BuildSurfaceSection(0, TEXT("asphalt"), AsphaltMaterial);
    BuildSurfaceSection(1, TEXT("cobblestone"), CobblestoneMaterial);
    BuildSurfaceSection(2, TEXT("gravel"), GravelMaterial);

    // 1b. Gentle Grassy Earthen Road Shoulder Verge blending road edges smoothly into swissALTI3D meadows (no stark black viaduct walls!)
    {
        TArray<FVector> StoneVerts;
        TArray<int32> StoneTris;
        TArray<FVector> StoneNormals;
        TArray<FVector2D> StoneUVs;

        constexpr double SkirtUVScale = 0.0025;
        for (int32 i = StartIdx; i < EndIdx; ++i)
        {
            const FVector C0 = Centers[i];
            const FVector C1 = Centers[i + 1];
            const FVector R0 = Rights[i];
            const FVector R1 = Rights[i + 1];
            const float HalfW0 = FMath::Max(280.0f, CurrentRoute.Stations[i].RoadWidthM * 50.0f);
            const float HalfW1 = FMath::Max(280.0f, CurrentRoute.Stations[i + 1].RoadWidthM * 50.0f);

            const double V0Full = CachedRoadCumLenCm[i] * SkirtUVScale;
            const double SegDeltaV = (CachedRoadCumLenCm[i + 1] - CachedRoadCumLenCm[i]) * SkirtUVScale;
            const float V0 = static_cast<float>(FMath::Fmod(V0Full, 1.0));
            const float V1 = V0 + static_cast<float>(SegDeltaV);

            for (const float Side : { -1.0f, 1.0f })
            {
                const int32 SB = StoneVerts.Num();
                StoneVerts.Add(C0 + R0 * (Side * HalfW0));
                StoneVerts.Add(C0 + R0 * (Side * (HalfW0 + 260.0f)) - FVector(0, 0, 175.0f));
                StoneVerts.Add(C1 + R1 * (Side * HalfW1));
                StoneVerts.Add(C1 + R1 * (Side * (HalfW1 + 260.0f)) - FVector(0, 0, 175.0f));

                StoneUVs.Add(FVector2D(0.0f, V0));
                StoneUVs.Add(FVector2D(1.0f, V0));
                StoneUVs.Add(FVector2D(0.0f, V1));
                StoneUVs.Add(FVector2D(1.0f, V1));
                AddQuadUpward(StoneTris, StoneVerts, SB + 0, SB + 2, SB + 1, SB + 3);
            }
        }
        if (StoneVerts.Num() > 0)
        {
            ComputeSmoothNormals(StoneVerts, StoneTris, StoneNormals);
            RoadMesh->CreateMeshSection_LinearColor(
                3, StoneVerts, StoneTris, StoneNormals, StoneUVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            UMaterialInterface* VergeMat = GrassVergeMaterial ? GrassVergeMaterial.Get() : RetainingWallMaterial.Get();
            if (VergeMat) RoadMesh->SetMaterial(3, VergeMat);
        }
    }

    // 2. Crisp Swiss Road Markings (White solid edges, white dashed centerline, yellow Radstreifen)
    {
        TArray<FVector> WhiteVerts, YellowVerts;
        TArray<int32> WhiteTris, YellowTris;
        TArray<FVector> WhiteNormals, YellowNormals;
        TArray<FVector2D> WhiteUVs, YellowUVs;

        auto AppendStripe = [](
            TArray<FVector>& V, TArray<int32>& T, TArray<FVector2D>& UV,
            const FVector& P0, const FVector& P1, const FVector& R0, const FVector& R1,
            float HalfStripeW)
        {
            const int32 B = V.Num();
            V.Add(P0 - R0 * HalfStripeW);
            V.Add(P0 + R0 * HalfStripeW);
            V.Add(P1 - R1 * HalfStripeW);
            V.Add(P1 + R1 * HalfStripeW);
            UV.Add(FVector2D(0, 0)); UV.Add(FVector2D(1, 0));
            UV.Add(FVector2D(0, 1)); UV.Add(FVector2D(1, 1));
            AddQuadUpward(T, V, B + 0, B + 2, B + 1, B + 3);
        };

        for (int32 i = StartIdx; i < EndIdx; ++i)
        {
            const FAlpenRideStation& S0 = CurrentRoute.Stations[i];
            if (S0.Surface == TEXT("cobblestone") || S0.Surface == TEXT("gravel")) continue;

            const FVector C0 = Centers[i];
            const FVector C1 = Centers[i + 1];
            const FVector R0 = Rights[i];
            const FVector R1 = Rights[i + 1];
            const float HalfW0 = FMath::Max(280.0f, S0.RoadWidthM * 50.0f);
            const float HalfW1 = FMath::Max(280.0f, CurrentRoute.Stations[i + 1].RoadWidthM * 50.0f);

            AppendStripe(WhiteVerts, WhiteTris, WhiteUVs,
                C0 - R0 * (HalfW0 - 22.0f) + FVector(0, 0, 2.2f),
                C1 - R1 * (HalfW1 - 22.0f) + FVector(0, 0, 2.2f), R0, R1, 6.5f);
            AppendStripe(WhiteVerts, WhiteTris, WhiteUVs,
                C0 + R0 * (HalfW0 - 22.0f) + FVector(0, 0, 2.2f),
                C1 + R1 * (HalfW1 - 22.0f) + FVector(0, 0, 2.2f), R0, R1, 6.5f);

            if (FMath::Fmod(S0.DistanceM, 8.0) < 3.6)
            {
                AppendStripe(WhiteVerts, WhiteTris, WhiteUVs,
                    C0 + FVector(0, 0, 7.0f),
                    C1 + FVector(0, 0, 7.0f), R0, R1, 6.0f);
            }

            if (HalfW0 >= 300.0f && FMath::Fmod(S0.DistanceM, 4.0) < 2.2)
            {
                AppendStripe(YellowVerts, YellowTris, YellowUVs,
                    C0 + R0 * (HalfW0 - 115.0f) + FVector(0, 0, 5.0f),
                    C1 + R1 * (HalfW1 - 115.0f) + FVector(0, 0, 5.0f), R0, R1, 7.0f);
            }
        }

        if (WhiteVerts.Num() > 0)
        {
            ComputeSmoothNormals(WhiteVerts, WhiteTris, WhiteNormals);
            RoadMarkingsMesh->CreateMeshSection_LinearColor(
                0, WhiteVerts, WhiteTris, WhiteNormals, WhiteUVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            if (WhitePaintMaterial) RoadMarkingsMesh->SetMaterial(0, WhitePaintMaterial);
        }
        if (YellowVerts.Num() > 0)
        {
            ComputeSmoothNormals(YellowVerts, YellowTris, YellowNormals);
            RoadMarkingsMesh->CreateMeshSection_LinearColor(
                1, YellowVerts, YellowTris, YellowNormals, YellowUVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            if (YellowPaintMaterial) RoadMarkingsMesh->SetMaterial(1, YellowPaintMaterial);
        }
    }

    // 3. Swiss Roadside Bollards every ~35m + Metallic Alpine Guardrails on high mountain pass stretches (>1350m)!
    TArray<FTransform> BollardXforms;
    TArray<FTransform> RailPostXforms;
    TArray<FTransform> RailBeamXforms;
    double LastBollardDistM = -1000.0;
    for (int32 i = StartIdx; i <= EndIdx; ++i)
    {
        const FVector C = Centers[i];
        const FVector R = Rights[i];
        const float HalfW = FMath::Max(280.0f, CurrentRoute.Stations[i].RoadWidthM * 50.0f);

        if (CurrentRoute.Stations[i].DistanceM - LastBollardDistM >= 35.0)
        {
            LastBollardDistM = CurrentRoute.Stations[i].DistanceM;
            for (const float Side : { -1.0f, 1.0f })
            {
                const FVector BPos = C + R * ((HalfW + 46.0f) * Side) + FVector(0, 0, 42.0f);
                BollardXforms.Add(FTransform(FRotator::ZeroRotator, BPos, FVector(0.10f, 0.10f, 0.86f)));
            }
        }

        // Alpine metallic guardrails on high mountain passes (>1350m) within [-120m .. +350m] of rider
        if (i < EndIdx &&
            CurrentRoute.Stations[i].ElevationM > 1350.0 &&
            CurrentRoute.Stations[i].Structure != TEXT("tunnel") &&
            CurrentRoute.Stations[i].DistanceM >= CurrentRoute.Stations[CenterIdx].DistanceM - 120.0 &&
            CurrentRoute.Stations[i].DistanceM <= CurrentRoute.Stations[CenterIdx].DistanceM + 350.0)
        {
            const FVector C1 = Centers[i + 1];
            const FVector Seg = C1 - C;
            const float SegLen = Seg.Size();
            if (SegLen >= 100.0f && SegLen <= 2500.0f)
            {
                const FRotator SegRot = Seg.Rotation();
                // Place guardrail along the outer right edge (+1)
                const FVector P0 = C + R * (HalfW + 34.0f);
                const FVector P1 = C1 + Rights[i + 1] * (HalfW + 34.0f);
                const FVector Mid = 0.5 * (P0 + P1) + FVector(0, 0, 56.0f);
                RailBeamXforms.Add(FTransform(SegRot, Mid, FVector(SegLen * 0.01f, 0.08f, 0.24f)));
                RailPostXforms.Add(FTransform(FRotator::ZeroRotator, P0 + FVector(0, 0, 34.0f), FVector(0.08f, 0.08f, 0.72f)));
            }
        }
    }
    if (BollardXforms.Num() > 0) RoadsideBollards->AddInstances(BollardXforms, false);
    if (GuardrailPosts) { GuardrailPosts->ClearInstances(); if (RailPostXforms.Num() > 0) GuardrailPosts->AddInstances(RailPostXforms, false); }
    if (GuardrailBeams) { GuardrailBeams->ClearInstances(); if (RailBeamXforms.Num() > 0) GuardrailBeams->AddInstances(RailBeamXforms, false); }
}

void AAlpenRideRoadBuilderActor::GroundRoadNearRider()
{
    UWorld* World = GetWorld();
    const int32 N = CachedRoadCenters.Num();
    if (!World || N < 2 || CurrentRoute.Stations.Num() != N) return;

    int32 CenterIdx = 0;
    if (LastRiderDistanceM > 0.0)
    {
        int32 Lo = 0, Hi = N - 1;
        while (Lo < Hi)
        {
            const int32 Mid = (Lo + Hi) / 2;
            if (CurrentRoute.Stations[Mid].DistanceM < LastRiderDistanceM) Lo = Mid + 1;
            else Hi = Mid;
        }
        CenterIdx = Lo;
    }

    const double MinGroundDistM = FMath::Max(0.0, CurrentRoute.Stations[CenterIdx].DistanceM - 250.0);
    const double MaxGroundDistM = CurrentRoute.Stations[CenterIdx].DistanceM + 1100.0;

    int32 GStart = CenterIdx;
    while (GStart > 0 && CurrentRoute.Stations[GStart].DistanceM > MinGroundDistM) --GStart;
    int32 GEnd = CenterIdx;
    while (GEnd < N - 1 && CurrentRoute.Stations[GEnd].DistanceM < MaxGroundDistM) ++GEnd;

    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideRoadGround), true, this);
    QueryParams.bReturnPhysicalMaterial = false;

    constexpr int32 MaxTraces = 96; // 5-point crest-aware cross-width traces (<0.42ms per tick!)
    int32 TracesUsed = 0;
    int32 NewlyGrounded = 0;
    int32 MinChanged = N;
    int32 MaxChanged = -1;

    auto TraceTerrainZ = [&](const FVector& Pt, double RefZ, double& OutZ) -> bool
    {
        ++TracesUsed;
        FHitResult Hit;
        const FVector Start(Pt.X, Pt.Y, RefZ + 30000.0);
        const FVector End(Pt.X, Pt.Y, RefZ - 30000.0);
        if (World->LineTraceSingleByChannel(Hit, Start, End, ECC_Visibility, QueryParams) &&
            Hit.GetActor() && Hit.GetActor()->IsA(ACesium3DTileset::StaticClass()) &&
            FMath::Abs(Hit.Location.Z - RefZ) < 20000.0)
        {
            OutZ = Hit.Location.Z;
            return true;
        }
        return false;
    };

    // Ground OUTWARD from rider using crest-aware 5-point tracing (Center, Left, Right, PrevMid, NextMid) + continuous local refresh!
    auto GroundStation = [&](int32 i, bool bForceRefresh)
    {
        if (i < GStart || i > GEnd || TracesUsed >= MaxTraces) return;
        const bool bIsClose = FMath::Abs(CurrentRoute.Stations[i].DistanceM - CurrentRoute.Stations[CenterIdx].DistanceM) <= 260.0;
        const uint8 DesiredStage = bIsClose ? 2 : 1;
        if (!bForceRefresh && StationGrounded[i] >= DesiredStage) return;

        const FVector& Cur = CachedRoadCenters[i];
        const FVector& R = CachedRoadRights[i];
        // Sample near road edges (92% of half-width) + midpoints to catch convex crests between 10m stations,
        // while capping cliff-wall lift so sheer alpine cutbanks NEVER spike the road into the sky!
        const float SampleHalfW = FMath::Max(250.0f, CurrentRoute.Stations[i].RoadWidthM * 46.0f);
        const double RefZ = CachedRawRoadZ[i];

        double CenterZ = 0.0;
        if (!TraceTerrainZ(Cur, RefZ, CenterZ)) return;

        double MaxFloorZ = CenterZ;
        double SampleZ = 0.0;
        if (TraceTerrainZ(Cur - R * SampleHalfW, RefZ, SampleZ))
        {
            MaxFloorZ = FMath::Max(MaxFloorZ, FMath::Min(SampleZ, CenterZ + 65.0));
        }
        if (TraceTerrainZ(Cur + R * SampleHalfW, RefZ, SampleZ))
        {
            MaxFloorZ = FMath::Max(MaxFloorZ, FMath::Min(SampleZ, CenterZ + 65.0));
        }
        // Check forward & backward chord midpoints within 260m so convex terrain crests NEVER poke through the asphalt!
        if (bIsClose)
        {
            if (i + 1 < N && TraceTerrainZ(0.5 * (Cur + CachedRoadCenters[i + 1]), RefZ, SampleZ))
            {
                MaxFloorZ = FMath::Max(MaxFloorZ, FMath::Min(SampleZ, CenterZ + 65.0));
            }
            if (i > 0 && TraceTerrainZ(0.5 * (Cur + CachedRoadCenters[i - 1]), RefZ, SampleZ))
            {
                MaxFloorZ = FMath::Max(MaxFloorZ, FMath::Min(SampleZ, CenterZ + 65.0));
            }
        }

        const double NewZ = MaxFloorZ + 36.0;
        const double DeltaZ = FMath::Abs(NewZ - CachedRoadCenters[i].Z);

        // If this was a continuous high-LOD refresh and terrain moved < 10cm, skip redundant rebuild!
        if (bForceRefresh && StationGrounded[i] >= DesiredStage && DeltaZ < 10.0)
        {
            return;
        }

        StationFloorZ[i] = MaxFloorZ;
        CachedRoadCenters[i].Z = NewZ;
        StationGrounded[i] = DesiredStage;
        LastGroundOffsetCm = NewZ - RefZ;
        bHasGroundOffset = true;
        ++NewlyGrounded;
        MinChanged = FMath::Min(MinChanged, i);
        MaxChanged = FMath::Max(MaxChanged, i);
    };

    const int32 MaxSpan = FMath::Max(GEnd - CenterIdx, CenterIdx - GStart);
    for (int32 Step = 0; Step <= MaxSpan && TracesUsed < MaxTraces; ++Step)
    {
        GroundStation(CenterIdx + Step, false);
        if (Step > 0) GroundStation(CenterIdx - Step, false);
    }

    // Continuous lightweight high-LOD refresh within [-60m .. +260m] so coarse LOD tiles ALWAYS settle to crisp swissALTI3D!
    if (TracesUsed < MaxTraces)
    {
        const double RMinM = FMath::Max(0.0, CurrentRoute.Stations[CenterIdx].DistanceM - 60.0);
        const double RMaxM = CurrentRoute.Stations[CenterIdx].DistanceM + 260.0;
        int32 RStart = CenterIdx;
        while (RStart > 0 && CurrentRoute.Stations[RStart].DistanceM > RMinM) --RStart;
        int32 REnd = CenterIdx;
        while (REnd < N - 1 && CurrentRoute.Stations[REnd].DistanceM < RMaxM) ++REnd;
        const int32 RLen = REnd - RStart + 1;
        if (RLen > 0)
        {
            const int32 RefreshCap = FMath::Min(RLen, 12);
            for (int32 k = 0; k < RefreshCap && TracesUsed < MaxTraces; ++k)
            {
                const int32 Idx = RStart + ((LocalRoadRefreshCursor + k) % RLen);
                GroundStation(Idx, true);
            }
            LocalRoadRefreshCursor = (LocalRoadRefreshCursor + RefreshCap) % RLen;
        }
    }

    if (NewlyGrounded > 0)
    {
        // Propagate nearest grounded terrain offset to any still-ungrounded stations in the visible window so NO frontier step/wall can EVER appear!
        const int32 PropStart = FMath::Max(0, CenterIdx - 60);
        const int32 PropEnd = FMath::Min(N - 1, CenterIdx + 260);
        double CurOffset = bHasGroundOffset ? LastGroundOffsetCm : 0.0;
        for (int32 i = PropStart; i <= PropEnd; ++i)
        {
            if (StationGrounded[i] > 0)
            {
                CurOffset = CachedRoadCenters[i].Z - CachedRawRoadZ[i];
            }
            else
            {
                CachedRoadCenters[i].Z = CachedRawRoadZ[i] + CurOffset;
            }
        }
        for (int32 i = PropEnd; i >= PropStart; --i)
        {
            if (StationGrounded[i] > 0)
            {
                CurOffset = CachedRoadCenters[i].Z - CachedRawRoadZ[i];
            }
            else if (i < MinChanged)
            {
                CachedRoadCenters[i].Z = CachedRawRoadZ[i] + CurOffset;
            }
        }

        // Clamp impossible >28% station-to-station vertical spikes (e.g. cliff overhang raycasts on hairpins!)
        const int32 ClampLo = FMath::Max(1, MinChanged - 2);
        const int32 ClampHi = FMath::Min(N - 2, MaxChanged + 2);
        for (int32 i = ClampLo; i <= ClampHi; ++i)
        {
            if (StationGrounded[i] > 0 && StationGrounded[i - 1] > 0)
            {
                const double Seg2D = FMath::Max(100.0, FVector::Dist2D(CachedRoadCenters[i], CachedRoadCenters[i - 1]));
                const double MaxStep = Seg2D * 0.28 + 35.0;
                const double PrevZ = CachedRoadCenters[i - 1].Z;
                if (CachedRoadCenters[i].Z > PrevZ + MaxStep)
                {
                    CachedRoadCenters[i].Z = PrevZ + MaxStep;
                    StationFloorZ[i] = FMath::Min(StationFloorZ[i], CachedRoadCenters[i].Z - 32.0);
                }
                else if (CachedRoadCenters[i].Z < PrevZ - MaxStep)
                {
                    CachedRoadCenters[i].Z = PrevZ - MaxStep;
                }
            }
        }

        // Smooth grounded station heights (2 passes) while NEVER letting smoothing dip below StationFloorZ + 32cm!
        const int32 SmoothLo = ClampLo;
        const int32 SmoothHi = ClampHi;
        TArray<double> TempZ;
        TempZ.SetNumUninitialized(SmoothHi - SmoothLo + 1);
        for (int32 Pass = 0; Pass < 2; ++Pass)
        {
            for (int32 i = SmoothLo; i <= SmoothHi; ++i)
            {
                TempZ[i - SmoothLo] = 0.25 * CachedRoadCenters[i - 1].Z + 0.50 * CachedRoadCenters[i].Z + 0.25 * CachedRoadCenters[i + 1].Z;
            }
            for (int32 i = SmoothLo; i <= SmoothHi; ++i)
            {
                if (StationGrounded[i] > 0)
                {
                    CachedRoadCenters[i].Z = FMath::Max(TempZ[i - SmoothLo], StationFloorZ[i] + 32.0);
                }
            }
        }
        bRoadWindowDirty = true;
    }

    BuildRoadWindowGeometry();
}

void AAlpenRideRoadBuilderActor::StreamRollingRoadsideGrass()
{
    UWorld* World = GetWorld();
    const int32 N = CachedRoadCenters.Num();
    if (!World || N < 2 || CurrentRoute.Stations.Num() != N) return;
    if (!GrassClumps || !GrassClumps->GetStaticMesh()) return;

    // Determine live snowline elevation so green roadside grass is suppressed under winter snow!
    double GrassMaxEleM = 2150.0;
    if (UGameInstance* GI = GetGameInstance())
    {
        if (UAlpenRideBridgeSubsystem* Bridge = GI->GetSubsystem<UAlpenRideBridgeSubsystem>())
        {
            const FAlpenRideWeatherState& W = Bridge->GetLatestWeather();
            double SnowLineM = (W.FreezingLevelM > 100.0f) ? W.FreezingLevelM : 2600.0;
            if (W.Preset == TEXT("high_pass_snow"))
            {
                SnowLineM = FMath::Min(SnowLineM, CurrentRoute.OriginElevationM - 150.0);
            }
            GrassMaxEleM = FMath::Min(GrassMaxEleM, SnowLineM + 80.0);
        }
    }

    // Clear existing green grass ONLY when the snowline actually changes (e.g. toggling Live Swiss / High Pass Snow!)
    if (FMath::Abs(GrassMaxEleM - LastGrassMaxEleM) > 40.0)
    {
        LastGrassMaxEleM = GrassMaxEleM;
        if (GrassClumps) GrassClumps->ClearInstances();
        if (DenseGrassB) DenseGrassB->ClearInstances();
        if (MeadowGrassC) MeadowGrassC->ClearInstances();
        if (TallMeadowD) TallMeadowD->ClearInstances();
        for (int32 v = 0; v < 4; ++v)
        {
            GrassSlots[v].Reset();
            GrassPoolCursors[v] = 0;
        }
        StationGrassSeeded.Init(0, N);
    }

    if (GrassSettleTimerSec > 0.0f) return;

    int32 CenterIdx = 0;
    if (LastRiderDistanceM > 0.0)
    {
        int32 Lo = 0, Hi = N - 1;
        while (Lo < Hi)
        {
            const int32 Mid = (Lo + Hi) / 2;
            if (CurrentRoute.Stations[Mid].DistanceM < LastRiderDistanceM) Lo = Mid + 1;
            else Hi = Mid;
        }
        CenterIdx = Lo;
    }

    const double RiderDistM = CurrentRoute.Stations[CenterIdx].DistanceM;
    // Plant a lush 10,000-tuft overlapping Swiss meadow carpet within [-12m .. +64m] (crisp high-LOD swissALTI3D!)
    const double MinDistM = FMath::Max(0.0, RiderDistM - 12.0);
    const double MaxDistM = RiderDistM + 64.0;
    int32 GStart = CenterIdx;
    while (GStart > 0 && CurrentRoute.Stations[GStart].DistanceM > MinDistM) --GStart;
    int32 GEnd = CenterIdx;
    while (GEnd < N - 1 && CurrentRoute.Stations[GEnd].DistanceM < MaxDistM) ++GEnd;

    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideGrassGround), true, this);
    QueryParams.bReturnPhysicalMaterial = false;

    UInstancedStaticMeshComponent* Comps[4] = {
        GrassClumps.Get(), DenseGrassB.Get(), MeadowGrassC.Get(), TallMeadowD.Get()
    };
    float MinZs[4] = { 0.0f, 0.0f, 0.0f, 0.0f };
    FVector PivotOffsets[4] = { FVector::ZeroVector, FVector::ZeroVector, FVector::ZeroVector, FVector::ZeroVector };
    for (int32 v = 0; v < 4; ++v)
    {
        if (Comps[v] && Comps[v]->GetStaticMesh())
        {
            MinZs[v] = Comps[v]->GetStaticMesh()->GetBoundingBox().Min.Z;
            PivotOffsets[v] = GetComponentPivotOffsetLocal(Comps[v]);
        }
    }

    auto BuildSlopeAlignedTransform = [](
        const FVector& HitLoc, const FVector& HitNormal, float YawDeg, float Scale,
        float MinLocalZ, float SinkCm, const FVector& PivotOffsetLocal) -> FTransform
    {
        const FVector BlendedUp = FMath::Lerp(FVector::UpVector, HitNormal, 0.78f).GetSafeNormal();
        const FQuat AlignQ = FQuat::FindBetweenNormals(FVector::UpVector, BlendedUp);
        const FQuat YawQ(FVector::UpVector, FMath::DegreesToRadians(YawDeg));
        const FQuat Rot = AlignQ * YawQ;
        const FVector TargetGroundPos = HitLoc - FVector(0.0, 0.0, (FMath::Max(0.0f, MinLocalZ) * Scale) + SinkCm);
        const FVector Pos = TargetGroundPos - Rot.RotateVector(PivotOffsetLocal * Scale);
        return FTransform(Rot, Pos, FVector(Scale));
    };

    constexpr int32 PoolCapPerVariant = 2500; // 4 x 2,500 = 10,000 lush Nanite wind-swaying meadow tufts!
    bool bDirty[4] = { false, false, false, false };

    auto UpsertGrassInstance = [&](uint8 VarIdx, double StDistM, const FVector& Pos, const FVector& HitNormal, float Scale, float YawDeg)
    {
        if (VarIdx >= 4 || !Comps[VarIdx] || !Comps[VarIdx]->GetStaticMesh()) VarIdx = 0;
        UInstancedStaticMeshComponent* Comp = Comps[VarIdx];
        if (!Comp || !Comp->GetStaticMesh()) return;
        TArray<FRoadsideGrassSlot>& Slots = GrassSlots[VarIdx];
        int32& Cursor = GrassPoolCursors[VarIdx];
        const FTransform Xform = BuildSlopeAlignedTransform(Pos, HitNormal, YawDeg, Scale, MinZs[VarIdx], 4.5f, PivotOffsets[VarIdx]);

        if (Slots.Num() < PoolCapPerVariant)
        {
            const int32 NewIdx = Comp->AddInstance(Xform, false);
            FRoadsideGrassSlot Slot;
            Slot.VariantIdx = VarIdx;
            Slot.InstanceIdx = NewIdx;
            Slot.StationDistM = StDistM;
            Slot.WorldPos = Pos;
            Slot.Scale = Scale;
            Slot.YawDeg = YawDeg;
            Slot.bActive = true;
            Slots.Add(Slot);
            bDirty[VarIdx] = true;
        }
        else
        {
            int32 Chosen = -1;
            for (int32 Try = 0; Try < PoolCapPerVariant; ++Try)
            {
                const int32 Idx = (Cursor + Try) % PoolCapPerVariant;
                if (Slots[Idx].StationDistM < RiderDistM - 16.0 || Slots[Idx].StationDistM > RiderDistM + 80.0)
                {
                    Chosen = Idx;
                    Cursor = (Idx + 1) % PoolCapPerVariant;
                    break;
                }
            }
            if (Chosen < 0)
            {
                Chosen = Cursor;
                Cursor = (Cursor + 1) % PoolCapPerVariant;
            }
            FRoadsideGrassSlot& Slot = Slots[Chosen];
            Slot.StationDistM = StDistM;
            Slot.WorldPos = Pos;
            Slot.Scale = Scale;
            Slot.YawDeg = YawDeg;
            Slot.bActive = true;
            Comp->UpdateInstanceTransform(Slot.InstanceIdx, Xform, false, false, true);
            bDirty[VarIdx] = true;
        }
    };

    // 1. Seed 10,000-instance Alpine meadow outward from rider (ahead first!) with full multi-segment road clearance!
    constexpr int32 MaxTraces = 70;
    int32 TracesUsed = 0;

    auto SeedStationGrass = [&](int32 i)
    {
        if (i < GStart || i > GEnd || TracesUsed >= MaxTraces) return;
        if (StationGrassSeeded[i]) return;
        if (StationGrounded[i] < 2) return;
        if (CurrentRoute.Stations[i].ElevationM > GrassMaxEleM || CurrentRoute.Stations[i].Structure == TEXT("tunnel"))
        {
            StationGrassSeeded[i] = 1;
            return;
        }

        // Only start a station when we have room to complete all 14 probes (never leave a station half-seeded!)
        if (TracesUsed > 0 && TracesUsed + 14 > MaxTraces) return;

        const FVector& C = CachedRoadCenters[i];
        const FVector& R = CachedRoadRights[i];
        const FVector Fwd = (i + 1 < N) ? (CachedRoadCenters[i + 1] - C).GetSafeNormal2D() : FVector::ForwardVector;
        const float HalfW = FMath::Max(280.0f, CurrentRoute.Stations[i].RoadWidthM * 50.0f);

        bool bAnyHit = false;
        bool bCompletedAll = true;
        for (const float Side : { -1.0f, 1.0f })
        {
            // Pivot-compensated grass hugs cleanly outside the white edge stripe (>80cm beyond HalfW) tapering to 18m into Swiss meadows
            static const float BandOffsets[7] = { 80.0f, 150.0f, 255.0f, 420.0f, 700.0f, 1140.0f, 1780.0f };
            for (int32 g = 0; g < 7; ++g)
            {
                if (TracesUsed >= MaxTraces)
                {
                    bCompletedAll = false;
                    break;
                }
                uint32 h = static_cast<uint32>(i * 2654435761u ^ (g + 11) * 2246822519u ^ (Side > 0 ? 0x9e3779b9u : 0x517cc1b7u));
                h ^= h >> 16;
                const float LatCm = HalfW + BandOffsets[g] + static_cast<float>(h & 0x7F) * (g < 3 ? 0.65f : 2.1f);
                const float AlongCm = (static_cast<float>((h >> 7) & 0xFF) / 255.0f - 0.5f) * 900.0f;
                const FVector SampleXY = C + R * (Side * LatCm) + Fwd * AlongCm;

                // Reject BEFORE raycasting if curving S-bends, hairpins, or side roads occupy SampleXY!
                if (IsTooCloseToAnyRoad(SampleXY, i, 70.0f)) continue;

                ++TracesUsed;
                FHitResult Hit;
                const FVector Start(SampleXY.X, SampleXY.Y, C.Z + 6000.0);
                const FVector End(SampleXY.X, SampleXY.Y, C.Z - 6000.0);
                if (!World->LineTraceSingleByChannel(Hit, Start, End, ECC_Visibility, QueryParams)) continue;
                if (!Hit.GetActor() || !Hit.GetActor()->IsA(ACesium3DTileset::StaticClass())) continue;
                if (FMath::Abs(Hit.Location.Z - C.Z) > 360.0) continue;

                bAnyHit = true;
                if (Hit.ImpactNormal.Z < 0.74f) continue;

                // Expand multi-tuft micro-patches on rolling meadows (>0.82 normal Z); keep exact hit on steeper banks so no tuft hangs past a cliff lip!
                const FVector Nrm = Hit.ImpactNormal.GetSafeNormal();
                const FVector T1 = FVector::CrossProduct(Nrm, FMath::Abs(Nrm.X) < 0.9f ? FVector::ForwardVector : FVector::RightVector).GetSafeNormal();
                const FVector T2 = FVector::CrossProduct(Nrm, T1).GetSafeNormal();
                const bool bFlatMeadow = (Nrm.Z > 0.82f);
                const float PatchSpread = bFlatMeadow ? ((g < 3) ? 55.0f : 85.0f) : 18.0f;
                const int32 TuftsInPatch = bFlatMeadow ? ((g < 4) ? 5 : 4) : 1;

                for (int32 t = 0; t < TuftsInPatch; ++t)
                {
                    uint32 th = h ^ static_cast<uint32>((t + 1) * 747796405u + 2891336453u);
                    th = ((th >> ((th >> 28u) + 4u)) ^ th) * 277803737u;
                    th ^= th >> 22u;

                    const float Ang = (static_cast<float>(th & 0xFFu) / 255.0f) * 2.0f * PI;
                    const float Rad = (t == 0) ? 0.0f : (18.0f + (static_cast<float>((th >> 8) & 0xFFu) / 255.0f) * PatchSpread);
                    const FVector Offset = (T1 * FMath::Cos(Ang) + T2 * FMath::Sin(Ang)) * Rad;
                    const FVector TuftPos = Hit.Location + Offset;

                    const uint8 VarIdx = static_cast<uint8>((th >> 16) & 3u);
                    const float R01 = static_cast<float>((th >> 18) & 0x3Fu) / 63.0f;
                    const float Scale = (VarIdx == 0 || VarIdx == 2) ? (1.60f + R01 * 1.00f) : (1.00f + R01 * 0.75f);
                    const float TuftRadiusCm = (VarIdx == 0 || VarIdx == 2) ? (18.0f * Scale) : (26.0f * Scale);

                    // Strict multi-segment clearance against main road curves AND side roads so NO blade ever touches asphalt!
                    if (IsTooCloseToAnyRoad(TuftPos, i, 55.0f + TuftRadiusCm)) continue;

                    const float Yaw = static_cast<float>((th >> 24) & 0x3Fu) * (360.0f / 64.0f);
                    UpsertGrassInstance(VarIdx, CurrentRoute.Stations[i].DistanceM, TuftPos, Nrm, Scale, Yaw);
                }
            }
        }
        if (bCompletedAll && bAnyHit)
        {
            StationGrassSeeded[i] = 1;
        }
    };

    // Seed right ahead of the rider FIRST (CenterIdx .. GEnd), then slightly behind!
    for (int32 i = CenterIdx; i <= GEnd && TracesUsed < MaxTraces; ++i) SeedStationGrass(i);
    for (int32 i = CenterIdx - 1; i >= GStart && TracesUsed < MaxTraces; --i) SeedStationGrass(i);

    // 2. Smooth in-place ground verifier: re-snap 16 active grass tufts per tick if Cesium refines a tile underneath!
    int32 TotalSlots = 0;
    for (int32 v = 0; v < 4; ++v) TotalSlots += GrassSlots[v].Num();
    if (TotalSlots > 0)
    {
        const int32 Checks = FMath::Min(TotalSlots, 16);
        for (int32 k = 0; k < Checks; ++k)
        {
            int32 GIdx = (GrassVerifyCursor + k) % TotalSlots;
            uint8 v = 0;
            while (v < 3 && GIdx >= GrassSlots[v].Num())
            {
                GIdx -= GrassSlots[v].Num();
                ++v;
            }
            if (GIdx >= GrassSlots[v].Num()) continue;
            FRoadsideGrassSlot& Slot = GrassSlots[v][GIdx];
            if (!Slot.bActive) continue;
            if (Slot.StationDistM < RiderDistM - 12.0 || Slot.StationDistM > RiderDistM + 68.0) continue;

            FHitResult Hit;
            const FVector Start(Slot.WorldPos.X, Slot.WorldPos.Y, Slot.WorldPos.Z + 4000.0);
            const FVector End(Slot.WorldPos.X, Slot.WorldPos.Y, Slot.WorldPos.Z - 4000.0);
            if (World->LineTraceSingleByChannel(Hit, Start, End, ECC_Visibility, QueryParams) &&
                Hit.GetActor() && Hit.GetActor()->IsA(ACesium3DTileset::StaticClass()) &&
                FMath::Abs(Hit.Location.Z - Slot.WorldPos.Z) > 4.0)
            {
                Slot.WorldPos = Hit.Location;
                if (Comps[v])
                {
                    const FTransform Xform = BuildSlopeAlignedTransform(Hit.Location, Hit.ImpactNormal, Slot.YawDeg, Slot.Scale, MinZs[v], 4.5f, PivotOffsets[v]);
                    Comps[v]->UpdateInstanceTransform(Slot.InstanceIdx, Xform, false, false, true);
                    bDirty[v] = true;
                }
            }
        }
        GrassVerifyCursor = (GrassVerifyCursor + Checks) % TotalSlots;
    }

    for (int32 v = 0; v < 4; ++v)
    {
        if (bDirty[v] && Comps[v]) Comps[v]->MarkRenderStateDirty();
    }
}

void AAlpenRideRoadBuilderActor::ReverifyNearFoliage()
{
    UWorld* World = GetWorld();
    const int32 Count = PlacedNearFoliage.Num();
    if (!World || Count == 0) return;

    const FVector RefPos = bHasRiderPos ? LastRiderWorldPos : FVector::ZeroVector;
    constexpr double MaxCheckRadSq = 12000.0 * 12000.0; // Re-glue bushes/shrubs/ferns/rocks within 120m of rider!

    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideFoliageReverify), true, this);
    QueryParams.bReturnPhysicalMaterial = false;

    TSet<UInstancedStaticMeshComponent*> DirtyComps;
    const int32 MaxScan = FMath::Min(Count, 400);
    constexpr int32 MaxTraces = 16;
    int32 TracesUsed = 0;
    for (int32 k = 0; k < MaxScan && TracesUsed < MaxTraces; ++k)
    {
        const int32 Idx = NearFoliageVerifyCursor;
        NearFoliageVerifyCursor = (NearFoliageVerifyCursor + 1) % Count;
        FGroundedFoliageRef& Ref = PlacedNearFoliage[Idx];
        if (!Ref.Comp || Ref.InstanceIdx < 0) continue;

        const double Dx = Ref.WorldXY.X - RefPos.X;
        const double Dy = Ref.WorldXY.Y - RefPos.Y;
        if (Dx * Dx + Dy * Dy > MaxCheckRadSq) continue;

        ++TracesUsed;
        FHitResult Hit;
        const FVector Start(Ref.WorldXY.X, Ref.WorldXY.Y, Ref.CurrentZ + 5000.0);
        const FVector End(Ref.WorldXY.X, Ref.WorldXY.Y, Ref.CurrentZ - 5000.0);
        if (World->LineTraceSingleByChannel(Hit, Start, End, ECC_Visibility, QueryParams) &&
            Hit.GetActor() && Hit.GetActor()->IsA(ACesium3DTileset::StaticClass()) &&
            FMath::Abs(Hit.Location.Z - Ref.CurrentZ) > 5.0)
        {
            Ref.CurrentZ = Hit.Location.Z;
            const float Nz = FMath::Clamp(Hit.ImpactNormal.Z, 0.50f, 1.0f);
            const float SlopeSink = 28.0f * Ref.Scale * FMath::Sqrt(FMath::Max(0.0f, 1.0f - Nz * Nz)) / Nz;
            const FVector UpVec = FMath::Lerp(FVector::UpVector, Hit.ImpactNormal, Ref.NormalBlend).GetSafeNormal();
            const FQuat AlignQ = FQuat::FindBetweenNormals(FVector::UpVector, UpVec);
            const FQuat YawQ(FVector::UpVector, FMath::DegreesToRadians(Ref.YawDeg));
            const FQuat Rot = AlignQ * YawQ;
            const FVector PivotOff = GetComponentPivotOffsetLocal(Ref.Comp);
            const FVector TargetGroundPos = Hit.Location - FVector(0.0, 0.0, (FMath::Max(0.0f, Ref.MeshMinZ) * Ref.Scale) + Ref.SinkCm + SlopeSink);
            const FVector Pos = TargetGroundPos - Rot.RotateVector(PivotOff * Ref.Scale);
            Ref.Comp->UpdateInstanceTransform(Ref.InstanceIdx, FTransform(Rot, Pos, FVector(Ref.Scale)), false, false, true);
            DirtyComps.Add(Ref.Comp);
        }
    }

    for (UInstancedStaticMeshComponent* C : DirtyComps)
    {
        if (C) C->MarkRenderStateDirty();
    }
}

void AAlpenRideRoadBuilderActor::ReverifyNearTrees()
{
    UWorld* World = GetWorld();
    const int32 Count = PlacedTrees.Num();
    if (!World || Count == 0) return;

    const FVector RefPos = bHasRiderPos ? LastRiderWorldPos : FVector::ZeroVector;
    constexpr double UrgentRadSq = 36000.0 * 36000.0; // Re-snap every tree entering high-LOD 360m ring immediately!
    constexpr double RefineRadSq = 58000.0 * 58000.0; // Continuously refine hillside trees out to 580m!

    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideTreeReverify), true, this);
    QueryParams.bReturnPhysicalMaterial = false;

    TSet<UInstancedStaticMeshComponent*> DirtyComps;
    auto VerifyTreeRef = [&](FGroundedFoliageRef& Ref, bool bMarkVerified)
    {
        if (!Ref.Comp || Ref.InstanceIdx < 0) return;
        FHitResult Hit;
        const FVector Start(Ref.WorldXY.X, Ref.WorldXY.Y, Ref.CurrentZ + 12000.0);
        const FVector End(Ref.WorldXY.X, Ref.WorldXY.Y, Ref.CurrentZ - 12000.0);
        if (!World->LineTraceSingleByChannel(Hit, Start, End, ECC_Visibility, QueryParams) ||
            !Hit.GetActor() || !Hit.GetActor()->IsA(ACesium3DTileset::StaticClass()))
        {
            return;
        }

        if (bMarkVerified && GrassSettleTimerSec <= 0.0f)
        {
            Ref.bNearVerified = true;
        }

        if (FMath::Abs(Hit.Location.Z - Ref.CurrentZ) > 5.0 ||
            FMath::Abs(Hit.ImpactNormal.Z - Ref.CurrentNormalZ) > 0.04f)
        {
            Ref.CurrentZ = Hit.Location.Z;
            Ref.CurrentNormalZ = Hit.ImpactNormal.Z;
            const FTransform Xform = ComputeGroundedTreeTransform(
                Hit.Location, Hit.ImpactNormal, Ref.YawDeg, Ref.Scale, Ref.MeshMinZ, Ref.bIsBroadleaf,
                GetComponentPivotOffsetLocal(Ref.Comp));
            Ref.Comp->UpdateInstanceTransform(Ref.InstanceIdx, Xform, false, false, true);
            DirtyComps.Add(Ref.Comp);
        }
    };

    // Pass 1: Urgent re-grounding of any unverified tree that was initially placed on coarse distant Cesium LOD!
    const int32 UrgentScan = FMath::Min(Count, 1200);
    int32 UrgentTraces = 0;
    for (int32 k = 0; k < UrgentScan && UrgentTraces < 28; ++k)
    {
        const int32 Idx = TreeNearScanCursor;
        TreeNearScanCursor = (TreeNearScanCursor + 1) % Count;
        FGroundedFoliageRef& Ref = PlacedTrees[Idx];
        if (Ref.bNearVerified) continue;
        const double Dx = Ref.WorldXY.X - RefPos.X;
        const double Dy = Ref.WorldXY.Y - RefPos.Y;
        if (Dx * Dx + Dy * Dy > UrgentRadSq) continue;
        ++UrgentTraces;
        VerifyTreeRef(Ref, true);
    }

    // Pass 2: Continuous lightweight refinement of all hillside trees within 580m as Cesium refines LOD tiles!
    const int32 RefineScan = FMath::Min(Count, 800);
    int32 RefineTraces = 0;
    for (int32 k = 0; k < RefineScan && RefineTraces < 24; ++k)
    {
        const int32 Idx = TreeVerifyCursor;
        TreeVerifyCursor = (TreeVerifyCursor + 1) % Count;
        FGroundedFoliageRef& Ref = PlacedTrees[Idx];
        const double Dx = Ref.WorldXY.X - RefPos.X;
        const double Dy = Ref.WorldXY.Y - RefPos.Y;
        if (Dx * Dx + Dy * Dy > RefineRadSq) continue;
        ++RefineTraces;
        VerifyTreeRef(Ref, Dx * Dx + Dy * Dy <= UrgentRadSq);
    }

    for (UInstancedStaticMeshComponent* C : DirtyComps)
    {
        if (C) C->MarkRenderStateDirty();
    }
}

void AAlpenRideRoadBuilderActor::FetchUe5ForestChunk(const FString& RouteId, double CenterDistM)
{
    if (RouteId.IsEmpty() || bForestFetchInFlight) return;
    bForestFetchInFlight = true;
    LastForestFetchDistM = CenterDistM;

    const FString Url = FString::Printf(TEXT("http://127.0.0.1:3001/api/routes/%s/ue5-forest?distM=%.1f"), *RouteId, CenterDistM);
    TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Req = FHttpModule::Get().CreateRequest();
    Req->SetURL(Url);
    Req->SetVerb(TEXT("GET"));
    Req->OnProcessRequestComplete().BindWeakLambda(this, [this, RouteId, CenterDistM](FHttpRequestPtr, FHttpResponsePtr Res, bool bOk)
    {
        bForestFetchInFlight = false;
        if (!bOk || !Res.IsValid() || Res->GetResponseCode() != 200)
        {
            UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] Failed to fetch /ue5-forest for %s at %.0fm"), *RouteId, CenterDistM);
            return;
        }
        if (CurrentRoute.RouteId != RouteId) return;

        TSharedPtr<FJsonObject> Root;
        TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Res->GetContentAsString());
        if (!FJsonSerializer::Deserialize(Reader, Root) || !Root.IsValid()) return;

        ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(GetWorld());
        const TArray<TSharedPtr<FJsonValue>>* TreesArr = nullptr;
        int32 Added = 0;
        if (Root->TryGetArrayField(TEXT("trees"), TreesArr) && TreesArr)
        {
            PendingItems.Reserve(PendingItems.Num() + TreesArr->Num());
            for (const TSharedPtr<FJsonValue>& Val : *TreesArr)
            {
                const TSharedPtr<FJsonObject> Obj = Val->AsObject();
                if (!Obj.IsValid()) continue;
                const double Lat = Obj->GetNumberField(TEXT("lat"));
                const double Lon = Obj->GetNumberField(TEXT("lon"));
                // Deduplicate on a ~2m lat/lon cell key so overlapping forest windows NEVER double-spawn a tree!
                const int64 KLat = FMath::RoundToInt64(Lat * 50000.0);
                const int64 KLon = FMath::RoundToInt64(Lon * 50000.0);
                const int64 Key = (KLat << 32) ^ (KLon & 0xFFFFFFFFLL);
                if (SeenTreeCells.Contains(Key)) continue;
                SeenTreeCells.Add(Key);

                FPendingFoliageItem Item;
                Item.Lat = Lat;
                Item.Lon = Lon;
                Item.Ele = Obj->GetNumberField(TEXT("ele"));
                const int32 Sp = static_cast<int32>(Obj->GetNumberField(TEXT("sp")));
                const int32 Var = ((Added + PendingItems.Num()) & 1);
                Item.Kind = (Sp == 0) ? (0 + Var) : ((Sp == 1) ? (2 + Var) : (4 + Var));
                Item.Scale = static_cast<float>(Obj->GetNumberField(TEXT("s")));
                Item.YawDeg = static_cast<float>(Obj->GetNumberField(TEXT("yaw")));
                Item.bIsTree = true;
                Item.CachedUnrealPos = Georef
                    ? Georef->TransformLongitudeLatitudeHeightPositionToUnreal(FVector(Item.Lon, Item.Lat, Item.Ele + SwissGeoidUndulationM))
                    : Wgs84ToUnrealCm(Item.Lat, Item.Lon, Item.Ele, CurrentRoute.OriginLat, CurrentRoute.OriginLon, CurrentRoute.OriginElevationM);
                PendingItems.Add(Item);
                ++Added;
            }
        }
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Streamed +%d dense Swiss forest trees around %.1f km (pending=%d)!"),
            Added, CenterDistM * 0.001, PendingItems.Num());
    });
    Req->ProcessRequest();
}

void AAlpenRideRoadBuilderActor::FetchUe5SceneData(const FString& RouteId)
{
    if (RouteId.IsEmpty()) return;

    const FString Url = FString::Printf(TEXT("http://127.0.0.1:3001/api/routes/%s/ue5-scene"), *RouteId);
    TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Req = FHttpModule::Get().CreateRequest();
    Req->SetURL(Url);
    Req->SetVerb(TEXT("GET"));
    Req->OnProcessRequestComplete().BindWeakLambda(this, [this, RouteId](FHttpRequestPtr, FHttpResponsePtr Res, bool bOk)
    {
        if (!bOk || !Res.IsValid() || Res->GetResponseCode() != 200)
        {
            UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] Failed to fetch /ue5-scene for %s"), *RouteId);
            return;
        }
        if (CurrentRoute.RouteId != RouteId) return;

        TSharedPtr<FJsonObject> Root;
        TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Res->GetContentAsString());
        if (!FJsonSerializer::Deserialize(Reader, Root) || !Root.IsValid()) return;

        // Preserve any dense forest trees already streamed by FetchUe5ForestChunk()!
        PendingItems.RemoveAll([](const FPendingFoliageItem& It) { return !It.bIsTree; });
        PendingSideRoads.Reset();

        const TArray<TSharedPtr<FJsonValue>>* FolArr = nullptr;
        if (Root->TryGetArrayField(TEXT("foliage"), FolArr) && FolArr)
        {
            for (const TSharedPtr<FJsonValue>& Val : *FolArr)
            {
                const TSharedPtr<FJsonObject> Obj = Val->AsObject();
                if (!Obj.IsValid()) continue;
                const int32 Kind = static_cast<int32>(Obj->GetNumberField(TEXT("k")));
                // Skip grass items (handled exclusively by smooth ring-buffer meadow!)
                if (Kind == 3 || Kind == 5) continue;
                FPendingFoliageItem Item;
                Item.Lat = Obj->GetNumberField(TEXT("lat"));
                Item.Lon = Obj->GetNumberField(TEXT("lon"));
                Item.Ele = Obj->GetNumberField(TEXT("ele"));
                Item.Kind = Kind;
                Item.Scale = static_cast<float>(Obj->GetNumberField(TEXT("s")));
                Item.YawDeg = static_cast<float>(Obj->GetNumberField(TEXT("yaw")));
                Item.bIsTree = false;
                PendingItems.Add(Item);
            }
        }

        const TArray<TSharedPtr<FJsonValue>>* SideArr = nullptr;
        if (Root->TryGetArrayField(TEXT("sideRoads"), SideArr) && SideArr)
        {
            for (const TSharedPtr<FJsonValue>& Val : *SideArr)
            {
                const TSharedPtr<FJsonObject> Obj = Val->AsObject();
                if (!Obj.IsValid()) continue;
                FPendingSideRoad SR;
                SR.WidthM = static_cast<float>(Obj->GetNumberField(TEXT("w")));
                const TArray<TSharedPtr<FJsonValue>>* PtsArr = nullptr;
                if (Obj->TryGetArrayField(TEXT("pts"), PtsArr) && PtsArr)
                {
                    for (const TSharedPtr<FJsonValue>& PVal : *PtsArr)
                    {
                        const TArray<TSharedPtr<FJsonValue>>* Coords = nullptr;
                        if (PVal->TryGetArray(Coords) && Coords && Coords->Num() >= 3)
                        {
                            SR.Wgs84LonLatEle.Add(FVector(
                                (*Coords)[1]->AsNumber(),
                                (*Coords)[0]->AsNumber(),
                                (*Coords)[2]->AsNumber()));
                        }
                    }
                }
                if (SR.Wgs84LonLatEle.Num() >= 2)
                {
                    PendingSideRoads.Add(MoveTemp(SR));
                }
            }
        }

        const TArray<TSharedPtr<FJsonValue>>* WaterArr = nullptr;
        PendingWaterPolys.Reset();
        if (Root->TryGetArrayField(TEXT("waterPolygons"), WaterArr) && WaterArr)
        {
            for (const TSharedPtr<FJsonValue>& Val : *WaterArr)
            {
                const TSharedPtr<FJsonObject> Obj = Val->AsObject();
                if (!Obj.IsValid()) continue;
                FPendingWaterPoly WP;
                Obj->TryGetStringField(TEXT("kind"), WP.Kind);
                const TArray<TSharedPtr<FJsonValue>>* RingArr = nullptr;
                if (Obj->TryGetArrayField(TEXT("ring"), RingArr) && RingArr)
                {
                    for (const TSharedPtr<FJsonValue>& PVal : *RingArr)
                    {
                        const TArray<TSharedPtr<FJsonValue>>* Coords = nullptr;
                        if (PVal->TryGetArray(Coords) && Coords && Coords->Num() >= 3)
                        {
                            WP.Wgs84LonLatEle.Add(FVector(
                                (*Coords)[1]->AsNumber(),
                                (*Coords)[0]->AsNumber(),
                                (*Coords)[2]->AsNumber()));
                        }
                    }
                }
                if (WP.Wgs84LonLatEle.Num() >= 3)
                {
                    PendingWaterPolys.Add(MoveTemp(WP));
                }
            }
        }

        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Loaded /ue5-scene for '%s': %d botanical items, %d side roads, %d 3D water bodies!"),
            *RouteId, PendingItems.Num(), PendingSideRoads.Num(), PendingWaterPolys.Num());

        // Pre-compute Unreal world positions ONCE on load so Tick() never runs redundant georeference transforms!
        if (ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(GetWorld()))
        {
            for (FPendingFoliageItem& Item : PendingItems)
            {
                if (!Item.bIsTree)
                {
                    Item.CachedUnrealPos = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                        FVector(Item.Lon, Item.Lat, Item.Ele + SwissGeoidUndulationM));
                }
            }
            for (FPendingSideRoad& SR : PendingSideRoads)
            {
                SR.CachedUnrealPts.Reserve(SR.Wgs84LonLatEle.Num());
                for (const FVector& LLH : SR.Wgs84LonLatEle)
                {
                    SR.CachedUnrealPts.Add(Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                        FVector(LLH.X, LLH.Y, LLH.Z + SwissGeoidUndulationM)));
                }
                if (SR.CachedUnrealPts.Num() > 0)
                {
                    SR.CachedMidUnreal = SR.CachedUnrealPts[SR.CachedUnrealPts.Num() / 2];
                }
            }
            for (FPendingWaterPoly& WP : PendingWaterPolys)
            {
                WP.CachedUnrealRing.Reserve(WP.Wgs84LonLatEle.Num());
                FVector Sum = FVector::ZeroVector;
                for (const FVector& LLH : WP.Wgs84LonLatEle)
                {
                    const FVector P = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                        FVector(LLH.X, LLH.Y, LLH.Z + SwissGeoidUndulationM));
                    WP.CachedUnrealRing.Add(P);
                    Sum += P;
                }
                if (WP.CachedUnrealRing.Num() > 0)
                {
                    WP.CachedCenter = Sum / static_cast<double>(WP.CachedUnrealRing.Num());
                }
            }
        }
        FoliageScanCursor = 0;
        SideRoadSettlePasses = 0;
        LastSideRoadBuildPos = FVector(1e9, 1e9, 0.0);
        WaterSettlePasses = 0;
        LastWaterBuildPos = FVector(1e9, 1e9, 0.0);

        BuildSideRoadsGeometry();
        BuildWaterGeometry();
        StreamGroundedFoliageNearRider();
    });
    Req->ProcessRequest();
}

void AAlpenRideRoadBuilderActor::BuildSideRoadsGeometry()
{
    UWorld* World = GetWorld();
    ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(World);
    if (!World || !Georef || PendingSideRoads.Num() == 0)
    {
        SideRoadsMesh->ClearAllMeshSections();
        LastSideRoadVertCount = 0;
        return;
    }

    const FVector RefPos = bHasRiderPos ? LastRiderWorldPos : FVector::ZeroVector;
    const bool bMovedFar = FVector::DistSquared2D(RefPos, LastSideRoadBuildPos) > 7500.0 * 7500.0;
    if (bMovedFar)
    {
        SideRoadSettlePasses = 0;
        LastSideRoadBuildPos = RefPos;
    }
    else if (SideRoadSettlePasses >= 2)
    {
        return; // Already grounded for this area — 0 raycasts, 0.00ms game-thread overhead!
    }
    ++SideRoadSettlePasses;

    constexpr double MaxRadiusSq = 32000.0 * 32000.0; // Ground surrounding roads within 320m of rider on swissALTI3D

    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideSideRoadGround), true, this);
    QueryParams.bReturnPhysicalMaterial = false;

    int32 TraceBudget = 96; // Strictly cap raycasts per build (<0.5ms) to prevent any frame hitch!
    auto GroundPoint = [&](const FVector& ApproxPt, FVector& OutPt) -> bool
    {
        if (TraceBudget <= 0) return false;
        --TraceBudget;
        FHitResult Hit;
        const FVector Start(ApproxPt.X, ApproxPt.Y, ApproxPt.Z + 25000.0);
        const FVector End(ApproxPt.X, ApproxPt.Y, ApproxPt.Z - 25000.0);
        if (!World->LineTraceSingleByChannel(Hit, Start, End, ECC_Visibility, QueryParams))
        {
            return false;
        }
        OutPt = FVector(ApproxPt.X, ApproxPt.Y, Hit.Location.Z + 12.0); // Sit slightly below main route (+34cm) so junctions blend cleanly
        return true;
    };

    TArray<FVector> Verts;
    TArray<int32> Tris;
    TArray<FVector> Normals;
    TArray<FVector2D> UVs;

    for (const FPendingSideRoad& SR : PendingSideRoads)
    {
        if (TraceBudget <= 0) break;
        const int32 M = SR.CachedUnrealPts.Num();
        if (M < 2) continue;

        const double MDx = SR.CachedMidUnreal.X - RefPos.X;
        const double MDy = SR.CachedMidUnreal.Y - RefPos.Y;
        if (MDx * MDx + MDy * MDy > MaxRadiusSq) continue;

        const float HalfW = FMath::Max(160.0f, SR.WidthM * 48.0f);
        float DistAcc = 0.0f;

        for (int32 i = 0; i < M - 1 && TraceBudget > 0; ++i)
        {
            const FVector A = SR.CachedUnrealPts[i];
            const FVector B = SR.CachedUnrealPts[i + 1];
            const float Span2D = FVector::Dist2D(A, B);
            if (Span2D < 60.0f) continue;

            const int32 SubSteps = FMath::Clamp(FMath::CeilToInt(Span2D / 2400.0f), 1, 8);
            FVector PrevG = FVector::ZeroVector;
            bool bHasPrev = false;

            for (int32 s = 0; s <= SubSteps; ++s)
            {
                const float Alpha = static_cast<float>(s) / static_cast<float>(SubSteps);
                const FVector SampleApprox = FMath::Lerp(A, B, Alpha);
                FVector CurG;
                if (!GroundPoint(SampleApprox, CurG))
                {
                    bHasPrev = false;
                    continue;
                }

                if (bHasPrev)
                {
                    const FVector Fwd = FVector(CurG.X - PrevG.X, CurG.Y - PrevG.Y, 0.0f);
                    const float SegLen = Fwd.Size();
                    const float Slope = FMath::Abs(CurG.Z - PrevG.Z) / FMath::Max(SegLen, 1.0f);

                    // Reject impossible ski-jump / cliff-wall ramps (>24% longitudinal grade) so no side road ever flies into the sky!
                    if (SegLen >= 50.0f && Slope <= 0.24f)
                    {
                        const FVector Right = FVector::CrossProduct(FVector::UpVector, Fwd / SegLen).GetSafeNormal();
                        const int32 Base = Verts.Num();
                        Verts.Add(PrevG - Right * HalfW);
                        Verts.Add(PrevG + Right * HalfW);
                        Verts.Add(CurG - Right * HalfW);
                        Verts.Add(CurG + Right * HalfW);

                        const float V0 = DistAcc * 0.0025f;
                        DistAcc += SegLen;
                        const float V1 = DistAcc * 0.0025f;
                        UVs.Add(FVector2D(0.0f, V0));
                        UVs.Add(FVector2D(1.0f, V0));
                        UVs.Add(FVector2D(0.0f, V1));
                        UVs.Add(FVector2D(1.0f, V1));

                        AddQuadUpward(Tris, Verts, Base + 0, Base + 2, Base + 1, Base + 3);
                    }
                }

                PrevG = CurG;
                bHasPrev = true;
            }
        }
    }

    if (Verts.Num() == LastSideRoadVertCount && !bMovedFar)
    {
        return; // Unchanged — skip redundant ProcMesh rebuild
    }

    LastSideRoadVertCount = Verts.Num();
    SideRoadsMesh->ClearAllMeshSections();

    if (Verts.Num() > 0)
    {
        ComputeSmoothNormals(Verts, Tris, Normals);
        SideRoadsMesh->CreateMeshSection_LinearColor(
            0, Verts, Tris, Normals, UVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
        if (AsphaltMaterial) SideRoadsMesh->SetMaterial(0, AsphaltMaterial);
    }
}

void AAlpenRideRoadBuilderActor::BuildWaterGeometry()
{
    UWorld* World = GetWorld();
    if (!World || !WaterMesh || PendingWaterPolys.Num() == 0)
    {
        if (WaterMesh) WaterMesh->ClearAllMeshSections();
        return;
    }

    const FVector RefPos = bHasRiderPos ? LastRiderWorldPos : FVector::ZeroVector;
    const bool bMovedFar = FVector::DistSquared2D(RefPos, LastWaterBuildPos) > 15000.0 * 15000.0;
    if (bMovedFar)
    {
        WaterSettlePasses = 0;
        LastWaterBuildPos = RefPos;
    }
    else if (WaterSettlePasses >= 2)
    {
        return;
    }
    ++WaterSettlePasses;

    constexpr double MaxWaterRadSq = 120000.0 * 120000.0; // Build reflective Swiss lakes & rivers within 1.2 km!
    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideWaterGround), true, this);
    QueryParams.bReturnPhysicalMaterial = false;

    TArray<FVector> Verts;
    TArray<int32> Tris;
    TArray<FVector> Normals;
    TArray<FVector2D> UVs;

    auto Cross2D = [](const FVector2D& A, const FVector2D& B, const FVector2D& C) -> double
    {
        return (B.X - A.X) * (C.Y - A.Y) - (B.Y - A.Y) * (C.X - A.X);
    };
    auto PtInTri2D = [&](const FVector2D& P, const FVector2D& A, const FVector2D& B, const FVector2D& C) -> bool
    {
        const double C1 = Cross2D(A, B, P);
        const double C2 = Cross2D(B, C, P);
        const double C3 = Cross2D(C, A, P);
        const bool HasNeg = (C1 < 0.0) || (C2 < 0.0) || (C3 < 0.0);
        const bool HasPos = (C1 > 0.0) || (C2 > 0.0) || (C3 > 0.0);
        return !(HasNeg && HasPos);
    };

    for (const FPendingWaterPoly& WP : PendingWaterPolys)
    {
        const int32 M = WP.CachedUnrealRing.Num();
        if (M < 3) continue;
        const double Dx = WP.CachedCenter.X - RefPos.X;
        const double Dy = WP.CachedCenter.Y - RefPos.Y;
        if (Dx * Dx + Dy * Dy > MaxWaterRadSq) continue;

        // Sample terrain Z at polygon centroid + up to 6 boundary vertices -> take median/low shoreline Z + 28cm!
        TArray<double> ZSamples;
        auto SamplePt = [&](const FVector& P)
        {
            FHitResult Hit;
            if (World->LineTraceSingleByChannel(Hit, P + FVector(0, 0, 25000.0), P - FVector(0, 0, 25000.0), ECC_Visibility, QueryParams) &&
                Hit.GetActor() && Hit.GetActor()->IsA(ACesium3DTileset::StaticClass()))
            {
                ZSamples.Add(Hit.Location.Z);
            }
        };
        SamplePt(WP.CachedCenter);
        const int32 Step = FMath::Max(1, M / 6);
        for (int32 i = 0; i < M; i += Step) SamplePt(WP.CachedUnrealRing[i]);
        if (ZSamples.Num() == 0) continue;
        ZSamples.Sort();
        // Use 30th-percentile height + 32cm so reflective water fills the lake basin cleanly without climbing banks!
        const double WaterZ = ZSamples[FMath::Clamp(ZSamples.Num() / 3, 0, ZSamples.Num() - 1)] + 32.0;

        // Deduplicate closing vertex and build 2D ear-clipping polygon
        TArray<FVector2D> Poly2D;
        Poly2D.Reserve(M);
        for (int32 i = 0; i < M; ++i)
        {
            const FVector2D P2(WP.CachedUnrealRing[i].X, WP.CachedUnrealRing[i].Y);
            if (Poly2D.Num() > 0 && FVector2D::DistSquared(Poly2D.Last(), P2) < 400.0) continue;
            Poly2D.Add(P2);
        }
        if (Poly2D.Num() > 2 && FVector2D::DistSquared(Poly2D[0], Poly2D.Last()) < 400.0) Poly2D.Pop();
        const int32 PCount = Poly2D.Num();
        if (PCount < 3) continue;

        // Compute signed area so we orient CCW in 2D
        double Area2 = 0.0;
        for (int32 i = 0; i < PCount; ++i)
        {
            const FVector2D& A = Poly2D[i];
            const FVector2D& B = Poly2D[(i + 1) % PCount];
            Area2 += (A.X * B.Y - B.X * A.Y);
        }
        if (FMath::Abs(Area2) < 1000.0) continue;
        if (Area2 < 0.0) Algo::Reverse(Poly2D);

        const int32 BaseV = Verts.Num();
        for (int32 i = 0; i < PCount; ++i)
        {
            Verts.Add(FVector(Poly2D[i].X, Poly2D[i].Y, WaterZ));
            Normals.Add(FVector::UpVector);
            UVs.Add(FVector2D(Poly2D[i].X * 0.0005f, Poly2D[i].Y * 0.0005f));
        }

        TArray<int32> Rem;
        Rem.SetNumUninitialized(PCount);
        for (int32 i = 0; i < PCount; ++i) Rem[i] = i;

        int32 Guard = PCount * PCount;
        while (Rem.Num() > 3 && Guard-- > 0)
        {
            bool bClipped = false;
            const int32 RNum = Rem.Num();
            for (int32 i = 0; i < RNum; ++i)
            {
                const int32 IA = Rem[(i + RNum - 1) % RNum];
                const int32 IB = Rem[i];
                const int32 IC = Rem[(i + 1) % RNum];
                if (Cross2D(Poly2D[IA], Poly2D[IB], Poly2D[IC]) <= 1e-4) continue;

                bool bInside = false;
                for (int32 j = 0; j < RNum; ++j)
                {
                    const int32 IJ = Rem[j];
                    if (IJ == IA || IJ == IB || IJ == IC) continue;
                    if (PtInTri2D(Poly2D[IJ], Poly2D[IA], Poly2D[IB], Poly2D[IC]))
                    {
                        bInside = true;
                        break;
                    }
                }
                if (!bInside)
                {
                    AddUpwardTri(Tris, Verts, BaseV + IA, BaseV + IB, BaseV + IC);
                    Rem.RemoveAt(i);
                    bClipped = true;
                    break;
                }
            }
            if (!bClipped) break;
        }
        if (Rem.Num() == 3)
        {
            AddUpwardTri(Tris, Verts, BaseV + Rem[0], BaseV + Rem[1], BaseV + Rem[2]);
        }
    }

    WaterMesh->ClearAllMeshSections();
    if (Verts.Num() > 0 && Tris.Num() > 0)
    {
        WaterMesh->CreateMeshSection_LinearColor(
            0, Verts, Tris, Normals, UVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
        if (WaterMaterial) WaterMesh->SetMaterial(0, WaterMaterial);
    }
}

void AAlpenRideRoadBuilderActor::Tick(float DeltaTime)
{
    Super::Tick(DeltaTime);

    if (bHasRoute)
    {
        RoadGroundAccumSec += DeltaTime;
        if (RoadGroundAccumSec >= 0.35f)
        {
            RoadGroundAccumSec = 0.0f;
            GroundRoadNearRider();
        }

        if (GrassSettleTimerSec > 0.0f)
        {
            GrassSettleTimerSec = FMath::Max(0.0f, GrassSettleTimerSec - DeltaTime);
        }

        // Keep dense forest streaming synced whenever rider advances > 650m!
        if (!bForestFetchInFlight && FMath::Abs(LastRiderDistanceM - LastForestFetchDistM) > 650.0)
        {
            FetchUe5ForestChunk(CurrentRoute.RouteId, LastRiderDistanceM);
        }

        GrassAccumSec += DeltaTime;
        if (GrassAccumSec >= 0.12f)
        {
            GrassAccumSec = 0.0f;
            StreamRollingRoadsideGrass();
            ReverifyNearFoliage();
            ReverifyNearTrees();
        }
    }

    if (PendingItems.Num() > 0)
    {
        StreamAccumSec += DeltaTime;
        if (StreamAccumSec >= 0.12f)
        {
            StreamAccumSec = 0.0f;
            StreamGroundedFoliageNearRider();
        }
    }

    if (PendingSideRoads.Num() > 0 || PendingWaterPolys.Num() > 0)
    {
        SideRoadAccumSec += DeltaTime;
        if (SideRoadAccumSec >= 1.5f)
        {
            SideRoadAccumSec = 0.0f;
            BuildSideRoadsGeometry();
            BuildWaterGeometry();
        }
    }
}

void AAlpenRideRoadBuilderActor::StreamGroundedFoliageNearRider()
{
    UWorld* World = GetWorld();
    if (!World || PendingItems.Num() == 0) return;

    const FVector RefPos = bHasRiderPos ? LastRiderWorldPos : FVector::ZeroVector;
    constexpr double MaxTreeRadiusSq = 115000.0 * 115000.0; // Stream distant hillside Nanite forests out to 1.15 km!
    constexpr double MaxFoliageRadiusSq = 8500.0 * 8500.0;  // Stream shrubs/ferns/rocks ONLY within 85m (high-LOD swissALTI3D!)

    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideFoliageGround), true, this);
    QueryParams.bReturnPhysicalMaterial = false;

    // Strictly bound BOTH raycast count AND scan count per tick (<0.28ms total CPU, ZERO frame stutters!)
    // Pass 1 prioritizes near-road forest trees (<260m) so entering a forest populates in <0.5s!
    constexpr int32 MaxTracesPerTick = 48;
    constexpr int32 MaxScanPerTick = 4800;
    constexpr double NearPriorityRadSq = 26000.0 * 26000.0;
    int32 TracesUsed = 0;
    int32 PlacedThisBatch = 0;

    // Batch transforms + tracking refs per tree ISM so AddInstances() updates each Nanite/VSM buffer ONCE and tracks exact indices for LOD re-grounding!
    struct FTreeBatchEntry
    {
        FTransform Xform;
        FGroundedFoliageRef Ref;
    };
    TMap<UInstancedStaticMeshComponent*, TArray<FTreeBatchEntry>> PendingTreeBatches;
    const int32 RiderCenterIdx = FindStationIndexNearDist(LastRiderDistanceM);

    const int32 Total = PendingItems.Num();
    if (FoliageScanCursor >= Total) FoliageScanCursor = 0;

    auto ProcessItem = [&](FPendingFoliageItem& Item, double MaxDistOverrideSq) -> bool
    {
        if (Item.bPlaced || TracesUsed >= MaxTracesPerTick) return false;
        // Grass is rendered exclusively by the smooth ring-buffer meadow in StreamRollingRoadsideGrass()!
        if (!Item.bIsTree && (Item.Kind == 3 || Item.Kind == 5))
        {
            Item.bPlaced = true;
            return false;
        }
        if (!Item.bIsTree && GrassSettleTimerSec > 0.0f) return false;

        const FVector& ApproxPos = Item.CachedUnrealPos;
        const double Dx = ApproxPos.X - RefPos.X;
        const double Dy = ApproxPos.Y - RefPos.Y;
        const double DistSq = Dx * Dx + Dy * Dy;
        const double MaxRadSq = FMath::Min(Item.bIsTree ? MaxTreeRadiusSq : MaxFoliageRadiusSq, MaxDistOverrideSq);
        if (DistSq > MaxRadSq) return false;

        ++TracesUsed;
        FHitResult Hit;
        const FVector Start = ApproxPos + FVector(0.0, 0.0, 35000.0);
        const FVector End = ApproxPos - FVector(0.0, 0.0, 35000.0);
        if (!World->LineTraceSingleByChannel(Hit, Start, End, ECC_Visibility, QueryParams) ||
            !Hit.GetActor() || !Hit.GetActor()->IsA(ACesium3DTileset::StaticClass()))
        {
            return false;
        }

        // Keep trees & shrubs strictly off the carriageway & junctions!
        if (DistSq < 42000.0 * 42000.0)
        {
            const float RoadClearanceCm = Item.bIsTree ? 230.0f : 120.0f;
            if (IsTooCloseToAnyRoad(Hit.Location, RiderCenterIdx, RoadClearanceCm))
            {
                Item.bPlaced = true;
                return false;
            }
        }

        UInstancedStaticMeshComponent* Target = nullptr;
        float SinkCm = 28.0f;
        float NormalBlend = 0.0f;
        bool bIsBroadleaf = false;
        if (Item.bIsTree)
        {
            if (Hit.ImpactNormal.Z < 0.55f)
            {
                Item.bPlaced = true;
                return false;
            }
            switch (Item.Kind)
            {
                case 0: Target = FirTreesA; break;
                case 1: Target = FirTreesB; break;
                case 2: Target = PineTreesA; break;
                case 3: Target = PineTreesB; break;
                case 4: Target = BroadleafTreesA; bIsBroadleaf = true; break;
                default: Target = BroadleafTreesB; bIsBroadleaf = true; break;
            }
        }
        else
        {
            if (Hit.ImpactNormal.Z < 0.62f)
            {
                Item.bPlaced = true;
                return false;
            }
            switch (Item.Kind)
            {
                case 0: Target = RoadsideShrubs; SinkCm = 18.0f; NormalBlend = 0.25f; break;
                case 1: Target = ForestFerns;    SinkCm = 8.0f;  NormalBlend = 0.55f; break;
                case 2: Target = AlpineRocks;    SinkCm = 24.0f; NormalBlend = 0.30f; break;
                default: Target = HedgeShrubs;   SinkCm = 18.0f; NormalBlend = 0.25f; break;
            }
        }

        if (Target && Target->GetStaticMesh())
        {
            const float MeshMinZ = Target->GetStaticMesh()->GetBoundingBox().Min.Z;
            const FVector PivotOff = GetComponentPivotOffsetLocal(Target);
            if (Item.bIsTree)
            {
                const FTransform Xform = ComputeGroundedTreeTransform(
                    Hit.Location, Hit.ImpactNormal, Item.YawDeg, Item.Scale, MeshMinZ, bIsBroadleaf, PivotOff);
                FTreeBatchEntry Entry;
                Entry.Xform = Xform;
                Entry.Ref.Comp = Target;
                Entry.Ref.InstanceIdx = -1;
                Entry.Ref.WorldXY = FVector(Hit.Location.X, Hit.Location.Y, 0.0);
                Entry.Ref.CurrentZ = Hit.Location.Z;
                Entry.Ref.CurrentNormalZ = Hit.ImpactNormal.Z;
                Entry.Ref.Scale = Item.Scale;
                Entry.Ref.YawDeg = Item.YawDeg;
                Entry.Ref.MeshMinZ = MeshMinZ;
                Entry.Ref.bIsTree = true;
                Entry.Ref.bIsBroadleaf = bIsBroadleaf;
                // Only mark near-verified if placed close AND Cesium has settled; distant coarse-LOD trees re-snap automatically!
                Entry.Ref.bNearVerified = (DistSq <= 22000.0 * 22000.0 && GrassSettleTimerSec <= 0.0f);
                PendingTreeBatches.FindOrAdd(Target).Add(MoveTemp(Entry));
                ++PlacedTreeCount;
            }
            else
            {
                const float Nz = FMath::Clamp(Hit.ImpactNormal.Z, 0.50f, 1.0f);
                const float SlopeSink = 28.0f * Item.Scale * FMath::Sqrt(FMath::Max(0.0f, 1.0f - Nz * Nz)) / Nz;
                const FVector UpVec = FMath::Lerp(FVector::UpVector, Hit.ImpactNormal, NormalBlend).GetSafeNormal();
                const FQuat AlignQ = FQuat::FindBetweenNormals(FVector::UpVector, UpVec);
                const FQuat YawQ(FVector::UpVector, FMath::DegreesToRadians(Item.YawDeg));
                const FQuat Rot = AlignQ * YawQ;
                const FVector TargetGroundPos = Hit.Location - FVector(0.0, 0.0, (FMath::Max(0.0f, MeshMinZ) * Item.Scale) + SinkCm + SlopeSink);
                const FVector GroundPos = TargetGroundPos - Rot.RotateVector(PivotOff * Item.Scale);
                const FTransform Xform(Rot, GroundPos, FVector(Item.Scale));

                const int32 InstIdx = Target->AddInstance(Xform, false);
                FGroundedFoliageRef Ref;
                Ref.Comp = Target;
                Ref.InstanceIdx = InstIdx;
                Ref.WorldXY = FVector(Hit.Location.X, Hit.Location.Y, 0.0);
                Ref.CurrentZ = Hit.Location.Z;
                Ref.CurrentNormalZ = Hit.ImpactNormal.Z;
                Ref.Scale = Item.Scale;
                Ref.YawDeg = Item.YawDeg;
                Ref.SinkCm = SinkCm;
                Ref.MeshMinZ = MeshMinZ;
                Ref.NormalBlend = NormalBlend;
                Ref.bIsTree = false;
                PlacedNearFoliage.Add(Ref);
                ++PlacedFoliageCount;
            }
        }

        Item.bPlaced = true;
        ++PlacedThisBatch;
        return true;
    };

    // Pass 1: Prioritize immediate roadside forests & foliage (<260m) first!
    for (int32 Checked = 0; Checked < Total && Checked < MaxScanPerTick && TracesUsed < MaxTracesPerTick; ++Checked)
    {
        const int32 Idx = (FoliageScanCursor + Checked) % Total;
        ProcessItem(PendingItems[Idx], NearPriorityRadSq);
    }

    // Pass 2: Use remaining trace budget to fill distant 260m..1150m Alpine hillside forests!
    for (int32 Checked = 0; Checked < Total && Checked < MaxScanPerTick && TracesUsed < MaxTracesPerTick; ++Checked)
    {
        const int32 Idx = FoliageScanCursor;
        FoliageScanCursor = (FoliageScanCursor + 1) % Total;
        ProcessItem(PendingItems[Idx], MaxTreeRadiusSq);
    }

    for (auto& Pair : PendingTreeBatches)
    {
        UInstancedStaticMeshComponent* Comp = Pair.Key;
        TArray<FTreeBatchEntry>& Entries = Pair.Value;
        if (Comp && Entries.Num() > 0)
        {
            const int32 BaseIdx = Comp->GetInstanceCount();
            TArray<FTransform> Xforms;
            Xforms.Reserve(Entries.Num());
            for (int32 j = 0; j < Entries.Num(); ++j)
            {
                Xforms.Add(Entries[j].Xform);
                Entries[j].Ref.InstanceIdx = BaseIdx + j;
                PlacedTrees.Add(Entries[j].Ref);
            }
            Comp->AddInstances(Xforms, false);
        }
    }

    if (PlacedThisBatch > 0)
    {
        const float FirH = (FirTreesA && FirTreesA->GetStaticMesh())
            ? FirTreesA->GetStaticMesh()->GetBounds().BoxExtent.Z * 2.0f
            : 0.0f;
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Grounded +%d botanical instances (traces=%d, trees=%d, foliage=%d, firH=%.0f)"),
            PlacedThisBatch, TracesUsed, PlacedTreeCount, PlacedFoliageCount, FirH);
    }
}
