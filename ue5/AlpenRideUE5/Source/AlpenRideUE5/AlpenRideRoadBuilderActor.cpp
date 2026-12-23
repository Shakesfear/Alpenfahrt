#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideSideRoadComponent.h"
#include "AlpenRideWaterComponent.h"
#include "AlpenRideFoliageComponent.h"
#include "AlpenRideLivingWorldActor.h"
#include "AlpenRideBridgeSubsystem.h"
#include "CesiumGeoreference.h"
#include "Cesium3DTileset.h"
#include "ProceduralMeshComponent.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Engine/GameInstance.h"
#include "EngineUtils.h"
#include "Engine/StaticMesh.h"
#include "Engine/Texture2D.h"
#include "Engine/World.h"
#include "Materials/MaterialInterface.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "Materials/MaterialParameterCollection.h"
#include "Materials/MaterialParameterCollectionInstance.h"
#include "Rendering/Texture2DResource.h"
#include "HttpModule.h"
#include "Interfaces/IHttpRequest.h"
#include "Interfaces/IHttpResponse.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Async/Async.h"

AAlpenRideRoadBuilderActor::AAlpenRideRoadBuilderActor()
{
    PrimaryActorTick.bCanEverTick = true;

    USceneComponent* Root = CreateDefaultSubobject<USceneComponent>(TEXT("Root"));
    SetRootComponent(Root);

    // Modular UActorComponents (#8)
    SideRoadComp = CreateDefaultSubobject<UAlpenRideSideRoadComponent>(TEXT("SideRoadComponent"));
    SideRoadComp->CreateSubobjects(this, Root);

    WaterComp = CreateDefaultSubobject<UAlpenRideWaterComponent>(TEXT("WaterComponent"));
    WaterComp->CreateSubobjects(this, Root);

    FoliageComp = CreateDefaultSubobject<UAlpenRideFoliageComponent>(TEXT("FoliageComponent"));
    FoliageComp->CreateSubobjects(this, Root);

    // 16 persistent 200m road corridor chunk slots (3.2 km rolling corridor, <0.08ms dirty chunk updates!)
    ChunkRoadMeshes.Reserve(NumRoadChunks);
    ChunkStructureMeshes.Reserve(NumRoadChunks);
    ChunkMarkingsMeshes.Reserve(NumRoadChunks);
    ChunkSnowbankMeshes.Reserve(NumRoadChunks);
    ChunkSlots.SetNum(NumRoadChunks);
    for (int32 s = 0; s < NumRoadChunks; ++s)
    {
        const FName RoadName(*FString::Printf(TEXT("RoadChunk_%02d"), s));
        UProceduralMeshComponent* RM = CreateDefaultSubobject<UProceduralMeshComponent>(RoadName);
        RM->SetupAttachment(Root);
        RM->bUseAsyncCooking = false;
        RM->SetCollisionEnabled(ECollisionEnabled::NoCollision); // Keep terrain traces purely on swissALTI3D!
        RM->SetCastShadow(false);
        RM->bVisibleInRayTracing = false;
        ChunkRoadMeshes.Add(RM);

        const FName StructName(*FString::Printf(TEXT("StructureChunk_%02d"), s));
        UProceduralMeshComponent* SM = CreateDefaultSubobject<UProceduralMeshComponent>(StructName);
        SM->SetupAttachment(Root);
        SM->bUseAsyncCooking = false;
        SM->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        SM->SetCastShadow(true); // Vaulted tunnels & bridges MUST cast real directional sun shadows!
        SM->bVisibleInRayTracing = false;
        ChunkStructureMeshes.Add(SM);

        const FName MarkName(*FString::Printf(TEXT("MarkingsChunk_%02d"), s));
        UProceduralMeshComponent* MM = CreateDefaultSubobject<UProceduralMeshComponent>(MarkName);
        MM->SetupAttachment(Root);
        MM->bUseAsyncCooking = false;
        MM->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        MM->SetCastShadow(false);
        MM->bVisibleInRayTracing = false;
        ChunkMarkingsMeshes.Add(MM);

        const FName BankName(*FString::Printf(TEXT("SnowbankChunk_%02d"), s));
        UProceduralMeshComponent* BM = CreateDefaultSubobject<UProceduralMeshComponent>(BankName);
        BM->SetupAttachment(Root);
        BM->bUseAsyncCooking = false;
        BM->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        BM->SetCastShadow(true); // Plowed snowbanks cast crisp low-angle grazing shadows!
        BM->bVisibleInRayTracing = false;
        ChunkSnowbankMeshes.Add(BM);

        ChunkSlots[s].RoadMesh = RM;
        ChunkSlots[s].StructureMesh = SM;
        ChunkSlots[s].MarkingsMesh = MM;
        ChunkSlots[s].SnowbankMesh = BM;
        ChunkSlots[s].ChunkIndex = INDEX_NONE;
        ChunkSlots[s].bDirty = true;
    }

    RoadsideBollards = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissBollards"), false, 28000);
    GuardrailPosts = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("GuardrailPosts"), false, 25000);
    GuardrailBeams = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("GuardrailBeams"), false, 25000);
    FencePosts = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissFencePosts"), false, 26000);
    FenceRails = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissFenceRails"), false, 26000);

    // Authentic Swiss cycling landmarks (#5)
    PassStoneWalls = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissPassStoneWalls"), true, 42000);
    VelolandPosts = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("VelolandSignPosts"), true, 32000);
    VelolandPlates = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("VelolandSignPlates"), true, 32000);
    KilometerStones = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissKilometerStones"), false, 28000);
    Streetlights = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissUrbanStreetlights"), true, 36000);

    // Phase 1 authentic Swiss winter pass hardware
    SnowPoles = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissSnowPoles"), true, 48000);
    GritBoxes = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissGritBoxes"), true, 32000);
    AvalancheFences = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissAvalancheFences"), true, 65000);
    IcicleClusters = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissIcicleClusters"), false, 32000);
    SnowClods = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissSnowClods"), true, 24000);
    WinterDryGrass = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissWinterDryGrass"), false, 22000);

    // Non-Winter Phase 3 Swiss vernacular roadscape & village landmarks
    WanderwegPosts   = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissWanderwegPosts"), true, 38000);
    PostAutoShelters = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissPostAutoShelters"), true, 52000);
    VillageFountains = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissVillageFountains"), true, 42000);
    OrtstafelSigns   = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissOrtstafelSigns"), true, 44000);
    StreetlampPools  = AlpenRideMath::MakeFoliageISM(this, Root, TEXT("SwissStreetlampPools"), false, 36000);
}

FVector AAlpenRideRoadBuilderActor::Wgs84ToUnrealCm(
    double Lat, double Lon, double EleM,
    double OriginLat, double OriginLon, double OriginEleM)
{
    return AlpenRideMath::Wgs84ToUnrealCm(Lat, Lon, EleM, OriginLat, OriginLon, OriginEleM);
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
    if (!AsphaltMaterial)
        AsphaltMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissAsphalt.M_SwissAsphalt"));
    if (!AsphaltMaterial) AsphaltMaterial = MakeTintedMaterial(FLinearColor(0.20f, 0.21f, 0.23f));

    if (!CobblestoneMaterial)
        CobblestoneMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissCobblestone.M_SwissCobblestone"));
    if (!CobblestoneMaterial) CobblestoneMaterial = MakeTintedMaterial(FLinearColor(0.35f, 0.33f, 0.30f));

    if (!RetainingWallMaterial)
        RetainingWallMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissStoneWall.M_SwissStoneWall"));
    if (!RetainingWallMaterial) RetainingWallMaterial = MakeTintedMaterial(FLinearColor(0.34f, 0.33f, 0.30f));

    if (!TunnelConcreteMaterial)
        TunnelConcreteMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissTunnelConcrete.M_SwissTunnelConcrete"));
    if (!TunnelConcreteMaterial) TunnelConcreteMaterial = MakeTintedMaterial(FLinearColor(0.30f, 0.31f, 0.32f));

    if (!TunnelLightMaterial)
        TunnelLightMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissTunnelLight.M_SwissTunnelLight"));
    if (!TunnelLightMaterial) TunnelLightMaterial = MakeTintedMaterial(FLinearColor(1.0f, 0.88f, 0.65f));

    if (!GravelMaterial)
        GravelMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissGravel.M_SwissGravel"));
    if (!GravelMaterial) GravelMaterial = RetainingWallMaterial;

    if (!WhitePaintMaterial)
        WhitePaintMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissPaintWhite.M_SwissPaintWhite"));
    if (!WhitePaintMaterial) WhitePaintMaterial = MakeTintedMaterial(FLinearColor(0.95f, 0.96f, 0.97f));

    if (!YellowPaintMaterial)
        YellowPaintMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissPaintYellow.M_SwissPaintYellow"));
    if (!YellowPaintMaterial) YellowPaintMaterial = MakeTintedMaterial(FLinearColor(0.96f, 0.72f, 0.06f));

    if (!VelolandRedMaterial)
        VelolandRedMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_VelolandSignRed.M_VelolandSignRed"));
    if (!VelolandRedMaterial) VelolandRedMaterial = MakeTintedMaterial(FLinearColor(0.78f, 0.07f, 0.11f));

    if (!GuardrailMaterial)
        GuardrailMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissGuardrail.M_SwissGuardrail"));
    if (!GuardrailMaterial) GuardrailMaterial = MakeTintedMaterial(FLinearColor(0.62f, 0.65f, 0.69f));

    if (!FenceWoodMaterial)
        FenceWoodMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissFenceWood.M_SwissFenceWood"));
    if (!FenceWoodMaterial) FenceWoodMaterial = MakeTintedMaterial(FLinearColor(0.28f, 0.20f, 0.14f));

    if (!GrassVergeMaterial)
        GrassVergeMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissGrass.M_SwissGrass"));
    if (!GrassVergeMaterial) GrassVergeMaterial = MakeTintedMaterial(FLinearColor(0.18f, 0.30f, 0.11f));

    if (!UrbanCurbMaterial)
        UrbanCurbMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissUrbanCurb.M_SwissUrbanCurb"));
    if (!UrbanCurbMaterial) UrbanCurbMaterial = TunnelConcreteMaterial;

    if (!AlpineShoulderMaterial)
        AlpineShoulderMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissAlpineShoulder.M_SwissAlpineShoulder"));
    if (!AlpineShoulderMaterial) AlpineShoulderMaterial = RetainingWallMaterial;

    if (!WaterMaterial)
        WaterMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissAlpineWater.M_SwissAlpineWater"));
    if (!WaterMaterial) WaterMaterial = MakeTintedMaterial(FLinearColor(0.03f, 0.14f, 0.19f));

    if (!SnowbankMaterial)
        SnowbankMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissSnowbank.M_SwissSnowbank"));
    if (!SnowbankMaterial) SnowbankMaterial = MakeTintedMaterial(FLinearColor(0.90f, 0.93f, 0.98f));

    if (!WeatherMPC)
        WeatherMPC = LoadObject<UMaterialParameterCollection>(nullptr, TEXT("/Game/AlpenRide/Materials/MPC_AlpenWeather.MPC_AlpenWeather"));

    InitSnowDeformTexture();

    if (FoliageComp)
    {
        FoliageComp->EnsureAssetsLoaded();
    }

    // Bind sculpted multi-material Swiss road furniture StaticMeshes (fallback to Cube only if missing!)
    auto BindSculpted = [](UInstancedStaticMeshComponent* Comp, const TCHAR* MeshPath) -> bool
    {
        if (!Comp || Comp->GetStaticMesh()) return Comp && Comp->GetStaticMesh();
        if (UStaticMesh* Mesh = LoadObject<UStaticMesh>(nullptr, MeshPath))
        {
            Comp->SetStaticMesh(Mesh);
            return true;
        }
        return false;
    };
    BindSculpted(RoadsideBollards, TEXT("/Game/AlpenRide/Meshes/SM_SwissLeitpfosten.SM_SwissLeitpfosten"));
    BindSculpted(GuardrailPosts,   TEXT("/Game/AlpenRide/Meshes/SM_SwissGuardrailPost.SM_SwissGuardrailPost"));
    BindSculpted(GuardrailBeams,   TEXT("/Game/AlpenRide/Meshes/SM_SwissGuardrailBeam.SM_SwissGuardrailBeam"));
    BindSculpted(PassStoneWalls,   TEXT("/Game/AlpenRide/Meshes/SM_SwissStoneParapet.SM_SwissStoneParapet"));
    BindSculpted(KilometerStones,  TEXT("/Game/AlpenRide/Meshes/SM_SwissKmStone.SM_SwissKmStone"));
    BindSculpted(Streetlights,     TEXT("/Game/AlpenRide/Meshes/SM_SwissStreetlight.SM_SwissStreetlight"));
    BindSculpted(SnowPoles,        TEXT("/Game/AlpenRide/Meshes/SM_SwissSnowPole.SM_SwissSnowPole"));
    BindSculpted(GritBoxes,        TEXT("/Game/AlpenRide/Meshes/SM_SwissGritBox.SM_SwissGritBox"));
    BindSculpted(AvalancheFences,  TEXT("/Game/AlpenRide/Meshes/SM_SwissAvalancheFence.SM_SwissAvalancheFence"));
    BindSculpted(IcicleClusters,   TEXT("/Game/AlpenRide/Meshes/SM_SwissIcicles.SM_SwissIcicles"));
    BindSculpted(SnowClods,        TEXT("/Game/AlpenRide/Meshes/SM_SnowClod.SM_SnowClod"));
    BindSculpted(WinterDryGrass,   TEXT("/Game/AlpenRide/Meshes/SM_WinterDryGrass.SM_WinterDryGrass"));
    BindSculpted(WanderwegPosts,   TEXT("/Game/AlpenRide/Meshes/SM_SwissWanderwegPost.SM_SwissWanderwegPost"));
    BindSculpted(PostAutoShelters, TEXT("/Game/AlpenRide/Meshes/SM_SwissPostAutoShelter.SM_SwissPostAutoShelter"));
    BindSculpted(VillageFountains, TEXT("/Game/AlpenRide/Meshes/SM_SwissVillageFountain.SM_SwissVillageFountain"));
    BindSculpted(OrtstafelSigns,   TEXT("/Game/AlpenRide/Meshes/SM_SwissOrtstafelSign.SM_SwissOrtstafelSign"));

    if (!StreetlampPoolMaterial)
        StreetlampPoolMaterial = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_StreetlampGroundPool.M_StreetlampGroundPool"));
    if (StreetlampPools && !StreetlampPools->GetStaticMesh())
    {
        if (UStaticMesh* Plane = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Plane.Plane")))
        {
            StreetlampPools->SetStaticMesh(Plane);
            if (StreetlampPoolMaterial) StreetlampPools->SetMaterial(0, StreetlampPoolMaterial);
        }
    }

    if (UStaticMesh* Cube = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cube.Cube")))
    {
        auto BindCube = [&](UInstancedStaticMeshComponent* Comp, UMaterialInterface* Mat)
        {
            if (Comp && !Comp->GetStaticMesh())
            {
                Comp->SetStaticMesh(Cube);
                if (Mat) Comp->SetMaterial(0, Mat);
            }
        };
        BindCube(RoadsideBollards, WhitePaintMaterial);
        BindCube(GuardrailPosts, GuardrailMaterial);
        BindCube(GuardrailBeams, GuardrailMaterial);
        BindCube(FencePosts, FenceWoodMaterial);
        BindCube(FenceRails, GuardrailMaterial);
        BindCube(PassStoneWalls, RetainingWallMaterial);
        BindCube(VelolandPosts, GuardrailMaterial);
        BindCube(VelolandPlates, VelolandRedMaterial);
        BindCube(KilometerStones, WhitePaintMaterial);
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
            Bridge->OnWeatherUpdated.AddUObject(this, &AAlpenRideRoadBuilderActor::HandleWeatherUpdated);
            HandleWeatherUpdated(Bridge->GetLatestWeather());
            if (Bridge->HasActiveRoute())
            {
                HandleRouteLoaded(Bridge->GetActiveRoute());
            }
        }
    }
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

bool AAlpenRideRoadBuilderActor::IsNearAnySideRoad(const FVector& WorldPt, float ExtraClearanceCm) const
{
    return SideRoadComp ? SideRoadComp->IsNearAnySideRoad(WorldPt, ExtraClearanceCm) : false;
}

bool AAlpenRideRoadBuilderActor::IsCrossJunctionAt(const FVector& WorldPt, const FVector& RoadFwd2D, float ExtraClearanceCm) const
{
    return SideRoadComp ? SideRoadComp->IsCrossJunctionAt(WorldPt, RoadFwd2D, ExtraClearanceCm) : false;
}

bool AAlpenRideRoadBuilderActor::IsWaterSettled() const
{
    return !WaterComp || WaterComp->IsWaterSettled();
}

bool AAlpenRideRoadBuilderActor::IsPointInOrNearWater(const FVector& WorldPt, float MarginCm) const
{
    return WaterComp ? WaterComp->IsPointInOrNearWater(WorldPt, MarginCm) : false;
}

bool AAlpenRideRoadBuilderActor::IsPointInOpenLake(const FVector& WorldPt, float ShoreClearanceCm) const
{
    return WaterComp ? WaterComp->IsPointInOpenLake(WorldPt, ShoreClearanceCm) : false;
}

void AAlpenRideRoadBuilderActor::FindOpenLakeSpawnPoints(
    const FVector& RefPos,
    float MaxDistCm,
    float ShoreClearanceCm,
    TArray<FVector>& OutPoints) const
{
    if (WaterComp)
    {
        WaterComp->FindOpenLakeSpawnPoints(RefPos, MaxDistCm, ShoreClearanceCm, OutPoints);
    }
    else
    {
        OutPoints.Reset();
    }
}

bool AAlpenRideRoadBuilderActor::IsTooCloseToMainRoad(
    const FVector& WorldPt, float ExtraClearanceCm) const
{
    const int32 N = CachedRoadCenters.Num();
    if (N < 2 || CurrentRoute.Stations.Num() != N) return false;

    const FVector2D P(WorldPt.X, WorldPt.Y);

    auto MakeCellKey = [](int32 GX, int32 GY) -> int64
    {
        return static_cast<int64>((static_cast<uint64>(static_cast<uint32>(GX)) << 32) | static_cast<uint32>(GY));
    };

    const int32 CenterGX = FMath::FloorToInt(P.X / RoadGridCellCm);
    const int32 CenterGY = FMath::FloorToInt(P.Y / RoadGridCellCm);
    const int32 SearchRad = FMath::Clamp(FMath::CeilToInt((static_cast<double>(ExtraClearanceCm) + 700.0) / RoadGridCellCm), 1, 3);

    if (RoadSegGrid.Num() > 0)
    {
        for (int32 OX = -SearchRad; OX <= SearchRad; ++OX)
        {
            for (int32 OY = -SearchRad; OY <= SearchRad; ++OY)
            {
                if (const TArray<int32>* Bucket = RoadSegGrid.Find(MakeCellKey(CenterGX + OX, CenterGY + OY)))
                {
                    for (int32 j : *Bucket)
                    {
                        const FVector& A = CachedRoadCenters[j];
                        const FVector& B = CachedRoadCenters[j + 1];
                        const double SegHalfW = FMath::Max(
                            115.0,
                            static_cast<double>(FMath::Max(CurrentRoute.Stations[j].RoadWidthM, CurrentRoute.Stations[j + 1].RoadWidthM)) * 50.0);
                        const double MinClear = SegHalfW + static_cast<double>(ExtraClearanceCm);
                        if (MinClear <= 0.0) continue;
                        if (AlpenRideMath::DistSqPointToSegment2D(P, FVector2D(A.X, A.Y), FVector2D(B.X, B.Y)) < MinClear * MinClear)
                        {
                            return true;
                        }
                    }
                }
            }
        }
    }

    return false;
}

bool AAlpenRideRoadBuilderActor::IsTooCloseToAnyRoad(
    const FVector& WorldPt, int32 CenterStationIdx, float ExtraClearanceCm) const
{
    if (IsTooCloseToMainRoad(WorldPt, ExtraClearanceCm)) return true;
    return IsNearAnySideRoad(WorldPt, ExtraClearanceCm);
}

bool AAlpenRideRoadBuilderActor::SampleGroundedRoadZ(double DistanceM, const FVector& QueryWorldPos, double& OutRoadZ) const
{
    const int32 N = CachedRoadCenters.Num();
    if (!bHasRoute || N < 2 || CurrentRoute.Stations.Num() != N || StationGrounded.Num() != N)
    {
        return false;
    }
    const int32 I1 = FMath::Clamp(FindStationIndexNearDist(DistanceM), 1, N - 1);
    const int32 I0 = I1 - 1;
    if (StationGrounded[I0] == 0 && StationGrounded[I1] == 0)
    {
        return false;
    }
    const double D0 = CurrentRoute.Stations[I0].DistanceM;
    const double D1 = CurrentRoute.Stations[I1].DistanceM;
    const double Alpha = (D1 > D0 + 1e-3) ? FMath::Clamp((DistanceM - D0) / (D1 - D0), 0.0, 1.0) : 0.0;
    const FVector InterpPt = FMath::Lerp(CachedRoadCenters[I0], CachedRoadCenters[I1], Alpha);
    // Reject road Z if horizontal position doesn't match the loaded route (>150m mismatch during route switch!)
    if (FVector::DistSquared2D(InterpPt, QueryWorldPos) > 15000.0 * 15000.0)
    {
        return false;
    }
    OutRoadZ = InterpPt.Z;
    return true;
}

bool AAlpenRideRoadBuilderActor::SampleRouteFrame(
    double DistanceM,
    FVector& OutPos,
    FVector& OutForward,
    FVector& OutRight,
    float& OutHalfWCm,
    FString& OutRoadClass,
    FString& OutSurface,
    FString& OutStructure,
    double& OutElevationM) const
{
    const int32 N = CachedRoadCenters.Num();
    if (!bHasRoute || N < 2 || CurrentRoute.Stations.Num() != N) return false;

    const double ClampedD = FMath::Clamp(DistanceM, 0.0, CurrentRoute.TotalDistanceM);
    const int32 I1 = FMath::Clamp(FindStationIndexNearDist(ClampedD), 1, N - 1);
    const int32 I0 = I1 - 1;
    const double D0 = CurrentRoute.Stations[I0].DistanceM;
    const double D1 = CurrentRoute.Stations[I1].DistanceM;
    const double Alpha = (D1 > D0 + 1e-3) ? FMath::Clamp((ClampedD - D0) / (D1 - D0), 0.0, 1.0) : 0.0;

    OutPos = FMath::Lerp(CachedRoadCenters[I0], CachedRoadCenters[I1], Alpha);
    const FVector Delta = CachedRoadCenters[I1] - CachedRoadCenters[I0];
    OutForward = Delta.IsNearlyZero() ? FVector::ForwardVector : Delta.GetSafeNormal();
    const FVector FlatFwd = FVector(OutForward.X, OutForward.Y, 0.0).GetSafeNormal();
    OutRight = FlatFwd.IsNearlyZero() ? FVector::RightVector : FVector::CrossProduct(FVector::UpVector, FlatFwd).GetSafeNormal();
    OutHalfWCm = FMath::Max(115.0f, FMath::Lerp(CurrentRoute.Stations[I0].RoadWidthM, CurrentRoute.Stations[I1].RoadWidthM, static_cast<float>(Alpha)) * 50.0f);
    OutRoadClass = CurrentRoute.Stations[I0].RoadClass;
    OutSurface = CurrentRoute.Stations[I0].Surface;
    OutStructure = CurrentRoute.Stations[I0].Structure;
    OutElevationM = FMath::Lerp(CurrentRoute.Stations[I0].ElevationM, CurrentRoute.Stations[I1].ElevationM, Alpha);
    return true;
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

        // 4km Dynamic Floating Origin: keep Unreal world coordinates within +-4km of (0,0,0) across 140-500km Swiss tours!
        // Eliminates Earth-curvature tilt/drop, VSM/shadow precision loss, and world-bounds clipping completely.
        if (bHasRoute && CurrentRoute.Stations.Num() >= 2 && FVector2D(LastRiderWorldPos.X, LastRiderWorldPos.Y).Size() > 400000.0)
        {
            const int32 MatchIdx = FindStationIndexNearDist(Pose.DistanceM);
            const FAlpenRideStation& MatchSt = CurrentRoute.Stations[MatchIdx];
            const double DLatM = (Pose.Latitude - MatchSt.Latitude) * 111320.0;
            const double DLonM = (Pose.Longitude - MatchSt.Longitude) * 111320.0 * FMath::Max(0.2, FMath::Cos(FMath::DegreesToRadians(MatchSt.Latitude)));
            if (DLatM * DLatM + DLonM * DLonM < 250.0 * 250.0)
            {
                RebaseGeoreferenceOrigin(Pose.Longitude, Pose.Latitude, Pose.ElevationM);
                LastRiderWorldPos = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                    FVector(Pose.Longitude, Pose.Latitude, Pose.ElevationM + SwissGeoidUndulationM));
                return;
            }
        }
    }

    if (bBigJump && bHasRoute)
    {
        const int32 N = CachedRoadCenters.Num();
        for (int32 i = 0; i < N; ++i)
        {
            CachedRoadCenters[i].Z = CachedRawRoadZ[i];
            StationFloorZ[i] = CachedRawRoadZ[i] - 36.0;
            StationCrossSlope[i] = 0.0f;
        }
        StationGrounded.Init(0, N);
        LastGroundOffsetCm = 0.0;
        bHasGroundOffset = false;
        LocalRoadRefreshCursor = 0;

        for (FRoadChunkSlot& Slot : ChunkSlots)
        {
            Slot.ChunkIndex = INDEX_NONE;
            Slot.bDirty = true;
        }
        bFurnitureDirty = true;
        LastFurnitureCenterChunk = INDEX_NONE;

        if (WaterComp) WaterComp->HandleJumpOrRebase(CurrentRoute.RouteId, LastRiderDistanceM, ACesiumGeoreference::GetDefaultGeoreference(GetWorld()), WaterMaterial);
        if (SideRoadComp) SideRoadComp->HandleJumpOrRebase(CurrentRoute.RouteId, LastRiderDistanceM, ACesiumGeoreference::GetDefaultGeoreference(GetWorld()), AsphaltMaterial, GravelMaterial);
        if (FoliageComp) FoliageComp->HandleBigJump(N, CurrentRoute.RouteId, LastRiderDistanceM, CurrentRoute);

        RoadGroundAccumSec = 0.0f;
        LoadReportAccumSec = 0.25f;
        LoadReadyStreak = 0;
        LoadChecksCount = 0;
        LastReportedTreesPlaced = -1;
        ForestIdleTicks = 0;
        bLoadReadyReported = false;
        if (UGameInstance* GI = GetGameInstance())
        {
            if (UAlpenRideBridgeSubsystem* Bridge = GI->GetSubsystem<UAlpenRideBridgeSubsystem>())
            {
                Bridge->SendLoadProgress(CurrentRoute.RouteId, 0.0f, 0.0f, 0.0f, 0, 0, true, false);
            }
        }
        GroundRoadNearRider(); // Rebuild & ground new road chunks immediately on jump frame!
    }
}

