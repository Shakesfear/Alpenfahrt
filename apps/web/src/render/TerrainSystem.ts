import * as THREE from 'three';
import { FloatingOrigin, wgs84ToLV95 } from '@swiss-cycling/geo';
import { SWISSTOPO_ENDPOINTS, type RoutePackage } from '@swiss-cycling/shared';
import { RouteCorridorCarver } from './corridorCarver.js';
import {
  geodeticTileBounds,
  lonLatToGeodeticTile,
  lonLatToMercatorTileFrac,
  parseQuantizedMesh,
  type GeodeticTileBounds,
} from './quantizedMesh.js';
import { TileHeightIndex } from './terrainHeightIndex.js';
import { injectAerialPerspective } from './aerialPerspective.js';
import { createSwissTerrainPbrSuite, type SwissTerrainPbrSuite } from './terrainMaterials.js';

interface TerrainLayerJson {
  tiles?: string[];
  version?: string;
}

interface LoadedTerrainTile {
  key: string;
  z: number;
  x: number;
  y: number;
  mesh: THREE.Mesh;
  texture: THREE.Texture | null;
  heightIndex: TileHeightIndex | null;
}

export interface TerrainStatus {
  nearLoaded: number;
  farLoaded: number;
  pending: number;
  error: string | null;
}

export interface TerrainShaderUniforms {
  uOriginElevationM: { value: number };
  uSnowlineM: { value: number };
  uWetness: { value: number };
  uCloudTime: { value: number };
  uCloudCover: { value: number };
  uCloudSunDir: { value: THREE.Vector3 };
  uCloudDaylight: { value: number };
  uMeadowAlbedo: { value: THREE.Texture };
  uMeadowNormal: { value: THREE.Texture };
  uForestAlbedo: { value: THREE.Texture };
  uForestNormal: { value: THREE.Texture };
  uRockAlbedo: { value: THREE.Texture };
  uRockNormal: { value: THREE.Texture };
}

const CORE_ZOOM = 14; // ~850 m x 1.2 km ultra-sharp swissALTI3D corridor tiles (~5-8m vertices!)
const CORE_RADIUS = 2; // 5x5 grid (~4.2 km x 6 km) covering the full 2.6km swissBUILDINGS3D view at 0.0m bias
const NEAR_ZOOM = 13; // ~1.7 km x 2.4 km mid-field swissALTI3D tiles
const NEAR_RADIUS = 2; // 5x5 grid (~9 km x 12 km terrain)
const FAR_ZOOM = 11; // ~6.8 km x 9.7 km alpine panorama tiles
const FAR_RADIUS = 3; // 7x7 grid (~48 km x 68 km 360-degree alpine horizon!)

const SWISSIMAGE_CORE_Z = 16; // Crisp 10-30cm SWISSIMAGE right beside the road
const SWISSIMAGE_NEAR_Z = 15;
const SWISSIMAGE_FAR_Z = 13;

// Verified directly against api3.geo.admin.ch: ch.swisstopo.terrain.3d stores exact Swiss orthometric heights (LN02 m ü. M.)
const CESIUM_TO_ORTHO_OFFSET_M = 0.0;

/**
 * Injects procedural alpine realism into swisstopo terrain materials:
 * - Close-up micro-detail sharpening (eliminates blurry satellite zoom-in)
 * - Slope-driven triplanar Swiss granite cliff strata on steep walls (>34 deg)
 * - Altitude- & slope-driven alpine snowline (snow on ledges, dark rock on vertical cliffs)
 * - Wet rock & grass darkening during rain
 */
