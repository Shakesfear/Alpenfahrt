import * as THREE from 'three';
import { createInPlaceScannedTexture, SCANNED_PBR_URLS } from './scannedPbrAssets.js';

/**
 * Provides real CC0 Poly Haven photo-scanned PBR terrain textures (`leafy_grass`,
 * `forest_floor`, `rock_face_03`) with seamless procedural fallback for headless/test
 * environments covering Swiss Alpine biomes (Meadow Turf, Forest Floor, Granite Cliffs).
 */
export interface SwissTerrainPbrSuite {
  meadowAlbedo: THREE.Texture;
  meadowNormal: THREE.Texture;
  meadowRough: THREE.Texture;
  forestAlbedo: THREE.Texture;
  forestNormal: THREE.Texture;
  forestRough: THREE.Texture;
  rockAlbedo: THREE.Texture;
  rockNormal: THREE.Texture;
  rockRough: THREE.Texture;
  dispose: () => void;
}

function hash2Periodic(ix: number, iy: number, period: number, seed: number): number {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  const n = Math.sin(x * 127.1 + y * 311.7 + seed * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

function periodicNoise(u: number, v: number, freq: number, seed: number): number {
  const fx = u * freq;
  const fy = v * freq;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fx - ix;
  const ty = fy - iy;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);

  const a = hash2Periodic(ix, iy, freq, seed);
  const b = hash2Periodic(ix + 1, iy, freq, seed);
  const c = hash2Periodic(ix, iy + 1, freq, seed);
  const d = hash2Periodic(ix + 1, iy + 1, freq, seed);

  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

function periodicFbm(u: number, v: number, baseFreq: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = baseFreq;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * periodicNoise(u, v, freq, seed + o * 19.3);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

function periodicWorleyEdge(u: number, v: number, cells: number, seed: number): { f1: number; edge: number } {
  const fx = u * cells;
  const fy = v * cells;
  const cx = Math.floor(fx);
  const cy = Math.floor(fy);
  let d1 = 99;
  let d2 = 99;

  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const nx = cx + ox;
      const ny = cy + oy;
      const rx = nx + 0.12 + 0.76 * hash2Periodic(nx, ny, cells, seed + 1.1);
      const ry = ny + 0.12 + 0.76 * hash2Periodic(nx, ny, cells, seed + 5.7);
      const dx = rx - fx;
      const dy = ry - fy;
      const d = Math.hypot(dx, dy);
      if (d < d1) {
        d2 = d1;
        d1 = d;
      } else if (d < d2) {
        d2 = d;
      }
    }
  }
  return { f1: d1, edge: d2 - d1 };
}

function buildNormalFromHeight(height: Float32Array, size: number, strength: number): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const hL = height[y * size + xm]!;
      const hR = height[y * size + xp]!;
      const hD = height[ym * size + x]!;
      const hU = height[yp * size + x]!;

      const dx = (hL - hR) * strength;
      const dy = (hD - hU) * strength;
      const dz = 1.0;
      const inv = 1 / Math.hypot(dx, dy, dz);

      const idx = (y * size + x) * 4;
      data[idx] = Math.round((dx * inv * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((dy * inv * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((dz * inv * 0.5 + 0.5) * 255);
      // Store height in alpha channel for height-based biome splat blending!
      data[idx + 3] = Math.round(Math.max(0, Math.min(1, height[y * size + x]!)) * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function makeAlbedoTexture(rgba: Uint8Array, size: number): THREE.DataTexture {
  const tex = new THREE.DataTexture(rgba, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Generates high-detail 256x256 seamless Swiss Alpine PBR terrain textures.
 * (256x256 computes in ~35ms at startup and provides crisp ~1.5cm/texel micro-detail
 * when tiled at ~3.8m per repeat.)
 */
export function createSwissTerrainPbrSuite(size = 256): SwissTerrainPbrSuite {
  // In browser sessions, stream real CC0 Poly Haven photo-scanned 1K PBR terrain maps in-place!
  if (typeof document !== 'undefined' && typeof window !== 'undefined' && window.location?.protocol?.startsWith('http')) {
    const texSize = 512;
    const meadowAlbedo = createInPlaceScannedTexture(SCANNED_PBR_URLS.meadowDiff, {
      size: texSize,
      srgb: true,
      fallbackFill: '#5a7838',
    });
    const meadowNormal = createInPlaceScannedTexture(SCANNED_PBR_URLS.meadowNor, {
      size: texSize,
      srgb: false,
      fallbackFill: '#8080ff',
    });
    const meadowRough = createInPlaceScannedTexture(SCANNED_PBR_URLS.meadowRough, {
      size: texSize,
      srgb: false,
      fallbackFill: '#e0e0e0',
    });
    const forestAlbedo = createInPlaceScannedTexture(SCANNED_PBR_URLS.forestDiff, {
      size: texSize,
      srgb: true,
      fallbackFill: '#45482e',
    });
    const forestNormal = createInPlaceScannedTexture(SCANNED_PBR_URLS.forestNor, {
      size: texSize,
      srgb: false,
      fallbackFill: '#8080ff',
    });
    const forestRough = createInPlaceScannedTexture(SCANNED_PBR_URLS.forestRough, {
      size: texSize,
      srgb: false,
      fallbackFill: '#dcdcdc',
    });
    const rockAlbedo = createInPlaceScannedTexture(SCANNED_PBR_URLS.rockDiff, {
      size: texSize,
      srgb: true,
      fallbackFill: '#727470',
    });
    const rockNormal = createInPlaceScannedTexture(SCANNED_PBR_URLS.rockNor, {
      size: texSize,
      srgb: false,
      fallbackFill: '#8080ff',
    });
    const rockRough = createInPlaceScannedTexture(SCANNED_PBR_URLS.rockRough, {
      size: texSize,
      srgb: false,
      fallbackFill: '#dcdcdc',
    });
    return {
      meadowAlbedo,
      meadowNormal,
      meadowRough,
      forestAlbedo,
      forestNormal,
      forestRough,
      rockAlbedo,
      rockNormal,
      rockRough,
      dispose: () => {
        meadowAlbedo.dispose();
        meadowNormal.dispose();
        meadowRough.dispose();
        forestAlbedo.dispose();
        forestNormal.dispose();
        forestRough.dispose();
        rockAlbedo.dispose();
        rockNormal.dispose();
        rockRough.dispose();
      },
    };
  }

  const count = size * size;

  // 1. Swiss Alpine Meadow Turf (woven directional grass tufts + clover + dark loam interstices)
  const meadowRgba = new Uint8Array(count * 4);
  const meadowH = new Float32Array(count);

  // 2. Dark Conifer Forest Floor (fallen spruce needles, mossy tufts, humus & twigs)
  const forestRgba = new Uint8Array(count * 4);
  const forestH = new Float32Array(count);

  // 3. Fractured Swiss Alpine Granite / Limestone Cliff (angular rock blocks, strata, fissures & moss)
  const rockRgba = new Uint8Array(count * 4);
  const rockH = new Float32Array(count);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = y * size + x;
      const p4 = i * 4;

      // --- BIOME 1: ALPINE MEADOW TURF ---
      const clump = periodicFbm(u, v, 8, 4, 11);
      // Anisotropic fine grass-blade weave (two crossed directions)
      const bladeA = periodicNoise(u * 2.0 + clump * 0.12, v * 0.65, 32, 23);
      const bladeB = periodicNoise(u * 0.7, v * 2.1 + clump * 0.1, 32, 41);
      const micro = periodicNoise(u, v, 64, 57);
      const blades = bladeA * 0.52 + bladeB * 0.48;
      const soilGap = Math.max(0, 1 - (clump * 0.65 + blades * 0.65) * 1.35);
      const dryStraw = Math.max(0, (periodicFbm(u, v, 12, 3, 73) - 0.56) * 2.2);

      const mH = Math.max(0, Math.min(1, 0.25 + blades * 0.48 + clump * 0.22 - soilGap * 0.45 + micro * 0.1));
      meadowH[i] = mH;

      // Rich natural Swiss alpine pasture palette (calibrated around neutral-green to preserve SWISSIMAGE macro hues)
      let mr = 86 + blades * 44 + dryStraw * 48 - soilGap * 28;
      let mg = 118 + blades * 52 + clump * 22 - soilGap * 48;
      let mb = 56 + blades * 22 + dryStraw * 12 - soilGap * 22;
      // Occasional tiny wildflower/clover fleck
      if (micro > 0.965 && clump > 0.52) {
        mr += 55;
        mg += 50;
        mb += 18;
      }
      meadowRgba[p4] = Math.max(25, Math.min(240, Math.round(mr)));
      meadowRgba[p4 + 1] = Math.max(30, Math.min(245, Math.round(mg)));
      meadowRgba[p4 + 2] = Math.max(18, Math.min(220, Math.round(mb)));
      meadowRgba[p4 + 3] = 255;

      // --- BIOME 2: CONIFER FOREST FLOOR (needles, moss, humus) ---
      const mossPatch = Math.max(0, Math.min(1, (periodicFbm(u, v, 6, 4, 101) - 0.44) * 3.1));
      const needleA = periodicNoise(u * 2.8 + v * 0.7, v * 0.8 - u * 0.4, 32, 117);
      const needleB = periodicNoise(u * 0.7 - v * 1.9, v * 2.4 + u * 0.5, 32, 131);
      const needles = needleA * 0.55 + needleB * 0.45;
      const humus = periodicFbm(u, v, 16, 3, 149);

      const fH = Math.max(0, Math.min(1, 0.2 + needles * 0.35 + mossPatch * 0.35 + humus * 0.15));
      forestH[i] = fH;

      // Warm reddish-brown spruce needle litter blended with deep forest moss
      const needleRed = 78 + needles * 44 + humus * 20;
      const needleGreen = 60 + needles * 30 + humus * 14;
      const needleBlue = 42 + needles * 18;
      const mossR = 54 + needles * 24;
      const mossG = 94 + needles * 36 + mossPatch * 18;
      const mossB = 38 + needles * 14;

      forestRgba[p4] = Math.max(20, Math.min(220, Math.round(needleRed * (1 - mossPatch) + mossR * mossPatch)));
      forestRgba[p4 + 1] = Math.max(22, Math.min(220, Math.round(needleGreen * (1 - mossPatch) + mossG * mossPatch)));
      forestRgba[p4 + 2] = Math.max(15, Math.min(200, Math.round(needleBlue * (1 - mossPatch) + mossB * mossPatch)));
      forestRgba[p4 + 3] = 255;

      // --- BIOME 3: FRACTURED SWISS ALPINE GRANITE / LIMESTONE ---
      const warp = (periodicFbm(u, v, 4, 3, 203) - 0.5) * 0.14;
      const cell = periodicWorleyEdge((u + warp + 1) % 1, (v + warp * 0.7 + 1) % 1, 7, 211);
      const fineCrack = periodicWorleyEdge(u, v, 16, 229);
      const strata = periodicFbm(u * 0.5, (v * 2.0 + warp * 2.4 + 4) % 1, 8, 4, 241);
      const grain = periodicNoise(u, v, 64, 257);

      const crevice = Math.min(1, cell.edge * 6.5) * (0.65 + 0.35 * Math.min(1, fineCrack.edge * 8.0));
      const rH = Math.max(0, Math.min(1, (0.28 + strata * 0.45 + grain * 0.16) * (0.25 + 0.75 * crevice)));
      rockH[i] = rH;

      // Cool grey-beige Swiss granite + dark iron-stained crevices + subtle pale quartz grain
      const rockLum = (74 + strata * 76 + grain * 26) * (0.42 + 0.58 * crevice);
      const warmTint = (strata - 0.45) * 14;
      rockRgba[p4] = Math.max(24, Math.min(225, Math.round(rockLum + warmTint)));
      rockRgba[p4 + 1] = Math.max(25, Math.min(225, Math.round(rockLum + warmTint * 0.45)));
      rockRgba[p4 + 2] = Math.max(26, Math.min(230, Math.round(rockLum - warmTint * 0.35 + 4)));
      rockRgba[p4 + 3] = 255;
    }
  }

  const makeRoughFromHeight = (h: Float32Array, minR: number, maxR: number): THREE.DataTexture => {
    const buf = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      const v = Math.round((maxR - (maxR - minR) * h[i]!) * 255);
      buf[i * 4] = v;
      buf[i * 4 + 1] = v;
      buf[i * 4 + 2] = v;
      buf[i * 4 + 3] = 255;
    }
    const tex = new THREE.DataTexture(buf, size, size, THREE.RGBAFormat);
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    return tex;
  };

  const meadowAlbedo = makeAlbedoTexture(meadowRgba, size);
  const meadowNormal = buildNormalFromHeight(meadowH, size, 2.8);
  const meadowRough = makeRoughFromHeight(meadowH, 0.80, 0.96);
  const forestAlbedo = makeAlbedoTexture(forestRgba, size);
  const forestNormal = buildNormalFromHeight(forestH, size, 3.0);
  const forestRough = makeRoughFromHeight(forestH, 0.78, 0.95);
  const rockAlbedo = makeAlbedoTexture(rockRgba, size);
  const rockNormal = buildNormalFromHeight(rockH, size, 4.6);
  const rockRough = makeRoughFromHeight(rockH, 0.74, 0.94);

  return {
    meadowAlbedo,
    meadowNormal,
    meadowRough,
    forestAlbedo,
    forestNormal,
    forestRough,
    rockAlbedo,
    rockNormal,
    rockRough,
    dispose: () => {
      meadowAlbedo.dispose();
      meadowNormal.dispose();
      meadowRough.dispose();
      forestAlbedo.dispose();
      forestNormal.dispose();
      forestRough.dispose();
      rockAlbedo.dispose();
      rockNormal.dispose();
      rockRough.dispose();
    },
  };
}
