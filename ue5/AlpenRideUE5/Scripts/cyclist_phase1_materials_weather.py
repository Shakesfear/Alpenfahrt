r"""
AlpenRide Virtual Cyclist Phase 1 — CC0 Fabric/Leather Textures, SSS Skin, Sweat, Wind Flutter,
Photochromic Eyewear & 4-Tier Weather Apparel Materials + SK_AlpenCyclist Re-Import.

Run via:
  UnrealEditor-Cmd.exe AlpenRideUE5.uproject -AllowCommandletRendering -ExecutePythonScript=d:\Projects\CyclingApp\ue5\AlpenRideUE5\Scripts\cyclist_phase1_materials_weather.py -unattended -nop4 -nosplash -NullAudio
"""

import os
import sys
import unreal

sys.path.insert(0, r"d:\Projects\CyclingApp\ue5\AlpenRideUE5\Scripts")
import upgrade_photo_realism_v4 as v4
import cyclist_phase0_import_rig as p0

RAW_TEX_DIR = r"d:\Projects\CyclingApp\ue5\AlpenRideUE5\RawAssets\CyclistTextures"
DEST_TEX_DIR = "/Game/AlpenRide/Textures/Cyclist"
DEST_MAT_DIR = "/Game/AlpenRide/Materials"

eal = unreal.EditorAssetLibrary
mat_lib = unreal.MaterialEditingLibrary


def make_inputs(names):
    out = []
    for n in names:
        inp = unreal.CustomInput()
        inp.set_editor_property("input_name", n)
        out.append(inp)
    return out


def connect(src, src_pin, dst, dst_pin):
    ok = mat_lib.connect_material_expressions(src, src_pin, dst, dst_pin)
    if not ok:
        raise RuntimeError(f"Failed connecting {src.get_name()}.{src_pin} -> {dst.get_name()}.{dst_pin}")


def connect_prop(src, src_pin, prop):
    ok = mat_lib.connect_material_property(src, src_pin, prop)
    if not ok:
        raise RuntimeError(f"Failed connecting {src.get_name()}.{src_pin} -> {prop}")


def import_texture_2d(src_file, dest_name, is_normal=False):
    asset_path = f"{DEST_TEX_DIR}/{dest_name}"
    if not os.path.isfile(src_file):
        raise RuntimeError(f"Texture file missing: {src_file}")

    task = unreal.AssetImportTask()
    task.filename = src_file
    task.destination_path = DEST_TEX_DIR
    task.destination_name = dest_name
    task.replace_existing = True
    task.automated = True
    task.save = True
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])

    tex = unreal.load_asset(asset_path)
    if not tex:
        raise RuntimeError(f"Failed importing texture {asset_path}")

    tex.set_editor_property("srgb", False)
    if is_normal:
        tex.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_NORMALMAP)
        try:
            tex.set_editor_property("flip_green_channel", False)
        except Exception:
            pass
    else:
        tex.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_MASKS)
    eal.save_asset(asset_path, only_if_is_dirty=False)
    unreal.log(f"[CyclistP1] Imported texture: {asset_path} (normal={is_normal})")
    return tex


def reset_skeletal_material(mat_name, shading_model=unreal.MaterialShadingModel.MSM_DEFAULT_LIT):
    mat, path = v4.get_or_create_material(mat_name)
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", shading_model)
    for prop in ("used_with_skeletal_mesh", "used_with_morph_targets"):
        mat.set_editor_property(prop, True)
    try:
        mat.set_editor_property("two_sided", False)
    except Exception:
        pass
    return mat, path


def add_vec_param(mat, name, rgba, x, y):
    p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, x, y)
    p.set_editor_property("parameter_name", name)
    p.set_editor_property("default_value", unreal.LinearColor(rgba[0], rgba[1], rgba[2], rgba[3] if len(rgba) > 3 else 1.0))
    return p


