import * as THREE from 'three';
import type { FloatingOrigin } from '@swiss-cycling/geo';
import type { RoutePackage } from '@swiss-cycling/shared';
import { RouteCorridorCarver } from './corridorCarver.js';
import {
  createNetworkRoadMaterialSuite,
  type NetworkRoadMaterialSuite,
} from './roadMaterials.js';
import type { RoadNetworkPolyline } from './SwissLandcoverMask.js';
import type { TerrainSystem } from './TerrainSystem.js';
import { safeDispose } from './safeDispose.js';

interface SliceEndpoint {
  cx: number;
  cz: number;
  lx: number;
  lz: number;
  rx: number;
  rz: number;
  lax: number;
  laz: number;
  rax: number;
  raz: number;
  routeDistM: number;
  routeLocalY: number;
}

export interface NetworkRoadSegment {
  /** Base vertex index of 8 vertices (4 for start slice A, 4 for end slice B) */
  vertOffset: number;
  a: SliceEndpoint;
  b: SliceEndpoint;
}

export interface FilteredRoadRun {
  isMajor: boolean;
  widthM: number;
  pointsLV95: Array<[number, number]>;
}

const OUTER_CORRIDOR_CELL_M = 250;
const OUTER_CORRIDOR_CELL_RADIUS = 2; // ~500-750m surrounding street & valley road coverage
const RESAMPLE_STEP_M = 6.0;

/**
 * Pure geometry filter: resamples MVT road polylines near the route and trims ONLY
 * segments that run parallel directly on top of the active cycling route, while preserving:
 * - Main roads continuing straight at junctions where the cycling route turns left/right
 * - T-junctions & cross streets intersecting the cycling route
 * - Surrounding village & valley street grids within ~500m
 */
