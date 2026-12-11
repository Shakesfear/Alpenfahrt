import type { RoutePackage } from '@swiss-cycling/shared';

const CELL_SIZE_M = 32;
// Tight corridor blend so hillsides >= 12.5m from road stay 100% untouched (never excavating under houses!)
const CARVE_OUTER_BLEND_M = 9.5;
const ROAD_BED_CLEARANCE_M = 0.28;

export interface CorridorQueryResult {
  dist: number;
  roadEleM: number;
  halfWidthM: number;
  /** Unit LV95 East/North tangent of the nearest active route segment */
  tanE: number;
  tanN: number;
}

export interface RefinedTerrainMesh {
  /** Interleaved LV95 coordinates [east, north, elevation, ...] */
  easts: number[];
  norths: number[];
  elevations: number[];
  /** Mercator UV [u, v, ...] */
  uvs: number[];
  indices: number[];
}

/**
 * O(1) 2D LV95 spatial hash index along a RoutePackage that:
 * 1. Adaptively subdivides ONLY terrain triangles crossing the road corridor (down to ~3.5m edges)
 *    so uphill-to-downhill terrain chords can never bridge over the asphalt.
 * 2. Smoothly carves & conforms every vertex near the route to sit cleanly below the road bed
 *    and blend back into natural swissALTI3D alpine hillsides.
 */
export class RouteCorridorCarver {
  private readonly cells = new Map<string, number[]>();
  private readonly stations: RoutePackage['stations'];

  constructor(route: RoutePackage) {
    this.stations = route.stations;

    for (let i = 0; i < this.stations.length; i++) {
      const s = this.stations[i]!;
      // Shared return legs already coincide with primary segments
      if (s.sharedRoad) continue;
      const cx = Math.floor(s.east / CELL_SIZE_M);
      const cy = Math.floor(s.north / CELL_SIZE_M);
      const key = `${cx}:${cy}`;
      let bucket = this.cells.get(key);
      if (!bucket) {
        bucket = [];
        this.cells.set(key, bucket);
      }
      bucket.push(i);
    }
  }