def add_scalar_param(mat, name, val, x, y):
    p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, x, y)
    p.set_editor_property("parameter_name", name)
    p.set_editor_property("default_value", float(val))
    return p


def add_mpc_param(mat, mpc, name, x, y):
    p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, x, y)
    p.set_editor_property("collection", mpc)
    p.set_editor_property("parameter_name", name)
    return p


def add_tiled_tex(mat, tex, tile_u, tile_v, is_normal, x, y):
    uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, x - 220, y)
    uv.set_editor_property("u_tiling", float(tile_u))
    uv.set_editor_property("v_tiling", float(tile_v))
    ts = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, x, y)
    ts.set_editor_property("texture", tex)
    ts.set_editor_property(
        "sampler_type",
        unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL if is_normal else unreal.MaterialSamplerType.SAMPLERTYPE_MASKS,
    )
    connect(uv, "", ts, "UVs")
    return ts


# ---------------------------------------------------------------------------
# 1. Subsurface Skin Material (MSM_SUBSURFACE + Cycling Tan + Dynamic Sweat Sheen!)
# ---------------------------------------------------------------------------
def build_skin_sss_material(mpc):
    mat, path = reset_skeletal_material("M_CyclistSkin", unreal.MaterialShadingModel.MSM_SUBSURFACE)

    col_p = add_vec_param(mat, "Color", (0.76, 0.54, 0.42, 1.0), -680, -240)
    sweat_p = add_scalar_param(mat, "SweatLevel", 0.0, -680, -40)
    snow_p = add_mpc_param(mat, mpc, "SnowParams", -680, 100)
    uv_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -680, 240)
    wnorm = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -680, 360)
    cam_v = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraVectorWS, -680, 480)

    # Base color with subtle athletic tan warmth & micro-tone variation
    base_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -220)
    base_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    base_hlsl.set_editor_property("inputs", make_inputs(["Col", "UV", "Sweat", "SnowP"]))
    base_hlsl.set_editor_property("code", """
float3 c = Col.rgb;
// Subtle athletic cycling sun-tan & skin micro-grain
float grain = sin(UV.x * 190.0) * cos(UV.y * 190.0) * 0.012;
float tanBoost = smoothstep(0.05, 0.25, UV.y) * 0.05;
c *= float3(1.0 + grain + tanBoost * 0.35, 1.0 + grain - tanBoost * 0.20, 1.0 + grain - tanBoost * 0.55);
// Slight warm flush during heavy threshold effort + rain/sweat darkening
float wet = saturate(max(Sweat, SnowP.z));
c *= lerp(1.0, 0.90, wet * 0.65);
c.r *= (1.0 + Sweat * 0.08);
return saturate(c);
""")
    connect(col_p, "", base_hlsl, "Col")
    connect(uv_n, "", base_hlsl, "UV")
    connect(sweat_p, "", base_hlsl, "Sweat")
    connect(snow_p, "", base_hlsl, "SnowP")
    connect_prop(base_hlsl, "", unreal.MaterialProperty.MP_BASE_COLOR)

    # Warm epidermal subsurface scattering color
    sss_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, 20)
    sss_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    sss_hlsl.set_editor_property("inputs", make_inputs(["Col", "Sweat"]))
    sss_hlsl.set_editor_property("code", """
float3 sc = Col.rgb * float3(0.95, 0.34, 0.20);
sc.r *= (1.0 + Sweat * 0.14);
return saturate(sc);
""")
    connect(col_p, "", sss_hlsl, "Col")
    connect(sweat_p, "", sss_hlsl, "Sweat")
    connect_prop(sss_hlsl, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)

    opac_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -240, 150)
    opac_c.set_editor_property("r", 0.72)
    connect_prop(opac_c, "", unreal.MaterialProperty.MP_OPACITY)

    # Roughness: natural matte skin (0.56) -> glistening effort sweat/rain micro-beads (0.20)
    rough_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, 240)
    rough_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
    rough_hlsl.set_editor_property("inputs", make_inputs(["UV", "Sweat", "SnowP"]))
    rough_hlsl.set_editor_property("code", """
float wet = saturate(max(Sweat * 0.92, SnowP.z));
float bead = 0.5 + 0.5 * sin(UV.x * 260.0 + sin(UV.y * 140.0) * 2.0) * cos(UV.y * 280.0);
float rDry = 0.56 + (bead - 0.5) * 0.05;
float rWet = 0.20 + bead * 0.12;
return lerp(rDry, rWet, wet);
""")
    connect(uv_n, "", rough_hlsl, "UV")
    connect(sweat_p, "", rough_hlsl, "Sweat")
    connect(snow_p, "", rough_hlsl, "SnowP")
    connect_prop(rough_hlsl, "", unreal.MaterialProperty.MP_ROUGHNESS)

    spec_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, 380)
    spec_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
    spec_hlsl.set_editor_property("inputs", make_inputs(["Sweat", "SnowP"]))
    spec_hlsl.set_editor_property("code", "return lerp(0.46, 0.78, saturate(max(Sweat, SnowP.z)));")
    connect(sweat_p, "", spec_hlsl, "Sweat")
    connect(snow_p, "", spec_hlsl, "SnowP")
    connect_prop(spec_hlsl, "", unreal.MaterialProperty.MP_SPECULAR)

    # Subtle sky-fill rim so shaded limbs never crush to dead gray
    em_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, 480)
    em_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    em_hlsl.set_editor_property("inputs", make_inputs(["Col", "WN", "CV", "SnowP"]))
    em_hlsl.set_editor_property("code", """
float fres = pow(1.0 - saturate(dot(normalize(WN), normalize(CV))), 3.5);
float dayAmt = 1.0 - saturate(SnowP.w);
return Col.rgb * float3(0.95, 0.52, 0.38) * (0.045 + 0.06 * fres) * dayAmt;
""")
    connect(col_p, "", em_hlsl, "Col")
    connect(wnorm, "", em_hlsl, "WN")
    connect(cam_v, "", em_hlsl, "CV")
    connect(snow_p, "", em_hlsl, "SnowP")
    connect_prop(em_hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[CyclistP1] Built MSM_SUBSURFACE skin + sweat material: {path}")
    return mat


# ---------------------------------------------------------------------------
# 2. Technical Cycling Fabric Builder (Lycra Jersey, Bibs, Warmers, Rain Shell, Winter Thermal!)
# ---------------------------------------------------------------------------
def build_fabric_material(
    mat_name,
    default_color,
    tex_nor,
    tex_rough,
    mpc,
    tile=24.0,
    base_rough=0.76,
    nor_strength=0.45,
    enable_flutter=False,
    flutter_mult=1.0,
    is_rain_shell=False,
    is_winter_thermal=False,
    reflective_piping=False,
):
    mat, path = reset_skeletal_material(mat_name, unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    col_p = add_vec_param(mat, "Color", default_color, -860, -320)
    flutter_p = add_scalar_param(mat, "WindFlutter", 0.0, -860, -140)
    snow_p = add_mpc_param(mat, mpc, "SnowParams", -860, -20)
    winter_p = add_mpc_param(mat, mpc, "WinterParams", -860, 100)
    uv_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -860, 220)
    wnorm = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -860, 340)
    cam_v = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraVectorWS, -860, 460)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -860, 580)

    ts_nor = add_tiled_tex(mat, tex_nor, tile, tile, True, -560, 120)
    ts_rgh = add_tiled_tex(mat, tex_rough, tile, tile, False, -560, 320)

    # Base Color: micro-weave modulation + Lycra velvet sheen + rain darkening + optional frosted shell + grit + snow dusting!
    base_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -200, -260)
    base_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    base_hlsl.set_editor_property("inputs", make_inputs(["Col", "RghTex", "UV", "WN", "CV", "SnowP", "WinterP"]))

    shell_code = """
// Frosted smoky-translucent waterproof Regenjacke letting team kit subtly show through!
float3 kitTint = Col.rgb * 0.68;
float3 shellCol = lerp(kitTint, float3(0.84, 0.87, 0.91), 0.56);
// Subtle realistic road-grit wet spray stripe up the lower center back (u near 0.5, v in 0.14..0.38)!
float backMask = exp(-pow((UV.x - 0.50) / 0.09, 2.0)) * smoothstep(0.10, 0.17, UV.y) * (1.0 - smoothstep(0.28, 0.42, UV.y));
float gritNoise = frac(sin(dot(floor(UV * 160.0), float2(12.9898, 78.233))) * 43758.5453);
float grit = backMask * smoothstep(0.35, 0.85, gritNoise) * saturate(SnowP.z * 1.2 + 0.35);
c = lerp(shellCol, float3(0.11, 0.10, 0.09), grit * 0.52);
""" if is_rain_shell else ""

    winter_code = """
// Insulated winter softshell brushed depth + subtle chest panel contrast + snow/frost dusting on top shoulders!
c *= lerp(0.86, 1.0, smoothstep(0.15, 0.35, RghTex.r));
float frostAmt = saturate(max(WinterP.x * 0.9, SnowP.x));
float topUp = smoothstep(0.46, 0.84, WN.z);
float flake = 0.5 + 0.5 * sin(UV.x * 130.0) * cos(UV.y * 130.0);
float snowDust = frostAmt * topUp * smoothstep(0.18, 0.85, flake) * 0.78;
c = lerp(c, float3(0.92, 0.95, 0.99), snowDust);
""" if is_winter_thermal else """
// Delicate alpine snow dusting if riding in snowfall
float frostAmt = saturate(SnowP.y * 0.75 + WinterP.x * 0.35);
float topUp = smoothstep(0.58, 0.88, WN.z);
c = lerp(c, float3(0.92, 0.95, 0.99), frostAmt * topUp * 0.42);
"""

    base_hlsl.set_editor_property("code", f"""
float3 c = Col.rgb;
float weave = lerp(0.93, 1.05, RghTex.r);
c *= weave;
{shell_code}
// Subtle Italian cycling Lycra grazing sheen (soft velvet rim)
float fres = pow(1.0 - saturate(dot(normalize(WN), normalize(CV))), 3.0);
c = lerp(c, c * 1.18 + float3(0.03, 0.03, 0.035), fres * 0.24);
// Rain-soaked fabric darkening
float wet = saturate(SnowP.z);
c *= lerp(1.0, 0.72, wet * 0.85);
{winter_code}
return saturate(c);
""")
    connect(col_p, "", base_hlsl, "Col")
    connect(ts_rgh, "", base_hlsl, "RghTex")
    connect(uv_n, "", base_hlsl, "UV")
    connect(wnorm, "", base_hlsl, "WN")
    connect(cam_v, "", base_hlsl, "CV")
    connect(snow_p, "", base_hlsl, "SnowP")
    connect(winter_p, "", base_hlsl, "WinterP")
    connect_prop(base_hlsl, "", unreal.MaterialProperty.MP_BASE_COLOR)

    # Normal map scaled cleanly to crisp fabric micro-weave strength
    nor_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -200, 40)
    nor_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    nor_hlsl.set_editor_property("inputs", make_inputs(["N"]))
    nor_hlsl.set_editor_property("code", f"return normalize(float3(N.x * {nor_strength:.3f}, N.y * {nor_strength:.3f}, max(0.25, N.z)));")
    connect(ts_nor, "", nor_hlsl, "N")
    connect_prop(nor_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    # Roughness: micro-weave variation + wet rain glossiness
    rgh_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -200, 170)
    rgh_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
    rgh_hlsl.set_editor_property("inputs", make_inputs(["RghTex", "SnowP"]))
    wet_target = 0.20 if is_rain_shell else 0.40
    rgh_hlsl.set_editor_property("code", f"""
float r = saturate({base_rough:.3f} + (RghTex.r - 0.5) * 0.16);
return lerp(r, {wet_target:.3f}, saturate(SnowP.z));
""")
    connect(ts_rgh, "", rgh_hlsl, "RghTex")
    connect(snow_p, "", rgh_hlsl, "SnowP")
    connect_prop(rgh_hlsl, "", unreal.MaterialProperty.MP_ROUGHNESS)

    # Subtle ambient sky-bounce + optional reflective rear pocket safety piping at night!
    em_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -200, 300)
    em_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    em_hlsl.set_editor_property("inputs", make_inputs(["Col", "UV", "SnowP"]))
    refl_code = """
// Crisp retro-reflective rear pocket & hem piping catching headlights at night!
float band1 = exp(-pow((UV.y - 0.165) / 0.008, 2.0));
float backCone = smoothstep(0.28, 0.42, UV.x) * (1.0 - smoothstep(0.58, 0.72, UV.x));
float refl = band1 * backCone * smoothstep(0.18, 0.70, SnowP.w);
em += float3(1.85, 1.92, 2.05) * refl;
""" if reflective_piping else ""
    em_hlsl.set_editor_property("code", f"""
float dayAmt = 1.0 - saturate(SnowP.w);
float3 em = Col.rgb * 0.045 * dayAmt;
{refl_code}
return em;
""")
    connect(col_p, "", em_hlsl, "Col")
    connect(uv_n, "", em_hlsl, "UV")
    connect(snow_p, "", em_hlsl, "SnowP")
    connect_prop(em_hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    # Aerodynamic Wind Flutter WPO on lower back & flank hem (zero CPU cloth cost!)
    if enable_flutter:
        wpo_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -200, 440)
        wpo_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
        wpo_hlsl.set_editor_property("inputs", make_inputs(["UV", "WN", "T", "Flutter"]))
        v_hi = 0.48 if is_rain_shell else 0.42
        amp_cm = 0.42 * flutter_mult
        wpo_hlsl.set_editor_property("code", f"""
float fAmt = saturate(Flutter);
if (fAmt < 0.01) return float3(0.0, 0.0, 0.0);
// Strictly mask to torso lower-back & waist hem (keeps shoulders/neck/collar rock solid!)
float maskV = smoothstep(0.15, 0.21, UV.y) * (1.0 - smoothstep(0.34, {v_hi:.2f}, UV.y));
float wave1 = sin(T * 28.0 + UV.y * 34.0 + UV.x * 16.0);
float wave2 = sin(T * 19.5 - UV.y * 23.0 + UV.x * 24.0);
float disp = (wave1 * 0.62 + wave2 * 0.38) * {amp_cm:.3f} * fAmt * maskV;
return normalize(WN) * disp;
""")
        connect(uv_n, "", wpo_hlsl, "UV")
        connect(wnorm, "", wpo_hlsl, "WN")
        connect(time_n, "", wpo_hlsl, "T")
        connect(flutter_p, "", wpo_hlsl, "Flutter")
        connect_prop(wpo_hlsl, "", unreal.MaterialProperty.MP_WORLD_POSITION_OFFSET)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[CyclistP1] Built technical fabric material: {path} (flutter={enable_flutter}, rain={is_rain_shell}, winter={is_winter_thermal})")
    return mat


