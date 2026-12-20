export interface GhostSamplePoint {
  elapsedSec: number;
  distanceM: number;
}

export interface RideAveragesAccumulator {
  movingSec: number;
  powerSum: number;
  speedSum: number;
  cadenceSec: number;
  cadenceSum: number;
  hrSec: number;
  hrSum: number;
}

export interface RideAveragesSnapshot {
  movingSec: number;
  avgPowerW: number | null;
  avgCadenceRpm: number | null;
  avgHeartRateBpm: number | null;
  avgSpeedKmh: number | null;
}

export interface GhostGap {
  /** Positive = rider is ahead of the PR ghost; negative = behind. */
  deltaM: number;
  /** Positive = rider is ahead in time (faster than PR); negative = behind; null once past the PR's final distance. */
  deltaSec: number | null;
  status: 'ahead' | 'behind' | 'even';
  ghostFinished: boolean;
  ghostTotalDistanceM: number;
}

const MIN_AVG_WINDOW_SEC = 0.25;

export function createRideAverages(): RideAveragesAccumulator {
  return {
    movingSec: 0,
    powerSum: 0,
    speedSum: 0,
    cadenceSec: 0,
    cadenceSum: 0,
    hrSec: 0,
    hrSum: 0,
  };
}

export function resetRideAverages(acc: RideAveragesAccumulator): void {
  acc.movingSec = 0;
  acc.powerSum = 0;
  acc.speedSum = 0;
  acc.cadenceSec = 0;
  acc.cadenceSum = 0;
  acc.hrSec = 0;
  acc.hrSum = 0;
}

export function accumulateRideAverages(
  acc: RideAveragesAccumulator,
  dtSec: number,
  powerW: number,
  speedMs: number,
  heartRateBpm: number | null,
  cadenceRpm: number | null = null,
): void {
  if (!Number.isFinite(dtSec) || dtSec <= 0) return;
  acc.movingSec += dtSec;
  acc.powerSum += Math.max(0, Number.isFinite(powerW) ? powerW : 0) * dtSec;
  acc.speedSum += Math.max(0, Number.isFinite(speedMs) ? speedMs : 0) * dtSec;
  if (cadenceRpm !== null && Number.isFinite(cadenceRpm) && cadenceRpm > 0) {
    acc.cadenceSec += dtSec;
    acc.cadenceSum += cadenceRpm * dtSec;
  }
  if (heartRateBpm !== null && Number.isFinite(heartRateBpm) && heartRateBpm > 20) {
    acc.hrSec += dtSec;
    acc.hrSum += heartRateBpm * dtSec;
  }
}

export function getRideAveragesSnapshot(acc: RideAveragesAccumulator): RideAveragesSnapshot {
  if (acc.movingSec < MIN_AVG_WINDOW_SEC) {
    return {
      movingSec: 0,
      avgPowerW: null,
      avgCadenceRpm: null,
      avgHeartRateBpm: null,
      avgSpeedKmh: null,
    };
  }
  return {
    movingSec: acc.movingSec,
    avgPowerW: acc.powerSum / acc.movingSec,
    avgCadenceRpm: acc.cadenceSec >= MIN_AVG_WINDOW_SEC ? acc.cadenceSum / acc.cadenceSec : null,
    avgHeartRateBpm: acc.hrSec >= MIN_AVG_WINDOW_SEC ? acc.hrSum / acc.hrSec : null,
    avgSpeedKmh: (acc.speedSum / acc.movingSec) * 3.6,
  };
}

export interface NormalizedGhostRide {
  samples: GhostSamplePoint[];
  movingDurationSec: number;
  totalDistanceM: number;
  avgSpeedKmh: number;
}

/**
 * Strips leading stationary wait-time (so the ghost launches immediately when you start moving)
 * and collapses any mid-ride stationary pauses where distance did not advance.
 */
