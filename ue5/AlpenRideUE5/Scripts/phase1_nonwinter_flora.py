"""
Phase 1 (12-Month Non-Winter Realism Programme — Months 3-4: 4-Season Swiss Flora & Props):
  1. Upgrades all 3 foliage master materials preserving 100% of wind WPO & winter snow caps:
       - M_AlpenFoliageRGBA     (adds NonWinterParams spring blossoms/lime + rich 3-hue autumn gold/copper/crimson,
                                 BlossomWeight scalar param for MI_OrchardLeaves, EvergreenWeight for fir twigs)
       - M_AlpenFoliageBlackKey (adds NonWinterParams spring fresh lime + autumn amber/crimson)
       - M_AlpenFoliageOpaque   (preserves conifer wind WPO + adds high-altitude Engadin Golden Alpine Larches!)
  2. Updates key MaterialInstanceConstants:
       - MI_OrchardLeaves -> BlossomWeight = 1.0 (vivid pink-white April cherry/apple blossom trees!)
       - MI_FirSaplingBranches / MI_FirSaplingTwigs -> EvergreenWeight = 1.0 (stays green in autumn!)
  3. Creates lightweight ISM-ready seasonal particle materials:
       - M_AutumnLeaf   (warm tumbling golden/copper autumn leaf sprite)
       - M_SpringPetal  (delicate soft pink-white drifting cherry blossom petal)
       - M_SunlitPollen (soft warm golden backlit dust/pollen mote)
  4. Imports CC0 Swiss agricultural meshes & binds seasonal PBR materials:
       - SM_SwissHayBale     (M_HayBaleStraw + M_HayBaleTwine)
       - SM_SwissVineyardRow (M_VineStakeWood + M_VineLeafSeasonal responding to NonWinterParams!)
"""
import os
import sys
import unreal

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from add_tree_snow_caps import (
    DEST_MAT,
    SNOW_HLSL_BODY,
    add_snow_nodes,
    make_custom_inputs,
    must_connect_expr,
    must_connect_prop,
    set_flags,
)

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

MESH_SRC = r"D:\Projects\CyclingApp\ue5\AlpenRideUE5\RawAssets\ProceduralMeshes"
DEST_MESH = "/Game/AlpenRide/Meshes"


