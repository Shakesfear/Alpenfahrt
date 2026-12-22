"""
Adds realistic clumped winter snow caps driven by MPC_AlpenWeather.SnowParams to all
4 AlpenRide tree/foliage master materials:
  - M_AlpenFoliageRGBA     (Beech, Orchard, Fir twigs, Broadleaf canopies)
  - M_AlpenFoliageBlackKey (V4 jacaranda_tree, pine_sapling_medium, shrubs, bermuda grass)
  - M_AlpenFoliageOpaque   (Conifer 3D needles & woody shrubs — preserves wind WPO & SeasonParams!)
  - M_AlpenBarkOpaque      (Tree trunks & upper horizontal branch snow shelves)

Also audits all StaticMesh assets under /Game/AlpenRide/Foliage to confirm coverage.
"""
import unreal

mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

DEST_MAT = "/Game/AlpenRide/Materials"


def must_connect_expr(src, src_pin, dst, dst_pin):
    if not mat_lib.connect_material_expressions(src, src_pin, dst, dst_pin):
        raise RuntimeError(f"Connect failed: {src.get_name()}.{src_pin} -> {dst.get_name()}.{dst_pin}")


def must_connect_prop(src, src_pin, prop):
    if not mat_lib.connect_material_property(src, src_pin, prop):
        raise RuntimeError(f"Prop connect failed: {src.get_name()}.{src_pin} -> {prop}")


def make_custom_inputs(names):
    res = []
    for n in names:
        inp = unreal.CustomInput()
        inp.set_editor_property("input_name", n)
        res.append(inp)
    return res


def set_flags(mat, nanite=True):
    for p in ("used_with_instanced_static_meshes", "used_with_nanite"):
        if p == "used_with_nanite" and not nanite:
            continue
        try:
            mat.set_editor_property(p, True)
        except Exception:
            pass


def add_snow_nodes(mat, mpc, x_base=-680, y_base=320):
    wp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, x_base, y_base)
    wn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, x_base, y_base + 110)
    rnd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionPerInstanceRandom, x_base, y_base + 220)
    sp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, x_base, y_base + 320)
    sp.set_editor_property("collection", mpc)
    sp.set_editor_property("parameter_name", "SnowParams")
    return wp, wn, rnd, sp


SNOW_HLSL_BODY = """
float aboveSnow = smoothstep(-2000.0, 9000.0, WP.z - SnowP.x);
float winterAmt = aboveSnow * saturate(SnowP.y);
float nSnow = 0.5 + 0.5 * sin(WP.x * 0.011 + sin(WP.y * 0.013) * 1.6) * cos(WP.z * 0.017 + R * 6.283);
float upFace = smoothstep(-0.22, 0.52, WN.z);
float clump = smoothstep(0.16, 0.76, nSnow * 0.62 + upFace * 0.80);
float snowMask = winterAmt * clump * 0.92;
float3 snowCol = float3(0.86, 0.91, 0.98);
"""


