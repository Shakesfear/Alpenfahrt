import * as THREE from 'three';
import { FloatingOrigin, lv95ToWGS84 } from '@swiss-cycling/geo';
import type { RoutePackage } from '@swiss-cycling/shared';
import { LANDCOVER_BITS, type SwissLandcoverMask } from './SwissLandcoverMask.js';
import type { TerrainSystem } from './TerrainSystem.js';
import {
  applyAerialPerspectiveToMaterial,
  injectAerialPerspective,
  SHARED_AERIAL_UNIFORMS,
} from './aerialPerspective.js';

interface TreePlacement {
  x: number;
  y: number;
  z: number;
  s: number;
  rot: number;
  tiltX?: number;
  tiltZ?: number;
  tint: THREE.Color;
}

interface BoulderPlacement {
  x: number;
  y: number;
  z: number;
  s: number;
  rx: number;
  ry: number;
  rz: number;
  tint: THREE.Color;
}

interface WindUniforms {
  uTime: { value: number };
  uWindStrength: { value: number };
  uWindDir: { value: THREE.Vector2 };
}

function hash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * Injects smooth world-space vertex wind sway coupled to the real physics wind vector,
 * plus Phase P4 view-dependent sunlit Subsurface Scattering (SSS) leaf translucency
 * and soft vertical crown ambient occlusion so trees look lush & volumetric.
 */
function applyWindSwayShader(
  material: THREE.MeshStandardMaterial,
  uniforms: WindUniforms,
  swayScale: number,
  heightStart = 0.2,
  sssStrength = 0.42,
  crownAoHeight = 5.5,
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uTime'] = uniforms.uTime;
    shader.uniforms['uWindStrength'] = uniforms.uWindStrength;
    shader.uniforms['uWindDir'] = uniforms.uWindDir;
    shader.uniforms['uSssSunDir'] = SHARED_AERIAL_UNIFORMS.uAtmoSunDir;
    shader.uniforms['uSssSunColor'] = SHARED_AERIAL_UNIFORMS.uAtmoSunColor;
    shader.uniforms['uSssDaylight'] = SHARED_AERIAL_UNIFORMS.uAtmoDaylight;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uWindStrength;
        uniform vec2 uWindDir;
        varying float vFoliageLocalY;
        varying vec3 vFoliageWorldPos;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vFoliageLocalY = transformed.y;
        float swayH = max(0.0, transformed.y - ${heightStart.toFixed(2)});
        #ifdef USE_INSTANCING
          vec3 instPos = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        #else
          vec3 instPos = vec3(0.0);
        #endif
        float phase = uTime * (1.6 + uWindStrength * 0.22) + instPos.x * 0.13 + instPos.z * 0.17;
        float gust = sin(phase) * 0.65 + sin(phase * 2.3 + 1.4) * 0.35;
        float amp = swayH * swayH * ${swayScale.toFixed(4)} * (0.25 + uWindStrength * 0.14);
        transformed.x += uWindDir.x * gust * amp;
        transformed.z += uWindDir.y * gust * amp;
        #ifdef USE_INSTANCING
          vFoliageWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
        #else
          vFoliageWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        #endif`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uSssSunDir;
        uniform vec3 uSssSunColor;
        uniform float uSssDaylight;
        varying float vFoliageLocalY;
        varying vec3 vFoliageWorldPos;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // Soft self-shadowing vertical canopy AO + organic dappled leaf-cluster variation
        float crownAo = mix(0.56, 1.04, smoothstep(0.0, ${crownAoHeight.toFixed(2)}, vFoliageLocalY));
        float leafDapple = 0.78 + 0.38 * fract(sin(dot(floor(vFoliageWorldPos.xz * 2.8 + vec2(vFoliageWorldPos.y * 2.2)), vec2(127.1, 311.7))) * 43758.5453);
        diffuseColor.rgb *= crownAo * leafDapple;`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        // View-dependent sunlit foliage Subsurface Scattering (backlit emerald-gold needle/leaf translucency)
        vec3 fViewDir = normalize(vFoliageWorldPos - cameraPosition + vec3(0.0, 1e-5, 0.0));
        float backLit = clamp(dot(fViewDir, normalize(uSssSunDir)), 0.0, 1.0);
        float sss = backLit * backLit * backLit;
        float topExposure = smoothstep(0.0, ${(crownAoHeight * 0.85).toFixed(2)}, vFoliageLocalY);
        totalEmissiveRadiance += diffuseColor.rgb * uSssSunColor * vec3(1.15, 1.35, 0.65) * (sss * ${sssStrength.toFixed(2)} + 0.05) * topExposure * uSssDaylight;`,
      );
    injectAerialPerspective(shader);
  };
  material.customProgramCacheKey = () =>
    `swiss-wind-sway-${swayScale.toFixed(4)}-${sssStrength.toFixed(2)}-p4`;
}

/**
 * Generates an alpha-tested high-detail Norway Spruce / Alpine Larch bough needle cluster texture.
 */
function createSpruceBoughTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  const cx = size / 2;

  // Woody central branch & sub-twigs
  ctx.strokeStyle = '#3d2a1b';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(cx, size - 8);
  ctx.lineTo(cx, 18);
  ctx.stroke();

  // Draw dense feathery pine needle fans radiating upward/outward
  for (let i = 0; i < 420; i++) {
    const t = i / 420; // 0 = base, 1 = tip
    const y = size - 16 - t * (size - 32);
    const maxSpread = (1 - t * 0.72) * (size * 0.44) + 10;
    const side = i % 2 === 0 ? 1 : -1;
    const rnd = hash(i * 17.3);
    const len = maxSpread * (0.45 + rnd * 0.65);
    const angle = side * (0.45 + hash(i * 31.1) * 0.75);

    const ex = cx + Math.sin(angle) * len;
    const ey = y - Math.cos(angle) * len * 0.45 + Math.abs(len) * 0.18;

    // Needle cluster color variation (deep shadow inner -> sunlit bright needle tips)
    const bright = Math.round(rnd * 38 + t * 24);
    ctx.strokeStyle = `rgb(${26 + Math.round(bright * 0.55)}, ${56 + bright}, ${30 + Math.round(bright * 0.45)})`;
    ctx.lineWidth = 2.4 + (1 - t) * 1.4;
    ctx.beginPath();
    ctx.moveTo(cx + side * 2, y);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    // Fine feathery sub-needles off each twig
    const subCount = 5;
    for (let s = 1; s <= subCount; s++) {
      const f = s / subCount;
      const sx = cx + (ex - cx) * f;
      const sy = y + (ey - y) * f;
      const nLen = 9 + hash(i * 7 + s * 13) * 10;
      const nAng = angle + (s % 2 === 0 ? 0.55 : -0.55);
      ctx.strokeStyle = `rgb(${32 + Math.round(bright * 0.65)}, ${68 + bright}, ${35 + Math.round(bright * 0.5)})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + Math.sin(nAng) * nLen, sy - Math.cos(nAng) * nLen * 0.6);
      ctx.stroke();
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Generates an alpha-tested Swiss alpine meadow grass & wildflower tuft texture.
 */
function createAlpineGrassTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  // Curved grass blades rising from base
  for (let i = 0; i < 95; i++) {
    const bx = 14 + hash(i * 13.3) * (size - 28);
    const h = 75 + hash(i * 23.7) * 155;
    const lean = (hash(i * 37.9) - 0.5) * 68;
    const v = hash(i * 59.1);

    const grad = ctx.createLinearGradient(bx, size, bx + lean, size - h);
    grad.addColorStop(0, `rgb(${44 + Math.round(v * 18)}, ${72 + Math.round(v * 20)}, ${28})`);
    grad.addColorStop(0.65, `rgb(${78 + Math.round(v * 32)}, ${120 + Math.round(v * 35)}, ${42})`);
    grad.addColorStop(1, `rgb(${128 + Math.round(v * 36)}, ${154 + Math.round(v * 30)}, ${62})`);

    ctx.strokeStyle = grad;
    ctx.lineWidth = 3.5 + hash(i * 7.1) * 2.8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(bx, size);
    ctx.quadraticCurveTo(bx + lean * 0.35, size - h * 0.55, bx + lean, size - h);
    ctx.stroke();
  }

  // Subtle Swiss alpine meadow wildflowers (buttercup yellow, white daisy, alpine gentian blue)
  const flowerColors = ['#facc15', '#ffffff', '#fde047', '#3b82f6'];
  for (let f = 0; f < 14; f++) {
    const fx = 24 + hash(f * 83.1) * (size - 48);
    const fy = 40 + hash(f * 41.7) * 115;
    ctx.fillStyle = flowerColors[f % flowerColors.length]!;
    ctx.beginPath();
    ctx.arc(fx, fy, 4.2 + hash(f * 19.3) * 3.0, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Lightweight 3D opaque multi-tree hillside conifer cluster geometry (zero alpha-card
 * transparent quad borders, so GTAO never casts dark rectangular boxes over distant mountains!).
 */
function createForestImpostorGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let cursor = 0;

  // 3 staggered low-poly 5-sided spruce spires merged into 1 ultra-fast hillside forest cluster
  const spires = [
    { ox: 0.0, oz: 0.0, h: 15.5, r: 4.1 },
    { ox: -3.6, oz: 2.1, h: 12.2, r: 3.3 },
    { ox: 3.4, oz: -1.9, h: 13.0, r: 3.5 },
  ];

  const sides = 5;
  for (let si = 0; si < spires.length; si++) {
    const sp = spires[si]!;
    // 2 stacked overlapping tiers per spire for an authentic jagged alpine silhouette
    const tiers = [
      { yBase: 0.5, yTop: sp.h * 0.68, rBase: sp.r },
      { yBase: sp.h * 0.38, yTop: sp.h, rBase: sp.r * 0.68 },
    ];
    for (let ti = 0; ti < tiers.length; ti++) {
      const t = tiers[ti]!;
      const apexIdx = cursor;
      positions.push(sp.ox, t.yTop, sp.oz);
      normals.push(0, 1, 0);
      uvs.push(0.5, 1);
      cursor++;

      const ringStart = cursor;
      const rotOff = si * 1.1 + ti * 0.62;
      for (let k = 0; k < sides; k++) {
        const ang = rotOff + (k / sides) * Math.PI * 2;
        const rJit = t.rBase * (0.86 + hash(si * 31 + ti * 13 + k * 7) * 0.28);
        const cx = Math.cos(ang);
        const cz = Math.sin(ang);
        positions.push(sp.ox + cx * rJit, t.yBase, sp.oz + cz * rJit);
        normals.push(cx * 0.55, 0.78, cz * 0.55);
        uvs.push(k / sides, 0);
        cursor++;
      }
      for (let k = 0; k < sides; k++) {
        const next = (k + 1) % sides;
        indices.push(apexIdx, ringStart + next, ringStart + k);
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

/**
 * Builds a multi-tiered feathered conifer canopy geometry composed of 6 drooping radiating
 * bough whorls (36 textured bough cards merged into ONE BufferGeometry for single-call instancing!).
 */
function createFeatheredSpruceCrownGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let cursor = 0;

  // 11 closely-overlapping, vertically-jittered Norway spruce bough whorls (zero pagoda gaps!)
  const tiers = [
    { y: 1.5, radius: 3.15, count: 8, droop: -0.34, width: 2.55 },
    { y: 2.45, radius: 2.95, count: 8, droop: -0.31, width: 2.45 },
    { y: 3.4, radius: 2.7, count: 7, droop: -0.28, width: 2.3 },
    { y: 4.35, radius: 2.45, count: 7, droop: -0.25, width: 2.15 },
    { y: 5.3, radius: 2.2, count: 7, droop: -0.21, width: 1.95 },
    { y: 6.25, radius: 1.92, count: 6, droop: -0.17, width: 1.78 },
    { y: 7.2, radius: 1.64, count: 6, droop: -0.12, width: 1.58 },
    { y: 8.1, radius: 1.36, count: 6, droop: -0.07, width: 1.38 },
    { y: 9.0, radius: 1.08, count: 5, droop: -0.02, width: 1.18 },
    { y: 9.85, radius: 0.8, count: 5, droop: 0.05, width: 0.96 },
    { y: 10.65, radius: 0.55, count: 4, droop: 0.14, width: 0.78 },
  ];

  const v0 = new THREE.Vector3();
  const v1 = new THREE.Vector3();
  const v2 = new THREE.Vector3();
  const v3 = new THREE.Vector3();

  for (let ti = 0; ti < tiers.length; ti++) {
    const tier = tiers[ti]!;
    const angleOffset = ti * 0.71;

    for (let bi = 0; bi < tier.count; bi++) {
      const azim = angleOffset + (bi / tier.count) * Math.PI * 2 + (hash(ti * 13 + bi * 7) - 0.5) * 0.34;
      const yJitter = (hash(ti * 37 + bi * 19) - 0.5) * 0.42;
      const cosA = Math.cos(azim);
      const sinA = Math.sin(azim);
      // Tangent perpendicular to radial direction
      const tx = -sinA;
      const tz = cosA;

      const hw = tier.width * 0.5;
      const tipX = cosA * tier.radius;
      const tipZ = sinA * tier.radius;
      const tipY = tier.y + yJitter + tier.droop * tier.radius;
      const innerY = tier.y + yJitter + 0.62;

      // Quad from inner trunk attachment out to drooping bough tip
      v0.set(cosA * 0.12 - tx * hw * 0.55, innerY, sinA * 0.12 - tz * hw * 0.55);
      v1.set(cosA * 0.12 + tx * hw * 0.55, innerY, sinA * 0.12 + tz * hw * 0.55);
      v2.set(tipX - tx * hw, tipY, tipZ - tz * hw);
      v3.set(tipX + tx * hw, tipY, tipZ + tz * hw);

      positions.push(
        v0.x, v0.y, v0.z,
        v1.x, v1.y, v1.z,
        v2.x, v2.y, v2.z,
        v3.x, v3.y, v3.z,
      );

      // Soft outward-upward spherical normal so conifer shading looks lush and volumetric
      const nx = cosA * 0.55;
      const ny = 0.78;
      const nz = sinA * 0.55;
      for (let k = 0; k < 4; k++) {
        normals.push(nx, ny, nz);
      }

      uvs.push(0, 0, 1, 0, 0, 1, 1, 1);
      indices.push(cursor, cursor + 1, cursor + 2, cursor + 1, cursor + 3, cursor + 2);
      cursor += 4;
    }
  }

  // Add crossed spire cards at the very top of the spruce
  for (const rot of [0, Math.PI * 0.5]) {
    const cx = Math.cos(rot) * 0.72;
    const cz = Math.sin(rot) * 0.72;
    positions.push(-cx, 10.2, -cz, cx, 10.2, cz, -cx * 0.5, 12.6, -cz * 0.5, cx * 0.5, 12.6, cz * 0.5);
    for (let k = 0; k < 4; k++) normals.push(0, 1, 0);
    uvs.push(0, 0, 1, 0, 0, 1, 1, 1);
    indices.push(cursor, cursor + 1, cursor + 2, cursor + 1, cursor + 3, cursor + 2);
    cursor += 4;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

/**
 * Builds an organic multi-lobe 3D broadleaf tree canopy (beech/oak/birch) composed of
 * jittered overlapping crown lobes (zero flat transparent quads -> zero GTAO rectangle boxes!).
 */
function createBroadleafCrownGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let cursor = 0;

  const lobes = [
    { cx: 0.0, cy: 5.9, cz: 0.0, rx: 2.75, ry: 2.35, rz: 2.75 },
    { cx: 1.55, cy: 5.15, cz: 0.85, rx: 1.95, ry: 1.75, rz: 1.9 },
    { cx: -1.5, cy: 5.25, cz: -0.75, rx: 2.05, ry: 1.8, rz: 1.95 },
    { cx: 0.45, cy: 7.25, cz: -0.65, rx: 1.75, ry: 1.55, rz: 1.75 },
    { cx: -0.75, cy: 6.55, cz: 1.35, rx: 1.7, ry: 1.5, rz: 1.65 },
  ];

  const baseSphere = new THREE.IcosahedronGeometry(1.0, 2);
  const bPos = baseSphere.getAttribute('position') as THREE.BufferAttribute;
  const bUv = baseSphere.getAttribute('uv') as THREE.BufferAttribute;
  const bIdx = baseSphere.getIndex();

  for (let li = 0; li < lobes.length; li++) {
    const l = lobes[li]!;
    for (let i = 0; i < bPos.count; i++) {
      const vx = bPos.getX(i);
      const vy = bPos.getY(i);
      const vz = bPos.getZ(i);
      // Organic leafy silhouette displacement
      const bump = 0.82 + hash(vx * 17.3 + vy * 31.7 + vz * 43.1 + li * 7.9) * 0.34;
      const px = l.cx + vx * l.rx * bump;
      const py = l.cy + vy * l.ry * bump;
      const pz = l.cz + vz * l.rz * bump;
      positions.push(px, py, pz);

      // Soft outward-upward spherical crown normal for lush volumetric lighting
      const nx = px * 0.45;
      const ny = (py - 4.4) * 0.65 + 0.55;
      const nz = pz * 0.45;
      const len = Math.hypot(nx, ny, nz) || 1;
      normals.push(nx / len, ny / len, nz / len);
      uvs.push(bUv ? bUv.getX(i) * 2.0 : 0, bUv ? bUv.getY(i) * 2.0 : 0);
    }
    if (bIdx) {
      for (let k = 0; k < bIdx.count; k++) indices.push(cursor + bIdx.getX(k));
    } else {
      for (let k = 0; k < bPos.count; k++) indices.push(cursor + k);
    }
    cursor += bPos.count;
  }
  baseSphere.dispose();

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

/**
 * Builds a 3-plane star grass & wildflower tuft geometry with upward-pointing normals
 * so meadow grass blends smoothly with terrain sunlight.
 */
function createGrassTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  let cursor = 0;

  const w = 0.58;
  const h = 0.30;

  for (let p = 0; p < 3; p++) {
    const ang = (p / 3) * Math.PI;
    const dx = Math.cos(ang) * w;
    const dz = Math.sin(ang) * w;
    positions.push(-dx, 0, -dz, dx, 0, dz, -dx, h, -dz, dx, h, dz);
    for (let k = 0; k < 4; k++) normals.push(0, 1, 0);
    uvs.push(0, 0, 1, 0, 0, 1, 1, 1);
    indices.push(cursor, cursor + 1, cursor + 2, cursor + 1, cursor + 3, cursor + 2);
    cursor += 4;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

/**
 * Builds an irregular faceted alpine granite boulder geometry.
 */
function createAlpineBoulderGeometry(): THREE.BufferGeometry {
  const geom = new THREE.IcosahedronGeometry(1.0, 2);
  const pos = geom.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const n = 0.76 + hash(x * 13.7 + y * 29.1 + z * 47.3) * 0.44;
    // Slightly flatten boulders so they sit naturally in alpine scree
    pos.setXYZ(i, x * n * 1.18, y * n * 0.74, z * n * 1.05);
  }
  geom.computeVertexNormals();
  return geom;
}

/**
 * Photorealistic GPU-Instanced Alpine Nature System:
 * - Altitude-driven Swiss biomes (Valley Broadleaf -> Subalpine Norway Spruce & Larch -> Alpine Rock & Tundra)
 * - Feathered alpha-tested multi-tier spruce crowns & leafy broadleaf canopies
 * - Dense wind-animated roadside meadow grass & Swiss wildflowers hiding road/terrain seams
 * - Faceted alpine granite boulders & scree rocks
 */
export class NatureSystem {
  public readonly group = new THREE.Group();
  private readonly disposables: Array<{ dispose: () => void }> = [];
  private readonly windUniforms: WindUniforms = {
    uTime: { value: 0 },
    uWindStrength: { value: 2.0 },
    uWindDir: { value: new THREE.Vector2(0.7, 0.7) },
  };
  private readonly snapDummy = new THREE.Object3D();

  private spruceList: TreePlacement[] = [];
  private broadleafList: TreePlacement[] = [];
  private forestImpostorList: TreePlacement[] = [];
  private grassList: TreePlacement[] = [];
  private boulderList: BoulderPlacement[] = [];

  private spruceTrunkInst: THREE.InstancedMesh | null = null;
  private spruceCrownInst: THREE.InstancedMesh | null = null;
  private broadleafTrunkInst: THREE.InstancedMesh | null = null;
  private broadleafCrownInst: THREE.InstancedMesh | null = null;
  private forestImpostorInst: THREE.InstancedMesh | null = null;
  private grassInst: THREE.InstancedMesh | null = null;
  private boulderInst: THREE.InstancedMesh | null = null;
  private lastSnappedTerrainRevision = -1;

  constructor() {
    this.group.name = 'AlpineNatureGroup';
  }

  public shiftOrigin(delta: { x: number; y: number; z: number }): void {
    this.group.position.x += delta.x;
    this.group.position.y += delta.y;
    this.group.position.z += delta.z;
  }

  /**
   * Snaps all roadside grass tufts, wildflowers, boulders, and trees directly onto the
   * exact rendered `swissALTI3D` terrain mesh surface whenever new core/near terrain tiles load.
   * Instances outside loaded terrain tiles stay hidden (`scale = 0`) so nothing ever floats.
   */
  public snapToTerrain(terrain: TerrainSystem, force = false): void {
    const rev = terrain.getHeightRevision();
    if (!force && rev === this.lastSnappedTerrainRevision) return;
    this.lastSnappedTerrainRevision = rev;

    const gx = this.group.position.x;
    const gy = this.group.position.y;
    const gz = this.group.position.z;
    const dummy = this.snapDummy;

    if (this.grassInst && this.grassList.length > 0) {
      for (let i = 0; i < this.grassList.length; i++) {
        const item = this.grassList[i]!;
        const groundY = terrain.sampleHeightAt(item.x + gx, item.z + gz);
        if (groundY !== null) {
          dummy.position.set(item.x, groundY - gy - 0.06, item.z);
          dummy.rotation.set(0, item.rot, 0);
          dummy.scale.set(item.s, item.s, item.s);
        } else {
          dummy.position.set(item.x, item.y, item.z);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(0, 0, 0);
        }
        dummy.updateMatrix();
        this.grassInst.setMatrixAt(i, dummy.matrix);
      }
      this.grassInst.instanceMatrix.needsUpdate = true;
    }

    if (this.boulderInst && this.boulderList.length > 0) {
      for (let i = 0; i < this.boulderList.length; i++) {
        const item = this.boulderList[i]!;
        const groundY = terrain.sampleHeightAt(item.x + gx, item.z + gz);
        if (groundY !== null) {
          dummy.position.set(item.x, groundY - gy - item.s * 0.28, item.z);
          dummy.rotation.set(item.rx, item.ry, item.rz);
          dummy.scale.set(item.s, item.s, item.s);
        } else {
          dummy.position.set(item.x, item.y, item.z);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(0, 0, 0);
        }
        dummy.updateMatrix();
        this.boulderInst.setMatrixAt(i, dummy.matrix);
      }
      this.boulderInst.instanceMatrix.needsUpdate = true;
    }

    if (this.spruceTrunkInst && this.spruceCrownInst && this.spruceList.length > 0) {
      for (let i = 0; i < this.spruceList.length; i++) {
        const item = this.spruceList[i]!;
        const groundY = terrain.sampleHeightAt(item.x + gx, item.z + gz);
        if (groundY !== null) {
          dummy.position.set(item.x, groundY - gy - 0.38, item.z);
          dummy.rotation.set(item.tiltX ?? 0, item.rot, item.tiltZ ?? 0);
          dummy.scale.set(item.s, item.s, item.s);
        } else {
          dummy.position.set(item.x, item.y, item.z);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(0, 0, 0);
        }
        dummy.updateMatrix();
        this.spruceTrunkInst.setMatrixAt(i, dummy.matrix);
        this.spruceCrownInst.setMatrixAt(i, dummy.matrix);
      }
      this.spruceTrunkInst.instanceMatrix.needsUpdate = true;
      this.spruceCrownInst.instanceMatrix.needsUpdate = true;
    }

    if (this.broadleafTrunkInst && this.broadleafCrownInst && this.broadleafList.length > 0) {
      for (let i = 0; i < this.broadleafList.length; i++) {
        const item = this.broadleafList[i]!;
        const groundY = terrain.sampleHeightAt(item.x + gx, item.z + gz);
        if (groundY !== null) {
          dummy.position.set(item.x, groundY - gy - 0.35, item.z);
          dummy.rotation.set(item.tiltX ?? 0, item.rot, item.tiltZ ?? 0);
          dummy.scale.set(item.s, item.s, item.s);
        } else {
          dummy.position.set(item.x, item.y, item.z);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(0, 0, 0);
        }
        dummy.updateMatrix();
        this.broadleafTrunkInst.setMatrixAt(i, dummy.matrix);
        this.broadleafCrownInst.setMatrixAt(i, dummy.matrix);
      }
      this.broadleafTrunkInst.instanceMatrix.needsUpdate = true;
      this.broadleafCrownInst.instanceMatrix.needsUpdate = true;
    }

    if (this.forestImpostorInst && this.forestImpostorList.length > 0) {
      for (let i = 0; i < this.forestImpostorList.length; i++) {
        const item = this.forestImpostorList[i]!;
        const groundY = terrain.sampleHeightAt(item.x + gx, item.z + gz);
        if (groundY !== null) {
          dummy.position.set(item.x, groundY - gy - 1.4, item.z);
          dummy.rotation.set(0, item.rot, 0);
          dummy.scale.set(item.s, item.s, item.s);
        } else {
          dummy.position.set(item.x, item.y, item.z);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(0, 0, 0);
        }
        dummy.updateMatrix();
        this.forestImpostorInst.setMatrixAt(i, dummy.matrix);
      }
      this.forestImpostorInst.instanceMatrix.needsUpdate = true;
    }
  }

  public updateWind(elapsedSec: number, windSpeedMs: number, windFromDeg: number): void {
    this.windUniforms.uTime.value = elapsedSec;
    this.windUniforms.uWindStrength.value = Math.min(20, Math.max(0, windSpeedMs));
    const rad = (windFromDeg * Math.PI) / 180;
    // Wind blows FROM windFromDeg -> sway pushes in opposite vector
    this.windUniforms.uWindDir.value.set(-Math.sin(rad), Math.cos(rad));
  }

  public buildForRoute(
    route: RoutePackage,
    origin: FloatingOrigin,
    landcoverMask?: SwissLandcoverMask,
    terrain?: TerrainSystem,
  ): void {
    this.clear();
    this.group.position.set(0, 0, 0);

    const stations = route.stations;
    if (stations.length < 2) return;

    const useMask = Boolean(landcoverMask && landcoverMask.getLoadedTileCount() > 0);
    const sampleMaskLocal = (lx: number, ly: number, lz: number): number | null => {
      if (!useMask || !landcoverMask) return null;
      const lv = origin.localToLV95({ x: lx, y: ly, z: lz });
      const wgs = lv95ToWGS84(lv);
      return landcoverMask.sampleAtLatLon(wgs.lat, wgs.lon);
    };

    // Precompute local centers & lateral right vectors
    const centers: THREE.Vector3[] = new Array(stations.length);
    const rights: THREE.Vector3[] = new Array(stations.length);
    const localScratch = { x: 0, y: 0, z: 0 };
    const up = new THREE.Vector3(0, 1, 0);

    for (let i = 0; i < stations.length; i++) {
      const s = stations[i]!;
      origin.lv95ToLocal({ east: s.east, north: s.north, elevation: s.elevationM }, localScratch);
      centers[i] = new THREE.Vector3(localScratch.x, localScratch.y, localScratch.z);
    }
    for (let i = 0; i < stations.length; i++) {
      const prev = centers[Math.max(0, i - 1)]!;
      const next = centers[Math.min(stations.length - 1, i + 1)]!;
      const fwd = new THREE.Vector3().subVectors(next, prev);
      if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
      else fwd.normalize();
      rights[i] = new THREE.Vector3().crossVectors(fwd, up).normalize();
    }

    // Collect instanced transforms per flora/rock category
    const spruceList: TreePlacement[] = [];
    const broadleafList: TreePlacement[] = [];
    const forestImpostorList: TreePlacement[] = [];
    const grassList: TreePlacement[] = [];
    const boulderList: BoulderPlacement[] = [];

    for (let i = 0; i < stations.length; i++) {
      const s = stations[i]!;
      if (s.structure === 'tunnel' || s.sharedRoad) continue;
      const c = centers[i]!;
      const r = rights[i]!;
      const hw = s.roadWidthM * 0.5;
      const ele = s.elevationM;

      // Detect urban segments so meadow grass doesn't poke through village sidewalks
      let urbanStation = false;
      if (useMask) {
        const bL = sampleMaskLocal(c.x - r.x * (hw + 9), c.y, c.z - r.z * (hw + 9));
        const bR = sampleMaskLocal(c.x + r.x * (hw + 9), c.y, c.z + r.z * (hw + 9));
        urbanStation =
          (bL !== null && (bL & LANDCOVER_BITS.BUILDING) !== 0) ||
          (bR !== null && (bR & LANDCOVER_BITS.BUILDING) !== 0);
      }

      // 1. Lush Sunlit Roadside Alpine Meadow Grass & Wildflowers (rural verges only!)
      if (!urbanStation && s.structure !== 'bridge' && ele < 2380) {
        const tuftsPerSide = ele < 2000 ? 5 : 3;
        const fwd =
          i < stations.length - 1
            ? new THREE.Vector3().subVectors(centers[i + 1]!, c).normalize()
            : new THREE.Vector3(0, 0, -1);
        for (const side of [-1, 1]) {
          for (let g = 0; g < tuftsPerSide; g++) {
            const h1 = hash(i * 41.3 + side * 17.7 + g * 97.1);
            const h2 = hash(i * 89.1 + side * 23.3 + g * 53.9);
            const along = (h1 - 0.5) * route.stationSpacingM;

            const latOff = hw + 1.15 + Math.pow(h2, 1.55) * 9.5;
            const gx = c.x + r.x * latOff * side + fwd.x * along;
            const gz = c.z + r.z * latOff * side + fwd.z * along;
            const gy = c.y - 0.28;

            const mBits = sampleMaskLocal(gx, gy, gz);
            if (
              mBits !== null &&
              (mBits & (LANDCOVER_BITS.WATER | LANDCOVER_BITS.BUILDING | LANDCOVER_BITS.ROAD)) !== 0
            ) {
              continue;
            }

            const scale = (0.62 + h1 * 0.56) * (ele > 2050 ? 0.65 : 1.0);
            const tint = new THREE.Color().setHSL(
              0.23 + (h2 - 0.5) * 0.06,
              0.38 + h1 * 0.16,
              0.52 + (ele > 1900 ? -0.05 : 0.08) + h2 * 0.12,
            );
            grassList.push({ x: gx, y: gy, z: gz, s: scale, rot: h1 * Math.PI * 2, tint });
          }
        }
      }

      // 2. Alpine Granite Boulders & Scree (boosted inside real swisstopo rock/scree zones!)
      const baseBoulderChance = ele > 1850 ? 0.58 : ele > 1400 ? 0.3 : 0.12;
      for (const side of [-1, 1]) {
        const bh = hash(i * 63.7 + side * 11.3);
        const bh2 = hash(i * 19.9 + side * 83.1);
        const latOff = hw + 2.2 + bh2 * 26;
        const bx = c.x + r.x * latOff * side;
        const bz = c.z + r.z * latOff * side;
        const by = c.y - 0.8 - bh2 * 2.2;

        const mBits = sampleMaskLocal(bx, by, bz);
        if (
          mBits !== null &&
          (mBits & (LANDCOVER_BITS.WATER | LANDCOVER_BITS.BUILDING | LANDCOVER_BITS.ROAD)) !== 0
        ) {
          continue;
        }
        const effectiveChance =
          mBits !== null && (mBits & LANDCOVER_BITS.ROCK_SCREE) !== 0
            ? 0.85
            : baseBoulderChance;

        if (bh < effectiveChance && s.structure !== 'bridge') {
          const bScale = 0.6 + Math.pow(bh2, 1.6) * 2.8;
          const shade = 0.44 + bh * 0.22;
          boulderList.push({
            x: bx,
            y: by,
            z: bz,
            s: bScale,
            rx: bh * 3,
            ry: bh2 * 6,
            rz: bh * 2,
            tint: new THREE.Color(shade + 0.02, shade + 0.01, shade),
          });
        }
      }

      // 3. Dense Near-Field Hero Alpine Forests (7m - 95m, driven by REAL swisstopo MVT forest polygons!)
      if (ele < 2080 && s.structure !== 'bridge') {
        const fallbackDensity = ele < 1650 ? 0.78 : ele < 1880 ? 0.48 : 0.20;
        for (const side of [-1, 1]) {
          const treesPerSide = useMask ? 5 : 2;
          for (let t = 0; t < treesPerSide; t++) {
            const th = hash(i * 31.7 + side * 73.1 + t * 149.3);
            const th2 = hash(i * 107.3 + side * 41.9 + t * 29.7);
            const th3 = hash(i * 59.3 + side * 13.7 + t * 83.1);

            const latOff = hw + 6.5 + Math.pow(th2, 1.15) * 92;
            const tx = c.x + r.x * latOff * side;
            const tz = c.z + r.z * latOff * side;
            const ty = c.y - 1.2 - th2 * 4.5;

            const mBits = sampleMaskLocal(tx, ty, tz);
            if (mBits !== null) {
              if (
                (mBits &
                  (LANDCOVER_BITS.WATER | LANDCOVER_BITS.BUILDING | LANDCOVER_BITS.ROAD)) !==
                0
              ) {
                continue;
              }
              const inRealForest = (mBits & LANDCOVER_BITS.FOREST) !== 0;
              const openValleyTreeChance = ele < 1350 ? 0.09 : 0.03;
              if (!inRealForest && th > openValleyTreeChance) continue;
              if (inRealForest && th > 0.94) continue;
            } else if (i % 2 !== 0 || th > fallbackDensity) {
              continue;
            }

            const tiltX = (th - 0.5) * 0.08;
            const tiltZ = (th3 - 0.5) * 0.08;
            const isBroadleaf = ele < 1380 && th3 < 0.38;
            if (isBroadleaf) {
              const scale = 0.8 + th * 0.85;
              const tint = new THREE.Color().setHSL(0.27 + (th2 - 0.5) * 0.07, 0.44, 0.21 + th3 * 0.10);
              broadleafList.push({ x: tx, y: ty, z: tz, s: scale, rot: th2 * Math.PI * 2, tiltX, tiltZ, tint });
            } else {
              const isLarch = ele > 1420 && th3 > 0.72;
              const scale = (0.72 + th * 1.18) * (ele > 1800 ? 0.68 : 1.0);
              const tint = isLarch
                ? new THREE.Color().setHSL(0.21 + th2 * 0.05, 0.48, 0.50 + th3 * 0.12)
                : new THREE.Color().setHSL(0.35 + (th2 - 0.5) * 0.06, 0.36, 0.41 + th3 * 0.18);
              spruceList.push({ x: tx, y: ty, z: tz, s: scale, rot: th2 * Math.PI * 2, tiltX, tiltZ, tint });
            }
          }
        }
      }

      // 4. Phase P4: Hillside Forest Canopy Impostors (88m - 640m) blanketing real MVT forest slopes!
      if (useMask && i % 2 === 0 && ele < 2040 && forestImpostorList.length < 8500) {
        for (const side of [-1, 1]) {
          for (let f = 0; f < 6; f++) {
            const fh1 = hash(i * 19.3 + side * 53.7 + f * 131.9);
            const fh2 = hash(i * 67.1 + side * 29.3 + f * 89.7);
            const fh3 = hash(i * 43.9 + side * 97.1 + f * 17.3);

            const latOff = 88 + Math.pow(fh1, 1.1) * 560;
            const alongOff = (fh2 - 0.5) * route.stationSpacingM * 2.2;
            const ix = c.x + r.x * latOff * side + (r.z * alongOff);
            const iz = c.z + r.z * latOff * side - (r.x * alongOff);
            const iy = c.y;

            const mBits = sampleMaskLocal(ix, iy, iz);
            if (
              mBits === null ||
              (mBits & LANDCOVER_BITS.FOREST) === 0 ||
              (mBits &
                (LANDCOVER_BITS.WATER |
                  LANDCOVER_BITS.BUILDING |
                  LANDCOVER_BITS.ROAD |
                  LANDCOVER_BITS.ROCK_SCREE)) !==
                0
            ) {
              continue;
            }

            const scale = 0.85 + fh3 * 0.95;
            const tint = new THREE.Color().setHSL(
              0.34 + (fh2 - 0.5) * 0.06,
              0.34 + fh3 * 0.10,
              0.15 + fh1 * 0.09,
            );
            forestImpostorList.push({ x: ix, y: iy, z: iz, s: scale, rot: fh2 * Math.PI, tint });
          }
        }
      }
    }

    this.spruceList = spruceList;
    this.broadleafList = broadleafList;
    this.forestImpostorList = forestImpostorList;
    this.grassList = grassList;
    this.boulderList = boulderList;

    const dummy = new THREE.Object3D();
    // Initial scale=0 until snapped to exact swissALTI3D terrain height (prevents any floating)
    dummy.scale.set(0, 0, 0);
    dummy.updateMatrix();

    // Emit Feathered Norway Spruce & Larch InstancedMeshes
    if (spruceList.length > 0) {
      const trunkGeom = new THREE.CylinderGeometry(0.14, 0.34, 8.5, 6);
      trunkGeom.translate(0, 4.0, 0);
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4b3626, roughness: 0.95 });
      applyAerialPerspectiveToMaterial(trunkMat, 'spruce-trunk');

      const crownGeom = createFeatheredSpruceCrownGeometry();
      const boughTex = createSpruceBoughTexture();
      const crownMat = new THREE.MeshStandardMaterial({
        map: boughTex,
        alphaTest: 0.38,
        side: THREE.DoubleSide,
        roughness: 0.86,
        metalness: 0.0,
      });
      applyWindSwayShader(crownMat, this.windUniforms, 0.0022, 1.5, 0.44, 6.5);

      const trunkInst = new THREE.InstancedMesh(trunkGeom, trunkMat, spruceList.length);
      const crownInst = new THREE.InstancedMesh(crownGeom, crownMat, spruceList.length);
      trunkInst.frustumCulled = false;
      crownInst.frustumCulled = false;

      for (let i = 0; i < spruceList.length; i++) {
        const item = spruceList[i]!;
        trunkInst.setMatrixAt(i, dummy.matrix);
        crownInst.setMatrixAt(i, dummy.matrix);
        crownInst.setColorAt(i, item.tint);
      }
      trunkInst.instanceMatrix.needsUpdate = true;
      crownInst.instanceMatrix.needsUpdate = true;
      if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
      crownInst.castShadow = true;
      crownInst.receiveShadow = true;

      this.spruceTrunkInst = trunkInst;
      this.spruceCrownInst = crownInst;
      this.disposables.push(trunkGeom, trunkMat, crownGeom, boughTex, crownMat);
      this.group.add(trunkInst, crownInst);
    }

    // Emit Valley Broadleaf InstancedMeshes
    if (broadleafList.length > 0) {
      const trunkGeom = new THREE.CylinderGeometry(0.18, 0.36, 4.6, 6);
      trunkGeom.translate(0, 2.2, 0);
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c4c3e, roughness: 0.94 });
      applyAerialPerspectiveToMaterial(trunkMat, 'broadleaf-trunk');

      const crownGeom = createBroadleafCrownGeometry();
      const crownMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.86,
        metalness: 0.0,
      });
      applyWindSwayShader(crownMat, this.windUniforms, 0.0028, 2.0, 0.52, 5.2);

      const trunkInst = new THREE.InstancedMesh(trunkGeom, trunkMat, broadleafList.length);
      const crownInst = new THREE.InstancedMesh(crownGeom, crownMat, broadleafList.length);
      trunkInst.frustumCulled = false;
      crownInst.frustumCulled = false;

      for (let i = 0; i < broadleafList.length; i++) {
        const item = broadleafList[i]!;
        trunkInst.setMatrixAt(i, dummy.matrix);
        crownInst.setMatrixAt(i, dummy.matrix);
        crownInst.setColorAt(i, item.tint);
      }
      trunkInst.instanceMatrix.needsUpdate = true;
      crownInst.instanceMatrix.needsUpdate = true;
      if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
      crownInst.castShadow = true;
      crownInst.receiveShadow = true;

      this.broadleafTrunkInst = trunkInst;
      this.broadleafCrownInst = crownInst;
      this.disposables.push(trunkGeom, trunkMat, crownGeom, crownMat);
      this.group.add(trunkInst, crownInst);
    }

    // Emit Dense Roadside Alpine Grass & Wildflower InstancedMesh (1 draw call!)
    if (grassList.length > 0) {
      const grassGeom = createGrassTuftGeometry();
      const grassTex = createAlpineGrassTexture();
      const grassMat = new THREE.MeshStandardMaterial({
        map: grassTex,
        alphaTest: 0.35,
        side: THREE.DoubleSide,
        roughness: 0.88,
      });
      applyWindSwayShader(grassMat, this.windUniforms, 0.14, 0.08, 0.62, 0.28);

      const grassInst = new THREE.InstancedMesh(grassGeom, grassMat, grassList.length);
      grassInst.frustumCulled = false;
      for (let i = 0; i < grassList.length; i++) {
        const item = grassList[i]!;
        grassInst.setMatrixAt(i, dummy.matrix);
        grassInst.setColorAt(i, item.tint);
      }
      grassInst.instanceMatrix.needsUpdate = true;
      if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
      grassInst.receiveShadow = true;

      this.grassInst = grassInst;
      this.disposables.push(grassGeom, grassTex, grassMat);
      this.group.add(grassInst);
    }

    // Emit Distant Hillside Forest Canopy Impostors (1 single opaque 3D InstancedMesh draw call!)
    if (forestImpostorList.length > 0) {
      const impGeom = createForestImpostorGeometry();
      const impMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.92,
        metalness: 0.0,
      });
      applyWindSwayShader(impMat, this.windUniforms, 0.0008, 2.0, 0.24, 9.0);

      const impInst = new THREE.InstancedMesh(impGeom, impMat, forestImpostorList.length);
      impInst.frustumCulled = false;
      for (let i = 0; i < forestImpostorList.length; i++) {
        const item = forestImpostorList[i]!;
        impInst.setMatrixAt(i, dummy.matrix);
        impInst.setColorAt(i, item.tint);
      }
      impInst.instanceMatrix.needsUpdate = true;
      if (impInst.instanceColor) impInst.instanceColor.needsUpdate = true;
      impInst.receiveShadow = true;
      impInst.castShadow = false;

      this.forestImpostorInst = impInst;
      this.disposables.push(impGeom, impMat);
      this.group.add(impInst);
    }

    // Emit Faceted Alpine Granite Boulders (1 draw call!)
    if (boulderList.length > 0) {
      const rockGeom = createAlpineBoulderGeometry();
      const rockMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.92,
        metalness: 0.04,
      });
      applyAerialPerspectiveToMaterial(rockMat, 'alpine-boulder');
      const rockInst = new THREE.InstancedMesh(rockGeom, rockMat, boulderList.length);
      rockInst.frustumCulled = false;
      for (let i = 0; i < boulderList.length; i++) {
        const item = boulderList[i]!;
        rockInst.setMatrixAt(i, dummy.matrix);
        rockInst.setColorAt(i, item.tint);
      }
      rockInst.instanceMatrix.needsUpdate = true;
      if (rockInst.instanceColor) rockInst.instanceColor.needsUpdate = true;
      rockInst.castShadow = true;
      rockInst.receiveShadow = true;

      this.boulderInst = rockInst;
      this.disposables.push(rockGeom, rockMat);
      this.group.add(rockInst);
    }

    this.lastSnappedTerrainRevision = -1;
    if (terrain) {
      this.snapToTerrain(terrain, true);
    }
  }

  public clear(): void {
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0]!);
    }
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
    this.spruceList = [];
    this.broadleafList = [];
    this.forestImpostorList = [];
    this.grassList = [];
    this.boulderList = [];
    this.spruceTrunkInst = null;
    this.spruceCrownInst = null;
    this.broadleafTrunkInst = null;
    this.broadleafCrownInst = null;
    this.forestImpostorInst = null;
    this.grassInst = null;
    this.boulderInst = null;
    this.lastSnappedTerrainRevision = -1;
  }

  public dispose(): void {
    this.clear();
  }
}
