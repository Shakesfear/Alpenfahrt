import * as THREE from 'three';
import { FloatingOrigin, sampleRouteAtDistance } from '@swiss-cycling/geo';
import type { RoutePackage, RouteStation } from '@swiss-cycling/shared';
import { safeDispose } from './safeDispose.js';

export interface GhostRideSample {
  elapsedSec: number;
  distanceM: number;
}

interface AiCyclistAgent {
  group: THREE.Group;
  leftThigh: THREE.Mesh;
  leftShin: THREE.Mesh;
  rightThigh: THREE.Mesh;
  rightShin: THREE.Mesh;
  frontWheel: THREE.Group;
  rearWheel: THREE.Group;
  taillightMat: THREE.MeshStandardMaterial;
  distanceM: number;
  speedMs: number;
  direction: 1 | -1; // +1 same direction (right lane), -1 oncoming (left lane)
  laneOffsetM: number;
  crankPhase: number;
}

interface AlpineVehicleAgent {
  group: THREE.Group;
  wheels: THREE.Group[];
  headlightMat: THREE.MeshStandardMaterial;
  taillightMat: THREE.MeshStandardMaterial;
  distanceM: number;
  speedMs: number;
  direction: 1 | -1;
  isBus: boolean;
}

interface SoaringBirdAgent {
  group: THREE.Group;
  leftWing: THREE.Mesh;
  rightWing: THREE.Mesh;
  angleRad: number;
  angularSpeed: number;
  orbitRadiusM: number;
  altitudeOffsetM: number;
  flapPhase: number;
}

/**
 * Pure helper: interpolates distanceM along a recorded Ghost Pacer ride at elapsedSec.
 */
export function interpolateGhostDistance(
  samples: readonly GhostRideSample[],
  elapsedSec: number,
): number | null {
  if (samples.length === 0) return null;
  if (elapsedSec <= samples[0]!.elapsedSec) return samples[0]!.distanceM;
  const last = samples[samples.length - 1]!;
  if (elapsedSec >= last.elapsedSec) return last.distanceM;

  let lo = 0;
  let hi = samples.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid]!.elapsedSec <= elapsedSec) lo = mid;
    else hi = mid;
  }
  const a = samples[lo]!;
  const b = samples[hi]!;
  const span = Math.max(1e-4, b.elapsedSec - a.elapsedSec);
  const t = Math.max(0, Math.min(1, (elapsedSec - a.elapsedSec) / span));
  return a.distanceM + (b.distanceM - a.distanceM) * t;
}

function makeTubeMesh(
  a: [number, number, number],
  b: [number, number, number],
  r: number,
  mat: THREE.Material,
  disposables: Array<{ dispose: () => void }>,
  radialSegs = 6,
): THREE.Mesh {
  const va = new THREE.Vector3(...a);
  const vb = new THREE.Vector3(...b);
  const len = va.distanceTo(vb);
  const geom = new THREE.CylinderGeometry(r, r, len, radialSegs);
  disposables.push(geom);
  const mesh = new THREE.Mesh(geom, mat);
  mesh.position.copy(va).add(vb).multiplyScalar(0.5);
  const dir = vb.clone().sub(va).normalize();
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  return mesh;
}

function createSwissLicensePlateTexture(
  canton: string,
  numberText: string,
  disposables: Array<{ dispose: () => void }>,
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 256, 64);
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, 252, 60);

  // Left Swiss cross shield
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(10, 12, 26, 36);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(20, 18, 6, 22);
  ctx.fillRect(14, 26, 18, 6);

  // Right Canton shield
  ctx.fillStyle = canton === 'UR' ? '#facc15' : canton === 'ZH' ? '#0284c7' : '#dc2626';
  ctx.fillRect(220, 12, 26, 36);

  ctx.fillStyle = '#0f172a';
  ctx.font = 'bold 34px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`${canton} ${numberText}`, 128, 44);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  disposables.push(tex);
  return tex;
}

function createPostAutoLiveryTexture(
  disposables: Array<{ dispose: () => void }>,
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Iconic Swiss PostAuto yellow body + crisp red lower band + charcoal sill
  ctx.fillStyle = '#f5c400';
  ctx.fillRect(0, 0, 512, 256);
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(0, 178, 512, 34);
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 212, 512, 44);

  // Flush dark-tinted panoramic coach windows with slim dark mullions
  ctx.fillStyle = '#0c1524';
  ctx.fillRect(20, 26, 472, 108);
  ctx.fillStyle = 'rgba(148, 197, 255, 0.14)';
  ctx.fillRect(20, 26, 472, 30);
  ctx.fillStyle = '#1f2937';
  for (let x = 98; x < 480; x += 78) {
    ctx.fillRect(x, 26, 6, 108);
  }

  // Crisp black "PostAuto" lettering + stylized Swiss Posthorn accent
  ctx.fillStyle = '#111827';
  ctx.font = '900 32px Inter, system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('PostAuto', 186, 168);

  ctx.strokeStyle = '#111827';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(146, 157, 11, 0, Math.PI * 2);
  ctx.moveTo(122, 157);
  ctx.lineTo(170, 157);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  disposables.push(tex);
  return tex;
}

function createPostAutoDisplayTexture(
  routeLabel: string,
  disposables: Array<{ dispose: () => void }>,
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 48;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const cleanLabel = routeLabel.toUpperCase().replace(/[^A-Z0-9 .\-/]/g, '').slice(0, 18) || 'ALPEN PASS';
  ctx.fillStyle = '#090d16';
  ctx.fillRect(0, 0, 256, 48);
  ctx.fillStyle = '#fbbf24';
  ctx.font = 'bold 21px monospace';
  ctx.textAlign = 'center';
  ctx.fillText(cleanLabel, 128, 31);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  disposables.push(tex);
  return tex;
}

function createAlloyWheelGroup(
  radius: number,
  width: number,
  tireMat: THREE.Material,
  alloyMat: THREE.Material,
  brakeMat: THREE.Material,
  disposables: Array<{ dispose: () => void }>,
): THREE.Group {
  const wheel = new THREE.Group();
  const tireGeom = new THREE.CylinderGeometry(radius, radius, width, 20);
  tireGeom.rotateZ(Math.PI / 2);
  const rimGeom = new THREE.CylinderGeometry(radius * 0.66, radius * 0.66, width * 0.94, 18);
  rimGeom.rotateZ(Math.PI / 2);
  const discGeom = new THREE.CylinderGeometry(radius * 0.44, radius * 0.44, width * 0.65, 14);
  discGeom.rotateZ(Math.PI / 2);
  const hubGeom = new THREE.CylinderGeometry(radius * 0.16, radius * 0.16, width * 1.04, 10);
  hubGeom.rotateZ(Math.PI / 2);
  const spokeGeom = new THREE.BoxGeometry(width * 1.01, radius * 1.24, radius * 0.13);
  disposables.push(tireGeom, rimGeom, discGeom, hubGeom, spokeGeom);

  const tire = new THREE.Mesh(tireGeom, tireMat);
  tire.castShadow = true;
  const rim = new THREE.Mesh(rimGeom, alloyMat);
  const disc = new THREE.Mesh(discGeom, brakeMat);
  const hub = new THREE.Mesh(hubGeom, alloyMat);
  wheel.add(tire, rim, disc, hub);

  // 5-spoke metallic alloy star pattern
  for (let s = 0; s < 5; s++) {
    const spoke = new THREE.Mesh(spokeGeom, alloyMat);
    spoke.rotation.x = (s / 5) * Math.PI;
    wheel.add(spoke);
  }
  return wheel;
}

