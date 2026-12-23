/**
 * Generates CC0 procedural UE5 Phase 1 Swiss agricultural & botanical meshes:
 *  1. SM_SwissHayBale.obj     — cylindrical rolled summer hay bale (Heuballen, 140cm dia x 125cm wide)
 *  2. SM_SwissVineyardRow.obj — terraced Swiss lake-slope vineyard trellis (Rebberg, 4.5m x 1.45m)
 *
 * Units: Unreal centimeters (Z-up, X-along-row, Y-lateral).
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
  addVert(x, y, z, u, v) {
    this.verts.push([x, y, z]);
    this.uvs.push([u, v]);
    return this.verts.length;
  }
  addTri(mat, a, b, c) {
    this.faces.push([mat, a, b, c]);
  }
  addQuad(mat, a, b, c, d) {
    this.faces.push([mat, a, b, c]);
    this.faces.push([mat, a, c, d]);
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

function buildHayBale() {
  const mb = new MeshBuilder();
  // Rolled hay bale lying on its side (axis along X, radius 70cm, length 128cm, bottom resting at Z=0)
  const r = 70;
  const halfLen = 64;
  const segs = 20;
  const ringL = [];
  const ringR = [];
  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    const ang = u * Math.PI * 2;
    const bump = 1 + 0.03 * Math.sin(ang * 7) + 0.02 * Math.cos(ang * 13);
    const y = Math.cos(ang) * r * bump;
    const z = r + Math.sin(ang) * r * bump * 0.96; // subtle gravity flatten
    ringL.push(mb.addVert(-halfLen, y, Math.max(0, z), u * 2.0, 0));
    ringR.push(mb.addVert(halfLen, y, Math.max(0, z), u * 2.0, 1));
  }
  for (let i = 0; i < segs; i++) {
    mb.addQuad('HayStraw', ringL[i], ringR[i], ringR[i + 1], ringL[i + 1]);
  }
  // End-cap swirl disks
  const cL = mb.addVert(-halfLen - 2.5, 0, r, 0.5, 0.5);
  const cR = mb.addVert(halfLen + 2.5, 0, r, 0.5, 0.5);
  for (let i = 0; i < segs; i++) {
    mb.addTri('HayStraw', cL, ringL[i + 1], ringL[i]);
    mb.addTri('HayStraw', cR, ringR[i], ringR[i + 1]);
  }
  // 2 subtle dark sisal baling twine bands wrapped around cylinder
  for (const bx of [-34, 34]) {
    const twL = [];
    const twR = [];
    for (let i = 0; i <= segs; i++) {
      const ang = (i / segs) * Math.PI * 2;
      const y = Math.cos(ang) * (r + 1.4);
      const z = r + Math.sin(ang) * (r + 1.4) * 0.96;
      twL.push(mb.addVert(bx - 1.5, y, Math.max(0, z), 0, 0));
      twR.push(mb.addVert(bx + 1.5, y, Math.max(0, z), 1, 1));
    }
    for (let i = 0; i < segs; i++) {
      mb.addQuad('HayTwine', twL[i], twR[i], twR[i + 1], twL[i + 1]);
    }
  }

  const outPath = path.join(OUT_DIR, 'SM_SwissHayBale.obj');
  fs.writeFileSync(outPath, mb.toObj('SM_SwissHayBale'), 'utf8');
  console.log(`[Phase1Props] Wrote ${outPath} (${mb.verts.length} verts, ${mb.faces.length} tris)`);
}

function buildVineyardRow() {
  const mb = new MeshBuilder();
  // 4.6 m terraced vineyard trellis row centered on origin along X (-230..+230 cm)
  // 3 weathered wooden stakes
  for (const sx of [-210, 0, 210]) {
    mb.addBox('VineWood', sx, 0, 74, 8, 8, 156);
  }
  // 2 horizontal wire/rail bands
  mb.addBox('VineWood', 0, 0, 58, 424, 2.2, 2.2);
  mb.addBox('VineWood', 0, 0, 118, 424, 2.2, 2.2);

  // 5 gnarled vine trunks rising to fruiting wire
  for (const vx of [-165, -82, 0, 82, 165]) {
    mb.addBox('VineWood', vx, 2, 34, 6.5, 6.5, 72);
  }

  // Organic scalloped leafy vine canopy hedge clumps along the trellis (multi-faceted boxes for natural silhouette)
  let seed = 918273;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 14; i++) {
    const cx = -198 + (i / 13) * 396 + (rnd() - 0.5) * 14;
    const cy = (rnd() - 0.5) * 18;
    const cz = 88 + (rnd() - 0.5) * 26;
    const sx = 46 + rnd() * 26;
    const sy = 44 + rnd() * 24;
    const sz = 48 + rnd() * 28;
    mb.addBox('VineLeaves', cx, cy, cz, sx, sy, sz);
  }

  const outPath = path.join(OUT_DIR, 'SM_SwissVineyardRow.obj');
  fs.writeFileSync(outPath, mb.toObj('SM_SwissVineyardRow'), 'utf8');
  console.log(`[Phase1Props] Wrote ${outPath} (${mb.verts.length} verts, ${mb.faces.length} tris)`);
}

buildHayBale();
buildVineyardRow();
