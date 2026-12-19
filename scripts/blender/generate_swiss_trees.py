"""
Strictly CC0 procedural multi-seed Swiss Alpine tree generator for Blender 3.6+/4.x.

Generates 5 authentic European/Swiss species with normalized (0, 0, 0) base pivots,
distinct Bark and Leaf material slots, and vertex-color wind/AO channels:
  - R: trunk bend weight (normalized height^2)
  - G: branch/needle tip flutter weight
  - B: canopy inner ambient occlusion (0.25 core -> 1.0 outer crown)
  - A: deciduous autumn-tint eligibility (1.0 on larix_decidua/beech/birch, 0.0 on spruce/mugo)

Species:
  - picea_abies   (Norway Spruce)
  - larix_decidua (European Larch — Golden Larch autumn flip compatible)
  - fagus_sylvatica (European Beech)
  - betula_pendula  (Silver Birch)
  - pinus_mugo      (Alpine Dwarf Pine / Legfoehre)

Usage:
  blender --background --python scripts/blender/generate_swiss_trees.py -- --out assets/generated/trees --seeds 2
"""
from __future__ import annotations

import argparse
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector


def _parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Generate CC0 Swiss Alpine tree GLBs.")
    parser.add_argument("--out", default="assets/generated/trees", help="Output directory for GLB files.")
    parser.add_argument("--seeds", type=int, default=2, help="Number of seed variants per species.")
    return parser.parse_args(argv)


def _clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def _make_pbr_mat(name: str, base_rgba: tuple[float, float, float, float], roughness: float, alpha_cutout: bool = False) -> bpy.types.Material:
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = base_rgba
        bsdf.inputs["Roughness"].default_value = roughness
        if "Specular IOR Level" in bsdf.inputs:
            bsdf.inputs["Specular IOR Level"].default_value = 0.25
        if alpha_cutout and hasattr(mat, "blend_method"):
            mat.blend_method = "CLIP"
            mat.alpha_threshold = 0.45
    return mat


def _add_tapered_tube(
    bm: bmesh.types.BMesh,
    pts: list[Vector],
    radii: list[float],
    sides: int,
    mat_idx: int,
    color_layer,
    tree_height: float,
    autumn_flag: float,
) -> None:
    rings: list[list[bmesh.types.BMVert]] = []
    for idx, (pt, rad) in enumerate(zip(pts, radii)):
        if idx < len(pts) - 1:
            tangent = (pts[idx + 1] - pt).normalized()
        else:
            tangent = (pt - pts[idx - 1]).normalized()
        ref = Vector((1.0, 0.0, 0.0)) if abs(tangent.z) > 0.92 else Vector((0.0, 0.0, 1.0))
        side_a = tangent.cross(ref).normalized()
        side_b = tangent.cross(side_a).normalized()
        ring = []
        for s in range(sides):
            ang = (s / sides) * math.tau
            offset = (side_a * math.cos(ang) + side_b * math.sin(ang)) * rad
            ring.append(bm.verts.new(pt + offset))
        rings.append(ring)

    for r_idx in range(len(rings) - 1):
        r0 = rings[r_idx]
        r1 = rings[r_idx + 1]
        for s in range(sides):
            sn = (s + 1) % sides
            face = bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
            face.material_index = mat_idx
            face.smooth = True
            for loop in face.loops:
                h_norm = max(0.0, min(1.0, loop.vert.co.z / max(0.1, tree_height)))
                loop[color_layer] = (h_norm * h_norm, 0.05 * h_norm, 0.55 + 0.35 * h_norm, autumn_flag)


def _add_foliage_card(
    bm: bmesh.types.BMesh,
    center: Vector,
    forward: Vector,
    up_hint: Vector,
    width: float,
    length: float,
    mat_idx: int,
    color_layer,
    tree_height: float,
    crown_radius: float,
    autumn_flag: float,
) -> None:
    fwd = forward.normalized()
    right = fwd.cross(up_hint)
    if right.length < 1e-4:
        right = fwd.cross(Vector((1.0, 0.0, 0.0)))
    right.normalize()
    up = right.cross(fwd).normalized()

    # Crossed slightly cambered diamond cluster card (avoids flat cardboard silhouettes)
    for tilt in (-0.32, 0.32):
        r_vec = right * math.cos(tilt) + up * math.sin(tilt)
        p0 = center - fwd * (length * 0.1)
        p1 = center + fwd * (length * 0.45) - r_vec * (width * 0.5)
        p2 = center + fwd * length + up * (length * 0.08)
        p3 = center + fwd * (length * 0.45) + r_vec * (width * 0.5)
        verts = [bm.verts.new(p) for p in (p0, p1, p2, p3)]
        face = bm.faces.new(verts)
        face.material_index = mat_idx
        face.smooth = True
        for i, loop in enumerate(face.loops):
            vco = loop.vert.co
            h_norm = max(0.0, min(1.0, vco.z / max(0.1, tree_height)))
            rad_norm = max(0.0, min(1.0, math.hypot(vco.x, vco.y) / max(0.2, crown_radius)))
            tip_flutter = 0.35 if i == 2 else (0.18 if i in (1, 3) else 0.04)
            ao = max(0.28, min(1.0, 0.30 + 0.42 * rad_norm + 0.28 * h_norm))
            loop[color_layer] = (h_norm * h_norm, tip_flutter, ao, autumn_flag)


