import * as THREE from 'three';
import type { TelemetryFrame } from '@swiss-cycling/shared';

export type CyclistPosture = TelemetryFrame['posture'];

export interface RiderAnthropometry {
  heightCm: number;
  weightKg: number;
  bmi: number;
  massRatio: number;
  thighGirth: number;
  calfGirth: number;
  waistGirth: number;
  chestGirth: number;
  armGirth: number;
  uprightOffsetRad: number;
  kneeTdcClearanceM: number;
  swayInertiaScale: number;
}

export function computeRiderAnthropometry(heightCm = 178, weightKg = 75): RiderAnthropometry {
  const safeH = THREE.MathUtils.clamp(Number.isFinite(heightCm) ? heightCm : 178, 135, 220);
  const safeW = THREE.MathUtils.clamp(Number.isFinite(weightKg) ? weightKg : 75, 35, 160);
  const hM = safeH * 0.01;
  const bmi = THREE.MathUtils.clamp(safeW / Math.max(1, hM * hM), 15.5, 44.0);
  const massRatio = THREE.MathUtils.clamp(bmi / 22.2, 0.70, 1.90);

  return {
    heightCm: safeH,
    weightKg: safeW,
    bmi,
    massRatio,
    thighGirth: THREE.MathUtils.clamp(Math.pow(massRatio, 0.56), 0.80, 1.50),
    calfGirth: THREE.MathUtils.clamp(Math.pow(massRatio, 0.48), 0.82, 1.40),
    waistGirth: THREE.MathUtils.clamp(Math.pow(massRatio, 0.68), 0.78, 1.62),
    chestGirth: THREE.MathUtils.clamp(Math.pow(massRatio, 0.52), 0.82, 1.46),
    armGirth: THREE.MathUtils.clamp(Math.pow(massRatio, 0.46), 0.80, 1.38),
    uprightOffsetRad: THREE.MathUtils.degToRad(THREE.MathUtils.clamp((bmi - 23.5) * 0.65, 0, 9.0)),
    kneeTdcClearanceM: THREE.MathUtils.clamp((bmi - 24.0) * 0.0022, 0, 0.028),
    swayInertiaScale: THREE.MathUtils.clamp(Math.pow(72.0 / safeW, 0.28), 0.76, 1.18),
  };
}

export interface CyclistKinematicsInput {
  dtSec: number;
  speedMs: number;
  cadenceRpm: number;
  powerW: number;
  grade: number; // rise/run (e.g. 0.08 = 8% climb)
  leanAngleRad: number;
  posture: CyclistPosture;
  weightKg?: number;
  heightCm?: number;
  ftpW?: number;
}

export interface CyclistPostureBlend {
  /** 0 = seated on saddle, 1 = standing out of saddle ("danseuse") */
  standWeight: number;
  /** 0 = hands on brake hoods, 1 = low aero tuck in drop bars */
  dropsWeight: number;
  /** 0 = actively pedaling, 1 = freewheeling/coasting */
  coastWeight: number;
  /** Smoothly filtered effort intensity [0..1] for breathing & shoulder torque */
  effortLevel: number;
  /** Smoothly filtered lean angle for corner look-ahead & steering */
  smoothLeanRad: number;
  /** Continuous breathing phase (radians) */
  breathPhase: number;
  /** Accumulated crank angle (radians, decreasing = forward pedaling) */
  crankAngle: number;
  /** Accumulated wheel rotation angle (radians) */
  wheelAngle: number;
}

