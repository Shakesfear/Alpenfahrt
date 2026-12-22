import { z } from 'zod';

export const SurfaceTypeSchema = z.enum([
  'asphalt',
  'cobblestone',
  'gravel',
  'concrete',
  'wood',
]);
export type SurfaceType = z.infer<typeof SurfaceTypeSchema>;

export const StructureTypeSchema = z.enum([
  'normal',
  'bridge',
  'tunnel',
  'gallery',
]);
export type StructureType = z.infer<typeof StructureTypeSchema>;

export const PostureTypeSchema = z.enum(['hoods', 'drops', 'climbing', 'aero_tuck']);
export type PostureType = z.infer<typeof PostureTypeSchema>;

export const WGS84CoordinateSchema = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  elevation: z.number().optional(),
});
export type WGS84Coordinate = z.infer<typeof WGS84CoordinateSchema>;

export const LV95CoordinateSchema = z.object({
  /** Swiss LV95 Easting (meters, ~2,485,000 - 2,835,000) */
  east: z.number(),
  /** Swiss LV95 Northing (meters, ~1,075,000 - 1,296,000) */
  north: z.number(),
  /** Elevation above Swiss sea level LN02 / m ü. M. (meters) */
  elevation: z.number(),
});
export type LV95Coordinate = z.infer<typeof LV95CoordinateSchema>;

export const LocalVec3Schema = z.object({
  x: z.number(),
  y: z.number(),
  z: z.number(),
});
export type LocalVec3 = z.infer<typeof LocalVec3Schema>;

export const RouteStationSchema = z.object({
  /** Cumulative arc-length distance from route start (meters) */
  distanceM: z.number().nonnegative(),
  lat: z.number(),
  lon: z.number(),
  east: z.number(),
  north: z.number(),
  elevationM: z.number(),
  /** Road slope as rise/run fraction (e.g., 0.08 = +8%, -0.06 = -6%) */
  grade: z.number(),
  /** Signed horizontal curvature kappa in rad/m (+ = right turn, - = left turn) */
  curvature: z.number(),
  /** Compass heading in radians clockwise from true North [0, 2*PI) */
  headingRad: z.number(),
  /** Total paved/rideable road width (meters) */
  roadWidthM: z.number().positive(),
  surface: SurfaceTypeSchema,
  structure: StructureTypeSchema,
  roadClass: z.string().optional(),
  lanes: z.number().int().positive().optional(),
  placeName: z.string().optional(),
  /** True when this station returns along / repeats a road already traversed earlier in the route */
  sharedRoad: z.boolean().optional(),
});
export type RouteStation = z.infer<typeof RouteStationSchema>;

export const RouteBoundsLV95Schema = z.object({
  minEast: z.number(),
  maxEast: z.number(),
  minNorth: z.number(),
  maxNorth: z.number(),
});
export type RouteBoundsLV95 = z.infer<typeof RouteBoundsLV95Schema>;

export const RoutePackageSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().optional(),
  region: z.string().optional(),
  isSwiss: z.boolean(),
  stationSpacingM: z.number().positive(),
  totalDistanceM: z.number().nonnegative(),
  totalAscentM: z.number().nonnegative(),
  totalDescentM: z.number().nonnegative(),
  minElevationM: z.number(),
  maxElevationM: z.number(),
  originLV95: LV95CoordinateSchema,
  boundsLV95: RouteBoundsLV95Schema,
  /** True once route geometry has been map-matched onto real road centerlines */
  roadSnapped: z.boolean().optional(),
  /** True once OSM road classes, lanes & surfaces have been matched */
  osmRoadClassified: z.boolean().optional(),
  stations: z.array(RouteStationSchema).min(2),
});
export type RoutePackage = z.infer<typeof RoutePackageSchema>;

export const WeatherPresetSchema = z.enum([
  'live',
  'spring_blossom',
  'alpine_morning',
  'foehn',
  'valley_fog',
  'thunderstorm',
  'after_storm_rainbow',
  'golden_autumn',
  'winter_bluebird',
  'high_pass_snow',
  'winter_blizzard',
  'march_thaw',
  'winter_alpenglow',
  'golden_hour',
  'alpine_night',
]);
export type WeatherPreset = z.infer<typeof WeatherPresetSchema>;

export const SeasonPhaseSchema = z.enum(['spring', 'summer', 'autumn', 'winter']);
export type SeasonPhase = z.infer<typeof SeasonPhaseSchema>;

export const RoadClearStateSchema = z.enum([
  'dry',
  'damp_salt',
  'slush',
  'packed_snow',
  'black_ice',
]);
export type RoadClearState = z.infer<typeof RoadClearStateSchema>;

