import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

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
  gtaoBlendIntensity: number;
  useBloom: boolean;
  useSmaa: boolean;
  msaaSamples: number;
}

export const GRAPHICS_QUALITY_PRESETS: Record<GraphicsQuality, QualityPresetSpec> = {
  low: {
    id: 'low',
    label: 'Low',
    maxDpr: 1.0,
    shadowMapSize: 1024,
    shadowFrustumHalf: 58,
    valleyShadowMapSize: 0,
    valleyShadowFrustumHalf: 0,
    usePostProcessing: false,
    useGtao: false,
    gtaoSamples: 0,
    gtaoBlendIntensity: 0,
    useBloom: false,
    useSmaa: false,
    msaaSamples: 0,
  },
  medium: {
    id: 'medium',
    label: 'Med',
    maxDpr: 1.5,
    shadowMapSize: 2048,
    shadowFrustumHalf: 62,
    valleyShadowMapSize: 1024,
    valleyShadowFrustumHalf: 620,
    usePostProcessing: true,
    useGtao: true,
    gtaoSamples: 8,
    gtaoBlendIntensity: 0.72,
    useBloom: true,
    useSmaa: false,
    msaaSamples: 2,
  },
  high: {
    id: 'high',
    label: 'High',
    maxDpr: 2.0,
    shadowMapSize: 4096,
    shadowFrustumHalf: 72,
    valleyShadowMapSize: 2048,
    valleyShadowFrustumHalf: 780,
    usePostProcessing: true,
    useGtao: true,
    gtaoSamples: 12,
    gtaoBlendIntensity: 0.82,
    useBloom: true,
    useSmaa: true,
    msaaSamples: 4,
  },
  ultra: {
    id: 'ultra',
    label: 'Ultra',
    maxDpr: 2.0,
    shadowMapSize: 4096,
    shadowFrustumHalf: 88,
    valleyShadowMapSize: 2048,
    valleyShadowFrustumHalf: 960,
    usePostProcessing: true,
    useGtao: true,
    gtaoSamples: 16,
    gtaoBlendIntensity: 0.88,
    useBloom: true,
    useSmaa: true,
    msaaSamples: 4,
  },
};

