import type { RiderConfig } from '@swiss-cycling/shared';

export interface RiderProfile {
  weightKg: number;
  heightCm: number;
  bikeWeightKg: number;
  ftpW: number;
}

export const RIDER_PROFILE_STORAGE_KEY = 'alpenride_rider_profile_v1';

export const DEFAULT_RIDER_PROFILE: RiderProfile = {
  weightKg: 75,
  heightCm: 178,
  bikeWeightKg: 8.2,
  ftpW: 260,
};

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

export function sanitizeRiderProfile(raw: Partial<RiderProfile> | null | undefined): RiderProfile {
  return {
    weightKg: Math.round(clamp(raw?.weightKg ?? DEFAULT_RIDER_PROFILE.weightKg, 35, 160) * 10) / 10,
    heightCm: Math.round(clamp(raw?.heightCm ?? DEFAULT_RIDER_PROFILE.heightCm, 135, 220)),
    bikeWeightKg:
      Math.round(clamp(raw?.bikeWeightKg ?? DEFAULT_RIDER_PROFILE.bikeWeightKg, 5.5, 22) * 10) / 10,
    ftpW: Math.round(clamp(raw?.ftpW ?? DEFAULT_RIDER_PROFILE.ftpW, 80, 550)),
  };
}

/**
 * Computes Du Bois Body Surface Area (m^2) and derives physically calibrated cycling CdA
 * across postures relative to a reference 75 kg / 178 cm road cyclist (BSA = 1.924 m^2).
 */
export function riderProfileToPhysicsConfig(profile: RiderProfile): Partial<RiderConfig> {
  const safe = sanitizeRiderProfile(profile);
  const bsa = 0.007184 * Math.pow(safe.weightKg, 0.425) * Math.pow(safe.heightCm, 0.725);
  const refBsa = 0.007184 * Math.pow(75, 0.425) * Math.pow(178, 0.725);
  const cdaScale = clamp(Math.pow(bsa / refBsa, 0.88), 0.72, 1.38);

  return {
    riderMassKg: safe.weightKg,
    bikeMassKg: safe.bikeWeightKg,
    cdaHoods: Math.round(0.32 * cdaScale * 1000) / 1000,
    cdaDrops: Math.round(0.275 * cdaScale * 1000) / 1000,
    cdaClimbing: Math.round(0.37 * cdaScale * 1000) / 1000,
    cdaAeroTuck: Math.round(0.23 * cdaScale * 1000) / 1000,
  };
}

export function loadSavedRiderProfile(): RiderProfile {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_RIDER_PROFILE };
  try {
    const raw = localStorage.getItem(RIDER_PROFILE_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_RIDER_PROFILE };
    const parsed = JSON.parse(raw) as Partial<RiderProfile>;
    return sanitizeRiderProfile(parsed);
  } catch {
    return { ...DEFAULT_RIDER_PROFILE };
  }
}

export function persistRiderProfile(profile: RiderProfile): RiderProfile {
  const clean = sanitizeRiderProfile(profile);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(RIDER_PROFILE_STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // Ignore storage quota errors
    }
  }
  return clean;
}
