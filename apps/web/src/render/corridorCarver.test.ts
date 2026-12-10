import { describe, expect, it } from 'vitest';
import type { RoutePackage, RouteStation } from '@swiss-cycling/shared';
import { RouteCorridorCarver } from './corridorCarver.js';

describe('Phase R2 RouteCorridorCarver (Adaptive Subdivision & Road-to-Terrain Alignment)', () => {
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

  it('snaps terrain right beneath road centerline to roadY - 0.28m, blends tightly at shoulders, and leaves nearby hillside houses untouched', () => {
    const carver = new RouteCorridorCarver(route);

    // On centerline (station 10 -> road elevation 1505.0m), even if raw terrain pokes +6m up or dips -8m down
    expect(carver.carveElevation(2_685_000, 1_156_100, 1511)).toBeCloseTo(1504.72, 2);
    expect(carver.carveElevation(2_685_000, 1_156_100, 1497)).toBeCloseTo(1504.72, 2);

    // Tight shoulder blend (~8m off centerline): smoothly between road bed (1504.72) and raw terrain (1516)
    const shoulder = carver.carveElevation(2_685_008, 1_156_100, 1516);
    expect(shoulder).toBeGreaterThan(1506);
    expect(shoulder).toBeLessThan(1515);

    // Adjacent hillside house (15m off centerline): 100% untouched raw terrain (never excavates under houses!)
    expect(carver.carveElevation(2_685_015, 1_156_100, 1522.5)).toBe(1522.5);
  });

  it('subdivides a wide 36m hillside triangle spanning across the road so no midpoint pokes over the asphalt', () => {
    const carver = new RouteCorridorCarver(route);

    // Single huge hillside triangle spanning straight across the road at North=1156100 (roadY = 1505.0m):
    // Left vertex (-18m uphill, 1517m), Right vertex (+18m downhill, 1503m), North vertex (0m, +30m, 1509m)
    const easts = [2_685_000 - 18, 2_685_000 + 18, 2_685_000];
    const norths = [1_156_100, 1_156_100, 1_156_130];
    const elevations = [1517, 1503, 1509];
    const uvs = [0, 0, 1, 0, 0.5, 1];
    const indices = [0, 1, 2];

    const refined = carver.refineAndCarveMesh(easts, norths, elevations, uvs, indices, 3);

    // Verify adaptive subdivision added corridor vertices
    expect(refined.easts.length).toBeGreaterThan(10);

    // Every single subdivided vertex within 5m of road centerline must lie strictly BELOW road elevation!
    for (let i = 0; i < refined.easts.length; i++) {
      const q = carver.queryNearest(refined.easts[i]!, refined.norths[i]!);
      if (q && q.dist < 5.0) {
        expect(refined.elevations[i]!).toBeLessThan(q.roadEleM - 0.2);
      }
    }
  });
});
