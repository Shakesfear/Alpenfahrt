import type { RouteStation } from '@swiss-cycling/shared';
import { lv95ToWGS84 } from './coordinates.js';

export interface DeduplicateRoadOptions {
  /** Minimum route arc-length distance (m) between two stations before they can be merged as the same road */
  minArcSeparationM?: number;
  /** Maximum lateral distance (m) to treat a returning track as the same physical road */
  maxLateralDistanceM?: number;
  /** Maximum elevation difference (m) so overpasses/bridges are never collapsed onto lower roads */
  maxElevationDiffM?: number;
  /** Minimum |cos(angle)| between travel tangents (0.65 ≈ within 49° of parallel or anti-parallel) */
  minTangentAlignment?: number;
  /** Number of stations to smoothly cosine-ramp onto/off the shared centerline */
  blendStations?: number;
}

interface PrimarySegRef {
  idx: number;
  ax: number;
  ay: number;
  az: number;
  bx: number;
  by: number;
  bz: number;
  tx: number;
  ty: number;
  distM: number;
  roadWidthM: number;
}

const CELL_SIZE_M = 30;

/**
 * Detects out-and-back or repeated passes over the exact same physical road and snaps
 * the returning stations smoothly onto the primary road's centerline while marking
 * `sharedRoad = true`.
 *
 * This ensures:
 * 1. Returning on the same road attaches the rider to ONE single road (no twin parallel
 *    asphalt ribbons, no crossing guardrails, no double-wide terrain carving).
 * 2. Perpendicular road crossings (`|dot| < 0.65`), hairpins (`arcSep < 100m`), and
 *    overpasses (`|dEle| > 8m`) remain distinct.
 */
