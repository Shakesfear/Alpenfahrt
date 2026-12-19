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


def get_or_create_material(name, dest=DEST):
    path = f"{dest}/{name}"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        if mat:
            mat_lib.delete_all_material_expressions(mat)
            return mat, path
    mat = asset_tools.create_asset(name, dest, unreal.Material, unreal.MaterialFactoryNew())
    return mat, path


def make_custom_inputs(names):
    out = []
    for nm in names:
        ci = unreal.CustomInput()
        ci.set_editor_property("input_name", nm)
        out.append(ci)
    return out


def build_weather_mpc():
    mpc_name = "MPC_AlpenWeather"
    mpc_path = f"{DEST}/{mpc_name}"
    if eal.does_asset_exist(mpc_path):
        mpc = unreal.load_asset(mpc_path)
    else:
        mpc = asset_tools.create_asset(mpc_name, DEST, unreal.MaterialParameterCollection, unreal.MaterialParameterCollectionFactoryNew())
    if not mpc:
        raise RuntimeError(f"Failed to load/create {mpc_path}")

    existing = {str(vp.get_editor_property("parameter_name")): vp for vp in mpc.get_editor_property("vector_parameters")}

    p_snow = existing.get("SnowParams", unreal.CollectionVectorParameter())
    p_snow.set_editor_property("parameter_name", "SnowParams")
    # X=SnowLineZCm, Y=SnowAmount, Z=Wetness, W=NightGlow
    p_snow.set_editor_property("default_value", unreal.LinearColor(140000.0, 0.85, 0.0, 0.0))

    p_wind = existing.get("WindCloudParams", unreal.CollectionVectorParameter())
    p_wind.set_editor_property("parameter_name", "WindCloudParams")
    # X=WindSpeedMs, Y=WindDirRad, Z=CloudCover, W=SunElevDeg
    p_wind.set_editor_property("default_value", unreal.LinearColor(4.5, 0.8, 0.35, 38.0))

    p_season = existing.get("SeasonParams", unreal.CollectionVectorParameter())
    p_season.set_editor_property("parameter_name", "SeasonParams")
    # X=SeasonIndex(0=Summer,1=Autumn,2=Winter), Y=AutumnLarchBlend[0..1], Z=SnowlineBiasCm, W=WildflowerBloom[0..1]
    p_season.set_editor_property("default_value", unreal.LinearColor(0.0, 0.0, 0.0, 1.0))

    p_region = existing.get("RegionParams", unreal.CollectionVectorParameter())
    p_region.set_editor_property("parameter_name", "RegionParams")
    # X=OriginElevationM (matches M_SwissBuildings3D altM = RegionP.x + WP.z * 0.01)
    p_region.set_editor_property("default_value", unreal.LinearColor(1175.0, 0.0, 0.0, 0.0))

    mpc.set_editor_property("vector_parameters", [p_snow, p_wind, p_season, p_region])
    eal.save_asset(mpc_path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhoto] Built & saved {mpc_path} (SnowParams + WindCloudParams + SeasonParams + RegionParams)")
    return mpc


