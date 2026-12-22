/**
 * Generates anatomically proportioned, smoothly shaded, multi-material OBJ meshes
 * for Swiss cows (Braunvieh / Fleckvieh / Holstein) and Alpine sheep (White / Valais Blacknose).
 *
 * Coordinate convention matching SM_SwissSedan.obj (UE5 imported centimeters):
 *   +X = forward (nose)
 *   +Y = right
 *   +Z = up (hooves planted flush at Z = 0)
 *
 * Outputs into ue5/AlpenRideUE5/RawAssets/ProceduralMeshes/:
 *   - SM_SwissCow_Standing.obj
 *   - SM_SwissCow_Grazing.obj
 *   - SM_SwissCow_Resting.obj
 *   - SM_AlpineSheep_Standing.obj
 *   - SM_AlpineSheep_Grazing.obj
 */
import fs from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.resolve('ue5/AlpenRideUE5/RawAssets/ProceduralMeshes');
fs.mkdirSync(OUT_DIR, { recursive: true });

class MeshBuilder {
  constructor(name) {
    this.name = name;
    this.verts = [];
    this.faces = []; // { mat, idx: [a,b,c] } (0-based)
  }

  addVert(x, y, z) {
    this.verts.push([x, y, z]);
    return this.verts.length - 1;
  }

  addTri(mat, a, b, c) {
    this.faces.push({ mat, idx: [a, b, c] });
  }

  addQuad(mat, a, b, c, d) {
    this.addTri(mat, a, b, c);
    this.addTri(mat, a, c, d);
  }

  /**
   * Adds a smooth closed tube/loft along cross-section rings.
   * Each ring is { cx, cy, cz, rx, ry, rz?, tx?, ty?, tz?, tiltY?, fn? } or array of [x,y,z] points.
   */
  addLoft(mat, rings, capStart = true, capEnd = true) {
    if (rings.length < 2) return;
    const segs = rings[0].length;
    const ringIndices = rings.map((r) => r.map(([x, y, z]) => this.addVert(x, y, z)));

    for (let i = 0; i < rings.length - 1; i++) {
      const r0 = ringIndices[i];
      const r1 = ringIndices[i + 1];
      for (let s = 0; s < segs; s++) {
        const sn = (s + 1) % segs;
        this.addQuad(mat, r0[s], r1[s], r1[sn], r0[sn]);
      }
    }

    if (capStart) {
      const c = avgPts(rings[0]);
      const ci = this.addVert(c[0], c[1], c[2]);
      const r0 = ringIndices[0];
      for (let s = 0; s < segs; s++) {
        const sn = (s + 1) % segs;
        this.addTri(mat, ci, r0[sn], r0[s]);
      }
    }
    if (capEnd) {
      const c = avgPts(rings[rings.length - 1]);
      const ci = this.addVert(c[0], c[1], c[2]);
      const rL = ringIndices[rings.length - 1];
      for (let s = 0; s < segs; s++) {
        const sn = (s + 1) % segs;
        this.addTri(mat, ci, rL[s], rL[sn]);
      }
    }
  }

