"""
Fixes visual artifacts reported in UE 5.9 screenshots AND completes winter tree snow coverage:
  1. M_SwissAlpineWater: Replaces periodic 1D sine-wave normal trains (horizontal Venetian-blind
     banding on distant lakes at grazing angles) with organic 6-direction value-noise ripples,
     strong grazing/distance AA, higher grazing roughness floor, and hash-broken whitecaps.
  2. M_SwissGrass: Rebuilds rural road verge shader with world-space UVs, tight desaturated
     cool-grey gravel lip, muted Swiss sage-clover turf, matte roughness (0.90), Specular=0.25,
     and live SnowParams/Wetness (eliminates bright yellow glowing bumper ribbon).
  3. M_SwissAlpineShoulder: Matte cool desaturated Gotthard granite gravel (zero yellow/tan glare).
  4. M_AlpenFoliageMasked: Upgrades fir_tree_01, island_tree_01, island_tree_02 (caught by
     add_tree_snow_caps.py audit!) with clumped winter snow caps driven by MPC_AlpenWeather.SnowParams,
     while preserving AlphaMaskTex, NormalTex, Root AO, and AlpineWindSwayWPO.
  5. Logs existing HLSL descriptions of M_SwissTerrainDetail, M_SwissGrass, M_SwissAlpineWater
     for verification before rebuilding.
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


def get_or_load_material(name):
    path = f"{DEST_MAT}/{name}"
    mat = unreal.load_asset(path)
    if not mat:
        raise RuntimeError(f"Missing material: {path}")
    return mat, path


def log_existing_custom_nodes(mat, label):
    try:
        exprs = mat_lib.get_material_expressions(mat)
    except Exception:
        exprs = []
    descs = []
    for e in exprs:
        if isinstance(e, unreal.MaterialExpressionCustom):
            try:
                d = e.get_editor_property("description")
                descs.append(str(d))
            except Exception:
                pass
    unreal.log(f"[AlpenFix] Existing {label} custom nodes: {descs} (total exprs={len(exprs)})")


def upgrade_alpine_water(mpc):
    mat, path = get_or_load_material("M_SwissAlpineWater")
    log_existing_custom_nodes(mat, "M_SwissAlpineWater")
    mat_lib.delete_all_material_expressions(mat)

    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("tangent_space_normal", True)

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1100, -260)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1100, -120)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -1100, 20)
    vcol = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexColor, -1100, 140)
    wind_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1100, 280)
    wind_p.set_editor_property("collection", mpc)
    wind_p.set_editor_property("parameter_name", "WindCloudParams")

    # Organic value-noise multi-directional ripple normal (ZERO periodic horizontal sin/cos banding!)
    w_nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, 180)
    w_nor.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    w_nor.set_editor_property("description", "SwissAlpineWaterOrganicRippleNormalV5")
    w_nor.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "T", "WindP", "VC"]))
    w_nor.set_editor_property("code", """
float3 toCam = CP - WP;
float distCm = max(length(toCam), 1.0);
float distM = distCm * 0.01;
float nDotV = saturate(toCam.z / distCm);
// Strongly damp wave tilt at grazing view angles so reflections never flip between sky & dark shore bands!
float grazingAA = smoothstep(0.06, 0.36, nDotV);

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

// Smooth hash-based 2D value noise with analytic derivative (breaks all parallel wave rows!)
float2 grad = float2(0.0, 0.0);
float2 eps = float2(0.08, 0.0);

float2 q;
float2 iq, fq, u, du;
float a, b, c, d, k;
float2 dg;

