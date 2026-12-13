import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  cameraPosition,
  clamp,
  dot,
  float,
  max,
  normalize,
  positionLocal,
  positionWorld,
  sin,
  smoothstep,
  uniform,
  vec3,
} from 'three/tsl';
import { FloatingOrigin, lv95ToWGS84 } from '@swiss-cycling/geo';
import type { RoutePackage } from '@swiss-cycling/shared';
import { LANDCOVER_BITS, type SwissLandcoverMask } from './SwissLandcoverMask.js';
import type { TerrainSystem } from './TerrainSystem.js';
import { safeDispose } from './safeDispose.js';
import {
  applyAerialPerspectiveToMaterial,
  SHARED_AERIAL_UNIFORMS,
} from './aerialPerspective.js';
import {
  getCachedSwissBotanicalAssetPack,
  loadPolyHavenGltfAsset,
  loadSwissBotanicalAssetPack,
} from './botanicalAssetLoader.js';
import {
  createBotanicalBeechCrownGeometry,
  createBotanicalBeechTrunkGeometry,
  createBotanicalSpruceCrownGeometry,
  createBotanicalSpruceTrunkGeometry,
  createBotanicalTreeTextures,
  createDenseForestGroveGeometry,
} from './botanicalTrees.js';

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

interface WindTslUniforms {
  uTime: ReturnType<typeof uniform<number>>;
  uWindStrength: ReturnType<typeof uniform<number>>;
  uWindDir: ReturnType<typeof uniform<THREE.Vector2>>;
}

function hash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * Native WebGPU / TSL foliage wind sway (`positionNode`) & backlit sunlit Subsurface
 * Scattering (`emissiveNode`) preserving `map`, `alphaTest`, `vertexColors`, and `instanceColor`.
 */
function applyWindSwayTsl(
  material: MeshStandardNodeMaterial,
  uniforms: WindTslUniforms,
  swayScale: number,
  heightStart = 0.2,
  sssStrength = 0.42,
  crownAoHeight = 5.5,
): void {
  const swayH = max(float(0.0), positionLocal.y.sub(heightStart));
  const phase = uniforms.uTime
    .mul(float(1.6).add(uniforms.uWindStrength.mul(0.22)))
    .add(positionWorld.x.mul(0.13))
    .add(positionWorld.z.mul(0.17));
  const gust = sin(phase).mul(0.65).add(sin(phase.mul(2.3).add(1.4)).mul(0.35));
  const amp = swayH
    .mul(swayH)
    .mul(swayScale)
    .mul(float(0.25).add(uniforms.uWindStrength.mul(0.14)));

  material.positionNode = vec3(
    positionLocal.x.add(uniforms.uWindDir.x.mul(gust).mul(amp)),
    positionLocal.y,
    positionLocal.z.add(uniforms.uWindDir.y.mul(gust).mul(amp)),
  );

  // Backlit emerald-gold needle/leaf Subsurface Scattering
  const fViewDir = normalize(positionWorld.sub(cameraPosition).add(vec3(0.0, 0.00001, 0.0)));
  const backLit = clamp(dot(fViewDir, normalize(SHARED_AERIAL_UNIFORMS.uAtmoSunDir)), 0.0, 1.0);
  const sss = backLit.mul(backLit).mul(backLit);
  const topExposure = smoothstep(0.0, crownAoHeight * 0.85, positionLocal.y);
  material.emissiveNode = SHARED_AERIAL_UNIFORMS.uAtmoSunColor
    .mul(vec3(0.20, 0.34, 0.12))
    .mul(sss.mul(sssStrength).add(0.03))
    .mul(topExposure)
    .mul(SHARED_AERIAL_UNIFORMS.uAtmoDaylight);
}

/**
 * Builds a genuine 3D curved, tapered Swiss alpine grass clump (14 bent 3D blades with
 * rich base-to-sunlit-tip vertex colors and zero alpha-card borders -> 100% GTAO-safe!).
 */
function createGrassTuftGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let cursor = 0;

  const bladeCount = 14;
  for (let b = 0; b < bladeCount; b++) {
    const r1 = hash(b * 17.3 + 5.1);
    const r2 = hash(b * 31.7 + 11.3);
    const r3 = hash(b * 53.9 + 2.7);
    const ang = (b / bladeCount) * Math.PI * 2 + (r1 - 0.5) * 0.45;
    const rad = Math.sqrt(r2) * 0.36;
    const bx = Math.cos(ang) * rad;
    const bz = Math.sin(ang) * rad;

    const leanAng = ang + (r3 - 0.5) * 0.7;
    const lx = Math.cos(leanAng);
    const lz = Math.sin(leanAng);
    const tx = -lz;
    const tz = lx;

    const h = 0.24 + r1 * 0.24;
    const lean = 0.10 + r2 * 0.16;
    const hw = 0.026 + r3 * 0.014;

    // 5-vertex curved tapered grass blade: base L/R, mid L/R, pointed tip
    const p0x = bx - tx * hw, p0z = bz - tz * hw;
    const p1x = bx + tx * hw, p1z = bz + tz * hw;
    const mx = bx + lx * lean * 0.42, mz = bz + lz * lean * 0.42, my = h * 0.55;
    const p2x = mx - tx * hw * 0.62, p2z = mz - tz * hw * 0.62;
    const p3x = mx + tx * hw * 0.62, p3z = mz + tz * hw * 0.62;
    const p4x = bx + lx * lean, p4z = bz + lz * lean, p4y = h;

    positions.push(
      p0x, 0, p0z,
      p1x, 0, p1z,
      p2x, my, p2z,
      p3x, my, p3z,
      p4x, p4y, p4z,
    );
    // Soft upward-tilted normal so grass catches sunlight seamlessly with the meadow
    for (let k = 0; k < 5; k++) normals.push(lx * 0.22, 0.96, lz * 0.22);

    // Rich dark root -> mid emerald -> sunlit warm tip
    const tipBoost = 0.88 + r3 * 0.24;
    colors.push(
      0.24, 0.36, 0.15,
      0.24, 0.36, 0.15,
      0.46, 0.66, 0.24,
      0.46, 0.66, 0.24,
      0.74 * tipBoost, 0.88 * tipBoost, 0.36 * tipBoost,
    );

    indices.push(
      cursor, cursor + 1, cursor + 2,
      cursor + 1, cursor + 3, cursor + 2,
      cursor + 2, cursor + 3, cursor + 4,
    );
    cursor += 5;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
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
  private readonly windUniforms: WindTslUniforms = {
    uTime: uniform(0.0),
    uWindStrength: uniform(2.0),
    uWindDir: uniform(new THREE.Vector2(0.7, 0.7)),
  };
  private readonly snapDummy = new THREE.Object3D();

  private spruceList: TreePlacement[] = [];
  private broadleafList: TreePlacement[] = [];
  private bushList: TreePlacement[] = [];
  private forestImpostorList: TreePlacement[] = [];
  private grassList: TreePlacement[] = [];
  private boulderList: BoulderPlacement[] = [];

  private spruceTrunkInst: THREE.InstancedMesh | null = null;
  private spruceCrownInst: THREE.InstancedMesh | null = null;
  private broadleafTrunkInst: THREE.InstancedMesh | null = null;
  private broadleafCrownInst: THREE.InstancedMesh | null = null;
  private bushTrunkInst: THREE.InstancedMesh | null = null;
  private bushCrownInst: THREE.InstancedMesh | null = null;
  private forestImpostorInst: THREE.InstancedMesh | null = null;
  private grassInst: THREE.InstancedMesh | null = null;
  private boulderInst: THREE.InstancedMesh | null = null;
  private buildGeneration = 0;
  private hillsideGrovesVisible = true;
  private lastSnappedTerrainRevision = -1;
  private lastCompactRiderX = Number.NaN;
  private lastCompactRiderZ = Number.NaN;

  constructor() {
    this.group.name = 'AlpineNatureGroup';
  }

  public setHillsideGrovesVisible(visible: boolean): void {
    this.hillsideGrovesVisible = visible;
    if (this.forestImpostorInst) {
      this.forestImpostorInst.visible = visible;
    }
    // On WebGPU, ComputeGrassSystem handles roadside grass/ferns on GPU -> hide redundant static CPU grass!
    if (this.grassInst) {
      this.grassInst.visible = visible;
    }
  }

  public shiftOrigin(delta: { x: number; y: number; z: number }): void {
    this.group.position.x += delta.x;
    this.group.position.y += delta.y;
    this.group.position.z += delta.z;
    this.lastCompactRiderX = Number.NaN;
    this.lastCompactRiderZ = Number.NaN;
  }

  /**
   * Streams & compacts only the closest active trees, boulders, and (on WebGL2) grass/groves
   * around the rider onto exact rendered `swissALTI3D` terrain heights (<= 960 instances per mesh,
   * eliminating millions of wasted off-screen triangles on 60+ km routes and keeping WebGPU UBOs <= 64 KB!).
   */
  public snapToTerrain(
    terrain: TerrainSystem,
    force = false,
    riderWorldX?: number,
    riderWorldZ?: number,
  ): void {
    const rev = terrain.getHeightRevision();
    const hasRider = riderWorldX !== undefined && riderWorldZ !== undefined;
    const movedFar =
      hasRider &&
      (!Number.isFinite(this.lastCompactRiderX) ||
        (riderWorldX - this.lastCompactRiderX) ** 2 + (riderWorldZ - this.lastCompactRiderZ) ** 2 > 90 * 90);
    if (!force && rev === this.lastSnappedTerrainRevision && !movedFar) return;
    this.lastSnappedTerrainRevision = rev;
    if (hasRider) {
      this.lastCompactRiderX = riderWorldX;
      this.lastCompactRiderZ = riderWorldZ;
    }

    const gx = this.group.position.x;
    const gy = this.group.position.y;
    const gz = this.group.position.z;
    const dummy = this.snapDummy;

    const compactTrees = (
      list: readonly TreePlacement[],
      maxCap: number,
      maxRadiusM: number,
      yOffset: number,
      instA: THREE.InstancedMesh | null,
      instB: THREE.InstancedMesh | null,
      useTilt: boolean,
    ) => {
      if (!instA || list.length === 0) return;
      const cap = Math.min(maxCap, list.length);
      const maxR2 = maxRadiusM * maxRadiusM;
      const rx = hasRider ? riderWorldX - gx : 0;
      const rz = hasRider ? riderWorldZ - gz : 0;

      // Fast distance pre-filter when rider position is known
      const hits: Array<{ idx: number; d2: number; groundY: number }> = [];
      for (let i = 0; i < list.length; i++) {
        const item = list[i]!;
        let d2 = 0;
        if (hasRider) {
          const dx = item.x - rx;
          const dz = item.z - rz;
          d2 = dx * dx + dz * dz;
          if (d2 > maxR2) continue;
        }
        const groundY = terrain.sampleHeightAt(item.x + gx, item.z + gz);
        if (groundY !== null) {
          hits.push({ idx: i, d2, groundY });
        }
      }
      if (hits.length > cap && hasRider) {
        hits.sort((a, b) => a.d2 - b.d2);
      }
      const count = Math.min(cap, hits.length);
      for (let slot = 0; slot < count; slot++) {
        const h = hits[slot]!;
        const item = list[h.idx]!;
        dummy.position.set(item.x, h.groundY - gy + yOffset, item.z);
        dummy.rotation.set(useTilt ? (item.tiltX ?? 0) : 0, item.rot, useTilt ? (item.tiltZ ?? 0) : 0);
        dummy.scale.set(item.s, item.s, item.s);
        dummy.updateMatrix();
        instA.setMatrixAt(slot, dummy.matrix);
        if (instB) {
          instB.setMatrixAt(slot, dummy.matrix);
          instB.setColorAt(slot, item.tint);
        } else {
          instA.setColorAt(slot, item.tint);
        }
      }
      instA.count = count;
      instA.instanceMatrix.needsUpdate = true;
      if (instB) {
        instB.count = count;
        instB.instanceMatrix.needsUpdate = true;
        if (instB.instanceColor) instB.instanceColor.needsUpdate = true;
      } else if (instA.instanceColor) {
        instA.instanceColor.needsUpdate = true;
      }
    };

    if (this.grassInst && this.grassInst.visible) {
      compactTrees(this.grassList, 960, 120, -0.06, this.grassInst, null, false);
    }

    if (this.boulderInst && this.boulderList.length > 0) {
      const cap = Math.min(800, this.boulderList.length);
      const maxR2 = 380 * 380;
      const rx = hasRider ? riderWorldX - gx : 0;
      const rz = hasRider ? riderWorldZ - gz : 0;
      const hits: Array<{ idx: number; d2: number; groundY: number }> = [];
      for (let i = 0; i < this.boulderList.length; i++) {
        const item = this.boulderList[i]!;
        let d2 = 0;
        if (hasRider) {
          const dx = item.x - rx;
          const dz = item.z - rz;
          d2 = dx * dx + dz * dz;
          if (d2 > maxR2) continue;
        }
        const groundY = terrain.sampleHeightAt(item.x + gx, item.z + gz);
        if (groundY !== null) hits.push({ idx: i, d2, groundY });
      }
      if (hits.length > cap && hasRider) hits.sort((a, b) => a.d2 - b.d2);
      const count = Math.min(cap, hits.length);
      for (let slot = 0; slot < count; slot++) {
        const h = hits[slot]!;
        const item = this.boulderList[h.idx]!;
        dummy.position.set(item.x, h.groundY - gy - item.s * 0.28, item.z);
        dummy.rotation.set(item.rx, item.ry, item.rz);
        dummy.scale.set(item.s, item.s, item.s);
        dummy.updateMatrix();
        this.boulderInst.setMatrixAt(slot, dummy.matrix);
        this.boulderInst.setColorAt(slot, item.tint);
      }
      this.boulderInst.count = count;
      this.boulderInst.instanceMatrix.needsUpdate = true;
      if (this.boulderInst.instanceColor) this.boulderInst.instanceColor.needsUpdate = true;
    }

    compactTrees(this.spruceList, 420, 480, -0.38, this.spruceTrunkInst, this.spruceCrownInst, true);
    compactTrees(this.broadleafList, 520, 480, -0.35, this.broadleafTrunkInst, this.broadleafCrownInst, true);
    compactTrees(this.bushList, 420, 260, -0.25, this.bushTrunkInst, this.bushCrownInst, true);

    if (this.forestImpostorInst && this.forestImpostorInst.visible) {
      compactTrees(this.forestImpostorList, 960, 950, -1.4, this.forestImpostorInst, null, false);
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

    // Spatial hash of all route stations (local XZ, 45m cells) so distant low-poly forest groves
    // NEVER spawn within 78m of another hairpin switchback of the same pass!
    const routeCellSize = 45;
    const routeCells = new Map<string, Array<{ x: number; z: number }>>();
    for (let i = 0; i < centers.length; i++) {
      const c = centers[i]!;
      const cx = Math.floor(c.x / routeCellSize);
      const cz = Math.floor(c.z / routeCellSize);
      const k = `${cx}:${cz}`;
      let arr = routeCells.get(k);
      if (!arr) {
        arr = [];
        routeCells.set(k, arr);
      }
      arr.push({ x: c.x, z: c.z });
    }
    const isNearAnyRouteStation = (x: number, z: number, radiusM: number): boolean => {
      const rSq = radiusM * radiusM;
      const cx = Math.floor(x / routeCellSize);
      const cz = Math.floor(z / routeCellSize);
      const span = Math.ceil(radiusM / routeCellSize);
      for (let dx = -span; dx <= span; dx++) {
        for (let dz = -span; dz <= span; dz++) {
          const arr = routeCells.get(`${cx + dx}:${cz + dz}`);
          if (!arr) continue;
          for (let j = 0; j < arr.length; j++) {
            const pt = arr[j]!;
            if ((x - pt.x) * (x - pt.x) + (z - pt.z) * (z - pt.z) < rSq) return true;
          }
        }
      }
      return false;
    };

    // Collect instanced transforms per flora/rock category
    const spruceList: TreePlacement[] = [];
    const broadleafList: TreePlacement[] = [];
    const bushList: TreePlacement[] = [];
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

      // 3. Dense Near-Field Hero Botanical Forests (3.4m - 78m, driven by REAL swisstopo MVT forest polygons!)
      //    Band A (t < 3): tight overhanging forest-edge wall (3.4m - 17m from road edge, forest polygons ONLY)
      //    Band B (t >= 3): mid-corridor hero woodland (15m - 78m, seamlessly handing off to GPU ComputeForest)
      if (ele < 2080 && s.structure !== 'bridge') {
        const fallbackDensity = ele < 1650 ? 0.80 : ele < 1880 ? 0.50 : 0.22;
        const broadleafProb =
          ele <= 820
            ? 0.76
            : ele >= 1350
              ? 0.06
              : 0.76 - ((ele - 820) / (1350 - 820)) * 0.70;

        for (const side of [-1, 1]) {
          const treesPerSide = useMask ? 9 : 4;
          for (let t = 0; t < treesPerSide; t++) {
            const th = hash(i * 31.7 + side * 73.1 + t * 149.3);
            const th2 = hash(i * 107.3 + side * 41.9 + t * 29.7);
            const th3 = hash(i * 59.3 + side * 13.7 + t * 83.1);

            const isEdgeWall = useMask && t < 3;
            const latOff = isEdgeWall
              ? hw + 3.4 + th2 * 13.5
              : hw + 14.0 + Math.pow(th2, 1.12) * 64.0;
            const alongJit = (th3 - 0.5) * route.stationSpacingM * 0.95;
            const tx = c.x + r.x * latOff * side + r.z * alongJit;
            const tz = c.z + r.z * latOff * side - r.x * alongJit;
            const ty = c.y - 1.2 - th2 * 3.5;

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
              if (isEdgeWall) {
                // Tight overhanging roadside tree wall spawns strictly where swisstopo marks real forest!
                if (!inRealForest || th > 0.94) continue;
              } else {
                const openValleyTreeChance = ele < 1350 ? 0.075 : 0.025;
                if (!inRealForest && th > openValleyTreeChance) continue;
                if (inRealForest && th > 0.95) continue;
              }
            } else if (i % 2 !== 0 || th > fallbackDensity) {
              continue;
            }

            const tiltX = (th - 0.5) * 0.08;
            const tiltZ = (th3 - 0.5) * 0.08;
            const isBroadleaf = th3 < broadleafProb;
            if (isBroadleaf) {
              // Mature realistic Swiss oak/beech trees (9-16m tall) using real multi-branching ez-tree meshes
              const scale = (isEdgeWall ? 0.82 : 0.88) + th * 0.58;
              const tint = new THREE.Color().setHSL(0.24 + (th2 - 0.5) * 0.05, 0.28, 0.78 + th3 * 0.22);
              broadleafList.push({ x: tx, y: ty, z: tz, s: scale, rot: th2 * Math.PI * 2, tiltX, tiltZ, tint });

              // Add lush broadleaf embankment bushes/hedgerows right along forested roadsides
              if (isEdgeWall && th < 0.72) {
                const bx = c.x + r.x * (hw + 2.5 + th * 6.5) * side + r.z * alongJit;
                const bz = c.z + r.z * (hw + 2.5 + th * 6.5) * side - r.x * alongJit;
                const bBits = sampleMaskLocal(bx, ty, bz);
                if (
                  bBits === null ||
                  (bBits & (LANDCOVER_BITS.WATER | LANDCOVER_BITS.BUILDING | LANDCOVER_BITS.ROAD)) === 0
                ) {
                  const bScale = 0.85 + th2 * 0.75;
                  const bTint = new THREE.Color().setHSL(0.25 + (th - 0.5) * 0.05, 0.30, 0.72 + th2 * 0.24);
                  bushList.push({ x: bx, y: ty, z: bz, s: bScale, rot: th * Math.PI * 2, tiltX: tiltX * 0.5, tiltZ: tiltZ * 0.5, tint: bTint });
                }
              }
            } else {
              const isLarch = ele > 1420 && th3 > 0.72;
              const scale = (0.76 + th * 0.62) * (ele > 1800 ? 0.68 : 1.0);
              const tint = isLarch
                ? new THREE.Color().setHSL(0.19 + th2 * 0.05, 0.42, 0.80 + th3 * 0.18)
                : new THREE.Color().setHSL(0.35 + (th2 - 0.5) * 0.05, 0.26, 0.76 + th3 * 0.22);
              spruceList.push({ x: tx, y: ty, z: tz, s: scale, rot: th2 * Math.PI * 2, tiltX, tiltZ, tint });
            }
          }
        }
      }

      // 4. Dense Hillside Alpine Forest Groves (72m - 780m, 5 trees/grove -> up to 70,000 hillside spruces!)
      if (useMask && i % 2 === 0 && ele < 2040 && forestImpostorList.length < 14000) {
        for (const side of [-1, 1]) {
          for (let f = 0; f < 9; f++) {
            const fh1 = hash(i * 19.3 + side * 53.7 + f * 131.9);
            const fh2 = hash(i * 67.1 + side * 29.3 + f * 89.7);
            const fh3 = hash(i * 43.9 + side * 97.1 + f * 17.3);

            const latOff = 82 + Math.pow(fh1, 1.08) * 700;
            const alongOff = (fh2 - 0.5) * route.stationSpacingM * 2.4;
            const ix = c.x + r.x * latOff * side + (r.z * alongOff);
            const iz = c.z + r.z * latOff * side - (r.x * alongOff);
            const iy = c.y;

            // Never place a distant low-poly forest grove within 78m of ANY hairpin switchback on the route!
            if (isNearAnyRouteStation(ix, iz, 78)) continue;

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
            // Rich dark-emerald Swiss Alpine spruce hillside shade (no pale mint cones!)
            const tint = new THREE.Color().setHSL(
              0.35 + (fh2 - 0.5) * 0.05,
              0.36 + fh3 * 0.10,
              0.085 + fh1 * 0.055,
            );
            forestImpostorList.push({ x: ix, y: iy, z: iz, s: scale, rot: fh2 * Math.PI, tint });
          }
        }
      }
    }

    this.spruceList = spruceList;
    this.broadleafList = broadleafList;
    this.bushList = bushList;
    this.forestImpostorList = forestImpostorList;
    this.grassList = grassList;
    this.boulderList = boulderList;
    const genId = ++this.buildGeneration;

    const dummy = new THREE.Object3D();
    // Initial scale=0 until snapped to exact swissALTI3D terrain height (prevents any floating)
    dummy.scale.set(0, 0, 0);
    dummy.updateMatrix();

    // Use cached ez-tree botanical pack immediately if loaded; otherwise build with procedural
    // fallback and hot-upgrade hero trees + roadside bushes in-place as soon as ez-tree loads!
    const ezPack = getCachedSwissBotanicalAssetPack();
    const treeTex = ezPack ? null : createBotanicalTreeTextures();
    if (treeTex) this.disposables.push(treeTex);

    // Emit Botanical 3D Norway Spruce / Alpine Pine InstancedMeshes
    if (spruceList.length > 0) {
      const trunkGeom = ezPack ? ezPack.pine.trunkGeom.clone() : createBotanicalSpruceTrunkGeometry();
      const trunkMat = new THREE.MeshStandardMaterial({
        map: ezPack ? ezPack.pine.barkMap : treeTex!.barkAlbedo,
        normalMap: ezPack ? ezPack.pine.barkNormalMap : treeTex!.barkNormal,
        roughnessMap: ezPack ? ezPack.pine.barkRoughnessMap : undefined,
        normalScale: new THREE.Vector2(1.1, 1.1),
        color: ezPack ? 0xd8cec4 : 0xb89e8a,
        roughness: 0.94,
      });
      applyAerialPerspectiveToMaterial(trunkMat, 'spruce-trunk-pbr');

      const crownGeom = ezPack ? ezPack.pine.leavesGeom.clone() : createBotanicalSpruceCrownGeometry();
      const crownMat = new MeshStandardNodeMaterial({
        map: ezPack ? ezPack.pine.leafMap : treeTex!.spruceBoughAlbedo,
        vertexColors: true,
        alphaTest: 0.36,
        side: THREE.DoubleSide,
        roughness: 0.84,
        metalness: 0.0,
      });
      applyWindSwayTsl(crownMat, this.windUniforms, 0.0018, 1.8, 0.45, 11.0);

      const spruceCap = Math.min(420, spruceList.length);
      const trunkInst = new THREE.InstancedMesh(trunkGeom, trunkMat, spruceCap);
      const crownInst = new THREE.InstancedMesh(crownGeom, crownMat, spruceCap);
      trunkInst.count = 0;
      crownInst.count = 0;
      trunkInst.frustumCulled = false;
      crownInst.frustumCulled = false;

      for (let i = 0; i < spruceCap; i++) {
        const item = spruceList[i]!;
        trunkInst.setMatrixAt(i, dummy.matrix);
        crownInst.setMatrixAt(i, dummy.matrix);
        crownInst.setColorAt(i, item.tint);
      }
      trunkInst.instanceMatrix.needsUpdate = true;
      crownInst.instanceMatrix.needsUpdate = true;
      if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
      trunkInst.castShadow = true;
      trunkInst.receiveShadow = true;
      crownInst.castShadow = true;
      crownInst.receiveShadow = true;

      this.spruceTrunkInst = trunkInst;
      this.spruceCrownInst = crownInst;
      this.disposables.push(trunkGeom, trunkMat, crownGeom, crownMat);
      this.group.add(trunkInst, crownInst);
    }

    // Emit Multi-Branching European Oak / Beech InstancedMeshes
    if (broadleafList.length > 0) {
      const trunkGeom = ezPack ? ezPack.oak.trunkGeom.clone() : createBotanicalBeechTrunkGeometry();
      const trunkMat = new THREE.MeshStandardMaterial({
        map: ezPack ? ezPack.oak.barkMap : treeTex!.barkAlbedo,
        normalMap: ezPack ? ezPack.oak.barkNormalMap : treeTex!.barkNormal,
        roughnessMap: ezPack ? ezPack.oak.barkRoughnessMap : undefined,
        normalScale: new THREE.Vector2(1.0, 1.0),
        color: ezPack ? 0xd8d0c8 : 0xc2b9ae,
        roughness: 0.92,
      });
      applyAerialPerspectiveToMaterial(trunkMat, 'beech-trunk-pbr');

      const crownGeom = ezPack ? ezPack.oak.leavesGeom.clone() : createBotanicalBeechCrownGeometry();
      const crownMat = new MeshStandardNodeMaterial({
        map: ezPack ? ezPack.oak.leafMap : treeTex!.beechSprayAlbedo,
        vertexColors: true,
        alphaTest: 0.42,
        side: THREE.DoubleSide,
        roughness: 0.80,
        metalness: 0.0,
      });
      applyWindSwayTsl(crownMat, this.windUniforms, 0.0020, 2.4, 0.56, 9.5);

      const beechCap = Math.min(520, broadleafList.length);
      const trunkInst = new THREE.InstancedMesh(trunkGeom, trunkMat, beechCap);
      const crownInst = new THREE.InstancedMesh(crownGeom, crownMat, beechCap);
      trunkInst.count = 0;
      crownInst.count = 0;
      trunkInst.frustumCulled = false;
      crownInst.frustumCulled = false;

      for (let i = 0; i < beechCap; i++) {
        const item = broadleafList[i]!;
        trunkInst.setMatrixAt(i, dummy.matrix);
        crownInst.setMatrixAt(i, dummy.matrix);
        crownInst.setColorAt(i, item.tint);
      }
      trunkInst.instanceMatrix.needsUpdate = true;
      crownInst.instanceMatrix.needsUpdate = true;
      if (crownInst.instanceColor) crownInst.instanceColor.needsUpdate = true;
      trunkInst.castShadow = true;
      trunkInst.receiveShadow = true;
      crownInst.castShadow = true;
      crownInst.receiveShadow = true;

      this.broadleafTrunkInst = trunkInst;
      this.broadleafCrownInst = crownInst;
      this.disposables.push(trunkGeom, trunkMat, crownGeom, crownMat);
      this.group.add(trunkInst, crownInst);
    }

    // Emit Dense Roadside Broadleaf Hedgerow Bushes (overhanging forested embankments!)
    if (bushList.length > 0 && ezPack) {
      const bushTrunkGeom = ezPack.bush.trunkGeom.clone();
      const bushTrunkMat = new THREE.MeshStandardMaterial({
        map: ezPack.bush.barkMap,
        normalMap: ezPack.bush.barkNormalMap,
        color: 0xc8beb4,
        roughness: 0.94,
      });
      applyAerialPerspectiveToMaterial(bushTrunkMat, 'bush-trunk-pbr');

      const bushCrownGeom = ezPack.bush.leavesGeom.clone();
      const bushCrownMat = new MeshStandardNodeMaterial({
        map: ezPack.bush.leafMap,
        vertexColors: true,
        alphaTest: 0.42,
        side: THREE.DoubleSide,
        roughness: 0.82,
        metalness: 0.0,
      });
      applyWindSwayTsl(bushCrownMat, this.windUniforms, 0.008, 0.4, 0.52, 2.8);

      const bushCap = Math.min(420, bushList.length);
      const bTrunkInst = new THREE.InstancedMesh(bushTrunkGeom, bushTrunkMat, bushCap);
      const bCrownInst = new THREE.InstancedMesh(bushCrownGeom, bushCrownMat, bushCap);
      bTrunkInst.count = 0;
      bCrownInst.count = 0;
      bTrunkInst.frustumCulled = false;
      bCrownInst.frustumCulled = false;

      for (let i = 0; i < bushCap; i++) {
        const item = bushList[i]!;
        bTrunkInst.setMatrixAt(i, dummy.matrix);
        bCrownInst.setMatrixAt(i, dummy.matrix);
        bCrownInst.setColorAt(i, item.tint);
      }
      bTrunkInst.instanceMatrix.needsUpdate = true;
      bCrownInst.instanceMatrix.needsUpdate = true;
      if (bCrownInst.instanceColor) bCrownInst.instanceColor.needsUpdate = true;
      bCrownInst.castShadow = true;
      bCrownInst.receiveShadow = true;

      this.bushTrunkInst = bTrunkInst;
      this.bushCrownInst = bCrownInst;
      this.disposables.push(bushTrunkGeom, bushTrunkMat, bushCrownGeom, bushCrownMat);
      this.group.add(bTrunkInst, bCrownInst);
    }

    // Emit Genuine 3D Tapered Roadside Alpine Grass Clumps (zero alpha cards -> zero GTAO boxes!)
    if (grassList.length > 0) {
      const grassGeom = createGrassTuftGeometry();
      const grassMat = new MeshStandardNodeMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
        roughness: 0.86,
        metalness: 0.0,
      });
      applyWindSwayTsl(grassMat, this.windUniforms, 0.16, 0.05, 0.62, 0.34);

      const grassCap = Math.min(960, grassList.length);
      const grassInst = new THREE.InstancedMesh(grassGeom, grassMat, grassCap);
      grassInst.count = 0;
      grassInst.frustumCulled = false;
      grassInst.visible = this.hillsideGrovesVisible;
      for (let i = 0; i < grassCap; i++) {
        const item = grassList[i]!;
        grassInst.setMatrixAt(i, dummy.matrix);
        grassInst.setColorAt(i, item.tint);
      }
      grassInst.instanceMatrix.needsUpdate = true;
      if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
      grassInst.receiveShadow = true;

      this.grassInst = grassInst;
      this.disposables.push(grassGeom, grassMat);
      this.group.add(grassInst);
    }

    // Emit Dense 5-Tree Hillside Forest Groves (1 single opaque 3D InstancedMesh draw call!)
    if (forestImpostorList.length > 0) {
      const impGeom = createDenseForestGroveGeometry();
      const impMat = new MeshStandardNodeMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.90,
        metalness: 0.0,
      });
      applyWindSwayTsl(impMat, this.windUniforms, 0.0008, 2.0, 0.28, 10.0);

      const impCap = Math.min(960, forestImpostorList.length);
      const impInst = new THREE.InstancedMesh(impGeom, impMat, impCap);
      impInst.count = 0;
      impInst.frustumCulled = false;
      for (let i = 0; i < impCap; i++) {
        const item = forestImpostorList[i]!;
        impInst.setMatrixAt(i, dummy.matrix);
        impInst.setColorAt(i, item.tint);
      }
      impInst.instanceMatrix.needsUpdate = true;
      if (impInst.instanceColor) impInst.instanceColor.needsUpdate = true;
      impInst.receiveShadow = true;
      impInst.castShadow = false;
      impInst.visible = this.hillsideGrovesVisible;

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
      const rockCap = Math.min(800, boulderList.length);
      const rockInst = new THREE.InstancedMesh(rockGeom, rockMat, rockCap);
      rockInst.count = 0;
      rockInst.frustumCulled = false;
      for (let i = 0; i < rockCap; i++) {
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

      // Progressively upgrade alpine boulders to real CC0 Poly Haven photogrammetry `rock_07.gltf`
      // using a fresh InstancedMesh (never mutate geometry/material on a live WebGPU InstancedMesh!).
      void loadPolyHavenGltfAsset('/assets/models/rock_07/rock_07.gltf', 2.0, false).then((asset) => {
        if (!asset || this.buildGeneration !== genId || !this.boulderInst) {
          asset?.dispose();
          return;
        }
        const phMat = new THREE.MeshStandardMaterial({
          map: asset.map,
          normalMap: asset.normalMap,
          roughnessMap: asset.roughnessMap,
          color: 0xd8d6d0,
          roughness: 0.92,
          metalness: 0.02,
        });
        const oldBoulder = this.boulderInst;
        const cap = Math.min(800, this.boulderList.length);
        const freshInst = new THREE.InstancedMesh(asset.geometry, phMat, cap);
        freshInst.count = 0;
        freshInst.frustumCulled = false;
        freshInst.castShadow = true;
        freshInst.receiveShadow = true;
        this.group.remove(oldBoulder);
        this.group.add(freshInst);
        this.boulderInst = freshInst;
        this.disposables.push(asset, phMat);
        this.lastSnappedTerrainRevision = -1;
      });
    }

    this.lastSnappedTerrainRevision = -1;
    if (terrain) {
      this.snapToTerrain(terrain, true);
    }

    // If ez-tree botanical pack wasn't cached yet on initial build, load it asynchronously and swap in
    // fresh InstancedMeshes (never mutate .geometry/.material on an already-bound WebGPU InstancedMesh!).
    if (!ezPack) {
      void loadSwissBotanicalAssetPack().then((pack) => {
        if (!pack || this.buildGeneration !== genId) return;
        if (this.spruceTrunkInst && this.spruceCrownInst) {
          const pTrunkG = pack.pine.trunkGeom.clone();
          const pCrownG = pack.pine.leavesGeom.clone();
          const pTrunkM = new THREE.MeshStandardMaterial({
            map: pack.pine.barkMap,
            normalMap: pack.pine.barkNormalMap,
            roughnessMap: pack.pine.barkRoughnessMap,
            normalScale: new THREE.Vector2(1.1, 1.1),
            color: 0xd8cec4,
            roughness: 0.94,
          });
          applyAerialPerspectiveToMaterial(pTrunkM, 'spruce-trunk-pbr');
          const pCrownM = new MeshStandardNodeMaterial({
            map: pack.pine.leafMap,
            vertexColors: true,
            alphaTest: 0.36,
            side: THREE.DoubleSide,
            roughness: 0.84,
            metalness: 0.0,
          });
          applyWindSwayTsl(pCrownM, this.windUniforms, 0.0018, 1.8, 0.45, 11.0);
          const cap = Math.min(420, this.spruceList.length);
          const newTrunk = new THREE.InstancedMesh(pTrunkG, pTrunkM, cap);
          const newCrown = new THREE.InstancedMesh(pCrownG, pCrownM, cap);
          newTrunk.count = 0;
          newCrown.count = 0;
          newTrunk.frustumCulled = false;
          newCrown.frustumCulled = false;
          newTrunk.castShadow = true;
          newTrunk.receiveShadow = true;
          newCrown.castShadow = true;
          newCrown.receiveShadow = true;
          this.group.remove(this.spruceTrunkInst, this.spruceCrownInst);
          this.group.add(newTrunk, newCrown);
          this.spruceTrunkInst = newTrunk;
          this.spruceCrownInst = newCrown;
          this.disposables.push(pTrunkG, pTrunkM, pCrownG, pCrownM);
        }
        if (this.broadleafTrunkInst && this.broadleafCrownInst) {
          const oTrunkG = pack.oak.trunkGeom.clone();
          const oCrownG = pack.oak.leavesGeom.clone();
          const oTrunkM = new THREE.MeshStandardMaterial({
            map: pack.oak.barkMap,
            normalMap: pack.oak.barkNormalMap,
            roughnessMap: pack.oak.barkRoughnessMap,
            normalScale: new THREE.Vector2(1.0, 1.0),
            color: 0xd8d0c8,
            roughness: 0.92,
          });
          applyAerialPerspectiveToMaterial(oTrunkM, 'beech-trunk-pbr');
          const oCrownM = new MeshStandardNodeMaterial({
            map: pack.oak.leafMap,
            vertexColors: true,
            alphaTest: 0.42,
            side: THREE.DoubleSide,
            roughness: 0.80,
            metalness: 0.0,
          });
          applyWindSwayTsl(oCrownM, this.windUniforms, 0.0020, 2.4, 0.56, 9.5);
          const cap = Math.min(520, this.broadleafList.length);
          const newTrunk = new THREE.InstancedMesh(oTrunkG, oTrunkM, cap);
          const newCrown = new THREE.InstancedMesh(oCrownG, oCrownM, cap);
          newTrunk.count = 0;
          newCrown.count = 0;
          newTrunk.frustumCulled = false;
          newCrown.frustumCulled = false;
          newTrunk.castShadow = true;
          newTrunk.receiveShadow = true;
          newCrown.castShadow = true;
          newCrown.receiveShadow = true;
          this.group.remove(this.broadleafTrunkInst, this.broadleafCrownInst);
          this.group.add(newTrunk, newCrown);
          this.broadleafTrunkInst = newTrunk;
          this.broadleafCrownInst = newCrown;
          this.disposables.push(oTrunkG, oTrunkM, oCrownG, oCrownM);
        }
        if (this.bushList.length > 0 && !this.bushTrunkInst) {
          const bTrunkG = pack.bush.trunkGeom.clone();
          const bCrownG = pack.bush.leavesGeom.clone();
          const bTrunkM = new THREE.MeshStandardMaterial({
            map: pack.bush.barkMap,
            normalMap: pack.bush.barkNormalMap,
            color: 0xc8beb4,
            roughness: 0.94,
          });
          applyAerialPerspectiveToMaterial(bTrunkM, 'bush-trunk-pbr');
          const bCrownM = new MeshStandardNodeMaterial({
            map: pack.bush.leafMap,
            vertexColors: true,
            alphaTest: 0.42,
            side: THREE.DoubleSide,
            roughness: 0.82,
            metalness: 0.0,
          });
          applyWindSwayTsl(bCrownM, this.windUniforms, 0.008, 0.4, 0.52, 2.8);
          const bushCap = Math.min(420, this.bushList.length);
          const bTrunkInst = new THREE.InstancedMesh(bTrunkG, bTrunkM, bushCap);
          const bCrownInst = new THREE.InstancedMesh(bCrownG, bCrownM, bushCap);
          bTrunkInst.count = 0;
          bCrownInst.count = 0;
          bTrunkInst.frustumCulled = false;
          bCrownInst.frustumCulled = false;
          bCrownInst.castShadow = true;
          bCrownInst.receiveShadow = true;
          this.bushTrunkInst = bTrunkInst;
          this.bushCrownInst = bCrownInst;
          this.disposables.push(bTrunkG, bTrunkM, bCrownG, bCrownM);
          this.group.add(bTrunkInst, bCrownInst);
        }
        this.lastSnappedTerrainRevision = -1;
      });
    }
  }

  public clear(): void {
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0]!);
    }
    for (const d of this.disposables) safeDispose(d);
    this.disposables.length = 0;
    this.spruceList = [];
    this.broadleafList = [];
    this.bushList = [];
    this.forestImpostorList = [];
    this.grassList = [];
    this.boulderList = [];
    this.spruceTrunkInst = null;
    this.spruceCrownInst = null;
    this.broadleafTrunkInst = null;
    this.broadleafCrownInst = null;
    this.bushTrunkInst = null;
    this.bushCrownInst = null;
    this.forestImpostorInst = null;
    this.grassInst = null;
    this.boulderInst = null;
    this.lastSnappedTerrainRevision = -1;
  }

  public dispose(): void {
    this.clear();
  }
}
