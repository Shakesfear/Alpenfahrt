r"""
AlpenRide Virtual Cyclist Phase 2 — Import 1st-Person Gloved Hands (SK_CockpitHands),
Update SK_AlpenCyclist (15 slots w/ MatSock), and Build Mechanical Drivetrain & Wheel Blur Shaders:
  - M_BikeChainAnimated (UV-scrolling linked metallic roller chain)
  - M_WheelSpokeBlur (translucent radial motion-blur spoke disc above 22 km/h)
  - M_BikeTaillightPulse (dual-mode rear radar / taillight pulse)
  - M_BikeTanWallTire (tan-wall gum sidewall tire for Swiss Gravel / Tremola archetype)
"""

import os
import sys
import unreal

sys.path.insert(0, r"d:\Projects\CyclingApp\ue5\AlpenRideUE5\Scripts")
import upgrade_photo_realism_v4 as v4
import cyclist_phase0_import_rig as p0
import cyclist_phase1_materials_weather as p1

HANDS_FBX = r"d:\Projects\CyclingApp\ue5\AlpenRideUE5\RawAssets\ProceduralMeshes\SK_CockpitHands.fbx"
DEST_MESH_DIR = "/Game/AlpenRide/Meshes"
DEST_MAT_DIR = "/Game/AlpenRide/Materials"
HANDS_ASSET = f"{DEST_MESH_DIR}/SK_CockpitHands"

eal = unreal.EditorAssetLibrary
mat_lib = unreal.MaterialEditingLibrary


def import_cockpit_hands():
    if not os.path.isfile(HANDS_FBX):
        raise RuntimeError(f"Missing FBX: {HANDS_FBX}")

    for stale in (HANDS_ASSET, f"{DEST_MESH_DIR}/SK_CockpitHands_Skeleton", f"{DEST_MESH_DIR}/SK_CockpitHands_PhysicsAsset"):
        if eal.does_asset_exist(stale):
            eal.delete_asset(stale)

    options = unreal.FbxImportUI()
    options.import_mesh = True
    options.import_as_skeletal = True
    options.mesh_type_to_import = unreal.FBXImportType.FBXIT_SKELETAL_MESH
    options.import_materials = False
    options.import_textures = False
    options.import_animations = False
    options.create_physics_asset = False
    options.automated_import_should_detect_type = False

    sdata = options.skeletal_mesh_import_data
    for prop, val in (
        ("import_morph_targets", False),
        ("update_skeleton_reference_pose", True),
        ("use_t0_as_ref_pose", True),
        ("convert_scene", True),
        ("force_front_x_axis", False),
        ("import_uniform_scale", 1.0),
        ("normal_import_method", unreal.FBXNormalImportMethod.FBXNIM_IMPORT_NORMALS_AND_TANGENTS),
    ):
        try:
            sdata.set_editor_property(prop, val)
        except Exception:
            pass

    task = unreal.AssetImportTask()
    task.filename = HANDS_FBX
    task.destination_path = DEST_MESH_DIR
    task.destination_name = "SK_CockpitHands"
    task.replace_existing = True
    task.automated = True
    task.save = True
    task.options = options
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])

    skel_mesh = unreal.load_asset(HANDS_ASSET)
    if not skel_mesh:
        raise RuntimeError(f"Failed importing {HANDS_ASSET}")

    slot_map = {
        "MatArmLower":    unreal.load_asset(f"{DEST_MAT_DIR}/M_CyclistSkin"),
        "MatGlove":       unreal.load_asset(f"{DEST_MAT_DIR}/M_CyclistGlove"),
        "MatGloveAccent": unreal.load_asset(f"{DEST_MAT_DIR}/M_CyclistJersey"),
    }
    mesh_mats = list(skel_mesh.get_editor_property("materials"))
    for idx, sm in enumerate(mesh_mats):
        sname = str(sm.material_slot_name)
        target = slot_map.get(sname)
        if target:
            sm.material_interface = target
            unreal.log(f"[CyclistP2] SK_CockpitHands Slot[{idx}] {sname} -> {target.get_name()}")
    skel_mesh.set_editor_property("materials", mesh_mats)

    eal.save_asset(HANDS_ASSET, only_if_is_dirty=False)
    skel = skel_mesh.get_editor_property("skeleton")
    if skel:
        eal.save_asset(skel.get_path_name(), only_if_is_dirty=False)

    # Print imported hand bones to verify exact UE5 CS coords!
    actor_sub = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    a = actor_sub.spawn_actor_from_class(unreal.SkeletalMeshActor, unreal.Vector(0, 0, 0))
    if a:
        c = a.skeletal_mesh_component
        c.set_skeletal_mesh_asset(skel_mesh)
        unreal.log(f"[CyclistP2] SK_CockpitHands bones ({c.get_num_bones()}):")
        for bi in range(c.get_num_bones()):
            bn = c.get_bone_name(bi)
            xf = c.get_socket_transform(bn, unreal.RelativeTransformSpace.RTS_COMPONENT)
            unreal.log(f"  [{bi:02d}] {str(bn):12s} CS=({xf.translation.x:6.2f}, {xf.translation.y:6.2f}, {xf.translation.z:6.2f}) scale={xf.scale3d.x:.1f}")
        actor_sub.destroy_actor(a)


