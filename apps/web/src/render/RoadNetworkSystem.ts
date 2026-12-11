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

export interface NetworkRoadSlice {
  /** Base index of the 4 vertices [leftApron, leftEdge, rightEdge, rightApron] in position array */
  vertOffset: number;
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
  /** Distance (m) from active cycling route centerline (Infinity if > 32m away) */
  routeDistM: number;
  /** Local Y of the active cycling route centerline when routeDistM < 32m */
  routeLocalY: number;
}

export interface FilteredRoadRun {
  isMajor: boolean;
  widthM: number;
  pointsLV95: Array<[number, number]>;
}

const OUTER_CORRIDOR_CELL_M = 250;
const RESAMPLE_STEP_M = 7.0;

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

  // Coarse spatial mask of cells within ~500m of the active route
  const nearCells = new Set<string>();
  for (let i = 0; i < route.stations.length; i++) {
    const s = route.stations[i]!;
    const cx = Math.floor(s.east / OUTER_CORRIDOR_CELL_M);
    const cy = Math.floor(s.north / OUTER_CORRIDOR_CELL_M);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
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

    // Fast coarse reject if no vertex lies near the route corridor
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

    // Resample polyline to <= 7m spacing so side roads hug alpine hills smoothly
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

    // Split into contiguous non-overlapping runs, preserving branching junctions & cross streets!
    let currentRun: Array<[number, number]> = [];
    const flushRun = () => {
      if (currentRun.length >= 2) {
        out.push({
          isMajor: poly.isMajor,
          widthM: poly.widthM,
          pointsLV95: currentRun,
        });
      }
      currentRun = [];
    };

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

      const closeA = qA !== null && qA.dist < qA.halfWidthM + 2.4;
      const closeB = qB !== null && qB.dist < qB.halfWidthM + 2.4;
      const alignA = qA !== null ? Math.abs(ux * qA.tanE + uy * qA.tanN) : 0;
      const alignB = qB !== null ? Math.abs(ux * qB.tanE + uy * qB.tanN) : 0;

      // Suppress ONLY segments running parallel directly underneath our active cycling route.
      // Any road branching straight/left/right at a junction (|dot| < 0.78 or leaving corridor) is KEPT!
      const isParallelOverlap = closeA && closeB && alignA > 0.78 && alignB > 0.78;
      if (isParallelOverlap) {
        flushRun();
      } else {
        if (currentRun.length === 0) {
          currentRun.push(ptA);
        }
        currentRun.push(ptB);
      }
    }
    flushRun();
  }

  return out;
}

/**
 * Renders the real surrounding Swiss road network from swisstopo MVT `transportation` tiles
 * in 2 GPU draw calls (major marked roads + minor village streets):
 * - Seamlessly shows continuing main roads at junctions where the cycling route turns off
 * - Smoothly blends junction mouths flush (-3.5cm) beneath the active cycling route deck
 * - Dynamically snaps every vertex onto the real `swissALTI3D` terrain mesh via `TileHeightIndex`
 *   with beveled roadside aprons so roads never float on steep alpine cross-slopes
 */
export class RoadNetworkSystem {
  public readonly group = new THREE.Group();
  private materials: NetworkRoadMaterialSuite | null = null;
  private majorMesh: THREE.Mesh | null = null;
  private minorMesh: THREE.Mesh | null = null;
  private majorSlices: NetworkRoadSlice[] = [];
  private minorSlices: NetworkRoadSlice[] = [];
  private lastSnappedTerrainRevision = -1;

