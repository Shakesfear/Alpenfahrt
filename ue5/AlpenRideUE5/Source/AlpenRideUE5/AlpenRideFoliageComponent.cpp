#include "AlpenRideFoliageComponent.h"
#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideBridgeSubsystem.h"
#include "CesiumGeoreference.h"
#include "Cesium3DTileset.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Engine/GameInstance.h"
#include "Engine/StaticMesh.h"
#include "Engine/World.h"
#include "Materials/MaterialInterface.h"
#include "HttpModule.h"
#include "Interfaces/IHttpRequest.h"
#include "Interfaces/IHttpResponse.h"
#include "Async/Async.h"

namespace
{
    constexpr uint32 MagicArf1 = 0x31465241u; // "ARF1" little-endian
}

UAlpenRideFoliageComponent::UAlpenRideFoliageComponent()
{
    PrimaryComponentTick.bCanEverTick = false;
}

void UAlpenRideFoliageComponent::CreateSubobjects(AActor* Owner, USceneComponent* Root)
{
    if (!Owner || !Root) return;

    // Full Nanite Foliage draw distances: 4.0km distant Alpine/Jura forest ridges (Lägern!) + 90k continuous roadside meadow!
    FirTreesA = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("FirTreesA"), true, 400000);
    FirTreesB = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("FirTreesB"), true, 400000);
    YoungFirs = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("YoungFirs"), true, 400000);
    PineTreesA = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("PineTreesA"), true, 400000);
    PineTreesB = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("PineTreesB"), true, 400000);
    BroadleafTreesA = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("BroadleafTreesA"), true, 400000);
    BroadleafTreesB = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("BroadleafTreesB"), true, 400000);
    BeechCanopyTrees = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("BeechCanopyTrees"), true, 400000);
    PineSaplingTrees = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("PineSaplingTrees"), true, 400000);
    OrchardTrees = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("OrchardTrees"), true, 240000);
    // Stop tree WPO from invalidating VSM static shadow pages beyond 95 m (keeps static cache effective!)
    for (UInstancedStaticMeshComponent* T : {
        FirTreesA.Get(), FirTreesB.Get(), YoungFirs.Get(),
        PineTreesA.Get(), PineTreesB.Get(),
        BroadleafTreesA.Get(), BroadleafTreesB.Get(), BeechCanopyTrees.Get(),
        PineSaplingTrees.Get(), OrchardTrees.Get() })
    {
        if (T) T->WorldPositionOffsetDisableDistance = 9500;
    }

    RoadsideShrubs = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("RoadsideShrubs"), false, 32000);
    HedgeShrubs = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("HedgeShrubs"), false, 36000);
    ForestShrubA = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("ForestShrubA"), false, 34000);
    ForestShrubB = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("ForestShrubB"), false, 34000);
    ForestFerns = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("ForestFerns"), false, 20000);
    GrassClumps = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("GrassClumps"), false, 16500);
    DenseGrassB = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("DenseGrassB"), false, 16500);
    MeadowGrassC = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("MeadowGrassC"), false, 16500);
    TallMeadowD = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("TallMeadowD"), false, 16500);
    WildflowersA = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("WildflowersA"), false, 12000);
    WildflowersB = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("WildflowersB"), false, 12000);
    for (UInstancedStaticMeshComponent* G : { GrassClumps.Get(), DenseGrassB.Get(), MeadowGrassC.Get(), TallMeadowD.Get(), WildflowersA.Get(), WildflowersB.Get() })
    {
        if (G)
        {
            G->WorldPositionOffsetDisableDistance = 6500;
            G->bVisibleInRayTracing = false;
        }
    }
    AlpineRocks = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("AlpineRocks"), true, 32000);
    AlpineBoulders = AlpenRideMath::MakeFoliageISM(Owner, Root, TEXT("AlpineBoulders"), true, 42000);
}