function applyAlpineTerrainShader(
  material: THREE.MeshStandardMaterial,
  uniforms: TerrainShaderUniforms,
  isNear: boolean,
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms['uOriginElevationM'] = uniforms.uOriginElevationM;
    shader.uniforms['uSnowlineM'] = uniforms.uSnowlineM;
    shader.uniforms['uWetness'] = uniforms.uWetness;
    shader.uniforms['uCloudTime'] = uniforms.uCloudTime;
    shader.uniforms['uCloudCover'] = uniforms.uCloudCover;
    shader.uniforms['uCloudSunDir'] = uniforms.uCloudSunDir;
    shader.uniforms['uCloudDaylight'] = uniforms.uCloudDaylight;
    shader.uniforms['uMeadowAlbedo'] = uniforms.uMeadowAlbedo;
    shader.uniforms['uMeadowNormal'] = uniforms.uMeadowNormal;
    shader.uniforms['uForestAlbedo'] = uniforms.uForestAlbedo;
    shader.uniforms['uForestNormal'] = uniforms.uForestNormal;
    shader.uniforms['uRockAlbedo'] = uniforms.uRockAlbedo;
    shader.uniforms['uRockNormal'] = uniforms.uRockNormal;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vTerrWorldPos;
        varying vec3 vTerrWorldNormal;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vTerrWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTerrWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uOriginElevationM;
        uniform float uSnowlineM;
        uniform float uWetness;
        uniform float uCloudTime;
        uniform float uCloudCover;
        uniform vec3 uCloudSunDir;
        uniform float uCloudDaylight;
        uniform sampler2D uMeadowAlbedo;
        uniform sampler2D uMeadowNormal;
        uniform sampler2D uForestAlbedo;
        uniform sampler2D uForestNormal;
        uniform sampler2D uRockAlbedo;
        uniform sampler2D uRockNormal;
        varying vec3 vTerrWorldPos;
        varying vec3 vTerrWorldNormal;

        float terrHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float terrNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(terrHash(i), terrHash(i + vec2(1.0, 0.0)), u.x),
            mix(terrHash(i + vec2(0.0, 1.0)), terrHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float terrFbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 4; i++) {
            v += a * terrNoise(p);
            p = p * 2.07 + vec2(13.4, 29.1);
            a *= 0.5;
          }
          return v;
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 wn = normalize(vTerrWorldNormal + vec3(0.0, 1e-5, 0.0));
        float absEle = uOriginElevationM + vTerrWorldPos.y;
        float camDist = length(vTerrWorldPos - cameraPosition);
        float nearFade = 1.0 - smoothstep(28.0, 290.0, camDist);
        float ultraNear = 1.0 - smoothstep(10.0, 110.0, camDist);

        // 1. Multi-biome anti-tiled PBR texture splatting (Meadow Turf + Forest Floor + Fractured Granite)
        vec2 pXZ = vTerrWorldPos.xz;
        float macroTurf = terrFbm(pXZ * 0.055);
        float fineBlade = terrNoise(pXZ * 2.6);
        vec2 uvFine = pXZ * 0.24;
        vec2 uvCoarse = mat2(0.80, -0.60, 0.60, 0.80) * pXZ * 0.068;

        // Classify SWISSIMAGE pixel into Meadow vs Dark Conifer Forest Floor vs Urban/Road/Scree
        float baseLum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
        float greenChroma = clamp((diffuseColor.g - max(diffuseColor.r, diffuseColor.b) * 0.85) * 4.8, 0.0, 1.0);
        float forestFloorW = smoothstep(0.24, 0.08, baseLum) * smoothstep(0.05, 0.35, greenChroma);
        float meadowW = smoothstep(0.12, 0.55, greenChroma) * (1.0 - forestFloorW * 0.78);

        vec3 pbrBiomeNorm = vec3(0.0, 0.0, 1.0);
        float pbrHeight = 0.5;

        ${
          isNear
            ? `
        if (nearFade > 0.01) {
          vec3 mColA = texture2D(uMeadowAlbedo, uvFine).rgb;
          vec3 mColB = texture2D(uMeadowAlbedo, uvCoarse).rgb;
          vec3 meadowTex = mix(mColA, mColB, 0.38);
          vec4 mNrmA = texture2D(uMeadowNormal, uvFine);
          vec4 mNrmB = texture2D(uMeadowNormal, uvCoarse);
          vec3 meadowN = normalize(mix(mNrmA.rgb, mNrmB.rgb, 0.35) * 2.0 - 1.0);

          vec3 fColA = texture2D(uForestAlbedo, uvFine * 1.15).rgb;
          vec3 fColB = texture2D(uForestAlbedo, uvCoarse * 1.1).rgb;
          vec3 forestTex = mix(fColA, fColB, 0.35);
          vec4 fNrmA = texture2D(uForestNormal, uvFine * 1.15);
          vec3 forestN = normalize(fNrmA.rgb * 2.0 - 1.0);

          // Height-modulated blend between lush meadow turf & needle-moss forest floor
          float fWeight = clamp(forestFloorW + (fNrmA.a - mNrmA.a) * 0.25, 0.0, 1.0);
          vec3 groundTex = mix(meadowTex, forestTex, fWeight);
          pbrBiomeNorm = normalize(mix(meadowN, forestN, fWeight));
          pbrHeight = mix(mNrmA.a, fNrmA.a, fWeight);

          // Preserve real SWISSIMAGE macro hues/fields while replacing blurry ortho pixels with crisp PBR texture!
          float vegMask = clamp(meadowW + forestFloorW, 0.0, 1.0);
          vec3 macroTint = diffuseColor.rgb / max(vec3(0.18), vec3(baseLum));
          vec3 tintedPbr = groundTex * clamp(macroTint, vec3(0.68), vec3(1.38)) * (0.72 + baseLum * 1.15);
          float detailBlend = vegMask * nearFade * (0.58 + 0.26 * ultraNear);
          diffuseColor.rgb = mix(diffuseColor.rgb, tintedPbr, detailBlend);

          // Crisp mineral micro-grain on non-vegetated soil / paths / scree
          float nonVegGrain = (0.86 + 0.28 * (pbrHeight * 0.6 + fineBlade * 0.4));
          diffuseColor.rgb *= mix(1.0, nonVegGrain, (1.0 - vegMask) * nearFade * 0.65);
        }`
            : `
        float meadowMod = 0.85 + macroTurf * 0.22 + fineBlade * 0.08;
        diffuseColor.rgb *= mix(1.0, meadowMod, nearFade * 0.35);`
        }

        // 2. Triplanar Fractured Swiss Granite & Limestone Cliffs on steep slopes (>26 deg)
        float slopeMask = smoothstep(0.90, 0.56, wn.y);
        float rockStrataVal = 0.5;
        vec3 triRockNrm = vec3(0.0, 0.0, 1.0);
        if (slopeMask > 0.01) {
          vec3 blendW = abs(wn);
          blendW = blendW * blendW * blendW;
          blendW /= max(blendW.x + blendW.y + blendW.z, 0.0001);

          vec2 rUvX = vec2(vTerrWorldPos.z * 0.11, vTerrWorldPos.y * 0.14);
          vec2 rUvZ = vec2(vTerrWorldPos.x * 0.11, vTerrWorldPos.y * 0.14);
          vec2 rUvY = vTerrWorldPos.xz * 0.12;

          vec3 rkCol =
            texture2D(uRockAlbedo, rUvX).rgb * blendW.x +
            texture2D(uRockAlbedo, rUvY).rgb * blendW.y +
            texture2D(uRockAlbedo, rUvZ).rgb * blendW.z;
          vec4 rkNrm =
            texture2D(uRockNormal, rUvX) * blendW.x +
            texture2D(uRockNormal, rUvY) * blendW.y +
            texture2D(uRockNormal, rUvZ) * blendW.z;
          triRockNrm = normalize(rkNrm.rgb * 2.0 - 1.0);
          rockStrataVal = rkNrm.a;

          // Macro geological strata variation so cliffs never repeat across 500m mountainsides
          float macroRock = 0.76 + 0.44 * terrFbm(vec2((pXZ.x + pXZ.y) * 0.018, vTerrWorldPos.y * 0.055));
          vec3 granite = rkCol * macroRock;

          // Alpine moss & grass clinging to gentler ledges below treeline
          float mossBand = smoothstep(0.56, 0.82, wn.y) * (1.0 - smoothstep(1750.0, 2250.0, absEle)) * smoothstep(0.42, 0.72, macroTurf);
          granite = mix(granite, vec3(0.20, 0.30, 0.15), mossBand * 0.42);
          // Height-blended transition between meadow/scree and exposed fractured rock
          float hSlope = clamp(slopeMask * 1.15 + (rockStrataVal - pbrHeight) * 0.22 * slopeMask, 0.0, 1.0);
          diffuseColor.rgb = mix(diffuseColor.rgb, granite, hSlope * 0.92);
        }

        // 3. Dynamic alpine snowline (settles on ledges, leaves vertical cliffs exposed rock)
        float snowNoise = (terrFbm(pXZ * 0.015) - 0.5) * 180.0;
        float snowAltMask = smoothstep(uSnowlineM - 140.0, uSnowlineM + 120.0, absEle + snowNoise);
        float snowLedge = smoothstep(0.58, 0.82, wn.y);
        float snowMask = snowAltMask * snowLedge;
        float snowSparkle = step(0.93, terrNoise(pXZ * 6.5 + vTerrWorldPos.y * 2.0)) * ultraNear;
        vec3 alpineSnow = vec3(0.92, 0.95, 0.99) * (0.93 + 0.07 * fineBlade) + vec3(0.35, 0.38, 0.42) * snowSparkle * uCloudDaylight;
        diffuseColor.rgb = mix(diffuseColor.rgb, alpineSnow, snowMask * 0.92);

        // 4. Wet ground darkening in rain
        diffuseColor.rgb *= mix(1.0, 0.70, uWetness * (1.0 - snowMask));

        // 5. Sweeping volumetric cloud shadows projected from alpine cumulus layer onto mountainsides
        if (uCloudDaylight > 0.1 && uCloudCover > 0.08 && uCloudSunDir.y > 0.08) {
          float cloudAlt = max(600.0, 2900.0 - absEle);
          vec2 projXZ = pXZ + (uCloudSunDir.xz / max(0.22, uCloudSunDir.y)) * cloudAlt;
          vec2 cUv = projXZ * 0.00042 + vec2(uCloudTime * 0.008, uCloudTime * 0.004);
          float cDens = terrFbm(cUv);
          float cThresh = 1.0 - clamp(0.18 + uCloudCover * 0.72, 0.12, 0.92);
          float cShadow = smoothstep(cThresh - 0.08, cThresh + 0.18, cDens) * smoothstep(0.08, 0.35, uCloudCover) * (1.0 - uCloudCover * 0.55);
          diffuseColor.rgb *= mix(1.0, 0.54, cShadow * uCloudDaylight);
        }`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          // Multi-biome PBR Normal Mapping (meadow grass turf + forest floor + fractured granite cliff)
          float nFade = (1.0 - smoothstep(22.0, 280.0, camDist)) * ${isNear ? '1.0' : '0.25'};
          if (nFade > 0.01) {
            vec3 detailN = mix(pbrBiomeNorm, triRockNrm, slopeMask * 0.9);
            float nStrength = mix(0.62, 1.15, slopeMask) * (1.0 - snowMask * 0.75) * nFade;
            vec3 worldPerturbed = normalize(wn + vec3(detailN.x, detailN.y * 0.35 * slopeMask, detailN.y) * nStrength);
            vec3 viewPerturbed = normalize((viewMatrix * vec4(worldPerturbed, 0.0)).xyz + vec3(0.0, 0.0, 1e-5));
            normal = normalize(mix(normal, viewPerturbed, nFade * 0.90));
          }
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float groundRough = mix(0.94, 0.78, pbrHeight) * mix(1.0, 0.92, forestFloorW);
        float rockRough = mix(0.88, 0.62, rockStrataVal);
        roughnessFactor = mix(groundRough, rockRough, slopeMask * 0.88);
        roughnessFactor = mix(roughnessFactor, 0.66 - snowSparkle * 0.42, snowMask);
        roughnessFactor = mix(roughnessFactor, 0.30, uWetness * (1.0 - snowMask) * 0.72);`,
      );
    injectAerialPerspective(shader);
  };
  material.customProgramCacheKey = () => `swiss-alpine-terrain-${isNear ? 'near' : 'far'}-opt1-pbr`;
}

