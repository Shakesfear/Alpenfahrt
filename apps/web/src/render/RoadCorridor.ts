import * as THREE from 'three';
import { FloatingOrigin } from '@swiss-cycling/geo';
import type { RoutePackage, SurfaceType } from '@swiss-cycling/shared';
import {
  buildContinuousGuardrailRuns,
  computeBarrierPlacements,
  computeClimbMilestones,
  computeJunctionOpenSides,
  findStructureRuns,
} from './roadLayout.js';
import { filterSurroundingRoadPolylines } from './RoadNetworkSystem.js';
import { LANDCOVER_BITS, type SwissLandcoverMask } from './SwissLandcoverMask.js';
import {
  createKmMilestoneSignTexture,
  createRoadMaterialSuite,
  createSwissFlagTexture,
  createSwissPassSignTexture,
  createVelolandSignTexture,
  type RoadMaterialSuite,
} from './roadMaterials.js';
import { safeDispose } from './safeDispose.js';

const ALL_SURFACES: SurfaceType[] = [
  'asphalt',
  'cobblestone',
  'gravel',
  'concrete',
  'wood',
];

const SURFACE_UV_REPEAT: Record<SurfaceType, number> = {
  asphalt: 0.1,
  cobblestone: 0.24,
  gravel: 0.16,
  concrete: 0.12,
  wood: 0.22,
};

const TWO_LANE_ROAD_CLASSES = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary']);

function isTwoLaneMarkedStation(s: RoutePackage['stations'][number]): boolean {
  if (s.surface !== 'asphalt') return false;
  if (s.roadWidthM < 5.1) return false;
  if (typeof s.lanes === 'number' && s.lanes < 2) return false;
  if (s.roadClass) return TWO_LANE_ROAD_CLASSES.has(s.roadClass);
  return s.roadWidthM >= 5.3;
}

/**
 * Production Week 4 Swiss Road & Corridor Engine:
 * - Crowned 3-vertex cross-section split across all 5 PBR surface materials
 * - Real-time wet puddle + animated raindrop ripple shaders
 * - Ashlar dry-stone Swiss retaining walls (Stützmauer) & concrete bridges
 * - Lit rock tunnels (portals + emissive ceiling luminaires + moving PointLights)
 * - Open-side pillared alpine avalanche galleries (Galerie)
 * - Instanced steel guardrails (Leitplanken), Tremola granite parapets (Wehrsteine),
 *   reflective Swiss Leitpfosten, and authentic Swiss pass-summit & km signs
 */
export class RoadCorridor {
  public readonly group = new THREE.Group();
  private readonly disposables: Array<{ dispose: () => void }> = [];
  private materials: RoadMaterialSuite | null = null;
  private readonly tunnelLightAnchors: THREE.Vector3[] = [];
  private readonly tunnelPointLights: THREE.PointLight[] = [];
  private readonly streetLampAnchors: THREE.Vector3[] = [];
  private readonly streetLampPointLights: THREE.PointLight[] = [];
  private streetLampHeadMat: THREE.MeshStandardMaterial | null = null;
  private retroReflectorMats: THREE.MeshStandardMaterial[] = [];
  private summitFlagMeshes: Array<{ mesh: THREE.Mesh; basePos: Float32Array }> = [];

  constructor() {
    this.group.name = 'RoadCorridorGroup';
    // Pool of 3 dynamic point lights that track the closest ceiling luminaires inside tunnels
    for (let i = 0; i < 3; i++) {
      const pl = new THREE.PointLight(0xffb454, 0, 32, 1.6);
      this.tunnelPointLights.push(pl);
      this.group.add(pl);
    }
    // Pool of 3 warm Swiss Strassenlaternen point lights that illuminate villages at dusk & night
    for (let i = 0; i < 3; i++) {
      const sl = new THREE.PointLight(0xffbe68, 0, 28, 1.7);
      this.streetLampPointLights.push(sl);
      this.group.add(sl);
    }
  }

  public shiftOrigin(delta: { x: number; y: number; z: number }): void {
    this.group.position.x += delta.x;
    this.group.position.y += delta.y;
    this.group.position.z += delta.z;
  }

  /**
   * Update real-time wet-road shader uniforms & dynamic tunnel overhead point lights.
   */
  public updateWeatherAndLighting(
    elapsedSec: number,
    wetness: number,
    rainIntensityMmH: number,
    riderLocalPos: THREE.Vector3,
    isInsideCoveredStructure: boolean,
    daylight = 1.0,
    windSpeedMs = 2.0,
  ): void {
    if (this.materials) {
      this.materials.uniforms.uTime.value = elapsedSec;
      this.materials.uniforms.uWetness.value = Math.max(0, Math.min(1, wetness));
      this.materials.uniforms.uRainIntensity.value = Math.max(0, rainIntensityMmH);
    }

    const nightAmt = Math.max(0, Math.min(1, 1 - daylight * 1.8));

    // Retro-reflective Swiss Leitpfosten & Tremola Wehrsteine cat's-eyes surge brightly in bike headlight at night!
    const refIntensity = isInsideCoveredStructure ? 2.4 : 0.28 + nightAmt * 3.1;
    for (const mat of this.retroReflectorMats) {
      mat.emissiveIntensity = refIntensity;
    }

    // Animate fluttering Swiss National Flag(s) at pass summits
    if (this.summitFlagMeshes.length > 0) {
      const windAmp = Math.min(0.24, 0.05 + windSpeedMs * 0.016);
      const windFreq = 4.2 + windSpeedMs * 0.45;
      for (const item of this.summitFlagMeshes) {
        const pos = item.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
        const base = item.basePos;
        for (let i = 0; i < pos.count; i++) {
          const bx = base[i * 3]!;
          const by = base[i * 3 + 1]!;
          const pinFactor = Math.max(0, Math.min(1, (bx + 0.65) / 1.3));
          const wave =
            Math.sin(bx * 4.5 - elapsedSec * windFreq + by * 1.4) * windAmp * pinFactor * pinFactor;
          pos.setZ(i, wave);
        }
        pos.needsUpdate = true;
      }
    }

    // Convert riderLocalPos into RoadCorridor local space
    const rx = riderLocalPos.x - this.group.position.x;
    const ry = riderLocalPos.y - this.group.position.y;
    const rz = riderLocalPos.z - this.group.position.z;

    // Warm Swiss village street lamps (emissive lantern heads + nearest 3 dynamic road pools at dusk/night)
    if (this.streetLampHeadMat) {
      this.streetLampHeadMat.emissiveIntensity = 0.08 + nightAmt * 3.8;
    }
    if (nightAmt > 0.08 && !isInsideCoveredStructure && this.streetLampAnchors.length > 0) {
      const nearestLamps: Array<{ idx: number; distSq: number }> = [];
      for (let i = 0; i < this.streetLampAnchors.length; i++) {
        const a = this.streetLampAnchors[i]!;
        const dx = a.x - rx;
        const dy = a.y - ry;
        const dz = a.z - rz;
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq < 68 * 68) {
          nearestLamps.push({ idx: i, distSq: dSq });
        }
      }
      nearestLamps.sort((a, b) => a.distSq - b.distSq);
      for (let i = 0; i < this.streetLampPointLights.length; i++) {
        const sl = this.streetLampPointLights[i]!;
        const m = nearestLamps[i];
        if (m) {
          sl.position.copy(this.streetLampAnchors[m.idx]!);
          sl.intensity = 22 * nightAmt;
        } else {
          sl.intensity = 0;
        }
      }
    } else {
      for (const sl of this.streetLampPointLights) sl.intensity = 0;
    }

    // Activate nearest 3 tunnel ceiling point lights when cyclist is inside/near a tunnel or gallery
    if (!isInsideCoveredStructure || this.tunnelLightAnchors.length === 0) {
      for (const pl of this.tunnelPointLights) pl.intensity = 0;
      return;
    }