export const WeatherStateSchema = z.object({
  preset: WeatherPresetSchema,
  /** Ambient air temperature at reference elevation (Celsius) */
  temperatureC: z.number().min(-40).max(50),
  /** Reference elevation at which temperatureC was measured (m ü. M.) */
  referenceElevationM: z.number(),
  /** Sea-level barometric pressure (hPa) */
  seaLevelPressureHpa: z.number().min(900).max(1080),
  /** Relative humidity percentage [0..100] */
  humidityPct: z.number().min(0).max(100),
  /** Wind speed (m/s) */
  windSpeedMs: z.number().nonnegative(),
  /** Meteorological wind direction: degrees clockwise from North the wind blows FROM [0..360) */
  windFromDeg: z.number().min(0).max(360),
  /** Precipitation intensity (mm/h) */
  precipitationMmH: z.number().nonnegative(),
  /** Freezing level altitude (Nullgradgrenze) in meters above sea level */
  freezingLevelM: z.number(),
  /** Exponential valley fog density [0..1] */
  fogDensity: z.number().min(0).max(1),
  /** Top elevation of valley fog layer / Nebelmeer (m ü. M.) */
  fogTopElevationM: z.number(),
  /** Cloud cover fraction [0..1] */
  cloudCover: z.number().min(0).max(1),
  /** Surface wetness [0..1] */
  wetness: z.number().min(0).max(1),
  /** Local Swiss solar time in fractional hours [0..24) */
  timeOfDayHours: z.number().min(0).max(24),
  /** Total ground snowpack depth in meters [0..5] */
  snowDepthM: z.number().min(0).max(5).default(0),
  /** Preceding-hour snowfall rate in cm/h [0..50] */
  snowfallCmH: z.number().min(0).max(50).default(0),
  /** Estimated snowpack age in hours since last fresh snowfall [0..720] */
  snowAgeHours: z.number().min(0).max(720).default(12),
  /** Lake surface ice fraction [0..1] */
  lakeIceFraction: z.number().min(0).max(1).default(0),
  /** Derived winter road surface clearing state */
  roadClearState: RoadClearStateSchema.default('dry'),
  /** Optional 0cm soil/road surface temperature (Celsius) */
  soilTemp0Cm: z.number().min(-40).max(50).optional(),
  /** Source of snowpack observation ('preset' | 'open-meteo' | 'slf-imis') */
  snowSource: z.string().optional(),
  /** Wind gusts at 10m (m/s) */
  windGustsMs: z.number().nonnegative().optional(),
  /** Convective Available Potential Energy (J/kg) for real thunderstorm intensity */
  capeJkg: z.number().nonnegative().optional(),
  /** Horizontal meteorological visibility (meters) */
  visibilityM: z.number().nonnegative().optional(),
  /** Incoming solar shortwave radiation (W/m^2) */
  shortwaveWm2: z.number().nonnegative().optional(),
  /** Surface volumetric soil moisture [0..1] */
  soilMoisture: z.number().min(0).max(1).optional(),
  /** Phenological season phase driving flora, meadows, and solar arc */
  seasonPhase: SeasonPhaseSchema.optional(),
  /** Post-shower rainbow visibility intensity [0..1] */
  rainbowIntensity: z.number().min(0).max(1).optional(),
  /** Thunderstorm lightning activity rate [0..1] */
  lightningRate: z.number().min(0).max(1).optional(),
});
export type WeatherState = z.infer<typeof WeatherStateSchema>;

export const RiderConfigSchema = z.object({
  riderMassKg: z.number().min(30).max(200),
  bikeMassKg: z.number().min(4).max(30),
  /** Combined moment of inertia of both wheels (kg*m^2) */
  wheelInertiaKgM2: z.number().min(0.05).max(0.4),
  /** Effective outer tire radius (m), ~0.34m for 700x28c */
  wheelRadiusM: z.number().min(0.25).max(0.42),
  /** Mechanical drivetrain efficiency [0.90..1.00] */
  drivetrainEfficiency: z.number().min(0.9).max(1.0),
  /** Effective drag area CdA in hoods posture (m^2) */
  cdaHoods: z.number().min(0.15).max(0.6),
  /** Effective drag area CdA in drops posture (m^2) */
  cdaDrops: z.number().min(0.15).max(0.55),
  /** Effective drag area CdA when climbing out of saddle (m^2) */
  cdaClimbing: z.number().min(0.2).max(0.65),
  /** Effective drag area CdA in fast descent aero tuck (m^2) */
  cdaAeroTuck: z.number().min(0.15).max(0.45),
  /** Smart trainer grade scaling factor [0..1] */
  trainerDifficulty: z.number().min(0).max(1),
  /** Enable automatic speed moderation on steep wet/tight hairpins */
  cornerBrakingAssist: z.boolean(),
  /** When true, weather (wind/rain/temp/pressure) and road surface affect speed & drag; false = visual only */
  conditionsAffectSpeed: z.boolean().default(false),
});
export type RiderConfig = z.infer<typeof RiderConfigSchema>;

export const BuildingStyleSchema = z.enum([
  'chalet',
  'village_stucco',
  'alpine_hospice',
  'barn',
  'church',
  'modern',
]);
export type BuildingStyle = z.infer<typeof BuildingStyleSchema>;

export const RoofShapeSchema = z.enum(['gabled', 'hipped', 'pyramidal', 'flat']);
export type RoofShape = z.infer<typeof RoofShapeSchema>;

export const BuildingFootprintSchema = z.object({
  id: z.string(),
  /** Ordered polygon footprint vertices in Swiss LV95 [east, north] (meters) */
  footprintLV95: z.array(z.tuple([z.number(), z.number()])).min(3),
  centroidLV95: LV95CoordinateSchema,
  heightM: z.number().positive(),
  roofHeightM: z.number().nonnegative(),
  roofShape: RoofShapeSchema,
  style: BuildingStyleSchema,
  roofMaterial: z.enum(['slate', 'terracotta', 'metal']),
  name: z.string().optional(),
});
export type BuildingFootprint = z.infer<typeof BuildingFootprintSchema>;

export interface TelemetryFrame {
  timestampMs: number;
  distanceM: number;
  speedMs: number;
  accelerationMs2: number;
  powerW: number;
  cadenceRpm: number;
  heartRateBpm: number | null;
  grade: number;
  elevationM: number;
  headingRad: number;
  curvature: number;
  leanAngleRad: number;
  surface: SurfaceType;
  structure: StructureType;
  posture: PostureType;
  airDensityKgM3: number;
  headwindMs: number;
  crosswindMs: number;
  isCornerBraking: boolean;
}
