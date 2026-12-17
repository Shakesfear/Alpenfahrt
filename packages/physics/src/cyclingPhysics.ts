import { sampleRouteAtDistance } from '@swiss-cycling/geo';
import {
  DEFAULT_RIDER_CONFIG,
  DEFAULT_WEATHER_STATE,
  GRAVITY_MS2,
  SURFACE_CRR,
  SURFACE_GRIP_MU,
  type PostureType,
  type RiderConfig,
  type RoutePackage,
  type RouteStation,
  type SurfaceType,
  type TelemetryFrame,
  type WeatherState,
} from '@swiss-cycling/shared';
import { computeAirDensity, projectWindVector, type ProjectedWind } from './atmosphere.js';

/** Fixed ISA sea-level reference so weather presets/rain/temperature remain purely visual. */
const STANDARD_ISA_WEATHER: WeatherState = {
  ...DEFAULT_WEATHER_STATE,
  temperatureC: 15,
  referenceElevationM: 0,
  seaLevelPressureHpa: 1013.25,
  humidityPct: 0,
  windSpeedMs: 0,
  precipitationMmH: 0,
  wetness: 0,
};

export const FIXED_PHYSICS_DT = 1 / 60;
const MAX_FRAME_DT = 0.1; // Prevent spiral-of-death when tab is backgrounded
const MAX_STATIC_DRIVE_FORCE_N = 220; // Peak seated/standing tire thrust from standstill
const MAX_LEAN_ANGLE_RAD = 0.68; // ~39 deg maximum realistic road bike lean
const CORNER_LOOKAHEAD_M = 35;
const CORNER_SAFETY_MARGIN = 0.72; // Use 72% of peak tire grip mu for comfortable corner assist

export interface PhysicsStepInput {
  /** Instantaneous crank power from Tacx NEO Bike or Virtual Trainer (Watts) */
  powerW: number;
  /** Cadence (RPM) */
  cadenceRpm: number;
  /** Optional heart rate (BPM) */
  heartRateBpm?: number | null;
  /** Manual braking intensity [0..1] */
  brake?: number;
  /** Optional manual aerodynamic posture override */
  postureOverride?: PostureType | null;
}

export interface TrainerSimulationTarget {
  /** True road grade (fraction, e.g., 0.08 = +8%) */
  rawGrade: number;
  /** Grade scaled by rider's trainerDifficulty setting */
  effectiveGrade: number;
  /** Projected headwind (m/s) */
  headwindMs: number;
  /** Active rolling resistance coefficient */
  crr: number;
  /** Effective aerodynamic drag coefficient cw = 0.5 * rho * CdA (kg/m) */
  cw: number;
  /** Active road surface (drives Tacx NEO Road Feel) */
  surface: SurfaceType;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function getEffectiveCrr(surface: SurfaceType, wetness: number): number {
  const table = SURFACE_CRR[surface];
  return lerp(table.dry, table.wet, Math.max(0, Math.min(1, wetness)));
}

function getEffectiveGripMu(surface: SurfaceType, wetness: number): number {
  const table = SURFACE_GRIP_MU[surface];
  return lerp(table.dry, table.wet, Math.max(0, Math.min(1, wetness)));
}

function getCdaForPosture(config: RiderConfig, posture: PostureType): number {
  switch (posture) {
    case 'drops':
      return config.cdaDrops;
    case 'climbing':
      return config.cdaClimbing;
    case 'aero_tuck':
      return config.cdaAeroTuck;
    case 'hoods':
    default:
      return config.cdaHoods;
  }
}

/**
 * Deterministic 60 Hz cycling physics engine implementing Martin et al. (1998) power balance
 * with alpine barometric air density, vector wind projection, rotational wheel inertia,
 * corner lean dynamics, and wet-descent hairpin braking assist.
 *
 * Designed for zero heap allocations inside the hot simulation loop.
 */
export class CyclingPhysicsEngine {
  private config: RiderConfig;

  // Dynamic state
  private distanceM = 0;
  private speedMs = 0;
  private accelerationMs2 = 0;
  private leanAngleRad = 0;
  private posture: PostureType = 'hoods';
  private airDensityKgM3 = 1.225;
  private isCornerBraking = false;
  private accumulatorSec = 0;
  private totalSimulatedSec = 0;
  private lastPowerW = 0;
  private lastCadenceRpm = 0;
  private lastHeartRateBpm: number | null = null;
  private lastCrr = SURFACE_CRR.asphalt.dry;
  private lastCw = 0.5 * 1.225 * DEFAULT_RIDER_CONFIG.cdaHoods;

  // Reusable zero-alloc scratch buffers
  private readonly stationScratch: RouteStation = {
    distanceM: 0,
    lat: 0,
    lon: 0,
    east: 0,
    north: 0,
    elevationM: 0,
    grade: 0,
    curvature: 0,
    headingRad: 0,
    roadWidthM: 6,
    surface: 'asphalt',
    structure: 'normal',
  };
  private readonly lookaheadScratch: RouteStation = {
    ...this.stationScratch,
  };
  private readonly windScratch: ProjectedWind = {
    headwindMs: 0,
    crosswindMs: 0,
  };

