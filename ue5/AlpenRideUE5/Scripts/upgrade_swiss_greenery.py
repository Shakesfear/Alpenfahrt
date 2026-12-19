import unreal

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

DEST = "/Game/AlpenRide/Materials"


def must_connect_expr(src, src_pin, dst, dst_pin):
    ok = mat_lib.connect_material_expressions(src, src_pin, dst, dst_pin)
    if not ok:
        raise RuntimeError(f"Failed connect_material_expressions({src.get_name()}.{src_pin} -> {dst.get_name()}.{dst_pin})")


def must_connect_prop(src, src_pin, prop):
    ok = mat_lib.connect_material_property(src, src_pin, prop)
    if not ok:
        raise RuntimeError(f"Failed connect_material_property({src.get_name()}.{src_pin} -> {prop})")


def make_custom_inputs(names):
    out = []
    for nm in names:
        ci = unreal.CustomInput()
        ci.set_editor_property("input_name", nm)
        out.append(ci)
    return out


def get_or_create_material(name):
    path = f"{DEST}/{name}"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        if mat:
            mat_lib.delete_all_material_expressions(mat)
            return mat, path
    mat = asset_tools.create_asset(name, DEST, unreal.Material, unreal.MaterialFactoryNew())
    return mat, path


def upgrade_lush_swiss_terrain(mpc):
    """
    Seasonally re-greens dormant March/April SWISSIMAGE yellow-tan fields & hillsides into
    authentic lush June/July Swiss alpine & Mittelland emerald meadows, while keeping grey
    roads, Swiss villages, terracotta roofs, lakes, and steep granite cliffs faithful!
    """
    mat, path = get_or_create_material("M_SwissTerrainDetail")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("tangent_space_normal", False)

    fn_sample = unreal.load_asset("/CesiumForUnreal/Materials/MaterialFunctions/MF_CesiumSampleRasterOverlay")
    if not fn_sample:
        raise RuntimeError("Missing MF_CesiumSampleRasterOverlay!")

    ov_call = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMaterialFunctionCall, -960, -560)
    ov_call.set_material_function(fn_sample)

    ov_tex = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureObjectParameter, -1380, -680)
    ov_tex.set_editor_property("parameter_name", "Overlay0_Texture")
    fb_grass = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    if fb_grass:
        ov_tex.texture = fb_grass

    ov_ts = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -1380, -520)
    ov_ts.set_editor_property("parameter_name", "Overlay0_TranslationScale")
    ov_ts.set_editor_property("default_value", unreal.LinearColor(0.0, 0.0, 1.0, 1.0))

    ov_uvidx = mat_lib.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -1380, -360)
    ov_uvidx.set_editor_property("parameter_name", "Overlay0_TextureCoordinateIndex")
    ov_uvidx.set_editor_property("default_value", 0.0)

    must_connect_expr(ov_tex, "", ov_call, "Texture")
    must_connect_expr(ov_ts, "RGBA", ov_call, "TranslationAndScale")
    must_connect_expr(ov_uvidx, "", ov_call, "TextureCoordinateIndex")

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1380, 0)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1380, 120)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -1380, 240)

    rock_d   = unreal.load_asset("/Game/AlpenRide/Textures/rock_face_03/T_Diff")
    rock_n   = unreal.load_asset("/Game/AlpenRide/Textures/rock_face_03/T_Normal")
    grass_d  = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    grass_n  = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")
    soil_d   = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Diff")
    soil_n   = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Normal")
    aerial_d = unreal.load_asset("/Game/AlpenRide/Textures/aerial_grass_rock/T_Diff")
    aerial_n = unreal.load_asset("/Game/AlpenRide/Textures/aerial_grass_rock/T_Normal")

    uv_gen = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1020, 100)
    uv_gen.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_gen.set_editor_property("inputs", make_custom_inputs(["WP", "WN"]))
    uv_gen.set_editor_property("code", """
float3 an = abs(WN);
float2 cliffUV = (an.x > an.y) ? float2(WP.y, WP.z) : float2(WP.x, WP.z);
float2 rockUV = cliffUV / 320.0;
float2 grassUV = WP.xy / 160.0;
return float4(rockUV.x, rockUV.y, grassUV.x, grassUV.y);
""")
    must_connect_expr(wpos, "", uv_gen, "WP")
    must_connect_expr(wnor, "", uv_gen, "WN")

    uv_gen2 = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1020, 260)
    uv_gen2.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_gen2.set_editor_property("inputs", make_custom_inputs(["WP"]))
    uv_gen2.set_editor_property("code", """
float2 soilUV = WP.xy / 235.0;
float2 macroUV = WP.xy / 520.0;
return float4(soilUV.x, soilUV.y, macroUV.x, macroUV.y);
""")
    must_connect_expr(wpos, "", uv_gen2, "WP")

    def mask_rg(node, x, y):
        m = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, x, y)
        m.set_editor_property("r", True); m.set_editor_property("g", True)
        m.set_editor_property("b", False); m.set_editor_property("a", False)
        must_connect_expr(node, "", m, "")
        return m

    def mask_ba(node, x, y):
        m = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, x, y)
        m.set_editor_property("r", False); m.set_editor_property("g", False)
        m.set_editor_property("b", True); m.set_editor_property("a", True)
        must_connect_expr(node, "", m, "")
        return m

    rock_uv  = mask_rg(uv_gen, -780, -60)
    grass_uv = mask_ba(uv_gen, -780, 60)
    soil_uv  = mask_rg(uv_gen2, -780, 180)
    macro_uv = mask_ba(uv_gen2, -780, 300)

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

    snow_param = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -560, -520)
    snow_param.set_editor_property("collection", mpc)
    snow_param.set_editor_property("parameter_name", "SnowParams")

    albedo_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -180)
    albedo_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    albedo_hlsl.set_editor_property("description", "SwissSummerLushTerrainPBR")
    albedo_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "WN", "OrthoCol", "RockCol", "GrassCol", "SoilCol", "MacroCol", "SnowParams"]))
    albedo_hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);

