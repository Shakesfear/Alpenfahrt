import os
import unreal

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

RAW_ALPHA_DIR = "D:/Projects/CyclingApp/ue5/AlpenRideUE5/RawAssets/AlphaMasks"
DEST_ALPHA_DIR = "/Game/AlpenRide/Materials/AlphaMasks"


def must_connect_expr(src, src_pin, dst, dst_pin):
    ok = mat_lib.connect_material_expressions(src, src_pin, dst, dst_pin)
    if not ok:
        raise RuntimeError(f"Failed connect_material_expressions({src.get_name()}.{src_pin} -> {dst.get_name()}.{dst_pin})")


def must_connect_prop(src, src_pin, prop):
    ok = mat_lib.connect_material_property(src, src_pin, prop)
    if not ok:
        raise RuntimeError(f"Failed connect_material_property({src.get_name()}.{src_pin} -> {prop})")


def import_alpha_masks():
    files = [
        "fir_tree_01_twig_alpha_1k.png",
        "island_tree_01_leaves_alpha_1k.png",
        "island_tree_02_leaves_alpha_1k.png",
        "grass_medium_01_alpha_1k.png",
        "grass_medium_02_alpha_1k.png",
        "fern_02_alpha_1k.png",
    ]
    tasks = []
    for fn in files:
        src_path = os.path.join(RAW_ALPHA_DIR, fn).replace("\\", "/")
        if not os.path.exists(src_path):
            raise RuntimeError(f"Missing raw alpha PNG: {src_path}")
        t = unreal.AssetImportTask()
        t.filename = src_path
        t.destination_path = DEST_ALPHA_DIR
        t.destination_name = os.path.splitext(fn)[0]
        t.replace_existing = True
        t.automated = True
        t.save = True
        tasks.append(t)

    asset_tools.import_asset_tasks(tasks)

    imported = {}
    for fn in files:
        base = os.path.splitext(fn)[0]
        asset_path = f"{DEST_ALPHA_DIR}/{base}"
        tex = unreal.load_asset(asset_path)
        if not tex:
            raise RuntimeError(f"Failed to load imported alpha texture: {asset_path}")
        tex.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_MASKS)
        tex.set_editor_property("srgb", False)
        tex.set_editor_property("mip_gen_settings", unreal.TextureMipGenSettings.TMGS_SHARPEN4)
        eal.save_asset(asset_path, only_if_is_dirty=False)
        imported[base] = tex
        unreal.log(f"[AlpenFoliageFix] Imported alpha mask {asset_path}")
    return imported


def create_foliage_masked_master(default_alpha_tex):
    dest = "/Game/AlpenRide/Materials"
    name = "M_AlpenFoliageMasked"
    path = f"{dest}/{name}"
    if eal.does_asset_exist(path):
        eal.delete_asset(path)

    factory = unreal.MaterialFactoryNew()
    mat = asset_tools.create_asset(name, dest, unreal.Material, factory)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True)
    mat.set_editor_property("used_with_instanced_static_meshes", True)
    mat.set_editor_property("opacity_mask_clip_value", 0.22)

    fallback_diff = unreal.load_asset("/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/Textures/fir_tree_01_twig_diff-fir_tree_01_twig_alpha")
    fallback_nor  = unreal.load_asset("/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/Textures/fir_tree_01_twig_nor_gl")

    albedo = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -560, -280)
    albedo.set_editor_property("parameter_name", "AlbedoTex")
    if fallback_diff:
        albedo.texture = fallback_diff

    tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -560, -480)
    tint.set_editor_property("parameter_name", "TintColor")
    tint.set_editor_property("default_value", unreal.LinearColor(1.0, 1.0, 1.0, 1.0))

    mul_col = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -240, -320)
    must_connect_expr(albedo, "", mul_col, "A")
    must_connect_expr(tint, "", mul_col, "B")
    must_connect_prop(mul_col, "", unreal.MaterialProperty.MP_BASE_COLOR)

    # Real photo-scanned Poly Haven alpha mask texture (R channel -> OpacityMask!)
    alpha_samp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -560, -20)
    alpha_samp.set_editor_property("parameter_name", "AlphaMaskTex")
    alpha_samp.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_MASKS
    if default_alpha_tex:
        alpha_samp.texture = default_alpha_tex
    must_connect_prop(alpha_samp, "R", unreal.MaterialProperty.MP_OPACITY_MASK)

    # Subsurface scattering glow for realistic sunlit foliage canopies
    sss_tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -560, 200)
    sss_tint.set_editor_property("constant", unreal.LinearColor(0.38, 0.58, 0.22, 1.0))
    mul_sss = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -240, 160)
    must_connect_expr(mul_col, "", mul_sss, "A")
    must_connect_expr(sss_tint, "", mul_sss, "B")
    must_connect_prop(mul_sss, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)

    rough = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -240, 290)
    rough.set_editor_property("r", 0.64)
    must_connect_prop(rough, "", unreal.MaterialProperty.MP_ROUGHNESS)

    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -560, 380)
    nor.set_editor_property("parameter_name", "NormalTex")
    nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fallback_nor:
        nor.texture = fallback_nor
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenFoliageFix] Built {path} (Masked TwoSidedFoliage + Real AlphaMaskTex)")
    return mat


