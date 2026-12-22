"""
Phase 1 (Winter Realism Programme):
  1. Adds SnowDeformBounds to MPC_AlpenWeather preserving ALL existing vector params.
  2. Creates /Game/AlpenRide/Textures/T_SnowDeformFallback (4x4 black linear texture).
  3. Imports authentic Swiss winter hardware meshes into /Game/AlpenRide/Meshes/:
       - SM_SwissSnowPole (3.2m orange/black Schneepfahl + reflective collar)
       - SM_SwissGritBox (green Swiss Splittkiste grit bin + yellow placard)
       - SM_SwissAvalancheFence (4.0m steel & larch timber Lawinenverbauung)
     with PBR materials (+ top-facing snow hats when WinterParams.x > 0.08).
  4. Creates M_SwissSnowbank for sculpted 3D plowed snowbanks (Schneewaelle):
     plow-scraped inner face, dirty road-salt/grit slush bottom, sastrugi normals,
     Rayleigh icy-blue shadow hollows, ivory crests, crystal glints.
  5. Rebuilds M_SwissAsphalt & M_SwissCobblestone preserving full winter FBM snow
     and adding live SnowDeformTex tire-rut grooves + RoadPlowStateIdx control.
  6. Adds top-facing snow hats to M_SwissGuardrail, M_SwissFenceWood, M_SwissStoneWall
     (strictly gated behind WinterParams.x > 0.08 so summer stays 100% untouched!).
"""
import os
import struct
import sys
import zlib
import unreal

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from upgrade_snow_realism import (
    DEST_MAT,
    SASTRUGI_NORMAL_HLSL,
    VALUE_FBM_HLSL,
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
DEST_TEX = "/Game/AlpenRide/Textures"


def ensure_mpc_vector_param(mpc, name, default_col):
    vec_params = list(mpc.get_editor_property("vector_parameters"))
    for p in vec_params:
        if str(p.get_editor_property("parameter_name")) == name:
            unreal.log(f"[AlpenPhase1] MPC param already exists: {name}")
            return
    new_p = unreal.CollectionVectorParameter()
    new_p.set_editor_property("parameter_name", name)
    new_p.set_editor_property("default_value", default_col)
    vec_params.append(new_p)
    mpc.set_editor_property("vector_parameters", vec_params)
    unreal.log(f"[AlpenPhase1] Added MPC vector param: {name}")


def write_black_png(path):
    w, h = 4, 4
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    raw = b"".join(b"\x00" + b"\x00" * (w * 3) for _ in range(h))
    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(raw))
    png += chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)


def ensure_black_deform_fallback():
    asset_path = f"{DEST_TEX}/T_SnowDeformFallback"
    existing = unreal.load_asset(asset_path)
    if existing:
        return existing
    png_path = os.path.join(MESH_SRC, "T_SnowDeformFallback.png")
    write_black_png(png_path)
    task = unreal.AssetImportTask()
    task.filename = png_path
    task.destination_path = DEST_TEX
    task.destination_name = "T_SnowDeformFallback"
    task.automated = True
    task.replace_existing = True
    task.save = True
    asset_tools.import_asset_tasks([task])
    tex = unreal.load_asset(asset_path)
    if tex:
        tex.set_editor_property("srgb", False)
        tex.set_editor_property("address_x", unreal.TextureAddress.TA_CLAMP)
        tex.set_editor_property("address_y", unreal.TextureAddress.TA_CLAMP)
        eal.save_asset(asset_path, only_if_is_dirty=False)
        unreal.log(f"[AlpenPhase1] Created fallback deform texture: {asset_path}")
    return tex


