"""
Phase 3 (Winter Realism Programme — Winter Botany, Spindrift, Breath Vapor & Swiss Snowplow):
  1. Imports SM_SwissSnowplow.obj (orange municipal Schneepflug truck + angled front blade +
     salt hopper + dual emissive amber warning beacons!) into /Game/AlpenRide/Meshes/SM_SwissSnowplow.
  2. Creates M_AlpenDeciduousBareLeaf (pure masked OpacityMask=0.0 material so deciduous
     Broadleaf/Beech/Orchard trees drop their summer leaves cleanly to reveal bare winter branches!).
  3. Creates M_AlpineSpindrift (soft feathery ground-hugging wind-whipped snow wisp sprite).
  4. Creates M_RiderBreath (soft translucent exhale vapor puff reacting to power & cold air).
"""
import os
import sys
import unreal

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from upgrade_snow_realism import (
    DEST_MAT,
    make_custom_inputs,
    must_connect_expr,
    must_connect_prop,
)

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

MESH_SRC = r"D:\Projects\CyclingApp\ue5\AlpenRideUE5\RawAssets\ProceduralMeshes"
DEST_MESH = "/Game/AlpenRide/Meshes"
DEST_HW_MAT = "/Game/AlpenRide/Materials/WinterHardware"


def get_or_create_mat(folder, name, blend=unreal.BlendMode.BLEND_OPAQUE, shading=unreal.MaterialShadingModel.MSM_DEFAULT_LIT, two_sided=False):
    if not eal.does_directory_exist(folder):
        eal.make_directory(folder)
    path = f"{folder}/{name}"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset(name, folder, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", blend)
    mat.set_editor_property("shading_model", shading)
    mat.set_editor_property("two_sided", two_sided)
    try:
        mat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass
    return mat, path


def make_solid_mat(folder, name, rgb, rough=0.45, metal=0.0, emissive=0.0):
    mat, path = get_or_create_mat(folder, name)
    c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -320, -120)
    c.set_editor_property("constant", unreal.LinearColor(rgb[0], rgb[1], rgb[2], 1.0))
    must_connect_prop(c, "", unreal.MaterialProperty.MP_BASE_COLOR)
    r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -320, 20)
    r.set_editor_property("r", rough); must_connect_prop(r, "", unreal.MaterialProperty.MP_ROUGHNESS)
    m = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -320, 120)
    m.set_editor_property("r", metal); must_connect_prop(m, "", unreal.MaterialProperty.MP_METALLIC)
    if emissive > 0.0:
        e = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -320, 240)
        e.set_editor_property("constant", unreal.LinearColor(rgb[0] * emissive, rgb[1] * emissive, rgb[2] * emissive, 1.0))
        must_connect_prop(e, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    mat_lib.recompile_material(mat); eal.save_asset(path, only_if_is_dirty=False)
    return mat


def make_bare_leaf_mat():
    mat, path = get_or_create_mat(
        DEST_MAT, "M_AlpenDeciduousBareLeaf",
        blend=unreal.BlendMode.BLEND_MASKED,
        shading=unreal.MaterialShadingModel.MSM_DEFAULT_LIT,
        two_sided=True,
    )
    mat.set_editor_property("opacity_mask_clip_value", 0.5)
    try:
        mat.set_editor_property("used_with_nanite", True)
    except Exception:
        pass
    c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -280, -80)
    c.set_editor_property("constant", unreal.LinearColor(0.28, 0.25, 0.22, 1.0))
    must_connect_prop(c, "", unreal.MaterialProperty.MP_BASE_COLOR)
    z = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -280, 60)
    z.set_editor_property("r", 0.0)
    must_connect_prop(z, "", unreal.MaterialProperty.MP_OPACITY_MASK)
    mat_lib.recompile_material(mat); eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhase3] Created bare winter leaf-drop material: {path}")


