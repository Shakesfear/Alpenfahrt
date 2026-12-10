import * as THREE from 'three';
import { FloatingOrigin } from '@swiss-cycling/geo';
import type { RoutePackage } from '@swiss-cycling/shared';
import type { WaterPolygonLV95 } from './SwissLandcoverMask.js';

interface WaterUniforms {
  uTime: { value: number };
  uWindDir: { value: THREE.Vector2 };
  uWindSpeed: { value: number };
}

/**
 * Animated Swiss Glacial Lake & Alpine River System:
 * Triangulates real swisstopo MVT water polygons into a single batched mesh
 * shaded with Fresnel turquoise-to-navy depth, wind-driven scrolling normal ripples,
 * and sparkling PMREM sky/sun reflections.
 */
export class WaterSystem {
  public readonly group = new THREE.Group();
  private mesh: THREE.Mesh | null = null;
  private material: THREE.MeshStandardMaterial | null = null;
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
  ): void {
    this.clear();
    this.group.position.set(0, 0, 0);
    if (polygons.length === 0 || route.stations.length === 0) return;

    // Subsample route stations for fast nearest-valley elevation lookup
    const step = Math.max(1, Math.floor(route.stations.length / 250));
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
      // Find nearest route elevation & skip polygons > 2.2 km off-corridor
      let bestDistSq = Infinity;
      let waterEle = route.minElevationM;
      for (const ref of refs) {
        const dx = poly.centroidEast - ref.east;
        const dn = poly.centroidNorth - ref.north;
        const dSq = dx * dx + dn * dn;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          // Seat water surface naturally slightly below road/bank grade so rivers never flood roads
          waterEle = ref.ele - 2.4;
        }
      }
      if (bestDistSq > 2200 * 2200) continue;

      const contour: THREE.Vector2[] = [];
      const localPts: Array<[number, number, number]> = [];
      for (const [east, north] of poly.ringLV95) {
        origin.lv95ToLocal({ east, north, elevation: waterEle }, localScratch);
        contour.push(new THREE.Vector2(localScratch.x, localScratch.z));
        localPts.push([localScratch.x, localScratch.y, localScratch.z]);
      }

      const tris = THREE.ShapeUtils.triangulateShape(contour, []);
      if (tris.length === 0) continue;

      for (const [lx, ly, lz] of localPts) {
        positions.push(lx, ly, lz);
      }
      for (const [i0, i1, i2] of tris) {
        indices.push(vertexCursor + i0!, vertexCursor + i2!, vertexCursor + i1!);
      }
      vertexCursor += localPts.length;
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
    this.group.add(this.mesh);
  }

  private createAlpineWaterMaterial(): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0x165e6d), // Glacial alpine turquoise-blue
      roughness: 0.08,
      metalness: 0.25,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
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
            float a = sin(p.x * 0.45 + p.y * 0.32 + t * 1.4);
            float b = sin(p.x * -0.28 + p.y * 0.62 + t * 1.85);
            float c = sin(p.x * 1.15 - p.y * 0.95 + t * 2.5) * 0.5;
            return (a + b + c) * 0.33;
          }`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          vec2 drift = uWindDir * uTime * (0.35 + uWindSpeed * 0.08);
          float rip = wWave(vWaterWorldPos.xz * 0.75 + drift, uTime);
          vec3 viewDirW = normalize(cameraPosition - vWaterWorldPos);
          float fresnel = pow(1.0 - max(dot(viewDirW, vec3(0.0, 1.0, 0.0)), 0.0), 3.2);
          vec3 deepGlacial = vec3(0.05, 0.24, 0.31);
          vec3 shallowTurquoise = vec3(0.11, 0.44, 0.48);
          diffuseColor.rgb = mix(deepGlacial, shallowTurquoise, 0.45 + 0.35 * rip);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.68, 0.82, 0.94), fresnel * 0.55);`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          float ripR = wWave(vWaterWorldPos.xz * 1.4 + uWindDir * uTime * 0.6, uTime * 1.2);
          roughnessFactor = clamp(0.06 + abs(ripR) * 0.14 + uWindSpeed * 0.008, 0.04, 0.32);`,
        );
    };
    mat.customProgramCacheKey = () => 'swiss-alpine-water-v1';
    return mat;
  }

  public clear(): void {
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
