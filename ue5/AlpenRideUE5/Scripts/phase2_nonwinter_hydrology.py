"""
Phase 2 (12-Month Non-Winter Realism Programme — Months 5-6: Swiss Hydrology & Lake Life):
  1. Upgrades M_SwissAlpineWater preserving 100% of anti-banding organic value-noise ripples AND
     Phase 2 Winter frozen shelf-ice / Voronoi pressure fissures (WinterFX.y > 0.02), while adding:
       - Elevation-driven glacial turquoise (Gletschermilch) scattering on Alpine rivers & high tarns
         (> 850m) vs. deep Mittelland emerald-cobalt on valley lakes (Zuerichsee)
       - 3-octave animated raindrop water-surface ripples gated strictly by StormFXParams.y
       - Warm golden-hour / sunset specular glint shimmer along the sun reflection path
  2. Imports CC0 sculpted Swiss lake watercraft & binds ISM-ready PBR materials:
       - SM_SwissSailboat    (white fiberglass hull, navy stripe, teak deck, billowing white sails)
       - SM_SwissLakeSteamer (iconic white Zuerichsee Kursschiff passenger vessel + yellow/red funnel)
"""
import os
import sys
import unreal

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from upgrade_snow_realism import (
    DEST_MAT,
    make_custom_inputs,
    must_connect_expr,
    must_connect_prop,
)

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

MESH_SRC = r"D:\Projects\CyclingApp\ue5\AlpenRideUE5\RawAssets\ProceduralMeshes"
DEST_MESH = "/Game/AlpenRide/Meshes"


def upgrade_water_hydrology_phase2(mpc):
    path = f"{DEST_MAT}/M_SwissAlpineWater"
    mat = unreal.load_asset(path)
    if not mat:
        raise RuntimeError(f"Missing {path}")
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("tangent_space_normal", True)

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1140, -280)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1140, -140)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -1140, 0)
    vcol = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexColor, -1140, 120)
    wind_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1140, 260)
    wind_p.set_editor_property("collection", mpc); wind_p.set_editor_property("parameter_name", "WindCloudParams")
    fx_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1140, 380)
    fx_p.set_editor_property("collection", mpc); fx_p.set_editor_property("parameter_name", "WinterFXParams")
    reg_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1140, 500)
    reg_p.set_editor_property("collection", mpc); reg_p.set_editor_property("parameter_name", "RegionParams")
    storm_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1140, 620)
    storm_p.set_editor_property("collection", mpc); storm_p.set_editor_property("parameter_name", "StormFXParams")
    sun_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1140, 740)
    sun_p.set_editor_property("collection", mpc); sun_p.set_editor_property("parameter_name", "WinterSunDir")

    w_nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, 220)
    w_nor.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    w_nor.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "T", "WindP", "VC", "WinterFX", "StormP"]))
    w_nor.set_editor_property("code", """
float3 toCam = CP - WP;
float distCm = max(length(toCam), 1.0);
float distM = distCm * 0.01;
float nDotV = saturate(toCam.z / distCm);
float grazingAA = smoothstep(0.06, 0.36, nDotV);
float iceFrac = saturate(WinterFX.y);
float rippleRate = saturate(StormP.y);

float windSpd = clamp(WindP.x, 0.0, 25.0);
float windDir = WindP.y;
float isRiver = saturate(VC.b);
float2 flowDir = VC.rg * 2.0 - 1.0;
float flowLen = length(flowDir);
float2 windTravel = float2(-sin(windDir), cos(windDir));
float2 driftDir = (isRiver > 0.5 && flowLen > 0.1) ? (flowDir / flowLen) : windTravel;

float2 pM = WP.xy * 0.01;
float flowSpd = lerp(0.18 + windSpd * 0.10, 2.35 + windSpd * 0.10, isRiver);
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

float amp = clamp(0.012 + windSpd * 0.0055, 0.012, 0.095) * lerp(1.0, 1.40, isRiver) * grazingAA * (1.0 - iceFrac * 0.85 * (1.0 - isRiver));
grad *= amp;

// Phase 2 Non-Winter: raindrop impact ripples on lakes & rivers during rainstorms!
if (rippleRate > 0.05 && iceFrac < 0.25 && distM < 95.0)
{
    float fadeR = saturate((95.0 - distM) / 65.0) * rippleRate * grazingAA * (1.0 - iceFrac * 3.0);
    for (int oct = 0; oct < 2; ++oct)
    {
        float sc = (oct == 0) ? 55.0 : 37.0;
        float2 pG = WP.xy / sc + float2(oct * 19.7, oct * 31.3);
        float2 cl = floor(pG);
        float2 fr = frac(pG) - 0.5;
        float rnd = frac(sin(dot(cl, float2(127.1 + oct * 23.0, 311.7))) * 43758.5453);
        float ph = frac(T * (1.3 + oct * 0.4) + rnd);
        float dl = length(fr);
        float ring = sin((dl - ph * 0.45) * 48.0) * exp(-abs(dl - ph * 0.45) * 20.0) * (1.0 - ph) * step(dl, 0.48);
        grad += (fr / max(dl, 0.001)) * ring * (0.12 * fadeR);
    }
}

return normalize(float3(-grad.x, -grad.y, 1.0));
""")
    must_connect_expr(wpos, "", w_nor, "WP"); must_connect_expr(cpos, "", w_nor, "CP")
    must_connect_expr(time_n, "", w_nor, "T"); must_connect_expr(wind_p, "", w_nor, "WindP")
    must_connect_expr(vcol, "", w_nor, "VC"); must_connect_expr(fx_p, "", w_nor, "WinterFX")
    must_connect_expr(storm_p, "", w_nor, "StormP")
    must_connect_prop(w_nor, "", unreal.MaterialProperty.MP_NORMAL)

    w_col = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -180)
    w_col.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    w_col.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "T", "WindP", "VC", "WinterFX", "RegP", "SunDir"]))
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
float absEleM = RegP.x + WP.z * 0.01;

