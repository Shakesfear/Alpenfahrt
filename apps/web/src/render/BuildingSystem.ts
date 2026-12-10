import * as THREE from 'three';
import { FloatingOrigin } from '@swiss-cycling/geo';
import type {
  BuildingFootprint,
  BuildingStyle,
  RoutePackage,
} from '@swiss-cycling/shared';

interface FacadeTexturePair {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
}

interface MeshAccumulator {
  positions: number[];
  uvs: number[];
  indices: number[];
  vertexCount: number;
}

function createAccumulator(): MeshAccumulator {
  return { positions: [], uvs: [], indices: [], vertexCount: 0 };
}

function pushQuad(
  acc: MeshAccumulator,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  dx: number,
  dy: number,
  dz: number,
  u0: number,
  v0: number,
  u1: number,
  v1: number,
): void {
  const base = acc.vertexCount;
  acc.positions.push(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz);
  acc.uvs.push(u0, v0, u1, v0, u1, v1, u0, v1);
  acc.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  acc.vertexCount += 4;
}

function pushTriangle(
  acc: MeshAccumulator,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  cx: number,
  cy: number,
  cz: number,
  au: number,
  av: number,
  bu: number,
  bv: number,
  cu: number,
  cv: number,
): void {
  const base = acc.vertexCount;
  acc.positions.push(ax, ay, az, bx, by, bz, cx, cy, cz);
  acc.uvs.push(au, av, bu, bv, cu, cv);
  acc.indices.push(base, base + 1, base + 2);
  acc.vertexCount += 3;
}

function finalizeAccumulator(acc: MeshAccumulator): THREE.BufferGeometry | null {
  if (acc.indices.length === 0) return null;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(acc.positions, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(acc.uvs, 2));
  geom.setIndex(acc.indices);
  geom.computeVertexNormals();
  geom.computeBoundingSphere();
  return geom;
}

