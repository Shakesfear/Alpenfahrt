"""
AlpenRide Virtual Cyclist Phase 0 — Reproducible CC0 Parametric Skeletal Mesh & Rig Generator
Runs headless in Blender 5.0.1+:
  blender --background --python scripts/blender/build_cyclist_rig.py

Outputs:
  1. ue5/AlpenRideUE5/RawAssets/ProceduralMeshes/SK_AlpenCyclist.fbx
     - Single watertight, pure-quad Catmull-Clark subdivided anatomical cyclist mesh
     - 26-bone cycling armature (pelvis, 3-bone spine, neck, head, ponytail, clavicles, arms, hands, index, legs, feet, toes)
     - 6 non-destructive UE5 Morph Targets (Shape Keys, all initialized cleanly to 0.0):
         SexFem, BmiVolume, QuadFlexL, QuadFlexR, BreathExpand, PonytailShow
     - 10 clean material slots ready for Phase 0 & Phase 1 PBR/SSS/weather shaders
     - Clean UVs across every anatomical island
  2. Optional 4-panel Workbench orthographic turnaround preview PNG (when --preview <path> is passed)
"""

import math
import os
import sys
import bpy
import bmesh
from mathutils import Vector, Euler

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
OUT_FBX = os.path.join(REPO_ROOT, "ue5", "AlpenRideUE5", "RawAssets", "ProceduralMeshes", "SK_AlpenCyclist.fbx")

PREVIEW_PATH = None
if "--" in sys.argv:
    extra = sys.argv[sys.argv.index("--") + 1:]
    if "--preview" in extra:
        idx = extra.index("--preview")
        if idx + 1 < len(extra):
            PREVIEW_PATH = extra[idx + 1]

# ---------------------------------------------------------------------------
# Material Slot Registry (exact order bound by UE5 import script)
# ---------------------------------------------------------------------------
MAT_SPECS = [
    ("MatJersey",      (0.76, 0.05, 0.08, 1.0), 0.78, 0.0),
    ("MatBib",         (0.05, 0.055, 0.065, 1.0), 0.74, 0.0),
    ("MatSkin",        (0.76, 0.54, 0.42, 1.0), 0.52, 0.0),
    ("MatWhite",       (0.92, 0.93, 0.95, 1.0), 0.24, 0.0),
    ("MatFrameAccent", (0.76, 0.05, 0.08, 1.0), 0.22, 0.05),
    ("MatVisor",       (0.03, 0.04, 0.07, 1.0), 0.10, 0.35),
    ("MatGlove",       (0.07, 0.075, 0.085, 1.0), 0.68, 0.0),
    ("MatCarbon",      (0.04, 0.043, 0.050, 1.0), 0.22, 0.15),
    ("MatSwissCross",  (0.95, 0.96, 0.97, 1.0), 0.74, 0.0),
    ("MatHair",        (0.11, 0.075, 0.050, 1.0), 0.62, 0.0),
    # Phase 1 Weather-Adaptive Apparel Zones (seamlessly swap bare skin <-> warmers / rain sleeves / winter tights / buff / overshoes!)
    ("MatArmLower",    (0.76, 0.54, 0.42, 1.0), 0.52, 0.0),
    ("MatLegLower",    (0.76, 0.54, 0.42, 1.0), 0.52, 0.0),
    ("MatNeckBuff",    (0.76, 0.54, 0.42, 1.0), 0.52, 0.0),
    ("MatShoeUpper",   (0.92, 0.93, 0.95, 1.0), 0.24, 0.0),
    ("MatSock",        (0.92, 0.93, 0.95, 1.0), 0.65, 0.0),
]
MAT_IDX = {name: i for i, (name, _, _, _) in enumerate(MAT_SPECS)}

# ---------------------------------------------------------------------------
# Canonical 178 cm Pro Cyclist Armature (Blender meters: +X fwd, +Y left, +Z up)
# ---------------------------------------------------------------------------
BONE_DEFS = [
    ("root",        None,         ( 0.000,  0.000, 0.000), ( 0.000,  0.000, 0.120)),
    ("pelvis",      "root",       ( 0.000,  0.000, 0.945), ( 0.000,  0.000, 1.035)),
    ("spine_01",    "pelvis",     ( 0.000,  0.000, 1.035), ( 0.004,  0.000, 1.180)),
    ("spine_02",    "spine_01",   ( 0.004,  0.000, 1.180), ( 0.000,  0.000, 1.335)),
    ("spine_03",    "spine_02",   ( 0.000,  0.000, 1.335), (-0.006,  0.000, 1.490)),
    ("neck_01",     "spine_03",   (-0.006,  0.000, 1.490), ( 0.004,  0.000, 1.575)),
    ("head",        "neck_01",    ( 0.004,  0.000, 1.575), ( 0.008,  0.000, 1.775)),
    ("ponytail",    "head",       (-0.094,  0.000, 1.662), (-0.215,  0.000, 1.558)),

    # Left arm (+Y in Blender -> -Y in UE5)
    ("clavicle_l",  "spine_03",   ( 0.002,  0.032, 1.445), (-0.005,  0.184, 1.425)),
    ("upperarm_l",  "clavicle_l", (-0.005,  0.184, 1.425), (-0.025,  0.420, 1.198)),
    ("lowerarm_l",  "upperarm_l", (-0.025,  0.420, 1.198), ( 0.015,  0.626, 0.990)),
    ("hand_l",      "lowerarm_l", ( 0.015,  0.626, 0.990), ( 0.044,  0.692, 0.924)),
    ("index_l",     "hand_l",     ( 0.056,  0.674, 0.933), ( 0.082,  0.712, 0.890)),

    # Right arm (-Y in Blender -> +Y in UE5)
    ("clavicle_r",  "spine_03",   ( 0.002, -0.032, 1.445), (-0.005, -0.184, 1.425)),
    ("upperarm_r",  "clavicle_r", (-0.005, -0.184, 1.425), (-0.025, -0.420, 1.198)),
    ("lowerarm_r",  "upperarm_r", (-0.025, -0.420, 1.198), ( 0.015, -0.626, 0.990)),
    ("hand_r",      "lowerarm_r", ( 0.015, -0.626, 0.990), ( 0.044, -0.692, 0.924)),
    ("index_r",     "hand_r",     ( 0.056, -0.674, 0.933), ( 0.082, -0.712, 0.890)),

    # Left leg (+Y in Blender -> -Y in UE5)
    ("thigh_l",     "pelvis",     ( 0.000,  0.102, 0.944), ( 0.012,  0.102, 0.508)),
    ("calf_l",      "thigh_l",    ( 0.012,  0.102, 0.508), ( 0.000,  0.105, 0.088)),
    ("foot_l",      "calf_l",     ( 0.000,  0.105, 0.088), ( 0.132,  0.105, 0.034)),
    ("toe_l",       "foot_l",     ( 0.132,  0.105, 0.034), ( 0.205,  0.105, 0.028)),

    # Right leg (-Y in Blender -> +Y in UE5)
    ("thigh_r",     "pelvis",     ( 0.000, -0.102, 0.944), ( 0.012, -0.102, 0.508)),
    ("calf_r",      "thigh_r",    ( 0.012, -0.102, 0.508), ( 0.000, -0.105, 0.088)),
    ("foot_r",      "calf_r",     ( 0.000, -0.105, 0.088), ( 0.132, -0.105, 0.034)),
    ("toe_r",       "foot_r",     ( 0.132, -0.105, 0.034), ( 0.205, -0.105, 0.028)),
]
BONE_MAP = {b[0]: (Vector(b[2]), Vector(b[3])) for b in BONE_DEFS}


