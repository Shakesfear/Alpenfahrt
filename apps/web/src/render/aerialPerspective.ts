import * as THREE from 'three';
import {
  cameraPosition,
  clamp,
  dot,
  exp,
  float,
  fog,
  length,
  max,
  mix,
  normalize,
  positionWorld,
  smoothstep,
  uniform,
  vec3,
} from 'three/tsl';

/**
 * Shared global atmospheric scattering uniforms updated once per frame by `SkyAtmosphere`
 * and consumed natively by WebGPU/TSL `scene.fogNode` and foliage/terrain shaders.
 * Every entry is a TSL `UniformNode` that ALSO exposes `.value` for zero-cost JS updates.
 */
export const SHARED_AERIAL_UNIFORMS = {
  uAtmoSunDir: uniform(new THREE.Vector3(0.5, 0.7, -0.4).normalize()),
  uAtmoSunColor: uniform(new THREE.Color(0xfff4d6)),
  uAtmoZenithColor: uniform(new THREE.Color(0x164e9c)),
  uAtmoHorizonColor: uniform(new THREE.Color(0xb8d8f0)),
  uAtmoHazeDensity: uniform(0.000075),
  uAtmoValleyDensity: uniform(0.00045),
  uAtmoOriginEleM: uniform(1200.0),
  uAtmoFogTopEleM: uniform(900.0),
  uAtmoDaylight: uniform(1.0),
  uAtmoInTunnel: uniform(0.0),
};

export type AerialPerspectiveUniforms = typeof SHARED_AERIAL_UNIFORMS;

/**
 * Creates a native WebGPU / TSL `FogNode` (`scene.fogNode`) implementing physical
 * Rayleigh + Mie alpine aerial perspective, elevation-stratified Swiss valley mist
 * (Hochnebel), and tunnel fog across EVERY material in the scene in one place.
 *
 * Uses explicit products (`s2 * s2`) instead of `pow(0, x)` for 100% WGSL & D3D11 NaN safety.
 */
export function createAlpineAerialFogNode() {
  const toFrag = positionWorld.sub(cameraPosition);
  const dist = length(toFrag);
  const viewDir = toFrag.div(max(dist, float(0.0001)));

  const fragEleM = SHARED_AERIAL_UNIFORMS.uAtmoOriginEleM.add(positionWorld.y);
  const camEleM = SHARED_AERIAL_UNIFORMS.uAtmoOriginEleM.add(cameraPosition.y);
  const midEleM = fragEleM.add(camEleM).mul(0.5);

  // 1. Rayleigh optical depth thins naturally with high alpine elevation
  const altDensity = exp(max(float(0.0), midEleM.sub(380.0)).div(5200.0).negate());
  const rayleighT = float(1.0).sub(
    exp(dist.mul(SHARED_AERIAL_UNIFORMS.uAtmoHazeDensity).mul(altDensity).negate()),
  );

  // 2. Elevation-stratified Swiss valley mist (settles below fogTopElevationM in basins)
  const belowFogTop = clamp(
    SHARED_AERIAL_UNIFORMS.uAtmoFogTopEleM
      .sub(fragEleM.mul(0.65).add(camEleM.mul(0.35)))
      .div(260.0),
    0.0,
    1.0,
  );
  const valleyT = float(1.0).sub(
    exp(
      dist
        .mul(SHARED_AERIAL_UNIFORMS.uAtmoValleyDensity)
        .mul(belowFogTop)
        .mul(belowFogTop)
        .negate(),
    ),
  );

  const outdoorFactor = clamp(
    float(1.0).sub(float(1.0).sub(rayleighT).mul(float(1.0).sub(valleyT))),
    0.0,
    0.985,
  );

  // 3. Directional Mie forward scattering (warm sun-side halo, cool glacier-blue shadow valleys)
  const sunCos = clamp(dot(viewDir, normalize(SHARED_AERIAL_UNIFORMS.uAtmoSunDir)), 0.0, 1.0);
  const s2 = sunCos.mul(sunCos);
  const mieWide = s2.mul(s2);
  const mieTight = mieWide.mul(mieWide);

  const distantBlue = mix(
    SHARED_AERIAL_UNIFORMS.uAtmoHorizonColor,
    mix(
      SHARED_AERIAL_UNIFORMS.uAtmoHorizonColor,
      SHARED_AERIAL_UNIFORMS.uAtmoZenithColor,
      0.14,
    ),
    smoothstep(600.0, 9000.0, dist),
  );
  const scatterCol = distantBlue.add(
    SHARED_AERIAL_UNIFORMS.uAtmoSunColor
      .mul(mieWide.mul(0.24).add(mieTight.mul(0.32)))
      .mul(SHARED_AERIAL_UNIFORMS.uAtmoDaylight)
      .mul(float(1.0).sub(valleyT.mul(0.5))),
  );

  const tunnelFactor = float(1.0).sub(exp(dist.mul(dist).mul(0.00011).negate()));
  const finalFactor = mix(outdoorFactor, tunnelFactor, SHARED_AERIAL_UNIFORMS.uAtmoInTunnel);
  const finalColor = mix(scatterCol, vec3(0.08, 0.09, 0.11), SHARED_AERIAL_UNIFORMS.uAtmoInTunnel);

  return fog(finalColor, finalFactor);
}

// Legacy GLSL helpers retained for backward compatibility with existing unit tests & non-node materials
const ATMO_VERT_COMMON = /* glsl */ `
#include <common>
varying vec3 vAtmoWorldPos;
`;

const ATMO_VERT_BEGIN = /* glsl */ `
#include <begin_vertex>
#ifdef USE_INSTANCING
  vAtmoWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
  vAtmoWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif
`;

