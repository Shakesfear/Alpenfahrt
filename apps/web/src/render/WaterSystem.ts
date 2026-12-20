import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  cos,
  dot,
  exp,
  float,
  Fn,
  length,
  max,
  mix,
  normalize,
  positionWorld,
  sin,
  smoothstep,
  transformNormalToView,
  uniform,
  vec2,
  vec3,
} from 'three/tsl';
import { FloatingOrigin } from '@swiss-cycling/geo';
import type { RoutePackage } from '@swiss-cycling/shared';
import type { WaterPolygonLV95 } from './SwissLandcoverMask.js';
import type { TerrainSystem } from './TerrainSystem.js';
import { resolveWaterBodyHeight } from './waterGeometry.js';
import { SHARED_AERIAL_UNIFORMS } from './aerialPerspective.js';
import { safeDispose } from './safeDispose.js';

const wWaveTsl = Fn(([p, t]: [ReturnType<typeof vec2>, ReturnType<typeof float>]) => {
  const a = sin(p.x.mul(0.42).add(p.y.mul(0.31)).add(t.mul(1.35)));
  const b = sin(p.x.mul(-0.27).add(p.y.mul(0.59)).add(t.mul(1.75)));
  const c = sin(p.x.mul(1.12).sub(p.y.mul(0.94)).add(t.mul(2.45))).mul(0.45);
  const d = sin(p.x.mul(2.35).add(p.y.mul(1.85)).sub(t.mul(3.1))).mul(0.22);
  return a.add(b).add(c).add(d).mul(0.28);
});

interface WaterPolygonRecord {
  startVert: number;
  vertCount: number;
  /** Build-time local [x, z] for every vertex of this polygon (outer + holes) */
  vertsXZ: Float32Array;
  /** Build-time local [x, z] centroids of the largest interior triangles */
  samplePtsXZ: Float32Array;
  centroidX: number;
  centroidZ: number;
  fallbackLocalY: number;
}

/**
 * Animated Swiss Glacial Lake, Reservoir & Alpine River System:
 * Triangulates real swisstopo MVT water polygons (including MultiPolygons &
 * island holes, clipped cleanly at tile boundaries) into a single batched mesh
 * grounded dynamically onto live `swissALTI3D` terrain via `snapToTerrain()`.
 */
export class WaterSystem {
  public readonly group = new THREE.Group();
  private mesh: THREE.Mesh | null = null;
  private material: MeshStandardNodeMaterial | null = null;
  private records: WaterPolygonRecord[] = [];
  private lastSnappedTerrainRevision = -1;
  private readonly uniforms = {
    uTime: uniform(0.0),
    uWindDir: uniform(new THREE.Vector2(0.7, 0.7)),
    uWindSpeed: uniform(2.0),
  };

  constructor() {
    this.group.name = 'SwissAlpineWaterGroup';
  }

  public shiftOrigin(delta: { x: number; y: number; z: number }): void {
    this.group.position.x += delta.x;
    this.group.position.y += delta.y;
    this.group.position.z += delta.z;
  }

  public update(elapsedSec: number, windSpeedMs: number, windFromDeg: number): void {
    this.uniforms.uTime.value = elapsedSec;
    this.uniforms.uWindSpeed.value = Math.max(0.0, Math.min(25, windSpeedMs));
    const rad = (windFromDeg * Math.PI) / 180;
    this.uniforms.uWindDir.value.set(-Math.sin(rad), Math.cos(rad));
  }

  /** Returns approximate horizontal distance (m) from a world position to the nearest Swiss lake/river. */
  public getNearestWaterDistanceM(localX: number, localZ: number): number {
    if (this.records.length === 0) return Infinity;
    const gx = this.group.position.x;
    const gz = this.group.position.z;
    let bestSq = Infinity;
    for (const rec of this.records) {
      const dx = rec.centroidX + gx - localX;
      const dz = rec.centroidZ + gz - localZ;
      const dSq = dx * dx + dz * dz;
      if (dSq < bestSq) bestSq = dSq;
    }
    return Math.sqrt(bestSq);
  }