export function filterSurroundingRoadPolylines(
  polylines: readonly RoadNetworkPolyline[],
  route: RoutePackage,
): FilteredRoadRun[] {
  if (polylines.length === 0 || route.stations.length < 2) return [];

  const nearCells = new Set<string>();
  for (let i = 0; i < route.stations.length; i++) {
    const s = route.stations[i]!;
    const cx = Math.floor(s.east / OUTER_CORRIDOR_CELL_M);
    const cy = Math.floor(s.north / OUTER_CORRIDOR_CELL_M);
    for (let dx = -OUTER_CORRIDOR_CELL_RADIUS; dx <= OUTER_CORRIDOR_CELL_RADIUS; dx++) {
      for (let dy = -OUTER_CORRIDOR_CELL_RADIUS; dy <= OUTER_CORRIDOR_CELL_RADIUS; dy++) {
        nearCells.add(`${cx + dx}:${cy + dy}`);
      }
    }
  }

  const carver = new RouteCorridorCarver(route);
  const out: FilteredRoadRun[] = [];

  for (let p = 0; p < polylines.length; p++) {
    const poly = polylines[p]!;
    const rawPts = poly.pointsLV95;
    if (rawPts.length < 2) continue;

    let anyNear = false;
    for (let i = 0; i < rawPts.length; i++) {
      const [e, n] = rawPts[i]!;
      const cx = Math.floor(e / OUTER_CORRIDOR_CELL_M);
      const cy = Math.floor(n / OUTER_CORRIDOR_CELL_M);
      if (nearCells.has(`${cx}:${cy}`)) {
        anyNear = true;
        break;
      }
    }
    if (!anyNear) continue;

    const dense: Array<[number, number]> = [rawPts[0]!];
    for (let i = 1; i < rawPts.length; i++) {
      const [ax, ay] = rawPts[i - 1]!;
      const [bx, by] = rawPts[i]!;
      const len = Math.hypot(bx - ax, by - ay);
      if (len < 0.5) continue;
      const steps = Math.max(1, Math.ceil(len / RESAMPLE_STEP_M));
      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        dense.push([ax + (bx - ax) * t, ay + (by - ay) * t]);
      }
    }
    if (dense.length < 2) continue;

    let currentRun: Array<[number, number]> = [];
    const flushRun = () => {
      if (currentRun.length >= 2) {
        // Compute run length and drop tiny parallel micro-stubs (< 9m) trapped right beside the route
        let runLen = 0;
        for (let k = 1; k < currentRun.length; k++) {
          runLen += Math.hypot(
            currentRun[k]![0] - currentRun[k - 1]![0],
            currentRun[k]![1] - currentRun[k - 1]![1],
          );
        }
        if (runLen >= 9.0) {
          out.push({
            isMajor: poly.isMajor,
            widthM: poly.widthM,
            pointsLV95: currentRun,
          });
        }
      }
      currentRun = [];
    };

    const polyHalfW = poly.widthM * 0.5;
    for (let i = 0; i < dense.length - 1; i++) {
      const ptA = dense[i]!;
      const ptB = dense[i + 1]!;
      const dx = ptB[0] - ptA[0];
      const dy = ptB[1] - ptA[1];
      const segLen = Math.hypot(dx, dy);
      if (segLen < 0.4) continue;
      const ux = dx / segLen;
      const uy = dy / segLen;

      const qA = carver.queryNearest(ptA[0], ptA[1]);
      const qB = carver.queryNearest(ptB[0], ptB[1]);

      const alignA = qA !== null ? Math.abs(ux * qA.tanE + uy * qA.tanN) : 0;
      const alignB = qB !== null ? Math.abs(ux * qB.tanE + uy * qB.tanN) : 0;

      // 1. Direct road-deck overlap (trim segments riding right on top of the active cycling road)
      const directBandA = (qA ? qA.halfWidthM : 3) + polyHalfW + 1.2;
      const directBandB = (qB ? qB.halfWidthM : 3) + polyHalfW + 1.2;
      const isDirectOverlap =
        qA !== null &&
        qB !== null &&
        qA.dist < directBandA &&
        qB.dist < directBandB &&
        alignA > 0.72 &&
        alignB > 0.72;

      // 2. Parallel-duplicate suppression (eliminates ghost twin roads 4–12m beside the active route
      //    from GPS/OSM drift or parallel side-tracks, while preserving diverging Y-forks where distRate >= 0.28!)
      const parallelBandA = (qA ? qA.halfWidthM : 3) + polyHalfW + 6.5;
      const parallelBandB = (qB ? qB.halfWidthM : 3) + polyHalfW + 6.5;
      const distRate =
        qA !== null && qB !== null ? Math.abs(qB.dist - qA.dist) / Math.max(0.5, segLen) : 1.0;
      const isParallelDuplicate =
        qA !== null &&
        qB !== null &&
        qA.dist < parallelBandA &&
        qB.dist < parallelBandB &&
        alignA > 0.78 &&
        alignB > 0.78 &&
        distRate < 0.28;

      if (isDirectOverlap || isParallelDuplicate) {
        flushRun();
      } else {
        if (currentRun.length === 0) currentRun.push(ptA);
        currentRun.push(ptB);
      }
    }
    flushRun();
  }

  return out;
}

/**
 * Renders the real surrounding Swiss road network from swisstopo MVT `transportation` tiles
 * in 2 GPU draw calls (major marked roads + minor village streets), using independent per-segment
 * quads so ungrounded or cliff-spanning segments collapse cleanly without ever stretching spikes.
 */
export class RoadNetworkSystem {
  public readonly group = new THREE.Group();
  private materials: NetworkRoadMaterialSuite | null = null;
  private majorMesh: THREE.Mesh | null = null;
  private minorMesh: THREE.Mesh | null = null;
  private majorSegs: NetworkRoadSegment[] = [];
  private minorSegs: NetworkRoadSegment[] = [];
  private lastSnappedTerrainRevision = -1;

  constructor() {
    this.group.name = 'SwissRoadNetworkGroup';
  }

  public getSegmentCounts(): { major: number; minor: number } {
    return { major: this.majorSegs.length, minor: this.minorSegs.length };
  }

