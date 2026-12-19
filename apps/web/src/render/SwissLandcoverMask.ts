import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { wgs84ToLV95 } from '@swiss-cycling/geo';
import type { RoutePackage } from '@swiss-cycling/shared';
import { lonLatToMercatorTileFrac } from './quantizedMesh.js';
import { extractMvtWaterPolygons } from './waterGeometry.js';

export const LANDCOVER_BITS = {
  FOREST: 0x01,
  WATER: 0x02,
  BUILDING: 0x04,
  ROCK_SCREE: 0x08,
  ROAD: 0x10,
} as const;

export interface WaterPolygonLV95 {
  /** Outer ring vertices in Swiss LV95 [east, north] */
  ringLV95: Array<[number, number]>;
  /** Interior island holes in Swiss LV95 [east, north] */
  holesLV95: Array<Array<[number, number]>>;
  /** swisstopo MVT water class ('lake', 'river', etc.) */
  waterClass: string;
  centroidEast: number;
  centroidNorth: number;
}

export type NetworkRoadClass =
  | 'motorway'
  | 'trunk'
  | 'primary'
  | 'secondary'
  | 'tertiary'
  | 'minor'
  | 'service'
  | 'cycleway'
  | 'track'
  | 'path';

export interface RoadNetworkPolyline {
  roadClass: NetworkRoadClass;
  widthM: number;
  isMajor: boolean;
  /** Polyline vertices in Swiss LV95 [east, north] */
  pointsLV95: Array<[number, number]>;
}

const ROAD_CLASS_SPEC: Record<NetworkRoadClass, { widthM: number; isMajor: boolean }> = {
  motorway: { widthM: 9.2, isMajor: true },
  trunk: { widthM: 8.0, isMajor: true },
  primary: { widthM: 6.8, isMajor: true },
  secondary: { widthM: 6.0, isMajor: true },
  tertiary: { widthM: 5.4, isMajor: true },
  minor: { widthM: 4.3, isMajor: false },
  service: { widthM: 3.4, isMajor: false },
  cycleway: { widthM: 2.6, isMajor: false },
  track: { widthM: 3.1, isMajor: false },
  path: { widthM: 2.8, isMajor: false },
};

const ROAD_CLASS_BY_CODE: readonly NetworkRoadClass[] = [
  'motorway',
  'trunk',
  'primary',
  'secondary',
  'tertiary',
  'minor',
  'service',
  'cycleway',
  'track',
  'path',
];

const ARV1_MAGIC = 0x41525631; // "ARV1"
const MVT_ZOOM = 14; // Official swisstopo base.vt maxzoom (~2.4km x 2.4km per tile)
const MASK_SIZE = 256; // ~9m/pixel classification grid

function mercatorTilePixelToWGS84(
  tileX: number,
  tileY: number,
  z: number,
  px: number,
  py: number,
  extent: number,
): { lat: number; lon: number } {
  const n = Math.pow(2, z);
  const tx = tileX + px / extent;
  const ty = tileY + py / extent;
  const lon = (tx / n) * 360 - 180;
  const mercN = Math.PI - (2 * Math.PI * ty) / n;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(mercN) - Math.exp(-mercN)));
  return { lat, lon };
}

/**
 * Rasterizes official swisstopo Mapbox Vector Tiles (`ch.swisstopo.base.vt` z=14)
 * into ultra-fast O(1) 256x256 bitmasks per tile AND extracts real lake/river polygons
 * for the animated alpine WaterSystem.
 */
export class SwissLandcoverMask {
  private readonly tileMasks = new Map<string, Uint8Array>();
  private readonly waterPolygons: WaterPolygonLV95[] = [];
  private readonly roadPolylines: RoadNetworkPolyline[] = [];
  private loadGeneration = 0;
  private abortController = new AbortController();

  public getLoadedTileCount(): number {
    return this.tileMasks.size;
  }

  public getWaterPolygons(): readonly WaterPolygonLV95[] {
    return this.waterPolygons;
  }

  public getRoadPolylines(): readonly RoadNetworkPolyline[] {
    return this.roadPolylines;
  }

