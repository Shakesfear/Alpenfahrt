import { describe, expect, it } from 'vitest';
import {
  computeAerialPerspectiveParams,
  injectAerialPerspective,
} from './aerialPerspective.js';
import type * as THREE from 'three';

describe('aerialPerspective (Phase P1)', () => {
  it('computes monotonically increasing haze & valley mist with cloud cover and fog', () => {
    const clear = computeAerialPerspectiveParams(1.0, 0.1, 0.0);
    const overcast = computeAerialPerspectiveParams(1.0, 0.9, 0.0);
    const foggy = computeAerialPerspectiveParams(1.0, 0.5, 0.8);

    expect(overcast.hazeDensity).toBeGreaterThan(clear.hazeDensity);
    expect(foggy.valleyDensity).toBeGreaterThan(clear.valleyDensity * 5);
  });

  it('injects Rayleigh/Mie GLSL uniforms and fog replacement cleanly without pow(0,x)', () => {
    const fakeShader = {
      uniforms: {} as Record<string, THREE.IUniform>,
      vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
      fragmentShader: '#include <common>\nvoid main() {\n#include <fog_fragment>\n}',
    } as unknown as THREE.WebGLProgramParametersWithUniforms;

    injectAerialPerspective(fakeShader);

    expect(fakeShader.uniforms['uAtmoSunDir']).toBeDefined();
    expect(fakeShader.uniforms['uAtmoHazeDensity']).toBeDefined();
    expect(fakeShader.vertexShader).toContain('vAtmoWorldPos');
    expect(fakeShader.fragmentShader).toContain('uAtmoSunDir');
    expect(fakeShader.fragmentShader).not.toContain('#include <fog_fragment>');
    // Ensure NaN-safe D3D11/ANGLE multiplication instead of pow()
    expect(fakeShader.fragmentShader).not.toContain('pow(');
  });
});