    const nearest: Array<{ idx: number; distSq: number }> = [];
    for (let i = 0; i < this.tunnelLightAnchors.length; i++) {
      const a = this.tunnelLightAnchors[i]!;
      const dx = a.x - rx;
      const dy = a.y - ry;
      const dz = a.z - rz;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < 45 * 45) {
        nearest.push({ idx: i, distSq: dSq });
      }
    }
    nearest.sort((a, b) => a.distSq - b.distSq);

    for (let i = 0; i < this.tunnelPointLights.length; i++) {
      const pl = this.tunnelPointLights[i]!;
      const match = nearest[i];
      if (match) {
        const anchor = this.tunnelLightAnchors[match.idx]!;
        pl.position.copy(anchor);
        pl.intensity = 16;
      } else {
        pl.intensity = 0;
      }
    }
  }

  public upgradePbrTexturesToKtx2(): Promise<number> {
    return this.materials?.upgradePbrTexturesToKtx2?.() ?? Promise.resolve(0);
  }

  public build(
    route: RoutePackage,
    origin: FloatingOrigin,
    landcoverMask?: SwissLandcoverMask,
  ): void {
    this.clear();
    this.group.position.set(0, 0, 0);

    const rawStations = route.stations;
    if (rawStations.length < 2) return;

    this.materials = createRoadMaterialSuite();
    void this.materials.upgradePbrTexturesToKtx2?.();

    // Smoothly densify route stations to ~2.5m Catmull-Rom spacing so curves, lane lines,
    // and guardrails sweep smoothly with zero polygonal kinks!
    const subdivPerSeg = Math.max(1, Math.min(4, Math.round(route.stationSpacingM / 2.5)));
    const stations: RoutePackage['stations'] = [];
    const cr = (p0: number, p1: number, p2: number, p3: number, t: number) => {
      const t2 = t * t;
      const t3 = t2 * t;
      return (
        0.5 *
        (2 * p1 +
          (-p0 + p2) * t +
          (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
          (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
      );
    };

    const lastRaw = rawStations.length - 1;
    for (let i = 0; i < lastRaw; i++) {
      const s0 = rawStations[Math.max(0, i - 1)]!;
      const s1 = rawStations[i]!;
      const s2 = rawStations[i + 1]!;
      const s3 = rawStations[Math.min(lastRaw, i + 2)]!;
      const steps = subdivPerSeg;
      for (let k = 0; k < steps; k++) {
        const t = k / steps;
        if (k === 0) {
          stations.push(s1);
        } else {
          stations.push({
            ...s1,
            distanceM: s1.distanceM + (s2.distanceM - s1.distanceM) * t,
            lat: s1.lat + (s2.lat - s1.lat) * t,
            lon: s1.lon + (s2.lon - s1.lon) * t,
            east: cr(s0.east, s1.east, s2.east, s3.east, t),
            north: cr(s0.north, s1.north, s2.north, s3.north, t),
            elevationM: cr(s0.elevationM, s1.elevationM, s2.elevationM, s3.elevationM, t),
            curvature: s1.curvature + (s2.curvature - s1.curvature) * t,
            roadWidthM: s1.roadWidthM + (s2.roadWidthM - s1.roadWidthM) * t,
            sharedRoad: Boolean(s1.sharedRoad && s2.sharedRoad),
          });
        }
      }
    }
    stations.push(rawStations[lastRaw]!);

    // Precompute local centerlines, right vectors, and forward tangents
    const centers: THREE.Vector3[] = new Array(stations.length);
    const rights: THREE.Vector3[] = new Array(stations.length);
    const forwards: THREE.Vector3[] = new Array(stations.length);
    const localScratch = { x: 0, y: 0, z: 0 };

    for (let i = 0; i < stations.length; i++) {
      const s = stations[i]!;
      origin.lv95ToLocal({ east: s.east, north: s.north, elevation: s.elevationM }, localScratch);
      // Terrain underneath is carved cleanly to -0.36m, so +0.06m keeps road flush with ground!
      centers[i] = new THREE.Vector3(localScratch.x, localScratch.y + 0.06, localScratch.z);
    }

    const up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < stations.length; i++) {
      const prev = centers[Math.max(0, i - 1)]!;
      const next = centers[Math.min(stations.length - 1, i + 1)]!;
      const fwd = new THREE.Vector3().subVectors(next, prev);
      if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
      else fwd.normalize();
      forwards[i] = fwd;
      rights[i] = new THREE.Vector3().crossVectors(fwd, up).normalize();
    }

    // Classify urban/village segments & per-side building proximity from swisstopo MVT landcover
    const isUrban = new Uint8Array(stations.length);
    const buildingNearSide: Record<-1 | 1, Set<number>> = {
      [-1]: new Set<number>(),
      [1]: new Set<number>(),
    };
    const hasMask = Boolean(landcoverMask && landcoverMask.getLoadedTileCount() > 0);
    if (hasMask && landcoverMask) {
      const rawUrban = new Uint8Array(stations.length);
      for (let i = 0; i < stations.length; i++) {
        const s = stations[i]!;
        const r = rights[i]!;
        const cosLat = Math.max(0.2, Math.cos((s.lat * Math.PI) / 180));
        const hw = s.roadWidthM * 0.5;
        let urbanHit = false;

        for (const side of [-1, 1] as const) {
          // Right vector in ENU: (+X = East, -Z = North), so north offset = -r.z
          const re = r.x * side;
          const rn = -r.z * side;
          // Probe up to 34m off-road so suburban Swiss avenues with front gardens get paved Trottoir sidewalks!
          for (const off of [hw + 4.0, hw + 11.0, hw + 21.0, hw + 34.0]) {
            const sampleLat = s.lat + (rn * off) / 111320;
            const sampleLon = s.lon + (re * off) / (111320 * cosLat);
            const bits = landcoverMask.sampleAtLatLon(sampleLat, sampleLon);
            if (bits !== null && (bits & LANDCOVER_BITS.BUILDING) !== 0) {
              urbanHit = true;
              if (off <= hw + 9.5) {
                buildingNearSide[side].add(i);
              }
            }
          }
        }
        if (urbanHit) rawUrban[i] = 1;
      }

      // Dilate urban classification by ±5 densified stations (~12m) so town curbs stay continuous
      const dilate = 5;
      for (let i = 0; i < stations.length; i++) {
        if (rawUrban[i] === 0) continue;
        const lo = Math.max(0, i - dilate);
        const hi = Math.min(stations.length - 1, i + dilate);
        for (let k = lo; k <= hi; k++) isUrban[k] = 1;
      }
    }

    // Detect every road fork, Y-junction, T-junction & side street per side so NOTHING blocks access!
    const rightsENU = rights.map((r) => ({ east: r.x, north: -r.z }));
    const surroundingRoadRuns =
      landcoverMask && landcoverMask.getRoadPolylines().length > 0
        ? filterSurroundingRoadPolylines(landcoverMask.getRoadPolylines(), route)
        : [];
    const junctionOpenSide = computeJunctionOpenSides(stations, rightsENU, surroundingRoadRuns);

    // Combine building-abutting & junction-opening exclusions for barriers, railings & props
    const barrierBlockedSide: Record<-1 | 1, Set<number>> = {
      [-1]: new Set<number>([...buildingNearSide[-1], ...junctionOpenSide[-1]]),
      [1]: new Set<number>([...buildingNearSide[1], ...junctionOpenSide[1]]),
    };

    // 1. Crowned multi-surface road deck (marked 2-lane asphalt, unmarked narrow/rural asphalt, cobblestone, gravel, concrete, wood)
    for (const surf of ALL_SURFACES) {
      if (surf === 'asphalt') {
        this.buildCrownedSurfaceMesh(
          stations,
          centers,
          rights,
          'asphalt',
          this.materials.surfaces.asphalt,
          (s) => isTwoLaneMarkedStation(s),
        );
        this.buildCrownedSurfaceMesh(
          stations,
          centers,
          rights,
          'asphalt',
          this.materials.asphaltUnmarked,
          (s) => !isTwoLaneMarkedStation(s),
        );
      } else {
        this.buildCrownedSurfaceMesh(
          stations,
          centers,
          rights,
          surf,
          this.materials.surfaces[surf],
        );
      }
    }

    // 2. Urban granite curbs + paved Swiss Trottoir sidewalks (in towns) / gravel shoulders (rural) + retaining walls (cut open at all forks!)
    this.buildRoadShouldersAndSkirts(
      stations,
      centers,
      rights,
      isUrban,
      junctionOpenSide,
      this.materials.surfaces.gravel,
      this.materials.sidewalk,
      this.materials.retainingWall,
    );

    // 3. Concrete Bridge decks, 3D matte curb parapets, open Swiss steel railings & valley piers
    this.buildBridges(
      stations,
      centers,
      rights,
      forwards,
      barrierBlockedSide,
      this.materials.bridgeConcrete,
      this.materials.guardrailSteel,
    );

    // 4. Tunnels (portals + arch lining + luminaires) & Pillared Avalanche Galleries
    this.buildTunnelsAndGalleries(
      stations,
      centers,
      rights,
      forwards,
      this.materials.tunnelLining,
      this.materials.bridgeConcrete,
    );

    // 5. Continuous Curved W-Beam Steel Guardrails (with tapered ends) & Tremola Granite Parapets (cut at forks!)
    const guardrailBySide = this.buildBarriers(
      stations,
      centers,
      rights,
      forwards,
      barrierBlockedSide,
      this.materials.guardrailSteel,
    );

    // 6. Authentic Multi-Part Swiss Leitpfosten (suppressed in dense towns & at road junctions/forks!)
    this.buildSwissLeitpfosten(stations, centers, rights, forwards, isUrban, junctionOpenSide);

    // 7. Authentic Swiss Pass Summit Sign & Km-to-Summit Climb Boards (never blocking a road fork!)
    this.buildClimbSigns(route, centers, rights, forwards, subdivPerSeg, junctionOpenSide);

    // 8. Swiss High-Alpine Snow Poles (>1750m) & Open-Meadow Pasture Fences (never blocking a road fork!)
    this.buildAlpineSnowPolesAndFences(
      stations,
      centers,
      rights,
      forwards,
      isUrban,
      guardrailBySide,
      junctionOpenSide,
      landcoverMask,
    );

    // 9. Slim Galvanized Swiss Urban Street Lamps (Strassenlaternen) along paved village sidewalks!
    this.buildSwissStreetLamps(
      stations,
      centers,
      rights,
      forwards,
      isUrban,
      barrierBlockedSide,
      this.materials.guardrailSteel,
    );
  }

  private buildCrownedSurfaceMesh(
    stations: RoutePackage['stations'],
    centers: THREE.Vector3[],
    rights: THREE.Vector3[],
    targetSurface: SurfaceType,
    mat: THREE.Material,
    predicate?: (s: RoutePackage['stations'][number]) => boolean,
  ): void {
    const pos: number[] = [];
    const uvs: number[] = [];
    const idx: number[] = [];
    let cursor = 0;
    const vScale = SURFACE_UV_REPEAT[targetSurface];

    // 7-vertex cross-section profile: rolled gutter edges, worn wheel tracks & central drainage crown
    const xFracs = [-1.0, -0.72, -0.40, 0.0, 0.40, 0.72, 1.0] as const;
    const uFracs = [0.0, 0.14, 0.30, 0.50, 0.70, 0.86, 1.0] as const;
    const yProfile = [-0.016, 0.012, 0.014, 0.048, 0.014, 0.012, -0.016] as const;
    const cols = xFracs.length;

    const pushCrossSection = (c: THREE.Vector3, r: THREE.Vector3, hw: number, bankSlope: number, v: number) => {
      for (let k = 0; k < cols; k++) {
        const xf = xFracs[k]!;
        const xOff = xf * hw;
        // Superelevation banks inward through curves (+bankSlope lifts outer side relative to inner side)
        const bankY = xOff * bankSlope;
        pos.push(c.x + r.x * xOff, c.y + yProfile[k]! + bankY, c.z + r.z * xOff);
        uvs.push(uFracs[k]!, v);
      }
    };

    for (let i = 0; i < stations.length - 1; i++) {
      const s0 = stations[i]!;
      const s1 = stations[i + 1]!;
      if (s0.surface !== targetSurface) continue;
      if (predicate && !predicate(s0)) continue;
      // Do not emit a second overlapping road deck when returning on the exact same road
      if (s0.sharedRoad && s1.sharedRoad) continue;

      const c0 = centers[i]!;
      const c1 = centers[i + 1]!;
      const r0 = rights[i]!;
      const r1 = rights[i + 1]!;
      const hw0 = s0.roadWidthM * 0.5;
      const hw1 = s1.roadWidthM * 0.5;
      const v0 = s0.distanceM * vScale;
      const v1 = s1.distanceM * vScale;
      const bank0 = Math.max(-0.075, Math.min(0.075, -s0.curvature * 14.0));
      const bank1 = Math.max(-0.075, Math.min(0.075, -s1.curvature * 14.0));

      pushCrossSection(c0, r0, hw0, bank0, v0);
      pushCrossSection(c1, r1, hw1, bank1, v1);

      for (let k = 0; k < cols - 1; k++) {
        const a = cursor + k;
        const b = cursor + k + 1;
        const c = cursor + cols + k;
        const d = cursor + cols + k + 1;
        idx.push(a, b, c, b, d, c);
      }
      cursor += cols * 2;
    }

    if (cursor === 0) return;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geom.setIndex(idx);
    geom.computeVertexNormals();
    this.disposables.push(geom);

    const mesh = new THREE.Mesh(geom, mat);
    mesh.receiveShadow = true;
    mesh.castShadow = false;
    this.group.add(mesh);
  }

  private buildRoadShouldersAndSkirts(
    stations: RoutePackage['stations'],
    centers: THREE.Vector3[],
    rights: THREE.Vector3[],
    isUrban: Uint8Array,
    junctionOpenSide: Record<-1 | 1, Set<number>>,
    gravelMat: THREE.Material,
    curbMat: THREE.Material,
    wallMat: THREE.Material,
  ): void {
    const shPos: number[] = [];
    const shUvs: number[] = [];
    const shIdx: number[] = [];
    let shCursor = 0;

    const curbPos: number[] = [];
    const curbUvs: number[] = [];
    const curbIdx: number[] = [];
    let curbCursor = 0;

    const skPos: number[] = [];
    const skUvs: number[] = [];
    const skIdx: number[] = [];
    let skCursor = 0;

    const ruralShoulderW = 0.85;
    const ruralShoulderDrop = 0.24;
    const urbanCurbW = 1.48; // 0.14m raised Swiss Randstein granite curb + 1.34m paved Trottoir sidewalk!
    const urbanCurbLip = 0.11;
    const urbanCurbDrop = 0.18;
    // Deep 18m battered dry-stone retaining skirt anchors cleanly into steep hillsides & viaducts
    // (completely eliminates floating retaining walls with hollow sky/valley gaps underneath!)
    const skirtDropM = 18.0;
    const skirtOutM = 1.5;
    const skirtVRepeat = skirtDropM / 2.8;

    for (let i = 0; i < stations.length - 1; i++) {
      const s0 = stations[i]!;
      const s1 = stations[i + 1]!;
      if (s0.structure === 'bridge') continue;
      if (s0.sharedRoad && s1.sharedRoad) continue;

      const c0 = centers[i]!;
      const c1 = centers[i + 1]!;
      const r0 = rights[i]!;
      const r1 = rights[i + 1]!;
      const hw0 = s0.roadWidthM * 0.5;
      const hw1 = s1.roadWidthM * 0.5;
      const u0 = s0.distanceM * 0.16;
      const u1 = s1.distanceM * 0.16;
      const urban = isUrban[i] === 1;

      for (const side of [-1, 1] as const) {
        // Cut curbs, gravel shoulders & retaining walls cleanly across every fork / T-junction mouth!
        if (junctionOpenSide[side].has(i) || junctionOpenSide[side].has(i + 1)) {
          continue;
        }
        const edgeW = urban ? urbanCurbW : ruralShoulderW;
        const edgeDrop = urban ? urbanCurbDrop : ruralShoulderDrop;

        const shIn0x = c0.x + r0.x * hw0 * side;
        const shIn0y = c0.y - 0.01;
        const shIn0z = c0.z + r0.z * hw0 * side;
        const shOut0x = c0.x + r0.x * (hw0 + edgeW) * side;
        const shOut0y = c0.y - edgeDrop;
        const shOut0z = c0.z + r0.z * (hw0 + edgeW) * side;

        const shIn1x = c1.x + r1.x * hw1 * side;
        const shIn1y = c1.y - 0.01;
        const shIn1z = c1.z + r1.z * hw1 * side;
        const shOut1x = c1.x + r1.x * (hw1 + edgeW) * side;
        const shOut1y = c1.y - edgeDrop;
        const shOut1z = c1.z + r1.z * (hw1 + edgeW) * side;

        if (urban) {
          // Authentic Swiss urban Randstein granite curb (0.14m lip) + 1.34m paved Trottoir pedestrian sidewalk
          const lip0x = c0.x + r0.x * (hw0 + 0.10) * side;
          const lip0y = c0.y + urbanCurbLip;
          const lip0z = c0.z + r0.z * (hw0 + 0.10) * side;
          const lip1x = c1.x + r1.x * (hw1 + 0.10) * side;
          const lip1y = c1.y + urbanCurbLip;
          const lip1z = c1.z + r1.z * (hw1 + 0.10) * side;

          const top0x = c0.x + r0.x * (hw0 + edgeW) * side;
          const top0y = c0.y + urbanCurbLip + 0.025;
          const top0z = c0.z + r0.z * (hw0 + edgeW) * side;
          const top1x = c1.x + r1.x * (hw1 + edgeW) * side;
          const top1y = c1.y + urbanCurbLip + 0.025;
          const top1z = c1.z + r1.z * (hw1 + edgeW) * side;

          // Inner curb riser (u: 0..0.14) + paved Trottoir deck (u: 0.14..1.0) + outer drop down to skirt
          const quads = [
            {
              pts: [shIn0x, shIn0y, shIn0z, lip0x, lip0y, lip0z, shIn1x, shIn1y, shIn1z, lip1x, lip1y, lip1z],
              uA: 0.0,
              uB: 0.14,
            },
            {
              pts: [lip0x, lip0y, lip0z, top0x, top0y, top0z, lip1x, lip1y, lip1z, top1x, top1y, top1z],
              uA: 0.14,
              uB: 1.0,
            },
            {
              pts: [top0x, top0y, top0z, shOut0x, shOut0y, shOut0z, top1x, top1y, top1z, shOut1x, shOut1y, shOut1z],
              uA: 0.85,
              uB: 1.0,
            },
          ] as const;
          for (const q of quads) {
            curbPos.push(...q.pts);
            curbUvs.push(q.uA, u0, q.uB, u0, q.uA, u1, q.uB, u1);
            if (side > 0) {
              curbIdx.push(curbCursor, curbCursor + 1, curbCursor + 2, curbCursor + 1, curbCursor + 3, curbCursor + 2);
            } else {
              curbIdx.push(curbCursor, curbCursor + 2, curbCursor + 1, curbCursor + 1, curbCursor + 2, curbCursor + 3);
            }
            curbCursor += 4;
          }
        } else {
          // Gentle sloped rural gravel/earth shoulder blending asphalt smoothly into carved terrain
          shPos.push(
            shIn0x, shIn0y, shIn0z,
            shOut0x, shOut0y, shOut0z,
            shIn1x, shIn1y, shIn1z,
            shOut1x, shOut1y, shOut1z,
          );
          shUvs.push(0, u0, 1, u0, 0, u1, 1, u1);
          if (side > 0) {
            shIdx.push(shCursor, shCursor + 1, shCursor + 2, shCursor + 1, shCursor + 3, shCursor + 2);
          } else {
            shIdx.push(shCursor, shCursor + 2, shCursor + 1, shCursor + 1, shCursor + 2, shCursor + 3);
          }
          shCursor += 4;
        }

        // Grounded 18m battered dry-stone retaining skirt (buried on flat meadows, solid on steep drop-offs)
        skPos.push(
          shOut0x, shOut0y, shOut0z,
          c0.x + r0.x * (hw0 + edgeW + skirtOutM) * side, c0.y - skirtDropM, c0.z + r0.z * (hw0 + edgeW + skirtOutM) * side,
          shOut1x, shOut1y, shOut1z,
          c1.x + r1.x * (hw1 + edgeW + skirtOutM) * side, c1.y - skirtDropM, c1.z + r1.z * (hw1 + edgeW + skirtOutM) * side,
        );
        skUvs.push(u0, 0, u0, skirtVRepeat, u1, 0, u1, skirtVRepeat);
        if (side > 0) {
          skIdx.push(skCursor, skCursor + 1, skCursor + 2, skCursor + 1, skCursor + 3, skCursor + 2);
        } else {
          skIdx.push(skCursor, skCursor + 2, skCursor + 1, skCursor + 1, skCursor + 2, skCursor + 3);
        }
        skCursor += 4;
      }
    }

    if (shCursor > 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(shPos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(shUvs, 2));
      g.setIndex(shIdx);
      g.computeVertexNormals();
      this.disposables.push(g);
      const m = new THREE.Mesh(g, gravelMat);
      m.receiveShadow = true;
      this.group.add(m);
    }

    if (curbCursor > 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(curbPos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(curbUvs, 2));
      g.setIndex(curbIdx);
      g.computeVertexNormals();
      this.disposables.push(g);
      const m = new THREE.Mesh(g, curbMat);
      m.receiveShadow = true;
      this.group.add(m);
    }

    if (skCursor > 0) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(skPos, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(skUvs, 2));
      g.setIndex(skIdx);
      g.computeVertexNormals();
      this.disposables.push(g);
      const m = new THREE.Mesh(g, wallMat);
      m.receiveShadow = true;
      this.group.add(m);
    }
  }

  private buildBridges(
    stations: RoutePackage['stations'],
    centers: THREE.Vector3[],
    rights: THREE.Vector3[],
    forwards: THREE.Vector3[],
    buildingNearSide: Record<number, Set<number>>,
    concreteMat: THREE.Material,
    steelMat: THREE.Material,
  ): void {
    const runs = findStructureRuns(stations, 'bridge');
    if (runs.length === 0) return;

    const pos: number[] = [];
    const uvs: number[] = [];
    const idx: number[] = [];
    let cursor = 0;

    const railPos: number[] = [];
    const railIdx: number[] = [];
    let railCursor = 0;

    const pierMatrices: THREE.Matrix4[] = [];
    const postMatrices: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();

    // Helper that emits ONE clean outward-facing quad (never double-sided on shared vertices!)
    const pushQuad = (
      p0: [number, number, number],
      p1: [number, number, number],
      p2: [number, number, number],
      p3: [number, number, number],
      u0: number,
      u1: number,
      v0: number,
      v1: number,
    ) => {
      pos.push(...p0, ...p1, ...p2, ...p3);
      uvs.push(u0, v0, u1, v0, u0, v1, u1, v1);
      idx.push(cursor, cursor + 1, cursor + 2, cursor + 1, cursor + 3, cursor + 2);
      cursor += 4;
    };

    const pushSteelQuad = (
      p0: [number, number, number],
      p1: [number, number, number],
      p2: [number, number, number],
      p3: [number, number, number],
    ) => {
      railPos.push(...p0, ...p1, ...p2, ...p3);
      railIdx.push(railCursor, railCursor + 1, railCursor + 2, railCursor + 1, railCursor + 3, railCursor + 2);
      railCursor += 4;
    };

    const curbH = 0.36; // Authentic low Swiss bridge edge curb (open view above!)
    const curbW = 0.34;
    const girderDepth = 1.38;

    for (const run of runs) {
      let lastPierDist = -100;
      let lastPostDist = -100;
      for (let i = run.startIndex; i < Math.min(run.endIndex + 1, stations.length - 1); i++) {
        const s0 = stations[i]!;
        const s1 = stations[i + 1]!;
        if (s0.sharedRoad && s1.sharedRoad) continue;

        const c0 = centers[i]!;
        const c1 = centers[i + 1]!;
        const r0 = rights[i]!;
        const r1 = rights[i + 1]!;
        const f0 = forwards[i]!;
        const hw0 = s0.roadWidthM * 0.5 + 0.14;
        const hw1 = s1.roadWidthM * 0.5 + 0.14;
        const v0 = s0.distanceM * 0.25;
        const v1 = s1.distanceM * 0.25;

        const emitPost = s0.distanceM - lastPostDist >= 2.6;
        if (emitPost) lastPostDist = s0.distanceM;
        const postYaw = Math.atan2(f0.x, f0.z);

        // Boxed 3D matte-concrete bridge curb + girder fascia + open Swiss steel railing
        for (const side of [-1, 1] as const) {
          const in0x = c0.x + r0.x * hw0 * side;
          const in0z = c0.z + r0.z * hw0 * side;
          const in1x = c1.x + r1.x * hw1 * side;
          const in1z = c1.z + r1.z * hw1 * side;

          const out0x = c0.x + r0.x * (hw0 + curbW) * side;
          const out0z = c0.z + r0.z * (hw0 + curbW) * side;
          const out1x = c1.x + r1.x * (hw1 + curbW) * side;
          const out1z = c1.z + r1.z * (hw1 + curbW) * side;

          if (side > 0) {
            // Right side: inner face faces -right (inward toward road)
            pushQuad(
              [in0x, c0.y + curbH, in0z], [in0x, c0.y - 0.04, in0z],
              [in1x, c1.y + curbH, in1z], [in1x, c1.y - 0.04, in1z],
              0, 0.4, v0, v1,
            );
            // Top flat cap faces +Y
            pushQuad(
              [in0x, c0.y + curbH, in0z], [out0x, c0.y + curbH, out0z],
              [in1x, c1.y + curbH, in1z], [out1x, c1.y + curbH, out1z],
              0, 0.35, v0, v1,
            );
            // Outer fascia faces +right (outward over valley)
            pushQuad(
              [out0x, c0.y - girderDepth, out0z], [out0x, c0.y + curbH, out0z],
              [out1x, c1.y - girderDepth, out1z], [out1x, c1.y + curbH, out1z],
              0, 1.5, v0, v1,
            );
          } else {
            // Left side: inner face faces +right (inward toward road)
            pushQuad(
              [in0x, c0.y - 0.04, in0z], [in0x, c0.y + curbH, in0z],
              [in1x, c1.y - 0.04, in1z], [in1x, c1.y + curbH, in1z],
              0, 0.4, v0, v1,
            );
            // Top flat cap faces +Y
            pushQuad(
              [out0x, c0.y + curbH, out0z], [in0x, c0.y + curbH, in0z],
              [out1x, c1.y + curbH, out1z], [in1x, c1.y + curbH, in1z],
              0, 0.35, v0, v1,
            );
            // Outer fascia faces -right (outward over valley)
            pushQuad(
              [out0x, c0.y + curbH, out0z], [out0x, c0.y - girderDepth, out0z],
              [out1x, c1.y + curbH, out1z], [out1x, c1.y - girderDepth, out1z],
              0, 1.5, v0, v1,
            );
          }

          // Open Swiss galvanized-steel tubular bridge railing (suppressed where buildings abut road)
          if (!buildingNearSide[side]?.has(i)) {
            const railOff0 = hw0 + curbW * 0.55;
            const railOff1 = hw1 + curbW * 0.55;
            const r0x = c0.x + r0.x * railOff0 * side;
            const r0z = c0.z + r0.z * railOff0 * side;
            const r1x = c1.x + r1.x * railOff1 * side;
            const r1z = c1.z + r1.z * railOff1 * side;
            const rThick = 0.04;

            for (const railY of [0.72, 1.04]) {
              const rx0In = r0x - r0.x * rThick * side;
              const rz0In = r0z - r0.z * rThick * side;
              const rx0Out = r0x + r0.x * rThick * side;
              const rz0Out = r0z + r0.z * rThick * side;
              const rx1In = r1x - r1.x * rThick * side;
              const rz1In = r1z - r1.z * rThick * side;
              const rx1Out = r1x + r1.x * rThick * side;
              const rz1Out = r1z + r1.z * rThick * side;

              if (side > 0) {
                pushSteelQuad(
                  [rx0In, c0.y + railY + rThick, rz0In], [rx0In, c0.y + railY - rThick, rz0In],
                  [rx1In, c1.y + railY + rThick, rz1In], [rx1In, c1.y + railY - rThick, rz1In],
                );
                pushSteelQuad(
                  [rx0In, c0.y + railY + rThick, rz0In], [rx0Out, c0.y + railY + rThick, rz0Out],
                  [rx1In, c1.y + railY + rThick, rz1In], [rx1Out, c1.y + railY + rThick, rz1Out],
                );
                pushSteelQuad(
                  [rx0Out, c0.y + railY - rThick, rz0Out], [rx0Out, c0.y + railY + rThick, rz0Out],
                  [rx1Out, c1.y + railY - rThick, rz1Out], [rx1Out, c1.y + railY + rThick, rz1Out],
                );
              } else {
                pushSteelQuad(
                  [rx0In, c0.y + railY - rThick, rz0In], [rx0In, c0.y + railY + rThick, rz0In],
                  [rx1In, c1.y + railY - rThick, rz1In], [rx1In, c1.y + railY + rThick, rz1In],
                );
                pushSteelQuad(
                  [rx0Out, c0.y + railY + rThick, rz0Out], [rx0In, c0.y + railY + rThick, rz0In],
                  [rx1Out, c1.y + railY + rThick, rz1Out], [rx1In, c1.y + railY + rThick, rz1In],
                );
                pushSteelQuad(
                  [rx0Out, c0.y + railY + rThick, rz0Out], [rx0Out, c0.y + railY - rThick, rz0Out],
                  [rx1Out, c1.y + railY + rThick, rz1Out], [rx1Out, c1.y + railY - rThick, rz1Out],
                );
              }
            }

            if (emitPost) {
              dummy.position.set(r0x, c0.y + curbH + 0.35, r0z);
              dummy.rotation.set(0, postYaw, 0);
              dummy.scale.set(1, 1, 1);
              dummy.updateMatrix();
              postMatrices.push(dummy.matrix.clone());
            }
          }
        }

        // Solid concrete bridge deck underside soffit (downward-facing)
        pushQuad(
          [c0.x - r0.x * (hw0 + curbW), c0.y - girderDepth, c0.z - r0.z * (hw0 + curbW)],
          [c1.x - r1.x * (hw1 + curbW), c1.y - girderDepth, c1.z - r1.z * (hw1 + curbW)],
          [c0.x + r0.x * (hw0 + curbW), c0.y - girderDepth, c0.z + r0.z * (hw0 + curbW)],
          [c1.x + r1.x * (hw1 + curbW), c1.y - girderDepth, c1.z + r1.z * (hw1 + curbW)],
          0, 1, v0, v1,
        );

        // Tapered reinforced-concrete valley support piers every 18m extending 38m down into steep gorges
        if (s0.distanceM - lastPierDist >= 18) {
          lastPierDist = s0.distanceM;
          const yaw = Math.atan2(c1.x - c0.x, c1.z - c0.z);
          for (const side of [-1, 1]) {
            const pOff = hw0 * 0.52 * side;
            dummy.position.set(c0.x + r0.x * pOff, c0.y - 20.2, c0.z + r0.z * pOff);
            dummy.rotation.set(0, yaw, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            pierMatrices.push(dummy.matrix.clone());
          }
        }
      }
    }

    if (cursor > 0) {
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geom.setIndex(idx);
      geom.computeVertexNormals();
      this.disposables.push(geom);

      const deckMesh = new THREE.Mesh(geom, concreteMat);
      deckMesh.castShadow = true;
      deckMesh.receiveShadow = true;
      this.group.add(deckMesh);
    }

    if (railCursor > 0) {
      const rGeom = new THREE.BufferGeometry();
      rGeom.setAttribute('position', new THREE.Float32BufferAttribute(railPos, 3));
      rGeom.setIndex(railIdx);
      rGeom.computeVertexNormals();
      this.disposables.push(rGeom);

      const railMesh = new THREE.Mesh(rGeom, steelMat);
      railMesh.castShadow = true;
      railMesh.receiveShadow = true;
      this.group.add(railMesh);
    }

    if (postMatrices.length > 0) {
      const postGeom = new THREE.BoxGeometry(0.07, 0.72, 0.07);
      this.disposables.push(postGeom);
      const posts = new THREE.InstancedMesh(postGeom, steelMat, postMatrices.length);
      for (let i = 0; i < postMatrices.length; i++) posts.setMatrixAt(i, postMatrices[i]!);
      posts.instanceMatrix.needsUpdate = true;
      posts.castShadow = true;
      posts.receiveShadow = true;
      this.group.add(posts);
    }

    if (pierMatrices.length > 0) {
      const pierGeom = new THREE.CylinderGeometry(0.68, 1.08, 38.0, 8);
      const pierInst = new THREE.InstancedMesh(pierGeom, concreteMat, pierMatrices.length);
      for (let i = 0; i < pierMatrices.length; i++) {
        pierInst.setMatrixAt(i, pierMatrices[i]!);
      }
      pierInst.instanceMatrix.needsUpdate = true;
      pierInst.castShadow = true;
      pierInst.receiveShadow = true;
      this.disposables.push(pierGeom);
      this.group.add(pierInst);
    }
  }

  private buildTunnelsAndGalleries(
    stations: RoutePackage['stations'],
    centers: THREE.Vector3[],
    rights: THREE.Vector3[],
    forwards: THREE.Vector3[],
    tunnelMat: THREE.Material,
    concreteMat: THREE.Material,
  ): void {
    const pos: number[] = [];
    const idx: number[] = [];
    let cursor = 0;
    const archSteps = 24;

    const pillarMatrices: THREE.Matrix4[] = [];
    const portalMatrices: THREE.Matrix4[] = [];
    const luminaireMatrices: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();
    let lastLightDist = -100;
    let lastPillarDist = -100;

    for (let i = 0; i < stations.length - 1; i++) {
      const s0 = stations[i]!;
      if (s0.structure !== 'tunnel' && s0.structure !== 'gallery') continue;

      const c0 = centers[i]!;
      const c1 = centers[i + 1]!;
      const r0 = rights[i]!;
      const r1 = rights[i + 1]!;
      const f0 = forwards[i]!;
      const radius0 = s0.roadWidthM * 0.6;
      const radius1 = stations[i + 1]!.roadWidthM * 0.6;
      const height = 5.0;

      const isGallery = s0.structure === 'gallery';
      const startAngle = isGallery ? Math.PI * 0.14 : 0;
      const endAngle = Math.PI;
      const yaw = Math.atan2(f0.x, f0.z);

      // Emit concrete portal collar / headwall at tunnel entrance & exit
      const prevStruct = i > 0 ? stations[i - 1]!.structure : 'normal';
      const nextStruct = i + 1 < stations.length ? stations[i + 1]!.structure : 'normal';
      if (!isGallery && (prevStruct !== 'tunnel' || nextStruct !== 'tunnel')) {
        dummy.position.set(c0.x, c0.y + height * 0.56, c0.z);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(radius0 * 2.25, height * 1.18, 1.35);
        dummy.updateMatrix();
        portalMatrices.push(dummy.matrix.clone());
      }

      for (let a = 0; a < archSteps; a++) {
        const ang0 = startAngle + (a / archSteps) * (endAngle - startAngle);
        const ang1 = startAngle + ((a + 1) / archSteps) * (endAngle - startAngle);

        const x00 = Math.cos(ang0) * radius0;
        const y00 = Math.sin(ang0) * height;
        const x01 = Math.cos(ang1) * radius0;
        const y01 = Math.sin(ang1) * height;
        const x10 = Math.cos(ang0) * radius1;
        const y10 = Math.sin(ang0) * height;
        const x11 = Math.cos(ang1) * radius1;
        const y11 = Math.sin(ang1) * height;

        pos.push(
          c0.x + r0.x * x00, c0.y + y00, c0.z + r0.z * x00,
          c0.x + r0.x * x01, c0.y + y01, c0.z + r0.z * x01,
          c1.x + r1.x * x10, c1.y + y10, c1.z + r1.z * x10,
          c1.x + r1.x * x11, c1.y + y11, c1.z + r1.z * x11,
        );
        idx.push(cursor, cursor + 2, cursor + 1, cursor + 1, cursor + 2, cursor + 3);
        cursor += 4;
      }

      // Rhythmic concrete valley-side support pillars along Swiss avalanche galleries
      if (isGallery && s0.distanceM - lastPillarDist >= 8) {
        lastPillarDist = s0.distanceM;
        const px = c0.x + r0.x * (radius0 * Math.cos(startAngle));
        const pz = c0.z + r0.z * (radius0 * Math.cos(startAngle));
        const pillarH = height * Math.sin(startAngle) + 1.0;
        dummy.position.set(px, c0.y + pillarH * 0.5, pz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, pillarH, 1);
        dummy.updateMatrix();
        pillarMatrices.push(dummy.matrix.clone());
      }

      // Emissive warm overhead luminaires every 22m inside tunnels & galleries
      if (s0.distanceM - lastLightDist >= 22) {
        lastLightDist = s0.distanceM;
        const ly = c0.y + height - 0.25;
        dummy.position.set(c0.x, ly, c0.z);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        luminaireMatrices.push(dummy.matrix.clone());
        this.tunnelLightAnchors.push(new THREE.Vector3(c0.x, ly - 0.4, c0.z));
      }
    }

    if (cursor > 0) {
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geom.setIndex(idx);
      geom.computeVertexNormals();
      this.disposables.push(geom);
      const mesh = new THREE.Mesh(geom, tunnelMat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }

    if (portalMatrices.length > 0) {
      // Concrete tunnel portal headwall arch ring (hollow torus-arch frame so rider rides cleanly through!)
      const frameShape = new THREE.Shape();
      frameShape.moveTo(-0.56, -0.5);
      frameShape.lineTo(0.56, -0.5);
      frameShape.lineTo(0.56, 0.52);
      frameShape.lineTo(-0.56, 0.52);
      frameShape.closePath();
      const archHole = new THREE.Path();
      archHole.absarc(0, -0.5, 0.44, 0, Math.PI, false);
      archHole.lineTo(-0.44, -0.5);
      archHole.closePath();
      frameShape.holes.push(archHole);
      const portalGeom = new THREE.ExtrudeGeometry(frameShape, { depth: 1.0, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.03, bevelSegments: 2 });
      portalGeom.translate(0, 0, -0.5);
      const pInst = new THREE.InstancedMesh(portalGeom, concreteMat, portalMatrices.length);
      for (let i = 0; i < portalMatrices.length; i++) pInst.setMatrixAt(i, portalMatrices[i]!);
      pInst.instanceMatrix.needsUpdate = true;
      pInst.castShadow = true;
      pInst.receiveShadow = true;
      this.disposables.push(portalGeom);
      this.group.add(pInst);
    }

    if (pillarMatrices.length > 0) {
      const pGeom = new THREE.BoxGeometry(0.55, 1.0, 0.75);
      const inst = new THREE.InstancedMesh(pGeom, concreteMat, pillarMatrices.length);
      for (let i = 0; i < pillarMatrices.length; i++) inst.setMatrixAt(i, pillarMatrices[i]!);
      inst.instanceMatrix.needsUpdate = true;
      inst.castShadow = true;
      this.disposables.push(pGeom);
      this.group.add(inst);
    }

    if (luminaireMatrices.length > 0) {
      const lGeom = new THREE.BoxGeometry(0.45, 0.14, 1.6);
      const lMat = new THREE.MeshStandardMaterial({
        color: 0xffe4b5,
        emissive: new THREE.Color(0xffaa33),
        emissiveIntensity: 3.2,
        roughness: 0.2,
      });
      const inst = new THREE.InstancedMesh(lGeom, lMat, luminaireMatrices.length);
      for (let i = 0; i < luminaireMatrices.length; i++) {
        inst.setMatrixAt(i, luminaireMatrices[i]!);
      }
      inst.instanceMatrix.needsUpdate = true;
      this.disposables.push(lGeom, lMat);
      this.group.add(inst);
    }
  }

  private buildBarriers(
    stations: RoutePackage['stations'],
    centers: THREE.Vector3[],
    rights: THREE.Vector3[],
    forwards: THREE.Vector3[],
    buildingNearSide: Record<-1 | 1, Set<number>>,
    steelMat: THREE.Material,
  ): Map<-1 | 1, Set<number>> {
    const placements = computeBarrierPlacements(stations);
    const activeGuardrails = new Map<-1 | 1, Set<number>>([
      [-1, new Set()],
      [1, new Set()],
    ]);
    if (placements.length === 0) return activeGuardrails;

    // Group raw guardrail stations per side (also catch moderate curves |curvature| > 0.0024 on outer edge)
    const rawBySide = new Map<-1 | 1, Set<number>>([
      [-1, new Set()],
      [1, new Set()],
    ]);
    const graniteMatrices: THREE.Matrix4[] = [];
    const railPostMatrices: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();

    let lastGraniteDist = -100;
    for (const p of placements) {
      const sCheck = stations[p.stationIndex]!;
      if (sCheck.sharedRoad) continue;
      if (p.kind === 'guardrail') {
        rawBySide.get(p.side)!.add(p.stationIndex);
      } else {
        // Never place granite parapet blocks across a road fork / driveway / abutting building!
        if (buildingNearSide[p.side].has(p.stationIndex)) continue;
        const s = stations[p.stationIndex]!;
        if (s.distanceM - lastGraniteDist < 4.5) continue;
        lastGraniteDist = s.distanceM;
        const c = centers[p.stationIndex]!;
        const r = rights[p.stationIndex]!;
        const f = forwards[p.stationIndex]!;
        const offset = s.roadWidthM * 0.5 + 0.42;
        const yaw = Math.atan2(f.x, f.z);
        dummy.position.set(c.x + r.x * offset * p.side, c.y + 0.46, c.z + r.z * offset * p.side);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        graniteMatrices.push(dummy.matrix.clone());
      }
    }

    for (let i = 0; i < stations.length; i++) {
      const s = stations[i]!;
      if (s.sharedRoad || s.structure === 'tunnel' || s.surface === 'cobblestone') continue;
      if (Math.abs(s.curvature) > 0.0024) {
        const outerSide: -1 | 1 = s.curvature > 0 ? -1 : 1;
        rawBySide.get(outerSide)!.add(i);
      }
    }

    // Extrude continuous smooth W-beam steel guardrail runs with tapered sloped-down end terminals
    const railPos: number[] = [];
    const railIdx: number[] = [];
    let rCursor = 0;

    // W-beam profile (3 height samples: bottom lip, middle recessed crease, top lip)
    const profile: Array<[number, number]> = [
      [0.48, 0.0],
      [0.62, -0.05],
      [0.76, 0.0],
    ];

    const emitProfileSeg = (
      c0: THREE.Vector3,
      r0: THREE.Vector3,
      off0: number,
      drop0: number,
      c1: THREE.Vector3,
      r1: THREE.Vector3,
      off1: number,
      drop1: number,
      side: -1 | 1,
    ) => {
      for (let b = 0; b < profile.length - 1; b++) {
        const [yA, depthA] = profile[b]!;
        const [yB, depthB] = profile[b + 1]!;
        const d0A = off0 + depthA;
        const d0B = off0 + depthB;
        const d1A = off1 + depthA;
        const d1B = off1 + depthB;

        railPos.push(
          c0.x + r0.x * d0A * side, c0.y + yA - drop0, c0.z + r0.z * d0A * side,
          c0.x + r0.x * d0B * side, c0.y + yB - drop0, c0.z + r0.z * d0B * side,
          c1.x + r1.x * d1A * side, c1.y + yA - drop1, c1.z + r1.z * d1A * side,
          c1.x + r1.x * d1B * side, c1.y + yB - drop1, c1.z + r1.z * d1B * side,
        );
        railIdx.push(rCursor, rCursor + 1, rCursor + 2, rCursor + 1, rCursor + 3, rCursor + 2);
        rCursor += 4;
      }
    };

    const addPost = (c: THREE.Vector3, r: THREE.Vector3, f: THREE.Vector3, off: number, side: -1 | 1) => {
      dummy.position.set(c.x + r.x * (off + 0.06) * side, c.y + 0.34, c.z + r.z * (off + 0.06) * side);
      dummy.rotation.set(0, Math.atan2(f.x, f.z), 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      railPostMatrices.push(dummy.matrix.clone());
    };

    for (const side of [-1, 1] as const) {
      const runs = buildContinuousGuardrailRuns(
        stations,
        rawBySide.get(side)!,
        buildingNearSide[side],
        24,
        12,
      );
      const activeSet = activeGuardrails.get(side)!;

      for (const run of runs) {
        for (let k = run.startIndex; k <= run.endIndex; k++) activeSet.add(k);

        // Tapered sloped-down start terminal (2.4m lead-in ramp into the road shoulder)
        const sStart = stations[run.startIndex]!;
        const cStart = centers[run.startIndex]!;
        const rStart = rights[run.startIndex]!;
        const fStart = forwards[run.startIndex]!;
        const offStart = sStart.roadWidthM * 0.5 + 0.34;
        const rampStartC = cStart.clone().addScaledVector(fStart, -2.4);
        emitProfileSeg(rampStartC, rStart, offStart + 0.14, 0.44, cStart, rStart, offStart, 0, side);
        addPost(cStart, rStart, fStart, offStart, side);

        let lastPostDist = sStart.distanceM;
        for (let i = run.startIndex; i < run.endIndex; i++) {
          const s0 = stations[i]!;
          const s1 = stations[i + 1]!;
          const c0 = centers[i]!;
          const c1 = centers[i + 1]!;
          const r0 = rights[i]!;
          const r1 = rights[i + 1]!;
          const f0 = forwards[i]!;
          const off0 = s0.roadWidthM * 0.5 + 0.34;
          const off1 = s1.roadWidthM * 0.5 + 0.34;

          if (s0.distanceM - lastPostDist >= 3.5) {
            lastPostDist = s0.distanceM;
            addPost(c0, r0, f0, off0, side);
          }

          emitProfileSeg(c0, r0, off0, 0, c1, r1, off1, 0, side);
        }

        // Tapered sloped-down end terminal (2.4m tail ramp into the road shoulder)
        const sEnd = stations[run.endIndex]!;
        const cEnd = centers[run.endIndex]!;
        const rEnd = rights[run.endIndex]!;
        const fEnd = forwards[run.endIndex]!;
        const offEnd = sEnd.roadWidthM * 0.5 + 0.34;
        addPost(cEnd, rEnd, fEnd, offEnd, side);
        const rampEndC = cEnd.clone().addScaledVector(fEnd, 2.4);
        emitProfileSeg(cEnd, rEnd, offEnd, 0, rampEndC, rEnd, offEnd + 0.14, 0.44, side);
      }
    }

    if (rCursor > 0) {
      const beamGeom = new THREE.BufferGeometry();
      beamGeom.setAttribute('position', new THREE.Float32BufferAttribute(railPos, 3));
      beamGeom.setIndex(railIdx);
      beamGeom.computeVertexNormals();
      this.disposables.push(beamGeom);
      const beamMesh = new THREE.Mesh(beamGeom, steelMat);
      beamMesh.castShadow = true;
      beamMesh.receiveShadow = true;
      this.group.add(beamMesh);
    }

    if (railPostMatrices.length > 0) {
      const postGeom = new THREE.BoxGeometry(0.08, 0.8, 0.08);
      const postInst = new THREE.InstancedMesh(postGeom, steelMat, railPostMatrices.length);
      for (let i = 0; i < railPostMatrices.length; i++) {
        postInst.setMatrixAt(i, railPostMatrices[i]!);
      }
      postInst.instanceMatrix.needsUpdate = true;
      postInst.castShadow = true;
      this.disposables.push(postGeom);
      this.group.add(postInst);
    }

    if (graniteMatrices.length > 0) {
      const stoneGeom = new THREE.BoxGeometry(0.36, 0.92, 0.42);
      const stoneMat = new THREE.MeshStandardMaterial({
        color: 0x8a8c86,
        roughness: 0.92,
        metalness: 0.02,
      });
      const capGeom = new THREE.BoxGeometry(0.32, 0.09, 0.38);
      const capMat = new THREE.MeshStandardMaterial({
        color: 0x767872,
        roughness: 0.95,
      });
      // Authentic Swiss retro-reflective cat's-eye marker strip on every Tremola Wehrstein granite post!
      const stripGeom = new THREE.BoxGeometry(0.14, 0.11, 0.44);
      const stripMat = new THREE.MeshStandardMaterial({
        color: 0xfef2f2,
        emissive: new THREE.Color(0xff5a36),
        emissiveIntensity: 0.35,
        roughness: 0.18,
      });
      this.retroReflectorMats.push(stripMat);

      const stoneInst = new THREE.InstancedMesh(stoneGeom, stoneMat, graniteMatrices.length);
      const capInst = new THREE.InstancedMesh(capGeom, capMat, graniteMatrices.length);
      const stripInst = new THREE.InstancedMesh(stripGeom, stripMat, graniteMatrices.length);
      const tmpPos = new THREE.Vector3();
      const tmpQuat = new THREE.Quaternion();
      const tmpScale = new THREE.Vector3();
      const tmpMat = new THREE.Matrix4();

      for (let i = 0; i < graniteMatrices.length; i++) {
        const gm = graniteMatrices[i]!;
        stoneInst.setMatrixAt(i, gm);
        gm.decompose(tmpPos, tmpQuat, tmpScale);

        tmpMat.compose(
          new THREE.Vector3(tmpPos.x, tmpPos.y + 0.49, tmpPos.z),
          tmpQuat,
          tmpScale,
        );
        capInst.setMatrixAt(i, tmpMat);

        tmpMat.compose(
          new THREE.Vector3(tmpPos.x, tmpPos.y + 0.28, tmpPos.z),
          tmpQuat,
          tmpScale,
        );
        stripInst.setMatrixAt(i, tmpMat);
      }
      stoneInst.instanceMatrix.needsUpdate = true;
      capInst.instanceMatrix.needsUpdate = true;
      stripInst.instanceMatrix.needsUpdate = true;
      stoneInst.castShadow = true;
      stoneInst.receiveShadow = true;
      this.disposables.push(stoneGeom, stoneMat, capGeom, capMat, stripGeom, stripMat);
      this.group.add(stoneInst, capInst, stripInst);
    }

    return activeGuardrails;
  }

  private buildSwissLeitpfosten(
    stations: RoutePackage['stations'],
    centers: THREE.Vector3[],
    rights: THREE.Vector3[],
    forwards: THREE.Vector3[],
    isUrban: Uint8Array,
    junctionOpenSide: Record<-1 | 1, Set<number>>,
  ): void {
    const bodyMatrices: THREE.Matrix4[] = [];
    const capMatrices: THREE.Matrix4[] = [];
    const reflectorMatrices: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();
    let lastDist = -100;

    for (let i = 0; i < stations.length; i++) {
      const s = stations[i]!;
      if (s.sharedRoad || isUrban[i] === 1) continue;
      if (!isTwoLaneMarkedStation(s)) continue;
      if (s.distanceM - lastDist < 38) continue;
      if (s.structure === 'tunnel' || s.surface === 'cobblestone') continue;
      lastDist = s.distanceM;

      const c = centers[i]!;
      const r = rights[i]!;
      const f = forwards[i]!;
      const offset = s.roadWidthM * 0.5 + 0.52;
      const yaw = Math.atan2(f.x, f.z);

      for (const side of [-1, 1] as const) {
        if (junctionOpenSide[side].has(i)) continue;
        const px = c.x + r.x * offset * side;
        const pz = c.z + r.z * offset * side;

        dummy.position.set(px, c.y + 0.48, pz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        bodyMatrices.push(dummy.matrix.clone());

        dummy.position.set(px, c.y + 0.84, pz);
        dummy.updateMatrix();
        capMatrices.push(dummy.matrix.clone());

        dummy.position.set(px - f.x * 0.032, c.y + 0.82, pz - f.z * 0.032);
        dummy.updateMatrix();
        reflectorMatrices.push(dummy.matrix.clone());
      }
    }

    if (bodyMatrices.length === 0) return;

    const bodyGeom = new THREE.BoxGeometry(0.11, 0.96, 0.055);
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xf4f6f8, roughness: 0.48 });
    const bodyInst = new THREE.InstancedMesh(bodyGeom, bodyMat, bodyMatrices.length);

    const capGeom = new THREE.BoxGeometry(0.116, 0.22, 0.06);
    const capMat = new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.65 });
    const capInst = new THREE.InstancedMesh(capGeom, capMat, capMatrices.length);

    const refGeom = new THREE.BoxGeometry(0.05, 0.12, 0.015);
    const refMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: new THREE.Color(0xfef08a),
      emissiveIntensity: 0.45,
      roughness: 0.18,
    });
    this.retroReflectorMats.push(refMat);
    const refInst = new THREE.InstancedMesh(refGeom, refMat, reflectorMatrices.length);

    for (let i = 0; i < bodyMatrices.length; i++) {
      bodyInst.setMatrixAt(i, bodyMatrices[i]!);
      capInst.setMatrixAt(i, capMatrices[i]!);
      refInst.setMatrixAt(i, reflectorMatrices[i]!);
    }
    bodyInst.instanceMatrix.needsUpdate = true;
    capInst.instanceMatrix.needsUpdate = true;
    refInst.instanceMatrix.needsUpdate = true;
    bodyInst.castShadow = true;

    this.disposables.push(bodyGeom, bodyMat, capGeom, capMat, refGeom, refMat);
    this.group.add(bodyInst, capInst, refInst);
  }

  private buildClimbSigns(
    route: RoutePackage,
    centers: THREE.Vector3[],
    rights: THREE.Vector3[],
    forwards: THREE.Vector3[],
    subdivPerSeg = 1,
    junctionOpenSide?: Record<-1 | 1, Set<number>>,
  ): void {
    const milestones = computeClimbMilestones(route);
    if (milestones.length === 0) return;

    const poleMat = new THREE.MeshStandardMaterial({
      color: 0x9ca3af,
      roughness: 0.45,
      metalness: 0.7,
    });
    const poleGeom = new THREE.CylinderGeometry(0.035, 0.035, 2.4, 8);
    this.disposables.push(poleMat, poleGeom);

    for (const ms of milestones) {
      const s = route.stations[ms.stationIndex]!;
      const denseIdx = Math.min(centers.length - 1, ms.stationIndex * subdivPerSeg);
      const c = centers[denseIdx]!;
      const r = rights[denseIdx]!;
      const f = forwards[denseIdx]!;

      const isSummit = ms.kind === 'summit';
      const rightBlocked = Boolean(junctionOpenSide?.[1].has(denseIdx));
      const leftBlocked = Boolean(junctionOpenSide?.[-1].has(denseIdx));
      if (rightBlocked && leftBlocked && !isSummit) continue;
      const signSide: -1 | 1 = rightBlocked && !leftBlocked ? -1 : 1;
      const offset = s.roadWidthM * 0.5 + 1.35;
      const sx = c.x + r.x * offset * signSide;
      const sz = c.z + r.z * offset * signSide;
      const yaw = Math.atan2(-f.x, -f.z); // Face oncoming rider

      const signGroup = new THREE.Group();
      signGroup.position.set(sx, c.y, sz);
      signGroup.rotation.y = yaw;

      const signTex = isSummit
        ? createSwissPassSignTexture(ms.title, ms.elevationM)
        : createKmMilestoneSignTexture(ms.kmRemaining, ms.avgGradePct);
      const boardW = isSummit ? 2.1 : 1.05;
      const boardH = isSummit ? 1.05 : 0.78;
      const boardGeom = new THREE.BoxGeometry(boardW, boardH, 0.06);
      const boardMat = new THREE.MeshStandardMaterial({
        map: signTex,
        roughness: 0.35,
        metalness: 0.05,
      });
      this.disposables.push(signTex, boardGeom, boardMat);

      const board = new THREE.Mesh(boardGeom, boardMat);
      board.position.set(0, isSummit ? 2.15 : 1.85, 0);
      board.castShadow = true;
      signGroup.add(board);

      if (isSummit) {
        const leftPole = new THREE.Mesh(poleGeom, poleMat);
        leftPole.position.set(-0.75, 1.1, -0.04);
        const rightPole = new THREE.Mesh(poleGeom, poleMat);
        rightPole.position.set(0.75, 1.1, -0.04);
        signGroup.add(leftPole, rightPole);

        // Iconic Swiss National Flag (Schweizerfahne) fluttering beside the pass summit sign!
        const flagPoleGeom = new THREE.CylinderGeometry(0.032, 0.045, 5.2, 8);
        const flagPole = new THREE.Mesh(flagPoleGeom, poleMat);
        flagPole.position.set(1.65, 2.55, 0);
        flagPole.castShadow = true;
        const flagGeom = new THREE.PlaneGeometry(1.3, 1.3, 10, 6);
        const flagBasePos = new Float32Array((flagGeom.getAttribute('position') as THREE.BufferAttribute).array);
        const flagTex = createSwissFlagTexture();
        const flagMat = new THREE.MeshStandardMaterial({
          map: flagTex,
          roughness: 0.72,
          side: THREE.DoubleSide,
        });
        const flagMesh = new THREE.Mesh(flagGeom, flagMat);
        flagMesh.position.set(2.30, 4.45, 0);
        flagMesh.castShadow = true;
        signGroup.add(flagPole, flagMesh);
        this.summitFlagMeshes.push({ mesh: flagMesh, basePos: flagBasePos });
        this.disposables.push(flagPoleGeom, flagGeom, flagTex, flagMat);
      } else {
        const pole = new THREE.Mesh(poleGeom, poleMat);
        pole.position.set(0, 1.05, -0.04);
        signGroup.add(pole);

        // Add iconic Swiss Veloland cycling route badge below alternating km milestone signs
        if (ms.kmRemaining % 2 === 1) {
          const veloTex = createVelolandSignTexture('3', route.name.split('—')[0]?.trim() || 'PASS');
          const veloGeom = new THREE.BoxGeometry(0.68, 0.42, 0.04);
          const veloMat = new THREE.MeshStandardMaterial({ map: veloTex, roughness: 0.35 });
          const veloMesh = new THREE.Mesh(veloGeom, veloMat);
          veloMesh.position.set(0, 1.20, 0.01);
          signGroup.add(veloMesh);
          this.disposables.push(veloTex, veloGeom, veloMat);
        }
      }

      this.group.add(signGroup);
    }
  }

  /**
   * Places authentic Swiss high-alpine pass snow poles (orange/black striped Schneestangen > 1750 m)
   * and weathered timber alpine pasture fences (Holzzaun) along valley meadows.
   */
  private buildAlpineSnowPolesAndFences(
    stations: RoutePackage['stations'],
    centers: THREE.Vector3[],
    rights: THREE.Vector3[],
    forwards: THREE.Vector3[],
    isUrban: Uint8Array,
    guardrailBySide: Map<-1 | 1, Set<number>>,
    junctionOpenSide: Record<-1 | 1, Set<number>>,
    landcoverMask?: SwissLandcoverMask,
  ): void {
    const snowPoleMatrices: THREE.Matrix4[] = [];
    const snowTipMatrices: THREE.Matrix4[] = [];
    const fencePostMatrices: THREE.Matrix4[] = [];
    const fenceRailMatrices: THREE.Matrix4[] = [];
    const wanderPoleMatrices: THREE.Matrix4[] = [];
    const wanderBladeMatrices: THREE.Matrix4[] = [];
    const wanderTipMatrices: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();
    const hasMask = Boolean(landcoverMask && landcoverMask.getLoadedTileCount() > 0);

    let lastPoleDist = -100;
    let lastWanderDist = 240;
    for (let i = 0; i < stations.length - 1; i++) {
      const s = stations[i]!;
      if (s.sharedRoad || stations[i + 1]!.sharedRoad) continue;
      if (s.structure === 'tunnel' || s.structure === 'bridge' || s.structure === 'gallery') {
        continue;
      }

      const c = centers[i]!;
      const r = rights[i]!;
      const f = forwards[i]!;
      const yaw = Math.atan2(f.x, f.z);

      // Iconic yellow Swiss Wanderweg hiking trail signposts along rural trailheads & alpine passes
      if (isUrban[i] === 0 && s.distanceM - lastWanderDist >= 680) {
        const side: -1 | 1 = (Math.floor(s.distanceM / 680) % 2 === 0 ? 1 : -1);
        if (junctionOpenSide[side].has(i)) continue;
        lastWanderDist = s.distanceM;
        const wOff = s.roadWidthM * 0.5 + 1.45;
        const wx = c.x + r.x * wOff * side;
        const wz = c.z + r.z * wOff * side;
        const wy = c.y - 0.12;

        dummy.position.set(wx, wy + 1.25, wz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        wanderPoleMatrices.push(dummy.matrix.clone());

        // Twin angled yellow Wanderweg directional blades + alpine red-white tip
        for (let b = 0; b < 2; b++) {
          const bYaw = yaw + (b === 0 ? 0.45 : -1.05) * side;
          const bY = wy + 2.28 - b * 0.24;
          const bx = wx + Math.sin(bYaw) * 0.34;
          const bz = wz + Math.cos(bYaw) * 0.34;
          dummy.position.set(bx, bY, bz);
          dummy.rotation.set(0, bYaw, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          wanderBladeMatrices.push(dummy.matrix.clone());

          dummy.position.set(wx + Math.sin(bYaw) * 0.64, bY, wz + Math.cos(bYaw) * 0.64);
          dummy.rotation.set(0, bYaw, 0);
          dummy.updateMatrix();
          wanderTipMatrices.push(dummy.matrix.clone());
        }
      }

      // Iconic tall 3.2m orange-and-black snow poles on Swiss passes above 1750 m
      if (s.elevationM >= 1750 && s.distanceM - lastPoleDist >= 48) {
        lastPoleDist = s.distanceM;
        const offset = s.roadWidthM * 0.5 + 0.95;
        for (const side of [-1, 1] as const) {
          if (junctionOpenSide[side].has(i)) continue;
          const px = c.x + r.x * offset * side;
          const pz = c.z + r.z * offset * side;

          dummy.position.set(px, c.y + 1.55, pz);
          dummy.rotation.set(0, yaw, 0);
          dummy.scale.set(1, 1, 1);
          dummy.updateMatrix();
          snowPoleMatrices.push(dummy.matrix.clone());

          dummy.position.set(px, c.y + 2.85, pz);
          dummy.updateMatrix();
          snowTipMatrices.push(dummy.matrix.clone());
        }
      }

      // Weathered Swiss timber pasture fence ONLY along open rural meadows (<1720 m):
      // Never inside villages/towns, never on sharp retaining-wall curves, never behind guardrails,
      // and never inside buildings, roads, or lakes!
      if (
        isUrban[i] === 0 &&
        s.elevationM < 1720 &&
        s.surface === 'asphalt' &&
        Math.abs(s.curvature) < 0.0024 &&
        Math.floor(s.distanceM / 180) % 3 === 1
      ) {
        const side: -1 | 1 = Math.floor(s.distanceM / 180) % 2 === 0 ? 1 : -1;
        if (
          junctionOpenSide[side].has(i) ||
          junctionOpenSide[side].has(i + 1) ||
          guardrailBySide.get(side)?.has(i) ||
          guardrailBySide.get(side)?.has(i + 1)
        ) {
          continue;
        }
        const fOff = s.roadWidthM * 0.5 + 3.2;
        if (hasMask && landcoverMask) {
          const cosLat = Math.max(0.2, Math.cos((s.lat * Math.PI) / 180));
          const fLat = s.lat + (-r.z * side * fOff) / 111320;
          const fLon = s.lon + (r.x * side * fOff) / (111320 * cosLat);
          const bits = landcoverMask.sampleAtLatLon(fLat, fLon);
          if (
            bits !== null &&
            (bits & (LANDCOVER_BITS.BUILDING | LANDCOVER_BITS.WATER | LANDCOVER_BITS.ROAD)) !== 0
          ) {
            continue;
          }
        }

        const nextC = centers[i + 1]!;
        const segLen = Math.max(1, c.distanceTo(nextC));
        const pitch = -Math.asin(THREE.MathUtils.clamp(f.y, -0.35, 0.35));
        const fx = c.x + r.x * fOff * side;
        const fz = c.z + r.z * fOff * side;
        const fy = c.y - 0.32;

        dummy.position.set(fx, fy + 0.55, fz);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        fencePostMatrices.push(dummy.matrix.clone());

        // Twin horizontal wooden pasture rails
        for (const railY of [0.45, 0.88]) {
          dummy.position.set(
            fx + f.x * segLen * 0.5,
            fy + railY + f.y * segLen * 0.5,
            fz + f.z * segLen * 0.5,
          );
          dummy.rotation.order = 'YXZ';
          dummy.rotation.set(pitch, yaw, 0);
          dummy.scale.set(1, 1, segLen + 0.1);
          dummy.updateMatrix();
          fenceRailMatrices.push(dummy.matrix.clone());
        }
      }
    }

    if (snowPoleMatrices.length > 0) {
      const poleGeom = new THREE.CylinderGeometry(0.032, 0.036, 3.1, 6);
      const poleMat = new THREE.MeshStandardMaterial({ color: 0xf97316, roughness: 0.55 });
      const poleInst = new THREE.InstancedMesh(poleGeom, poleMat, snowPoleMatrices.length);

      const tipGeom = new THREE.CylinderGeometry(0.038, 0.038, 0.52, 6);
      const tipMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.65 });
      const tipInst = new THREE.InstancedMesh(tipGeom, tipMat, snowTipMatrices.length);

      for (let i = 0; i < snowPoleMatrices.length; i++) {
        poleInst.setMatrixAt(i, snowPoleMatrices[i]!);
        tipInst.setMatrixAt(i, snowTipMatrices[i]!);
      }
      poleInst.instanceMatrix.needsUpdate = true;
      tipInst.instanceMatrix.needsUpdate = true;
      poleInst.castShadow = true;
      this.disposables.push(poleGeom, poleMat, tipGeom, tipMat);
      this.group.add(poleInst, tipInst);
    }

    if (fencePostMatrices.length > 0) {
      const woodMat = new THREE.MeshStandardMaterial({ color: 0x6b533b, roughness: 0.94 });
      const postGeom = new THREE.CylinderGeometry(0.055, 0.065, 1.15, 6);
      const postInst = new THREE.InstancedMesh(postGeom, woodMat, fencePostMatrices.length);

      const railGeom = new THREE.BoxGeometry(0.05, 0.09, 1.0);
      const railInst = new THREE.InstancedMesh(railGeom, woodMat, fenceRailMatrices.length);

      for (let i = 0; i < fencePostMatrices.length; i++) {
        postInst.setMatrixAt(i, fencePostMatrices[i]!);
      }
      for (let i = 0; i < fenceRailMatrices.length; i++) {
        railInst.setMatrixAt(i, fenceRailMatrices[i]!);
      }
      postInst.instanceMatrix.needsUpdate = true;
      railInst.instanceMatrix.needsUpdate = true;
      postInst.castShadow = true;
      this.disposables.push(woodMat, postGeom, railGeom);
      this.group.add(postInst, railInst);
    }

    if (wanderPoleMatrices.length > 0) {
      const wPoleGeom = new THREE.CylinderGeometry(0.032, 0.036, 2.6, 8);
      const wPoleMat = new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.42, metalness: 0.65 });
      const wPoleInst = new THREE.InstancedMesh(wPoleGeom, wPoleMat, wanderPoleMatrices.length);

      const wBladeGeom = new THREE.BoxGeometry(0.03, 0.14, 0.62);
      const wBladeMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.38, metalness: 0.08 });
      const wBladeInst = new THREE.InstancedMesh(wBladeGeom, wBladeMat, wanderBladeMatrices.length);

      const wTipGeom = new THREE.BoxGeometry(0.034, 0.14, 0.12);
      const wTipMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.42, metalness: 0.05 });
      const wTipInst = new THREE.InstancedMesh(wTipGeom, wTipMat, wanderTipMatrices.length);

      for (let i = 0; i < wanderPoleMatrices.length; i++) wPoleInst.setMatrixAt(i, wanderPoleMatrices[i]!);
      for (let i = 0; i < wanderBladeMatrices.length; i++) wBladeInst.setMatrixAt(i, wanderBladeMatrices[i]!);
      for (let i = 0; i < wanderTipMatrices.length; i++) wTipInst.setMatrixAt(i, wanderTipMatrices[i]!);
      wPoleInst.instanceMatrix.needsUpdate = true;
      wBladeInst.instanceMatrix.needsUpdate = true;
      wTipInst.instanceMatrix.needsUpdate = true;
      wPoleInst.castShadow = true;
      wBladeInst.castShadow = true;
      this.disposables.push(wPoleGeom, wPoleMat, wBladeGeom, wBladeMat, wTipGeom, wTipMat);
      this.group.add(wPoleInst, wBladeInst, wTipInst);
    }
  }

  /**
   * Emits slim galvanized Swiss urban street lamps (Strassenlaternen) along paved village
   * Trottoir sidewalks (~36m spacing, never blocking forks/junctions or abutting walls).
   */
  private buildSwissStreetLamps(
    stations: RoutePackage['stations'],
    centers: THREE.Vector3[],
    rights: THREE.Vector3[],
    forwards: THREE.Vector3[],
    isUrban: Uint8Array,
    barrierBlockedSide: Record<-1 | 1, Set<number>>,
    steelMat: THREE.Material,
  ): void {
    const poleMatrices: THREE.Matrix4[] = [];
    const armMatrices: THREE.Matrix4[] = [];
    const headMatrices: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();
    const poleH = 6.2;
    const armLen = 1.15;
    let lastDist = -100;

    for (let i = 0; i < stations.length; i++) {
      const s = stations[i]!;
      if (isUrban[i] !== 1 || s.sharedRoad || s.structure === 'tunnel' || s.structure === 'bridge') {
        continue;
      }
      if (s.distanceM - lastDist < 36) continue;

      // Prefer right sidewalk (classic Swiss Strassenlaternen layout); fall back to left if blocked
      let side: -1 | 1 | null = null;
      if (!barrierBlockedSide[1].has(i)) side = 1;
      else if (!barrierBlockedSide[-1].has(i)) side = -1;
      if (side === null) continue;

      lastDist = s.distanceM;
      const c = centers[i]!;
      const r = rights[i]!;
      const f = forwards[i]!;
      const latOff = s.roadWidthM * 0.5 + 1.32;
      const px = c.x + r.x * latOff * side;
      const pz = c.z + r.z * latOff * side;
      const baseY = c.y + 0.12;

      // Vertical tapered galvanized steel pole
      dummy.position.set(px, baseY + poleH * 0.5, pz);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poleMatrices.push(dummy.matrix.clone());

      // Cantilever arm reaching inward over the road edge
      const inwardX = -r.x * side;
      const inwardZ = -r.z * side;
      const yawIn = Math.atan2(inwardX, inwardZ);
      dummy.position.set(
        px + inwardX * (armLen * 0.5),
        baseY + poleH - 0.08,
        pz + inwardZ * (armLen * 0.5),
      );
      dummy.rotation.set(0, yawIn, 0);
      dummy.updateMatrix();
      armMatrices.push(dummy.matrix.clone());

      // Slim LED luminaire head tilted slightly toward tarmac
      const headX = px + inwardX * (armLen + 0.08);
      const headY = baseY + poleH - 0.14;
      const headZ = pz + inwardZ * (armLen + 0.08);
      dummy.position.set(headX, headY, headZ);
      dummy.rotation.set(0, Math.atan2(f.x, f.z), 0);
      dummy.updateMatrix();
      headMatrices.push(dummy.matrix.clone());
      this.streetLampAnchors.push(new THREE.Vector3(headX, headY - 0.35, headZ));

      if (poleMatrices.length >= 960) break;
    }

    if (poleMatrices.length === 0) return;

    const poleGeom = new THREE.CylinderGeometry(0.055, 0.085, poleH, 7);
    const armGeom = new THREE.BoxGeometry(0.065, 0.065, armLen);
    const headGeom = new THREE.BoxGeometry(0.24, 0.08, 0.44);
    const headMat = new THREE.MeshStandardMaterial({
      color: 0xd8dee6,
      emissive: new THREE.Color(0xffdfa6),
      emissiveIntensity: 0.12,
      roughness: 0.32,
      metalness: 0.50,
    });
    this.streetLampHeadMat = headMat;

    const poleInst = new THREE.InstancedMesh(poleGeom, steelMat, poleMatrices.length);
    const armInst = new THREE.InstancedMesh(armGeom, steelMat, armMatrices.length);
    const headInst = new THREE.InstancedMesh(headGeom, headMat, headMatrices.length);

    for (let i = 0; i < poleMatrices.length; i++) {
      poleInst.setMatrixAt(i, poleMatrices[i]!);
      armInst.setMatrixAt(i, armMatrices[i]!);
      headInst.setMatrixAt(i, headMatrices[i]!);
    }
    poleInst.instanceMatrix.needsUpdate = true;
    armInst.instanceMatrix.needsUpdate = true;
    headInst.instanceMatrix.needsUpdate = true;
    poleInst.castShadow = true;
    armInst.castShadow = true;

    this.disposables.push(poleGeom, armGeom, headGeom, headMat);
    this.group.add(poleInst, armInst, headInst);
  }

  public clear(): void {
    // Preserve our reusable tunnel & street-lamp point lights while clearing route geometry
    for (let i = this.group.children.length - 1; i >= 0; i--) {
      const child = this.group.children[i]!;
      if (
        !this.tunnelPointLights.includes(child as THREE.PointLight) &&
        !this.streetLampPointLights.includes(child as THREE.PointLight)
      ) {
        this.group.remove(child);
      }
    }
    for (const pl of this.tunnelPointLights) pl.intensity = 0;
    for (const sl of this.streetLampPointLights) sl.intensity = 0;
    this.tunnelLightAnchors.length = 0;
    this.streetLampAnchors.length = 0;
    this.streetLampHeadMat = null;
    this.retroReflectorMats.length = 0;
    this.summitFlagMeshes.length = 0;

    for (const d of this.disposables) safeDispose(d);
    this.disposables.length = 0;

    if (this.materials) {
      safeDispose(this.materials);
      this.materials = null;
    }
  }

  public dispose(): void {
    this.clear();
  }
}
