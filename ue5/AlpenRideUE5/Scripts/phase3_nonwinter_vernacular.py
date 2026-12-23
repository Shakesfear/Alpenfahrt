"""
Non-Winter Phase 3 (Months 7-8) UE5 Asset & Shader Pipeline:
  1. Upgrades M_SwissBuildings3D (preserving live GWR Wangen shader + Winter Phase 2 aspect roof snow & cozy
     overcast windows) to add vivid summer/spring Swiss chalet balcony & window-sill geranium flowerboxes!
  2. Creates M_StreetlampGroundPool (translucent unlit warm 2900K light pool gated by SnowParams.w NightGlow).
  3. Imports & binds all 5 CC0 Swiss vernacular props:
     - SM_SwissVillageFountain (granite Dorfbrunnen + bronze spout + sparkling water)
     - SM_SwissPostAutoShelter (anthracite/glass shelter + PostAuto yellow fascia + H-totem)
     - SM_SwissWanderwegPost   (galvanized pole + yellow Wanderweg / Bergwanderweg fingerboards)
     - SM_SwissOrtstafelSign   (blue Swiss cantonal village entry Ortstafel)
     - SM_SwissMaiensassBarn   (weathered larch Alpine pasture hay barn on stone plinth)

Run via UnrealEditor-Cmd.exe with -AllowCommandletRendering.
"""
import os
import unreal

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))
RAW_MESH_DIR = os.path.join(PROJECT_DIR, "RawAssets", "ProceduralMeshes")
DEST_MAT = "/Game/AlpenRide/Materials"
DEST_MESH = "/Game/AlpenRide/Meshes"
DEST_TEX = "/Game/AlpenRide/Textures"

eal = unreal.EditorAssetLibrary
mat_lib = unreal.MaterialEditingLibrary
asset_tools = unreal.AssetToolsHelpers.get_asset_tools()


def must_connect_expr(src, src_pin, dst, dst_pin):
    if not mat_lib.connect_material_expressions(src, src_pin, dst, dst_pin):
        raise RuntimeError(f"Failed connect_material_expressions({src.get_name()}.{src_pin} -> {dst.get_name()}.{dst_pin})")


def must_connect_prop(src, src_pin, prop):
    if not mat_lib.connect_material_property(src, src_pin, prop):
        raise RuntimeError(f"Failed connect_material_property({src.get_name()}.{src_pin} -> {prop})")


def make_custom_inputs(names):
    out = []
    for n in names:
        inp = unreal.CustomInput()
        inp.set_editor_property("input_name", n)
        out.append(inp)
    return out


def make_simple_pbr(name, rgb, rough=0.55, metal=0.0, emissive=None, blend_translucent=False, opacity=1.0):
    path = f"{DEST_MAT}/{name}"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset(name, DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_TRANSLUCENT if blend_translucent else unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("two_sided", blend_translucent)
    try:
        mat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass
    c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -300, -140)
    c.set_editor_property("constant", unreal.LinearColor(rgb[0], rgb[1], rgb[2], 1.0))
    must_connect_prop(c, "", unreal.MaterialProperty.MP_BASE_COLOR)
    r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -300, 0)
    r.set_editor_property("r", rough)
    must_connect_prop(r, "", unreal.MaterialProperty.MP_ROUGHNESS)
    if metal > 0.0:
        m = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -300, 90)
        m.set_editor_property("r", metal)
        must_connect_prop(m, "", unreal.MaterialProperty.MP_METALLIC)
    if emissive is not None:
        e = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -300, 180)
        e.set_editor_property("constant", unreal.LinearColor(emissive[0], emissive[1], emissive[2], 1.0))
        must_connect_prop(e, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    if blend_translucent:
        op = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -300, 260)
        op.set_editor_property("r", opacity)
        must_connect_prop(op, "", unreal.MaterialProperty.MP_OPACITY)
    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    return mat


