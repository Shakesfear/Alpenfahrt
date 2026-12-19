import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  abs,
  cameraPosition,
  clamp,
  cross,
  dFdx,
  dFdy,
  dot,
  exp,
  float,
  floor,
  Fn,
  fract,
  length,
  max,
  min,
  mix,
  normalize,
  positionWorld,
  select,
  sin,
  smoothstep,
  step,
  texture,
  transformNormalToView,
  uniform,
  uv,
  vec2,
  vec3,
} from 'three/tsl';
import type { SurfaceType } from '@swiss-cycling/shared';
import {
  applyAerialPerspectiveToMaterial,
  SHARED_AERIAL_UNIFORMS,
} from './aerialPerspective.js';
import {
  createInPlaceScannedTexture,
  isKtx2SupportReady,
  loadOptionalKtx2Texture,
  SCANNED_KTX2_URLS,
  SCANNED_PBR_URLS,
} from './scannedPbrAssets.js';

export interface WetRoadUniforms {
  uWetness: ReturnType<typeof uniform<number>>;
  uRainIntensity: ReturnType<typeof uniform<number>>;
  uTime: ReturnType<typeof uniform<number>>;
}

export interface RoadMaterialSuite {
  surfaces: Record<SurfaceType, MeshStandardNodeMaterial>;
  asphaltUnmarked: MeshStandardNodeMaterial;
  sidewalk: MeshStandardNodeMaterial;
  retainingWall: MeshStandardNodeMaterial;
  tunnelLining: THREE.MeshStandardMaterial;
  bridgeConcrete: THREE.MeshStandardMaterial;
  guardrailSteel: THREE.MeshStandardMaterial;
  uniforms: WetRoadUniforms;
  upgradePbrTexturesToKtx2?: () => Promise<number>;
  dispose: () => void;
}

interface WetRoadTexNodes {
  albedoNode: ReturnType<typeof texture>;
  roughNode: ReturnType<typeof texture> | null;
}

