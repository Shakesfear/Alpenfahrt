import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  abs,
  cameraPosition,
  clamp,
  dot,
  float,
  floor,
  Fn,
  fract,
  length,
  max,
  mix,
  normalWorld,
  normalize,
  positionWorld,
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
import { FloatingOrigin, wgs84ToLV95 } from '@swiss-cycling/geo';
import { SWISSTOPO_ENDPOINTS, type RoutePackage } from '@swiss-cycling/shared';
import { RouteCorridorCarver } from './corridorCarver.js';
import {
  geodeticTileBounds,
  lonLatToGeodeticTile,
  lonLatToMercatorTileFrac,
  parseQuantizedMesh,
  type GeodeticTileBounds,
} from './quantizedMesh.js';
import { TileHeightIndex } from './terrainHeightIndex.js';
import { createSwissTerrainPbrSuite, type SwissTerrainPbrSuite } from './terrainMaterials.js';
import { isKtx2SupportReady, loadOptionalKtx2Texture, SCANNED_KTX2_URLS } from './scannedPbrAssets.js';

interface TerrainPbrNodes {
  meadowAlbedo: ReturnType<typeof texture>;
  meadowNormal: ReturnType<typeof texture>;
  meadowRough: ReturnType<typeof texture>;
  forestAlbedo: ReturnType<typeof texture>;
  forestNormal: ReturnType<typeof texture>;
  forestRough: ReturnType<typeof texture>;
  rockAlbedo: ReturnType<typeof texture>;
  rockNormal: ReturnType<typeof texture>;
  rockRough: ReturnType<typeof texture>;
}
import { safeDispose } from './safeDispose.js';

interface TerrainLayerJson {
  tiles?: string[];
  version?: string;
}

interface LoadedTerrainTile {
  key: string;
  z: number;
  x: number;
  y: number;
  mesh: THREE.Mesh;
  texture: THREE.Texture | null;
  swissMapNode: ReturnType<typeof texture>;
  heightIndex: TileHeightIndex | null;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/**
 * Generates vertical perimeter edge skirts below a terrain tile's boundary edges
 * so LOD transitions (`z=14 -> z=13 -> z=11`) never reveal sky cracks along cliff faces.
 */
function appendPerimeterEdgeSkirts(
  positions: Float32Array,
  uvs: Float32Array,
  indices: number[] | Uint16Array | Uint32Array,
  skirtDropM: number,
  normals?: Float32Array,
): {
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  normals: Float32Array | null;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
} {
  const vCount = positions.length / 3;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < vCount; i++) {
    const px = positions[i * 3]!;
    const pz = positions[i * 3 + 2]!;
    if (px < minX) minX = px;
    if (px > maxX) maxX = px;
    if (pz < minZ) minZ = pz;
    if (pz > maxZ) maxZ = pz;
  }

  const eps = Math.max(0.5, Math.min(maxX - minX, maxZ - minZ) * 0.008);
  const isOnBorder = (idx: number): boolean => {
    const px = positions[idx * 3]!;
    const pz = positions[idx * 3 + 2]!;
    return (
      Math.abs(px - minX) <= eps ||
      Math.abs(px - maxX) <= eps ||
      Math.abs(pz - minZ) <= eps ||
      Math.abs(pz - maxZ) <= eps
    );
  };

  // Count directed edges so boundary edges (count == 1, no twin reverse edge) are detected cleanly
  const edgeCounts = new Map<string, { a: number; b: number; count: number }>();
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const tri = [indices[i]!, indices[i + 1]!, indices[i + 2]!];
    for (let e = 0; e < 3; e++) {
      const a = tri[e]!;
      const b = tri[(e + 1) % 3]!;
      const lo = a < b ? a : b;
      const hi = a < b ? b : a;
      const k = `${lo}_${hi}`;
      const existing = edgeCounts.get(k);
      if (existing) existing.count++;
      else edgeCounts.set(k, { a, b, count: 1 });
    }
  }

  const skirtEdges: Array<[number, number]> = [];
  for (const edge of edgeCounts.values()) {
    if (edge.count === 1 && isOnBorder(edge.a) && isOnBorder(edge.b)) {
      skirtEdges.push([edge.a, edge.b]);
    }
  }

  if (skirtEdges.length === 0) {
    return {
      positions,
      uvs,
      indices: indices instanceof Uint32Array ? indices : Uint32Array.from(indices),
      normals: normals ?? null,
      minX,
      maxX,
      minZ,
      maxZ,
    };
  }

  const extraVerts = skirtEdges.length * 4;
  const outPos = new Float32Array((vCount + extraVerts) * 3);
  outPos.set(positions);
  const outUvs = new Float32Array((vCount + extraVerts) * 2);
  outUvs.set(uvs);
  const outNormals = normals ? new Float32Array((vCount + extraVerts) * 3) : null;
  if (outNormals && normals) outNormals.set(normals);
  const outIdx = new Uint32Array(indices.length + skirtEdges.length * 6);
  outIdx.set(indices);

  let vc = vCount;
  let ic = indices.length;
  for (const [a, b] of skirtEdges) {
    const ax = positions[a * 3]!;
    const ay = positions[a * 3 + 1]!;
    const az = positions[a * 3 + 2]!;
    const bx = positions[b * 3]!;
    const by = positions[b * 3 + 1]!;
    const bz = positions[b * 3 + 2]!;
    const au = uvs[a * 2]!;
    const av = uvs[a * 2 + 1]!;
    const bu = uvs[b * 2]!;
    const bv = uvs[b * 2 + 1]!;

    // Duplicate top pair + dropped bottom pair so skirt normal stays flat/outward without bending terrain shading
    outPos.set([ax, ay, az, bx, by, bz, ax, ay - skirtDropM, az, bx, by - skirtDropM, bz], vc * 3);
    outUvs.set([au, av, bu, bv, au, av, bu, bv], vc * 2);
    if (outNormals) {
      const ex = bx - ax;
      const ez = bz - az;
      const len = Math.hypot(ex, ez) || 1;
      const nx = -ez / len;
      const nz = ex / len;
      outNormals.set([nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz], vc * 3);
    }
    outIdx.set([vc, vc + 2, vc + 1, vc + 1, vc + 2, vc + 3], ic);
    vc += 4;
    ic += 6;
  }

  return { positions: outPos, uvs: outUvs, indices: outIdx, normals: outNormals, minX, maxX, minZ, maxZ };
}

export interface TerrainStatus {
  nearLoaded: number;
  farLoaded: number;
  pending: number;
  error: string | null;
}