def upgrade_buildings_with_geraniums():
    """
    Patches apply_gwr_wangen_shader.py in-memory with BOTH:
      - Preserved Winter Phase 2 aspect roof snow & cozy overcast winter window glow
      - New Non-Winter Phase 3 Swiss chalet & historic window-sill red/pink geranium flowerboxes!
    """
    gwr_script = os.path.join(SCRIPT_DIR, "apply_gwr_wangen_shader.py")
    with open(gwr_script, "r", encoding="utf-8") as f:
        src = f.read()

    # 1. Inject WinterParams + WinterSunDir + NonWinterParams into facade HLSL
    src = src.replace(
        '    facade.set_editor_property("inputs", make_custom_inputs([\n        "WP", "CP", "WN", "StuccoCol", "RoofCol", "RoofAO", "StoneCol", "SnowP", "RegionP", "GwrData"\n    ]))',
        '    winter_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1650, 700)\n'
        '    winter_p.set_editor_property("collection", mpc); winter_p.set_editor_property("parameter_name", "WinterParams")\n'
        '    sun_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1650, 840)\n'
        '    sun_p.set_editor_property("collection", mpc); sun_p.set_editor_property("parameter_name", "WinterSunDir")\n'
        '    nw_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1650, 980)\n'
        '    nw_p.set_editor_property("collection", mpc); nw_p.set_editor_property("parameter_name", "NonWinterParams")\n'
        '    facade.set_editor_property("inputs", make_custom_inputs([\n'
        '        "WP", "CP", "WN", "StuccoCol", "RoofCol", "RoofAO", "StoneCol", "SnowP", "RegionP", "GwrData", "WinterP", "SunDir", "NonWinterP"\n'
        '    ]))',
    )

    # 2. Preserve Winter Phase 2 aspect roof snow
    src = src.replace(
        '    float aboveSnow = smoothstep(-2000.0, 10000.0, WP.z - SnowP.x) * saturate(SnowP.y);\n'
        '    float roofSnow = aboveSnow * smoothstep(0.34, 0.65, WN.z) * 0.92;\n'
        '    rCol = lerp(rCol, float3(0.87, 0.91, 0.97), roofSnow);\n'
        '    roofRough = lerp(roofRough, 0.42, roofSnow);',
        '    float aboveSnow = smoothstep(-2000.0, 10000.0, WP.z - SnowP.x) * saturate(SnowP.y);\n'
        '    float2 s2d = normalize(SunDir.xy + float2(0.0, -0.001));\n'
        '    float aspectRoof = dot(normalize(WN.xy + float2(0.0, 0.001)), s2d) * smoothstep(0.08, 0.35, length(WN.xy));\n'
        '    float meltRoof = saturate(0.25 + WinterP.y * 0.45 + (1.0 - saturate(WinterP.x / 1.4)) * 0.40);\n'
        '    float roofSnow = saturate(aboveSnow * smoothstep(0.32, 0.62, WN.z - max(0.0, aspectRoof) * 0.14 * meltRoof) * 0.95);\n'
        '    float3 roofSnowCol = lerp(float3(0.76, 0.84, 0.96), float3(0.95, 0.97, 1.00), smoothstep(0.38, 0.78, WN.z));\n'
        '    rCol = lerp(rCol, roofSnowCol, roofSnow);\n'
        '    roofRough = lerp(roofRough, 0.56, roofSnow);',
    )

    # 3. Phase 3 Non-Winter: Swiss chalet balcony geraniums & historic window-sill geranium flowerboxes!
    src = src.replace(
        'if (arch == 3 && !isHighAlpine && fv >= 0.045 && fv < 0.21)\n'
        '{\n'
        '    float baluster = smoothstep(0.32, 0.48, abs(frac(uCoord / 18.0) - 0.5));\n'
        '    float topRail = smoothstep(0.18, 0.21, fv);\n'
        '    return float4(lerp(float3(0.28, 0.17, 0.10), float3(0.46, 0.30, 0.18), max(baluster * 0.75, topRail)), 0.80);\n'
        '}',
        'if (arch == 3 && !isHighAlpine && fv >= 0.045 && fv < 0.23)\n'
        '{\n'
        '    float warmBloom = saturate(1.0 - saturate(WinterP.x * 2.5) - saturate(NonWinterP.y * 0.90) - saturate((SnowP.y - 0.35) * 1.4));\n'
        '    if (warmBloom > 0.15 && distM < 220.0 && fv >= 0.155 && fv < 0.23 && sin(uCoord * 0.045 + seed * 6.2) > -0.18)\n'
        '    {\n'
        '        float gF = frac(sin(dot(floor(float2(uCoord, vCoord) * 0.14), float2(127.1, 311.7))) * 43758.5453);\n'
        '        float3 leafG = float3(0.06, 0.22, 0.06);\n'
        '        float3 gerRed = (seed3 > 0.32) ? float3(0.76, 0.06, 0.10) : float3(0.84, 0.18, 0.34);\n'
        '        float3 boxCol = lerp(leafG, gerRed, smoothstep(0.38, 0.72, gF) * warmBloom);\n'
        '        return float4(boxCol, 0.76);\n'
        '    }\n'
        '    if (fv < 0.21)\n'
        '    {\n'
        '        float baluster = smoothstep(0.32, 0.48, abs(frac(uCoord / 18.0) - 0.5));\n'
        '        float topRail = smoothstep(0.18, 0.21, fv);\n'
        '        return float4(lerp(float3(0.28, 0.17, 0.10), float3(0.46, 0.30, 0.18), max(baluster * 0.75, topRail)), 0.80);\n'
        '    }\n'
        '}',
    )

    src = src.replace(
        'if (inSill) return float4(StoneCol * 0.74, 0.80);',
        'if (inSill)\n'
        '{\n'
        '    float warmBloom = saturate(1.0 - saturate(WinterP.x * 2.5) - saturate(NonWinterP.y * 0.90) - saturate((SnowP.y - 0.35) * 1.4));\n'
        '    if (warmBloom > 0.18 && distM < 180.0 && wHash > 0.44 && fu > (winMargin - 0.01) && fu < (1.0 - winMargin + 0.01))\n'
        '    {\n'
        '        float fDot = frac(sin(dot(floor(float2(uCoord, vCoord) * 0.18), float2(127.1, 311.7))) * 43758.5453);\n'
        '        float3 gerCol = (wHash > 0.76) ? float3(0.86, 0.20, 0.36) : float3(0.78, 0.05, 0.09);\n'
        '        return float4(lerp(float3(0.06, 0.21, 0.05), gerCol, smoothstep(0.35, 0.68, fDot) * warmBloom), 0.74);\n'
        '    }\n'
        '    return float4(StoneCol * 0.74, 0.80);\n'
        '}',
    )

    src = src.replace(
        '    must_connect_expr(gwr_pack, "", facade, "GwrData")',
        '    must_connect_expr(gwr_pack, "", facade, "GwrData")\n'
        '    must_connect_expr(winter_p, "", facade, "WinterP")\n'
        '    must_connect_expr(sun_p, "", facade, "SunDir")\n'
        '    must_connect_expr(nw_p, "", facade, "NonWinterP")',
    )

    # 4. Preserve Winter Phase 2 cozy overcast window glow in emissive HLSL
    src = src.replace(
        '    em_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "WN", "SnowP", "RegionP", "GwrData"]))',
        '    em_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "WN", "SnowP", "RegionP", "GwrData", "WinterP"]))',
    )
    src = src.replace(
        'float nightGlow = saturate(SnowP.w);\nif (nightGlow < 0.01 || WN.z > 0.34) return float3(0.0, 0.0, 0.0);',
        'float nightGlow = saturate(SnowP.w);\nfloat winterCozy = saturate((WinterP.x - 0.12) / 0.35) * 0.42;\nfloat glowLvl = max(nightGlow, winterCozy);\nif (glowLvl < 0.01 || WN.z > 0.34) return float3(0.0, 0.0, 0.0);',
    )
    src = src.replace(
        'float litThresh = (arch == 1) ? 0.48 : 0.62;\nif (h < litThresh) return float3(0.0, 0.0, 0.0);\nfloat3 warmCol = lerp(float3(1.0, 0.56, 0.20), float3(1.0, 0.78, 0.42), frac(h * 7.3));\nreturn warmCol * lerp(0.60, 1.05, fv) * nightGlow * 2.1;',
        'float litThresh = lerp(0.76, (arch == 1) ? 0.48 : 0.62, saturate(nightGlow * 1.4));\nif (h < litThresh) return float3(0.0, 0.0, 0.0);\nfloat3 warmCol = lerp(float3(1.0, 0.56, 0.20), float3(1.0, 0.78, 0.42), frac(h * 7.3));\nreturn warmCol * lerp(0.60, 1.05, fv) * glowLvl * 2.1;',
    )
    src = src.replace(
        '    must_connect_expr(gwr_pack, "", em_hlsl, "GwrData")',
        '    must_connect_expr(gwr_pack, "", em_hlsl, "GwrData")\n'
        '    must_connect_expr(winter_p, "", em_hlsl, "WinterP")',
    )

    ns = {"__name__": "apply_gwr_phase3_nonwinter", "__file__": gwr_script}
    exec(compile(src, gwr_script, "exec"), ns)
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    gwr_tex = unreal.load_asset(f"{DEST_TEX}/T_GwrWangen")
    if not gwr_tex:
        gwr_tex = ns["import_gwr_texture"]()
    ns["rebuild_buildings_shader"](mpc, gwr_tex)
    unreal.log("[AlpenNonWinterP3] Upgraded M_SwissBuildings3D with summer balcony & sill geraniums (+ winter snow/windows preserved)!")


