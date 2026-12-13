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
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  frontWheel: THREE.Mesh;
  rearWheel: THREE.Mesh;
  taillightMat: THREE.MeshStandardMaterial;
  distanceM: number;
  speedMs: number;
  direction: 1 | -1; // +1 same direction (right lane), -1 oncoming (left lane)
  laneOffsetM: number;
  crankPhase: number;
}

interface AlpineVehicleAgent {
  group: THREE.Group;
  wheels: THREE.Mesh[];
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

function createCyclistRig(
  jerseyHex: number,
  isGhost: boolean,
  disposables: Array<{ dispose: () => void }>,
): {
  group: THREE.Group;
  leftLeg: THREE.Mesh;
  rightLeg: THREE.Mesh;
  frontWheel: THREE.Mesh;
  rearWheel: THREE.Mesh;
  taillightMat: THREE.MeshStandardMaterial;
} {
  const group = new THREE.Group();

  const frameMat = new THREE.MeshStandardMaterial({
    color: isGhost ? 0x22d3ee : 0x1e293b,
    emissive: new THREE.Color(isGhost ? 0x06b6d4 : 0x000000),
    emissiveIntensity: isGhost ? 0.65 : 0,
    roughness: 0.35,
    metalness: 0.45,
    transparent: isGhost,
    opacity: isGhost ? 0.68 : 1.0,
  });
  const jerseyMat = new THREE.MeshStandardMaterial({
    color: jerseyHex,
    emissive: new THREE.Color(isGhost ? 0x22d3ee : 0x000000),
    emissiveIntensity: isGhost ? 0.55 : 0,
    roughness: 0.62,
    transparent: isGhost,
    opacity: isGhost ? 0.72 : 1.0,
  });
  const bibMat = new THREE.MeshStandardMaterial({
    color: isGhost ? 0x0e7490 : 0x111827,
    roughness: 0.78,
    transparent: isGhost,
    opacity: isGhost ? 0.68 : 1.0,
  });
  const helmetMat = new THREE.MeshStandardMaterial({
    color: isGhost ? 0xa5f3fc : 0xf8fafc,
    roughness: 0.3,
    transparent: isGhost,
    opacity: isGhost ? 0.78 : 1.0,
  });
  const tireMat = new THREE.MeshStandardMaterial({
    color: isGhost ? 0x155e75 : 0x18181b,
    roughness: 0.85,
    transparent: isGhost,
    opacity: isGhost ? 0.65 : 1.0,
  });
  const taillightMat = new THREE.MeshStandardMaterial({
    color: isGhost ? 0x22d3ee : 0xff2233,
    emissive: new THREE.Color(isGhost ? 0x22d3ee : 0xff1122),
    emissiveIntensity: 1.4,
    roughness: 0.25,
  });

  const wheelGeom = new THREE.TorusGeometry(0.32, 0.025, 6, 18);
  const frameGeom = new THREE.BoxGeometry(0.05, 0.48, 0.96);
  const barGeom = new THREE.BoxGeometry(0.42, 0.04, 0.04);
  const torsoGeom = new THREE.CapsuleGeometry(0.13, 0.36, 5, 8);
  const headGeom = new THREE.SphereGeometry(0.105, 10, 8);
  const legGeom = new THREE.CapsuleGeometry(0.055, 0.46, 4, 6);
  const armGeom = new THREE.CapsuleGeometry(0.036, 0.44, 4, 6);
  const lightGeom = new THREE.BoxGeometry(0.028, 0.055, 0.02);

  disposables.push(
    frameMat,
    jerseyMat,
    bibMat,
    helmetMat,
    tireMat,
    taillightMat,
    wheelGeom,
    frameGeom,
    barGeom,
    torsoGeom,
    headGeom,
    legGeom,
    armGeom,
    lightGeom,
  );

  const frontWheel = new THREE.Mesh(wheelGeom, tireMat);
  frontWheel.rotation.y = Math.PI / 2;
  frontWheel.position.set(0, 0.34, -0.52);
  frontWheel.castShadow = !isGhost;

  const rearWheel = new THREE.Mesh(wheelGeom, tireMat);
  rearWheel.rotation.y = Math.PI / 2;
  rearWheel.position.set(0, 0.34, 0.52);
  rearWheel.castShadow = !isGhost;

  const frame = new THREE.Mesh(frameGeom, frameMat);
  frame.position.set(0, 0.58, 0);
  frame.castShadow = !isGhost;

  const bars = new THREE.Mesh(barGeom, frameMat);
  bars.position.set(0, 0.90, -0.46);

  const taillight = new THREE.Mesh(lightGeom, taillightMat);
  taillight.position.set(0, 0.86, 0.34);

  const torso = new THREE.Mesh(torsoGeom, jerseyMat);
  torso.position.set(0, 1.18, -0.02);
  torso.rotation.x = -0.82;
  torso.castShadow = !isGhost;

  const head = new THREE.Mesh(headGeom, helmetMat);
  head.position.set(0, 1.44, -0.26);
  head.scale.set(0.95, 0.92, 1.25);
  head.castShadow = !isGhost;

  const leftLeg = new THREE.Mesh(legGeom, bibMat);
  leftLeg.position.set(-0.11, 0.66, 0.12);
  leftLeg.castShadow = !isGhost;

  const rightLeg = new THREE.Mesh(legGeom, bibMat);
  rightLeg.position.set(0.11, 0.66, 0.12);
  rightLeg.castShadow = !isGhost;

  for (const side of [-1, 1] as const) {
    const arm = new THREE.Mesh(armGeom, jerseyMat);
    arm.position.set(side * 0.17, 1.09, -0.32);
    arm.rotation.x = 0.62;
    group.add(arm);
  }

  group.add(frontWheel, rearWheel, frame, bars, taillight, torso, head, leftLeg, rightLeg);
  return { group, leftLeg, rightLeg, frontWheel, rearWheel, taillightMat };
}

function createSwissVehicleRig(
  isBus: boolean,
  bodyHex: number,
  disposables: Array<{ dispose: () => void }>,
): {
  group: THREE.Group;
  wheels: THREE.Mesh[];
  headlightMat: THREE.MeshStandardMaterial;
  taillightMat: THREE.MeshStandardMaterial;
} {
  const group = new THREE.Group();
  const bodyMat = new THREE.MeshStandardMaterial({
    color: bodyHex,
    roughness: isBus ? 0.32 : 0.24,
    metalness: isBus ? 0.22 : 0.58,
  });
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0x0f172a,
    roughness: 0.08,
    metalness: 0.72,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: isBus ? 0xdc2626 : 0x1e293b, // Iconic red PostAuto stripe!
    roughness: 0.42,
  });
  const wheelMat = new THREE.MeshStandardMaterial({ color: 0x18181b, roughness: 0.88 });
  const headlightMat = new THREE.MeshStandardMaterial({
    color: 0xfffbeb,
    emissive: new THREE.Color(0xfff3c4),
    emissiveIntensity: 0.8,
    roughness: 0.15,
  });
  const taillightMat = new THREE.MeshStandardMaterial({
    color: 0xdc2626,
    emissive: new THREE.Color(0xff1e2d),
    emissiveIntensity: 0.8,
    roughness: 0.2,
  });

  disposables.push(bodyMat, glassMat, accentMat, wheelMat, headlightMat, taillightMat);

  const wheels: THREE.Mesh[] = [];
  if (isBus) {
    // Iconic Swiss Yellow PostAuto Mountain Coach (8.8 m long, 2.35 m wide, 3.0 m tall)
    const lowerGeom = new THREE.BoxGeometry(2.35, 1.35, 8.8);
    const upperGeom = new THREE.BoxGeometry(2.32, 1.15, 8.65);
    const roofGeom = new THREE.BoxGeometry(2.26, 0.24, 8.5);
    const stripeGeom = new THREE.BoxGeometry(2.38, 0.22, 8.82);
    const wheelGeom = new THREE.CylinderGeometry(0.48, 0.48, 0.28, 14);
    const lightGeom = new THREE.BoxGeometry(0.32, 0.18, 0.08);
    disposables.push(lowerGeom, upperGeom, roofGeom, stripeGeom, wheelGeom, lightGeom);

    const lower = new THREE.Mesh(lowerGeom, bodyMat);
    lower.position.set(0, 1.15, 0);
    lower.castShadow = true;
    const stripe = new THREE.Mesh(stripeGeom, accentMat);
    stripe.position.set(0, 0.72, 0);
    const upper = new THREE.Mesh(upperGeom, glassMat);
    upper.position.set(0, 2.25, 0);
    upper.castShadow = true;
    const roof = new THREE.Mesh(roofGeom, bodyMat);
    roof.position.set(0, 2.94, 0);
    group.add(lower, stripe, upper, roof);

    for (const wx of [-1.14, 1.14]) {
      for (const wz of [-2.75, 2.65]) {
        const w = new THREE.Mesh(wheelGeom, wheelMat);
        w.rotation.z = Math.PI / 2;
        w.position.set(wx, 0.48, wz);
        group.add(w);
        wheels.push(w);
      }
    }
    for (const lx of [-0.82, 0.82]) {
      const hl = new THREE.Mesh(lightGeom, headlightMat);
      hl.position.set(lx, 0.86, -4.41);
      const tl = new THREE.Mesh(lightGeom, taillightMat);
      tl.position.set(lx, 0.92, 4.41);
      group.add(hl, tl);
    }
  } else {
    // Sleek Modern Swiss Alpine Touring Car / Wagon (4.4 m long, 1.82 m wide)
    const chassisGeom = new THREE.BoxGeometry(1.82, 0.68, 4.35);
    const cabinGeom = new THREE.BoxGeometry(1.62, 0.58, 2.25);
    const wheelGeom = new THREE.CylinderGeometry(0.34, 0.34, 0.22, 12);
    const lightGeom = new THREE.BoxGeometry(0.28, 0.12, 0.06);
    disposables.push(chassisGeom, cabinGeom, wheelGeom, lightGeom);

    const chassis = new THREE.Mesh(chassisGeom, bodyMat);
    chassis.position.set(0, 0.66, 0);
    chassis.castShadow = true;
    const cabin = new THREE.Mesh(cabinGeom, glassMat);
    cabin.position.set(0, 1.24, 0.22);
    cabin.castShadow = true;
    group.add(chassis, cabin);

    for (const wx of [-0.88, 0.88]) {
      for (const wz of [-1.32, 1.32]) {
        const w = new THREE.Mesh(wheelGeom, wheelMat);
        w.rotation.z = Math.PI / 2;
        w.position.set(wx, 0.34, wz);
        group.add(w);
        wheels.push(w);
      }
    }
    for (const lx of [-0.64, 0.64]) {
      const hl = new THREE.Mesh(lightGeom, headlightMat);
      hl.position.set(lx, 0.72, -2.18);
      const tl = new THREE.Mesh(lightGeom, taillightMat);
      tl.position.set(lx, 0.76, 2.18);
      group.add(hl, tl);
    }
  }

  return { group, wheels, headlightMat, taillightMat };
}

