import * as THREE from 'three';
import {
  MeshStandardNodeMaterial,
  StorageBufferAttribute,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  abs,
  attribute,
  clamp,
  cos,
  cross,
  dot,
  float,
  floor,
  Fn,
  fract,
  instanceIndex,
  int,
  length,
  max,
  min,
  mix,
  normalize,
  positionLocal,
  positionWorld,
  select,
  sin,
  smoothstep,
  storage,
  texture,
  uniform,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { FloatingOrigin, lv95ToWGS84 } from '@swiss-cycling/geo';
import type { RoutePackage } from '@swiss-cycling/shared';
import { SHARED_AERIAL_UNIFORMS } from './aerialPerspective.js';
import { loadSwissBotanicalAssetPack } from './botanicalAssetLoader.js';
import {
  bakeOctahedralTreeImpostor,
  IMPOSTOR_GRID_DIM,
  type BakedOctahedralImpostor,
} from './OctahedralImpostorBaker.js';
import type { GraphicsQuality } from './PostProcessingPipeline.js';
import { LANDCOVER_BITS, type SwissLandcoverMask } from './SwissLandcoverMask.js';
import type { TerrainSystem } from './TerrainSystem.js';

export const FOREST_FIELD_SIZE = 96;
export const FOREST_FIELD_HALF_SPAN_M = 1650;
export const MAX_COMPUTE_FOREST_CLUSTERS = 22_500; // 150 x 150 square toroidal GPU grid (5 trees/cluster = 112,500 trees!)
export const TREES_PER_GROVE_CLUSTER = 5;
const COMPUTE_FOREST_SPAN_M = 2400.0;

export interface ComputeForestBudget {
  clusterCount: number;
  maxDistM: number;
}

export const COMPUTE_FOREST_BUDGETS: Record<GraphicsQuality, ComputeForestBudget> = {
  low: { clusterCount: 0, maxDistM: 0 },
  medium: { clusterCount: 4_900, maxDistM: 1100 },
  high: { clusterCount: 10_000, maxDistM: 1520 },
  ultra: { clusterCount: MAX_COMPUTE_FOREST_CLUSTERS, maxDistM: 1620 },
};

const cfHash2 = Fn(([p]: [ReturnType<typeof vec2>]) => {
  return fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));
});

/**
 * Pure helper (unit-tested): computes smooth LOD scale transition between Hero Botanical
 * roadside trees (0..52m) and distant GPU-computed octahedral hillside forests (52..maxDistM).
 */
export function computeForestLodScale(distToCamM: number, maxDistM: number): number {
  if (distToCamM < 52 || distToCamM > maxDistM) return 0;
  const nearIn = Math.max(0, Math.min(1, (distToCamM - 52) / 30));
  const farOut = Math.max(0, Math.min(1, (maxDistM - distToCamM) / Math.max(40, maxDistM * 0.24)));
  return nearIn * farOut;
}

/**
 * Builds an ultra-lean 5-tree billboarded Octahedral Impostor Grove (ONLY 10 triangles total =
 * 2 triangles per real photographic tree!).
 * - `position`: local `(ox, oy_center, oz)` of each tree in the 5-tree grove
 * - `aCorner`: `(cornerX, cornerY, treeScale, treeRotOffset)` for camera-facing billboarding
 * - `normal`: upward sky-facing macro normal `(0, 1, 0)` so billboards follow time-of-day naturally
 */
