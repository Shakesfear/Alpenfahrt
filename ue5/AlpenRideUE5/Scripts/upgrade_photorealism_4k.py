import os
import unreal

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

RAW_ROOT = r"D:\Projects\CyclingApp\ue5\AlpenRideUE5\RawAssets"
TEX4K_ROOT = os.path.join(RAW_ROOT, "Textures4K")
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


def import_4k_texture(src_path, dest_folder, dest_name, is_normal=False, is_linear=False):
    if not os.path.exists(src_path):
        unreal.log_warning(f"[Alpen4K] Missing texture file: {src_path}")
        return None
    full_path = f"{dest_folder}/{dest_name}"
    if eal.does_asset_exist(full_path):
        existing_tex = unreal.load_asset(full_path)
        if existing_tex and existing_tex.blueprint_get_size_x() >= 4096:
            src_is_lossless = src_path.lower().endswith((".png", ".exr"))
            prev_src = ""
            try:
                imp_data = existing_tex.get_editor_property("asset_import_data")
                if imp_data:
                    prev_src = imp_data.get_first_filename() or ""
            except Exception:
                pass
            if not (src_is_lossless and prev_src.lower().endswith(".jpg")):
                return existing_tex
    task = unreal.AssetImportTask()
    task.filename = src_path
    task.destination_path = dest_folder
    task.destination_name = dest_name
    task.replace_existing = True
    task.automated = True
    task.save = True
    asset_tools.import_asset_tasks([task])

    tex = unreal.load_asset(full_path)
    if tex:
        if is_normal:
            tex.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_NORMALMAP)
            tex.set_editor_property("srgb", False)
        elif is_linear:
            tex.set_editor_property("srgb", False)
        else:
            tex.set_editor_property("srgb", True)
        try:
            tex.set_editor_property("lod_bias", 0)
        except Exception:
            pass
        eal.save_asset(full_path, only_if_is_dirty=False)
        unreal.log(f"[Alpen4K] Imported 4K texture: {full_path}")
    return tex


def import_all_4k_textures():
    sets = [
        "asphalt_02",
        "cobblestone_floor_02",
        "leafy_grass",
        "rock_face_03",
        "forest_floor",
        "aerial_grass_rock",
        "clay_roof_tiles_02",
        "white_stucco",
        "stone_wall",
    ]
    for name in sets:
        src_dir = os.path.join(TEX4K_ROOT, name)
        dest_dir = f"/Game/AlpenRide/Textures/{name}"
        for base_fn, asset_nm, is_nor, is_lin in [
            ("diff", "T_Diff", False, False),
            ("nor", "T_Normal", True, True),
            ("rough", "T_Roughness", False, True),
            ("ao", "T_AO", False, True),
        ]:
            for ext in (".png", ".jpg"):
                fp = os.path.join(src_dir, base_fn + ext)
                if os.path.exists(fp):
                    import_4k_texture(fp, dest_dir, asset_nm, is_normal=is_nor, is_linear=is_lin)
                    break


def import_new_alpine_flora():
    models = [
        ("dandelion_01", os.path.join(RAW_ROOT, "dandelion_01", "dandelion_01_2k.gltf")),
        ("celandine_01", os.path.join(RAW_ROOT, "celandine_01", "celandine_01_2k.gltf")),
        ("fir_sapling_medium", os.path.join(RAW_ROOT, "fir_sapling_medium", "fir_sapling_medium_2k.gltf")),
    ]
    for sub, src in models:
        dest_folder = f"/Game/AlpenRide/Foliage/{sub}"
        if not os.path.exists(src):
            unreal.log_warning(f"[Alpen4K] Missing model: {src}")
            continue
        # Only import if no StaticMeshes exist yet under dest_folder
        existing = [a for a in (eal.list_assets(dest_folder, recursive=True) or []) if isinstance(unreal.load_asset(a), unreal.StaticMesh)]
        if not existing:
            task = unreal.AssetImportTask()
            task.filename = src
            task.destination_path = dest_folder
            task.replace_existing = True
            task.automated = True
            task.save = True
            asset_tools.import_asset_tasks([task])

        assets = eal.list_assets(dest_folder, recursive=True) or []
        for a in assets:
            obj = unreal.load_asset(a)
            if isinstance(obj, unreal.StaticMesh):
                ns = obj.get_editor_property("nanite_settings")
                ns.set_editor_property("enabled", True)
                try:
                    ns.set_editor_property("preserve_area", True)
                except Exception:
                    pass
                obj.set_editor_property("nanite_settings", ns)
                b = obj.get_bounding_box()
                cx = (b.min.x + b.max.x) * 0.5
                cy = (b.min.y + b.max.y) * 0.5
                eal.save_asset(a, only_if_is_dirty=False)
                unreal.log(f"[Alpen4K] Nanite flora mesh: {a} min=({b.min.x:.1f},{b.min.y:.1f},{b.min.z:.1f}) max=({b.max.x:.1f},{b.max.y:.1f},{b.max.z:.1f}) centerXY=({cx:.1f},{cy:.1f})")
            elif isinstance(obj, unreal.MaterialInterface):
                # Ensure TwoSided / ISM usage on imported glTF flora materials
                if isinstance(obj, unreal.Material):
                    obj.set_editor_property("used_with_instanced_static_meshes", True)
                    obj.set_editor_property("two_sided", True)
                    mat_lib.recompile_material(obj)
                    eal.save_asset(a, only_if_is_dirty=False)
        eal.save_directory(dest_folder, only_if_is_dirty=False, recursive=True)