function createRoadBikeWheel(
  tireMat: THREE.Material,
  rimMat: THREE.Material,
  metalMat: THREE.Material,
  disposables: Array<{ dispose: () => void }>,
): THREE.Group {
  const wheel = new THREE.Group();
  const tireGeom = new THREE.TorusGeometry(0.325, 0.018, 8, 22);
  const rimGeom = new THREE.TorusGeometry(0.296, 0.017, 6, 22);
  const hubGeom = new THREE.CylinderGeometry(0.02, 0.02, 0.08, 8);
  const spokeGeom = new THREE.CylinderGeometry(0.002, 0.002, 0.56, 4);
  disposables.push(tireGeom, rimGeom, hubGeom, spokeGeom);

  const tire = new THREE.Mesh(tireGeom, tireMat);
  tire.rotation.y = Math.PI / 2;
  const rim = new THREE.Mesh(rimGeom, rimMat);
  rim.rotation.y = Math.PI / 2;
  const hub = new THREE.Mesh(hubGeom, metalMat);
  hub.rotation.z = Math.PI / 2;
  wheel.add(tire, rim, hub);

  for (let s = 0; s < 6; s++) {
    const sp = new THREE.Mesh(spokeGeom, metalMat);
    sp.rotation.x = (s / 6) * Math.PI;
    wheel.add(sp);
  }
  return wheel;
}