interface TerrainTslUniforms {
  uOriginElevationM: ReturnType<typeof uniform<number>>;
  uSnowlineM: ReturnType<typeof uniform<number>>;
  uSnowDepthM: ReturnType<typeof uniform<number>>;
  uWetness: ReturnType<typeof uniform<number>>;
  uCloudTime: ReturnType<typeof uniform<number>>;
  uCloudCover: ReturnType<typeof uniform<number>>;
  uCloudSunDir: ReturnType<typeof uniform<THREE.Vector3>>;
  uCloudDaylight: ReturnType<typeof uniform<number>>;
  uSpringBlend: ReturnType<typeof uniform<number>>;
  uAutumnBlend: ReturnType<typeof uniform<number>>;
}

const CORE_ZOOM = 14; // ~850 m x 1.2 km ultra-sharp swissALTI3D corridor tiles (~5-8m vertices!)
const CORE_RADIUS = 2; // 5x5 grid (~4.2 km x 6 km) covering the full 2.6km swissBUILDINGS3D view at 0.0m bias
const NEAR_ZOOM = 13; // ~1.7 km x 2.4 km mid-field swissALTI3D tiles
const NEAR_RADIUS = 2; // 5x5 grid (~9 km x 12 km terrain)
const FAR_ZOOM = 11; // ~6.8 km x 9.7 km alpine panorama tiles
const FAR_RADIUS = 3; // 7x7 grid (~48 km x 68 km 360-degree alpine horizon!)

const SWISSIMAGE_CORE_Z = 16; // Crisp 10-30cm SWISSIMAGE right beside the road
const SWISSIMAGE_NEAR_Z = 15;
const SWISSIMAGE_FAR_Z = 13;

// Verified directly against api3.geo.admin.ch: ch.swisstopo.terrain.3d stores exact Swiss orthometric heights (LN02 m ü. M.)
const CESIUM_TO_ORTHO_OFFSET_M = 0.0;

const terrHashTsl = Fn(([p]: [ReturnType<typeof vec2>]) =>
  fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453)),
);

const terrNoiseTsl = Fn(([p]: [ReturnType<typeof vec2>]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  return mix(
    mix(terrHashTsl(i), terrHashTsl(i.add(vec2(1.0, 0.0))), u.x),
    mix(terrHashTsl(i.add(vec2(0.0, 1.0))), terrHashTsl(i.add(vec2(1.0, 1.0))), u.x),
    u.y,
  );
});

const terrFbmTsl = Fn(([pIn]: [ReturnType<typeof vec2>]) => {
  // Match SkyAtmosphere.ts rotated skyFbm exactly so projected cloud shadows align with overhead clouds
  const p0 = pIn;
  const v0 = terrNoiseTsl(p0).mul(0.52);
  const p1 = vec2(p0.x.mul(0.8).add(p0.y.mul(0.6)), p0.x.mul(-0.6).add(p0.y.mul(0.8))).mul(2.04).add(vec2(17.1, 31.7));
  const v1 = terrNoiseTsl(p1).mul(0.26);
  const p2 = vec2(p1.x.mul(0.8).add(p1.y.mul(0.6)), p1.x.mul(-0.6).add(p1.y.mul(0.8))).mul(2.04).add(vec2(17.1, 31.7));
  const v2 = terrNoiseTsl(p2).mul(0.13);
  const p3 = vec2(p2.x.mul(0.8).add(p2.y.mul(0.6)), p2.x.mul(-0.6).add(p2.y.mul(0.8))).mul(2.04).add(vec2(17.1, 31.7));
  const v3 = terrNoiseTsl(p3).mul(0.065);
  return v0.add(v1).add(v2).add(v3);
});

/**
 * Creates a native WebGPU / TSL 4-Biome Swiss Alpine Terrain `MeshStandardNodeMaterial`:
 * - Anti-tiled dual-scale PBR Meadow Turf & Conifer Forest Floor splatting preserving SWISSIMAGE macro hues
 * - Triplanar Fractured Swiss Granite Cliffs on steep slopes (>26 deg) with moss ledges
 * - Dynamic Alpine Snowline + crystal sparkle + rain wetness + sweeping volumetric cloud shadows
 * - Live zero-recompile SWISSIMAGE texture swap via `swissMapNode.value = tex`
 */
