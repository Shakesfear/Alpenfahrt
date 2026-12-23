"""
AlpenRide Virtual Cyclist Phase 2 — CC0 1st-Person Cockpit Gloved Hands & Forearms Rig
Runs headless in Blender 5.0.1+:
  blender --background --python scripts/blender/build_cockpit_hands.py

Authored in exact SM_AeroCockpit local meters (1 m = 100 cm in UE5):
  - Brake Hoods sit at X=0.072..0.138, Y=±0.222, Z=0.008..0.051
  - Shift/Brake Levers sit at X=0.136..0.150, Y=±0.218, Z=-0.072..0.020
  - Camera sits behind at (-0.42, 0.0, +0.185) looking forward (+X)

Outputs:
  ue5/AlpenRideUE5/RawAssets/ProceduralMeshes/SK_CockpitHands.fbx
  - High-detail Catmull-Clark subdivided left & right forearms, wrists, cycling gloves/mitts,
    sculpted thumbs, individually articulated index & middle shifting fingers, and curled ring/pinky!
  - 11-bone rig: root, forearm_l/r, hand_l/r, index_l/r, middle_l/r, thumb_l/r
  - 3 material slots synced to Phase 1 weather kit:
      0: MatArmLower (bare SSS skin / arm warmer / rain sleeve / winter jacket sleeve)
      1: MatGlove    (CC0 leather cycling mitt / winter glove)
      2: MatGloveAccent (subtle wrist cuff strap & knuckle trim)
"""

import math
import os
import sys
import bpy
import bmesh
from mathutils import Vector, Euler

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
OUT_FBX = os.path.join(REPO_ROOT, "ue5", "AlpenRideUE5", "RawAssets", "ProceduralMeshes", "SK_CockpitHands.fbx")

PREVIEW_PATH = None
if "--" in sys.argv:
    extra = sys.argv[sys.argv.index("--") + 1:]
    if "--preview" in extra:
        idx = extra.index("--preview")
        if idx + 1 < len(extra):
            PREVIEW_PATH = extra[idx + 1]

MAT_SPECS = [
    ("MatArmLower",    (0.76, 0.54, 0.42, 1.0), 0.52, 0.0),
    ("MatGlove",       (0.055, 0.060, 0.070, 1.0), 0.64, 0.0),
    ("MatGloveAccent", (0.78, 0.06, 0.08, 1.0), 0.55, 0.0),
]
MAT_IDX = {name: i for i, (name, _, _, _) in enumerate(MAT_SPECS)}

# Remember Blender -> UE5 FBX axis rule: +X=Fwd, +Y=Left (becomes -Y in UE5!), -Y=Right (becomes +Y in UE5!), +Z=Up
# Hood center in Blender meters: X=0.095..0.132, Y=±0.222, Z=0.022..0.048
def make_bone_defs():
    defs = [("root", None, (0.0, 0.0, 0.0), (0.0, 0.0, 0.05))]
    for suf, s in (("l", 1.0), ("r", -1.0)):
        # Forearm runs smoothly from back-outer rider elbow toward wrist just behind the brake hood!
        fa_h = (-0.240, s * 0.275, -0.055)
        wr   = ( 0.028, s * 0.236,  0.014)
        hd_t = ( 0.116, s * 0.226,  0.034)
        # Index finger curves cleanly over the outer front of the hood down onto the Di2/eTap shift paddle!
        ix_h = ( 0.114, s * 0.228,  0.036)
        ix_t = ( 0.156, s * 0.214,  0.002)
        # Middle finger sits directly underneath index finger on the brake/shift blade!
        md_h = ( 0.110, s * 0.232,  0.020)
        md_t = ( 0.152, s * 0.218, -0.018)
        # Thumb wraps firmly over the INNER medial side of the rubber brake hood!
        th_h = ( 0.066, s * 0.212,  0.026)
        th_t = ( 0.114, s * 0.196,  0.032)
        defs.extend([
            (f"forearm_{suf}", "root",          fa_h, wr),
            (f"hand_{suf}",    f"forearm_{suf}", wr,  hd_t),
            (f"index_{suf}",   f"hand_{suf}",   ix_h, ix_t),
            (f"middle_{suf}",  f"hand_{suf}",   md_h, md_t),
            (f"thumb_{suf}",   f"hand_{suf}",   th_h, th_t),
        ])
    return defs