  public shiftOrigin(delta: { x: number; y: number; z: number }): void {
    this.group.position.x += delta.x;
    this.group.position.y += delta.y;
    this.group.position.z += delta.z;
  }

  public updateWeather(elapsedSec: number, wetness: number, rainMmH: number): void {
    if (!this.materials) return;
    this.materials.uniforms.uTime.value = elapsedSec;
    this.materials.uniforms.uWetness.value = Math.max(0, Math.min(1, wetness));
    this.materials.uniforms.uRainIntensity.value = Math.max(0, rainMmH);
  }

  public buildFromPolylines(
    polylines: readonly RoadNetworkPolyline[],
    route: RoutePackage,
    origin: FloatingOrigin,
    terrain?: TerrainSystem,
    materialsOverride?: NetworkRoadMaterialSuite,
  ): void {
    this.clear();
    this.group.position.set(0, 0, 0);

    const runs = filterSurroundingRoadPolylines(polylines, route);
    if (runs.length === 0) return;

    this.materials = materialsOverride ?? createNetworkRoadMaterialSuite();
    const carver = new RouteCorridorCarver(route);
    const origEle = origin.getOrigin().elevation;

    const majorBuilt = this.buildCategoryMesh(
      runs.filter((r) => r.isMajor),
      carver,
      origin,
      origEle,
      this.materials.major,
      0.11,
    );
    if (majorBuilt) {
      this.majorMesh = majorBuilt.mesh;
      this.majorSegs = majorBuilt.segs;
      this.group.add(majorBuilt.mesh);
    }

    const minorBuilt = this.buildCategoryMesh(
      runs.filter((r) => !r.isMajor),
      carver,
      origin,
      origEle,
      this.materials.minor,
      0.14,
    );
    if (minorBuilt) {
      this.minorMesh = minorBuilt.mesh;
      this.minorSegs = minorBuilt.segs;
      this.group.add(minorBuilt.mesh);
    }

    this.lastSnappedTerrainRevision = -1;
    if (terrain) {
      this.snapToTerrain(terrain, true);
    }
  }