export interface CyclistFramePose {
  crankAngle: number;
  wheelAngle: number;
  standWeight: number;
  dropsWeight: number;
  coastWeight: number;
  effortLevel: number;
  /** Bike lateral roll in local Z (rocks opposite to downstroke when standing!) */
  bikeRockRad: number;
  /** Front fork & handlebar steering yaw (radians) */
  steerYawRad: number;
  /** Pelvis center in bike-local coordinates */
  pelvisPos: { x: number; y: number; z: number };
  /** Pelvis pitch (X), yaw (Y), roll (Z) in bike-local coordinates */
  pelvisRot: { x: number; y: number; z: number };
  /** Upper spine forward pitch (X), counter-twist (Y), counter-roll (Z) */
  spineRot: { x: number; y: number; z: number };
  /** Ribcage breathing expansion scale multiplier */
  breathScale: number;
  /** Stabilized head pitch (X), corner look-ahead yaw (Y), vestibular counter-roll (Z) */
  headRot: { x: number; y: number; z: number };
  /** Hand grip target in bike-local coordinates (x is positive for right side) */
  handTarget: { x: number; y: number; z: number };
}

export function createInitialPostureBlend(): CyclistPostureBlend {
  return {
    standWeight: 0,
    dropsWeight: 0,
    coastWeight: 0,
    effortLevel: 0.35,
    smoothLeanRad: 0,
    breathPhase: 0,
    crankAngle: 0,
    wheelAngle: 0,
  };
}

/**
 * Shortest-arc angular difference in [-PI, PI].
 */
