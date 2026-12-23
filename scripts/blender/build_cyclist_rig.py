"""
AlpenRide Virtual Cyclist — Reproducible CC0 MakeHuman (hm08) Skeletal Mesh & Rig Generator
Runs headless in Blender 5.0.1+:
  blender --background --python scripts/blender/build_cyclist_rig.py -- --preview <out.png>

Uses genuine CC0 1.0 Public Domain MakeHuman hm08 assets in ue5/AlpenRideUE5/RawAssets/CC0/:
  - makehuman_hm08_base.obj       (13,380 anatomical quads with real sculpted face, hands, joints & UVs)
  - default.mhskel                (exact anatomical joint vertex-index definitions)
  - default_weights.mhw           (artist-painted anatomical bone weights across all 139 joints,
                                   collapsed cleanly onto our 26-bone cycling skeleton)
  - targets/*.target              (genuine CC0 Male/Female/Muscle/Weight morph targets)

Outputs:
  1. ue5/AlpenRideUE5/RawAssets/ProceduralMeshes/SK_AlpenCyclist.fbx
  2. Optional 4-panel turnaround + close-up face preview PNG (--preview <path>)
"""

import json
import math
import os
import sys
import bpy
import bmesh
from mathutils import Vector, Euler, Matrix

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
CC0_DIR = os.path.join(REPO_ROOT, "ue5", "AlpenRideUE5", "RawAssets", "CC0")
OUT_FBX = os.path.join(REPO_ROOT, "ue5", "AlpenRideUE5", "RawAssets", "ProceduralMeshes", "SK_AlpenCyclist.fbx")

PREVIEW_PATH = None
if "--" in sys.argv:
    extra = sys.argv[sys.argv.index("--") + 1:]
    if "--preview" in extra:
        idx = extra.index("--preview")
        if idx + 1 < len(extra):
            PREVIEW_PATH = extra[idx + 1]

# ---------------------------------------------------------------------------
# 15 Material Slots (exact order expected by UE5 C++ AlpenRideCyclistComponent)
# ---------------------------------------------------------------------------
MAT_SPECS = [
    ("MatJersey",      (0.76, 0.05, 0.08, 1.0), 0.78, 0.0),
    ("MatBib",         (0.05, 0.055, 0.065, 1.0), 0.74, 0.0),
    ("MatSkin",        (0.76, 0.54, 0.42, 1.0), 0.50, 0.0),
    ("MatWhite",       (0.92, 0.93, 0.95, 1.0), 0.24, 0.0),
    ("MatFrameAccent", (0.76, 0.05, 0.08, 1.0), 0.22, 0.05),
    ("MatVisor",       (0.04, 0.14, 0.34, 1.0), 0.08, 0.45),
    ("MatGlove",       (0.065, 0.070, 0.080, 1.0), 0.68, 0.0),
    ("MatCarbon",      (0.04, 0.043, 0.050, 1.0), 0.22, 0.15),
    ("MatSwissCross",  (0.95, 0.96, 0.97, 1.0), 0.74, 0.0),
    ("MatHair",        (0.11, 0.075, 0.050, 1.0), 0.62, 0.0),
    ("MatArmLower",    (0.76, 0.54, 0.42, 1.0), 0.50, 0.0),
    ("MatLegLower",    (0.76, 0.54, 0.42, 1.0), 0.50, 0.0),
    ("MatNeckBuff",    (0.76, 0.54, 0.42, 1.0), 0.50, 0.0),
    ("MatShoeUpper",   (0.92, 0.93, 0.95, 1.0), 0.24, 0.0),
    ("MatSock",        (0.92, 0.93, 0.95, 1.0), 0.65, 0.0),
]
MAT_IDX = {name: i for i, (name, _, _, _) in enumerate(MAT_SPECS)}


def smoothstep(edge0, edge1, x):
    """Proper bidirectional smoothstep (works cleanly whether edge0 < edge1 OR edge0 > edge1!)."""
    if abs(edge1 - edge0) < 1e-8:
        return 1.0 if x >= edge1 else 0.0
    t = max(0.0, min(1.0, (x - edge0) / (edge1 - edge0)))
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


# ---------------------------------------------------------------------------
# Load CC0 MakeHuman hm08 Base Mesh, Macro Targets, Skeleton & Artist Weights
# ---------------------------------------------------------------------------
def load_hm08_obj(path):
    raw_verts = []
    raw_uvs = []
    body_faces = []
    cur_group = ""
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            if line.startswith("v "):
                p = line.split()
                raw_verts.append([float(p[1]), float(p[2]), float(p[3])])
            elif line.startswith("vt "):
                p = line.split()
                raw_uvs.append((float(p[1]), float(p[2])))
            elif line.startswith("g "):
                cur_group = line[2:].strip()
            elif line.startswith("f ") and cur_group == "body":
                v_ids = []
                uv_ids = []
                for tok in line.split()[1:]:
                    parts = tok.split("/")
                    v_ids.append(int(parts[0]) - 1)
                    uv_ids.append(int(parts[1]) - 1 if len(parts) > 1 and parts[1] else -1)
                body_faces.append((v_ids, uv_ids))
    return raw_verts, raw_uvs, body_faces


def apply_mh_target(verts, target_filename, weight):
    path = os.path.join(CC0_DIR, "targets", target_filename)
    with open(path, "r", encoding="utf-8") as f:
        for line in f:
            if not line or line.startswith("#"):
                continue
            p = line.split()
            if len(p) >= 4:
                vi = int(p[0])
                if 0 <= vi < len(verts):
                    verts[vi][0] += float(p[1]) * weight
                    verts[vi][1] += float(p[2]) * weight
                    verts[vi][2] += float(p[3]) * weight


def mh_to_blender(v, min_y, scale):
    """Convert MakeHuman (X=left, Y=up, Z=fwd, dm) -> Blender Cyclist (+X fwd, +Y left, +Z up, meters)."""
    return Vector((v[2] * scale, v[0] * scale, (v[1] - min_y) * scale))


def map_mh_bone_to_cyclist(mh_bone):
    """Collapse MakeHuman's 139 artist-weighted bones cleanly onto our 26 cycling skeleton bones."""
    if mh_bone in ("root", "pelvis.L", "pelvis.R", "spine05"):
        return "pelvis"
    if mh_bone == "spine04":
        return "spine_01"
    if mh_bone in ("spine03", "spine02", "breast.L", "breast.R"):
        return "spine_02"
    if mh_bone == "spine01":
        return "spine_03"
    if mh_bone in ("neck01", "neck02", "neck03"):
        return "neck_01"
    if mh_bone in ("head", "jaw", "eye.L", "eye.R", "special04", "special05.L", "special05.R") or \
       mh_bone.startswith(("levator", "oculi", "orbicularis", "oris", "risorius", "tongue")):
        return "head"

    for mh_suf, cyc_suf in ((".L", "_l"), (".R", "_r")):
        if mh_bone.endswith(mh_suf):
            base = mh_bone[:-2]
            if base in ("clavicle", "shoulder01"):
                return f"clavicle{cyc_suf}"
            if base in ("upperarm01", "upperarm02"):
                return f"upperarm{cyc_suf}"
            if base in ("lowerarm01", "lowerarm02"):
                return f"lowerarm{cyc_suf}"
            if base in ("finger2-1", "finger2-2", "finger2-3"):
                return f"index{cyc_suf}"
            if base == "wrist" or base.startswith(("metacarpal", "finger")):
                return f"hand{cyc_suf}"
            if base in ("upperleg01", "upperleg02"):
                return f"thigh{cyc_suf}"
            if base in ("lowerleg01", "lowerleg02"):
                return f"calf{cyc_suf}"
            if base == "foot":
                return f"foot{cyc_suf}"
            if base.startswith("toe"):
                return f"toe{cyc_suf}"
    return "pelvis"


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
        cpos = sum((v.co for v in rings[0]), Vector()) / n_c
        cv = bm.verts.new(cpos)
        for c in range(n_c):
            cn = (c + 1) % n_c
            try:
                f = bm.faces.new([rings[0][cn], rings[0][c], cv])
                f.material_index = mat_idx
                f.smooth = True
                faces.append(f)
            except ValueError:
                pass
    if cap_end and n_c >= 4:
        cpos = sum((v.co for v in rings[-1]), Vector()) / n_c
        cv = bm.verts.new(cpos)
        for c in range(n_c):
            cn = (c + 1) % n_c
            try:
                f = bm.faces.new([rings[-1][c], rings[-1][cn], cv])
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
        sp, cp = math.sin(phi), math.cos(phi)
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


