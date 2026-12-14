import unreal

mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

for path in [
    "/Game/AlpenRide/Materials/M_AlpenFoliageMasked",
    "/Game/AlpenRide/Materials/M_AlpenFoliageOpaque",
    "/Game/AlpenRide/Materials/M_AlpenBarkOpaque",
]:
    m = unreal.load_asset(path)
    if isinstance(m, unreal.Material):
        m.set_editor_property("used_with_nanite", True)
        m.set_editor_property("used_with_instanced_static_meshes", True)
        mat_lib.recompile_material(m)
        eal.save_asset(path, only_if_is_dirty=False)
        unreal.log(f"[AlpenNaniteFlags] Saved UsedWithNanite=True on {path}")