def build_foliage_masters(mpc):
    # --- 1. M_AlpenFoliageMasked: Organic meadow color variation + Root AO + Sunlit SSS + Winter Frost + Wind Wave WPO! ---
    mat, path = get_or_create_material("M_AlpenFoliageMasked")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True)
    mat.set_editor_property("used_with_instanced_static_meshes", True)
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
    opos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionObjectPositionWS, -720, 100)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -720, 220)

    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 340)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")

    wind_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 460)
    wind_p.set_editor_property("collection", mpc)
    wind_p.set_editor_property("parameter_name", "WindCloudParams")

    # Albedo + Root AO + Natural Meadow/Forest Hue Variation + Winter Snow Dusting HLSL
    col_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -320, -280)
    col_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    col_hlsl.set_editor_property("description", "AlpineFoliageColorAndSSS")
    col_hlsl.set_editor_property("inputs", make_custom_inputs(["BaseTex", "Tint", "R", "WP", "OP", "SnowP"]))
    col_hlsl.set_editor_property("code", """
float3 col = BaseTex.rgb * Tint.rgb;

// Macro world-space meadow pasture patchiness (lush emerald + sunlit golden clover + rich alpine olive!)
float macroN = 0.5 + 0.5 * sin(WP.x * 0.00085 + sin(WP.y * 0.00062) * 1.8) * cos(WP.y * 0.00073);
float3 lushTint = float3(0.84, 1.12, 0.72);
float3 warmMeadow = float3(1.14, 1.06, 0.66);
float3 deepAlpine = float3(0.76, 0.94, 0.68);
float3 instVar = (R < 0.5) ? lerp(deepAlpine, lushTint, R * 2.0) : lerp(lushTint, warmMeadow, (R - 0.5) * 2.0);
col *= lerp(instVar, warmMeadow, macroN * 0.30);

// Root-to-tip vertical Ambient Occlusion (subtly grounds blades into soil while tips catch sunlight!)
float relH = saturate((WP.z - OP.z) / 38.0);
float rootAO = lerp(0.46, 1.12, pow(relH, 0.65));
col *= rootAO;

// Subtle winter snow/frost dusting on pine/fir canopies & shrubs above live SnowLineZCm!
float snowLineZ = SnowP.x;
float snowAmt = saturate(SnowP.y);
float aboveSnow = smoothstep(-2000.0, 14000.0, WP.z - snowLineZ);
float frostMask = aboveSnow * snowAmt * saturate(0.28 + 0.42 * relH) * 0.68;
col = lerp(col, float3(0.84, 0.89, 0.95), frostMask);

float sssBoost = lerp(0.25, 0.78, relH) * (1.0 - frostMask * 0.6);
return float4(col, sssBoost);
""")
    must_connect_expr(albedo, "", col_hlsl, "BaseTex")
    must_connect_expr(tint, "", col_hlsl, "Tint")
    must_connect_expr(per_rand, "", col_hlsl, "R")
    must_connect_expr(wpos, "", col_hlsl, "WP")
    must_connect_expr(opos, "", col_hlsl, "OP")
    must_connect_expr(snow_p, "", col_hlsl, "SnowP")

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

    # Alpha mask
    alpha_samp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -320, 40)
    alpha_samp.set_editor_property("parameter_name", "AlphaMaskTex")
    alpha_samp.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_MASKS
    if fallback_alp:
        alpha_samp.texture = fallback_alp
    must_connect_prop(alpha_samp, "R", unreal.MaterialProperty.MP_OPACITY_MASK)

    # Roughness (sunlit dew-fresh meadow sheen ~0.52)
    rough = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -40, 140)
    rough.set_editor_property("r", 0.54)
    must_connect_prop(rough, "", unreal.MaterialProperty.MP_ROUGHNESS)

    # Normal
    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -320, 240)
    nor.set_editor_property("parameter_name", "NormalTex")
    nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fallback_nor:
        nor.texture = fallback_nor
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)

    # Rolling Swiss Alpine Wind Wave WPO (anchored cleanly at root so blades bend smoothly, never slide!)
    wpo_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -320, 460)
    wpo_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    wpo_hlsl.set_editor_property("description", "AlpineWindSwayWPO")
    wpo_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "OP", "T", "R", "WindP"]))
    wpo_hlsl.set_editor_property("code", """
float windSpd = clamp(WindP.x, 0.8, 18.0);
float windDir = WindP.y;
float2 dir2 = float2(sin(windDir), -cos(windDir));
float relH = saturate((WP.z - OP.z) / 45.0);
float bend = relH * relH;

// Rolling macro gust wave + high-frequency blade flutter
float phase = dot(WP.xy * 0.0042, dir2) - T * (1.4 + windSpd * 0.22);
float gust = sin(phase) * 0.65 + sin(phase * 2.13 + R * 6.283) * 0.35;
float ampCm = clamp(1.8 + windSpd * 0.48, 1.8, 7.8) * bend;
return float3(dir2.x * gust * ampCm, dir2.y * gust * ampCm, -abs(gust) * ampCm * 0.18);
""")
    must_connect_expr(wpos, "", wpo_hlsl, "WP")
    must_connect_expr(opos, "", wpo_hlsl, "OP")
    must_connect_expr(time_n, "", wpo_hlsl, "T")
    must_connect_expr(per_rand, "", wpo_hlsl, "R")
    must_connect_expr(wind_p, "", wpo_hlsl, "WindP")
    must_connect_prop(wpo_hlsl, "", unreal.MaterialProperty.MP_WORLD_POSITION_OFFSET)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhoto] Upgraded & saved {path} (Meadow Variation + Root AO + Winter Frost + Wind Wave WPO!)")

    # --- 2. M_AlpenFoliageOpaque: Pine needles & woody shrubs with hue variation + winter snow dusting ---
    omat, opath = get_or_create_material("M_AlpenFoliageOpaque")
    omat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    omat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    omat.set_editor_property("two_sided", True)
    omat.set_editor_property("used_with_instanced_static_meshes", True)

    fb_pd = unreal.load_asset("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/Textures/pine_tree_01_twig_diff")
    fb_pn = unreal.load_asset("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/Textures/pine_tree_01_twig_nor_gl")

    o_alb = mat_lib.create_material_expression(omat, unreal.MaterialExpressionTextureSampleParameter2D, -680, -280)
    o_alb.set_editor_property("parameter_name", "AlbedoTex")
    if fb_pd:
        o_alb.texture = fb_pd

    o_tint = mat_lib.create_material_expression(omat, unreal.MaterialExpressionVectorParameter, -680, -480)
    o_tint.set_editor_property("parameter_name", "TintColor")
    o_tint.set_editor_property("default_value", unreal.LinearColor(1.0, 1.0, 1.0, 1.0))

    o_rand = mat_lib.create_material_expression(omat, unreal.MaterialExpressionPerInstanceRandom, -680, -80)
    o_wp = mat_lib.create_material_expression(omat, unreal.MaterialExpressionWorldPosition, -680, 40)
    o_wn = mat_lib.create_material_expression(omat, unreal.MaterialExpressionVertexNormalWS, -680, 160)
    o_time = mat_lib.create_material_expression(omat, unreal.MaterialExpressionTime, -680, 260)
    o_sp = mat_lib.create_material_expression(omat, unreal.MaterialExpressionCollectionParameter, -680, 360)
    o_sp.set_editor_property("collection", mpc)
    o_sp.set_editor_property("parameter_name", "SnowParams")
    o_wind = mat_lib.create_material_expression(omat, unreal.MaterialExpressionCollectionParameter, -680, 460)
    o_wind.set_editor_property("collection", mpc)
    o_wind.set_editor_property("parameter_name", "WindCloudParams")
    o_seas = mat_lib.create_material_expression(omat, unreal.MaterialExpressionCollectionParameter, -680, 560)
    o_seas.set_editor_property("collection", mpc)
    o_seas.set_editor_property("parameter_name", "SeasonParams")

    o_hlsl = mat_lib.create_material_expression(omat, unreal.MaterialExpressionCustom, -300, -220)
    o_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    o_hlsl.set_editor_property("description", "AlpinePineSnowSeasonColor")
    o_hlsl.set_editor_property("inputs", make_custom_inputs(["BaseTex", "Tint", "R", "WP", "WN", "SnowP", "SeasonP"]))
    o_hlsl.set_editor_property("code", """
float3 col = BaseTex.rgb * Tint.rgb * lerp(float3(0.84, 0.94, 0.80), float3(1.10, 1.04, 0.86), R);
// Seasonal hook: golden European Larch / autumn foliage shift driven cleanly by SeasonParams.y
float autumn = saturate(SeasonP.y) * smoothstep(0.25, 0.72, R);
col = lerp(col, col * float3(1.48, 1.02, 0.34), autumn * 0.85);
float aboveSnow = smoothstep(-2000.0, 14000.0, WP.z - (SnowP.x + SeasonP.z));
float snowCap = aboveSnow * saturate(SnowP.y) * smoothstep(0.15, 0.72, WN.z) * 0.78;
return lerp(col, float3(0.85, 0.90, 0.96), snowCap);
""")
    must_connect_expr(o_alb, "", o_hlsl, "BaseTex")
    must_connect_expr(o_tint, "", o_hlsl, "Tint")
    must_connect_expr(o_rand, "", o_hlsl, "R")
    must_connect_expr(o_wp, "", o_hlsl, "WP")
    must_connect_expr(o_wn, "", o_hlsl, "WN")
    must_connect_expr(o_sp, "", o_hlsl, "SnowP")
    must_connect_expr(o_seas, "", o_hlsl, "SeasonP")
    must_connect_prop(o_hlsl, "", unreal.MaterialProperty.MP_BASE_COLOR)

    o_sss_c = mat_lib.create_material_expression(omat, unreal.MaterialExpressionConstant3Vector, -300, 40)
    o_sss_c.set_editor_property("constant", unreal.LinearColor(0.32, 0.50, 0.18, 1.0))
    o_sss_m = mat_lib.create_material_expression(omat, unreal.MaterialExpressionMultiply, -80, 0)
    must_connect_expr(o_hlsl, "", o_sss_m, "A")
    must_connect_expr(o_sss_c, "", o_sss_m, "B")
    must_connect_prop(o_sss_m, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)

    o_r = mat_lib.create_material_expression(omat, unreal.MaterialExpressionConstant, -80, 150)
    o_r.set_editor_property("r", 0.64)
    must_connect_prop(o_r, "", unreal.MaterialProperty.MP_ROUGHNESS)

    o_nor = mat_lib.create_material_expression(omat, unreal.MaterialExpressionTextureSampleParameter2D, -340, 260)
    o_nor.set_editor_property("parameter_name", "NormalTex")
    o_nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fb_pn:
        o_nor.texture = fb_pn
    must_connect_prop(o_nor, "", unreal.MaterialProperty.MP_NORMAL)

    # Coherent pivot-safe canopy wind sway (gated cleanly by WPO disable distance on ISMs!)
    o_wpo = mat_lib.create_material_expression(omat, unreal.MaterialExpressionCustom, -300, 460)
    o_wpo.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    o_wpo.set_editor_property("description", "AlpineConiferWindWPO")
    o_wpo.set_editor_property("inputs", make_custom_inputs(["WP", "T", "R", "WindP"]))
    o_wpo.set_editor_property("code", """
float windSpd = clamp(WindP.x, 0.8, 22.0);
float2 dir2 = float2(sin(WindP.y), -cos(WindP.y));
float phase = dot(WP.xy * 0.0018, dir2) - T * (0.9 + windSpd * 0.14) + R * 6.283;
float sway = (sin(phase) * 0.65 + sin(phase * 2.17) * 0.35) * clamp(1.5 + windSpd * 0.55, 1.5, 11.0);
return float3(dir2.x * sway, dir2.y * sway, 0.0);
""")
    must_connect_expr(o_wp, "", o_wpo, "WP")
    must_connect_expr(o_time, "", o_wpo, "T")
    must_connect_expr(o_rand, "", o_wpo, "R")
    must_connect_expr(o_wind, "", o_wpo, "WindP")
    must_connect_prop(o_wpo, "", unreal.MaterialProperty.MP_WORLD_POSITION_OFFSET)

    mat_lib.recompile_material(omat)
    eal.save_asset(opath, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhoto] Upgraded & saved {opath}")


