import * as THREE from 'three';

export type CameraMode = 'cockpit' | 'chase' | 'drone';

/**
 * Pure analytical 2-bone IK solver in the sagittal (Y-Z) plane for cyclist leg kinematics:
 * Given hip `(hy, hz)` and pedal `(py, pz)` positions with `thighLen` and `shinLen`,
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
  const maxReach = thighLen + shinLen - 0.015;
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

/** Places & orients a unit-Y cylinder/capsule limb cleanly between two 3D joints `a` and `b`. */
function orientSegmentBetween(
  mesh: THREE.Object3D,
  a: THREE.Vector3,
  b: THREE.Vector3,
  upAxis: THREE.Vector3,
  dirScratch: THREE.Vector3,
): void {
  mesh.position.copy(a).add(b).multiplyScalar(0.5);
  dirScratch.subVectors(b, a);
  const len = dirScratch.length();
  if (len > 1e-4) {
    dirScratch.divideScalar(len);
    mesh.quaternion.setFromUnitVectors(upAxis, dirScratch);
    mesh.scale.set(1, len, 1);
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

function createAeroWheelGroup(
  tireMat: THREE.Material,
  rimMat: THREE.Material,
  metalMat: THREE.Material,
): THREE.Group {
  const wheel = new THREE.Group();

  // 700x28c road tire (outer radius ~0.34m)
  const tire = new THREE.Mesh(new THREE.TorusGeometry(0.325, 0.019, 10, 28), tireMat);
  tire.rotation.y = Math.PI / 2;
  tire.castShadow = true;
  wheel.add(tire);

  // 48mm deep-section carbon aero rim
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.295, 0.018, 8, 28), rimMat);
  rim.rotation.y = Math.PI / 2;
  wheel.add(rim);

  // Center hub + disc brake rotor
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.09, 10), metalMat);
  hub.rotation.z = Math.PI / 2;
  wheel.add(hub);

  const rotor = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, 0.005, 16), metalMat);
  rotor.rotation.z = Math.PI / 2;
  rotor.position.x = -0.028;
  wheel.add(rotor);

  // 12 radial bladed aero spokes
  const spokeGeom = new THREE.CylinderGeometry(0.0022, 0.0022, 0.56, 4);
  for (let s = 0; s < 6; s++) {
    const spoke = new THREE.Mesh(spokeGeom, metalMat);
    spoke.rotation.x = (s / 6) * Math.PI;
    wheel.add(spoke);
  }

  return wheel;
}

/**
 * Manages the 3 camera modes (First-Person Cockpit, 3rd-Person Chase, Scenic Alpine Drone)
 * plus a detailed Phase P6 articulated carbon road bike & cadence-synced pedaling cyclist.
 */
export class CameraRig {
  public readonly camera: THREE.PerspectiveCamera;
  public readonly riderGroup = new THREE.Group();

  private mode: CameraMode = 'cockpit';
  private droneAngle = 0;
  private readonly smoothCamPos = new THREE.Vector3();
  private readonly smoothLookAt = new THREE.Vector3();
  private initialized = false;

  // Articulated bike & cyclist animation parts
  private readonly bikeRig = new THREE.Group();
  private readonly frontWheel: THREE.Group;
  private readonly rearWheel: THREE.Group;
  private readonly crankGroup = new THREE.Group();
  private readonly upperBodyGroup = new THREE.Group();

  private readonly leftThigh: THREE.Mesh;
  private readonly leftShin: THREE.Mesh;
  private readonly leftShoe: THREE.Mesh;
  private readonly rightThigh: THREE.Mesh;
  private readonly rightShin: THREE.Mesh;
  private readonly rightShoe: THREE.Mesh;

  private readonly leftUpperArm: THREE.Mesh;
  private readonly leftForearm: THREE.Mesh;
  private readonly rightUpperArm: THREE.Mesh;
  private readonly rightForearm: THREE.Mesh;

  private wheelAngle = 0;
  private crankAngle = 0;
  private climbSwayPhase = 0;