function createCyclistRig(
  jerseyHex: number,
  isGhost: boolean,
  disposables: Array<{ dispose: () => void }>,
): {
  group: THREE.Group;
  leftThigh: THREE.Mesh;
  leftShin: THREE.Mesh;
  rightThigh: THREE.Mesh;
  rightShin: THREE.Mesh;
  frontWheel: THREE.Group;
  rearWheel: THREE.Group;
  taillightMat: THREE.MeshStandardMaterial;
} {
  const group = new THREE.Group();

  const frameMat = new THREE.MeshStandardMaterial({
    color: isGhost ? 0x22d3ee : 0x181c24,
    emissive: new THREE.Color(isGhost ? 0x06b6d4 : 0x000000),
    emissiveIntensity: isGhost ? 0.65 : 0,
    roughness: 0.28,
    metalness: 0.52,
    transparent: isGhost,
    opacity: isGhost ? 0.68 : 1.0,
  });
  const jerseyMat = new THREE.MeshStandardMaterial({
    color: jerseyHex,
    emissive: new THREE.Color(isGhost ? 0x22d3ee : 0x000000),
    emissiveIntensity: isGhost ? 0.55 : 0,
    roughness: 0.64,
    transparent: isGhost,
    opacity: isGhost ? 0.72 : 1.0,
  });
  const stripeMat = new THREE.MeshStandardMaterial({
    color: isGhost ? 0xa5f3fc : 0xf8fafc,
    roughness: 0.52,
    transparent: isGhost,
    opacity: isGhost ? 0.76 : 1.0,
  });
  const bibMat = new THREE.MeshStandardMaterial({
    color: isGhost ? 0x0e7490 : 0x111827,
    roughness: 0.80,
    transparent: isGhost,
    opacity: isGhost ? 0.68 : 1.0,
  });
  const skinMat = new THREE.MeshStandardMaterial({
    color: isGhost ? 0x67e8f9 : 0xd9a282,
    roughness: 0.72,
    transparent: isGhost,
    opacity: isGhost ? 0.62 : 1.0,
  });
  const helmetMat = new THREE.MeshStandardMaterial({
    color: isGhost ? 0xa5f3fc : 0xf8fafc,
    roughness: 0.25,
    transparent: isGhost,
    opacity: isGhost ? 0.78 : 1.0,
  });
  const visorMat = new THREE.MeshStandardMaterial({
    color: 0x0b1220,
    roughness: 0.10,
    metalness: 0.82,
    transparent: isGhost,
    opacity: isGhost ? 0.72 : 1.0,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: isGhost ? 0x155e75 : 0x16181c,
    roughness: 0.88,
    transparent: isGhost,
    opacity: isGhost ? 0.65 : 1.0,
  });
  const metalMat = new THREE.MeshStandardMaterial({
    color: 0xcbd5e1,
    roughness: 0.28,
    metalness: 0.82,
  });
  const taillightMat = new THREE.MeshStandardMaterial({
    color: isGhost ? 0x22d3ee : 0xff2233,
    emissive: new THREE.Color(isGhost ? 0x22d3ee : 0xff1122),
    emissiveIntensity: 1.4,
    roughness: 0.25,
  });

  disposables.push(
    frameMat,
    jerseyMat,
    stripeMat,
    bibMat,
    skinMat,
    helmetMat,
    visorMat,
    tireMat,
    metalMat,
    taillightMat,
  );

  // 1. Real Carbon Diamond Road Bike Frame + Aero Wheels + Drop Bars
  const frontWheel = createRoadBikeWheel(tireMat, frameMat, metalMat, disposables);
  frontWheel.position.set(0, 0.34, -0.51);
  const rearWheel = createRoadBikeWheel(tireMat, frameMat, metalMat, disposables);
  rearWheel.position.set(0, 0.34, 0.51);
  group.add(frontWheel, rearWheel);

  const bb: [number, number, number] = [0, 0.30, 0.06];
  const seatTop: [number, number, number] = [0, 0.78, 0.21];
  const headTop: [number, number, number] = [0, 0.82, -0.37];
  const headBot: [number, number, number] = [0, 0.67, -0.40];
  group.add(
    makeTubeMesh(seatTop, headTop, 0.017, frameMat, disposables),
    makeTubeMesh(bb, headBot, 0.022, frameMat, disposables),
    makeTubeMesh(bb, seatTop, 0.018, frameMat, disposables),
    makeTubeMesh(headBot, headTop, 0.020, frameMat, disposables),
    makeTubeMesh(bb, [-0.045, 0.34, 0.51], 0.011, frameMat, disposables),
    makeTubeMesh(bb, [0.045, 0.34, 0.51], 0.011, frameMat, disposables),
    makeTubeMesh(seatTop, [-0.045, 0.34, 0.51], 0.008, frameMat, disposables),
    makeTubeMesh(seatTop, [0.045, 0.34, 0.51], 0.008, frameMat, disposables),
    makeTubeMesh(headBot, [-0.045, 0.34, -0.51], 0.012, frameMat, disposables),
    makeTubeMesh(headBot, [0.045, 0.34, -0.51], 0.012, frameMat, disposables),
    makeTubeMesh(seatTop, [0, 0.92, 0.25], 0.013, frameMat, disposables),
    makeTubeMesh(headTop, [0, 0.88, -0.48], 0.014, frameMat, disposables),
    makeTubeMesh([-0.20, 0.88, -0.48], [0.20, 0.88, -0.48], 0.013, frameMat, disposables),
    makeTubeMesh([-0.20, 0.88, -0.48], [-0.20, 0.78, -0.53], 0.012, frameMat, disposables),
    makeTubeMesh([0.20, 0.88, -0.48], [0.20, 0.78, -0.53], 0.012, frameMat, disposables),
  );

  const saddleGeom = new THREE.BoxGeometry(0.13, 0.026, 0.26);
  const lightGeom = new THREE.BoxGeometry(0.024, 0.048, 0.018);
  const pelvisGeom = new THREE.SphereGeometry(0.105, 10, 8);
  const torsoGeom = new THREE.CapsuleGeometry(0.115, 0.34, 6, 12);
  const bandGeom = new THREE.CylinderGeometry(0.118, 0.118, 0.09, 12);
  const headGeom = new THREE.SphereGeometry(0.088, 10, 8);
  const helmetGeom = new THREE.SphereGeometry(0.104, 12, 10);
  const visorGeom = new THREE.CylinderGeometry(0.095, 0.095, 0.036, 12, 1, true, Math.PI * 0.68, Math.PI * 0.64);
  const thighGeom = new THREE.CapsuleGeometry(0.062, 0.31, 5, 8);
  const shinGeom = new THREE.CapsuleGeometry(0.044, 0.32, 5, 8);
  disposables.push(
    saddleGeom,
    lightGeom,
    pelvisGeom,
    torsoGeom,
    bandGeom,
    headGeom,
    helmetGeom,
    visorGeom,
    thighGeom,
    shinGeom,
  );

  const saddle = new THREE.Mesh(saddleGeom, frameMat);
  saddle.position.set(0, 0.94, 0.26);
  const taillight = new THREE.Mesh(lightGeom, taillightMat);
  taillight.position.set(0, 0.84, 0.26);

  // 2. Sculpted Athletic Cyclist Body (pelvis, two-tone pro jersey, aero helmet, wrap visor, arms)
  const pelvis = new THREE.Mesh(pelvisGeom, bibMat);
  pelvis.position.set(0, 0.96, 0.24);
  pelvis.scale.set(1.12, 0.82, 1.05);
  pelvis.castShadow = !isGhost;

  const torso = new THREE.Mesh(torsoGeom, jerseyMat);
  torso.position.set(0, 1.19, -0.02);
  torso.rotation.x = -0.96;
  torso.scale.set(1.14, 1.0, 0.68);
  torso.castShadow = !isGhost;

  const chestBand = new THREE.Mesh(bandGeom, stripeMat);
  chestBand.position.set(0, 1.21, -0.04);
  chestBand.rotation.x = -0.96;
  chestBand.scale.set(1.16, 1.0, 0.70);

  const head = new THREE.Mesh(headGeom, skinMat);
  head.position.set(0, 1.40, -0.29);
  const helmet = new THREE.Mesh(helmetGeom, helmetMat);
  helmet.position.set(0, 1.435, -0.28);
  helmet.scale.set(0.95, 0.78, 1.32);
  helmet.castShadow = !isGhost;
  const visor = new THREE.Mesh(visorGeom, visorMat);
  visor.position.set(0, 1.40, -0.29);

  // Articulated arms locked onto brake hoods
  for (const side of [-1, 1] as const) {
    const sh: [number, number, number] = [side * 0.16, 1.29, -0.17];
    const el: [number, number, number] = [side * 0.20, 1.08, -0.34];
    const hd: [number, number, number] = [side * 0.20, 0.91, -0.51];
    group.add(
      makeTubeMesh(sh, el, 0.038, jerseyMat, disposables, 7),
      makeTubeMesh(el, hd, 0.030, skinMat, disposables, 7),
    );
  }

  // Articulated 2-segment legs (thigh + shin animated dynamically with real knee flexion!)
  const leftThigh = new THREE.Mesh(thighGeom, bibMat);
  const rightThigh = new THREE.Mesh(thighGeom, bibMat);
  const leftShin = new THREE.Mesh(shinGeom, skinMat);
  const rightShin = new THREE.Mesh(shinGeom, skinMat);
  for (const l of [leftThigh, rightThigh, leftShin, rightShin]) {
    l.castShadow = !isGhost;
  }

  group.add(
    saddle,
    taillight,
    pelvis,
    torso,
    chestBand,
    head,
    helmet,
    visor,
    leftThigh,
    rightThigh,
    leftShin,
    rightShin,
  );
  return { group, leftThigh, leftShin, rightThigh, rightShin, frontWheel, rearWheel, taillightMat };
}

/**
 * Builds a sleek, sculpted aerodynamic Swiss Touring Car (ExtrudeGeometry silhouette, recessed tinted
 * greenhouse, A/B/C pillars, alloy 5-spoke wheels, wing mirrors, roof rails, LED DRLs & Swiss plates)
 * OR an iconic sculpted Swiss Yellow PostAuto Mountain Coach with livery, LED destination sign & mirrors!
 */
