"""
Strictly CC0 procedural Swiss vehicle fleet & alpine storytelling prop generator for Blender 3.6+/4.x.

Exports clean beveled GLB assets with normalized (0, 0, 0) ground pivots and separated
wheel meshes (`Wheel_FL`, `Wheel_FR`, `Wheel_RL`, `Wheel_RR` pivoted on axle centers):
  Vehicles:
    - swiss_postauto.glb        (Swiss PostBus yellow coach + black band + red stripe + LED sign)
    - swiss_sedan.glb           (European compact estate/sedan with tinted glass + lamps)
    - swiss_van.glb             (Alpine utility delivery van)
  Alpine Storytelling & Cycling Props:
    - swiss_cycling_arch.glb    (Sculpted truss/inflatable Swiss cycling arch with LED strip)
    - swiss_cattle_fence.glb    (Weathered larch 2-rail alpine pasture fence segment, 3m)
    - swiss_dry_stone_wall.glb  (Tapered Gotthard gneiss dry-stone wall segment, 3m)
    - swiss_alpine_bench.glb    (Slatted timber bench on stone legs)
    - swiss_village_fountain.glb (Octagonal granite Swiss Brunnen)
    - sbb_catenary_mast.glb     (Steel H-beam railway mast + cantilever arm)
    - swiss_wanderweg_signpost.glb (Yellow Wanderweg + red Veloland cycling signpost)

Usage:
  blender --background --python scripts/blender/generate_swiss_fleet_and_props.py -- --out assets/generated/fleet_props
"""
from __future__ import annotations

import argparse
import math
import os
import sys

import bpy


def _parse_args() -> argparse.Namespace:
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    parser = argparse.ArgumentParser(description="Generate CC0 Swiss fleet & alpine prop GLBs.")
    parser.add_argument("--out", default="assets/generated/fleet_props", help="Output directory for GLB files.")
    return parser.parse_args(argv)


def _clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def _make_mat(name: str, rgba: tuple[float, float, float, float], roughness: float = 0.45, metallic: float = 0.0, emission: tuple[float, float, float] | None = None, emission_strength: float = 0.0) -> bpy.types.Material:
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = rgba
        bsdf.inputs["Roughness"].default_value = roughness
        bsdf.inputs["Metallic"].default_value = metallic
        if emission and "Emission Color" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (*emission, 1.0)
            bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def _bevel_box(name: str, loc: tuple, size: tuple, mat: bpy.types.Material, bevel: float = 0.06, segs: int = 2) -> bpy.types.Object:
    bpy.ops.mesh.primitive_cube_add(location=loc)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (size[0] * 0.5, size[1] * 0.5, size[2] * 0.5)
    bpy.ops.object.transform_apply(scale=True)
    if bevel > 0.0:
        mod = obj.modifiers.new("Bevel", "BEVEL")
        mod.width = bevel
        mod.segments = segs
        bpy.ops.object.modifier_apply(modifier=mod.name)
    obj.data.materials.append(mat)
    return obj


def _add_wheel(name: str, loc: tuple, radius: float, width: float, mat_tire: bpy.types.Material, mat_rim: bpy.types.Material) -> None:
    bpy.ops.mesh.primitive_cylinder_add(vertices=20, radius=radius, depth=width, location=loc, rotation=(math.pi * 0.5, 0, 0))
    tire = bpy.context.active_object
    tire.name = name
    tire.data.materials.append(mat_tire)
    bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=radius * 0.58, depth=width * 1.04, location=loc, rotation=(math.pi * 0.5, 0, 0))
    rim = bpy.context.active_object
    rim.name = f"{name}_Rim"
    rim.data.materials.append(mat_rim)
    rim.parent = tire
    rim.matrix_parent_inverse = tire.matrix_world.inverted()


def _export_all(out_path: str) -> None:
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=out_path,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_materials="EXPORT",
    )
    print(f"[SwissFleet] Exported {out_path}")