def build_animated_chain_material():
    mat, path = v4.get_or_create_material("M_BikeChainAnimated")
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    phase_p = p1.add_scalar_param(mat, "ChainPhase", 0.0, -560, -140)
    uv_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -560, 40)

    # Crisp scrolling roller-chain link pattern along UV.y (tube axial coordinate!)
    base_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -200, -140)
    base_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    base_hlsl.set_editor_property("inputs", p1.make_inputs(["UV", "Phase"]))
    base_hlsl.set_editor_property("code", """
// 36 links along chain run, scrolling smoothly with Phase!
float v = frac(UV.y * 36.0 - Phase);
float outerPlate = smoothstep(0.08, 0.16, v) * (1.0 - smoothstep(0.84, 0.92, v));
float roller = smoothstep(0.32, 0.42, v) * (1.0 - smoothstep(0.58, 0.68, v));
float pinGap = smoothstep(0.18, 0.25, v) * (1.0 - smoothstep(0.75, 0.82, v));
float3 gunmetal = float3(0.24, 0.26, 0.29);
float3 chrome   = float3(0.78, 0.80, 0.84);
float3 darkOil  = float3(0.03, 0.032, 0.036);
float3 c = lerp(darkOil, gunmetal, outerPlate);
c = lerp(c, chrome, roller * 0.88);
c *= lerp(0.55, 1.0, pinGap);
return c;
""")
    p1.connect(uv_n, "", base_hlsl, "UV")
    p1.connect(phase_p, "", base_hlsl, "Phase")
    p1.connect_prop(base_hlsl, "", unreal.MaterialProperty.MP_BASE_COLOR)

    met_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -200, 40)
    met_c.set_editor_property("r", 0.86)
    p1.connect_prop(met_c, "", unreal.MaterialProperty.MP_METALLIC)

    rgh_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -200, 120)
    rgh_c.set_editor_property("r", 0.26)
    p1.connect_prop(rgh_c, "", unreal.MaterialProperty.MP_ROUGHNESS)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[CyclistP2] Built UV-scrolling chain material: {path}")