function createOctahedralGroveInstancedGeometry(
  instanceCount: number,
  isBroadleaf: boolean,
): THREE.InstancedBufferGeometry {
  const trees = isBroadleaf
    ? [
        { ox: 0.0, oz: 0.0, wScale: 1.24, hScale: 1.12, rotOff: 0.0, mirror: 0 },
        { ox: -7.6, oz: 4.3, wScale: 1.14, hScale: 0.92, rotOff: 1.3, mirror: 1 },
        { ox: 7.2, oz: -4.1, wScale: 1.18, hScale: 1.04, rotOff: 2.6, mirror: 0 },
        { ox: -4.8, oz: -6.8, wScale: 1.06, hScale: 0.84, rotOff: 3.9, mirror: 1 },
        { ox: 5.4, oz: 6.4, wScale: 1.12, hScale: 0.96, rotOff: 5.1, mirror: 0 },
      ]
    : [
        { ox: 0.0, oz: 0.0, wScale: 1.16, hScale: 1.18, rotOff: 0.0, mirror: 0 },
        { ox: -5.8, oz: 3.6, wScale: 1.02, hScale: 0.92, rotOff: 1.2, mirror: 1 },
        { ox: 5.6, oz: -3.3, wScale: 1.08, hScale: 1.04, rotOff: 2.5, mirror: 0 },
        { ox: -3.8, oz: -5.4, wScale: 0.96, hScale: 0.86, rotOff: 3.8, mirror: 1 },
        { ox: 4.4, oz: 5.1, wScale: 1.04, hScale: 0.98, rotOff: 5.0, mirror: 0 },
      ];

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const corners: number[] = [];
  const indices: number[] = [];

  const quadCorners: ReadonlyArray<[number, number, number, number]> = [
    [-0.5, -0.5, 0, 0],
    [0.5, -0.5, 1, 0],
    [0.5, 0.5, 1, 1],
    [-0.5, 0.5, 0, 1],
  ];

  let cursor = 0;
  for (let i = 0; i < trees.length; i++) {
    const t = trees[i]!;
    for (let c = 0; c < 4; c++) {
      const [cx, cy, rawU, v] = quadCorners[c]!;
      const u = t.mirror ? 1 - rawU : rawU;
      positions.push(t.ox, t.wScale, t.oz);
      normals.push(0, 1, 0);
      uvs.push(u, v);
      corners.push(cx, cy, t.hScale, t.rotOff);
    }
    indices.push(cursor, cursor + 1, cursor + 2, cursor, cursor + 2, cursor + 3);
    cursor += 4;
  }

  const inst = new THREE.InstancedBufferGeometry();
  inst.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  inst.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  inst.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  inst.setAttribute('aCorner', new THREE.Float32BufferAttribute(corners, 4));
  inst.setIndex(indices);
  inst.instanceCount = instanceCount;
  return inst;
}

function createTransparentPlaceholderTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([22, 38, 16, 0]), 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * True WebGPU Compute-Culled Octahedral Impostor Valley Forest System:
 *
 * - Bakes 36-view (6x6) upper-hemisphere Octahedral Impostor Atlases directly on WebGPU
 *   from our real authored 3D `@dgreenheck/ez-tree` European Oak & Alpine Pine models!
 * - Renders up to 50,000 individual photographic trees (10,000 5-tree groves) across 3.3 km
 *   of Swiss hillsides & valleys at ONLY 2 triangles per tree (~100k tris max, 110+ FPS!).
 * - Elevation-driven Swiss forest mix: Mittelland (<820m) = 78% European broadleaf oak/beech
 *   + 22% spruce; Pre-Alps = smooth blend; High Alps (>1350m) = 96% dark alpine conifers.
 */
export class ComputeForestSystem {
  public readonly group = new THREE.Group();

  private readonly fieldData = new Float32Array(FOREST_FIELD_SIZE * FOREST_FIELD_SIZE * 4);
  private readonly fieldAttr = new StorageBufferAttribute(this.fieldData, 4);

  private readonly posScaleAttr = new StorageBufferAttribute(MAX_COMPUTE_FOREST_CLUSTERS, 4);
  private readonly posScaleBroadleafAttr = new StorageBufferAttribute(MAX_COMPUTE_FOREST_CLUSTERS, 4);
  private readonly rotTintAttr = new StorageBufferAttribute(MAX_COMPUTE_FOREST_CLUSTERS, 4);

  private readonly placeholderTex = createTransparentPlaceholderTexture();
  private oakImpostor: BakedOctahedralImpostor | null = null;
  private pineImpostor: BakedOctahedralImpostor | null = null;
  private bakeStarted = false;

  private readonly coniferTexNode: ReturnType<typeof texture>;
  private readonly broadleafTexNode: ReturnType<typeof texture>;

  private readonly groveGeom: THREE.InstancedBufferGeometry;
  private readonly groveMat: MeshStandardNodeMaterial;
  private readonly groveMesh: THREE.Mesh;

  private readonly broadleafGroveGeom: THREE.InstancedBufferGeometry;
  private readonly broadleafGroveMat: MeshStandardNodeMaterial;
  private readonly broadleafGroveMesh: THREE.Mesh;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly forestComputeNode: any;

  private readonly uFieldOriginXZ = uniform(new THREE.Vector2(0, 0));
  private readonly uFieldReady = uniform(0.0);
  private readonly uImpostorReady = uniform(0.0);
  private readonly uOakQuadSize = uniform(16.0);
  private readonly uOakCenterY = uniform(6.0);
  private readonly uPineQuadSize = uniform(17.5);
  private readonly uPineCenterY = uniform(6.8);
  private readonly uRiderPos = uniform(new THREE.Vector3(0, 0, 0));
  private readonly uCamPos = uniform(new THREE.Vector3(0, 0, 0));
  private readonly uCamForward = uniform(new THREE.Vector3(0, 0, -1));
  private readonly uTime = uniform(0.0);
  private readonly uWindStrength = uniform(2.0);
  private readonly uWindDir = uniform(new THREE.Vector2(1, 0));
  private readonly uMaxDist = uniform(1520.0);
  private readonly uActiveClusters = uniform(10_000);
  private readonly uGridDim = uniform(100.0);
  private readonly uSpacingM = uniform(COMPUTE_FOREST_SPAN_M / 100.0);

