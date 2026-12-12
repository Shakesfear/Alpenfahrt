import * as THREE from 'three';

/**
 * Attaches a stable per-building float attribute `aBldgId` to a `swissBUILDINGS3D`
 * BufferGeometry so every roof triangle and facade wall of the same house receives
 * one cohesive architectural style (eliminating grid-boundary split roofs/walls).
 *
 * Uses the tile's native `_batchid` / `_BATCHID` attribute when present (standard in
 * swisstopo `.b3dm` tiles), and falls back to fast 3D connected-component union-find
 * across shared vertex positions when absent.
 */
export function attachBuildingIdAttribute(
  geometry: THREE.BufferGeometry,
  tileSalt = 0,
): THREE.BufferAttribute {
  const existing = geometry.getAttribute('aBldgId');
  if (existing instanceof THREE.BufferAttribute) return existing;

  const posAttr = geometry.getAttribute('position');
  const count = posAttr ? posAttr.count : 0;
  const ids = new Float32Array(count);

  const batchAttr =
    geometry.getAttribute('_batchid') ??
    geometry.getAttribute('_BATCHID') ??
    geometry.getAttribute('batchid');

  if (batchAttr && batchAttr.count === count) {
    for (let i = 0; i < count; i++) {
      ids[i] = Math.round(batchAttr.getX(i)) + tileSalt * 1009;
    }
  } else if (posAttr && count > 0) {
    // Fast quantized-position Union-Find so all vertices of one connected building share 1 ID
    const parent = new Int32Array(count);
    for (let i = 0; i < count; i++) parent[i] = i;

    const find = (x: number): number => {
      let r = x;
      while (parent[r]! !== r) r = parent[r]!;
      let cur = x;
      while (cur !== r) {
        const nxt = parent[cur]!;
        parent[cur] = r;
        cur = nxt;
      }
      return r;
    };
    const unite = (a: number, b: number): void => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };

    // Merge coincident vertices (10cm quantization welds non-indexed faces of the same building)
    const spatialMap = new Map<string, number>();
    for (let i = 0; i < count; i++) {
      const qx = Math.round(posAttr.getX(i) * 10);
      const qy = Math.round(posAttr.getY(i) * 10);
      const qz = Math.round(posAttr.getZ(i) * 10);
      const key = `${qx}:${qy}:${qz}`;
      const first = spatialMap.get(key);
      if (first === undefined) {
        spatialMap.set(key, i);
      } else {
        unite(first, i);
      }
    }

    // Merge triangle edges
    const index = geometry.getIndex();
    const triCount = index ? Math.floor(index.count / 3) : Math.floor(count / 3);
    for (let t = 0; t < triCount; t++) {
      const i0 = index ? index.getX(t * 3) : t * 3;
      const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2;
      unite(i0, i1);
      unite(i1, i2);
    }

    // Assign compact deterministic ID per connected building component
    const rootToId = new Map<number, number>();
    let nextId = 1;
    for (let i = 0; i < count; i++) {
      const r = find(i);
      let id = rootToId.get(r);
      if (id === undefined) {
        id = nextId++;
        rootToId.set(r, id);
      }
      ids[i] = id + tileSalt * 1009;
    }
  }

  const attr = new THREE.BufferAttribute(ids, 1);
  geometry.setAttribute('aBldgId', attr);
  return attr;
}

/**
 * Attaches a per-vertex `aWallBounds` (`vec4`: `uLeftM, uRightM, vAboveGroundM, distToRoofM`)
 * attribute to a non-indexed `swissBUILDINGS3D` BufferGeometry so the procedural architectural
 * shader can center integer window bays cleanly on every planar wall face with zero sliced
 * corners, zero roof-gable clipping, and true ground-floor vs. upper-story transitions.
 *
 * Returns the (possibly converted non-indexed) geometry with `aWallBounds` attached.
 */
