import * as THREE from 'three';

/**
 * Generates a lightweight Swiss cellar/foundation plinth (`Sockelgeschoss`) geometry
 * extending downward by `dropM` meters along `-upLocal` beneath ONLY ground-level
 * exterior vertical wall bottom edges.
 *
 * Uses local horizontal spatial cells (16m) to identify each building's true ground
 * base so upper-story setbacks, balconies, dormers, and gables NEVER extrude plinths
 * down across lower-floor windows. Insets the plinth 8cm inward to prevent Z-fighting.
 */
export function buildFoundationSkirtGeometry(
  source: THREE.BufferGeometry,
  upLocal: THREE.Vector3,
  dropM = 4.5,
): THREE.BufferGeometry | null {
  const posAttr = source.getAttribute('position');
  if (!posAttr || posAttr.count < 3) return null;

  const index = source.getIndex();
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(posAttr.count / 3);
  if (triCount === 0) return null;

  const ux = upLocal.x;
  const uy = upLocal.y;
  const uz = upLocal.z;
  const dx = -ux * dropM;
  const dy = -uy * dropM;
  const dz = -uz * dropM;

  // Construct two orthonormal horizontal axes (uAxis, vAxis) perpendicular to upLocal
  const ref = Math.abs(uy) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const uAxis = new THREE.Vector3().crossVectors(ref, upLocal).normalize();
  const vAxis = new THREE.Vector3().crossVectors(upLocal, uAxis).normalize();

  interface CandidateEdge {
    ax: number;
    ay: number;
    az: number;
    bx: number;
    by: number;
    bz: number;
    nx: number;
    ny: number;
    nz: number;
    ha: number;
    cellKey: string;
  }

  const candidates: CandidateEdge[] = [];
  const cellMinH = new Map<string, number>();

  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const p2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const faceN = new THREE.Vector3();

  for (let t = 0; t < triCount; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3;
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;

    p0.fromBufferAttribute(posAttr, i0);
    p1.fromBufferAttribute(posAttr, i1);
    p2.fromBufferAttribute(posAttr, i2);

    e1.subVectors(p1, p0);
    e2.subVectors(p2, p0);
    faceN.crossVectors(e1, e2);
    const area2 = faceN.length();
    if (area2 < 1e-4) continue;
    faceN.divideScalar(area2);

    // Only extrude vertical exterior walls (skip roofs and horizontal floors)
    if (Math.abs(faceN.x * ux + faceN.y * uy + faceN.z * uz) > 0.25) continue;

    const h0 = p0.x * ux + p0.y * uy + p0.z * uz;
    const h1 = p1.x * ux + p1.y * uy + p1.z * uz;
    const h2 = p2.x * ux + p2.y * uy + p2.z * uz;

    // Identify the two lowest vertices (a, b) and highest vertex (c) along upLocal
    let a = p0, ha = h0;
    let b = p1, hb = h1;
    let c = p2, hc = h2;
    if (ha > hb) {
      [a, b] = [b, a];
      [ha, hb] = [hb, ha];
    }
    if (hb > hc) {
      [b, c] = [c, b];
      [hb, hc] = [hc, hb];
    }
    if (ha > hb) {
      [a, b] = [b, a];
      [ha, hb] = [hb, ha];
    }

    // Track lowest vertical wall elevation in each 16m local building footprint cell
    const mx = (a.x + b.x) * 0.5;
    const my = (a.y + b.y) * 0.5;
    const mz = (a.z + b.z) * 0.5;
    const cellU = Math.floor((mx * uAxis.x + my * uAxis.y + mz * uAxis.z) / 16);
    const cellV = Math.floor((mx * vAxis.x + my * vAxis.y + mz * vAxis.z) / 16);
    const cellKey = `${cellU}:${cellV}`;
    const prevMin = cellMinH.get(cellKey);
    if (prevMin === undefined || ha < prevMin) {
      cellMinH.set(cellKey, ha);
    }

    // Genuine bottom edge of a vertical wall: low edge nearly horizontal, third vertex clearly above
    if (hc - hb < 1.0 || hb - ha > 1.4) continue;
    const edgeLenSq =
      (b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y) + (b.z - a.z) * (b.z - a.z);
    if (edgeLenSq < 0.25) continue;

    candidates.push({
      ax: a.x,
      ay: a.y,
      az: a.z,
      bx: b.x,
      by: b.y,
      bz: b.z,
      nx: faceN.x,
      ny: faceN.y,
      nz: faceN.z,
      ha,
      cellKey,
    });
  }

  const outPos: number[] = [];
  const outNorm: number[] = [];
  const outIdx: number[] = [];
  let cursor = 0;
  const insetM = 0.08;

  for (let i = 0; i < candidates.length; i++) {
    const e = candidates[i]!;
    const minH = cellMinH.get(e.cellKey);
    // Only extrude ground-floor base edges (skip 2nd-story setbacks, balconies, dormers & gables!)
    if (minH !== undefined && e.ha > minH + 2.2) continue;

    const ix = -e.nx * insetM;
    const iy = -e.ny * insetM;
    const iz = -e.nz * insetM;

    outPos.push(
      e.ax + ix, e.ay + iy, e.az + iz,
      e.bx + ix, e.by + iy, e.bz + iz,
      e.ax + ix + dx, e.ay + iy + dy, e.az + iz + dz,
      e.bx + ix + dx, e.by + iy + dy, e.bz + iz + dz,
    );
    for (let k = 0; k < 4; k++) {
      outNorm.push(e.nx, e.ny, e.nz);
    }
    outIdx.push(cursor, cursor + 1, cursor + 2, cursor + 1, cursor + 3, cursor + 2);
    cursor += 4;
  }

  if (cursor === 0) return null;

  const skirt = new THREE.BufferGeometry();
  skirt.setAttribute('position', new THREE.Float32BufferAttribute(outPos, 3));
  skirt.setAttribute('normal', new THREE.Float32BufferAttribute(outNorm, 3));
  skirt.setIndex(outIdx);
  return skirt;
}