def build_postauto(out_dir: str) -> None:
    _clear_scene()
    m_yellow = _make_mat("PostYellow", (0.98, 0.78, 0.0, 1.0), 0.24, 0.1)
    m_black = _make_mat("WindowBand", (0.04, 0.05, 0.06, 1.0), 0.10, 0.1)
    m_red = _make_mat("SwissRed", (0.82, 0.05, 0.07, 1.0), 0.28, 0.05)
    m_white = _make_mat("RoofWhite", (0.92, 0.92, 0.92, 1.0), 0.35)
    m_tire = _make_mat("Tire", (0.06, 0.06, 0.06, 1.0), 0.88)
    m_rim = _make_mat("Rim", (0.72, 0.74, 0.76, 1.0), 0.28, 0.9)
    m_head = _make_mat("Headlight", (1.0, 0.96, 0.86, 1.0), 0.1, 0.0, (1.0, 0.95, 0.8), 6.0)
    m_tail = _make_mat("Taillight", (0.9, 0.05, 0.05, 1.0), 0.15, 0.0, (1.0, 0.05, 0.03), 4.0)
    m_led = _make_mat("LedSign", (1.0, 0.70, 0.08, 1.0), 0.2, 0.0, (1.0, 0.65, 0.05), 3.5)

    # Lower body (X=forward, Y=left/right, Z=up), 12m long Swiss alpine coach
    _bevel_box("Body_Lower", (0.0, 0.0, 1.45), (12.0, 2.55, 1.95), m_yellow, 0.12, 3)
    _bevel_box("Body_Windows", (0.02, 0.0, 2.58), (11.75, 2.58, 1.08), m_black, 0.08, 2)
    _bevel_box("Body_Roof", (0.0, 0.0, 3.22), (11.85, 2.48, 0.36), m_white, 0.14, 3)
    _bevel_box("Stripe_Red", (0.0, 0.0, 1.88), (12.04, 2.57, 0.20), m_red, 0.01, 1)
    _bevel_box("Roof_AC", (0.5, 0.0, 3.48), (3.1, 1.55, 0.24), m_white, 0.06, 2)
    _bevel_box("Front_LedSign", (5.92, 0.0, 2.98), (0.08, 1.52, 0.22), m_led, 0.01, 1)
    for sy in (-0.88, 0.88):
        _bevel_box(f"Headlight_{sy:+.0f}", (6.01, sy, 0.92), (0.08, 0.34, 0.16), m_head, 0.02, 1)
        _bevel_box(f"Taillight_{sy:+.0f}", (-6.01, sy, 1.05), (0.08, 0.32, 0.24), m_tail, 0.02, 1)

    for name, wx, wy in [("Wheel_FL", 3.45, 1.18), ("Wheel_FR", 3.45, -1.18), ("Wheel_RL", -3.15, 1.18), ("Wheel_RR", -3.15, -1.18)]:
        _add_wheel(name, (wx, wy, 0.50), 0.50, 0.30, m_tire, m_rim)
    _export_all(os.path.join(out_dir, "swiss_postauto.glb"))


def build_sedan(out_dir: str) -> None:
    _clear_scene()
    m_paint = _make_mat("CarPaint", (0.14, 0.22, 0.32, 1.0), 0.20, 0.45)
    m_glass = _make_mat("CarGlass", (0.05, 0.07, 0.09, 1.0), 0.06, 0.1)
    m_tire = _make_mat("Tire", (0.06, 0.06, 0.06, 1.0), 0.88)
    m_rim = _make_mat("Rim", (0.76, 0.78, 0.80, 1.0), 0.24, 0.92)
    m_head = _make_mat("Headlight", (1.0, 0.96, 0.86, 1.0), 0.1, 0.0, (1.0, 0.95, 0.82), 5.0)
    m_tail = _make_mat("Taillight", (0.9, 0.05, 0.05, 1.0), 0.15, 0.0, (1.0, 0.04, 0.03), 4.0)

    _bevel_box("Chassis", (0.0, 0.0, 0.62), (4.65, 1.84, 0.68), m_paint, 0.14, 3)
    _bevel_box("Greenhouse", (-0.32, 0.0, 1.18), (2.65, 1.62, 0.56), m_glass, 0.16, 3)
    _bevel_box("RoofCap", (-0.35, 0.0, 1.44), (2.15, 1.50, 0.10), m_paint, 0.05, 2)
    for sy in (-0.64, 0.64):
        _bevel_box(f"Headlight_{sy:+.0f}", (2.31, sy, 0.66), (0.08, 0.34, 0.14), m_head, 0.02, 1)
        _bevel_box(f"Taillight_{sy:+.0f}", (-2.31, sy, 0.74), (0.08, 0.38, 0.14), m_tail, 0.02, 1)
    for name, wx, wy in [("Wheel_FL", 1.38, 0.84), ("Wheel_FR", 1.38, -0.84), ("Wheel_RL", -1.36, 0.84), ("Wheel_RR", -1.36, -0.84)]:
        _add_wheel(name, (wx, wy, 0.33), 0.33, 0.22, m_tire, m_rim)
    _export_all(os.path.join(out_dir, "swiss_sedan.glb"))