  private readonly upAxis = new THREE.Vector3(0, 1, 0);
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpHip = new THREE.Vector3();
  private readonly tmpKnee = new THREE.Vector3();
  private readonly tmpPedal = new THREE.Vector3();
  private readonly tmpShoulder = new THREE.Vector3();
  private readonly tmpElbow = new THREE.Vector3();
  private readonly tmpHand = new THREE.Vector3();

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(62, aspect, 0.18, 78_000);
    this.riderGroup.name = 'CyclistAvatar';
    this.riderGroup.add(this.bikeRig);

    const frameMat = new THREE.MeshStandardMaterial({
      color: 0xd61f2c, // Swiss racing red aero carbon frame
      roughness: 0.24,
      metalness: 0.42,
    });
    const carbonMat = new THREE.MeshStandardMaterial({
      color: 0x1a1d24,
      roughness: 0.36,
      metalness: 0.28,
    });
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x16181c, roughness: 0.88 });
    const metalMat = new THREE.MeshStandardMaterial({ color: 0xb8c0cc, roughness: 0.28, metalness: 0.85 });
    const bibMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.78 });
    const jerseyMat = new THREE.MeshStandardMaterial({ color: 0xe11d48, roughness: 0.68 });
    const skinMat = new THREE.MeshStandardMaterial({ color: 0xdca583, roughness: 0.72 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.32 });
    const visorMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.12, metalness: 0.7 });

    // 1. Deep-Section 700c Aero Wheels
    this.rearWheel = createAeroWheelGroup(tireMat, carbonMat, metalMat);
    this.rearWheel.position.set(0, 0.34, 0.51);
    this.frontWheel = createAeroWheelGroup(tireMat, carbonMat, metalMat);
    this.frontWheel.position.set(0, 0.34, -0.51);
    this.bikeRig.add(this.rearWheel, this.frontWheel);

    // 2. Carbon Diamond Road Frame (BB at [0, 0.30, 0.06], Head tube at [0, 0.82, -0.39])
    const bb: [number, number, number] = [0, 0.30, 0.06];
    const seatCluster: [number, number, number] = [0, 0.77, 0.21];
    const headTop: [number, number, number] = [0, 0.82, -0.37];
    const headBot: [number, number, number] = [0, 0.67, -0.40];
    const rearAxleL: [number, number, number] = [-0.055, 0.34, 0.51];
    const rearAxleR: [number, number, number] = [0.055, 0.34, 0.51];
    const frontAxleL: [number, number, number] = [-0.048, 0.34, -0.51];
    const frontAxleR: [number, number, number] = [0.048, 0.34, -0.51];

    this.bikeRig.add(
      makeTube(seatCluster, headTop, 0.019, 0.017, frameMat), // Top tube
      makeTube(bb, headBot, 0.025, 0.023, frameMat), // Aero down tube
      makeTube(bb, seatCluster, 0.020, 0.020, frameMat), // Seat tube
      makeTube(headBot, headTop, 0.022, 0.022, frameMat), // Head tube
      makeTube(bb, rearAxleL, 0.011, 0.014, frameMat), // Left chainstay
      makeTube(bb, rearAxleR, 0.011, 0.014, frameMat), // Right chainstay
      makeTube([0, 0.73, 0.20], rearAxleL, 0.008, 0.009, frameMat), // Left seatstay
      makeTube([0, 0.73, 0.20], rearAxleR, 0.008, 0.009, frameMat), // Right seatstay
      makeTube(headBot, frontAxleL, 0.011, 0.015, frameMat), // Left fork blade
      makeTube(headBot, frontAxleR, 0.011, 0.015, frameMat), // Right fork blade
      makeTube(seatCluster, [0, 0.92, 0.25], 0.015, 0.015, carbonMat), // Carbon seatpost
      makeTube(headTop, [0, 0.88, -0.47], 0.015, 0.015, carbonMat), // Aero stem
    );

    // Racing saddle
    const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.032, 0.27), carbonMat);
    saddle.position.set(0, 0.94, 0.26);
    this.bikeRig.add(saddle);

    // Water bottle on downtube
    const bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.21, 10), whiteMat);
    bottle.position.set(0, 0.50, -0.10);
    bottle.rotation.x = 0.88;
    this.bikeRig.add(bottle);

    // Drop Handlebars + Brake Hoods + Out-Front GPS Bike Computer
    const barTop = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.42, 8), carbonMat);
    barTop.position.set(0, 0.88, -0.48);
    barTop.rotation.z = Math.PI / 2;
    this.bikeRig.add(barTop);

    for (const side of [-1, 1]) {
      const hood = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.08, 0.09), carbonMat);
      hood.position.set(side * 0.21, 0.90, -0.53);
      hood.rotation.x = 0.25;
      this.bikeRig.add(hood);

      const dropCurve = makeTube(
        [side * 0.21, 0.88, -0.48],
        [side * 0.21, 0.75, -0.51],
        0.012,
        0.012,
        carbonMat,
      );
      this.bikeRig.add(dropCurve);
    }

    const computer = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.014, 0.08), carbonMat);
    computer.position.set(0, 0.90, -0.56);
    this.bikeRig.add(computer);

    // 3. Rotating Chainring & 172.5mm Cranks
    this.crankGroup.position.set(0, 0.30, 0.06);
    const chainring = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.105, 0.008, 20), carbonMat);
    chainring.rotation.z = Math.PI / 2;
    chainring.position.x = 0.048;
    this.crankGroup.add(chainring);

    const crankArmL = makeTube([-0.075, 0, 0], [-0.075, 0, -0.172], 0.012, 0.014, carbonMat);
    const crankArmR = makeTube([0.075, 0, 0], [0.075, 0, 0.172], 0.012, 0.014, carbonMat);
    this.crankGroup.add(crankArmL, crankArmR);
    this.bikeRig.add(this.crankGroup);

    // 4. Articulated Cyclist Upper Body (pivots smoothly for standing climbs / aero descents)
    this.upperBodyGroup.position.set(0, 0.98, 0.25);
    this.bikeRig.add(this.upperBodyGroup);

    const pelvis = new THREE.Mesh(new THREE.SphereGeometry(0.135, 12, 10), bibMat);
    pelvis.scale.set(1.18, 0.85, 1.05);
    pelvis.castShadow = true;
    this.upperBodyGroup.add(pelvis);

    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.14, 0.38, 8, 12), jerseyMat);
    torso.position.set(0, 0.23, -0.20);
    torso.rotation.x = 0.88;
    torso.scale.set(1.08, 1.0, 0.85);
    torso.castShadow = true;
    this.upperBodyGroup.add(torso);

    // Subtle white Swiss cross badge on cyclist's back
    const crossV = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.09, 0.01), whiteMat);
    crossV.position.set(0, 0.34, -0.14);
    crossV.rotation.x = 0.88;
    const crossH = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.028, 0.01), whiteMat);
    crossH.position.set(0, 0.34, -0.14);
    crossH.rotation.x = 0.88;
    this.upperBodyGroup.add(crossV, crossH);

    // Head, vented aero helmet & wraparound cycling sunglasses
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.056, 0.10, 8), skinMat);
    neck.position.set(0, 0.44, -0.40);
    neck.rotation.x = 0.55;
    this.upperBodyGroup.add(neck);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.092, 12, 10), skinMat);
    head.position.set(0, 0.50, -0.45);
    this.upperBodyGroup.add(head);

    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.108, 14, 12), whiteMat);
    helmet.position.set(0, 0.535, -0.45);
    helmet.scale.set(0.96, 0.82, 1.24);
    helmet.castShadow = true;
    this.upperBodyGroup.add(helmet);

    const glasses = new THREE.Mesh(new THREE.BoxGeometry(0.145, 0.042, 0.05), visorMat);
    glasses.position.set(0, 0.495, -0.53);
    this.upperBodyGroup.add(glasses);

    // 5. Articulated Legs (2-Bone IK driven every frame!) & Arms
    const thighGeom = new THREE.CylinderGeometry(0.068, 0.052, 1.0, 10);
    const shinGeom = new THREE.CylinderGeometry(0.048, 0.036, 1.0, 10);
    const shoeGeom = new THREE.BoxGeometry(0.082, 0.058, 0.22);
    const armGeom = new THREE.CylinderGeometry(0.042, 0.034, 1.0, 8);

    this.leftThigh = new THREE.Mesh(thighGeom, bibMat);
    this.rightThigh = new THREE.Mesh(thighGeom, bibMat);
    this.leftShin = new THREE.Mesh(shinGeom, skinMat);
    this.rightShin = new THREE.Mesh(shinGeom, skinMat);
    this.leftShoe = new THREE.Mesh(shoeGeom, whiteMat);
    this.rightShoe = new THREE.Mesh(shoeGeom, whiteMat);

    this.leftUpperArm = new THREE.Mesh(armGeom, jerseyMat);
    this.rightUpperArm = new THREE.Mesh(armGeom, jerseyMat);
    this.leftForearm = new THREE.Mesh(armGeom, skinMat);
    this.rightForearm = new THREE.Mesh(armGeom, skinMat);

    for (const part of [
      this.leftThigh,
      this.rightThigh,
      this.leftShin,
      this.rightShin,
      this.leftShoe,
      this.rightShoe,
      this.leftUpperArm,
      this.rightUpperArm,
      this.leftForearm,
      this.rightForearm,
    ]) {
      part.castShadow = true;
      this.bikeRig.add(part);
    }
  }

  public setMode(mode: CameraMode): void {
    this.mode = mode;
    this.riderGroup.visible = mode !== 'cockpit';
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
  ): void {
    // Orient rider avatar along road tangent (-Z local is forward), positioned in Swiss right lane
    const yaw = Math.atan2(-forward.x, -forward.z);
    const pitch = Math.asin(THREE.MathUtils.clamp(forward.y, -0.5, 0.5));
    this.riderGroup.position.copy(riderPos).addScaledVector(right, 0.65);
    this.riderGroup.rotation.order = 'YXZ';
    this.riderGroup.rotation.set(pitch, yaw, -leanAngleRad);
    this.riderGroup.visible = this.mode !== 'cockpit';

    // Spin wheels & crank synced to exact live speed & Tacx cadence RPM
    this.wheelAngle -= (speedMs / 0.34) * dtSec;
    const radPerSec = (cadenceRpm * Math.PI * 2) / 60;
    this.crankAngle -= radPerSec * dtSec;
    this.frontWheel.rotation.x = this.wheelAngle;
    this.rearWheel.rotation.x = this.wheelAngle;
    this.crankGroup.rotation.x = this.crankAngle;

    // Dynamic climbing posture (stands & rocks bike gently on steep climbs > 8%!) vs aero tuck on fast descents
    const isSteepClimb = forward.y > 0.08 && cadenceRpm > 40 && speedMs < 6.5;
    const isFastDescent = speedMs > 12.5;
    if (isSteepClimb) {
      this.climbSwayPhase = this.crankAngle;
    }
    const standLift = isSteepClimb ? 0.14 : 0;
    const standFwd = isSteepClimb ? -0.10 : 0;
    const bikeRock = isSteepClimb ? Math.sin(this.climbSwayPhase) * 0.085 : 0;
    this.bikeRig.rotation.z = bikeRock;

    const hipBaseY = 0.95 + standLift;
    const hipBaseZ = 0.25 + standFwd;
    this.upperBodyGroup.position.set(0, hipBaseY, hipBaseZ);
    this.upperBodyGroup.rotation.x = isFastDescent ? 0.18 : isSteepClimb ? -0.12 : 0.0;

    // Solve analytical 2-bone IK for BOTH legs synced to exact rotating pedal positions
    const crankR = 0.172;
    const bbY = 0.30;
    const bbZ = 0.06;
    const thighLen = 0.45;
    const shinLen = 0.44;

    const updateLeg = (
      side: -1 | 1,
      angle: number,
      thighMesh: THREE.Mesh,
      shinMesh: THREE.Mesh,
      shoeMesh: THREE.Mesh,
    ) => {
      const lx = side * 0.105;
      const pedalY = bbY + Math.sin(angle) * crankR;
      const pedalZ = bbZ - Math.cos(angle) * crankR;
      const { kneeY, kneeZ } = solveCyclistKneeIK(hipBaseY, hipBaseZ, pedalY, pedalZ, thighLen, shinLen);

      this.tmpHip.set(lx, hipBaseY, hipBaseZ);
      this.tmpKnee.set(lx * 1.04, kneeY, kneeZ);
      this.tmpPedal.set(side * 0.115, pedalY + 0.025, pedalZ);

      orientSegmentBetween(thighMesh, this.tmpHip, this.tmpKnee, this.upAxis, this.tmpDir);
      orientSegmentBetween(shinMesh, this.tmpKnee, this.tmpPedal, this.upAxis, this.tmpDir);

      shoeMesh.position.set(side * 0.115, pedalY + 0.02, pedalZ - 0.03);
      shoeMesh.rotation.x = -0.18 + Math.cos(angle) * 0.14;
    };

    updateLeg(-1, this.crankAngle, this.leftThigh, this.leftShin, this.leftShoe);
    updateLeg(1, this.crankAngle + Math.PI, this.rightThigh, this.rightShin, this.rightShoe);

    // Position articulated arms from shoulders to brake hoods (or drops on fast descents!)
    const shoulderY = hipBaseY + (isFastDescent ? 0.28 : 0.36);
    const shoulderZ = hipBaseZ - (isFastDescent ? 0.34 : 0.30);
    const handY = isFastDescent ? 0.79 : 0.93;
    const handZ = isFastDescent ? -0.50 : -0.52;

    for (const side of [-1, 1] as const) {
      this.tmpShoulder.set(side * 0.18, shoulderY, shoulderZ);
      this.tmpHand.set(side * 0.21, handY, handZ);
      this.tmpElbow.set(
        side * 0.22,
        (shoulderY + handY) * 0.5 - (isFastDescent ? 0.12 : 0.06),
        (shoulderZ + handZ) * 0.5 + 0.05,
      );
      const uArm = side < 0 ? this.leftUpperArm : this.rightUpperArm;
      const fArm = side < 0 ? this.leftForearm : this.rightForearm;
      orientSegmentBetween(uArm, this.tmpShoulder, this.tmpElbow, this.upAxis, this.tmpDir);
      orientSegmentBetween(fArm, this.tmpElbow, this.tmpHand, this.upAxis, this.tmpDir);
    }

    // Slight dynamic FOV boost on fast descents for visceral speed feel
    const targetFov = this.mode === 'cockpit' ? 62 + Math.min(10, speedMs * 0.32) : 58;
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dtSec * 4);
    this.camera.updateProjectionMatrix();

    const desiredPos = new THREE.Vector3();
    const desiredLook = new THREE.Vector3();

    if (this.mode === 'cockpit') {
      // Cyclist eye level (1.42m above road, Swiss right lane)
      desiredPos
        .copy(riderPos)
        .addScaledVector(right, 0.65)
        .add(new THREE.Vector3(0, 1.42, 0));
      desiredLook
        .copy(desiredPos)
        .addScaledVector(forward, 32)
        .add(new THREE.Vector3(0, -0.35, 0));
    } else if (this.mode === 'chase') {
      desiredPos
        .copy(riderPos)
        .addScaledVector(forward, -4.4)
        .addScaledVector(right, 0.85)
        .add(new THREE.Vector3(0, 2.15, 0));
      desiredLook
        .copy(riderPos)
        .addScaledVector(forward, 16)
        .addScaledVector(right, 0.65)
        .add(new THREE.Vector3(0, 1.15, 0));
    } else {
      // Scenic alpine drone circling smoothly above the pass
      this.droneAngle += dtSec * 0.16;
      const orbitR = 24;
      desiredPos.set(
        riderPos.x + Math.cos(this.droneAngle) * orbitR,
        riderPos.y + 14.5,
        riderPos.z + Math.sin(this.droneAngle) * orbitR,
      );
      desiredLook.copy(riderPos).addScaledVector(forward, 12).add(new THREE.Vector3(0, 1.5, 0));
    }

    if (!this.initialized) {
      this.smoothCamPos.copy(desiredPos);
      this.smoothLookAt.copy(desiredLook);
      this.initialized = true;
    } else {
      const alpha = this.mode === 'cockpit' ? 1 - Math.exp(-dtSec * 14) : 1 - Math.exp(-dtSec * 6);
      this.smoothCamPos.lerp(desiredPos, alpha);
      this.smoothLookAt.lerp(desiredLook, alpha);
    }

    this.camera.position.copy(this.smoothCamPos);
    this.camera.lookAt(this.smoothLookAt);

    // Subtle realistic corner banking roll in first-person cockpit
    if (this.mode === 'cockpit') {
      this.camera.rotateZ(-leanAngleRad * 0.42);
    }
  }
}