  public clear(): void {
    this.loadGeneration++;
    this.abortController.abort();
    this.abortController = new AbortController();
    this.resetData();
  }

  private resetData(): void {
    this.tileMasks.clear();
    this.waterPolygons.length = 0;
    this.roadPolylines.length = 0;
  }

  /**
   * Decode a compact C# backend `ARV1` binary vector bundle (256x256 landcover bitmasks +
   * LV95 water polygons with island holes + LV95 road network polylines) in one pass.
   */
  public loadFromArv1Buffer(buf: ArrayBuffer): boolean {
    if (buf.byteLength < 16) return false;
    const view = new DataView(buf);
    if (view.getUint32(0, true) !== ARV1_MAGIC) return false;

    const tileCount = view.getUint32(4, true);
    const waterCount = view.getUint32(8, true);
    const roadCount = view.getUint32(12, true);
    let offset = 16;
    const maskByteLen = MASK_SIZE * MASK_SIZE;

    this.resetData();

    // Section 1: 256x256 landcover bitmasks
    for (let t = 0; t < tileCount; t++) {
      if (offset + 8 + maskByteLen > buf.byteLength) return false;
      const tx = view.getInt32(offset, true);
      offset += 4;
      const ty = view.getInt32(offset, true);
      offset += 4;
      const mask = new Uint8Array(buf, offset, maskByteLen);
      offset += maskByteLen;
      this.tileMasks.set(`${tx}/${ty}`, mask);
    }

    // Section 2: Water polygons & island holes in Swiss LV95
    const decoder = new TextDecoder();
    for (let w = 0; w < waterCount; w++) {
      if (offset + 3 > buf.byteLength) return false;
      const clsLen = view.getUint8(offset);
      offset += 1;
      if (offset + clsLen + 2 > buf.byteLength) return false;
      const waterClass = decoder.decode(new Uint8Array(buf, offset, clsLen));
      offset += clsLen;

      const outerCount = view.getUint16(offset, true);
      offset += 2;
      if (offset + outerCount * 16 + 2 > buf.byteLength) return false;

      const ringLV95: Array<[number, number]> = new Array(outerCount);
      let sumE = 0;
      let sumN = 0;
      for (let i = 0; i < outerCount; i++) {
        const e = view.getFloat64(offset, true);
        const n = view.getFloat64(offset + 8, true);
        offset += 16;
        ringLV95[i] = [e, n];
        sumE += e;
        sumN += n;
      }

      const holeCount = view.getUint16(offset, true);
      offset += 2;
      const holesLV95: Array<Array<[number, number]>> = [];
      for (let h = 0; h < holeCount; h++) {
        if (offset + 2 > buf.byteLength) return false;
        const hLen = view.getUint16(offset, true);
        offset += 2;
        if (offset + hLen * 16 > buf.byteLength) return false;
        const hole: Array<[number, number]> = new Array(hLen);
        for (let i = 0; i < hLen; i++) {
          const e = view.getFloat64(offset, true);
          const n = view.getFloat64(offset + 8, true);
          offset += 16;
          hole[i] = [e, n];
        }
        if (hole.length >= 3) holesLV95.push(hole);
      }

      if (ringLV95.length >= 3) {
        this.waterPolygons.push({
          ringLV95,
          holesLV95,
          waterClass,
          centroidEast: sumE / ringLV95.length,
          centroidNorth: sumN / ringLV95.length,
        });
      }
    }

    // Section 3: Surrounding Swiss road network polylines
    for (let r = 0; r < roadCount; r++) {
      if (offset + 3 > buf.byteLength) return false;
      const classCode = view.getUint8(offset);
      offset += 1;
      const ptCount = view.getUint16(offset, true);
      offset += 2;
      if (offset + ptCount * 16 > buf.byteLength) return false;

      const pointsLV95: Array<[number, number]> = new Array(ptCount);
      for (let i = 0; i < ptCount; i++) {
        const e = view.getFloat64(offset, true);
        const n = view.getFloat64(offset + 8, true);
        offset += 16;
        pointsLV95[i] = [e, n];
      }

      const roadClass = ROAD_CLASS_BY_CODE[classCode];
      const spec = roadClass ? ROAD_CLASS_SPEC[roadClass] : undefined;
      if (roadClass && spec && pointsLV95.length >= 2) {
        this.roadPolylines.push({
          roadClass,
          widthM: spec.widthM,
          isMajor: spec.isMajor,
          pointsLV95,
        });
      }
    }

    return true;
  }

