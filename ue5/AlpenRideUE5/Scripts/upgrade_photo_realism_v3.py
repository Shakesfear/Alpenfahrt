import unreal

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

DEST = "/Game/AlpenRide/Materials"
FOLIAGE_INST_DIR = "/Game/AlpenRide/Materials/FoliageInstances"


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


def ensure_mpc_region_params():
    mpc_path = f"{DEST}/MPC_AlpenWeather"
    mpc = unreal.load_asset(mpc_path)
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather!")
    vec_params = list(mpc.get_editor_property("vector_parameters"))
    has_region = any(str(vp.get_editor_property("parameter_name")) == "RegionParams" for vp in vec_params)
    if not has_region:
        rp = unreal.CollectionVectorParameter()
        rp.set_editor_property("parameter_name", "RegionParams")
        rp.set_editor_property("default_value", unreal.LinearColor(500.0, 500.0, 0.0, 0.0))
        vec_params.append(rp)
        mpc.set_editor_property("vector_parameters", vec_params)
        eal.save_asset(mpc_path, only_if_is_dirty=False)
        unreal.log("[AlpenPhotoV3] Added RegionParams vector parameter to MPC_AlpenWeather!")
    return mpc


def upgrade_gis_landcover_terrain(mpc):
    """
    Upgrades M_SwissTerrainDetail (#4 & #5):
    - Samples BOTH Overlay0 (10cm SWISSIMAGE orthophoto) AND Overlay1 (official swisstopo GIS
      Landcover PNG mask: R=Forest, G=Road|Building, B=RockScree(1.0)/Water(0.5), 0=Open Meadow/Crops)!
    - Drives exact summer beech/spruce woodland canopy on GIS Forest masks (Lägern!),
      Voronoi agricultural crop parcels (pasture, hay, clover, golden wheat furrows) on GIS Open Fields,
      clean crisp neutral orthophoto on GIS Urban/Road, and alpine grey granite on GIS RockScree!
    - Smoothly falls back to v2 photographic color heuristic outside Overlay1 coverage (z < 12).
    """
    mat, path = get_or_create_material("M_SwissTerrainDetail")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("tangent_space_normal", False)

    fn_sample = unreal.load_asset("/CesiumForUnreal/Materials/MaterialFunctions/MF_CesiumSampleRasterOverlay")
    fb_grass = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")

    # Overlay0: Official 10cm SWISSIMAGE aerial orthophoto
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

    # Overlay1: Official swisstopo GIS Landcover PNG Mask (R=Forest, G=Road|Building, B=Rock/Water, A=1 when valid!)
    ov1_call = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMaterialFunctionCall, -960, -360)
    ov1_call.set_material_function(fn_sample)
    ov1_tex = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureObjectParameter, -1380, -340)
    ov1_tex.set_editor_property("parameter_name", "Overlay1_Texture")
    if fb_grass:
        ov1_tex.texture = fb_grass
    ov1_ts = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -1380, -180)
    ov1_ts.set_editor_property("parameter_name", "Overlay1_TranslationScale")
    # Default (0,0,0,0) -> MF_CesiumSampleRasterOverlay returns Alpha=0 until Cesium binds a live Overlay1 tile!
    ov1_ts.set_editor_property("default_value", unreal.LinearColor(0.0, 0.0, 0.0, 0.0))
    ov1_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -1380, -20)
    ov1_uv.set_editor_property("parameter_name", "Overlay1_TextureCoordinateIndex")
    ov1_uv.set_editor_property("default_value", 1.0)
    must_connect_expr(ov1_tex, "", ov1_call, "Texture")
    must_connect_expr(ov1_ts, "RGBA", ov1_call, "TranslationAndScale")
    must_connect_expr(ov1_uv, "", ov1_call, "TextureCoordinateIndex")

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1380, 140)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1380, 260)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -1380, 380)

    rock_d   = unreal.load_asset("/Game/AlpenRide/Textures/rock_face_03/T_Diff")
    rock_n   = unreal.load_asset("/Game/AlpenRide/Textures/rock_face_03/T_Normal")
    grass_d  = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    grass_n  = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")
    soil_d   = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Diff")
    soil_n   = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Normal")
    aerial_d = unreal.load_asset("/Game/AlpenRide/Textures/aerial_grass_rock/T_Diff")
    aerial_n = unreal.load_asset("/Game/AlpenRide/Textures/aerial_grass_rock/T_Normal")

    uv_gen = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1020, 160)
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

    uv_gen2 = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1020, 320)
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

    rock_uv  = mask_rg(uv_gen, -780, -40)
    grass_uv = mask_ba(uv_gen, -780, 80)
    soil_uv  = mask_rg(uv_gen2, -780, 200)
    macro_uv = mask_ba(uv_gen2, -780, 320)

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

    snow_param = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -560, -560)
    snow_param.set_editor_property("collection", mpc)
    snow_param.set_editor_property("parameter_name", "SnowParams")

    albedo_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -180)
    albedo_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    albedo_hlsl.set_editor_property("description", "SwissGisLandcoverTerrainV3")
    albedo_hlsl.set_editor_property("inputs", make_custom_inputs([
        "WP", "CP", "WN", "OrthoCol", "LandcoverCol", "RockCol", "GrassCol", "SoilCol", "MacroCol", "SnowParams"
    ]))
    albedo_hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);

