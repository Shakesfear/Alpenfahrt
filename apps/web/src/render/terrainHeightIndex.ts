/**
 * Lightweight 2D spatial grid over a terrain mesh's triangles for O(1) exact
 * barycentric height lookup `sample(x, z) -> y | null` in mesh-local coordinates.
 * Used to root grass tufts, alpine wildflowers, trees, and boulders cleanly onto
 * the real carved `swissALTI3D` terrain surface with zero floating.
 */
export class TileHeightIndex {
  public readonly minX: number;
  public readonly maxX: number;
  public readonly minZ: number;
  public readonly maxZ: number;

  private readonly gridRes: number;
  private readonly invCellW: number;
  private readonly invCellH: number;
  private readonly positions: Float32Array;
  private readonly indices: ArrayLike<number>;
  private readonly cells: number[][];

  constructor(positions: Float32Array, indices: ArrayLike<number>, gridRes = 28) {
    this.positions = positions;
    this.indices = indices;
    this.gridRes = gridRes;

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;

    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i]!;
      const z = positions[i + 2]!;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }

    this.minX = minX;
    this.maxX = maxX;
    this.minZ = minZ;
    this.maxZ = maxZ;

    const spanX = Math.max(1e-3, maxX - minX);
    const spanZ = Math.max(1e-3, maxZ - minZ);
    this.invCellW = gridRes / spanX;
    this.invCellH = gridRes / spanZ;

    this.cells = new Array<number[]>(gridRes * gridRes);

    for (let t = 0; t + 2 < indices.length; t += 3) {
      const i0 = indices[t]! * 3;
      const i1 = indices[t + 1]! * 3;
      const i2 = indices[t + 2]! * 3;

      const x0 = positions[i0]!, z0 = positions[i0 + 2]!;
      const x1 = positions[i1]!, z1 = positions[i1 + 2]!;
      const x2 = positions[i2]!, z2 = positions[i2 + 2]!;

      const tMinX = Math.min(x0, x1, x2);
      const tMaxX = Math.max(x0, x1, x2);
      const tMinZ = Math.min(z0, z1, z2);
      const tMaxZ = Math.max(z0, z1, z2);

      const c0 = Math.max(0, Math.min(gridRes - 1, Math.floor((tMinX - minX) * this.invCellW)));
      const c1 = Math.max(0, Math.min(gridRes - 1, Math.floor((tMaxX - minX) * this.invCellW)));
      const r0 = Math.max(0, Math.min(gridRes - 1, Math.floor((tMinZ - minZ) * this.invCellH)));
      const r1 = Math.max(0, Math.min(gridRes - 1, Math.floor((tMaxZ - minZ) * this.invCellH)));

      for (let r = r0; r <= r1; r++) {
        const rowOff = r * gridRes;
        for (let c = c0; c <= c1; c++) {
          const idx = rowOff + c;
          let bucket = this.cells[idx];
          if (!bucket) {
            bucket = [];
            this.cells[idx] = bucket;
          }
          bucket.push(t);
        }
      }
    }
  }

  public contains(x: number, z: number): boolean {
    return x >= this.minX && x <= this.maxX && z >= this.minZ && z <= this.maxZ;
  }

  public sample(x: number, z: number): number | null {
    if (!this.contains(x, z)) return null;

    const c = Math.max(
      0,
      Math.min(this.gridRes - 1, Math.floor((x - this.minX) * this.invCellW)),
    );
    const r = Math.max(
      0,
      Math.min(this.gridRes - 1, Math.floor((z - this.minZ) * this.invCellH)),
    );
    const bucket = this.cells[r * this.gridRes + c];
    if (!bucket) return null;

    const pos = this.positions;
    const ind = this.indices;

    for (let k = 0; k < bucket.length; k++) {
      const t = bucket[k]!;
      const i0 = ind[t]! * 3;
      const i1 = ind[t + 1]! * 3;
      const i2 = ind[t + 2]! * 3;

      const x0 = pos[i0]!, y0 = pos[i0 + 1]!, z0 = pos[i0 + 2]!;
      const x1 = pos[i1]!, y1 = pos[i1 + 1]!, z1 = pos[i1 + 2]!;
      const x2 = pos[i2]!, y2 = pos[i2 + 1]!, z2 = pos[i2 + 2]!;

      const v0x = x1 - x0;
      const v0z = z1 - z0;
      const v1x = x2 - x0;
      const v1z = z2 - z0;
      const denom = v0x * v1z - v1x * v0z;
      if (Math.abs(denom) < 1e-8) continue;

      const dx = x - x0;
      const dz = z - z0;
      const invD = 1 / denom;
      const u = (dx * v1z - v1x * dz) * invD;
      if (u < -1e-4 || u > 1 + 1e-4) continue;
      const v = (v0x * dz - dx * v0z) * invD;
      if (v < -1e-4 || u + v > 1 + 1e-4) continue;

      return y0 + u * (y1 - y0) + v * (y2 - y0);
    }

    return null;
  }
}
