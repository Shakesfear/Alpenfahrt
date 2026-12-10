import * as THREE from 'three';
import { FloatingOrigin } from '@swiss-cycling/geo';
import type { RoutePackage } from '@swiss-cycling/shared';

type SwissHouseStyle = 'chalet' | 'village_stucco' | 'alpine_hospice';

interface FacadeTexturePair {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
}

function hash1(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

/**
 * Generates high-detail Swiss building facade textures (albedo + warm glowing night window emissive map).
 */
function createSwissFacadeTextures(style: SwissHouseStyle): FacadeTexturePair {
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
    // Lower stone/plaster base (bottom 34%)
    ctx.fillStyle = '#e5dfd2';
    ctx.fillRect(0, h * 0.66, w, h * 0.34);
    // Subtle plaster texture
    for (let i = 0; i < 600; i++) {
      const rx = hash1(i * 3.1) * w;
      const ry = h * 0.66 + hash1(i * 7.3) * h * 0.34;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(0,0,0,0.035)' : 'rgba(255,255,255,0.04)';
      ctx.fillRect(rx, ry, 6, 6);
    }

    // Upper weathered dark Swiss larch timber planks (top 66%)
    ctx.fillStyle = '#5c3c24';
    ctx.fillRect(0, 0, w, h * 0.66);
    const plankCount = 26;
    const plankH = (h * 0.66) / plankCount;
    for (let p = 0; p < plankCount; p++) {
      const y = p * plankH;
      const shade = Math.round((hash1(p * 13.7) - 0.5) * 24);
      ctx.fillStyle = `rgb(${92 + shade}, ${60 + Math.round(shade * 0.7)}, ${36 + Math.round(shade * 0.5)})`;
      ctx.fillRect(0, y, w, plankH - 1.5);
      ctx.fillStyle = '#2d1c10';
      ctx.fillRect(0, y + plankH - 1.5, w, 1.5);
    }
    // Corner log/timber framing posts
    ctx.fillStyle = '#3f2817';
    ctx.fillRect(0, 0, 18, h * 0.66);
    ctx.fillRect(w - 18, 0, 18, h * 0.66);
    // Horizontal timber stringer beam separating stone base & timber upper
    ctx.fillStyle = '#362113';
    ctx.fillRect(0, h * 0.64, w, 14);
  } else if (style === 'village_stucco') {
    // Classic warm Swiss cream/ochre stucco plaster
    ctx.fillStyle = '#ece4d4';
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 1200; i++) {
      const rx = hash1(i * 5.7) * w;
      const ry = hash1(i * 11.3) * h;
      ctx.fillStyle = i % 2 === 0 ? 'rgba(90,75,55,0.04)' : 'rgba(255,255,255,0.05)';
      ctx.fillRect(rx, ry, 8, 8);
    }
    // Stone plinth strip at bottom
    ctx.fillStyle = '#8b8a84';
    ctx.fillRect(0, h - 42, w, 42);
    // Decorative Swiss corner quoins
    ctx.fillStyle = '#d5ccb8';
    for (let q = 0; q < 10; q++) {
      const y = q * 48;
      ctx.fillRect(0, y, q % 2 === 0 ? 22 : 14, 44);
      ctx.fillRect(w - (q % 2 === 0 ? 22 : 14), y, q % 2 === 0 ? 22 : 14, 44);
    }
  } else {
    // High-altitude Ticino/Gotthard stone hospice masonry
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
  }

  // Draw Swiss shuttered windows (2 rows x 3 columns) + glowing interior map
  const shutterColor =
    style === 'chalet' ? '#1e4d32' : style === 'village_stucco' ? '#7f1d1d' : '#334155';
  const rowsY = [0.22, 0.52, 0.78];
  const colsX = [0.2, 0.5, 0.8];

  for (let r = 0; r < rowsY.length; r++) {
    for (let c = 0; c < colsX.length; c++) {
      const cx = colsX[c]! * w;
      const cy = rowsY[r]! * h;
      const winW = 58;
      const winH = 74;
      const x0 = cx - winW / 2;
      const y0 = cy - winH / 2;

      // Ground floor middle becomes an arched Swiss timber front door
      if (r === 2 && c === 1) {
        ctx.fillStyle = '#472d1b';
        ctx.fillRect(x0 - 4, y0 - 4, winW + 8, h - y0 + 4);
        ctx.strokeStyle = '#d4c9b8';
        ctx.lineWidth = 6;
        ctx.strokeRect(x0 - 4, y0 - 4, winW + 8, h - y0 + 8);
        continue;
      }

      // Wooden shutters left & right
      ctx.fillStyle = shutterColor;
      ctx.fillRect(x0 - 24, y0, 22, winH);
      ctx.fillRect(x0 + winW + 2, y0, 22, winH);
      // Shutter louver lines
      ctx.fillStyle = 'rgba(0,0,0,0.28)';
      for (let ly = y0 + 6; ly < y0 + winH - 4; ly += 8) {
        ctx.fillRect(x0 - 22, ly, 18, 2);
        ctx.fillRect(x0 + winW + 4, ly, 18, 2);
      }

      // White Swiss window surround trim
      ctx.fillStyle = '#f3f1ec';
      ctx.fillRect(x0 - 3, y0 - 3, winW + 6, winH + 6);

      // Dark reflective glass with subtle warm interior gradient
      const isLit = hash1(r * 19 + c * 37 + (style === 'chalet' ? 1 : 5)) > 0.38;
      const glassGrad = ctx.createLinearGradient(x0, y0, x0, y0 + winH);
      if (isLit) {
        glassGrad.addColorStop(0, '#2c3846');
        glassGrad.addColorStop(1, '#4c4637');
      } else {
        glassGrad.addColorStop(0, '#1d2733');
        glassGrad.addColorStop(1, '#2f3d4d');
      }
      ctx.fillStyle = glassGrad;
      ctx.fillRect(x0 + 3, y0 + 3, winW - 6, winH - 6);

      // Window muntins (classic Swiss crossbars)
      ctx.fillStyle = '#f3f1ec';
      ctx.fillRect(cx - 2, y0, 4, winH);
      ctx.fillRect(x0, cy - 2, winW, 4);

      // Geranium flowerbox on chalet windows
      if (style === 'chalet' && r < 2) {
        ctx.fillStyle = '#4a2e1a';
        ctx.fillRect(x0 - 4, y0 + winH + 2, winW + 8, 12);
        ctx.fillStyle = '#1f5e2c';
        ctx.fillRect(x0 - 2, y0 + winH - 4, winW + 4, 8);
        ctx.fillStyle = '#dc2626';
        for (let fx = x0 + 4; fx < x0 + winW - 4; fx += 11) {
          ctx.beginPath();
          ctx.arc(fx, y0 + winH - 3, 3.8, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Warm cozy interior light in emissive map
      if (isLit) {
        emCtx.fillStyle = '#ffbe6b';
        emCtx.fillRect(x0 + 5, y0 + 5, winW - 10, winH - 10);
        emCtx.fillStyle = '#000000';
        emCtx.fillRect(cx - 2, y0, 4, winH);
        emCtx.fillRect(x0, cy - 2, winW, 4);
      }
    }
  }

  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const emissiveMap = new THREE.CanvasTexture(emCanvas);
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  return { map, emissiveMap };
}

function createRoofTexture(kind: 'slate' | 'terracotta'): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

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

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 2);
  tex.anisotropy = 8;
  return tex;
}

