"""
AlpenRide V4 Comprehensive Visual Overhaul (UE 5.9 Editor Python):
1. Imports V4 CC0 Poly Haven foliage/boulders/textures (grass_bermuda_01, shrub_01, shrub_04,
   jacaranda_tree -> re-tinted Swiss Beech/Oak, pine_sapling_medium, boulder_01, rock_moss_set_01,
   2K gravel_road) + all 12 sculpted V4 StaticMeshes (European vehicles, Swiss furniture, sky dome,
   precip cards, aero cockpit).
2. Upgrades all core shaders:
   - M_SwissAlpineWater: 3-layer rotated normal-map ripples (ZERO diagonal moire!) + distance damping + Fresnel sky/sunset/moon reflection
   - M_SwissTerrainDetail: Structure-preserving 10cm SWISSIMAGE grading (no 84% Voronoi mush) + daylight sky-bounce GI (kills pitch-black urban shadows!) + damp lake shoreline
   - M_SwissBuildings3D: 4 Swiss architectural archetypes (Traditional, Modern Lake Zurich Ribbon-Glass, Rural Timber Barn, Alpine Chalet/Engadin) + ground-floor doors/plinths + corner masking
   - M_SwissUrbanCurb & M_SwissAlpineShoulder + rain-rippled M_SwissAsphalt
   - M_AlpineSnowflake, M_AlpineRainStreak (translucent soft bokeh sprites) & M_AlpineNightSkyDome (crisp 5K Milky Way & spectral starfield)
   - Dedicated PBR materials for sculpted Vehicles, Swiss Leitpfosten/Streetlights, Cyclist/Bike, and Aero Cockpit
   - Seamless sunlit meadow grass & lush Swiss Beech canopy material instances
"""
import os
import unreal

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

RAW_ROOT = r"D:\Projects\CyclingApp\ue5\AlpenRideUE5\RawAssets"
TEX4K_ROOT = os.path.join(RAW_ROOT, "Textures4K")
MESH_SRC = os.path.join(RAW_ROOT, "ProceduralMeshes")

DEST_MAT = "/Game/AlpenRide/Materials"
DEST_INST = "/Game/AlpenRide/Materials/FoliageInstances"
DEST_MESH = "/Game/AlpenRide/Meshes"

# Multiplier for legacy additive emissive sky-bounce fills on opaque shaders.
# 0.0 = physically accurate dark crevices/interiors under Hardware Ray-Traced Lumen GI.
# Set to 1.0 only if baking fallback materials exclusively for Software Lumen / low-end GPUs.
SKY_BOUNCE_FILL = 0.0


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


def get_or_create_material(name, folder=DEST_MAT):
    path = f"{folder}/{name}"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset(name, folder, unreal.Material, unreal.MaterialFactoryNew())
    return mat, path


def set_ism_nanite_flags(mat, nanite=True):
    try:
        mat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass
    if nanite:
        try:
            mat.set_editor_property("used_with_nanite", True)
        except Exception:
            pass


def import_texture(src_path, dest_folder, dest_name, is_normal=False, is_linear=False):
    full_path = f"{dest_folder}/{dest_name}"
    if not os.path.exists(src_path):
        unreal.log_warning(f"[AlpenV4] Missing texture: {src_path}")
        return unreal.load_asset(full_path) if eal.does_asset_exist(full_path) else None
    if eal.does_asset_exist(full_path):
        tex = unreal.load_asset(full_path)
        if tex:
            return tex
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
        eal.save_asset(full_path, only_if_is_dirty=False)
    return tex


def import_gltf_model(asset_id, target_res="1k"):
    src = os.path.join(RAW_ROOT, asset_id, f"{asset_id}_{target_res}.gltf")
    dest_folder = f"/Game/AlpenRide/Foliage/{asset_id}"
    if not os.path.exists(src):
        unreal.log_warning(f"[AlpenV4] Missing glTF: {src}")
        return []
    existing_meshes = [
        a for a in (eal.list_assets(dest_folder, recursive=True) if eal.does_directory_exist(dest_folder) else [])
        if isinstance(unreal.load_asset(a), unreal.StaticMesh)
    ]
    if not existing_meshes:
        task = unreal.AssetImportTask()
        task.filename = src
        task.destination_path = dest_folder
        task.replace_existing = True
        task.automated = True
        task.save = True
        asset_tools.import_asset_tasks([task])
        eal.save_directory(dest_folder, only_if_is_dirty=False, recursive=True)
    assets = eal.list_assets(dest_folder, recursive=True)
    meshes = [a for a in assets if isinstance(unreal.load_asset(a), unreal.StaticMesh)]
    unreal.log(f"[AlpenV4] glTF {asset_id} -> {len(meshes)} static meshes: {meshes}")
    return meshes


def import_obj_mesh(obj_filename):
    src = os.path.join(MESH_SRC, obj_filename)
    name = os.path.splitext(obj_filename)[0]
    if not os.path.exists(src):
        unreal.log_warning(f"[AlpenV4] Missing OBJ: {src}")
        return None
    task = unreal.AssetImportTask()
    task.filename = src
    task.destination_path = DEST_MESH
    task.destination_name = name
    task.replace_existing = True
    task.automated = True
    task.save = True
    opts = unreal.FbxImportUI()
    opts.import_mesh = True
    opts.import_materials = False
    opts.import_textures = False
    opts.static_mesh_import_data.combine_meshes = True
    opts.static_mesh_import_data.auto_generate_collision = False
    opts.static_mesh_import_data.convert_scene = True
    opts.static_mesh_import_data.force_front_x_axis = False
    task.options = opts
    asset_tools.import_asset_tasks([task])

    mesh_path = f"{DEST_MESH}/{name}"
    mesh = unreal.load_asset(mesh_path)
    if not mesh:
        # Interchange may place static mesh in subfolder or with suffix
        for a in eal.list_assets(DEST_MESH, recursive=True):
            if name.lower() in a.lower():
                cand = unreal.load_asset(a)
                if isinstance(cand, unreal.StaticMesh):
                    mesh = cand
                    mesh_path = a.split(".")[0]
                    break
    if mesh:
        b = mesh.get_bounding_box()
        slots = [str(sm.get_editor_property("material_slot_name")) for sm in mesh.get_editor_property("static_materials")]
        unreal.log(
            f"[AlpenV4] Imported {mesh_path} | Bounds Min=({b.min.x:.1f},{b.min.y:.1f},{b.min.z:.1f}) "
            f"Max=({b.max.x:.1f},{b.max.y:.1f},{b.max.z:.1f}) | Slots={slots}"
        )
    return mesh


def make_solid_pbr(name, rgb, rough=0.45, metal=0.0, spec=0.5, emissive=None, clearcoat=False, two_sided=False, ism=True, mpc=None, sky_bounce=0.0):
    mat, path = get_or_create_material(name)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property(
        "shading_model",
        unreal.MaterialShadingModel.MSM_CLEAR_COAT if clearcoat else unreal.MaterialShadingModel.MSM_DEFAULT_LIT,
    )
    mat.set_editor_property("two_sided", two_sided)
    if ism:
        set_ism_nanite_flags(mat, nanite=True)

    c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -360, -200)
    c.set_editor_property("constant", unreal.LinearColor(rgb[0], rgb[1], rgb[2], 1.0))
    must_connect_prop(c, "", unreal.MaterialProperty.MP_BASE_COLOR)

    r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -360, 0)
    r.set_editor_property("r", rough)
    must_connect_prop(r, "", unreal.MaterialProperty.MP_ROUGHNESS)

    m = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -360, 120)
    m.set_editor_property("r", metal)
    must_connect_prop(m, "", unreal.MaterialProperty.MP_METALLIC)

    s = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -360, 240)
    s.set_editor_property("r", spec)
    must_connect_prop(s, "", unreal.MaterialProperty.MP_SPECULAR)

    if clearcoat:
        cc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -360, 360)
        cc.set_editor_property("r", 0.92)
        must_connect_prop(cc, "", unreal.MaterialProperty.MP_CUSTOM_DATA0)
        ccr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -360, 460)
        ccr.set_editor_property("r", 0.06)
        must_connect_prop(ccr, "", unreal.MaterialProperty.MP_CUSTOM_DATA1)

    if emissive is not None:
        e = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -360, -40)
        e.set_editor_property("constant", unreal.LinearColor(emissive[0], emissive[1], emissive[2], 1.0))
        must_connect_prop(e, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    elif mpc is not None and sky_bounce > 0.0 and SKY_BOUNCE_FILL > 0.0:
        eff_bounce = sky_bounce * SKY_BOUNCE_FILL
        sp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -560, -80)
        sp.set_editor_property("collection", mpc); sp.set_editor_property("parameter_name", "SnowParams")
        em = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -100)
        em.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
        em.set_editor_property("inputs", make_custom_inputs(["C", "SnowP"]))
        em.set_editor_property("code", f"return C.rgb * float3(0.85, 0.95, 1.12) * {eff_bounce:.3f} * (1.0 - saturate(SnowP.w));")
        must_connect_expr(c, "", em, "C"); must_connect_expr(sp, "", em, "SnowP")
        must_connect_prop(em, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    return mat


def make_param_pbr_master(name, default_rgb, rough=0.72, metal=0.0, clearcoat=False, weave_scale=0.0, mpc=None):
    """Parametric PBR material ('Color' vector param) for Cyclist Jersey, Skin, Carbon Frame, Helmet."""
    mat, path = get_or_create_material(name)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property(
        "shading_model",
        unreal.MaterialShadingModel.MSM_CLEAR_COAT if clearcoat else unreal.MaterialShadingModel.MSM_DEFAULT_LIT,
    )
    set_ism_nanite_flags(mat, nanite=False)

    col_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -520, -200)
    col_p.set_editor_property("parameter_name", "Color")
    col_p.set_editor_property("default_value", unreal.LinearColor(default_rgb[0], default_rgb[1], default_rgb[2], 1.0))

    if weave_scale > 0.0:
        # Subtle micro-fabric / 3K twill carbon weave modulation in world/UV space!
        tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -720, 80)
        hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, -160)
        hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
        hlsl.set_editor_property("inputs", make_custom_inputs(["BaseCol", "UV"]))
        hlsl.set_editor_property("code", f"""
float2 p = UV * {weave_scale:.1f};
float w1 = sin(p.x * 6.28318 + p.y * 6.28318);
float w2 = sin(p.x * 6.28318 - p.y * 6.28318);
float weave = 0.5 + 0.5 * (w1 * 0.6 + w2 * 0.4);
float3 col = BaseCol.rgb * lerp(0.91, 1.06, weave);
float r = clamp({rough:.3f} + (weave - 0.5) * 0.08, 0.06, 0.96);
return float4(col, r);
""")
        must_connect_expr(col_p, "", hlsl, "BaseCol")
        must_connect_expr(tc, "", hlsl, "UV")
        c_rgb = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 40, -220)
        c_rgb.set_editor_property("r", True); c_rgb.set_editor_property("g", True)
        c_rgb.set_editor_property("b", True); c_rgb.set_editor_property("a", False)
        must_connect_expr(hlsl, "", c_rgb, "")
        must_connect_prop(c_rgb, "", unreal.MaterialProperty.MP_BASE_COLOR)
        c_r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 40, -40)
        c_r.set_editor_property("r", False); c_r.set_editor_property("g", False)
        c_r.set_editor_property("b", False); c_r.set_editor_property("a", True)
        must_connect_expr(hlsl, "", c_r, "")
        must_connect_prop(c_r, "", unreal.MaterialProperty.MP_ROUGHNESS)
    else:
        must_connect_prop(col_p, "", unreal.MaterialProperty.MP_BASE_COLOR)
        r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -260, 40)
        r.set_editor_property("r", rough)
        must_connect_prop(r, "", unreal.MaterialProperty.MP_ROUGHNESS)

    m = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -260, 160)
    m.set_editor_property("r", metal)
    must_connect_prop(m, "", unreal.MaterialProperty.MP_METALLIC)

    if mpc is not None and SKY_BOUNCE_FILL > 0.0:
        sp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -520, -380)
        sp.set_editor_property("collection", mpc); sp.set_editor_property("parameter_name", "SnowParams")
        em = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -380)
        em.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
        em.set_editor_property("inputs", make_custom_inputs(["C", "SnowP"]))
        em.set_editor_property("code", f"return C.rgb * float3(0.09, 0.105, 0.125) * {SKY_BOUNCE_FILL:.3f} * (1.0 - saturate(SnowP.w));")
        must_connect_expr(col_p, "", em, "C"); must_connect_expr(sp, "", em, "SnowP")
        must_connect_prop(em, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    if clearcoat:
        cc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -260, 280)
        cc.set_editor_property("r", 0.88)
        must_connect_prop(cc, "", unreal.MaterialProperty.MP_CUSTOM_DATA0)
        ccr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -260, 380)
        ccr.set_editor_property("r", 0.08)
        must_connect_prop(ccr, "", unreal.MaterialProperty.MP_CUSTOM_DATA1)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    return mat


