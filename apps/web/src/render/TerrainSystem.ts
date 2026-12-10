import * as THREE from 'three';
import { FloatingOrigin, wgs84ToLV95 } from '@swiss-cycling/geo';
import { SWISSTOPO_ENDPOINTS } from '@swiss-cycling/shared';
import {
  geodeticTileBounds,
  lonLatToGeodeticTile,
  lonLatToMercatorTileFrac,
  parseQuantizedMesh,
  type GeodeticTileBounds,
} from './quantizedMesh.js';

interface TerrainLayerJson {
  tiles?: string[];
  available?: unknown;
}

interface LoadedTerrainTile {
  key: string;
  z: number;
  x: number;
  y: number;
  mesh: THREE.Mesh;
  texture: THREE.Texture | null;
}

export interface TerrainStatus {
  nearLoaded: number;
  farLoaded: number;
  pending: number;
  error: string | null;
}

const NEAR_ZOOM = 13; // ~1.7 km x 2.4 km high-detail swissALTI3D tiles
const NEAR_RADIUS = 1; // 3x3 grid around rider
const FAR_ZOOM = 11; // ~6.8 km x 9.7 km alpine peak panorama
const FAR_RADIUS = 2; // 5x5 grid (~35 km alpine horizon)

const SWISSIMAGE_NEAR_Z = 15;
const SWISSIMAGE_FAR_Z = 13;

// Average Swiss geoid undulation (ellipsoidal Cesium height -> Swiss orthometric LN02 m ü. M.)
const CESIUM_TO_ORTHO_OFFSET_M = -49.5;

/**
 * Streams real swisstopo Quantized Mesh 1.0 terrain (`ch.swisstopo.terrain.3d`)
 * draped with real `SWISSIMAGE` WMTS aerial orthophotos into Three.js,
 * anchored to our FloatingOrigin with automatic tile disposal.
 */
export class TerrainSystem {
  public readonly group = new THREE.Group();
  private readonly loadedTiles = new Map<string, LoadedTerrainTile>();
  private readonly pendingKeys = new Set<string>();
  private readonly failedKeys = new Set<string>();

  private tileUrlTemplate: string | null = null;
  private layerInitPromise: Promise<void> | null = null;
  private lastCenterNearKey = '';
  private lastError: string | null = null;
  private disposed = false;

  constructor() {
    this.group.name = 'SwisstopoTerrainGroup';
  }

  public getStatus(): TerrainStatus {
    let nearLoaded = 0;
    let farLoaded = 0;
    for (const tile of this.loadedTiles.values()) {
      if (tile.z === NEAR_ZOOM) nearLoaded++;
      else farLoaded++;
    }
    return {
      nearLoaded,
      farLoaded,
      pending: this.pendingKeys.size,
      error: this.lastError,
    };
  }

  /** Shift all loaded terrain tile meshes when FloatingOrigin re-centers */
  public shiftOrigin(delta: { x: number; y: number; z: number }): void {
    for (const tile of this.loadedTiles.values()) {
      tile.mesh.position.x += delta.x;
      tile.mesh.position.y += delta.y;
      tile.mesh.position.z += delta.z;
    }
  }

  public update(lat: number, lon: number, origin: FloatingOrigin): void {
    if (this.disposed) return;

    const nearCenter = lonLatToGeodeticTile(lon, lat, NEAR_ZOOM);
    const centerKey = `${nearCenter.z}/${nearCenter.x}/${nearCenter.y}`;
    if (centerKey === this.lastCenterNearKey) return;
    this.lastCenterNearKey = centerKey;

    void this.ensureLayerInitialized().then(() => {
      if (this.disposed || !this.tileUrlTemplate) return;
      this.syncTileRings(lat, lon, origin);
    });
  }

  public clear(): void {
    for (const tile of this.loadedTiles.values()) {
      this.disposeTile(tile);
    }
    this.loadedTiles.clear();
    this.pendingKeys.clear();
    this.failedKeys.clear();
    this.lastCenterNearKey = '';
  }