float n1 = frac(sin(dot(floor(WP.xy / 320.0), float2(127.1, 311.7))) * 43758.5453);
float nMacro = sin(WP.x * 0.00018) * cos(WP.y * 0.00021) + 0.5 * sin((WP.x + WP.y) * 0.00045);
float nMeadow = 0.5 + 0.5 * sin(WP.x * 0.0009 + sin(WP.y * 0.0007) * 2.2) * cos(WP.y * 0.0008);
float nPatch = 0.5 + 0.5 * sin(WP.x * 0.00028 - WP.y * 0.00031) * cos(WP.y * 0.00024 + WP.x * 0.00019);
float strata = 0.86 + 0.28 * sin(WP.z * 0.016 + sin(WP.x * 0.0035) * 2.4);

// 0. Dehaze SWISSIMAGE Aerial Orthophoto (clean contrast without amplifying yellow-ochre!)
float3 rawOrtho = pow(max(OrthoCol.rgb, 0.001), 1.14) * 1.04;
float orthoLum = dot(rawOrtho, float3(0.299, 0.587, 0.114));
float maxC = max(rawOrtho.r, max(rawOrtho.g, rawOrtho.b));
float minC = min(rawOrtho.r, min(rawOrtho.g, rawOrtho.b));
float chroma = maxC - minC;

// Seasonal Swiss Summer Re-Greening:
// SWISSIMAGE Mittelland flights are often captured in March/April (dormant yellow-tan pastures & crop stubble).
// Detect warm dormant vegetation / beige-straw meadows while preserving neutral grey roads/rock, blue lakes, and red roofs!
float notGrey = smoothstep(0.012, 0.042, chroma);
float notBlueWater = smoothstep(-0.01, 0.035, rawOrtho.g - rawOrtho.b);
float notRedRoof = smoothstep(0.25, 0.07, rawOrtho.r - rawOrtho.g);
float notBrightSnow = smoothstep(0.76, 0.52, orthoLum);
float gentleLand = smoothstep(0.35, 0.08, slope);

// Existing green grass & woodland in orthophoto
float alreadyGreen = smoothstep(-0.015, 0.045, rawOrtho.g - rawOrtho.r * 0.96) * notBlueWater;
// Dormant early-spring tan/ochre/olive Swiss fields & roadside banks (warm yellow-brown where G > B)
float warmDormant = notGrey * notBlueWater * notRedRoof * notBrightSnow * gentleLand *
                    smoothstep(0.010, 0.055, (rawOrtho.r + rawOrtho.g) * 0.5 - rawOrtho.b) *
                    smoothstep(0.06, 0.15, orthoLum);

// Authentic photographic Swiss June/July lush pasture palette (deep natural chlorophyll greens — never neon lime!)
float3 deepEmerald = float3(0.075, 0.215, 0.045);
float3 freshMeadow = float3(0.125, 0.300, 0.062);
float3 lushPasture = float3(0.165, 0.345, 0.076);
float3 swissGreenBase = lerp(deepEmerald, lerp(freshMeadow, lushPasture, nMeadow), 0.35 + 0.65 * nPatch);
// Modulate target green cleanly by the orthophoto's own luminance so real field borders, hedges & tracks stay crisp!
float lumScale = clamp(orthoLum * 2.45, 0.30, 1.48);
float3 regreenedCol = swissGreenBase * lumScale;

