import type { RoutePackage, RouteStation, StructureType } from '@swiss-cycling/shared';

export interface StructureRun {
  structure: StructureType;
  startIndex: number;
  endIndex: number;
}

export interface ClimbMilestone {
  kind: 'summit' | 'km_countdown';
  stationIndex: number;
  distanceM: number;
  elevationM: number;
  kmRemaining: number;
  avgGradePct: number;
  title: string;
}

export interface BarrierPlacement {
  stationIndex: number;
  side: -1 | 1;
  kind: 'guardrail' | 'granite_parapet';
}

/**
 * Finds contiguous station index ranges matching a given road structure (tunnel, gallery, bridge).
 */
export function findStructureRuns(
  stations: readonly RouteStation[],
  target: StructureType,
): StructureRun[] {
  const runs: StructureRun[] = [];
  let start = -1;

  for (let i = 0; i < stations.length; i++) {
    if (stations[i]!.structure === target) {
      if (start === -1) start = i;
    } else if (start !== -1) {
      runs.push({ structure: target, startIndex: start, endIndex: i - 1 });
      start = -1;
    }
  }
  if (start !== -1) {
    runs.push({ structure: target, startIndex: start, endIndex: stations.length - 1 });
  }
  return runs;
}

/**
 * Determines where to place galvanized steel guardrails (Leitplanken) vs. historic
 * Swiss granite parapet blocks (Wehrsteine) along curves, bridges, and alpine cobblestone roads.
 */
export function computeBarrierPlacements(
  stations: readonly RouteStation[],
): BarrierPlacement[] {
  const placements: BarrierPlacement[] = [];

  for (let i = 0; i < stations.length; i++) {
    const s = stations[i]!;
    if (s.structure === 'tunnel') continue;

    // Bridges always have guardrails on both sides
    if (s.structure === 'bridge') {
      placements.push({ stationIndex: i, side: -1, kind: 'guardrail' });
      placements.push({ stationIndex: i, side: 1, kind: 'guardrail' });
      continue;
    }

    // Historic cobblestone mountain passes (e.g., Gotthard Tremola) use granite parapet stones
    if (s.surface === 'cobblestone') {
      // Place on outer edge of turns, or right downhill edge on straight climbs
      const side: -1 | 1 = s.curvature > 0.0015 ? -1 : 1;
      placements.push({ stationIndex: i, side, kind: 'granite_parapet' });
      continue;
    }

    // Standard Swiss pass roads get steel guardrails on outer sweep of sharper curves
    if (Math.abs(s.curvature) > 0.0032) {
      // Positive curvature = right turn => outer edge is left (-1); negative = left turn => outer edge is right (+1)
      const outerSide: -1 | 1 = s.curvature > 0 ? -1 : 1;
      placements.push({ stationIndex: i, side: outerSide, kind: 'guardrail' });
    }
  }

  return placements;
}

export interface GuardrailRun {
  startIndex: number;
  endIndex: number;
}

/**
 * Cleans up per-station guardrail flags on one side of the road into realistic
 * continuous Swiss highway guardrail runs:
 * - Bridges short gaps (< `maxBridgeGapM`) along uninterrupted curves
 * - Drops tiny isolated fragments (< `minRunLengthM`) unless on a bridge
 * - Respects optional `blocked` stations (e.g., buildings directly abutting the road edge)
 */