# ---------------------------------------------------------------------------
# 3. Photochromic / Clear Night Eyewear Material (M_CyclistVisor)
# ---------------------------------------------------------------------------
def build_photochromic_visor_material(mpc):
    mat, path = reset_skeletal_material("M_CyclistVisor", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    clear_p = add_scalar_param(mat, "ClearLens", 0.0, -680, -180)
    tint_p = add_vec_param(mat, "Color", (0.04, 0.14, 0.32, 1.0), -680, -40)
    snow_p = add_mpc_param(mat, mpc, "SnowParams", -680, 120)
    wnorm = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -680, 260)
    cam_v = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraVectorWS, -680, 380)

    base_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, -160)
    base_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    base_hlsl.set_editor_property("inputs", make_inputs(["Col", "ClearL", "WN", "CV", "SnowP"]))
    base_hlsl.set_editor_property("code", """
float ndv = saturate(dot(normalize(WN), normalize(CV)));
float fres = pow(1.0 - ndv, 2.6);
// Sunny mirrored sports lens (iridescent alpine blue/ruby reflection)
float3 mirrorCol = lerp(Col.rgb, float3(0.18, 0.48, 0.85), fres * 0.72);
// Clear photochromic night/rain safety lens
float3 clearCol = lerp(float3(0.42, 0.48, 0.54), float3(0.82, 0.88, 0.94), fres * 0.65);
float cl = saturate(max(ClearL, smoothstep(0.25, 0.70, SnowP.w)));
return lerp(mirrorCol, clearCol, cl);
""")
    connect(tint_p, "", base_hlsl, "Col")
    connect(clear_p, "", base_hlsl, "ClearL")
    connect(wnorm, "", base_hlsl, "WN")
    connect(cam_v, "", base_hlsl, "CV")
    connect(snow_p, "", base_hlsl, "SnowP")
    connect_prop(base_hlsl, "", unreal.MaterialProperty.MP_BASE_COLOR)

    met_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, 20)
    met_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
    met_hlsl.set_editor_property("inputs", make_inputs(["ClearL", "SnowP"]))
    met_hlsl.set_editor_property("code", "return lerp(0.72, 0.14, saturate(max(ClearL, smoothstep(0.25, 0.70, SnowP.w))));")
    connect(clear_p, "", met_hlsl, "ClearL")
    connect(snow_p, "", met_hlsl, "SnowP")
    connect_prop(met_hlsl, "", unreal.MaterialProperty.MP_METALLIC)

    rgh_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -220, 140)
    rgh_c.set_editor_property("r", 0.06)
    connect_prop(rgh_c, "", unreal.MaterialProperty.MP_ROUGHNESS)

    spec_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -220, 220)
    spec_c.set_editor_property("r", 0.96)
    connect_prop(spec_c, "", unreal.MaterialProperty.MP_SPECULAR)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[CyclistP1] Built photochromic/clear eyewear material: {path}")
    return mat


