/**
 * Generates CC0 procedural UE5 Phase 2 Swiss lake watercraft meshes:
 *  1. SM_SwissSailboat.obj    — 7.6m Swiss lake sailboat (white hull, navy stripe, teak deck, mast, billowing sails)
 *  2. SM_SwissLakeSteamer.obj — 34m Zürichsee / Vierwaldstättersee white passenger Kursschiff steamer
 *
 * Units: Unreal centimeters (Z-up, +X bow/forward, +Y starboard). Waterline sits at Z = 0.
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

function buildSailboat() {
  const mb = new MeshBuilder();
  // Tapered hull profile along X from stern (-340 cm) to pointed bow (+420 cm)
  const stations = [
    { x: -340, w: 92, zBot: -30, zTop: 68 },
    { x: -160, w: 124, zBot: -45, zTop: 72 },
    { x: 40,   w: 118, zBot: -42, zTop: 78 },
    { x: 240,  w: 68,  zBot: -28, zTop: 88 },
    { x: 420,  w: 4,   zBot: 0,   zTop: 102 },
  ];
  const rings = stations.map((s) => ({
    bL: mb.addVert(s.x, -s.w * 0.55, s.zBot),
    bR: mb.addVert(s.x,  s.w * 0.55, s.zBot),
    tL: mb.addVert(s.x, -s.w, s.zTop),
    tR: mb.addVert(s.x,  s.w, s.zTop),
  }));
  for (let i = 0; i < rings.length - 1; i++) {
    const a = rings[i], b = rings[i + 1];
    mb.addQuad('BoatHullWhite', a.bL, a.tL, b.tL, b.bL);
    mb.addQuad('BoatHullWhite', a.tR, a.bR, b.bR, b.tR);
    mb.addQuad('BoatTeakDeck', a.tL, a.tR, b.tR, b.tL);
  }
  // Transom & cabin coachroof
  mb.addQuad('BoatHullWhite', rings[0].bL, rings[0].bR, rings[0].tR, rings[0].tL);
  mb.addBox('BoatHullWhite', -20, 0, 102, 240, 136, 48);
  mb.addBox('BoatGlassDark', 30, 0, 110, 140, 142, 22);
  mb.addBox('BoatNavyStripe', 20, 0, 22, 660, 232, 16);

  // Mast + boom
  mb.addBox('BoatNavyStripe', 45, 0, 520, 14, 14, 880);
  mb.addBox('BoatNavyStripe', -110, 10, 195, 310, 10, 12);

  // Billowing white triangular mainsail (slight starboard curve Y > 0 for natural wind belly!)
  const mGrid = [];
  for (let zi = 0; zi <= 6; zi++) {
    const v = zi / 6;
    const z = 200 + v * 735;
    const chord = (1 - v) * 320 + 18;
    const belly = Math.sin(v * Math.PI) * 38;
    const iFront = mb.addVert(42, 4, z, 0, v);
    const iMid   = mb.addVert(42 - chord * 0.5, belly + 16, z, 0.5, v);
    const iBack  = mb.addVert(42 - chord, 14, z, 1, v);
    mGrid.push([iFront, iMid, iBack]);
  }
  for (let zi = 0; zi < 6; zi++) {
    mb.addQuad('BoatSailWhite', mGrid[zi][0], mGrid[zi][1], mGrid[zi + 1][1], mGrid[zi + 1][0]);
    mb.addQuad('BoatSailWhite', mGrid[zi][1], mGrid[zi][2], mGrid[zi + 1][2], mGrid[zi + 1][1]);
    // Back face so visible from both sides cleanly
    mb.addQuad('BoatSailWhite', mGrid[zi][1], mGrid[zi][0], mGrid[zi + 1][0], mGrid[zi + 1][1]);
    mb.addQuad('BoatSailWhite', mGrid[zi][2], mGrid[zi][1], mGrid[zi + 1][1], mGrid[zi + 1][2]);
  }

  // Forward foresail / jib
  const jGrid = [];
  for (let zi = 0; zi <= 5; zi++) {
    const v = zi / 5;
    const z = 135 + v * 660;
    const bowX = 410 - v * 355;
    const aftX = 75 - v * 20;
    const belly = Math.sin(v * Math.PI) * 30;
    const iBow = mb.addVert(bowX, 0, z, 0, v);
    const iMid = mb.addVert((bowX + aftX) * 0.5, belly + 12, z, 0.5, v);
    const iAft = mb.addVert(aftX, 18 * (1 - v) + 4, z, 1, v);
    jGrid.push([iBow, iMid, iAft]);
  }
  for (let zi = 0; zi < 5; zi++) {
    mb.addQuad('BoatSailWhite', jGrid[zi][0], jGrid[zi][1], jGrid[zi + 1][1], jGrid[zi + 1][0]);
    mb.addQuad('BoatSailWhite', jGrid[zi][1], jGrid[zi][2], jGrid[zi + 1][2], jGrid[zi + 1][1]);
    mb.addQuad('BoatSailWhite', jGrid[zi][1], jGrid[zi][0], jGrid[zi + 1][0], jGrid[zi + 1][1]);
    mb.addQuad('BoatSailWhite', jGrid[zi][2], jGrid[zi][1], jGrid[zi + 1][1], jGrid[zi + 1][2]);
  }

  const outPath = path.join(OUT_DIR, 'SM_SwissSailboat.obj');
  fs.writeFileSync(outPath, mb.toObj('SM_SwissSailboat'), 'utf8');
  console.log(`[Phase2Water] Wrote ${outPath} (${mb.verts.length} verts, ${mb.faces.length} tris)`);
}

function buildLakeSteamer() {
  const mb = new MeshBuilder();
  // Classic 34 m Swiss Kursschiff passenger vessel (X: -1650..+1750 cm, beam ~660 cm)
  const hullStations = [
    { x: -1650, w: 230, zBot: -80, zTop: 155 },
    { x: -1100, w: 325, zBot: -110, zTop: 165 },
    { x:  400,  w: 330, zBot: -110, zTop: 170 },
    { x: 1200,  w: 225, zBot: -85, zTop: 185 },
    { x: 1750,  w: 14,  zBot: -15, zTop: 215 },
  ];
  const hRings = hullStations.map((s) => ({
    bL: mb.addVert(s.x, -s.w * 0.78, s.zBot),
    bR: mb.addVert(s.x,  s.w * 0.78, s.zBot),
    tL: mb.addVert(s.x, -s.w, s.zTop),
    tR: mb.addVert(s.x,  s.w, s.zTop),
  }));
  for (let i = 0; i < hRings.length - 1; i++) {
    const a = hRings[i], b = hRings[i + 1];
    mb.addQuad('BoatHullWhite', a.bL, a.tL, b.tL, b.bL);
    mb.addQuad('BoatHullWhite', a.tR, a.bR, b.bR, b.tR);
    mb.addQuad('BoatTeakDeck', a.tL, a.tR, b.tR, b.tL);
  }
  mb.addQuad('BoatHullWhite', hRings[0].bL, hRings[0].bR, hRings[0].tR, hRings[0].tL);
  // Navy waterline stripe
  mb.addBox('BoatNavyStripe', 0, 0, 42, 3100, 650, 42);

  // Main deck saloon + panoramic windows
  mb.addBox('BoatHullWhite', -80, 0, 290, 2350, 560, 230);
  mb.addBox('BoatGlassDark', -60, 0, 310, 2200, 575, 115);

  // Upper promenade deck + wheelhouse bridge
  mb.addBox('BoatHullWhite', -160, 0, 495, 1850, 490, 190);
  mb.addBox('BoatGlassDark', -140, 0, 515, 1680, 505, 95);
  mb.addBox('BoatHullWhite', 680, 0, 560, 380, 360, 175);
  mb.addBox('BoatGlassDark', 760, 0, 585, 250, 375, 85);

  // Classic yellow & Swiss-red funnel
  mb.addBox('BoatFunnelYellow', 180, 0, 740, 175, 145, 340);
  mb.addBox('BoatSwissRed', 180, 0, 880, 182, 152, 65);

  // Stern flagstaff & Swiss red pennant
  mb.addBox('BoatNavyStripe', -1540, 0, 330, 12, 12, 360);
  mb.addBox('BoatSwissRed', -1605, 0, 460, 130, 10, 90);

  const outPath = path.join(OUT_DIR, 'SM_SwissLakeSteamer.obj');
  fs.writeFileSync(outPath, mb.toObj('SM_SwissLakeSteamer'), 'utf8');
  console.log(`[Phase2Water] Wrote ${outPath} (${mb.verts.length} verts, ${mb.faces.length} tris)`);
}

buildSailboat();
buildLakeSteamer();
