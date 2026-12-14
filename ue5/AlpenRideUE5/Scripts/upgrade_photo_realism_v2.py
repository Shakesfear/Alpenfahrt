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


def upgrade_sunbleached_swiss_asphalt(mpc):
    """
    Authentic sun-bleached light warm-grey Swiss rural & pass asphalt (like Moosstrasse macadam),
    coarse sunlit granite aggregate, subtle tire tracks, and organic sage-grass border feathering!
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
    uv_scale.set_editor_property("const_b", 1.15)
    must_connect_expr(tc, "", uv_scale, "A")

    uv_fine = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -780, -20)
    uv_fine.set_editor_property("const_b", 3.6)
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
    road_hlsl.set_editor_property("description", "SwissSunbleachedAsphaltPBR")
    road_hlsl.set_editor_property("inputs", make_custom_inputs(["Diff", "Rough", "AO", "EdgeTex", "UV", "WP", "SnowP"]))
    road_hlsl.set_editor_property("code", """
float aoVal = clamp(AO.r, 0.42, 1.0);
// Authentic sun-bleached light warm-grey Swiss macadam (NOT dark wet charcoal!)
float3 baseStone = pow(max(Diff.rgb, 0.001), 0.88) * float3(1.22, 1.21, 1.18);
float3 col = baseStone * lerp(0.72, 1.08, aoVal);
float rough = clamp(Rough.r * 0.65 + 0.34, 0.68, 0.94);

// Subtle organic sun-faded macadam aggregate patchiness
float macroN = 0.5 + 0.5 * sin(WP.x * 0.0012 + sin(WP.y * 0.0015) * 1.9) * cos(WP.y * 0.0009);
col *= lerp(0.92, 1.07, macroN);

// Gentle wheel-track tone variation
float laneDistL = abs(UV.x - 0.31);
float laneDistR = abs(UV.x - 0.69);
float wearTrack = saturate(1.0 - min(laneDistL, laneDistR) * 6.5);
col *= lerp(1.0, 0.93, wearTrack);
rough = lerp(rough, rough * 0.88, wearTrack);

// Organic crumbled grass-overhanging edge feathering matching sage Swiss meadow!
float edgeNoise = 0.5 + 0.5 * sin(WP.x * 0.017 + WP.y * 0.019) * cos(WP.y * 0.012 - WP.x * 0.011);
float edgeDist = min(UV.x, 1.0 - UV.x);
float edgeFeather = smoothstep(0.048 + edgeNoise * 0.032, 0.0, edgeDist);
col = lerp(col, EdgeTex.rgb * float3(0.46, 0.58, 0.34), edgeFeather * 0.58);
rough = lerp(rough, 0.94, edgeFeather * 0.65);

// Live Weather Wetness & Mirror Rain Puddles (wet asphalt darkens dramatically like real rain!)
float wetness = saturate(SnowP.z);
float puddleN = 0.5 + 0.5 * sin(WP.x * 0.0045 + sin(WP.y * 0.0052) * 2.1) * cos(WP.y * 0.0038 - WP.x * 0.0029);
float puddleMask = smoothstep(0.54, 0.76, puddleN + wearTrack * 0.16) * wetness;
col *= lerp(1.0, 0.42, wetness * 0.82);
rough = lerp(rough, 0.22, wetness * 0.88);
rough = lerp(rough, 0.04, puddleMask);

// Winter shoulder snow dusting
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
float3 combined = normalize(float3(N0.xy * 1.45 + N1.xy * 0.72, N0.z));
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
    unreal.log(f"[AlpenPhotoV2] Upgraded sun-bleached Swiss asphalt: {path}")