float n1 = frac(sin(dot(floor(WP.xy / 320.0), float2(127.1, 311.7))) * 43758.5453);
float nMacro = sin(WP.x * 0.00018) * cos(WP.y * 0.00021) + 0.5 * sin((WP.x + WP.y) * 0.00045);
float nMeadow = 0.5 + 0.5 * sin(WP.x * 0.0009 + sin(WP.y * 0.0007) * 2.2) * cos(WP.y * 0.0008);
float nPatch = 0.5 + 0.5 * sin(WP.x * 0.00028 - WP.y * 0.00031) * cos(WP.y * 0.00024 + WP.x * 0.00019);
float strata = 0.86 + 0.28 * sin(WP.z * 0.016 + sin(WP.x * 0.0035) * 2.4);

// 0. Clean 10cm SWISSIMAGE Orthophoto Calibration
float3 rawOrtho = pow(max(OrthoCol.rgb, 0.001), 1.08) * 1.02;
float orthoLum = dot(rawOrtho, float3(0.299, 0.587, 0.114));
float maxC = max(rawOrtho.r, max(rawOrtho.g, rawOrtho.b));
float minC = min(rawOrtho.r, min(rawOrtho.g, rawOrtho.b));
float chroma = maxC - minC;

// Decode Official swisstopo GIS Landcover PNG (Overlay1: A=1 when loaded, R=Forest, G=Road|Building, B=RockScree/Water)
float hasGis = smoothstep(0.45, 0.65, LandcoverCol.a);
float gisForest    = saturate(LandcoverCol.r) * hasGis;
float gisUrbanRoad = saturate(LandcoverCol.g) * hasGis;
float gisRockScree = smoothstep(0.74, 0.92, LandcoverCol.b) * hasGis;
float gisWater     = smoothstep(0.28, 0.44, LandcoverCol.b) * smoothstep(0.74, 0.58, LandcoverCol.b) * hasGis;
float gisOpenField = hasGis * saturate(1.0 - max(gisForest, max(gisUrbanRoad, max(gisRockScree, gisWater))));

// Fallback color-heuristics (used gracefully at z < 12 beyond Overlay1 coverage)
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

// Combine official GIS mask with seamless far-distance fallback!
float forestMask = lerp(heurForest, gisForest * notBrightSnow, hasGis);
float urbanMask  = lerp(0.0, gisUrbanRoad, hasGis);
float openFieldMask = lerp(saturate(max(heurGreen, heurDormant)) * (1.0 - heurForest), gisOpenField * notRedRoof * notBrightSnow * gentleLand, hasGis);

// 1. Voronoi Swiss Agricultural Crop Parcel Mosaic (#5: pasture, clover, hay, ripening summer wheat furrows!)
float2 pGrid = WP.xy / 9500.0;
float2 pCell = floor(pGrid);
float2 pFrac = frac(pGrid);
float bestD = 8.0;
float parcelId = 0.5;
float parcelAng = 0.0;
for (int oy = -1; oy <= 1; ++oy)
{
    for (int ox = -1; ox <= 1; ++ox)
    {
        float2 nb = pCell + float2(ox, oy);
        float h1 = frac(sin(dot(nb, float2(127.1, 311.7))) * 43758.5453);
        float h2 = frac(sin(dot(nb, float2(269.5, 183.3))) * 43758.5453);
        float2 pt = float2(ox, oy) + float2(0.18 + 0.64 * h1, 0.18 + 0.64 * h2);
        float d = dot(pt - pFrac, pt - pFrac);
        if (d < bestD)
        {
            bestD = d;
            parcelId = h1;
            parcelAng = h2 * 3.14159;
        }
    }
}
float2 rowDir = float2(cos(parcelAng), sin(parcelAng));
float furrow = 0.93 + 0.07 * sin(dot(WP.xy, rowDir) * 0.018);

float3 lushPasture   = float3(0.115, 0.228, 0.076); // Deep green Swiss clover pasture
float3 sageCropField = float3(0.148, 0.242, 0.088); // Summer Mittelland meadow
float3 sunlitHay     = float3(0.195, 0.268, 0.098); // Sun-warmed hayfield
float3 ripeningWheat = float3(0.245, 0.255, 0.112); // Occasional golden-sage summer grain parcel
float3 parcelBase = (parcelId < 0.34) ? lushPasture
                  : ((parcelId < 0.68) ? sageCropField
                  : ((parcelId < 0.88) ? sunlitHay : ripeningWheat));