/**
 * Streams real swisstopo Quantized Mesh 1.0 terrain (`ch.swisstopo.terrain.3d`)
 * draped with real `SWISSIMAGE` WMTS aerial orthophotos and enhanced with
 * triplanar granite cliffs, close-up micro-detail, and dynamic alpine snowlines.
 */
export class TerrainSystem {
  public readonly group = new THREE.Group();
  private readonly loadedTiles = new Map<string, LoadedTerrainTile>();
  private readonly pendingKeys = new Set<string>();
  private readonly failedKeys = new Set<string>();
  private readonly pbrSuite: SwissTerrainPbrSuite;
  private readonly uniforms: TerrainShaderUniforms;

  private tileUrlTemplate: string | null = null;
  private tileVersion = '1.43646.0';
  private layerInitPromise: Promise<void> | null = null;
  private lastCenterCoreKey = '';
  private lastError: string | null = null;
  private activeRouteId: string | null = null;
  private activeRouteOrigin: { east: number; north: number; elevation: number } | null = null;
  private carver: RouteCorridorCarver | null = null;
  private heightRevision = 0;
  private disposed = false;

  constructor() {
    this.group.name = 'SwisstopoTerrainGroup';
    this.pbrSuite = createSwissTerrainPbrSuite(256);
    this.uniforms = {
      uOriginElevationM: { value: 1500 },
      uSnowlineM: { value: 2650 },
      uWetness: { value: 0 },
      uCloudTime: { value: 0 },
      uCloudCover: { value: 0.25 },
      uCloudSunDir: { value: new THREE.Vector3(0.5, 0.7, -0.4).normalize() },
      uCloudDaylight: { value: 1.0 },
      uMeadowAlbedo: { value: this.pbrSuite.meadowAlbedo },
      uMeadowNormal: { value: this.pbrSuite.meadowNormal },
      uForestAlbedo: { value: this.pbrSuite.forestAlbedo },
      uForestNormal: { value: this.pbrSuite.forestNormal },
      uRockAlbedo: { value: this.pbrSuite.rockAlbedo },
      uRockNormal: { value: this.pbrSuite.rockNormal },
    };
  }

