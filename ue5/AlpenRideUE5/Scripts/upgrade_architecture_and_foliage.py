import os
import unreal

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

REPO_ROOT = r"D:\Projects\CyclingApp"
TEX_ROOT = os.path.join(REPO_ROOT, "apps", "web", "public", "assets", "textures")
RAW_MODELS = os.path.join(REPO_ROOT, "ue5", "AlpenRideUE5", "RawAssets")

def import_texture(src_path, dest_folder, dest_name, is_normal=False, is_linear=False):
    full_path = f"{dest_folder}/{dest_name}"
    if eal.does_asset_exist(full_path):
        tex = unreal.load_asset(full_path)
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

    tex = unreal.load_asset(full_path)
    if tex:
        if is_normal:
            tex.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_NORMALMAP)
            tex.set_editor_property("srgb", False)
        elif is_linear:
            tex.set_editor_property("srgb", False)
        eal.save_asset(full_path, only_if_is_dirty=False)
    return tex

def build_swiss_buildings_material():
    dest_folder = "/Game/AlpenRide/Materials"
    mat_name = "M_SwissBuildings3D"
    mat_path = f"{dest_folder}/{mat_name}"
    if eal.does_asset_exist(mat_path):
        eal.delete_asset(mat_path)

    stucco_diff = import_texture(os.path.join(TEX_ROOT, "white_stucco", "diff.jpg"), "/Game/AlpenRide/Textures/white_stucco", "T_Diff")
    stucco_nor  = import_texture(os.path.join(TEX_ROOT, "white_stucco", "nor.jpg"),  "/Game/AlpenRide/Textures/white_stucco", "T_Normal", is_normal=True)
    roof_diff   = import_texture(os.path.join(TEX_ROOT, "clay_roof_tiles_02", "diff.jpg"), "/Game/AlpenRide/Textures/clay_roof_tiles_02", "T_Diff")
    roof_nor    = import_texture(os.path.join(TEX_ROOT, "clay_roof_tiles_02", "nor.jpg"),  "/Game/AlpenRide/Textures/clay_roof_tiles_02", "T_Normal", is_normal=True)
    stone_diff  = import_texture(os.path.join(TEX_ROOT, "stone_wall", "diff.jpg"), "/Game/AlpenRide/Textures/stone_wall", "T_Diff")

    factory = unreal.MaterialFactoryNew()
    mat = asset_tools.create_asset(mat_name, dest_folder, unreal.Material, factory)
    mat.set_editor_property("two_sided", True)

    # World Position (cm) & Vertex World Normal
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1400, -300)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -1400, -100)

    # Custom HLSL UV generator for triplanar wall UV (uWall, vWall) & roof UV (x, y)
    uv_custom = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1050, -250)
    uv_custom.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_custom.set_editor_property("description", "TriplanarWallAndRoofUV")
    in_wp = unreal.CustomInput(); in_wp.set_editor_property("input_name", "WP")
    in_wn = unreal.CustomInput(); in_wn.set_editor_property("input_name", "WN")
    uv_custom.set_editor_property("inputs", [in_wp, in_wn])
    uv_custom.set_editor_property("code", """
float uWall = (abs(WN.x) > abs(WN.y)) ? WP.y : WP.x;
float2 wallUV = float2(uWall, WP.z) * 0.0028;
float2 roofUV = WP.xy * 0.0032;
return float4(wallUV.x, wallUV.y, roofUV.x, roofUV.y);
""")
    mat_lib.connect_material_expressions(wpos, "", uv_custom, "WP")
    mat_lib.connect_material_expressions(wnor, "", uv_custom, "WN")

    wall_uv_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -820, -320)
    wall_uv_mask.set_editor_property("r", True); wall_uv_mask.set_editor_property("g", True)
    wall_uv_mask.set_editor_property("b", False); wall_uv_mask.set_editor_property("a", False)
    mat_lib.connect_material_expressions(uv_custom, "", wall_uv_mask, "")

    roof_uv_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -820, -120)
    roof_uv_mask.set_editor_property("r", False); roof_uv_mask.set_editor_property("g", False)
    roof_uv_mask.set_editor_property("b", True); roof_uv_mask.set_editor_property("a", True)
    mat_lib.connect_material_expressions(uv_custom, "", roof_uv_mask, "")

    # Sample 2K photo-scanned textures
    stucco_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, -450)
    stucco_node.texture = stucco_diff
    mat_lib.connect_material_expressions(wall_uv_mask, "", stucco_node, "UVs")

    roof_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, -200)
    roof_node.texture = roof_diff
    mat_lib.connect_material_expressions(roof_uv_mask, "", roof_node, "UVs")

    stone_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, 50)
    stone_node.texture = stone_diff
    mat_lib.connect_material_expressions(wall_uv_mask, "", stone_node, "UVs")

    stucco_nor_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, 320)
    stucco_nor_node.texture = stucco_nor
    stucco_nor_node.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    mat_lib.connect_material_expressions(wall_uv_mask, "", stucco_nor_node, "UVs")

    roof_nor_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, 540)
    roof_nor_node.texture = roof_nor
    roof_nor_node.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    mat_lib.connect_material_expressions(roof_uv_mask, "", roof_nor_node, "UVs")

    # Main Swiss Chalet / Plaster / Window / Shutter + Terracotta Roof HLSL Shader
    facade = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -200)
    facade.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    facade.set_editor_property("description", "SwissArchitecturePBR")
    f_in = []
    for nm in ["WP", "WN", "StuccoCol", "RoofCol", "StoneCol"]:
        ci = unreal.CustomInput(); ci.set_editor_property("input_name", nm)
        f_in.append(ci)
    facade.set_editor_property("inputs", f_in)
    facade.set_editor_property("code", """
// Per-building deterministic Swiss architectural palette (16m building cells)
float2 bCell = floor(WP.xy / 1600.0);
float seed = frac(sin(dot(bCell, float2(127.1, 311.7))) * 43758.5453);
float seed2 = frac(sin(dot(bCell, float2(269.5, 183.3))) * 43758.5453);

// 1. Pitched & Flat Roofs (2K photo-scanned clay roof tiles with authentic Swiss color palette)
if (WN.z > 0.34)
{
    float3 roofTint = float3(0.86, 0.42, 0.30); // Warm Swiss terracotta clay
    if (seed > 0.80)      roofTint = float3(0.30, 0.32, 0.35); // Modern anthracite slate
    else if (seed > 0.56) roofTint = float3(0.56, 0.36, 0.28); // Aged Alpine brown clay
    float3 rCol = RoofCol * roofTint * 1.15;
    float roofRough = (seed > 0.80) ? 0.58 : 0.72;
    return float4(rCol, roofRough);
}

// 2. Swiss Facade Walls (triplanar stucco plaster + timber upper gable option + shuttered windows)
float uCoord = (abs(WN.x) > abs(WN.y)) ? WP.y : WP.x;
float vCoord = WP.z;

// Per-building Swiss stucco plaster tint
float3 wallTint = float3(0.95, 0.93, 0.87); // Classic warm Swiss cream
if (seed < 0.25)      wallTint = float3(0.92, 0.93, 0.94); // Crisp Zurich chalk white
else if (seed < 0.48) wallTint = float3(0.93, 0.87, 0.76); // Warm Bernese sandstone
else if (seed < 0.68) wallTint = float3(0.86, 0.84, 0.79); // Subtle alpine limestone gray
else if (seed > 0.82)
{
    // Warm larch timber chalet siding planks
    float plank = 0.88 + 0.12 * sin(vCoord * 0.28);
    wallTint = float3(0.56, 0.37, 0.22) * plank;
}

float3 baseCol = StuccoCol * wallTint;
float rough = 0.84;

// Subtle horizontal floor-slab cornice band every 3.15 m
float storyH = 315.0;
float bayW = 265.0;
float fu = frac(uCoord / bayW);
float fv = frac(vCoord / storyH);

if (fv < 0.045)
{
    baseCol *= 0.84;
}

// Skip windows near very tight corners/edges using bay modulation, keep lively Swiss facades
float bayId = floor(uCoord / bayW);
float storyId = floor(vCoord / storyH);
float winHash = frac(sin(dot(float2(bayId, storyId) + bCell * 7.0, float2(41.3, 197.7))) * 13457.1);

// Window opening: centered 1.05m wide x 1.38m tall
bool inWinFrame  = (fu > 0.26 && fu < 0.74 && fv > 0.25 && fv < 0.75);
bool inWinGlass  = (fu > 0.30 && fu < 0.70 && fv > 0.29 && fv < 0.71);
bool inSill      = (fu > 0.24 && fu < 0.76 && fv > 0.22 && fv <= 0.25);
bool inShutterL  = (fu > 0.14 && fu <= 0.26 && fv > 0.26 && fv < 0.74);
bool inShutterR  = (fu >= 0.74 && fu < 0.86 && fv > 0.26 && fv < 0.74);

if (winHash > 0.14)
{
    if (inWinGlass)
    {
        // Crisp 4-pane Swiss window mullions
        bool inMullion = (abs(fu - 0.50) < 0.018 || abs(fv - 0.52) < 0.018);
        if (inMullion)
        {
            baseCol = float3(0.92, 0.93, 0.94);
            rough = 0.45;
        }
        else
        {
            // Deep sky-reflective dark window glass (Lumen specular reflections!)
            float curtain = smoothstep(0.32, 0.68, fv);
            baseCol = lerp(float3(0.03, 0.05, 0.08), float3(0.08, 0.13, 0.19), curtain);
            rough = 0.06;
        }
    }
    else if (inWinFrame)
    {
        baseCol = float3(0.94, 0.94, 0.93); // Crisp white painted window reveal
        rough = 0.55;
    }
    else if (inSill)
    {
        baseCol = StoneCol * 0.72; // Carved stone window sill
        rough = 0.78;
    }
    else if ((inShutterL || inShutterR) && seed2 > 0.18)
    {
        // Authentic Swiss louvered wooden shutters (forest green, slate blue, oxblood red, cedar)
        float3 shutCol = float3(0.11, 0.24, 0.14); // Classic Swiss green
        if (seed2 > 0.76)      shutCol = float3(0.22, 0.30, 0.38); // Slate blue
        else if (seed2 > 0.52) shutCol = float3(0.38, 0.13, 0.12); // Engadin red
        else if (seed2 > 0.34) shutCol = float3(0.26, 0.17, 0.11); // Dark walnut brown
        float louver = 0.82 + 0.18 * sin(vCoord * 1.15);
        baseCol = shutCol * louver;
        rough = 0.62;
    }
}

return float4(baseCol, rough);
""")
    mat_lib.connect_material_expressions(wpos, "", facade, "WP")
    mat_lib.connect_material_expressions(wnor, "", facade, "WN")
    mat_lib.connect_material_expressions(stucco_node, "RGB", facade, "StuccoCol")
    mat_lib.connect_material_expressions(roof_node, "RGB", facade, "RoofCol")
    mat_lib.connect_material_expressions(stone_node, "RGB", facade, "StoneCol")

    # Split RGB -> BaseColor and A -> Roughness
    rgb_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 40, -260)
    rgb_mask.set_editor_property("r", True); rgb_mask.set_editor_property("g", True)
    rgb_mask.set_editor_property("b", True); rgb_mask.set_editor_property("a", False)
    mat_lib.connect_material_expressions(facade, "", rgb_mask, "")
    mat_lib.connect_material_property(rgb_mask, "", unreal.MaterialProperty.MP_BASE_COLOR)

    a_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 40, -100)
    a_mask.set_editor_property("r", False); a_mask.set_editor_property("g", False)
    a_mask.set_editor_property("b", False); a_mask.set_editor_property("a", True)
    mat_lib.connect_material_expressions(facade, "", a_mask, "")
    mat_lib.connect_material_property(a_mask, "", unreal.MaterialProperty.MP_ROUGHNESS)

    # Blend 2K photo-scanned wall normal vs roof normal based on WorldNormal.z
    nor_custom = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, 380)
    nor_custom.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    nor_custom.set_editor_property("description", "WallRoofNormalBlend")
    n_in = []
    for nm in ["WN", "WallN", "RoofN"]:
        ci = unreal.CustomInput(); ci.set_editor_property("input_name", nm)
        n_in.append(ci)
    nor_custom.set_editor_property("inputs", n_in)
    nor_custom.set_editor_property("code", "return (WN.z > 0.34) ? RoofN : WallN;")
    mat_lib.connect_material_expressions(wnor, "", nor_custom, "WN")
    mat_lib.connect_material_expressions(stucco_nor_node, "RGB", nor_custom, "WallN")
    mat_lib.connect_material_expressions(roof_nor_node, "RGB", nor_custom, "RoofN")
    mat_lib.connect_material_property(nor_custom, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(mat_path, only_if_is_dirty=False)
    unreal.log(f"[AlpenRideUpgrade] Built custom triplanar Swiss Architecture shader: {mat_path}")

def import_gltf_model(src_gltf, dest_subdir):
    dest_folder = f"/Game/AlpenRide/Foliage/{dest_subdir}"
    if not os.path.exists(src_gltf):
        unreal.log_warning(f"[AlpenRideUpgrade] Missing glTF: {src_gltf}")
        return

    task = unreal.AssetImportTask()
    task.filename = src_gltf
    task.destination_path = dest_folder
    task.replace_existing = True
    task.automated = True
    task.save = True
    asset_tools.import_asset_tasks([task])

    assets = eal.list_assets(dest_folder, recursive=True)
    meshes = []
    for a in assets:
        obj = unreal.load_asset(a)
        if isinstance(obj, unreal.StaticMesh):
            meshes.append(a)
    eal.save_directory(dest_folder, only_if_is_dirty=False, recursive=True)
    unreal.log(f"[AlpenRideUpgrade] Imported {dest_subdir} -> meshes: {meshes}")

def fix_all_foliage_materials():
    # Fix every imported Poly Haven foliage Material / MIC so InstancedStaticMeshes renders full leaves & bark!
    assets = eal.list_assets("/Game/AlpenRide/Foliage", recursive=True)
    fixed_mats = 0
    seen_parents = set()

    for asset_path in assets:
        obj = unreal.load_asset(asset_path)
        if isinstance(obj, unreal.Material):
            try:
                obj.set_editor_property("used_with_instanced_static_meshes", True)
                obj.set_editor_property("two_sided", True)
                mat_lib.recompile_material(obj)
                eal.save_asset(asset_path, only_if_is_dirty=False)
                fixed_mats += 1
            except Exception as ex:
                unreal.log_warning(f"[AlpenRideUpgrade] Could not patch Material {asset_path}: {ex}")
        elif isinstance(obj, unreal.MaterialInstanceConstant):
            try:
                parent = obj.get_editor_property("parent")
                while isinstance(parent, unreal.MaterialInstance):
                    parent = parent.get_editor_property("parent")
                if isinstance(parent, unreal.Material):
                    p_path = parent.get_path_name()
                    if p_path not in seen_parents and p_path.startswith("/Game/"):
                        seen_parents.add(p_path)
                        parent.set_editor_property("used_with_instanced_static_meshes", True)
                        parent.set_editor_property("two_sided", True)
                        mat_lib.recompile_material(parent)
                        eal.save_asset(parent.get_outer().get_name(), only_if_is_dirty=False)
                # Ensure MaterialInstance overrides also allow two-sided foliage rendering
                base_ov = obj.get_editor_property("base_property_overrides")
                if base_ov is not None:
                    base_ov.set_editor_property("override_two_sided", True)
                    base_ov.set_editor_property("two_sided", True)
                    obj.set_editor_property("base_property_overrides", base_ov)
                eal.save_asset(asset_path, only_if_is_dirty=False)
                fixed_mats += 1
            except Exception as ex:
                unreal.log_warning(f"[AlpenRideUpgrade] Could not patch MIC {asset_path}: {ex}")

    # Also ensure Interchange glTF parent materials under /Engine aren't needed by checking if any foliage MIC uses Engine parent
    unreal.log(f"[AlpenRideUpgrade] Patched {fixed_mats} foliage materials/instances for InstancedStaticMeshes & TwoSided!")

def main():
    unreal.log("[AlpenRideUpgrade] === Starting Architecture Shader & Mature Broadleaf Foliage Upgrade ===")
    build_swiss_buildings_material()

    new_models = [
        (os.path.join(RAW_MODELS, "island_tree_01", "island_tree_01_1k.gltf"), "island_tree_01"),
        (os.path.join(RAW_MODELS, "island_tree_02", "island_tree_02_1k.gltf"), "island_tree_02"),
        (os.path.join(RAW_MODELS, "grass_medium_02", "grass_medium_02_1k.gltf"), "grass_medium_02"),
        (os.path.join(RAW_MODELS, "shrub_03", "shrub_03_1k.gltf"), "shrub_03"),
    ]
    for src, sub in new_models:
        import_gltf_model(src, sub)

    fix_all_foliage_materials()
    unreal.log("[AlpenRideUpgrade] === ALL DONE! ===")

if __name__ == "__main__":
    main()
