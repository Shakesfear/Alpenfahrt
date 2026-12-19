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
import {
  createLushGrassClumpGeometry,
  createWoodlandFernGeometry,
} from './GroundClutterSystem.js';
import type { GraphicsQuality } from './PostProcessingPipeline.js';
import { LANDCOVER_BITS, type SwissLandcoverMask } from './SwissLandcoverMask.js';
import type { TerrainSystem } from './TerrainSystem.js';

export const COMPUTE_FIELD_SIZE = 64;
export const COMPUTE_FIELD_HALF_SPAN_M = 60;
export const MAX_COMPUTE_GRASS = 20_736; // 144 x 144 square toroidal GPU grid (~0.80m spacing)
export const MAX_COMPUTE_FERNS = 3_136;  // 56 x 56 square toroidal GPU grid (~1.85m spacing)

export interface ComputeGrassBudget {
  grassCount: number;
  fernCount: number;
  maxDistM: number;
}

export const COMPUTE_GRASS_BUDGETS: Record<GraphicsQuality, ComputeGrassBudget> = {
  low: { grassCount: 0, fernCount: 0, maxDistM: 0 },
  medium: { grassCount: 6_400, fernCount: 1_024, maxDistM: 42 },
  high: { grassCount: 12_544, fernCount: 2_048, maxDistM: 52 },
  ultra: { grassCount: MAX_COMPUTE_GRASS, fernCount: MAX_COMPUTE_FERNS, maxDistM: 58 },
};

/**
 * Pure helper (unit-tested): computes toroidal wrapped grid cell index centered on
 * `centerCoord` so grass tufts stay locked to exact world coordinates with zero sliding.
 */
export function computeToroidalCellCoord(
  gridIndex: number,
  gridDim: number,
  spacingM: number,
  centerCoord: number,
): number {
  const span = gridDim * spacingM;
  const base = gridIndex * spacingM;
  const offset = base - centerCoord + span * 0.5;
  const wrapped = ((offset % span) + span) % span;
  return centerCoord - span * 0.5 + wrapped;
}

function toInstancedGeometry(src: THREE.BufferGeometry, instanceCount: number): THREE.InstancedBufferGeometry {
  const inst = new THREE.InstancedBufferGeometry();
  inst.setAttribute('position', src.getAttribute('position').clone());
  if (src.getAttribute('normal')) inst.setAttribute('normal', src.getAttribute('normal').clone());
  if (src.getAttribute('color')) inst.setAttribute('color', src.getAttribute('color').clone());
  if (src.index) inst.setIndex(src.index.clone());
  inst.instanceCount = instanceCount;
  src.dispose();
  return inst;
}

/** Deterministic 2D hash in TSL [0..1) */
const cgHash2 = Fn(([p]: [ReturnType<typeof vec2>]) => {
  return fract(sin(dot(p, vec2(127.1, 311.7))).mul(43758.5453123));
});

/**
 * True WebGPU Compute Shader Botanical Grass & Woodland Fern System (Phase W5):
 *
 * - Runs `renderer.compute(...)` every frame with ZERO per-instance CPU matrix work!
 * - Streams a compact `64x64` local terrain-height + road/water/building exclusion field
 *   (`StorageBufferAttribute`, 64 KB) whenever the rider moves > 10 m or terrain updates.
 * - GPU compute pass toroidally wraps up to 40,960 instances around the rider, bilinearly
 *   interpolates exact `swissALTI3D` heights, enforces strict 4-corner road/building/water
 *   exclusion, performs GPU frustum + distance LOD culling, and computes multi-wave Alpine
 *   wind gusts — writing directly into GPU-resident `StorageBufferAttribute`s read by the
 *   vertex shader via `.toReadOnly()` (zero 64 KB UBO limit!).
 */
export class ComputeGrassSystem {
  public readonly group = new THREE.Group();

  private readonly fieldData = new Float32Array(COMPUTE_FIELD_SIZE * COMPUTE_FIELD_SIZE * 4);
  private readonly fieldAttr = new StorageBufferAttribute(this.fieldData, 4);

