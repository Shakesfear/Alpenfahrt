"""
Upgrades Swiss Alpine winter snow realism across every visible surface while preserving summer rendering:
  1. M_SwissTerrainDetail (surgical in-place edit — keeps Overlay0/Overlay1 Cesium bindings intact!):
     - Wind-sculpted sastrugi ripple normals + powdery crust micro-grain (ONLY when snowMask > 0)
     - Drift thickness / Rayleigh icy-blue hollow shading vs bright ivory sunlit crests
     - Tree-well breakup beneath forest canopies & sharp granite cliff shedding
     - Dual-scale view-dependent diamond-dust crystal glints
  2. M_SwissAsphalt & M_SwissCobblestone:
     - Organic uneven plowed snowbank tongues encroaching along outer margins
     - Dirty wet road-salt / grit plow-slush transition zone
     - Crisp dark damp tire tracks cutting through lightly frosted/powder-dusted center crown
     - Plowed snow-berm normal relief + crystal sparkle glints
  3. M_SwissGrass & M_SwissAlpineShoulder & M_SwissUrbanCurb:
     - Sculpted wind-drifted snowbanks with sastrugi normal ripples & view-dependent glints
     - Plowed salt/grit spray along inner 0..26% road lip
     - Dry winter grass stalks peeking sparsely through thin wind-scoured patches (rural verge)
  4. All 5 tree/foliage master materials (RGBA, Masked, BlackKey, Opaque, BarkOpaque):
     - Thicker top-weighted pillowy bough cushions + deep dark wet winter bark/evergreen contrast
     - Icy Rayleigh sky-blue subsurface glow on snow caps (zero muddy green SSS bleed!)
     - View-dependent crystal glints + crisp micro-roughness variation
     - Also configures MI_OrchardTrunk & MI_OrchardBranches on M_AlpenBarkOpaque for tree_small_02
  5. M_AlpineSnowflake:
     - Delicate irregular crystalline flake profile with soft feathery powder halo & per-instance luminance
"""
import unreal

mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

DEST_MAT = "/Game/AlpenRide/Materials"
DEST_FI = "/Game/AlpenRide/Materials/FoliageInstances"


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


# Shared realistic powdery snow-cushion HLSL for tree/foliage canopies (expects WP, CP, WN, R, SnowP)
TREE_SNOW_HLSL = """
float aboveSnow = smoothstep(-2000.0, 8200.0, WP.z - SnowP.x);
float winterAmt = aboveSnow * saturate(SnowP.y);
// Two-octave 3D organic pillow clusters (~2.4m macro bough pillows + ~0.75m tuft clumps)
float nMacro = 0.5 + 0.5 * sin(WP.x * 0.0085 + sin(WP.y * 0.0092) * 1.8) * cos(WP.z * 0.011 + R * 6.283);
float nFine  = 0.5 + 0.5 * sin(WP.x * 0.029 - WP.y * 0.023 + sin(WP.z * 0.031) * 1.4);
float clumpN = nMacro * 0.65 + nFine * 0.35;
// Sharper top-weighted snow cushions: heavy white caps on upper boughs, deep dark undersides for 3D depth!
float upFace = smoothstep(-0.04, 0.50, WN.z);
float snowCap = smoothstep(0.28, 0.72, clumpN * 0.54 + upFace * 0.88);
float snowMask = winterAmt * snowCap * 0.96;

// Darken exposed wet bark/needles slightly in winter so bright snowy pillows pop with real photographic contrast!
col *= lerp(1.0, 0.62, winterAmt * (1.0 - snowMask) * 0.82);

// Fresh ivory-white sunlit crest vs crisp Rayleigh icy-blue shaded cushion edge
float3 viewDir = normalize(CP - WP);
float3 sCell = floor(WP / 7.5);
float sH = frac(sin(dot(sCell, float3(127.1, 311.7, 74.7))) * 43758.5453);
float vSpark = frac(sin(dot(sCell + floor(viewDir * 14.0), float3(269.5, 183.3, 419.2))) * 43758.5453);
float glint = step(0.955, sH) * step(0.72, vSpark) * saturate((55.0 - length(CP - WP) * 0.01) / 40.0);
float3 snowCol = lerp(float3(0.74, 0.84, 0.97), float3(0.95, 0.97, 1.0), smoothstep(0.15, 0.85, upFace * 0.7 + clumpN * 0.3));
snowCol += float3(0.55, 0.62, 0.72) * glint;
"""

# Shared analytic 2-octave wind-sculpted sastrugi ripple normal helper (expects float2 wpM)
SASTRUGI_NORMAL_HLSL = """
float2 qS1 = float2(wpM.x * 0.88 - wpM.y * 0.47, wpM.x * 0.47 + wpM.y * 0.88) * float2(0.16, 0.48);
float2 iq1 = floor(qS1); float2 fq1 = frac(qS1);
float2 u1 = fq1 * fq1 * (3.0 - 2.0 * fq1); float2 du1 = 6.0 * fq1 * (1.0 - fq1);
float a1 = frac(sin(dot(iq1, float2(127.1, 311.7))) * 43758.5453);
float b1 = frac(sin(dot(iq1 + float2(1,0), float2(127.1, 311.7))) * 43758.5453);
float c1 = frac(sin(dot(iq1 + float2(0,1), float2(127.1, 311.7))) * 43758.5453);
float d1 = frac(sin(dot(iq1 + float2(1,1), float2(127.1, 311.7))) * 43758.5453);
float k1 = a1 - b1 - c1 + d1;
float sDrift = lerp(lerp(a1, b1, u1.x), lerp(c1, d1, u1.x), u1.y);
float2 dg1 = du1 * float2((b1 - a1) + k1 * u1.y, (c1 - a1) + k1 * u1.x) * float2(0.16, 0.48);
float2 gS1 = float2(dg1.x * 0.88 + dg1.y * 0.47, -dg1.x * 0.47 + dg1.y * 0.88);

float2 qS2 = float2(wpM.x * 0.56 + wpM.y * 0.83, -wpM.x * 0.83 + wpM.y * 0.56) * float2(0.75, 1.55) + float2(19.3, 7.7);
float2 iq2 = floor(qS2); float2 fq2 = frac(qS2);
float2 u2 = fq2 * fq2 * (3.0 - 2.0 * fq2); float2 du2 = 6.0 * fq2 * (1.0 - fq2);
float a2 = frac(sin(dot(iq2, float2(269.5, 183.3))) * 43758.5453);
float b2 = frac(sin(dot(iq2 + float2(1,0), float2(269.5, 183.3))) * 43758.5453);
float c2 = frac(sin(dot(iq2 + float2(0,1), float2(269.5, 183.3))) * 43758.5453);
float d2 = frac(sin(dot(iq2 + float2(1,1), float2(269.5, 183.3))) * 43758.5453);
float k2 = a2 - b2 - c2 + d2;
float2 dg2 = du2 * float2((b2 - a2) + k2 * u2.y, (c2 - a2) + k2 * u2.x) * float2(0.75, 1.55);
float2 gS2 = float2(dg2.x * 0.56 - dg2.y * 0.83, dg2.x * 0.83 + dg2.y * 0.56);

// Fine wind-packed powder crust grain (~40cm)
float2 qS3 = wpM * 2.85 + float2(4.1, 11.9);
float2 iq3 = floor(qS3); float2 fq3 = frac(qS3);
float2 u3 = fq3 * fq3 * (3.0 - 2.0 * fq3); float2 du3 = 6.0 * fq3 * (1.0 - fq3);
float a3 = frac(sin(dot(iq3, float2(419.2, 371.9))) * 43758.5453);
float b3 = frac(sin(dot(iq3 + float2(1,0), float2(419.2, 371.9))) * 43758.5453);
float c3 = frac(sin(dot(iq3 + float2(0,1), float2(419.2, 371.9))) * 43758.5453);
float d3 = frac(sin(dot(iq3 + float2(1,1), float2(419.2, 371.9))) * 43758.5453);
float k3 = a3 - b3 - c3 + d3;
float2 gS3 = du3 * float2((b3 - a3) + k3 * u3.y, (c3 - a3) + k3 * u3.x) * 2.85;
"""