def upgrade_photographic_swiss_terrain(mpc):
    """
    Natural, desaturated photographic Swiss Mittelland & Alpine summer terrain:
    - Muted natural sage/olive-chlorophyll crop fields & pastures (matches real Swiss photography, never cartoon green!)
    - Dark shaggy woodland canopy micro-texture & normal bump on distant forested ridges (like Lägern!)
    """
    mat, path = get_or_create_material("M_SwissTerrainDetail")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("tangent_space_normal", False)

    fn_sample = unreal.load_asset("/CesiumForUnreal/Materials/MaterialFunctions/MF_CesiumSampleRasterOverlay")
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
float2 grassUV = WP.xy / 145.0;
return float4(rockUV.x, rockUV.y, grassUV.x, grassUV.y);
""")
    must_connect_expr(wpos, "", uv_gen, "WP")
    must_connect_expr(wnor, "", uv_gen, "WN")

    uv_gen2 = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1020, 260)
    uv_gen2.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_gen2.set_editor_property("inputs", make_custom_inputs(["WP"]))
    uv_gen2.set_editor_property("code", """
float2 soilUV = WP.xy / 235.0;
float2 macroUV = WP.xy / 680.0;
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
    albedo_hlsl.set_editor_property("description", "SwissPhotographicTerrainV2")
    albedo_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "WN", "OrthoCol", "RockCol", "GrassCol", "SoilCol", "MacroCol", "SnowParams"]))
    albedo_hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);

float n1 = frac(sin(dot(floor(WP.xy / 320.0), float2(127.1, 311.7))) * 43758.5453);
float nMacro = sin(WP.x * 0.00018) * cos(WP.y * 0.00021) + 0.5 * sin((WP.x + WP.y) * 0.00045);
float nMeadow = 0.5 + 0.5 * sin(WP.x * 0.0009 + sin(WP.y * 0.0007) * 2.2) * cos(WP.y * 0.0008);
float nPatch = 0.5 + 0.5 * sin(WP.x * 0.00028 - WP.y * 0.00031) * cos(WP.y * 0.00024 + WP.x * 0.00019);
float strata = 0.86 + 0.28 * sin(WP.z * 0.016 + sin(WP.x * 0.0035) * 2.4);

// 0. Clean Orthophoto Calibration (natural photographic contrast, zero artificial saturation!)
float3 rawOrtho = pow(max(OrthoCol.rgb, 0.001), 1.08) * 1.02;
float orthoLum = dot(rawOrtho, float3(0.299, 0.587, 0.114));
float maxC = max(rawOrtho.r, max(rawOrtho.g, rawOrtho.b));
float minC = min(rawOrtho.r, min(rawOrtho.g, rawOrtho.b));
float chroma = maxC - minC;

// Detect dormant early-spring tan/ochre Swiss fields vs existing green woods vs neutral grey roads/rock
float notGrey = smoothstep(0.012, 0.045, chroma);
float notBlueWater = smoothstep(-0.01, 0.035, rawOrtho.g - rawOrtho.b);
float notRedRoof = smoothstep(0.25, 0.07, rawOrtho.r - rawOrtho.g);
float notBrightSnow = smoothstep(0.76, 0.52, orthoLum);
float gentleLand = smoothstep(0.36, 0.08, slope);

float alreadyGreen = smoothstep(-0.015, 0.040, rawOrtho.g - rawOrtho.r * 0.96) * notBlueWater;
float warmDormant = notGrey * notBlueWater * notRedRoof * notBrightSnow * gentleLand *
                    smoothstep(0.010, 0.055, (rawOrtho.r + rawOrtho.g) * 0.5 - rawOrtho.b) *
                    smoothstep(0.05, 0.14, orthoLum);

// Authentic photographed Swiss Mittelland / Jura summer palette: lush dark summer beech ridges + natural sage-green crops!
float3 deepWoodland = float3(0.058, 0.118, 0.044);
float3 sageCropField = float3(0.145, 0.235, 0.088);
float3 sunlitMeadow  = float3(0.195, 0.275, 0.102);
float3 swissGreenBase = lerp(deepWoodland, lerp(sageCropField, sunlitMeadow, nMeadow), 0.42 + 0.58 * nPatch);
float lumScale = clamp(orthoLum * 2.35, 0.34, 1.44);
float3 regreenedCol = swissGreenBase * lumScale;

// Re-leaf dark winter leafless beech woodlands on Swiss ridges (like Lägern in March SWISSIMAGE: dark warm grey-brown slopes!)
float isWinterBeechWood = smoothstep(0.32, 0.11, orthoLum) * smoothstep(0.02, 0.06, orthoLum) *
                          notBlueWater * notRedRoof * smoothstep(0.46, 0.06, slope) *
                          smoothstep(-0.04, 0.06, rawOrtho.r - rawOrtho.b + 0.03);