void UAlpenRideFoliageComponent::EnsureAssetsLoaded()
{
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

    // Use high-detail photoscanned CC0 Poly Haven assets directly.
    // Procedural Blender base meshes live under /Game/AlpenRide/Foliage/SwissSpecies/<name>/StaticMeshes/<name>
    // and are intentionally kept inactive until bark/leaf alpha textures are authored on them.
    AssignMesh(FirTreesA, TEXT("/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/StaticMeshes/fir_tree_01_a_LOD0.fir_tree_01_a_LOD0"));
    AssignMesh(FirTreesB, TEXT("/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/StaticMeshes/fir_tree_01_b_LOD0.fir_tree_01_b_LOD0"));
    AssignMesh(YoungFirs, TEXT("/Game/AlpenRide/Foliage/fir_sapling_medium/fir_sapling_medium_2k/StaticMeshes/fir_sapling_medium_a_LOD0.fir_sapling_medium_a_LOD0"));
    AssignMesh(PineTreesA, TEXT("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/StaticMeshes/pine_tree_01_a_LOD0.pine_tree_01_a_LOD0"));
    AssignMesh(PineTreesB, TEXT("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/StaticMeshes/pine_tree_01_b_LOD0.pine_tree_01_b_LOD0"));
    AssignMesh(BroadleafTreesA, TEXT("/Game/AlpenRide/Foliage/island_tree_01/island_tree_01_1k/StaticMeshes/island_tree_01_1k.island_tree_01_1k"));
    AssignMesh(BroadleafTreesB, TEXT("/Game/AlpenRide/Foliage/island_tree_02/island_tree_02_1k/StaticMeshes/island_tree_02_1k.island_tree_02_1k"));
    AssignMesh(BeechCanopyTrees, TEXT("/Game/AlpenRide/Foliage/tree_small_02/tree_small_02_1k/StaticMeshes/tree_small_02_1k.tree_small_02_1k"));
    AssignMesh(PineSaplingTrees, TEXT("/Game/AlpenRide/Foliage/pine_sapling_medium/pine_sapling_medium_1k/StaticMeshes/pine_sapling_medium_a_LOD0.pine_sapling_medium_a_LOD0"));
    AssignMesh(OrchardTrees, TEXT("/Game/AlpenRide/Foliage/tree_small_02/tree_small_02_1k/StaticMeshes/tree_small_02_1k.tree_small_02_1k"));

    AssignMesh(RoadsideShrubs, TEXT("/Game/AlpenRide/Foliage/shrub_02/shrub_02/StaticMeshes/shrub_02_a.shrub_02_a"));
    AssignMesh(HedgeShrubs, TEXT("/Game/AlpenRide/Foliage/shrub_03/shrub_03_1k/StaticMeshes/shrub_03_a.shrub_03_a"));
    AssignMesh(ForestShrubA, TEXT("/Game/AlpenRide/Foliage/shrub_01/shrub_01_1k/StaticMeshes/shrub_01_1k.shrub_01_1k"));
    AssignMesh(ForestShrubB, TEXT("/Game/AlpenRide/Foliage/shrub_04/shrub_04_1k/StaticMeshes/shrub_04_1k.shrub_04_1k"));
    AssignMesh(ForestFerns, TEXT("/Game/AlpenRide/Foliage/fern_02/fern_02/StaticMeshes/fern_02_a.fern_02_a"));
    AssignMesh(GrassClumps, TEXT("/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/StaticMeshes/grass_medium_01_large_a_LOD0.grass_medium_01_large_a_LOD0"));
    AssignMesh(DenseGrassB, TEXT("/Game/AlpenRide/Foliage/grass_medium_02/grass_medium_02_1k/StaticMeshes/grass_medium_02_e.grass_medium_02_e"));
    AssignMesh(MeadowGrassC, TEXT("/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/StaticMeshes/grass_medium_01_large_b_LOD0.grass_medium_01_large_b_LOD0"));
    AssignMesh(TallMeadowD, TEXT("/Game/AlpenRide/Foliage/grass_medium_02/grass_medium_02_1k/StaticMeshes/grass_medium_02_d.grass_medium_02_d"));
    AssignMesh(WildflowersA, TEXT("/Game/AlpenRide/Foliage/dandelion_01/dandelion_01_2k/StaticMeshes/dandelion_01_a_LOD0.dandelion_01_a_LOD0"));
    AssignMesh(WildflowersB, TEXT("/Game/AlpenRide/Foliage/celandine_01/celandine_01_2k/StaticMeshes/celandine_01_c_LOD0.celandine_01_c_LOD0"));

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
    if (UMaterialInterface* DandMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/FoliageInstances/MI_Dandelion.MI_Dandelion")))
    {
        if (WildflowersA) WildflowersA->SetMaterial(0, DandMat);
    }
    if (UMaterialInterface* CelMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/FoliageInstances/MI_Celandine.MI_Celandine")))
    {
        if (WildflowersB) WildflowersB->SetMaterial(0, CelMat);
    }
    if (YoungFirs)
    {
        if (UMaterialInterface* M0 = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/FoliageInstances/MI_FirSaplingBranches.MI_FirSaplingBranches")))
            YoungFirs->SetMaterial(0, M0);
        if (UMaterialInterface* M1 = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/FoliageInstances/MI_FirSaplingTwigs.MI_FirSaplingTwigs")))
            YoungFirs->SetMaterial(1, M1);
        if (UMaterialInterface* M2 = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/FoliageInstances/MI_FirSaplingDead.MI_FirSaplingDead")))
            YoungFirs->SetMaterial(2, M2);
    }
    auto BindDeciduousSlots = [](UInstancedStaticMeshComponent* Comp, UMaterialInterface* LeavesMat, UMaterialInterface* TrunkMat, UMaterialInterface* BranchMat)
    {
        if (!Comp || !Comp->GetStaticMesh()) return;
        const TArray<FStaticMaterial>& Mats = Comp->GetStaticMesh()->GetStaticMaterials();
        for (int32 SlotIdx = 0; SlotIdx < Mats.Num(); ++SlotIdx)
        {
            const FString SlotName = Mats[SlotIdx].MaterialSlotName.ToString();
            if (LeavesMat && SlotName.Contains(TEXT("leave"), ESearchCase::IgnoreCase))
            {
                Comp->SetMaterial(SlotIdx, LeavesMat);
            }
            else if (BranchMat && SlotName.Contains(TEXT("branch"), ESearchCase::IgnoreCase))
            {
                Comp->SetMaterial(SlotIdx, BranchMat);
            }
            else if (TrunkMat && SlotName.Contains(TEXT("trunk"), ESearchCase::IgnoreCase))
            {
                Comp->SetMaterial(SlotIdx, TrunkMat);
            }
        }
    };
    UMaterialInterface* OrchardTrunk = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/FoliageInstances/MI_OrchardTrunk.MI_OrchardTrunk"));
    UMaterialInterface* OrchardBranches = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/FoliageInstances/MI_OrchardBranches.MI_OrchardBranches"));
    if (OrchardTrees)
    {
        UMaterialInterface* OrchardLeaves = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/FoliageInstances/MI_OrchardLeaves.MI_OrchardLeaves"));
        BindDeciduousSlots(OrchardTrees, OrchardLeaves, OrchardTrunk, OrchardBranches);
    }
    if (BeechCanopyTrees)
    {
        UMaterialInterface* BeechLeaves = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/FoliageInstances/MI_BeechCanopyLeaves.MI_BeechCanopyLeaves"));
        BindDeciduousSlots(BeechCanopyTrees, BeechLeaves, OrchardTrunk, OrchardBranches);
    }
    AssignMesh(AlpineRocks, TEXT("/Game/AlpenRide/Foliage/rock_07/rock_07/StaticMeshes/rock_07.rock_07"));
    AssignMesh(AlpineBoulders, TEXT("/Game/AlpenRide/Foliage/boulder_01/boulder_01_1k/StaticMeshes/boulder_01_1k.boulder_01_1k"));
}

void UAlpenRideFoliageComponent::SetWinterState(float SnowDepthM)
{
    const bool bHideSummerUnderstory = (SnowDepthM > 0.12f);
    UInstancedStaticMeshComponent* Understory[7] = {
        GrassClumps, DenseGrassB, MeadowGrassC, TallMeadowD, WildflowersA, WildflowersB, ForestFerns
    };
    for (UInstancedStaticMeshComponent* C : Understory)
    {
        if (C)
        {
            C->SetVisibility(!bHideSummerUnderstory);
            C->SetHiddenInGame(bHideSummerUnderstory);
        }
    }

    const bool bBareNow = (SnowDepthM > 0.15f);
    if (bBareNow == bWinterBareActive) return;
    bWinterBareActive = bBareNow;

    if (!IsValid(BareDeciduousLeafMat))
    {
        BareDeciduousLeafMat = LoadObject<UMaterialInterface>(
            nullptr, TEXT("/Game/AlpenRide/Materials/M_AlpenDeciduousBareLeaf.M_AlpenDeciduousBareLeaf"));
    }

    UInstancedStaticMeshComponent* DecidTrees[4] = {
        BroadleafTreesA, BroadleafTreesB, BeechCanopyTrees, OrchardTrees
    };
    for (UInstancedStaticMeshComponent* Comp : DecidTrees)
    {
        if (!Comp || !Comp->GetStaticMesh()) continue;
        const FName Key = Comp->GetFName();
        const TArray<FStaticMaterial>& Slots = Comp->GetStaticMesh()->GetStaticMaterials();
        if (bBareNow && IsValid(BareDeciduousLeafMat))
        {
            if (!SavedSummerDecidMats.Contains(Key))
            {
                FSavedDeciduousMaterialSet SavedSet;
                SavedSet.Materials.Reserve(Slots.Num());
                for (int32 idx = 0; idx < Slots.Num(); ++idx)
                {
                    UMaterialInterface* Mat = Comp->GetMaterial(idx);
                    SavedSet.Materials.Add(IsValid(Mat) ? Mat : Slots[idx].MaterialInterface.Get());
                }
                SavedSummerDecidMats.Add(Key, MoveTemp(SavedSet));
            }
            for (int32 idx = 0; idx < Slots.Num(); ++idx)
            {
                const FString SName = Slots[idx].MaterialSlotName.ToString();
                if (SName.Contains(TEXT("leave"), ESearchCase::IgnoreCase)
                    || SName.Contains(TEXT("leaf"), ESearchCase::IgnoreCase)
                    || SName.Contains(TEXT("foliage"), ESearchCase::IgnoreCase)
                    || SName.Contains(TEXT("twig"), ESearchCase::IgnoreCase))
                {
                    Comp->SetMaterial(idx, BareDeciduousLeafMat);
                }
            }
        }
        else if (const FSavedDeciduousMaterialSet* SavedSet = SavedSummerDecidMats.Find(Key))
        {
            for (int32 idx = 0; idx < Slots.Num(); ++idx)
            {
                UMaterialInterface* RestoreMat = (idx < SavedSet->Materials.Num() && IsValid(SavedSet->Materials[idx]))
                    ? SavedSet->Materials[idx].Get()
                    : Slots[idx].MaterialInterface.Get();
                if (IsValid(RestoreMat))
                {
                    Comp->SetMaterial(idx, RestoreMat);
                }
            }
        }
    }
    UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Winter botany updated: snow=%.2fm bareDeciduous=%d hideSummerGrass=%d"),
        SnowDepthM, bBareNow ? 1 : 0, bHideSummerUnderstory ? 1 : 0);
}

FVector UAlpenRideFoliageComponent::GetComponentPivotOffsetLocal(const UInstancedStaticMeshComponent* Comp) const
{
    if (!Comp) return FVector::ZeroVector;
    if (Comp == FirTreesB.Get())      return FVector(600.0, 0.0, 0.0);
    if (Comp == PineTreesA.Get())     return FVector(-600.0, 0.0, 0.0);
    if (Comp == PineTreesB.Get())     return FVector(100.0, 0.0, 0.0);
    if (Comp == RoadsideShrubs.Get()) return FVector(-155.0, -2.0, 0.0);
    if (Comp == ForestShrubA.Get())   return FVector(-56.0, 0.0, 0.0);
    if (Comp == ForestShrubB.Get())   return FVector(26.0, 0.0, 0.0);
    if (Comp == ForestFerns.Get())    return FVector(0.0, 100.0, 0.0);
    if (Comp == GrassClumps.Get())    return FVector(-239.4, 0.6, 0.0);
    if (Comp == DenseGrassB.Get())    return FVector(107.7, 4.1, 0.0);
    if (Comp == MeadowGrassC.Get())   return FVector(-200.4, 0.4, 0.0);
    if (Comp == TallMeadowD.Get())    return FVector(76.7, 2.7, 0.0);
    return FVector::ZeroVector;
}

void UAlpenRideFoliageComponent::ClearAllTreeInstances()
{
    if (FirTreesA) FirTreesA->ClearInstances();
    if (FirTreesB) FirTreesB->ClearInstances();
    if (YoungFirs) YoungFirs->ClearInstances();
    if (PineTreesA) PineTreesA->ClearInstances();
    if (PineTreesB) PineTreesB->ClearInstances();
    if (BroadleafTreesA) BroadleafTreesA->ClearInstances();
    if (BroadleafTreesB) BroadleafTreesB->ClearInstances();
    if (BeechCanopyTrees) BeechCanopyTrees->ClearInstances();
    if (PineSaplingTrees) PineSaplingTrees->ClearInstances();
    if (OrchardTrees) OrchardTrees->ClearInstances();
    SeenTreeCells.Reset();
    PlacedTrees.Reset();
    IncomingRawTrees.Reset();
    IncomingDrainCursor = 0;
    TreeVerifyCursor = 0;
    TreeNearScanCursor = 0;
    PlacedTreeCount = 0;
    UnplacedTreeEstimate = 0;
    TimeSinceLastTreeCommitSec = 0.0f;
}

void UAlpenRideFoliageComponent::ClearAllGrassAndNearFoliage()
{
    if (GrassClumps) GrassClumps->ClearInstances();
    if (DenseGrassB) DenseGrassB->ClearInstances();
    if (MeadowGrassC) MeadowGrassC->ClearInstances();
    if (TallMeadowD) TallMeadowD->ClearInstances();
    if (WildflowersA) WildflowersA->ClearInstances();
    if (WildflowersB) WildflowersB->ClearInstances();
    if (RoadsideShrubs) RoadsideShrubs->ClearInstances();
    if (HedgeShrubs) HedgeShrubs->ClearInstances();
    if (ForestShrubA) ForestShrubA->ClearInstances();
    if (ForestShrubB) ForestShrubB->ClearInstances();
    if (ForestFerns) ForestFerns->ClearInstances();
    if (AlpineRocks) AlpineRocks->ClearInstances();
    if (AlpineBoulders) AlpineBoulders->ClearInstances();
    for (int32 v = 0; v < 6; ++v)
    {
        GrassSlots[v].Reset();
        GrassPoolCursors[v] = 0;
    }
    GrassVerifyCursor = 0;
    PlacedNearFoliage.Reset();
    NearFoliageVerifyCursor = 0;
    PlacedFoliageCount = 0;
}

void UAlpenRideFoliageComponent::ResetForRoute(int32 StationCount, const FString& RouteId)
{
    ActiveRouteId = RouteId;
    ++ForestGeneration;
    bForestFetchInFlight = false;
    LastForestFetchDistM = -1e9;
    FoliageScanCursor = 0;
    PendingItems.Reset();
    ClearAllTreeInstances();
    ClearAllGrassAndNearFoliage();
    StationGrassSeeded.Init(0, StationCount);
    GrassSettleTimerSec = 1.5f;
}

void UAlpenRideFoliageComponent::HandleBigJump(
    int32 StationCount,
    const FString& RouteId,
    double NewRiderDistM,
    const FAlpenRideRouteData& Route)
{
    StationGrassSeeded.Init(0, StationCount);
    ClearAllGrassAndNearFoliage();
    for (FPendingFoliageItem& Item : PendingItems)
    {
        if (!Item.bIsTree) Item.bPlaced = false;
    }
    GrassSettleTimerSec = 1.5f;

    if (FMath::Abs(NewRiderDistM - LastForestFetchDistM) > 900.0)
    {
        ++ForestGeneration;
        bForestFetchInFlight = false;
        ClearAllTreeInstances();
        PendingItems.RemoveAll([](const FPendingFoliageItem& It) { return It.bIsTree; });
        FoliageScanCursor = 0;
        LastForestFetchDistM = -1e9;
        FetchForestChunkBinary(RouteId, NewRiderDistM);
    }
    else
    {
        for (FGroundedFoliageRef& Ref : PlacedTrees)
        {
            Ref.bNearVerified = false;
        }
        TreeNearScanCursor = 0;
    }
}

void UAlpenRideFoliageComponent::HandleOriginRebase(
    int32 StationCount,
    const FString& RouteId,
    double NewRiderDistM,
    ACesiumGeoreference* Georef)
{
    ++ForestGeneration;
    bForestFetchInFlight = false;
    LastForestFetchDistM = -1e9;
    FoliageScanCursor = 0;

    ClearAllTreeInstances();
    ClearAllGrassAndNearFoliage();
    StationGrassSeeded.Init(0, StationCount);
    GrassSettleTimerSec = 1.5f;

    PendingItems.RemoveAll([](const FPendingFoliageItem& It) { return It.bIsTree; });
    for (FPendingFoliageItem& Item : PendingItems)
    {
        Item.bPlaced = false;
        if (Georef)
        {
            Item.CachedUnrealPos = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                FVector(Item.Lon, Item.Lat, Item.Ele + AlpenRideMath::SwissGeoidUndulationM));
        }
    }

    FetchForestChunkBinary(RouteId, NewRiderDistM);
}

void UAlpenRideFoliageComponent::SetSceneFoliageItems(
    TArray<FPendingFoliageItem>&& InNonTreeFoliage, ACesiumGeoreference* Georef)
{
    PendingItems.RemoveAll([](const FPendingFoliageItem& It) { return !It.bIsTree; });
    PendingItems.Reserve(PendingItems.Num() + InNonTreeFoliage.Num());
    for (FPendingFoliageItem& Item : InNonTreeFoliage)
    {
        if (Georef)
        {
            Item.CachedUnrealPos = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                FVector(Item.Lon, Item.Lat, Item.Ele + AlpenRideMath::SwissGeoidUndulationM));
        }
        PendingItems.Add(MoveTemp(Item));
    }
    FoliageScanCursor = 0;
}

void UAlpenRideFoliageComponent::InvalidateGrassForSideRoads(
    int32 StationCount, const AAlpenRideRoadBuilderActor& RoadBuilder)
{
    // Clear grass & wildflowers so they re-seed cleanly on next tick excluding the newly-streamed side roads!
    if (GrassClumps) GrassClumps->ClearInstances();
    if (DenseGrassB) DenseGrassB->ClearInstances();
    if (MeadowGrassC) MeadowGrassC->ClearInstances();
    if (TallMeadowD) TallMeadowD->ClearInstances();
    if (WildflowersA) WildflowersA->ClearInstances();
    if (WildflowersB) WildflowersB->ClearInstances();
    for (int32 v = 0; v < 6; ++v)
    {
        GrassSlots[v].Reset();
        GrassPoolCursors[v] = 0;
    }
    GrassVerifyCursor = 0;
    if (StationCount > 0)
    {
        StationGrassSeeded.Init(0, StationCount);
    }

    // Also hide any already-placed roadside shrubs/ferns/rocks that landed on a newly-streamed side road or track!
    TSet<UInstancedStaticMeshComponent*> DirtyComps;
    for (FGroundedFoliageRef& Ref : PlacedNearFoliage)
    {
        if (!Ref.Comp || Ref.InstanceIdx < 0 || Ref.Scale <= 0.0f) continue;
        if (RoadBuilder.IsTooCloseToAnyRoad(Ref.WorldXY, 0, 120.0f))
        {
            Ref.Comp->UpdateInstanceTransform(
                Ref.InstanceIdx, FTransform(FQuat::Identity, Ref.WorldXY, FVector::ZeroVector), false, false, true);
            Ref.Scale = 0.0f;
            DirtyComps.Add(Ref.Comp);
        }
    }
    for (UInstancedStaticMeshComponent* C : DirtyComps)
    {
        if (C) C->MarkRenderStateDirty();
    }
}

void UAlpenRideFoliageComponent::MaybeTriggerForestFetch(const FString& RouteId, double RiderDistM)
{
    if (!bForestFetchInFlight && FMath::Abs(RiderDistM - LastForestFetchDistM) > 650.0)
    {
        FetchForestChunkBinary(RouteId, RiderDistM);
    }
}

void UAlpenRideFoliageComponent::FetchForestChunkBinary(const FString& RouteId, double CenterDistM)
{
    if (RouteId.IsEmpty() || bForestFetchInFlight) return;
    bForestFetchInFlight = true;
    LastForestFetchDistM = CenterDistM;
    const uint32 ReqGen = ForestGeneration;

    const FString Url = FString::Printf(
        TEXT("%s/api/routes/%s/ue5-forest-bin?distM=%.1f"),
        *AlpenRideMath::GetApiBaseUrl(),
        *AlpenRideMath::UrlEncodePathSegment(RouteId),
        CenterDistM);
    TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Req = FHttpModule::Get().CreateRequest();
    Req->SetURL(Url);
    Req->SetVerb(TEXT("GET"));
    Req->SetTimeout(25.0f);
    Req->OnProcessRequestComplete().BindWeakLambda(this, [this, RouteId, CenterDistM, ReqGen](FHttpRequestPtr, FHttpResponsePtr Res, bool bOk)
    {
        if (ActiveRouteId != RouteId || ForestGeneration != ReqGen) return;
        bForestFetchInFlight = false;
        if (!bOk || !Res.IsValid() || Res->GetResponseCode() != 200)
        {
            // Roll back LastForestFetchDistM so the next tick retries instead of skipping 650 m
            LastForestFetchDistM = -1e9;
            UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] Failed to fetch /ue5-forest-bin for %s at %.0fm"), *RouteId, CenterDistM);
            return;
        }

        // Copy raw binary ARF1 bytes and unpack completely OFF the GameThread (0.0ms GameThread parse hitch!)
        TArray<uint8> RawBytes = Res->GetContent();
        TWeakObjectPtr<UAlpenRideFoliageComponent> WeakSelf(this);

        AsyncTask(ENamedThreads::AnyBackgroundThreadNormalTask, [WeakSelf, Bytes = MoveTemp(RawBytes), RouteId, CenterDistM, ReqGen]() mutable
        {
            const int32 Len = Bytes.Num();
            if (Len < 16) return;
            const uint8* Ptr = Bytes.GetData();

            uint32 Magic = 0;
            uint32 Count = 0;
            FMemory::Memcpy(&Magic, Ptr + 0, 4);
            FMemory::Memcpy(&Count, Ptr + 4, 4);
            if (Magic != MagicArf1) return;

            const uint32 MaxFit = static_cast<uint32>((Len - 16) / 32);
            const uint32 SafeCount = FMath::Min(Count, MaxFit);

            TArray<FPendingFoliageItem> Decoded;
            Decoded.Reserve(SafeCount);
            int32 ExactDemCount = 0;

            for (uint32 i = 0; i < SafeCount; ++i)
            {
                const uint8* Rec = Ptr + 16 + static_cast<size_t>(i) * 32;
                double Lat = 0.0, Lon = 0.0;
                float Ele = 0.0f, Scale = 1.0f, Yaw = 0.0f;
                uint16 Sp = 0, Flags = 0;
                FMemory::Memcpy(&Lat, Rec + 0, 8);
                FMemory::Memcpy(&Lon, Rec + 8, 8);
                FMemory::Memcpy(&Ele, Rec + 16, 4);
                FMemory::Memcpy(&Scale, Rec + 20, 4);
                FMemory::Memcpy(&Yaw, Rec + 24, 4);
                FMemory::Memcpy(&Sp, Rec + 28, 2);
                FMemory::Memcpy(&Flags, Rec + 30, 2);

                FPendingFoliageItem Item;
                Item.Lat = Lat;
                Item.Lon = Lon;
                Item.Ele = static_cast<double>(Ele);
                Item.Scale = Scale;
                Item.YawDeg = Yaw;
                Item.bIsTree = true;
                Item.bExactDem = (Flags & 1u) != 0;
                Item.bVillageOrchard = (Flags & 2u) != 0;
                Item.bDistantTier = (Flags & 4u) != 0;
                if (Item.bExactDem) ++ExactDemCount;

                const int32 Var = static_cast<int32>(i & 1u);
                if (Item.bVillageOrchard)
                {
                    Item.Kind = 6; // Poly Haven tree_small_02 village orchard tree!
                }
                else
                {
                    Item.Kind = (Sp == 0) ? (0 + Var) : ((Sp == 1) ? (2 + Var) : (4 + Var));
                }

                const uint64 KLat = static_cast<uint64>(FMath::RoundToInt64(Lat * 50000.0));
                const uint64 KLon = static_cast<uint64>(FMath::RoundToInt64(Lon * 50000.0));
                Item.CellKey = static_cast<int64>((KLat << 32) ^ (KLon & 0xFFFFFFFFULL));
                Decoded.Add(Item);
            }

            AsyncTask(ENamedThreads::GameThread, [WeakSelf, Items = MoveTemp(Decoded), RouteId, CenterDistM, ReqGen, ExactDemCount, ByteCount = Len]() mutable
            {
                UAlpenRideFoliageComponent* Self = WeakSelf.Get();
                if (!Self || Self->ActiveRouteId != RouteId || Self->ForestGeneration != ReqGen) return;

                if (Self->IncomingDrainCursor >= Self->IncomingRawTrees.Num())
                {
                    Self->IncomingRawTrees = MoveTemp(Items);
                    Self->IncomingDrainCursor = 0;
                }
                else
                {
                    Self->IncomingRawTrees.Append(MoveTemp(Items));
                }

                UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Decoded ARF1 binary forest off-thread @ %.1f km: %d trees (%d exactDTM2, %.1f KB)"),
                    CenterDistM * 0.001, Self->IncomingRawTrees.Num() - Self->IncomingDrainCursor, ExactDemCount, ByteCount / 1024.0);
            });
        });
    });
    Req->ProcessRequest();
}

