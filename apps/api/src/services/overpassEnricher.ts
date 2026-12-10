import crypto from 'node:crypto';
import { wgs84ToLV95 } from '@swiss-cycling/geo';
import type {
  RoutePackage,
  StructureType,
  SurfaceType,
} from '@swiss-cycling/shared';
import type { AppDatabase } from '../db/database.js';
import type { FetchLike } from './swisstopoElevation.js';

const OVERPASS_DEFAULT_URL = 'https://overpass-api.de/api/interpreter';
const OVERPASS_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const STATION_SNAP_RADIUS_M = 30;

interface OverpassWayElement {
  type: 'way';
  id: number;
  tags?: Record<string, string>;
  geometry?: Array<{ lat: number; lon: number }>;
}

interface OverpassResponse {
  elements?: OverpassWayElement[];
}

interface NormalizedRoadWay {
  surface: SurfaceType;
  structure: StructureType;
  roadWidthM: number;
  placeName?: string;
  /** Flattened LV95 polyline: [e0, n0, e1, n1, ...] */
  coordsLV95: number[];
  minEast: number;
  maxEast: number;
  minNorth: number;
  maxNorth: number;
}

export interface OverpassEnrichResult {
  matchedStations: number;
  totalStations: number;
  cacheHit: boolean;
  waysLoaded: number;
  warning?: string;
}

export function classifyOsmSurface(tags: Record<string, string>): SurfaceType {
  const s = (tags['surface'] ?? '').toLowerCase();
  if (
    s.includes('cobble') ||
    s === 'sett' ||
    s === 'unhewn_cobblestone' ||
    s === 'paving_stones'
  ) {
    return 'cobblestone';
  }
  if (
    s.includes('gravel') ||
    s === 'compacted' ||
    s === 'unpaved' ||
    s === 'dirt' ||
    s === 'ground' ||
    s === 'pebblestone'
  ) {
    return 'gravel';
  }
  if (s.includes('concrete')) return 'concrete';
  if (s.includes('wood')) return 'wood';
  if (s.includes('asphalt') || s === 'paved') return 'asphalt';

  // Infer surface from highway class if surface tag omitted
  const hw = (tags['highway'] ?? '').toLowerCase();
  if (hw === 'track') {
    const trackType = (tags['tracktype'] ?? '').toLowerCase();
    return trackType === 'grade1' ? 'asphalt' : 'gravel';
  }
  return 'asphalt';
}

export function classifyOsmStructure(tags: Record<string, string>): StructureType {
  const tunnel = (tags['tunnel'] ?? '').toLowerCase();
  const covered = (tags['covered'] ?? '').toLowerCase();
  const bridge = (tags['bridge'] ?? '').toLowerCase();

  if (tunnel === 'avalanche_protector' || covered === 'yes' || covered === 'arcade') {
    return 'gallery';
  }
  if (tunnel === 'yes' || tunnel === 'building_passage') {
    return 'tunnel';
  }
  if (bridge && bridge !== 'no') {
    return 'bridge';
  }
  return 'normal';
}

export function estimateOsmRoadWidthM(tags: Record<string, string>): number {
  const rawWidth = tags['width'];
  if (rawWidth) {
    const parsed = Number.parseFloat(rawWidth.replace(/[^0-9.]/g, ''));
    if (Number.isFinite(parsed) && parsed >= 1.5 && parsed <= 24) {
      return parsed;
    }
  }

  const lanesRaw = tags['lanes'];
  if (lanesRaw) {
    const lanes = Number.parseInt(lanesRaw, 10);
    if (Number.isFinite(lanes) && lanes >= 1 && lanes <= 6) {
      return Math.max(3.2, lanes * 3.15);
    }
  }

  const hw = (tags['highway'] ?? '').toLowerCase();
  switch (hw) {
    case 'trunk':
    case 'primary':
      return 7.5;
    case 'secondary':
      return 6.5;
    case 'tertiary':
      return 5.8;
    case 'unclassified':
    case 'residential':
      return 4.8;
    case 'service':
    case 'track':
    case 'cycleway':
      return 3.2;
    default:
      return 5.5;
  }
}

function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-8) {
    const dx = px - ax;
    const dy = py - ay;
    return dx * dx + dy * dy;
  }
  let t = ((px - ax) * abx + (py - ay) * aby) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * abx;
  const cy = ay + t * aby;
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy;
}

function minDistSqToWay(east: number, north: number, way: NormalizedRoadWay): number {
  // Fast AABB reject
  const pad = STATION_SNAP_RADIUS_M;
  if (
    east < way.minEast - pad ||
    east > way.maxEast + pad ||
    north < way.minNorth - pad ||
    north > way.maxNorth + pad
  ) {
    return Infinity;
  }

  const coords = way.coordsLV95;
  let best = Infinity;
  for (let i = 0; i + 3 < coords.length; i += 2) {
    const dSq = pointToSegmentDistSq(
      east,
      north,
      coords[i]!,
      coords[i + 1]!,
      coords[i + 2]!,
      coords[i + 3]!,
    );
    if (dSq < best) best = dSq;
  }
  return best;
}

export class OverpassEnricher {
  private readonly db: AppDatabase;
  private readonly fetchFn: FetchLike;
  private readonly endpointUrl: string;
  private readonly timeoutMs: number;

