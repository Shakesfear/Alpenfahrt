"""
AlpenRide Tier 1-3 Visual Upgrade Asset Pipeline (V4):
1. Downloads additional CC0 Poly Haven 2K/4K Swiss nature models & textures:
   - grass_bermuda_01 (wide spreading meadow carpet)
   - shrub_01, shrub_04 (dense deciduous forest-edge hedgerows)
   - jacaranda_tree (massive full-crowned deciduous canopy -> re-tinted lush Swiss Beech/Oak!)
   - pine_sapling_medium (full lower-branched spruce/pine)
   - boulder_01, rock_moss_set_01 (Alpine granite boulders & scree rocks)
   - concrete_pavers_01, gravel_embedded_concrete (urban Swiss curbs/sidewalks & alpine gravel shoulders)
2. Procedurally generates smooth, sculpted multi-material Wavefront .OBJ meshes into
   RawAssets/ProceduralMeshes/ ready for UE 5.9 import & cooking:
   - SM_SwissSedan, SM_SwissVan, SM_SwissPostBus (contoured European vehicles!)
   - SM_SwissLeitpfosten (slanted-top Swiss reflector bollard with black band + cat's-eye!)
   - SM_SwissGuardrailBeam, SM_SwissGuardrailPost (corrugated W-beam & I-beam post!)
   - SM_SwissStreetlight (tapered arched Swiss urban streetlamp with warm LED head!)
   - SM_SwissStoneParapet, SM_SwissKmStone (chamfered Via Tremola parapet & granite km marker!)
   - SM_AlpineNightSkyDome (inverted smooth hemisphere for crisp procedural Milky Way!)
   - SM_PrecipQuad (crossed UV-mapped card for soft bokeh snowflakes & rain streaks!)
   - SM_AeroCockpit (sculpted ergonomic carbon road bike drop bars, hoods & aero stem!)
"""
import concurrent.futures
import json
import math
import os
import urllib.request

RAW_ROOT = r"D:\Projects\CyclingApp\ue5\AlpenRideUE5\RawAssets"
TEX4K_ROOT = os.path.join(RAW_ROOT, "Textures4K")
MESH_OUT = os.path.join(RAW_ROOT, "ProceduralMeshes")
HEADERS = {"User-Agent": "AlpenRide-UE5-Photorealism-V4/1.0"}


# ==============================================================================
# PART 1: POLY HAVEN CC0 DOWNLOADER
# ==============================================================================
def fetch_json(url):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=25) as r:
        return json.loads(r.read().decode("utf-8"))


def download_file(url, dest_path):
    os.makedirs(os.path.dirname(dest_path), exist_ok=True)
    if os.path.exists(dest_path) and os.path.getsize(dest_path) > 4096:
        return f"SKIP {os.path.basename(dest_path)}"
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read()
    with open(dest_path, "wb") as f:
        f.write(data)
    return f"OK   {os.path.basename(dest_path)} ({len(data) // 1024} KB)"


def collect_gltf_jobs(asset_id, target_res="1k"):
    info = fetch_json(f"https://api.polyhaven.com/files/{asset_id}")
    gltf = info.get("gltf")
    if not gltf:
        return []
    res_block = gltf.get(target_res) or gltf.get("1k") or gltf.get("2k")
    if not res_block or "gltf" not in res_block:
        return []
    main = res_block["gltf"]
    out_dir = os.path.join(RAW_ROOT, asset_id)
    jobs = [(main["url"], os.path.join(out_dir, f"{asset_id}_{target_res}.gltf"))]
    for rel_path, inc in main.get("include", {}).items():
        jobs.append((inc["url"], os.path.join(out_dir, rel_path.replace("/", os.sep))))
    return jobs


def collect_texture_jobs(asset_id, target_res="4k", prefer_lossless=True):
    info = fetch_json(f"https://api.polyhaven.com/files/{asset_id}")
    jobs = []
    out_dir = os.path.join(TEX4K_ROOT, asset_id)
    # Keep normal/roughness/AO linear maps lossless PNG (prevents JPEG DCT ringing)
    for ch_key, out_stem, allow_jpg_first in [
        ("Diffuse", "diff", not prefer_lossless),
        ("nor_gl", "nor", False),
        ("Rough", "rough", False),
        ("AO", "ao", False),
    ]:
        ch = info.get(ch_key)
        if not ch:
            continue
        res_dict = ch.get(target_res) or ch.get("4k") or ch.get("2k") or ch.get("1k")
        if not res_dict:
            continue
        if allow_jpg_first:
            fmt = res_dict.get("jpg") or res_dict.get("png")
        else:
            fmt = res_dict.get("png") or res_dict.get("exr") or res_dict.get("jpg")
        if not fmt or "url" not in fmt:
            continue
        url_low = fmt["url"].lower()
        ext = ".exr" if url_low.endswith(".exr") else (".png" if ".png" in url_low else ".jpg")
        jobs.append((fmt["url"], os.path.join(out_dir, out_stem + ext)))
    return jobs