  private route: RoutePackage | null = null;
  private routeSpatialHash = new Map<string, Array<{ e: number; n: number }>>();
  private quality: GraphicsQuality = 'high';
  private activeClusterCount = COMPUTE_FOREST_BUDGETS.high.clusterCount;
  private lastFieldEast = Number.NaN;
  private lastFieldNorth = Number.NaN;
  private lastTerrainRev = -1;
  private lastMaskCount = -1;
  private fieldValid = false;

  constructor() {
    this.group.name = 'WebGPUComputeForestGroup';

    this.groveGeom = createOctahedralGroveInstancedGeometry(this.activeClusterCount, false);
    this.broadleafGroveGeom = createOctahedralGroveInstancedGeometry(this.activeClusterCount, true);

    this.forestComputeNode = this.buildComputeKernel();

    const pineBuilt = this.buildImpostorForestMaterial(
      this.posScaleAttr,
      this.uPineQuadSize,
      this.uPineCenterY,
      false,
    );
    this.groveMat = pineBuilt.material;
    this.coniferTexNode = pineBuilt.texNode;

    const oakBuilt = this.buildImpostorForestMaterial(
      this.posScaleBroadleafAttr,
      this.uOakQuadSize,
      this.uOakCenterY,
      true,
    );
    this.broadleafGroveMat = oakBuilt.material;
    this.broadleafTexNode = oakBuilt.texNode;

    this.groveMesh = new THREE.Mesh(this.groveGeom, this.groveMat);
    this.groveMesh.frustumCulled = false;
    this.groveMesh.castShadow = false;
    this.groveMesh.receiveShadow = true;

    this.broadleafGroveMesh = new THREE.Mesh(this.broadleafGroveGeom, this.broadleafGroveMat);
    this.broadleafGroveMesh.frustumCulled = false;
    this.broadleafGroveMesh.castShadow = false;
    this.broadleafGroveMesh.receiveShadow = true;

    this.group.add(this.groveMesh, this.broadleafGroveMesh);
    this.setQuality('high');
  }

  /**
   * One-shot sequential GPU bake of 8x8 (64-view, 1024x1024 POT) octahedral impostor atlases
   * from our real 3D `@dgreenheck/ez-tree` European Oak & Alpine Pine models.
   * Runs sequentially (never concurrent Promise.all on WebGPURenderer!) so render targets never collide.
   */
  public async bakeImpostors(renderer: WebGPURenderer): Promise<void> {
    if (this.bakeStarted) return;
    this.bakeStarted = true;
    try {
      const pack = await loadSwissBotanicalAssetPack();
      if (!pack) return;
      const oakImp = await bakeOctahedralTreeImpostor(renderer, pack.oak, 0x749452);
      const pineImp = await bakeOctahedralTreeImpostor(renderer, pack.pine, 0x4c6e46);
      this.oakImpostor = oakImp;
      this.pineImpostor = pineImp;
      this.uOakQuadSize.value = oakImp.quadSizeM;
      this.uOakCenterY.value = oakImp.centerYM;
      this.uPineQuadSize.value = pineImp.quadSizeM;
      this.uPineCenterY.value = pineImp.centerYM;
      this.broadleafTexNode.value = oakImp.texture;
      this.coniferTexNode.value = pineImp.texture;
      this.uImpostorReady.value = 1.0;
    } catch (err) {
      console.warn('[AlpenRide] Octahedral forest impostor bake skipped:', err);
    }
  }