def create_streetlamp_ground_pool(mpc):
    path = f"{DEST_MAT}/M_StreetlampGroundPool"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset("M_StreetlampGroundPool", DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_ADDITIVE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    mat.set_editor_property("two_sided", False)
    try:
        mat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass

    uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -640, -100)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -640, 80)
    snow_p.set_editor_property("collection", mpc); snow_p.set_editor_property("parameter_name", "SnowParams")

    pool = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -260, -40)
    pool.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    pool.set_editor_property("inputs", make_custom_inputs(["UV", "SnowP"]))
    pool.set_editor_property("code", """
float nightGlow = saturate(SnowP.w);
if (nightGlow < 0.02) return float3(0.0, 0.0, 0.0);
float2 d = (UV - 0.5) * 2.0;
float r2 = dot(d, d);
float falloff = exp(-r2 * 3.8) * smoothstep(1.0, 0.25, r2);
float core = exp(-r2 * 14.0) * 0.45;
float3 warmLamp = lerp(float3(1.00, 0.58, 0.20), float3(1.00, 0.82, 0.52), core);
return warmLamp * (falloff + core) * nightGlow * 0.58;
""")
    must_connect_expr(uv, "", pool, "UV")
    must_connect_expr(snow_p, "", pool, "SnowP")
    must_connect_prop(pool, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenNonWinterP3] Created {path}")