/** Deterministic fast 2D hash in [0, 1) */
function hash2(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

/** Smooth value noise in [0, 1] */
function valueNoise2D(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** Compute tangent-space normal map DataTexture from a tileable grayscale heightfield [0..1] */
function heightfieldToNormalTexture(
  height: Float32Array,
  size: number,
  strength: number,
): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  const sample = (x: number, y: number): number => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return height[wy * size + wx]!;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // 3x3 Sobel filter
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dx = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
      const dy = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
      const dz = 1.0;
      const invLen = 1 / Math.hypot(dx, dy, dz);

      const idx = (y * size + x) * 4;
      data[idx] = Math.round((-dx * invLen * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((-dy * invLen * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((dz * invLen * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }

  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function grayscaleToDataTexture(values: Float32Array, size: number): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const v = Math.round(Math.max(0, Math.min(1, values[i]!)) * 255);
    data[i * 4] = v;
    data[i * 4 + 1] = v;
    data[i * 4 + 2] = v;
    data[i * 4 + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

const roadHashTsl = Fn(([p]: [ReturnType<typeof vec2>]) =>
  fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453)),
);

const roadNoiseTsl = Fn(([p]: [ReturnType<typeof vec2>]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  return mix(
    mix(roadHashTsl(i), roadHashTsl(i.add(vec2(1.0, 0.0))), u.x),
    mix(roadHashTsl(i.add(vec2(0.0, 1.0))), roadHashTsl(i.add(vec2(1.0, 1.0))), u.x),
    u.y,
  );
});

const rainRippleTsl = Fn(([wp, t]: [ReturnType<typeof vec2>, ReturnType<typeof float>]) => {
  const scaled = wp.mul(2.2);
  const cell = floor(scaled);
  const f = fract(scaled).sub(0.5);
  const rnd = roadHashTsl(cell);
  const phase = fract(t.mul(1.45).add(rnd));
  const dist = length(f);
  const ring = sin(dist.sub(phase.mul(0.45)).mul(42.0))
    .mul(exp(dist.mul(-7.5)))
    .mul(float(1.0).sub(phase));
  return ring.mul(step(dist, 0.48));
});

/**
 * Unrolled 6-step TSL Parallax Occlusion Mapping (POM) + mortar crevice AO + sun-aligned micro
 * self-shadowing using screen-space dFdx/dFdy cotangent frames (zero vertex tangents required, 100% WebGPU native!).
 */
function buildPomUvAndCrevice(heightMap: THREE.DataTexture, pomScale: number) {
  const baseUv = uv();
  const toCam = cameraPosition.sub(positionWorld);
  const camDist = length(toCam);
  const viewDirW = toCam.div(max(camDist, float(0.0001)));
  const pomFade = float(1.0).sub(smoothstep(14.0, 68.0, camDist));

  const dp1 = dFdx(positionWorld);
  const dp2 = dFdy(positionWorld);
  const duv1 = dFdx(baseUv);
  const duv2 = dFdy(baseUv);
  const det = duv1.x.mul(duv2.y).sub(duv1.y.mul(duv2.x));
  const safeDet = select(abs(det).greaterThan(0.000001), det, float(1.0));
  const invDet = float(1.0).div(safeDet);

  const T = normalize(dp1.mul(duv2.y).sub(dp2.mul(duv1.y)).mul(invDet).add(vec3(0.00001, 0.0, 0.0)));
  const B = normalize(dp2.mul(duv1.x).sub(dp1.mul(duv2.x)).mul(invDet).add(vec3(0.0, 0.0, 0.00001)));
  const N = normalize(cross(dp1, dp2).add(vec3(0.0, 0.00001, 0.0)));

  const vTanZ = max(float(0.22), abs(dot(viewDirW, N)));
  const detGuard = select(abs(det).greaterThan(0.000001), float(1.0), float(0.0));
  const pDir = vec2(dot(viewDirW, T), dot(viewDirW, B))
    .div(vTanZ)
    .mul(float(pomScale).mul(pomFade))
    .mul(detGuard);

  // Branch-free 6-step parallax march with binary-like height refinement
  const dUv = pDir.mul(1.0 / 6.0);
  const h0 = texture(heightMap, baseUv).r;
  const uv1 = baseUv.sub(dUv.mul(float(1.0).sub(h0)));
  const h1 = texture(heightMap, uv1).r;
  const uv2 = uv1.sub(dUv.mul(max(float(0.0), float(0.83).sub(h1))));
  const h2 = texture(heightMap, uv2).r;
  const uv3 = uv2.sub(dUv.mul(max(float(0.0), float(0.66).sub(h2))));
  const h3 = texture(heightMap, uv3).r;
  const uv4 = uv3.sub(dUv.mul(max(float(0.0), float(0.50).sub(h3))));
  const h4 = texture(heightMap, uv4).r;
  const uv5 = uv4.sub(dUv.mul(max(float(0.0), float(0.30).sub(h4))));
  const finalH = texture(heightMap, uv5).r;

  // Soft mortar self-shadowing along live sun direction
  const sunDir = normalize(SHARED_AERIAL_UNIFORMS.uAtmoSunDir);
  const sunUvStep = vec2(dot(sunDir, T), dot(sunDir, B)).mul(float(pomScale * 0.42).mul(detGuard));
  const sunH = texture(heightMap, uv5.add(sunUvStep)).r;
  const selfShadow = float(1.0).sub(
    clamp(sunH.sub(finalH).mul(2.4), 0.0, 0.48).mul(pomFade).mul(SHARED_AERIAL_UNIFORMS.uAtmoDaylight),
  );
  const creviceAo = mix(float(1.0), float(0.64).add(finalH.mul(0.38)), pomFade).mul(selfShadow);

  return { pomUv: uv5, creviceAo };
}

/**
 * Native WebGPU / TSL road shader: optional world-space aggregate decoupling, wheel-rut & gutter
 * drainage puddles, optical wet darkening, animated concentric raindrop ripples, close-up dry
 * mineral glint, analytical anti-aliased Swiss road markings, and optional 6-step POM relief.
 */
function applyWetRoadTsl(
  material: MeshStandardNodeMaterial,
  albedoTex: THREE.Texture,
  roughnessTex: THREE.Texture | null,
  baseRoughness: number,
  uniforms: WetRoadUniforms,
  puddleBias = 1.0,
  pomHeightMap?: THREE.DataTexture,
  pomScale = 0.0,
  worldTileScale = 0.0,
  withSwissMarkings = false,
): WetRoadTexNodes {
  const sampleUv = pomHeightMap && pomScale > 0 ? buildPomUvAndCrevice(pomHeightMap, pomScale) : null;
  const baseRoadUv = uv();
  const texUv = sampleUv
    ? sampleUv.pomUv
    : worldTileScale > 0
      ? positionWorld.xz.mul(worldTileScale)
      : baseRoadUv;
  const albedoNode = texture(albedoTex);
  let baseCol = albedoNode.sample(texUv).rgb;
  const creviceMult = sampleUv ? sampleUv.creviceAo : float(1.0);

  // Wheel-rut & gutter drainage mask drives puddle pooling identically across albedo, roughness & normal!
  const rutMask = clamp(
    float(1.0).sub(min(abs(baseRoadUv.x.sub(0.30)), abs(baseRoadUv.x.sub(0.70))).mul(7.5)),
    0.0,
    1.0,
  );
  const gutterMask = max(
    smoothstep(0.14, 0.02, baseRoadUv.x),
    smoothstep(0.86, 0.98, baseRoadUv.x),
  );

  // Subtle tire-wear lane polishing on asphalt
  if (worldTileScale > 0) {
    baseCol = baseCol.mul(mix(float(1.0), float(0.88), rutMask));
  }

  // Analytical anti-aliased Swiss road markings decoupled from road width & station seams!
  let markingMask = float(0.0);
  if (withSwissMarkings) {
    const wearNoise = roadNoiseTsl(positionWorld.xz.mul(2.4)).mul(0.55).add(
      roadNoiseTsl(positionWorld.xz.mul(9.2)).mul(0.45),
    );
    const chip = float(0.76).add(wearNoise.mul(0.28));

    // Terracotta-red Swiss cycling lane accent (Radstreifen) inside right dashed yellow line
    const bikeLane = smoothstep(0.885, 0.892, baseRoadUv.x).mul(
      float(1.0).sub(smoothstep(0.950, 0.958, baseRoadUv.x)),
    );
    baseCol = mix(baseCol, vec3(0.56, 0.16, 0.14), bikeLane.mul(0.54).mul(chip));

    // Solid white edge lines
    const edgeL = smoothstep(0.032, 0.036, baseRoadUv.x).mul(float(1.0).sub(smoothstep(0.056, 0.060, baseRoadUv.x)));
    const edgeR = smoothstep(0.944, 0.948, baseRoadUv.x).mul(float(1.0).sub(smoothstep(0.968, 0.972, baseRoadUv.x)));

    // Dashed centerline (uv.y repeats at 0.1 -> period 1.0 == 10 m, dash = 3.6 m)
    const centerLineX = float(1.0).sub(smoothstep(0.010, 0.016, abs(baseRoadUv.x.sub(0.50))));
    const dashCenter = smoothstep(0.04, 0.07, fract(baseRoadUv.y)).mul(
      float(1.0).sub(smoothstep(0.40, 0.43, fract(baseRoadUv.y))),
    );
    const centerLine = centerLineX.mul(dashCenter);

    // Dashed yellow Swiss bike lane divider
    const bikeYellowX = float(1.0).sub(smoothstep(0.006, 0.011, abs(baseRoadUv.x.sub(0.880))));
    const dashBike = smoothstep(0.08, 0.14, fract(baseRoadUv.y.mul(4.0))).mul(
      float(1.0).sub(smoothstep(0.52, 0.58, fract(baseRoadUv.y.mul(4.0)))),
    );
    const bikeYellow = bikeYellowX.mul(dashBike);

    const whitePaint = clamp(edgeL.add(edgeR).add(centerLine), 0.0, 1.0).mul(0.90).mul(chip);
    const yellowPaint = bikeYellow.mul(0.88).mul(chip);
    baseCol = mix(baseCol, vec3(0.92, 0.93, 0.95), whitePaint);
    baseCol = mix(baseCol, vec3(0.95, 0.68, 0.06), yellowPaint);
    markingMask = clamp(whitePaint.add(yellowPaint), 0.0, 1.0);
  }

  const wetNoise = roadNoiseTsl(positionWorld.xz.mul(0.16))
    .mul(0.65)
    .add(roadNoiseTsl(positionWorld.xz.mul(0.55)).mul(0.35));
  const puddleMask = smoothstep(
    float(0.64).sub(uniforms.uWetness.mul(0.40)),
    float(0.86).sub(uniforms.uWetness.mul(0.34)),
    wetNoise.add(rutMask.mul(0.22)).add(gutterMask.mul(0.16)),
  )
    .mul(uniforms.uWetness)
    .mul(puddleBias);
  const dampFactor = clamp(uniforms.uWetness.mul(0.85).add(puddleMask.mul(0.45)), 0.0, 1.0);

  // Live sky-color Fresnel mirror reflection in wet rain puddles!
  const toRoadCam = cameraPosition.sub(positionWorld);
  const roadCamD = length(toRoadCam);
  const roadViewDir = toRoadCam.div(max(roadCamD, float(0.0001)));
  const pNdv = clamp(roadViewDir.y, 0.0, 1.0);
  const pInv = float(1.0).sub(pNdv);
  const pFresnel = clamp(float(0.08).add(pInv.mul(pInv).mul(pInv).mul(0.85)), 0.0, 0.92);
  const puddleSky = mix(
    SHARED_AERIAL_UNIFORMS.uAtmoZenithColor.mul(0.65),
    SHARED_AERIAL_UNIFORMS.uAtmoHorizonColor.mul(0.95),
    clamp(pInv.mul(1.2), 0.0, 1.0),
  );
  const dampRoadCol = baseCol.mul(creviceMult).mul(mix(float(1.0), float(0.46), dampFactor));
  material.colorNode = mix(dampRoadCol, puddleSky, puddleMask.mul(pFresnel).mul(0.58));

  // Roughness: close-up dry tarmac aggregate glint + thermoplastic retroreflective markings + wet film + mirror puddles
  const roughNode = roughnessTex ? texture(roughnessTex) : null;
  const baseR = roughNode ? roughNode.sample(texUv).r.mul(baseRoughness) : float(baseRoughness);
  const glintFade = float(1.0).sub(smoothstep(6.0, 22.0, roadCamD));
  const glint = smoothstep(0.955, 1.0, roadHashTsl(floor(positionWorld.xz.mul(22.0))))
    .mul(float(1.0).sub(uniforms.uWetness))
    .mul(glintFade);
  const dryR = mix(baseR.sub(glint.mul(0.16)), float(0.42), markingMask.mul(0.65));
  const wetRough = mix(dryR, dryR.mul(0.40), uniforms.uWetness);
  let finalRough = mix(wetRough, float(0.04), puddleMask);

  const rainActive = smoothstep(0.05, 0.25, uniforms.uRainIntensity).mul(smoothstep(0.12, 0.25, puddleMask));
  const rip = rainRippleTsl(positionWorld.xz, uniforms.uTime).add(
    rainRippleTsl(positionWorld.xz.add(vec2(3.7, 1.9)), uniforms.uTime.mul(1.13)),
  );
  finalRough = clamp(
    finalRough.add(abs(rip).mul(0.16).mul(min(float(1.0), uniforms.uRainIntensity.mul(0.18))).mul(rainActive)),
    0.04,
    0.95,
  );
  material.roughnessNode = finalRough;

  // Perturb road surface normal with animated concentric raindrop ripples so sky/specular reflections shimmer
  const ripDx = rainRippleTsl(positionWorld.xz.add(vec2(0.03, 0.0)), uniforms.uTime).sub(
    rainRippleTsl(positionWorld.xz.sub(vec2(0.03, 0.0)), uniforms.uTime),
  );
  const ripDz = rainRippleTsl(positionWorld.xz.add(vec2(0.0, 0.03)), uniforms.uTime).sub(
    rainRippleTsl(positionWorld.xz.sub(vec2(0.0, 0.03)), uniforms.uTime),
  );
  const ripStrength = min(float(1.0), uniforms.uRainIntensity.mul(0.22)).mul(rainActive).mul(0.45);
  const rippleWorldN = normalize(vec3(ripDx.mul(ripStrength), float(1.0), ripDz.mul(ripStrength)));
  material.normalNode = transformNormalToView(rippleWorldN);
  return { albedoNode, roughNode };
}

function buildAsphaltPbr(
  uniforms: WetRoadUniforms,
  disposables: Array<{ dispose: () => void }>,
  withLaneMarkings = true,
): { material: MeshStandardNodeMaterial; nodes: WetRoadTexNodes } {
  const size = 512;
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  for (let y = 0; y < size; y++) {
    const vNorm = y / size;
    for (let x = 0; x < size; x++) {
      const uNorm = x / size;
      // Tire wear tracks centered around u = 0.27 and u = 0.73
      const trackL = Math.exp(-Math.pow((uNorm - 0.27) / 0.11, 2));
      const trackR = Math.exp(-Math.pow((uNorm - 0.73) / 0.11, 2));
      const wear = Math.max(trackL, trackR);

      const coarse = valueNoise2D(uNorm * 24, vNorm * 24);
      const fine = hash2(x, y);
      const micro = valueNoise2D(uNorm * 96, vNorm * 96);

      // Subtle Swiss SMA-11 asphalt micro-aggregate (no artificial contour-loop tar squiggles)
      const patch = valueNoise2D(uNorm * 6 + 1.4, vNorm * 6 + 2.9);
      const hVal = Math.max(
        0,
        Math.min(1, 0.52 + (coarse - 0.5) * 0.16 + (fine - 0.5) * 0.24 + (micro - 0.5) * 0.14),
      );
      height[y * size + x] = hVal;

      // Wheel tracks polish aggregate slightly smoother
      rough[y * size + x] = Math.max(
        0.5,
        Math.min(0.95, 0.88 - wear * 0.18 + (fine - 0.5) * 0.08 + (patch - 0.5) * 0.05),
      );

      // Sun-bleached Swiss SMA-11 warm light-grey asphalt (realistic sunlit tarmac with dark tire tracks!)
      const baseShade = 102 + (coarse - 0.5) * 14 + (fine - 0.5) * 18 + (patch - 0.5) * 10 - wear * 11;
      const idx = (y * size + x) * 4;
      d[idx] = Math.max(24, Math.min(255, baseShade + 2));
      d[idx + 1] = Math.max(24, Math.min(255, baseShade + 2));
      d[idx + 2] = Math.max(26, Math.min(255, baseShade + 4));
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Authentic Swiss road markings with subtle aggregate wear/chipping (looks painted onto real rough tarmac!)
  const paintWeatheredRect = (rx: number, ry: number, rw: number, rh: number, r: number, g: number, b: number, maxAlpha: number) => {
    const imgCur = ctx.getImageData(rx, ry, rw, rh);
    const pd = imgCur.data;
    for (let py = 0; py < rh; py++) {
      for (let px = 0; px < rw; px++) {
        const wx = rx + px;
        const wy = ry + py;
        const edgeFade = Math.min(1, Math.min(px + 0.5, rw - px - 0.5) / 1.5);
        const chip = valueNoise2D(wx * 0.18, wy * 0.18) * 0.55 + hash2(wx, wy) * 0.45;
        const a = Math.max(0, Math.min(1, maxAlpha * edgeFade * (0.68 + chip * 0.42)));
        const i = (py * rw + px) * 4;
        pd[i] = Math.round(pd[i]! * (1 - a) + r * a);
        pd[i + 1] = Math.round(pd[i + 1]! * (1 - a) + g * a);
        pd[i + 2] = Math.round(pd[i + 2]! * (1 - a) + b * a);
      }
    }
    ctx.putImageData(imgCur, rx, ry);
  };

  const paintSwissMarkings = () => {
    if (!withLaneMarkings) return;
    // Authentic Swiss terracotta-red painted cycling lane accent (Radstreifen) inside right dashed yellow line
    paintWeatheredRect(size - 56, 0, 32, size, 198, 92, 86, 0.56);

    paintWeatheredRect(20, 0, 10, size, 246, 248, 250, 0.92);
    paintWeatheredRect(size - 26, 0, 10, size, 246, 248, 250, 0.92);
    paintWeatheredRect(size / 2 - 4, 32, 8, 176, 244, 246, 249, 0.88);
    paintWeatheredRect(size / 2 - 4, 288, 8, 176, 244, 246, 249, 0.88);
    for (let y = 14; y < size; y += 64) {
      paintWeatheredRect(size - 60, y, 5, 30, 248, 200, 32, 0.86);
    }
  };
  paintSwissMarkings();

  const albedo = new THREE.CanvasTexture(canvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  // Pure world-space tiled aggregate (analytical TSL markings handle lane stripes without width stretching!)
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.anisotropy = 8;

  // Upgrade asphalt albedo in-place with real CC0 Poly Haven photo-scanned European asphalt!
  if (typeof Image !== 'undefined' && typeof window !== 'undefined' && window.location?.protocol?.startsWith('http')) {
    const asphaltPhoto = new Image();
    asphaltPhoto.crossOrigin = 'anonymous';
    asphaltPhoto.onload = () => {
      ctx.drawImage(asphaltPhoto, 0, 0, size, size);
      // Lift slightly to sun-bleached Swiss highway tarmac
      ctx.fillStyle = 'rgba(175, 178, 182, 0.22)';
      ctx.fillRect(0, 0, size, size);
      albedo.needsUpdate = true;
    };
    asphaltPhoto.src = SCANNED_PBR_URLS.asphaltDiff;
  }

  const useScannedMaps =
    typeof document !== 'undefined' && typeof window !== 'undefined' && window.location?.protocol?.startsWith('http');
  const normalMap: THREE.Texture = useScannedMaps
    ? createInPlaceScannedTexture(SCANNED_PBR_URLS.asphaltNor, {
        size: 512,
        srgb: false,
        wrapS: THREE.RepeatWrapping,
        wrapT: THREE.RepeatWrapping,
        fallbackFill: '#8080ff',
      })
    : heightfieldToNormalTexture(height, size, 0.95);
  normalMap.wrapS = THREE.RepeatWrapping;

  const roughnessMap: THREE.Texture = useScannedMaps
    ? createInPlaceScannedTexture(SCANNED_PBR_URLS.asphaltRough, {
        size: 512,
        srgb: false,
        wrapS: THREE.RepeatWrapping,
        wrapT: THREE.RepeatWrapping,
        fallbackFill: '#cccccc',
      })
    : grayscaleToDataTexture(rough, size);
  roughnessMap.wrapS = THREE.RepeatWrapping;

  disposables.push(albedo, normalMap, roughnessMap);

  const mat = new MeshStandardNodeMaterial({
    normalMap,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughness: 1.0,
    metalness: 0.04,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const nodes = applyWetRoadTsl(mat, albedo, roughnessMap, 1.0, uniforms, 1.0, undefined, 0.0, 0.34, withLaneMarkings);
  disposables.push(mat);
  return { material: mat, nodes };
}

function buildCobblestonePbr(
  uniforms: WetRoadUniforms,
  disposables: Array<{ dispose: () => void }>,
): { material: MeshStandardNodeMaterial; nodes: WetRoadTexNodes } {
  const size = 512;
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  const rows = 20;
  const cols = 14;
  const cellH = size / rows;
  const cellW = size / cols;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      // Granite curb border blocks on left & right edges (iconic Via Tremola edging)
      const isCurb = x < 24 || x >= size - 24;
      if (isCurb) {
        const curbRow = Math.floor(y / 48);
        const curbFy = (y % 48) / 48;
        const joint = curbFy < 0.06 || curbFy > 0.94 ? 0.2 : 1.0;
        const shade = (128 + (hash2(curbRow, 7) - 0.5) * 22) * joint;
        height[idx] = 0.85 * joint;
        rough[idx] = 0.72;
        d[idx * 4] = shade;
        d[idx * 4 + 1] = shade;
        d[idx * 4 + 2] = shade - 2;
        d[idx * 4 + 3] = 255;
        continue;
      }

      // Slight Tremola fan arch wave across road width
      const uNorm = x / size;
      const archOffset = Math.sin(uNorm * Math.PI) * cellH * 1.1;
      const ay = (y + archOffset + size) % size;

      const row = Math.floor(ay / cellH);
      const stagger = (row % 2) * (cellW * 0.5);
      const ax = (x + stagger) % size;
      const col = Math.floor(ax / cellW);

      const fx = (ax % cellW) / cellW;
      const fy = (ay % cellH) / cellH;

      // Beveled stone crown (0 in dark sand mortar joints, 1 at rounded stone top)
      const edgeX = Math.min(fx, 1 - fx);
      const edgeY = Math.min(fy, 1 - fy);
      const bevel = Math.min(1, Math.min(edgeX, edgeY) / 0.16);
      const crown = Math.sin(fx * Math.PI) * Math.sin(fy * Math.PI);
      const microGrain = (hash2(x, y) - 0.5) * 0.12;
      const stoneSeed = hash2(col * 17 + 3, row * 31 + 11);

      const hVal = Math.max(0, Math.min(1, bevel * (0.62 + crown * 0.32) + microGrain));
      height[idx] = hVal;

      const isMortar = bevel < 0.35;
      rough[idx] = isMortar ? 0.96 : 0.58 + stoneSeed * 0.22;

      if (isMortar) {
        // Subtle alpine moss growing in outer-edge cobblestone seams!
        const edgeMoss = (uNorm < 0.16 || uNorm > 0.84) ? valueNoise2D(uNorm * 28, (y / size) * 28) * 0.65 : 0;
        const mShade = 40 + hash2(x, y) * 14;
        d[idx * 4] = Math.round(mShade + 4 - edgeMoss * 14);
        d[idx * 4 + 1] = Math.round(mShade + 2 + edgeMoss * 26);
        d[idx * 4 + 2] = Math.round(mShade - edgeMoss * 18);
      } else {
        // Slightly darker polished wheel tracks on historic Via Tremola stones
        const wheelTrack = Math.max(
          Math.exp(-Math.pow((uNorm - 0.30) / 0.12, 2)),
          Math.exp(-Math.pow((uNorm - 0.70) / 0.12, 2)),
        );
        const base = 104 + stoneSeed * 56 + (crown - 0.5) * 18 + microGrain * 50 - wheelTrack * 10;
        const warm = (stoneSeed - 0.4) * 14;
        d[idx * 4] = Math.max(40, Math.min(220, base + warm));
        d[idx * 4 + 1] = Math.max(40, Math.min(220, base + warm * 0.4));
        d[idx * 4 + 2] = Math.max(40, Math.min(220, base - warm * 0.3));
      }
      d[idx * 4 + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Stream real CC0 Poly Haven cobblestone_floor_02 PBR maps in browser; fall back to procedural canvas in Node/tests
  const useScanned =
    typeof document !== 'undefined' &&
    typeof window !== 'undefined' &&
    window.location?.protocol?.startsWith('http');
  const albedo = useScanned
    ? createInPlaceScannedTexture(SCANNED_PBR_URLS.cobbleDiff, {
        size: 512,
        srgb: true,
        wrapS: THREE.RepeatWrapping,
        wrapT: THREE.RepeatWrapping,
        fallbackFill: '#7f7c74',
      })
    : new THREE.CanvasTexture(canvas);
  if (!useScanned) {
    albedo.colorSpace = THREE.SRGBColorSpace;
    albedo.wrapS = THREE.ClampToEdgeWrapping;
    albedo.wrapT = THREE.RepeatWrapping;
    albedo.anisotropy = 8;
  }

  const normalMap = useScanned
    ? createInPlaceScannedTexture(SCANNED_PBR_URLS.cobbleNor, {
        size: 512,
        srgb: false,
        wrapS: THREE.RepeatWrapping,
        wrapT: THREE.RepeatWrapping,
        fallbackFill: '#8080ff',
      })
    : heightfieldToNormalTexture(height, size, 2.4);
  if (!useScanned) normalMap.wrapS = THREE.ClampToEdgeWrapping;
  const roughnessMap = useScanned
    ? createInPlaceScannedTexture(SCANNED_PBR_URLS.cobbleRough, {
        size: 512,
        srgb: false,
        wrapS: THREE.RepeatWrapping,
        wrapT: THREE.RepeatWrapping,
        fallbackFill: '#c8c8c8',
      })
    : grayscaleToDataTexture(rough, size);
  if (!useScanned) roughnessMap.wrapS = THREE.ClampToEdgeWrapping;
  const heightMap = grayscaleToDataTexture(height, size);
  heightMap.wrapS = useScanned ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;

  disposables.push(albedo, normalMap, roughnessMap, heightMap);

  const mat = new MeshStandardNodeMaterial({
    normalMap,
    normalScale: new THREE.Vector2(1.35, 1.35),
    roughness: 1.0,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  // 6-step binary-refined TSL Parallax Occlusion Mapping + self-shadowing on Via Tremola cobblestones!
  const nodes = applyWetRoadTsl(mat, albedo, roughnessMap, 1.0, uniforms, 0.85, heightMap, 0.036);
  disposables.push(mat);
  return { material: mat, nodes };
}

function buildGravelPbr(
  uniforms: WetRoadUniforms,
  disposables: Array<{ dispose: () => void }>,
): { material: MeshStandardNodeMaterial; nodes: WetRoadTexNodes } {
  const size = 256;
  const height = new Float32Array(size * size);
  const rough = new Float32Array(size * size);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const u = x / size;
      const v = y / size;
      const pebbles = valueNoise2D(u * 48, v * 48) * 0.5 + hash2(x, y) * 0.5;
      const grassCenter = Math.exp(-Math.pow((u - 0.5) / 0.08, 2)) * 0.35;
      height[idx] = pebbles;
      rough[idx] = 0.94;
      const shade = 135 + (pebbles - 0.5) * 55;
      d[idx * 4] = Math.round(shade * (1 - grassCenter * 0.45));
      d[idx * 4 + 1] = Math.round(shade * (0.96 - grassCenter * 0.1));
      d[idx * 4 + 2] = Math.round(shade * (0.86 - grassCenter * 0.55));
      d[idx * 4 + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const albedo = new THREE.CanvasTexture(canvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.ClampToEdgeWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.anisotropy = 8;

  const normalMap = heightfieldToNormalTexture(height, size, 1.8);
  const roughnessMap = grayscaleToDataTexture(rough, size);
  disposables.push(albedo, normalMap, roughnessMap);

  const mat = new MeshStandardNodeMaterial({
    normalMap,
    normalScale: new THREE.Vector2(1.0, 1.0),
    roughness: 1.0,
    metalness: 0.0,
  });
  const nodes = applyWetRoadTsl(mat, albedo, roughnessMap, 1.0, uniforms, 0.55);
  disposables.push(mat);
  return { material: mat, nodes };
}

function buildSimpleSurfacePbr(
  kind: 'concrete' | 'wood',
  uniforms: WetRoadUniforms,
  disposables: Array<{ dispose: () => void }>,
): MeshStandardNodeMaterial {
  const size = 256;
  const height = new Float32Array(size * size);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      if (kind === 'concrete') {
        const joint = y % 64 < 2 ? 0.25 : 1.0;
        const grain = (hash2(x, y) - 0.5) * 14;
        height[idx] = 0.7 * joint + (hash2(x, y) - 0.5) * 0.1;
        const s = (138 + grain) * joint;
        d[idx * 4] = s;
        d[idx * 4 + 1] = s;
        d[idx * 4 + 2] = s - 3;
      } else {
        const plank = Math.floor(y / 24);
        const gap = y % 24 < 2 ? 0.2 : 1.0;
        const streak = valueNoise2D((x / size) * 4, (y / size) * 32);
        const pVar = (hash2(plank, 3) - 0.5) * 24;
        height[idx] = gap * (0.65 + streak * 0.25);
        d[idx * 4] = Math.max(20, (118 + pVar + streak * 20) * gap);
        d[idx * 4 + 1] = Math.max(15, (86 + pVar * 0.8 + streak * 14) * gap);
        d[idx * 4 + 2] = Math.max(12, (58 + pVar * 0.6 + streak * 10) * gap);
      }
      d[idx * 4 + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const albedo = new THREE.CanvasTexture(canvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.ClampToEdgeWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  const normalMap = heightfieldToNormalTexture(height, size, 1.5);
  disposables.push(albedo, normalMap);

  const baseRough = kind === 'concrete' ? 0.82 : 0.86;
  const mat = new MeshStandardNodeMaterial({
    normalMap,
    roughness: baseRough,
    metalness: 0.02,
  });
  applyWetRoadTsl(mat, albedo, null, baseRough, uniforms, 0.75);
  disposables.push(mat);
  return mat;
}

function buildRetainingWallPbr(
  disposables: Array<{ dispose: () => void }>,
): MeshStandardNodeMaterial {
  const size = 256;
  const height = new Float32Array(size * size);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  const rows = 8;
  const cols = 4;
  const rH = size / rows;
  const cW = size / cols;

  for (let y = 0; y < size; y++) {
    const row = Math.floor(y / rH);
    const fy = (y % rH) / rH;
    const stag = (row % 2) * (cW * 0.5);
    for (let x = 0; x < size; x++) {
      const idx = y * size + x;
      const sx = (x + stag) % size;
      const col = Math.floor(sx / cW);
      const fx = (sx % cW) / cW;
      const mortar = fx < 0.028 || fx > 0.972 || fy < 0.045 || fy > 0.955;
      const blockVar = hash2(col * 19 + 5, row * 23 + 7);
      const n = valueNoise2D((x / size) * 20, (y / size) * 20);
      height[idx] = mortar ? 0.36 : 0.62 + n * 0.24;

      const shade = mortar ? 86 : 106 + blockVar * 28 + (n - 0.5) * 18;
      d[idx * 4] = shade + 4;
      d[idx * 4 + 1] = shade + 2;
      d[idx * 4 + 2] = shade - 3;
      d[idx * 4 + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const useScannedStone =
    typeof document !== 'undefined' && typeof window !== 'undefined' && window.location?.protocol?.startsWith('http');
  const albedo: THREE.Texture = useScannedStone
    ? createInPlaceScannedTexture(SCANNED_PBR_URLS.stoneWallDiff, {
        size: 512,
        srgb: true,
        fallbackFill: '#7a7872',
      })
    : (() => {
        const t = new THREE.CanvasTexture(canvas);
        t.colorSpace = THREE.SRGBColorSpace;
        t.wrapS = THREE.RepeatWrapping;
        t.wrapT = THREE.RepeatWrapping;
        t.anisotropy = 4;
        return t;
      })();

  const normalMap: THREE.Texture = useScannedStone
    ? createInPlaceScannedTexture(SCANNED_PBR_URLS.stoneWallNor, {
        size: 512,
        srgb: false,
        fallbackFill: '#8080ff',
      })
    : heightfieldToNormalTexture(height, size, 1.45);
  const heightMap = grayscaleToDataTexture(height, size);
  disposables.push(albedo, normalMap, heightMap);

  const mat = new MeshStandardNodeMaterial({
    normalMap,
    normalScale: new THREE.Vector2(1.1, 1.1),
    roughness: 0.92,
    metalness: 0.0,
  });
  const { pomUv, creviceAo } = buildPomUvAndCrevice(heightMap, 0.022);
  mat.colorNode = texture(albedo, pomUv).rgb.mul(creviceAo);
  disposables.push(mat);
  return mat;
}

function buildSidewalkPbr(
  uniforms: WetRoadUniforms,
  disposables: Array<{ dispose: () => void }>,
): MeshStandardNodeMaterial {
  const size = 256;
  const height = new Float32Array(size * size);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  // u in [0..0.18]: Swiss light-grey granite Randstein curb stones; [0.18..1.0]: smooth paved Trottoir asphalt
  for (let y = 0; y < size; y++) {
    const vNorm = y / size;
    for (let x = 0; x < size; x++) {
      const uNorm = x / size;
      const idx = y * size + x;
      const fine = hash2(x, y);
      const coarse = valueNoise2D(uNorm * 16, vNorm * 16);

      if (uNorm < 0.18) {
        // Granite Randstein curb blocks (1m joints along road)
        const joint = y % 64 < 3 ? 0.55 : 1.0;
        const seam = uNorm > 0.155 ? 0.68 : 1.0;
        const s = (166 + (coarse - 0.5) * 18 + (fine - 0.5) * 14) * joint * seam;
        height[idx] = 0.82 * joint * seam;
        d[idx * 4] = Math.max(30, Math.min(255, s + 2));
        d[idx * 4 + 1] = Math.max(30, Math.min(255, s + 1));
        d[idx * 4 + 2] = Math.max(30, Math.min(255, s - 2));
      } else {
        // Fine-aggregate sunlit warm-grey Swiss Trottoir pedestrian pavement
        const s = 132 + (coarse - 0.5) * 12 + (fine - 0.5) * 12;
        height[idx] = 0.55 + (fine - 0.5) * 0.12;
        d[idx * 4] = Math.max(30, Math.min(255, s + 3));
        d[idx * 4 + 1] = Math.max(30, Math.min(255, s + 2));
        d[idx * 4 + 2] = Math.max(30, Math.min(255, s));
      }
      d[idx * 4 + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const albedo = new THREE.CanvasTexture(canvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.ClampToEdgeWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.anisotropy = 8;
  const normalMap = heightfieldToNormalTexture(height, size, 1.1);
  disposables.push(albedo, normalMap);

  const mat = new MeshStandardNodeMaterial({
    normalMap,
    normalScale: new THREE.Vector2(0.45, 0.45),
    roughness: 0.86,
    metalness: 0.02,
  });
  applyWetRoadTsl(mat, albedo, null, 0.86, uniforms, 0.65);
  disposables.push(mat);
  return mat;
}

export function createRoadMaterialSuite(): RoadMaterialSuite {
  const disposables: Array<{ dispose: () => void }> = [];
  const uniforms: WetRoadUniforms = {
    uWetness: uniform(0.0),
    uRainIntensity: uniform(0.0),
    uTime: uniform(0.0),
  };

  let suiteDisposed = false;
  let ktx2Started = false;
  const asphaltBuilt = buildAsphaltPbr(uniforms, disposables, true);
  const asphaltUnmarkedBuilt = buildAsphaltPbr(uniforms, disposables, false);
  const cobblestoneBuilt = buildCobblestonePbr(uniforms, disposables);
  const gravelBuilt = buildGravelPbr(uniforms, disposables);
  const asphalt = asphaltBuilt.material;
  const asphaltUnmarked = asphaltUnmarkedBuilt.material;
  const cobblestone = cobblestoneBuilt.material;
  const gravel = gravelBuilt.material;
  const concrete = buildSimpleSurfacePbr('concrete', uniforms, disposables);
  const wood = buildSimpleSurfacePbr('wood', uniforms, disposables);
  const sidewalk = buildSidewalkPbr(uniforms, disposables);
  const retainingWall = buildRetainingWallPbr(disposables);

  const tunnelLining = new THREE.MeshStandardMaterial({
    color: 0x3b3e42,
    roughness: 0.92,
    metalness: 0.05,
    side: THREE.DoubleSide,
  });
  const bridgeConcrete = new THREE.MeshStandardMaterial({
    color: 0x9aa0a6,
    roughness: 0.85,
    metalness: 0.05,
  });
  const guardrailSteel = new THREE.MeshStandardMaterial({
    color: 0x788088,
    roughness: 0.44,
    metalness: 0.62,
    side: THREE.DoubleSide,
  });
  applyAerialPerspectiveToMaterial(tunnelLining, 'tunnel');
  applyAerialPerspectiveToMaterial(bridgeConcrete, 'bridge');
  applyAerialPerspectiveToMaterial(guardrailSteel, 'guardrail');
  disposables.push(tunnelLining, bridgeConcrete, guardrailSteel);

  return {
    surfaces: { asphalt, cobblestone, gravel, concrete, wood },
    asphaltUnmarked,
    sidewalk,
    retainingWall,
    tunnelLining,
    bridgeConcrete,
    guardrailSteel,
    uniforms,
    upgradePbrTexturesToKtx2: async () => {
      if (ktx2Started || suiteDisposed || !isKtx2SupportReady()) return 0;
      ktx2Started = true;
      const jobs: ReadonlyArray<[ReturnType<typeof texture> | null, string, boolean]> = [
        [cobblestoneBuilt.nodes.albedoNode, SCANNED_KTX2_URLS.cobbleDiff, true],
        [cobblestoneBuilt.nodes.roughNode, SCANNED_KTX2_URLS.cobbleRough, false],
        [gravelBuilt.nodes.albedoNode, SCANNED_KTX2_URLS.gravelDiff, true],
        [gravelBuilt.nodes.roughNode, SCANNED_KTX2_URLS.gravelRough, false],
        [asphaltBuilt.nodes.roughNode, SCANNED_KTX2_URLS.asphaltRough, false],
        [asphaltUnmarkedBuilt.nodes.roughNode, SCANNED_KTX2_URLS.asphaltRough, false],
      ];
      let upgraded = 0;
      for (const [node, url, srgb] of jobs) {
        if (!node) continue;
        const ktxTex = await loadOptionalKtx2Texture(url, srgb);
        if (!ktxTex) continue;
        if (suiteDisposed) {
          ktxTex.dispose();
          return upgraded;
        }
        disposables.push(ktxTex);
        node.value = ktxTex;
        upgraded++;
      }
      return upgraded;
    },
    dispose: () => {
      suiteDisposed = true;
      for (const d of disposables) d.dispose();
    },
  };
}

/**
 * Generates an authentic Swiss blue-trimmed alpine pass summit sign CanvasTexture.
 */
export function createSwissPassSignTexture(
  passTitle: string,
  elevationM: number,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;

  // Classic Swiss road sign white plate with blue border
  ctx.fillStyle = '#0f4c81';
  ctx.fillRect(0, 0, 512, 256);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(14, 14, 484, 228);

  // Small Swiss red cross emblem top-left
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(32, 32, 46, 46);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(50, 40, 10, 30);
  ctx.fillRect(40, 50, 30, 10);

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 34px system-ui, sans-serif';
  ctx.textAlign = 'center';
  const shortTitle = passTitle.split('—')[0]!.trim().slice(0, 22).toUpperCase();
  ctx.fillText(shortTitle, 278, 92);

  ctx.fillStyle = '#0f4c81';
  ctx.font = '800 54px system-ui, sans-serif';
  ctx.fillText(`${Math.round(elevationM)} m ü. M.`, 256, 178);

  ctx.fillStyle = '#475569';
  ctx.font = '600 20px system-ui, sans-serif';
  ctx.fillText('PASSHÖHE · COL · PASSO', 256, 220);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Generates an alpine climb km-to-summit roadside milestone sign (e.g. "2 km · 8.1%").
 */
export function createKmMilestoneSignTexture(
  kmRemaining: number,
  gradePct: number,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 192;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#eab308';
  ctx.fillRect(0, 0, 256, 192);
  ctx.fillStyle = '#fefce8';
  ctx.fillRect(10, 10, 236, 172);

  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'center';
  ctx.font = '900 54px system-ui, sans-serif';
  ctx.fillText(`${kmRemaining} km`, 128, 86);

  ctx.fillStyle = '#b91c1c';
  ctx.font = '800 40px system-ui, sans-serif';
  ctx.fillText(`Ø ${gradePct.toFixed(1)}%`, 128, 152);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Generates an iconic Swiss red-and-white "Veloland Schweiz" national cycling route sign.
 */
export function createVelolandSignTexture(
  routeNumber: string,
  destination: string,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 160;
  const ctx = canvas.getContext('2d')!;

  // Authentic Swiss burgundy-red Veloland cycling signpost
  ctx.fillStyle = '#a61c2e';
  ctx.fillRect(0, 0, 256, 160);
  ctx.strokeStyle = '#f8fafc';
  ctx.lineWidth = 6;
  ctx.strokeRect(8, 8, 240, 144);

  // Top-left white bike icon proxy (two wheels + diamond frame)
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(46, 56, 14, 0, Math.PI * 2);
  ctx.arc(92, 56, 14, 0, Math.PI * 2);
  ctx.moveTo(46, 56);
  ctx.lineTo(68, 36);
  ctx.lineTo(92, 56);
  ctx.moveTo(68, 36);
  ctx.lineTo(74, 56);
  ctx.lineTo(46, 56);
  ctx.stroke();

  // Official turquoise-blue national route number square (SchweizMobil Veloland!)
  ctx.fillStyle = '#0284c7';
  ctx.fillRect(178, 24, 52, 52);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.strokeRect(178, 24, 52, 52);
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 34px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(routeNumber, 204, 62);

  // Destination text
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 24px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(destination.slice(0, 14).toUpperCase(), 24, 126);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Generates a crisp square Swiss National Flag CanvasTexture (for pass summit flagpoles).
 */
export function createSwissFlagTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(104, 44, 48, 168);
  ctx.fillRect(44, 104, 168, 48);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export interface NetworkRoadMaterialSuite {
  major: MeshStandardNodeMaterial;
  minor: MeshStandardNodeMaterial;
  uniforms: WetRoadUniforms;
  upgradePbrTexturesToKtx2?: () => Promise<number>;
  dispose: () => void;
}

interface WetRoadTexNodes {
  albedoNode: ReturnType<typeof texture>;
  roughNode: ReturnType<typeof texture> | null;
}

function buildNetworkAsphaltMaterial(
  isMajor: boolean,
  uniforms: WetRoadUniforms,
  disposables: Array<{ dispose: () => void }>,
): MeshStandardNodeMaterial {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const d = img.data;

  // UV x in [0..0.12] and [0.88..1.0] is the sloped gravel/curb apron; [0.12..0.88] is paved asphalt
  for (let y = 0; y < size; y++) {
    const vNorm = y / size;
    for (let x = 0; x < size; x++) {
      const uNorm = x / size;
      const coarse = valueNoise2D(uNorm * 18, vNorm * 18);
      const fine = hash2(x, y);
      const idx = (y * size + x) * 4;

      if (uNorm < 0.12 || uNorm > 0.88) {
        // Natural dark earthy gravel/verge apron blending smoothly into alpine meadows
        const s = 56 + (coarse - 0.5) * 14 + (fine - 0.5) * 16;
        d[idx] = Math.max(20, Math.min(255, s + 2));
        d[idx + 1] = Math.max(22, Math.min(255, s + 6));
        d[idx + 2] = Math.max(18, Math.min(255, s - 6));
      } else {
        // Sun-bleached Swiss SMA-11 asphalt matching our primary road deck
        const base = isMajor ? 98 : 106;
        const s = base + (coarse - 0.5) * 14 + (fine - 0.5) * 16;
        d[idx] = Math.max(22, Math.min(255, s + 2));
        d[idx + 1] = Math.max(22, Math.min(255, s + 2));
        d[idx + 2] = Math.max(24, Math.min(255, s + 4));
      }
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const paintNetLines = () => {
    if (isMajor) {
      // Crisp Swiss white edge lines & dashed center line (no yellow cycling line -> visually distinct from active route!)
      const leftEdge = Math.round(size * 0.145);
      const rightEdge = Math.round(size * 0.855);
      ctx.fillStyle = 'rgba(236, 240, 244, 0.85)';
      ctx.fillRect(leftEdge, 0, 4, size);
      ctx.fillRect(rightEdge - 4, 0, 4, size);

      ctx.fillStyle = 'rgba(234, 238, 242, 0.78)';
      ctx.fillRect(size / 2 - 2, 18, 4, 88);
      ctx.fillRect(size / 2 - 2, 146, 4, 88);
    } else {
      // Subtle dark granite curb edge line on village/residential side streets
      ctx.fillStyle = 'rgba(98, 102, 106, 0.45)';
      ctx.fillRect(Math.round(size * 0.12), 0, 3, size);
      ctx.fillRect(Math.round(size * 0.88) - 3, 0, 3, size);
    }
  };
  paintNetLines();

  const albedo = new THREE.CanvasTexture(canvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.ClampToEdgeWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.anisotropy = 8;

  if (typeof Image !== 'undefined' && typeof window !== 'undefined' && window.location?.protocol?.startsWith('http')) {
    const netPhoto = new Image();
    netPhoto.crossOrigin = 'anonymous';
    netPhoto.onload = () => {
      const roadX = Math.round(size * 0.12);
      const roadW = Math.round(size * 0.76);
      ctx.drawImage(netPhoto, roadX, 0, roadW, size);
      ctx.fillStyle = isMajor ? 'rgba(170, 174, 178, 0.22)' : 'rgba(182, 185, 188, 0.28)';
      ctx.fillRect(roadX, 0, roadW, size);
      paintNetLines();
      albedo.needsUpdate = true;
    };
    netPhoto.src = SCANNED_PBR_URLS.asphaltDiff;
  }
  disposables.push(albedo);

  const netRough = isMajor ? 0.82 : 0.88;
  const mat = new MeshStandardNodeMaterial({
    roughness: netRough,
    metalness: 0.04,
    polygonOffset: true,
    // Pull surrounding roads cleanly ABOVE terrain (+2/+3/+5) while staying BELOW the active route (-2/-4) at junctions!
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  });
  applyWetRoadTsl(mat, albedo, null, netRough, uniforms, isMajor ? 0.9 : 0.65);
  disposables.push(mat);
  return mat;
}

/**
 * Shared wet-capable PBR material pair for the surrounding Swiss road network
 * (intersecting main roads & village streets from swisstopo MVT `transportation`).
 */
export function createNetworkRoadMaterialSuite(): NetworkRoadMaterialSuite {
  const disposables: Array<{ dispose: () => void }> = [];
  const uniforms: WetRoadUniforms = {
    uWetness: uniform(0.0),
    uRainIntensity: uniform(0.0),
    uTime: uniform(0.0),
  };
  const major = buildNetworkAsphaltMaterial(true, uniforms, disposables);
  const minor = buildNetworkAsphaltMaterial(false, uniforms, disposables);
  return {
    major,
    minor,
    uniforms,
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