void UAlpenRideFoliageComponent::DrainIncomingForestQueue(const FAlpenRideRouteData& Route)
{
    const int32 Remaining = IncomingRawTrees.Num() - IncomingDrainCursor;
    if (Remaining <= 0) return;

    ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(GetWorld());
    // Convert at most 900 trees per frame (~0.12ms on GameThread -> guaranteed ZERO 400ms hitch!)
    // Feed enough decoded trees per tick to keep pace with 54k-tree dense ARF1 chunks.
    const int32 BatchCount = FMath::Min(Remaining, 2200);
    PendingItems.Reserve(PendingItems.Num() + BatchCount);

    for (int32 k = 0; k < BatchCount; ++k)
    {
        FPendingFoliageItem& Item = IncomingRawTrees[IncomingDrainCursor++];
        if (SeenTreeCells.Contains(Item.CellKey)) continue;
        SeenTreeCells.Add(Item.CellKey);

        Item.CachedUnrealPos = Georef
            ? Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                FVector(Item.Lon, Item.Lat, Item.Ele + AlpenRideMath::SwissGeoidUndulationM))
            : AlpenRideMath::Wgs84ToUnrealCm(
                Item.Lat, Item.Lon, Item.Ele, Route.OriginLat, Route.OriginLon, Route.OriginElevationM);
        if (Item.bIsTree && !Item.bPlaced) ++UnplacedTreeEstimate;
        PendingItems.Add(MoveTemp(Item));
    }

    if (IncomingDrainCursor >= IncomingRawTrees.Num())
    {
        IncomingRawTrees.Reset();
        IncomingDrainCursor = 0;
    }
}