float isDarkForest = saturate(max(alreadyGreen * smoothstep(0.28, 0.09, orthoLum), isWinterBeechWood * 0.90));
float canopyDome1 = 0.5 + 0.5 * sin(WP.x * 0.0032 + sin(WP.y * 0.0035) * 2.6) * cos(WP.y * 0.0028 - WP.x * 0.0021);
float canopyDome2 = 0.5 + 0.5 * sin(WP.x * 0.0095 - WP.y * 0.0088) * cos(WP.y * 0.0102 + WP.x * 0.0074);
float canopyClump = 0.62 + 0.68 * (canopyDome1 * 0.65 + canopyDome2 * 0.35);
float3 summerBeechCol = lerp(float3(0.055, 0.105, 0.042), float3(0.115, 0.195, 0.070), canopyDome1 * 0.72 + nMeadow * 0.28) * canopyClump;
float3 forestCol = lerp(float3(rawOrtho.r * 0.70, rawOrtho.g * 0.94, rawOrtho.b * 0.68), summerBeechCol, isWinterBeechWood * 0.78 + 0.18);
float3 meadowGreenCol = float3(rawOrtho.r * 0.78, rawOrtho.g * 1.02, rawOrtho.b * 0.72);

float3 ortho = rawOrtho;
ortho = lerp(ortho, meadowGreenCol, alreadyGreen * (1.0 - isDarkForest) * 0.80);
ortho = lerp(ortho, regreenedCol, warmDormant * (1.0 - alreadyGreen * 0.55) * (1.0 - isDarkForest * 0.7) * 0.86);
ortho = lerp(ortho, forestCol, isDarkForest * 0.88);

// 1. Multi-Scale 4K Ground Micro-Detail (high-frequency crop/turf grain out to 650m!)
float macroFade = saturate((680.0 - distM) / 420.0);
float nearFade = saturate((165.0 - distM) / 115.0);

float vegMask = saturate(max(alreadyGreen, max(warmDormant * 0.94, isDarkForest)));
float3 grassTex = pow(max(GrassCol, 0.001), 1.08);
float3 soilTex = pow(max(SoilCol, 0.001), 1.12);
float3 nearTex = lerp(soilTex, grassTex, vegMask);
float3 macroTex = pow(max(MacroCol, 0.001), 1.08);

float nearDet = clamp(dot(nearTex, float3(0.29, 0.57, 0.14)) * 2.35, 0.54, 1.54);
float macroDet = clamp(dot(macroTex, float3(0.29, 0.57, 0.14)) * 2.20, 0.62, 1.46);
float3 detailed = ortho * lerp(1.0, macroDet, macroFade * 0.68) * lerp(1.0, nearDet, nearFade * 0.72);

// Photographic natural summer Swiss green-sage foreground turf (blends invisibly beneath dense 90k 3D grass carpet!)
float3 sageTurfTint = lerp(float3(0.32, 0.54, 0.20), float3(0.42, 0.64, 0.24), nMeadow);
float3 coolEarthTint = float3(0.48, 0.48, 0.45);
float3 richNear = lerp(soilTex * coolEarthTint, grassTex * sageTurfTint, vegMask);
detailed = lerp(detailed, lerp(detailed, richNear, 0.62), nearFade);

// 2. Steep Alpine Granite Cliffs (4K rock_face_03 triplanar + muted moss!)
float cliffFade = saturate((450.0 - distM) / 280.0);
float cliffMask = smoothstep(0.15, 0.32, slope + (n1 - 0.5) * 0.04) * cliffFade;
float3 orthoTint = lerp(float3(0.50, 0.51, 0.50), rawOrtho / max(orthoLum, 0.15), 0.22);
float3 alpineCliff = pow(max(RockCol, 0.001), 1.10) * strata * orthoTint * 0.92;
float mossCrevice = smoothstep(0.28, 0.72, GrassCol.g - GrassCol.r * 0.60) * smoothstep(0.40, 0.14, slope);
alpineCliff = lerp(alpineCliff, grassTex * float3(0.34, 0.52, 0.24), mossCrevice * 0.58);