function createSwissVehicleRig(
  isBus: boolean,
  bodyHex: number,
  canton: string,
  plateNum: string,
  routeLabel: string,
  disposables: Array<{ dispose: () => void }>,
): {
  group: THREE.Group;
  wheels: THREE.Group[];
  headlightMat: THREE.MeshStandardMaterial;
  taillightMat: THREE.MeshStandardMaterial;
} {
  const group = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: bodyHex,
    roughness: isBus ? 0.28 : 0.20,
    metalness: isBus ? 0.24 : 0.68,
  });
  const trimMat = new THREE.MeshStandardMaterial({
    color: 0x161a22,
    roughness: 0.72,
    metalness: 0.18,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x0a1320,
    roughness: 0.06,
    metalness: 0.85,
  });
  const chromeMat = new THREE.MeshStandardMaterial({
    color: 0xd8dee9,
    roughness: 0.18,
    metalness: 0.92,
  });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.90 });
  const brakeMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.5, metalness: 0.7 });
  const headlightMat = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    emissive: new THREE.Color(0xfef9e7),
    emissiveIntensity: 0.9,
    roughness: 0.12,
  });
  const taillightMat = new THREE.MeshStandardMaterial({
    color: 0xdc2626,
    emissive: new THREE.Color(0xff1e2d),
    emissiveIntensity: 0.9,
    roughness: 0.18,
  });

  disposables.push(bodyMat, trimMat, glassMat, chromeMat, tireMat, brakeMat, headlightMat, taillightMat);

  const plateTex = createSwissLicensePlateTexture(canton, plateNum, disposables);
  const plateMat = plateTex
    ? new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.35 })
    : new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.35 });
  disposables.push(plateMat);

  const wheels: THREE.Group[] = [];

  if (isBus) {
    // Iconic Sculpted Swiss Yellow PostAuto Mountain Coach (8.8 m long, 2.38 m wide, 3.05 m tall)
    // Side silhouette in (Z-forward=-X in shape -> rotated Y=+PI/2 so shape +X maps to -Z forward!)
    const busShape = new THREE.Shape();
    busShape.moveTo(-4.30, 0.36); // rear bottom
    busShape.lineTo(4.25, 0.36); // front lower bumper
    busShape.quadraticCurveTo(4.42, 0.42, 4.40, 0.95); // sculpted rounded nose
    busShape.lineTo(4.24, 2.86); // subtly raked panoramic windshield
    busShape.quadraticCurveTo(4.14, 3.05, 3.85, 3.05); // smooth front roof brow
    busShape.lineTo(-4.08, 3.05); // roof line
    busShape.quadraticCurveTo(-4.35, 3.03, -4.38, 2.75); // rear roof bevel
    busShape.lineTo(-4.38, 0.55); // rear tail
    busShape.quadraticCurveTo(-4.38, 0.36, -4.30, 0.36);

    const busW = 2.22;
    const busGeom = new THREE.ExtrudeGeometry(busShape, {
      depth: busW,
      bevelEnabled: true,
      bevelThickness: 0.08,
      bevelSize: 0.06,
      bevelSegments: 3,
    });
    busGeom.translate(0, 0, -busW * 0.5);
    busGeom.rotateY(Math.PI / 2); // Shape +X -> -Z (forward)!
    disposables.push(busGeom);

    const busMesh = new THREE.Mesh(busGeom, bodyMat);
    busMesh.castShadow = true;
    busMesh.receiveShadow = true;
    group.add(busMesh);

    // Side PostAuto Livery Panels (yellow + red lower band + flush tinted panoramic windows + PostAuto logo!)
    const liveryTex = createPostAutoLiveryTexture(disposables);
    const liveryMat = liveryTex
      ? new THREE.MeshStandardMaterial({ map: liveryTex, roughness: 0.26, metalness: 0.25 })
      : bodyMat;
    if (liveryMat !== bodyMat) disposables.push(liveryMat);
    const sidePanelGeom = new THREE.PlaneGeometry(8.35, 2.48);
    disposables.push(sidePanelGeom);
    for (const side of [-1, 1] as const) {
      const panel = new THREE.Mesh(sidePanelGeom, liveryMat);
      panel.position.set(side * 1.195, 1.66, 0.04);
      panel.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      group.add(panel);
    }

    // Front panoramic windshield + amber LED route destination board + rear glass + red lower bumper
    const frontGlassGeom = new THREE.PlaneGeometry(2.14, 1.38);
    const rearGlassGeom = new THREE.PlaneGeometry(2.08, 1.15);
    const dispGeom = new THREE.PlaneGeometry(1.55, 0.26);
    const dispTex = createPostAutoDisplayTexture(routeLabel, disposables);
    const dispMat = dispTex
      ? new THREE.MeshStandardMaterial({
          map: dispTex,
          emissiveMap: dispTex,
          emissive: new THREE.Color(0xfbbf24),
          emissiveIntensity: 1.2,
          roughness: 0.2,
        })
      : trimMat;
    if (dispMat !== trimMat) disposables.push(dispMat);

    const acPodGeom = new THREE.BoxGeometry(1.65, 0.22, 3.4);
    const frontGrilleGeom = new THREE.BoxGeometry(1.45, 0.34, 0.08);
    const busLightGeom = new THREE.BoxGeometry(0.36, 0.14, 0.08);
    const rearLightGeom = new THREE.BoxGeometry(0.16, 0.56, 0.08);
    const mirrorArmGeom = new THREE.BoxGeometry(0.28, 0.04, 0.05);
    const mirrorHeadGeom = new THREE.BoxGeometry(0.14, 0.36, 0.12);
    const plateGeom = new THREE.PlaneGeometry(0.52, 0.13);
    disposables.push(
      frontGlassGeom,
      rearGlassGeom,
      dispGeom,
      acPodGeom,
      frontGrilleGeom,
      busLightGeom,
      rearLightGeom,
      mirrorArmGeom,
      mirrorHeadGeom,
      plateGeom,
    );

    const frontGlass = new THREE.Mesh(frontGlassGeom, glassMat);
    frontGlass.position.set(0, 1.98, -4.34);
    frontGlass.rotation.y = Math.PI;
    frontGlass.rotation.x = 0.08;

    const dispBoard = new THREE.Mesh(dispGeom, dispMat);
    dispBoard.position.set(0, 2.74, -4.29);
    dispBoard.rotation.y = Math.PI;

    const rearGlass = new THREE.Mesh(rearGlassGeom, glassMat);
    rearGlass.position.set(0, 2.18, 4.45);

    const acPod = new THREE.Mesh(acPodGeom, trimMat);
    acPod.position.set(0, 3.16, -0.4);

    const grille = new THREE.Mesh(frontGrilleGeom, trimMat);
    grille.position.set(0, 0.72, -4.44);

    const frontPlate = new THREE.Mesh(plateGeom, plateMat);
    frontPlate.position.set(0, 0.52, -4.48);
    frontPlate.rotation.y = Math.PI;
    const rearPlate = new THREE.Mesh(plateGeom, plateMat);
    rearPlate.position.set(0, 0.64, 4.48);

    group.add(frontGlass, dispBoard, rearGlass, acPod, grille, frontPlate, rearPlate);

    // Coach side mirrors on twin arms
    for (const side of [-1, 1] as const) {
      const arm = new THREE.Mesh(mirrorArmGeom, trimMat);
      arm.position.set(side * 1.24, 2.15, -4.18);
      const head = new THREE.Mesh(mirrorHeadGeom, trimMat);
      head.position.set(side * 1.38, 2.02, -4.24);
      group.add(arm, head);
    }

    // Twin crisp LED headlights & vertical red LED rear taillights
    for (const lx of [-0.88, 0.88]) {
      const hl = new THREE.Mesh(busLightGeom, headlightMat);
      hl.position.set(lx, 0.74, -4.45);
      const tl = new THREE.Mesh(rearLightGeom, taillightMat);
      tl.position.set(lx * 1.08, 1.15, 4.46);
      group.add(hl, tl);
    }

    // Multi-spoke alloy coach wheels
    for (const wx of [-1.06, 1.06]) {
      for (const wz of [-2.68, 2.55]) {
        const w = createAlloyWheelGroup(0.49, 0.28, tireMat, chromeMat, brakeMat, disposables);
        w.position.set(wx, 0.49, wz);
        group.add(w);
        wheels.push(w);
      }
    }
  } else {
    // Sculpted Modern Swiss Alpine Touring Wagon / Avant (Audi A4 Avant / Volvo V60 style, 4.55m x 1.84m)
    const carShape = new THREE.Shape();
    carShape.moveTo(-2.15, 0.24); // rear lower diffuser
    carShape.lineTo(2.12, 0.22); // front aerodynamic lip
    carShape.quadraticCurveTo(2.28, 0.28, 2.26, 0.62); // front bumper & grille nose
    carShape.quadraticCurveTo(2.22, 0.82, 1.98, 0.88); // hood front edge
    carShape.lineTo(0.95, 0.96); // long sleek hood
    carShape.lineTo(0.28, 1.40); // raked aerodynamic windshield (~34 deg)
    carShape.quadraticCurveTo(0.14, 1.46, -0.05, 1.46); // smooth roof header
    carShape.lineTo(-1.38, 1.43); // gently sloping touring wagon roofline
    carShape.quadraticCurveTo(-1.62, 1.40, -1.78, 1.24); // rear spoiler & hatch top
    carShape.lineTo(-2.12, 0.92); // angled rear tailgate glass
    carShape.quadraticCurveTo(-2.26, 0.80, -2.25, 0.44); // sculpted rear bumper
    carShape.quadraticCurveTo(-2.24, 0.25, -2.15, 0.24);

    const bodyW = 1.66;
    const bodyGeom = new THREE.ExtrudeGeometry(carShape, {
      depth: bodyW,
      bevelEnabled: true,
      bevelThickness: 0.09,
      bevelSize: 0.07,
      bevelSegments: 3,
    });
    bodyGeom.translate(0, 0, -bodyW * 0.5);
    bodyGeom.rotateY(Math.PI / 2); // Shape +X -> -Z (forward)!
    disposables.push(bodyGeom);

    const carBody = new THREE.Mesh(bodyGeom, bodyMat);
    carBody.castShadow = true;
    carBody.receiveShadow = true;
    group.add(carBody);

    // Sculpted recessed dark-tinted cabin greenhouse (windshield + side windows + rear hatch glass!)
    const cabinShape = new THREE.Shape();
    cabinShape.moveTo(0.84, 0.94);
    cabinShape.lineTo(0.26, 1.37);
    cabinShape.lineTo(-1.35, 1.36);
    cabinShape.lineTo(-1.98, 0.94);
    cabinShape.closePath();

    const cabinW = 1.72;
    const cabinGeom = new THREE.ExtrudeGeometry(cabinShape, {
      depth: cabinW,
      bevelEnabled: true,
      bevelThickness: 0.04,
      bevelSize: 0.03,
      bevelSegments: 2,
    });
    cabinGeom.translate(0, 0, -cabinW * 0.5);
    cabinGeom.rotateY(Math.PI / 2);
    disposables.push(cabinGeom);
    const greenhouse = new THREE.Mesh(cabinGeom, glassMat);
    group.add(greenhouse);

    // Painted B & C pillars splitting the side greenhouse into front, rear, and quarter windows!
    const pillarGeom = new THREE.BoxGeometry(1.81, 0.42, 0.085);
    const roofRailGeom = new THREE.BoxGeometry(0.045, 0.045, 1.48);
    const grilleGeom = new THREE.BoxGeometry(0.98, 0.28, 0.08);
    const grilleRimGeom = new THREE.BoxGeometry(1.04, 0.32, 0.05);
    const diffuserGeom = new THREE.BoxGeometry(1.56, 0.16, 0.12);
    const exhaustGeom = new THREE.CylinderGeometry(0.048, 0.048, 0.16, 10);
    exhaustGeom.rotateX(Math.PI / 2);
    const headLightGeom = new THREE.BoxGeometry(0.42, 0.11, 0.14);
    const tailBarGeom = new THREE.BoxGeometry(1.62, 0.09, 0.08);
    const mirrorGeom = new THREE.BoxGeometry(0.22, 0.11, 0.14);
    const archGeom = new THREE.CylinderGeometry(0.40, 0.40, 0.26, 16, 1, false, 0, Math.PI);
    archGeom.rotateZ(Math.PI / 2);
    const plateGeom = new THREE.PlaneGeometry(0.46, 0.115);
    disposables.push(
      pillarGeom,
      roofRailGeom,
      grilleGeom,
      grilleRimGeom,
      diffuserGeom,
      exhaustGeom,
      headLightGeom,
      tailBarGeom,
      mirrorGeom,
      archGeom,
      plateGeom,
    );

    const bPillar = new THREE.Mesh(pillarGeom, trimMat);
    bPillar.position.set(0, 1.15, 0.16);
    bPillar.rotation.x = 0.08;
    const cPillar = new THREE.Mesh(pillarGeom, bodyMat);
    cPillar.position.set(0, 1.15, 0.96);
    cPillar.rotation.x = -0.22;
    group.add(bPillar, cPillar);

    // Brushed aluminum touring roof rails + aerodynamic side wing mirrors
    for (const side of [-1, 1] as const) {
      const rail = new THREE.Mesh(roofRailGeom, chromeMat);
      rail.position.set(side * 0.62, 1.49, 0.56);
      const mirror = new THREE.Mesh(mirrorGeom, bodyMat);
      mirror.position.set(side * 0.98, 1.03, -0.62);
      group.add(rail, mirror);
    }

    // Front honeycomb grille with chrome bezel + rear dark diffuser & twin chrome exhausts
    const grille = new THREE.Mesh(grilleGeom, trimMat);
    grille.position.set(0, 0.56, -2.30);
    const grilleRim = new THREE.Mesh(grilleRimGeom, chromeMat);
    grilleRim.position.set(0, 0.56, -2.28);
    const diffuser = new THREE.Mesh(diffuserGeom, trimMat);
    diffuser.position.set(0, 0.30, 2.26);
    group.add(grille, grilleRim, diffuser);

    for (const ex of [-0.54, 0.54]) {
      const exhaust = new THREE.Mesh(exhaustGeom, chromeMat);
      exhaust.position.set(ex, 0.29, 2.31);
      group.add(exhaust);
    }

    // Sleek angular LED DRL headlights + modern full-width red LED rear light bar
    for (const lx of [-0.64, 0.64]) {
      const hl = new THREE.Mesh(headLightGeom, headlightMat);
      hl.position.set(lx, 0.68, -2.23);
      hl.rotation.y = lx > 0 ? -0.18 : 0.18;
      group.add(hl);
    }
    const tailBar = new THREE.Mesh(tailBarGeom, taillightMat);
    tailBar.position.set(0, 0.80, 2.26);
    group.add(tailBar);

    // Front & rear Swiss license plates
    const frontPlate = new THREE.Mesh(plateGeom, plateMat);
    frontPlate.position.set(0, 0.42, -2.35);
    frontPlate.rotation.y = Math.PI;
    const rearPlate = new THREE.Mesh(plateGeom, plateMat);
    rearPlate.position.set(0, 0.58, 2.32);
    group.add(frontPlate, rearPlate);

    // Recessed dark wheel arches + 5-spoke metallic alloy wheels
    for (const wx of [-0.82, 0.82]) {
      for (const wz of [-1.36, 1.32]) {
        const arch = new THREE.Mesh(archGeom, trimMat);
        arch.position.set(wx * 0.94, 0.36, wz);
        group.add(arch);

        const w = createAlloyWheelGroup(0.35, 0.23, tireMat, chromeMat, brakeMat, disposables);
        w.position.set(wx, 0.35, wz);
        group.add(w);
        wheels.push(w);
      }
    }
  }

  return { group, wheels, headlightMat, taillightMat };
}

