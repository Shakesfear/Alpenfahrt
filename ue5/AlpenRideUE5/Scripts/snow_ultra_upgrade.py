"""
Snow Ultra Realism Upgrade (All 6 Improvements — 100% CC0 / Free):
  1. Imports CC0 Poly Haven 2K scanned snow PBR sets (snow_02 fresh powder, snow_03 granular plowed)
     + CC0 4-variant photographic snowflake atlas (T_SnowflakeAtlas).
  2. Upgrades M_SwissSnowbank to MSM_SUBSURFACE (icy glacier-cyan SSS + dual scanned snow_02/snow_03 PBR
     + directional heightmap micro-shadowing + T_SnowMicroCrystalNormal sparkle + dirty road-salt gutter).
  3. Upgrades M_SwissTerrainDetail (preserving Overlay0/Overlay1 Cesium + Non-Winter spring/autumn phenology!)
     with scanned snow_02 PBR, heightmap micro-shadowing, and exposed wind-scoured rock/grass tussocks.
  4. Upgrades M_SwissAsphalt & M_SwissCobblestone (preserving Phase 0 rain ripples, tar-snakes, dew sheen
     + Phase 1 SnowDeformTex tire ruts!) with authentic Swiss two-track salted winter lanes, white dried
     road-salt brine streaks, center slush ridge, and feathered snow_03 gutter apron.
  5. Upgrades M_SwissBuildings3D (preserving live GWR + Winter roof snow/windows + Summer balcony geraniums!)
     with drifted ground-floor plinth snowbanks + contact AO crease & roof eave snow overhangs.
  6. Upgrades M_AlpineSnowflake with 4-variant crystal/clump/sleet/bokeh atlas + headlight/alpenglow scatter;
     adds winter vehicle roof snow caps (M_VehPaint*); adds heavy snow-weighted spruce bough droop WPO & icy
     SSS on M_AlpenFoliageOpaque; creates M_TireSnowSpray & M_WinterDryGrass; imports SM_SnowClod & SM_WinterDryGrass.

Run via UnrealEditor-Cmd.exe with -AllowCommandletRendering.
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

PROJECT_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))
RAW_TEX_DIR = os.path.join(PROJECT_DIR, "RawAssets", "Textures")
RAW_MESH_DIR = os.path.join(PROJECT_DIR, "RawAssets", "ProceduralMeshes")
DEST_TEX = "/Game/AlpenRide/Textures"
DEST_MESH = "/Game/AlpenRide/Meshes"

eal = unreal.EditorAssetLibrary
mat_lib = unreal.MaterialEditingLibrary
asset_tools = unreal.AssetToolsHelpers.get_asset_tools()


def import_tex(src_file, dest_dir, dest_name, srgb=True, is_normal=False):
    asset_path = f"{dest_dir}/{dest_name}"
    existing = unreal.load_asset(asset_path)
    if existing:
        unreal.log(f"[SnowUltra] Reusing cached texture {asset_path}")
        return existing
    if not os.path.exists(src_file):
        raise RuntimeError(f"Missing texture file: {src_file}")
    if not eal.does_directory_exist(dest_dir):
        eal.make_directory(dest_dir)
    task = unreal.AssetImportTask()
    task.filename = src_file
    task.destination_path = dest_dir
    task.destination_name = dest_name
    task.automated = True
    task.replace_existing = True
    task.save = True
    asset_tools.import_asset_tasks([task])

    asset_path = f"{dest_dir}/{dest_name}"
    tex = unreal.load_asset(asset_path)
    if not tex:
        raise RuntimeError(f"Failed importing texture {asset_path}")
    tex.set_editor_property("srgb", srgb)
    if is_normal:
        tex.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_NORMALMAP)
        tex.set_editor_property("srgb", False)
    elif not srgb:
        tex.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_MASKS)
    eal.save_asset(asset_path, only_if_is_dirty=False)
    unreal.log(f"[SnowUltra] Imported texture {asset_path} (sRGB={srgb}, normal={is_normal})")
    return tex


def import_snow_pbr_sets():
    out = {}
    for set_id in ("snow_02", "snow_03"):
        src_dir = os.path.join(RAW_TEX_DIR, set_id)
        dst_dir = f"{DEST_TEX}/{set_id}"
        out[set_id] = {
            "diff":  import_tex(os.path.join(src_dir, f"{set_id}_Diffuse_2k.png"),      dst_dir, "T_Diff",      srgb=True,  is_normal=False),
            "nor":   import_tex(os.path.join(src_dir, f"{set_id}_nor_dx_2k.png"),       dst_dir, "T_Normal",    srgb=False, is_normal=True),
            "rough": import_tex(os.path.join(src_dir, f"{set_id}_Rough_2k.png"),        dst_dir, "T_Roughness", srgb=False, is_normal=False),
            "disp":  import_tex(os.path.join(src_dir, f"{set_id}_Displacement_2k.png"), dst_dir, "T_Disp",      srgb=False, is_normal=False),
        }
    out["flake_atlas"] = import_tex(
        os.path.join(RAW_TEX_DIR, "SnowUltra", "T_SnowflakeAtlas.png"),
        f"{DEST_TEX}/SnowUltra",
        "T_SnowflakeAtlas",
        srgb=True,
        is_normal=False,
    )
    return out


def upgrade_snowbank_sss(mpc, snow_sets, crystal_tex):
    """Improvement #1: MSM_SUBSURFACE + scanned snow_02/snow_03 PBR + heightmap micro-shadowing!"""
    path = f"{DEST_MAT}/M_SwissSnowbank"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset("M_SwissSnowbank", DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())

    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_SUBSURFACE)
    mat.set_editor_property("two_sided", True)
    try:
        mat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -1200, -420)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1200, -280)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1200, -140)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -1200, 0)
    winter_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1200, 160)
    winter_p.set_editor_property("collection", mpc); winter_p.set_editor_property("parameter_name", "WinterParams")
    sun_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1200, 300)
    sun_p.set_editor_property("collection", mpc); sun_p.set_editor_property("parameter_name", "WinterSunDir")

    # World-space triplanar-friendly UV generator (prevents vertical stretching on steep plow faces!)
    uv_gen = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -940, -280)
    uv_gen.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_gen.set_editor_property("inputs", make_custom_inputs(["WP", "WN", "SunDir"]))
    uv_gen.set_editor_property("code", """
float2 uvA = WP.xy / 210.0;
float2 uvB = (abs(WN.x) > abs(WN.y) ? float2(WP.y, WP.z) : float2(WP.x, WP.z)) / 175.0;
float2 s2 = normalize(SunDir.xy + float2(0.001, -0.001));
float2 uvSun = uvA + s2 * 0.022;
return float4(uvA.x, uvA.y, uvB.x, uvB.y);
""")
    must_connect_expr(wpos, "", uv_gen, "WP")
    must_connect_expr(wnor, "", uv_gen, "WN")
    must_connect_expr(sun_p, "", uv_gen, "SunDir")

    uv_top = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -720, -340)
    uv_top.set_editor_property("r", True); uv_top.set_editor_property("g", True); uv_top.set_editor_property("b", False); uv_top.set_editor_property("a", False)
    must_connect_expr(uv_gen, "", uv_top, "")

    uv_wall = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -720, -180)
    uv_wall.set_editor_property("r", False); uv_wall.set_editor_property("g", False); uv_wall.set_editor_property("b", True); uv_wall.set_editor_property("a", True)
    must_connect_expr(uv_gen, "", uv_wall, "")

    uv_sun_off = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -720, -20)
    uv_sun_off.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    uv_sun_off.set_editor_property("inputs", make_custom_inputs(["UV", "SunDir"]))
    uv_sun_off.set_editor_property("code", "float2 s2 = normalize(SunDir.xy + float2(0.001, -0.001)); return UV + s2 * 0.018;")
    must_connect_expr(uv_top, "", uv_sun_off, "UV")
    must_connect_expr(sun_p, "", uv_sun_off, "SunDir")

    uv_crys = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -720, 140)
    uv_crys.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    uv_crys.set_editor_property("inputs", make_custom_inputs(["WP"]))
    uv_crys.set_editor_property("code", "return WP.xy / 32.0;")
    must_connect_expr(wpos, "", uv_crys, "WP")

    def samp(tex, uv, x, y, stype=None):
        s = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, x, y)
        s.texture = tex
        if stype is not None:
            s.sampler_type = stype
        must_connect_expr(uv, "", s, "UVs")
        return s

    s2_d  = samp(snow_sets["snow_02"]["diff"],  uv_top,     -480, -480)
    s2_r  = samp(snow_sets["snow_02"]["rough"], uv_top,     -480, -320, unreal.MaterialSamplerType.SAMPLERTYPE_MASKS)
    s2_h  = samp(snow_sets["snow_02"]["disp"],  uv_top,     -480, -160, unreal.MaterialSamplerType.SAMPLERTYPE_MASKS)
    s2_hs = samp(snow_sets["snow_02"]["disp"],  uv_sun_off, -480,    0, unreal.MaterialSamplerType.SAMPLERTYPE_MASKS)
    s2_n  = samp(snow_sets["snow_02"]["nor"],   uv_top,     -480,  160, unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL)

    s3_d  = samp(snow_sets["snow_03"]["diff"],  uv_wall,    -480,  340)
    s3_r  = samp(snow_sets["snow_03"]["rough"], uv_wall,    -480,  500, unreal.MaterialSamplerType.SAMPLERTYPE_MASKS)
    s3_h  = samp(snow_sets["snow_03"]["disp"],  uv_wall,    -480,  660, unreal.MaterialSamplerType.SAMPLERTYPE_MASKS)
    s3_n  = samp(snow_sets["snow_03"]["nor"],   uv_wall,    -480,  820, unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL)
    s_cr  = samp(crystal_tex,                   uv_crys,    -480,  980, unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL)

    col_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -100, -140)
    col_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    col_hlsl.set_editor_property("description", "SnowUltraSubsurfaceBank")
    col_hlsl.set_editor_property("inputs", make_custom_inputs([
        "UV", "WP", "CP", "WN", "WinterP", "SunDir",
        "S2Diff", "S2Rough", "S2H", "S2HSun", "S3Diff", "S3Rough", "S3H", "CrystalN"
    ]))
    col_hlsl.set_editor_property("code", f"""
float distM = length(CP - WP) * 0.01;
float2 wpM = WP.xy * 0.01;
{VALUE_FBM_HLSL}
float slushWet = saturate(WinterP.y);
float snowAge = saturate(WinterP.z);

float scrapeWall = smoothstep(0.38, 0.06, UV.x);
float wallBlend = saturate(scrapeWall * 0.78 + (1.0 - saturate(WN.z)) * 0.35);

// Blend real Poly Haven CC0 snow_02 (fresh wind-crusted powder) & snow_03 (chunky plowed snow)!
float3 scanAlb = lerp(S2Diff.rgb, S3Diff.rgb, wallBlend);
float scanRough = lerp(S2Rough.r, S3Rough.r, wallBlend);
float scanH = lerp(S2H.r, S3H.r, wallBlend);

// Directional heightmap micro-shadowing across every snow clod & crust ridge!
float microOcc = saturate(1.0 - max(0.0, S2HSun.r - S2H.r) * 3.8 * saturate(SunDir.w));
float cavityAO = lerp(0.76, 1.06, smoothstep(0.18, 0.85, scanH));

float gritRise = 0.13 + fbmLow * 0.21 + (scanH - 0.5) * 0.09;
float gritMask = smoothstep(gritRise, 0.0, UV.x) * (0.55 + slushWet * 0.45);
float seamAO = lerp(0.62, 1.0, smoothstep(0.0, 0.12, UV.x));

float3 sunDir = normalize(SunDir.xyz + float3(0, 0, 0.001));
float alpenglow = smoothstep(0.36, 0.04, sunDir.z) * saturate(SunDir.w);
float3 hollowBlue = float3(0.72, 0.83, 0.96);
float3 crestIvory = lerp(float3(0.96, 0.98, 1.00), float3(0.89, 0.91, 0.93), snowAge * 0.50);
crestIvory = lerp(crestIvory, float3(1.00, 0.87, 0.80), alpenglow * 0.38);

float crestLight = smoothstep(0.15, 0.80, WN.z * 0.60 + scanH * 0.32 + fbmLow * 0.20);
float3 snowCol = lerp(hollowBlue, crestIvory, crestLight) * lerp(float3(0.86, 0.88, 0.92), scanAlb * 1.12, 0.58) * cavityAO * microOcc * seamAO;

// Dirty Swiss winter road salt & crushed granite grit sprayed onto bottom scraped bank edge
float3 gritCol = lerp(float3(0.22, 0.21, 0.20), float3(0.50, 0.48, 0.46), scanH * 0.65 + fbmFine * 0.35);
float3 col = lerp(snowCol, gritCol, gritMask * 0.82);

// Crisp optical microfacet ice-crystal glints driven by T_SnowMicroCrystalNormal!
float3 V = normalize(CP - WP);
float3 H = normalize(V + sunDir);
float3 mN = normalize(CrystalN.rgb * 2.0 - 1.0);
float glint = pow(saturate(dot(normalize(WN + mN * 0.88), H)), 58.0)
    * saturate((48.0 - distM) / 36.0) * (1.0 - gritMask) * saturate(SunDir.w) * lerp(1.0, 0.35, snowAge);
col += lerp(float3(0.68, 0.80, 0.98), float3(1.00, 0.86, 0.72), alpenglow) * (glint * 0.92);

float rough = lerp(clamp(scanRough * 0.86, 0.34, 0.84), lerp(0.34, 0.82, fbmFine), gritMask);
rough = lerp(rough, 0.08, glint * 0.85);
return float4(col, rough);
""")
    for expr, pin in [
        (tc, "UV"), (wpos, "WP"), (cpos, "CP"), (wnor, "WN"), (winter_p, "WinterP"), (sun_p, "SunDir"),
        (s2_d, "S2Diff"), (s2_r, "S2Rough"), (s2_h, "S2H"), (s2_hs, "S2HSun"),
        (s3_d, "S3Diff"), (s3_r, "S3Rough"), (s3_h, "S3H"), (s_cr, "CrystalN"),
    ]:
        must_connect_expr(expr, "", col_hlsl, pin)

    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 220, -240)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(col_hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_BASE_COLOR)

    mr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 220, -80)
    mr.set_editor_property("r", False); mr.set_editor_property("g", False); mr.set_editor_property("b", False); mr.set_editor_property("a", True)
    must_connect_expr(col_hlsl, "", mr, ""); must_connect_prop(mr, "", unreal.MaterialProperty.MP_ROUGHNESS)

    # True MSM_SUBSURFACE icy glacier-cyan scattering color + crest-translucency opacity!
    sss_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 220, 80)
    sss_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    sss_hlsl.set_editor_property("inputs", make_custom_inputs(["UV", "WN", "S2H", "SunDir"]))
    sss_hlsl.set_editor_property("code", """
float crest = smoothstep(0.18, 0.82, WN.z * 0.65 + S2H.r * 0.35);
float grit = smoothstep(0.16, 0.0, UV.x);
float alpenglow = smoothstep(0.32, 0.04, SunDir.z) * saturate(SunDir.w);
float3 sssIce = lerp(float3(0.28, 0.56, 0.94), float3(0.54, 0.80, 1.00), crest);
sssIce = lerp(sssIce, float3(0.92, 0.60, 0.68), alpenglow * 0.35);
sssIce *= (1.0 - grit * 0.85);
float thicknessOp = lerp(0.76, 0.34, crest * (1.0 - grit));
return float4(sssIce, thicknessOp);
""")
    must_connect_expr(tc, "", sss_hlsl, "UV")
    must_connect_expr(wnor, "", sss_hlsl, "WN")
    must_connect_expr(s2_h, "", sss_hlsl, "S2H")
    must_connect_expr(sun_p, "", sss_hlsl, "SunDir")

    sss_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 480, 40)
    sss_c.set_editor_property("r", True); sss_c.set_editor_property("g", True); sss_c.set_editor_property("b", True); sss_c.set_editor_property("a", False)
    must_connect_expr(sss_hlsl, "", sss_c, ""); must_connect_prop(sss_c, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)

    sss_op = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 480, 180)
    sss_op.set_editor_property("r", False); sss_op.set_editor_property("g", False); sss_op.set_editor_property("b", False); sss_op.set_editor_property("a", True)
    must_connect_expr(sss_hlsl, "", sss_op, ""); must_connect_prop(sss_op, "", unreal.MaterialProperty.MP_OPACITY)

    # Crisp scanned snow_02 + snow_03 detail normals blended with wind sastrugi
    n_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -100, 460)
    n_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    n_hlsl.set_editor_property("inputs", make_custom_inputs(["UV", "WP", "CP", "S2N", "S3N"]))
    n_hlsl.set_editor_property("code", f"""
float distM = length(CP - WP) * 0.01;
float2 wpM = WP.xy * 0.01;
{SASTRUGI_NORMAL_HLSL}
float scrapeWall = smoothstep(0.36, 0.05, UV.x);
float nearFade = saturate((85.0 - distM) / 65.0);
float3 scanN = normalize(lerp(S2N.rgb, S3N.rgb, scrapeWall * 0.80));
float2 sGrad = gS1 * 0.36 + gS2 * 0.22;
float3 macroN = normalize(float3(-sGrad.x, -sGrad.y, 1.0));
return normalize(lerp(macroN, float3(scanN.x * 1.35 + macroN.x * 0.55, scanN.y * 1.35 + macroN.y * 0.55, 1.0), nearFade));
""")
    must_connect_expr(tc, "", n_hlsl, "UV")
    must_connect_expr(wpos, "", n_hlsl, "WP")
    must_connect_expr(cpos, "", n_hlsl, "CP")
    must_connect_expr(s2_n, "", n_hlsl, "S2N")
    must_connect_expr(s3_n, "", n_hlsl, "S3N")
    must_connect_prop(n_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[SnowUltra] Upgraded {path} -> MSM_SUBSURFACE + scanned snow_02/snow_03 PBR + micro-shadowing!")
    return mat


def upgrade_roads_and_terrain_snow_ultra(mpc, snow_sets):
    """
    Patches phase0_nonwinter_atmosphere.py in-memory so ALL Non-Winter Phase 0 features
    (rain ripples, tar-snakes, dew, spring/autumn phenology, Cesium Overlay0/Overlay1, SnowDeformTex)
    stay 100% intact while upgrading:
      - M_SwissAsphalt & M_SwissCobblestone: Swiss two-track salted winter lanes, white dried road-salt
        brine streaks, granular snow_03 center slush crown & feathered gutter snow apron.
      - M_SwissTerrainDetail: scanned snow_02 PBR albedo/normal/roughness/heightmap micro-shadowing +
        exposed dark alpine grass tussocks & wind-scoured scree ribs breaking through shallow snow!
    """
    p0_script = os.path.join(SCRIPT_DIR, "phase0_nonwinter_atmosphere.py")
    with open(p0_script, "r", encoding="utf-8") as f:
        src = f.read()

    # 1. Inject snow_03 textures into upgrade_road_nonwinter_phase0
    src = src.replace(
        '    s_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, 140)\n'
        '    s_n.texture = t_nor; s_n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL; must_connect_expr(uv_scale, "", s_n, "UVs")',
        '    s_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, 140)\n'
        '    s_n.texture = t_nor; s_n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL; must_connect_expr(uv_scale, "", s_n, "UVs")\n'
        '    snow3_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -760, 340)\n'
        '    snow3_uv.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)\n'
        '    snow3_uv.set_editor_property("inputs", make_custom_inputs(["WP"]))\n'
        '    snow3_uv.set_editor_property("code", "return WP.xy / 210.0;")\n'
        '    must_connect_expr(wpos, "", snow3_uv, "WP")\n'
        '    s_sn3d = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, 320)\n'
        '    s_sn3d.texture = unreal.load_asset("/Game/AlpenRide/Textures/snow_03/T_Diff"); must_connect_expr(snow3_uv, "", s_sn3d, "UVs")\n'
        '    s_sn3h = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, 460)\n'
        '    s_sn3h.texture = unreal.load_asset("/Game/AlpenRide/Textures/snow_03/T_Disp"); s_sn3h.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_MASKS; must_connect_expr(snow3_uv, "", s_sn3h, "UVs")\n'
        '    s_sn3n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, 780)\n'
        '    s_sn3n.texture = unreal.load_asset("/Game/AlpenRide/Textures/snow_03/T_Normal"); s_sn3n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL; must_connect_expr(snow3_uv, "", s_sn3n, "UVs")',
    )

    src = src.replace(
        '    road_hlsl.set_editor_property("inputs", make_custom_inputs([\n'
        '        "Diff", "Rough", "UV", "WP", "CP", "SnowP", "WinterP", "DefTex", "Bounds", "NonWinP", "StormP"\n'
        '    ]))',
        '    road_hlsl.set_editor_property("inputs", make_custom_inputs([\n'
        '        "Diff", "Rough", "UV", "WP", "CP", "SnowP", "WinterP", "DefTex", "Bounds", "NonWinP", "StormP", "Sn3Diff", "Sn3H"\n'
        '    ]))',
    )

    src = src.replace(
        '    float packBoost = (plowState >= 2.5 && plowState < 3.5) ? 0.58 : 0.22;\n'
        '    float crownZone = smoothstep(0.22, 0.02, abs(UV.x - 0.5)) * smoothstep(0.08, 0.20, edgeDist);\n'
        '    float frostWisp = smoothstep(0.40, 0.88, fbmLow * 0.55 + fbmFine * 0.45);\n'
        '    float frostMask = crownZone * frostWisp * aboveSnow * packBoost;\n'
        '    col = lerp(col, float3(0.82, 0.88, 0.96), frostMask);\n'
        '    rough = lerp(rough, 0.56, frostMask);',
        '    // Snow Ultra Improvement #3: Authentic Swiss two-track salted winter lane geometry!\n'
        '    float trackL = abs(UV.x - 0.27);\n'
        '    float trackR = abs(UV.x - 0.73);\n'
        '    float nearTrack = min(trackL, trackR);\n'
        '    float wetTrack = smoothstep(0.11, 0.03, nearTrack) * aboveSnow;\n'
        '    col *= lerp(1.0, 0.62, wetTrack * 0.68);\n'
        '    rough = lerp(rough, lerp(0.14, 0.28, fbmFine), wetTrack * 0.82);\n'
        '    // Dried white Swiss road-salt brine streaks dusting the edges of the wheel tracks\n'
        '    float slushWet = saturate(WinterP.y);\n'
        '    float saltRing = smoothstep(0.06, 0.11, nearTrack) * smoothstep(0.17, 0.11, nearTrack) * aboveSnow * (1.0 - slushOuter);\n'
        '    float saltDust = saltRing * smoothstep(0.28, 0.78, fbmLow * 0.6 + Sn3H.r * 0.4) * (0.42 + (1.0 - slushWet) * 0.26);\n'
        '    col = lerp(col, float3(0.74, 0.76, 0.79), saltDust);\n'
        '    rough = lerp(rough, 0.74, saltDust);\n'
        '    // Granular snow_03 center slush / packed-snow crown ridge between twin wheel tracks\n'
        '    float packBoost = (plowState >= 2.5 && plowState < 3.5) ? 0.82 : 0.46;\n'
        '    float crownZone = smoothstep(0.19, 0.02, abs(UV.x - 0.5)) * smoothstep(0.10, 0.22, edgeDist);\n'
        '    float frostWisp = smoothstep(0.32, 0.82, fbmLow * 0.45 + Sn3H.r * 0.55);\n'
        '    float frostMask = crownZone * frostWisp * aboveSnow * packBoost;\n'
        '    float3 crownSnow = lerp(float3(0.56, 0.60, 0.65), Sn3Diff.rgb * float3(0.95, 0.98, 1.02), smoothstep(0.25, 0.78, Sn3H.r));\n'
        '    col = lerp(col, crownSnow, frostMask);\n'
        '    rough = lerp(rough, lerp(0.42, 0.76, Sn3H.r), frostMask);',
    )

    src = src.replace(
        '    float3 bankSnow = lerp(float3(0.76, 0.85, 0.97), float3(0.95, 0.97, 1.0), fbmFine * 0.65 + 0.35) + float3(0.65, 0.72, 0.85) * glint;\n'
        '    col = lerp(col, bankSnow, cleanSnow);',
        '    float3 bankSnow = lerp(float3(0.74, 0.84, 0.96), Sn3Diff.rgb * float3(1.00, 1.02, 1.06), smoothstep(0.18, 0.82, Sn3H.r * 0.7 + fbmFine * 0.3)) + float3(0.65, 0.72, 0.85) * glint;\n'
        '    float featheredSnow = smoothstep(driftW * 0.82 + (Sn3H.r - 0.5) * 0.05, 0.008, edgeDist) * aboveSnow;\n'
        '    col = lerp(col, bankSnow, featheredSnow);',
    )

    src = src.replace(
        '    must_connect_expr(storm_p, "", road_hlsl, "StormP")',
        '    must_connect_expr(storm_p, "", road_hlsl, "StormP")\n'
        '    must_connect_expr(s_sn3d, "", road_hlsl, "Sn3Diff")\n'
        '    must_connect_expr(s_sn3h, "", road_hlsl, "Sn3H")',
    )

    src = src.replace(
        '    n_hlsl.set_editor_property("inputs", make_custom_inputs(["N", "UV", "WP", "CP", "T", "SnowP", "StormP"]))',
        '    n_hlsl.set_editor_property("inputs", make_custom_inputs(["N", "UV", "WP", "CP", "T", "SnowP", "StormP", "Sn3N"]))',
    )
    src = src.replace(
        '    float snowMask = smoothstep(0.12, 0.01, edgeDist) * aboveSnow;\n'
        '    float3 sN = normalize(float3(-gS1.x * 0.48 - gS2.x * 0.20, -gS1.y * 0.48 - gS2.y * 0.20, 1.0));\n'
        '    outN = normalize(lerp(outN, sN, snowMask));',
        '    float snowMask = saturate(max(smoothstep(0.15, 0.01, edgeDist), smoothstep(0.16, 0.02, abs(UV.x - 0.5)) * 0.45)) * aboveSnow;\n'
        '    float3 sN = normalize(float3(-gS1.x * 0.35 + Sn3N.x * 0.85, -gS1.y * 0.35 + Sn3N.y * 0.85, 1.0));\n'
        '    outN = normalize(lerp(outN, sN, snowMask));',
    )
    src = src.replace(
        '    must_connect_expr(storm_p, "", n_hlsl, "StormP")\n'
        '    must_connect_prop(n_hlsl, "", unreal.MaterialProperty.MP_NORMAL)',
        '    must_connect_expr(storm_p, "", n_hlsl, "StormP")\n'
        '    must_connect_expr(s_sn3n, "", n_hlsl, "Sn3N")\n'
        '    must_connect_prop(n_hlsl, "", unreal.MaterialProperty.MP_NORMAL)',
    )

    # 2. Inject CC0 Poly Haven snow_02 PBR + directional heightmap micro-shadowing + exposed tussocks into M_SwissTerrainDetail!
    src = src.replace(
        '    s_c1 = samp(crystal_tex, crys_uv1, -520, -900, True)\n'
        '    s_c2 = samp(crystal_tex, crys_uv2, -520, -1080, True)',
        '    s_c1 = samp(crystal_tex, crys_uv1, -520, -900, True)\n'
        '    s_c2 = samp(crystal_tex, crys_uv2, -520, -1080, True)\n'
        '    sn2_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -820, 840)\n'
        '    sn2_uv.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)\n'
        '    sn2_uv.set_editor_property("inputs", make_custom_inputs(["WP"]))\n'
        '    sn2_uv.set_editor_property("code", "return WP.xy / 320.0;")\n'
        '    must_connect_expr(wpos, "", sn2_uv, "WP")\n'
        '    sn2_uv_sun = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -820, 980)\n'
        '    sn2_uv_sun.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)\n'
        '    sn2_uv_sun.set_editor_property("inputs", make_custom_inputs(["UV", "SunDir"]))\n'
        '    sn2_uv_sun.set_editor_property("code", "float2 s2 = normalize(SunDir.xy + float2(0.001, -0.001)); return UV + s2 * 0.015;")\n'
        '    must_connect_expr(sn2_uv, "", sn2_uv_sun, "UV")\n'
        '    s_sn2d = samp(unreal.load_asset("/Game/AlpenRide/Textures/snow_02/T_Diff"), sn2_uv, -520, 1140)\n'
        '    s_sn2n = samp(unreal.load_asset("/Game/AlpenRide/Textures/snow_02/T_Normal"), sn2_uv, -520, 1300, True)\n'
        '    s_sn2h = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -520, 1460)\n'
        '    s_sn2h.texture = unreal.load_asset("/Game/AlpenRide/Textures/snow_02/T_Disp"); s_sn2h.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_MASKS; must_connect_expr(sn2_uv, "", s_sn2h, "UVs")\n'
        '    s_sn2hs = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -520, 1620)\n'
        '    s_sn2hs.texture = unreal.load_asset("/Game/AlpenRide/Textures/snow_02/T_Disp"); s_sn2hs.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_MASKS; must_connect_expr(sn2_uv_sun, "", s_sn2hs, "UVs")',
    )

    src = src.replace(
        '    sun_param.set_editor_property("collection", mpc); sun_param.set_editor_property("parameter_name", "WinterSunDir")',
        '    sun_param.set_editor_property("collection", mpc); sun_param.set_editor_property("parameter_name", "WinterSunDir")\n'
        '    must_connect_expr(sun_param, "", sn2_uv_sun, "SunDir")',
    )

    src = src.replace(
        '    albedo_hlsl.set_editor_property("inputs", make_custom_inputs([\n'
        '        "WP", "CP", "WN", "OrthoCol", "LandcoverCol", "RockCol", "GrassCol", "SoilCol", "MacroCol",\n'
        '        "SnowParams", "WinterParams", "WinterSunDir", "CrystalN1", "CrystalN2", "NonWinP"\n'
        '    ]))',
        '    albedo_hlsl.set_editor_property("inputs", make_custom_inputs([\n'
        '        "WP", "CP", "WN", "OrthoCol", "LandcoverCol", "RockCol", "GrassCol", "SoilCol", "MacroCol",\n'
        '        "SnowParams", "WinterParams", "WinterSunDir", "CrystalN1", "CrystalN2", "NonWinP",\n'
        '        "Sn2Diff", "Sn2H", "Sn2HSun"\n'
        '    ]))',
    )

    src = src.replace(
        '    float snowMask = saturate(altSnow * slopeSnow * snowAmount * lerp(0.76, 1.0, windScour) * lerp(1.0, treeWell, 0.85));\n'
        '\n'
        '    float3 V = normalize(CP - WP);\n'
        '    float3 H = normalize(V + sunDir);\n'
        '    float rimSheen = pow(1.0 - saturate(dot(WN, V)), 3.2) * 0.09;\n'
        '    float depthAO = smoothstep(0.18, 0.84, driftNoise);\n'
        '    float northCool = saturate(-sunAspect * 0.85);\n'
        '    float alpenglow = smoothstep(0.36, 0.04, sunDir.z) * daylight * saturate(sunAspect * 0.6 + 0.4);\n'
        '    float3 hollowCol = lerp(float3(0.74, 0.84, 0.96), float3(0.65, 0.77, 0.95), northCool * 0.60);\n'
        '    float3 crestCol  = lerp(float3(0.95, 0.97, 1.00), float3(0.88, 0.89, 0.90), snowAge * 0.55);\n'
        '    crestCol = lerp(crestCol, float3(1.00, 0.88, 0.82), alpenglow * 0.38);\n'
        '    float3 snowCol = lerp(hollowCol, crestCol, depthAO) + float3(0.05, 0.07, 0.10) * rimSheen;',
        '    // Exposed dark alpine grass tussocks & wind-scoured rock ribs breaking through shallow snow (<0.85m)\n'
        '    float shallowFrac = saturate(1.0 - snowDepthM / 0.95);\n'
        '    float tussockPoke = smoothstep(0.72, 0.92, fbmFine * 0.65 + (1.0 - Sn2H.r) * 0.35) * shallowFrac * vegMask * saturate((140.0 - distM) / 90.0) * 0.65;\n'
        '    float snowMask = saturate(altSnow * slopeSnow * snowAmount * lerp(0.76, 1.0, windScour) * lerp(1.0, treeWell, 0.85) * (1.0 - tussockPoke));\n'
        '\n'
        '    float3 V = normalize(CP - WP);\n'
        '    float3 H = normalize(V + sunDir);\n'
        '    float rimSheen = pow(1.0 - saturate(dot(WN, V)), 3.2) * 0.10;\n'
        '    // Directional heightmap micro-shadowing & scanned CC0 snow_02 texture detail!\n'
        '    float snowNear = saturate((210.0 - distM) / 150.0);\n'
        '    float microShadow = lerp(1.0, saturate(1.0 - max(0.0, Sn2HSun.r - Sn2H.r) * 4.2 * daylight), snowNear);\n'
        '    float depthAO = smoothstep(0.14, 0.86, lerp(driftNoise, driftNoise * 0.48 + Sn2H.r * 0.52, snowNear));\n'
        '    float northCool = saturate(-sunAspect * 0.85);\n'
        '    float alpenglow = smoothstep(0.36, 0.04, sunDir.z) * daylight * saturate(sunAspect * 0.6 + 0.4);\n'
        '    float3 hollowCol = lerp(float3(0.68, 0.80, 0.96), float3(0.58, 0.72, 0.94), northCool * 0.65);\n'
        '    float3 crestCol  = lerp(float3(0.96, 0.98, 1.00), float3(0.88, 0.90, 0.91), snowAge * 0.55);\n'
        '    crestCol = lerp(crestCol, float3(1.00, 0.87, 0.80), alpenglow * 0.42);\n'
        '    float3 snowCol = lerp(hollowCol, crestCol, depthAO) * lerp(float3(1,1,1), Sn2Diff.rgb * 1.08, snowNear * 0.55) * microShadow + float3(0.05, 0.08, 0.12) * rimSheen;',
    )

    src = src.replace(
        '    must_connect_expr(nw_param, "", albedo_hlsl, "NonWinP")',
        '    must_connect_expr(nw_param, "", albedo_hlsl, "NonWinP")\n'
        '    must_connect_expr(s_sn2d, "", albedo_hlsl, "Sn2Diff")\n'
        '    must_connect_expr(s_sn2h, "", albedo_hlsl, "Sn2H")\n'
        '    must_connect_expr(s_sn2hs, "", albedo_hlsl, "Sn2HSun")',
    )

    src = src.replace(
        '    nor_hlsl.set_editor_property("inputs", make_custom_inputs([\n'
        '        "WP", "CP", "WN", "RockNor", "GrassNor", "SoilNor", "MacroNor",\n'
        '        "SnowParams", "WinterParams", "WinterSunDir"\n'
        '    ]))',
        '    nor_hlsl.set_editor_property("inputs", make_custom_inputs([\n'
        '        "WP", "CP", "WN", "RockNor", "GrassNor", "SoilNor", "MacroNor",\n'
        '        "SnowParams", "WinterParams", "WinterSunDir", "Sn2Nor"\n'
        '    ]))',
    )
    src = src.replace(
        '    float3 snowWS = normalize(WN + float3(-sGrad.x, -sGrad.y, 0.0) * 1.15);',
        '    float sn2Fade = saturate((180.0 - distM) / 130.0);\n'
        '    float3 snowWS = normalize(WN + float3(-sGrad.x + Sn2Nor.x * 0.85 * sn2Fade, -sGrad.y + Sn2Nor.y * 0.85 * sn2Fade, 0.0) * 1.15);',
    )
    src = src.replace(
        '    must_connect_expr(sun_param, "", nor_hlsl, "WinterSunDir")\n'
        '    must_connect_prop(nor_hlsl, "", unreal.MaterialProperty.MP_NORMAL)',
        '    must_connect_expr(sun_param, "", nor_hlsl, "WinterSunDir")\n'
        '    must_connect_expr(s_sn2n, "", nor_hlsl, "Sn2Nor")\n'
        '    must_connect_prop(nor_hlsl, "", unreal.MaterialProperty.MP_NORMAL)',
    )

    ns = {"__name__": "snow_ultra_p0_patch", "__file__": p0_script}
    exec(compile(src, p0_script, "exec"), ns)
    fallback_tex = unreal.load_asset(f"{DEST_TEX}/T_SnowDeformFallback")
    ns["upgrade_road_nonwinter_phase0"]("M_SwissAsphalt",     f"{DEST_TEX}/asphalt_02",           1.0, False, mpc, fallback_tex)
    ns["upgrade_road_nonwinter_phase0"]("M_SwissCobblestone", f"{DEST_TEX}/cobblestone_floor_02", 2.0, True,  mpc, fallback_tex)
    ns["rebuild_terrain_nonwinter_phase0"](mpc)
    unreal.log("[SnowUltra] Upgraded M_SwissAsphalt, M_SwissCobblestone & M_SwissTerrainDetail with Snow Ultra PBR!")


def upgrade_buildings_plinth_drifts(mpc):
    """Improvement #4: Banked snowdrifts & icy contact AO around Swiss building ground-floor plinths!"""
    p3_script = os.path.join(SCRIPT_DIR, "phase3_nonwinter_vernacular.py")
    gwr_script = os.path.join(SCRIPT_DIR, "apply_gwr_wangen_shader.py")
    with open(p3_script, "r", encoding="utf-8") as f:
        p3_src = f.read()

    # Reuse Phase 3's exact patching chain (GWR + Winter roof snow/cozy windows + Summer geraniums)
    # and add ground-floor snowdrift banking + icy contact crease when WinterP.x > 0.10!
    with open(gwr_script, "r", encoding="utf-8") as f:
        src = f.read()

    src = src.replace(
        '    facade.set_editor_property("inputs", make_custom_inputs([\n        "WP", "CP", "WN", "StuccoCol", "RoofCol", "RoofAO", "StoneCol", "SnowP", "RegionP", "GwrData"\n    ]))',
        '    winter_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1650, 700)\n'
        '    winter_p.set_editor_property("collection", mpc); winter_p.set_editor_property("parameter_name", "WinterParams")\n'
        '    sun_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1650, 840)\n'
        '    sun_p.set_editor_property("collection", mpc); sun_p.set_editor_property("parameter_name", "WinterSunDir")\n'
        '    nw_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1650, 980)\n'
        '    nw_p.set_editor_property("collection", mpc); nw_p.set_editor_property("parameter_name", "NonWinterParams")\n'
        '    facade.set_editor_property("inputs", make_custom_inputs([\n'
        '        "WP", "CP", "WN", "StuccoCol", "RoofCol", "RoofAO", "StoneCol", "SnowP", "RegionP", "GwrData", "WinterP", "SunDir", "NonWinterP"\n'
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
        '    float roofSnow = saturate(aboveSnow * smoothstep(0.30, 0.58, WN.z - max(0.0, aspectRoof) * 0.14 * meltRoof) * 0.97);\n'
        '    float eaveCrust = smoothstep(0.006, 0.018, length(fwidth(WN))) * roofSnow;\n'
        '    float3 roofSnowCol = lerp(float3(0.73, 0.83, 0.97), float3(0.96, 0.98, 1.00), smoothstep(0.36, 0.76, WN.z) + eaveCrust * 0.25);\n'
        '    rCol = lerp(rCol, roofSnowCol, roofSnow);\n'
        '    roofRough = lerp(roofRough, 0.52, roofSnow);',
    )
    # Preserve Phase 3 balcony & sill geraniums
    src = src.replace(
        'if (arch == 3 && !isHighAlpine && fv >= 0.045 && fv < 0.21)\n'
        '{\n'
        '    float baluster = smoothstep(0.32, 0.48, abs(frac(uCoord / 18.0) - 0.5));\n'
        '    float topRail = smoothstep(0.18, 0.21, fv);\n'
        '    return float4(lerp(float3(0.28, 0.17, 0.10), float3(0.46, 0.30, 0.18), max(baluster * 0.75, topRail)), 0.80);\n'
        '}',
        'if (arch == 3 && !isHighAlpine && fv >= 0.045 && fv < 0.23)\n'
        '{\n'
        '    float warmBloom = saturate(1.0 - saturate(WinterP.x * 2.5) - saturate(NonWinterP.y * 0.90) - saturate((SnowP.y - 0.35) * 1.4));\n'
        '    if (warmBloom > 0.15 && distM < 220.0 && fv >= 0.155 && fv < 0.23 && sin(uCoord * 0.045 + seed * 6.2) > -0.18)\n'
        '    {\n'
        '        float gF = frac(sin(dot(floor(float2(uCoord, vCoord) * 0.14), float2(127.1, 311.7))) * 43758.5453);\n'
        '        float3 leafG = float3(0.06, 0.22, 0.06);\n'
        '        float3 gerRed = (seed3 > 0.32) ? float3(0.76, 0.06, 0.10) : float3(0.84, 0.18, 0.34);\n'
        '        float3 boxCol = lerp(leafG, gerRed, smoothstep(0.38, 0.72, gF) * warmBloom);\n'
        '        return float4(boxCol, 0.76);\n'
        '    }\n'
        '    if (fv < 0.21)\n'
        '    {\n'
        '        float baluster = smoothstep(0.32, 0.48, abs(frac(uCoord / 18.0) - 0.5));\n'
        '        float topRail = smoothstep(0.18, 0.21, fv);\n'
        '        return float4(lerp(float3(0.28, 0.17, 0.10), float3(0.46, 0.30, 0.18), max(baluster * 0.75, topRail)), 0.80);\n'
        '    }\n'
        '}',
    )
    src = src.replace(
        'if (inSill) return float4(StoneCol * 0.74, 0.80);',
        'if (inSill)\n'
        '{\n'
        '    float warmBloom = saturate(1.0 - saturate(WinterP.x * 2.5) - saturate(NonWinterP.y * 0.90) - saturate((SnowP.y - 0.35) * 1.4));\n'
        '    if (warmBloom > 0.18 && distM < 180.0 && wHash > 0.44 && fu > (winMargin - 0.01) && fu < (1.0 - winMargin + 0.01))\n'
        '    {\n'
        '        float fDot = frac(sin(dot(floor(float2(uCoord, vCoord) * 0.18), float2(127.1, 311.7))) * 43758.5453);\n'
        '        float3 gerCol = (wHash > 0.76) ? float3(0.86, 0.20, 0.36) : float3(0.78, 0.05, 0.09);\n'
        '        return float4(lerp(float3(0.06, 0.21, 0.05), gerCol, smoothstep(0.35, 0.68, fDot) * warmBloom), 0.74);\n'
        '    }\n'
        '    float sillSnow = smoothstep(0.10, 0.45, WinterP.x) * smoothstep(0.20, 0.235, fv);\n'
        '    return float4(lerp(StoneCol * 0.74, float3(0.92, 0.95, 1.00), sillSnow * 0.90), lerp(0.80, 0.56, sillSnow));\n'
        '}',
    )
    # Snow Ultra Improvement #4: Banked winter snowdrifts nestled around building ground-floor plinths + icy contact crease!
    src = src.replace(
        'float plinthAO = smoothstep(-20.0, 110.0, hAboveRoadCm);\n'
        'baseCol *= lerp(0.68, 1.0, plinthAO);',
        'float plinthAO = smoothstep(-20.0, 110.0, hAboveRoadCm);\n'
        'baseCol *= lerp(0.68, 1.0, plinthAO);\n'
        'if (WinterP.x > 0.10)\n'
        '{\n'
        '    float driftWave = 32.0 + 38.0 * sin(uCoord * 0.008 + seed * 6.28) + 18.0 * cos(uCoord * 0.023 - seed2 * 4.5);\n'
        '    float driftTopCm = clamp(WinterP.x * 78.0 + driftWave, 18.0, 128.0);\n'
        '    float snowPlinth = smoothstep(driftTopCm + 14.0, driftTopCm - 12.0, hAboveRoadCm) * smoothstep(0.10, 0.32, WinterP.x);\n'
        '    float contactCrease = smoothstep(driftTopCm + 26.0, driftTopCm + 4.0, hAboveRoadCm) * smoothstep(driftTopCm - 8.0, driftTopCm + 4.0, hAboveRoadCm) * smoothstep(0.10, 0.32, WinterP.x);\n'
        '    baseCol *= lerp(1.0, 0.72, contactCrease * 0.65);\n'
        '    if (snowPlinth > 0.02)\n'
        '    {\n'
        '        float3 driftCol = lerp(float3(0.72, 0.82, 0.95), float3(0.94, 0.96, 1.00), smoothstep(driftTopCm - 65.0, driftTopCm, hAboveRoadCm));\n'
        '        return float4(lerp(baseCol, driftCol, snowPlinth * 0.94), lerp(rough, 0.58, snowPlinth));\n'
        '    }\n'
        '}',
    )
    src = src.replace(
        '    must_connect_expr(gwr_pack, "", facade, "GwrData")',
        '    must_connect_expr(gwr_pack, "", facade, "GwrData")\n'
        '    must_connect_expr(winter_p, "", facade, "WinterP")\n'
        '    must_connect_expr(sun_p, "", facade, "SunDir")\n'
        '    must_connect_expr(nw_p, "", facade, "NonWinterP")',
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

    ns = {"__name__": "snow_ultra_gwr_patch", "__file__": gwr_script}
    exec(compile(src, gwr_script, "exec"), ns)
    gwr_tex = unreal.load_asset(f"{DEST_TEX}/T_GwrWangen") or ns["import_gwr_texture"]()
    ns["rebuild_buildings_shader"](mpc, gwr_tex)
    unreal.log("[SnowUltra] Upgraded M_SwissBuildings3D with plinth snowdrifts, sill snow & eave overhangs!")


def upgrade_snowflake_atlas(mpc, atlas_tex):
    """Improvement #5: 4-variant photographic crystal/clump/sleet/bokeh atlas + headlight & alpenglow scatter!"""
    path = f"{DEST_MAT}/M_AlpineSnowflake"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset("M_AlpineSnowflake", DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_TRANSLUCENT)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    mat.set_editor_property("two_sided", True)
    try:
        mat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass

    uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -920, -240)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -920, -100)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -920, 40)
    rnd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionPerInstanceRandom, -920, 180)
    sun_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -920, 320)
    sun_p.set_editor_property("collection", mpc); sun_p.set_editor_property("parameter_name", "WinterSunDir")
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -920, 460)
    snow_p.set_editor_property("collection", mpc); snow_p.set_editor_property("parameter_name", "SnowParams")

    # Pick quadrant 0..3 from PerInstanceRandom (close foreground flakes < 3.6m bias toward soft optical bokeh quad 3!)
    sub_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -620, -160)
    sub_uv.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    sub_uv.set_editor_property("inputs", make_custom_inputs(["UV", "WP", "CP", "R"]))
    sub_uv.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
