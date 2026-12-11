import * as THREE from 'three';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { TilesRenderer } from '3d-tiles-renderer';
import { GLTFExtensionsPlugin } from '3d-tiles-renderer/plugins';
import { geodeticToEcef, lv95ToWGS84, type FloatingOrigin } from '@swiss-cycling/geo';
import { SWISSTOPO_ENDPOINTS, type LV95Coordinate } from '@swiss-cycling/shared';
import {
  attachBuildingIdAttribute,
  buildFoundationSkirtGeometry,
} from './buildingFoundation.js';

const DEG2RAD = Math.PI / 180;
// swisstopo 3D Tiles (`swissBUILDINGS3D`) store orthometric LN02 heights (m ü. M.) directly on WGS84
const SWISS_GEOID_OFFSET_M = 0.0;

export interface SwissBuildingsUniforms {
  uOriginElevationM: { value: number };
  uWindowGlow: { value: number };
  uWetness: { value: number };
}

export interface SwissBuildingsStatus {
  loadedTiles: number;
  visibleMeshes: number;
  downloading: number;
}

/**
 * Computes the exact orthonormal 4x4 transformation matrix mapping WGS84 ECEF coordinates
 * (used by swisstopo 3D Tiles `swissBUILDINGS3D`) into our right-handed Y-up FloatingOrigin
 * local ENU frame (+X = East, +Y = Up, -Z = North / +Z = South).
 */
export function computeEcefToLocalMatrix(originLV95: LV95Coordinate): THREE.Matrix4 {
  const wgs = lv95ToWGS84(originLV95);
  const phi = wgs.lat * DEG2RAD;
  const lam = wgs.lon * DEG2RAD;
  const ecefOrigin = geodeticToEcef(wgs.lat, wgs.lon, originLV95.elevation + SWISS_GEOID_OFFSET_M);

  const sinP = Math.sin(phi);
  const cosP = Math.cos(phi);
  const sinL = Math.sin(lam);
  const cosL = Math.cos(lam);

  // Local ENU (+X=East, +Y=Up, +Z=South=-North) basis rows in ECEF:
  const ex = -sinL,
    ey = cosL,
    ez = 0;
  const ux = cosP * cosL,
    uy = cosP * sinL,
    uz = sinP;
  const sx = sinP * cosL,
    sy = sinP * sinL,
    sz = -cosP;

  // Rotation matrix R (rows = e, u, s) applied to (P - O)
  const rot = new THREE.Matrix4().set(
    ex, ey, ez, 0,
    ux, uy, uz, 0,
    sx, sy, sz, 0,
    0, 0, 0, 1,
  );
  const trans = new THREE.Matrix4().makeTranslation(
    -ecefOrigin.x,
    -ecefOrigin.y,
    -ecefOrigin.z,
  );
  return rot.multiply(trans);
}

/**
 * World-space Triplanar Swiss Architectural PBR Material applied to real `swissBUILDINGS3D` meshes.
 * Requires zero UVs: classifies pitched roofs vs. flat roofs vs. walls directly from world normals,
 * chooses Swiss chalet timber / village plaster / alpine stone by elevation & building hash,
 * and renders reflective shuttered windows with warm evening interior glow.
 */