/**
 * Brings the Swiss Alpine pass to life:
 * - Articulated AI climbing & descending cyclists with diamond carbon frames & knee-flexing legs
 * - Optional translucent cyan-emerald Ghost Pacer driven by a saved ride
 * - Sculpted Swiss opposite-lane traffic including the iconic yellow PostAuto bus & modern touring wagons
 * - Soaring alpine choughs / mountain eagles circling thermals above ridges
 */
export class LivingWorldSystem {
  public readonly group = new THREE.Group();
  private readonly disposables: Array<{ dispose: () => void }> = [];
  private readonly cyclists: AiCyclistAgent[] = [];
  private readonly vehicles: AlpineVehicleAgent[] = [];
  private readonly birds: SoaringBirdAgent[] = [];

  private ghostRig: ReturnType<typeof createCyclistRig> | null = null;
  private ghostSamples: GhostRideSample[] = [];
  private ghostDistanceM: number | null = null;
  private ghostCrankPhase = 0;
  private showTraffic = true;
  private showOtherRiders = true;
  private showGhost = true;

  private route: RoutePackage | null = null;
  private readonly stationScratch = {} as RouteStation;
  private readonly aheadScratch = {} as RouteStation;
  private readonly localPosScratch = { x: 0, y: 0, z: 0 };
  private readonly localAheadScratch = { x: 0, y: 0, z: 0 };
  private readonly fwdScratch = new THREE.Vector3();
  private readonly rightScratch = new THREE.Vector3();
  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpC = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();