const ATMO_FRAG_COMMON = /* glsl */ `
#include <common>
uniform vec3 uAtmoSunDir;
uniform vec3 uAtmoSunColor;
uniform vec3 uAtmoZenithColor;
uniform vec3 uAtmoHorizonColor;
uniform float uAtmoHazeDensity;
uniform float uAtmoValleyDensity;
uniform float uAtmoOriginEleM;
uniform float uAtmoFogTopEleM;
uniform float uAtmoDaylight;
uniform float uAtmoInTunnel;
varying vec3 vAtmoWorldPos;
`;

const ATMO_FRAG_FOG = /* glsl */ `
{
  vec3 atmoToFrag = vAtmoWorldPos - cameraPosition;
  float atmoDist = length(atmoToFrag);
  vec3 atmoViewDir = atmoToFrag / max(atmoDist, 1e-4);

  float fragEleM = uAtmoOriginEleM + vAtmoWorldPos.y;
  float camEleM = uAtmoOriginEleM + cameraPosition.y;
  float midEleM = (fragEleM + camEleM) * 0.5;

  float altDensity = exp(-max(0.0, midEleM - 380.0) / 5200.0);
  float rayleighT = 1.0 - exp(-atmoDist * uAtmoHazeDensity * altDensity);

  float belowFogTop = clamp((uAtmoFogTopEleM - (fragEleM * 0.65 + camEleM * 0.35)) / 260.0, 0.0, 1.0);
  float valleyT = 1.0 - exp(-atmoDist * uAtmoValleyDensity * belowFogTop * belowFogTop);

  float atmoMix = clamp(1.0 - (1.0 - rayleighT) * (1.0 - valleyT), 0.0, 0.985);

  float sunCos = clamp(dot(atmoViewDir, normalize(uAtmoSunDir)), 0.0, 1.0);
  float s2 = sunCos * sunCos;
  float mieWide = s2 * s2;
  float mieTight = mieWide * mieWide;

  vec3 distantBlue = mix(uAtmoHorizonColor, mix(uAtmoHorizonColor, uAtmoZenithColor, 0.14), smoothstep(600.0, 9000.0, atmoDist));
  vec3 scatterCol = distantBlue + uAtmoSunColor * (mieWide * 0.24 + mieTight * 0.32) * uAtmoDaylight * (1.0 - valleyT * 0.5);

  vec3 outdoorCol = mix(gl_FragColor.rgb, scatterCol, atmoMix);
  float tunnelFog = 1.0 - exp(-atmoDist * atmoDist * 0.00011);
  vec3 tunnelCol = mix(gl_FragColor.rgb, vec3(0.08, 0.09, 0.11), tunnelFog);
  gl_FragColor.rgb = mix(outdoorCol, tunnelCol, uAtmoInTunnel);
}
`;

export function injectAerialPerspective(shader: THREE.WebGLProgramParametersWithUniforms): void {
  shader.uniforms['uAtmoSunDir'] = SHARED_AERIAL_UNIFORMS.uAtmoSunDir;
  shader.uniforms['uAtmoSunColor'] = SHARED_AERIAL_UNIFORMS.uAtmoSunColor;
  shader.uniforms['uAtmoZenithColor'] = SHARED_AERIAL_UNIFORMS.uAtmoZenithColor;
  shader.uniforms['uAtmoHorizonColor'] = SHARED_AERIAL_UNIFORMS.uAtmoHorizonColor;
  shader.uniforms['uAtmoHazeDensity'] = SHARED_AERIAL_UNIFORMS.uAtmoHazeDensity;
  shader.uniforms['uAtmoValleyDensity'] = SHARED_AERIAL_UNIFORMS.uAtmoValleyDensity;
  shader.uniforms['uAtmoOriginEleM'] = SHARED_AERIAL_UNIFORMS.uAtmoOriginEleM;
  shader.uniforms['uAtmoFogTopEleM'] = SHARED_AERIAL_UNIFORMS.uAtmoFogTopEleM;
  shader.uniforms['uAtmoDaylight'] = SHARED_AERIAL_UNIFORMS.uAtmoDaylight;
  shader.uniforms['uAtmoInTunnel'] = SHARED_AERIAL_UNIFORMS.uAtmoInTunnel;

  if (!shader.vertexShader.includes('vAtmoWorldPos')) {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', ATMO_VERT_COMMON)
      .replace('#include <begin_vertex>', ATMO_VERT_BEGIN);
  }
  if (!shader.fragmentShader.includes('uAtmoSunDir')) {
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', ATMO_FRAG_COMMON)
      .replace('#include <fog_fragment>', ATMO_FRAG_FOG);
  }
}

/**
 * Under WebGPU (`scene.fogNode = createAlpineAerialFogNode()`), every material with `fog = true`
 * automatically receives Rayleigh + Mie aerial perspective globally with zero per-material patches.
 */
export function applyAerialPerspectiveToMaterial(
  material: THREE.Material,
  _cacheTag = 'atmo',
): void {
  if ('fog' in material) {
    (material as THREE.Material & { fog: boolean }).fog = true;
  }
}

/**
 * Computes pure atmospheric scattering parameters from sun elevation, cloud cover,
 * and weather fog density (unit-testable helper used by `SkyAtmosphere.update`).
 */
export function computeAerialPerspectiveParams(
  daylight: number,
  cloudCover: number,
  fogDensity: number,
): { hazeDensity: number; valleyDensity: number } {
  const cleanCloud = Math.max(0, Math.min(1, cloudCover));
  const cleanFog = Math.max(0, Math.min(1, fogDensity));
  const hazeDensity = 0.000062 + cleanCloud * 0.000095 + (1 - Math.max(0, Math.min(1, daylight))) * 0.00003;
  const valleyDensity = 0.00018 + cleanFog * 0.0048;
  return { hazeDensity, valleyDensity };
}
