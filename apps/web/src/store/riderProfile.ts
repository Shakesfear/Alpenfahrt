import type { RiderConfig } from '@swiss-cycling/shared';

export type AthleteSex = 'male' | 'female' | 'other';

export interface RiderProfile {
  weightKg: number;
  heightCm: number;
  bikeWeightKg: number;
  ftpW: number;
  age: number;
  sex: AthleteSex;
  restingHrBpm: number;
  /** Optional manual override; when null/undefined, derived via Tanaka formula (208 - 0.7 * age). */
  maxHrBpm: number | null;
  /** Optional manual override; when null/undefined, derived as ~88% of Max HR. */
  lthrBpm: number | null;
}

export interface PowerZoneDef {
  zone: number;
  name: string;
  shortName: string;
  minPct: number;
  maxPct: number;
  minW: number;
  maxW: number | null;
  color: string;
}

export interface HrZoneDef {
  zone: number;
  name: string;
  minBpm: number;
  maxBpm: number | null;
  color: string;
}

export const RIDER_PROFILE_STORAGE_KEY = 'alpenride_rider_profile_v1';

export const DEFAULT_RIDER_PROFILE: RiderProfile = {
  weightKg: 75,
  heightCm: 178,
  bikeWeightKg: 8.2,
  ftpW: 260,
  age: 38,
  sex: 'male',
  restingHrBpm: 55,
  maxHrBpm: null,
  lthrBpm: null,
};

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function sanitizeSex(raw: unknown): AthleteSex {
  if (raw === 'female' || raw === 'F' || raw === 'f') return 'female';
  if (raw === 'other' || raw === 'O') return 'other';
  return 'male';
}

export function sanitizeRiderProfile(raw: Partial<RiderProfile> | null | undefined): RiderProfile {
  const age = Math.round(clamp(raw?.age ?? DEFAULT_RIDER_PROFILE.age, 14, 90));
  const restingHrBpm = Math.round(
    clamp(raw?.restingHrBpm ?? DEFAULT_RIDER_PROFILE.restingHrBpm, 34, 100),
  );
  const rawMax =
    raw?.maxHrBpm !== undefined && raw.maxHrBpm !== null && Number.isFinite(raw.maxHrBpm) && raw.maxHrBpm > 0
      ? Math.round(clamp(raw.maxHrBpm, 120, 225))
      : null;
  const effMax = rawMax ?? Math.round(208 - 0.7 * age);
  const rawLthr =
    raw?.lthrBpm !== undefined && raw.lthrBpm !== null && Number.isFinite(raw.lthrBpm) && raw.lthrBpm > 0
      ? Math.round(clamp(raw.lthrBpm, 100, effMax - 3))
      : null;

  return {
    weightKg: Math.round(clamp(raw?.weightKg ?? DEFAULT_RIDER_PROFILE.weightKg, 35, 160) * 10) / 10,
    heightCm: Math.round(clamp(raw?.heightCm ?? DEFAULT_RIDER_PROFILE.heightCm, 135, 220)),
    bikeWeightKg:
      Math.round(clamp(raw?.bikeWeightKg ?? DEFAULT_RIDER_PROFILE.bikeWeightKg, 5.5, 22) * 10) / 10,
    ftpW: Math.round(clamp(raw?.ftpW ?? DEFAULT_RIDER_PROFILE.ftpW, 80, 550)),
    age,
    sex: sanitizeSex(raw?.sex),
    restingHrBpm,
    maxHrBpm: rawMax,
    lthrBpm: rawLthr,
  };
}

/** Tanaka (2001) age-predicted HRmax when no manual override is supplied. */
export function computeEffectiveMaxHr(profile: RiderProfile): number {
  if (profile.maxHrBpm !== null && Number.isFinite(profile.maxHrBpm) && profile.maxHrBpm >= 120) {
    return Math.round(profile.maxHrBpm);
  }
  return Math.round(208 - 0.7 * clamp(profile.age, 14, 90));
}

/** Lactate Threshold Heart Rate (~88% HRmax when no lab/field test override is provided). */
export function computeEffectiveLthr(profile: RiderProfile): number {
  const maxHr = computeEffectiveMaxHr(profile);
  if (profile.lthrBpm !== null && Number.isFinite(profile.lthrBpm) && profile.lthrBpm >= 100) {
    return Math.min(maxHr - 3, Math.round(profile.lthrBpm));
  }
  return Math.round(maxHr * 0.88);
}

/** Cycling VO2max estimate (ml/kg/min) derived from FTP/kg (Hawley & Noakes aerobic power relation). */
export function estimateVo2Max(profile: RiderProfile): number {
  const wkg = profile.ftpW / Math.max(35, profile.weightKg);
  const sexAdj = profile.sex === 'female' ? -1.5 : 0;
  return Math.round((10.8 * wkg + 7.0 + sexAdj) * 10) / 10;
}

