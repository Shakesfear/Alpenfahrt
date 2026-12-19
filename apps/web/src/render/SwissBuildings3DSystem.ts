import * as THREE from 'three';
import { uniform } from 'three/tsl';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { TilesRenderer } from '3d-tiles-renderer';
import { GLTFExtensionsPlugin } from '3d-tiles-renderer/plugins';
import { geodeticToEcef, lv95ToWGS84, type FloatingOrigin } from '@swiss-cycling/geo';
import { SWISSTOPO_ENDPOINTS, type LV95Coordinate } from '@swiss-cycling/shared';
import {
  attachBuildingIdAttribute,
  attachWallBoundsAttribute,
  buildFoundationSkirtGeometry,
} from './buildingFoundation.js';
import {
  createSwissBuildings3DMaterial,
  createSwissFoundationMaterial,
  upgradeSwissBuildingsTexturesToKtx2,
  type SwissBuildingsTslUniforms,
} from './swissBuildingsTsl.js';
import { safeDispose } from './safeDispose.js';

// swisstopo 3D Tiles (`swissBUILDINGS3D`) store orthometric LN02 heights (m ü. M.) directly on WGS84
const SWISS_GEOID_OFFSET_M = 0.0;

export type SwissBuildingsUniforms = SwissBuildingsTslUniforms;

export interface SwissBuildingsStatus {
  loadedTiles: number;
  visibleMeshes: number;
  downloading: number;
}

/**
 * Computes the exact orthonormal 4x4 transformation matrix mapping WGS84 ECEF coordinates
 * (used by swisstopo 3D Tiles `swissBUILDINGS3D`) into our right-handed Y-up FloatingOrigin
 * Swiss LV95 local frame (+X = LV95 East, +Y = Up, -Z = LV95 North / +Z = LV95 South).
 *
 * Uses the exact local LV95 grid tangent vectors in ECEF so Swiss Oblique Mercator meridian
 * convergence (0.6° in Aargau up to 1.8° in Graubünden) is matched exactly, preventing
 * 20–100 m horizontal building drift into roads kilometers away from the route origin.
 */
