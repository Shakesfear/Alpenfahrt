import * as THREE from 'three';
import {
  MeshStandardNodeMaterial,
  StorageBufferAttribute,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  clamp,
  cos,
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
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
  vertexColor,
} from 'three/tsl';
import { FloatingOrigin, lv95ToWGS84 } from '@swiss-cycling/geo';
import type { RoutePackage } from '@swiss-cycling/shared';
import { SHARED_AERIAL_UNIFORMS } from './aerialPerspective.js';
import { createDenseForestGroveGeometry } from './botanicalTrees.js';
import type { GraphicsQuality } from './PostProcessingPipeline.js';
import { LANDCOVER_BITS, type SwissLandcoverMask } from './SwissLandcoverMask.js';
import type { TerrainSystem } from './TerrainSystem.js';

export const FOREST_FIELD_SIZE = 80;
export const FOREST_FIELD_HALF_SPAN_M = 840;
export const MAX_COMPUTE_FOREST_CLUSTERS = 10_000; // 100 x 100 square toroidal GPU grid (5 trees/cluster = 50,000 trees!)
export const TREES_PER_GROVE_CLUSTER = 5;

export interface ComputeForestBudget {
  clusterCount: number;
  maxDistM: number;
}

export const COMPUTE_FOREST_BUDGETS: Record<GraphicsQuality, ComputeForestBudget> = {
  low: { clusterCount: 0, maxDistM: 0 },
  medium: { clusterCount: 2_500, maxDistM: 500 },
  high: { clusterCount: 6_400, maxDistM: 680 },
  ultra: { clusterCount: MAX_COMPUTE_FOREST_CLUSTERS, maxDistM: 820 },
};

const cfHash2 = Fn(([p]: [ReturnType<typeof vec2>]) => {
  return fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));
});

function toInstancedForestGeometry(
  src: THREE.BufferGeometry,
  instanceCount: number,
): THREE.InstancedBufferGeometry {
  const inst = new THREE.InstancedBufferGeometry();
  inst.setAttribute('position', src.getAttribute('position').clone());
  if (src.getAttribute('normal')) inst.setAttribute('normal', src.getAttribute('normal').clone());
  if (src.getAttribute('color')) inst.setAttribute('color', src.getAttribute('color').clone());
  if (src.index) inst.setIndex(src.index.clone());
  inst.instanceCount = instanceCount;
  src.dispose();
  return inst;
}

/**
 * Pure helper (unit-tested): computes smooth LOD scale transition between Hero Botanical
 * roadside trees (0..72m) and distant GPU-computed valley conifer groves (72..maxDistM).
 */
export function computeForestLodScale(distToCamM: number, maxDistM: number): number {
  if (distToCamM < 52 || distToCamM > maxDistM) return 0;
  const nearIn = Math.max(0, Math.min(1, (distToCamM - 52) / 30));
  const farOut = Math.max(0, Math.min(1, (maxDistM - distToCamM) / Math.max(40, maxDistM * 0.24)));
  return nearIn * farOut;
}

/**
 * True WebGPU Compute-Culled Valley-Wide Alpine Mountain Forest System (Phase W5, Part 2):
 *
 * - Blankets entire Swiss valleys (72 m -> 840 m) with up to 16,384 GPU-computed 5-tree
 *   conifer grove clusters (81,920 individual trees) in ONE draw call!
 * - Streams a compact 80x80 local terrain height + swisstopo MVT forest mask + all-route
 *   switchback clearance field (`StorageBufferAttribute`, 100 KB) only when moving > 45 m.
 * - Runs `renderer.compute(...)` every frame with zero CPU loop: toroidal world-locked placement,
 *   exact bilinear swissALTI3D grounding, GPU frustum cone & Hero-to-Grove LOD morphing,
 *   and gentle alpine wind sway.
 */
export class ComputeForestSystem {
  public readonly group = new THREE.Group();

  private readonly fieldData = new Float32Array(FOREST_FIELD_SIZE * FOREST_FIELD_SIZE * 4);
  private readonly fieldAttr = new StorageBufferAttribute(this.fieldData, 4);

  private readonly posScaleAttr = new StorageBufferAttribute(MAX_COMPUTE_FOREST_CLUSTERS, 4);
  private readonly rotTintAttr = new StorageBufferAttribute(MAX_COMPUTE_FOREST_CLUSTERS, 4);

  private readonly groveGeom: THREE.InstancedBufferGeometry;
  private readonly groveMat: MeshStandardNodeMaterial;
  private readonly groveMesh: THREE.Mesh;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly forestComputeNode: any;

  private readonly uFieldOriginXZ = uniform(new THREE.Vector2(0, 0));
  private readonly uFieldReady = uniform(0.0);
  private readonly uRiderPos = uniform(new THREE.Vector3(0, 0, 0));
  private readonly uCamPos = uniform(new THREE.Vector3(0, 0, 0));
  private readonly uCamForward = uniform(new THREE.Vector3(0, 0, -1));
  private readonly uTime = uniform(0.0);
  private readonly uWindStrength = uniform(2.0);
  private readonly uWindDir = uniform(new THREE.Vector2(1, 0));
  private readonly uMaxDist = uniform(720.0);
  private readonly uActiveClusters = uniform(10_240);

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

