import * as THREE from 'three';
import type { SurfaceType } from '@swiss-cycling/shared';
import {
  advanceCyclistBiomechanics,
  computeAnkleFromPedal,
  computeAnklePitchRad,
  computeRiderAnthropometry,
  createInitialPostureBlend,
  solveCyclistElbowIK,
  type CyclistPosture,
  type RiderAnthropometry,
} from './cyclistKinematics.js';

export type CameraMode = 'cockpit' | 'chase' | 'drone';

export interface CockpitTelemetry {
  powerW: number;
  speedKmh: number;
  gradePct: number;
  distKm: number;
  hrBpm: number | null;
  gearLabel: string;
  surface: SurfaceType;
  ergActive: boolean;
}

/**
 * Pure analytical 2-bone IK solver in the sagittal (Y-Z) plane for cyclist leg kinematics:
 * Given hip `(hy, hz)` and ankle/pedal `(py, pz)` positions with `thighLen` and `shinLen`,
 * returns the forward-bending knee `(ky, kz)` position (`-Z` is forward in bike-local coords).
 */
export function solveCyclistKneeIK(
  hipY: number,
  hipZ: number,
  pedalY: number,
  pedalZ: number,
  thighLen: number,
  shinLen: number,
): { kneeY: number; kneeZ: number } {
  const dy = pedalY - hipY;
  const dz = pedalZ - hipZ;
  const maxReach = thighLen + shinLen - 0.012;
  const minReach = Math.abs(thighLen - shinLen) + 0.02;
  const rawDist = Math.hypot(dy, dz);
  const d = Math.max(minReach, Math.min(maxReach, rawDist));

  const dirY = dy / (rawDist || 1);
  const dirZ = dz / (rawDist || 1);
  // Forward perpendicular in Y-Z plane (bike faces -Z, so knee bends toward -Z / +Y)
  const fwdY = -dirZ;
  const fwdZ = dirY;

  const cosA = THREE.MathUtils.clamp(
    (thighLen * thighLen + d * d - shinLen * shinLen) / (2 * thighLen * d),
    -1,
    1,
  );
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

  // Ensure knee always bends forward (-Z direction)
  const sign = fwdZ < 0 ? 1 : -1;
  return {
    kneeY: hipY + dirY * (thighLen * cosA) + fwdY * (thighLen * sinA * sign),
    kneeZ: hipZ + dirZ * (thighLen * cosA) + fwdZ * (thighLen * sinA * sign),
  };
}

/** Places & orients a unit-Y limb mesh cleanly between two 3D joints `a` and `b`. */
function orientSegmentBetween(
  mesh: THREE.Object3D,
  a: THREE.Vector3,
  b: THREE.Vector3,
  upAxis: THREE.Vector3,
  dirScratch: THREE.Vector3,
  girthScale = 1,
): void {
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  dirScratch.subVectors(b, a);
  const len = dirScratch.length();
  if (len > 1e-4) {
    dirScratch.divideScalar(len);
    mesh.quaternion.setFromUnitVectors(upAxis, dirScratch);
    mesh.scale.set(girthScale, len, girthScale);
  }
}

function makeTube(
  a: [number, number, number],
  b: [number, number, number],
  rTop: number,
  rBot: number,
  mat: THREE.Material,
  radialSegs = 8,
): THREE.Mesh {
  const va = new THREE.Vector3(...a);
  const vb = new THREE.Vector3(...b);
  const len = va.distanceTo(vb);
  const geom = new THREE.CylinderGeometry(rTop, rBot, len, radialSegs);
  const mesh = new THREE.Mesh(geom, mat);
  mesh.position.copy(va).add(vb).multiplyScalar(0.5);
  const dir = vb.clone().sub(va).normalize();
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  mesh.castShadow = true;
  return mesh;
}

/** Sculpted anatomical limb profile (unit length Y in [-0.5, +0.5], where +0.5 is proximal joint `b` and -0.5 is `a`). */
function createSculptedLimbGeometry(
  profile: Array<[number, number]>, // [radius, y in -0.5..+0.5]
  radialSegs = 12,
): THREE.BufferGeometry {
  const pts = profile.map(([r, y]) => new THREE.Vector2(r, y));
  const geom = new THREE.LatheGeometry(pts, radialSegs);
  geom.computeVertexNormals();
  return geom;
}

function createAeroWheelGroup(
  tireMat: THREE.Material,
  tanWallMat: THREE.Material,
  rimMat: THREE.Material,
  metalMat: THREE.Material,
  withCassette = false,
): THREE.Group {
  const wheel = new THREE.Group();

  // 700x28c road tire (outer radius ~0.34m) + pro tan-wall cotton casing (Vittoria Corsa look!)
  const tire = new THREE.Mesh(new THREE.TorusGeometry(0.326, 0.018, 12, 36), tireMat);
  tire.rotation.y = Math.PI / 2;
  tire.castShadow = true;
  wheel.add(tire);

  const tanWall = new THREE.Mesh(new THREE.TorusGeometry(0.312, 0.015, 8, 36), tanWallMat);
  tanWall.rotation.y = Math.PI / 2;
  wheel.add(tanWall);

  // 48mm deep-section UD carbon aero rim
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.292, 0.019, 10, 36), rimMat);
  rim.rotation.y = Math.PI / 2;
  wheel.add(rim);

  // Center hub + disc brake rotor
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.095, 12), metalMat);
  hub.rotation.z = Math.PI / 2;
  wheel.add(hub);

  const rotor = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.004, 18), metalMat);
  rotor.rotation.z = Math.PI / 2;
  rotor.position.x = -0.032;
  wheel.add(rotor);

  // 12-speed Alpine climbing cassette on rear wheel (stepped silver cog stack)
  if (withCassette) {
    const cassette = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.068, 0.036, 18), metalMat);
    cassette.rotation.z = Math.PI / 2;
    cassette.position.x = 0.034;
    wheel.add(cassette);
  }

  // 16 radial bladed aero spokes
  const spokeGeom = new THREE.CylinderGeometry(0.0018, 0.0018, 0.56, 4);
  for (let s = 0; s < 8; s++) {
    const spoke = new THREE.Mesh(spokeGeom, metalMat);
    spoke.rotation.x = (s / 8) * Math.PI;
    wheel.add(spoke);
  }

  return wheel;
}

/** Procedural Tour de Suisse pro jersey CanvasTexture (customizable kit colors & Swiss cross). */
function createSwissJerseyTexture(jerseyHex = '#c8162d', accentHex = '#dc2626', showSwissCross = true): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = jerseyHex;
  ctx.fillRect(0, 0, 256, 256);

  // Subtle athletic micro-mesh fabric weave
  ctx.fillStyle = 'rgba(0,0,0,0.06)';
  for (let y = 0; y < 256; y += 4) {
    ctx.fillRect(0, y, 256, 1);
  }
  // Dark athletic side mesh panels
  ctx.fillStyle = '#181e2c';
  ctx.fillRect(0, 0, 26, 256);
  ctx.fillRect(230, 0, 26, 256);

  // Bold chest & back racing band
  ctx.fillStyle = showSwissCross ? '#f8fafc' : accentHex;
  ctx.fillRect(26, 78, 204, 46);
  ctx.fillStyle = '#111827';
  ctx.fillRect(26, 124, 204, 8);

  if (showSwissCross) {
    // Crisp Swiss cross badge centered on back/chest band
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(108, 84, 40, 34);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(124, 89, 8, 24);
    ctx.fillRect(116, 97, 24, 8);
  }

  // Rear 3-pocket seam lines + subtle reflective safety strip at waist hem
  ctx.strokeStyle = 'rgba(15, 23, 42, 0.42)';
  ctx.lineWidth = 3;
  ctx.strokeRect(58, 176, 140, 52);
  ctx.beginPath();
  ctx.moveTo(105, 176);
  ctx.lineTo(105, 228);
  ctx.moveTo(151, 176);
  ctx.lineTo(151, 228);
  ctx.stroke();

  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(96, 236, 64, 5);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Procedural pro matte Lycra bib-shorts texture with Swiss red/white silicone leg-gripper cuff. */
function createBibThighTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#131824';
  ctx.fillRect(0, 0, 128, 256);
  // Subtle aero panel seam lines
  ctx.fillStyle = 'rgba(255,255,255,0.05)';
  ctx.fillRect(30, 0, 2, 256);
  ctx.fillRect(96, 0, 2, 256);
  // Pro silicone leg-gripper band near the knee (top of Lathe UV = knee end)
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(0, 12, 128, 18);
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 30, 128, 6);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Procedural pro aero road helmet texture with dark intake cooling vents & Swiss red racing stripe. */
function createAeroHelmetTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 256, 128);
  // Lower charcoal EPS foam rim
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, 96, 256, 32);
  // Sleek Swiss red racing stripes along shell
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(0, 56, 256, 16);
  // Dark aerodynamic cooling vent slots
  ctx.fillStyle = '#0f172a';
  for (let x = 22; x < 240; x += 42) {
    ctx.fillRect(x, 22, 20, 24);
    ctx.fillRect(x + 8, 76, 18, 14);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Procedural high-cuff pro aero cycling sock texture with twin Swiss racing stripes. */
function createAeroSockTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 64, 128);
  ctx.fillStyle = '#dc2626';
  ctx.fillRect(0, 14, 64, 10);
  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 28, 64, 6);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Sculpted anatomical ergonomic road racing saddle with central cutout & twin titanium rails. */
function createRacingSaddleGroup(
  carbonMat: THREE.Material,
  metalMat: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();
  const sShape = new THREE.Shape();
  sShape.moveTo(0, -0.145); // narrow front nose
  sShape.quadraticCurveTo(0.022, -0.05, 0.068, 0.045); // flared rear wing
  sShape.quadraticCurveTo(0.072, 0.12, 0.032, 0.135);
  sShape.lineTo(0, 0.125);
  sShape.lineTo(-0.032, 0.135);
  sShape.quadraticCurveTo(-0.072, 0.12, -0.068, 0.045);
  sShape.quadraticCurveTo(-0.022, -0.05, 0, -0.145);

  const saddleGeom = new THREE.ExtrudeGeometry(sShape, {
    depth: 0.018,
    bevelEnabled: true,
    bevelThickness: 0.008,
    bevelSize: 0.006,
    bevelSegments: 2,
  });
  saddleGeom.rotateX(Math.PI / 2);
  const top = new THREE.Mesh(saddleGeom, carbonMat);
  top.castShadow = true;
  g.add(top);

  for (const rx of [-0.022, 0.022]) {
    const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.0035, 0.0035, 0.15, 6), metalMat);
    rail.rotation.x = Math.PI / 2;
    rail.position.set(rx, -0.022, 0.01);
    g.add(rail);
  }
  return g;
}

function createCyclingShoeGroup(
  upperMat: THREE.Material,
  soleMat: THREE.Material,
  accentMat: THREE.Material,
): THREE.Group {
  const shoe = new THREE.Group();
  // Origin of shoe group sits right at the clipless cleat (ball of foot)!
  // Carbon sole extending from toe (-0.085m) to heel (+0.145m)
  const sole = new THREE.Mesh(new THREE.BoxGeometry(0.082, 0.016, 0.23), soleMat);
  sole.position.set(0, 0.008, 0.03);
  sole.castShadow = true;
  shoe.add(sole);

  // Sleek curved shoe upper
  const upper = new THREE.Mesh(new THREE.CapsuleGeometry(0.038, 0.135, 6, 10), upperMat);
  upper.rotation.x = Math.PI / 2;
  upper.scale.set(1.02, 1.0, 0.72);
  upper.position.set(0, 0.034, 0.026);
  upper.castShadow = true;
  shoe.add(upper);

  // Heel cup & BOA dial accents
  const heel = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.036, 0.062, 10), upperMat);
  heel.position.set(0, 0.044, 0.105);
  shoe.add(heel);

  const boa = new THREE.Mesh(new THREE.CylinderGeometry(0.010, 0.010, 0.012, 8), accentMat);
  boa.rotation.z = Math.PI / 2;
  boa.position.set(0.038, 0.048, 0.045);
  shoe.add(boa);

  return shoe;
}

/**
 * Manages the 3 camera modes (First-Person Cockpit, 3rd-Person Chase, Scenic Alpine Drone)
 * plus a biomechanically articulated pro carbon road bike & cyclist:
 * - Analytical 2-bone Leg IK with anatomical ankle lever & power-phase ankling
 * - Exact 3D 2-bone Arm IK locked to steered brake hoods or aero drops
 * - Smoothly blended Seated / Standing ("danseuse") / Aero Drops / Coasting (outside-foot-down)
 * - Counter-rocking bike frame, articulated steering fork/bars, breathing ribcage,
 *   vestibular horizon-stabilized head & corner look-ahead!
 */
export class CameraRig {
  public readonly camera: THREE.PerspectiveCamera;
  public readonly riderGroup = new THREE.Group();

  private mode: CameraMode = 'cockpit';
  private showCockpit = false;
  private riderHeightCm = 178;
  private riderWeightKg = 75;
  private riderFtpW = 260;
  private riderAnthro: RiderAnthropometry = computeRiderAnthropometry(178, 75);
  private activeSurface: SurfaceType = 'asphalt';
  private droneAngle = 0;
  private readonly smoothCamPos = new THREE.Vector3();
  private readonly smoothLookAt = new THREE.Vector3();
  private initialized = false;
  private elapsedSec = 0;

  // Toggleable 1st-person carbon handlebar cockpit + live out-front GPS computer
  private readonly cockpitGroup = new THREE.Group();
  private readonly cockpitBasePos = new THREE.Vector3(0, -0.215, -0.52);
  private headUnitCanvas: HTMLCanvasElement | null = null;
  private headUnitCtx: CanvasRenderingContext2D | null = null;
  private headUnitTex: THREE.CanvasTexture | null = null;
  private lastHeadUnitDrawMs = -1000;

  // Continuous biomechanical animation state
  private readonly postureState = createInitialPostureBlend();

  // Articulated bike rig & steering fork assembly
  private readonly bikeRig = new THREE.Group();
  private readonly steerPivot = new THREE.Group();
  private readonly frontWheel: THREE.Group;
  private readonly rearWheel: THREE.Group;
  private readonly crankGroup = new THREE.Group();
  private readonly leftPedal: THREE.Mesh;
  private readonly rightPedal: THREE.Mesh;
  private readonly taillightMat: THREE.MeshStandardMaterial;
  private readonly frameMat: THREE.MeshStandardMaterial;
  private readonly jerseyMat: THREE.MeshStandardMaterial;
  private readonly jerseySleeveMat: THREE.MeshStandardMaterial;
  private readonly skinMat: THREE.MeshStandardMaterial;
  private readonly hairMat: THREE.MeshStandardMaterial;
  private readonly helmetMat: THREE.MeshStandardMaterial;
  private lastJerseyKey = '';

  // Steered handlebar grip anchor helpers (so hands stay 100% locked onto turning bars!)
  private readonly leftHoodAnchor = new THREE.Object3D();
  private readonly rightHoodAnchor = new THREE.Object3D();
  private readonly leftDropAnchor = new THREE.Object3D();
  private readonly rightDropAnchor = new THREE.Object3D();

  // Articulated cyclist spine hierarchy: pelvisGroup -> spineGroup -> ribcageGroup -> headGroup
  private readonly pelvisGroup = new THREE.Group();
  private readonly spineGroup = new THREE.Group();
  private readonly ribcageGroup = new THREE.Group();
  private readonly headGroup = new THREE.Group();

  private readonly leftHipAnchor = new THREE.Object3D();
  private readonly rightHipAnchor = new THREE.Object3D();
  private readonly leftShoulderAnchor = new THREE.Object3D();
  private readonly rightShoulderAnchor = new THREE.Object3D();

  // Articulated sculpted legs + joints + clipless shoes
  private readonly leftThigh: THREE.Mesh;
  private readonly leftKneeJoint: THREE.Mesh;
  private readonly leftShin: THREE.Mesh;
  private readonly leftSock: THREE.Mesh;
  private readonly leftAnkleJoint: THREE.Mesh;
  private readonly leftShoe: THREE.Group;