def make_soft_wisp_mat(name, base_rgb, max_alpha, stretch_x=True):
    mat, path = get_or_create_mat(
        DEST_MAT, name,
        blend=unreal.BlendMode.BLEND_TRANSLUCENT,
        shading=unreal.MaterialShadingModel.MSM_UNLIT,
        two_sided=True,
    )
    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -560, -60)
    rnd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionPerInstanceRandom, -560, 80)
    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, 0)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["UV", "R"]))
    shape = "float r = length(float2((UV.x - 0.5) * 1.9, (UV.y - 0.5) * 2.4));" if stretch_x else "float r = length((UV - 0.5) * 2.0);"
    hlsl.set_editor_property("code", f"""
{shape}
float n = 0.72 + 0.28 * sin(UV.x * 11.0 + R * 6.283) * cos(UV.y * 9.0 - R * 3.141);
float a = saturate(exp(-r * r * 3.2) * smoothstep(0.95, 0.22, r) * n * {max_alpha:.3f} * lerp(0.55, 1.0, R));
float3 col = float3({base_rgb[0]:.3f}, {base_rgb[1]:.3f}, {base_rgb[2]:.3f});
return float4(col, a);
""")
    must_connect_expr(tc, "", hlsl, "UV"); must_connect_expr(rnd, "", hlsl, "R")
    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 60, -80)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    ma = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 60, 80)
    ma.set_editor_property("r", False); ma.set_editor_property("g", False); ma.set_editor_property("b", False); ma.set_editor_property("a", True)
    must_connect_expr(hlsl, "", ma, ""); must_connect_prop(ma, "", unreal.MaterialProperty.MP_OPACITY)
    mat_lib.recompile_material(mat); eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhase3] Created soft winter FX material: {path}")


def import_snowplow():
    mat_map = {
        "PlowOrange": make_solid_mat(DEST_HW_MAT, "M_SnowplowOrange", (0.94, 0.26, 0.02), rough=0.36, metal=0.15),
        "PlowMetal": make_solid_mat(DEST_HW_MAT, "M_SnowplowMetal", (0.56, 0.58, 0.61), rough=0.38, metal=0.88),
        "PlowDark": make_solid_mat(DEST_HW_MAT, "M_SnowplowDark", (0.045, 0.046, 0.050), rough=0.72, metal=0.22),
        "PlowGlass": make_solid_mat(DEST_HW_MAT, "M_SnowplowGlass", (0.03, 0.05, 0.08), rough=0.06, metal=0.35),
        "PlowWhite": make_solid_mat(DEST_HW_MAT, "M_SnowplowWhite", (0.92, 0.94, 0.98), rough=0.40, metal=0.0, emissive=0.15),
        "PlowHeadlight": make_solid_mat(DEST_HW_MAT, "M_SnowplowHeadlight", (1.0, 0.94, 0.80), rough=0.12, metal=0.0, emissive=4.8),
        "PlowTaillight": make_solid_mat(DEST_HW_MAT, "M_SnowplowTaillight", (0.95, 0.05, 0.03), rough=0.18, metal=0.0, emissive=2.8),
        "PlowBeacon": make_solid_mat(DEST_HW_MAT, "M_SnowplowAmberBeacon", (1.0, 0.52, 0.02), rough=0.12, metal=0.0, emissive=7.5),
    }

    full_src = os.path.join(MESH_SRC, "SM_SwissSnowplow.obj")
    task = unreal.AssetImportTask()
    task.filename = full_src
    task.destination_path = DEST_MESH
    task.destination_name = "SM_SwissSnowplow"
    task.automated = True
    task.replace_existing = True
    task.save = True
    opts = unreal.FbxImportUI()
    opts.import_mesh = True; opts.import_as_skeletal = False
    opts.import_materials = False; opts.import_textures = False
    opts.static_mesh_import_data.combine_meshes = True
    opts.static_mesh_import_data.generate_lightmap_u_vs = False
    opts.static_mesh_import_data.auto_generate_collision = False
    task.options = opts
    asset_tools.import_asset_tasks([task])

    mesh = unreal.load_asset(f"{DEST_MESH}/SM_SwissSnowplow")
    if not mesh:
        raise RuntimeError("Failed to import SM_SwissSnowplow")
    mats = mesh.get_editor_property("static_materials")
    bound = []
    for idx, sm in enumerate(mats):
        sn = str(sm.get_editor_property("material_slot_name"))
        if sn in mat_map:
            mesh.set_material(idx, mat_map[sn])
            bound.append(f"{idx}:{sn}->{mat_map[sn].get_name()}")
    eal.save_asset(f"{DEST_MESH}/SM_SwissSnowplow", only_if_is_dirty=False)
    b = mesh.get_bounding_box()
    unreal.log(f"[AlpenPhase3] Imported SM_SwissSnowplow | Min=({b.min.x:.1f},{b.min.y:.1f},{b.min.z:.1f}) Max=({b.max.x:.1f},{b.max.y:.1f},{b.max.z:.1f}) | Bound={bound}")


def main():
    make_bare_leaf_mat()
    make_soft_wisp_mat("M_AlpineSpindrift", (0.90, 0.94, 1.00), 0.22, stretch_x=True)
    make_soft_wisp_mat("M_RiderBreath", (0.92, 0.96, 1.00), 0.16, stretch_x=False)
    import_snowplow()
    unreal.log("[AlpenPhase3] === PHASE 3 WINTER BOTANY, SPINDRIFT, BREATH & SNOWPLOW COMPLETE ===")


if __name__ == "__main__":
    main()