# ---------------------------------------------------------------------------
# 4. Upgrade M_HelmetGloss with Winter Top-Shell Snow Dusting + Night Reflective Accent!
# ---------------------------------------------------------------------------
def build_helmet_gloss_material(mpc):
    mat, path = reset_skeletal_material("M_HelmetGloss", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    col_p = add_vec_param(mat, "Color", (0.94, 0.95, 0.96, 1.0), -680, -180)
    snow_p = add_mpc_param(mat, mpc, "SnowParams", -680, 0)
    winter_p = add_mpc_param(mat, mpc, "WinterParams", -680, 120)
    wnorm = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -680, 240)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -680, 360)

    base_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, -140)
    base_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    base_hlsl.set_editor_property("inputs", make_inputs(["Col", "SnowP", "WinterP", "WN", "WP"]))
    base_hlsl.set_editor_property("code", """
float3 c = Col.rgb;
float frost = saturate(max(WinterP.x * 0.95, SnowP.x));
float topUp = smoothstep(0.55, 0.88, WN.z);
float sparkle = 0.5 + 0.5 * sin(WP.x * 1.4) * cos(WP.y * 1.4);
c = lerp(c, float3(0.95, 0.97, 1.0), frost * topUp * (0.45 + 0.45 * sparkle));
return saturate(c);
""")
    connect(col_p, "", base_hlsl, "Col")
    connect(snow_p, "", base_hlsl, "SnowP")
    connect(winter_p, "", base_hlsl, "WinterP")
    connect(wnorm, "", base_hlsl, "WN")
    connect(wpos, "", base_hlsl, "WP")
    connect_prop(base_hlsl, "", unreal.MaterialProperty.MP_BASE_COLOR)

    rgh_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, 40)
    rgh_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
    rgh_hlsl.set_editor_property("inputs", make_inputs(["SnowP", "WinterP", "WN"]))
    rgh_hlsl.set_editor_property("code", """
float frost = saturate(max(WinterP.x, SnowP.x)) * smoothstep(0.55, 0.88, WN.z);
float r = lerp(0.16, 0.08, saturate(SnowP.z));
return lerp(r, 0.62, frost * 0.85);
""")
    connect(snow_p, "", rgh_hlsl, "SnowP")
    connect(winter_p, "", rgh_hlsl, "WinterP")
    connect(wnorm, "", rgh_hlsl, "WN")
    connect_prop(rgh_hlsl, "", unreal.MaterialProperty.MP_ROUGHNESS)

    em_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, 180)
    em_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    em_hlsl.set_editor_property("inputs", make_inputs(["Col", "SnowP"]))
    em_hlsl.set_editor_property("code", "return Col.rgb * 0.05 * (1.0 - saturate(SnowP.w));")
    connect(col_p, "", em_hlsl, "Col")
    connect(snow_p, "", em_hlsl, "SnowP")
    connect_prop(em_hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[CyclistP1] Upgraded helmet/sock/shoe gloss material with snow dusting: {path}")
    return mat


def main():
    mpc = unreal.load_asset(f"{DEST_MAT_DIR}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("MPC_AlpenWeather not found!")

    # 1. Import genuine CC0 Poly Haven 2K fabric & leather normal + roughness maps
    tex_fab_nor = import_texture_2d(os.path.join(RAW_TEX_DIR, "lycra_weave", "lycra_weave_nor_dx_2k.png"), "T_CyclistFabric_Nor", is_normal=True)
    tex_fab_rgh = import_texture_2d(os.path.join(RAW_TEX_DIR, "lycra_weave", "lycra_weave_Rough_2k.png"), "T_CyclistFabric_Rough", is_normal=False)
    tex_lth_nor = import_texture_2d(os.path.join(RAW_TEX_DIR, "glove_leather", "glove_leather_nor_dx_2k.png"), "T_CyclistLeather_Nor", is_normal=True)
    tex_lth_rgh = import_texture_2d(os.path.join(RAW_TEX_DIR, "glove_leather", "glove_leather_Rough_2k.png"), "T_CyclistLeather_Rough", is_normal=False)

    # 2. Build all Phase 1 broadcast-grade cyclist materials (ALL skeletal+morph enabled!)
    m_skin = build_skin_sss_material(mpc)
    m_jersey = build_fabric_material(
        "M_CyclistJersey", (0.84, 0.05, 0.08, 1.0), tex_fab_nor, tex_fab_rgh, mpc,
        tile=28.0, base_rough=0.78, nor_strength=0.42, enable_flutter=True, flutter_mult=1.0, reflective_piping=True
    )
    m_bibs = build_fabric_material(
        "M_CyclistBibs", (0.048, 0.052, 0.062, 1.0), tex_fab_nor, tex_fab_rgh, mpc,
        tile=30.0, base_rough=0.74, nor_strength=0.38, enable_flutter=False, reflective_piping=False
    )
    m_glove = build_fabric_material(
        "M_CyclistGlove", (0.055, 0.060, 0.070, 1.0), tex_lth_nor, tex_lth_rgh, mpc,
        tile=16.0, base_rough=0.64, nor_strength=0.55, enable_flutter=False, reflective_piping=False
    )
    m_warmer = build_fabric_material(
        "M_CyclistWarmer", (0.045, 0.048, 0.058, 1.0), tex_fab_nor, tex_fab_rgh, mpc,
        tile=24.0, base_rough=0.80, nor_strength=0.46, enable_flutter=True, flutter_mult=0.65, reflective_piping=True
    )
    m_rain = build_fabric_material(
        "M_CyclistRainShell", (0.84, 0.05, 0.08, 1.0), tex_fab_nor, tex_fab_rgh, mpc,
        tile=22.0, base_rough=0.28, nor_strength=0.22, enable_flutter=True, flutter_mult=1.75,
        is_rain_shell=True, reflective_piping=True
    )
    m_winter = build_fabric_material(
        "M_CyclistWinterThermal", (0.70, 0.04, 0.06, 1.0), tex_fab_nor, tex_fab_rgh, mpc,
        tile=20.0, base_rough=0.84, nor_strength=0.55, enable_flutter=True, flutter_mult=0.45,
        is_winter_thermal=True, reflective_piping=True
    )
    m_overshoe = build_fabric_material(
        "M_CyclistWinterOvershoe", (0.04, 0.045, 0.055, 1.0), tex_lth_nor, tex_lth_rgh, mpc,
        tile=14.0, base_rough=0.68, nor_strength=0.45, enable_flutter=False,
        is_winter_thermal=True, reflective_piping=False
    )
    m_visor = build_photochromic_visor_material(mpc)
    m_helmet = build_helmet_gloss_material(mpc)

    # Ensure remaining existing masters keep skeletal+morph flags enabled
    m_carbon = p0.enable_skeletal_and_morph_usage(f"{DEST_MAT_DIR}/M_BikeCarbonFrame")
    m_hair = p0.enable_skeletal_and_morph_usage(f"{DEST_MAT_DIR}/M_CyclistHair")

    # 3. Re-import updated SK_AlpenCyclist.fbx (14 weather-zone material slots + 7 morph targets + 3 LODs!)
    skel_mesh = p0.import_skeletal_mesh()
    slot_map = {
        "MatJersey":      m_jersey,
        "MatBib":         m_bibs,
        "MatSkin":        m_skin,
        "MatWhite":       m_helmet,
        "MatFrameAccent": m_carbon,
        "MatVisor":       m_visor,
        "MatGlove":       m_glove,
        "MatCarbon":      m_carbon,
        "MatSwissCross":  m_helmet,
        "MatHair":        m_hair,
        "MatArmLower":    m_skin,
        "MatLegLower":    m_skin,
        "MatNeckBuff":    m_skin,
        "MatShoeUpper":   m_helmet,
    }
    mesh_mats = list(skel_mesh.get_editor_property("materials"))
    unreal.log(f"[CyclistP1] Binding {len(mesh_mats)} slots on SK_AlpenCyclist:")
    for idx, sm in enumerate(mesh_mats):
        sname = str(sm.material_slot_name)
        target = slot_map.get(sname)
        if target:
            sm.material_interface = target
            unreal.log(f"  Slot[{idx:02d}] {sname} -> {target.get_name()}")
    skel_mesh.set_editor_property("materials", mesh_mats)

    try:
        sub = unreal.get_editor_subsystem(unreal.SkeletalMeshEditorSubsystem)
        if sub and hasattr(sub, "regenerate_lod"):
            ok = sub.regenerate_lod(skel_mesh, new_lod_count=3, regenerate_even_if_imported=True, generate_base_lod=False)
            unreal.log(f"[CyclistP1] Regenerated 3 skeletal LODs -> {ok}")
    except Exception as e:
        unreal.log_warning(f"[CyclistP1] LOD warning: {e}")

    eal.save_asset(p0.SKEL_ASSET_PATH, only_if_is_dirty=False)
    skel = skel_mesh.get_editor_property("skeleton")
    if skel:
        eal.save_asset(skel.get_path_name(), only_if_is_dirty=False)

    morphs = [m.get_name() for m in skel_mesh.get_editor_property("morph_targets")]
    unreal.log(f"[CyclistP1] Verified MorphTargets ({len(morphs)}): {morphs}")
    unreal.log("[CyclistP1] SUCCESS: All Phase 1 materials, textures & weather-zone rig ready!")


if __name__ == "__main__":
    main()