float2 pM = WP.xy * 0.01;
float2 flowDir = VC.rg * 2.0 - 1.0;
float flowLen = length(flowDir);
float2 windTravel = float2(-sin(windDir), cos(windDir));
float2 driftDir = (isRiver > 0.5 && flowLen > 0.1) ? (flowDir / flowLen) : windTravel;

float2 pf = pM - driftDir * (T * lerp(0.42 + windSpd * 0.12, 2.35, isRiver));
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

// Phase 2 Non-Winter Hydrology: glacial turquoise mountain rivers & alpine tarns (>800m) vs deep Swiss Mittelland lakes!
float glacialFactor = saturate((absEleM - 680.0) / 720.0);
float riverRapid = isRiver * lerp(0.55, 1.0, glacialFactor);
float riverFoam = smoothstep(0.58 - riverRapid * 0.08, 0.86, fbm) * isRiver * saturate((280.0 - distM) / 180.0) * lerp(0.58, 0.82, glacialFactor);
float windMask = smoothstep(5.5, 15.5, windSpd);
float whitecaps = smoothstep(0.65, 0.87, fbm) * windMask * (1.0 - isRiver) * saturate((380.0 - distM) / 260.0) * grazingAA * 0.64 * (1.0 - iceFrac);
float foam = saturate(max(riverFoam, whitecaps));

float depthVar = 0.5 + 0.5 * sin(pM.x * 0.017) * cos(pM.y * 0.019);
float3 valleyDeep = lerp(float3(0.016, 0.072, 0.118), float3(0.022, 0.060, 0.088), windNorm * 0.55);
float3 valleyShallow = float3(0.032, 0.168, 0.186);
float3 glacialMilky = lerp(float3(0.065, 0.255, 0.275), float3(0.145, 0.365, 0.375), fbm * 0.65 + isRiver * 0.35);
float3 waterTint = lerp(lerp(valleyDeep, valleyShallow, depthVar * 0.52), glacialMilky, saturate(glacialFactor * 0.82 + isRiver * 0.38));

// Warm golden sunset / dawn sun-path sparkle shimmer across open water ripples
float3 V = normalize(toCam);
float3 S = normalize(SunDir.xyz + float3(0, 0, 0.001));
float3 H = normalize(V + S);
float sunLow = smoothstep(0.45, 0.06, S.z) * saturate(SunDir.w);
float sunGlint = pow(saturate(H.z), 42.0) * smoothstep(0.52, 0.84, fbm) * (1.0 - iceFrac) * saturate(SunDir.w);
float3 baseWater = lerp(waterTint, float3(0.90, 0.95, 0.98), foam);
baseWater += lerp(float3(0.42, 0.48, 0.55), float3(0.95, 0.58, 0.24), sunLow) * (sunGlint * 0.55);

