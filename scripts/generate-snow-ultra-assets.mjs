/**
 * Generates CC0 procedural Snow Ultra assets:
 *  1. SM_SnowClod.obj       — Organic asymmetric plowed snow/ice clod (~32x24x18 cm)
 *  2. SM_WinterDryGrass.obj — Frost-tipped dormant winter ochre grass & bramble stems poking through snowbanks
 *  3. T_SnowflakeAtlas.png  — 512x512 RGBA 2x2 photographic 4-variant snowflake atlas
 *                             (TL: 6-arm stellar dendrite, TR: clumpy wet snow aggregate,
 *                              BL: wind-blown faceted sleet crystal, BR: soft hexagonal camera bokeh)
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const MESH_DIR = path.resolve('ue5/AlpenRideUE5/RawAssets/ProceduralMeshes');
const TEX_DIR = path.resolve('ue5/AlpenRideUE5/RawAssets/Textures/SnowUltra');
fs.mkdirSync(MESH_DIR, { recursive: true });
fs.mkdirSync(TEX_DIR, { recursive: true });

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
  toObj(name) {
    const lines = [`# AlpenRide CC0 Snow Ultra Mesh: ${name}`, `o ${name}`];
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

function buildSnowClod() {
  const mb = new MeshBuilder();
  // Deformed bumpy icosphere-style snow clod (~34 x 26 x 19 cm) sitting embedded -4cm into snowbank
  const stacks = 6;
  const slices = 10;
  const rings = [];
  for (let i = 0; i <= stacks; i++) {
    const phi = (i / stacks) * Math.PI;
    const row = [];
    for (let j = 0; j < slices; j++) {
      const theta = (j / slices) * Math.PI * 2;
      const sx = Math.sin(phi) * Math.cos(theta);
      const sy = Math.sin(phi) * Math.sin(theta);
      const sz = Math.cos(phi);
      // Organic crusty angular displacement
      const bump = 1.0
        + 0.22 * Math.sin(theta * 3.0 + phi * 2.1)
        + 0.14 * Math.cos(theta * 5.0 - phi * 3.4)
        + 0.08 * Math.sin(phi * 6.0);
      const x = sx * 17.5 * bump;
      const y = sy * 13.5 * bump;
      const z = (sz * 9.5 * bump) + 5.2;
      row.push(mb.addVert(x, y, z, j / slices, i / stacks));
    }
    rings.push(row);
  }
  for (let i = 0; i < stacks; i++) {
    for (let j = 0; j < slices; j++) {
      const n = (j + 1) % slices;
      mb.addQuad('SnowClodMat', rings[i][j], rings[i + 1][j], rings[i + 1][n], rings[i][n]);
    }
  }
  return mb.toObj('SM_SnowClod');
}

function buildWinterDryGrass() {
  const mb = new MeshBuilder();
  // 9 curved slender dormant winter grass stalks fanning organically outward (~50cm tall)
  const stems = 9;
  for (let s = 0; s < stems; s++) {
    const ang = (s / stems) * Math.PI * 2 + (s % 3) * 0.28;
    const tilt = 12 + (s % 4) * 7.5;
    const h = 34 + (s % 5) * 6.5;
    const w = 1.45;
    const ca = Math.cos(ang), sa = Math.sin(ang);
    const px = -sa, py = ca;
    const ox = ca * (3 + (s % 3) * 3.5);
    const oy = sa * (3 + (s % 3) * 3.5);

    const segs = 4;
    const prev = [];
    for (let k = 0; k <= segs; k++) {
      const f = k / segs;
      const r = f * f * tilt;
      const z = -6 + f * h;
      const taper = 1.0 - f * 0.78;
      const cx = ox + ca * r;
      const cy = oy + sa * r;
      const i0 = mb.addVert(cx - px * w * taper, cy - py * w * taper, z, 0, f);
      const i1 = mb.addVert(cx + px * w * taper, cy + py * w * taper, z, 1, f);
      prev.push([i0, i1]);
    }
    for (let k = 0; k < segs; k++) {
      mb.addQuad('WinterDryGrassMat', prev[k][0], prev[k][1], prev[k + 1][1], prev[k + 1][0]);
      mb.addQuad('WinterDryGrassMat', prev[k][1], prev[k][0], prev[k + 1][0], prev[k + 1][1]);
    }
  }
  return mb.toObj('SM_WinterDryGrass');
}

function encodePngRGBA(w, h, rgba) {
  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
  }
  function chunk(type, data) {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  }
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 4)] = 0;
    rgba.copy(raw, y * (1 + w * 4) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function generateSnowflakeAtlasPng() {
  const S = 512;
  const half = S / 2;
  const rgba = Buffer.alloc(S * S * 4);

  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const smoothstep = (e0, e1, x) => {
    const t = clamp01((x - e0) / (e1 - e0));
    return t * t * (3 - 2 * t);
  };

  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const qx = x < half ? 0 : 1;
      const qy = y < half ? 0 : 1;
      const u = ((x % half) + 0.5) / half * 2 - 1; // -1..1
      const v = ((y % half) + 0.5) / half * 2 - 1; // -1..1
      const r = Math.hypot(u, v);
      const ang = Math.atan2(v, u);

      let alpha = 0;
      let coreBoost = 1.0;

      if (qx === 0 && qy === 0) {
        // Quadrant 0: Delicate 6-fold stellar dendrite ice crystal with side branches
        const fold = Math.abs((((ang + Math.PI) % (Math.PI / 3)) - Math.PI / 6));
        const px = r * Math.cos(fold);
        const py = r * Math.sin(fold);
        // Main radial spine
        const spine = smoothstep(0.068 * (1 - px * 0.4), 0.014, py) * smoothstep(0.88, 0.72, px);
        // 3 pairs of 60-degree dendritic side needles
        let side = 0;
        for (const bx of [0.28, 0.50, 0.68]) {
          const dx = px - bx;
          const bLen = (0.85 - bx) * 0.52;
          const along = dx * 0.5 + py * 0.866025;
          const perp = Math.abs(-dx * 0.866025 + py * 0.5);
          if (along > 0 && along < bLen) {
            side = Math.max(side, smoothstep(0.052, 0.012, perp) * smoothstep(bLen, bLen * 0.65, along));
          }
        }
        const hexCore = smoothstep(0.24, 0.14, r * (0.90 + 0.10 * Math.cos(ang * 6)));
        const softHalo = Math.exp(-r * r * 5.2) * 0.34;
        alpha = clamp01(Math.max(spine, side, hexCore) * 0.96 + softHalo);
        coreBoost = 0.88 + 0.12 * hexCore;
      } else if (qx === 1 && qy === 0) {
        // Quadrant 1: Fluffy irregular wet snow aggregate (clump of 5 overlapping organic lobes)
        const lobes = [
          [0.0, 0.0, 0.42], [-0.26, -0.18, 0.34], [0.29, -0.14, 0.32],
          [-0.14, 0.27, 0.33], [0.24, 0.22, 0.30], [0.02, -0.32, 0.26],
        ];
        let a = 0;
        for (const [lx, ly, lr] of lobes) {
          const d = Math.hypot(u - lx, v - ly) / lr;
          a = Math.max(a, smoothstep(1.0, 0.18, d));
        }
        const noise = 0.86 + 0.14 * Math.sin(u * 14.0 + v * 9.0) * Math.cos(v * 15.0 - u * 8.0);
        alpha = clamp01(a * noise * smoothstep(0.95, 0.55, r));
        coreBoost = 0.84 + 0.16 * smoothstep(0.65, 0.0, r);
      } else if (qx === 0 && qy === 1) {
        // Quadrant 2: Crisp wind-blown angular sleet / faceted snow grain
        const oct = r * (0.88 + 0.12 * Math.cos(ang * 4 + 0.5) + 0.08 * Math.sin(ang * 3));
        alpha = clamp01(smoothstep(0.62, 0.14, oct) * 0.95 + Math.exp(-r * r * 7.5) * 0.28);
        coreBoost = 0.92 + 0.08 * smoothstep(0.35, 0.0, r);
      } else {
        // Quadrant 3: Soft hexagonal optical camera-lens bokeh crystal for close foreground flakes
        const aMod = ((ang + Math.PI) % (Math.PI / 3)) - Math.PI / 6;
        const hexR = r * Math.cos(aMod) / 0.866025;
        const disc = smoothstep(0.84, 0.42, hexR);
        const rim = Math.exp(-Math.pow((hexR - 0.56) * 5.0, 2)) * 0.24;
        alpha = clamp01((disc * 0.62 + rim) * smoothstep(0.96, 0.70, hexR));
        coreBoost = 0.95;
      }

      const idx = (y * S + x) * 4;
      const lum = Math.round(clamp01(coreBoost) * 255);
      rgba[idx + 0] = Math.round(lum * 0.97);
      rgba[idx + 1] = Math.round(lum * 0.99);
      rgba[idx + 2] = lum;
      rgba[idx + 3] = Math.round(alpha * 255);
    }
  }
  return encodePngRGBA(S, S, rgba);
}

fs.writeFileSync(path.join(MESH_DIR, 'SM_SnowClod.obj'), buildSnowClod(), 'utf8');
fs.writeFileSync(path.join(MESH_DIR, 'SM_WinterDryGrass.obj'), buildWinterDryGrass(), 'utf8');
const png = generateSnowflakeAtlasPng();
fs.writeFileSync(path.join(TEX_DIR, 'T_SnowflakeAtlas.png'), png);
console.log(`Generated SM_SnowClod.obj, SM_WinterDryGrass.obj, and T_SnowflakeAtlas.png (${(png.length / 1024).toFixed(1)} KB)`);
