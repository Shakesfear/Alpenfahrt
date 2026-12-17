import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RIDER_CONFIG,
  DEFAULT_WEATHER_STATE,
  type RoutePackage,
  type RouteStation,
  type SurfaceType,
  type WeatherState,
} from '@swiss-cycling/shared';
import { computeAirDensity, projectWindVector } from './atmosphere.js';
import { CyclingPhysicsEngine } from './cyclingPhysics.js';

function createSyntheticRoute(options: {
  lengthM?: number;
  grade?: number;
  baseElevationM?: number;
  curvature?: number;
  headingRad?: number;
  surface?: SurfaceType;
}): RoutePackage {
  const lengthM = options.lengthM ?? 5000;
  const grade = options.grade ?? 0;
  const baseEle = options.baseElevationM ?? 500;
  const curvature = options.curvature ?? 0;
  const headingRad = options.headingRad ?? 0;
  const surface = options.surface ?? 'asphalt';
  const spacing = 10;
  const count = Math.floor(lengthM / spacing) + 1;

  const stations: RouteStation[] = [];
  for (let i = 0; i < count; i++) {
    const d = i * spacing;
    stations.push({
      distanceM: d,
      lat: 46.57,
      lon: 8.41,
      east: 2_675_000 + d * Math.sin(headingRad),
      north: 1_158_000 + d * Math.cos(headingRad),
      elevationM: baseEle + d * grade,
      grade,
      curvature,
      headingRad,
      roadWidthM: 6,
      surface,
      structure: 'normal',
    });
  }

  return {
    id: 'synthetic-test',
    name: 'Synthetic Benchmark Route',
    isSwiss: true,
    stationSpacingM: spacing,
    totalDistanceM: lengthM,
    totalAscentM: grade > 0 ? lengthM * grade : 0,
    totalDescentM: grade < 0 ? -lengthM * grade : 0,
    minElevationM: Math.min(baseEle, baseEle + lengthM * grade),
    maxElevationM: Math.max(baseEle, baseEle + lengthM * grade),
    originLV95: { east: 2_675_000, north: 1_158_000, elevation: baseEle },
    boundsLV95: {
      minEast: 2_675_000,
      maxEast: 2_675_000 + lengthM,
      minNorth: 1_158_000,
      maxNorth: 1_158_000 + lengthM,
    },
    stations,
  };
}

describe('Alpine Atmosphere & Vector Wind', () => {
  it('computes standard sea-level density (~1.225 kg/m^3) and ~22-25% thinner air on Furka Pass (2429m)', () => {
    const isaWeather: WeatherState = {
      ...DEFAULT_WEATHER_STATE,
      temperatureC: 15,
      referenceElevationM: 0,
      seaLevelPressureHpa: 1013.25,
      humidityPct: 0,
    };

    const rhoSea = computeAirDensity(0, isaWeather);
    const rhoFurka = computeAirDensity(2429, isaWeather);

    expect(rhoSea).toBeCloseTo(1.225, 2);
    expect(rhoFurka).toBeGreaterThan(0.93);
    expect(rhoFurka).toBeLessThan(0.99);
    expect(rhoFurka / rhoSea).toBeLessThan(0.8);
  });

  it('projects wind accurately across headwind, tailwind, crosswind, and tunnel occlusion', () => {
    // Wind blowing FROM North (0 deg) at 10 m/s
    // Riding North (0 rad) -> pure +10 m/s headwind
    const head = projectWindVector(10, 0, 0, 'normal');
    expect(head.headwindMs).toBeCloseTo(10, 5);
    expect(head.crosswindMs).toBeCloseTo(0, 5);

    // Riding South (PI rad) -> pure -10 m/s tailwind
    const tail = projectWindVector(10, 0, Math.PI, 'normal');
    expect(tail.headwindMs).toBeCloseTo(-10, 5);

    // Riding West (3*PI/2 rad) -> wind from North comes from rider's right (+10 m/s crosswind)
    const cross = projectWindVector(10, 0, (3 * Math.PI) / 2, 'normal');
    expect(cross.headwindMs).toBeCloseTo(0, 5);
    expect(cross.crosswindMs).toBeCloseTo(10, 5);

    // Inside a tunnel -> zero wind
    const tunnel = projectWindVector(10, 0, 0, 'tunnel');
    expect(tunnel.headwindMs).toBe(0);
    expect(tunnel.crosswindMs).toBe(0);
  });
});