def upgrade_rgba_seasonal(mpc):
    path = f"{DEST_MAT}/M_AlpenFoliageRGBA"
    mat = unreal.load_asset(path)
    if not mat:
        raise RuntimeError(f"Missing {path}")
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True)
    mat.set_editor_property("opacity_mask_clip_value", 0.30)
    set_flags(mat, nanite=True)

    fb_diff = unreal.load_asset("/Game/AlpenRide/Foliage/dandelion_01/dandelion_01_2k/Textures/dandelion_01_diff-dandelion_01_alpha")
    fb_nor  = unreal.load_asset("/Game/AlpenRide/Foliage/dandelion_01/dandelion_01_2k/Textures/dandelion_01_nor_gl")

    alb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -720, -280)
    alb.set_editor_property("parameter_name", "AlbedoTex")
    if fb_diff: alb.texture = fb_diff

    tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -720, -480)
    tint.set_editor_property("parameter_name", "TintColor")
    tint.set_editor_property("default_value", unreal.LinearColor(1.0, 1.0, 1.0, 1.0))

    blossom_w = mat_lib.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -720, -640)
    blossom_w.set_editor_property("parameter_name", "BlossomWeight")
    blossom_w.set_editor_property("default_value", 0.0)

    evergreen_w = mat_lib.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -720, -760)
    evergreen_w.set_editor_property("parameter_name", "EvergreenWeight")
    evergreen_w.set_editor_property("default_value", 0.0)

    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -720, 100)
    nor.set_editor_property("parameter_name", "NormalTex")
    nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fb_nor: nor.texture = fb_nor

    wp, wn, rnd, sp = add_snow_nodes(mat, mpc, -720, 320)
    nw = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 740)
    nw.set_editor_property("collection", mpc)
    nw.set_editor_property("parameter_name", "NonWinterParams")

    col_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -220)
    col_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    col_hlsl.set_editor_property("description", "AlpenFoliageRGBASeasonalV2")
    col_hlsl.set_editor_property("inputs", make_custom_inputs([
        "Tex", "Tint", "WP", "WN", "R", "SnowP", "NonWinP", "BlossomW", "EvergreenW"
    ]))
    col_hlsl.set_editor_property("code", f"""
float3 col = Tex * Tint.rgb * lerp(float3(0.90, 0.96, 0.86), float3(1.08, 1.03, 0.90), R);
float isDecid = 1.0 - saturate(EvergreenW);
float spring = saturate(NonWinP.x);
float autumn = saturate(NonWinP.y);
float luma = dot(col, float3(0.299, 0.587, 0.114));

// Spring Blossom: April blush-pink & cream cherry/apple blooms on orchards; bright fresh chartreuse on broadleafs!
if (spring > 0.01 && isDecid > 0.05)
{{
    float bW = saturate(BlossomW);
    float3 blossomCol = lerp(float3(0.95, 0.74, 0.80), float3(0.99, 0.94, 0.95), smoothstep(0.18, 0.78, R + WN.z * 0.25)) * clamp(luma * 3.1 + 0.35, 0.55, 1.25);
    float3 freshSpring = col * float3(1.06, 1.18, 0.78);
    col = lerp(col, lerp(freshSpring, blossomCol, bW * 0.88), spring * isDecid * 0.86);
}}

// Golden Autumn: vivid per-tree palette cycling golden-yellow, fiery copper-orange & deep beech crimson!
if (autumn > 0.01 && isDecid > 0.05)
{{
    float3 goldHue    = float3(0.76, 0.50, 0.08);
    float3 copperHue  = float3(0.68, 0.25, 0.05);
    float3 crimsonHue = float3(0.48, 0.10, 0.04);
    float3 autPal = (R < 0.45)
        ? lerp(goldHue, copperHue, R / 0.45)
        : lerp(copperHue, crimsonHue, (R - 0.45) / 0.55);
    float3 autLit = autPal * clamp(luma * 3.4 + 0.16, 0.35, 1.35);
    col = lerp(col, autLit, autumn * isDecid * smoothstep(0.08, 0.35, R + 0.15) * 0.90);
}}

{SNOW_HLSL_BODY}
return float4(lerp(col, snowCol, snowMask), snowMask);
""")
    must_connect_expr(alb, "RGB", col_hlsl, "Tex")
    must_connect_expr(tint, "", col_hlsl, "Tint")
    must_connect_expr(wp, "", col_hlsl, "WP")
    must_connect_expr(wn, "", col_hlsl, "WN")
    must_connect_expr(rnd, "", col_hlsl, "R")
    must_connect_expr(sp, "", col_hlsl, "SnowP")
    must_connect_expr(nw, "", col_hlsl, "NonWinP")
    must_connect_expr(blossom_w, "", col_hlsl, "BlossomW")
    must_connect_expr(evergreen_w, "", col_hlsl, "EvergreenW")

    rgb_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 40, -240)
    rgb_mask.set_editor_property("r", True); rgb_mask.set_editor_property("g", True)
    rgb_mask.set_editor_property("b", True); rgb_mask.set_editor_property("a", False)
    must_connect_expr(col_hlsl, "", rgb_mask, ""); must_connect_prop(rgb_mask, "", unreal.MaterialProperty.MP_BASE_COLOR)
    must_connect_prop(alb, "A", unreal.MaterialProperty.MP_OPACITY_MASK)

    sm_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 40, -80)
    sm_mask.set_editor_property("r", False); sm_mask.set_editor_property("g", False)
    sm_mask.set_editor_property("b", False); sm_mask.set_editor_property("a", True)
    must_connect_expr(col_hlsl, "", sm_mask, "")

    sss_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 240, -80)
    sss_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    sss_hlsl.set_editor_property("inputs", make_custom_inputs(["C", "SM"]))
    sss_hlsl.set_editor_property("code", "return C * float3(0.55, 0.62, 0.34) * (1.0 - SM * 0.72);")
    must_connect_expr(rgb_mask, "", sss_hlsl, "C")
    must_connect_expr(sm_mask, "", sss_hlsl, "SM")
    must_connect_prop(sss_hlsl, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)

    rgh_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 240, 60)
    rgh_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
    rgh_hlsl.set_editor_property("inputs", make_custom_inputs(["SM"]))
    rgh_hlsl.set_editor_property("code", "return lerp(0.54, 0.44, SM);")
    must_connect_expr(sm_mask, "", rgh_hlsl, "SM")
    must_connect_prop(rgh_hlsl, "", unreal.MaterialProperty.MP_ROUGHNESS)

    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[NonWinterP1] Upgraded {path} with 4-season blossoms/autumn & snow intact")


