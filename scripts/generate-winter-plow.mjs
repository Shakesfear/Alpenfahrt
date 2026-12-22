/**
 * Generates SM_SwissSnowplow.obj — authentic Swiss communal/cantonal orange winter snowplow truck
 * (Schneepflug) with angled front plow blade, cab, windshield, salt spreader hopper, tires, headlights,
 * taillights, and dual amber roof warning beacons.
 *
 * UE5 cm convention: +X = forward, +Y = right, +Z = up (tires planted flush at Z = 0).
 */
import fs from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.resolve('ue5/AlpenRideUE5/RawAssets/ProceduralMeshes');
fs.mkdirSync(OUT_DIR, { recursive: true });

class MeshBuilder {
  constructor(name) {
    this.name = name;
    this.verts = [];
    this.uvs = [];
    this.faces = [];
  }
  addVert(x, y, z, u = 0, v = 0) {
    this.verts.push([x, y, z]);
    this.uvs.push([u, v]);
    return this.verts.length - 1;
  }
  addTri(mat, a, b, c) { this.faces.push({ mat, idx: [a, b, c] }); }
  addQuad(mat, a, b, c, d) { this.addTri(mat, a, b, c); this.addTri(mat, a, c, d); }
  addBox(mat, cx, cy, cz, hx, hy, hz) {
    const x0 = cx - hx, x1 = cx + hx, y0 = cy - hy, y1 = cy + hy, z0 = cz - hz, z1 = cz + hz;
    const p = [
      this.addVert(x0, y0, z0, 0, 0), this.addVert(x1, y0, z0, 1, 0),
      this.addVert(x1, y1, z0, 1, 1), this.addVert(x0, y1, z0, 0, 1),
      this.addVert(x0, y0, z1, 0, 0), this.addVert(x1, y0, z1, 1, 0),
      this.addVert(x1, y1, z1, 1, 1), this.addVert(x0, y1, z1, 0, 1),
    ];
    this.addQuad(mat, p[4], p[5], p[6], p[7]);
    this.addQuad(mat, p[3], p[2], p[1], p[0]);
    this.addQuad(mat, p[1], p[2], p[6], p[5]);
    this.addQuad(mat, p[3], p[0], p[4], p[7]);
    this.addQuad(mat, p[2], p[3], p[7], p[6]);
    this.addQuad(mat, p[0], p[1], p[5], p[4]);
  }
  addWheel(matTire, matRim, cx, cy, cz, r, halfW, segs = 14) {
    const l0 = [], l1 = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const vx = cx + Math.cos(a) * r, vz = cz + Math.sin(a) * r;
      l0.push(this.addVert(vx, cy - halfW, vz, i / segs, 0));
      l1.push(this.addVert(vx, cy + halfW, vz, i / segs, 1));
    }
    const c0 = this.addVert(cx, cy - halfW, cz, 0.5, 0.5);
    const c1 = this.addVert(cx, cy + halfW, cz, 0.5, 0.5);
    for (let i = 0; i < segs; i++) {
      const n = (i + 1) % segs;
      this.addQuad(matTire, l0[i], l1[i], l1[n], l0[n]);
      this.addTri(matRim, l0[n], l0[i], c0);
      this.addTri(matRim, l1[i], l1[n], c1);
    }
  }
  addPlowBlade() {
    // Angled curved steel snowplow blade pushing snow right (+Y rear-swept!)
    const segsY = 6;
    const segsZ = 4;
    const gridF = [];
    const gridB = [];
    for (let j = 0; j <= segsZ; j++) {
      const tz = j / segsZ;
      const z = 8 + tz * 108;
      // Classic concave curve scooping forward at top & bottom
      const curveX = Math.sin(tz * Math.PI) * -16 + tz * 10;
      const rowF = [], rowB = [];
      for (let i = 0; i <= segsY; i++) {
        const ty = i / segsY;
        const y = -152 + ty * 304;
        // Angle blade so left (-Y) leads forward (+X) pushing snow off right edge (+Y)
        const angleX = 335 - ty * 58 + curveX;
        rowF.push(this.addVert(angleX + 5, y, z, ty, tz));
        rowB.push(this.addVert(angleX - 5, y, z, ty, tz));
      }
      gridF.push(rowF);
      gridB.push(rowB);
    }
    for (let j = 0; j < segsZ; j++) {
      for (let i = 0; i < segsY; i++) {
        const mat = j === 0 ? 'PlowDark' : 'PlowOrange';
        this.addQuad(mat, gridF[j][i], gridF[j][i + 1], gridF[j + 1][i + 1], gridF[j + 1][i]);
        this.addQuad('PlowDark', gridB[j][i + 1], gridB[j][i], gridB[j + 1][i], gridB[j + 1][i + 1]);
      }
    }
    // Top white/red safety stripe lip & hydraulic mounting arms
    this.addBox('PlowDark', 268, -45, 58, 42, 8, 8);
    this.addBox('PlowDark', 268, 45, 58, 42, 8, 8);
    // Tall orange side marker flags on plow wing tips
    this.addBox('PlowWhite', 340, -148, 138, 2.5, 2.5, 28);
    this.addBox('PlowWhite', 282, 148, 138, 2.5, 2.5, 28);
  }
  writeObj(filename) {
    const out = [`# ${this.name}`, `o ${this.name}`];
    for (const [x, y, z] of this.verts) out.push(`v ${x.toFixed(3)} ${y.toFixed(3)} ${z.toFixed(3)}`);
    for (const [u, v] of this.uvs) out.push(`vt ${u.toFixed(4)} ${v.toFixed(4)}`);
    const byMat = new Map();
    for (const f of this.faces) {
      if (!byMat.has(f.mat)) byMat.set(f.mat, []);
      byMat.get(f.mat).push(f.idx);
    }
    for (const [mat, tris] of byMat.entries()) {
      out.push(`usemtl ${mat}`);
      for (const [a, b, c] of tris) out.push(`f ${a + 1}/${a + 1} ${b + 1}/${b + 1} ${c + 1}/${c + 1}`);
    }
    const full = path.join(OUT_DIR, filename);
    fs.writeFileSync(full, out.join('\n') + '\n', 'utf8');
    console.log(`[WinterHW] Wrote ${full} (${this.verts.length} verts, ${this.faces.length} tris, ${byMat.size} mats)`);
  }
}

