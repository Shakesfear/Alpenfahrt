/**
 * Cesium Quantized Mesh 1.0 binary decoder + EPSG:4326 TMS / EPSG:3857 WMTS tile math
 * for swisstopo `ch.swisstopo.terrain.3d` and `ch.swisstopo.swissimage`.
 */

export interface GeodeticTileBounds {
  westDeg: number;
  southDeg: number;
  eastDeg: number;
  northDeg: number;
}

export interface DecodedQuantizedMesh {
  vertexCount: number;
  triangleCount: number;
  minimumHeight: number;
  maximumHeight: number;
  /** Normalized u [0..1] West -> East */
  uNorm: Float32Array;
  /** Normalized v [0..1] South -> North */
  vNorm: Float32Array;
  /** Orthometric/ellipsoidal height in meters */
  heights: Float32Array;
  /** Triangle vertex indices */
  indices: Uint16Array | Uint32Array;
}

function zigZagDecode(encoded: number): number {
  return (encoded >> 1) ^ -(encoded & 1);
}

/**
 * Convert WGS84 (lon, lat) in degrees to EPSG:4326 TMS tile coordinates at zoom `z`.
 * Global Geodetic profile: 2 * 2^z columns (West->East), 2^z rows (South->North).
 */
export function lonLatToGeodeticTile(
  lonDeg: number,
  latDeg: number,
  z: number,
): { x: number; y: number; z: number } {
  const span = 180 / Math.pow(2, z);
  const x = Math.floor((lonDeg + 180) / span);
  const y = Math.floor((latDeg + 90) / span);
  return { x, y, z };
}

export function geodeticTileBounds(x: number, y: number, z: number): GeodeticTileBounds {
  const span = 180 / Math.pow(2, z);
  const westDeg = -180 + x * span;
  const southDeg = -90 + y * span;
  return {
    westDeg,
    southDeg,
    eastDeg: westDeg + span,
    northDeg: southDeg + span,
  };
}

/**
 * Convert WGS84 (lon, lat) to continuous Web Mercator (EPSG:3857) slippy tile coordinates at zoom `z`.
 */
export function lonLatToMercatorTileFrac(
  lonDeg: number,
  latDeg: number,
  z: number,
): { tx: number; ty: number } {
  const n = Math.pow(2, z);
  const tx = ((lonDeg + 180) / 360) * n;
  const latRad = (latDeg * Math.PI) / 180;
  const ty =
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  return { tx, ty };
}

/**
 * Parse a Cesium Quantized Mesh 1.0 binary buffer into normalized tile UVs, heights, and triangle indices.
 */
export function parseQuantizedMesh(buffer: ArrayBuffer): DecodedQuantizedMesh {
  if (buffer.byteLength < 92) {
    throw new Error(`Quantized mesh buffer too small (${buffer.byteLength} bytes)`);
  }

  const view = new DataView(buffer);
  let offset = 0;

  // Header (88 bytes):
  // centerX/Y/Z (24B), minH/maxH (8B), boundingSphere (32B), horizonOcclusion (24B)
  offset += 24;
  const minimumHeight = view.getFloat32(offset, true);
  offset += 4;
  const maximumHeight = view.getFloat32(offset, true);
  offset += 4;
  offset += 32 + 24; // boundingSphere + horizonOcclusionPoint => offset = 88

  const vertexCount = view.getUint32(offset, true);
  offset += 4;

  if (vertexCount === 0 || offset + vertexCount * 6 > buffer.byteLength) {
    throw new Error(`Invalid vertexCount ${vertexCount} in quantized mesh`);
  }

  const uNorm = new Float32Array(vertexCount);
  const vNorm = new Float32Array(vertexCount);
  const heights = new Float32Array(vertexCount);

  const uOffset = offset;
  const vOffset = uOffset + vertexCount * 2;
  const hOffset = vOffset + vertexCount * 2;
  offset = hOffset + vertexCount * 2;

  let uAcc = 0;
  let vAcc = 0;
  let hAcc = 0;
  const heightSpan = maximumHeight - minimumHeight;

  for (let i = 0; i < vertexCount; i++) {
    uAcc += zigZagDecode(view.getUint16(uOffset + i * 2, true));
    vAcc += zigZagDecode(view.getUint16(vOffset + i * 2, true));
    hAcc += zigZagDecode(view.getUint16(hOffset + i * 2, true));

    uNorm[i] = uAcc / 32767;
    vNorm[i] = vAcc / 32767;
    heights[i] = minimumHeight + (hAcc / 32767) * heightSpan;
  }

  // Index data alignment
  const useUint32 = vertexCount > 65536;
  const bytesPerIndex = useUint32 ? 4 : 2;
  if (offset % bytesPerIndex !== 0) {
    offset += bytesPerIndex - (offset % bytesPerIndex);
  }

  const triangleCount = view.getUint32(offset, true);
  offset += 4;
  const indexCount = triangleCount * 3;
  const indices = useUint32
    ? new Uint32Array(indexCount)
    : new Uint16Array(indexCount);

  // High-water-mark index decoding
  let highest = 0;
  for (let i = 0; i < indexCount; i++) {
    const code = useUint32
      ? view.getUint32(offset + i * 4, true)
      : view.getUint16(offset + i * 2, true);
    indices[i] = highest - code;
    if (code === 0) {
      highest++;
    }
  }

  return {
    vertexCount,
    triangleCount,
    minimumHeight,
    maximumHeight,
    uNorm,
    vNorm,
    heights,
    indices,
  };
}