BONE_DEFS = make_bone_defs()
BONE_MAP = {b[0]: (Vector(b[2]), Vector(b[3])) for b in BONE_DEFS}


def smoothstep(e0, e1, x):
    t = max(0.0, min(1.0, (x - e0) / max(1e-6, e1 - e0)))
    return t * t * (3.0 - 2.0 * t)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.scene.unit_settings.system = 'METRIC'
    bpy.context.scene.unit_settings.scale_length = 1.0


def add_tube(bm, ring_defs, slices, mat_list, uv_layer, bone_tag_id, tag_layer, cap_start=True, cap_end=True):
    """
    ring_defs: list of (center_vec, axis_u, axis_v, ru_pos, ru_neg, rv_pos, rv_neg)
    mat_list: material index per span (len = len(ring_defs)-1) or single int
    """
    rings = []
    for (c, au, av, rup, run, rvp, rvn) in ring_defs:
        ring = []
        for sl in range(slices):
            th = 2.0 * math.pi * (sl / slices)
            ct, st = math.cos(th), math.sin(th)
            ru = rup if ct >= 0.0 else run
            rv = rvp if st >= 0.0 else rvn
            v = bm.verts.new(c + au * (ct * ru) + av * (st * rv))
            v[tag_layer] = bone_tag_id
            ring.append(v)
        rings.append(ring)

    n_r = len(rings)
    for r in range(n_r - 1):
        mi = mat_list[r] if isinstance(mat_list, list) else mat_list
        v0 = r / max(1, n_r - 1)
        v1 = (r + 1) / max(1, n_r - 1)
        c_mid = (sum((v.co for v in rings[r]), Vector()) + sum((v.co for v in rings[r + 1]), Vector())) / (2.0 * slices)
        for c in range(slices):
            cn = (c + 1) % slices
            u0, u1 = c / slices, (c + 1) / slices
            q = [rings[r][c], rings[r][cn], rings[r + 1][cn], rings[r + 1][c]]
            n_est = (q[1].co - q[0].co).cross(q[3].co - q[0].co)
            out_dir = ((q[0].co + q[1].co + q[2].co + q[3].co) * 0.25) - c_mid
            if n_est.dot(out_dir) < 0.0:
                q.reverse()
            f = bm.faces.new(q)
            f.material_index = mi
            f.smooth = True
            for loop, uv in zip(f.loops, [(u0, v0), (u1, v0), (u1, v1), (u0, v1)]):
                loop[uv_layer].uv = uv

    if cap_start:
        c0 = sum((v.co for v in rings[0]), Vector()) / slices
        d0 = (ring_defs[0][0] - ring_defs[1][0]).normalized()
        cv = bm.verts.new(c0 + d0 * 0.004)
        cv[tag_layer] = bone_tag_id
        mi0 = mat_list[0] if isinstance(mat_list, list) else mat_list
        for c in range(slices):
            cn = (c + 1) % slices
            q = [rings[0][cn], rings[0][c], cv]
            if (q[1].co - q[0].co).cross(q[2].co - q[0].co).dot(d0) < 0.0:
                q = [rings[0][c], rings[0][cn], cv]
            f = bm.faces.new(q)
            f.material_index = mi0
            f.smooth = True

    if cap_end:
        c1 = sum((v.co for v in rings[-1]), Vector()) / slices
        d1 = (ring_defs[-1][0] - ring_defs[-2][0]).normalized()
        cv = bm.verts.new(c1 + d1 * 0.004)
        cv[tag_layer] = bone_tag_id
        mi1 = mat_list[-1] if isinstance(mat_list, list) else mat_list
        for c in range(slices):
            cn = (c + 1) % slices
            q = [rings[-1][c], rings[-1][cn], cv]
            if (q[1].co - q[0].co).cross(q[2].co - q[0].co).dot(d1) < 0.0:
                q = [rings[-1][cn], rings[-1][c], cv]
            f = bm.faces.new(q)
            f.material_index = mi1
            f.smooth = True