# Shared analytic 2-octave value-noise FBM scalar helper (returns 0..1, ZERO periodic polka-dots!)
VALUE_FBM_HLSL = """
float2 _fq1 = wpM * 0.14;
float2 _iq1 = floor(_fq1); float2 _fr1 = frac(_fq1); float2 _u1 = _fr1 * _fr1 * (3.0 - 2.0 * _fr1);
float _n1 = lerp(
    lerp(frac(sin(dot(_iq1, float2(127.1, 311.7))) * 43758.5453), frac(sin(dot(_iq1 + float2(1,0), float2(127.1, 311.7))) * 43758.5453), _u1.x),
    lerp(frac(sin(dot(_iq1 + float2(0,1), float2(127.1, 311.7))) * 43758.5453), frac(sin(dot(_iq1 + float2(1,1), float2(127.1, 311.7))) * 43758.5453), _u1.x),
    _u1.y);
float2 _fq2 = float2(wpM.x * 0.72 - wpM.y * 0.69, wpM.x * 0.69 + wpM.y * 0.72) * 0.43 + float2(17.3, 9.1);
float2 _iq2 = floor(_fq2); float2 _fr2 = frac(_fq2); float2 _u2 = _fr2 * _fr2 * (3.0 - 2.0 * _fr2);
float _n2 = lerp(
    lerp(frac(sin(dot(_iq2, float2(269.5, 183.3))) * 43758.5453), frac(sin(dot(_iq2 + float2(1,0), float2(269.5, 183.3))) * 43758.5453), _u2.x),
    lerp(frac(sin(dot(_iq2 + float2(0,1), float2(269.5, 183.3))) * 43758.5453), frac(sin(dot(_iq2 + float2(1,1), float2(269.5, 183.3))) * 43758.5453), _u2.x),
    _u2.y);
float2 _fq3 = float2(wpM.x * 0.34 + wpM.y * 0.94, -wpM.x * 0.94 + wpM.y * 0.34) * 1.65 + float2(41.7, 23.5);
float2 _iq3 = floor(_fq3); float2 _fr3 = frac(_fq3); float2 _u3 = _fr3 * _fr3 * (3.0 - 2.0 * _fr3);
float _n3 = lerp(
    lerp(frac(sin(dot(_iq3, float2(419.2, 371.9))) * 43758.5453), frac(sin(dot(_iq3 + float2(1,0), float2(419.2, 371.9))) * 43758.5453), _u3.x),
    lerp(frac(sin(dot(_iq3 + float2(0,1), float2(419.2, 371.9))) * 43758.5453), frac(sin(dot(_iq3 + float2(1,1), float2(419.2, 371.9))) * 43758.5453), _u3.x),
    _u3.y);
float fbmLow = _n1 * 0.65 + _n2 * 0.35;
float fbmFine = _n2 * 0.50 + _n3 * 0.50;
"""