void UAlpenRideFoliageComponent::TickTimers(float DeltaTime)
{
    if (GrassSettleTimerSec > 0.0f)
    {
        GrassSettleTimerSec = FMath::Max(0.0f, GrassSettleTimerSec - DeltaTime);
    }
    TimeSinceLastTreeCommitSec += DeltaTime;
}

void UAlpenRideFoliageComponent::StreamRollingRoadsideGrass(
    const AAlpenRideRoadBuilderActor& RoadBuilder,
    const FAlpenRideRouteData& Route,
    double RiderDistM)
{
    UWorld* World = GetWorld();
    const TArray<FVector>& Centers = RoadBuilder.GetCachedRoadCenters();
    const TArray<FVector>& Rights = RoadBuilder.GetCachedRoadRights();
    const TArray<uint8>& Grounded = RoadBuilder.GetStationGrounded();
    const int32 N = Centers.Num();
    if (!World || N < 2 || Route.Stations.Num() != N || StationGrassSeeded.Num() != N) return;
    if (!GrassClumps || !GrassClumps->GetStaticMesh()) return;

    double GrassMaxEleM = 2150.0;
    if (UGameInstance* GI = World->GetGameInstance())
    {
        if (UAlpenRideBridgeSubsystem* Bridge = GI->GetSubsystem<UAlpenRideBridgeSubsystem>())
        {
            const FAlpenRideWeatherState& W = Bridge->GetLatestWeather();
            double SnowLineM = (W.FreezingLevelM > 100.0f) ? W.FreezingLevelM : 2600.0;
            if (AlpenRideIsWinterPreset(W.Preset))
            {
                const double RiderEleM = Bridge->GetLatestPose().ElevationM > 0.0
                    ? Bridge->GetLatestPose().ElevationM
                    : Route.OriginElevationM;
                SnowLineM = FMath::Min(SnowLineM, RiderEleM - 150.0);
            }
            GrassMaxEleM = FMath::Min(GrassMaxEleM, SnowLineM + 80.0);
        }
    }

    if (FMath::Abs(GrassMaxEleM - LastGrassMaxEleM) > 40.0)
    {
        LastGrassMaxEleM = GrassMaxEleM;
        if (GrassClumps) GrassClumps->ClearInstances();
        if (DenseGrassB) DenseGrassB->ClearInstances();
        if (MeadowGrassC) MeadowGrassC->ClearInstances();
        if (TallMeadowD) TallMeadowD->ClearInstances();
        if (WildflowersA) WildflowersA->ClearInstances();
        if (WildflowersB) WildflowersB->ClearInstances();
        for (int32 v = 0; v < 6; ++v)
        {
            GrassSlots[v].Reset();
            GrassPoolCursors[v] = 0;
        }
        StationGrassSeeded.Init(0, N);
    }

    if (GrassSettleTimerSec > 0.0f) return;

    const int32 CenterIdx = RoadBuilder.FindStationIndexNearDist(RiderDistM);
    const double CurRiderDistM = Route.Stations[CenterIdx].DistanceM;
    const double MinDistM = FMath::Max(0.0, CurRiderDistM - 12.0);
    const double MaxDistM = CurRiderDistM + 105.0;
    int32 GStart = CenterIdx;
    while (GStart > 0 && Route.Stations[GStart].DistanceM > MinDistM) --GStart;
    int32 GEnd = CenterIdx;
    while (GEnd < N - 1 && Route.Stations[GEnd].DistanceM < MaxDistM) ++GEnd;

    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideGrassGround), true, GetOwner());
    QueryParams.bReturnPhysicalMaterial = false;

    UInstancedStaticMeshComponent* Comps[6] = {
        GrassClumps.Get(), DenseGrassB.Get(), MeadowGrassC.Get(), TallMeadowD.Get(), WildflowersA.Get(), WildflowersB.Get()
    };
    static const int32 PoolCaps[6] = { 9000, 9000, 9000, 9000, 1800, 1800 };
    float MinZs[6] = { 0.0f, 0.0f, 0.0f, 0.0f, 0.0f, 0.0f };
    FVector PivotOffsets[6] = {};
    TArray<FTransform> PendingGrassAdds[6];
    for (int32 v = 0; v < 6; ++v)
    {
        if (Comps[v] && Comps[v]->GetStaticMesh())
        {
            MinZs[v] = Comps[v]->GetStaticMesh()->GetBoundingBox().Min.Z;
            PivotOffsets[v] = GetComponentPivotOffsetLocal(Comps[v]);
        }
    }

    auto BuildSlopeAlignedTransform = [](
        const FVector& HitLoc, const FVector& HitNormal, float YawDeg, float Scale,
        float MinLocalZ, float SinkCm, const FVector& PivotOffsetLocal, bool bWideMeadowMat) -> FTransform
    {
        const FVector BlendedUp = FMath::Lerp(FVector::UpVector, HitNormal, 0.78f).GetSafeNormal();
        const FQuat AlignQ = FQuat::FindBetweenNormals(FVector::UpVector, BlendedUp);
        const FQuat YawQ(FVector::UpVector, FMath::DegreesToRadians(YawDeg));
        const FQuat Rot = AlignQ * YawQ;
        const FVector ScaleVec = bWideMeadowMat
            ? FVector(Scale * 1.48f, Scale * 1.48f, Scale * 0.94f)
            : FVector(Scale);
        const FVector TargetGroundPos = HitLoc - FVector(0.0, 0.0, (FMath::Max(0.0f, MinLocalZ) * ScaleVec.Z) + SinkCm);
        const FVector Pos = TargetGroundPos - Rot.RotateVector(PivotOffsetLocal * ScaleVec);
        return FTransform(Rot, Pos, ScaleVec);
    };

    bool bUpdatedExisting[6] = { false, false, false, false, false, false };

    auto UpsertGrassInstance = [&](uint8 VarIdx, double StDistM, const FVector& Pos, const FVector& HitNormal, float Scale, float YawDeg)
    {
        if (VarIdx >= 6 || !Comps[VarIdx] || !Comps[VarIdx]->GetStaticMesh()) VarIdx = 0;
        UInstancedStaticMeshComponent* Comp = Comps[VarIdx];
        if (!Comp || !Comp->GetStaticMesh()) return;
        TArray<FRoadsideGrassSlot>& Slots = GrassSlots[VarIdx];
        int32& Cursor = GrassPoolCursors[VarIdx];
        const int32 PoolCap = PoolCaps[VarIdx];
        const float Sink = (VarIdx >= 4) ? 2.5f : 5.0f;
        const bool bWideMat = (VarIdx < 4);
        const FTransform Xform = BuildSlopeAlignedTransform(Pos, HitNormal, YawDeg, Scale, MinZs[VarIdx], Sink, PivotOffsets[VarIdx], bWideMat);

        if (Slots.Num() < PoolCap)
        {
            const int32 NewIdx = Comp->GetInstanceCount() + PendingGrassAdds[VarIdx].Num();
            PendingGrassAdds[VarIdx].Add(Xform);
            FRoadsideGrassSlot Slot;
            Slot.VariantIdx = VarIdx;
            Slot.InstanceIdx = NewIdx;
            Slot.StationDistM = StDistM;
            Slot.WorldPos = Pos;
            Slot.Scale = Scale;
            Slot.YawDeg = YawDeg;
            Slot.bActive = true;
            Slots.Add(Slot);
        }
        else
        {
            int32 Chosen = -1;
            const int32 MaxProbe = FMath::Min(PoolCap, 256);
            for (int32 Try = 0; Try < MaxProbe; ++Try)
            {
                const int32 Idx = (Cursor + Try) % PoolCap;
                if (Slots[Idx].StationDistM < CurRiderDistM - 16.0 || Slots[Idx].StationDistM > CurRiderDistM + 118.0)
                {
                    Chosen = Idx;
                    Cursor = (Idx + 1) % PoolCap;
                    break;
                }
            }
            if (Chosen < 0)
            {
                Chosen = Cursor;
                Cursor = (Cursor + 1) % PoolCap;
            }
            FRoadsideGrassSlot& Slot = Slots[Chosen];
            Slot.StationDistM = StDistM;
            Slot.WorldPos = Pos;
            Slot.Scale = Scale;
            Slot.YawDeg = YawDeg;
            Slot.bActive = true;
            const int32 ExistingCount = Comp->GetInstanceCount();
            if (Slot.InstanceIdx < ExistingCount)
            {
                Comp->UpdateInstanceTransform(Slot.InstanceIdx, Xform, false, false, true);
                bUpdatedExisting[VarIdx] = true;
            }
            else
            {
                const int32 PendingIdx = Slot.InstanceIdx - ExistingCount;
                if (PendingGrassAdds[VarIdx].IsValidIndex(PendingIdx))
                {
                    PendingGrassAdds[VarIdx][PendingIdx] = Xform;
                }
            }
        }
    };

    constexpr int32 MaxTraces = 36;
    int32 TracesUsed = 0;

    auto SeedStationGrass = [&](int32 i)
    {
        if (i < GStart || i > GEnd || TracesUsed >= MaxTraces) return;
        if (StationGrassSeeded[i]) return;
        if (Grounded[i] < 2) return;

        // Normalize grass spacing to >=7.5m even on dense 4m GPX routes so tufts never pile up 2.5x!
        const double ThisDistM = Route.Stations[i].DistanceM;
        for (int32 j = i - 1; j >= 0 && (ThisDistM - Route.Stations[j].DistanceM) < 7.5; --j)
        {
            if (StationGrassSeeded[j] == 2)
            {
                StationGrassSeeded[i] = 1;
                return;
            }
        }
        for (int32 j = i + 1; j < N && (Route.Stations[j].DistanceM - ThisDistM) < 7.5; ++j)
        {
            if (StationGrassSeeded[j] == 2)
            {
                StationGrassSeeded[i] = 1;
                return;
            }
        }
        const FString& StructStr = Route.Stations[i].Structure;
        if (Route.Stations[i].ElevationM > GrassMaxEleM || StructStr == TEXT("tunnel") || StructStr == TEXT("bridge"))
        {
            StationGrassSeeded[i] = 1;
            return;
        }

        if (TracesUsed > 0 && TracesUsed + 24 > MaxTraces) return;

        const FVector& C = Centers[i];
        const FVector& R = Rights[i];
        const FVector Fwd = (i + 1 < N) ? (Centers[i + 1] - C).GetSafeNormal2D() : FVector::ForwardVector;
        const float HalfW = FMath::Max(115.0f, Route.Stations[i].RoadWidthM * 50.0f);

        bool bAnyHit = false;
        bool bCompletedAll = true;
        for (const float Side : { -1.0f, 1.0f })
        {
            // GIS Landcover Guard (#4): NEVER grow wild meadow grass in urban yards/sidewalks (0x04), lakes (0x02), or bare alpine scree (0x08)!
            const uint8 SideLc = (Side < 0.0f) ? Route.Stations[i].LandcoverLeft : Route.Stations[i].LandcoverRight;
            if ((SideLc & (0x02 | 0x04 | 0x08)) != 0) continue;

            const bool bHighAlpine = (Route.Stations[i].ElevationM > 1400.0);
            static const float BandOffsets[12] = { 26.0f, 58.0f, 98.0f, 150.0f, 218.0f, 305.0f, 415.0f, 560.0f, 750.0f, 995.0f, 1300.0f, 1680.0f };
            for (int32 g = 0; g < 12; ++g)
            {
                if (bHighAlpine && (g % 2 == 1)) continue;
                if (TracesUsed >= MaxTraces)
                {
                    bCompletedAll = false;
                    break;
                }
                uint32 h = static_cast<uint32>(i * 2654435761u ^ (g + 11) * 2246822519u ^ (Side > 0 ? 0x9e3779b9u : 0x517cc1b7u));
                h ^= h >> 16;
                const float LatCm = HalfW + BandOffsets[g] + (static_cast<float>(h & 0xFF) / 255.0f - 0.5f) * (g < 3 ? 28.0f : (g < 6 ? 68.0f : 145.0f));
                const float AlongCm = (static_cast<float>((h >> 8) & 0xFF) / 255.0f - 0.5f) * 520.0f;
                const FVector SampleXY = C + R * (Side * LatCm) + Fwd * AlongCm;

                if (RoadBuilder.IsTooCloseToAnyRoad(SampleXY, i, 22.0f)) continue;

                ++TracesUsed;
                FHitResult Hit;
                const FVector Start(SampleXY.X, SampleXY.Y, C.Z + 6000.0);
                const FVector End(SampleXY.X, SampleXY.Y, C.Z - 6000.0);
                if (!AlpenRideMath::TraceVisibleTerrain(World, ACesium3DTileset::StaticClass(), Start, End, C.Z, 220.0, QueryParams, Hit)) continue;

                bAnyHit = true;
                if (Hit.ImpactNormal.Z < 0.74f) continue;

                // Continuous overlapping meadow scatter spanning full 7.5m station stride & adjacent band gaps (eliminates grid rows!)
                const FVector Nrm = Hit.ImpactNormal.GetSafeNormal();
                const FVector FwdPlane = (Fwd - Nrm * FVector::DotProduct(Fwd, Nrm)).GetSafeNormal();
                const FVector LatPlane = (R - Nrm * FVector::DotProduct(R, Nrm)).GetSafeNormal();
                const bool bRollingMeadow = (Nrm.Z > 0.80f);
                static const float BandLatHalfSpans[12] = { 22.0f, 28.0f, 36.0f, 48.0f, 64.0f, 84.0f, 112.0f, 148.0f, 190.0f, 235.0f, 280.0f, 330.0f };
                const float AlongHalfSpan = bRollingMeadow ? 360.0f : 175.0f;
                const float LatHalfSpan = bRollingMeadow ? BandLatHalfSpans[g] : 42.0f;
                // Organic low-frequency meadow density modulation breaks up uniform ribbons
                const float DensityWave = 0.65f + 0.50f * (0.5f + 0.5f * FMath::Sin(static_cast<float>(Hit.Location.X) * 0.0017f + static_cast<float>(Hit.Location.Y) * 0.0013f));
                const int32 BaseTufts = bHighAlpine ? 5 : (bRollingMeadow ? ((g < 5) ? 18 : ((g < 9) ? 13 : 10)) : 4);
                const int32 TuftsInPatch = FMath::Max(2, FMath::RoundToInt(BaseTufts * DensityWave));

                const int32 ParcelX = FMath::FloorToInt(Hit.Location.X / 8500.0);
                const int32 ParcelY = FMath::FloorToInt(Hit.Location.Y / 8500.0);
                const uint32 ParcelHash = static_cast<uint32>(ParcelX * 73856093 ^ ParcelY * 19349663);
                const float ParcelHeightMul = ((ParcelHash & 3u) == 0u) ? 0.76f : (((ParcelHash & 3u) == 3u) ? 1.18f : 1.0f);
                const float AlpineScaleMul = bHighAlpine ? 0.44f : 1.0f;
                const float FlowerCluster = 0.5f + 0.5f * FMath::Sin(static_cast<float>(Hit.Location.X) * 0.0011f) * FMath::Cos(static_cast<float>(Hit.Location.Y) * 0.0013f);

                for (int32 t = 0; t < TuftsInPatch; ++t)
                {
                    uint32 th = h ^ static_cast<uint32>((t + 1) * 747796405u + 2891336453u);
                    th = ((th >> ((th >> 28u) + 4u)) ^ th) * 277803737u;
                    th ^= th >> 22u;

                    const float StrataFrac = (static_cast<float>(t) + (static_cast<float>(th & 0xFFu) / 255.0f)) / static_cast<float>(TuftsInPatch);
                    const float AlongOff = (StrataFrac * 2.0f - 1.0f) * AlongHalfSpan;
                    const float LatOff = ((static_cast<float>((th >> 8) & 0xFFu) / 255.0f) * 2.0f - 1.0f) * LatHalfSpan;
                    const FVector TuftPos = Hit.Location + FwdPlane * AlongOff + LatPlane * LatOff;

                    const float R01 = static_cast<float>((th >> 18) & 0x3Fu) / 63.0f;
                    const float FlowerRoll = static_cast<float>((th >> 12) & 0x3Fu) / 63.0f;
                    uint8 VarIdx = static_cast<uint8>((th >> 16) & 3u);
                    float Scale = 1.0f;
                    float TuftRadiusCm = 28.0f;
                    if (!bHighAlpine && g >= 2 && g <= 8 && FlowerCluster > 0.54f && FlowerRoll < 0.10f && Route.Stations[i].ElevationM < 1650.0)
                    {
                        VarIdx = ((th >> 15) & 1u) ? 4 : 5;
                        Scale = 1.25f + R01 * 0.65f;
                        TuftRadiusCm = 16.0f * Scale;
                    }
                    else if (g < 2)
                    {
                        Scale = ((VarIdx == 0 || VarIdx == 2) ? (1.65f + R01 * 0.65f) : (1.25f + R01 * 0.48f)) * AlpineScaleMul;
                        TuftRadiusCm = (VarIdx == 0 || VarIdx == 2) ? (22.0f * Scale) : (28.0f * Scale);
                    }
                    else
                    {
                        Scale = ((VarIdx == 0 || VarIdx == 2) ? (2.65f + R01 * 1.15f) : (2.05f + R01 * 0.95f)) * ParcelHeightMul * AlpineScaleMul;
                        TuftRadiusCm = (VarIdx == 0 || VarIdx == 2) ? (24.0f * Scale) : (32.0f * Scale);
                    }

                    if (RoadBuilder.IsTooCloseToAnyRoad(TuftPos, i, 14.0f + TuftRadiusCm)) continue;

                    const float Yaw = static_cast<float>((th >> 24) & 0x3Fu) * (360.0f / 64.0f);
                    UpsertGrassInstance(VarIdx, Route.Stations[i].DistanceM, TuftPos, Nrm, Scale, Yaw);
                }
            }
        }
        if (bCompletedAll && bAnyHit)
        {
            StationGrassSeeded[i] = 2; // Actually seeded with grass tufts
        }
    };

    for (int32 i = CenterIdx; i <= GEnd && TracesUsed < MaxTraces; ++i) SeedStationGrass(i);
    for (int32 i = CenterIdx - 1; i >= GStart && TracesUsed < MaxTraces; --i) SeedStationGrass(i);

    // Commit all newly-added grass instances in one batched AddInstances() call per variant!
    for (int32 v = 0; v < 6; ++v)
    {
        if (PendingGrassAdds[v].Num() > 0 && Comps[v])
        {
            Comps[v]->AddInstances(PendingGrassAdds[v], false);
            bUpdatedExisting[v] = false; // AddInstances already marks render state dirty cleanly
        }
    }

    int32 TotalSlots = 0;
    for (int32 v = 0; v < 6; ++v) TotalSlots += GrassSlots[v].Num();
    if (TotalSlots > 0)
    {
        const int32 Checks = FMath::Min(TotalSlots, 10);
        for (int32 k = 0; k < Checks; ++k)
        {
            int32 GIdx = (GrassVerifyCursor + k) % TotalSlots;
            uint8 v = 0;
            while (v < 5 && GIdx >= GrassSlots[v].Num())
            {
                GIdx -= GrassSlots[v].Num();
                ++v;
            }
            if (GIdx >= GrassSlots[v].Num()) continue;
            FRoadsideGrassSlot& Slot = GrassSlots[v][GIdx];
            if (!Slot.bActive) continue;
            if (Slot.StationDistM < CurRiderDistM - 12.0 || Slot.StationDistM > CurRiderDistM + 108.0) continue;

            FHitResult Hit;
            const FVector Start(Slot.WorldPos.X, Slot.WorldPos.Y, Slot.WorldPos.Z + 4000.0);
            const FVector End(Slot.WorldPos.X, Slot.WorldPos.Y, Slot.WorldPos.Z - 4000.0);
            if (AlpenRideMath::TraceVisibleTerrain(World, ACesium3DTileset::StaticClass(), Start, End, Slot.WorldPos.Z, 4000.0, QueryParams, Hit) &&
                FMath::Abs(Hit.Location.Z - Slot.WorldPos.Z) > 8.0)
            {
                Slot.WorldPos = Hit.Location;
                if (Comps[v])
                {
                    const float Sink = (v >= 4) ? 2.5f : 5.0f;
                    const FTransform Xform = BuildSlopeAlignedTransform(Hit.Location, Hit.ImpactNormal, Slot.YawDeg, Slot.Scale, MinZs[v], Sink, PivotOffsets[v], v < 4);
                    Comps[v]->UpdateInstanceTransform(Slot.InstanceIdx, Xform, false, false, true);
                    bUpdatedExisting[v] = true;
                }
            }
        }
        GrassVerifyCursor = (GrassVerifyCursor + Checks) % TotalSlots;
    }

    for (int32 v = 0; v < 6; ++v)
    {
        if (bUpdatedExisting[v] && Comps[v]) Comps[v]->MarkRenderStateDirty();
    }
}