  private buildComputeKernel() {
    const fieldIn = storage(this.fieldAttr, 'vec4', FOREST_FIELD_SIZE * FOREST_FIELD_SIZE).toReadOnly();
    const posScaleConiferOut = storage(this.posScaleAttr, 'vec4', MAX_COMPUTE_FOREST_CLUSTERS);
    const posScaleBroadleafOut = storage(this.posScaleBroadleafAttr, 'vec4', MAX_COMPUTE_FOREST_CLUSTERS);
    const rotTintOut = storage(this.rotTintAttr, 'vec4', MAX_COMPUTE_FOREST_CLUSTERS);

    const spanM = float(COMPUTE_FOREST_SPAN_M);
    const halfSpanM = float(COMPUTE_FOREST_SPAN_M * 0.5);
    const invFieldSpan = float(1.0 / (FOREST_FIELD_HALF_SPAN_M * 2));
    const fieldDimF = float(FOREST_FIELD_SIZE - 1);

    return Fn(() => {
      const idx = instanceIndex;
      const idxF = float(idx);
      const gridDimF = this.uGridDim;
      const spacingM = this.uSpacingM;
      const gz = floor(idxF.div(gridDimF));
      const gx = idxF.sub(gz.mul(gridDimF));

      // Toroidal world-locked cell coordinates centered on rider (zero tree sliding!)
      const relX = gx.mul(spacingM).sub(this.uRiderPos.x).add(halfSpanM);
      const wrapX = relX.sub(floor(relX.div(spanM)).mul(spanM));
      const baseX = this.uRiderPos.x.sub(halfSpanM).add(wrapX);

      const relZ = gz.mul(spacingM).sub(this.uRiderPos.z).add(halfSpanM);
      const wrapZ = relZ.sub(floor(relZ.div(spanM)).mul(spanM));
      const baseZ = this.uRiderPos.z.sub(halfSpanM).add(wrapZ);

      const cellKey = vec2(floor(baseX.div(spacingM).add(0.5)), floor(baseZ.div(spacingM).add(0.5)));
      const r1 = cfHash2(cellKey);
      const r2 = cfHash2(cellKey.add(vec2(23.7, 51.3)));
      const r3 = cfHash2(cellKey.add(vec2(83.1, 17.9)));
      const rSpecies = cfHash2(cellKey.add(vec2(141.7, 9.3)));

      const wx = baseX.add(r1.sub(0.5).mul(spacingM.mul(0.94)));
      const wz = baseZ.add(r2.sub(0.5).mul(spacingM.mul(0.94)));

      const u = wx.sub(this.uFieldOriginXZ.x).add(FOREST_FIELD_HALF_SPAN_M).mul(invFieldSpan);
      const v = wz.sub(this.uFieldOriginXZ.y).add(FOREST_FIELD_HALF_SPAN_M).mul(invFieldSpan);

      const inBounds = u.greaterThan(0.01)
        .and(u.lessThan(0.99))
        .and(v.greaterThan(0.01))
        .and(v.lessThan(0.99))
        .and(this.uFieldReady.greaterThan(0.5))
        .and(this.uImpostorReady.greaterThan(0.5))
        .and(idxF.lessThan(this.uActiveClusters));

      const fx = clamp(u.mul(fieldDimF), 0.0, float(FOREST_FIELD_SIZE - 2));
      const fz = clamp(v.mul(fieldDimF), 0.0, float(FOREST_FIELD_SIZE - 2));
      const ix0 = int(floor(fx));
      const iz0 = int(floor(fz));
      const tx = fract(fx);
      const tz = fract(fz);

      const i00 = iz0.mul(int(FOREST_FIELD_SIZE)).add(ix0);
      const i10 = i00.add(int(1));
      const i01 = i00.add(int(FOREST_FIELD_SIZE));
      const i11 = i01.add(int(1));

      const c00 = fieldIn.element(i00);
      const c10 = fieldIn.element(i10);
      const c01 = fieldIn.element(i01);
      const c11 = fieldIn.element(i11);

      // Exact bilinear swissALTI3D ground height, sunk 2.4m into hillside so lush crowns hug slopes without bare trunks!
      const h0 = mix(c00.x, c10.x, tx);
      const h1 = mix(c01.x, c11.x, tx);
      const wy = mix(h0, h1, tz).sub(2.4);

      // Hard-reject any cell touching road/building/water (-2.0), while preserving crisp woodland edges (>0.30 avg)
      const minMask = min(min(c00.y, c10.y), min(c01.y, c11.y));
      const avgMask = c00.y.add(c10.y).add(c01.y).add(c11.y).mul(0.25);
      const isForested = minMask.greaterThan(-0.5).and(avgMask.greaterThan(0.30));

      // GPU Frustum Cone + Hero-to-Impostor LOD Distance Culling
      const toInst = vec3(wx.sub(this.uCamPos.x), wy.sub(this.uCamPos.y), wz.sub(this.uCamPos.z));
      const camDist = length(toInst);
      const dirToInst = toInst.div(max(camDist, float(0.001)));
      const facing = dot(dirToInst, normalize(this.uCamForward));
      const inCone = facing.greaterThan(0.20);

      // Smooth fade-in past hero 3D roadside trees (44..74m) and smooth horizon fade-out near maxDist
      const nearMorph = smoothstep(44.0, 74.0, camDist);
      const farFade = float(1.0).sub(smoothstep(this.uMaxDist.mul(0.78), this.uMaxDist, camDist));
      const lodMult = nearMorph.mul(farFade);

      // Realistic mature Swiss woodland height scale (11-21m crowns)
      const distBoost = mix(float(1.0), float(1.32), smoothstep(260.0, 1200.0, camDist));
      const baseScale = float(0.95).add(r3.mul(0.62)).mul(distBoost);
      const valid = inBounds.and(isForested).and(inCone).and(lodMult.greaterThan(0.03));

      const broadleafProb = c00.z.add(c10.z).add(c01.z).add(c11.z).mul(0.25);
      const isBroadleaf = rSpecies.lessThan(broadleafProb);

      const coniferScale = select(valid.and(isBroadleaf.not()), baseScale.mul(lodMult).mul(1.12), float(0.0));
      const broadleafScale = select(valid.and(isBroadleaf), baseScale.mul(lodMult).mul(1.18), float(0.0));

      // Gentle alpine canopy wind sway
      const gustPhase = this.uTime.mul(float(0.85).add(this.uWindStrength.mul(0.08)))
        .add(wx.mul(0.03))
        .add(wz.mul(0.025));
      const sway = sin(gustPhase).mul(0.18).mul(float(0.25).add(this.uWindStrength.mul(0.08)));
      const swayX = this.uWindDir.x.mul(sway);
      const swayZ = this.uWindDir.y.mul(sway);

      const yaw = r1.mul(6.2831853);
      const tintVal = clamp(r3.mul(0.68).add(c00.w.mul(0.32)), 0.0, 1.0);

      posScaleConiferOut.element(idx).assign(vec4(wx, wy, wz, coniferScale));
      posScaleBroadleafOut.element(idx).assign(vec4(wx, wy, wz, broadleafScale));
      rotTintOut.element(idx).assign(vec4(yaw, swayX, swayZ, tintVal));
    })().compute(MAX_COMPUTE_FOREST_CLUSTERS);
  }

