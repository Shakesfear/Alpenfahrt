import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CameraRig, solveCyclistKneeIK } from './CameraRig.js';
import {
  advanceCyclistBiomechanics,
  computeAnkleFromPedal,
  computeAnklePitchRad,
  computeRiderAnthropometry,
  createInitialPostureBlend,
  solveCyclistElbowIK,
} from './cyclistKinematics.js';

describe('Cyclist Kinematics & Biomechanical IK', () => {
  it('preserves exact thigh and shin bone lengths and bends knee forward (-Z) through full crank revolution', () => {
    const hipY = 0.95;
    const hipZ = 0.25;
    const thighLen = 0.43;
    const shinLen = 0.415;
    const bbY = 0.3;
    const bbZ = 0.06;
    const crankR = 0.172;

    for (let deg = 0; deg < 360; deg += 30) {
      const rad = (deg * Math.PI) / 180;
      const pedalY = bbY + Math.sin(rad) * crankR;
      const pedalZ = bbZ - Math.cos(rad) * crankR;
      const anklePitch = computeAnklePitchRad(rad, 0.6, 0, 0);
      const { ankleY, ankleZ } = computeAnkleFromPedal(pedalY, pedalZ, anklePitch);
      const { kneeY, kneeZ } = solveCyclistKneeIK(hipY, hipZ, ankleY, ankleZ, thighLen, shinLen);

      const dThigh = Math.hypot(kneeY - hipY, kneeZ - hipZ);
      const dShin = Math.hypot(ankleY - kneeY, ankleZ - kneeZ);
      expect(dThigh).toBeCloseTo(thighLen, 2);
      expect(dShin).toBeCloseTo(shinLen, 2);
      // Bike faces -Z, so the cyclist's knee must bend strictly forward of the hip-ankle line
      expect(kneeZ).toBeLessThan(Math.max(hipZ, ankleZ));
    }
  });

  it('solves 3D 2-bone arm IK with exact bone lengths and tucks elbows inward in aero drops', () => {
    const shoulderHood = new THREE.Vector3(0.185, 1.24, -0.06);
    const shoulderDrop = new THREE.Vector3(0.185, 1.11, -0.14);
    const handHood = new THREE.Vector3(0.21, 0.925, -0.525);
    const handDrop = new THREE.Vector3(0.205, 0.775, -0.50);
    const uLen = 0.315;
    const fLen = 0.295;

    const elbowHood = solveCyclistElbowIK(shoulderHood, handHood, 1, uLen, fLen, 0, new THREE.Vector3());
    expect(elbowHood.distanceTo(shoulderHood)).toBeCloseTo(uLen, 2);
    expect(elbowHood.distanceTo(handHood)).toBeCloseTo(fLen, 2);
    expect(elbowHood.y).toBeLessThan((shoulderHood.y + handHood.y) * 0.5);

    const elbowDrop = solveCyclistElbowIK(shoulderDrop, handDrop, 1, uLen, fLen, 1, new THREE.Vector3());
    expect(elbowDrop.distanceTo(shoulderDrop)).toBeCloseTo(uLen, 2);
    expect(elbowDrop.distanceTo(handDrop)).toBeCloseTo(fLen, 2);
    // In aero drops, the right elbow tucks further inward (-X) than on brake hoods
    expect(elbowDrop.x).toBeLessThan(elbowHood.x);
  });

  it('smoothly blends seated -> standing climb with counter-rocking bike & stabilized head (no 1-frame snap)', () => {
    const state = createInitialPostureBlend();
    // Single frame on a steep 10% climb must NOT jump immediately to full standWeight = 1
    const first = advanceCyclistBiomechanics(state, {
      dtSec: 1 / 60,
      speedMs: 4.0,
      cadenceRpm: 72,
      powerW: 320,
      grade: 0.10,
      leanAngleRad: 0,
      posture: 'climbing',
    });
    expect(first.standWeight).toBeGreaterThan(0);
    expect(first.standWeight).toBeLessThan(0.15);

    // After ~1.5 seconds of climbing, rider is smoothly out of the saddle with active bike rocking
    let pose = first;
    let maxRock = 0;
    for (let i = 0; i < 90; i++) {
      pose = advanceCyclistBiomechanics(state, {
        dtSec: 1 / 60,
        speedMs: 4.0,
        cadenceRpm: 72,
        powerW: 320,
        grade: 0.10,
        leanAngleRad: 0,
        posture: 'climbing',
      });
      maxRock = Math.max(maxRock, Math.abs(pose.bikeRockRad));
    }
    expect(pose.standWeight).toBeGreaterThan(0.92);
    expect(pose.pelvisPos.y).toBeGreaterThan(1.06);
    expect(maxRock).toBeGreaterThan(0.08);
    // Vestibular head roll counters bike rock rather than reinforcing it
    const combinedBodyRoll = pose.bikeRockRad + pose.pelvisRot.z + pose.spineRot.z;
    expect(Math.sign(pose.headRot.z)).toBe(-Math.sign(combinedBodyRoll));
  });

  it('drops into aero tuck on fast descents and drops outside pedal when coasting through a corner', () => {
    const state = createInitialPostureBlend();
    let pose = advanceCyclistBiomechanics(state, {
      dtSec: 1 / 60,
      speedMs: 16.0,
      cadenceRpm: 0,
      powerW: 0,
      grade: -0.07,
      leanAngleRad: 0.25, // leaning right -> outside (left) foot should drop to bottom (-PI/2)
      posture: 'aero_tuck',
    });
    for (let i = 0; i < 120; i++) {
      pose = advanceCyclistBiomechanics(state, {
        dtSec: 1 / 60,
        speedMs: 16.0,
        cadenceRpm: 0,
        powerW: 0,
        grade: -0.07,
        leanAngleRad: 0.25,
        posture: 'aero_tuck',
      });
    }
    expect(pose.dropsWeight).toBeGreaterThan(0.95);
    expect(pose.coastWeight).toBeGreaterThan(0.95);
    // Left pedal settles near bottom (-PI/2) when leaning right while coasting
    expect(Math.sin(pose.crankAngle)).toBeLessThan(-0.92);
    // Rider turns head into the right corner (-Y yaw for right turn in -Z forward frame)
    expect(pose.headRot.y).toBeLessThan(-0.08);
    // Head pitches UP to look down the road when torso is tucked flat in aero drops
    expect(pose.headRot.x).toBeLessThan(-0.15);
  });

  it('toggles 1st-person handlebar cockpit and scales avatar & eye height with rider size', () => {
    const rig = new CameraRig(16 / 9);
    expect(rig.getShowCockpit()).toBe(false);
    rig.setShowCockpit(true);
    expect(rig.getShowCockpit()).toBe(true);

    rig.setRiderHeightCm(195);
    expect(rig.getRiderHeightCm()).toBe(195);
    expect(rig.riderGroup.scale.y).toBeGreaterThan(1.05);

    rig.setRiderHeightCm(155);
    expect(rig.getRiderHeightCm()).toBe(155);
    expect(rig.riderGroup.scale.y).toBeLessThan(0.92);
  });

  it('scales anthropometric girth, posture clearance, and sway inertia realistically by height and weight', () => {
    const climber = computeRiderAnthropometry(162, 54); // lean 20.6 BMI climber
    const powerful = computeRiderAnthropometry(192, 108); // heavy 29.3 BMI rider

    expect(powerful.thighGirth).toBeGreaterThan(climber.thighGirth * 1.18);
    expect(powerful.waistGirth).toBeGreaterThan(climber.waistGirth * 1.24);
    expect(powerful.chestGirth).toBeGreaterThan(climber.chestGirth * 1.16);
    expect(powerful.uprightOffsetRad).toBeGreaterThan(climber.uprightOffsetRad);
    expect(powerful.kneeTdcClearanceM).toBeGreaterThan(climber.kneeTdcClearanceM);
    // Lighter climbers have snappier standing-climb bike sway than heavy riders
    expect(climber.swayInertiaScale).toBeGreaterThan(powerful.swayInertiaScale);

    const rig = new CameraRig(16 / 9);
    rig.setRiderProfile({ heightCm: 192, weightKg: 108, ftpW: 320 });
    expect(rig.getRiderWeightKg()).toBe(108);
    expect(rig.getRiderAnthropometry().thighGirth).toBeGreaterThan(1.1);
  });
});