  public buildFromPolygons(
    polygons: readonly WaterPolygonLV95[],
    route: RoutePackage,
    origin: FloatingOrigin,
    terrain?: TerrainSystem,
  ): void {
    this.clear();
    this.group.position.set(0, 0, 0);
    if (polygons.length === 0 || route.stations.length === 0) return;

    // Subsample route stations for fast corridor distance & fallback elevation lookup
    const step = Math.max(1, Math.floor(route.stations.length / 260));
    const refs: Array<{ east: number; north: number; ele: number }> = [];
    for (let i = 0; i < route.stations.length; i += step) {
      const s = route.stations[i]!;
      refs.push({ east: s.east, north: s.north, ele: s.elevationM });
    }

    const positions: number[] = [];
    const shoreSlope: number[] = [];
    const flowDirs: number[] = [];
    const waterDepths: number[] = [];
    const indices: number[] = [];
    let vertexCursor = 0;
    const localScratch = { x: 0, y: 0, z: 0 };

    for (const poly of polygons) {
      // Find nearest route station & keep water within 3.2 km of the route corridor
      let bestDistSq = Infinity;
      let fallbackEle = route.minElevationM;
      for (const ref of refs) {
        const dx = poly.centroidEast - ref.east;
        const dn = poly.centroidNorth - ref.north;
        const dSq = dx * dx + dn * dn;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          fallbackEle = ref.ele - 1.2;
        }
      }
      if (bestDistSq > 3200 * 3200) continue;

      const contour: THREE.Vector2[] = [];
      const polyLocalPts: Array<[number, number, number]> = [];
      for (const [east, north] of poly.ringLV95) {
        origin.lv95ToLocal({ east, north, elevation: fallbackEle }, localScratch);
        contour.push(new THREE.Vector2(localScratch.x, localScratch.z));
        polyLocalPts.push([localScratch.x, localScratch.y, localScratch.z]);
      }
      if (contour.length < 3) continue;

      const holes: THREE.Vector2[][] = [];
      for (const holeLV of poly.holesLV95) {
        const hole2D: THREE.Vector2[] = [];
        for (const [east, north] of holeLV) {
          origin.lv95ToLocal({ east, north, elevation: fallbackEle }, localScratch);
          hole2D.push(new THREE.Vector2(localScratch.x, localScratch.z));
          polyLocalPts.push([localScratch.x, localScratch.y, localScratch.z]);
        }
        if (hole2D.length >= 3) {
          holes.push(hole2D);
        }
      }

      const tris = THREE.ShapeUtils.triangulateShape(contour, holes);
      if (tris.length === 0) continue;

      const vertCount = polyLocalPts.length;
      const vertsXZ = new Float32Array(vertCount * 2);
      let sumX = 0;
      let sumZ = 0;
      for (let v = 0; v < vertCount; v++) {
        const [lx, ly, lz] = polyLocalPts[v]!;
        positions.push(lx, ly, lz);
        // Perimeter vertices lie on the water shoreline (x=1.0); river slope flag (y) updated on snapToTerrain
        shoreSlope.push(1.0, 0.0);
        flowDirs.push(0.0, 0.0);
        // Approximate initial optical depth (refined per vertex on snapToTerrain for Beer-Lambert turquoise shallows)
        waterDepths.push(2.8);
        vertsXZ[v * 2] = lx;
        vertsXZ[v * 2 + 1] = lz;
        sumX += lx;
        sumZ += lz;
      }

      // Emit triangles with guaranteed upward (+Y) winding and collect interior triangle centroids
      const triCandidates: Array<{ area: number; cx: number; cz: number }> = [];
      for (const [i0, i1, i2] of tris) {
        if (
          i0 === undefined ||
          i1 === undefined ||
          i2 === undefined ||
          i0 >= vertCount ||
          i1 >= vertCount ||
          i2 >= vertCount
        ) {
          continue;
        }
        const a = polyLocalPts[i0]!;
        const b = polyLocalPts[i1]!;
        const c = polyLocalPts[i2]!;
        // Cross product Y component of (b - a) x (c - a)
        const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
        const area = Math.abs(ny) * 0.5;
        if (area < 0.05) continue;

        if (ny >= 0) {
          indices.push(vertexCursor + i0, vertexCursor + i1, vertexCursor + i2);
        } else {
          indices.push(vertexCursor + i0, vertexCursor + i2, vertexCursor + i1);
        }

        triCandidates.push({
          area,
          cx: (a[0] + b[0] + c[0]) / 3,
          cz: (a[2] + b[2] + c[2]) / 3,
        });
      }

      if (triCandidates.length === 0) {
        positions.length -= vertCount * 3;
        shoreSlope.length -= vertCount * 2;
        flowDirs.length -= vertCount * 2;
        waterDepths.length -= vertCount;
        continue;
      }

      // Pick up to 24 largest interior triangle centroids (strictly inside lake, outside islands!)
      triCandidates.sort((u, v) => v.area - u.area);
      const sampleCount = Math.min(24, triCandidates.length);
      const samplePtsXZ = new Float32Array(sampleCount * 2);
      for (let s = 0; s < sampleCount; s++) {
        const tc = triCandidates[s]!;
        samplePtsXZ[s * 2] = tc.cx;
        samplePtsXZ[s * 2 + 1] = tc.cz;
      }

      this.records.push({
        startVert: vertexCursor,
        vertCount,
        vertsXZ,
        samplePtsXZ,
        centroidX: sumX / vertCount,
        centroidZ: sumZ / vertCount,
        fallbackLocalY: polyLocalPts[0]![1],
      });

      vertexCursor += vertCount;
    }

