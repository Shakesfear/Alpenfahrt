import { SWISSTOPO_ENDPOINTS } from '@swiss-cycling/shared';
import type { AppDatabase } from '../db/database.js';

export type FetchLike = typeof fetch;

export interface ElevationQueryPoint {
  east: number;
  north: number;
  fallbackElevationM: number;
}

export interface ElevationSampleResult {
  elevations: number[];
  cacheHits: number;
  fetchedFromApi: number;
  fallbackUsed: number;
  warning?: string;
}

interface SwisstopoProfilePoint {
  easting?: number;
  northing?: number;
  alts?: {
    COMB?: number | null;
    DTM2?: number | null;
    DTM25?: number | null;
  };
}

const BATCH_SIZE = 400;
const QUANTIZE_GRID_M = 5;

export function quantizeLV95CellKey(east: number, north: number): string {
  const qe = Math.round(east / QUANTIZE_GRID_M) * QUANTIZE_GRID_M;
  const qn = Math.round(north / QUANTIZE_GRID_M) * QUANTIZE_GRID_M;
  return `${qe}:${qn}`;
}

export class SwisstopoElevationService {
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
    this.endpointUrl = options.endpointUrl ?? SWISSTOPO_ENDPOINTS.profileRestApi;
    this.timeoutMs = options.timeoutMs ?? 8000;
  }

  /**
   * Sample `swissALTI3D` elevations for an ordered list of LV95 points.
   * Uses persistent 5m-grid SQLite cache first, then batches cache misses via
   * swisstopo's POST `profile.json` endpoint (`sr=2056&distinct_points=True`).
   */
  public async sampleElevations(
    points: readonly ElevationQueryPoint[],
  ): Promise<ElevationSampleResult> {
    if (points.length === 0) {
      return { elevations: [], cacheHits: 0, fetchedFromApi: 0, fallbackUsed: 0 };
    }

    const keys = points.map((p) => quantizeLV95CellKey(p.east, p.north));
    const uniqueKeys = Array.from(new Set(keys));
    const cached = this.db.getElevations(uniqueKeys);

    // Collect unique cache misses with representative coordinates
    const missKeyToPoint = new Map<string, { east: number; north: number }>();
    for (let i = 0; i < points.length; i++) {
      const key = keys[i]!;
      if (!cached.has(key) && !missKeyToPoint.has(key)) {
        missKeyToPoint.set(key, { east: points[i]!.east, north: points[i]!.north });
      }
    }

    const missEntries = Array.from(missKeyToPoint.entries());
    let fetchedFromApi = 0;
    let warning: string | undefined;
    const newCacheEntries: Array<[string, number]> = [];

    for (let offset = 0; offset < missEntries.length; offset += BATCH_SIZE) {
      const batch = missEntries.slice(offset, offset + BATCH_SIZE);
      if (batch.length === 0) continue;

      // swisstopo profile.json requires a LineString with >= 2 vertices
      const coords = batch.map(([, pt]) => [Math.round(pt.east * 10) / 10, Math.round(pt.north * 10) / 10]);
      if (coords.length === 1) {
        coords.push([coords[0]![0]! + 1, coords[0]![1]!]);
      }

      try {
        const body = new URLSearchParams({
          sr: '2056',
          distinct_points: 'True',
          geom: JSON.stringify({ type: 'LineString', coordinates: coords }),
        });

        const res = await this.fetchFn(this.endpointUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (!res.ok) {
          warning = `swisstopo elevation API returned HTTP ${res.status}; using GPX elevation fallback for missing cells.`;
          break;
        }

        const data = (await res.json()) as SwisstopoProfilePoint[];
        if (!Array.isArray(data)) {
          warning = 'swisstopo elevation API returned unexpected payload; using GPX fallback.';
          break;
        }

        for (let i = 0; i < batch.length; i++) {
          const [key] = batch[i]!;
          const item = data[i];
          const alt = item?.alts?.COMB ?? item?.alts?.DTM2 ?? item?.alts?.DTM25;
          if (typeof alt === 'number' && Number.isFinite(alt)) {
            cached.set(key, alt);
            newCacheEntries.push([key, alt]);
            fetchedFromApi++;
          }
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        warning = `swisstopo elevation lookup failed (${message}); using GPX elevation fallback.`;
        break;
      }
    }

    if (newCacheEntries.length > 0) {
      this.db.putElevations(newCacheEntries);
    }

    let cacheHits = 0;
    let fallbackUsed = 0;
    const elevations = new Array<number>(points.length);

    for (let i = 0; i < points.length; i++) {
      const key = keys[i]!;
      const hit = cached.get(key);
      if (hit !== undefined) {
        elevations[i] = hit;
        if (!missKeyToPoint.has(key)) {
          cacheHits++;
        }
      } else {
        elevations[i] = points[i]!.fallbackElevationM;
        fallbackUsed++;
      }
    }

    const result: ElevationSampleResult = {
      elevations,
      cacheHits,
      fetchedFromApi,
      fallbackUsed,
    };
    if (warning) result.warning = warning;
    return result;
  }
}
