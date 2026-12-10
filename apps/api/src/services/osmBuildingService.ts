import crypto from 'node:crypto';
import { wgs84ToLV95 } from '@swiss-cycling/geo';
import type {
  BuildingFootprint,
  BuildingStyle,
  RoofShape,
  RoutePackage,
} from '@swiss-cycling/shared';
import type { AppDatabase } from '../db/database.js';
import type { FetchLike, SwisstopoElevationService } from './swisstopoElevation.js';

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const BUILDINGS_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_BUILDINGS_PER_ROUTE = 750;

interface OverpassBuildingWay {
  type: 'way';
  id: number;
  tags?: Record<string, string>;
  geometry?: Array<{ lat: number; lon: number }>;
}

interface OverpassBuildingsResponse {
  elements?: OverpassBuildingWay[];
}

export interface RouteBuildingsResult {
  buildings: BuildingFootprint[];
  cacheHit: boolean;
  source: 'osm-overpass' | 'fallback';
  warning?: string;
}

function parseMeters(raw?: string): number | null {
  if (!raw) return null;
  const val = Number.parseFloat(raw.replace(/[^0-9.]/g, ''));
  return Number.isFinite(val) && val > 0 ? val : null;
}

export function classifyOsmBuilding(
  tags: Record<string, string>,
  elevationM: number,
  footprintAreaM2: number,
): {
  style: BuildingStyle;
  heightM: number;
  roofHeightM: number;
  roofShape: RoofShape;
  roofMaterial: 'slate' | 'terracotta' | 'metal';
} {
  const bType = (tags['building'] ?? 'yes').toLowerCase();
  const mat = (tags['building:material'] ?? '').toLowerCase();
  const roofMatTag = (tags['roof:material'] ?? '').toLowerCase();
  const roofShapeTag = (tags['roof:shape'] ?? '').toLowerCase();
  const amenity = (tags['amenity'] ?? '').toLowerCase();
  const tourism = (tags['tourism'] ?? '').toLowerCase();

  // 1. Style classification
  let style: BuildingStyle = 'chalet';
  if (bType === 'church' || bType === 'chapel' || amenity === 'place_of_worship') {
    style = 'church';
  } else if (
    bType === 'barn' ||
    bType === 'shed' ||
    bType === 'farm_auxiliary' ||
    bType === 'stable' ||
    bType === 'garage' ||
    bType === 'hut'
  ) {
    style = 'barn';
  } else if (
    bType === 'commercial' ||
    bType === 'industrial' ||
    bType === 'warehouse' ||
    bType === 'retail' ||
    bType === 'train_station' ||
    bType === 'public'
  ) {
    style = 'modern';
  } else if (
    elevationM >= 1950 ||
    tourism === 'alpine_hut' ||
    (tags['name'] ?? '').toLowerCase().includes('ospizio') ||
    (tags['name'] ?? '').toLowerCase().includes('hospiz')
  ) {
    style = 'alpine_hospice';
  } else if (mat.includes('wood') || elevationM >= 1350 || bType === 'chalet') {
    style = 'chalet';
  } else if (
    bType === 'apartments' ||
    bType === 'hotel' ||
    bType === 'residential' ||
    bType === 'house' ||
    elevationM < 1350
  ) {
    style = footprintAreaM2 > 220 || elevationM < 1100 ? 'village_stucco' : 'chalet';
  }

  // 2. Wall height (m)
  const explicitHeight = parseMeters(tags['height']);
  const levels = parseMeters(tags['building:levels']);
  let heightM: number;
  if (explicitHeight !== null) {
    heightM = Math.max(2.6, Math.min(42, explicitHeight));
  } else if (levels !== null) {
    heightM = Math.max(3.0, Math.min(36, levels * 3.1 + 0.6));
  } else {
    switch (style) {
      case 'church':
        heightM = 13.5;
        break;
      case 'barn':
        heightM = 4.4;
        break;
      case 'modern':
        heightM = footprintAreaM2 > 400 ? 8.5 : 6.2;
        break;
      case 'alpine_hospice':
        heightM = 8.2;
        break;
      case 'village_stucco':
        heightM = bType === 'hotel' || bType === 'apartments' ? 10.5 : 7.4;
        break;
      case 'chalet':
      default:
        heightM = 6.4;
        break;
    }
  }

  // 3. Roof shape & height
  let roofShape: RoofShape = 'gabled';
  if (roofShapeTag === 'flat') roofShape = 'flat';
  else if (roofShapeTag === 'hipped' || roofShapeTag === 'half-hipped') roofShape = 'hipped';
  else if (roofShapeTag === 'pyramidal' || style === 'church') roofShape = 'pyramidal';
  else if (style === 'modern' && footprintAreaM2 > 280) roofShape = 'flat';

  const explicitRoofH = parseMeters(tags['roof:height']);
  const roofHeightM =
    roofShape === 'flat'
      ? 0.25
      : explicitRoofH !== null
        ? Math.max(1.0, Math.min(12, explicitRoofH))
        : style === 'church'
          ? 7.5
          : Math.max(1.6, Math.min(5.2, Math.sqrt(footprintAreaM2) * 0.28));

  // 4. Roof material
  let roofMaterial: 'slate' | 'terracotta' | 'metal' = 'slate';
  if (roofMatTag.includes('metal') || roofShape === 'flat') {
    roofMaterial = 'metal';
  } else if (
    roofMatTag.includes('tile') ||
    (style === 'village_stucco' && elevationM < 1450)
  ) {
    roofMaterial = 'terracotta';
  } else {
    roofMaterial = 'slate';
  }

  return { style, heightM, roofHeightM, roofShape, roofMaterial };
}