def import_and_bind(obj_name, asset_name, slot_map):
    src = os.path.join(RAW_MESH_DIR, obj_name)
    if not os.path.exists(src):
        raise RuntimeError(f"Missing {src}")
    task = unreal.AssetImportTask()
    task.filename = src
    task.destination_path = DEST_MESH
    task.destination_name = asset_name
    task.replace_existing = True
    task.automated = True
    task.save = True
    opts = unreal.FbxImportUI()
    opts.import_mesh = True
    opts.import_materials = False
    opts.import_textures = False
    opts.static_mesh_import_data.combine_meshes = True
    opts.static_mesh_import_data.auto_generate_collision = False
    task.options = opts
    asset_tools.import_asset_tasks([task])

    mesh = unreal.load_asset(f"{DEST_MESH}/{asset_name}")
    if not mesh:
        raise RuntimeError(f"Failed importing {asset_name}")
    sm_mats = mesh.get_editor_property("static_materials")
    for idx, sm in enumerate(sm_mats):
        sname = str(sm.material_slot_name)
        chosen = None
        for key, m in slot_map.items():
            if key.lower() in sname.lower():
                chosen = m
                break
        if chosen is None:
            chosen = list(slot_map.values())[idx % len(slot_map)]
        mesh.set_material(idx, chosen)
    eal.save_asset(f"{DEST_MESH}/{asset_name}", only_if_is_dirty=False)
    unreal.log(f"[AlpenNonWinterP3] Imported & bound {asset_name} ({len(sm_mats)} slots)")