# ==============================================================================
# PART 2: SCULPTED MULTI-MATERIAL OBJ BUILDER (UE5-COMPATIBLE CM SCALE)
# Note: UE5 OBJ importer expects Right-Handed Z-up or Y-up depending on options;
# we write native UE5 cm coordinates with (X=Forward, Y=Right, Z=Up) and import
# with rotation (0,0,0) and scale (1,1,1) using UE5 Interchange/Fbx/OBJ settings!
# ==============================================================================
class ObjBuilder:
    """Clean multi-material mesh builder with smooth & flat normals + UV generation."""

    def __init__(self, name):
        self.name = name
        self.verts = []
        self.uvs = []
        self.groups = {}  # mat_name -> list of (v0, v1, v2, uv0, uv1, uv2)

    def _add_v(self, x, y, z):
        self.verts.append((float(x), float(y), float(z)))
        return len(self.verts)

    def _add_uv(self, u, v):
        self.uvs.append((float(u), float(v)))
        return len(self.uvs)

    def _add_tri(self, mat, i0, i1, i2, t0, t1, t2):
        self.groups.setdefault(mat, []).append((i0, i1, i2, t0, t1, t2))

    def add_quad(self, mat, p0, p1, p2, p3, u_scale=0.01, v_scale=0.01, uv_override=None):
        v0 = self._add_v(*p0)
        v1 = self._add_v(*p1)
        v2 = self._add_v(*p2)
        v3 = self._add_v(*p3)
        if uv_override:
            t0 = self._add_uv(*uv_override[0])
            t1 = self._add_uv(*uv_override[1])
            t2 = self._add_uv(*uv_override[2])
            t3 = self._add_uv(*uv_override[3])
        else:
            w = math.dist(p0, p1) * u_scale
            h = math.dist(p0, p3) * v_scale
            t0 = self._add_uv(0.0, 0.0)
            t1 = self._add_uv(w, 0.0)
            t2 = self._add_uv(w, h)
            t3 = self._add_uv(0.0, h)
        self._add_tri(mat, v0, v1, v2, t0, t1, t2)
        self._add_tri(mat, v0, v2, v3, t0, t2, t3)

    def add_box(self, mat, cx, cy, cz, hx, hy, hz, bevel=0.0):
        """Axis-aligned box (optionally chamfered on top edges for crisp specular highlights!)."""
        if bevel <= 0.0:
            x0, x1 = cx - hx, cx + hx
            y0, y1 = cy - hy, cy + hy
            z0, z1 = cz - hz, cz + hz
            self.add_quad(mat, (x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1))  # +X
            self.add_quad(mat, (x0, y1, z0), (x0, y0, z0), (x0, y0, z1), (x0, y1, z1))  # -X
            self.add_quad(mat, (x0, y1, z0), (x1, y1, z0), (x1, y1, z1), (x0, y1, z1))  # +Y
            self.add_quad(mat, (x1, y0, z0), (x0, y0, z0), (x0, y0, z1), (x1, y0, z1))  # -Y
            self.add_quad(mat, (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1))  # +Z
            self.add_quad(mat, (x0, y1, z0), (x1, y1, z0), (x1, y0, z0), (x0, y0, z0))  # -Z
        else:
            b = min(bevel, hx * 0.45, hy * 0.45, hz * 0.45)
            # Loft 3 cross-sections along Z: bottom, upper-shoulder, beveled top
            secs = [
                (cz - hz, hx, hy),
                (cz + hz - b, hx, hy),
                (cz + hz, hx - b, hy - b),
            ]
            rings = []
            for z, rx, ry in secs:
                rings.append([
                    (cx - rx, cy - ry, z),
                    (cx + rx, cy - ry, z),
                    (cx + rx, cy + ry, z),
                    (cx - rx, cy + ry, z),
                ])
            for s in range(len(rings) - 1):
                r0, r1 = rings[s], rings[s + 1]
                for i in range(4):
                    j = (i + 1) % 4
                    self.add_quad(mat, r0[i], r0[j], r1[j], r1[i])
            # Top & bottom caps
            top = rings[-1]
            self.add_quad(mat, top[0], top[1], top[2], top[3])
            bot = rings[0]
            self.add_quad(mat, bot[3], bot[2], bot[1], bot[0])

    def add_loft_x(self, mat, stations, cap_front=True, cap_back=True):
        """
        Lofts a sculpted symmetrical vehicle hull along X (Forward).
        stations: list of (x, half_w_bottom, half_w_belt, half_w_top, z_bot, z_belt, z_top)
        """
        rings = []
        for x, wb, wm, wt, zb, zm, zt in stations:
            # 6-point closed contoured cross section (CW when viewed from +X so outward normals point out)
            pts = [
                (x, -wb, zb),
                (x, wb, zb),
                (x, wm, zm),
                (x, wt, zt),
                (x, -wt, zt),
                (x, -wm, zm),
            ]
            rings.append(pts)
        n = len(rings[0])
        for s in range(len(rings) - 1):
            r0, r1 = rings[s], rings[s + 1]
            for i in range(n):
                j = (i + 1) % n
                self.add_quad(mat, r0[i], r0[j], r1[j], r1[i])
        if cap_back:
            r = rings[0]
            self.add_quad(mat, r[0], r[5], r[2], r[1])
            self.add_quad(mat, r[5], r[4], r[3], r[2])
        if cap_front:
            r = rings[-1]
            self.add_quad(mat, r[1], r[2], r[5], r[0])
            self.add_quad(mat, r[2], r[3], r[4], r[5])

    def add_cylinder_y(self, mat_side, mat_cap, cx, cy, cz, radius, half_width, segs=18):
        """Wheel cylinder aligned along Y axis (axle left-right)."""
        ring_l, ring_r = [], []
        for k in range(segs):
            a = 2.0 * math.pi * k / segs
            x = cx + math.cos(a) * radius
            z = cz + math.sin(a) * radius
            ring_l.append((x, cy - half_width, z))
            ring_r.append((x, cy + half_width, z))
        for k in range(segs):
            kn = (k + 1) % segs
            self.add_quad(mat_side, ring_l[k], ring_r[k], ring_r[kn], ring_l[kn])
        # Caps
        cl = self._add_v(cx, cy - half_width, cz)
        cr = self._add_v(cx, cy + half_width, cz)
        tc = self._add_uv(0.5, 0.5)
        vl = [self._add_v(*p) for p in ring_l]
        vr = [self._add_v(*p) for p in ring_r]
        tu = [self._add_uv(0.5 + 0.5 * math.cos(2 * math.pi * k / segs),
                          0.5 + 0.5 * math.sin(2 * math.pi * k / segs)) for k in range(segs)]
        for k in range(segs):
            kn = (k + 1) % segs
            self._add_tri(mat_cap, cl, vl[kn], vl[k], tc, tu[kn], tu[k])
            self._add_tri(mat_cap, cr, vr[k], vr[kn], tc, tu[k], tu[kn])

    def add_wheel(self, cx, cy, cz, outer_r, rim_r, half_w):
        """Detailed tire + recessed alloy rim hub."""
        self.add_cylinder_y("TireRubber", "TireRubber", cx, cy, cz, outer_r, half_w, segs=18)
        self.add_cylinder_y("AlloyRim", "AlloyRim", cx, cy, cz, rim_r, half_w + 0.8, segs=14)

    def add_tube_path(self, mat, path_pts, radii, segs=12, cap_start=True, cap_end=True):
        """Sweeps a smooth tubular profile along a 3D polyline."""
        rings = []
        n = len(path_pts)
        for idx, p in enumerate(path_pts):
            if idx == 0:
                t = tuple(path_pts[1][c] - p[c] for c in range(3))
            elif idx == n - 1:
                t = tuple(p[c] - path_pts[idx - 1][c] for c in range(3))
            else:
                t = tuple(path_pts[idx + 1][c] - path_pts[idx - 1][c] for c in range(3))
            tl = math.sqrt(t[0] ** 2 + t[1] ** 2 + t[2] ** 2) or 1.0
            t = (t[0] / tl, t[1] / tl, t[2] / tl)
            ref = (0.0, 0.0, 1.0) if abs(t[2]) < 0.92 else (1.0, 0.0, 0.0)
            u = (
                t[1] * ref[2] - t[2] * ref[1],
                t[2] * ref[0] - t[0] * ref[2],
                t[0] * ref[1] - t[1] * ref[0],
            )
            ul = math.sqrt(u[0] ** 2 + u[1] ** 2 + u[2] ** 2) or 1.0
            u = (u[0] / ul, u[1] / ul, u[2] / ul)
            v = (
                t[1] * u[2] - t[2] * u[1],
                t[2] * u[0] - t[0] * u[2],
                t[0] * u[1] - t[1] * u[0],
            )
            r = radii[idx] if isinstance(radii, (list, tuple)) else radii
            ring = []
            for k in range(segs):
                a = 2.0 * math.pi * k / segs
                ca, sa = math.cos(a) * r, math.sin(a) * r
                ring.append((
                    p[0] + u[0] * ca + v[0] * sa,
                    p[1] + u[1] * ca + v[1] * sa,
                    p[2] + u[2] * ca + v[2] * sa,
                ))
            rings.append(ring)
        for s in range(len(rings) - 1):
            r0, r1 = rings[s], rings[s + 1]
            for k in range(segs):
                kn = (k + 1) % segs
                self.add_quad(mat, r0[k], r0[kn], r1[kn], r1[k])

    def write(self, filepath):
        os.makedirs(os.path.dirname(filepath), exist_ok=True)
        mtl_path = os.path.splitext(filepath)[0] + ".mtl"
        mtl_name = os.path.basename(mtl_path)
        with open(mtl_path, "w", encoding="utf-8") as mf:
            for mat in self.groups.keys():
                mf.write(f"newmtl {mat}\nKd 0.7 0.7 0.7\nKs 0.2 0.2 0.2\nNs 32.0\n\n")
        with open(filepath, "w", encoding="utf-8") as f:
            f.write(f"# AlpenRide V4 Sculpted StaticMesh: {self.name}\n")
            f.write(f"mtllib {mtl_name}\n")
            f.write(f"o {self.name}\n")
            for x, y, z in self.verts:
                # UE5 Interchange OBJ importer maps (OBJ_X, OBJ_Y, OBJ_Z) -> (UE_X, -UE_Y, UE_Z) directly!
                # Writing (x, -y, z) lands every mesh cleanly at native UE5 (X=Forward, Y=Right, Z=Up)!
                f.write(f"v {x:.3f} {-y:.3f} {z:.3f}\n")
            for u, v in self.uvs:
                f.write(f"vt {u:.5f} {v:.5f}\n")
            for mat, tris in self.groups.items():
                f.write(f"usemtl {mat}\n")
                for i0, i1, i2, t0, t1, t2 in tris:
                    # Compensate for -y axis mirror so every triangle keeps 100% outward-facing UE5 normals!
                    f.write(f"f {i0}/{t0} {i2}/{t2} {i1}/{t1}\n")
        print(f"  MESH {os.path.basename(filepath)} ({len(self.verts)} verts, {sum(len(t) for t in self.groups.values())} tris, {len(self.groups)} mats)")


