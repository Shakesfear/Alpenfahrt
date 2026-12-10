import crypto from 'node:crypto';
import {
  buildRoutePackage,
  deduplicateSharedRoadStations,
  parseGpxXml,
  savitzkyGolaySmooth,
  type RouteConditioningOptions,
} from '@swiss-cycling/geo';
import { RoutePackageSchema, type RoutePackage } from '@swiss-cycling/shared';
import type { AppDatabase } from '../db/database.js';
import type { OverpassEnricher } from './overpassEnricher.js';
import { RoadSnapService } from './roadSnapService.js';
import type { SwisstopoElevationService } from './swisstopoElevation.js';

export interface ConditionRouteOptions extends RouteConditioningOptions {
  skipElevationFetch?: boolean;
  skipOsmEnrichment?: boolean;
  skipRoadSnap?: boolean;
  persist?: boolean;
}

export interface ConditioningDiagnostics {
  durationMs: number;
  elevationCacheHits: number;
  elevationFetchedFromApi: number;
  elevationFallbackUsed: number;
  osmCacheHit: boolean;
  osmMatchedStations: number;
  warnings: string[];
}

export interface ConditionedRouteResponse {
  route: RoutePackage;
  diagnostics: ConditioningDiagnostics;
}

export class RouteConditioner {
  private readonly db: AppDatabase;
  private readonly elevationService: SwisstopoElevationService;
  private readonly overpassEnricher: OverpassEnricher;
  private readonly roadSnapService: RoadSnapService;

  constructor(
    db: AppDatabase,
    elevationService: SwisstopoElevationService,
    overpassEnricher: OverpassEnricher,
    roadSnapService: RoadSnapService = new RoadSnapService(),
  ) {
    this.db = db;
    this.elevationService = elevationService;
    this.overpassEnricher = overpassEnricher;
    this.roadSnapService = roadSnapService;
  }

  public async conditionGpx(
    gpxXml: string,
    options: ConditionRouteOptions = {},
  ): Promise<ConditionedRouteResponse> {
    const startMs = performance.now();
    const warnings: string[] = [];

    const parsed = parseGpxXml(gpxXml);
    const id =
      options.id ??
      `route-${crypto.createHash('sha256').update(gpxXml).digest('hex').slice(0, 12)}`;

    // 0. Best-effort map-match noisy GPS track points onto real road centerlines so roads never clip houses
    let roadSnapped = false;
    if (!options.skipRoadSnap && !options.skipOsmEnrichment) {
      const snapRes = await this.roadSnapService.snapGpxPointsToRoads(parsed.points);
      if (snapRes.snappedChunks > 0) {
        parsed.points = snapRes.points;
        roadSnapped = true;
      }
    }

    const route = buildRoutePackage(parsed, { ...options, id });
    if (roadSnapped) {
      route.roadSnapped = true;
    }

    let elevationCacheHits = 0;
    let elevationFetchedFromApi = 0;
    let elevationFallbackUsed = 0;

    // 1. Replace noisy GPX altitudes with swisstopo swissALTI3D & re-smooth
    if (route.isSwiss && !options.skipElevationFetch) {
      const eleResult = await this.elevationService.sampleElevations(
        route.stations.map((s) => ({
          east: s.east,
          north: s.north,
          fallbackElevationM: s.elevationM,
        })),
      );
      elevationCacheHits = eleResult.cacheHits;
      elevationFetchedFromApi = eleResult.fetchedFromApi;
      elevationFallbackUsed = eleResult.fallbackUsed;
      if (eleResult.warning) warnings.push(eleResult.warning);

      const smoothed = savitzkyGolaySmooth(
        eleResult.elevations,
        options.elevationSmoothWindow ?? 11,
      );
      this.recomputeElevationMetrics(route, smoothed, options.maxGradeClamp ?? 0.3);
      // Re-sync any shared out-and-back return leg elevations onto the primary road elevation
      deduplicateSharedRoadStations(route.stations);
    }

    // 2. Enrich road width, surface (for Tacx Road Feel), bridges & tunnels via cached Overpass
    let osmCacheHit = false;
    let osmMatchedStations = 0;

    if (!options.skipOsmEnrichment) {
      const osmResult = await this.overpassEnricher.enrichRoute(route);
      osmCacheHit = osmResult.cacheHit;
      osmMatchedStations = osmResult.matchedStations;
      if (osmResult.warning) warnings.push(osmResult.warning);
    }

    // 3. Validate canonical schema before persisting
    const validated = RoutePackageSchema.parse(route);
    if (options.persist !== false) {
      this.db.saveRoute(validated, false);
    }

    return {
      route: validated,
      diagnostics: {
        durationMs: Math.round((performance.now() - startMs) * 10) / 10,
        elevationCacheHits,
        elevationFetchedFromApi,
        elevationFallbackUsed,
        osmCacheHit,
        osmMatchedStations,
        warnings,
      },
    };
  }

  private recomputeElevationMetrics(
    route: RoutePackage,
    smoothedElevations: readonly number[],
    maxGradeClamp: number,
  ): void {
    const stations = route.stations;
    let minEle = Infinity;
    let maxEle = -Infinity;
    let totalAscent = 0;
    let totalDescent = 0;

    for (let i = 0; i < stations.length; i++) {
      const ele = smoothedElevations[i]!;
      stations[i]!.elevationM = ele;
      if (ele < minEle) minEle = ele;
      if (ele > maxEle) maxEle = ele;

      if (i > 0) {
        const diff = ele - smoothedElevations[i - 1]!;
        if (diff > 0) totalAscent += diff;
        else totalDescent += -diff;
      }

      const prevIdx = Math.max(0, i - 1);
      const nextIdx = Math.min(stations.length - 1, i + 1);
      const dDist = stations[nextIdx]!.distanceM - stations[prevIdx]!.distanceM;
      const dEle = smoothedElevations[nextIdx]! - smoothedElevations[prevIdx]!;
      const rawGrade = dDist > 1e-4 ? dEle / dDist : 0;
      stations[i]!.grade = Math.max(-maxGradeClamp, Math.min(maxGradeClamp, rawGrade));
    }

    route.minElevationM = minEle;
    route.maxElevationM = maxEle;
    route.totalAscentM = totalAscent;
    route.totalDescentM = totalDescent;
    route.originLV95.elevation = stations[0]!.elevationM;
  }
}