def build_spoke_blur_material():
    mat, path = v4.get_or_create_material("M_WheelSpokeBlur")
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_TRANSLUCENT)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("two_sided", True)

    op_p = p1.add_scalar_param(mat, "BlurOpacity", 0.0, -560, -140)
    spin_p = p1.add_scalar_param(mat, "SpinPhase", 0.0, -560, 0)
    uv_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -560, 140)

    col_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -200, -140)
    col_c.set_editor_property("constant", unreal.LinearColor(0.68, 0.72, 0.78, 1.0))
    p1.connect_prop(col_c, "", unreal.MaterialProperty.MP_BASE_COLOR)

    met_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -200, -10)
    met_c.set_editor_property("r", 0.70)
    p1.connect_prop(met_c, "", unreal.MaterialProperty.MP_METALLIC)

    rgh_c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -200, 60)
    rgh_c.set_editor_property("r", 0.30)
    p1.connect_prop(rgh_c, "", unreal.MaterialProperty.MP_ROUGHNESS)

    # Radial spoked motion-blur alpha ring (UV in [0,1] centered at (0.5, 0.5))
    op_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -200, 160)
    op_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
    op_hlsl.set_editor_property("inputs", p1.make_inputs(["UV", "BlurOp", "Spin"]))
    op_hlsl.set_editor_property("code", """
float2 d = UV - float2(0.5, 0.5);
float r = length(d) * 2.0; // 0=hub, 1=rim inner edge
float ringMask = smoothstep(0.12, 0.22, r) * (1.0 - smoothstep(0.92, 1.0, r));
float ang = atan2(d.y, d.x);
float streak = 0.55 + 0.45 * pow(0.5 + 0.5 * cos(ang * 16.0 + Spin), 2.0);
return saturate(ringMask * streak * BlurOp * 0.24);
""")
    p1.connect(uv_n, "", op_hlsl, "UV")
    p1.connect(op_p, "", op_hlsl, "BlurOp")
    p1.connect(spin_p, "", op_hlsl, "Spin")
    p1.connect_prop(op_hlsl, "", unreal.MaterialProperty.MP_OPACITY)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[CyclistP2] Built translucent radial spoke motion-blur material: {path}")


def build_taillight_pulse_material():
    mat, path = v4.get_or_create_material("M_BikeTaillightPulse")
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    pulse_p = p1.add_scalar_param(mat, "PulseIntensity", 1.0, -520, 0)
    bc = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -260, -140)
    bc.set_editor_property("constant", unreal.LinearColor(0.88, 0.03, 0.02, 1.0))
    p1.connect_prop(bc, "", unreal.MaterialProperty.MP_BASE_COLOR)

    em_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, 40)
    em_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    em_hlsl.set_editor_property("inputs", p1.make_inputs(["Pulse"]))
    em_hlsl.set_editor_property("code", "return float3(14.0, 0.45, 0.22) * saturate(Pulse);")
    p1.connect(pulse_p, "", em_hlsl, "Pulse")
    p1.connect_prop(em_hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    rgh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -220, 160)
    rgh.set_editor_property("r", 0.14)
    p1.connect_prop(rgh, "", unreal.MaterialProperty.MP_ROUGHNESS)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[CyclistP2] Built dynamic radar taillight material: {path}")


def build_tanwall_tire_material(mpc):
    mat, path = v4.get_or_create_material("M_BikeTanWallTire")
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)

    uv_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -520, -60)
    snow_p = p1.add_mpc_param(mat, mpc, "SnowParams", -520, 80)

    # Classic pro gum/tan sidewall on torus sides (UV.y near 0.25 & 0.75) + dark black rubber tread on outer crown!
    col_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, -60)
    col_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    col_hlsl.set_editor_property("inputs", p1.make_inputs(["UV", "SnowP"]))
    col_hlsl.set_editor_property("code", """
float sideBand = abs(sin(UV.y * 6.283185));
float tanMask = smoothstep(0.45, 0.78, sideBand);
float3 tread = float3(0.025, 0.026, 0.030);
float3 tanGum = float3(0.48, 0.31, 0.17);
float3 c = lerp(tread, tanGum, tanMask);
return c * lerp(1.0, 0.68, saturate(SnowP.z));
""")
    p1.connect(uv_n, "", col_hlsl, "UV")
    p1.connect(snow_p, "", col_hlsl, "SnowP")
    p1.connect_prop(col_hlsl, "", unreal.MaterialProperty.MP_BASE_COLOR)

    rgh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -220, 100)
    rgh.set_editor_property("r", 0.78)
    p1.connect_prop(rgh, "", unreal.MaterialProperty.MP_ROUGHNESS)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[CyclistP2] Built classic Swiss gravel tan-wall tire material: {path}")