export function deduplicateSharedRoadStations(
  stations: RouteStation[],
  options: DeduplicateRoadOptions = {},
): { mergedCount: number } {
  const n = stations.length;
  if (n < 4) return { mergedCount: 0 };

  const minArcSepM = options.minArcSeparationM ?? 100;
  const maxLatDistM = options.maxLateralDistanceM ?? 18;
  const maxLatDistSq = maxLatDistM * maxLatDistM;
  const maxEleDiffM = options.maxElevationDiffM ?? 8;
  const minAlign = options.minTangentAlignment ?? 0.65;
  const blendN = options.blendStations ?? 4;

  // Precompute unit 2D tangents at each station
  const tanX = new Float64Array(n);
  const tanY = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const prev = stations[Math.max(0, i - 1)]!;
    const next = stations[Math.min(n - 1, i + 1)]!;
    const dx = next.east - prev.east;
    const dy = next.north - prev.north;
    const len = Math.hypot(dx, dy);
    if (len > 1e-6) {
      tanX[i] = dx / len;
      tanY[i] = dy / len;
    } else {
      tanX[i] = 0;
      tanY[i] = 1;
    }
  }

  // Spatial hash of primary (first-pass) road segments
  const grid = new Map<string, PrimarySegRef[]>();
  const addPrimarySeg = (seg: PrimarySegRef) => {
    const minCx = Math.floor(Math.min(seg.ax, seg.bx) / CELL_SIZE_M);
    const maxCx = Math.floor(Math.max(seg.ax, seg.bx) / CELL_SIZE_M);
    const minCy = Math.floor(Math.min(seg.ay, seg.by) / CELL_SIZE_M);
    const maxCy = Math.floor(Math.max(seg.ay, seg.by) / CELL_SIZE_M);
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cy = minCy; cy <= maxCy; cy++) {
        const key = `${cx}:${cy}`;
        let bucket = grid.get(key);
        if (!bucket) {
          bucket = [];
          grid.set(key, bucket);
        }
        bucket.push(seg);
      }
    }
  };

  interface MatchTarget {
    east: number;
    north: number;
    ele: number;
    roadWidthM: number;
  }

  const matches: Array<MatchTarget | null> = new Array(n).fill(null);

  for (let j = 0; j < n; j++) {
    const sj = stations[j]!;
    const cx = Math.floor(sj.east / CELL_SIZE_M);
    const cy = Math.floor(sj.north / CELL_SIZE_M);

    let bestDistSq = maxLatDistSq;
    let bestTarget: MatchTarget | null = null;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = grid.get(`${cx + dx}:${cy + dy}`);
        if (!bucket) continue;

        for (let b = 0; b < bucket.length; b++) {
          const seg = bucket[b]!;
          if (sj.distanceM - seg.distM < minArcSepM) continue;

          // Parallel or anti-parallel travel direction check (rejects 90° crossings)
          const align = Math.abs(tanX[j]! * seg.tx + tanY[j]! * seg.ty);
          if (align < minAlign) continue;

          const abx = seg.bx - seg.ax;
          const aby = seg.by - seg.ay;
          const abLenSq = abx * abx + aby * aby;
          let t = 0;
          if (abLenSq > 1e-6) {
            t = ((sj.east - seg.ax) * abx + (sj.north - seg.ay) * aby) / abLenSq;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;
          }
          const px = seg.ax + abx * t;
          const py = seg.ay + aby * t;
          const dSq = (sj.east - px) * (sj.east - px) + (sj.north - py) * (sj.north - py);
          if (dSq >= bestDistSq) continue;

          const pz = seg.az + (seg.bz - seg.az) * t;
          if (Math.abs(sj.elevationM - pz) > maxEleDiffM) continue;

          bestDistSq = dSq;
          bestTarget = {
            east: px,
            north: py,
            ele: pz,
            roadWidthM: seg.roadWidthM,
          };
        }
      }
    }

    if (bestTarget) {
      matches[j] = bestTarget;
    } else if (j + 1 < n) {
      const sNext = stations[j + 1]!;
      const segDx = sNext.east - sj.east;
      const segDy = sNext.north - sj.north;
      const segLen = Math.hypot(segDx, segDy);
      if (segLen > 1e-4) {
        addPrimarySeg({
          idx: j,
          ax: sj.east,
          ay: sj.north,
          az: sj.elevationM,
          bx: sNext.east,
          by: sNext.north,
          bz: sNext.elevationM,
          tx: segDx / segLen,
          ty: segDy / segLen,
          distM: sj.distanceM,
          roadWidthM: sj.roadWidthM,
        });
      }
    }
  }

  // Filter out isolated 1-2 station noise flickers; require >= 3 consecutive shared stations
  let i = 0;
  while (i < n) {
    if (!matches[i]) {
      i++;
      continue;
    }
    let end = i;
    while (end < n && matches[end]) end++;
    if (end - i < 3) {
      for (let k = i; k < end; k++) matches[k] = null;
    }
    i = end;
  }

  // Apply smooth cosine-blended snap onto the primary centerline for every matched run
  let mergedCount = 0;
  i = 0;
  while (i < n) {
    if (!matches[i]) {
      stations[i]!.sharedRoad = false;
      i++;
      continue;
    }
    let end = i;
    while (end < n && matches[end]) end++;
    const runLen = end - i;
    const ramp = Math.min(blendN, Math.floor(runLen / 2));

    for (let k = i; k < end; k++) {
      const s = stations[k]!;
      const m = matches[k]!;
      let w = 1.0;
      const fromStart = k - i;
      const fromEnd = end - 1 - k;
      if (ramp > 0 && fromStart < ramp && i > 0) {
        const u = (fromStart + 1) / (ramp + 1);
        w = 0.5 - 0.5 * Math.cos(u * Math.PI);
      } else if (ramp > 0 && fromEnd < ramp && end < n) {
        const u = (fromEnd + 1) / (ramp + 1);
        w = 0.5 - 0.5 * Math.cos(u * Math.PI);
      }

      s.east = s.east + (m.east - s.east) * w;
      s.north = s.north + (m.north - s.north) * w;
      s.elevationM = s.elevationM + (m.ele - s.elevationM) * w;
      s.roadWidthM = m.roadWidthM;
      s.sharedRoad = true;

      const wgs = lv95ToWGS84({ east: s.east, north: s.north, elevation: s.elevationM });
      s.lat = wgs.lat;
      s.lon = wgs.lon;
      mergedCount++;
    }
    i = end;
  }

  // Recompute clean headings & grades across snapped transitions
  if (mergedCount > 0) {
    for (let k = 0; k < n; k++) {
      const prev = stations[Math.max(0, k - 1)]!;
      const next = stations[Math.min(n - 1, k + 1)]!;
      const dE = next.east - prev.east;
      const dN = next.north - prev.north;
      if (dE * dE + dN * dN > 1e-6) {
        const h = Math.atan2(dE, dN);
        stations[k]!.headingRad = h < 0 ? h + Math.PI * 2 : h;
      }
      const dDist = next.distanceM - prev.distanceM;
      if (dDist > 1e-3) {
        const g = (next.elevationM - prev.elevationM) / dDist;
        stations[k]!.grade = Math.max(-0.3, Math.min(0.3, g));
      }
    }
  }

  return { mergedCount };
}