  constructor() {
    this.group.name = 'SwissRoadNetworkGroup';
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
  ): void {
    this.clear();
    this.group.position.set(0, 0, 0);

    const runs = filterSurroundingRoadPolylines(polylines, route);
    if (runs.length === 0) return;

    this.materials = createNetworkRoadMaterialSuite();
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
      this.majorSlices = majorBuilt.slices;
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
      this.minorSlices = minorBuilt.slices;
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
  ): { mesh: THREE.Mesh; slices: NetworkRoadSlice[] } | null {
    if (runs.length === 0) return null;

    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    const slices: NetworkRoadSlice[] = [];
    const localScratch = { x: 0, y: 0, z: 0 };
    const apronW = 0.55;

    for (let rIdx = 0; rIdx < runs.length; rIdx++) {
      const run = runs[rIdx]!;
      const pts = run.pointsLV95;
      if (pts.length < 2) continue;

      const hw = run.widthM * 0.5;
      const localPts: Array<{ x: number; z: number; east: number; north: number }> = [];
      for (let i = 0; i < pts.length; i++) {
        const [e, n] = pts[i]!;
        origin.lv95ToLocal({ east: e, north: n, elevation: origEle }, localScratch);
        localPts.push({ x: localScratch.x, z: localScratch.z, east: e, north: n });
      }

      const runStartVert = positions.length / 3;
      let cumDist = 0;

      for (let i = 0; i < localPts.length; i++) {
        const curr = localPts[i]!;
        const prev = localPts[Math.max(0, i - 1)]!;
        const next = localPts[Math.min(localPts.length - 1, i + 1)]!;
        if (i > 0) {
          cumDist += Math.hypot(curr.x - prev.x, curr.z - prev.z);
        }

        // 2D forward & right vectors in XZ plane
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
        // Right = forward x up(0,1,0) = (-fz, 0, fx)
        const rx = -fz;
        const rz = fx;

        const q = carver.queryNearest(curr.east, curr.north);
        const routeDistM = q ? q.dist : Infinity;
        const routeLocalY = q ? q.roadEleM - origEle : 0;

        const vertOffset = positions.length / 3;
        const lax = curr.x - rx * (hw + apronW);
        const laz = curr.z - rz * (hw + apronW);
        const lx = curr.x - rx * hw;
        const lz = curr.z - rz * hw;
        const rrx = curr.x + rx * hw;
        const rrz = curr.z + rz * hw;
        const rax = curr.x + rx * (hw + apronW);
        const raz = curr.z + rz * (hw + apronW);

        // Collapsed initially until snapped onto real swissALTI3D terrain (zero floating!)
        positions.push(
          curr.x, -999, curr.z,
          curr.x, -999, curr.z,
          curr.x, -999, curr.z,
          curr.x, -999, curr.z,
        );
        const vCoord = cumDist * vScale;
        uvs.push(0.0, vCoord, 0.12, vCoord, 0.88, vCoord, 1.0, vCoord);

        slices.push({
          vertOffset,
          cx: curr.x,
          cz: curr.z,
          lx,
          lz,
          rx: rrx,
          rz: rrz,
          lax,
          laz,
          rax,
          raz,
          routeDistM,
          routeLocalY,
        });

        if (i > 0) {
          const prevBase = runStartVert + (i - 1) * 4;
          const curBase = runStartVert + i * 4;
          // 3 strip quads per segment: left apron, asphalt deck, right apron
          for (let strip = 0; strip < 3; strip++) {
            const a = prevBase + strip;
            const b = prevBase + strip + 1;
            const c = curBase + strip;
            const d = curBase + strip + 1;
            indices.push(a, c, b, b, c, d);
          }
        }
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
    return { mesh, slices };
  }

  /**
   * Snaps all surrounding Swiss roads smoothly onto the real `swissALTI3D` terrain mesh
   * and blends junction mouths flush (-3.5cm) beneath the active cycling route deck.
   */
  public snapToTerrain(terrain: TerrainSystem, force = false): void {
    const rev = terrain.getHeightRevision();
    if (!force && rev === this.lastSnappedTerrainRevision) return;
    this.lastSnappedTerrainRevision = rev;

    this.snapMeshSlices(this.majorMesh, this.majorSlices, terrain);
    this.snapMeshSlices(this.minorMesh, this.minorSlices, terrain);
  }

  private snapMeshSlices(
    mesh: THREE.Mesh | null,
    slices: readonly NetworkRoadSlice[],
    terrain: TerrainSystem,
  ): void {
    if (!mesh || slices.length === 0) return;

    const posAttr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = posAttr.array as Float32Array;
    const gx = this.group.position.x;
    const gy = this.group.position.y;
    const gz = this.group.position.z;

    for (let i = 0; i < slices.length; i++) {
      const s = slices[i]!;
      const hC = terrain.sampleHeightAt(s.cx + gx, s.cz + gz);
      const base = s.vertOffset * 3;

      if (hC === null) {
        // Collapse outside loaded terrain tiles so no side road ever floats in mid-air
        arr[base] = s.cx; arr[base + 1] = -999; arr[base + 2] = s.cz;
        arr[base + 3] = s.cx; arr[base + 4] = -999; arr[base + 5] = s.cz;
        arr[base + 6] = s.cx; arr[base + 7] = -999; arr[base + 8] = s.cz;
        arr[base + 9] = s.cx; arr[base + 10] = -999; arr[base + 11] = s.cz;
        continue;
      }

      const hL = terrain.sampleHeightAt(s.lx + gx, s.lz + gz) ?? hC;
      const hR = terrain.sampleHeightAt(s.rx + gx, s.rz + gz) ?? hC;

      // Conform each road edge cleanly to the actual sloped terrain (+0.05m over SWISSIMAGE)
      let leftEdgeY = hL - gy + 0.05;
      let rightEdgeY = hR - gy + 0.05;
      let apronDrop = 0.24;

      // Smoothly blend AT-GRADE junction mouths strictly BELOW (-5cm) the active cycling route deck (+0.06m)
      // so cross-streets on steep alpine hills (e.g. Airolo) NEVER protrude above our active road!
      // Skip vertical pull for grade-separated underpasses (> 2.8m below/above the active route).
      const atGradeJunction =
        s.routeDistM < 16.0 && Math.abs(s.routeLocalY - (hC - gy)) <= 2.8;

      if (atGradeJunction) {
        const junctionY = s.routeLocalY + 0.01;
        if (s.routeDistM <= 6.5) {
          leftEdgeY = junctionY;
          rightEdgeY = junctionY;
          apronDrop = 0.05;
        } else {
          const u = (s.routeDistM - 6.5) / (16.0 - 6.5);
          const blend = u * u * (3 - 2 * u);
          leftEdgeY = junctionY + (leftEdgeY - junctionY) * blend;
          rightEdgeY = junctionY + (rightEdgeY - junctionY) * blend;
          apronDrop = 0.05 + 0.19 * blend;
        }
      }

      arr[base] = s.lax;
      arr[base + 1] = leftEdgeY - apronDrop;
      arr[base + 2] = s.laz;

      arr[base + 3] = s.lx;
      arr[base + 4] = leftEdgeY;
      arr[base + 5] = s.lz;

      arr[base + 6] = s.rx;
      arr[base + 7] = rightEdgeY;
      arr[base + 8] = s.rz;

      arr[base + 9] = s.rax;
      arr[base + 10] = rightEdgeY - apronDrop;
      arr[base + 11] = s.raz;
    }

    posAttr.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
  }

  public clear(): void {
    if (this.majorMesh) {
      this.group.remove(this.majorMesh);
      this.majorMesh.geometry.dispose();
      this.majorMesh = null;
    }
    if (this.minorMesh) {
      this.group.remove(this.minorMesh);
      this.minorMesh.geometry.dispose();
      this.minorMesh = null;
    }
    if (this.materials) {
      this.materials.dispose();
      this.materials = null;
    }
    this.majorSlices = [];
    this.minorSlices = [];
    this.lastSnappedTerrainRevision = -1;
  }

  public dispose(): void {
    this.clear();
  }
}