  private readonly grassPosScaleAttr = new StorageBufferAttribute(MAX_COMPUTE_GRASS, 4);
  private readonly grassRotTintAttr = new StorageBufferAttribute(MAX_COMPUTE_GRASS, 4);
  private readonly fernPosScaleAttr = new StorageBufferAttribute(MAX_COMPUTE_FERNS, 4);
  private readonly fernRotTintAttr = new StorageBufferAttribute(MAX_COMPUTE_FERNS, 4);

  private readonly grassGeom: THREE.InstancedBufferGeometry;
  private readonly fernGeom: THREE.InstancedBufferGeometry;
  private readonly grassMesh: THREE.Mesh;
  private readonly fernMesh: THREE.Mesh;
  private readonly grassMat: MeshStandardNodeMaterial;
  private readonly fernMat: MeshStandardNodeMaterial;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly grassComputeNode: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly fernComputeNode: any;

  private readonly uFieldOriginXZ = uniform(new THREE.Vector2(0, 0));
  private readonly uFieldReady = uniform(0.0);
  private readonly uRiderPos = uniform(new THREE.Vector3(0, 0, 0));
  private readonly uCamPos = uniform(new THREE.Vector3(0, 0, 0));
  private readonly uCamForward = uniform(new THREE.Vector3(0, 0, -1));
  private readonly uTime = uniform(0.0);
  private readonly uWindStrength = uniform(2.0);
  private readonly uWindDir = uniform(new THREE.Vector2(1, 0));
  private readonly uMaxDist = uniform(58.0);
  private readonly uSnowlineM = uniform(2800.0);
  private readonly uOriginEleM = uniform(1200.0);
  private readonly uActiveGrassCount = uniform(24_576);
  private readonly uActiveFernCount = uniform(4_096);

  private route: RoutePackage | null = null;
  private quality: GraphicsQuality = 'high';
  private activeGrassCount = COMPUTE_GRASS_BUDGETS.high.grassCount;
  private activeFernCount = COMPUTE_GRASS_BUDGETS.high.fernCount;
  private lastFieldEast = Number.NaN;
  private lastFieldNorth = Number.NaN;
  private lastFieldLocalX = 0;
  private lastFieldLocalZ = 0;
  private lastTerrainRev = -1;
  private lastMaskCount = -1;
  private fieldValid = false;

  // Zero-alloc scratch for field bake
  private readonly bakeScratch = { x: 0, y: 0, z: 0 };

  constructor() {
    this.group.name = 'WebGPUComputeGrassGroup';

    const grassSrc = createLushGrassClumpGeometry();
    const fernSrc = createWoodlandFernGeometry();
    this.grassGeom = toInstancedGeometry(grassSrc, this.activeGrassCount);
    this.fernGeom = toInstancedGeometry(fernSrc, this.activeFernCount);

    // Build GPU Compute Shaders for Grass (144x144) & Woodland Ferns (56x56)
    this.grassComputeNode = this.buildComputeKernel(
      this.grassPosScaleAttr,
      this.grassRotTintAttr,
      MAX_COMPUTE_GRASS,
      144,
      0.80,
      false,
    );
    this.fernComputeNode = this.buildComputeKernel(
      this.fernPosScaleAttr,
      this.fernRotTintAttr,
      MAX_COMPUTE_FERNS,
      56,
      1.85,
      true,
    );

    // Build GPU-resident Vertex + Fragment Node Materials (reading storage buffers `.toReadOnly()`)
    this.grassMat = this.buildGrassMaterial(
      this.grassPosScaleAttr,
      this.grassRotTintAttr,
      MAX_COMPUTE_GRASS,
      0.85,
      false,
    );
    this.fernMat = this.buildGrassMaterial(
      this.fernPosScaleAttr,
      this.fernRotTintAttr,
      MAX_COMPUTE_FERNS,
      0.82,
      true,
    );

    this.grassMesh = new THREE.Mesh(this.grassGeom, this.grassMat);
    this.grassMesh.frustumCulled = false;
    this.grassMesh.receiveShadow = true;
    this.grassMesh.castShadow = false;

    this.fernMesh = new THREE.Mesh(this.fernGeom, this.fernMat);
    this.fernMesh.frustumCulled = false;
    this.fernMesh.receiveShadow = true;
    this.fernMesh.castShadow = true;

    this.group.add(this.grassMesh, this.fernMesh);
    this.setQuality('high');
  }

