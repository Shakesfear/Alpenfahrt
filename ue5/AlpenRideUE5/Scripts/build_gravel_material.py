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


def make_custom_inputs(names):
    out = []
    for nm in names:
        ci = unreal.CustomInput()
        ci.set_editor_property("input_name", nm)
        out.append(ci)
    return out


def get_or_create_material(name):
    path = f"{DEST}/{name}"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        if mat:
            mat_lib.delete_all_material_expressions(mat)
            return mat, path
    mat = asset_tools.create_asset(name, DEST, unreal.Material, unreal.MaterialFactoryNew())
    return mat, path


def build_4k_swiss_gravel():
    mpc = unreal.load_asset("/Game/AlpenRide/Materials/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("MPC_AlpenWeather not found")

    # Prefer V4's actual scanned 2K/4K gravel_road texture set, falling back to aerial_grass_rock if unavailable
    t_grav_d = unreal.load_asset("/Game/AlpenRide/Textures/gravel_road/T_Diff") or unreal.load_asset("/Game/AlpenRide/Textures/aerial_grass_rock/T_Diff")
    t_grav_n = unreal.load_asset("/Game/AlpenRide/Textures/gravel_road/T_Normal") or unreal.load_asset("/Game/AlpenRide/Textures/aerial_grass_rock/T_Normal")
    t_grav_r = unreal.load_asset("/Game/AlpenRide/Textures/gravel_road/T_Roughness") or unreal.load_asset("/Game/AlpenRide/Textures/aerial_grass_rock/T_Roughness")
    t_grav_ao = unreal.load_asset("/Game/AlpenRide/Textures/gravel_road/T_AO") or unreal.load_asset("/Game/AlpenRide/Textures/aerial_grass_rock/T_AO")
    t_soil_d = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Diff")
    t_soil_n = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Normal")
    t_grass_d = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    t_grass_n = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")

    if not (t_grav_d and t_grav_n and t_soil_d and t_grass_d):
        raise RuntimeError("Missing 4K base textures for M_SwissGravel")

    mat, path = get_or_create_material("M_SwissGravel")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -1080, -240)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1080, 60)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -1080, 160)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1080, 260)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")

    # World-space UVs so gravel stone size is physically consistent regardless of road width!
    uv_grav = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -820, -140)
    uv_grav.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    uv_grav.set_editor_property("inputs", make_custom_inputs(["WP"]))
    uv_grav.set_editor_property("code", "return WP.xy / 210.0;")
    must_connect_expr(wpos, "", uv_grav, "WP")

    uv_fine = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -820, 40)
    uv_fine.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    uv_fine.set_editor_property("inputs", make_custom_inputs(["WP"]))
    uv_fine.set_editor_property("code", "return WP.xy / 85.0;")
    must_connect_expr(wpos, "", uv_fine, "WP")

    s_gd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -540, -440)
    s_gd.texture = t_grav_d; must_connect_expr(uv_grav, "", s_gd, "UVs")

    s_gr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -540, -240)
    s_gr.texture = t_grav_r if t_grav_r else t_grav_d
    s_gr.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
    must_connect_expr(uv_grav, "", s_gr, "UVs")

    s_gao = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -540, -40)
    s_gao.texture = t_grav_ao if t_grav_ao else t_grav_r
    s_gao.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
    must_connect_expr(uv_grav, "", s_gao, "UVs")

    s_sd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -540, 160)
    s_sd.texture = t_soil_d; must_connect_expr(uv_fine, "", s_sd, "UVs")

    s_grs = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -540, 360)
    s_grs.texture = t_grass_d; must_connect_expr(uv_grav, "", s_grs, "UVs")

    s_gn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -540, 560)
    s_gn.texture = t_grav_n
    s_gn.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(uv_grav, "", s_gn, "UVs")

    s_sn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -540, 760)
    s_sn.texture = t_soil_n if t_soil_n else t_grav_n
    s_sn.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(uv_fine, "", s_sn, "UVs")

    s_grsn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -540, 960)
    s_grsn.texture = t_grass_n if t_grass_n else t_grav_n
    s_grsn.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(uv_grav, "", s_grsn, "UVs")

    gravel_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -100)
    gravel_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    gravel_hlsl.set_editor_property("description", "Swiss4KGravelTrackPBR")
    gravel_hlsl.set_editor_property("inputs", make_custom_inputs(["Grav", "Soil", "Grass", "Rough", "AO", "UV", "WP", "SnowP"]))
    gravel_hlsl.set_editor_property("code", """
float aoVal = clamp(AO.r, 0.38, 1.0);
float macroN = 0.5 + 0.5 * sin(WP.x * 0.0014 + sin(WP.y * 0.0018) * 2.1) * cos(WP.y * 0.0012);
float fineN = 0.5 + 0.5 * sin(WP.x * 0.017 + WP.y * 0.013) * cos(WP.y * 0.011 - WP.x * 0.015);

// Swiss Jura/Alpine crushed limestone gravel (bright warm-grey compacted aggregate + fine earth)
float gravLuma = dot(Grav.rgb, float3(0.299, 0.587, 0.114));
float3 stoneCol = lerp(Grav.rgb, float3(gravLuma, gravLuma * 0.96, gravLuma * 0.88), 0.58) * float3(1.12, 1.08, 0.98);
float3 soilCol = pow(max(Soil.rgb, 0.001), 1.08) * float3(0.95, 0.90, 0.80);
float3 gravelBase = lerp(stoneCol, soilCol, 0.36 + fineN * 0.18) * lerp(0.65, 1.06, aoVal) * lerp(0.88, 1.12, macroN);

// Compacted wheel tracks (brighter crushed stone at UV.x ~ 0.25 and 0.75)
float rutL = saturate(1.0 - abs(UV.x - 0.26) * 6.5);
float rutR = saturate(1.0 - abs(UV.x - 0.74) * 6.5);
float rutMask = max(rutL, rutR);
gravelBase = lerp(gravelBase, stoneCol * float3(1.08, 1.05, 0.97) * lerp(0.75, 1.05, aoVal), rutMask * 0.55);

// Subtle organic grassy center crown (real Swiss Feldweg / Waldweg) & soft meadow edge feathering
float3 turfCol = pow(max(Grass.rgb, 0.001), 1.15) * float3(0.76, 0.92, 0.62);
float centerStrip = saturate(1.0 - abs(UV.x - 0.50) * 9.0) * smoothstep(0.36, 0.78, macroN * 0.65 + fineN * 0.35) * 0.55;
float edgeDist = min(UV.x, 1.0 - UV.x);
float edgeGrass = smoothstep(0.11 + fineN * 0.05, 0.0, edgeDist) * 0.82;
float grassBlend = saturate(max(centerStrip, edgeGrass));

float3 col = lerp(gravelBase, turfCol, grassBlend);
float rough = lerp(clamp(Rough.r * 0.92 + 0.14, 0.72, 0.96), 0.90, grassBlend);

// Live weather wetness & muddy rain puddles inside wheel ruts
float wetness = saturate(SnowP.z);
float puddleN = 0.5 + 0.5 * sin(WP.x * 0.0052 + sin(WP.y * 0.0049) * 2.0) * cos(WP.y * 0.0041 - WP.x * 0.0033);
float puddleMask = smoothstep(0.56, 0.78, puddleN + rutMask * 0.22) * wetness * (1.0 - grassBlend);
col *= lerp(1.0, 0.54, wetness * 0.75);
rough = lerp(rough, 0.32, wetness * 0.82);
rough = lerp(rough, 0.06, puddleMask);

// Winter snow cover above live SnowLineZCm
float aboveSnow = smoothstep(-1500.0, 11000.0, WP.z - SnowP.x) * saturate(SnowP.y);
float trackSnow = aboveSnow * lerp(0.92, 0.45, rutMask);
col = lerp(col, float3(0.86, 0.90, 0.96), trackSnow);
rough = lerp(rough, 0.50, trackSnow);

return float4(col, rough);
""")
    must_connect_expr(s_gd, "", gravel_hlsl, "Grav")
    must_connect_expr(s_sd, "", gravel_hlsl, "Soil")
    must_connect_expr(s_grs, "", gravel_hlsl, "Grass")
    must_connect_expr(s_gr, "", gravel_hlsl, "Rough")
    must_connect_expr(s_gao, "", gravel_hlsl, "AO")
    must_connect_expr(tc, "", gravel_hlsl, "UV")
    must_connect_expr(wpos, "", gravel_hlsl, "WP")
    must_connect_expr(snow_p, "", gravel_hlsl, "SnowP")

    out_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 160, -180)
    out_c.set_editor_property("r", True); out_c.set_editor_property("g", True)
    out_c.set_editor_property("b", True); out_c.set_editor_property("a", False)
    must_connect_expr(gravel_hlsl, "", out_c, "")
    must_connect_prop(out_c, "", unreal.MaterialProperty.MP_BASE_COLOR)

    out_r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 160, -20)
    out_r.set_editor_property("r", False); out_r.set_editor_property("g", False)
    out_r.set_editor_property("b", False); out_r.set_editor_property("a", True)
    must_connect_expr(gravel_hlsl, "", out_r, "")
    must_connect_prop(out_r, "", unreal.MaterialProperty.MP_ROUGHNESS)

    must_connect_prop(s_gao, "R", unreal.MaterialProperty.MP_AMBIENT_OCCLUSION)

    n_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 620)
    n_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    n_hlsl.set_editor_property("description", "Swiss4KGravelNormal")
    n_hlsl.set_editor_property("inputs", make_custom_inputs(["GN", "SN", "GrassN", "UV", "WP", "T", "SnowP"]))
    n_hlsl.set_editor_property("code", """
float3 gravelN = normalize(float3(GN.xy * 1.45 + SN.xy * 0.65, GN.z));
float edgeDist = min(UV.x, 1.0 - UV.x);
float edgeGrass = smoothstep(0.12, 0.0, edgeDist) * 0.75;
float3 nrm = normalize(lerp(gravelN, GrassN, edgeGrass));
float wetness = saturate(SnowP.z);
float rutMask = max(saturate(1.0 - abs(UV.x - 0.26) * 6.5), saturate(1.0 - abs(UV.x - 0.74) * 6.5));
float puddleN = 0.5 + 0.5 * sin(WP.x * 0.0052 + sin(WP.y * 0.0049) * 2.0) * cos(WP.y * 0.0041 - WP.x * 0.0033);
float puddleMask = smoothstep(0.56, 0.78, puddleN + rutMask * 0.22) * wetness;
float2 cell = floor(WP.xy / 45.0);
float2 f = frac(WP.xy / 45.0) - 0.5;
float rnd = frac(sin(dot(cell, float2(127.1, 311.7))) * 43758.5453);
float phase = frac(T * 1.45 + rnd);
float d = length(f);
float ring = sin((d - phase * 0.45) * 42.0) * exp(-d * 7.5) * (1.0 - phase) * step(d, 0.48);
float2 rDir = f / max(d, 0.001);
float3 rippleN = normalize(float3(rDir.x * ring * 0.14, rDir.y * ring * 0.14, 1.0));
float3 puddleTarget = lerp(float3(0.0, 0.0, 1.0), rippleN, saturate(wetness * 1.2));
return normalize(lerp(nrm, puddleTarget, puddleMask * 0.90));
""")
    must_connect_expr(s_gn, "", n_hlsl, "GN")
    must_connect_expr(s_sn, "", n_hlsl, "SN")
    must_connect_expr(s_grsn, "", n_hlsl, "GrassN")
    must_connect_expr(tc, "", n_hlsl, "UV")
    must_connect_expr(wpos, "", n_hlsl, "WP")
    must_connect_expr(time_n, "", n_hlsl, "T")
    must_connect_expr(snow_p, "", n_hlsl, "SnowP")
    must_connect_prop(n_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[Alpen4K] Built 4K Swiss gravel road shader: {path}")


if __name__ == "__main__":
    build_4k_swiss_gravel()