  constructor(config: Partial<RiderConfig> = {}) {
    this.config = { ...DEFAULT_RIDER_CONFIG, ...config };
  }

  public updateConfig(patch: Partial<RiderConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  public getConfig(): Readonly<RiderConfig> {
    return this.config;
  }

  public reset(startDistanceM = 0, initialSpeedMs = 0): void {
    this.distanceM = Math.max(0, startDistanceM);
    this.speedMs = Math.max(0, initialSpeedMs);
    this.accelerationMs2 = 0;
    this.leanAngleRad = 0;
    this.posture = 'hoods';
    this.isCornerBraking = false;
    this.accumulatorSec = 0;
    this.totalSimulatedSec = 0;
    this.lastPowerW = 0;
    this.lastCadenceRpm = 0;
  }

  public getDistanceM(): number {
    return this.distanceM;
  }

  public getSpeedMs(): number {
    return this.speedMs;
  }

  public getSimulatedTimeSec(): number {
    return this.totalSimulatedSec;
  }

  /**
   * Advance the simulation by an arbitrary render frame delta (`frameDtSec`).
   * Executes exact 60 Hz fixed ticks for deterministic results regardless of display refresh rate.
   * Returns the number of fixed physics sub-steps executed.
   */
  public advance(
    frameDtSec: number,
    input: PhysicsStepInput,
    route: RoutePackage,
    weather: WeatherState,
  ): number {
    const clampedDt = Math.max(0, Math.min(MAX_FRAME_DT, frameDtSec));
    this.accumulatorSec += clampedDt;

    let steps = 0;
    while (this.accumulatorSec >= FIXED_PHYSICS_DT - 1e-12) {
      this.stepFixedTick(input, route, weather);
      this.accumulatorSec -= FIXED_PHYSICS_DT;
      this.totalSimulatedSec += FIXED_PHYSICS_DT;
      steps++;
    }
    return steps;
  }

  /**
   * Execute exactly one deterministic 1/60 s physics step.
   */
  public stepFixedTick(
    input: PhysicsStepInput,
    route: RoutePackage,
    weather: WeatherState,
  ): void {
    const st = sampleRouteAtDistance(route, this.distanceM, this.stationScratch);

    const powerW = Math.max(0, input.powerW);
    const cadenceRpm = Math.max(0, input.cadenceRpm);
    const manualBrake = Math.max(0, Math.min(1, input.brake ?? 0));

    this.lastPowerW = powerW;
    this.lastCadenceRpm = cadenceRpm;
    this.lastHeartRateBpm = input.heartRateBpm ?? null;

    // 1. Environmental state: by default (conditionsAffectSpeed = false), weather and road surface
    // are purely visual so speed stays calibrated to mass/CdA, power, grade, and elevation.
    // When enabled, apply rain/snow wetness, surface Crr/grip, barometric weather, and vector wind.
    const applyConditions = Boolean(this.config.conditionsAffectSpeed);
    const localWetness =
      !applyConditions || st.structure === 'tunnel' || st.structure === 'gallery'
        ? 0
        : weather.wetness;
    const crr = applyConditions
      ? getEffectiveCrr(st.surface, localWetness)
      : SURFACE_CRR.asphalt.dry;
    const mu = applyConditions
      ? getEffectiveGripMu(st.surface, localWetness)
      : SURFACE_GRIP_MU.asphalt.dry;
    const rho = computeAirDensity(st.elevationM, applyConditions ? weather : STANDARD_ISA_WEATHER);
    let wind: ProjectedWind;
    if (applyConditions) {
      wind = projectWindVector(
        weather.windSpeedMs,
        weather.windFromDeg,
        st.headingRad,
        st.structure,
        this.windScratch,
      );
    } else {
      this.windScratch.headwindMs = 0;
      this.windScratch.crosswindMs = 0;
      wind = this.windScratch;
    }

    this.airDensityKgM3 = rho;
    this.lastCrr = crr;

    // 2. Determine cyclist aerodynamic posture
    if (input.postureOverride) {
      this.posture = input.postureOverride;
    } else if (this.speedMs > 13.5 && st.grade < -0.025 && powerW < 60) {
      this.posture = 'aero_tuck';
    } else if (st.grade > 0.085 && this.speedMs < 4.5 && powerW > 220) {
      this.posture = 'climbing';
    } else if (this.speedMs > 10.5) {
      this.posture = 'drops';
    } else {
      this.posture = 'hoods';
    }

    const cda = getCdaForPosture(this.config, this.posture);
    const cw = 0.5 * rho * cda;
    this.lastCw = cw;

    // 3. Forces along road tangent
    const totalMass = this.config.riderMassKg + this.config.bikeMassKg;
    const effectiveMass =
      totalMass +
      this.config.wheelInertiaKgM2 / (this.config.wheelRadiusM * this.config.wheelRadiusM);

    const theta = Math.atan(st.grade);
    const sinTheta = Math.sin(theta);
    const cosTheta = Math.cos(theta);

    // Gravitational force (+ resists climbing, - assists descending)
    const fGravity = totalMass * GRAVITY_MS2 * sinTheta;

    // Rolling resistance (always opposes motion)
    const fRolling = this.speedMs > 0.001 || powerW > 0 ? crr * totalMass * GRAVITY_MS2 * cosTheta : 0;

    // Aerodynamic drag: 0.5 * rho * CdA * (v + v_headwind) * |v + v_headwind|
    const vAir = this.speedMs + wind.headwindMs;
    const fAero = cw * vAir * Math.abs(vAir);

    // Drivetrain propulsive force (capped at low speed to avoid P/0 singularity)
    const wheelPower = powerW * this.config.drivetrainEfficiency;
    const fDrive =
      wheelPower > 0
        ? Math.min(wheelPower / Math.max(this.speedMs, 0.5), MAX_STATIC_DRIVE_FORCE_N)
        : 0;

    // 4. Optional realistic corner braking assist (current + lookahead curvature)
    let cornerBrake = 0;
    this.isCornerBraking = false;
    if (this.config.cornerBrakingAssist && this.speedMs > 4.0) {
      const lookaheadDist = Math.min(route.totalDistanceM, this.distanceM + CORNER_LOOKAHEAD_M);
      const ahead = sampleRouteAtDistance(route, lookaheadDist, this.lookaheadScratch);
      const maxAbsCurv = Math.max(Math.abs(st.curvature), Math.abs(ahead.curvature));

      if (maxAbsCurv > 1e-4) {
        const safeCornerSpeed = Math.sqrt(
          (mu * CORNER_SAFETY_MARGIN * GRAVITY_MS2) / maxAbsCurv,
        );
        if (this.speedMs > safeCornerSpeed) {
          const excess = this.speedMs - safeCornerSpeed;
          cornerBrake = Math.min(0.85, excess * 0.25);
          this.isCornerBraking = true;
        }
      }
    }

    const totalBrake = Math.max(manualBrake, cornerBrake);
    const maxBrakeForce = 0.7 * mu * totalMass * GRAVITY_MS2 * cosTheta;
    const fBrake = this.speedMs > 0.01 ? totalBrake * maxBrakeForce : 0;

    // 5. Net acceleration & semi-implicit Euler integration
    const fNet = fDrive - fGravity - fRolling - fAero - fBrake;
    let accel = fNet / effectiveMass;

    // Prevent rolling backward on a climb from standstill
    let nextSpeed = this.speedMs + accel * FIXED_PHYSICS_DT;
    if (nextSpeed < 0) {
      nextSpeed = 0;
      accel = -this.speedMs / FIXED_PHYSICS_DT;
    }

    this.accelerationMs2 = accel;
    this.speedMs = nextSpeed;
    this.distanceM = Math.min(
      route.totalDistanceM,
      this.distanceM + this.speedMs * FIXED_PHYSICS_DT,
    );

    // 6. Curvature-driven realistic corner lean angle (first-order damped)
    const rawLean = Math.atan((this.speedMs * this.speedMs * st.curvature) / GRAVITY_MS2);
    const targetLean = Math.max(-MAX_LEAN_ANGLE_RAD, Math.min(MAX_LEAN_ANGLE_RAD, rawLean));
    const leanAlpha = 1 - Math.exp(-FIXED_PHYSICS_DT / 0.22);
    this.leanAngleRad += (targetLean - this.leanAngleRad) * leanAlpha;
  }

  /**
   * Populate a live telemetry snapshot for HUD, recording, and camera rig.
   */
  public getTelemetry(timestampMs: number, out?: TelemetryFrame): TelemetryFrame {
    const st = this.stationScratch;
    const target: TelemetryFrame = out ?? ({} as TelemetryFrame);
    target.timestampMs = timestampMs;
    target.distanceM = this.distanceM;
    target.speedMs = this.speedMs;
    target.accelerationMs2 = this.accelerationMs2;
    target.powerW = this.lastPowerW;
    target.cadenceRpm = this.lastCadenceRpm;
    target.heartRateBpm = this.lastHeartRateBpm;
    target.grade = st.grade;
    target.elevationM = st.elevationM;
    target.headingRad = st.headingRad;
    target.curvature = st.curvature;
    target.leanAngleRad = this.leanAngleRad;
    target.surface = st.surface;
    target.structure = st.structure;
    target.posture = this.posture;
    target.airDensityKgM3 = this.airDensityKgM3;
    target.headwindMs = this.windScratch.headwindMs;
    target.crosswindMs = this.windScratch.crosswindMs;
    target.isCornerBraking = this.isCornerBraking;
    return target;
  }

  /**
   * Compute the current smart-trainer simulation parameters to transmit over BLE FTMS / Tacx FE-C.
   */
  public getTrainerSimulationTarget(): TrainerSimulationTarget {
    const rawGrade = this.stationScratch.grade;
    return {
      rawGrade,
      effectiveGrade: rawGrade * this.config.trainerDifficulty,
      headwindMs: this.windScratch.headwindMs,
      crr: this.lastCrr,
      cw: this.lastCw,
      surface: this.stationScratch.surface,
    };
  }
}