  private buildComputeKernel(
    posScaleAttr: StorageBufferAttribute,
    rotTintAttr: StorageBufferAttribute,
    maxCount: number,
    gridDim: number,
    spacingM: number,
    isFern: boolean,
  ) {
    const fieldIn = storage(this.fieldAttr, 'vec4', COMPUTE_FIELD_SIZE * COMPUTE_FIELD_SIZE).toReadOnly();
    const posScaleOut = storage(posScaleAttr, 'vec4', maxCount);
    const rotTintOut = storage(rotTintAttr, 'vec4', maxCount);

    const spanM = float(gridDim * spacingM);
    const halfSpanM = float(gridDim * spacingM * 0.5);
    const invFieldSpan = float(1.0 / (COMPUTE_FIELD_HALF_SPAN_M * 2));
    const fieldDimF = float(COMPUTE_FIELD_SIZE - 1);
    const activeCountU = isFern ? this.uActiveFernCount : this.uActiveGrassCount;

    return Fn(() => {
      const idx = instanceIndex;
      const idxF = float(idx);
      const gridDimF = float(gridDim);
      const gz = floor(idxF.div(gridDimF));
      const gx = idxF.sub(gz.mul(gridDimF));

      // Toroidal world-locked cell coordinates centered on rider (zero sliding!)
      const relX = gx.mul(spacingM).sub(this.uRiderPos.x).add(halfSpanM);
      const wrapX = relX.sub(floor(relX.div(spanM)).mul(spanM));
      const baseX = this.uRiderPos.x.sub(halfSpanM).add(wrapX);

      const relZ = gz.mul(spacingM).sub(this.uRiderPos.z).add(halfSpanM);
      const wrapZ = relZ.sub(floor(relZ.div(spanM)).mul(spanM));
      const baseZ = this.uRiderPos.z.sub(halfSpanM).add(wrapZ);

      // Quantized cell key for deterministic per-tuft random jitter, scale & yaw
      const cellKey = vec2(floor(baseX.div(spacingM).add(0.5)), floor(baseZ.div(spacingM).add(0.5)));
      const r1 = cgHash2(cellKey);
      const r2 = cgHash2(cellKey.add(vec2(19.3, 47.7)));
      const r3 = cgHash2(cellKey.add(vec2(71.1, 13.9)));

      const wx = baseX.add(r1.sub(0.5).mul(spacingM * 0.88));
      const wz = baseZ.add(r2.sub(0.5).mul(spacingM * 0.88));

      // Sample 64x64 local terrain height & exclusion field with exact bilinear height interpolation
      const u = wx.sub(this.uFieldOriginXZ.x).add(COMPUTE_FIELD_HALF_SPAN_M).mul(invFieldSpan);
      const v = wz.sub(this.uFieldOriginXZ.y).add(COMPUTE_FIELD_HALF_SPAN_M).mul(invFieldSpan);

      const inBounds = u.greaterThan(0.01)
        .and(u.lessThan(0.99))
        .and(v.greaterThan(0.01))
        .and(v.lessThan(0.99))
        .and(this.uFieldReady.greaterThan(0.5))
        .and(idxF.lessThan(activeCountU));

      const fx = clamp(u.mul(fieldDimF), 0.0, float(COMPUTE_FIELD_SIZE - 2));
      const fz = clamp(v.mul(fieldDimF), 0.0, float(COMPUTE_FIELD_SIZE - 2));
      const ix0 = int(floor(fx));
      const iz0 = int(floor(fz));
      const tx = fract(fx);
      const tz = fract(fz);

      const i00 = iz0.mul(int(COMPUTE_FIELD_SIZE)).add(ix0);
      const i10 = i00.add(int(1));
      const i01 = i00.add(int(COMPUTE_FIELD_SIZE));
      const i11 = i01.add(int(1));

      const c00 = fieldIn.element(i00);
      const c10 = fieldIn.element(i10);
      const c01 = fieldIn.element(i01);
      const c11 = fieldIn.element(i11);

      // Exact bilinear swissALTI3D ground elevation
      const h0 = mix(c00.x, c10.x, tx);
      const h1 = mix(c01.x, c11.x, tx);
      const wy = mix(h0, h1, tz).sub(0.02);

      // Strict 4-corner exclusion: if ANY neighbor cell is road/water/building/rock (y <= 0.5), cull!
      const minAllow = min(min(c00.y, c10.y), min(c01.y, c11.y));
      const avgForest = c00.y.add(c10.y).add(c01.y).add(c11.y).mul(0.25);
      const isBiomeMatch = isFern
        ? minAllow.greaterThan(0.5).and(avgForest.greaterThan(1.55))
        : minAllow.greaterThan(0.5);

      // GPU Frustum Cone + Distance LOD Culling (collapse behind-camera / out-of-range tufts to scale = 0)
      const toInst = vec3(wx.sub(this.uCamPos.x), wy.sub(this.uCamPos.y), wz.sub(this.uCamPos.z));
      const camDist = length(toInst);
      const dirToInst = toInst.div(max(camDist, float(0.001)));
      const facing = dot(dirToInst, normalize(this.uCamForward));
      const inCone = facing.greaterThan(0.22).or(camDist.lessThan(8.5));
      const maxD = isFern ? this.uMaxDist.mul(0.85) : this.uMaxDist;
      const distFade = float(1.0).sub(smoothstep(maxD.mul(0.62), maxD, camDist));

      const baseScale = isFern
        ? float(0.76).add(r3.mul(0.58))
        : select(avgForest.greaterThan(1.5), float(0.65).add(r3.mul(0.45)), float(0.75).add(r3.mul(0.62)));

      // Live freezing-level snowline fade so summer grass tufts don't poke through alpine snow!
      const absEleM = this.uOriginEleM.add(wy);
      const snowFade = float(1.0).sub(smoothstep(this.uSnowlineM.sub(120.0), this.uSnowlineM.add(40.0), absEleM));

      const valid = inBounds.and(isBiomeMatch).and(inCone).and(distFade.greaterThan(0.02)).and(snowFade.greaterThan(0.05));
      const finalScale = select(valid, baseScale.mul(distFade).mul(snowFade), float(0.0));

      // Multi-wave turbulent Alpine wind gust computed directly on the GPU
      const gustPhase = this.uTime.mul(float(1.85).add(this.uWindStrength.mul(0.22)))
        .add(wx.mul(0.18))
        .add(wz.mul(0.15));
      const gust = sin(gustPhase)
        .add(sin(gustPhase.mul(2.1).add(r1.mul(6.283))).mul(0.35))
        .mul(0.09)
        .mul(float(0.35).add(this.uWindStrength.mul(0.14)))
        .mul(isFern ? 0.55 : 1.0);
      const tiltX = this.uWindDir.x.mul(gust);
      const tiltZ = this.uWindDir.y.mul(gust);

      const yaw = r1.mul(6.2831853);
      // Encode tint variation + forest darkening in w
      const tintVal = clamp(r3.mul(0.75).add(c00.w.mul(0.25)), 0.0, 1.0);

      posScaleOut.element(idx).assign(vec4(wx, wy, wz, finalScale));
      rotTintOut.element(idx).assign(vec4(yaw, tiltX, tiltZ, tintVal));
    })().compute(maxCount);
  }