const m = new MeshBuilder('SM_SwissSnowplow');
// Chassis frame rails
m.addBox('PlowDark', -15, 0, 74, 290, 92, 22);
// European flat-nose municipal truck cab (+X)
m.addBox('PlowOrange', 155, 0, 178, 108, 118, 102);
// Dark recessed windshield & side cab windows
m.addBox('PlowGlass', 263, 0, 218, 3.0, 104, 42);
m.addBox('PlowGlass', 162, -119, 218, 72, 2.5, 38);
m.addBox('PlowGlass', 162, 119, 218, 72, 2.5, 38);
// Radiator grille, steel front bumper, Swiss license band
m.addBox('PlowDark', 264, 0, 126, 4.0, 88, 28);
m.addBox('PlowDark', 268, 0, 80, 12, 122, 14);
// Rear dump bed + tapered salt/grit spreader hopper
m.addBox('PlowOrange', -135, 0, 134, 175, 118, 42);
m.addBox('PlowMetal', -135, 0, 204, 155, 98, 36);
m.addBox('PlowDark', -316, 0, 118, 14, 72, 34); // Rear spreader chute
// Headlights, upper plow lights, taillights & dual flashing amber beacons
for (const sy of [-88, 88]) {
  m.addBox('PlowHeadlight', 267, sy, 108, 3.0, 16, 10);
  m.addBox('PlowHeadlight', 264, sy, 198, 3.0, 12, 9); // High plow-clearing lamps
  m.addBox('PlowTaillight', -311, sy, 104, 3.0, 18, 10);
}
m.addBox('PlowBeacon', 175, -72, 294, 11, 11, 14);
m.addBox('PlowBeacon', 175, 72, 294, 11, 11, 14);
// Roof beacon mounting bar
m.addBox('PlowDark', 175, 0, 282, 9, 92, 4);
// Four heavy snow-tread truck wheels (r=54 cm, Z=54 cm -> flush at Z=0!)
m.addWheel('PlowDark', 'PlowMetal', 160, -112, 54, 54, 18, 14);
m.addWheel('PlowDark', 'PlowMetal', 160, 112, 54, 54, 18, 14);
m.addWheel('PlowDark', 'PlowMetal', -185, -112, 54, 54, 24, 14);
m.addWheel('PlowDark', 'PlowMetal', -185, 112, 54, 54, 24, 14);
// Iconic angled front snowplow blade
m.addPlowBlade();

m.writeObj('SM_SwissSnowplow.obj');
