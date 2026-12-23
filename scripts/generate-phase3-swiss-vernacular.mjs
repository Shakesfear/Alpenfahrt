/**
 * Generates CC0 procedural UE5 Phase 3 Swiss vernacular architectural & roadside meshes:
 *  1. SM_SwissVillageFountain.obj — Traditional carved Swiss granite Dorfbrunnen + bronze spout + water basin
 *  2. SM_SwissPostAutoShelter.obj — Swiss PostAuto Haltestelle glass shelter + yellow roof band + H-totem
 *  3. SM_SwissWanderwegPost.obj   — Galvanized signpost with Swiss yellow Wanderweg & red-white-red fingerboards
 *  4. SM_SwissOrtstafelSign.obj   — Twin-post blue Swiss cantonal village entry Ortstafel sign
 *  5. SM_SwissMaiensassBarn.obj   — Weathered larch-timber Alpine mountain hay barn (Maiensäss) on stone plinth
 *
 * Units: Unreal centimeters (Z-up, ground at Z = 0, front faces +X).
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
  addBox(mat, cx, cy, cz, sx, sy, sz, yawRad = 0) {
    const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
    const ca = Math.cos(yawRad), sa = Math.sin(yawRad);
    const local = [
      [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
      [-hx, -hy,  hz], [hx, -hy,  hz], [hx, hy,  hz], [-hx, hy,  hz],
    ];
    const p = local.map(([lx, ly, lz]) => [
      cx + lx * ca - ly * sa,
      cy + lx * sa + ly * ca,
      cz + lz,
    ]);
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
  addCylinder(mat, cx, cy, zBot, zTop, radBot, radTop, segs = 10) {
    const bot = [], top = [];
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const u = i / segs;
      bot.push(this.addVert(cx + Math.cos(a) * radBot, cy + Math.sin(a) * radBot, zBot, u, 0));
      top.push(this.addVert(cx + Math.cos(a) * radTop, cy + Math.sin(a) * radTop, zTop, u, 1));
    }
    const cTop = this.addVert(cx, cy, zTop, 0.5, 0.5);
    const cBot = this.addVert(cx, cy, zBot, 0.5, 0.5);
    for (let i = 0; i < segs; i++) {
      const n = (i + 1) % segs;
      this.addQuad(mat, bot[i], bot[n], top[n], top[i]);
      this.addTri(mat, cTop, top[i], top[n]);
      this.addTri(mat, cBot, bot[n], bot[i]);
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

function buildVillageFountain() {
  const mb = new MeshBuilder();
  // Carved Swiss granite plinth & trough (front faces +X, elongated along Y)
  mb.addBox('FountainGranite', 0, 0, 6, 138, 242, 16);
  // Trough bottom + 4 granite walls creating deep hollowed basin
  mb.addBox('FountainGranite', 0, 0, 26, 114, 214, 24);
  mb.addBox('FountainGranite', 50, 0, 56, 16, 214, 58);   // front wall
  mb.addBox('FountainGranite', -50, 0, 56, 16, 214, 58);  // back wall
  mb.addBox('FountainGranite', 0, -99, 56, 114, 16, 58);  // left wall
  mb.addBox('FountainGranite', 0, 99, 56, 114, 16, 58);   // right wall
  // Bevelled coping lip around rim
  mb.addBox('FountainGranite', 50, 0, 87, 20, 222, 8);
  mb.addBox('FountainGranite', -50, 0, 87, 20, 222, 8);
  mb.addBox('FountainGranite', 0, -99, 87, 122, 20, 8);
  mb.addBox('FountainGranite', 0, 99, 87, 122, 20, 8);

  // Sparkling basin water surface
  mb.addBox('FountainWater', 0, 0, 74, 86, 184, 6);

  // Classic fluted Swiss granite pillar (Brunnenstock) at back-center of trough
  mb.addBox('FountainGranite', -54, 0, 122, 34, 34, 216);
  mb.addBox('FountainGranite', -54, 0, 234, 44, 44, 14); // capital cornice
  mb.addCylinder('FountainGranite', -54, 0, 241, 268, 16, 6, 8); // carved finial
  mb.addCylinder('FountainBronze', -54, 0, 266, 282, 5, 2, 8);   // bronze knob

  // Bronze spout pipe + falling arched water stream into trough
  mb.addBox('FountainBronze', -26, 0, 148, 38, 6, 6);
  mb.addBox('FountainBronze', -36, 0, 148, 8, 14, 14);
  for (let s = 0; s < 5; s++) {
    const t0 = s / 5, t1 = (s + 1) / 5;
    const x0 = -7 + t0 * 24, z0 = 148 - t0 * t0 * 74;
    const x1 = -7 + t1 * 24, z1 = 148 - t1 * t1 * 74;
    const i0 = mb.addVert(x0, -2.5, z0, 0, t0);
    const i1 = mb.addVert(x0,  2.5, z0, 1, t0);
    const i2 = mb.addVert(x1,  2.5, z1, 1, t1);
    const i3 = mb.addVert(x1, -2.5, z1, 0, t1);
    mb.addQuad('FountainWater', i0, i1, i2, i3);
    mb.addQuad('FountainWater', i1, i0, i3, i2);
  }
  return mb.toObj('SM_SwissVillageFountain');
}

function buildPostAutoShelter() {
  const mb = new MeshBuilder();
  // Front opens toward +X (road side). Back wall at X = -72, canopy spans Y = [-165..+165]
  // Concrete curb pad
  mb.addBox('ShelterAnthracite', 0, 0, 4, 170, 355, 10);
  // 4 anthracite steel posts
  mb.addBox('ShelterAnthracite', -72, -155, 122, 10, 10, 236);
  mb.addBox('ShelterAnthracite', -72,    0, 122, 10, 10, 236);
  mb.addBox('ShelterAnthracite', -72,  155, 122, 10, 10, 236);
  mb.addBox('ShelterAnthracite',  55, -155, 122, 10, 10, 236);
  mb.addBox('ShelterAnthracite',  55,  155, 122, 10, 10, 236);

  // Back & side glass windbreak panes
  mb.addBox('ShelterGlass', -72, -77, 126, 3, 144, 198);
  mb.addBox('ShelterGlass', -72,  77, 126, 3, 144, 198);
  mb.addBox('ShelterGlass',  -8, -155, 126, 118, 3, 198);
  mb.addBox('ShelterGlass',  -8,  155, 126, 118, 3, 198);

  // Roof deck + unmistakable Swiss PostAuto golden-yellow fascia band!
  mb.addBox('ShelterAnthracite', -4, 0, 248, 168, 344, 12);
  mb.addBox('ShelterPostYellow',  81, 0, 246, 8, 344, 24);  // front bright PostAuto yellow fascia!
  mb.addBox('ShelterPostYellow', -4, -173, 246, 168, 6, 24);
  mb.addBox('ShelterPostYellow', -4,  173, 246, 168, 6, 24);
  mb.addBox('ShelterAnthracite',  86, 0, 250, 3, 160, 8);   // dark PostAuto accent band

  // Wooden commuter bench & white timetable case
  mb.addBox('ShelterWood', -38, 0, 48, 42, 220, 7);
  mb.addBox('ShelterAnthracite', -38, -88, 25, 36, 8, 42);
  mb.addBox('ShelterAnthracite', -38,  88, 25, 36, 8, 42);
  mb.addBox('ShelterWhite', -66, 92, 148, 6, 68, 86);
  mb.addBox('ShelterPostYellow', -65, 92, 186, 7, 68, 14);

  // Iconic standalone yellow Swiss PostAuto Haltestelle totem pole at Y = +205
  mb.addCylinder('ShelterAnthracite', 25, 208, 0, 255, 4.5, 4.5, 8);
  mb.addBox('ShelterPostYellow', 25, 208, 242, 8, 46, 46);  // square yellow bus stop sign
  mb.addBox('ShelterAnthracite', 25, 208, 242, 10, 22, 28); // bold H emblem silhouette
  mb.addBox('ShelterWhite', 25, 208, 184, 7, 30, 52);       // white timetable panel on pole

  return mb.toObj('SM_SwissPostAutoShelter');
}

function buildWanderwegPost() {
  const mb = new MeshBuilder();
  // Classic Swiss galvanized steel pole (248 cm) + base collar
  mb.addCylinder('WanderPoleMetal', 0, 0, -10, 248, 4.0, 3.8, 8);
  mb.addCylinder('WanderPoleMetal', 0, 0, 246, 253, 4.6, 4.6, 8);

  // Helper: pointed Swiss Wanderweg fingerboard blade pointing along local +Y
  const addFingerboard = (z, yawRad, isMountain) => {
    const ca = Math.cos(yawRad), sa = Math.sin(yawRad);
    const rot = (lx, ly, lz) => [lx * ca - ly * sa, lx * sa + ly * ca, z + lz];
    // Main yellow blade: y = 4..62 cm, height 16 cm, thickness 2.4 cm
    mb.addBox('WanderYellow', rot(0, 33, 0)[0], rot(0, 33, 0)[1], z, 2.4, 58, 15.5, yawRad);
    // Pointed tip (y = 62..78 cm): yellow for standard Wanderweg, white-red-white for Bergwanderweg!
    const tipMat = isMountain ? 'WanderRedTip' : 'WanderYellow';
    const baseTip = isMountain ? 'WanderWhite' : 'WanderYellow';
    mb.addBox(baseTip, rot(0, 64, 0)[0], rot(0, 64, 0)[1], z, 2.5, 6, 15.5, yawRad);
    // Tapered triangular arrow point
    const pL0 = rot(-1.3, 67, -7.7), pL1 = rot(-1.3, 67, 7.7), pLP = rot(-1.3, 81, 0);
    const pR0 = rot( 1.3, 67, -7.7), pR1 = rot( 1.3, 67, 7.7), pRP = rot( 1.3, 81, 0);
    const l0 = mb.addVert(...pL0, 0, 0), l1 = mb.addVert(...pL1, 0, 1), lp = mb.addVert(...pLP, 1, 0.5);
    const r0 = mb.addVert(...pR0, 0, 0), r1 = mb.addVert(...pR1, 0, 1), rp = mb.addVert(...pRP, 1, 0.5);
    mb.addTri(tipMat, l0, lp, l1);
    mb.addTri(tipMat, r0, r1, rp);
    mb.addQuad(tipMat, l1, lp, rp, r1);
    mb.addQuad(tipMat, r0, rp, lp, l0);
  };

  addFingerboard(232, 0.28, false);          // Classic yellow Wanderweg right
  addFingerboard(212, Math.PI - 0.35, true); // Bergwanderweg red-white-red left
  addFingerboard(192, 1.48, false);          // Third trail direction toward hillside

  return mb.toObj('SM_SwissWanderwegPost');
}

function buildOrtstafelSign() {
  const mb = new MeshBuilder();
  // Front faces +X (toward oncoming cyclist). Twin galvanized steel posts.
  mb.addCylinder('OrtsMetal', 0, -52, -12, 232, 3.8, 3.8, 8);
  mb.addCylinder('OrtsMetal', 0,  52, -12, 232, 3.8, 3.8, 8);
  // Crisp white outer border frame (142 cm wide x 72 cm tall)
  mb.addBox('OrtsWhite', 3.5, 0, 198, 4.0, 144, 74);
  // Iconic Swiss Hauptstrasse cobalt-blue village face
  mb.addBox('OrtsBlue',  4.5, 0, 198, 3.2, 134, 64);
  // Subtle Swiss cantonal crest shield (top-left on front face) + crisp white place-name bar motif
  mb.addBox('OrtsSwissRed', 5.4, -46, 206, 2.2, 18, 22);
  mb.addBox('OrtsWhite',    5.9, -46, 206, 1.8, 10, 3.2);
  mb.addBox('OrtsWhite',    5.9, -46, 206, 1.8, 3.2, 10);
  // High-contrast white town name lettering silhouette bars (cleanly readable at cycling speed!)
  mb.addBox('OrtsWhite', 5.6, 12, 205, 1.8, 78, 12);
  mb.addBox('OrtsWhite', 5.6,  2, 184, 1.8, 56, 7);

  return mb.toObj('SM_SwissOrtstafelSign');
}

function buildMaiensassBarn() {
  const mb = new MeshBuilder();
  // Classic Swiss Alpine pasture timber hay barn (Maiensäss / Heuschober): 560 x 420 x 430 cm
  // 1. Dry-stone cellar plinth (extends -65 cm below origin for clean slope grounding!)
  mb.addBox('BarnStone', 0, 0, 15, 550, 410, 160);
  // 2. Horizontal dark weathered larch timber walls above stone base (Z = 95..290)
  mb.addBox('BarnLarchTimber', 0, 0, 192, 540, 400, 196);
  // Protruding corner log notches (Blockbau craftsmanship)
  for (let bz = 112; bz <= 272; bz += 32) {
    mb.addBox('BarnLarchTimber', 0, -206, bz, 578, 14, 16);
    mb.addBox('BarnLarchTimber', 0,  206, bz, 578, 14, 16);
    mb.addBox('BarnLarchTimber', -276, 0, bz, 14, 438, 16);
    mb.addBox('BarnLarchTimber',  276, 0, bz, 14, 438, 16);
  }
  // 3. Gable wall triangles (front X = +270, back X = -270, ridge along X at Z = 435)
  const addGable = (x, flip) => {
    const a = mb.addVert(x, -200, 290, 0, 0);
    const b = mb.addVert(x,  200, 290, 1, 0);
    const c = mb.addVert(x,    0, 430, 0.5, 1);
    if (flip) mb.addTri('BarnLarchTimber', a, c, b);
    else mb.addTri('BarnLarchTimber', a, b, c);
  };
  addGable(270, false);
  addGable(-270, true);

  // 4. Deep overhanging pitched shingle roof slopes (left & right of ridge along X)
  const addRoofSlope = (sideSign) => {
    const x0 = -335, x1 = 335;
    const yTop = 0, zTop = 442;
    const yBot = sideSign * 265, zBot = 266;
    const thick = 16;
    const t0 = mb.addVert(x0, yTop, zTop, 0, 0);
    const t1 = mb.addVert(x1, yTop, zTop, 3, 0);
    const b1 = mb.addVert(x1, yBot, zBot, 3, 2);
    const b0 = mb.addVert(x0, yBot, zBot, 0, 2);
    const u0 = mb.addVert(x0, yTop, zTop - thick, 0, 0);
    const u1 = mb.addVert(x1, yTop, zTop - thick, 3, 0);
    const v1 = mb.addVert(x1, yBot, zBot - thick, 3, 2);
    const v0 = mb.addVert(x0, yBot, zBot - thick, 0, 2);
    if (sideSign > 0) {
      mb.addQuad('BarnRoofShingle', t0, t1, b1, b0);
      mb.addQuad('BarnLarchTimber', u0, v0, v1, u1);
      mb.addQuad('BarnRoofShingle', b0, b1, v1, v0);
    } else {
      mb.addQuad('BarnRoofShingle', t0, b0, b1, t1);
      mb.addQuad('BarnLarchTimber', u0, u1, v1, v0);
      mb.addQuad('BarnRoofShingle', b0, v0, v1, b1);
    }
  };
  addRoofSlope(1);
  addRoofSlope(-1);
  // Roof ridge beam
  mb.addBox('BarnRoofShingle', 0, 0, 444, 676, 22, 16);

  // 5. Recessed wooden barn doorway + hayloft shutter opening on +X front
  mb.addBox('BarnDarkRecess', 273, 0, 178, 12, 128, 152);
  mb.addBox('BarnDarkRecess', 273, 0, 338, 10, 72, 68);
  mb.addBox('BarnLarchTimber', 278, -68, 178, 10, 12, 160);
  mb.addBox('BarnLarchTimber', 278,  68, 178, 10, 12, 160);

  return mb.toObj('SM_SwissMaiensassBarn');
}

const assets = [
  ['SM_SwissVillageFountain.obj', buildVillageFountain()],
  ['SM_SwissPostAutoShelter.obj', buildPostAutoShelter()],
  ['SM_SwissWanderwegPost.obj',   buildWanderwegPost()],
  ['SM_SwissOrtstafelSign.obj',   buildOrtstafelSign()],
  ['SM_SwissMaiensassBarn.obj',   buildMaiensassBarn()],
];

for (const [file, obj] of assets) {
  const out = path.join(OUT_DIR, file);
  fs.writeFileSync(out, obj, 'utf8');
  console.log(`Wrote ${out} (${(Buffer.byteLength(obj) / 1024).toFixed(1)} KB)`);
}