def upgrade_rgba_master(mpc):
    path = f"{DEST_MAT}/M_AlpenFoliageRGBA"
    mat = unreal.load_asset(path)
    if not mat:
        unreal.log_warning(f"[AlpenTreeSnow] Missing {path}")
        return
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True)
    mat.set_editor_property("opacity_mask_clip_value", 0.30)
    set_flags(mat, nanite=True)

    fb_diff = unreal.load_asset("/Game/AlpenRide/Foliage/dandelion_01/dandelion_01_2k/Textures/dandelion_01_diff-dandelion_01_alpha")
    fb_nor  = unreal.load_asset("/Game/AlpenRide/Foliage/dandelion_01/dandelion_01_2k/Textures/dandelion_01_nor_gl")

    alb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -680, -260)
    alb.set_editor_property("parameter_name", "AlbedoTex")
    if fb_diff:
        alb.texture = fb_diff

    tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -680, -460)
    tint.set_editor_property("parameter_name", "TintColor")
    tint.set_editor_property("default_value", unreal.LinearColor(1.0, 1.0, 1.0, 1.0))

    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -680, 100)
    nor.set_editor_property("parameter_name", "NormalTex")
    nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fb_nor:
        nor.texture = fb_nor

    wp, wn, rnd, sp = add_snow_nodes(mat, mpc, -680, 320)
    seas = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -680, 740)
    seas.set_editor_property("collection", mpc)
    seas.set_editor_property("parameter_name", "SeasonParams")

    # Output: RGB = snow-blended BaseColor, A = snowMask
    col_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -260, -200)
    col_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    col_hlsl.set_editor_property("description", "AlpenFoliageRGBASnow")
    col_hlsl.set_editor_property("inputs", make_custom_inputs(["Tex", "Tint", "WP", "WN", "R", "SnowP", "SeasonP"]))
    col_hlsl.set_editor_property("code", f"""
float3 col = Tex * Tint.rgb * lerp(float3(0.90, 0.96, 0.86), float3(1.08, 1.03, 0.90), R);
float autumn = saturate(SeasonP.y) * smoothstep(0.25, 0.72, R);
col = lerp(col, col * float3(1.42, 0.98, 0.34), autumn * 0.82);
{SNOW_HLSL_BODY}
return float4(lerp(col, snowCol, snowMask), snowMask);
""")
    must_connect_expr(alb, "RGB", col_hlsl, "Tex")
    must_connect_expr(tint, "", col_hlsl, "Tint")
    must_connect_expr(wp, "", col_hlsl, "WP")
    must_connect_expr(wn, "", col_hlsl, "WN")
    must_connect_expr(rnd, "", col_hlsl, "R")
    must_connect_expr(sp, "", col_hlsl, "SnowP")
    must_connect_expr(seas, "", col_hlsl, "SeasonP")

    rgb_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 20, -240)
    rgb_mask.set_editor_property("r", True); rgb_mask.set_editor_property("g", True)
    rgb_mask.set_editor_property("b", True); rgb_mask.set_editor_property("a", False)
    must_connect_expr(col_hlsl, "", rgb_mask, "")
    must_connect_prop(rgb_mask, "", unreal.MaterialProperty.MP_BASE_COLOR)
    must_connect_prop(alb, "A", unreal.MaterialProperty.MP_OPACITY_MASK)

    sm_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 20, -80)
    sm_mask.set_editor_property("r", False); sm_mask.set_editor_property("g", False)
    sm_mask.set_editor_property("b", False); sm_mask.set_editor_property("a", True)
    must_connect_expr(col_hlsl, "", sm_mask, "")

    sss_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 220, -80)
    sss_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    sss_hlsl.set_editor_property("inputs", make_custom_inputs(["C", "SM"]))
    sss_hlsl.set_editor_property("code", "return C * float3(0.55, 0.62, 0.28) * (1.0 - SM * 0.72);")
    must_connect_expr(rgb_mask, "", sss_hlsl, "C")
    must_connect_expr(sm_mask, "", sss_hlsl, "SM")
    must_connect_prop(sss_hlsl, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)

    rgh_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 220, 60)
    rgh_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
    rgh_hlsl.set_editor_property("inputs", make_custom_inputs(["SM"]))
    rgh_hlsl.set_editor_property("code", "return lerp(0.56, 0.44, SM);")
    must_connect_expr(sm_mask, "", rgh_hlsl, "SM")
    must_connect_prop(rgh_hlsl, "", unreal.MaterialProperty.MP_ROUGHNESS)

    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenTreeSnow] Upgraded {path}")


