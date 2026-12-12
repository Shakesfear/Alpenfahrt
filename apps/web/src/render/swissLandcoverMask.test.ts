import { describe, expect, it } from 'vitest';
import { LANDCOVER_BITS, SwissLandcoverMask } from './SwissLandcoverMask.js';

function buildSyntheticArv1Buffer(): ArrayBuffer {
  const maskLen = 256 * 256;
  const clsBytes = new TextEncoder().encode('lake');
  // Header(16) + 1 tile(8 + 65536) + 1 water(1 + 4 + 2 + 3*16 + 2 + 2 + 3*16) + 1 road(1 + 2 + 2*16)
  const totalBytes =
    16 +
    (8 + maskLen) +
    (1 + clsBytes.length + 2 + 3 * 16 + 2 + 2 + 3 * 16) +
    (1 + 2 + 2 * 16);

  const buf = new ArrayBuffer(totalBytes);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  let off = 0;

  // Header
  view.setUint32(off, 0x41525631, true); off += 4; // "ARV1"
  view.setUint32(off, 1, true); off += 4; // tileCount
  view.setUint32(off, 1, true); off += 4; // waterCount
  view.setUint32(off, 1, true); off += 4; // roadCount

  // Tile (tx=8568, ty=5742) with forest + water bit set at pixel (128, 128)
  view.setInt32(off, 8568, true); off += 4;
  view.setInt32(off, 5742, true); off += 4;
  bytes[off + 128 * 256 + 128] = LANDCOVER_BITS.FOREST | LANDCOVER_BITS.WATER;
  off += maskLen;

  // Water polygon with 1 island hole
  view.setUint8(off, clsBytes.length); off += 1;
  bytes.set(clsBytes, off); off += clsBytes.length;
  view.setUint16(off, 3, true); off += 2;
  const outer: Array<[number, number]> = [
    [2660000, 1270000],
    [2660500, 1270000],
    [2660250, 1270400],
  ];
  for (const [e, n] of outer) {
    view.setFloat64(off, e, true); off += 8;
    view.setFloat64(off, n, true); off += 8;
  }
  view.setUint16(off, 1, true); off += 2; // 1 hole
  view.setUint16(off, 3, true); off += 2; // 3 vertices
  const hole: Array<[number, number]> = [
    [2660180, 1270100],
    [2660260, 1270100],
    [2660220, 1270180],
  ];
  for (const [e, n] of hole) {
    view.setFloat64(off, e, true); off += 8;
    view.setFloat64(off, n, true); off += 8;
  }

  // Road polyline (classCode 2 = primary)
  view.setUint8(off, 2); off += 1;
  view.setUint16(off, 2, true); off += 2;
  view.setFloat64(off, 2660000, true); off += 8;
  view.setFloat64(off, 1270000, true); off += 8;
  view.setFloat64(off, 2660100, true); off += 8;
  view.setFloat64(off, 1270100, true); off += 8;

  return buf;
}

describe('SwissLandcoverMask ARV1 binary decoder', () => {
  it('decodes tiles, water polygons with island holes, and road polylines from C# ARV1 bundle', () => {
    const mask = new SwissLandcoverMask();
    const ok = mask.loadFromArv1Buffer(buildSyntheticArv1Buffer());

    expect(ok).toBe(true);
    expect(mask.getLoadedTileCount()).toBe(1);

    const waters = mask.getWaterPolygons();
    expect(waters).toHaveLength(1);
    expect(waters[0]!.waterClass).toBe('lake');
    expect(waters[0]!.ringLV95).toHaveLength(3);
    expect(waters[0]!.holesLV95).toHaveLength(1);
    expect(waters[0]!.centroidEast).toBeCloseTo(2660250, 1);

    const roads = mask.getRoadPolylines();
    expect(roads).toHaveLength(1);
    expect(roads[0]!.roadClass).toBe('primary');
    expect(roads[0]!.isMajor).toBe(true);
    expect(roads[0]!.widthM).toBe(6.8);
    expect(roads[0]!.pointsLV95).toHaveLength(2);
  });

  it('rejects buffers with invalid magic bytes', () => {
    const mask = new SwissLandcoverMask();
    const bad = new ArrayBuffer(32);
    expect(mask.loadFromArv1Buffer(bad)).toBe(false);
  });
});