def build_swiss_sedan():
    """Sculpted modern European station wagon / estate (4.60m x 1.84m x 1.46m), origin at road contact Z=0."""
    m = ObjBuilder("SM_SwissSedan")
    # Lower contoured chassis + hood + trunk (X from -230 to +230 cm)
    m.add_loft_x("BodyPaint", [
        (-228, 76, 86, 78, 28, 62, 92),   # Rear bumper / tailgate lower
        (-205, 82, 92, 84, 24, 68, 96),   # Rear quarter
        (-135, 84, 93, 86, 22, 70, 97),   # Rear wheel arch
        ( 105, 84, 92, 86, 22, 68, 95),   # Front A-pillar base
        ( 188, 80, 88, 80, 24, 62, 82),   # Sloped hood front
        ( 226, 72, 82, 70, 26, 52, 68),   # Aerodynamic nose / grille
    ])
    # Sculpted greenhouse / cabin (sloped windshield + curved roof + estate tailgate)
    m.add_loft_x("Glass", [
        (-196, 76, 74, 64, 94, 114, 136),  # Sloped estate tailgate glass
        (-145, 81, 78, 67, 96, 122, 144),  # C-pillar / roofline back
        (  32, 81, 78, 67, 94, 122, 145),  # B-pillar / A-pillar top
        ( 108, 80, 77, 72, 93, 102, 108),  # Raked front windshield base
    ])
    # Painted roof skin cap + pillars + roof rails
    m.add_loft_x("BodyPaint", [
        (-152, 66, 65, 62, 140, 143, 147),
        ( -40, 68, 67, 64, 142, 146, 149),
        (  34, 67, 66, 62, 140, 144, 147),
    ])
    # Dark front grille + lower bumper trim + side mirrors + license plates
    m.add_box("TrimDark", 227, 0, 48, 3.0, 56.0, 14.0, bevel=2.0)
    m.add_box("TrimDark", -228, 0, 34, 3.0, 74.0, 10.0, bevel=2.0)
    for side in (-1, 1):
        m.add_box("BodyPaint", 78, side * 97, 100, 9.0, 11.0, 6.0, bevel=2.5)
        # Roof rack rails
        m.add_box("TrimDark", -58, side * 62, 150, 82.0, 2.5, 2.5, bevel=1.0)
        # Sculpted LED Headlights & Taillights
        m.add_box("Headlight", 221, side * 66, 67, 5.0, 17.0, 7.5, bevel=2.0)
        m.add_box("Taillight", -225, side * 68, 82, 4.0, 18.0, 8.5, bevel=2.0)
        # 4 wheels (front X=+138, rear X=-138)
        m.add_wheel( 138, side * 83, 33, 33.0, 22.0, 12.0)
        m.add_wheel(-138, side * 83, 33, 33.0, 22.0, 12.0)
    m.write(os.path.join(MESH_OUT, "SM_SwissSedan.obj"))