  public queryNearest(east: number, north: number): CorridorQueryResult | null {
    const cx = Math.floor(east / CELL_SIZE_M);
    const cy = Math.floor(north / CELL_SIZE_M);

    let bestDistSq = Infinity;
    let bestEle = 0;
    let bestHalfWidth = 3.0;
    let bestTanE = 0;
    let bestTanN = 1;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = this.cells.get(`${cx + dx}:${cy + dy}`);
        if (!bucket) continue;

        for (let b = 0; b < bucket.length; b++) {
          const idx = bucket[b]!;
          const s0 = this.stations[idx]!;
          const s1 = this.stations[Math.min(this.stations.length - 1, idx + 1)]!;

          const abx = s1.east - s0.east;
          const aby = s1.north - s0.north;
          const abLenSq = abx * abx + aby * aby;
          let t = 0;
          if (abLenSq > 1e-6) {
            t = ((east - s0.east) * abx + (north - s0.north) * aby) / abLenSq;
            if (t < 0) t = 0;
            else if (t > 1) t = 1;
          }

          const px = s0.east + abx * t;
          const py = s0.north + aby * t;
          const dSq = (east - px) * (east - px) + (north - py) * (north - py);
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestEle = s0.elevationM + (s1.elevationM - s0.elevationM) * t;
            bestHalfWidth = s0.roadWidthM * 0.5;
            if (abLenSq > 1e-6) {
              const invLen = 1 / Math.sqrt(abLenSq);
              bestTanE = abx * invLen;
              bestTanN = aby * invLen;
            }
          }
        }
      }
    }

    if (!Number.isFinite(bestDistSq)) return null;
    return {
      dist: Math.sqrt(bestDistSq),
      roadEleM: bestEle,
      halfWidthM: bestHalfWidth,
      tanE: bestTanE,
      tanN: bestTanN,
    };
  }

  /**
   * Adjusts a raw `swissALTI3D` terrain vertex elevation at LV95 `(east, north)`
   * if it lies inside the route corridor blend band (~30 m around centerline).
   */
  public carveElevation(east: number, north: number, rawTerrainEleM: number): number {
    const q = this.queryNearest(east, north);
    if (!q) return rawTerrainEleM;

    const outerRadius = q.halfWidthM + CARVE_OUTER_BLEND_M;
    if (q.dist >= outerRadius) return rawTerrainEleM;

    const targetBedEle = q.roadEleM - ROAD_BED_CLEARANCE_M;
    const innerRadius = q.halfWidthM + 1.35;

    if (q.dist <= innerRadius) {
      return targetBedEle;
    }

    const u = (q.dist - innerRadius) / (outerRadius - innerRadius);
    // Smooth S-curve returns quickly to natural hillside height outside the road shoulder
    // so adjacent Swiss houses remain firmly seated on original swissALTI3D terrain.
    const blend = u * u * (3 - 2 * u);
    return targetBedEle + (rawTerrainEleM - targetBedEle) * blend;
  }

  /**
   * Adaptively subdivides ONLY terrain triangles whose edges cross near the road corridor
   * (up to 3 passes -> ~2.5m vertex resolution along the road), then carves all vertices cleanly
   * so no terrain triangle face can ever bridge over the road surface.
   */
  public refineAndCarveMesh(
    easts: number[],
    norths: number[],
    elevations: number[],
    uvs: number[],
    indices: number[],
    maxSubdivPasses = 3,
  ): RefinedTerrainMesh {
    let curIndices = indices;

    for (let pass = 0; pass < maxSubdivPasses; pass++) {
      const nextIndices: number[] = [];
      const edgeMidCache = new Map<string, number>();
      const minEdgeToSplitSq = pass === 0 ? 8.5 * 8.5 : pass === 1 ? 4.8 * 4.8 : 2.5 * 2.5;
      const corridorCheckDist = pass === 0 ? 18 : pass === 1 ? 12 : 7.5;

      const getMidpoint = (i0: number, i1: number): number => {
        const key = i0 < i1 ? `${i0}:${i1}` : `${i1}:${i0}`;
        const cached = edgeMidCache.get(key);
        if (cached !== undefined) return cached;

        const newIdx = easts.length;
        easts.push((easts[i0]! + easts[i1]!) * 0.5);
        norths.push((norths[i0]! + norths[i1]!) * 0.5);
        elevations.push((elevations[i0]! + elevations[i1]!) * 0.5);
        uvs.push(
          (uvs[i0 * 2]! + uvs[i1 * 2]!) * 0.5,
          (uvs[i0 * 2 + 1]! + uvs[i1 * 2 + 1]!) * 0.5,
        );
        edgeMidCache.set(key, newIdx);
        return newIdx;
      };

      let splitCount = 0;
      for (let t = 0; t + 2 < curIndices.length; t += 3) {
        const a = curIndices[t]!;
        const b = curIndices[t + 1]!;
        const c = curIndices[t + 2]!;

        const ea = easts[a]!, na = norths[a]!;
        const eb = easts[b]!, nb = norths[b]!;
        const ec = easts[c]!, nc = norths[c]!;

        const maxEdgeSq = Math.max(
          (eb - ea) * (eb - ea) + (nb - na) * (nb - na),
          (ec - eb) * (ec - eb) + (nc - nb) * (nc - nb),
          (ea - ec) * (ea - ec) + (na - nc) * (na - nc),
        );

        let shouldSplit = false;
        if (maxEdgeSq > minEdgeToSplitSq) {
          // Check centroid & edge midpoints for proximity to road corridor
          const centE = (ea + eb + ec) / 3;
          const centN = (na + nb + nc) / 3;
          const q = this.queryNearest(centE, centN);
          if (q && q.dist < corridorCheckDist) {
            shouldSplit = true;
          } else {
            const thresh = corridorCheckDist * 0.8;
            const q0 = this.queryNearest((ea + eb) * 0.5, (na + nb) * 0.5);
            if (q0 && q0.dist < thresh) {
              shouldSplit = true;
            } else {
              const q1 = this.queryNearest((eb + ec) * 0.5, (nb + nc) * 0.5);
              if (q1 && q1.dist < thresh) {
                shouldSplit = true;
              } else {
                const q2 = this.queryNearest((ec + ea) * 0.5, (nc + na) * 0.5);
                if (q2 && q2.dist < thresh) shouldSplit = true;
              }
            }
          }
        }

        if (shouldSplit) {
          const ab = getMidpoint(a, b);
          const bc = getMidpoint(b, c);
          const ca = getMidpoint(c, a);
          nextIndices.push(a, ab, ca, ab, b, bc, ca, bc, c, ab, bc, ca);
          splitCount++;
        } else {
          nextIndices.push(a, b, c);
        }
      }

      curIndices = nextIndices;
      if (splitCount === 0) break;
    }

    // Carve every vertex (both original and newly subdivided) against the road bed
    for (let i = 0; i < easts.length; i++) {
      elevations[i] = this.carveElevation(easts[i]!, norths[i]!, elevations[i]!);
    }

    return { easts, norths, elevations, uvs, indices: curIndices };
  }
}