  /** Monotonic counter bumped whenever a core/near terrain height tile loads or unloads */
  public getHeightRevision(): number {
    return this.heightRevision;
  }

  /**
   * Exact O(1) barycentric height lookup on the rendered `swissALTI3D` terrain mesh
   * at local world `(worldX, worldZ)` coordinates (preferring highest-zoom `z=14` core tiles).
   * Returns `null` if no core/near terrain tile currently covers `(worldX, worldZ)`.
   */
  public sampleHeightAt(worldX: number, worldZ: number): number | null {
    // 1. Prefer ultra-high-res z=14 core corridor tiles
    for (const tile of this.loadedTiles.values()) {
      if (tile.z !== CORE_ZOOM || !tile.heightIndex) continue;
      const mx = worldX - tile.mesh.position.x;
      const mz = worldZ - tile.mesh.position.z;
      const h = tile.heightIndex.sample(mx, mz);
      if (h !== null) return h + tile.mesh.position.y;
    }
    // 2. Fall back to z=13 near tiles
    for (const tile of this.loadedTiles.values()) {
      if (tile.z !== NEAR_ZOOM || !tile.heightIndex) continue;
      const mx = worldX - tile.mesh.position.x;
      const mz = worldZ - tile.mesh.position.z;
      const h = tile.heightIndex.sample(mx, mz);
      if (h !== null) return h + tile.mesh.position.y;
    }
    return null;
  }

  /** Bind the active route so terrain vertices smoothly carve & conform to the road corridor */
  public setRoute(route: RoutePackage | null): void {
    this.activeRouteId = route?.id ?? null;
    this.activeRouteOrigin = route ? { ...route.originLV95 } : null;
    this.carver = route ? new RouteCorridorCarver(route) : null;
  }

  public getStatus(): TerrainStatus {
    let nearLoaded = 0;
    let farLoaded = 0;
    for (const tile of this.loadedTiles.values()) {
      if (tile.z >= NEAR_ZOOM) nearLoaded++;
      else farLoaded++;
    }
    return {
      nearLoaded,
      farLoaded,
      pending: this.pendingKeys.size,
      error: this.lastError,
    };
  }