export function buildContinuousGuardrailRuns(
  stations: readonly RouteStation[],
  active: ReadonlySet<number>,
  blocked?: ReadonlySet<number>,
  maxBridgeGapM = 24,
  minRunLengthM = 12,
): GuardrailRun[] {
  const n = stations.length;
  if (n < 2 || active.size === 0) return [];

  const flags = new Uint8Array(n);
  for (const idx of active) {
    if (idx < 0 || idx >= n) continue;
    const s = stations[idx]!;
    if (s.sharedRoad || s.structure === 'tunnel') continue;
    if (blocked?.has(idx) && s.structure !== 'bridge') continue;
    flags[idx] = 1;
  }

  // 1. Bridge small gaps (< maxBridgeGapM) when no station inside the gap is blocked or in a tunnel
  let i = 0;
  while (i < n) {
    if (flags[i] === 0) {
      i++;
      continue;
    }
    let runEnd = i;
    while (runEnd + 1 < n && flags[runEnd + 1] === 1) runEnd++;

    let nextStart = runEnd + 1;
    while (nextStart < n && flags[nextStart] === 0) nextStart++;
    if (nextStart < n) {
      const gapM = stations[nextStart]!.distanceM - stations[runEnd]!.distanceM;
      if (gapM > 0 && gapM <= maxBridgeGapM) {
        let canBridge = true;
        for (let k = runEnd + 1; k < nextStart; k++) {
          const sk = stations[k]!;
          if (sk.sharedRoad || sk.structure === 'tunnel' || sk.surface === 'cobblestone' || blocked?.has(k)) {
            canBridge = false;
            break;
          }
        }
        if (canBridge) {
          for (let k = runEnd + 1; k < nextStart; k++) flags[k] = 1;
          continue; // Re-evaluate from the same `i` so chained short gaps merge too
        }
      }
    }
    i = nextStart;
  }

  // 2. Collect contiguous runs and filter tiny micro-stubs (< minRunLengthM) unless they include a bridge
  const runs: GuardrailRun[] = [];
  let start = -1;
  for (let k = 0; k < n; k++) {
    if (flags[k] === 1) {
      if (start === -1) start = k;
    } else if (start !== -1) {
      const end = k - 1;
      const lenM = stations[end]!.distanceM - stations[start]!.distanceM;
      let hasBridge = false;
      for (let m = start; m <= end; m++) {
        if (stations[m]!.structure === 'bridge') {
          hasBridge = true;
          break;
        }
      }
      if ((end > start && lenM >= minRunLengthM) || (hasBridge && end > start)) {
        runs.push({ startIndex: start, endIndex: end });
      }
      start = -1;
    }
  }
  if (start !== -1) {
    const end = n - 1;
    const lenM = stations[end]!.distanceM - stations[start]!.distanceM;
    let hasBridge = false;
    for (let m = start; m <= end; m++) {
      if (stations[m]!.structure === 'bridge') {
        hasBridge = true;
        break;
      }
    }
    if ((end > start && lenM >= minRunLengthM) || (hasBridge && end > start)) {
      runs.push({ startIndex: start, endIndex: end });
    }
  }

  return runs;
}

/**
 * Computes pass-summit sign & km-to-summit roadside milestone boards for a climb route.
 */
export function computeClimbMilestones(route: RoutePackage): ClimbMilestone[] {
  const stations = route.stations;
  if (stations.length < 2) return [];

  // Locate peak elevation station
  let peakIdx = 0;
  for (let i = 1; i < stations.length; i++) {
    if (stations[i]!.elevationM > stations[peakIdx]!.elevationM) {
      peakIdx = i;
    }
  }

  const peak = stations[peakIdx]!;
  const milestones: ClimbMilestone[] = [];

  // Only emit summit / climb signs if the route actually climbs >= 120m
  if (route.totalAscentM < 120) return milestones;

  milestones.push({
    kind: 'summit',
    stationIndex: peakIdx,
    distanceM: peak.distanceM,
    elevationM: peak.elevationM,
    kmRemaining: 0,
    avgGradePct: 0,
    title: route.name,
  });

  const targetKms = [1, 2, 3, 5, 8, 10, 15];
  for (const km of targetKms) {
    const targetDist = peak.distanceM - km * 1000;
    if (targetDist < 150) continue;

    // Binary search nearest station
    let lo = 0;
    let hi = peakIdx;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (stations[mid]!.distanceM <= targetDist) lo = mid;
      else hi = mid;
    }
    const st = stations[lo]!;
    if (st.structure === 'tunnel') continue;

    // Compute average grade over the next 1000m toward summit
    const nextKmDist = Math.min(peak.distanceM, st.distanceM + 1000);
    let endIdx = lo;
    while (endIdx < peakIdx && stations[endIdx]!.distanceM < nextKmDist) {
      endIdx++;
    }
    const spanD = Math.max(1, stations[endIdx]!.distanceM - st.distanceM);
    const avgGradePct = ((stations[endIdx]!.elevationM - st.elevationM) / spanD) * 100;

    milestones.push({
      kind: 'km_countdown',
      stationIndex: lo,
      distanceM: st.distanceM,
      elevationM: st.elevationM,
      kmRemaining: km,
      avgGradePct,
      title: `${km} km`,
    });
  }

  return milestones;
}

export interface JunctionRoadRun {
  widthM: number;
  pointsLV95: readonly (readonly [number, number])[];
}

function closestPointOnSegment2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { dist: number; cx: number; cy: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) return { dist: Math.hypot(px - ax, py - ay), cx: ax, cy: ay };
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + dx * t;
  const cy = ay + dy * t;
  return { dist: Math.hypot(px - cx, py - cy), cx, cy };
}

