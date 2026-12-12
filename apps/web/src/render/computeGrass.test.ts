import { describe, expect, it } from 'vitest';
import {
  COMPUTE_GRASS_BUDGETS,
  computeToroidalCellCoord,
  MAX_COMPUTE_FERNS,
  MAX_COMPUTE_GRASS,
} from './ComputeGrassSystem.js';

describe('ComputeGrassSystem (Phase W5)', () => {
  it('locks toroidal cells to deterministic world coordinates around the moving rider', () => {
    const gridDim = 64;
    const spacing = 1.0;
    const span = gridDim * spacing;

    // For a given grid cell, moving the rider slightly within the span must keep the cell's world position identical!
    const posA = computeToroidalCellCoord(12, gridDim, spacing, 10.0);
    const posB = computeToroidalCellCoord(12, gridDim, spacing, 14.5);
    expect(posA).toBeCloseTo(posB, 6);

    // Every wrapped coordinate must stay strictly within [center - span/2, center + span/2)
    for (const center of [-500.3, 0, 1234.7]) {
      for (let i = 0; i < gridDim; i++) {
        const w = computeToroidalCellCoord(i, gridDim, spacing, center);
        expect(w).toBeGreaterThanOrEqual(center - span * 0.5 - 1e-6);
        expect(w).toBeLessThanOrEqual(center + span * 0.5 + 1e-6);
      }
    }
  });

  it('scales GPU compute instance budgets monotonically across quality tiers', () => {
    expect(COMPUTE_GRASS_BUDGETS.low.grassCount).toBe(0);
    expect(COMPUTE_GRASS_BUDGETS.medium.grassCount).toBeGreaterThan(10_000);
    expect(COMPUTE_GRASS_BUDGETS.high.grassCount).toBeGreaterThan(COMPUTE_GRASS_BUDGETS.medium.grassCount);
    expect(COMPUTE_GRASS_BUDGETS.ultra.grassCount).toBe(MAX_COMPUTE_GRASS);
    expect(COMPUTE_GRASS_BUDGETS.ultra.fernCount).toBe(MAX_COMPUTE_FERNS);
  });
});
