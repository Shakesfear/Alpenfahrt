r"""
AlpenRide Virtual Cyclist Phase 0 — UE 5.9 Skeletal Mesh, Morph Targets & Material Slot Importer
Run via:
  UnrealEditor-Cmd.exe AlpenRideUE5.uproject -AllowCommandletRendering -ExecutePythonScript=d:\Projects\CyclingApp\ue5\AlpenRideUE5\Scripts\cyclist_phase0_import_rig.py -unattended -nop4 -nosplash
"""

import os
import sys
import unreal

sys.path.insert(0, r"d:\Projects\CyclingApp\ue5\AlpenRideUE5\Scripts")
import upgrade_photo_realism_v4 as v4

FBX_PATH = r"d:\Projects\CyclingApp\ue5\AlpenRideUE5\RawAssets\ProceduralMeshes\SK_AlpenCyclist.fbx"
DEST_MESH_DIR = "/Game/AlpenRide/Meshes"
DEST_MAT_DIR = "/Game/AlpenRide/Materials"
SKEL_ASSET_PATH = f"{DEST_MESH_DIR}/SK_AlpenCyclist"

eal = unreal.EditorAssetLibrary
mat_lib = unreal.MaterialEditingLibrary


def enable_skeletal_and_morph_usage(mat_path):
    mat = unreal.load_asset(mat_path)
    if not mat:
        unreal.log_warning(f"[CyclistP0] Missing material: {mat_path}")
        return None
    changed = False
    for prop in ("used_with_skeletal_mesh", "used_with_morph_targets"):
        try:
            if not mat.get_editor_property(prop):
                mat.set_editor_property(prop, True)
                changed = True
        except Exception as e:
            unreal.log_warning(f"[CyclistP0] Could not set {prop} on {mat_path}: {e}")
    if changed:
        mat_lib.recompile_material(mat)
        eal.save_asset(mat_path, only_if_is_dirty=False)
        unreal.log(f"[CyclistP0] Enabled Skeletal+Morph usage on {mat_path}")
    return mat


def prepare_cyclist_materials():
    mpc = unreal.load_asset(f"{DEST_MAT_DIR}/MPC_AlpenWeather")
    # Create clean Glove and Hair parametric PBR masters if not present yet
    if not eal.does_asset_exist(f"{DEST_MAT_DIR}/M_CyclistGlove"):
        v4.make_param_pbr_master("M_CyclistGlove", (0.06, 0.065, 0.075), rough=0.72, metal=0.0, clearcoat=False, weave_scale=28.0, mpc=mpc)
    if not eal.does_asset_exist(f"{DEST_MAT_DIR}/M_CyclistHair"):
        v4.make_param_pbr_master("M_CyclistHair", (0.11, 0.075, 0.050), rough=0.58, metal=0.0, clearcoat=False, weave_scale=0.0, mpc=mpc)

    mat_paths = [
        f"{DEST_MAT_DIR}/M_CyclistJersey",
        f"{DEST_MAT_DIR}/M_CyclistBibs",
        f"{DEST_MAT_DIR}/M_CyclistSkin",
        f"{DEST_MAT_DIR}/M_HelmetGloss",
        f"{DEST_MAT_DIR}/M_BikeCarbonFrame",
        f"{DEST_MAT_DIR}/M_VehGlass",
        f"{DEST_MAT_DIR}/M_CyclistGlove",
        f"{DEST_MAT_DIR}/M_CyclistHair",
    ]
    mats = {}
    for p in mat_paths:
        name = p.rsplit("/", 1)[-1]
        mats[name] = enable_skeletal_and_morph_usage(p)
    return mats


def import_skeletal_mesh():
    if not os.path.isfile(FBX_PATH):
        raise RuntimeError(f"FBX not found: {FBX_PATH}")

    # Clean stale skeleton/mesh if re-importing from scratch so bone hierarchy stays 100% fresh
    for stale in (SKEL_ASSET_PATH, f"{DEST_MESH_DIR}/SK_AlpenCyclist_Skeleton", f"{DEST_MESH_DIR}/SK_AlpenCyclist_PhysicsAsset"):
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
        ("import_morph_targets", True),
        ("update_skeleton_reference_pose", True),
        ("use_t0_as_ref_pose", True),
        ("convert_scene", True),
        ("force_front_x_axis", False),
        ("import_uniform_scale", 1.0),
        ("normal_import_method", unreal.FBXNormalImportMethod.FBXNIM_IMPORT_NORMALS_AND_TANGENTS),
    ):
        try:
            sdata.set_editor_property(prop, val)
        except Exception as e:
            unreal.log_warning(f"[CyclistP0] sdata.{prop} unavailable: {e}")

    task = unreal.AssetImportTask()
    task.filename = FBX_PATH
    task.destination_path = DEST_MESH_DIR
    task.destination_name = "SK_AlpenCyclist"
    task.replace_existing = True
    task.automated = True
    task.save = True
    task.options = options

    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([task])

    skel_mesh = unreal.load_asset(SKEL_ASSET_PATH)
    if not skel_mesh:
        raise RuntimeError(f"Failed to import skeletal mesh at {SKEL_ASSET_PATH}")
    return skel_mesh


