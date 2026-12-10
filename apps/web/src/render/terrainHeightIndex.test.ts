import { describe, expect, it } from 'vitest';
import { TileHeightIndex } from './terrainHeightIndex.js';

describe('TileHeightIndex (O(1) Terrain Height Sampling for Grounded Foliage)', () => {
  it('interpolates exact sloped terrain height inside triangles and returns null outside bounds', () => {
    // Tilted 10m x 10m quad: y = 10 + 0.5 * x - 0.2 * z
    const positions = new Float32Array([
      0, 10.0, 0, // 0
      10, 15.0, 0, // 1
      10, 13.0, 10, // 2
      0, 8.0, 10, // 3
    ]);
    const indices = [0, 1, 2, 0, 2, 3];
    const index = new TileHeightIndex(positions, indices, 4);

    expect(index.sample(0, 0)).toBeCloseTo(10.0, 4);
    expect(index.sample(5, 5)).toBeCloseTo(11.5, 4);
    expect(index.sample(2, 8)).toBeCloseTo(10 + 1 - 1.6, 4);
    expect(index.sample(-1, 5)).toBeNull();
    expect(index.sample(12, 5)).toBeNull();
  });
});