def create_foliage_opaque_master():
    dest = "/Game/AlpenRide/Materials"
    name = "M_AlpenFoliageOpaque"
    path = f"{dest}/{name}"
    if eal.does_asset_exist(path):
        eal.delete_asset(path)

    factory = unreal.MaterialFactoryNew()
    mat = asset_tools.create_asset(name, dest, unreal.Material, factory)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True)
    mat.set_editor_property("used_with_instanced_static_meshes", True)

    fallback_diff = unreal.load_asset("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/Textures/pine_tree_01_twig_diff")
    fallback_nor  = unreal.load_asset("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/Textures/pine_tree_01_twig_nor_gl")

    albedo = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -560, -240)
    albedo.set_editor_property("parameter_name", "AlbedoTex")
    if fallback_diff:
        albedo.texture = fallback_diff

    tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -560, -440)
    tint.set_editor_property("parameter_name", "TintColor")
    tint.set_editor_property("default_value", unreal.LinearColor(1.0, 1.0, 1.0, 1.0))

    mul_col = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -240, -280)
    must_connect_expr(albedo, "", mul_col, "A")
    must_connect_expr(tint, "", mul_col, "B")
    must_connect_prop(mul_col, "", unreal.MaterialProperty.MP_BASE_COLOR)

    sss_tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -560, 40)
    sss_tint.set_editor_property("constant", unreal.LinearColor(0.32, 0.50, 0.18, 1.0))
    mul_sss = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -240, 40)
    must_connect_expr(mul_col, "", mul_sss, "A")
    must_connect_expr(sss_tint, "", mul_sss, "B")
    must_connect_prop(mul_sss, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)

    rough = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -240, 180)
    rough.set_editor_property("r", 0.68)
    must_connect_prop(rough, "", unreal.MaterialProperty.MP_ROUGHNESS)

    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -560, 280)
    nor.set_editor_property("parameter_name", "NormalTex")
    nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fallback_nor:
        nor.texture = fallback_nor
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenFoliageFix] Built {path} (Opaque TwoSidedFoliage for 3D needles & shrubs)")
    return mat