// Enhance already-green Swiss forests & meadows into crisp, chlorophyll-rich deep Alpine green (remove yellow cast)
float3 boostedGreen = float3(rawOrtho.r * 0.68, rawOrtho.g * 1.06, rawOrtho.b * 0.72);

float3 ortho = rawOrtho;
ortho = lerp(ortho, boostedGreen, alreadyGreen * 0.80);
ortho = lerp(ortho, regreenedCol, warmDormant * (1.0 - alreadyGreen * 0.55) * 0.90);

// 1. Multi-Scale 4K Ground Micro-Detail (primarily crisp 4K leafy_grass on ALL Swiss meadows & hillsides!)
float macroFade = saturate((560.0 - distM) / 380.0);
float nearFade = saturate((150.0 - distM) / 110.0);

float vegMask = saturate(max(alreadyGreen, warmDormant * 0.95));
float3 grassTex = pow(max(GrassCol, 0.001), 1.12);
float3 soilTex = pow(max(SoilCol, 0.001), 1.15);
float3 nearTex = lerp(soilTex, grassTex, vegMask);
float3 macroTex = pow(max(MacroCol, 0.001), 1.12);

float nearDet = clamp(dot(nearTex, float3(0.29, 0.57, 0.14)) * 2.35, 0.52, 1.58);
float macroDet = clamp(dot(macroTex, float3(0.29, 0.57, 0.14)) * 2.20, 0.60, 1.48);
float3 detailed = ortho * lerp(1.0, macroDet, macroFade * 0.65) * lerp(1.0, nearDet, nearFade * 0.72);

// Rich 4K lush Swiss summer turf blend in the foreground (photographic deep alpine green!)
float3 lushTurfTint = lerp(float3(0.30, 0.66, 0.20), float3(0.44, 0.76, 0.25), nMeadow);
float3 coolEarthTint = float3(0.50, 0.50, 0.46);
float3 richNear = lerp(soilTex * coolEarthTint, grassTex * lushTurfTint, vegMask);
detailed = lerp(detailed, lerp(detailed, richNear, 0.60), nearFade);

// 2. Steep Alpine Granite Cliffs (4K rock_face_03 triplanar + lush green alpine moss!)
float cliffFade = saturate((450.0 - distM) / 280.0);
float cliffMask = smoothstep(0.14, 0.30, slope + (n1 - 0.5) * 0.04) * cliffFade;
float3 orthoTint = lerp(float3(0.50, 0.51, 0.50), rawOrtho / max(orthoLum, 0.15), 0.22);
float3 alpineCliff = pow(max(RockCol, 0.001), 1.12) * strata * orthoTint * 0.92;
float mossCrevice = smoothstep(0.28, 0.72, GrassCol.g - GrassCol.r * 0.60) * smoothstep(0.40, 0.14, slope);
alpineCliff = lerp(alpineCliff, grassTex * float3(0.40, 0.82, 0.26), mossCrevice * 0.65);

float3 finalCol = lerp(detailed, alpineCliff, cliffMask);
float baseRough = lerp(0.90, 0.72, clamp(nearDet * 0.5, 0.0, 1.0) * nearFade);
float finalRough = lerp(baseRough, 0.78, cliffMask);

// 3. Live Swiss Winter Mountain Snowline (MPC_AlpenWeather.SnowParams)
float snowLineZ = SnowParams.x;
float snowAmount = saturate(SnowParams.y);
float wetness = saturate(SnowParams.z);

float altAboveSnowCm = (WP.z - snowLineZ) + nMacro * 5500.0 + (n1 - 0.5) * 1800.0;
float altSnow = smoothstep(-2500.0, 12500.0, altAboveSnowCm);
float slopeSnow = smoothstep(0.44, 0.08, slope + nMacro * 0.05);
float snowMask = saturate(altSnow * slopeSnow * snowAmount);

float snowSparkle = 0.93 + 0.07 * sin(WP.x * 0.14) * cos(WP.y * 0.14);
float3 snowCol = float3(0.86, 0.90, 0.96) * snowSparkle;
finalCol = lerp(finalCol, snowCol, snowMask);
finalRough = lerp(finalRough, 0.40, snowMask);

finalCol *= lerp(1.0, 0.68, wetness * (1.0 - snowMask));
finalRough = lerp(finalRough, 0.24, wetness * (1.0 - snowMask));