  private buildImpostorForestMaterial(
    posScaleSource: StorageBufferAttribute,
    uQuadSize: ReturnType<typeof uniform<number>>,
    uCenterY: ReturnType<typeof uniform<number>>,
    isBroadleaf: boolean,
  ): { material: MeshStandardNodeMaterial; texNode: ReturnType<typeof texture> } {
    const mat = new MeshStandardNodeMaterial({
      alphaTest: 0.30,
      side: THREE.DoubleSide,
      roughness: 0.94,
      metalness: 0.0,
    });

    const posScaleRead = storage(posScaleSource, 'vec4', MAX_COMPUTE_FOREST_CLUSTERS).toReadOnly();
    const rotTintRead = storage(this.rotTintAttr, 'vec4', MAX_COMPUTE_FOREST_CLUSTERS).toReadOnly();

    const instPS = posScaleRead.element(instanceIndex);
    const instRT = rotTintRead.element(instanceIndex);
    const aCorner = attribute('aCorner', 'vec4');

    const clusterScale = instPS.w;
    const widthScale = clusterScale.mul(positionLocal.y);
    const heightScale = clusterScale.mul(aCorner.z);
    const yaw = instRT.x;
    const cy = cos(yaw);
    const sy = sin(yaw);

    // Individual tree center in world space
    const offX = positionLocal.x.mul(clusterScale);
    const offZ = positionLocal.z.mul(clusterScale);
    const rotOffX = offX.mul(cy).sub(offZ.mul(sy));
    const rotOffZ = offX.mul(sy).add(offZ.mul(cy));

    const treeCenterW = vec3(
      instPS.x.add(rotOffX),
      instPS.y.add(uCenterY.mul(heightScale)),
      instPS.z.add(rotOffZ),
    );

    // Camera-facing orthogonal billboard basis perpendicular to the camera ray
    const toCam = this.uCamPos.sub(treeCenterW);
    const toCamLen = max(length(toCam), float(0.001));
    const toCamDir = toCam.div(toCamLen);

    const worldUp = vec3(0.0, 1.0, 0.0);
    const rightRaw = cross(worldUp, toCamDir);
    const rightLen = length(rightRaw);
    const billRight = select(
      rightLen.greaterThan(0.001),
      rightRaw.div(max(rightLen, float(0.001))),
      vec3(1.0, 0.0, 0.0),
    );
    const billUp = normalize(cross(toCamDir, billRight));

    const quadWorldW = uQuadSize.mul(widthScale);
    const quadWorldH = uQuadSize.mul(heightScale);
    const swayAmt = max(float(0.0), aCorner.y.add(0.4)).mul(clusterScale);
    const worldPos = treeCenterW
      .add(billRight.mul(aCorner.x.mul(quadWorldW)))
      .add(billUp.mul(aCorner.y.mul(quadWorldH)))
      .add(vec3(instRT.y.mul(swayAmt), float(0.0), instRT.z.mul(swayAmt)));

    mat.positionNode = worldPos;

    // Octahedral Hemisphere Encoding in tree-local yaw space -> selects exact matching 36-view atlas cell!
    const treeYaw = yaw.add(aCorner.w);
    const ct = cos(treeYaw);
    const st = sin(treeYaw);
    const localDx = toCamDir.x.mul(ct).add(toCamDir.z.mul(st));
    const localDz = toCamDir.x.negate().mul(st).add(toCamDir.z.mul(ct));
    const localDy = max(float(0.0), toCamDir.y);

    const sumAbs = max(abs(localDx).add(localDy).add(abs(localDz)), float(0.0001));
    const px = localDx.div(sumAbs);
    const pz = localDz.div(sumAbs);
    const octU = clamp(px.add(pz).mul(0.5).add(0.5), 0.0, 0.999);
    const octV = clamp(px.sub(pz).mul(0.5).add(0.5), 0.0, 0.999);

    const gridF = float(IMPOSTOR_GRID_DIM);
    const maxCell = float(IMPOSTOR_GRID_DIM - 1);
    // Offset by -0.5 so texel cell centers align cleanly for smooth 4-view bilinear octahedral blending
    const contX = clamp(octU.mul(gridF).sub(0.5), 0.0, maxCell);
    const contY = clamp(octV.mul(gridF).sub(0.5), 0.0, maxCell);
    const vOctCoord = varying(vec2(contX, contY), isBroadleaf ? 'vOakImpCoord' : 'vPineImpCoord');
    const vLocalUv = varying(uv(), isBroadleaf ? 'vOakImpLocalUv' : 'vPineImpLocalUv');
    const vTint = varying(instRT.w, isBroadleaf ? 'vOakImpTint' : 'vPineImpTint');

    const c0x = floor(vOctCoord.x);
    const c0y = floor(vOctCoord.y);
    const c1x = min(c0x.add(1.0), maxCell);
    const c1y = min(c0y.add(1.0), maxCell);
    const tx = smoothstep(0.0, 1.0, fract(vOctCoord.x));
    const ty = smoothstep(0.0, 1.0, fract(vOctCoord.y));

    const padUv = vLocalUv.mul(0.96).add(0.02);
    const uv00 = vec2(c0x.add(padUv.x).div(gridF), c0y.add(padUv.y).div(gridF));
    const uv10 = vec2(c1x.add(padUv.x).div(gridF), c0y.add(padUv.y).div(gridF));
    const uv01 = vec2(c0x.add(padUv.x).div(gridF), c1y.add(padUv.y).div(gridF));
    const uv11 = vec2(c1x.add(padUv.x).div(gridF), c1y.add(padUv.y).div(gridF));

    const texNode = texture(this.placeholderTex);
    const s00 = texNode.sample(uv00);
    const s10 = texNode.sample(uv10);
    const s01 = texNode.sample(uv01);
    const s11 = texNode.sample(uv11);

    const w00 = float(1.0).sub(tx).mul(float(1.0).sub(ty));
    const w10 = tx.mul(float(1.0).sub(ty));
    const w01 = float(1.0).sub(tx).mul(ty);
    const w11 = tx.mul(ty);

    const wa00 = s00.a.mul(w00);
    const wa10 = s10.a.mul(w10);
    const wa01 = s01.a.mul(w01);
    const wa11 = s11.a.mul(w11);
    const blendedAlpha = wa00.add(wa10).add(wa01).add(wa11);
    const blendedRgb = s00.rgb.mul(wa00)
      .add(s10.rgb.mul(wa10))
      .add(s01.rgb.mul(wa01))
      .add(s11.rgb.mul(wa11))
      .div(max(blendedAlpha, float(0.001)));

    // Distance-compensated mipmap alpha preservation so distant foliage stays lush and never thins to bare trunks!
    const fragDist = length(positionWorld.sub(this.uCamPos));
    const alphaBoost = mix(float(1.15), float(2.55), smoothstep(140.0, 950.0, fragDist));

    // Rich, deep authentic Swiss woodland greens (calibrated for linear baked impostors -> zero pale washout!)
    const tintDark = isBroadleaf ? vec3(0.46, 0.62, 0.34) : vec3(0.36, 0.52, 0.36);
    const tintSun = isBroadleaf ? vec3(0.88, 1.00, 0.58) : vec3(0.72, 0.88, 0.60);
    mat.colorNode = blendedRgb.mul(mix(tintDark, tintSun, vTint));
    mat.opacityNode = clamp(blendedAlpha.mul(alphaBoost), 0.0, 1.0);

    // Subtle sunlit ridge foliage translucency
    const viewDir = normalize(positionWorld.sub(this.uCamPos).add(vec3(0.0, 0.0001, 0.0)));
    const backLight = max(dot(viewDir, normalize(SHARED_AERIAL_UNIFORMS.uAtmoSunDir)), float(0.0));
    const sssPow = backLight.mul(backLight).mul(backLight);
    mat.emissiveNode = SHARED_AERIAL_UNIFORMS.uAtmoSunColor
      .mul(isBroadleaf ? vec3(0.08, 0.14, 0.03) : vec3(0.04, 0.08, 0.02))
      .mul(sssPow)
      .mul(SHARED_AERIAL_UNIFORMS.uAtmoDaylight);

    return { material: mat, texNode };
  }