/**
 * Brings the Swiss Alpine pass to life:
 * - Articulated AI climbing & descending cyclists in Swiss/pro kits
 * - Optional translucent cyan-emerald Ghost Pacer driven by a saved ride
 * - Occasional Swiss opposite-lane traffic including the iconic yellow PostAuto bus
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

  private route: RoutePackage | null = null;
  private readonly stationScratch = {} as RouteStation;
  private readonly aheadScratch = {} as RouteStation;
  private readonly localPosScratch = { x: 0, y: 0, z: 0 };
  private readonly localAheadScratch = { x: 0, y: 0, z: 0 };
  private readonly fwdScratch = new THREE.Vector3();
  private readonly rightScratch = new THREE.Vector3();

  constructor() {
    this.group.name = 'SwissLivingWorldGroup';
  }

  public buildForRoute(route: RoutePackage): void {
    this.clear();
    this.route = route;
    if (route.totalDistanceM < 250) return;

    // 1. Spawn 5 AI Cyclists (3 climbing ahead, 2 descending in oncoming lane)
    const kits = [0x0284c7, 0x16a34a, 0xeab308, 0xf97316, 0xe2e8f0];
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

    // 3. Spawn Iconic Swiss Yellow PostAuto Bus + 2 Opposite-Lane Swiss Mountain Cars
    const vehicleSpecs: Array<{ isBus: boolean; color: number; startM: number; speedMs: number }> = [
      { isBus: true, color: 0xfacc15, startM: 520, speedMs: 8.8 }, // Yellow PostAuto!
      { isBus: false, color: 0xcbd5e1, startM: 1120, speedMs: 12.2 }, // Silver touring wagon
      { isBus: false, color: 0x1e3a5f, startM: 1780, speedMs: 11.4 }, // Deep navy coupe
    ];
    for (const spec of vehicleSpecs) {
      const vRig = createSwissVehicleRig(spec.isBus, spec.color, this.disposables);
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

  public setGhostSamples(samples: GhostRideSample[]): void {
    this.ghostSamples = samples;
    if (this.ghostRig) {
      this.ghostRig.group.visible = samples.length >= 2;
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

    // Route right vector (relative to forward direction of route!)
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

    // 1. Update AI Cyclists
    for (const c of this.cyclists) {
      c.distanceM += c.speedMs * c.direction * stepDt;
      // Seamlessly recycle cyclists that drift >1.4km away from player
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
      // Hide cyclists too far away (>850m) for zero wasted draw time
      const near = Math.abs(c.distanceM - riderDistanceM) < 850;
      c.group.visible = near;
      if (!near) continue;

      const pedalRate = c.direction === 1 ? 8.2 : 3.5;
      c.crankPhase += pedalRate * stepDt;
      const wheelSpin = (c.speedMs / 0.34) * stepDt;
      c.frontWheel.rotation.x -= wheelSpin;
      c.rearWheel.rotation.x -= wheelSpin;
      c.leftLeg.position.y = 0.64 + Math.sin(c.crankPhase) * 0.11;
      c.leftLeg.rotation.x = Math.cos(c.crankPhase) * 0.42;
      c.rightLeg.position.y = 0.64 - Math.sin(c.crankPhase) * 0.11;
      c.rightLeg.rotation.x = -Math.cos(c.crankPhase) * 0.42;
      c.taillightMat.emissiveIntensity = 0.9 + nightBoost * 2.8;
    }

    // 2. Update Ghost Pacer (if saved ride samples exist)
    if (this.ghostRig && this.ghostSamples.length >= 2) {
      const gDist = interpolateGhostDistance(this.ghostSamples, exerciseElapsedSec);
      this.ghostDistanceM = gDist;
      if (gDist !== null && Math.abs(gDist - riderDistanceM) < 1200) {
        this.ghostRig.group.visible = true;
        this.placeObjectOnRoute(this.ghostRig.group, gDist, 1, 0.25, origin);
        this.ghostRig.leftLeg.position.y = 0.64 + Math.sin(elapsedSec * 9.0) * 0.11;
        this.ghostRig.rightLeg.position.y = 0.64 - Math.sin(elapsedSec * 9.0) * 0.11;
        this.ghostRig.taillightMat.emissiveIntensity = 1.4 + Math.sin(elapsedSec * 6) * 0.5;
      } else {
        this.ghostRig.group.visible = false;
      }
    } else {
      this.ghostDistanceM = null;
    }

    // 3. Update Swiss PostAuto Bus & Opposite-Lane Alpine Cars
    for (const v of this.vehicles) {
      v.distanceM += v.speedMs * v.direction * stepDt;
      if (riderDistanceM - v.distanceM > 320 || v.distanceM <= 20) {
        v.distanceM = Math.min(totalLen - 30, riderDistanceM + 620 + (v.isBus ? 280 : 120));
      } else if (v.distanceM - riderDistanceM > 1400) {
        v.distanceM = Math.max(25, riderDistanceM + 460);
      }

      const st = sampleRouteAtDistance(this.route, Math.max(1, Math.min(totalLen - 1, v.distanceM)), this.stationScratch);
      const wideEnough = st.roadWidthM >= (v.isBus ? 5.2 : 4.2);
      const visibleRange = Math.abs(v.distanceM - riderDistanceM) < 750 && wideEnough && st.surface !== 'gravel';
      v.group.visible = visibleRange;
      if (!visibleRange) continue;

      const laneOff = -Math.max(1.55, st.roadWidthM * 0.27);
      this.placeObjectOnRoute(v.group, v.distanceM, v.direction, laneOff, origin);
      const spin = (v.speedMs / (v.isBus ? 0.48 : 0.34)) * stepDt;
      for (const w of v.wheels) w.rotation.x -= spin;
      v.headlightMat.emissiveIntensity = 0.55 + nightBoost * 4.2;
      v.taillightMat.emissiveIntensity = 0.55 + nightBoost * 3.4;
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

      // Periodic 2-flap burst then smooth thermal glide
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