def build_van(out_dir: str) -> None:
    _clear_scene()
    m_white = _make_mat("VanWhite", (0.90, 0.91, 0.92, 1.0), 0.28, 0.1)
    m_glass = _make_mat("VanGlass", (0.05, 0.07, 0.09, 1.0), 0.08, 0.1)
    m_trim = _make_mat("VanTrim", (0.10, 0.10, 0.11, 1.0), 0.75)
    m_tire = _make_mat("Tire", (0.06, 0.06, 0.06, 1.0), 0.88)
    m_rim = _make_mat("Rim", (0.72, 0.74, 0.76, 1.0), 0.30, 0.85)

    _bevel_box("CargoBody", (-0.55, 0.0, 1.36), (4.20, 2.02, 2.04), m_white, 0.10, 3)
    _bevel_box("CabNose", (2.00, 0.0, 0.86), (1.05, 1.98, 1.02), m_white, 0.14, 3)
    _bevel_box("Windshield", (1.68, 0.0, 1.66), (0.55, 1.88, 0.72), m_glass, 0.05, 2)
    _bevel_box("Bumper", (2.52, 0.0, 0.48), (0.16, 2.00, 0.26), m_trim, 0.04, 2)
    for name, wx, wy in [("Wheel_FL", 1.72, 0.92), ("Wheel_FR", 1.72, -0.92), ("Wheel_RL", -1.65, 0.92), ("Wheel_RR", -1.65, -0.92)]:
        _add_wheel(name, (wx, wy, 0.37), 0.37, 0.24, m_tire, m_rim)
    _export_all(os.path.join(out_dir, "swiss_van.glb"))