def enable_nanite_and_fix_grass_meshes():
    mi_grass1 = unreal.load_asset("/Game/AlpenRide/Materials/FoliageInstances/MI_Grass1")
    mi_grass2 = unreal.load_asset("/Game/AlpenRide/Materials/FoliageInstances/MI_Grass2")
    if not mi_grass1 or not mi_grass2:
        raise RuntimeError(f"Missing MI_Grass1 ({mi_grass1}) or MI_Grass2 ({mi_grass2})!")

    targets = [
        ("/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/StaticMeshes/grass_medium_01_large_a_LOD0", mi_grass1),
        ("/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/StaticMeshes/grass_medium_01_large_b_LOD0", mi_grass1),
        ("/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/StaticMeshes/grass_medium_01_tall_a_LOD0", mi_grass1),
        ("/Game/AlpenRide/Foliage/grass_medium_02/grass_medium_02_1k/StaticMeshes/grass_medium_02_d", mi_grass2),
        ("/Game/AlpenRide/Foliage/grass_medium_02/grass_medium_02_1k/StaticMeshes/grass_medium_02_e", mi_grass2),
    ]
    for asset_path, mat in targets:
        mesh = unreal.load_asset(asset_path)
        if not mesh:
            unreal.log_warning(f"[AlpenPhoto] Skipping missing grass mesh {asset_path}")
            continue
        mats = mesh.get_editor_property("static_materials")
        for sm in mats:
            sm.set_editor_property("material_interface", mat)
        mesh.set_editor_property("static_materials", mats)
        ns = mesh.get_editor_property("nanite_settings")
        ns.set_editor_property("enabled", True)
        try:
            ns.set_editor_property("preserve_area", True)
        except Exception:
            pass
        mesh.set_editor_property("nanite_settings", ns)
        eal.save_asset(asset_path, only_if_is_dirty=False)
        unreal.log(f"[AlpenPhoto] Enabled Nanite + bound {mat.get_name()} on {asset_path}")


def build_weather_road_material(name, tex_dir, base_uv_mul, is_cobble, mpc):
    mat, path = get_or_create_material(name)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    t_diff  = unreal.load_asset(f"{tex_dir}/T_Diff")
    t_nor   = unreal.load_asset(f"{tex_dir}/T_Normal")
    t_rough = unreal.load_asset(f"{tex_dir}/T_Roughness")
    if not (t_diff and t_nor and t_rough):
        raise RuntimeError(f"Missing road textures in {tex_dir}")

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -920, -180)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -920, 120)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -920, 260)

    # Decouple road aggregate tiling from variable road widths (5.1-9m) via world-space UVs!
    uv_scale = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -700, -180)
    uv_scale.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    uv_scale.set_editor_property("inputs", make_custom_inputs(["WP", "UV"]))
    if is_cobble:
        uv_scale.set_editor_property("code", f"return UV * {base_uv_mul:.3f};")
    else:
        uv_scale.set_editor_property("code", "return WP.xy / 190.0;")
    must_connect_expr(wpos, "", uv_scale, "WP")
    must_connect_expr(tc, "", uv_scale, "UV")

    s_d = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, -320)
    s_d.texture = t_diff
    must_connect_expr(uv_scale, "", s_d, "UVs")

    s_r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, -80)
    s_r.texture = t_rough
    s_r.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
    must_connect_expr(uv_scale, "", s_r, "UVs")

    s_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, 160)
    s_n.texture = t_nor
    s_n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(uv_scale, "", s_n, "UVs")

    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 380)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")

    road_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -140)
    road_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    road_hlsl.set_editor_property("description", "SwissWeatherRoadPBR")
    road_hlsl.set_editor_property("inputs", make_custom_inputs(["Diff", "Rough", "UV", "WP", "SnowP"]))
    cobble_flag = "1.0" if is_cobble else "0.0"
    road_hlsl.set_editor_property("code", f"""
float3 col = Diff.rgb;
float rough = clamp(Rough.r, 0.35, 0.94);
float isCobble = {cobble_flag};

// Subtle dual tire-wear tracks & gutter drainage lows (unified puddle mask across albedo/rough/normal!)
float laneDistL = abs(UV.x - 0.30);
float laneDistR = abs(UV.x - 0.70);
float rutMask = saturate(1.0 - min(laneDistL, laneDistR) * 7.5);
float wearTrack = (1.0 - isCobble) * rutMask;
float gutterMask = saturate(max(smoothstep(0.14, 0.02, UV.x), smoothstep(0.86, 0.98, UV.x)));
col *= lerp(1.0, 0.88, wearTrack);
rough = lerp(rough, rough * 0.84, wearTrack);

// Mortar crevice darkening on cobblestone (Via Tremola parallax feel without extra texture fetches)
float stoneLuma = dot(Diff.rgb, float3(0.299, 0.587, 0.114));
float cobbleAO = lerp(1.0, lerp(0.58, 1.04, saturate(stoneLuma * 1.9)), isCobble);
col *= cobbleAO;

// Subtle weathered road-edge dust/gravel darkening near outer borders
col = lerp(col, col * float3(0.92, 0.90, 0.84), gutterMask * 0.45);

// Live Weather Wetness & Drainage-Driven Rain Puddles (wheel ruts + gutter lows!)
float wetness = saturate(SnowP.z);
float puddleN = 0.5 + 0.5 * sin(WP.x * 0.0045 + sin(WP.y * 0.0052) * 2.1) * cos(WP.y * 0.0038 - WP.x * 0.0029);
float puddleMask = smoothstep(0.58, 0.80, puddleN + rutMask * 0.22 + gutterMask * 0.18) * wetness;
col *= lerp(1.0, 0.50, wetness * 0.76);
rough = lerp(rough, 0.24, wetness * 0.85);
rough = lerp(rough, 0.04, puddleMask);

// Winter shoulder snow dusting above live SnowLineZCm (center riding lanes stay plowed & grippy!)
float aboveSnow = smoothstep(-1500.0, 12000.0, WP.z - SnowP.x) * saturate(SnowP.y);
float edgeSnow = aboveSnow * smoothstep(0.20, 0.02, min(UV.x, 1.0 - UV.x)) * (0.65 + 0.35 * puddleN);
col = lerp(col, float3(0.86, 0.90, 0.96), edgeSnow);
rough = lerp(rough, 0.50, edgeSnow);

return float4(col, rough);
""")
    must_connect_expr(s_d, "", road_hlsl, "Diff")
    must_connect_expr(s_r, "", road_hlsl, "Rough")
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

    # Flatten normal inside unified rut/gutter puddles + animated concentric raindrop ripples!
    n_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 200)
    n_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    n_hlsl.set_editor_property("description", "PuddleFlatNormalWithRainRipples")
    n_hlsl.set_editor_property("inputs", make_custom_inputs(["N", "UV", "WP", "T", "SnowP"]))
    n_hlsl.set_editor_property("code", """
float wetness = saturate(SnowP.z);
float rutMask = saturate(1.0 - min(abs(UV.x - 0.30), abs(UV.x - 0.70)) * 7.5);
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
return normalize(lerp(N, puddleTarget, puddleMask * 0.92));
""")
    must_connect_expr(s_n, "", n_hlsl, "N")
    must_connect_expr(tc, "", n_hlsl, "UV")
    must_connect_expr(wpos, "", n_hlsl, "WP")
    must_connect_expr(time_n, "", n_hlsl, "T")
    must_connect_expr(snow_p, "", n_hlsl, "SnowP")
    must_connect_prop(n_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhoto] Upgraded & saved {path} (Wet Puddles + Tire Tracks + Winter Snow Shoulders!)")


