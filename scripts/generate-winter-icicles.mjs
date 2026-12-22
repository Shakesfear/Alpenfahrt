/**
 * Generates SM_SwissIcicles.obj — delicate hanging Alpine icicle fringe cluster (180 cm wide)
 * for tunnel portals, concrete bridge girders, and snowy chalet eaves (Phase 2).
 *
 * UE5 cm convention: +X outward, +Y along span (-90..+90 cm), Z = 0 top anchor extending down to -Z!
 */
import fs from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.resolve('ue5/AlpenRideUE5/RawAssets/ProceduralMeshes');
fs.mkdirSync(OUT_DIR, { recursive: true });

const verts = [];
const uvs = [];
const faces = [];

function addVert(x, y, z, u, v) {
  verts.push([x, y, z]);
  uvs.push([u, v]);
  return verts.length - 1;
}

function addIcicle(cx, cy, baseR, len, segs = 6) {
  const rings = 3;
  const ringIdx = [];
  for (let r = 0; r < rings; r++) {
    const t = r / (rings - 1);
    const z = -t * len * 0.85;
    const rad = baseR * (1 - t * 0.72) * (r === 1 ? 0.88 : 1.0);
    const row = [];
    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * Math.PI * 2;
      row.push(addVert(cx + Math.cos(a) * rad, cy + Math.sin(a) * rad, z, s / segs, t));
    }
    ringIdx.push(row);
  }
  const tip = addVert(cx, cy, -len, 0.5, 1.0);
  const cap = addVert(cx, cy, 2.0, 0.5, 0.0);
  for (let s = 0; s < segs; s++) {
    const sn = (s + 1) % segs;
    faces.push([ringIdx[0][sn], ringIdx[0][s], cap]);
    for (let r = 0; r < rings - 1; r++) {
      const a = ringIdx[r][s], b = ringIdx[r][sn], c = ringIdx[r + 1][sn], d = ringIdx[r + 1][s];
      faces.push([a, b, c], [a, c, d]);
    }
    faces.push([ringIdx[rings - 1][s], ringIdx[rings - 1][sn], tip]);
  }
}

// Deterministic varied icicle fringe spanning 180 cm
let seed = 1337;
const rnd = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};

for (let i = 0; i < 16; i++) {
  const cy = -86 + (i / 15) * 172 + (rnd() - 0.5) * 5.0;
  const cx = (rnd() - 0.5) * 4.5;
  const big = i % 3 === 0 ? 1.0 : 0.45 + rnd() * 0.55;
  const len = (24 + rnd() * 68) * big;
  const rad = 1.6 + big * 2.4 + rnd() * 0.8;
  addIcicle(cx, cy, rad, len, 6);
}

const out = ['# SM_SwissIcicles', 'o SM_SwissIcicles'];
for (const [x, y, z] of verts) out.push(`v ${x.toFixed(3)} ${y.toFixed(3)} ${z.toFixed(3)}`);
for (const [u, v] of uvs) out.push(`vt ${u.toFixed(4)} ${v.toFixed(4)}`);
out.push('usemtl AlpineIce');
for (const [a, b, c] of faces) {
  out.push(`f ${a + 1}/${a + 1} ${b + 1}/${b + 1} ${c + 1}/${c + 1}`);
}
const full = path.join(OUT_DIR, 'SM_SwissIcicles.obj');
fs.writeFileSync(full, out.join('\n') + '\n', 'utf8');
console.log(`[WinterHW] Wrote ${full} (${verts.length} verts, ${faces.length} tris)`);
