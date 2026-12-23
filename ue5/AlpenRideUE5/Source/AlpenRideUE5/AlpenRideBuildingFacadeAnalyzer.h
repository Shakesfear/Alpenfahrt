#pragma once

#include "CoreMinimal.h"
#include "UObject/Object.h"
#include "Cesium3DTilesetLifecycleEventReceiver.h"
#include "AlpenRideBuildingFacadeAnalyzer.generated.h"

class UTexture2D;

/**
 * Intercepts loaded swisstopo swissBUILDINGS3D 3D Tiles primitives BEFORE GPU resource upload
 * (CustomizeMaterial) and bakes exact per-building and per-wall-face architectural facade data
 * into vertex buffers (UV0, UV1, UV2, VertexColor):
 *
 *   - UV0: (uBay, vFloor)
 *       uBay   = symmetric integer-bay horizontal coordinate (<0 or >=NBays -> solid corner masonry; -10 -> no windows)
 *       vFloor = building-aligned vertical floor coordinate (<0 -> stone plinth; 0..WallNFloors -> full floors; >=WallNFloors -> gable)
 *   - UV1: (distToLeftRoofM, distToRightRoofM)
 *       Exact affine vertical clearance (meters) below the wall's left & right roof slope lines!
 *       min(UV1.x, UV1.y) is exact vertical clearance below any flat eave, gable slope, or shed roof.
 *   - UV2: (BldgCenter.X - VertWorld.X, BldgCenter.Y - VertWorld.Y)
 *       Origin-rebase-invariant offset so WP.xy + UV2.xy equals the building's exact center across ALL walls & roofs,
 *       guaranteeing 100% uniform BFS GWR archetype lookup per building (zero edge bleeding or style splits!).
 *   - VertexColor (linear RGBA8):
 *       R = NBays (0..250; 0 = narrow strip / silo / non-window wall)
 *       G = WallNFloors (0..240; <=240 marks valid baked mesh data vs legacy fallback)
 *       B = Stable geographic per-building Seed1 (0..254)
 *       A = Stable geographic per-building Seed2 (0..254)
 */
UCLASS()
class ALPENRIDEUE5_API UAlpenRideBuildingLifecycleReceiver
    : public UObject
    , public ICesium3DTilesetLifecycleEventReceiver
{
    GENERATED_BODY()

public:
    UPROPERTY()
    TObjectPtr<UTexture2D> GwrRuntimeTex;

    virtual void CustomizeMaterial(
        ICesiumLoadedTilePrimitive& TilePrimitive,
        UMaterialInstanceDynamic& Material,
        const UCesiumMaterialUserData* CesiumData,
        const CesiumGltf::Material& GltfMaterial) override;

private:
    void AnalyzeAndBakeMesh(ICesiumLoadedTilePrimitive& TilePrimitive);
};