def build_swiss_buildings_material(mpc):
    mat, path = get_or_create_material("M_SwissBuildings3D")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("two_sided", True)

    stucco_diff = unreal.load_asset("/Game/AlpenRide/Textures/white_stucco/T_Diff")
    stucco_nor  = unreal.load_asset("/Game/AlpenRide/Textures/white_stucco/T_Normal")
    roof_diff   = unreal.load_asset("/Game/AlpenRide/Textures/clay_roof_tiles_02/T_Diff")
    roof_nor    = unreal.load_asset("/Game/AlpenRide/Textures/clay_roof_tiles_02/T_Normal")
    stone_diff  = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Diff")
    if not (stucco_diff and stucco_nor and roof_diff and roof_nor and stone_diff):
        raise RuntimeError("Missing required Swiss building textures!")

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1400, -300)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -1400, -100)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1400, 100)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")

    uv_custom = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1050, -250)
    uv_custom.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_custom.set_editor_property("description", "TriplanarWallAndRoofUV")
    uv_custom.set_editor_property("inputs", make_custom_inputs(["WP", "WN"]))
    uv_custom.set_editor_property("code", """
float uWall = (abs(WN.x) > abs(WN.y)) ? WP.y : WP.x;
float2 wallUV = float2(uWall, WP.z) * 0.0028;
float2 roofUV = WP.xy * 0.0032;
return float4(wallUV.x, wallUV.y, roofUV.x, roofUV.y);
""")
    must_connect_expr(wpos, "", uv_custom, "WP")
    must_connect_expr(wnor, "", uv_custom, "WN")

    wall_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -820, -320)
    wall_uv.set_editor_property("r", True); wall_uv.set_editor_property("g", True)
    wall_uv.set_editor_property("b", False); wall_uv.set_editor_property("a", False)
    must_connect_expr(uv_custom, "", wall_uv, "")

    roof_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -820, -120)
    roof_uv.set_editor_property("r", False); roof_uv.set_editor_property("g", False)
    roof_uv.set_editor_property("b", True); roof_uv.set_editor_property("a", True)
    must_connect_expr(uv_custom, "", roof_uv, "")

    s_stucco = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, -450)
    s_stucco.texture = stucco_diff
    must_connect_expr(wall_uv, "", s_stucco, "UVs")

    s_roof = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, -200)
    s_roof.texture = roof_diff
    must_connect_expr(roof_uv, "", s_roof, "UVs")

    s_stone = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, 50)
    s_stone.texture = stone_diff
    must_connect_expr(wall_uv, "", s_stone, "UVs")

    s_snor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, 320)
    s_snor.texture = stucco_nor
    s_snor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(wall_uv, "", s_snor, "UVs")

    s_rnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, 540)
    s_rnor.texture = roof_nor
    s_rnor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(roof_uv, "", s_rnor, "UVs")

    # Albedo + Roughness (with Reflective Glass Windows & Winter Roof Snow!)
    facade = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, -220)
    facade.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    facade.set_editor_property("description", "SwissArchitecturePBR")
    facade.set_editor_property("inputs", make_custom_inputs(["WP", "WN", "StuccoCol", "RoofCol", "StoneCol", "SnowP"]))
    facade.set_editor_property("code", """
float2 bCell = floor(WP.xy / 1600.0);
float seed = frac(sin(dot(bCell, float2(127.1, 311.7))) * 43758.5453);
float seed2 = frac(sin(dot(bCell, float2(269.5, 183.3))) * 43758.5453);

// 1. Pitched & Flat Roofs + Live Winter Roof Snow above SnowLineZCm!
if (WN.z > 0.34)
{
    float3 roofTint = float3(0.86, 0.42, 0.30);
    if (seed > 0.80)      roofTint = float3(0.30, 0.32, 0.35);
    else if (seed > 0.56) roofTint = float3(0.56, 0.36, 0.28);
    float3 rCol = RoofCol * roofTint * 1.15;
    float roofRough = (seed > 0.80) ? 0.56 : 0.72;

    float aboveSnow = smoothstep(-2000.0, 10000.0, WP.z - SnowP.x) * saturate(SnowP.y);
    float roofSnow = aboveSnow * smoothstep(0.34, 0.65, WN.z) * 0.92;
    rCol = lerp(rCol, float3(0.88, 0.92, 0.97), roofSnow);
    roofRough = lerp(roofRough, 0.44, roofSnow);
    return float4(rCol, roofRough);
}

// 2. Swiss Facade Walls + Shuttered Reflective Windows
float uCoord = (abs(WN.x) > abs(WN.y)) ? WP.y : WP.x;
float vCoord = WP.z;

float3 wallTint = float3(0.95, 0.93, 0.87);
if (seed < 0.25)      wallTint = float3(0.92, 0.93, 0.94);
else if (seed < 0.48) wallTint = float3(0.93, 0.87, 0.76);
else if (seed < 0.68) wallTint = float3(0.86, 0.84, 0.79);
else if (seed > 0.82)
{
    float plank = 0.88 + 0.12 * sin(vCoord * 0.28);
    wallTint = float3(0.56, 0.37, 0.22) * plank;
}

float3 baseCol = StuccoCol * wallTint;
float rough = 0.84;

float storyH = 315.0;
float bayW = 265.0;
float fu = frac(uCoord / bayW);
float fv = frac(vCoord / storyH);

if (fv < 0.045)
{
    return float4(StoneCol * 0.78, 0.88);
}

// Window pane with dark glass + white Swiss frame + painted wooden shutters
bool inWin = (fu > 0.27 && fu < 0.73 && fv > 0.26 && fv < 0.78);
bool inFrame = (fu > 0.24 && fu < 0.76 && fv > 0.23 && fv < 0.81);
bool inShutter = ((fu > 0.10 && fu <= 0.24) || (fu >= 0.76 && fu < 0.90)) && (fv > 0.25 && fv < 0.79);

if (inWin)
{
    // Interior muntin crossbars
    bool muntin = (abs(fu - 0.50) < 0.018) || (abs(fv - 0.52) < 0.022);
    if (muntin) return float4(float3(0.90, 0.90, 0.88), 0.42);
    // Subtle dark interior depth gradient + glossy Lumen-reflective glass!
    float grad = lerp(0.55, 1.15, (fv - 0.26) / 0.52);
    return float4(float3(0.055, 0.085, 0.125) * grad, 0.07);
}
if (inFrame)
{
    return float4(float3(0.92, 0.91, 0.88), 0.55);
}
if (inShutter && seed2 > 0.22)
{
    float3 shutCol = (seed > 0.65) ? float3(0.48, 0.12, 0.10) : ((seed > 0.32) ? float3(0.11, 0.28, 0.16) : float3(0.32, 0.22, 0.14));
    float slats = 0.85 + 0.15 * sin(fv * 85.0);
    return float4(shutCol * slats, 0.68);
}

return float4(baseCol, rough);
""")
    must_connect_expr(wpos, "", facade, "WP")
    must_connect_expr(wnor, "", facade, "WN")
    must_connect_expr(s_stucco, "", facade, "StuccoCol")
    must_connect_expr(s_roof, "", facade, "RoofCol")
    must_connect_expr(s_stone, "", facade, "StoneCol")
    must_connect_expr(snow_p, "", facade, "SnowP")

    b_col = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 120, -280)
    b_col.set_editor_property("r", True); b_col.set_editor_property("g", True)
    b_col.set_editor_property("b", True); b_col.set_editor_property("a", False)
    must_connect_expr(facade, "", b_col, "")
    must_connect_prop(b_col, "", unreal.MaterialProperty.MP_BASE_COLOR)

    b_rgh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 120, -120)
    b_rgh.set_editor_property("r", False); b_rgh.set_editor_property("g", False)
    b_rgh.set_editor_property("b", False); b_rgh.set_editor_property("a", True)
    must_connect_expr(facade, "", b_rgh, "")
    must_connect_prop(b_rgh, "", unreal.MaterialProperty.MP_ROUGHNESS)

    # Cozy Warm Swiss Chalet Window Glow at Dusk & Alpine Night!
    em_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, 80)
    em_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    em_hlsl.set_editor_property("description", "SwissNightWindowGlow")
    em_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "WN", "SnowP"]))
    em_hlsl.set_editor_property("code", """
float nightGlow = saturate(SnowP.w);
if (nightGlow < 0.01 || WN.z > 0.34) return float3(0.0, 0.0, 0.0);

float uCoord = (abs(WN.x) > abs(WN.y)) ? WP.y : WP.x;
float vCoord = WP.z;
float storyH = 315.0;
float bayW = 265.0;
float2 winIdx = floor(float2(uCoord / bayW, vCoord / storyH));
float fu = frac(uCoord / bayW);
float fv = frac(vCoord / storyH);

bool inWin = (fu > 0.28 && fu < 0.72 && fv > 0.27 && fv < 0.77);
bool muntin = (abs(fu - 0.50) < 0.018) || (abs(fv - 0.52) < 0.022);
if (!inWin || muntin) return float3(0.0, 0.0, 0.0);

float h = frac(sin(dot(winIdx + floor(WP.xy / 1600.0) * 13.7, float2(127.1, 311.7))) * 43758.5453);
if (h < 0.44) return float3(0.0, 0.0, 0.0);

float3 warmCol = lerp(float3(1.0, 0.62, 0.24), float3(1.0, 0.84, 0.52), frac(h * 7.3));
float curtain = lerp(0.65, 1.15, (fv - 0.27) / 0.50);
return warmCol * curtain * nightGlow * 3.8;
""")
    must_connect_expr(wpos, "", em_hlsl, "WP")
    must_connect_expr(wnor, "", em_hlsl, "WN")
    must_connect_expr(snow_p, "", em_hlsl, "SnowP")
    must_connect_prop(em_hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    # Normal blend between stucco walls and roof tiles
    nor_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, 360)
    nor_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    nor_hlsl.set_editor_property("description", "SwissBuildingNormal")
    nor_hlsl.set_editor_property("inputs", make_custom_inputs(["WN", "StuccoN", "RoofN"]))
    nor_hlsl.set_editor_property("code", "return (WN.z > 0.34) ? RoofN : StuccoN;")
    must_connect_expr(wnor, "", nor_hlsl, "WN")
    must_connect_expr(s_snor, "", nor_hlsl, "StuccoN")
    must_connect_expr(s_rnor, "", nor_hlsl, "RoofN")
    must_connect_prop(nor_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhoto] Upgraded & saved {path} (Reflective Glass + Night Chalet Window Glow + Roof Snow!)")