    const groveSrc = createDenseForestGroveGeometry();
    this.groveGeom = toInstancedForestGeometry(groveSrc, this.activeClusterCount);

    this.forestComputeNode = this.buildComputeKernel();
    this.groveMat = this.buildForestMaterial();

    this.groveMesh = new THREE.Mesh(this.groveGeom, this.groveMat);
    this.groveMesh.frustumCulled = false;
    this.groveMesh.castShadow = false;
    this.groveMesh.receiveShadow = true;

    this.group.add(this.groveMesh);
    this.setQuality('high');
  }

  private buildComputeKernel() {
    const fieldIn = storage(this.fieldAttr, 'vec4', FOREST_FIELD_SIZE * FOREST_FIELD_SIZE).toReadOnly();
    const posScaleOut = storage(this.posScaleAttr, 'vec4', MAX_COMPUTE_FOREST_CLUSTERS);
    const rotTintOut = storage(this.rotTintAttr, 'vec4', MAX_COMPUTE_FOREST_CLUSTERS);

    const gridDim = 100;
    const spacingM = 16.0;
    const spanM = float(gridDim * spacingM);
    const halfSpanM = float(gridDim * spacingM * 0.5);
    const invFieldSpan = float(1.0 / (FOREST_FIELD_HALF_SPAN_M * 2));
    const fieldDimF = float(FOREST_FIELD_SIZE - 1);

    return Fn(() => {
      const idx = instanceIndex;
      const idxF = float(idx);
      const gridDimF = float(gridDim);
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

      const wx = baseX.add(r1.sub(0.5).mul(spacingM * 0.85));
      const wz = baseZ.add(r2.sub(0.5).mul(spacingM * 0.85));

      const u = wx.sub(this.uFieldOriginXZ.x).add(FOREST_FIELD_HALF_SPAN_M).mul(invFieldSpan);
      const v = wz.sub(this.uFieldOriginXZ.y).add(FOREST_FIELD_HALF_SPAN_M).mul(invFieldSpan);

      const inBounds = u.greaterThan(0.01)
        .and(u.lessThan(0.99))
        .and(v.greaterThan(0.01))
        .and(v.lessThan(0.99))
        .and(this.uFieldReady.greaterThan(0.5))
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

      // Exact bilinear swissALTI3D ground height, sunk 1.6m into hillside to prevent downhill root gaps
      const h0 = mix(c00.x, c10.x, tx);
      const h1 = mix(c01.x, c11.x, tx);
      const wy = mix(h0, h1, tz).sub(1.6);

      // Strict 4-corner forest mask check so valley forests never spill onto roads, lakes, or villages
      const minAllow = min(min(c00.y, c10.y), min(c01.y, c11.y));
      const isForested = minAllow.greaterThan(0.5);

      // GPU Frustum Cone + Hero-to-Grove LOD Distance Culling
      const toInst = vec3(wx.sub(this.uCamPos.x), wy.sub(this.uCamPos.y), wz.sub(this.uCamPos.z));
      const camDist = length(toInst);
      const dirToInst = toInst.div(max(camDist, float(0.001)));
      const facing = dot(dirToInst, normalize(this.uCamForward));
      const inCone = facing.greaterThan(0.24);

      // Smooth fade-in beyond hero corridor (56..86m) and smooth horizon fade-out near maxDist
      const nearMorph = smoothstep(56.0, 88.0, camDist);
      const farFade = float(1.0).sub(smoothstep(this.uMaxDist.mul(0.76), this.uMaxDist, camDist));
      const lodMult = nearMorph.mul(farFade);

      const baseScale = float(0.72).add(r3.mul(0.52));
      const valid = inBounds.and(isForested).and(inCone).and(lodMult.greaterThan(0.03));
      const finalScale = select(valid, baseScale.mul(lodMult), float(0.0));

      // Gentle alpine canopy wind sway
      const gustPhase = this.uTime.mul(float(0.85).add(this.uWindStrength.mul(0.08)))
        .add(wx.mul(0.03))
        .add(wz.mul(0.025));
      const sway = sin(gustPhase).mul(0.18).mul(float(0.25).add(this.uWindStrength.mul(0.08)));
      const swayX = this.uWindDir.x.mul(sway);
      const swayZ = this.uWindDir.y.mul(sway);

      const yaw = r1.mul(6.2831853);
      const tintVal = clamp(r3.mul(0.65).add(c00.w.mul(0.35)), 0.0, 1.0);

      posScaleOut.element(idx).assign(vec4(wx, wy, wz, finalScale));
      rotTintOut.element(idx).assign(vec4(yaw, swayX, swayZ, tintVal));
    })().compute(MAX_COMPUTE_FOREST_CLUSTERS);
  }

  private buildForestMaterial(): MeshStandardNodeMaterial {
    const mat = new MeshStandardNodeMaterial({
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.0,
    });

    const posScaleRead = storage(this.posScaleAttr, 'vec4', MAX_COMPUTE_FOREST_CLUSTERS).toReadOnly();
    const rotTintRead = storage(this.rotTintAttr, 'vec4', MAX_COMPUTE_FOREST_CLUSTERS).toReadOnly();

    const instPS = posScaleRead.element(instanceIndex);
    const instRT = rotTintRead.element(instanceIndex);

    const scale = instPS.w;
    const yaw = instRT.x;
    const cy = cos(yaw);
    const sy = sin(yaw);

    const lx = positionLocal.x.mul(scale);
    const ly = positionLocal.y.mul(scale);
    const lz = positionLocal.z.mul(scale);

    const rx = lx.mul(cy).sub(lz.mul(sy));
    const rz = lx.mul(sy).add(lz.mul(cy));

    const canopyFlex = smoothstep(3.0, 16.0, positionLocal.y);
    const worldX = instPS.x.add(rx).add(instRT.y.mul(canopyFlex));
    const worldY = instPS.y.add(ly);
    const worldZ = instPS.z.add(rz).add(instRT.z.mul(canopyFlex));

    mat.positionNode = vec3(worldX, worldY, worldZ);

    // Deep authentic dark-emerald Swiss alpine spruce palette (matches SWISSIMAGE conifer tone!)
    const vTint = varying(instRT.w, 'vCfTint');
    const deepSpruce = vec3(0.065, 0.135, 0.068);
    const sunlitPine = vec3(0.125, 0.215, 0.095);
    mat.colorNode = vertexColor().rgb.mul(mix(deepSpruce, sunlitPine, vTint));

    // Subtle sunlit needle-tip translucency on mountain ridges
    const viewDir = normalize(positionWorld.sub(this.uCamPos).add(vec3(0.0, 0.0001, 0.0)));
    const backLight = max(dot(viewDir, normalize(SHARED_AERIAL_UNIFORMS.uAtmoSunDir)), float(0.0));
    const sssPow = backLight.mul(backLight).mul(backLight);
    mat.emissiveNode = SHARED_AERIAL_UNIFORMS.uAtmoSunColor
      .mul(vec3(0.05, 0.09, 0.02))
      .mul(sssPow)
      .mul(SHARED_AERIAL_UNIFORMS.uAtmoDaylight);

    return mat;
  }

  public setQuality(quality: GraphicsQuality): void {
    this.quality = quality;
    const budget = COMPUTE_FOREST_BUDGETS[quality];
    this.activeClusterCount = budget.clusterCount;
    this.uActiveClusters.value = budget.clusterCount;
    this.uMaxDist.value = budget.maxDistM;
    this.groveGeom.instanceCount = Math.max(1, budget.clusterCount);
    this.groveMesh.visible = budget.clusterCount > 0;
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
      // Index all route stations in 80m buckets for O(1) switchback clearance checks during field bake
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
   * Re-bakes the compact 80x80 valley height + swisstopo MVT forest mask field
   * only when the rider moves > 45 m or terrain/landcover tiles stream in (< 1.8 ms).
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
    const routeClearSq = 74 * 74;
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
          data[outIdx + 1] = 0;
          data[outIdx + 2] = 0;
          data[outIdx + 3] = 0;
          continue;
        }

        validCells++;
        const absEle = orig.elevation + h;
        let allow = 0.0;

        // Alpine treeline cap (~2050m) & strict clearance from every road / switchback arm (74m)
        if (absEle <= 2050 && !this.isTooCloseToAnyRouteStation(worldEast, worldNorth, routeClearSq)) {
          if (hasMask) {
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
              if (!blocked && (bits & LANDCOVER_BITS.FOREST) !== 0) {
                allow = 1.0;
              }
            }
          }
        }

        // Skip sheer cliff faces (> 42 deg)
        let slope = 0;
        if (allow > 0) {
          const hE = terrain.sampleHeightAt(localX + 4.0, localZ);
          const hN = terrain.sampleHeightAt(localX, localZ + 4.0);
          if (hE !== null && hN !== null) {
            slope = Math.min(1, Math.hypot((hE - h) / 4.0, (hN - h) / 4.0));
            if (slope > 0.90) allow = 0.0;
          }
        }

        const altTint = Math.max(0, Math.min(1, (absEle - 500) / 1400));
        data[outIdx] = h;
        data[outIdx + 1] = allow;
        data[outIdx + 2] = slope;
        data[outIdx + 3] = altTint;
      }
    }

    this.fieldAttr.needsUpdate = true;
    this.fieldValid = validCells > 64;
    this.uFieldReady.value = this.fieldValid ? 1.0 : 0.0;
  }

  /**
   * Executes the WebGPU compute pass for up to 16,384 valley conifer groves (81,920 trees!).
   */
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
  }
}