def rebuild_terrain_with_snow(mpc):
    # Clean full graph rebuild matching upgrade_photo_realism_v4.py Overlay0/Overlay1 bindings 100%,
    # avoiding broken CustomInput pin disconnects when modifying Custom nodes in-place!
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

    snow_param = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -560, -560)
    snow_param.set_editor_property("collection", mpc)
    snow_param.set_editor_property("parameter_name", "SnowParams")

    albedo_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -180)
    albedo_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    albedo_hlsl.set_editor_property("description", "SwissStructurePreservingTerrainV5Snow")
    albedo_hlsl.set_editor_property("inputs", make_custom_inputs([
        "WP", "CP", "WN", "OrthoCol", "LandcoverCol", "RockCol", "GrassCol", "SoilCol", "MacroCol", "SnowParams"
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

// 5. Photorealistic Swiss Alpine Winter Snow (hash-FBM drifts, tree wells, icy blue hollows & diamond-dust glints!)
float snowLineZ = SnowParams.x;
float snowAmount = saturate(SnowParams.y);
float wetness = saturate(SnowParams.z);
float altSnow = smoothstep(-2500.0, 9500.0, (WP.z - snowLineZ) + nMacro * 5500.0);
if (altSnow * snowAmount > 0.005)
{{
    float2 wpM = WP.xy * 0.01;
{VALUE_FBM_HLSL}
    float driftNoise = fbmLow * 0.68 + fbmFine * 0.32;
    float slopeSnow = smoothstep(0.45, 0.11, slope + (driftNoise - 0.5) * 0.12 + nMacro * 0.05);
    float treeWell = lerp(1.0, 0.58 + fbmFine * 0.34, forestMask * 0.76);
    float windScour = smoothstep(0.06, 0.28, driftNoise + (1.0 - slope) * 0.26);
    float snowMask = saturate(altSnow * slopeSnow * snowAmount * lerp(0.76, 1.0, windScour) * lerp(1.0, treeWell, 0.85));

    float3 V = normalize(CP - WP);
    float rimSheen = pow(1.0 - saturate(dot(WN, V)), 3.2) * 0.10;
    float depthAO = smoothstep(0.18, 0.84, driftNoise);
    float3 snowCol = lerp(float3(0.74, 0.84, 0.96), float3(0.95, 0.97, 1.00), depthAO) + float3(0.05, 0.07, 0.10) * rimSheen;

    float3 cNear = floor(WP / 6.0);
    float hNear = frac(sin(dot(cNear, float3(127.1, 311.7, 74.7))) * 43758.5453);
    float vNear = frac(sin(dot(cNear + floor(V * 18.0), float3(269.5, 183.3, 419.2))) * 43758.5453);
    float glintNear = step(0.945, hNear) * step(0.72, vNear) * saturate((48.0 - distM) / 36.0) * 0.95;

    float3 cMid = floor(WP / 16.0);
    float hMid = frac(sin(dot(cMid, float3(91.7, 241.3, 157.9))) * 43758.5453);
    float vMid = frac(sin(dot(cMid + floor(V * 12.0), float3(313.1, 149.7, 211.3))) * 43758.5453);
    float glintMid = step(0.960, hMid) * step(0.78, vMid) * saturate((130.0 - distM) / 95.0) * 0.55;
    float glint = saturate(glintNear + glintMid);

    snowCol += float3(0.70, 0.78, 0.92) * glint;
    finalCol = lerp(finalCol, snowCol, snowMask);
    float snowRough = lerp(0.66, 0.46, depthAO * 0.55 + slope * 0.45);
    snowRough = lerp(snowRough, 0.06, glint);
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

    col_rgb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 160, -240)
    col_rgb.set_editor_property("r", True); col_rgb.set_editor_property("g", True)
    col_rgb.set_editor_property("b", True); col_rgb.set_editor_property("a", False)
    must_connect_expr(albedo_hlsl, "", col_rgb, "")
    must_connect_prop(col_rgb, "", unreal.MaterialProperty.MP_BASE_COLOR)

    rough_a = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 160, -60)
    rough_a.set_editor_property("r", False); rough_a.set_editor_property("g", False)
    rough_a.set_editor_property("b", False); rough_a.set_editor_property("a", True)
    must_connect_expr(albedo_hlsl, "", rough_a, "")
    must_connect_prop(rough_a, "", unreal.MaterialProperty.MP_ROUGHNESS)

    nor_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 560)
    nor_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    nor_hlsl.set_editor_property("inputs", make_custom_inputs([
        "WP", "CP", "WN", "RockNor", "GrassNor", "SoilNor", "MacroNor", "SnowParams"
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

float altSnow = smoothstep(-2500.0, 9500.0, WP.z - SnowParams.x);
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
    must_connect_prop(nor_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenSnow] Cleanly rebuilt terrain snow (Overlay0/1 + sastrugi normals + tree wells + blue hollows + glints): {path}")


def upgrade_winter_road_material(name, tex_dir, base_uv_mul, is_cobble, mpc):
    path = f"{DEST_MAT}/{name}"
    mat = unreal.load_asset(path)
    if not mat:
        raise RuntimeError(f"Missing {path}")
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    t_diff = unreal.load_asset(f"{tex_dir}/T_Diff")
    t_nor = unreal.load_asset(f"{tex_dir}/T_Normal")
    t_rough = unreal.load_asset(f"{tex_dir}/T_Roughness")

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -920, -180)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -920, 120)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -920, 260)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -920, 380)

    uv_scale = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -700, -180)
    uv_scale.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    uv_scale.set_editor_property("inputs", make_custom_inputs(["WP", "UV"]))
    uv_scale.set_editor_property("code", f"return UV * {base_uv_mul:.3f};" if is_cobble else "return WP.xy / 190.0;")
    must_connect_expr(wpos, "", uv_scale, "WP")
    must_connect_expr(tc, "", uv_scale, "UV")

    s_d = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, -320)
    s_d.texture = t_diff; must_connect_expr(uv_scale, "", s_d, "UVs")
    s_r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, -80)
    s_r.texture = t_rough; s_r.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR; must_connect_expr(uv_scale, "", s_r, "UVs")
    s_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -480, 160)
    s_n.texture = t_nor; s_n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL; must_connect_expr(uv_scale, "", s_n, "UVs")

    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 500)
    snow_p.set_editor_property("collection", mpc); snow_p.set_editor_property("parameter_name", "SnowParams")

    cobble_flag = "1.0" if is_cobble else "0.0"
    road_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -140)
    road_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    road_hlsl.set_editor_property("description", "SwissPlowedWinterRoadV2")
    road_hlsl.set_editor_property("inputs", make_custom_inputs(["Diff", "Rough", "UV", "WP", "CP", "SnowP"]))
    road_hlsl.set_editor_property("code", f"""
float3 col = Diff.rgb;
float rough = clamp(Rough.r, 0.35, 0.94);
float isCobble = {cobble_flag};

float laneDistL = abs(UV.x - 0.30);
float laneDistR = abs(UV.x - 0.70);
float rutMask = saturate(1.0 - min(laneDistL, laneDistR) * 7.2);
float wearTrack = (1.0 - isCobble) * rutMask;
float gutterMask = saturate(max(smoothstep(0.14, 0.02, UV.x), smoothstep(0.86, 0.98, UV.x)));
col *= lerp(1.0, 0.88, wearTrack);
rough = lerp(rough, rough * 0.84, wearTrack);

float stoneLuma = dot(Diff.rgb, float3(0.299, 0.587, 0.114));
col *= lerp(1.0, lerp(0.58, 1.04, saturate(stoneLuma * 1.9)), isCobble);
col = lerp(col, col * float3(0.92, 0.90, 0.84), gutterMask * 0.45);

float wetness = saturate(SnowP.z);
float puddleN = 0.5 + 0.5 * sin(WP.x * 0.0045 + sin(WP.y * 0.0052) * 2.1) * cos(WP.y * 0.0038 - WP.x * 0.0029);
float puddleMask = smoothstep(0.58, 0.80, puddleN + rutMask * 0.22 + gutterMask * 0.18) * wetness;
col *= lerp(1.0, 0.50, wetness * 0.76);
rough = lerp(rough, 0.24, wetness * 0.85);
rough = lerp(rough, 0.04, puddleMask);

// Realistic Swiss plowed winter pass road: organic FBM snow edge tongues + dirty plow slush + dark damp wheel tracks!
float aboveSnow = smoothstep(-1500.0, 8800.0, WP.z - SnowP.x) * saturate(SnowP.y);
if (aboveSnow > 0.005)
{{
    float distM = length(CP - WP) * 0.01;
    float2 wpM = WP.xy * 0.01;
{VALUE_FBM_HLSL}
    float edgeDist = min(UV.x, 1.0 - UV.x);
    float driftW  = 0.06 + fbmLow * 0.09 + (fbmFine - 0.5) * 0.03;

    // 1. Darken asphalt slightly (damp winter road salt moisture, keep crisp aggregate!)
    col *= lerp(1.0, 0.72, aboveSnow * 0.65);
    rough = lerp(rough, lerp(0.24, 0.42, fbmFine), aboveSnow * rutMask * 0.72);

    // 2. Dirty wet plow slush / grit fringe right inside clean white edge snowbank
    float slushOuter = smoothstep(driftW + 0.065, driftW - 0.008, edgeDist);
    float cleanSnow  = smoothstep(driftW * 0.66 + (fbmFine - 0.5) * 0.04, 0.012, edgeDist) * aboveSnow;
    float slushMask  = saturate(slushOuter * (1.0 - cleanSnow)) * aboveSnow;
    float3 slushCol  = lerp(float3(0.23, 0.22, 0.21), float3(0.45, 0.47, 0.50), fbmFine * 0.75);
    col = lerp(col, slushCol, slushMask * 0.78);
    rough = lerp(rough, lerp(0.26, 0.74, fbmFine), slushMask);

    // 3. Subtle organic wind-blown frost wisp down center crown (NEVER polka-dots!)
    float crownZone = smoothstep(0.18, 0.02, abs(UV.x - 0.5)) * smoothstep(0.08, 0.20, edgeDist);
    float frostWisp = smoothstep(0.42, 0.88, fbmLow * 0.55 + fbmFine * 0.45);
    float frostMask = crownZone * frostWisp * aboveSnow * 0.22;
    col = lerp(col, float3(0.80, 0.86, 0.94), frostMask);
    rough = lerp(rough, 0.58, frostMask);

    // 4. Clean sparkling white plowed snowbank edge
    float3 V = normalize(CP - WP);
    float3 sCell = floor(WP / 6.0);
    float sH = frac(sin(dot(sCell, float3(127.1, 311.7, 74.7))) * 43758.5453);
    float vH = frac(sin(dot(sCell + floor(V * 16.0), float3(269.5, 183.3, 419.2))) * 43758.5453);
    float glint = step(0.95, sH) * step(0.74, vH) * saturate((42.0 - distM) / 30.0);
    float3 bankSnow = lerp(float3(0.76, 0.85, 0.97), float3(0.95, 0.97, 1.0), fbmFine * 0.65 + 0.35) + float3(0.65, 0.72, 0.85) * glint;
    col = lerp(col, bankSnow, cleanSnow);
    rough = lerp(rough, lerp(0.60, 0.06, glint), cleanSnow);
}}

return float4(col, rough);
""")
    must_connect_expr(s_d, "", road_hlsl, "Diff")
    must_connect_expr(s_r, "", road_hlsl, "Rough")
    must_connect_expr(tc, "", road_hlsl, "UV")
    must_connect_expr(wpos, "", road_hlsl, "WP")
    must_connect_expr(cpos, "", road_hlsl, "CP")
    must_connect_expr(snow_p, "", road_hlsl, "SnowP")

    out_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -220)
    out_c.set_editor_property("r", True); out_c.set_editor_property("g", True)
    out_c.set_editor_property("b", True); out_c.set_editor_property("a", False)
    must_connect_expr(road_hlsl, "", out_c, ""); must_connect_prop(out_c, "", unreal.MaterialProperty.MP_BASE_COLOR)

    out_r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -60)
    out_r.set_editor_property("r", False); out_r.set_editor_property("g", False)
    out_r.set_editor_property("b", False); out_r.set_editor_property("a", True)
    must_connect_expr(road_hlsl, "", out_r, ""); must_connect_prop(out_r, "", unreal.MaterialProperty.MP_ROUGHNESS)

    n_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 220)
    n_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    n_hlsl.set_editor_property("description", "PuddleAndSnowBankNormalV2")
    n_hlsl.set_editor_property("inputs", make_custom_inputs(["N", "UV", "WP", "T", "SnowP"]))
    n_hlsl.set_editor_property("code", f"""
float wetness = saturate(SnowP.z);
float rutMask = saturate(1.0 - min(abs(UV.x - 0.30), abs(UV.x - 0.70)) * 7.2);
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
float3 outN = normalize(lerp(N, puddleTarget, puddleMask * 0.92));

float aboveSnow = smoothstep(-1500.0, 8800.0, WP.z - SnowP.x) * saturate(SnowP.y);
if (aboveSnow > 0.01)
{{
    float edgeDist = min(UV.x, 1.0 - UV.x);
    float2 wpM = WP.xy * 0.01;
{VALUE_FBM_HLSL}
    float driftW = 0.06 + fbmLow * 0.09 + (fbmFine - 0.5) * 0.03;
    float bMask = smoothstep(driftW * 0.78, 0.012, edgeDist) * aboveSnow;
    float nx = (fbmFine - 0.5) * 0.28 + (UV.x < 0.5 ? 0.20 : -0.20);
    float ny = (fbmLow - 0.5) * 0.22;
    outN = normalize(lerp(outN, normalize(float3(nx, ny, 1.0)), bMask * 0.70));
}}
return outN;
""")
    must_connect_expr(s_n, "", n_hlsl, "N")
    must_connect_expr(tc, "", n_hlsl, "UV")
    must_connect_expr(wpos, "", n_hlsl, "WP")
    must_connect_expr(time_n, "", n_hlsl, "T")
    must_connect_expr(snow_p, "", n_hlsl, "SnowP")
    must_connect_prop(n_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenSnow] Upgraded plowed winter road shader: {path}")