/** Allen & Coggan sex-calibrated FTP W/kg rider category. */
export function getCogganCategory(ftpWkg: number, sex: AthleteSex): string {
  const maleThresholds: Array<[number, string]> = [
    [5.6, 'World Class'],
    [4.9, 'Cat 1 / Pro'],
    [4.2, 'Cat 2 / Exceptional'],
    [3.5, 'Cat 3 / Very Good'],
    [2.9, 'Cat 4 / Good'],
    [2.3, 'Cat 5 / Moderate'],
    [0.0, 'Recreational'],
  ];
  const femaleThresholds: Array<[number, string]> = [
    [5.0, 'World Class'],
    [4.3, 'Cat 1 / Pro'],
    [3.7, 'Cat 2 / Exceptional'],
    [3.1, 'Cat 3 / Very Good'],
    [2.5, 'Cat 4 / Good'],
    [1.9, 'Cat 5 / Moderate'],
    [0.0, 'Recreational'],
  ];
  const table = sex === 'female' ? femaleThresholds : maleThresholds;
  for (const [minWkg, label] of table) {
    if (ftpWkg >= minWkg) return label;
  }
  return 'Recreational';
}

/** Standard 7 Coggan power zones with Zwift-standard color coding. */
export function computePowerZones(ftpW: number): PowerZoneDef[] {
  const ftp = Math.max(80, Math.round(ftpW));
  return [
    { zone: 1, name: 'Active Recovery', shortName: 'Z1', minPct: 0, maxPct: 55, minW: 0, maxW: Math.round(ftp * 0.55), color: '#94a3b8' },
    { zone: 2, name: 'Endurance', shortName: 'Z2', minPct: 56, maxPct: 75, minW: Math.round(ftp * 0.56), maxW: Math.round(ftp * 0.75), color: '#38bdf8' },
    { zone: 3, name: 'Tempo', shortName: 'Z3', minPct: 76, maxPct: 90, minW: Math.round(ftp * 0.76), maxW: Math.round(ftp * 0.90), color: '#4ade80' },
    { zone: 4, name: 'Threshold', shortName: 'Z4', minPct: 91, maxPct: 105, minW: Math.round(ftp * 0.91), maxW: Math.round(ftp * 1.05), color: '#facc15' },
    { zone: 5, name: 'VO2max', shortName: 'Z5', minPct: 106, maxPct: 120, minW: Math.round(ftp * 1.06), maxW: Math.round(ftp * 1.20), color: '#fb923c' },
    { zone: 6, name: 'Anaerobic', shortName: 'Z6', minPct: 121, maxPct: 150, minW: Math.round(ftp * 1.21), maxW: Math.round(ftp * 1.50), color: '#f43f5e' },
    { zone: 7, name: 'Neuromuscular', shortName: 'Z7', minPct: 151, maxPct: 250, minW: Math.round(ftp * 1.51), maxW: null, color: '#c084fc' },
  ];
}

export function getZoneForPowerFraction(fracOfFtp: number): PowerZoneDef {
  const pct = fracOfFtp * 100;
  const zones = computePowerZones(100);
  if (pct <= 55.5) return zones[0]!;
  if (pct <= 75.5) return zones[1]!;
  if (pct <= 90.5) return zones[2]!;
  if (pct <= 105.5) return zones[3]!;
  if (pct <= 120.5) return zones[4]!;
  if (pct <= 150.5) return zones[5]!;
  return zones[6]!;
}

/** 5 Friel cycling HR zones anchored to LTHR. */
export function computeHrZones(profile: RiderProfile): HrZoneDef[] {
  const lthr = computeEffectiveLthr(profile);
  const maxHr = computeEffectiveMaxHr(profile);
  const z1Max = Math.round(lthr * 0.81);
  const z2Max = Math.round(lthr * 0.89);
  const z3Max = Math.round(lthr * 0.93);
  const z4Max = Math.round(lthr * 0.99);
  return [
    { zone: 1, name: 'Recovery', minBpm: profile.restingHrBpm, maxBpm: z1Max, color: '#94a3b8' },
    { zone: 2, name: 'Aerobic Base', minBpm: z1Max + 1, maxBpm: z2Max, color: '#38bdf8' },
    { zone: 3, name: 'Tempo', minBpm: z2Max + 1, maxBpm: z3Max, color: '#4ade80' },
    { zone: 4, name: 'Threshold', minBpm: z3Max + 1, maxBpm: z4Max, color: '#facc15' },
    { zone: 5, name: 'VO2max / Peak', minBpm: z4Max + 1, maxBpm: maxHr, color: '#f43f5e' },
  ];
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