float lumScale = clamp(orthoLum * 2.35, 0.36, 1.44);
float3 cropFieldCol = lerp(parcelBase, sageCropField, 0.28) * lumScale * furrow * lerp(0.92, 1.08, nMeadow);

// 2. Lush Summer Swiss Beech & Spruce Woodland Canopy (exact on GIS Forest polygons like Lägern!)
float canopyDome1 = 0.5 + 0.5 * sin(WP.x * 0.0032 + sin(WP.y * 0.0035) * 2.6) * cos(WP.y * 0.0028 - WP.x * 0.0021);
float canopyDome2 = 0.5 + 0.5 * sin(WP.x * 0.0095 - WP.y * 0.0088) * cos(WP.y * 0.0102 + WP.x * 0.0074);
float canopyClump = 0.62 + 0.68 * (canopyDome1 * 0.65 + canopyDome2 * 0.35);
float3 summerBeechCol = lerp(float3(0.052, 0.108, 0.040), float3(0.118, 0.200, 0.068), canopyDome1 * 0.72 + nMeadow * 0.28) * canopyClump;
float3 forestCol = lerp(float3(rawOrtho.r * 0.68, rawOrtho.g * 0.96, rawOrtho.b * 0.66), summerBeechCol, 0.76);

// Blend landcover classes cleanly — Urban/Road stays 100% crisp neutral rawOrtho!
float3 ortho = rawOrtho;
ortho = lerp(ortho, cropFieldCol, openFieldMask * (1.0 - urbanMask) * 0.84);
ortho = lerp(ortho, forestCol, forestMask * (1.0 - urbanMask) * 0.92);
ortho = lerp(ortho, float3(0.05, 0.16, 0.22), gisWater * 0.55);

// 3. Multi-Scale 4K Ground Micro-Detail (turf/soil grain out to 680m!)
float macroFade = saturate((680.0 - distM) / 420.0);
float nearFade = saturate((165.0 - distM) / 115.0);
float vegMask = saturate(max(openFieldMask, forestMask)) * (1.0 - urbanMask) * (1.0 - gisRockScree);

float3 grassTex = pow(max(GrassCol, 0.001), 1.08);
float3 soilTex = pow(max(SoilCol, 0.001), 1.12);
float3 nearTex = lerp(soilTex, grassTex, vegMask);
float3 macroTex = pow(max(MacroCol, 0.001), 1.08);

float nearDet = clamp(dot(nearTex, float3(0.29, 0.57, 0.14)) * 2.35, 0.54, 1.54);
float macroDet = clamp(dot(macroTex, float3(0.29, 0.57, 0.14)) * 2.20, 0.62, 1.46);
float3 detailed = ortho * lerp(1.0, macroDet, macroFade * 0.68 * (1.0 - urbanMask * 0.65))
                        * lerp(1.0, nearDet, nearFade * 0.72 * (1.0 - urbanMask * 0.75));

// Natural summer Swiss green-sage foreground turf (strictly excluded from GIS urban/roads & scree!)
float3 sageTurfTint = lerp(float3(0.32, 0.54, 0.20), float3(0.42, 0.64, 0.24), nMeadow) * furrow;
float3 coolEarthTint = float3(0.48, 0.48, 0.45);
float3 richNear = lerp(soilTex * coolEarthTint, grassTex * sageTurfTint, vegMask);
detailed = lerp(detailed, lerp(detailed, richNear, 0.62), nearFade * (1.0 - urbanMask * 0.90));

// 4. Steep Alpine Granite Cliffs & GIS Rock/Scree (4K rock_face_03 triplanar + crevice moss!)
float cliffFade = saturate((550.0 - distM) / 340.0);
float cliffMask = saturate(max(smoothstep(0.15, 0.32, slope + (n1 - 0.5) * 0.04), gisRockScree * 0.85)) * cliffFade;
float3 orthoTint = lerp(float3(0.50, 0.51, 0.50), rawOrtho / max(orthoLum, 0.15), 0.22);
float3 alpineCliff = pow(max(RockCol, 0.001), 1.10) * strata * orthoTint * 0.92;
float mossCrevice = smoothstep(0.28, 0.72, GrassCol.g - GrassCol.r * 0.60) * smoothstep(0.40, 0.14, slope) * (1.0 - gisRockScree);
alpineCliff = lerp(alpineCliff, grassTex * float3(0.34, 0.52, 0.24), mossCrevice * 0.58);

