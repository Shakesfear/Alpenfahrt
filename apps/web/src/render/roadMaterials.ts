import * as THREE from 'three';
import type { SurfaceType } from '@swiss-cycling/shared';
import {
  applyAerialPerspectiveToMaterial,
  injectAerialPerspective,
} from './aerialPerspective.js';

export interface WetRoadUniforms {
  uWetness: { value: number };
  uRainIntensity: { value: number };
  uTime: { value: number };
}

export interface RoadMaterialSuite {
  surfaces: Record<SurfaceType, THREE.MeshStandardMaterial>;
  retainingWall: THREE.MeshStandardMaterial;
  tunnelLining: THREE.MeshStandardMaterial;
  bridgeConcrete: THREE.MeshStandardMaterial;
  guardrailSteel: THREE.MeshStandardMaterial;
  uniforms: WetRoadUniforms;
  dispose: () => void;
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

/**
 * Injects 4-step Parallax Occlusion Mapping (POM) + mortar-crevice self-shadowing
 * using screen-space dFdx/dFdy cotangent frames (zero vertex tangents required).
 * Works on both Gotthard Tremola cobblestones and Swiss dry-stone retaining walls!
 */
function injectPomRelief(
  shader: THREE.WebGLProgramParametersWithUniforms,
  heightMap: THREE.DataTexture,
  pomScale: number,
  worldPosVar: string,
): void {
  shader.uniforms['uPomHeightMap'] = { value: heightMap };
  shader.fragmentShader = shader.fragmentShader
    .replace(
      '#include <common>',
      `#include <common>
      uniform sampler2D uPomHeightMap;
      vec2 computePomUv(vec2 baseUv, vec3 worldPos, vec3 viewDirW, float scale, out float outHeight) {
        vec3 dp1 = dFdx(worldPos);
        vec3 dp2 = dFdy(worldPos);
        vec2 duv1 = dFdx(baseUv);
        vec2 duv2 = dFdy(baseUv);
        float det = duv1.x * duv2.y - duv1.y * duv2.x;
        if (abs(det) < 1e-6) {
          outHeight = texture2D(uPomHeightMap, baseUv).r;
          return baseUv;
        }
        float invDet = 1.0 / det;
        vec3 T = normalize((dp1 * duv2.y - dp2 * duv1.y) * invDet + vec3(1e-5, 0.0, 0.0));
        vec3 B = normalize((-dp1 * duv2.x + dp2 * duv1.x) * invDet + vec3(0.0, 0.0, 1e-5));
        vec3 N = normalize(cross(dp1, dp2) + vec3(0.0, 1e-5, 0.0));
        vec3 vTan = vec3(dot(viewDirW, T), dot(viewDirW, B), max(0.22, abs(dot(viewDirW, N))));
        vec2 pDir = (vTan.xy / vTan.z) * scale;
        // 4-step linear height-map raymarch with sub-step linear interpolation
        const float numSteps = 4.0;
        float stepDepth = 1.0 / numSteps;
        vec2 dUv = pDir * stepDepth;
        vec2 curUv = baseUv;
        float curLayer = 0.0;
        float curH = texture2D(uPomHeightMap, curUv).r;
        float prevH = curH;
        for (int i = 0; i < 4; i++) {
          if (curLayer >= 1.0 - curH) break;
          prevH = curH;
          curUv -= dUv;
          curLayer += stepDepth;
          curH = texture2D(uPomHeightMap, curUv).r;
        }
        float afterD = (1.0 - curH) - curLayer;
        float beforeD = (1.0 - prevH) - (curLayer - stepDepth);
        float weight = clamp(afterD / max(afterD - beforeD, 1e-4), 0.0, 1.0);
        vec2 finalUv = mix(curUv, curUv + dUv, weight);
        outHeight = texture2D(uPomHeightMap, finalUv).r;
        return finalUv;
      }`,
    )
    .replace(
      '#include <map_fragment>',
      `float pomCreviceH = 1.0;
      #ifdef USE_MAP
        vec3 pomViewW = normalize(cameraPosition - ${worldPosVar} + vec3(0.0, 1e-5, 0.0));
        float pomFade = 1.0 - smoothstep(14.0, 68.0, length(cameraPosition - ${worldPosVar}));
        vec2 pomUv = pomFade > 0.01
          ? computePomUv(vMapUv, ${worldPosVar}, pomViewW, ${pomScale.toFixed(4)} * pomFade, pomCreviceH)
          : vMapUv;
        vec4 sampledDiffuseColor = texture2D( map, pomUv );
        diffuseColor *= sampledDiffuseColor;
        // Subtle crevice ambient occlusion inside deep cobble/ashlar mortar joints
        diffuseColor.rgb *= mix(1.0, 0.68 + 0.36 * pomCreviceH, pomFade);
      #endif`,
    );
}

/**
 * Injects world-space puddles, optical wet darkening, mirror roughness reduction,
 * animated concentric raindrop ripples, and optional 4-step POM into a road material.
 */
function applyWetRoadShader(
  material: THREE.MeshStandardMaterial,
  uniforms: WetRoadUniforms,
  puddleBias = 1.0,
  pomHeightMap?: THREE.DataTexture,
  pomScale = 0.0,
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uWetness'] = uniforms.uWetness;
    shader.uniforms['uRainIntensity'] = uniforms.uRainIntensity;
    shader.uniforms['uTime'] = uniforms.uTime;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vRoadWorldPos;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vRoadWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWetness;
        uniform float uRainIntensity;
        uniform float uTime;
        varying vec3 vRoadWorldPos;

        float roadHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float roadNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(roadHash(i), roadHash(i + vec2(1.0, 0.0)), u.x),
            mix(roadHash(i + vec2(0.0, 1.0)), roadHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float rainRipple(vec2 wp, float t) {
          vec2 cell = floor(wp * 2.2);
          vec2 f = fract(wp * 2.2) - 0.5;
          float rnd = roadHash(cell);
          float phase = fract(t * 1.45 + rnd);
          float dist = length(f);
          float ring = sin((dist - phase * 0.45) * 42.0) * exp(-dist * 7.5) * (1.0 - phase);
          return ring * step(dist, 0.48);
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float wetNoise = roadNoise(vRoadWorldPos.xz * 0.16) * 0.65 + roadNoise(vRoadWorldPos.xz * 0.55) * 0.35;
        float puddleMask = smoothstep(0.62 - uWetness * 0.42, 0.85 - uWetness * 0.35, wetNoise) * uWetness * ${puddleBias.toFixed(2)};
        float dampFactor = clamp(uWetness * 0.85 + puddleMask * 0.45, 0.0, 1.0);
        // Porous wet stone/asphalt absorbs light and darkens realistically
        diffuseColor.rgb *= mix(1.0, 0.48, dampFactor);`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float wNoiseR = roadNoise(vRoadWorldPos.xz * 0.16) * 0.65 + roadNoise(vRoadWorldPos.xz * 0.55) * 0.35;
        float pMaskR = smoothstep(0.62 - uWetness * 0.42, 0.85 - uWetness * 0.35, wNoiseR) * uWetness * ${puddleBias.toFixed(2)};
        // Subtle close-up mineral aggregate glint on dry sun-warmed tarmac (faded cleanly past 20m)
        float roadCamD = length(cameraPosition - vRoadWorldPos);
        float glintFade = 1.0 - smoothstep(6.0, 22.0, roadCamD);
        float glint = smoothstep(0.955, 1.0, roadHash(floor(vRoadWorldPos.xz * 22.0))) * (1.0 - uWetness) * glintFade;
        float wetRough = mix(roughnessFactor - glint * 0.16, roughnessFactor * 0.40, uWetness);
        roughnessFactor = mix(wetRough, 0.04, pMaskR);
        if (uRainIntensity > 0.05 && pMaskR > 0.12) {
          float rip = rainRipple(vRoadWorldPos.xz, uTime) + rainRipple(vRoadWorldPos.xz + vec2(3.7, 1.9), uTime * 1.13);
          roughnessFactor = clamp(roughnessFactor + abs(rip) * 0.16 * min(1.0, uRainIntensity * 0.18), 0.04, 0.95);
        }`,
      );
    if (pomHeightMap && pomScale > 0) {
      injectPomRelief(shader, pomHeightMap, pomScale, 'vRoadWorldPos');
    }
    injectAerialPerspective(shader);
  };
  material.customProgramCacheKey = () =>
    `swiss-wet-road-${puddleBias.toFixed(2)}-${pomScale.toFixed(3)}-p5`;
}

function buildAsphaltPbr(
  uniforms: WetRoadUniforms,
  disposables: Array<{ dispose: () => void }>,
): THREE.MeshStandardMaterial {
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

      const baseShade = 54 + (coarse - 0.5) * 12 + (fine - 0.5) * 16 + (patch - 0.5) * 8 - wear * 8;
      const idx = (y * size + x) * 4;
      d[idx] = Math.max(12, Math.min(255, baseShade));
      d[idx + 1] = Math.max(14, Math.min(255, baseShade + 2));
      d[idx + 2] = Math.max(17, Math.min(255, baseShade + 5));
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

  paintWeatheredRect(22, 0, 10, size, 240, 243, 246, 0.90);
  paintWeatheredRect(size - 32, 0, 10, size, 240, 243, 246, 0.90);
  paintWeatheredRect(size / 2 - 4, 32, 8, 176, 236, 239, 243, 0.84);
  paintWeatheredRect(size / 2 - 4, 288, 8, 176, 236, 239, 243, 0.84);
  for (let y = 16; y < size; y += 64) {
    paintWeatheredRect(size - 44, y, 4, 28, 245, 196, 24, 0.74);
  }

  const albedo = new THREE.CanvasTexture(canvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.ClampToEdgeWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.anisotropy = 8;

  const normalMap = heightfieldToNormalTexture(height, size, 0.95);
  normalMap.wrapS = THREE.ClampToEdgeWrapping;
  const roughnessMap = grayscaleToDataTexture(rough, size);
  roughnessMap.wrapS = THREE.ClampToEdgeWrapping;

  disposables.push(albedo, normalMap, roughnessMap);

  const mat = new THREE.MeshStandardMaterial({
    map: albedo,
    normalMap,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap,
    roughness: 1.0,
    metalness: 0.04,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  applyWetRoadShader(mat, uniforms, 1.0);
  disposables.push(mat);
  return mat;
}

function buildCobblestonePbr(
  uniforms: WetRoadUniforms,
  disposables: Array<{ dispose: () => void }>,
): THREE.MeshStandardMaterial {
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
        const mShade = 42 + hash2(x, y) * 14;
        d[idx * 4] = mShade + 4;
        d[idx * 4 + 1] = mShade + 2;
        d[idx * 4 + 2] = mShade;
      } else {
        const base = 104 + stoneSeed * 56 + (crown - 0.5) * 18 + microGrain * 50;
        const warm = (stoneSeed - 0.4) * 14;
        d[idx * 4] = Math.max(40, Math.min(220, base + warm));
        d[idx * 4 + 1] = Math.max(40, Math.min(220, base + warm * 0.4));
        d[idx * 4 + 2] = Math.max(40, Math.min(220, base - warm * 0.3));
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

  const normalMap = heightfieldToNormalTexture(height, size, 2.4);
  normalMap.wrapS = THREE.ClampToEdgeWrapping;
  const roughnessMap = grayscaleToDataTexture(rough, size);
  roughnessMap.wrapS = THREE.ClampToEdgeWrapping;
  const heightMap = grayscaleToDataTexture(height, size);
  heightMap.wrapS = THREE.ClampToEdgeWrapping;

  disposables.push(albedo, normalMap, roughnessMap, heightMap);

  const mat = new THREE.MeshStandardMaterial({
    map: albedo,
    normalMap,
    normalScale: new THREE.Vector2(1.35, 1.35),
    roughnessMap,
    roughness: 1.0,
    metalness: 0.05,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  // Phase P5: 4-step Parallax Occlusion Mapping on iconic Gotthard Tremola cobblestones!
  applyWetRoadShader(mat, uniforms, 0.85, heightMap, 0.032);
  disposables.push(mat);
  return mat;
}

function buildGravelPbr(
  uniforms: WetRoadUniforms,
  disposables: Array<{ dispose: () => void }>,
): THREE.MeshStandardMaterial {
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

  const mat = new THREE.MeshStandardMaterial({
    map: albedo,
    normalMap,
    normalScale: new THREE.Vector2(1.0, 1.0),
    roughnessMap,
    roughness: 1.0,
    metalness: 0.0,
  });
  applyWetRoadShader(mat, uniforms, 0.55);
  disposables.push(mat);
  return mat;
}

function buildSimpleSurfacePbr(
  kind: 'concrete' | 'wood',
  uniforms: WetRoadUniforms,
  disposables: Array<{ dispose: () => void }>,
): THREE.MeshStandardMaterial {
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

  const mat = new THREE.MeshStandardMaterial({
    map: albedo,
    normalMap,
    roughness: kind === 'concrete' ? 0.82 : 0.86,
    metalness: 0.02,
  });
  applyWetRoadShader(mat, uniforms, 0.75);
  disposables.push(mat);
  return mat;
}

function buildRetainingWallPbr(
  disposables: Array<{ dispose: () => void }>,
): THREE.MeshStandardMaterial {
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

  const albedo = new THREE.CanvasTexture(canvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.RepeatWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.anisotropy = 4;

  const normalMap = heightfieldToNormalTexture(height, size, 1.45);
  const heightMap = grayscaleToDataTexture(height, size);
  disposables.push(albedo, normalMap, heightMap);

  const mat = new THREE.MeshStandardMaterial({
    map: albedo,
    normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughness: 0.92,
    metalness: 0.0,
  });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWallWorldPos;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWallWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      '#include <common>\nvarying vec3 vWallWorldPos;',
    );
    injectPomRelief(shader, heightMap, 0.022, 'vWallWorldPos');
    injectAerialPerspective(shader);
  };
  mat.customProgramCacheKey = () => 'swiss-retaining-wall-pom-p5';
  disposables.push(mat);
  return mat;
}

export function createRoadMaterialSuite(): RoadMaterialSuite {
  const disposables: Array<{ dispose: () => void }> = [];
  const uniforms: WetRoadUniforms = {
    uWetness: { value: 0 },
    uRainIntensity: { value: 0 },
    uTime: { value: 0 },
  };

  const asphalt = buildAsphaltPbr(uniforms, disposables);
  const cobblestone = buildCobblestonePbr(uniforms, disposables);
  const gravel = buildGravelPbr(uniforms, disposables);
  const concrete = buildSimpleSurfacePbr('concrete', uniforms, disposables);
  const wood = buildSimpleSurfacePbr('wood', uniforms, disposables);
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
    retainingWall,
    tunnelLining,
    bridgeConcrete,
    guardrailSteel,
    uniforms,
    dispose: () => {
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

export interface NetworkRoadMaterialSuite {
  major: THREE.MeshStandardMaterial;
  minor: THREE.MeshStandardMaterial;
  uniforms: WetRoadUniforms;
  dispose: () => void;
}

function buildNetworkAsphaltMaterial(
  isMajor: boolean,
  uniforms: WetRoadUniforms,
  disposables: Array<{ dispose: () => void }>,
): THREE.MeshStandardMaterial {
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
        // Clean Swiss SMA-11 asphalt matching our primary road deck
        const base = isMajor ? 53 : 59;
        const s = base + (coarse - 0.5) * 12 + (fine - 0.5) * 15;
        d[idx] = Math.max(18, Math.min(255, s));
        d[idx + 1] = Math.max(20, Math.min(255, s + 2));
        d[idx + 2] = Math.max(22, Math.min(255, s + 5));
      }
      d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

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

  const albedo = new THREE.CanvasTexture(canvas);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.wrapS = THREE.ClampToEdgeWrapping;
  albedo.wrapT = THREE.RepeatWrapping;
  albedo.anisotropy = 8;
  disposables.push(albedo);

  const mat = new THREE.MeshStandardMaterial({
    map: albedo,
    roughness: isMajor ? 0.82 : 0.88,
    metalness: 0.04,
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
  });
  applyWetRoadShader(mat, uniforms, isMajor ? 0.9 : 0.65);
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
    uWetness: { value: 0 },
    uRainIntensity: { value: 0 },
    uTime: { value: 0 },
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