def build_swiss_terrain_detail_material(mpc):
    mat, path = get_or_create_material("M_SwissTerrainDetail")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("tangent_space_normal", False)

    fn_sample = unreal.load_asset("/CesiumForUnreal/Materials/MaterialFunctions/MF_CesiumSampleRasterOverlay")
    if not fn_sample:
        raise RuntimeError("Missing MF_CesiumSampleRasterOverlay!")

    ov_call = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMaterialFunctionCall, -920, -520)
    ov_call.set_material_function(fn_sample)

    ov_tex = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureObjectParameter, -1320, -640)
    ov_tex.set_editor_property("parameter_name", "Overlay0_Texture")
    fb_grass = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    if fb_grass:
        ov_tex.texture = fb_grass

    ov_ts = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -1320, -480)
    ov_ts.set_editor_property("parameter_name", "Overlay0_TranslationScale")
    ov_ts.set_editor_property("default_value", unreal.LinearColor(0.0, 0.0, 1.0, 1.0))

    ov_uvidx = mat_lib.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -1320, -320)
    ov_uvidx.set_editor_property("parameter_name", "Overlay0_TextureCoordinateIndex")
    ov_uvidx.set_editor_property("default_value", 0.0)

    must_connect_expr(ov_tex, "", ov_call, "Texture")
    must_connect_expr(ov_ts, "RGBA", ov_call, "TranslationAndScale")
    must_connect_expr(ov_uvidx, "", ov_call, "TextureCoordinateIndex")

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1240, 20)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1240, 140)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -1240, 260)

    rock_diff_tex  = unreal.load_asset("/Game/AlpenRide/Foliage/rock_07/rock_07/Textures/rock_07_diff")
    rock_nor_tex   = unreal.load_asset("/Game/AlpenRide/Foliage/rock_07/rock_07/Textures/rock_07_nor_gl")
    stone_diff_tex = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Diff")
    stone_nor_tex  = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Normal")
    grass_diff_tex = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    grass_nor_tex  = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")

    uv_gen = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -940, 120)
    uv_gen.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_gen.set_editor_property("description", "AlpineTriplanarUVs")
    uv_gen.set_editor_property("inputs", make_custom_inputs(["WP", "WN"]))
    uv_gen.set_editor_property("code", """
float3 an = abs(WN);
float2 cliffUV = (an.x > an.y) ? float2(WP.y, WP.z) : float2(WP.x, WP.z);
float2 rockUV = cliffUV / 260.0;
float2 grassUV = WP.xy / 185.0;
return float4(rockUV.x, rockUV.y, grassUV.x, grassUV.y);
""")
    must_connect_expr(wpos, "", uv_gen, "WP")
    must_connect_expr(wnor, "", uv_gen, "WN")

    rock_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -700, 40)
    rock_uv.set_editor_property("r", True); rock_uv.set_editor_property("g", True)
    rock_uv.set_editor_property("b", False); rock_uv.set_editor_property("a", False)
    must_connect_expr(uv_gen, "", rock_uv, "")

    grass_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -700, 180)
    grass_uv.set_editor_property("r", False); grass_uv.set_editor_property("g", False)
    grass_uv.set_editor_property("b", True); grass_uv.set_editor_property("a", True)
    must_connect_expr(uv_gen, "", grass_uv, "")

    fine_mul = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -700, -110)
    fine_mul.set_editor_property("const_b", 2.7)
    must_connect_expr(rock_uv, "", fine_mul, "A")

    s_rock_d = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, -240)
    s_rock_d.texture = rock_diff_tex; must_connect_expr(rock_uv, "", s_rock_d, "UVs")
    s_stone_d = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, -40)
    s_stone_d.texture = stone_diff_tex; must_connect_expr(fine_mul, "", s_stone_d, "UVs")
    s_grass_d = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, 160)
    s_grass_d.texture = grass_diff_tex; must_connect_expr(grass_uv, "", s_grass_d, "UVs")

    s_rock_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, 360)
    s_rock_n.texture = rock_nor_tex; s_rock_n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(rock_uv, "", s_rock_n, "UVs")
    s_stone_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, 560)
    s_stone_n.texture = stone_nor_tex; s_stone_n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(fine_mul, "", s_stone_n, "UVs")
    s_grass_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, 760)
    s_grass_n.texture = grass_nor_tex; s_grass_n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(grass_uv, "", s_grass_n, "UVs")

    snow_param = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -520, -440)
    snow_param.set_editor_property("collection", mpc)
    snow_param.set_editor_property("parameter_name", "SnowParams")

    albedo_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -180)
    albedo_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    albedo_hlsl.set_editor_property("description", "SwissPhotorealTerrainAlbedo")
    albedo_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "WN", "OrthoCol", "RockCol", "StoneCol", "GrassCol", "SnowParams"]))
    albedo_hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);