void AAlpenRideRoadBuilderActor::InitSnowDeformTexture()
{
    if (!SnowDeformTex)
    {
        SnowDeformTex = UTexture2D::CreateTransient(SnowDeformRes, SnowDeformRes, PF_G8);
        if (SnowDeformTex)
        {
            SnowDeformTex->SRGB = false;
            SnowDeformTex->Filter = TF_Bilinear;
            SnowDeformTex->AddressX = TA_Clamp;
            SnowDeformTex->AddressY = TA_Clamp;
            SnowDeformTex->UpdateResource();
        }
        SnowDeformPixels.Init(0, SnowDeformRes * SnowDeformRes);
    }

    if (AsphaltMaterial && !AsphaltMID)
    {
        AsphaltMID = UMaterialInstanceDynamic::Create(AsphaltMaterial, this);
        if (AsphaltMID && SnowDeformTex) AsphaltMID->SetTextureParameterValue(TEXT("SnowDeformTex"), SnowDeformTex);
    }
    if (CobblestoneMaterial && !CobblestoneMID)
    {
        CobblestoneMID = UMaterialInstanceDynamic::Create(CobblestoneMaterial, this);
        if (CobblestoneMID && SnowDeformTex) CobblestoneMID->SetTextureParameterValue(TEXT("SnowDeformTex"), SnowDeformTex);
    }
}

void AAlpenRideRoadBuilderActor::ClearSnowDeformTexture()
{
    if (SnowDeformPixels.Num() > 0)
    {
        FMemory::Memzero(SnowDeformPixels.GetData(), SnowDeformPixels.Num());
    }
    bHasSnowDeformAnchor = false;
    if (SnowDeformTex && SnowDeformTex->GetResource())
    {
        FUpdateTextureRegion2D* Region = new FUpdateTextureRegion2D(0, 0, 0, 0, SnowDeformRes, SnowDeformRes);
        uint8* DataCopy = new uint8[SnowDeformRes * SnowDeformRes];
        FMemory::Memzero(DataCopy, SnowDeformRes * SnowDeformRes);
        SnowDeformTex->UpdateTextureRegions(0, 1, Region, SnowDeformRes, 1, DataCopy, [](uint8* Src, const FUpdateTextureRegion2D* Rgn)
        {
            delete[] Src;
            delete Rgn;
        });
    }
    if (UWorld* World = GetWorld())
    {
        if (WeatherMPC)
        {
            if (UMaterialParameterCollectionInstance* Inst = World->GetParameterCollectionInstance(WeatherMPC))
            {
                Inst->SetVectorParameterValue(TEXT("SnowDeformBounds"), FLinearColor(0.0f, 0.0f, static_cast<float>(SnowDeformSpanCm), 0.0f));
            }
        }
    }
}

void AAlpenRideRoadBuilderActor::UpdateSnowDeform(const FVector& RiderWorldPos, float DeltaTime)
{
    if (CurrentSnowDepthM <= 0.08f || !SnowDeformTex || SnowDeformPixels.Num() != SnowDeformRes * SnowDeformRes)
    {
        return;
    }
    SnowDeformAccumSec += DeltaTime;
    if (SnowDeformAccumSec < 0.05f) return;
    SnowDeformAccumSec = 0.0f;

    const double TexelCm = SnowDeformSpanCm / static_cast<double>(SnowDeformRes);
    const int32 CurTX = FMath::FloorToInt(RiderWorldPos.X / TexelCm);
    const int32 CurTY = FMath::FloorToInt(RiderWorldPos.Y / TexelCm);

    if (!bHasSnowDeformAnchor || FMath::Abs(CurTX - SnowDeformOriginTX) >= SnowDeformRes / 2 || FMath::Abs(CurTY - SnowDeformOriginTY) >= SnowDeformRes / 2)
    {
        ClearSnowDeformTexture();
        bHasSnowDeformAnchor = true;
        SnowDeformOriginTX = CurTX;
        SnowDeformOriginTY = CurTY;
    }
    else if (CurTX != SnowDeformOriginTX || CurTY != SnowDeformOriginTY)
    {
        const int32 dX = CurTX - SnowDeformOriginTX;
        const int32 dY = CurTY - SnowDeformOriginTY;
        TArray<uint8> Shifted;
        Shifted.Init(0, SnowDeformRes * SnowDeformRes);
        for (int32 y = 0; y < SnowDeformRes; ++y)
        {
            const int32 SrcY = y + dY;
            if (SrcY < 0 || SrcY >= SnowDeformRes) continue;
            for (int32 x = 0; x < SnowDeformRes; ++x)
            {
                const int32 SrcX = x + dX;
                if (SrcX < 0 || SrcX >= SnowDeformRes) continue;
                Shifted[y * SnowDeformRes + x] = SnowDeformPixels[SrcY * SnowDeformRes + SrcX];
            }
        }
        SnowDeformPixels = MoveTemp(Shifted);
        SnowDeformOriginTX = CurTX;
        SnowDeformOriginTY = CurTY;
    }

    // Gentle snow-fill decay over time so tracks soften subtly during active snowfall
    const int32 Decay = (CurrentSnowDepthM > 0.35f) ? 1 : 0;
    if (Decay > 0)
    {
        for (uint8& P : SnowDeformPixels)
        {
            if (P > 0) P = static_cast<uint8>(FMath::Max(0, static_cast<int32>(P) - Decay));
        }
    }

    const double CenterX = (static_cast<double>(SnowDeformOriginTX) + 0.5) * TexelCm;
    const double CenterY = (static_cast<double>(SnowDeformOriginTY) + 0.5) * TexelCm;

    auto StampCircle = [&](double WX, double WY, float RadCm, float Strength)
    {
        const double FX = ((WX - CenterX) / SnowDeformSpanCm + 0.5) * static_cast<double>(SnowDeformRes);
        const double FY = ((WY - CenterY) / SnowDeformSpanCm + 0.5) * static_cast<double>(SnowDeformRes);
        const double RT = FMath::Max(1.0, static_cast<double>(RadCm) / TexelCm);
        const int32 X0 = FMath::Clamp(FMath::FloorToInt(FX - RT), 0, SnowDeformRes - 1);
        const int32 X1 = FMath::Clamp(FMath::CeilToInt(FX + RT), 0, SnowDeformRes - 1);
        const int32 Y0 = FMath::Clamp(FMath::FloorToInt(FY - RT), 0, SnowDeformRes - 1);
        const int32 Y1 = FMath::Clamp(FMath::CeilToInt(FY + RT), 0, SnowDeformRes - 1);
        for (int32 y = Y0; y <= Y1; ++y)
        {
            for (int32 x = X0; x <= X1; ++x)
            {
                const double D = FMath::Sqrt((x - FX) * (x - FX) + (y - FY) * (y - FY));
                if (D > RT) continue;
                const uint8 Val = static_cast<uint8>(FMath::Clamp((1.0 - D / RT) * Strength * 255.0, 0.0, 255.0));
                uint8& Dst = SnowDeformPixels[y * SnowDeformRes + x];
                if (Val > Dst) Dst = Val;
            }
        }
    };

    // Player cyclist tire track
    StampCircle(RiderWorldPos.X, RiderWorldPos.Y, 15.0f, 1.0f);

    if (UWorld* World = GetWorld())
    {
        TArray<FVector4> ExtraStamps;
        for (TActorIterator<AAlpenRideLivingWorldActor> It(World); It; ++It)
        {
            It->GetActiveDeformStamps(ExtraStamps);
            break;
        }
        for (const FVector4& S : ExtraStamps)
        {
            StampCircle(S.X, S.Y, static_cast<float>(S.Z), static_cast<float>(S.W));
        }

        if (WeatherMPC)
        {
            if (UMaterialParameterCollectionInstance* Inst = World->GetParameterCollectionInstance(WeatherMPC))
            {
                Inst->SetVectorParameterValue(TEXT("SnowDeformBounds"),
                    FLinearColor(static_cast<float>(CenterX), static_cast<float>(CenterY), static_cast<float>(SnowDeformSpanCm), 1.0f));
            }
        }
    }

    if (SnowDeformTex->GetResource())
    {
        FUpdateTextureRegion2D* Region = new FUpdateTextureRegion2D(0, 0, 0, 0, SnowDeformRes, SnowDeformRes);
        uint8* DataCopy = new uint8[SnowDeformRes * SnowDeformRes];
        FMemory::Memcpy(DataCopy, SnowDeformPixels.GetData(), SnowDeformRes * SnowDeformRes);
        SnowDeformTex->UpdateTextureRegions(0, 1, Region, SnowDeformRes, 1, DataCopy, [](uint8* Src, const FUpdateTextureRegion2D* Rgn)
        {
            delete[] Src;
            delete Rgn;
        });
    }
}

void AAlpenRideRoadBuilderActor::HandleWeatherUpdated(const FAlpenRideWeatherState& Weather)
{
    const float NewDepthM = (AlpenRideIsWinterPreset(Weather.Preset) && Weather.SnowDepthM < 0.05f)
        ? AlpenRideDefaultWinterSnowDepthM(Weather.Preset)
        : FMath::Clamp(Weather.SnowDepthM, 0.0f, 5.0f);
    const bool bCrossedBank = (CurrentSnowDepthM > 0.10f) != (NewDepthM > 0.10f);
    const bool bCrossedPoles = (CurrentSnowDepthM > 0.25f) != (NewDepthM > 0.25f);
    const bool bDepthShifted = FMath::Abs(NewDepthM - CurrentSnowDepthM) >= 0.14f;
    CurrentSnowDepthM = NewDepthM;
    if (FoliageComp) FoliageComp->SetWinterState(CurrentSnowDepthM);
    if (CurrentSnowDepthM <= 0.08f)
    {
        ClearSnowDeformTexture();
    }
    if (bCrossedBank || bCrossedPoles || bDepthShifted)
    {
        for (FRoadChunkSlot& Slot : ChunkSlots)
        {
            Slot.bDirty = true;
        }
        bFurnitureDirty = true;
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Winter road rebuild: snowDepth=%.2fm (preset=%s, hasRoute=%d)"),
            CurrentSnowDepthM, *Weather.Preset, bHasRoute ? 1 : 0);
        if (bHasRoute)
        {
            UpdateActiveRoadChunks();
        }
    }
}

