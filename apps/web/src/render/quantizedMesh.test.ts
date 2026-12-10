import { describe, expect, it } from 'vitest';
import {
  geodeticTileBounds,
  lonLatToGeodeticTile,
  parseQuantizedMesh,
} from './quantizedMesh.js';

function zigZagEncode(n: number): number {
  return ((n << 1) ^ (n >> 31)) >>> 0;
}

describe('swisstopo Quantized Mesh 1.0 Decoder', () => {
  it('computes EPSG:4326 TMS tile coordinates and bounds containing Furka Pass', () => {
    const lat = 46.5725;
    const lon = 8.415;
    const tile = lonLatToGeodeticTile(lon, lat, 13);
    const bounds = geodeticTileBounds(tile.x, tile.y, tile.z);

    expect(lon).toBeGreaterThanOrEqual(bounds.westDeg);
    expect(lon).toBeLessThanOrEqual(bounds.eastDeg);
    expect(lat).toBeGreaterThanOrEqual(bounds.southDeg);
    expect(lat).toBeLessThanOrEqual(bounds.northDeg);
  });

  it('decodes header, zig-zag vertices, and high-water-mark triangles accurately', () => {
    // Build a minimal 3-vertex, 1-triangle Quantized Mesh 1.0 binary buffer
    // Header (88) + vertexCount (4) + 3*3*2 (18) + triangleCount (4) + 3*2 (6) = 120 bytes
    const buf = new ArrayBuffer(120);
    const view = new DataView(buf);

    // minHeight = 1500m, maxHeight = 2500m at offsets 24 and 28
    view.setFloat32(24, 1500, true);
    view.setFloat32(28, 2500, true);

    let off = 88;
    view.setUint32(off, 3, true); // vertexCount = 3
    off += 4;

    // u: [0, 32767, 0] -> deltas: [0, +32767, -32767]
    const uDeltas = [0, 32767, -32767];
    const vDeltas = [0, 0, 32767];
    const hDeltas = [0, 16383, 16384]; // heights: [1500, ~2000, 2500]

    for (const d of uDeltas) {
      view.setUint16(off, zigZagEncode(d), true);
      off += 2;
    }
    for (const d of vDeltas) {
      view.setUint16(off, zigZagEncode(d), true);
      off += 2;
    }
    for (const d of hDeltas) {
      view.setUint16(off, zigZagEncode(d), true);
      off += 2;
    }

    // triangleCount = 1, high-water-mark codes [0, 0, 0] => indices [0, 1, 2]
    view.setUint32(off, 1, true);
    off += 4;
    view.setUint16(off, 0, true);
    view.setUint16(off + 2, 0, true);
    view.setUint16(off + 4, 0, true);

    const mesh = parseQuantizedMesh(buf);
    expect(mesh.vertexCount).toBe(3);
    expect(mesh.triangleCount).toBe(1);
    expect(mesh.uNorm[0]).toBeCloseTo(0, 4);
    expect(mesh.uNorm[1]).toBeCloseTo(1, 4);
    expect(mesh.vNorm[2]).toBeCloseTo(1, 4);
    expect(mesh.heights[0]).toBeCloseTo(1500, 1);
    expect(mesh.heights[1]).toBeCloseTo(2000, 1);
    expect(mesh.heights[2]).toBeCloseTo(2500, 1);
    expect(Array.from(mesh.indices)).toEqual([0, 1, 2]);
  });
});
