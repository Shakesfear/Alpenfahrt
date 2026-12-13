import { describe, expect, it } from 'vitest';
import {
  COMPUTE_FOREST_BUDGETS,
  computeForestLodScale,
  MAX_COMPUTE_FOREST_CLUSTERS,
  TREES_PER_GROVE_CLUSTER,
} from './ComputeForestSystem.js';

describe('ComputeForestSystem (Phase W5 Part 2)', () => {
  it('morphs cleanly between hero roadside trees (<52m) and distant valley conifer groves', () => {
    // Inside hero botanical zone -> hidden (0) so hero spruces own the roadside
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

  it('scales valley-wide GPU compute forest budgets up to 80,000+ trees on Ultra', () => {
    expect(COMPUTE_FOREST_BUDGETS.low.clusterCount).toBe(0);
    expect(COMPUTE_FOREST_BUDGETS.medium.clusterCount * TREES_PER_GROVE_CLUSTER).toBeGreaterThan(15_000);
    expect(COMPUTE_FOREST_BUDGETS.high.clusterCount * TREES_PER_GROVE_CLUSTER).toBeGreaterThan(50_000);
    expect(COMPUTE_FOREST_BUDGETS.ultra.clusterCount).toBe(MAX_COMPUTE_FOREST_CLUSTERS);
    expect(COMPUTE_FOREST_BUDGETS.ultra.clusterCount * TREES_PER_GROVE_CLUSTER).toBeGreaterThanOrEqual(80_000);
  });
});