def upgrade_blackkey_master(mpc):
    path = f"{DEST_MAT}/M_AlpenFoliageBlackKey"
    mat = unreal.load_asset(path)
    if not mat:
        unreal.log_warning(f"[AlpenTreeSnow] Missing {path}")
        return
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True)
    mat.set_editor_property("opacity_mask_clip_value", 0.30)
    set_flags(mat, nanite=True)

    fb_leaf = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    fb_lnor = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")

    alb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -680, -240)
    alb.set_editor_property("parameter_name", "AlbedoTex")
    if fb_leaf:
        alb.texture = fb_leaf
    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -680, 120)
    nor.set_editor_property("parameter_name", "NormalTex")
    nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fb_lnor:
        nor.texture = fb_lnor
    tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -680, -440)
    tint.set_editor_property("parameter_name", "TintColor")
    tint.set_editor_property("default_value", unreal.LinearColor(0.75, 0.94, 0.52, 1.0))

    wp, wn, rnd, sp = add_snow_nodes(mat, mpc, -680, 320)

    col_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -260, -200)
    col_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    col_hlsl.set_editor_property("description", "AlpenFoliageBlackKeySnow")
    col_hlsl.set_editor_property("inputs", make_custom_inputs(["Tex", "Tint", "WP", "WN", "R", "SnowP"]))
    col_hlsl.set_editor_property("code", f"""
float maxC = max(Tex.r, max(Tex.g, Tex.b));
float mask = smoothstep(0.025, 0.075, maxC);
float3 col = Tex.rgb * Tint.rgb;
{SNOW_HLSL_BODY}
return float4(lerp(col, snowCol, snowMask), mask);
""")
    must_connect_expr(alb, "RGBA", col_hlsl, "Tex")
    must_connect_expr(tint, "", col_hlsl, "Tint")
    must_connect_expr(wp, "", col_hlsl, "WP")
    must_connect_expr(wn, "", col_hlsl, "WN")
    must_connect_expr(rnd, "", col_hlsl, "R")
    must_connect_expr(sp, "", col_hlsl, "SnowP")

    rgb_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 40, -240)
    rgb_mask.set_editor_property("r", True); rgb_mask.set_editor_property("g", True)
    rgb_mask.set_editor_property("b", True); rgb_mask.set_editor_property("a", False)
    must_connect_expr(col_hlsl, "", rgb_mask, ""); must_connect_prop(rgb_mask, "", unreal.MaterialProperty.MP_BASE_COLOR)

    a_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 40, -100)
    a_mask.set_editor_property("r", False); a_mask.set_editor_property("g", False)
    a_mask.set_editor_property("b", False); a_mask.set_editor_property("a", True)
    must_connect_expr(col_hlsl, "", a_mask, ""); must_connect_prop(a_mask, "", unreal.MaterialProperty.MP_OPACITY_MASK)

    sss = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, 40, 40)
    sss.set_editor_property("const_b", 0.38)
    must_connect_expr(rgb_mask, "", sss, "A"); must_connect_prop(sss, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)

    rgh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 40, 160)
    rgh.set_editor_property("r", 0.56); must_connect_prop(rgh, "", unreal.MaterialProperty.MP_ROUGHNESS)
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenTreeSnow] Upgraded {path}")


