import { describe, expect, it } from 'vitest';
import { GRAPHICS_QUALITY_PRESETS, type GraphicsQuality } from './PostProcessingPipeline.js';

describe('Phase R3 Graphics Quality Presets & GPU Budgets', () => {
  it('scales DPR, shadow resolution, and post-processing progressively across Low -> Ultra', () => {
    const order: GraphicsQuality[] = ['low', 'medium', 'high', 'ultra'];
    const specs = order.map((q) => GRAPHICS_QUALITY_PRESETS[q]);

    expect(specs[0]!.usePostProcessing).toBe(false);
    expect(specs[1]!.useGtao).toBe(true);
    expect(specs[2]!.useSmaa).toBe(true);
    expect(specs[2]!.shadowMapSize).toBeGreaterThanOrEqual(2048);
    expect(specs[3]!.shadowMapSize).toBeGreaterThanOrEqual(2048);
    expect(specs[3]!.gtaoSamples).toBeGreaterThan(specs[2]!.gtaoSamples);

    for (let i = 1; i < specs.length; i++) {
      expect(specs[i]!.shadowMapSize).toBeGreaterThanOrEqual(specs[i - 1]!.shadowMapSize);
      expect(specs[i]!.shadowFrustumHalf).toBeGreaterThanOrEqual(specs[i - 1]!.shadowFrustumHalf);
      expect(specs[i]!.maxDpr).toBeGreaterThanOrEqual(specs[i - 1]!.maxDpr);
    }
  });
});
