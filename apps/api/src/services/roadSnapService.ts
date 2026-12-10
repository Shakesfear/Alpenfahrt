import type { RawGpxPoint } from '@swiss-cycling/geo';
import type { FetchLike } from './swisstopoElevation.js';

interface OsrmMatchResponse {
  code?: string;
  matchings?: Array<{
    distance: number;
    geometry?: {
      type: 'LineString';
      coordinates: Array<[number, number]>;
    };
  }>;
  tracepoints?: Array<null | {
    matchings_index: number;
    waypoint_index: number;
    distance: number;
  }>;
}

interface OsrmRouteResponse {
  code?: string;
  routes?: Array<{
    distance: number;
    geometry?: {
      type: 'LineString';
      coordinates: Array<[number, number]>;
    };
  }>;
}

function haversineM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const s1 = Math.sin(dLat * 0.5);
  const s2 = Math.sin(dLon * 0.5);
  const h =
    s1 * s1 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * s2 * s2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Map-matches raw GPS track points onto real OpenStreetMap road centerlines via OSRM
 * so drifted GPX coordinates never cut through real swissBUILDINGS3D houses.
 *
 * Designed to fail gracefully (returns original points untouched if offline, timed out,
 * or if OSRM produces a detour longer than 1.45x the raw segment).
 */
export class RoadSnapService {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: FetchLike;

  constructor(options: { baseUrl?: string; timeoutMs?: number; fetchFn?: FetchLike } = {}) {
    this.baseUrl = (options.baseUrl ?? 'https://router.project-osrm.org').replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  /**
   * Snaps dense GPX track points to real roads in chunked OSRM `match` calls.
   * Preserves original elevation by nearest-point interpolation along each chunk.
   */
  public async snapGpxPointsToRoads(points: readonly RawGpxPoint[]): Promise<{
    points: RawGpxPoint[];
    snappedChunks: number;
    totalChunks: number;
    warning?: string;
  }> {
    if (points.length < 3) {
      return { points: [...points], snappedChunks: 0, totalChunks: 0 };
    }

    // Subsample raw GPX points to ~28m minimum spacing so OSRM match stays clean & fast
    const thinned: RawGpxPoint[] = [points[0]!];
    for (let i = 1; i < points.length - 1; i++) {
      const prev = thinned[thinned.length - 1]!;
      if (haversineM(prev, points[i]!) >= 28) {
        thinned.push(points[i]!);
      }
    }
    thinned.push(points[points.length - 1]!);

    const chunkSize = 75;
    const overlap = 2;
    const out: RawGpxPoint[] = [];
    let snappedChunks = 0;
    let totalChunks = 0;
    let lastWarn: string | undefined;

    for (let start = 0; start < thinned.length; start += chunkSize - overlap) {
      const end = Math.min(thinned.length, start + chunkSize);
      const chunk = thinned.slice(start, end);
      if (chunk.length < 2) break;
      totalChunks++;

      let rawChunkLen = 0;
      for (let i = 1; i < chunk.length; i++) {
        rawChunkLen += haversineM(chunk[i - 1]!, chunk[i]!);
      }

      const matched = await this.matchChunk(chunk, rawChunkLen);
      let chunkPts: RawGpxPoint[];
      if (matched) {
        snappedChunks++;
        chunkPts = matched;
      } else {
        chunkPts = chunk;
        lastWarn = 'Some GPX segments kept raw GPS coordinates (OSRM match skipped/unavailable)';
      }

      // Skip duplicated overlap start when stitching consecutive chunks
      const skipFirst = out.length > 0 ? 1 : 0;
      for (let i = skipFirst; i < chunkPts.length; i++) {
        const pt = chunkPts[i]!;
        const prev = out[out.length - 1];
        if (!prev || haversineM(prev, pt) > 0.5) {
          out.push(pt);
        }
      }

      if (end === thinned.length) break;
    }

    const result: {
      points: RawGpxPoint[];
      snappedChunks: number;
      totalChunks: number;
      warning?: string;
    } = {
      points: out.length >= 2 ? out : [...points],
      snappedChunks,
      totalChunks,
    };
    if (lastWarn && snappedChunks < totalChunks) {
      result.warning = lastWarn;
    }
    return result;
  }

  /**
   * Routes sparse pass waypoints (e.g. bundled Swiss passes) along the real paved road network.
   * Tries `cycling` first (follows historic Via Tremola / cycle routes), falling back to `driving`.
   */
  public async routeWaypointsOnRoads(
    waypoints: ReadonlyArray<{ lat: number; lon: number; elevationM?: number }>,
    preferProfile: 'cycling' | 'driving' = 'driving',
  ): Promise<RawGpxPoint[] | null> {
    if (waypoints.length < 2) return null;
    const coords = waypoints.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
    const profiles: Array<'cycling' | 'driving'> =
      preferProfile === 'cycling' ? ['cycling', 'driving'] : ['driving', 'cycling'];

    for (const profile of profiles) {
      const url = `${this.baseUrl}/route/v1/${profile}/${coords}?overview=full&geometries=geojson&continue_straight=true`;
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
        const res = await this.fetchFn(url, {
          signal: ctrl.signal,
          headers: { 'User-Agent': 'AlpenRide/1.0 (Swiss Cycling Simulator)' },
        });
        clearTimeout(timer);
        if (!res.ok) continue;
        const data = (await res.json()) as OsrmRouteResponse;
        const coordsOut = data.routes?.[0]?.geometry?.coordinates;
        if (!coordsOut || coordsOut.length < 2) continue;

        return coordsOut.map(([lon, lat]) => {
          let bestEle = waypoints[0]!.elevationM ?? 1000;
          let bestD = Infinity;
          for (const wp of waypoints) {
            const d = (wp.lat - lat) ** 2 + (wp.lon - lon) ** 2;
            if (d < bestD) {
              bestD = d;
              if (wp.elevationM !== undefined) bestEle = wp.elevationM;
            }
          }
          return { lat, lon, elevationM: bestEle };
        });
      } catch {
        // Try next profile
      }
    }
    return null;
  }