def create_bark_opaque_master():
    dest = "/Game/AlpenRide/Materials"
    name = "M_AlpenBarkOpaque"
    path = f"{dest}/{name}"
    if eal.does_asset_exist(path):
        eal.delete_asset(path)

    factory = unreal.MaterialFactoryNew()
    mat = asset_tools.create_asset(name, dest, unreal.Material, factory)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("two_sided", True)
    mat.set_editor_property("used_with_instanced_static_meshes", True)

    fallback_diff = unreal.load_asset("/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/Textures/fir_tree_01_bark_diff")
    fallback_nor  = unreal.load_asset("/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/Textures/fir_tree_01_bark_nor_gl")

    albedo = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -480, -180)
    albedo.set_editor_property("parameter_name", "AlbedoTex")
    if fallback_diff:
        albedo.texture = fallback_diff
    must_connect_prop(albedo, "", unreal.MaterialProperty.MP_BASE_COLOR)

    rough = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -220, 40)
    rough.set_editor_property("r", 0.85)
    must_connect_prop(rough, "", unreal.MaterialProperty.MP_ROUGHNESS)

    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -480, 200)
    nor.set_editor_property("parameter_name", "NormalTex")
    nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fallback_nor:
        nor.texture = fallback_nor
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenFoliageFix] Built {path}")
    return mat


def make_mic(mic_name, parent_mat, diff_path, nor_path=None, alpha_tex=None, tint=None):
    dest = "/Game/AlpenRide/Materials/FoliageInstances"
    full = f"{dest}/{mic_name}"
    if eal.does_asset_exist(full):
        eal.delete_asset(full)

    factory = unreal.MaterialInstanceConstantFactoryNew()
    mic = asset_tools.create_asset(mic_name, dest, unreal.MaterialInstanceConstant, factory)
    mat_lib.set_material_instance_parent(mic, parent_mat)

    diff_tex = unreal.load_asset(diff_path) if diff_path else None
    if not diff_tex:
        unreal.log_warning(f"[AlpenFoliageFix] Missing AlbedoTex for {mic_name}: {diff_path}")
    else:
        mat_lib.set_material_instance_texture_parameter_value(mic, "AlbedoTex", diff_tex)

    if alpha_tex is not None:
        mat_lib.set_material_instance_texture_parameter_value(mic, "AlphaMaskTex", alpha_tex)

    nor_tex = unreal.load_asset(nor_path) if nor_path else None
    if nor_tex:
        mat_lib.set_material_instance_texture_parameter_value(mic, "NormalTex", nor_tex)

    if tint is not None:
        mat_lib.set_material_instance_vector_parameter_value(mic, "TintColor", unreal.LinearColor(tint[0], tint[1], tint[2], 1.0))

    mat_lib.update_material_instance(mic)
    eal.save_asset(full, only_if_is_dirty=False)
    return mic


def patch_mesh_slots(mesh_path, slot_rules):
    mesh = unreal.load_asset(mesh_path)
    if not mesh:
        unreal.log_warning(f"[AlpenFoliageFix] Missing mesh {mesh_path}")
        return
    static_mats = mesh.get_editor_property("static_materials")
    for idx, sm in enumerate(static_mats):
        slot_name = str(sm.get_editor_property("material_slot_name")).lower()
        cur_mat = sm.get_editor_property("material_interface")
        cur_name = cur_mat.get_name().lower() if cur_mat else ""
        key = slot_name + " " + cur_name
        matched = None
        for substr, mic in slot_rules:
            if substr in key:
                matched = mic
                break
        if matched is None and len(slot_rules) > 0:
            matched = slot_rules[-1][1]
        if matched:
            mesh.set_material(idx, matched)
            unreal.log(f"[AlpenFoliageFix]   {mesh.get_name()}[{idx}] ({slot_name}) -> {matched.get_name()}")
    eal.save_asset(mesh_path, only_if_is_dirty=False)