def main():
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather!")

    upgrade_buildings_with_geraniums()
    create_streetlamp_ground_pool(mpc)

    # Shared PBR materials for Swiss vernacular props
    m_granite  = make_simple_pbr("M_SwissFountainGranite", (0.46, 0.47, 0.45), rough=0.76)
    m_bronze   = make_simple_pbr("M_SwissFountainBronze",  (0.24, 0.30, 0.25), rough=0.36, metal=0.82)
    m_fwater   = make_simple_pbr("M_SwissFountainWater",   (0.14, 0.42, 0.46), rough=0.06, blend_translucent=True, opacity=0.72)

    m_anthra   = make_simple_pbr("M_SwissPostAnthracite",  (0.11, 0.12, 0.14), rough=0.38, metal=0.65)
    m_postyel  = make_simple_pbr("M_SwissPostAutoYellow",  (0.96, 0.72, 0.03), rough=0.28)
    m_sglass   = make_simple_pbr("M_SwissShelterGlass",    (0.16, 0.22, 0.25), rough=0.08, blend_translucent=True, opacity=0.32)
    m_swood    = make_simple_pbr("M_SwissShelterWood",     (0.38, 0.23, 0.12), rough=0.68)
    m_white    = make_simple_pbr("M_SwissSignWhite",       (0.92, 0.93, 0.92), rough=0.34)
    m_galv     = make_simple_pbr("M_SwissSignGalvMetal",   (0.62, 0.64, 0.66), rough=0.34, metal=0.82)
    m_wandery  = make_simple_pbr("M_SwissWanderwegYellow", (0.97, 0.76, 0.04), rough=0.32)
    m_swissred = make_simple_pbr("M_SwissCantonRed",       (0.80, 0.05, 0.07), rough=0.32)
    m_ortsblue = make_simple_pbr("M_SwissOrtstafelBlue",   (0.03, 0.22, 0.62), rough=0.30)

    m_bstone   = make_simple_pbr("M_SwissBarnStone",       (0.36, 0.35, 0.33), rough=0.88)
    m_blarch   = make_simple_pbr("M_SwissBarnLarch",       (0.24, 0.15, 0.09), rough=0.84)
    m_bshingle = make_simple_pbr("M_SwissBarnShingle",     (0.18, 0.16, 0.15), rough=0.82)
    m_bdark    = make_simple_pbr("M_SwissBarnDark",        (0.04, 0.03, 0.03), rough=0.90)

    import_and_bind("SM_SwissVillageFountain.obj", "SM_SwissVillageFountain", {
        "FountainGranite": m_granite,
        "FountainBronze":  m_bronze,
        "FountainWater":   m_fwater,
    })
    import_and_bind("SM_SwissPostAutoShelter.obj", "SM_SwissPostAutoShelter", {
        "ShelterAnthracite": m_anthra,
        "ShelterPostYellow": m_postyel,
        "ShelterGlass":      m_sglass,
        "ShelterWood":       m_swood,
        "ShelterWhite":      m_white,
    })
    import_and_bind("SM_SwissWanderwegPost.obj", "SM_SwissWanderwegPost", {
        "WanderPoleMetal": m_galv,
        "WanderYellow":    m_wandery,
        "WanderRedTip":    m_swissred,
        "WanderWhite":     m_white,
    })
    import_and_bind("SM_SwissOrtstafelSign.obj", "SM_SwissOrtstafelSign", {
        "OrtsMetal":    m_galv,
        "OrtsBlue":     m_ortsblue,
        "OrtsWhite":    m_white,
        "OrtsSwissRed": m_swissred,
    })
    import_and_bind("SM_SwissMaiensassBarn.obj", "SM_SwissMaiensassBarn", {
        "BarnStone":       m_bstone,
        "BarnLarchTimber": m_blarch,
        "BarnRoofShingle": m_bshingle,
        "BarnDarkRecess":  m_bdark,
    })

    unreal.log("[AlpenNonWinterP3] === PHASE 3 SWISS VERNACULAR COMPLETE! ===")


if __name__ == "__main__":
    main()
