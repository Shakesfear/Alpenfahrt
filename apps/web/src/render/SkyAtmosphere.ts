import * as THREE from 'three';
import type { StructureType, WeatherState } from '@swiss-cycling/shared';
import {
  computeAerialPerspectiveParams,
  SHARED_AERIAL_UNIFORMS,
} from './aerialPerspective.js';

const SKY_VERTEX_SHADER = /* glsl */ `
  varying vec3 vWorldDir;
  void main() {
    vWorldDir = normalize(position);
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const SKY_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uTopColor;
  uniform vec3 uHorizonColor;
  uniform vec3 uGroundColor;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform float uCloudCover;
  uniform float uTime;
  uniform float uDaylight;
  varying vec3 vWorldDir;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.52;
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 5; i++) {
      v += a * noise(p);
      p = rot * p * 2.04 + vec2(17.1, 31.7);
      a *= 0.5;
    }
    return v;
  }

  void main() {
    vec3 dir = normalize(vWorldDir);
    vec3 sunDir = normalize(uSunDir);
    float h = dir.y;

    // Rayleigh-inspired alpine sky gradient with warm horizon band
    vec3 col;
    if (h >= 0.0) {
      float horizonPow = pow(1.0 - clamp(h, 0.0, 1.0), 2.8);
      col = mix(uTopColor, uHorizonColor, horizonPow);
      // Deep alpine zenith richness
      float zenithBoost = smoothstep(0.35, 0.95, h);
      col *= mix(1.0, 0.86, zenithBoost * uDaylight);
    } else {
      float t = pow(clamp(-h * 3.5, 0.0, 1.0), 0.65);
      col = mix(uHorizonColor, uGroundColor, t);
    }

    // Sun Mie scattering halo & crisp solar disk
    float sunDot = max(dot(dir, sunDir), 0.0);
    float mieWide = pow(sunDot, 5.0) * 0.24 * (1.0 - uCloudCover * 0.65);
    float mieTight = pow(sunDot, 48.0) * 0.48 * (1.0 - uCloudCover * 0.8);
    float sunDisk = smoothstep(0.99935, 0.99975, sunDot) * 3.5 * (1.0 - uCloudCover * 0.92);
    col += uSunColor * (mieWide + mieTight + sunDisk);

    // Multi-layered volumetric-style alpine cumulus clouds
    if (h > 0.015) {
      vec2 cloudUv = dir.xz / (h + 0.16) * 0.95;
      vec2 drift = vec2(uTime * 0.008, uTime * 0.004);
      float baseCloud = fbm(cloudUv + drift);
      float detailCloud = fbm(cloudUv * 2.6 - drift * 1.4);
      float density = baseCloud * 0.72 + detailCloud * 0.28;

      float coverage = clamp(0.18 + uCloudCover * 0.72, 0.12, 0.92);
      float threshold = 1.0 - coverage;
      float cloudMask = smoothstep(threshold - 0.12, threshold + 0.22, density);
      // Fade clouds gently into atmospheric horizon haze
      cloudMask *= smoothstep(0.015, 0.14, h);

      // Directional cloud self-shadowing (sample slightly toward sun)
      vec2 sunStep = sunDir.xz * 0.12 / (h + 0.25);
      float litSample = fbm(cloudUv + drift + sunStep);
      float selfShadow = clamp(1.0 - (litSample - baseCloud) * 3.2, 0.25, 1.0);

      vec3 cloudBright = mix(vec3(0.16, 0.2, 0.28), vec3(1.0, 0.99, 0.97) * mix(vec3(1.0), uSunColor, 0.45), uDaylight);
      vec3 cloudShadow = mix(vec3(0.05, 0.07, 0.12), mix(uHorizonColor * 0.62, vec3(0.45, 0.5, 0.58), uCloudCover), uDaylight);
      // Silver-lining forward scatter near sun
      float silverLining = pow(sunDot, 8.0) * (1.0 - cloudMask * 0.5) * 0.55 * uDaylight;

      vec3 cloudCol = mix(cloudShadow, cloudBright, selfShadow) + uSunColor * silverLining;
      col = mix(col, cloudCol, cloudMask * (0.78 + uCloudCover * 0.2));
    }

    // Subtle crisp alpine night stars when sun is below horizon
    if (uDaylight < 0.25 && h > 0.08) {
      vec2 starGrid = floor(dir.xz / (h + 0.25) * 180.0);
      float s = hash21(starGrid);
      if (s > 0.9965) {
        float starBright = (s - 0.9965) / 0.0035;
        col += vec3(0.85, 0.92, 1.0) * starBright * (1.0 - uDaylight * 4.0) * (1.0 - uCloudCover);
      }
    }

    gl_FragColor = vec4(col, 1.0);
  }
`;