  private readonly rightThigh: THREE.Mesh;
  private readonly rightKneeJoint: THREE.Mesh;
  private readonly rightShin: THREE.Mesh;
  private readonly rightSock: THREE.Mesh;
  private readonly rightAnkleJoint: THREE.Mesh;
  private readonly rightShoe: THREE.Group;

  // Articulated sculpted arms + joints + gloved hands
  private readonly leftUpperArm: THREE.Mesh;
  private readonly leftElbowJoint: THREE.Mesh;
  private readonly leftForearm: THREE.Mesh;
  private readonly leftGlove: THREE.Mesh;

  private readonly rightUpperArm: THREE.Mesh;
  private readonly rightElbowJoint: THREE.Mesh;
  private readonly rightForearm: THREE.Mesh;
  private readonly rightGlove: THREE.Mesh;

  // Zero-alloc per-frame scratch vectors & matrices
  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpHip = new THREE.Vector3();
  private readonly tmpKnee = new THREE.Vector3();
  private readonly tmpAnkle = new THREE.Vector3();
  private readonly tmpSockMid = new THREE.Vector3();
  private readonly tmpShoulder = new THREE.Vector3();
  private readonly tmpElbow = new THREE.Vector3();
  private readonly tmpHandHood = new THREE.Vector3();
  private readonly tmpHandDrop = new THREE.Vector3();
  private readonly tmpHand = new THREE.Vector3();
  private readonly desiredPosScratch = new THREE.Vector3();
  private readonly desiredLookScratch = new THREE.Vector3();
  private readonly invBikeMatrix = new THREE.Matrix4();

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(62, aspect, 0.18, 78_000);
    this.riderGroup.name = 'CyclistAvatar';
    this.riderGroup.add(this.bikeRig);