  private buildCategoryMesh(
    runs: readonly FilteredRoadRun[],
    carver: RouteCorridorCarver,
    origin: FloatingOrigin,
    origEle: number,
    material: THREE.Material,
    vScale: number,
  ): { mesh: THREE.Mesh; segs: NetworkRoadSegment[] } | null {
    if (runs.length === 0) return null;

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const segs: NetworkRoadSegment[] = [];
    const localScratch = { x: 0, y: 0, z: 0 };
    const apronW = 0.55;

    for (let rIdx = 0; rIdx < runs.length; rIdx++) {
      const run = runs[rIdx]!;
      const pts = run.pointsLV95;
      if (pts.length < 2) continue;

      const hw = run.widthM * 0.5;
      const slices: Array<{ ep: SliceEndpoint; vCoord: number }> = [];
      let cumDist = 0;

      const localPts: Array<{ x: number; z: number; east: number; north: number }> = [];
      for (let i = 0; i < pts.length; i++) {
        const [e, n] = pts[i]!;
        origin.lv95ToLocal({ east: e, north: n, elevation: origEle }, localScratch);
        localPts.push({ x: localScratch.x, z: localScratch.z, east: e, north: n });
      }

      for (let i = 0; i < localPts.length; i++) {
        const curr = localPts[i]!;
        const prev = localPts[Math.max(0, i - 1)]!;
        const next = localPts[Math.min(localPts.length - 1, i + 1)]!;
        if (i > 0) cumDist += Math.hypot(curr.x - prev.x, curr.z - prev.z);

        let fx = next.x - prev.x;
        let fz = next.z - prev.z;
        const fLen = Math.hypot(fx, fz);
        if (fLen < 1e-4) {
          fx = 0;
          fz = -1;
        } else {
          fx /= fLen;
          fz /= fLen;
        }
        const rx = -fz;
        const rz = fx;

        const q = carver.queryNearest(curr.east, curr.north);
        slices.push({
          vCoord: cumDist * vScale,
          ep: {
            cx: curr.x,
            cz: curr.z,
            lax: curr.x - rx * (hw + apronW),
            laz: curr.z - rz * (hw + apronW),
            lx: curr.x - rx * hw,
            lz: curr.z - rz * hw,
            rx: curr.x + rx * hw,
            rz: curr.z + rz * hw,
            rax: curr.x + rx * (hw + apronW),
            raz: curr.z + rz * (hw + apronW),
            routeDistM: q ? q.dist : Infinity,
            routeLocalY: q ? q.roadEleM - origEle : 0,
          },
        });
      }

      // Emit independent 8-vertex segment blocks so invalid segments collapse with zero stretched triangles
      for (let i = 0; i < slices.length - 1; i++) {
        const sA = slices[i]!;
        const sB = slices[i + 1]!;
        const vertOffset = positions.length / 3;

        for (let k = 0; k < 8; k++) positions.push(0, -999, 0);
        uvs.push(
          0.0, sA.vCoord, 0.12, sA.vCoord, 0.88, sA.vCoord, 1.0, sA.vCoord,
          0.0, sB.vCoord, 0.12, sB.vCoord, 0.88, sB.vCoord, 1.0, sB.vCoord,
        );

        // Upward (+Y) right-handed CCW winding: (b - a) x (c - a) = right x forward = +Y!
        for (let strip = 0; strip < 3; strip++) {
          const a = vertOffset + strip;
          const b = vertOffset + strip + 1;
          const c = vertOffset + 4 + strip;
          const d = vertOffset + 4 + strip + 1;
          indices.push(a, b, c, b, d, c);
        }

        segs.push({ vertOffset, a: sA.ep, b: sB.ep });
      }
    }

    if (indices.length === 0) return null;

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geom.setIndex(indices);
    geom.computeVertexNormals();

    const mesh = new THREE.Mesh(geom, material);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    mesh.frustumCulled = false;
    return { mesh, segs };
  }

  public snapToTerrain(terrain: TerrainSystem, force = false): void {
    const rev = terrain.getHeightRevision();
    if (!force && rev === this.lastSnappedTerrainRevision) return;
    this.lastSnappedTerrainRevision = rev;

    this.snapMeshSegments(this.majorMesh, this.majorSegs, terrain);
    this.snapMeshSegments(this.minorMesh, this.minorSegs, terrain);
  }

  private resolveSliceHeights(
    ep: SliceEndpoint,
    gx: number,
    gy: number,
    gz: number,
    terrain: TerrainSystem,
  ): { leftY: number; rightY: number; apronDrop: number; centerY: number } | null {
    const hC = terrain.sampleHeightAt(ep.cx + gx, ep.cz + gz);
    if (hC === null) return null;

    const hL = terrain.sampleHeightAt(ep.lx + gx, ep.lz + gz) ?? hC;
    const hR = terrain.sampleHeightAt(ep.rx + gx, ep.rz + gz) ?? hC;

    // Clear convex swissALTI3D terrain triangles cleanly (+0.14m crown) while limiting cross-slope tilt
    const baseC = Math.max(hC, (hL + hR) * 0.5) - gy + 0.14;
    let leftY = Math.max(baseC - 0.55, Math.min(baseC + 0.55, Math.max(hL, hC) - gy + 0.14));
    let rightY = Math.max(baseC - 0.55, Math.min(baseC + 0.55, Math.max(hR, hC) - gy + 0.14));
    let apronDrop = 0.36;

    if (ep.routeDistM < 18.0) {
      // Smooth continuous weight for at-grade junction & fork blending (avoids hard height jumps near overpasses!)
      const dEle = Math.abs(ep.routeLocalY - (hC - gy));
      const gradeWeight =
        dEle <= 2.4 ? 1.0 : dEle >= 4.2 ? 0.0 : 1.0 - (dEle - 2.4) / (4.2 - 2.4);

      if (gradeWeight > 0.001) {
        // Seat intersecting roads 1.5 cm under active route so route markings & yellow bike line stay crisp at junctions
        const junctionY = ep.routeLocalY - 0.015;
        const distBlend =
          ep.routeDistM <= 7.5
            ? 1.0
            : 1.0 -
              (() => {
                const u = (ep.routeDistM - 7.5) / (18.0 - 7.5);
                return u * u * (3 - 2 * u);
              })();
        const w = gradeWeight * distBlend;
        leftY = leftY + (junctionY - leftY) * w;
        rightY = rightY + (junctionY - rightY) * w;
        apronDrop = apronDrop + (0.08 - apronDrop) * w;
      }
    }

    return { leftY, rightY, apronDrop, centerY: (leftY + rightY) * 0.5 };
  }