def build_finger(bm, pts, radii, mat_idx, uv_layer, tag_id, tag_layer):
    """Builds a smooth curved articulated finger tube along 3D joint centerline points."""
    ring_defs = []
    for i, p in enumerate(pts):
        if i == 0:
            t_dir = (pts[1] - pts[0]).normalized()
        elif i == len(pts) - 1:
            t_dir = (pts[-1] - pts[-2]).normalized()
        else:
            t_dir = (pts[i + 1] - pts[i - 1]).normalized()
        up = Vector((0.0, 0.0, 1.0))
        if abs(t_dir.dot(up)) > 0.92:
            up = Vector((1.0, 0.0, 0.0))
        av = t_dir.cross(up).normalized()
        au = av.cross(t_dir).normalized()
        r = radii[i]
        ring_defs.append((p, au, av, r * 0.95, r * 0.95, r * 1.05, r * 1.05))
    add_tube(bm, ring_defs, slices=10, mat_list=mat_idx, uv_layer=uv_layer, bone_tag_id=tag_id, tag_layer=tag_layer)


def build_hands_mesh():
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    # Tag IDs per side: 10=arm_l, 11=hand_l, 12=index_l, 13=middle_l, 14=thumb_l
    #                   20=arm_r, 21=hand_r, 22=index_r, 23=middle_r, 24=thumb_r
    tag_layer = bm.verts.layers.int.new("BoneTag")

    for suf, s, base_tag in (("l", 1.0, 10), ("r", -1.0, 20)):
        fa_h, wr = BONE_MAP[f"forearm_{suf}"]
        _, hd_t = BONE_MAP[f"hand_{suf}"]

        # 1. Sculpted Forearm -> Wrist -> Cycling Glove Cuff -> Ergonomic Palm wrapping OUTER/TOP of hood!
        # Notice the hand sits slightly outboard (s * 0.236 -> s * 0.238) so the inner palm cradles the rubber hood
        # (hood is at Y = s * 0.222, radius ~0.017 => outer hood surface is at s * 0.239!) cleanly with ZERO clipping!
        arm_pts = [
            (fa_h,                                    0.044, 0.042, 0.042, 0.040, MAT_IDX["MatArmLower"]),
            (fa_h.lerp(wr, 0.30),                     0.041, 0.039, 0.038, 0.036, MAT_IDX["MatArmLower"]),
            (fa_h.lerp(wr, 0.62),                     0.034, 0.033, 0.032, 0.030, MAT_IDX["MatArmLower"]),
            (fa_h.lerp(wr, 0.86),                     0.029, 0.028, 0.027, 0.025, MAT_IDX["MatArmLower"]),
            # Glove wrist Velcro cuff accent strip!
            (wr + Vector((-0.008,  s * 0.002, -0.002)), 0.030, 0.029, 0.028, 0.026, MAT_IDX["MatGloveAccent"]),
            (wr + Vector(( 0.006,  s * 0.004,  0.002)), 0.031, 0.030, 0.028, 0.026, MAT_IDX["MatGlove"]),
            # Back of hand & sculpted thenar/hypothenar palm curving naturally over hood top/outer edge!
            (Vector((0.060, s * 0.242, 0.026)),       0.024, 0.034, 0.026, 0.022, MAT_IDX["MatGlove"]),
            (Vector((0.088, s * 0.243, 0.033)),       0.023, 0.036, 0.025, 0.019, MAT_IDX["MatGlove"]),
            (Vector((0.114, s * 0.240, 0.032)),       0.020, 0.033, 0.023, 0.017, MAT_IDX["MatGlove"]),
            (Vector((0.126, s * 0.236, 0.024)),       0.015, 0.024, 0.018, 0.014, MAT_IDX["MatGlove"]),
        ]

        ring_defs = []
        mats = []
        for idx_p, (pos, r_up, r_dn, r_out, r_in, mat_i) in enumerate(arm_pts):
            if idx_p == 0:
                t_dir = (arm_pts[1][0] - pos).normalized()
            elif idx_p == len(arm_pts) - 1:
                t_dir = (pos - arm_pts[-2][0]).normalized()
            else:
                t_dir = (arm_pts[idx_p + 1][0] - arm_pts[idx_p - 1][0]).normalized()
            # Keep au pointing UP (+Z) and av pointing OUTWARD (s * +Y)
            av = Vector((0.0, s, 0.0))
            av = (av - t_dir * av.dot(t_dir)).normalized()
            au = (Vector((0.0, 0.0, 1.0)) - t_dir * t_dir.z).normalized()
            ring_defs.append((pos, au, av, r_up, r_dn, r_out, r_in))
            if idx_p < len(arm_pts) - 1:
                mats.append(mat_i)

        add_tube(bm, ring_defs, slices=14, mat_list=mats, uv_layer=uv_layer, bone_tag_id=base_tag, tag_layer=tag_layer)

        # 2. Articulated Index Finger (drapes gracefully over front of hood onto brake/shift paddle!)
        ix_pts = [
            Vector((0.112, s * 0.236, 0.038)),
            Vector((0.136, s * 0.232, 0.034)),
            Vector((0.152, s * 0.224, 0.016)),
            Vector((0.154, s * 0.214, -0.004)),
        ]
        build_finger(bm, ix_pts, [0.0105, 0.0095, 0.0085, 0.0072], MAT_IDX["MatGlove"], uv_layer, base_tag + 2, tag_layer)

        # 3. Articulated Middle Finger (sits just below index finger on the shift/brake lever blade!)
        md_pts = [
            Vector((0.108, s * 0.240, 0.022)),
            Vector((0.134, s * 0.236, 0.014)),
            Vector((0.148, s * 0.226, -0.005)),
            Vector((0.148, s * 0.215, -0.024)),
        ]
        build_finger(bm, md_pts, [0.0105, 0.0095, 0.0085, 0.0072], MAT_IDX["MatGlove"], uv_layer, base_tag + 3, tag_layer)

        # 4. Ring & Pinky Fingers (curled securely around outer/lower curve of the rubber hood!)
        rg_pts = [
            Vector((0.102, s * 0.241, 0.008)),
            Vector((0.124, s * 0.238, -0.002)),
            Vector((0.130, s * 0.226, -0.018)),
            Vector((0.116, s * 0.214, -0.022)),
        ]
        build_finger(bm, rg_pts, [0.0098, 0.0088, 0.0080, 0.0068], MAT_IDX["MatGlove"], uv_layer, base_tag + 1, tag_layer)

        pk_pts = [
            Vector((0.092, s * 0.240, -0.004)),
            Vector((0.110, s * 0.236, -0.014)),
            Vector((0.114, s * 0.225, -0.024)),
            Vector((0.102, s * 0.214, -0.024)),
        ]
        build_finger(bm, pk_pts, [0.0088, 0.0078, 0.0072, 0.0062], MAT_IDX["MatGlove"], uv_layer, base_tag + 1, tag_layer)

        # 5. Sculpted Thumb (wraps firmly over the INNER medial side of the rubber brake hood!)
        th_pts = [
            Vector((0.066, s * 0.220, 0.024)),
            Vector((0.088, s * 0.204, 0.032)),
            Vector((0.112, s * 0.197, 0.034)),
            Vector((0.128, s * 0.202, 0.026)),
        ]
        build_finger(bm, th_pts, [0.0130, 0.0115, 0.0102, 0.0088], MAT_IDX["MatGlove"], uv_layer, base_tag + 4, tag_layer)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new("SK_CockpitHands_Mesh")
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new("SK_CockpitHands", mesh)
    bpy.context.collection.objects.link(obj)
    for name, rgba, rough, metal in MAT_SPECS:
        mat = bpy.data.materials.new(name=name)
        bsdf = mat.node_tree.nodes.get("Principled BSDF") if mat.node_tree else None
        if bsdf:
            bsdf.inputs["Base Color"].default_value = rgba
            bsdf.inputs["Roughness"].default_value = rough
            bsdf.inputs["Metallic"].default_value = metal
        mat.diffuse_color = rgba
        obj.data.materials.append(mat)

    # Preserve bone tags across Catmull-Clark level 1 subdivision
    tag_ids = [10, 11, 12, 13, 14, 20, 21, 22, 23, 24]
    tag_vgs = {tid: obj.vertex_groups.new(name=f"_bt_{tid}") for tid in tag_ids}
    attr = mesh.attributes.get("BoneTag")
    if attr:
        for vi, item in enumerate(attr.data):
            if item.value in tag_vgs:
                tag_vgs[item.value].add([vi], 1.0, 'REPLACE')

    sub = obj.modifiers.new(name="Subsurf", type='SUBSURF')
    sub.levels = 1
    sub.render_levels = 1
    sub.uv_smooth = 'PRESERVE_BOUNDARIES'
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.modifier_apply(modifier="Subsurf")

    vert_tags = [10] * len(obj.data.vertices)
    vg_to_tid = {}
    for tid in tag_ids:
        vg = obj.vertex_groups.get(f"_bt_{tid}")
        if vg is not None:
            vg_to_tid[vg.index] = tid
    for v in obj.data.vertices:
        best_tid, best_w = 10, -1.0
        for g in v.groups:
            if g.group in vg_to_tid and g.weight > best_w:
                best_w = g.weight
                best_tid = vg_to_tid[g.group]
        vert_tags[v.index] = best_tid
    for tid in tag_ids:
        vg = obj.vertex_groups.get(f"_bt_{tid}")
        if vg is not None:
            obj.vertex_groups.remove(vg)

    for poly in obj.data.polygons:
        poly.use_smooth = True

    return obj, vert_tags


