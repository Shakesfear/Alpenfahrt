"""
Imports CC0 Blender-generated Swiss trees, interior cubemaps, fleet GLBs, and props
produced by `scripts/blender/*.py` into UE 5.9 `/Game/AlpenRide/`, and creates
`/Game/AlpenRide/Materials/M_GpsHeadUnitScreen` for textured head-unit telemetry.

Safe to run inside UnrealEditor-Cmd Python even when only a subset of generated
folders exists (missing directories are skipped cleanly).
"""
from __future__ import annotations

import glob
import os

import unreal

REPO_ROOT = r"D:\Projects\CyclingApp"
GEN_ROOT = os.path.join(REPO_ROOT, "assets", "generated")

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary


def _import_batch(src_dir: str, pattern: str, dest_game_path: str, is_texture: bool = False) -> int:
    if not os.path.isdir(src_dir):
        unreal.log(f"[AlpenRide GenImport] Skip missing folder: {src_dir}")
        return 0

    files = sorted(glob.glob(os.path.join(src_dir, pattern)))
    if not files:
        unreal.log(f"[AlpenRide GenImport] No {pattern} files in {src_dir}")
        return 0

    tasks = []
    for fpath in files:
        stem = os.path.splitext(os.path.basename(fpath))[0]
        task = unreal.AssetImportTask()
        task.filename = fpath
        task.destination_path = dest_game_path
        task.destination_name = stem
        task.replace_existing = True
        task.automated = True
        task.save = True
        tasks.append(task)

    asset_tools.import_asset_tasks(tasks)

    if is_texture:
        for fpath in files:
            stem = os.path.splitext(os.path.basename(fpath))[0]
            asset_path = f"{dest_game_path}/{stem}"
            tex = unreal.load_asset(asset_path)
            if tex:
                tex.set_editor_property("srgb", True)
                tex.set_editor_property("never_stream", False)
                eal.save_asset(asset_path, only_if_is_dirty=False)

    unreal.log(f"[AlpenRide GenImport] Imported {len(files)} assets -> {dest_game_path}")
    return len(files)


def _ensure_head_unit_material() -> None:
    dest_folder = "/Game/AlpenRide/Materials"
    mat_name = "M_GpsHeadUnitScreen"
    mat_path = f"{dest_folder}/{mat_name}"
    if eal.does_asset_exist(mat_path):
        unreal.log(f"[AlpenRide GenImport] Already exists: {mat_path}")
        return

    factory = unreal.MaterialFactoryNew()
    mat = asset_tools.create_asset(mat_name, dest_folder, unreal.Material, factory)
    if not mat:
        unreal.log_error(f"[AlpenRide GenImport] Failed to create {mat_path}")
        return

    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    tex_param = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -320, 0)
    tex_param.set_editor_property("parameter_name", "ScreenTex")
    mat_lib.connect_material_property(tex_param, "RGB", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    mat_lib.recompile_material(mat)
    eal.save_asset(mat_path, only_if_is_dirty=False)
    unreal.log(f"[AlpenRide GenImport] Created {mat_path}")


def main() -> None:
    total = 0
    total += _import_batch(os.path.join(GEN_ROOT, "trees"), "*.glb", "/Game/AlpenRide/Foliage/SwissSpecies")
    total += _import_batch(os.path.join(GEN_ROOT, "normalized_flora"), "*.glb", "/Game/AlpenRide/Foliage/Normalized")
    total += _import_batch(os.path.join(GEN_ROOT, "fleet_props"), "*.glb", "/Game/AlpenRide/Meshes/FleetAndProps")
    total += _import_batch(os.path.join(GEN_ROOT, "interiors"), "*.png", "/Game/AlpenRide/Textures/Interiors", is_texture=True)
    _ensure_head_unit_material()
    unreal.log(f"[AlpenRide GenImport] Finished (imported {total} generated files).")


if __name__ == "__main__":
    main()