void UAlpenRideFoliageComponent::ReverifyNearFoliage(const FVector& RefPos)
{
    UWorld* World = GetWorld();
    const int32 Count = PlacedNearFoliage.Num();
    if (!World || Count == 0) return;

    constexpr double MaxCheckRadSq = 12000.0 * 12000.0;
    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideFoliageReverify), true, GetOwner());
    QueryParams.bReturnPhysicalMaterial = false;

    TSet<UInstancedStaticMeshComponent*> DirtyComps;
    const int32 MaxScan = FMath::Min(Count, 300);
    constexpr int32 MaxTraces = 8;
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
        if (AlpenRideMath::TraceVisibleTerrain(World, ACesium3DTileset::StaticClass(), Start, End, Ref.CurrentZ, 4500.0, QueryParams, Hit) &&
            FMath::Abs(Hit.Location.Z - Ref.CurrentZ) > 10.0)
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

void UAlpenRideFoliageComponent::ReverifyNearTrees(const FVector& RefPos)
{
    UWorld* World = GetWorld();
    const int32 Count = PlacedTrees.Num();
    if (!World || Count == 0) return;

    constexpr double UrgentRadSq = 36000.0 * 36000.0;
    constexpr double RefineRadSq = 58000.0 * 58000.0;

    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideTreeReverify), true, GetOwner());
    QueryParams.bReturnPhysicalMaterial = false;

    TSet<UInstancedStaticMeshComponent*> DirtyComps;
    auto VerifyTreeRef = [&](FGroundedFoliageRef& Ref, bool bMarkVerified)
    {
        if (!Ref.Comp || Ref.InstanceIdx < 0) return;
        FHitResult Hit;
        const FVector Start(Ref.WorldXY.X, Ref.WorldXY.Y, Ref.CurrentZ + 12000.0);
        const FVector End(Ref.WorldXY.X, Ref.WorldXY.Y, Ref.CurrentZ - 12000.0);
        if (!AlpenRideMath::TraceVisibleTerrain(World, ACesium3DTileset::StaticClass(), Start, End, Ref.CurrentZ, 4500.0, QueryParams, Hit))
        {
            return;
        }

        if (bMarkVerified && GrassSettleTimerSec <= 0.0f)
        {
            Ref.bNearVerified = true;
        }

        if (FMath::Abs(Hit.Location.Z - Ref.CurrentZ) > 12.0 ||
            FMath::Abs(Hit.ImpactNormal.Z - Ref.CurrentNormalZ) > 0.08f)
        {
            Ref.CurrentZ = Hit.Location.Z;
            Ref.CurrentNormalZ = Hit.ImpactNormal.Z;
            const FTransform Xform = AlpenRideMath::ComputeGroundedTreeTransform(
                Hit.Location, Hit.ImpactNormal, Ref.YawDeg, Ref.Scale, Ref.MeshMinZ, Ref.bIsBroadleaf,
                GetComponentPivotOffsetLocal(Ref.Comp));
            Ref.Comp->UpdateInstanceTransform(Ref.InstanceIdx, Xform, false, false, true);
            DirtyComps.Add(Ref.Comp);
        }
    };

    const int32 UrgentScan = FMath::Min(Count, 800);
    int32 UrgentTraces = 0;
    for (int32 k = 0; k < UrgentScan && UrgentTraces < 10; ++k)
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

    const int32 RefineScan = FMath::Min(Count, 500);
    int32 RefineTraces = 0;
    for (int32 k = 0; k < RefineScan && RefineTraces < 8; ++k)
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