/** Signed polygon area in LV95 (positive => CCW) */
function signedPolygonArea(pts: ReadonlyArray<[number, number]>): number {
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i]!;
    const [x2, y2] = pts[(i + 1) % pts.length]!;
    area += x1 * y2 - x2 * y1;
  }
  return area * 0.5;
}

export class OsmBuildingService {
  private readonly db: AppDatabase;
  private readonly elevationService: SwisstopoElevationService;
  private readonly fetchFn: FetchLike;
  private readonly endpoints: readonly string[];
  private readonly timeoutMs: number;

  constructor(
    db: AppDatabase,
    elevationService: SwisstopoElevationService,
    options: {
      fetchFn?: FetchLike;
      endpoints?: readonly string[];
      timeoutMs?: number;
    } = {},
  ) {
    this.db = db;
    this.elevationService = elevationService;
    this.fetchFn = options.fetchFn ?? fetch;
    this.endpoints = options.endpoints ?? OVERPASS_ENDPOINTS;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  /**
   * Fetch real OpenStreetMap building footprints within 220m of the route corridor,
   * snap every building's centroid to exact swissALTI3D elevation, and cache in SQLite for 7 days.
   */
  public async getBuildingsForRoute(route: RoutePackage): Promise<RouteBuildingsResult> {
    const stations = route.stations;
    if (stations.length < 2) {
      return { buildings: [], cacheHit: false, source: 'fallback' };
    }

    // Partition route into up to 4 compact geographic bounding boxes (padded ~220m)
    // BBox queries are 20x faster than multi-point `around:` queries and avoid Overpass 429s!
    const chunkCount = Math.max(1, Math.min(4, Math.ceil(route.totalDistanceM / 4500)));
    const chunkLen = Math.ceil(stations.length / chunkCount);
    const padLat = 0.0022; // ~240m
    const padLon = 0.003; // ~230m at 46.6 deg N
    const bboxes: Array<[number, number, number, number]> = [];

    for (let c = 0; c < chunkCount; c++) {
      const start = c * chunkLen;
      const end = Math.min(stations.length, start + chunkLen);
      if (start >= end) continue;
      let minLat = Infinity;
      let maxLat = -Infinity;
      let minLon = Infinity;
      let maxLon = -Infinity;
      for (let i = start; i < end; i++) {
        const s = stations[i]!;
        if (s.lat < minLat) minLat = s.lat;
        if (s.lat > maxLat) maxLat = s.lat;
        if (s.lon < minLon) minLon = s.lon;
        if (s.lon > maxLon) maxLon = s.lon;
      }
      // Cap each bbox span to <= 0.055 deg (~5km) around start/corridor so massive city routes stay fast
      const cLat = (minLat + maxLat) * 0.5;
      const cLon = (minLon + maxLon) * 0.5;
      const sLat = Math.max(minLat - padLat, cLat - 0.028);
      const nLat = Math.min(maxLat + padLat, cLat + 0.028);
      const wLon = Math.max(minLon - padLon, cLon - 0.036);
      const eLon = Math.min(maxLon + padLon, cLon + 0.036);
      bboxes.push([
        Number(sLat.toFixed(4)),
        Number(wLon.toFixed(4)),
        Number(nLat.toFixed(4)),
        Number(eLon.toFixed(4)),
      ]);
    }

    const routeKey = crypto
      .createHash('sha256')
      .update(`bldg-v2:${route.id}:${JSON.stringify(bboxes)}`)
      .digest('hex')
      .slice(0, 24);

    const cachedJson = this.db.getBuildingsCache(routeKey);
    if (cachedJson) {
      try {
        const buildings = JSON.parse(cachedJson) as BuildingFootprint[];
        return { buildings, cacheHit: true, source: 'osm-overpass' };
      } catch {
        // Re-fetch on corrupted cache
      }
    }

    const bboxClauses = bboxes
      .map(([s, w, n, e]) => `way["building"](${s},${w},${n},${e});`)
      .join('');
    const ql = `[out:json][timeout:12];(${bboxClauses});out body geom;`;

    let elements: OverpassBuildingWay[] | null = null;
    let lastErrMsg = '';

    for (const url of this.endpoints) {
      try {
        const res = await this.fetchFn(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ data: ql }).toString(),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (!res.ok) {
          lastErrMsg = `HTTP ${res.status} from ${url}`;
          continue;
        }
        const payload = (await res.json()) as OverpassBuildingsResponse;
        if (Array.isArray(payload.elements)) {
          elements = payload.elements;
          break;
        }
      } catch (err) {
        lastErrMsg = err instanceof Error ? err.message : String(err);
      }
    }

    if (!elements) {
      return {
        buildings: [],
        cacheHit: false,
        source: 'fallback',
        warning: `OSM building lookup failed (${lastErrMsg}); using procedural Swiss villages.`,
      };
    }

    // Parse & filter valid building footprints, computing distance to nearest station
    interface RawParsedBuilding {
      id: string;
      footprintLV95: Array<[number, number]>;
      east: number;
      north: number;
      areaM2: number;
      nearestStationEleM: number;
      distToRouteSq: number;
      tags: Record<string, string>;
    }

    // Subsample route stations every ~30m for fast nearest-station distance/elevation lookup
    const stationStep = Math.max(1, Math.round(30 / Math.max(1, route.stationSpacingM)));
    const routeRefs: Array<{ east: number; north: number; ele: number }> = [];
    for (let i = 0; i < stations.length; i += stationStep) {
      const s = stations[i]!;
      routeRefs.push({ east: s.east, north: s.north, ele: s.elevationM });
    }

    const parsed: RawParsedBuilding[] = [];
    const seenIds = new Set<number>();

    for (const el of elements) {
      if (el.type !== 'way' || seenIds.has(el.id) || !el.geometry || el.geometry.length < 4) {
        continue;
      }
      seenIds.add(el.id);

      // Convert geometry to LV95 & drop closing duplicate vertex
      const pts: Array<[number, number]> = [];
      const rawLen = el.geometry.length;
      const firstPt = el.geometry[0]!;
      const lastPt = el.geometry[rawLen - 1]!;
      const limit =
        Math.abs(firstPt.lat - lastPt.lat) < 1e-7 && Math.abs(firstPt.lon - lastPt.lon) < 1e-7
          ? rawLen - 1
          : rawLen;

      if (limit < 3) continue;

      let sumE = 0;
      let sumN = 0;
      for (let i = 0; i < limit; i++) {
        const gp = el.geometry[i]!;
        const lv = wgs84ToLV95({ lat: gp.lat, lon: gp.lon });
        pts.push([Math.round(lv.east * 100) / 100, Math.round(lv.north * 100) / 100]);
        sumE += lv.east;
        sumN += lv.north;
      }

      const signedArea = signedPolygonArea(pts);
      const areaM2 = Math.abs(signedArea);
      if (areaM2 < 9 || areaM2 > 15_000) continue; // Filter tiny shrines or massive industrial halls
      if (signedArea < 0) pts.reverse(); // Normalize CCW winding

      const east = sumE / pts.length;
      const north = sumN / pts.length;

      let bestDistSq = Infinity;
      let nearestEle = route.originLV95.elevation;
      for (const ref of routeRefs) {
        const dx = east - ref.east;
        const dn = north - ref.north;
        const dSq = dx * dx + dn * dn;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          nearestEle = ref.ele;
        }
      }

      // Skip buildings sitting directly on top of the road centerline (< 5m)
      if (bestDistSq < 25) continue;

      parsed.push({
        id: `osm-way-${el.id}`,
        footprintLV95: pts,
        east,
        north,
        areaM2,
        nearestStationEleM: nearestEle,
        distToRouteSq: bestDistSq,
        tags: el.tags ?? {},
      });
    }