  /**
   * Fetch and rasterize all `z=14` swisstopo MVT tiles intersecting a RoutePackage.
   * Prefers the compiled C# backend `ARV1` binary vector pack for single-request streaming.
   */
  public async loadForRoute(route: RoutePackage): Promise<number> {
    this.resetData();
    const gen = this.loadGeneration;
    const signal = this.abortController.signal;
    if (!route.isSwiss || route.stations.length === 0) return 0;

    // Phase B3: Single-request compiled C# MVT vector bundle (SQLite cached server-side)
    try {
      const res = await fetch(`/api/routes/${encodeURIComponent(route.id)}/vector-pack.bin`, {
        signal,
      });
      if (this.loadGeneration !== gen || signal.aborted) return 0;
      if (res.ok) {
        const buf = await res.arrayBuffer();
        if (this.loadGeneration !== gen || signal.aborted) return 0;
        if (this.loadFromArv1Buffer(buf) && this.tileMasks.size > 0) {
          return this.tileMasks.size;
        }
      }
    } catch {
      if (this.loadGeneration !== gen || signal.aborted) return 0;
      // Fallback to direct browser MVT fetch below
    }

    // Collect unique z=14 Mercator tiles touched by the route (direct tiles first,
    // then neighbor tiles within 45% of a tile border so nearby lakes/reservoirs
    // spanning adjacent tiles render seamlessly from shore to shore).
    const directTiles = new Map<string, { x: number; y: number }>();
    const neighborTiles = new Map<string, { x: number; y: number }>();
    const step = Math.max(1, Math.floor(route.stations.length / 220));

    const addNeighbor = (nx: number, ny: number) => {
      const k = `${nx}/${ny}`;
      if (!directTiles.has(k) && !neighborTiles.has(k)) {
        neighborTiles.set(k, { x: nx, y: ny });
      }
    };

    for (let i = 0; i < route.stations.length; i += step) {
      const s = route.stations[i]!;
      const tf = lonLatToMercatorTileFrac(s.lon, s.lat, MVT_ZOOM);
      const tx = Math.floor(tf.tx);
      const ty = Math.floor(tf.ty);
      const key = `${tx}/${ty}`;
      if (!directTiles.has(key)) {
        directTiles.set(key, { x: tx, y: ty });
        neighborTiles.delete(key);
      }

      const fx = tf.tx - tx;
      const fy = tf.ty - ty;
      const west = fx < 0.48;
      const east = fx > 0.52;
      const north = fy < 0.48;
      const south = fy > 0.52;
      if (west) addNeighbor(tx - 1, ty);
      if (east) addNeighbor(tx + 1, ty);
      if (north) addNeighbor(tx, ty - 1);
      if (south) addNeighbor(tx, ty + 1);
      if (west && north) addNeighbor(tx - 1, ty - 1);
      if (east && north) addNeighbor(tx + 1, ty - 1);
      if (west && south) addNeighbor(tx - 1, ty + 1);
      if (east && south) addNeighbor(tx + 1, ty + 1);
    }

    // Prioritize direct route tiles first, then pad up to 44 tiles (~240 km^2)
    const list = [
      ...Array.from(directTiles.entries()),
      ...Array.from(neighborTiles.entries()),
    ].slice(0, 44);
    await Promise.all(
      list.map(([key, { x, y }], idx) => this.fetchAndRasterizeTile(key, x, y, idx, gen, signal)),
    );
    return this.loadGeneration === gen ? this.tileMasks.size : 0;
  }

