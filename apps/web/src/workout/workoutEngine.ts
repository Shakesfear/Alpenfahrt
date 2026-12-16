import { getZoneForPowerFraction } from '../store/riderProfile.js';
import type { ParsedWorkout, WorkoutStep } from './zwoCodec.js';

export type WorkoutPlaybackStatus = 'idle' | 'running' | 'paused' | 'completed';
export type StepStarRating = 'pending' | 'full' | 'half' | 'none';

export interface WorkoutBannerEvent {
  id: number;
  stepIndex: number;
  title: string;
  subtitle: string;
  zone: number;
  zoneColor: string;
  targetPowerW: number;
  durationSec: number;
  isFreeRide: boolean;
  triggeredAtMs: number;
}

export interface WorkoutStateSnapshot {
  status: WorkoutPlaybackStatus;
  workout: ParsedWorkout | null;
  ftpW: number;
  intensityBiasPct: number;
  activeStepIndex: number;
  activeStep: WorkoutStep | null;
  nextStep: WorkoutStep | null;
  stepElapsedSec: number;
  stepRemainingSec: number;
  totalElapsedSec: number;
  totalRemainingSec: number;
  targetPowerFrac: number;
  targetPowerW: number;
  targetCadenceRpm: number | null;
  activeZone: number;
  activeZoneColor: string;
  isFreeRide: boolean;
  flatRoad: boolean;
  /** Live coaching message from Zwift <textevent> */
  activeTextMessage: string | null;
  /** Active section-start transition banner (visible ~4.5s at each new section) */
  sectionBanner: WorkoutBannerEvent | null;
  /** Per-step star awards earned so far */
  stepStars: StepStarRating[];
  /** Power compliance against active target: -1 too low, 0 on target, +1 too high */
  powerCompliance: -1 | 0 | 1;
  /** Estimated FTP derived if the workout contained a 20-min FreeRide test or Ramp test */
  derivedTestFtpW: number | null;
}

export interface WorkoutEngineCallbacks {
  onCountdownPip?: (secondsLeft: number, nextStep: WorkoutStep | null) => void;
  onSectionStart?: (banner: WorkoutBannerEvent, step: WorkoutStep) => void;
  onComplete?: (snapshot: WorkoutStateSnapshot) => void;
}

/**
 * Deterministic structured-workout playback state machine supporting Zwift `.zwo` blocks,
 * smooth linear ramps, intensity bias (80-120%), per-block compliance stars, <textevent> cues,
 * 5-second transition countdown pips, and automatic FTP/Ramp test estimation.
 */
export class WorkoutEngine {
  private workout: ParsedWorkout | null = null;
  private status: WorkoutPlaybackStatus = 'idle';
  private ftpW = 260;
  private intensityBiasPct = 100;
  private activeStepIndex = 0;
  private stepElapsedSec = 0;
  private stepInZoneSec = 0;
  private stepStars: StepStarRating[] = [];
  private activeTextMessage: string | null = null;
  private activeTextUntilElapsedSec = -1;
  private firedTextIndices = new Set<number>();
  private lastCountdownPipSec = -1;
  private bannerSeq = 0;
  private sectionBanner: WorkoutBannerEvent | null = null;
  private sectionBannerUntilSec = -1;
  private livePowerW = 0;

  // Test power accumulators (for 20-min FTP test or MAP Ramp test)
  private freeRidePowerSum = 0;
  private freeRidePowerSec = 0;
  private powerRing60s: number[] = [];
  private best60sPowerW = 0;
  private ringAccumSec = 0;
  private derivedTestFtpW: number | null = null;

  private readonly callbacks: WorkoutEngineCallbacks;

  constructor(callbacks: WorkoutEngineCallbacks = {}) {
    this.callbacks = callbacks;
  }

  public setFtpW(ftpW: number): void {
    this.ftpW = Math.max(80, Math.min(550, Math.round(ftpW)));
  }

  public adjustBias(deltaPct: number): number {
    this.intensityBiasPct = Math.max(80, Math.min(120, Math.round(this.intensityBiasPct + deltaPct)));
    return this.intensityBiasPct;
  }

  public setBias(pct: number): number {
    this.intensityBiasPct = Math.max(80, Math.min(120, Math.round(pct)));
    return this.intensityBiasPct;
  }