float3 finalCol = lerp(detailed, alpineCliff, cliffMask);
float baseRough = lerp(0.92, 0.76, clamp(nearDet * 0.5, 0.0, 1.0) * nearFade);
float finalRough = lerp(baseRough, 0.80, cliffMask);

// 5. Live Swiss Winter Mountain Snowline (MPC_AlpenWeather.SnowParams)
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
    must_connect_expr(ov0_call, "", albedo_hlsl, "OrthoCol")
    must_connect_expr(ov1_call, "", albedo_hlsl, "LandcoverCol")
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
    nor_hlsl.set_editor_property("description", "SwissPhotoMultiScaleNormalWSV3")
    nor_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "WN", "RockNor", "GrassNor", "SoilNor", "MacroNor"]))
    nor_hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);
float cliffFade = saturate((450.0 - distM) / 280.0);
float cliffMask = smoothstep(0.15, 0.32, slope) * cliffFade;
float nearFade = saturate((190.0 - distM) / 135.0);
float macroFade = saturate((2400.0 - distM) / 1500.0);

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

float2 groundN = (GrassNor.xy * 0.72 + SoilNor.xy * 0.28) * (1.28 * nearFade) + MacroNor.xy * (0.85 * macroFade);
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
    unreal.log(f"[AlpenPhotoV3] Upgraded GIS-Overlay1 + Voronoi crop-parcel terrain shader: {path}")


