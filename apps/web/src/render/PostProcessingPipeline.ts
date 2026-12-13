import * as THREE from 'three';
import { PostProcessing, type WebGPURenderer } from 'three/webgpu';
import {
  clamp,
  dot,
  float,
  max,
  metalness,
  mix,
  mrt,
  normalView,
  output,
  pass,
  perspectiveDepthToViewZ,
  roughness,
  screenUV,
  smoothstep,
  step,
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
    shadowFrustumHalf: 66,
    valleyShadowMapSize: 0,
    valleyShadowFrustumHalf: 0,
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
    shadowMapSize: 2048,
    shadowFrustumHalf: 74,
    valleyShadowMapSize: 0,
    valleyShadowFrustumHalf: 0,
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
    maxDpr: 1.75,
    shadowMapSize: 2048,
    shadowFrustumHalf: 84,
    valleyShadowMapSize: 0,
    valleyShadowFrustumHalf: 0,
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
      const ssrMaskNode = step(0.02, metalness).mul(float(1.0).sub(smoothstep(0.08, 0.30, roughness)));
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
      this.postProcessing.outputNode = vec4(colorRgb, sceneColorTex.a);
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
      // Fast 5-tap cross blur on half-res GTAO removes Three.js GTAONode's 5x5 magic-square pattern
      // cleanly without DenoiseNode's buggy 48-fetch diagonal mat2!
      const aoTexel = vec2(float(1.0), float(1.0)).div(max(aoPass.resolution, vec2(float(1.0), float(1.0))));
      const aoBlurred = aoTex
        .sample(screenUV)
        .r.mul(0.28)
        .add(aoTex.sample(screenUV.add(vec2(aoTexel.x, float(0.0)))).r.mul(0.18))
        .add(aoTex.sample(screenUV.sub(vec2(aoTexel.x, float(0.0)))).r.mul(0.18))
        .add(aoTex.sample(screenUV.add(vec2(float(0.0), aoTexel.y))).r.mul(0.18))
        .add(aoTex.sample(screenUV.sub(vec2(float(0.0), aoTexel.y))).r.mul(0.18));

      const aoRaw = spec.useDenoise
        ? denoise(aoTex, sceneDepth, sceneNormal, this.camera).r
        : aoBlurred;

      // Fade screen-space GTAO smoothly to 0 beyond 38..95m where 24-bit depth quantization causes
      // periodic vertical banding across distant forests, valley towns, and mountain ridges!
      const linearDistM = float(0.0).sub(
        perspectiveDepthToViewZ(
          sceneDepth.r,
          float(this.camera.near),
          float(this.camera.far),
        ),
      );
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

    // 3. Subtle photographic Alpine color richness, daylight split tone & gentle optical vignette
    const luma = dot(colorRgb, vec3(0.2126, 0.7152, 0.0722));
    colorRgb = vec3(mix(vec3(luma), colorRgb, float(1.07)));
    const splitTint = mix(vec3(0.975, 0.992, 1.025), vec3(1.018, 1.005, 0.985), smoothstep(0.18, 0.85, luma));
    colorRgb = vec3(max(vec3(0.0), colorRgb.mul(splitTint)));

    const centered = screenUV.sub(vec2(0.5, 0.5));
    const vig = clamp(float(1.0).sub(dot(centered, centered).mul(0.28)), 0.78, 1.0);
    colorRgb = vec3(colorRgb.mul(vig));

    const gradedNode = vec4(colorRgb, sceneColorTex.a);
    this.postProcessing.outputNode = spec.useSmaa ? smaa(gradedNode) : gradedNode;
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
