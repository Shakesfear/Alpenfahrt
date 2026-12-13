import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RIDER_PROFILE,
  riderProfileToPhysicsConfig,
  sanitizeRiderProfile,
} from './riderProfile.js';

describe('RiderProfile anthropometric physics calibration', () => {
  it('sanitizes out-of-range weight, height, bike mass, and FTP values', () => {
    const clamped = sanitizeRiderProfile({
      weightKg: 5,
      heightCm: 320,
      bikeWeightKg: 1.2,
      ftpW: 999,
    });
    expect(clamped.weightKg).toBe(35);
    expect(clamped.heightCm).toBe(220);
    expect(clamped.bikeWeightKg).toBe(5.5);
    expect(clamped.ftpW).toBe(550);
  });

  it('scales aerodynamic CdA monotonically with rider size and mass', () => {
    const light = riderProfileToPhysicsConfig({ ...DEFAULT_RIDER_PROFILE, weightKg: 58, heightCm: 165 });
    const mid = riderProfileToPhysicsConfig(DEFAULT_RIDER_PROFILE);
    const tall = riderProfileToPhysicsConfig({ ...DEFAULT_RIDER_PROFILE, weightKg: 92, heightCm: 194 });

    expect(mid.cdaHoods).toBeCloseTo(0.32, 3);
    expect(light.cdaHoods!).toBeLessThan(mid.cdaHoods!);
    expect(tall.cdaHoods!).toBeGreaterThan(mid.cdaHoods!);
    expect(light.cdaDrops!).toBeLessThan(light.cdaHoods!);
  });
});
