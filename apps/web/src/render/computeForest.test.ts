import { describe, expect, it } from 'vitest';
import {
  COMPUTE_FOREST_BUDGETS,
  computeForestLodScale,
  MAX_COMPUTE_FOREST_CLUSTERS,
  TREES_PER_GROVE_CLUSTER,
} from './ComputeForestSystem.js';
import {
  octahedralHemisphereDecode,
  octahedralHemisphereEncode,
} from './OctahedralImpostorBaker.js';

describe('ComputeForestSystem (Octahedral Impostor Valley Forest)', () => {
  it('morphs cleanly between hero roadside trees (<52m) and distant valley impostor forests', () => {
    // Inside hero botanical zone -> hidden (0) so hero 3D trees own the roadside
    expect(computeForestLodScale(20, 720)).toBe(0);
    expect(computeForestLodScale(50, 720)).toBe(0);

    // Mid-valley hillside -> full 1.0 scale
    expect(computeForestLodScale(250, 720)).toBeCloseTo(1.0, 5);

    // Smooth horizon fade-out near maxDistM
    const nearEdge = computeForestLodScale(680, 720);
    expect(nearEdge).toBeGreaterThan(0);
    expect(nearEdge).toBeLessThan(0.5);
    expect(computeForestLodScale(740, 720)).toBe(0);
  });

  it('scales valley-wide GPU compute forest budgets up to 50,000+ trees on Ultra', () => {
    expect(COMPUTE_FOREST_BUDGETS.low.clusterCount).toBe(0);
    expect(COMPUTE_FOREST_BUDGETS.medium.clusterCount * TREES_PER_GROVE_CLUSTER).toBeGreaterThan(10_000);
    expect(COMPUTE_FOREST_BUDGETS.high.clusterCount * TREES_PER_GROVE_CLUSTER).toBeGreaterThan(30_000);
    expect(COMPUTE_FOREST_BUDGETS.ultra.clusterCount).toBe(MAX_COMPUTE_FOREST_CLUSTERS);
    expect(COMPUTE_FOREST_BUDGETS.ultra.clusterCount * TREES_PER_GROVE_CLUSTER).toBeGreaterThanOrEqual(50_000);
  });

  it('round-trips upper-hemisphere octahedral impostor encode/decode accurately', () => {
    const dirs: Array<[number, number, number]> = [
      [0, 1, 0],
      [1, 0, 0],
      [-1, 0, 0],
      [0, 0, 1],
      [0, 0, -1],
      [0.5, 0.7071, 0.5],
      [-0.6, 0.529, 0.6],
    ];
    for (const [x, y, z] of dirs) {
      const len = Math.hypot(x, y, z);
      const nx = x / len;
      const ny = y / len;
      const nz = z / len;
      const [u, v] = octahedralHemisphereEncode(nx, ny, nz);
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThanOrEqual(1);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
      const [dx, dy, dz] = octahedralHemisphereDecode(u, v);
      expect(dx).toBeCloseTo(nx, 4);
      expect(dy).toBeCloseTo(ny, 4);
      expect(dz).toBeCloseTo(nz, 4);
    }
  });
});