def upgrade_opaque_master(mpc):
    path = f"{DEST_MAT}/M_AlpenFoliageOpaque"
    mat = unreal.load_asset(path)
    if not mat:
        unreal.log_warning(f"[AlpenTreeSnow] Missing {path}")
        return
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True)
    set_flags(mat, nanite=True)

    fb_pd = unreal.load_asset("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/Textures/pine_tree_01_twig_diff")
    fb_pn = unreal.load_asset("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/Textures/pine_tree_01_twig_nor_gl")

    alb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -680, -280)
    alb.set_editor_property("parameter_name", "AlbedoTex")
    if fb_pd:
        alb.texture = fb_pd
    tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -680, -480)
    tint.set_editor_property("parameter_name", "TintColor")
    tint.set_editor_property("default_value", unreal.LinearColor(1.0, 1.0, 1.0, 1.0))

    rnd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionPerInstanceRandom, -680, -80)
    wp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -680, 40)
    wn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -680, 160)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -680, 260)
    sp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -680, 360)
    sp.set_editor_property("collection", mpc); sp.set_editor_property("parameter_name", "SnowParams")
    wind_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -680, 460)
    wind_p.set_editor_property("collection", mpc); wind_p.set_editor_property("parameter_name", "WindCloudParams")
    seas = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -680, 560)
    seas.set_editor_property("collection", mpc); seas.set_editor_property("parameter_name", "SeasonParams")

    col_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -300, -220)
    col_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    col_hlsl.set_editor_property("description", "AlpinePineSnowSeasonColorV2")
    col_hlsl.set_editor_property("inputs", make_custom_inputs(["BaseTex", "Tint", "R", "WP", "WN", "SnowP", "SeasonP"]))
    col_hlsl.set_editor_property("code", f"""
float3 col = BaseTex.rgb * Tint.rgb * lerp(float3(0.84, 0.94, 0.80), float3(1.10, 1.04, 0.86), R);
float autumn = saturate(SeasonP.y) * smoothstep(0.25, 0.72, R);
col = lerp(col, col * float3(1.48, 1.02, 0.34), autumn * 0.85);
{SNOW_HLSL_BODY}
return float4(lerp(col, snowCol, snowMask), snowMask);
""")
    must_connect_expr(alb, "", col_hlsl, "BaseTex")
    must_connect_expr(tint, "", col_hlsl, "Tint")
    must_connect_expr(rnd, "", col_hlsl, "R")
    must_connect_expr(wp, "", col_hlsl, "WP")
    must_connect_expr(wn, "", col_hlsl, "WN")
    must_connect_expr(sp, "", col_hlsl, "SnowP")
    must_connect_expr(seas, "", col_hlsl, "SeasonP")

    rgb_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -40, -240)
    rgb_mask.set_editor_property("r", True); rgb_mask.set_editor_property("g", True)
    rgb_mask.set_editor_property("b", True); rgb_mask.set_editor_property("a", False)
    must_connect_expr(col_hlsl, "", rgb_mask, ""); must_connect_prop(rgb_mask, "", unreal.MaterialProperty.MP_BASE_COLOR)

    sm_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -40, -80)
    sm_mask.set_editor_property("r", False); sm_mask.set_editor_property("g", False)
    sm_mask.set_editor_property("b", False); sm_mask.set_editor_property("a", True)
    must_connect_expr(col_hlsl, "", sm_mask, "")

    sss_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 180, -60)
    sss_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    sss_hlsl.set_editor_property("inputs", make_custom_inputs(["C", "SM"]))
    sss_hlsl.set_editor_property("code", "return C * float3(0.32, 0.50, 0.18) * (1.0 - SM * 0.72);")
    must_connect_expr(rgb_mask, "", sss_hlsl, "C")
    must_connect_expr(sm_mask, "", sss_hlsl, "SM")
    must_connect_prop(sss_hlsl, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)

    rgh_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 180, 90)
    rgh_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
    rgh_hlsl.set_editor_property("inputs", make_custom_inputs(["SM"]))
    rgh_hlsl.set_editor_property("code", "return lerp(0.64, 0.44, SM);")
    must_connect_expr(sm_mask, "", rgh_hlsl, "SM")
    must_connect_prop(rgh_hlsl, "", unreal.MaterialProperty.MP_ROUGHNESS)

    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -340, 260)
    nor.set_editor_property("parameter_name", "NormalTex")
    nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fb_pn:
        nor.texture = fb_pn
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)

    wpo = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -300, 460)
    wpo.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    wpo.set_editor_property("description", "AlpineConiferWindWPO")
    wpo.set_editor_property("inputs", make_custom_inputs(["WP", "T", "R", "WindP"]))
    wpo.set_editor_property("code", """
float windSpd = clamp(WindP.x, 0.8, 22.0);
float2 dir2 = float2(sin(WindP.y), -cos(WindP.y));
float phase = dot(WP.xy * 0.0018, dir2) - T * (0.9 + windSpd * 0.14) + R * 6.283;
float sway = (sin(phase) * 0.65 + sin(phase * 2.17) * 0.35) * clamp(1.5 + windSpd * 0.55, 1.5, 11.0);
return float3(dir2.x * sway, dir2.y * sway, 0.0);
""")
    must_connect_expr(wp, "", wpo, "WP")
    must_connect_expr(time_n, "", wpo, "T")
    must_connect_expr(rnd, "", wpo, "R")
    must_connect_expr(wind_p, "", wpo, "WindP")
    must_connect_prop(wpo, "", unreal.MaterialProperty.MP_WORLD_POSITION_OFFSET)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenTreeSnow] Upgraded {path}")


