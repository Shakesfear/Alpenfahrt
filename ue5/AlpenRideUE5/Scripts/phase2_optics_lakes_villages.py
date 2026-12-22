"""
Phase 2 (Winter Realism Programme — Snow Optics, Frozen Lakes & Winter Village Atmosphere):
  1. Generates & imports seamless tileable 256x256 RG-normal optical snow microfacet crystal texture:
       /Game/AlpenRide/Textures/T_SnowMicroCrystalNormal
  2. Cleanly rebuilds M_SwissTerrainDetail (full graph, intact Overlay0/Overlay1!) with:
       - Dual-scale rotated T_SnowMicroCrystalNormal optical sun-synced specular glints (dot(H, microN))
       - Winter alpenglow golden-peach highlight balance at low sun elevation + icy cyan-blue shadows
  3. Upgrades M_SwissSnowbank with the same optical microfacet crystal glints (zero TSR boiling!).
  4. Upgrades M_SwissAlpineWater preserving anti-banding organic value-noise ripples, adding:
       - LakeIceFrac (WinterFXParams.y) partial shelf ice & slush rafts on valley lakes (Zuerichsee)
       - Full snow-covered center + Voronoi pressure fissures + emerald/cobalt black ice on high-pass lakes
       - 100% identical summer rendering when LakeIceFrac <= 0.02
  5. Upgrades M_SwissBuildings3D (preserving live GwrAttrTex / GwrBasisU / GwrBasisV!) adding:
       - Solar-aspect-melted heavy roof snow + bright eaves cornice snow highlight
       - Cozy warm amber interior winter glow in ~22% of residential/chalet windows on snowy days
  6. Imports SM_SwissIcicles.obj with M_AlpineIce (specular ice material, ISM-ready).
"""
import math
import os
import random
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
DEST_TEX = "/Game/AlpenRide/Textures"


def generate_crystal_normal_png(out_path, size=256):
    """Generates a seamless tileable normal map of randomly oriented sparkling ice micro-platelets."""
    rng = random.Random(202612)
    rows = []
    # Smooth baseline snow-grain plus sparse crisp flat-faceted crystal normals
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            r = rng.random()
            if r > 0.94:
                # Faceted ice platelet tilted cleanly across hemisphere
                ang = rng.random() * 2.0 * math.pi
                tilt = 0.22 + rng.random() * 0.58
                nx = math.cos(ang) * tilt
                ny = math.sin(ang) * tilt
                nz = math.sqrt(max(0.05, 1.0 - nx * nx - ny * ny))
            else:
                nx = (rng.random() - 0.5) * 0.14
                ny = (rng.random() - 0.5) * 0.14
                nz = math.sqrt(max(0.5, 1.0 - nx * nx - ny * ny))
            row.append(max(0, min(255, int((nx * 0.5 + 0.5) * 255))))
            row.append(max(0, min(255, int((ny * 0.5 + 0.5) * 255))))
            row.append(max(0, min(255, int((nz * 0.5 + 0.5) * 255))))
        rows.append(bytes(row))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n"
    png += chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
    png += chunk(b"IDAT", zlib.compress(b"".join(rows), level=6))
    png += chunk(b"IEND", b"")
    with open(out_path, "wb") as f:
        f.write(png)


def ensure_crystal_normal_tex():
    asset_path = f"{DEST_TEX}/T_SnowMicroCrystalNormal"
    png_path = os.path.join(MESH_SRC, "T_SnowMicroCrystalNormal.png")
    generate_crystal_normal_png(png_path, 256)
    task = unreal.AssetImportTask()
    task.filename = png_path
    task.destination_path = DEST_TEX
    task.destination_name = "T_SnowMicroCrystalNormal"
    task.automated = True
    task.replace_existing = True
    task.save = True
    asset_tools.import_asset_tasks([task])
    tex = unreal.load_asset(asset_path)
    if not tex:
        raise RuntimeError(f"Failed to import {asset_path}")
    tex.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_NORMALMAP)
    tex.set_editor_property("srgb", False)
    tex.set_editor_property("address_x", unreal.TextureAddress.TA_WRAP)
    tex.set_editor_property("address_y", unreal.TextureAddress.TA_WRAP)
    eal.save_asset(asset_path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhase2] Imported tileable optical crystal normal map: {asset_path}")
    return tex