def build_swiss_van():
    """Sculpted European Sprinter-style utility van (5.45m x 2.02m x 2.38m)."""
    m = ObjBuilder("SM_SwissVan")
    m.add_loft_x("BodyPaint", [
        (-270, 94, 100, 90, 32, 115, 232),  # Rear doors
        ( 120, 96, 101, 92, 30, 115, 236),  # High cargo roof
        ( 172, 95, 100, 86, 30, 112, 175),  # Windshield top
        ( 222, 92,  97, 86, 30, 106, 134),  # Hood base
        ( 268, 84,  92, 82, 32,  82, 108),  # Contoured Sprinter nose
    ])
    # Cab windshield + side cab windows
    m.add_box("Glass", 168, 0, 158, 38.0, 96.0, 34.0, bevel=4.0)
    # Front grille + bumpers + side mirrors
    m.add_box("TrimDark", 270, 0, 68, 4.0, 72.0, 24.0, bevel=3.0)
    m.add_box("TrimDark", -272, 0, 42, 4.0, 92.0, 14.0, bevel=3.0)
    for side in (-1, 1):
        m.add_box("TrimDark", 172, side * 112, 145, 8.0, 10.0, 18.0, bevel=2.0)
        m.add_box("Headlight", 264, side * 74, 88, 6.0, 18.0, 11.0, bevel=2.5)
        m.add_box("Taillight", -271, side * 86, 98, 4.0, 10.0, 26.0, bevel=2.0)
        m.add_wheel( 168, side * 92, 38, 38.0, 23.0, 13.5)
        m.add_wheel(-168, side * 92, 38, 38.0, 23.0, 13.5)
    m.write(os.path.join(MESH_OUT, "SM_SwissVan.obj"))


