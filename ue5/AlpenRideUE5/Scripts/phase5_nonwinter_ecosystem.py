"""
Non-Winter Phase 5 (Months 11-12) UE5 Living Ecosystem Material:
  - M_MeadowButterfly: crisp double-wing procedural Alpine butterfly (brimstone yellow & peacock orange)
    with fast sinusoidal wing-flap WPO for roadside wildflower meadows.

Run via UnrealEditor-Cmd.exe with -AllowCommandletRendering.
"""
import unreal

DEST_MAT = "/Game/AlpenRide/Materials"
eal = unreal.EditorAssetLibrary
mat_lib = unreal.MaterialEditingLibrary
asset_tools = unreal.AssetToolsHelpers.get_asset_tools()


def must_connect_expr(src, src_pin, dst, dst_pin):
    if not mat_lib.connect_material_expressions(src, src_pin, dst, dst_pin):
        raise RuntimeError(f"Failed connect_material_expressions({src.get_name()}.{src_pin} -> {dst.get_name()}.{dst_pin})")


def must_connect_prop(src, src_pin, prop):
    if not mat_lib.connect_material_property(src, src_pin, prop):
        raise RuntimeError(f"Failed connect_material_property({src.get_name()}.{src_pin} -> {prop})")


def make_custom_inputs(names):
    out = []
    for n in names:
        inp = unreal.CustomInput()
        inp.set_editor_property("input_name", n)
        out.append(inp)
    return out


def create_meadow_butterfly():
    path = f"{DEST_MAT}/M_MeadowButterfly"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset("M_MeadowButterfly", DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("two_sided", True)
    try:
        mat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass

    uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -720, -180)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -720, -20)
    t_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -720, 120)

    col_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -280, -140)
    col_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    col_hlsl.set_editor_property("inputs", make_custom_inputs(["UV", "WP"]))
    col_hlsl.set_editor_property("code", """
float2 p = (UV - 0.5) * 2.0;
float ax = abs(p.x);
// Forewing & hindwing curved double-lobe butterfly silhouette
float fore = length(float2((ax - 0.44) / 0.48, (p.y - 0.24) / 0.42));
float hind = length(float2((ax - 0.34) / 0.36, (p.y + 0.30) / 0.36));
float body = length(float2(ax / 0.08, p.y / 0.58));
float mask = max(max(smoothstep(1.0, 0.78, fore), smoothstep(1.0, 0.78, hind)), smoothstep(1.0, 0.70, body));
float h = frac(sin(dot(floor(WP.xy * 0.03), float2(127.1, 311.7))) * 43758.5453);
float3 brimstone = float3(0.95, 0.88, 0.22);
float3 monarch = float3(0.92, 0.42, 0.08);
float3 blueAlcon = float3(0.28, 0.58, 0.94);
float3 wingCol = (h < 0.42) ? brimstone : ((h < 0.78) ? monarch : blueAlcon);
float rim = smoothstep(0.70, 0.96, min(fore, hind));
wingCol = lerp(wingCol, float3(0.06, 0.05, 0.05), rim * 0.75);
if (body < 0.95) wingCol = float3(0.05, 0.04, 0.04);
return float4(wingCol, mask);
""")
    must_connect_expr(uv, "", col_hlsl, "UV")
    must_connect_expr(wpos, "", col_hlsl, "WP")

    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 60, -200)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(col_hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_BASE_COLOR)

    ma = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 60, -40)
    ma.set_editor_property("r", False); ma.set_editor_property("g", False); ma.set_editor_property("b", False); ma.set_editor_property("a", True)
    must_connect_expr(col_hlsl, "", ma, ""); must_connect_prop(ma, "", unreal.MaterialProperty.MP_OPACITY_MASK)

    r_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 60, 80)
    r_node.set_editor_property("r", 0.55)
    must_connect_prop(r_node, "", unreal.MaterialProperty.MP_ROUGHNESS)

    wpo = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, 180)
    wpo.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    wpo.set_editor_property("inputs", make_custom_inputs(["UV", "WP", "T"]))
    wpo.set_editor_property("code", """
float wingDist = abs(UV.x - 0.5) * 2.0;
float phase = frac(sin(dot(floor(WP.xy * 0.02), float2(127.1, 311.7))) * 43758.5453) * 6.2831;
float flap = sin(T * 21.0 + phase) * wingDist * 4.5;
return float3(0.0, 0.0, flap);
""")
    must_connect_expr(uv, "", wpo, "UV")
    must_connect_expr(wpos, "", wpo, "WP")
    must_connect_expr(t_node, "", wpo, "T")
    must_connect_prop(wpo, "", unreal.MaterialProperty.MP_WORLD_POSITION_OFFSET)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenNonWinterP5] Created {path}")


def main():
    create_meadow_butterfly()
    unreal.log("[AlpenNonWinterP5] === PHASE 5 ECOSYSTEM SHADERS COMPLETE! ===")


if __name__ == "__main__":
    main()