return float4(finalCol, finalRough);
""")
    must_connect_expr(wpos, "", albedo_hlsl, "WP")
    must_connect_expr(cpos, "", albedo_hlsl, "CP")
    must_connect_expr(wnor, "", albedo_hlsl, "WN")
    must_connect_expr(ov_call, "", albedo_hlsl, "OrthoCol")
    must_connect_expr(s_rd, "", albedo_hlsl, "RockCol")
    must_connect_expr(s_gd, "", albedo_hlsl, "GrassCol")
    must_connect_expr(s_sd, "", albedo_hlsl, "SoilCol")
    must_connect_expr(s_ad, "", albedo_hlsl, "MacroCol")
    must_connect_expr(snow_param, "", albedo_hlsl, "SnowParams")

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
    nor_hlsl.set_editor_property("description", "Swiss4KMultiScaleNormalWS")
    nor_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "WN", "RockNor", "GrassNor", "SoilNor", "MacroNor"]))
    nor_hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);
float cliffFade = saturate((420.0 - distM) / 260.0);
float cliffMask = smoothstep(0.14, 0.30, slope) * cliffFade;
float nearFade = saturate((180.0 - distM) / 130.0);
float macroFade = saturate((420.0 - distM) / 280.0);

float3 an = abs(WN);
float3 rockWS;
if (an.x > an.y)
{
    float s = (WN.x >= 0.0) ? 1.0 : -1.0;
    rockWS = normalize(WN + float3(0.0, RockNor.x * s, RockNor.y) * 1.55);
}
else
{
    float s = (WN.y >= 0.0) ? 1.0 : -1.0;
    rockWS = normalize(WN + float3(RockNor.x * s, 0.0, RockNor.y) * 1.55);
}

float2 groundN = (GrassNor.xy * 0.72 + SoilNor.xy * 0.28) * (1.28 * nearFade) + MacroNor.xy * (0.68 * macroFade);
float3 groundWS = normalize(WN + float3(groundN.x, groundN.y, 0.0));
return normalize(lerp(groundWS, rockWS, cliffMask));
""")
    must_connect_expr(wpos, "", nor_hlsl, "WP")
    must_connect_expr(cpos, "", nor_hlsl, "CP")
    must_connect_expr(wnor, "", nor_hlsl, "WN")
    must_connect_expr(s_rn, "", nor_hlsl, "RockNor")
    must_connect_expr(s_gn, "", nor_hlsl, "GrassNor")
    must_connect_expr(s_sn, "", nor_hlsl, "SoilNor")
    must_connect_expr(s_an, "", nor_hlsl, "MacroNor")
    must_connect_prop(nor_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenGreen] Upgraded lush Swiss summer terrain shader: {path}")


def upgrade_lush_road_verge(mpc):
    """
    Replaces the sandy yellow-ochre road verge ditch with a tight 15cm cool gravel/earth curb lip
    flowing immediately into lush emerald-green Swiss meadow turf!
    """
    mat, path = get_or_create_material("M_SwissGrass")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    t_g = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    t_gn = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")
    t_f = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Diff")
    t_fn = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Normal")

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -820, -140)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -820, 40)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -820, 180)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")

    uv_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -580, -40)
    uv_n.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    uv_n.set_editor_property("inputs", make_custom_inputs(["WP"]))
    uv_n.set_editor_property("code", "return WP.xy / 170.0;")
    must_connect_expr(wpos, "", uv_n, "WP")

    sg = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -340, -240)
    sg.texture = t_g; must_connect_expr(uv_n, "", sg, "UVs")
    sf = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -340, -40)
    sf.texture = t_f; must_connect_expr(uv_n, "", sf, "UVs")
    sgn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -340, 180)
    sgn.texture = t_gn; sgn.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL; must_connect_expr(uv_n, "", sgn, "UVs")
    sfn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -340, 380)
    sfn.texture = t_fn; sfn.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL; must_connect_expr(uv_n, "", sfn, "UVs")

    v_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -40, -100)
    v_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    v_hlsl.set_editor_property("inputs", make_custom_inputs(["Grass", "Soil", "UV", "WP", "SnowP"]))
    v_hlsl.set_editor_property("code", """
// Tight 14cm cool-grey damp gravel/loam curb lip -> lush emerald Swiss meadow turf!
float n = 0.5 + 0.5 * sin(WP.x * 0.009 + WP.y * 0.008) * cos(WP.y * 0.006);
float nPatch = 0.5 + 0.5 * sin(WP.x * 0.0011 + sin(WP.y * 0.0009) * 1.8) * cos(WP.y * 0.0010);
float grassMix = smoothstep(0.03, 0.22, UV.x + (n - 0.5) * 0.08);

// Cool damp Swiss roadside earth/gravel (NEVER bright sandy yellow!)
float soilLum = dot(Soil.rgb, float3(0.30, 0.59, 0.11));
float3 coolCurb = lerp(Soil.rgb, float3(soilLum, soilLum, soilLum * 0.96), 0.68) * float3(0.44, 0.46, 0.42);

// Rich natural deep Swiss meadow grass matching re-greened terrain seamlessly (NO bright lime edge!)
float3 turfTint = lerp(float3(0.24, 0.52, 0.15), float3(0.36, 0.64, 0.20), nPatch);
float3 turfCol = pow(max(Grass.rgb, 0.001), 1.12) * turfTint;

float3 col = lerp(coolCurb, turfCol, grassMix);
float aboveSnow = smoothstep(-2000.0, 11000.0, WP.z - SnowP.x) * saturate(SnowP.y);
return lerp(col, float3(0.86, 0.90, 0.96), aboveSnow * 0.88);
""")
    must_connect_expr(sg, "", v_hlsl, "Grass")
    must_connect_expr(sf, "", v_hlsl, "Soil")
    must_connect_expr(tc, "", v_hlsl, "UV")
    must_connect_expr(wpos, "", v_hlsl, "WP")
    must_connect_expr(snow_p, "", v_hlsl, "SnowP")
    must_connect_prop(v_hlsl, "", unreal.MaterialProperty.MP_BASE_COLOR)

    vn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -40, 220)
    vn.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    vn.set_editor_property("inputs", make_custom_inputs(["GN", "FN", "UV"]))
    vn.set_editor_property("code", "return normalize(lerp(FN, GN, smoothstep(0.04, 0.22, UV.x)));")
    must_connect_expr(sgn, "", vn, "GN")
    must_connect_expr(sfn, "", vn, "FN")
    must_connect_expr(tc, "", vn, "UV")
    must_connect_prop(vn, "", unreal.MaterialProperty.MP_NORMAL)

    vr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 160, 80)
    vr.set_editor_property("r", 0.86)
    must_connect_prop(vr, "", unreal.MaterialProperty.MP_ROUGHNESS)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenGreen] Upgraded lush green Swiss road shoulder verge: {path}")


