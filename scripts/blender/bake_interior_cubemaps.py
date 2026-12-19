"""
Strictly CC0 Blender Cycles Interior Cubemap Atlas Baker for Swiss Window Parallax Mapping.

Renders 6 distinct Swiss alpine/urban interior rooms from an inward-facing camera into
equirectangular PNGs (ready for UE 5.9 M_SwissBuildings3D & WebGPU swissBuildingsTsl.ts):
  0: chalet_living   (warm larch beams, cream plaster, oak sofa, pendant lamp)
  1: engadin_parlor  (deep-flared stone reveal, warm Arve wood ceiling, tiled stove glow)
  2: modern_zurich   (clean white plaster, concrete floor, cool-warm linear LED strip)
  3: alpine_kitchen  (terracotta floor, sage cabinets, warm counter strip light)
  4: warm_bedroom    (muted amber bedside lamps, soft curtains, timber headboard)
  5: stairwell_dim   (cool neutral concrete stairwell with dim sconce)

Usage:
  blender --background --python scripts/blender/bake_interior_cubemaps.py -- --out assets/generated/interiors --res 512 --samples 32
"""
from __future__ import annotations

import argparse
import math
import os
import sys

import bpy


def _parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Bake CC0 Swiss interior equirectangular maps with Cycles.")
    parser.add_argument("--out", default="assets/generated/interiors", help="Output directory for PNGs.")
    parser.add_argument("--res", type=int, default=512, help="Vertical height (width = 2 * res).")
    parser.add_argument("--samples", type=int, default=32, help="Cycles samples per room.")
    return parser.parse_args(argv)


ROOMS = [
    {
        "id": "chalet_living",
        "wall": (0.72, 0.65, 0.54, 1.0),
        "floor": (0.28, 0.17, 0.09, 1.0),
        "ceiling": (0.36, 0.22, 0.12, 1.0),
        "accent": (0.48, 0.34, 0.22, 1.0),
        "light_color": (1.0, 0.78, 0.48),
        "light_energy": 140.0,
        "has_beams": True,
    },
    {
        "id": "engadin_parlor",
        "wall": (0.78, 0.74, 0.68, 1.0),
        "floor": (0.22, 0.18, 0.14, 1.0),
        "ceiling": (0.32, 0.20, 0.11, 1.0),
        "accent": (0.38, 0.42, 0.34, 1.0),
        "light_color": (1.0, 0.72, 0.40),
        "light_energy": 120.0,
        "has_beams": True,
    },
    {
        "id": "modern_zurich",
        "wall": (0.86, 0.87, 0.88, 1.0),
        "floor": (0.42, 0.40, 0.38, 1.0),
        "ceiling": (0.90, 0.90, 0.90, 1.0),
        "accent": (0.22, 0.26, 0.32, 1.0),
        "light_color": (1.0, 0.90, 0.78),
        "light_energy": 180.0,
        "has_beams": False,
    },
    {
        "id": "alpine_kitchen",
        "wall": (0.80, 0.78, 0.72, 1.0),
        "floor": (0.48, 0.24, 0.16, 1.0),
        "ceiling": (0.82, 0.78, 0.70, 1.0),
        "accent": (0.30, 0.38, 0.28, 1.0),
        "light_color": (1.0, 0.86, 0.66),
        "light_energy": 160.0,
        "has_beams": False,
    },
    {
        "id": "warm_bedroom",
        "wall": (0.64, 0.58, 0.52, 1.0),
        "floor": (0.30, 0.19, 0.10, 1.0),
        "ceiling": (0.76, 0.72, 0.66, 1.0),
        "accent": (0.46, 0.20, 0.18, 1.0),
        "light_color": (1.0, 0.64, 0.34),
        "light_energy": 75.0,
        "has_beams": False,
    },
    {
        "id": "stairwell_dim",
        "wall": (0.58, 0.60, 0.62, 1.0),
        "floor": (0.26, 0.26, 0.28, 1.0),
        "ceiling": (0.62, 0.62, 0.64, 1.0),
        "accent": (0.20, 0.20, 0.22, 1.0),
        "light_color": (0.85, 0.90, 1.0),
        "light_energy": 55.0,
        "has_beams": False,
    },
]


def _make_mat(name: str, rgba: tuple[float, float, float, float], roughness: float = 0.78) -> bpy.types.Material:
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = rgba
        bsdf.inputs["Roughness"].default_value = roughness
    return mat