def build_4k_weather_road_material(name, tex_dir, base_uv_mul, is_cobble, mpc):
    mat, path = get_or_create_material(name)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    t_diff  = unreal.load_asset(f"{tex_dir}/T_Diff")
    t_nor   = unreal.load_asset(f"{tex_dir}/T_Normal")
    t_rough = unreal.load_asset(f"{tex_dir}/T_Roughness")
    t_ao    = unreal.load_asset(f"{tex_dir}/T_AO")
    t_dirt  = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Diff")
    if not (t_diff and t_nor and t_rough):
        raise RuntimeError(f"Missing 4K road textures in {tex_dir}")

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -980, -180)
    uv_scale = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -780, -180)
    uv_scale.set_editor_property("const_b", base_uv_mul)
    must_connect_expr(tc, "", uv_scale, "A")

    uv_fine = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -780, -20)
    uv_fine.set_editor_property("const_b", base_uv_mul * 3.1)
    must_connect_expr(tc, "", uv_fine, "A")

    s_d = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -520, -340)
    s_d.texture = t_diff
    must_connect_expr(uv_scale, "", s_d, "UVs")

    s_r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -520, -120)
    s_r.texture = t_rough
    s_r.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
    must_connect_expr(uv_scale, "", s_r, "UVs")

    s_ao = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -520, 80)
    s_ao.texture = t_ao if t_ao else t_rough
    s_ao.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
    must_connect_expr(uv_scale, "", s_ao, "UVs")

    s_dirt = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -520, 260)
    s_dirt.texture = t_dirt if t_dirt else t_diff
    must_connect_expr(uv_fine, "", s_dirt, "UVs")

    s_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -520, 480)
    s_n.texture = t_nor
    s_n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(uv_scale, "", s_n, "UVs")

    s_nf = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -520, 680)
    s_nf.texture = t_nor
    s_nf.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(uv_fine, "", s_nf, "UVs")

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -780, 180)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -780, 320)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")

    road_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -120)
    road_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    road_hlsl.set_editor_property("description", "Swiss4KWeatherRoadPBR")
    road_hlsl.set_editor_property("inputs", make_custom_inputs(["Diff", "Rough", "AO", "Dirt", "UV", "WP", "SnowP"]))
    cobble_flag = "1.0" if is_cobble else "0.0"
    road_hlsl.set_editor_property("code", f"""
float isCobble = {cobble_flag};
float aoVal = clamp(AO.r, 0.35, 1.0);
// Deepen aggregate / granite mortar crevices using 4K AO for rich tactile contrast!
float3 col = pow(max(Diff.rgb, 0.001), 1.12) * lerp(0.58, 1.05, aoVal);
if (isCobble < 0.5) col *= float3(0.76, 0.78, 0.82); // Rich Swiss alpine dark-charcoal asphalt!
float rough = clamp(Rough.r, 0.32, 0.92);

// Macro patchiness (real Swiss alpine road repair patches & sun bleaching)
float macroN = 0.5 + 0.5 * sin(WP.x * 0.0011 + sin(WP.y * 0.0014) * 1.9) * cos(WP.y * 0.0009);
col *= lerp(0.86, 1.10, macroN);

// Dual tire-wear tracks with subtle sheen contrast
float laneDistL = abs(UV.x - 0.31);
float laneDistR = abs(UV.x - 0.69);
float wearTrack = (1.0 - isCobble) * saturate(1.0 - min(laneDistL, laneDistR) * 6.8);
col *= lerp(1.0, 0.82, wearTrack);
rough = lerp(rough, rough * 0.78, wearTrack);

// Organic weathered gravel/dust edge feathering along road borders (kills sharp CG ribbon edges!)
float edgeNoise = 0.5 + 0.5 * sin(WP.x * 0.015 + WP.y * 0.017) * cos(WP.y * 0.011 - WP.x * 0.009);
float edgeDist = min(UV.x, 1.0 - UV.x);
float edgeFeather = smoothstep(0.085 + edgeNoise * 0.035, 0.0, edgeDist);
col = lerp(col, Dirt.rgb * float3(0.88, 0.86, 0.78), edgeFeather * 0.68);
rough = lerp(rough, 0.94, edgeFeather * 0.65);

// Live Weather Wetness & Mirror Rain Puddles
float wetness = saturate(SnowP.z);
float puddleN = 0.5 + 0.5 * sin(WP.x * 0.0045 + sin(WP.y * 0.0052) * 2.1) * cos(WP.y * 0.0038 - WP.x * 0.0029);
float puddleMask = smoothstep(0.54, 0.76, puddleN + wearTrack * 0.16) * wetness;
col *= lerp(1.0, 0.48, wetness * 0.78);
rough = lerp(rough, 0.22, wetness * 0.88);
rough = lerp(rough, 0.04, puddleMask);

// Winter shoulder snow dusting above live SnowLineZCm
float aboveSnow = smoothstep(-1500.0, 12000.0, WP.z - SnowP.x) * saturate(SnowP.y);
float edgeSnow = aboveSnow * smoothstep(0.22, 0.02, edgeDist) * (0.65 + 0.35 * puddleN);
col = lerp(col, float3(0.86, 0.90, 0.96), edgeSnow);
rough = lerp(rough, 0.48, edgeSnow);

return float4(col, rough);
""")
    must_connect_expr(s_d, "", road_hlsl, "Diff")
    must_connect_expr(s_r, "", road_hlsl, "Rough")
    must_connect_expr(s_ao, "", road_hlsl, "AO")
    must_connect_expr(s_dirt, "", road_hlsl, "Dirt")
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

    must_connect_prop(s_ao, "R", unreal.MaterialProperty.MP_AMBIENT_OCCLUSION)

    # Dual-scale 4K normal relief (macro grain + crisp fine stone grit, flattened cleanly inside puddles!)
    n_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 480)
    n_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    n_hlsl.set_editor_property("description", "Road4KDualNormal")
    n_hlsl.set_editor_property("inputs", make_custom_inputs(["N0", "N1", "WP", "SnowP"]))
    n_hlsl.set_editor_property("code", """
float3 combined = normalize(float3(N0.xy * 1.35 + N1.xy * 0.55, N0.z));
float wetness = saturate(SnowP.z);
float puddleN = 0.5 + 0.5 * sin(WP.x * 0.0045 + sin(WP.y * 0.0052) * 2.1) * cos(WP.y * 0.0038 - WP.x * 0.0029);
float puddleMask = smoothstep(0.54, 0.76, puddleN) * wetness;
return normalize(lerp(combined, float3(0.0, 0.0, 1.0), puddleMask * 0.92));
""")
    must_connect_expr(s_n, "", n_hlsl, "N0")
    must_connect_expr(s_nf, "", n_hlsl, "N1")
    must_connect_expr(wpos, "", n_hlsl, "WP")
    must_connect_expr(snow_p, "", n_hlsl, "SnowP")
    must_connect_prop(n_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[Alpen4K] Built 4K road shader: {path}")


def build_weathered_road_paint(name, base_rgb):
    mat, path = get_or_create_material(name)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    t_asp = unreal.load_asset("/Game/AlpenRide/Textures/asphalt_02/T_Diff")
    t_nor = unreal.load_asset("/Game/AlpenRide/Textures/asphalt_02/T_Normal")

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -760, -120)
    uv_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -540, -120)
    uv_n.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    uv_n.set_editor_property("inputs", make_custom_inputs(["WP"]))
    uv_n.set_editor_property("code", "return WP.xy / 220.0;")
    must_connect_expr(wpos, "", uv_n, "WP")

    s_a = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -340, -200)
    s_a.texture = t_asp
    must_connect_expr(uv_n, "", s_a, "UVs")

    s_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -340, 140)
    s_n.texture = t_nor
    s_n.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(uv_n, "", s_n, "UVs")

    p_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -60, -140)
    p_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    p_hlsl.set_editor_property("description", "WeatheredSwissRoadPaint")
    p_hlsl.set_editor_property("inputs", make_custom_inputs(["Asp", "WP"]))
    p_hlsl.set_editor_property("code", f"""
float3 paint = float3({base_rgb[0]}, {base_rgb[1]}, {base_rgb[2]});
float wear = 0.5 + 0.5 * sin(WP.x * 0.0085 + sin(WP.y * 0.011) * 2.0) * cos(WP.y * 0.0073);
float grit = saturate(dot(Asp.rgb, float3(0.33, 0.34, 0.33)) * 1.45);
float3 col = lerp(Asp.rgb * 0.72, paint * lerp(0.84, 1.0, grit), lerp(0.74, 0.94, wear));
float rough = lerp(0.76, 0.54, wear);
return float4(col, rough);
""")
    must_connect_expr(s_a, "", p_hlsl, "Asp")
    must_connect_expr(wpos, "", p_hlsl, "WP")

    c_m = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 160, -200)
    c_m.set_editor_property("r", True); c_m.set_editor_property("g", True)
    c_m.set_editor_property("b", True); c_m.set_editor_property("a", False)
    must_connect_expr(p_hlsl, "", c_m, "")
    must_connect_prop(c_m, "", unreal.MaterialProperty.MP_BASE_COLOR)

    r_m = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 160, -40)
    r_m.set_editor_property("r", False); r_m.set_editor_property("g", False)
    r_m.set_editor_property("b", False); r_m.set_editor_property("a", True)
    must_connect_expr(p_hlsl, "", r_m, "")
    must_connect_prop(r_m, "", unreal.MaterialProperty.MP_ROUGHNESS)

    must_connect_prop(s_n, "", unreal.MaterialProperty.MP_NORMAL)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[Alpen4K] Built weathered road paint: {path}")


