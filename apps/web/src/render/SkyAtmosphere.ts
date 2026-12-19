import * as THREE from 'three';
import {
  MeshBasicNodeMaterial,
  PMREMGenerator,
  type WebGPURenderer,
} from 'three/webgpu';
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  cos,
  dot,
  float,
  floor,
  Fn,
  fract,
  length,
  max,
  mix,
  normalWorld,
  normalize,
  positionLocal,
  positionWorld,
  select,
  sin,
  smoothstep,
  step,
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

/**
 * Evaluates one isotropic cube-face projected star layer with jittered circular pinpoint cores,
 * realistic blackbody spectral star colors (warm K/M -> pure white A/F -> sapphire O/B),
 * and subtle elevation-dependent atmospheric scintillation (twinkle).
 */
function sampleAlpineStarLayer(
  cubeUv: ReturnType<typeof vec2>,
  faceSeed: ReturnType<typeof vec2>,
  freq: number,
  threshold: number,
  baseRadius: number,
  intensityScale: number,
  uTime: ReturnType<typeof uniform<number>>,
  elevH: ReturnType<typeof float>,
): ReturnType<typeof vec3> {
  const scaled = cubeUv.mul(freq);
  const cell = floor(scaled);
  const local = fract(scaled);
  const seed = cell.add(faceSeed);

  const prob = skyHash21(seed);
  const exists = step(threshold, prob);

  // Jitter star center strictly inside [0.22, 0.78] so circular discs never clip on cell borders
  const jx = skyHash21(seed.add(vec2(19.37, 73.11))).mul(0.56).add(0.22);
  const jy = skyHash21(seed.add(vec2(81.23, 14.91))).mul(0.56).add(0.22);
  const magHash = skyHash21(seed.add(vec2(47.61, 29.43)));
  const tempHash = skyHash21(seed.add(vec2(63.17, 91.57)));
  const phaseHash = skyHash21(seed.add(vec2(11.83, 55.29)));

  const dist = length(local.sub(vec2(jx, jy)));
  const mag2 = magHash.mul(magHash);
  const mag4 = mag2.mul(mag2);
  const radius = float(baseRadius).mul(float(0.55).add(mag4.mul(0.85)));

  // Sharp astronomical pinpoint core + tight Airy diffraction glint for only the brightest stars
  const core = float(1.0).sub(smoothstep(radius.mul(0.12), radius, dist));
  const halo = float(1.0).sub(smoothstep(radius.mul(0.35), radius.mul(1.85), dist)).mul(0.18).mul(mag4);

  // Subtle atmospheric scintillation (slightly livelier near horizon, steadier at zenith)
  const twinkleAmp = mix(float(0.22), float(0.06), clamp(elevH.mul(2.2), 0.0, 1.0));
  const twinkleSpeed = mix(float(1.6), float(4.2), phaseHash);
  const twinkle = float(1.0).sub(twinkleAmp).add(
    sin(uTime.mul(twinkleSpeed).add(phaseHash.mul(62.83))).mul(0.5).add(0.5).mul(twinkleAmp),
  );

  // Realistic stellar blackbody color palette: warm gold -> crisp white -> cool sapphire
  const warmStar = vec3(1.0, 0.82, 0.64);
  const whiteStar = vec3(0.98, 0.98, 1.0);
  const blueStar = vec3(0.74, 0.87, 1.0);
  const starTint = mix(
    mix(warmStar, whiteStar, smoothstep(0.0, 0.55, tempHash)),
    blueStar,
    smoothstep(0.55, 1.0, tempHash),
  );

  const brightness = exists
    .mul(core.add(halo))
    .mul(float(0.28).add(mag2.mul(0.95)))
    .mul(twinkle)
    .mul(intensityScale);

  return starTint.mul(brightness);
}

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

    // Upper sky Rayleigh gradient (vivid Swiss summer cerulean -> bright pale-azure horizon)
    const invH = float(1.0).sub(clamp(h, 0.0, 1.0));
    const horizonCurve = invH.mul(invH).mul(invH);
    const upperCol = mix(uniforms.uTopColor, uniforms.uHorizonColor, horizonCurve);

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

    // Crisp Alpine Night Sky (rendered BEHIND clouds so night clouds naturally occlude stars & moon!)
    const nightWeight = clamp(float(1.0).sub(uniforms.uDaylight.mul(3.6)), 0.0, 1.0)
      .mul(smoothstep(0.015, 0.15, h));

    // Isotropic 6-face cube-map projection on unit sphere (zero horizon stretching & zero pole pinching!)
    const ad = abs(dir);
    const isYFace = ad.y.greaterThanEqual(ad.x).and(ad.y.greaterThanEqual(ad.z));
    const isXFace = ad.x.greaterThanEqual(ad.z);
    const uvY = dir.xz.div(max(ad.y, float(0.001)));
    const uvX = dir.zy.div(max(ad.x, float(0.001)));
    const uvZ = dir.xy.div(max(ad.z, float(0.001)));
    const cubeUv = select(isYFace, uvY, select(isXFace, uvX, uvZ));

    const faceSeedX = select(
      isYFace,
      float(13.0),
      select(isXFace, select(dir.x.greaterThanEqual(0.0), float(41.0), float(73.0)), select(dir.z.greaterThanEqual(0.0), float(109.0), float(157.0))),
    );
    const faceSeed = vec2(faceSeedX, faceSeedX.mul(1.73));

    // Layer 1: Primary bright Swiss alpine stars; Layer 2: Dense fine pinpoint background stars
    const brightStars = sampleAlpineStarLayer(cubeUv, faceSeed, 86.0, 0.942, 0.072, 1.55, uniforms.uTime, h);
    const fineStars = sampleAlpineStarLayer(cubeUv, faceSeed.add(vec2(311.0, 197.0)), 196.0, 0.895, 0.078, 0.72, uniforms.uTime, h);

    // Subtle high-altitude Alpine Milky Way band arcing obliquely across the night sky
    const galPlane = dot(dir, vec3(0.46, 0.56, 0.69));
    const galCore = float(1.0).sub(smoothstep(0.0, 0.34, abs(galPlane)));
    const galDust = skyFbm(cubeUv.mul(2.8).add(vec2(4.2, 1.9)));
    const galRift = smoothstep(0.36, 0.74, skyFbm(cubeUv.mul(5.5).add(vec2(11.3, 6.1))));
    const milkyWay = vec3(0.20, 0.26, 0.38)
      .mul(galCore.mul(galCore))
      .mul(galDust.mul(0.85).add(0.15))
      .mul(float(1.0).sub(galRift.mul(0.45)))
      .mul(0.22);

    // Realistic ~0.7 deg Alpine Moon with subtle lunar maria texture & atmospheric halo
    const moonDir = normalize(vec3(-0.46, 0.42, -0.78));
    const moonDot = max(dot(dir, moonDir), float(0.0));
    const m2 = moonDot.mul(moonDot);
    const m4 = m2.mul(m2);
    const m16 = m4.mul(m4).mul(m4).mul(m4);
    const m64 = m16.mul(m16).mul(m16).mul(m16);
    const moonHalo = m16.mul(0.032).add(m64.mul(0.095));
    const moonDisc = smoothstep(0.99982, 0.99990, moonDot);
    const moonMaria = skyFbm(cubeUv.mul(48.0)).mul(0.32).add(0.72);
    const moonGlareMask = clamp(float(1.0).sub(moonHalo.mul(4.5)).sub(moonDisc), 0.0, 1.0);
    const moonCol = vec3(0.74, 0.82, 0.95).mul(moonHalo)
      .add(vec3(0.95, 0.96, 0.98).mul(moonDisc).mul(moonMaria).mul(1.75));

    col.addAssign(
      brightStars.add(fineStars).add(milkyWay).mul(moonGlareMask).add(moonCol).mul(nightWeight),
    );

    // Multi-layered volumetric-style alpine cumulus clouds
    const aboveHorizon = smoothstep(0.015, 0.14, h);
    const cloudUv = dir.xz.div(max(h, float(0.0)).add(0.16)).mul(0.95);
    const drift = vec2(uniforms.uTime.mul(0.008), uniforms.uTime.mul(0.004));
    const baseCloud = skyFbm(cloudUv.add(drift));
    const detailCloud = skyFbm(cloudUv.mul(2.6).sub(drift.mul(1.4)));
    const density = baseCloud.mul(0.72).add(detailCloud.mul(0.28));

    const coverage = clamp(uniforms.uCloudCover.mul(0.86), 0.0, 0.92);
    const threshold = float(1.0).sub(coverage);
    const cloudPresence = smoothstep(0.06, 0.24, uniforms.uCloudCover);
    const cloudMask = smoothstep(threshold.sub(0.10), threshold.add(0.20), density)
      .mul(aboveHorizon)
      .mul(cloudPresence);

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
  private readonly headlightBeamMesh: THREE.Mesh;
  private readonly headlightBeamOpacityU = uniform(0.0);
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

  private readonly precipMaterial: MeshBasicNodeMaterial;
  private readonly precipOpacityU = uniform(0.0);
  private readonly precipIsSnowU = uniform(0.0);
  private readonly precipWindU = uniform(new THREE.Vector2(0, 0));
  private readonly precipFaceYawU = uniform(0.0);
  private readonly precipTiltU = uniform(0.0);

  private readonly sunDir = new THREE.Vector3(0.5, 0.7, -0.4).normalize();
  public readonly cloudShadowUniforms: CloudShadowUniforms = {
    uCloudTime: { value: 0 },
    uCloudCover: { value: 0.25 },
    uCloudSunDir: { value: new THREE.Vector3(0.5, 0.7, -0.4).normalize() },
    uCloudDaylight: { value: 1.0 },
  };

  private shadowFrustumHalf = 68;
  private shadowMapSize = 4096;
  private valleyShadowFrustumHalf = 320;
  private valleyShadowMapSize = 2048;
  private useValleyCascade = true;

  // Zero-alloc per-frame scratch objects
  private readonly shadowRight = new THREE.Vector3();
  private readonly shadowUp = new THREE.Vector3();
  private readonly shadowSnappedCenter = new THREE.Vector3();
  private readonly valleySnappedCenter = new THREE.Vector3();
  private readonly worldUp = new THREE.Vector3(0, 1, 0);
  private readonly dayTopCol = new THREE.Color();
  private readonly nightTopCol = new THREE.Color(0x02050d);
  private readonly overcastTopCol = new THREE.Color(0x55606b);
  private readonly topColorScratch = new THREE.Color();
  private readonly dayHorizonCol = new THREE.Color();
  private readonly nightHorizonCol = new THREE.Color(0x091324);
  private readonly overcastHorizonCol = new THREE.Color(0x838e99);
  private readonly goldenHorizonCol = new THREE.Color(0xf69a55);
  private readonly horizonColorScratch = new THREE.Color();
  private readonly sunBaseCol = new THREE.Color(0xfff5e2);
  private readonly sunGoldenCol = new THREE.Color(0xff893b);
  private readonly sunColorScratch = new THREE.Color();
  private readonly groundDayCol = new THREE.Color(0x4c5d3a);
  private readonly groundNightCol = new THREE.Color(0x0c1322);
  private readonly groundSnowCol = new THREE.Color(0x9fb0c4);
  private readonly groundOvercastCol = new THREE.Color(0x4f5957);
  private readonly groundColorScratch = new THREE.Color();

  constructor(scene: THREE.Scene, renderer: WebGPURenderer) {
    this.scene = scene;

    // 1. Main TSL Sky Dome (shares uniforms directly with envScene for zero redundant sync!)
    const skyGeom = new THREE.SphereGeometry(62_000, 36, 20);
    this.skyMaterial = createTslSkyMaterial(this.skyUniforms);
    this.skyMesh = new THREE.Mesh(skyGeom, this.skyMaterial);
    this.skyMesh.frustumCulled = false;
    scene.add(this.skyMesh);

    // 2. Mini offscreen sky scene for fast WebGPU PMREM IBL reflections (sky + alpine meadow/rock ground hemisphere bounce)
    this.pmremGenerator = new PMREMGenerator(renderer);
    this.envScene = new THREE.Scene();
    const envSphere = new THREE.Mesh(new THREE.SphereGeometry(50, 20, 12), this.skyMaterial);
    this.envScene.add(envSphere);
    const groundBounceMat = new MeshBasicNodeMaterial({ side: THREE.BackSide, fog: false });
    groundBounceMat.colorNode = mix(
      this.skyUniforms.uGroundColor,
      this.skyUniforms.uHorizonColor.mul(0.85),
      smoothstep(-0.35, 0.0, normalize(positionLocal).y),
    );
    const envGroundHemi = new THREE.Mesh(
      new THREE.SphereGeometry(48, 16, 8, 0, Math.PI * 2, Math.PI * 0.52, Math.PI * 0.48),
      groundBounceMat,
    );
    this.envScene.add(envGroundHemi);

    // 3. Dual-Cascade Texel-Snapped Sun Lighting (allocated once immutably for safe WebGPU tier switches!)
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
    this.sunLight.shadow.normalBias = 0.035;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    this.valleySunLight = new THREE.DirectionalLight(0xfff1dc, 0.0);
    this.valleySunLight.castShadow = this.useValleyCascade;
    this.valleySunLight.visible = this.useValleyCascade;
    this.valleySunLight.shadow.mapSize.set(this.valleyShadowMapSize, this.valleyShadowMapSize);
    this.valleySunLight.shadow.camera.near = 10;
    this.valleySunLight.shadow.camera.far = 1600;
    const vd = this.valleyShadowFrustumHalf;
    this.valleySunLight.shadow.camera.left = -vd;
    this.valleySunLight.shadow.camera.right = vd;
    this.valleySunLight.shadow.camera.top = vd;
    this.valleySunLight.shadow.camera.bottom = -vd;
    this.valleySunLight.shadow.bias = -0.0008;
    this.valleySunLight.shadow.normalBias = 0.65;
    scene.add(this.valleySunLight);
    scene.add(this.valleySunLight.target);

    this.hemiLight = new THREE.HemisphereLight(0xaad6ff, 0x4b5c34, 0.65);
    scene.add(this.hemiLight);

    // 4. Bike Headlight + Volumetric Atmospheric Light Cone for tunnels, fog, rain & alpine night rides
    this.headlight = new THREE.SpotLight(0xfff6e5, 0, 85, Math.PI / 4.2, 0.45, 1.3);
    scene.add(this.headlight);
    scene.add(this.headlight.target);

    const beamLen = 14.0;
    // Open frustum from handlebar lens (r=0.06m) to road beam (r=1.55m) with smooth outward radial normals
    const beamGeom = new THREE.CylinderGeometry(0.06, 1.55, beamLen, 32, 1, true);
    beamGeom.translate(0, -beamLen * 0.5, 0);
    beamGeom.rotateX(-Math.PI / 2);
    beamGeom.computeVertexNormals();
    const beamMat = new MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      fog: false,
    });
    // Cubic view-angle Fresnel edge fade + near-camera fade + smooth longitudinal falloff (zero hard cone edges!)
    const beamToCam = cameraPosition.sub(positionWorld);
    const beamCamDist = length(beamToCam);
    const beamViewDir = beamToCam.div(max(beamCamDist, float(0.001)));
    const beamNdv = clamp(abs(dot(normalize(normalWorld), beamViewDir)), 0.0, 1.0);
    const edgeSoft = beamNdv.mul(beamNdv).mul(beamNdv);
    const nearCamFade = smoothstep(2.0, 4.8, beamCamDist);
    const distAlong = float(1.0).sub(uv().y);
    const longFade = smoothstep(0.03, 0.24, distAlong).mul(
      float(1.0).sub(smoothstep(0.30, 1.0, distAlong)),
    );
    beamMat.colorNode = vec3(1.0, 0.95, 0.84);
    beamMat.opacityNode = longFade.mul(edgeSoft).mul(nearCamFade).mul(this.headlightBeamOpacityU);
    this.headlightBeamMesh = new THREE.Mesh(beamGeom, beamMat);
    this.headlightBeamMesh.visible = false;
    this.headlightBeamMesh.frustumCulled = false;
    scene.add(this.headlightBeamMesh);

    // 5. GPU-Wrapped Instanced Rain Streaks & Snowflakes (ZERO per-frame CPU matrix loops!)
    const precipSeeds = new Float32Array(PRECIP_COUNT * 3);
    for (let i = 0; i < PRECIP_COUNT; i++) {
      precipSeeds[i * 3] = Math.random();
      precipSeeds[i * 3 + 1] = Math.random();
      precipSeeds[i * 3 + 2] = Math.random();
    }

    const precipGeom = new THREE.PlaneGeometry(1, 1);
    precipGeom.setAttribute('aPrecipSeed', new THREE.InstancedBufferAttribute(precipSeeds, 3));
    this.precipMaterial = new MeshBasicNodeMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });

    const pSeed = attribute('aPrecipSeed', 'vec3');
    const pFall = mix(float(18.5), float(2.2), this.precipIsSnowU);
    const pTime = this.skyUniforms.uTime;
    const swayX = sin(pTime.mul(1.4).add(pSeed.z.mul(62.83))).mul(0.45).mul(this.precipIsSnowU);
    const wrapX = fract(pSeed.x.add(this.precipWindU.x.add(swayX).mul(pTime).div(52.0))).sub(0.5).mul(52.0);
    const wrapY = fract(pSeed.y.sub(pFall.mul(pTime).div(24.0))).mul(24.0);
    const wrapZ = fract(pSeed.z.add(this.precipWindU.y.mul(pTime).div(52.0))).sub(0.5).mul(52.0);
    const pSx = mix(float(0.022), float(0.095), this.precipIsSnowU);
    const pSy = mix(float(0.68), float(0.095), this.precipIsSnowU);
    const pCos = cos(this.precipFaceYawU);
    const pSin = sin(this.precipFaceYawU);
    const lxP = positionLocal.x.mul(pSx);
    const lyP = positionLocal.y.mul(pSy);
    const rxP = lxP.mul(pCos).add(lyP.mul(this.precipTiltU));
    const rzP = lxP.mul(pSin).negate();
    this.precipMaterial.positionNode = vec3(wrapX.add(rxP), wrapY.add(lyP), wrapZ.add(rzP));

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
    _mapSize: number,
    frustumHalf: number,
    valleyMapSize = 2048,
    valleyFrustumHalf = 320,
  ): void {
    this.shadowFrustumHalf = frustumHalf;
    this.sunLight.shadow.camera.left = -frustumHalf;
    this.sunLight.shadow.camera.right = frustumHalf;
    this.sunLight.shadow.camera.top = frustumHalf;
    this.sunLight.shadow.camera.bottom = -frustumHalf;
    this.sunLight.shadow.camera.far = Math.max(380, frustumHalf * 4.5);
    this.sunLight.shadow.camera.updateProjectionMatrix();

    // Keep shadow map allocations immutable (4096 near / 2048 valley) on WebGPU so switching
    // quality tiers never destroys live GPUTextures referenced by cached shadow bindgroups!
    this.shadowMapSize = this.sunLight.shadow.mapSize.x;

    this.useValleyCascade = valleyMapSize > 0 && valleyFrustumHalf > 0;
    this.valleySunLight.castShadow = this.useValleyCascade;
    this.valleySunLight.visible = this.useValleyCascade;
    if (this.useValleyCascade) {
      this.valleyShadowMapSize = this.valleySunLight.shadow.mapSize.x;
      this.valleyShadowFrustumHalf = valleyFrustumHalf;
      this.valleySunLight.shadow.camera.left = -valleyFrustumHalf;
      this.valleySunLight.shadow.camera.right = valleyFrustumHalf;
      this.valleySunLight.shadow.camera.top = valleyFrustumHalf;
      this.valleySunLight.shadow.camera.bottom = -valleyFrustumHalf;
      this.valleySunLight.shadow.camera.far = Math.max(1400, valleyFrustumHalf * 3.8);
      this.valleySunLight.shadow.camera.updateProjectionMatrix();
    }
  }

  public update(
    _dtSec: number,
    elapsedSec: number,
    riderLocalPos: THREE.Vector3,
    riderForward: THREE.Vector3,
    elevationM: number,
    structure: StructureType,
    weather: WeatherState,
    originElevationM?: number,
    riderRight?: THREE.Vector3,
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
    const skyGrey = Math.max(0, (overcast - 0.20) / 0.80);

    this.dayTopCol.setHex(0x1f68d4).lerp(this.overcastTopCol, skyGrey * 0.86);
    this.topColorScratch.copy(this.nightTopCol).lerp(this.dayTopCol, daylight);

    this.dayHorizonCol
      .setHex(0xbbe1fd)
      .lerp(this.overcastHorizonCol, skyGrey * 0.82)
      .lerp(this.goldenHorizonCol, golden * (1 - overcast * 0.55) * 0.72);
    this.horizonColorScratch.copy(this.nightHorizonCol).lerp(this.dayHorizonCol, daylight);

    this.sunColorScratch.copy(this.sunBaseCol).lerp(this.sunGoldenCol, golden * 0.78);

    const snowGroundMix = THREE.MathUtils.clamp((elevationM - (weather.freezingLevelM - 150)) / 400, 0, 1);
    this.groundColorScratch
      .copy(this.groundDayCol)
      .lerp(this.groundOvercastCol, skyGrey * 0.65)
      .lerp(this.groundSnowCol, snowGroundMix * 0.78)
      .lerp(this.groundNightCol, 1 - daylight);

    this.skyUniforms.uTopColor.value.copy(this.topColorScratch);
    this.skyUniforms.uHorizonColor.value.copy(this.horizonColorScratch);
    this.skyUniforms.uGroundColor.value.copy(this.groundColorScratch);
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

    // Refresh WebGPU PMREM IBL environment texture in-place at 5-minute buckets (reusing the same RenderTarget
    // prevents destroying a GPUTexture while scene bindgroups still reference it!)
    const envKey = `${Math.round(weather.timeOfDayHours * 12)}:${Math.round(overcast * 10)}:${Math.round(snowGroundMix * 4)}`;
    if (envKey !== this.lastEnvKey) {
      this.lastEnvKey = envKey;
      try {
        const opts = this.envRenderTarget ? { renderTarget: this.envRenderTarget } : undefined;
        this.envRenderTarget = this.pmremGenerator.fromScene(this.envScene, 0.02, 0.1, 100, opts);
        this.scene.environment = this.envRenderTarget.texture;
        this.scene.environmentIntensity = 0.38 + daylight * 0.44;
      } catch (err) {
        console.warn('[AlpenRide] PMREM update skipped:', err);
      }
    }

    // Crisp Swiss summer direct sunlight with realistic shadow-to-highlight contrast
    const inTunnel = structure === 'tunnel';
    const totalSunIntensity = inTunnel ? 0.04 : daylight * (3.85 - overcast * 2.45);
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

    this.hemiLight.intensity = inTunnel ? 0.18 : 0.18 + daylight * (0.56 - overcast * 0.14);
    this.hemiLight.color.copy(this.horizonColorScratch);

    // Bike headlight + soft volumetric atmospheric beam cone aligned to right-lane bike handlebars
    const laneOffX = riderRight ? riderRight.x * 0.65 : 0;
    const laneOffZ = riderRight ? riderRight.z * 0.65 : 0;
    const needHeadlight = inTunnel || daylight < 0.35;
    this.headlight.intensity = needHeadlight ? (inTunnel ? 48 : (1 - daylight) * 58) : 0;
    this.headlight.position.set(
      riderLocalPos.x + laneOffX + riderForward.x * 0.55,
      riderLocalPos.y + 0.92,
      riderLocalPos.z + laneOffZ + riderForward.z * 0.55,
    );
    this.headlight.target.position
      .set(riderLocalPos.x + laneOffX, riderLocalPos.y + 0.08, riderLocalPos.z + laneOffZ)
      .addScaledVector(riderForward, 24);
    this.headlight.target.updateMatrixWorld();

    const beamStrength = needHeadlight
      ? Math.min(
          0.085,
          (inTunnel ? 0.032 : (1 - daylight) * 0.024) +
            weather.fogDensity * 0.045 +
            Math.min(0.032, weather.precipitationMmH * 0.0035),
        )
      : 0;
    this.headlightBeamMesh.visible = beamStrength > 0.008;
    if (this.headlightBeamMesh.visible) {
      this.headlightBeamOpacityU.value = beamStrength;
      this.headlightBeamMesh.position.copy(this.headlight.position);
      this.headlightBeamMesh.lookAt(this.headlight.target.position);
    }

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

    // GPU-wrapped velocity-stretched rain streaks / swirling alpine snowflakes (0 CPU instance updates!)
    const precipIntensity = inTunnel || structure === 'gallery' ? 0 : weather.precipitationMmH;
    const isSnow = elevationM >= weather.freezingLevelM;
    if (precipIntensity > 0.05) {
      this.precipMesh.visible = true;
      this.precipOpacityU.value = Math.min(0.86, 0.3 + precipIntensity * 0.06);
      this.precipIsSnowU.value = isSnow ? 1.0 : 0.0;

      const windRad = (weather.windFromDeg * Math.PI) / 180;
      const wx = -Math.sin(windRad) * weather.windSpeedMs * 0.42;
      const wz = Math.cos(windRad) * weather.windSpeedMs * 0.42;
      this.precipWindU.value.set(wx, wz);
      this.precipFaceYawU.value = Math.atan2(riderForward.x, riderForward.z);
      this.precipTiltU.value = isSnow ? 0 : THREE.MathUtils.clamp(-wx * 0.04, -0.25, 0.25);
      this.precipMesh.position.copy(riderLocalPos);
    } else {
      this.precipMesh.visible = false;
    }
  }

  public dispose(): void {
    this.skyMesh.geometry.dispose();
    this.skyMaterial.dispose();
    if (this.envRenderTarget) this.envRenderTarget.dispose();
    this.envScene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (obj.material !== this.skyMaterial && obj.material instanceof THREE.Material) {
          obj.material.dispose();
        }
      }
    });
    this.pmremGenerator.dispose();
    this.precipMesh.geometry.dispose();
    this.precipMaterial.dispose();
    this.headlightBeamMesh.geometry.dispose();
    (this.headlightBeamMesh.material as THREE.Material).dispose();
  }
}