def reimport_cyclist_15_slots():
    skel_mesh = p0.import_skeletal_mesh()
    slot_map = {
        "MatJersey":      unreal.load_asset(f"{DEST_MAT_DIR}/M_CyclistJersey"),
        "MatBib":         unreal.load_asset(f"{DEST_MAT_DIR}/M_CyclistBibs"),
        "MatSkin":        unreal.load_asset(f"{DEST_MAT_DIR}/M_CyclistSkin"),
        "MatWhite":       unreal.load_asset(f"{DEST_MAT_DIR}/M_HelmetGloss"),
        "MatFrameAccent": unreal.load_asset(f"{DEST_MAT_DIR}/M_BikeCarbonFrame"),
        "MatVisor":       unreal.load_asset(f"{DEST_MAT_DIR}/M_CyclistVisor"),
        "MatGlove":       unreal.load_asset(f"{DEST_MAT_DIR}/M_CyclistGlove"),
        "MatCarbon":      unreal.load_asset(f"{DEST_MAT_DIR}/M_BikeCarbonFrame"),
        "MatSwissCross":  unreal.load_asset(f"{DEST_MAT_DIR}/M_HelmetGloss"),
        "MatHair":        unreal.load_asset(f"{DEST_MAT_DIR}/M_CyclistHair"),
        "MatArmLower":    unreal.load_asset(f"{DEST_MAT_DIR}/M_CyclistSkin"),
        "MatLegLower":    unreal.load_asset(f"{DEST_MAT_DIR}/M_CyclistSkin"),
        "MatNeckBuff":    unreal.load_asset(f"{DEST_MAT_DIR}/M_CyclistSkin"),
        "MatShoeUpper":   unreal.load_asset(f"{DEST_MAT_DIR}/M_HelmetGloss"),
        "MatSock":        unreal.load_asset(f"{DEST_MAT_DIR}/M_HelmetGloss"),
    }
    mesh_mats = list(skel_mesh.get_editor_property("materials"))
    for idx, sm in enumerate(mesh_mats):
        sname = str(sm.material_slot_name)
        target = slot_map.get(sname)
        if target:
            sm.material_interface = target
    skel_mesh.set_editor_property("materials", mesh_mats)
    try:
        sub = unreal.get_editor_subsystem(unreal.SkeletalMeshEditorSubsystem)
        if sub and hasattr(sub, "regenerate_lod"):
            sub.regenerate_lod(skel_mesh, new_lod_count=3, regenerate_even_if_imported=True, generate_base_lod=False)
    except Exception:
        pass
    eal.save_asset(p0.SKEL_ASSET_PATH, only_if_is_dirty=False)
    skel = skel_mesh.get_editor_property("skeleton")
    if skel:
        eal.save_asset(skel.get_path_name(), only_if_is_dirty=False)
    unreal.log(f"[CyclistP2] Re-imported SK_AlpenCyclist with {len(mesh_mats)} slots (including MatSock)!")


def main():
    mpc = unreal.load_asset(f"{DEST_MAT_DIR}/MPC_AlpenWeather")
    build_animated_chain_material()
    build_spoke_blur_material()
    build_taillight_pulse_material()
    build_tanwall_tire_material(mpc)
    import_cockpit_hands()
    reimport_cyclist_15_slots()
    unreal.log("[CyclistP2] SUCCESS: All Phase 2 cockpit hands, drivetrain & bike materials ready!")


if __name__ == "__main__":
    main()