const PRECIP_COUNT = 2800;

const PRECIP_VERTEX_SHADER = /* glsl */ `
  uniform float uPointSize;
  uniform float uIsSnow;
  varying float vAlpha;
  void main() {
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    float dist = max(1.5, -mvPos.z);
    vAlpha = clamp(1.0 - dist / 42.0, 0.12, 1.0);
    gl_PointSize = clamp(uPointSize * (28.0 / dist), 1.5, uIsSnow > 0.5 ? 11.0 : 18.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const PRECIP_FRAGMENT_SHADER = /* glsl */ `
  uniform float uOpacity;
  uniform float uIsSnow;
  uniform vec2 uStreakDir;
  varying float vAlpha;
  void main() {
    vec2 p = gl_PointCoord - 0.5;
    if (uIsSnow > 0.5) {
      // Soft radial alpine snowflake bokeh
      float r = length(p) * 2.0;
      float alpha = smoothstep(1.0, 0.15, r) * uOpacity * vAlpha;
      if (alpha < 0.02) discard;
      gl_FragColor = vec4(0.96, 0.98, 1.0, alpha);
    } else {
      // Velocity-stretched slanted rain streak
      vec2 dir = normalize(uStreakDir);
      vec2 perp = vec2(-dir.y, dir.x);
      float along = dot(p, dir);
      float across = abs(dot(p, perp));
      float streak = smoothstep(0.09, 0.015, across) * smoothstep(0.5, 0.08, abs(along));
      float alpha = streak * uOpacity * vAlpha * 0.85;
      if (alpha < 0.02) discard;
      gl_FragColor = vec4(0.82, 0.90, 0.98, alpha);
    }
  }
