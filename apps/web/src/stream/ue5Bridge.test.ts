import { describe, expect, it } from 'vitest';
import type { RoutePackage } from '@swiss-cycling/shared';
import { buildCompactRoutePayload } from './Ue5BridgeClient.js';

describe('Ue5BridgeClient Route Payload Serialization', () => {
  it('compacts RoutePackage into georeferenced WGS84 stations for UE5 Cesium', () => {
    const mockRoute: RoutePackage = {
      id: 'swiss-gotthard-tremola',
      name: 'St. Gotthard Pass',
      region: 'Ticino',
      isSwiss: true,
      originLV95: { east: 2686500, north: 1153500, elevation: 1175 },
      totalDistanceM: 13100,
      totalAscentM: 932,
      totalDescentM: 0,
      minElevationM: 1170,
      maxElevationM: 2091,
      stationSpacingM: 10,
      boundsLV95: { minEast: 2686000, maxEast: 2687000, minNorth: 1153000, maxNorth: 1154000 },
      stations: [
        {
          distanceM: 0,
          lat: 46.5284123,
          lon: 8.6092154,
          east: 2686500,
          north: 1153500,
          elevationM: 1175.4,
          grade: 0.06,
          headingRad: 0.12345,
          curvature: 0.001,
          roadWidthM: 6.5,
          surface: 'asphalt',
          structure: 'normal',
        },
        {
          distanceM: 10,
          lat: 46.5285012,
          lon: 8.6093001,
          east: 2686506,
          north: 1153508,
          elevationM: 1176.0,
          grade: 0.06,
          headingRad: 0.12345,
          curvature: 0.001,
          roadWidthM: 5.5,
          surface: 'cobblestone',
          structure: 'bridge',
        },
      ],
    };

    const payload = buildCompactRoutePayload(mockRoute) as {
      type: string;
      routeId: string;
      originLat: number;
      stations: Array<{ d: number; surf: string; str: string }>;
    };

    expect(payload.type).toBe('route_loaded');
    expect(payload.routeId).toBe('swiss-gotthard-tremola');
    expect(payload.originLat).toBeCloseTo(46.5284123, 5);
    expect(payload.stations).toHaveLength(2);
    expect(payload.stations[1]?.surf).toBe('cobblestone');
    expect(payload.stations[1]?.str).toBe('bridge');
  });
});