export function normalizeGhostSamples(raw: readonly GhostSamplePoint[]): NormalizedGhostRide {
  if (raw.length < 2) {
    return { samples: [], movingDurationSec: 0, totalDistanceM: 0, avgSpeedKmh: 0 };
  }
  const baseDist = raw[0]!.distanceM;
  let firstMovingIdx = -1;
  for (let i = 1; i < raw.length; i++) {
    if (raw[i]!.distanceM - baseDist > 0.05) {
      firstMovingIdx = i;
      break;
    }
  }
  if (firstMovingIdx < 0) {
    return { samples: [], movingDurationSec: 0, totalDistanceM: 0, avgSpeedKmh: 0 };
  }

  const anchorIdx = firstMovingIdx - 1;
  const anchorDist = raw[anchorIdx]!.distanceM;
  const distOffset = anchorDist <= 1.0 ? anchorDist : 0;
  let accElapsed = 0;
  let prevRawTime = raw[anchorIdx]!.elapsedSec;
  let prevRawDist = anchorDist;
  const out: GhostSamplePoint[] = [{ elapsedSec: 0, distanceM: Math.max(0, anchorDist - distOffset) }];

  for (let i = firstMovingIdx; i < raw.length; i++) {
    const pt = raw[i]!;
    const dt = pt.elapsedSec - prevRawTime;
    const dd = pt.distanceM - prevRawDist;
    prevRawTime = pt.elapsedSec;
    if (dd < 0.01) {
      // Collapse stationary pause interval without advancing elapsed ghost clock
      continue;
    }
    prevRawDist = pt.distanceM;
    accElapsed += dt > 0 && Number.isFinite(dt) ? dt : 0;
    const dist = Math.max(out[out.length - 1]!.distanceM, pt.distanceM - distOffset);
    out.push({ elapsedSec: accElapsed, distanceM: dist });
  }

  if (out.length < 2) {
    return { samples: [], movingDurationSec: 0, totalDistanceM: 0, avgSpeedKmh: 0 };
  }
  const last = out[out.length - 1]!;
  const movingDurationSec = last.elapsedSec;
  const totalDistanceM = last.distanceM;
  const avgSpeedKmh = movingDurationSec > 0.5 ? (totalDistanceM / movingDurationSec) * 3.6 : 0;
  return { samples: out, movingDurationSec, totalDistanceM, avgSpeedKmh };
}

/**
 * Inverse interpolation: returns the elapsed time (seconds) when the ghost first reached `distanceM`.
 * Returns `null` if fewer than 2 samples exist or if `distanceM` is beyond the ghost's recorded distance.
 */
export function interpolateGhostElapsedAtDistance(
  samples: readonly GhostSamplePoint[],
  distanceM: number,
): number | null {
  if (samples.length < 2) return null;
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  if (distanceM <= first.distanceM) return first.elapsedSec;
  if (distanceM > last.distanceM) return null;

  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid]!.distanceM < distanceM) lo = mid;
    else hi = mid;
  }
  const a = samples[lo]!;
  const b = samples[hi]!;
  const span = b.distanceM - a.distanceM;
  if (span <= 1e-4) return a.elapsedSec;
  const t = Math.max(0, Math.min(1, (distanceM - a.distanceM) / span));
  return a.elapsedSec + (b.elapsedSec - a.elapsedSec) * t;
}

export function computeGhostGap(
  samples: readonly GhostSamplePoint[],
  riderDistanceM: number,
  ghostDistanceM: number,
  ghostElapsedSec: number,
): GhostGap | null {
  if (samples.length < 2) return null;
  const ghostTotalDistanceM = samples[samples.length - 1]!.distanceM;
  const deltaM = riderDistanceM - ghostDistanceM;
  const ghostTimeAtRiderDist = interpolateGhostElapsedAtDistance(samples, riderDistanceM);
  const deltaSec = ghostTimeAtRiderDist !== null ? ghostTimeAtRiderDist - ghostElapsedSec : null;
  const ghostFinished = riderDistanceM > ghostTotalDistanceM;

  let status: 'ahead' | 'behind' | 'even' = 'even';
  if (deltaM >= 0.5 || (Math.abs(deltaM) < 0.5 && deltaSec !== null && deltaSec >= 0.5)) {
    status = 'ahead';
  } else if (deltaM <= -0.5 || (Math.abs(deltaM) < 0.5 && deltaSec !== null && deltaSec <= -0.5)) {
    status = 'behind';
  }

  return {
    deltaM,
    deltaSec,
    status,
    ghostFinished,
    ghostTotalDistanceM,
  };
}

export function formatGhostDistance(deltaM: number): string {
  const absM = Math.abs(deltaM);
  if (absM < 999.5) return `${Math.round(absM)} m`;
  return `${(absM / 1000).toFixed(2)} km`;
}

export function formatGapSeconds(deltaSec: number): string {
  const absS = Math.round(Math.abs(deltaSec));
  if (absS < 60) return `${absS} s`;
  const hrs = Math.floor(absS / 3600);
  const mins = Math.floor((absS % 3600) / 60);
  const rem = absS % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${mins}:${String(rem).padStart(2, '0')}`;
}