function createAlpineTerrainMaterial(
  uniforms: TerrainTslUniforms,
  pbrNodes: TerrainPbrNodes,
  placeholderTex: THREE.Texture,
  tier: 'core' | 'near' | 'far',
  isNear: boolean,
): { material: MeshStandardNodeMaterial; swissMapNode: ReturnType<typeof texture> } {
  const mat = new MeshStandardNodeMaterial({
    roughness: 0.94,
    metalness: 0.0,
    polygonOffset: true,
    polygonOffsetFactor: tier === 'core' ? 2 : tier === 'near' ? 3 : 5,
    polygonOffsetUnits: tier === 'core' ? 3 : tier === 'near' ? 4 : 6,
  });

  const swissMapNode = texture(placeholderTex, uv());
  const baseCol = swissMapNode.rgb;

  const wn = normalize(normalWorld.add(vec3(0.0, 0.00001, 0.0)));
  const pXZ = positionWorld.xz;
  const absEle = uniforms.uOriginElevationM.add(positionWorld.y);
  const camDist = length(positionWorld.sub(cameraPosition));
  const nearFade = float(1.0).sub(smoothstep(28.0, 290.0, camDist));
  const ultraNear = float(1.0).sub(smoothstep(10.0, 110.0, camDist));

  const macroTurf = terrFbmTsl(pXZ.mul(0.055));
  const fineBlade = terrNoiseTsl(pXZ.mul(2.6));
  const uvFine = pXZ.mul(0.24);
  const uvCoarse = vec2(
    pXZ.x.mul(0.8).sub(pXZ.y.mul(0.6)),
    pXZ.x.mul(0.6).add(pXZ.y.mul(0.8)),
  ).mul(0.068);

  const baseLum = dot(baseCol, vec3(0.299, 0.587, 0.114));
  const greenChroma = clamp(baseCol.g.sub(max(baseCol.r, baseCol.b).mul(0.85)).mul(4.8), 0.0, 1.0);
  const forestFloorW = float(1.0)
    .sub(smoothstep(0.08, 0.24, baseLum))
    .mul(smoothstep(0.05, 0.35, greenChroma));
  const meadowW = smoothstep(0.12, 0.55, greenChroma).mul(float(1.0).sub(forestFloorW.mul(0.78)));

  let groundColor = baseCol;
  let pbrBiomeNorm = vec3(0.0, 0.0, 1.0);
  let pbrHeight = float(0.5);
  let groundRoughSample = float(0.90);

  if (isNear) {
    const mCol = mix(
      pbrNodes.meadowAlbedo.sample(uvFine).rgb,
      pbrNodes.meadowAlbedo.sample(uvCoarse).rgb,
      0.38,
    );
    const mNrmA = pbrNodes.meadowNormal.sample(uvFine);
    const mNrmB = pbrNodes.meadowNormal.sample(uvCoarse);
    const meadowN = normalize(mix(mNrmA.rgb, mNrmB.rgb, 0.35).mul(2.0).sub(1.0));
    const meadowR = mix(
      pbrNodes.meadowRough.sample(uvFine).r,
      pbrNodes.meadowRough.sample(uvCoarse).r,
      0.35,
    );

    const fCol = mix(
      pbrNodes.forestAlbedo.sample(uvFine.mul(1.15)).rgb,
      pbrNodes.forestAlbedo.sample(uvCoarse.mul(1.1)).rgb,
      0.35,
    );
    const fNrmA = pbrNodes.forestNormal.sample(uvFine.mul(1.15));
    const forestN = normalize(fNrmA.rgb.mul(2.0).sub(1.0));
    const forestR = pbrNodes.forestRough.sample(uvFine.mul(1.15)).r;

    // Derive micro-height proxy from albedo luminance (JPEG normal maps have no alpha channel!)
    const mH = clamp(dot(mCol, vec3(0.299, 0.587, 0.114)).mul(1.6), 0.0, 1.0);
    const fH = clamp(dot(fCol, vec3(0.299, 0.587, 0.114)).mul(1.8), 0.0, 1.0);
    const fWeight = clamp(forestFloorW.add(fH.sub(mH).mul(0.22)), 0.0, 1.0);
    const groundTex = mix(mCol, fCol, fWeight);
    pbrBiomeNorm = normalize(mix(meadowN, forestN, fWeight));
    pbrHeight = mix(mH, fH, fWeight);
    groundRoughSample = mix(meadowR, forestR, fWeight);

    const vegMask = clamp(meadowW.add(forestFloorW), 0.0, 1.0);
    const macroTint = baseCol.div(max(vec3(0.18), vec3(baseLum)));
    const tintedPbr = groundTex
      .mul(clamp(macroTint, vec3(0.68), vec3(1.38)))
      .mul(float(0.72).add(baseLum.mul(1.15)));
    const detailBlend = vegMask.mul(nearFade).mul(float(0.58).add(ultraNear.mul(0.26)));
    const vegBlended = mix(baseCol, tintedPbr, detailBlend);

    const nonVegGrain = float(0.86).add(pbrHeight.mul(0.6).add(fineBlade.mul(0.4)).mul(0.28));
    groundColor = vegBlended.mul(mix(float(1.0), nonVegGrain, float(1.0).sub(vegMask).mul(nearFade).mul(0.65)));
  } else {
    const meadowMod = float(0.85).add(macroTurf.mul(0.22)).add(fineBlade.mul(0.08));
    groundColor = baseCol.mul(mix(float(1.0), meadowMod, nearFade.mul(0.35)));
  }

  // 2. Triplanar Fractured Swiss Granite Cliffs (>26 deg)
  const slopeMask = float(1.0).sub(smoothstep(0.56, 0.90, wn.y));
  const absN = abs(wn);
  const bwRaw = absN.mul(absN).mul(absN);
  const blendW = bwRaw.div(max(bwRaw.x.add(bwRaw.y).add(bwRaw.z), float(0.0001)));

  const rUvX = vec2(positionWorld.z.mul(0.11), positionWorld.y.mul(0.14));
  const rUvZ = vec2(positionWorld.x.mul(0.11), positionWorld.y.mul(0.14));
  const rUvY = pXZ.mul(0.12);

  const rkCol = pbrNodes.rockAlbedo.sample(rUvX).rgb.mul(blendW.x)
    .add(pbrNodes.rockAlbedo.sample(rUvY).rgb.mul(blendW.y))
    .add(pbrNodes.rockAlbedo.sample(rUvZ).rgb.mul(blendW.z));
  const rkNrm = pbrNodes.rockNormal.sample(rUvX).mul(blendW.x)
    .add(pbrNodes.rockNormal.sample(rUvY).mul(blendW.y))
    .add(pbrNodes.rockNormal.sample(rUvZ).mul(blendW.z));

  // High-frequency close-range granite fracture & scree micro-detail (sharpens road cuts within 0..180m!)
  const rMicroX = vec2(positionWorld.z.mul(0.52), positionWorld.y.mul(0.58));
  const rMicroZ = vec2(positionWorld.x.mul(0.52), positionWorld.y.mul(0.58));
  const rMicroY = pXZ.mul(0.54);
  const rkMicroCol = pbrNodes.rockAlbedo.sample(rMicroX).rgb.mul(blendW.x)
    .add(pbrNodes.rockAlbedo.sample(rMicroY).rgb.mul(blendW.y))
    .add(pbrNodes.rockAlbedo.sample(rMicroZ).rgb.mul(blendW.z));
  const rkMicroNrm = pbrNodes.rockNormal.sample(rMicroX).mul(blendW.x)
    .add(pbrNodes.rockNormal.sample(rMicroY).mul(blendW.y))
    .add(pbrNodes.rockNormal.sample(rMicroZ).mul(blendW.z));
  const rkRough = pbrNodes.rockRough.sample(rUvX).r.mul(blendW.x)
    .add(pbrNodes.rockRough.sample(rUvY).r.mul(blendW.y))
    .add(pbrNodes.rockRough.sample(rUvZ).r.mul(blendW.z));
  const rockDetailBlend = nearFade.mul(isNear ? 0.58 : 0.22);
  const rkColCombined = mix(rkCol, rkCol.mul(rkMicroCol.mul(1.38)), rockDetailBlend);
  const triRockNrm = normalize(
    mix(rkNrm.rgb, rkMicroNrm.rgb, rockDetailBlend.mul(0.65)).mul(2.0).sub(1.0),
  );
  // Real crevice AO derived from scanned rock albedo luminance & normal slope instead of JPEG .a == 1.0
  const rockStrataVal = clamp(dot(rkColCombined, vec3(0.299, 0.587, 0.114)).mul(1.45), 0.0, 1.0);
  const rockCreviceAo = mix(float(1.0), float(0.60).add(rockStrataVal.mul(0.42)), rockDetailBlend);

  const macroRock = float(0.76).add(
    terrFbmTsl(vec2(pXZ.x.add(pXZ.y).mul(0.018), positionWorld.y.mul(0.055))).mul(0.44),
  );
  const mossBand = smoothstep(0.56, 0.82, wn.y)
    .mul(float(1.0).sub(smoothstep(1750.0, 2250.0, absEle)))
    .mul(smoothstep(0.42, 0.72, macroTurf));
  const granite = mix(rkColCombined.mul(macroRock).mul(rockCreviceAo), vec3(0.20, 0.30, 0.15), mossBand.mul(0.42));
  const hSlope = clamp(slopeMask.mul(1.15).add(rockStrataVal.sub(pbrHeight).mul(0.22).mul(slopeMask)), 0.0, 1.0);
  const rockBlended = mix(groundColor, granite, hSlope.mul(0.92));
  const seasonMask = float(1.0).sub(hSlope.mul(0.85));
  const springTinted = mix(rockBlended, rockBlended.mul(vec3(0.95, 1.12, 0.84)), uniforms.uSpringBlend.mul(seasonMask).mul(0.55));
  const seasonalGround = mix(springTinted, springTinted.mul(vec3(1.24, 0.92, 0.62)), uniforms.uAutumnBlend.mul(seasonMask).mul(0.62));

  // 3. Dynamic alpine snowline + lightweight aspect-driven melt + crisp hash micro-glints
  const snowNoise = terrFbmTsl(pXZ.mul(0.015)).sub(0.5).mul(180.0);
  const sunDirXZ = normalize(vec2(uniforms.uCloudSunDir.x, uniforms.uCloudSunDir.z).add(vec2(0.0001, 0.0001)));
  const sunAspect = clamp(dot(normalize(vec2(wn.x, wn.z).add(vec2(0.0001, 0.0001))), sunDirXZ), float(-1.0), float(1.0));
  const aspectMeltBias = sunAspect.mul(smoothstep(0.05, 0.45, float(1.0).sub(wn.y))).mul(float(165.0).sub(clamp(uniforms.uSnowDepthM, 0.0, 1.5).mul(55.0)));
  const snowAltMask = smoothstep(
    uniforms.uSnowlineM.sub(140.0),
    uniforms.uSnowlineM.add(120.0),
    absEle.add(snowNoise).sub(aspectMeltBias),
  );
  const snowMask = snowAltMask.mul(smoothstep(0.58, 0.82, wn.y));
  const snowSparkle = step(0.968, terrHashTsl(floor(positionWorld.xz.mul(7.0)).add(vec2(floor(positionWorld.y.mul(3.5)))))).mul(ultraNear);
  const alpineSnow = vec3(0.92, 0.95, 0.99)
    .mul(float(0.93).add(fineBlade.mul(0.07)))
    .add(vec3(0.35, 0.38, 0.42).mul(snowSparkle).mul(uniforms.uCloudDaylight));
  const snowBlended = mix(seasonalGround, alpineSnow, snowMask.mul(0.92));

  // 4. Wet darkening in rain
  const wetBlended = snowBlended.mul(mix(float(1.0), float(0.70), uniforms.uWetness.mul(float(1.0).sub(snowMask))));

  // 5. Sweeping volumetric cloud shadows projected onto mountainsides
  const cloudAlt = max(float(600.0), float(2900.0).sub(absEle));
  const projXZ = pXZ.add(uniforms.uCloudSunDir.xz.div(max(float(0.22), uniforms.uCloudSunDir.y)).mul(cloudAlt));
  const cUv = projXZ.mul(0.00042).add(vec2(uniforms.uCloudTime.mul(0.008), uniforms.uCloudTime.mul(0.004)));
  const cDens = terrFbmTsl(cUv);
  const cThresh = float(1.0).sub(clamp(float(0.18).add(uniforms.uCloudCover.mul(0.72)), 0.12, 0.92));
  const cShadow = smoothstep(cThresh.sub(0.08), cThresh.add(0.18), cDens)
    .mul(smoothstep(0.08, 0.35, uniforms.uCloudCover))
    .mul(float(1.0).sub(uniforms.uCloudCover.mul(0.55)))
    .mul(smoothstep(0.08, 0.18, uniforms.uCloudSunDir.y));
  const finalColor = wetBlended.mul(mix(float(1.0), float(0.54), cShadow.mul(uniforms.uCloudDaylight)));

  mat.colorNode = finalColor;

  // Multi-biome PBR Normal Mapping
  const nFade = float(1.0).sub(smoothstep(22.0, 280.0, camDist)).mul(isNear ? 1.0 : 0.25);
  const detailN = mix(pbrBiomeNorm, triRockNrm, slopeMask.mul(0.9));
  const nStrength = mix(float(0.62), float(1.15), slopeMask).mul(float(1.0).sub(snowMask.mul(0.75))).mul(nFade);
  const worldPerturbed = normalize(
    wn.add(vec3(detailN.x, detailN.y.mul(0.35).mul(slopeMask), detailN.y).mul(nStrength)),
  );
  mat.normalNode = transformNormalToView(worldPerturbed);

  // Dynamic roughness from real scanned rough.jpg textures (dry alpine granite stays matte ~0.78..0.96!)
  const groundRough = clamp(groundRoughSample, 0.72, 0.98).mul(mix(float(1.0), float(0.95), forestFloorW));
  const rockRough = clamp(rkRough, 0.72, 0.96);
  let rough = mix(groundRough, rockRough, slopeMask.mul(0.88));
  rough = mix(rough, float(0.66).sub(snowSparkle.mul(0.42)), snowMask);
  rough = mix(rough, float(0.30), uniforms.uWetness.mul(float(1.0).sub(snowMask)).mul(0.72));
  mat.roughnessNode = rough;

  return { material: mat, swissMapNode };
}

