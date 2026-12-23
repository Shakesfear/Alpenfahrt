/**
 * Generates CC0 procedural UE5 Phase 4 atmospheric & sky-life meshes:
 *  1. SM_AlpineParaglider.obj — 9.4m curved 11-cell Alpine paraglider wing + pilot harness & suspension lines
 *  2. SM_FoehnLenticular.obj  — Aerodynamic double-convex Swiss Föhnfisch (Altocumulus lenticularis) cloud lens
 *
 * Units: Unreal centimeters (Z-up, +X forward).
 */
import fs from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.resolve('ue5/AlpenRideUE5/RawAssets/ProceduralMeshes');
fs.mkdirSync(OUT_DIR, { recursive: true });

class MeshBuilder {
  constructor() {
    this.verts = [];
    this.uvs = [];
    this.faces = [];
  }
  addVert(x, y, z, u = 0, v = 0) {
    this.verts.push([x, y, z]);
    this.uvs.push([u, v]);
    return this.verts.length;
  }
  addQuad(mat, a, b, c, d) {
    this.faces.push([mat, a, b, c]);
    this.faces.push([mat, a, c, d]);
  }
  addTri(mat, a, b, c) {
    this.faces.push([mat, a, b, c]);
  }
  addBox(mat, cx, cy, cz, sx, sy, sz) {
    const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
    const p = [
      [cx - hx, cy - hy, cz - hz], [cx + hx, cy - hy, cz - hz],
      [cx + hx, cy + hy, cz - hz], [cx - hx, cy + hy, cz - hz],
      [cx - hx, cy - hy, cz + hz], [cx + hx, cy - hy, cz + hz],
      [cx + hx, cy + hy, cz + hz], [cx - hx, cy + hy, cz + hz],
    ];
    const quads = [
      [4, 5, 6, 7], [1, 0, 3, 2],
      [0, 1, 5, 4], [2, 3, 7, 6],
      [1, 2, 6, 5], [3, 0, 4, 7],
    ];
    for (const [a, b, c, d] of quads) {
      const i0 = this.addVert(p[a][0], p[a][1], p[a][2], 0, 0);
      const i1 = this.addVert(p[b][0], p[b][1], p[b][2], 1, 0);
      const i2 = this.addVert(p[c][0], p[c][1], p[c][2], 1, 1);
      const i3 = this.addVert(p[d][0], p[d][1], p[d][2], 0, 1);
      this.addQuad(mat, i0, i1, i2, i3);
    }
  }
  addBeam(mat, p0, p1, r = 1.6) {
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const len = Math.hypot(dx, dy, dz) || 1;
    // Pick perpendicular basis
    const ux = -dy / len, uy = dx / len;
    const ul = Math.hypot(ux, uy) || 1;
    const nx = (ux / ul) * r, ny = (uy / ul) * r;
    const a0 = this.addVert(p0[0] - nx, p0[1] - ny, p0[2], 0, 0);
    const a1 = this.addVert(p0[0] + nx, p0[1] + ny, p0[2], 1, 0);
    const b1 = this.addVert(p1[0] + nx, p1[1] + ny, p1[2], 1, 1);
    const b0 = this.addVert(p1[0] - nx, p1[1] - ny, p1[2], 0, 1);
    this.addQuad(mat, a0, a1, b1, b0);
    this.addQuad(mat, a1, a0, b0, b1);
  }
  toObj(name) {
    const lines = [`# AlpenRide CC0 Procedural Mesh: ${name}`, `o ${name}`];
    for (const [x, y, z] of this.verts) lines.push(`v ${x.toFixed(2)} ${y.toFixed(2)} ${z.toFixed(2)}`);
    for (const [u, v] of this.uvs) lines.push(`vt ${u.toFixed(4)} ${v.toFixed(4)}`);
    let curMat = null;
    for (const [mat, a, b, c] of this.faces) {
      if (mat !== curMat) {
        lines.push(`usemtl ${mat}`);
        curMat = mat;
      }
      lines.push(`f ${a}/${a} ${b}/${b} ${c}/${c}`);
    }
    return lines.join('\n') + '\n';
  }
}