def upgrade_asphalt_edge_tint(mpc):
    """
    Replaces dusty tan dirt edge feathering on M_SwissAsphalt with subtle cool mossy-gravel Swiss curbs!
    """
    mat, path = get_or_create_material("M_SwissAsphalt")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    tex_dir = "/Game/AlpenRide/Textures/asphalt_02"
    t_diff  = unreal.load_asset(f"{tex_dir}/T_Diff")
    t_nor   = unreal.load_asset(f"{tex_dir}/T_Normal")
    t_rough = unreal.load_asset(f"{tex_dir}/T_Roughness")
    t_ao    = unreal.load_asset(f"{tex_dir}/T_AO")
    t_grass = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -980, -180)
    uv_scale = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -780, -180)
    uv_scale.set_editor_property("const_b", 1.0)
    must_connect_expr(tc, "", uv_scale, "A")

    uv_fine = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -780, -20)
    uv_fine.set_editor_property("const_b", 3.1)
    must_connect_expr(tc, "", uv_fine, "A")

    s_d = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -520, -340)
    s_d.texture = t_diff; must_connect_expr(uv_scale, "", s_d, "UVs")

    s_r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -520, -120)
    s_r.texture = t_rough; s_r.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
    must_connect_expr(uv_scale, "", s_r, "UVs")

    s_ao = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -520, 80)
    s_ao.texture = t_ao if t_ao else t_rough; s_ao.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
    must_connect_expr(uv_scale, "", s_ao, "UVs")

    s_edge = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -520, 260)
    s_edge.texture = t_grass if t_grass else t_diff; must_connect_expr(uv_fine, "", s_edge, "UVs")

    s_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -520, 480)
    s_n.texture = t_nor; s_n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(uv_scale, "", s_n, "UVs")

    s_nf = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -520, 680)
    s_nf.texture = t_nor; s_nf.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(uv_fine, "", s_nf, "UVs")

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -780, 180)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -780, 320)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")

    road_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -120)
    road_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    road_hlsl.set_editor_property("description", "Swiss4KWeatherAsphaltClean")
    road_hlsl.set_editor_property("inputs", make_custom_inputs(["Diff", "Rough", "AO", "EdgeTex", "UV", "WP", "SnowP"]))
    road_hlsl.set_editor_property("code", """
float aoVal = clamp(AO.r, 0.35, 1.0);
float3 col = pow(max(Diff.rgb, 0.001), 1.12) * lerp(0.58, 1.05, aoVal) * float3(0.74, 0.77, 0.82);
float rough = clamp(Rough.r, 0.32, 0.92);

float macroN = 0.5 + 0.5 * sin(WP.x * 0.0011 + sin(WP.y * 0.0014) * 1.9) * cos(WP.y * 0.0009);
col *= lerp(0.88, 1.08, macroN);

float laneDistL = abs(UV.x - 0.31);
float laneDistR = abs(UV.x - 0.69);
float wearTrack = saturate(1.0 - min(laneDistL, laneDistR) * 6.8);
col *= lerp(1.0, 0.84, wearTrack);
rough = lerp(rough, rough * 0.78, wearTrack);

// Subtle cool mossy-green turf feathering along road borders (zero desert dust!)
float edgeNoise = 0.5 + 0.5 * sin(WP.x * 0.015 + WP.y * 0.017) * cos(WP.y * 0.011 - WP.x * 0.009);
float edgeDist = min(UV.x, 1.0 - UV.x);
float edgeFeather = smoothstep(0.055 + edgeNoise * 0.025, 0.0, edgeDist);
col = lerp(col, EdgeTex.rgb * float3(0.38, 0.66, 0.28), edgeFeather * 0.48);
rough = lerp(rough, 0.92, edgeFeather * 0.55);

float wetness = saturate(SnowP.z);
float puddleN = 0.5 + 0.5 * sin(WP.x * 0.0045 + sin(WP.y * 0.0052) * 2.1) * cos(WP.y * 0.0038 - WP.x * 0.0029);
float puddleMask = smoothstep(0.54, 0.76, puddleN + wearTrack * 0.16) * wetness;
col *= lerp(1.0, 0.48, wetness * 0.78);
rough = lerp(rough, 0.22, wetness * 0.88);
rough = lerp(rough, 0.04, puddleMask);

float aboveSnow = smoothstep(-1500.0, 12000.0, WP.z - SnowP.x) * saturate(SnowP.y);
float edgeSnow = aboveSnow * smoothstep(0.22, 0.02, edgeDist) * (0.65 + 0.35 * puddleN);
col = lerp(col, float3(0.86, 0.90, 0.96), edgeSnow);
rough = lerp(rough, 0.48, edgeSnow);

return float4(col, rough);
""")
    must_connect_expr(s_d, "", road_hlsl, "Diff")
    must_connect_expr(s_r, "", road_hlsl, "Rough")
    must_connect_expr(s_ao, "", road_hlsl, "AO")
    must_connect_expr(s_edge, "", road_hlsl, "EdgeTex")
    must_connect_expr(tc, "", road_hlsl, "UV")
    must_connect_expr(wpos, "", road_hlsl, "WP")
    must_connect_expr(snow_p, "", road_hlsl, "SnowP")

    out_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -220)
    out_c.set_editor_property("r", True); out_c.set_editor_property("g", True)
    out_c.set_editor_property("b", True); out_c.set_editor_property("a", False)
    must_connect_expr(road_hlsl, "", out_c, "")
    must_connect_prop(out_c, "", unreal.MaterialProperty.MP_BASE_COLOR)

    out_r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -60)
    out_r.set_editor_property("r", False); out_r.set_editor_property("g", False)
    out_r.set_editor_property("b", False); out_r.set_editor_property("a", True)
    must_connect_expr(road_hlsl, "", out_r, "")
    must_connect_prop(out_r, "", unreal.MaterialProperty.MP_ROUGHNESS)

    must_connect_prop(s_ao, "R", unreal.MaterialProperty.MP_AMBIENT_OCCLUSION)

    n_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 480)
    n_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    n_hlsl.set_editor_property("inputs", make_custom_inputs(["N0", "N1", "WP", "SnowP"]))
    n_hlsl.set_editor_property("code", """
float3 combined = normalize(float3(N0.xy * 1.35 + N1.xy * 0.55, N0.z));
float wetness = saturate(SnowP.z);
float puddleN = 0.5 + 0.5 * sin(WP.x * 0.0045 + sin(WP.y * 0.0052) * 2.1) * cos(WP.y * 0.0038 - WP.x * 0.0029);
float puddleMask = smoothstep(0.54, 0.76, puddleN) * wetness;
return normalize(lerp(combined, float3(0.0, 0.0, 1.0), puddleMask * 0.92));
""")
    must_connect_expr(s_n, "", n_hlsl, "N0")
    must_connect_expr(s_nf, "", n_hlsl, "N1")
    must_connect_expr(wpos, "", n_hlsl, "WP")
    must_connect_expr(snow_p, "", n_hlsl, "SnowP")
    must_connect_prop(n_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenGreen] Upgraded asphalt edge feathering: {path}")


