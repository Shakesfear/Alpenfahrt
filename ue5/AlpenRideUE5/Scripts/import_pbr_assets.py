import os
import unreal

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

REPO_ROOT = r"D:\Projects\CyclingApp"
TEX_ROOT = os.path.join(REPO_ROOT, "apps", "web", "public", "assets", "textures")
WEB_MODELS = os.path.join(REPO_ROOT, "apps", "web", "public", "assets", "models")
RAW_MODELS = os.path.join(REPO_ROOT, "ue5", "AlpenRideUE5", "RawAssets")

def import_texture(src_path, dest_folder, dest_name, is_normal=False, is_linear=False):
    full_asset_path = f"{dest_folder}/{dest_name}"
    if eal.does_asset_exist(full_asset_path):
        tex = unreal.load_asset(full_asset_path)
        if tex:
            return tex

    task = unreal.AssetImportTask()
    task.filename = src_path
    task.destination_path = dest_folder
    task.destination_name = dest_name
    task.replace_existing = True
    task.automated = True
    task.save = True
    asset_tools.import_asset_tasks([task])

    tex = unreal.load_asset(full_asset_path)
    if tex:
        if is_normal:
            tex.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_NORMALMAP)
            tex.set_editor_property("srgb", False)
        elif is_linear:
            tex.set_editor_property("srgb", False)
        eal.save_asset(full_asset_path, only_if_is_dirty=False)
    return tex

def create_pbr_material(mat_name, tex_folder_name, uv_scale_u=1.0, uv_scale_v=1.0, tint=None, rough_mult=1.0):
    dest_folder = "/Game/AlpenRide/Materials"
    mat_path = f"{dest_folder}/{mat_name}"
    if eal.does_asset_exist(mat_path):
        eal.delete_asset(mat_path)

    factory = unreal.MaterialFactoryNew()
    mat = asset_tools.create_asset(mat_name, dest_folder, unreal.Material, factory)
    if not mat:
        unreal.log_error(f"Failed to create material {mat_path}")
        return None

    src_dir = os.path.join(TEX_ROOT, tex_folder_name)
    tex_dest = f"/Game/AlpenRide/Textures/{tex_folder_name}"
    diff_tex = import_texture(os.path.join(src_dir, "diff.jpg"), tex_dest, "T_Diff", is_normal=False, is_linear=False)
    nor_tex = import_texture(os.path.join(src_dir, "nor.jpg"), tex_dest, "T_Normal", is_normal=True, is_linear=True)
    rough_tex = import_texture(os.path.join(src_dir, "rough.jpg"), tex_dest, "T_Roughness", is_normal=False, is_linear=True)

    uv_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -750, 0)
    uv_node.set_editor_property("u_tiling", uv_scale_u)
    uv_node.set_editor_property("v_tiling", uv_scale_v)

    if diff_tex:
        diff_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -420, -220)
        diff_node.texture = diff_tex
        mat_lib.connect_material_expressions(uv_node, "", diff_node, "UVs")
        if tint is not None:
            mul = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -180, -220)
            col = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -420, -400)
            col.set_editor_property("constant", unreal.LinearColor(tint[0], tint[1], tint[2], 1.0))
            mat_lib.connect_material_expressions(diff_node, "RGB", mul, "A")
            mat_lib.connect_material_expressions(col, "", mul, "B")
            mat_lib.connect_material_property(mul, "", unreal.MaterialProperty.MP_BASE_COLOR)
        else:
            mat_lib.connect_material_property(diff_node, "RGB", unreal.MaterialProperty.MP_BASE_COLOR)

    if rough_tex:
        r_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -420, 40)
        r_node.texture = rough_tex
        r_node.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
        mat_lib.connect_material_expressions(uv_node, "", r_node, "UVs")
        if abs(rough_mult - 1.0) > 0.01:
            mul = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -180, 40)
            c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -420, 200)
            c.set_editor_property("r", rough_mult)
            mat_lib.connect_material_expressions(r_node, "R", mul, "A")
            mat_lib.connect_material_expressions(c, "", mul, "B")
            mat_lib.connect_material_property(mul, "", unreal.MaterialProperty.MP_ROUGHNESS)
        else:
            mat_lib.connect_material_property(r_node, "R", unreal.MaterialProperty.MP_ROUGHNESS)

    if nor_tex:
        n_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -420, 280)
        n_node.texture = nor_tex
        n_node.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
        mat_lib.connect_material_expressions(uv_node, "", n_node, "UVs")
        mat_lib.connect_material_property(n_node, "RGB", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(mat_path, only_if_is_dirty=False)
    unreal.log(f"[AlpenRideImport] Built PBR material {mat_path}")
    return mat

def create_solid_pbr_material(mat_name, color_rgb, roughness=0.5, metallic=0.0):
    dest_folder = "/Game/AlpenRide/Materials"
    mat_path = f"{dest_folder}/{mat_name}"
    if eal.does_asset_exist(mat_path):
        eal.delete_asset(mat_path)

    factory = unreal.MaterialFactoryNew()
    mat = asset_tools.create_asset(mat_name, dest_folder, unreal.Material, factory)
    col = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -300, -150)
    col.set_editor_property("constant", unreal.LinearColor(color_rgb[0], color_rgb[1], color_rgb[2], 1.0))
    mat_lib.connect_material_property(col, "", unreal.MaterialProperty.MP_BASE_COLOR)

    r_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -300, 50)
    r_node.set_editor_property("r", roughness)
    mat_lib.connect_material_property(r_node, "", unreal.MaterialProperty.MP_ROUGHNESS)

    m_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -300, 180)
    m_node.set_editor_property("r", metallic)
    mat_lib.connect_material_property(m_node, "", unreal.MaterialProperty.MP_METALLIC)

    mat_lib.recompile_material(mat)
    eal.save_asset(mat_path, only_if_is_dirty=False)
    unreal.log(f"[AlpenRideImport] Built solid PBR material {mat_path}")
    return mat