  /** Smooth ellipsoid centered at (cx,cy,cz) with radii (rx,ry,rz) and optional pitch/yaw rotation. */
  addEllipsoid(mat, cx, cy, cz, rx, ry, rz, pitchDeg = 0, yawDeg = 0, latSegs = 8, lonSegs = 12, noiseAmp = 0) {
    const p = (pitchDeg * Math.PI) / 180;
    const yw = (yawDeg * Math.PI) / 180;
    const cp = Math.cos(p), sp = Math.sin(p);
    const cyw = Math.cos(yw), syw = Math.sin(yw);

    const xform = (lx, ly, lz) => {
      // Pitch around Y, then yaw around Z
      const x1 = lx * cp + lz * sp;
      const y1 = ly;
      const z1 = -lx * sp + lz * cp;
      return [
        cx + x1 * cyw - y1 * syw,
        cy + x1 * syw + y1 * cyw,
        cz + z1,
      ];
    };

    const rings = [];
    for (let i = 1; i < latSegs; i++) {
      const theta = (i / latSegs) * Math.PI;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      const ring = [];
      for (let j = 0; j < lonSegs; j++) {
        const phi = (j / lonSegs) * Math.PI * 2;
        const bump = noiseAmp > 0 ? 1 + noiseAmp * Math.sin(theta * 5 + phi * 3) * Math.cos(phi * 4 - theta * 3) : 1;
        ring.push(xform(rx * bump * cosT, ry * bump * sinT * Math.cos(phi), rz * bump * sinT * Math.sin(phi)));
      }
      rings.push(ring);
    }

    const rIdx = rings.map((r) => r.map((pt) => this.addVert(pt[0], pt[1], pt[2])));
    const startP = xform(rx, 0, 0);
    const endP = xform(-rx, 0, 0);
    const sIdx = this.addVert(startP[0], startP[1], startP[2]);
    const eIdx = this.addVert(endP[0], endP[1], endP[2]);

    for (let j = 0; j < lonSegs; j++) {
      const jn = (j + 1) % lonSegs;
      this.addTri(mat, sIdx, rIdx[0][jn], rIdx[0][j]);
    }
    for (let i = 0; i < rIdx.length - 1; i++) {
      for (let j = 0; j < lonSegs; j++) {
        const jn = (j + 1) % lonSegs;
        this.addQuad(mat, rIdx[i][j], rIdx[i + 1][j], rIdx[i + 1][jn], rIdx[i][jn]);
      }
    }
    const last = rIdx[rIdx.length - 1];
    for (let j = 0; j < lonSegs; j++) {
      const jn = (j + 1) % lonSegs;
      this.addTri(mat, eIdx, last[j], last[jn]);
    }
  }

  /** Jointed limb along a list of { x, y, z, rx, ry, mat? } stations (per-segment material supported!). */
  addJointedLimb(stations, segs = 8, capTop = true, capBottom = true) {
    const rings = [];
    for (let i = 0; i < stations.length; i++) {
      const s = stations[i];
      const ring = [];
      for (let k = 0; k < segs; k++) {
        const a = (k / segs) * Math.PI * 2;
        ring.push([s.x + Math.cos(a) * s.rx, s.y + Math.sin(a) * s.ry, s.z]);
      }
      rings.push(ring);
    }
    const rIdx = rings.map((r) => r.map(([x, y, z]) => this.addVert(x, y, z)));
    for (let i = 0; i < stations.length - 1; i++) {
      const mat = stations[i].mat ?? stations[i + 1].mat;
      for (let k = 0; k < segs; k++) {
        const kn = (k + 1) % segs;
        this.addQuad(mat, rIdx[i][k], rIdx[i][kn], rIdx[i + 1][kn], rIdx[i + 1][k]);
      }
    }
    if (capTop) {
      const s = stations[0];
      const ci = this.addVert(s.x, s.y, s.z);
      for (let k = 0; k < segs; k++) {
        const kn = (k + 1) % segs;
        this.addTri(s.mat, ci, rIdx[0][k], rIdx[0][kn]);
      }
    }
    if (capBottom) {
      const s = stations[stations.length - 1];
      const ci = this.addVert(s.x, s.y, s.z);
      const last = rIdx[rIdx.length - 1];
      for (let k = 0; k < segs; k++) {
        const kn = (k + 1) % segs;
        this.addTri(s.mat, ci, last[kn], last[k]);
      }
    }
  }

