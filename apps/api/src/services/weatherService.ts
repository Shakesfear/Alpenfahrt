import {
  DEFAULT_WEATHER_STATE,
  WeatherStateSchema,
  type WeatherPreset,
  type WeatherState,
} from '@swiss-cycling/shared';
import type { AppDatabase } from '../db/database.js';
import type { FetchLike } from './swisstopoElevation.js';

const OPEN_METEO_URL = 'https://api.open-meteo.com/v1/forecast';
const WEATHER_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes

export const SWISS_WEATHER_PRESETS: Record<Exclude<WeatherPreset, 'live'>, WeatherState> = {
  alpine_morning: {
    ...DEFAULT_WEATHER_STATE,
    preset: 'alpine_morning',
    temperatureC: 15,
    referenceElevationM: 1200,
    seaLevelPressureHpa: 1018,
    humidityPct: 52,
    windSpeedMs: 1.8,
    windFromDeg: 210,
    precipitationMmH: 0,
    freezingLevelM: 3100,
    fogDensity: 0.08,
    fogTopElevationM: 800,
    cloudCover: 0.2,
    wetness: 0.0,
    timeOfDayHours: 8.75,
  },
  foehn: {
    preset: 'foehn',
    temperatureC: 21,
    referenceElevationM: 1200,
    seaLevelPressureHpa: 1006,
    humidityPct: 32,
    windSpeedMs: 10.5,
    windFromDeg: 175, // Strong southerly Alpine Foehn wind
    precipitationMmH: 0,
    freezingLevelM: 3600,
    fogDensity: 0.0,
    fogTopElevationM: 0,
    cloudCover: 0.35,
    wetness: 0.0,
    timeOfDayHours: 14.0,
  },
  valley_fog: {
    preset: 'valley_fog',
    temperatureC: 9,
    referenceElevationM: 1000,
    seaLevelPressureHpa: 1024,
    humidityPct: 92,
    windSpeedMs: 1.0,
    windFromDeg: 45, // Bise
    precipitationMmH: 0,
    freezingLevelM: 2300,
    fogDensity: 0.72,
    fogTopElevationM: 1450, // Classic Swiss Nebelmeer you climb out of!
    cloudCover: 0.45,
    wetness: 0.25,
    timeOfDayHours: 10.0,
  },
  thunderstorm: {
    preset: 'thunderstorm',
    temperatureC: 11,
    referenceElevationM: 1400,
    seaLevelPressureHpa: 1002,
    humidityPct: 95,
    windSpeedMs: 8.2,
    windFromDeg: 280,
    precipitationMmH: 14.0,
    freezingLevelM: 2700,
    fogDensity: 0.35,
    fogTopElevationM: 2600,
    cloudCover: 0.96,
    wetness: 1.0,
    timeOfDayHours: 16.5,
  },
  high_pass_snow: {
    preset: 'high_pass_snow',
    temperatureC: 1.5,
    referenceElevationM: 1800,
    seaLevelPressureHpa: 1009,
    humidityPct: 88,
    windSpeedMs: 5.5,
    windFromDeg: 320,
    precipitationMmH: 4.5,
    freezingLevelM: 1850, // Rain in valley, snow above 1850m!
    fogDensity: 0.4,
    fogTopElevationM: 2800,
    cloudCover: 0.9,
    wetness: 0.85,
    timeOfDayHours: 13.0,
  },
  golden_hour: {
    preset: 'golden_hour',
    temperatureC: 14,
    referenceElevationM: 1500,
    seaLevelPressureHpa: 1017,
    humidityPct: 58,
    windSpeedMs: 2.2,
    windFromDeg: 240,
    precipitationMmH: 0,
    freezingLevelM: 3000,
    fogDensity: 0.12,
    fogTopElevationM: 900,
    cloudCover: 0.3,
    wetness: 0.0,
    timeOfDayHours: 19.25,
  },
  alpine_night: {
    preset: 'alpine_night',
    temperatureC: 6,
    referenceElevationM: 1500,
    seaLevelPressureHpa: 1019,
    humidityPct: 70,
    windSpeedMs: 1.5,
    windFromDeg: 200,
    precipitationMmH: 0,
    freezingLevelM: 2600,
    fogDensity: 0.15,
    fogTopElevationM: 1100,
    cloudCover: 0.15,
    wetness: 0.1,
    timeOfDayHours: 22.0,
  },
};

interface OpenMeteoResponse {
  elevation?: number;
  current?: {
    time?: string;
    temperature_2m?: number;
    relative_humidity_2m?: number;
    precipitation?: number;
    cloud_cover?: number;
    pressure_msl?: number;
    wind_speed_10m?: number;
    wind_direction_10m?: number;
    weather_code?: number;
  };
  hourly?: {
    freezing_level_height?: number[];
  };
}

export interface LiveWeatherResult {
  weather: WeatherState;
  cacheHit: boolean;
  source: 'open-meteo' | 'fallback-preset';
  warning?: string;
}