def make_hw_mat(name, base_rgb, rough=0.55, metal=0.0, spec=0.45, emissive_boost=0.0, mpc=None, snow_hat=True):
    if not eal.does_directory_exist(DEST_HW_MAT):
        eal.make_directory(DEST_HW_MAT)
    path = f"{DEST_HW_MAT}/{name}"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset(name, DEST_HW_MAT, unreal.Material, unreal.MaterialFactoryNew())
    for p in ("used_with_instanced_static_meshes",):
        try:
            mat.set_editor_property(p, True)
        except Exception:
            pass
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -720, -140)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -720, 20)
    wp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 180)
    wp.set_editor_property("collection", mpc)
    wp.set_editor_property("parameter_name", "WinterParams")

    hat_code = """
float hat = 0.0;
if (WinterP.x > 0.08)
{
    float n = frac(sin(dot(floor(WP.xy / 14.0), float2(127.1, 311.7))) * 43758.5453);
    hat = smoothstep(0.42, 0.80, WN.z + (n - 0.5) * 0.25) * smoothstep(0.08, 0.35, WinterP.x) * 0.92;
}
col = lerp(col, float3(0.91, 0.94, 0.99), hat);
rgh = lerp(rgh, 0.62, hat);
met = lerp(met, 0.0, hat);
""" if snow_hat else ""

    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -260, -60)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["WN", "WP", "WinterP"]))
    hlsl.set_editor_property("code", f"""
float3 col = float3({base_rgb[0]:.3f}, {base_rgb[1]:.3f}, {base_rgb[2]:.3f});
float rgh = {rough:.3f};
float met = {metal:.3f};
float grain = 0.93 + 0.14 * frac(sin(dot(floor(WP.xy * 0.25 + WP.z * 0.3), float2(41.2, 91.7))) * 43758.5453);
col *= grain;
{hat_code}
return float4(col, rgh);
""")
    must_connect_expr(wnor, "", hlsl, "WN")
    must_connect_expr(wpos, "", hlsl, "WP")
    must_connect_expr(wp, "", hlsl, "WinterP")

    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 80, -140)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_BASE_COLOR)

    mr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 80, 0)
    mr.set_editor_property("r", False); mr.set_editor_property("g", False); mr.set_editor_property("b", False); mr.set_editor_property("a", True)
    must_connect_expr(hlsl, "", mr, ""); must_connect_prop(mr, "", unreal.MaterialProperty.MP_ROUGHNESS)

    mm = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 80, 120)
    mm.set_editor_property("r", metal)
    must_connect_prop(mm, "", unreal.MaterialProperty.MP_METALLIC)

    ms = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 80, 220)
    ms.set_editor_property("r", spec)
    must_connect_prop(ms, "", unreal.MaterialProperty.MP_SPECULAR)

    if emissive_boost > 0.0:
        em = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, 80, 340)
        em.set_editor_property("constant", unreal.LinearColor(base_rgb[0] * emissive_boost, base_rgb[1] * emissive_boost, base_rgb[2] * emissive_boost, 1.0))
        must_connect_prop(em, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    return mat


def import_obj_mesh(filename):
    name = os.path.splitext(filename)[0]
    full_src = os.path.join(MESH_SRC, filename)
    task = unreal.AssetImportTask()
    task.filename = full_src
    task.destination_path = DEST_MESH
    task.destination_name = name
    task.automated = True
    task.replace_existing = True
    task.save = True
    opts = unreal.FbxImportUI()
    opts.import_mesh = True
    opts.import_as_skeletal = False
    opts.import_materials = False
    opts.import_textures = False
    opts.static_mesh_import_data.combine_meshes = True
    opts.static_mesh_import_data.generate_lightmap_u_vs = False
    opts.static_mesh_import_data.auto_generate_collision = False
    task.options = opts
    asset_tools.import_asset_tasks([task])

    mesh = unreal.load_asset(f"{DEST_MESH}/{name}")
    if not mesh:
        raise RuntimeError(f"Failed to import {name}")
    b = mesh.get_bounding_box()
    slots = [str(sm.get_editor_property("material_slot_name")) for sm in mesh.get_editor_property("static_materials")]
    unreal.log(f"[AlpenPhase1] Imported {name} | Min=({b.min.x:.1f},{b.min.y:.1f},{b.min.z:.1f}) Max=({b.max.x:.1f},{b.max.y:.1f},{b.max.z:.1f}) | Slots={slots}")
    return mesh


def bind_slots(mesh, mat_map):
    mats = mesh.get_editor_property("static_materials")
    bound = []
    for idx, sm in enumerate(mats):
        sname = str(sm.get_editor_property("material_slot_name"))
        chosen = mat_map.get(sname)
        if not chosen:
            for k, v in mat_map.items():
                if k.lower() in sname.lower():
                    chosen = v
                    break
        if chosen:
            mesh.set_material(idx, chosen)
            bound.append(f"{idx}:{sname}->{chosen.get_name()}")
    eal.save_asset(mesh.get_path_name().split(".")[0], only_if_is_dirty=False)
    unreal.log(f"[AlpenPhase1] Bound {mesh.get_name()}: {bound}")


def build_snowbank_material(mpc):
    path = f"{DEST_MAT}/M_SwissSnowbank"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset("M_SwissSnowbank", DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("two_sided", True)

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -860, -240)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -860, -100)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -860, 40)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -860, 180)
    winter_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -860, 340)
    winter_p.set_editor_property("collection", mpc)
    winter_p.set_editor_property("parameter_name", "WinterParams")
    sun_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -860, 480)
    sun_p.set_editor_property("collection", mpc)
    sun_p.set_editor_property("parameter_name", "WinterSunDir")

    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -280, -100)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("description", "SwissPlowedSnowbankV1")
    hlsl.set_editor_property("inputs", make_custom_inputs(["UV", "WP", "CP", "WN", "WinterP", "SunDir"]))
    hlsl.set_editor_property("code", f"""
float distM = length(CP - WP) * 0.01;
float2 wpM = WP.xy * 0.01;
{VALUE_FBM_HLSL}
float slushWet = saturate(WinterP.y);
float snowAge = saturate(WinterP.z);

// UV.x: 0.0 = road gutter contact, 0.30 = upper rounded edge, 0.48 = crest, 1.0 = outer verge
float scrapeWall = smoothstep(0.36, 0.05, UV.x);
float gritRise = 0.14 + fbmLow * 0.22 + (fbmFine - 0.5) * 0.08;
float gritMask = smoothstep(gritRise, 0.0, UV.x) * (0.58 + slushWet * 0.42);
float seamAO = lerp(0.58, 1.0, smoothstep(0.0, 0.11, UV.x));

// Soft snowplow blade striations on inner wall
float bladeStripes = 0.5 + 0.5 * sin(UV.y * 42.0 + fbmLow * 9.0) * sin(WP.z * 0.18 + fbmFine * 4.0);
float3 hollowBlue = float3(0.73, 0.82, 0.94);
float3 crestIvory = lerp(float3(0.93, 0.95, 0.99), float3(0.86, 0.88, 0.90), snowAge * 0.55);
float crestLight = smoothstep(0.18, 0.78, WN.z * 0.65 + fbmLow * 0.35 + (1.0 - scrapeWall) * 0.22);
float3 snowCol = lerp(hollowBlue, crestIvory, crestLight) * seamAO;
snowCol *= lerp(1.0, 0.92 + bladeStripes * 0.08, scrapeWall * 0.65);

// Dirty brown-grey Swiss road salt & crushed granite grit sprayed onto bottom scraped bank edge
float3 gritCol = lerp(float3(0.24, 0.22, 0.20), float3(0.49, 0.47, 0.45), fbmFine * 0.72 + fbmLow * 0.28);
float3 col = lerp(snowCol, gritCol, gritMask * 0.82);

// Fine non-blocky sun-gated crystal sparkle (suppress chunky squares on shaded overcast plow walls!)
float3 V = normalize(CP - WP);
float3 cNear = floor(WP / 2.2);
float hNear = frac(sin(dot(cNear, float3(127.1, 311.7, 74.7))) * 43758.5453);
float vNear = frac(sin(dot(cNear + floor(V * 24.0), float3(269.5, 183.3, 419.2))) * 43758.5453);
float glint = step(0.972, hNear) * step(0.82, vNear) * saturate((26.0 - distM) / 20.0) * (1.0 - gritMask) * (1.0 - scrapeWall * 0.75) * saturate(SunDir.w) * lerp(1.0, 0.35, snowAge);
col += float3(0.45, 0.52, 0.65) * glint;

float rough = lerp(lerp(0.72, 0.54, crestLight), lerp(0.36, 0.84, fbmFine), gritMask);
rough = lerp(rough, 0.10, glint);
return float4(col, rough);
""")
    must_connect_expr(tc, "", hlsl, "UV")
    must_connect_expr(wpos, "", hlsl, "WP")
    must_connect_expr(cpos, "", hlsl, "CP")
    must_connect_expr(wnor, "", hlsl, "WN")
    must_connect_expr(winter_p, "", hlsl, "WinterP")
    must_connect_expr(sun_p, "", hlsl, "SunDir")

    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, -140)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_BASE_COLOR)

    mr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, 0)
    mr.set_editor_property("r", False); mr.set_editor_property("g", False); mr.set_editor_property("b", False); mr.set_editor_property("a", True)
    must_connect_expr(hlsl, "", mr, ""); must_connect_prop(mr, "", unreal.MaterialProperty.MP_ROUGHNESS)

    n_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -280, 260)
    n_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    n_hlsl.set_editor_property("inputs", make_custom_inputs(["UV", "WP", "CP", "WN"]))
    n_hlsl.set_editor_property("code", f"""
float distM = length(CP - WP) * 0.01;
float2 wpM = WP.xy * 0.01;
{SASTRUGI_NORMAL_HLSL}
float fade = saturate((180.0 - distM) / 140.0);
float crustFade = saturate((45.0 - distM) / 35.0);
float scrapeWall = smoothstep(0.30, 0.04, UV.x);
float2 sGrad = gS1 * (0.45 * fade) + gS2 * (0.28 * fade) + gS3 * (0.09 * crustFade);
float bladeBump = cos(UV.y * 55.0 + sDrift * 8.0) * 0.24 * scrapeWall * crustFade;
return normalize(WN + float3(-sGrad.x + bladeBump, -sGrad.y, bladeBump * 0.35));
""")
    must_connect_expr(tc, "", n_hlsl, "UV")
    must_connect_expr(wpos, "", n_hlsl, "WP")
    must_connect_expr(cpos, "", n_hlsl, "CP")
    must_connect_expr(wnor, "", n_hlsl, "WN")
    must_connect_prop(n_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhase1] Built sculpted plowed snowbank material: {path}")