def upgrade_blackkey_seasonal(mpc):
    path = f"{DEST_MAT}/M_AlpenFoliageBlackKey"
    mat = unreal.load_asset(path)
    if not mat:
        return
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True)
    mat.set_editor_property("opacity_mask_clip_value", 0.30)
    set_flags(mat, nanite=True)

    fb_leaf = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    fb_lnor = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")

    alb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -720, -240)
    alb.set_editor_property("parameter_name", "AlbedoTex")
    if fb_leaf: alb.texture = fb_leaf
    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -720, 120)
    nor.set_editor_property("parameter_name", "NormalTex")
    nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fb_lnor: nor.texture = fb_lnor
    tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -720, -440)
    tint.set_editor_property("parameter_name", "TintColor")
    tint.set_editor_property("default_value", unreal.LinearColor(0.75, 0.94, 0.52, 1.0))

    wp, wn, rnd, sp = add_snow_nodes(mat, mpc, -720, 320)
    nw = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 740)
    nw.set_editor_property("collection", mpc); nw.set_editor_property("parameter_name", "NonWinterParams")

    col_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -200)
    col_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    col_hlsl.set_editor_property("description", "AlpenFoliageBlackKeySeasonalV2")
    col_hlsl.set_editor_property("inputs", make_custom_inputs(["Tex", "Tint", "WP", "WN", "R", "SnowP", "NonWinP"]))
    col_hlsl.set_editor_property("code", f"""
float maxC = max(Tex.r, max(Tex.g, Tex.b));
float mask = smoothstep(0.025, 0.075, maxC);
float3 col = Tex.rgb * Tint.rgb;
float spring = saturate(NonWinP.x);
float autumn = saturate(NonWinP.y);
col = lerp(col, col * float3(1.06, 1.18, 0.78), spring * 0.65);
if (autumn > 0.01)
{{
    float luma = dot(col, float3(0.299, 0.587, 0.114));
    float3 autCol = lerp(float3(0.78, 0.48, 0.08), float3(0.62, 0.18, 0.05), R) * clamp(luma * 3.2 + 0.15, 0.35, 1.30);
    col = lerp(col, autCol, autumn * 0.80);
}}
{SNOW_HLSL_BODY}
return float4(lerp(col, snowCol, snowMask), mask);
""")
    must_connect_expr(alb, "RGBA", col_hlsl, "Tex")
    must_connect_expr(tint, "", col_hlsl, "Tint")
    must_connect_expr(wp, "", col_hlsl, "WP")
    must_connect_expr(wn, "", col_hlsl, "WN")
    must_connect_expr(rnd, "", col_hlsl, "R")
    must_connect_expr(sp, "", col_hlsl, "SnowP")
    must_connect_expr(nw, "", col_hlsl, "NonWinP")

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
    unreal.log(f"[NonWinterP1] Upgraded {path} with spring/autumn tinting & snow intact")