/**
 * Streams real swisstopo Quantized Mesh 1.0 terrain (`ch.swisstopo.terrain.3d`)
 * draped with real `SWISSIMAGE` WMTS aerial orthophotos and enhanced with
 * triplanar granite cliffs, close-up micro-detail, and dynamic alpine snowlines.
 */
export class TerrainSystem {
  public readonly group = new THREE.Group();
  private readonly loadedTiles = new Map<string, LoadedTerrainTile>();
  private readonly pendingKeys = new Set<string>();
  private readonly failedKeys = new Set<string>();
  private readonly pbrSuite: SwissTerrainPbrSuite;
  private readonly pbrNodes: TerrainPbrNodes;
  private readonly ktx2Textures: THREE.CompressedTexture[] = [];
  private ktx2UpgradeStarted = false;
  private readonly placeholderTex: THREE.DataTexture;
  private readonly uniforms: TerrainTslUniforms;

  private tileUrlTemplate: string | null = null;
  private tileVersion = '1.43646.0';
  private layerInitPromise: Promise<void> | null = null;
  private lastCenterCoreKey = '';
  private lastError: string | null = null;
  private activeRouteId: string | null = null;
  private activeRouteOrigin: { east: number; north: number; elevation: number } | null = null;
  private carver: RouteCorridorCarver | null = null;
  private heightRevision = 0;
  private loadGeneration = 0;
  private abortController = new AbortController();
  private disposed = false;