  private snapMeshSegments(
    mesh: THREE.Mesh | null,
    segs: readonly NetworkRoadSegment[],
    terrain: TerrainSystem,
  ): void {
    if (!mesh || segs.length === 0) return;

    const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const gx = this.group.position.x;
    const gy = this.group.position.y;
    const gz = this.group.position.z;

    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i]!;
      const base = seg.vertOffset * 3;
      const resA = this.resolveSliceHeights(seg.a, gx, gy, gz, terrain);
      const resB = this.resolveSliceHeights(seg.b, gx, gy, gz, terrain);

      // Collapse cleanly if either endpoint is outside loaded terrain or spans a steep vertical gorge (> 4.5m drop)
      if (!resA || !resB || Math.abs(resA.centerY - resB.centerY) > 4.5) {
        for (let v = 0; v < 8; v++) {
          arr[base + v * 3] = 0;
          arr[base + v * 3 + 1] = -999;
          arr[base + v * 3 + 2] = 0;
        }
        continue;
      }

      const writeSlice = (off: number, ep: SliceEndpoint, r: { leftY: number; rightY: number; apronDrop: number }) => {
        arr[off] = ep.lax; arr[off + 1] = r.leftY - r.apronDrop; arr[off + 2] = ep.laz;
        arr[off + 3] = ep.lx; arr[off + 4] = r.leftY; arr[off + 5] = ep.lz;
        arr[off + 6] = ep.rx; arr[off + 7] = r.rightY; arr[off + 8] = ep.rz;
        arr[off + 9] = ep.rax; arr[off + 10] = r.rightY - r.apronDrop; arr[off + 11] = ep.raz;
      };

      writeSlice(base, seg.a, resA);
      writeSlice(base + 12, seg.b, resB);
    }

    posAttr.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
    // Guard against zero-length normals on collapsed segments so HDR Bloom never sees NaN
    const normAttr = mesh.geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
    if (normAttr) {
      const nArr = normAttr.array as Float32Array;
      for (let i = 0; i < nArr.length; i += 3) {
        const nx = nArr[i]!, ny = nArr[i + 1]!, nz = nArr[i + 2]!;
        if (!Number.isFinite(nx + ny + nz) || nx * nx + ny * ny + nz * nz < 1e-6) {
          nArr[i] = 0;
          nArr[i + 1] = 1;
          nArr[i + 2] = 0;
        }
      }
      normAttr.needsUpdate = true;
    }
  }

  public clear(): void {
    if (this.majorMesh) {
      this.group.remove(this.majorMesh);
      safeDispose(this.majorMesh.geometry);
      this.majorMesh = null;
    }
    if (this.minorMesh) {
      this.group.remove(this.minorMesh);
      safeDispose(this.minorMesh.geometry);
      this.minorMesh = null;
    }
    if (this.materials) {
      safeDispose(this.materials);
      this.materials = null;
    }
    this.majorSegs = [];
    this.minorSegs = [];
    this.lastSnappedTerrainRevision = -1;
  }

  public dispose(): void {
    this.clear();
  }
}