def rebuild_terrain_phase2_optics(mpc, crystal_tex):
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

    # Dual rotated world-space UVs for tileable optical microfacet crystal glints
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

    albedo_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -180)
    albedo_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    albedo_hlsl.set_editor_property("description", "SwissTerrainPhase2OpticalSnow")
    albedo_hlsl.set_editor_property("inputs", make_custom_inputs([
        "WP", "CP", "WN", "OrthoCol", "LandcoverCol", "RockCol", "GrassCol", "SoilCol", "MacroCol",
        "SnowParams", "WinterParams", "WinterSunDir", "CrystalN1", "CrystalN2"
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

// 5. Phase 2: Optical Snowpack BRDF + Solar Aspect Melt + Dual-Scale Normal-Map Microfacet Glints + Alpenglow!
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

    // Optical sun-synced crystal glints from dual rotated RG-normal platelet maps (ZERO boiling/squares!)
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
    unreal.log(f"[AlpenPhase2] Rebuilt M_SwissTerrainDetail with optical crystal glints & alpenglow: {path}")


def upgrade_snowbank_optics(mpc, crystal_tex):
    path = f"{DEST_MAT}/M_SwissSnowbank"
    mat = unreal.load_asset(path)
    if not mat:
        return
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("two_sided", True)

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -920, -240)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -920, -100)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -920, 40)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -920, 180)
    winter_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -920, 340)
    winter_p.set_editor_property("collection", mpc); winter_p.set_editor_property("parameter_name", "WinterParams")
    sun_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -920, 480)
    sun_p.set_editor_property("collection", mpc); sun_p.set_editor_property("parameter_name", "WinterSunDir")

    c_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -720, -340)
    c_uv.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    c_uv.set_editor_property("inputs", make_custom_inputs(["WP"]))
    c_uv.set_editor_property("code", "return WP.xy / 32.0;")
    must_connect_expr(wpos, "", c_uv, "WP")

    s_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -520, -340)
    s_c.texture = crystal_tex
    s_c.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(c_uv, "", s_c, "UVs")

    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -100)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["UV", "WP", "CP", "WN", "WinterP", "SunDir", "CrystalN"]))
    hlsl.set_editor_property("code", f"""
float distM = length(CP - WP) * 0.01;
float2 wpM = WP.xy * 0.01;
{VALUE_FBM_HLSL}
float slushWet = saturate(WinterP.y);
float snowAge = saturate(WinterP.z);

float scrapeWall = smoothstep(0.36, 0.05, UV.x);
float gritRise = 0.14 + fbmLow * 0.22 + (fbmFine - 0.5) * 0.08;
float gritMask = smoothstep(gritRise, 0.0, UV.x) * (0.58 + slushWet * 0.42);
float seamAO = lerp(0.58, 1.0, smoothstep(0.0, 0.11, UV.x));

float bladeStripes = 0.5 + 0.5 * sin(UV.y * 42.0 + fbmLow * 9.0) * sin(WP.z * 0.18 + fbmFine * 4.0);
float3 sunD = normalize(SunDir.xyz + float3(0, 0, 0.001));
float alpenglow = smoothstep(0.36, 0.04, sunD.z) * saturate(SunDir.w);
float3 hollowBlue = float3(0.73, 0.82, 0.94);
float3 crestIvory = lerp(float3(0.93, 0.95, 0.99), float3(0.86, 0.88, 0.90), snowAge * 0.55);
crestIvory = lerp(crestIvory, float3(1.00, 0.89, 0.83), alpenglow * 0.34);
float crestLight = smoothstep(0.18, 0.78, WN.z * 0.65 + fbmLow * 0.35 + (1.0 - scrapeWall) * 0.22);
float3 snowCol = lerp(hollowBlue, crestIvory, crestLight) * seamAO;
snowCol *= lerp(1.0, 0.92 + bladeStripes * 0.08, scrapeWall * 0.65);

float3 gritCol = lerp(float3(0.24, 0.22, 0.20), float3(0.49, 0.47, 0.45), fbmFine * 0.72 + fbmLow * 0.28);
float3 col = lerp(snowCol, gritCol, gritMask * 0.82);

float3 V = normalize(CP - WP);
float3 H = normalize(V + sunD);
float3 mN = normalize(CrystalN.rgb * 2.0 - 1.0);
float glint = pow(saturate(dot(normalize(WN + mN * 0.85), H)), 58.0) * saturate((36.0 - distM) / 26.0) * (1.0 - gritMask) * (1.0 - scrapeWall * 0.65) * saturate(SunDir.w) * lerp(1.0, 0.35, snowAge);
col += lerp(float3(0.55, 0.65, 0.82), float3(0.95, 0.84, 0.74), alpenglow) * (glint * 0.85);

float rough = lerp(lerp(0.72, 0.54, crestLight), lerp(0.36, 0.84, fbmFine), gritMask);
rough = lerp(rough, 0.10, glint * 0.8);
return float4(col, rough);
""")
    must_connect_expr(tc, "", hlsl, "UV"); must_connect_expr(wpos, "", hlsl, "WP")
    must_connect_expr(cpos, "", hlsl, "CP"); must_connect_expr(wnor, "", hlsl, "WN")
    must_connect_expr(winter_p, "", hlsl, "WinterP"); must_connect_expr(sun_p, "", hlsl, "SunDir")
    must_connect_expr(s_c, "", hlsl, "CrystalN")

    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, -140)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True)
    mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_BASE_COLOR)
    mr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, 0)
    mr.set_editor_property("r", False); mr.set_editor_property("g", False)
    mr.set_editor_property("b", False); mr.set_editor_property("a", True)
    must_connect_expr(hlsl, "", mr, ""); must_connect_prop(mr, "", unreal.MaterialProperty.MP_ROUGHNESS)

    n_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, 260)
    n_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    n_hlsl.set_editor_property("inputs", make_custom_inputs(["UV", "WP", "CP", "WN"]))
    n_hlsl.set_editor_property("code", f"""
float distM = length(CP - WP) * 0.01;
float2 wpM = WP.xy * 0.01;
{SASTRUGI_NORMAL_HLSL}
float fade = saturate((180.0 - distM) / 140.0);
float crustFade = saturate((45.0 - distM) / 35.0);
float scrapeWall = smoothstep(0.32, 0.04, UV.x);
float2 sGrad = gS1 * (0.42 * fade) + gS2 * (0.26 * fade) + gS3 * (0.08 * crustFade);
float bladeBump = cos(UV.y * 42.0 + sDrift * 8.0) * 0.16 * scrapeWall * crustFade;
return normalize(WN + float3(-sGrad.x + bladeBump, -sGrad.y, bladeBump * 0.25));
""")
    must_connect_expr(tc, "", n_hlsl, "UV"); must_connect_expr(wpos, "", n_hlsl, "WP")
    must_connect_expr(cpos, "", n_hlsl, "CP"); must_connect_expr(wnor, "", n_hlsl, "WN")
    must_connect_prop(n_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat); eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhase2] Upgraded M_SwissSnowbank with optical crystal normal glints: {path}")


