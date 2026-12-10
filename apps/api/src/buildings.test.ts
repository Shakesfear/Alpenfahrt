import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BuildingFootprint } from '@swiss-cycling/shared';
import { createApp, type AppInstance } from './app.js';
import { classifyOsmBuilding } from './services/osmBuildingService.js';

describe('OSM Building Classification & Corridor Streaming API', () => {
  let instance: AppInstance | null = null;

  afterEach(async () => {
    if (instance) {
      await instance.close();
      instance = null;
    }
  });

  it('classifies authentic Swiss building archetypes, heights, and roof shapes from OSM tags', () => {
    const church = classifyOsmBuilding({ building: 'church' }, 1180, 320);
    expect(church.style).toBe('church');
    expect(church.roofShape).toBe('pyramidal');
    expect(church.heightM).toBeGreaterThan(12);

    const barn = classifyOsmBuilding({ building: 'barn', 'building:levels': '1' }, 1650, 90);
    expect(barn.style).toBe('barn');
    expect(barn.roofMaterial).toBe('slate');

    const chalet = classifyOsmBuilding({ building: 'house', 'building:levels': '2' }, 1550, 120);
    expect(chalet.style).toBe('chalet');
    expect(chalet.roofShape).toBe('gabled');
    expect(chalet.heightM).toBeCloseTo(6.8, 1);

    const modern = classifyOsmBuilding(
      { building: 'commercial', height: '12.5 m', 'roof:shape': 'flat' },
      520,
      500,
    );
    expect(modern.style).toBe('modern');
    expect(modern.roofShape).toBe('flat');
    expect(modern.heightM).toBe(12.5);
  });

  it('fetches real OSM buildings along a Swiss pass, snaps to swissALTI3D, and serves repeats from SQLite cache', async () => {
    let overpassCalls = 0;
    let swisstopoCalls = 0;

    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

      if (url.includes('overpass')) {
        overpassCalls++;
        // Two real-sized buildings near Airolo (start of Gotthard Tremola, ~30m off road)
        return new Response(
          JSON.stringify({
            elements: [
              {
                type: 'way',
                id: 50001,
                tags: { building: 'house', 'building:levels': '3', name: 'Casa Airolo' },
                geometry: [
                  { lat: 46.5288, lon: 8.6102 },
                  { lat: 46.5288, lon: 8.6104 },
                  { lat: 46.52895, lon: 8.6104 },
                  { lat: 46.52895, lon: 8.6102 },
                  { lat: 46.5288, lon: 8.6102 },
                ],
              },
              {
                type: 'way',
                id: 50002,
                tags: { building: 'church', name: 'Chiesa di San Nazario' },
                geometry: [
                  { lat: 46.5281, lon: 8.6099 },
                  { lat: 46.5281, lon: 8.6102 },
                  { lat: 46.52835, lon: 8.6102 },
                  { lat: 46.52835, lon: 8.6099 },
                  { lat: 46.5281, lon: 8.6099 },
                ],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('profile.json')) {
        swisstopoCalls++;
        const params = new URLSearchParams(String(init?.body ?? ''));
        const geom = JSON.parse(params.get('geom') ?? '{}') as {
          coordinates: Array<[number, number]>;
        };
        const out = geom.coordinates.map(([e, n], idx) => ({
          easting: e,
          northing: n,
          alts: { COMB: 1178.5 + idx * 4.2 },
        }));
        return new Response(JSON.stringify(out), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      return new Response('Not Found', { status: 404 });
    });

    instance = await createApp({ dbPath: ':memory:', fetchFn: mockFetch as typeof fetch });

    const r1 = await instance.app.inject({
      method: 'GET',
      url: '/api/routes/swiss-gotthard-tremola/buildings',
    });
    expect(r1.statusCode).toBe(200);
    const body1 = r1.json() as {
      buildings: BuildingFootprint[];
      cacheHit: boolean;
      source: string;
    };
    expect(body1.source).toBe('osm-overpass');
    expect(body1.cacheHit).toBe(false);
    expect(body1.buildings).toHaveLength(2);
    expect(overpassCalls).toBe(1);
    expect(swisstopoCalls).toBe(1);

    // Check swissALTI3D snapped ground elevation and styles
    const church = body1.buildings.find((b) => b.style === 'church');
    expect(church).toBeDefined();
    expect(church!.footprintLV95).toHaveLength(4);
    expect(church!.centroidLV95.elevation).toBeGreaterThan(1175);

    // Second request hits persistent SQLite cache with 0 upstream calls
    const r2 = await instance.app.inject({
      method: 'GET',
      url: '/api/routes/swiss-gotthard-tremola/buildings',
    });
    expect(r2.statusCode).toBe(200);
    const body2 = r2.json() as typeof body1;
    expect(body2.cacheHit).toBe(true);
    expect(body2.buildings).toHaveLength(2);
    expect(overpassCalls).toBe(1);
    expect(swisstopoCalls).toBe(1);
  });
});