// Octave 1 (broad organic swell, rotated 23 deg, ~9m patches)
q = float2(p1.x * 0.9205 - p1.y * 0.3907, p1.x * 0.3907 + p1.y * 0.9205) * 0.11;
iq = floor(q); fq = frac(q); u = fq * fq * (3.0 - 2.0 * fq); du = 6.0 * fq * (1.0 - fq);
a = frac(sin(dot(iq, float2(127.1, 311.7))) * 43758.5453);
b = frac(sin(dot(iq + float2(1.0, 0.0), float2(127.1, 311.7))) * 43758.5453);
c = frac(sin(dot(iq + float2(0.0, 1.0), float2(127.1, 311.7))) * 43758.5453);
d = frac(sin(dot(iq + float2(1.0, 1.0), float2(127.1, 311.7))) * 43758.5453);
k = a - b - c + d;
dg = du * float2((b - a) + k * u.y, (c - a) + k * u.x);
dg = float2(dg.x * 0.9205 + dg.y * 0.3907, -dg.x * 0.3907 + dg.y * 0.9205);
float broadFade = saturate((520.0 - distM) / 400.0);
grad += dg * (0.44 * broadFade);

// Octave 2 (mid cross-chop, rotated -51 deg, ~3.4m patches)
q = float2(p2.x * 0.6293 + p2.y * 0.7771, -p2.x * 0.7771 + p2.y * 0.6293) * 0.29 + float2(13.7, 7.1);
iq = floor(q); fq = frac(q); u = fq * fq * (3.0 - 2.0 * fq); du = 6.0 * fq * (1.0 - fq);
a = frac(sin(dot(iq, float2(269.5, 183.3))) * 43758.5453);
b = frac(sin(dot(iq + float2(1.0, 0.0), float2(269.5, 183.3))) * 43758.5453);
c = frac(sin(dot(iq + float2(0.0, 1.0), float2(269.5, 183.3))) * 43758.5453);
d = frac(sin(dot(iq + float2(1.0, 1.0), float2(269.5, 183.3))) * 43758.5453);
k = a - b - c + d;
dg = du * float2((b - a) + k * u.y, (c - a) + k * u.x);
dg = float2(dg.x * 0.6293 - dg.y * 0.7771, dg.x * 0.7771 + dg.y * 0.6293);
float midFade = saturate((190.0 - distM) / 145.0);
grad += dg * (0.34 * midFade);

// Octave 3 (fine capillary ripples, rotated 74 deg, ~1.2m patches, near shore only)
q = float2(p3.x * 0.2756 - p3.y * 0.9613, p3.x * 0.9613 + p3.y * 0.2756) * 0.83 + float2(41.2, 29.5);
iq = floor(q); fq = frac(q); u = fq * fq * (3.0 - 2.0 * fq); du = 6.0 * fq * (1.0 - fq);
a = frac(sin(dot(iq, float2(419.2, 371.9))) * 43758.5453);
b = frac(sin(dot(iq + float2(1.0, 0.0), float2(419.2, 371.9))) * 43758.5453);
c = frac(sin(dot(iq + float2(0.0, 1.0), float2(419.2, 371.9))) * 43758.5453);
d = frac(sin(dot(iq + float2(1.0, 1.0), float2(419.2, 371.9))) * 43758.5453);
k = a - b - c + d;
dg = du * float2((b - a) + k * u.y, (c - a) + k * u.x);
dg = float2(dg.x * 0.2756 + dg.y * 0.9613, -dg.x * 0.9613 + dg.y * 0.2756);
float fineFade = saturate((55.0 - distM) / 40.0);
grad += dg * (0.22 * fineFade);