int tile = (distM < 3.6 && R > 0.35) ? 3 : int(floor(frac(R * 4.0) * 4.0));
float qx = float(tile & 1) * 0.5;
float qy = float((tile >> 1) & 1) * 0.5;
return float2(qx, qy) + clamp(UV, 0.02, 0.98) * 0.5;
""")
    must_connect_expr(uv, "", sub_uv, "UV")
    must_connect_expr(wpos, "", sub_uv, "WP")
    must_connect_expr(cpos, "", sub_uv, "CP")
    must_connect_expr(rnd, "", sub_uv, "R")

    s_atl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -360, -180)
    s_atl.texture = atlas_tex
    must_connect_expr(sub_uv, "", s_atl, "UVs")

    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -60, -80)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["Tex", "TexA", "WP", "CP", "SunDir", "SnowP"]))
    hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float nearFade = smoothstep(0.65, 1.55, distM);
float farFade = smoothstep(26.0, 6.0, distM);
float daylight = saturate(SunDir.w);
float alpenglow = smoothstep(0.32, 0.04, SunDir.z) * daylight;
float nightGlow = saturate(SnowP.w);
// Bright luminous scatter when flakes pass near the rider's forward bike headlight at night!
float headCone = nightGlow * smoothstep(18.0, 2.5, distM);
float3 dayCol = lerp(float3(0.86, 0.92, 1.00), float3(1.00, 0.86, 0.78), alpenglow * 0.55);
float3 nightCol = lerp(float3(0.35, 0.44, 0.62), float3(1.15, 1.08, 0.95), headCone);
float3 col = Tex.rgb * lerp(nightCol, dayCol, daylight) * lerp(0.85, 1.45, max(daylight * 0.6, headCone));
float alpha = saturate(TexA * nearFade * farFade * lerp(0.68, 0.92, smoothstep(8.0, 2.5, distM)));
return float4(col, alpha);
""")
    must_connect_expr(s_atl, "RGB", hlsl, "Tex")
    must_connect_expr(s_atl, "A", hlsl, "TexA")
    must_connect_expr(wpos, "", hlsl, "WP")
    must_connect_expr(cpos, "", hlsl, "CP")
    must_connect_expr(sun_p, "", hlsl, "SunDir")
    must_connect_expr(snow_p, "", hlsl, "SnowP")

    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 220, -140)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    ma = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 220, 20)
    ma.set_editor_property("r", False); ma.set_editor_property("g", False); ma.set_editor_property("b", False); ma.set_editor_property("a", True)
    must_connect_expr(hlsl, "", ma, ""); must_connect_prop(ma, "", unreal.MaterialProperty.MP_OPACITY)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[SnowUltra] Upgraded {path} with 4-variant crystal/bokeh atlas + headlight scatter!")