  public dispose(): void {
    this.disposed = true;
    this.clear();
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
        this.tileUrlTemplate = tpl.startsWith('http')
          ? tpl
          : new URL(tpl, base).href;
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
    const nearCenter = lonLatToGeodeticTile(lon, lat, NEAR_ZOOM);
    const farCenter = lonLatToGeodeticTile(lon, lat, FAR_ZOOM);

    // Queue near high-res ring first
    for (let dx = -NEAR_RADIUS; dx <= NEAR_RADIUS; dx++) {
      for (let dy = -NEAR_RADIUS; dy <= NEAR_RADIUS; dy++) {
        const x = nearCenter.x + dx;
        const y = nearCenter.y + dy;
        const key = `${NEAR_ZOOM}/${x}/${y}`;
        desiredKeys.add(key);
        if (!this.loadedTiles.has(key) && !this.pendingKeys.has(key) && !this.failedKeys.has(key)) {
          void this.loadTerrainTile(NEAR_ZOOM, x, y, origin, true);
        }
      }
    }

    // Queue far alpine panorama ring
    for (let dx = -FAR_RADIUS; dx <= FAR_RADIUS; dx++) {
      for (let dy = -FAR_RADIUS; dy <= FAR_RADIUS; dy++) {
        const x = farCenter.x + dx;
        const y = farCenter.y + dy;
        const key = `${FAR_ZOOM}/${x}/${y}`;
        desiredKeys.add(key);
        if (!this.loadedTiles.has(key) && !this.pendingKeys.has(key) && !this.failedKeys.has(key)) {
          void this.loadTerrainTile(FAR_ZOOM, x, y, origin, false);
        }
      }
    }

    // Evict out-of-window tiles to cap VRAM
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
    isNear: boolean,
  ): Promise<void> {
    const key = `${z}/${x}/${y}`;
    if (!this.tileUrlTemplate) return;
    this.pendingKeys.add(key);

    const url = this.tileUrlTemplate
      .replace('{z}', String(z))
      .replace('{x}', String(x))
      .replace('{y}', String(y))
      .replace('{version}', '1.0.0');

    try {
      const res = await fetch(url, {
        headers: {
          Accept: 'application/vnd.quantized-mesh,application/octet-stream;q=0.9,*/*;q=0.01',
        },
      });
      if (!res.ok) {
        this.failedKeys.add(key);
        return;
      }

      const buf = await res.arrayBuffer();
      if (this.disposed) return;

      const decoded = parseQuantizedMesh(buf);
      const bounds = geodeticTileBounds(x, y, z);

      // Build Three.js BufferGeometry in FloatingOrigin local coordinates
      const positions = new Float32Array(decoded.vertexCount * 3);
      const uvs = new Float32Array(decoded.vertexCount * 2);

      // Compute exact Mercator UV mapping so SWISSIMAGE tiles align pixel-for-pixel
      const imgZoom = isNear ? SWISSIMAGE_NEAR_Z : SWISSIMAGE_FAR_Z;
      const topLeftM = lonLatToMercatorTileFrac(bounds.westDeg, bounds.northDeg, imgZoom);
      const botRightM = lonLatToMercatorTileFrac(bounds.eastDeg, bounds.southDeg, imgZoom);

      const minTx = Math.floor(topLeftM.tx);
      const maxTx = Math.floor(botRightM.tx);
      const minTy = Math.floor(topLeftM.ty);
      const maxTy = Math.floor(botRightM.ty);
      const spanTx = maxTx - minTx + 1;
      const spanTy = maxTy - minTy + 1;

      // Offset far panorama tiles slightly below near tiles to eliminate seam Z-fighting
      const verticalBias = isNear ? -0.35 : -10.0;
      const localScratch = { x: 0, y: 0, z: 0 };

      for (let i = 0; i < decoded.vertexCount; i++) {
        const u = decoded.uNorm[i]!;
        const v = decoded.vNorm[i]!;
        const lonDeg = bounds.westDeg + u * (bounds.eastDeg - bounds.westDeg);
        const latDeg = bounds.southDeg + v * (bounds.northDeg - bounds.southDeg);
        const orthoH = decoded.heights[i]! + CESIUM_TO_ORTHO_OFFSET_M + verticalBias;

        const lv = wgs84ToLV95({ lat: latDeg, lon: lonDeg, elevation: orthoH });
        origin.lv95ToLocal(lv, localScratch);

        positions[i * 3] = localScratch.x;
        positions[i * 3 + 1] = localScratch.y;
        positions[i * 3 + 2] = localScratch.z;

        const m = lonLatToMercatorTileFrac(lonDeg, latDeg, imgZoom);
        uvs[i * 2] = (m.tx - minTx) / spanTx;
        uvs[i * 2 + 1] = 1 - (m.ty - minTy) / spanTy;
      }

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geometry.setIndex(new THREE.BufferAttribute(decoded.indices, 1));
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();

      const material = new THREE.MeshStandardMaterial({
        color: new THREE.Color(0x6d7d65),
        roughness: 0.94,
        metalness: 0.0,
        polygonOffset: true,
        polygonOffsetFactor: isNear ? 1 : 3,
        polygonOffsetUnits: isNear ? 1 : 4,
      });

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
      };
      this.loadedTiles.set(key, tileRecord);

      // Stream SWISSIMAGE orthophoto asynchronously onto the terrain tile
      void this.attachSwissImageTexture(tileRecord, bounds, imgZoom, minTx, maxTx, minTy, maxTy);
    } catch {
      this.failedKeys.add(key);
    } finally {
      this.pendingKeys.delete(key);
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
  ): Promise<void> {
    const cols = Math.min(6, maxTx - minTx + 1);
    const rows = Math.min(6, maxTy - minTy + 1);
    const tilePx = cols > 3 || rows > 3 ? 128 : 256;

    const canvas = document.createElement('canvas');
    canvas.width = cols * tilePx;
    canvas.height = rows * tilePx;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#5a6b54';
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
              if (!this.disposed && this.loadedTiles.has(tile.key)) {
                ctx.drawImage(img, gx * tilePx, gy * tilePx, tilePx, tilePx);
              }
            })
            .catch(() => {
              // Keep base alpine fill on individual tile miss
            }),
        );
      }
    }

    await Promise.all(loads);
    if (this.disposed || !this.loadedTiles.has(tile.key)) return;

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;

    const mat = tile.mesh.material as THREE.MeshStandardMaterial;
    mat.color.setHex(0xffffff);
    mat.map = tex;
    mat.needsUpdate = true;
    tile.texture = tex;
  }

  private disposeTile(tile: LoadedTerrainTile): void {
    this.group.remove(tile.mesh);
    tile.mesh.geometry.dispose();
    if (tile.texture) tile.texture.dispose();
    (tile.mesh.material as THREE.Material).dispose();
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