void AAlpenRideRoadBuilderActor::HandleRouteLoaded(const FAlpenRideRouteData& Route)
{
    EnsureAssetsLoaded();
    if (Route.Stations.Num() < 2) return;

    CurrentRoute = Route;
    bHasRoute = true;
    LastRiderDistanceM = 0.0;
    bHasRiderPos = false;
    RoadGroundAccumSec = 0.0f;
    LoadReportAccumSec = 0.25f;
    LoadReadyStreak = 0;
    LoadChecksCount = 0;
    LastReportedTreesPlaced = -1;
    ForestIdleTicks = 0;
    bLoadReadyReported = false;
    if (UGameInstance* GI = GetGameInstance())
    {
        if (UAlpenRideBridgeSubsystem* Bridge = GI->GetSubsystem<UAlpenRideBridgeSubsystem>())
        {
            Bridge->SendLoadProgress(Route.RouteId, 0.0f, 0.0f, 0.0f, 0, 0, true, false);
        }
    }

    for (FRoadChunkSlot& Slot : ChunkSlots)
    {
        Slot.ChunkIndex = INDEX_NONE;
        Slot.bDirty = true;
        if (Slot.RoadMesh) Slot.RoadMesh->ClearAllMeshSections();
        if (Slot.StructureMesh) Slot.StructureMesh->ClearAllMeshSections();
        if (Slot.MarkingsMesh) Slot.MarkingsMesh->ClearAllMeshSections();
        if (Slot.SnowbankMesh) Slot.SnowbankMesh->ClearAllMeshSections();
    }
    bFurnitureDirty = true;
    LastFurnitureCenterChunk = INDEX_NONE;
    ClearSnowDeformTexture();

    if (RoadsideBollards) RoadsideBollards->ClearInstances();
    if (GuardrailPosts) GuardrailPosts->ClearInstances();
    if (GuardrailBeams) GuardrailBeams->ClearInstances();
    if (FencePosts) FencePosts->ClearInstances();
    if (FenceRails) FenceRails->ClearInstances();
    if (PassStoneWalls) PassStoneWalls->ClearInstances();
    if (VelolandPosts) VelolandPosts->ClearInstances();
    if (VelolandPlates) VelolandPlates->ClearInstances();
    if (KilometerStones) KilometerStones->ClearInstances();
    if (Streetlights) Streetlights->ClearInstances();
    if (SnowPoles) SnowPoles->ClearInstances();
    if (GritBoxes) GritBoxes->ClearInstances();
    if (AvalancheFences) AvalancheFences->ClearInstances();
    if (IcicleClusters) IcicleClusters->ClearInstances();

    const int32 N = Route.Stations.Num();
    if (SideRoadComp) SideRoadComp->ResetForRoute(Route.RouteId);
    LastObservedSideRoadVersion = 0;
    if (WaterComp) WaterComp->ResetForRoute(Route.RouteId);
    if (FoliageComp) FoliageComp->ResetForRoute(N, Route.RouteId);
    if (FoliageComp) FoliageComp->SetWinterState(CurrentSnowDepthM);

    ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(GetWorld());
    if (Georef)
    {
        Georef->SetOriginLongitudeLatitudeHeight(
            FVector(Route.OriginLon, Route.OriginLat, Route.OriginElevationM + SwissGeoidUndulationM));
    }

    RebuildStationWorldCoords(Georef);
    UpdateActiveRoadChunks();

    UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Initialized chunked 200m PBR Swiss road '%s' (%d stations) — fetching async binary ARF1 forest & scene..."),
        *Route.Name, N);

    FetchUe5SceneData(Route.RouteId);
    if (SideRoadComp)
    {
        SideRoadComp->FetchSideRoadChunk(Route.RouteId, LastRiderDistanceM, AsphaltMaterial, GravelMaterial);
    }
    if (WaterComp)
    {
        WaterComp->FetchWaterChunk(Route.RouteId, LastRiderDistanceM, WaterMaterial);
    }
    if (FoliageComp)
    {
        FoliageComp->FetchForestChunkBinary(Route.RouteId, LastRiderDistanceM);
    }
}

void AAlpenRideRoadBuilderActor::RebaseGeoreferenceOrigin(double NewLon, double NewLat, double NewEleM)
{
    ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(GetWorld());
    if (!Georef || !bHasRoute || CurrentRoute.Stations.Num() < 2) return;

    Georef->SetOriginLongitudeLatitudeHeight(
        FVector(NewLon, NewLat, NewEleM + SwissGeoidUndulationM));

    CurrentRoute.OriginLon = NewLon;
    CurrentRoute.OriginLat = NewLat;
    CurrentRoute.OriginElevationM = NewEleM;

    for (FRoadChunkSlot& Slot : ChunkSlots)
    {
        Slot.ChunkIndex = INDEX_NONE;
        Slot.bDirty = true;
        if (Slot.RoadMesh) Slot.RoadMesh->ClearAllMeshSections();
        if (Slot.StructureMesh) Slot.StructureMesh->ClearAllMeshSections();
        if (Slot.MarkingsMesh) Slot.MarkingsMesh->ClearAllMeshSections();
        if (Slot.SnowbankMesh) Slot.SnowbankMesh->ClearAllMeshSections();
    }
    bFurnitureDirty = true;
    LastFurnitureCenterChunk = INDEX_NONE;
    ClearSnowDeformTexture();

    if (RoadsideBollards) RoadsideBollards->ClearInstances();
    if (GuardrailPosts) GuardrailPosts->ClearInstances();
    if (GuardrailBeams) GuardrailBeams->ClearInstances();
    if (FencePosts) FencePosts->ClearInstances();
    if (FenceRails) FenceRails->ClearInstances();
    if (PassStoneWalls) PassStoneWalls->ClearInstances();
    if (VelolandPosts) VelolandPosts->ClearInstances();
    if (VelolandPlates) VelolandPlates->ClearInstances();
    if (KilometerStones) KilometerStones->ClearInstances();
    if (Streetlights) Streetlights->ClearInstances();
    if (SnowPoles) SnowPoles->ClearInstances();
    if (GritBoxes) GritBoxes->ClearInstances();
    if (AvalancheFences) AvalancheFences->ClearInstances();
    if (IcicleClusters) IcicleClusters->ClearInstances();

    RebuildStationWorldCoords(Georef);

    if (SideRoadComp) SideRoadComp->HandleJumpOrRebase(CurrentRoute.RouteId, LastRiderDistanceM, Georef, AsphaltMaterial, GravelMaterial);
    if (WaterComp) WaterComp->HandleJumpOrRebase(CurrentRoute.RouteId, LastRiderDistanceM, Georef, WaterMaterial);
    if (FoliageComp) FoliageComp->HandleOriginRebase(CurrentRoute.Stations.Num(), CurrentRoute.RouteId, LastRiderDistanceM, Georef);

    RoadGroundAccumSec = 0.0f;
    UpdateActiveRoadChunks();
    GroundRoadNearRider();

    UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Rebased CesiumGeoreference floating origin to (%.5f, %.5f, %.1fm) at %.2f km"),
        NewLat, NewLon, NewEleM, LastRiderDistanceM / 1000.0);
}

void AAlpenRideRoadBuilderActor::RebuildStationWorldCoords(ACesiumGeoreference* Georef)
{
    const int32 N = CurrentRoute.Stations.Num();
    if (N < 2) return;

    CachedRoadCenters.Reset(N);
    CachedRawRoadZ.Reset(N);
    StationFloorZ.Reset(N);
    StationCrossSlope.Init(0.0f, N);
    CachedRoadRights.Reset(N);
    CachedRoadCumLenCm.SetNumUninitialized(N);
    StationGrounded.Init(0, N);
    LastGroundOffsetCm = 0.0;
    bHasGroundOffset = false;
    LocalRoadRefreshCursor = 0;

    constexpr double RoadLiftCm = 36.0;
    for (const FAlpenRideStation& St : CurrentRoute.Stations)
    {
        FVector P = Georef
            ? Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                FVector(St.Longitude, St.Latitude, St.ElevationM + SwissGeoidUndulationM))
            : Wgs84ToUnrealCm(St.Latitude, St.Longitude, St.ElevationM, CurrentRoute.OriginLat, CurrentRoute.OriginLon, CurrentRoute.OriginElevationM);
        StationFloorZ.Add(P.Z);
        P.Z += RoadLiftCm;
        CachedRoadCenters.Add(P);
        CachedRawRoadZ.Add(P.Z);
    }

    // Despike any isolated single-station cliff/gallery DEM outliers (>26% jump) BEFORE frame 0!
    for (int32 Pass = 0; Pass < 2; ++Pass)
    {
        for (int32 i = 1; i < N - 1; ++i)
        {
            const double DPrev = FMath::Max(100.0, FVector::Dist2D(CachedRoadCenters[i], CachedRoadCenters[i - 1]));
            const double DNext = FMath::Max(100.0, FVector::Dist2D(CachedRoadCenters[i + 1], CachedRoadCenters[i]));
            const double AvgZ = (CachedRawRoadZ[i - 1] * DNext + CachedRawRoadZ[i + 1] * DPrev) / (DPrev + DNext);
            const double MaxBump = FMath::Min(DPrev, DNext) * 0.24 + 45.0;
            if (FMath::Abs(CachedRawRoadZ[i] - AvgZ) > MaxBump)
            {
                CachedRawRoadZ[i] = AvgZ;
            }
        }
        for (int32 i = 1; i < N; ++i)
        {
            const double Seg2D = FMath::Max(100.0, FVector::Dist2D(CachedRoadCenters[i], CachedRoadCenters[i - 1]));
            const double MaxStep = Seg2D * 0.26 + 35.0;
            CachedRawRoadZ[i] = FMath::Clamp(CachedRawRoadZ[i], CachedRawRoadZ[i - 1] - MaxStep, CachedRawRoadZ[i - 1] + MaxStep);
        }
    }
    for (int32 i = 0; i < N; ++i)
    {
        CachedRoadCenters[i].Z = CachedRawRoadZ[i];
        StationFloorZ[i] = CachedRawRoadZ[i] - RoadLiftCm;
    }

    // Build O(1) 25m 2D spatial hash grid covering every route segment (catches all switchbacks/hairpins!)
    RoadSegGrid.Reset();
    for (int32 j = 0; j < N - 1; ++j)
    {
        const FVector& A = CachedRoadCenters[j];
        const FVector& B = CachedRoadCenters[j + 1];
        const int32 MinGX = FMath::FloorToInt(FMath::Min(A.X, B.X) / RoadGridCellCm);
        const int32 MaxGX = FMath::FloorToInt(FMath::Max(A.X, B.X) / RoadGridCellCm);
        const int32 MinGY = FMath::FloorToInt(FMath::Min(A.Y, B.Y) / RoadGridCellCm);
        const int32 MaxGY = FMath::FloorToInt(FMath::Max(A.Y, B.Y) / RoadGridCellCm);
        for (int32 GX = MinGX; GX <= MaxGX; ++GX)
        {
            for (int32 GY = MinGY; GY <= MaxGY; ++GY)
            {
                const int64 Key = static_cast<int64>(
                    (static_cast<uint64>(static_cast<uint32>(GX)) << 32) | static_cast<uint32>(GY));
                RoadSegGrid.FindOrAdd(Key).Add(j);
            }
        }
    }

    for (int32 i = 0; i < N; ++i)
    {
        const FVector Prev = CachedRoadCenters[FMath::Max(0, i - 1)];
        const FVector Next = CachedRoadCenters[FMath::Min(N - 1, i + 1)];
        const FVector FlatFwd = FVector(Next.X - Prev.X, Next.Y - Prev.Y, 0.0f).GetSafeNormal();
        CachedRoadRights.Add(FVector::CrossProduct(FVector::UpVector, FlatFwd).GetSafeNormal());
    }

    CachedRoadCumLenCm[0] = 0.0;
    for (int32 i = 1; i < N; ++i)
    {
        CachedRoadCumLenCm[i] = CachedRoadCumLenCm[i - 1] + FVector::Dist(CachedRoadCenters[i - 1], CachedRoadCenters[i]);
    }
}

void AAlpenRideRoadBuilderActor::MarkChunksDirtyForStationRange(int32 MinStationIdx, int32 MaxStationIdx)
{
    const int32 N = CurrentRoute.Stations.Num();
    if (N < 2 || MinStationIdx > MaxStationIdx) return;

    const int32 Lo = FMath::Clamp(MinStationIdx - 2, 0, N - 1);
    const int32 Hi = FMath::Clamp(MaxStationIdx + 2, 0, N - 1);
    const int32 MinChunk = FMath::Max(0, FMath::FloorToInt(CurrentRoute.Stations[Lo].DistanceM / ChunkLenM));
    const int32 MaxChunk = FMath::Max(MinChunk, FMath::FloorToInt(CurrentRoute.Stations[Hi].DistanceM / ChunkLenM));

    for (FRoadChunkSlot& Slot : ChunkSlots)
    {
        if (Slot.ChunkIndex >= MinChunk && Slot.ChunkIndex <= MaxChunk)
        {
            Slot.bDirty = true;
        }
    }
    bFurnitureDirty = true;
}

void AAlpenRideRoadBuilderActor::UpdateActiveRoadChunks()
{
    const int32 N = CachedRoadCenters.Num();
    if (N < 2 || CurrentRoute.Stations.Num() != N) return;

    const int32 CenterIdx = FindStationIndexNearDist(LastRiderDistanceM);
    const double RiderDistM = CurrentRoute.Stations[CenterIdx].DistanceM;
    const int32 CenterChunk = FMath::Max(0, FMath::FloorToInt(RiderDistM / ChunkLenM));
    const int32 MaxRouteChunk = FMath::Max(0, FMath::FloorToInt(CurrentRoute.Stations[N - 1].DistanceM / ChunkLenM));

    const int32 DesiredStartChunk = FMath::Max(0, CenterChunk - 2);
    const int32 DesiredEndChunk = FMath::Min(MaxRouteChunk, DesiredStartChunk + NumRoadChunks - 1);

    bool bAnyRebuilt = false;
    for (int32 SlotIdx = 0; SlotIdx < NumRoadChunks; ++SlotIdx)
    {
        const int32 TargetChunk = DesiredStartChunk + SlotIdx;
        if (TargetChunk > DesiredEndChunk)
        {
            FRoadChunkSlot& Slot = ChunkSlots[(TargetChunk) % NumRoadChunks];
            if (Slot.ChunkIndex != INDEX_NONE && (Slot.ChunkIndex < DesiredStartChunk || Slot.ChunkIndex > DesiredEndChunk))
            {
                Slot.ChunkIndex = INDEX_NONE;
                Slot.bDirty = false;
                if (Slot.RoadMesh) Slot.RoadMesh->ClearAllMeshSections();
                if (Slot.MarkingsMesh) Slot.MarkingsMesh->ClearAllMeshSections();
                if (Slot.SnowbankMesh) Slot.SnowbankMesh->ClearAllMeshSections();
            }
            continue;
        }

        FRoadChunkSlot& Slot = ChunkSlots[TargetChunk % NumRoadChunks];
        if (Slot.ChunkIndex != TargetChunk || Slot.bDirty)
        {
            Slot.ChunkIndex = TargetChunk;
            Slot.bDirty = false;
            BuildRoadChunkGeometry(Slot, TargetChunk);
            bAnyRebuilt = true;
        }
    }

    // Clear any leftover out-of-range slots when near route end
    for (FRoadChunkSlot& Slot : ChunkSlots)
    {
        if (Slot.ChunkIndex != INDEX_NONE && (Slot.ChunkIndex < DesiredStartChunk || Slot.ChunkIndex > DesiredEndChunk))
        {
            Slot.ChunkIndex = INDEX_NONE;
            Slot.bDirty = false;
            if (Slot.RoadMesh) Slot.RoadMesh->ClearAllMeshSections();
            if (Slot.MarkingsMesh) Slot.MarkingsMesh->ClearAllMeshSections();
            if (Slot.SnowbankMesh) Slot.SnowbankMesh->ClearAllMeshSections();
        }
    }

    if (bFurnitureDirty || CenterChunk != LastFurnitureCenterChunk)
    {
        LastFurnitureCenterChunk = CenterChunk;
        bFurnitureDirty = false;
        RebuildRoadsideFurniture();
    }
}