def upgrade_road_with_deform(name, tex_dir, base_uv_mul, is_cobble, mpc, fallback_tex):
    path = f"{DEST_MAT}/{name}"
    mat = unreal.load_asset(path)
    if not mat:
        raise RuntimeError(f"Missing {path}")
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    t_diff = unreal.load_asset(f"{tex_dir}/T_Diff")
    t_nor = unreal.load_asset(f"{tex_dir}/T_Normal")
    t_rough = unreal.load_asset(f"{tex_dir}/T_Roughness")

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -1120, -200)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1120, 120)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1120, 260)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -1120, 380)

    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -960, 500)
    snow_p.set_editor_property("collection", mpc); snow_p.set_editor_property("parameter_name", "SnowParams")
    winter_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -960, 620)
    winter_p.set_editor_property("collection", mpc); winter_p.set_editor_property("parameter_name", "WinterParams")
    deform_b = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -960, 740)
    deform_b.set_editor_property("collection", mpc); deform_b.set_editor_property("parameter_name", "SnowDeformBounds")

    uv_scale = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -820, -200)
    uv_scale.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    uv_scale.set_editor_property("inputs", make_custom_inputs(["WP", "UV"]))
    uv_scale.set_editor_property("code", f"return UV * {base_uv_mul:.3f};" if is_cobble else "return WP.xy / 190.0;")
    must_connect_expr(wpos, "", uv_scale, "WP")
    must_connect_expr(tc, "", uv_scale, "UV")

    def_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -700, 700)
    def_uv.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    def_uv.set_editor_property("inputs", make_custom_inputs(["WP", "Bounds"]))
    def_uv.set_editor_property("code", """
float span = max(Bounds.z, 100.0);
return saturate((WP.xy - Bounds.xy) / span + 0.5);
""")
    must_connect_expr(wpos, "", def_uv, "WP")
    must_connect_expr(deform_b, "", def_uv, "Bounds")

    s_def = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -480, 620)
    s_def.set_editor_property("parameter_name", "SnowDeformTex")
    s_def.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
    if fallback_tex:
        s_def.texture = fallback_tex
    must_connect_expr(def_uv, "", s_def, "UVs")

    s_d = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, -320)
    s_d.texture = t_diff; must_connect_expr(uv_scale, "", s_d, "UVs")
    s_r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, -80)
    s_r.texture = t_rough; s_r.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR; must_connect_expr(uv_scale, "", s_r, "UVs")
    s_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, 160)
    s_n.texture = t_nor; s_n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL; must_connect_expr(uv_scale, "", s_n, "UVs")

    cobble_flag = "1.0" if is_cobble else "0.0"
    road_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -140)
    road_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    road_hlsl.set_editor_property("description", "SwissPlowedWinterRoadPhase1")
    road_hlsl.set_editor_property("inputs", make_custom_inputs(["Diff", "Rough", "UV", "WP", "CP", "SnowP", "WinterP", "DefTex", "Bounds"]))
    road_hlsl.set_editor_property("code", f"""
float3 col = Diff.rgb;
float rough = clamp(Rough.r, 0.35, 0.94);
float isCobble = {cobble_flag};

float laneDistL = abs(UV.x - 0.30);
float laneDistR = abs(UV.x - 0.70);
float rutMask = saturate(1.0 - min(laneDistL, laneDistR) * 7.2);
float wearTrack = (1.0 - isCobble) * rutMask;
float gutterMask = saturate(max(smoothstep(0.14, 0.02, UV.x), smoothstep(0.86, 0.98, UV.x)));
col *= lerp(1.0, 0.88, wearTrack);
rough = lerp(rough, rough * 0.84, wearTrack);

float stoneLuma = dot(Diff.rgb, float3(0.299, 0.587, 0.114));
col *= lerp(1.0, lerp(0.58, 1.04, saturate(stoneLuma * 1.9)), isCobble);
col = lerp(col, col * float3(0.92, 0.90, 0.84), gutterMask * 0.45);

float wetness = saturate(SnowP.z);
float puddleN = 0.5 + 0.5 * sin(WP.x * 0.0045 + sin(WP.y * 0.0052) * 2.1) * cos(WP.y * 0.0038 - WP.x * 0.0029);
float puddleMask = smoothstep(0.58, 0.80, puddleN + rutMask * 0.22 + gutterMask * 0.18) * wetness;
col *= lerp(1.0, 0.50, wetness * 0.76);
rough = lerp(rough, 0.24, wetness * 0.85);
rough = lerp(rough, 0.04, puddleMask);

float snowDepthM = max(0.0, WinterP.x);
float plowState = WinterP.w; // 0=dry, 1=damp_salt, 2=slush, 3=packed_snow, 4=black_ice
float aboveSnow = smoothstep(-1500.0, 8800.0, WP.z - SnowP.x) * saturate(SnowP.y);
if (aboveSnow > 0.005)
{{
    float distM = length(CP - WP) * 0.01;
    float2 wpM = WP.xy * 0.01;
{VALUE_FBM_HLSL}
    float edgeDist = min(UV.x, 1.0 - UV.x);
    float depthBoost = saturate(snowDepthM / 1.1) * 0.035;
    float driftW  = 0.055 + depthBoost + fbmLow * 0.085 + (fbmFine - 0.5) * 0.028;

    // Damp winter road-salt darkening + glossy wet wheel ruts
    col *= lerp(1.0, 0.70, aboveSnow * 0.68);
    rough = lerp(rough, lerp(0.22, 0.40, fbmFine), aboveSnow * rutMask * 0.78);

    // Dirty wet plow slush / crushed grit fringe right along plowed snowbank foot
    float slushOuter = smoothstep(driftW + 0.070, driftW - 0.006, edgeDist);
    float cleanSnow  = smoothstep(driftW * 0.64 + (fbmFine - 0.5) * 0.035, 0.010, edgeDist) * aboveSnow;
    float slushMask  = saturate(slushOuter * (1.0 - cleanSnow)) * aboveSnow;
    float3 slushCol  = lerp(float3(0.23, 0.22, 0.21), float3(0.45, 0.47, 0.50), fbmFine * 0.75);
    col = lerp(col, slushCol, slushMask * 0.80);
    rough = lerp(rough, lerp(0.24, 0.72, fbmFine), slushMask);

    // Center crown powder wisps (more prominent in packed_snow state!)
    float packBoost = (plowState >= 2.5 && plowState < 3.5) ? 0.58 : 0.22;
    float crownZone = smoothstep(0.22, 0.02, abs(UV.x - 0.5)) * smoothstep(0.08, 0.20, edgeDist);
    float frostWisp = smoothstep(0.40, 0.88, fbmLow * 0.55 + fbmFine * 0.45);
    float frostMask = crownZone * frostWisp * aboveSnow * packBoost;
    col = lerp(col, float3(0.82, 0.88, 0.96), frostMask);
    rough = lerp(rough, 0.56, frostMask);

    // Black ice sheen on cold damp roads
    if (plowState >= 3.5)
    {{
        float icePatch = smoothstep(0.48, 0.78, fbmLow) * smoothstep(0.06, 0.22, edgeDist) * aboveSnow;
        rough = lerp(rough, 0.07, icePatch * 0.88);
        col *= lerp(1.0, 0.74, icePatch * 0.5);
    }}

    // Real-time scrolling tire-rut deformation from cyclist, pacer & traffic (RT_SnowDeform)!
    float2 defDelta = abs((WP.xy - Bounds.xy) / max(Bounds.z, 100.0));
    float inBox = step(max(defDelta.x, defDelta.y), 0.49) * step(0.1, Bounds.w);
    float rutStamp = DefTex.r * inBox * aboveSnow * smoothstep(0.02, 0.10, edgeDist);
    if (rutStamp > 0.02)
    {{
        float3 rutDark = lerp(col * 0.56, float3(0.11, 0.12, 0.14), 0.42);
        col = lerp(col, rutDark, rutStamp * 0.72);
        rough = lerp(rough, 0.16, rutStamp * 0.80);
    }}

    float3 V = normalize(CP - WP);
    float3 sCell = floor(WP / 6.0);
    float sH = frac(sin(dot(sCell, float3(127.1, 311.7, 74.7))) * 43758.5453);
    float vH = frac(sin(dot(sCell + floor(V * 16.0), float3(269.5, 183.3, 419.2))) * 43758.5453);
    float glint = step(0.95, sH) * step(0.74, vH) * saturate((42.0 - distM) / 30.0);
    float3 bankSnow = lerp(float3(0.76, 0.85, 0.97), float3(0.95, 0.97, 1.0), fbmFine * 0.65 + 0.35) + float3(0.65, 0.72, 0.85) * glint;
    col = lerp(col, bankSnow, cleanSnow);
    rough = lerp(rough, lerp(0.60, 0.06, glint), cleanSnow);
}}

return float4(col, rough);
""")
    must_connect_expr(s_d, "", road_hlsl, "Diff")
    must_connect_expr(s_r, "", road_hlsl, "Rough")
    must_connect_expr(tc, "", road_hlsl, "UV")
    must_connect_expr(wpos, "", road_hlsl, "WP")
    must_connect_expr(cpos, "", road_hlsl, "CP")
    must_connect_expr(snow_p, "", road_hlsl, "SnowP")
    must_connect_expr(winter_p, "", road_hlsl, "WinterP")
    must_connect_expr(s_def, "", road_hlsl, "DefTex")
    must_connect_expr(deform_b, "", road_hlsl, "Bounds")

    out_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -220)
    out_c.set_editor_property("r", True); out_c.set_editor_property("g", True)
    out_c.set_editor_property("b", True); out_c.set_editor_property("a", False)
    must_connect_expr(road_hlsl, "", out_c, ""); must_connect_prop(out_c, "", unreal.MaterialProperty.MP_BASE_COLOR)

    out_r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -60)
    out_r.set_editor_property("r", False); out_r.set_editor_property("g", False)
    out_r.set_editor_property("b", False); out_r.set_editor_property("a", True)
    must_connect_expr(road_hlsl, "", out_r, ""); must_connect_prop(out_r, "", unreal.MaterialProperty.MP_ROUGHNESS)

    n_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 220)
    n_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    n_hlsl.set_editor_property("inputs", make_custom_inputs(["N", "UV", "WP", "T", "SnowP"]))
    n_hlsl.set_editor_property("code", f"""
float wetness = saturate(SnowP.z);
float rutMask = saturate(1.0 - min(abs(UV.x - 0.30), abs(UV.x - 0.70)) * 7.2);
float gutterMask = saturate(max(smoothstep(0.14, 0.02, UV.x), smoothstep(0.86, 0.98, UV.x)));
float puddleN = 0.5 + 0.5 * sin(WP.x * 0.0045 + sin(WP.y * 0.0052) * 2.1) * cos(WP.y * 0.0038 - WP.x * 0.0029);
float puddleMask = smoothstep(0.58, 0.80, puddleN + rutMask * 0.22 + gutterMask * 0.18) * wetness;
float2 cell = floor(WP.xy / 45.0);
float2 f = frac(WP.xy / 45.0) - 0.5;
float rnd = frac(sin(dot(cell, float2(127.1, 311.7))) * 43758.5453);
float phase = frac(T * 1.45 + rnd);
float d = length(f);
float ring = sin((d - phase * 0.45) * 42.0) * exp(-d * 7.5) * (1.0 - phase) * step(d, 0.48);
float2 rDir = f / max(d, 0.001);
float3 rippleN = normalize(float3(rDir.x * ring * 0.14, rDir.y * ring * 0.14, 1.0));
float3 puddleTarget = lerp(float3(0.0, 0.0, 1.0), rippleN, saturate(wetness * 1.2));
float3 outN = normalize(lerp(N, puddleTarget, puddleMask * 0.92));

float aboveSnow = smoothstep(-1500.0, 8800.0, WP.z - SnowP.x) * saturate(SnowP.y);
if (aboveSnow > 0.01)
{{
    float edgeDist = min(UV.x, 1.0 - UV.x);
    float2 wpM = WP.xy * 0.01;
{SASTRUGI_NORMAL_HLSL}
    float bankMask = smoothstep(0.14, 0.02, edgeDist) * aboveSnow;
    outN = normalize(lerp(outN, normalize(float3(-gS2.x * 0.24 - gS3.x * 0.05, -gS2.y * 0.24 - gS3.y * 0.05, 1.0)), bankMask * 0.72));
}}
return outN;
""")
    must_connect_expr(s_n, "", n_hlsl, "N")
    must_connect_expr(tc, "", n_hlsl, "UV")
    must_connect_expr(wpos, "", n_hlsl, "WP")
    must_connect_expr(time_n, "", n_hlsl, "T")
    must_connect_expr(snow_p, "", n_hlsl, "SnowP")
    must_connect_prop(n_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhase1] Upgraded winter road with live SnowDeformTex tire ruts: {path}")