function shortestAngleDelta(fromRad: number, toRad: number): number {
  let d = (toRad - fromRad) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/**
 * Computes realistic biomechanical cycling ankling angle (pitch of foot/shoe in radians)
 * through a 360-degree crank revolution:
 * - Slightly heel-up (toe-down) at top dead center (~0..40 deg) to clear the hip smoothly
 * - Heel drops through the high-torque downstroke (70..160 deg) for power transfer
 * - Scales subtly with effort/standing torque.
 *
 * Note: In our bike-local frame (`-Z` forward, `+Y` up):
 * `pedalY = bbY + sin(angle) * r`, `pedalZ = bbZ - cos(angle) * r`.
 * At `angle = 0`, pedal is at 3 o'clock (forward, `-Z`).
 * Decreasing `angle` rotates forward: `0 -> -PI/2 (bottom, 6 o'clock) -> -PI (back, 9 o'clock) -> -3PI/2 (top, 12 o'clock)`.
 */
export function computeAnklePitchRad(
  crankAngle: number,
  effortLevel: number,
  standWeight: number,
  coastWeight: number,
): number {
  // Phase relative to top dead center (TDC is at angle = +PI/2, forward/3-o'clock is 0, bottom is -PI/2)
  const heelDrop = Math.cos(crankAngle + 0.45) * (0.14 + effortLevel * 0.08 + standWeight * 0.06);
  const basePitch = -0.14 - standWeight * 0.08;
  const activePitch = basePitch + heelDrop;
  // Level neutral foot angle when coasting
  return THREE.MathUtils.lerp(activePitch, -0.05, coastWeight);
}

/**
 * Given the pedal spindle position `(pedalY, pedalZ)` and the foot pitch `anklePitchRad`,
 * computes the exact anatomical ankle joint position `(ankleY, ankleZ)` behind & above the cleat
 * (cleat sits under the ball of the foot, ~0.105 m forward of the ankle joint).
 */
export function computeAnkleFromPedal(
  pedalY: number,
  pedalZ: number,
  anklePitchRad: number,
): { ankleY: number; ankleZ: number } {
  const cleatToAnkleDist = 0.105;
  const cleatHeightAboveSpindle = 0.036;
  // Positive anklePitch tilts toe UP / heel DOWN -> ankle sits lower; negative tilts toe DOWN -> ankle sits higher
  const ankleY = pedalY + cleatHeightAboveSpindle - Math.sin(anklePitchRad) * cleatToAnkleDist;
  const ankleZ = pedalZ + Math.cos(anklePitchRad) * cleatToAnkleDist;
  return { ankleY, ankleZ };
}

/**
 * Exact 3D 2-bone Arm IK solver:
 * Places the elbow at exact fixed `upperArmLen` and `forearmLen` between `shoulder` and `hand`,
 * bending naturally downward & slightly outward (tucking tighter in aero drops, flexing on standing climbs).
 */
export function solveCyclistElbowIK(
  shoulder: THREE.Vector3,
  hand: THREE.Vector3,
  side: -1 | 1,
  upperArmLen: number,
  forearmLen: number,
  dropsWeight: number,
  outElbow: THREE.Vector3,
): THREE.Vector3 {
  const dx = hand.x - shoulder.x;
  const dy = hand.y - shoulder.y;
  const dz = hand.z - shoulder.z;
  const rawDist = Math.hypot(dx, dy, dz);
  const maxReach = upperArmLen + forearmLen - 0.012;
  const minReach = Math.abs(upperArmLen - forearmLen) + 0.02;
  const d = Math.max(minReach, Math.min(maxReach, rawDist));

  const invD = rawDist > 1e-5 ? 1 / rawDist : 1;
  const dirX = dx * invD;
  const dirY = dy * invD;
  const dirZ = dz * invD;

  const cosA = THREE.MathUtils.clamp(
    (upperArmLen * upperArmLen + d * d - forearmLen * forearmLen) / (2 * upperArmLen * d),
    -1,
    1,
  );
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

  // Preferred elbow bend pole: mostly downward (-Y), slightly outward (+side*X), slightly back (+Z).
  // In aero drops, elbows tuck inward and drop sharply downward to reduce frontal area!
  const poleX = side * THREE.MathUtils.lerp(0.32, 0.08, dropsWeight);
  const poleY = -0.92;
  const poleZ = 0.24;

  // Gram-Schmidt orthogonalize pole against shoulder->hand axis
  const dotP = poleX * dirX + poleY * dirY + poleZ * dirZ;
  let bendX = poleX - dotP * dirX;
  let bendY = poleY - dotP * dirY;
  let bendZ = poleZ - dotP * dirZ;
  const bendLen = Math.hypot(bendX, bendY, bendZ);
  if (bendLen > 1e-5) {
    bendX /= bendLen;
    bendY /= bendLen;
    bendZ /= bendLen;
  } else {
    bendX = 0;
    bendY = -1;
    bendZ = 0;
  }

  const along = upperArmLen * cosA;
  const perp = upperArmLen * sinA;
  outElbow.set(
    shoulder.x + dirX * along + bendX * perp,
    shoulder.y + dirY * along + bendY * perp,
    shoulder.z + dirZ * along + bendZ * perp,
  );
  return outElbow;
}

/**
 * Advances continuous biomechanical cyclist state and outputs a complete, smoothly blended
 * upper-body, pelvis, spine, head, steering, and bike-rocking pose for the current frame.
 */
export function advanceCyclistBiomechanics(
  state: CyclistPostureBlend,
  input: CyclistKinematicsInput,
): CyclistFramePose {
  const dt = Math.min(0.1, Math.max(0.001, input.dtSec));
  const speedMs = Math.max(0, input.speedMs);
  const cadenceRpm = Math.max(0, input.cadenceRpm);
  const powerW = Math.max(0, input.powerW);

  // 1. Continuous wheel & crank revolution (with realistic freewheel coasting settle!)
  state.wheelAngle -= (speedMs / 0.34) * dt;
  const isCoasting = cadenceRpm < 8 && speedMs > 1.2;
  const targetCoast = isCoasting ? 1 : 0;
  state.coastWeight += (targetCoast - state.coastWeight) * (1 - Math.exp(-dt * 5.5));

  if (!isCoasting && cadenceRpm > 0.5) {
    const radPerSec = (cadenceRpm * Math.PI * 2) / 60;
    state.crankAngle -= radPerSec * dt;
  } else if (isCoasting) {
    // When cornering while coasting, drop the OUTSIDE foot down (6 o'clock) for pedal clearance!
    // Otherwise settle smoothly to level 3-and-9 o'clock coasting stance (crankAngle = 0).
    let targetCoastAngle = 0;
    if (Math.abs(input.leanAngleRad) > 0.08) {
      // Leaning right (leanAngleRad > 0) -> left foot is outside -> drop left pedal to bottom (-PI/2)
      // Leaning left (leanAngleRad < 0) -> right foot is outside -> drop left pedal to top (+PI/2)
      targetCoastAngle = input.leanAngleRad > 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
    }
    const delta = shortestAngleDelta(state.crankAngle, targetCoastAngle);
    state.crankAngle += delta * (1 - Math.exp(-dt * 4.0));
  }

  const anthro = computeRiderAnthropometry(input.heightCm ?? 178, input.weightKg ?? 75);
  const wPerKg = powerW / Math.max(35, anthro.weightKg);

  // 2. Smoothly blend standing climb/sprint ("danseuse") & aero drops postures (ZERO binary snaps!)
  const wantsStand =
    !isCoasting &&
    cadenceRpm > 32 &&
    ((input.grade > 0.068 && speedMs < 7.2) ||
      (wPerKg > 5.0 && cadenceRpm < 88) ||
      (input.posture === 'climbing' && input.grade > 0.06 && speedMs < 6.8));

  const wantsDrops =
    !wantsStand &&
    (input.posture === 'drops' ||
      input.posture === 'aero_tuck' ||
      speedMs > 11.8 ||
      (isCoasting && speedMs > 8.5));

  const standTarget = wantsStand ? 1 : 0;
  const dropsTarget = wantsDrops ? 1 : 0;
  const refFtp = Math.max(120, input.ftpW ?? 260);
  const effortTarget = THREE.MathUtils.clamp((powerW - refFtp * 0.30) / (refFtp * 1.15), 0.05, 1.0);

  const postureAlpha = 1 - Math.exp(-dt * 3.4);
  state.standWeight += (standTarget - state.standWeight) * postureAlpha;
  state.dropsWeight += (dropsTarget - state.dropsWeight) * postureAlpha;
  state.effortLevel += (effortTarget - state.effortLevel) * (1 - Math.exp(-dt * 2.5));
  state.smoothLeanRad += (input.leanAngleRad - state.smoothLeanRad) * (1 - Math.exp(-dt * 7.5));

  // Realistic respiratory rate: ~18 breaths/min easy -> ~52 breaths/min threshold/climb
  const breathHz = 0.30 + state.effortLevel * 0.56;
  state.breathPhase += dt * breathHz * Math.PI * 2;
  const breathWave = Math.sin(state.breathPhase);

  // 3. Crank-synced biomechanics:
  // When left pedal pushes down (angle near -0.35 -> cos > 0), bike rocks RIGHT (+Z roll) under rider!
  const pedalPushWave = Math.cos(state.crankAngle + 0.35); // +1 on left downstroke, -1 on right downstroke
  const doubleFreqBob = Math.sin(state.crankAngle * 2.0 - 0.5); // peaks twice per revolution
  const activeFactor = (1 - state.coastWeight) * THREE.MathUtils.clamp(cadenceRpm / 45, 0, 1);

  // Bike counter-rocking ("danseuse" when standing, tiny micro-rock at high seated power) scaled by rider mass inertia
  const standRockAmp = 0.115 * anthro.swayInertiaScale * state.standWeight;
  const seatedRockAmp = 0.014 * anthro.swayInertiaScale * state.effortLevel * (1 - state.standWeight);
  const bikeRockRad = pedalPushWave * (standRockAmp + seatedRockAmp) * activeFactor;

  // Subtle counter-steering / front fork turn into corners + micro-balance when climbing slowly
  const climbBarWiggle =
    Math.sin(state.crankAngle + 0.35) * 0.045 * state.standWeight * activeFactor;
  const cornerSteer = THREE.MathUtils.clamp(state.smoothLeanRad * 0.24, -0.18, 0.18);
  const steerYawRad = cornerSteer + climbBarWiggle;

  // 4. Pelvis position & subtle natural hip rock (stabilized laterally while bike rocks underneath!)
  const pelvisY =
    0.955 +
    state.standWeight * 0.155 -
    state.dropsWeight * 0.025 +
    doubleFreqBob * (0.006 + state.standWeight * 0.024) * activeFactor;
  const pelvisZ = 0.25 - state.standWeight * 0.135 - state.dropsWeight * 0.035;
  // Counter-shift pelvis slightly so hips stay over center of gravity while bike tilts beneath
  const pelvisX = -bikeRockRad * 0.55 + pedalPushWave * 0.014 * state.standWeight * activeFactor;

  const pelvisRotX = -state.standWeight * 0.10 + state.dropsWeight * 0.14;
  const pelvisRotY = -pedalPushWave * (0.035 + state.standWeight * 0.04) * activeFactor;
  const pelvisRotZ = -bikeRockRad * 0.72 + pedalPushWave * 0.032 * (1 - state.standWeight) * activeFactor;

  // 5. Articulated Spine & Shoulders (torquing opposite the downstroke, flattening in drops, breathing, BMI hip clearance!)
  const spinePitch =
    -anthro.uprightOffsetRad * (1 - state.dropsWeight * 0.45) +
    state.dropsWeight * 0.24 -
    state.standWeight * 0.16 +
    breathWave * (0.008 + state.effortLevel * 0.014) +
    doubleFreqBob * 0.018 * state.standWeight * activeFactor;
  // Subtle shoulder dip/pull toward the handlebar on the downstroke side
  const spineTwistY = pedalPushWave * (0.03 + state.effortLevel * 0.035 + state.standWeight * 0.04) * activeFactor;
  const spineCounterRollZ = -bikeRockRad * 0.35 - pedalPushWave * 0.025 * state.effortLevel * activeFactor;

  const breathScale = 1.0 + breathWave * (0.012 + state.effortLevel * 0.028);

  // 6. Vestibular Head Stabilization + Corner Look-Ahead!
  // Real cyclists keep eyes level with the horizon and look ahead into corners even in aero drops.
  const headPitch =
    -state.dropsWeight * 0.28 + // Look UP when torso drops low into aero tuck!
    state.standWeight * 0.14 + // Look forward over stem when standing
    doubleFreqBob * 0.012 * state.effortLevel * activeFactor;
  const headYaw = THREE.MathUtils.clamp(-state.smoothLeanRad * 0.58, -0.35, 0.35);
  const headCounterRoll = -(bikeRockRad + pelvisRotZ + spineCounterRollZ) * 0.72;

  // 7. Smoothly interpolated hand grip targets (Brake Hoods -> Curved Aero Drops!)
  const handTarget = {
    x: THREE.MathUtils.lerp(0.21, 0.205, state.dropsWeight),
    y: THREE.MathUtils.lerp(0.925, 0.775, state.dropsWeight),
    z: THREE.MathUtils.lerp(-0.525, -0.495, state.dropsWeight),
  };

  return {
    crankAngle: state.crankAngle,
    wheelAngle: state.wheelAngle,
    standWeight: state.standWeight,
    dropsWeight: state.dropsWeight,
    coastWeight: state.coastWeight,
    effortLevel: state.effortLevel,
    bikeRockRad,
    steerYawRad,
    pelvisPos: { x: pelvisX, y: pelvisY, z: pelvisZ },
    pelvisRot: { x: pelvisRotX, y: pelvisRotY, z: pelvisRotZ },
    spineRot: { x: spinePitch, y: spineTwistY, z: spineCounterRollZ },
    breathScale,
    headRot: { x: headPitch, y: headYaw, z: headCounterRoll },
    handTarget,
  };
}