void AAlpenRideRoadBuilderActor::BuildRoadChunkGeometry(FRoadChunkSlot& Slot, int32 ChunkIdx)
{
    if (!Slot.RoadMesh || !Slot.MarkingsMesh) return;
    const int32 N = CachedRoadCenters.Num();
    if (N < 2 || CurrentRoute.Stations.Num() != N) return;

    const double ChunkStartDistM = static_cast<double>(ChunkIdx) * ChunkLenM;
    const double ChunkEndDistM = ChunkStartDistM + ChunkLenM;

    int32 StartIdx = FindStationIndexNearDist(ChunkStartDistM);
    if (StartIdx > 0 && CurrentRoute.Stations[StartIdx].DistanceM > ChunkStartDistM)
    {
        --StartIdx; // Share exact boundary station with previous chunk so chunks stitch with 0.0mm gap!
    }
    int32 EndIdx = FindStationIndexNearDist(ChunkEndDistM);
    EndIdx = FMath::Clamp(EndIdx, StartIdx, N - 1);

    Slot.RoadMesh->ClearAllMeshSections();
    if (Slot.StructureMesh) Slot.StructureMesh->ClearAllMeshSections();
    Slot.MarkingsMesh->ClearAllMeshSections();
    if (Slot.SnowbankMesh) Slot.SnowbankMesh->ClearAllMeshSections();
    if (EndIdx <= StartIdx) return;

    const TArray<FVector>& Centers = CachedRoadCenters;

    // 3x Catmull-Rom spline (~3.3m resolution!) with full-array tangent lookup so chunk boundaries are C1 smooth!
    constexpr int32 SplineSub = 3;
    const int32 RawSegs = EndIdx - StartIdx;
    const int32 SubN = RawSegs * SplineSub + 1;
    TArray<FVector> SubCenters;
    TArray<FVector> SubRights;
    TArray<float> SubHalfW;
    TArray<float> SubCamber;
    TArray<double> SubDistM;
    TArray<double> SubCumLenCm;
    TArray<FString> SubSurface;
    TArray<FString> SubStructure;
    TArray<FString> SubRoadClass;
    TArray<int32> SubLanes;
    TArray<uint8> SubLandcoverL;
    TArray<uint8> SubLandcoverR;
    TArray<double> SubEleM;
    SubCenters.Reserve(SubN);
    SubHalfW.Reserve(SubN);
    SubCamber.Reserve(SubN);
    SubDistM.Reserve(SubN);
    SubCumLenCm.Reserve(SubN);
    SubSurface.Reserve(SubN);
    SubStructure.Reserve(SubN);
    SubRoadClass.Reserve(SubN);
    SubLanes.Reserve(SubN);
    SubLandcoverL.Reserve(SubN);
    SubLandcoverR.Reserve(SubN);
    SubEleM.Reserve(SubN);

    for (int32 i = StartIdx; i <= EndIdx; ++i)
    {
        const int32 StepsHere = (i < EndIdx) ? SplineSub : 1;
        const FVector& P0 = Centers[FMath::Max(0, i - 1)];
        const FVector& P1 = Centers[i];
        const FVector& P2 = Centers[FMath::Min(N - 1, i + 1)];
        const FVector& P3 = Centers[FMath::Min(N - 1, i + 2)];
        const int32 NextI = FMath::Min(N - 1, i + 1);
        const float HW0 = FMath::Max(115.0f, CurrentRoute.Stations[i].RoadWidthM * 50.0f);
        const float HW1 = FMath::Max(115.0f, CurrentRoute.Stations[NextI].RoadWidthM * 50.0f);
        const float Cam0 = (CurrentRoute.Stations[i].Structure == TEXT("bridge")) ? 0.0f : StationCrossSlope[i];
        const float Cam1 = (CurrentRoute.Stations[NextI].Structure == TEXT("bridge")) ? 0.0f : StationCrossSlope[NextI];
        const double D0 = CurrentRoute.Stations[i].DistanceM;
        const double D1 = CurrentRoute.Stations[NextI].DistanceM;
        const double L0 = CachedRoadCumLenCm[i];
        const double L1 = CachedRoadCumLenCm[NextI];

        for (int32 s = 0; s < StepsHere; ++s)
        {
            const double T = static_cast<double>(s) / static_cast<double>(SplineSub);
            SubCenters.Add(s == 0 ? P1 : AlpenRideMath::EvalCatmullRomXYLinearZ(P0, P1, P2, P3, T));
            SubHalfW.Add(FMath::Lerp(HW0, HW1, static_cast<float>(T)));
            SubCamber.Add(FMath::Lerp(Cam0, Cam1, static_cast<float>(T)));
            SubDistM.Add(FMath::Lerp(D0, D1, T));
            SubCumLenCm.Add(FMath::Lerp(L0, L1, T));
            SubSurface.Add(CurrentRoute.Stations[i].Surface);
            SubStructure.Add(CurrentRoute.Stations[i].Structure);
            SubRoadClass.Add(CurrentRoute.Stations[i].RoadClass);
            SubLanes.Add(CurrentRoute.Stations[i].Lanes);
            SubLandcoverL.Add(CurrentRoute.Stations[i].LandcoverLeft);
            SubLandcoverR.Add(CurrentRoute.Stations[i].LandcoverRight);
            SubEleM.Add(CurrentRoute.Stations[i].ElevationM);
        }
    }

    const int32 SN = SubCenters.Num();
    SubRights.SetNumUninitialized(SN);
    for (int32 k = 0; k < SN; ++k)
    {
        // Use exact neighbor from full array at chunk endpoints so chunk-to-chunk right vectors match seamlessly!
        const FVector Prev = (k == 0 && StartIdx > 0) ? Centers[StartIdx - 1] : SubCenters[FMath::Max(0, k - 1)];
        const FVector Next = (k == SN - 1 && EndIdx + 1 < N) ? Centers[EndIdx + 1] : SubCenters[FMath::Min(SN - 1, k + 1)];
        const FVector FlatFwd = FVector(Next.X - Prev.X, Next.Y - Prev.Y, 0.0).GetSafeNormal();
        SubRights[k] = FlatFwd.IsNearlyZero() ? FVector::RightVector : FVector::CrossProduct(FVector::UpVector, FlatFwd).GetSafeNormal();
    }

    auto OffsetRoadPt = [](const FVector& C, const FVector& R, float LatCm, float Camber) -> FVector
    {
        return C + R * LatCm + FVector(0.0, 0.0, static_cast<double>(LatCm * Camber));
    };

    // 1. Road Surface Sections (0=Asphalt, 1=Cobblestone, 2=Gravel) with subtle cross-slope camber!
    auto BuildSurfaceSection = [&](int32 SectionIdx, const FString& TargetSurf, UMaterialInterface* Mat)
    {
        TArray<FVector> Verts;
        TArray<int32> Tris;
        TArray<FVector> Normals;
        TArray<FVector2D> UVs;

        constexpr double RoadUVScale = 0.0022;
        for (int32 k = 0; k < SN - 1; ++k)
        {
            const bool bMatches = (TargetSurf == TEXT("asphalt"))
                ? (SubSurface[k] != TEXT("cobblestone") && SubSurface[k] != TEXT("gravel"))
                : (SubSurface[k] == TargetSurf);
            if (!bMatches) continue;

            const FVector& C0 = SubCenters[k];
            const FVector& C1 = SubCenters[k + 1];
            if (FVector::DistSquared2D(C0, C1) < 100.0) continue;

            const FVector& R0 = SubRights[k];
            const FVector& R1 = SubRights[k + 1];
            const float HalfW0 = SubHalfW[k];
            const float HalfW1 = SubHalfW[k + 1];
            const float Cam0 = SubCamber[k];
            const float Cam1 = SubCamber[k + 1];
            const float CrownCm = (HalfW0 < 200.0f) ? 2.2f : 5.0f;

            const double V0Full = SubCumLenCm[k] * RoadUVScale;
            const double SegDeltaV = (SubCumLenCm[k + 1] - SubCumLenCm[k]) * RoadUVScale;
            const float V0 = static_cast<float>(FMath::Fmod(V0Full, 1.0));
            const float V1 = V0 + static_cast<float>(SegDeltaV);

            const int32 Base = Verts.Num();
            Verts.Add(OffsetRoadPt(C0, R0, -HalfW0, Cam0));
            Verts.Add(C0 + FVector(0, 0, CrownCm));
            Verts.Add(OffsetRoadPt(C0, R0, HalfW0, Cam0));
            Verts.Add(OffsetRoadPt(C1, R1, -HalfW1, Cam1));
            Verts.Add(C1 + FVector(0, 0, CrownCm));
            Verts.Add(OffsetRoadPt(C1, R1, HalfW1, Cam1));

            UVs.Add(FVector2D(0.0f, V0));
            UVs.Add(FVector2D(0.5f, V0));
            UVs.Add(FVector2D(1.0f, V0));
            UVs.Add(FVector2D(0.0f, V1));
            UVs.Add(FVector2D(0.5f, V1));
            UVs.Add(FVector2D(1.0f, V1));

            AlpenRideMath::AddQuadUpward(Tris, Verts, Base + 0, Base + 3, Base + 1, Base + 4);
            AlpenRideMath::AddQuadUpward(Tris, Verts, Base + 1, Base + 4, Base + 2, Base + 5);
        }

        if (Verts.Num() > 0)
        {
            AlpenRideMath::ComputeSmoothNormals(Verts, Tris, Normals);
            Slot.RoadMesh->CreateMeshSection_LinearColor(
                SectionIdx, Verts, Tris, Normals, UVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            if (Mat) Slot.RoadMesh->SetMaterial(SectionIdx, Mat);
        }
    };

    BuildSurfaceSection(0, TEXT("asphalt"), AsphaltMID ? static_cast<UMaterialInterface*>(AsphaltMID.Get()) : AsphaltMaterial.Get());
    BuildSurfaceSection(1, TEXT("cobblestone"), CobblestoneMID ? static_cast<UMaterialInterface*>(CobblestoneMID.Get()) : CobblestoneMaterial.Get());
    BuildSurfaceSection(2, TEXT("gravel"), GravelMaterial);

    // 1b. Biome-Aware Road Shoulders (Section 3 = Rural Verge, Section 7 = Urban Granite Curb/Sidewalk, Section 8 = Alpine Granite Gravel!)
    {
        struct FShoulderBuf
        {
            TArray<FVector> Verts;
            TArray<int32> Tris;
            TArray<FVector> Normals;
            TArray<FVector2D> UVs;
        };
        FShoulderBuf RuralBuf, UrbanBuf, AlpineBuf;

        constexpr double SkirtUVScale = 0.0025;
        for (int32 k = 0; k < SN - 1; ++k)
        {
            if (SubStructure[k] == TEXT("bridge") || SubStructure[k] == TEXT("tunnel")) continue;

            const FVector& C0 = SubCenters[k];
            const FVector& C1 = SubCenters[k + 1];
            if (FVector::DistSquared2D(C0, C1) < 100.0) continue;
            const FVector& R0 = SubRights[k];
            const FVector& R1 = SubRights[k + 1];
            const float HalfW0 = SubHalfW[k];
            const float HalfW1 = SubHalfW[k + 1];
            const float Cam0 = SubCamber[k];
            const float Cam1 = SubCamber[k + 1];

            const double V0Full = SubCumLenCm[k] * SkirtUVScale;
            const double SegDeltaV = (SubCumLenCm[k + 1] - SubCumLenCm[k]) * SkirtUVScale;
            const float V0 = static_cast<float>(FMath::Fmod(V0Full, 1.0));
            const float V1 = V0 + static_cast<float>(SegDeltaV);

            const bool bAlpineHere = (SubEleM[k] > 1350.0) || (SubSurface[k] == TEXT("cobblestone"));
            for (const float Side : { -1.0f, 1.0f })
            {
                const uint8 SideLc = (Side < 0.0f) ? SubLandcoverL[k] : SubLandcoverR[k];
                const bool bUrbanSide = ((SideLc & 0x04) != 0) && !bAlpineHere;
                const bool bAlpineSide = bAlpineHere || ((SideLc & 0x08) != 0);

                FShoulderBuf& Dst = bUrbanSide ? UrbanBuf : (bAlpineSide ? AlpineBuf : RuralBuf);
                const float VergeW0 = bUrbanSide ? 145.0f : ((HalfW0 < 200.0f) ? 110.0f : 140.0f);
                const float VergeW1 = bUrbanSide ? 145.0f : ((HalfW1 < 200.0f) ? 110.0f : 140.0f);
                const float VergeDrop = bUrbanSide ? 32.0f : ((HalfW0 < 200.0f) ? 34.0f : 44.0f);
                const float CurbLift = bUrbanSide ? 9.0f : 0.0f;

                const int32 SB = Dst.Verts.Num();
                Dst.Verts.Add(OffsetRoadPt(C0, R0, Side * HalfW0, Cam0) + FVector(0, 0, CurbLift));
                Dst.Verts.Add(OffsetRoadPt(C0, R0, Side * (HalfW0 + VergeW0), Cam0) - FVector(0, 0, VergeDrop));
                Dst.Verts.Add(OffsetRoadPt(C1, R1, Side * HalfW1, Cam1) + FVector(0, 0, CurbLift));
                Dst.Verts.Add(OffsetRoadPt(C1, R1, Side * (HalfW1 + VergeW1), Cam1) - FVector(0, 0, VergeDrop));

                Dst.UVs.Add(FVector2D(0.0f, V0));
                Dst.UVs.Add(FVector2D(1.0f, V0));
                Dst.UVs.Add(FVector2D(0.0f, V1));
                Dst.UVs.Add(FVector2D(1.0f, V1));
                AlpenRideMath::AddQuadUpward(Dst.Tris, Dst.Verts, SB + 0, SB + 2, SB + 1, SB + 3);
            }
        }

        auto EmitShoulder = [&](int32 SecIdx, FShoulderBuf& Buf, UMaterialInterface* Mat)
        {
            if (Buf.Verts.Num() == 0) return;
            AlpenRideMath::ComputeSmoothNormals(Buf.Verts, Buf.Tris, Buf.Normals);
            for (FVector& Nrm : Buf.Normals)
            {
                Nrm = FMath::Lerp(Nrm, FVector::UpVector, 0.92f).GetSafeNormal();
            }
            Slot.RoadMesh->CreateMeshSection_LinearColor(
                SecIdx, Buf.Verts, Buf.Tris, Buf.Normals, Buf.UVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            if (Mat) Slot.RoadMesh->SetMaterial(SecIdx, Mat);
        };
        EmitShoulder(3, RuralBuf,  GrassVergeMaterial ? GrassVergeMaterial.Get() : RetainingWallMaterial.Get());
        EmitShoulder(7, UrbanBuf,  UrbanCurbMaterial ? UrbanCurbMaterial.Get() : TunnelConcreteMaterial.Get());
        EmitShoulder(8, AlpineBuf, AlpineShoulderMaterial ? AlpineShoulderMaterial.Get() : RetainingWallMaterial.Get());
    }

    // 1b-winter. Sculpted 3D Plowed Snowbanks (Schneewaelle) — continuous stitched 7-point pillowy strip!
    if (CurrentSnowDepthM > 0.10f && Slot.SnowbankMesh)
    {
        TArray<FVector> BkVerts;
        TArray<int32> BkTris;
        TArray<FVector> BkNormals;
        TArray<FVector2D> BkUVs;

        const float BaseBankH = FMath::Clamp(22.0f + CurrentSnowDepthM * 48.0f, 22.0f, 92.0f);
        auto SampleBankH = [&](double DistM, float Side, const FVector& EdgePt, const FVector& Fwd2D) -> float
        {
            if (IsCrossJunctionAt(EdgePt, Fwd2D, 85.0f)) return 0.0f;
            const float Wave = 0.72f
                + 0.28f * FMath::Sin(static_cast<float>(DistM) * 0.085f + Side * 2.1f)
                + 0.18f * FMath::Cos(static_cast<float>(DistM) * 0.23f - Side * 1.4f)
                + 0.09f * FMath::Sin(static_cast<float>(DistM) * 0.59f + Side * 0.9f);
            return FMath::Max(16.0f, BaseBankH * Wave * (Side < 0.0f ? 0.92f : 1.08f));
        };

        constexpr int32 ProfN = 7;
        for (const float Side : { -1.0f, 1.0f })
        {
            // Precompute raw heights & smoothly round/taper noses down to 0cm over 6.5m at every junction, bridge, or tunnel!
            TArray<float> RawH;
            RawH.SetNumUninitialized(SN);
            for (int32 k = 0; k < SN; ++k)
            {
                const bool bBlocked = (SubStructure[k] == TEXT("bridge") || SubStructure[k] == TEXT("tunnel"));
                const FVector& C = SubCenters[k];
                const FVector& R = SubRights[k];
                const FVector Fwd2D = (k + 1 < SN)
                    ? (SubCenters[k + 1] - C).GetSafeNormal2D()
                    : ((k > 0) ? (C - SubCenters[k - 1]).GetSafeNormal2D() : FVector::ForwardVector);
                const FVector EdgePt = OffsetRoadPt(C, R, Side * SubHalfW[k], SubCamber[k]);
                RawH[k] = bBlocked ? 0.0f : SampleBankH(SubDistM[k], Side, EdgePt, Fwd2D);
            }

            TArray<float> TaperScale;
            TaperScale.SetNumUninitialized(SN);
            for (int32 k = 0; k < SN; ++k)
            {
                if (RawH[k] < 1.0f)
                {
                    TaperScale[k] = 0.0f;
                    continue;
                }
                double MinDistToZeroM = 1e6;
                for (int32 j = k - 1; j >= 0; --j)
                {
                    const double D = SubDistM[k] - SubDistM[j];
                    if (D > 8.0) break;
                    if (RawH[j] < 1.0f) { MinDistToZeroM = FMath::Min(MinDistToZeroM, D); break; }
                }
                for (int32 j = k + 1; j < SN; ++j)
                {
                    const double D = SubDistM[j] - SubDistM[k];
                    if (D > 8.0) break;
                    if (RawH[j] < 1.0f) { MinDistToZeroM = FMath::Min(MinDistToZeroM, D); break; }
                }
                TaperScale[k] = (MinDistToZeroM < 7.0)
                    ? FMath::SmoothStep(0.0f, 6.5f, static_cast<float>(MinDistToZeroM))
                    : 1.0f;
            }

            bool bPrevValid = false;
            int32 PrevRingBase = INDEX_NONE;

            auto EmitSnowRing = [&](
                const FVector& C, const FVector& R, float HalfW, float Cam,
                double DistM, double CumLenCm, float RawHVal, float TVal,
                bool bUrbanSide, bool bClosedEnd) -> int32
            {
                const float CurbCover = bUrbanSide ? 9.5f : 0.0f;
                const float H = bClosedEnd ? 0.0f : (RawHVal * TVal);
                // Multi-octave organic plow-chunk lateral & vertical crest roughness (eliminates smooth extruded tube look!)
                const float Df = static_cast<float>(DistM);
                const float LS = (11.0f * FMath::Sin(Df * 0.19f + Side * 1.7f)
                               + 6.5f  * FMath::Cos(Df * 0.43f - Side * 0.8f)
                               + 5.5f  * FMath::Sin(Df * 1.35f + Side * 2.9f)) * TVal;
                const float ChunkH = (7.2f * FMath::Sin(Df * 1.12f + Side * 3.1f)
                                   + 4.4f * FMath::Cos(Df * 2.65f - Side * 1.2f)
                                   + 2.8f * FMath::Sin(Df * 4.90f + Side * 0.7f)) * TVal;
                const float EdgeChunk = (5.2f * FMath::Cos(Df * 1.75f + Side * 2.2f)) * TVal;
                const float V = static_cast<float>(CumLenCm * 0.0025);
                const int32 RingBase = BkVerts.Num();
                const float CurbLiftHere = bClosedEnd ? -12.0f : (CurbCover * TVal);

                BkVerts.Add(OffsetRoadPt(C, R, Side * (HalfW - 12.0f + LS * 0.25f), Cam) + FVector(0, 0, bClosedEnd ? -14.0f : -1.5f));
                BkVerts.Add(OffsetRoadPt(C, R, Side * (HalfW + 2.0f + LS * 0.60f + EdgeChunk * 0.5f), Cam) + FVector(0, 0, CurbLiftHere + (bClosedEnd ? 0.0f : 4.0f) + FMath::Max(0.0f, H * 0.44f + ChunkH * 0.45f)));
                BkVerts.Add(OffsetRoadPt(C, R, Side * (HalfW + 26.0f + LS + EdgeChunk), Cam) + FVector(0, 0, CurbLiftHere + FMath::Max(0.0f, H * 0.88f + ChunkH * 0.90f)));
                BkVerts.Add(OffsetRoadPt(C, R, Side * (HalfW + 58.0f + LS - EdgeChunk * 0.5f), Cam) + FVector(0, 0, CurbLiftHere + FMath::Max(0.0f, H * 1.00f + ChunkH)));
                BkVerts.Add(OffsetRoadPt(C, R, Side * (HalfW + 104.0f + LS * 0.5f), Cam) + FVector(0, 0, CurbLiftHere + FMath::Max(0.0f, H * 0.72f + ChunkH * 0.55f)));
                BkVerts.Add(OffsetRoadPt(C, R, Side * (HalfW + 178.0f), Cam) + FVector(0, 0, H * 0.26f - 14.0f));
                BkVerts.Add(OffsetRoadPt(C, R, Side * (HalfW + 265.0f), Cam) - FVector(0, 0, 62.0f));
                BkUVs.Add(FVector2D(0.00f, V));
                BkUVs.Add(FVector2D(0.14f, V));
                BkUVs.Add(FVector2D(0.30f, V));
                BkUVs.Add(FVector2D(0.48f, V));
                BkUVs.Add(FVector2D(0.66f, V));
                BkUVs.Add(FVector2D(0.84f, V));
                BkUVs.Add(FVector2D(1.00f, V));

                if (bPrevValid && PrevRingBase != INDEX_NONE)
                {
                    for (int32 p = 0; p < ProfN - 1; ++p)
                    {
                        AlpenRideMath::AddQuadUpward(BkTris, BkVerts, PrevRingBase + p, RingBase + p, PrevRingBase + p + 1, RingBase + p + 1);
                    }
                }
                return RingBase;
            };

            for (int32 k = 0; k < SN; ++k)
            {
                const bool bAdjacentActive = (k > 0 && RawH[k - 1] >= 1.0f) || (k + 1 < SN && RawH[k + 1] >= 1.0f);
                const bool bEmitClosedEnd = (RawH[k] < 1.0f) && bAdjacentActive;
                if (RawH[k] < 1.0f && !bEmitClosedEnd)
                {
                    bPrevValid = false;
                    PrevRingBase = INDEX_NONE;
                    continue;
                }

                const uint8 SideLc = (Side < 0.0f) ? SubLandcoverL[k] : SubLandcoverR[k];
                const bool bUrbanSide = ((SideLc & 0x04) != 0) && (SubEleM[k] <= 1350.0) && (SubSurface[k] != TEXT("cobblestone"));

                // Fine ~2.0m intermediate snowbank subdivision between stations k-1 and k so plow chunks look sculpted!
                if (bPrevValid && k > 0)
                {
                    const double SpanM = SubDistM[k] - SubDistM[k - 1];
                    const int32 SubDivs = FMath::Clamp(FMath::FloorToInt(SpanM / 2.0), 1, 4);
                    for (int32 s = 1; s < SubDivs; ++s)
                    {
                        const float A = static_cast<float>(s) / static_cast<float>(SubDivs);
                        const FVector IC = FMath::Lerp(SubCenters[k - 1], SubCenters[k], A);
                        const FVector IR = FMath::Lerp(SubRights[k - 1], SubRights[k], A).GetSafeNormal();
                        const float IHW = FMath::Lerp(SubHalfW[k - 1], SubHalfW[k], A);
                        const float ICam = FMath::Lerp(SubCamber[k - 1], SubCamber[k], A);
                        const double IDist = FMath::Lerp(SubDistM[k - 1], SubDistM[k], static_cast<double>(A));
                        const double ICum = FMath::Lerp(SubCumLenCm[k - 1], SubCumLenCm[k], static_cast<double>(A));
                        const float IRawH = FMath::Lerp(RawH[k - 1], RawH[k], A);
                        const float IT = FMath::Lerp(TaperScale[k - 1], TaperScale[k], A);
                        PrevRingBase = EmitSnowRing(IC, IR, IHW, ICam, IDist, ICum, IRawH, IT, bUrbanSide, false);
                    }
                }

                const int32 RingBase = EmitSnowRing(
                    SubCenters[k], SubRights[k], SubHalfW[k], SubCamber[k],
                    SubDistM[k], SubCumLenCm[k], RawH[k], TaperScale[k], bUrbanSide, bEmitClosedEnd);

                // Close outgoing nose at junctions cleanly without bridging across side roads; keep grounded start nose if k+1 resumes immediately
                if (bEmitClosedEnd && bPrevValid && !(k + 1 < SN && RawH[k + 1] >= 1.0f))
                {
                    bPrevValid = false;
                    PrevRingBase = INDEX_NONE;
                }
                else
                {
                    bPrevValid = true;
                    PrevRingBase = RingBase;
                }
            }
        }

        if (BkVerts.Num() > 0)
        {
            AlpenRideMath::ComputeSmoothNormals(BkVerts, BkTris, BkNormals);
            for (FVector& Nrm : BkNormals)
            {
                Nrm = FMath::Lerp(Nrm, FVector::UpVector, 0.22f).GetSafeNormal();
            }
            Slot.SnowbankMesh->CreateMeshSection_LinearColor(
                0, BkVerts, BkTris, BkNormals, BkUVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            if (SnowbankMaterial) Slot.SnowbankMesh->SetMaterial(0, SnowbankMaterial);
        }
    }

    // 1c. Section 4: Real 3D Swiss Concrete/Stone Bridges (deck girders, curbs, parapets & support piers!)
    {
        TArray<FVector> BrVerts;
        TArray<int32> BrTris;
        TArray<FVector> BrNormals;
        TArray<FVector2D> BrUVs;

        auto AddBoxFace = [&](const FVector& A, const FVector& B, const FVector& C, const FVector& D, const FVector& OutNrm, float ULen, float VLen)
        {
            const int32 Base = BrVerts.Num();
            BrVerts.Add(A); BrVerts.Add(B); BrVerts.Add(C); BrVerts.Add(D);
            BrUVs.Add(FVector2D(0.0f, 0.0f));
            BrUVs.Add(FVector2D(ULen, 0.0f));
            BrUVs.Add(FVector2D(0.0f, VLen));
            BrUVs.Add(FVector2D(ULen, VLen));
            AlpenRideMath::AddOrientedQuad(BrTris, BrVerts, Base + 0, Base + 2, Base + 1, Base + 3, OutNrm);
        };

        double LastPierDistM = -1e9;
        for (int32 k = 0; k < SN - 1; ++k)
        {
            if (SubStructure[k] != TEXT("bridge")) continue;

            const FVector& C0 = SubCenters[k];
            const FVector& C1 = SubCenters[k + 1];
            if (FVector::DistSquared2D(C0, C1) < 100.0) continue;
            const FVector& R0 = SubRights[k];
            const FVector& R1 = SubRights[k + 1];
            const float HalfW0 = SubHalfW[k];
            const float HalfW1 = SubHalfW[k + 1];
            const float SegLen = FVector::Dist2D(C0, C1);
            if (SegLen < 20.0f) continue;

            constexpr float ParapetW = 28.0f;
            constexpr float ParapetH = 95.0f;
            constexpr float DeckDrop = 52.0f;
            const float UVAlong = SegLen * 0.004f;

            // Bridge underside slab
            AddBoxFace(
                C0 - R0 * (HalfW0 + ParapetW) - FVector(0, 0, DeckDrop),
                C0 + R0 * (HalfW0 + ParapetW) - FVector(0, 0, DeckDrop),
                C1 - R1 * (HalfW1 + ParapetW) - FVector(0, 0, DeckDrop),
                C1 + R1 * (HalfW1 + ParapetW) - FVector(0, 0, DeckDrop),
                -FVector::UpVector, 2.0f, UVAlong);

            for (const float Side : { -1.0f, 1.0f })
            {
                const FVector InBot0 = C0 + R0 * (Side * HalfW0) - FVector(0, 0, 4.0f);
                const FVector InTop0 = C0 + R0 * (Side * HalfW0) + FVector(0, 0, ParapetH);
                const FVector OutTop0 = C0 + R0 * (Side * (HalfW0 + ParapetW)) + FVector(0, 0, ParapetH);
                const FVector OutBot0 = C0 + R0 * (Side * (HalfW0 + ParapetW)) - FVector(0, 0, DeckDrop);

                const FVector InBot1 = C1 + R1 * (Side * HalfW1) - FVector(0, 0, 4.0f);
                const FVector InTop1 = C1 + R1 * (Side * HalfW1) + FVector(0, 0, ParapetH);
                const FVector OutTop1 = C1 + R1 * (Side * (HalfW1 + ParapetW)) + FVector(0, 0, ParapetH);
                const FVector OutBot1 = C1 + R1 * (Side * (HalfW1 + ParapetW)) - FVector(0, 0, DeckDrop);

                // Inner parapet face (facing roadway)
                AddBoxFace(InBot0, InTop0, InBot1, InTop1, -R0 * Side, 0.5f, UVAlong);
                // Parapet top coping
                AddBoxFace(InTop0, OutTop0, InTop1, OutTop1, FVector::UpVector, 0.25f, UVAlong);
                // Outer bridge wall + deck girder fascia
                AddBoxFace(OutBot0, OutTop0, OutBot1, OutTop1, R0 * Side, 0.8f, UVAlong);
            }

            // Concrete bridge piers every 22m extending down into valley/riverbed
            if (SubDistM[k] - LastPierDistM >= 22.0)
            {
                LastPierDistM = SubDistM[k];
                const FVector Fwd = (C1 - C0).GetSafeNormal2D();
                constexpr float PierHalfL = 55.0f;
                constexpr float PierHalfW = 42.0f;
                constexpr float PierDepth = 1500.0f;
                for (const float Side : { -0.58f, 0.58f })
                {
                    const FVector TopC = C0 + R0 * (Side * HalfW0) - FVector(0, 0, DeckDrop - 4.0f);
                    const FVector BotC = TopC - FVector(0, 0, PierDepth);
                    const FVector P00 = TopC - Fwd * PierHalfL - R0 * PierHalfW;
                    const FVector P10 = TopC + Fwd * PierHalfL - R0 * PierHalfW;
                    const FVector P11 = TopC + Fwd * PierHalfL + R0 * PierHalfW;
                    const FVector P01 = TopC - Fwd * PierHalfL + R0 * PierHalfW;
                    const FVector B00 = BotC - Fwd * PierHalfL - R0 * PierHalfW;
                    const FVector B10 = BotC + Fwd * PierHalfL - R0 * PierHalfW;
                    const FVector B11 = BotC + Fwd * PierHalfL + R0 * PierHalfW;
                    const FVector B01 = BotC - Fwd * PierHalfL + R0 * PierHalfW;
                    AddBoxFace(B00, B10, P00, P10, -R0, 0.6f, 6.0f);
                    AddBoxFace(B10, B11, P10, P11, Fwd, 0.6f, 6.0f);
                    AddBoxFace(B11, B01, P11, P01, R0, 0.6f, 6.0f);
                    AddBoxFace(B01, B00, P01, P00, -Fwd, 0.6f, 6.0f);
                }
            }
        }
        if (BrVerts.Num() > 0 && Slot.StructureMesh)
        {
            AlpenRideMath::ComputeSmoothNormals(BrVerts, BrTris, BrNormals);
            Slot.StructureMesh->CreateMeshSection_LinearColor(
                0, BrVerts, BrTris, BrNormals, BrUVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            UMaterialInterface* BridgeMat = TunnelConcreteMaterial ? TunnelConcreteMaterial.Get() : RetainingWallMaterial.Get();
            if (BridgeMat) Slot.StructureMesh->SetMaterial(0, BridgeMat);
        }
    }

    // 1d. Sections 5 & 6: Real 3D Vaulted Alpine Tunnels + Warm Overhead Emissive Ceiling Lights!
    {
        TArray<FVector> TunVerts, LightVerts;
        TArray<int32> TunTris, LightTris;
        TArray<FVector> TunNormals, LightNormals;
        TArray<FVector2D> TunUVs, LightUVs;

        constexpr int32 ArchSegs = 8;
        constexpr float WallH = 215.0f;
        constexpr float ArchRise = 285.0f;
        constexpr float ShellThick = 38.0f;
        double LastLightDistM = -1e9;

        for (int32 k = 0; k < SN - 1; ++k)
        {
            if (SubStructure[k] != TEXT("tunnel")) continue;

            const FVector& C0 = SubCenters[k];
            const FVector& C1 = SubCenters[k + 1];
            if (FVector::DistSquared2D(C0, C1) < 100.0) continue;
            const FVector& R0 = SubRights[k];
            const FVector& R1 = SubRights[k + 1];
            const float TunHW0 = SubHalfW[k] + 68.0f;
            const float TunHW1 = SubHalfW[k + 1] + 68.0f;
            const float SegLen = FVector::Dist2D(C0, C1);
            if (SegLen < 15.0f) continue;

            const float V0 = static_cast<float>(FMath::Fmod(SubCumLenCm[k] * 0.0022, 1.0));
            const float V1 = V0 + SegLen * 0.0022f;

            // Ring points: left base -> left spring -> 8-step semicircular vault -> right spring -> right base (11 pts)
            auto BuildRing = [&](const FVector& C, const FVector& R, float HW, float ExtraRadius, TArray<FVector>& OutPts)
            {
                OutPts.Reset(ArchSegs + 3);
                const float EffW = HW + ExtraRadius;
                OutPts.Add(C - R * EffW - FVector(0, 0, 22.0f));
                for (int32 a = 0; a <= ArchSegs; ++a)
                {
                    const float Theta = PI * (1.0f - static_cast<float>(a) / static_cast<float>(ArchSegs)); // PI (left) -> 0 (right)
                    const float Lat = FMath::Cos(Theta) * EffW;
                    const float Z = WallH + FMath::Sin(Theta) * (ArchRise + ExtraRadius);
                    OutPts.Add(C + R * Lat + FVector(0, 0, Z));
                }
                OutPts.Add(C + R * EffW - FVector(0, 0, 22.0f));
            };

            TArray<FVector> In0, In1, Out0, Out1;
            BuildRing(C0, R0, TunHW0, 0.0f, In0);
            BuildRing(C1, R1, TunHW1, 0.0f, In1);
            BuildRing(C0, R0, TunHW0, ShellThick, Out0);
            BuildRing(C1, R1, TunHW1, ShellThick, Out1);

            const int32 RingN = In0.Num();
            for (int32 r = 0; r < RingN - 1; ++r)
            {
                const float U0 = static_cast<float>(r) / static_cast<float>(RingN - 1) * 3.0f;
                const float U1 = static_cast<float>(r + 1) / static_cast<float>(RingN - 1) * 3.0f;

                // Inner vaulted ceiling/wall facing INWARD toward tunnel centerline
                const FVector MidIn = 0.5 * (In0[r] + In0[r + 1]);
                const FVector InwardNrm = (C0 + FVector(0, 0, WallH) - MidIn).GetSafeNormal();
                const int32 IB = TunVerts.Num();
                TunVerts.Add(In0[r]); TunVerts.Add(In0[r + 1]); TunVerts.Add(In1[r]); TunVerts.Add(In1[r + 1]);
                TunUVs.Add(FVector2D(U0, V0)); TunUVs.Add(FVector2D(U1, V0)); TunUVs.Add(FVector2D(U0, V1)); TunUVs.Add(FVector2D(U1, V1));
                AlpenRideMath::AddOrientedQuad(TunTris, TunVerts, IB + 0, IB + 2, IB + 1, IB + 3, InwardNrm);

                // Outer concrete shell facing OUTWARD (clean solid portal in Chase/Drone cameras!)
                const int32 OB = TunVerts.Num();
                TunVerts.Add(Out0[r]); TunVerts.Add(Out0[r + 1]); TunVerts.Add(Out1[r]); TunVerts.Add(Out1[r + 1]);
                TunUVs.Add(FVector2D(U0, V0)); TunUVs.Add(FVector2D(U1, V0)); TunUVs.Add(FVector2D(U0, V1)); TunUVs.Add(FVector2D(U1, V1));
                AlpenRideMath::AddOrientedQuad(TunTris, TunVerts, OB + 0, OB + 2, OB + 1, OB + 3, -InwardNrm);
            }

            // Warm overhead emissive ceiling strip light every 18m along tunnel crown!
            if (SubDistM[k] - LastLightDistM >= 18.0)
            {
                LastLightDistM = SubDistM[k];
                const FVector CrownZ(0, 0, WallH + ArchRise - 16.0f);
                const FVector L0 = C0 + CrownZ;
                const FVector L1 = C0 + (C1 - C0).GetSafeNormal() * FMath::Min(SegLen, 220.0f) + CrownZ;
                const int32 LB = LightVerts.Num();
                LightVerts.Add(L0 - R0 * 18.0f);
                LightVerts.Add(L0 + R0 * 18.0f);
                LightVerts.Add(L1 - R1 * 18.0f);
                LightVerts.Add(L1 + R1 * 18.0f);
                LightUVs.Add(FVector2D(0, 0)); LightUVs.Add(FVector2D(1, 0));
                LightUVs.Add(FVector2D(0, 1)); LightUVs.Add(FVector2D(1, 1));
                AlpenRideMath::AddOrientedQuad(LightTris, LightVerts, LB + 0, LB + 2, LB + 1, LB + 3, -FVector::UpVector);
            }
        }

        if (TunVerts.Num() > 0 && Slot.StructureMesh)
        {
            AlpenRideMath::ComputeSmoothNormals(TunVerts, TunTris, TunNormals);
            Slot.StructureMesh->CreateMeshSection_LinearColor(
                1, TunVerts, TunTris, TunNormals, TunUVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            if (TunnelConcreteMaterial) Slot.StructureMesh->SetMaterial(1, TunnelConcreteMaterial);
        }
        if (LightVerts.Num() > 0 && Slot.StructureMesh)
        {
            AlpenRideMath::ComputeSmoothNormals(LightVerts, LightTris, LightNormals);
            Slot.StructureMesh->CreateMeshSection_LinearColor(
                2, LightVerts, LightTris, LightNormals, LightUVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            if (TunnelLightMaterial) Slot.StructureMesh->SetMaterial(2, TunnelLightMaterial);
        }
    }

    // 2. Smooth Curved Weathered Swiss Road Markings (follow exact cross-slope camber!)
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
            AlpenRideMath::AddQuadUpward(T, V, B + 0, B + 2, B + 1, B + 3);
        };

        for (int32 k = 0; k < SN - 1; ++k)
        {
            const float HalfW0 = SubHalfW[k];
            const float HalfW1 = SubHalfW[k + 1];
            const float Cam0 = SubCamber[k];
            const float Cam1 = SubCamber[k + 1];
            const FString& Cls = SubRoadClass[k];
            const int32 LanesHere = SubLanes[k];
            const FString& Surf = SubSurface[k];

            const bool bDrawEdges = AlpenRideMath::HasEdgeLines(Cls, LanesHere, HalfW0, Surf);
            const bool bDrawCenter = AlpenRideMath::IsTwoLaneMarkedRoad(Cls, LanesHere, HalfW0, Surf);
            if (!bDrawEdges && !bDrawCenter) continue;

            const FVector& C0 = SubCenters[k];
            const FVector& C1 = SubCenters[k + 1];
            if (FVector::DistSquared2D(C0, C1) < 100.0) continue;
            const FVector& R0 = SubRights[k];
            const FVector& R1 = SubRights[k + 1];
            const double Dist0 = SubDistM[k];

            if (bDrawEdges)
            {
                AppendStripe(WhiteVerts, WhiteTris, WhiteUVs,
                    OffsetRoadPt(C0, R0, -(HalfW0 - 20.0f), Cam0) + FVector(0, 0, 2.2f),
                    OffsetRoadPt(C1, R1, -(HalfW1 - 20.0f), Cam1) + FVector(0, 0, 2.2f), R0, R1, 6.0f);
                AppendStripe(WhiteVerts, WhiteTris, WhiteUVs,
                    OffsetRoadPt(C0, R0, +(HalfW0 - 20.0f), Cam0) + FVector(0, 0, 2.2f),
                    OffsetRoadPt(C1, R1, +(HalfW1 - 20.0f), Cam1) + FVector(0, 0, 2.2f), R0, R1, 6.0f);
            }

            if (bDrawCenter && FMath::Fmod(Dist0, 9.0) < 3.6)
            {
                AppendStripe(WhiteVerts, WhiteTris, WhiteUVs,
                    C0 + FVector(0, 0, 6.8f),
                    C1 + FVector(0, 0, 6.8f), R0, R1, 5.8f);
            }

            if (bDrawCenter && HalfW0 >= 320.0f && FMath::Fmod(Dist0, 4.5) < 2.2)
            {
                AppendStripe(YellowVerts, YellowTris, YellowUVs,
                    OffsetRoadPt(C0, R0, HalfW0 - 115.0f, Cam0) + FVector(0, 0, 5.0f),
                    OffsetRoadPt(C1, R1, HalfW1 - 115.0f, Cam1) + FVector(0, 0, 5.0f), R0, R1, 6.5f);
            }
        }

        if (WhiteVerts.Num() > 0)
        {
            AlpenRideMath::ComputeSmoothNormals(WhiteVerts, WhiteTris, WhiteNormals);
            Slot.MarkingsMesh->CreateMeshSection_LinearColor(
                0, WhiteVerts, WhiteTris, WhiteNormals, WhiteUVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            if (WhitePaintMaterial) Slot.MarkingsMesh->SetMaterial(0, WhitePaintMaterial);
        }
        if (YellowVerts.Num() > 0)
        {
            AlpenRideMath::ComputeSmoothNormals(YellowVerts, YellowTris, YellowNormals);
            Slot.MarkingsMesh->CreateMeshSection_LinearColor(
                1, YellowVerts, YellowTris, YellowNormals, YellowUVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            if (YellowPaintMaterial) Slot.MarkingsMesh->SetMaterial(1, YellowPaintMaterial);
        }
    }
}

void AAlpenRideRoadBuilderActor::RebuildRoadsideFurniture()
{
    const int32 N = CachedRoadCenters.Num();
    if (N < 2 || CurrentRoute.Stations.Num() != N) return;

    const int32 CenterIdx = FindStationIndexNearDist(LastRiderDistanceM);
    const double RiderD = CurrentRoute.Stations[CenterIdx].DistanceM;
    const double MinDistM = FMath::Max(0.0, RiderD - 350.0);
    const double MaxDistM = RiderD + 1600.0;

    int32 StartIdx = FindStationIndexNearDist(MinDistM);
    int32 EndIdx = FindStationIndexNearDist(MaxDistM);
    StartIdx = FMath::Clamp(StartIdx, 0, N - 1);
    EndIdx = FMath::Clamp(EndIdx, StartIdx, N - 1);

    TArray<FTransform> BollardXforms;
    TArray<FTransform> RailPostXforms;
    TArray<FTransform> RailBeamXforms;
    TArray<FTransform> FencePostXforms;
    TArray<FTransform> FenceRailXforms;
    TArray<FTransform> StoneWallXforms;
    TArray<FTransform> VeloPostXforms;
    TArray<FTransform> VeloPlateXforms;
    TArray<FTransform> KmStoneXforms;
    TArray<FTransform> StreetlightXforms;
    TArray<FTransform> SnowPoleXforms;
    TArray<FTransform> GritBoxXforms;
    TArray<FTransform> AvFenceXforms;
    TArray<FTransform> IcicleXforms;
    TArray<FTransform> SnowClodXforms;
    TArray<FTransform> DryGrassXforms;
    TArray<FTransform> WanderwegXforms;
    TArray<FTransform> PostAutoXforms;
    TArray<FTransform> FountainXforms;
    TArray<FTransform> OrtstafelXforms;
    TArray<FTransform> LampPoolXforms;

    double LastBollardDistM = -1000.0;
    double LastStreetlightDistM = -1000.0;
    double LastSnowPoleDistM = -1000.0;
    double LastGritBoxDistM = -1000.0;
    double LastAvFenceDistM = -1000.0;
    double LastWanderwegDistM = -1000.0;
    double LastPostAutoDistM = -1000.0;
    double LastFountainDistM = -1000.0;
    double LastOrtstafelDistM = -1000.0;
    int32 LastVelolandBlock = -1;
    int32 LastKmStoneBlock = -1;

    const bool bSculptedFurniture = RoadsideBollards && RoadsideBollards->GetStaticMesh()
        && RoadsideBollards->GetStaticMesh()->GetName().Contains(TEXT("Leitpfosten"));

    UWorld* World = GetWorld();
    FCollisionQueryParams FenceQP(SCENE_QUERY_STAT(AlpenRideFenceGround), true, this);
    FenceQP.bReturnPhysicalMaterial = false;
    FVector PrevFenceGround[2] = { FVector::ZeroVector, FVector::ZeroVector };
    bool bHasPrevFence[2] = { false, false };

    for (int32 i = StartIdx; i <= EndIdx; ++i)
    {
        const FVector& C = CachedRoadCenters[i];
        const FVector& R = CachedRoadRights[i];
        const FAlpenRideStation& St = CurrentRoute.Stations[i];
        const float HalfW = FMath::Max(115.0f, St.RoadWidthM * 50.0f);
        const double StDistM = St.DistanceM;
        const bool bIsBridgeOrTunnel = (St.Structure == TEXT("tunnel") || St.Structure == TEXT("bridge"));

        // 1. Sculpted Swiss Retro-Reflective Leitpfosten (~38m on marked 2-lane roads, skipped in bridges/tunnels)
        if (!bIsBridgeOrTunnel && AlpenRideMath::HasSwissBollards(St.RoadClass, St.Lanes, HalfW, St.Surface) && StDistM - LastBollardDistM >= 38.0)
        {
            LastBollardDistM = StDistM;
            const FVector Fwd2D = (i + 1 < N) ? (CachedRoadCenters[i + 1] - C).GetSafeNormal2D() : FVector::ForwardVector;
            const FRotator PostRot = Fwd2D.Rotation();
            for (const float Side : { -1.0f, 1.0f })
            {
                const FVector BasePos = C + R * ((HalfW + 46.0f) * Side);
                if (!IsNearAnySideRoad(BasePos, 240.0f))
                {
                    if (bSculptedFurniture)
                    {
                        BollardXforms.Add(FTransform(PostRot, BasePos - FVector(0, 0, 8.0f), FVector(1.0f)));
                    }
                    else
                    {
                        BollardXforms.Add(FTransform(FRotator::ZeroRotator, BasePos + FVector(0, 0, 42.0f), FVector(0.10f, 0.10f, 0.86f)));
                    }
                }
            }
        }

        // 1b. Urban Swiss Streetlights (~38m along towns/villages with auto dusk/night 3000K luminaire glow!)
        if (!bIsBridgeOrTunnel && St.ElevationM < 1550.0 && ((St.LandcoverLeft & 0x04) != 0 || (St.LandcoverRight & 0x04) != 0) && StDistM - LastStreetlightDistM >= 38.0)
        {
            LastStreetlightDistM = StDistM;
            const FVector Fwd2D = (i + 1 < N) ? (CachedRoadCenters[i + 1] - C).GetSafeNormal2D() : FVector::ForwardVector;
            const float LampSide = ((St.LandcoverRight & 0x04) != 0) ? 1.0f : -1.0f;
            const FVector LampBase = C + R * ((HalfW + 130.0f) * LampSide);
            if (!IsNearAnySideRoad(LampBase, 260.0f))
            {
                // Mesh arm extends +Y: on right side (+1), face -Fwd so +Y points inward across roadway; on left side (-1), face +Fwd!
                const FRotator LampRot = (LampSide > 0.0f) ? (-Fwd2D).Rotation() : Fwd2D.Rotation();
                StreetlightXforms.Add(FTransform(LampRot, LampBase - FVector(0, 0, 12.0f), FVector(1.0f)));
                // Warm translucent ground light pool directly under the streetlight luminaire (glows at dusk/night via SnowParams.w)
                const FVector PoolPos = C + R * (LampSide * FMath::Max(40.0f, HalfW * 0.45f)) + FVector(0, 0, 6.0f);
                LampPoolXforms.Add(FTransform(FRotator::ZeroRotator, PoolPos, FVector(6.4f, 6.4f, 1.0f)));
            }
        }

        // 1g. Non-Winter Phase 3 Swiss Village Vernacular: Ortstafeln, PostAuto Haltestellen, Dorfbrunnen & Wanderweg posts!
        if (!bIsBridgeOrTunnel)
        {
            const bool bUrbanHere = ((St.LandcoverLeft & 0x04) != 0 || (St.LandcoverRight & 0x04) != 0) && St.ElevationM < 1550.0;
            const bool bUrbanPrev = (i > 0) && (((CurrentRoute.Stations[i - 1].LandcoverLeft & 0x04) != 0) || ((CurrentRoute.Stations[i - 1].LandcoverRight & 0x04) != 0));
            const FVector Fwd2D = (i + 1 < N) ? (CachedRoadCenters[i + 1] - C).GetSafeNormal2D() : FVector::ForwardVector;

            // Blue Swiss village entry Ortstafel at village thresholds (or spaced cleanly inside long urban routes)
            if (bUrbanHere && ((!bUrbanPrev && StDistM - LastOrtstafelDistM >= 550.0) || (StDistM - LastOrtstafelDistM >= 1350.0)))
            {
                const FVector SignPos = C + R * (HalfW + 108.0f);
                if (!IsNearAnySideRoad(SignPos, 240.0f) && !IsPointInOrNearWater(SignPos, 250.0f))
                {
                    LastOrtstafelDistM = StDistM;
                    OrtstafelXforms.Add(FTransform((-Fwd2D).Rotation(), SignPos - FVector(0, 0, 10.0f), FVector(1.0f)));
                }
            }

            // Iconic yellow Swiss PostAuto bus shelter (Haltestelle) along village streets
            if (bUrbanHere && StDistM - LastPostAutoDistM >= 460.0)
            {
                const float ShSide = ((St.LandcoverLeft & 0x04) != 0 && (FMath::FloorToInt(StDistM / 460.0) % 2 == 1)) ? -1.0f : 1.0f;
                const FVector ShPos = C + R * (ShSide * (HalfW + 245.0f));
                if (!IsNearAnySideRoad(ShPos, 320.0f) && !IsTooCloseToAnyRoad(ShPos, i, 150.0f) && !IsPointInOrNearWater(ShPos, 360.0f))
                {
                    LastPostAutoDistM = StDistM;
                    PostAutoXforms.Add(FTransform((-R * ShSide).Rotation(), ShPos - FVector(0, 0, 10.0f), FVector(1.0f)));
                }
            }

            // Traditional carved granite Swiss Dorfbrunnen village fountain (staggered away from bus shelters)
            if (bUrbanHere && StDistM - LastFountainDistM >= 520.0 && FMath::Abs(StDistM - LastPostAutoDistM) > 95.0)
            {
                const float FtnSide = ((St.LandcoverLeft & 0x04) != 0) ? -1.0f : 1.0f;
                const FVector FtnPos = C + R * (FtnSide * (HalfW + 195.0f));
                if (!IsNearAnySideRoad(FtnPos, 280.0f) && !IsTooCloseToAnyRoad(FtnPos, i, 130.0f) && !IsPointInOrNearWater(FtnPos, 320.0f))
                {
                    LastFountainDistM = StDistM;
                    FountainXforms.Add(FTransform((-R * FtnSide).Rotation(), FtnPos - FVector(0, 0, 8.0f), FVector(1.0f)));
                }
            }

            // Classic Swiss yellow Wanderweg / red-white-red Bergwanderweg hiking signpost along rural trails & pass climbs
            if (StDistM >= 80.0 && StDistM - LastWanderwegDistM >= 360.0)
            {
                const float WSide = (FMath::FloorToInt(StDistM / 360.0) % 2 == 0) ? 1.0f : -1.0f;
                const FVector WPos = C + R * (WSide * (HalfW + 96.0f));
                if (!IsNearAnySideRoad(WPos, 210.0f) && !IsPointInOrNearWater(WPos, 220.0f))
                {
                    LastWanderwegDistM = StDistM;
                    WanderwegXforms.Add(FTransform((-Fwd2D).Rotation(), WPos - FVector(0, 0, 10.0f), FVector(1.0f)));
                }
            }
        }

        // 1c. Authentic 3.2m orange/black Swiss Schneepfaehle (>= 1,500m OR whenever SnowDepthM > 0.25m!)
        if (!bIsBridgeOrTunnel && (St.ElevationM >= 1500.0 || CurrentSnowDepthM > 0.25f) && StDistM - LastSnowPoleDistM >= 42.0)
        {
            LastSnowPoleDistM = StDistM;
            const FVector Fwd2D = (i + 1 < N) ? (CachedRoadCenters[i + 1] - C).GetSafeNormal2D() : FVector::ForwardVector;
            const FRotator PoleRot = Fwd2D.Rotation();
            for (const float Side : { -1.0f, 1.0f })
            {
                const FVector PoleBase = C + R * ((HalfW + 64.0f) * Side);
                if (!IsCrossJunctionAt(PoleBase, Fwd2D, 65.0f))
                {
                    SnowPoleXforms.Add(FTransform(PoleRot, PoleBase + FVector(0, 0, -6.0f), FVector(1.38f, 1.38f, 1.0f)));
                }
            }
        }

        // 1d. Classic green Swiss Splittkiste grit/salt boxes (~420m near winter roads & mountain passes!)
        if (!bIsBridgeOrTunnel && (CurrentSnowDepthM > 0.12f || St.ElevationM >= 1200.0) && StDistM - LastGritBoxDistM >= 420.0)
        {
            LastGritBoxDistM = StDistM;
            const float Side = (FMath::FloorToInt(StDistM / 420.0) % 2 == 0) ? 1.0f : -1.0f;
            const FVector Fwd2D = (i + 1 < N) ? (CachedRoadCenters[i + 1] - C).GetSafeNormal2D() : FVector::ForwardVector;
            const FVector BoxBase = C + R * ((HalfW + 178.0f) * Side);
            if (!IsCrossJunctionAt(BoxBase, Fwd2D, 110.0f) && !IsTooCloseToAnyRoad(BoxBase, i, 90.0f))
            {
                // Front (+X) faces inward toward road center!
                const FRotator BoxRot = (-R * Side).Rotation();
                GritBoxXforms.Add(FTransform(BoxRot, BoxBase - FVector(0, 0, 12.0f), FVector(1.0f)));
            }
        }

        // 1e. High-Alpine Lawinenverbauungen (avalanche snow-retention bridges on steep slopes >= 1,550m!)
        if (World && !bIsBridgeOrTunnel && St.ElevationM >= 1550.0 && StDistM >= RiderD - 60.0 && StDistM <= RiderD + 520.0 && StDistM - LastAvFenceDistM >= 22.0)
        {
            LastAvFenceDistM = StDistM;
            for (const float Side : { -1.0f, 1.0f })
            {
                const FVector Probe = C + R * (Side * (HalfW + 1850.0f));
                FHitResult Hit;
                if (AlpenRideMath::TraceVisibleTerrain(World, ACesium3DTileset::StaticClass(), Probe + FVector(0, 0, 6000.0), Probe - FVector(0, 0, 3000.0), C.Z + 800.0, 2600.0, FenceQP, Hit)
                    && Hit.Location.Z > C.Z + 380.0
                    && Hit.ImpactNormal.Z < 0.86f
                    && Hit.ImpactNormal.Z > 0.35f)
                {
                    const FVector DownhillXY(-R.X * Side, -R.Y * Side, 0.0);
                    AvFenceXforms.Add(FTransform(DownhillXY.GetSafeNormal().Rotation(), Hit.Location - FVector(0, 0, 15.0f), FVector(1.0f)));
                }
            }
        }

        // 1f. Phase 2 hanging Alpine icicle clusters on tunnel portals & bridge parapets in freezing snow!
        if (CurrentSnowDepthM > 0.10f && i > 0 && i + 1 < N)
        {
            const bool bIsTunnel = (St.Structure == TEXT("tunnel"));
            const bool bPrevTunnel = (CurrentRoute.Stations[i - 1].Structure == TEXT("tunnel"));
            const bool bNextTunnel = (CurrentRoute.Stations[i + 1].Structure == TEXT("tunnel"));
            const bool bTunnelPortal = bIsTunnel && (!bPrevTunnel || !bNextTunnel);
            if (bTunnelPortal)
            {
                const FVector Fwd2D = (CachedRoadCenters[i + 1] - C).GetSafeNormal2D();
                const FRotator PortRot = Fwd2D.Rotation();
                for (float LatFrac = -0.65f; LatFrac <= 0.65f; LatFrac += 0.43f)
                {
                    const FVector CrownPt = C + R * (LatFrac * HalfW) + FVector(0, 0, 465.0f - FMath::Abs(LatFrac) * 95.0f);
                    IcicleXforms.Add(FTransform(PortRot, CrownPt, FVector(1.0f, 1.0f, 1.15f)));
                }
            }
            else if (St.Structure == TEXT("bridge") && FMath::Fmod(StDistM, 8.0) < 4.5)
            {
                const FVector Fwd2D = (CachedRoadCenters[i + 1] - C).GetSafeNormal2D();
                const FRotator BridgeRot = Fwd2D.Rotation();
                for (const float Side : { -1.0f, 1.0f })
                {
                    const FVector LipPt = C + R * (Side * (HalfW + 30.0f)) - FVector(0, 0, 48.0f);
                    IcicleXforms.Add(FTransform(BridgeRot, LipPt, FVector(0.85f, 0.85f, 0.65f)));
                }
            }
        }

        // 1f-ultra. Snow Ultra Improvement #2: Scattered crusty plowed snow clods & frost-tipped dry winter grass stalks!
        if (!bIsBridgeOrTunnel && CurrentSnowDepthM > 0.10f && StDistM >= RiderD - 60.0 && StDistM <= RiderD + 220.0)
        {
            const FVector Fwd2D = (i + 1 < N) ? (CachedRoadCenters[i + 1] - C).GetSafeNormal2D() : FVector::ForwardVector;
            const uint32 H = static_cast<uint32>(i * 2654435761u ^ 0x9e3779b9u);
            const float BankH = FMath::Clamp(22.0f + CurrentSnowDepthM * 48.0f, 22.0f, 92.0f);
            for (const float Side : { -1.0f, 1.0f })
            {
                const uint32 SH = H ^ (Side > 0.0f ? 0x517cc1b7u : 0x27d4eb2du);
                const FVector EdgePt = C + R * (Side * HalfW);
                if (IsCrossJunctionAt(EdgePt, Fwd2D, 110.0f)) continue;

                // Crusty snowplow clods scattered along gutter toe & snowbank shoulder (~every 1-2 stations)
                if ((SH & 3u) != 0u)
                {
                    const float LatOff = HalfW + 6.0f + static_cast<float>((SH >> 4) & 63u) * 1.45f;
                    const float ZOff = (LatOff < HalfW + 22.0f) ? 4.0f : (BankH * 0.42f);
                    const float Sc = 0.62f + static_cast<float>((SH >> 12) & 31u) / 31.0f * 0.85f;
                    const float Yaw = static_cast<float>((SH >> 18) & 255u) * 1.41f;
                    const FVector ClodPos = C + R * (Side * LatOff) + FVector(0.0, 0.0, ZOff);
                    SnowClodXforms.Add(FTransform(FRotator(0.0f, Yaw, 0.0f), ClodPos, FVector(Sc, Sc * 0.88f, Sc * 0.72f)));
                }

                // Dormant frost-tipped dry winter grass poking naturally out of rural snowbank outer flanks!
                const uint8 SideLc = (Side < 0.0f) ? St.LandcoverLeft : St.LandcoverRight;
                const bool bUrbanHere = ((SideLc & 0x04) != 0);
                if (!bUrbanHere && St.ElevationM < 1750.0 && ((SH >> 2) & 3u) == 0u)
                {
                    const float LatOff = HalfW + 95.0f + static_cast<float>((SH >> 8) & 63u) * 2.1f;
                    const float Yaw = static_cast<float>((SH >> 16) & 255u) * 1.41f;
                    const float Sc = 0.78f + static_cast<float>((SH >> 24) & 15u) / 15.0f * 0.55f;
                    const FVector GrassPos = C + R * (Side * LatOff) + FVector(0.0, 0.0, BankH * 0.45f - 8.0f);
                    DryGrassXforms.Add(FTransform(FRotator(0.0f, Yaw, 0.0f), GrassPos, FVector(Sc)));
                }
            }
        }

        // 2. Red & White Veloland Schweiz Cycling Signposts every ~1.2 km (#5!)
        if (!bIsBridgeOrTunnel && StDistM >= 150.0)
        {
            const int32 VeloBlock = FMath::FloorToInt(StDistM / 1200.0);
            if (VeloBlock != LastVelolandBlock && FMath::Fmod(StDistM, 1200.0) < 28.0)
            {
                LastVelolandBlock = VeloBlock;
                const FVector SignBase = C + R * (HalfW + 92.0f);
                if (!IsNearAnySideRoad(SignBase, 260.0f))
                {
                    const FVector Fwd = (i + 1 < N) ? (CachedRoadCenters[i + 1] - C).GetSafeNormal2D() : FVector::ForwardVector;
                    const FRotator SignRot = (-Fwd).Rotation(); // Face oncoming cyclist!
                    VeloPostXforms.Add(FTransform(FRotator::ZeroRotator, SignBase + FVector(0, 0, 102.0f), FVector(0.055f, 0.055f, 2.05f)));
                    VeloPlateXforms.Add(FTransform(SignRot, SignBase + FVector(0, 0, 192.0f), FVector(0.035f, 0.44f, 0.34f)));
                }
            }
        }

        // 3. Swiss White Kilometer Stones every 1.0 km (#5!)
        if (!bIsBridgeOrTunnel && StDistM >= 500.0)
        {
            const int32 KmBlock = FMath::FloorToInt(StDistM / 1000.0);
            if (KmBlock != LastKmStoneBlock && FMath::Fmod(StDistM, 1000.0) < 25.0)
            {
                LastKmStoneBlock = KmBlock;
                const FVector StoneBase = C + R * (HalfW + 64.0f);
                if (!IsNearAnySideRoad(StoneBase, 240.0f))
                {
                    const FVector Fwd = (i + 1 < N) ? (CachedRoadCenters[i + 1] - C).GetSafeNormal2D() : FVector::ForwardVector;
                    if (bSculptedFurniture)
                    {
                        KmStoneXforms.Add(FTransform(Fwd.Rotation(), StoneBase - FVector(0, 0, 6.0f), FVector(1.0f)));
                    }
                    else
                    {
                        KmStoneXforms.Add(FTransform(Fwd.Rotation(), StoneBase + FVector(0, 0, 26.0f), FVector(0.22f, 0.32f, 0.62f)));
                    }
                }
            }
        }

        // 4. High-Pass Granite Dry-Stone Parapet Walls (>1,100m, e.g. Via Tremola & Swiss Alpine Passes!) (#5!)
        if (i < EndIdx &&
            St.ElevationM > 1100.0 &&
            !bIsBridgeOrTunnel &&
            StDistM >= RiderD - 140.0 &&
            StDistM <= RiderD + 420.0)
        {
            const FVector& C1 = CachedRoadCenters[i + 1];
            const FVector Seg = C1 - C;
            const float SegLen = Seg.Size();
            if (SegLen >= 100.0f && SegLen <= 2500.0f)
            {
                const FRotator SegRot = Seg.Rotation();
                if (St.Surface == TEXT("cobblestone") || St.ElevationM > 1550.0)
                {
                    // Iconic Swiss Alpine pass dry-stone parapet wall along outer shoulder!
                    const FVector P0 = C + R * (HalfW + 38.0f);
                    const FVector P1 = C1 + CachedRoadRights[i + 1] * (HalfW + 38.0f);
                    if (!IsNearAnySideRoad(P0, 260.0f) && !IsNearAnySideRoad(P1, 260.0f))
                    {
                        if (bSculptedFurniture)
                        {
                            const FVector Mid = 0.5 * (P0 + P1) - FVector(0, 0, 10.0f);
                            StoneWallXforms.Add(FTransform(SegRot, Mid, FVector(SegLen * 0.0102f, 1.0f, 1.0f)));
                        }
                        else
                        {
                            const FVector Mid = 0.5 * (P0 + P1) + FVector(0, 0, 32.0f);
                            StoneWallXforms.Add(FTransform(SegRot, Mid, FVector(SegLen * 0.0102f, 0.42f, 0.82f)));
                        }
                    }
                }
                else if (St.ElevationM > 1350.0)
                {
                    // Corrugated W-beam galvanized guardrail on modern alpine pass stretches
                    const FVector P0 = C + R * (HalfW + 34.0f);
                    const FVector P1 = C1 + CachedRoadRights[i + 1] * (HalfW + 34.0f);
                    if (!IsNearAnySideRoad(P0, 260.0f) && !IsNearAnySideRoad(P1, 260.0f))
                    {
                        const FVector Mid = 0.5 * (P0 + P1) + FVector(0, 0, 56.0f);
                        if (bSculptedFurniture)
                        {
                            RailBeamXforms.Add(FTransform(SegRot, Mid, FVector(SegLen * 0.01f, 1.0f, 1.0f)));
                            RailPostXforms.Add(FTransform(SegRot, P0 - FVector(0, 0, 6.0f), FVector(1.0f)));
                        }
                        else
                        {
                            RailBeamXforms.Add(FTransform(SegRot, Mid, FVector(SegLen * 0.01f, 0.08f, 0.24f)));
                            RailPostXforms.Add(FTransform(FRotator::ZeroRotator, P0 + FVector(0, 0, 34.0f), FVector(0.08f, 0.08f, 0.72f)));
                        }
                    }
                }
            }
        }

        // 5. Delicate Swiss Agricultural Wire Fence (<1,350m rural meadows)
        if (World &&
            St.ElevationM < 1350.0 &&
            !bIsBridgeOrTunnel &&
            StDistM >= RiderD - 80.0 &&
            StDistM <= RiderD + 240.0)
        {
            const int32 BlockIdx = static_cast<int32>(FMath::FloorToDouble(StDistM / 420.0));
            const double InBlock = FMath::Fmod(StDistM, 420.0);
            const bool bFenceSpan = (InBlock >= 40.0 && InBlock <= 165.0);
            const int32 SideSlot = (BlockIdx & 1);
            const float Side = (SideSlot == 0) ? -1.0f : 1.0f;

            if (bFenceSpan)
            {
                const FVector Probe = C + R * (Side * (HalfW + 140.0f));
                FHitResult Hit;
                if (!IsTooCloseToAnyRoad(Probe, i, 95.0f) &&
                    AlpenRideMath::TraceVisibleTerrain(World, ACesium3DTileset::StaticClass(), Probe + FVector(0, 0, 4000.0), Probe - FVector(0, 0, 4000.0), C.Z, 240.0, FenceQP, Hit) &&
                    Hit.ImpactNormal.Z > 0.80f)
                {
                    FencePostXforms.Add(FTransform(FRotator::ZeroRotator, Hit.Location + FVector(0, 0, 38.0f), FVector(0.045f, 0.045f, 0.96f)));
                    if (bHasPrevFence[SideSlot])
                    {
                        const FVector Seg = Hit.Location - PrevFenceGround[SideSlot];
                        const float SegLen = Seg.Size();
                        if (SegLen >= 180.0f && SegLen <= 1600.0f && FMath::Abs(Seg.Z) < 150.0f)
                        {
                            const FRotator SegRot = Seg.Rotation();
                            const FVector Mid = 0.5 * (PrevFenceGround[SideSlot] + Hit.Location);
                            FenceRailXforms.Add(FTransform(SegRot, Mid + FVector(0, 0, 74.0f), FVector(SegLen * 0.01f, 0.014f, 0.014f)));
                            FenceRailXforms.Add(FTransform(SegRot, Mid + FVector(0, 0, 42.0f), FVector(SegLen * 0.01f, 0.014f, 0.014f)));
                            FencePostXforms.Add(FTransform(FRotator::ZeroRotator, Mid + FVector(0, 0, 38.0f), FVector(0.045f, 0.045f, 0.96f)));
                        }
                    }
                    PrevFenceGround[SideSlot] = Hit.Location;
                    bHasPrevFence[SideSlot] = true;
                }
                else
                {
                    bHasPrevFence[SideSlot] = false;
                }
            }
            else
            {
                bHasPrevFence[0] = false;
                bHasPrevFence[1] = false;
            }
        }
    }

    auto ApplyISM = [](UInstancedStaticMeshComponent* Comp, const TArray<FTransform>& Xforms)
    {
        if (!Comp) return;
        Comp->ClearInstances();
        if (Xforms.Num() > 0) Comp->AddInstances(Xforms, false);
    };

    ApplyISM(RoadsideBollards, BollardXforms);
    ApplyISM(GuardrailPosts, RailPostXforms);
    ApplyISM(GuardrailBeams, RailBeamXforms);
    ApplyISM(FencePosts, FencePostXforms);
    ApplyISM(FenceRails, FenceRailXforms);
    ApplyISM(PassStoneWalls, StoneWallXforms);
    ApplyISM(VelolandPosts, VeloPostXforms);
    ApplyISM(VelolandPlates, VeloPlateXforms);
    ApplyISM(KilometerStones, KmStoneXforms);
    ApplyISM(Streetlights, StreetlightXforms);
    ApplyISM(SnowPoles, SnowPoleXforms);
    ApplyISM(GritBoxes, GritBoxXforms);
    ApplyISM(AvalancheFences, AvFenceXforms);
    ApplyISM(IcicleClusters, IcicleXforms);
    ApplyISM(SnowClods, SnowClodXforms);
    ApplyISM(WinterDryGrass, DryGrassXforms);
    ApplyISM(WanderwegPosts, WanderwegXforms);
    ApplyISM(PostAutoShelters, PostAutoXforms);
    ApplyISM(VillageFountains, FountainXforms);
    ApplyISM(OrtstafelSigns, OrtstafelXforms);
    ApplyISM(StreetlampPools, LampPoolXforms);
    if (CurrentSnowDepthM > 0.10f)
    {
        static int32 sLastPoles = -1, sLastGrit = -1, sLastAv = -1;
        static float sLastDepth = -1.0f;
        static int32 sLastKmTenths = -1;
        const int32 KmTenths = FMath::RoundToInt(RiderD * 0.01);
        if (SnowPoleXforms.Num() != sLastPoles || GritBoxXforms.Num() != sLastGrit || AvFenceXforms.Num() != sLastAv
            || FMath::Abs(CurrentSnowDepthM - sLastDepth) > 0.05f || FMath::Abs(KmTenths - sLastKmTenths) >= 2)
        {
            sLastPoles = SnowPoleXforms.Num();
            sLastGrit = GritBoxXforms.Num();
            sLastAv = AvFenceXforms.Num();
            sLastDepth = CurrentSnowDepthM;
            sLastKmTenths = KmTenths;
            UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Winter furniture @ %.2fkm (snow=%.2fm): poles=%d gritBoxes=%d avFences=%d"),
                RiderD * 0.001, CurrentSnowDepthM, SnowPoleXforms.Num(), GritBoxXforms.Num(), AvFenceXforms.Num());
        }
    }
}

void AAlpenRideRoadBuilderActor::GroundRoadNearRider()
{
    UWorld* World = GetWorld();
    const int32 N = CachedRoadCenters.Num();
    if (!World || N < 2 || CurrentRoute.Stations.Num() != N) return;

    const int32 CenterIdx = FindStationIndexNearDist(LastRiderDistanceM);
    const double MinGroundDistM = FMath::Max(0.0, CurrentRoute.Stations[CenterIdx].DistanceM - 120.0);
    const double MaxGroundDistM = CurrentRoute.Stations[CenterIdx].DistanceM + 380.0;

    int32 GStart = CenterIdx;
    while (GStart > 0 && CurrentRoute.Stations[GStart].DistanceM > MinGroundDistM) --GStart;
    int32 GEnd = CenterIdx;
    while (GEnd < N - 1 && CurrentRoute.Stations[GEnd].DistanceM < MaxGroundDistM) ++GEnd;

    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideRoadGround), true, this);
    QueryParams.bReturnPhysicalMaterial = false;

    const double MaxGlobalDevCm = CurrentRoute.bIsSwiss ? 1600.0 : 3500.0;
    const double MaxNeighborStepDevCm = CurrentRoute.bIsSwiss ? 320.0 : 900.0;

    constexpr int32 MaxTraces = 40;
    int32 TracesUsed = 0;
    int32 NewlyGrounded = 0;
    int32 SignificantChanges = 0;
    int32 RejectedCoarse = 0;
    double SumDevCm = 0.0;
    double MaxAbsDevCm = 0.0;
    int32 MinChanged = N;
    int32 MaxChanged = -1;

    auto TraceTerrainZ = [&](const FVector& Pt, double ExpectedZ, double ToleranceCm, bool bRequireGentleNormal, double& OutZ) -> bool
    {
        ++TracesUsed;
        const FVector Start(Pt.X, Pt.Y, ExpectedZ + 8000.0);
        const FVector End(Pt.X, Pt.Y, ExpectedZ - 8000.0);
        bool bSawAnyTilesetHit = false;
        FHitResult BestHit;
        if (AlpenRideMath::TraceVisibleTerrain(
                World, ACesium3DTileset::StaticClass(), Start, End, ExpectedZ, ToleranceCm, QueryParams, BestHit,
                bRequireGentleNormal, &bSawAnyTilesetHit))
        {
            OutZ = BestHit.Location.Z;
            return true;
        }
        if (bSawAnyTilesetHit) ++RejectedCoarse;
        return false;
    };

    auto GroundStation = [&](int32 i, bool bForceRefresh)
    {
        if (i < GStart || i > GEnd || TracesUsed >= MaxTraces) return;
        const bool bIsClose = FMath::Abs(CurrentRoute.Stations[i].DistanceM - CurrentRoute.Stations[CenterIdx].DistanceM) <= 260.0;
        const uint8 DesiredStage = bIsClose ? 2 : 1;
        if (!bForceRefresh && StationGrounded[i] >= DesiredStage) return;

        const FVector& Cur = CachedRoadCenters[i];
        const FVector& R = CachedRoadRights[i];
        const float SampleHalfW = FMath::Max(105.0f, CurrentRoute.Stations[i].RoadWidthM * 46.0f);
        const double RefZ = CachedRawRoadZ[i];

        double LocalOffset = 0.0;
        bool bHasNeighborOffset = false;
        if (i > 0 && StationGrounded[i - 1] > 0)
        {
            LocalOffset = CachedRoadCenters[i - 1].Z - CachedRawRoadZ[i - 1];
            bHasNeighborOffset = true;
        }
        else if (i + 1 < N && StationGrounded[i + 1] > 0)
        {
            LocalOffset = CachedRoadCenters[i + 1].Z - CachedRawRoadZ[i + 1];
            bHasNeighborOffset = true;
        }
        else if (bHasGroundOffset)
        {
            LocalOffset = LastGroundOffsetCm;
            bHasNeighborOffset = true;
        }
        const double ExpectedZ = RefZ + FMath::Clamp(LocalOffset, -MaxGlobalDevCm, MaxGlobalDevCm);
        const double TraceTolCm = bHasNeighborOffset ? MaxNeighborStepDevCm : MaxGlobalDevCm;

        double CenterZ = 0.0;
        if (!TraceTerrainZ(Cur, ExpectedZ, TraceTolCm, false, CenterZ)) return;

        double MaxFloorZ = CenterZ;
        double LeftZ = CenterZ, RightZ = CenterZ;
        bool bGotLeft = false, bGotRight = false;
        if (TraceTerrainZ(Cur - R * SampleHalfW, CenterZ, 260.0, true, LeftZ))
        {
            bGotLeft = true;
            MaxFloorZ = FMath::Max(MaxFloorZ, FMath::Min(LeftZ, CenterZ + 65.0));
        }
        if (TraceTerrainZ(Cur + R * SampleHalfW, CenterZ, 260.0, true, RightZ))
        {
            bGotRight = true;
            MaxFloorZ = FMath::Max(MaxFloorZ, FMath::Min(RightZ, CenterZ + 65.0));
        }
        if (bIsClose)
        {
            double SampleZ = 0.0;
            if (i + 1 < N && TraceTerrainZ(0.5 * (Cur + CachedRoadCenters[i + 1]), CenterZ, 260.0, true, SampleZ))
            {
                MaxFloorZ = FMath::Max(MaxFloorZ, FMath::Min(SampleZ, CenterZ + 65.0));
            }
            if (i > 0 && TraceTerrainZ(0.5 * (Cur + CachedRoadCenters[i - 1]), CenterZ, 260.0, true, SampleZ))
            {
                MaxFloorZ = FMath::Max(MaxFloorZ, FMath::Min(SampleZ, CenterZ + 65.0));
            }
        }

        // Compute subtle terrain-matched cross-slope camber (+-5.5% max, zero on bridges!) (#3)
        float NewCamber = StationCrossSlope[i];
        if (bGotLeft && bGotRight && CurrentRoute.Stations[i].Structure != TEXT("bridge"))
        {
            const double RawSlope = (RightZ - LeftZ) / FMath::Max(200.0, static_cast<double>(SampleHalfW) * 2.0);
            NewCamber = static_cast<float>(FMath::Clamp(RawSlope * 0.55, -0.055, 0.055));
        }

        const double NewZ = FMath::Clamp(MaxFloorZ + 36.0, RefZ - MaxGlobalDevCm, RefZ + MaxGlobalDevCm);
        const double MeasuredFloorZ = NewZ - 36.0;
        const double FloorDeltaZ = FMath::Abs(MeasuredFloorZ - StationFloorZ[i]);

        if (bForceRefresh && StationGrounded[i] >= DesiredStage && FloorDeltaZ < 14.0)
        {
            return;
        }
        if (StationGrounded[i] == 0 || FloorDeltaZ >= 24.0)
        {
            ++SignificantChanges;
        }

        StationFloorZ[i] = MeasuredFloorZ;
        StationCrossSlope[i] = NewCamber;
        CachedRoadCenters[i].Z = NewZ;
        StationGrounded[i] = DesiredStage;
        const double Dev = NewZ - RefZ;
        SumDevCm += Dev;
        MaxAbsDevCm = FMath::Max(MaxAbsDevCm, FMath::Abs(Dev));
        LastGroundOffsetCm = FMath::Clamp(Dev, -MaxGlobalDevCm, MaxGlobalDevCm);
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

    if (TracesUsed < MaxTraces)
    {
        const double RMinM = FMath::Max(0.0, CurrentRoute.Stations[CenterIdx].DistanceM - 80.0);
        const double RMaxM = CurrentRoute.Stations[CenterIdx].DistanceM + 380.0;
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
        const int32 ClampLo = FMath::Max(1, GStart);
        const int32 ClampHi = FMath::Min(N - 2, GEnd);
        for (int32 i = ClampLo; i <= ClampHi; ++i)
        {
            if (StationGrounded[i] > 0 && StationGrounded[i - 1] > 0)
            {
                const double Seg2D = FMath::Max(100.0, FVector::Dist2D(CachedRoadCenters[i], CachedRoadCenters[i - 1]));
                const double RawDz = CachedRawRoadZ[i] - CachedRawRoadZ[i - 1];
                const double MaxExtraDz = Seg2D * 0.12 + 28.0;
                const double ExpectedZ = CachedRoadCenters[i - 1].Z + RawDz;
                CachedRoadCenters[i].Z = FMath::Clamp(CachedRoadCenters[i].Z, ExpectedZ - MaxExtraDz, ExpectedZ + MaxExtraDz);
            }
        }
        for (int32 i = ClampHi - 1; i >= ClampLo; --i)
        {
            if (StationGrounded[i] > 0 && StationGrounded[i + 1] > 0)
            {
                const double Seg2D = FMath::Max(100.0, FVector::Dist2D(CachedRoadCenters[i + 1], CachedRoadCenters[i]));
                const double RawDz = CachedRawRoadZ[i] - CachedRawRoadZ[i + 1];
                const double MaxExtraDz = Seg2D * 0.12 + 28.0;
                const double ExpectedZ = CachedRoadCenters[i + 1].Z + RawDz;
                CachedRoadCenters[i].Z = FMath::Clamp(CachedRoadCenters[i].Z, ExpectedZ - MaxExtraDz, ExpectedZ + MaxExtraDz);
            }
        }

        const int32 PropStart = FMath::Max(0, CenterIdx - 60);
        const int32 PropEnd = FMath::Min(N - 1, CenterIdx + 240);
        int32 MinDirtySt = MinChanged;
        int32 MaxDirtySt = MaxChanged;
        double CurOffset = bHasGroundOffset ? FMath::Clamp(LastGroundOffsetCm, -1400.0, 1400.0) : 0.0;
        for (int32 i = PropStart; i <= PropEnd; ++i)
        {
            if (StationGrounded[i] > 0)
            {
                CurOffset = FMath::Clamp(CachedRoadCenters[i].Z - CachedRawRoadZ[i], -1400.0, 1400.0);
            }
            else
            {
                CurOffset *= 0.96;
                if (FMath::Abs(CurOffset) < 2.0) CurOffset = 0.0;
                const double NewPropZ = CachedRawRoadZ[i] + CurOffset;
                if (FMath::Abs(NewPropZ - CachedRoadCenters[i].Z) > 2.5)
                {
                    CachedRoadCenters[i].Z = NewPropZ;
                    MinDirtySt = FMath::Min(MinDirtySt, i);
                    MaxDirtySt = FMath::Max(MaxDirtySt, i);
                }
            }
        }
        CurOffset = bHasGroundOffset ? FMath::Clamp(LastGroundOffsetCm, -1400.0, 1400.0) : 0.0;
        for (int32 i = PropEnd; i >= PropStart; --i)
        {
            if (StationGrounded[i] > 0)
            {
                CurOffset = FMath::Clamp(CachedRoadCenters[i].Z - CachedRawRoadZ[i], -1400.0, 1400.0);
            }
            else if (i < GStart)
            {
                CurOffset *= 0.96;
                if (FMath::Abs(CurOffset) < 2.0) CurOffset = 0.0;
                const double NewPropZ = CachedRawRoadZ[i] + CurOffset;
                if (FMath::Abs(NewPropZ - CachedRoadCenters[i].Z) > 2.5)
                {
                    CachedRoadCenters[i].Z = NewPropZ;
                    MinDirtySt = FMath::Min(MinDirtySt, i);
                    MaxDirtySt = FMath::Max(MaxDirtySt, i);
                }
            }
        }

        const int32 SmoothLo = FMath::Max(1, FMath::Min(MinChanged - 2, ClampLo));
        const int32 SmoothHi = FMath::Min(N - 2, FMath::Max(MaxChanged + 2, ClampHi));
        if (SmoothHi >= SmoothLo)
        {
            TArray<double> TempZ;
            TArray<float> TempCam;
            TempZ.SetNumUninitialized(SmoothHi - SmoothLo + 1);
            TempCam.SetNumUninitialized(SmoothHi - SmoothLo + 1);
            for (int32 Pass = 0; Pass < 2; ++Pass)
            {
                for (int32 i = SmoothLo; i <= SmoothHi; ++i)
                {
                    TempZ[i - SmoothLo] = 0.25 * CachedRoadCenters[i - 1].Z + 0.50 * CachedRoadCenters[i].Z + 0.25 * CachedRoadCenters[i + 1].Z;
                    TempCam[i - SmoothLo] = 0.25f * StationCrossSlope[i - 1] + 0.50f * StationCrossSlope[i] + 0.25f * StationCrossSlope[i + 1];
                }
                for (int32 i = SmoothLo; i <= SmoothHi; ++i)
                {
                    if (StationGrounded[i] > 0)
                    {
                        CachedRoadCenters[i].Z = FMath::Max(TempZ[i - SmoothLo], StationFloorZ[i] + 32.0);
                        StationCrossSlope[i] = TempCam[i - SmoothLo];
                    }
                }
            }
            MinDirtySt = FMath::Min(MinDirtySt, SmoothLo);
            MaxDirtySt = FMath::Max(MaxDirtySt, SmoothHi);
        }

        // Only mark the specific 200m chunks whose station heights actually changed! (#3)
        MarkChunksDirtyForStationRange(MinDirtySt, MaxDirtySt);
        if (SignificantChanges == 0)
        {
            bFurnitureDirty = false; // Avoid rebuilding all 10 furniture ISMs + 40 fence raycasts on tiny rolling-refresh nudges
        }

        if (NewlyGrounded >= 12)
        {
            UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] RoadGround @ %.2fkm: +%d stations, avgDev=%.1fcm, maxAbsDev=%.1fcm, rejectedCoarse=%d"),
                LastRiderDistanceM * 0.001, NewlyGrounded, SumDevCm / static_cast<double>(NewlyGrounded), MaxAbsDevCm, RejectedCoarse);
        }
    }

    UpdateActiveRoadChunks();
}

void AAlpenRideRoadBuilderActor::FetchUe5SceneData(const FString& RouteId)
{
    if (RouteId.IsEmpty()) return;

    if (bHasRoute)
    {
        SceneFetchGeneration++;
    }
    const uint32 ReqGen = SceneFetchGeneration;
    const FString Url = FString::Printf(
        TEXT("%s/api/routes/%s/ue5-scene"),
        *AlpenRideMath::GetApiBaseUrl(),
        *AlpenRideMath::UrlEncodePathSegment(RouteId));
    TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Req = FHttpModule::Get().CreateRequest();
    Req->SetURL(Url);
    Req->SetVerb(TEXT("GET"));
    Req->SetTimeout(30.0f);
    Req->OnProcessRequestComplete().BindWeakLambda(this, [this, RouteId, ReqGen](FHttpRequestPtr, FHttpResponsePtr Res, bool bOk)
    {
        if (SceneFetchGeneration != ReqGen || CurrentRoute.RouteId != RouteId) return;
        if (!bOk || !Res.IsValid() || Res->GetResponseCode() != 200)
        {
            UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] Failed to fetch /ue5-scene for %s"), *RouteId);
            return;
        }

        // Parse /ue5-scene JSON completely OFF the GameThread so route switching has ZERO hitch!
        FString JsonBody = Res->GetContentAsString();
        TWeakObjectPtr<AAlpenRideRoadBuilderActor> WeakSelf(this);

        AsyncTask(ENamedThreads::AnyBackgroundThreadNormalTask, [WeakSelf, Body = MoveTemp(JsonBody), RouteId, ReqGen]() mutable
        {
            TSharedPtr<FJsonObject> Root;
            TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Body);
            if (!FJsonSerializer::Deserialize(Reader, Root) || !Root.IsValid()) return;

            TArray<FPendingFoliageItem> ParsedFoliage;
            const TArray<TSharedPtr<FJsonValue>>* FolArr = nullptr;
            if (Root->TryGetArrayField(TEXT("foliage"), FolArr) && FolArr)
            {
                ParsedFoliage.Reserve(FolArr->Num());
                for (const TSharedPtr<FJsonValue>& Val : *FolArr)
                {
                    const TSharedPtr<FJsonObject> Obj = Val->AsObject();
                    if (!Obj.IsValid()) continue;
                    const int32 Kind = static_cast<int32>(Obj->GetNumberField(TEXT("k")));
                    if (Kind == 3 || Kind == 5) continue; // Grass handled by smooth 90k ring-buffer meadow!
                    FPendingFoliageItem Item;
                    Item.Lat = Obj->GetNumberField(TEXT("lat"));
                    Item.Lon = Obj->GetNumberField(TEXT("lon"));
                    Item.Ele = Obj->GetNumberField(TEXT("ele"));
                    Item.Kind = Kind;
                    Item.Scale = static_cast<float>(Obj->GetNumberField(TEXT("s")));
                    Item.YawDeg = static_cast<float>(Obj->GetNumberField(TEXT("yaw")));
                    Item.bIsTree = false;
                    ParsedFoliage.Add(Item);
                }
            }

            TArray<FPendingSideRoad> ParsedSideRoads;
            const TArray<TSharedPtr<FJsonValue>>* SideArr = nullptr;
            if (Root->TryGetArrayField(TEXT("sideRoads"), SideArr) && SideArr)
            {
                ParsedSideRoads.Reserve(SideArr->Num());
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
                        ParsedSideRoads.Add(MoveTemp(SR));
                    }
                }
            }

            AsyncTask(ENamedThreads::GameThread, [WeakSelf, RouteId, ReqGen, Fol = MoveTemp(ParsedFoliage), Roads = MoveTemp(ParsedSideRoads)]() mutable
            {
                AAlpenRideRoadBuilderActor* Self = WeakSelf.Get();
                if (!Self || Self->SceneFetchGeneration != ReqGen || Self->CurrentRoute.RouteId != RouteId) return;

                ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(Self->GetWorld());
                const int32 FolCount = Fol.Num();
                const int32 SideCount = Roads.Num();

                if (Self->FoliageComp) Self->FoliageComp->SetSceneFoliageItems(MoveTemp(Fol), Georef);
                // SideRoadComp & WaterComp stream rolling MVT chunks directly (/ue5-side-roads & /ue5-water)!

                UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Loaded /ue5-scene off-thread for '%s': %d shrubs/rocks (sceneSideRoads=%d ignored; rolling /ue5-side-roads active)!"),
                    *RouteId, FolCount, SideCount);

                const FVector RefPos = Self->bHasRiderPos ? Self->LastRiderWorldPos : FVector::ZeroVector;
                if (Self->FoliageComp) Self->FoliageComp->StreamGroundedFoliageNearRider(*Self, RefPos, Self->LastRiderDistanceM);
            });
        });
    });
    Req->ProcessRequest();
}

