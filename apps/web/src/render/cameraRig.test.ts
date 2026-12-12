import { describe, expect, it } from 'vitest';
import { solveCyclistKneeIK } from './CameraRig.js';

describe('solveCyclistKneeIK (Phase P6)', () => {
  it('preserves exact thigh and shin bone lengths and bends knee forward (-Z) through full crank revolution', () => {
    const hipY = 0.95;
    const hipZ = 0.25;
    const thighLen = 0.45;
    const shinLen = 0.44;
    const bbY = 0.3;
    const bbZ = 0.06;
    const crankR = 0.172;

    for (let deg = 0; deg < 360; deg += 30) {
      const rad = (deg * Math.PI) / 180;
      const pedalY = bbY + Math.sin(rad) * crankR;
      const pedalZ = bbZ - Math.cos(rad) * crankR;
      const { kneeY, kneeZ } = solveCyclistKneeIK(hipY, hipZ, pedalY, pedalZ, thighLen, shinLen);

      const dThigh = Math.hypot(kneeY - hipY, kneeZ - hipZ);
      const dShin = Math.hypot(pedalY - kneeY, pedalZ - kneeZ);
      expect(dThigh).toBeCloseTo(thighLen, 2);
      expect(dShin).toBeCloseTo(shinLen, 2);
      // Bike faces -Z, so the cyclist's knee must bend strictly forward of the hip-pedal line
      expect(kneeZ).toBeLessThan(Math.max(hipZ, pedalZ));
    }
  });
});