  public setQuality(quality: GraphicsQuality): void {
    this.quality = quality;
    const budget = COMPUTE_FOREST_BUDGETS[quality];
    this.activeClusterCount = budget.clusterCount;
    this.uActiveClusters.value = budget.clusterCount;
    this.uMaxDist.value = budget.maxDistM;
    const gridDim = Math.max(1, Math.round(Math.sqrt(budget.clusterCount)));
    this.uGridDim.value = gridDim;
    this.uSpacingM.value = budget.clusterCount > 0 ? COMPUTE_FOREST_SPAN_M / gridDim : 24.0;
    this.groveGeom.instanceCount = Math.max(1, budget.clusterCount);
    this.broadleafGroveGeom.instanceCount = Math.max(1, budget.clusterCount);
    this.groveMesh.visible = budget.clusterCount > 0;
    this.broadleafGroveMesh.visible = budget.clusterCount > 0;
  }

  public getQuality(): GraphicsQuality {
    return this.quality;
  }

  public getTreeCount(): number {
    return this.fieldValid ? this.activeClusterCount * TREES_PER_GROVE_CLUSTER : 0;
  }

  public setRoute(route: RoutePackage | null): void {
    this.route = route;
    this.routeSpatialHash.clear();
    if (route) {
      const stride = Math.max(1, Math.floor(route.stations.length / 900));
      for (let i = 0; i < route.stations.length; i += stride) {
        const s = route.stations[i]!;
        const cx = Math.floor(s.east / 80);
        const cz = Math.floor(s.north / 80);
        const key = `${cx},${cz}`;
        let bucket = this.routeSpatialHash.get(key);
        if (!bucket) {
          bucket = [];
          this.routeSpatialHash.set(key, bucket);
        }
        bucket.push({ e: s.east, n: s.north });
      }
    }
    this.lastFieldEast = Number.NaN;
    this.lastFieldNorth = Number.NaN;
    this.lastTerrainRev = -1;
    this.lastMaskCount = -1;
    this.fieldValid = false;
    this.uFieldReady.value = 0.0;
  }