void UAlpenRideFoliageComponent::StreamGroundedFoliageNearRider(
    const AAlpenRideRoadBuilderActor& RoadBuilder,
    const FVector& RefPos,
    double RiderDistM)
{
    UWorld* World = GetWorld();
    if (!World || PendingItems.Num() == 0) return;

    // Compact placed tree items once >4000 items accumulate so PendingItems never bloats to 100k+ over a 40-min ride!
    // Keep unplaced items AND non-tree shrubs/rocks (reused across jumps/rebases).
    if (PendingItems.Num() > 4000)
    {
        int32 PlacedTreesInList = 0;
        for (const FPendingFoliageItem& It : PendingItems)
        {
            if (It.bIsTree && It.bPlaced) ++PlacedTreesInList;
        }
        if (PlacedTreesInList > PendingItems.Num() / 2)
        {
            PendingItems.RemoveAll([](const FPendingFoliageItem& It) { return It.bIsTree && It.bPlaced; });
            FoliageScanCursor = 0;
            if (PendingItems.Num() == 0) return;
        }
    }

    const bool bBulkLoading = IsBulkLoadingTrees();
    // Keep Nanite/VSM/DF AddInstances batches modest so tree streaming NEVER stalls RenderThread or spikes GPU to 108ms!
    const bool bAllowDistantFastDem = bBulkLoading || (TimeSinceLastTreeCommitSec >= 1.20f);

    constexpr double MaxTreeRadiusSq = 330000.0 * 330000.0;
    constexpr double MaxFoliageRadiusSq = 8500.0 * 8500.0;
    constexpr double NearPriorityRadSq = 46000.0 * 46000.0; // Raycast every tree within 460m so steep Gotthard cliffs NEVER float!
    constexpr double MidRangeCapRadSq = 120000.0 * 120000.0;
    constexpr int32 SoftDistantTreeCap = 36000;

    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideFoliageGround), true, GetOwner());
    QueryParams.bReturnPhysicalMaterial = false;

    const int32 MaxTracesPerTick = bBulkLoading ? 80 : 32;      // Foreground raycasts (<460m)
    const int32 MaxFastDemPerTick = bAllowDistantFastDem ? (bBulkLoading ? 64 : 24) : 0;
    const int32 MaxScanPerTick = bBulkLoading ? 6000 : 3000;
    int32 TracesUsed = 0;
    int32 FarTracesUsed = 0;
    int32 FastDemPlaced = 0;
    int32 PlacedThisBatch = 0;

    struct FTreeBatchEntry
    {
        FTransform Xform;
        FGroundedFoliageRef Ref;
    };
    TMap<UInstancedStaticMeshComponent*, TArray<FTreeBatchEntry>> PendingTreeBatches;
    const int32 RiderCenterIdx = RoadBuilder.FindStationIndexNearDist(RiderDistM);

    const int32 Total = PendingItems.Num();
    if (FoliageScanCursor >= Total) FoliageScanCursor = 0;

    auto PickTreeComponent = [&](const FPendingFoliageItem& Item, bool& bOutBroadleaf, float& OutScale) -> UInstancedStaticMeshComponent*
    {
        bOutBroadleaf = false;
        OutScale = Item.Scale;
        if (Item.Kind == 6 && OrchardTrees && OrchardTrees->GetStaticMesh())
        {
            bOutBroadleaf = true;
            OutScale = Item.Scale * 1.12f;
            return OrchardTrees;
        }
        switch (Item.Kind)
        {
            case 0:
                if ((PlacedTreeCount % 3) == 1 && YoungFirs && YoungFirs->GetStaticMesh()) return YoungFirs;
                if ((PlacedTreeCount % 3) == 2 && PineSaplingTrees && PineSaplingTrees->GetStaticMesh()) { OutScale = Item.Scale * 1.15f; return PineSaplingTrees; }
                return FirTreesA;
            case 1:
                if ((PlacedTreeCount % 2) == 0 && PineSaplingTrees && PineSaplingTrees->GetStaticMesh()) { OutScale = Item.Scale * 1.10f; return PineSaplingTrees; }
                return FirTreesB;
            case 2:
                return ((PlacedTreeCount % 2) == 0 && PineSaplingTrees && PineSaplingTrees->GetStaticMesh()) ? PineSaplingTrees : PineTreesA;
            case 3:
                return PineTreesB;
            case 4:
                bOutBroadleaf = true;
                if ((PlacedTreeCount % 2) == 0 && BeechCanopyTrees && BeechCanopyTrees->GetStaticMesh())
                {
                    // Full-crowned mature Swiss Beech (tree_small_02 scaled into 9-12m lush summer woodland canopy!)
                    OutScale = Item.Scale * 1.45f;
                    return BeechCanopyTrees;
                }
                return BroadleafTreesA;
            default:
                bOutBroadleaf = true;
                if ((PlacedTreeCount % 3) == 0 && BeechCanopyTrees && BeechCanopyTrees->GetStaticMesh())
                {
                    OutScale = Item.Scale * 1.38f;
                    return BeechCanopyTrees;
                }
                return BroadleafTreesB;
        }
    };

    auto ProcessItem = [&](FPendingFoliageItem& Item, double MaxDistOverrideSq) -> bool
    {
        if (Item.bPlaced) return false;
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

        // Grounded distant tree path (>460m): snap onto rendered Cesium tile so trees NEVER float in sky above coarse/missing ridges!
        if (Item.bIsTree && Item.bExactDem && DistSq > NearPriorityRadSq)
        {
            if (FastDemPlaced >= MaxFastDemPerTick || FarTracesUsed >= MaxFastDemPerTick) return false;
            if (PlacedTreeCount >= SoftDistantTreeCap && DistSq > MidRangeCapRadSq)
            {
                Item.bPlaced = true;
                UnplacedTreeEstimate = FMath::Max(0, UnplacedTreeEstimate - 1);
                return false;
            }

            ++FarTracesUsed;
            FHitResult FarHit;
            bool bSawFarTileset = false;
            const FVector FarStart = ApproxPos + FVector(0.0, 0.0, 140000.0);
            const FVector FarEnd = ApproxPos - FVector(0.0, 0.0, 140000.0);
            const bool bFarGrounded = AlpenRideMath::TraceVisibleTerrain(
                World, ACesium3DTileset::StaticClass(), FarStart, FarEnd, ApproxPos.Z, 45000.0, QueryParams, FarHit, false, &bSawFarTileset);
            if (!bSawFarTileset)
            {
                // Terrain tile is not visible/loaded here yet — defer so no tree ever floats in empty sky!
                return false;
            }
            if (!bFarGrounded)
            {
                Item.bPlaced = true;
                UnplacedTreeEstimate = FMath::Max(0, UnplacedTreeEstimate - 1);
                return false;
            }

            bool bIsBroadleaf = false;
            float TreeScale = Item.Scale;
            UInstancedStaticMeshComponent* Target = PickTreeComponent(Item, bIsBroadleaf, TreeScale);
            if (Target && Target->GetStaticMesh())
            {
                const float MeshMinZ = Target->GetStaticMesh()->GetBoundingBox().Min.Z;
                const FVector PivotOff = GetComponentPivotOffsetLocal(Target);
                const double FastSinkCm = (Item.Ele > 1100.0) ? 145.0 : 85.0;
                const FVector GroundLoc = FarHit.Location - FVector(0.0, 0.0, FastSinkCm);
                const FTransform Xform = AlpenRideMath::ComputeGroundedTreeTransform(
                    GroundLoc, FarHit.ImpactNormal, Item.YawDeg, TreeScale, MeshMinZ, bIsBroadleaf, PivotOff);

                FTreeBatchEntry Entry;
                Entry.Xform = Xform;
                Entry.Ref.Comp = Target;
                Entry.Ref.InstanceIdx = -1;
                Entry.Ref.WorldXY = FVector(FarHit.Location.X, FarHit.Location.Y, 0.0);
                Entry.Ref.CurrentZ = FarHit.Location.Z;
                Entry.Ref.CurrentNormalZ = FarHit.ImpactNormal.Z;
                Entry.Ref.Scale = TreeScale;
                Entry.Ref.YawDeg = Item.YawDeg;
                Entry.Ref.MeshMinZ = MeshMinZ;
                Entry.Ref.bIsTree = true;
                Entry.Ref.bIsBroadleaf = bIsBroadleaf;
                Entry.Ref.bNearVerified = false; // ReverifyNearTrees() auto-snaps cleanly if rider cycles within 360m!
                PendingTreeBatches.FindOrAdd(Target).Add(MoveTemp(Entry));
                ++PlacedTreeCount;
                ++FastDemPlaced;
                ++PlacedThisBatch;
            }
            Item.bPlaced = true;
            UnplacedTreeEstimate = FMath::Max(0, UnplacedTreeEstimate - 1);
            return true;
        }

        if (TracesUsed >= MaxTracesPerTick) return false;

        ++TracesUsed;
        FHitResult Hit;
        const FVector Start = ApproxPos + FVector(0.0, 0.0, 140000.0);
        const FVector End = ApproxPos - FVector(0.0, 0.0, 140000.0);
        const double MaxHitDevCm = Item.bExactDem ? 4500.0 : 12000.0;
        if (!AlpenRideMath::TraceVisibleTerrain(World, ACesium3DTileset::StaticClass(), Start, End, ApproxPos.Z, MaxHitDevCm, QueryParams, Hit))
        {
            return false;
        }

        if (DistSq < 42000.0 * 42000.0)
        {
            const float RoadClearanceCm = Item.bIsTree ? 230.0f : 120.0f;
            if (RoadBuilder.IsTooCloseToAnyRoad(Hit.Location, RiderCenterIdx, RoadClearanceCm))
            {
                Item.bPlaced = true;
                if (Item.bIsTree) UnplacedTreeEstimate = FMath::Max(0, UnplacedTreeEstimate - 1);
                return false;
            }
        }

        UInstancedStaticMeshComponent* Target = nullptr;
        float SinkCm = 28.0f;
        float NormalBlend = 0.0f;
        bool bIsBroadleaf = false;
        float EffectiveScale = Item.Scale;
        if (Item.bIsTree)
        {
            if (Hit.ImpactNormal.Z < 0.55f)
            {
                Item.bPlaced = true;
                UnplacedTreeEstimate = FMath::Max(0, UnplacedTreeEstimate - 1);
                return false;
            }
            Target = PickTreeComponent(Item, bIsBroadleaf, EffectiveScale);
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
                case 0: Target = ((PlacedFoliageCount % 2) == 0 && ForestShrubA && ForestShrubA->GetStaticMesh()) ? ForestShrubA : RoadsideShrubs; SinkCm = 14.0f; NormalBlend = 0.25f; break;
                case 1: Target = ForestFerns;    SinkCm = 8.0f;  NormalBlend = 0.55f; break;
                case 2: Target = ((PlacedFoliageCount % 2) == 0 && AlpineBoulders && AlpineBoulders->GetStaticMesh()) ? AlpineBoulders : AlpineRocks; SinkCm = 24.0f; NormalBlend = 0.30f; break;
                default: Target = ((PlacedFoliageCount % 2) == 0 && ForestShrubB && ForestShrubB->GetStaticMesh()) ? ForestShrubB : HedgeShrubs; SinkCm = 14.0f; NormalBlend = 0.25f; break;
            }
        }

        if (Target && Target->GetStaticMesh())
        {
            const float MeshMinZ = Target->GetStaticMesh()->GetBoundingBox().Min.Z;
            const FVector PivotOff = GetComponentPivotOffsetLocal(Target);
            if (Item.bIsTree)
            {
                const FTransform Xform = AlpenRideMath::ComputeGroundedTreeTransform(
                    Hit.Location, Hit.ImpactNormal, Item.YawDeg, EffectiveScale, MeshMinZ, bIsBroadleaf, PivotOff);
                FTreeBatchEntry Entry;
                Entry.Xform = Xform;
                Entry.Ref.Comp = Target;
                Entry.Ref.InstanceIdx = -1;
                Entry.Ref.WorldXY = FVector(Hit.Location.X, Hit.Location.Y, 0.0);
                Entry.Ref.CurrentZ = Hit.Location.Z;
                Entry.Ref.CurrentNormalZ = Hit.ImpactNormal.Z;
                Entry.Ref.Scale = EffectiveScale;
                Entry.Ref.YawDeg = Item.YawDeg;
                Entry.Ref.MeshMinZ = MeshMinZ;
                Entry.Ref.bIsTree = true;
                Entry.Ref.bIsBroadleaf = bIsBroadleaf;
                Entry.Ref.bNearVerified = (DistSq <= 22000.0 * 22000.0 && GrassSettleTimerSec <= 0.0f);
                PendingTreeBatches.FindOrAdd(Target).Add(MoveTemp(Entry));
                ++PlacedTreeCount;
            }
            else
            {
                const float Nz = FMath::Clamp(Hit.ImpactNormal.Z, 0.50f, 1.0f);
                const float SlopeSink = 28.0f * EffectiveScale * FMath::Sqrt(FMath::Max(0.0f, 1.0f - Nz * Nz)) / Nz;
                const FVector UpVec = FMath::Lerp(FVector::UpVector, Hit.ImpactNormal, NormalBlend).GetSafeNormal();
                const FQuat AlignQ = FQuat::FindBetweenNormals(FVector::UpVector, UpVec);
                const FQuat YawQ(FVector::UpVector, FMath::DegreesToRadians(Item.YawDeg));
                const FQuat Rot = AlignQ * YawQ;
                const FVector TargetGroundPos = Hit.Location - FVector(0.0, 0.0, (FMath::Max(0.0f, MeshMinZ) * EffectiveScale) + SinkCm + SlopeSink);
                const FVector GroundPos = TargetGroundPos - Rot.RotateVector(PivotOff * EffectiveScale);
                const FTransform Xform(Rot, GroundPos, FVector(EffectiveScale));

                const int32 InstIdx = Target->AddInstance(Xform, false);
                FGroundedFoliageRef Ref;
                Ref.Comp = Target;
                Ref.InstanceIdx = InstIdx;
                Ref.WorldXY = FVector(Hit.Location.X, Hit.Location.Y, 0.0);
                Ref.CurrentZ = Hit.Location.Z;
                Ref.CurrentNormalZ = Hit.ImpactNormal.Z;
                Ref.Scale = EffectiveScale;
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
        if (Item.bIsTree) UnplacedTreeEstimate = FMath::Max(0, UnplacedTreeEstimate - 1);
        ++PlacedThisBatch;
        return true;
    };

    // Pass 1: Immediate roadside forests & shrubs (<260m) with exact Cesium raycasts
    for (int32 Checked = 0; Checked < Total && Checked < MaxScanPerTick && TracesUsed < MaxTracesPerTick; ++Checked)
    {
        const int32 Idx = (FoliageScanCursor + Checked) % Total;
        ProcessItem(PendingItems[Idx], NearPriorityRadSq);
    }

    // Pass 2: Distant mountain ridges (260m..3.3km) — uses zero-raycast DTM2 fast path up to 450/tick!
    for (int32 Checked = 0; Checked < Total && Checked < MaxScanPerTick && (TracesUsed < MaxTracesPerTick || FastDemPlaced < MaxFastDemPerTick); ++Checked)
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

    if (PendingTreeBatches.Num() > 0)
    {
        TimeSinceLastTreeCommitSec = 0.0f;
    }

    if (PlacedThisBatch >= 16)
    {
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Placed +%d botanical instances (raycasts=%d, fastDTM2=%d, totalTrees=%d, foliage=%d)"),
            PlacedThisBatch, TracesUsed, FastDemPlaced, PlacedTreeCount, PlacedFoliageCount);
    }
}

int32 UAlpenRideFoliageComponent::GetTreesPendingCount() const
{
    int32 Unplaced = FMath::Max(0, IncomingRawTrees.Num() - IncomingDrainCursor);
    for (const FPendingFoliageItem& Item : PendingItems)
    {
        if (!Item.bPlaced) ++Unplaced;
    }
    return Unplaced;
}