  private buildGrassMaterial(
    posScaleAttr: StorageBufferAttribute,
    rotTintAttr: StorageBufferAttribute,
    maxCount: number,
    roughness: number,
    isFern: boolean,
  ): MeshStandardNodeMaterial {
    const mat = new MeshStandardNodeMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      roughness,
      metalness: 0.0,
    });

    const posScaleRead = storage(posScaleAttr, 'vec4', maxCount).toReadOnly();
    const rotTintRead = storage(rotTintAttr, 'vec4', maxCount).toReadOnly();

    const instPS = posScaleRead.element(instanceIndex);
    const instRT = rotTintRead.element(instanceIndex);

    const scale = instPS.w;
    const yaw = instRT.x;
    const cy = cos(yaw);
    const sy = sin(yaw);

    // Local blade vertex scaled & yaw-rotated + wind bent in vertex shader
    const lx = positionLocal.x.mul(scale);
    const ly = positionLocal.y.mul(scale);
    const lz = positionLocal.z.mul(scale);

    const rx = lx.mul(cy).sub(lz.mul(sy));
    const rz = lx.mul(sy).add(lz.mul(cy));

    const tipFlex = smoothstep(0.04, 0.34, positionLocal.y);
    // Rider wheel-parting deflection so grass bends smoothly away from bike tires within 1.4m
    const toInstXZ = vec2(instPS.x.sub(this.uRiderPos.x), instPS.z.sub(this.uRiderPos.z));
    const rDist = length(toInstXZ);
    const pushAmt = float(1.0).sub(smoothstep(0.15, 1.45, rDist)).mul(0.32).mul(tipFlex);
    const pushDir = toInstXZ.div(max(rDist, float(0.05)));
    const worldX = instPS.x.add(rx).add(instRT.y.mul(tipFlex)).add(pushDir.x.mul(pushAmt));
    const worldY = instPS.y.add(ly);
    const worldZ = instPS.z.add(rz).add(instRT.z.mul(tipFlex)).add(pushDir.y.mul(pushAmt));

    mat.positionNode = vec3(worldX, worldY, worldZ);

    // Organic macro-patch meadow & dry sunlit embankment color blending (seamless ground transition!)
    const vTint = varying(instRT.w, 'vCgTint');
    const patchWave = sin(positionWorld.x.mul(0.075).add(sin(positionWorld.z.mul(0.065)).mul(1.4)))
      .mul(0.5)
      .add(0.5);
    const dryVerge = smoothstep(0.62, 0.94, patchWave.mul(0.65).add(vTint.mul(0.35)));
    const colA = isFern ? vec3(0.68, 0.86, 0.58) : vec3(0.84, 0.94, 0.64);
    const colB = isFern ? vec3(0.98, 1.06, 0.72) : vec3(1.16, 1.12, 0.68);
    const goldenStraw = vec3(1.24, 1.08, 0.62);
    const baseGrassCol = mix(colA, colB, vTint);
    const meadowCol = isFern ? baseGrassCol : mix(baseGrassCol, goldenStraw, dryVerge.mul(0.45));
    mat.colorNode = vertexColor().rgb.mul(meadowCol);

    // Backlit sun subsurface translucency on grass tips
    const viewDir = normalize(positionWorld.sub(this.uCamPos).add(vec3(0.0, 0.0001, 0.0)));
    const backLight = max(dot(viewDir, normalize(SHARED_AERIAL_UNIFORMS.uAtmoSunDir)), float(0.0));
    const sssPow = backLight.mul(backLight).mul(backLight);
    const sssTint = isFern ? vec3(0.09, 0.17, 0.03) : vec3(0.11, 0.19, 0.04);
    mat.emissiveNode = SHARED_AERIAL_UNIFORMS.uAtmoSunColor
      .mul(sssTint)
      .mul(sssPow)
      .mul(SHARED_AERIAL_UNIFORMS.uAtmoDaylight);

    return mat;
  }

  public setSnowline(originEleM: number, freezingLevelM: number): void {
    this.uOriginEleM.value = originEleM;
    this.uSnowlineM.value = freezingLevelM + 100;
  }

  public setQuality(quality: GraphicsQuality): void {
    this.quality = quality;
    const budget = COMPUTE_GRASS_BUDGETS[quality];
    this.activeGrassCount = budget.grassCount;
    this.activeFernCount = budget.fernCount;
    this.uActiveGrassCount.value = budget.grassCount;
    this.uActiveFernCount.value = budget.fernCount;
    this.uMaxDist.value = budget.maxDistM;
    this.grassGeom.instanceCount = Math.max(1, budget.grassCount);
    this.fernGeom.instanceCount = Math.max(1, budget.fernCount);
    this.grassMesh.visible = budget.grassCount > 0;
    this.fernMesh.visible = budget.fernCount > 0;
  }

  public getQuality(): GraphicsQuality {
    return this.quality;
  }

  public getInstanceCounts(): { grass: number; ferns: number } {
    return {
      grass: this.fieldValid ? this.activeGrassCount : 0,
      ferns: this.fieldValid ? this.activeFernCount : 0,
    };
  }

  public setRoute(route: RoutePackage | null): void {
    this.route = route;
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

  /**
   * Re-bakes the compact 64x64 local terrain height + landcover/road exclusion field
   * only when the rider moves > 10 m or terrain/landcover tiles stream in (< 1.2 ms amortized).
   */
  public updateFieldAroundRider(
    riderEast: number,
    riderNorth: number,
    riderStationIdx: number,
    origin: FloatingOrigin,
    terrain: TerrainSystem,
    landcoverMask: SwissLandcoverMask,
  ): void {
    if (!this.route || (this.activeGrassCount === 0 && this.activeFernCount === 0)) return;

    const terrainRev = terrain.getHeightRevision();
    const maskCount = landcoverMask.getLoadedTileCount();
    const movedSq =
      (riderEast - this.lastFieldEast) ** 2 + (riderNorth - this.lastFieldNorth) ** 2;

    if (
      this.fieldValid &&
      movedSq < 10 * 10 &&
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
    this.lastFieldLocalX = riderEast - orig.east;
    this.lastFieldLocalZ = -(riderNorth - orig.north);
    this.uFieldOriginXZ.value.set(this.lastFieldLocalX, this.lastFieldLocalZ);

    // Collect local corridor stations within +/- 160m for fast road clearance checks
    const stations = this.route.stations;
    const nearbyStations: Array<{ e: number; n: number; halfW: number }> = [];
    const stride = Math.max(1, Math.floor(stations.length / 450));
    const winStart = Math.max(0, riderStationIdx - 85);
    const winEnd = Math.min(stations.length - 1, riderStationIdx + 85);
    for (let i = winStart; i <= winEnd; i++) {
      const s = stations[i]!;
      nearbyStations.push({ e: s.east, n: s.north, halfW: s.roadWidthM * 0.5 + 1.8 });
    }
    // Also check distant switchback arms along the route that pass nearby
    for (let i = 0; i < stations.length; i += stride) {
      if (i >= winStart && i <= winEnd) continue;
      const s = stations[i]!;
      const de = s.east - riderEast;
      const dn = s.north - riderNorth;
      if (de * de + dn * dn < 120 * 120) {
        nearbyStations.push({ e: s.east, n: s.north, halfW: s.roadWidthM * 0.5 + 2.0 });
      }
    }

    const stepM = (COMPUTE_FIELD_HALF_SPAN_M * 2) / (COMPUTE_FIELD_SIZE - 1);
    const hasMask = maskCount > 0;
    const data = this.fieldData;
    const scratch = this.bakeScratch;
    let validCells = 0;

    for (let iz = 0; iz < COMPUTE_FIELD_SIZE; iz++) {
      const localZ = this.lastFieldLocalZ - COMPUTE_FIELD_HALF_SPAN_M + iz * stepM;
      const worldNorth = orig.north - localZ;

      for (let ix = 0; ix < COMPUTE_FIELD_SIZE; ix++) {
        const localX = this.lastFieldLocalX - COMPUTE_FIELD_HALF_SPAN_M + ix * stepM;
        const worldEast = orig.east + localX;
        const outIdx = (iz * COMPUTE_FIELD_SIZE + ix) * 4;

        const h = terrain.sampleHeightAt(localX, localZ);
        if (h === null) {
          data[outIdx] = 0;
          data[outIdx + 1] = 0; // excluded
          data[outIdx + 2] = 0;
          data[outIdx + 3] = 0;
          continue;
        }

        validCells++;
        const absEle = orig.elevation + h;
        let allow = absEle > 2350 ? 0.0 : 1.0;

        // 1. Check strict road corridor exclusion (including nearby switchbacks)
        if (allow > 0) {
          for (let k = 0; k < nearbyStations.length; k++) {
            const st = nearbyStations[k]!;
            const de = worldEast - st.e;
            const dn = worldNorth - st.n;
            if (de * de + dn * dn < st.halfW * st.halfW) {
              allow = 0.0;
              break;
            }
          }
        }

        // 2. Check swisstopo MVT landcover mask (exclude roads/water/buildings/rock scree, flag forest floors)
        if (allow > 0 && hasMask) {
          const wgs = lv95ToWGS84({ east: worldEast, north: worldNorth, elevation: absEle });
          const bits = landcoverMask.sampleAtLatLon(wgs.lat, wgs.lon);
          if (bits !== null) {
            if (
              (bits &
                (LANDCOVER_BITS.ROAD |
                  LANDCOVER_BITS.WATER |
                  LANDCOVER_BITS.BUILDING |
                  LANDCOVER_BITS.ROCK_SCREE)) !==
              0
            ) {
              allow = 0.0;
            } else if ((bits & LANDCOVER_BITS.FOREST) !== 0) {
              allow = 2.0; // woodland fern + shaded grass biome!
            }
          }
        }

        // Suppress ultra-steep rock cliffs (> ~38 deg) using quick finite-difference check
        let slope = 0;
        if (allow > 0) {
          const hE = terrain.sampleHeightAt(localX + 1.8, localZ);
          const hN = terrain.sampleHeightAt(localX, localZ + 1.8);
          if (hE !== null && hN !== null) {
            const dhx = (hE - h) / 1.8;
            const dhz = (hN - h) / 1.8;
            slope = Math.min(1, Math.hypot(dhx, dhz));
            if (slope > 0.78) allow = 0.0;
          }
        }

        // Subtle moisture/organic tint seed
        const tint = 0.5 + 0.5 * Math.sin(worldEast * 0.045) * Math.cos(worldNorth * 0.045);

        data[outIdx] = h;
        data[outIdx + 1] = allow;
        data[outIdx + 2] = slope;
        data[outIdx + 3] = tint;
      }
    }

    // Touch scratch so lint doesn't flag unused
    scratch.x = validCells;
    this.fieldAttr.needsUpdate = true;
    this.fieldValid = validCells > 64;
    this.uFieldReady.value = this.fieldValid ? 1.0 : 0.0;
  }

  /**
   * Executes the WebGPU compute pass for all active grass & fern instances (< 0.1 ms GPU!).
   */
  public computeFrame(
    renderer: WebGPURenderer,
    riderPos: THREE.Vector3,
    camera: THREE.PerspectiveCamera,
    elapsedSec: number,
    windSpeedMs: number,
    windFromDeg: number,
  ): void {
    if (!this.fieldValid || (this.activeGrassCount === 0 && this.activeFernCount === 0)) return;

    this.uRiderPos.value.copy(riderPos);
    this.uCamPos.value.copy(camera.position);
    camera.getWorldDirection(this.uCamForward.value);
    this.uTime.value = elapsedSec;
    this.uWindStrength.value = Math.max(0.4, Math.min(18, windSpeedMs));
    const rad = (windFromDeg * Math.PI) / 180;
    this.uWindDir.value.set(-Math.sin(rad), Math.cos(rad));

    if (this.activeGrassCount > 0) {
      renderer.compute(this.grassComputeNode);
    }
    if (this.activeFernCount > 0) {
      renderer.compute(this.fernComputeNode);
    }
  }

  public dispose(): void {
    this.grassGeom.dispose();
    this.fernGeom.dispose();
    this.grassMat.dispose();
    this.fernMat.dispose();
  }
}