function quantizeGridKey(lat: number, lon: number): string {
  const qLat = (Math.round(lat * 20) / 20).toFixed(2);
  const qLon = (Math.round(lon * 20) / 20).toFixed(2);
  return `${qLat}:${qLon}`;
}

function parseLocalHour(isoTime?: string): number {
  if (!isoTime) return 12;
  const match = /T(\d{2}):(\d{2})/.exec(isoTime);
  if (!match) return 12;
  const h = Number.parseInt(match[1]!, 10);
  const m = Number.parseInt(match[2]!, 10);
  return h + m / 60;
}

export class WeatherService {
  private readonly db: AppDatabase;
  private readonly fetchFn: FetchLike;
  private readonly endpointUrl: string;
  private readonly timeoutMs: number;

  constructor(
    db: AppDatabase,
    options: {
      fetchFn?: FetchLike;
      endpointUrl?: string;
      timeoutMs?: number;
    } = {},
  ) {
    this.db = db;
    this.fetchFn = options.fetchFn ?? fetch;
    this.endpointUrl = options.endpointUrl ?? OPEN_METEO_URL;
    this.timeoutMs = options.timeoutMs ?? 6000;
  }

  public getPresets(): Record<Exclude<WeatherPreset, 'live'>, WeatherState> {
    return SWISS_WEATHER_PRESETS;
  }

  public async getLiveWeather(
    lat: number,
    lon: number,
    fallbackElevationM = 1200,
  ): Promise<LiveWeatherResult> {
    const gridKey = quantizeGridKey(lat, lon);
    const cachedJson = this.db.getWeatherCache(gridKey);
    if (cachedJson) {
      try {
        const parsed = WeatherStateSchema.parse(JSON.parse(cachedJson));
        return { weather: parsed, cacheHit: true, source: 'open-meteo' };
      } catch {
        // Re-fetch on corrupted cache entry
      }
    }

    const params = new URLSearchParams({
      latitude: lat.toFixed(4),
      longitude: lon.toFixed(4),
      current:
        'temperature_2m,relative_humidity_2m,precipitation,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,weather_code',
      hourly: 'freezing_level_height',
      forecast_days: '1',
      wind_speed_unit: 'ms',
      timezone: 'Europe/Zurich',
    });

    try {
      const res = await this.fetchFn(`${this.endpointUrl}?${params.toString()}`, {
        method: 'GET',
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!res.ok) {
        return {
          weather: SWISS_WEATHER_PRESETS.alpine_morning,
          cacheHit: false,
          source: 'fallback-preset',
          warning: `Open-Meteo returned HTTP ${res.status}; falling back to Alpine Morning preset.`,
        };
      }

      const data = (await res.json()) as OpenMeteoResponse;
      const c = data.current;
      if (!c) {
        return {
          weather: SWISS_WEATHER_PRESETS.alpine_morning,
          cacheHit: false,
          source: 'fallback-preset',
          warning: 'Open-Meteo response missing current block; using Alpine Morning preset.',
        };
      }

      const wmoCode = c.weather_code ?? 0;
      const precip = Math.max(0, c.precipitation ?? 0);
      const humidity = Math.max(0, Math.min(100, c.relative_humidity_2m ?? 55));
      const refEle = typeof data.elevation === 'number' ? data.elevation : fallbackElevationM;
      const tempC = c.temperature_2m ?? 12;

      const freezingLevel =
        data.hourly?.freezing_level_height?.find((v) => typeof v === 'number' && Number.isFinite(v)) ??
        refEle + Math.max(0, tempC / 0.0065);

      const isFogCode = wmoCode === 45 || wmoCode === 48;
      const fogDensity = isFogCode ? 0.65 : humidity > 90 && precip > 0 ? 0.28 : 0.04;
      const wetness = Math.min(1, precip > 0 ? Math.min(1, 0.35 + precip * 0.12) : isFogCode ? 0.25 : 0);

      const weather = WeatherStateSchema.parse({
        preset: 'live',
        temperatureC: tempC,
        referenceElevationM: refEle,
        seaLevelPressureHpa: c.pressure_msl ?? 1013.25,
        humidityPct: humidity,
        windSpeedMs: Math.max(0, c.wind_speed_10m ?? 2.0),
        windFromDeg: ((c.wind_direction_10m ?? 220) % 360 + 360) % 360,
        precipitationMmH: precip,
        freezingLevelM: freezingLevel,
        fogDensity,
        fogTopElevationM: isFogCode ? refEle + 350 : refEle - 200,
        cloudCover: Math.max(0, Math.min(1, (c.cloud_cover ?? 25) / 100)),
        wetness,
        timeOfDayHours: parseLocalHour(c.time),
      });

      this.db.putWeatherCache(gridKey, JSON.stringify(weather), WEATHER_CACHE_TTL_MS);
      return { weather, cacheHit: false, source: 'open-meteo' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        weather: SWISS_WEATHER_PRESETS.alpine_morning,
        cacheHit: false,
        source: 'fallback-preset',
        warning: `Live weather lookup failed (${msg}); using Alpine Morning preset.`,
      };
    }
  }
}