def build_swiss_postbus():
    """Iconic rounded-front Swiss PostAuto coach (10.4m x 2.50m x 3.22m)."""
    m = ObjBuilder("SM_SwissPostBus")
    # Main yellow sculpted coach shell
    m.add_loft_x("PostYellow", [
        (-515, 116, 124, 114, 42, 145, 314),
        (-475, 120, 125, 118, 38, 145, 320),
        ( 465, 120, 125, 118, 38, 145, 320),
        ( 508, 114, 121, 110, 40, 142, 306),
        ( 522, 104, 112,  98, 44, 118, 255),
    ])
    # Iconic Swiss PostAuto red center waist band
    m.add_box("PostRed", 0, 0, 114, 514.0, 126.2, 12.0, bevel=1.0)
    # Panoramic tinted coach windows (sides + front + rear)
    m.add_box("Glass", 8, 0, 224, 502.0, 126.5, 56.0, bevel=3.0)
    # Roof HVAC pod + dark lower skirt trim + side mirrors
    m.add_box("TrimDark", -45, 0, 330, 145.0, 78.0, 12.0, bevel=4.0)
    m.add_box("TrimDark", 0, 0, 52, 510.0, 125.5, 14.0, bevel=1.0)
    for side in (-1, 1):
        m.add_box("TrimDark", 518, side * 136, 218, 10.0, 9.0, 26.0, bevel=2.0)
        m.add_box("Headlight", 520, side * 88, 86, 6.0, 22.0, 12.0, bevel=2.5)
        m.add_box("Taillight", -517, side * 98, 92, 5.0, 14.0, 28.0, bevel=2.0)
        m.add_wheel( 315, side * 116, 48, 48.0, 28.0, 16.0)
        m.add_wheel(-310, side * 116, 48, 48.0, 28.0, 16.0)
    # Glowing amber destination display above windshield
    m.add_box("Headlight", 512, 0, 286, 5.0, 62.0, 10.0, bevel=1.0)
    m.write(os.path.join(MESH_OUT, "SM_SwissPostBus.obj"))


