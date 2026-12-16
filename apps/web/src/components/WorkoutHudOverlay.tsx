import React from 'react';
import type { WorkoutStep } from '../workout/zwoCodec.js';
import type { WorkoutStateSnapshot } from '../workout/workoutEngine.js';

interface WorkoutHudOverlayProps {
  snapshot: WorkoutStateSnapshot;
  livePowerW: number;
  liveCadenceRpm: number;
  ergModeEnabled: boolean;
  ergPausedForLowCadence: boolean;
  trainerConnected: boolean;
  onTogglePause: () => void;
  onPrevStep: () => void;
  onSkipStep: () => void;
  onAdjustBias: (deltaPct: number) => void;
  onResetBias: () => void;
  onToggleErg: () => void;
  onStopWorkout: () => void;
}

function formatClock(sec: number, forceHours = false): string {
  const s = Math.max(0, Math.ceil(sec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0 || forceHours) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function renderWorkoutProfileSvg(
  steps: WorkoutStep[],
  totalDurationSec: number,
  options?: {
    width?: number;
    height?: number;
    activeStepIndex?: number;
    totalElapsedSec?: number;
    biasMultiplier?: number;
  },
): React.ReactElement {
  const width = options?.width ?? 560;
  const height = options?.height ?? 56;
  const totalDur = Math.max(1, totalDurationSec);
  const bias = options?.biasMultiplier ?? 1.0;

  let maxFrac = 1.2;
  for (const s of steps) {
    maxFrac = Math.max(maxFrac, s.powerLow * bias, s.powerHigh * bias);
  }
  maxFrac = Math.min(2.2, Math.max(1.15, maxFrac * 1.08));

  const yFor = (frac: number) => {
    const norm = Math.max(0.08, Math.min(1, (frac * bias) / maxFrac));
    return height - norm * (height - 6) - 2;
  };

  const ftpY = yFor(1.0);
  const playheadX =
    options?.totalElapsedSec !== undefined
      ? Math.max(0, Math.min(width, (options.totalElapsedSec / totalDur) * width))
      : null;

  return (
    <svg
      className="workout-profile-svg"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-label="Structured workout power profile"
    >
      {/* 100% FTP reference line */}
      <line
        x1={0}
        y1={ftpY}
        x2={width}
        y2={ftpY}
        stroke="rgba(248, 250, 252, 0.22)"
        strokeWidth={1}
        strokeDasharray="4 4"
      />

      {steps.map((step, idx) => {
        const x1 = (step.startSec / totalDur) * width;
        const x2 = ((step.startSec + step.durationSec) / totalDur) * width;
        const y1 = step.isFreeRide ? yFor(0.75) : yFor(step.powerLow);
        const y2 = step.isFreeRide ? yFor(0.75) : yFor(step.powerHigh);
        const isActive = options?.activeStepIndex === idx;
        const isPast = options?.activeStepIndex !== undefined && idx < options.activeStepIndex;
        const gap = Math.min(1.2, (x2 - x1) * 0.15);
        const px2 = Math.max(x1 + 1, x2 - gap);

        const points = `${x1.toFixed(1)},${height} ${x1.toFixed(1)},${y1.toFixed(1)} ${px2.toFixed(1)},${y2.toFixed(1)} ${px2.toFixed(1)},${height}`;
        return (
          <polygon
            key={step.index}
            points={points}
            fill={step.isFreeRide ? '#cbd5e1' : step.zoneColor}
            fillOpacity={isActive ? 0.96 : isPast ? 0.34 : 0.72}
            stroke={isActive ? '#ffffff' : 'rgba(15, 23, 42, 0.5)'}
            strokeWidth={isActive ? 1.4 : 0.6}
          />
        );
      })}

      {playheadX !== null && (
        <line
          x1={playheadX}
          y1={0}
          x2={playheadX}
          y2={height}
          stroke="#ffffff"
          strokeWidth={2}
        />
      )}
    </svg>
  );
}

export const WorkoutHudOverlay: React.FC<WorkoutHudOverlayProps> = ({
  snapshot,
  livePowerW,
  liveCadenceRpm,
  ergModeEnabled,
  ergPausedForLowCadence,
  trainerConnected,
  onTogglePause,
  onPrevStep,
  onSkipStep,
  onAdjustBias,
  onResetBias,
  onToggleErg,
  onStopWorkout,
}) => {
  if (!snapshot.workout || snapshot.status === 'idle') return null;

  const { workout, activeStep, nextStep } = snapshot;
  const isFinal10s = snapshot.status === 'running' && snapshot.stepRemainingSec <= 10 && snapshot.stepRemainingSec > 0;
  const isFinal5s = snapshot.status === 'running' && snapshot.stepRemainingSec <= 5 && snapshot.stepRemainingSec > 0;
  const blockPct = activeStep
    ? Math.max(0, Math.min(100, (snapshot.stepElapsedSec / Math.max(1, activeStep.durationSec)) * 100))
    : 100;
  const totalPct = Math.max(
    0,
    Math.min(100, (snapshot.totalElapsedSec / Math.max(1, workout.totalDurationSec)) * 100),
  );

  const deltaW = Math.round(livePowerW - snapshot.targetPowerW);
  const earnedStars = snapshot.stepStars.filter((s) => s === 'full').length;
  const halfStars = snapshot.stepStars.filter((s) => s === 'half').length;
  const nextTargetW = nextStep
    ? Math.round(nextStep.powerLow * snapshot.ftpW * (snapshot.intensityBiasPct / 100))
    : null;

  return (
    <>
      {/* Subtle colored screen-edge pulse when a new workout section begins */}
      {snapshot.sectionBanner && (
        <div
          key={`edge-${snapshot.sectionBanner.id}`}
          className="workout-edge-pulse"
          style={{ borderColor: snapshot.sectionBanner.zoneColor }}
          aria-hidden="true"
        />
      )}

      {/* Prominent New Section Start Banner (4.5s) */}
      {snapshot.sectionBanner && (
        <div
          key={`banner-${snapshot.sectionBanner.id}`}
          className="workout-section-banner glass-panel"
          style={{ borderTopColor: snapshot.sectionBanner.zoneColor }}
          role="status"
          aria-live="polite"
        >
          <div className="workout-banner-kicker" style={{ color: snapshot.sectionBanner.zoneColor }}>
            NEW WORKOUT SECTION · STEP {snapshot.sectionBanner.stepIndex + 1} / {workout.steps.length}
          </div>
          <div className="workout-banner-title">{snapshot.sectionBanner.title}</div>
          <div className="workout-banner-meta">
            <span>{snapshot.sectionBanner.subtitle}</span>
            <span>·</span>
            <span>{formatClock(snapshot.sectionBanner.durationSec)}</span>
          </div>
        </div>
      )}

      {/* Main Zwift-Style Top-Center Workout HUD */}
      <section className="workout-hud glass-panel" aria-label="Active Workout HUD">
        <div className="workout-hud-top">
          <div className="workout-hud-identity">
            <span
              className="workout-zone-pill"
              style={{ background: snapshot.isFreeRide ? '#64748b' : snapshot.activeZoneColor }}
            >
              {snapshot.isFreeRide ? 'FREE' : `Z${snapshot.activeZone}`}
            </span>
            <div className="workout-hud-titles">
              <div className="workout-hud-name">
                {workout.name}
                <span className="workout-step-counter">
                  Step {Math.min(snapshot.activeStepIndex + 1, workout.steps.length)}/{workout.steps.length}
                </span>
              </div>
              <div className="workout-hud-step-label">
                {snapshot.status === 'completed'
                  ? 'Workout Complete!'
                  : activeStep?.label ?? 'Structured Block'}
                {snapshot.status === 'paused' && <span className="workout-paused-tag">PAUSED</span>}
              </div>
            </div>
          </div>

          <div className="workout-hud-badges">
            <button
              type="button"
              className={`workout-erg-pill ${ergModeEnabled && !snapshot.isFreeRide ? 'is-erg' : 'is-sim'}`}
              onClick={onToggleErg}
              title="Toggle ERG Mode (locks trainer power to workout target)"
            >
              {snapshot.isFreeRide
                ? 'SIM · FREE RIDE'
                : ergModeEnabled
                  ? trainerConnected
                    ? 'ERG LOCKED'
                    : 'VIRTUAL ERG'
                  : 'SIM MODE'}
            </button>
            <div className="workout-stars-pill" title="Compliance stars earned">
              ★ {earnedStars + halfStars * 0.5}/{workout.steps.length}
            </div>
          </div>
        </div>

        {/* ERG Spiral-of-Death Protection Banner */}
        {ergPausedForLowCadence && ergModeEnabled && !snapshot.isFreeRide && (
          <div className="workout-erg-guard-alert">
            ERG RESISTANCE EASED (LOW CADENCE) — Spin back above 55 rpm to resume {snapshot.targetPowerW} W target
          </div>
        )}

        {/* Primary Telemetry + Dual Countdowns Row */}
        <div className="workout-hud-metrics">
          {/* Target Power & Live Compliance */}
          <div className="workout-metric-box workout-target-box">
            <div className="workout-metric-kicker">
              TARGET POWER
              {snapshot.intensityBiasPct !== 100 && (
                <span className="workout-bias-chip">{snapshot.intensityBiasPct}%</span>
              )}
            </div>
            <div className="workout-target-readout">
              <span className="workout-target-watts" style={{ color: snapshot.activeZoneColor }}>
                {snapshot.isFreeRide ? 'FREE' : `${snapshot.targetPowerW} W`}
              </span>
              {!snapshot.isFreeRide && (
                <span className="workout-target-pct">
                  {Math.round(snapshot.targetPowerFrac * 100)}% FTP
                </span>
              )}
            </div>
            <div className="workout-compliance-row">
              {snapshot.isFreeRide ? (
                <span className="comp-ok">Ride at own pace · Live {Math.round(livePowerW)} W</span>
              ) : snapshot.powerCompliance === 0 ? (
                <span className="comp-ok">✓ On Target ({Math.round(livePowerW)} W)</span>
              ) : snapshot.powerCompliance < 0 ? (
                <span className="comp-low">▲ +{Math.abs(deltaW)} W needed ({Math.round(livePowerW)} W)</span>
              ) : (
                <span className="comp-high">▼ Ease -{Math.abs(deltaW)} W ({Math.round(livePowerW)} W)</span>
              )}
              {snapshot.targetCadenceRpm && (
                <span className="workout-cad-target">
                  · Cad {Math.round(liveCadenceRpm)} / <strong>{snapshot.targetCadenceRpm} rpm</strong>
                </span>
              )}
            </div>
          </div>

          {/* Countdown 1: Active Section Remaining */}
          <div className={`workout-metric-box workout-countdown-box ${isFinal5s ? 'is-final-5s' : isFinal10s ? 'is-final-10s' : ''}`}>
            <div className="workout-metric-kicker">SECTION REMAINING</div>
            <div className="workout-countdown-big">{formatClock(snapshot.stepRemainingSec)}</div>
            <div className="workout-progress-track">
              <div
                className="workout-progress-fill"
                style={{
                  width: `${blockPct.toFixed(1)}%`,
                  background: snapshot.isFreeRide ? '#94a3b8' : snapshot.activeZoneColor,
                }}
              />
            </div>
          </div>

          {/* Countdown 2: Total Workout Remaining */}
          <div className="workout-metric-box workout-countdown-box">
            <div className="workout-metric-kicker">WORKOUT REMAINING</div>
            <div className="workout-countdown-big workout-countdown-total">
              {formatClock(snapshot.totalRemainingSec, workout.totalDurationSec >= 3600)}
            </div>
            <div className="workout-progress-track">
              <div
                className="workout-progress-fill"
                style={{ width: `${totalPct.toFixed(1)}%`, background: '#38bdf8' }}
              />
            </div>
          </div>

          {/* Up Next Preview Pill */}
          <div className={`workout-metric-box workout-next-box ${isFinal10s ? 'is-upcoming-alert' : ''}`}>
            <div className="workout-metric-kicker">
              {isFinal5s ? `NEXT IN ${Math.ceil(snapshot.stepRemainingSec)}…` : 'UP NEXT'}
            </div>
            {nextStep ? (
              <>
                <div className="workout-next-title">
                  <span
                    className="workout-next-dot"
                    style={{ background: nextStep.isFreeRide ? '#94a3b8' : nextStep.zoneColor }}
                  />
                  <span>{nextStep.label}</span>
                </div>
                <div className="workout-next-sub">
                  {nextStep.isFreeRide ? 'Free Ride' : `${nextTargetW} W (Z${nextStep.zone})`} ·{' '}
                  {formatClock(nextStep.durationSec)}
                </div>
              </>
            ) : (
              <div className="workout-next-title">Finish Line · Cooldown Complete</div>
            )}
          </div>
        </div>

        {/* Zwift-Style Colored Block & Ramp Profile Strip */}
        <div className="workout-profile-wrap">
          {renderWorkoutProfileSvg(workout.steps, workout.totalDurationSec, {
            width: 680,
            height: 46,
            activeStepIndex: snapshot.activeStepIndex,
            totalElapsedSec: snapshot.totalElapsedSec,
            biasMultiplier: snapshot.intensityBiasPct / 100,
          })}
        </div>

        {/* Controls Footer: Bias + Transport */}
        <div className="workout-hud-controls">
          <div className="workout-bias-group" title="Adjust workout intensity bias (80% – 120%)">
            <span className="workout-ctrl-label">BIAS</span>
            <button type="button" className="wk-btn" onClick={() => onAdjustBias(-5)}>
              -5%
            </button>
            <button type="button" className="wk-btn" onClick={() => onAdjustBias(-1)}>
              -1%
            </button>
            <button type="button" className="wk-btn wk-btn-val" onClick={onResetBias}>
              {snapshot.intensityBiasPct}%
            </button>
            <button type="button" className="wk-btn" onClick={() => onAdjustBias(1)}>
              +1%
            </button>
            <button type="button" className="wk-btn" onClick={() => onAdjustBias(5)}>
              +5%
            </button>
          </div>

          <div className="workout-transport-group">
            <button type="button" className="wk-btn" onClick={onPrevStep} title="Restart / Previous Section">
              ⏮ Prev
            </button>
            <button type="button" className="wk-btn wk-btn-primary" onClick={onTogglePause}>
              {snapshot.status === 'paused' ? '▶ Resume' : '⏸ Pause'}
            </button>
            <button type="button" className="wk-btn" onClick={onSkipStep} title="Skip to Next Section">
              Next ⏭
            </button>
            <button type="button" className="wk-btn wk-btn-danger" onClick={onStopWorkout}>
              ✕ End
            </button>
          </div>
        </div>
      </section>

      {/* Zwift <textevent> Coaching Toast */}
      {snapshot.activeTextMessage && (
        <div className="workout-textevent-toast glass-panel" role="status">
          <span className="workout-coach-badge">COACH</span>
          <span>{snapshot.activeTextMessage}</span>
        </div>
      )}
    </>
  );
};
