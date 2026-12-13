import { describe, expect, it } from 'vitest';
import { interpolateGhostDistance } from './LivingWorldSystem.js';

describe('LivingWorldSystem Ghost Pacer Interpolation', () => {
  it('returns null for empty ghost samples and interpolates linearly within ride bounds', () => {
    expect(interpolateGhostDistance([], 5)).toBeNull();

    const samples = [
      { elapsedSec: 0, distanceM: 0 },
      { elapsedSec: 10, distanceM: 80 },
      { elapsedSec: 25, distanceM: 230 },
    ];
    expect(interpolateGhostDistance(samples, -1)).toBe(0);
    expect(interpolateGhostDistance(samples, 5)).toBeCloseTo(40, 3);
    expect(interpolateGhostDistance(samples, 17.5)).toBeCloseTo(155, 3);
    expect(interpolateGhostDistance(samples, 60)).toBe(230);
  });
});
