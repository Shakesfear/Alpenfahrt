"""
Phase 0 (12-Month Non-Winter Realism Programme — Months 1-2):
  1. Expands MPC_AlpenWeather preserving ALL 10 existing vector parameters and appends:
       - NonWinterParams (x=SpringBlossom, y=AutumnGold, z=DewMorning, w=RainbowStrength)
       - StormFXParams   (x=LightningFlash, y=RainRippleRate, z=HeatShimmer, w=RoadWear)
  2. Upgrades M_SwissAsphalt & M_SwissCobblestone (preserving 100% of Phase 1 SnowDeformTex
     & winter salt/slush/packed-snow/black-ice branches!):
       - 3-octave staggered expanding raindrop puddle ripples gated strictly by StormFXParams.y
         (so post-storm / thaw puddles mirror the sky cleanly while rainstorms ripple dynamically!)
       - Subtle bitumen tar-snake crack sealants & aggregate wear patches on dry summer roads
       - Crisp morning dew sheen driven by NonWinterParams.z
  3. Cleanly rebuilds M_SwissTerrainDetail (preserving Overlay0/Overlay1 Cesium bindings &
     100% of Phase 0/2 winter optical snow crystal glints + aspect melt!) adding:
       - Spring Blossom (NonWinterParams.x): lush fresh April emerald-lime meadows + sunlit
         dandelion gold blooms on flat valley pastures + bright young woodland canopy hues
       - Golden Larch Autumn (NonWinterParams.y): warm russet/ochre hillsides + vibrant
         multi-tone gold/copper/crimson forest mosaic across forestMask
       - Morning Dew (NonWinterParams.z): subtle cool specular moisture lift on dawn meadows
  4. Creates M_AlpineLightning (emissive sky-piercing plasma core) & M_AlpineRainbow
     (physically accurate 42-deg primary + 51-deg reversed secondary spectral arc +
     Alexander's dark band, soft horizon fade, driven by NonWinterParams.w) and imports
     SM_AlpineLightningBolt.obj & SM_AlpineRainbowArc.obj bound cleanly.
"""
import os
import sys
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
DEST_TEX = "/Game/AlpenRide/Textures"


def ensure_mpc_vector_param(mpc, name, default_col):
    vec_params = list(mpc.get_editor_property("vector_parameters"))
    for p in vec_params:
        if str(p.get_editor_property("parameter_name")) == name:
            unreal.log(f"[NonWinterP0] MPC param already exists: {name}")
            return
    new_p = unreal.CollectionVectorParameter()
    new_p.set_editor_property("parameter_name", name)
    new_p.set_editor_property("default_value", default_col)
    vec_params.append(new_p)
    mpc.set_editor_property("vector_parameters", vec_params)
    unreal.log(f"[NonWinterP0] Added MPC vector param: {name}")


