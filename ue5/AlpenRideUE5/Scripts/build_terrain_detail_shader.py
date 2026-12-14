import unreal

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary


def must_connect_expr(src, src_pin, dst, dst_pin):
    ok = mat_lib.connect_material_expressions(src, src_pin, dst, dst_pin)
    if not ok:
        raise RuntimeError(f"Failed connect_material_expressions({src.get_name()}.{src_pin} -> {dst.get_name()}.{dst_pin})")


def must_connect_prop(src, src_pin, prop):
    ok = mat_lib.connect_material_property(src, src_pin, prop)
    if not ok:
        raise RuntimeError(f"Failed connect_material_property({src.get_name()}.{src_pin} -> {prop})")


def inspect_function(path):
    fn = unreal.load_asset(path)
    if not fn:
        unreal.log_warning(f"[AlpenTerrain] Missing function {path}")
        return None
    unreal.log(f"[AlpenTerrain] Loaded function: {path}")
    return fn


def get_or_create_material(name, dest):
    path = f"{dest}/{name}"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        if mat:
            mat_lib.delete_all_material_expressions(mat)
            return mat, path
    mat = asset_tools.create_asset(name, dest, unreal.Material, unreal.MaterialFactoryNew())
    return mat, path


def build_weather_mpc_and_sky_materials():
    dest = "/Game/AlpenRide/Materials"

    # 1. Global MaterialParameterCollection MPC_AlpenWeather (driven live by AAlpenRideWeatherController!)
    mpc_name = "MPC_AlpenWeather"
    mpc_path = f"{dest}/{mpc_name}"
    if eal.does_asset_exist(mpc_path):
        mpc = unreal.load_asset(mpc_path)
    else:
        mpc_factory = unreal.MaterialParameterCollectionFactoryNew()
        mpc = asset_tools.create_asset(mpc_name, dest, unreal.MaterialParameterCollection, mpc_factory)
    if not mpc:
        raise RuntimeError(f"Failed to load or create {mpc_path}")

    existing_vecs = list(mpc.get_editor_property("vector_parameters"))
    vec_param = None
    for vp in existing_vecs:
        if str(vp.get_editor_property("parameter_name")) == "SnowParams":
            vec_param = vp
            break
    if vec_param is None:
        vec_param = unreal.CollectionVectorParameter()
        vec_param.set_editor_property("parameter_name", "SnowParams")
    # Default: SnowLineZCm = 140000 cm (+1400m above origin), SnowAmount = 0.85, Wetness = 0.0, NightGlow = 0.0
    vec_param.set_editor_property("default_value", unreal.LinearColor(140000.0, 0.85, 0.0, 0.0))
    mpc.set_editor_property("vector_parameters", [vec_param])
    eal.save_asset(mpc_path, only_if_is_dirty=False)
    unreal.log(f"[AlpenTerrain] Built & saved {mpc_path}")

    # 2. Unlit Emissive Alpine Night Starfield Material (M_AlpineStar) with natural star color temperatures!
    star_mat, star_path = get_or_create_material("M_AlpineStar", dest)
    star_mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    star_mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    star_mat.set_editor_property("used_with_instanced_static_meshes", True)

    per_rand = mat_lib.create_material_expression(star_mat, unreal.MaterialExpressionPerInstanceRandom, -520, -80)
    star_hlsl = mat_lib.create_material_expression(star_mat, unreal.MaterialExpressionCustom, -240, -80)
    star_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    star_hlsl.set_editor_property("description", "AlpineStarColor")
    si = unreal.CustomInput()
    si.set_editor_property("input_name", "R")
    star_hlsl.set_editor_property("inputs", [si])
    star_hlsl.set_editor_property("code", """
// Natural stellar color temperatures: blue-white Vega/Rigel, crisp white Sirius/Polaris, warm gold Arcturus/Betelgeuse
float3 blueStar = float3(0.68, 0.84, 1.00);
float3 whiteStar = float3(0.98, 0.98, 1.00);
float3 goldStar = float3(1.00, 0.84, 0.58);
float3 col = (R < 0.35) ? lerp(blueStar, whiteStar, R / 0.35) : lerp(whiteStar, goldStar, (R - 0.35) / 0.65);
float mag = 12.0 + pow(frac(R * 17.31), 2.2) * 55.0; // Crisp pinpoint brilliance visible in night sky!
return col * mag;
""")
    must_connect_expr(per_rand, "", star_hlsl, "R")
    must_connect_prop(star_hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    mat_lib.recompile_material(star_mat)
    eal.save_asset(star_path, only_if_is_dirty=False)
    unreal.log(f"[AlpenTerrain] Built & saved {star_path}")

    # 3. Unlit Soft Snow / Rain Particle Material (M_AlpinePrecip)
    p_mat, precip_path = get_or_create_material("M_AlpinePrecip", dest)
    p_mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    p_mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    p_mat.set_editor_property("used_with_instanced_static_meshes", True)
    p_col = mat_lib.create_material_expression(p_mat, unreal.MaterialExpressionVectorParameter, -260, -60)
    p_col.set_editor_property("parameter_name", "PrecipColor")
    p_col.set_editor_property("default_value", unreal.LinearColor(1.8, 1.9, 2.1, 1.0))
    must_connect_prop(p_col, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    mat_lib.recompile_material(p_mat)
    eal.save_asset(precip_path, only_if_is_dirty=False)
    unreal.log(f"[AlpenTerrain] Built & saved {precip_path}")

    return mpc


def build_terrain_detail_material():
    mpc = build_weather_mpc_and_sky_materials()
    dest = "/Game/AlpenRide/Materials"
    mat, path = get_or_create_material("M_SwissTerrainDetail", dest)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("tangent_space_normal", False)  # World-space triplanar normals — zero quantized-mesh tangent seams!

    # 1. Sample official 10cm SWISSIMAGE raster overlay via Cesium's own MaterialFunction!
    fn_sample = inspect_function("/CesiumForUnreal/Materials/MaterialFunctions/MF_CesiumSampleRasterOverlay")
    if not fn_sample:
        fn_sample = inspect_function("/CesiumForUnreal/Materials/MaterialFunctions/CesiumRasterOverlay")
    if not fn_sample:
        raise RuntimeError("Could not load Cesium raster overlay MaterialFunction!")

    ov_call = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMaterialFunctionCall, -920, -520)
    ov_call.set_material_function(fn_sample)

    # Create standard Cesium Overlay0 parameters (auto-bound by UCesiumGltfComponent::AttachRasterTile!)
    ov_tex = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureObjectParameter, -1320, -640)
    ov_tex.set_editor_property("parameter_name", "Overlay0_Texture")
    fallback_grass = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    if fallback_grass:
        ov_tex.texture = fallback_grass

    ov_ts = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -1320, -480)
    ov_ts.set_editor_property("parameter_name", "Overlay0_TranslationScale")
    ov_ts.set_editor_property("default_value", unreal.LinearColor(0.0, 0.0, 1.0, 1.0))

    ov_uvidx = mat_lib.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -1320, -320)
    ov_uvidx.set_editor_property("parameter_name", "Overlay0_TextureCoordinateIndex")
    ov_uvidx.set_editor_property("default_value", 0.0)

    def try_connect_any(src, src_pin, dst, candidate_names):
        for cn in candidate_names:
            if mat_lib.connect_material_expressions(src, src_pin, dst, cn):
                unreal.log(f"[AlpenTerrain] Connected {src.get_name()}.{src_pin} -> {dst.get_name()}.{cn}")
                return cn
        return None

    # Wire Overlay0_* into Cesium's MF_CesiumSampleRasterOverlay!
    # CRITICAL: TranslationAndScale requires float4 ("RGBA" output of VectorParameter, NOT "" which is float3 RGB!)
    c_tex = try_connect_any(ov_tex, "", ov_call, ["Texture", "OverlayTexture", "RasterOverlayTexture", "Tex"])
    c_ts  = try_connect_any(ov_ts, "RGBA", ov_call, ["TranslationAndScale", "TranslationScale", "UVTranslationScale"])
    c_idx = try_connect_any(ov_uvidx, "", ov_call, ["TextureCoordinateIndex", "TexCoordIndex", "UVIndex", "CoordinateIndex"])
    if not (c_tex and c_ts and c_idx):
        # Fallback: inspect CesiumRasterOverlay or use direct HLSL UV transform with TexCoord[0..2]!
        unreal.log_warning(f"[AlpenTerrain] MF_CesiumSampleRasterOverlay partial connect (tex={c_tex}, ts={c_ts}, idx={c_idx}); falling back to direct Overlay0 sampler!")
        mat_lib.delete_material_expression(mat, ov_call)
        tc0 = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -1320, -180)
        tc0.set_editor_property("coordinate_index", 0)
        tc1 = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -1320, -100)
        tc1.set_editor_property("coordinate_index", 1)
        tc2 = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -1320, -20)
        tc2.set_editor_property("coordinate_index", 2)

        uv_xform = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1060, -420)
        uv_xform.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
        uv_xform.set_editor_property("description", "CesiumOverlayUV")
        ux_in = []
        for nm in ["UV0", "UV1", "UV2", "TS", "Idx"]:
            ci = unreal.CustomInput()
            ci.set_editor_property("input_name", nm)
            ux_in.append(ci)
        uv_xform.set_editor_property("inputs", ux_in)
        # Cesium quantized-mesh overlay UV convention: V is flipped relative to GL/Unreal, then scaled+translated, then flipped back
        uv_xform.set_editor_property("code", """
float2 rawUV = (Idx < 0.5) ? UV0 : ((Idx < 1.5) ? UV1 : UV2);
float2 uv = float2(rawUV.x, 1.0 - rawUV.y) * TS.zw + TS.xy;
return float2(uv.x, 1.0 - uv.y);
""")
        must_connect_expr(tc0, "", uv_xform, "UV0")
        must_connect_expr(tc1, "", uv_xform, "UV1")
        must_connect_expr(tc2, "", uv_xform, "UV2")
        must_connect_expr(ov_ts, "", uv_xform, "TS")
        must_connect_expr(ov_uvidx, "", uv_xform, "Idx")

        ov_samp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -820, -520)
        must_connect_expr(ov_tex, "", ov_samp, "Tex")
        must_connect_expr(uv_xform, "", ov_samp, "UVs")
        ov_call = ov_samp
        ov_out_pin = ""
    else:
        ov_out_pin = ""
        for on in ["Color", "RGBA", "RGB", "Result", ""]:
            # Will verify when connecting to albedo_hlsl
            ov_out_pin = on
            break

    # 2. World Position, Camera Position, and Vertex World Normal (safe inside World-Space Normal output!)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1240, 20)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1240, 140)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -1240, 260)

    # 3. Load our 2K Photo-Scanned PBR Alpine Rock, Stone Cliff & Meadow Grass textures!
    rock_diff_tex  = unreal.load_asset("/Game/AlpenRide/Foliage/rock_07/rock_07/Textures/rock_07_diff")
    rock_nor_tex   = unreal.load_asset("/Game/AlpenRide/Foliage/rock_07/rock_07/Textures/rock_07_nor_gl")
    stone_diff_tex = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Diff")
    stone_nor_tex  = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Normal")
    grass_diff_tex = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    grass_nor_tex  = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")

    for lbl, t in [
        ("rock_diff", rock_diff_tex), ("rock_nor", rock_nor_tex),
        ("stone_diff", stone_diff_tex), ("stone_nor", stone_nor_tex),
        ("grass_diff", grass_diff_tex), ("grass_nor", grass_nor_tex),
    ]:
        if not t:
            raise RuntimeError(f"Missing required terrain detail texture: {lbl}")

    # Compute crisp triplanar UV pairs:
    # - RockUV (2.8m tile on steep cliff side faces)
    # - FineRockUV (0.85m detail fracture scale)
    # - GrassUV (2.2m world XY turf scale)
    uv_gen = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -940, 120)
    uv_gen.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_gen.set_editor_property("description", "AlpineTriplanarUVs")
    uv_inputs = []
    for nm in ["WP", "WN"]:
        ci = unreal.CustomInput()
        ci.set_editor_property("input_name", nm)
        uv_inputs.append(ci)
    uv_gen.set_editor_property("inputs", uv_inputs)
    uv_gen.set_editor_property("code", """
float3 an = abs(WN);
// Pick dominant vertical wall plane so steep roadside cliffs NEVER stretch vertically!
float2 cliffUV = (an.x > an.y) ? float2(WP.y, WP.z) : float2(WP.x, WP.z);
float2 rockUV = cliffUV / 260.0;      // 2.6m alpine granite faces
float2 grassUV = WP.xy / 220.0;       // 2.2m alpine turf micro-detail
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

    # Fine detail UV (rockUV * 2.8) for macro+micro rock breakup with zero repetition!
    fine_mul = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -700, -110)
    fine_mul.set_editor_property("const_b", 2.7)
    must_connect_expr(rock_uv, "", fine_mul, "A")

    # Sample the 6 PBR textures
    s_rock_d = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, -240)
    s_rock_d.texture = rock_diff_tex
    must_connect_expr(rock_uv, "", s_rock_d, "UVs")

    s_stone_d = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, -40)
    s_stone_d.texture = stone_diff_tex
    must_connect_expr(fine_mul, "", s_stone_d, "UVs")

    s_grass_d = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, 160)
    s_grass_d.texture = grass_diff_tex
    must_connect_expr(grass_uv, "", s_grass_d, "UVs")

    s_rock_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, 360)
    s_rock_n.texture = rock_nor_tex
    s_rock_n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(rock_uv, "", s_rock_n, "UVs")

    s_stone_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, 560)
    s_stone_n.texture = stone_nor_tex
    s_stone_n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(fine_mul, "", s_stone_n, "UVs")

    s_grass_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, 760)
    s_grass_n.texture = grass_nor_tex
    s_grass_n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(grass_uv, "", s_grass_n, "UVs")

    # 4. Slope-Aware Alpine Cliff, Close-Range Grass & Live Altitude Snowline Albedo + Roughness HLSL
    snow_param = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -520, -440)
    snow_param.set_editor_property("collection", mpc)
    snow_param.set_editor_property("parameter_name", "SnowParams")

    albedo_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -180)
    albedo_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    albedo_hlsl.set_editor_property("description", "SwissSlopeTriplanarAlbedo")
    a_inputs = []
    for nm in ["WP", "CP", "WN", "OrthoCol", "RockCol", "StoneCol", "GrassCol", "SnowParams"]:
        ci = unreal.CustomInput()
        ci.set_editor_property("input_name", nm)
        a_inputs.append(ci)
    albedo_hlsl.set_editor_property("inputs", a_inputs)
    albedo_hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z); // 0=flat, 0.15=~32deg, 0.30=~45deg, 0.50=~60deg

// Macro organic noise so cliff/grass/snow transitions look completely natural, never linear bands
float n1 = frac(sin(dot(floor(WP.xy / 350.0), float2(127.1, 311.7))) * 43758.5453);
float nMacro = sin(WP.x * 0.00018) * cos(WP.y * 0.00021) + 0.5 * sin((WP.x + WP.y) * 0.00045);
float strata = 0.88 + 0.24 * sin(WP.z * 0.018 + sin(WP.x * 0.004) * 2.5);

// 1. Steep roadside cliff / cutbank rock mask (>26deg..42deg within 320m of rider!)
float nearCliffFade = saturate((320.0 - distM) / 220.0);
float cliffMask = smoothstep(0.11, 0.27, slope + (n1 - 0.5) * 0.04) * nearCliffFade;

// Combine macro granite rock_07 + fine fractured stone_wall, harmonized with SWISSIMAGE geology color!
float3 rawRock = lerp(RockCol, StoneCol, 0.42) * strata;
float3 ortho = OrthoCol.rgb;
float orthoLum = dot(ortho, float3(0.299, 0.587, 0.114));
float3 orthoTint = lerp(float3(0.55, 0.54, 0.51), ortho / max(orthoLum, 0.15), 0.35);
float3 alpineCliff = rawRock * orthoTint * 0.92;

// Add mossy alpine grass crevices on less-steep ledges of rock cutbanks
float mossCrevice = smoothstep(0.45, 0.85, GrassCol.g - GrassCol.r * 0.65) * smoothstep(0.38, 0.14, slope);
alpineCliff = lerp(alpineCliff, GrassCol * float3(0.75, 0.88, 0.62), mossCrevice * 0.45);

// 2. Close-range meadow/verge micro-detail (0..130m) so roadside banks look crisp & tactile, not flat satellite pixels!
float nearGrassFade = saturate((130.0 - distM) / 100.0);
float grassDetail = dot(GrassCol, float3(0.3, 0.55, 0.15)) * 2.15;
float3 detailedOrtho = ortho * lerp(1.0, clamp(grassDetail, 0.58, 1.48), nearGrassFade * 0.72);
float isGreenish = smoothstep(0.0, 0.10, ortho.g - ortho.r * 0.88);
float veryNear = saturate((48.0 - distM) / 36.0);
detailedOrtho = lerp(detailedOrtho, lerp(detailedOrtho, GrassCol * 0.88, 0.42), isGreenish * veryNear);

float3 finalCol = lerp(detailedOrtho, alpineCliff, cliffMask);
float finalRough = lerp(0.92, 0.84, cliffMask);

// 3. Live Swiss Winter Mountain Snow driven by MPC_AlpenWeather.SnowParams (X=SnowLineZCm, Y=SnowAmount, Z=Wetness)!
float snowLineZ = SnowParams.x;
float snowAmount = saturate(SnowParams.y);
float wetness = saturate(SnowParams.z);

// Organic windblown altitude snowline transition (~150m transition band + aspect drift)
float altAboveSnowCm = (WP.z - snowLineZ) + nMacro * 5500.0 + (n1 - 0.5) * 1800.0;
float altSnow = smoothstep(-2500.0, 12500.0, altAboveSnowCm);
// Snow settles thickly on meadows & alpine ridges while leaving steep >55deg granite cliff walls streaked with snow
float slopeSnow = smoothstep(0.44, 0.08, slope + nMacro * 0.05);
float snowMask = saturate(altSnow * slopeSnow * snowAmount);

float snowSparkle = 0.94 + 0.06 * sin(WP.x * 0.09) * cos(WP.y * 0.09);
float3 snowCol = float3(0.86, 0.90, 0.96) * snowSparkle;
finalCol = lerp(finalCol, snowCol, snowMask);
finalRough = lerp(finalRough, 0.46, snowMask);

// Subtle wet darkening in rain/thunderstorm
finalCol *= lerp(1.0, 0.76, wetness * (1.0 - snowMask));
finalRough = lerp(finalRough, 0.34, wetness * (1.0 - snowMask));

return float4(finalCol, finalRough);
""")
    must_connect_expr(wpos, "", albedo_hlsl, "WP")
    must_connect_expr(cpos, "", albedo_hlsl, "CP")
    must_connect_expr(wnor, "", albedo_hlsl, "WN")
    connected_ov = False
    for cand_out in [ov_out_pin, "", "Color", "RGBA", "RGB", "Result"]:
        if mat_lib.connect_material_expressions(ov_call, cand_out, albedo_hlsl, "OrthoCol"):
            unreal.log(f"[AlpenTerrain] Connected overlay output '{cand_out}' -> OrthoCol")
            connected_ov = True
            break
    if not connected_ov:
        raise RuntimeError("Failed to connect Cesium overlay output to OrthoCol!")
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

    # 5. World-Space Triplanar Normal Perturbation HLSL (dramatic crisp rock crevices + turf relief!)
    nor_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 420)
    nor_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    nor_hlsl.set_editor_property("description", "SwissSlopeTriplanarNormalWS")
    n_inputs = []
    for nm in ["WP", "CP", "WN", "RockNor", "StoneNor", "GrassNor"]:
        ci = unreal.CustomInput()
        ci.set_editor_property("input_name", nm)
        n_inputs.append(ci)
    nor_hlsl.set_editor_property("inputs", n_inputs)
    nor_hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);