def add_snow_hats_to_existing_furniture(mpc):
    specs = [
        ("M_SwissGuardrail", (0.58, 0.61, 0.65), 0.36, 0.85),
        ("M_SwissFenceWood", (0.28, 0.20, 0.14), 0.86, 0.0),
        ("M_SwissStoneWall", (0.38, 0.37, 0.35), 0.88, 0.0),
    ]
    for name, rgb, rough, metal in specs:
        path = f"{DEST_MAT}/{name}"
        if not eal.does_asset_exist(path):
            continue
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
        mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
        mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
        try:
            mat.set_editor_property("used_with_instanced_static_meshes", True)
        except Exception:
            pass
        wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -680, -140)
        wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -680, 20)
        wp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -680, 180)
        wp.set_editor_property("collection", mpc); wp.set_editor_property("parameter_name", "WinterParams")

        hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -60)
        hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
        hlsl.set_editor_property("inputs", make_custom_inputs(["WN", "WP", "WinterP"]))
        hlsl.set_editor_property("code", f"""
float3 col = float3({rgb[0]:.3f}, {rgb[1]:.3f}, {rgb[2]:.3f});
float rgh = {rough:.3f};
float met = {metal:.3f};
float grain = 0.86 + 0.28 * frac(sin(dot(floor(WP.xy * 0.09 + WP.z * 0.12), float2(127.1, 311.7))) * 43758.5453);
col *= grain;
float hat = 0.0;
if (WinterP.x > 0.08)
{{
    float n = frac(sin(dot(floor(WP.xy / 12.0), float2(91.7, 241.3))) * 43758.5453);
    hat = smoothstep(0.45, 0.82, WN.z + (n - 0.5) * 0.24) * smoothstep(0.08, 0.32, WinterP.x) * 0.94;
}}
col = lerp(col, float3(0.92, 0.95, 1.00), hat);
rgh = lerp(rgh, 0.60, hat);
return float4(col, rgh);
""")
        must_connect_expr(wnor, "", hlsl, "WN")
        must_connect_expr(wpos, "", hlsl, "WP")
        must_connect_expr(wp, "", hlsl, "WinterP")

        mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 80, -140)
        mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
        must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_BASE_COLOR)
        mr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 80, 0)
        mr.set_editor_property("r", False); mr.set_editor_property("g", False); mr.set_editor_property("b", False); mr.set_editor_property("a", True)
        must_connect_expr(hlsl, "", mr, ""); must_connect_prop(mr, "", unreal.MaterialProperty.MP_ROUGHNESS)
        mm = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 80, 120)
        mm.set_editor_property("r", metal); must_connect_prop(mm, "", unreal.MaterialProperty.MP_METALLIC)
        mat_lib.recompile_material(mat)
        eal.save_asset(path, only_if_is_dirty=False)
        unreal.log(f"[AlpenPhase1] Added winter snow hat to {path}")


