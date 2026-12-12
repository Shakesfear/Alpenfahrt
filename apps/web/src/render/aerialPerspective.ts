import * as THREE from 'three';

/**
 * Shared global atmospheric scattering uniforms updated once per frame by `SkyAtmosphere`
 * and consumed by every PBR world material (terrain, 3D buildings, roads, trees, water).
 */
export interface AerialPerspectiveUniforms {
  uAtmoSunDir: { value: THREE.Vector3 };
  uAtmoSunColor: { value: THREE.Color };
  uAtmoZenithColor: { value: THREE.Color };
  uAtmoHorizonColor: { value: THREE.Color };
  uAtmoHazeDensity: { value: number };
  uAtmoValleyDensity: { value: number };
  uAtmoOriginEleM: { value: number };
  uAtmoFogTopEleM: { value: number };
  uAtmoDaylight: { value: number };
  uAtmoInTunnel: { value: number };
}

export const SHARED_AERIAL_UNIFORMS: AerialPerspectiveUniforms = {
  uAtmoSunDir: { value: new THREE.Vector3(0.5, 0.7, -0.4).normalize() },
  uAtmoSunColor: { value: new THREE.Color(0xfff4d6) },
  uAtmoZenithColor: { value: new THREE.Color(0x164e9c) },
  uAtmoHorizonColor: { value: new THREE.Color(0xb8d8f0) },
  uAtmoHazeDensity: { value: 0.000075 },
  uAtmoValleyDensity: { value: 0.00045 },
  uAtmoOriginEleM: { value: 1200 },
  uAtmoFogTopEleM: { value: 900 },
  uAtmoDaylight: { value: 1.0 },
  uAtmoInTunnel: { value: 0.0 },
};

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

/**
 * Replaces Three.js uniform `FogExp2` with physical Rayleigh + Mie alpine aerial perspective
 * and elevation-stratified valley mist (Hochnebel). Uses explicit multiplication instead of
 * `pow(0.0, ...)` for 100% D3D11/ANGLE NaN safety.
 */
const ATMO_FRAG_FOG = /* glsl */ `
{
  vec3 atmoToFrag = vAtmoWorldPos - cameraPosition;
  float atmoDist = length(atmoToFrag);
  vec3 atmoViewDir = atmoToFrag / max(atmoDist, 1e-4);

  float fragEleM = uAtmoOriginEleM + vAtmoWorldPos.y;
  float camEleM = uAtmoOriginEleM + cameraPosition.y;
  float midEleM = (fragEleM + camEleM) * 0.5;

  // 1. Rayleigh optical depth thins naturally with high alpine elevation
  float altDensity = exp(-max(0.0, midEleM - 380.0) / 5200.0);
  float rayleighT = 1.0 - exp(-atmoDist * uAtmoHazeDensity * altDensity);

  // 2. Elevation-stratified Swiss valley mist (settles below fogTopElevationM in basins)
  float belowFogTop = clamp((uAtmoFogTopEleM - (fragEleM * 0.65 + camEleM * 0.35)) / 260.0, 0.0, 1.0);
  float valleyT = 1.0 - exp(-atmoDist * uAtmoValleyDensity * belowFogTop * belowFogTop);

  float atmoMix = clamp(1.0 - (1.0 - rayleighT) * (1.0 - valleyT), 0.0, 0.92);

  // 3. Directional Mie forward scattering (warm sun-side halo, cool glacier-blue shadow valleys)
  float sunCos = clamp(dot(atmoViewDir, normalize(uAtmoSunDir)), 0.0, 1.0);
  float s2 = sunCos * sunCos;
  float mieWide = s2 * s2;
  float mieTight = mieWide * mieWide;

  vec3 distantBlue = mix(uAtmoHorizonColor, mix(uAtmoHorizonColor, uAtmoZenithColor, 0.34), smoothstep(600.0, 9000.0, atmoDist));
  vec3 scatterCol = distantBlue + uAtmoSunColor * (mieWide * 0.24 + mieTight * 0.32) * uAtmoDaylight * (1.0 - valleyT * 0.5);

  vec3 outdoorCol = mix(gl_FragColor.rgb, scatterCol, atmoMix);
  float tunnelFog = 1.0 - exp(-atmoDist * atmoDist * 0.00011);
  vec3 tunnelCol = mix(gl_FragColor.rgb, vec3(0.08, 0.09, 0.11), tunnelFog);
  gl_FragColor.rgb = mix(outdoorCol, tunnelCol, uAtmoInTunnel);
}
`;

/**
 * Injects Physical Rayleigh + Mie Aerial Perspective into any Three.js WebGL shader
 * inside an `onBeforeCompile` hook. Safe to chain with existing custom shaders.
 */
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
 * Applies Physical Rayleigh + Mie Aerial Perspective to a standard Three.js material
 * that does not already define a custom `onBeforeCompile` hook (or chains cleanly if one exists).
 */
export function applyAerialPerspectiveToMaterial(
  material: THREE.Material,
  cacheTag = 'atmo',
): void {
  const prevCompile = material.onBeforeCompile;
  const prevKey = material.customProgramCacheKey;
  material.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(material, shader, renderer);
    injectAerialPerspective(shader);
  };
  material.customProgramCacheKey = () =>
    `${prevKey ? prevKey.call(material) : material.type}-${cacheTag}-p1`;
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
  // Crisp high-alpine air on clear mornings (~0.000065) thickening softly in humid overcast
  const hazeDensity = 0.000062 + cleanCloud * 0.000095 + (1 - Math.max(0, Math.min(1, daylight))) * 0.00003;
  // Valley Hochnebel density (subtle luminous valley mist even on clear mornings, dense in fog preset)
  const valleyDensity = 0.00018 + cleanFog * 0.0048;
  return { hazeDensity, valleyDensity };
}
