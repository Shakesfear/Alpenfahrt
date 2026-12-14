import unreal

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

DEST_MAT = "/Game/AlpenRide/Materials"
DEST_INST = "/Game/AlpenRide/Materials/FoliageInstances"


def must_connect_expr(src, src_pin, dst, dst_pin):
    if not mat_lib.connect_material_expressions(src, src_pin, dst, dst_pin):
        raise RuntimeError(f"Failed connect {src.get_name()}.{src_pin} -> {dst.get_name()}.{dst_pin}")


def must_connect_prop(src, src_pin, prop):
    if not mat_lib.connect_material_property(src, src_pin, prop):
        raise RuntimeError(f"Failed connect {src.get_name()}.{src_pin} -> {prop}")


def set_nanite_and_ism_flags(mat):
    for prop_name in ("used_with_instanced_static_meshes", "used_with_nanite"):
        try:
            mat.set_editor_property(prop_name, True)
        except Exception:
            pass


def build_rgba_masked_foliage_master(mpc):
    name = "M_AlpenFoliageRGBA"
    path = f"{DEST_MAT}/{name}"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset(name, DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())

    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True)
    mat.set_editor_property("opacity_mask_clip_value", 0.30)
    set_nanite_and_ism_flags(mat)

    fb_diff = unreal.load_asset("/Game/AlpenRide/Foliage/dandelion_01/dandelion_01_2k/Textures/dandelion_01_diff-dandelion_01_alpha")
    fb_nor  = unreal.load_asset("/Game/AlpenRide/Foliage/dandelion_01/dandelion_01_2k/Textures/dandelion_01_nor_gl")

    albedo = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -640, -260)
    albedo.set_editor_property("parameter_name", "AlbedoTex")
    if fb_diff:
        albedo.texture = fb_diff

    tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -640, -460)
    tint.set_editor_property("parameter_name", "TintColor")
    tint.set_editor_property("default_value", unreal.LinearColor(1.0, 1.0, 1.0, 1.0))

    mul_col = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -240, -280)
    must_connect_expr(albedo, "RGB", mul_col, "A")
    must_connect_expr(tint, "", mul_col, "B")
    must_connect_prop(mul_col, "", unreal.MaterialProperty.MP_BASE_COLOR)
    must_connect_prop(albedo, "A", unreal.MaterialProperty.MP_OPACITY_MASK)

    sss_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -360, -60)
    sss_c.set_editor_property("constant", unreal.LinearColor(0.55, 0.62, 0.28, 1.0))
    sss_m = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -100, -80)
    must_connect_expr(mul_col, "", sss_m, "A")
    must_connect_expr(sss_c, "", sss_m, "B")
    must_connect_prop(sss_m, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)

    rough = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -100, 80)
    rough.set_editor_property("r", 0.56)
    must_connect_prop(rough, "", unreal.MaterialProperty.MP_ROUGHNESS)

    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -640, 180)
    nor.set_editor_property("parameter_name", "NormalTex")
    nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fb_nor:
        nor.texture = fb_nor
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenFloraBind] Built Nanite-safe RGBA masked master: {path}")
    return mat


def make_mi(name, parent, diff_path, nor_path, tint=(1.0, 1.0, 1.0)):
    path = f"{DEST_INST}/{name}"
    if eal.does_asset_exist(path):
        mi = unreal.load_asset(path)
    else:
        mi = asset_tools.create_asset(name, DEST_INST, unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())
    mi.set_editor_property("parent", parent)
    diff_tex = unreal.load_asset(diff_path)
    nor_tex = unreal.load_asset(nor_path)
    if diff_tex:
        mat_lib.set_material_instance_texture_parameter_value(mi, "AlbedoTex", diff_tex)
    if nor_tex:
        mat_lib.set_material_instance_texture_parameter_value(mi, "NormalTex", nor_tex)
    mat_lib.set_material_instance_vector_parameter_value(mi, "TintColor", unreal.LinearColor(tint[0], tint[1], tint[2], 1.0))
    mat_lib.update_material_instance(mi)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenFloraBind] Saved MI: {path}")
    return mi