def build_conifer(species: str, seed: int) -> bpy.types.Object:
    rng = random.Random(seed)
    bm = bmesh.new()
    color_layer = bm.loops.layers.color.new("Col")

    if species == "picea_abies":
        height = rng.uniform(16.0, 23.0)
        base_r = rng.uniform(0.32, 0.44)
        tiers = rng.randint(15, 19)
        max_rad = rng.uniform(3.0, 4.1)
        droop = 0.36
        autumn_flag = 0.0
        bark_rgba = (0.16, 0.11, 0.08, 1.0)
        leaf_rgba = (0.09, 0.19, 0.08, 1.0)
    elif species == "larix_decidua":
        height = rng.uniform(14.0, 20.0)
        base_r = rng.uniform(0.26, 0.36)
        tiers = rng.randint(12, 16)
        max_rad = rng.uniform(2.9, 3.8)
        droop = 0.22
        autumn_flag = 1.0  # Eligible for SeasonParams Golden Larch shift!
        bark_rgba = (0.20, 0.14, 0.10, 1.0)
        leaf_rgba = (0.20, 0.33, 0.11, 1.0)
    else:  # pinus_mugo (gnarled alpine dwarf pine)
        height = rng.uniform(2.2, 3.6)
        base_r = rng.uniform(0.11, 0.16)
        tiers = rng.randint(5, 7)
        max_rad = rng.uniform(2.0, 3.1)
        droop = -0.18
        autumn_flag = 0.0
        bark_rgba = (0.18, 0.14, 0.12, 1.0)
        leaf_rgba = (0.08, 0.18, 0.09, 1.0)

    trunk_pts = []
    trunk_r = []
    segs = 8
    lean_x = rng.uniform(-0.35, 0.35) * (1.8 if species == "pinus_mugo" else 0.4)
    lean_y = rng.uniform(-0.35, 0.35) * (1.8 if species == "pinus_mugo" else 0.4)
    for i in range(segs + 1):
        t = i / segs
        wobble_x = math.sin(t * math.pi * 1.4 + seed) * 0.14 * t + lean_x * t * t
        wobble_y = math.cos(t * math.pi * 1.2 + seed) * 0.14 * t + lean_y * t * t
        trunk_pts.append(Vector((wobble_x, wobble_y, t * height)))
        trunk_r.append(max(0.03, base_r * ((1.0 - t) ** 1.15)))
    _add_tapered_tube(bm, trunk_pts, trunk_r, 8, 0, color_layer, height, autumn_flag)

    start_frac = 0.12 if species != "larix_decidua" else 0.24
    for ti in range(tiers):
        tf = ti / max(1, tiers - 1)
        hf = start_frac + tf * (0.94 - start_frac)
        z = hf * height
        envelope = ((1.0 - tf) ** (0.85 if species != "pinus_mugo" else 0.65))
        tier_len = max(0.55, max_rad * envelope * rng.uniform(0.86, 1.12))
        n_branches = rng.randint(5, 7) if tf < 0.7 else rng.randint(3, 5)
        origin = Vector((lean_x * hf * hf, lean_y * hf * hf, z))

        for bi in range(n_branches):
            ang = (bi / n_branches) * math.tau + ti * 0.63 + rng.uniform(-0.22, 0.22)
            dx, dy = math.cos(ang), math.sin(ang)
            b_mid = origin + Vector((dx * tier_len * 0.55, dy * tier_len * 0.55, -tier_len * droop * 0.45))
            b_tip = origin + Vector((dx * tier_len, dy * tier_len, -tier_len * droop + rng.uniform(0.08, 0.28)))
            _add_tapered_tube(bm, [origin, b_mid, b_tip], [0.055 * envelope + 0.015, 0.032, 0.012], 5, 0, color_layer, height, autumn_flag)

            for sub in (0.35, 0.65, 0.92):
                pos = origin.lerp(b_tip, sub)
                card_len = tier_len * rng.uniform(0.45, 0.70)
                card_w = card_len * rng.uniform(0.55, 0.80)
                fwd = Vector((dx, dy, -droop * 0.4 + rng.uniform(-0.15, 0.25)))
                _add_foliage_card(bm, pos, fwd, Vector((0, 0, 1)), card_w, card_len, 1, color_layer, height, max_rad, autumn_flag)

    return _finalize_object(f"{species}_s{seed}", bm, [
        _make_pbr_mat(f"M_{species}_Bark", bark_rgba, 0.88),
        _make_pbr_mat(f"M_{species}_Foliage", leaf_rgba, 0.66, alpha_cutout=True),
    ])


