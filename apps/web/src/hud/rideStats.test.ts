import { describe, expect, it } from 'vitest';
import {
  accumulateRideAverages,
  computeGhostGap,
  createRideAverages,
  formatGapSeconds,
  formatGhostDistance,
  getRideAveragesSnapshot,
  interpolateGhostElapsedAtDistance,
  normalizeGhostSamples,
  resetRideAverages,
} from './rideStats.js';

describe('RideAveragesAccumulator', () => {
  it('returns null averages until at least 0.25 s of moving time accumulates and ignores invalid HR', () => {
    const acc = createRideAverages();
    accumulateRideAverages(acc, 0.1, 200, 10, 150, 90);
    expect(getRideAveragesSnapshot(acc)).toEqual({
      movingSec: 0,
      avgPowerW: null,
      avgCadenceRpm: null,
      avgHeartRateBpm: null,
      avgSpeedKmh: null,
    });

    resetRideAverages(acc);
    // 2 s at 200 W, 10 m/s, HR 140, 88 rpm
    accumulateRideAverages(acc, 2, 200, 10, 140, 88);
    // 2 s coasting at 0 W, 12 m/s, HR dropped/off-body (0 / null), 0 rpm / null
    accumulateRideAverages(acc, 1, 0, 12, null, 0);
    accumulateRideAverages(acc, 1, 0, 12, 12, null);

    const snap = getRideAveragesSnapshot(acc);
    expect(snap.movingSec).toBeCloseTo(4, 5);
    expect(snap.avgPowerW).toBeCloseTo(100, 5);
    expect(snap.avgCadenceRpm).toBeCloseTo(88, 5);
    expect(snap.avgSpeedKmh).toBeCloseTo(11 * 3.6, 5);
    expect(snap.avgHeartRateBpm).toBeCloseTo(140, 5);

    resetRideAverages(acc);
    expect(getRideAveragesSnapshot(acc).avgPowerW).toBeNull();
    expect(getRideAveragesSnapshot(acc).avgCadenceRpm).toBeNull();
  });
});

describe('PR Ghost gap calculation', () => {
  const samples = [
    { elapsedSec: 0, distanceM: 0 },
    { elapsedSec: 1, distanceM: 0 },
    { elapsedSec: 2, distanceM: 0 },
    { elapsedSec: 12, distanceM: 100 },
    { elapsedSec: 22, distanceM: 200 },
  ];

  it('trims leading stationary wait-time and collapses mid-ride pauses in PR samples', () => {
    const raw = [
      { elapsedSec: 0, distanceM: 0 },
      { elapsedSec: 10, distanceM: 0 },
      { elapsedSec: 28, distanceM: 0 },
      { elapsedSec: 29, distanceM: 2 },
      { elapsedSec: 39, distanceM: 102 },
      { elapsedSec: 50, distanceM: 102 }, // 11 s mid-ride pause
      { elapsedSec: 60, distanceM: 202 },
    ];
    const norm = normalizeGhostSamples(raw);
    expect(norm.samples).toEqual([
      { elapsedSec: 0, distanceM: 0 },
      { elapsedSec: 1, distanceM: 2 },
      { elapsedSec: 11, distanceM: 102 },
      { elapsedSec: 21, distanceM: 202 },
    ]);
    expect(norm.movingDurationSec).toBe(21);
    expect(norm.totalDistanceM).toBe(202);
    expect(norm.avgSpeedKmh).toBeCloseTo((202 / 21) * 3.6, 4);
  });

  it('handles flat 0 m start lines and inverse distance-to-time interpolation', () => {
    expect(interpolateGhostElapsedAtDistance(samples, 0)).toBe(0);
    expect(interpolateGhostElapsedAtDistance(samples, 50)).toBeCloseTo(7, 5);
    expect(interpolateGhostElapsedAtDistance(samples, 100)).toBeCloseTo(12, 5);
    expect(interpolateGhostElapsedAtDistance(samples, 200)).toBeCloseTo(22, 5);
    expect(interpolateGhostElapsedAtDistance(samples, 201)).toBeNull();
  });

  it('reports ahead, behind, even, and post-PR-finish gaps accurately', () => {
    const even = computeGhostGap(samples, 0, 0, 0);
    expect(even?.status).toBe('even');
    expect(even?.deltaM).toBe(0);
    expect(even?.deltaSec).toBe(0);

    // At t=7 s, ghost is at 50 m; rider is at 100 m (which ghost hit at t=12 s -> 5 s ahead)
    const ahead = computeGhostGap(samples, 100, 50, 7);
    expect(ahead?.status).toBe('ahead');
    expect(ahead?.deltaM).toBeCloseTo(50, 5);
    expect(ahead?.deltaSec).toBeCloseTo(5, 5);
    expect(ahead?.ghostFinished).toBe(false);

    // At t=17 s, ghost is at 150 m; rider is at 100 m (which ghost hit at t=12 s -> 5 s behind)
    const behind = computeGhostGap(samples, 100, 150, 17);
    expect(behind?.status).toBe('behind');
    expect(behind?.deltaM).toBeCloseTo(-50, 5);
    expect(behind?.deltaSec).toBeCloseTo(-5, 5);

    // Rider passed end of partial PR (200 m at 22 s) -> deltaSec null, ghostFinished true
    const pastEnd = computeGhostGap(samples, 320, 180, 20);
    expect(pastEnd?.status).toBe('ahead');
    expect(pastEnd?.deltaM).toBeCloseTo(140, 5);
    expect(pastEnd?.deltaSec).toBeNull();
    expect(pastEnd?.ghostFinished).toBe(true);
  });

  it('formats distance and time deltas cleanly', () => {
    expect(formatGhostDistance(42.4)).toBe('42 m');
    expect(formatGhostDistance(-999.6)).toBe('1.00 km');
    expect(formatGhostDistance(1245)).toBe('1.25 km');
    expect(formatGapSeconds(14.2)).toBe('14 s');
    expect(formatGapSeconds(-75)).toBe('1:15');
    expect(formatGapSeconds(3665)).toBe('1:01:05');
  });
});