    const frameMat = new THREE.MeshStandardMaterial({
      color: 0xd61f2c, // Swiss racing red aero carbon frame
      roughness: 0.22,
      metalness: 0.44,
    });
    this.frameMat = frameMat;
    const carbonMat = new THREE.MeshStandardMaterial({
      color: 0x181b22,
      roughness: 0.34,
      metalness: 0.30,
    });
    const tapeMat = new THREE.MeshStandardMaterial({ color: 0x111317, roughness: 0.88 });
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.88 });
    const tanWallMat = new THREE.MeshStandardMaterial({ color: 0xc29563, roughness: 0.82 });
    const metalMat = new THREE.MeshStandardMaterial({ color: 0xc2cad6, roughness: 0.24, metalness: 0.88 });
    const jerseyTex = createSwissJerseyTexture();
    const bibTex = createBibThighTexture();
    const helmetTex = createAeroHelmetTexture();
    const sockTex = createAeroSockTexture();

    const bibMat = new THREE.MeshStandardMaterial({ color: 0x131824, roughness: 0.82 });
    const bibThighMat = new THREE.MeshStandardMaterial({
      color: bibTex ? 0xffffff : 0x131824,
      map: bibTex,
      roughness: 0.82,
    });
    const jerseyMat = new THREE.MeshStandardMaterial({
      color: jerseyTex ? 0xffffff : 0xd61f2c,
      map: jerseyTex,
      roughness: 0.68,
    });
    const jerseySleeveMat = new THREE.MeshStandardMaterial({ color: 0xc8162d, roughness: 0.68 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xdca583, roughness: 0.70 });
    const hairMat = new THREE.MeshStandardMaterial({ color: 0x2b2018, roughness: 0.86 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.30 });
    const sockMat = new THREE.MeshStandardMaterial({
      color: sockTex ? 0xffffff : 0xf8fafc,
      map: sockTex,
      roughness: 0.72,
    });
    const helmetMat = new THREE.MeshStandardMaterial({
      color: helmetTex ? 0xffffff : 0xf8fafc,
      map: helmetTex,
      roughness: 0.22,
      metalness: 0.12,
    });
    this.jerseyMat = jerseyMat;
    this.jerseySleeveMat = jerseySleeveMat;
    this.skinMat = skinMat;
    this.hairMat = hairMat;
    this.helmetMat = helmetMat;
    const gloveMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.82 });
    const visorMat = new THREE.MeshStandardMaterial({
      color: 0x172554,
      emissive: new THREE.Color(0x0c1a3a),
      emissiveIntensity: 0.25,
      roughness: 0.06,
      metalness: 0.92,
      side: THREE.DoubleSide,
    });
    this.taillightMat = new THREE.MeshStandardMaterial({
      color: 0xff2233,
      emissive: new THREE.Color(0xff1122),
      emissiveIntensity: 1.8,
      roughness: 0.25,
    });

    // 1. Rear Aero Wheel (with 12-speed climbing cassette & pro tan-wall Vittoria tire)
    this.rearWheel = createAeroWheelGroup(tireMat, tanWallMat, carbonMat, metalMat, true);
    this.rearWheel.position.set(0, 0.34, 0.51);
    this.bikeRig.add(this.rearWheel);

    // 2. Main Carbon Diamond Road Frame
    const bb: [number, number, number] = [0, 0.30, 0.06];
    const seatCluster: [number, number, number] = [0, 0.77, 0.21];
    const headTop: [number, number, number] = [0, 0.82, -0.37];
    const headBot: [number, number, number] = [0, 0.67, -0.40];
    const rearAxleL: [number, number, number] = [-0.055, 0.34, 0.51];
    const rearAxleR: [number, number, number] = [0.055, 0.34, 0.51];

    this.bikeRig.add(
      makeTube(seatCluster, headTop, 0.019, 0.017, frameMat), // Top tube
      makeTube(bb, headBot, 0.026, 0.023, frameMat), // Aero down tube
      makeTube(bb, seatCluster, 0.020, 0.020, frameMat), // Seat tube
      makeTube(headBot, headTop, 0.022, 0.022, frameMat), // Head tube
      makeTube(bb, rearAxleL, 0.011, 0.014, frameMat), // Left chainstay
      makeTube(bb, rearAxleR, 0.011, 0.014, frameMat), // Right chainstay
      makeTube([0, 0.73, 0.20], rearAxleL, 0.008, 0.009, frameMat), // Left seatstay
      makeTube([0, 0.73, 0.20], rearAxleR, 0.008, 0.009, frameMat), // Right seatstay
      makeTube(seatCluster, [0, 0.92, 0.25], 0.015, 0.015, carbonMat), // Carbon seatpost
    );

    // Blinking red LED safety taillight on seatpost
    const taillight = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.048, 0.016), this.taillightMat);
    taillight.position.set(0, 0.85, 0.245);
    taillight.rotation.x = -0.25;
    this.bikeRig.add(taillight);

    // Sculpted ergonomic racing saddle + twin titanium rails + chainline
    const saddle = createRacingSaddleGroup(carbonMat, metalMat);
    saddle.position.set(0, 0.945, 0.255);
    this.bikeRig.add(saddle);

    // Upper & lower metallic drive chain connecting chainring to rear cassette
    this.bikeRig.add(
      makeTube([0.044, 0.40, 0.06], [0.036, 0.39, 0.51], 0.004, 0.004, metalMat, 5),
      makeTube([0.044, 0.20, 0.06], [0.036, 0.28, 0.51], 0.004, 0.004, metalMat, 5),
    );

    // Dual bidons (Swiss water bottles) on downtube & seat tube
    const bottle1 = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.21, 10), whiteMat);
    bottle1.position.set(0, 0.50, -0.10);
    bottle1.rotation.x = 0.88;
    const bottle2 = new THREE.Mesh(new THREE.CylinderGeometry(0.034, 0.034, 0.19, 10), whiteMat);
    bottle2.position.set(0, 0.52, 0.09);
    bottle2.rotation.x = -0.32;
    this.bikeRig.add(bottle1, bottle2);

    // 3. Articulated Front Steering Assembly (steers fork + wheel + drop bars + brake hoods together!)
    // Pivot sits at head-tube midpoint `[0, 0.745, -0.385]`, tilted at 73 deg head-tube angle (`-0.297 rad`)
    this.steerPivot.position.set(0, 0.745, -0.385);
    this.steerPivot.rotation.order = 'XYZ';
    this.steerPivot.rotation.x = -0.20;
    this.bikeRig.add(this.steerPivot);

    // Child sub-group un-tilts local coordinates so we can place fork/wheel/bars cleanly relative to pivot
    const steerBody = new THREE.Group();
    steerBody.rotation.x = 0.20;
    this.steerPivot.add(steerBody);

    const pOffY = -0.745;
    const pOffZ = 0.385;

    this.frontWheel = createAeroWheelGroup(tireMat, tanWallMat, carbonMat, metalMat, false);
    this.frontWheel.position.set(0, 0.34 + pOffY, -0.51 + pOffZ);
    steerBody.add(this.frontWheel);

    steerBody.add(
      makeTube([0, 0.67 + pOffY, -0.40 + pOffZ], [-0.048, 0.34 + pOffY, -0.51 + pOffZ], 0.011, 0.015, frameMat),
      makeTube([0, 0.67 + pOffY, -0.40 + pOffZ], [0.048, 0.34 + pOffY, -0.51 + pOffZ], 0.011, 0.015, frameMat),
      makeTube([0, 0.82 + pOffY, -0.37 + pOffZ], [0, 0.88 + pOffY, -0.47 + pOffZ], 0.015, 0.015, carbonMat),
    );

    const barTop = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.42, 8), tapeMat);
    barTop.position.set(0, 0.88 + pOffY, -0.48 + pOffZ);
    barTop.rotation.z = Math.PI / 2;
    steerBody.add(barTop);

    for (const side of [-1, 1] as const) {
      const hood = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.078, 0.095), tapeMat);
      hood.position.set(side * 0.21, 0.90 + pOffY, -0.53 + pOffZ);
      hood.rotation.x = 0.25;
      steerBody.add(hood);

      // Brake/shift lever blade
      const lever = makeTube(
        [side * 0.21, 0.88 + pOffY, -0.57 + pOffZ],
        [side * 0.21, 0.77 + pOffY, -0.56 + pOffZ],
        0.005,
        0.007,
        carbonMat,
        6,
      );
      steerBody.add(lever);

      // Curved aero drop bar hook
      steerBody.add(
        makeTube(
          [side * 0.21, 0.88 + pOffY, -0.48 + pOffZ],
          [side * 0.21, 0.82 + pOffY, -0.55 + pOffZ],
          0.013,
          0.013,
          tapeMat,
        ),
        makeTube(
          [side * 0.21, 0.82 + pOffY, -0.55 + pOffZ],
          [side * 0.21, 0.76 + pOffY, -0.48 + pOffZ],
          0.013,
          0.013,
          tapeMat,
        ),
      );
    }

    // Out-front GPS bike computer
    const computer = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.014, 0.084), carbonMat);
    computer.position.set(0, 0.90 + pOffY, -0.56 + pOffZ);
    steerBody.add(computer);

    // Exact handlebar grip anchors attached to `steerBody` (move automatically with steering!)
    this.leftHoodAnchor.position.set(-0.21, 0.925 + pOffY, -0.525 + pOffZ);
    this.rightHoodAnchor.position.set(0.21, 0.925 + pOffY, -0.525 + pOffZ);
    this.leftDropAnchor.position.set(-0.205, 0.775 + pOffY, -0.50 + pOffZ);
    this.rightDropAnchor.position.set(0.205, 0.775 + pOffY, -0.50 + pOffZ);
    steerBody.add(this.leftHoodAnchor, this.rightHoodAnchor, this.leftDropAnchor, this.rightDropAnchor);

    // 4. Rotating Chainring, 172.5mm Cranks & Horizontal Clipless Pedals
    this.crankGroup.position.set(0, 0.30, 0.06);
    const chainring = new THREE.Mesh(new THREE.CylinderGeometry(0.108, 0.108, 0.008, 24), carbonMat);
    chainring.rotation.z = Math.PI / 2;
    chainring.position.x = 0.048;
    this.crankGroup.add(chainring);

    const crankArmL = makeTube([-0.078, 0, 0], [-0.078, 0, -0.172], 0.011, 0.015, carbonMat);
    const crankArmR = makeTube([0.078, 0, 0], [0.078, 0, 0.172], 0.011, 0.015, carbonMat);
    this.crankGroup.add(crankArmL, crankArmR);
    this.bikeRig.add(this.crankGroup);

    const pedalGeom = new THREE.BoxGeometry(0.065, 0.018, 0.085);
    this.leftPedal = new THREE.Mesh(pedalGeom, carbonMat);
    this.rightPedal = new THREE.Mesh(pedalGeom, carbonMat);
    this.bikeRig.add(this.leftPedal, this.rightPedal);

    // 5. Multi-Segment Articulated Cyclist Spine Hierarchy
    this.pelvisGroup.position.set(0, 0.955, 0.25);
    this.pelvisGroup.rotation.order = 'YXZ';
    this.bikeRig.add(this.pelvisGroup);

    // Sculpted lean road-cyclist bib shorts pelvis (smoothly flows into thighs, no bulbous overhang)
    const pelvis = new THREE.Mesh(new THREE.SphereGeometry(0.112, 14, 12), bibMat);
    pelvis.scale.set(1.12, 0.84, 1.08);
    pelvis.castShadow = true;
    this.pelvisGroup.add(pelvis);

    // Hip socket anchors (move naturally with pelvic rock & standing lift!)
    this.leftHipAnchor.position.set(-0.092, -0.022, -0.01);
    this.rightHipAnchor.position.set(0.092, -0.022, -0.01);
    this.pelvisGroup.add(this.leftHipAnchor, this.rightHipAnchor);

    // Lower lumbar spine pivot mounted atop pelvis
    this.spineGroup.position.set(0, 0.055, -0.03);
    this.spineGroup.rotation.order = 'YXZ';
    this.pelvisGroup.add(this.spineGroup);

    // Smooth continuous lumbar-to-mid-back leaning FORWARD (-Z, negative X rotation in right-handed Three.js!)
    const abdomen = new THREE.Mesh(new THREE.CapsuleGeometry(0.102, 0.22, 8, 14), jerseyMat);
    abdomen.position.set(0, 0.095, -0.095);
    abdomen.rotation.x = -0.96;
    abdomen.scale.set(1.06, 1.0, 0.72);
    abdomen.castShadow = true;
    this.spineGroup.add(abdomen);

    // Sleek athletic ribcage / upper back sweeping smoothly forward to the shoulders & neck
    this.ribcageGroup.position.set(0, 0.195, -0.215);
    this.spineGroup.add(this.ribcageGroup);

    const chest = new THREE.Mesh(new THREE.CapsuleGeometry(0.112, 0.25, 10, 16), jerseyMat);
    chest.rotation.x = -1.04;
    chest.scale.set(1.20, 1.0, 0.66);
    chest.castShadow = true;
    this.ribcageGroup.add(chest);

    // Smooth shoulder yoke bridge + sculpted deltoid caps blending into sleeves
    const shoulderYoke = new THREE.Mesh(new THREE.CapsuleGeometry(0.048, 0.24, 8, 12), jerseySleeveMat);
    shoulderYoke.rotation.z = Math.PI / 2;
    shoulderYoke.position.set(0, 0.058, -0.105);
    shoulderYoke.scale.set(1.0, 1.0, 0.90);
    shoulderYoke.castShadow = true;
    this.ribcageGroup.add(shoulderYoke);

    // Contoured sculpted jersey pocket pack along lower back (replaces flat box!)
    for (const px of [-0.056, 0, 0.056]) {
      const pocket = new THREE.Mesh(new THREE.CapsuleGeometry(0.024, 0.042, 4, 8), jerseySleeveMat);
      pocket.position.set(px, -0.055, 0.088);
      pocket.rotation.x = -1.02;
      pocket.scale.set(1.05, 1.0, 0.45);
      this.ribcageGroup.add(pocket);
    }

    // 3D Arm IK shoulder anchors nestled cleanly inside the shoulder yoke ends (no protruding balls!)
    this.leftShoulderAnchor.position.set(-0.158, 0.052, -0.105);
    this.rightShoulderAnchor.position.set(0.158, 0.052, -0.105);
    this.ribcageGroup.add(this.leftShoulderAnchor, this.rightShoulderAnchor);

    // Collar + Neck + Sleek Tucked Aero Head Group (tilted forward along -Z)
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.066, 0.036, 10), whiteMat);
    collar.position.set(0, 0.112, -0.145);
    collar.rotation.x = -0.82;
    this.ribcageGroup.add(collar);

    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.050, 0.095, 10), skinMat);
    neck.position.set(0, 0.148, -0.182);
    neck.rotation.x = -0.62;
    this.ribcageGroup.add(neck);

    this.headGroup.position.set(0, 0.205, -0.232);
    this.headGroup.rotation.order = 'YXZ';
    this.ribcageGroup.add(this.headGroup);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.088, 16, 14), skinMat);
    head.scale.set(0.90, 1.04, 1.02);
    head.castShadow = true;
    this.headGroup.add(head);

    // Natural cropped hair nape + sculpted ears (makes Chase view from behind look genuinely human!)
    const hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.091, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.62), hairMat);
    hairCap.position.set(0, 0.005, 0.012);
    hairCap.scale.set(0.91, 1.02, 1.02);
    this.headGroup.add(hairCap);
    for (const side of [-1, 1] as const) {
      const ear = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 6), skinMat);
      ear.position.set(side * 0.081, -0.004, 0.006);
      ear.scale.set(0.45, 1.25, 0.78);
      this.headGroup.add(ear);
    }

    // Vented aerodynamic Swiss racing helmet with rear retention dial & cooling vents
    const helmetShell = new THREE.Mesh(new THREE.SphereGeometry(0.106, 20, 14), helmetMat);
    helmetShell.position.set(0, 0.036, 0.012);
    helmetShell.scale.set(0.96, 0.78, 1.34);
    helmetShell.castShadow = true;
    this.headGroup.add(helmetShell);

    const helmetDial = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.014, 10), carbonMat);
    helmetDial.rotation.x = Math.PI / 2;
    helmetDial.position.set(0, -0.006, 0.098);
    this.headGroup.add(helmetDial);

    // Curved wrap-around iridescent pro cycling shield sunglasses (replaces flat box!)
    const visorShield = new THREE.Mesh(
      new THREE.CylinderGeometry(0.095, 0.095, 0.040, 18, 1, true, Math.PI * 0.65, Math.PI * 0.70),
      visorMat,
    );
    visorShield.position.set(0, -0.004, -0.004);
    this.headGroup.add(visorShield);

    // 6. Sculpted Anatomical Legs (Thigh -> Knee -> Calf -> Sock -> Ankle -> Clipless Shoe)
    // Lathe profile: y = -0.5 is distal (knee/ankle), y = +0.5 is proximal (hip/knee) -> oriented from a to b!
    const thighGeom = createSculptedLimbGeometry([
      [0.052, -0.5], // knee end (a) -> wait: orientSegmentBetween maps +Y to (b - a), so -0.5 is a (hip) and +0.5 is b (knee)!
      [0.072, -0.35], // upper quad bulge near hip
      [0.076, -0.12], // mid-quad peak
      [0.064, 0.22], // lower quad taper
      [0.048, 0.5], // knee joint
    ]);
    const shinGeom = createSculptedLimbGeometry([
      [0.048, -0.5], // below knee (a)
      [0.058, -0.24], // muscular gastrocnemius calf bulge
      [0.046, 0.05], // mid-shin taper
      [0.034, 0.35], // slender Achilles / lower shin
      [0.032, 0.5], // ankle joint (b)
    ]);
    const sockGeom = new THREE.CylinderGeometry(0.034, 0.042, 1.0, 10);
    const upperArmGeom = createSculptedLimbGeometry([
      [0.044, -0.5], // shoulder
      [0.042, -0.1], // bicep/tricep
      [0.036, 0.5], // elbow
    ], 10);
    const forearmGeom = createSculptedLimbGeometry([
      [0.039, -0.5], // elbow
      [0.036, -0.15], // brachioradialis
      [0.026, 0.5], // wrist
    ], 10);

    const kneeGeom = new THREE.SphereGeometry(0.049, 10, 8);
    const ankleGeom = new THREE.SphereGeometry(0.033, 8, 8);
    const elbowGeom = new THREE.SphereGeometry(0.039, 10, 8);
    const gloveGeom = new THREE.SphereGeometry(0.036, 10, 8);

    this.leftThigh = new THREE.Mesh(thighGeom, bibThighMat);
    this.rightThigh = new THREE.Mesh(thighGeom, bibThighMat);
    this.leftKneeJoint = new THREE.Mesh(kneeGeom, skinMat);
    this.rightKneeJoint = new THREE.Mesh(kneeGeom, skinMat);
    this.leftShin = new THREE.Mesh(shinGeom, skinMat);
    this.rightShin = new THREE.Mesh(shinGeom, skinMat);
    this.leftSock = new THREE.Mesh(sockGeom, sockMat);
    this.rightSock = new THREE.Mesh(sockGeom, sockMat);
    this.leftAnkleJoint = new THREE.Mesh(ankleGeom, whiteMat);
    this.rightAnkleJoint = new THREE.Mesh(ankleGeom, whiteMat);
    this.leftShoe = createCyclingShoeGroup(whiteMat, carbonMat, jerseySleeveMat);
    this.rightShoe = createCyclingShoeGroup(whiteMat, carbonMat, jerseySleeveMat);

    this.leftUpperArm = new THREE.Mesh(upperArmGeom, jerseySleeveMat);
    this.rightUpperArm = new THREE.Mesh(upperArmGeom, jerseySleeveMat);
    this.leftElbowJoint = new THREE.Mesh(elbowGeom, skinMat);
    this.rightElbowJoint = new THREE.Mesh(elbowGeom, skinMat);
    this.leftForearm = new THREE.Mesh(forearmGeom, skinMat);
    this.rightForearm = new THREE.Mesh(forearmGeom, skinMat);
    this.leftGlove = new THREE.Mesh(gloveGeom, gloveMat);
    this.rightGlove = new THREE.Mesh(gloveGeom, gloveMat);

    for (const part of [
      this.leftThigh,
      this.rightThigh,
      this.leftKneeJoint,
      this.rightKneeJoint,
      this.leftShin,
      this.rightShin,
      this.leftSock,
      this.rightSock,
      this.leftAnkleJoint,
      this.rightAnkleJoint,
      this.leftShoe,
      this.rightShoe,
      this.leftUpperArm,
      this.rightUpperArm,
      this.leftElbowJoint,
      this.rightElbowJoint,
      this.leftForearm,
      this.rightForearm,
      this.leftGlove,
      this.rightGlove,
    ]) {
      part.castShadow = true;
      this.bikeRig.add(part);
    }

    // 7. Toggleable 1st-Person Carbon Handlebar Cockpit + Live Out-Front Stem GPS Computer
    this.buildFirstPersonCockpit(carbonMat, tapeMat, metalMat, frameMat);
    this.cockpitGroup.visible = false;
    this.camera.add(this.cockpitGroup);
  }

  private buildFirstPersonCockpit(
    carbonMat: THREE.Material,
    tapeMat: THREE.Material,
    metalMat: THREE.Material,
    accentMat: THREE.Material,
  ): void {
    this.cockpitGroup.name = 'FirstPersonHandlebarCockpit';
    this.cockpitGroup.position.copy(this.cockpitBasePos);

    // Aero flattened carbon handlebar top section
    const topBar = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.44, 14), tapeMat);
    topBar.rotation.z = Math.PI / 2;
    topBar.scale.set(1.0, 1.0, 1.32);
    this.cockpitGroup.add(topBar);

    // Carbon center clamp + forward stem
    const stemClamp = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.034, 0.044), carbonMat);
    stemClamp.position.set(0, -0.002, 0.012);
    this.cockpitGroup.add(stemClamp);

    const stemBody = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.028, 0.11), carbonMat);
    stemBody.position.set(0, -0.018, 0.07);
    stemBody.rotation.x = 0.22;
    this.cockpitGroup.add(stemBody);

    // Subtle Swiss red stem spacer ring
    const spacer = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.019, 0.008, 12), accentMat);
    spacer.position.set(0, -0.036, 0.115);
    this.cockpitGroup.add(spacer);

    // Out-front computer mount arm
    const mountArm = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.008, 0.095), metalMat);
    mountArm.position.set(0, 0.014, -0.045);
    this.cockpitGroup.add(mountArm);

    // Ergonomic twin STI brake hoods + carbon shift levers
    for (const side of [-1, 1] as const) {
      const shoulderBend = makeTube(
        [side * 0.20, 0, 0],
        [side * 0.225, 0.016, -0.075],
        0.015,
        0.015,
        tapeMat,
        10,
      );
      this.cockpitGroup.add(shoulderBend);

      const hoodBody = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.068, 0.092), tapeMat);
      hoodBody.position.set(side * 0.225, 0.042, -0.095);
      hoodBody.rotation.x = 0.24;
      hoodBody.rotation.z = -side * 0.08;
      this.cockpitGroup.add(hoodBody);

      const hoodCap = new THREE.Mesh(new THREE.SphereGeometry(0.021, 10, 8), tapeMat);
      hoodCap.position.set(side * 0.227, 0.076, -0.105);
      hoodCap.scale.set(0.95, 1.1, 1.35);
      this.cockpitGroup.add(hoodCap);

      const lever = makeTube(
        [side * 0.225, 0.026, -0.138],
        [side * 0.222, -0.075, -0.125],
        0.005,
        0.008,
        carbonMat,
        6,
      );
      this.cockpitGroup.add(lever);

      // Bar-end drop curve visible below hoods
      const dropCurve = makeTube(
        [side * 0.225, 0.010, -0.072],
        [side * 0.225, -0.082, -0.018],
        0.014,
        0.014,
        tapeMat,
        8,
      );
      this.cockpitGroup.add(dropCurve);
    }

    // Out-front GPS Head Unit housing + live CanvasTexture display
    const headUnitGroup = new THREE.Group();
    headUnitGroup.position.set(0, 0.042, -0.092);
    // Positive X rotation tilts the +Y screen normal toward +Z (directly toward the rider's eyes!)
    headUnitGroup.rotation.x = 0.88;
    this.cockpitGroup.add(headUnitGroup);

    const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.102, 0.014, 0.068), carbonMat);
    headUnitGroup.add(bezel);

    let screenMat: THREE.MeshBasicMaterial;
    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 160;
      const ctx = canvas.getContext('2d');
      this.headUnitCanvas = canvas;
      this.headUnitCtx = ctx;
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.generateMipmaps = false;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      this.headUnitTex = tex;
      screenMat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false });
      this.redrawHeadUnit({
        powerW: 240,
        speedKmh: 0,
        gradePct: 0,
        distKm: 0,
        hrBpm: null,
        gearLabel: '50×17',
        surface: 'asphalt',
        ergActive: false,
      });
    } else {
      screenMat = new THREE.MeshBasicMaterial({ color: 0x0f172a });
    }

    const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.092, 0.058), screenMat);
    screen.rotation.x = -Math.PI / 2;
    screen.position.y = 0.0078;
    headUnitGroup.add(screen);
  }

  private redrawHeadUnit(data: CockpitTelemetry): void {
    const ctx = this.headUnitCtx;
    const canvas = this.headUnitCanvas;
    if (!ctx || !canvas || !this.headUnitTex) return;

    const w = canvas.width;
    const h = canvas.height;
    ctx.fillStyle = '#090f1d';
    ctx.fillRect(0, 0, w, h);

    // Top status bar
    ctx.fillStyle = '#131d33';
    ctx.fillRect(0, 0, w, 28);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(8, 7, 14, 14);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 12px Inter, system-ui, sans-serif';
    ctx.fillText('+', 11.5, 18);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = 'bold 11px Inter, system-ui, sans-serif';
    ctx.fillText('ALPENRIDE', 28, 18);

    // Gear or ERG badge on top-right
    ctx.fillStyle = data.ergActive ? '#e11d48' : '#1e293b';
    ctx.fillRect(w - 78, 5, 70, 18);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 11px Inter, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(data.ergActive ? 'ERG MODE' : data.gearLabel, w - 43, 18);
    ctx.textAlign = 'left';

    // Primary Power & Speed row
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 10px Inter, system-ui, sans-serif';
    ctx.fillText('POWER', 12, 44);
    ctx.fillText('SPEED', 142, 44);

    ctx.fillStyle = '#fb7185';
    ctx.font = 'bold 34px Inter, system-ui, sans-serif';
    ctx.fillText(`${Math.round(data.powerW)}`, 12, 78);
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 13px Inter, system-ui, sans-serif';
    ctx.fillText('W', 86, 78);

    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 32px Inter, system-ui, sans-serif';
    ctx.fillText(data.speedKmh.toFixed(1), 142, 78);
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 11px Inter, system-ui, sans-serif';
    ctx.fillText('km/h', 216, 78);

    // Divider
    ctx.strokeStyle = 'rgba(148,163,184,0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(10, 94);
    ctx.lineTo(w - 10, 94);
    ctx.stroke();

    // Bottom 3 metrics: Grade, Dist, HR
    ctx.fillStyle = '#94a3b8';
    ctx.font = 'bold 10px Inter, system-ui, sans-serif';
    ctx.fillText('GRADE', 12, 112);
    ctx.fillText('DIST', 102, 112);
    ctx.fillText('HR', 192, 112);

    ctx.fillStyle = data.gradePct >= 8 ? '#fb7185' : data.gradePct < -1 ? '#38bdf8' : '#f8fafc';
    ctx.font = 'bold 21px Inter, system-ui, sans-serif';
    const gSign = data.gradePct >= 0 ? '+' : '';
    ctx.fillText(`${gSign}${data.gradePct.toFixed(1)}%`, 12, 140);

    ctx.fillStyle = '#f8fafc';
    ctx.fillText(`${data.distKm.toFixed(1)}k`, 102, 140);

    ctx.fillStyle = data.hrBpm ? '#f43f5e' : '#64748b';
    ctx.fillText(data.hrBpm ? `${Math.round(data.hrBpm)}` : '--', 192, 140);

    this.headUnitTex.needsUpdate = true;
  }

  public setShowCockpit(show: boolean): void {
    this.showCockpit = show;
    this.cockpitGroup.visible = this.mode === 'cockpit' && this.showCockpit;
  }

  public getShowCockpit(): boolean {
    return this.showCockpit;
  }

  public setRiderHeightCm(heightCm: number): void {
    this.setRiderProfile({ heightCm, weightKg: this.riderWeightKg, ftpW: this.riderFtpW });
  }

  public setRiderProfile(profile: {
    heightCm: number;
    weightKg: number;
    ftpW?: number;
    appearance?: {
      jerseyHex: string;
      accentHex: string;
      showSwissCross: boolean;
      skinToneHex: string;
      hairColorHex: string;
      helmetHex: string;
      bikePaintHex: string;
    };
  }): void {
    const clampedH = Math.max(135, Math.min(220, Number.isFinite(profile.heightCm) ? profile.heightCm : 178));
    const clampedW = Math.max(35, Math.min(160, Number.isFinite(profile.weightKg) ? profile.weightKg : 75));
    this.riderHeightCm = clampedH;
    this.riderWeightKg = clampedW;
    if (profile.ftpW && Number.isFinite(profile.ftpW)) {
      this.riderFtpW = Math.max(80, Math.min(550, profile.ftpW));
    }
    this.riderAnthro = computeRiderAnthropometry(clampedH, clampedW);
    const scale = Math.max(0.84, Math.min(1.18, clampedH / 178));
    this.riderGroup.scale.set(scale, scale, scale);
    this.pelvisGroup.scale.set(this.riderAnthro.waistGirth, 1.0, this.riderAnthro.waistGirth);

    // Lightweight WebGPU Swiss Rider Studio parity (matches kit colors, skin, hair, helmet & bike paint!)
    if (profile.appearance) {
      const app = profile.appearance;
      this.frameMat.color.set(app.bikePaintHex);
      this.jerseySleeveMat.color.set(app.jerseyHex);
      this.skinMat.color.set(app.skinToneHex);
      this.hairMat.color.set(app.hairColorHex);
      this.helmetMat.color.set(app.helmetHex);
      const jKey = `${app.jerseyHex}|${app.accentHex}|${app.showSwissCross ? '1' : '0'}`;
      if (jKey !== this.lastJerseyKey) {
        this.lastJerseyKey = jKey;
        const nextTex = createSwissJerseyTexture(app.jerseyHex, app.accentHex, app.showSwissCross);
        if (nextTex) {
          this.jerseyMat.map?.dispose();
          this.jerseyMat.map = nextTex;
          this.jerseyMat.color.set(0xffffff);
          this.jerseyMat.needsUpdate = true;
        } else {
          this.jerseyMat.color.set(app.jerseyHex);
        }
      }
    }
  }

  public getRiderHeightCm(): number {
    return this.riderHeightCm;
  }

  public getRiderWeightKg(): number {
    return this.riderWeightKg;
  }

  public getRiderAnthropometry(): RiderAnthropometry {
    return this.riderAnthro;
  }

  public updateCockpitTelemetry(data: CockpitTelemetry, nowMs: number): void {
    this.activeSurface = data.surface;
    if (!this.showCockpit || this.mode !== 'cockpit') return;
    if (nowMs - this.lastHeadUnitDrawMs >= 240) {
      this.lastHeadUnitDrawMs = nowMs;
      this.redrawHeadUnit(data);
    }
  }

  public setMode(mode: CameraMode): void {
    this.mode = mode;
    this.riderGroup.visible = mode !== 'cockpit';
    this.cockpitGroup.visible = mode === 'cockpit' && this.showCockpit;
  }

  public getMode(): CameraMode {
    return this.mode;
  }

  public resize(width: number, height: number): void {
    this.camera.aspect = Math.max(0.1, width / Math.max(1, height));
    this.camera.updateProjectionMatrix();
  }

  public resetSmoothing(): void {
    this.initialized = false;
  }

  public update(
    dtSec: number,
    riderPos: THREE.Vector3,
    forward: THREE.Vector3,
    right: THREE.Vector3,
    speedMs: number,
    cadenceRpm: number,
    leanAngleRad: number,
    powerW = 220,
    grade = forward.y,
    posture: CyclistPosture = 'hoods',
  ): void {
    this.elapsedSec += dtSec;

    // Orient rider avatar along road tangent (-Z local is forward), positioned in Swiss right lane
    const yaw = Math.atan2(-forward.x, -forward.z);
    const pitch = Math.asin(THREE.MathUtils.clamp(forward.y, -0.5, 0.5));
    this.riderGroup.position.copy(riderPos).addScaledVector(right, 0.65);
    this.riderGroup.rotation.order = 'YXZ';
    this.riderGroup.rotation.set(pitch, yaw, -leanAngleRad);
    this.riderGroup.visible = this.mode !== 'cockpit';

    // Advance continuous biomechanical posture & crank/wheel physics (calibrated to rider height/weight/FTP)
    const pose = advanceCyclistBiomechanics(this.postureState, {
      dtSec,
      speedMs,
      cadenceRpm,
      powerW,
      grade,
      leanAngleRad,
      posture,
      heightCm: this.riderHeightCm,
      weightKg: this.riderWeightKg,
      ftpW: this.riderFtpW,
    });

    // Apply wheel spin, crank spin, bike counter-rocking ("danseuse"), and front-fork steering!
    this.frontWheel.rotation.x = pose.wheelAngle;
    this.rearWheel.rotation.x = pose.wheelAngle;
    this.crankGroup.rotation.x = pose.crankAngle;
    this.bikeRig.rotation.z = pose.bikeRockRad;
    this.steerPivot.rotation.y = pose.steerYawRad;

    // Subtle safety taillight blink pulse (1.6 Hz)
    const blink = Math.sin(this.elapsedSec * 10.0) > -0.35 ? 2.2 : 0.45;
    this.taillightMat.emissiveIntensity = blink;

    // Apply multi-segment articulated spine hierarchy (Pelvis -> Spine -> Breathing Ribcage -> Stabilized Head)
    this.pelvisGroup.position.set(pose.pelvisPos.x, pose.pelvisPos.y, pose.pelvisPos.z);
    this.pelvisGroup.rotation.set(pose.pelvisRot.x, pose.pelvisRot.y, pose.pelvisRot.z);

    this.spineGroup.rotation.set(pose.spineRot.x, pose.spineRot.y, pose.spineRot.z);
    this.ribcageGroup.scale.set(
      pose.breathScale * this.riderAnthro.chestGirth,
      1.0,
      (0.96 + (pose.breathScale - 1.0) * 1.4 + 0.04) * this.riderAnthro.chestGirth,
    );

    this.headGroup.rotation.set(pose.headRot.x, pose.headRot.y, pose.headRot.z);

    // Update matrices of bikeRig & spine hierarchy so hip/shoulder/handlebar anchors give exact 3D positions!
    this.bikeRig.updateMatrixWorld(true);
    this.invBikeMatrix.copy(this.bikeRig.matrixWorld).invert();

    const getAnchorInBikeSpace = (anchor: THREE.Object3D, out: THREE.Vector3): THREE.Vector3 => {
      anchor.getWorldPosition(out);
      return out.applyMatrix4(this.invBikeMatrix);
    };

    // 1. Solve Analytical 2-Bone Leg IK with Realistic Foot/Ankle Lever & Ankling Biomechanics!
    const crankR = 0.172;
    const bbY = 0.30;
    const bbZ = 0.06;
    const thighLen = 0.43;
    const shinLen = 0.415;

    const updateLeg = (
      side: -1 | 1,
      angle: number,
      hipAnchor: THREE.Object3D,
      thighMesh: THREE.Mesh,
      kneeMesh: THREE.Mesh,
      shinMesh: THREE.Mesh,
      sockMesh: THREE.Mesh,
      ankleMesh: THREE.Mesh,
      shoeGroup: THREE.Group,
      pedalMesh: THREE.Mesh,
    ) => {
      getAnchorInBikeSpace(hipAnchor, this.tmpHip);
      const pedalX = side * 0.118;
      const pedalY = bbY + Math.sin(angle) * crankR;
      const pedalZ = bbZ - Math.cos(angle) * crankR;

      // Keep clipless pedal platform level around the rotating crank spindle
      pedalMesh.position.set(pedalX, pedalY, pedalZ);

      // Compute biomechanical ankling pitch & exact ankle joint behind/above cleat
      const anklePitch = computeAnklePitchRad(angle, pose.effortLevel, pose.standWeight, pose.coastWeight);
      const { ankleY, ankleZ } = computeAnkleFromPedal(pedalY, pedalZ, anklePitch);

      const { kneeY, kneeZ } = solveCyclistKneeIK(
        this.tmpHip.y,
        this.tmpHip.z,
        ankleY,
        ankleZ,
        thighLen,
        shinLen,
      );

      // Subtle authentic knee tracking (BMI TDC clearance + outward flare on inside leg during fast cornering!)
      const tdcFactor = Math.max(0, Math.sin(angle));
      const bmiFlare = side * this.riderAnthro.kneeTdcClearanceM * tdcFactor;
      const cornerKneeFlare =
        side * Math.max(0, side * leanAngleRad) * 0.18 * THREE.MathUtils.clamp(speedMs / 12, 0, 1);
      const kneeX = THREE.MathUtils.lerp(this.tmpHip.x, pedalX, 0.55) + bmiFlare + cornerKneeFlare;

      this.tmpKnee.set(kneeX, kneeY, kneeZ);
      this.tmpAnkle.set(pedalX, ankleY, ankleZ);

      orientSegmentBetween(thighMesh, this.tmpHip, this.tmpKnee, this.upAxis, this.tmpDir, this.riderAnthro.thighGirth);
      kneeMesh.position.copy(this.tmpKnee);
      kneeMesh.scale.setScalar(this.riderAnthro.thighGirth);
      orientSegmentBetween(shinMesh, this.tmpKnee, this.tmpAnkle, this.upAxis, this.tmpDir, this.riderAnthro.calfGirth);

      // High-cuff Swiss pro cycling sock covering the lower 28% of shin down to ankle
      this.tmpSockMid.lerpVectors(this.tmpKnee, this.tmpAnkle, 0.72);
      orientSegmentBetween(sockMesh, this.tmpSockMid, this.tmpAnkle, this.upAxis, this.tmpDir, this.riderAnthro.calfGirth);
      ankleMesh.position.copy(this.tmpAnkle);

      // Cleat locked directly to pedal spindle, pitching smoothly with ankling biomechanics!
      shoeGroup.position.set(pedalX, pedalY + 0.012, pedalZ);
      shoeGroup.rotation.set(anklePitch, 0, 0);
    };

    updateLeg(
      -1,
      pose.crankAngle,
      this.leftHipAnchor,
      this.leftThigh,
      this.leftKneeJoint,
      this.leftShin,
      this.leftSock,
      this.leftAnkleJoint,
      this.leftShoe,
      this.leftPedal,
    );
    updateLeg(
      1,
      pose.crankAngle + Math.PI,
      this.rightHipAnchor,
      this.rightThigh,
      this.rightKneeJoint,
      this.rightShin,
      this.rightSock,
      this.rightAnkleJoint,
      this.rightShoe,
      this.rightPedal,
    );

    // 2. Solve Exact 3D 2-Bone Arm IK Locked to Steered Brake Hoods / Aero Drops!
    const upperArmLen = 0.315;
    const forearmLen = 0.295;

    const updateArm = (
      side: -1 | 1,
      shoulderAnchor: THREE.Object3D,
      hoodAnchor: THREE.Object3D,
      dropAnchor: THREE.Object3D,
      upperArmMesh: THREE.Mesh,
      elbowMesh: THREE.Mesh,
      forearmMesh: THREE.Mesh,
      gloveMesh: THREE.Mesh,
    ) => {
      getAnchorInBikeSpace(shoulderAnchor, this.tmpShoulder);
      getAnchorInBikeSpace(hoodAnchor, this.tmpHandHood);
      getAnchorInBikeSpace(dropAnchor, this.tmpHandDrop);
      this.tmpHand.lerpVectors(this.tmpHandHood, this.tmpHandDrop, pose.dropsWeight);

      solveCyclistElbowIK(
        this.tmpShoulder,
        this.tmpHand,
        side,
        upperArmLen,
        forearmLen,
        pose.dropsWeight,
        this.tmpElbow,
      );

      orientSegmentBetween(upperArmMesh, this.tmpShoulder, this.tmpElbow, this.upAxis, this.tmpDir, this.riderAnthro.armGirth);
      elbowMesh.position.copy(this.tmpElbow);
      elbowMesh.scale.setScalar(this.riderAnthro.armGirth);
      orientSegmentBetween(forearmMesh, this.tmpElbow, this.tmpHand, this.upAxis, this.tmpDir, this.riderAnthro.armGirth);
      gloveMesh.position.copy(this.tmpHand);
    };

    updateArm(
      -1,
      this.leftShoulderAnchor,
      this.leftHoodAnchor,
      this.leftDropAnchor,
      this.leftUpperArm,
      this.leftElbowJoint,
      this.leftForearm,
      this.leftGlove,
    );
    updateArm(
      1,
      this.rightShoulderAnchor,
      this.rightHoodAnchor,
      this.rightDropAnchor,
      this.rightUpperArm,
      this.rightElbowJoint,
      this.rightForearm,
      this.rightGlove,
    );

    // 3. Camera Tracking (Cockpit with gentle organic cadence feel, sculpted Chase, or Scenic Drone)
    const targetFov = this.mode === 'cockpit' ? 62 + Math.min(10, speedMs * 0.32) : 56;
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dtSec * 4);
    this.camera.updateProjectionMatrix();

    const desiredPos = this.desiredPosScratch;
    const desiredLook = this.desiredLookScratch;

    if (this.mode === 'cockpit') {
      // Rock-steady cyclist eye level calibrated to rider height (zero pedaling bob, zero lateral sway!)
      const eyeHeightM = THREE.MathUtils.clamp(1.42 + (this.riderHeightCm - 178) * 0.0045, 1.24, 1.60);
      desiredPos
        .copy(riderPos)
        .addScaledVector(right, 0.65);
      desiredPos.y += eyeHeightM;
      desiredLook.copy(desiredPos).addScaledVector(forward, 32);
      desiredLook.y -= 0.35;
    } else if (this.mode === 'chase') {
      // Dynamic pro broadcast chase camera kept cleanly inside narrow Swiss village streets on tight curves
      desiredPos
        .copy(riderPos)
        .addScaledVector(forward, -3.25)
        .addScaledVector(right, 0.58);
      desiredPos.y += 1.78;
      desiredLook
        .copy(riderPos)
        .addScaledVector(forward, 12.0)
        .addScaledVector(right, 0.65);
      desiredLook.y += 1.08;
    } else {
      // Scenic alpine drone circling smoothly above the pass
      this.droneAngle += dtSec * 0.16;
      const orbitR = 16;
      desiredPos.set(
        riderPos.x + Math.cos(this.droneAngle) * orbitR,
        riderPos.y + 8.5,
        riderPos.z + Math.sin(this.droneAngle) * orbitR,
      );
      desiredLook.copy(riderPos).addScaledVector(forward, 5).addScaledVector(right, 0.65);
      desiredLook.y += 1.1;
    }

    if (!this.initialized) {
      this.smoothCamPos.copy(desiredPos);
      this.smoothLookAt.copy(desiredLook);
      this.initialized = true;
    } else {
      const alpha = this.mode === 'cockpit' ? 1 - Math.exp(-dtSec * 14) : 1 - Math.exp(-dtSec * 7.5);
      this.smoothCamPos.lerp(desiredPos, alpha);
      this.smoothLookAt.lerp(desiredLook, alpha);
    }

    this.camera.position.copy(this.smoothCamPos);
    this.camera.lookAt(this.smoothLookAt);

    // Subtle smooth corner banking roll in first-person cockpit (no pedal-stroke roll!)
    if (this.mode === 'cockpit') {
      this.camera.rotateZ(-leanAngleRad * 0.32);
      this.cockpitGroup.visible = this.showCockpit;
      if (this.showCockpit) {
        // Gentle bar steering into turns + subtle road-surface buzz on cobbles/gravel (zero pedaling bob!)
        const buzzAmp =
          this.activeSurface === 'cobblestone'
            ? 0.0022
            : this.activeSurface === 'gravel'
              ? 0.0014
              : 0;
        const speedFactor = Math.min(1, speedMs / 6);
        const buzzY = buzzAmp * speedFactor * Math.sin(this.elapsedSec * 62);
        const buzzX = buzzAmp * 0.5 * speedFactor * Math.cos(this.elapsedSec * 47);
        this.cockpitGroup.position.set(
          this.cockpitBasePos.x + buzzX,
          this.cockpitBasePos.y + buzzY,
          this.cockpitBasePos.z,
        );
        this.cockpitGroup.rotation.set(0, -leanAngleRad * 0.22, -leanAngleRad * 0.14);
      }
    } else {
      this.cockpitGroup.visible = false;
    }
  }

  public dispose(): void {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    const collect = (obj: THREE.Object3D) => {
      obj.traverse((node) => {
        if (node instanceof THREE.Mesh || node instanceof THREE.Line || node instanceof THREE.Points) {
          if (node.geometry) geometries.add(node.geometry);
          const mats = Array.isArray(node.material) ? node.material : [node.material];
          for (const m of mats) {
            if (!m) continue;
            materials.add(m);
            for (const val of Object.values(m)) {
              if (val instanceof THREE.Texture) textures.add(val);
            }
          }
        }
      });
    };
    collect(this.riderGroup);
    collect(this.cockpitGroup);
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    for (const t of textures) t.dispose();
  }
}