  private async matchChunk(
    chunk: readonly RawGpxPoint[],
    rawChunkLenM: number,
  ): Promise<RawGpxPoint[] | null> {
    const coords = chunk.map((p) => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
    const radiuses = chunk.map(() => '25').join(';');
    const url = `${this.baseUrl}/match/v1/cycling/${coords}?overview=full&geometries=geojson&gaps=ignore&tidy=true&radiuses=${radiuses}`;

    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      const res = await this.fetchFn(url, {
        signal: ctrl.signal,
        headers: { 'User-Agent': 'AlpenRide/1.0 (Swiss Cycling Simulator)' },
      });
      clearTimeout(timer);
      if (!res.ok) return null;

      const data = (await res.json()) as OsrmMatchResponse;
      if (data.code !== 'Ok' || !data.matchings || data.matchings.length === 0) return null;

      const matchedCoords: Array<[number, number]> = [];
      let totalMatchedDist = 0;
      for (const m of data.matchings) {
        totalMatchedDist += m.distance;
        if (m.geometry?.coordinates) {
          for (const c of m.geometry.coordinates) {
            matchedCoords.push(c);
          }
        }
      }

      // Reject anomalous detours or truncated matches
      if (
        matchedCoords.length < 2 ||
        totalMatchedDist > rawChunkLenM * 1.45 + 60 ||
        totalMatchedDist < rawChunkLenM * 0.65 - 60
      ) {
        return null;
      }

      // Transfer elevations from nearest raw point in the chunk
      return matchedCoords.map(([lon, lat]) => {
        let bestEle: number | undefined;
        let bestD = Infinity;
        for (const p of chunk) {
          const d = (p.lat - lat) ** 2 + (p.lon - lon) ** 2;
          if (d < bestD) {
            bestD = d;
            bestEle = p.elevationM;
          }
        }
        return bestEle !== undefined ? { lat, lon, elevationM: bestEle } : { lat, lon };
      });
    } catch {
      return null;
    }
  }
}
