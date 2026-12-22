/**
 * Generates CC0 procedural UE5 non-winter atmosphere meshes (Phase 0):
 *  1. SM_AlpineLightningBolt.obj — jagged multi-forked 3D cloud-to-ground Alpine lightning ribbon
 *  2. SM_AlpineRainbowArc.obj    — wide curved 3D sky-arc ribbon for physically oriented dual rainbows
 *
 * Units: Unreal centimeters (Z-up, X-forward, Y-right).
 */
import fs from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.resolve('ue5/AlpenRideUE5/RawAssets/ProceduralMeshes');
fs.mkdirSync(OUT_DIR, { recursive: true });

class MeshBuilder {
  constructor() {
    this.verts = [];
    this.uvs = [];
    this.faces = []; // [mat, i0, i1, i2, uv0, uv1, uv2]
  }
  addVert(x, y, z, u, v) {
    this.verts.push([x, y, z]);
    this.uvs.push([u, v]);
    return this.verts.length; // 1-indexed OBJ
  }
  addQuad(mat, a, b, c, d) {
    this.faces.push([mat, a, b, c]);
    this.faces.push([mat, a, c, d]);
  }
  addRibbon(mat, pts, widths, vStart = 0, vEnd = 1) {
    // Emit two crossed perpendicular ribbon planes so bolt/arc is vivid from every horizontal viewing angle
    for (const plane of [0, 1]) {
      const rings = [];
      for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const w = widths[i];
        const v = vStart + (i / Math.max(1, pts.length - 1)) * (vEnd - vStart);
        const dx = plane === 0 ? 0 : w;
        const dy = plane === 0 ? w : 0;
        const iL = this.addVert(p[0] - dx, p[1] - dy, p[2], 0, v);
        const iR = this.addVert(p[0] + dx, p[1] + dy, p[2], 1, v);
        rings.push([iL, iR]);
      }
      for (let i = 0; i < rings.length - 1; i++) {
        this.addQuad(mat, rings[i][0], rings[i][1], rings[i + 1][1], rings[i + 1][0]);
      }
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

function buildLightningBolt() {
  const mb = new MeshBuilder();
  // Seeded deterministic jagged Alpine bolt: Z from 140,000 cm (1.4 km cloud base) down to 0 cm
  let seed = 48271;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const trunkPts = [];
  const trunkW = [];
  const steps = 22;
  let x = 0;
  let y = 0;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const z = (1 - t) * 140000;
    if (i > 0 && i < steps) {
      x += (rnd() - 0.5) * 14500;
      y += (rnd() - 0.5) * 22000;
    }
    trunkPts.push([x, y, z]);
    trunkW.push(680 * (1.0 - t * 0.45));
  }
  mb.addRibbon('LightningCore', trunkPts, trunkW, 0, 1);

  // 4 dramatic forked branches splitting outward and downward
  const forkIndices = [4, 8, 12, 16];
  for (let f = 0; f < forkIndices.length; f++) {
    const startIdx = forkIndices[f];
    const origin = trunkPts[startIdx];
    const dirY = f % 2 === 0 ? 1 : -1;
    const fPts = [[origin[0], origin[1], origin[2]]];
    const fW = [trunkW[startIdx] * 0.58];
    let fx = origin[0];
    let fy = origin[1];
    let fz = origin[2];
    const fSteps = 7;
    for (let s = 1; s <= fSteps; s++) {
      const ft = s / fSteps;
      fx += (rnd() - 0.5) * 9500;
      fy += dirY * (4200 + rnd() * 6800);
      fz -= 7200 + rnd() * 4800;
      fPts.push([fx, fy, fz]);
      fW.push(Math.max(95, trunkW[startIdx] * 0.52 * (1 - ft * 0.85)));
    }
    mb.addRibbon('LightningCore', fPts, fW, 0.25, 1);
  }

  const outPath = path.join(OUT_DIR, 'SM_AlpineLightningBolt.obj');
  fs.writeFileSync(outPath, mb.toObj('SM_AlpineLightningBolt'), 'utf8');
  console.log(`[NonWinterFX] Wrote ${outPath} (${mb.verts.length} verts, ${mb.faces.length} tris)`);
}

function buildRainbowArc() {
  const mb = new MeshBuilder();
  // Sky-scale curved rainbow arch centered on +X axis (facing the viewer at local origin).
  // When placed centered on camera and rotated to face the anti-solar direction (+X = anti-sun),
  // primary arc sits at ~42 deg half-angle and secondary arc at ~51 deg half-angle!
  const distCm = 1400000; // 14 km sky distance (behind valley fog/trees, crisp across mountains)
  const minConeDeg = 37.5;
  const maxConeDeg = 55.5;
  const azSteps = 48;
  const radSteps = 10;

  const grid = [];
  for (let ai = 0; ai <= azSteps; ai++) {
    const u = ai / azSteps;
    // Sweep arch from -12 deg below horizon (left) over zenith (+90 deg) to +192 deg (right)
    const phi = ((-12 + u * 204) * Math.PI) / 180;
    const col = [];
    for (let ri = 0; ri <= radSteps; ri++) {
      const v = ri / radSteps; // 0 = inner (37.5 deg), 1 = outer (55.5 deg)
      const coneRad = ((minConeDeg + v * (maxConeDeg - minConeDeg)) * Math.PI) / 180;
      const sinC = Math.sin(coneRad);
      const cosC = Math.cos(coneRad);
      const px = distCm * cosC;
      const py = distCm * sinC * Math.cos(phi);
      const pz = distCm * sinC * Math.sin(phi);
      col.push(mb.addVert(px, py, pz, u, v));
    }
    grid.push(col);
  }

  for (let ai = 0; ai < azSteps; ai++) {
    for (let ri = 0; ri < radSteps; ri++) {
      mb.addQuad(
        'RainbowArc',
        grid[ai][ri],
        grid[ai + 1][ri],
        grid[ai + 1][ri + 1],
        grid[ai][ri + 1],
      );
    }
  }

  const outPath = path.join(OUT_DIR, 'SM_AlpineRainbowArc.obj');
  fs.writeFileSync(outPath, mb.toObj('SM_AlpineRainbowArc'), 'utf8');
  console.log(`[NonWinterFX] Wrote ${outPath} (${mb.verts.length} verts, ${mb.faces.length} tris)`);
}

buildLightningBolt();
buildRainbowArc();