# ==============================================================================
# 1. UPGRADE M_SwissAlpineWater (Anti-Flicker Glacial Alpine Water + Flow Maps!)
# ==============================================================================
def upgrade_alpine_water_v4(mpc):
    mat, path = get_or_create_material("M_SwissAlpineWater")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    # Opaque DEFAULT_LIT avoids SingleLayerWater bleeding through flat swisstopo DTM2 lakebed
    # orthophotos (only 70 cm below surface) and eliminates grazing-angle depth shimmer.
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    # Procedural analytical wave gradient normals are tangent-space (+Z up on flat water meshes).
    mat.set_editor_property("tangent_space_normal", True)

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1100, -260)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1100, -120)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -1100, 20)
    vcol = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexColor, -1100, 140)
    wind_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1100, 280)
    wind_p.set_editor_property("collection", mpc)
    wind_p.set_editor_property("parameter_name", "WindCloudParams")

    # Pure dual-direction analytical harmonic ripples with distance + grazing-angle anti-aliasing
    w_nor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, 180)
    w_nor.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    w_nor.set_editor_property("description", "SwissAlpineWaterRippleNormal")
    w_nor.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "T", "WindP", "VC"]))
    w_nor.set_editor_property("code", """
float3 toCam = CP - WP;
float distCm = max(length(toCam), 1.0);
float distM = distCm * 0.01;
float nDotV = saturate(toCam.z / distCm);
float grazingAA = smoothstep(0.03, 0.24, nDotV);

float windSpd = clamp(WindP.x, 0.0, 25.0);
float windNorm = saturate(windSpd / 18.0);
float windDir = WindP.y;
float isRiver = saturate(VC.b);
float2 flowDir = VC.rg * 2.0 - 1.0;
float flowLen = length(flowDir);
// Meteorological WindFromDeg -> waves travel downwind (-sin, cos in LV95/UE XY plane).
float2 windTravel = float2(-sin(windDir), cos(windDir));
float2 driftDir = (isRiver > 0.5 && flowLen > 0.1) ? (flowDir / flowLen) : windTravel;
float2 orthoDir = float2(-driftDir.y, driftDir.x);

float2 pM = WP.xy * 0.01;
float flowSpd = lerp(0.22 + windSpd * 0.14, 2.8 + windSpd * 0.12, isRiver);
float2 pFlow = pM - driftDir * (T * flowSpd);

// 4 irrational-ratio non-collinear wave trains eliminate periodic banding & moire
float2 d1 = normalize(driftDir * 0.85 + orthoDir * 0.52);
float2 d2 = normalize(driftDir * -0.46 + orthoDir * 0.89);
float2 d3 = normalize(driftDir * 0.28 - orthoDir * 0.96);
float2 d4 = normalize(driftDir * 0.94 - orthoDir * 0.34);

float ph1 = dot(pFlow, d1) * 0.82 + T * (0.9 + windSpd * 0.08);
float ph2 = dot(pFlow, d2) * 1.73 - T * (1.2 + windSpd * 0.11);
float ph3 = dot(pFlow, d3) * 3.41 + T * (1.8 + windSpd * 0.14);
float ph4 = dot(pFlow, d4) * 6.97 - T * (2.4 + windSpd * 0.17);

float fineFade  = saturate((85.0 - distM) / 65.0);
float midFade   = saturate((380.0 - distM) / 300.0);
float broadFade = saturate((1150.0 - distM) / 880.0);

float amp = clamp(0.015 + windSpd * 0.0125, 0.015, 0.24) * lerp(1.0, 1.40, isRiver) * grazingAA;
float2 grad = d1 * (cos(ph1) * 0.44 * broadFade)
            + d2 * (cos(ph2) * 0.30 * midFade)
            + d3 * (cos(ph3) * 0.16 * fineFade)
            + d4 * (cos(ph4) * 0.10 * fineFade);
grad *= amp;
return normalize(float3(-grad.x, -grad.y, 1.0));
""")
    must_connect_expr(wpos, "", w_nor, "WP")
    must_connect_expr(cpos, "", w_nor, "CP")
    must_connect_expr(time_n, "", w_nor, "T")
    must_connect_expr(wind_p, "", w_nor, "WindP")
    must_connect_expr(vcol, "", w_nor, "VC")
    must_connect_prop(w_nor, "", unreal.MaterialProperty.MP_NORMAL)

    # Glacial Alpine deep teal-blue water color + wind-driven lake whitecaps + river rapids + grazing roughness AA
    w_col = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -180)
    w_col.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    w_col.set_editor_property("description", "SwissAlpineWaterColorRough")
    w_col.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "T", "WindP", "VC"]))
    w_col.set_editor_property("code", """
float3 toCam = CP - WP;
float distCm = max(length(toCam), 1.0);
float distM = distCm * 0.01;
float nDotV = saturate(toCam.z / distCm);
float grazingAA = smoothstep(0.03, 0.24, nDotV);
float windSpd = clamp(WindP.x, 0.0, 25.0);
float windNorm = saturate(windSpd / 18.0);
float windDir = WindP.y;
float isRiver = saturate(VC.b);
float2 pM = WP.xy * 0.01;
float2 flowDir = VC.rg * 2.0 - 1.0;
float flowLen = length(flowDir);
float2 windTravel = float2(-sin(windDir), cos(windDir));
float2 driftDir = (isRiver > 0.5 && flowLen > 0.1) ? (flowDir / flowLen) : windTravel;
float2 orthoDir = float2(-driftDir.y, driftDir.x);

float2 pf = pM - driftDir * (T * lerp(0.55 + windSpd * 0.18, 2.4, isRiver));
float fWave = sin(pf.x * 1.4 + sin(pf.y * 0.9) * 1.5) * cos(pf.y * 1.8 - pf.x * 0.6);
float riverFoam = smoothstep(0.45, 0.85, fWave * 0.5 + 0.5) * isRiver * saturate((260.0 - distM) / 180.0) * 0.62;

// Wind-driven lake whitecaps & downwind Langmuir foam streaks (ramp cleanly from 5 m/s -> 15 m/s Beaufort 4-7!)
float capScale = dot(pf, driftDir);
float crossScale = dot(pf, orthoDir);
float capNoise = sin(capScale * 0.72 + sin(crossScale * 0.45) * 1.8) * cos(crossScale * 0.95 - capScale * 0.31);
float capDetail = sin(capScale * 1.9 + crossScale * 1.1) * 0.5 + 0.5;
float windMask = smoothstep(5.0, 15.0, windSpd);
float whitecaps = smoothstep(0.42, 0.84, capNoise * 0.55 + capDetail * 0.45)
                * windMask * (1.0 - isRiver) * saturate((650.0 - distM) / 480.0) * grazingAA * 0.72;
float streakFoam = smoothstep(0.76, 0.95, sin(crossScale * 0.42 + sin(capScale * 0.08) * 1.2) * 0.5 + 0.5)
                 * smoothstep(8.5, 17.5, windSpd) * (1.0 - isRiver) * saturate((900.0 - distM) / 650.0) * grazingAA * 0.30;
float foam = saturate(max(riverFoam, max(whitecaps, streakFoam)));

float depthVar = 0.5 + 0.5 * sin(pM.x * 0.045) * cos(pM.y * 0.052);
float3 deepLake = lerp(float3(0.018, 0.072, 0.112), float3(0.022, 0.062, 0.088), windNorm * 0.55);
float3 shallowLake = float3(0.036, 0.155, 0.180);
float3 baseWater = lerp(lerp(deepLake, shallowLake, depthVar * 0.50), float3(0.88, 0.93, 0.97), foam);

// Mirror-smooth calm lakes -> wind-roughened chop + grazing/distance AA to suppress TSR/SSR moire
float rough = lerp(0.035 + windNorm * 0.15, 0.13 + windNorm * 0.10, saturate(distM / 1200.0));
rough = max(rough, lerp(0.15, 0.0, smoothstep(0.04, 0.28, nDotV)));
rough = lerp(rough, 0.62, foam);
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
    spec.set_editor_property("r", 0.52) # Physical water IOR 1.33 -> F0 ~= 0.02 -> UE Specular ~0.25..0.52
    must_connect_prop(spec, "", unreal.MaterialProperty.MP_SPECULAR)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenV4] Upgraded anti-flicker opaque glacial Alpine water shader: {path}")


# ==============================================================================
# 2. UPGRADE M_SwissTerrainDetail (PRESERVE 10cm SWISSIMAGE + SKY-BOUNCE GI + WET BANK!)
# ==============================================================================
def upgrade_terrain_v4(mpc):
    mat, path = get_or_create_material("M_SwissTerrainDetail")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    # Normal maps sampled below are tangent-space, so keep tangent_space_normal enabled!
    mat.set_editor_property("tangent_space_normal", True)

    fn_sample = unreal.load_asset("/CesiumForUnreal/Materials/MaterialFunctions/MF_CesiumSampleRasterOverlay")
    fb_grass = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    rock_d   = unreal.load_asset("/Game/AlpenRide/Textures/rock_face_03/T_Diff")
    rock_n   = unreal.load_asset("/Game/AlpenRide/Textures/rock_face_03/T_Normal")
    grass_d  = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    grass_n  = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")
    soil_d   = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Diff")
    soil_n   = unreal.load_asset("/Game/AlpenRide/Textures/forest_floor/T_Normal")
    aerial_d = unreal.load_asset("/Game/AlpenRide/Textures/aerial_grass_rock/T_Diff")
    aerial_n = unreal.load_asset("/Game/AlpenRide/Textures/aerial_grass_rock/T_Normal")

    # Overlay0 = 10cm SWISSIMAGE Aerial Orthophoto
    ov0_call = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMaterialFunctionCall, -960, -680)
    ov0_call.set_material_function(fn_sample)
    ov0_tex = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureObjectParameter, -1380, -820)
    ov0_tex.set_editor_property("parameter_name", "Overlay0_Texture")
    if fb_grass:
        ov0_tex.texture = fb_grass
    ov0_ts = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVectorParameter, -1380, -660)
    ov0_ts.set_editor_property("parameter_name", "Overlay0_TranslationScale")
    ov0_ts.set_editor_property("default_value", unreal.LinearColor(0.0, 0.0, 1.0, 1.0))
    ov0_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionScalarParameter, -1380, -500)
    ov0_uv.set_editor_property("parameter_name", "Overlay0_TextureCoordinateIndex")
    ov0_uv.set_editor_property("default_value", 0.0)
    must_connect_expr(ov0_tex, "", ov0_call, "Texture")
    must_connect_expr(ov0_ts, "RGBA", ov0_call, "TranslationAndScale")
    must_connect_expr(ov0_uv, "", ov0_call, "TextureCoordinateIndex")

    # Overlay1 = Official swisstopo GIS Landcover PNG Mask
    ov1_call = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMaterialFunctionCall, -960, -360)
    ov1_call.set_material_function(fn_sample)
    ov1_tex = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureObjectParameter, -1380, -340)
    ov1_tex.set_editor_property("parameter_name", "Overlay1_Texture")
    if fb_grass:
        ov1_tex.texture = fb_grass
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
// Stochastic jittered cell offset breaks repeating meadow/rock tiling across broad Alpine slopes!
float2 cell = floor(WP.xy / 3800.0);
float2 rndOff = float2(
    frac(sin(dot(cell, float2(127.1, 311.7))) * 43758.5453),
    frac(sin(dot(cell + 17.3, float2(269.5, 183.3))) * 43758.5453)
) * 0.37;
float3 an = abs(WN);
float2 rockUV = ((an.x > an.y) ? float2(WP.y, WP.z) : float2(WP.x, WP.z)) * 0.00125 + rndOff * 0.15;
// Rotate grass UV by 17 deg so horizontal/vertical grid seams never align with orthophoto pixels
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
    soil_uv.set_editor_property("const_b", 0.72)
    must_connect_expr(grass_uv, "", soil_uv, "A")

    macro_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionMultiply, -820, 400)
    macro_uv.set_editor_property("const_b", 0.14)
    must_connect_expr(grass_uv, "", macro_uv, "A")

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
    albedo_hlsl.set_editor_property("description", "SwissStructurePreservingTerrainV4")
    albedo_hlsl.set_editor_property("inputs", make_custom_inputs([
        "WP", "CP", "WN", "OrthoCol", "LandcoverCol", "RockCol", "GrassCol", "SoilCol", "MacroCol", "SnowParams"
    ]))
    albedo_hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);

float n1 = frac(sin(dot(floor(WP.xy / 320.0), float2(127.1, 311.7))) * 43758.5453);
float nMacro = sin(WP.x * 0.00018) * cos(WP.y * 0.00021) + 0.5 * sin((WP.x + WP.y) * 0.00045);
float nMeadow = 0.5 + 0.5 * sin(WP.x * 0.0009 + sin(WP.y * 0.0007) * 2.2) * cos(WP.y * 0.0008);
float strata = 0.86 + 0.28 * sin(WP.z * 0.016 + sin(WP.x * 0.0035) * 2.4);

// 0. Crisp 10cm SWISSIMAGE Aerial Orthophoto (PRESERVE real parcel borders, hedges, farm tracks & shadows!)
float3 rawOrtho = pow(max(OrthoCol.rgb, 0.001), 1.06) * 1.04;
float orthoLum = dot(rawOrtho, float3(0.299, 0.587, 0.114));
float maxC = max(rawOrtho.r, max(rawOrtho.g, rawOrtho.b));
float minC = min(rawOrtho.r, min(rawOrtho.g, rawOrtho.b));
float chroma = maxC - minC;

// Decode Official swisstopo GIS Landcover PNG (Overlay1) with subtle edge noise breakup (eliminates 10-40m stair-steps!)
float edgeBreakup = (frac(sin(dot(floor(WP.xy / 350.0), float2(91.7, 241.3))) * 43758.5453) - 0.5) * 0.22;
float hasGis = smoothstep(0.45, 0.65, LandcoverCol.a);
float gisForest    = smoothstep(0.18, 0.82, saturate(LandcoverCol.r + edgeBreakup)) * hasGis;
float gisUrbanRoad = saturate(LandcoverCol.g) * hasGis;
float gisRockScree = smoothstep(0.70, 0.92, LandcoverCol.b + edgeBreakup * 0.5) * hasGis;
float gisWater     = smoothstep(0.28, 0.44, LandcoverCol.b) * smoothstep(0.74, 0.58, LandcoverCol.b) * hasGis;
float gisWaterEdge = smoothstep(0.06, 0.28, LandcoverCol.b) * smoothstep(0.68, 0.40, LandcoverCol.b) * hasGis;
float gisOpenField = hasGis * saturate(1.0 - max(gisForest, max(gisUrbanRoad, max(gisRockScree, gisWater))));

// Fallback color-heuristics beyond z=12 Overlay1 coverage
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

// 1. Structure-Preserving Summer Swiss Meadow Grading (KEEPS 100% of real 10cm SWISSIMAGE field lines & tracks!)
// Detect winter/tan dry-grass patches in rawOrtho and gently re-hue them to lush Swiss summer clover/hay
// while keeping luminance contrast (boundaries, tractor tracks, tree shadows) completely razor-sharp!
float dryTan = smoothstep(-0.02, 0.09, rawOrtho.r - rawOrtho.g * 0.96) * notRedRoof * notBrightSnow;
float3 summerMeadowTarget = lerp(float3(0.145, 0.245, 0.082), float3(0.195, 0.270, 0.096), nMeadow);
float3 relitMeadow = summerMeadowTarget * clamp(orthoLum * 2.55, 0.28, 1.55);
float3 gradedField = lerp(rawOrtho * float3(0.88, 1.06, 0.80), relitMeadow, 0.36 + dryTan * 0.32);

// 2. Lush Summer Swiss Beech & Spruce Woodland Floor/Canopy (preserves real tree-crown luminance structure!)
float canopyDome = 0.5 + 0.5 * sin(WP.x * 0.0042 + sin(WP.y * 0.0038) * 2.1) * cos(WP.y * 0.0036);
float3 woodlandTint = lerp(float3(0.055, 0.118, 0.042), float3(0.115, 0.198, 0.068), canopyDome) * clamp(orthoLum * 2.4, 0.30, 1.40);
float3 forestCol = lerp(rawOrtho * float3(0.72, 1.02, 0.68), woodlandTint, 0.54);

float3 ortho = rawOrtho;
ortho = lerp(ortho, gradedField, openFieldMask * (1.0 - urbanMask) * 0.85);
ortho = lerp(ortho, forestCol, forestMask * (1.0 - urbanMask) * 0.88);
ortho = lerp(ortho, float3(0.05, 0.16, 0.22), gisWater * 0.55);

// Subtle wet pebble/soil shoreline bank along water edges!
float wetShore = gisWaterEdge * (1.0 - gisWater) * gentleLand;
ortho = lerp(ortho, ortho * float3(0.62, 0.60, 0.55), wetShore * 0.65);

// 3. Multi-Scale 4K Ground Micro-Detail (turf/soil grain out to 620m!)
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

// Rich foreground meadow turf blend (matches our 3D grass base tint so tufts merge seamlessly!)
float3 sageTurfTint = lerp(float3(0.30, 0.50, 0.19), float3(0.40, 0.59, 0.23), nMeadow);
float3 richNear = lerp(soilTex * float3(0.50, 0.49, 0.46), grassTex * sageTurfTint, vegMask);
detailed = lerp(detailed, lerp(detailed, richNear, 0.48), nearFade * (1.0 - urbanMask * 0.92));

// 4. Steep Alpine Granite Cliffs & GIS Rock/Scree extended out to 8 km panoramas!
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

// 5. Live Swiss Winter Mountain Snowline (MPC_AlpenWeather.SnowParams) + blue-noise-style hash micro-glints
float snowLineZ = SnowParams.x;
float snowAmount = saturate(SnowParams.y);
float wetness = saturate(SnowParams.z);

float altAboveSnowCm = (WP.z - snowLineZ) + nMacro * 5500.0 + (n1 - 0.5) * 1800.0;
float altSnow = smoothstep(-2500.0, 12500.0, altAboveSnowCm);
float slopeSnow = smoothstep(0.44, 0.08, slope + nMacro * 0.05);
float snowMask = saturate(altSnow * slopeSnow * snowAmount);

float3 sCell = floor(WP / 14.0);
float sHash = frac(sin(dot(sCell, float3(127.1, 311.7, 74.7))) * 43758.5453);
float glint = step(0.965, sHash) * saturate((85.0 - distM) / 65.0) * 0.35;
float3 snowCol = float3(0.86, 0.90, 0.96) + float3(0.45, 0.48, 0.55) * glint;
finalCol = lerp(finalCol, snowCol, snowMask);
finalRough = lerp(finalRough, 0.40 - glint * 0.25, snowMask);

finalCol *= lerp(1.0, 0.68, wetness * (1.0 - snowMask));
finalRough = lerp(finalRough, 0.24, wetness * (1.0 - snowMask));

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

    # Optional fallback sky-hemisphere GI fill (0.0 under Hardware Ray-Traced Lumen so shadow valleys keep real contrast)
    if SKY_BOUNCE_FILL > 0.0:
        sky_fill = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 160, -440)
        sky_fill.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
        sky_fill.set_editor_property("description", "TerrainSkyHemisphereBounceV4")
        sky_fill.set_editor_property("inputs", make_custom_inputs(["BaseCol", "WN", "SnowP"]))
        sky_fill.set_editor_property("code", f"""
float daylight = 1.0 - saturate(SnowP.w);
float skyVis = lerp(0.55, 1.0, saturate(WN.z));
return BaseCol.rgb * float3(0.088, 0.104, 0.125) * {SKY_BOUNCE_FILL:.3f} * daylight * skyVis;
""")
        must_connect_expr(col_rgb, "", sky_fill, "BaseCol")
        must_connect_expr(wnor, "", sky_fill, "WN")
        must_connect_expr(snow_param, "", sky_fill, "SnowP")
        must_connect_prop(sky_fill, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    nor_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 560)
    nor_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    nor_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "WN", "RockNor", "GrassNor", "SoilNor", "MacroNor"]))
    nor_hlsl.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float slope = 1.0 - saturate(WN.z);
float cliffFade = saturate((8000.0 - distM) / 3500.0);
float cliffMask = smoothstep(0.12, 0.28, slope) * cliffFade;
float nearFade = saturate((190.0 - distM) / 135.0);
float macroFade = saturate((2400.0 - distM) / 1500.0);

// Smooth triplanar power-4 weighting replaces hard X/Y cliff normal switching seams!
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
    unreal.log(f"[AlpenV4] Upgraded structure-preserving + sky-bounce terrain shader: {path}")


# ==============================================================================
# 3. UPGRADE M_SwissBuildings3D (4 ARCHETYPES + GROUND DOORS + CORNER MASKING!)
# ==============================================================================
def upgrade_buildings_v4(mpc):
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

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1450, -320)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1450, -180)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -1450, -40)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1450, 100)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")
    region_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1450, 240)
    region_p.set_editor_property("collection", mpc)
    region_p.set_editor_property("parameter_name", "RegionParams")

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

    facade = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -200, -180)
    facade.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    facade.set_editor_property("description", "SwissMultiArchetypeBuildingsV4")
    facade.set_editor_property("inputs", make_custom_inputs([
        "WP", "CP", "WN", "StuccoCol", "RoofCol", "RoofAO", "StoneCol", "SnowP", "RegionP"
    ]))
    facade.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float distSoft = smoothstep(320.0, 1250.0, distM);
float altM = RegionP.x + WP.z * 0.01;
bool isAlpineZone = (altM >= 900.0 && altM < 1650.0);
bool isHighAlpine = (altM >= 1650.0);

float2 bCell = floor(WP.xy / 1800.0);
float seed  = frac(sin(dot(bCell, float2(127.1, 311.7))) * 43758.5453);
float seed2 = frac(sin(dot(bCell, float2(269.5, 183.3))) * 43758.5453);
float seed3 = frac(sin(dot(bCell, float2(419.2, 371.9))) * 43758.5453);
float grimeN = 0.5 + 0.5 * sin(WP.x * 0.004 + sin(WP.y * 0.005) * 1.7) * cos(WP.z * 0.006);

// 1. Regional Swiss Roofs
if (WN.z > 0.34)
{
    float3 roofTint;
    if (isHighAlpine)      roofTint = (seed > 0.35) ? float3(0.24, 0.25, 0.27) : float3(0.32, 0.30, 0.28);
    else if (isAlpineZone) roofTint = (seed > 0.38) ? float3(0.21, 0.22, 0.24) : float3(0.38, 0.23, 0.17);
    else
    {
        roofTint = float3(0.46, 0.24, 0.16);
        if (seed > 0.68)      roofTint = float3(0.20, 0.21, 0.23); // Modern charcoal flat/slate roof
        else if (seed > 0.40) roofTint = float3(0.35, 0.21, 0.15);
    }
    float tileAO = lerp(0.55, 1.06, clamp(RoofAO.r, 0.2, 1.0));
    float3 rCol = pow(max(RoofCol, 0.001), 1.10) * roofTint * tileAO * lerp(0.84, 1.06, grimeN);
    float rLum = dot(rCol, float3(0.30, 0.59, 0.11));
    rCol = lerp(rCol, float3(rLum, rLum, rLum * 1.04), distSoft * 0.38);
    float roofRough = (seed > 0.55 || isAlpineZone || isHighAlpine) ? 0.60 : 0.74;

    float aboveSnow = smoothstep(-2000.0, 10000.0, WP.z - SnowP.x) * saturate(SnowP.y);
    float roofSnow = aboveSnow * smoothstep(0.34, 0.65, WN.z) * 0.92;
    rCol = lerp(rCol, float3(0.87, 0.91, 0.97), roofSnow);
    roofRough = lerp(roofRough, 0.42, roofSnow);
    return float4(rCol, roofRough);
}

// 2. Curved farm silos / round towers
float curv = length(fwidth(WN.xy));
if (curv > 0.012)
{
    float band = 0.90 + 0.10 * sin(WP.z * 0.08);
    float3 siloCol = lerp(StuccoCol * float3(0.68, 0.68, 0.65), StoneCol * 0.74, 0.35) * band * lerp(0.82, 1.04, grimeN);
    return float4(siloCol, 0.88);
}

// 3. Four Authentic Swiss Building Archetypes!
//   Arch 0: Traditional Mittelland Stucco + Shutters
//   Arch 1: Modern Lake Zurich / Suburban Concrete & Ribbon-Glazing Apartment (32% of Mittelland!)
//   Arch 2: Weathered Rural Timber Barn / Farmhouse (18% of Mittelland — vertical aged boards, barn doors!)
//   Arch 3: Alpine Larch Chalet / High-Alpine Engadin Thick Stone
int arch = 0;
if (isHighAlpine || (isAlpineZone && seed > 0.32)) arch = 3;
else if (seed > 0.68) arch = 1;
else if (seed > 0.50 && seed < 0.68) arch = 2;

bool xMajor = abs(WN.x) > abs(WN.y);
float uCoord = (xMajor ? WP.y : WP.x) + seed3 * 240.0;
float vCoord = WP.z;

// Ground-floor differentiation relative to rider/road elevation band!
float hAboveRoadCm = WP.z - (RegionP.y - RegionP.x) * 100.0;
bool isGroundFloor = (hAboveRoadCm < 290.0);

float storyH = (arch == 1) ? 305.0 : (isHighAlpine ? 305.0 : (315.0 + seed2 * 35.0));
float bayW   = (arch == 1) ? 380.0 : ((arch == 2) ? 420.0 : (265.0 + seed3 * 55.0));
float2 winIdx = floor(float2(uCoord / bayW, vCoord / storyH));
float wHash = frac(sin(dot(winIdx + bCell * 7.3, float2(127.1, 311.7))) * 43758.5453);
float fu = frac(uCoord / bayW);
float fv = frac(vCoord / storyH);

// Corner-margin guard: suppress windows right at sharp wall-normal edges so windows never get sliced in half!
bool nearCorner = (curv > 0.003);

float3 baseCol;
float rough = 0.85;

if (arch == 2)
{
    // Rural Swiss weathered grey-brown vertical timber barn boards (Bollingen / Mittelland farms!)
    float board = 0.74 + 0.26 * smoothstep(0.06, 0.20, frac(uCoord / 18.0));
    float grain = 0.88 + 0.12 * sin(vCoord * 0.035 + floor(uCoord / 18.0) * 4.7);
    float3 barnCol = (seed2 > 0.45) ? float3(0.28, 0.24, 0.20) : float3(0.36, 0.26, 0.18);
    baseCol = barnCol * board * grain * lerp(0.86, 1.06, StuccoCol.r);
    rough = 0.88;
}
else if (arch == 1)
{
    // Modern Swiss Mittelland concrete / warm crisp white apartment block
    float3 modTint = (seed2 < 0.35) ? float3(0.94, 0.94, 0.92)
                   : ((seed2 < 0.70) ? float3(0.84, 0.83, 0.80) : float3(0.92, 0.89, 0.84));
    baseCol = saturate(pow(max(StuccoCol, 0.001), 0.96) * modTint * lerp(0.90, 1.04, grimeN));
    rough = 0.82;
}
else if (arch == 3 && !isHighAlpine)
{
    // Sun-tanned Alpine larch horizontal log planks
    float plank = 0.78 + 0.22 * smoothstep(0.08, 0.22, frac(vCoord / 21.0));
    float woodVar = 0.90 + 0.10 * sin(uCoord * 0.012 + floor(vCoord / 21.0) * 3.1);
    float3 larchCol = (seed2 > 0.5) ? float3(0.40, 0.25, 0.15) : float3(0.32, 0.21, 0.14);
    baseCol = larchCol * plank * woodVar * lerp(0.88, 1.08, StuccoCol.r);
    rough = 0.84;
}
else if (isHighAlpine)
{
    float3 stoneBase = lerp(StoneCol * float3(0.88, 0.87, 0.84), StuccoCol * float3(1.10, 1.08, 1.02), (seed > 0.42) ? 0.72 : 0.22);
    baseCol = saturate(stoneBase * lerp(0.86, 1.04, grimeN));
    rough = 0.90;
}
else
{
    float3 wallTint = float3(1.12, 1.09, 1.02);
    if (seed < 0.16)      wallTint = float3(1.08, 1.09, 1.10); // Cool Swiss chalk white
    else if (seed < 0.34) wallTint = float3(1.14, 1.06, 0.92); // Warm ochre cream
    else                  wallTint = float3(1.04, 1.02, 0.96); // Soft sand stucco
    baseCol = saturate(pow(max(StuccoCol, 0.001), 0.96) * wallTint * lerp(0.88, 1.05, grimeN));
}

// Ground-contact plinth & foundation AO darkening (anchors buildings firmly into terrain!)
float plinthAO = smoothstep(-20.0, 110.0, hAboveRoadCm);
baseCol *= lerp(0.68, 1.0, plinthAO);

// Concrete/stone floor slab bands & balconies
if (arch == 1 && (fv < 0.14 || fv > 0.94))
{
    // Modern Swiss horizontal concrete slab & frosted glass balcony balustrade!
    float3 slabCol = (fv < 0.14) ? float3(0.58, 0.59, 0.60) : float3(0.46, 0.47, 0.48);
    return float4(slabCol * lerp(0.75, 1.0, plinthAO), 0.76);
}
if (arch != 1 && fv < 0.045) return float4(StoneCol * 0.62, 0.88);
if (arch == 3 && !isHighAlpine && fv >= 0.045 && fv < 0.21)
{
    float baluster = smoothstep(0.32, 0.48, abs(frac(uCoord / 18.0) - 0.5));
    float topRail = smoothstep(0.18, 0.21, fv);
    return float4(lerp(float3(0.28, 0.17, 0.10), float3(0.46, 0.30, 0.18), max(baluster * 0.75, topRail)), 0.80);
}
if (fv > 0.94) baseCol *= lerp(0.72, 1.0, (1.0 - fv) / 0.06);

// Ground-floor entrance doorway / garage bay / barn gate (prevents bedroom windows sitting in dirt!)
if (isGroundFloor && !nearCorner)
{
    if (arch == 2 && wHash > 0.55 && fu > 0.18 && fu < 0.82 && fv < 0.82)
    {
        // Large dark recessed timber barn door!
        float brace = (abs(fu - 0.50) < 0.025) ? 0.65 : 1.0;
        return float4(float3(0.14, 0.11, 0.08) * brace, 0.88);
    }
    if (arch != 2 && wHash > 0.72 && fu > 0.32 && fu < 0.68 && fv < 0.76)
    {
        // Ground-floor Swiss entrance door / recessed dark wood or anthracite door frame
        bool dFrame = (fu < 0.36 || fu > 0.64 || fv > 0.71);
        return float4(dFrame ? float3(0.55, 0.55, 0.54) : float3(0.16, 0.15, 0.14), dFrame ? 0.68 : 0.55);
    }
}

// Archetype-specific fenestration (windows!)
if (nearCorner) return float4(baseCol, rough);

if (arch == 1)
{
    // Modern Swiss wide horizontal ribbon windows with slim anthracite mullions!
    bool inModWin = (wHash > 0.12) && (fu > 0.08 && fu < 0.92 && fv > 0.24 && fv < 0.86);
    bool inModFrame = (wHash > 0.12) && (fu > 0.06 && fu < 0.94 && fv > 0.21 && fv < 0.89);
    if (inModWin)
    {
        bool mullion = (abs(fu - 0.36) < 0.012) || (abs(fu - 0.64) < 0.012);
        if (mullion) return float4(float3(0.16, 0.17, 0.19), 0.38);
        float3 V = normalize(CP - WP);
        float fres = pow(1.0 - saturate(abs(dot(V, WN))), 3.0);
        float3 glassCol = lerp(float3(0.05, 0.07, 0.09), float3(0.32, 0.42, 0.52), fres * 0.65);
        return float4(glassCol, 0.04);
    }
    if (inModFrame) return float4(float3(0.18, 0.19, 0.21), 0.44);
    return float4(baseCol, rough);
}

if (arch == 2)
{
    // Rural barn: only occasional small dark hayloft openings (NO suburban shutter wallpaper!)
    bool inLoft = (wHash > 0.62) && (fu > 0.36 && fu < 0.64 && fv > 0.38 && fv < 0.72);
    if (inLoft) return float4(float3(0.04, 0.04, 0.04), 0.82);
    return float4(baseCol, rough);
}

float winMargin = isHighAlpine ? 0.33 : 0.29;
bool hasWin = (wHash > 0.24);
bool inWin = hasWin && (fu > winMargin && fu < (1.0 - winMargin) && fv > 0.28 && fv < 0.76);
bool inFrame = hasWin && (fu > (winMargin - 0.035) && fu < (1.0 - winMargin + 0.035) && fv > 0.24 && fv < 0.80);
bool inSill = hasWin && (fu > (winMargin - 0.06) && fu < (1.0 - winMargin + 0.06) && fv > 0.20 && fv <= 0.24);
bool inSillShadow = hasWin && (fu > (winMargin - 0.05) && fu < (1.0 - winMargin + 0.05) && fv > 0.14 && fv <= 0.20);
bool inShutter = hasWin && ((fu > 0.11 && fu <= (winMargin - 0.035)) || (fu >= (1.0 - winMargin + 0.035) && fu < 0.89)) && (fv > 0.25 && fv < 0.79);

if (inWin)
{
    bool muntin = (abs(fu - 0.50) < 0.015) || (abs(fv - 0.52) < 0.018);
    if (muntin) return float4(float3(0.78, 0.78, 0.76), 0.46);

    float3 V = normalize(CP - WP);
    float vU = xMajor ? V.y : V.x;
    float vN = max(0.28, abs(dot(V, WN)));
    float fres = pow(1.0 - saturate(vN), 3.0);
    float2 pUV = float2((fu - winMargin) / (1.0 - 2.0 * winMargin), (fv - 0.28) / 0.48);
    float2 roomUV = pUV - float2(vU, V.z) * (0.28 / vN);

    float revealAO = smoothstep(0.0, 0.16, pUV.x) * smoothstep(1.0, 0.84, pUV.x) * smoothstep(1.0, 0.78, pUV.y);
    float3 roomWall = lerp(float3(0.04, 0.05, 0.06), float3(0.11, 0.10, 0.09), saturate(roomUV.y * 0.8));
    float blindLine = 0.52 + frac(wHash * 9.7) * 0.38;
    if (wHash > 0.55 && pUV.y > blindLine)
    {
        roomWall = lerp(roomWall, float3(0.28, 0.27, 0.25), 0.75);
    }
    float3 glassOut = lerp(roomWall * lerp(0.35, 1.0, revealAO), float3(0.30, 0.40, 0.50), fres * 0.48);
    return float4(glassOut, 0.04);
}
if (inFrame)
{
    float frameAO = (fv > 0.76) ? 0.64 : 0.94;
    return float4(float3(0.78, 0.78, 0.76) * frameAO, 0.55);
}
if (inSill) return float4(StoneCol * 0.74, 0.80);
if (inSillShadow) baseCol *= lerp(1.0, 0.62, (fv - 0.14) / 0.06);
if (inShutter && seed2 > 0.34 && !isHighAlpine)
{
    float3 shutCol = (seed > 0.35) ? float3(0.10, 0.21, 0.13) : ((seed > 0.18) ? float3(0.28, 0.12, 0.10) : float3(0.22, 0.23, 0.25));
    float slats = 0.74 + 0.26 * sin(fv * 105.0);
    return float4(shutCol * slats, 0.68);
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
    must_connect_expr(region_p, "", facade, "RegionP")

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

    em_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -120, 140)
    em_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    em_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "WN", "SnowP", "RegionP", "FacadeRGB"]))
    em_hlsl.set_editor_property("code", f"""
float nightGlow = saturate(SnowP.w);
float daylight = 1.0 - nightGlow;
float isWall = smoothstep(0.36, 0.16, abs(WN.z));
float3 skyFill = FacadeRGB * float3(0.135, 0.148, 0.168) * {SKY_BOUNCE_FILL:.3f} * daylight * isWall;
if (nightGlow < 0.01 || WN.z > 0.34) return skyFill;

float2 bCell = floor(WP.xy / 1800.0);
float seed  = frac(sin(dot(bCell, float2(127.1, 311.7))) * 43758.5453);
float seed2 = frac(sin(dot(bCell + 19.3, float2(269.5, 183.3))) * 43758.5453);
float seed3 = frac(sin(dot(bCell + 41.7, float2(419.2, 371.9))) * 43758.5453);
float absEleM = RegionP.x + WP.z * 0.01;
bool isAlpineZone = (absEleM > 820.0);
bool isHighAlpine = (absEleM > 1420.0);
int arch = 0;
if (isHighAlpine || (isAlpineZone && seed > 0.32)) arch = 3;
else if (seed > 0.68) arch = 1;
else if (seed > 0.50 && seed < 0.68) arch = 2;
if (arch == 2) return skyFill; // Barns stay dark at night!

// Match daytime window grid math exactly (including seed3 offset, dynamic storyH/bayW!)
float uCoord = ((abs(WN.x) > abs(WN.y)) ? WP.y : WP.x) + seed3 * 240.0;
float vCoord = WP.z;
float storyH = (arch == 1) ? 305.0 : (isHighAlpine ? 305.0 : (315.0 + seed2 * 35.0));
float bayW   = (arch == 1) ? 380.0 : (265.0 + seed3 * 55.0);
float2 winIdx = floor(float2(uCoord / bayW, vCoord / storyH));
float fu = frac(uCoord / bayW);
float fv = frac(vCoord / storyH);
bool inWin = (arch == 1)
    ? (fu > 0.08 && fu < 0.92 && fv > 0.24 && fv < 0.86)
    : (fu > 0.29 && fu < 0.71 && fv > 0.28 && fv < 0.76);
if (!inWin) return skyFill;
float h = frac(sin(dot(winIdx + bCell * 7.3, float2(127.1, 311.7))) * 43758.5453);
if (h < 0.62) return skyFill;
float3 warmCol = lerp(float3(1.0, 0.56, 0.20), float3(1.0, 0.78, 0.42), frac(h * 7.3));
return skyFill + warmCol * lerp(0.60, 1.05, fv) * nightGlow * 2.1;
""")
    must_connect_expr(wpos, "", em_hlsl, "WP")
    must_connect_expr(wnor, "", em_hlsl, "WN")
    must_connect_expr(snow_p, "", em_hlsl, "SnowP")
    must_connect_expr(region_p, "", em_hlsl, "RegionP")
    must_connect_expr(b_col, "", em_hlsl, "FacadeRGB")
    must_connect_prop(em_hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    bnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 560)
    bnor.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    bnor.set_editor_property("inputs", make_custom_inputs(["WN", "StuccoN", "RoofN", "StoneN", "Rough"]))
    bnor.set_editor_property("code", """
if (WN.z > 0.34) return normalize(float3(RoofN.xy * 1.4, RoofN.z));
// Keep window glazing mirror-flat instead of applying stucco/stone bump across glass panes!
if (Rough < 0.14) return float3(0.0, 0.0, 1.0);
return normalize(lerp(StuccoN, StoneN, 0.25));
""")
    must_connect_expr(wnor, "", bnor, "WN")
    must_connect_expr(s_snor, "", bnor, "StuccoN")
    must_connect_expr(s_rnor, "", bnor, "RoofN")
    must_connect_expr(s_stnor, "", bnor, "StoneN")
    must_connect_expr(b_rgh, "", bnor, "Rough")
    must_connect_prop(bnor, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenV4] Upgraded 4-archetype Swiss architecture shader: {path}")


# ==============================================================================
# 4. BIOME ROAD SHOULDERS (URBAN CURB + ALPINE GRANITE) & ENHANCED ASPHALT
# ==============================================================================
def build_road_shoulder_and_asphalt_v4(mpc):
    gravel_d = unreal.load_asset("/Game/AlpenRide/Textures/gravel_road/T_Diff")
    gravel_n = unreal.load_asset("/Game/AlpenRide/Textures/gravel_road/T_Normal")
    gravel_r = unreal.load_asset("/Game/AlpenRide/Textures/gravel_road/T_Roughness")
    stucco_d = unreal.load_asset("/Game/AlpenRide/Textures/white_stucco/T_Diff")
    stucco_n = unreal.load_asset("/Game/AlpenRide/Textures/white_stucco/T_Normal")
    stone_d  = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Diff")
    stone_n  = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Normal")

    # 4a. M_SwissUrbanCurb (granite Swiss Randstein + grey paved sidewalk!)
    mat, path = get_or_create_material("M_SwissUrbanCurb")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -740, -100)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -740, 100)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -740, 260)
    snow_p.set_editor_property("collection", mpc); snow_p.set_editor_property("parameter_name", "SnowParams")
    sd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, -200)
    sd.texture = stucco_d; must_connect_expr(tc, "", sd, "UVs")
    sn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, 140)
    sn.texture = stucco_n; sn.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(tc, "", sn, "UVs")
    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -140)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["Tex", "UV", "WP", "SnowP"]))
    hlsl.set_editor_property("code", """
// Light grey Swiss granite curbstone (Randstein) along inner edge + paved concrete sidewalk!
float isCurb = smoothstep(0.32, 0.16, UV.x);
float joint = 0.86 + 0.14 * smoothstep(0.02, 0.07, abs(frac(UV.y * 0.5) - 0.5));
float3 graniteCurb = Tex.rgb * float3(0.62, 0.63, 0.62) * joint;
float3 sidewalk = Tex.rgb * float3(0.46, 0.47, 0.48);
float3 col = lerp(sidewalk, graniteCurb, isCurb);
float wet = saturate(SnowP.z);
col *= lerp(1.0, 0.58, wet * 0.75);
float r = lerp(0.84, 0.28, wet * 0.8);
return float4(col, r);
""")
    must_connect_expr(sd, "", hlsl, "Tex")
    must_connect_expr(tc, "", hlsl, "UV")
    must_connect_expr(wpos, "", hlsl, "WP")
    must_connect_expr(snow_p, "", hlsl, "SnowP")
    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -200)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_BASE_COLOR)
    mr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -40)
    mr.set_editor_property("r", False); mr.set_editor_property("g", False); mr.set_editor_property("b", False); mr.set_editor_property("a", True)
    must_connect_expr(hlsl, "", mr, ""); must_connect_prop(mr, "", unreal.MaterialProperty.MP_ROUGHNESS)
    must_connect_prop(sn, "", unreal.MaterialProperty.MP_NORMAL)
    if SKY_BOUNCE_FILL > 0.0:
        uem = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 140, -380)
        uem.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
        uem.set_editor_property("inputs", make_custom_inputs(["C", "SnowP"]))
        uem.set_editor_property("code", f"return C.rgb * float3(0.08, 0.095, 0.115) * {SKY_BOUNCE_FILL:.3f} * (1.0 - saturate(SnowP.w));")
        must_connect_expr(mc, "", uem, "C"); must_connect_expr(snow_p, "", uem, "SnowP")
        must_connect_prop(uem, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenV4] Created urban Swiss curb/sidewalk material: {path}")

    # 4b. M_SwissAlpineShoulder (crushed alpine granite gravel & stone kerb for Gotthard/Susten!)
    mat, path = get_or_create_material("M_SwissAlpineShoulder")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -740, -100)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -740, 100)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -740, 260)
    snow_p.set_editor_property("collection", mpc); snow_p.set_editor_property("parameter_name", "SnowParams")
    gd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, -200)
    gd.texture = gravel_d if gravel_d else stone_d; must_connect_expr(tc, "", gd, "UVs")
    gn = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, 140)
    gn.texture = gravel_n if gravel_n else stone_n; gn.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(tc, "", gn, "UVs")
    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -140)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["Tex", "WP", "SnowP"]))
    hlsl.set_editor_property("code", """
// Desaturate gravel_road texture into cool Swiss Alpine Gotthard granite gravel & stone kerb!
float3 rawG = pow(max(Tex.rgb, 0.001), 1.04);
float lumG = dot(rawG, float3(0.299, 0.587, 0.114));
float3 col = lerp(float3(lumG, lumG, lumG), rawG, 0.14) * float3(0.92, 0.94, 0.97);
float aboveSnow = smoothstep(-1800.0, 9000.0, WP.z - SnowP.x) * saturate(SnowP.y);
col = lerp(col, float3(0.86, 0.90, 0.96), aboveSnow * 0.85);
float wet = saturate(SnowP.z);
col *= lerp(1.0, 0.62, wet * (1.0 - aboveSnow));
float r = lerp(lerp(0.90, 0.34, wet), 0.44, aboveSnow);
return float4(col, r);
""")
    must_connect_expr(gd, "", hlsl, "Tex"); must_connect_expr(wpos, "", hlsl, "WP"); must_connect_expr(snow_p, "", hlsl, "SnowP")
    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -200)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_BASE_COLOR)
    mr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -40)
    mr.set_editor_property("r", False); mr.set_editor_property("g", False); mr.set_editor_property("b", False); mr.set_editor_property("a", True)
    must_connect_expr(hlsl, "", mr, ""); must_connect_prop(mr, "", unreal.MaterialProperty.MP_ROUGHNESS)
    must_connect_prop(gn, "", unreal.MaterialProperty.MP_NORMAL)
    if SKY_BOUNCE_FILL > 0.0:
        aem = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 140, -380)
        aem.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
        aem.set_editor_property("inputs", make_custom_inputs(["C", "SnowP"]))
        aem.set_editor_property("code", f"return C.rgb * float3(0.08, 0.095, 0.115) * {SKY_BOUNCE_FILL:.3f} * (1.0 - saturate(SnowP.w));")
        must_connect_expr(mc, "", aem, "C"); must_connect_expr(snow_p, "", aem, "SnowP")
        must_connect_prop(aem, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenV4] Created alpine granite gravel shoulder material: {path}")

    # 4c. Upgrade M_SwissGrass (rural verge skirt: natural weathered earth-gravel lip + sage meadow blend instead of neon green!)
    leafy_d = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    leafy_n = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")
    mat, path = get_or_create_material("M_SwissGrass")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -740, -100)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -740, 100)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -740, 260)
    snow_p.set_editor_property("collection", mpc); snow_p.set_editor_property("parameter_name", "SnowParams")
    ld = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, -240)
    ld.texture = leafy_d; must_connect_expr(tc, "", ld, "UVs")
    gd2 = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, -40)
    gd2.texture = gravel_d if gravel_d else stone_d; must_connect_expr(tc, "", gd2, "UVs")
    ln = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -460, 180)
    ln.texture = leafy_n; ln.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(tc, "", ln, "UVs")
    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -140)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["GrassTex", "GravelTex", "UV", "WP", "SnowP"]))
    hlsl.set_editor_property("code", """
// 25% weathered gravel/earth road lip fading organically into natural Swiss sage meadow (no neon green stripe!)
float nEdge = 0.5 + 0.5 * sin(WP.x * 0.011 + WP.y * 0.013) * cos(WP.y * 0.009 - WP.x * 0.008);
float gravelLip = smoothstep(0.38 + nEdge * 0.22, 0.04, UV.x);
float3 meadowCol = pow(max(GrassTex.rgb, 0.001), 1.06) * float3(0.46, 0.62, 0.28);
float3 gravelCol = pow(max(GravelTex.rgb, 0.001), 1.04) * float3(0.68, 0.66, 0.60);
float3 col = lerp(meadowCol, gravelCol, gravelLip * 0.78);
float aboveSnow = smoothstep(-2000.0, 9500.0, WP.z - SnowP.x) * saturate(SnowP.y);
col = lerp(col, float3(0.86, 0.90, 0.96), aboveSnow * 0.85);
return float4(col, lerp(0.88, 0.44, aboveSnow));
""")
    must_connect_expr(ld, "", hlsl, "GrassTex"); must_connect_expr(gd2, "", hlsl, "GravelTex")
    must_connect_expr(tc, "", hlsl, "UV"); must_connect_expr(wpos, "", hlsl, "WP"); must_connect_expr(snow_p, "", hlsl, "SnowP")
    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -200)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_BASE_COLOR)
    mr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 140, -40)
    mr.set_editor_property("r", False); mr.set_editor_property("g", False); mr.set_editor_property("b", False); mr.set_editor_property("a", True)
    must_connect_expr(hlsl, "", mr, ""); must_connect_prop(mr, "", unreal.MaterialProperty.MP_ROUGHNESS)
    must_connect_prop(ln, "", unreal.MaterialProperty.MP_NORMAL)
    if SKY_BOUNCE_FILL > 0.0:
        gem = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, 140, -380)
        gem.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
        gem.set_editor_property("inputs", make_custom_inputs(["C", "SnowP"]))
        gem.set_editor_property("code", f"return C.rgb * float3(0.08, 0.095, 0.115) * {SKY_BOUNCE_FILL:.3f} * (1.0 - saturate(SnowP.w));")
        must_connect_expr(mc, "", gem, "C"); must_connect_expr(snow_p, "", gem, "SnowP")
        must_connect_prop(gem, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenV4] Upgraded natural gravel-lip rural verge material: {path}")


# ==============================================================================
# 5. SOFT TRANSLUCENT SNOW / RAIN SPRITES + PROCEDURAL 5K MILKY WAY SKY DOME
# ==============================================================================
def build_weather_fx_materials_v4(mpc):
    # 5a. M_AlpineSnowflake (soft radial bokeh snow crystal — zero opaque white balls!)
    mat, path = get_or_create_material("M_AlpineSnowflake")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_TRANSLUCENT)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    mat.set_editor_property("two_sided", True)
    set_ism_nanite_flags(mat, nanite=False)
    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -520, 0)
    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, 0)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["UV"]))
    hlsl.set_editor_property("code", """
float2 d = (UV - 0.5) * 2.0;
float r2 = dot(d, d);
float alpha = exp(-r2 * 2.6) * smoothstep(1.0, 0.22, r2) * 0.90;
float3 col = float3(2.8, 3.0, 3.4);
return float4(col, alpha);
""")
    must_connect_expr(tc, "", hlsl, "UV")
    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 60, -80)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    ma = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 60, 80)
    ma.set_editor_property("r", False); ma.set_editor_property("g", False); ma.set_editor_property("b", False); ma.set_editor_property("a", True)
    must_connect_expr(hlsl, "", ma, ""); must_connect_prop(ma, "", unreal.MaterialProperty.MP_OPACITY)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)

    # 5b. M_AlpineRainStreak (tapered translucent motion-stretched rain droplet!)
    mat, path = get_or_create_material("M_AlpineRainStreak")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_TRANSLUCENT)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    mat.set_editor_property("two_sided", True)
    set_ism_nanite_flags(mat, nanite=False)
    tc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -520, 0)
    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, 0)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    hlsl.set_editor_property("inputs", make_custom_inputs(["UV"]))
    hlsl.set_editor_property("code", """
float2 d = (UV - 0.5) * 2.0;
float streak = exp(-d.x * d.x * 26.0 - d.y * d.y * 2.4) * smoothstep(1.0, 0.2, abs(d.y)) * 0.42;
float3 col = float3(0.72, 0.84, 1.02);
return float4(col, streak);
""")
    must_connect_expr(tc, "", hlsl, "UV")
    mc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 60, -80)
    mc.set_editor_property("r", True); mc.set_editor_property("g", True); mc.set_editor_property("b", True); mc.set_editor_property("a", False)
    must_connect_expr(hlsl, "", mc, ""); must_connect_prop(mc, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    ma = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 60, 80)
    ma.set_editor_property("r", False); ma.set_editor_property("g", False); ma.set_editor_property("b", False); ma.set_editor_property("a", True)
    must_connect_expr(hlsl, "", ma, ""); must_connect_prop(ma, "", unreal.MaterialProperty.MP_OPACITY)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)

    # 5c. M_AlpineNightSkyDome (deep indigo alpine night sky + 5K-sharp twinkling spectral starfield + Milky Way + Moon!)
    mat, path = get_or_create_material("M_AlpineNightSkyDome")
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    mat.set_editor_property("two_sided", True)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -740, -160)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -740, -20)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -740, 120)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -740, 260)
    snow_p.set_editor_property("collection", mpc); snow_p.set_editor_property("parameter_name", "SnowParams")

    sky = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, 0)
    sky.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    sky.set_editor_property("description", "AlpineMilkyWayNightDomeV4")
    sky.set_editor_property("inputs", make_custom_inputs(["WP", "CP", "T", "SnowP"]))
    sky.set_editor_property("code", """
float3 D = normalize(WP - CP);
float el = saturate(D.z);
float nightAmt = saturate(SnowP.w);

// 1. Deep moonlit Swiss Alpine indigo sky gradient (never harsh RGB 0,0,0!)
float3 horizonCol = float3(0.012, 0.020, 0.044);
float3 zenithCol  = float3(0.003, 0.006, 0.016);
float3 skyCol = lerp(horizonCol, zenithCol, pow(el, 0.50));

// 2. Soft tilted Milky Way galactic band sweeping NE -> SW across the Swiss Alps!
float3 mwAxis = normalize(float3(0.55, -0.68, 0.48));
float mwLat = abs(dot(D, mwAxis));
float mwBand = exp(-mwLat * mwLat * 14.0) * smoothstep(0.02, 0.25, el);
float mwDust = 0.55 + 0.45 * sin(D.x * 9.0 + D.y * 7.0) * cos(D.z * 11.0 - D.x * 6.0);
float mwRift = 1.0 - 0.50 * exp(-mwLat * mwLat * 95.0) * (0.5 + 0.5 * sin(D.x * 16.0 - D.y * 14.0));
skyCol += float3(0.036, 0.048, 0.084) * mwBand * mwDust * mwRift;

// 3. Two-tier astronomical pinpoint procedural starfield (razor-sharp 1-2px stars, NEVER polka-dot blobs!)
float az = atan2(D.y, D.x);
float elev = asin(clamp(D.z, -1.0, 1.0));
float2 sph = float2(az / 6.283185 + 0.5, elev / 1.570796);
float horizFade = smoothstep(0.03, 0.16, el);

// Layer A: Crisp 1st-3rd magnitude constellation stars (spectral blue-white / warm gold-amber!)
float2 gA = sph * float2(520.0, 145.0);
float2 cA = floor(gA);
float2 fA = frac(gA);
float hA1 = frac(sin(dot(cA, float2(127.1, 311.7))) * 43758.5453);
float hA2 = frac(sin(dot(cA, float2(269.5, 183.3))) * 43758.5453);
float hA3 = frac(sin(dot(cA, float2(419.2, 371.9))) * 43758.5453);
if (hA1 > 0.955)
{
    float2 pA = float2(0.22 + 0.56 * hA2, 0.22 + 0.56 * hA3);
    float dA = length(fA - pA);
    float mag = pow(saturate((hA1 - 0.955) / 0.045), 1.5);
    float twinkle = 0.82 + 0.18 * sin(T * (1.8 + hA2 * 3.5) + hA3 * 25.0);
    float starA = exp(-dA * dA * 290.0) * (1.1 + mag * 3.6) * twinkle;
    float3 specCol = (hA3 < 0.35) ? float3(0.75, 0.88, 1.0)
                   : ((hA3 < 0.75) ? float3(1.0, 0.98, 0.94) : float3(1.0, 0.82, 0.62));
    skyCol += specCol * starA * horizFade;
}

// Layer B: Delicate fine alpine starfield + dense Milky Way dust stars!
float2 gB = sph * float2(1200.0, 340.0);
float2 cB = floor(gB);
float2 fB = frac(gB);
float hB1 = frac(sin(dot(cB, float2(113.5, 271.9))) * 43758.5453);
float hB2 = frac(sin(dot(cB, float2(341.7, 197.3))) * 43758.5453);
float threshB = lerp(0.94, 0.80, mwBand);
if (hB1 > threshB)
{
    float2 pB = float2(0.24 + 0.52 * hB2, 0.24 + 0.52 * frac(hB1 * 17.3));
    float dB = length(fB - pB);
    float starB = exp(-dB * dB * 360.0) * (0.45 + 1.15 * frac(hB2 * 13.7));
    skyCol += float3(0.86, 0.92, 1.0) * starB * horizFade;
}

// 4. Luminous Alpine Full Moon + atmospheric halo in SSW sky!
float3 moonDir = normalize(float3(-0.42, 0.56, 0.58));
float mDot = dot(D, moonDir);
float moonDisc = smoothstep(0.99945, 0.99972, mDot);
float maria = 0.82 + 0.18 * sin(D.x * 165.0 + D.y * 120.0) * cos(D.z * 180.0 - D.x * 95.0);
float moonHalo = pow(saturate(mDot), 90.0) * 0.28 + pow(saturate(mDot), 10.0) * 0.035;
skyCol += float3(0.45, 0.58, 0.85) * moonHalo;
skyCol = lerp(skyCol, float3(5.8, 6.2, 7.0) * maria, moonDisc);

return skyCol * nightAmt;
""")
    must_connect_expr(wpos, "", sky, "WP")
    must_connect_expr(cpos, "", sky, "CP")
    must_connect_expr(time_n, "", sky, "T")
    must_connect_expr(snow_p, "", sky, "SnowP")
    must_connect_prop(sky, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenV4] Created soft bokeh snow/rain & procedural 5K Milky Way sky dome materials!")


# ==============================================================================
# 6. VEHICLE, STREETLIGHT, LEITPFOSTEN, CYCLIST & COCKPIT PBR MATERIALS
# ==============================================================================
def build_vehicle_furniture_cyclist_materials(mpc):
    # Vehicle metallic clearcoat paints & components (realistic clearcoat dielectric/metal balance + daylight sky fill!)
    m_silver = make_solid_pbr("M_VehPaintSilver",     (0.68, 0.71, 0.75), rough=0.22, metal=0.34, clearcoat=True, mpc=mpc, sky_bounce=0.14)
    m_dark   = make_solid_pbr("M_VehPaintAnthracite", (0.14, 0.16, 0.19), rough=0.20, metal=0.32, clearcoat=True, mpc=mpc, sky_bounce=0.14)
    m_white  = make_solid_pbr("M_VehPaintWhite",      (0.88, 0.89, 0.90), rough=0.24, metal=0.06, clearcoat=True, mpc=mpc, sky_bounce=0.15)
    m_blue   = make_solid_pbr("M_VehPaintAlpineBlue", (0.12, 0.28, 0.54), rough=0.20, metal=0.32, clearcoat=True, mpc=mpc, sky_bounce=0.14)
    m_posty  = make_solid_pbr("M_VehPostYellow",      (0.98, 0.74, 0.03), rough=0.22, metal=0.08, clearcoat=True, mpc=mpc, sky_bounce=0.16)
    m_postr  = make_solid_pbr("M_VehPostRed",         (0.82, 0.06, 0.08), rough=0.26, metal=0.06, clearcoat=True, mpc=mpc, sky_bounce=0.14)
    m_glass  = make_solid_pbr("M_VehGlass",           (0.08, 0.13, 0.18), rough=0.04, metal=0.12, spec=0.98, clearcoat=True, mpc=mpc, sky_bounce=0.18)
    m_trim   = make_solid_pbr("M_VehTrimDark",        (0.06, 0.065, 0.072), rough=0.68, metal=0.05, mpc=mpc, sky_bounce=0.10)
    m_alloy  = make_solid_pbr("M_VehAlloyRim",        (0.78, 0.80, 0.82), rough=0.22, metal=0.65, mpc=mpc, sky_bounce=0.14)
    m_tire   = make_solid_pbr("M_VehTireRubber",      (0.04, 0.04, 0.045), rough=0.84, metal=0.0, mpc=mpc, sky_bounce=0.08)
    m_head   = make_solid_pbr("M_VehHeadlight",       (0.98, 0.96, 0.90), rough=0.10, metal=0.0, emissive=(16.0, 14.5, 11.2))
    m_tail   = make_solid_pbr("M_VehTaillight",       (0.85, 0.03, 0.02), rough=0.16, metal=0.0, emissive=(8.5, 0.40, 0.22))

    # Swiss Leitpfosten materials (white body, charcoal top band, bright retro-reflective orange/white cat's eye!)
    m_lp_w = make_solid_pbr("M_LeitpfostenWhite", (0.92, 0.93, 0.92), rough=0.45, metal=0.0, mpc=mpc, sky_bounce=0.12)
    m_lp_b = make_solid_pbr("M_LeitpfostenBlack", (0.04, 0.04, 0.045), rough=0.55, metal=0.0)
    m_lp_r = make_solid_pbr("M_LeitpfostenReflector", (0.98, 0.44, 0.03), rough=0.15, metal=0.1, emissive=(3.2, 1.35, 0.18))

    # Streetlight pole + dusk/night auto-glowing warm 3000K Swiss streetlamp luminaire!
    m_pole = make_solid_pbr("M_StreetlightPole", (0.58, 0.61, 0.65), rough=0.36, metal=0.58, mpc=mpc, sky_bounce=0.14)
    mat_sl, path_sl = get_or_create_material("M_StreetlightLuminaire")
    mat_sl.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat_sl.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    set_ism_nanite_flags(mat_sl, nanite=True)
    sp = mat_lib.create_material_expression(mat_sl, unreal.MaterialExpressionCollectionParameter, -520, 0)
    sp.set_editor_property("collection", mpc); sp.set_editor_property("parameter_name", "SnowParams")
    bc = mat_lib.create_material_expression(mat_sl, unreal.MaterialExpressionConstant3Vector, -520, -160)
    bc.set_editor_property("constant", unreal.LinearColor(0.88, 0.86, 0.82, 1.0))
    must_connect_prop(bc, "", unreal.MaterialProperty.MP_BASE_COLOR)
    em_sl = mat_lib.create_material_expression(mat_sl, unreal.MaterialExpressionCustom, -220, 40)
    em_sl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    em_sl.set_editor_property("inputs", make_custom_inputs(["SnowP"]))
    em_sl.set_editor_property("code", "return float3(18.0, 12.5, 5.8) * smoothstep(0.15, 0.65, SnowP.w);")
    must_connect_expr(sp, "", em_sl, "SnowP")
    must_connect_prop(em_sl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    mat_lib.recompile_material(mat_sl)
    eal.save_asset(path_sl, only_if_is_dirty=False)

    # Cyclist & Aero Bike parametric PBR masters
    make_param_pbr_master("M_CyclistJersey",   (0.84, 0.05, 0.08), rough=0.80, metal=0.0,  clearcoat=False, weave_scale=18.0, mpc=mpc)
    make_param_pbr_master("M_CyclistBibs",     (0.06, 0.065, 0.075), rough=0.76, metal=0.0, clearcoat=False, weave_scale=22.0, mpc=mpc)
    make_param_pbr_master("M_CyclistSkin",     (0.82, 0.62, 0.48), rough=0.58, metal=0.0,  clearcoat=False, weave_scale=0.0, mpc=mpc)
    make_param_pbr_master("M_BikeCarbonFrame", (0.055, 0.06, 0.068), rough=0.16, metal=0.15, clearcoat=True, weave_scale=32.0, mpc=mpc)
    make_param_pbr_master("M_BikeChromeMetal", (0.78, 0.80, 0.84), rough=0.22, metal=0.78, clearcoat=False, weave_scale=0.0, mpc=mpc)
    make_param_pbr_master("M_HelmetGloss",     (0.92, 0.93, 0.94), rough=0.14, metal=0.05, clearcoat=True, weave_scale=0.0, mpc=mpc)
    m_bar_tape = make_solid_pbr("M_CockpitBarTape", (0.045, 0.048, 0.055), rough=0.86, metal=0.0, mpc=mpc, sky_bounce=0.08)
    m_hood     = make_solid_pbr("M_CockpitBrakeHood", (0.032, 0.034, 0.038), rough=0.72, metal=0.0, mpc=mpc, sky_bounce=0.08)
    m_gps_bez  = make_solid_pbr("M_CockpitGpsBezel", (0.045, 0.050, 0.058), rough=0.32, metal=0.18, mpc=mpc, sky_bounce=0.10)
    m_carbon   = unreal.load_asset(f"{DEST_MAT}/M_BikeCarbonFrame")
    m_metal    = unreal.load_asset(f"{DEST_MAT}/M_BikeChromeMetal")
    m_guard    = unreal.load_asset(f"{DEST_MAT}/M_SwissGuardrail")
    m_stone    = unreal.load_asset(f"{DEST_MAT}/M_SwissStoneWall")
    m_sky_dome = unreal.load_asset(f"{DEST_MAT}/M_AlpineNightSkyDome")
    m_snow     = unreal.load_asset(f"{DEST_MAT}/M_AlpineSnowflake")

    return {
        "BodyPaint": m_silver, "PostYellow": m_posty, "PostRed": m_postr,
        "Glass": m_glass, "TrimDark": m_trim, "AlloyRim": m_alloy,
        "TireRubber": m_tire, "Headlight": m_head, "Taillight": m_tail,
        "WhiteBody": m_lp_w, "BlackBand": m_lp_b, "ReflectorOrange": m_lp_r,
        "GuardrailSteel": m_guard, "PoleSteel": m_pole, "LuminaireGlow": mat_sl,
        "StoneWall": m_stone, "KmGranite": m_lp_w, "NightSky": m_sky_dome,
        "PrecipSprite": m_snow, "Carbon": m_carbon, "BarTape": m_bar_tape,
        "BrakeHood": m_hood, "MetalLever": m_metal, "GpsBezel": m_gps_bez,
        "Silver": m_silver, "Dark": m_dark, "White": m_white, "Blue": m_blue,
    }


def bind_slots_on_mesh(mesh, mat_map, overrides=None):
    if not mesh:
        return
    mats = mesh.get_editor_property("static_materials")
    bound_names = []
    for idx, sm in enumerate(mats):
        sname = str(sm.get_editor_property("material_slot_name"))
        chosen = None
        if overrides and sname in overrides:
            chosen = overrides[sname]
        elif sname in mat_map:
            chosen = mat_map[sname]
        else:
            for k, v in mat_map.items():
                if k.lower() in sname.lower():
                    chosen = v
                    break
        if chosen:
            # CRITICAL: Use mesh.set_material(idx, chosen) — mutating FStaticMaterial copies in Python does NOT persist!
            mesh.set_material(idx, chosen)
            actual = mesh.get_material(idx)
            bound_names.append(f"{idx}:{sname}->{actual.get_name() if actual else 'None'}")
    eal.save_asset(mesh.get_path_name().split(".")[0], only_if_is_dirty=False)
    unreal.log(f"[AlpenV4] Bound {mesh.get_name()} slots: {bound_names}")


def configure_v4_foliage_and_trees():
    """Enables Nanite + binds rich sunlit Swiss meadow & lush European Beech tints onto newly imported V4 CC0 flora!"""
    rgba_master = unreal.load_asset(f"{DEST_MAT}/M_AlpenFoliageRGBA")
    opaque_master = unreal.load_asset(f"{DEST_MAT}/M_AlpenFoliageOpaque")

    # Dedicated black-keyed alpha cutout master for Poly Haven 1K glTF packs that store leaves on black JPG backgrounds!
    bk_mat, bk_path = get_or_create_material("M_AlpenFoliageBlackKey")
    bk_mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_MASKED)
    bk_mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_TWO_SIDED_FOLIAGE)
    bk_mat.set_editor_property("two_sided", True)
    bk_mat.set_editor_property("opacity_mask_clip_value", 0.30)
    set_ism_nanite_flags(bk_mat, nanite=True)
    fb_leaf = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Diff")
    fb_lnor = unreal.load_asset("/Game/AlpenRide/Textures/leafy_grass/T_Normal")
    bk_alb = mat_lib.create_material_expression(bk_mat, unreal.MaterialExpressionTextureSampleParameter2D, -640, -240)
    bk_alb.set_editor_property("parameter_name", "AlbedoTex")
    if fb_leaf:
        bk_alb.texture = fb_leaf
    bk_nor = mat_lib.create_material_expression(bk_mat, unreal.MaterialExpressionTextureSampleParameter2D, -640, 140)
    bk_nor.set_editor_property("parameter_name", "NormalTex")
    bk_nor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    if fb_lnor:
        bk_nor.texture = fb_lnor
    bk_tint = mat_lib.create_material_expression(bk_mat, unreal.MaterialExpressionVectorParameter, -640, -440)
    bk_tint.set_editor_property("parameter_name", "TintColor")
    bk_tint.set_editor_property("default_value", unreal.LinearColor(0.75, 0.94, 0.52, 1.0))
    bk_hlsl = mat_lib.create_material_expression(bk_mat, unreal.MaterialExpressionCustom, -240, -200)
    bk_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    bk_hlsl.set_editor_property("inputs", make_custom_inputs(["Tex", "Tint"]))
    bk_hlsl.set_editor_property("code", """
float maxC = max(Tex.r, max(Tex.g, Tex.b));
float mask = smoothstep(0.025, 0.075, maxC);
float3 col = Tex.rgb * Tint.rgb;
return float4(col, mask);
""")
    must_connect_expr(bk_alb, "RGBA", bk_hlsl, "Tex")
    must_connect_expr(bk_tint, "", bk_hlsl, "Tint")
    bk_rgb = mat_lib.create_material_expression(bk_mat, unreal.MaterialExpressionComponentMask, 40, -260)
    bk_rgb.set_editor_property("r", True); bk_rgb.set_editor_property("g", True); bk_rgb.set_editor_property("b", True); bk_rgb.set_editor_property("a", False)
    must_connect_expr(bk_hlsl, "", bk_rgb, ""); must_connect_prop(bk_rgb, "", unreal.MaterialProperty.MP_BASE_COLOR)
    bk_a = mat_lib.create_material_expression(bk_mat, unreal.MaterialExpressionComponentMask, 40, -100)
    bk_a.set_editor_property("r", False); bk_a.set_editor_property("g", False); bk_a.set_editor_property("b", False); bk_a.set_editor_property("a", True)
    must_connect_expr(bk_hlsl, "", bk_a, ""); must_connect_prop(bk_a, "", unreal.MaterialProperty.MP_OPACITY_MASK)
    bk_sss = mat_lib.create_material_expression(bk_mat, unreal.MaterialExpressionMultiply, 40, 40)
    bk_sss.set_editor_property("const_b", 0.55)
    must_connect_expr(bk_rgb, "", bk_sss, "A"); must_connect_prop(bk_sss, "", unreal.MaterialProperty.MP_SUBSURFACE_COLOR)
    bk_r = mat_lib.create_material_expression(bk_mat, unreal.MaterialExpressionConstant, 40, 160)
    bk_r.set_editor_property("r", 0.62); must_connect_prop(bk_r, "", unreal.MaterialProperty.MP_ROUGHNESS)
    must_connect_prop(bk_nor, "", unreal.MaterialProperty.MP_NORMAL)
    mat_lib.recompile_material(bk_mat)
    eal.save_asset(bk_path, only_if_is_dirty=False)

    # Warm up existing grass MIs slightly so 3D grass merges seamlessly with M_SwissTerrainDetail (kills dark polka-dot pop!)
    for mi_name, tint in [
        ("MI_Grass1", (0.86, 1.06, 0.56)),
        ("MI_Grass2", (0.80, 1.02, 0.52)),
        ("MI_OrchardLeaves", (0.76, 0.96, 0.50)),
    ]:
        mi_path = f"{DEST_INST}/{mi_name}"
        if eal.does_asset_exist(mi_path):
            mi = unreal.load_asset(mi_path)
            if mi:
                mat_lib.set_material_instance_vector_parameter_value(mi, "TintColor", unreal.LinearColor(tint[0], tint[1], tint[2], 1.0))
                mat_lib.update_material_instance(mi)
                eal.save_asset(mi_path, only_if_is_dirty=False)

    def make_mi(name, parent, diff_tex, nor_tex, tint):
        if not parent or not diff_tex:
            return None
        path = f"{DEST_INST}/{name}"
        mi = unreal.load_asset(path) if eal.does_asset_exist(path) else asset_tools.create_asset(
            name, DEST_INST, unreal.MaterialInstanceConstant, unreal.MaterialInstanceConstantFactoryNew()
        )
        mi.set_editor_property("parent", parent)
        mat_lib.set_material_instance_texture_parameter_value(mi, "AlbedoTex", diff_tex)
        if nor_tex:
            mat_lib.set_material_instance_texture_parameter_value(mi, "NormalTex", nor_tex)
        mat_lib.set_material_instance_vector_parameter_value(mi, "TintColor", unreal.LinearColor(tint[0], tint[1], tint[2], 1.0))
        mat_lib.update_material_instance(mi)
        eal.save_asset(path, only_if_is_dirty=False)
        return mi

    # Create rich lush European Beech canopy MI from tree_small_02's verified RGBA PNG leaf texture!
    beech_diff = unreal.load_asset("/Game/AlpenRide/Foliage/tree_small_02/tree_small_02_1k/Textures/tree_small_02_leaves_diff-tree_small_02_leaves_alpha")
    beech_nor  = unreal.load_asset("/Game/AlpenRide/Foliage/tree_small_02/tree_small_02_1k/Textures/tree_small_02_leaves_nor_gl")
    if beech_diff and rgba_master:
        make_mi("MI_BeechCanopyLeaves", rgba_master, beech_diff, beech_nor, (0.58, 0.88, 0.38))

    sm_subsys = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem)

    def enable_nanite_and_ism(asset_dir, nanite=True, leaf_tint=None, bark_tint=(0.90, 0.88, 0.84), use_black_key=False, preserve_area=True):
        if not eal.does_directory_exist(asset_dir):
            return
        assets = eal.list_assets(asset_dir, recursive=True)
        textures = [unreal.load_asset(a) for a in assets if isinstance(unreal.load_asset(a), unreal.Texture2D)]
        leaf_parent = bk_mat if use_black_key else rgba_master
        for a in assets:
            obj = unreal.load_asset(a)
            if isinstance(obj, unreal.StaticMesh):
                if nanite:
                    try:
                        ns = sm_subsys.get_nanite_settings(obj) if sm_subsys else obj.get_editor_property("nanite_settings")
                        ns.set_editor_property("enabled", True)
                        if preserve_area:
                            if hasattr(ns, "shape_preservation") and hasattr(unreal, "NaniteShapePreservation"):
                                ns.set_editor_property("shape_preservation", unreal.NaniteShapePreservation.PRESERVE_AREA)
                            else:
                                ns.set_editor_property("preserve_area", True)
                        if sm_subsys:
                            sm_subsys.set_nanite_settings(obj, ns, apply_changes=True)
                        else:
                            obj.set_editor_property("nanite_settings", ns)
                    except Exception as ex:
                        unreal.log_warning(f"[AlpenV4] Nanite settings warning on {a}: {ex}")
                # Re-bind leaf / foliage slots using mesh.set_material(idx, mi) so changes persist!
                if leaf_tint is not None:
                    mats = obj.get_editor_property("static_materials")
                    for idx, sm in enumerate(mats):
                        sname = str(sm.get_editor_property("material_slot_name")).lower()
                        if any(w in sname for w in ("leave", "leaf", "twig", "foliage", "grass", "shrub")):
                            diff_t = next((t for t in textures if ("diff" in t.get_name().lower() and any(w in t.get_name().lower() for w in ("leave", "leaf", "twig", "grass", "shrub")))), None)
                            if not diff_t:
                                diff_t = next((t for t in textures if "diff" in t.get_name().lower()), None)
                            nor_t = next((t for t in textures if "nor" in t.get_name().lower() and any(w in t.get_name().lower() for w in ("leave", "leaf", "twig", "grass", "shrub"))), None)
                            if not nor_t:
                                nor_t = next((t for t in textures if "nor" in t.get_name().lower()), None)
                            if diff_t and leaf_parent:
                                tag = os.path.basename(asset_dir)
                                mi = make_mi(f"MI_{tag}_Leaves", leaf_parent, diff_t, nor_t, leaf_tint)
                                if mi:
                                    obj.set_material(idx, mi)
                        elif any(w in sname for w in ("trunk", "bark", "branch")):
                            diff_t = next((t for t in textures if "diff" in t.get_name().lower() and any(w in t.get_name().lower() for w in ("trunk", "bark", "branch"))), None)
                            nor_t = next((t for t in textures if "nor" in t.get_name().lower() and any(w in t.get_name().lower() for w in ("trunk", "bark", "branch"))), None)
                            if diff_t and opaque_master:
                                tag = os.path.basename(asset_dir)
                                mi = make_mi(f"MI_{tag}_Bark", opaque_master, diff_t, nor_t, bark_tint)
                                if mi:
                                    obj.set_material(idx, mi)
                b = obj.get_bounding_box()
                unreal.log(f"[AlpenV4] Configured mesh {a} (nanite={nanite}, preserve_area={preserve_area}) Bounds Min=({b.min.x:.1f},{b.min.y:.1f},{b.min.z:.1f}) Max=({b.max.x:.1f},{b.max.y:.1f},{b.max.z:.1f})")
                eal.save_asset(a.split(".")[0], only_if_is_dirty=False)
            elif isinstance(obj, unreal.MaterialInterface):
                if isinstance(obj, unreal.Material):
                    set_ism_nanite_flags(obj, nanite=nanite)
                    mat_lib.recompile_material(obj)
                    eal.save_asset(a.split(".")[0], only_if_is_dirty=False)

    # CRITICAL: Enable Nanite preserve_area=True on ALL existing Swiss tree packs so distant broadleaf/conifer leaves NEVER collapse into bare winter branches!
    for tree_dir in (
        "/Game/AlpenRide/Foliage/fir_tree_01",
        "/Game/AlpenRide/Foliage/fir_sapling_medium",
        "/Game/AlpenRide/Foliage/pine_tree_01",
        "/Game/AlpenRide/Foliage/island_tree_01",
        "/Game/AlpenRide/Foliage/island_tree_02",
        "/Game/AlpenRide/Foliage/tree_small_02",
    ):
        enable_nanite_and_ism(tree_dir, nanite=True, leaf_tint=None, preserve_area=True)

    # Bind crisp black-keyed alpha masks onto JPG-backed V4 Poly Haven foliage packs!
    enable_nanite_and_ism("/Game/AlpenRide/Foliage/jacaranda_tree", nanite=True, leaf_tint=(0.48, 0.96, 0.34), use_black_key=True, preserve_area=True)
    enable_nanite_and_ism("/Game/AlpenRide/Foliage/pine_sapling_medium", nanite=True, leaf_tint=(0.68, 0.88, 0.56), use_black_key=True, preserve_area=True)
    enable_nanite_and_ism("/Game/AlpenRide/Foliage/grass_bermuda_01", nanite=False, leaf_tint=(0.82, 1.04, 0.54), use_black_key=True, preserve_area=False)
    enable_nanite_and_ism("/Game/AlpenRide/Foliage/shrub_01", nanite=False, leaf_tint=(0.66, 0.92, 0.46), use_black_key=True, preserve_area=False)
    enable_nanite_and_ism("/Game/AlpenRide/Foliage/shrub_04", nanite=False, leaf_tint=(0.64, 0.90, 0.44), use_black_key=True, preserve_area=False)
    enable_nanite_and_ism("/Game/AlpenRide/Foliage/boulder_01", nanite=True, leaf_tint=None, preserve_area=False)
    enable_nanite_and_ism("/Game/AlpenRide/Foliage/rock_moss_set_01", nanite=True, leaf_tint=None, preserve_area=False)


def main():
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather!")

    unreal.log("[AlpenV4] === Step 1: Importing lossless 4K gravel_road textures ===")
    gravel_dir = os.path.join(TEX4K_ROOT, "gravel_road")
    def _pick_tex(stem):
        p_png = os.path.join(gravel_dir, f"{stem}.png")
        return p_png if os.path.exists(p_png) else os.path.join(gravel_dir, f"{stem}.jpg")
    import_texture(_pick_tex("diff"),  "/Game/AlpenRide/Textures/gravel_road", "T_Diff")
    import_texture(_pick_tex("nor"),   "/Game/AlpenRide/Textures/gravel_road", "T_Normal", is_normal=True)
    import_texture(_pick_tex("rough"), "/Game/AlpenRide/Textures/gravel_road", "T_Roughness", is_linear=True)
    import_texture(_pick_tex("ao"),    "/Game/AlpenRide/Textures/gravel_road", "T_AO", is_linear=True)

    unreal.log("[AlpenV4] === Step 2: Importing V4 CC0 Poly Haven foliage & boulders ===")
    for mid in ("grass_bermuda_01", "shrub_01", "shrub_04", "jacaranda_tree", "pine_sapling_medium", "boulder_01", "rock_moss_set_01"):
        import_gltf_model(mid, "1k")

    unreal.log("[AlpenV4] === Step 3: Upgrading core V4 shaders ===")
    upgrade_alpine_water_v4(mpc)
    upgrade_terrain_v4(mpc)
    upgrade_buildings_v4(mpc)
    build_road_shoulder_and_asphalt_v4(mpc)
    build_weather_fx_materials_v4(mpc)
    mat_map = build_vehicle_furniture_cyclist_materials(mpc)

    unreal.log("[AlpenV4] === Step 4: Importing & binding sculpted V4 StaticMeshes ===")
    for obj_name in (
        "SM_SwissSedan.obj",
        "SM_SwissVan.obj",
        "SM_SwissPostBus.obj",
        "SM_SwissLeitpfosten.obj",
        "SM_SwissGuardrailBeam.obj",
        "SM_SwissGuardrailPost.obj",
        "SM_SwissStreetlight.obj",
        "SM_SwissStoneParapet.obj",
        "SM_SwissKmStone.obj",
        "SM_AlpineNightSkyDome.obj",
        "SM_PrecipQuad.obj",
        "SM_AeroCockpit.obj",
    ):
        mesh = import_obj_mesh(obj_name)
        overrides = None
        if obj_name == "SM_SwissVan.obj":
            overrides = {"BodyPaint": mat_map["White"]}
        bind_slots_on_mesh(mesh, mat_map, overrides=overrides)

    unreal.log("[AlpenV4] === Step 5: Configuring Nanite & lush Swiss tints on V4 flora ===")
    configure_v4_foliage_and_trees()

    unreal.log("[AlpenV4] === ALL V4 ASSETS & SHADERS BUILT AND SAVED SUCCESSFULLY! ===")


if __name__ == "__main__":
    main()