def build_verge_and_fence_materials(mpc):
    # 1. M_SwissGrass (4K road verge skirt transitioning cleanly from roadside gravel/soil to alpine turf!)
    mat, path = get_or_create_material("M_SwissGrass")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    t_g = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    t_gn = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")
    t_f = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Diff")
    t_fn = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Normal")

    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -820, -140)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -820, 40)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -820, 180)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")

    uv_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -580, -40)
    uv_n.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT2)
    uv_n.set_editor_property("inputs", make_custom_inputs(["WP"]))
    uv_n.set_editor_property("code", "return WP.xy / 195.0;")
    must_connect_expr(wpos, "", uv_n, "WP")

    sg = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -340, -240)
    sg.texture = t_g; must_connect_expr(uv_n, "", sg, "UVs")
    sf = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -340, -40)
    sf.texture = t_f; must_connect_expr(uv_n, "", sf, "UVs")
    sgn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -340, 180)
    sgn.texture = t_gn; sgn.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL; must_connect_expr(uv_n, "", sgn, "UVs")
    sfn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -340, 380)
    sfn.texture = t_fn; sfn.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL; must_connect_expr(uv_n, "", sfn, "UVs")

    v_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -40, -100)
    v_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    v_hlsl.set_editor_property("inputs", make_custom_inputs(["Grass", "Soil", "UV", "WP", "SnowP"]))
    v_hlsl.set_editor_property("code", """
// UV.x=0 right at asphalt edge (gravelly soil curb), UV.x=1 outer meadow bank (lush alpine grass!)
float n = 0.5 + 0.5 * sin(WP.x * 0.008 + WP.y * 0.007) * cos(WP.y * 0.006);
float grassMix = smoothstep(0.08, 0.52, UV.x + (n - 0.5) * 0.16);
float3 soilCol = pow(max(Soil.rgb, 0.001), 1.1) * float3(0.78, 0.75, 0.66);
float3 turfCol = pow(max(Grass.rgb, 0.001), 1.15) * float3(0.76, 0.92, 0.64);
float3 col = lerp(soilCol, turfCol, grassMix);
float aboveSnow = smoothstep(-2000.0, 11000.0, WP.z - SnowP.x) * saturate(SnowP.y);
return lerp(col, float3(0.86, 0.90, 0.96), aboveSnow * 0.88);
""")
    must_connect_expr(sg, "", v_hlsl, "Grass")
    must_connect_expr(sf, "", v_hlsl, "Soil")
    must_connect_expr(tc, "", v_hlsl, "UV")
    must_connect_expr(wpos, "", v_hlsl, "WP")
    must_connect_expr(snow_p, "", v_hlsl, "SnowP")
    must_connect_prop(v_hlsl, "", unreal.MaterialProperty.MP_BASE_COLOR)

    vn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -40, 220)
    vn.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    vn.set_editor_property("inputs", make_custom_inputs(["GN", "FN", "UV"]))
    vn.set_editor_property("code", "return normalize(lerp(FN, GN, smoothstep(0.1, 0.5, UV.x)));")
    must_connect_expr(sgn, "", vn, "GN")
    must_connect_expr(sfn, "", vn, "FN")
    must_connect_expr(tc, "", vn, "UV")
    must_connect_prop(vn, "", unreal.MaterialProperty.MP_NORMAL)

    vr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, 160, 80)
    vr.set_editor_property("r", 0.88)
    must_connect_prop(vr, "", unreal.MaterialProperty.MP_ROUGHNESS)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[Alpen4K] Upgraded 4K road shoulder verge: {path}")

    # 2. M_SwissFenceWood (weathered silvery-brown Alpine larch wood for Swiss rural pasture fences!)
    fmat, fpath = get_or_create_material("M_SwissFenceWood")
    fmat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    fmat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    fmat.set_editor_property("used_with_instanced_static_meshes", True)

    fwp = mat_lib.create_material_expression(fmat, unreal.MaterialExpressionWorldPosition, -520, -80)
    fhlsl = mat_lib.create_material_expression(fmat, unreal.MaterialExpressionCustom, -220, -80)
    fhlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    fhlsl.set_editor_property("inputs", make_custom_inputs(["WP"]))
    fhlsl.set_editor_property("code", """
float grain = 0.5 + 0.5 * sin(WP.z * 0.45 + sin(WP.x * 0.08 + WP.y * 0.08) * 3.0);
float weather = 0.5 + 0.5 * sin(WP.x * 0.005 + WP.y * 0.004);
float3 larch = float3(0.24, 0.16, 0.10);
float3 weathered = float3(0.32, 0.28, 0.23);
return lerp(larch, weathered, weather * 0.65) * lerp(0.82, 1.14, grain);
""")
    must_connect_expr(fwp, "", fhlsl, "WP")
    must_connect_prop(fhlsl, "", unreal.MaterialProperty.MP_BASE_COLOR)
    fr = mat_lib.create_material_expression(fmat, unreal.MaterialExpressionConstant, -40, 80)
    fr.set_editor_property("r", 0.84)
    must_connect_prop(fr, "", unreal.MaterialProperty.MP_ROUGHNESS)
    mat_lib.recompile_material(fmat)
    eal.save_asset(fpath, only_if_is_dirty=False)
    unreal.log(f"[Alpen4K] Built Swiss pasture fence wood material: {fpath}")