  public start(workout: ParsedWorkout, ftpW: number): WorkoutStateSnapshot {
    this.workout = workout;
    this.ftpW = Math.max(80, Math.min(550, Math.round(ftpW)));
    this.intensityBiasPct = 100;
    this.status = 'running';
    this.activeStepIndex = 0;
    this.stepElapsedSec = 0;
    this.stepInZoneSec = 0;
    this.stepStars = workout.steps.map(() => 'pending');
    this.activeTextMessage = null;
    this.activeTextUntilElapsedSec = -1;
    this.firedTextIndices.clear();
    this.lastCountdownPipSec = -1;
    this.freeRidePowerSum = 0;
    this.freeRidePowerSec = 0;
    this.powerRing60s = [];
    this.best60sPowerW = 0;
    this.ringAccumSec = 0;
    this.derivedTestFtpW = null;

    this.triggerSectionStart(0);
    return this.getSnapshot();
  }

  public pause(): void {
    if (this.status === 'running') this.status = 'paused';
  }

  public resume(): void {
    if (this.status === 'paused') this.status = 'running';
  }

  public stop(): void {
    this.status = 'idle';
    this.workout = null;
    this.sectionBanner = null;
    this.activeTextMessage = null;
  }

  public skipStep(): WorkoutStateSnapshot {
    if (!this.workout || this.status === 'idle' || this.status === 'completed') {
      return this.getSnapshot();
    }
    this.finalizeCurrentStepStar(true);
    const nextIdx = this.activeStepIndex + 1;
    if (nextIdx >= this.workout.steps.length) {
      this.finishWorkout();
    } else {
      this.enterStep(nextIdx);
    }
    return this.getSnapshot();
  }

  public prevStep(): WorkoutStateSnapshot {
    if (!this.workout || this.status === 'idle' || this.status === 'completed') {
      return this.getSnapshot();
    }
    if (this.stepElapsedSec > 5 || this.activeStepIndex === 0) {
      this.enterStep(this.activeStepIndex);
    } else {
      this.enterStep(this.activeStepIndex - 1);
    }
    return this.getSnapshot();
  }

  public tick(dtSec: number, actualPowerW: number): WorkoutStateSnapshot {
    this.livePowerW = Math.max(0, actualPowerW);
    if (!this.workout || this.status !== 'running' || dtSec <= 0) {
      return this.getSnapshot();
    }

    const safeDt = Math.min(dtSec, 1.0);
    const step = this.workout.steps[this.activeStepIndex];
    if (!step) {
      this.finishWorkout();
      return this.getSnapshot();
    }

    // Track 1 Hz 60-second rolling peak (for Ramp Test MAP eFTP) & FreeRide 20-min test average
    this.ringAccumSec += safeDt;
    if (this.ringAccumSec >= 1.0) {
      this.ringAccumSec -= 1.0;
      this.powerRing60s.push(this.livePowerW);
      if (this.powerRing60s.length > 60) this.powerRing60s.shift();
      if (this.powerRing60s.length === 60) {
        const avg60 = this.powerRing60s.reduce((a, b) => a + b, 0) / 60;
        if (avg60 > this.best60sPowerW) this.best60sPowerW = avg60;
      }
    }
    if (step.isFreeRide && step.durationSec >= 900) {
      this.freeRidePowerSum += this.livePowerW * safeDt;
      this.freeRidePowerSec += safeDt;
    }

    // Compliance tracking for stars (±10% tolerance or ±15 W minimum window)
    const targetW = this.computeCurrentTargetWatts(step);
    const tolW = Math.max(15, targetW * 0.1);
    if (step.isFreeRide || Math.abs(this.livePowerW - targetW) <= tolW) {
      this.stepInZoneSec += safeDt;
    }

    this.stepElapsedSec += safeDt;

    // Check <textevent> cues inside active block
    for (let i = 0; i < step.textEvents.length; i++) {
      if (this.firedTextIndices.has(i)) continue;
      const ev = step.textEvents[i]!;
      if (this.stepElapsedSec >= ev.timeOffsetSec) {
        this.firedTextIndices.add(i);
        this.activeTextMessage = ev.message;
        this.activeTextUntilElapsedSec = this.stepElapsedSec + 8.0;
      }
    }
    if (this.activeTextMessage && this.stepElapsedSec > this.activeTextUntilElapsedSec) {
      this.activeTextMessage = null;
    }
    if (this.sectionBanner && this.stepElapsedSec > this.sectionBannerUntilSec) {
      this.sectionBanner = null;
    }

    // Check 5..4..3..2..1 second countdown pips before next section
    const remSec = step.durationSec - this.stepElapsedSec;
    const ceilRem = Math.ceil(remSec);
    if (ceilRem >= 1 && ceilRem <= 5 && ceilRem !== this.lastCountdownPipSec) {
      this.lastCountdownPipSec = ceilRem;
      const nextStep = this.workout.steps[this.activeStepIndex + 1] ?? null;
      this.callbacks.onCountdownPip?.(ceilRem, nextStep);
    }

    // Advance step on completion
    if (this.stepElapsedSec >= step.durationSec) {
      const overflow = this.stepElapsedSec - step.durationSec;
      this.finalizeCurrentStepStar(false);
      const nextIdx = this.activeStepIndex + 1;
      if (nextIdx >= this.workout.steps.length) {
        this.finishWorkout();
      } else {
        this.enterStep(nextIdx);
        this.stepElapsedSec = Math.min(overflow, 0.25);
      }
    }

    return this.getSnapshot();
  }