/** Subtle photographic alpine color grading + micro-contrast + gentle vignette */
const AlpineGradeShader = {
  name: 'AlpineGradeShader',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    uSaturation: { value: 1.09 },
    uContrast: { value: 1.06 },
    uVignette: { value: 0.14 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uSaturation;
    uniform float uContrast;
    uniform float uVignette;
    varying vec2 vUv;

    void main() {
      vec4 tex = texture2D(tDiffuse, vUv);
      vec3 col = tex.rgb;

      // Subtle filmic S-curve micro-contrast around mid-grey
      col = (col - 0.5) * uContrast + 0.5;
      col = max(col, vec3(0.0));

      // Gentle luminance-preserving alpine color richness
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, uSaturation);

      // Subtle cool-shadow / warm-highlight alpine daylight split tone
      vec3 shadowTint = vec3(0.97, 0.99, 1.03);
      vec3 highlightTint = vec3(1.02, 1.005, 0.985);
      col *= mix(shadowTint, highlightTint, smoothstep(0.18, 0.85, luma));

      // Gentle optical lens vignette
      vec2 centered = vUv - 0.5;
      float vig = 1.0 - dot(centered, centered) * uVignette * 2.2;
      col *= clamp(vig, 0.75, 1.0);

      gl_FragColor = vec4(col, tex.a);
    }
  `,
};

/**
 * Production HDR Post-Processing Pipeline:
 * RenderPass (HalfFloat HDR) -> GTAOPass (Ground-Truth Contact AO) ->
 * UnrealBloomPass (Selective HDR glints) -> OutputPass (AgX Tone Mapping + sRGB) ->
 * AlpineGradePass -> SMAAPass (crisp edge & foliage anti-aliasing).
 */
export class PostProcessingPipeline {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;

  private composer: EffectComposer | null = null;
  private renderTarget: THREE.WebGLRenderTarget | null = null;
  private gtaoPass: GTAOPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private gradePass: ShaderPass | null = null;
  private smaaPass: SMAAPass | null = null;

  private quality: GraphicsQuality = 'high';
  private width = 1280;
  private height = 720;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    initialQuality: GraphicsQuality = 'high',
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    const size = renderer.getSize(new THREE.Vector2());
    this.width = Math.max(1, Math.round(size.x));
    this.height = Math.max(1, Math.round(size.y));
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

  public resize(width: number, height: number): void {
    this.width = Math.max(1, Math.round(width));
    this.height = Math.max(1, Math.round(height));
    const dpr = this.renderer.getPixelRatio();
    if (this.composer) {
      this.composer.setPixelRatio(dpr);
      this.composer.setSize(this.width, this.height);
    }
    if (this.gtaoPass) {
      this.gtaoPass.setSize(this.width, this.height);
    }
    if (this.bloomPass) {
      this.bloomPass.setSize(this.width, this.height);
    }
    if (this.smaaPass) {
      this.smaaPass.setSize(Math.round(this.width * dpr), Math.round(this.height * dpr));
    }
  }

  public render(): void {
    const spec = GRAPHICS_QUALITY_PRESETS[this.quality];
    if (!spec.usePostProcessing || !this.composer) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.composer.render();
  }

  private rebuild(): void {
    this.disposeComposer();

    const spec = GRAPHICS_QUALITY_PRESETS[this.quality];
    if (!spec.usePostProcessing) return;

    const dpr = this.renderer.getPixelRatio();
    const rtW = Math.max(1, Math.round(this.width * dpr));
    const rtH = Math.max(1, Math.round(this.height * dpr));

    this.renderTarget = new THREE.WebGLRenderTarget(rtW, rtH, {
      type: THREE.HalfFloatType,
      samples: spec.msaaSamples,
    });

    const composer = new EffectComposer(this.renderer, this.renderTarget);
    composer.setPixelRatio(dpr);
    composer.setSize(this.width, this.height);

    // 1. Base HDR Scene Pass
    composer.addPass(new RenderPass(this.scene, this.camera));

    // 2. Ground-Truth Ambient Occlusion (crisp contact shadows under buildings, tires, rocks)
    if (spec.useGtao) {
      const gtao = new GTAOPass(this.scene, this.camera, this.width, this.height);
      gtao.output = GTAOPass.OUTPUT.Default;
      gtao.blendIntensity = spec.gtaoBlendIntensity;
      gtao.updateGtaoMaterial({
        radius: 1.35,
        distanceExponent: 1.65,
        thickness: 1.1,
        scale: 1.0,
        samples: spec.gtaoSamples,
        distanceFallOff: 0.85,
      });
      gtao.updatePdMaterial({
        lumaPhi: 8,
        depthPhi: 1.8,
        normalPhi: 3.0,
        radius: 3.5,
        radiusExponent: 1.5,
        rings: 2,
        samples: 8,
      });
      composer.addPass(gtao);
      this.gtaoPass = gtao;
    }

    // 3. Selective HDR Bloom (only glints > 1.18 luminance: wet puddles, sun, luminaires, reflectors)
    if (spec.useBloom) {
      const bloom = new UnrealBloomPass(
        new THREE.Vector2(this.width, this.height),
        0.24, // subtle strength
        0.45, // soft radius
        1.18, // HDR threshold — never washes out daytime foliage/sky
      );
      // Guard HighPass filter against NaN/Inf pixels so mipmap blur can NEVER spread black squares
      bloom.materialHighPassFilter.fragmentShader =
        bloom.materialHighPassFilter.fragmentShader.replace(
          'vec4 texel = texture2D( tDiffuse, vUv );',
          `vec4 texel = texture2D( tDiffuse, vUv );
          if (any(isnan(texel.rgb)) || any(isinf(texel.rgb))) texel.rgb = vec3(0.0);
          texel.rgb = clamp(texel.rgb, vec3(0.0), vec3(24.0));`,
        );
      bloom.materialHighPassFilter.needsUpdate = true;
      composer.addPass(bloom);
      this.bloomPass = bloom;
    }

    // 4. AgX Tone Mapping + Linear->sRGB OutputPass
    composer.addPass(new OutputPass());

    // 5. Subtle Alpine Color Grading & Vignette
    const grade = new ShaderPass(AlpineGradeShader);
    composer.addPass(grade);
    this.gradePass = grade;

    // 6. Subpixel Morphological Anti-Aliasing (eliminates pine needle & guardrail shimmer)
    if (spec.useSmaa) {
      const smaa = new SMAAPass(rtW, rtH);
      composer.addPass(smaa);
      this.smaaPass = smaa;
    }

    this.composer = composer;
  }

  private disposeComposer(): void {
    if (this.gtaoPass) {
      this.gtaoPass.dispose();
      this.gtaoPass = null;
    }
    if (this.bloomPass) {
      this.bloomPass.dispose();
      this.bloomPass = null;
    }
    if (this.gradePass) {
      this.gradePass.dispose();
      this.gradePass = null;
    }
    if (this.smaaPass) {
      this.smaaPass.dispose();
      this.smaaPass = null;
    }
    if (this.composer) {
      this.composer.dispose();
      this.composer = null;
    }
    if (this.renderTarget) {
      this.renderTarget.dispose();
      this.renderTarget = null;
    }
  }

  public dispose(): void {
    this.disposeComposer();
  }
}