def build_4k_swiss_buildings_material(mpc):
    mat, path = get_or_create_material("M_SwissBuildings3D")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("two_sided", True)

    stucco_diff = unreal.load_asset("/Game/AlpenRide/Textures/white_stucco/T_Diff")
    stucco_nor  = unreal.load_asset("/Game/AlpenRide/Textures/white_stucco/T_Normal")
    roof_diff   = unreal.load_asset("/Game/AlpenRide/Textures/clay_roof_tiles_02/T_Diff")
    roof_nor    = unreal.load_asset("/Game/AlpenRide/Textures/clay_roof_tiles_02/T_Normal")
    roof_ao     = unreal.load_asset("/Game/AlpenRide/Textures/clay_roof_tiles_02/T_AO")
    stone_diff  = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Diff")
    stone_nor   = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Normal")

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1450, -300)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1450, -160)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -1450, -20)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1450, 120)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")

    uv_custom = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1080, -240)
    uv_custom.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_custom.set_editor_property("inputs", make_custom_inputs(["WP", "WN"]))
    uv_custom.set_editor_property("code", """
float uWall = (abs(WN.x) > abs(WN.y)) ? WP.y : WP.x;
float2 wallUV = float2(uWall, WP.z) * 0.0028;
float2 roofUV = WP.xy * 0.0036;
return float4(wallUV.x, wallUV.y, roofUV.x, roofUV.y);
""")
    must_connect_expr(wpos, "", uv_custom, "WP")
    must_connect_expr(wnor, "", uv_custom, "WN")

    wall_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -840, -320)
    wall_uv.set_editor_property("r", True); wall_uv.set_editor_property("g", True)
    wall_uv.set_editor_property("b", False); wall_uv.set_editor_property("a", False)
    must_connect_expr(uv_custom, "", wall_uv, "")

    roof_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -840, -120)
    roof_uv.set_editor_property("r", False); roof_uv.set_editor_property("g", False)
    roof_uv.set_editor_property("b", True); roof_uv.set_editor_property("a", True)
    must_connect_expr(uv_custom, "", roof_uv, "")

    s_stucco = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, -480)
    s_stucco.texture = stucco_diff; must_connect_expr(wall_uv, "", s_stucco, "UVs")
    s_roof = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, -240)
    s_roof.texture = roof_diff; must_connect_expr(roof_uv, "", s_roof, "UVs")
    s_rao = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, -20)
    s_rao.texture = roof_ao if roof_ao else roof_diff; s_rao.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
    must_connect_expr(roof_uv, "", s_rao, "UVs")
    s_stone = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, 180)
    s_stone.texture = stone_diff; must_connect_expr(wall_uv, "", s_stone, "UVs")

    s_snor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, 420)
    s_snor.texture = stucco_nor; s_snor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(wall_uv, "", s_snor, "UVs")
    s_rnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, 620)
    s_rnor.texture = roof_nor; s_rnor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(roof_uv, "", s_rnor, "UVs")
    s_stnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -580, 820)
    s_stnor.texture = stone_nor; s_stnor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(wall_uv, "", s_stnor, "UVs")

    # Depth-shaded Swiss architecture: fake interior parallax rooms, window lintel/sill AO shadows, silo detection, timber chalets!
    facade = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -200, -180)
    facade.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    facade.set_editor_property("description", "Swiss4KDepthArchitecturePBR")
    facade.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "WN", "StuccoCol", "RoofCol", "RoofAO", "StoneCol", "SnowP"]))
    facade.set_editor_property("code", """
float2 bCell = floor(WP.xy / 1800.0);
float seed = frac(sin(dot(bCell, float2(127.1, 311.7))) * 43758.5453);
float seed2 = frac(sin(dot(bCell, float2(269.5, 183.3))) * 43758.5453);
float grimeN = 0.5 + 0.5 * sin(WP.x * 0.004 + sin(WP.y * 0.005) * 1.7) * cos(WP.z * 0.006);

// 1. 4K Textured Clay & Slate Roofs with AO Tile Grooves + Winter Snow
if (WN.z > 0.34)
{
    float3 roofTint = float3(0.76, 0.34, 0.22);
    if (seed > 0.78)      roofTint = float3(0.24, 0.26, 0.30);
    else if (seed > 0.52) roofTint = float3(0.48, 0.28, 0.20);
    float tileAO = lerp(0.55, 1.08, clamp(RoofAO.r, 0.2, 1.0));
    float3 rCol = pow(max(RoofCol, 0.001), 1.15) * roofTint * tileAO * lerp(0.86, 1.08, grimeN);
    float roofRough = (seed > 0.78) ? 0.52 : 0.68;

    float aboveSnow = smoothstep(-2000.0, 10000.0, WP.z - SnowP.x) * saturate(SnowP.y);
    float roofSnow = aboveSnow * smoothstep(0.34, 0.65, WN.z) * 0.92;
    rCol = lerp(rCol, float3(0.87, 0.91, 0.97), roofSnow);
    roofRough = lerp(roofRough, 0.42, roofSnow);
    return float4(rCol, roofRough);
}

// 2. Curved farm silos / round towers -> weathered concrete/stone bands (NO cottage windows!)
float curv = length(fwidth(WN.xy));
if (curv > 0.012)
{
    float band = 0.90 + 0.10 * sin(WP.z * 0.08);
    float3 siloCol = lerp(StuccoCol * float3(0.74, 0.73, 0.69), StoneCol * 0.78, 0.35) * band * lerp(0.82, 1.04, grimeN);
    return float4(siloCol, 0.88);
}

// 3. Authentic Swiss Chalet & Village Facades
bool xMajor = abs(WN.x) > abs(WN.y);
float uCoord = xMajor ? WP.y : WP.x;
float vCoord = WP.z;

float3 wallTint = float3(0.88, 0.85, 0.77);
bool isChaletWood = (seed > 0.68);
if (seed < 0.22)      wallTint = float3(0.86, 0.87, 0.88);
else if (seed < 0.44) wallTint = float3(0.87, 0.79, 0.66);
else if (seed < 0.68) wallTint = float3(0.79, 0.76, 0.69);

float3 baseCol;
float rough = 0.84;
if (isChaletWood)
{
    float plank = 0.76 + 0.24 * smoothstep(0.08, 0.22, frac(vCoord / 22.0));
    float woodVar = 0.88 + 0.12 * sin(uCoord * 0.012 + floor(vCoord / 22.0) * 3.1);
    baseCol = float3(0.34, 0.20, 0.11) * plank * woodVar * lerp(0.85, 1.08, StuccoCol.r);
    rough = 0.78;
}
else
{
    baseCol = pow(max(StuccoCol, 0.001), 1.12) * wallTint * lerp(0.86, 1.04, grimeN);
}

float storyH = 325.0;
float bayW = 285.0;
float2 winIdx = floor(float2(uCoord / bayW, vCoord / storyH));
float wHash = frac(sin(dot(winIdx + bCell * 7.3, float2(127.1, 311.7))) * 43758.5453);
float fu = frac(uCoord / bayW);
float fv = frac(vCoord / storyH);

// Subtle horizontal floor cornice & dark shadow right below it
if (fv < 0.04)
{
    return float4(StoneCol * 0.62, 0.88);
}
if (fv > 0.94)
{
    baseCol *= lerp(0.68, 1.0, (1.0 - fv) / 0.06);
}

// Skip ~18% of bays naturally so facades feel organic instead of repetitive grids!
bool hasWin = (wHash > 0.18);
bool inWin = hasWin && (fu > 0.29 && fu < 0.71 && fv > 0.27 && fv < 0.77);
bool inFrame = hasWin && (fu > 0.255 && fu < 0.745 && fv > 0.235 && fv < 0.805);
bool inSill = hasWin && (fu > 0.23 && fu < 0.77 && fv > 0.195 && fv <= 0.235);
bool inSillShadow = hasWin && (fu > 0.24 && fu < 0.76 && fv > 0.135 && fv <= 0.195);
bool inShutter = hasWin && ((fu > 0.11 && fu <= 0.255) || (fu >= 0.745 && fu < 0.89)) && (fv > 0.25 && fv < 0.79);

if (inWin)
{
    // Interior muntin crossbars + deep dark frame reveal shadow at top/sides
    bool muntin = (abs(fu - 0.50) < 0.016) || (abs(fv - 0.52) < 0.020);
    if (muntin) return float4(float3(0.82, 0.81, 0.78), 0.45);

    // Fake Interior Parallax Room Depth (shifts naturally with camera angle V!)
    float3 V = normalize(CP - WP);
    float vU = xMajor ? V.y : V.x;
    float vN = max(0.28, abs(dot(V, WN)));
    float2 pUV = float2((fu - 0.29) / 0.42, (fv - 0.27) / 0.50);
    float2 roomUV = pUV - float2(vU, V.z) * (0.28 / vN);

    float revealAO = smoothstep(0.0, 0.14, pUV.x) * smoothstep(1.0, 0.86, pUV.x) * smoothstep(1.0, 0.78, pUV.y);
    float3 roomWall = lerp(float3(0.035, 0.045, 0.058), float3(0.11, 0.095, 0.078), saturate(roomUV.y * 0.8));
    // Half-drawn curtains / blinds on some windows
    float blindLine = 0.52 + frac(wHash * 9.7) * 0.38;
    if (wHash > 0.55 && pUV.y > blindLine)
    {
        roomWall = lerp(roomWall, float3(0.28, 0.26, 0.23), 0.75);
    }
    return float4(roomWall * lerp(0.35, 1.0, revealAO), 0.055); // Mirror-glossy glass!
}
if (inFrame)
{
    float frameAO = (fv > 0.76) ? 0.58 : 0.94;
    return float4(float3(0.84, 0.83, 0.79) * frameAO, 0.52);
}
if (inSill)
{
    return float4(StoneCol * 0.76, 0.78);
}
if (inSillShadow)
{
    float sh = lerp(1.0, 0.58, (fv - 0.135) / 0.06);
    baseCol *= sh;
}
if (inShutter && seed2 > 0.24)
{
    float3 shutCol = (seed > 0.65) ? float3(0.42, 0.10, 0.08) : ((seed > 0.32) ? float3(0.09, 0.24, 0.13) : float3(0.26, 0.17, 0.10));
    float slats = 0.74 + 0.26 * sin(fv * 105.0);
    return float4(shutCol * slats, 0.66);
}

return float4(baseCol, rough);
""")
    must_connect_expr(wpos, "", facade, "WP")
    must_connect_expr(cpos, "", facade, "CP")
    must_connect_expr(wnor, "", facade, "WN")
    must_connect_expr(s_stucco, "", facade, "StuccoCol")
    must_connect_expr(s_roof, "", facade, "RoofCol")
    must_connect_expr(s_rao, "", facade, "RoofAO")
    must_connect_expr(s_stone, "", facade, "StoneCol")
    must_connect_expr(snow_p, "", facade, "SnowP")

    b_col = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -280)
    b_col.set_editor_property("r", True); b_col.set_editor_property("g", True)
    b_col.set_editor_property("b", True); b_col.set_editor_property("a", False)
    must_connect_expr(facade, "", b_col, "")
    must_connect_prop(b_col, "", unreal.MaterialProperty.MP_BASE_COLOR)

    b_rgh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -120)
    b_rgh.set_editor_property("r", False); b_rgh.set_editor_property("g", False)
    b_rgh.set_editor_property("b", False); b_rgh.set_editor_property("a", True)
    must_connect_expr(facade, "", b_rgh, "")
    must_connect_prop(b_rgh, "", unreal.MaterialProperty.MP_ROUGHNESS)

    # Warm Swiss chalet window glow at dusk & night (respects curved silos!)
    em_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -200, 120)
    em_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    em_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "WN", "SnowP"]))
    em_hlsl.set_editor_property("code", """
float nightGlow = saturate(SnowP.w);
if (nightGlow < 0.01 || WN.z > 0.34 || length(fwidth(WN.xy)) > 0.012) return float3(0.0, 0.0, 0.0);

float uCoord = (abs(WN.x) > abs(WN.y)) ? WP.y : WP.x;
float vCoord = WP.z;
float storyH = 325.0;
float bayW = 285.0;
float2 bCell = floor(WP.xy / 1800.0);
float2 winIdx = floor(float2(uCoord / bayW, vCoord / storyH));
float fu = frac(uCoord / bayW);
float fv = frac(vCoord / storyH);

bool inWin = (fu > 0.29 && fu < 0.71 && fv > 0.27 && fv < 0.77);
bool muntin = (abs(fu - 0.50) < 0.016) || (abs(fv - 0.52) < 0.020);
if (!inWin || muntin) return float3(0.0, 0.0, 0.0);

float h = frac(sin(dot(winIdx + bCell * 7.3, float2(127.1, 311.7))) * 43758.5453);
if (h < 0.46) return float3(0.0, 0.0, 0.0);
float3 warmCol = lerp(float3(1.0, 0.60, 0.22), float3(1.0, 0.84, 0.50), frac(h * 7.3));
return warmCol * lerp(0.65, 1.15, (fv - 0.27) / 0.50) * nightGlow * 3.8;
""")
    must_connect_expr(wpos, "", em_hlsl, "WP")
    must_connect_expr(wnor, "", em_hlsl, "WN")
    must_connect_expr(snow_p, "", em_hlsl, "SnowP")
    must_connect_prop(em_hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    # Crisp 4K normal blend + 3D shutter slat & frame relief!
    nor_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -200, 460)
    nor_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    nor_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "WN", "StuccoN", "RoofN", "StoneN"]))
    nor_hlsl.set_editor_property("code", """
if (WN.z > 0.34) return normalize(float3(RoofN.xy * 1.45, RoofN.z));
if (length(fwidth(WN.xy)) > 0.012) return normalize(lerp(StuccoN, StoneN, 0.45));
float uCoord = (abs(WN.x) > abs(WN.y)) ? WP.y : WP.x;
float fu = frac(uCoord / 285.0);
float fv = frac(WP.z / 325.0);
if (fu > 0.29 && fu < 0.71 && fv > 0.27 && fv < 0.77) return float3(0.0, 0.0, 1.0); // Flat mirror glass
if (fv < 0.04) return StoneN;
return normalize(float3(StuccoN.xy * 1.25, StuccoN.z));
""")
    must_connect_expr(wpos, "", nor_hlsl, "WP")
    must_connect_expr(wnor, "", nor_hlsl, "WN")
    must_connect_expr(s_snor, "", nor_hlsl, "StuccoN")
    must_connect_expr(s_rnor, "", nor_hlsl, "RoofN")
    must_connect_expr(s_stnor, "", nor_hlsl, "StoneN")
    must_connect_prop(nor_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[Alpen4K] Upgraded 4K depth-shaded architecture: {path}")


def build_4k_swiss_terrain_detail_material(mpc):
    mat, path = get_or_create_material("M_SwissTerrainDetail")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("tangent_space_normal", False)

    fn_sample = unreal.load_asset("/CesiumForUnreal/Materials/MaterialFunctions/MF_CesiumSampleRasterOverlay")
    if not fn_sample:
        raise RuntimeError("Missing MF_CesiumSampleRasterOverlay!")

    ov_call = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMaterialFunctionCall, -960, -560)
    ov_call.set_material_function(fn_sample)

    ov_tex = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureObjectParameter, -1380, -680)
    ov_tex.set_editor_property("parameter_name", "Overlay0_Texture")
    fb_grass = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    if fb_grass:
        ov_tex.texture = fb_grass

    ov_ts = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -1380, -520)
    ov_ts.set_editor_property("parameter_name", "Overlay0_TranslationScale")
    ov_ts.set_editor_property("default_value", unreal.LinearColor(0.0, 0.0, 1.0, 1.0))

    ov_uvidx = mat_lib.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -1380, -360)
    ov_uvidx.set_editor_property("parameter_name", "Overlay0_TextureCoordinateIndex")
    ov_uvidx.set_editor_property("default_value", 0.0)

    must_connect_expr(ov_tex, "", ov_call, "Texture")
    must_connect_expr(ov_ts, "RGBA", ov_call, "TranslationAndScale")
    must_connect_expr(ov_uvidx, "", ov_call, "TextureCoordinateIndex")

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1380, 0)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1380, 120)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -1380, 240)

    # Full 4K PBR Alpine Ground & Cliff Library!
    rock_d   = unreal.load_asset("/Game/AlpenRide/Textures/rock_face_03/T_Diff")
    rock_n   = unreal.load_asset("/Game/AlpenRide/Textures/rock_face_03/T_Normal")
    grass_d  = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    grass_n  = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")
    soil_d   = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Diff")
    soil_n   = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Normal")
    aerial_d = unreal.load_asset("/Game/AlpenRide/Textures/aerial_grass_rock/T_Diff")
    aerial_n = unreal.load_asset("/Game/AlpenRide/Textures/aerial_grass_rock/T_Normal")

    if not all([rock_d, rock_n, grass_d, grass_n, soil_d, soil_n, aerial_d, aerial_n]):
        raise RuntimeError("Missing one or more 4K terrain textures!")

    # Multi-scale world UVs (eliminates grazing-angle blur AND tiling repeat!)
    uv_gen = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1020, 100)
    uv_gen.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_gen.set_editor_property("inputs", make_custom_inputs(["WP", "WN"]))
    uv_gen.set_editor_property("code", """
float3 an = abs(WN);
float2 cliffUV = (an.x > an.y) ? float2(WP.y, WP.z) : float2(WP.x, WP.z);
float2 rockUV = cliffUV / 320.0;       // 3.2m stratified Alpine granite
float2 grassUV = WP.xy / 165.0;        // 1.65m crisp near-field turf
return float4(rockUV.x, rockUV.y, grassUV.x, grassUV.y);
""")
    must_connect_expr(wpos, "", uv_gen, "WP")
    must_connect_expr(wnor, "", uv_gen, "WN")

    uv_gen2 = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1020, 260)
    uv_gen2.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_gen2.set_editor_property("inputs", make_custom_inputs(["WP"]))
    uv_gen2.set_editor_property("code", """
float2 soilUV = WP.xy / 235.0;         // 2.35m soil/humus/fields
float2 macroUV = WP.xy / 520.0;        // 5.2m mid-distance meadow/rock breakup
return float4(soilUV.x, soilUV.y, macroUV.x, macroUV.y);
""")
    must_connect_expr(wpos, "", uv_gen2, "WP")

    def mask_rg(node, x, y):
        m = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, x, y)
        m.set_editor_property("r", True); m.set_editor_property("g", True)
        m.set_editor_property("b", False); m.set_editor_property("a", False)
        must_connect_expr(node, "", m, "")
        return m

    def mask_ba(node, x, y):
        m = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, x, y)
        m.set_editor_property("r", False); m.set_editor_property("g", False)
        m.set_editor_property("b", True); m.set_editor_property("a", True)
        must_connect_expr(node, "", m, "")
        return m

    rock_uv  = mask_rg(uv_gen, -780, -60)
    grass_uv = mask_ba(uv_gen, -780, 60)
    soil_uv  = mask_rg(uv_gen2, -780, 180)
    macro_uv = mask_ba(uv_gen2, -780, 300)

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

    snow_param = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -560, -520)
    snow_param.set_editor_property("collection", mpc)
    snow_param.set_editor_property("parameter_name", "SnowParams")

    albedo_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -180)
    albedo_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    albedo_hlsl.set_editor_property("description", "Swiss4KPhotorealTerrainAlbedo")
    albedo_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "WN", "OrthoCol", "RockCol", "GrassCol", "SoilCol", "MacroCol", "SnowParams"]))
    albedo_hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);