def upgrade_vehicle_roof_snow_caps(mpc):
    """Improvement #3b: Authentic winter snow hats on Swiss sedans, vans & PostAuto roofs (gated off in summer!)."""
    paints = [
        ("M_VehPaintSilver",     (0.56, 0.59, 0.62), 0.22, 0.80),
        ("M_VehPaintAnthracite", (0.08, 0.10, 0.14), 0.20, 0.78),
        ("M_VehPaintAlpineBlue", (0.06, 0.22, 0.52), 0.20, 0.78),
        ("M_VehPaintWhite",      (0.84, 0.85, 0.86), 0.24, 0.25),
        ("M_VehPostYellow",      (0.96, 0.72, 0.02), 0.22, 0.15),
    ]
    for name, rgb, rgh, met in paints:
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
        wn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -680, -140)
        wp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -680, 0)
        win_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -680, 160)
        win_p.set_editor_property("collection", mpc); win_p.set_editor_property("parameter_name", "WinterParams")

        hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -60)
        hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
        hlsl.set_editor_property("inputs", make_custom_inputs(["WN", "WP", "WinterP"]))
        hlsl.set_editor_property("code", f"""
float3 col = float3({rgb[0]:.3f}, {rgb[1]:.3f}, {rgb[2]:.3f});
float rgh = {rgh:.3f};
float cap = 0.0;
if (WinterP.x > 0.16)
{{
    float n = frac(sin(dot(floor(WP.xy * 0.08), float2(127.1, 311.7))) * 43758.5453);
    cap = smoothstep(0.74, 0.92, WN.z + (n - 0.5) * 0.08) * smoothstep(0.16, 0.48, WinterP.x) * 0.88;
}}
col = lerp(col, float3(0.92, 0.95, 0.99), cap);
rgh = lerp(rgh, 0.56, cap);
return float4(col, rgh);
""")
        must_connect_expr(wn, "", hlsl, "WN")
        must_connect_expr(wp, "", hlsl, "WP")
        must_connect_expr(win_p, "", hlsl, "WinterP")

        mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 80, -140)
        mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
        must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_BASE_COLOR)

        mr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 80, 0)
        mr.set_editor_property("r", False); mr.set_editor_property("g", False); mr.set_editor_property("b", False); mr.set_editor_property("a", True)
        must_connect_expr(hlsl, "", mr, ""); must_connect_prop(mr, "", unreal.MaterialProperty.MP_ROUGHNESS)

        met_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 80, 140)
        met_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
        met_hlsl.set_editor_property("inputs", make_custom_inputs(["WN", "WinterP"]))
        met_hlsl.set_editor_property("code", f"float cap = smoothstep(0.74, 0.92, WN.z) * smoothstep(0.16, 0.48, WinterP.x) * 0.88; return lerp({met:.3f}, 0.0, cap);")
        must_connect_expr(wn, "", met_hlsl, "WN")
        must_connect_expr(win_p, "", met_hlsl, "WinterP")
        must_connect_prop(met_hlsl, "", unreal.MaterialProperty.MP_METALLIC)

        mat_lib.recompile_material(mat)
        eal.save_asset(path, only_if_is_dirty=False)
    unreal.log("[SnowUltra] Upgraded Swiss vehicle paints with winter roof snow caps!")


