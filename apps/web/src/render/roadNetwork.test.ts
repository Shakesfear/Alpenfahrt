import { describe, expect, it } from 'vitest';
import type { RoutePackage, RouteStation } from '@swiss-cycling/shared';
import { filterSurroundingRoadPolylines } from './RoadNetworkSystem.js';
import type { RoadNetworkPolyline } from './SwissLandcoverMask.js';

function makeStation(distanceM: number, east: number, north: number): RouteStation {
  return {
    distanceM,
    lat: 47.48,
    lon: 8.3,
    east,
    north,
    elevationM: 400,
    grade: 0,
    curvature: 0,
    headingRad: 0,
    roadWidthM: 6,
    surface: 'asphalt',
    structure: 'normal',
  };
}

describe('filterSurroundingRoadPolylines (Junction & Surrounding Road Network)', () => {
  // Cycling route goes North 100m, then turns RIGHT (East) at (2665000, 1260100) for 100m
  const stations: RouteStation[] = [];
  for (let i = 0; i <= 10; i++) {
    stations.push(makeStation(i * 10, 2_665_000, 1_260_000 + i * 10));
  }
  for (let i = 1; i <= 10; i++) {
    stations.push(makeStation(100 + i * 10, 2_665_000 + i * 10, 1_260_100));
  }

  const route: RoutePackage = {
    id: 'junction-test',
    name: 'Junction Test',
    isSwiss: true,
    stationSpacingM: 10,
    totalDistanceM: 200,
    totalAscentM: 0,
    totalDescentM: 0,
    minElevationM: 400,
    maxElevationM: 400,
    originLV95: { east: 2_665_000, north: 1_260_000, elevation: 400 },
    boundsLV95: { minEast: 2_665_000, maxEast: 2_665_100, minNorth: 1_260_000, maxNorth: 1_260_100 },
    stations,
  };

  it('suppresses overlapping part of the main road before the junction but keeps the main road continuing straight after the cycling route turns right', () => {
    // Main road runs straight North from north=1260000 to north=1260200 (continuing straight past the right turn!)
    const mainRoad: RoadNetworkPolyline = {
      roadClass: 'primary',
      widthM: 6.8,
      isMajor: true,
      pointsLV95: [
        [2_665_000, 1_260_000],
        [2_665_000, 1_260_200],
      ],
    };

    const runs = filterSurroundingRoadPolylines([mainRoad], route);
    expect(runs.length).toBe(1);
    const kept = runs[0]!;
    // First kept vertex should start right around the junction (north ~ 1260095..1260105), NOT back at 1260000!
    expect(kept.pointsLV95[0]![1]).toBeGreaterThanOrEqual(1_260_090);
    expect(kept.pointsLV95[0]![1]).toBeLessThanOrEqual(1_260_110);
    // And continue all the way straight to north = 1260200
    expect(kept.pointsLV95[kept.pointsLV95.length - 1]![1]).toBeCloseTo(1_260_200, 1);
  });

  it('keeps intersecting cross-streets and drops distant roads > 500m away', () => {
    const crossStreet: RoadNetworkPolyline = {
      roadClass: 'minor',
      widthM: 4.4,
      isMajor: false,
      pointsLV95: [
        [2_664_950, 1_260_050],
        [2_665_050, 1_260_050],
      ],
    };
    const distantRoad: RoadNetworkPolyline = {
      roadClass: 'secondary',
      widthM: 6.0,
      isMajor: true,
      pointsLV95: [
        [2_666_500, 1_261_500],
        [2_666_600, 1_261_500],
      ],
    };

    const runs = filterSurroundingRoadPolylines([crossStreet, distantRoad], route);
    expect(runs.length).toBe(1);
    expect(runs[0]!.isMajor).toBe(false);
    expect(runs[0]!.pointsLV95.length).toBeGreaterThan(10);
  });

  it('builds surrounding road meshes with strictly upward (+Y) front-facing normals', async () => {
    const THREE = await import('three');
    const { FloatingOrigin } = await import('@swiss-cycling/geo');
    const { RoadNetworkSystem } = await import('./RoadNetworkSystem.js');

    const crossStreet: RoadNetworkPolyline = {
      roadClass: 'primary',
      widthM: 6.8,
      isMajor: true,
      pointsLV95: [
        [2_664_950, 1_260_050],
        [2_665_050, 1_260_050],
      ],
    };

    const origin = new FloatingOrigin(route.originLV95, 1200);
    const sys = new RoadNetworkSystem();
    const fakeTerrain = {
      getHeightRevision: () => 1,
      sampleHeightAt: () => 0,
    };
    const dummyMat = new THREE.MeshBasicMaterial();
    const dummySuite = {
      major: dummyMat as never,
      minor: dummyMat as never,
      uniforms: { uWetness: { value: 0 }, uRainIntensity: { value: 0 }, uTime: { value: 0 } } as never,
      dispose: () => dummyMat.dispose(),
    };
    sys.buildFromPolylines([crossStreet], route, origin, fakeTerrain as never, dummySuite);

    expect(sys.getSegmentCounts().major).toBeGreaterThan(10);
    const mesh = sys.group.children[0] as import('three').Mesh;
    const norm = mesh.geometry.getAttribute('normal');
    expect(norm.count).toBeGreaterThan(0);
    let upwardCount = 0;
    for (let i = 0; i < norm.count; i++) {
      if (norm.getY(i) > 0.5) upwardCount++;
    }
    expect(upwardCount).toBe(norm.count);
    sys.dispose();
  });

  it('suppresses ghost parallel twin roads 7m beside the route while preserving a 25-degree diverging Y-fork', () => {
    // Ghost duplicate of the northbound route shifted 7m East (constant offset -> NOT a separate road!)
    const ghostTwin: RoadNetworkPolyline = {
      roadClass: 'secondary',
      widthM: 6.0,
      isMajor: true,
      pointsLV95: [
        [2_665_007, 1_260_000],
        [2_665_007, 1_260_090],
      ],
    };

    // Genuine 25-degree Y-fork branching NW off the northbound route at north = 1260040
    const yFork: RoadNetworkPolyline = {
      roadClass: 'secondary',
      widthM: 6.0,
      isMajor: true,
      pointsLV95: [
        [2_665_000, 1_260_040],
        [2_665_000 - Math.sin((25 * Math.PI) / 180) * 60, 1_260_040 + Math.cos((25 * Math.PI) / 180) * 60],
      ],
    };

    const runs = filterSurroundingRoadPolylines([ghostTwin, yFork], route);
    // Ghost twin MUST be completely suppressed (0 runs), while the 25-degree Y-fork MUST be preserved!
    expect(runs.length).toBe(1);
    const kept = runs[0]!;
    // Kept run is the NW-branching fork (end east < 2664980)
    expect(kept.pointsLV95[kept.pointsLV95.length - 1]![0]).toBeLessThan(2_664_980);
  });
});
