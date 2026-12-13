import * as THREE from 'three';

function bHash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

export interface BotanicalTreeTextures {
  spruceBoughAlbedo: THREE.CanvasTexture;
  beechSprayAlbedo: THREE.CanvasTexture;
  barkAlbedo: THREE.DataTexture;
  barkNormal: THREE.DataTexture;
  dispose: () => void;
}

/**
 * Generates high-resolution 512x512 botanical Norway Spruce bough & European Beech leaf-spray
 * textures plus seamless furrowed Swiss bark albedo + normal maps.
 */
export function createBotanicalTreeTextures(): BotanicalTreeTextures {
  // 1. 512x512 High-Detail Norway Spruce (*Picea abies*) Bough Frond
  const sSize = 512;
  const sCanvas = document.createElement('canvas');
  sCanvas.width = sSize;
  sCanvas.height = sSize;
  const sCtx = sCanvas.getContext('2d')!;
  sCtx.clearRect(0, 0, sSize, sSize);

  const cx = sSize * 0.5;
  // Woody central shoot tapering from trunk base (bottom) to tip (top)
  const shootGrad = sCtx.createLinearGradient(cx, sSize - 10, cx, 16);
  shootGrad.addColorStop(0, '#462e1e');
  shootGrad.addColorStop(0.65, '#593d26');
  shootGrad.addColorStop(1, '#3d4f28');
  sCtx.strokeStyle = shootGrad;
  sCtx.lineWidth = 11;
  sCtx.lineCap = 'round';
  sCtx.beginPath();
  sCtx.moveTo(cx, sSize - 8);
  sCtx.lineTo(cx, 24);
  sCtx.stroke();

  // Secondary lateral twigs + dense layered pine needle fans (1,100+ strokes)
  const lateralCount = 16;
  for (let li = 0; li < lateralCount; li++) {
    const t = li / (lateralCount - 1); // 0 = base, 1 = tip
    const y0 = sSize - 32 - t * (sSize - 76);
    const maxLen = (1 - t * 0.72) * (sSize * 0.41) + 26;

    for (const side of [-1, 1]) {
      const r1 = bHash(li * 19.3 + side * 7.1);
      const len = maxLen * (0.78 + r1 * 0.28);
      const ang = side * (0.62 + t * 0.24 + (r1 - 0.5) * 0.14);
      const ex = cx + Math.sin(ang) * len;
      const ey = y0 - Math.cos(ang) * len * 0.72;

      // Woody sub-branch
      sCtx.strokeStyle = '#432d1d';
      sCtx.lineWidth = Math.max(2.2, 5.2 * (1 - t * 0.65));
      sCtx.beginPath();
      sCtx.moveTo(cx, y0);
      sCtx.quadraticCurveTo((cx + ex) * 0.5, (y0 + ey) * 0.5 + 8, ex, ey);
      sCtx.stroke();

      // Dense radiating dark-to-emerald pine needles along each sub-branch
      const needles = 34;
      for (let ni = 0; ni < needles; ni++) {
        const nf = ni / needles;
        const bx = cx + (ex - cx) * nf;
        const by = y0 + (ey - y0) * nf + Math.sin(nf * Math.PI) * 5;
        const nSide = ni % 2 === 0 ? 1 : -1;
        const nr = bHash(li * 101 + ni * 17 + side * 31);
        const nLen = (16 + nr * 22) * (1 - nf * 0.32) * (0.7 + (1 - t) * 0.35);
        const nAng = ang + nSide * (0.48 + nr * 0.42);

        const lum = nf * 0.45 + t * 0.35 + nr * 0.25;
        const rCol = Math.round(24 + lum * 42);
        const gCol = Math.round(54 + lum * 74);
        const bCol = Math.round(24 + lum * 30);
        sCtx.strokeStyle = `rgb(${rCol},${gCol},${bCol})`;
        sCtx.lineWidth = 3.0 + (1 - nf) * 1.4;
        sCtx.beginPath();
        sCtx.moveTo(bx, by);
        sCtx.lineTo(bx + Math.sin(nAng) * nLen, by - Math.cos(nAng) * nLen * 0.85);
        sCtx.stroke();
      }
    }
  }
  // Dense central spine needles so the branch never looks hollow
  for (let i = 0; i < 120; i++) {
    const t = i / 120;
    const y = sSize - 24 - t * (sSize - 42);
    const side = i % 2 === 0 ? 1 : -1;
    const r = bHash(i * 41.7);
    const len = 18 + r * 24;
    const ang = side * (0.32 + r * 0.52);
    sCtx.strokeStyle = `rgb(${30 + Math.round((t + r) * 28)},${66 + Math.round((t + r) * 52)},${28 + Math.round((t + r) * 20)})`;
    sCtx.lineWidth = 3.2;
    sCtx.beginPath();
    sCtx.moveTo(cx, y);
    sCtx.lineTo(cx + Math.sin(ang) * len, y - Math.cos(ang) * len);
    sCtx.stroke();
  }

  const spruceBoughAlbedo = new THREE.CanvasTexture(sCanvas);
  spruceBoughAlbedo.colorSpace = THREE.SRGBColorSpace;
  spruceBoughAlbedo.anisotropy = 4;

  // 2. 512x512 Botanical European Beech / Maple Leaf-Spray Cluster (fills rounded octagonal hull tightly)
  const bSize = 512;
  const bCanvas = document.createElement('canvas');
  bCanvas.width = bSize;
  bCanvas.height = bSize;
  const bCtx = bCanvas.getContext('2d')!;
  bCtx.clearRect(0, 0, bSize, bSize);

  const bcx = bSize * 0.5;
  const bcy = bSize * 0.5;

  // Inner dark branching twigs
  bCtx.strokeStyle = '#3f3126';
  bCtx.lineCap = 'round';
  for (let t = 0; t < 7; t++) {
    const ang = (t / 7) * Math.PI * 2 + 0.3;
    bCtx.lineWidth = 5;
    bCtx.beginPath();
    bCtx.moveTo(bcx, bcy);
    bCtx.lineTo(bcx + Math.cos(ang) * 165, bcy + Math.sin(ang) * 165);
    bCtx.stroke();
  }

  // Paint 135 overlapping ovate serrated beech leaves in 3 depth layers (deep shade -> mid -> sunlit tips)
  for (let layer = 0; layer < 3; layer++) {
    const leafCount = layer === 0 ? 52 : layer === 1 ? 48 : 35;
    for (let i = 0; i < leafCount; i++) {
      const idx = layer * 100 + i;
      const r1 = bHash(idx * 17.3 + 5.1);
      const r2 = bHash(idx * 31.7 + 11.9);
      const r3 = bHash(idx * 53.1 + 3.7);
      const rad = Math.sqrt(r1) * (layer === 0 ? 182 : layer === 1 ? 196 : 186);
      const ang = r2 * Math.PI * 2;
      const lx = bcx + Math.cos(ang) * rad;
      const ly = bcy + Math.sin(ang) * rad;

      const leafLen = 28 + r3 * 22;
      const leafW = leafLen * (0.52 + r1 * 0.14);
      const leafRot = ang + (r3 - 0.5) * 1.1;

      bCtx.save();
      bCtx.translate(lx, ly);
      bCtx.rotate(leafRot);

      const bright = layer * 0.34 + r3 * 0.28;
      const cr = Math.round(48 + bright * 82);
      const cg = Math.round(88 + bright * 102);
      const cb = Math.round(24 + bright * 34);
      bCtx.fillStyle = `rgb(${cr},${cg},${cb})`;

      // Ovate pointed beech leaf silhouette
      bCtx.beginPath();
      bCtx.moveTo(-leafLen * 0.5, 0);
      bCtx.bezierCurveTo(-leafLen * 0.2, -leafW, leafLen * 0.25, -leafW * 0.85, leafLen * 0.55, 0);
      bCtx.bezierCurveTo(leafLen * 0.25, leafW * 0.85, -leafLen * 0.2, leafW, -leafLen * 0.5, 0);
      bCtx.closePath();
      bCtx.fill();

      // Subtle darker central midrib vein for botanical crispness
      bCtx.strokeStyle = `rgba(${Math.max(18, cr - 22)},${Math.max(30, cg - 28)},${Math.max(12, cb - 10)},0.65)`;
      bCtx.lineWidth = 1.6;
      bCtx.beginPath();
      bCtx.moveTo(-leafLen * 0.45, 0);
      bCtx.lineTo(leafLen * 0.42, 0);
      bCtx.stroke();

      bCtx.restore();
    }
  }

  const beechSprayAlbedo = new THREE.CanvasTexture(bCanvas);
  beechSprayAlbedo.colorSpace = THREE.SRGBColorSpace;
  beechSprayAlbedo.anisotropy = 4;

  // 3. 256x256 Seamless Furrowed Swiss Conifer / Hardwood Bark Albedo + Normal
  const kSize = 128;
  const barkRgba = new Uint8Array(kSize * kSize * 4);
  const barkNrm = new Uint8Array(kSize * kSize * 4);
  const barkH = new Float32Array(kSize * kSize);

  for (let y = 0; y < kSize; y++) {
    for (let x = 0; x < kSize; x++) {
      const u = x / kSize;
      const v = y / kSize;
      // Vertical bark ridges + flaky horizontal plates
      const ridge = Math.sin(u * Math.PI * 2 * 9 + Math.sin(v * Math.PI * 2 * 3) * 1.4) * 0.5 + 0.5;
      const flake = bHash(Math.floor(u * 24) * 37 + Math.floor(v * 14) * 19);
      const grain = bHash(x * 13 + y * 29);
      const h = Math.max(0, Math.min(1, ridge * 0.58 + flake * 0.28 + grain * 0.14));
      barkH[y * kSize + x] = h;

      const idx = (y * kSize + x) * 4;
      const base = 44 + h * 58;
      barkRgba[idx] = Math.round(base * 1.15);
      barkRgba[idx + 1] = Math.round(base * 0.88);
      barkRgba[idx + 2] = Math.round(base * 0.68);
      barkRgba[idx + 3] = 255;
    }
  }
  for (let y = 0; y < kSize; y++) {
    const ym = (y - 1 + kSize) % kSize;
    const yp = (y + 1) % kSize;
    for (let x = 0; x < kSize; x++) {
      const xm = (x - 1 + kSize) % kSize;
      const xp = (x + 1) % kSize;
      const dx = (barkH[y * kSize + xm]! - barkH[y * kSize + xp]!) * 3.8;
      const dy = (barkH[ym * kSize + x]! - barkH[yp * kSize + x]!) * 2.2;
      const inv = 1 / Math.hypot(dx, dy, 1);
      const idx = (y * kSize + x) * 4;
      barkNrm[idx] = Math.round((dx * inv * 0.5 + 0.5) * 255);
      barkNrm[idx + 1] = Math.round((dy * inv * 0.5 + 0.5) * 255);
      barkNrm[idx + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      barkNrm[idx + 3] = 255;
    }
  }

  const barkAlbedo = new THREE.DataTexture(barkRgba, kSize, kSize, THREE.RGBAFormat);
  barkAlbedo.colorSpace = THREE.SRGBColorSpace;
  barkAlbedo.wrapS = THREE.RepeatWrapping;
  barkAlbedo.wrapT = THREE.RepeatWrapping;
  barkAlbedo.needsUpdate = true;

  const barkNormal = new THREE.DataTexture(barkNrm, kSize, kSize, THREE.RGBAFormat);
  barkNormal.wrapS = THREE.RepeatWrapping;
  barkNormal.wrapT = THREE.RepeatWrapping;
  barkNormal.needsUpdate = true;

  return {
    spruceBoughAlbedo,
    beechSprayAlbedo,
    barkAlbedo,
    barkNormal,
    dispose: () => {
      spruceBoughAlbedo.dispose();
      beechSprayAlbedo.dispose();
      barkAlbedo.dispose();
      barkNormal.dispose();
    },
  };
}

/**
 * Helper to append a tapered 3D woody cylinder/limb segment between two points into raw buffers.
 */
function appendWoodLimb(
  positions: number[],
  normals: number[],
  uvs: number[],
  indices: number[],
  p0: THREE.Vector3,
  p1: THREE.Vector3,
  r0: number,
  r1: number,
  sides: number,
): void {
  const dir = new THREE.Vector3().subVectors(p1, p0);
  const len = dir.length();
  if (len < 1e-4) return;
  dir.divideScalar(len);

  const ref = Math.abs(dir.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const right = new THREE.Vector3().crossVectors(ref, dir).normalize();
  const fwd = new THREE.Vector3().crossVectors(dir, right).normalize();

  const baseIdx = positions.length / 3;
  for (let ring = 0; ring <= 1; ring++) {
    const p = ring === 0 ? p0 : p1;
    const r = ring === 0 ? r0 : r1;
    const vCoord = ring * (len * 0.45);
    for (let s = 0; s <= sides; s++) {
      const ang = (s / sides) * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const nx = right.x * ca + fwd.x * sa;
      const ny = right.y * ca + fwd.y * sa;
      const nz = right.z * ca + fwd.z * sa;
      positions.push(p.x + nx * r, p.y + ny * r, p.z + nz * r);
      normals.push(nx, ny, nz);
      uvs.push(s / sides, vCoord);
    }
  }
  const stride = sides + 1;
  for (let s = 0; s < sides; s++) {
    const a = baseIdx + s;
    const b = baseIdx + s + 1;
    const c = baseIdx + stride + s;
    const d = baseIdx + stride + s + 1;
    indices.push(a, b, c, b, d, c);
  }
}

/**
 * Tapered Norway Spruce trunk with subtle natural sway and flared alpine root buttresses.
 */
export function createBotanicalSpruceTrunkGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const segs = [
    { y: -0.4, r: 0.44, ox: 0, oz: 0 },
    { y: 0.6, r: 0.30, ox: 0.02, oz: -0.01 },
    { y: 3.5, r: 0.24, ox: 0.05, oz: 0.02 },
    { y: 7.0, r: 0.16, ox: 0.03, oz: 0.04 },
    { y: 10.8, r: 0.06, ox: 0.0, oz: 0.02 },
  ];
  for (let i = 0; i < segs.length - 1; i++) {
    const a = segs[i]!;
    const b = segs[i + 1]!;
    appendWoodLimb(
      positions,
      normals,
      uvs,
      indices,
      new THREE.Vector3(a.ox, a.y, a.oz),
      new THREE.Vector3(b.ox, b.y, b.oz),
      a.r,
      b.r,
      7,
    );
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

/**
 * Botanical 3D Norway Spruce crown composed of 72 curved, V-folded, tightly contoured
 * diamond frond boughs (no flat horizontal squares!) with baked inner-crown radial AO
 * vertex colors and volumetric spherical-bent normals.
 */
export function createBotanicalSpruceCrownGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let cursor = 0;

  const tiers = [
    { y: 1.45, radius: 3.25, count: 8, droop: -0.36, width: 2.4 },
    { y: 2.35, radius: 3.05, count: 8, droop: -0.33, width: 2.3 },
    { y: 3.25, radius: 2.82, count: 7, droop: -0.30, width: 2.18 },
    { y: 4.15, radius: 2.55, count: 7, droop: -0.26, width: 2.02 },
    { y: 5.05, radius: 2.28, count: 7, droop: -0.22, width: 1.86 },
    { y: 5.95, radius: 2.00, count: 6, droop: -0.18, width: 1.68 },
    { y: 6.85, radius: 1.72, count: 6, droop: -0.14, width: 1.50 },
    { y: 7.75, radius: 1.44, count: 6, droop: -0.09, width: 1.32 },
    { y: 8.65, radius: 1.15, count: 5, droop: -0.04, width: 1.12 },
    { y: 9.50, radius: 0.88, count: 5, droop: 0.03, width: 0.92 },
    { y: 10.30, radius: 0.62, count: 4, droop: 0.11, width: 0.74 },
    { y: 11.05, radius: 0.40, count: 3, droop: 0.22, width: 0.56 },
  ];

  // Golden-angle staggered contoured 6-vertex V-folded botanical frond boughs:
  //   0: inner base on trunk
  //   1: mid-spine (arched up!)
  //   2: left wing (drooped & angled down for 3D V-fold volume)
  //   3: right wing (drooped & angled down)
  //   4: pointed outer bough tip (upturned slightly like real Picea abies!)
  for (let ti = 0; ti < tiers.length; ti++) {
    const tier = tiers[ti]!;
    const angleOffset = ti * 2.39996; // Golden angle eliminates aligned vertical seams!
    const heightAo = 0.66 + (ti / (tiers.length - 1)) * 0.42;

    for (let bi = 0; bi < tier.count; bi++) {
      const azim =
        angleOffset +
        (bi / tier.count) * Math.PI * 2 +
        (bHash(ti * 17 + bi * 11) - 0.5) * 0.36;
      const yJit = (bHash(ti * 37 + bi * 23) - 0.5) * 0.44;
      const rScale = 0.86 + bHash(ti * 53 + bi * 7) * 0.28;
      const rad = tier.radius * rScale;
      const hw = tier.width * 0.5 * (0.88 + bHash(ti * 29 + bi * 13) * 0.24);

      const cosA = Math.cos(azim);
      const sinA = Math.sin(azim);
      const tx = -sinA;
      const tz = cosA;

      const yBase = tier.y + yJit + 0.52;
      const midR = rad * 0.52;
      const yMidSpine = yBase + tier.droop * midR * 0.65 + 0.18; // Subtle upward arch
      const wingDrop = 0.34 * (1 - ti / tiers.length * 0.55); // Real 3D V-fold thickness!
      const yTip = yBase + tier.droop * rad + 0.12; // Authentic alpine spruce upturned tip!

      const pBase: [number, number, number] = [cosA * 0.08, yBase, sinA * 0.08];
      const pMid: [number, number, number] = [cosA * midR, yMidSpine, sinA * midR];
      const pLeft: [number, number, number] = [
        cosA * (rad * 0.56) - tx * hw,
        yMidSpine - wingDrop,
        sinA * (rad * 0.56) - tz * hw,
      ];
      const pRight: [number, number, number] = [
        cosA * (rad * 0.56) + tx * hw,
        yMidSpine - wingDrop,
        sinA * (rad * 0.56) + tz * hw,
      ];
      const pTip: [number, number, number] = [cosA * rad, yTip, sinA * rad];

      positions.push(...pBase, ...pMid, ...pLeft, ...pRight, ...pTip);

      // Volumetric spherical-bent crown normals (outward & upward)
      const nx = cosA * 0.62;
      const ny = 0.72;
      const nz = sinA * 0.62;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      for (let k = 0; k < 5; k++) {
        normals.push(nx / nLen, ny / nLen, nz / nLen);
      }

      // Contoured botanical UVs (base->0.5,0; mid->0.5,0.52; wings->0.04/0.96,0.55; tip->0.5,0.98)
      uvs.push(0.5, 0.03, 0.5, 0.52, 0.04, 0.56, 0.96, 0.56, 0.5, 0.98);

      // Baked radial inner-trunk AO -> sunlit outer needle tips!
      const aoBase = 0.42 * heightAo;
      const aoMid = 0.76 * heightAo;
      const aoOuter = 1.05 * heightAo;
      colors.push(
        aoBase, aoBase, aoBase,
        aoMid, aoMid, aoMid,
        aoOuter, aoOuter, aoOuter,
        aoOuter, aoOuter, aoOuter,
        aoOuter * 1.04, aoOuter * 1.04, aoOuter * 1.04,
      );

      // 4 triangles forming a contoured 3D V-folded frond diamond
      indices.push(
        cursor, cursor + 2, cursor + 1,
        cursor, cursor + 1, cursor + 3,
        cursor + 2, cursor + 4, cursor + 1,
        cursor + 1, cursor + 4, cursor + 3,
      );
      cursor += 5;
    }
  }

  // Contoured pointed crown spire at the very apex
  for (const rot of [0, Math.PI * 0.5]) {
    const cx = Math.cos(rot) * 0.55;
    const cz = Math.sin(rot) * 0.55;
    positions.push(
      0, 10.6, 0,
      -cx, 11.4, -cz,
      cx, 11.4, cz,
      0, 13.0, 0,
    );
    for (let k = 0; k < 4; k++) normals.push(0, 1, 0);
    uvs.push(0.5, 0.05, 0.08, 0.55, 0.92, 0.55, 0.5, 0.98);
    colors.push(0.85, 0.85, 0.85, 1.02, 1.02, 1.02, 1.02, 1.02, 1.02, 1.08, 1.08, 1.08);
    indices.push(cursor, cursor + 1, cursor + 3, cursor, cursor + 3, cursor + 2);
    cursor += 4;
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  return geom;
}

/**
 * Multi-forked 3D branching Swiss Beech / Maple trunk with flared root base and
 * 5 angled woody primary limbs reaching into the leaf canopy.
 */
export function createBotanicalBeechTrunkGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  // Main trunk with natural slight organic curve
  const pBase = new THREE.Vector3(0, -0.35, 0);
  const pMid = new THREE.Vector3(0.06, 1.5, -0.04);
  const pFork = new THREE.Vector3(0.02, 3.1, 0.03);
  appendWoodLimb(positions, normals, uvs, indices, pBase, pMid, 0.42, 0.28, 7);
  appendWoodLimb(positions, normals, uvs, indices, pMid, pFork, 0.28, 0.22, 7);

  // 5 primary branching limbs radiating into the canopy sub-crowns
  const limbs = [
    { end: new THREE.Vector3(1.85, 5.4, 0.95), rEnd: 0.06 },
    { end: new THREE.Vector3(-1.75, 5.5, 0.85), rEnd: 0.06 },
    { end: new THREE.Vector3(0.65, 6.2, -1.65), rEnd: 0.06 },
    { end: new THREE.Vector3(-1.15, 5.9, -1.35), rEnd: 0.06 },
    { end: new THREE.Vector3(0.15, 7.1, 0.20), rEnd: 0.05 },
  ];
  for (const limb of limbs) {
    const mid = new THREE.Vector3().lerpVectors(pFork, limb.end, 0.55);
    mid.y += 0.22;
    appendWoodLimb(positions, normals, uvs, indices, pFork, mid, 0.14, 0.10, 5);
    appendWoodLimb(positions, normals, uvs, indices, mid, limb.end, 0.10, limb.rEnd, 5);
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

/**
 * Botanical 3D European Beech / Maple canopy composed of 44 tightly-contoured,
 * domed 7-vertex hexagonal leaf-spray shells clustered around the 5 woody limbs.
 * Tight octagonal contour geometry prevents GTAO rectangular card boxes while
 * delivering genuine serrated individual leaf silhouettes & baked interior crown AO!
 */
export function createBotanicalBeechCrownGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let cursor = 0;

  const crownCenter = new THREE.Vector3(0, 5.9, 0);
  const subCrowns = [
    { cx: 0.0, cy: 6.4, cz: 0.0, r: 2.35, count: 10 },
    { cx: 1.85, cy: 5.5, cz: 0.95, r: 1.65, count: 8 },
    { cx: -1.75, cy: 5.6, cz: 0.85, r: 1.70, count: 8 },
    { cx: 0.65, cy: 6.3, cz: -1.65, r: 1.65, count: 7 },
    { cx: -1.15, cy: 6.0, cz: -1.35, r: 1.55, count: 6 },
    { cx: 0.25, cy: 7.4, cz: 0.15, r: 1.45, count: 5 },
  ];

  const vCenter = new THREE.Vector3();
  const nOut = new THREE.Vector3();
  const tangentU = new THREE.Vector3();
  const tangentV = new THREE.Vector3();
  const refUp = new THREE.Vector3(0, 1, 0);
  const refX = new THREE.Vector3(1, 0, 0);

  let clusterIdx = 0;
  for (let si = 0; si < subCrowns.length; si++) {
    const sc = subCrowns[si]!;
    for (let ci = 0; ci < sc.count; ci++) {
      clusterIdx++;
      const r1 = bHash(clusterIdx * 19.7 + 3.1);
      const r2 = bHash(clusterIdx * 43.3 + 7.9);
      const r3 = bHash(clusterIdx * 67.1 + 11.3);

      // Fibonacci-like distribution on each organic sub-crown shell
      const phi = Math.acos(1 - 2 * ((ci + 0.5) / sc.count));
      const theta = ci * 2.39996 + si * 1.3;
      const shellR = sc.r * (0.48 + r1 * 0.54);

      vCenter.set(
        sc.cx + Math.sin(phi) * Math.cos(theta) * shellR,
        sc.cy + Math.cos(phi) * shellR * 0.82,
        sc.cz + Math.sin(phi) * Math.sin(theta) * shellR,
      );

      // Spherical normal pointing away from crown center (smooth volumetric daylight wrap!)
      nOut.subVectors(vCenter, crownCenter);
      const distFromCore = nOut.length();
      nOut.y += 0.85;
      if (nOut.lengthSq() < 1e-4) nOut.set(0, 1, 0);
      else nOut.normalize();

      // Orient leaf-spray dome facing outward + slightly tilted for natural depth from all angles
      const ref = Math.abs(nOut.y) < 0.88 ? refUp : refX;
      tangentU.crossVectors(ref, nOut).normalize();
      tangentV.crossVectors(nOut, tangentU).normalize();

      const sprayR = 1.08 + r2 * 0.62;
      const domeLift = 0.28 + r3 * 0.16;
      const spin = r3 * Math.PI * 2;

      // Radial + vertical crown AO: deep shade inside branches -> bright sunlit outer leaves
      const radialAo = Math.max(0.42, Math.min(1.06, 0.44 + (distFromCore / 3.4) * 0.62));
      const vertAo = Math.max(0.55, Math.min(1.08, 0.58 + ((vCenter.y - 3.8) / 4.4) * 0.50));
      const ao = radialAo * vertAo;

      // Center vertex of domed hexagonal leaf-spray cluster
      const centerIdx = cursor;
      positions.push(
        vCenter.x + nOut.x * domeLift,
        vCenter.y + nOut.y * domeLift,
        vCenter.z + nOut.z * domeLift,
      );
      normals.push(nOut.x, nOut.y, nOut.z);
      uvs.push(0.5, 0.5);
      colors.push(ao * 1.05, ao * 1.05, ao * 1.05);
      cursor++;

      // 6 perimeter vertices hugging the rounded botanical leaf cluster tightly (zero square corners!)
      const sides = 6;
      const ringStart = cursor;
      for (let k = 0; k < sides; k++) {
        const ang = spin + (k / sides) * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const px = vCenter.x + (tangentU.x * ca + tangentV.x * sa) * sprayR;
        const py = vCenter.y + (tangentU.y * ca + tangentV.y * sa) * sprayR;
        const pz = vCenter.z + (tangentU.z * ca + tangentV.z * sa) * sprayR;
        positions.push(px, py, pz);
        normals.push(nOut.x, nOut.y, nOut.z);
        uvs.push(0.5 + ca * 0.46, 0.5 + sa * 0.46);
        colors.push(ao * 0.92, ao * 0.92, ao * 0.92);
        cursor++;
      }

      for (let k = 0; k < sides; k++) {
        const next = (k + 1) % sides;
        indices.push(centerIdx, ringStart + k, ringStart + next);
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  return geom;
}

/**
 * Dense 5-tree jagged Alpine conifer grove geometry for distant hillside forests (75m - 850m).
 * Fully opaque fluted 3-tier crowns (zero GTAO box artifacts) with baked vertical/core AO
 * vertex colors so distant mountainsides look richly carpeted in dark-emerald Swiss forests!
 */
export function createDenseForestGroveGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let cursor = 0;

  const spires = [
    { ox: 0.0, oz: 0.0, h: 17.0, r: 4.1 },
    { ox: -4.2, oz: 2.4, h: 13.8, r: 3.4 },
    { ox: 4.0, oz: -2.2, h: 14.8, r: 3.6 },
    { ox: -2.6, oz: -3.5, h: 12.6, r: 3.1 },
    { ox: 3.1, oz: 3.4, h: 13.2, r: 3.2 },
  ];

  const sides = 6;
  for (let si = 0; si < spires.length; si++) {
    const sp = spires[si]!;
    const tiers = [
      { yBase: 0.4, yTop: sp.h * 0.52, rBase: sp.r, aoBase: 0.46, aoTop: 0.80 },
      { yBase: sp.h * 0.30, yTop: sp.h * 0.78, rBase: sp.r * 0.78, aoBase: 0.62, aoTop: 0.94 },
      { yBase: sp.h * 0.56, yTop: sp.h, rBase: sp.r * 0.52, aoBase: 0.78, aoTop: 1.08 },
    ];
    for (let ti = 0; ti < tiers.length; ti++) {
      const t = tiers[ti]!;
      const apexIdx = cursor;
      positions.push(sp.ox, t.yTop, sp.oz);
      normals.push(0, 1, 0);
      uvs.push(0.5, 1);
      colors.push(t.aoTop, t.aoTop, t.aoTop);
      cursor++;

      const ringStart = cursor;
      const rotOff = si * 1.17 + ti * 0.58;
      for (let k = 0; k < sides; k++) {
        const ang = rotOff + (k / sides) * Math.PI * 2;
        const rJit = t.rBase * (0.82 + bHash(si * 31 + ti * 13 + k * 7) * 0.34);
        const yDroop = (k % 2 === 0 ? -0.35 : 0.15) * (1 - ti * 0.25);
        const cx = Math.cos(ang);
        const cz = Math.sin(ang);
        positions.push(sp.ox + cx * rJit, t.yBase + yDroop, sp.oz + cz * rJit);
        normals.push(cx * 0.58, 0.76, cz * 0.58);
        uvs.push(k / sides, 0);
        colors.push(t.aoBase, t.aoBase, t.aoBase);
        cursor++;
      }
      for (let k = 0; k < sides; k++) {
        const next = (k + 1) % sides;
        indices.push(apexIdx, ringStart + next, ringStart + k);
      }
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  return geom;
}

/**
 * Dense 9-crown irregular European Beech / Oak / Maple broadleaf woodland cluster
 * for Swiss Mittelland & lower alpine hillsides (45m - 1,350m).
 * Uses compact, realistic individual crown diameters (6-9m, NEVER giant balloon spheres!)
 * with jagged organic foliage silhouettes and deep dark interior shadows.
 */
export function createBroadleafForestGroveGeometry(): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let cursor = 0;

  const crowns = [
    { ox: 0.0, oz: 0.0, baseY: 3.2, h: 15.2, r: 4.5 },
    { ox: -5.4, oz: 2.8, baseY: 2.6, h: 13.4, r: 4.0 },
    { ox: 5.2, oz: -2.4, baseY: 2.8, h: 14.0, r: 4.2 },
    { ox: -3.2, oz: -5.0, baseY: 2.4, h: 12.2, r: 3.7 },
    { ox: 3.8, oz: 4.8, baseY: 2.5, h: 12.8, r: 3.9 },
    { ox: -8.2, oz: -2.2, baseY: 2.2, h: 11.6, r: 3.5 },
    { ox: 8.0, oz: 2.6, baseY: 2.3, h: 12.4, r: 3.6 },
    { ox: -0.8, oz: 7.4, baseY: 2.2, h: 11.8, r: 3.6 },
    { ox: 1.2, oz: -7.6, baseY: 2.4, h: 12.6, r: 3.8 },
  ];

  const sides = 7;
  for (let ci = 0; ci < crowns.length; ci++) {
    const cr = crowns[ci]!;
    const domeH = cr.h - cr.baseY;
    const midY = cr.baseY + domeH * 0.48;
    const upperY = cr.baseY + domeH * 0.82;
    const topY = cr.h;
    const rotOff = ci * 1.37;

    // 3 rings (deep dark understory -> jagged wide leafy shoulder -> uneven sunlit upper tuft) + apex
    const ringDefs = [
      { y: cr.baseY * 0.45, rScale: 0.68, ao: 0.24, ny: -0.25 },
      { y: midY, rScale: 1.06, ao: 0.62, ny: 0.32 },
      { y: upperY, rScale: 0.64, ao: 0.94, ny: 0.76 },
    ];

    const ringStarts: number[] = [];
    for (let ri = 0; ri < ringDefs.length; ri++) {
      const rd = ringDefs[ri]!;
      ringStarts.push(cursor);
      for (let k = 0; k < sides; k++) {
        const ang = rotOff + (k / sides) * Math.PI * 2 + ri * 0.45;
        // Strong alternating in/out leafy bough lobes so silhouettes read as organic foliage, never smooth balls!
        const jagged = k % 2 === 0 ? 1.16 : 0.78;
        const lobe = jagged * (0.86 + bHash(ci * 37 + ri * 17 + k * 11) * 0.30);
        const yBumps = (bHash(ci * 53 + ri * 29 + k * 19) - 0.5) * domeH * 0.26;
        const rad = cr.r * rd.rScale * lobe;
        const cx = Math.cos(ang);
        const cz = Math.sin(ang);
        const nLen = Math.hypot(cx, rd.ny, cz);
        positions.push(cr.ox + cx * rad, rd.y + yBumps, cr.oz + cz * rad);
        normals.push(cx / nLen, rd.ny / nLen, cz / nLen);
        uvs.push(k / sides, ri / 3);
        const vAo = rd.ao * (0.76 + bHash(ci * 13 + k * 23) * 0.38);
        colors.push(vAo, vAo, vAo);
        cursor++;
      }
    }

    const apexIdx = cursor;
    positions.push(cr.ox + (bHash(ci * 71) - 0.5) * 1.1, topY, cr.oz + (bHash(ci * 97) - 0.5) * 1.1);
    normals.push(0, 1, 0);
    uvs.push(0.5, 1);
    colors.push(1.12, 1.12, 1.12);
    cursor++;

    // Connect ring 0 -> ring 1 -> ring 2 (outward CCW winding in Y-up right-handed coords)
    for (let ri = 0; ri < 2; ri++) {
      const a0 = ringStarts[ri]!;
      const b0 = ringStarts[ri + 1]!;
      for (let k = 0; k < sides; k++) {
        const next = (k + 1) % sides;
        indices.push(a0 + k, b0 + next, a0 + next);
        indices.push(a0 + k, b0 + k, b0 + next);
      }
    }
    // Cap ring 2 -> apex (outward CCW winding)
    const topRing = ringStarts[2]!;
    for (let k = 0; k < sides; k++) {
      const next = (k + 1) % sides;
      indices.push(apexIdx, topRing + next, topRing + k);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geom.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geom.setIndex(indices);
  return geom;
}