float amp = clamp(0.012 + windSpd * 0.0055, 0.012, 0.095) * lerp(1.0, 1.35, isRiver) * grazingAA;
grad *= amp;
return normalize(float3(-grad.x, -grad.y, 1.0));
""")
    must_connect_expr(wpos, "", w_nor, "WP")
    must_connect_expr(cpos, "", w_nor, "CP")
    must_connect_expr(time_n, "", w_nor, "T")
    must_connect_expr(wind_p, "", w_nor, "WindP")
    must_connect_expr(vcol, "", w_nor, "VC")
    must_connect_prop(w_nor, "", unreal.MaterialProperty.MP_NORMAL)

    # Glacial Alpine deep teal-blue water color + organic hash-broken wind whitecaps + grazing roughness AA
    w_col = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -180)
    w_col.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    w_col.set_editor_property("description", "SwissAlpineWaterColorRoughV5")
    w_col.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "T", "WindP", "VC"]))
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
// Wind-driven organic lake whitecaps (zero parallel periodic stripes!)
float windMask = smoothstep(6.0, 16.0, windSpd);
float whitecaps = smoothstep(0.66, 0.88, fbm) * windMask * (1.0 - isRiver) * saturate((360.0 - distM) / 260.0) * grazingAA * 0.62;
float foam = saturate(max(riverFoam, whitecaps));

float depthVar = 0.5 + 0.5 * sin(pM.x * 0.017) * cos(pM.y * 0.019);
float3 deepLake = lerp(float3(0.018, 0.072, 0.112), float3(0.022, 0.062, 0.088), windNorm * 0.55);
float3 shallowLake = float3(0.036, 0.155, 0.180);
float3 baseWater = lerp(lerp(deepLake, shallowLake, depthVar * 0.50), float3(0.88, 0.93, 0.97), foam);

// Smooth grazing lakes without hard SSR horizontal banding
float rough = lerp(0.045 + windNorm * 0.16, 0.19 + windNorm * 0.11, saturate(distM / 850.0));
rough = max(rough, lerp(0.24, 0.0, smoothstep(0.05, 0.34, nDotV)));
rough = lerp(rough, 0.64, foam);
return float4(baseWater, rough);
""")
    must_connect_expr(wpos, "", w_col, "WP")
    must_connect_expr(cpos, "", w_col, "CP")
    must_connect_expr(time_n, "", w_col, "T")
    must_connect_expr(wind_p, "", w_col, "WindP")
    must_connect_expr(vcol, "", w_col, "VC")

    out_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, -220)
    out_c.set_editor_property("r", True); out_c.set_editor_property("g", True)
    out_c.set_editor_property("b", True); out_c.set_editor_property("a", False)
    must_connect_expr(w_col, "", out_c, "")
    must_connect_prop(out_c, "", unreal.MaterialProperty.MP_BASE_COLOR)

    out_r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 100, -60)
    out_r.set_editor_property("r", False); out_r.set_editor_property("g", False)
    out_r.set_editor_property("b", False); out_r.set_editor_property("a", True)
    must_connect_expr(w_col, "", out_r, "")
    must_connect_prop(out_r, "", unreal.MaterialProperty.MP_ROUGHNESS)

    spec = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 100, 40)
    spec.set_editor_property("r", 0.45)
    must_connect_prop(spec, "", unreal.MaterialProperty.MP_SPECULAR)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenFix] Rebuilt anti-banding organic ripple shader: {path}")