def upgrade_road_nonwinter_phase0(name, tex_dir, base_uv_mul, is_cobble, mpc, fallback_tex):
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

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -1160, -220)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1160, 100)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1160, 240)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -1160, 360)

    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -980, 480)
    snow_p.set_editor_property("collection", mpc); snow_p.set_editor_property("parameter_name", "SnowParams")
    winter_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -980, 600)
    winter_p.set_editor_property("collection", mpc); winter_p.set_editor_property("parameter_name", "WinterParams")
    deform_b = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -980, 720)
    deform_b.set_editor_property("collection", mpc); deform_b.set_editor_property("parameter_name", "SnowDeformBounds")
    nw_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -980, 840)
    nw_p.set_editor_property("collection", mpc); nw_p.set_editor_property("parameter_name", "NonWinterParams")
    storm_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -980, 960)
    storm_p.set_editor_property("collection", mpc); storm_p.set_editor_property("parameter_name", "StormFXParams")

    uv_scale = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -820, -220)
    uv_scale.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    uv_scale.set_editor_property("inputs", make_custom_inputs(["WP", "UV"]))
    uv_scale.set_editor_property("code", f"return UV * {base_uv_mul:.3f};" if is_cobble else "return WP.xy / 190.0;")
    must_connect_expr(wpos, "", uv_scale, "WP")
    must_connect_expr(tc, "", uv_scale, "UV")

    def_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -700, 700)
    def_uv.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    def_uv.set_editor_property("inputs", make_custom_inputs(["WP", "Bounds"]))
    def_uv.set_editor_property("code", "float span = max(Bounds.z, 100.0); return saturate((WP.xy - Bounds.xy) / span + 0.5);")
    must_connect_expr(wpos, "", def_uv, "WP")
    must_connect_expr(deform_b, "", def_uv, "Bounds")

    s_def = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -480, 620)
    s_def.set_editor_property("parameter_name", "SnowDeformTex")
    s_def.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
    if fallback_tex:
        s_def.texture = fallback_tex
    must_connect_expr(def_uv, "", s_def, "UVs")

    s_d = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, -340)
    s_d.texture = t_diff; must_connect_expr(uv_scale, "", s_d, "UVs")
    s_r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, -100)
    s_r.texture = t_rough; s_r.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR; must_connect_expr(uv_scale, "", s_r, "UVs")
    s_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, 140)
    s_n.texture = t_nor; s_n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL; must_connect_expr(uv_scale, "", s_n, "UVs")

    cobble_flag = "1.0" if is_cobble else "0.0"
    road_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -140)
    road_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    road_hlsl.set_editor_property("description", "SwissRoadPhase0NonWinterAndWinter")
    road_hlsl.set_editor_property("inputs", make_custom_inputs([
        "Diff", "Rough", "UV", "WP", "CP", "SnowP", "WinterP", "DefTex", "Bounds", "NonWinP", "StormP"
    ]))
    road_hlsl.set_editor_property("code", f"""
float3 col = Diff.rgb;
float rough = clamp(Rough.r, 0.35, 0.94);
float isCobble = {cobble_flag};
float distM = length(CP - WP) * 0.01;

float laneDistL = abs(UV.x - 0.30);
float laneDistR = abs(UV.x - 0.70);
float rutMask = saturate(1.0 - min(laneDistL, laneDistR) * 7.2);
float wearTrack = (1.0 - isCobble) * rutMask;
float gutterMask = saturate(max(smoothstep(0.14, 0.02, UV.x), smoothstep(0.86, 0.98, UV.x)));
col *= lerp(1.0, 0.88, wearTrack);
rough = lerp(rough, rough * 0.84, wearTrack);

// Phase 0 Non-Winter: subtle Swiss bitumen tar-snake crack sealants & tarmac aggregate patches (fades cleanly by 45m)
if (isCobble < 0.5 && distM < 55.0)
{{
    float nearW = saturate((55.0 - distM) / 28.0) * saturate(0.65 + StormP.w * 0.35);
    float2 mXY = WP.xy * 0.01;
    // Subtle dark asphalt repair patch slabs
    float patchCell = sin(mXY.x * 0.14 + sin(mXY.y * 0.11) * 1.6) * cos(mXY.y * 0.13);
    float patchMask = smoothstep(0.62, 0.74, patchCell) * nearW * 0.16;
    col *= lerp(1.0, 0.82, patchMask);
    rough = lerp(rough, rough * 0.90, patchMask);
    // Fine glossy dark bitumen tar-snake crack lines along aged Alpine tarmac
    float snakeWave = sin(mXY.y * 0.38 + sin(mXY.x * 0.27) * 2.4 + cos(mXY.y * 0.85) * 0.9);
    float snakeBand = smoothstep(0.026, 0.004, abs(snakeWave)) * smoothstep(0.35, 0.78, sin(mXY.x * 0.19 - mXY.y * 0.14));
    float snakeMask = snakeBand * nearW * (1.0 - gutterMask) * 0.65;
    col = lerp(col, col * 0.42, snakeMask);
    rough = lerp(rough, 0.24, snakeMask);
}}

float stoneLuma = dot(Diff.rgb, float3(0.299, 0.587, 0.114));
col *= lerp(1.0, lerp(0.58, 1.04, saturate(stoneLuma * 1.9)), isCobble);
col = lerp(col, col * float3(0.92, 0.90, 0.84), gutterMask * 0.45);

// Morning dew subtle sheen on dawn roads (NonWinterParams.z)
float dewMorning = saturate(NonWinP.z);
float wetness = saturate(SnowP.z);
float effectiveWet = max(wetness, dewMorning * 0.28);

float puddleN = 0.5 + 0.5 * sin(WP.x * 0.0045 + sin(WP.y * 0.0052) * 2.1) * cos(WP.y * 0.0038 - WP.x * 0.0029);
float puddleMask = smoothstep(0.54, 0.78, puddleN + rutMask * 0.24 + gutterMask * 0.20) * wetness;
col *= lerp(1.0, 0.48, effectiveWet * 0.76);
rough = lerp(rough, 0.24, effectiveWet * 0.82);
rough = lerp(rough, 0.035, puddleMask);

// Preserved Phase 1 Winter road snowpack, slush, packed snow, black ice & live SnowDeformTex tire ruts
float snowDepthM = max(0.0, WinterP.x);
float plowState = WinterP.w;
float aboveSnow = smoothstep(-1500.0, 8800.0, WP.z - SnowP.x) * saturate(SnowP.y);
if (aboveSnow > 0.005)
{{
    float2 wpM = WP.xy * 0.01;
{VALUE_FBM_HLSL}
    float edgeDist = min(UV.x, 1.0 - UV.x);
    float depthBoost = saturate(snowDepthM / 1.1) * 0.035;
    float driftW  = 0.055 + depthBoost + fbmLow * 0.085 + (fbmFine - 0.5) * 0.028;

    col *= lerp(1.0, 0.70, aboveSnow * 0.68);
    rough = lerp(rough, lerp(0.22, 0.40, fbmFine), aboveSnow * rutMask * 0.78);

    float slushOuter = smoothstep(driftW + 0.070, driftW - 0.006, edgeDist);
    float cleanSnow  = smoothstep(driftW * 0.64 + (fbmFine - 0.5) * 0.035, 0.010, edgeDist) * aboveSnow;
    float slushMask  = saturate(slushOuter * (1.0 - cleanSnow)) * aboveSnow;
    float3 slushCol  = lerp(float3(0.23, 0.22, 0.21), float3(0.45, 0.47, 0.50), fbmFine * 0.75);
    col = lerp(col, slushCol, slushMask * 0.80);
    rough = lerp(rough, lerp(0.24, 0.72, fbmFine), slushMask);

    float packBoost = (plowState >= 2.5 && plowState < 3.5) ? 0.58 : 0.22;
    float crownZone = smoothstep(0.22, 0.02, abs(UV.x - 0.5)) * smoothstep(0.08, 0.20, edgeDist);
    float frostWisp = smoothstep(0.40, 0.88, fbmLow * 0.55 + fbmFine * 0.45);
    float frostMask = crownZone * frostWisp * aboveSnow * packBoost;
    col = lerp(col, float3(0.82, 0.88, 0.96), frostMask);
    rough = lerp(rough, 0.56, frostMask);

    if (plowState >= 3.5)
    {{
        float icePatch = smoothstep(0.48, 0.78, fbmLow) * smoothstep(0.06, 0.22, edgeDist) * aboveSnow;
        rough = lerp(rough, 0.07, icePatch * 0.88);
        col *= lerp(1.0, 0.74, icePatch * 0.5);
    }}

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
    must_connect_expr(nw_p, "", road_hlsl, "NonWinP")
    must_connect_expr(storm_p, "", road_hlsl, "StormP")

    out_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -220)
    out_c.set_editor_property("r", True); out_c.set_editor_property("g", True)
    out_c.set_editor_property("b", True); out_c.set_editor_property("a", False)
    must_connect_expr(road_hlsl, "", out_c, ""); must_connect_prop(out_c, "", unreal.MaterialProperty.MP_BASE_COLOR)

    out_r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -60)
    out_r.set_editor_property("r", False); out_r.set_editor_property("g", False)
    out_r.set_editor_property("b", False); out_r.set_editor_property("a", True)
    must_connect_expr(road_hlsl, "", out_r, ""); must_connect_prop(out_r, "", unreal.MaterialProperty.MP_ROUGHNESS)

    n_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 260)
    n_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    n_hlsl.set_editor_property("inputs", make_custom_inputs(["N", "UV", "WP", "CP", "T", "SnowP", "StormP"]))
    n_hlsl.set_editor_property("code", f"""
float wetness = saturate(SnowP.z);
float rippleRate = saturate(StormP.y);
float distM = length(CP - WP) * 0.01;
float rutMask = saturate(1.0 - min(abs(UV.x - 0.30), abs(UV.x - 0.70)) * 7.2);
float gutterMask = saturate(max(smoothstep(0.14, 0.02, UV.x), smoothstep(0.86, 0.98, UV.x)));
float puddleN = 0.5 + 0.5 * sin(WP.x * 0.0045 + sin(WP.y * 0.0052) * 2.1) * cos(WP.y * 0.0038 - WP.x * 0.0029);
float puddleMask = smoothstep(0.54, 0.78, puddleN + rutMask * 0.24 + gutterMask * 0.20) * wetness;

// Phase 0: 3-octave staggered world-space expanding raindrop ripples strictly during active rain!
float3 puddleTarget = float3(0.0, 0.0, 1.0);
if (rippleRate > 0.05 && puddleMask > 0.02 && distM < 45.0)
{{
    float fadeD = saturate((45.0 - distM) / 28.0) * rippleRate;
    float2 accN = float2(0.0, 0.0);
    for (int oct = 0; oct < 3; ++oct)
    {{
        float scale = (oct == 0) ? 38.0 : ((oct == 1) ? 27.0 : 52.0);
        float2 offset = float2(oct * 17.3, oct * 29.1);
        float2 pGrid = WP.xy / scale + offset;
        float2 cell = floor(pGrid);
        float2 f = frac(pGrid) - 0.5;
        float rnd = frac(sin(dot(cell, float2(127.1 + oct * 31.7, 311.7 + oct * 19.3))) * 43758.5453);
        float2 jitter = (float2(rnd, frac(rnd * 17.13)) - 0.5) * 0.34;
        float2 rel = f - jitter;
        float phase = frac(T * (1.25 + oct * 0.38) + rnd);
        float d = length(rel);
        float front = phase * 0.44;
        float env = exp(-abs(d - front) * 24.0) * (1.0 - phase) * step(d, 0.48);
        float ring = sin((d - front) * 58.0) * env;
        float2 rDir = rel / max(d, 0.001);
        accN += rDir * ring * (0.22 - oct * 0.03);
    }}
    puddleTarget = normalize(float3(accN.x * fadeD, accN.y * fadeD, 1.0));
}}
float3 outN = normalize(lerp(N, puddleTarget, puddleMask * 0.94));

float aboveSnow = smoothstep(-1500.0, 8800.0, WP.z - SnowP.x) * saturate(SnowP.y);
if (aboveSnow > 0.01)
{{
    float edgeDist = min(UV.x, 1.0 - UV.x);
    float2 wpM = WP.xy * 0.01;
{SASTRUGI_NORMAL_HLSL}
    float snowMask = smoothstep(0.12, 0.01, edgeDist) * aboveSnow;
    float3 sN = normalize(float3(-gS1.x * 0.48 - gS2.x * 0.20, -gS1.y * 0.48 - gS2.y * 0.20, 1.0));
    outN = normalize(lerp(outN, sN, snowMask));
}}
return outN;
""")
    must_connect_expr(s_n, "", n_hlsl, "N")
    must_connect_expr(tc, "", n_hlsl, "UV")
    must_connect_expr(wpos, "", n_hlsl, "WP")
    must_connect_expr(cpos, "", n_hlsl, "CP")
    must_connect_expr(time_n, "", n_hlsl, "T")
    must_connect_expr(snow_p, "", n_hlsl, "SnowP")
    must_connect_expr(storm_p, "", n_hlsl, "StormP")
    must_connect_prop(n_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[NonWinterP0] Upgraded {path} with 3-octave rain ripples, tar-snakes & dew sheen (SnowDeformTex intact)")


def rebuild_terrain_nonwinter_phase0(mpc):
    path = f"{DEST_MAT}/M_SwissTerrainDetail"
    mat = unreal.load_asset(path)
    if not mat:
        raise RuntimeError(f"Missing {path}")
    crystal_tex = unreal.load_asset(f"{DEST_TEX}/T_SnowMicroCrystalNormal")
    if not crystal_tex:
        raise RuntimeError(f"Missing {DEST_TEX}/T_SnowMicroCrystalNormal")

    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("tangent_space_normal", True)

    fn_sample = unreal.load_asset("/CesiumForUnreal/Materials/MaterialFunctions/MF_CesiumSampleRasterOverlay")
    fb_grass = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    rock_d = unreal.load_asset("/Game/AlpenRide/Textures/rock_face_03/T_Diff")
    rock_n = unreal.load_asset("/Game/AlpenRide/Textures/rock_face_03/T_Normal")
    grass_d = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    grass_n = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")
    soil_d = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Diff")
    soil_n = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Normal")
    aerial_d = unreal.load_asset("/Game/AlpenRide/Textures/aerial_grass_rock/T_Diff")
    aerial_n = unreal.load_asset("/Game/AlpenRide/Textures/aerial_grass_rock/T_Normal")

    ov0_call = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMaterialFunctionCall, -960, -680)
    ov0_call.set_material_function(fn_sample)
    ov0_tex = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureObjectParameter, -1380, -820)
    ov0_tex.set_editor_property("parameter_name", "Overlay0_Texture")
    if fb_grass: ov0_tex.texture = fb_grass
    ov0_ts = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -1380, -660)
    ov0_ts.set_editor_property("parameter_name", "Overlay0_TranslationScale")
    ov0_ts.set_editor_property("default_value", unreal.LinearColor(0.0, 0.0, 1.0, 1.0))
    ov0_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -1380, -500)
    ov0_uv.set_editor_property("parameter_name", "Overlay0_TextureCoordinateIndex")
    ov0_uv.set_editor_property("default_value", 0.0)
    must_connect_expr(ov0_tex, "", ov0_call, "Texture")
    must_connect_expr(ov0_ts, "RGBA", ov0_call, "TranslationAndScale")
    must_connect_expr(ov0_uv, "", ov0_call, "TextureCoordinateIndex")

    ov1_call = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMaterialFunctionCall, -960, -360)
    ov1_call.set_material_function(fn_sample)
    ov1_tex = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureObjectParameter, -1380, -340)
    ov1_tex.set_editor_property("parameter_name", "Overlay1_Texture")
    if fb_grass: ov1_tex.texture = fb_grass
    ov1_ts = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -1380, -180)
    ov1_ts.set_editor_property("parameter_name", "Overlay1_TranslationScale")
    ov1_ts.set_editor_property("default_value", unreal.LinearColor(0.0, 0.0, 0.0, 0.0))
    ov1_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -1380, -20)
    ov1_uv.set_editor_property("parameter_name", "Overlay1_TextureCoordinateIndex")
    ov1_uv.set_editor_property("default_value", 1.0)
    must_connect_expr(ov1_tex, "", ov1_call, "Texture")
    must_connect_expr(ov1_ts, "RGBA", ov1_call, "TranslationAndScale")
    must_connect_expr(ov1_uv, "", ov1_call, "TextureCoordinateIndex")

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1420, 40)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1420, 180)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -1420, 320)

    uv_gen = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1080, 100)
    uv_gen.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_gen.set_editor_property("inputs", make_custom_inputs(["WP", "WN"]))
    uv_gen.set_editor_property("code", """
float2 cell = floor(WP.xy / 3800.0);
float2 rndOff = float2(
    frac(sin(dot(cell, float2(127.1, 311.7))) * 43758.5453),
    frac(sin(dot(cell + 17.3, float2(269.5, 183.3))) * 43758.5453)
) * 0.37;
float3 an = abs(WN);
float2 rockUV = ((an.x > an.y) ? float2(WP.y, WP.z) : float2(WP.x, WP.z)) * 0.00125 + rndOff * 0.15;
float2 gRot = float2(WP.x * 0.9563 - WP.y * 0.2924, WP.x * 0.2924 + WP.y * 0.9563);
float2 grassUV = gRot * 0.0024 + rndOff;
return float4(rockUV.x, rockUV.y, grassUV.x, grassUV.y);
""")
    must_connect_expr(wpos, "", uv_gen, "WP")
    must_connect_expr(wnor, "", uv_gen, "WN")

    uv_gen2 = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1080, 300)
    uv_gen2.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_gen2.set_editor_property("inputs", make_custom_inputs(["WP"]))
    uv_gen2.set_editor_property("code", """
float2 cell = floor(WP.xy / 5200.0);
float2 rndOff = float2(
    frac(sin(dot(cell, float2(91.7, 241.3))) * 43758.5453),
    frac(sin(dot(cell + 11.1, float2(183.3, 419.2))) * 43758.5453)
) * 0.41;
float2 sRot = float2(WP.x * 0.891 - WP.y * 0.454, WP.x * 0.454 + WP.y * 0.891);
float2 mRot = float2(WP.x * 0.985 + WP.y * 0.174, -WP.x * 0.174 + WP.y * 0.985);
return float4(sRot.x * 0.0019 + rndOff.x, sRot.y * 0.0019 + rndOff.y, mRot.x * 0.00058 + rndOff.x * 0.5, mRot.y * 0.00058 + rndOff.y * 0.5);
""")
    must_connect_expr(wpos, "", uv_gen2, "WP")

    def mask_pair(src, r, g, b, a, x, y):
        m = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, x, y)
        m.set_editor_property("r", r); m.set_editor_property("g", g)
        m.set_editor_property("b", b); m.set_editor_property("a", a)
        must_connect_expr(src, "", m, "")
        return m

    rock_uv  = mask_pair(uv_gen,  True,  True,  False, False, -820, 40)
    grass_uv = mask_pair(uv_gen,  False, False, True,  True,  -820, 160)
    soil_uv  = mask_pair(uv_gen2, True,  True,  False, False, -820, 280)
    macro_uv = mask_pair(uv_gen2, False, False, True,  True,  -820, 400)

    crys_uv1 = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -820, 560)
    crys_uv1.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    crys_uv1.set_editor_property("inputs", make_custom_inputs(["WP"]))
    crys_uv1.set_editor_property("code", "return WP.xy / 38.0;")
    must_connect_expr(wpos, "", crys_uv1, "WP")

    crys_uv2 = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -820, 700)
    crys_uv2.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    crys_uv2.set_editor_property("inputs", make_custom_inputs(["WP"]))
    crys_uv2.set_editor_property("code", "return float2(WP.x * 0.78 - WP.y * 0.62, WP.x * 0.62 + WP.y * 0.78) / 96.0;")
    must_connect_expr(wpos, "", crys_uv2, "WP")

    def samp(tex, uv, x, y, is_nor=False):
        s = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, x, y)
        s.texture = tex
        if is_nor:
            s.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
        must_connect_expr(uv, "", s, "UVs")
        return s

    s_rd = samp(rock_d, rock_uv, -520, -340)
    s_gd = samp(grass_d, grass_uv, -520, -160)
    s_sd = samp(soil_d, soil_uv, -520, 20)
    s_ad = samp(aerial_d, macro_uv, -520, 200)
    s_rn = samp(rock_n, rock_uv, -520, 420, True)
    s_gn = samp(grass_n, grass_uv, -520, 600, True)
    s_sn = samp(soil_n, soil_uv, -520, 780, True)
    s_an = samp(aerial_n, macro_uv, -520, 960, True)
    s_c1 = samp(crystal_tex, crys_uv1, -520, -900, True)
    s_c2 = samp(crystal_tex, crys_uv2, -520, -1080, True)

    snow_param = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -560, -700)
    snow_param.set_editor_property("collection", mpc); snow_param.set_editor_property("parameter_name", "SnowParams")
    winter_param = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -560, -560)
    winter_param.set_editor_property("collection", mpc); winter_param.set_editor_property("parameter_name", "WinterParams")
    sun_param = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -560, -420)
    sun_param.set_editor_property("collection", mpc); sun_param.set_editor_property("parameter_name", "WinterSunDir")
    nw_param = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -560, -280)
    nw_param.set_editor_property("collection", mpc); nw_param.set_editor_property("parameter_name", "NonWinterParams")

    albedo_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -180)
    albedo_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    albedo_hlsl.set_editor_property("description", "SwissTerrainPhase0FourSeasonAndOpticalSnow")
    albedo_hlsl.set_editor_property("inputs", make_custom_inputs([
        "WP", "CP", "WN", "OrthoCol", "LandcoverCol", "RockCol", "GrassCol", "SoilCol", "MacroCol",
        "SnowParams", "WinterParams", "WinterSunDir", "CrystalN1", "CrystalN2", "NonWinP"
    ]))
    albedo_hlsl.set_editor_property("code", f"""
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);
float springBlossom = saturate(NonWinP.x);
float autumnGold    = saturate(NonWinP.y);
float dewMorning    = saturate(NonWinP.z);