void AAlpenRideRoadBuilderActor::Tick(float DeltaTime)
{
    Super::Tick(DeltaTime);

    const FVector RefPos = bHasRiderPos ? LastRiderWorldPos : FVector::ZeroVector;

    const double TickT0 = FPlatformTime::Seconds();
    double GroundMs = 0.0, GrassMs = 0.0, ReverifyMs = 0.0, StreamMs = 0.0, SideRoadMs = 0.0, WaterMs = 0.0;

    if (bHasRoute && CurrentSnowDepthM > 0.08f)
    {
        UpdateSnowDeform(RefPos, DeltaTime);
    }
    if (bHasRoute)
    {
        RoadGroundAccumSec += DeltaTime;
        if (RoadGroundAccumSec >= 0.40f)
        {
            RoadGroundAccumSec = 0.0f;
            const double T = FPlatformTime::Seconds();
            GroundRoadNearRider();
            GroundMs = (FPlatformTime::Seconds() - T) * 1000.0;
        }

        if (SideRoadComp)
        {
            SideRoadComp->MaybeTriggerSideRoadFetch(CurrentRoute.RouteId, LastRiderDistanceM, AsphaltMaterial, GravelMaterial);
            const uint32 CurVer = SideRoadComp->GetSideRoadVersion();
            if (CurVer != LastObservedSideRoadVersion)
            {
                LastObservedSideRoadVersion = CurVer;
                if (FoliageComp) FoliageComp->InvalidateGrassForSideRoads(CurrentRoute.Stations.Num(), *this);
            }
        }
        if (WaterComp)
        {
            WaterComp->MaybeTriggerWaterFetch(CurrentRoute.RouteId, LastRiderDistanceM, WaterMaterial);
        }

        if (FoliageComp)
        {
            FoliageComp->TickTimers(DeltaTime);
            FoliageComp->MaybeTriggerForestFetch(CurrentRoute.RouteId, LastRiderDistanceM);
            // Incrementally drain decoded binary ARF1 trees onto GameThread (<=2200/frame)
            FoliageComp->DrainIncomingForestQueue(CurrentRoute);

            GrassAccumSec += DeltaTime;
            if (GrassAccumSec >= 0.16f)
            {
                GrassAccumSec = 0.0f;
                const double T = FPlatformTime::Seconds();
                FoliageComp->StreamRollingRoadsideGrass(*this, CurrentRoute, LastRiderDistanceM);
                GrassMs = (FPlatformTime::Seconds() - T) * 1000.0;
            }

            TreeReverifyAccumSec += DeltaTime;
            if (TreeReverifyAccumSec >= 0.35f)
            {
                TreeReverifyAccumSec = 0.0f;
                const double T = FPlatformTime::Seconds();
                FoliageComp->ReverifyNearFoliage(RefPos);
                FoliageComp->ReverifyNearTrees(RefPos);
                ReverifyMs = (FPlatformTime::Seconds() - T) * 1000.0;
            }
        }
    }

    if (FoliageComp && FoliageComp->HasWorkPending())
    {
        StreamAccumSec += DeltaTime;
        const float StreamInterval = FoliageComp->IsBulkLoadingTrees() ? 0.12f : 0.25f;
        if (StreamAccumSec >= StreamInterval)
        {
            StreamAccumSec = 0.0f;
            const double T = FPlatformTime::Seconds();
            FoliageComp->StreamGroundedFoliageNearRider(*this, RefPos, LastRiderDistanceM);
            StreamMs = (FPlatformTime::Seconds() - T) * 1000.0;
        }
    }

    const bool bHasSide = SideRoadComp && SideRoadComp->HasPendingSideRoads();
    const bool bHasWater = WaterComp && WaterComp->HasPendingWater();
    if (bHasSide || bHasWater)
    {
        SideRoadAccumSec += DeltaTime;
        if (SideRoadAccumSec >= 1.0f)
        {
            SideRoadAccumSec = 0.0f;
            if (bHasSide)
            {
                const double T = FPlatformTime::Seconds();
                SideRoadComp->BuildGeometry(RefPos, AsphaltMaterial, GravelMaterial);
                SideRoadMs = (FPlatformTime::Seconds() - T) * 1000.0;
            }
            if (bHasWater)
            {
                const double T = FPlatformTime::Seconds();
                WaterComp->BuildGeometry(RefPos, WaterMaterial);
                WaterMs = (FPlatformTime::Seconds() - T) * 1000.0;
            }
        }
    }

    const double TotalTickMs = (FPlatformTime::Seconds() - TickT0) * 1000.0;
    if (TotalTickMs >= 20.0)
    {
        UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] RoadBuilderTick %.1fms (ground=%.1f grass=%.1f reverify=%.1f stream=%.1f sideRoad=%.1f water=%.1f)"),
            TotalTickMs, GroundMs, GrassMs, ReverifyMs, StreamMs, SideRoadMs, WaterMs);
    }

    if (bHasRoute && !bLoadReadyReported)
    {
        LoadReportAccumSec += DeltaTime;
        if (LoadReportAccumSec >= 0.20f)
        {
            LoadReportAccumSec = 0.0f;
            ReportLoadProgress();
        }
    }
}