def upgrade_road_verges(mpc):
    leafy_d = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    leafy_n = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")
    gravel_d = unreal.load_asset("/Game/AlpenRide/Textures/gravel_road/T_Diff")
    gravel_n = unreal.load_asset("/Game/AlpenRide/Textures/gravel_road/T_Normal")
    stone_d = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Diff")
    stone_n = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Normal")

    # --- 1. M_SwissGrass: matte muted cool-grey gravel lip -> natural sage Swiss meadow (ZERO bright yellow!) ---
    mat, path = get_or_load_material("M_SwissGrass")
    log_existing_custom_nodes(mat, "M_SwissGrass")
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -920, -160)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -920, 40)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -920, 220)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")

    uv_ws = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -680, 0)
    uv_ws.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    uv_ws.set_editor_property("inputs", make_custom_inputs(["WP"]))
    uv_ws.set_editor_property("code", """
float2 r = float2(WP.x * 0.9455 - WP.y * 0.3256, WP.x * 0.3256 + WP.y * 0.9455);
return r / 190.0;
""")
    must_connect_expr(wpos, "", uv_ws, "WP")

    ld = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -440, -260)
    ld.texture = leafy_d
    must_connect_expr(uv_ws, "", ld, "UVs")
    gd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -440, -40)
    gd.texture = gravel_d if gravel_d else stone_d
    must_connect_expr(uv_ws, "", gd, "UVs")
    ln = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -440, 180)
    ln.texture = leafy_n
    ln.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(uv_ws, "", ln, "UVs")

    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -120, -140)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("description", "SwissVergeSageMatteV5")
    hlsl.set_editor_property("inputs", make_custom_inputs(["GrassTex", "GravelTex", "UV", "WP", "SnowP"]))
    hlsl.set_editor_property("code", """
// Tight 18-32% cool desaturated damp gravel lip fading organically into muted Swiss meadow turf (NEVER yellow!)
float nEdge = 0.5 + 0.5 * sin(WP.x * 0.009 + WP.y * 0.011) * cos(WP.y * 0.007 - WP.x * 0.006);
float nPatch = 0.5 + 0.5 * sin(WP.x * 0.0011 + sin(WP.y * 0.0009) * 1.6) * cos(WP.y * 0.0010);
float gravelLip = smoothstep(0.24 + nEdge * 0.14, 0.02, UV.x);

float3 rawGrass = pow(max(GrassTex.rgb, 0.001), 1.15);
float3 grassTint = lerp(float3(0.21, 0.39, 0.13), float3(0.30, 0.47, 0.17), nPatch);
float3 meadowCol = rawGrass * grassTint;

// Strictly desaturate gravel texture so warm sand never glows yellow under bright sunlight
float3 rawGrav = pow(max(GravelTex.rgb, 0.001), 1.12);
float lumGrav = dot(rawGrav, float3(0.299, 0.587, 0.114));
float3 gravelCol = lerp(float3(lumGrav, lumGrav, lumGrav), rawGrav, 0.12) * float3(0.36, 0.37, 0.34);

float3 col = lerp(meadowCol, gravelCol, gravelLip * 0.85);
float aboveSnow = smoothstep(-2000.0, 9500.0, WP.z - SnowP.x) * saturate(SnowP.y);
col = lerp(col, float3(0.84, 0.89, 0.96), aboveSnow * 0.88);
float wet = saturate(SnowP.z);
col *= lerp(1.0, 0.62, wet * (1.0 - aboveSnow));
float r = lerp(lerp(0.92, 0.42, wet), 0.46, aboveSnow);
return float4(col, r);
""")
    must_connect_expr(ld, "", hlsl, "GrassTex")
    must_connect_expr(gd, "", hlsl, "GravelTex")
    must_connect_expr(tc, "", hlsl, "UV")
    must_connect_expr(wpos, "", hlsl, "WP")
    must_connect_expr(snow_p, "", hlsl, "SnowP")

    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 160, -200)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True)
    mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(hlsl, "", mc, "")
    must_connect_prop(mc, "", unreal.MaterialProperty.MP_BASE_COLOR)

    mr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 160, -40)
    mr.set_editor_property("r", False); mr.set_editor_property("g", False)
    mr.set_editor_property("b", False); mr.set_editor_property("a", True)
    must_connect_expr(hlsl, "", mr, "")
    must_connect_prop(mr, "", unreal.MaterialProperty.MP_ROUGHNESS)

    spec = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 160, 80)
    spec.set_editor_property("r", 0.20)
    must_connect_prop(spec, "", unreal.MaterialProperty.MP_SPECULAR)

    must_connect_prop(ln, "", unreal.MaterialProperty.MP_NORMAL)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenFix] Rebuilt muted matte cool-lip rural verge: {path}")

    # --- 2. M_SwissAlpineShoulder: cool desaturated matte Gotthard granite gravel ---
    mat2, path2 = get_or_load_material("M_SwissAlpineShoulder")
    log_existing_custom_nodes(mat2, "M_SwissAlpineShoulder")
    mat_lib.delete_all_material_expressions(mat2)
    mat2.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat2.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    wpos2 = mat_lib.create_material_expression(mat2, unreal.MaterialExpressionWorldPosition, -820, 0)
    snow2 = mat_lib.create_material_expression(mat2, unreal.MaterialExpressionCollectionParameter, -820, 180)
    snow2.set_editor_property("collection", mpc)
    snow2.set_editor_property("parameter_name", "SnowParams")
    uv2 = mat_lib.create_material_expression(mat2, unreal.MaterialExpressionCustom, -580, 0)
    uv2.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    uv2.set_editor_property("inputs", make_custom_inputs(["WP"]))
    uv2.set_editor_property("code", "return WP.xy / 170.0;")
    must_connect_expr(wpos2, "", uv2, "WP")

    gd2 = mat_lib.create_material_expression(mat2, unreal.MaterialExpressionTextureSample, -340, -160)
    gd2.texture = gravel_d if gravel_d else stone_d
    must_connect_expr(uv2, "", gd2, "UVs")
    gn2 = mat_lib.create_material_expression(mat2, unreal.MaterialExpressionTextureSample, -340, 120)
    gn2.texture = gravel_n if gravel_n else stone_n
    gn2.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(uv2, "", gn2, "UVs")

    hlsl2 = mat_lib.create_material_expression(mat2, unreal.MaterialExpressionCustom, -60, -100)
    hlsl2.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl2.set_editor_property("description", "SwissAlpineGraniteMatteV5")
    hlsl2.set_editor_property("inputs", make_custom_inputs(["Tex", "WP", "SnowP"]))
    hlsl2.set_editor_property("code", """
float3 rawG = pow(max(Tex.rgb, 0.001), 1.12);
float lumG = dot(rawG, float3(0.299, 0.587, 0.114));
float3 col = lerp(float3(lumG, lumG, lumG), rawG, 0.08) * float3(0.46, 0.48, 0.50);
float aboveSnow = smoothstep(-1800.0, 9000.0, WP.z - SnowP.x) * saturate(SnowP.y);
col = lerp(col, float3(0.84, 0.89, 0.96), aboveSnow * 0.88);
float wet = saturate(SnowP.z);
col *= lerp(1.0, 0.62, wet * (1.0 - aboveSnow));
float r = lerp(lerp(0.92, 0.36, wet), 0.46, aboveSnow);
return float4(col, r);
""")
    must_connect_expr(gd2, "", hlsl2, "Tex")
    must_connect_expr(wpos2, "", hlsl2, "WP")
    must_connect_expr(snow2, "", hlsl2, "SnowP")

    mc2 = mat_lib.create_material_expression(mat2, unreal.MaterialExpressionComponentMask, 200, -160)
    mc2.set_editor_property("r", True); mc2.set_editor_property("g", True)
    mc2.set_editor_property("b", True); mc2.set_editor_property("a", False)
    must_connect_expr(hlsl2, "", mc2, "")
    must_connect_prop(mc2, "", unreal.MaterialProperty.MP_BASE_COLOR)

    mr2 = mat_lib.create_material_expression(mat2, unreal.MaterialExpressionComponentMask, 200, -20)
    mr2.set_editor_property("r", False); mr2.set_editor_property("g", False)
    mr2.set_editor_property("b", False); mr2.set_editor_property("a", True)
    must_connect_expr(hlsl2, "", mr2, "")
    must_connect_prop(mr2, "", unreal.MaterialProperty.MP_ROUGHNESS)

    spec2 = mat_lib.create_material_expression(mat2, unreal.MaterialExpressionConstant, 200, 100)
    spec2.set_editor_property("r", 0.22)
    must_connect_prop(spec2, "", unreal.MaterialProperty.MP_SPECULAR)
    must_connect_prop(gn2, "", unreal.MaterialProperty.MP_NORMAL)
    mat_lib.recompile_material(mat2)
    eal.save_asset(path2, only_if_is_dirty=False)
    unreal.log(f"[AlpenFix] Rebuilt cool matte alpine granite shoulder: {path2}")