    // Prioritize buildings closest to the cycling route if dense town exceeds cap
    parsed.sort((a, b) => a.distToRouteSq - b.distToRouteSq);
    const selected = parsed.slice(0, MAX_BUILDINGS_PER_ROUTE);

    // Snap ALL building centroids to exact swissALTI3D ground elevation in 1 batched cached call!
    let groundElevations: number[] = selected.map((b) => b.nearestStationEleM);
    if (route.isSwiss && selected.length > 0) {
      const eleRes = await this.elevationService.sampleElevations(
        selected.map((b) => ({
          east: b.east,
          north: b.north,
          fallbackElevationM: b.nearestStationEleM,
        })),
      );
      groundElevations = eleRes.elevations;
    }

    const buildings: BuildingFootprint[] = selected.map((b, idx) => {
      const ele = groundElevations[idx] ?? b.nearestStationEleM;
      const cls = classifyOsmBuilding(b.tags, ele, b.areaM2);
      const item: BuildingFootprint = {
        id: b.id,
        footprintLV95: b.footprintLV95,
        centroidLV95: {
          east: Math.round(b.east * 100) / 100,
          north: Math.round(b.north * 100) / 100,
          elevation: Math.round(ele * 100) / 100,
        },
        heightM: cls.heightM,
        roofHeightM: cls.roofHeightM,
        roofShape: cls.roofShape,
        style: cls.style,
        roofMaterial: cls.roofMaterial,
      };
      if (b.tags['name']) item.name = b.tags['name'];
      return item;
    });

    this.db.putBuildingsCache(routeKey, JSON.stringify(buildings), BUILDINGS_CACHE_TTL_MS);

    return {
      buildings,
      cacheHit: false,
      source: 'osm-overpass',
    };
  }
}