float n1 = frac(sin(dot(floor(WP.xy / 320.0), float2(127.1, 311.7))) * 43758.5453);
float nMacro = sin(WP.x * 0.00018) * cos(WP.y * 0.00021) + 0.5 * sin((WP.x + WP.y) * 0.00045);
float nMeadow = 0.5 + 0.5 * sin(WP.x * 0.0009 + sin(WP.y * 0.0007) * 2.2) * cos(WP.y * 0.0008);
float strata = 0.86 + 0.28 * sin(WP.z * 0.016 + sin(WP.x * 0.0035) * 2.4);

float3 rawOrtho = pow(max(OrthoCol.rgb, 0.001), 1.06) * 1.04;
float orthoLum = dot(rawOrtho, float3(0.299, 0.587, 0.114));
float maxC = max(rawOrtho.r, max(rawOrtho.g, rawOrtho.b));
float minC = min(rawOrtho.r, min(rawOrtho.g, rawOrtho.b));
float chroma = maxC - minC;

float edgeBreakup = (frac(sin(dot(floor(WP.xy / 350.0), float2(91.7, 241.3))) * 43758.5453) - 0.5) * 0.22;
float hasGis = smoothstep(0.45, 0.65, LandcoverCol.a);
float gisForest    = smoothstep(0.18, 0.82, saturate(LandcoverCol.r + edgeBreakup)) * hasGis;
float gisUrbanRoad = saturate(LandcoverCol.g) * hasGis;
float gisRockScree = smoothstep(0.70, 0.92, LandcoverCol.b + edgeBreakup * 0.5) * hasGis;
float gisWater     = smoothstep(0.28, 0.44, LandcoverCol.b) * smoothstep(0.74, 0.58, LandcoverCol.b) * hasGis;
float gisWaterEdge = smoothstep(0.06, 0.28, LandcoverCol.b) * smoothstep(0.68, 0.40, LandcoverCol.b) * hasGis;
float gisOpenField = hasGis * saturate(1.0 - max(gisForest, max(gisUrbanRoad, max(gisRockScree, gisWater))));