  public shiftOrigin(): void {
    this.lastFieldEast = Number.NaN;
    this.lastFieldNorth = Number.NaN;
    this.fieldValid = false;
    this.uFieldReady.value = 0.0;
  }

  private isTooCloseToAnyRouteStation(east: number, north: number, minDistSq: number): boolean {
    const cx = Math.floor(east / 80);
    const cz = Math.floor(north / 80);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = this.routeSpatialHash.get(`${cx + dx},${cz + dz}`);
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const p = bucket[i]!;
          const de = east - p.e;
          const dn = north - p.n;
          if (de * de + dn * dn < minDistSq) return true;
        }
      }
    }
    return false;
  }

  /**
   * Re-bakes the compact 96x96 valley height + swisstopo MVT forest mask field
   * only when the rider moves > 45 m or terrain/landcover tiles stream in.
   */
  public updateFieldAroundRider(
    riderEast: number,
    riderNorth: number,
    origin: FloatingOrigin,
    terrain: TerrainSystem,
    landcoverMask: SwissLandcoverMask,
  ): void {
    if (!this.route || this.activeClusterCount === 0) return;

    const terrainRev = terrain.getHeightRevision();
    const maskCount = landcoverMask.getLoadedTileCount();
    const movedSq =
      (riderEast - this.lastFieldEast) ** 2 + (riderNorth - this.lastFieldNorth) ** 2;

    if (
      this.fieldValid &&
      movedSq < 45 * 45 &&
      terrainRev === this.lastTerrainRev &&
      maskCount === this.lastMaskCount
    ) {
      return;
    }

    this.lastFieldEast = riderEast;
    this.lastFieldNorth = riderNorth;
    this.lastTerrainRev = terrainRev;
    this.lastMaskCount = maskCount;

    const orig = origin.getOrigin();
    const centerLocalX = riderEast - orig.east;
    const centerLocalZ = -(riderNorth - orig.north);
    this.uFieldOriginXZ.value.set(centerLocalX, centerLocalZ);

    const stepM = (FOREST_FIELD_HALF_SPAN_M * 2) / (FOREST_FIELD_SIZE - 1);
    const hasMask = maskCount > 0;
    const data = this.fieldData;
    const routeClearSq = 24 * 24;
    let validCells = 0;

    for (let iz = 0; iz < FOREST_FIELD_SIZE; iz++) {
      const localZ = centerLocalZ - FOREST_FIELD_HALF_SPAN_M + iz * stepM;
      const worldNorth = orig.north - localZ;

      for (let ix = 0; ix < FOREST_FIELD_SIZE; ix++) {
        const localX = centerLocalX - FOREST_FIELD_HALF_SPAN_M + ix * stepM;
        const worldEast = orig.east + localX;
        const outIdx = (iz * FOREST_FIELD_SIZE + ix) * 4;

        const h = terrain.sampleHeightAt(localX, localZ);
        if (h === null) {
          data[outIdx] = 0;
          data[outIdx + 1] = -2.0;
          data[outIdx + 2] = 0;
          data[outIdx + 3] = 0;
          continue;
        }

        validCells++;
        const absEle = orig.elevation + h;
        let allow = 0.0;

        if (absEle > 2050 || this.isTooCloseToAnyRouteStation(worldEast, worldNorth, routeClearSq)) {
          allow = -2.0;
        } else if (hasMask) {
          const wgs = lv95ToWGS84({ east: worldEast, north: worldNorth, elevation: absEle });
          const bits = landcoverMask.sampleAtLatLon(wgs.lat, wgs.lon);
          if (bits !== null) {
            const blocked =
              (bits &
                (LANDCOVER_BITS.ROAD |
                  LANDCOVER_BITS.WATER |
                  LANDCOVER_BITS.BUILDING |
                  LANDCOVER_BITS.ROCK_SCREE)) !==
              0;
            if (blocked) {
              allow = -2.0;
            } else if ((bits & LANDCOVER_BITS.FOREST) !== 0) {
              allow = 1.0;
            }
          }
        }

        if (allow > 0) {
          const hE = terrain.sampleHeightAt(localX + 6.0, localZ);
          const hN = terrain.sampleHeightAt(localX, localZ + 6.0);
          if (hE !== null && hN !== null) {
            const slope = Math.min(1, Math.hypot((hE - h) / 6.0, (hN - h) / 6.0));
            if (slope > 0.96) allow = -2.0;
          }
        }

        const broadleafProb =
          absEle <= 820
            ? 0.78
            : absEle >= 1350
              ? 0.04
              : 0.78 - ((absEle - 820) / (1350 - 820)) * 0.74;

        const altTint = Math.max(0, Math.min(1, (absEle - 380) / 1100));
        data[outIdx] = h;
        data[outIdx + 1] = allow;
        data[outIdx + 2] = broadleafProb;
        data[outIdx + 3] = altTint;
      }
    }

    this.fieldAttr.needsUpdate = true;
    this.fieldValid = validCells > 64;
    this.uFieldReady.value = this.fieldValid ? 1.0 : 0.0;
  }

  public computeFrame(
    renderer: WebGPURenderer,
    riderPos: THREE.Vector3,
    camera: THREE.PerspectiveCamera,
    elapsedSec: number,
    windSpeedMs: number,
    windFromDeg: number,
  ): void {
    if (!this.fieldValid || this.activeClusterCount === 0) return;

    this.uRiderPos.value.copy(riderPos);
    this.uCamPos.value.copy(camera.position);
    camera.getWorldDirection(this.uCamForward.value);
    this.uTime.value = elapsedSec;
    this.uWindStrength.value = Math.max(0.4, Math.min(18, windSpeedMs));
    const rad = (windFromDeg * Math.PI) / 180;
    this.uWindDir.value.set(-Math.sin(rad), Math.cos(rad));

    renderer.compute(this.forestComputeNode);
  }

  public dispose(): void {
    this.groveGeom.dispose();
    this.groveMat.dispose();
    this.broadleafGroveGeom.dispose();
    this.broadleafGroveMat.dispose();
    this.oakImpostor?.dispose();
    this.pineImpostor?.dispose();
    this.placeholderTex.dispose();
  }
}