def upgrade_foliage_masked_snow(mpc):
    # Caught by add_tree_snow_caps.py audit: fir_tree_01_a/b, island_tree_01, island_tree_02 use M_AlpenFoliageMasked!
    mat, path = get_or_load_material("M_AlpenFoliageMasked")
    log_existing_custom_nodes(mat, "M_AlpenFoliageMasked")
    mat_lib.delete_all_material_expressions(mat)

    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True)
    mat.set_editor_property("opacity_mask_clip_value", 0.24)
    for p in ("used_with_instanced_static_meshes", "used_with_nanite"):
        try:
            mat.set_editor_property(p, True)
        except Exception:
            pass

    fallback_diff = unreal.load_asset("/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/Textures/grass_medium_01_diff-grass_medium_01_alpha")
    fallback_nor = unreal.load_asset("/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/Textures/grass_medium_01_nor_gl")
    fallback_alp = unreal.load_asset("/Game/AlpenRide/Materials/AlphaMasks/grass_medium_01_alpha_1k")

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
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -720, 220)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -720, 340)

    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 460)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")

    wind_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 580)
    wind_p.set_editor_property("collection", mpc)
    wind_p.set_editor_property("parameter_name", "WindCloudParams")

    seas_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 700)
    seas_p.set_editor_property("collection", mpc)
    seas_p.set_editor_property("parameter_name", "SeasonParams")

    # Output: RGB = final color, A = snowMask (drives SSS attenuation & snow roughness!)
    col_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -300, -260)
    col_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    col_hlsl.set_editor_property("description", "AlpineFoliageMaskedSnowV5")
    col_hlsl.set_editor_property("inputs", make_custom_inputs(["BaseTex", "Tint", "R", "WP", "OP", "WN", "SnowP", "SeasonP"]))
    col_hlsl.set_editor_property("code", """
float3 col = BaseTex.rgb * Tint.rgb;

float macroN = 0.5 + 0.5 * sin(WP.x * 0.00085 + sin(WP.y * 0.00062) * 1.8) * cos(WP.y * 0.00073);
float3 lushTint = float3(0.84, 1.06, 0.72);
float3 warmMeadow = float3(1.02, 1.00, 0.72);
float3 deepAlpine = float3(0.76, 0.92, 0.68);
float3 instVar = (R < 0.5) ? lerp(deepAlpine, lushTint, R * 2.0) : lerp(lushTint, warmMeadow, (R - 0.5) * 2.0);
col *= lerp(instVar, warmMeadow, macroN * 0.24);

float autumn = saturate(SeasonP.y) * smoothstep(0.28, 0.75, R);
col = lerp(col, col * float3(1.38, 0.96, 0.36), autumn * 0.65);

float relH = saturate((WP.z - OP.z) / 38.0);
float rootAO = lerp(0.50, 1.10, pow(relH, 0.65));
col *= rootAO;

// Clumped winter snow cap across fir twigs, broadleaf canopies & alpine grass!
float aboveSnow = smoothstep(-2000.0, 9000.0, WP.z - SnowP.x);
float winterAmt = aboveSnow * saturate(SnowP.y);
float nSnow = 0.5 + 0.5 * sin(WP.x * 0.011 + sin(WP.y * 0.013) * 1.6) * cos(WP.z * 0.017 + R * 6.283);
float upFace = smoothstep(-0.22, 0.52, WN.z);
float clump = smoothstep(0.16, 0.76, nSnow * 0.62 + upFace * 0.80);
float snowMask = winterAmt * clump * 0.92;
float3 snowCol = float3(0.86, 0.91, 0.98);
col = lerp(col, snowCol, snowMask);
return float4(col, snowMask);
""")
    must_connect_expr(albedo, "", col_hlsl, "BaseTex")
    must_connect_expr(tint, "", col_hlsl, "Tint")
    must_connect_expr(per_rand, "", col_hlsl, "R")
    must_connect_expr(wpos, "", col_hlsl, "WP")
    must_connect_expr(opos, "", col_hlsl, "OP")
    must_connect_expr(wnor, "", col_hlsl, "WN")
    must_connect_expr(snow_p, "", col_hlsl, "SnowP")
    must_connect_expr(seas_p, "", col_hlsl, "SeasonP")

    col_rgb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 0, -300)
    col_rgb.set_editor_property("r", True); col_rgb.set_editor_property("g", True)
    col_rgb.set_editor_property("b", True); col_rgb.set_editor_property("a", False)
    must_connect_expr(col_hlsl, "", col_rgb, "")
    must_connect_prop(col_rgb, "", unreal.MaterialProperty.MP_BASE_COLOR)

    sm_a = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 0, -140)
    sm_a.set_editor_property("r", False); sm_a.set_editor_property("g", False)
    sm_a.set_editor_property("b", False); sm_a.set_editor_property("a", True)
    must_connect_expr(col_hlsl, "", sm_a, "")

    sss_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 200, -180)
    sss_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    sss_hlsl.set_editor_property("inputs", make_custom_inputs(["C", "SM"]))
    sss_hlsl.set_editor_property("code", "return C * float3(0.55, 0.62, 0.28) * (1.0 - SM * 0.72);")
    must_connect_expr(col_rgb, "", sss_hlsl, "C")
    must_connect_expr(sm_a, "", sss_hlsl, "SM")
    must_connect_prop(sss_hlsl, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)

    rgh_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 200, -20)
    rgh_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
    rgh_hlsl.set_editor_property("inputs", make_custom_inputs(["SM"]))
    rgh_hlsl.set_editor_property("code", "return lerp(0.54, 0.44, SM);")
    must_connect_expr(sm_a, "", rgh_hlsl, "SM")
    must_connect_prop(rgh_hlsl, "", unreal.MaterialProperty.MP_ROUGHNESS)

    alpha_samp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -300, 80)
    alpha_samp.set_editor_property("parameter_name", "AlphaMaskTex")
    alpha_samp.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_MASKS
    if fallback_alp:
        alpha_samp.texture = fallback_alp
    must_connect_prop(alpha_samp, "R", unreal.MaterialProperty.MP_OPACITY_MASK)

    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -300, 260)
    nor.set_editor_property("parameter_name", "NormalTex")
    nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fallback_nor:
        nor.texture = fallback_nor
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)

    wpo_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -300, 480)
    wpo_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    wpo_hlsl.set_editor_property("description", "AlpineWindSwayWPO")
    wpo_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "OP", "T", "R", "WindP"]))
    wpo_hlsl.set_editor_property("code", """
float windSpd = clamp(WindP.x, 0.8, 18.0);
float windDir = WindP.y;
float2 dir2 = float2(sin(windDir), -cos(windDir));
float relH = saturate((WP.z - OP.z) / 45.0);
float bend = relH * relH;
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
    unreal.log(f"[AlpenFix] Upgraded M_AlpenFoliageMasked with clumped winter snow caps: {path}")


def main():
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather!")
    terr = unreal.load_asset(f"{DEST_MAT}/M_SwissTerrainDetail")
    if terr:
        log_existing_custom_nodes(terr, "M_SwissTerrainDetail")
    upgrade_alpine_water(mpc)
    upgrade_road_verges(mpc)
    upgrade_foliage_masked_snow(mpc)
    unreal.log("[AlpenFix] === ALL SHADER FIXES APPLIED & SAVED! ===")


if __name__ == "__main__":
    main()