  constructor() {
    this.group.name = 'SwissLivingWorldGroup';
  }

  private orientLimb(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3): void {
    mesh.position.copy(a).add(b).multiplyScalar(0.5);
    this.tmpDir.subVectors(b, a);
    const len = this.tmpDir.length();
    if (len > 1e-4) {
      this.tmpDir.divideScalar(len);
      mesh.quaternion.setFromUnitVectors(this.upAxis, this.tmpDir);
    }
  }

  private updateCyclistLegs(
    leftThigh: THREE.Mesh,
    leftShin: THREE.Mesh,
    rightThigh: THREE.Mesh,
    rightShin: THREE.Mesh,
    crankAngle: number,
  ): void {
    const animateSide = (side: -1 | 1, ang: number, thigh: THREE.Mesh, shin: THREE.Mesh) => {
      const x = side * 0.11;
      const hipY = 0.94;
      const hipZ = 0.24;
      const pedalY = 0.30 + Math.sin(ang) * 0.17;
      const pedalZ = 0.06 - Math.cos(ang) * 0.17;
      // Smooth forward-bending knee arc between hip and pedal
      const midY = (hipY + pedalY) * 0.5 + 0.05;
      const midZ = (hipZ + pedalZ) * 0.5 - 0.19 - Math.max(0, Math.sin(ang)) * 0.06;

      this.tmpA.set(x, hipY, hipZ);
      this.tmpB.set(x, midY, midZ);
      this.tmpC.set(x, pedalY, pedalZ);
      this.orientLimb(thigh, this.tmpA, this.tmpB);
      this.orientLimb(shin, this.tmpB, this.tmpC);
    };

    animateSide(-1, crankAngle, leftThigh, leftShin);
    animateSide(1, crankAngle + Math.PI, rightThigh, rightShin);
  }