def upgrade_frozen_alpine_water(mpc):
    path = f"{DEST_MAT}/M_SwissAlpineWater"
    mat = unreal.load_asset(path)
    if not mat:
        raise RuntimeError(f"Missing {path}")
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("tangent_space_normal", True)

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1100, -260)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1100, -120)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -1100, 20)
    vcol = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexColor, -1100, 140)
    wind_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1100, 280)
    wind_p.set_editor_property("collection", mpc); wind_p.set_editor_property("parameter_name", "WindCloudParams")
    fx_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1100, 420)
    fx_p.set_editor_property("collection", mpc); fx_p.set_editor_property("parameter_name", "WinterFXParams")

    w_nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, 180)
    w_nor.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    w_nor.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "T", "WindP", "VC", "WinterFX"]))
    w_nor.set_editor_property("code", """
float3 toCam = CP - WP;
float distCm = max(length(toCam), 1.0);
float distM = distCm * 0.01;
float nDotV = saturate(toCam.z / distCm);
float grazingAA = smoothstep(0.06, 0.36, nDotV);
float iceFrac = saturate(WinterFX.y);

float windSpd = clamp(WindP.x, 0.0, 25.0);
float windDir = WindP.y;
float isRiver = saturate(VC.b);
float2 flowDir = VC.rg * 2.0 - 1.0;
float flowLen = length(flowDir);
float2 windTravel = float2(-sin(windDir), cos(windDir));
float2 driftDir = (isRiver > 0.5 && flowLen > 0.1) ? (flowDir / flowLen) : windTravel;

float2 pM = WP.xy * 0.01;
float flowSpd = lerp(0.18 + windSpd * 0.10, 2.2 + windSpd * 0.10, isRiver);
float2 p1 = pM - driftDir * (T * flowSpd);
float2 p2 = pM + float2(-driftDir.y, driftDir.x) * (T * (0.28 + windSpd * 0.06));
float2 p3 = pM - driftDir * (T * (0.52 + windSpd * 0.12));

float2 grad = float2(0.0, 0.0);
float2 q, iq, fq, u, du, dg;
float a, b, c, d, k;

q = float2(p1.x * 0.9205 - p1.y * 0.3907, p1.x * 0.3907 + p1.y * 0.9205) * 0.11;
iq = floor(q); fq = frac(q); u = fq * fq * (3.0 - 2.0 * fq); du = 6.0 * fq * (1.0 - fq);
a = frac(sin(dot(iq, float2(127.1, 311.7))) * 43758.5453);
b = frac(sin(dot(iq + float2(1.0, 0.0), float2(127.1, 311.7))) * 43758.5453);
c = frac(sin(dot(iq + float2(0.0, 1.0), float2(127.1, 311.7))) * 43758.5453);
d = frac(sin(dot(iq + float2(1.0, 1.0), float2(127.1, 311.7))) * 43758.5453);
k = a - b - c + d;
dg = du * float2((b - a) + k * u.y, (c - a) + k * u.x);
dg = float2(dg.x * 0.9205 + dg.y * 0.3907, -dg.x * 0.3907 + dg.y * 0.9205);
grad += dg * (0.44 * saturate((520.0 - distM) / 400.0));

q = float2(p2.x * 0.6293 + p2.y * 0.7771, -p2.x * 0.7771 + p2.y * 0.6293) * 0.29 + float2(13.7, 7.1);
iq = floor(q); fq = frac(q); u = fq * fq * (3.0 - 2.0 * fq); du = 6.0 * fq * (1.0 - fq);
a = frac(sin(dot(iq, float2(269.5, 183.3))) * 43758.5453);
b = frac(sin(dot(iq + float2(1.0, 0.0), float2(269.5, 183.3))) * 43758.5453);
c = frac(sin(dot(iq + float2(0.0, 1.0), float2(269.5, 183.3))) * 43758.5453);
d = frac(sin(dot(iq + float2(1.0, 1.0), float2(269.5, 183.3))) * 43758.5453);
k = a - b - c + d;
dg = du * float2((b - a) + k * u.y, (c - a) + k * u.x);
dg = float2(dg.x * 0.6293 - dg.y * 0.7771, dg.x * 0.7771 + dg.y * 0.6293);
grad += dg * (0.34 * saturate((190.0 - distM) / 145.0));

q = float2(p3.x * 0.2756 - p3.y * 0.9613, p3.x * 0.9613 + p3.y * 0.2756) * 0.83 + float2(41.2, 29.5);
iq = floor(q); fq = frac(q); u = fq * fq * (3.0 - 2.0 * fq); du = 6.0 * fq * (1.0 - fq);
a = frac(sin(dot(iq, float2(419.2, 371.9))) * 43758.5453);
b = frac(sin(dot(iq + float2(1.0, 0.0), float2(419.2, 371.9))) * 43758.5453);
c = frac(sin(dot(iq + float2(0.0, 1.0), float2(419.2, 371.9))) * 43758.5453);
d = frac(sin(dot(iq + float2(1.0, 1.0), float2(419.2, 371.9))) * 43758.5453);
k = a - b - c + d;
dg = du * float2((b - a) + k * u.y, (c - a) + k * u.x);
dg = float2(dg.x * 0.2756 + dg.y * 0.9613, -dg.x * 0.9613 + dg.y * 0.2756);
grad += dg * (0.22 * saturate((55.0 - distM) / 40.0));

float amp = clamp(0.012 + windSpd * 0.0055, 0.012, 0.095) * lerp(1.0, 1.35, isRiver) * grazingAA * (1.0 - iceFrac * 0.85 * (1.0 - isRiver));
grad *= amp;
return normalize(float3(-grad.x, -grad.y, 1.0));
""")
    must_connect_expr(wpos, "", w_nor, "WP"); must_connect_expr(cpos, "", w_nor, "CP")
    must_connect_expr(time_n, "", w_nor, "T"); must_connect_expr(wind_p, "", w_nor, "WindP")
    must_connect_expr(vcol, "", w_nor, "VC"); must_connect_expr(fx_p, "", w_nor, "WinterFX")
    must_connect_prop(w_nor, "", unreal.MaterialProperty.MP_NORMAL)

    w_col = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -180)
    w_col.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    w_col.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "T", "WindP", "VC", "WinterFX"]))
    w_col.set_editor_property("code", """
float3 toCam = CP - WP;
float distCm = max(length(toCam), 1.0);
float distM = distCm * 0.01;
float nDotV = saturate(toCam.z / distCm);
float grazingAA = smoothstep(0.06, 0.36, nDotV);
float windSpd = clamp(WindP.x, 0.0, 25.0);
float windNorm = saturate(windSpd / 18.0);
float windDir = WindP.y;
float isRiver = saturate(VC.b);
float iceFrac = saturate(WinterFX.y);

float2 pM = WP.xy * 0.01;
float2 flowDir = VC.rg * 2.0 - 1.0;
float flowLen = length(flowDir);
float2 windTravel = float2(-sin(windDir), cos(windDir));
float2 driftDir = (isRiver > 0.5 && flowLen > 0.1) ? (flowDir / flowLen) : windTravel;

float2 pf = pM - driftDir * (T * lerp(0.42 + windSpd * 0.12, 2.2, isRiver));
float2 q1 = pf * 0.22;
float2 iq = floor(q1); float2 fq = frac(q1); float2 u = fq * fq * (3.0 - 2.0 * fq);
float nA = lerp(
    lerp(frac(sin(dot(iq, float2(127.1, 311.7))) * 43758.5453), frac(sin(dot(iq + float2(1, 0), float2(127.1, 311.7))) * 43758.5453), u.x),
    lerp(frac(sin(dot(iq + float2(0, 1), float2(127.1, 311.7))) * 43758.5453), frac(sin(dot(iq + float2(1, 1), float2(127.1, 311.7))) * 43758.5453), u.x),
    u.y);
float2 q2 = float2(pf.x * 0.62 - pf.y * 0.78, pf.x * 0.78 + pf.y * 0.62) * 0.58 + float2(7.3, 19.1);
iq = floor(q2); fq = frac(q2); u = fq * fq * (3.0 - 2.0 * fq);
float nB = lerp(
    lerp(frac(sin(dot(iq, float2(269.5, 183.3))) * 43758.5453), frac(sin(dot(iq + float2(1, 0), float2(269.5, 183.3))) * 43758.5453), u.x),
    lerp(frac(sin(dot(iq + float2(0, 1), float2(269.5, 183.3))) * 43758.5453), frac(sin(dot(iq + float2(1, 1), float2(269.5, 183.3))) * 43758.5453), u.x),
    u.y);
float fbm = nA * 0.58 + nB * 0.42;

float riverFoam = smoothstep(0.62, 0.88, fbm) * isRiver * saturate((240.0 - distM) / 160.0) * 0.56;
float windMask = smoothstep(6.0, 16.0, windSpd);
float whitecaps = smoothstep(0.66, 0.88, fbm) * windMask * (1.0 - isRiver) * saturate((360.0 - distM) / 260.0) * grazingAA * 0.62 * (1.0 - iceFrac);
float foam = saturate(max(riverFoam, whitecaps));

float depthVar = 0.5 + 0.5 * sin(pM.x * 0.017) * cos(pM.y * 0.019);
float3 deepLake = lerp(float3(0.018, 0.072, 0.112), float3(0.022, 0.062, 0.088), windNorm * 0.55);
float3 shallowLake = float3(0.036, 0.155, 0.180);
float3 baseWater = lerp(lerp(deepLake, shallowLake, depthVar * 0.50), float3(0.88, 0.93, 0.97), foam);
float rough = lerp(0.045 + windNorm * 0.16, 0.19 + windNorm * 0.11, saturate(distM / 850.0));
rough = max(rough, lerp(0.24, 0.0, smoothstep(0.05, 0.34, nDotV)));
rough = lerp(rough, 0.64, foam);

// Phase 2: Frozen alpine lakes & valley shelf ice driven by LakeIceFrac (0.0 in summer -> 100% untouched!)
if (iceFrac > 0.02 && isRiver < 0.5)
{
    float2 ic = pM * 0.045;
    float2 ii = floor(ic); float2 fi = frac(ic);
    float d1 = 9.0, d2 = 9.0;
    for (int ox = -1; ox <= 1; ox++)
    {
        for (int oy = -1; oy <= 1; oy++)
        {
            float2 g = float2(ox, oy);
            float2 cell = ii + g;
            float2 rnd = float2(
                frac(sin(dot(cell, float2(127.1, 311.7))) * 43758.5453),
                frac(sin(dot(cell + 13.1, float2(269.5, 183.3))) * 43758.5453));
            float dist = length(g + rnd - fi);
            if (dist < d1) { d2 = d1; d1 = dist; }
            else if (dist < d2) { d2 = dist; }
        }
    }
    float crack = smoothstep(0.08, 0.008, d2 - d1);
    float iceSheet = smoothstep(1.0 - iceFrac * 1.18, 1.0 - iceFrac * 0.58, fbm * 0.65 + depthVar * 0.35);
    float snowDust = smoothstep(0.45, 0.90, fbm) * saturate((iceFrac - 0.35) / 0.50);
    float3 blackIce = float3(0.06, 0.14, 0.21);
    float3 slushIce = float3(0.68, 0.77, 0.87);
    float3 snowCapIce = float3(0.90, 0.94, 0.99);
    float3 iceCol = lerp(blackIce, slushIce, smoothstep(0.20, 0.78, fbm));
    iceCol = lerp(iceCol, snowCapIce, snowDust * 0.85);
    iceCol = lerp(iceCol, float3(0.84, 0.92, 1.0), crack * 0.62 * iceSheet);

    baseWater = lerp(baseWater, iceCol, iceSheet);
    rough = lerp(rough, lerp(0.09, 0.68, snowDust * 0.85), iceSheet);
}
return float4(baseWater, rough);
""")
    must_connect_expr(wpos, "", w_col, "WP"); must_connect_expr(cpos, "", w_col, "CP")
    must_connect_expr(time_n, "", w_col, "T"); must_connect_expr(wind_p, "", w_col, "WindP")
    must_connect_expr(vcol, "", w_col, "VC"); must_connect_expr(fx_p, "", w_col, "WinterFX")

    out_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, -220)
    out_c.set_editor_property("r", True); out_c.set_editor_property("g", True)
    out_c.set_editor_property("b", True); out_c.set_editor_property("a", False)
    must_connect_expr(w_col, "", out_c, ""); must_connect_prop(out_c, "", unreal.MaterialProperty.MP_BASE_COLOR)
    out_r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, -60)
    out_r.set_editor_property("r", False); out_r.set_editor_property("g", False)
    out_r.set_editor_property("b", False); out_r.set_editor_property("a", True)
    must_connect_expr(w_col, "", out_r, ""); must_connect_prop(out_r, "", unreal.MaterialProperty.MP_ROUGHNESS)
    spec = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 100, 40)
    spec.set_editor_property("r", 0.48); must_connect_prop(spec, "", unreal.MaterialProperty.MP_SPECULAR)

    mat_lib.recompile_material(mat); eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhase2] Upgraded M_SwissAlpineWater with Voronoi lake ice & shelf slush: {path}")


