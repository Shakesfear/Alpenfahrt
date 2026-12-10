import { describe, expect, it } from 'vitest';
import type { RouteStation } from '@swiss-cycling/shared';
import { deduplicateSharedRoadStations } from './routeDeduplication.js';

function makeStation(
  distanceM: number,
  east: number,
  north: number,
  elevationM: number,
): RouteStation {
  return {
    distanceM,
    lat: 47.48,
    lon: 8.3,
    east,
    north,
    elevationM,
    grade: 0,
    curvature: 0,
    headingRad: 0,
    roadWidthM: 6,
    surface: 'asphalt',
    structure: 'normal',
  };
}

describe('deduplicateSharedRoadStations (Out-and-Back Single-Road Attachment)', () => {
  it('merges a returning out-and-back track drifted 7m sideways onto the exact outbound road centerline', () => {
    const stations: RouteStation[] = [];
    // Outbound 0..300m going North along east = 2_665_000
    for (let i = 0; i <= 30; i++) {
      stations.push(makeStation(i * 10, 2_665_000, 1_260_000 + i * 10, 400 + i * 0.4));
    }
    // Small turnaround loop at North = 1_260_300..1_260_360 (goes East 40m then back)
    stations.push(makeStation(320, 2_665_020, 1_260_320, 412));
    stations.push(makeStation(340, 2_665_040, 1_260_330, 412));
    stations.push(makeStation(360, 2_665_035, 1_260_310, 412));
    stations.push(makeStation(380, 2_665_015, 1_260_295, 411.5));

    // Return 400..650m going South along the SAME road, drifted +7m East due to GPS noise
    for (let i = 0; i <= 25; i++) {
      const north = 1_260_250 - i * 10;
      const ele = 400 + (25 - i) * 0.4 + 0.8;
      stations.push(makeStation(400 + i * 10, 2_665_007, north, ele));
    }

    const res = deduplicateSharedRoadStations(stations);
    expect(res.mergedCount).toBeGreaterThanOrEqual(20);

    // Outbound stations stay primary (sharedRoad = false)
    for (let i = 0; i <= 25; i++) {
      expect(stations[i]!.sharedRoad).toBe(false);
    }

    // Middle of returning leg is snapped cleanly onto east = 2_665_000 and marked sharedRoad = true
    const midReturn = stations[stations.length - 10]!;
    expect(midReturn.sharedRoad).toBe(true);
    expect(midReturn.east).toBeCloseTo(2_665_000, 1);
  });

  it('does NOT merge a perpendicular 90-degree intersection crossing', () => {
    const stations: RouteStation[] = [];
    // Road A: North-South along east = 2_665_000
    for (let i = 0; i <= 20; i++) {
      stations.push(makeStation(i * 10, 2_665_000, 1_260_000 + i * 10, 400));
    }
    // Loop around far away then cross East-West at north = 1_260_100
    for (let i = 1; i <= 20; i++) {
      stations.push(makeStation(200 + i * 10, 2_664_900 + i * 10, 1_260_100, 400));
    }

    const res = deduplicateSharedRoadStations(stations);
    expect(res.mergedCount).toBe(0);
  });
});