  private enterStep(idx: number): void {
    this.activeStepIndex = idx;
    this.stepElapsedSec = 0;
    this.stepInZoneSec = 0;
    this.firedTextIndices.clear();
    this.activeTextMessage = null;
    this.activeTextUntilElapsedSec = -1;
    this.lastCountdownPipSec = -1;
    this.triggerSectionStart(idx);
  }

  private triggerSectionStart(idx: number): void {
    if (!this.workout) return;
    const step = this.workout.steps[idx];
    if (!step) return;

    const targetW = this.computeCurrentTargetWatts(step);
    const isRamp = Math.abs(step.powerHigh - step.powerLow) > 0.01;
    const endW = Math.round(step.powerHigh * this.ftpW * (this.intensityBiasPct / 100));
    const subtitle = step.isFreeRide
      ? `${step.label} · ERG Off · ${Math.round(step.durationSec / 60)}m ${step.durationSec % 60 ? `${step.durationSec % 60}s` : ''}`.trim()
      : isRamp
        ? `${targetW} W → ${endW} W · ${formatStepDuration(step.durationSec)}`
        : `${targetW} W (${Math.round(step.powerLow * this.intensityBiasPct)}% FTP)${step.cadenceRpm ? ` · ${step.cadenceRpm} rpm` : ''} · ${formatStepDuration(step.durationSec)}`;

    const banner: WorkoutBannerEvent = {
      id: ++this.bannerSeq,
      stepIndex: idx,
      title: `Section ${idx + 1}/${this.workout.steps.length} · ${step.label}`,
      subtitle,
      zone: step.zone,
      zoneColor: step.zoneColor,
      targetPowerW: targetW,
      durationSec: step.durationSec,
      isFreeRide: step.isFreeRide,
      triggeredAtMs: Date.now(),
    };
    this.sectionBanner = banner;
    this.sectionBannerUntilSec = 4.5;
    this.callbacks.onSectionStart?.(banner, step);
  }

  private finalizeCurrentStepStar(skipped: boolean): void {
    if (!this.workout) return;
    const step = this.workout.steps[this.activeStepIndex];
    if (!step) return;
    if (skipped && this.stepElapsedSec < step.durationSec * 0.5) {
      this.stepStars[this.activeStepIndex] = 'none';
      return;
    }
    const compliance = this.stepInZoneSec / Math.max(1, step.durationSec);
    this.stepStars[this.activeStepIndex] =
      compliance >= 0.8 ? 'full' : compliance >= 0.55 ? 'half' : 'none';
  }