float n1 = frac(sin(dot(floor(WP.xy / 320.0), float2(127.1, 311.7))) * 43758.5453);
float nMacro = sin(WP.x * 0.00018) * cos(WP.y * 0.00021) + 0.5 * sin((WP.x + WP.y) * 0.00045);
float nMeadow = 0.5 + 0.5 * sin(WP.x * 0.0014 + sin(WP.y * 0.0011) * 2.2) * cos(WP.y * 0.0013);
float strata = 0.86 + 0.28 * sin(WP.z * 0.016 + sin(WP.x * 0.0035) * 2.4);

// 0. Dehaze & Contrast-Restore SWISSIMAGE Aerial Orthophoto (removes flat high-altitude atmospheric wash!)
float3 ortho = pow(max(OrthoCol.rgb, 0.001), 1.22) * 1.08;
float orthoLum = dot(ortho, float3(0.299, 0.587, 0.114));
ortho = saturate(lerp(float3(orthoLum, orthoLum, orthoLum), ortho, 1.26));

// 1. Multi-Scale 4K Ground Micro-Detail across ALL surfaces (meadows, plowed fields, paths, hillsides out to 500m!)
float macroFade = saturate((520.0 - distM) / 360.0);
float nearFade = saturate((130.0 - distM) / 95.0);