def upgrade_opaque_seasonal(mpc):
    path = f"{DEST_MAT}/M_AlpenFoliageOpaque"
    mat = unreal.load_asset(path)
    if not mat:
        return
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True)
    set_flags(mat, nanite=True)

    fb_pd = unreal.load_asset("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/Textures/pine_tree_01_twig_diff")
    fb_pn = unreal.load_asset("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/Textures/pine_tree_01_twig_nor_gl")

    alb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -720, -280)
    alb.set_editor_property("parameter_name", "AlbedoTex")
    if fb_pd: alb.texture = fb_pd
    tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -720, -480)
    tint.set_editor_property("parameter_name", "TintColor")
    tint.set_editor_property("default_value", unreal.LinearColor(1.0, 1.0, 1.0, 1.0))

    rnd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionPerInstanceRandom, -720, -80)
    wp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -720, 40)
    wn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -720, 160)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -720, 260)
    sp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 360)
    sp.set_editor_property("collection", mpc); sp.set_editor_property("parameter_name", "SnowParams")
    wind_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 460)
    wind_p.set_editor_property("collection", mpc); wind_p.set_editor_property("parameter_name", "WindCloudParams")
    nw = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 560)
    nw.set_editor_property("collection", mpc); nw.set_editor_property("parameter_name", "NonWinterParams")
    reg = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 660)
    reg.set_editor_property("collection", mpc); reg.set_editor_property("parameter_name", "RegionParams")

    col_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -260, -220)
    col_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    col_hlsl.set_editor_property("description", "AlpineConiferLarchSnowColorV3")
    col_hlsl.set_editor_property("inputs", make_custom_inputs(["BaseTex", "Tint", "R", "WP", "WN", "SnowP", "NonWinP", "RegP"]))
    col_hlsl.set_editor_property("code", f"""
float3 col = BaseTex.rgb * Tint.rgb * lerp(float3(0.84, 0.94, 0.80), float3(1.10, 1.04, 0.86), R);
// Authentic Engadin / Valais Golden Alpine Larches (Laerchen): ~32% of conifers glow gold in autumn (stronger above 950m!)
float absEleM = RegP.x + WP.z * 0.01;
float larchAlt = lerp(0.55, 1.0, smoothstep(850.0, 1350.0, absEleM));
float isLarch = smoothstep(0.62, 0.74, R) * saturate(NonWinP.y) * larchAlt;
float luma = dot(col, float3(0.299, 0.587, 0.114));
float3 goldenLarch = float3(0.84, 0.56, 0.09) * clamp(luma * 3.6 + 0.18, 0.35, 1.40);
col = lerp(col, goldenLarch, isLarch * 0.92);
{SNOW_HLSL_BODY}
return float4(lerp(col, snowCol, snowMask), snowMask);
""")
    must_connect_expr(alb, "", col_hlsl, "BaseTex")
    must_connect_expr(tint, "", col_hlsl, "Tint")
    must_connect_expr(rnd, "", col_hlsl, "R")
    must_connect_expr(wp, "", col_hlsl, "WP")
    must_connect_expr(wn, "", col_hlsl, "WN")
    must_connect_expr(sp, "", col_hlsl, "SnowP")
    must_connect_expr(nw, "", col_hlsl, "NonWinP")
    must_connect_expr(reg, "", col_hlsl, "RegP")

    rgb_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 0, -240)
    rgb_mask.set_editor_property("r", True); rgb_mask.set_editor_property("g", True)
    rgb_mask.set_editor_property("b", True); rgb_mask.set_editor_property("a", False)
    must_connect_expr(col_hlsl, "", rgb_mask, ""); must_connect_prop(rgb_mask, "", unreal.MaterialProperty.MP_BASE_COLOR)

    sm_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 0, -80)
    sm_mask.set_editor_property("r", False); sm_mask.set_editor_property("g", False)
    sm_mask.set_editor_property("b", False); sm_mask.set_editor_property("a", True)
    must_connect_expr(col_hlsl, "", sm_mask, "")

    sss_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 200, -60)
    sss_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    sss_hlsl.set_editor_property("inputs", make_custom_inputs(["C", "SM"]))
    sss_hlsl.set_editor_property("code", "return C * float3(0.36, 0.50, 0.18) * (1.0 - SM * 0.72);")
    must_connect_expr(rgb_mask, "", sss_hlsl, "C")
    must_connect_expr(sm_mask, "", sss_hlsl, "SM")
    must_connect_prop(sss_hlsl, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)

    rgh_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 200, 90)
    rgh_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
    rgh_hlsl.set_editor_property("inputs", make_custom_inputs(["SM"]))
    rgh_hlsl.set_editor_property("code", "return lerp(0.64, 0.44, SM);")
    must_connect_expr(sm_mask, "", rgh_hlsl, "SM")
    must_connect_prop(rgh_hlsl, "", unreal.MaterialProperty.MP_ROUGHNESS)

    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -340, 260)
    nor.set_editor_property("parameter_name", "NormalTex")
    nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fb_pn: nor.texture = fb_pn
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)

    wpo = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -260, 460)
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
    unreal.log(f"[NonWinterP1] Upgraded {path} with Golden Alpine Larches + wind WPO & snow intact")


