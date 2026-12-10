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