def upgrade_verge_snowbanks(mpc):
    leafy_d = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    leafy_n = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")
    gravel_d = unreal.load_asset("/Game/AlpenRide/Textures/gravel_road/T_Diff")
    gravel_n = unreal.load_asset("/Game/AlpenRide/Textures/gravel_road/T_Normal")
    stucco_d = unreal.load_asset("/Game/AlpenRide/Textures/white_stucco/T_Diff")
    stucco_n = unreal.load_asset("/Game/AlpenRide/Textures/white_stucco/T_Normal")
    stone_d = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Diff")
    stone_n = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Normal")

    def build_verge(name, tex_a, tex_b, nor_a, summer_code, desc, dry_stalks=False):
        path = f"{DEST_MAT}/{name}"
        mat = unreal.load_asset(path)
        if not mat:
            raise RuntimeError(f"Missing {path}")
        mat_lib.delete_all_material_expressions(mat)
        mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
        mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

        tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -920, -160)
        wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -920, 40)
        cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -920, 160)
        snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -920, 280)
        snow_p.set_editor_property("collection", mpc); snow_p.set_editor_property("parameter_name", "SnowParams")

        uv_ws = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -680, 0)
        uv_ws.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
        uv_ws.set_editor_property("inputs", make_custom_inputs(["WP"]))
        uv_ws.set_editor_property("code", "float2 r = float2(WP.x * 0.9455 - WP.y * 0.3256, WP.x * 0.3256 + WP.y * 0.9455); return r / 190.0;")
        must_connect_expr(wpos, "", uv_ws, "WP")

        sa = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -440, -260)
        sa.texture = tex_a; must_connect_expr(uv_ws, "", sa, "UVs")
        sb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -440, -40)
        sb.texture = tex_b; must_connect_expr(uv_ws, "", sb, "UVs")
        sn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -440, 180)
        sn.texture = nor_a; sn.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL; must_connect_expr(uv_ws, "", sn, "UVs")

        stalk_hlsl = """
float stalkN = frac(sin(dot(floor(wpM * 6.5), float2(91.7, 241.3))) * 43758.5453);
float stalk = step(0.84, stalkN) * smoothstep(0.08, 0.45, UV.x) * (1.0 - sDrift * 0.65);
bankCol = lerp(bankCol, float3(0.28, 0.23, 0.16), stalk * 0.55);
""" if dry_stalks else ""

        hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -120, -140)
        hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
        hlsl.set_editor_property("description", desc)
        hlsl.set_editor_property("inputs", make_custom_inputs(["TexA", "TexB", "UV", "WP", "CP", "SnowP"]))
        hlsl.set_editor_property("code", f"""
{summer_code}
float aboveSnow = smoothstep(-2000.0, 8800.0, WP.z - SnowP.x) * saturate(SnowP.y);
if (aboveSnow > 0.005)
{{
    float distM = length(CP - WP) * 0.01;
    float2 wpM = WP.xy * 0.01;
{VALUE_FBM_HLSL}
    float sDrift = fbmLow;
    float sGrain = fbmFine;
    float gritEdge = smoothstep(0.26 + (sDrift - 0.5) * 0.14, 0.02, UV.x);

    float3 V = normalize(CP - WP);
    float3 sCell = floor(WP / 6.0);
    float sH = frac(sin(dot(sCell, float3(127.1, 311.7, 74.7))) * 43758.5453);
    float vH = frac(sin(dot(sCell + floor(V * 16.0), float3(269.5, 183.3, 419.2))) * 43758.5453);
    float glint = step(0.94, sH) * step(0.72, vH) * saturate((46.0 - distM) / 34.0);

    float3 bankCol = lerp(float3(0.73, 0.83, 0.96), float3(0.95, 0.97, 1.00), sDrift * 0.72 + sGrain * 0.28);
    // Dirty plowed road-salt & gravel spray along inner edge of snowbank
    float3 gritCol = lerp(float3(0.28, 0.27, 0.25), float3(0.45, 0.46, 0.47), sGrain * 0.7);
    bankCol = lerp(bankCol, gritCol, gritEdge * 0.72);
{stalk_hlsl}
    bankCol += float3(0.68, 0.76, 0.90) * glint * (1.0 - gritEdge * 0.75);
    col = lerp(col, bankCol, aboveSnow * 0.95);
    float bankR = lerp(lerp(0.64, 0.44, sDrift * 0.5), 0.06, glint);
    r = lerp(r, lerp(bankR, 0.78, gritEdge * 0.6), aboveSnow);
}}
return float4(col, r);
""")
        must_connect_expr(sa, "", hlsl, "TexA")
        must_connect_expr(sb, "", hlsl, "TexB")
        must_connect_expr(tc, "", hlsl, "UV")
        must_connect_expr(wpos, "", hlsl, "WP")
        must_connect_expr(cpos, "", hlsl, "CP")
        must_connect_expr(snow_p, "", hlsl, "SnowP")

        mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 180, -200)
        mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
        must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_BASE_COLOR)
        mr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 180, -40)
        mr.set_editor_property("r", False); mr.set_editor_property("g", False); mr.set_editor_property("b", False); mr.set_editor_property("a", True)
        must_connect_expr(hlsl, "", mr, ""); must_connect_prop(mr, "", unreal.MaterialProperty.MP_ROUGHNESS)
        spec = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 180, 80)
        spec.set_editor_property("r", 0.24); must_connect_prop(spec, "", unreal.MaterialProperty.MP_SPECULAR)

        # Blend sculpted wind-drift snow normal over summer verge normal
        nn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -120, 220)
        nn.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
        nn.set_editor_property("inputs", make_custom_inputs(["N", "WP", "CP", "SnowP"]))
        nn.set_editor_property("code", f"""
float aboveSnow = smoothstep(-2000.0, 8800.0, WP.z - SnowP.x) * saturate(SnowP.y);
if (aboveSnow <= 0.01) return N;
float distM = length(CP - WP) * 0.01;
float2 wpM = WP.xy * 0.01;
{SASTRUGI_NORMAL_HLSL}
float fade = saturate((180.0 - distM) / 140.0);
float2 sg = gS1 * (0.55 * fade) + gS2 * (0.18 * fade) + gS3 * (0.06 * fade);
return normalize(lerp(N, normalize(float3(-sg.x, -sg.y, 1.0)), aboveSnow * 0.85));
""")
        must_connect_expr(sn, "", nn, "N"); must_connect_expr(wpos, "", nn, "WP")
        must_connect_expr(cpos, "", nn, "CP"); must_connect_expr(snow_p, "", nn, "SnowP")
        must_connect_prop(nn, "", unreal.MaterialProperty.MP_NORMAL)

        mat_lib.recompile_material(mat)
        eal.save_asset(path, only_if_is_dirty=False)
        unreal.log(f"[AlpenSnow] Upgraded winter snowbank verge: {path}")

    build_verge(
        "M_SwissGrass", leafy_d, gravel_d or stone_d, leafy_n,
        """
float nEdge = 0.5 + 0.5 * sin(WP.x * 0.009 + WP.y * 0.011) * cos(WP.y * 0.007 - WP.x * 0.006);
float nPatch = 0.5 + 0.5 * sin(WP.x * 0.0011 + sin(WP.y * 0.0009) * 1.6) * cos(WP.y * 0.0010);
float gravelLip = smoothstep(0.24 + nEdge * 0.14, 0.02, UV.x);
float3 rawGrass = pow(max(TexA.rgb, 0.001), 1.15);
float3 meadowCol = rawGrass * lerp(float3(0.21, 0.39, 0.13), float3(0.30, 0.47, 0.17), nPatch);
float3 rawGrav = pow(max(TexB.rgb, 0.001), 1.12);
float lumGrav = dot(rawGrav, float3(0.299, 0.587, 0.114));
float3 gravelCol = lerp(float3(lumGrav, lumGrav, lumGrav), rawGrav, 0.12) * float3(0.36, 0.37, 0.34);
float3 col = lerp(meadowCol, gravelCol, gravelLip * 0.85);
float wet = saturate(SnowP.z);
col *= lerp(1.0, 0.62, wet);
float r = lerp(0.92, 0.42, wet);
""",
        "SwissVergeSnowbankV6",
        dry_stalks=True,
    )

    build_verge(
        "M_SwissAlpineShoulder", gravel_d or stone_d, stone_d, gravel_n or stone_n,
        """
float3 rawG = pow(max(TexA.rgb, 0.001), 1.12);
float lumG = dot(rawG, float3(0.299, 0.587, 0.114));
float3 col = lerp(float3(lumG, lumG, lumG), rawG, 0.08) * float3(0.46, 0.48, 0.50);
float wet = saturate(SnowP.z);
col *= lerp(1.0, 0.62, wet);
float r = lerp(0.92, 0.36, wet);
""",
        "SwissAlpineShoulderSnowbankV6",
        dry_stalks=False,
    )

    if stucco_d and stucco_n:
        build_verge(
            "M_SwissUrbanCurb", stucco_d, stone_d, stucco_n,
            """
float isCurb = smoothstep(0.32, 0.16, UV.x);
float joint = 0.86 + 0.14 * smoothstep(0.02, 0.07, abs(frac(UV.y * 0.5) - 0.5));
float3 col = lerp(TexA.rgb * float3(0.46, 0.47, 0.48), TexA.rgb * float3(0.62, 0.63, 0.62) * joint, isCurb);
float wet = saturate(SnowP.z);
col *= lerp(1.0, 0.58, wet * 0.75);
float r = lerp(0.84, 0.28, wet * 0.8);
""",
            "SwissUrbanCurbSnowbankV6",
            dry_stalks=False,
        )