def upgrade_regional_swiss_buildings(mpc):
    """
    Upgrades M_SwissBuildings3D (#6):
    - Daylight-gated sky-bounce ambient fill on vertical walls (eliminates overly dark shadow-side
      facades in Koblenz/Rekingen while staying 100% dark at night with warm lit windows!)
    - Authentic regional Swiss architecture presets driven by real altitude (RegionParams.x + WP.z*0.01):
        * < 900m (Mittelland): crisp off-white/cream plaster + terracotta/clay/slate roofs + painted shutters
        * 900..1650m (Alpine Valleys): stone plinth + weathered larch timber chalets + carved balcony rails
        * >= 1650m (High Alpine / Engadin / Gotthard): thick whitewashed stone, deep splayed windows & gneiss roofs!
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

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1450, -320)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1450, -180)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -1450, -40)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1450, 100)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")
    region_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1450, 240)
    region_p.set_editor_property("collection", mpc)
    region_p.set_editor_property("parameter_name", "RegionParams")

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
    facade.set_editor_property("description", "SwissRegionalArchitectureV3")
    facade.set_editor_property("inputs", make_custom_inputs([
        "WP", "CP", "WN", "StuccoCol", "RoofCol", "RoofAO", "StoneCol", "SnowP", "RegionP"
    ]))
    facade.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float distSoft = smoothstep(320.0, 1250.0, distM);
float altM = RegionP.x + WP.z * 0.01;
bool isAlpineZone = (altM >= 900.0 && altM < 1650.0);
bool isHighAlpine = (altM >= 1650.0);

float2 bCell = floor(WP.xy / 1800.0);
float seed = frac(sin(dot(bCell, float2(127.1, 311.7))) * 43758.5453);
float seed2 = frac(sin(dot(bCell, float2(269.5, 183.3))) * 43758.5453);
float grimeN = 0.5 + 0.5 * sin(WP.x * 0.004 + sin(WP.y * 0.005) * 1.7) * cos(WP.z * 0.006);

// 1. Regional Swiss Roofs (Mittelland weathered terracotta/clay -> Alpine dark slate -> High-Alpine grey gneiss stone slabs!)
if (WN.z > 0.34)
{
    float3 roofTint;
    if (isHighAlpine)
    {
        roofTint = (seed > 0.35) ? float3(0.24, 0.25, 0.27) : float3(0.32, 0.30, 0.28); // Heavy Gotthard/Engadin granite gneiss slabs
    }
    else if (isAlpineZone)
    {
        roofTint = (seed > 0.38) ? float3(0.21, 0.22, 0.24) : float3(0.38, 0.23, 0.17); // Alpine dark slate & aged brown shingles
    }
    else
    {
        roofTint = float3(0.48, 0.25, 0.17); // Mittelland weathered terracotta
        if (seed > 0.72)      roofTint = float3(0.22, 0.23, 0.25);
        else if (seed > 0.42) roofTint = float3(0.36, 0.22, 0.16);
    }

    float tileAO = lerp(0.55, 1.06, clamp(RoofAO.r, 0.2, 1.0));
    float3 rCol = pow(max(RoofCol, 0.001), 1.12) * roofTint * tileAO * lerp(0.84, 1.06, grimeN);
    float rLum = dot(rCol, float3(0.30, 0.59, 0.11));
    rCol = lerp(rCol, float3(rLum, rLum, rLum * 1.04), distSoft * 0.38);
    float roofRough = (seed > 0.55 || isAlpineZone || isHighAlpine) ? 0.62 : 0.74;

    float aboveSnow = smoothstep(-2000.0, 10000.0, WP.z - SnowP.x) * saturate(SnowP.y);
    float roofSnow = aboveSnow * smoothstep(0.34, 0.65, WN.z) * 0.92;
    rCol = lerp(rCol, float3(0.87, 0.91, 0.97), roofSnow);
    roofRough = lerp(roofRough, 0.42, roofSnow);
    return float4(rCol, roofRough);
}

// 2. Curved farm silos / round towers
float curv = length(fwidth(WN.xy));
if (curv > 0.012)
{
    float band = 0.90 + 0.10 * sin(WP.z * 0.08);
    float3 siloCol = lerp(StuccoCol * float3(0.68, 0.68, 0.65), StoneCol * 0.74, 0.35) * band * lerp(0.82, 1.04, grimeN);
    return float4(siloCol, 0.88);
}

// 3. Regional Swiss Facades (Mittelland Plaster, Alpine Larch Chalets with Balconies, High-Alpine Thick Stone!)
bool xMajor = abs(WN.x) > abs(WN.y);
float uCoord = xMajor ? WP.y : WP.x;
float vCoord = WP.z;

float storyH = isHighAlpine ? 305.0 : 325.0;
float bayW = isHighAlpine ? 310.0 : 285.0;
float2 winIdx = floor(float2(uCoord / bayW, vCoord / storyH));
float wHash = frac(sin(dot(winIdx + bCell * 7.3, float2(127.1, 311.7))) * 43758.5453);
float fu = frac(uCoord / bayW);
float fv = frac(vCoord / storyH);

bool isChaletWood = isAlpineZone ? (seed > 0.34) : (isHighAlpine ? (seed > 0.86) : (seed > 0.90));
float3 baseCol;
float rough = 0.85;

if (isChaletWood)
{
    // Sun-tanned Alpine larch horizontal log planks
    float plank = 0.78 + 0.22 * smoothstep(0.08, 0.22, frac(vCoord / 21.0));
    float woodVar = 0.90 + 0.10 * sin(uCoord * 0.012 + floor(vCoord / 21.0) * 3.1);
    float3 larchCol = (seed2 > 0.5) ? float3(0.42, 0.27, 0.16) : float3(0.34, 0.23, 0.15);
    baseCol = larchCol * plank * woodVar * lerp(0.88, 1.08, StuccoCol.r);
    rough = 0.82;
}
else if (isHighAlpine)
{
    // Engadin / Gotthard thick whitewashed granite masonry
    float3 stoneBase = lerp(StoneCol * float3(0.88, 0.87, 0.84), StuccoCol * float3(1.12, 1.10, 1.04), (seed > 0.42) ? 0.72 : 0.22);
    baseCol = saturate(stoneBase * lerp(0.86, 1.04, grimeN));
    rough = 0.90;
}
else
{
    float3 wallTint = float3(1.16, 1.14, 1.08);
    if (seed < 0.32)      wallTint = float3(1.12, 1.13, 1.14);
    else if (seed < 0.65) wallTint = float3(1.18, 1.12, 1.02);
    else                  wallTint = float3(1.06, 1.04, 0.98);
    baseCol = saturate(pow(max(StuccoCol, 0.001), 0.96) * wallTint * lerp(0.88, 1.05, grimeN));
}

// Stone plinth band & alpine chalet carved wooden balcony rail!
if (fv < 0.045) return float4(StoneCol * 0.62, 0.88);
if (isChaletWood && fv >= 0.045 && fv < 0.21)
{
    float baluster = smoothstep(0.32, 0.48, abs(frac(uCoord / 18.0) - 0.5));
    float topRail = smoothstep(0.18, 0.21, fv);
    float3 balCol = lerp(float3(0.28, 0.17, 0.10), float3(0.46, 0.30, 0.18), max(baluster * 0.75, topRail));
    return float4(balCol, 0.80);
}
if (fv > 0.94) baseCol *= lerp(0.72, 1.0, (1.0 - fv) / 0.06);

float winMargin = isHighAlpine ? 0.33 : 0.29;
bool hasWin = (wHash > 0.20);
bool inWin = hasWin && (fu > winMargin && fu < (1.0 - winMargin) && fv > 0.28 && fv < 0.76);
bool inFrame = hasWin && (fu > (winMargin - 0.035) && fu < (1.0 - winMargin + 0.035) && fv > 0.24 && fv < 0.80);
bool inSill = hasWin && (fu > (winMargin - 0.06) && fu < (1.0 - winMargin + 0.06) && fv > 0.20 && fv <= 0.24);
bool inSillShadow = hasWin && (fu > (winMargin - 0.05) && fu < (1.0 - winMargin + 0.05) && fv > 0.14 && fv <= 0.20);
bool inShutter = hasWin && ((fu > 0.11 && fu <= (winMargin - 0.035)) || (fu >= (1.0 - winMargin + 0.035) && fu < 0.89)) && (fv > 0.25 && fv < 0.79);

if (inWin)
{
    bool muntin = (abs(fu - 0.50) < 0.016) || (abs(fv - 0.52) < 0.020);
    if (muntin) return float4(float3(0.78, 0.78, 0.76), 0.48);

    float3 V = normalize(CP - WP);
    float vU = xMajor ? V.y : V.x;
    float vN = max(0.28, abs(dot(V, WN)));
    float2 pUV = float2((fu - winMargin) / (1.0 - 2.0 * winMargin), (fv - 0.28) / 0.48);
    float2 roomUV = pUV - float2(vU, V.z) * (0.28 / vN);

    float revealAO = smoothstep(0.0, 0.16, pUV.x) * smoothstep(1.0, 0.84, pUV.x) * smoothstep(1.0, 0.78, pUV.y);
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
    float frameAO = (fv > 0.76) ? 0.64 : 0.94;
    return float4(float3(0.78, 0.78, 0.76) * frameAO, 0.55);
}
if (inSill) return float4(StoneCol * 0.74, 0.80);
if (inSillShadow) baseCol *= lerp(1.0, 0.62, (fv - 0.14) / 0.06);
if (inShutter && seed2 > 0.28 && !isHighAlpine)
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
    must_connect_expr(region_p, "", facade, "RegionP")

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

    # Emissive: Daylight-gated shadow-side sky-bounce GI fill (#6!) + warm alpine night windows!
    em_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -120, 140)
    em_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    em_hlsl.set_editor_property("description", "SwissBuildingSkyFillAndNightWindows")
    em_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "WN", "SnowP", "FacadeRGB"]))
    em_hlsl.set_editor_property("code", """