float notGrey = smoothstep(0.012, 0.045, chroma);
float notBlueWater = smoothstep(-0.01, 0.035, rawOrtho.g - rawOrtho.b);
float notRedRoof = smoothstep(0.25, 0.07, rawOrtho.r - rawOrtho.g);
float notBrightSnow = smoothstep(0.76, 0.52, orthoLum);
float gentleLand = smoothstep(0.36, 0.08, slope);
float heurGreen = smoothstep(-0.015, 0.040, rawOrtho.g - rawOrtho.r * 0.96) * notBlueWater;
float heurDormant = notGrey * notBlueWater * notRedRoof * notBrightSnow * gentleLand *
                    smoothstep(0.010, 0.055, (rawOrtho.r + rawOrtho.g) * 0.5 - rawOrtho.b) *
                    smoothstep(0.05, 0.14, orthoLum);
float heurBeech = smoothstep(0.32, 0.11, orthoLum) * smoothstep(0.02, 0.06, orthoLum) *
                  notBlueWater * notRedRoof * smoothstep(0.46, 0.06, slope) *
                  smoothstep(-0.04, 0.06, rawOrtho.r - rawOrtho.b + 0.03);
float heurForest = saturate(max(heurGreen * smoothstep(0.28, 0.09, orthoLum), heurBeech * 0.90));