def upgrade_lush_foliage_materials(mpc):
    """
    Fixes the InstancedStaticMesh ObjectPositionWS bug (which caused grass & trees below route origin
    altitude to render 54% darkened charcoal-olive!) by using true per-vertex LocalPosition.z, and
    tunes Swiss grass/meadow/broadleaf tints to vibrant emerald green!
    """
    mat, path = get_or_create_material("M_AlpenFoliageMasked")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True)
    mat.set_editor_property("used_with_instanced_static_meshes", True)
    try:
        mat.set_editor_property("used_with_nanite", True)
    except Exception:
        pass
    mat.set_editor_property("opacity_mask_clip_value", 0.24)

    fallback_diff = unreal.load_asset("/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/Textures/grass_medium_01_diff-grass_medium_01_alpha")
    fallback_nor  = unreal.load_asset("/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/Textures/grass_medium_01_nor_gl")
    fallback_alp  = unreal.load_asset("/Game/AlpenRide/Materials/AlphaMasks/grass_medium_01_alpha_1k")

    albedo = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -720, -340)
    albedo.set_editor_property("parameter_name", "AlbedoTex")
    if fallback_diff:
        albedo.texture = fallback_diff

    tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -720, -540)
    tint.set_editor_property("parameter_name", "TintColor")
    tint.set_editor_property("default_value", unreal.LinearColor(1.0, 1.0, 1.0, 1.0))

    per_rand = mat_lib.create_material_expression(mat, unreal.MaterialExpressionPerInstanceRandom, -720, -140)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -720, -20)
    # Use TextureCoordinate V (0 at blade root -> 1 at tip) for rock-solid ISM-safe height (never breaks with altitude!)
    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -720, 100)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -720, 220)

    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 340)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")

    wind_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 460)
    wind_p.set_editor_property("collection", mpc)
    wind_p.set_editor_property("parameter_name", "WindCloudParams")

    season_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 580)
    season_p.set_editor_property("collection", mpc)
    season_p.set_editor_property("parameter_name", "SeasonParams")

    col_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -320, -280)
    col_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    col_hlsl.set_editor_property("description", "SwissLushFoliageColorAndSSS")
    col_hlsl.set_editor_property("inputs", make_custom_inputs(["BaseTex", "Tint", "R", "WP", "UV", "SnowP", "SeasonP"]))
    col_hlsl.set_editor_property("code", """
float3 col = BaseTex.rgb * Tint.rgb;

// Vibrant Swiss summer meadow & woodland variation (emerald, sunlit clover green, deep alpine pine green — NO dry straw!)
float macroN = 0.5 + 0.5 * sin(WP.x * 0.00085 + sin(WP.y * 0.00062) * 1.8) * cos(WP.y * 0.00073);
float3 deepAlpine = float3(0.62, 0.94, 0.50);
float3 lushEmerald = float3(0.72, 1.08, 0.54);
float3 sunlitClover = float3(0.84, 1.14, 0.58);
float3 instVar = (R < 0.5) ? lerp(deepAlpine, lushEmerald, R * 2.0) : lerp(lushEmerald, sunlitClover, (R - 0.5) * 2.0);
col *= lerp(instVar, sunlitClover, macroN * 0.26);

// Seasonal hook (Autumn Golden Larch / golden hayfield shift controlled by MPC_AlpenWeather.SeasonParams.y)
float autumn = saturate(SeasonP.y);
col = lerp(col, col * float3(1.38, 0.98, 0.36), autumn * (0.35 + macroN * 0.50));

// Gentle UV-based tip brightening (works identically at 300m in Aargau AND 2300m on Albulapass!)
float relH = saturate(1.0 - UV.y);
float tipLift = lerp(0.84, 1.16, relH);
col *= tipLift;

float snowLineZ = SnowP.x + SeasonP.z;
float snowAmt = saturate(SnowP.y);
float aboveSnow = smoothstep(-2000.0, 14000.0, WP.z - snowLineZ);
float frostMask = aboveSnow * snowAmt * saturate(0.28 + 0.42 * relH) * 0.68;
col = lerp(col, float3(0.84, 0.89, 0.95), frostMask);

// Strong lush backlit sunlight transmission through Swiss grass blades & broadleaf leaves!
float sssBoost = lerp(0.45, 0.92, relH) * (1.0 - frostMask * 0.6);
return float4(col, sssBoost);
""")
    must_connect_expr(albedo, "", col_hlsl, "BaseTex")
    must_connect_expr(tint, "", col_hlsl, "Tint")
    must_connect_expr(per_rand, "", col_hlsl, "R")
    must_connect_expr(wpos, "", col_hlsl, "WP")
    must_connect_expr(tc, "", col_hlsl, "UV")
    must_connect_expr(snow_p, "", col_hlsl, "SnowP")
    must_connect_expr(season_p, "", col_hlsl, "SeasonP")

    col_rgb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -40, -320)
    col_rgb.set_editor_property("r", True); col_rgb.set_editor_property("g", True)
    col_rgb.set_editor_property("b", True); col_rgb.set_editor_property("a", False)
    must_connect_expr(col_hlsl, "", col_rgb, "")
    must_connect_prop(col_rgb, "", unreal.MaterialProperty.MP_BASE_COLOR)

    sss_a = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -40, -160)
    sss_a.set_editor_property("r", False); sss_a.set_editor_property("g", False)
    sss_a.set_editor_property("b", False); sss_a.set_editor_property("a", True)
    must_connect_expr(col_hlsl, "", sss_a, "")

    sss_mul = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, 140, -220)
    must_connect_expr(col_rgb, "", sss_mul, "A")
    must_connect_expr(sss_a, "", sss_mul, "B")
    must_connect_prop(sss_mul, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)

    alpha_samp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -320, 40)
    alpha_samp.set_editor_property("parameter_name", "AlphaMaskTex")
    alpha_samp.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_MASKS
    if fallback_alp:
        alpha_samp.texture = fallback_alp
    must_connect_prop(alpha_samp, "R", unreal.MaterialProperty.MP_OPACITY_MASK)

    rough = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -40, 140)
    rough.set_editor_property("r", 0.52)
    must_connect_prop(rough, "", unreal.MaterialProperty.MP_ROUGHNESS)

    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -320, 240)
    nor.set_editor_property("parameter_name", "NormalTex")
    nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fallback_nor:
        nor.texture = fallback_nor
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)

    # Altitude-independent rolling wind wave WPO (works at every elevation on ISM grass!)
    wpo_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -320, 460)
    wpo_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    wpo_hlsl.set_editor_property("description", "AlpineWindSwayWPO")
    wpo_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "UV", "T", "R", "WindP"]))
    wpo_hlsl.set_editor_property("code", """
float windSpd = clamp(WindP.x, 0.8, 18.0);
float windDir = WindP.y;
float2 dir2 = float2(sin(windDir), -cos(windDir));
float relH = saturate(1.0 - UV.y);
float bend = relH * relH;

float phase = dot(WP.xy * 0.0042, dir2) - T * (1.4 + windSpd * 0.22);
float gust = sin(phase) * 0.65 + sin(phase * 2.13 + R * 6.283) * 0.35;
float ampCm = clamp(1.0 + windSpd * 0.25, 1.0, 3.6) * bend;
return float3(dir2.x * gust * ampCm, dir2.y * gust * ampCm, -abs(gust) * ampCm * 0.14);
""")
    must_connect_expr(wpos, "", wpo_hlsl, "WP")
    must_connect_expr(tc, "", wpo_hlsl, "UV")
    must_connect_expr(time_n, "", wpo_hlsl, "T")
    must_connect_expr(per_rand, "", wpo_hlsl, "R")
    must_connect_expr(wind_p, "", wpo_hlsl, "WindP")
    must_connect_prop(wpo_hlsl, "", unreal.MaterialProperty.MP_WORLD_POSITION_OFFSET)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenGreen] Upgraded M_AlpenFoliageMasked (fixed ISM darkening + lush emerald green): {path}")

    # Brighten & green up grass & broadleaf MaterialInstances so 3D grass clumps match lush Swiss meadows!
    inst_tints = {
        "/Game/AlpenRide/Materials/FoliageInstances/MI_Grass1": (0.78, 1.18, 0.56),
        "/Game/AlpenRide/Materials/FoliageInstances/MI_Grass2": (0.76, 1.14, 0.54),
        "/Game/AlpenRide/Materials/FoliageInstances/MI_Fern": (0.78, 1.12, 0.58),
        "/Game/AlpenRide/Materials/FoliageInstances/MI_Broadleaf1Leaves": (0.74, 1.08, 0.56),
        "/Game/AlpenRide/Materials/FoliageInstances/MI_Broadleaf2Leaves": (0.76, 1.10, 0.58),
        "/Game/AlpenRide/Materials/FoliageInstances/MI_FirTwig": (0.74, 1.06, 0.64),
    }
    for mi_path, rgb in inst_tints.items():
        mic = unreal.load_asset(mi_path)
        if mic:
            mat_lib.set_material_instance_vector_parameter_value(
                mic, "TintColor", unreal.LinearColor(rgb[0], rgb[1], rgb[2], 1.0))
            mat_lib.update_material_instance(mic)
            eal.save_asset(mi_path, only_if_is_dirty=False)
            unreal.log(f"[AlpenGreen] Updated TintColor on {mi_path} -> {rgb}")


def main():
    mpc = unreal.load_asset(f"{DEST}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather!")
    upgrade_lush_swiss_terrain(mpc)
    upgrade_lush_road_verge(mpc)
    upgrade_asphalt_edge_tint(mpc)
    upgrade_lush_foliage_materials(mpc)
    unreal.log("[AlpenGreen] === SWISS SUMMER GREENERY SHADER UPGRADE COMPLETE! ===")


if __name__ == "__main__":
    main()