def upgrade_conifer_heavy_snow_boughs(mpc):
    """Improvement #6: Heavy snow-weighted spruce bough WPO droop + icy subsurface glow (preserving Golden Larches!)."""
    p1_script = os.path.join(SCRIPT_DIR, "phase1_nonwinter_flora.py")
    with open(p1_script, "r", encoding="utf-8") as f:
        src = f.read()

    # Patch M_AlpenFoliageOpaque WPO & SSS in phase1_nonwinter_flora.py cleanly
    src = src.replace(
        '    sss_hlsl.set_editor_property("code", "return C * float3(0.45, 0.52, 0.28) * (1.0 - SM * 0.65);")',
        '    sss_hlsl.set_editor_property("code", "return lerp(C * float3(0.45, 0.52, 0.28), float3(0.42, 0.72, 1.00), SM * 0.82);")',
    )
    src = src.replace(
        '    wpo.set_editor_property("inputs", make_custom_inputs(["WP", "T", "WindP", "R"]))',
        '    win_p_f = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 780)\n'
        '    win_p_f.set_editor_property("collection", mpc); win_p_f.set_editor_property("parameter_name", "WinterParams")\n'
        '    wpo.set_editor_property("inputs", make_custom_inputs(["WP", "T", "WindP", "R", "WN", "WinterP"]))',
    )
    src = src.replace(
        'return float3(cos(dir) * sway, sin(dir) * sway, 0.0);',
        'float snowSag = -saturate((WinterP.x - 0.18) / 0.85) * smoothstep(0.10, 0.75, WN.z) * 16.0;\n'
        'return float3(cos(dir) * sway, sin(dir) * sway, snowSag);',
    )
    src = src.replace(
        '    must_connect_expr(rnd, "", wpo, "R")\n'
        '    must_connect_prop(wpo, "", unreal.MaterialProperty.MP_WORLD_POSITION_OFFSET)',
        '    must_connect_expr(rnd, "", wpo, "R")\n'
        '    must_connect_expr(wn, "", wpo, "WN")\n'
        '    must_connect_expr(win_p_f, "", wpo, "WinterP")\n'
        '    must_connect_prop(wpo, "", unreal.MaterialProperty.MP_WORLD_POSITION_OFFSET)',
    )

    ns = {"__name__": "snow_ultra_flora_patch", "__file__": p1_script}
    exec(compile(src, p1_script, "exec"), ns)
    ns["upgrade_opaque_seasonal"](mpc)
    unreal.log("[SnowUltra] Upgraded M_AlpenFoliageOpaque with heavy snow bough droop & icy SSS!")