float forestMask = lerp(heurForest, gisForest * notBrightSnow, hasGis);
float urbanMask  = lerp(0.0, gisUrbanRoad, hasGis);
float openFieldMask = lerp(saturate(max(heurGreen, heurDormant)) * (1.0 - heurForest), gisOpenField * notRedRoof * notBrightSnow * gentleLand, hasGis);

// Seasonal meadow & forest targets (Summer baseline -> Spring Blossom lime/dandelion -> Golden Larch Autumn russet/amber!)
float dryTan = smoothstep(-0.02, 0.09, rawOrtho.r - rawOrtho.g * 0.96) * notRedRoof * notBrightSnow;
float3 summerMeadowTarget = lerp(float3(0.145, 0.245, 0.082), float3(0.195, 0.270, 0.096), nMeadow);
float dandelionPatch = smoothstep(0.60, 0.86, 0.5 + 0.5 * sin(WP.x * 0.0022 + cos(WP.y * 0.0026) * 1.9) * cos(WP.y * 0.0019));
float3 springMeadowTarget = lerp(float3(0.175, 0.305, 0.072), float3(0.360, 0.340, 0.068), dandelionPatch * 0.42);
float3 autumnMeadowTarget = lerp(float3(0.245, 0.195, 0.075), float3(0.310, 0.175, 0.062), nMeadow);
float3 activeMeadowTarget = lerp(summerMeadowTarget, springMeadowTarget, springBlossom);
activeMeadowTarget = lerp(activeMeadowTarget, autumnMeadowTarget, autumnGold);

float3 relitMeadow = activeMeadowTarget * clamp(orthoLum * 2.55, 0.28, 1.55);
float3 fieldBias = lerp(float3(0.88, 1.06, 0.80), float3(0.95, 1.14, 0.74), springBlossom);
fieldBias = lerp(fieldBias, float3(1.22, 0.94, 0.60), autumnGold);
float3 gradedField = lerp(rawOrtho * fieldBias, relitMeadow, 0.36 + dryTan * 0.32 + (springBlossom + autumnGold) * 0.18);

float canopyDome = 0.5 + 0.5 * sin(WP.x * 0.0042 + sin(WP.y * 0.0038) * 2.1) * cos(WP.y * 0.0036);
float autumnPatch = 0.5 + 0.5 * sin(WP.x * 0.0016 - WP.y * 0.0013 + sin(WP.y * 0.0024) * 2.3);
float3 summerWood = lerp(float3(0.055, 0.118, 0.042), float3(0.115, 0.198, 0.068), canopyDome);
float3 springWood = lerp(float3(0.078, 0.165, 0.048), float3(0.168, 0.260, 0.078), canopyDome);
float3 autumnWoodA = lerp(float3(0.29, 0.15, 0.032), float3(0.38, 0.22, 0.040), canopyDome); // fiery gold/copper
float3 autumnWoodB = lerp(float3(0.06, 0.11, 0.042), float3(0.24, 0.072, 0.032), canopyDome); // conifer dark + crimson beech
float3 autumnWood = lerp(autumnWoodB, autumnWoodA, smoothstep(0.25, 0.78, autumnPatch));
float3 woodlandBase = lerp(summerWood, springWood, springBlossom);
woodlandBase = lerp(woodlandBase, autumnWood, autumnGold);
float3 woodlandTint = woodlandBase * clamp(orthoLum * 2.4, 0.30, 1.45);
float3 forestCol = lerp(rawOrtho * lerp(float3(0.72, 1.02, 0.68), float3(1.28, 0.88, 0.48), autumnGold), woodlandTint, 0.54 + autumnGold * 0.20);

float3 ortho = rawOrtho;
ortho = lerp(ortho, gradedField, openFieldMask * (1.0 - urbanMask) * 0.85);
ortho = lerp(ortho, forestCol, forestMask * (1.0 - urbanMask) * 0.88);
ortho = lerp(ortho, float3(0.05, 0.16, 0.22), gisWater * 0.55);
float wetShore = gisWaterEdge * (1.0 - gisWater) * gentleLand;
ortho = lerp(ortho, ortho * float3(0.62, 0.60, 0.55), wetShore * 0.65);

float macroFade = saturate((620.0 - distM) / 400.0);
float nearFade = saturate((155.0 - distM) / 110.0);
float vegMask = saturate(max(openFieldMask, forestMask)) * (1.0 - urbanMask) * (1.0 - gisRockScree) * (1.0 - wetShore);
float3 grassTex = pow(max(GrassCol, 0.001), 1.06);
float3 soilTex = pow(max(SoilCol, 0.001), 1.10);
float3 nearTex = lerp(soilTex, grassTex, vegMask);
float3 macroTex = pow(max(MacroCol, 0.001), 1.06);
float nearDet = clamp(dot(nearTex, float3(0.29, 0.57, 0.14)) * 2.30, 0.58, 1.48);
float macroDet = clamp(dot(macroTex, float3(0.29, 0.57, 0.14)) * 2.15, 0.66, 1.42);
float3 detailed = ortho * lerp(1.0, macroDet, macroFade * 0.52 * (1.0 - urbanMask * 0.72))
                        * lerp(1.0, nearDet, nearFade * 0.66 * (1.0 - urbanMask * 0.80));