def upgrade_buildings_winter():
    # Cleanly patch apply_gwr_wangen_shader.py in-memory to add aspect roof snow + cozy overcast winter window glow!
    gwr_script = os.path.join(SCRIPT_DIR, "apply_gwr_wangen_shader.py")
    with open(gwr_script, "r", encoding="utf-8") as f:
        src = f.read()

    # 1. Inject WinterParams + WinterSunDir right beside SnowParams on facade + emissive
    src = src.replace(
        '    facade.set_editor_property("inputs", make_custom_inputs([\n        "WP", "CP", "WN", "StuccoCol", "RoofCol", "RoofAO", "StoneCol", "SnowP", "RegionP", "GwrData"\n    ]))',
        '    winter_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1650, 700)\n'
        '    winter_p.set_editor_property("collection", mpc); winter_p.set_editor_property("parameter_name", "WinterParams")\n'
        '    sun_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1650, 840)\n'
        '    sun_p.set_editor_property("collection", mpc); sun_p.set_editor_property("parameter_name", "WinterSunDir")\n'
        '    facade.set_editor_property("inputs", make_custom_inputs([\n'
        '        "WP", "CP", "WN", "StuccoCol", "RoofCol", "RoofAO", "StoneCol", "SnowP", "RegionP", "GwrData", "WinterP", "SunDir"\n'
        '    ]))',
    )
    src = src.replace(
        '    float aboveSnow = smoothstep(-2000.0, 10000.0, WP.z - SnowP.x) * saturate(SnowP.y);\n'
        '    float roofSnow = aboveSnow * smoothstep(0.34, 0.65, WN.z) * 0.92;\n'
        '    rCol = lerp(rCol, float3(0.87, 0.91, 0.97), roofSnow);\n'
        '    roofRough = lerp(roofRough, 0.42, roofSnow);',
        '    float aboveSnow = smoothstep(-2000.0, 10000.0, WP.z - SnowP.x) * saturate(SnowP.y);\n'
        '    float2 s2d = normalize(SunDir.xy + float2(0.0, -0.001));\n'
        '    float aspectRoof = dot(normalize(WN.xy + float2(0.0, 0.001)), s2d) * smoothstep(0.08, 0.35, length(WN.xy));\n'
        '    float meltRoof = saturate(0.25 + WinterP.y * 0.45 + (1.0 - saturate(WinterP.x / 1.4)) * 0.40);\n'
        '    float roofSnow = saturate(aboveSnow * smoothstep(0.32, 0.62, WN.z - max(0.0, aspectRoof) * 0.14 * meltRoof) * 0.95);\n'
        '    float3 roofSnowCol = lerp(float3(0.76, 0.84, 0.96), float3(0.95, 0.97, 1.00), smoothstep(0.38, 0.78, WN.z));\n'
        '    rCol = lerp(rCol, roofSnowCol, roofSnow);\n'
        '    roofRough = lerp(roofRough, 0.56, roofSnow);',
    )
    src = src.replace(
        '    must_connect_expr(gwr_pack, "", facade, "GwrData")',
        '    must_connect_expr(gwr_pack, "", facade, "GwrData")\n'
        '    must_connect_expr(winter_p, "", facade, "WinterP")\n'
        '    must_connect_expr(sun_p, "", facade, "SunDir")',
    )
    src = src.replace(
        '    em_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "WN", "SnowP", "RegionP", "GwrData"]))',
        '    em_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "WN", "SnowP", "RegionP", "GwrData", "WinterP"]))',
    )
    src = src.replace(
        'float nightGlow = saturate(SnowP.w);\nif (nightGlow < 0.01 || WN.z > 0.34) return float3(0.0, 0.0, 0.0);',
        'float nightGlow = saturate(SnowP.w);\nfloat winterCozy = saturate((WinterP.x - 0.12) / 0.35) * 0.42;\nfloat glowLvl = max(nightGlow, winterCozy);\nif (glowLvl < 0.01 || WN.z > 0.34) return float3(0.0, 0.0, 0.0);',
    )
    src = src.replace(
        'float litThresh = (arch == 1) ? 0.48 : 0.62;\nif (h < litThresh) return float3(0.0, 0.0, 0.0);\nfloat3 warmCol = lerp(float3(1.0, 0.56, 0.20), float3(1.0, 0.78, 0.42), frac(h * 7.3));\nreturn warmCol * lerp(0.60, 1.05, fv) * nightGlow * 2.1;',
        'float litThresh = lerp(0.76, (arch == 1) ? 0.48 : 0.62, saturate(nightGlow * 1.4));\nif (h < litThresh) return float3(0.0, 0.0, 0.0);\nfloat3 warmCol = lerp(float3(1.0, 0.56, 0.20), float3(1.0, 0.78, 0.42), frac(h * 7.3));\nreturn warmCol * lerp(0.60, 1.05, fv) * glowLvl * 2.1;',
    )
    src = src.replace(
        '    must_connect_expr(gwr_pack, "", em_hlsl, "GwrData")',
        '    must_connect_expr(gwr_pack, "", em_hlsl, "GwrData")\n'
        '    must_connect_expr(winter_p, "", em_hlsl, "WinterP")',
    )

    ns = {"__name__": "apply_gwr_phase2", "__file__": gwr_script}
    exec(compile(src, gwr_script, "exec"), ns)
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    gwr_tex = unreal.load_asset(f"{DEST_TEX}/T_GwrWangen")
    if not gwr_tex:
        gwr_tex = ns["import_gwr_texture"]()
    ns["rebuild_buildings_shader"](mpc, gwr_tex)
    unreal.log("[AlpenPhase2] Upgraded M_SwissBuildings3D with aspect roof snow & cozy overcast winter window glow!")