  private finishWorkout(): void {
    this.status = 'completed';
    if (this.workout) {
      // Compute eFTP if this was a 20-min FTP test or Ramp test
      const lowerName = this.workout.name.toLowerCase();
      if (this.freeRidePowerSec >= 900) {
        const avg20 = this.freeRidePowerSum / this.freeRidePowerSec;
        this.derivedTestFtpW = Math.round(avg20 * 0.95);
      } else if (lowerName.includes('ramp') && this.best60sPowerW > 100) {
        this.derivedTestFtpW = Math.round(this.best60sPowerW * 0.75);
      }
    }
    const snap = this.getSnapshot();
    this.callbacks.onComplete?.(snap);
  }

  private computeCurrentTargetFrac(step: WorkoutStep): number {
    const progress = Math.max(0, Math.min(1, this.stepElapsedSec / Math.max(1, step.durationSec)));
    const rawFrac = step.powerLow + (step.powerHigh - step.powerLow) * progress;
    return rawFrac * (this.intensityBiasPct / 100);
  }

  private computeCurrentTargetWatts(step: WorkoutStep): number {
    return Math.round(Math.max(40, Math.min(1200, this.computeCurrentTargetFrac(step) * this.ftpW)));
  }

  public getSnapshot(): WorkoutStateSnapshot {
    if (!this.workout) {
      return {
        status: 'idle',
        workout: null,
        ftpW: this.ftpW,
        intensityBiasPct: this.intensityBiasPct,
        activeStepIndex: 0,
        activeStep: null,
        nextStep: null,
        stepElapsedSec: 0,
        stepRemainingSec: 0,
        totalElapsedSec: 0,
        totalRemainingSec: 0,
        targetPowerFrac: 0,
        targetPowerW: 0,
        targetCadenceRpm: null,
        activeZone: 1,
        activeZoneColor: '#94a3b8',
        isFreeRide: false,
        flatRoad: false,
        activeTextMessage: null,
        sectionBanner: null,
        stepStars: [],
        powerCompliance: 0,
        derivedTestFtpW: null,
      };
    }

    const step =
      this.status === 'completed'
        ? this.workout.steps[this.workout.steps.length - 1] ?? null
        : this.workout.steps[this.activeStepIndex] ?? null;
    const nextStep =
      this.status === 'completed'
        ? null
        : this.workout.steps[this.activeStepIndex + 1] ?? null;

    const totalElapsedSec =
      this.status === 'completed'
        ? this.workout.totalDurationSec
        : (step?.startSec ?? 0) + this.stepElapsedSec;
    const totalRemainingSec = Math.max(0, this.workout.totalDurationSec - totalElapsedSec);
    const stepRemainingSec =
      this.status === 'completed' || !step
        ? 0
        : Math.max(0, step.durationSec - this.stepElapsedSec);

    const targetFrac = step ? this.computeCurrentTargetFrac(step) : 0;
    const targetW = step ? this.computeCurrentTargetWatts(step) : 0;
    const z = step
      ? step.isFreeRide
        ? { zone: 2, color: '#38bdf8' }
        : getZoneForPowerFraction(targetFrac)
      : { zone: 1, color: '#94a3b8' };

    const tolW = Math.max(12, targetW * 0.08);
    let powerCompliance: -1 | 0 | 1 = 0;
    if (step && !step.isFreeRide && this.status === 'running') {
      if (this.livePowerW < targetW - tolW) powerCompliance = -1;
      else if (this.livePowerW > targetW + tolW) powerCompliance = 1;
    }

    return {
      status: this.status,
      workout: this.workout,
      ftpW: this.ftpW,
      intensityBiasPct: this.intensityBiasPct,
      activeStepIndex: this.activeStepIndex,
      activeStep: step,
      nextStep,
      stepElapsedSec: this.stepElapsedSec,
      stepRemainingSec,
      totalElapsedSec,
      totalRemainingSec,
      targetPowerFrac: targetFrac,
      targetPowerW: targetW,
      targetCadenceRpm: step?.cadenceRpm ?? null,
      activeZone: z.zone,
      activeZoneColor: z.color,
      isFreeRide: step?.isFreeRide ?? false,
      flatRoad: step?.flatRoad ?? false,
      activeTextMessage: this.activeTextMessage,
      sectionBanner: this.sectionBanner,
      stepStars: [...this.stepStars],
      powerCompliance,
      derivedTestFtpW: this.derivedTestFtpW,
    };
  }
}

function formatStepDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r === 0 ? `${m}m` : `${m}m ${r}s`;
}
