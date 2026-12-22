import type { RiderConfig, SurfaceType, WeatherState } from './schemas.js';

export const GRAVITY_MS2 = 9.80665;

/**
 * Rolling resistance coefficients (Crr) for road cycling tires (e.g. 700x28c @ 5.5 bar).
 * Wet roads slightly increase rolling resistance due to water film displacement and lower tire temperature.
 */
export const SURFACE_CRR: Record<SurfaceType, { dry: number; wet: number }> = {
  asphalt: { dry: 0.004, wet: 0.0046 },
  concrete: { dry: 0.0045, wet: 0.0052 },
  wood: { dry: 0.006, wet: 0.0072 },
  cobblestone: { dry: 0.0095, wet: 0.011 },
  gravel: { dry: 0.012, wet: 0.0145 },
};

/**
 * Maximum lateral tire friction coefficient (mu) used for realistic cornering grip limits.
 */
export const SURFACE_GRIP_MU: Record<SurfaceType, { dry: number; wet: number }> = {
  asphalt: { dry: 0.85, wet: 0.55 },
  concrete: { dry: 0.8, wet: 0.5 },
  cobblestone: { dry: 0.65, wet: 0.34 },
  gravel: { dry: 0.52, wet: 0.38 },
  wood: { dry: 0.6, wet: 0.28 },
};

export const DEFAULT_RIDER_CONFIG: RiderConfig = {
  riderMassKg: 75,
  bikeMassKg: 8.2,
  wheelInertiaKgM2: 0.14,
  wheelRadiusM: 0.34,
  drivetrainEfficiency: 0.975,
  cdaHoods: 0.32,
  cdaDrops: 0.275,
  cdaClimbing: 0.37,
  cdaAeroTuck: 0.23,
  trainerDifficulty: 1.0,
  cornerBrakingAssist: true,
  conditionsAffectSpeed: false,
};

export const DEFAULT_WEATHER_STATE: WeatherState = {
  preset: 'alpine_morning',
  temperatureC: 16,
  referenceElevationM: 1000,
  seaLevelPressureHpa: 1013.25,
  humidityPct: 55,
  windSpeedMs: 2.0,
  windFromDeg: 225,
  precipitationMmH: 0,
  freezingLevelM: 2800,
  fogDensity: 0.08,
  fogTopElevationM: 750,
  cloudCover: 0.25,
  wetness: 0.0,
  timeOfDayHours: 9.5,
  snowDepthM: 0,
  snowfallCmH: 0,
  snowAgeHours: 12,
  lakeIceFraction: 0,
  roadClearState: 'dry',
};

/** Approximate WGS84 bounding box covering Switzerland & Liechtenstein */
export const SWITZERLAND_WGS84_BOUNDS = {
  minLat: 45.75,
  maxLat: 47.85,
  minLon: 5.9,
  maxLon: 10.6,
} as const;

export const SWISSTOPO_ENDPOINTS = {
  terrainQuantizedMesh: 'https://3d.geo.admin.ch/ch.swisstopo.terrain.3d/v1/',
  swissImageWmts3857:
    'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
  buildings3dTiles:
    'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/tileset.json',
  vegetation3dTiles:
    'https://3d.geo.admin.ch/ch.swisstopo.vegetation.3d/v1/tileset.json',
  names3dTiles:
    'https://3d.geo.admin.ch/ch.swisstopo.swissnames3d.3d/v1/tileset.json',
  heightRestApi: 'https://api3.geo.admin.ch/rest/services/height',
  profileRestApi: 'https://api3.geo.admin.ch/rest/services/profile.json',
} as const;
