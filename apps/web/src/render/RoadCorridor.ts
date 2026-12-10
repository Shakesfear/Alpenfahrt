import * as THREE from 'three';
import { FloatingOrigin } from '@swiss-cycling/geo';
import type { RoutePackage, SurfaceType } from '@swiss-cycling/shared';

function createAsphaltTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Base dark Swiss alpine asphalt
  ctx.fillStyle = '#33363b';
  ctx.fillRect(0, 0, 512, 512);

  // Fine mineral aggregate noise
  const imgData = ctx.getImageData(0, 0, 512, 512);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = ((Math.sin(i * 12.9898) * 43758.5453) % 1) * 18 - 9;
    d[i] = Math.max(0, Math.min(255, d[i]! + n));
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1]! + n));
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2]! + n));
  }
  ctx.putImageData(imgData, 0, 0);

  // Subtle darker tire wear tracks
  const grad = ctx.createLinearGradient(0, 0, 512, 0);
  grad.addColorStop(0.0, 'rgba(20,22,25,0.25)');
  grad.addColorStop(0.25, 'rgba(10,12,15,0.18)');
  grad.addColorStop(0.5, 'rgba(65,68,72,0.08)');
  grad.addColorStop(0.75, 'rgba(10,12,15,0.18)');
  grad.addColorStop(1.0, 'rgba(20,22,25,0.25)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 512, 512);

  // Crisp Swiss white road edge lines
  ctx.fillStyle = 'rgba(238, 240, 242, 0.9)';
  ctx.fillRect(24, 0, 10, 512);
  ctx.fillRect(478, 0, 10, 512);

  // Dashed center lane line
  ctx.fillStyle = 'rgba(235, 238, 240, 0.82)';
  ctx.fillRect(252, 48, 8, 180);
  ctx.fillRect(252, 304, 8, 180);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

function createCobblestoneTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  // Dark mortar joints (Gotthard Tremola granite setts)
  ctx.fillStyle = '#2d2b28';
  ctx.fillRect(0, 0, 512, 512);

  const rows = 16;
  const cols = 12;
  const cellH = 512 / rows;
  const cellW = 512 / cols;

  for (let r = 0; r < rows; r++) {
    const offset = (r % 2) * (cellW * 0.5);
    for (let c = -1; c <= cols; c++) {
      const seed = Math.sin((r * 31 + c * 17) * 12.9898) * 43758.5453;
      const frac = seed - Math.floor(seed);
      const shade = Math.floor(108 + frac * 54);
      const warm = Math.floor(frac * 12);
      ctx.fillStyle = `rgb(${shade + warm}, ${shade + Math.floor(warm * 0.5)}, ${shade - 4})`;
      const x = c * cellW + offset + 2.5;
      const y = r * cellH + 2.5;
      ctx.fillRect(x, y, cellW - 5, cellH - 5);
    }
  }

  // Granite curb borders along Tremola
  ctx.fillStyle = '#8b8a86';
  ctx.fillRect(0, 0, 18, 512);
  ctx.fillRect(494, 0, 18, 512);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Builds the 3D road corridor mesh along a RoutePackage:
 * - Conformal spline road surface split by surface type (asphalt vs. cobblestone)
 * - Terrain-stitching alpine stone embankment skirts on both edges
 * - Instanced Swiss roadside delineator posts (Leitpfosten)
 * - Concrete tunnel & avalanche gallery arches
 * - Preview alpine spruce trees along subalpine road verges
 */
export class RoadCorridor {
  public readonly group = new THREE.Group();
  private readonly disposables: Array<{ dispose: () => void }> = [];
  private asphaltMaterial: THREE.MeshStandardMaterial | null = null;
  private cobbleMaterial: THREE.MeshStandardMaterial | null = null;

  constructor() {
    this.group.name = 'RoadCorridorGroup';
  }

  public shiftOrigin(delta: { x: number; y: number; z: number }): void {
    this.group.position.x += delta.x;
    this.group.position.y += delta.y;
    this.group.position.z += delta.z;
  }

  public setWetness(wetness: number): void {
    const w = Math.max(0, Math.min(1, wetness));
    if (this.asphaltMaterial) {
      this.asphaltMaterial.roughness = 0.86 - w * 0.68; // Dry matte -> wet reflective
      this.asphaltMaterial.metalness = w * 0.18;
      this.asphaltMaterial.color.setScalar(1.0 - w * 0.32);
    }
    if (this.cobbleMaterial) {
      this.cobbleMaterial.roughness = 0.9 - w * 0.58;
      this.cobbleMaterial.metalness = w * 0.12;
      this.cobbleMaterial.color.setScalar(1.0 - w * 0.28);
    }
  }

  public build(route: RoutePackage, origin: FloatingOrigin): void {
    this.clear();
    this.group.position.set(0, 0, 0);

    const stations = route.stations;
    if (stations.length < 2) return;

    const asphaltTex = createAsphaltTexture();
    const cobbleTex = createCobblestoneTexture();
    this.disposables.push(asphaltTex, cobbleTex);

    this.asphaltMaterial = new THREE.MeshStandardMaterial({
      map: asphaltTex,
      roughness: 0.86,
      metalness: 0.0,
    });
    this.cobbleMaterial = new THREE.MeshStandardMaterial({
      map: cobbleTex,
      roughness: 0.9,
      metalness: 0.0,
    });
    const skirtMaterial = new THREE.MeshStandardMaterial({
      color: 0x62605b,
      roughness: 0.96,
      metalness: 0.0,
    });
    const tunnelMaterial = new THREE.MeshStandardMaterial({
      color: 0x46484c,
      roughness: 0.92,
      metalness: 0.05,
      side: THREE.DoubleSide,
    });
    this.disposables.push(
      this.asphaltMaterial,
      this.cobbleMaterial,
      skirtMaterial,
      tunnelMaterial,
    );

    // Precompute local positions & lateral right vectors for all stations
    const centers: THREE.Vector3[] = new Array(stations.length);
    const rights: THREE.Vector3[] = new Array(stations.length);
    const forwards: THREE.Vector3[] = new Array(stations.length);
    const localScratch = { x: 0, y: 0, z: 0 };

    for (let i = 0; i < stations.length; i++) {
      const s = stations[i]!;
      origin.lv95ToLocal({ east: s.east, north: s.north, elevation: s.elevationM }, localScratch);
      // Raise road surface slightly (+0.15m) so it clears quantized-mesh chords cleanly
      centers[i] = new THREE.Vector3(localScratch.x, localScratch.y + 0.15, localScratch.z);
    }

    const up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < stations.length; i++) {
      const prev = centers[Math.max(0, i - 1)]!;
      const next = centers[Math.min(stations.length - 1, i + 1)]!;
      const fwd = new THREE.Vector3().subVectors(next, prev);
      if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
      else fwd.normalize();
      forwards[i] = fwd;
      rights[i] = new THREE.Vector3().crossVectors(fwd, up).normalize();
    }

    // 1. Build road surface meshes grouped by surface type (asphalt vs. cobblestone)
    const buildSurfaceMesh = (targetSurface: SurfaceType, mat: THREE.Material) => {
      const pos: number[] = [];
      const uvs: number[] = [];
      const idx: number[] = [];
      let vCursor = 0;

      for (let i = 0; i < stations.length - 1; i++) {
        const s0 = stations[i]!;
        const s1 = stations[i + 1]!;
        const isMatch =
          targetSurface === 'cobblestone'
            ? s0.surface === 'cobblestone'
            : s0.surface !== 'cobblestone';
        if (!isMatch) continue;

        const c0 = centers[i]!;
        const c1 = centers[i + 1]!;
        const r0 = rights[i]!;
        const r1 = rights[i + 1]!;
        const hw0 = s0.roadWidthM * 0.5;
        const hw1 = s1.roadWidthM * 0.5;

        const l0x = c0.x - r0.x * hw0;
        const l0y = c0.y;
        const l0z = c0.z - r0.z * hw0;
        const r0x = c0.x + r0.x * hw0;
        const r0y = c0.y;
        const r0z = c0.z + r0.z * hw0;

        const l1x = c1.x - r1.x * hw1;
        const l1y = c1.y;
        const l1z = c1.z - r1.z * hw1;
        const r1x = c1.x + r1.x * hw1;
        const r1y = c1.y;
        const r1z = c1.z + r1.z * hw1;

        const vScale = targetSurface === 'cobblestone' ? 0.25 : 0.1;
        const v0 = s0.distanceM * vScale;
        const v1 = s1.distanceM * vScale;

        pos.push(l0x, l0y, l0z, r0x, r0y, r0z, l1x, l1y, l1z, r1x, r1y, r1z);
        uvs.push(0, v0, 1, v0, 0, v1, 1, v1);
        idx.push(vCursor, vCursor + 1, vCursor + 2, vCursor + 1, vCursor + 3, vCursor + 2);
        vCursor += 4;
      }

      if (vCursor === 0) return;
      const geom = new THREE.BufferGeometry();
      geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geom.setIndex(idx);
      geom.computeVertexNormals();
      this.disposables.push(geom);

      const mesh = new THREE.Mesh(geom, mat);
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      this.group.add(mesh);
    };

    buildSurfaceMesh('asphalt', this.asphaltMaterial);
    buildSurfaceMesh('cobblestone', this.cobbleMaterial);

    // 2. Build downward alpine embankment skirts on both road edges (anchors road into steep terrain)
    const skirtPos: number[] = [];
    const skirtIdx: number[] = [];
    let sCursor = 0;
    const skirtDropM = 18;
    const skirtOutM = 2.8;

    for (let i = 0; i < stations.length - 1; i++) {
      const c0 = centers[i]!;
      const c1 = centers[i + 1]!;
      const r0 = rights[i]!;
      const r1 = rights[i + 1]!;
      const hw0 = stations[i]!.roadWidthM * 0.5;
      const hw1 = stations[i + 1]!.roadWidthM * 0.5;

      for (const side of [-1, 1]) {
        const top0x = c0.x + r0.x * hw0 * side;
        const top0y = c0.y - 0.03;
        const top0z = c0.z + r0.z * hw0 * side;

        const bot0x = c0.x + r0.x * (hw0 + skirtOutM) * side;
        const bot0y = c0.y - skirtDropM;
        const bot0z = c0.z + r0.z * (hw0 + skirtOutM) * side;

        const top1x = c1.x + r1.x * hw1 * side;
        const top1y = c1.y - 0.03;
        const top1z = c1.z + r1.z * hw1 * side;

        const bot1x = c1.x + r1.x * (hw1 + skirtOutM) * side;
        const bot1y = c1.y - skirtDropM;
        const bot1z = c1.z + r1.z * (hw1 + skirtOutM) * side;

        skirtPos.push(
          top0x, top0y, top0z,
          bot0x, bot0y, bot0z,
          top1x, top1y, top1z,
          bot1x, bot1y, bot1z,
        );
        if (side > 0) {
          skirtIdx.push(sCursor, sCursor + 1, sCursor + 2, sCursor + 1, sCursor + 3, sCursor + 2);
        } else {
          skirtIdx.push(sCursor, sCursor + 2, sCursor + 1, sCursor + 1, sCursor + 2, sCursor + 3);
        }
        sCursor += 4;
      }
    }

    const skirtGeom = new THREE.BufferGeometry();
    skirtGeom.setAttribute('position', new THREE.Float32BufferAttribute(skirtPos, 3));
    skirtGeom.setIndex(skirtIdx);
    skirtGeom.computeVertexNormals();
    this.disposables.push(skirtGeom);
    const skirtMesh = new THREE.Mesh(skirtGeom, skirtMaterial);
    skirtMesh.receiveShadow = true;
    this.group.add(skirtMesh);

    // 3. Build Tunnel & Avalanche Gallery concrete arches
    this.buildTunnelsAndGalleries(stations, centers, rights, tunnelMaterial);

    // 4. Instanced Swiss Roadside Delineator Posts (Leitpfosten) every ~35m
    this.buildLeitpfosten(stations, centers, rights, forwards);

    // 5. Preview GPU-Instanced Alpine Spruce Trees (below 1950m treeline)
    this.buildPreviewAlpineSpruce(stations, centers, rights);
  }

  private buildTunnelsAndGalleries(
    stations: RoutePackage['stations'],
    centers: THREE.Vector3[],
    rights: THREE.Vector3[],
    mat: THREE.Material,
  ): void {
    const pos: number[] = [];
    const idx: number[] = [];
    let cursor = 0;
    const archSteps = 8;

    for (let i = 0; i < stations.length - 1; i++) {
      const s0 = stations[i]!;
      if (s0.structure !== 'tunnel' && s0.structure !== 'gallery') continue;

      const c0 = centers[i]!;
      const c1 = centers[i + 1]!;
      const r0 = rights[i]!;
      const r1 = rights[i + 1]!;
      const radius0 = s0.roadWidthM * 0.58;
      const radius1 = stations[i + 1]!.roadWidthM * 0.58;
      const height = 4.8;

      // Full arch for tunnel; open-right mountain gallery roof for avalanche gallery
      const startAngle = s0.structure === 'gallery' ? Math.PI * 0.15 : 0;
      const endAngle = Math.PI;

      for (let a = 0; a < archSteps; a++) {
        const ang0 = startAngle + (a / archSteps) * (endAngle - startAngle);
        const ang1 = startAngle + ((a + 1) / archSteps) * (endAngle - startAngle);

        const x00 = Math.cos(ang0) * radius0;
        const y00 = Math.sin(ang0) * height;
        const x01 = Math.cos(ang1) * radius0;
        const y01 = Math.sin(ang1) * height;

        const x10 = Math.cos(ang0) * radius1;
        const y10 = Math.sin(ang0) * height;
        const x11 = Math.cos(ang1) * radius1;
        const y11 = Math.sin(ang1) * height;

        pos.push(
          c0.x + r0.x * x00, c0.y + y00, c0.z + r0.z * x00,
          c0.x + r0.x * x01, c0.y + y01, c0.z + r0.z * x01,
          c1.x + r1.x * x10, c1.y + y10, c1.z + r1.z * x10,
          c1.x + r1.x * x11, c1.y + y11, c1.z + r1.z * x11,
        );
        idx.push(cursor, cursor + 2, cursor + 1, cursor + 1, cursor + 2, cursor + 3);
        cursor += 4;
      }
    }

    if (cursor === 0) return;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geom.setIndex(idx);
    geom.computeVertexNormals();
    this.disposables.push(geom);
    const mesh = new THREE.Mesh(geom, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private buildLeitpfosten(
    stations: RoutePackage['stations'],
    centers: THREE.Vector3[],
    rights: THREE.Vector3[],
    forwards: THREE.Vector3[],
  ): void {
    const matrices: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();
    let lastDist = -100;

    for (let i = 0; i < stations.length; i++) {
      const s = stations[i]!;
      if (s.distanceM - lastDist < 35) continue;
      if (s.structure === 'tunnel') continue;
      lastDist = s.distanceM;

      const c = centers[i]!;
      const r = rights[i]!;
      const f = forwards[i]!;
      const offset = s.roadWidthM * 0.5 + 0.45;
      const yaw = Math.atan2(f.x, f.z);

      for (const side of [-1, 1]) {
        dummy.position.set(c.x + r.x * offset * side, c.y + 0.5, c.z + r.z * offset * side);
        dummy.rotation.set(0, yaw, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        matrices.push(dummy.matrix.clone());
      }
    }

    if (matrices.length === 0) return;
    const postGeom = new THREE.BoxGeometry(0.11, 1.0, 0.05);
    const postMat = new THREE.MeshStandardMaterial({ color: 0xf1f3f5, roughness: 0.5 });
    const inst = new THREE.InstancedMesh(postGeom, postMat, matrices.length);
    for (let i = 0; i < matrices.length; i++) {
      inst.setMatrixAt(i, matrices[i]!);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.castShadow = true;
    this.disposables.push(postGeom, postMat);
    this.group.add(inst);
  }

  private buildPreviewAlpineSpruce(
    stations: RoutePackage['stations'],
    centers: THREE.Vector3[],
    rights: THREE.Vector3[],
  ): void {
    const trunkMatrices: THREE.Matrix4[] = [];
    const foliageMatrices: THREE.Matrix4[] = [];
    const dummy = new THREE.Object3D();

    for (let i = 0; i < stations.length; i += 2) {
      const s = stations[i]!;
      // Alpine treeline cutoff (~1950m)
      if (s.elevationM > 1960 || s.structure === 'tunnel') continue;

      const density = s.elevationM > 1750 ? 0.35 : 0.75;
      const c = centers[i]!;
      const r = rights[i]!;

      for (const side of [-1, 1]) {
        const hash = Math.abs(Math.sin(i * 12.9898 + side * 78.233) * 43758.5453) % 1;
        if (hash > density) continue;

        const hash2 = Math.abs(Math.sin(i * 93.989 + side * 19.1) * 29183.21) % 1;
        const distFromRoad = s.roadWidthM * 0.5 + 5 + hash2 * 28;
        const scale = (0.75 + hash * 0.85) * (s.elevationM > 1700 ? 0.78 : 1.0);
        // Slightly sink base so trees seat naturally on alpine slopes
        const x = c.x + r.x * distFromRoad * side;
        const z = c.z + r.z * distFromRoad * side;
        const y = c.y - 1.4 - hash2 * 2.5;

        dummy.position.set(x, y + 2.2 * scale, z);
        dummy.rotation.set(0, hash2 * Math.PI * 2, 0);
        dummy.scale.set(scale, scale, scale);
        dummy.updateMatrix();
        trunkMatrices.push(dummy.matrix.clone());

        dummy.position.set(x, y + 6.8 * scale, z);
        dummy.scale.set(scale, scale, scale);
        dummy.updateMatrix();
        foliageMatrices.push(dummy.matrix.clone());
      }
    }

    if (trunkMatrices.length === 0) return;

    const trunkGeom = new THREE.CylinderGeometry(0.18, 0.32, 4.4, 6);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4b382a, roughness: 0.95 });
    const trunkInst = new THREE.InstancedMesh(trunkGeom, trunkMat, trunkMatrices.length);

    const coneGeom = new THREE.ConeGeometry(2.3, 9.5, 7);
    const coneMat = new THREE.MeshStandardMaterial({ color: 0x24422a, roughness: 0.9 });
    const coneInst = new THREE.InstancedMesh(coneGeom, coneMat, foliageMatrices.length);

    for (let i = 0; i < trunkMatrices.length; i++) {
      trunkInst.setMatrixAt(i, trunkMatrices[i]!);
      coneInst.setMatrixAt(i, foliageMatrices[i]!);
    }
    trunkInst.instanceMatrix.needsUpdate = true;
    coneInst.instanceMatrix.needsUpdate = true;
    coneInst.castShadow = true;
    coneInst.receiveShadow = true;

    this.disposables.push(trunkGeom, trunkMat, coneGeom, coneMat);
    this.group.add(trunkInst, coneInst);
  }

  public clear(): void {
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0]!);
    }
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables.length = 0;
    this.asphaltMaterial = null;
    this.cobbleMaterial = null;
  }

  public dispose(): void {
    this.clear();
  }
}