  public updateAtmosphere(
    originElevationM: number,
    freezingLevelM: number,
    wetness: number,
    cloudTime = 0,
    cloudCover = 0.25,
    sunDir?: THREE.Vector3,
    daylight = 1.0,
  ): void {
    this.uniforms.uOriginElevationM.value = originElevationM;
    this.uniforms.uSnowlineM.value = freezingLevelM + 120;
    this.uniforms.uWetness.value = Math.max(0, Math.min(1, wetness));
    this.uniforms.uCloudTime.value = cloudTime;
    this.uniforms.uCloudCover.value = cloudCover;
    if (sunDir) this.uniforms.uCloudSunDir.value.copy(sunDir);
    this.uniforms.uCloudDaylight.value = daylight;
  }

  public shiftOrigin(delta: { x: number; y: number; z: number }): void {
    for (const tile of this.loadedTiles.values()) {
      tile.mesh.position.x += delta.x;
      tile.mesh.position.y += delta.y;
      tile.mesh.position.z += delta.z;
    }
  }

  public update(lat: number, lon: number, origin: FloatingOrigin): void {
    if (this.disposed) return;

    this.uniforms.uOriginElevationM.value = origin.getOrigin().elevation;

    const coreCenter = lonLatToGeodeticTile(lon, lat, CORE_ZOOM);
    const centerKey = `${coreCenter.z}/${coreCenter.x}/${coreCenter.y}`;
    if (centerKey === this.lastCenterCoreKey) return;
    this.lastCenterCoreKey = centerKey;

    if (this.activeRouteId) {
      // C# .NET 9 backend handles layer.json & terrain carving directly — stream immediately!
      this.syncTileRings(lat, lon, origin);
      return;
    }

    void this.ensureLayerInitialized().then(() => {
      if (this.disposed || !this.tileUrlTemplate) return;
      this.syncTileRings(lat, lon, origin);
    });
  }

  public clear(): void {
    for (const tile of this.loadedTiles.values()) {
      this.disposeTile(tile);
    }
    this.loadedTiles.clear();
    this.pendingKeys.clear();
    this.failedKeys.clear();
    this.lastCenterCoreKey = '';
    this.heightRevision++;
  }

  public dispose(): void {
    this.disposed = true;
    this.clear();
    this.pbrSuite.dispose();
  }

  private async ensureLayerInitialized(): Promise<void> {
    if (this.tileUrlTemplate) return;
    if (this.layerInitPromise) return this.layerInitPromise;

    this.layerInitPromise = (async () => {
      try {
        const base = SWISSTOPO_ENDPOINTS.terrainQuantizedMesh;
        const res = await fetch(`${base}layer.json`);
        if (!res.ok) throw new Error(`layer.json HTTP ${res.status}`);
        const meta = (await res.json()) as TerrainLayerJson;
        const tpl = meta.tiles?.[0] ?? '{z}/{x}/{y}.terrain';
        if (meta.version) {
          this.tileVersion = meta.version;
        }
        // IMPORTANT: Do NOT pass `{z}/{x}/{y}` through `new URL()`, which percent-encodes braces to %7Bz%7D!
        const cleanBase = base.endsWith('/') ? base : `${base}/`;
        const cleanTpl = tpl.replace(/^\/+/, '');
        this.tileUrlTemplate = tpl.startsWith('http') ? tpl : `${cleanBase}${cleanTpl}`;
        this.lastError = null;
      } catch (err) {
        this.lastError =
          err instanceof Error ? err.message : 'Failed to load swisstopo layer.json';
      }
    })();

    return this.layerInitPromise;
  }