export function attachWallBoundsAttribute(
  source: THREE.BufferGeometry,
  upLocal: THREE.Vector3,
): THREE.BufferGeometry {
  const geom = source.getIndex() ? source.toNonIndexed() : source;
  const posAttr = geom.getAttribute('position');
  if (!posAttr || posAttr.count < 3) return geom;

  const count = posAttr.count;
  const triCount = Math.floor(count / 3);
  const bldgAttr = geom.getAttribute('aBldgId');

  const ux = upLocal.x;
  const uy = upLocal.y;
  const uz = upLocal.z;

  // Orthonormal horizontal basis for quantizing planar wall directions
  const ref = Math.abs(uy) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const basisU = new THREE.Vector3().crossVectors(ref, upLocal).normalize();
  const basisV = new THREE.Vector3().crossVectors(upLocal, basisU).normalize();

  const p0 = new THREE.Vector3();
  const p1 = new THREE.Vector3();
  const p2 = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const faceN = new THREE.Vector3();
  const wallRight = new THREE.Vector3();

  // Pass 1: Identify every vertex position that touches a roof face & find each building's lowest wall base
  const roofPosKeys = new Set<string>();
  const bldgMinH = new Map<number, number>();
  const bldgMaxH = new Map<number, number>();

  interface WallPanelBounds {
    minU: number;
    maxU: number;
    minH: number;
    maxH: number;
    rx: number;
    ry: number;
    rz: number;
  }
  const panels = new Map<string, WallPanelBounds>();
  const triPanelKey: Array<string | null> = new Array(triCount).fill(null);

  const quantKey = (v: THREE.Vector3) =>
    `${Math.round(v.x * 5)}:${Math.round(v.y * 5)}:${Math.round(v.z * 5)}`;

  for (let t = 0; t < triCount; t++) {
    const i0 = t * 3;
    const i1 = i0 + 1;
    const i2 = i0 + 2;
    p0.fromBufferAttribute(posAttr, i0);
    p1.fromBufferAttribute(posAttr, i1);
    p2.fromBufferAttribute(posAttr, i2);

    e1.subVectors(p1, p0);
    e2.subVectors(p2, p0);
    faceN.crossVectors(e1, e2);
    const area2 = faceN.length();
    if (area2 < 1e-4) continue;
    faceN.divideScalar(area2);

    const bId = bldgAttr ? Math.round(bldgAttr.getX(i0)) : 0;
    const h0 = p0.x * ux + p0.y * uy + p0.z * uz;
    const h1 = p1.x * ux + p1.y * uy + p1.z * uz;
    const h2 = p2.x * ux + p2.y * uy + p2.z * uz;
    const triMinH = Math.min(h0, h1, h2);
    const triMaxH = Math.max(h0, h1, h2);

    const prevMin = bldgMinH.get(bId);
    if (prevMin === undefined || triMinH < prevMin) bldgMinH.set(bId, triMinH);
    const prevMax = bldgMaxH.get(bId);
    if (prevMax === undefined || triMaxH > prevMax) bldgMaxH.set(bId, triMaxH);

    const faceUpDot = faceN.x * ux + faceN.y * uy + faceN.z * uz;
    if (Math.abs(faceUpDot) > 0.28) {
      // Only upward-facing roof faces mark roof vertices (ignore downward-facing ground floor caps!)
      if (faceUpDot > 0.28) {
        roofPosKeys.add(quantKey(p0));
        roofPosKeys.add(quantKey(p1));
        roofPosKeys.add(quantKey(p2));
      }
      continue;
    }

    // Vertical wall face: group coplanar faces of the same building into a wall panel
    const nu = faceN.x * basisU.x + faceN.y * basisU.y + faceN.z * basisU.z;
    const nv = faceN.x * basisV.x + faceN.y * basisV.y + faceN.z * basisV.z;
    const angleBin = Math.round((Math.atan2(nv, nu) / Math.PI) * 18); // ~10-degree bins
    const planeDist = p0.x * faceN.x + p0.y * faceN.y + p0.z * faceN.z;
    const planeBin = Math.round(planeDist * 1.5); // ~0.67m coplanar tolerance
    const pKey = `${bId}:${angleBin}:${planeBin}`;
    triPanelKey[t] = pKey;

    let panel = panels.get(pKey);
    if (!panel) {
      wallRight.crossVectors(upLocal, faceN);
      if (wallRight.lengthSq() < 1e-6) wallRight.copy(basisU);
      else wallRight.normalize();
      panel = {
        minU: Infinity,
        maxU: -Infinity,
        minH: Infinity,
        maxH: -Infinity,
        rx: wallRight.x,
        ry: wallRight.y,
        rz: wallRight.z,
      };
      panels.set(pKey, panel);
    }

    for (const pt of [p0, p1, p2]) {
      const u = pt.x * panel.rx + pt.y * panel.ry + pt.z * panel.rz;
      const h = pt.x * ux + pt.y * uy + pt.z * uz;
      if (u < panel.minU) panel.minU = u;
      if (u > panel.maxU) panel.maxU = u;
      if (h < panel.minH) panel.minH = h;
      if (h > panel.maxH) panel.maxH = h;
    }
  }

  // Pass 2: Populate `aWallBounds` = [uLeftM, uRightM, vAboveGroundM, distToRoofM] per vertex
  const bounds = new Float32Array(count * 4);
  for (let t = 0; t < triCount; t++) {
    const pKey = triPanelKey[t];
    const panel = pKey ? panels.get(pKey) : undefined;
    const i0 = t * 3;
    const bId = bldgAttr ? Math.round(bldgAttr.getX(i0)) : 0;
    const minH = bldgMinH.get(bId) ?? 0;

    for (let k = 0; k < 3; k++) {
      const vi = i0 + k;
      p0.fromBufferAttribute(posAttr, vi);
      const h = p0.x * ux + p0.y * uy + p0.z * uz;
      const vAbove = Math.max(0, h - minH);

      if (!panel) {
        // Roof / non-wall vertex
        bounds[vi * 4] = 0;
        bounds[vi * 4 + 1] = 0;
        bounds[vi * 4 + 2] = vAbove;
        bounds[vi * 4 + 3] = 0;
        continue;
      }

      const u = p0.x * panel.rx + p0.y * panel.ry + p0.z * panel.rz;
      const uLeft = Math.max(0, u - panel.minU);
      const uRight = Math.max(0, panel.maxU - u);
      const touchesRoof = roofPosKeys.has(quantKey(p0));
      const distToRoof = touchesRoof ? 0 : Math.max(0, panel.maxH - h);

      bounds[vi * 4] = uLeft;
      bounds[vi * 4 + 1] = uRight;
      bounds[vi * 4 + 2] = vAbove;
      bounds[vi * 4 + 3] = distToRoof;
    }
  }

  geom.setAttribute('aWallBounds', new THREE.BufferAttribute(bounds, 4));
  geom.computeVertexNormals();
  return geom;
}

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