    if (indices.length === 0) return;

    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geom.setAttribute('aShoreSlope', new THREE.Float32BufferAttribute(shoreSlope, 2));
    geom.setAttribute('aFlowDir', new THREE.Float32BufferAttribute(flowDirs, 2));
    geom.setAttribute('aDepthM', new THREE.Float32BufferAttribute(waterDepths, 1));
    geom.setIndex(indices);
    geom.computeVertexNormals();
    geom.computeBoundingSphere();

    this.material = this.createAlpineWaterMaterial();
    this.mesh = new THREE.Mesh(geom, this.material);
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false;
    this.group.add(this.mesh);

    this.lastSnappedTerrainRevision = -1;
    if (terrain) {
      this.snapToTerrain(terrain, true);
    }
  }

  /**
   * Re-seats every water polygon onto exact `swissALTI3D` terrain height whenever
   * new terrain tiles finish streaming in. Flat Swiss lakes & reservoirs lock onto
   * a crisp horizontal water plane `+0.24 m` above the flattened `swissALTI3D`
   * lake surface, while steep mountain rivers follow their local valley floor.
   */
  public snapToTerrain(terrain: TerrainSystem, force = false): void {
    if (!this.mesh || this.records.length === 0) return;
    const rev = terrain.getHeightRevision();
    if (!force && rev === this.lastSnappedTerrainRevision) return;
    this.lastSnappedTerrainRevision = rev;

    const posAttr = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const shoreAttr = this.mesh.geometry.getAttribute('aShoreSlope') as THREE.BufferAttribute | undefined;
    const flowAttr = this.mesh.geometry.getAttribute('aFlowDir') as THREE.BufferAttribute | undefined;
    const depthAttr = this.mesh.geometry.getAttribute('aDepthM') as THREE.BufferAttribute | undefined;
    const gx = this.group.position.x;
    const gy = this.group.position.y;
    const gz = this.group.position.z;

    let anyUpdated = false;
    let shoreUpdated = false;
    let flowUpdated = false;
    let depthUpdated = false;
    const interiorHeights: number[] = [];

    for (const rec of this.records) {
      interiorHeights.length = 0;
      const sampleCount = rec.samplePtsXZ.length >> 1;
      for (let s = 0; s < sampleCount; s++) {
        const sx = rec.samplePtsXZ[s * 2]!;
        const sz = rec.samplePtsXZ[s * 2 + 1]!;
        const h = terrain.sampleHeightAt(sx + gx, sz + gz);
        if (h !== null) {
          interiorHeights.push(h - gy);
        }
      }

      if (interiorHeights.length === 0) continue;

      const resolved = resolveWaterBodyHeight(interiorHeights);
      if (!resolved) continue;

      if (resolved.isFlat) {
        const targetY = resolved.flatY;
        const firstCurr = posAttr.getY(rec.startVert);
        if (Math.abs(firstCurr - targetY) > 0.015) {
          for (let v = 0; v < rec.vertCount; v++) {
            posAttr.setY(rec.startVert + v, targetY);
          }
          anyUpdated = true;
        }
        // Refine optical shoreline depth against nearby terrain elevation for glacial turquoise shallows.
        if (depthAttr) {
          for (let v = 0; v < rec.vertCount; v++) {
            const vx = rec.vertsXZ[v * 2]!;
            const vz = rec.vertsXZ[v * 2 + 1]!;
            const hBed = terrain.sampleHeightAt(vx + gx, vz + gz);
            const approxDepth = hBed !== null ? Math.max(0.25, Math.min(18.0, targetY - (hBed - gy) + 1.4)) : 4.2;
            if (Math.abs(depthAttr.getX(rec.startVert + v) - approxDepth) > 0.08) {
              depthAttr.setX(rec.startVert + v, approxDepth);
              depthUpdated = true;
            }
          }
        }
      } else {
        // Sloped alpine river: follow local valley floor, estimate downstream flow tangent & flag whitewater!
        if (shoreAttr) {
          for (let v = 0; v < rec.vertCount; v++) {
            shoreAttr.setY(rec.startVert + v, 1.0);
          }
          shoreUpdated = true;
        }
        let hiY = -1e9;
        let loY = 1e9;
        let hiX = 0;
        let hiZ = 0;
        let loX = 0;
        let loZ = 0;
        for (let v = 0; v < rec.vertCount; v++) {
          const vx = rec.vertsXZ[v * 2]!;
          const vz = rec.vertsXZ[v * 2 + 1]!;
          const hV = terrain.sampleHeightAt(vx + gx, vz + gz);
          const inX = vx + (rec.centroidX - vx) * 0.22;
          const inZ = vz + (rec.centroidZ - vz) * 0.22;
          const hIn = terrain.sampleHeightAt(inX + gx, inZ + gz);

          let targetY = resolved.flatY;
          if (hV !== null && hIn !== null) {
            targetY = Math.min(hV, hIn) - gy + 0.22;
          } else if (hV !== null) {
            targetY = hV - gy + 0.22;
          } else if (hIn !== null) {
            targetY = hIn - gy + 0.22;
          }

          if (targetY > hiY) { hiY = targetY; hiX = vx; hiZ = vz; }
          if (targetY < loY) { loY = targetY; loX = vx; loZ = vz; }

          const currY = posAttr.getY(rec.startVert + v);
          if (Math.abs(currY - targetY) > 0.02) {
            posAttr.setY(rec.startVert + v, targetY);
            anyUpdated = true;
          }
          if (depthAttr) {
            depthAttr.setX(rec.startVert + v, 1.05);
            depthUpdated = true;
          }
        }
        if (flowAttr && hiY - loY > 0.12) {
          const dx = loX - hiX;
          const dz = loZ - hiZ;
          const len = Math.hypot(dx, dz);
          if (len > 0.5) {
            const fx = dx / len;
            const fz = dz / len;
            for (let v = 0; v < rec.vertCount; v++) {
              flowAttr.setXY(rec.startVert + v, fx, fz);
            }
            flowUpdated = true;
          }
        }
      }
    }

    if (anyUpdated) {
      posAttr.needsUpdate = true;
      this.mesh.geometry.computeVertexNormals();
      this.mesh.geometry.computeBoundingSphere();
    }
    if (shoreUpdated && shoreAttr) {
      shoreAttr.needsUpdate = true;
    }
    if (flowUpdated && flowAttr) {
      flowAttr.needsUpdate = true;
    }
    if (depthUpdated && depthAttr) {
      depthAttr.needsUpdate = true;
    }
  }

  private createAlpineWaterMaterial(): MeshStandardNodeMaterial {
    const mat = new MeshStandardNodeMaterial({
      color: new THREE.Color(0x0b435c),
      roughness: 0.08,
      metalness: 0.16,
      envMapIntensity: 1.35,
      transparent: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
      side: THREE.FrontSide,
    });

    const uTime = this.uniforms.uTime;
    const uWindDir = this.uniforms.uWindDir;
    const uWindSpeed = this.uniforms.uWindSpeed;

    const toCam = cameraPosition.sub(positionWorld);
    const waterDist = length(toCam);
    const viewDirW = toCam.div(max(waterDist, float(0.0001)));
    const rippleDistFade = float(1.0).sub(smoothstep(180.0, 1100.0, waterDist));

    const aShoreSlope = attribute('aShoreSlope', 'vec2');
    const aFlowDir = attribute('aFlowDir', 'vec2');
    const aDepthM = attribute('aDepthM', 'float');
    const isSlopedRiver = aShoreSlope.y;
    const flowLen = length(aFlowDir);
    const hasFlow = smoothstep(0.1, 0.5, flowLen);
    const driftDir = mix(uWindDir, aFlowDir.div(max(flowLen, float(0.001))), isSlopedRiver.mul(hasFlow));
    const orthoDir = vec2(driftDir.y.negate(), driftDir.x);

    // 1. Flow-tangent scrolling & rotated irrational-ratio 4-wave Gerstner gradient normals (zero diagonal banding!)
    const flowSpd = mix(float(0.22).add(uWindSpeed.mul(0.14)), float(1.95).add(uWindSpeed.mul(0.09)), isSlopedRiver);
    const pFlow = positionWorld.xz.sub(driftDir.mul(uTime.mul(flowSpd)));
    const wDriftB = orthoDir.mul(uTime.mul(0.24));
    const wUvA = pFlow.mul(0.34);
    const wUvB = pFlow.mul(0.72).sub(wDriftB);
    const ripA = wWaveTsl(wUvA, uTime);
    const ripB = wWaveTsl(wUvB, uTime.mul(1.25));
    const rip = ripA.mul(0.62).add(ripB.mul(0.38)).mul(rippleDistFade);

    const d1 = normalize(driftDir.mul(0.85).add(orthoDir.mul(0.52)));
    const d2 = normalize(driftDir.mul(-0.46).add(orthoDir.mul(0.89)));
    const d3 = normalize(driftDir.mul(0.28).sub(orthoDir.mul(0.96)));
    const d4 = normalize(driftDir.mul(0.94).sub(orthoDir.mul(0.34)));
    const ph1 = dot(pFlow, d1).mul(0.82).add(uTime.mul(1.15));
    const ph2 = dot(pFlow, d2).mul(1.73).sub(uTime.mul(1.62));
    const ph3 = dot(pFlow, d3).mul(3.41).add(uTime.mul(2.38));
    const ph4 = dot(pFlow, d4).mul(6.97).sub(uTime.mul(3.11));

    const swell = sin(positionWorld.x.mul(0.022).add(positionWorld.z.mul(0.019)).add(uTime.mul(0.38)))
      .mul(0.5)
      .add(0.5);
    const bankWave = sin(positionWorld.x.mul(0.09).sub(positionWorld.z.mul(0.075)).add(uTime.mul(0.65)))
      .mul(0.5)
      .add(0.5);

    const rippleAmp = clamp(float(0.025).add(uWindSpeed.mul(0.0145)), 0.025, 0.30)
      .mul(mix(float(1.0), float(1.45), isSlopedRiver))
      .mul(float(0.20).add(rippleDistFade.mul(0.80)));
    const gGrad = d1.mul(cos(ph1).mul(0.42))
      .add(d2.mul(cos(ph2).mul(0.30)))
      .add(d3.mul(cos(ph3).mul(0.18).mul(rippleDistFade)))
      .add(d4.mul(cos(ph4).mul(0.10).mul(rippleDistFade)));
    const worldPerturb = normalize(
      vec3(gGrad.x.mul(rippleAmp).negate(), float(1.0), gGrad.y.mul(rippleAmp).negate()),
    );
    mat.normalNode = transformNormalToView(worldPerturb);

    // Physical Schlick Fresnel + Beer-Lambert glacial depth absorption (turquoise shallows -> deep emerald-navy!)
    const ndv = clamp(dot(viewDirW, worldPerturb), 0.0, 1.0);
    const invNdv = float(1.0).sub(ndv);
    const inv2 = invNdv.mul(invNdv);
    const fresnel = float(0.02).add(float(0.98).mul(inv2.mul(inv2).mul(invNdv)));

    const shallowPebble = vec3(0.22, 0.30, 0.27);
    const deepAlpine = vec3(0.012, 0.088, 0.175);
    const glacialTurquoise = vec3(0.075, 0.345, 0.385);
    const beerT = vec3(
      exp(aDepthM.mul(-0.42)),
      exp(aDepthM.mul(-0.11)),
      exp(aDepthM.mul(-0.055)),
    );
    const baseBody = mix(
      deepAlpine,
      glacialTurquoise,
      clamp(float(0.28).add(swell.mul(0.38)).add(bankWave.mul(0.22)).add(rip.mul(0.18)), 0.0, 1.0),
    );
    const waterBody = mix(baseBody, shallowPebble.mul(0.75).add(glacialTurquoise.mul(0.35)), clamp(beerT.g.mul(0.65), 0.0, 0.72));
    const skyReflect = mix(
      SHARED_AERIAL_UNIFORMS.uAtmoZenithColor.mul(0.75),
      SHARED_AERIAL_UNIFORMS.uAtmoHorizonColor.mul(0.92),
      clamp(invNdv.mul(1.15), 0.0, 1.0),
    );
    // Wind-driven lake whitecaps, shoreline lap foam & rushing sloped mountain-river whitewater foam!
    const crestFoam = smoothstep(0.46, 0.80, ripA.add(ripB).mul(0.55).add(0.5))
      .mul(smoothstep(4.5, 14.0, uWindSpeed))
      .mul(float(0.25).add(rippleDistFade.mul(0.75)))
      .mul(0.62);
    const riverWhitewater = smoothstep(0.42, 0.78, ripA.mul(0.6).add(ripB.mul(0.6)).add(0.52))
      .mul(isSlopedRiver)
      .mul(rippleDistFade)
      .mul(0.68);
    const shallowEdgeMask = float(1.0).sub(smoothstep(0.35, 1.8, aDepthM));
    const shoreLap = smoothstep(0.72, 0.96, sin(positionWorld.x.mul(0.85).add(positionWorld.z.mul(0.75)).sub(uTime.mul(2.1))).mul(0.5).add(0.5))
      .mul(max(aShoreSlope.x.mul(0.55), shallowEdgeMask))
      .mul(rippleDistFade)
      .mul(0.22);
    const totalFoam = clamp(crestFoam.add(riverWhitewater).add(shoreLap), 0.0, 0.82);
    const reflectedWater = mix(waterBody, skyReflect, clamp(fresnel.mul(0.88), 0.0, 0.88));
    mat.colorNode = mix(reflectedWater, vec3(0.90, 0.95, 0.99), totalFoam);

    // 3. Mirror-smooth calm lakes -> wind-roughened choppy rivers & foamy rapids
    const ripR = wWaveTsl(positionWorld.xz.mul(1.35).add(uWindDir.mul(uTime.mul(0.60))), uTime.mul(1.2)).mul(
      rippleDistFade,
    );
    mat.roughnessNode = clamp(
      float(0.032).add(abs(ripR).mul(0.12)).add(uWindSpeed.mul(0.0085)).add(totalFoam.mul(0.60)),
      0.03,
      0.68,
    );

    // 4. Sparkling alpine sun glitter path across dual-layer ripples
    const wSunHalf = normalize(normalize(SHARED_AERIAL_UNIFORMS.uAtmoSunDir).add(viewDirW).add(vec3(0.0, 0.00001, 0.0)));
    const nh = clamp(dot(worldPerturb, wSunHalf), 0.0, 1.0);
    const nh2 = nh.mul(nh);
    const nh4 = nh2.mul(nh2);
    const nh16 = nh4.mul(nh4).mul(nh4).mul(nh4);
    const sunSparkle = nh16.mul(nh16).mul(nh16).mul(float(0.45).add(rippleDistFade.mul(0.55)));
    mat.emissiveNode = SHARED_AERIAL_UNIFORMS.uAtmoSunColor
      .mul(sunSparkle)
      .mul(1.85)
      .mul(SHARED_AERIAL_UNIFORMS.uAtmoDaylight);

    return mat;
  }

  public clear(): void {
    this.records = [];
    this.lastSnappedTerrainRevision = -1;
    if (this.mesh) {
      this.group.remove(this.mesh);
      safeDispose(this.mesh.geometry);
      this.mesh = null;
    }
    if (this.material) {
      safeDispose(this.material);
      this.material = null;
    }
  }

  public dispose(): void {
    this.clear();
  }
}
