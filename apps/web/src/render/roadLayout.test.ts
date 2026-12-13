import { describe, expect, it } from 'vitest';
import type { RoutePackage, RouteStation } from '@swiss-cycling/shared';
import {
  buildContinuousGuardrailRuns,
  computeBarrierPlacements,
  computeClimbMilestones,
  computeJunctionOpenSides,
  findStructureRuns,
} from './roadLayout.js';

function makeStation(overrides: Partial<RouteStation> = {}): RouteStation {
  return {
    distanceM: 0,
    lat: 46.55,
    lon: 8.57,
    east: 2_685_000,
    north: 1_156_000,
    elevationM: 1500,
    grade: 0.075,
    curvature: 0,
    headingRad: 0,
    roadWidthM: 6,
    surface: 'asphalt',
    structure: 'normal',
    ...overrides,
  };
}

describe('Week 4 Road Corridor Layout Heuristics', () => {
  it('groups contiguous tunnel, gallery, and bridge runs cleanly', () => {
    const stations: RouteStation[] = [
      makeStation({ structure: 'normal' }),
      makeStation({ structure: 'tunnel' }),
      makeStation({ structure: 'tunnel' }),
      makeStation({ structure: 'normal' }),
      makeStation({ structure: 'bridge' }),
      makeStation({ structure: 'tunnel' }),
    ];

    expect(findStructureRuns(stations, 'tunnel')).toEqual([
      { structure: 'tunnel', startIndex: 1, endIndex: 2 },
      { structure: 'tunnel', startIndex: 5, endIndex: 5 },
    ]);
    expect(findStructureRuns(stations, 'bridge')).toEqual([
      { structure: 'bridge', startIndex: 4, endIndex: 4 },
    ]);
  });

  it('places steel guardrails on outer sweep of curves, both sides on bridges, and granite parapets on cobbles', () => {
    const stations: RouteStation[] = [
      makeStation({ curvature: 0.01 }), // Right turn -> outer edge is left (-1)
      makeStation({ curvature: -0.01 }), // Left turn -> outer edge is right (+1)
      makeStation({ structure: 'bridge' }), // Both sides (-1 and +1)
      makeStation({ surface: 'cobblestone', curvature: 0 }), // Historic granite parapet
      makeStation({ structure: 'tunnel', curvature: 0.02 }), // No barriers inside tunnel
    ];

    const barriers = computeBarrierPlacements(stations);
    expect(barriers).toEqual([
      { stationIndex: 0, side: -1, kind: 'guardrail' },
      { stationIndex: 1, side: 1, kind: 'guardrail' },
      { stationIndex: 2, side: -1, kind: 'guardrail' },
      { stationIndex: 2, side: 1, kind: 'guardrail' },
      { stationIndex: 3, side: 1, kind: 'granite_parapet' },
    ]);
  });

  it('places pass summit sign and km-to-summit climb countdown signs with accurate average grades', () => {
    const stations: RouteStation[] = [];
    // 6 km climb at steady 8% grade from 1600m -> 2080m
    for (let i = 0; i <= 600; i++) {
      const d = i * 10;
      stations.push(
        makeStation({
          distanceM: d,
          elevationM: 1600 + d * 0.08,
          grade: 0.08,
        }),
      );
    }

    const route: RoutePackage = {
      id: 'test-pass',
      name: 'Furka Pass — Test',
      isSwiss: true,
      stationSpacingM: 10,
      totalDistanceM: 6000,
      totalAscentM: 480,
      totalDescentM: 0,
      minElevationM: 1600,
      maxElevationM: 2080,
      originLV95: { east: 2_685_000, north: 1_156_000, elevation: 1600 },
      boundsLV95: { minEast: 2_685_000, maxEast: 2_691_000, minNorth: 1_156_000, maxNorth: 1_162_000 },
      stations,
    };

    const milestones = computeClimbMilestones(route);
    expect(milestones[0]?.kind).toBe('summit');
    expect(milestones[0]?.elevationM).toBe(2080);

    const kmSigns = milestones.filter((m) => m.kind === 'km_countdown');
    expect(kmSigns.map((k) => k.kmRemaining)).toEqual([1, 2, 3, 5]);
    for (const sign of kmSigns) {
      expect(sign.avgGradePct).toBeCloseTo(8.0, 1);
    }
  });

  it('merges short guardrail gaps, drops tiny isolated stubs, and respects building-blocked stations', () => {
    const stations: RouteStation[] = [];
    for (let i = 0; i < 40; i++) {
      stations.push(makeStation({ distanceM: i * 3 }));
    }
    // Two runs separated by a 12m gap (indices 2..8 and 12..18) + tiny 6m stub (30..32)
    const active = new Set<number>([2, 3, 4, 5, 6, 7, 8, 12, 13, 14, 15, 16, 17, 18, 30, 31, 32]);
    const runs = buildContinuousGuardrailRuns(stations, active, undefined, 24, 12);
    expect(runs).toEqual([{ startIndex: 2, endIndex: 18 }]);

    // If a building sits at station 10 inside the gap, the two runs must stay separate rather than spanning across the house
    const blocked = new Set<number>([10]);
    const splitRuns = buildContinuousGuardrailRuns(stations, active, blocked, 24, 12);
    expect(splitRuns).toEqual([
      { startIndex: 2, endIndex: 8 },
      { startIndex: 12, endIndex: 18 },
    ]);
  });

  it('opens the exact road side at forks and T-junctions while keeping the opposite side closed', () => {
    const stations: RouteStation[] = [];
    const rightsENU: Array<{ east: number; north: number }> = [];
    // Straight Northbound road from north=1200000 to 1200100 (spacing 2.5m)
    for (let i = 0; i <= 40; i++) {
      stations.push(
        makeStation({
          distanceM: i * 2.5,
          east: 2_665_000,
          north: 1_200_000 + i * 2.5,
          roadWidthM: 6,
        }),
      );
      rightsENU.push({ east: 1, north: 0 }); // Facing North -> Right (+1) is East, Left (-1) is West
    }

    // Side road branching OFF to the LEFT (West) at north = 1200050 (station index 20)
    const leftFork = {
      widthM: 6.0,
      pointsLV95: [
        [2_665_000, 1_200_050],
        [2_664_950, 1_200_065],
      ] as const,
    };

    const open = computeJunctionOpenSides(stations, rightsENU, [leftFork]);
    // Left side (-1) MUST be cleared right across the fork mouth (station 20 +/- padding)
    expect(open[-1].has(20)).toBe(true);
    expect(open[-1].has(19)).toBe(true);
    expect(open[-1].has(21)).toBe(true);
    // Far from the fork on the left side stays closed
    expect(open[-1].has(2)).toBe(false);
    expect(open[-1].has(38)).toBe(false);
    // Opposite (Right / +1) side has no fork and stays completely closed
    expect(open[1].size).toBe(0);
  });
});
