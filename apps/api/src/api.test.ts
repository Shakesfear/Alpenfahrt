import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoutePackage } from '@swiss-cycling/shared';
import { createApp, type AppInstance } from './app.js';

function makeSampleTremolaGpx(): string {
  // 15 points climbing North near Airolo -> Tremola (~750m) with intentionally noisy GPS altitudes
  const pts: string[] = [];
  for (let i = 0; i <= 15; i++) {
    const lat = 46.543 + i * 0.00045;
    const lon = 8.577;
    // Noisy GPX altitude (wrong offset + sawtooth noise) that swissALTI3D should replace
    const noisyEle = 1200 + i * 3 + (i % 2 === 0 ? 18 : -14);
    pts.push(
      `<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"><ele>${noisyEle.toFixed(1)}</ele></trkpt>`,
    );
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
    <gpx version="1.1">
      <trk><name>Tremola Test Upload</name><trkseg>${pts.join('')}</trkseg></trk>
    </gpx>`;
}

describe('@swiss-cycling/api Integration Suite', () => {
  let instance: AppInstance | null = null;

  afterEach(async () => {
    if (instance) {
      await instance.close();
      instance = null;
    }
  });

  it('serves health check and seeds 4 curated Swiss alpine passes', async () => {
    instance = await createApp({ dbPath: ':memory:' });

    const healthRes = await instance.app.inject({ method: 'GET', url: '/api/health' });
    expect(healthRes.statusCode).toBe(200);
    const health = healthRes.json();
    expect(health.status).toBe('ok');
    expect(health.cache.routes).toBe(4);

    const listRes = await instance.app.inject({ method: 'GET', url: '/api/routes' });
    expect(listRes.statusCode).toBe(200);
    const list = listRes.json() as { routes: Array<{ id: string; isBundled: boolean }> };
    expect(list.routes).toHaveLength(4);
    expect(list.routes.map((r) => r.id)).toEqual(
      expect.arrayContaining([
        'swiss-gotthard-tremola',
        'swiss-furka-east',
        'swiss-albula-bergun',
        'swiss-susten-east',
      ]),
    );

    // Fetch Gotthard Tremola and verify cobblestones & gallery metadata exist
    const tremolaRes = await instance.app.inject({
      method: 'GET',
      url: '/api/routes/swiss-gotthard-tremola',
    });
    expect(tremolaRes.statusCode).toBe(200);
    const { route } = tremolaRes.json() as { route: RoutePackage };
    expect(route.isSwiss).toBe(true);
    expect(route.stations.some((s) => s.surface === 'cobblestone')).toBe(true);
    expect(route.stations.some((s) => s.structure === 'gallery')).toBe(true);

    // Bundled routes cannot be deleted
    const delRes = await instance.app.inject({
      method: 'DELETE',
      url: '/api/routes/swiss-gotthard-tremola',
    });
    expect(delRes.statusCode).toBe(400);
  });

  it('conditions GPX via swissALTI3D + OSM Overpass and serves repeat imports from SQLite cache', async () => {
    let swisstopoCalls = 0;
    let overpassCalls = 0;

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.includes('profile.json')) {
        swisstopoCalls++;
        const params = new URLSearchParams(String(init?.body ?? ''));
        const geom = JSON.parse(params.get('geom') ?? '{}') as {
          coordinates: Array<[number, number]>;
        };
        // Return clean 8% climbing elevation profile starting at 1600m
        const payload = geom.coordinates.map(([e, n], idx) => ({
          easting: e,
          northing: n,
          alts: { COMB: 1600 + idx * 0.4 },
        }));
        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (url.includes('overpass-api')) {
        overpassCalls++;
        const overpassJson = {
          elements: [
            {
              type: 'way',
              id: 1001,
              tags: {
                highway: 'unclassified',
                surface: 'cobblestone',
                width: '4.4',
                name: 'Via Tremola',
              },
              geometry: [
                { lat: 46.543, lon: 8.577 },
                { lat: 46.5465, lon: 8.577 },
              ],
            },
            {
              type: 'way',
              id: 1002,
              tags: {
                highway: 'secondary',
                surface: 'asphalt',
                tunnel: 'avalanche_protector',
                lanes: '2',
                name: 'Galleria Tremola',
              },
              geometry: [
                { lat: 46.5466, lon: 8.577 },
                { lat: 46.551, lon: 8.577 },
              ],
            },
          ],
        };
        return new Response(JSON.stringify(overpassJson), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('Not Found', { status: 404 });
    });

    instance = await createApp({ dbPath: ':memory:', fetchFn: mockFetch as typeof fetch });
    const gpxXml = makeSampleTremolaGpx();

    // First import: hits mocked swisstopo & Overpass
    const res1 = await instance.app.inject({
      method: 'POST',
      url: '/api/routes/import',
      payload: { gpxXml, region: 'Ticino', stationSpacingM: 5 },
    });
    expect(res1.statusCode).toBe(201);
    const body1 = res1.json() as {
      route: RoutePackage;
      diagnostics: {
        elevationFetchedFromApi: number;
        elevationCacheHits: number;
        osmCacheHit: boolean;
        osmMatchedStations: number;
        warnings: string[];
      };
    };

    expect(swisstopoCalls).toBe(1);
    expect(overpassCalls).toBe(1);
    expect(body1.diagnostics.warnings).toHaveLength(0);
    expect(body1.diagnostics.elevationFetchedFromApi).toBeGreaterThan(100);
    expect(body1.diagnostics.osmCacheHit).toBe(false);
    expect(body1.diagnostics.osmMatchedStations).toBeGreaterThan(100);

    // Elevation should now start near 1600m (swisstopo), NOT 1200m (noisy GPX)
    expect(body1.route.minElevationM).toBeGreaterThan(1595);
    expect(body1.route.stations.some((s) => s.surface === 'cobblestone')).toBe(true);
    expect(body1.route.stations.some((s) => s.structure === 'gallery')).toBe(true);
    expect(body1.route.stations.some((s) => s.placeName === 'Via Tremola')).toBe(true);

    // Second import of identical GPX: 100% SQLite cache hit, 0 new upstream API calls
    const res2 = await instance.app.inject({
      method: 'POST',
      url: '/api/routes/import',
      payload: { gpxXml, region: 'Ticino', stationSpacingM: 5 },
    });
    expect(res2.statusCode).toBe(201);
    const body2 = res2.json() as typeof body1 & { diagnostics: { durationMs: number } };
    expect(swisstopoCalls).toBe(1);
    expect(overpassCalls).toBe(1);
    expect(body2.diagnostics.elevationFetchedFromApi).toBe(0);
    expect(body2.diagnostics.elevationCacheHits).toBe(body2.route.stations.length);
    expect(body2.diagnostics.osmCacheHit).toBe(true);
    expect(body2.diagnostics.durationMs).toBeLessThan(150);

    // User-imported route can be deleted cleanly
    const delRes = await instance.app.inject({
      method: 'DELETE',
      url: `/api/routes/${body1.route.id}`,
    });
    expect(delRes.statusCode).toBe(200);
  });

  it('degrades gracefully when upstream swisstopo and Overpass return 503/429', async () => {
    const failingFetch = vi.fn(async () => new Response('Service Unavailable', { status: 503 }));
    instance = await createApp({ dbPath: ':memory:', fetchFn: failingFetch as typeof fetch });

    const res = await instance.app.inject({
      method: 'POST',
      url: '/api/routes/import',
      payload: { gpxXml: makeSampleTremolaGpx() },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      route: RoutePackage;
      diagnostics: { warnings: string[]; elevationFallbackUsed: number };
    };
    expect(body.route.stations.length).toBeGreaterThan(100);
    expect(body.diagnostics.elevationFallbackUsed).toBeGreaterThan(0);
    expect(body.diagnostics.warnings.length).toBe(2);
  });

  it('serves live Open-Meteo Swiss weather with grid caching and curated presets', async () => {
    let weatherCalls = 0;
    const mockFetch = vi.fn(async () => {
      weatherCalls++;
      return new Response(
        JSON.stringify({
          elevation: 2429,
          current: {
            time: '2026-07-14T10:30',
            temperature_2m: 8.5,
            relative_humidity_2m: 62,
            precipitation: 0.0,
            cloud_cover: 30,
            pressure_msl: 1019.2,
            wind_speed_10m: 4.5,
            wind_direction_10m: 240,
            weather_code: 2,
          },
          hourly: {
            freezing_level_height: [3450],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    instance = await createApp({ dbPath: ':memory:', fetchFn: mockFetch as typeof fetch });

    const presetsRes = await instance.app.inject({ method: 'GET', url: '/api/weather/presets' });
    expect(presetsRes.statusCode).toBe(200);
    expect(Object.keys(presetsRes.json().presets)).toContain('valley_fog');

    const w1 = await instance.app.inject({
      method: 'GET',
      url: '/api/weather?lat=46.5725&lon=8.4150',
    });
    expect(w1.statusCode).toBe(200);
    const body1 = w1.json();
    expect(body1.cacheHit).toBe(false);
    expect(body1.source).toBe('open-meteo');
    expect(body1.weather.temperatureC).toBe(8.5);
    expect(body1.weather.freezingLevelM).toBe(3450);
    expect(body1.weather.timeOfDayHours).toBeCloseTo(10.5, 4);

    // Nearby query within same 0.05 deg grid cell hits SQLite cache
    const w2 = await instance.app.inject({
      method: 'GET',
      url: '/api/weather?lat=46.5710&lon=8.4140',
    });
    expect(w2.statusCode).toBe(200);
    expect(w2.json().cacheHit).toBe(true);
    expect(weatherCalls).toBe(1);
  });
});