def build_swiss_leitpfosten():
    """Authentic Swiss angled-top Leitpfosten (102cm tall, white post, black collar, orange retro-reflector)."""
    m = ObjBuilder("SM_SwissLeitpfosten")
    # Slanted-top post cross-section (11cm wide x 7cm deep, 102cm tall, origin Z=0 at ground!)
    hx, hy = 3.5, 5.5
    # Lower white body (0..64cm)
    m.add_box("WhiteBody", 0, 0, 32.0, hx, hy, 32.0, bevel=0.8)
    # Black angled collar (64..86cm)
    m.add_box("BlackBand", 0, 0, 75.0, hx + 0.15, hy + 0.15, 11.0, bevel=0.5)
    # Top white slanted cap (86..102cm)
    m.add_box("WhiteBody", 0, 0, 94.0, hx, hy, 8.0, bevel=2.2)
    # High-visibility retro-reflective orange/white cat's-eye strip on front & back faces!
    m.add_box("ReflectorOrange",  hx + 0.5, 0, 76.0, 0.4, 3.6, 8.2, bevel=0.2)
    m.add_box("ReflectorOrange", -hx - 0.5, 0, 76.0, 0.4, 3.6, 8.2, bevel=0.2)
    m.write(os.path.join(MESH_OUT, "SM_SwissLeitpfosten.obj"))


def build_swiss_guardrail():
    """Corrugated galvanized double-wave W-beam (100cm unit length along X) + steel I-beam post."""
    # 1. W-beam profile (100cm long, centered at origin)
    m = ObjBuilder("SM_SwissGuardrailBeam")
    # Corrugated W profile in (Y=depth, Z=height): 7 vertical stations
    prof = [
        (0.0, -15.5),
        (6.8, -11.0),
        (6.8,  -5.5),
        (1.8,   0.0),
        (6.8,   5.5),
        (6.8,  11.0),
        (0.0,  15.5),
    ]
    # Extrude front + back thickness (1.4cm steel plate) along X in [-50, +50]
    for k in range(len(prof) - 1):
        y0, z0 = prof[k]
        y1, z1 = prof[k + 1]
        m.add_quad("GuardrailSteel", (-50, y0, z0), (50, y0, z0), (50, y1, z1), (-50, y1, z1))
        m.add_quad("GuardrailSteel", (50, y0 - 1.5, z0), (-50, y0 - 1.5, z0), (-50, y1 - 1.5, z1), (50, y1 - 1.5, z1))
    m.write(os.path.join(MESH_OUT, "SM_SwissGuardrailBeam.obj"))

    # 2. Steel I-beam post (78cm tall, origin Z=0)
    p = ObjBuilder("SM_SwissGuardrailPost")
    p.add_box("GuardrailSteel", 0, -4.0, 39.0, 5.0, 1.0, 39.0)
    p.add_box("GuardrailSteel", 0,  4.0, 39.0, 5.0, 1.0, 39.0)
    p.add_box("GuardrailSteel", 0,  0.0, 39.0, 1.0, 4.0, 39.0)
    p.write(os.path.join(MESH_OUT, "SM_SwissGuardrailPost.obj"))


