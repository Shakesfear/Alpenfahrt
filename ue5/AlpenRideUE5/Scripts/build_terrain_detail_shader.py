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


def build_terrain_detail_material():
    dest = "/Game/AlpenRide/Materials"
    name = "M_SwissTerrainDetail"
    path = f"{dest}/{name}"
    if eal.does_asset_exist(path):
        eal.delete_asset(path)

    factory = unreal.MaterialFactoryNew()
    mat = asset_tools.create_asset(name, dest, unreal.Material, factory)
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

    # 4. Slope-Aware Alpine Cliff & Close-Range Grass Albedo + Roughness HLSL
    albedo_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -180)
    albedo_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    albedo_hlsl.set_editor_property("description", "SwissSlopeTriplanarAlbedo")
    a_inputs = []
    for nm in ["WP", "CP", "WN", "OrthoCol", "RockCol", "StoneCol", "GrassCol"]:
        ci = unreal.CustomInput()
        ci.set_editor_property("input_name", nm)
        a_inputs.append(ci)
    albedo_hlsl.set_editor_property("inputs", a_inputs)
    albedo_hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z); // 0=flat, 0.15=~32deg, 0.30=~45deg, 0.50=~60deg

// Macro organic noise so cliff/grass transitions look completely natural, never linear bands
float n1 = frac(sin(dot(floor(WP.xy / 350.0), float2(127.1, 311.7))) * 43758.5453);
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
float grassDetail = dot(GrassCol, float3(0.3, 0.55, 0.15)) * 2.15; // centered around ~1.0
float3 detailedOrtho = ortho * lerp(1.0, clamp(grassDetail, 0.58, 1.48), nearGrassFade * 0.72);
// Blend subtle real grass fiber color into close-up green embankments (<45m)
float isGreenish = smoothstep(0.0, 0.10, ortho.g - ortho.r * 0.88);
float veryNear = saturate((48.0 - distM) / 36.0);
detailedOrtho = lerp(detailedOrtho, lerp(detailedOrtho, GrassCol * 0.88, 0.42), isGreenish * veryNear);

float3 finalCol = lerp(detailedOrtho, alpineCliff, cliffMask);
float finalRough = lerp(0.92, 0.84, cliffMask);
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