  private syncTileRings(lat: number, lon: number, origin: FloatingOrigin): void {
    const desiredKeys = new Set<string>();
    const coreCenter = lonLatToGeodeticTile(lon, lat, CORE_ZOOM);
    const nearCenter = lonLatToGeodeticTile(lon, lat, NEAR_ZOOM);
    const farCenter = lonLatToGeodeticTile(lon, lat, FAR_ZOOM);

    // Compute geographic bounds covered by the finer rings so coarse tiles NEVER overlap underneath & poke through!
    const coreMinX = coreCenter.x - CORE_RADIUS;
    const coreMaxX = coreCenter.x + CORE_RADIUS;
    const coreMinY = coreCenter.y - CORE_RADIUS;
    const coreMaxY = coreCenter.y + CORE_RADIUS;

    const nearMinX = nearCenter.x - NEAR_RADIUS;
    const nearMaxX = nearCenter.x + NEAR_RADIUS;
    const nearMinY = nearCenter.y - NEAR_RADIUS;
    const nearMaxY = nearCenter.y + NEAR_RADIUS;

    // 1. Ultra-sharp z=14 core right around the rider (3x3)
    for (let dx = -CORE_RADIUS; dx <= CORE_RADIUS; dx++) {
      for (let dy = -CORE_RADIUS; dy <= CORE_RADIUS; dy++) {
        const x = coreCenter.x + dx;
        const y = coreCenter.y + dy;
        const key = `${CORE_ZOOM}/${x}/${y}`;
        desiredKeys.add(key);
        if (!this.loadedTiles.has(key) && !this.pendingKeys.has(key) && !this.failedKeys.has(key)) {
          void this.loadTerrainTile(CORE_ZOOM, x, y, origin, 'core');
        }
      }
    }

    // 2. Mid-field z=13 ring (~9x12 km) — skip tiles completely covered by z=14 core
    for (let dx = -NEAR_RADIUS; dx <= NEAR_RADIUS; dx++) {
      for (let dy = -NEAR_RADIUS; dy <= NEAR_RADIUS; dy++) {
        const x = nearCenter.x + dx;
        const y = nearCenter.y + dy;
        // A z=13 tile (x,y) maps to z=14 children [2x..2x+1, 2y..2y+1]
        const fullyCoveredByCore =
          x * 2 >= coreMinX &&
          x * 2 + 1 <= coreMaxX &&
          y * 2 >= coreMinY &&
          y * 2 + 1 <= coreMaxY;
        if (fullyCoveredByCore) continue;

        const key = `${NEAR_ZOOM}/${x}/${y}`;
        desiredKeys.add(key);
        if (!this.loadedTiles.has(key) && !this.pendingKeys.has(key) && !this.failedKeys.has(key)) {
          void this.loadTerrainTile(NEAR_ZOOM, x, y, origin, 'near');
        }
      }
    }

    // 3. Far alpine horizon z=11 ring (~50 km panorama) — skip tiles covered by z=13 near ring!
    for (let dx = -FAR_RADIUS; dx <= FAR_RADIUS; dx++) {
      for (let dy = -FAR_RADIUS; dy <= FAR_RADIUS; dy++) {
        const x = farCenter.x + dx;
        const y = farCenter.y + dy;
        // A z=11 tile (x,y) overlaps z=13 range [4x..4x+3, 4y..4y+3]; skip center tile that sits right on rider!
        const overlapsRiderCenter =
          nearCenter.x >= x * 4 &&
          nearCenter.x <= x * 4 + 3 &&
          nearCenter.y >= y * 4 &&
          nearCenter.y <= y * 4 + 3;
        const fullyCoveredByNear =
          x * 4 >= nearMinX &&
          x * 4 + 3 <= nearMaxX &&
          y * 4 >= nearMinY &&
          y * 4 + 3 <= nearMaxY;
        if (overlapsRiderCenter || fullyCoveredByNear) continue;

        const key = `${FAR_ZOOM}/${x}/${y}`;
        desiredKeys.add(key);
        if (!this.loadedTiles.has(key) && !this.pendingKeys.has(key) && !this.failedKeys.has(key)) {
          void this.loadTerrainTile(FAR_ZOOM, x, y, origin, 'far');
        }
      }
    }

    for (const [key, tile] of this.loadedTiles.entries()) {
      if (!desiredKeys.has(key)) {
        this.disposeTile(tile);
        this.loadedTiles.delete(key);
      }
    }
  }

