import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RIDER_APPEARANCE,
  DEFAULT_RIDER_PROFILE,
  SWISS_KIT_PRESETS,
  riderProfileToPhysicsConfig,
  sanitizeRiderAppearance,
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

  it('sanitizes Swiss Rider Studio appearance fields and preserves backwards compatibility', () => {
    expect(SWISS_KIT_PRESETS.length).toBe(10);

    const legacy = sanitizeRiderProfile({ weightKg: 70 });
    expect(legacy.appearance).toBeUndefined();

    const sanitized = sanitizeRiderAppearance({
      kitPreset: 'graubunden_pine',
      jerseyHex: 'not-a-hex',
      bikeArchetype: 'time_trial',
      hairStyle: 'ponytail',
      weatherKitMode: 'winter',
      helmetHex: '#112233',
    });
    expect(sanitized.kitPreset).toBe('graubunden_pine');
    expect(sanitized.jerseyHex).toBe('#0d6e42');
    expect(sanitized.accentHex).toBe('#f5c518');
    expect(sanitized.bikeArchetype).toBe('time_trial');
    expect(sanitized.hairStyle).toBe('ponytail');
    expect(sanitized.weatherKitMode).toBe('winter');
    expect(sanitized.helmetHex).toBe('#112233');
    expect(sanitized.skinToneHex).toBe(DEFAULT_RIDER_APPEARANCE.skinToneHex);
  });
});