export function computeEcefToLocalMatrix(originLV95: LV95Coordinate): THREE.Matrix4 {
  const stepM = 100.0;
  const ele = originLV95.elevation + SWISS_GEOID_OFFSET_M;

  const wgsO = lv95ToWGS84(originLV95);
  const wgsE = lv95ToWGS84({
    east: originLV95.east + stepM,
    north: originLV95.north,
    elevation: originLV95.elevation,
  });
  const wgsN = lv95ToWGS84({
    east: originLV95.east,
    north: originLV95.north + stepM,
    elevation: originLV95.elevation,
  });

  const ecefO = geodeticToEcef(wgsO.lat, wgsO.lon, ele);
  const ecefE = geodeticToEcef(wgsE.lat, wgsE.lon, ele);
  const ecefN = geodeticToEcef(wgsN.lat, wgsN.lon, ele);

  // Exact LV95 Grid East (+X), Up (+Y = East × North), and Grid South (+Z = East × Up = -North)
  const eastAxis = new THREE.Vector3(
    ecefE.x - ecefO.x,
    ecefE.y - ecefO.y,
    ecefE.z - ecefO.z,
  ).normalize();
  const northRaw = new THREE.Vector3(
    ecefN.x - ecefO.x,
    ecefN.y - ecefO.y,
    ecefN.z - ecefO.z,
  );
  const upAxis = new THREE.Vector3().crossVectors(eastAxis, northRaw).normalize();
  const southAxis = new THREE.Vector3().crossVectors(eastAxis, upAxis).normalize();

  const rot = new THREE.Matrix4().set(
    eastAxis.x, eastAxis.y, eastAxis.z, 0,
    upAxis.x, upAxis.y, upAxis.z, 0,
    southAxis.x, southAxis.y, southAxis.z, 0,
    0, 0, 0, 1,
  );
  const trans = new THREE.Matrix4().makeTranslation(-ecefO.x, -ecefO.y, -ecefO.z);
  return rot.multiply(trans);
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
  private sharedMaterial: THREE.Material | null = null;
  private foundationMaterial: THREE.Material | null = null;
  private readonly uniforms: SwissBuildingsUniforms = {
    uOriginElevationM: uniform(1500.0),
    uWindowGlow: uniform(0.15),
    uWetness: uniform(0.0),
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

  private syncResolution(
    tiles: TilesRenderer,
    renderer: { getSize: (t: THREE.Vector2) => THREE.Vector2; getPixelRatio: () => number },
  ): void {
    const sz = renderer.getSize(new THREE.Vector2());
    const dpr = renderer.getPixelRatio();
    tiles.setResolution(
      this.buildingsCamera,
      Math.max(1, Math.round(sz.x * dpr)),
      Math.max(1, Math.round(sz.y * dpr)),
    );
  }

  public upgradePbrTexturesToKtx2(): Promise<number> {
    return upgradeSwissBuildingsTexturesToKtx2(this.sharedMaterial);
  }

  public initForOrigin(
    origin: FloatingOrigin,
    camera: THREE.PerspectiveCamera,
    renderer: { getSize: (t: THREE.Vector2) => THREE.Vector2; getPixelRatio: () => number },
  ): void {
    this.clear();
    if (this.disposed) return;

    this.sharedMaterial = createSwissBuildings3DMaterial(this.uniforms);
    void upgradeSwissBuildingsTexturesToKtx2(this.sharedMaterial);
    this.foundationMaterial = createSwissFoundationMaterial(this.uniforms);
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
    tiles.errorTarget = 14;
    tiles.maxDepth = Infinity;
    tiles.lruCache.minSize = 140;
    tiles.lruCache.maxSize = 280;
    tiles.downloadQueue.maxJobs = 12;
    tiles.loadSiblings = false;

    this.syncCullingCamera(camera);
    tiles.setCamera(this.buildingsCamera);
    this.syncResolution(tiles, renderer);

    tiles.addEventListener('load-model', (event: { scene: THREE.Object3D }) => {
      this.loadedTilesCount++;
      event.scene.updateMatrixWorld(true);
      const groupWorld = tiles.group.matrixWorld;
      const fullMat = new THREE.Matrix4();
      const upLocal = new THREE.Vector3();
      const foundationMeshes: Array<{ parent: THREE.Object3D; mesh: THREE.Mesh }> = [];

      event.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          attachBuildingIdAttribute(obj.geometry, this.loadedTilesCount);

          // Compute exact local up vector for wall-panel bounds & downhill foundation plinths
          fullMat.multiplyMatrices(groupWorld, obj.matrixWorld);
          const e = fullMat.elements;
          upLocal.set(e[1]!, e[5]!, e[9]!).normalize();

          const origGeom = obj.geometry;
          const boundedGeom = attachWallBoundsAttribute(origGeom, upLocal);
          if (boundedGeom !== origGeom) {
            origGeom.dispose();
            obj.geometry = boundedGeom;
          }

          obj.material = this.sharedMaterial!;
          obj.castShadow = true;
          obj.receiveShadow = true;
          this.visibleMeshesCount++;

          // Anchor downhill hillside corners with a deep 14m textured Swiss cellar foundation plinth (Sockelgeschoss)
          const skirtGeom = buildFoundationSkirtGeometry(obj.geometry, upLocal, 14.0);
          if (skirtGeom && this.foundationMaterial) {
            const skirtMesh = new THREE.Mesh(skirtGeom, this.foundationMaterial);
            skirtMesh.name = 'swiss_foundation_plinth';
            skirtMesh.castShadow = false;
            skirtMesh.receiveShadow = false;
            skirtMesh.frustumCulled = true;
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
    this.buildingsCamera.far = 1250;
    this.buildingsCamera.updateProjectionMatrix();
    this.buildingsCamera.position.copy(camera.position);
    this.buildingsCamera.quaternion.copy(camera.quaternion);
    this.buildingsCamera.scale.copy(camera.scale);
    this.buildingsCamera.updateMatrixWorld(true);
    this.buildingsCamera.matrixWorldInverse.copy(this.buildingsCamera.matrixWorld).invert();
  }

  public resize(
    camera: THREE.PerspectiveCamera,
    renderer: { getSize: (t: THREE.Vector2) => THREE.Vector2; getPixelRatio: () => number },
  ): void {
    if (this.tilesRenderer) {
      this.syncCullingCamera(camera);
      this.syncResolution(this.tilesRenderer, renderer);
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
      safeDispose(this.tilesRenderer);
      this.tilesRenderer = null;
    }
    if (this.dracoLoader) {
      safeDispose(this.dracoLoader);
      this.dracoLoader = null;
    }
    if (this.sharedMaterial) {
      const fn = this.sharedMaterial.userData?.['disposeTextures'];
      if (typeof fn === 'function') fn();
      safeDispose(this.sharedMaterial);
      this.sharedMaterial = null;
    }
    if (this.foundationMaterial) {
      safeDispose(this.foundationMaterial);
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
