import { describe, expect, it } from 'vitest';
import {
  clipPolygonToSquare,
  extractMvtWaterPolygons,
  resolveWaterBodyHeight,
  ringSignedArea2,
} from './waterGeometry.js';

describe('waterGeometry', () => {
  it('clips MVT buffer overhang cleanly to [0, extent] without overlap', () => {
    // Clockwise ring in y-down MVT coords overhanging -16..4112
    const ring = [
      { x: -16, y: 100 },
      { x: 500, y: 100 },
      { x: 500, y: 4112 },
      { x: -16, y: 4112 },
      { x: -16, y: 100 },
    ];
    const clipped = clipPolygonToSquare(ring, 4096);
    expect(clipped.length).toBe(4);
    for (const pt of clipped) {
      expect(pt.x).toBeGreaterThanOrEqual(0);
      expect(pt.x).toBeLessThanOrEqual(4096);
      expect(pt.y).toBeGreaterThanOrEqual(0);
      expect(pt.y).toBeLessThanOrEqual(4096);
    }
    expect(Math.abs(ringSignedArea2(clipped)) / 2).toBeCloseTo(500 * 3996, 1);
  });

  it('drops slivers lying entirely outside [0, extent]', () => {
    const sliver = [
      { x: 2884, y: 4111 },
      { x: 2891, y: 4111 },
      { x: 2891, y: 4112 },
      { x: 2884, y: 4112 },
      { x: 2884, y: 4111 },
    ];
    expect(clipPolygonToSquare(sliver, 4096)).toEqual([]);
  });

  it('extracts MultiPolygons and attaches island holes to the right outer ring', () => {
    // Outer 1 (CW in y-down => negative signedArea2)
    const outer1 = [
      { x: 100, y: 100 },
      { x: 1000, y: 100 },
      { x: 1000, y: 1000 },
      { x: 100, y: 1000 },
      { x: 100, y: 100 },
    ];
    // Island hole inside outer 1 (CCW in y-down => positive signedArea2)
    const hole1 = [
      { x: 300, y: 300 },
      { x: 300, y: 500 },
      { x: 500, y: 500 },
      { x: 500, y: 300 },
      { x: 300, y: 300 },
    ];
    // Outer 2 (second lake polygon in same MVT feature)
    const outer2 = [
      { x: 2000, y: 2000 },
      { x: 2400, y: 2000 },
      { x: 2400, y: 2400 },
      { x: 2000, y: 2400 },
      { x: 2000, y: 2000 },
    ];

    expect(ringSignedArea2(outer1)).toBeLessThan(0);
    expect(ringSignedArea2(hole1)).toBeGreaterThan(0);

    const extracted = extractMvtWaterPolygons([outer1, hole1, outer2], 4096);
    expect(extracted).toHaveLength(2);
    expect(extracted[0]!.holes).toHaveLength(1);
    expect(extracted[1]!.holes).toHaveLength(0);
  });

  it('distinguishes flat Swiss lakes from sloped alpine rivers', () => {
    const lakeSamples = [318.0, 318.02, 318.05, 317.98, 318.1, 318.04, 318.3];
    const lake = resolveWaterBodyHeight(lakeSamples);
    expect(lake).not.toBeNull();
    expect(lake!.isFlat).toBe(true);
    expect(lake!.flatY).toBeGreaterThan(318.2);
    expect(lake!.flatY).toBeLessThan(318.6);

    const riverSamples = [1100, 1105, 1112, 1118, 1126, 1135];
    const river = resolveWaterBodyHeight(riverSamples);
    expect(river).not.toBeNull();
    expect(river!.isFlat).toBe(false);
  });
});