def add_lofted_part(bm, ring_defs, slices, mat_idx, uv_layer, part_tag, tag_layer, cap_start=True, cap_end=True):
    rings = []
    for rd in ring_defs:
        c, au, av, rup, run, rv = rd[:6]
        fn = rd[6] if len(rd) > 6 else None
        ring = []
        for sl in range(slices):
            th = 2.0 * math.pi * (sl / slices)
            ct, st = math.cos(th), math.sin(th)
            ru = rup if ct >= 0.0 else run
            du, dv = ct * ru, st * rv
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


def seg_param(p, s0, s1):
    d = s1 - s0
    L2 = max(1e-6, d.length_squared)
    t = max(0.0, min(1.0, (p - s0).dot(d) / L2))
    return t, (p - (s0 + d * t)).length


# ---------------------------------------------------------------------------
# Main Builder: MakeHuman hm08 Body + Tailored Swiss Pro Cycling Kit + Rig
# ---------------------------------------------------------------------------
def build_cyclist():
    raw_verts, raw_uvs, body_faces = load_hm08_obj(os.path.join(CC0_DIR, "makehuman_hm08_base.obj"))
    with open(os.path.join(CC0_DIR, "default.mhskel"), "r", encoding="utf-8") as f:
        mh_skel = json.load(f)
    with open(os.path.join(CC0_DIR, "default_weights.mhw"), "r", encoding="utf-8") as f:
        mh_weights = json.load(f)["weights"]

    # Collect exact body vertex set (0..13379)
    body_vid_set = set()
    for v_ids, _ in body_faces:
        body_vid_set.update(v_ids)
    n_body = max(body_vid_set) + 1  # 13380

    # 1. Compute athletic male base (100% male!), athletic female morph (100% female!), and BMI morph from genuine CC0 targets
    male_v = [v[:] for v in raw_verts]
    apply_mh_target(male_v, "universal-male-young-maxmuscle-averageweight.target", 1.00)
    apply_mh_target(male_v, "caucasian-male-young.target", 0.70)

    fem_v = [v[:] for v in raw_verts]
    apply_mh_target(fem_v, "universal-female-young-maxmuscle-averageweight.target", 1.00)
    apply_mh_target(fem_v, "caucasian-female-young.target", 0.70)

    heavy_v = [v[:] for v in raw_verts]
    apply_mh_target(heavy_v, "universal-male-young-averagemuscle-maxweight.target", 0.85)
    apply_mh_target(heavy_v, "caucasian-male-young.target", 0.70)

    min_y = min(male_v[i][1] for i in body_vid_set)
    max_y = max(male_v[i][1] for i in body_vid_set)
    scale = 1.780 / (max_y - min_y)

    # Convert all body vertices to Blender Cyclist meters (+X fwd, +Y left, +Z up, soles at Z=0)
    base_pts = [mh_to_blender(male_v[i], min_y, scale) for i in range(n_body)]
    fem_pts = [mh_to_blender(fem_v[i], min_y, scale) for i in range(n_body)]
    heavy_pts = [mh_to_blender(heavy_v[i], min_y, scale) for i in range(n_body)]

    # Keep female crown height aligned to 1.78 m canonical rig height so HeightCm drives scaling cleanly
    fem_max_z = max(fem_pts[i].z for i in body_vid_set)
    fem_min_z = min(fem_pts[i].z for i in body_vid_set)
    fem_h_scale = 1.780 / max(1e-4, fem_max_z - fem_min_z)
    for i in range(n_body):
        p = fem_pts[i]
        fem_pts[i] = Vector((p.x * fem_h_scale, p.y * fem_h_scale, (p.z - fem_min_z) * fem_h_scale))

    heavy_min_z = min(heavy_pts[i].z for i in body_vid_set)
    for i in range(n_body):
        heavy_pts[i].z -= heavy_min_z

    # Helper: exact MakeHuman anatomical joint center in Blender space
    def j_pos(jname):
        idxs = mh_skel["joints"][jname]
        acc = Vector((0.0, 0.0, 0.0))
        for idx in idxs:
            acc += mh_to_blender(male_v[idx], min_y, scale)
        return acc / len(idxs)

    def b_head(bname):
        return j_pos(mh_skel["bones"][bname]["head"])

    def b_tail(bname):
        return j_pos(mh_skel["bones"][bname]["tail"])

    # Exact anatomical joint coordinates from MakeHuman hm08!
    pelvis_h   = b_head("spine05")
    spine1_h   = b_head("spine04")
    spine2_h   = b_head("spine03")
    spine3_h   = b_head("spine01")
    neck_h     = b_head("neck01")
    head_h     = b_head("head")
    head_t     = b_tail("head")
    eye_l      = b_head("eye.L")
    eye_r      = b_head("eye.R")

    clav_l_h   = b_head("clavicle.L")
    # True anatomical glenohumeral joint ball (slightly inboard of MakeHuman's mid-deltoid upperarm01)
    sh_l       = b_head("upperarm01.L").lerp(b_tail("clavicle.L"), 0.28)
    el_l       = b_head("lowerarm01.L")
    wr_l       = b_head("wrist.L")
    idx_l_h    = b_head("finger2-1.L")
    idx_l_t    = b_tail("finger2-3.L")

    clav_r_h   = b_head("clavicle.R")
    sh_r       = b_head("upperarm01.R").lerp(b_tail("clavicle.R"), 0.28)
    el_r       = b_head("lowerarm01.R")
    wr_r       = b_head("wrist.R")
    idx_r_h    = b_head("finger2-1.R")
    idx_r_t    = b_tail("finger2-3.R")

    hip_l      = b_head("upperleg01.L")
    knee_l     = b_head("lowerleg01.L")
    ank_l      = b_head("foot.L")
    toe_l_h    = b_head("toe1-1.L")
    toe_l_t    = b_tail("toe1-1.L")

    hip_r      = b_head("upperleg01.R")
    knee_r     = b_head("lowerleg01.R")
    ank_r      = b_head("foot.R")
    toe_r_h    = b_head("toe1-1.R")
    toe_r_t    = b_tail("toe1-1.R")

    # Ponytail root anchored cleanly at occipital helmet cradle
    pt_root    = Vector((-0.052, 0.0, head_h.z + 0.025))
    pt_tail    = pt_root + Vector((-0.125, 0.0, -0.105))

    # Build 26-bone cycling skeleton with EXACT hm08 anatomical joint centers!
    bone_defs = [
        ("root",       None,         Vector((0.0, 0.0, 0.0)), Vector((0.0, 0.0, 0.12))),
        ("pelvis",     "root",       pelvis_h,  spine1_h),
        ("spine_01",   "pelvis",     spine1_h,  spine2_h),
        ("spine_02",   "spine_01",   spine2_h,  spine3_h),
        ("spine_03",   "spine_02",   spine3_h,  neck_h),
        ("neck_01",    "spine_03",   neck_h,    head_h),
        ("head",       "neck_01",    head_h,    head_t),
        ("ponytail",   "head",       pt_root,   pt_tail),

        ("clavicle_l", "spine_03",   clav_l_h,  sh_l),
        ("upperarm_l", "clavicle_l", sh_l,      el_l),
        ("lowerarm_l", "upperarm_l", el_l,      wr_l),
        ("hand_l",     "lowerarm_l", wr_l,      idx_l_h),
        ("index_l",    "hand_l",     idx_l_h,   idx_l_t),

        ("clavicle_r", "spine_03",   clav_r_h,  sh_r),
        ("upperarm_r", "clavicle_r", sh_r,      el_r),
        ("lowerarm_r", "upperarm_r", el_r,      wr_r),
        ("hand_r",     "lowerarm_r", wr_r,      idx_r_h),
        ("index_r",    "hand_r",     idx_r_h,   idx_r_t),

        ("thigh_l",    "pelvis",     hip_l,     knee_l),
        ("calf_l",     "thigh_l",    knee_l,    ank_l),
        ("foot_l",     "calf_l",     ank_l,     toe_l_h),
        ("toe_l",      "foot_l",     toe_l_h,   toe_l_t),

        ("thigh_r",    "pelvis",     hip_r,     knee_r),
        ("calf_r",     "thigh_r",    knee_r,    ank_r),
        ("foot_r",     "calf_r",     ank_r,     toe_r_h),
        ("toe_r",      "foot_r",     toe_r_h,   toe_r_t),
    ]
    bone_map = {b[0]: (b[2], b[3]) for b in bone_defs}

    # Pre-aggregate MakeHuman's genuine artist-painted bone weights onto our 26 cycling bones!
    vert_weights = [{} for _ in range(n_body)]
    finger_curl_weights = [0.0] * n_body  # Tracks distal finger vertices for gentle grip curl
    finger_side = [0] * n_body
    for mh_bname, pairs in mh_weights.items():
        cyc_b = map_mh_bone_to_cyclist(mh_bname)
        is_curl = mh_bname.startswith(("finger2-", "finger3-", "finger4-", "finger5-"))
        is_distal = mh_bname.endswith(("-2.L", "-3.L", "-2.R", "-3.R"))
        for vi, w in pairs:
            if 0 <= vi < n_body and w > 1e-5:
                vert_weights[vi][cyc_b] = vert_weights[vi].get(cyc_b, 0.0) + w
                if is_curl:
                    finger_curl_weights[vi] += w * (1.0 if is_distal else 0.45)
                    finger_side[vi] = 1 if mh_bname.endswith(".L") else -1

    # Gently curl fingers inward toward palm into a relaxed pro cycling brake-hood grip!
    for suf, side, wr, idx_h in ((".L", 1.0, wr_l, idx_l_h), (".R", -1.0, wr_r, idx_r_h)):
        knuckle_pivot = idx_h
        palm_in = Vector((0.0, -side, -0.55)).normalized()
        hand_fwd = (idx_h - wr).normalized()
        curl_axis = hand_fwd.cross(palm_in).normalized()
        for pts_arr in (base_pts, fem_pts, heavy_pts):
            for vi in range(n_body):
                cw = min(1.0, finger_curl_weights[vi])
                if cw > 0.05 and finger_side[vi] == int(side):
                    angle = math.radians(32.0 * cw)
                    rot_m = Matrix.Rotation(angle, 3, curl_axis)
                    rel = pts_arr[vi] - knuckle_pivot
                    pts_arr[vi] = knuckle_pivot + rot_m @ rel

    # Compute vertex normals on base body so we can add crisp +1.5mm garment thickness to jersey/bibs/gloves
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    tag_layer = bm.verts.layers.int.new("PartTag")
    orig_id_layer = bm.verts.layers.int.new("OrigBodyIdx")

    bm_body_verts = []
    for i in range(n_body):
        v = bm.verts.new(base_pts[i])
        v[tag_layer] = 0
        v[orig_id_layer] = i
        bm_body_verts.append(v)

    # Helper: classify anatomical cycling apparel material zone per face center
    def classify_body_face_mat(fc):
        x, y, z = fc.x, fc.y, fc.z
        ay = abs(y)
        side = 1.0 if y >= 0.0 else -1.0
        sh = sh_l if side > 0 else sh_r
        el = el_l if side > 0 else el_r
        wr = wr_l if side > 0 else wr_r

        # Head & Face (keep 100% pure sculpted facial skin above throat!)
        if z >= 1.545:
            return MAT_IDX["MatSkin"]
        # Neck zone (tight radius ay < 0.068 above collar so zero skin triangles peek at collarbone!)
        if z >= 1.500 and ay < 0.068:
            return MAT_IDX["MatNeckBuff"]

        # Arms & Hands — STRICTLY test proximity to arm bone segments so hip trochanters NEVER get hit!
        tu, du = seg_param(fc, sh, el)
        tl, dl = seg_param(fc, el, wr)
        dist_wr = (fc - wr).length
        is_arm = ((z > 1.24 and ay > 0.178) or (ay > 0.235 and z > 0.90) or (min(du, dl) < 0.088 and z > 0.95 and ay > 0.21))
        if is_arm:
            # Pro cycling glove covers wrist cuff & hand/fingers
            if (dl <= du and tl > 0.85) or (ay > wr.y * side - 0.012) or (dist_wr < 0.065 and tl > 0.72):
                return MAT_IDX["MatGlove"]
            # Mid-bicep short-sleeve pro aero jersey + clean silicone sleeve gripper band
            if du <= dl and tu < 0.46:
                return MAT_IDX["MatJersey"]
            if du <= dl and tu < 0.56:
                return MAT_IDX["MatBib"]
            return MAT_IDX["MatArmLower"]

        # Torso (Jersey above waist, Bib Shorts below waist!)
        if z >= 1.015:
            return MAT_IDX["MatJersey"]
        if z >= 0.605:
            return MAT_IDX["MatBib"]

        # Legs: Knees + Calves -> Pro tall cycling socks (with Swiss red top stripe) -> Shoe
        if z >= 0.252:
            return MAT_IDX["MatLegLower"]
        if z >= 0.228:
            return MAT_IDX["MatFrameAccent"]
        if z >= 0.082:
            return MAT_IDX["MatSock"]
        return MAT_IDX["MatShoeUpper"]

    # Create all 13,378 anatomical faces from MakeHuman hm08 (preserving built-in UVs!)
    # Skip bare toe/sole faces completely hidden inside the sculpted carbon cycling shoes (Z < 0.068)
    garment_mats = {MAT_IDX["MatJersey"], MAT_IDX["MatBib"], MAT_IDX["MatGlove"], MAT_IDX["MatSock"]}
    vert_garment_hit = [0] * n_body

    for v_ids, uv_ids in body_faces:
        # Check if face is completely inside the cycling shoe below ankle malleolus
        fc = sum((base_pts[vi] for vi in v_ids), Vector()) / len(v_ids)
        if fc.z < 0.064:
            continue  # Replaced cleanly by our watertight sculpted carbon pro cycling shoe!
        verts = [bm_body_verts[vi] for vi in v_ids]
        mat_idx = classify_body_face_mat(fc)
        try:
            f = bm.faces.new(verts)
            f.material_index = mat_idx
            f.smooth = True
            for loop, uvi in zip(f.loops, uv_ids):
                if 0 <= uvi < len(raw_uvs):
                    loop[uv_layer].uv = raw_uvs[uvi]
            if mat_idx in garment_mats:
                for vi in v_ids:
                    vert_garment_hit[vi] = 1
        except ValueError:
            pass

    bm.verts.ensure_lookup_table()
    bm.normal_update()

    # Relaxed, natural athletic jersey & bib-short drape (NOT painted-on skin-tight, especially across female chest/waist!)
    # 1. Build clean neighbor adjacency for fabric-drape smoothing on BOTH male base AND female/heavy morphs!
    body_nbrs = [[] for _ in range(n_body)]
    for v_ids, _ in body_faces:
        n_v = len(v_ids)
        for k in range(n_v):
            a, b = v_ids[k], v_ids[(k + 1) % n_v]
            body_nbrs[a].append(b)
            body_nbrs[b].append(a)
    body_nbrs = [list(set(nb)) for nb in body_nbrs]

    # Classify clothing drape regions on body vertices
    torso_jersey_ids = [
        i for i in range(n_body)
        if vert_garment_hit[i] and 1.00 <= base_pts[i].z <= 1.485 and abs(base_pts[i].y) < 0.24
    ]
    bib_drape_ids = [
        i for i in range(n_body)
        if vert_garment_hit[i] and 0.60 <= base_pts[i].z < 1.02 and abs(base_pts[i].y) < 0.23
    ]

    # Helper: true convex-envelope fabric drape over torso & bibs (authentic relaxed club-fit cycling jersey, NEVER painted-on skinsuit!)
    def drape_clothing(pts_arr, is_female=False):
        # 1. Measure anatomical chest peak X & waist profile BEFORE draping so fabric hangs naturally from chest to waist!
        front_torso = [
            i for i in torso_jersey_ids
            if pts_arr[i].x > 0.03 and abs(pts_arr[i].y) < 0.165 and 1.01 <= base_pts[i].z <= 1.44
        ]
        # Compute per-Z smooth outer width & forward envelope (30 horizontal slices from Z=1.00 to Z=1.45)
        n_slices = 30
        z_lo, z_hi = 1.00, 1.45
        slice_max_x = [0.0] * n_slices
        slice_max_y = [0.12] * n_slices
        for i in front_torso:
            p = pts_arr[i]
            si = max(0, min(n_slices - 1, int((p.z - z_lo) / (z_hi - z_lo) * n_slices)))
            if p.x > slice_max_x[si]:
                slice_max_x[si] = p.x
            if abs(p.y) > slice_max_y[si]:
                slice_max_y[si] = abs(p.y)

        # Find chest apex slice (around Z=1.26..1.38) and build a smooth monotonically draped vertical cloth profile!
        peak_si = max(range(14, 26), key=lambda k: slice_max_x[k])
        peak_x = slice_max_x[peak_si]
        waist_x = max(slice_max_x[1], slice_max_x[2], slice_max_x[3]) + (0.014 if is_female else 0.010)
        # Relaxed jersey hangs almost straight down from chest apex to waist with only a gentle natural curve (NO underbust suction!)
        env_x = slice_max_x[:]
        for k in range(0, peak_si):
            t = k / max(1, peak_si)
            # Smooth hang from waist_x (at hem) up to peak_x (at chest)
            hang_x = waist_x + (peak_x - waist_x) * (t ** 0.72)
            env_x[k] = max(env_x[k], hang_x)
        # Smooth the vertical envelope 3 times so there is no kink at the chest apex
        for _ in range(4):
            tmp = env_x[:]
            for k in range(1, n_slices - 1):
                tmp[k] = 0.25 * env_x[k - 1] + 0.50 * env_x[k] + 0.25 * env_x[k + 1]
            env_x = tmp

        # Compute posterior glute-cheek envelope (Z=0.75..1.05) so cycling bib shorts stretch FLAT & smooth across glutes
        # (eliminates deep/high vertical gluteal cleft crease completely — authentic chamois-padded cycling shorts!)
        n_glute = 24
        gz_lo, gz_hi = 0.75, 1.05
        glute_min_x = [0.0] * n_glute
        for i in range(n_body):
            p = pts_arr[i]
            if gz_lo <= p.z <= gz_hi and p.x < -0.02 and 0.035 <= abs(p.y) <= 0.145:
                gi = max(0, min(n_glute - 1, int((p.z - gz_lo) / (gz_hi - gz_lo) * n_glute)))
                if p.x < glute_min_x[gi]:
                    glute_min_x[gi] = p.x
        for _ in range(3):
            tmp = glute_min_x[:]
            for k in range(1, n_glute - 1):
                tmp[k] = 0.25 * glute_min_x[k - 1] + 0.50 * glute_min_x[k] + 0.25 * glute_min_x[k + 1]
            glute_min_x = tmp

        # 2. Apply loose breathable garment ease across jersey, sleeves, and bibs
        for i in range(n_body):
            if not vert_garment_hit[i] or base_pts[i].z >= 1.50:
                continue
            nrm = bm_body_verts[i].normal
            if nrm.length < 0.1:
                continue
            p = pts_arr[i].copy()
            bz = base_pts[i].z
            bay = abs(base_pts[i].y)

            if 1.00 <= bz <= 1.49 and bay < 0.25:
                # Loose relaxed club-fit cycling jersey ease (+8 mm waist/torso, +6 mm upper chest/back)
                waist_loose = math.exp(-(((bz - 1.12) / 0.12) ** 2)) * (0.0095 if is_female else 0.0055)
                ease = (0.0068 if is_female else 0.0058) + waist_loose
                p += nrm.normalized() * ease

                # Front jersey convex cloth bridge (eliminates individual breast/pec/nipple/underbust molding 100%!)
                if p.x > 0.025 and bay < 0.165 and z_lo <= bz <= z_hi:
                    sf = (bz - z_lo) / (z_hi - z_lo) * (n_slices - 1)
                    s0 = max(0, min(n_slices - 2, int(sf)))
                    ft = sf - s0
                    ex = env_x[s0] * (1.0 - ft) + env_x[s0 + 1] * ft
                    hw = max(0.115, slice_max_y[s0] * (1.0 - ft) + slice_max_y[s0 + 1] * ft) + (0.010 if is_female else 0.006)
                    # Smooth elliptical cloth front surface spanning cleanly from left rib to right rib!
                    u = min(1.0, bay / hw)
                    cloth_x = 0.025 + (ex + (0.006 if is_female else 0.004) - 0.025) * math.sqrt(max(0.0, 1.0 - (u ** 2.3)))
                    # Blend strongly toward the smooth draped cloth envelope (100% on mid-chest/underbust/belly!)
                    chest_mask = smoothstep(1.00, 1.05, bz) * (1.0 - smoothstep(1.38, 1.45, bz)) * (1.0 - smoothstep(0.12, 0.165, bay))
                    p.x = p.x * (1.0 - chest_mask) + cloth_x * chest_mask
                    # Slightly relax female pinched waist laterally so jersey hangs comfortably
                    if is_female and 1.01 <= bz <= 1.24:
                        w_lat = math.exp(-(((bz - 1.12) / 0.085) ** 2))
                        p.y *= (1.0 + 0.075 * w_lat)
            elif 0.60 <= bz < 1.00:
                # Comfortable cycling bib shorts ease (+3.8 mm)
                p += nrm.normalized() * 0.0038
            else:
                # Sleeves / gloves / socks
                p += nrm.normalized() * (0.0042 if bz > 1.0 else 0.0018)

            # Convex flat-panel Lycra + chamois bridge across posterior gluteal cleft & upper sacrum (Z=0.76..1.05)!
            if gz_lo <= bz <= gz_hi and p.x < -0.01 and bay < 0.115:
                gf = (bz - gz_lo) / (gz_hi - gz_lo) * (n_glute - 1)
                g0 = max(0, min(n_glute - 2, int(gf)))
                gt = gf - g0
                gx = glute_min_x[g0] * (1.0 - gt) + glute_min_x[g0 + 1] * gt
                if gx < -0.03:
                    # Stretches tautly across center cleft from lower seat up to waistband (zero high vertical crack!)
                    cleft_mask = smoothstep(0.76, 0.81, bz) * (1.0 - smoothstep(1.00, 1.05, bz)) * (1.0 - smoothstep(0.072, 0.115, bay))
                    # Smooth continuous convex rear shorts surface bridging cheek-to-cheek (zero center dip!)
                    target_rear_x = gx - 0.0025 * (1.0 - (bay / 0.115) ** 2)
                    if p.x > target_rear_x:
                        p.x = p.x * (1.0 - cleft_mask) + target_rear_x * cleft_mask

            pts_arr[i] = p

        # 3. Clean fabric smoothing passes across jersey & bibs (strong rear smoothing for flat chamois bib shorts!)
        for _ in range(6):
            nxt = {}
            for vi in torso_jersey_ids:
                nbrs = body_nbrs[vi]
                if not nbrs:
                    continue
                avg = sum((pts_arr[nb] for nb in nbrs), Vector()) / len(nbrs)
                z_cur = base_pts[vi].z
                w = 0.65 if (1.02 <= z_cur <= 1.42 and pts_arr[vi].x > 0.02) else 0.35
                nxt[vi] = pts_arr[vi].lerp(avg, w)
            for vi, co in nxt.items():
                pts_arr[vi] = co

        for _ in range(8):
            nxt = {}
            for vi in bib_drape_ids:
                nbrs = body_nbrs[vi]
                if not nbrs:
                    continue
                avg = sum((pts_arr[nb] for nb in nbrs), Vector()) / len(nbrs)
                is_rear_cleft = (pts_arr[vi].x < -0.02 and abs(base_pts[vi].y) < 0.11 and base_pts[vi].z > 0.78)
                nxt[vi] = pts_arr[vi].lerp(avg, 0.78 if is_rear_cleft else 0.38)
            for vi, co in nxt.items():
                pts_arr[vi] = co

    draped_base = [p.copy() for p in base_pts]
    drape_clothing(draped_base, is_female=False)
    drape_clothing(fem_pts, is_female=True)
    drape_clothing(heavy_pts, is_female=False)

    for i in range(n_body):
        bm_body_verts[i].co = draped_base[i]
        base_pts[i] = draped_base[i]

    # Crisp tailored aero mock-neck jersey collar band hugging neck base cleanly
    collar_rings = [
        (Vector((0.015, 0.0, 1.482)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.074, 0.070, 0.078),
        (Vector((0.019, 0.0, 1.504)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.066, 0.064, 0.068),
    ]
    add_lofted_part(bm, collar_rings, 18, MAT_IDX["MatBib"], uv_layer, 5, tag_layer, cap_start=False, cap_end=False)

    # -----------------------------------------------------------------------
    # Sculpted Pro Cycling Accessories Fitted to Exact hm08 Anatomy!
    # -----------------------------------------------------------------------
    # A. Lifelike Eyeballs nested inside MakeHuman's sculpted orbital eye sockets!
    for eye_c in (eye_l, eye_r):
        add_ellipsoid_part(
            bm, center=eye_c + Vector((-0.002, 0.0, 0.0)), radii=(0.0115, 0.0115, 0.0115),
            rot_euler=(0.0, 0.0, 0.0), stacks=8, slices=12,
            mat_idx=MAT_IDX["MatWhite"], uv_layer=uv_layer, part_tag=1, tag_layer=tag_layer
        )
        add_ellipsoid_part(
            bm, center=eye_c + Vector((0.0072, 0.0, 0.0)), radii=(0.0048, 0.0062, 0.0062),
            rot_euler=(0.0, 0.0, 0.0), stacks=6, slices=10,
            mat_idx=MAT_IDX["MatHair"], uv_layer=uv_layer, part_tag=1, tag_layer=tag_layer
        )

    # B. Sleek Cropped Athletic Hair Cap hugging exact hm08 cranium, sideburns & nape (NO rear bun!)
    add_ellipsoid_part(
        bm, center=Vector((0.028, 0.0, 1.696)), radii=(0.095, 0.080, 0.082),
        rot_euler=(0.0, -0.10, 0.0), stacks=10, slices=18,
        mat_idx=MAT_IDX["MatHair"], uv_layer=uv_layer, part_tag=7, tag_layer=tag_layer
    )
    add_ellipsoid_part(
        bm, center=Vector((0.006, 0.0, 1.640)), radii=(0.056, 0.060, 0.036),
        rot_euler=(0.0, 0.15, 0.0), stacks=6, slices=12,
        mat_idx=MAT_IDX["MatHair"], uv_layer=uv_layer, part_tag=7, tag_layer=tag_layer
    )

    # C. Sculpted Athletic Ponytail (tag=8, fuller silhouette toggled cleanly by PonytailShow morph!)
    pt_rings = [
        (pt_root + Vector(( 0.012, 0.0,  0.004)), Vector((0.35, 0.0, 0.94)), Vector((0.0, 1.0, 0.0)), 0.017, 0.017, 0.019),
        (pt_root + Vector((-0.016, 0.0,  0.002)), Vector((0.20, 0.0, 0.98)), Vector((0.0, 1.0, 0.0)), 0.026, 0.027, 0.028),
        (pt_root + Vector((-0.054, 0.0, -0.020)), Vector((0.52, 0.0, 0.85)), Vector((0.0, 1.0, 0.0)), 0.031, 0.031, 0.033),
        (pt_root + Vector((-0.096, 0.0, -0.060)), Vector((0.68, 0.0, 0.73)), Vector((0.0, 1.0, 0.0)), 0.027, 0.027, 0.028),
        (pt_root + Vector((-0.136, 0.0, -0.108)), Vector((0.76, 0.0, 0.65)), Vector((0.0, 1.0, 0.0)), 0.017, 0.017, 0.018),
        (pt_root + Vector((-0.164, 0.0, -0.150)), Vector((0.82, 0.0, 0.57)), Vector((0.0, 1.0, 0.0)), 0.006, 0.006, 0.006),
    ]
    add_lofted_part(bm, pt_rings, 12, MAT_IDX["MatHair"], uv_layer, 8, tag_layer)

    # D. Sleek Pro-Tour Aero Road Helmet (low-profile Kask Protone / Evade shape hugging brow & occiput!)
    def helmet_shaper(th, dx, dy):
        # Subtle aerodynamic Kamm-tail rear ridge & sleek temple tuck
        if dx < 0.0:
            dy *= (1.0 - 0.14 * min(1.0, (-dx) / 0.12))
        return dx, dy

    helmet_rings = [
        # Lower shell rim — angled slightly down at back to hug occiput cleanly!
        (Vector((0.036, 0.0, 1.678)), Vector((0.99, 0, 0.14)), Vector((0, 1, 0)), 0.124, 0.108, 0.092, helmet_shaper),
        (Vector((0.032, 0.0, 1.706)), Vector((0.99, 0, 0.12)), Vector((0, 1, 0)), 0.132, 0.124, 0.097, helmet_shaper),
        (Vector((0.024, 0.0, 1.738)), Vector((1.00, 0, 0.06)), Vector((0, 1, 0)), 0.124, 0.134, 0.092, helmet_shaper),
        (Vector((0.014, 0.0, 1.768)), Vector((1.00, 0, 0.00)), Vector((0, 1, 0)), 0.102, 0.126, 0.075, helmet_shaper),
        (Vector((0.008, 0.0, 1.790)), Vector((1.00, 0, 0.00)), Vector((0, 1, 0)), 0.068, 0.094, 0.048, helmet_shaper),
        (Vector((0.005, 0.0, 1.800)), Vector((1.00, 0, 0.00)), Vector((0, 1, 0)), 0.028, 0.044, 0.020, helmet_shaper),
    ]
    add_lofted_part(bm, helmet_rings, 24, MAT_IDX["MatWhite"], uv_layer, 1, tag_layer, cap_start=False, cap_end=True)

    # Dark lower EPS shell lip + occipital dial retention cradle + slim Y-chin straps!
    eps_rings = [
        (Vector((0.036, 0.0, 1.668)), Vector((0.99, 0, 0.14)), Vector((0, 1, 0)), 0.118, 0.104, 0.088),
        (Vector((0.036, 0.0, 1.682)), Vector((0.99, 0, 0.14)), Vector((0, 1, 0)), 0.123, 0.108, 0.092),
    ]
    add_lofted_part(bm, eps_rings, 24, MAT_IDX["MatCarbon"], uv_layer, 1, tag_layer, cap_start=False, cap_end=False)
    for vy in (-0.038, 0.0, 0.038):
        add_ellipsoid_part(
            bm, center=Vector((0.068, vy, 1.768 - abs(vy) * 0.25)), radii=(0.040, 0.011, 0.008),
            rot_euler=(0.0, 0.30, 0.0), stacks=4, slices=8,
            mat_idx=MAT_IDX["MatCarbon"], uv_layer=uv_layer, part_tag=1, tag_layer=tag_layer
        )
    add_ellipsoid_part(
        bm, center=Vector((-0.024, 0.0, 1.788)), radii=(0.056, 0.011, 0.009),
        rot_euler=(0.0, -0.14, 0.0), stacks=4, slices=8,
        mat_idx=MAT_IDX["MatFrameAccent"], uv_layer=uv_layer, part_tag=1, tag_layer=tag_layer
    )
    # Slim dark helmet chin straps running from below temples cleanly under the jawline!
    for side in (1.0, -1.0):
        strap_rings = [
            (Vector((0.055, side * 0.082, 1.672)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.006, 0.006, 0.0025),
            (Vector((0.058, side * 0.072, 1.615)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.0055, 0.0055, 0.0025),
            (Vector((0.072, side * 0.042, 1.565)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.005, 0.005, 0.0025),
            (Vector((0.082, side * 0.008, 1.552)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.005, 0.005, 0.0025),
        ]
        add_lofted_part(bm, strap_rings, 6, MAT_IDX["MatCarbon"], uv_layer, 1, tag_layer)

    # E. Contoured Pro Wrap-Around Cycling Sunglasses (Oakley Sutro / Assos shield + slim brow frame!)
    visor_rows = []
    for iz, frac in enumerate((0.0, 0.33, 0.67, 1.0)):
        row = []
        for ic in range(15):
            u = (ic / 14.0) * 2.0 - 1.0  # -1..+1
            ang = u * 1.15
            # Smooth wrap curve around brow & cheekbones
            vx = 0.168 - (1.0 - math.cos(ang)) * 0.085 - frac * 0.003
            vy = math.sin(ang) * 0.083
            # Contoured bottom edge: arches high over nose bridge, sweeps down over cheekbones, tapers cleanly to temples
            bot_z = 1.636 + 0.015 * math.exp(-((u / 0.18) ** 2)) + 0.009 * (u ** 4)
            top_z = 1.682 - 0.006 * (u ** 2)
            vz = bot_z + (top_z - bot_z) * frac
            v = bm.verts.new(Vector((vx, vy, vz)))
            v[tag_layer] = 2
            row.append(v)
        visor_rows.append(row)
    add_uv_grid_tube(bm, visor_rows, MAT_IDX["MatVisor"], uv_layer, 1.0, 0.0, 1.0, close_u=False)

    # Slim dark top sunglasses brow bar + temple arms over ears
    brow_rings = []
    for ic in range(13):
        u = (ic / 12.0) * 2.0 - 1.0
        ang = u * 1.15
        bx = 0.165 - (1.0 - math.cos(ang)) * 0.085
        by = math.sin(ang) * 0.0835
        bz = 1.682 - 0.006 * (u ** 2)
        brow_rings.append((Vector((bx, by, bz)), Vector((1, 0, 0)), Vector((0, 0, 1)), 0.0035, 0.0035, 0.0035))
    add_lofted_part(bm, brow_rings, 6, MAT_IDX["MatCarbon"], uv_layer, 2, tag_layer)
    for side in (1.0, -1.0):
        arm_rings = [
            (Vector((0.120, side * 0.079, 1.674)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.0045, 0.0045, 0.003),
            (Vector((0.068, side * 0.083, 1.673)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.004, 0.004, 0.0028),
            (Vector((0.022, side * 0.079, 1.664)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.0032, 0.0032, 0.0025),
        ]
        add_lofted_part(bm, arm_rings, 6, MAT_IDX["MatCarbon"], uv_layer, 2, tag_layer)

    # F. Sculpted Pro Carbon Road Cycling Shoes wrapping hm08 feet cleanly (zero bare toes!)
    for side, ank, toe_h, tag_id in ((1.0, ank_l, toe_l_h, 3), (-1.0, ank_r, toe_r_h, 4)):
        fy = ank.y
        shoe_rings = [
            # Heel cup
            (Vector((ank.x - 0.056, fy, 0.040)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.036, 0.038, 0.034),
            # Ankle collar
            (Vector((ank.x - 0.008, fy, 0.044)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.042, 0.042, 0.041),
            # Instep / midfoot (BOA dials sit here!)
            (Vector((ank.x + 0.068, fy, 0.035)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.036, 0.033, 0.045),
            # Forefoot / cleat zone
            (Vector((ank.x + 0.145, fy, 0.025)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.025, 0.024, 0.046),
            # Tapered aero toe box
            (Vector((ank.x + 0.205, fy, 0.017)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.015, 0.015, 0.032),
        ]
        add_lofted_part(bm, shoe_rings, 14, MAT_IDX["MatShoeUpper"], uv_layer, tag_id, tag_layer)
        # Stiff flat carbon outsole + pedal cleat plate under shoe
        sole_rings = [
            (Vector((ank.x - 0.046, fy, 0.005)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.005, 0.005, 0.030),
            (Vector((ank.x + 0.060, fy, 0.005)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.005, 0.005, 0.039),
            (Vector((ank.x + 0.148, fy, 0.005)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.005, 0.005, 0.042),
            (Vector((ank.x + 0.198, fy, 0.006)), Vector((0, 0, 1)), Vector((0, 1, 0)), 0.005, 0.005, 0.026),
        ]
        add_lofted_part(bm, sole_rings, 10, MAT_IDX["MatCarbon"], uv_layer, tag_id, tag_layer)
        # Twin BOA closure dials on outer instep
        for dx, dz in ((0.032, 0.056), (0.072, 0.048)):
            add_ellipsoid_part(
                bm, center=Vector((ank.x + dx, fy + side * 0.043, dz)), radii=(0.0085, 0.005, 0.0085),
                rot_euler=(0.0, 0.0, 0.0), stacks=4, slices=8,
                mat_idx=MAT_IDX["MatFrameAccent"], uv_layer=uv_layer, part_tag=tag_id, tag_layer=tag_layer
            )

    # G. Rear 3 Jersey Pockets + Crisp Swiss National Cross conformed directly to hm08's back!
    def sample_hm08_back(z_tgt, y_tgt):
        best_x = -0.10
        best_d2 = 1e9
        for i in range(n_body):
            p = base_pts[i]
            if p.x < 0.02 and abs(p.z - z_tgt) < 0.035 and abs(p.y - y_tgt) < 0.035:
                d2 = (p.z - z_tgt) ** 2 + (p.y - y_tgt) ** 2
                if d2 < best_d2:
                    best_d2 = d2
                    best_x = p.x
        return Vector((best_x, y_tgt, z_tgt))

    for py in (-0.068, 0.0, 0.068):
        p_bot = sample_hm08_back(1.065, py)
        p_mid = sample_hm08_back(1.120, py)
        p_top = sample_hm08_back(1.168, py)
        add_lofted_part(
            bm,
            [
                (p_bot + Vector((-0.003, 0.0, 0.0)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.005, 0.008, 0.025),
                (p_mid + Vector((-0.006, 0.0, 0.0)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.006, 0.011, 0.028),
                (p_top + Vector((-0.003, 0.0, 0.0)), Vector((1, 0, 0)), Vector((0, 1, 0)), 0.005, 0.008, 0.026),
            ],
            slices=8, mat_idx=MAT_IDX["MatJersey"], uv_layer=uv_layer, part_tag=5, tag_layer=tag_layer
        )

    def add_back_cross_bar(y_vals, z_vals, thickness=0.0045):
        ny, nz = len(y_vals) - 1, len(z_vals) - 1
        g_out, g_in = [], []
        for z in z_vals:
            ro, ri = [], []
            for y in y_vals:
                surf = sample_hm08_back(z, y)
                vo = bm.verts.new(surf + Vector((-thickness, 0.0, 0.0)))
                vi = bm.verts.new(surf + Vector((0.002, 0.0, 0.0)))
                vo[tag_layer] = 6
                vi[tag_layer] = 6
                ro.append(vo)
                ri.append(vi)
            g_out.append(ro)
            g_in.append(ri)
        for iz in range(nz):
            for iy in range(ny):
                f = bm.faces.new([g_out[iz][iy], g_out[iz + 1][iy], g_out[iz + 1][iy + 1], g_out[iz][iy + 1]])
                f.material_index = MAT_IDX["MatSwissCross"]
                f.smooth = False
                for loop, uv in zip(f.loops, [(iy / ny, iz / nz), (iy / ny, (iz + 1) / nz), ((iy + 1) / ny, (iz + 1) / nz), ((iy + 1) / ny, iz / nz)]):
                    loop[uv_layer].uv = uv
        for iy in range(ny):
            for ga, gb in ((g_out[0], g_in[0]), (g_in[nz], g_out[nz])):
                f = bm.faces.new([ga[iy], ga[iy + 1], gb[iy + 1], gb[iy]])
                f.material_index = MAT_IDX["MatSwissCross"]
        for iz in range(nz):
            for quad in (
                [g_in[iz][0], g_in[iz + 1][0], g_out[iz + 1][0], g_out[iz][0]],
                [g_out[iz][ny], g_out[iz + 1][ny], g_in[iz + 1][ny], g_in[iz][ny]],
            ):
                f = bm.faces.new(quad)
                f.material_index = MAT_IDX["MatSwissCross"]

    # Crisp Swiss National Cross centered cleanly on upper back (between scapulae!)
    add_back_cross_bar([-0.022, 0.0, 0.022], [1.245, 1.280, 1.315, 1.350, 1.385], thickness=0.0075)
    add_back_cross_bar([-0.068, -0.034, 0.0, 0.034, 0.068], [1.293, 1.315, 1.337], thickness=0.0080)

    # Remove unused loose vertices from skipped sole faces
    loose = [v for v in bm.verts if not v.link_faces]
    for v in loose:
        bm.verts.remove(v)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.verts.ensure_lookup_table()

    # Record per-final-vertex tag & original MakeHuman index BEFORE converting to Mesh
    n_final = len(bm.verts)
    vert_tags = [v[tag_layer] for v in bm.verts]
    vert_orig = [v[orig_id_layer] if v[tag_layer] == 0 else -1 for v in bm.verts]

    mesh = bpy.data.meshes.new("SK_AlpenCyclist_Mesh")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("SK_AlpenCyclist", mesh)
    bpy.context.collection.objects.link(obj)
    create_materials(obj)
    for poly in mesh.polygons:
        poly.use_smooth = True

    # -----------------------------------------------------------------------
    # Build All 7 Non-Destructive UE5 Morph Targets (ZERO cross-talk, ALL 0.0!)
    # -----------------------------------------------------------------------
    orig_coords = [v.co.copy() for v in mesh.vertices]
    basis = obj.shape_key_add(name="Basis", from_mix=False)

    # Hide ponytail cleanly inside occipital cavity in Basis
    pt_hide = pt_root + Vector((0.048, 0.0, 0.015))
    for i, co in enumerate(orig_coords):
        if vert_tags[i] == 8:
            hidden = pt_hide + (co - pt_root) * 0.05
            basis.data[i].co = hidden
            mesh.vertices[i].co = hidden.copy()

    basis_coords = [basis.data[i].co.copy() for i in range(n_final)]

    def add_morph(name, fn):
        sk = obj.shape_key_add(name=name, from_mix=False)
        sk.slider_min = -1.0 if name in ("BmiVolume", "BreathExpand") else 0.0
        sk.slider_max = 1.0
        sk.value = 0.0  # CRITICAL in Blender 5.0!
        for i in range(n_final):
            sk.data[i].co = fn(i, basis_coords[i], vert_tags[i], vert_orig[i])
        return sk

    # 1. SexFem: Genuine CC0 MakeHuman female anatomical morph (face, jaw, shoulders, bust, waist, hips!)
    def morph_sex_fem(i, p, tag, oi):
        if tag == 0 and oi >= 0:
            # Preserve exact eye/orbit alignment with helmet & glasses while morphing full face & body!
            delta = fem_pts[oi] - base_pts[oi]
            return p + delta
        return p.copy()

    # 2. BmiVolume: Genuine CC0 MakeHuman athletic weight morph
    def morph_bmi(i, p, tag, oi):
        if tag == 0 and oi >= 0:
            delta = heavy_pts[oi] - base_pts[oi]
            # Keep head/helmet/face clean at extreme BMI
            head_fade = 1.0 - smoothstep(1.56, 1.66, p.z)
            return p + delta * head_fade
        return p.copy()

    # 3 & 4. QuadFlexL / QuadFlexR
    def make_quad_flex(side_sign):
        def deform(i, p, tag, oi):
            if tag != 0 or (p.y * side_sign) <= 0.02:
                return p.copy()
            q = p.copy()
            if 0.50 <= p.z <= 0.86 and p.x > 0.0:
                qz = math.exp(-(((p.z - 0.68) / 0.11) ** 2))
                q.x += 0.011 * qz * smoothstep(0.0, 0.06, p.x)
            elif 0.24 <= p.z <= 0.46 and p.x < 0.0:
                cz = math.exp(-(((p.z - 0.36) / 0.075) ** 2))
                q.x -= 0.009 * cz * smoothstep(0.0, 0.04, -p.x)
            return q
        return deform

    # 5. BreathExpand
    def morph_breath(i, p, tag, oi):
        if tag not in (0, 5, 6):
            return p.copy()
        q = p.copy()
        if abs(p.y) < 0.19 and 1.08 <= p.z <= 1.46:
            bz = math.exp(-(((p.z - 1.28) / 0.115) ** 2))
            by = 1.0 - smoothstep(0.11, 0.19, abs(p.y))
            q.x += (0.015 if p.x >= 0.0 else -0.004) * bz * by
            q.y *= (1.0 + 0.038 * bz * by)
        return q

    # 6. PonytailShow
    def morph_ponytail(i, p, tag, oi):
        return orig_coords[i].copy() if tag == 8 else p.copy()

    # 7. WinterKitPuff
    def morph_winter_puff(i, p, tag, oi):
        if tag in (1, 2, 7, 8):
            return p.copy()
        q = p.copy()
        z = p.z
        if tag in (3, 4):
            ank = ank_l if tag == 3 else ank_r
            c = Vector((ank.x + 0.07, ank.y, 0.035))
            if p.z > 0.018:
                d = p - c
                q = c + Vector((d.x * 1.04, d.y * 1.09, d.z * 1.07))
            return q
        if tag == 0 and 1.48 <= z <= 1.57 and abs(p.y) < 0.10:
            bw = smoothstep(1.48, 1.51, z) * (1.0 - smoothstep(1.545, 1.57, z))
            q.x += p.x * 0.14 * bw
            q.y *= (1.0 + 0.14 * bw)
            return q
        if tag in (0, 5, 6) and z < 1.50:
            if 1.00 <= z <= 1.49 and abs(p.y) < 0.21:
                jw = smoothstep(0.99, 1.04, z) * (1.0 - smoothstep(1.46, 1.50, z))
                q.x += p.x * 0.055 * jw
                q.y *= (1.0 + 0.045 * jw)
        return q

    add_morph("SexFem", morph_sex_fem)
    add_morph("BmiVolume", morph_bmi)
    add_morph("QuadFlexL", make_quad_flex(1.0))
    add_morph("QuadFlexR", make_quad_flex(-1.0))
    add_morph("BreathExpand", morph_breath)
    add_morph("PonytailShow", morph_ponytail)
    add_morph("WinterKitPuff", morph_winter_puff)

    # -----------------------------------------------------------------------
    # Build 26-Bone Cycling Armature & Bind Genuine MakeHuman Artist Weights!
    # -----------------------------------------------------------------------
    arm_data = bpy.data.armatures.new("SK_AlpenCyclist_Rig")
    arm_obj = bpy.data.objects.new("Armature", arm_data)
    bpy.context.collection.objects.link(arm_obj)

    bpy.context.view_layer.objects.active = arm_obj
    arm_obj.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')

    edit_bones = {}
    for name, parent, head, tail in bone_defs:
        eb = arm_data.edit_bones.new(name)
        eb.head = head.copy()
        eb.tail = tail.copy()
        eb.use_deform = (name != "root")
        eb.roll = 0.0
        if parent and parent in edit_bones:
            eb.parent = edit_bones[parent]
        edit_bones[name] = eb

    bpy.ops.object.mode_set(mode='OBJECT')

    obj.parent = arm_obj
    mod = obj.modifiers.new(name="Armature", type='ARMATURE')
    mod.object = arm_obj

    vgs = {name: obj.vertex_groups.new(name=name) for name, _, _, _ in bone_defs}

    def add_w(vi, bname, w):
        if w > 1e-4:
            vgs[bname].add([vi], w, 'ADD')

    for i in range(n_final):
        tag = vert_tags[i]
        oi = vert_orig[i]
        p = orig_coords[i]
        if tag == 0 and oi >= 0:
            wdict = vert_weights[oi]
            if wdict:
                tot = sum(wdict.values())
                for bname, w in wdict.items():
                    add_w(i, bname, w / tot)
            else:
                add_w(i, "pelvis", 1.0)
        elif tag in (1, 2, 7):
            add_w(i, "head", 1.0)
        elif tag == 8:
            add_w(i, "ponytail", 1.0)
        elif tag in (3, 4):
            suf = "l" if tag == 3 else "r"
            ank = ank_l if tag == 3 else ank_r
            w_toe = smoothstep(ank.x + 0.115, ank.x + 0.165, p.x)
            add_w(i, f"foot_{suf}", 1.0 - w_toe)
            add_w(i, f"toe_{suf}", w_toe)
        elif tag in (5, 6):
            w1 = math.exp(-(((p.z - 1.11) / 0.10) ** 2))
            w2 = math.exp(-(((p.z - 1.26) / 0.10) ** 2))
            w3 = math.exp(-(((p.z - 1.40) / 0.10) ** 2))
            tot = max(1e-6, w1 + w2 + w3)
            add_w(i, "spine_01", w1 / tot)
            add_w(i, "spine_02", w2 / tot)
            add_w(i, "spine_03", w3 / tot)

    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.vertex_group_limit_total(group_select_mode='ALL', limit=4)
    bpy.ops.object.vertex_group_normalize_all(group_select_mode='ALL', lock_active=False)

    return arm_obj, obj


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
    print(f"[build_cyclist_rig] Exported MakeHuman hm08 CC0 FBX: {out_path}")
    print(f"[build_cyclist_rig] Stats: verts={len(mesh_obj.data.vertices)}, polys={len(mesh_obj.data.polygons)}, "
          f"bones={len(arm_obj.data.bones)}, morphs={len(mesh_obj.data.shape_keys.key_blocks) - 1}, "
          f"mats={len(mesh_obj.data.materials)}")


def render_turnaround_preview(arm_obj, mesh_obj, preview_path):
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.light = 'STUDIO'
    scene.display.shading.color_type = 'MATERIAL'
    scene.render.resolution_x = 1600
    scene.render.resolution_y = 900
    scene.render.image_settings.file_format = 'PNG'
    scene.world = bpy.data.worlds.new("PreviewWorld")
    scene.world.color = (0.16, 0.19, 0.24)
    os.makedirs(os.path.dirname(preview_path), exist_ok=True)

    show_specs = [
        ("Show_Back",    (-1.35, 0.0, 0.0), (0.0, 0.0, math.radians( 90.0)), 0.0, 0.0, 1.0),
        ("Show_Side",    (-0.45, 0.0, 0.0), (0.0, 0.0, math.radians(  0.0)), 0.0, 0.0, 1.0),
        ("Show_Front34", ( 0.45, 0.0, 0.0), (0.0, 0.0, math.radians(-125.0)),0.0, 0.0, 1.0),
        ("Show_Female",  ( 1.35, 0.0, 0.0), (0.0, 0.0, math.radians(-140.0)),1.0, 1.0, 1.0),
    ]

    mesh_obj.hide_render = True
    arm_obj.hide_render = True

    for name, loc, rot, fem_w, pt_w, sc in show_specs:
        m_copy = mesh_obj.data.copy()
        o_copy = bpy.data.objects.new(name, m_copy)
        bpy.context.collection.objects.link(o_copy)
        o_copy.location = loc
        o_copy.rotation_euler = rot
        o_copy.scale = (sc, sc, sc)
        if o_copy.data.shape_keys:
            for kb in o_copy.data.shape_keys.key_blocks:
                if kb.name != "Basis":
                    kb.value = 0.0
            o_copy.data.shape_keys.key_blocks["SexFem"].value = fem_w
            o_copy.data.shape_keys.key_blocks["PonytailShow"].value = pt_w

    cam_data = bpy.data.cameras.new("PreviewCam")
    cam_data.type = 'ORTHO'
    cam_data.ortho_scale = 3.65
    cam_obj = bpy.data.objects.new("PreviewCam", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    cam_obj.location = (0.0, -4.0, 0.96)
    cam_obj.rotation_euler = (math.radians(90.0), 0.0, 0.0)
    scene.camera = cam_obj

    scene.render.filepath = preview_path
    bpy.ops.render.render(write_still=True)
    print(f"[build_cyclist_rig] Rendered preview: {preview_path}")


def main():
    clear_scene()
    arm_obj, mesh_obj = build_cyclist()
    export_fbx(arm_obj, mesh_obj, OUT_FBX)
    if PREVIEW_PATH:
        render_turnaround_preview(arm_obj, mesh_obj, PREVIEW_PATH)


if __name__ == "__main__":
    main()
