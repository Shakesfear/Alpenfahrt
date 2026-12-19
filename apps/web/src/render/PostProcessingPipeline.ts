import * as THREE from 'three';
import { PostProcessing, type WebGPURenderer } from 'three/webgpu';
import {
  abs,
  clamp,
  dot,
  exp,
  float,
  floor,
  fract,
  length,
  max,
  metalness,
  mix,
  mrt,
  normalView,
  output,
  pass,
  perspectiveDepthToViewZ,
  renderOutput,
  roughness,
  screenUV,
  sin,
  smoothstep,
  step,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl';
import { ao } from 'three/examples/jsm/tsl/display/GTAONode.js';
import { denoise } from 'three/examples/jsm/tsl/display/DenoiseNode.js';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { smaa } from 'three/examples/jsm/tsl/display/SMAANode.js';
import { ssr } from 'three/examples/jsm/tsl/display/SSRNode.js';

export type GraphicsQuality = 'low' | 'medium' | 'high' | 'ultra';

export interface QualityPresetSpec {
  id: GraphicsQuality;
  label: string;
  maxDpr: number;
  shadowMapSize: number;
  shadowFrustumHalf: number;
  valleyShadowMapSize: number;
  valleyShadowFrustumHalf: number;
  usePostProcessing: boolean;
  useGtao: boolean;
  gtaoSamples: number;
  gtaoResolutionScale: number;
  gtaoBlendIntensity: number;
  useDenoise: boolean;
  useSsr: boolean;
  useBloom: boolean;
  useSmaa: boolean;
  msaaSamples: number;
}

export const GRAPHICS_QUALITY_PRESETS: Record<GraphicsQuality, QualityPresetSpec> = {
  low: {
    id: 'low',
    label: 'Low',
    maxDpr: 1.0,
    shadowMapSize: 2048,
    shadowFrustumHalf: 58,
    valleyShadowMapSize: 0,
    valleyShadowFrustumHalf: 0,
    usePostProcessing: false,
    useGtao: false,
    gtaoSamples: 0,
    gtaoResolutionScale: 0.5,
    gtaoBlendIntensity: 0,
    useDenoise: false,
    useSsr: false,
    useBloom: false,
    useSmaa: false,
    msaaSamples: 0,
  },
  medium: {
    id: 'medium',
    label: 'Med',
    maxDpr: 1.25,
    shadowMapSize: 2048,
    shadowFrustumHalf: 62,
    valleyShadowMapSize: 1024,
    valleyShadowFrustumHalf: 280,
    usePostProcessing: true,
    useGtao: true,
    gtaoSamples: 6,
    gtaoResolutionScale: 0.5,
    gtaoBlendIntensity: 0.52,
    useDenoise: false,
    useSsr: false,
    useBloom: true,
    useSmaa: false,
    msaaSamples: 2,
  },
  high: {
    id: 'high',
    label: 'High',
    maxDpr: 1.5,
    shadowMapSize: 4096,
    shadowFrustumHalf: 68,
    valleyShadowMapSize: 2048,
    valleyShadowFrustumHalf: 320,
    usePostProcessing: true,
    useGtao: true,
    gtaoSamples: 8,
    gtaoResolutionScale: 0.5,
    gtaoBlendIntensity: 0.58,
    useDenoise: false,
    useSsr: false,
    useBloom: true,
    useSmaa: true,
    msaaSamples: 4,
  },
  ultra: {
    id: 'ultra',
    label: 'Ultra',
    maxDpr: 2.0,
    shadowMapSize: 4096,
    shadowFrustumHalf: 74,
    valleyShadowMapSize: 2048,
    valleyShadowFrustumHalf: 360,
    usePostProcessing: true,
    useGtao: true,
    gtaoSamples: 12,
    gtaoResolutionScale: 0.5, // Exact 2x2 half-res prevents fractional moire & runs 2.25x faster!
    gtaoBlendIntensity: 0.62,
    useDenoise: false, // Avoids Three.js 0.174 DenoiseNode 48-fetch/px overhead & diagonal mat2 striping
    useSsr: true,
    useBloom: true,
    useSmaa: true,
    msaaSamples: 4,
  },
};

/**
 * Native WebGPU / TSL Single-Pass MRT HDR Post-Processing Pipeline:
 * Single Geometry Pass (Color + View Normal + Depth MRT) ->
 * Half-Res GTAO + Optional Poisson-Gaussian Denoise ->
 * Selective HDR Bloom (threshold 1.22, NaN/Inf safe) ->
 * Alpine Color Grading & Optical Vignette ->
 * Optional SMAA Anti-Aliasing -> AgX Tone Mapping + sRGB Output.
 */
export class PostProcessingPipeline {
  private readonly renderer: WebGPURenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;

  private postProcessing: PostProcessing | null = null;
  private scenePass: ReturnType<typeof pass> | null = null;
  private quality: GraphicsQuality = 'high';

  // Uniform-driven weather, depth-occluded god rays & tunnel eye-adaptation FX (zero pipeline rebuilds!)
  private readonly uFxTime = uniform(0.0);
  private readonly uRainLensIntensity = uniform(0.0);
  private readonly uSunScreenPos = uniform(new THREE.Vector2(0.5, 0.25));
  private readonly uSunShaftStrength = uniform(0.0);
  private readonly uExposureBoost = uniform(1.0);

  constructor(
    renderer: WebGPURenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    initialQuality: GraphicsQuality = 'high',
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.setQuality(initialQuality);
  }

  public getQuality(): GraphicsQuality {
    return this.quality;
  }

  public setQuality(quality: GraphicsQuality): void {
    this.quality = quality;
    const spec = GRAPHICS_QUALITY_PRESETS[quality];
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, spec.maxDpr));
    this.rebuild();
  }

  public resize(_width: number, _height: number): void {
    // WebGPU PostProcessing & TSL pass nodes automatically track renderer drawing buffer size
  }

  public updateAtmosphereFx(
    elapsedSec: number,
    rainLensIntensity: number,
    sunScreenX: number,
    sunScreenY: number,
    sunShaftStrength: number,
    exposureBoost = 1.0,
  ): void {
    this.uFxTime.value = elapsedSec;
    this.uRainLensIntensity.value = Math.max(0, Math.min(1, rainLensIntensity));
    this.uSunScreenPos.value.set(sunScreenX, sunScreenY);
    this.uSunShaftStrength.value = Math.max(0, Math.min(0.45, sunShaftStrength));
    this.uExposureBoost.value = Math.max(0.75, Math.min(1.65, exposureBoost));
  }

  public render(): void {
    if (!this.postProcessing) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.postProcessing.render();
  }

  private rebuild(): void {
    const spec = GRAPHICS_QUALITY_PRESETS[this.quality];

    // Allocate the single 3-target MRT scenePass ONCE and reuse it across ALL quality tiers
    // (Low, Med, High, Ultra). Keeping a single consistent 3-target MRT layout prevents Three.js
    // 0.174 WebGPU's targets[1] CreateRenderPipeline crash on Low <-> Med switches AND prevents
    // destroying live scenePass GPUTextures (Invalid TextureView) while toggling quality!
    if (!this.scenePass) {
      const sp = pass(this.scene, this.camera);
      // Include both metallic surfaces AND smooth dielectrics (wet asphalt, puddles, alpine lakes, glazing) in SSR.
      const smoothDielectric = float(1.0).sub(smoothstep(0.06, 0.24, roughness));
      const metalFactor = smoothstep(0.02, 0.35, metalness);
      const ssrMaskNode = max(metalFactor, smoothDielectric.mul(0.88)).mul(
        float(1.0).sub(smoothstep(0.24, 0.42, roughness)),
      );
      sp.setMRT(
        mrt({
          output,
          normal: normalView,
          ssrMask: ssrMaskNode,
        }),
      );
      this.scenePass = sp;
    }

    if (!this.postProcessing) {
      this.postProcessing = new PostProcessing(this.renderer);
      // Run renderOutput() (AgX tone mapping + sRGB encoding) explicitly BEFORE SMAA
      // so edge detection operates on perceptual LDR values instead of linear HDR spikes.
      this.postProcessing.outputColorTransform = false;
    }

    const scenePass = this.scenePass;
    const sceneColorTex = scenePass.getTextureNode('output');
    const sceneNormal = scenePass.getTextureNode('normal');
    const sceneSsrMask = scenePass.getTextureNode('ssrMask');

    // Guard HDR buffer against NaN/Inf before SSR, bloom, or grading
    let colorRgb: ReturnType<typeof vec3> = vec3(clamp(sceneColorTex.rgb, vec3(0.0), vec3(24.0)));

    // Low tier: zero post-processing overhead (direct passthrough while keeping 3-target MRT live)
    if (!spec.usePostProcessing) {
      colorRgb = vec3(colorRgb.add(sceneNormal.r.mul(0.0)).add(sceneSsrMask.r.mul(0.0)));
      this.postProcessing.outputNode = renderOutput(vec4(colorRgb, sceneColorTex.a));
      this.postProcessing.needsUpdate = true;
      return;
    }

    // 1. Half-resolution Ground-Truth Ambient Occlusion (4x faster than full-res!)
    if (spec.useGtao) {
      const sceneDepth = scenePass.getTextureNode('depth');
      const aoPass = ao(sceneDepth, sceneNormal, this.camera);
      aoPass.resolutionScale = spec.gtaoResolutionScale;
      aoPass.samples.value = spec.gtaoSamples;
      aoPass.radius.value = 1.25;
      aoPass.distanceExponent.value = 1.65;
      aoPass.thickness.value = 1.05;
      aoPass.distanceFallOff.value = 0.85;

      const aoTex = aoPass.getTextureNode();
      // Joint depth + normal bilateral 5-tap filter eliminates GTAO's 5x5 magic-square pattern
      // without bleeding occlusion across sharp curbs, poles, riders, or mountain ridge silhouettes!
      const aoTexel = vec2(float(1.0), float(1.0)).div(max(aoPass.resolution, vec2(float(1.0), float(1.0))));
      const nearF = float(this.camera.near);
      const farF = float(this.camera.far);
      const sampleViewDist = (sampleUv: ReturnType<typeof vec2>) =>
        float(0.0).sub(perspectiveDepthToViewZ(sceneDepth.sample(sampleUv).r, nearF, farF));
      const safeNorm = (raw: ReturnType<typeof vec3>) => raw.div(max(length(raw), float(0.0001)));

      const z0 = sampleViewDist(screenUV);
      const n0 = safeNorm(sceneNormal.sample(screenUV).xyz);
      const depthScale = max(float(0.65), z0.mul(0.04));

      const uvL = clamp(screenUV.sub(vec2(aoTexel.x, float(0.0))), vec2(0.001, 0.001), vec2(0.999, 0.999));
      const uvR = clamp(screenUV.add(vec2(aoTexel.x, float(0.0))), vec2(0.001, 0.001), vec2(0.999, 0.999));
      const uvD = clamp(screenUV.sub(vec2(float(0.0), aoTexel.y)), vec2(0.001, 0.001), vec2(0.999, 0.999));
      const uvU = clamp(screenUV.add(vec2(float(0.0), aoTexel.y)), vec2(0.001, 0.001), vec2(0.999, 0.999));

      const bilateralWeight = (sampleUv: ReturnType<typeof vec2>, spatial: number) => {
        const dz = abs(sampleViewDist(sampleUv).sub(z0)).div(depthScale);
        const wDepth = exp(dz.mul(dz).mul(-0.5));
        const nd = clamp(dot(n0, safeNorm(sceneNormal.sample(sampleUv).xyz)), 0.0, 1.0);
        const nd2 = nd.mul(nd);
        return float(spatial).mul(wDepth).mul(nd2.mul(nd2));
      };

      const wC = float(0.28);
      const wL = bilateralWeight(uvL, 0.18);
      const wR = bilateralWeight(uvR, 0.18);
      const wD = bilateralWeight(uvD, 0.18);
      const wU = bilateralWeight(uvU, 0.18);
      const wSum = max(wC.add(wL).add(wR).add(wD).add(wU), float(0.0001));
      const aoBlurred = aoTex
        .sample(screenUV)
        .r.mul(wC)
        .add(aoTex.sample(uvL).r.mul(wL))
        .add(aoTex.sample(uvR).r.mul(wR))
        .add(aoTex.sample(uvD).r.mul(wD))
        .add(aoTex.sample(uvU).r.mul(wU))
        .div(wSum);

      const aoRaw = spec.useDenoise
        ? denoise(aoTex, sceneDepth, sceneNormal, this.camera).r
        : aoBlurred;

      // Fade screen-space GTAO smoothly to 0 beyond 38..95m where 24-bit depth quantization causes
      // periodic vertical banding across distant forests, valley towns, and mountain ridges!
      const linearDistM = z0;
      const aoDistFade = float(1.0).sub(smoothstep(38.0, 95.0, linearDistM));
      const aoFactor = mix(
        float(1.0),
        clamp(aoRaw, 0.30, 1.0),
        float(spec.gtaoBlendIntensity).mul(aoDistFade),
      );
      colorRgb = vec3(colorRgb.mul(aoFactor));

      // 1b. Ultra-Only Half-Res Screen-Space Reflections on Alpine Lakes & Wet Rain Puddles
      if (spec.useSsr) {
        const ssrPass = ssr(sceneColorTex, sceneDepth, sceneNormal, sceneSsrMask, this.camera);
        ssrPass.resolutionScale = 0.5;
        ssrPass.maxDistance.value = 180.0;
        ssrPass.thickness.value = 0.35;
        ssrPass.opacity.value = 0.58;
        const ssrCol = clamp(ssrPass.rgb, vec3(0.0), vec3(12.0));
        const ssrAlpha = clamp(ssrPass.a, 0.0, 0.62);
        colorRgb = vec3(mix(colorRgb, ssrCol, ssrAlpha));
      } else {
        // Keep the 3rd MRT target live on Med/High so PassNode doesn't prune it
        colorRgb = vec3(colorRgb.add(sceneSsrMask.r.mul(0.0)));
      }
    } else {
      colorRgb = vec3(colorRgb.add(sceneNormal.r.mul(0.0)).add(sceneSsrMask.r.mul(0.0)));
    }

    // 2. Selective HDR Bloom (only glints > 1.22 luminance: wet sun reflections, reflectors, tunnel lamps)
    if (spec.useBloom) {
      const bloomPass = bloom(vec4(colorRgb, float(1.0)), 0.22, 0.42, 1.22);
      colorRgb = vec3(colorRgb.add(bloomPass.rgb));
    }

    // 2b. Depth-Occluded Volumetric Crepuscular Sun Shafts (6-tap radial sky visibility march!)
    const godRayDepth = scenePass.getTextureNode('depth');
    const toSun = screenUV.sub(this.uSunScreenPos);
    const aspectDelta = vec2(toSun.x.mul(1.65), toSun.y);
    const sunDist = length(aspectDelta);
    const rayDir = aspectDelta.div(max(sunDist, float(0.025)));
    const shaftFalloff = clamp(float(1.0).sub(sunDist.mul(1.08)), 0.0, 1.0);
    const shaftFalloff3 = shaftFalloff.mul(shaftFalloff).mul(shaftFalloff);

    // Sample depth along 6 jittered points toward the sun to occlude rays cleanly behind Alpine peaks & chalets
    const rayJitter = fract(sin(dot(screenUV.mul(vec2(1280.0, 720.0)), vec2(12.9898, 78.233))).mul(43758.5453)).sub(0.5);
    const stepVec = this.uSunScreenPos.sub(screenUV).mul(0.14);
    const uv1 = clamp(screenUV.add(stepVec.mul(float(1.0).add(rayJitter.mul(0.75)))), vec2(0.01, 0.01), vec2(0.99, 0.99));
    const uv2 = clamp(screenUV.add(stepVec.mul(float(2.0).add(rayJitter.mul(0.75)))), vec2(0.01, 0.01), vec2(0.99, 0.99));
    const uv3 = clamp(screenUV.add(stepVec.mul(float(3.0).add(rayJitter.mul(0.75)))), vec2(0.01, 0.01), vec2(0.99, 0.99));
    const uv4 = clamp(screenUV.add(stepVec.mul(float(4.0).add(rayJitter.mul(0.75)))), vec2(0.01, 0.01), vec2(0.99, 0.99));
    const uv5 = clamp(screenUV.add(stepVec.mul(float(5.0).add(rayJitter.mul(0.75)))), vec2(0.01, 0.01), vec2(0.99, 0.99));
    const uv6 = clamp(screenUV.add(stepVec.mul(float(6.0).add(rayJitter.mul(0.75)))), vec2(0.01, 0.01), vec2(0.99, 0.99));
    const skyVis = step(0.995, godRayDepth.sample(uv1).r)
      .add(step(0.995, godRayDepth.sample(uv2).r))
      .add(step(0.995, godRayDepth.sample(uv3).r))
      .add(step(0.995, godRayDepth.sample(uv4).r))
      .add(step(0.995, godRayDepth.sample(uv5).r))
      .add(step(0.995, godRayDepth.sample(uv6).r))
      .div(6.0);

    const rayBandA = sin(rayDir.x.mul(7.5).add(rayDir.y.mul(5.8))).mul(0.5).add(0.5);
    const rayBandB = sin(rayDir.x.mul(13.0).sub(rayDir.y.mul(9.6))).mul(0.5).add(0.5);
    const rayPattern = float(0.68).add(rayBandA.mul(0.18)).add(rayBandB.mul(0.14));
    const sunShaftGlow = shaftFalloff3
      .mul(rayPattern)
      .mul(float(0.14).add(skyVis.mul(0.86)))
      .mul(this.uSunShaftStrength);
    colorRgb = vec3(colorRgb.add(vec3(1.0, 0.80, 0.48).mul(sunShaftGlow)));

    // 2c. Tunnel Exit Eye Exposure Adaptation (brief bright glare bloom when exiting dark tunnels!)
    colorRgb = vec3(colorRgb.mul(this.uExposureBoost));

    // 2d. Screen-Space Refractive Raindrop Lens Droplets (real UV scene displacement + subtle Fresnel rim!)
    const dropUv1 = vec2(
      screenUV.x.mul(16.0),
      screenUV.y.mul(8.5).sub(this.uFxTime.mul(0.32)),
    );
    const cell1 = floor(dropUv1);
    const local1 = fract(dropUv1).sub(vec2(0.5, 0.5));
    const hash1 = fract(sin(dot(cell1, vec2(127.1, 311.7))).mul(43758.5453));
    const dropActive1 = step(0.76, hash1);
    const dropOffset1 = vec2(
      fract(hash1.mul(17.3)).sub(0.5).mul(0.45),
      fract(hash1.mul(31.7)).sub(0.5).mul(0.35),
    );
    const dVec1 = vec2(local1.x.sub(dropOffset1.x), local1.y.sub(dropOffset1.y).mul(0.58));
    const d1 = length(dVec1);
    const dropBody1 = float(1.0).sub(smoothstep(0.03, 0.14, d1));
    const dropRim1 = smoothstep(0.07, 0.125, d1).mul(float(1.0).sub(smoothstep(0.125, 0.16, d1)));
    const dropMask = dropActive1.mul(dropBody1).mul(this.uRainLensIntensity);
    const refractUv = clamp(
      screenUV.sub(dVec1.mul(0.075).mul(dropMask)),
      vec2(0.002, 0.002),
      vec2(0.998, 0.998),
    );
    const refractedCol = clamp(sceneColorTex.sample(refractUv).rgb, vec3(0.0), vec3(24.0)).mul(this.uExposureBoost);
    colorRgb = vec3(mix(colorRgb, refractedCol.mul(1.04), dropMask.mul(0.82)));
    const rainRimGlint = dropActive1.mul(dropRim1.mul(0.12)).mul(this.uRainLensIntensity);
    colorRgb = vec3(colorRgb.add(vec3(0.88, 0.94, 1.0).mul(rainRimGlint)));

    // 3. Subtle photographic Alpine color richness, daylight split tone & gentle optical vignette
    const luma = dot(colorRgb, vec3(0.2126, 0.7152, 0.0722));
    colorRgb = vec3(mix(vec3(luma), colorRgb, float(1.07)));
    const splitTint = mix(vec3(0.975, 0.992, 1.025), vec3(1.018, 1.005, 0.985), smoothstep(0.18, 0.85, luma));
    colorRgb = vec3(max(vec3(0.0), colorRgb.mul(splitTint)));

    const centered = screenUV.sub(vec2(0.5, 0.5));
    const vig = clamp(float(1.0).sub(dot(centered, centered).mul(0.28)), 0.78, 1.0);
    colorRgb = vec3(colorRgb.mul(vig));

    const ldrNode = renderOutput(vec4(colorRgb, sceneColorTex.a));
    this.postProcessing.outputNode = spec.useSmaa ? smaa(ldrNode) : ldrNode;
    this.postProcessing.needsUpdate = true;
  }

  private disposePipeline(): void {
    if (this.postProcessing) {
      try {
        this.postProcessing.dispose();
      } catch {
        // Ignore Three.js 0.174 teardown race
      }
      this.postProcessing = null;
    }
    this.scenePass = null;
  }

  public dispose(): void {
    this.disposePipeline();
  }
}