def smoothstep(edge0, edge1, x):
    t = max(0.0, min(1.0, (x - edge0) / max(1e-6, edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    scene.unit_settings.scale_length = 1.0


def create_materials(obj):
    for name, rgba, rough, metal in MAT_SPECS:
        mat = bpy.data.materials.new(name=name)
        bsdf = mat.node_tree.nodes.get("Principled BSDF") if mat.node_tree else None
        if bsdf:
            bsdf.inputs["Base Color"].default_value = rgba
            bsdf.inputs["Roughness"].default_value = rough
            bsdf.inputs["Metallic"].default_value = metal
        mat.diffuse_color = rgba
        obj.data.materials.append(mat)


def add_uv_grid_tube(bm, rings, mat_idx, uv_layer, u_scale=1.0, v_start=0.0, v_end=1.0, close_u=True, cap_start=False, cap_end=False):
    n_r = len(rings)
    n_c = len(rings[0])
    faces = []
    for r in range(n_r - 1):
        v0 = v_start + (v_end - v_start) * (r / max(1, n_r - 1))
        v1 = v_start + (v_end - v_start) * ((r + 1) / max(1, n_r - 1))
        col_count = n_c if close_u else (n_c - 1)
        for c in range(col_count):
            c_next = (c + 1) % n_c
            u0 = u_scale * (c / n_c)
            u1 = u_scale * ((c + 1) / n_c)
            verts = [rings[r][c], rings[r][c_next], rings[r + 1][c_next], rings[r + 1][c]]
            try:
                f = bm.faces.new(verts)
                f.material_index = mat_idx
                f.smooth = True
                for loop, uv in zip(f.loops, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]):
                    loop[uv_layer].uv = uv
                faces.append(f)
            except ValueError:
                pass
    if cap_start and n_c >= 4:
        center_pos = sum((v.co for v in rings[0]), Vector()) / n_c
        cv = bm.verts.new(center_pos)
        for c in range(n_c):
            c_next = (c + 1) % n_c
            try:
                f = bm.faces.new([rings[0][c_next], rings[0][c], cv])
                f.material_index = mat_idx
                f.smooth = True
                faces.append(f)
            except ValueError:
                pass
    if cap_end and n_c >= 4:
        center_pos = sum((v.co for v in rings[-1]), Vector()) / n_c
        cv = bm.verts.new(center_pos)
        for c in range(n_c):
            c_next = (c + 1) % n_c
            try:
                f = bm.faces.new([rings[-1][c], rings[-1][c_next], cv])
                f.material_index = mat_idx
                f.smooth = True
                faces.append(f)
            except ValueError:
                pass
    return faces


def add_ellipsoid_part(bm, center, radii, rot_euler, stacks, slices, mat_idx, uv_layer, part_tag, tag_layer):
    rot_m = Euler(rot_euler, 'XYZ').to_matrix()
    rings = []
    for st in range(stacks + 1):
        phi = 0.06 + (math.pi - 0.12) * (st / stacks)
        sp = math.sin(phi)
        cp = math.cos(phi)
        ring = []
        for sl in range(slices):
            th = 2.0 * math.pi * (sl / slices)
            local = Vector((sp * math.cos(th) * radii[0], sp * math.sin(th) * radii[1], cp * radii[2]))
            v = bm.verts.new(Vector(center) + rot_m @ local)
            v[tag_layer] = part_tag
            ring.append(v)
        rings.append(ring)
    faces = add_uv_grid_tube(bm, rings, mat_idx, uv_layer, 1.0, 0.0, 1.0, True, True, True)
    for f in faces:
        for v in f.verts:
            v[tag_layer] = part_tag
    return faces


def add_lofted_accessory(bm, ring_defs, slices, mat_idx, uv_layer, part_tag, tag_layer, cap_start=True, cap_end=True):
    rings = []
    for rd in ring_defs:
        c, au, av, rup, run, rv = rd[:6]
        fn = rd[6] if len(rd) > 6 else None
        ring = []
        for sl in range(slices):
            th = 2.0 * math.pi * (sl / slices)
            ct = math.cos(th)
            st = math.sin(th)
            ru = rup if ct >= 0.0 else run
            du = ct * ru
            dv = st * rv
            if fn:
                du, dv = fn(th, du, dv)
            v = bm.verts.new(c + au * du + av * dv)
            v[tag_layer] = part_tag
            ring.append(v)
        rings.append(ring)
    faces = add_uv_grid_tube(bm, rings, mat_idx, uv_layer, 1.0, 0.0, 1.0, True, cap_start, cap_end)
    for f in faces:
        for v in f.verts:
            v[tag_layer] = part_tag
    return faces


# ---------------------------------------------------------------------------
# Anatomical Body Cross-Section Evaluator (Lean Athletic Pro Cyclist!)
# ---------------------------------------------------------------------------
def trunk_ring_point(theta, z, cx, rx_front, rx_back, ry, shape_mode="body"):
    ct = math.cos(theta)
    st = math.sin(theta)
    rx = rx_front if ct >= 0.0 else rx_back
    x = cx + ct * rx
    y = st * ry

    if shape_mode == "pelvis":
        if ct < 0.0:
            cleft = math.exp(-((abs(st) / 0.22) ** 2)) * 0.011
            cheek = math.exp(-(((abs(st) - 0.54) / 0.34) ** 2)) * 0.014
            x += cleft - cheek * (-ct)
        if ct > 0.3:
            x -= 0.005 * (ct - 0.3)

    elif shape_mode == "waist":
        # Natural lumbar lordosis groove on back, flat lean core in front
        if ct < -0.4:
            x += math.exp(-((abs(st) / 0.22) ** 2)) * 0.008

    elif shape_mode == "chest":
        if ct > 0.0:
            pec = math.exp(-(((abs(st) - 0.44) / 0.35) ** 2)) * 0.009 * ct
            sternum = math.exp(-((abs(st) / 0.16) ** 2)) * 0.005 * ct
            x += pec - sternum
        else:
            spine_groove = math.exp(-((abs(st) / 0.20) ** 2)) * 0.009 * (-ct)
            scapula = math.exp(-(((abs(st) - 0.50) / 0.30) ** 2)) * 0.010 * (-ct)
            x += spine_groove - scapula

    elif shape_mode == "shoulder_top":
        if ct < 0.0:
            x += math.exp(-((abs(st) / 0.22) ** 2)) * 0.006 * (-ct)

    elif shape_mode == "chin":
        # Clean angular jaw & submental chin contour (no bulbous balloon under jaw!)
        if ct > 0.0:
            chin = math.exp(-((abs(st) / 0.34) ** 2)) * 0.012 * (ct ** 2)
            x += chin
            y *= (1.0 - 0.22 * max(0.0, ct))
        else:
            # Occipital taper into nape
            y *= 0.90

    elif shape_mode == "face_mouth":
        if ct > 0.0:
            lips = math.exp(-((abs(st) / 0.26) ** 2)) * 0.008 * (ct ** 2)
            x += lips
            y *= (1.0 - 0.14 * max(0.0, ct))

    elif shape_mode == "face_nose":
        if ct > 0.0:
            nose = math.exp(-((abs(st) / 0.14) ** 2)) * 0.019 * (ct ** 2)
            cheek = math.exp(-(((abs(st) - 0.52) / 0.24) ** 2)) * 0.006 * ct
            x += nose + cheek
            y *= (1.0 - 0.08 * max(0.0, ct))

    elif shape_mode == "brow":
        if ct > 0.0:
            brow = math.exp(-((abs(st) / 0.48) ** 2)) * 0.006 * ct
            x += brow

    return Vector((x, y, z))


def build_base_cyclist_mesh():
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    tag_layer = bm.verts.layers.int.new("PartTag")

    N_TRUNK = 24  # 0=+X front, 6=+Y left, 12=-X back, 18=-Y right

    # 1. TRUNK RINGS — Lean, athletic pro-tour cyclist S-curve!
    # (z, cx, rx_front, rx_back, ry, mode, mat_above_ring)
    trunk_spec = [
        # 0: Lower gluteal fold / smooth thigh-pelvis split (matches outer thigh width cleanly!)
        (0.870, -0.006, 0.092, 0.114, 0.166, "pelvis",       MAT_IDX["MatBib"]),
        # 1: Mid pelvis / hip trochanters
        (0.922, -0.005, 0.098, 0.124, 0.168, "pelvis",       MAT_IDX["MatBib"]),
        # 2: Upper glutes / iliac crest
        (0.975, -0.002, 0.098, 0.112, 0.158, "pelvis",       MAT_IDX["MatBib"]),
        # 3: Bib-to-Jersey hem seam
        (1.028,  0.002, 0.096, 0.098, 0.144, "waist",        MAT_IDX["MatJersey"]),
        # 4: Lean athletic waist (natural lumbar inward curve!)
        (1.095,  0.005, 0.096, 0.094, 0.140, "waist",        MAT_IDX["MatJersey"]),
        # 5: Lower ribcage / obliques
        (1.170,  0.006, 0.104, 0.102, 0.152, "chest",        MAT_IDX["MatJersey"]),
        # 6: Mid ribcage / lats
        (1.245,  0.004, 0.112, 0.110, 0.166, "chest",        MAT_IDX["MatJersey"]),
        # 7: Armpit bottom ring (row 0 of shoulder socket)
        (1.320,  0.002, 0.116, 0.114, 0.178, "chest",        MAT_IDX["MatJersey"]),
        # 8: Mid-chest / mid-deltoid ring (row 1 of shoulder socket)
        (1.384,  0.000, 0.114, 0.112, 0.188, "chest",        MAT_IDX["MatJersey"]),
        # 9: Top of shoulder / acromion ring (row 2 of shoulder socket)
        (1.444, -0.004, 0.094, 0.094, 0.176, "shoulder_top", MAT_IDX["MatJersey"]),
        # 10: Trapezius slope / collarbone
        (1.484, -0.006, 0.072, 0.070, 0.112, "shoulder_top", MAT_IDX["MatBib"]),
        # 11: Top of aero jersey collar / neck base -> MatNeckBuff (bare neck in summer, thermal Buff in winter!)
        (1.512, -0.005, 0.058, 0.058, 0.060, "body",         MAT_IDX["MatNeckBuff"]),
        # 12: Mid neck (athletic sternocleidomastoid taper)
        (1.548, -0.002, 0.053, 0.054, 0.053, "body",         MAT_IDX["MatNeckBuff"]),
        # 13: Upper neck / throat angle
        (1.582,  0.002, 0.056, 0.056, 0.054, "body",         MAT_IDX["MatNeckBuff"]),
        # 14: Chin / crisp jawline / occiput base
        (1.608,  0.010, 0.078, 0.068, 0.065, "chin",         MAT_IDX["MatSkin"]),
        # 15: Mouth / cheeks
        (1.642,  0.008, 0.088, 0.086, 0.073, "face_mouth",   MAT_IDX["MatSkin"]),
        # 16: Nose / cheekbones / eyes
        (1.676,  0.005, 0.094, 0.098, 0.077, "face_nose",    MAT_IDX["MatSkin"]),
        # 17: Brow / temples (helmet lower rim hugs right here!)
        (1.712,  0.002, 0.094, 0.102, 0.076, "brow",         MAT_IDX["MatSkin"]),
        # 18: Upper cranium (inside helmet)
        (1.748, -0.002, 0.080, 0.088, 0.066, "body",         MAT_IDX["MatSkin"]),
        # 19: Cranium top
        (1.774, -0.004, 0.044, 0.048, 0.038, "body",         MAT_IDX["MatSkin"]),
    ]

    trunk_rings = []
    for (z, cx, rxf, rxb, ry, mode, _) in trunk_spec:
        ring = []
        for c in range(N_TRUNK):
            th = 2.0 * math.pi * (c / N_TRUNK)
            pt = trunk_ring_point(th, z, cx, rxf, rxb, ry, mode)
            v = bm.verts.new(pt)
            v[tag_layer] = 0
            ring.append(v)
        trunk_rings.append(ring)

    # Round the 4 corner vertices of each shoulder socket BEFORE bridging so deltoids curve organically!
    for r_corner, z_shift in ((7, 0.010), (9, -0.010)):
        for c_corner in (4, 8, 16, 20):
            trunk_rings[r_corner][c_corner].co.z += z_shift
            # Pull front/back corners slightly inward laterally for sleek anatomical shoulder contour
            trunk_rings[r_corner][c_corner].co.y *= 0.94

    shoulder_rows = {7, 8}
    left_sh_cols = {4, 5, 6, 7}
    right_sh_cols = {16, 17, 18, 19}

    for r in range(len(trunk_rings) - 1):
        mat_idx = trunk_spec[r][6]
        v0 = r / max(1, len(trunk_rings) - 1)
        v1 = (r + 1) / max(1, len(trunk_rings) - 1)
        for c in range(N_TRUNK):
            if r in shoulder_rows and (c in left_sh_cols or c in right_sh_cols):
                continue
            cn = (c + 1) % N_TRUNK
            u0 = c / N_TRUNK
            u1 = (c + 1) / N_TRUNK
            f = bm.faces.new([trunk_rings[r][c], trunk_rings[r][cn], trunk_rings[r + 1][cn], trunk_rings[r + 1][c]])
            f.material_index = mat_idx
            f.smooth = True
            for loop, uv in zip(f.loops, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]):
                loop[uv_layer].uv = uv

    # Cap cranium top cleanly
    top_ring = trunk_rings[-1]
    crown_v = bm.verts.new(Vector((-0.004, 0.0, 1.784)))
    crown_v[tag_layer] = 0
    for c in range(N_TRUNK):
        cn = (c + 1) % N_TRUNK
        f = bm.faces.new([top_ring[c], top_ring[cn], crown_v])
        f.material_index = MAT_IDX["MatSkin"]
        f.smooth = True

    # Sculpted ears
    for side in (1.0, -1.0):
        add_ellipsoid_part(
            bm, center=(-0.002, side * 0.078, 1.668), radii=(0.016, 0.0085, 0.027),
            rot_euler=(0.0, 0.15, side * -0.15), stacks=5, slices=8,
            mat_idx=MAT_IDX["MatSkin"], uv_layer=uv_layer, part_tag=0, tag_layer=tag_layer
        )

    # 2. WATERTIGHT 4-QUAD PERINEUM BRIDGE + SEAMLESS LEGS (ZERO HIP STEP!)
    bot = trunk_rings[0]
    per_mid_l = bm.verts.new(Vector((-0.010,  0.018, 0.838)))
    per_mid_c = bm.verts.new(Vector((-0.010,  0.000, 0.834)))
    per_mid_r = bm.verts.new(Vector((-0.010, -0.018, 0.838)))
    for pv in (per_mid_l, per_mid_c, per_mid_r):
        pv[tag_layer] = 0

    for q in (
        [bot[0],  bot[23], per_mid_r, per_mid_c],
        [bot[1],  bot[0],  per_mid_c, per_mid_l],
        [per_mid_c, per_mid_r, bot[13], bot[12]],
        [per_mid_l, per_mid_c, bot[12], bot[11]],
    ):
        f = bm.faces.new(q)
        f.material_index = MAT_IDX["MatBib"]
        f.smooth = True
        for loop, uv in zip(f.loops, [(0.45, 0.0), (0.55, 0.0), (0.55, 0.1), (0.45, 0.1)]):
            loop[uv_layer].uv = uv

    left_leg_root  = [bot[1], bot[2], bot[3], bot[4], bot[5], bot[6], bot[7], bot[8], bot[9], bot[10], bot[11], per_mid_l]
    right_leg_root = [bot[23], per_mid_r, bot[13], bot[14], bot[15], bot[16], bot[17], bot[18], bot[19], bot[20], bot[21], bot[22]]

    def build_leg(side_sign, root_loop):
        N_LEG = 12
        hip_c = Vector((0.0, side_sign * 0.095, 0.870))
        angles = [math.atan2(v.co.y - hip_c.y, v.co.x - hip_c.x) for v in root_loop]

        # Notice smooth outer trochanter taper (cy + ryo = 0.168 -> 0.169 -> 0.164 -> 0.156 -> 0.148)!
        leg_spec = [
            (0.818,  0.000, 0.096, 0.084, 0.086, 0.075, 0.068, "thigh_top", MAT_IDX["MatBib"]),
            (0.755,  0.005, 0.099, 0.085, 0.079, 0.072, 0.066, "quad",      MAT_IDX["MatBib"]),
            (0.685,  0.008, 0.101, 0.079, 0.071, 0.068, 0.063, "quad",      MAT_IDX["MatBib"]),
            (0.635,  0.010, 0.102, 0.072, 0.063, 0.063, 0.059, "quad",      MAT_IDX["MatBib"]),
            (0.585,  0.011, 0.102, 0.064, 0.056, 0.058, 0.055, "dist_quad", MAT_IDX["MatLegLower"]),
            (0.540,  0.013, 0.102, 0.058, 0.051, 0.054, 0.053, "knee_top",  MAT_IDX["MatLegLower"]),
            (0.508,  0.014, 0.102, 0.057, 0.049, 0.052, 0.052, "knee_mid",  MAT_IDX["MatLegLower"]),
            (0.474,  0.011, 0.102, 0.052, 0.050, 0.050, 0.049, "knee_bot",  MAT_IDX["MatLegLower"]),
            (0.422,  0.008, 0.103, 0.049, 0.064, 0.055, 0.054, "calf_peak", MAT_IDX["MatLegLower"]),
            (0.365,  0.005, 0.103, 0.047, 0.069, 0.057, 0.055, "calf_peak", MAT_IDX["MatLegLower"]),
            (0.305,  0.003, 0.104, 0.044, 0.058, 0.050, 0.048, "calf_low",  MAT_IDX["MatLegLower"]),
            (0.252,  0.002, 0.104, 0.041, 0.049, 0.044, 0.043, "ankle",     MAT_IDX["MatLegLower"]),
            (0.236,  0.001, 0.105, 0.0415, 0.048, 0.044, 0.043, "ankle",    MAT_IDX["MatFrameAccent"]),
            (0.190,  0.000, 0.105, 0.039, 0.043, 0.039, 0.038, "ankle",     MAT_IDX["MatSock"]),
            (0.135,  0.000, 0.105, 0.038, 0.041, 0.037, 0.036, "ankle",     MAT_IDX["MatSock"]),
            (0.088,  0.000, 0.105, 0.040, 0.042, 0.039, 0.038, "ankle",     MAT_IDX["MatSock"]),
            (0.052,  0.004, 0.105, 0.038, 0.040, 0.036, 0.036, "ankle",     MAT_IDX["MatSock"]),
        ]

        leg_rings = [root_loop]
        for (z, cx, cy_abs, rxf, rxb, ryo, ryi, stag, _) in leg_spec:
            ring = []
            for k in range(N_LEG):
                ang = angles[k]
                ca = math.cos(ang)
                sa = math.sin(ang)
                rx = rxf if ca >= 0.0 else rxb
                ry = ryo if (sa * side_sign) >= 0.0 else ryi
                x = cx + ca * rx
                y = side_sign * cy_abs + sa * ry
                if stag == "quad" and ca > 0.2:
                    x += 0.006 * ca
                elif stag == "knee_mid" and ca > 0.3:
                    x += 0.006 * (ca ** 2)
                elif stag == "calf_peak" and ca < -0.2:
                    x -= 0.007 * (-ca) * (0.7 + 0.3 * abs(sa))
                elif stag in ("calf_peak", "calf_low") and ca > 0.5:
                    x += 0.004 * (ca ** 2)
                v = bm.verts.new(Vector((x, y, z)))
                v[tag_layer] = 0
                ring.append(v)
            leg_rings.append(ring)

        for r in range(len(leg_rings) - 1):
            mat_idx = leg_spec[r][8]
            v0 = r / max(1, len(leg_rings) - 1)
            v1 = (r + 1) / max(1, len(leg_rings) - 1)
            for c in range(N_LEG):
                cn = (c + 1) % N_LEG
                u0 = c / N_LEG
                u1 = (c + 1) / N_LEG
                f = bm.faces.new([leg_rings[r][cn], leg_rings[r][c], leg_rings[r + 1][c], leg_rings[r + 1][cn]])
                f.material_index = mat_idx
                f.smooth = True
                for loop, uv in zip(f.loops, [(u1, v0), (u0, v0), (u0, v1), (u1, v1)]):
                    loop[uv_layer].uv = uv

        last_r = leg_rings[-1]
        cap_v = bm.verts.new(Vector((0.004, side_sign * 0.105, 0.044)))
        cap_v[tag_layer] = 0
        for c in range(N_LEG):
            cn = (c + 1) % N_LEG
            f = bm.faces.new([last_r[cn], last_r[c], cap_v])
            f.material_index = MAT_IDX["MatSock"]
            f.smooth = True

    build_leg( 1.0, left_leg_root)
    build_leg(-1.0, right_leg_root)

    # 3. SEAMLESS SHOULDER-TO-HAND ARMS WITH SMOOTH ANATOMICAL DELTOID COLLAR
    def build_arm(side_sign):
        if side_sign > 0.0:
            socket = [
                trunk_rings[7][4], trunk_rings[7][5], trunk_rings[7][6], trunk_rings[7][7], trunk_rings[7][8],
                trunk_rings[8][8],
                trunk_rings[9][8], trunk_rings[9][7], trunk_rings[9][6], trunk_rings[9][5], trunk_rings[9][4],
                trunk_rings[8][4],
            ]
        else:
            socket = [
                trunk_rings[7][20], trunk_rings[7][19], trunk_rings[7][18], trunk_rings[7][17], trunk_rings[7][16],
                trunk_rings[8][16],
                trunk_rings[9][16], trunk_rings[9][17], trunk_rings[9][18], trunk_rings[9][19], trunk_rings[9][20],
                trunk_rings[8][20],
            ]

        N_ARM = 12
        suf = "l" if side_sign > 0.0 else "r"
        p_sh = BONE_MAP[f"upperarm_{suf}"][0]
        p_el = BONE_MAP[f"upperarm_{suf}"][1]
        p_wr = BONE_MAP[f"lowerarm_{suf}"][1]
        p_hd = BONE_MAP[f"hand_{suf}"][1]

        arm_dir0 = (p_el - p_sh).normalized()
        fwd_axis = arm_dir0.cross(Vector((0.0, 0.0, 1.0))).normalized()
        if fwd_axis.x < 0.0:
            fwd_axis = -fwd_axis
        up_axis = fwd_axis.cross(arm_dir0).normalized()
        if up_axis.z < 0.0:
            up_axis = -up_axis

        sock_center = sum((v.co for v in socket), Vector()) / N_ARM
        # Gently project socket vertices onto a sleek smooth deltoid arch so zero rectangular crease forms!
        sock_angles = []
        for v in socket:
            d = v.co - sock_center
            sock_angles.append(math.atan2(d.dot(up_axis), d.dot(fwd_axis)))

        arm_spec = [
            # Smooth intermediate deltoid collar merging torso seamlessly into upper arm!
            (0.05, 0.064, 0.060, MAT_IDX["MatJersey"]),
            (0.15, 0.056, 0.055, MAT_IDX["MatJersey"]),
            (0.32, 0.051, 0.051, MAT_IDX["MatJersey"]),
            (0.52, 0.047, 0.047, MAT_IDX["MatJersey"]),
            (0.58, 0.0465, 0.0465, MAT_IDX["MatBib"]),   # Laser-cut dark gripper cuff!
            (0.75, 0.043, 0.043, MAT_IDX["MatArmLower"]),
            (0.91, 0.040, 0.040, MAT_IDX["MatArmLower"]),
            (1.00, 0.039, 0.039, MAT_IDX["MatArmLower"]),
            (1.09, 0.040, 0.039, MAT_IDX["MatArmLower"]),
            (1.26, 0.042, 0.039, MAT_IDX["MatArmLower"]),
            (1.52, 0.036, 0.034, MAT_IDX["MatArmLower"]),
            (1.78, 0.030, 0.028, MAT_IDX["MatArmLower"]),
            (1.94, 0.028, 0.025, MAT_IDX["MatArmLower"]),
            (2.02, 0.030, 0.026, MAT_IDX["MatGlove"]),
            (2.14, 0.038, 0.022, MAT_IDX["MatGlove"]),
            (2.26, 0.041, 0.019, MAT_IDX["MatGlove"]),
            (2.36, 0.036, 0.016, MAT_IDX["MatGlove"]),
        ]

        arm_rings = [socket]
        for (su, rf, ru, _) in arm_spec:
            if su <= 1.0:
                center = p_sh.lerp(p_el, su)
                t_dir = (p_el - p_sh).normalized()
            elif su <= 2.0:
                t = su - 1.0
                center = p_el.lerp(p_wr, t)
                t_dir = (p_wr - p_el).normalized()
            else:
                t = (su - 2.0) / 0.36
                center = p_wr.lerp(p_hd, min(1.15, t))
                t_dir = (p_hd - p_wr).normalized()

            f_ax = fwd_axis - t_dir * fwd_axis.dot(t_dir)
            f_ax.normalize()
            u_ax = f_ax.cross(t_dir).normalized()
            if u_ax.z < 0.0:
                u_ax = -u_ax

            ring = []
            for k in range(N_ARM):
                ang = sock_angles[k]
                pt = center + f_ax * (math.cos(ang) * rf) + u_ax * (math.sin(ang) * ru)
                if su > 2.22:
                    pt += u_ax * (-0.012 * (su - 2.22) / 0.14)
                v = bm.verts.new(pt)
                v[tag_layer] = 0
                ring.append(v)
            arm_rings.append(ring)

        for r in range(len(arm_rings) - 1):
            mat_idx = arm_spec[r][3]
            v0 = r / max(1, len(arm_rings) - 1)
            v1 = (r + 1) / max(1, len(arm_rings) - 1)
            c_mid = (sum((v.co for v in arm_rings[r]), Vector()) + sum((v.co for v in arm_rings[r + 1]), Vector())) / (2.0 * N_ARM)
            for c in range(N_ARM):
                cn = (c + 1) % N_ARM
                u0 = c / N_ARM
                u1 = (c + 1) / N_ARM
                q = [arm_rings[r][c], arm_rings[r][cn], arm_rings[r + 1][cn], arm_rings[r + 1][c]]
                n_est = (q[1].co - q[0].co).cross(q[3].co - q[0].co)
                out_dir = ((q[0].co + q[1].co + q[2].co + q[3].co) * 0.25) - c_mid
                if n_est.dot(out_dir) < 0.0:
                    q.reverse()
                f = bm.faces.new(q)
                f.material_index = mat_idx
                f.smooth = True
                for loop, uv in zip(f.loops, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]):
                    loop[uv_layer].uv = uv

        end_ring = arm_rings[-1]
        end_c = sum((v.co for v in end_ring), Vector()) / N_ARM
        tip_dir = (p_hd - p_wr).normalized()
        cap_v = bm.verts.new(end_c + tip_dir * 0.014)
        cap_v[tag_layer] = 0
        for c in range(N_ARM):
            cn = (c + 1) % N_ARM
            q = [end_ring[c], end_ring[cn], cap_v]
            if (q[1].co - q[0].co).cross(q[2].co - q[0].co).dot(tip_dir) < 0.0:
                q = [end_ring[cn], end_ring[c], cap_v]
            f = bm.faces.new(q)
            f.material_index = MAT_IDX["MatGlove"]
            f.smooth = True

        # Articulated index finger & inward thumb
        idx_head, idx_tail = BONE_MAP[f"index_{suf}"]
        idx_dir = (idx_tail - idx_head).normalized()
        idx_v = idx_dir.cross(Vector((0, 0, 1))).normalized()
        idx_u = idx_v.cross(idx_dir).normalized()
        add_lofted_accessory(
            bm,
            [
                (idx_head - idx_dir * 0.012, idx_u, idx_v, 0.010, 0.010, 0.009),
                (idx_head.lerp(idx_tail, 0.45), idx_u, idx_v, 0.009, 0.009, 0.0085),
                (idx_tail, idx_u, idx_v, 0.0075, 0.0075, 0.007),
            ],
            slices=8, mat_idx=MAT_IDX["MatGlove"], uv_layer=uv_layer, part_tag=0, tag_layer=tag_layer
        )
        thumb_base = p_wr.lerp(p_hd, 0.42) + Vector((0.022, -side_sign * 0.014, 0.006))
        thumb_tip = thumb_base + Vector((0.042, -side_sign * 0.024, -0.022))
        th_dir = (thumb_tip - thumb_base).normalized()
        th_v = th_dir.cross(Vector((0, 0, 1))).normalized()
        th_u = th_v.cross(th_dir).normalized()
        add_lofted_accessory(
            bm,
            [
                (thumb_base, th_u, th_v, 0.012, 0.012, 0.011),
                (thumb_base.lerp(thumb_tip, 0.55), th_u, th_v, 0.010, 0.010, 0.0095),
                (thumb_tip, th_u, th_v, 0.0085, 0.0085, 0.008),
            ],
            slices=8, mat_idx=MAT_IDX["MatGlove"], uv_layer=uv_layer, part_tag=0, tag_layer=tag_layer
        )

    build_arm( 1.0)
    build_arm(-1.0)

    # Smooth hip-crotch AND shoulder-deltoid junction loops nicely (2 gentle passes on shoulders!)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    hip_trans = [v for v in bm.verts if v[tag_layer] == 0 and (0.81 <= v.co.z <= 0.91)]
    sh_trans = [v for v in bm.verts if v[tag_layer] == 0 and (1.29 <= v.co.z <= 1.46 and 0.135 <= abs(v.co.y) <= 0.255)]
    bmesh.ops.smooth_vert(bm, verts=hip_trans, factor=0.40, use_axis_x=True, use_axis_y=True, use_axis_z=True)
    for _ in range(2):
        bmesh.ops.smooth_vert(bm, verts=sh_trans, factor=0.42, use_axis_x=True, use_axis_y=True, use_axis_z=True)

    # 4. SCULPTED PRO ROAD CYCLING SHOES
    for side_sign, tag_id in ((1.0, 3), (-1.0, 4)):
        cy = side_sign * 0.105
        shoe_rings = [
            (Vector((-0.056, cy, 0.044)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.030, 0.026, 0.036),
            (Vector((-0.028, cy, 0.052)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.040, 0.034, 0.044),
            (Vector(( 0.015, cy, 0.052)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.042, 0.036, 0.046),
            (Vector(( 0.072, cy, 0.045)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.035, 0.029, 0.047),
            (Vector(( 0.132, cy, 0.036)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.026, 0.020, 0.045),
            (Vector(( 0.180, cy, 0.030)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.018, 0.014, 0.037),
            (Vector(( 0.208, cy, 0.026)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.011, 0.009, 0.022),
        ]
        add_lofted_accessory(bm, shoe_rings, slices=14, mat_idx=MAT_IDX["MatShoeUpper"], uv_layer=uv_layer, part_tag=tag_id, tag_layer=tag_layer)

        sole_rings = [
            (Vector((-0.050, cy, 0.016)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.007, 0.007, 0.034),
            (Vector(( 0.020, cy, 0.015)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.007, 0.007, 0.041),
            (Vector(( 0.107, cy, 0.014)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.008, 0.008, 0.047),
            (Vector(( 0.185, cy, 0.015)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.007, 0.007, 0.038),
            (Vector(( 0.208, cy, 0.018)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.005, 0.005, 0.020),
        ]
        add_lofted_accessory(bm, sole_rings, slices=12, mat_idx=MAT_IDX["MatCarbon"], uv_layer=uv_layer, part_tag=tag_id, tag_layer=tag_layer)

        for bx, bz in ((0.052, 0.064), (0.098, 0.054)):
            add_ellipsoid_part(
                bm, (bx, cy + side_sign * 0.044, bz), (0.010, 0.006, 0.010), (0.0, 0.0, 0.0),
                5, 10, MAT_IDX["MatVisor"], uv_layer, tag_id, tag_layer
            )

    # 5. PRO AERO ROAD HELMET (Snug Giro Aries / Specialized Evade Fit!)
    # Wraps cleanly down to Z=1.702 right above eyebrows & Z=1.685 at temples/occiput — ZERO floating mushroom gap!
    def helmet_shaper(th, du, dv):
        # Crisp flat horizontal brow/temple rim along bottom, rounded aero dome on top!
        if du < 0.0:
            du *= 0.44
        return du, dv

    helmet_rings = [
        (Vector(( 0.122, 0.0, 1.714)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.022, 0.012, 0.066, helmet_shaper),
        (Vector(( 0.088, 0.0, 1.724)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.056, 0.040, 0.090, helmet_shaper),
        (Vector(( 0.025, 0.0, 1.730)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.078, 0.060, 0.099, helmet_shaper),
        (Vector((-0.040, 0.0, 1.724)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.076, 0.060, 0.096, helmet_shaper),
        (Vector((-0.102, 0.0, 1.714)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.060, 0.048, 0.082, helmet_shaper),
        (Vector((-0.146, 0.0, 1.706)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.036, 0.028, 0.054, helmet_shaper),
    ]
    add_lofted_accessory(bm, helmet_rings, slices=20, mat_idx=MAT_IDX["MatWhite"], uv_layer=uv_layer, part_tag=1, tag_layer=tag_layer)

    # Crisp thin dark EPS inner-shell lower rim accent
    eps_rings = [
        (Vector(( 0.118, 0.0, 1.708)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.010, 0.010, 0.067),
        (Vector(( 0.025, 0.0, 1.702)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.012, 0.012, 0.096),
        (Vector((-0.075, 0.0, 1.694)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.012, 0.012, 0.088),
        (Vector((-0.140, 0.0, 1.695)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.010, 0.010, 0.055),
    ]
    add_lofted_accessory(bm, eps_rings, slices=16, mat_idx=MAT_IDX["MatCarbon"], uv_layer=uv_layer, part_tag=1, tag_layer=tag_layer)

    # Sleek red accent center aero spine along helmet crown
    crest_rings = [
        (Vector(( 0.112, 0.0, 1.732)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.010, 0.008, 0.016),
        (Vector(( 0.025, 0.0, 1.806)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.012, 0.009, 0.023),
        (Vector((-0.056, 0.0, 1.796)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.011, 0.009, 0.022),
        (Vector((-0.138, 0.0, 1.738)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.009, 0.007, 0.015),
    ]
    add_lofted_accessory(bm, crest_rings, slices=10, mat_idx=MAT_IDX["MatFrameAccent"], uv_layer=uv_layer, part_tag=1, tag_layer=tag_layer)

    # Recessed aero intake/exhaust vents + chinstraps + glasses temples
    for side in (1.0, -1.0):
        add_ellipsoid_part(bm, ( 0.074, side * 0.048, 1.766), (0.032, 0.012, 0.009), (0.0, 0.36, side * 0.16), 4, 8, MAT_IDX["MatVisor"], uv_layer, 2, tag_layer)
        add_ellipsoid_part(bm, ( 0.008, side * 0.064, 1.778), (0.036, 0.011, 0.008), (0.0, 0.05, side * 0.10), 4, 8, MAT_IDX["MatVisor"], uv_layer, 2, tag_layer)
        add_ellipsoid_part(bm, (-0.078, side * 0.048, 1.758), (0.038, 0.013, 0.010), (0.0, -0.35, side * -0.14), 4, 8, MAT_IDX["MatVisor"], uv_layer, 2, tag_layer)

        s_a = Vector((0.016, side * 0.078, 1.700))
        s_b = Vector((0.034, side * 0.040, 1.594))
        s_dir = (s_b - s_a).normalized()
        s_v = s_dir.cross(Vector((1, 0, 0))).normalized()
        s_u = s_v.cross(s_dir).normalized()
        add_lofted_accessory(
            bm, [(s_a, s_u, s_v, 0.005, 0.005, 0.0025), (s_b, s_u, s_v, 0.005, 0.005, 0.0025)],
            slices=6, mat_idx=MAT_IDX["MatVisor"], uv_layer=uv_layer, part_tag=2, tag_layer=tag_layer
        )
        g_a = Vector((0.100, side * 0.075, 1.682))
        g_b = Vector((0.006, side * 0.080, 1.685))
        add_lofted_accessory(
            bm, [(g_a, Vector((0, 0, 1)), Vector((0, 1, 0)), 0.005, 0.005, 0.0025),
                 (g_b, Vector((0, 0, 1)), Vector((0, 1, 0)), 0.0045, 0.0045, 0.0025)],
            slices=6, mat_idx=MAT_IDX["MatVisor"], uv_layer=uv_layer, part_tag=2, tag_layer=tag_layer
        )

    # Rear retention cradle & micro-dial hugging occipital skull
    add_lofted_accessory(
        bm,
        [
            (Vector((-0.068, -0.066, 1.678)), Vector((1, 0, 0)), Vector((0, 0, 1)), 0.007, 0.007, 0.008),
            (Vector((-0.095,  0.000, 1.656)), Vector((1, 0, 0)), Vector((0, 0, 1)), 0.010, 0.010, 0.012),
            (Vector((-0.068,  0.066, 1.678)), Vector((1, 0, 0)), Vector((0, 0, 1)), 0.007, 0.007, 0.008),
        ],
        slices=8, mat_idx=MAT_IDX["MatVisor"], uv_layer=uv_layer, part_tag=2, tag_layer=tag_layer
    )

    # Wraparound aerodynamic pro sports sunglasses shield
    glass_rings = []
    for k in range(9):
        t = (k / 8.0) * 2.0 - 1.0
        ang = t * 0.90
        gx = 0.044 + math.cos(ang) * 0.076
        gy = math.sin(ang) * 0.084
        gz = 1.678 - 0.004 * (t * t)
        rad_dir = Vector((math.cos(ang), math.sin(ang), 0.0)).normalized()
        glass_rings.append((Vector((gx, gy, gz)), rad_dir, Vector((0, 0, 1)), 0.0035, 0.0035, 0.022 - 0.004 * (t * t)))
    add_lofted_accessory(bm, glass_rings, slices=8, mat_idx=MAT_IDX["MatVisor"], uv_layer=uv_layer, part_tag=2, tag_layer=tag_layer)

    # Snug fitted athletic hair cap conforming cleanly to occiput & temples beneath helmet rim!
    hair_rings = [
        (Vector((-0.046, 0.0, 1.630)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.040, 0.046, 0.062),
        (Vector((-0.022, 0.0, 1.672)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.058, 0.078, 0.078),
        (Vector((-0.008, 0.0, 1.712)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.072, 0.094, 0.078),
    ]
    add_lofted_accessory(bm, hair_rings, slices=16, mat_idx=MAT_IDX["MatHair"], uv_layer=uv_layer, part_tag=7, tag_layer=tag_layer)

    # Sleek Athletic Ponytail (exact 16 cm length exiting above rear retention cradle; hidden in Basis!)
    pt_head, pt_tail = BONE_MAP["ponytail"]
    pt_dir = (pt_tail - pt_head).normalized()
    pt_v = pt_dir.cross(Vector((0, 0, 1))).normalized()
    pt_u = pt_v.cross(pt_dir).normalized()
    ponytail_rings = [
        (pt_head.lerp(pt_tail, 0.00),                       pt_u, pt_v, 0.012, 0.012, 0.013),
        (pt_head.lerp(pt_tail, 0.22) + Vector((0, 0, 0.006)), pt_u, pt_v, 0.022, 0.021, 0.024),
        (pt_head.lerp(pt_tail, 0.56) + Vector((0, 0, 0.002)), pt_u, pt_v, 0.020, 0.019, 0.022),
        (pt_head.lerp(pt_tail, 0.86) + Vector((0, 0,-0.008)), pt_u, pt_v, 0.013, 0.012, 0.014),
        (pt_tail                     + Vector((0, 0,-0.016)), pt_u, pt_v, 0.005, 0.005, 0.006),
    ]
    add_lofted_accessory(bm, ponytail_rings, slices=10, mat_idx=MAT_IDX["MatHair"], uv_layer=uv_layer, part_tag=8, tag_layer=tag_layer)

    # 6. ORGANIC 3 REAR CYCLING POCKETS + CRISP FLUSH CURVED SWISS CROSS
    # Exact back-surface sampler linearly interpolating trunk_spec so pockets & cross sit 100% flush!
    def sample_trunk_back(z, y_tgt, mode_override=None):
        # Find bracketing rings in trunk_spec
        lo = trunk_spec[0]
        hi = trunk_spec[-1]
        for idx in range(len(trunk_spec) - 1):
            if trunk_spec[idx][0] <= z <= trunk_spec[idx + 1][0]:
                lo, hi = trunk_spec[idx], trunk_spec[idx + 1]
                break
        t = (z - lo[0]) / max(1e-6, hi[0] - lo[0])
        cx = lo[1] + (hi[1] - lo[1]) * t
        rxf = lo[2] + (hi[2] - lo[2]) * t
        rxb = lo[3] + (hi[3] - lo[3]) * t
        ry = lo[4] + (hi[4] - lo[4]) * t
        mode = mode_override if mode_override else (lo[5] if t < 0.5 else hi[5])
        sin_th = max(-0.85, min(0.85, y_tgt / max(0.05, ry)))
        th = math.pi - math.asin(sin_th)
        return trunk_ring_point(th, z, cx, rxf, rxb, ry, mode)

    for p_idx in (-1, 0, 1):
        py_c = p_idx * 0.050
        p_bot = sample_trunk_back(1.060, py_c, "waist")
        p_mid = sample_trunk_back(1.112, py_c, "waist")
        p_top = sample_trunk_back(1.168, py_c, "chest")
        pkt_rings = [
            (p_bot + Vector((-0.002, 0.0, 0.0)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.007, 0.008, 0.021),
            (p_mid + Vector((-0.005, 0.0, 0.0)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.008, 0.011, 0.023),
            (p_top + Vector((-0.003, 0.0, 0.0)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.006, 0.008, 0.022),
        ]
        add_lofted_accessory(bm, pkt_rings, slices=8, mat_idx=MAT_IDX["MatJersey"], uv_layer=uv_layer, part_tag=5, tag_layer=tag_layer)
        add_lofted_accessory(
            bm,
            [
                (p_top + Vector((-0.004, 0.0, -0.005)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.005, 0.0095, 0.0225),
                (p_top + Vector((-0.004, 0.0,  0.005)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.005, 0.0095, 0.0225),
            ],
            slices=8, mat_idx=MAT_IDX["MatBib"], uv_layer=uv_layer, part_tag=5, tag_layer=tag_layer
        )

    def add_curved_back_patch(y_vals, z_vals, mat_idx, thickness=0.0055):
        ny = len(y_vals) - 1
        nz = len(z_vals) - 1
        grid_out, grid_in = [], []
        for iz, z in enumerate(z_vals):
            row_o, row_i = [], []
            for iy, y_tgt in enumerate(y_vals):
                surf = sample_trunk_back(z, y_tgt, "chest")
                vo = bm.verts.new(surf + Vector((-thickness, 0.0, 0.0)))
                vi = bm.verts.new(surf + Vector((0.0025, 0.0, 0.0)))
                vo[tag_layer] = 6
                vi[tag_layer] = 6
                row_o.append(vo)
                row_i.append(vi)
            grid_out.append(row_o)
            grid_in.append(row_i)

        for iz in range(nz):
            for iy in range(ny):
                f = bm.faces.new([grid_out[iz][iy], grid_out[iz + 1][iy], grid_out[iz + 1][iy + 1], grid_out[iz][iy + 1]])
                f.material_index = mat_idx
                f.smooth = True
                for loop, uv in zip(f.loops, [(iy / ny, iz / nz), (iy / ny, (iz + 1) / nz), ((iy + 1) / ny, (iz + 1) / nz), ((iy + 1) / ny, iz / nz)]):
                    loop[uv_layer].uv = uv
        for iy in range(ny):
            for g_a, g_b in ((grid_out[0], grid_in[0]), (grid_in[nz], grid_out[nz])):
                f = bm.faces.new([g_a[iy], g_a[iy + 1], g_b[iy + 1], g_b[iy]])
                f.material_index = mat_idx
                f.smooth = True
        for iz in range(nz):
            for f in (
                bm.faces.new([grid_in[iz][0], grid_in[iz + 1][0], grid_out[iz + 1][0], grid_out[iz][0]]),
                bm.faces.new([grid_out[iz][ny], grid_out[iz + 1][ny], grid_in[iz + 1][ny], grid_in[iz][ny]]),
            ):
                f.material_index = mat_idx
                f.smooth = True

    # Authentic crisp Swiss National Cross (support loops near arm ends keep 90° corners razor-sharp under Subsurf!)
    add_curved_back_patch(
        [-0.022, -0.017, 0.0, 0.017, 0.022],
        [1.244, 1.250, 1.280, 1.314, 1.348, 1.378, 1.384],
        MAT_IDX["MatSwissCross"], thickness=0.0055
    )
    add_curved_back_patch(
        [-0.070, -0.064, -0.032, 0.0, 0.032, 0.064, 0.070],
        [1.292, 1.297, 1.314, 1.331, 1.336],
        MAT_IDX["MatSwissCross"], thickness=0.0058
    )

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    mesh = bpy.data.meshes.new("SK_AlpenCyclist_Mesh")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("SK_AlpenCyclist", mesh)
    bpy.context.collection.objects.link(obj)
    create_materials(obj)

    tag_names = {
        0: "_tag_body", 1: "_tag_helmet", 2: "_tag_visor", 3: "_tag_shoe_l",
        4: "_tag_shoe_r", 5: "_tag_pocket", 6: "_tag_cross", 7: "_tag_hair", 8: "_tag_ponytail"
    }
    part_attr = mesh.attributes.get("PartTag")
    tag_vgs = {tid: obj.vertex_groups.new(name=tname) for tid, tname in tag_names.items()}
    if part_attr:
        for vi, item in enumerate(part_attr.data):
            tid = item.value
            if tid in tag_vgs:
                tag_vgs[tid].add([vi], 1.0, 'REPLACE')

    subsurf = obj.modifiers.new(name="Subsurf", type='SUBSURF')
    subsurf.levels = 1
    subsurf.render_levels = 1
    subsurf.uv_smooth = 'PRESERVE_BOUNDARIES'

    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.modifier_apply(modifier="Subsurf")

    vert_tags = [0] * len(obj.data.vertices)
    vg_to_tid = {}
    for tid, tname in tag_names.items():
        vg = obj.vertex_groups.get(tname)
        if vg is not None:
            vg_to_tid[vg.index] = tid
    for v in obj.data.vertices:
        best_tid = 0
        best_w = -1.0
        for g in v.groups:
            if g.group in vg_to_tid and g.weight > best_w:
                best_w = g.weight
                best_tid = vg_to_tid[g.group]
        vert_tags[v.index] = best_tid

    for tname in list(tag_names.values()):
        vg = obj.vertex_groups.get(tname)
        if vg is not None:
            obj.vertex_groups.remove(vg)

    for poly in obj.data.polygons:
        poly.use_smooth = True

    return obj, vert_tags


# ---------------------------------------------------------------------------
# Build 6 Non-Destructive UE5 Morph Targets (ZERO cross-talk, ALL initialized 0.0!)
# ---------------------------------------------------------------------------
def build_shape_keys(obj, vert_tags):
    mesh = obj.data
    orig_coords = [v.co.copy() for v in mesh.vertices]

    basis = obj.shape_key_add(name="Basis", from_mix=False)
    # Collapse ponytail cleanly inside occipital helmet cavity in Basis
    pt_root = BONE_MAP["ponytail"][0]
    pt_hide = pt_root + Vector((0.048, 0.0, 0.015))
    for i, co in enumerate(orig_coords):
        if vert_tags[i] == 8:
            hidden_co = pt_hide + (co - pt_root) * 0.05
            basis.data[i].co = hidden_co
            mesh.vertices[i].co = hidden_co.copy()

    # Every non-PonytailShow morph evaluates from post-collapse basis_coords -> ZERO ponytail bleed!
    basis_coords = [basis.data[i].co.copy() for i in range(len(mesh.vertices))]

    def add_morph(name, deform_fn, source_coords=None):
        sk = obj.shape_key_add(name=name, from_mix=False)
        sk.slider_min = -1.0 if name in ("BmiVolume", "BreathExpand") else 0.0
        sk.slider_max = 1.0
        sk.value = 0.0  # CRITICAL in Blender 5.0 (default is 1.0!)
        src = source_coords if source_coords is not None else basis_coords
        for i, co in enumerate(src):
            sk.data[i].co = deform_fn(i, co, vert_tags[i])
        return sk

    # 1. SexFem (0 = Male, 0.5 = Neutral, 1.0 = Female athletic cyclist proportions)
    def morph_sex_fem(i, p, tag):
        if tag in (1, 2, 3, 4, 8):
            return p.copy()
        q = p.copy()
        z = p.z
        sh_w = smoothstep(1.22, 1.42, z) * (1.0 - smoothstep(1.48, 1.56, z))
        q.y *= (1.0 - 0.105 * sh_w)
        waist_w = smoothstep(0.95, 1.08, z) * (1.0 - smoothstep(1.13, 1.28, z))
        q.y *= (1.0 - 0.11 * waist_w)
        q.x -= 0.007 * waist_w * (1.0 if p.x > 0 else -0.4)
        hip_w = smoothstep(0.76, 0.90, z) * (1.0 - smoothstep(0.95, 1.06, z))
        q.y *= (1.0 + 0.072 * hip_w)
        if p.x < 0.0:
            q.x -= 0.008 * hip_w
        if p.x > 0.03 and tag == 0:
            bust_z = math.exp(-(((z - 1.325) / 0.056) ** 2))
            bust_y = math.exp(-(((abs(p.y) - 0.072) / 0.054) ** 2))
            q.x += 0.028 * bust_z * bust_y
        neck_w = smoothstep(1.48, 1.53, z) * (1.0 - smoothstep(1.58, 1.66, z))
        q.y *= (1.0 - 0.09 * neck_w)
        if 1.58 <= z <= 1.66 and p.x > 0.01:
            q.y *= 0.92
            q.x -= 0.004
        if abs(p.y) > 0.20:
            arm_w = smoothstep(0.20, 0.30, abs(p.y))
            q.x = p.x * (1.0 - 0.05 * arm_w)
        return q

    # 2. BmiVolume (-1 = lean 55 kg climber, 0 = 72 kg, +1 = 105 kg muscular/endurance build)
    def morph_bmi_volume(i, p, tag):
        if tag in (1, 2, 3, 4, 8):
            return p.copy()
        q = p.copy()
        z = p.z
        if abs(p.y) < 0.22 and 0.84 <= z <= 1.52:
            t_torso = smoothstep(0.84, 0.94, z) * (1.0 - smoothstep(1.44, 1.53, z))
            q.y *= (1.0 + 0.16 * t_torso)
            q.x *= (1.0 + 0.16 * t_torso)
            if p.x > 0.02:
                belly = math.exp(-(((z - 1.10) / 0.105) ** 2)) * smoothstep(0.02, 0.085, p.x)
                q.x += 0.040 * belly
        elif 0.12 < z < 0.86:
            side = 1.0 if p.y >= 0.0 else -1.0
            leg_c = Vector((0.006, side * 0.103, z))
            leg_w = smoothstep(0.12, 0.28, z) * (1.0 - smoothstep(0.82, 0.88, z))
            scale = 0.20 if z > 0.50 else 0.15
            q = leg_c + (p - leg_c) * (1.0 + scale * leg_w)
        elif abs(p.y) >= 0.22 and z > 0.96:
            suf = "l" if p.y >= 0.0 else "r"
            a0, a1 = BONE_MAP[f"upperarm_{suf}"]
            b0, b1 = BONE_MAP[f"lowerarm_{suf}"]
            def proj(pt, s0, s1):
                d = s1 - s0
                t = max(0.0, min(1.0, (pt - s0).dot(d) / max(1e-6, d.length_squared)))
                return s0 + d * t
            c1, c2 = proj(p, a0, a1), proj(p, b0, b1)
            cc = c1 if (p - c1).length_squared <= (p - c2).length_squared else c2
            arm_w = 1.0 - smoothstep(0.58, 0.65, abs(p.y))
            q = cc + (p - cc) * (1.0 + 0.16 * arm_w)
        return q

    # 3 & 4. QuadFlexL / QuadFlexR
    def make_quad_flex(side_sign):
        def deform(i, p, tag):
            if tag != 0 or (p.y * side_sign) <= 0.01:
                return p.copy()
            q = p.copy()
            if 0.52 <= p.z <= 0.85 and p.x > 0.0:
                qz = math.exp(-(((p.z - 0.69) / 0.11) ** 2))
                leg_cy = side_sign * 0.102
                q.x += 0.011 * qz * smoothstep(0.0, 0.06, p.x)
                q.y += (p.y - leg_cy) * 0.09 * qz
            elif 0.25 <= p.z <= 0.48 and p.x < 0.0:
                cz = math.exp(-(((p.z - 0.37) / 0.075) ** 2))
                q.x -= 0.009 * cz * smoothstep(0.0, 0.04, -p.x)
            return q
        return deform

    # 5. BreathExpand
    def morph_breath(i, p, tag):
        if tag not in (0, 5, 6):
            return p.copy()
        q = p.copy()
        if abs(p.y) < 0.175 and 1.08 <= p.z <= 1.44:
            bz = math.exp(-(((p.z - 1.27) / 0.115) ** 2))
            by = 1.0 - smoothstep(0.11, 0.175, abs(p.y))
            if p.x >= 0.0:
                q.x += 0.016 * bz * by
            else:
                q.x -= 0.005 * bz * by
            q.y *= (1.0 + 0.042 * bz * by)
        return q

    # 6. PonytailShow (expands ONLY tag==8 from hidden cavity to exact original sculpted ponytail!)
    def morph_ponytail(i, p, tag):
        if tag == 8:
            return orig_coords[i].copy()
        return p.copy()

    # 7. WinterKitPuff (adds realistic insulated softshell bulk, thicker neck Buff, thermal gloves & winter overshoes!)
    def morph_winter_puff(i, p, tag):
        if tag in (1, 2, 7, 8):
            return p.copy()
        q = p.copy()
        z = p.z
        # Insulated winter overshoes puff cleanly over road shoe silhouette
        if tag in (3, 4):
            cy = 0.105 if tag == 3 else -0.105
            c = Vector((0.065, cy, 0.035))
            d = p - c
            if p.z > 0.020:
                q = c + Vector((d.x * 1.045, d.y * 1.095, d.z * 1.08))
            return q
        # Thick thermal neck Buff wrapping neck & throat (Z=1.49..1.60)
        if tag == 0 and 1.49 <= z <= 1.605 and abs(p.y) < 0.095:
            bw = smoothstep(1.485, 1.525, z) * (1.0 - smoothstep(1.575, 1.608, z))
            q.x += (p.x - 0.0) * 0.17 * bw
            q.y *= (1.0 + 0.17 * bw)
            return q
        # Insulated winter softshell jacket over torso & sleeves + thick winter gloves
        if tag in (0, 5, 6):
            if 1.00 <= z <= 1.50 and abs(p.y) < 0.22:
                jw = smoothstep(0.99, 1.04, z) * (1.0 - smoothstep(1.47, 1.52, z))
                q.x += (p.x * 0.065) * jw
                q.y *= (1.0 + 0.055 * jw)
            elif abs(p.y) >= 0.20 and z > 0.88:
                suf = "l" if p.y >= 0.0 else "r"
                a0, a1 = BONE_MAP[f"upperarm_{suf}"]
                b0, b1 = BONE_MAP[f"lowerarm_{suf}"]
                def proj(pt, s0, s1):
                    d = s1 - s0
                    t = max(0.0, min(1.0, (pt - s0).dot(d) / max(1e-6, d.length_squared)))
                    return s0 + d * t
                c1, c2 = proj(p, a0, a1), proj(p, b0, b1)
                cc = c1 if (p - c1).length_squared <= (p - c2).length_squared else c2
                q = cc + (p - cc) * 1.11
            elif 0.08 < z < 0.98:
                # Subtle brushed fleece bib tights thickness
                side = 1.0 if p.y >= 0.0 else -1.0
                leg_c = Vector((0.006, side * 0.103, z))
                q = leg_c + (p - leg_c) * 1.03
        return q

    add_morph("SexFem", morph_sex_fem)
    add_morph("BmiVolume", morph_bmi_volume)
    add_morph("QuadFlexL", make_quad_flex(1.0))
    add_morph("QuadFlexR", make_quad_flex(-1.0))
    add_morph("BreathExpand", morph_breath)
    add_morph("PonytailShow", morph_ponytail)
    add_morph("WinterKitPuff", morph_winter_puff)


# ---------------------------------------------------------------------------
# Armature Construction & Smooth Anatomical Linear-Blend Skinning Weights
# ---------------------------------------------------------------------------
def build_armature_and_bind(mesh_obj, vert_tags):
    arm_data = bpy.data.armatures.new("SK_AlpenCyclist_Rig")
    arm_obj = bpy.data.objects.new("Armature", arm_data)
    bpy.context.collection.objects.link(arm_obj)

    bpy.context.view_layer.objects.active = arm_obj
    arm_obj.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')

    edit_bones = {}
    for name, parent, head, tail in BONE_DEFS:
        eb = arm_data.edit_bones.new(name)
        eb.head = Vector(head)
        eb.tail = Vector(tail)
        eb.use_deform = (name != "root")
        eb.roll = 0.0
        if parent and parent in edit_bones:
            eb.parent = edit_bones[parent]
        edit_bones[name] = eb

    bpy.ops.object.mode_set(mode='OBJECT')

    mesh_obj.parent = arm_obj
    mod = mesh_obj.modifiers.new(name="Armature", type='ARMATURE')
    mod.object = arm_obj

    vgs = {name: mesh_obj.vertex_groups.new(name=name) for name, _, _, _ in BONE_DEFS}

    def add_w(vi, bname, w):
        if w > 1e-4:
            vgs[bname].add([vi], w, 'ADD')

    def seg_param(p, s0, s1):
        d = s1 - s0
        L2 = max(1e-6, d.length_squared)
        t = max(0.0, min(1.0, (p - s0).dot(d) / L2))
        return t, (p - (s0 + d * t)).length

    mesh = mesh_obj.data
    for v in mesh.vertices:
        vi = v.index
        p = v.co
        tag = vert_tags[vi]

        if tag in (1, 2, 7):
            add_w(vi, "head", 1.0)
            continue
        if tag == 8:
            add_w(vi, "ponytail", 1.0)
            continue
        if tag in (3, 4):
            suf = "l" if tag == 3 else "r"
            w_toe = smoothstep(0.105, 0.160, p.x)
            add_w(vi, f"foot_{suf}", 1.0 - w_toe)
            add_w(vi, f"toe_{suf}", w_toe)
            continue
        if tag in (5, 6):
            z = p.z
            w1 = math.exp(-(((z - 1.11) / 0.10) ** 2))
            w2 = math.exp(-(((z - 1.26) / 0.10) ** 2))
            w3 = math.exp(-(((z - 1.40) / 0.10) ** 2))
            tot = max(1e-6, w1 + w2 + w3)
            add_w(vi, "spine_01", w1 / tot)
            add_w(vi, "spine_02", w2 / tot)
            add_w(vi, "spine_03", w3 / tot)
            continue

        z = p.z
        abs_y = abs(p.y)
        suf = "l" if p.y >= 0.0 else "r"

        # Strictly separate arm vertices from outer hip trochanters (|Y|<=0.18 at Z=0.86..1.05):
        # Arms live ONLY at shoulders (Z>1.25 & |Y|>0.155) OR extended A-pose arms (|Y|>0.23 & Z>0.85)!
        if (z > 1.25 and abs_y > 0.155) or (abs_y > 0.230 and z > 0.85):
            sh0, sh1 = BONE_MAP[f"upperarm_{suf}"]
            el0, el1 = BONE_MAP[f"lowerarm_{suf}"]
            ix0, ix1 = BONE_MAP[f"index_{suf}"]
            tu, du = seg_param(p, sh0, sh1)
            tl, dl = seg_param(p, el0, el1)
            ti, di = seg_param(p, ix0, ix1)

            if di < 0.017 and (p - ix0).dot(ix1 - ix0) > -0.008:
                w_idx = smoothstep(0.017, 0.008, di)
                add_w(vi, f"index_{suf}", w_idx)
                add_w(vi, f"hand_{suf}", 1.0 - w_idx)
                continue

            arm_t = (abs_y - 0.184) / (0.626 - 0.184)
            if abs_y < 0.225 and z > 1.25:
                w_arm = smoothstep(0.160, 0.225, abs_y)
                w_clav = (1.0 - w_arm) * smoothstep(1.33, 1.44, z) * 0.65
                w_sp3 = max(0.0, 1.0 - w_arm - w_clav)
                add_w(vi, f"upperarm_{suf}", w_arm)
                add_w(vi, f"clavicle_{suf}", w_clav)
                add_w(vi, "spine_03", w_sp3)
            elif dl < du and arm_t > 0.44:
                w_hand = smoothstep(0.88, 1.02, tl)
                w_up = (1.0 - smoothstep(0.00, 0.18, tl)) * 0.5
                w_lo = max(0.0, 1.0 - w_hand - w_up)
                add_w(vi, f"upperarm_{suf}", w_up)
                add_w(vi, f"lowerarm_{suf}", w_lo)
                add_w(vi, f"hand_{suf}", w_hand)
            else:
                w_lo = smoothstep(0.84, 1.00, tu) * 0.5
                add_w(vi, f"upperarm_{suf}", 1.0 - w_lo)
                add_w(vi, f"lowerarm_{suf}", w_lo)
            continue

        if z < 0.935:
            if z > 0.825 and abs_y < 0.032:
                add_w(vi, "pelvis", 1.0)
                continue
            if z > 0.800:
                w_pelvis = smoothstep(0.800, 0.930, z)
                inner_boost = (1.0 - smoothstep(0.02, 0.07, abs_y)) * 0.5
                w_pelvis = min(1.0, w_pelvis + inner_boost * smoothstep(0.79, 0.86, z))
                add_w(vi, "pelvis", w_pelvis)
                add_w(vi, f"thigh_{suf}", 1.0 - w_pelvis)
            elif z > 0.450:
                w_calf = smoothstep(0.555, 0.460, z)
                add_w(vi, f"thigh_{suf}", 1.0 - w_calf)
                add_w(vi, f"calf_{suf}", w_calf)
            else:
                w_foot = smoothstep(0.118, 0.068, z)
                add_w(vi, f"calf_{suf}", 1.0 - w_foot)
                add_w(vi, f"foot_{suf}", w_foot)
            continue

        if z >= 1.485:
            if z >= 1.600:
                add_w(vi, "head", 1.0)
            elif z >= 1.545:
                w_head = smoothstep(1.545, 1.600, z)
                add_w(vi, "head", w_head)
                add_w(vi, "neck_01", 1.0 - w_head)
            else:
                w_neck = smoothstep(1.485, 1.545, z)
                add_w(vi, "neck_01", w_neck)
                add_w(vi, "spine_03", 1.0 - w_neck)
            continue

        w_pel = math.exp(-(((z - 0.960) / 0.085) ** 2))
        w_s1  = math.exp(-(((z - 1.105) / 0.100) ** 2))
        w_s2  = math.exp(-(((z - 1.260) / 0.105) ** 2))
        w_s3  = math.exp(-(((z - 1.415) / 0.100) ** 2))
        w_cl  = smoothstep(1.37, 1.46, z) * smoothstep(0.06, 0.16, abs_y) * 0.45
        tot = max(1e-6, w_pel + w_s1 + w_s2 + w_s3 + w_cl)
        add_w(vi, "pelvis", w_pel / tot)
        add_w(vi, "spine_01", w_s1 / tot)
        add_w(vi, "spine_02", w_s2 / tot)
        add_w(vi, "spine_03", w_s3 / tot)
        if w_cl > 1e-4:
            add_w(vi, f"clavicle_{suf}", w_cl / tot)

    bpy.context.view_layer.objects.active = mesh_obj
    mesh_obj.select_set(True)
    bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4)
    bpy.ops.object.vertex_group_normalize_all(group_select_mode='ALL', lock_active=False)

    return arm_obj


def export_fbx(arm_obj, mesh_obj, out_path):
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    bpy.ops.object.select_all(action='DESELECT')
    arm_obj.select_set(True)
    mesh_obj.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj

    bpy.ops.export_scene.fbx(
        filepath=out_path,
        use_selection=True,
        object_types={'ARMATURE', 'MESH'},
        global_scale=1.0,
        apply_unit_scale=True,
        apply_scale_options='FBX_SCALE_NONE',
        axis_forward='-Y',
        axis_up='Z',
        use_mesh_modifiers=False,
        mesh_smooth_type='FACE',
        use_tspace=True,
        add_leaf_bones=False,
        primary_bone_axis='Y',
        secondary_bone_axis='X',
        armature_nodetype='NULL',
        bake_anim=False,
    )
    print(f"[build_cyclist_rig] Exported FBX: {out_path}")
    print(f"[build_cyclist_rig] Stats: verts={len(mesh_obj.data.vertices)}, polys={len(mesh_obj.data.polygons)}, "
          f"bones={len(arm_obj.data.bones)}, morphs={len(mesh_obj.data.shape_keys.key_blocks) - 1}, "
          f"mats={len(mesh_obj.data.materials)}")


def render_turnaround_preview(arm_obj, mesh_obj, preview_path):
    """Renders 4 angles: Male BACK (Chase view!), Male SIDE, Male FRONT-3/4, Female BACK-3/4 + Ponytail."""
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.light = 'STUDIO'
    scene.display.shading.color_type = 'MATERIAL'
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.image_settings.file_format = 'PNG'
    scene.world = bpy.data.worlds.new("PreviewWorld")
    scene.world.color = (0.16, 0.19, 0.24)
    os.makedirs(os.path.dirname(preview_path), exist_ok=True)

    # Camera sits at (0, -4, 0.94) looking toward +Y!
    # rot_z=+90° turns +X -> +Y (facing AWAY = BACK view!)
    # rot_z=0°   keeps +X -> +X (profile SIDE view!)
    # rot_z=-125° shows FRONT-3/4!
    # rot_z=+55°  shows BACK-3/4 (Female + Ponytail + Swiss Cross!)
    show_specs = [
        ("Show_Back",    (-1.35, 0.0, 0.0), (0.0, 0.0, math.radians( 90.0)), 0.0, 0.0),
        ("Show_Side",    (-0.45, 0.0, 0.0), (0.0, 0.0, math.radians(  0.0)), 0.0, 0.0),
        ("Show_Front34", ( 0.45, 0.0, 0.0), (0.0, 0.0, math.radians(-125.0)),0.0, 0.0),
        ("Show_Female",  ( 1.35, 0.0, 0.0), (0.0, 0.0, math.radians( 55.0)), 1.0, 1.0),
    ]

    mesh_obj.hide_render = True
    arm_obj.hide_render = True

    for name, loc, rot, fem_w, pt_w in show_specs:
        m_copy = mesh_obj.data.copy()
        o_copy = bpy.data.objects.new(name, m_copy)
        bpy.context.collection.objects.link(o_copy)
        o_copy.location = loc
        o_copy.rotation_euler = rot
        if o_copy.data.shape_keys:
            for kb in o_copy.data.shape_keys.key_blocks:
                if kb.name != "Basis":
                    kb.value = 0.0
            o_copy.data.shape_keys.key_blocks["SexFem"].value = fem_w
            o_copy.data.shape_keys.key_blocks["PonytailShow"].value = pt_w

    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_data.type = 'ORTHO'
    cam_data.ortho_scale = 3.70
    cam_obj = bpy.data.objects.new("PreviewCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    cam_obj.location = (0.0, -4.0, 0.94)
    cam_obj.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    scene.camera = cam_obj

    scene.render.filepath = preview_path
    bpy.ops.render.render(write_still=True)
    print(f"[build_cyclist_rig] Rendered preview: {preview_path}")


def main():
    clear_scene()
    mesh_obj, vert_tags = build_base_cyclist_mesh()
    build_shape_keys(mesh_obj, vert_tags)
    arm_obj = build_armature_and_bind(mesh_obj, vert_tags)
    export_fbx(arm_obj, mesh_obj, OUT_FBX)
    if PREVIEW_PATH:
        render_turnaround_preview(arm_obj, mesh_obj, PREVIEW_PATH)


if __name__ == "__main__":
    main()
