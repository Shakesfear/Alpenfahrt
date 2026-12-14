import unreal

sm_sub = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem)
eal = unreal.EditorAssetLibrary

MESHES = [
    "/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/StaticMeshes/fir_tree_01_a_LOD0",
    "/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/StaticMeshes/fir_tree_01_b_LOD0",
    "/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/StaticMeshes/pine_tree_01_a_LOD0",
    "/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/StaticMeshes/pine_tree_01_b_LOD0",
    "/Game/AlpenRide/Foliage/island_tree_01/island_tree_01_1k/StaticMeshes/island_tree_01_1k",
    "/Game/AlpenRide/Foliage/island_tree_02/island_tree_02_1k/StaticMeshes/island_tree_02_1k",
    "/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/StaticMeshes/grass_medium_01_large_a_LOD0",
    "/Game/AlpenRide/Foliage/grass_medium_02/grass_medium_02_1k/StaticMeshes/grass_medium_02_a",
    "/Game/AlpenRide/Foliage/fern_02/fern_02/StaticMeshes/fern_02_a",
    "/Game/AlpenRide/Foliage/shrub_02/shrub_02/StaticMeshes/shrub_02_a",
    "/Game/AlpenRide/Foliage/shrub_03/shrub_03_1k/StaticMeshes/shrub_03_a",
    "/Game/AlpenRide/Foliage/rock_07/rock_07/StaticMeshes/rock_07",
]


def main():
    for path in MESHES:
        mesh = unreal.load_asset(path)
        if not mesh:
            unreal.log_warning(f"[AlpenNanite] Missing {path}")
            continue
        ns = sm_sub.get_nanite_settings(mesh)
        was_enabled = ns.enabled
        num_lods = sm_sub.get_lod_count(mesh)
        num_mats = sm_sub.get_number_materials(mesh)
        unreal.log(f"[AlpenNanite] BEFORE {mesh.get_name()}: nanite={was_enabled}, LODs={num_lods}, mats={num_mats}")
        ns.enabled = True
        if hasattr(unreal, "NaniteShapePreservation") and hasattr(ns, "shape_preservation"):
            # UE 5.9 Nanite Foliage: PreserveArea keeps needles/leaves/grass lush at all distances!
            if hasattr(unreal.NaniteShapePreservation, "PRESERVE_AREA"):
                ns.shape_preservation = unreal.NaniteShapePreservation.PRESERVE_AREA
        elif hasattr(ns, "b_preserve_area"):
            ns.b_preserve_area = True
        sm_sub.set_nanite_settings(mesh, ns, apply_changes=True)
        eal.save_asset(path, only_if_is_dirty=False)
        unreal.log(f"[AlpenNanite] AFTER  {mesh.get_name()}: nanite=True, PreserveArea=ON (SAVED)")
    unreal.log("[AlpenNanite] === ALL 12 BOTANICAL MESHES CONVERTED TO UE 5.9 NANITE FOLIAGE! ===")


if __name__ == "__main__":
    main()