float nightGlow = saturate(SnowP.w);
float daylight = 1.0 - nightGlow;
float isWall = smoothstep(0.36, 0.16, abs(WN.z));

// Subtle cool-sky & warm-ground daylight GI bounce lift on shadowed Swiss plaster/timber walls (0 at night!)
float3 skyFill = FacadeRGB * float3(0.115, 0.125, 0.140) * daylight * isWall;

if (nightGlow < 0.01 || WN.z > 0.34 || length(fwidth(WN.xy)) > 0.012)
{
    return skyFill;
}

float uCoord = (abs(WN.x) > abs(WN.y)) ? WP.y : WP.x;
float vCoord = WP.z;
float storyH = 325.0;
float bayW = 285.0;
float2 bCell = floor(WP.xy / 1800.0);
float2 winIdx = floor(float2(uCoord / bayW, vCoord / storyH));
float fu = frac(uCoord / bayW);
float fv = frac(vCoord / storyH);
bool inWin = (fu > 0.29 && fu < 0.71 && fv > 0.28 && fv < 0.76);
bool muntin = (abs(fu - 0.50) < 0.016) || (abs(fv - 0.52) < 0.020);
if (!inWin || muntin) return skyFill;

float h = frac(sin(dot(winIdx + bCell * 7.3, float2(127.1, 311.7))) * 43758.5453);
if (h < 0.46) return skyFill;
float3 warmCol = lerp(float3(1.0, 0.60, 0.22), float3(1.0, 0.84, 0.50), frac(h * 7.3));
return skyFill + warmCol * lerp(0.65, 1.15, (fv - 0.28) / 0.48) * nightGlow * 3.8;
""")
    must_connect_expr(wpos, "", em_hlsl, "WP")
    must_connect_expr(wnor, "", em_hlsl, "WN")
    must_connect_expr(snow_p, "", em_hlsl, "SnowP")
    must_connect_expr(b_col, "", em_hlsl, "FacadeRGB")
    must_connect_prop(em_hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    bnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 560)
    bnor.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    bnor.set_editor_property("inputs", make_custom_inputs(["WN", "StuccoN", "RoofN", "StoneN"]))
    bnor.set_editor_property("code", """
