import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { RoutePackage } from '@swiss-cycling/shared';

export interface RouteSummary {
  id: string;
  name: string;
  region: string | null;
  isBundled: boolean;
  totalDistanceM: number;
  totalAscentM: number;
  maxElevationM: number;
  createdAt: number;
}

export interface CacheStats {
  elevationCells: number;
  overpassCorridors: number;
  weatherCells: number;
  routes: number;
}

/**
 * Persistent SQLite storage & cache layer backed by Node 22 built-in `node:sqlite`.
 * Stores swisstopo elevation cells, OSM Overpass corridors, Open-Meteo weather grids,
 * and conditioned RoutePackages without any native C++ compilation dependencies.
 */
export class AppDatabase {
  private readonly db: DatabaseSync;

  constructor(dbPath = ':memory:') {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS elevation_cache (
        cell_key TEXT PRIMARY KEY,
        elevation_m REAL NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS overpass_cache (
        corridor_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS weather_cache (
        grid_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS buildings_cache (
        route_key TEXT PRIMARY KEY,
        payload_json TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS map_tiles_cache (
        tile_key TEXT PRIMARY KEY,
        content_type TEXT NOT NULL,
        data BLOB NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS routes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        region TEXT,
        is_bundled INTEGER NOT NULL DEFAULT 0,
        total_distance_m REAL NOT NULL,
        total_ascent_m REAL NOT NULL,
        max_elevation_m REAL NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
  }

  public getElevations(keys: readonly string[]): Map<string, number> {
    const result = new Map<string, number>();
    if (keys.length === 0) return result;

    const stmt = this.db.prepare(
      'SELECT elevation_m FROM elevation_cache WHERE cell_key = ?',
    );
    for (const key of keys) {
      const row = stmt.get(key) as { elevation_m: number } | undefined;
      if (row && typeof row.elevation_m === 'number') {
        result.set(key, row.elevation_m);
      }
    }
    return result;
  }

  public putElevations(entries: readonly (readonly [string, number])[]): void {
    if (entries.length === 0) return;
    const now = Date.now();
    const stmt = this.db.prepare(
      `INSERT INTO elevation_cache (cell_key, elevation_m, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(cell_key) DO UPDATE SET elevation_m = excluded.elevation_m, updated_at = excluded.updated_at`,
    );

    this.db.exec('BEGIN');
    try {
      for (const [key, elevationM] of entries) {
        stmt.run(key, elevationM, now);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public getOverpassCache(corridorKey: string): string | null {
    const row = this.db
      .prepare('SELECT payload_json, expires_at FROM overpass_cache WHERE corridor_key = ?')
      .get(corridorKey) as { payload_json: string; expires_at: number } | undefined;

    if (!row) return null;
    if (Date.now() > row.expires_at) {
      this.db.prepare('DELETE FROM overpass_cache WHERE corridor_key = ?').run(corridorKey);
      return null;
    }
    return row.payload_json;
  }

  public putOverpassCache(corridorKey: string, payloadJson: string, ttlMs: number): void {
    const expiresAt = Date.now() + ttlMs;
    this.db
      .prepare(
        `INSERT INTO overpass_cache (corridor_key, payload_json, expires_at)
         VALUES (?, ?, ?)
         ON CONFLICT(corridor_key) DO UPDATE SET payload_json = excluded.payload_json, expires_at = excluded.expires_at`,
      )
      .run(corridorKey, payloadJson, expiresAt);
  }

  public getWeatherCache(gridKey: string): string | null {
    const row = this.db
      .prepare('SELECT payload_json, expires_at FROM weather_cache WHERE grid_key = ?')
      .get(gridKey) as { payload_json: string; expires_at: number } | undefined;

    if (!row) return null;
    if (Date.now() > row.expires_at) {
      this.db.prepare('DELETE FROM weather_cache WHERE grid_key = ?').run(gridKey);
      return null;
    }
    return row.payload_json;
  }

  public putWeatherCache(gridKey: string, payloadJson: string, ttlMs: number): void {
    const expiresAt = Date.now() + ttlMs;
    this.db
      .prepare(
        `INSERT INTO weather_cache (grid_key, payload_json, expires_at)
         VALUES (?, ?, ?)
         ON CONFLICT(grid_key) DO UPDATE SET payload_json = excluded.payload_json, expires_at = excluded.expires_at`,
      )
      .run(gridKey, payloadJson, expiresAt);
  }

  public getBuildingsCache(routeKey: string): string | null {
    const row = this.db
      .prepare('SELECT payload_json, expires_at FROM buildings_cache WHERE route_key = ?')
      .get(routeKey) as { payload_json: string; expires_at: number } | undefined;

    if (!row) return null;
    if (Date.now() > row.expires_at) {
      this.db.prepare('DELETE FROM buildings_cache WHERE route_key = ?').run(routeKey);
      return null;
    }
    return row.payload_json;
  }

  public putBuildingsCache(routeKey: string, payloadJson: string, ttlMs: number): void {
    const expiresAt = Date.now() + ttlMs;
    this.db
      .prepare(
        `INSERT INTO buildings_cache (route_key, payload_json, expires_at)
         VALUES (?, ?, ?)
         ON CONFLICT(route_key) DO UPDATE SET payload_json = excluded.payload_json, expires_at = excluded.expires_at`,
      )
      .run(routeKey, payloadJson, expiresAt);
  }

  public getMapTile(tileKey: string): { contentType: string; data: Uint8Array } | null {
    const row = this.db
      .prepare('SELECT content_type, data, expires_at FROM map_tiles_cache WHERE tile_key = ?')
      .get(tileKey) as
      | { content_type: string; data: Uint8Array; expires_at: number }
      | undefined;

    if (!row) return null;
    if (Date.now() > row.expires_at) {
      this.db.prepare('DELETE FROM map_tiles_cache WHERE tile_key = ?').run(tileKey);
      return null;
    }
    return { contentType: row.content_type, data: row.data };
  }

  public putMapTile(
    tileKey: string,
    contentType: string,
    data: Uint8Array,
    ttlMs: number,
  ): void {
    const expiresAt = Date.now() + ttlMs;
    this.db
      .prepare(
        `INSERT INTO map_tiles_cache (tile_key, content_type, data, expires_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(tile_key) DO UPDATE SET
           content_type = excluded.content_type,
           data = excluded.data,
           expires_at = excluded.expires_at`,
      )
      .run(tileKey, contentType, data, expiresAt);
  }

  public saveRoute(route: RoutePackage, isBundled = false): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO routes (
          id, name, region, is_bundled, total_distance_m, total_ascent_m, max_elevation_m, payload_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          name = excluded.name,
          region = excluded.region,
          is_bundled = excluded.is_bundled,
          total_distance_m = excluded.total_distance_m,
          total_ascent_m = excluded.total_ascent_m,
          max_elevation_m = excluded.max_elevation_m,
          payload_json = excluded.payload_json`,
      )
      .run(
        route.id,
        route.name,
        route.region ?? null,
        isBundled ? 1 : 0,
        route.totalDistanceM,
        route.totalAscentM,
        route.maxElevationM,
        JSON.stringify(route),
        now,
      );
  }

  public getRoute(id: string): RoutePackage | null {
    const row = this.db
      .prepare('SELECT payload_json FROM routes WHERE id = ?')
      .get(id) as { payload_json: string } | undefined;

    if (!row) return null;
    return JSON.parse(row.payload_json) as RoutePackage;
  }

  public listRoutes(): RouteSummary[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, region, is_bundled, total_distance_m, total_ascent_m, max_elevation_m, created_at
         FROM routes
         ORDER BY is_bundled DESC, created_at DESC`,
      )
      .all() as Array<{
      id: string;
      name: string;
      region: string | null;
      is_bundled: number;
      total_distance_m: number;
      total_ascent_m: number;
      max_elevation_m: number;
      created_at: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      region: r.region,
      isBundled: r.is_bundled === 1,
      totalDistanceM: r.total_distance_m,
      totalAscentM: r.total_ascent_m,
      maxElevationM: r.max_elevation_m,
      createdAt: r.created_at,
    }));
  }

  public deleteRoute(id: string): boolean {
    const info = this.db
      .prepare('DELETE FROM routes WHERE id = ? AND is_bundled = 0')
      .run(id);
    return Number(info.changes) > 0;
  }

  public getCacheStats(): CacheStats {
    const count = (table: string): number => {
      const row = this.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as {
        c: number;
      };
      return Number(row.c);
    };

    return {
      elevationCells: count('elevation_cache'),
      overpassCorridors: count('overpass_cache'),
      weatherCells: count('weather_cache'),
      routes: count('routes'),
    };
  }

  public close(): void {
    this.db.close();
  }
}
