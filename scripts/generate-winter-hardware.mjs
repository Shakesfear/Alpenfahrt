/**
 * Generates authentic Swiss Alpine winter road hardware multi-material OBJ meshes (Phase 1):
 *   - SM_SwissSnowPole.obj       (3.2 m orange/black striped Schneepfahl with reflective collar)
 *   - SM_SwissGritBox.obj        (classic green Swiss roadside Splittkiste grit/salt bin)
 *   - SM_SwissAvalancheFence.obj (4.0 m steel & timber Lawinenverbauung snow-retention bridge)
 *
 * Coordinate convention matching UE5 imported centimeters:
 *   +X = forward (along road / outward front face)
 *   +Y = right
 *   +Z = up (planted flush at Z = 0)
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

  addTri(mat, a, b, c) {
    this.faces.push({ mat, idx: [a, b, c] });
  }

  addQuad(mat, a, b, c, d) {
    this.addTri(mat, a, b, c);
    this.addTri(mat, a, c, d);
  }

  addBox(mat, cx, cy, cz, hx, hy, hz) {
    const x0 = cx - hx, x1 = cx + hx;
    const y0 = cy - hy, y1 = cy + hy;
    const z0 = cz - hz, z1 = cz + hz;
    const p = [
      this.addVert(x0, y0, z0, 0, 0),
      this.addVert(x1, y0, z0, 1, 0),
      this.addVert(x1, y1, z0, 1, 1),
      this.addVert(x0, y1, z0, 0, 1),
      this.addVert(x0, y0, z1, 0, 0),
      this.addVert(x1, y0, z1, 1, 0),
      this.addVert(x1, y1, z1, 1, 1),
      this.addVert(x0, y1, z1, 0, 1),
    ];
    this.addQuad(mat, p[4], p[5], p[6], p[7]); // +Z top
    this.addQuad(mat, p[3], p[2], p[1], p[0]); // -Z bottom
    this.addQuad(mat, p[1], p[2], p[6], p[5]); // +X front
    this.addQuad(mat, p[3], p[0], p[4], p[7]); // -X back
    this.addQuad(mat, p[2], p[3], p[7], p[6]); // +Y right
    this.addQuad(mat, p[0], p[1], p[5], p[4]); // -Y left
  }

  addBeam(mat, a, b, halfW, halfH) {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-4) return;
    const fx = dx / len, fy = dy / len, fz = dz / len;
    // Choose stable up reference
    let ux = 0, uy = 0, uz = 1;
    if (Math.abs(fz) > 0.92) { ux = 1; uy = 0; uz = 0; }
    // right = f x u
    let rx = fy * uz - fz * uy;
    let ry = fz * ux - fx * uz;
    let rz = fx * uy - fy * ux;
    const rLen = Math.hypot(rx, ry, rz) || 1;
    rx /= rLen; ry /= rLen; rz /= rLen;
    // true up = r x f
    const vx = ry * fz - rz * fy;
    const vy = rz * fx - rx * fz;
    const vz = rx * fy - ry * fx;

    const ring = (p, vCoord) => [
      this.addVert(p[0] - rx * halfW - vx * halfH, p[1] - ry * halfW - vy * halfH, p[2] - rz * halfW - vz * halfH, 0, vCoord),
      this.addVert(p[0] + rx * halfW - vx * halfH, p[1] + ry * halfW - vy * halfH, p[2] + rz * halfW - vz * halfH, 1, vCoord),
      this.addVert(p[0] + rx * halfW + vx * halfH, p[1] + ry * halfW + vy * halfH, p[2] + rz * halfW + vz * halfH, 1, vCoord),
      this.addVert(p[0] - rx * halfW + vx * halfH, p[1] - ry * halfW + vy * halfH, p[2] - rz * halfW + vz * halfH, 0, vCoord),
    ];
    const r0 = ring(a, 0);
    const r1 = ring(b, len * 0.01);
    for (let i = 0; i < 4; i++) {
      const ni = (i + 1) % 4;
      this.addQuad(mat, r0[i], r0[ni], r1[ni], r1[i]);
    }
    this.addQuad(mat, r0[3], r0[2], r0[1], r0[0]);
    this.addQuad(mat, r1[0], r1[1], r1[2], r1[3]);
  }

  addCylinderSegment(mat, z0, z1, r0, r1, segs = 10) {
    const bot = [];
    const top = [];
    for (let i = 0; i < segs; i++) {
      const ang = (i / segs) * Math.PI * 2;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      const u = i / segs;
      bot.push(this.addVert(ca * r0, sa * r0, z0, u, z0 * 0.01));
      top.push(this.addVert(ca * r1, sa * r1, z1, u, z1 * 0.01));
    }
    for (let i = 0; i < segs; i++) {
      const ni = (i + 1) % segs;
      this.addQuad(mat, bot[i], bot[ni], top[ni], top[i]);
    }
    return { bot, top };
  }

  writeObj(filename) {
    const out = [`# ${this.name}`, `o ${this.name}`];
    for (const [x, y, z] of this.verts) {
      out.push(`v ${x.toFixed(3)} ${y.toFixed(3)} ${z.toFixed(3)}`);
    }
    for (const [u, v] of this.uvs) {
      out.push(`vt ${u.toFixed(4)} ${v.toFixed(4)}`);
    }
    const byMat = new Map();
    for (const f of this.faces) {
      if (!byMat.has(f.mat)) byMat.set(f.mat, []);
      byMat.get(f.mat).push(f.idx);
    }
    for (const [mat, tris] of byMat.entries()) {
      out.push(`usemtl ${mat}`);
      for (const [a, b, c] of tris) {
        const A = a + 1, B = b + 1, C = c + 1;
        out.push(`f ${A}/${A} ${B}/${B} ${C}/${C}`);
      }
    }
    const full = path.join(OUT_DIR, filename);
    fs.writeFileSync(full, out.join('\n') + '\n', 'utf8');
    console.log(`[WinterHW] Wrote ${full} (${this.verts.length} verts, ${this.faces.length} tris, ${byMat.size} mats)`);
  }
}

function buildSwissSnowPole() {
  const m = new MeshBuilder('SM_SwissSnowPole');
  // Steel ground socket ferrule (0..18 cm)
  const base = m.addCylinderSegment('PoleMetal', -12, 18, 4.4, 4.0, 10);
  // Bottom orange shaft
  m.addCylinderSegment('PoleOrange', 18, 175, 3.6, 3.3, 10);
  // Classic Swiss depth-gauge black & orange bands
  m.addCylinderSegment('PoleBlack', 175, 205, 3.3, 3.25, 10);
  m.addCylinderSegment('PoleOrange', 205, 238, 3.25, 3.15, 10);
  m.addCylinderSegment('PoleBlack', 238, 266, 3.15, 3.05, 10);
  m.addCylinderSegment('PoleOrange', 266, 294, 3.05, 2.95, 10);
  // High-visibility retro-reflective silver-white band
  m.addCylinderSegment('PoleReflector', 294, 306, 3.25, 3.25, 10);
  // Final upper black cap
  const tip = m.addCylinderSegment('PoleBlack', 306, 322, 2.95, 2.75, 10);
  const capC = m.addVert(0, 0, 324.5, 0.5, 0.5);
  for (let i = 0; i < 10; i++) {
    const ni = (i + 1) % 10;
    m.addTri('PoleBlack', tip.top[i], tip.top[ni], capC);
  }
  const botC = m.addVert(0, 0, -12, 0.5, 0.5);
  for (let i = 0; i < 10; i++) {
    const ni = (i + 1) % 10;
    m.addTri('PoleMetal', base.bot[ni], base.bot[i], botC);
  }
  // Tiny subtle wing reflector fins facing along road (+X/-X) at 245..262 cm
  m.addBox('PoleReflector', 3.4, 0, 299, 0.5, 2.6, 5.2);
  m.addBox('PoleReflector', -3.4, 0, 299, 0.5, 2.6, 5.2);
  m.writeObj('SM_SwissSnowPole.obj');
}

function buildSwissGritBox() {
  const m = new MeshBuilder('SM_SwissGritBox');
  // Rubber/steel corner feet raising box 5 cm off wet snow
  for (const sx of [-26, 26]) {
    for (const sy of [-46, 46]) {
      m.addBox('GritBoxDark', sx, sy, 2.5, 8, 8, 3.5);
    }
  }
  // Tapered classic green Swiss Splittkiste body (front +X slightly lower than rear -X)
  const botX0 = -34, botX1 = 34, botY0 = -56, botY1 = 56, zBot = 5;
  const topX0 = -37, topX1 = 37, topY0 = -59, topY1 = 59, zFront = 76, zBack = 92;
  const b = [
    m.addVert(botX0, botY0, zBot, 0, 0),
    m.addVert(botX1, botY0, zBot, 1, 0),
    m.addVert(botX1, botY1, zBot, 1, 1),
    m.addVert(botX0, botY1, zBot, 0, 1),
    m.addVert(topX0, topY0, zBack, 0, 0.8),
    m.addVert(topX1, topY0, zFront, 1, 0.8),
    m.addVert(topX1, topY1, zFront, 1, 1.0),
    m.addVert(topX0, topY1, zBack, 0, 1.0),
  ];
  m.addQuad('GritBoxGreen', b[3], b[2], b[1], b[0]); // bottom
  m.addQuad('GritBoxGreen', b[1], b[2], b[6], b[5]); // front (+X)
  m.addQuad('GritBoxGreen', b[3], b[0], b[4], b[7]); // back (-X)
  m.addQuad('GritBoxGreen', b[2], b[3], b[7], b[6]); // +Y side
  m.addQuad('GritBoxGreen', b[0], b[1], b[5], b[4]); // -Y side
  m.addQuad('GritBoxGreen', b[4], b[5], b[6], b[7]); // top inner deck

  // Molded structural vertical ribs on front & sides
  for (const ry of [-36, 0, 36]) {
    m.addBox('GritBoxGreen', 36.2, ry, 40, 2.0, 3.0, 26);
  }
  // Overhanging sloped hinged fiberglass lid
  const lidPts = [
    m.addVert(topX0 - 3, topY0 - 3, zBack - 1, 0, 0),
    m.addVert(topX1 + 4, topY0 - 3, zFront - 1, 1, 0),
    m.addVert(topX1 + 4, topY1 + 3, zFront - 1, 1, 1),
    m.addVert(topX0 - 3, topY1 + 3, zBack - 1, 0, 1),
    m.addVert(topX0 - 2, topY0 - 2, zBack + 8, 0, 0),
    m.addVert(topX1 + 2, topY0 - 2, zFront + 6, 1, 0),
    m.addVert(topX1 + 2, topY1 + 2, zFront + 6, 1, 1),
    m.addVert(topX0 - 2, topY1 + 2, zBack + 8, 0, 1),
  ];
  m.addQuad('GritBoxGreen', lidPts[4], lidPts[5], lidPts[6], lidPts[7]);
  m.addQuad('GritBoxGreen', lidPts[3], lidPts[2], lidPts[1], lidPts[0]);
  m.addQuad('GritBoxGreen', lidPts[1], lidPts[2], lidPts[6], lidPts[5]);
  m.addQuad('GritBoxGreen', lidPts[3], lidPts[0], lidPts[4], lidPts[7]);
  m.addQuad('GritBoxGreen', lidPts[2], lidPts[3], lidPts[7], lidPts[6]);
  m.addQuad('GritBoxGreen', lidPts[0], lidPts[1], lidPts[5], lidPts[4]);

  // Front handle & stainless latches + yellow "SPLITT" placard strip
  m.addBox('GritBoxDark', 40.5, 0, 74.5, 2.0, 18, 2.5);
  m.addBox('GritBoxDark', 37.8, -32, 69, 1.5, 3.0, 5.5);
  m.addBox('GritBoxDark', 37.8, 32, 69, 1.5, 3.0, 5.5);
  m.addBox('GritBoxYellow', 37.0, 0, 50, 0.8, 28, 7.5);
  m.writeObj('SM_SwissGritBox.obj');
}

function buildSwissAvalancheFence() {
  const m = new MeshBuilder('SM_SwissAvalancheFence');
  // 4.0m wide Alpine snow-retention bridge tilted forward downhill (+X faces downhill slope!)
  for (const sy of [-140, 140]) {
    // Concrete anchor plinths (buried partially below Z=0 for steep terrain planting)
    m.addBox('AvFenceConcrete', -15, sy, -18, 28, 22, 34);
    m.addBox('AvFenceConcrete', -168, sy, -38, 24, 20, 48);

    // Front main inclined steel girder post
    m.addBeam('AvFenceSteel', [-12, sy, -5], [48, sy, 268], 6.5, 8.5);
    // Rear compression backstay strut
    m.addBeam('AvFenceSteel', [-168, sy, -20], [32, sy, 185], 5.5, 6.5);
    // Mid tie strut
    m.addBeam('AvFenceSteel', [-85, sy, 75], [8, sy, 72], 4.2, 4.2);
  }

  // Diagonal lateral wind bracing between main posts
  m.addBeam('AvFenceSteel', [-10, -140, 45], [38, 140, 225], 3.0, 3.0);
  m.addBeam('AvFenceSteel', [-10, 140, 45], [38, -140, 225], 3.0, 3.0);

  // 5 horizontal weathered larch timber snow-retaining cross-bars spanning 4.1m
  for (let i = 0; i < 5; i++) {
    const t = i / 4;
    const z = 46 + t * 204;
    const x = -12 + ((z + 5) / 273) * 60 + 8;
    m.addBeam('AvFenceTimber', [x, -205, z], [x, 205, z], 9.0, 7.5);
  }
  m.writeObj('SM_SwissAvalancheFence.obj');
}

buildSwissSnowPole();
buildSwissGritBox();
buildSwissAvalancheFence();