`;

export interface CloudShadowUniforms {
  uCloudTime: { value: number };
  uCloudCover: { value: number };
  uCloudSunDir: { value: THREE.Vector3 };
  uCloudDaylight: { value: number };
}

/**
 * Physically inspired alpine sky dome with animated FBM cumulus clouds,
 * dynamic PMREM Image-Based Lighting (IBL) for realistic PBR wet reflections & metals,
 * sun/hemisphere lighting, elevation-stratified valley fog (Hochnebel), and rain/snow particles.
 */
export class SkyAtmosphere {
  public readonly sunLight: THREE.DirectionalLight;
  public readonly valleySunLight: THREE.DirectionalLight;
  public readonly hemiLight: THREE.HemisphereLight;
  public readonly headlight: THREE.SpotLight;
  public readonly skyMesh: THREE.Mesh;
  public readonly precipPoints: THREE.Points;

  private readonly scene: THREE.Scene;
  private readonly skyMaterial: THREE.ShaderMaterial;
  private readonly envScene: THREE.Scene;
  private readonly envSkyMaterial: THREE.ShaderMaterial;
  private readonly pmremGenerator: THREE.PMREMGenerator;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private lastEnvKey = '';

  private readonly precipPositions: Float32Array;
  private readonly precipMaterial: THREE.ShaderMaterial;
  private readonly fog: THREE.FogExp2;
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
  private readonly shadowRight = new THREE.Vector3();
  private readonly shadowUp = new THREE.Vector3();
  private readonly shadowSnappedCenter = new THREE.Vector3();
  private readonly valleySnappedCenter = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer) {
    this.scene = scene;

    // 1. Main Sky Dome with volumetric-style alpine clouds
    const skyGeom = new THREE.SphereGeometry(62_000, 40, 24);
    const makeSkyMat = () =>
      new THREE.ShaderMaterial({
        vertexShader: SKY_VERTEX_SHADER,
        fragmentShader: SKY_FRAGMENT_SHADER,
        side: THREE.BackSide,
        depthWrite: false,
        uniforms: {
          uTopColor: { value: new THREE.Color(0x164e9c) },
          uHorizonColor: { value: new THREE.Color(0xb8d8f0) },
          uGroundColor: { value: new THREE.Color(0x3f4c45) },
          uSunDir: { value: this.sunDir.clone() },
          uSunColor: { value: new THREE.Color(0xfff4d6) },
          uCloudCover: { value: 0.25 },
          uTime: { value: 0 },
          uDaylight: { value: 1.0 },
        },
      });

    this.skyMaterial = makeSkyMat();
    this.skyMesh = new THREE.Mesh(skyGeom, this.skyMaterial);
    this.skyMesh.frustumCulled = false;
    scene.add(this.skyMesh);

    // 2. Mini offscreen sky scene for fast PMREM IBL reflections (makes wet asphalt, glass, and metal gleam!)
    this.pmremGenerator = new THREE.PMREMGenerator(renderer);
    this.pmremGenerator.compileEquirectangularShader();
    this.envScene = new THREE.Scene();
    this.envSkyMaterial = makeSkyMat();
    const envSphere = new THREE.Mesh(new THREE.SphereGeometry(50, 20, 12), this.envSkyMaterial);
    this.envScene.add(envSphere);

    // 3. Dual-Cascade Texel-Snapped Sun Lighting:
    //    - Near Hero Sun (sunLight): 3.5 cm/texel crisp shadows on bike, curbs, houses & trees (0..72m)
    //    - Far Alpine Valley Sun (valleySunLight): broad ridge & valley shadows across 1.5 km mountains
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
    this.sunLight.shadow.bias = -0.00022;
    this.sunLight.shadow.normalBias = 0.035;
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
    this.valleySunLight.shadow.bias = -0.00075;
    this.valleySunLight.shadow.normalBias = 0.42;
    scene.add(this.valleySunLight);
    scene.add(this.valleySunLight.target);

    this.hemiLight = new THREE.HemisphereLight(0x9bc8f5, 0x45523f, 0.85);
    scene.add(this.hemiLight);

    // 4. Bike Headlight (dusk / night / tunnels)
    this.headlight = new THREE.SpotLight(0xfff9e6, 0, 95, Math.PI / 5, 0.55, 1.2);
    scene.add(this.headlight);
    scene.add(this.headlight.target);

    // 5. Exponential Alpine Fog
    this.fog = new THREE.FogExp2(0xb8d8f0, 0.00014);
    scene.fog = this.fog;

    // 6. GPU Velocity-Stretched Rain Streaks & Soft Alpine Snowflakes
    this.precipPositions = new Float32Array(PRECIP_COUNT * 3);
    for (let i = 0; i < PRECIP_COUNT; i++) {
      this.precipPositions[i * 3] = (Math.random() - 0.5) * 56;
      this.precipPositions[i * 3 + 1] = Math.random() * 26;
      this.precipPositions[i * 3 + 2] = (Math.random() - 0.5) * 56;
    }
    const precipGeom = new THREE.BufferGeometry();
    precipGeom.setAttribute('position', new THREE.BufferAttribute(this.precipPositions, 3));
    this.precipMaterial = new THREE.ShaderMaterial({
      vertexShader: PRECIP_VERTEX_SHADER,
      fragmentShader: PRECIP_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uPointSize: { value: 6.0 },
        uOpacity: { value: 0.0 },
        uIsSnow: { value: 0.0 },
        uStreakDir: { value: new THREE.Vector2(0.15, 0.98) },
      },
    });
    this.precipPoints = new THREE.Points(precipGeom, this.precipMaterial);
    this.precipPoints.frustumCulled = false;
    scene.add(this.precipPoints);
  }

  public getSunDirection(): THREE.Vector3 {
    return this.sunDir;
  }

  /** Dynamically adjust dual-cascade shadow map resolutions & coverage when switching Graphics Quality */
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

    const dayTop = new THREE.Color(0x144b96).lerp(new THREE.Color(0x55606b), overcast * 0.85);
    const nightTop = new THREE.Color(0x040812);
    const topColor = nightTop.clone().lerp(dayTop, daylight);

    const dayHorizon = new THREE.Color(0xb8d7ef)
      .lerp(new THREE.Color(0x838e99), overcast * 0.82)
      .lerp(new THREE.Color(0xf69a55), golden * (1 - overcast * 0.55) * 0.72);
    const nightHorizon = new THREE.Color(0x0b1322);
    const horizonColor = nightHorizon.clone().lerp(dayHorizon, daylight);

    const sunColor = new THREE.Color(0xfff5e2).lerp(new THREE.Color(0xff893b), golden * 0.78);

    const syncUniforms = (mat: THREE.ShaderMaterial, timeVal: number) => {
      mat.uniforms['uTopColor']!.value.copy(topColor);
      mat.uniforms['uHorizonColor']!.value.copy(horizonColor);
      mat.uniforms['uSunDir']!.value.copy(this.sunDir);
      mat.uniforms['uSunColor']!.value.copy(sunColor);
      mat.uniforms['uCloudCover']!.value = overcast;
      mat.uniforms['uTime']!.value = timeVal;
      mat.uniforms['uDaylight']!.value = daylight;
    };

    syncUniforms(this.skyMaterial, elapsedSec);

    // Publish shared sweeping cloud-shadow uniforms for terrain, road, and buildings
    this.cloudShadowUniforms.uCloudTime.value = elapsedSec;
    this.cloudShadowUniforms.uCloudCover.value = overcast;
    this.cloudShadowUniforms.uCloudSunDir.value.copy(this.sunDir);
    this.cloudShadowUniforms.uCloudDaylight.value = daylight;

    // Refresh PMREM IBL environment texture whenever time-of-day or cloud cover changes meaningfully
    const envKey = `${Math.round(weather.timeOfDayHours * 4)}:${Math.round(overcast * 10)}`;
    if (envKey !== this.lastEnvKey) {
      this.lastEnvKey = envKey;
      syncUniforms(this.envSkyMaterial, elapsedSec);
      const prevRt = this.envRenderTarget;
      this.envRenderTarget = this.pmremGenerator.fromScene(this.envScene, 0.02);
      this.scene.environment = this.envRenderTarget.texture;
      this.scene.environmentIntensity = 0.55 + daylight * 0.65;
      if (prevRt) prevRt.dispose();
    }

    // Dual-Cascade Sun & hemisphere lighting (conserving total direct solar radiance!)
    const inTunnel = structure === 'tunnel';
    const totalSunIntensity = inTunnel ? 0.04 : daylight * (3.25 - overcast * 2.1);
    const nearShare = this.useValleyCascade ? 0.74 : 1.0;
    const valleyShare = this.useValleyCascade ? 0.26 : 0.0;
    this.sunLight.intensity = totalSunIntensity * nearShare;
    this.sunLight.color.copy(sunColor);
    this.valleySunLight.intensity = totalSunIntensity * valleyShare;
    this.valleySunLight.color.copy(sunColor);

    // Snap BOTH near hero & far valley shadow frustums to exact shadow texel increments (zero crawling!)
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
    this.hemiLight.color.copy(horizonColor);

    // Bike headlight
    const needHeadlight = inTunnel || daylight < 0.35;
    this.headlight.intensity = needHeadlight ? (inTunnel ? 48 : (1 - daylight) * 58) : 0;
    this.headlight.position.set(riderLocalPos.x, riderLocalPos.y + 1.05, riderLocalPos.z);
    this.headlight.target.position
      .copy(riderLocalPos)
      .addScaledVector(riderForward, 28)
      .add(new THREE.Vector3(0, 0.15, 0));
    this.headlight.target.updateMatrixWorld();

    // Update Physical Rayleigh + Mie Aerial Perspective & elevation-stratified valley mist uniforms
    const aerial = computeAerialPerspectiveParams(daylight, overcast, weather.fogDensity);
    SHARED_AERIAL_UNIFORMS.uAtmoSunDir.value.copy(this.sunDir);
    SHARED_AERIAL_UNIFORMS.uAtmoSunColor.value.copy(sunColor);
    SHARED_AERIAL_UNIFORMS.uAtmoZenithColor.value.copy(topColor);
    SHARED_AERIAL_UNIFORMS.uAtmoHorizonColor.value.copy(horizonColor);
    SHARED_AERIAL_UNIFORMS.uAtmoHazeDensity.value = aerial.hazeDensity;
    SHARED_AERIAL_UNIFORMS.uAtmoValleyDensity.value = aerial.valleyDensity;
    SHARED_AERIAL_UNIFORMS.uAtmoOriginEleM.value = originElevationM ?? elevationM;
    SHARED_AERIAL_UNIFORMS.uAtmoFogTopEleM.value = weather.fogTopElevationM;
    SHARED_AERIAL_UNIFORMS.uAtmoDaylight.value = daylight;
    SHARED_AERIAL_UNIFORMS.uAtmoInTunnel.value = inTunnel ? 1.0 : 0.0;

    // Keep fallback FogExp2 active so any unpatched material (e.g. sky-adjacent sprites) still has fog
    const heightAboveFog = elevationM - weather.fogTopElevationM;
    const valleyFogFactor = THREE.MathUtils.clamp(1 - heightAboveFog / 180, 0, 1);
    this.fog.density = inTunnel
      ? 0.011
      : 0.000038 + weather.fogDensity * valleyFogFactor * 0.0055;
    this.fog.color.copy(inTunnel ? new THREE.Color(0x16181c) : horizonColor);

    // Velocity-stretched rain streaks / swirling alpine snowflakes
    const precipIntensity = inTunnel || structure === 'gallery' ? 0 : weather.precipitationMmH;
    const isSnow = elevationM >= weather.freezingLevelM;
    if (precipIntensity > 0.05) {
      this.precipPoints.visible = true;
      this.precipMaterial.uniforms['uOpacity']!.value = Math.min(0.88, 0.3 + precipIntensity * 0.06);
      this.precipMaterial.uniforms['uIsSnow']!.value = isSnow ? 1.0 : 0.0;
      this.precipMaterial.uniforms['uPointSize']!.value = isSnow ? 5.2 : 9.5;

      const fallSpeed = isSnow ? 2.2 : 18.5;
      const windRad = (weather.windFromDeg * Math.PI) / 180;
      const wx = -Math.sin(windRad) * weather.windSpeedMs * 0.42;
      const wz = Math.cos(windRad) * weather.windSpeedMs * 0.42;
      // Tilt rain streaks naturally with crosswind & speed
      (this.precipMaterial.uniforms['uStreakDir']!.value as THREE.Vector2).set(
        THREE.MathUtils.clamp(wx * 0.12, -0.55, 0.55),
        1.0,
      );

      const arr = this.precipPositions;
      for (let i = 0; i < PRECIP_COUNT; i++) {
        const swayX = isSnow ? Math.sin(elapsedSec * 1.4 + i) * 0.45 : 0;
        let px = arr[i * 3]! + (wx + swayX) * dtSec;
        let py = arr[i * 3 + 1]! - fallSpeed * dtSec;
        let pz = arr[i * 3 + 2]! + wz * dtSec;

        if (py < 0) py += 26;
        if (px > 28) px -= 56;
        else if (px < -28) px += 56;
        if (pz > 28) pz -= 56;
        else if (pz < -28) pz += 56;

        arr[i * 3] = px;
        arr[i * 3 + 1] = py;
        arr[i * 3 + 2] = pz;
      }
      this.precipPoints.position.set(riderLocalPos.x, riderLocalPos.y, riderLocalPos.z);
      (this.precipPoints.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate =
        true;
    } else {
      this.precipPoints.visible = false;
    }
  }

  public dispose(): void {
    this.skyMesh.geometry.dispose();
    this.skyMaterial.dispose();
    this.envSkyMaterial.dispose();
    if (this.envRenderTarget) this.envRenderTarget.dispose();
    this.pmremGenerator.dispose();
    this.precipPoints.geometry.dispose();
    this.precipMaterial.dispose();
  }
}
