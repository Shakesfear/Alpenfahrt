"""
Phase 0 (Winter Realism Programme):
  1. Expands MPC_AlpenWeather preserving ALL existing vector parameters
     (SnowParams, WindCloudParams, SeasonParams, RegionParams, GwrBasisU, GwrBasisV)
     and adds:
       - WinterParams   (x=SnowDepthM, y=SlushWetness, z=SnowAgeFactor, w=RoadPlowStateIdx)
       - WinterFXParams (x=SpindriftIntensity, y=LakeIceFrac, z=BreathIntensity, w=RimeFrostAmount)
       - WinterSunDir   (xyz=ToSunDir, w=Daylight)
  2. Cleanly rebuilds M_SwissTerrainDetail (full graph, intact Overlay0/Overlay1 Cesium bindings)
     with solar aspect melt physics (south-facing slopes shed snow earlier in mild/thaw conditions;
     north-facing hollows hold deeper icy-blue powder) and snow-age albedo/glint response.
     Zero change to summer rendering (gated by altSnow * snowAmount > 0.005).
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

mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary


def ensure_mpc_vector_param(mpc, name, default_col):
    vec_params = list(mpc.get_editor_property("vector_parameters"))
    for p in vec_params:
        if str(p.get_editor_property("parameter_name")) == name:
            unreal.log(f"[AlpenPhase0] MPC param already exists: {name}")
            return
    new_p = unreal.CollectionVectorParameter()
    new_p.set_editor_property("parameter_name", name)
    new_p.set_editor_property("default_value", default_col)
    vec_params.append(new_p)
    mpc.set_editor_property("vector_parameters", vec_params)
    unreal.log(f"[AlpenPhase0] Added MPC vector param: {name}")


def rebuild_terrain_phase0_aspect_melt(mpc):
    path = f"{DEST_MAT}/M_SwissTerrainDetail"
    mat = unreal.load_asset(path)
    if not mat:
        raise RuntimeError(f"Missing {path}")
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
    if fb_grass:
        ov0_tex.texture = fb_grass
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
    if fb_grass:
        ov1_tex.texture = fb_grass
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

    rock_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -820, -40)
    rock_uv.set_editor_property("r", True); rock_uv.set_editor_property("g", True)
    rock_uv.set_editor_property("b", False); rock_uv.set_editor_property("a", False)
    must_connect_expr(uv_gen, "", rock_uv, "")
    grass_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -820, 120)
    grass_uv.set_editor_property("r", False); grass_uv.set_editor_property("g", False)
    grass_uv.set_editor_property("b", True); grass_uv.set_editor_property("a", True)
    must_connect_expr(uv_gen, "", grass_uv, "")
    soil_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -820, 260)
    soil_uv.set_editor_property("const_b", 0.72); must_connect_expr(grass_uv, "", soil_uv, "A")
    macro_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -820, 400)
    macro_uv.set_editor_property("const_b", 0.14); must_connect_expr(grass_uv, "", macro_uv, "A")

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

    snow_param = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -560, -700)
    snow_param.set_editor_property("collection", mpc)
    snow_param.set_editor_property("parameter_name", "SnowParams")

    winter_param = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -560, -560)
    winter_param.set_editor_property("collection", mpc)
    winter_param.set_editor_property("parameter_name", "WinterParams")

    sun_param = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -560, -420)
    sun_param.set_editor_property("collection", mpc)
    sun_param.set_editor_property("parameter_name", "WinterSunDir")

    albedo_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -180)
    albedo_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    albedo_hlsl.set_editor_property("description", "SwissTerrainPhase0AspectMelt")
    albedo_hlsl.set_editor_property("inputs", make_custom_inputs([
        "WP", "CP", "WN", "OrthoCol", "LandcoverCol", "RockCol", "GrassCol", "SoilCol", "MacroCol",
        "SnowParams", "WinterParams", "WinterSunDir"
    ]))
    albedo_hlsl.set_editor_property("code", f"""
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);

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

