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
import { SHARED_AERIAL_UNIFORMS } from './aerialPerspective.js';
import { loadPolyHavenGltfAsset } from './botanicalAssetLoader.js';

function cHash2(x: number, z: number): number {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * Genuine 3D multi-blade curved meadow grass & wildflower tuft (zero alpha cards -> zero GTAO boxes).
 */
export function createLushGrassClumpGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let cursor = 0;

  const blades = 7;
  for (let b = 0; b < blades; b++) {
    const r1 = cHash2(b * 13.7, 4.1);
    const r2 = cHash2(b * 29.3, 9.7);
    const r3 = cHash2(b * 53.1, 17.3);
    const ang = (b / blades) * Math.PI * 2 + (r1 - 0.5) * 0.5;
    const rad = Math.sqrt(r2) * 0.42;
    const bx = Math.cos(ang) * rad;
    const bz = Math.sin(ang) * rad;

    const leanAng = ang + (r3 - 0.5) * 0.85;
    const lx = Math.cos(leanAng);
    const lz = Math.sin(leanAng);
    const tx = -lz;
    const tz = lx;

    const h = 0.22 + r1 * 0.28;
    const lean = 0.11 + r2 * 0.18;
    const hw = 0.036 + r3 * 0.018;

    const mx = bx + lx * lean * 0.45;
    const mz = bz + lz * lean * 0.45;
    const my = h * 0.56;

    positions.push(
      bx - tx * hw, 0, bz - tz * hw,
      bx + tx * hw, 0, bz + tz * hw,
      mx - tx * hw * 0.58, my, mz - tz * hw * 0.58,
      mx + tx * hw * 0.58, my, mz + tz * hw * 0.58,
      bx + lx * lean, h, bz + lz * lean,
    );
    for (let k = 0; k < 5; k++) normals.push(lx * 0.2, 0.96, lz * 0.2);

    // Organic blade-tip variation (keep clumps natural grass green; wildflowers render as dedicated patches)
    const tip = 0.84 + r3 * 0.28;
    const warmTip = r1 > 0.72 ? 0.08 : 0;
    colors.push(
      0.20, 0.31, 0.12,
      0.20, 0.31, 0.12,
      0.42, 0.60, 0.20,
      0.42, 0.60, 0.20,
      (0.68 + warmTip) * tip, (0.84 + warmTip * 0.3) * tip, 0.30 * tip,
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
 * Genuine 3D arching Swiss woodland fern rosette (7 tapered curved fronds radiating from root crown)
 * that carpets shaded spruce/beech forest floors (100% opaque 3D geometry -> zero GTAO boxes).
 */
export function createWoodlandFernGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let cursor = 0;

  const fronds = 7;
  for (let f = 0; f < fronds; f++) {
    const r1 = cHash2(f * 19.1, 7.3);
    const r2 = cHash2(f * 37.7, 13.9);
    const ang = (f / fronds) * Math.PI * 2 + (r1 - 0.5) * 0.35;
    const dx = Math.cos(ang);
    const dz = Math.sin(ang);
    const tx = -dz;
    const tz = dx;

    const len = 0.58 + r1 * 0.36;
    const peakH = 0.32 + r2 * 0.18;
    const hw = 0.13 + r2 * 0.05;

    // 4-segment arching fern frond profile (base -> rising -> peak -> drooping tip)
    const segs = [
      { f: 0.0, y: 0.02, w: hw * 0.22, c: [0.16, 0.28, 0.11] },
      { f: 0.35, y: peakH * 0.82, w: hw * 0.95, c: [0.24, 0.44, 0.16] },
      { f: 0.72, y: peakH, w: hw * 0.72, c: [0.34, 0.58, 0.20] },
      { f: 1.0, y: peakH * 0.58, w: 0.015, c: [0.46, 0.70, 0.24] },
    ] as const;

    const base = cursor;
    for (let s = 0; s < segs.length; s++) {
      const sg = segs[s]!;
      const px = dx * len * sg.f;
      const pz = dz * len * sg.f;
      positions.push(
        px - tx * sg.w, sg.y, pz - tz * sg.w,
        px + tx * sg.w, sg.y, pz + tz * sg.w,
      );
      normals.push(dx * 0.25, 0.94, dz * 0.25, dx * 0.25, 0.94, dz * 0.25);
      colors.push(sg.c[0], sg.c[1], sg.c[2], sg.c[0], sg.c[1], sg.c[2]);
      cursor += 2;
    }
    for (let s = 0; s < segs.length - 1; s++) {
      const a = base + s * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  return geom;
}

function applyClutterWindTsl(
  material: MeshStandardNodeMaterial,
  uniforms: {
    uTime: ReturnType<typeof uniform<number>>;
    uWindStrength: ReturnType<typeof uniform<number>>;
    uWindDir: ReturnType<typeof uniform<THREE.Vector2>>;
  },
  swayAmt: number,
): void {
  const wave = sin(
    uniforms.uTime
      .mul(float(2.2).add(uniforms.uWindStrength.mul(0.25)))
      .add(positionWorld.x.mul(0.35))
      .add(positionWorld.z.mul(0.35)),
  )
    .mul(0.65)
    .add(
      sin(
        uniforms.uTime
          .mul(4.1)
          .add(positionWorld.x.mul(0.72))
          .sub(positionWorld.z.mul(0.64)),
      ).mul(0.35),
    );
  const h = max(float(0.0), positionLocal.y.sub(0.04));
  const sway = h.mul(h).mul(swayAmt).mul(float(0.35).add(uniforms.uWindStrength.mul(0.16)));

  material.positionNode = vec3(
    positionLocal.x.add(uniforms.uWindDir.x.mul(wave).mul(sway)),
    positionLocal.y,
    positionLocal.z.add(uniforms.uWindDir.y.mul(wave).mul(sway)),
  );

  const cView = normalize(positionWorld.sub(cameraPosition).add(vec3(0.0, 0.00001, 0.0)));
  const back = clamp(dot(cView, normalize(SHARED_AERIAL_UNIFORMS.uAtmoSunDir)), 0.0, 1.0);
  const sss = back.mul(back).mul(back);
  material.emissiveNode = SHARED_AERIAL_UNIFORMS.uAtmoSunColor
    .mul(vec3(0.24, 0.38, 0.12))
    .mul(sss.mul(0.52))
    .mul(smoothstep(0.05, 0.35, positionLocal.y))
    .mul(SHARED_AERIAL_UNIFORMS.uAtmoDaylight);
}

/**
 * Rider-Centered Dynamic GPU Ground-Clutter Ring (44 m radius):
 * Continuously streams lush 3D curved Swiss alpine grass clumps & woodland fern rosettes
 * directly around the rider in 2 GPU draw calls, strictly excluded from asphalt, buildings,
 * water, and intersecting MVT roads, and snapped directly onto the live swissALTI3D mesh.
 */
export class GroundClutterSystem {
  public readonly group = new THREE.Group();
  private readonly windUniforms = {
    uTime: uniform(0.0),
    uWindStrength: uniform(2.0),
    uWindDir: uniform(new THREE.Vector2(1, 0)),
  };

  // Keep WebGL2 / fallback InstancedMesh capacity <= 1000 (1000 * 64B = 64,000B <= 65,536B WebGPU UBO cap!)
  // On WebGPU, ComputeGrassSystem takes over with 24,000-40,000 StorageBuffer instances.
  private readonly maxGrass = 1000;
  private readonly maxFerns = 850;
  private readonly grassInst: THREE.InstancedMesh;
  private fernInst: THREE.InstancedMesh;
  private readonly disposables: Array<{ dispose: () => void }> = [];
  private disposed = false;

  private route: RoutePackage | null = null;
  private lastStreamEast = Number.NaN;
  private lastStreamNorth = Number.NaN;
  private lastTerrainRev = -1;
  private lastMaskCount = -1;

  private readonly dummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();

  constructor() {
    this.group.name = 'SwissGroundClutterGroup';

    const grassGeom = createLushGrassClumpGeometry();
    const grassMat = new MeshStandardNodeMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      roughness: 0.85,
      metalness: 0.0,
    });
    applyClutterWindTsl(grassMat, this.windUniforms, 0.65);
    this.grassInst = new THREE.InstancedMesh(grassGeom, grassMat, this.maxGrass);
    this.grassInst.count = 0;
    this.grassInst.frustumCulled = false;
    this.grassInst.receiveShadow = true;

    const fernGeom = createWoodlandFernGeometry();
    const fernMat = new MeshStandardNodeMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      roughness: 0.82,
      metalness: 0.0,
    });
    applyClutterWindTsl(fernMat, this.windUniforms, 0.32);
    this.fernInst = new THREE.InstancedMesh(fernGeom, fernMat, this.maxFerns);
    this.fernInst.count = 0;
    this.fernInst.frustumCulled = false;
    this.fernInst.receiveShadow = true;
    this.fernInst.castShadow = true;

    this.disposables.push(grassGeom, grassMat, fernGeom, fernMat);
    this.group.add(this.grassInst, this.fernInst);

    // Progressively upgrade procedural ferns to CC0 Poly Haven photogrammetry `fern_02.gltf`
    // paired with its separate PNG alpha mask (glTF diffuse is JPG without alpha).
    void loadPolyHavenGltfAsset(
      '/assets/models/fern_02/fern_02.gltf',
      1.15,
      true,
      '/assets/models/fern_02/textures/fern_02_alpha_1k.png',
    ).then((asset) => {
      if (!asset || !asset.alphaMap || this.disposed) {
        asset?.dispose();
        return;
      }
      const phFernMat = new MeshStandardNodeMaterial({
        map: asset.map,
        normalMap: asset.normalMap,
        roughnessMap: asset.roughnessMap,
        alphaMap: asset.alphaMap,
        alphaTest: 0.42,
        side: THREE.DoubleSide,
        roughness: 0.80,
        metalness: 0.0,
      });
      applyClutterWindTsl(phFernMat, this.windUniforms, 0.30);
      const freshFernInst = new THREE.InstancedMesh(asset.geometry, phFernMat, this.maxFerns);
      freshFernInst.count = 0;
      freshFernInst.frustumCulled = false;
      freshFernInst.receiveShadow = true;
      freshFernInst.castShadow = true;
      this.group.remove(this.fernInst);
      this.group.add(freshFernInst);
      this.fernInst = freshFernInst;
      this.disposables.push(asset, phFernMat);
      // Force re-stream on next updateAroundRider call
      this.lastStreamEast = Number.NaN;
      this.lastStreamNorth = Number.NaN;
    });
  }

  public getInstanceCounts(): { grass: number; ferns: number } {
    return { grass: this.grassInst.count, ferns: this.fernInst.count };
  }

  public setRoute(route: RoutePackage | null): void {
    this.route = route;
    this.lastStreamEast = Number.NaN;
    this.lastStreamNorth = Number.NaN;
    this.grassInst.count = 0;
    this.fernInst.count = 0;
  }

  public shiftOrigin(): void {
    // Force immediate re-stream in the new local coordinate frame
    this.lastStreamEast = Number.NaN;
    this.lastStreamNorth = Number.NaN;
  }

  public updateWind(elapsedSec: number, windSpeedMs: number, windFromDeg: number): void {
    this.windUniforms.uTime.value = elapsedSec;
    this.windUniforms.uWindStrength.value = windSpeedMs;
    const toRad = ((windFromDeg + 180) * Math.PI) / 180;
    this.windUniforms.uWindDir.value.set(Math.sin(toRad), -Math.cos(toRad));
  }

  /**
   * Re-streams grass & woodland ferns around the rider whenever they move > 6.5m
   * or a new terrain/MVT tile finishes loading (zero CPU cost on all other frames!).
   */
  public updateAroundRider(
    riderEast: number,
    riderNorth: number,
    riderStationIdx: number,
    origin: FloatingOrigin,
    terrain: TerrainSystem,
    landcoverMask: SwissLandcoverMask | null,
  ): void {
    if (!this.route) return;
    const tRev = terrain.getHeightRevision();
    const mCount = landcoverMask ? landcoverMask.getLoadedTileCount() : 0;

    if (
      Number.isFinite(this.lastStreamEast) &&
      Math.hypot(riderEast - this.lastStreamEast, riderNorth - this.lastStreamNorth) < 6.5 &&
      tRev === this.lastTerrainRev &&
      mCount === this.lastMaskCount
    ) {
      return;
    }

    this.lastStreamEast = riderEast;
    this.lastStreamNorth = riderNorth;
    this.lastTerrainRev = tRev;
    this.lastMaskCount = mCount;

    const stations = this.route.stations;
    const orig = origin.getOrigin();
    const useMask = landcoverMask !== null && mCount > 0;

    // Collect nearby road segments (±12 stations = ~240m window) for fast O(1) road-corridor exclusion
    const idxLo = Math.max(0, riderStationIdx - 14);
    const idxHi = Math.min(stations.length - 2, riderStationIdx + 14);

    const radiusM = 42.0;
    const stepM = 1.65; // Crisp high-density meadow grid around the rider
    const startE = Math.floor((riderEast - radiusM) / stepM) * stepM;
    const endE = riderEast + radiusM;
    const startN = Math.floor((riderNorth - radiusM) / stepM) * stepM;
    const endN = riderNorth + radiusM;
    const radiusSq = radiusM * radiusM;

    let grassCount = 0;
    let fernCount = 0;
    const dummy = this.dummy;

    for (let gx = startE; gx <= endE; gx += stepM) {
      for (let gn = startN; gn <= endN; gn += stepM) {
        if (grassCount >= this.maxGrass && fernCount >= this.maxFerns) break;

        const r1 = cHash2(gx * 0.73, gn * 0.73);
        const r2 = cHash2(gx * 1.41 + 17.3, gn * 1.41 - 11.9);
        const r3 = cHash2(gx * 2.13 - 5.1, gn * 2.13 + 23.7);

        const e = gx + (r1 - 0.5) * stepM * 0.92;
        const n = gn + (r2 - 0.5) * stepM * 0.92;
        const distSq = (e - riderEast) * (e - riderEast) + (n - riderNorth) * (n - riderNorth);
        if (distSq > radiusSq) continue;

        // Distance fade density so outer edge of 42m ring blends invisibly into PBR meadow turf
        const distNorm = Math.sqrt(distSq) / radiusM;
        if (distNorm > 0.65 && r3 > (1 - distNorm) / 0.35) continue;

        // Exclude asphalt road corridor + shoulders cleanly
        let tooCloseToRoad = false;
        for (let si = idxLo; si <= idxHi; si++) {
          const s0 = stations[si]!;
          const s1 = stations[si + 1]!;
          const abx = s1.east - s0.east;
          const aby = s1.north - s0.north;
          const lenSq = abx * abx + aby * aby;
          const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((e - s0.east) * abx + (n - s0.north) * aby) / lenSq)) : 0;
          const px = s0.east + abx * t;
          const py = s0.north + aby * t;
          const clear = s0.roadWidthM * 0.5 + 1.25;
          if ((e - px) * (e - px) + (n - py) * (n - py) < clear * clear) {
            tooCloseToRoad = true;
            break;
          }
        }
        if (tooCloseToRoad) continue;

        const localX = e - orig.east;
        const localZ = -(n - orig.north);
        const surfY = terrain.sampleHeightAt(localX, localZ);
        if (surfY === null) continue;
        const absEle = orig.elevation + surfY;
        if (absEle > 2300) continue; // Above alpine grassline

        // Check swisstopo MVT landcover bitmask (skip buildings, water, side roads, rock scree!)
        let inForest = false;
        if (useMask) {
          const wgs = lv95ToWGS84({ east: e, north: n, elevation: absEle });
          const bits = landcoverMask!.sampleAtLatLon(wgs.lat, wgs.lon);
          if (bits !== null) {
            if (
              (bits &
                (LANDCOVER_BITS.BUILDING |
                  LANDCOVER_BITS.WATER |
                  LANDCOVER_BITS.ROAD |
                  LANDCOVER_BITS.ROCK_SCREE)) !==
              0
            ) {
              continue;
            }
            inForest = (bits & LANDCOVER_BITS.FOREST) !== 0;
          }
        }

        // Skip very steep cliff faces (> 34 deg) using finite-difference slope check
        const hR = terrain.sampleHeightAt(localX + 1.2, localZ);
        const hF = terrain.sampleHeightAt(localX, localZ + 1.2);
        if (hR !== null && hF !== null) {
          const slope = Math.hypot((hR - surfY) / 1.2, (hF - surfY) / 1.2);
          if (slope > 0.68) continue;
        }

        if (inForest && r3 < 0.36 && fernCount < this.maxFerns) {
          const scale = 0.72 + r1 * 0.78;
          dummy.position.set(localX, surfY - 0.04, localZ);
          dummy.rotation.set(0, r2 * Math.PI * 2, 0);
          dummy.scale.set(scale, scale, scale);
          dummy.updateMatrix();
          this.fernInst.setMatrixAt(fernCount, dummy.matrix);
          this.tmpColor.setHSL(0.28 + (r1 - 0.5) * 0.06, 0.36, 0.58 + r2 * 0.22);
          this.fernInst.setColorAt(fernCount, this.tmpColor);
          fernCount++;
        } else if (grassCount < this.maxGrass) {
          const scale = (0.75 + r1 * 0.75) * (absEle > 1900 ? 0.68 : 1.0);
          dummy.position.set(localX, surfY - 0.03, localZ);
          dummy.rotation.set(0, r2 * Math.PI * 2, 0);
          dummy.scale.set(scale, scale, scale);
          dummy.updateMatrix();
          this.grassInst.setMatrixAt(grassCount, dummy.matrix);
          const hue = inForest ? 0.28 : absEle > 1800 ? 0.19 : 0.24;
          this.tmpColor.setHSL(hue + (r3 - 0.5) * 0.05, 0.26 + r1 * 0.14, inForest ? 0.66 + r2 * 0.18 : 0.80 + r2 * 0.20);
          this.grassInst.setColorAt(grassCount, this.tmpColor);
          grassCount++;
        }
      }
    }

    this.grassInst.count = grassCount;
    this.grassInst.instanceMatrix.needsUpdate = true;
    if (this.grassInst.instanceColor) this.grassInst.instanceColor.needsUpdate = true;

    this.fernInst.count = fernCount;
    this.fernInst.instanceMatrix.needsUpdate = true;
    if (this.fernInst.instanceColor) this.fernInst.instanceColor.needsUpdate = true;
  }

  public clear(): void {
    this.setRoute(null);
  }

  public dispose(): void {
    this.disposed = true;
    this.clear();
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
  }
}