  /**
   * O(1) bitmask lookup at any WGS84 (lat, lon). Returns null if tile wasn't loaded.
   */
  public sampleAtLatLon(lat: number, lon: number): number | null {
    const tf = lonLatToMercatorTileFrac(lon, lat, MVT_ZOOM);
    const tx = Math.floor(tf.tx);
    const ty = Math.floor(tf.ty);
    const mask = this.tileMasks.get(`${tx}/${ty}`);
    if (!mask) return null;

    const px = Math.max(0, Math.min(MASK_SIZE - 1, Math.floor((tf.tx - tx) * MASK_SIZE)));
    const py = Math.max(0, Math.min(MASK_SIZE - 1, Math.floor((tf.ty - ty) * MASK_SIZE)));
    return mask[py * MASK_SIZE + px] ?? 0;
  }

  private async fetchAndRasterizeTile(
    key: string,
    x: number,
    y: number,
    shardIdx: number,
    gen: number,
    signal: AbortSignal,
  ): Promise<void> {
    const shard = shardIdx % 5;
    const url = `https://vectortiles${shard}.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0/${MVT_ZOOM}/${x}/${y}.pbf`;

    try {
      const res = await fetch(url, { signal });
      if (this.loadGeneration !== gen || signal.aborted || !res.ok) return;
      const buf = await res.arrayBuffer();
      if (this.loadGeneration !== gen || signal.aborted) return;
      const vt = new VectorTile(new Pbf(new Uint8Array(buf)));

      const mask = new Uint8Array(MASK_SIZE * MASK_SIZE);
      const canvas = document.createElement('canvas');
      canvas.width = MASK_SIZE;
      canvas.height = MASK_SIZE;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;

      const rasterLayer = (
        layerName: string,
        bit: number,
        filterFn?: (props: Record<string, unknown>) => boolean,
        strokeWidth = 0,
      ) => {
        const layer = vt.layers[layerName];
        if (!layer || layer.length === 0) return;

        ctx.clearRect(0, 0, MASK_SIZE, MASK_SIZE);
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = strokeWidth;
        const scale = MASK_SIZE / layer.extent;

        let drewAny = false;
        for (let i = 0; i < layer.length; i++) {
          const feat = layer.feature(i);
          if (filterFn && !filterFn(feat.properties)) continue;
          const rings = feat.loadGeometry();
          if (rings.length === 0) continue;

          ctx.beginPath();
          for (const ring of rings) {
            for (let p = 0; p < ring.length; p++) {
              const pt = ring[p]!;
              const sx = pt.x * scale;
              const sy = pt.y * scale;
              if (p === 0) ctx.moveTo(sx, sy);
              else ctx.lineTo(sx, sy);
            }
            if (strokeWidth === 0) ctx.closePath();
          }
          if (strokeWidth > 0) ctx.stroke();
          else ctx.fill('evenodd');
          drewAny = true;
        }

        if (!drewAny) return;
        const imgData = ctx.getImageData(0, 0, MASK_SIZE, MASK_SIZE).data;
        for (let idx = 0; idx < MASK_SIZE * MASK_SIZE; idx++) {
          if (imgData[idx * 4 + 3]! > 64) {
            mask[idx] = (mask[idx] ?? 0) | bit;
          }
        }
      };

      // 1. Forests (swisstopo base.vt `landcover` class === 'wood' / 'forest')
      rasterLayer('landcover', LANDCOVER_BITS.FOREST, (props) => {
        const cls = String(props['class'] ?? '').toLowerCase();
        return cls === 'wood' || cls === 'forest' || cls === 'woodland';
      });

      // 2. Alpine Rock / Scree / Glacier
      rasterLayer('scree', LANDCOVER_BITS.ROCK_SCREE);
      rasterLayer('landcover', LANDCOVER_BITS.ROCK_SCREE, (props) => {
        const cls = String(props['class'] ?? '').toLowerCase();
        return cls === 'rock' || cls === 'scree' || cls === 'glacier' || cls === 'ice';
      });

      // 3. Lakes & Rivers (water exclusion + extract real polygons for animated WaterSystem!)
      rasterLayer('water', LANDCOVER_BITS.WATER);
      rasterLayer('waterway', LANDCOVER_BITS.WATER, undefined, 2.0);

      const waterLayer = vt.layers['water'];
      if (waterLayer && waterLayer.length > 0 && this.waterPolygons.length < 1500) {
        const toLV95Ring = (pts: ReadonlyArray<{ x: number; y: number }>): Array<[number, number]> => {
          const out: Array<[number, number]> = [];
          for (const pt of pts) {
            const wgs = mercatorTilePixelToWGS84(x, y, MVT_ZOOM, pt.x, pt.y, waterLayer.extent);
            const lv = wgs84ToLV95(wgs);
            out.push([lv.east, lv.north]);
          }
          return out;
        };

        for (let i = 0; i < waterLayer.length; i++) {
          if (this.waterPolygons.length >= 1500) break;
          const feat = waterLayer.feature(i);
          if (feat.type !== 3) continue; // Polygons only
          const waterClass = String(feat.properties['class'] ?? 'lake').toLowerCase();
          // Skip tiny backyard swimming pools so natural lakes, reservoirs & rivers never get crowded out
          if (waterClass === 'pool') continue;

          const rings = feat.loadGeometry();
          const clippedPolys = extractMvtWaterPolygons(rings, waterLayer.extent);
          for (const poly of clippedPolys) {
            const ringLV95 = toLV95Ring(poly.outer);
            if (ringLV95.length < 3) continue;

            let sumE = 0;
            let sumN = 0;
            for (const [e, n] of ringLV95) {
              sumE += e;
              sumN += n;
            }

            const holesLV95: Array<Array<[number, number]>> = [];
            for (const h of poly.holes) {
              const hLV = toLV95Ring(h);
              if (hLV.length >= 3) holesLV95.push(hLV);
            }

            this.waterPolygons.push({
              ringLV95,
              holesLV95,
              waterClass,
              centroidEast: sumE / ringLV95.length,
              centroidNorth: sumN / ringLV95.length,
            });
          }
        }
      }

      // 4. Real Swiss Buildings (exclusion so trees never grow through houses!)
      rasterLayer('building', LANDCOVER_BITS.BUILDING);

      // 5. Roads (exclusion mask + extract real Swiss road network polylines for junctions & side roads!)
      rasterLayer('transportation', LANDCOVER_BITS.ROAD, undefined, 2.0);

      const transLayer = vt.layers['transportation'];
      if (transLayer && transLayer.length > 0 && this.roadPolylines.length < 3500) {
        for (let i = 0; i < transLayer.length; i++) {
          const feat = transLayer.feature(i);
          if (feat.type !== 2) continue; // LineStrings only
          const brunnel = String(feat.properties['brunnel'] ?? '').toLowerCase();
          if (brunnel === 'tunnel') continue;

          const rawClass = String(feat.properties['class'] ?? '').toLowerCase() as NetworkRoadClass;
          const spec = ROAD_CLASS_SPEC[rawClass];
          if (!spec) continue;

          const lines = feat.loadGeometry();
          for (const line of lines) {
            if (line.length < 2) continue;
            const pointsLV95: Array<[number, number]> = [];
            for (let p = 0; p < line.length; p++) {
              const pt = line[p]!;
              const wgs = mercatorTilePixelToWGS84(x, y, MVT_ZOOM, pt.x, pt.y, transLayer.extent);
              const lv = wgs84ToLV95(wgs);
              const prev = pointsLV95[pointsLV95.length - 1];
              if (!prev || Math.hypot(lv.east - prev[0], lv.north - prev[1]) > 0.8) {
                pointsLV95.push([lv.east, lv.north]);
              }
            }
            if (pointsLV95.length >= 2) {
              this.roadPolylines.push({
                roadClass: rawClass,
                widthM: spec.widthM,
                isMajor: spec.isMajor,
                pointsLV95,
              });
            }
          }
        }
      }

      this.tileMasks.set(key, mask);
    } catch {
      // Skip individual tile failure cleanly
    }
  }
}