float dryTan = smoothstep(-0.02, 0.09, rawOrtho.r - rawOrtho.g * 0.96) * notRedRoof * notBrightSnow;
float3 summerMeadowTarget = lerp(float3(0.145, 0.245, 0.082), float3(0.195, 0.270, 0.096), nMeadow);
float3 relitMeadow = summerMeadowTarget * clamp(orthoLum * 2.55, 0.28, 1.55);
float3 gradedField = lerp(rawOrtho * float3(0.88, 1.06, 0.80), relitMeadow, 0.36 + dryTan * 0.32);

float canopyDome = 0.5 + 0.5 * sin(WP.x * 0.0042 + sin(WP.y * 0.0038) * 2.1) * cos(WP.y * 0.0036);
float3 woodlandTint = lerp(float3(0.055, 0.118, 0.042), float3(0.115, 0.198, 0.068), canopyDome) * clamp(orthoLum * 2.4, 0.30, 1.40);
float3 forestCol = lerp(rawOrtho * float3(0.72, 1.02, 0.68), woodlandTint, 0.54);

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
float3 richNear = lerp(soilTex * float3(0.50, 0.49, 0.46), grassTex * sageTurfTint, vegMask);
detailed = lerp(detailed, lerp(detailed, richNear, 0.48), nearFade * (1.0 - urbanMask * 0.92));

float cliffFade = saturate((8000.0 - distM) / 3500.0);
float cliffMask = saturate(max(smoothstep(0.12, 0.28, slope + (n1 - 0.5) * 0.04), gisRockScree * 0.88)) * cliffFade;
float3 orthoTint = lerp(float3(0.52, 0.53, 0.52), rawOrtho / max(orthoLum, 0.15), 0.26);
float3 alpineCliff = pow(max(RockCol, 0.001), 1.08) * strata * orthoTint * 0.94;
float mossCrevice = smoothstep(0.28, 0.72, GrassCol.g - GrassCol.r * 0.60) * smoothstep(0.38, 0.12, slope) * (1.0 - gisRockScree);
alpineCliff = lerp(alpineCliff, grassTex * float3(0.32, 0.48, 0.22), mossCrevice * 0.52);

float3 finalCol = lerp(detailed, alpineCliff, cliffMask);
float baseRough = lerp(0.90, 0.74, clamp(nearDet * 0.5, 0.0, 1.0) * nearFade);
baseRough = lerp(baseRough, 0.34, wetShore * 0.75);
float finalRough = lerp(baseRough, 0.78, cliffMask);

// 5. Phase 0: Physical Snowpack + Solar Aspect Melt (south slopes thaw earlier, north hollows hold cold blue powder)
float snowLineZ = SnowParams.x;
float snowAmount = saturate(SnowParams.y);
float wetness = saturate(SnowParams.z);
float snowDepthM = max(0.0, WinterParams.x);
float slushWet = saturate(WinterParams.y);
float snowAge = saturate(WinterParams.z);