def create_spray_and_dry_grass(mpc, snowbank_mat):
    # 1. M_TireSnowSpray (shared by traffic wheel snow-spray plumes & wind-shedding spruce snow puffs!)
    spray_path = f"{DEST_MAT}/M_TireSnowSpray"
    if eal.does_asset_exist(spray_path):
        mat = unreal.load_asset(spray_path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset("M_TireSnowSpray", DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_TRANSLUCENT)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    mat.set_editor_property("two_sided", True)
    try:
        mat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass
    uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -640, -140)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -640, 0)
    sun_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -640, 140)
    sun_p.set_editor_property("collection", mpc); sun_p.set_editor_property("parameter_name", "WinterSunDir")

    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, -40)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["UV", "WP", "SunDir"]))
    hlsl.set_editor_property("code", """
float2 d = (UV - 0.5) * 2.0;
float r = length(d);
float n = 0.5 + 0.5 * sin(UV.x * 11.0 + WP.x * 0.04) * cos(UV.y * 11.0 - WP.y * 0.04);
float puff = smoothstep(1.0, 0.14, r) * lerp(0.55, 1.10, n);
float day = saturate(SunDir.w);
float3 col = lerp(float3(0.40, 0.48, 0.62), float3(0.92, 0.95, 0.99), day);
return float4(col, saturate(puff * 0.44));
""")
    must_connect_expr(uv, "", hlsl, "UV")
    must_connect_expr(wpos, "", hlsl, "WP")
    must_connect_expr(sun_p, "", hlsl, "SunDir")
    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, -120)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    ma = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, 40)
    ma.set_editor_property("r", False); ma.set_editor_property("g", False); ma.set_editor_property("b", False); ma.set_editor_property("a", True)
    must_connect_expr(hlsl, "", ma, ""); must_connect_prop(ma, "", unreal.MaterialProperty.MP_OPACITY)
    mat_lib.recompile_material(mat)
    eal.save_asset(spray_path, only_if_is_dirty=False)
    unreal.log(f"[SnowUltra] Created {spray_path}")

    # 2. M_WinterDryGrass (frost-tipped dormant ochre winter grass stalks poking out of snowbanks)
    dg_path = f"{DEST_MAT}/M_WinterDryGrass"
    if eal.does_asset_exist(dg_path):
        dmat = unreal.load_asset(dg_path)
        mat_lib.delete_all_material_expressions(dmat)
    else:
        dmat = asset_tools.create_asset("M_WinterDryGrass", DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    dmat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    dmat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    dmat.set_editor_property("two_sided", True)
    try:
        dmat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass
    duv = mat_lib.create_material_expression(dmat, unreal.MaterialExpressionTextureCoordinate, -520, -100)
    dhlsl = mat_lib.create_material_expression(dmat, unreal.MaterialExpressionCustom, -200, -80)
    dhlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    dhlsl.set_editor_property("inputs", make_custom_inputs(["UV"]))
    dhlsl.set_editor_property("code", """
float3 dryOchre = lerp(float3(0.22, 0.16, 0.08), float3(0.46, 0.36, 0.19), UV.y);
float rimeTip = smoothstep(0.68, 0.96, UV.y);
return lerp(dryOchre, float3(0.86, 0.91, 0.97), rimeTip * 0.72);
""")
    must_connect_expr(duv, "", dhlsl, "UV")
    must_connect_prop(dhlsl, "", unreal.MaterialProperty.MP_BASE_COLOR)
    dr = mat_lib.create_material_expression(dmat, unreal.MaterialExpressionConstant, -200, 80)
    dr.set_editor_property("r", 0.78); must_connect_prop(dr, "", unreal.MaterialProperty.MP_ROUGHNESS)
    mat_lib.recompile_material(dmat)
    eal.save_asset(dg_path, only_if_is_dirty=False)
    unreal.log(f"[SnowUltra] Created {dg_path}")

    # 3. Import SM_SnowClod (bound to SSS M_SwissSnowbank!) & SM_WinterDryGrass
    for obj_name, asset_name, bound_mat in (
        ("SM_SnowClod.obj",       "SM_SnowClod",       snowbank_mat),
        ("SM_WinterDryGrass.obj", "SM_WinterDryGrass", dmat),
    ):
        src = os.path.join(RAW_MESH_DIR, obj_name)
        task = unreal.AssetImportTask()
        task.filename = src
        task.destination_path = DEST_MESH
        task.destination_name = asset_name
        task.replace_existing = True
        task.automated = True
        task.save = True
        opts = unreal.FbxImportUI()
        opts.import_mesh = True; opts.import_materials = False; opts.import_textures = False
        opts.static_mesh_import_data.combine_meshes = True
        opts.static_mesh_import_data.auto_generate_collision = False
        task.options = opts
        asset_tools.import_asset_tasks([task])
        mesh = unreal.load_asset(f"{DEST_MESH}/{asset_name}")
        if not mesh:
            raise RuntimeError(f"Failed importing {asset_name}")
        for idx in range(len(mesh.get_editor_property("static_materials"))):
            mesh.set_material(idx, bound_mat)
        eal.save_asset(f"{DEST_MESH}/{asset_name}", only_if_is_dirty=False)
        unreal.log(f"[SnowUltra] Imported & bound {asset_name}")


def main():
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    crystal_tex = unreal.load_asset(f"{DEST_TEX}/T_SnowMicroCrystalNormal")
    if not mpc or not crystal_tex:
        raise RuntimeError("Missing MPC_AlpenWeather or T_SnowMicroCrystalNormal!")

    snow_sets = import_snow_pbr_sets()
    snowbank_mat = upgrade_snowbank_sss(mpc, snow_sets, crystal_tex)
    upgrade_roads_and_terrain_snow_ultra(mpc, snow_sets)
    upgrade_buildings_plinth_drifts(mpc)
    upgrade_snowflake_atlas(mpc, snow_sets["flake_atlas"])
    upgrade_vehicle_roof_snow_caps(mpc)
    upgrade_conifer_heavy_snow_boughs(mpc)
    create_spray_and_dry_grass(mpc, snowbank_mat)
    unreal.log("[SnowUltra] === ALL 6 SNOW ULTRA SHADERS & ASSETS COMPLETE! ===")


if __name__ == "__main__":
    main()
