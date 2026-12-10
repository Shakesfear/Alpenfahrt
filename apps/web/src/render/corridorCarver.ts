import type { RoutePackage } from '@swiss-cycling/shared';

const CELL_SIZE_M = 40;
const CARVE_OUTER_BLEND_M = 28;
const ROAD_BED_CLEARANCE_M = 0.16;

/**
 * O(1) 2D LV95 spatial hash index along a RoutePackage that smoothly carves & conforms
 * swisstopo Quantized Mesh terrain vertices right underneath the road ribbon so:
 * - Zero terrain triangles ever poke up through the road asphalt/cobbles
 * - Terrain banks smoothly right up to the road shoulders with zero floating gaps
 */
export class RouteCorridorCarver {
  private readonly cells = new Map<string, number[]>();
  private readonly stations: RoutePackage['stations'];

  constructor(route: RoutePackage) {
    this.stations = route.stations;

    for (let i = 0; i < this.stations.length; i++) {
      const s = this.stations[i]!;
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

  /**
   * Adjusts a raw `swissALTI3D` terrain vertex elevation at LV95 `(east, north)`
   * if it lies inside the route corridor blend band (~30 m around centerline).
   */
  public carveElevation(east: number, north: number, rawTerrainEleM: number): number {
    const cx = Math.floor(east / CELL_SIZE_M);
    const cy = Math.floor(north / CELL_SIZE_M);

    let bestDistSq = Infinity;
    let bestEle = rawTerrainEleM;
    let bestHalfWidth = 3.0;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = this.cells.get(`${cx + dx}:${cy + dy}`);
        if (!bucket) continue;

        for (let b = 0; b < bucket.length; b++) {
          const idx = bucket[b]!;
          const s0 = this.stations[idx]!;
          const s1 = this.stations[Math.min(this.stations.length - 1, idx + 1)]!;

          // Exact projection onto segment [s0, s1] in planar LV95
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
          }
        }
      }
    }

    const outerRadius = bestHalfWidth + CARVE_OUTER_BLEND_M;
    if (bestDistSq >= outerRadius * outerRadius) {
      return rawTerrainEleM;
    }

    const dist = Math.sqrt(bestDistSq);
    const targetBedEle = bestEle - ROAD_BED_CLEARANCE_M;
    const innerRadius = bestHalfWidth + 2.6;

    if (dist <= innerRadius) {
      return targetBedEle;
    }

    // Smooth cubic Hermite transition from road shoulder back into natural swissALTI3D terrain
    const u = (dist - innerRadius) / (outerRadius - innerRadius);
    const smooth = u * u * (3 - 2 * u);
    return targetBedEle + (rawTerrainEleM - targetBedEle) * smooth;
  }
}