def tag_foliage_instances():
    updates = [
        ("/Game/AlpenRide/Materials/FoliageInstances/MI_OrchardLeaves", "BlossomWeight", 1.0),
        ("/Game/AlpenRide/Materials/FoliageInstances/MI_FirSaplingBranches", "EvergreenWeight", 1.0),
        ("/Game/AlpenRide/Materials/FoliageInstances/MI_FirSaplingTwigs", "EvergreenWeight", 1.0),
        ("/Game/AlpenRide/Materials/FoliageInstances/MI_Grass1", "EvergreenWeight", 0.65),
        ("/Game/AlpenRide/Materials/FoliageInstances/MI_Grass2", "EvergreenWeight", 0.65),
        ("/Game/AlpenRide/Materials/FoliageInstances/MI_Dandelion", "EvergreenWeight", 1.0),
        ("/Game/AlpenRide/Materials/FoliageInstances/MI_Celandine", "EvergreenWeight", 1.0),
    ]
    for path, param, val in updates:
        mic = unreal.load_asset(path)
        if mic:
            mat_lib.set_material_instance_scalar_parameter_value(mic, param, val)
            mat_lib.update_material_instance(mic)
            eal.save_asset(path, only_if_is_dirty=False)
            unreal.log(f"[NonWinterP1] Tagged {path}: {param}={val}")


def make_particle_sprite_mat(name, hlsl_code, additive=False):
    path = f"{DEST_MAT}/{name}"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset(name, DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_ADDITIVE if additive else unreal.BlendMode.BLEND_TRANSLUCENT)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    mat.set_editor_property("two_sided", True)
    set_flags(mat, nanite=False)

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -600, -100)
    rnd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionPerInstanceRandom, -600, 80)

    node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -40)
    node.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    node.set_editor_property("inputs", make_custom_inputs(["UV", "R"]))
    node.set_editor_property("code", hlsl_code)
    must_connect_expr(tc, "", node, "UV")
    must_connect_expr(rnd, "", node, "R")

    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 60, -100)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(node, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    if not additive:
        ma = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 60, 60)
        ma.set_editor_property("r", False); ma.set_editor_property("g", False); ma.set_editor_property("b", False); ma.set_editor_property("a", True)
        must_connect_expr(node, "", ma, ""); must_connect_prop(ma, "", unreal.MaterialProperty.MP_OPACITY)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[NonWinterP1] Built particle material {path}")
    return mat


def make_prop_mat(name, hlsl_code, mpc=None, rough_val=0.82):
    path = f"{DEST_MAT}/{name}"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset(name, DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    set_flags(mat, nanite=True)

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -640, -180)
    wp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -640, -40)
    rnd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionPerInstanceRandom, -640, 100)
    nw = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -640, 240)
    nw.set_editor_property("collection", mpc); nw.set_editor_property("parameter_name", "NonWinterParams")

    node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -60)
    node.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    node.set_editor_property("inputs", make_custom_inputs(["UV", "WP", "R", "NonWinP"]))
    node.set_editor_property("code", hlsl_code)
    must_connect_expr(tc, "", node, "UV"); must_connect_expr(wp, "", node, "WP")
    must_connect_expr(rnd, "", node, "R"); must_connect_expr(nw, "", node, "NonWinP")
    must_connect_prop(node, "", unreal.MaterialProperty.MP_BASE_COLOR)

    r_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 40, 80)
    r_node.set_editor_property("r", rough_val)
    must_connect_prop(r_node, "", unreal.MaterialProperty.MP_ROUGHNESS)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[NonWinterP1] Built prop material {path}")
    return mat


def import_and_bind(obj_name, asset_name, slot_map):
    obj_path = os.path.join(MESH_SRC, obj_name)
    task = unreal.AssetImportTask()
    task.filename = obj_path
    task.destination_path = DEST_MESH
    task.destination_name = asset_name
    task.automated = True
    task.replace_existing = True
    task.save = True
    opts = unreal.FbxImportUI()
    opts.import_mesh = True; opts.import_materials = False; opts.import_textures = False
    opts.static_mesh_import_data.combine_meshes = True
    task.options = opts
    asset_tools.import_asset_tasks([task])

    asset_path = f"{DEST_MESH}/{asset_name}"
    mesh = unreal.load_asset(asset_path)
    if not mesh:
        raise RuntimeError(f"Failed import {asset_path}")
    slots = mesh.get_editor_property("static_materials")
    for idx, sm in enumerate(slots):
        sname = str(sm.get_editor_property("material_slot_name"))
        for key, mat in slot_map.items():
            if key.lower() in sname.lower():
                mesh.set_material(idx, mat)
                break
    eal.save_asset(asset_path, only_if_is_dirty=False)
    unreal.log(f"[NonWinterP1] Imported & bound {asset_path} ({len(slots)} slots)")