float3 finalCol = lerp(detailed, alpineCliff, cliffMask);
float baseRough = lerp(0.92, 0.76, clamp(nearDet * 0.5, 0.0, 1.0) * nearFade);
float finalRough = lerp(baseRough, 0.80, cliffMask);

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
    nor_hlsl.set_editor_property("description", "SwissPhotoMultiScaleNormalWS")
    nor_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "WN", "RockNor", "GrassNor", "SoilNor", "MacroNor"]))
    nor_hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);
float cliffFade = saturate((420.0 - distM) / 260.0);
float cliffMask = smoothstep(0.15, 0.32, slope) * cliffFade;
float nearFade = saturate((190.0 - distM) / 135.0);
float macroFade = saturate((2200.0 - distM) / 1400.0);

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

// Keep gentle canopy/field surface texture bump out to 2.2km so distant wooded ridges like Lägern never look flat plastic!
float2 groundN = (GrassNor.xy * 0.72 + SoilNor.xy * 0.28) * (1.28 * nearFade) + MacroNor.xy * (0.82 * macroFade);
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
    unreal.log(f"[AlpenPhotoV2] Upgraded photographic Swiss sage-meadow & canopy terrain: {path}")


def upgrade_seamless_road_verge(mpc):
    """
    Matches the muted natural Swiss sage meadow seamlessly right up to the sun-bleached asphalt lip!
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
    uv_n.set_editor_property("code", "return WP.xy / 145.0;")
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
float n = 0.5 + 0.5 * sin(WP.x * 0.011 + WP.y * 0.009) * cos(WP.y * 0.007);
float nPatch = 0.5 + 0.5 * sin(WP.x * 0.0011 + sin(WP.y * 0.0009) * 1.8) * cos(WP.y * 0.0010);
float grassMix = smoothstep(0.02, 0.16, UV.x + (n - 0.5) * 0.07);

// Fine pale-grey crushed gravel curb dust (matches sun-bleached macadam!) -> natural sage meadow turf!
float soilLum = dot(Soil.rgb, float3(0.30, 0.59, 0.11));
float3 coolCurb = lerp(Soil.rgb, float3(soilLum, soilLum, soilLum), 0.72) * float3(0.62, 0.62, 0.58);
float3 turfTint = lerp(float3(0.32, 0.48, 0.21), float3(0.44, 0.58, 0.25), nPatch);
float3 turfCol = pow(max(Grass.rgb, 0.001), 1.08) * turfTint;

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
    vn.set_editor_property("code", "return normalize(lerp(FN, GN, smoothstep(0.03, 0.16, UV.x)));")
    must_connect_expr(sgn, "", vn, "GN")
    must_connect_expr(sfn, "", vn, "FN")
    must_connect_expr(tc, "", vn, "UV")
    must_connect_prop(vn, "", unreal.MaterialProperty.MP_NORMAL)

    vr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 160, 80)
    vr.set_editor_property("r", 0.88)
    must_connect_prop(vr, "", unreal.MaterialProperty.MP_ROUGHNESS)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhotoV2] Upgraded seamless sage road verge: {path}")


def upgrade_weathered_swiss_buildings(mpc):
    """
    Replaces bright candy-red Lego roofs on swissBUILDINGS3D with authentic weathered Swiss
    clay-brown, aged terracotta & dark charcoal-slate roofs + subtle valley atmospheric softening!
    """
    mat, path = get_or_create_material("M_SwissBuildings3D")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("two_sided", True)

    stucco_diff = unreal.load_asset("/Game/AlpenRide/Textures/white_stucco/T_Diff")
    stucco_nor  = unreal.load_asset("/Game/AlpenRide/Textures/white_stucco/T_Normal")
    roof_diff   = unreal.load_asset("/Game/AlpenRide/Textures/clay_roof_tiles_02/T_Diff")
    roof_nor    = unreal.load_asset("/Game/AlpenRide/Textures/clay_roof_tiles_02/T_Normal")
    roof_ao     = unreal.load_asset("/Game/AlpenRide/Textures/clay_roof_tiles_02/T_AO")
    stone_diff  = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Diff")
    stone_nor   = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Normal")

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1450, -300)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1450, -160)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -1450, -20)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1450, 120)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")

    uv_custom = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1080, -240)
    uv_custom.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_custom.set_editor_property("inputs", make_custom_inputs(["WP", "WN"]))
    uv_custom.set_editor_property("code", """