def main():
    mpc_path = f"{DEST_MAT}/MPC_AlpenWeather"
    mpc = unreal.load_asset(mpc_path)
    if not mpc:
        raise RuntimeError(f"Missing {mpc_path}")

    ensure_mpc_vector_param(mpc, "SnowDeformBounds", unreal.LinearColor(0.0, 0.0, 2800.0, 0.0))
    eal.save_asset(mpc_path, only_if_is_dirty=False)

    fallback_tex = ensure_black_deform_fallback()
    build_snowbank_material(mpc)
    upgrade_road_with_deform("M_SwissAsphalt", "/Game/AlpenRide/Textures/asphalt_02", 1.0, False, mpc, fallback_tex)
    upgrade_road_with_deform("M_SwissCobblestone", "/Game/AlpenRide/Textures/cobblestone_floor_02", 2.0, True, mpc, fallback_tex)
    add_snow_hats_to_existing_furniture(mpc)

    # Fix M_VelolandSignRed ISM usage warning
    velo_path = f"{DEST_MAT}/M_VelolandSignRed"
    if eal.does_asset_exist(velo_path):
        velo_mat = unreal.load_asset(velo_path)
        try:
            velo_mat.set_editor_property("used_with_instanced_static_meshes", True)
            eal.save_asset(velo_path, only_if_is_dirty=False)
            unreal.log("[AlpenPhase1] Enabled used_with_instanced_static_meshes on M_VelolandSignRed")
        except Exception:
            pass

    # Swiss winter hardware PBR materials (snow hats driven by WinterParams.x!)
    m_pole_orange = make_hw_mat("M_SnowPoleOrange", (0.98, 0.28, 0.02), rough=0.38, metal=0.0, emissive_boost=0.08, mpc=mpc, snow_hat=False)
    m_pole_black = make_hw_mat("M_SnowPoleBlack", (0.04, 0.04, 0.045), rough=0.58, metal=0.0, mpc=mpc, snow_hat=False)
    m_pole_metal = make_hw_mat("M_SnowPoleMetal", (0.48, 0.50, 0.53), rough=0.38, metal=0.88, mpc=mpc, snow_hat=False)
    m_pole_refl = make_hw_mat("M_SnowPoleReflector", (0.92, 0.94, 0.98), rough=0.18, metal=0.15, emissive_boost=0.22, mpc=mpc, snow_hat=False)

    m_grit_green = make_hw_mat("M_GritBoxGreen", (0.07, 0.26, 0.13), rough=0.46, metal=0.0, mpc=mpc, snow_hat=True)
    m_grit_dark = make_hw_mat("M_GritBoxDark", (0.14, 0.15, 0.16), rough=0.44, metal=0.72, mpc=mpc, snow_hat=False)
    m_grit_yellow = make_hw_mat("M_GritBoxYellow", (0.92, 0.68, 0.04), rough=0.48, metal=0.0, mpc=mpc, snow_hat=False)

    m_av_steel = make_hw_mat("M_AvFenceSteel", (0.46, 0.49, 0.52), rough=0.42, metal=0.84, mpc=mpc, snow_hat=True)
    m_av_timber = make_hw_mat("M_AvFenceTimber", (0.28, 0.21, 0.15), rough=0.88, metal=0.0, mpc=mpc, snow_hat=True)
    m_av_concrete = make_hw_mat("M_AvFenceConcrete", (0.38, 0.39, 0.38), rough=0.88, metal=0.0, mpc=mpc, snow_hat=True)

    bind_slots(import_obj_mesh("SM_SwissSnowPole.obj"), {
        "PoleMetal": m_pole_metal,
        "PoleOrange": m_pole_orange,
        "PoleBlack": m_pole_black,
        "PoleReflector": m_pole_refl,
    })
    bind_slots(import_obj_mesh("SM_SwissGritBox.obj"), {
        "GritBoxGreen": m_grit_green,
        "GritBoxDark": m_grit_dark,
        "GritBoxYellow": m_grit_yellow,
    })
    bind_slots(import_obj_mesh("SM_SwissAvalancheFence.obj"), {
        "AvFenceSteel": m_av_steel,
        "AvFenceTimber": m_av_timber,
        "AvFenceConcrete": m_av_concrete,
    })

    unreal.log("[AlpenPhase1] === PHASE 1 SNOWBANKS, DEFORM RUTS & SWISS WINTER HARDWARE COMPLETE ===")


if __name__ == "__main__":
    main()