  public buildForRoute(route: RoutePackage): void {
    this.clear();
    this.route = route;
    if (route.totalDistanceM < 250) return;

    // 1. Spawn 5 Articulated AI Cyclists (3 climbing ahead, 2 descending in oncoming lane)
    const kits = [0x0284c7, 0x16a34a, 0xeab308, 0xf97316, 0x334155];
    const startOffsets = [95, 340, 780, 480, 1250];
    for (let i = 0; i < 5; i++) {
      const rig = createCyclistRig(kits[i]!, false, this.disposables);
      const isClimbing = i < 3;
      const dist = Math.min(route.totalDistanceM - 40, startOffsets[i]!);
      this.group.add(rig.group);
      this.cyclists.push({
        ...rig,
        distanceM: Math.max(20, dist),
        speedMs: isClimbing ? 3.4 + i * 0.7 : 9.8 + (i - 3) * 1.8,
        direction: isClimbing ? 1 : -1,
        laneOffsetM: isClimbing ? 1.05 : -1.45,
        crankPhase: i * 1.3,
      });
    }

    // 2. Build Ghost Pacer rig (hidden until saved ride samples are loaded)
    this.ghostRig = createCyclistRig(0x22d3ee, true, this.disposables);
    this.ghostRig.group.visible = false;
    this.group.add(this.ghostRig.group);

    // 3. Spawn Iconic Swiss Yellow PostAuto Bus + 2 Sculpted Swiss Alpine Touring Wagons
    const vehicleSpecs: Array<{
      isBus: boolean;
      color: number;
      canton: string;
      plate: string;
      startM: number;
      speedMs: number;
    }> = [
      { isBus: true, color: 0xf5c400, canton: 'UR', plate: '11 402', startM: 520, speedMs: 8.8 },
      { isBus: false, color: 0xd0d7e2, canton: 'ZH', plate: '482 190', startM: 1120, speedMs: 12.2 },
      { isBus: false, color: 0x1e3550, canton: 'GR', plate: '88 214', startM: 1780, speedMs: 11.4 },
    ];
    for (const spec of vehicleSpecs) {
      const vRig = createSwissVehicleRig(
        spec.isBus,
        spec.color,
        spec.canton,
        spec.plate,
        route.name,
        this.disposables,
      );
      this.group.add(vRig.group);
      this.vehicles.push({
        ...vRig,
        distanceM: Math.min(route.totalDistanceM - 30, spec.startM),
        speedMs: spec.speedMs,
        direction: -1,
        isBus: spec.isBus,
      });
    }

    // 4. Spawn 8 Soaring Alpine Choughs / Mountain Eagles circling thermals overhead
    const birdMat = new THREE.MeshStandardMaterial({
      color: 0x111827,
      roughness: 0.78,
      side: THREE.DoubleSide,
    });
    const wingGeom = new THREE.PlaneGeometry(0.75, 0.24);
    wingGeom.translate(0.375, 0, 0);
    const bodyGeom = new THREE.ConeGeometry(0.06, 0.42, 5);
    bodyGeom.rotateX(Math.PI / 2);
    this.disposables.push(birdMat, wingGeom, bodyGeom);

    for (let i = 0; i < 8; i++) {
      const bGroup = new THREE.Group();
      const body = new THREE.Mesh(bodyGeom, birdMat);
      const leftWing = new THREE.Mesh(wingGeom, birdMat);
      leftWing.rotation.x = -Math.PI / 2;
      leftWing.scale.x = -1;
      const rightWing = new THREE.Mesh(wingGeom, birdMat);
      rightWing.rotation.x = -Math.PI / 2;
      bGroup.add(body, leftWing, rightWing);
      this.group.add(bGroup);

      this.birds.push({
        group: bGroup,
        leftWing,
        rightWing,
        angleRad: (i / 8) * Math.PI * 2,
        angularSpeed: (0.14 + (i % 3) * 0.04) * (i % 2 === 0 ? 1 : -1),
        orbitRadiusM: 48 + (i % 4) * 26,
        altitudeOffsetM: 34 + (i % 5) * 14,
        flapPhase: i * 1.1,
      });
    }
  }

  public setWorldVisibility(showTraffic: boolean, showOtherRiders: boolean, showGhost: boolean): void {
    this.showTraffic = showTraffic;
    this.showOtherRiders = showOtherRiders;
    this.showGhost = showGhost;
    if (!showTraffic) {
      for (const v of this.vehicles) v.group.visible = false;
    }
    if (!showOtherRiders) {
      for (const c of this.cyclists) c.group.visible = false;
    }
    if (!showGhost && this.ghostRig) {
      this.ghostRig.group.visible = false;
      this.ghostDistanceM = null;
    }
  }

  public setGhostSamples(samples: GhostRideSample[]): void {
    this.ghostSamples = samples;
    if (this.ghostRig) {
      this.ghostRig.group.visible = this.showGhost && samples.length >= 2;
    }
  }

  public getGhostDistanceM(): number | null {
    return this.ghostDistanceM;
  }

  private placeObjectOnRoute(
    obj: THREE.Object3D,
    distanceM: number,
    direction: 1 | -1,
    laneOffsetM: number,
    origin: FloatingOrigin,
    leanRad = 0,
  ): RouteStation | null {
    if (!this.route) return null;
    const clampedD = Math.max(1, Math.min(this.route.totalDistanceM - 1, distanceM));
    const st = sampleRouteAtDistance(this.route, clampedD, this.stationScratch);
    const lookD = Math.max(0, Math.min(this.route.totalDistanceM, clampedD + direction * 8));
    const ahead = sampleRouteAtDistance(this.route, lookD, this.aheadScratch);

    origin.lv95ToLocal(
      { east: st.east, north: st.north, elevation: st.elevationM + 0.06 },
      this.localPosScratch,
    );
    origin.lv95ToLocal(
      { east: ahead.east, north: ahead.north, elevation: ahead.elevationM + 0.06 },
      this.localAheadScratch,
    );

    this.fwdScratch.set(
      this.localAheadScratch.x - this.localPosScratch.x,
      this.localAheadScratch.y - this.localPosScratch.y,
      this.localAheadScratch.z - this.localPosScratch.z,
    );
    if (this.fwdScratch.lengthSq() < 1e-6) {
      this.fwdScratch.set(Math.sin(st.headingRad) * direction, 0, -Math.cos(st.headingRad) * direction);
    } else {
      this.fwdScratch.normalize();
    }

    const routeFwdX = this.fwdScratch.x * direction;
    const routeFwdZ = this.fwdScratch.z * direction;
    this.rightScratch.set(-routeFwdZ, 0, routeFwdX);
    if (this.rightScratch.lengthSq() > 1e-6) {
      this.rightScratch.normalize();
    } else {
      this.rightScratch.set(1, 0, 0);
    }

    obj.position.set(
      this.localPosScratch.x + this.rightScratch.x * laneOffsetM,
      this.localPosScratch.y,
      this.localPosScratch.z + this.rightScratch.z * laneOffsetM,
    );
    const yaw = Math.atan2(-this.fwdScratch.x, -this.fwdScratch.z);
    const pitch = Math.asin(THREE.MathUtils.clamp(this.fwdScratch.y, -0.42, 0.42));
    obj.rotation.order = 'YXZ';
    obj.rotation.set(pitch, yaw, leanRad);
    return st;
  }