def upgrade_foliage_and_bark_snow(mpc):
    def add_nodes(mat, x=-680, y=300):
        wp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, x, y)
        cp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, x, y + 100)
        wn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, x, y + 200)
        rnd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionPerInstanceRandom, x, y + 300)
        sp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, x, y + 400)
        sp.set_editor_property("collection", mpc); sp.set_editor_property("parameter_name", "SnowParams")
        return wp, cp, wn, rnd, sp

    # 1. M_AlpenFoliageRGBA
    path = f"{DEST_MAT}/M_AlpenFoliageRGBA"
    mat = unreal.load_asset(path)
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True); mat.set_editor_property("opacity_mask_clip_value", 0.30)
    set_flags(mat, True)
    fb_d = unreal.load_asset("/Game/AlpenRide/Foliage/dandelion_01/dandelion_01_2k/Textures/dandelion_01_diff-dandelion_01_alpha")
    fb_n = unreal.load_asset("/Game/AlpenRide/Foliage/dandelion_01/dandelion_01_2k/Textures/dandelion_01_nor_gl")
    alb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -680, -280)
    alb.set_editor_property("parameter_name", "AlbedoTex")
    if fb_d: alb.texture = fb_d
    tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -680, -480)
    tint.set_editor_property("parameter_name", "TintColor"); tint.set_editor_property("default_value", unreal.LinearColor(1, 1, 1, 1))
    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -680, 80)
    nor.set_editor_property("parameter_name", "NormalTex"); nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fb_n: nor.texture = fb_n
    wp, cp, wn, rnd, sp = add_nodes(mat)
    seas = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -680, 800)
    seas.set_editor_property("collection", mpc); seas.set_editor_property("parameter_name", "SeasonParams")
    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -260, -200)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["Tex", "Tint", "WP", "CP", "WN", "R", "SnowP", "SeasonP"]))
    hlsl.set_editor_property("code", f"""
float3 col = Tex * Tint.rgb * lerp(float3(0.90, 0.96, 0.86), float3(1.08, 1.03, 0.90), R);
float autumn = saturate(SeasonP.y) * smoothstep(0.25, 0.72, R);
col = lerp(col, col * float3(1.42, 0.98, 0.34), autumn * 0.82);
{TREE_SNOW_HLSL}
return float4(lerp(col, snowCol, snowMask), snowMask);
""")
    for s, p, dst in [(alb,"RGB","Tex"),(tint,"","Tint"),(wp,"","WP"),(cp,"","CP"),(wn,"","WN"),(rnd,"","R"),(sp,"","SnowP"),(seas,"","SeasonP")]:
        must_connect_expr(s, p, hlsl, dst)
    rgb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 20, -240)
    rgb.set_editor_property("r", True); rgb.set_editor_property("g", True); rgb.set_editor_property("b", True); rgb.set_editor_property("a", False)
    must_connect_expr(hlsl, "", rgb, ""); must_connect_prop(rgb, "", unreal.MaterialProperty.MP_BASE_COLOR)
    must_connect_prop(alb, "A", unreal.MaterialProperty.MP_OPACITY_MASK)
    sm = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 20, -80)
    sm.set_editor_property("r", False); sm.set_editor_property("g", False); sm.set_editor_property("b", False); sm.set_editor_property("a", True)
    must_connect_expr(hlsl, "", sm, "")
    sss = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 220, -80)
    sss.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    sss.set_editor_property("inputs", make_custom_inputs(["C", "SM"]))
    sss.set_editor_property("code", "return lerp(C * float3(0.55, 0.62, 0.28), float3(0.46, 0.66, 0.96) * 0.82, SM);")
    must_connect_expr(rgb, "", sss, "C"); must_connect_expr(sm, "", sss, "SM"); must_connect_prop(sss, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)
    rgh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 220, 60)
    rgh.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
    rgh.set_editor_property("inputs", make_custom_inputs(["SM"]))
    rgh.set_editor_property("code", "return lerp(0.56, 0.60, SM);")
    must_connect_expr(sm, "", rgh, "SM"); must_connect_prop(rgh, "", unreal.MaterialProperty.MP_ROUGHNESS)
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)
    mat_lib.recompile_material(mat); eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenSnow] Upgraded {path}")

    # 2. M_AlpenFoliageMasked (fir_tree_01, island_tree_01, island_tree_02, grass!)
    path = f"{DEST_MAT}/M_AlpenFoliageMasked"
    mat = unreal.load_asset(path)
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True); mat.set_editor_property("opacity_mask_clip_value", 0.24)
    set_flags(mat, True)
    fg_d = unreal.load_asset("/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/Textures/grass_medium_01_diff-grass_medium_01_alpha")
    fg_n = unreal.load_asset("/Game/AlpenRide/Foliage/grass_medium_01/grass_medium_01_1k/Textures/grass_medium_01_nor_gl")
    fg_a = unreal.load_asset("/Game/AlpenRide/Materials/AlphaMasks/grass_medium_01_alpha_1k")
    alb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -720, -340)
    alb.set_editor_property("parameter_name", "AlbedoTex")
    if fg_d: alb.texture = fg_d
    tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -720, -540)
    tint.set_editor_property("parameter_name", "TintColor"); tint.set_editor_property("default_value", unreal.LinearColor(1, 1, 1, 1))
    opos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionObjectPositionWS, -720, 40)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -720, 140)
    wp, cp, wn, rnd, sp = add_nodes(mat, -720, 240)
    wind_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 740)
    wind_p.set_editor_property("collection", mpc); wind_p.set_editor_property("parameter_name", "WindCloudParams")
    seas = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -720, 840)
    seas.set_editor_property("collection", mpc); seas.set_editor_property("parameter_name", "SeasonParams")
    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -300, -240)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["BaseTex", "Tint", "R", "WP", "CP", "OP", "WN", "SnowP", "SeasonP"]))
    hlsl.set_editor_property("code", f"""
float3 col = BaseTex.rgb * Tint.rgb;
float macroN = 0.5 + 0.5 * sin(WP.x * 0.00085 + sin(WP.y * 0.00062) * 1.8) * cos(WP.y * 0.00073);
float3 instVar = (R < 0.5) ? lerp(float3(0.76, 0.92, 0.68), float3(0.84, 1.06, 0.72), R * 2.0) : lerp(float3(0.84, 1.06, 0.72), float3(1.02, 1.00, 0.72), (R - 0.5) * 2.0);
col *= lerp(instVar, float3(1.02, 1.00, 0.72), macroN * 0.24);
float autumn = saturate(SeasonP.y) * smoothstep(0.28, 0.75, R);
col = lerp(col, col * float3(1.38, 0.96, 0.36), autumn * 0.65);
float relH = saturate((WP.z - OP.z) / 38.0);
col *= lerp(0.50, 1.10, pow(relH, 0.65));
{TREE_SNOW_HLSL}
return float4(lerp(col, snowCol, snowMask), snowMask);
""")
    for s, p, dst in [(alb,"","BaseTex"),(tint,"","Tint"),(rnd,"","R"),(wp,"","WP"),(cp,"","CP"),(opos,"","OP"),(wn,"","WN"),(sp,"","SnowP"),(seas,"","SeasonP")]:
        must_connect_expr(s, p, hlsl, dst)
    rgb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 0, -280)
    rgb.set_editor_property("r", True); rgb.set_editor_property("g", True); rgb.set_editor_property("b", True); rgb.set_editor_property("a", False)
    must_connect_expr(hlsl, "", rgb, ""); must_connect_prop(rgb, "", unreal.MaterialProperty.MP_BASE_COLOR)
    sm = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 0, -120)
    sm.set_editor_property("r", False); sm.set_editor_property("g", False); sm.set_editor_property("b", False); sm.set_editor_property("a", True)
    must_connect_expr(hlsl, "", sm, "")
    sss = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 200, -160)
    sss.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    sss.set_editor_property("inputs", make_custom_inputs(["C", "SM"]))
    sss.set_editor_property("code", "return lerp(C * float3(0.55, 0.62, 0.28), float3(0.46, 0.66, 0.96) * 0.82, SM);")
    must_connect_expr(rgb, "", sss, "C"); must_connect_expr(sm, "", sss, "SM"); must_connect_prop(sss, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)
    rgh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 200, 0)
    rgh.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
    rgh.set_editor_property("inputs", make_custom_inputs(["SM"]))
    rgh.set_editor_property("code", "return lerp(0.54, 0.60, SM);")
    must_connect_expr(sm, "", rgh, "SM"); must_connect_prop(rgh, "", unreal.MaterialProperty.MP_ROUGHNESS)
    alp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -300, 80)
    alp.set_editor_property("parameter_name", "AlphaMaskTex"); alp.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_MASKS
    if fg_a: alp.texture = fg_a
    must_connect_prop(alp, "R", unreal.MaterialProperty.MP_OPACITY_MASK)
    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -300, 260)
    nor.set_editor_property("parameter_name", "NormalTex"); nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fg_n: nor.texture = fg_n
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)
    wpo = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -300, 480)
    wpo.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    wpo.set_editor_property("inputs", make_custom_inputs(["WP", "OP", "T", "R", "WindP"]))
    wpo.set_editor_property("code", """
float windSpd = clamp(WindP.x, 0.8, 18.0);
float2 dir2 = float2(sin(WindP.y), -cos(WindP.y));
float relH = saturate((WP.z - OP.z) / 45.0);
float bend = relH * relH;
float phase = dot(WP.xy * 0.0042, dir2) - T * (1.4 + windSpd * 0.22);
float gust = sin(phase) * 0.65 + sin(phase * 2.13 + R * 6.283) * 0.35;
float ampCm = clamp(1.8 + windSpd * 0.48, 1.8, 7.8) * bend;
return float3(dir2.x * gust * ampCm, dir2.y * gust * ampCm, -abs(gust) * ampCm * 0.18);
""")
    for s, p, dst in [(wp,"","WP"),(opos,"","OP"),(time_n,"","T"),(rnd,"","R"),(wind_p,"","WindP")]:
        must_connect_expr(s, p, wpo, dst)
    must_connect_prop(wpo, "", unreal.MaterialProperty.MP_WORLD_POSITION_OFFSET)
    mat_lib.recompile_material(mat); eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenSnow] Upgraded {path}")

    # 3. M_AlpenFoliageBlackKey
    path = f"{DEST_MAT}/M_AlpenFoliageBlackKey"
    mat = unreal.load_asset(path)
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True); mat.set_editor_property("opacity_mask_clip_value", 0.30)
    set_flags(mat, True)
    fl_d = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    fl_n = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")
    alb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -680, -240)
    alb.set_editor_property("parameter_name", "AlbedoTex")
    if fl_d: alb.texture = fl_d
    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -680, 100)
    nor.set_editor_property("parameter_name", "NormalTex"); nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fl_n: nor.texture = fl_n
    tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -680, -440)
    tint.set_editor_property("parameter_name", "TintColor"); tint.set_editor_property("default_value", unreal.LinearColor(0.75, 0.94, 0.52, 1.0))
    wp, cp, wn, rnd, sp = add_nodes(mat)
    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -260, -200)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["Tex", "Tint", "WP", "CP", "WN", "R", "SnowP"]))
    hlsl.set_editor_property("code", f"""
float maxC = max(Tex.r, max(Tex.g, Tex.b));
float mask = smoothstep(0.025, 0.075, maxC);
float3 col = Tex.rgb * Tint.rgb;
{TREE_SNOW_HLSL}
return float4(lerp(col, snowCol, snowMask), mask);
""")
    for s, p, dst in [(alb,"RGBA","Tex"),(tint,"","Tint"),(wp,"","WP"),(cp,"","CP"),(wn,"","WN"),(rnd,"","R"),(sp,"","SnowP")]:
        must_connect_expr(s, p, hlsl, dst)
    rgb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 40, -240)
    rgb.set_editor_property("r", True); rgb.set_editor_property("g", True); rgb.set_editor_property("b", True); rgb.set_editor_property("a", False)
    must_connect_expr(hlsl, "", rgb, ""); must_connect_prop(rgb, "", unreal.MaterialProperty.MP_BASE_COLOR)
    am = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 40, -100)
    am.set_editor_property("r", False); am.set_editor_property("g", False); am.set_editor_property("b", False); am.set_editor_property("a", True)
    must_connect_expr(hlsl, "", am, ""); must_connect_prop(am, "", unreal.MaterialProperty.MP_OPACITY_MASK)
    sss = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, 40, 40)
    sss.set_editor_property("const_b", 0.36)
    must_connect_expr(rgb, "", sss, "A"); must_connect_prop(sss, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)
    rgh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 40, 160)
    rgh.set_editor_property("r", 0.58); must_connect_prop(rgh, "", unreal.MaterialProperty.MP_ROUGHNESS)
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)
    mat_lib.recompile_material(mat); eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenSnow] Upgraded {path}")

    # 4. M_AlpenFoliageOpaque (pine_tree_01 needles & woody shrubs)
    path = f"{DEST_MAT}/M_AlpenFoliageOpaque"
    mat = unreal.load_asset(path)
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    mat.set_editor_property("two_sided", True); set_flags(mat, True)
    fp_d = unreal.load_asset("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/Textures/pine_tree_01_twig_diff")
    fp_n = unreal.load_asset("/Game/AlpenRide/Foliage/pine_tree_01/pine_tree_01_1k/Textures/pine_tree_01_twig_nor_gl")
    alb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -680, -280)
    alb.set_editor_property("parameter_name", "AlbedoTex")
    if fp_d: alb.texture = fp_d
    tint = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -680, -480)
    tint.set_editor_property("parameter_name", "TintColor"); tint.set_editor_property("default_value", unreal.LinearColor(1, 1, 1, 1))
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -680, 140)
    wp, cp, wn, rnd, sp = add_nodes(mat, -680, 240)
    wind_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -680, 740)
    wind_p.set_editor_property("collection", mpc); wind_p.set_editor_property("parameter_name", "WindCloudParams")
    seas = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -680, 840)
    seas.set_editor_property("collection", mpc); seas.set_editor_property("parameter_name", "SeasonParams")
    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -300, -220)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["BaseTex", "Tint", "R", "WP", "CP", "WN", "SnowP", "SeasonP"]))
    hlsl.set_editor_property("code", f"""
float3 col = BaseTex.rgb * Tint.rgb * lerp(float3(0.84, 0.94, 0.80), float3(1.10, 1.04, 0.86), R);
float autumn = saturate(SeasonP.y) * smoothstep(0.25, 0.72, R);
col = lerp(col, col * float3(1.48, 1.02, 0.34), autumn * 0.85);
{TREE_SNOW_HLSL}
return float4(lerp(col, snowCol, snowMask), snowMask);
""")
    for s, p, dst in [(alb,"","BaseTex"),(tint,"","Tint"),(rnd,"","R"),(wp,"","WP"),(cp,"","CP"),(wn,"","WN"),(sp,"","SnowP"),(seas,"","SeasonP")]:
        must_connect_expr(s, p, hlsl, dst)
    rgb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -40, -240)
    rgb.set_editor_property("r", True); rgb.set_editor_property("g", True); rgb.set_editor_property("b", True); rgb.set_editor_property("a", False)
    must_connect_expr(hlsl, "", rgb, ""); must_connect_prop(rgb, "", unreal.MaterialProperty.MP_BASE_COLOR)
    sm = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -40, -80)
    sm.set_editor_property("r", False); sm.set_editor_property("g", False); sm.set_editor_property("b", False); sm.set_editor_property("a", True)
    must_connect_expr(hlsl, "", sm, "")
    sss = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 180, -60)
    sss.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    sss.set_editor_property("inputs", make_custom_inputs(["C", "SM"]))
    sss.set_editor_property("code", "return lerp(C * float3(0.32, 0.50, 0.18), float3(0.46, 0.66, 0.96) * 0.82, SM);")
    must_connect_expr(rgb, "", sss, "C"); must_connect_expr(sm, "", sss, "SM"); must_connect_prop(sss, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)
    rgh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 180, 90)
    rgh.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
    rgh.set_editor_property("inputs", make_custom_inputs(["SM"]))
    rgh.set_editor_property("code", "return lerp(0.64, 0.60, SM);")
    must_connect_expr(sm, "", rgh, "SM"); must_connect_prop(rgh, "", unreal.MaterialProperty.MP_ROUGHNESS)
    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -340, 260)
    nor.set_editor_property("parameter_name", "NormalTex"); nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fp_n: nor.texture = fp_n
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)
    wpo = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -300, 480)
    wpo.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    wpo.set_editor_property("inputs", make_custom_inputs(["WP", "T", "R", "WindP"]))
    wpo.set_editor_property("code", """
float windSpd = clamp(WindP.x, 0.8, 22.0);
float2 dir2 = float2(sin(WindP.y), -cos(WindP.y));
float phase = dot(WP.xy * 0.0018, dir2) - T * (0.9 + windSpd * 0.14) + R * 6.283;
float sway = (sin(phase) * 0.65 + sin(phase * 2.17) * 0.35) * clamp(1.5 + windSpd * 0.55, 1.5, 11.0);
return float3(dir2.x * sway, dir2.y * sway, 0.0);
""")
    for s, p, dst in [(wp,"","WP"),(time_n,"","T"),(rnd,"","R"),(wind_p,"","WindP")]:
        must_connect_expr(s, p, wpo, dst)
    must_connect_prop(wpo, "", unreal.MaterialProperty.MP_WORLD_POSITION_OFFSET)
    mat_lib.recompile_material(mat); eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenSnow] Upgraded {path}")

    # 5. M_AlpenBarkOpaque (wet dark winter bark + thick upper horizontal limb snow shelves!)
    path = f"{DEST_MAT}/M_AlpenBarkOpaque"
    mat = unreal.load_asset(path)
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("two_sided", True); set_flags(mat, True)
    fb_bd = unreal.load_asset("/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/Textures/fir_tree_01_bark_diff")
    fb_bn = unreal.load_asset("/Game/AlpenRide/Foliage/fir_tree_01/fir_tree_01_1k/Textures/fir_tree_01_bark_nor_gl")
    alb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -640, -200)
    alb.set_editor_property("parameter_name", "AlbedoTex")
    if fb_bd: alb.texture = fb_bd
    nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -640, 180)
    nor.set_editor_property("parameter_name", "NormalTex"); nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fb_bn: nor.texture = fb_bn
    wp, cp, wn, rnd, sp = add_nodes(mat, -640, 360)
    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -140)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["BaseTex", "WP", "WN", "R", "SnowP"]))
    hlsl.set_editor_property("code", """
float aboveSnow = smoothstep(-2000.0, 8200.0, WP.z - SnowP.x);
float winterAmt = aboveSnow * saturate(SnowP.y);
float nSnow = 0.5 + 0.5 * sin(WP.x * 0.018 + sin(WP.y * 0.015) * 1.4 + R * 6.283);
float shelf = smoothstep(0.24, 0.70, WN.z) * smoothstep(0.22, 0.74, nSnow);
float snowMask = winterAmt * shelf * 0.92;
float3 wetBark = BaseTex.rgb * lerp(1.0, 0.58, winterAmt * 0.85);
float3 snowCol = lerp(float3(0.76, 0.85, 0.97), float3(0.95, 0.97, 1.0), smoothstep(0.35, 0.85, WN.z));
return float4(lerp(wetBark, snowCol, snowMask), lerp(lerp(0.84, 0.62, winterAmt * 0.5), 0.60, snowMask));
""")
    for s, p, dst in [(alb,"","BaseTex"),(wp,"","WP"),(wn,"","WN"),(rnd,"","R"),(sp,"","SnowP")]:
        must_connect_expr(s, p, hlsl, dst)
    rgb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 40, -180)
    rgb.set_editor_property("r", True); rgb.set_editor_property("g", True); rgb.set_editor_property("b", True); rgb.set_editor_property("a", False)
    must_connect_expr(hlsl, "", rgb, ""); must_connect_prop(rgb, "", unreal.MaterialProperty.MP_BASE_COLOR)
    rgh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 40, -40)
    rgh.set_editor_property("r", False); rgh.set_editor_property("g", False); rgh.set_editor_property("b", False); rgh.set_editor_property("a", True)
    must_connect_expr(hlsl, "", rgh, ""); must_connect_prop(rgh, "", unreal.MaterialProperty.MP_ROUGHNESS)
    must_connect_prop(nor, "", unreal.MaterialProperty.MP_NORMAL)
    mat_lib.recompile_material(mat); eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenSnow] Upgraded {path}")

    # Reparent MI_OrchardTrunk & MI_OrchardBranches onto M_AlpenBarkOpaque with tree_small_02's real bark textures!
    bark_master = unreal.load_asset(f"{DEST_MAT}/M_AlpenBarkOpaque")
    for mi_name, diff_path, nor_path in (
        ("MI_OrchardTrunk",
         "/Game/AlpenRide/Foliage/tree_small_02/tree_small_02_1k/Textures/tree_small_02_diff",
         "/Game/AlpenRide/Foliage/tree_small_02/tree_small_02_1k/Textures/tree_small_02_nor_gl"),
        ("MI_OrchardBranches",
         "/Game/AlpenRide/Foliage/tree_small_02/tree_small_02_1k/Textures/tree_small_02_branch_diff",
         "/Game/AlpenRide/Foliage/tree_small_02/tree_small_02_1k/Textures/tree_small_02_branch_nor_gl"),
    ):
        mi = unreal.load_asset(f"{DEST_FI}/{mi_name}")
        dt = unreal.load_asset(diff_path)
        nt = unreal.load_asset(nor_path)
        if mi and bark_master and dt:
            mi.set_editor_property("parent", bark_master)
            mat_lib.set_material_instance_texture_parameter_value(mi, "AlbedoTex", dt)
            if nt:
                mat_lib.set_material_instance_texture_parameter_value(mi, "NormalTex", nt)
            eal.save_asset(f"{DEST_FI}/{mi_name}", only_if_is_dirty=False)
            unreal.log(f"[AlpenSnow] Reparented {mi_name} -> M_AlpenBarkOpaque")