float isGreen = smoothstep(-0.015, 0.075, ortho.g - ortho.r * 0.88);
float3 nearTex = lerp(pow(max(SoilCol, 0.001), 1.12), pow(max(GrassCol, 0.001), 1.15), isGreen);
float3 macroTex = pow(max(MacroCol, 0.001), 1.14);

// High-frequency luminance modulation preserves real swisstopo field borders while adding razor-sharp 4K grain!
float nearDet = clamp(dot(nearTex, float3(0.29, 0.57, 0.14)) * 2.35, 0.48, 1.62);
float macroDet = clamp(dot(macroTex, float3(0.29, 0.57, 0.14)) * 2.20, 0.56, 1.52);
float3 detailed = ortho * lerp(1.0, macroDet, macroFade * 0.72) * lerp(1.0, nearDet, nearFade * 0.78);

// Blend authentic 4K turf/soil color strongly in foreground so cycling eye-level NEVER looks like flat painted mud!
float3 richNear = lerp(
    nearTex * float3(0.86, 0.82, 0.74),
    nearTex * lerp(float3(0.76, 0.96, 0.62), float3(0.98, 0.94, 0.60), nMeadow),
    isGreen);
detailed = lerp(detailed, lerp(detailed, richNear, 0.58), nearFade);

// 2. Steep Alpine Granite Cliffs (4K rock_face_03 triplanar!)
float cliffFade = saturate((450.0 - distM) / 280.0);
float cliffMask = smoothstep(0.11, 0.26, slope + (n1 - 0.5) * 0.04) * cliffFade;
float3 orthoTint = lerp(float3(0.54, 0.53, 0.50), ortho / max(orthoLum, 0.15), 0.30);
float3 alpineCliff = pow(max(RockCol, 0.001), 1.12) * strata * orthoTint * 0.96;
float mossCrevice = smoothstep(0.35, 0.78, GrassCol.g - GrassCol.r * 0.65) * smoothstep(0.36, 0.12, slope);
alpineCliff = lerp(alpineCliff, GrassCol * float3(0.68, 0.88, 0.54), mossCrevice * 0.55);

