import * as THREE from 'three';
import { FloatingOrigin } from '@swiss-cycling/geo';
import type { RoutePackage } from '@swiss-cycling/shared';
import type { WaterPolygonLV95 } from './SwissLandcoverMask.js';
import type { TerrainSystem } from './TerrainSystem.js';
import { resolveWaterBodyHeight } from './waterGeometry.js';
import { injectAerialPerspective } from './aerialPerspective.js';

interface WaterUniforms {
  uTime: { value: number };
  uWindDir: { value: THREE.Vector2 };
  uWindSpeed: { value: number };
}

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
  private material: THREE.MeshStandardMaterial | null = null;
  private records: WaterPolygonRecord[] = [];
  private lastSnappedTerrainRevision = -1;
  private readonly uniforms: WaterUniforms = {
    uTime: { value: 0 },
    uWindDir: { value: new THREE.Vector2(0.7, 0.7) },
    uWindSpeed: { value: 2.0 },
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
    this.uniforms.uWindSpeed.value = Math.max(0.4, Math.min(18, windSpeedMs));
    const rad = (windFromDeg * Math.PI) / 180;
    this.uniforms.uWindDir.value.set(-Math.sin(rad), Math.cos(rad));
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
    const gx = this.group.position.x;
    const gy = this.group.position.y;
    const gz = this.group.position.z;

    let anyUpdated = false;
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
      } else {
        // Sloped alpine river: follow local valley floor while avoiding bank spikes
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

          const currY = posAttr.getY(rec.startVert + v);
          if (Math.abs(currY - targetY) > 0.02) {
            posAttr.setY(rec.startVert + v, targetY);
            anyUpdated = true;
          }
        }
      }
    }

    if (anyUpdated) {
      posAttr.needsUpdate = true;
      this.mesh.geometry.computeVertexNormals();
      this.mesh.geometry.computeBoundingSphere();
    }
  }

  private createAlpineWaterMaterial(): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x0b435c),
      roughness: 0.14,
      metalness: 0.12,
      envMapIntensity: 0.9,
      transparent: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
      side: THREE.FrontSide,
    });

    const uniforms = this.uniforms;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms['uTime'] = uniforms.uTime;
      shader.uniforms['uWindDir'] = uniforms.uWindDir;
      shader.uniforms['uWindSpeed'] = uniforms.uWindSpeed;

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vWaterWorldPos;`,
        )
        .replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          vWaterWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          uniform float uTime;
          uniform vec2 uWindDir;
          uniform float uWindSpeed;
          varying vec3 vWaterWorldPos;

          float wWave(vec2 p, float t) {
            float a = sin(p.x * 0.42 + p.y * 0.31 + t * 1.35);
            float b = sin(p.x * -0.27 + p.y * 0.59 + t * 1.75);
            float c = sin(p.x * 1.12 - p.y * 0.94 + t * 2.45) * 0.45;
            float d = sin(p.x * 2.35 + p.y * 1.85 - t * 3.1) * 0.22;
            return (a + b + c + d) * 0.28;
          }`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          vec2 wDrift = uWindDir * uTime * (0.32 + uWindSpeed * 0.08);
          vec2 wUv = vWaterWorldPos.xz * 0.42 + wDrift;
          float rip = wWave(wUv, uTime);
          float swell = sin(vWaterWorldPos.x * 0.035 + vWaterWorldPos.z * 0.028 + uTime * 0.4) * 0.5 + 0.5;
          vec3 viewDirW = normalize(cameraPosition - vWaterWorldPos + vec3(0.0, 1e-5, 0.0));
          float f0 = clamp(1.0 - max(dot(viewDirW, vec3(0.0, 1.0, 0.0)), 0.0), 0.0, 1.0);
          float fresnel = f0 * f0 * f0;
          vec3 deepAlpine = vec3(0.02, 0.13, 0.23);
          vec3 shallowTeal = vec3(0.04, 0.25, 0.34);
          vec3 grazingBlue = vec3(0.16, 0.38, 0.58);
          diffuseColor.rgb = mix(deepAlpine, shallowTeal, clamp(0.35 + 0.35 * swell + 0.25 * rip, 0.0, 1.0));
          diffuseColor.rgb = mix(diffuseColor.rgb, grazingBlue, fresnel * 0.32);`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          {
            vec2 nDrift = uWindDir * uTime * (0.42 + uWindSpeed * 0.10);
            vec2 nUv = vWaterWorldPos.xz * 0.72 + nDrift;
            float eps = 0.14;
            float hC = wWave(nUv, uTime);
            float hX = wWave(nUv + vec2(eps, 0.0), uTime);
            float hZ = wWave(nUv + vec2(0.0, eps), uTime);
            float rippleAmp = clamp(0.09 + uWindSpeed * 0.018, 0.09, 0.26);
            vec3 worldPerturb = normalize(vec3((hC - hX) / eps * rippleAmp, 1.0, (hC - hZ) / eps * rippleAmp));
            vec3 viewPerturb = normalize((viewMatrix * vec4(worldPerturb, 0.0)).xyz);
            normal = normalize(mix(normal, viewPerturb, 0.9));
          }`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          float ripR = wWave(vWaterWorldPos.xz * 1.25 + uWindDir * uTime * 0.55, uTime * 1.15);
          roughnessFactor = clamp(0.09 + abs(ripR) * 0.18 + uWindSpeed * 0.008, 0.07, 0.34);`,
        );
      injectAerialPerspective(shader);
    };
    mat.customProgramCacheKey = () => 'swiss-alpine-water-v3-p1';
    return mat;
  }

  public clear(): void {
    this.records = [];
    this.lastSnappedTerrainRevision = -1;
    if (this.mesh) {
      this.group.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh = null;
    }
    if (this.material) {
      this.material.dispose();
      this.material = null;
    }
  }

  public dispose(): void {
    this.clear();
  }
}
