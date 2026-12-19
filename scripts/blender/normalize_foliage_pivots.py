"""
Batch glTF/FBX Foliage Pivot Normalizer for Blender 3.6+/4.x.

Moves every imported flora asset's root origin cleanly to (bbox_center_x, bbox_center_y, min_z)
so UE 5.9 can delete all 11 hardcoded GetComponentPivotOffsetLocal hacks in
AlpenRideFoliageComponent.cpp after re-import!

Usage:
  blender --background --python scripts/blender/normalize_foliage_pivots.py -- \
    --in ue5/AlpenRideUE5/RawAssets --out assets/generated/normalized_flora
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import sys

import bpy
from mathutils import Vector


def _parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Normalize flora glTF/GLB/FBX pivots to (0, 0, baseZ).")
    parser.add_argument("--in", dest="in_dir", required=True, help="Root folder containing flora models.")
    parser.add_argument("--out", dest="out_dir", default="assets/generated/normalized_flora", help="Output GLB directory.")
    return parser.parse_args(argv)


def _import_asset(path: str) -> None:
    ext = os.path.splitext(path)[1].lower()
    if ext in (".gltf", ".glb"):
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == ".fbx":
        bpy.ops.import_scene.fbx(filepath=path)


def _normalize_scene_pivot() -> tuple[float, float, float]:
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH"]
    if not meshes:
        return (0.0, 0.0, 0.0)

    min_v = Vector((1e9, 1e9, 1e9))
    max_v = Vector((-1e9, -1e9, -1e9))
    for obj in meshes:
        for corner in obj.bound_box:
            wc = obj.matrix_world @ Vector(corner)
            min_v.x = min(min_v.x, wc.x)
            min_v.y = min(min_v.y, wc.y)
            min_v.z = min(min_v.z, wc.z)
            max_v.x = max(max_v.x, wc.x)
            max_v.y = max(max_v.y, wc.y)
            max_v.z = max(max_v.z, wc.z)

    shift = Vector(((min_v.x + max_v.x) * 0.5, (min_v.y + max_v.y) * 0.5, min_v.z))
    for obj in bpy.context.scene.objects:
        if obj.parent is None:
            obj.location -= shift
    bpy.context.view_layer.update()
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    return (round(shift.x, 4), round(shift.y, 4), round(shift.z, 4))


def main() -> None:
    args = _parse_args()
    in_root = os.path.abspath(args.in_dir)
    out_root = os.path.abspath(args.out_dir)
    os.makedirs(out_root, exist_ok=True)

    candidates: list[str] = []
    for ext in ("*.gltf", "*.glb", "*.fbx"):
        candidates.extend(glob.glob(os.path.join(in_root, "**", ext), recursive=True))
    candidates.sort()

    report = []
    for src in candidates:
        stem = os.path.splitext(os.path.basename(src))[0]
        bpy.ops.wm.read_factory_settings(use_empty=True)
        _import_asset(src)
        shift_m = _normalize_scene_pivot()
        dst = os.path.join(out_root, f"{stem}.glb")
        bpy.ops.export_scene.gltf(
            filepath=dst,
            export_format="GLB",
            export_yup=True,
            export_apply=True,
            export_materials="EXPORT",
        )
        report.append({"source": src, "output": dst, "pivotShiftM": shift_m})
        print(f"[PivotNorm] {stem}: shifted by {shift_m} m -> {dst}")

    with open(os.path.join(out_root, "pivot_report.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, indent=2)
    print(f"[PivotNorm] Completed {len(report)} assets.")


if __name__ == "__main__":
    main()