def upgrade_bark_master(mpc):
    path = f"{DEST_MAT}/M_AlpenBarkOpaque"
    mat = unreal.load_asset(path)
    if not mat:
        unreal.log_warning(f"[AlpenTreeSnow] Missing {path}")
        return
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("two_sided", True)
    set_flags(mat, nanite=True)

    fb_diff = unreal.load_asset("/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/Textures/fir_tree_01_bark_diff")
    fb_nor  = unreal.load_asset("/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/Textures/fir_tree_01_bark_nor_gl")

    alb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -640, -200)
    alb.set_editor_property("parameter_name", "AlbedoTex")
    if fb_diff:
        alb.texture = fb_diff
    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -640, 200)
    nor.set_editor_property("parameter_name", "NormalTex")
    nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fb_nor:
        nor.texture = fb_nor

    wp, wn, rnd, sp = add_snow_nodes(mat, mpc, -640, 380)

    col_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -140)
    col_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    col_hlsl.set_editor_property("description", "AlpenBarkSnowShelf")
    col_hlsl.set_editor_property("inputs", make_custom_inputs(["BaseTex", "WP", "WN", "R", "SnowP"]))
    col_hlsl.set_editor_property("code", """
float aboveSnow = smoothstep(-2000.0, 9000.0, WP.z - SnowP.x);
float winterAmt = aboveSnow * saturate(SnowP.y);
float nSnow = 0.5 + 0.5 * sin(WP.x * 0.015 + WP.y * 0.013 + R * 6.283);
float shelf = smoothstep(0.32, 0.78, WN.z) * smoothstep(0.25, 0.75, nSnow);
return lerp(BaseTex.rgb, float3(0.86, 0.91, 0.98), winterAmt * shelf * 0.85);
""")
    must_connect_expr(alb, "", col_hlsl, "BaseTex")
    must_connect_expr(wp, "", col_hlsl, "WP")
    must_connect_expr(wn, "", col_hlsl, "WN")
    must_connect_expr(rnd, "", col_hlsl, "R")
    must_connect_expr(sp, "", col_hlsl, "SnowP")
    must_connect_prop(col_hlsl, "", unreal.MaterialProperty.MP_BASE_COLOR)

    rgh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -220, 80)
    rgh.set_editor_property("r", 0.82)
    must_connect_prop(rgh, "", unreal.MaterialProperty.MP_ROUGHNESS)
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenTreeSnow] Upgraded {path}")


def audit_tree_materials():
    parents = set()
    for d in (
        "/Game/AlpenRide/Foliage/fir_tree_01",
        "/Game/AlpenRide/Foliage/fir_sapling_medium",
        "/Game/AlpenRide/Foliage/pine_tree_01",
        "/Game/AlpenRide/Foliage/pine_sapling_medium",
        "/Game/AlpenRide/Foliage/island_tree_01",
        "/Game/AlpenRide/Foliage/island_tree_02",
        "/Game/AlpenRide/Foliage/tree_small_02",
        "/Game/AlpenRide/Foliage/jacaranda_tree",
    ):
        if not eal.does_directory_exist(d):
            continue
        for a in eal.list_assets(d, recursive=True):
            obj = unreal.load_asset(a)
            if isinstance(obj, unreal.StaticMesh):
                for idx, sm in enumerate(obj.get_editor_property("static_materials")):
                    m = obj.get_material(idx)
                    pname = m.get_name() if m else "None"
                    if isinstance(m, unreal.MaterialInstanceConstant) and m.parent:
                        pname = f"{pname} -> {m.parent.get_name()}"
                    parents.add(f"{obj.get_name()}[{sm.get_editor_property('material_slot_name')}]: {pname}")
    for line in sorted(parents):
        unreal.log(f"[AlpenTreeSnow][Audit] {line}")


def main():
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather!")
    upgrade_rgba_master(mpc)
    upgrade_blackkey_master(mpc)
    upgrade_opaque_master(mpc)
    upgrade_bark_master(mpc)
    audit_tree_materials()
    unreal.log("[AlpenTreeSnow] === ALL TREE SNOW CAP SHADERS UPGRADED & SAVED! ===")


if __name__ == "__main__":
    main()