function createSwissBuildings3DMaterial(
  uniforms: SwissBuildingsUniforms,
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.85,
    metalness: 0.04,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms['uOriginElevationM'] = uniforms.uOriginElevationM;
    shader.uniforms['uWindowGlow'] = uniforms.uWindowGlow;
    shader.uniforms['uWetness'] = uniforms.uWetness;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aBldgId;
        varying vec3 vBldgWorldPos;
        varying vec3 vBldgWorldNormal;
        varying float vBldgId;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec4 bldgWp = modelMatrix * vec4(transformed, 1.0);
        vBldgWorldPos = bldgWp.xyz;
        vBldgWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        vBldgId = aBldgId;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uOriginElevationM;
        uniform float uWindowGlow;
        uniform float uWetness;
        varying vec3 vBldgWorldPos;
        varying vec3 vBldgWorldNormal;
        varying float vBldgId;

        float bHash21(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }
        float bNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(bHash21(i), bHash21(i + vec2(1.0, 0.0)), u.x),
            mix(bHash21(i + vec2(0.0, 1.0)), bHash21(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 wn = normalize(vBldgWorldNormal);
        float absEle = uOriginElevationM + vBldgWorldPos.y;
        // Exact per-building cohesive style seed (zero split roofs or split facades!)
        float bId = floor(vBldgId + 0.5);
        vec2 bCell = vec2(mod(bId, 257.0), floor(bId / 257.0) + 1.0);
        float bSeed = bHash21(bCell + vec2(3.17, 11.43));
        float bSeed2 = bHash21(bCell + vec2(19.3, 7.1));

        float isRoof = smoothstep(0.24, 0.42, abs(wn.y));
        float isFlatRoof = smoothstep(0.95, 0.99, abs(wn.y));
        float windowMask = 0.0;
        float litMask = 0.0;

        if (isRoof > 0.5) {
          // Swiss Roof Tiles (predominantly warm clay terracotta in valleys, alpine slate higher up)
          vec2 roofUv = vBldgWorldPos.xz * 2.2;
          float row = floor(roofUv.y);
          float stagger = mod(row, 2.0) * 0.5;
          vec2 tileF = fract(vec2(roofUv.x + stagger, roofUv.y));
          float seam = smoothstep(0.0, 0.08, tileF.x) * smoothstep(0.0, 0.12, tileF.y);
          float tileVar = (bHash21(floor(vec2(roofUv.x + stagger, row))) - 0.5) * 0.12;

          bool useSlate = absEle > 1280.0 || bSeed > 0.72;
          vec3 terraCol = vec3(0.55, 0.25, 0.16) + vec3(tileVar * 0.7, tileVar * 0.3, tileVar * 0.2);
          vec3 slateCol = vec3(0.23, 0.25, 0.28) + vec3(tileVar * 0.45);
          vec3 flatCol = vec3(0.38, 0.40, 0.42) * (0.9 + 0.2 * bNoise(vBldgWorldPos.xz * 1.8));
          vec3 pitchedCol = (useSlate ? slateCol : terraCol) * (0.76 + 0.24 * seam);
          diffuseColor.rgb = mix(pitchedCol, flatCol, isFlatRoof);
        } else {
          // Triplanar Wall UV (meters along wall horizontally, meters vertically)
          float wallU = abs(wn.x) > abs(wn.z) ? vBldgWorldPos.z : vBldgWorldPos.x;
          float wallV = vBldgWorldPos.y;
          float plasterGrain = (bNoise(vec2(wallU, wallV) * 3.5) - 0.5) * 0.08;

          // Classify Swiss Facade Material: Alpine Timber Chalet vs. Village Stucco vs. Stone
          bool isAlpineTimber = (absEle > 1050.0 && bSeed < 0.62) || bSeed < 0.26;
          bool isStone = absEle > 1850.0 && bSeed > 0.6;

          vec3 wallCol;
          if (isStone) {
            float sRow = floor(wallV * 2.6);
            float sCol = floor(wallU * 1.4 + mod(sRow, 2.0) * 0.5);
            float mortar = smoothstep(0.0, 0.09, fract(wallV * 2.6)) * smoothstep(0.0, 0.08, fract(wallU * 1.4 + mod(sRow, 2.0) * 0.5));
            float sv = 0.42 + bHash21(vec2(sCol, sRow)) * 0.18;
            wallCol = vec3(sv + 0.02, sv + 0.01, sv) * (0.65 + 0.35 * mortar);
          } else if (isAlpineTimber) {
            // Horizontal dark weathered Swiss larch planks
            float plankIdx = floor(wallV * 4.4);
            float plankF = fract(wallV * 4.4);
            float groove = smoothstep(0.0, 0.14, plankF);
            float pv = (bHash21(vec2(plankIdx, bSeed * 17.0)) - 0.5) * 0.08;
            vec3 woodCol = vec3(0.34 + pv, 0.22 + pv * 0.7, 0.13 + pv * 0.5) * (0.62 + 0.38 * groove);
            // Lighter cream lime-plaster ground stories on lower band
            float groundPlaster = 1.0 - smoothstep(2.6, 3.2, mod(wallV + 500.0, 9.0));
            vec3 plasterCol = vec3(0.86, 0.83, 0.77) + plasterGrain;
            wallCol = mix(woodCol, plasterCol, groundPlaster * 0.45);
          } else {
            // Classic Swiss village plaster (warm white, cream, soft ochre, pale terracotta)
            vec3 tintA = vec3(0.90, 0.87, 0.81);
            vec3 tintB = vec3(0.86, 0.79, 0.66);
            vec3 tintC = vec3(0.84, 0.74, 0.67);
            wallCol = mix(tintA, bSeed2 > 0.5 ? tintB : tintC, bSeed2 * 0.65) + plasterGrain;
          }

          // Procedural Swiss Shuttered Windows (2.7m horizontal bay x 3.0m floor height)
          vec2 bay = vec2(wallU / 2.7, wallV / 3.0);
          vec2 bayId = floor(bay);
          vec2 bayF = fract(bay);

          // Window opening centered in bay
          float inWinX = step(0.32, bayF.x) * step(bayF.x, 0.68);
          float inWinY = step(0.30, bayF.y) * step(bayF.y, 0.76);
          float inFrameX = step(0.28, bayF.x) * step(bayF.x, 0.72);
          float inFrameY = step(0.26, bayF.y) * step(bayF.y, 0.80);
          float inShutterL = step(0.16, bayF.x) * step(bayF.x, 0.28) * inWinY;
          float inShutterR = step(0.72, bayF.x) * step(bayF.x, 0.84) * inWinY;

          float winPresence = step(0.18, bHash21(bayId + bCell * 3.1));
          windowMask = inWinX * inWinY * winPresence;
          float frameMask = max(0.0, inFrameX * inFrameY - inWinX * inWinY) * winPresence;
          float shutterMask = max(inShutterL, inShutterR) * winPresence * (isStone ? 0.4 : 1.0);

          // Classic white Swiss muntin crossbars inside window glass
          float muntin = (step(0.475, bayF.x) * step(bayF.x, 0.525) + step(0.51, bayF.y) * step(bayF.y, 0.55)) * windowMask;
          muntin = clamp(muntin, 0.0, 1.0);
          windowMask *= (1.0 - muntin);

          vec3 shutterCol = isAlpineTimber ? vec3(0.10, 0.28, 0.16) : (bSeed2 > 0.5 ? vec3(0.46, 0.12, 0.12) : vec3(0.18, 0.24, 0.30));
          vec3 trimCol = vec3(0.93, 0.92, 0.89);

          // Fake interior depth gradient on glass pane
          float roomRand = bHash21(bayId * 7.3 + bCell);
          vec3 glassCol = mix(vec3(0.09, 0.14, 0.20), vec3(0.22, 0.26, 0.30), bayF.y) * (0.75 + 0.5 * roomRand);
          litMask = windowMask * step(0.42, roomRand);

          wallCol = mix(wallCol, shutterCol, shutterMask);
          wallCol = mix(wallCol, trimCol, clamp(frameMask + muntin, 0.0, 1.0));
          wallCol = mix(wallCol, glassCol, windowMask);
          diffuseColor.rgb = wallCol;
        }

        // Wet surface darkening in rain
        diffuseColor.rgb *= mix(1.0, 0.78, uWetness * (1.0 - windowMask));`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // Window glass is crisp & reflective (picks up PMREM alpine sky IBL!)
        roughnessFactor = mix(roughnessFactor, 0.08, windowMask);
        roughnessFactor = mix(roughnessFactor, 0.45, uWetness * 0.65);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += vec3(1.0, 0.74, 0.38) * litMask * uWindowGlow;`,
      );
  };
  mat.customProgramCacheKey = () => 'swiss-buildings-3d-triplanar-v2';
  return mat;
}