float3 finalCol = lerp(detailed, alpineCliff, cliffMask);
float baseRough = lerp(0.92, 0.74, clamp(nearDet * 0.5, 0.0, 1.0) * nearFade);
float finalRough = lerp(baseRough, 0.78, cliffMask);

// 3. Live Swiss Winter Mountain Snowline (MPC_AlpenWeather.SnowParams)
float snowLineZ = SnowParams.x;
float snowAmount = saturate(SnowParams.y);
float wetness = saturate(SnowParams.z);

float altAboveSnowCm = (WP.z - snowLineZ) + nMacro * 5500.0 + (n1 - 0.5) * 1800.0;
float altSnow = smoothstep(-2500.0, 12500.0, altAboveSnowCm);
float slopeSnow = smoothstep(0.44, 0.08, slope + nMacro * 0.05);
float snowMask = saturate(altSnow * slopeSnow * snowAmount);

float snowSparkle = 0.93 + 0.07 * sin(WP.x * 0.14) * cos(WP.y * 0.14);
float3 snowCol = float3(0.86, 0.90, 0.96) * snowSparkle;
finalCol = lerp(finalCol, snowCol, snowMask);
finalRough = lerp(finalRough, 0.40, snowMask);

finalCol *= lerp(1.0, 0.68, wetness * (1.0 - snowMask));
finalRough = lerp(finalRough, 0.24, wetness * (1.0 - snowMask));