def main():
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather")

    upgrade_rgba_seasonal(mpc)
    upgrade_blackkey_seasonal(mpc)
    upgrade_opaque_seasonal(mpc)
    tag_foliage_instances()

    # Seasonal drifting particle materials (all ISM-enabled)
    make_particle_sprite_mat("M_AutumnLeaf", """
float2 p = UV - 0.5;
float leafShape = length(float2(p.x * 1.45, p.y * 0.92 + abs(p.x) * 0.35));
float alpha = smoothstep(0.42, 0.24, leafShape) * 0.92;
float3 col = (R < 0.45)
    ? lerp(float3(0.95, 0.62, 0.08), float3(0.88, 0.30, 0.05), R / 0.45)
    : lerp(float3(0.88, 0.30, 0.05), float3(0.72, 0.12, 0.05), (R - 0.45) / 0.55);
return float4(col * 1.15, alpha);
""", additive=False)

    make_particle_sprite_mat("M_SpringPetal", """
float2 p = UV - 0.5;
float petal = length(float2(p.x * 1.25, p.y * 0.95));
float alpha = smoothstep(0.42, 0.18, petal) * 0.86;
float3 col = lerp(float3(1.0, 0.80, 0.87), float3(1.0, 0.96, 0.98), R);
return float4(col * 1.25, alpha);
""", additive=False)

    make_particle_sprite_mat("M_SunlitPollen", """
float2 p = UV - 0.5;
float glow = exp(-dot(p, p) * 26.0);
float3 col = lerp(float3(1.0, 0.86, 0.45), float3(1.0, 0.95, 0.72), R) * glow * 1.45;
return float4(col, glow);
""", additive=True)

    # Agricultural prop materials
    m_straw = make_prop_mat("M_HayBaleStraw", """
float straw = 0.5 + 0.5 * sin(UV.x * 65.0 + sin(UV.y * 18.0 + WP.x * 0.06) * 2.5) * cos(UV.y * 42.0 + R * 6.28);
float3 base = lerp(float3(0.46, 0.36, 0.16), float3(0.72, 0.58, 0.24), straw);
return base * lerp(0.88, 1.12, R);
""", mpc=mpc, rough_val=0.88)

    m_twine = make_prop_mat("M_HayBaleTwine", "return float3(0.18, 0.14, 0.09);", mpc=mpc, rough_val=0.92)
    m_vwood = make_prop_mat("M_VineStakeWood", """
float grain = 0.5 + 0.5 * sin(WP.z * 0.35 + sin(WP.x * 0.12) * 3.0);
return lerp(float3(0.18, 0.14, 0.10), float3(0.29, 0.23, 0.17), grain);
""", mpc=mpc, rough_val=0.88)

    m_vleaf = make_prop_mat("M_VineLeafSeasonal", """
float leafN = 0.5 + 0.5 * sin(WP.x * 0.18 + cos(WP.y * 0.22) * 2.4) * cos(WP.z * 0.26 + R * 6.28);
float3 summerCol = lerp(float3(0.08, 0.22, 0.05), float3(0.16, 0.34, 0.08), leafN);
float3 springCol = lerp(float3(0.16, 0.34, 0.06), float3(0.28, 0.46, 0.09), leafN);
float3 autumnCol = lerp(float3(0.76, 0.48, 0.06), float3(0.64, 0.20, 0.04), leafN * 0.65 + R * 0.35);
float3 c = lerp(summerCol, springCol, saturate(NonWinP.x));
c = lerp(c, autumnCol, saturate(NonWinP.y) * 0.92);
return c;
""", mpc=mpc, rough_val=0.62)

    import_and_bind("SM_SwissHayBale.obj", "SM_SwissHayBale", {"HayStraw": m_straw, "HayTwine": m_twine})
    import_and_bind("SM_SwissVineyardRow.obj", "SM_SwissVineyardRow", {"VineWood": m_vwood, "VineLeaves": m_vleaf})
    unreal.log("[NonWinterP1] Phase 1 4-season flora, particles & agricultural props COMPLETE!")


if __name__ == "__main__":
    main()