  constructor() {
    this.group.name = 'SwisstopoTerrainGroup';
    this.pbrSuite = createSwissTerrainPbrSuite(256);
    this.pbrNodes = {
      meadowAlbedo: texture(this.pbrSuite.meadowAlbedo),
      meadowNormal: texture(this.pbrSuite.meadowNormal),
      meadowRough: texture(this.pbrSuite.meadowRough),
      forestAlbedo: texture(this.pbrSuite.forestAlbedo),
      forestNormal: texture(this.pbrSuite.forestNormal),
      forestRough: texture(this.pbrSuite.forestRough),
      rockAlbedo: texture(this.pbrSuite.rockAlbedo),
      rockNormal: texture(this.pbrSuite.rockNormal),
      rockRough: texture(this.pbrSuite.rockRough),
    };
    this.placeholderTex = new THREE.DataTexture(new Uint8Array([92, 110, 84, 255]), 1, 1, THREE.RGBAFormat);
    this.placeholderTex.colorSpace = THREE.SRGBColorSpace;
    this.placeholderTex.magFilter = THREE.LinearFilter;
    this.placeholderTex.minFilter = THREE.LinearMipmapLinearFilter;
    this.placeholderTex.generateMipmaps = true;
    this.placeholderTex.needsUpdate = true;
    this.uniforms = {
      uOriginElevationM: uniform(1500.0),
      uSnowlineM: uniform(2650.0),
      uSnowDepthM: uniform(0.0),
      uWetness: uniform(0.0),
      uCloudTime: uniform(0.0),
      uCloudCover: uniform(0.25),
      uCloudSunDir: uniform(new THREE.Vector3(0.5, 0.7, -0.4).normalize()),
      uCloudDaylight: uniform(1.0),
      uSpringBlend: uniform(0.0),
      uAutumnBlend: uniform(0.0),
    };
  }

  /** Monotonic counter bumped whenever a core/near terrain height tile loads or unloads */
  public getHeightRevision(): number {
    return this.heightRevision;
  }

  /**
   * Exact O(1) barycentric height lookup on the rendered `swissALTI3D` terrain mesh
   * at local world `(worldX, worldZ)` coordinates (preferring highest-zoom `z=14` core tiles).
   * Returns `null` if no core/near terrain tile currently covers `(worldX, worldZ)`.
   */
  public sampleHeightAt(worldX: number, worldZ: number): number | null {
    // Fast bbox pre-reject before querying tile height index (preferring highest-zoom z=14 core tiles).
    for (const tile of this.loadedTiles.values()) {
      if (tile.z !== CORE_ZOOM || !tile.heightIndex) continue;
      const mx = worldX - tile.mesh.position.x;
      const mz = worldZ - tile.mesh.position.z;
      if (mx < tile.minX || mx > tile.maxX || mz < tile.minZ || mz > tile.maxZ) continue;
      const h = tile.heightIndex.sample(mx, mz);
      if (h !== null) return h + tile.mesh.position.y;
    }
    for (const tile of this.loadedTiles.values()) {
      if (tile.z !== NEAR_ZOOM || !tile.heightIndex) continue;
      const mx = worldX - tile.mesh.position.x;
      const mz = worldZ - tile.mesh.position.z;
      if (mx < tile.minX || mx > tile.maxX || mz < tile.minZ || mz > tile.maxZ) continue;
      const h = tile.heightIndex.sample(mx, mz);
      if (h !== null) return h + tile.mesh.position.y;
    }
    return null;
  }

  /** Bind the active route so terrain vertices smoothly carve & conform to the road corridor */
  public setRoute(route: RoutePackage | null): void {
    this.activeRouteId = route?.id ?? null;
    this.activeRouteOrigin = route ? { ...route.originLV95 } : null;
    this.carver = route ? new RouteCorridorCarver(route) : null;
  }

  public getStatus(): TerrainStatus {
    let nearLoaded = 0;
    let farLoaded = 0;
    for (const tile of this.loadedTiles.values()) {
      if (tile.z >= NEAR_ZOOM) nearLoaded++;
      else farLoaded++;
    }
    return {
      nearLoaded,
      farLoaded,
      pending: this.pendingKeys.size,
      error: this.lastError,
    };
  }

  public updateAtmosphere(
    originElevationM: number,
    freezingLevelM: number,
    wetness: number,
    cloudTime = 0,
    cloudCover = 0.25,
    sunDir?: THREE.Vector3,
    daylight = 1.0,
    snowDepthM = 0.0,
    springBlend = 0.0,
    autumnBlend = 0.0,
  ): void {
    this.uniforms.uOriginElevationM.value = originElevationM;
    this.uniforms.uSnowlineM.value = freezingLevelM + 120;
    this.uniforms.uSnowDepthM.value = Math.max(0, Math.min(5, snowDepthM));
    this.uniforms.uWetness.value = Math.max(0, Math.min(1, wetness));
    this.uniforms.uCloudTime.value = cloudTime;
    this.uniforms.uCloudCover.value = cloudCover;
    if (sunDir) this.uniforms.uCloudSunDir.value.copy(sunDir);
    this.uniforms.uCloudDaylight.value = daylight;
    this.uniforms.uSpringBlend.value = Math.max(0, Math.min(1, springBlend));
    this.uniforms.uAutumnBlend.value = Math.max(0, Math.min(1, autumnBlend));
  }

  public shiftOrigin(delta: { x: number; y: number; z: number }): void {
    for (const tile of this.loadedTiles.values()) {
      tile.mesh.position.x += delta.x;
      tile.mesh.position.y += delta.y;
      tile.mesh.position.z += delta.z;
    }
  }

  public update(lat: number, lon: number, origin: FloatingOrigin): void {
    if (this.disposed) return;

    this.uniforms.uOriginElevationM.value = origin.getOrigin().elevation;

    const coreCenter = lonLatToGeodeticTile(lon, lat, CORE_ZOOM);
    const centerKey = `${coreCenter.z}/${coreCenter.x}/${coreCenter.y}`;
    if (centerKey === this.lastCenterCoreKey) return;
    this.lastCenterCoreKey = centerKey;

    if (this.activeRouteId) {
      // C# .NET 9 backend handles layer.json & terrain carving directly — stream immediately!
      this.syncTileRings(lat, lon, origin);
      return;
    }

    const gen = this.loadGeneration;
    const signal = this.abortController.signal;
    void this.ensureLayerInitialized().then(() => {
      if (this.disposed || this.loadGeneration !== gen || !this.tileUrlTemplate) return;
      this.syncTileRings(lat, lon, origin);
    });
    void signal;
  }

  public clear(): void {
    this.loadGeneration++;
    this.abortController.abort();
    this.abortController = new AbortController();
    for (const tile of this.loadedTiles.values()) {
      this.disposeTile(tile);
    }
    this.loadedTiles.clear();
    this.pendingKeys.clear();
    this.failedKeys.clear();
    this.lastCenterCoreKey = '';
    this.heightRevision++;
  }