function buildParaglider() {
  const mb = new MeshBuilder();
  const spanSegs = 14;
  const chordSegs = 5;
  const halfSpan = 480; // 9.6m wingspan

  // Elliptical arched airfoil grid (top and bottom skin)
  const topGrid = [];
  const botGrid = [];
  for (let s = 0; s <= spanSegs; s++) {
    const t = (s / spanSegs) * 2 - 1; // -1 .. +1
    const y = t * halfSpan;
    const archAngle = t * 0.92;
    const zArch = (Math.cos(archAngle) - 1.0) * 225; // graceful downward curve toward wingtips
    const chord = 265 * Math.sqrt(Math.max(0.08, 1.0 - t * t * 0.86));
    const sweepX = -Math.abs(t) * Math.abs(t) * 65;

    const topRow = [], botRow = [];
    for (let c = 0; c <= chordSegs; c++) {
      const f = c / chordSegs; // 0 = leading edge (+X), 1 = trailing edge (-X)
      const x = sweepX + (0.5 - f) * chord;
      const thick = Math.sin(Math.pow(f, 0.72) * Math.PI) * 34 * (1.0 - Math.abs(t) * 0.35);
      const camber = Math.sin(f * Math.PI) * 14;
      topRow.push(mb.addVert(x, y, zArch + camber + thick, s / spanSegs, f));
      botRow.push(mb.addVert(x, y, zArch + camber - thick * 0.35, s / spanSegs, f));
    }
    topGrid.push(topRow);
    botGrid.push(botRow);
  }

  for (let s = 0; s < spanSegs; s++) {
    // Crisp Swiss canopy stripe design: main vibrant color + contrasting white leading-edge / center chevron
    for (let c = 0; c < chordSegs; c++) {
      const distCenter = Math.abs((s + 0.5) / spanSegs - 0.5);
      const isWhiteBand = (c === 1) || (distCenter < 0.08 && c >= 2 && c <= 3);
      const mat = isWhiteBand ? 'PGWingAccent' : 'PGWingMain';
      mb.addQuad(mat, topGrid[s][c], topGrid[s + 1][c], topGrid[s + 1][c + 1], topGrid[s][c + 1]);
      mb.addQuad(mat, botGrid[s][c + 1], botGrid[s + 1][c + 1], botGrid[s + 1][c], botGrid[s][c]);
    }
  }

  // Seated pilot cocoon harness hanging 465 cm beneath center canopy
  const pilotZ = -465;
  mb.addBox('PGHarness', -15, 0, pilotZ, 125, 48, 56);  // aerodynamic harness pod
  mb.addBox('PGHarness',  28, 0, pilotZ + 44, 34, 34, 38); // helmeted pilot torso/head
  mb.addBox('PGWingAccent', 36, 0, pilotZ + 62, 26, 24, 24); // bright helmet

  // 6 pairs of slender suspension riser lines connecting wing to harness
  const lineFracs = [-0.78, -0.46, -0.18, 0.18, 0.46, 0.78];
  for (const lf of lineFracs) {
    const ly = lf * halfSpan;
    const lz = (Math.cos(lf * 0.92) - 1.0) * 225 - 6;
    const lx = -Math.abs(lf) * Math.abs(lf) * 65;
    mb.addBeam('PGLines', [lx + 45, ly, lz], [8, lf > 0 ? 18 : -18, pilotZ + 28], 1.8);
    mb.addBeam('PGLines', [lx - 45, ly, lz], [-16, lf > 0 ? 18 : -18, pilotZ + 24], 1.8);
  }

  return mb.toObj('SM_AlpineParaglider');
}

function buildFoehnLenticular() {
  const mb = new MeshBuilder();
  // Smooth layered double-convex almond lens (Altocumulus lenticularis / Föhnfisch)
  // Radius X = 1200 cm, Y = 420 cm, Z = 95 cm (scaled 20-45x in sky)
  const rings = 7;
  const segs = 24;
  const topRings = [];
  const botRings = [];

  const cTop = mb.addVert(0, 0, 96, 0.5, 0.5);
  const cBot = mb.addVert(0, 0, -28, 0.5, 0.5);

  for (let r = 1; r <= rings; r++) {
    const rf = r / rings; // 0..1
    const rx = 1250 * rf;
    const ry = 410 * rf;
    // Double-stacked lenticular ridge profile
    const dome = Math.pow(Math.max(0, 1 - rf * rf), 1.35);
    const stepWave = 1.0 + 0.14 * Math.sin(rf * Math.PI * 3.0);
    const zTop = dome * 96 * stepWave;
    const zBot = -dome * 28;
    const tRing = [], bRing = [];
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const u = 0.5 + ca * rf * 0.5;
      const v = 0.5 + sa * rf * 0.5;
      tRing.push(mb.addVert(ca * rx, sa * ry, zTop, u, v));
      bRing.push(mb.addVert(ca * rx, sa * ry, zBot, u, v));
    }
    topRings.push(tRing);
    botRings.push(bRing);
  }

  for (let s = 0; s < segs; s++) {
    const n = (s + 1) % segs;
    mb.addTri('LenticularCloud', cTop, topRings[0][s], topRings[0][n]);
    mb.addTri('LenticularCloud', cBot, botRings[0][n], botRings[0][s]);
  }
  for (let r = 0; r < rings - 1; r++) {
    for (let s = 0; s < segs; s++) {
      const n = (s + 1) % segs;
      mb.addQuad('LenticularCloud', topRings[r][s], topRings[r + 1][s], topRings[r + 1][n], topRings[r][n]);
      mb.addQuad('LenticularCloud', botRings[r][n], botRings[r + 1][n], botRings[r + 1][s], botRings[r][s]);
    }
  }
  return mb.toObj('SM_FoehnLenticular');
}

const files = [
  ['SM_AlpineParaglider.obj', buildParaglider()],
  ['SM_FoehnLenticular.obj',  buildFoehnLenticular()],
];

for (const [f, content] of files) {
  const out = path.join(OUT_DIR, f);
  fs.writeFileSync(out, content, 'utf8');
  console.log(`Wrote ${out} (${(Buffer.byteLength(content) / 1024).toFixed(1)} KB)`);
}