  public update(
    dtSec: number,
    elapsedSec: number,
    riderDistanceM: number,
    riderLocalPos: THREE.Vector3,
    origin: FloatingOrigin,
    daylight: number,
    exerciseElapsedSec: number,
    paused: boolean,
  ): void {
    if (!this.route) return;
    const nightBoost = Math.max(0, Math.min(1, 1 - daylight * 1.8));
    const totalLen = this.route.totalDistanceM;
    const stepDt = paused ? 0 : dtSec;

    // 1. Update Articulated AI Cyclists
    if (!this.showOtherRiders) {
      for (const c of this.cyclists) c.group.visible = false;
    } else for (const c of this.cyclists) {
      c.distanceM += c.speedMs * c.direction * stepDt;
      if (c.distanceM - riderDistanceM > 1400 || c.distanceM >= totalLen - 15) {
        c.distanceM = Math.max(15, riderDistanceM - 220);
      } else if (riderDistanceM - c.distanceM > 1100 || c.distanceM <= 15) {
        c.distanceM = Math.min(totalLen - 25, riderDistanceM + 350 + (c.crankPhase % 1) * 450);
      }

      const st = this.placeObjectOnRoute(
        c.group,
        c.distanceM,
        c.direction,
        c.laneOffsetM,
        origin,
      );
      if (!st) continue;
      const near = Math.abs(c.distanceM - riderDistanceM) < 850;
      c.group.visible = near;
      if (!near) continue;

      const pedalRate = c.direction === 1 ? 8.2 : 3.2;
      c.crankPhase += pedalRate * stepDt;
      const wheelSpin = (c.speedMs / 0.34) * stepDt;
      c.frontWheel.rotation.x -= wheelSpin;
      c.rearWheel.rotation.x -= wheelSpin;
      this.updateCyclistLegs(c.leftThigh, c.leftShin, c.rightThigh, c.rightShin, c.crankPhase);
      c.taillightMat.emissiveIntensity = 0.9 + nightBoost * 2.8;
    }

    // 2. Update PR Phantom Ghost (if enabled, not in a workout, and fastest PR samples exist)
    if (this.ghostRig && this.showGhost && this.ghostSamples.length >= 2) {
      const gDist = interpolateGhostDistance(this.ghostSamples, exerciseElapsedSec);
      this.ghostDistanceM = gDist;
      if (gDist !== null && Math.abs(gDist - riderDistanceM) < 1200) {
        this.ghostRig.group.visible = true;
        this.placeObjectOnRoute(this.ghostRig.group, gDist, 1, 0.25, origin);
        this.ghostCrankPhase += 9.0 * stepDt;
        this.updateCyclistLegs(
          this.ghostRig.leftThigh,
          this.ghostRig.leftShin,
          this.ghostRig.rightThigh,
          this.ghostRig.rightShin,
          this.ghostCrankPhase,
        );
        this.ghostRig.frontWheel.rotation.x -= 12 * stepDt;
        this.ghostRig.rearWheel.rotation.x -= 12 * stepDt;
        this.ghostRig.taillightMat.emissiveIntensity = 1.4 + Math.sin(elapsedSec * 6) * 0.5;
      } else {
        this.ghostRig.group.visible = false;
      }
    } else {
      this.ghostDistanceM = null;
      if (this.ghostRig) this.ghostRig.group.visible = false;
    }

    // 3. Update Sculpted Swiss PostAuto Bus & Touring Cars
    if (!this.showTraffic) {
      for (const v of this.vehicles) v.group.visible = false;
    } else for (const v of this.vehicles) {
      v.distanceM += v.speedMs * v.direction * stepDt;
      if (riderDistanceM - v.distanceM > 320 || v.distanceM <= 20) {
        v.distanceM = Math.min(totalLen - 30, riderDistanceM + 620 + (v.isBus ? 280 : 120));
      } else if (v.distanceM - riderDistanceM > 1400) {
        v.distanceM = Math.max(25, riderDistanceM + 460);
      }

      const st = sampleRouteAtDistance(
        this.route,
        Math.max(1, Math.min(totalLen - 1, v.distanceM)),
        this.stationScratch,
      );
      const wideEnough = st.roadWidthM >= (v.isBus ? 5.2 : 4.2);
      const visibleRange =
        Math.abs(v.distanceM - riderDistanceM) < 750 && wideEnough && st.surface !== 'gravel';
      v.group.visible = visibleRange;
      if (!visibleRange) continue;

      // Smooth hairpin speed easing + realistic suspension body roll through tight Alpine curves
      const curveFactor = Math.max(0.45, 1 - Math.min(0.55, Math.abs(st.curvature) * 18));
      const effSpeed = v.speedMs * curveFactor;
      if (v.direction === -1) {
        // Compensate step delta for tight hairpin braking without backward jump
        v.distanceM += (v.speedMs - effSpeed) * stepDt;
      }
      const bodyRoll = THREE.MathUtils.clamp(st.curvature * effSpeed * (v.isBus ? 0.65 : 0.45), -0.06, 0.06);

      const laneOff = -Math.max(1.55, st.roadWidthM * 0.27);
      this.placeObjectOnRoute(v.group, v.distanceM, v.direction, laneOff, origin, bodyRoll);
      const spin = (effSpeed / (v.isBus ? 0.49 : 0.35)) * stepDt;
      for (const w of v.wheels) w.rotation.x -= spin;
      v.headlightMat.emissiveIntensity = 0.7 + nightBoost * 4.5;
      // Brake lights brighten naturally on steep descents or tight hairpins!
      const braking = st.grade * v.direction < -0.045 || curveFactor < 0.75 ? 2.4 : 0;
      v.taillightMat.emissiveIntensity = 0.7 + nightBoost * 3.6 + braking;
    }

    // 4. Update Soaring Alpine Choughs / Mountain Eagles (daytime only)
    const birdsVisible = daylight > 0.18;
    for (const b of this.birds) {
      b.group.visible = birdsVisible;
      if (!birdsVisible) continue;
      b.angleRad += b.angularSpeed * stepDt;
      b.flapPhase += 3.8 * stepDt;
      const bx = riderLocalPos.x + Math.cos(b.angleRad) * b.orbitRadiusM;
      const bz = riderLocalPos.z + Math.sin(b.angleRad) * b.orbitRadiusM;
      const by = riderLocalPos.y + b.altitudeOffsetM + Math.sin(b.angleRad * 2.0) * 4.5;
      b.group.position.set(bx, by, bz);

      const dirSign = b.angularSpeed >= 0 ? 1 : -1;
      const tx = -Math.sin(b.angleRad) * dirSign;
      const tz = Math.cos(b.angleRad) * dirSign;
      b.group.rotation.order = 'YXZ';
      b.group.rotation.set(0, Math.atan2(-tx, -tz), dirSign * 0.24);

      const flapCycle = Math.sin(b.flapPhase * 0.35);
      const wingAngle = flapCycle > 0.55 ? Math.sin(b.flapPhase * 2.8) * 0.42 : 0.12;
      b.leftWing.rotation.z = -wingAngle;
      b.rightWing.rotation.z = wingAngle;
    }
  }

  public clear(): void {
    this.route = null;
    this.cyclists.length = 0;
    this.vehicles.length = 0;
    this.birds.length = 0;
    this.ghostRig = null;
    this.ghostDistanceM = null;
    while (this.group.children.length > 0) {
      this.group.remove(this.group.children[0]!);
    }
    for (const d of this.disposables) safeDispose(d);
    this.disposables.length = 0;
  }

  public dispose(): void {
    this.clear();
  }
}