/**
 * Builds a pitched-roof geometry (triangular gable prism with wide Swiss eave overhang).
 */
function createGabledRoofGeometry(width: number, depth: number, ridgeH: number): THREE.BufferGeometry {
  const hw = width * 0.5;
  const hd = depth * 0.5;
  const shape = new THREE.Shape();
  shape.moveTo(-hw, 0);
  shape.lineTo(hw, 0);
  shape.lineTo(0, ridgeH);
  shape.closePath();

  const extrude = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: false,
  });
  extrude.translate(0, 0, -hd);
  extrude.computeVertexNormals();
  return extrude;
}

/**
 * Realistic Swiss Village & Alpine Chalet Architecture System:
 * Populates valley villages, mid-climb hamlets, and pass-summit hospices with
 * pitched-roof timber chalets, stucco village houses, stone foundations (grounded into slopes),
 * balconies, chimneys, and warm glowing dusk/night windows.
 */
export class BuildingSystem {
  public readonly group = new THREE.Group();
  private readonly disposables: Array<{ dispose: () => void }> = [];
  private readonly facadeMaterials: THREE.MeshStandardMaterial[] = [];

  constructor() {
    this.group.name = 'SwissBuildingsGroup';
  }

  public shiftOrigin(delta: { x: number; y: number; z: number }): void {
    this.group.position.x += delta.x;
    this.group.position.y += delta.y;
    this.group.position.z += delta.z;
  }