float uWall = (abs(WN.x) > abs(WN.y)) ? WP.y : WP.x;
float2 wallUV = float2(uWall, WP.z) * 0.0028;
float2 roofUV = WP.xy * 0.0036;
return float4(wallUV.x, wallUV.y, roofUV.x, roofUV.y);
""")
    must_connect_expr(wpos, "", uv_custom, "WP")
    must_connect_expr(wnor, "", uv_custom, "WN")

    wall_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -840, -320)
    wall_uv.set_editor_property("r", True); wall_uv.set_editor_property("g", True)
    wall_uv.set_editor_property("b", False); wall_uv.set_editor_property("a", False)
    must_connect_expr(uv_custom, "", wall_uv, "")

    roof_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -840, -120)
    roof_uv.set_editor_property("r", False); roof_uv.set_editor_property("g", False)
    roof_uv.set_editor_property("b", True); roof_uv.set_editor_property("a", True)
    must_connect_expr(uv_custom, "", roof_uv, "")

    s_stucco = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, -480)
    s_stucco.texture = stucco_diff; must_connect_expr(wall_uv, "", s_stucco, "UVs")
    s_roof = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, -240)
    s_roof.texture = roof_diff; must_connect_expr(roof_uv, "", s_roof, "UVs")
    s_rao = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, -20)
    s_rao.texture = roof_ao if roof_ao else roof_diff; s_rao.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
    must_connect_expr(roof_uv, "", s_rao, "UVs")
    s_stone = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, 180)
    s_stone.texture = stone_diff; must_connect_expr(wall_uv, "", s_stone, "UVs")

    s_snor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, 420)
    s_snor.texture = stucco_nor; s_snor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(wall_uv, "", s_snor, "UVs")
    s_rnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, 620)
    s_rnor.texture = roof_nor; s_rnor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(roof_uv, "", s_rnor, "UVs")
    s_stnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, 820)
    s_stnor.texture = stone_nor; s_stnor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(wall_uv, "", s_stnor, "UVs")

    facade = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -200, -180)
    facade.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    facade.set_editor_property("description", "SwissWeatheredArchitecturePBR")
    facade.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "WN", "StuccoCol", "RoofCol", "RoofAO", "StoneCol", "SnowP"]))
    facade.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float distSoft = smoothstep(320.0, 1250.0, distM);
float2 bCell = floor(WP.xy / 1800.0);
float seed = frac(sin(dot(bCell, float2(127.1, 311.7))) * 43758.5453);
float seed2 = frac(sin(dot(bCell, float2(269.5, 183.3))) * 43758.5453);
float grimeN = 0.5 + 0.5 * sin(WP.x * 0.004 + sin(WP.y * 0.005) * 1.7) * cos(WP.z * 0.006);

// 1. Weathered Authentic Swiss Clay-Brown, Muted Terracotta & Charcoal-Slate Roofs (NO candy-red Lego roofs!)
if (WN.z > 0.34)
{
    float3 roofTint = float3(0.48, 0.25, 0.17);        // Aged muted Swiss terracotta (42%)
    if (seed > 0.72)      roofTint = float3(0.22, 0.23, 0.25); // Weathered Swiss slate / Eternit (28%)
    else if (seed > 0.42) roofTint = float3(0.36, 0.22, 0.16); // Aged clay-brown barn/village tile (30%)

    float tileAO = lerp(0.55, 1.06, clamp(RoofAO.r, 0.2, 1.0));
    float3 rCol = pow(max(RoofCol, 0.001), 1.12) * roofTint * tileAO * lerp(0.84, 1.06, grimeN);
    // Subtle natural desaturation in distant valleys so villages blend gracefully into hills!
    float rLum = dot(rCol, float3(0.30, 0.59, 0.11));
    rCol = lerp(rCol, float3(rLum, rLum, rLum * 1.04), distSoft * 0.38);
    float roofRough = (seed > 0.62) ? 0.58 : 0.74;

    float aboveSnow = smoothstep(-2000.0, 10000.0, WP.z - SnowP.x) * saturate(SnowP.y);
    float roofSnow = aboveSnow * smoothstep(0.34, 0.65, WN.z) * 0.92;
    rCol = lerp(rCol, float3(0.87, 0.91, 0.97), roofSnow);
    roofRough = lerp(roofRough, 0.42, roofSnow);
    return float4(rCol, roofRough);
}

// 2. Curved farm silos / round towers -> weathered concrete/stone bands
float curv = length(fwidth(WN.xy));
if (curv > 0.012)
{
    float band = 0.90 + 0.10 * sin(WP.z * 0.08);
    float3 siloCol = lerp(StuccoCol * float3(0.68, 0.68, 0.65), StoneCol * 0.74, 0.35) * band * lerp(0.82, 1.04, grimeN);
    return float4(siloCol, 0.88);
}

// 3. Realistic Bright Swiss Village & Town Plaster Facades (92% crisp off-white/cream/pale-grey plaster, 8% weathered timber barns!)
bool xMajor = abs(WN.x) > abs(WN.y);
float uCoord = xMajor ? WP.y : WP.x;
float vCoord = WP.z;

float3 wallTint = float3(1.16, 1.14, 1.08);
bool isChaletWood = (seed > 0.92);
if (seed < 0.32)      wallTint = float3(1.12, 1.13, 1.14); // Crisp Swiss white/cool-grey plaster
else if (seed < 0.65) wallTint = float3(1.18, 1.12, 1.02); // Warm Swiss cream stucco
else if (seed <= 0.92) wallTint = float3(1.06, 1.04, 0.98); // Soft stone-beige plaster

float3 baseCol;
float rough = 0.86;
if (isChaletWood)
{
    float plank = 0.78 + 0.22 * smoothstep(0.08, 0.22, frac(vCoord / 22.0));
    float woodVar = 0.90 + 0.10 * sin(uCoord * 0.012 + floor(vCoord / 22.0) * 3.1);
    baseCol = float3(0.40, 0.28, 0.19) * plank * woodVar * lerp(0.88, 1.08, StuccoCol.r);
    rough = 0.82;
}
else
{
    baseCol = saturate(pow(max(StuccoCol, 0.001), 0.96) * wallTint * lerp(0.88, 1.05, grimeN));
}

float storyH = 325.0;
float bayW = 285.0;
float2 winIdx = floor(float2(uCoord / bayW, vCoord / storyH));
float wHash = frac(sin(dot(winIdx + bCell * 7.3, float2(127.1, 311.7))) * 43758.5453);
float fu = frac(uCoord / bayW);
float fv = frac(vCoord / storyH);

if (fv < 0.04) return float4(StoneCol * 0.60, 0.88);
if (fv > 0.94) baseCol *= lerp(0.70, 1.0, (1.0 - fv) / 0.06);

bool hasWin = (wHash > 0.20);
bool inWin = hasWin && (fu > 0.29 && fu < 0.71 && fv > 0.27 && fv < 0.77);
bool inFrame = hasWin && (fu > 0.255 && fu < 0.745 && fv > 0.235 && fv < 0.805);
bool inSill = hasWin && (fu > 0.23 && fu < 0.77 && fv > 0.195 && fv <= 0.235);
bool inSillShadow = hasWin && (fu > 0.24 && fu < 0.76 && fv > 0.135 && fv <= 0.195);
bool inShutter = hasWin && ((fu > 0.11 && fu <= 0.255) || (fu >= 0.745 && fu < 0.89)) && (fv > 0.25 && fv < 0.79);

if (inWin)
{
    bool muntin = (abs(fu - 0.50) < 0.016) || (abs(fv - 0.52) < 0.020);
    if (muntin) return float4(float3(0.78, 0.78, 0.76), 0.48);

    float3 V = normalize(CP - WP);
    float vU = xMajor ? V.y : V.x;
    float vN = max(0.28, abs(dot(V, WN)));
    float2 pUV = float2((fu - 0.29) / 0.42, (fv - 0.27) / 0.50);
    float2 roomUV = pUV - float2(vU, V.z) * (0.28 / vN);

    float revealAO = smoothstep(0.0, 0.14, pUV.x) * smoothstep(1.0, 0.86, pUV.x) * smoothstep(1.0, 0.78, pUV.y);
    float3 roomWall = lerp(float3(0.04, 0.05, 0.06), float3(0.11, 0.10, 0.09), saturate(roomUV.y * 0.8));
    float blindLine = 0.52 + frac(wHash * 9.7) * 0.38;
    if (wHash > 0.55 && pUV.y > blindLine)
    {
        roomWall = lerp(roomWall, float3(0.28, 0.27, 0.25), 0.75);
    }
    return float4(roomWall * lerp(0.35, 1.0, revealAO), 0.06);
}
if (inFrame)
{
    float frameAO = (fv > 0.76) ? 0.62 : 0.94;
    return float4(float3(0.78, 0.78, 0.76) * frameAO, 0.55);
}
if (inSill) return float4(StoneCol * 0.74, 0.80);
if (inSillShadow) baseCol *= lerp(1.0, 0.62, (fv - 0.135) / 0.06);
if (inShutter && seed2 > 0.28)
{
    float3 shutCol = (seed > 0.65) ? float3(0.30, 0.12, 0.10) : ((seed > 0.32) ? float3(0.10, 0.21, 0.13) : float3(0.24, 0.18, 0.12));
    float slats = 0.74 + 0.26 * sin(fv * 105.0);
    return float4(shutCol * slats, 0.68);
}

return float4(baseCol, rough);
""")
    must_connect_expr(wpos, "", facade, "WP")
    must_connect_expr(cpos, "", facade, "CP")
    must_connect_expr(wnor, "", facade, "WN")
    must_connect_expr(s_stucco, "", facade, "StuccoCol")
    must_connect_expr(s_roof, "", facade, "RoofCol")
    must_connect_expr(s_rao, "", facade, "RoofAO")
    must_connect_expr(s_stone, "", facade, "StoneCol")
    must_connect_expr(snow_p, "", facade, "SnowP")

    b_col = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -280)
    b_col.set_editor_property("r", True); b_col.set_editor_property("g", True)
    b_col.set_editor_property("b", True); b_col.set_editor_property("a", False)
    must_connect_expr(facade, "", b_col, "")
    must_connect_prop(b_col, "", unreal.MaterialProperty.MP_BASE_COLOR)

    b_rgh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -120)
    b_rgh.set_editor_property("r", False); b_rgh.set_editor_property("g", False)
    b_rgh.set_editor_property("b", False); b_rgh.set_editor_property("a", True)
    must_connect_expr(facade, "", b_rgh, "")
    must_connect_prop(b_rgh, "", unreal.MaterialProperty.MP_ROUGHNESS)

    em_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -200, 120)
    em_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    em_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "WN", "SnowP"]))
    em_hlsl.set_editor_property("code", """
float nightGlow = saturate(SnowP.w);
if (nightGlow < 0.01 || WN.z > 0.34 || length(fwidth(WN.xy)) > 0.012) return float3(0.0, 0.0, 0.0);
float uCoord = (abs(WN.x) > abs(WN.y)) ? WP.y : WP.x;
float vCoord = WP.z;
float storyH = 325.0;
float bayW = 285.0;
float2 bCell = floor(WP.xy / 1800.0);
float2 winIdx = floor(float2(uCoord / bayW, vCoord / storyH));
float fu = frac(uCoord / bayW);
float fv = frac(vCoord / storyH);
bool inWin = (fu > 0.29 && fu < 0.71 && fv > 0.27 && fv < 0.77);
bool muntin = (abs(fu - 0.50) < 0.016) || (abs(fv - 0.52) < 0.020);
if (!inWin || muntin) return float3(0.0, 0.0, 0.0);
float h = frac(sin(dot(winIdx + bCell * 7.3, float2(127.1, 311.7))) * 43758.5453);
if (h < 0.46) return float3(0.0, 0.0, 0.0);
float3 warmCol = lerp(float3(1.0, 0.60, 0.22), float3(1.0, 0.84, 0.50), frac(h * 7.3));
return warmCol * lerp(0.65, 1.15, (fv - 0.27) / 0.50) * nightGlow * 3.8;
""")
    must_connect_expr(wpos, "", em_hlsl, "WP")
    must_connect_expr(wnor, "", em_hlsl, "WN")
    must_connect_expr(snow_p, "", em_hlsl, "SnowP")
    must_connect_prop(em_hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    nor_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -200, 460)
    nor_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    nor_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "WN", "StuccoN", "RoofN", "StoneN"]))
    nor_hlsl.set_editor_property("code", """
if (WN.z > 0.34) return normalize(float3(RoofN.xy * 1.45, RoofN.z));
if (length(fwidth(WN.xy)) > 0.012) return normalize(lerp(StuccoN, StoneN, 0.45));
float uCoord = (abs(WN.x) > abs(WN.y)) ? WP.y : WP.x;
float fu = frac(uCoord / 285.0);
float fv = frac(WP.z / 325.0);
if (fu > 0.29 && fu < 0.71 && fv > 0.27 && fv < 0.77) return float3(0.0, 0.0, 1.0);
if (fv < 0.04) return StoneN;
return normalize(float3(StuccoN.xy * 1.25, StuccoN.z));
""")
    must_connect_expr(wpos, "", nor_hlsl, "WP")
    must_connect_expr(wnor, "", nor_hlsl, "WN")
    must_connect_expr(s_snor, "", nor_hlsl, "StuccoN")
    must_connect_expr(s_rnor, "", nor_hlsl, "RoofN")
    must_connect_expr(s_stnor, "", nor_hlsl, "StoneN")
    must_connect_prop(nor_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhotoV2] Upgraded weathered Swiss village architecture: {path}")