  /** Shift mesh so lowest vertex rests cleanly at Z = 0, then compute smooth vertex normals and save OBJ. */
  writeObj() {
    let minZ = Infinity, maxZ = -Infinity, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y, z] of this.verts) {
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    // Snap hooves/belly flush onto Z=0 ground plane
    for (const v of this.verts) v[2] -= minZ;

    // Accumulate smooth vertex normals
    const normals = this.verts.map(() => [0, 0, 0]);
    for (const f of this.faces) {
      const [a, b, c] = f.idx;
      const va = this.verts[a], vb = this.verts[b], vc = this.verts[c];
      const e1 = [vb[0] - va[0], vb[1] - va[1], vb[2] - va[2]];
      const e2 = [vc[0] - va[0], vc[1] - va[1], vc[2] - va[2]];
      const n = [
        e1[1] * e2[2] - e1[2] * e2[1],
        e1[2] * e2[0] - e1[0] * e2[2],
        e1[0] * e2[1] - e1[1] * e2[0],
      ];
      for (const i of f.idx) {
        normals[i][0] += n[0];
        normals[i][1] += n[1];
        normals[i][2] += n[2];
      }
    }
    for (const n of normals) {
      const l = Math.hypot(n[0], n[1], n[2]) || 1;
      n[0] /= l; n[1] /= l; n[2] /= l;
    }

    // Group faces by material for clean OBJ slot ordering
    const byMat = new Map();
    for (const f of this.faces) {
      if (!byMat.has(f.mat)) byMat.set(f.mat, []);
      byMat.get(f.mat).push(f.idx);
    }

    const lines = [
      `# AlpenRide Sculpted Wildlife Mesh: ${this.name}`,
      `mtllib ${this.name}.mtl`,
      `o ${this.name}`,
    ];
    for (const [x, y, z] of this.verts) {
      lines.push(`v ${x.toFixed(2)} ${y.toFixed(2)} ${z.toFixed(2)}`);
    }
    for (const [nx, ny, nz] of normals) {
      lines.push(`vn ${nx.toFixed(4)} ${ny.toFixed(4)} ${nz.toFixed(4)}`);
    }
    for (const [mat, tris] of byMat.entries()) {
      lines.push(`usemtl ${mat}`);
      for (const [a, b, c] of tris) {
        const A = a + 1, B = b + 1, C = c + 1;
        lines.push(`f ${A}//${A} ${B}//${B} ${C}//${C}`);
      }
    }

    const objPath = path.join(OUT_DIR, `${this.name}.obj`);
    fs.writeFileSync(objPath, lines.join('\n') + '\n');

    const mtlLines = [];
    for (const mat of byMat.keys()) {
      mtlLines.push(`newmtl ${mat}`, 'Kd 0.8 0.8 0.8', 'Ka 0.1 0.1 0.1', 'Ks 0.1 0.1 0.1', '');
    }
    fs.writeFileSync(path.join(OUT_DIR, `${this.name}.mtl`), mtlLines.join('\n'));

    console.log(
      `${this.name}: verts=${this.verts.length}, tris=${this.faces.length}, ` +
      `size=${((maxX - minX) * 0.01).toFixed(2)}x${((maxY - minY) * 0.01).toFixed(2)}x${((maxZ - minZ) * 0.01).toFixed(2)} m, ` +
      `slots=[${[...byMat.keys()].join(', ')}]`,
    );
  }
}

function avgPts(pts) {
  let x = 0, y = 0, z = 0;
  for (const p of pts) { x += p[0]; y += p[1]; z += p[2]; }
  const n = pts.length || 1;
  return [x / n, y / n, z / n];
}

/**
 * Generates an anatomical cross-section ring oriented along a spine point (x, z)
 * facing pitchDeg (in XZ plane), with separate top/bottom fullness and slight flank bulge.
 */
function bodyRing(cx, cz, widthY, topH, botH, pitchDeg = 0, segs = 14, wobble = 0) {
  const rad = (pitchDeg * Math.PI) / 180;
  const cr = Math.cos(rad), sr = Math.sin(rad);
  const ring = [];
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2;
    const sinA = Math.sin(a);
    const cosA = Math.cos(a);
    const ly = cosA * widthY * (1 + wobble * Math.sin(a * 4));
    const lz = sinA >= 0 ? sinA * topH : sinA * botH;
    // Slight barrel rounding on lower belly, flatter back spine
    const adjY = ly * (sinA > 0.3 ? 0.88 : 1.0);
    // Offset along local up rotated by pitchDeg
    ring.push([cx - lz * sr, adjY, cz + lz * cr]);
  }
  return ring;
}