def build_armature_and_bind(mesh_obj, vert_tags):
    arm_data = bpy.data.armatures.new("SK_CockpitHands_Rig")
    arm_obj = bpy.data.objects.new("Armature", arm_data)
    bpy.context.collection.objects.link(arm_obj)

    bpy.context.view_layer.objects.active = arm_obj
    arm_obj.select_set(True)
    bpy.ops.object.mode_set(mode='EDIT')

    ebones = {}
    for name, parent, head, tail in BONE_DEFS:
        eb = arm_data.edit_bones.new(name)
        eb.head = Vector(head)
        eb.tail = Vector(tail)
        eb.use_deform = (name != "root")
        eb.roll = 0.0
        if parent and parent in ebones:
            eb.parent = ebones[parent]
        ebones[name] = eb
    bpy.ops.object.mode_set(mode='OBJECT')

    mesh_obj.parent = arm_obj
    mod = mesh_obj.modifiers.new(name="Armature", type='ARMATURE')
    mod.object = arm_obj

    vgs = {name: mesh_obj.vertex_groups.new(name=name) for name, _, _, _ in BONE_DEFS}
    for v in mesh_obj.data.vertices:
        vi = v.index
        t = vert_tags[vi]
        suf = "l" if t < 20 else "r"
        local_t = t % 10
        if local_t == 2:
            vgs[f"index_{suf}"].add([vi], 1.0, 'REPLACE')
        elif local_t == 3:
            vgs[f"middle_{suf}"].add([vi], 1.0, 'REPLACE')
        elif local_t == 4:
            vgs[f"thumb_{suf}"].add([vi], 1.0, 'REPLACE')
        elif local_t == 1:
            vgs[f"hand_{suf}"].add([vi], 1.0, 'REPLACE')
        else:
            # Smooth wrist blend between forearm (x < 0.015) and hand (x > 0.042)
            w_hand = smoothstep(0.008, 0.048, v.co.x)
            if w_hand > 1e-4:
                vgs[f"hand_{suf}"].add([vi], w_hand, 'ADD')
            if (1.0 - w_hand) > 1e-4:
                vgs[f"forearm_{suf}"].add([vi], 1.0 - w_hand, 'ADD')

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
    print(f"[build_cockpit_hands] Exported FBX: {out_path}")
    print(f"[build_cockpit_hands] Stats: verts={len(mesh_obj.data.vertices)}, polys={len(mesh_obj.data.polygons)}, "
          f"bones={len(arm_obj.data.bones)}, mats={len(mesh_obj.data.materials)}")


def main():
    clear_scene()
    mesh_obj, vert_tags = build_hands_mesh()
    arm_obj = build_armature_and_bind(mesh_obj, vert_tags)
    export_fbx(arm_obj, mesh_obj, OUT_FBX)


if __name__ == "__main__":
    main()