def bind_mesh_materials(mesh_path, slot_map):
    mesh = unreal.load_asset(mesh_path)
    if not mesh:
        raise RuntimeError(f"Missing mesh {mesh_path}")
    mats = mesh.get_editor_property("static_materials")
    for idx, sm in enumerate(mats):
        slot_name = str(sm.get_editor_property("material_slot_name"))
        chosen = slot_map.get(slot_name) or slot_map.get(idx) or slot_map.get("default")
        if chosen:
            sm.set_editor_property("material_interface", chosen)
            unreal.log(f"[AlpenFloraBind] Bound {mesh_path}[{idx}:{slot_name}] -> {chosen.get_name()}")
    mesh.set_editor_property("static_materials", mats)
    eal.save_asset(mesh_path, only_if_is_dirty=False)


def main():
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    # Also ensure existing foliage masters have used_with_nanite=True saved
    for m_name in ("M_AlpenFoliageMasked", "M_AlpenFoliageOpaque"):
        m = unreal.load_asset(f"{DEST_MAT}/{m_name}")
        if m:
            set_nanite_and_ism_flags(m)
            mat_lib.recompile_material(m)
            eal.save_asset(f"{DEST_MAT}/{m_name}", only_if_is_dirty=False)

    rgba_master = build_rgba_masked_foliage_master(mpc)
    opaque_master = unreal.load_asset(f"{DEST_MAT}/M_AlpenFoliageOpaque")

    mi_dand = make_mi(
        "MI_Dandelion", rgba_master,
        "/Game/AlpenRide/Foliage/dandelion_01/dandelion_01_2k/Textures/dandelion_01_diff-dandelion_01_alpha",
        "/Game/AlpenRide/Foliage/dandelion_01/dandelion_01_2k/Textures/dandelion_01_nor_gl",
        (1.08, 1.05, 0.90),
    )
    mi_cel = make_mi(
        "MI_Celandine", rgba_master,
        "/Game/AlpenRide/Foliage/celandine_01/celandine_01_2k/Textures/celandine_01_diff-celandine_01_alpha",
        "/Game/AlpenRide/Foliage/celandine_01/celandine_01_2k/Textures/celandine_01_nor_gl",
        (1.05, 1.05, 0.92),
    )
    mi_fir_br = make_mi(
        "MI_FirSaplingBranches", opaque_master,
        "/Game/AlpenRide/Foliage/fir_sapling_medium/fir_sapling_medium_2k/Textures/fir_sapling_medium_branches_diff",
        "/Game/AlpenRide/Foliage/fir_sapling_medium/fir_sapling_medium_2k/Textures/fir_sapling_medium_branches_nor_gl",
        (0.92, 0.95, 0.88),
    )
    mi_fir_dead = make_mi(
        "MI_FirSaplingDead", opaque_master,
        "/Game/AlpenRide/Foliage/fir_sapling_medium/fir_sapling_medium_2k/Textures/fir_sapling_medium_branches_diff1",
        "/Game/AlpenRide/Foliage/fir_sapling_medium/fir_sapling_medium_2k/Textures/fir_sapling_medium_branches_nor_gl1",
        (0.85, 0.82, 0.78),
    )
    mi_fir_tw = make_mi(
        "MI_FirSaplingTwigs", rgba_master,
        "/Game/AlpenRide/Foliage/fir_sapling_medium/fir_sapling_medium_2k/Textures/fir_sapling_medium_twigs_diff-fir_sapling_medium_twigs_alpha",
        "/Game/AlpenRide/Foliage/fir_sapling_medium/fir_sapling_medium_2k/Textures/fir_sapling_medium_twigs_nor_gl",
        (0.88, 1.02, 0.80),
    )

    bind_mesh_materials(
        "/Game/AlpenRide/Foliage/dandelion_01/dandelion_01_2k/StaticMeshes/dandelion_01_a_LOD0",
        {"default": mi_dand},
    )
    bind_mesh_materials(
        "/Game/AlpenRide/Foliage/celandine_01/celandine_01_2k/StaticMeshes/celandine_01_c_LOD0",
        {"default": mi_cel},
    )
    bind_mesh_materials(
        "/Game/AlpenRide/Foliage/fir_sapling_medium/fir_sapling_medium_2k/StaticMeshes/fir_sapling_medium_a_LOD0",
        {
            "fir_sapling_medium_branches": mi_fir_br,
            "fir_sapling_medium_branches_dead": mi_fir_dead,
            "fir_sapling_medium_twigs": mi_fir_tw,
            "default": mi_fir_tw,
        },
    )
    unreal.log("[AlpenFloraBind] === ALL NEW ALPINE FLORA NANITE MATERIALS BOUND! ===")


if __name__ == "__main__":
    main()