float2 sunXY = WinterSunDir.xy;
float sunXYLen = length(sunXY);
float2 sunDir2D = (sunXYLen > 0.01) ? (sunXY / sunXYLen) : float2(0.0, -1.0);
float slopeXYLen = length(WN.xy);
float2 slopeDir2D = (slopeXYLen > 0.01) ? (WN.xy / slopeXYLen) : float2(0.0, 1.0);
float slopeSide = smoothstep(0.04, 0.28, slopeXYLen);
float sunAspect = dot(slopeDir2D, sunDir2D) * slopeSide; // +1 = sun-facing slope, -1 = shaded north hollow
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
    float rimSheen = pow(1.0 - saturate(dot(WN, V)), 3.2) * 0.10;
    float depthAO = smoothstep(0.18, 0.84, driftNoise);
    float northCool = saturate(-sunAspect * 0.85);
    float3 hollowCol = lerp(float3(0.74, 0.84, 0.96), float3(0.67, 0.79, 0.95), northCool * 0.55);
    float3 crestCol  = lerp(float3(0.95, 0.97, 1.00), float3(0.88, 0.89, 0.90), snowAge * 0.55);
    float3 snowCol = lerp(hollowCol, crestCol, depthAO) + float3(0.05, 0.07, 0.10) * rimSheen;

    float glintScale = lerp(1.0, 0.38, snowAge * 0.85 + slushWet * 0.35);
    float3 cNear = floor(WP / 6.0);
    float hNear = frac(sin(dot(cNear, float3(127.1, 311.7, 74.7))) * 43758.5453);
    float vNear = frac(sin(dot(cNear + floor(V * 18.0), float3(269.5, 183.3, 419.2))) * 43758.5453);
    float glintNear = step(0.945, hNear) * step(0.72, vNear) * saturate((48.0 - distM) / 36.0) * 0.95 * glintScale;

    float3 cMid = floor(WP / 16.0);
    float hMid = frac(sin(dot(cMid, float3(91.7, 241.3, 157.9))) * 43758.5453);
    float vMid = frac(sin(dot(cMid + floor(V * 12.0), float3(313.1, 149.7, 211.3))) * 43758.5453);
    float glintMid = step(0.960, hMid) * step(0.78, vMid) * saturate((130.0 - distM) / 95.0) * 0.55 * glintScale;
    float glint = saturate(glintNear + glintMid);

    snowCol += float3(0.70, 0.78, 0.92) * glint;
    finalCol = lerp(finalCol, snowCol, snowMask);
    float snowRough = lerp(0.66, 0.42, depthAO * 0.45 + slope * 0.30 + snowAge * 0.25);
    snowRough = lerp(snowRough, 0.06, glint);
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

    col_rgb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 160, -240)
    col_rgb.set_editor_property("r", True); col_rgb.set_editor_property("g", True)
    col_rgb.set_editor_property("b", True); col_rgb.set_editor_property("a", False)
    must_connect_expr(albedo_hlsl, "", col_rgb, "")
    must_connect_prop(col_rgb, "", unreal.MaterialProperty.MP_BASE_COLOR)

    rough_a = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 160, -60)
    rough_a.set_editor_property("r", False); rough_a.set_editor_property("g", False)
    rough_a.set_editor_property("b", False); rough_a.set_editor_property("a", True)
    must_connect_expr(albedo_hlsl, "", rough_a, "")
    must_connect_prop(rough_a, "", unreal.MaterialProperty.MP_ROUGHNESS)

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
    unreal.log(f"[AlpenPhase0] Cleanly rebuilt M_SwissTerrainDetail with solar aspect melt & snow age: {path}")


def main():
    mpc_path = f"{DEST_MAT}/MPC_AlpenWeather"
    mpc = unreal.load_asset(mpc_path)
    if not mpc:
        raise RuntimeError(f"Missing {mpc_path}")

    existing_names = [str(p.get_editor_property("parameter_name")) for p in mpc.get_editor_property("vector_parameters")]
    unreal.log(f"[AlpenPhase0] Existing MPC vector params: {existing_names}")

    ensure_mpc_vector_param(mpc, "WinterParams", unreal.LinearColor(0.0, 0.0, 0.1, 0.0))
    ensure_mpc_vector_param(mpc, "WinterFXParams", unreal.LinearColor(0.0, 0.0, 0.0, 0.0))
    ensure_mpc_vector_param(mpc, "WinterSunDir", unreal.LinearColor(0.0, -0.78, 0.62, 1.0))
    eal.save_asset(mpc_path, only_if_is_dirty=False)

    final_names = [str(p.get_editor_property("parameter_name")) for p in mpc.get_editor_property("vector_parameters")]
    unreal.log(f"[AlpenPhase0] Saved MPC vector params: {final_names}")

    rebuild_terrain_phase0_aspect_melt(mpc)
    unreal.log("[AlpenPhase0] === PHASE 0 MPC + TERRAIN ASPECT MELT COMPLETE ===")


if __name__ == "__main__":
    main()