  constructor(
    db: AppDatabase,
    options: {
      fetchFn?: FetchLike;
      endpointUrl?: string;
      timeoutMs?: number;
    } = {},
  ) {
    this.db = db;
    this.fetchFn = options.fetchFn ?? fetch;
    this.endpointUrl = options.endpointUrl ?? OVERPASS_DEFAULT_URL;
    this.timeoutMs = options.timeoutMs ?? 12_000;
  }

  /**
   * Enrich route stations in-place with OSM road width, surface type (driving Tacx Road Feel),
   * bridges/tunnels/galleries, and street/pass names. Results are cached persistently by corridor hash.
   */
  public async enrichRoute(route: RoutePackage): Promise<OverpassEnrichResult> {
    const stations = route.stations;
    if (stations.length === 0) {
      return { matchedStations: 0, totalStations: 0, cacheHit: false, waysLoaded: 0 };
    }

    // Subsample corridor anchor points every ~150m to build a compact Overpass around: query
    const step = Math.max(1, Math.round(150 / Math.max(1, route.stationSpacingM)));
    const anchors: Array<[number, number]> = [];
    for (let i = 0; i < stations.length; i += step) {
      const s = stations[i]!;
      anchors.push([Number(s.lat.toFixed(4)), Number(s.lon.toFixed(4))]);
    }
    const last = stations[stations.length - 1]!;
    anchors.push([Number(last.lat.toFixed(4)), Number(last.lon.toFixed(4))]);

    const corridorKey = crypto
      .createHash('sha256')
      .update(JSON.stringify(anchors))
      .digest('hex')
      .slice(0, 24);

    let ways: NormalizedRoadWay[] | null = null;
    let cacheHit = false;
    let warning: string | undefined;

    const cachedJson = this.db.getOverpassCache(corridorKey);
    if (cachedJson) {
      try {
        ways = JSON.parse(cachedJson) as NormalizedRoadWay[];
        cacheHit = true;
      } catch {
        ways = null;
      }
    }

    if (!ways) {
      const aroundList = anchors.map(([lat, lon]) => `${lat},${lon}`).join(',');
      const ql = `[out:json][timeout:10];way["highway"](around:45,${aroundList});out body geom;`;

      try {
        const res = await this.fetchFn(this.endpointUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ data: ql }).toString(),
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (!res.ok) {
          warning = `OSM Overpass returned HTTP ${res.status}; keeping default road metadata.`;
          return {
            matchedStations: 0,
            totalStations: stations.length,
            cacheHit: false,
            waysLoaded: 0,
            warning,
          };
        }

        const payload = (await res.json()) as OverpassResponse;
        ways = this.normalizeWays(payload.elements ?? []);
        this.db.putOverpassCache(corridorKey, JSON.stringify(ways), OVERPASS_CACHE_TTL_MS);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        warning = `OSM Overpass query failed (${message}); keeping default road metadata.`;
        return {
          matchedStations: 0,
          totalStations: stations.length,
          cacheHit: false,
          waysLoaded: 0,
          warning,
        };
      }
    }

    // Match each station to nearest OSM road way within snap radius
    const maxDistSq = STATION_SNAP_RADIUS_M * STATION_SNAP_RADIUS_M;
    let matchedStations = 0;

    for (const st of stations) {
      let bestWay: NormalizedRoadWay | null = null;
      let bestScore = Infinity;

      for (const way of ways) {
        const dSq = minDistSqToWay(st.east, st.north, way);
        if (dSq > maxDistSq) continue;

        // Slight priority bonus for special structures/surfaces when two ways sit right on top of each other
        const structureBonus = way.structure !== 'normal' ? -4 : 0;
        const surfaceBonus = way.surface === 'cobblestone' ? -2 : 0;
        const score = dSq + structureBonus + surfaceBonus;
        if (score < bestScore) {
          bestScore = score;
          bestWay = way;
        }
      }

      if (bestWay) {
        st.surface = bestWay.surface;
        st.structure = bestWay.structure;
        st.roadWidthM = bestWay.roadWidthM;
        if (bestWay.placeName) {
          st.placeName = bestWay.placeName;
        }
        matchedStations++;
      }
    }

    const result: OverpassEnrichResult = {
      matchedStations,
      totalStations: stations.length,
      cacheHit,
      waysLoaded: ways.length,
    };
    if (warning) result.warning = warning;
    return result;
  }

  private normalizeWays(elements: readonly OverpassWayElement[]): NormalizedRoadWay[] {
    const out: NormalizedRoadWay[] = [];
    for (const el of elements) {
      if (el.type !== 'way' || !el.geometry || el.geometry.length < 2) continue;
      const tags = el.tags ?? {};
      const coordsLV95: number[] = [];
      let minEast = Infinity;
      let maxEast = -Infinity;
      let minNorth = Infinity;
      let maxNorth = -Infinity;

      for (const pt of el.geometry) {
        const lv = wgs84ToLV95({ lat: pt.lat, lon: pt.lon });
        coordsLV95.push(lv.east, lv.north);
        if (lv.east < minEast) minEast = lv.east;
        if (lv.east > maxEast) maxEast = lv.east;
        if (lv.north < minNorth) minNorth = lv.north;
        if (lv.north > maxNorth) maxNorth = lv.north;
      }

      const placeName = tags['name'] ?? tags['ref'];
      const way: NormalizedRoadWay = {
        surface: classifyOsmSurface(tags),
        structure: classifyOsmStructure(tags),
        roadWidthM: estimateOsmRoadWidthM(tags),
        coordsLV95,
        minEast,
        maxEast,
        minNorth,
        maxNorth,
      };
      if (placeName) way.placeName = placeName;
      out.push(way);
    }
    return out;
  }
}