return float4(finalCol, finalRough);
""")
    must_connect_expr(wpos, "", albedo_hlsl, "WP")
    must_connect_expr(cpos, "", albedo_hlsl, "CP")
    must_connect_expr(wnor, "", albedo_hlsl, "WN")
    must_connect_expr(ov_call, "", albedo_hlsl, "OrthoCol")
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

    # Strong multi-scale 4K normal relief out to 360m (gives crisp micro-shadowing at cycling eye height!)
    nor_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 560)
    nor_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    nor_hlsl.set_editor_property("description", "Swiss4KMultiScaleNormalWS")
    nor_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "WN", "RockNor", "GrassNor", "SoilNor", "MacroNor"]))
    nor_hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);
float cliffFade = saturate((420.0 - distM) / 260.0);
float cliffMask = smoothstep(0.11, 0.26, slope) * cliffFade;
float nearFade = saturate((180.0 - distM) / 130.0);
float macroFade = saturate((420.0 - distM) / 280.0);

float3 an = abs(WN);
float3 rockWS;
if (an.x > an.y)
{
    float s = (WN.x >= 0.0) ? 1.0 : -1.0;
    rockWS = normalize(WN + float3(0.0, RockNor.x * s, RockNor.y) * 1.55);
}
else
{
    float s = (WN.y >= 0.0) ? 1.0 : -1.0;
    rockWS = normalize(WN + float3(RockNor.x * s, 0.0, RockNor.y) * 1.55);
}

float2 groundN = (GrassNor.xy * 0.55 + SoilNor.xy * 0.45) * (1.28 * nearFade) + MacroNor.xy * (0.72 * macroFade);
float3 groundWS = normalize(WN + float3(groundN.x, groundN.y, 0.0));
return normalize(lerp(groundWS, rockWS, cliffMask));
""")
    must_connect_expr(wpos, "", nor_hlsl, "WP")
    must_connect_expr(cpos, "", nor_hlsl, "CP")
    must_connect_expr(wnor, "", nor_hlsl, "WN")
    must_connect_expr(s_rn, "", nor_hlsl, "RockNor")
    must_connect_expr(s_gn, "", nor_hlsl, "GrassNor")
    must_connect_expr(s_sn, "", nor_hlsl, "SoilNor")
    must_connect_expr(s_an, "", nor_hlsl, "MacroNor")
    must_connect_prop(nor_hlsl, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[Alpen4K] Upgraded 4K multi-scale dehazed terrain shader: {path}")


def main():
    mpc = unreal.load_asset(f"{DEST}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather!")
    import_all_4k_textures()
    import_new_alpine_flora()
    build_4k_weather_road_material("M_SwissAsphalt", "/Game/AlpenRide/Textures/asphalt_02", 1.0, False, mpc)
    build_4k_weather_road_material("M_SwissCobblestone", "/Game/AlpenRide/Textures/cobblestone_floor_02", 2.2, True, mpc)
    build_weathered_road_paint("M_SwissPaintWhite", (0.88, 0.89, 0.87))
    build_weathered_road_paint("M_SwissPaintYellow", (0.92, 0.68, 0.06))
    build_verge_and_fence_materials(mpc)
    build_4k_swiss_buildings_material(mpc)
    build_4k_swiss_terrain_detail_material(mpc)
    unreal.log("[Alpen4K] === ALL 4K TEXTURES, NEW ALPINE FLORA & PHOTOREALISM SHADERS COMPLETE! ===")


if __name__ == "__main__":
    main()