/**
 * Streams official swisstopo `ch.swisstopo.swissbuildings3d.3d` OGC 3D Tiles 1.1
 * (exact real-world footprints, roofs, dormers, churches & chalets across all of Switzerland)
 * with zero rate limits, aligned via exact ECEF -> FloatingOrigin ENU transformation.
 */
export class SwissBuildings3DSystem {
  public readonly group = new THREE.Group();
  private tilesRenderer: TilesRenderer | null = null;
  private dracoLoader: DRACOLoader | null = null;
  /**
   * Dedicated culling camera synced to the main camera each frame, with a 2.6 km far plane
   * so `TilesRenderer` streams ONLY buildings within 2.6 km of the rider instead of filling
   * its LRU cache with distant tiles across the 75 km mountain horizon.
   */
  private readonly buildingsCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2600);
  private sharedMaterial: THREE.MeshStandardMaterial | null = null;
  private foundationMaterial: THREE.MeshStandardMaterial | null = null;
  private readonly uniforms: SwissBuildingsUniforms = {
    uOriginElevationM: { value: 1500 },
    uWindowGlow: { value: 0.15 },
    uWetness: { value: 0 },
  };
  private loadedTilesCount = 0;
  private visibleMeshesCount = 0;
  private disposed = false;

  constructor() {
    this.group.name = 'SwissBuildings3DGroup';
  }

  public getStatus(): SwissBuildingsStatus {
    const downloading =
      (this.tilesRenderer as unknown as { stats?: { downloading?: number } } | null)?.stats
        ?.downloading ?? 0;
    return {
      loadedTiles: this.loadedTilesCount,
      visibleMeshes: this.visibleMeshesCount,
      downloading,
    };
  }

  public initForOrigin(
    origin: FloatingOrigin,
    camera: THREE.PerspectiveCamera,
    renderer: THREE.WebGLRenderer,
  ): void {
    this.clear();
    if (this.disposed) return;

    this.sharedMaterial = createSwissBuildings3DMaterial(this.uniforms);
    this.foundationMaterial = new THREE.MeshStandardMaterial({
      color: 0x706c64,
      roughness: 0.94,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    const dracoLoader = new DRACOLoader();
    dracoLoader.setDecoderPath('/draco/');
    this.dracoLoader = dracoLoader;

    const tiles = new TilesRenderer(SWISSTOPO_ENDPOINTS.buildings3dTiles);
    // swisstopo swissBUILDINGS3D .b3dm payloads use Draco compression + Cesium RTC centers
    tiles.registerPlugin(
      new GLTFExtensionsPlugin({
        dracoLoader,
        rtc: true,
        metadata: true,
        autoDispose: false,
      }),
    );

    // Tune screen-space error & LRU memory budget for crisp village buildings at 60 FPS
    // Note: swisstopo sb3_0 (swissBUILDINGS3D 3.0) nests sub-tilesets 16–20 levels deep before
    // leaf .b3dm files, so maxDepth MUST remain Infinity (default) rather than capping at 16.
    tiles.errorTarget = 8;
    tiles.maxDepth = Infinity;
    tiles.lruCache.minSize = 300;
    tiles.lruCache.maxSize = 800;
    tiles.downloadQueue.maxJobs = 12;
    tiles.loadSiblings = false;

    this.syncCullingCamera(camera);
    tiles.setCamera(this.buildingsCamera);
    tiles.setResolutionFromRenderer(this.buildingsCamera, renderer);

    tiles.addEventListener('load-model', (event: { scene: THREE.Object3D }) => {
      this.loadedTilesCount++;
      event.scene.updateMatrixWorld(true);
      const groupWorld = tiles.group.matrixWorld;
      const fullMat = new THREE.Matrix4();
      const upLocal = new THREE.Vector3();
      const foundationMeshes: Array<{ parent: THREE.Object3D; mesh: THREE.Mesh }> = [];

      event.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          if (!obj.geometry.attributes['normal']) {
            obj.geometry.computeVertexNormals();
          }
          attachBuildingIdAttribute(obj.geometry, this.loadedTilesCount);
          obj.material = this.sharedMaterial!;
          obj.castShadow = true;
          obj.receiveShadow = true;
          this.visibleMeshesCount++;

          // Anchor downhill hillside corners with a 4.8m Swiss cellar foundation plinth (Sockelgeschoss)
          fullMat.multiplyMatrices(groupWorld, obj.matrixWorld);
          const e = fullMat.elements;
          upLocal.set(e[1]!, e[5]!, e[9]!).normalize();
          const skirtGeom = buildFoundationSkirtGeometry(obj.geometry, upLocal, 4.8);
          if (skirtGeom && this.foundationMaterial) {
            const skirtMesh = new THREE.Mesh(skirtGeom, this.foundationMaterial);
            skirtMesh.name = 'swiss_foundation_plinth';
            skirtMesh.castShadow = true;
            skirtMesh.receiveShadow = true;
            skirtMesh.frustumCulled = false;
            foundationMeshes.push({ parent: obj, mesh: skirtMesh });
          }
        }
      });

      for (const item of foundationMeshes) {
        item.parent.add(item.mesh);
      }
    });

    tiles.addEventListener('dispose-model', (event: { scene: THREE.Object3D }) => {
      this.loadedTilesCount = Math.max(0, this.loadedTilesCount - 1);
      event.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          if (obj.name === 'swiss_foundation_plinth') {
            obj.geometry.dispose();
          } else {
            this.visibleMeshesCount = Math.max(0, this.visibleMeshesCount - 1);
          }
        }
      });
    });

    this.tilesRenderer = tiles;
    this.group.add(tiles.group);
    this.syncOrigin(origin);
  }

  /** Re-align ECEF -> Local ENU transform whenever route starts or FloatingOrigin re-centers */
  public syncOrigin(origin: FloatingOrigin): void {
    if (!this.tilesRenderer) return;
    const orig = origin.getOrigin();
    this.uniforms.uOriginElevationM.value = orig.elevation;

    const ecefToLocal = computeEcefToLocalMatrix(orig);
    this.tilesRenderer.group.matrixAutoUpdate = false;
    this.tilesRenderer.group.matrix.copy(ecefToLocal);
    this.tilesRenderer.group.matrixWorldNeedsUpdate = true;
    this.group.updateMatrixWorld(true);
  }

  private syncCullingCamera(camera: THREE.PerspectiveCamera): void {
    camera.updateMatrixWorld();
    this.buildingsCamera.fov = camera.fov;
    this.buildingsCamera.aspect = camera.aspect;
    this.buildingsCamera.near = Math.max(0.5, camera.near);
    this.buildingsCamera.far = 2600;
    this.buildingsCamera.updateProjectionMatrix();
    this.buildingsCamera.position.copy(camera.position);
    this.buildingsCamera.quaternion.copy(camera.quaternion);
    this.buildingsCamera.scale.copy(camera.scale);
    this.buildingsCamera.updateMatrixWorld(true);
    this.buildingsCamera.matrixWorldInverse.copy(this.buildingsCamera.matrixWorld).invert();
  }

  public resize(camera: THREE.PerspectiveCamera, renderer: THREE.WebGLRenderer): void {
    if (this.tilesRenderer) {
      this.syncCullingCamera(camera);
      this.tilesRenderer.setResolutionFromRenderer(this.buildingsCamera, renderer);
    }
  }

  public update(
    camera: THREE.PerspectiveCamera,
    timeOfDayHours: number,
    fogDensity: number,
    wetness: number,
  ): void {
    if (!this.tilesRenderer) return;

    const isEvening = timeOfDayHours > 18.0 || timeOfDayHours < 7.0;
    const duskStrength = isEvening
      ? timeOfDayHours > 18.0
        ? Math.min(1, (timeOfDayHours - 18.0) / 1.4)
        : Math.min(1, (7.0 - timeOfDayHours) / 1.4)
      : 0;
    this.uniforms.uWindowGlow.value = Math.max(duskStrength * 2.1, fogDensity * 0.65);
    this.uniforms.uWetness.value = Math.max(0, Math.min(1, wetness));

    this.syncCullingCamera(camera);
    this.tilesRenderer.update();
  }

  public clear(): void {
    if (this.tilesRenderer) {
      this.group.remove(this.tilesRenderer.group);
      this.tilesRenderer.dispose();
      this.tilesRenderer = null;
    }
    if (this.dracoLoader) {
      this.dracoLoader.dispose();
      this.dracoLoader = null;
    }
    if (this.sharedMaterial) {
      this.sharedMaterial.dispose();
      this.sharedMaterial = null;
    }
    if (this.foundationMaterial) {
      this.foundationMaterial.dispose();
      this.foundationMaterial = null;
    }
    this.loadedTilesCount = 0;
    this.visibleMeshesCount = 0;
  }

  public dispose(): void {
    this.disposed = true;
    this.clear();
  }
}