float3 sageTurfTint = lerp(float3(0.30, 0.50, 0.19), float3(0.40, 0.59, 0.23), nMeadow);
sageTurfTint = lerp(sageTurfTint, float3(0.39, 0.64, 0.17), springBlossom * 0.75);
sageTurfTint = lerp(sageTurfTint, float3(0.56, 0.39, 0.16), autumnGold * 0.80);
float3 richNear = lerp(soilTex * float3(0.50, 0.49, 0.46), grassTex * sageTurfTint, vegMask);
detailed = lerp(detailed, lerp(detailed, richNear, 0.48), nearFade * (1.0 - urbanMask * 0.92));

float cliffFade = saturate((8000.0 - distM) / 3500.0);
float cliffMask = saturate(max(smoothstep(0.12, 0.28, slope + (n1 - 0.5) * 0.04), gisRockScree * 0.88)) * cliffFade;
float3 orthoTint = lerp(float3(0.52, 0.53, 0.52), rawOrtho / max(orthoLum, 0.15), 0.26);
float3 alpineCliff = pow(max(RockCol, 0.001), 1.08) * strata * orthoTint * 0.94;
float mossCrevice = smoothstep(0.28, 0.72, GrassCol.g - GrassCol.r * 0.60) * smoothstep(0.38, 0.12, slope) * (1.0 - gisRockScree);
alpineCliff = lerp(alpineCliff, grassTex * lerp(float3(0.32, 0.48, 0.22), float3(0.46, 0.34, 0.16), autumnGold), mossCrevice * 0.52);

float3 finalCol = lerp(detailed, alpineCliff, cliffMask);
float baseRough = lerp(0.90, 0.74, clamp(nearDet * 0.5, 0.0, 1.0) * nearFade);
baseRough = lerp(baseRough, 0.46, dewMorning * vegMask * 0.55);
baseRough = lerp(baseRough, 0.34, wetShore * 0.75);
float finalRough = lerp(baseRough, 0.78, cliffMask);

// Preserved Phase 2: Optical Snowpack BRDF + Solar Aspect Melt + Dual-Scale Normal-Map Microfacet Glints + Alpenglow!
float snowLineZ = SnowParams.x;
float snowAmount = saturate(SnowParams.y);
float wetness = saturate(SnowParams.z);
float snowDepthM = max(0.0, WinterParams.x);
float slushWet = saturate(WinterParams.y);
float snowAge = saturate(WinterParams.z);

float3 sunDir = normalize(WinterSunDir.xyz + float3(0.0, 0.0, 0.001));
float daylight = saturate(WinterSunDir.w);
float sunXYLen = length(sunDir.xy);
float2 sunDir2D = (sunXYLen > 0.01) ? (sunDir.xy / sunXYLen) : float2(0.0, -1.0);
float slopeXYLen = length(WN.xy);
float2 slopeDir2D = (slopeXYLen > 0.01) ? (WN.xy / slopeXYLen) : float2(0.0, 1.0);
float sunAspect = dot(slopeDir2D, sunDir2D) * smoothstep(0.04, 0.28, slopeXYLen);
float meltStrength = saturate(0.25 + slushWet * 0.45 + (1.0 - saturate(snowDepthM / 1.4)) * 0.50);
float aspectBiasCm = sunAspect * (6500.0 * meltStrength);

float altSnow = smoothstep(-2500.0, 9500.0, (WP.z - snowLineZ) + nMacro * 5500.0 - aspectBiasCm);
if (altSnow * snowAmount > 0.005)
{{
    float2 wpM = WP.xy * 0.01;
{VALUE_FBM_HLSL}
    float driftNoise = fbmLow * 0.68 + fbmFine * 0.32;
    float depthRetention = lerp(0.84, 1.08, saturate(snowDepthM / 1.1));
    float slopeSnow = smoothstep(0.45 * depthRetention, 0.11, slope + (driftNoise - 0.5) * 0.12 + nMacro * 0.05 + max(0.0, sunAspect) * 0.09 * meltStrength);
    float treeWell = lerp(1.0, 0.58 + fbmFine * 0.34, forestMask * 0.76);
    float windScour = smoothstep(0.06, 0.28, driftNoise + (1.0 - slope) * 0.26);
    float snowMask = saturate(altSnow * slopeSnow * snowAmount * lerp(0.76, 1.0, windScour) * lerp(1.0, treeWell, 0.85));

    float3 V = normalize(CP - WP);
    float3 H = normalize(V + sunDir);
    float rimSheen = pow(1.0 - saturate(dot(WN, V)), 3.2) * 0.09;
    float depthAO = smoothstep(0.18, 0.84, driftNoise);
    float northCool = saturate(-sunAspect * 0.85);
    float alpenglow = smoothstep(0.36, 0.04, sunDir.z) * daylight * saturate(sunAspect * 0.6 + 0.4);
    float3 hollowCol = lerp(float3(0.74, 0.84, 0.96), float3(0.65, 0.77, 0.95), northCool * 0.60);
    float3 crestCol  = lerp(float3(0.95, 0.97, 1.00), float3(0.88, 0.89, 0.90), snowAge * 0.55);
    crestCol = lerp(crestCol, float3(1.00, 0.88, 0.82), alpenglow * 0.38);
    float3 snowCol = lerp(hollowCol, crestCol, depthAO) + float3(0.05, 0.07, 0.10) * rimSheen;

    float3 mN1 = normalize(CrystalN1.rgb * 2.0 - 1.0);
    float3 mN2 = normalize(CrystalN2.rgb * 2.0 - 1.0);
    float glint1 = pow(saturate(dot(normalize(WN + mN1 * 0.85), H)), 56.0);
    float glint2 = pow(saturate(dot(normalize(WN + mN2 * 0.75), H)), 64.0);
    float glintFade = saturate((90.0 - distM) / 70.0) * daylight * lerp(1.0, 0.35, snowAge * 0.85 + slushWet * 0.30);
    float glint = saturate((glint1 * 0.65 + glint2 * 0.55) * glintFade);

    snowCol += lerp(float3(0.58, 0.68, 0.86), float3(0.95, 0.84, 0.74), alpenglow) * (glint * 0.95);
    finalCol = lerp(finalCol, snowCol, snowMask);
    float snowRough = lerp(0.68, 0.44, depthAO * 0.45 + slope * 0.30 + snowAge * 0.25);
    snowRough = lerp(snowRough, 0.08, glint * 0.8);
    finalRough = lerp(finalRough, snowRough, snowMask);
    finalCol *= lerp(1.0, 0.68, wetness * (1.0 - snowMask));
    finalRough = lerp(finalRough, 0.24, wetness * (1.0 - snowMask));
}}
else
{{
    finalCol *= lerp(1.0, 0.68, wetness);
    finalRough = lerp(finalRough, 0.24, wetness);
}}