describe('60 Hz Realistic Cycling Physics Benchmarks', () => {
  const calmSeaWeather: WeatherState = {
    ...DEFAULT_WEATHER_STATE,
    temperatureC: 15,
    referenceElevationM: 0,
    seaLevelPressureHpa: 1013.25,
    humidityPct: 40,
    windSpeedMs: 0,
    wetness: 0,
  };

  it('matches real-world 8% alpine climb speed (~12.0 - 12.7 km/h) at 250 W for 75 kg rider + 8.2 kg bike', () => {
    const route = createSyntheticRoute({ grade: 0.08, baseElevationM: 1500 });
    const engine = new CyclingPhysicsEngine(DEFAULT_RIDER_CONFIG);

    // Simulate 90 seconds at steady 250W
    for (let i = 0; i < 90 * 60; i++) {
      engine.stepFixedTick({ powerW: 250, cadenceRpm: 80 }, route, calmSeaWeather);
    }

    const speedKmh = engine.getSpeedMs() * 3.6;
    expect(speedKmh).toBeGreaterThan(11.8);
    expect(speedKmh).toBeLessThan(12.9);
  });

  it('matches real-world flat-road speed (~36 - 39 km/h) at 250 W in drops at sea level', () => {
    const route = createSyntheticRoute({ grade: 0, baseElevationM: 0, lengthM: 10_000 });
    const engine = new CyclingPhysicsEngine(DEFAULT_RIDER_CONFIG);

    for (let i = 0; i < 120 * 60; i++) {
      engine.stepFixedTick(
        { powerW: 250, cadenceRpm: 90, postureOverride: 'drops' },
        route,
        calmSeaWeather,
      );
    }

    const speedKmh = engine.getSpeedMs() * 3.6;
    expect(speedKmh).toBeGreaterThan(36.0);
    expect(speedKmh).toBeLessThan(39.5);
  });

  it('produces faster flat speed at high alpine altitude (2400m) than sea level at identical power', () => {
    const seaRoute = createSyntheticRoute({ grade: 0, baseElevationM: 0, lengthM: 10_000 });
    const alpineRoute = createSyntheticRoute({ grade: 0, baseElevationM: 2400, lengthM: 10_000 });
    const seaEngine = new CyclingPhysicsEngine(DEFAULT_RIDER_CONFIG);
    const alpineEngine = new CyclingPhysicsEngine(DEFAULT_RIDER_CONFIG);

    for (let i = 0; i < 120 * 60; i++) {
      seaEngine.stepFixedTick({ powerW: 250, cadenceRpm: 90, postureOverride: 'drops' }, seaRoute, calmSeaWeather);
      alpineEngine.stepFixedTick({ powerW: 250, cadenceRpm: 90, postureOverride: 'drops' }, alpineRoute, calmSeaWeather);
    }

    expect(alpineEngine.getSpeedMs()).toBeGreaterThan(seaEngine.getSpeedMs() * 1.05);
  });

  it('keeps speed identical across road surfaces and weather conditions (purely visual)', () => {
    const asphaltRoute = createSyntheticRoute({ grade: 0, baseElevationM: 380, surface: 'asphalt', lengthM: 10_000 });
    const cobbleRoute = createSyntheticRoute({ grade: 0, baseElevationM: 380, surface: 'cobblestone', lengthM: 10_000 });
    const gravelRoute = createSyntheticRoute({ grade: 0, baseElevationM: 380, surface: 'gravel', lengthM: 10_000 });
    const harshSnowWeather: WeatherState = {
      ...DEFAULT_WEATHER_STATE,
      preset: 'high_pass_snow',
      temperatureC: 1.5,
      referenceElevationM: 1800,
      seaLevelPressureHpa: 1009,
      humidityPct: 88,
      windSpeedMs: 12,
      windFromDeg: 0, // direct headwind along headingRad = 0
      precipitationMmH: 8,
      wetness: 1.0,
    };

    const rider95 = {
      ...DEFAULT_RIDER_CONFIG,
      riderMassKg: 95,
      bikeMassKg: 7.4,
      cdaHoods: 0.348,
      cdaDrops: 0.299,
    };
    const eCalm = new CyclingPhysicsEngine(rider95);
    const eSnow = new CyclingPhysicsEngine(rider95);
    const eCobble = new CyclingPhysicsEngine(rider95);
    const eGravel = new CyclingPhysicsEngine(rider95);

    for (let i = 0; i < 120 * 60; i++) {
      eCalm.stepFixedTick({ powerW: 150, cadenceRpm: 80 }, asphaltRoute, calmSeaWeather);
      eSnow.stepFixedTick({ powerW: 150, cadenceRpm: 80 }, asphaltRoute, harshSnowWeather);
      eCobble.stepFixedTick({ powerW: 150, cadenceRpm: 80 }, cobbleRoute, harshSnowWeather);
      eGravel.stepFixedTick({ powerW: 150, cadenceRpm: 80 }, gravelRoute, harshSnowWeather);
    }

    expect(eSnow.getSpeedMs()).toBeCloseTo(eCalm.getSpeedMs(), 8);
    expect(eCobble.getSpeedMs()).toBeCloseTo(eCalm.getSpeedMs(), 8);
    expect(eGravel.getSpeedMs()).toBeCloseTo(eCalm.getSpeedMs(), 8);
    expect(eSnow.getTrainerSimulationTarget().headwindMs).toBe(0);
    expect(eCobble.getTrainerSimulationTarget().crr).toBe(0.004);

    expect(DEFAULT_RIDER_CONFIG.conditionsAffectSpeed).toBe(false);
    // 95 kg / 177 cm rider at 150 W on flat 380 m should cruise ~29-30 km/h regardless of snow/wind
    const speedKmh = eSnow.getSpeedMs() * 3.6;
    expect(speedKmh).toBeGreaterThan(28.0);
    expect(speedKmh).toBeLessThan(31.5);
  });

  it('applies wind, wetness, and road surface drag when conditionsAffectSpeed is enabled', () => {
    const asphaltRoute = createSyntheticRoute({ grade: 0, baseElevationM: 380, surface: 'asphalt', lengthM: 10_000 });
    const cobbleRoute = createSyntheticRoute({ grade: 0.05, baseElevationM: 380, surface: 'cobblestone', lengthM: 5000 });
    const asphaltClimb = createSyntheticRoute({ grade: 0.05, baseElevationM: 380, surface: 'asphalt', lengthM: 5000 });
    const headwindWeather: WeatherState = {
      ...calmSeaWeather,
      windSpeedMs: 6,
      windFromDeg: 0,
      wetness: 0.9,
    };
    const cfg = { ...DEFAULT_RIDER_CONFIG, conditionsAffectSpeed: true };
    const eCalm = new CyclingPhysicsEngine(cfg);
    const eWind = new CyclingPhysicsEngine(cfg);
    const eAsphClimb = new CyclingPhysicsEngine(cfg);
    const eCobbleClimb = new CyclingPhysicsEngine(cfg);

    for (let i = 0; i < 90 * 60; i++) {
      eCalm.stepFixedTick({ powerW: 200, cadenceRpm: 80 }, asphaltRoute, calmSeaWeather);
      eWind.stepFixedTick({ powerW: 200, cadenceRpm: 80 }, asphaltRoute, headwindWeather);
      eAsphClimb.stepFixedTick({ powerW: 220, cadenceRpm: 80 }, asphaltClimb, calmSeaWeather);
      eCobbleClimb.stepFixedTick({ powerW: 220, cadenceRpm: 80 }, cobbleRoute, calmSeaWeather);
    }

    expect(eWind.getSpeedMs()).toBeLessThan(eCalm.getSpeedMs() * 0.8);
    expect(eWind.getTrainerSimulationTarget().headwindMs).toBeCloseTo(6, 5);
    expect(eWind.getTrainerSimulationTarget().crr).toBeGreaterThan(0.0044);
    expect(eCobbleClimb.getSpeedMs()).toBeLessThan(eAsphClimb.getSpeedMs() * 0.94);
    expect(eCobbleClimb.getTrainerSimulationTarget().crr).toBeCloseTo(0.0095, 5);
  });

  it('accelerates smoothly while coasting (0 W) down a -7% alpine descent', () => {
    const descentRoute = createSyntheticRoute({ grade: -0.07, baseElevationM: 2000, lengthM: 8000 });
    const engine = new CyclingPhysicsEngine(DEFAULT_RIDER_CONFIG);

    for (let i = 0; i < 45 * 60; i++) {
      engine.stepFixedTick({ powerW: 0, cadenceRpm: 0 }, descentRoute, calmSeaWeather);
    }

    const speedKmh = engine.getSpeedMs() * 3.6;
    expect(speedKmh).toBeGreaterThan(55);
    expect(speedKmh).toBeLessThan(85);
    expect(engine.getTelemetry(0).posture).toBe('aero_tuck');
  });

  it('applies realistic lean angle and dry-asphalt hairpin corner braking assist regardless of wetness', () => {
    // Tight 20m radius alpine hairpin (kappa = 1/20 = 0.05 rad/m)
    const hairpinRoute = createSyntheticRoute({
      grade: -0.06,
      curvature: 0.05,
      baseElevationM: 1800,
      lengthM: 3000,
    });
    const wetWeather: WeatherState = { ...calmSeaWeather, wetness: 1.0, windSpeedMs: 10 };
    const dryEngine = new CyclingPhysicsEngine({
      ...DEFAULT_RIDER_CONFIG,
      cornerBrakingAssist: true,
    });
    const wetEngine = new CyclingPhysicsEngine({
      ...DEFAULT_RIDER_CONFIG,
      cornerBrakingAssist: true,
    });
    dryEngine.reset(0, 18); // Enter at 64.8 km/h
    wetEngine.reset(0, 18);

    for (let i = 0; i < 6 * 60; i++) {
      dryEngine.stepFixedTick({ powerW: 0, cadenceRpm: 0 }, hairpinRoute, calmSeaWeather);
      wetEngine.stepFixedTick({ powerW: 0, cadenceRpm: 0 }, hairpinRoute, wetWeather);
    }

    const dryTel = dryEngine.getTelemetry(0);
    const wetTel = wetEngine.getTelemetry(0);
    // Dry asphalt mu=0.85, margin=0.72 -> safe corner speed ~ sqrt(0.85*0.72*9.81 / 0.05) ~ 10.96 m/s
    expect(dryTel.speedMs).toBeLessThan(12.5);
    expect(dryTel.leanAngleRad).toBeGreaterThan(0.15);
    expect(dryTel.leanAngleRad).toBeLessThan(0.7);
    expect(wetTel.speedMs).toBeCloseTo(dryTel.speedMs, 8);
  });

  it('is strictly deterministic across 30 Hz, 60 Hz, and 120 Hz render frame intervals', () => {
    const route = createSyntheticRoute({ grade: 0.06, baseElevationM: 1200 });
    const e30 = new CyclingPhysicsEngine(DEFAULT_RIDER_CONFIG);
    const e60 = new CyclingPhysicsEngine(DEFAULT_RIDER_CONFIG);
    const e120 = new CyclingPhysicsEngine(DEFAULT_RIDER_CONFIG);

    const durationSec = 20;
    for (let i = 0; i < durationSec * 30; i++) {
      e30.advance(1 / 30, { powerW: 240, cadenceRpm: 85 }, route, calmSeaWeather);
    }
    for (let i = 0; i < durationSec * 60; i++) {
      e60.advance(1 / 60, { powerW: 240, cadenceRpm: 85 }, route, calmSeaWeather);
    }
    for (let i = 0; i < durationSec * 120; i++) {
      e120.advance(1 / 120, { powerW: 240, cadenceRpm: 85 }, route, calmSeaWeather);
    }

    expect(e30.getDistanceM()).toBeCloseTo(e60.getDistanceM(), 6);
    expect(e120.getDistanceM()).toBeCloseTo(e60.getDistanceM(), 6);
    expect(e30.getSpeedMs()).toBeCloseTo(e60.getSpeedMs(), 6);
  });

  it('clears speed, power, and cadence on reset()', () => {
    const route = createSyntheticRoute({ grade: 0 });
    const engine = new CyclingPhysicsEngine(DEFAULT_RIDER_CONFIG);
    engine.stepFixedTick({ powerW: 250, cadenceRpm: 90 }, route, calmSeaWeather);
    expect(engine.getTelemetry(0).powerW).toBe(250);
    expect(engine.getTelemetry(0).cadenceRpm).toBe(90);

    engine.reset(100, 0);
    const tel = engine.getTelemetry(16);
    expect(tel.distanceM).toBe(100);
    expect(tel.speedMs).toBe(0);
    expect(tel.powerW).toBe(0);
    expect(tel.cadenceRpm).toBe(0);
  });
});