/**
 * Pure geometric fork & junction access detector:
 * Given densified route stations, their ENU right vectors `(east, north)` and the filtered
 * surrounding road runs (all forks, Y-junctions, T-junctions & side streets), returns the exact
 * set of station indices on the Left (`-1`) and Right (`+1`) sides where a branching road connects
 * so ALL roadside obstructions (curbs, retaining skirts, guardrails, bollards, fences, posts, signs)
 * are cleanly cut open with zero blockage across the junction mouth!
 */
export function computeJunctionOpenSides(
  stations: readonly RouteStation[],
  rightsENU: readonly { east: number; north: number }[],
  surroundingRuns: readonly JunctionRoadRun[],
): Record<-1 | 1, Set<number>> {
  const openSide: Record<-1 | 1, Set<number>> = {
    [-1]: new Set<number>(),
    [1]: new Set<number>(),
  };
  if (stations.length < 2 || surroundingRuns.length === 0) return openSide;

  const CELL_M = 28;
  interface SegRec {
    ax: number;
    ay: number;
    bx: number;
    by: number;
    halfW: number;
  }
  const grid = new Map<string, SegRec[]>();

  for (let r = 0; r < surroundingRuns.length; r++) {
    const run = surroundingRuns[r]!;
    const pts = run.pointsLV95;
    const halfW = Math.max(1.8, run.widthM * 0.5);
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      const seg: SegRec = { ax: a[0], ay: a[1], bx: b[0], by: b[1], halfW };
      const minCx = Math.floor((Math.min(a[0], b[0]) - 12) / CELL_M);
      const maxCx = Math.floor((Math.max(a[0], b[0]) + 12) / CELL_M);
      const minCy = Math.floor((Math.min(a[1], b[1]) - 12) / CELL_M);
      const maxCy = Math.floor((Math.max(a[1], b[1]) + 12) / CELL_M);
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cy = minCy; cy <= maxCy; cy++) {
          const key = `${cx}:${cy}`;
          let list = grid.get(key);
          if (!list) {
            list = [];
            grid.set(key, list);
          }
          list.push(seg);
        }
      }
    }
  }

  const avgStepM = Math.max(
    1.5,
    (stations[stations.length - 1]!.distanceM - stations[0]!.distanceM) /
      Math.max(1, stations.length - 1),
  );

  for (let i = 0; i < stations.length; i++) {
    const s = stations[i]!;
    const r = rightsENU[i];
    if (!r) continue;

    const hw = s.roadWidthM * 0.5;
    const cx = Math.floor(s.east / CELL_M);
    const cy = Math.floor(s.north / CELL_M);

    // Gather unique nearby segments in a 3x3 neighborhood (~84m)
    const candidates: SegRec[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = grid.get(`${cx + dx}:${cy + dy}`);
        if (list) {
          for (let k = 0; k < list.length; k++) candidates.push(list[k]!);
        }
      }
    }
    if (candidates.length === 0) continue;

    for (const side of [-1, 1] as const) {
      const se = r.east * side;
      const sn = r.north * side;
      // Probe both the immediate roadside edge (hw + 2.4m) and outer junction throat (hw + 5.2m)
      const p1E = s.east + se * (hw + 2.4);
      const p1N = s.north + sn * (hw + 2.4);
      const p2E = s.east + se * (hw + 5.2);
      const p2N = s.north + sn * (hw + 5.2);

      let hitHalfW = 0;
      for (let k = 0; k < candidates.length; k++) {
        const seg = candidates[k]!;
        const c1 = closestPointOnSegment2D(p1E, p1N, seg.ax, seg.ay, seg.bx, seg.by);
        const c2 = closestPointOnSegment2D(p2E, p2N, seg.ax, seg.ay, seg.bx, seg.by);
        // Require the matched point to genuinely extend onto THIS side of the road (never bleed across centerline!)
        const proj1 = (c1.cx - s.east) * se + (c1.cy - s.north) * sn;
        const proj2 = (c2.cx - s.east) * se + (c2.cy - s.north) * sn;
        const hit1 = c1.dist <= seg.halfW + 2.0 && proj1 > hw * 0.45;
        const hit2 = c2.dist <= seg.halfW + 1.8 && proj2 > hw * 0.65;
        if (hit1 || hit2) {
          if (seg.halfW > hitHalfW) hitHalfW = seg.halfW;
        }
      }

      if (hitHalfW > 0) {
        // Flare the junction opening generously so curbs, walls & tapered guardrail terminals clear the fork completely
        const padStations = Math.max(2, Math.ceil((hitHalfW + 3.6) / avgStepM));
        const lo = Math.max(0, i - padStations);
        const hi = Math.min(stations.length - 1, i + padStations);
        for (let m = lo; m <= hi; m++) {
          openSide[side].add(m);
        }
      }
    }
  }

  return openSide;
}