def build_swiss_streetlight():
    """Authentic European curved galvanized urban streetlamp (7.4m tall, origin Z=0 at base, arm extends +Y)."""
    m = ObjBuilder("SM_SwissStreetlight")
    # Tapered vertical shaft + sweeping arch arm out +175cm toward roadway (+Y)
    pts = [
        (0,   0,   0),
        (0,   0, 260),
        (0,   0, 540),
        (0,  12, 650),
        (0,  48, 705),
        (0, 108, 735),
        (0, 168, 742),
    ]
    rads = [9.0, 7.5, 6.0, 5.2, 4.6, 4.2, 3.8]
    m.add_tube_path("PoleSteel", pts, rads, segs=10)
    # Sleek modern LED luminaire housing + glowing bottom lens
    m.add_box("PoleSteel", 0, 184, 742, 14.0, 32.0, 5.5, bevel=2.5)
    m.add_box("LuminaireGlow", 0, 184, 735.5, 11.0, 26.0, 1.5, bevel=0.5)
    m.write(os.path.join(MESH_OUT, "SM_SwissStreetlight.obj"))


def build_swiss_stone_parapet_and_km_stone():
    """Beveled Alpine dry-stone parapet block (100cm unit length along X) + rounded granite km stone."""
    # 1. Parapet wall (100cm long, 48cm wide, 86cm tall, chamfered capstone)
    w = ObjBuilder("SM_SwissStoneParapet")
    w.add_box("StoneWall", 0, 0, 38.0, 50.0, 24.0, 38.0, bevel=2.0)
    w.add_box("StoneWall", 0, 0, 81.0, 50.0, 26.5, 6.0, bevel=3.5)
    w.write(os.path.join(MESH_OUT, "SM_SwissStoneParapet.obj"))

    # 2. Traditional Swiss rounded-top granite kilometer stone (66cm tall)
    k = ObjBuilder("SM_SwissKmStone")
    k.add_box("KmGranite", 0, 0, 31.0, 11.0, 16.5, 31.0, bevel=5.5)
    k.write(os.path.join(MESH_OUT, "SM_SwissKmStone.obj"))


def build_night_skydome():
    """Inverted smooth sky hemisphere (radius 100cm, scaled to 45km in world) with clean spherical UVs."""
    m = ObjBuilder("SM_AlpineNightSkyDome")
    segs_az = 48
    segs_el = 20
    r = 100.0
    grid_v = []
    grid_t = []
    for ie in range(segs_el + 1):
        # Elevation from -12 deg (below horizon) to +89.5 deg (zenith)
        el = math.radians(-12.0 + 101.5 * ie / segs_el)
        ce, se = math.cos(el), math.sin(el)
        row_v, row_t = [], []
        for ia in range(segs_az + 1):
            az = 2.0 * math.pi * ia / segs_az
            x = r * ce * math.cos(az)
            y = r * ce * math.sin(az)
            z = r * se
            row_v.append(m._add_v(x, y, z))
            row_t.append(m._add_uv(ia / segs_az, ie / segs_el))
        grid_v.append(row_v)
        grid_t.append(row_t)
    # Winding inward so normals face the cyclist inside the dome!
    for ie in range(segs_el):
        for ia in range(segs_az):
            v00 = grid_v[ie][ia]
            v10 = grid_v[ie][ia + 1]
            v01 = grid_v[ie + 1][ia]
            v11 = grid_v[ie + 1][ia + 1]
            t00 = grid_t[ie][ia]
            t10 = grid_t[ie][ia + 1]
            t01 = grid_t[ie + 1][ia]
            t11 = grid_t[ie + 1][ia + 1]
            m._add_tri("NightSky", v00, v01, v10, t00, t01, t10)
            m._add_tri("NightSky", v10, v01, v11, t10, t01, t11)
    m.write(os.path.join(MESH_OUT, "SM_AlpineNightSkyDome.obj"))


def build_precip_quad():
    """Crossed double-card quad (100cm unit, clean 0..1 UVs) for soft bokeh snow & rain streaks."""
    m = ObjBuilder("SM_PrecipQuad")
    uvs = [(0, 0), (1, 0), (1, 1), (0, 1)]
    # Card 1 (facing X)
    m.add_quad("PrecipSprite", (0, -50, -50), (0, 50, -50), (0, 50, 50), (0, -50, 50), uv_override=uvs)
    # Card 2 (facing Y, crossed at 90 deg so visible from any heading!)
    m.add_quad("PrecipSprite", (-50, 0, -50), (50, 0, -50), (50, 0, 50), (-50, 0, 50), uv_override=uvs)
    m.write(os.path.join(MESH_OUT, "SM_PrecipQuad.obj"))


