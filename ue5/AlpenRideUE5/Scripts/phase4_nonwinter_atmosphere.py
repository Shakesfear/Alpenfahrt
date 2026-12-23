"""
Non-Winter Phase 4 (Months 9-10) UE5 Atmospheric & Sky-Life Materials and Meshes:
  1. M_HochnebelCloudBank — Volumetric billowy valley inversion cloud-sea & morning mist sprite
  2. M_FoehnLenticular    — Backlit silver-white Swiss Föhnfisch lenticular cloud lens
  3. M_SummerFirefly      — Warm pulsing golden-lime meadow firefly additive bokeh sprite
  4. Imports & binds SM_AlpineParaglider (Swiss red/white + cobalt-amber variant) & SM_FoehnLenticular.

Run via UnrealEditor-Cmd.exe with -AllowCommandletRendering.
"""
import os
import unreal

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))
RAW_MESH_DIR = os.path.join(PROJECT_DIR, "RawAssets", "ProceduralMeshes")
DEST_MAT = "/Game/AlpenRide/Materials"
DEST_MESH = "/Game/AlpenRide/Meshes"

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


def make_simple_pbr(name, rgb, rough=0.45, metal=0.0, two_sided=False):
    path = f"{DEST_MAT}/{name}"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset(name, DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("two_sided", two_sided)
    try:
        mat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass
    c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -300, -120)
    c.set_editor_property("constant", unreal.LinearColor(rgb[0], rgb[1], rgb[2], 1.0))
    must_connect_prop(c, "", unreal.MaterialProperty.MP_BASE_COLOR)
    r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -300, 0)
    r.set_editor_property("r", rough)
    must_connect_prop(r, "", unreal.MaterialProperty.MP_ROUGHNESS)
    if metal > 0.0:
        m = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -300, 90)
        m.set_editor_property("r", metal)
        must_connect_prop(m, "", unreal.MaterialProperty.MP_METALLIC)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    return mat


def create_hochnebel_cloud_bank(mpc):
    path = f"{DEST_MAT}/M_HochnebelCloudBank"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset("M_HochnebelCloudBank", DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_TRANSLUCENT)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    mat.set_editor_property("two_sided", True)
    try:
        mat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass

    uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -720, -200)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -720, -40)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -720, 100)
    t_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -720, 220)
    sun_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 340)
    sun_p.set_editor_property("collection", mpc); sun_p.set_editor_property("parameter_name", "WinterSunDir")

    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -260, -40)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["UV", "WP", "CP", "T", "SunDir"]))
    hlsl.set_editor_property("code", """
float2 p = (UV - 0.5) * 2.0;
float r = length(p * float2(0.88, 1.35));
float radial = smoothstep(1.0, 0.14, r);
float2 q = UV * 3.8 + WP.xy * 0.00018 + float2(T * 0.012, -T * 0.006);
float n1 = 0.5 + 0.5 * sin(q.x * 3.1 + sin(q.y * 2.7)) * cos(q.y * 3.3 - cos(q.x * 2.4));
float n2 = 0.5 + 0.5 * sin(q.x * 6.7 - q.y * 5.2) * cos(q.x * 5.1 + q.y * 6.3);
float wisp = saturate(radial * lerp(0.55, 1.15, n1 * 0.65 + n2 * 0.35));
float distM = length(WP - CP) * 0.01;
float nearFade = smoothstep(18.0, 75.0, distM);
float farFade = smoothstep(2600.0, 650.0, distM);
float topLight = smoothstep(0.15, 0.88, 1.0 - UV.y);
float sunLow = smoothstep(0.35, 0.04, SunDir.z) * saturate(SunDir.w);
float3 baseCol = lerp(float3(0.68, 0.74, 0.82), float3(0.95, 0.96, 0.98), topLight);
baseCol = lerp(baseCol, float3(1.00, 0.86, 0.72), sunLow * topLight * 0.65);
baseCol *= lerp(0.20, 1.0, saturate(SunDir.w));
float alpha = saturate(wisp * nearFade * farFade * 0.42);
return float4(baseCol, alpha);
""")
    must_connect_expr(uv, "", hlsl, "UV")
    must_connect_expr(wpos, "", hlsl, "WP")
    must_connect_expr(cpos, "", hlsl, "CP")
    must_connect_expr(t_node, "", hlsl, "T")
    must_connect_expr(sun_p, "", hlsl, "SunDir")

    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, -120)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    ma = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, 40)
    ma.set_editor_property("r", False); ma.set_editor_property("g", False); ma.set_editor_property("b", False); ma.set_editor_property("a", True)
    must_connect_expr(hlsl, "", ma, ""); must_connect_prop(ma, "", unreal.MaterialProperty.MP_OPACITY)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenNonWinterP4] Created {path}")
    return mat