/** Build a sculpted Swiss cow in 'standing', 'grazing', or 'resting' pose! */
function buildCow(pose) {
  const name = `SM_SwissCow_${pose[0].toUpperCase()}${pose.slice(1)}`;
  const m = new MeshBuilder(name);
  const isResting = pose === 'resting';
  const isGrazing = pose === 'grazing';

  const zDrop = isResting ? -78 : 0; // lowers torso cleanly onto the grass

  // 1. Torso loft (rump -> hip -> barrel belly -> deep chest/withers -> brisket)
  const torsoSlices = [
    [-98, 121, 14, 15, 13, 0],   // tailhead / pin bones
    [-86, 124, 34, 24, 25, 0],   // rounded rump
    [-64, 127, 42, 27, 31, 0],   // broad hips
    [-34, 124, 41, 25, 36, 0],   // mid waist / flank
    [0,   122, 46, 26, 40, 0],   // deep barrel ribcage
    [32,  125, 44, 31, 39, 0],   // broad shoulders
    [54,  128, 39, 36, 35, 0],   // prominent Alpine withers hump
    [74,  121, 30, 29, 30, 0],   // chest front / brisket
  ];
  m.addLoft('CoatPrimary', torsoSlices.map(([x, z, w, th, bh, p]) => bodyRing(x, z + zDrop, w, th, bh, p, 14)));

  // 2. Curved Neck & Dewlap leading into pose-specific Head position
  let neckRings, headCtr, headPitch, bellAnchor;
  if (isGrazing) {
    neckRings = [
      bodyRing(66, 124, 26, 25, 27, 26, 12),
      bodyRing(86, 100, 21, 21, 24, 38, 12),
      bodyRing(104, 68, 17, 17, 20, 48, 12),
      bodyRing(116, 42, 15, 14, 16, 54, 12),
    ];
    headCtr = [125, 0, 27];
    headPitch = 58; // nose angled right down into grass!
    bellAnchor = [95, 0, 72];
  } else if (isResting) {
    neckRings = [
      bodyRing(66, 124 + zDrop, 26, 25, 27, -10, 12),
      bodyRing(84, 134 + zDrop, 21, 22, 24, -18, 12),
      bodyRing(100, 144 + zDrop, 17, 18, 19, -20, 12),
      bodyRing(112, 148 + zDrop, 15, 15, 16, -12, 12),
    ];
    headCtr = [124, 0, 146 + zDrop];
    headPitch = 12;
    bellAnchor = [94, 0, 114 + zDrop];
  } else {
    neckRings = [
      bodyRing(66, 124, 26, 25, 27, -8, 12),
      bodyRing(86, 132, 21, 22, 24, -15, 12),
      bodyRing(103, 138, 17, 18, 19, -15, 12),
      bodyRing(115, 140, 15, 15, 16, -6, 12),
    ];
    headCtr = [127, 0, 136];
    headPitch = 20;
    bellAnchor = [96, 0, 108];
  }
  m.addLoft('CoatPrimary', neckRings, false, true);

  // Head + Muzzle + Horns + Ears (built in local head frame, pitched & translated)
  const hp = (headPitch * Math.PI) / 180;
  const ch = Math.cos(hp), sh = Math.sin(hp);
  const hf = (lx, ly, lz) => [
    headCtr[0] + lx * ch + lz * sh,
    headCtr[1] + ly,
    headCtr[2] - lx * sh + lz * ch,
  ];

  // Skull & tapered forehead -> bridge of nose
  const [sx, sy, sz] = hf(4, 0, 1);
  m.addEllipsoid('HeadCoat', sx, sy, sz, 21, 14.5, 14.5, headPitch, 0, 8, 12);

  // Broad velvety pale muzzle/snout
  const [mx, my, mz] = hf(23, 0, -2);
  m.addEllipsoid('Muzzle', mx, my, mz, 9.5, 10.5, 8.8, headPitch, 0, 7, 10);

  // Dark eyes (left & right)
  for (const side of [-1, 1]) {
    const [ex, ey, ez] = hf(7, side * 12.6, 5.5);
    m.addEllipsoid('DarkHoof', ex, ey, ez, 2.2, 2.0, 2.0, 0, 0, 5, 6);

    // Flared bovine ears angling sideways & slightly backward
    const [earX, earY, earZ] = hf(-7, side * 16.5, 6.5);
    m.addEllipsoid('HeadCoat', earX, earY, earZ, 4.5, 10.5, 3.6, headPitch * 0.5, side * -28, 6, 8);

    // Curved ivory Alpine horns (sweeping out, forward, and gracefully up!)
    const hornPts = [
      { t: [0, side * 9, 11], r: 3.1 },
      { t: [-1, side * 17, 13], r: 2.3 },
      { t: [4, side * 24, 17], r: 1.5 },
      { t: [9, side * 26, 23], r: 0.7 },
    ];
    const hRings = hornPts.map((h) => {
      const [hx, hy, hz] = hf(h.t[0], h.t[1], h.t[2]);
      const ring = [];
      for (let k = 0; k < 7; k++) {
        const a = (k / 7) * Math.PI * 2;
        ring.push([hx + Math.cos(a) * h.r, hy + Math.sin(a) * h.r * 0.5, hz + Math.sin(a) * h.r]);
      }
      return ring;
    });
    m.addLoft('Horn', hRings, true, true);
  }

  // 3. Iconic Swiss Leather Collar Strap + Flared Brass Treichel Cowbell!
  const strapX = bellAnchor[0];
  const strapZ = bellAnchor[2] + 15;
  const strapRing = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    strapRing.push([strapX + Math.sin(a) * 6, Math.cos(a) * 19.5, strapZ + Math.sin(a) * 21]);
  }
  const strapRings = [
    strapRing.map(([x, y, z]) => [x - 4.5, y, z]),
    strapRing.map(([x, y, z]) => [x + 4.5, y, z]),
  ];
  m.addLoft('LeatherStrap', strapRings, false, false);

  // Flared brass Treichel bell dangling straight down via gravity
  const bx = bellAnchor[0], bz = bellAnchor[2] - 6;
  const bellStations = [
    { x: bx, y: 0, z: bz,      rx: 4.5, ry: 6.5, mat: 'BrassBell' },
    { x: bx, y: 0, z: bz - 7,  rx: 7.5, ry: 9.8, mat: 'BrassBell' },
    { x: bx, y: 0, z: bz - 15, rx: 9.2, ry: 11.4, mat: 'BrassBell' },
    { x: bx, y: 0, z: bz - 19, rx: 7.4, ry: 9.6, mat: 'BrassBell' },
  ];
  m.addJointedLimb(bellStations, 10, true, true);

  // 4. Tail (draping softly down the rear haunches with dark switch tuft!)
  const tailZ = 122 + zDrop;
  const tailRings = isResting
    ? [
        [[-96, 0, tailZ], [-96, 4, tailZ], [-99, 0, tailZ - 3], [-96, -4, tailZ]],
        [[-103, 6, 44], [-100, 9, 44], [-104, 5, 40], [-105, 3, 44]],
      ]
    : null;
  if (tailRings) {
    m.addLoft('CoatPrimary', tailRings, true, true);
  } else {
    const tRings = [
      [[-95, 0, tailZ], [-95, 3.8, tailZ], [-98, 0, tailZ - 3], [-95, -3.8, tailZ]],
      [[-102, 2, 92], [-102, 5.2, 92], [-105, 2, 90], [-102, -1.2, 92]],
      [[-105, 5, 62], [-105, 7.6, 62], [-107, 5, 60], [-105, 2.4, 62]],
    ].map((pts) => pts);
    m.addLoft('CoatPrimary', tRings, true, true);
    m.addEllipsoid('DarkHoof', -105.5, 5.5, 52, 4.2, 4.2, 11.5, 0, 0, 6, 8);
  }

  // 5. Dairy Udder under rear flank (visible on standing/grazing cows)
  if (!isResting) {
    m.addEllipsoid('Udder', -50, 0, 81, 17, 15, 11, 0, 0, 7, 10);
  }

  // 6. Four Anatomically Tapered Legs (or tucked neatly beneath barrel when resting!)
  if (isResting) {
    for (const side of [-1, 1]) {
      // Folded front leg tucked along brisket
      m.addEllipsoid('CoatPrimary', 42, side * 34, 18, 22, 10, 12, 0, side * 12, 6, 8);
      // Folded rear thigh resting on pasture
      m.addEllipsoid('CoatPrimary', -56, side * 36, 22, 26, 13, 15, 0, side * -14, 6, 8);
    }
  } else {
    const legSpecs = [
      // Front-left & Front-right (slight natural stance asymmetry)
      { x0: 47, y0: -25, x1: 51, y1: -26, thighR: 13.5 },
      { x0: 44, y0:  25, x1: 42, y1:  26, thighR: 13.5 },
      // Rear-left & Rear-right (slightly wider haunches + hock curve!)
      { x0: -60, y0: -27, x1: -64, y1: -28, thighR: 16.5 },
      { x0: -57, y0:  27, x1: -55, y1:  28, thighR: 16.5 },
    ];
    for (const lg of legSpecs) {
      const isRear = lg.x0 < 0;
      const hockX = isRear ? lg.x1 - 7 : lg.x1;
      m.addJointedLimb([
        { x: lg.x0, y: lg.y0, z: 102, rx: lg.thighR, ry: lg.thighR * 0.72, mat: 'CoatPrimary' },
        { x: (lg.x0 + hockX) * 0.5, y: lg.y0, z: 72, rx: 9.2, ry: 7.4, mat: 'CoatPrimary' },
        { x: hockX, y: lg.y1, z: 46, rx: 6.4, ry: 5.8, mat: 'CoatPrimary' },
        { x: lg.x1, y: lg.y1, z: 18, rx: 5.4, ry: 5.2, mat: 'CoatPrimary' },
        { x: lg.x1 + 1.5, y: lg.y1, z: 8, rx: 6.2, ry: 5.8, mat: 'DarkHoof' },
        { x: lg.x1 + 2.5, y: lg.y1, z: 0, rx: 7.0, ry: 6.4, mat: 'DarkHoof' },
      ], 8, true, true);
    }
  }

  m.writeObj();
}