def build_aero_cockpit():
    """Sculpted ergonomic carbon road handlebar, curved drops, sleek Shimano-style hoods & raised out-front GPS mount."""
    m = ObjBuilder("SM_AeroCockpit")
    # Integrated aero carbon stem (extends forward along X from -12 to +2)
    m.add_box("Carbon", -5.5, 0.0, -1.2, 6.5, 1.9, 1.4, bevel=0.65)
    # Out-front aero GPS arm & sleek beveled bike computer raised slightly above bottom HUD!
    m.add_box("Carbon", 5.2, 0.0, 0.9, 4.6, 1.0, 0.45, bevel=0.2)
    m.add_box("GpsBezel", 9.6, 0.0, 2.35, 4.6, 3.1, 0.65, bevel=0.32)
    # Ergonomic swept top bar + curved forward ramps + drops (left & right symmetric)
    for side in (-1.0, 1.0):
        # Swept flat-top aero carbon wing from center to shoulder
        m.add_tube_path("Carbon", [
            (0.0, 0.0, 0.0),
            (0.6, side * 8.5, 0.1),
            (1.2, side * 16.5, 0.3),
            (2.8, side * 21.5, 0.4),
        ], [1.55, 1.50, 1.44, 1.36], segs=12)
        # Wrapped black bar-tape forward ramp & smooth ergonomic drop hook
        m.add_tube_path("BarTape", [
            (2.8, side * 21.5, 0.4),
            (7.8, side * 22.3, 0.6),
            (11.4, side * 22.3, -1.4),
            (10.8, side * 22.4, -6.2),
            (7.4, side * 22.5, -10.4),
            (2.4, side * 22.6, -11.4),
        ], 1.32, segs=12)
        # Sleek contoured ergonomic rubber STI brake hood (tapered organic loft, NOT a tall brick!)
        m.add_tube_path("BrakeHood", [
            (7.2,  side * 22.2, 0.8),
            (9.8,  side * 22.2, 1.5),
            (11.8, side * 22.1, 2.5),
            (13.2, side * 22.0, 4.2),
            (13.8, side * 22.0, 5.1),
        ], [1.45, 1.62, 1.72, 1.50, 1.05], segs=12)
        # Curved anodized brake/shift lever blade tucked cleanly in front of drop
        m.add_tube_path("MetalLever", [
            (13.6, side * 21.9, 2.0),
            (15.0, side * 21.8, -2.4),
            (13.8, side * 21.7, -7.2),
        ], [0.58, 0.48, 0.38], segs=8)
    m.write(os.path.join(MESH_OUT, "SM_AeroCockpit.obj"))


def main():
    print("=== 1. Generating sculpted V4 StaticMesh .OBJ files ===")
    build_swiss_sedan()
    build_swiss_van()
    build_swiss_postbus()
    build_swiss_leitpfosten()
    build_swiss_guardrail()
    build_swiss_streetlight()
    build_swiss_stone_parapet_and_km_stone()
    build_night_skydome()
    build_precip_quad()
    build_aero_cockpit()

    print("\n=== 2. Downloading CC0 Poly Haven V4 Nature Models & Curb/Gravel Textures ===")
    model_assets = [
        ("grass_bermuda_01", "1k"),
        ("shrub_01", "1k"),
        ("shrub_04", "1k"),
        ("jacaranda_tree", "1k"),
        ("pine_sapling_medium", "1k"),
        ("boulder_01", "1k"),
        ("rock_moss_set_01", "1k"),
    ]
    tex_assets = [
        ("concrete_pavers_01", "2k"),
        ("gravel_road", "2k"),
    ]

    all_jobs = []
    for mid, mres in model_assets:
        try:
            jobs = collect_gltf_jobs(mid, mres)
            print(f"[Catalog] Model {mid} ({mres}): {len(jobs)} files")
            all_jobs.extend(jobs)
        except Exception as exc:
            print(f"[Warn] Model {mid}: {exc}")

    for tid, tres in tex_assets:
        try:
            jobs = collect_texture_jobs(tid, tres)
            print(f"[Catalog] Texture {tid} ({tres}): {len(jobs)} files")
            all_jobs.extend(jobs)
        except Exception as exc:
            print(f"[Warn] Texture {tid}: {exc}")

    if all_jobs:
        print(f"\nDownloading {len(all_jobs)} files in parallel...")
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
            futs = [ex.submit(download_file, url, dst) for url, dst in all_jobs]
            for fut in concurrent.futures.as_completed(futs):
                print(" ", fut.result())

    print("\nDONE preparing V4 sculpted meshes, nature models, and textures!")


if __name__ == "__main__":
    main()
