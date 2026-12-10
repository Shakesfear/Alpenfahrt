import { describe, expect, it } from 'vitest';
import type { RoutePackage, RouteStation } from '@swiss-cycling/shared';
import { RouteCorridorCarver } from './corridorCarver.js';

describe('Phase R2 RouteCorridorCarver (Road-to-Terrain Alignment)', () => {
  const stations: RouteStation[] = [];
  for (let i = 0; i <= 20; i++) {
    stations.push({
      distanceM: i * 10,
      lat: 46.55,
      lon: 8.57,
      east: 2_685_000,
      north: 1_156_000 + i * 10,
      elevationM: 1500 + i * 0.5,
      grade: 0.05,
      curvature: 0,
      headingRad: 0,
      roadWidthM: 6,
      surface: 'asphalt',
      structure: 'normal',
    });
  }

  const route: RoutePackage = {
    id: 'carve-test',
    name: 'Carve Test',
    isSwiss: true,
    stationSpacingM: 10,
    totalDistanceM: 200,
    totalAscentM: 10,
    totalDescentM: 0,
    minElevationM: 1500,
    maxElevationM: 1510,
    originLV95: { east: 2_685_000, north: 1_156_000, elevation: 1500 },
    boundsLV95: { minEast: 2_685_000, maxEast: 2_685_000, minNorth: 1_156_000, maxNorth: 1_156_200 },
    stations,
  };

  it('snaps terrain right beneath road centerline to roadY - 0.16m, blends smoothly at shoulders, and leaves distant terrain untouched', () => {
    const carver = new RouteCorridorCarver(route);

    // On centerline (station 10 -> road elevation 1505.0m), even if raw terrain pokes +6m up or dips -8m down
    expect(carver.carveElevation(2_685_000, 1_156_100, 1511)).toBeCloseTo(1504.84, 2);
    expect(carver.carveElevation(2_685_000, 1_156_100, 1497)).toBeCloseTo(1504.84, 2);

    // Mid-shoulder blend (~18m off centerline): smoothly between road bed (1504.84) and raw terrain (1520)
    const shoulder = carver.carveElevation(2_685_018, 1_156_100, 1520);
    expect(shoulder).toBeGreaterThan(1506);
    expect(shoulder).toBeLessThan(1519);

    // Far away (50m off centerline): untouched raw terrain
    expect(carver.carveElevation(2_685_050, 1_156_100, 1542.5)).toBe(1542.5);
  });
});