  private async loadTerrainTile(
    z: number,
    x: number,
    y: number,
    origin: FloatingOrigin,
    tier: 'core' | 'near' | 'far',
  ): Promise<void> {
    const key = `${z}/${x}/${y}`;
    this.pendingKeys.add(key);
    const isNear = tier !== 'far';

    try {
      // Phase B2: Prefer pre-decoded, 3-pass carved ARM1 binary terrain meshes computed on the C# .NET 9 backend!
      if (this.activeRouteId && this.activeRouteOrigin) {
        const loadedFromCSharp = await this.tryLoadCarvedBinaryTile(
          key,
          z,
          x,
          y,
          tier,
          isNear,
          origin,
        );
        if (loadedFromCSharp) return;
      }

      if (!this.tileUrlTemplate) return;
      const url = this.tileUrlTemplate
        .replaceAll('{z}', String(z))
        .replaceAll('{x}', String(x))
        .replaceAll('{y}', String(y))
        .replaceAll('{version}', this.tileVersion);

      const res = await fetch(url, {
        headers: {
          Accept: 'application/vnd.quantized-mesh,application/octet-stream;q=0.9,*/*;q=0.01',
        },
      });
      if (!res.ok) {
        this.failedKeys.add(key);
        return;
      }

      const buf = await res.arrayBuffer();
      if (this.disposed) return;

      const decoded = parseQuantizedMesh(buf);
      const bounds = geodeticTileBounds(x, y, z);

      const imgZoom =
        tier === 'core'
          ? SWISSIMAGE_CORE_Z
          : tier === 'near'
            ? SWISSIMAGE_NEAR_Z
            : SWISSIMAGE_FAR_Z;
      const topLeftM = lonLatToMercatorTileFrac(bounds.westDeg, bounds.northDeg, imgZoom);
      const botRightM = lonLatToMercatorTileFrac(bounds.eastDeg, bounds.southDeg, imgZoom);

      const minTx = Math.floor(topLeftM.tx);
      const maxTx = Math.floor(botRightM.tx);
      const minTy = Math.floor(topLeftM.ty);
      const maxTy = Math.floor(botRightM.ty);
      const spanTx = maxTx - minTx + 1;
      const spanTy = maxTy - minTy + 1;

      // Overlapping coarse tiles are skipped in syncTileRings, so near needs only a tiny -0.2m anti-seam bias
      // (eliminating the 1.4m gap that previously made distant houses appear to float!)
      const verticalBias = tier === 'core' ? 0.0 : tier === 'near' ? -0.2 : -6.0;
      const localScratch = { x: 0, y: 0, z: 0 };

      const easts = new Array<number>(decoded.vertexCount);
      const norths = new Array<number>(decoded.vertexCount);
      const elevations = new Array<number>(decoded.vertexCount);
      const uvList = new Array<number>(decoded.vertexCount * 2);

      for (let i = 0; i < decoded.vertexCount; i++) {
        const u = decoded.uNorm[i]!;
        const v = decoded.vNorm[i]!;
        const lonDeg = bounds.westDeg + u * (bounds.eastDeg - bounds.westDeg);
        const latDeg = bounds.southDeg + v * (bounds.northDeg - bounds.southDeg);
        const rawOrthoH = decoded.heights[i]! + CESIUM_TO_ORTHO_OFFSET_M;

        const lv = wgs84ToLV95({ lat: latDeg, lon: lonDeg, elevation: rawOrthoH });
        easts[i] = lv.east;
        norths[i] = lv.north;
        elevations[i] = rawOrthoH;

        const m = lonLatToMercatorTileFrac(lonDeg, latDeg, imgZoom);
        uvList[i * 2] = (m.tx - minTx) / spanTx;
        uvList[i * 2 + 1] = 1 - (m.ty - minTy) / spanTy;
      }

      let finalIndices: number[] | Uint16Array | Uint32Array = decoded.indices;
      if (isNear && this.carver) {
        // Adaptively refine & carve triangles crossing the road corridor so terrain NEVER bridges over the road!
        const subdivPasses = tier === 'core' ? 3 : 2;
        const refined = this.carver.refineAndCarveMesh(
          easts,
          norths,
          elevations,
          uvList,
          Array.from(decoded.indices),
          subdivPasses,
        );
        finalIndices = refined.indices;
      }

      const finalVertCount = easts.length;
      const positions = new Float32Array(finalVertCount * 3);
      const uvs = new Float32Array(uvList);

      for (let i = 0; i < finalVertCount; i++) {
        origin.lv95ToLocal(
          { east: easts[i]!, north: norths[i]!, elevation: elevations[i]! + verticalBias },
          localScratch,
        );
        positions[i * 3] = localScratch.x;
        positions[i * 3 + 1] = localScratch.y;
        positions[i * 3 + 2] = localScratch.z;
      }

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      if (Array.isArray(finalIndices)) {
        geometry.setIndex(finalIndices);
      } else {
        geometry.setIndex(new THREE.BufferAttribute(finalIndices, 1));
      }
      geometry.computeVertexNormals();
      geometry.computeBoundingSphere();

      const material = new THREE.MeshStandardMaterial({
        color: new THREE.Color(0x61735a),
        roughness: 0.94,
        metalness: 0.0,
        polygonOffset: true,
        polygonOffsetFactor: tier === 'core' ? 2 : tier === 'near' ? 3 : 5,
        polygonOffsetUnits: tier === 'core' ? 3 : tier === 'near' ? 4 : 6,
      });
      applyAlpineTerrainShader(material, this.uniforms, isNear);

      const mesh = new THREE.Mesh(geometry, material);
      mesh.receiveShadow = isNear;
      mesh.castShadow = isNear;
      mesh.frustumCulled = true;
      mesh.name = `terrain_${key}`;

      this.group.add(mesh);

      const tileRecord: LoadedTerrainTile = {
        key,
        z,
        x,
        y,
        mesh,
        texture: null,
        heightIndex: isNear ? new TileHeightIndex(positions, finalIndices, tier === 'core' ? 32 : 24) : null,
      };
      this.loadedTiles.set(key, tileRecord);
      if (isNear) {
        this.heightRevision++;
      }

      void this.attachSwissImageTexture(tileRecord, bounds, imgZoom, minTx, maxTx, minTy, maxTy);
    } catch {
      this.failedKeys.add(key);
    } finally {
      this.pendingKeys.delete(key);
    }
  }