  /**
   * Atomically upgrades all 9 terrain PBR TextureNodes to hardware-compressed 1024x1024 KTX2 UASTC
   * textures once `initKtx2TextureSupport()` has run (zero shader recompile, JPG fallback retained).
   */
  public async upgradePbrTexturesToKtx2(): Promise<number> {
    if (this.ktx2UpgradeStarted || this.disposed || !isKtx2SupportReady()) return 0;
    this.ktx2UpgradeStarted = true;
    const jobs: ReadonlyArray<[keyof TerrainPbrNodes, string, boolean]> = [
      ['meadowAlbedo', SCANNED_KTX2_URLS.meadowDiff, true],
      ['meadowNormal', SCANNED_KTX2_URLS.meadowNor, false],
      ['meadowRough', SCANNED_KTX2_URLS.meadowRough, false],
      ['forestAlbedo', SCANNED_KTX2_URLS.forestDiff, true],
      ['forestNormal', SCANNED_KTX2_URLS.forestNor, false],
      ['forestRough', SCANNED_KTX2_URLS.forestRough, false],
      ['rockAlbedo', SCANNED_KTX2_URLS.rockDiff, true],
      ['rockNormal', SCANNED_KTX2_URLS.rockNor, false],
      ['rockRough', SCANNED_KTX2_URLS.rockRough, false],
    ];
    let upgraded = 0;
    for (const [key, url, srgb] of jobs) {
      const ktxTex = await loadOptionalKtx2Texture(url, srgb);
      if (!ktxTex) continue;
      if (this.disposed) {
        ktxTex.dispose();
        return upgraded;
      }
      this.ktx2Textures.push(ktxTex);
      this.pbrNodes[key].value = ktxTex;
      upgraded++;
    }
    return upgraded;
  }

  public dispose(): void {
    this.disposed = true;
    this.clear();
    for (const kt of this.ktx2Textures) kt.dispose();
    this.ktx2Textures.length = 0;
    this.pbrSuite.dispose();
    this.placeholderTex.dispose();
  }

  private async ensureLayerInitialized(): Promise<void> {
    if (this.tileUrlTemplate) return;
    if (this.layerInitPromise) return this.layerInitPromise;

    this.layerInitPromise = (async () => {
      try {
        const base = SWISSTOPO_ENDPOINTS.terrainQuantizedMesh;
        const res = await fetch(`${base}layer.json`);
        if (!res.ok) throw new Error(`layer.json HTTP ${res.status}`);
        const meta = (await res.json()) as TerrainLayerJson;
        const tpl = meta.tiles?.[0] ?? '{z}/{x}/{y}.terrain';
        if (meta.version) {
          this.tileVersion = meta.version;
        }
        // IMPORTANT: Do NOT pass `{z}/{x}/{y}` through `new URL()`, which percent-encodes braces to %7Bz%7D!
        const cleanBase = base.endsWith('/') ? base : `${base}/`;
        const cleanTpl = tpl.replace(/^\/+/, '');
        this.tileUrlTemplate = tpl.startsWith('http') ? tpl : `${cleanBase}${cleanTpl}`;
        this.lastError = null;
      } catch (err) {
        this.lastError =
          err instanceof Error ? err.message : 'Failed to load swisstopo layer.json';
      }
    })();

    return this.layerInitPromise;
  }

  private syncTileRings(lat: number, lon: number, origin: FloatingOrigin): void {
    const desiredKeys = new Set<string>();
    const coreCenter = lonLatToGeodeticTile(lon, lat, CORE_ZOOM);
    const nearCenter = lonLatToGeodeticTile(lon, lat, NEAR_ZOOM);
    const farCenter = lonLatToGeodeticTile(lon, lat, FAR_ZOOM);

    // Compute geographic bounds covered by the finer rings so coarse tiles NEVER overlap underneath & poke through!
    const coreMinX = coreCenter.x - CORE_RADIUS;
    const coreMaxX = coreCenter.x + CORE_RADIUS;
    const coreMinY = coreCenter.y - CORE_RADIUS;
    const coreMaxY = coreCenter.y + CORE_RADIUS;

    const nearMinX = nearCenter.x - NEAR_RADIUS;
    const nearMaxX = nearCenter.x + NEAR_RADIUS;
    const nearMinY = nearCenter.y - NEAR_RADIUS;
    const nearMaxY = nearCenter.y + NEAR_RADIUS;

    // 1. Ultra-sharp z=14 core right around the rider (3x3)
    for (let dx = -CORE_RADIUS; dx <= CORE_RADIUS; dx++) {
      for (let dy = -CORE_RADIUS; dy <= CORE_RADIUS; dy++) {
        const x = coreCenter.x + dx;
        const y = coreCenter.y + dy;
        const key = `${CORE_ZOOM}/${x}/${y}`;
        desiredKeys.add(key);
        if (!this.loadedTiles.has(key) && !this.pendingKeys.has(key) && !this.failedKeys.has(key)) {
          void this.loadTerrainTile(CORE_ZOOM, x, y, origin, 'core');
        }
      }
    }

    // 2. Mid-field z=13 ring (~9x12 km) — skip tiles completely covered by z=14 core
    for (let dx = -NEAR_RADIUS; dx <= NEAR_RADIUS; dx++) {
      for (let dy = -NEAR_RADIUS; dy <= NEAR_RADIUS; dy++) {
        const x = nearCenter.x + dx;
        const y = nearCenter.y + dy;
        // A z=13 tile (x,y) maps to z=14 children [2x..2x+1, 2y..2y+1]
        const fullyCoveredByCore =
          x * 2 >= coreMinX &&
          x * 2 + 1 <= coreMaxX &&
          y * 2 >= coreMinY &&
          y * 2 + 1 <= coreMaxY;
        if (fullyCoveredByCore) continue;

        const key = `${NEAR_ZOOM}/${x}/${y}`;
        desiredKeys.add(key);
        if (!this.loadedTiles.has(key) && !this.pendingKeys.has(key) && !this.failedKeys.has(key)) {
          void this.loadTerrainTile(NEAR_ZOOM, x, y, origin, 'near');
        }
      }
    }

    // 3. Far alpine horizon z=11 ring (~50 km panorama) — skip tiles covered by z=13 near ring!
    for (let dx = -FAR_RADIUS; dx <= FAR_RADIUS; dx++) {
      for (let dy = -FAR_RADIUS; dy <= FAR_RADIUS; dy++) {
        const x = farCenter.x + dx;
        const y = farCenter.y + dy;
        // A z=11 tile (x,y) overlaps z=13 range [4x..4x+3, 4y..4y+3]; skip center tile that sits right on rider!
        const overlapsRiderCenter =
          nearCenter.x >= x * 4 &&
          nearCenter.x <= x * 4 + 3 &&
          nearCenter.y >= y * 4 &&
          nearCenter.y <= y * 4 + 3;
        const fullyCoveredByNear =
          x * 4 >= nearMinX &&
          x * 4 + 3 <= nearMaxX &&
          y * 4 >= nearMinY &&
          y * 4 + 3 <= nearMaxY;
        if (overlapsRiderCenter || fullyCoveredByNear) continue;

        const key = `${FAR_ZOOM}/${x}/${y}`;
        desiredKeys.add(key);
        if (!this.loadedTiles.has(key) && !this.pendingKeys.has(key) && !this.failedKeys.has(key)) {
          void this.loadTerrainTile(FAR_ZOOM, x, y, origin, 'far');
        }
      }
    }

    for (const [key, tile] of this.loadedTiles.entries()) {
      if (!desiredKeys.has(key)) {
        this.disposeTile(tile);
        this.loadedTiles.delete(key);
      }
    }
  }

