import * as THREE from 'three';
import {
  MeshBasicNodeMaterial,
  PMREMGenerator,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  abs,
  clamp,
  dot,
  float,
  floor,
  Fn,
  fract,
  length,
  max,
  mix,
  normalize,
  positionLocal,
  select,
  smoothstep,
  uniform,
  uv,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import type { StructureType, WeatherState } from '@swiss-cycling/shared';
import {
  computeAerialPerspectiveParams,
  SHARED_AERIAL_UNIFORMS,
} from './aerialPerspective.js';

const PRECIP_COUNT = 2200;

export interface CloudShadowUniforms {
  uCloudTime: { value: number };
  uCloudCover: { value: number };
  uCloudSunDir: { value: THREE.Vector3 };
  uCloudDaylight: { value: number };
}

/** TSL 2D hash & 4-octave rotated FBM for volumetric-style alpine cumulus clouds */
const skyHash21 = Fn(([pIn]: [ReturnType<typeof vec2>]) => {
  const p = fract(pIn.mul(vec2(123.34, 456.21))).toVar();
  p.addAssign(dot(p, p.add(45.32)));
  return fract(p.x.mul(p.y));
});

const skyNoise = Fn(([p]: [ReturnType<typeof vec2>]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  const a = skyHash21(i);
  const b = skyHash21(i.add(vec2(1.0, 0.0)));
  const c = skyHash21(i.add(vec2(0.0, 1.0)));
  const d = skyHash21(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

const skyFbm = Fn(([pIn]: [ReturnType<typeof vec2>]) => {
  const p0 = pIn;
  const v0 = skyNoise(p0).mul(0.52);
  const p1 = vec2(p0.x.mul(0.8).add(p0.y.mul(0.6)), p0.x.mul(-0.6).add(p0.y.mul(0.8))).mul(2.04).add(vec2(17.1, 31.7));
  const v1 = skyNoise(p1).mul(0.26);
  const p2 = vec2(p1.x.mul(0.8).add(p1.y.mul(0.6)), p1.x.mul(-0.6).add(p1.y.mul(0.8))).mul(2.04).add(vec2(17.1, 31.7));
  const v2 = skyNoise(p2).mul(0.13);
  const p3 = vec2(p2.x.mul(0.8).add(p2.y.mul(0.6)), p2.x.mul(-0.6).add(p2.y.mul(0.8))).mul(2.04).add(vec2(17.1, 31.7));
  const v3 = skyNoise(p3).mul(0.065);
  return v0.add(v1).add(v2).add(v3);
});

function createTslSkyMaterial(uniforms: {
  uTopColor: ReturnType<typeof uniform<THREE.Color>>;
  uHorizonColor: ReturnType<typeof uniform<THREE.Color>>;
  uGroundColor: ReturnType<typeof uniform<THREE.Color>>;
  uSunDir: ReturnType<typeof uniform<THREE.Vector3>>;
  uSunColor: ReturnType<typeof uniform<THREE.Color>>;
  uCloudCover: ReturnType<typeof uniform<number>>;
  uTime: ReturnType<typeof uniform<number>>;
  uDaylight: ReturnType<typeof uniform<number>>;
}): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });

  const skyColorFn = Fn(() => {
    const dir = normalize(positionLocal);
    const sunDir = normalize(uniforms.uSunDir);
    const h = dir.y;

    // Upper sky Rayleigh gradient (NaN-safe explicit products)
    const invH = float(1.0).sub(clamp(h, 0.0, 1.0));
    const horizonCurve = invH.mul(invH).mul(invH);
    const zenithBoost = smoothstep(0.35, 0.95, h);
    const upperCol = mix(uniforms.uTopColor, uniforms.uHorizonColor, horizonCurve).mul(
      mix(float(1.0), float(0.86), zenithBoost.mul(uniforms.uDaylight)),
    );

    // Below-horizon ground reflection gradient
    const gT = clamp(h.negate().mul(3.5), 0.0, 1.0);
    const lowerCol = mix(uniforms.uHorizonColor, uniforms.uGroundColor, gT);
    const col = select(h.greaterThanEqual(0.0), upperCol, lowerCol).toVar();

    // Sun Mie scattering halo & crisp solar disk (explicit powers, 0 NaNs!)
    const sunDot = max(dot(dir, sunDir), float(0.0));
    const s2 = sunDot.mul(sunDot);
    const s4 = s2.mul(s2);
    const s8 = s4.mul(s4);
    const s16 = s8.mul(s8);
    const s48 = s16.mul(s16).mul(s16);

    const mieWide = s4.mul(sunDot).mul(0.24).mul(float(1.0).sub(uniforms.uCloudCover.mul(0.65)));
    const mieTight = s48.mul(0.48).mul(float(1.0).sub(uniforms.uCloudCover.mul(0.8)));
    const sunDisk = smoothstep(0.99935, 0.99975, sunDot)
      .mul(3.5)
      .mul(float(1.0).sub(uniforms.uCloudCover.mul(0.92)));
    col.addAssign(uniforms.uSunColor.mul(mieWide.add(mieTight).add(sunDisk)));

    // Multi-layered volumetric-style alpine cumulus clouds
    const aboveHorizon = smoothstep(0.015, 0.14, h);
    const cloudUv = dir.xz.div(max(h, float(0.0)).add(0.16)).mul(0.95);
    const drift = vec2(uniforms.uTime.mul(0.008), uniforms.uTime.mul(0.004));
    const baseCloud = skyFbm(cloudUv.add(drift));
    const detailCloud = skyFbm(cloudUv.mul(2.6).sub(drift.mul(1.4)));
    const density = baseCloud.mul(0.72).add(detailCloud.mul(0.28));

    const coverage = clamp(float(0.18).add(uniforms.uCloudCover.mul(0.72)), 0.12, 0.92);
    const threshold = float(1.0).sub(coverage);
    const cloudMask = smoothstep(threshold.sub(0.12), threshold.add(0.22), density).mul(aboveHorizon);

    // Directional cloud self-shadowing toward sun
    const sunStep = sunDir.xz.mul(0.12).div(max(h, float(0.0)).add(0.25));
    const litSample = skyFbm(cloudUv.add(drift).add(sunStep));
    const selfShadow = clamp(float(1.0).sub(litSample.sub(baseCloud).mul(3.2)), 0.25, 1.0);

    const cloudBright = mix(
      vec3(0.16, 0.2, 0.28),
      vec3(1.0, 0.99, 0.97).mul(mix(vec3(1.0, 1.0, 1.0), uniforms.uSunColor, 0.45)),
      uniforms.uDaylight,
    );
    const cloudShadow = mix(
      vec3(0.05, 0.07, 0.12),
      mix(uniforms.uHorizonColor.mul(0.62), vec3(0.45, 0.5, 0.58), uniforms.uCloudCover),
      uniforms.uDaylight,
    );
    const silverLining = s8
      .mul(float(1.0).sub(cloudMask.mul(0.5)))
      .mul(0.55)
      .mul(uniforms.uDaylight);

    const cloudCol = mix(cloudShadow, cloudBright, selfShadow).add(uniforms.uSunColor.mul(silverLining));
    col.assign(mix(col, cloudCol, cloudMask.mul(float(0.78).add(uniforms.uCloudCover.mul(0.2)))));

    // Crisp alpine night stars when sun is below horizon
    const nightWeight = clamp(float(1.0).sub(uniforms.uDaylight.mul(4.0)), 0.0, 1.0)
      .mul(float(1.0).sub(uniforms.uCloudCover))
      .mul(smoothstep(0.06, 0.18, h));
    const starGrid = floor(dir.xz.div(max(h, float(0.0)).add(0.25)).mul(180.0));
    const starVal = skyHash21(starGrid);
    const starMask = smoothstep(0.9965, 0.9999, starVal).mul(nightWeight);
    col.addAssign(vec3(0.85, 0.92, 1.0).mul(starMask));

    return vec4(col, float(1.0));
  });

  mat.colorNode = skyColorFn().rgb;
  return mat;
}

/**
 * Native WebGPU / TSL Alpine Sky Dome, Volumetric Cumulus Clouds, Dynamic PMREM IBL,
 * Dual-Cascade Texel-Snapped Sun Shadows, Global Rayleigh/Mie Aerial Fog, and
 * Instanced Weather Precipitation (cross-platform WebGPU + WebGL2).
 */
export class SkyAtmosphere {
  public readonly sunLight: THREE.DirectionalLight;
  public readonly valleySunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly headlight: THREE.SpotLight;
  public readonly skyMesh: THREE.Mesh;
  public readonly precipMesh: THREE.InstancedMesh;

  private readonly scene: THREE.Scene;
  private readonly skyMaterial: MeshBasicNodeMaterial;
  private readonly envScene: THREE.Scene;
  private readonly pmremGenerator: PMREMGenerator;
  private envRenderTarget: THREE.RenderTarget | null = null;
  private lastEnvKey = '';

  private readonly skyUniforms = {
    uTopColor: uniform(new THREE.Color(0x164e9c)),
    uHorizonColor: uniform(new THREE.Color(0xb8d8f0)),
    uGroundColor: uniform(new THREE.Color(0x3f4c45)),
    uSunDir: uniform(new THREE.Vector3(0.5, 0.7, -0.4).normalize()),
    uSunColor: uniform(new THREE.Color(0xfff4d6)),
    uCloudCover: uniform(0.25),
    uTime: uniform(0.0),
    uDaylight: uniform(1.0),
  };

  private readonly precipPositions: Float32Array;
  private readonly precipMaterial: MeshBasicNodeMaterial;
  private readonly precipOpacityU = uniform(0.0);
  private readonly precipIsSnowU = uniform(0.0);
  private readonly precipDummy = new THREE.Object3D();

  private readonly sunDir = new THREE.Vector3(0.5, 0.7, -0.4).normalize();
  public readonly cloudShadowUniforms: CloudShadowUniforms = {
    uCloudTime: { value: 0 },
    uCloudCover: { value: 0.25 },
    uCloudSunDir: { value: new THREE.Vector3(0.5, 0.7, -0.4).normalize() },
    uCloudDaylight: { value: 1.0 },
  };

  private shadowFrustumHalf = 72;
  private shadowMapSize = 4096;
  private valleyShadowFrustumHalf = 780;
  private valleyShadowMapSize = 2048;
  private useValleyCascade = true;

  // Zero-alloc per-frame scratch objects
  private readonly shadowRight = new THREE.Vector3();
  private readonly shadowUp = new THREE.Vector3();
  private readonly shadowSnappedCenter = new THREE.Vector3();
  private readonly valleySnappedCenter = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly dayTopCol = new THREE.Color();
  private readonly nightTopCol = new THREE.Color(0x040812);
  private readonly overcastTopCol = new THREE.Color(0x55606b);
  private readonly topColorScratch = new THREE.Color();
  private readonly dayHorizonCol = new THREE.Color();
  private readonly nightHorizonCol = new THREE.Color(0x0b1322);
  private readonly overcastHorizonCol = new THREE.Color(0x838e99);
  private readonly goldenHorizonCol = new THREE.Color(0xf69a55);
  private readonly horizonColorScratch = new THREE.Color();
  private readonly sunBaseCol = new THREE.Color(0xfff5e2);
  private readonly sunGoldenCol = new THREE.Color(0xff893b);
  private readonly sunColorScratch = new THREE.Color();
  private readonly headlightOffset = new THREE.Vector3(0, 0.15, 0);

  constructor(scene: THREE.Scene, renderer: WebGPURenderer) {
    this.scene = scene;

    // 1. Main TSL Sky Dome (shares uniforms directly with envScene for zero redundant sync!)
    const skyGeom = new THREE.SphereGeometry(62_000, 36, 20);
    this.skyMaterial = createTslSkyMaterial(this.skyUniforms);
    this.skyMesh = new THREE.Mesh(skyGeom, this.skyMaterial);
    this.skyMesh.frustumCulled = false;
    scene.add(this.skyMesh);

    // 2. Mini offscreen sky scene for fast WebGPU PMREM IBL reflections
    this.pmremGenerator = new PMREMGenerator(renderer);
    this.envScene = new THREE.Scene();
    const envSphere = new THREE.Mesh(new THREE.SphereGeometry(50, 18, 10), this.skyMaterial);
    this.envScene.add(envSphere);

    // 3. Dual-Cascade Texel-Snapped Sun Lighting
    this.sunLight = new THREE.DirectionalLight(0xfff5e4, 2.4);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(this.shadowMapSize, this.shadowMapSize);
    this.sunLight.shadow.camera.near = 1;
    this.sunLight.shadow.camera.far = 420;
    const d = this.shadowFrustumHalf;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.00025;
    this.sunLight.shadow.normalBias = 0.04;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    this.valleySunLight = new THREE.DirectionalLight(0xfff1dc, 0.85);
    this.valleySunLight.castShadow = true;
    this.valleySunLight.shadow.mapSize.set(this.valleyShadowMapSize, this.valleyShadowMapSize);
    this.valleySunLight.shadow.camera.near = 10;
    this.valleySunLight.shadow.camera.far = 2600;
    const vd = this.valleyShadowFrustumHalf;
    this.valleySunLight.shadow.camera.left = -vd;
    this.valleySunLight.shadow.camera.right = vd;
    this.valleySunLight.shadow.camera.top = vd;
    this.valleySunLight.shadow.camera.bottom = -vd;
    this.valleySunLight.shadow.bias = -0.0008;
    this.valleySunLight.shadow.normalBias = 0.45;
    scene.add(this.valleySunLight);
    scene.add(this.valleySunLight.target);

    this.hemiLight = new THREE.HemisphereLight(0xb2d4f4, 0x3f4f38, 0.85);
    scene.add(this.hemiLight);

    // 4. Bike Headlight for tunnels & alpine night rides
    this.headlight = new THREE.SpotLight(0xfff6e5, 0, 85, Math.PI / 4.2, 0.45, 1.3);
    scene.add(this.headlight);
    scene.add(this.headlight.target);

    // 5. Cross-platform WebGPU Instanced Rain Streaks & Snowflakes (never limited to 1px WebGPU points!)
    this.precipPositions = new Float32Array(PRECIP_COUNT * 3);
    for (let i = 0; i < PRECIP_COUNT; i++) {
      this.precipPositions[i * 3] = (Math.random() - 0.5) * 52;
      this.precipPositions[i * 3 + 1] = Math.random() * 24;
      this.precipPositions[i * 3 + 2] = (Math.random() - 0.5) * 52;
    }

    const precipGeom = new THREE.PlaneGeometry(1, 1);
    this.precipMaterial = new MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });

    const pUv = uv().sub(vec2(0.5, 0.5));
    const snowMask = float(1.0).sub(smoothstep(0.08, 0.5, length(pUv)));
    const rainMask = float(1.0)
      .sub(smoothstep(0.03, 0.22, abs(pUv.x)))
      .mul(float(1.0).sub(smoothstep(0.08, 0.5, abs(pUv.y))));
    const shapeAlpha = mix(rainMask.mul(0.72), snowMask, this.precipIsSnowU).mul(this.precipOpacityU);
    this.precipMaterial.colorNode = mix(vec3(0.82, 0.90, 0.98), vec3(0.96, 0.98, 1.0), this.precipIsSnowU);
    this.precipMaterial.opacityNode = shapeAlpha;

    this.precipMesh = new THREE.InstancedMesh(precipGeom, this.precipMaterial, PRECIP_COUNT);
    this.precipMesh.frustumCulled = false;
    this.precipMesh.visible = false;
    scene.add(this.precipMesh);
  }

  public getSunDirection(): THREE.Vector3 {
    return this.sunDir;
  }

  public setShadowQuality(
    mapSize: number,
    frustumHalf: number,
    valleyMapSize = 2048,
    valleyFrustumHalf = 780,
  ): void {
    this.shadowMapSize = mapSize;
    this.shadowFrustumHalf = frustumHalf;
    this.sunLight.shadow.camera.left = -frustumHalf;
    this.sunLight.shadow.camera.right = frustumHalf;
    this.sunLight.shadow.camera.top = frustumHalf;
    this.sunLight.shadow.camera.bottom = -frustumHalf;
    this.sunLight.shadow.camera.far = Math.max(380, frustumHalf * 4.5);
    this.sunLight.shadow.camera.updateProjectionMatrix();

    if (this.sunLight.shadow.mapSize.x !== mapSize) {
      this.sunLight.shadow.mapSize.set(mapSize, mapSize);
      if (this.sunLight.shadow.map) {
        this.sunLight.shadow.map.dispose();
        this.sunLight.shadow.map = null;
      }
    }

    this.useValleyCascade = valleyMapSize > 0 && valleyFrustumHalf > 0;
    this.valleySunLight.castShadow = this.useValleyCascade;
    this.valleySunLight.visible = this.useValleyCascade;
    if (this.useValleyCascade) {
      this.valleyShadowMapSize = valleyMapSize;
      this.valleyShadowFrustumHalf = valleyFrustumHalf;
      this.valleySunLight.shadow.camera.left = -valleyFrustumHalf;
      this.valleySunLight.shadow.camera.right = valleyFrustumHalf;
      this.valleySunLight.shadow.camera.top = valleyFrustumHalf;
      this.valleySunLight.shadow.camera.bottom = -valleyFrustumHalf;
      this.valleySunLight.shadow.camera.far = Math.max(2200, valleyFrustumHalf * 3.4);
      this.valleySunLight.shadow.camera.updateProjectionMatrix();
      if (this.valleySunLight.shadow.mapSize.x !== valleyMapSize) {
        this.valleySunLight.shadow.mapSize.set(valleyMapSize, valleyMapSize);
        if (this.valleySunLight.shadow.map) {
          this.valleySunLight.shadow.map.dispose();
          this.valleySunLight.shadow.map = null;
        }
      }
    }
  }

  public update(
    dtSec: number,
    elapsedSec: number,
    riderLocalPos: THREE.Vector3,
    riderForward: THREE.Vector3,
    elevationM: number,
    structure: StructureType,
    weather: WeatherState,
    originElevationM?: number,
  ): void {
    this.skyMesh.position.copy(riderLocalPos);

    // Solar arc for Swiss latitude (~46.6 deg N)
    const sunAngle = ((weather.timeOfDayHours - 6.0) / 14.0) * Math.PI;
    const elevRad = Math.sin(sunAngle) * 1.02;
    const azimRad = Math.PI * 0.62 + (weather.timeOfDayHours - 6.0) * 0.16;

    this.sunDir
      .set(
        Math.cos(elevRad) * Math.sin(azimRad),
        Math.sin(elevRad),
        -Math.cos(elevRad) * Math.cos(azimRad),
      )
      .normalize();

    const daylight = THREE.MathUtils.clamp((this.sunDir.y + 0.08) / 0.34, 0, 1);
    const golden = THREE.MathUtils.clamp(1.0 - Math.abs(this.sunDir.y - 0.11) * 5.2, 0, 1);
    const overcast = weather.cloudCover;

    this.dayTopCol.setHex(0x144b96).lerp(this.overcastTopCol, overcast * 0.85);
    this.topColorScratch.copy(this.nightTopCol).lerp(this.dayTopCol, daylight);

    this.dayHorizonCol
      .setHex(0xb8d7ef)
      .lerp(this.overcastHorizonCol, overcast * 0.82)
      .lerp(this.goldenHorizonCol, golden * (1 - overcast * 0.55) * 0.72);
    this.horizonColorScratch.copy(this.nightHorizonCol).lerp(this.dayHorizonCol, daylight);

    this.sunColorScratch.copy(this.sunBaseCol).lerp(this.sunGoldenCol, golden * 0.78);

    this.skyUniforms.uTopColor.value.copy(this.topColorScratch);
    this.skyUniforms.uHorizonColor.value.copy(this.horizonColorScratch);
    this.skyUniforms.uSunDir.value.copy(this.sunDir);
    this.skyUniforms.uSunColor.value.copy(this.sunColorScratch);
    this.skyUniforms.uCloudCover.value = overcast;
    this.skyUniforms.uTime.value = elapsedSec;
    this.skyUniforms.uDaylight.value = daylight;

    // Publish shared sweeping cloud-shadow uniforms
    this.cloudShadowUniforms.uCloudTime.value = elapsedSec;
    this.cloudShadowUniforms.uCloudCover.value = overcast;
    this.cloudShadowUniforms.uCloudSunDir.value.copy(this.sunDir);
    this.cloudShadowUniforms.uCloudDaylight.value = daylight;

    // Refresh WebGPU PMREM IBL environment texture in-place (reusing the same RenderTarget
    // prevents destroying a GPUTexture while scene bindgroups still reference it!)
    const envKey = `${Math.round(weather.timeOfDayHours * 4)}:${Math.round(overcast * 10)}`;
    if (envKey !== this.lastEnvKey) {
      this.lastEnvKey = envKey;
      try {
        const opts = this.envRenderTarget ? { renderTarget: this.envRenderTarget } : undefined;
        this.envRenderTarget = this.pmremGenerator.fromScene(this.envScene, 0.02, 0.1, 100, opts);
        this.scene.environment = this.envRenderTarget.texture;
        this.scene.environmentIntensity = 0.55 + daylight * 0.65;
      } catch (err) {
        console.warn('[AlpenRide] PMREM update skipped:', err);
      }
    }

    // Dual-Cascade Sun & hemisphere lighting
    const inTunnel = structure === 'tunnel';
    const totalSunIntensity = inTunnel ? 0.04 : daylight * (3.25 - overcast * 2.1);
    const nearShare = this.useValleyCascade ? 0.74 : 1.0;
    const valleyShare = this.useValleyCascade ? 0.26 : 0.0;
    this.sunLight.intensity = totalSunIntensity * nearShare;
    this.sunLight.color.copy(this.sunColorScratch);
    this.valleySunLight.intensity = totalSunIntensity * valleyShare;
    this.valleySunLight.color.copy(this.sunColorScratch);

    // Snap BOTH near hero & far valley shadow frustums to exact shadow texel increments
    this.shadowRight.crossVectors(this.worldUp, this.sunDir);
    if (this.shadowRight.lengthSq() < 1e-4) this.shadowRight.set(1, 0, 0);
    else this.shadowRight.normalize();
    this.shadowUp.crossVectors(this.sunDir, this.shadowRight).normalize();

    const snapCascade = (
      targetCenter: THREE.Vector3,
      light: THREE.DirectionalLight,
      frustumHalf: number,
      mapSize: number,
      pullbackMin: number,
    ) => {
      const texelWorldSize = (frustumHalf * 2) / Math.max(1, mapSize);
      const projX = Math.round(riderLocalPos.dot(this.shadowRight) / texelWorldSize) * texelWorldSize;
      const projY = Math.round(riderLocalPos.dot(this.shadowUp) / texelWorldSize) * texelWorldSize;
      const projZ = riderLocalPos.dot(this.sunDir);

      targetCenter
        .set(0, 0, 0)
        .addScaledVector(this.shadowRight, projX)
        .addScaledVector(this.shadowUp, projY)
        .addScaledVector(this.sunDir, projZ);

      const sunPullback = Math.max(pullbackMin, frustumHalf * 1.45);
      light.position.copy(targetCenter).addScaledVector(this.sunDir, sunPullback);
      light.target.position.copy(targetCenter);
      light.target.updateMatrixWorld();
    };

    snapCascade(this.shadowSnappedCenter, this.sunLight, this.shadowFrustumHalf, this.shadowMapSize, 140);
    if (this.useValleyCascade) {
      snapCascade(
        this.valleySnappedCenter,
        this.valleySunLight,
        this.valleyShadowFrustumHalf,
        this.valleyShadowMapSize,
        900,
      );
    }

    this.hemiLight.intensity = inTunnel ? 0.22 : 0.22 + daylight * (0.76 - overcast * 0.18);
    this.hemiLight.color.copy(this.horizonColorScratch);

    // Bike headlight
    const needHeadlight = inTunnel || daylight < 0.35;
    this.headlight.intensity = needHeadlight ? (inTunnel ? 48 : (1 - daylight) * 58) : 0;
    this.headlight.position.set(riderLocalPos.x, riderLocalPos.y + 1.05, riderLocalPos.z);
    this.headlight.target.position
      .copy(riderLocalPos)
      .addScaledVector(riderForward, 28)
      .add(this.headlightOffset);
    this.headlight.target.updateMatrixWorld();

    // Update Global WebGPU/TSL Physical Rayleigh + Mie Aerial Perspective & Valley Hochnebel uniforms
    const aerial = computeAerialPerspectiveParams(daylight, overcast, weather.fogDensity);
    SHARED_AERIAL_UNIFORMS.uAtmoSunDir.value.copy(this.sunDir);
    SHARED_AERIAL_UNIFORMS.uAtmoSunColor.value.copy(this.sunColorScratch);
    SHARED_AERIAL_UNIFORMS.uAtmoZenithColor.value.copy(this.topColorScratch);
    SHARED_AERIAL_UNIFORMS.uAtmoHorizonColor.value.copy(this.horizonColorScratch);
    SHARED_AERIAL_UNIFORMS.uAtmoHazeDensity.value = aerial.hazeDensity;
    SHARED_AERIAL_UNIFORMS.uAtmoValleyDensity.value = aerial.valleyDensity;
    SHARED_AERIAL_UNIFORMS.uAtmoOriginEleM.value = originElevationM ?? elevationM;
    SHARED_AERIAL_UNIFORMS.uAtmoFogTopEleM.value = weather.fogTopElevationM;
    SHARED_AERIAL_UNIFORMS.uAtmoDaylight.value = daylight;
    SHARED_AERIAL_UNIFORMS.uAtmoInTunnel.value = inTunnel ? 1.0 : 0.0;

    // Velocity-stretched instanced rain streaks / swirling alpine snowflakes
    const precipIntensity = inTunnel || structure === 'gallery' ? 0 : weather.precipitationMmH;
    const isSnow = elevationM >= weather.freezingLevelM;
    if (precipIntensity > 0.05) {
      this.precipMesh.visible = true;
      this.precipOpacityU.value = Math.min(0.86, 0.3 + precipIntensity * 0.06);
      this.precipIsSnowU.value = isSnow ? 1.0 : 0.0;

      const fallSpeed = isSnow ? 2.2 : 18.5;
      const windRad = (weather.windFromDeg * Math.PI) / 180;
      const wx = -Math.sin(windRad) * weather.windSpeedMs * 0.42;
      const wz = Math.cos(windRad) * weather.windSpeedMs * 0.42;
      const faceYaw = Math.atan2(riderForward.x, riderForward.z);
      const tiltZ = isSnow ? 0 : THREE.MathUtils.clamp(-wx * 0.04, -0.25, 0.25);
      const sx = isSnow ? 0.09 : 0.022;
      const sy = isSnow ? 0.09 : 0.62;

      const arr = this.precipPositions;
      const dummy = this.precipDummy;
      for (let i = 0; i < PRECIP_COUNT; i++) {
        const swayX = isSnow ? Math.sin(elapsedSec * 1.4 + i) * 0.45 : 0;
        let px = arr[i * 3]! + (wx + swayX) * dtSec;
        let py = arr[i * 3 + 1]! - fallSpeed * dtSec;
        let pz = arr[i * 3 + 2]! + wz * dtSec;

        if (py < 0) py += 24;
        if (px > 26) px -= 52;
        else if (px < -26) px += 52;
        if (pz > 26) pz -= 52;
        else if (pz < -26) pz += 52;

        arr[i * 3] = px;
        arr[i * 3 + 1] = py;
        arr[i * 3 + 2] = pz;

        dummy.position.set(px, py, pz);
        dummy.rotation.set(0, faceYaw, tiltZ);
        dummy.scale.set(sx, sy, 1);
        dummy.updateMatrix();
        this.precipMesh.setMatrixAt(i, dummy.matrix);
      }
      this.precipMesh.position.copy(riderLocalPos);
      this.precipMesh.instanceMatrix.needsUpdate = true;
    } else {
      this.precipMesh.visible = false;
    }
  }

  public dispose(): void {
    this.skyMesh.geometry.dispose();
    this.skyMaterial.dispose();
    if (this.envRenderTarget) this.envRenderTarget.dispose();
    this.pmremGenerator.dispose();
    this.precipMesh.geometry.dispose();
    this.precipMaterial.dispose();
  }
}
