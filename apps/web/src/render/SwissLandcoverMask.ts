import { VectorTile } from '@mapbox/vector-tile';
import Pbf from 'pbf';
import { wgs84ToLV95 } from '@swiss-cycling/geo';
import type { RoutePackage } from '@swiss-cycling/shared';
import { lonLatToMercatorTileFrac } from './quantizedMesh.js';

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
  | 'service';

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
  minor: { widthM: 4.4, isMajor: false },
  service: { widthM: 3.6, isMajor: false },
};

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
    this.tileMasks.clear();
    this.waterPolygons.length = 0;
    this.roadPolylines.length = 0;
  }

  /**
   * Fetch and rasterize all `z=14` swisstopo MVT tiles intersecting a RoutePackage.
   */
  public async loadForRoute(route: RoutePackage): Promise<number> {
    this.clear();
    if (!route.isSwiss || route.stations.length === 0) return 0;

    // Collect unique z=14 Mercator tiles touched by the route (padded by 1 neighbor if close to edge)
    const tileCoords = new Map<string, { x: number; y: number }>();
    const step = Math.max(1, Math.floor(route.stations.length / 200));

    for (let i = 0; i < route.stations.length; i += step) {
      const s = route.stations[i]!;
      const tf = lonLatToMercatorTileFrac(s.lon, s.lat, MVT_ZOOM);
      const tx = Math.floor(tf.tx);
      const ty = Math.floor(tf.ty);
      const key = `${tx}/${ty}`;
      if (!tileCoords.has(key)) tileCoords.set(key, { x: tx, y: ty });

      // Include adjacent tile if station lies within 12% of tile border
      const fx = tf.tx - tx;
      const fy = tf.ty - ty;
      if (fx < 0.12) tileCoords.set(`${tx - 1}/${ty}`, { x: tx - 1, y: ty });
      if (fx > 0.88) tileCoords.set(`${tx + 1}/${ty}`, { x: tx + 1, y: ty });
      if (fy < 0.12) tileCoords.set(`${tx}/${ty - 1}`, { x: tx, y: ty - 1 });
      if (fy > 0.88) tileCoords.set(`${tx}/${ty + 1}`, { x: tx, y: ty + 1 });
    }

    // Cap to 24 tiles (~130 km^2) for ultra-fast parallel load even on 100 km rides
    const list = Array.from(tileCoords.entries()).slice(0, 24);
    await Promise.all(
      list.map(([key, { x, y }], idx) => this.fetchAndRasterizeTile(key, x, y, idx)),
    );
    return this.tileMasks.size;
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
  ): Promise<void> {
    const shard = shardIdx % 5;
    const url = `https://vectortiles${shard}.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0/${MVT_ZOOM}/${x}/${y}.pbf`;

    try {
      const res = await fetch(url);
      if (!res.ok) return;
      const buf = await res.arrayBuffer();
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
      if (waterLayer && waterLayer.length > 0 && this.waterPolygons.length < 180) {
        for (let i = 0; i < waterLayer.length; i++) {
          const feat = waterLayer.feature(i);
          if (feat.type !== 3) continue; // Polygons only
          const rings = feat.loadGeometry();
          const outer = rings[0];
          if (!outer || outer.length < 4) continue;

          const ringLV95: Array<[number, number]> = [];
          let sumE = 0;
          let sumN = 0;
          const lim = outer.length - 1;
          for (let p = 0; p < lim; p++) {
            const pt = outer[p]!;
            const wgs = mercatorTilePixelToWGS84(x, y, MVT_ZOOM, pt.x, pt.y, waterLayer.extent);
            const lv = wgs84ToLV95(wgs);
            ringLV95.push([lv.east, lv.north]);
            sumE += lv.east;
            sumN += lv.north;
          }
          if (ringLV95.length >= 3) {
            this.waterPolygons.push({
              ringLV95,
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