float nearCliffFade = saturate((280.0 - distM) / 200.0);
float cliffMask = smoothstep(0.11, 0.27, slope) * nearCliffFade;
float nearGrassFade = saturate((100.0 - distM) / 80.0);

// Blend macro rock + fine fracture tangent normals
float3 rn = normalize(RockNor + float3(StoneNor.xy * 0.65, 0.0));
float3 gn = GrassNor;

// Project cliff normal into World Space along dominant vertical face
float3 an = abs(WN);
float3 rockWS;
if (an.x > an.y)
{
    float s = (WN.x >= 0.0) ? 1.0 : -1.0;
    rockWS = normalize(WN + float3(0.0, rn.x * s, rn.y) * 1.15);
}
else
{
    float s = (WN.y >= 0.0) ? 1.0 : -1.0;
    rockWS = normalize(WN + float3(rn.x * s, 0.0, rn.y) * 1.15);
}

// Project grass normal onto World XY ground plane
float3 grassWS = normalize(WN + float3(gn.x, gn.y, 0.0) * (0.65 * nearGrassFade));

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
    unreal.log(f"[AlpenTerrain] === BUILT & SAVED {path} (Slope-Aware Triplanar Alpine Granite Cliff + Close-Range Grass Detail!) ===")


if __name__ == "__main__":
    build_terrain_detail_material()