/** Build a fluffy, anatomically proportioned Alpine sheep (White or Valais Blacknose material swap!) */
function buildSheep(pose) {
  const name = `SM_AlpineSheep_${pose[0].toUpperCase()}${pose.slice(1)}`;
  const m = new MeshBuilder(name);
  const isGrazing = pose === 'grazing';

  // 1. Thick undulating woolly fleece torso!
  const slices = [
    [-54, 62, 11, 12, 11],
    [-44, 64, 24, 22, 23],
    [-26, 65, 29, 24, 27],
    [0,   64, 30, 24, 29],
    [24,  65, 28, 25, 27],
    [40,  66, 23, 22, 22],
    [50,  67, 16, 17, 15],
  ];
  m.addLoft('WoolFleece', slices.map(([x, z, w, th, bh], i) => bodyRing(x, z, w, th, bh, 0, 14, i % 2 === 0 ? 0.05 : 0.02)));

  // Soft fluffy short wool tail
  m.addEllipsoid('WoolFleece', -55, 0, 56, 7.5, 6.5, 11, 18, 0, 6, 8, 0.08);

  // Woolly neck ruff
  const neckCtr = isGrazing ? [56, 0, 48] : [55, 0, 72];
  const neckPitch = isGrazing ? 46 : -14;
  m.addEllipsoid('WoolFleece', neckCtr[0], neckCtr[1], neckCtr[2], 14, 15, 14, neckPitch, 0, 7, 10, 0.08);

  // Head + floppy ears (SheepFace swaps cleanly between Alpine creamy-grey & Valais Blacknose charcoal-black!)
  const headCtr = isGrazing ? [72, 0, 26] : [70, 0, 79];
  const headPitch = isGrazing ? 54 : 18;
  const hp = (headPitch * Math.PI) / 180;
  const ch = Math.cos(hp), sh = Math.sin(hp);
  const hf = (lx, ly, lz) => [
    headCtr[0] + lx * ch + lz * sh,
    headCtr[1] + ly,
    headCtr[2] - lx * sh + lz * ch,
  ];

  // Tapered ovine skull
  m.addEllipsoid('SheepFace', headCtr[0], headCtr[1], headCtr[2], 16, 10, 10.5, headPitch, 0, 8, 10);
  // Woolly top-knot cap on forehead (iconic Valais Blacknose tuft!)
  const [tkx, tky, tkz] = hf(-5, 0, 8.5);
  m.addEllipsoid('WoolFleece', tkx, tky, tkz, 8.5, 8.5, 6.2, headPitch, 0, 6, 8, 0.08);

  // Floppy outward ears
  for (const side of [-1, 1]) {
    const [ex, ey, ez] = hf(-5, side * 12.5, 3.5);
    m.addEllipsoid('SheepFace', ex, ey, ez, 4.0, 9.0, 2.8, headPitch * 0.4, side * -20, 6, 8);
  }

  // Four slender dark legs ending cleanly at Z = 0 (with fuzzy upper wool cuffs)
  const legs = [
    [28, -14], [26, 14],
    [-31, -15], [-29, 15],
  ];
  for (const [lx, ly] of legs) {
    m.addJointedLimb([
      { x: lx, y: ly, z: 54, rx: 7.5, ry: 6.8, mat: 'WoolFleece' },
      { x: lx, y: ly, z: 40, rx: 5.2, ry: 4.8, mat: 'SheepLeg' },
      { x: lx, y: ly, z: 16, rx: 3.8, ry: 3.6, mat: 'SheepLeg' },
      { x: lx + 1, y: ly, z: 5, rx: 4.0, ry: 3.8, mat: 'DarkHoof' },
      { x: lx + 1.5, y: ly, z: 0, rx: 4.4, ry: 4.0, mat: 'DarkHoof' },
    ], 8, true, true);
  }

  m.writeObj();
}

buildCow('standing');
buildCow('grazing');
buildCow('resting');
buildSheep('standing');
buildSheep('grazing');