  /** Smoothly brighten warm cozy window lights as twilight, night, or fog falls */
  public updateLighting(timeOfDayHours: number, fogDensity: number): void {
    const isEvening = timeOfDayHours > 18.2 || timeOfDayHours < 6.8;
    const duskStrength = isEvening
      ? timeOfDayHours > 18.2
        ? Math.min(1, (timeOfDayHours - 18.2) / 1.4)
        : Math.min(1, (6.8 - timeOfDayHours) / 1.4)
      : 0;
    const glow = Math.max(duskStrength * 1.9, fogDensity * 0.75);
    for (const mat of this.facadeMaterials) {
      mat.emissiveIntensity = glow;
    }
  }

  public buildForRoute(route: RoutePackage, origin: FloatingOrigin): void {
    this.clear();
    this.group.position.set(0, 0, 0);

    const stations = route.stations;
    if (stations.length < 4) return;

    const chaletTex = createSwissFacadeTextures('chalet');
    const stuccoTex = createSwissFacadeTextures('village_stucco');
    const hospiceTex = createSwissFacadeTextures('alpine_hospice');
    const slateTex = createRoofTexture('slate');
    const terraTex = createRoofTexture('terracotta');

    this.disposables.push(
      chaletTex.map,
      chaletTex.emissiveMap,
      stuccoTex.map,
      stuccoTex.emissiveMap,
      hospiceTex.map,
      hospiceTex.emissiveMap,
      slateTex,
      terraTex,
    );

    const makeFacadeMat = (pair: FacadeTexturePair, rough: number) => {
      const m = new THREE.MeshStandardMaterial({
        map: pair.map,
        emissive: new THREE.Color(0xffb55a),
        emissiveMap: pair.emissiveMap,
        emissiveIntensity: 0.15,
        roughness: rough,
        metalness: 0.02,
      });
      this.facadeMaterials.push(m);
      this.disposables.push(m);
      return m;
    };

    const chaletMat = makeFacadeMat(chaletTex, 0.84);
    const stuccoMat = makeFacadeMat(stuccoTex, 0.88);
    const hospiceMat = makeFacadeMat(hospiceTex, 0.92);

    const slateRoofMat = new THREE.MeshStandardMaterial({
      map: slateTex,
      roughness: 0.78,
      metalness: 0.06,
    });
    const terraRoofMat = new THREE.MeshStandardMaterial({
      map: terraTex,
      roughness: 0.82,
      metalness: 0.02,
    });
    const plinthMat = new THREE.MeshStandardMaterial({
      color: 0x6b6a66,
      roughness: 0.95,
    });
    const timberMat = new THREE.MeshStandardMaterial({
      color: 0x4b2f1c,
      roughness: 0.88,
    });
    this.disposables.push(slateRoofMat, terraRoofMat, plinthMat, timberMat);

    // Shared normalized unit geometries for instanced batching (keeps draw calls tiny!)
    const bodyGeom = new THREE.BoxGeometry(1, 1, 1);
    const plinthGeom = new THREE.BoxGeometry(1.03, 1, 1.03);
    const roofGeom = createGabledRoofGeometry(1.22, 1.18, 0.42);
    const balconyGeom = new THREE.BoxGeometry(0.9, 0.12, 0.18);
    const chimneyGeom = new THREE.BoxGeometry(0.09, 0.35, 0.09);
    this.disposables.push(bodyGeom, plinthGeom, roofGeom, balconyGeom, chimneyGeom);

    interface HousePlacement {
      style: SwissHouseStyle;
      x: number;
      y: number;
      z: number;
      yaw: number;
      width: number;
      height: number;
      depth: number;
    }

    const placements: HousePlacement[] = [];
    const localScratch = { x: 0, y: 0, z: 0 };
    const prevScratch = { x: 0, y: 0, z: 0 };
    const totalDist = Math.max(1, route.totalDistanceM);

    // Identify authentic Swiss village zones (start town, mid-valley hamlet, pass summit hospice)
    let peakIdx = 0;
    for (let i = 1; i < stations.length; i++) {
      if (stations[i]!.elevationM > stations[peakIdx]!.elevationM) peakIdx = i;
    }

    for (let i = 2; i < stations.length - 1; i += 3) {
      const s = stations[i]!;
      if (s.structure === 'tunnel' || s.structure === 'bridge' || s.structure === 'gallery') {
        continue;
      }

      const frac = s.distanceM / totalDist;
      const nearStartVillage = frac < 0.18 && s.elevationM < 1700;
      const nearMidHamlet = Math.abs(frac - 0.46) < 0.06 && s.elevationM < 1950;
      const nearSummitHospice = Math.abs(i - peakIdx) <= 4;
      const scatteredAlpineBarn = s.elevationM < 2050 && hash1(i * 19.3) > 0.91;

      if (!nearStartVillage && !nearMidHamlet && !nearSummitHospice && !scatteredAlpineBarn) {
        continue;
      }

      origin.lv95ToLocal({ east: s.east, north: s.north, elevation: s.elevationM }, localScratch);
      const sp = stations[i - 1]!;
      origin.lv95ToLocal({ east: sp.east, north: sp.north, elevation: sp.elevationM }, prevScratch);

      const fx = localScratch.x - prevScratch.x;
      const fz = localScratch.z - prevScratch.z;
      const fLen = Math.hypot(fx, fz) || 1;
      const rx = -fz / fLen;
      const rz = fx / fLen;
      const roadYaw = Math.atan2(fx, fz);

      const sides: Array<-1 | 1> = nearStartVillage ? [-1, 1] : [hash1(i * 7.7) > 0.5 ? 1 : -1];

      for (const side of sides) {
        const rnd = hash1(i * 31.7 + side * 13.1);
        if (nearStartVillage && rnd > 0.62) continue;
        if (nearMidHamlet && rnd > 0.48) continue;
        if (nearSummitHospice && (side < 0 || i !== peakIdx - 2)) continue;

        const rnd2 = hash1(i * 53.3 + side * 29.7);
        const rnd3 = hash1(i * 91.1 + side * 7.3);

        const style: SwissHouseStyle = nearSummitHospice
          ? 'alpine_hospice'
          : s.elevationM > 1450 || rnd2 > 0.45
            ? 'chalet'
            : 'village_stucco';

        const width = nearSummitHospice ? 16 : 8.5 + rnd2 * 4.5;
        const depth = nearSummitHospice ? 11 : 7.5 + rnd3 * 4.0;
        const height = nearSummitHospice ? 9.5 : 6.2 + rnd * 3.8;

        // Place comfortably outside road shoulder + embankment
        const offsetDist = s.roadWidthM * 0.5 + depth * 0.5 + 8.5 + rnd3 * 16;
        const hx = localScratch.x + rx * offsetDist * side;
        const hz = localScratch.z + rz * offsetDist * side;
        // Seat naturally along alpine slope
        const hy = localScratch.y - (nearSummitHospice ? 0.2 : 1.0 + rnd3 * 1.8);

        placements.push({
          style,
          x: hx,
          y: hy,
          z: hz,
          yaw: roadYaw + (side > 0 ? -Math.PI * 0.5 : Math.PI * 0.5) + (rnd2 - 0.5) * 0.22,
          width,
          height,
          depth,
        });
      }
    }

    if (placements.length === 0) return;

    // Partition placements by architectural style for batched InstancedMeshes
    const byStyle: Record<SwissHouseStyle, HousePlacement[]> = {
      chalet: [],
      village_stucco: [],
      alpine_hospice: [],
    };
    for (const p of placements) byStyle[p.style].push(p);

    const dummy = new THREE.Object3D();

    const addStyleBatch = (
      list: HousePlacement[],
      facadeMat: THREE.Material,
      roofMat: THREE.Material,
      withBalcony: boolean,
    ) => {
      if (list.length === 0) return;

      const bodyInst = new THREE.InstancedMesh(bodyGeom, facadeMat, list.length);
      const plinthInst = new THREE.InstancedMesh(plinthGeom, plinthMat, list.length);
      const roofInst = new THREE.InstancedMesh(roofGeom, roofMat, list.length);
      const chimneyInst = new THREE.InstancedMesh(chimneyGeom, plinthMat, list.length);
      const balconyInst = withBalcony
        ? new THREE.InstancedMesh(balconyGeom, timberMat, list.length)
        : null;

      for (let i = 0; i < list.length; i++) {
        const p = list[i]!;

        // Main building walls
        dummy.position.set(p.x, p.y + p.height * 0.5, p.z);
        dummy.rotation.set(0, p.yaw, 0);
        dummy.scale.set(p.width, p.height, p.depth);
        dummy.updateMatrix();
        bodyInst.setMatrixAt(i, dummy.matrix);

        // Deep stone foundation plinth extending 7m into hillside so chalet never floats
        const plinthH = 7.0;
        dummy.position.set(p.x, p.y - plinthH * 0.5 + 0.3, p.z);
        dummy.rotation.set(0, p.yaw, 0);
        dummy.scale.set(p.width, plinthH, p.depth);
        dummy.updateMatrix();
        plinthInst.setMatrixAt(i, dummy.matrix);

        // Overhanging pitched Swiss gabled roof
        dummy.position.set(p.x, p.y + p.height - 0.15, p.z);
        dummy.rotation.set(0, p.yaw, 0);
        dummy.scale.set(p.width, p.width * 0.85, p.depth);
        dummy.updateMatrix();
        roofInst.setMatrixAt(i, dummy.matrix);

        // Stone chimney rising through roof
        const sinY = Math.sin(p.yaw);
        const cosY = Math.cos(p.yaw);
        dummy.position.set(
          p.x + cosY * p.width * 0.22,
          p.y + p.height + p.width * 0.28,
          p.z - sinY * p.width * 0.22,
        );
        dummy.rotation.set(0, p.yaw, 0);
        dummy.scale.set(p.width, p.height * 0.8, p.width);
        dummy.updateMatrix();
        chimneyInst.setMatrixAt(i, dummy.matrix);

        // Front timber chalet balcony
        if (balconyInst) {
          dummy.position.set(
            p.x + sinY * (p.depth * 0.5 + 0.55),
            p.y + p.height * 0.52,
            p.z + cosY * (p.depth * 0.5 + 0.55),
          );
          dummy.rotation.set(0, p.yaw, 0);
          dummy.scale.set(p.width * 0.85, 1.0, 6.5);
          dummy.updateMatrix();
          balconyInst.setMatrixAt(i, dummy.matrix);
        }
      }

      for (const inst of [bodyInst, plinthInst, roofInst, chimneyInst]) {
        inst.instanceMatrix.needsUpdate = true;
        inst.castShadow = true;
        inst.receiveShadow = true;
        this.group.add(inst);
      }
      if (balconyInst) {
        balconyInst.instanceMatrix.needsUpdate = true;
        balconyInst.castShadow = true;
        this.group.add(balconyInst);
      }
    };

    addStyleBatch(byStyle.chalet, chaletMat, slateRoofMat, true);
    addStyleBatch(byStyle.village_stucco, stuccoMat, terraRoofMat, false);
    addStyleBatch(byStyle.alpine_hospice, hospiceMat, slateRoofMat, false);
  }

  public clear(): void {
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0]!);
    }
    this.facadeMaterials.length = 0;
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
  }

  public dispose(): void {
    this.clear();
  }
}