def import_icicles():
    mat_path = f"{DEST_MAT}/M_AlpineIce"
    if eal.does_asset_exist(mat_path):
        mat = unreal.load_asset(mat_path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset("M_AlpineIce", DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    try:
        mat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass
    c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -300, -100)
    c.set_editor_property("constant", unreal.LinearColor(0.76, 0.89, 0.99, 1.0))
    must_connect_prop(c, "", unreal.MaterialProperty.MP_BASE_COLOR)
    r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -300, 40)
    r.set_editor_property("r", 0.08); must_connect_prop(r, "", unreal.MaterialProperty.MP_ROUGHNESS)
    s = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -300, 140)
    s.set_editor_property("r", 0.85); must_connect_prop(s, "", unreal.MaterialProperty.MP_SPECULAR)
    mat_lib.recompile_material(mat); eal.save_asset(mat_path, only_if_is_dirty=False)

    full_src = os.path.join(MESH_SRC, "SM_SwissIcicles.obj")
    task = unreal.AssetImportTask()
    task.filename = full_src
    task.destination_path = DEST_MESH
    task.destination_name = "SM_SwissIcicles"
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

    mesh = unreal.load_asset(f"{DEST_MESH}/SM_SwissIcicles")
    if mesh:
        mesh.set_material(0, mat)
        eal.save_asset(f"{DEST_MESH}/SM_SwissIcicles", only_if_is_dirty=False)
        unreal.log("[AlpenPhase2] Imported & bound SM_SwissIcicles -> M_AlpineIce")


def main():
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather!")
    crystal_tex = ensure_crystal_normal_tex()
    rebuild_terrain_phase2_optics(mpc, crystal_tex)
    upgrade_snowbank_optics(mpc, crystal_tex)
    upgrade_frozen_alpine_water(mpc)
    upgrade_buildings_winter()
    import_icicles()
    unreal.log("[AlpenPhase2] === PHASE 2 SNOW OPTICS, FROZEN LAKES, VILLAGES & ICICLES COMPLETE ===")


if __name__ == "__main__":
    main()