if (WN.z > 0.34) return normalize(float3(RoofN.xy * 1.4, RoofN.z));
return normalize(lerp(StuccoN, StoneN, 0.25));
""")
    must_connect_expr(wnor, "", bnor, "WN")
    must_connect_expr(s_snor, "", bnor, "StuccoN")
    must_connect_expr(s_rnor, "", bnor, "RoofN")
    must_connect_expr(s_stnor, "", bnor, "StoneN")
    must_connect_prop(bnor, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhotoV3] Upgraded regional Swiss buildings + shadow-side sky-bounce GI: {path}")


def create_tunnel_bridge_and_veloland_materials():
    """Creates M_SwissTunnelConcrete, M_SwissTunnelLight, and M_VelolandSignRed (#3 & #5)."""
    # 1. M_SwissTunnelConcrete
    mat, path = get_or_create_material("M_SwissTunnelConcrete")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    stucco_d = unreal.load_asset("/Game/AlpenRide/Textures/white_stucco/T_Diff")
    stucco_n = unreal.load_asset("/Game/AlpenRide/Textures/white_stucco/T_Normal")
    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -680, -100)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -680, 120)
    sd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -420, -180)
    sd.texture = stucco_d; must_connect_expr(tc, "", sd, "UVs")
    sn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -420, 140)
    sn.texture = stucco_n; sn.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(tc, "", sn, "UVs")
    ch = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -120)
    ch.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    ch.set_editor_property("inputs", make_custom_inputs(["Tex", "WP"]))
    ch.set_editor_property("code", """
float formLine = 0.90 + 0.10 * smoothstep(0.02, 0.08, frac(WP.z / 95.0));
float damp = 0.82 + 0.18 * sin(WP.x * 0.008 + WP.y * 0.009) * cos(WP.z * 0.011);
return Tex.rgb * float3(0.46, 0.47, 0.46) * formLine * damp;
""")
    must_connect_expr(sd, "", ch, "Tex")
    must_connect_expr(wpos, "", ch, "WP")
    must_connect_prop(ch, "", unreal.MaterialProperty.MP_BASE_COLOR)
    must_connect_prop(sn, "", unreal.MaterialProperty.MP_NORMAL)
    rgh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 60, 80)
    rgh.set_editor_property("r", 0.84)
    must_connect_prop(rgh, "", unreal.MaterialProperty.MP_ROUGHNESS)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhotoV3] Created tunnel/bridge concrete shader: {path}")

    # 2. M_SwissTunnelLight (warm emissive ceiling strip casting Lumen GI!)
    mat, path = get_or_create_material("M_SwissTunnelLight")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    em = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -200, 0)
    em.set_editor_property("constant", unreal.LinearColor(11.0, 8.6, 5.2, 1.0))
    must_connect_prop(em, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhotoV3] Created warm emissive tunnel luminaire: {path}")

    # 3. M_VelolandSignRed (official Swiss Veloland cycling route signpost!)
    mat, path = get_or_create_material("M_VelolandSignRed")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -520, 0)
    vh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, 0)
    vh.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    vh.set_editor_property("inputs", make_custom_inputs(["UV"]))
    vh.set_editor_property("code", """
// Official Swiss Veloland Schweiz burgundy-red plate with crisp white border & bike badge
float border = step(0.08, UV.x) * step(0.08, 1.0 - UV.x) * step(0.10, UV.y) * step(0.10, 1.0 - UV.y);
float whiteBand = step(0.22, UV.x) * step(UV.x, 0.78) * step(0.42, UV.y) * step(UV.y, 0.58);
float3 swissVeloRed = float3(0.56, 0.04, 0.08);
float3 col = lerp(float3(0.92, 0.93, 0.94), swissVeloRed, border);
return lerp(col, float3(0.94, 0.95, 0.96), whiteBand * 0.85);
""")
    must_connect_expr(tc, "", vh, "UV")
    must_connect_prop(vh, "", unreal.MaterialProperty.MP_BASE_COLOR)
    vr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 60, 80)
    vr.set_editor_property("r", 0.30)
    must_connect_prop(vr, "", unreal.MaterialProperty.MP_ROUGHNESS)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhotoV3] Created Veloland Schweiz cycling signpost shader: {path}")