void AAlpenRideRoadBuilderActor::ReportLoadProgress()
{
    UWorld* World = GetWorld();
    UGameInstance* GI = GetGameInstance();
    if (!World || !GI) return;
    UAlpenRideBridgeSubsystem* Bridge = GI->GetSubsystem<UAlpenRideBridgeSubsystem>();
    if (!Bridge) return;

    float TerrainPct = 0.0f;
    float BuildingsPct = 0.0f;
    bool bFoundTerrain = false;
    bool bFoundBuildings = false;
    for (TActorIterator<ACesium3DTileset> It(World); It; ++It)
    {
        const FString Url = It->GetUrl();
        if (Url.Contains(TEXT("terrain"), ESearchCase::IgnoreCase))
        {
            TerrainPct = It->GetLoadProgress();
            bFoundTerrain = true;
        }
        else if (Url.Contains(TEXT("buildings"), ESearchCase::IgnoreCase))
        {
            BuildingsPct = It->GetLoadProgress();
            bFoundBuildings = true;
        }
    }
    if (!bFoundTerrain) TerrainPct = 100.0f;
    if (!bFoundBuildings) BuildingsPct = 100.0f;

    const bool bWaterSettled = !WaterComp || WaterComp->IsWaterSettled();
    const bool bWaterFetching = WaterComp && WaterComp->IsWaterFetchInFlight();
    const float WaterPct = bWaterSettled ? 100.0f : (bWaterFetching ? 50.0f : 0.0f);

    ++LoadChecksCount;
    const bool bForestStarted = !FoliageComp || FoliageComp->HasStartedForestFetch();
    const bool bForestFetching = FoliageComp && FoliageComp->IsForestFetchInFlight();
    const int32 IncomingTrees = FoliageComp ? FoliageComp->GetIncomingTreeCount() : 0;
    const int32 TreesPlaced = FoliageComp ? FoliageComp->GetTreesPlacedCount() : 0;
    const int32 TreesPending = FoliageComp ? FoliageComp->GetTreesPendingCount() : 0;

    if (bForestStarted && !bForestFetching && IncomingTrees == 0 && TreesPlaced == LastReportedTreesPlaced)
    {
        ++ForestIdleTicks;
    }
    else
    {
        ForestIdleTicks = 0;
    }
    LastReportedTreesPlaced = TreesPlaced;

    // Treat forest ready when all unplaced items finish OR placement stays idle for ~0.8 s (remaining items are outside radius/on road).
    const bool bForestReady = !FoliageComp || (bForestStarted && !bForestFetching && IncomingTrees == 0 && (TreesPending == 0 || ForestIdleTicks >= 4));

    // Allow a brief grace window (~0.8 s) after jump/switch so Cesium can start traversing new tiles before trusting 100%.
    const bool bAllClear =
        LoadChecksCount >= 4 &&
        TerrainPct >= 99.0f &&
        BuildingsPct >= 99.0f &&
        bWaterSettled &&
        bForestReady;

    LoadReadyStreak = bAllClear ? (LoadReadyStreak + 1) : 0;
    const bool bReady = (LoadReadyStreak >= 2);

    const int32 EffectivePending = bForestReady ? 0 : TreesPending;
    Bridge->SendLoadProgress(
        CurrentRoute.RouteId,
        TerrainPct,
        BuildingsPct,
        WaterPct,
        TreesPlaced,
        EffectivePending,
        bForestFetching || !bForestStarted || IncomingTrees > 0,
        bReady);

    if (bReady)
    {
        bLoadReadyReported = true;
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] World load ready for '%s' (terrain=%.0f%% bldg=%.0f%% water=%.0f%% trees=%d)"),
            *CurrentRoute.RouteId, TerrainPct, BuildingsPct, WaterPct, TreesPlaced);
    }
}