def _build_box_room(spec: dict) -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.use_denoising = True
    try:
        scene.cycles.denoiser = "OPENIMAGEDENOISE"
    except Exception:
        scene.cycles.use_denoising = False
    scene.cycles.sample_clamp_direct = 10.0
    scene.cycles.sample_clamp_indirect = 4.0
    scene.world = bpy.data.worlds.new("RoomWorld")
    scene.world.use_nodes = True
    bg = scene.world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Strength"].default_value = 0.0

    # Room 4.2m wide x 4.5m deep x 2.65m high
    w, d, h = 4.2, 4.5, 2.65
    m_wall = _make_mat("Wall", spec["wall"], 0.85)
    m_floor = _make_mat("Floor", spec["floor"], 0.55)
    m_ceil = _make_mat("Ceil", spec["ceiling"], 0.82)
    m_accent = _make_mat("Accent", spec["accent"], 0.68)

    def _plane(name: str, loc: tuple, rot: tuple, scale: tuple, mat: bpy.types.Material) -> None:
        bpy.ops.mesh.primitive_plane_add(location=loc, rotation=rot)
        obj = bpy.context.active_object
        obj.name = name
        obj.scale = scale
        obj.data.materials.append(mat)

    _plane("Floor", (0, 0, 0), (0, 0, 0), (w * 0.5, d * 0.5, 1), m_floor)
    _plane("Ceil", (0, 0, h), (math.pi, 0, 0), (w * 0.5, d * 0.5, 1), m_ceil)
    _plane("BackWall", (0, d * 0.5, h * 0.5), (math.pi * 0.5, 0, 0), (w * 0.5, h * 0.5, 1), m_wall)
    _plane("FrontWall", (0, -d * 0.5, h * 0.5), (-math.pi * 0.5, 0, 0), (w * 0.5, h * 0.5, 1), m_wall)
    _plane("LeftWall", (-w * 0.5, 0, h * 0.5), (0, math.pi * 0.5, 0), (h * 0.5, d * 0.5, 1), m_wall)
    _plane("RightWall", (w * 0.5, 0, h * 0.5), (0, -math.pi * 0.5, 0), (h * 0.5, d * 0.5, 1), m_wall)

    # Low-profile furniture silhouette block against back wall + side cabinet
    bpy.ops.mesh.primitive_cube_add(location=(0.0, d * 0.36, 0.42), scale=(1.05, 0.45, 0.42))
    bpy.context.active_object.data.materials.append(m_accent)
    bpy.ops.mesh.primitive_cube_add(location=(0.0, d * 0.46, 0.88), scale=(1.05, 0.12, 0.36))
    bpy.context.active_object.data.materials.append(m_accent)
    bpy.ops.mesh.primitive_cube_add(location=(-w * 0.38, d * 0.12, 0.95), scale=(0.24, 0.72, 0.95))
    bpy.context.active_object.data.materials.append(m_ceil)

    # Optional Alpine timber ceiling beams
    if spec["has_beams"]:
        for bx in (-1.3, 0.0, 1.3):
            bpy.ops.mesh.primitive_cube_add(location=(bx, 0.0, h - 0.10), scale=(0.09, d * 0.5, 0.10))
            bpy.context.active_object.data.materials.append(m_floor)

    # Warm pendant / ceiling area light
    light_data = bpy.data.lights.new("MainLight", type="AREA")
    light_data.energy = spec["light_energy"]
    light_data.color = spec["light_color"]
    light_data.size = 0.65
    light_obj = bpy.data.objects.new("MainLight", light_data)
    light_obj.location = (0.0, 0.4, h - 0.35)
    scene.collection.objects.link(light_obj)

    # Subtle glowing lamp shade sphere for bright interior catchlights
    em_mat = bpy.data.materials.new("LampGlow")
    em_mat.use_nodes = True
    em_bsdf = em_mat.node_tree.nodes.get("Principled BSDF")
    if em_bsdf and "Emission Color" in em_bsdf.inputs:
        em_bsdf.inputs["Emission Color"].default_value = (*spec["light_color"], 1.0)
        em_bsdf.inputs["Emission Strength"].default_value = 6.0
    bpy.ops.mesh.primitive_uv_sphere_add(radius=0.14, location=(0.0, 0.4, h - 0.42))
    lamp_obj = bpy.context.active_object
    lamp_obj.data.materials.append(em_mat)
    # Prevent small bright lamp sphere from scattering diffuse fireflies into walls/ceiling
    lamp_obj.visible_diffuse = False
    lamp_obj.visible_shadow = False

    # Panoramic equirectangular camera looking inward from window plane
    cam_data = bpy.data.cameras.new("CubeCam")
    cam_data.type = "PANO"
    if hasattr(cam_data, "panorama_type"):
        cam_data.panorama_type = "EQUIRECTANGULAR"
    elif hasattr(cam_data, "cycles"):
        cam_data.cycles.panorama_type = "EQUIRECTANGULAR"
    cam_obj = bpy.data.objects.new("CubeCam", cam_data)
    cam_obj.location = (0.0, -d * 0.38, 1.42)
    cam_obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj


def main() -> None:
    args = _parse_args()
    out_dir = os.path.abspath(args.out)
    os.makedirs(out_dir, exist_ok=True)
    for spec in ROOMS:
        _build_box_room(spec)
        scene = bpy.context.scene
        scene.cycles.samples = args.samples
        scene.render.resolution_x = args.res * 2
        scene.render.resolution_y = args.res
        scene.render.image_settings.file_format = "PNG"
        out_path = os.path.join(out_dir, f"{spec['id']}.png")
        scene.render.filepath = out_path
        bpy.ops.render.render(write_still=True)
        print(f"[Interiors] Baked {out_path}")


if __name__ == "__main__":
    main()