def build_props(out_dir: str) -> None:
    def _mk_wood(): return _make_mat("WeatheredLarch", (0.34, 0.26, 0.18, 1.0), 0.86)
    def _mk_stone(): return _make_mat("GotthardGneiss", (0.44, 0.44, 0.43, 1.0), 0.90)
    def _mk_steel(): return _make_mat("GalvanizedSteel", (0.52, 0.54, 0.56, 1.0), 0.38, 0.85)
    def _mk_red(): return _make_mat("SwissRed", (0.84, 0.05, 0.07, 1.0), 0.35)
    def _mk_yellow(): return _make_mat("WanderYellow", (0.98, 0.79, 0.04, 1.0), 0.32)
    def _mk_led(): return _make_mat("ArchLed", (0.20, 0.88, 1.0, 1.0), 0.2, 0.0, (0.20, 0.88, 1.0), 5.0)

    # 1) Swiss Cycling Arch
    _clear_scene()
    m_red, m_led = _mk_red(), _mk_led()
    for sy in (-4.4, 4.4):
        _bevel_box(f"Pillar_{sy:+.0f}", (0.0, sy, 2.75), (0.85, 0.85, 5.5), m_red, 0.18, 3)
    _bevel_box("CrossBeam", (0.0, 0.0, 5.25), (0.88, 9.6, 0.95), m_red, 0.20, 3)
    _bevel_box("LedStrip", (0.46, 0.0, 5.25), (0.06, 7.6, 0.20), m_led, 0.01, 1)
    _export_all(os.path.join(out_dir, "swiss_cycling_arch.glb"))

    # 2) Cattle Fence (3m segment)
    _clear_scene()
    m_wood = _mk_wood()
    for px in (-1.5, 0.0, 1.5):
        _bevel_box(f"Post_{px:+.1f}", (px, 0.0, 0.58), (0.12, 0.12, 1.16), m_wood, 0.015, 1)
    for rz in (0.48, 0.94):
        _bevel_box(f"Rail_{rz:.2f}", (0.0, 0.0, rz), (3.12, 0.06, 0.12), m_wood, 0.01, 1)
    _export_all(os.path.join(out_dir, "swiss_cattle_fence.glb"))

    # 3) Dry-stone wall (3m segment)
    _clear_scene()
    m_stone = _mk_stone()
    _bevel_box("WallBase", (0.0, 0.0, 0.42), (3.0, 0.62, 0.84), m_stone, 0.05, 2)
    _bevel_box("WallCap", (0.0, 0.0, 0.88), (3.04, 0.66, 0.14), m_stone, 0.03, 2)
    _export_all(os.path.join(out_dir, "swiss_dry_stone_wall.glb"))

    # 4) Alpine Bench
    _clear_scene()
    m_wood, m_stone = _mk_wood(), _mk_stone()
    for sx in (-0.75, 0.75):
        _bevel_box(f"Leg_{sx:+.2f}", (sx, 0.0, 0.22), (0.12, 0.46, 0.44), m_stone, 0.02, 1)
    for iy in (-0.14, 0.0, 0.14):
        _bevel_box(f"Slat_{iy:+.2f}", (0.0, iy, 0.46), (1.90, 0.10, 0.045), m_wood, 0.008, 1)
    _bevel_box("Backrest", (0.0, -0.22, 0.78), (1.90, 0.05, 0.24), m_wood, 0.01, 1)
    _export_all(os.path.join(out_dir, "swiss_alpine_bench.glb"))

    # 5) Village Fountain (Brunnen)
    _clear_scene()
    m_stone, m_steel = _mk_stone(), _mk_steel()
    bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=1.15, depth=0.72, location=(0.0, 0.0, 0.36))
    bpy.context.active_object.data.materials.append(m_stone)
    _bevel_box("Pillar", (-0.98, 0.0, 0.92), (0.34, 0.34, 1.84), m_stone, 0.04, 2)
    _bevel_box("Spout", (-0.66, 0.0, 1.08), (0.42, 0.05, 0.05), m_steel, 0.01, 1)
    _export_all(os.path.join(out_dir, "swiss_village_fountain.glb"))

    # 6) SBB Catenary Mast
    _clear_scene()
    m_steel = _mk_steel()
    _bevel_box("Mast", (0.0, 0.0, 3.65), (0.28, 0.28, 7.3), m_steel, 0.02, 1)
    _bevel_box("Cantilever", (0.0, 1.65, 6.2), (0.08, 3.3, 0.10), m_steel, 0.01, 1)
    _bevel_box("StayRod", (0.0, 1.5, 6.65), (0.05, 3.1, 0.05), m_steel, 0.005, 1)
    _export_all(os.path.join(out_dir, "sbb_catenary_mast.glb"))

    # 7) Wanderweg / Veloland Signpost
    _clear_scene()
    m_steel, m_yellow, m_red = _mk_steel(), _mk_yellow(), _mk_red()
    bpy.ops.mesh.primitive_cylinder_add(vertices=12, radius=0.045, depth=2.65, location=(0.0, 0.0, 1.325))
    bpy.context.active_object.data.materials.append(m_steel)
    _bevel_box("Wanderweg", (0.36, 0.0, 2.38), (0.72, 0.02, 0.18), m_yellow, 0.005, 1)
    _bevel_box("Veloland", (-0.34, 0.0, 2.16), (0.68, 0.02, 0.18), m_red, 0.005, 1)
    _export_all(os.path.join(out_dir, "swiss_wanderweg_signpost.glb"))


def main() -> None:
    args = _parse_args()
    out_dir = os.path.abspath(args.out)
    os.makedirs(out_dir, exist_ok=True)
    build_postauto(out_dir)
    build_sedan(out_dir)
    build_van(out_dir)
    build_props(out_dir)


if __name__ == "__main__":
    main()