def upgrade_snowflake_material():
    path = f"{DEST_MAT}/M_AlpineSnowflake"
    mat = unreal.load_asset(path)
    if not mat:
        raise RuntimeError(f"Missing {path}")
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_TRANSLUCENT)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    mat.set_editor_property("two_sided", True)
    try:
        mat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -560, -60)
    rnd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionPerInstanceRandom, -560, 80)
    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, 0)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("description", "AlpineCrystallineSnowflakeV2")
    hlsl.set_editor_property("inputs", make_custom_inputs(["UV", "R"]))
    hlsl.set_editor_property("code", """
float2 d = (UV - 0.5) * 2.0;
float r = length(d);
float ang = atan2(d.y, d.x) + R * 6.283;
// Delicate feathery powder halo + subtle 6-fold ice crystal hint (zero harsh white polka dots!)
float star = 0.78 + 0.22 * pow(abs(cos(ang * 3.0)), 2.5);
float core = exp(-r * r * 6.5) * star;
float halo = exp(-r * r * 2.8) * 0.35;
float edge = smoothstep(0.95, 0.25, r);
float alpha = saturate((core * 0.78 + halo) * edge * lerp(0.32, 0.62, R));
float lum = lerp(1.15, 2.35, R * R);
float3 col = float3(0.92, 0.96, 1.0) * lum;
return float4(col, alpha);
""")
    must_connect_expr(tc, "", hlsl, "UV"); must_connect_expr(rnd, "", hlsl, "R")
    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 60, -80)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    ma = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 60, 80)
    ma.set_editor_property("r", False); ma.set_editor_property("g", False); ma.set_editor_property("b", False); ma.set_editor_property("a", True)
    must_connect_expr(hlsl, "", ma, ""); must_connect_prop(ma, "", unreal.MaterialProperty.MP_OPACITY)
    mat_lib.recompile_material(mat); eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenSnow] Upgraded delicate crystalline snowflake sprite: {path}")


def main():
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather!")
    rebuild_terrain_with_snow(mpc)
    upgrade_winter_road_material("M_SwissAsphalt", "/Game/AlpenRide/Textures/asphalt_02", 1.0, False, mpc)
    upgrade_winter_road_material("M_SwissCobblestone", "/Game/AlpenRide/Textures/cobblestone_floor_02", 2.0, True, mpc)
    upgrade_verge_snowbanks(mpc)
    upgrade_foliage_and_bark_snow(mpc)
    upgrade_snowflake_material()
    unreal.log("[AlpenSnow] === ALL PHOTOREALISTIC WINTER SNOW UPGRADES SAVED! ===")


if __name__ == "__main__":
    main()