def tune_photographic_foliage_tints():
    """
    Tunes 3D meadow grass & broadleaf tree canopies to natural Swiss sage/olive-chlorophyll tones
    matching real Mittelland crops & beech woodlands!
    """
    inst_tints = {
        "/Game/AlpenRide/Materials/FoliageInstances/MI_Grass1": (0.94, 1.06, 0.56),
        "/Game/AlpenRide/Materials/FoliageInstances/MI_Grass2": (0.96, 1.08, 0.58),
        "/Game/AlpenRide/Materials/FoliageInstances/MI_Fern": (0.78, 0.98, 0.56),
        "/Game/AlpenRide/Materials/FoliageInstances/MI_Broadleaf1Leaves": (0.64, 0.86, 0.48),
        "/Game/AlpenRide/Materials/FoliageInstances/MI_Broadleaf2Leaves": (0.68, 0.90, 0.52),
        "/Game/AlpenRide/Materials/FoliageInstances/MI_FirTwig": (0.64, 0.86, 0.54),
    }
    for mi_path, rgb in inst_tints.items():
        mic = unreal.load_asset(mi_path)
        if mic:
            mat_lib.set_material_instance_vector_parameter_value(
                mic, "TintColor", unreal.LinearColor(rgb[0], rgb[1], rgb[2], 1.0))
            mat_lib.update_material_instance(mic)
            eal.save_asset(mi_path, only_if_is_dirty=False)
            unreal.log(f"[AlpenPhotoV2] Updated TintColor on {mi_path} -> {rgb}")


def main():
    mpc = unreal.load_asset(f"{DEST}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather!")
    upgrade_sunbleached_swiss_asphalt(mpc)
    upgrade_photographic_swiss_terrain(mpc)
    upgrade_seamless_road_verge(mpc)
    upgrade_weathered_swiss_buildings(mpc)
    tune_photographic_foliage_tints()
    unreal.log("[AlpenPhotoV2] === ALL 5 PHOTOGRAPHIC REALISM SHADERS UPGRADED! ===")


if __name__ == "__main__":
    main()
