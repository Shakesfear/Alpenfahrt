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

      // 3. Dense Near-Field Hero Botanical Forests (6m - 108m, driven by REAL swisstopo MVT forest polygons!)
      if (ele < 2080 && s.structure !== 'bridge') {
        const fallbackDensity = ele < 1650 ? 0.80 : ele < 1880 ? 0.50 : 0.22;
        for (const side of [-1, 1]) {
          const treesPerSide = useMask ? 7 : 3;
          for (let t = 0; t < treesPerSide; t++) {
            const th = hash(i * 31.7 + side * 73.1 + t * 149.3);
            const th2 = hash(i * 107.3 + side * 41.9 + t * 29.7);
            const th3 = hash(i * 59.3 + side * 13.7 + t * 83.1);

            const latOff = hw + 5.8 + Math.pow(th2, 1.12) * 102;
            const alongJit = (th3 - 0.5) * route.stationSpacingM * 0.9;
            const tx = c.x + r.x * latOff * side + r.z * alongJit;
            const tz = c.z + r.z * latOff * side - r.x * alongJit;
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
              const openValleyTreeChance = ele < 1350 ? 0.08 : 0.025;
              if (!inRealForest && th > openValleyTreeChance) continue;
              if (inRealForest && th > 0.96) continue;
            } else if (i % 2 !== 0 || th > fallbackDensity) {
              continue;
            }

            const tiltX = (th - 0.5) * 0.07;
            const tiltZ = (th3 - 0.5) * 0.07;
            const isBroadleaf = ele < 1380 && th3 < 0.36;
            if (isBroadleaf) {
              const scale = 0.85 + th * 0.85;
              // Subtle botanical tint multiplier preserving the 512px beech leaf texture's natural hues
              const tint = new THREE.Color().setHSL(0.27 + (th2 - 0.5) * 0.06, 0.24, 0.72 + th3 * 0.22);
              broadleafList.push({ x: tx, y: ty, z: tz, s: scale, rot: th2 * Math.PI * 2, tiltX, tiltZ, tint });
            } else {
              const isLarch = ele > 1420 && th3 > 0.72;
              const scale = (0.76 + th * 1.22) * (ele > 1800 ? 0.68 : 1.0);
              const tint = isLarch
                ? new THREE.Color().setHSL(0.20 + th2 * 0.05, 0.44, 0.76 + th3 * 0.18)
                : new THREE.Color().setHSL(0.35 + (th2 - 0.5) * 0.05, 0.24, 0.68 + th3 * 0.24);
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
    this.forestImpostorList = forestImpostorList;
    this.grassList = grassList;
    this.boulderList = boulderList;

    const dummy = new THREE.Object3D();
    // Initial scale=0 until snapped to exact swissALTI3D terrain height (prevents any floating)
    dummy.scale.set(0, 0, 0);
    dummy.updateMatrix();

    const treeTex = createBotanicalTreeTextures();
    this.disposables.push(treeTex);

    // Emit Botanical 3D Norway Spruce & Alpine Larch InstancedMeshes
    if (spruceList.length > 0) {
      const trunkGeom = createBotanicalSpruceTrunkGeometry();
      const trunkMat = new THREE.MeshStandardMaterial({
        map: treeTex.barkAlbedo,
        normalMap: treeTex.barkNormal,
        normalScale: new THREE.Vector2(1.2, 1.2),
        color: 0xb89e8a,
        roughness: 0.94,
      });
      applyAerialPerspectiveToMaterial(trunkMat, 'spruce-trunk-pbr');

      const crownGeom = createBotanicalSpruceCrownGeometry();
      const crownMat = new THREE.MeshStandardMaterial({
        map: treeTex.spruceBoughAlbedo,
        vertexColors: true,
        alphaTest: 0.42,
        side: THREE.DoubleSide,
        roughness: 0.84,
        metalness: 0.0,
      });
      applyWindSwayShader(crownMat, this.windUniforms, 0.0022, 1.5, 0.48, 7.2);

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
      trunkInst.castShadow = true;
      trunkInst.receiveShadow = true;
      crownInst.castShadow = true;
      crownInst.receiveShadow = true;

      this.spruceTrunkInst = trunkInst;
      this.spruceCrownInst = crownInst;
      this.disposables.push(trunkGeom, trunkMat, crownGeom, crownMat);
      this.group.add(trunkInst, crownInst);
    }

    // Emit Multi-Forked Botanical Swiss Beech / Maple InstancedMeshes
    if (broadleafList.length > 0) {
      const trunkGeom = createBotanicalBeechTrunkGeometry();
      const trunkMat = new THREE.MeshStandardMaterial({
        map: treeTex.barkAlbedo,
        normalMap: treeTex.barkNormal,
        normalScale: new THREE.Vector2(0.95, 0.95),
        color: 0xc2b9ae, // Authentic silver-grey European beech bark
        roughness: 0.92,
      });
      applyAerialPerspectiveToMaterial(trunkMat, 'beech-trunk-pbr');

      const crownGeom = createBotanicalBeechCrownGeometry();
      const crownMat = new THREE.MeshStandardMaterial({
        map: treeTex.beechSprayAlbedo,
        vertexColors: true,
        alphaTest: 0.44,
        side: THREE.DoubleSide,
        roughness: 0.82,
        metalness: 0.0,
      });
      applyWindSwayShader(crownMat, this.windUniforms, 0.0028, 2.2, 0.56, 5.8);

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
      trunkInst.castShadow = true;
      trunkInst.receiveShadow = true;
      crownInst.castShadow = true;
      crownInst.receiveShadow = true;

      this.broadleafTrunkInst = trunkInst;
      this.broadleafCrownInst = crownInst;
      this.disposables.push(trunkGeom, trunkMat, crownGeom, crownMat);
      this.group.add(trunkInst, crownInst);
    }

    // Emit Genuine 3D Tapered Roadside Alpine Grass Clumps (zero alpha cards -> zero GTAO boxes!)
    if (grassList.length > 0) {
      const grassGeom = createGrassTuftGeometry();
      const grassMat = new THREE.MeshStandardMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
        roughness: 0.86,
        metalness: 0.0,
      });
      applyWindSwayShader(grassMat, this.windUniforms, 0.16, 0.05, 0.62, 0.34);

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
      this.disposables.push(grassGeom, grassMat);
      this.group.add(grassInst);
    }

    // Emit Dense 5-Tree Hillside Forest Groves (1 single opaque 3D InstancedMesh draw call!)
    if (forestImpostorList.length > 0) {
      const impGeom = createDenseForestGroveGeometry();
      const impMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.90,
        metalness: 0.0,
      });
      applyWindSwayShader(impMat, this.windUniforms, 0.0008, 2.0, 0.28, 10.0);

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