float n1 = frac(sin(dot(floor(WP.xy / 320.0), float2(127.1, 311.7))) * 43758.5453);
float nMacro = sin(WP.x * 0.00018) * cos(WP.y * 0.00021) + 0.5 * sin((WP.x + WP.y) * 0.00045);
float nMeadow = 0.5 + 0.5 * sin(WP.x * 0.0014 + sin(WP.y * 0.0011) * 2.2) * cos(WP.y * 0.0013);
float strata = 0.88 + 0.24 * sin(WP.z * 0.018 + sin(WP.x * 0.004) * 2.5);

// 1. Steep Alpine Granite Cliff Cutbanks (<360m)
float nearCliffFade = saturate((360.0 - distM) / 240.0);
float cliffMask = smoothstep(0.11, 0.27, slope + (n1 - 0.5) * 0.04) * nearCliffFade;

float3 rawRock = lerp(RockCol, StoneCol, 0.42) * strata;
float3 ortho = OrthoCol.rgb;
float orthoLum = dot(ortho, float3(0.299, 0.587, 0.114));
float3 orthoTint = lerp(float3(0.55, 0.54, 0.51), ortho / max(orthoLum, 0.15), 0.35);
float3 alpineCliff = rawRock * orthoTint * 0.92;
float mossCrevice = smoothstep(0.42, 0.82, GrassCol.g - GrassCol.r * 0.65) * smoothstep(0.38, 0.14, slope);
alpineCliff = lerp(alpineCliff, GrassCol * float3(0.75, 0.92, 0.60), mossCrevice * 0.52);

// 2. Crisp Multi-Range Alpine Meadow & Soil Micro-Detail (0..260m — eliminates blurry flat satellite pixels!)
float midDetailFade = saturate((260.0 - distM) / 190.0);
float grassLum = dot(GrassCol, float3(0.28, 0.58, 0.14)) * 2.25;
float3 detailedOrtho = ortho * lerp(1.0, clamp(grassLum, 0.54, 1.56), midDetailFade * 0.78);
float isGreenish = smoothstep(-0.01, 0.09, ortho.g - ortho.r * 0.86);
float nearGrass = saturate((95.0 - distM) / 70.0);
float3 richTurf = GrassCol * lerp(float3(0.84, 1.02, 0.74), float3(1.06, 1.02, 0.70), nMeadow);
detailedOrtho = lerp(detailedOrtho, lerp(detailedOrtho, richTurf, 0.56), isGreenish * nearGrass);