  private async loadTerrainTile(
    z: number,
    x: number,
    y: number,
    origin: FloatingOrigin,
    tier: 'core' | 'near' | 'far',
  ): Promise<void> {
    const key = `${z}/${x}/${y}`;
    const gen = this.loadGeneration;
    const signal = this.abortController.signal;
    this.pendingKeys.add(key);
    const isNear = tier !== 'far';

    try {
      // Phase B2: Prefer pre-decoded, 3-pass carved ARM1 binary terrain meshes computed on the C# .NET 9 backend!
      if (this.activeRouteId && this.activeRouteOrigin) {
        const loadedFromCSharp = await this.tryLoadCarvedBinaryTile(
          key,
          z,
          x,
          y,
          tier,
          isNear,
          origin,
          gen,
          signal,
        );
        if (loadedFromCSharp || this.loadGeneration !== gen || this.disposed) return;
      }

      if (!this.tileUrlTemplate) return;
      const url = this.tileUrlTemplate
        .replaceAll('{z}', String(z))
        .replaceAll('{x}', String(x))
        .replaceAll('{y}', String(y))
        .replaceAll('{version}', this.tileVersion);

      const res = await fetch(url, {
        signal,
        headers: {
          Accept: 'application/vnd.quantized-mesh,application/octet-stream;q=0.9,*/*;q=0.01',
        },
      });
      if (this.disposed || this.loadGeneration !== gen) return;
      if (!res.ok) {
        this.failedKeys.add(key);
        return;
      }

      const buf = await res.arrayBuffer();
      if (this.disposed || this.loadGeneration !== gen) return;

      const decoded = parseQuantizedMesh(buf);
      const bounds = geodeticTileBounds(x, y, z);

      const imgZoom =
        tier === 'core'
          ? SWISSIMAGE_CORE_Z
          : tier === 'near'
            ? SWISSIMAGE_NEAR_Z
            : SWISSIMAGE_FAR_Z;
      const topLeftM = lonLatToMercatorTileFrac(bounds.westDeg, bounds.northDeg, imgZoom);
      const botRightM = lonLatToMercatorTileFrac(bounds.eastDeg, bounds.southDeg, imgZoom);

      const minTx = Math.floor(topLeftM.tx);
      const maxTx = Math.floor(botRightM.tx);
      const minTy = Math.floor(topLeftM.ty);
      const maxTy = Math.floor(botRightM.ty);
      const spanTx = maxTx - minTx + 1;
      const spanTy = maxTy - minTy + 1;

      // Overlapping coarse tiles are skipped in syncTileRings, so near needs only a tiny -0.2m anti-seam bias
      // (eliminating the 1.4m gap that previously made distant houses appear to float!)
      const verticalBias = tier === 'core' ? 0.0 : tier === 'near' ? -0.2 : -6.0;
      const localScratch = { x: 0, y: 0, z: 0 };

      const easts = new Array<number>(decoded.vertexCount);
      const norths = new Array<number>(decoded.vertexCount);
      const elevations = new Array<number>(decoded.vertexCount);
      const uvList = new Array<number>(decoded.vertexCount * 2);

      for (let i = 0; i < decoded.vertexCount; i++) {
        const u = decoded.uNorm[i]!;
        const v = decoded.vNorm[i]!;
        const lonDeg = bounds.westDeg + u * (bounds.eastDeg - bounds.westDeg);
        const latDeg = bounds.southDeg + v * (bounds.northDeg - bounds.southDeg);
        const rawOrthoH = decoded.heights[i]! + CESIUM_TO_ORTHO_OFFSET_M;

        const lv = wgs84ToLV95({ lat: latDeg, lon: lonDeg, elevation: rawOrthoH });
        easts[i] = lv.east;
        norths[i] = lv.north;
        elevations[i] = rawOrthoH;

        const m = lonLatToMercatorTileFrac(lonDeg, latDeg, imgZoom);
        uvList[i * 2] = (m.tx - minTx) / spanTx;
        uvList[i * 2 + 1] = 1 - (m.ty - minTy) / spanTy;
      }

      let finalIndices: number[] | Uint16Array | Uint32Array = decoded.indices;
      if (isNear && this.carver) {
        // Adaptively refine & carve triangles crossing the road corridor so terrain NEVER bridges over the road!
        const subdivPasses = tier === 'core' ? 3 : 2;
        const refined = this.carver.refineAndCarveMesh(
          easts,
          norths,
          elevations,
          uvList,
          Array.from(decoded.indices),
          subdivPasses,
        );
        finalIndices = refined.indices;
      }

      const finalVertCount = easts.length;
      const positions = new Float32Array(finalVertCount * 3);
      const uvs = new Float32Array(uvList);

      for (let i = 0; i < finalVertCount; i++) {
        origin.lv95ToLocal(
          { east: easts[i]!, north: norths[i]!, elevation: elevations[i]! + verticalBias },
          localScratch,
        );
        positions[i * 3] = localScratch.x;
        positions[i * 3 + 1] = localScratch.y;
        positions[i * 3 + 2] = localScratch.z;
      }

      const skirtDropM = tier === 'core' ? 4.5 : tier === 'near' ? 14.0 : 52.0;
      const baseHeightIndex = isNear ? new TileHeightIndex(positions, finalIndices, tier === 'core' ? 32 : 24) : null;
      const skirted = appendPerimeterEdgeSkirts(positions, uvs, finalIndices, skirtDropM);

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(skirted.positions, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(skirted.uvs, 2));
      geometry.setIndex(new THREE.BufferAttribute(skirted.indices, 1));
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();

      const { material, swissMapNode } = createAlpineTerrainMaterial(
        this.uniforms,
        this.pbrNodes,
        this.placeholderTex,
        tier,
        isNear,
      );

      const mesh = new THREE.Mesh(geometry, material);
      mesh.receiveShadow = isNear;
      mesh.castShadow = false;
      mesh.frustumCulled = true;
      mesh.name = `terrain_${key}`;

      this.group.add(mesh);

      const tileRecord: LoadedTerrainTile = {
        key,
        z,
        x,
        y,
        mesh,
        texture: null,
        swissMapNode,
        heightIndex: baseHeightIndex,
        minX: skirted.minX,
        maxX: skirted.maxX,
        minZ: skirted.minZ,
        maxZ: skirted.maxZ,
      };
      this.loadedTiles.set(key, tileRecord);
      if (isNear) {
        this.heightRevision++;
      }

      void this.attachSwissImageTexture(tileRecord, bounds, imgZoom, minTx, maxTx, minTy, maxTy, gen);
    } catch {
      if (this.loadGeneration === gen && !signal.aborted) {
        this.failedKeys.add(key);
      }
    } finally {
      if (this.loadGeneration === gen) {
        this.pendingKeys.delete(key);
      }
    }
  }