def main():
    # 1. Enable InstancedStaticMeshes on M_SwissPaintWhite & M_SwissGuardrail (for crisp white bollards & rails!)
    for mpath in ["/Game/AlpenRide/Materials/M_SwissPaintWhite", "/Game/AlpenRide/Materials/M_SwissGuardrail"]:
        m = unreal.load_asset(mpath)
        if isinstance(m, unreal.Material):
            m.set_editor_property("used_with_instanced_static_meshes", True)
            mat_lib.recompile_material(m)
            eal.save_asset(mpath, only_if_is_dirty=False)

    # 2. Import the 6 real Poly Haven alpha mask PNGs!
    alphas = import_alpha_masks()

    # 3. Build Masked TwoSidedFoliage + Opaque TwoSidedFoliage + Bark Opaque master materials
    m_fol_masked = create_foliage_masked_master(alphas["fir_tree_01_twig_alpha_1k"])
    m_fol_opaque = create_foliage_opaque_master()
    m_bark = create_bark_opaque_master()

    # 4. Create clean MaterialInstances for every real Poly Haven botanical species!
    mi_fir_twig = make_mic("MI_FirTwig", m_fol_masked,
        "/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/Textures/fir_tree_01_twig_diff-fir_tree_01_twig_alpha",
        "/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/Textures/fir_tree_01_twig_nor_gl",
        alpha_tex=alphas["fir_tree_01_twig_alpha_1k"],
        tint=(0.86, 1.02, 0.80))
    mi_fir_bark = make_mic("MI_FirBark", m_bark,
        "/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/Textures/fir_tree_01_bark_diff",
        "/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/Textures/fir_tree_01_bark_nor_gl")

    # pine_tree_01_twig has modeled 3D needles & pine cones (opaque in glTF, no alpha card!)
    mi_pine_twig = make_mic("MI_PineTwig", m_fol_opaque,
        "/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/Textures/pine_tree_01_twig_diff",
        "/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/Textures/pine_tree_01_twig_nor_gl",
        tint=(0.90, 1.05, 0.84))
    mi_pine_bark = make_mic("MI_PineBark", m_bark,
        "/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/Textures/pine_tree_01_bark_diff",
        "/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/Textures/pine_tree_01_bark_nor_gl")

    mi_oak1_leaf = make_mic("MI_Broadleaf1Leaves", m_fol_masked,
        "/Game/AlpenRide/Foliage/island_tree_01/island_tree_01_1k/Textures/island_tree_01_leaves_diff-island_tree_01_leaves_alpha",
        "/Game/AlpenRide/Foliage/island_tree_01/island_tree_01_1k/Textures/island_tree_01_leaves_nor_gl",
        alpha_tex=alphas["island_tree_01_leaves_alpha_1k"],
        tint=(0.82, 1.00, 0.72))
    mi_oak1_bark = make_mic("MI_Broadleaf1Bark", m_bark,
        "/Game/AlpenRide/Foliage/island_tree_01/island_tree_01_1k/Textures/island_tree_01_diff",
        "/Game/AlpenRide/Foliage/island_tree_01/island_tree_01_1k/Textures/island_tree_01_nor_gl")

    mi_oak2_leaf = make_mic("MI_Broadleaf2Leaves", m_fol_masked,
        "/Game/AlpenRide/Foliage/island_tree_02/island_tree_02_1k/Textures/island_tree_02_leaves_diff-island_tree_02_leaves_alpha",
        "/Game/AlpenRide/Foliage/island_tree_02/island_tree_02_1k/Textures/island_tree_02_leaves_nor_gl",
        alpha_tex=alphas["island_tree_02_leaves_alpha_1k"],
        tint=(0.84, 1.02, 0.74))
    mi_oak2_bark = make_mic("MI_Broadleaf2Bark", m_bark,
        "/Game/AlpenRide/Foliage/island_tree_02/island_tree_02_1k/Textures/island_tree_02_diff",
        "/Game/AlpenRide/Foliage/island_tree_02/island_tree_02_1k/Textures/island_tree_02_nor_gl")

    mi_grass1 = make_mic("MI_Grass1", m_fol_masked,
        "/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/Textures/grass_medium_01_diff-grass_medium_01_alpha",
        "/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/Textures/grass_medium_01_nor_gl",
        alpha_tex=alphas["grass_medium_01_alpha_1k"],
        tint=(0.86, 1.08, 0.76))
    mi_grass2 = make_mic("MI_Grass2", m_fol_masked,
        "/Game/AlpenRide/Foliage/grass_medium_02/grass_medium_02_1k/Textures/grass_medium_02_diff-grass_medium_02_alpha",
        "/Game/AlpenRide/Foliage/grass_medium_02/grass_medium_02_1k/Textures/grass_medium_02_nor_gl",
        alpha_tex=alphas["grass_medium_02_alpha_1k"],
        tint=(0.84, 1.06, 0.74))
    mi_fern = make_mic("MI_Fern", m_fol_masked,
        "/Game/AlpenRide/Foliage/fern_02/fern_02/Textures/fern_02_diff-fern_02_alpha",
        "/Game/AlpenRide/Foliage/fern_02/fern_02/Textures/fern_02_nor_gl",
        alpha_tex=alphas["fern_02_alpha_1k"],
        tint=(0.88, 1.05, 0.78))
    mi_shrub2 = make_mic("MI_Shrub2", m_fol_opaque,
        "/Game/AlpenRide/Foliage/shrub_02/shrub_02/Textures/shrub_02_diff",
        "/Game/AlpenRide/Foliage/shrub_02/shrub_02/Textures/shrub_02_nor_gl",
        tint=(0.90, 1.04, 0.84))
    mi_shrub3 = make_mic("MI_Shrub3", m_fol_opaque,
        "/Game/AlpenRide/Foliage/shrub_03/shrub_03_1k/Textures/shrub_03_diff",
        "/Game/AlpenRide/Foliage/shrub_03/shrub_03_1k/Textures/shrub_03_nor_gl",
        tint=(0.88, 1.04, 0.82))
    mi_rock = make_mic("MI_Rock7", m_bark,
        "/Game/AlpenRide/Foliage/rock_07/rock_07/Textures/rock_07_diff",
        "/Game/AlpenRide/Foliage/rock_07/rock_07/Textures/rock_07_nor_gl")

    # 5. Bind every mesh slot directly!
    patch_mesh_slots("/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/StaticMeshes/fir_tree_01_a_LOD0", [("twig", mi_fir_twig), ("", mi_fir_bark)])
    patch_mesh_slots("/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/StaticMeshes/fir_tree_01_b_LOD0", [("twig", mi_fir_twig), ("", mi_fir_bark)])
    patch_mesh_slots("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/StaticMeshes/pine_tree_01_a_LOD0", [("twig", mi_pine_twig), ("", mi_pine_bark)])
    patch_mesh_slots("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/StaticMeshes/pine_tree_01_b_LOD0", [("twig", mi_pine_twig), ("", mi_pine_bark)])
    patch_mesh_slots("/Game/AlpenRide/Foliage/island_tree_01/island_tree_01_1k/StaticMeshes/island_tree_01_1k", [("leave", mi_oak1_leaf), ("", mi_oak1_bark)])
    patch_mesh_slots("/Game/AlpenRide/Foliage/island_tree_02/island_tree_02_1k/StaticMeshes/island_tree_02_1k", [("leave", mi_oak2_leaf), ("", mi_oak2_bark)])
    patch_mesh_slots("/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/StaticMeshes/grass_medium_01_large_a_LOD0", [("", mi_grass1)])
    patch_mesh_slots("/Game/AlpenRide/Foliage/grass_medium_02/grass_medium_02_1k/StaticMeshes/grass_medium_02_a", [("", mi_grass2)])
    patch_mesh_slots("/Game/AlpenRide/Foliage/fern_02/fern_02/StaticMeshes/fern_02_a", [("", mi_fern)])
    patch_mesh_slots("/Game/AlpenRide/Foliage/shrub_02/shrub_02/StaticMeshes/shrub_02_a", [("", mi_shrub2)])
    patch_mesh_slots("/Game/AlpenRide/Foliage/shrub_03/shrub_03_1k/StaticMeshes/shrub_03_a", [("", mi_shrub3)])
    patch_mesh_slots("/Game/AlpenRide/Foliage/rock_07/rock_07/StaticMeshes/rock_07", [("", mi_rock)])

    unreal.log("[AlpenFoliageFix] === ALL FOLIAGE ALPHA MASKS, LEAVES, NEEDLES & GRASS REBOUND CLEANLY! ===")


if __name__ == "__main__":
    main()