def enable_orchard_tree_nanite_and_material():
    """Enables Nanite + ISM usage on tree_small_02 (village orchard trees!) (#5)."""
    mesh_path = "/Game/AlpenRide/Foliage/tree_small_02/tree_small_02_1k/StaticMeshes/tree_small_02_1k"
    mesh = unreal.load_asset(mesh_path)
    if mesh:
        ns = mesh.get_editor_property("nanite_settings")
        ns.set_editor_property("enabled", True)
        mesh.set_editor_property("nanite_settings", ns)
        b = mesh.get_bounding_box()
        unreal.log(f"[AlpenPhotoV3] Enabled Nanite on tree_small_02_1k! Bounds Min=({b.min.x:.1f},{b.min.y:.1f},{b.min.z:.1f}) Max=({b.max.x:.1f},{b.max.y:.1f},{b.max.z:.1f})")
        eal.save_asset(mesh_path, only_if_is_dirty=False)

    mat_dir = "/Game/AlpenRide/Foliage/tree_small_02/tree_small_02_1k/Materials"
    for nm in ["tree_small_02_branches", "tree_small_02_leaves", "tree_small_02_trunk"]:
        mp = f"{mat_dir}/{nm}"
        m = unreal.load_asset(mp)
        if m:
            try:
                m.set_editor_property("used_with_instanced_static_meshes", True)
                m.set_editor_property("used_with_nanite", True)
                mat_lib.recompile_material(m)
                eal.save_asset(mp, only_if_is_dirty=False)
                unreal.log(f"[AlpenPhotoV3] Enabled Nanite + ISM flags on {mp}")
            except Exception as exc:
                unreal.log_warning(f"[AlpenPhotoV3] Could not set flags on {mp}: {exc}")

    # Create MI_OrchardLeaves from M_AlpenFoliageRGBA + bind all 3 slots on tree_small_02_1k with Nanite-safe masters!
    rgba_master = unreal.load_asset(f"{DEST}/M_AlpenFoliageRGBA")
    opaque_master = unreal.load_asset(f"{DEST}/M_AlpenFoliageOpaque")
    bark_master = unreal.load_asset(f"{DEST}/M_AlpenBarkOpaque") or opaque_master
    tex_root = "/Game/AlpenRide/Foliage/tree_small_02/tree_small_02_1k/Textures"
    leaf_tex = unreal.load_asset(f"{tex_root}/tree_small_02_leaves_diff-tree_small_02_leaves_alpha")
    leaf_nor = unreal.load_asset(f"{tex_root}/tree_small_02_leaves_nor_gl")
    trunk_tex = unreal.load_asset(f"{tex_root}/tree_small_02_diff")
    trunk_nor = unreal.load_asset(f"{tex_root}/tree_small_02_nor_gl")
    branch_tex = unreal.load_asset(f"{tex_root}/tree_small_02_branch_diff")
    branch_nor = unreal.load_asset(f"{tex_root}/tree_small_02_branch_nor_gl")

    def make_orchard_mi(mi_name, parent, diff_t, nor_t, tint):
        if not parent or not diff_t:
            return None
        mi_path = f"{FOLIAGE_INST_DIR}/{mi_name}"
        if eal.does_asset_exist(mi_path):
            mic = unreal.load_asset(mi_path)
        else:
            mic = asset_tools.create_asset(mi_name, FOLIAGE_INST_DIR, unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew())
        if mic:
            mic.set_editor_property("parent", parent)
            mat_lib.set_material_instance_texture_parameter_value(mic, "AlbedoTex", diff_t)
            if nor_t:
                mat_lib.set_material_instance_texture_parameter_value(mic, "NormalTex", nor_t)
            mat_lib.set_material_instance_vector_parameter_value(mic, "TintColor", unreal.LinearColor(tint[0], tint[1], tint[2], 1.0))
            mat_lib.update_material_instance(mic)
            eal.save_asset(mi_path, only_if_is_dirty=False)
            unreal.log(f"[AlpenPhotoV3] Saved Nanite-safe orchard MI: {mi_path}")
        return mic

    mi_leaves = make_orchard_mi("MI_OrchardLeaves", rgba_master, leaf_tex, leaf_nor, (0.72, 0.94, 0.50))
    # Use opaque bark master (NOT TwoSidedFoliage green SSS!) for trunk and branch slots
    mi_trunk = make_orchard_mi("MI_OrchardTrunk", bark_master, trunk_tex, trunk_nor, (0.95, 0.92, 0.88))
    mi_branch = make_orchard_mi("MI_OrchardBranches", bark_master, branch_tex, branch_nor, (0.94, 0.92, 0.88))

    if mesh:
        mats = mesh.get_editor_property("static_materials")
        for sm in mats:
            sname = str(sm.get_editor_property("material_slot_name")).lower()
            if "leave" in sname and mi_leaves:
                sm.set_editor_property("material_interface", mi_leaves)
            elif "branch" in sname and mi_branch:
                sm.set_editor_property("material_interface", mi_branch)
            elif "trunk" in sname and mi_trunk:
                sm.set_editor_property("material_interface", mi_trunk)
        mesh.set_editor_property("static_materials", mats)
        eal.save_asset(mesh_path, only_if_is_dirty=False)
        unreal.log("[AlpenPhotoV3] Bound Nanite-safe MIs onto tree_small_02_1k!")


def main():
    mpc = ensure_mpc_region_params()
    upgrade_gis_landcover_terrain(mpc)
    upgrade_regional_swiss_buildings(mpc)
    create_tunnel_bridge_and_veloland_materials()
    enable_orchard_tree_nanite_and_material()
    unreal.log("[AlpenPhotoV3] === ALL V3 GIS LANDCOVER, REGIONAL ARCHITECTURE, TUNNEL & ORCHARD SHADERS UPGRADED! ===")


if __name__ == "__main__":
    main()