def build_broadleaf(species: str, seed: int) -> bpy.types.Object:
    rng = random.Random(seed)
    bm = bmesh.new()
    color_layer = bm.loops.layers.color.new("Col")

    if species == "betula_pendula":
        height = rng.uniform(11.0, 16.0)
        base_r = rng.uniform(0.18, 0.24)
        crown_r = rng.uniform(2.8, 3.8)
        bark_rgba = (0.76, 0.73, 0.68, 1.0)
        leaf_rgba = (0.24, 0.39, 0.14, 1.0)
        branch_count = 10
    else:  # fagus_sylvatica (European Beech)
        height = rng.uniform(14.0, 20.0)
        base_r = rng.uniform(0.36, 0.48)
        crown_r = rng.uniform(4.8, 6.4)
        bark_rgba = (0.34, 0.33, 0.30, 1.0)
        leaf_rgba = (0.14, 0.28, 0.09, 1.0)
        branch_count = 12

    split_h = height * rng.uniform(0.28, 0.42)
    trunk_pts = [
        Vector((0.0, 0.0, 0.0)),
        Vector((rng.uniform(-0.15, 0.15), rng.uniform(-0.15, 0.15), split_h * 0.55)),
        Vector((rng.uniform(-0.22, 0.22), rng.uniform(-0.22, 0.22), split_h)),
    ]
    _add_tapered_tube(bm, trunk_pts, [base_r, base_r * 0.80, base_r * 0.65], 8, 0, color_layer, height, 1.0)

    crown_origin = trunk_pts[-1]
    for bi in range(branch_count):
        ang = (bi / branch_count) * math.tau + rng.uniform(-0.25, 0.25)
        elev = rng.uniform(0.45, 1.15)
        blen = crown_r * rng.uniform(0.75, 1.15)
        d = Vector((math.cos(ang), math.sin(ang), elev)).normalized()
        mid = crown_origin + d * (blen * 0.55) + Vector((0, 0, rng.uniform(0.2, 0.7)))
        tip = crown_origin + d * blen + Vector((rng.uniform(-0.4, 0.4), rng.uniform(-0.4, 0.4), rng.uniform(0.1, 0.8)))
        _add_tapered_tube(bm, [crown_origin, mid, tip], [base_r * 0.42, base_r * 0.22, 0.03], 6, 0, color_layer, height, 1.0)

        for ci in range(5):
            t_pos = mid.lerp(tip, rng.uniform(0.2, 1.0)) + Vector((rng.uniform(-0.9, 0.9), rng.uniform(-0.9, 0.9), rng.uniform(-0.4, 0.9)))
            fwd = Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-0.25, 0.65)))
            _add_foliage_card(
                bm, t_pos, fwd, Vector((0, 0, 1)),
                rng.uniform(1.4, 2.3), rng.uniform(1.6, 2.6),
                1, color_layer, height, crown_r, 1.0,
            )

    return _finalize_object(f"{species}_s{seed}", bm, [
        _make_pbr_mat(f"M_{species}_Bark", bark_rgba, 0.86),
        _make_pbr_mat(f"M_{species}_Leaves", leaf_rgba, 0.62, alpha_cutout=True),
    ])


def _finalize_object(name: str, bm: bmesh.types.BMesh, mats: list[bpy.types.Material]) -> bpy.types.Object:
    # Ensure exact baseZ == 0 pivot normalization
    min_z = min((v.co.z for v in bm.verts), default=0.0)
    if abs(min_z) > 1e-5:
        bmesh.ops.translate(bm, verts=bm.verts, vec=(0.0, 0.0, -min_z))
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    for m in mats:
        obj.data.materials.append(m)
    bpy.context.collection.objects.link(obj)
    return obj


def _export_glb(obj: bpy.types.Object, out_path: str) -> None:
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        use_selection=True,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_materials="EXPORT",
        export_attributes=True,
    )
    print(f"[SwissTrees] Exported {out_path}")


def main() -> None:
    args = _parse_args()
    out_dir = os.path.abspath(args.out)
    species_list = [
        ("picea_abies", build_conifer),
        ("larix_decidua", build_conifer),
        ("pinus_mugo", build_conifer),
        ("fagus_sylvatica", build_broadleaf),
        ("betula_pendula", build_broadleaf),
    ]
    for sp_name, builder in species_list:
        for s_idx in range(1, args.seeds + 1):
            _clear_scene()
            seed = abs(hash((sp_name, s_idx))) % 100000
            obj = builder(sp_name, seed)
            _export_glb(obj, os.path.join(out_dir, f"{sp_name}_v{s_idx}.glb"))


if __name__ == "__main__":
    main()