float3 finalCol = lerp(detailedOrtho, alpineCliff, cliffMask);
float finalRough = lerp(0.90, 0.82, cliffMask);

// 3. Live Swiss Winter Mountain Snowline (MPC_AlpenWeather.SnowParams)
float snowLineZ = SnowParams.x;
float snowAmount = saturate(SnowParams.y);
float wetness = saturate(SnowParams.z);

float altAboveSnowCm = (WP.z - snowLineZ) + nMacro * 5500.0 + (n1 - 0.5) * 1800.0;
float altSnow = smoothstep(-2500.0, 12500.0, altAboveSnowCm);
float slopeSnow = smoothstep(0.44, 0.08, slope + nMacro * 0.05);
float snowMask = saturate(altSnow * slopeSnow * snowAmount);

float snowSparkle = 0.93 + 0.07 * sin(WP.x * 0.14) * cos(WP.y * 0.14);
float3 snowCol = float3(0.87, 0.91, 0.97) * snowSparkle;
finalCol = lerp(finalCol, snowCol, snowMask);
finalRough = lerp(finalRough, 0.42, snowMask);

finalCol *= lerp(1.0, 0.72, wetness * (1.0 - snowMask));
finalRough = lerp(finalRough, 0.28, wetness * (1.0 - snowMask));

return float4(finalCol, finalRough);
""")
    must_connect_expr(wpos, "", albedo_hlsl, "WP")
    must_connect_expr(cpos, "", albedo_hlsl, "CP")
    must_connect_expr(wnor, "", albedo_hlsl, "WN")
    must_connect_expr(ov_call, "", albedo_hlsl, "OrthoCol")
    must_connect_expr(s_rock_d, "", albedo_hlsl, "RockCol")
    must_connect_expr(s_stone_d, "", albedo_hlsl, "StoneCol")
    must_connect_expr(s_grass_d, "", albedo_hlsl, "GrassCol")
    must_connect_expr(snow_param, "", albedo_hlsl, "SnowParams")

    col_rgb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -240)
    col_rgb.set_editor_property("r", True); col_rgb.set_editor_property("g", True)
    col_rgb.set_editor_property("b", True); col_rgb.set_editor_property("a", False)
    must_connect_expr(albedo_hlsl, "", col_rgb, "")
    must_connect_prop(col_rgb, "", unreal.MaterialProperty.MP_BASE_COLOR)

    rough_a = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -60)
    rough_a.set_editor_property("r", False); rough_a.set_editor_property("g", False)
    rough_a.set_editor_property("b", False); rough_a.set_editor_property("a", True)
    must_connect_expr(albedo_hlsl, "", rough_a, "")
    must_connect_prop(rough_a, "", unreal.MaterialProperty.MP_ROUGHNESS)

    nor_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 420)
    nor_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    nor_hlsl.set_editor_property("description", "SwissSlopeTriplanarNormalWS")
    nor_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "WN", "RockNor", "StoneNor", "GrassNor"]))
    nor_hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);
float nearCliffFade = saturate((320.0 - distM) / 220.0);
float cliffMask = smoothstep(0.11, 0.27, slope) * nearCliffFade;
float nearGrassFade = saturate((180.0 - distM) / 140.0);

float3 rn = normalize(RockNor + float3(StoneNor.xy * 0.65, 0.0));
float3 gn = GrassNor;

float3 an = abs(WN);
float3 rockWS;
if (an.x > an.y)
{
    float s = (WN.x >= 0.0) ? 1.0 : -1.0;
    rockWS = normalize(WN + float3(0.0, rn.x * s, rn.y) * 1.25);
}
else
{
    float s = (WN.y >= 0.0) ? 1.0 : -1.0;
    rockWS = normalize(WN + float3(rn.x * s, 0.0, rn.y) * 1.25);
}

float3 grassWS = normalize(WN + float3(gn.x, gn.y, 0.0) * (0.95 * nearGrassFade));
return normalize(lerp(grassWS, rockWS, cliffMask));
""")
    must_connect_expr(wpos, "", nor_hlsl, "WP")
    must_connect_expr(cpos, "", nor_hlsl, "CP")
    must_connect_expr(wnor, "", nor_hlsl, "WN")
    must_connect_expr(s_rock_n, "", nor_hlsl, "RockNor")
    must_connect_expr(s_stone_n, "", nor_hlsl, "StoneNor")
    must_connect_expr(s_grass_n, "", nor_hlsl, "GrassNor")
    must_connect_prop(nor_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhoto] Upgraded & saved {path} (260m Crisp Turf/Rock Micro-Detail + Live Snowline!)")


def build_alpine_water_material(mpc):
    mat, path = get_or_create_material("M_SwissAlpineWater")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("tangent_space_normal", False)

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -720, -160)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -720, -40)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -720, 80)
    wind_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 200)
    wind_p.set_editor_property("collection", mpc)
    wind_p.set_editor_property("parameter_name", "WindCloudParams")

    # Glacial Swiss turquoise-teal base color (Hardware Ray-Traced Lumen supplies full mirror reflections of mountains & sky!)
    w_col = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -160)
    w_col.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    w_col.set_editor_property("description", "AlpineGlacialWaterColor")
    w_col.set_editor_property("inputs", make_custom_inputs(["WP", "CP"]))
    w_col.set_editor_property("code", """
float3 V = normalize(CP - WP);
float fres = pow(1.0 - saturate(V.z), 3.0);
float3 deepAlpine = float3(0.015, 0.075, 0.115);   // Deep glacial Lake Lucerne / Palpuognasee teal
float3 shallowTurq = float3(0.035, 0.175, 0.195);  // Mineral-rich Swiss emerald turquoise
float varN = 0.5 + 0.5 * sin(WP.x * 0.00045) * cos(WP.y * 0.00052);
float3 waterCol = lerp(deepAlpine, shallowTurq, varN * 0.55);
return lerp(waterCol, float3(0.18, 0.28, 0.38), fres * 0.35);
""")
    must_connect_expr(wpos, "", w_col, "WP")
    must_connect_expr(cpos, "", w_col, "CP")
    must_connect_prop(w_col, "", unreal.MaterialProperty.MP_BASE_COLOR)

    spec = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -80, -20)
    spec.set_editor_property("r", 0.96)
    must_connect_prop(spec, "", unreal.MaterialProperty.MP_SPECULAR)

    rough = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -80, 80)
    rough.set_editor_property("r", 0.045)
    must_connect_prop(rough, "", unreal.MaterialProperty.MP_ROUGHNESS)

    # Dual scrolling wind-driven procedural wave ripples (World Space Normal)
    w_nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, 200)
    w_nor.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    w_nor.set_editor_property("description", "AlpineWaterRippleNormalWS")
    w_nor.set_editor_property("inputs", make_custom_inputs(["WP", "T", "WindP"]))
    w_nor.set_editor_property("code", """
float windSpd = clamp(WindP.x, 1.0, 16.0);
float spd = 0.7 + windSpd * 0.12;
float2 p = WP.xy * 0.014;
float w1 = sin(p.x * 1.1 + p.y * 0.7 + T * spd * 1.4);
float w2 = cos(p.x * -0.8 + p.y * 1.3 - T * spd * 1.1);
float w3 = sin(p.x * 2.7 - p.y * 2.1 + T * spd * 2.3);
float w4 = cos(p.x * 4.2 + p.y * 3.5 - T * spd * 2.9);
float amp = clamp(0.025 + windSpd * 0.0045, 0.025, 0.095);
float nx = (w1 * 0.45 + w3 * 0.35 + w4 * 0.20) * amp;
float ny = (w2 * 0.45 - w3 * 0.30 + w4 * 0.25) * amp;
return normalize(float3(nx, ny, 1.0));
""")
    must_connect_expr(wpos, "", w_nor, "WP")
    must_connect_expr(time_n, "", w_nor, "T")
    must_connect_expr(wind_p, "", w_nor, "WindP")
    must_connect_prop(w_nor, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhoto] Built & saved {path} (Reflective Glacial Alpine Water with Wind Ripples!)")