def bind_material_slots_and_lods(skel_mesh, mats):
    slot_map = {
        "MatJersey":      mats.get("M_CyclistJersey"),
        "MatBib":         mats.get("M_CyclistBibs"),
        "MatSkin":        mats.get("M_CyclistSkin"),
        "MatWhite":       mats.get("M_HelmetGloss"),
        "MatFrameAccent": mats.get("M_BikeCarbonFrame"),
        "MatVisor":       mats.get("M_VehGlass"),
        "MatGlove":       mats.get("M_CyclistGlove"),
        "MatCarbon":      mats.get("M_BikeCarbonFrame"),
        "MatSwissCross":  mats.get("M_HelmetGloss"),
        "MatHair":        mats.get("M_CyclistHair"),
    }

    mesh_mats = list(skel_mesh.get_editor_property("materials"))
    unreal.log(f"[CyclistP0] Found {len(mesh_mats)} material slots on SK_AlpenCyclist:")
    for idx, sm in enumerate(mesh_mats):
        sname = str(sm.material_slot_name)
        target = slot_map.get(sname)
        if target:
            sm.material_interface = target
            unreal.log(f"  Slot[{idx}] {sname} -> {target.get_name()}")
        else:
            unreal.log_warning(f"  Slot[{idx}] {sname} -> UNMAPPED")
    skel_mesh.set_editor_property("materials", mesh_mats)

    # Generate 3 Skeletal LODs (LOD0 full, LOD1 45% for peloton/pacer, LOD2 18% distant)
    try:
        sub = unreal.get_editor_subsystem(unreal.SkeletalMeshEditorSubsystem)
        if sub and hasattr(sub, "regenerate_lod"):
            ok = sub.regenerate_lod(skel_mesh, new_lod_count=3, regenerate_even_if_imported=True, generate_base_lod=False)
            unreal.log(f"[CyclistP0] SkeletalMeshEditorSubsystem.regenerate_lod(3) -> {ok}")
    except Exception as e:
        unreal.log_warning(f"[CyclistP0] LOD generation skipped/warning: {e}")

    eal.save_asset(SKEL_ASSET_PATH, only_if_is_dirty=False)
    skel = skel_mesh.get_editor_property("skeleton")
    if skel:
        eal.save_asset(skel.get_path_name(), only_if_is_dirty=False)


def inspect_rig_and_morphs(skel_mesh):
    bounds = skel_mesh.get_bounds()
    unreal.log(f"[CyclistP0] Bounds origin={bounds.origin}, box_extent={bounds.box_extent}")

    morphs = skel_mesh.get_editor_property("morph_targets")
    unreal.log(f"[CyclistP0] MorphTargets ({len(morphs)}): {[m.get_name() for m in morphs]}")

    # Inspect RefSkeleton bone positions in Component Space via temporary preview or subsystem
    try:
        sub = unreal.get_editor_subsystem(unreal.SkeletalMeshEditorSubsystem)
        lod_count = sub.get_lod_count(skel_mesh) if sub else 1
        unreal.log(f"[CyclistP0] LOD Count: {lod_count}")
    except Exception:
        pass

    # Spawn a temporary SkeletalMeshComponent in editor world to print exact Component-Space Reference Pose bone coordinates!
    actor_sub = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    temp_actor = actor_sub.spawn_actor_from_class(unreal.SkeletalMeshActor, unreal.Vector(0, 0, 0))
    if temp_actor:
        comp = temp_actor.skeletal_mesh_component
        comp.set_skeletal_mesh_asset(skel_mesh)
        num_bones = comp.get_num_bones()
        unreal.log(f"[CyclistP0] Imported Bones ({num_bones}):")
        for bi in range(num_bones):
            bname = comp.get_bone_name(bi)
            xf = comp.get_socket_transform(bname, unreal.RelativeTransformSpace.RTS_COMPONENT)
            loc = xf.translation
            unreal.log(f"  [{bi:02d}] {str(bname):14s} CS=({loc.x:7.2f}, {loc.y:7.2f}, {loc.z:7.2f})")
        actor_sub.destroy_actor(temp_actor)


def main():
    mats = prepare_cyclist_materials()
    skel_mesh = import_skeletal_mesh()
    bind_material_slots_and_lods(skel_mesh, mats)
    inspect_rig_and_morphs(skel_mesh)
    unreal.log("[CyclistP0] SUCCESS: SK_AlpenCyclist imported, bound & verified!")


if __name__ == "__main__":
    main()