  /**
   * Streams a pre-decoded, 3-pass carved `ARM1` binary terrain mesh directly from the C# .NET 9 backend
   * and uploads Float32Array/Uint32Array views straight into Three.js BufferGeometry with zero JS CPU math.
   */
  private async tryLoadCarvedBinaryTile(
    key: string,
    z: number,
    x: number,
    y: number,
    tier: 'core' | 'near' | 'far',
    isNear: boolean,
    origin: FloatingOrigin,
  ): Promise<boolean> {
    if (!this.activeRouteId || !this.activeRouteOrigin) return false;
    try {
      const url = `/api/routes/${encodeURIComponent(this.activeRouteId)}/terrain/${z}/${x}/${y}.mesh?tier=${tier}`;
      const res = await fetch(url);
      if (!res.ok) return false;

      const buf = await res.arrayBuffer();
      if (this.disposed || buf.byteLength < 32) return false;

      const dv = new DataView(buf);
      const magic = dv.getUint32(0, true);
      if (magic !== 0x41524d31) return false; // "ARM1"

      const vertCount = dv.getUint32(4, true);
      const indexCount = dv.getUint32(8, true);
      const imgZoom = dv.getInt32(12, true);
      const minTx = dv.getInt32(16, true);
      const maxTx = dv.getInt32(20, true);
      const minTy = dv.getInt32(24, true);
      const maxTy = dv.getInt32(28, true);

      let byteOff = 32;
      const positions = new Float32Array(buf, byteOff, vertCount * 3);
      byteOff += vertCount * 3 * 4;
      const normals = new Float32Array(buf, byteOff, vertCount * 3);
      byteOff += vertCount * 3 * 4;
      const uvs = new Float32Array(buf, byteOff, vertCount * 2);
      byteOff += vertCount * 2 * 4;
      const indices = new Uint32Array(buf, byteOff, indexCount);

      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geometry.setIndex(new THREE.BufferAttribute(indices, 1));
      geometry.computeBoundingSphere();

      const material = new THREE.MeshStandardMaterial({
        color: new THREE.Color(0x61735a),
        roughness: 0.94,
        metalness: 0.0,
        polygonOffset: true,
        polygonOffsetFactor: tier === 'core' ? 2 : tier === 'near' ? 3 : 5,
        polygonOffsetUnits: tier === 'core' ? 3 : tier === 'near' ? 4 : 6,
      });
      applyAlpineTerrainShader(material, this.uniforms, isNear);

      const mesh = new THREE.Mesh(geometry, material);
      mesh.receiveShadow = isNear;
      mesh.castShadow = isNear;
      mesh.frustumCulled = true;
      mesh.name = `terrain_cs_${key}`;

      // Align route-origin vertices seamlessly if FloatingOrigin has recentered > 4km from route start
      const curOrig = origin.getOrigin();
      mesh.position.set(
        this.activeRouteOrigin.east - curOrig.east,
        this.activeRouteOrigin.elevation - curOrig.elevation,
        -(this.activeRouteOrigin.north - curOrig.north),
      );

      this.group.add(mesh);

      const bounds = geodeticTileBounds(x, y, z);
      const tileRecord: LoadedTerrainTile = {
        key,
        z,
        x,
        y,
        mesh,
        texture: null,
        heightIndex: isNear ? new TileHeightIndex(positions, indices, tier === 'core' ? 32 : 24) : null,
      };
      this.loadedTiles.set(key, tileRecord);
      if (isNear) {
        this.heightRevision++;
      }

      void this.attachSwissImageTexture(tileRecord, bounds, imgZoom, minTx, maxTx, minTy, maxTy);
      return true;
    } catch {
      return false;
    }
  }

  private async attachSwissImageTexture(
    tile: LoadedTerrainTile,
    _bounds: GeodeticTileBounds,
    imgZoom: number,
    minTx: number,
    maxTx: number,
    minTy: number,
    maxTy: number,
  ): Promise<void> {
    // Exact tile span matching vertex UV spanTx/spanTy (fixes flat grey/beige edge clamping!)
    const cols = maxTx - minTx + 1;
    const rows = maxTy - minTy + 1;
    const maxDim = Math.max(cols, rows);
    const tilePx = maxDim > 8 ? 64 : maxDim > 4 ? 128 : 256;

    const canvas = document.createElement('canvas');
    canvas.width = cols * tilePx;
    canvas.height = rows * tilePx;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#53644d';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const loads: Array<Promise<void>> = [];
    for (let gx = 0; gx < cols; gx++) {
      for (let gy = 0; gy < rows; gy++) {
        const tx = minTx + gx;
        const ty = minTy + gy;
        const imgUrl = SWISSTOPO_ENDPOINTS.swissImageWmts3857
          .replace('{z}', String(imgZoom))
          .replace('{x}', String(tx))
          .replace('{y}', String(ty));

        loads.push(
          loadCorsImage(imgUrl)
            .then((img) => {
              if (!this.disposed && this.loadedTiles.has(tile.key)) {
                ctx.drawImage(img, gx * tilePx, gy * tilePx, tilePx, tilePx);
              }
            })
            .catch(() => {}),
        );
      }
    }

    await Promise.all(loads);
    if (this.disposed || !this.loadedTiles.has(tile.key)) return;

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;

    const mat = tile.mesh.material as THREE.MeshStandardMaterial;
    mat.color.setHex(0xffffff);
    mat.map = tex;
    mat.needsUpdate = true;
    tile.texture = tex;
  }

  private disposeTile(tile: LoadedTerrainTile): void {
    this.group.remove(tile.mesh);
    tile.mesh.geometry.dispose();
    if (tile.texture) tile.texture.dispose();
    (tile.mesh.material as THREE.Material).dispose();
  }
}

function loadCorsImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load image ${url}`));
    img.src = url;
  });
}