def import_gltf_model(src_gltf, dest_subdir):
    dest_folder = f"/Game/AlpenRide/Foliage/{dest_subdir}"
    if not os.path.exists(src_gltf):
        unreal.log_warning(f"[AlpenRideImport] Missing glTF: {src_gltf}")
        return

    task = unreal.AssetImportTask()
    task.filename = src_gltf
    task.destination_path = dest_folder
    task.replace_existing = True
    task.automated = True
    task.save = True
    asset_tools.import_asset_tasks([task])

    # List imported StaticMesh assets for diagnostics
    assets = eal.list_assets(dest_folder, recursive=True)
    meshes = []
    for a in assets:
        obj = unreal.load_asset(a)
        if isinstance(obj, unreal.StaticMesh):
            meshes.append(a)
    eal.save_directory(dest_folder, only_if_is_dirty=False, recursive=True)
    unreal.log(f"[AlpenRideImport] Imported {dest_subdir} -> meshes: {meshes}")

def main():
    unreal.log("[AlpenRideImport] === Starting Poly Haven PBR & Botanical Asset Import ===")

    # 1. Photo-scanned PBR Materials
    create_pbr_material("M_SwissAsphalt", "asphalt_02", uv_scale_u=1.6, uv_scale_v=0.45, tint=(0.68, 0.70, 0.74), rough_mult=0.92)
    create_pbr_material("M_SwissCobblestone", "cobblestone_floor_02", uv_scale_u=2.2, uv_scale_v=0.65, tint=(0.95, 0.93, 0.90), rough_mult=0.88)
    create_pbr_material("M_SwissStoneWall", "stone_wall", uv_scale_u=1.0, uv_scale_v=1.0, tint=(0.90, 0.89, 0.86), rough_mult=0.95)
    create_pbr_material("M_SwissGrass", "leafy_grass", uv_scale_u=1.0, uv_scale_v=1.0, tint=(0.82, 0.92, 0.78), rough_mult=0.95)

    create_solid_pbr_material("M_SwissPaintWhite", (0.94, 0.95, 0.96), roughness=0.42, metallic=0.0)
    create_solid_pbr_material("M_SwissPaintYellow", (0.96, 0.72, 0.05), roughness=0.42, metallic=0.0)
    create_solid_pbr_material("M_SwissGuardrail", (0.62, 0.65, 0.69), roughness=0.34, metallic=0.82)

    # 2. Real Photo-Scanned 3D Botanical Foliage & Rocks
    models = [
        (os.path.join(RAW_MODELS, "fir_tree_01", "fir_tree_01_1k.gltf"), "fir_tree_01"),
        (os.path.join(RAW_MODELS, "pine_tree_01", "pine_tree_01_1k.gltf"), "pine_tree_01"),
        (os.path.join(RAW_MODELS, "tree_small_02", "tree_small_02_1k.gltf"), "tree_small_02"),
        (os.path.join(RAW_MODELS, "grass_medium_01", "grass_medium_01_1k.gltf"), "grass_medium_01"),
        (os.path.join(WEB_MODELS, "shrub_02", "shrub_02.gltf"), "shrub_02"),
        (os.path.join(WEB_MODELS, "fern_02", "fern_02.gltf"), "fern_02"),
        (os.path.join(WEB_MODELS, "rock_07", "rock_07.gltf"), "rock_07"),
    ]
    for src, sub in models:
        import_gltf_model(src, sub)

    unreal.log("[AlpenRideImport] === DONE! All PBR materials and botanical meshes saved to /Game/AlpenRide ===")

if __name__ == "__main__":
    main()