def create_foehn_lenticular(mpc):
    path = f"{DEST_MAT}/M_FoehnLenticular"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset("M_FoehnLenticular", DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_TRANSLUCENT)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    mat.set_editor_property("two_sided", True)
    try:
        mat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass

    uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -700, -180)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -700, -40)
    sun_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -700, 100)
    sun_p.set_editor_property("collection", mpc); sun_p.set_editor_property("parameter_name", "WinterSunDir")

    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -260, -40)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["UV", "WN", "SunDir"]))
    hlsl.set_editor_property("code", """
float r = length((UV - 0.5) * 2.0);
float edgeFade = smoothstep(1.0, 0.22, r);
float3 S = normalize(SunDir.xyz + float3(0, 0, 0.001));
float lit = saturate(dot(normalize(WN), S) * 0.55 + 0.55);
float topMask = smoothstep(-0.2, 0.75, WN.z);
float sunLow = smoothstep(0.35, 0.04, S.z) * saturate(SunDir.w);
float3 underCol = float3(0.56, 0.65, 0.78);
float3 crownCol = lerp(float3(0.98, 0.99, 1.00), float3(1.00, 0.80, 0.58), sunLow * 0.80);
float3 col = lerp(underCol, crownCol, saturate(lit * 0.55 + topMask * 0.55));
col *= lerp(0.18, 1.12, saturate(SunDir.w));
float alpha = saturate(edgeFade * 0.72 * saturate(SunDir.w * 1.4));
return float4(col, alpha);
""")
    must_connect_expr(uv, "", hlsl, "UV")
    must_connect_expr(wnor, "", hlsl, "WN")
    must_connect_expr(sun_p, "", hlsl, "SunDir")

    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, -120)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    ma = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, 40)
    ma.set_editor_property("r", False); ma.set_editor_property("g", False); ma.set_editor_property("b", False); ma.set_editor_property("a", True)
    must_connect_expr(hlsl, "", ma, ""); must_connect_prop(ma, "", unreal.MaterialProperty.MP_OPACITY)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenNonWinterP4] Created {path}")
    return mat


def create_summer_firefly():
    path = f"{DEST_MAT}/M_SummerFirefly"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset("M_SummerFirefly", DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_ADDITIVE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    mat.set_editor_property("two_sided", True)
    try:
        mat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass

    uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -640, -140)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -640, 0)
    t_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -640, 140)

    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -20)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    hlsl.set_editor_property("inputs", make_custom_inputs(["UV", "WP", "T"]))
    hlsl.set_editor_property("code", """
float2 d = (UV - 0.5) * 2.0;
float r2 = dot(d, d);
float core = exp(-r2 * 14.0);
float halo = exp(-r2 * 3.8) * 0.42;
float phase = frac(sin(dot(floor(WP.xy * 0.04), float2(127.1, 311.7))) * 43758.5453) * 6.2831;
float pulse = 0.25 + 0.75 * pow(0.5 + 0.5 * sin(T * 2.4 + phase), 2.2);
float3 col = lerp(float3(0.65, 1.00, 0.16), float3(1.00, 0.94, 0.42), core);
return col * (core * 7.5 + halo * 2.4) * pulse;
""")
    must_connect_expr(uv, "", hlsl, "UV")
    must_connect_expr(wpos, "", hlsl, "WP")
    must_connect_expr(t_node, "", hlsl, "T")
    must_connect_prop(hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenNonWinterP4] Created {path}")
    return mat


def import_and_bind(obj_name, asset_name, slot_map):
    src = os.path.join(RAW_MESH_DIR, obj_name)
    if not os.path.exists(src):
        raise RuntimeError(f"Missing {src}")
    task = unreal.AssetImportTask()
    task.filename = src
    task.destination_path = DEST_MESH
    task.destination_name = asset_name
    task.replace_existing = True
    task.automated = True
    task.save = True
    opts = unreal.FbxImportUI()
    opts.import_mesh = True
    opts.import_materials = False
    opts.import_textures = False
    opts.static_mesh_import_data.combine_meshes = True
    opts.static_mesh_import_data.auto_generate_collision = False
    task.options = opts
    asset_tools.import_asset_tasks([task])

    mesh = unreal.load_asset(f"{DEST_MESH}/{asset_name}")
    if not mesh:
        raise RuntimeError(f"Failed importing {asset_name}")
    sm_mats = mesh.get_editor_property("static_materials")
    for idx, sm in enumerate(sm_mats):
        sname = str(sm.material_slot_name)
        chosen = None
        for key, m in slot_map.items():
            if key.lower() in sname.lower():
                chosen = m
                break
        if chosen is None:
            chosen = list(slot_map.values())[idx % len(slot_map)]
        mesh.set_material(idx, chosen)
    eal.save_asset(f"{DEST_MESH}/{asset_name}", only_if_is_dirty=False)
    unreal.log(f"[AlpenNonWinterP4] Imported & bound {asset_name} ({len(sm_mats)} slots)")


def main():
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather!")

    create_hochnebel_cloud_bank(mpc)
    m_lentic = create_foehn_lenticular(mpc)
    create_summer_firefly()

    m_pg_red     = make_simple_pbr("M_ParagliderRed",     (0.88, 0.09, 0.08), rough=0.42, two_sided=True)
    m_pg_blue    = make_simple_pbr("M_ParagliderBlue",    (0.06, 0.36, 0.88), rough=0.42, two_sided=True)
    m_pg_white   = make_simple_pbr("M_ParagliderWhite",   (0.95, 0.96, 0.96), rough=0.46, two_sided=True)
    m_pg_harness = make_simple_pbr("M_ParagliderHarness", (0.09, 0.10, 0.12), rough=0.65, two_sided=False)
    m_pg_lines   = make_simple_pbr("M_ParagliderLines",   (0.28, 0.30, 0.32), rough=0.55, two_sided=True)

    import_and_bind("SM_AlpineParaglider.obj", "SM_AlpineParaglider", {
        "PGWingMain":   m_pg_red,
        "PGWingAccent": m_pg_white,
        "PGHarness":    m_pg_harness,
        "PGLines":      m_pg_lines,
    })
    import_and_bind("SM_FoehnLenticular.obj", "SM_FoehnLenticular", {
        "LenticularCloud": m_lentic,
    })
    unreal.log("[AlpenNonWinterP4] === PHASE 4 ATMOSPHERE & SKY-LIFE COMPLETE! ===")


if __name__ == "__main__":
    main()