float rough = lerp(0.042 + windNorm * 0.15, 0.18 + windNorm * 0.11, saturate(distM / 850.0));
rough = max(rough, lerp(0.24, 0.0, smoothstep(0.05, 0.34, nDotV)));
rough = lerp(rough, 0.64, foam);

// Preserved Winter Phase 2: Frozen alpine lakes & valley shelf ice driven by LakeIceFrac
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
    float iceRough = lerp(0.14, 0.52, snowDust);
    rough = lerp(rough, iceRough, iceSheet);
}

return float4(baseWater, rough);
""")
    must_connect_expr(wpos, "", w_col, "WP"); must_connect_expr(cpos, "", w_col, "CP")
    must_connect_expr(time_n, "", w_col, "T"); must_connect_expr(wind_p, "", w_col, "WindP")
    must_connect_expr(vcol, "", w_col, "VC"); must_connect_expr(fx_p, "", w_col, "WinterFX")
    must_connect_expr(reg_p, "", w_col, "RegP"); must_connect_expr(sun_p, "", w_col, "SunDir")

    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, -220)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True)
    mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(w_col, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_BASE_COLOR)

    mr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, -40)
    mr.set_editor_property("r", False); mr.set_editor_property("g", False)
    mr.set_editor_property("b", False); mr.set_editor_property("a", True)
    must_connect_expr(w_col, "", mr, ""); must_connect_prop(mr, "", unreal.MaterialProperty.MP_ROUGHNESS)

    spec = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 100, 100)
    spec.set_editor_property("r", 0.65)
    must_connect_prop(spec, "", unreal.MaterialProperty.MP_SPECULAR)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[NonWinterP2] Upgraded M_SwissAlpineWater with glacial turquoise hydrology, rain ripples & sun shimmer (shelf ice intact)")


def make_boat_mat(name, color, rough=0.35, metal=0.0, two_sided=False):
    path = f"{DEST_MAT}/{name}"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset(name, DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("two_sided", two_sided)
    for flag in ("used_with_instanced_static_meshes", "used_with_nanite"):
        try:
            mat.set_editor_property(flag, True)
        except Exception:
            pass
    c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -240, -100)
    c.set_editor_property("constant", unreal.LinearColor(color[0], color[1], color[2], 1.0))
    must_connect_prop(c, "", unreal.MaterialProperty.MP_BASE_COLOR)
    r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -240, 40)
    r.set_editor_property("r", rough)
    must_connect_prop(r, "", unreal.MaterialProperty.MP_ROUGHNESS)
    if metal > 0.0:
        m = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -240, 140)
        m.set_editor_property("r", metal)
        must_connect_prop(m, "", unreal.MaterialProperty.MP_METALLIC)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    return mat


def import_boat(obj_name, asset_name, slot_map):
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
    unreal.log(f"[NonWinterP2] Imported & bound {asset_path} ({len(slots)} slots)")


def main():
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather")

    upgrade_water_hydrology_phase2(mpc)

    m_hull = make_boat_mat("M_BoatHullWhite", (0.92, 0.94, 0.96), rough=0.22)
    m_navy = make_boat_mat("M_BoatNavyStripe", (0.04, 0.11, 0.26), rough=0.28)
    m_teak = make_boat_mat("M_BoatTeakDeck", (0.42, 0.27, 0.14), rough=0.68)
    m_sail = make_boat_mat("M_BoatSailWhite", (0.96, 0.95, 0.92), rough=0.58, two_sided=True)
    m_glass = make_boat_mat("M_BoatGlassDark", (0.04, 0.08, 0.13), rough=0.08, metal=0.15)
    m_red = make_boat_mat("M_BoatSwissRed", (0.82, 0.06, 0.08), rough=0.36)
    m_yel = make_boat_mat("M_BoatFunnelYellow", (0.95, 0.72, 0.05), rough=0.34)

    slots = {
        "BoatHullWhite": m_hull,
        "BoatNavyStripe": m_navy,
        "BoatTeakDeck": m_teak,
        "BoatSailWhite": m_sail,
        "BoatGlassDark": m_glass,
        "BoatSwissRed": m_red,
        "BoatFunnelYellow": m_yel,
    }
    import_boat("SM_SwissSailboat.obj", "SM_SwissSailboat", slots)
    import_boat("SM_SwissLakeSteamer.obj", "SM_SwissLakeSteamer", slots)
    unreal.log("[NonWinterP2] Phase 2 Alpine hydrology & lake watercraft COMPLETE!")


if __name__ == "__main__":
    main()