function hash1(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * Generates repeatable tileable Swiss building facade textures (albedo + glowing night windows)
 * across 6 authentic alpine architectural archetypes.
 */
function createSwissFacadeTextures(style: BuildingStyle): FacadeTexturePair {
  const w = 512;
  const h = 512;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  const emCanvas = document.createElement('canvas');
  emCanvas.width = w;
  emCanvas.height = h;
  const emCtx = emCanvas.getContext('2d')!;
  emCtx.fillStyle = '#000000';
  emCtx.fillRect(0, 0, w, h);

  if (style === 'chalet') {
    ctx.fillStyle = '#e6dfd1';
    ctx.fillRect(0, h * 0.66, w, h * 0.34);
    ctx.fillStyle = '#5c3c24';
    ctx.fillRect(0, 0, w, h * 0.66);
    const planks = 26;
    const ph = (h * 0.66) / planks;
    for (let p = 0; p < planks; p++) {
      const y = p * ph;
      const shade = Math.round((hash1(p * 13.7) - 0.5) * 24);
      ctx.fillStyle = `rgb(${92 + shade}, ${60 + Math.round(shade * 0.7)}, ${36 + Math.round(shade * 0.5)})`;
      ctx.fillRect(0, y, w, ph - 1.5);
      ctx.fillStyle = '#2d1c10';
      ctx.fillRect(0, y + ph - 1.5, w, 1.5);
    }
    ctx.fillStyle = '#362113';
    ctx.fillRect(0, h * 0.64, w, 14);
  } else if (style === 'village_stucco') {
    ctx.fillStyle = '#ece4d4';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 1000; i++) {
      const rx = hash1(i * 5.7) * w;
      const ry = hash1(i * 11.3) * h;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(90,75,55,0.04)' : 'rgba(255,255,255,0.05)';
      ctx.fillRect(rx, ry, 8, 8);
    }
    ctx.fillStyle = '#8b8a84';
    ctx.fillRect(0, h - 38, w, 38);
  } else if (style === 'alpine_hospice') {
    ctx.fillStyle = '#75746e';
    ctx.fillRect(0, 0, w, h);
    const rows = 14;
    const cols = 7;
    const rh = h / rows;
    const cw = w / cols;
    for (let r = 0; r < rows; r++) {
      const off = (r % 2) * (cw * 0.5);
      for (let c = -1; c <= cols; c++) {
        const s = Math.round(108 + hash1(r * 23 + c * 17) * 40);
        ctx.fillStyle = `rgb(${s + 3},${s + 1},${s - 2})`;
        ctx.fillRect(c * cw + off + 2, r * rh + 2, cw - 4, rh - 4);
      }
    }
  } else if (style === 'barn') {
    // Weathered sun-darkened Swiss wooden alpine barn (Stall / Maiensäss)
    ctx.fillStyle = '#473322';
    ctx.fillRect(0, 0, w, h);
    for (let x = 0; x < w; x += 24) {
      const shade = Math.round((hash1(x * 7.1) - 0.5) * 26);
      ctx.fillStyle = `rgb(${74 + shade}, ${54 + Math.round(shade * 0.8)}, ${38 + Math.round(shade * 0.6)})`;
      ctx.fillRect(x, 0, 22, h);
      ctx.fillStyle = '#23170d';
      ctx.fillRect(x + 22, 0, 2, h);
    }
    // Stone lower barn base
    ctx.fillStyle = '#797772';
    ctx.fillRect(0, h * 0.72, w, h * 0.28);
    // Large timber barn door
    ctx.fillStyle = '#382516';
    ctx.fillRect(w * 0.34, h * 0.52, w * 0.32, h * 0.48);
  } else if (style === 'church') {
    // Crisp whitewashed Swiss alpine parish church walls
    ctx.fillStyle = '#f4f2ec';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#9b9a94';
    ctx.fillRect(0, h - 46, w, 46);
    // Tall arched lancet church windows
    for (const cx of [w * 0.25, w * 0.5, w * 0.75]) {
      ctx.fillStyle = '#334155';
      ctx.beginPath();
      ctx.arc(cx, h * 0.34, 24, Math.PI, 0);
      ctx.lineTo(cx + 24, h * 0.66);
      ctx.lineTo(cx - 24, h * 0.66);
      ctx.closePath();
      ctx.fill();

      emCtx.fillStyle = '#ffd28a';
      emCtx.beginPath();
      emCtx.arc(cx, h * 0.34, 20, Math.PI, 0);
      emCtx.lineTo(cx + 20, h * 0.64);
      emCtx.lineTo(cx - 20, h * 0.64);
      emCtx.closePath();
      emCtx.fill();
    }
  } else {
    // Modern Swiss concrete & glass facade
    ctx.fillStyle = '#cbd5e1';
    ctx.fillRect(0, 0, w, h);
    for (let r = 0; r < 3; r++) {
      const y = 38 + r * 155;
      ctx.fillStyle = '#334155';
      ctx.fillRect(24, y, w - 48, 92);
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(0, y + 106, w, 10);
      if (r < 2) {
        emCtx.fillStyle = '#ffe2a8';
        emCtx.fillRect(36, y + 8, w * 0.42, 76);
      }
    }
  }

  // Draw Swiss shuttered windows for residential / chalet / hospice archetypes
  if (style === 'chalet' || style === 'village_stucco' || style === 'alpine_hospice') {
    const shutterColor =
      style === 'chalet' ? '#1e4d32' : style === 'village_stucco' ? '#7f1d1d' : '#334155';
    const rowsY = [0.22, 0.52, 0.79];
    const colsX = [0.2, 0.5, 0.8];

    for (let r = 0; r < rowsY.length; r++) {
      for (let c = 0; c < colsX.length; c++) {
        const cx = colsX[c]! * w;
        const cy = rowsY[r]! * h;
        const winW = 54;
        const winH = 72;
        const x0 = cx - winW / 2;
        const y0 = cy - winH / 2;

        ctx.fillStyle = shutterColor;
        ctx.fillRect(x0 - 20, y0, 18, winH);
        ctx.fillRect(x0 + winW + 2, y0, 18, winH);

        ctx.fillStyle = '#f3f1ec';
        ctx.fillRect(x0 - 3, y0 - 3, winW + 6, winH + 6);

        const isLit = hash1(r * 19 + c * 37 + style.length * 7) > 0.42;
        ctx.fillStyle = isLit ? '#374250' : '#1f2937';
        ctx.fillRect(x0 + 3, y0 + 3, winW - 6, winH - 6);

        ctx.fillStyle = '#f3f1ec';
        ctx.fillRect(cx - 2, y0, 4, winH);
        ctx.fillRect(x0, cy - 2, winW, 4);

        if (style === 'chalet' && r < 2) {
          ctx.fillStyle = '#4a2e1a';
          ctx.fillRect(x0 - 4, y0 + winH + 2, winW + 8, 11);
          ctx.fillStyle = '#dc2626';
          for (let fx = x0 + 4; fx < x0 + winW - 4; fx += 11) {
            ctx.beginPath();
            ctx.arc(fx, y0 + winH - 2, 3.6, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        if (isLit) {
          emCtx.fillStyle = '#ffbe6b';
          emCtx.fillRect(x0 + 5, y0 + 5, winW - 10, winH - 10);
          emCtx.fillStyle = '#000000';
          emCtx.fillRect(cx - 2, y0, 4, winH);
          emCtx.fillRect(x0, cy - 2, winW, 4);
        }
      }
    }
  }

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.anisotropy = 8;

  const emissiveMap = new THREE.CanvasTexture(emCanvas);
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  emissiveMap.wrapS = THREE.RepeatWrapping;
  emissiveMap.wrapT = THREE.RepeatWrapping;
  return { map, emissiveMap };
}

function createRoofTexture(kind: 'slate' | 'terracotta' | 'metal'): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  if (kind === 'metal') {
    ctx.fillStyle = '#64748b';
    ctx.fillRect(0, 0, size, size);
    for (let x = 0; x < size; x += 20) {
      ctx.fillStyle = '#475569';
      ctx.fillRect(x, 0, 3, size);
      ctx.fillStyle = '#94a3b8';
      ctx.fillRect(x + 3, 0, 2, size);
    }
  } else {
    ctx.fillStyle = kind === 'slate' ? '#363b42' : '#8f3f2b';
    ctx.fillRect(0, 0, size, size);
    const rows = 16;
    const cols = 12;
    const rh = size / rows;
    const cw = size / cols;
    for (let r = 0; r < rows; r++) {
      const off = (r % 2) * (cw * 0.5);
      for (let c = -1; c <= cols; c++) {
        const v = (hash1(r * 29 + c * 13) - 0.5) * 26;
        if (kind === 'slate') {
          const s = Math.round(62 + v);
          ctx.fillStyle = `rgb(${s},${s + 3},${s + 7})`;
        } else {
          ctx.fillStyle = `rgb(${Math.round(154 + v)},${Math.round(69 + v * 0.5)},${Math.round(46 + v * 0.4)})`;
        }
        ctx.fillRect(c * cw + off + 1, r * rh + 1, cw - 2, rh - 2);
        ctx.fillStyle = 'rgba(0,0,0,0.28)';
        ctx.fillRect(c * cw + off, r * rh + rh - 2, cw, 2);
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Real-World OpenStreetMap + Swiss Procedural Architecture Renderer:
 * - Renders exact real OSM building polygons (snapped to swissALTI3D ground elevation)
 *   batched into <10 total draw calls (merged by architectural style & roof material).
 * - Extrudes deep 7.5m stone foundations into sloping Swiss hillsides so houses never float.
 * - Generates true overhanging pitched gabled roofs aligned to each rectangular building's
 *   long ridge axis, sloped pyramidal roofs on irregular/church footprints, and flat roofs on modern halls.
 */
export class BuildingSystem {
  public readonly group = new THREE.Group();
  private readonly disposables: Array<{ dispose: () => void }> = [];
  private readonly facadeMaterials = new Map<BuildingStyle, THREE.MeshStandardMaterial>();
  private readonly roofMaterials = new Map<'slate' | 'terracotta' | 'metal', THREE.MeshStandardMaterial>();
  private plinthMaterial: THREE.MeshStandardMaterial | null = null;

  private loadedCount = 0;
  private sourceKind: 'osm' | 'procedural' | 'none' = 'none';

  constructor() {
    this.group.name = 'SwissBuildingsGroup';
  }

  public getStats(): { count: number; source: 'osm' | 'procedural' | 'none' } {
    return { count: this.loadedCount, source: this.sourceKind };
  }

  public shiftOrigin(delta: { x: number; y: number; z: number }): void {
    this.group.position.x += delta.x;
    this.group.position.y += delta.y;
    this.group.position.z += delta.z;
  }

  public updateLighting(timeOfDayHours: number, fogDensity: number): void {
    const isEvening = timeOfDayHours > 18.2 || timeOfDayHours < 6.8;
    const duskStrength = isEvening
      ? timeOfDayHours > 18.2
        ? Math.min(1, (timeOfDayHours - 18.2) / 1.4)
        : Math.min(1, (6.8 - timeOfDayHours) / 1.4)
      : 0;
    const glow = Math.max(duskStrength * 1.95, fogDensity * 0.72);
    for (const mat of this.facadeMaterials.values()) {
      mat.emissiveIntensity = glow;
    }
  }

  private ensureMaterials(): void {
    if (this.facadeMaterials.size > 0) return;

    const styles: BuildingStyle[] = [
      'chalet',
      'village_stucco',
      'alpine_hospice',
      'barn',
      'church',
      'modern',
    ];
    for (const style of styles) {
      const pair = createSwissFacadeTextures(style);
      const mat = new THREE.MeshStandardMaterial({
        map: pair.map,
        emissive: new THREE.Color(0xffb55a),
        emissiveMap: pair.emissiveMap,
        emissiveIntensity: 0.15,
        roughness: style === 'modern' ? 0.65 : 0.86,
        metalness: style === 'modern' ? 0.12 : 0.02,
      });
      this.facadeMaterials.set(style, mat);
      this.disposables.push(pair.map, pair.emissiveMap, mat);
    }

    for (const kind of ['slate', 'terracotta', 'metal'] as const) {
      const tex = createRoofTexture(kind);
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: kind === 'metal' ? 0.48 : 0.8,
        metalness: kind === 'metal' ? 0.45 : 0.04,
        side: THREE.DoubleSide,
      });
      this.roofMaterials.set(kind, mat);
      this.disposables.push(tex, mat);
    }

    this.plinthMaterial = new THREE.MeshStandardMaterial({
      color: 0x676661,
      roughness: 0.95,
      metalness: 0.0,
    });
    this.disposables.push(this.plinthMaterial);
  }

  /**
   * Build merged high-performance 3D meshes from real OpenStreetMap building footprints.
   */
  public buildFromOsmFootprints(
    buildings: readonly BuildingFootprint[],
    origin: FloatingOrigin,
  ): void {
    this.clearMeshesOnly();
    this.ensureMaterials();
    this.group.position.set(0, 0, 0);

    if (buildings.length === 0) {
      this.loadedCount = 0;
      this.sourceKind = 'none';
      return;
    }

    const wallAccs: Record<BuildingStyle, MeshAccumulator> = {
      chalet: createAccumulator(),
      village_stucco: createAccumulator(),
      alpine_hospice: createAccumulator(),
      barn: createAccumulator(),
      church: createAccumulator(),
      modern: createAccumulator(),
    };
    const roofAccs: Record<'slate' | 'terracotta' | 'metal', MeshAccumulator> = {
      slate: createAccumulator(),
      terracotta: createAccumulator(),
      metal: createAccumulator(),
    };
    const plinthAcc = createAccumulator();

    const localScratch = { x: 0, y: 0, z: 0 };

    for (const b of buildings) {
      const wallAcc = wallAccs[b.style];
      const roofAcc = roofAccs[b.roofMaterial];

      // Convert real OSM LV95 footprint vertices into FloatingOrigin local (x, z)
      origin.lv95ToLocal(b.centroidLV95, localScratch);
      const groundY = localScratch.y;
      const topY = groundY + b.heightM;
      const plinthBottomY = groundY - 7.5;

      const pts: Array<[number, number]> = [];
      let cx = 0;
      let cz = 0;
      for (const [east, north] of b.footprintLV95) {
        origin.lv95ToLocal({ east, north, elevation: b.centroidLV95.elevation }, localScratch);
        pts.push([localScratch.x, localScratch.z]);
        cx += localScratch.x;
        cz += localScratch.z;
      }
      cx /= pts.length;
      cz /= pts.length;

      // In Three.js (x = East, z = -North), LV95 CCW becomes CW when viewed from +Y.
      // Check signed area in (x, z) so wall outward normals always face exterior!
      let areaXZ = 0;
      for (let i = 0; i < pts.length; i++) {
        const [x0, z0] = pts[i]!;
        const [x1, z1] = pts[(i + 1) % pts.length]!;
        areaXZ += x0 * z1 - x1 * z0;
      }
      // Make clockwise in (x, z) so edge (p0 -> p1) with +Y up gives outward normal via right-hand rule
      if (areaXZ > 0) pts.reverse();

      // 1. Extrude Walls & Deep Slope-Grounding Stone Plinth along exact OSM polygon edges
      let perimU = 0;
      const vRepeat = Math.max(1, Math.round(b.heightM / 7.5));
      for (let i = 0; i < pts.length; i++) {
        const [x0, z0] = pts[i]!;
        const [x1, z1] = pts[(i + 1) % pts.length]!;
        const edgeLen = Math.hypot(x1 - x0, z1 - z0);
        if (edgeLen < 0.2) continue;

        const nextU = perimU + edgeLen / 9.0;
        // Main facade wall
        pushQuad(
          wallAcc,
          x0, groundY, z0,
          x1, groundY, z1,
          x1, topY, z1,
          x0, topY, z0,
          perimU, 0,
          nextU, vRepeat,
        );
        // Deep foundation stone plinth (extends 7.5m down into alpine hillside)
        pushQuad(
          plinthAcc,
          x0, plinthBottomY, z0,
          x1, plinthBottomY, z1,
          x1, groundY + 0.25, z1,
          x0, groundY + 0.25, z0,
          0, 0,
          1, 1,
        );
        perimU = nextU;
      }

      // 2. Build Authentic Real-Footprint 3D Roof
      if (b.roofShape === 'flat') {
        this.appendFlatRoof(roofAcc, pts, topY);
      } else if (pts.length === 4 && (b.roofShape === 'gabled' || b.roofShape === 'hipped')) {
        this.appendGabledQuadRoof(wallAcc, roofAcc, pts, topY, b.roofHeightM);
      } else {
        this.appendPitchedPolygonRoof(roofAcc, pts, cx, cz, topY, b.roofHeightM);
      }
    }

    // Emit one merged Mesh per active architectural style & roof material (~8 draw calls total!)
    for (const [style, acc] of Object.entries(wallAccs) as Array<[BuildingStyle, MeshAccumulator]>) {
      const geom = finalizeAccumulator(acc);
      if (!geom) continue;
      this.disposables.push(geom);
      const mesh = new THREE.Mesh(geom, this.facadeMaterials.get(style)!);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }

    for (const [rm, acc] of Object.entries(roofAccs) as Array<
      ['slate' | 'terracotta' | 'metal', MeshAccumulator]
    >) {
      const geom = finalizeAccumulator(acc);
      if (!geom) continue;
      this.disposables.push(geom);
      const mesh = new THREE.Mesh(geom, this.roofMaterials.get(rm)!);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }

    const plinthGeom = finalizeAccumulator(plinthAcc);
    if (plinthGeom && this.plinthMaterial) {
      this.disposables.push(plinthGeom);
      const mesh = new THREE.Mesh(plinthGeom, this.plinthMaterial);
      mesh.receiveShadow = true;
      this.group.add(mesh);
    }

    this.loadedCount = buildings.length;
    this.sourceKind = 'osm';
  }

  /**
   * Builds a true overhanging gabled Swiss roof aligned cleanly to the longest edge (ridge axis)
   * of a 4-vertex rectangular OSM building footprint, plus closed triangular gable walls!
   */
  private appendGabledQuadRoof(
    wallAcc: MeshAccumulator,
    roofAcc: MeshAccumulator,
    pts: ReadonlyArray<[number, number]>,
    topY: number,
    roofH: number,
  ): void {
    const p0 = pts[0]!;
    const p1 = pts[1]!;
    const p2 = pts[2]!;
    const p3 = pts[3]!;

    const len01 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
    const len12 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);

    // Orient so (a0->a1) and (b0->b1) are the two long eave sides, and (a0-b0) / (a1-b1) are gable ends
    let a0: [number, number], a1: [number, number], b1: [number, number], b0: [number, number];
    if (len01 >= len12) {
      a0 = p0;
      a1 = p1;
      b1 = p2;
      b0 = p3;
    } else {
      a0 = p1;
      a1 = p2;
      b1 = p3;
      b0 = p0;
    }

    const ridge0x = (a0[0] + b0[0]) * 0.5;
    const ridge0z = (a0[1] + b0[1]) * 0.5;
    const ridge1x = (a1[0] + b1[0]) * 0.5;
    const ridge1z = (a1[1] + b1[1]) * 0.5;
    const ridgeY = topY + roofH;

    // Closed triangular gable end walls matching facade material
    pushTriangle(
      wallAcc,
      b0[0], topY, b0[1],
      a0[0], topY, a0[1],
      ridge0x, ridgeY, ridge0z,
      0, 0.5, 1, 0.5, 0.5, 1,
    );
    pushTriangle(
      wallAcc,
      a1[0], topY, a1[1],
      b1[0], topY, b1[1],
      ridge1x, ridgeY, ridge1z,
      0, 0.5, 1, 0.5, 0.5, 1,
    );

    // Expand roof eaves outward by 0.65m for authentic overhanging Swiss chalet eaves
    const eaveOverhang = 0.65;
    const ridgeDirX = ridge1x - ridge0x;
    const ridgeDirZ = ridge1z - ridge0z;
    const ridgeLen = Math.hypot(ridgeDirX, ridgeDirZ) || 1;
    const rux = ridgeDirX / ridgeLen;
    const ruz = ridgeDirZ / ridgeLen;

    const expandPt = (px: number, pz: number, rx: number, rz: number, endSign: number): [number, number] => {
      const outX = px - rx;
      const outZ = pz - rz;
      const outL = Math.hypot(outX, outZ) || 1;
      return [
        px + (outX / outL) * eaveOverhang + rux * eaveOverhang * endSign,
        pz + (outZ / outL) * eaveOverhang + ruz * eaveOverhang * endSign,
      ];
    };

    const ea0 = expandPt(a0[0], a0[1], ridge0x, ridge0z, -1);
    const ea1 = expandPt(a1[0], a1[1], ridge1x, ridge1z, 1);
    const eb0 = expandPt(b0[0], b0[1], ridge0x, ridge0z, -1);
    const eb1 = expandPt(b1[0], b1[1], ridge1x, ridge1z, 1);

    const er0x = ridge0x - rux * eaveOverhang;
    const er0z = ridge0z - ruz * eaveOverhang;
    const er1x = ridge1x + rux * eaveOverhang;
    const er1z = ridge1z + ruz * eaveOverhang;
    const eaveY = topY - 0.22;

    const uRep = Math.max(1, ridgeLen / 4.0);
    const slopeLen = Math.hypot(Math.hypot(a0[0] - ridge0x, a0[1] - ridge0z), roofH);
    const vRep = Math.max(1, slopeLen / 3.5);

    // Side A roof slope
    pushQuad(
      roofAcc,
      ea0[0], eaveY, ea0[1],
      ea1[0], eaveY, ea1[1],
      er1x, ridgeY, er1z,
      er0x, ridgeY, er0z,
      0, 0, uRep, vRep,
    );
    // Side B roof slope
    pushQuad(
      roofAcc,
      eb1[0], eaveY, eb1[1],
      eb0[0], eaveY, eb0[1],
      er0x, ridgeY, er0z,
      er1x, ridgeY, er1z,
      0, 0, uRep, vRep,
    );
  }

  /**
   * Sloped pyramidal/hipped roof for churches, chapels, and irregular multi-vertex footprints.
   */
  private appendPitchedPolygonRoof(
    roofAcc: MeshAccumulator,
    pts: ReadonlyArray<[number, number]>,
    cx: number,
    cz: number,
    topY: number,
    roofH: number,
  ): void {
    const peakY = topY + roofH;
    const overhang = 0.45;
    const eaveY = topY - 0.14;

    const expanded = pts.map(([x, z]): [number, number] => {
      const dx = x - cx;
      const dz = z - cz;
      const len = Math.hypot(dx, dz) || 1;
      return [x + (dx / len) * overhang, z + (dz / len) * overhang];
    });

    for (let i = 0; i < expanded.length; i++) {
      const [x0, z0] = expanded[i]!;
      const [x1, z1] = expanded[(i + 1) % expanded.length]!;
      const uLen = Math.hypot(x1 - x0, z1 - z0) / 3.5;
      pushTriangle(
        roofAcc,
        x0, eaveY, z0,
        x1, eaveY, z1,
        cx, peakY, cz,
        0, 0, uLen, 0, uLen * 0.5, 1.5,
      );
    }
  }

  /**
   * Triangulated flat roof (handles arbitrary convex or concave L-shaped footprints).
   */
  private appendFlatRoof(
    roofAcc: MeshAccumulator,
    pts: ReadonlyArray<[number, number]>,
    topY: number,
  ): void {
    const contour = pts.map(([x, z]) => new THREE.Vector2(x, z));
    const tris = THREE.ShapeUtils.triangulateShape(contour, []);
    for (const [i0, i1, i2] of tris) {
      const a = pts[i0!]!;
      const b = pts[i1!]!;
      const c = pts[i2!]!;
      pushTriangle(
        roofAcc,
        a[0], topY, a[1],
        c[0], topY, c[1],
        b[0], topY, b[1],
        a[0] * 0.15, a[1] * 0.15,
        c[0] * 0.15, c[1] * 0.15,
        b[0] * 0.15, b[1] * 0.15,
      );
    }
  }

  /**
   * Procedural fallback village generator used only when OSM Overpass is unavailable or empty.
   */
  public buildProceduralFallback(route: RoutePackage, origin: FloatingOrigin): void {
    const stations = route.stations;
    if (stations.length < 4) return;

    const synthetic: BuildingFootprint[] = [];
    const totalDist = Math.max(1, route.totalDistanceM);
    let peakIdx = 0;
    for (let i = 1; i < stations.length; i++) {
      if (stations[i]!.elevationM > stations[peakIdx]!.elevationM) peakIdx = i;
    }

    for (let i = 2; i < stations.length - 1; i += 4) {
      const s = stations[i]!;
      if (s.structure === 'tunnel' || s.structure === 'bridge' || s.structure === 'gallery') continue;

      const frac = s.distanceM / totalDist;
      const nearStart = frac < 0.16 && s.elevationM < 1700;
      const nearSummit = Math.abs(i - peakIdx) === 2;
      if (!nearStart && !nearSummit) continue;

      const prev = stations[i - 1]!;
      const de = s.east - prev.east;
      const dn = s.north - prev.north;
      const len = Math.hypot(de, dn) || 1;
      const ux = de / len;
      const un = dn / len;
      const rx = un;
      const rn = -ux;

      const side = hash1(i * 17.3) > 0.5 ? 1 : -1;
      const w = nearSummit ? 15 : 10 + hash1(i * 7.1) * 4;
      const d = nearSummit ? 10 : 8 + hash1(i * 11.9) * 3;
      const distOff = s.roadWidthM * 0.5 + d * 0.5 + 10 + hash1(i * 23.3) * 14;

      const ce = s.east + rx * distOff * side;
      const cn = s.north + rn * distOff * side;
      const hw = w * 0.5;
      const hd = d * 0.5;

      const footprintLV95: Array<[number, number]> = [
        [ce - ux * hw - rx * hd, cn - un * hw - rn * hd],
        [ce + ux * hw - rx * hd, cn + un * hw - rn * hd],
        [ce + ux * hw + rx * hd, cn + un * hw + rn * hd],
        [ce - ux * hw + rx * hd, cn - un * hw + rn * hd],
      ];

      synthetic.push({
        id: `fallback-${i}`,
        footprintLV95,
        centroidLV95: { east: ce, north: cn, elevation: s.elevationM - 0.8 },
        heightM: nearSummit ? 8.5 : 6.5 + hash1(i * 5.3) * 2.5,
        roofHeightM: 2.8,
        roofShape: 'gabled',
        style: nearSummit ? 'alpine_hospice' : s.elevationM > 1400 ? 'chalet' : 'village_stucco',
        roofMaterial: s.elevationM > 1400 ? 'slate' : 'terracotta',
      });
    }

    this.buildFromOsmFootprints(synthetic, origin);
    this.sourceKind = 'procedural';
  }

  private clearMeshesOnly(): void {
    while (this.group.children.length > 0) {
      const child = this.group.children[0]!;
      this.group.remove(child);
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
      }
    }
  }

  public clear(): void {
    this.clearMeshesOnly();
    this.loadedCount = 0;
    this.sourceKind = 'none';
  }

  public dispose(): void {
    this.clear();
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
    this.facadeMaterials.clear();
    this.roofMaterials.clear();
    this.plinthMaterial = null;
  }
}
