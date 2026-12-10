import { GRAVITY_MS2, type StructureType, type WeatherState } from '@swiss-cycling/shared';

const DEG2RAD = Math.PI / 180;

// International Standard Atmosphere (ISA) constants
const LAPSE_RATE_K_PER_M = 0.0065; // -6.5 C per 1000m elevation gain
const R_DRY_AIR = 287.058; // J/(kg*K)
const R_WATER_VAPOR = 461.495; // J/(kg*K)
const MOLAR_MASS_AIR = 0.0289644; // kg/mol
const UNIVERSAL_GAS_CONST = 8.3144598; // J/(mol*K)

/**
 * Ambient air temperature (Celsius) at `elevationM` using the standard alpine lapse rate.
 */
export function computeLocalTemperatureC(
  weather: WeatherState,
  elevationM: number,
): number {
  const deltaH = elevationM - weather.referenceElevationM;
  return weather.temperatureC - LAPSE_RATE_K_PER_M * deltaH;
}

/**
 * Humid barometric air density rho(z, T, P0, RH) in kg/m^3.
 * Accurately reflects ~25% thinner air on high Swiss alpine passes (e.g., Furka 2429m)
 * compared to lowland valleys (e.g., Zurich 408m).
 */
export function computeAirDensity(
  elevationM: number,
  weather: WeatherState,
): number {
  const tempC = computeLocalTemperatureC(weather, elevationM);
  const tempK = Math.max(200, tempC + 273.15);

  // Sea-level temperature implied by reference elevation & lapse rate
  const seaLevelTempK = Math.max(
    220,
    weather.temperatureC + 273.15 + LAPSE_RATE_K_PER_M * weather.referenceElevationM,
  );

  // Barometric formula for total atmospheric pressure (Pa)
  const p0Pa = weather.seaLevelPressureHpa * 100;
  const exponent = (GRAVITY_MS2 * MOLAR_MASS_AIR) / (UNIVERSAL_GAS_CONST * LAPSE_RATE_K_PER_M);
  const ratio = Math.max(0.1, 1 - (LAPSE_RATE_K_PER_M * elevationM) / seaLevelTempK);
  const totalPressurePa = p0Pa * Math.pow(ratio, exponent);

  // Tetens formula for saturation vapor pressure (Pa)
  const satVaporPa = 610.78 * Math.exp((17.27 * tempC) / (tempC + 237.3));
  const rh = Math.max(0, Math.min(1, weather.humidityPct / 100));
  const vaporPressurePa = Math.min(totalPressurePa * 0.2, rh * satVaporPa);
  const dryPressurePa = totalPressurePa - vaporPressurePa;

  return dryPressurePa / (R_DRY_AIR * tempK) + vaporPressurePa / (R_WATER_VAPOR * tempK);
}

export interface ProjectedWind {
  /** Positive = headwind opposing forward motion; Negative = tailwind */
  headwindMs: number;
  /** Positive = wind blowing from rider's right toward left; Negative = left to right */
  crosswindMs: number;
}

/**
 * Project meteorological wind (direction wind blows FROM, degrees clockwise from North)
 * onto the cyclist's travel heading (radians clockwise from North).
 * Wind is occluded inside tunnels and heavily attenuated inside avalanche galleries.
 */
export function projectWindVector(
  windSpeedMs: number,
  windFromDeg: number,
  headingRad: number,
  structure: StructureType,
  out?: ProjectedWind,
): ProjectedWind {
  let factor = 1.0;
  if (structure === 'tunnel') factor = 0.0;
  else if (structure === 'gallery') factor = 0.25;

  const effectiveWind = windSpeedMs * factor;
  // Angle difference between where wind comes FROM and where rider is heading:
  // delta = 0 => riding directly into the wind => pure headwind (+windSpeed)
  // delta = PI => riding directly away from wind source => pure tailwind (-windSpeed)
  // delta = +PI/2 => wind coming from rider's right => pure right crosswind (+windSpeed)
  const windFromRad = windFromDeg * DEG2RAD;
  const delta = windFromRad - headingRad;

  const headwindMs = effectiveWind * Math.cos(delta);
  const crosswindMs = effectiveWind * Math.sin(delta);

  if (out) {
    out.headwindMs = headwindMs;
    out.crosswindMs = crosswindMs;
    return out;
  }
  return { headwindMs, crosswindMs };
}