def build_volumetric_cloud_material(mpc):
    mat, path = get_or_create_material("M_AlpenVolumetricCloud")
    mat.set_editor_property("material_domain", unreal.MaterialDomain.MD_VOLUME)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_ADDITIVE)

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -720, -140)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -720, 0)
    wind_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 140)
    wind_p.set_editor_property("collection", mpc)
    wind_p.set_editor_property("parameter_name", "WindCloudParams")

    # Volumetric Cloud Albedo & Extinction driven live by Weather.CloudCover & WindSpeedMs!
    cloud_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -320, -80)
    cloud_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    cloud_hlsl.set_editor_property("description", "AlpineVolumetricCloudField")
    cloud_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "T", "WindP"]))
    cloud_hlsl.set_editor_property("code", """
float windSpd = clamp(WindP.x, 1.0, 22.0);
float windDir = WindP.y;
float cover = saturate(WindP.z);

float2 drift = float2(sin(windDir), -cos(windDir)) * T * (350.0 + windSpd * 90.0);
float2 p = (WP.xy + drift) * 0.0000018;

// Multi-octave organic Alpine cumulus FBM (billowy puffs + wispy high edges)
float f1 = 0.5 + 0.5 * sin(p.x * 6.28 + sin(p.y * 4.7) * 1.4) * cos(p.y * 5.9 + sin(p.x * 3.8));
float f2 = 0.5 + 0.5 * sin(p.x * 13.7 - p.y * 11.3 + 1.2) * cos(p.y * 14.9 + p.x * 9.1);
float f3 = 0.5 + 0.5 * sin(p.x * 29.3 + p.y * 23.1) * cos(p.y * 27.7 - p.x * 19.4);
float shape = f1 * 0.58 + f2 * 0.28 + f3 * 0.14;

// Vertical cumulus profile aligned with VolumetricCloudComponent (base 2.8km, height 5.0km -> top 7.8km)
float normH = saturate((WP.z - 280000.0) / 500000.0);
float hProfile = smoothstep(0.0, 0.16, normH) * smoothstep(1.0, 0.42, normH);

float thresh = lerp(0.76, 0.26, cover);
float density = saturate((shape - thresh) / max(0.18, 1.0 - thresh)) * hProfile;
float extinction = clamp(density * lerp(0.008, 0.032, cover), 0.0, 0.08);

// Stormy blue-gray cloud albedo under heavy cover, crisp bright white cumulus in fair Alpine sun!
float3 cloudAlb = clamp(lerp(float3(0.96, 0.97, 0.99), float3(0.58, 0.63, 0.72), smoothstep(0.55, 0.95, cover)), 0.0, 1.0);
return float4(cloudAlb, extinction);
""")
    must_connect_expr(wpos, "", cloud_hlsl, "WP")
    must_connect_expr(time_n, "", cloud_hlsl, "T")
    must_connect_expr(wind_p, "", cloud_hlsl, "WindP")

    alb_prop = getattr(unreal.MaterialProperty, "MP_ALBEDO", unreal.MaterialProperty.MP_BASE_COLOR)
    ext_prop = getattr(unreal.MaterialProperty, "MP_EXTINCTION", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)

    alb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 20, -140)
    alb.set_editor_property("r", True); alb.set_editor_property("g", True)
    alb.set_editor_property("b", True); alb.set_editor_property("a", False)
    must_connect_expr(cloud_hlsl, "", alb, "")
    must_connect_prop(alb, "", alb_prop)

    ext = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 20, 40)
    ext.set_editor_property("r", False); ext.set_editor_property("g", False)
    ext.set_editor_property("b", False); ext.set_editor_property("a", True)
    must_connect_expr(cloud_hlsl, "", ext, "")
    must_connect_prop(ext, "", ext_prop)

    # Add VolumetricAdvancedOutput so UE5 SkyAtmosphere lights & scatters our clouds physically!
    try:
        vao = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVolumetricAdvancedOutput, 240, 120)
        vao.set_editor_property("const_phase_g", 0.55)
        vao.set_editor_property("const_phase_g2", -0.25)
        vao.set_editor_property("const_phase_blend", 0.35)
        vao.set_editor_property("multi_scattering_approximation_octave_count", 2)
    except Exception as exc:
        unreal.log_warning(f"[AlpenPhoto] VolumetricAdvancedOutput optional tuning skipped: {exc}")

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenPhoto] Built & saved {path} (Weather-Driven Volumetric Alpine Clouds!)")


def main():
    mpc = build_weather_mpc()
    build_foliage_masters(mpc)
    enable_nanite_and_fix_grass_meshes()
    build_weather_road_material("M_SwissAsphalt", "/Game/AlpenRide/Textures/asphalt_02", 1.0, False, mpc)
    build_weather_road_material("M_SwissCobblestone", "/Game/AlpenRide/Textures/cobblestone_floor_02", 2.2, True, mpc)
    build_swiss_buildings_material(mpc)
    build_swiss_terrain_detail_material(mpc)
    build_alpine_water_material(mpc)
    build_volumetric_cloud_material(mpc)
    unreal.log("[AlpenPhoto] === TIER 1 + TIER 2 RTX 5090 PHOTOREALISM SHADERS & NANITE GRASS COMPLETE! ===")


if __name__ == "__main__":
    main()