  /**
   * Streams a pre-decoded, 3-pass carved `ARM1` binary terrain mesh directly from the C# .NET 9 backend
   * and uploads Float32Array/Uint32Array views straight into Three.js BufferGeometry with zero JS CPU math.
   */
  private async tryLoadCarvedBinaryTile(
    key: string,
    z: number,
    x: number,
    y: number,
    tier: 'core' | 'near' | 'far',
    isNear: boolean,
    origin: FloatingOrigin,
    gen: number,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (!this.activeRouteId || !this.activeRouteOrigin) return false;
    try {
      const url = `/api/routes/${encodeURIComponent(this.activeRouteId)}/terrain/${z}/${x}/${y}.mesh?tier=${tier}`;
      const res = await fetch(url, { signal });
      if (this.disposed || this.loadGeneration !== gen) return false;
      if (!res.ok) return false;

      const buf = await res.arrayBuffer();
      if (this.disposed || this.loadGeneration !== gen || buf.byteLength < 32) return false;

      const dv = new DataView(buf);
      const magic = dv.getUint32(0, true);
      if (magic !== 0x41524d31) return false; // "ARM1"

      const vertCount = dv.getUint32(4, true);
      const indexCount = dv.getUint32(8, true);
      const imgZoom = dv.getInt32(12, true);
      const minTx = dv.getInt32(16, true);
      const maxTx = dv.getInt32(20, true);
      const minTy = dv.getInt32(24, true);
      const maxTy = dv.getInt32(28, true);

      let byteOff = 32;
      const positions = new Float32Array(buf, byteOff, vertCount * 3);
      byteOff += vertCount * 3 * 4;
      const normals = new Float32Array(buf, byteOff, vertCount * 3);
      byteOff += vertCount * 3 * 4;
      const uvs = new Float32Array(buf, byteOff, vertCount * 2);
      byteOff += vertCount * 2 * 4;
      const indices = new Uint32Array(buf, byteOff, indexCount);

      const skirtDropM = tier === 'core' ? 4.5 : tier === 'near' ? 14.0 : 52.0;
      const baseHeightIndex = isNear ? new TileHeightIndex(positions, indices, tier === 'core' ? 32 : 24) : null;
      const skirted = appendPerimeterEdgeSkirts(positions, uvs, indices, skirtDropM, normals);

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(skirted.positions, 3));
      if (skirted.normals) {
        geometry.setAttribute('normal', new THREE.BufferAttribute(skirted.normals, 3));
      }
      geometry.setAttribute('uv', new THREE.BufferAttribute(skirted.uvs, 2));
      geometry.setIndex(new THREE.BufferAttribute(skirted.indices, 1));
      geometry.computeBoundingSphere();

      const { material, swissMapNode } = createAlpineTerrainMaterial(
        this.uniforms,
        this.pbrNodes,
        this.placeholderTex,
        tier,
        isNear,
      );

      const mesh = new THREE.Mesh(geometry, material);
      mesh.receiveShadow = isNear;
      mesh.castShadow = false;
      mesh.frustumCulled = true;
      mesh.name = `terrain_cs_${key}`;

      // Align route-origin vertices seamlessly if FloatingOrigin has recentered from route start
      const curOrig = origin.getOrigin();
      mesh.position.set(
        this.activeRouteOrigin.east - curOrig.east,
        this.activeRouteOrigin.elevation - curOrig.elevation,
        -(this.activeRouteOrigin.north - curOrig.north),
      );

      this.group.add(mesh);

      const bounds = geodeticTileBounds(x, y, z);
      const tileRecord: LoadedTerrainTile = {
        key,
        z,
        x,
        y,
        mesh,
        texture: null,
        swissMapNode,
        heightIndex: baseHeightIndex,
        minX: skirted.minX,
        maxX: skirted.maxX,
        minZ: skirted.minZ,
        maxZ: skirted.maxZ,
      };
      this.loadedTiles.set(key, tileRecord);
      if (isNear) {
        this.heightRevision++;
      }

      void this.attachSwissImageTexture(tileRecord, bounds, imgZoom, minTx, maxTx, minTy, maxTy, gen);
      return true;
    } catch {
      return false;
    }
  }

  private async attachSwissImageTexture(
    tile: LoadedTerrainTile,
    _bounds: GeodeticTileBounds,
    imgZoom: number,
    minTx: number,
    maxTx: number,
    minTy: number,
    maxTy: number,
    gen: number,
  ): Promise<void> {
    // Exact tile span matching vertex UV spanTx/spanTy (fixes flat grey/beige edge clamping!)
    const cols = maxTx - minTx + 1;
    const rows = maxTy - minTy + 1;
    const maxDim = Math.max(cols, rows);
    const tilePx = maxDim > 8 ? 64 : maxDim > 4 ? 128 : 256;

    const canvas = document.createElement('canvas');
    canvas.width = cols * tilePx;
    canvas.height = rows * tilePx;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#53644d';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const loads: Array<Promise<void>> = [];
    for (let gx = 0; gx < cols; gx++) {
      for (let gy = 0; gy < rows; gy++) {
        const tx = minTx + gx;
        const ty = minTy + gy;
        const imgUrl = SWISSTOPO_ENDPOINTS.swissImageWmts3857
          .replace('{z}', String(imgZoom))
          .replace('{x}', String(tx))
          .replace('{y}', String(ty));

        loads.push(
          loadCorsImage(imgUrl)
            .then((img) => {
              if (!this.disposed && this.loadGeneration === gen && this.loadedTiles.has(tile.key)) {
                ctx.drawImage(img, gx * tilePx, gy * tilePx, tilePx, tilePx);
              }
            })
            .catch(() => {}),
        );
      }
    }

    await Promise.all(loads);
    if (this.disposed || this.loadGeneration !== gen || !this.loadedTiles.has(tile.key)) return;

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;

    // Zero-recompile live texture swap into the TSL TextureNode!
    tile.swissMapNode.value = tex;
    tile.texture = tex;
  }

  private disposeTile(tile: LoadedTerrainTile): void {
    this.group.remove(tile.mesh);
    safeDispose(tile.mesh.geometry);
    if (tile.texture) safeDispose(tile.texture);
    safeDispose(tile.mesh.material as THREE.Material);
  }
}

function loadCorsImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image ${url}`));
    img.src = url;
  });
}