return float4(finalCol, finalRough);
""")
    must_connect_expr(wpos, "", albedo_hlsl, "WP")
    must_connect_expr(cpos, "", albedo_hlsl, "CP")
    must_connect_expr(wnor, "", albedo_hlsl, "WN")
    must_connect_expr(ov0_call, "", albedo_hlsl, "OrthoCol")
    must_connect_expr(ov1_call, "", albedo_hlsl, "LandcoverCol")
    must_connect_expr(s_rd, "", albedo_hlsl, "RockCol")
    must_connect_expr(s_gd, "", albedo_hlsl, "GrassCol")
    must_connect_expr(s_sd, "", albedo_hlsl, "SoilCol")
    must_connect_expr(s_ad, "", albedo_hlsl, "MacroCol")
    must_connect_expr(snow_param, "", albedo_hlsl, "SnowParams")
    must_connect_expr(winter_param, "", albedo_hlsl, "WinterParams")
    must_connect_expr(sun_param, "", albedo_hlsl, "WinterSunDir")
    must_connect_expr(s_c1, "", albedo_hlsl, "CrystalN1")
    must_connect_expr(s_c2, "", albedo_hlsl, "CrystalN2")
    must_connect_expr(nw_param, "", albedo_hlsl, "NonWinP")

    col_rgb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 160, -240)
    col_rgb.set_editor_property("r", True); col_rgb.set_editor_property("g", True)
    col_rgb.set_editor_property("b", True); col_rgb.set_editor_property("a", False)
    must_connect_expr(albedo_hlsl, "", col_rgb, ""); must_connect_prop(col_rgb, "", unreal.MaterialProperty.MP_BASE_COLOR)

    rough_a = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 160, -60)
    rough_a.set_editor_property("r", False); rough_a.set_editor_property("g", False)
    rough_a.set_editor_property("b", False); rough_a.set_editor_property("a", True)
    must_connect_expr(albedo_hlsl, "", rough_a, ""); must_connect_prop(rough_a, "", unreal.MaterialProperty.MP_ROUGHNESS)

    nor_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 560)
    nor_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    nor_hlsl.set_editor_property("inputs", make_custom_inputs([
        "WP", "CP", "WN", "RockNor", "GrassNor", "SoilNor", "MacroNor",
        "SnowParams", "WinterParams", "WinterSunDir"
    ]))
    nor_hlsl.set_editor_property("code", f"""
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);
float cliffFade = saturate((8000.0 - distM) / 3500.0);
float cliffMask = smoothstep(0.12, 0.28, slope) * cliffFade;
float nearFade = saturate((190.0 - distM) / 135.0);
float macroFade = saturate((2400.0 - distM) / 1500.0);

float3 bw = pow(abs(WN), 4.0);
bw /= max(bw.x + bw.y + bw.z, 0.0001);
float sx = (WN.x >= 0.0) ? 1.0 : -1.0;
float sy = (WN.y >= 0.0) ? 1.0 : -1.0;
float3 nX = float3(0.0, RockNor.x * sx, RockNor.y);
float3 nY = float3(RockNor.x * sy, 0.0, RockNor.y);
float3 nZ = float3(RockNor.x, RockNor.y, 0.0);
float rockAmp = lerp(0.55, 1.65, saturate((900.0 - distM) / 650.0));
float3 rockWS = normalize(WN + (nX * bw.x + nY * bw.y + nZ * bw.z) * rockAmp);

float2 groundN = (GrassNor.xy * 0.72 + SoilNor.xy * 0.28) * (1.28 * nearFade) + MacroNor.xy * (0.85 * macroFade);
float3 groundWS = normalize(WN + float3(groundN.x, groundN.y, 0.0));

float snowDepthM = max(0.0, WinterParams.x);
float slushWet = saturate(WinterParams.y);
float2 sunXY = WinterSunDir.xy;
float sunXYLen = length(sunXY);
float2 sunDir2D = (sunXYLen > 0.01) ? (sunXY / sunXYLen) : float2(0.0, -1.0);
float slopeXYLen = length(WN.xy);
float2 slopeDir2D = (slopeXYLen > 0.01) ? (WN.xy / slopeXYLen) : float2(0.0, 1.0);
float sunAspect = dot(slopeDir2D, sunDir2D) * smoothstep(0.04, 0.28, slopeXYLen);
float meltStrength = saturate(0.25 + slushWet * 0.45 + (1.0 - saturate(snowDepthM / 1.4)) * 0.50);
float aspectBiasCm = sunAspect * (6500.0 * meltStrength);

float altSnow = smoothstep(-2500.0, 9500.0, WP.z - SnowParams.x - aspectBiasCm);
float sSnow = saturate(altSnow * smoothstep(0.45, 0.11, slope) * saturate(SnowParams.y));
if (sSnow > 0.01)
{{
    float2 wpM = WP.xy * 0.01;
{SASTRUGI_NORMAL_HLSL}
    float snowFade = saturate((450.0 - distM) / 360.0);
    float crustFade = saturate((65.0 - distM) / 50.0);
    float2 sGrad = gS1 * (0.58 * snowFade) + gS2 * (0.14 * snowFade) + gS3 * (0.045 * crustFade);
    float3 snowWS = normalize(WN + float3(-sGrad.x, -sGrad.y, 0.0) * 1.15);
    groundWS = normalize(lerp(groundWS, snowWS, sSnow * 0.92));
}}
return normalize(lerp(groundWS, rockWS, cliffMask));
""")
    must_connect_expr(wpos, "", nor_hlsl, "WP")
    must_connect_expr(cpos, "", nor_hlsl, "CP")
    must_connect_expr(wnor, "", nor_hlsl, "WN")
    must_connect_expr(s_rn, "", nor_hlsl, "RockNor")
    must_connect_expr(s_gn, "", nor_hlsl, "GrassNor")
    must_connect_expr(s_sn, "", nor_hlsl, "SoilNor")
    must_connect_expr(s_an, "", nor_hlsl, "MacroNor")
    must_connect_expr(snow_param, "", nor_hlsl, "SnowParams")
    must_connect_expr(winter_param, "", nor_hlsl, "WinterParams")
    must_connect_expr(sun_param, "", nor_hlsl, "WinterSunDir")
    must_connect_prop(nor_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[NonWinterP0] Rebuilt M_SwissTerrainDetail with Spring Blossom, Golden Autumn, Morning Dew & optical snow intact: {path}")


def build_lightning_material(mpc):
    path = f"{DEST_MAT}/M_AlpineLightning"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset("M_AlpineLightning", DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_ADDITIVE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    mat.set_editor_property("two_sided", True)

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -640, -100)
    storm_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -640, 120)
    storm_p.set_editor_property("collection", mpc); storm_p.set_editor_property("parameter_name", "StormFXParams")

    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -20)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    hlsl.set_editor_property("inputs", make_custom_inputs(["UV", "StormP"]))
    hlsl.set_editor_property("code", """
float core = exp(-pow(abs(UV.x - 0.5) * 6.5, 2.0));
float halo = exp(-pow(abs(UV.x - 0.5) * 2.3, 2.0)) * 0.45;
float tipFade = smoothstep(1.0, 0.88, UV.y);
float intensity = saturate(StormP.x) * 145.0;
float3 col = lerp(float3(0.62, 0.78, 1.0), float3(1.0, 0.99, 1.0), core) * (core + halo) * tipFade * intensity;
return col;
""")
    must_connect_expr(tc, "", hlsl, "UV")
    must_connect_expr(storm_p, "", hlsl, "StormP")
    must_connect_prop(hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[NonWinterP0] Built emissive lightning material: {path}")
    return mat


def build_rainbow_material(mpc):
    path = f"{DEST_MAT}/M_AlpineRainbow"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset("M_AlpineRainbow", DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_ADDITIVE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    mat.set_editor_property("two_sided", True)

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -640, -100)
    nw_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -640, 120)
    nw_p.set_editor_property("collection", mpc); nw_p.set_editor_property("parameter_name", "NonWinterParams")

    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -20)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    hlsl.set_editor_property("inputs", make_custom_inputs(["UV", "NonWinP"]))
    hlsl.set_editor_property("code", """
// UE5 OBJ import flips V (1 - v), so UV.y = 1 is inner 37.5 deg and UV.y = 0 is outer 55.5 deg:
//   Primary bow (inner):    40.0 deg (violet) -> 42.6 deg (red)
//   Secondary bow (outer):  50.2 deg (red)    -> 53.4 deg (violet)
float strength = saturate(NonWinP.w);
if (strength < 0.01) return float3(0.0, 0.0, 0.0);

float deg = 55.5 - UV.y * 18.0;
// Soft fade near left/right horizon feet so arch dissolves naturally into valley mist
float footFade = smoothstep(0.03, 0.18, UV.x) * smoothstep(0.97, 0.82, UV.x);

// Primary spectral bow (40.0 .. 42.6 deg, violet inside -> red outside)
float pT = saturate((deg - 40.0) / 2.6);
float pEnv = pow(sin(pT * 3.14159265), 1.25) * step(40.0, deg) * step(deg, 42.6);
float3 pCol = float3(
    smoothstep(0.45, 0.88, pT) + smoothstep(0.18, 0.0, pT) * 0.42,
    sin(saturate((pT - 0.12) / 0.78) * 3.14159265),
    smoothstep(0.50, 0.08, pT)
);

// Subtle supernumerary bright sky inside primary bow (38.5 .. 40.0 deg)
float superGlow = exp(-pow((deg - 39.2) * 1.9, 2.0)) * 0.06;

// Secondary reversed spectral bow (50.2 .. 53.4 deg, red inside -> violet outside)
float sT = saturate((deg - 50.2) / 3.2);
float sEnv = pow(sin(sT * 3.14159265), 1.35) * step(50.2, deg) * step(deg, 53.4) * 0.28;
float sRev = 1.0 - sT;
float3 sCol = float3(
    smoothstep(0.45, 0.88, sRev) + smoothstep(0.18, 0.0, sRev) * 0.42,
    sin(saturate((sRev - 0.12) / 0.78) * 3.14159265),
    smoothstep(0.50, 0.08, sRev)
);

float3 col = (pCol * pEnv * 0.92 + float3(0.45, 0.65, 0.90) * superGlow + sCol * sEnv) * footFade * strength * 0.44;
return col;
""")
    must_connect_expr(tc, "", hlsl, "UV")
    must_connect_expr(nw_p, "", hlsl, "NonWinP")
    must_connect_prop(hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[NonWinterP0] Built physically oriented dual rainbow material: {path}")
    return mat


def import_fx_mesh(obj_name, asset_name, mat):
    obj_path = os.path.join(MESH_SRC, obj_name)
    if not os.path.isfile(obj_path):
        raise RuntimeError(f"Missing generated mesh {obj_path}")
    task = unreal.AssetImportTask()
    task.filename = obj_path
    task.destination_path = DEST_MESH
    task.destination_name = asset_name
    task.automated = True
    task.replace_existing = True
    task.save = True
    opts = unreal.FbxImportUI()
    opts.import_mesh = True
    opts.import_materials = False
    opts.import_textures = False
    opts.static_mesh_import_data.combine_meshes = True
    task.options = opts
    asset_tools.import_asset_tasks([task])

    asset_path = f"{DEST_MESH}/{asset_name}"
    mesh = unreal.load_asset(asset_path)
    if not mesh:
        raise RuntimeError(f"Failed to import {asset_path}")
    slots = mesh.get_editor_property("static_materials")
    for idx in range(len(slots)):
        mesh.set_material(idx, mat)
    eal.save_asset(asset_path, only_if_is_dirty=False)
    unreal.log(f"[NonWinterP0] Imported & bound {asset_path} ({len(slots)} slot(s))")


def main():
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather")
    ensure_mpc_vector_param(mpc, "NonWinterParams", unreal.LinearColor(0.0, 0.0, 0.0, 0.0))
    ensure_mpc_vector_param(mpc, "StormFXParams", unreal.LinearColor(0.0, 0.0, 0.0, 0.5))
    eal.save_asset(f"{DEST_MAT}/MPC_AlpenWeather", only_if_is_dirty=False)

    fb_tex = unreal.load_asset(f"{DEST_TEX}/T_SnowDeformFallback")
    upgrade_road_nonwinter_phase0("M_SwissAsphalt", "/Game/AlpenRide/Textures/asphalt_02", 1.0, False, mpc, fb_tex)
    upgrade_road_nonwinter_phase0("M_SwissCobblestone", "/Game/AlpenRide/Textures/cobblestone_floor_02", 2.0, True, mpc, fb_tex)
    rebuild_terrain_nonwinter_phase0(mpc)

    light_mat = build_lightning_material(mpc)
    rain_mat = build_rainbow_material(mpc)
    import_fx_mesh("SM_AlpineLightningBolt.obj", "SM_AlpineLightningBolt", light_mat)
    import_fx_mesh("SM_AlpineRainbowArc.obj", "SM_AlpineRainbowArc", rain_mat)
    unreal.log("[NonWinterP0] Phase 0 non-winter MPC, shaders & atmosphere meshes COMPLETE!")


if __name__ == "__main__":
    main()
