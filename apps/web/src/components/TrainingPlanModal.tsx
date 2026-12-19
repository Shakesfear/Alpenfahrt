import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { RiderProfile } from '../store/riderProfile.js';
import { parseZwoXml, type ParsedWorkout } from '../workout/zwoCodec.js';
import { renderWorkoutProfileSvg } from './WorkoutHudOverlay.js';

interface PmcDailyPoint {
  date: string;
  tss: number;
  ctl: number;
  atl: number;
  tsb: number;
  durationHours: number;
  rideCount: number;
}

interface PowerDurationPoint {
  durationSec: number;
  label: string;
  watts: number;
  wattsPerKg: number;
  sourceRideId?: string | null;
  sourceDate?: string | null;
}

interface ZoneDistributionBucket {
  label: string;
  minutes: number;
  percent: number;
  color: string;
}

interface FitnessTrendPoint {
  date: string;
  rideId: string;
  rideName: string;
  vo2MaxRaw?: number | null;
  vo2MaxSmoothed?: number | null;
  vo2MaxMethod?: string | null;
  estimatedFtpW?: number | null;
  efficiencyFactor?: number | null;
  ctl: number;
  atl: number;
  tsb: number;
}

interface TrainingAnalyticsReport {
  windowDays: number;
  totalRides: number;
  powerRides: number;
  hrOnlyRides: number;
  totalHours: number;
  totalDistanceKm: number;
  totalAscentM: number;
  totalTss: number;
  avgWeeklyHours28d: number;
  avgWeeklyTss28d: number;
  currentCtl: number;
  currentAtl: number;
  currentTsb: number;
  acwr: number;
  rampRate4Wk: number;
  consistencyPct: number;
  isColdStart: boolean;
  configuredFtpW: number;
  estimatedFtpW?: number | null;
  ftpDelta30dW?: number | null;
  ftpWkg: number;
  cogganCategory: string;
  criticalPowerW?: number | null;
  wPrimeKj?: number | null;
  currentVo2Max?: number | null;
  vo2MaxDelta30d?: number | null;
  vo2MaxClassification: string;
  fitnessTrendLabel: string;
  fitnessDelta28d: number;
  fatigueScore: number;
  fatigueLabel: string;
  recent48hTss: number;
  trainingReadinessScore: number;
  trainingReadinessLabel: string;
  trainingReadinessAdvice: string;
  latestEfficiencyFactor?: number | null;
  efficiencyFactorDelta30d?: number | null;
  avgAerobicDecouplingPct?: number | null;
  fractionalUtilizationPct?: number | null;
  avgVariabilityIndex?: number | null;
  avgIntensityFactor?: number | null;
  avgCadenceRpm?: number | null;
  observedMaxHrBpm?: number | null;
  totalWorkKj: number;
  last7dHours: number;
  last7dTss: number;
  trainingMonotony7d: number;
  trainingStrain7d: number;
  daysSinceLastRide?: number | null;
  activeDaysLast28d: number;
  longestRideKm: number;
  longestRideHours: number;
  biggestTssRide: number;
  executiveSummaryParagraphs: string[];
  analysisInsights: string[];
  fitnessTrend: FitnessTrendPoint[];
  phenotype: string;
  primaryLimiter: string;
  intensityDiagnosis: string;
  pmcHistory: PmcDailyPoint[];
  powerCurve: PowerDurationPoint[];
  seilerZones: ZoneDistributionBucket[];
  cogganZones: ZoneDistributionBucket[];
}

interface TrainingPlanSession {
  id: string;
  weekNumber: number;
  dayIndex: number;
  dateIso: string;
  dayLabel: string;
  title: string;
  sessionType: string;
  zoneFocus: string;
  zoneColor: string;
  durationMin: number;
  targetTss: number;
  targetIf: number;
  rationale: string;
  recommendedRouteId: string;
  recommendedRouteName: string;
  zwoXml?: string | null;
  completed: boolean;
  completedRideId?: string | null;
}

interface TrainingPlanWeek {
  weekNumber: number;
  phase: string;
  startDateIso: string;
  plannedHours: number;
  plannedTss: number;
  projectedCtl: number;
  projectedAtl: number;
  projectedTsb: number;
  focusSummary: string;
  sessions: TrainingPlanSession[];
}

interface TrainingPlan {
  id: string;
  title: string;
  goal: string;
  goalLabel: string;
  methodology: string;
  mesocyclePattern: string;
  hoursPerWeek: number;
  totalWeeks: number;
  baselineCtl: number;
  baselineAtl: number;
  baselineTsb: number;
  baselineFtpW: number;
  projectedPeakCtl: number;
  projectedEventTsb: number;
  targetRampRate: number;
  scientificRationale: string;
  guardrailNotes: string[];
  createdAtUnixMs: number;
  weeks: TrainingPlanWeek[];
  projectedPmc: PmcDailyPoint[];
}

export interface StravaStatusDto {
  configured: boolean;
  connected: boolean;
  clientId: string;
  hasClientSecret: boolean;
  athleteId?: number | null;
  athleteName?: string | null;
  athleteWeightKg?: number | null;
  athleteFtpW?: number | null;
  athleteSex?: string | null;
  autoUpload: boolean;
  lastSyncAtUnixMs?: number | null;
  syncedRideCount: number;
  rateLimitShortUsage: number;
  rateLimitShortCap: number;
  rateLimitDailyUsage: number;
  rateLimitDailyCap: number;
}

interface StravaSyncStateDto {
  running: boolean;
  phase: string;
  totalActivitiesFound: number;
  summariesSaved: number;
  streamsFetched: number;
  streamsSkippedCached: number;
  hitRateLimitGuard: boolean;
  error?: string | null;
  completedAtUnixMs?: number | null;
}

type ModalTab = 'analytics' | 'builder' | 'schedule' | 'strava';

interface TrainingPlanModalProps {
  profile: RiderProfile;
  initialTab?: ModalTab;
  onUpdateProfile: (patch: Partial<RiderProfile>) => void;
  onStartPlanWorkout: (workout: ParsedWorkout, recommendedRouteId?: string) => void;
  onStravaStatusChanged?: (status: StravaStatusDto) => void;
  onClose: () => void;
}

const PLAN_GOALS: Array<{ id: string; label: string; badge: string; desc: string }> = [
  { id: 'ftp_increase', label: 'FTP Increase', badge: 'Threshold', desc: 'Raise 60-min sustainable threshold power via progressive Sweet Spot, Over-Unders & VO2max.' },
  { id: 'gran_fondo', label: 'Gran Fondo / Century', badge: 'Durability', desc: 'Build 4–6 h aerobic durability, fat oxidation, and late-ride climbing resilience.' },
  { id: 'road_race', label: 'Road Race / Criterium', badge: 'Attacks', desc: 'Sharpen anaerobic repeatability, W′ surge recovery, and micro-bursts (40/20s, 30/15s).' },
  { id: 'alpine_climber', label: 'Alpine Pass Climber', badge: 'W/kg', desc: 'Maximize sustained 20–60 min seated/standing climbing power & low-cadence mountain torque.' },
  { id: 'time_trial', label: 'Time Trial / Aero', badge: 'Steady FTP', desc: 'Extend Time-to-Exhaustion at 95–102% FTP in sustained aero pacing blocks.' },
  { id: 'base_fitness', label: 'Aerobic Base Fitness', badge: 'Mitochondria', desc: 'High-compliance Zone 2 foundation with gentle tempo progression and minimal fatigue.' },
];

const DAYS_OF_WEEK = [
  { value: 0, label: 'Sunday' },
  { value: 6, label: 'Saturday' },
  { value: 3, label: 'Wednesday' },
  { value: 5, label: 'Friday' },
];

const PHASE_COLORS: Record<string, string> = {
  Adaptation: '#94a3b8',
  Base: '#38bdf8',
  Build: '#f59e0b',
  Peak: '#f97316',
  Recovery: '#4ade80',
  Taper: '#a855f7',
};

function PmcChartSvg({ points, title }: { points: PmcDailyPoint[]; title: string }) {
  if (points.length < 2) {
    return (
      <div className="tp-chart-empty">
        Import historical rides (.FIT/.GPX/.TCX) or sync Strava to populate your 6-month Banister PMC curve.
      </div>
    );
  }
  const W = 720;
  const H = 175;
  const padL = 34;
  const padR = 12;
  const padT = 16;
  const padB = 22;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  let maxLoad = 40;
  let minTsb = -25;
  let maxTsb = 20;
  for (const p of points) {
    maxLoad = Math.max(maxLoad, p.ctl, p.atl);
    minTsb = Math.min(minTsb, p.tsb);
    maxTsb = Math.max(maxTsb, p.tsb);
  }
  maxLoad = Math.ceil(maxLoad / 10) * 10 + 10;
  const tsbAbs = Math.max(25, Math.abs(minTsb), Math.abs(maxTsb));

  const xOf = (i: number) => padL + (i / Math.max(1, points.length - 1)) * innerW;
  const yLoad = (val: number) => padT + innerH - (Math.max(0, val) / maxLoad) * innerH;
  const yTsbZero = padT + innerH * 0.58;
  const yTsb = (val: number) => yTsbZero - (val / tsbAbs) * (innerH * 0.36);

  const ctlPath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yLoad(p.ctl).toFixed(1)}`).join(' ');
  const atlPath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yLoad(p.atl).toFixed(1)}`).join(' ');
  const tsbPath = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yTsb(p.tsb).toFixed(1)}`).join(' ');

  const firstDate = points[0]?.date ?? '';
  const midDate = points[Math.floor(points.length / 2)]?.date ?? '';
  const lastDate = points[points.length - 1]?.date ?? '';

  return (
    <div className="tp-chart-card">
      <div className="tp-chart-head">
        <span>{title}</span>
        <div className="tp-chart-legend">
          <span style={{ color: '#38bdf8' }}>● CTL (Fitness)</span>
          <span style={{ color: '#f472b6' }}>● ATL (Fatigue)</span>
          <span style={{ color: '#facc15' }}>● TSB (Form)</span>
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="tp-svg-chart">
        {[0.25, 0.5, 0.75, 1.0].map((f) => {
          const val = Math.round(maxLoad * f);
          const y = yLoad(val);
          return (
            <g key={f}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="rgba(148,163,184,0.14)" strokeWidth={1} />
              <text x={padL - 5} y={y + 3} textAnchor="end" fontSize={9} fill="#94a3b8">
                {val}
              </text>
            </g>
          );
        })}

        {/* Daily TSS subtle background bars */}
        {points.map((p, i) => {
          if (p.tss <= 0) return null;
          const x = xOf(i);
          const h = Math.min(innerH * 0.45, (p.tss / 220) * innerH * 0.45);
          return (
            <rect
              key={p.date}
              x={x - 1}
              y={padT + innerH - h}
              width={Math.max(1.5, innerW / points.length)}
              height={h}
              fill="rgba(56, 189, 248, 0.16)"
            />
          );
        })}

        <line x1={padL} y1={yTsbZero} x2={W - padR} y2={yTsbZero} stroke="rgba(250,204,21,0.22)" strokeDasharray="3 3" />
        <path d={tsbPath} fill="none" stroke="#facc15" strokeWidth={1.5} opacity={0.85} />
        <path d={atlPath} fill="none" stroke="#f472b6" strokeWidth={1.8} />
        <path d={ctlPath} fill="none" stroke="#38bdf8" strokeWidth={2.4} />

        <text x={padL} y={H - 5} fontSize={9} fill="#94a3b8">
          {firstDate}
        </text>
        <text x={padL + innerW / 2} y={H - 5} textAnchor="middle" fontSize={9} fill="#94a3b8">
          {midDate}
        </text>
        <text x={W - padR} y={H - 5} textAnchor="end" fontSize={9} fill="#94a3b8">
          {lastDate}
        </text>
      </svg>
    </div>
  );
}

function ReadinessGaugeSvg({ score }: { score: number }) {
  const clamped = Math.max(0, Math.min(100, score));
  const r = 40;
  const circ = 2 * Math.PI * r;
  const dash = (clamped / 100) * circ;
  const color = clamped >= 80 ? '#4ade80' : clamped >= 62 ? '#38bdf8' : clamped >= 42 ? '#facc15' : '#f87171';
  return (
    <svg viewBox="0 0 100 100" className="tp-readiness-svg" aria-label={`Training Readiness ${clamped} out of 100`}>
      <circle cx="50" cy="50" r={r} fill="none" stroke="rgba(148,163,184,0.18)" strokeWidth="9" />
      <circle
        cx="50"
        cy="50"
        r={r}
        fill="none"
        stroke={color}
        strokeWidth="9"
        strokeLinecap="round"
        strokeDasharray={`${dash.toFixed(1)} ${circ.toFixed(1)}`}
        transform="rotate(-90 50 50)"
      />
      <text x="50" y="48" textAnchor="middle" fontSize="22" fontWeight="900" fill="#f8fafc">
        {clamped}
      </text>
      <text x="50" y="64" textAnchor="middle" fontSize="8.5" fontWeight="700" fill="#94a3b8">
        READINESS
      </text>
    </svg>
  );
}

function Vo2MaxTrendSvg({ trend }: { trend: FitnessTrendPoint[] }) {
  const pts = trend.filter((t) => t.vo2MaxSmoothed != null);
  if (pts.length === 0) {
    return (
      <div className="tp-chart-empty">
        Import .FIT / .FIT.GZ / .ZIP rides with Power + HR (or 5-min peak efforts) to plot your VO₂max estimation over time.
      </div>
    );
  }
  const W = 360;
  const H = 155;
  const padL = 34;
  const padR = 14;
  const padT = 16;
  const padB = 24;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const vals = pts.flatMap((p) => [p.vo2MaxSmoothed ?? 45, p.vo2MaxRaw ?? p.vo2MaxSmoothed ?? 45]);
  const minV = Math.max(20, Math.floor((Math.min(...vals) - 3) / 5) * 5);
  const maxV = Math.min(90, Math.ceil((Math.max(...vals) + 3) / 5) * 5);
  const span = Math.max(10, maxV - minV);

  const xOf = (i: number) => padL + (pts.length === 1 ? innerW / 2 : (i / (pts.length - 1)) * innerW);
  const yOf = (v: number) => padT + innerH - ((v - minV) / span) * innerH;
  const smoothPath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(i).toFixed(1)},${yOf(p.vo2MaxSmoothed!).toFixed(1)}`).join(' ');

  return (
    <div className="tp-chart-card">
      <div className="tp-chart-head">
        <span>VO₂max Estimation Over Time</span>
        <span style={{ color: '#22d3ee', fontSize: 11 }}>ml/kg/min (EWMA + Per-Ride)</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="tp-svg-chart">
        {[0, 0.33, 0.67, 1.0].map((f) => {
          const val = Math.round(minV + span * f);
          const y = yOf(val);
          return (
            <g key={f}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="rgba(148,163,184,0.14)" />
              <text x={padL - 5} y={y + 3} textAnchor="end" fontSize={9} fill="#94a3b8">
                {val}
              </text>
            </g>
          );
        })}
        {pts.map((p, i) =>
          p.vo2MaxRaw != null ? (
            <circle
              key={`raw-${p.rideId}-${i}`}
              cx={xOf(i)}
              cy={yOf(p.vo2MaxRaw)}
              r={2.4}
              fill="rgba(34, 211, 238, 0.38)"
            />
          ) : null,
        )}
        {pts.length >= 2 && <path d={smoothPath} fill="none" stroke="#22d3ee" strokeWidth={2.4} />}
        {pts.map((p, i) => (
          <circle
            key={`sm-${p.rideId}-${i}`}
            cx={xOf(i)}
            cy={yOf(p.vo2MaxSmoothed!)}
            r={pts.length <= 16 ? 3.0 : 1.8}
            fill="#22d3ee"
          />
        ))}
        <text x={padL} y={H - 6} fontSize={9} fill="#94a3b8">
          {pts[0]?.date}
        </text>
        <text x={W - padR} y={H - 6} textAnchor="end" fontSize={9} fill="#94a3b8">
          {pts[pts.length - 1]?.date}
        </text>
      </svg>
    </div>
  );
}

function FtpAndEfficiencyTrendSvg({ trend }: { trend: FitnessTrendPoint[] }) {
  const ftpPts = trend.filter((t) => t.estimatedFtpW != null);
  const efPts = trend.filter((t) => t.efficiencyFactor != null);
  if (ftpPts.length === 0 && efPts.length === 0) {
    return (
      <div className="tp-chart-empty">
        Import power-metered .FIT / .FIT.GZ / .ZIP rides to track Estimated FTP (W) &amp; Aerobic Efficiency (NP/HR) over time.
      </div>
    );
  }
  const W = 360;
  const H = 155;
  const padL = 36;
  const padR = 32;
  const padT = 16;
  const padB = 24;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;

  const ftpVals = ftpPts.map((p) => p.estimatedFtpW!);
  const minF = ftpVals.length > 0 ? Math.max(80, Math.floor((Math.min(...ftpVals) - 15) / 10) * 10) : 150;
  const maxF = ftpVals.length > 0 ? Math.ceil((Math.max(...ftpVals) + 15) / 10) * 10 : 300;
  const spanF = Math.max(20, maxF - minF);

  const efVals = efPts.map((p) => p.efficiencyFactor!);
  const minE = efVals.length > 0 ? Math.max(0.5, Math.floor((Math.min(...efVals) - 0.15) * 10) / 10) : 1.0;
  const maxE = efVals.length > 0 ? Math.ceil((Math.max(...efVals) + 0.15) * 10) / 10 : 2.2;
  const spanE = Math.max(0.3, maxE - minE);

  const xOf = (idx: number, len: number) => padL + (len <= 1 ? innerW / 2 : (idx / (len - 1)) * innerW);
  const yFtp = (v: number) => padT + innerH - ((v - minF) / spanF) * innerH;
  const yEf = (v: number) => padT + innerH - ((v - minE) / spanE) * innerH;

  const ftpPath = ftpPts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(i, ftpPts.length).toFixed(1)},${yFtp(p.estimatedFtpW!).toFixed(1)}`).join(' ');
  const efPath = efPts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xOf(i, efPts.length).toFixed(1)},${yEf(p.efficiencyFactor!).toFixed(1)}`).join(' ');
  const dateSource = ftpPts.length >= efPts.length ? ftpPts : efPts;

  return (
    <div className="tp-chart-card">
      <div className="tp-chart-head">
        <span>eFTP &amp; Aerobic Efficiency (EF) Over Time</span>
        <div className="tp-chart-legend">
          <span style={{ color: '#fb923c' }}>● eFTP (W)</span>
          <span style={{ color: '#4ade80' }}>● EF (W/bpm)</span>
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="tp-svg-chart">
        {[0, 0.5, 1.0].map((f) => {
          const valF = Math.round(minF + spanF * f);
          const valE = (minE + spanE * f).toFixed(2);
          const y = padT + innerH - f * innerH;
          return (
            <g key={f}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="rgba(148,163,184,0.14)" />
              <text x={padL - 5} y={y + 3} textAnchor="end" fontSize={9} fill="#fb923c">
                {valF}
              </text>
              {efVals.length > 0 && (
                <text x={W - padR + 4} y={y + 3} textAnchor="start" fontSize={8.5} fill="#4ade80">
                  {valE}
                </text>
              )}
            </g>
          );
        })}
        {efPts.length >= 2 && <path d={efPath} fill="none" stroke="#4ade80" strokeWidth={1.8} opacity={0.9} />}
        {ftpPts.length >= 2 && <path d={ftpPath} fill="none" stroke="#fb923c" strokeWidth={2.4} />}
        {ftpPts.map((p, i) => (
          <circle
            key={`ftp-${p.rideId}-${i}`}
            cx={xOf(i, ftpPts.length)}
            cy={yFtp(p.estimatedFtpW!)}
            r={ftpPts.length <= 16 ? 3.0 : 1.8}
            fill="#fb923c"
          />
        ))}
        <text x={padL} y={H - 6} fontSize={9} fill="#94a3b8">
          {dateSource[0]?.date}
        </text>
        <text x={W - padR} y={H - 6} textAnchor="end" fontSize={9} fill="#94a3b8">
          {dateSource[dateSource.length - 1]?.date}
        </text>
      </svg>
    </div>
  );
}

function PowerCurveSvg({ curve }: { curve: PowerDurationPoint[] }) {
  const valid = curve.filter((c) => c.watts > 0);
  if (valid.length === 0) {
    return (
      <div className="tp-chart-empty">
        No power streams yet — sync Strava or import .FIT/.GPX power rides to plot your Power Duration Curve (5s–60m).
      </div>
    );
  }
  const W = 360;
  const H = 155;
  const padL = 36;
  const padR = 14;
  const padT = 16;
  const padB = 24;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const maxW = Math.max(300, Math.ceil(Math.max(...curve.map((c) => c.watts)) / 100) * 100);

  const pts = curve.map((c, i) => ({
    ...c,
    x: padL + (i / Math.max(1, curve.length - 1)) * innerW,
    y: padT + innerH - (c.watts / maxW) * innerH,
  }));

  const path = pts
    .filter((p) => p.watts > 0)
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(' ');

  return (
    <div className="tp-chart-card">
      <div className="tp-chart-head">
        <span>6-Month Power Duration Curve (MMP)</span>
        <span style={{ color: '#fb923c', fontSize: 11 }}>Watts &amp; W/kg</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="tp-svg-chart">
        {[0.25, 0.5, 0.75, 1.0].map((f) => {
          const val = Math.round(maxW * f);
          const y = padT + innerH - f * innerH;
          return (
            <g key={f}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="rgba(148,163,184,0.14)" />
              <text x={padL - 5} y={y + 3} textAnchor="end" fontSize={9} fill="#94a3b8">
                {val}
              </text>
            </g>
          );
        })}
        <path d={path} fill="none" stroke="#fb923c" strokeWidth={2.4} />
        {pts.map((p) => (
          <g key={p.label}>
            {p.watts > 0 && (
              <>
                <circle cx={p.x} cy={p.y} r={3.5} fill="#fb923c" stroke="#0f172a" strokeWidth={1.2} />
                <text x={p.x} y={p.y - 7} textAnchor="middle" fontSize={8.5} fill="#f8fafc" fontWeight={700}>
                  {Math.round(p.watts)}
                </text>
              </>
            )}
            <text x={p.x} y={H - 6} textAnchor="middle" fontSize={9} fill="#94a3b8">
              {p.label}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}

export const TrainingPlanModal: React.FC<TrainingPlanModalProps> = ({
  profile,
  initialTab = 'analytics',
  onUpdateProfile,
  onStartPlanWorkout,
  onStravaStatusChanged,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<ModalTab>(initialTab);
  const [analytics, setAnalytics] = useState<TrainingAnalyticsReport | null>(null);
  const [activePlan, setActivePlan] = useState<TrainingPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [importingFiles, setImportingFiles] = useState(false);

  // Plan builder form state
  const [goal, setGoal] = useState('ftp_increase');
  const [hoursPerWeek, setHoursPerWeek] = useState(7.5);
  const [weeks, setWeeks] = useState(8);
  const [methodology, setMethodology] = useState('auto');
  const [longRideDay, setLongRideDay] = useState(0);
  const [generating, setGenerating] = useState(false);
  const [expandedWeek, setExpandedWeek] = useState<number>(1);

  // Strava state
  const [stravaStatus, setStravaStatus] = useState<StravaStatusDto | null>(null);
  const [stravaSync, setStravaSync] = useState<StravaSyncStateDto | null>(null);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [autoUpload, setAutoUpload] = useState(false);
  const [savingStravaCfg, setSavingStravaCfg] = useState(false);

  const importInputRef = useRef<HTMLInputElement | null>(null);
  const onStravaStatusChangedRef = useRef(onStravaStatusChanged);
  onStravaStatusChangedRef.current = onStravaStatusChanged;

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      const [anaResp, planResp, stravaResp] = await Promise.all([
        fetch('/api/training/analytics?days=180').catch(() => null),
        fetch('/api/training/plans/active').catch(() => null),
        fetch('/api/strava/status').catch(() => null),
      ]);
      if (anaResp && anaResp.ok) {
        const d = (await anaResp.json()) as { report?: TrainingAnalyticsReport };
        if (d.report) setAnalytics(d.report);
      }
      if (planResp && planResp.ok) {
        const d = (await planResp.json()) as { plan?: TrainingPlan | null };
        setActivePlan(d.plan ?? null);
      }
      if (stravaResp && stravaResp.ok) {
        const d = (await stravaResp.json()) as { status?: StravaStatusDto; sync?: StravaSyncStateDto };
        if (d.status) {
          setStravaStatus(d.status);
          setClientId(d.status.clientId || '');
          setAutoUpload(d.status.autoUpload);
          onStravaStatusChangedRef.current?.(d.status);
        }
        if (d.sync) setStravaSync(d.sync);
      }
    } catch {
      // ignore aborted or transient network errors during modal close
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // Listen for Strava OAuth popup postMessage completion
  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const data = ev.data as { type?: string; ok?: boolean; message?: string; status?: StravaStatusDto } | null;
      if (!data || data.type !== 'alpenride_strava_connected') return;
      if (data.status) {
        setStravaStatus(data.status);
        onStravaStatusChangedRef.current?.(data.status);
      }
      setBannerMsg(data.message ?? (data.ok ? 'Strava connected!' : 'Strava connection failed.'));
      void refreshAll();
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [refreshAll]);

  // Poll Strava sync progress while active
  useEffect(() => {
    if (!stravaSync?.running) return;
    const timer = window.setInterval(async () => {
      try {
        const resp = await fetch('/api/strava/sync-status');
        if (!resp.ok) return;
        const d = (await resp.json()) as { sync: StravaSyncStateDto; status: StravaStatusDto };
        setStravaSync(d.sync);
        setStravaStatus(d.status);
        onStravaStatusChangedRef.current?.(d.status);
        if (!d.sync.running) {
          window.clearInterval(timer);
          await refreshAll();
          setBannerMsg(
            d.sync.error
              ? `Strava sync error: ${d.sync.error}`
              : `Strava sync complete: ${d.sync.summariesSaved} new rides & ${d.sync.streamsFetched} 1 Hz power/HR streams imported!`,
          );
        }
      } catch {
        // ignore transient poll error
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [stravaSync?.running, refreshAll]);

  const handleBulkActivityImport = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setImportingFiles(true);
    setBannerMsg(null);
    try {
      const form = new FormData();
      for (const f of Array.from(files)) form.append('files', f, f.name);
      const resp = await fetch('/api/activities/import', { method: 'POST', body: form });
      const d = (await resp.json()) as {
        imported?: number;
        upgradedDuplicates?: number;
        skippedDuplicates?: number;
        errors?: string[];
      };
      await refreshAll();
      setBannerMsg(
        `Imported ${d.imported ?? 0} new ride(s)` +
          (d.upgradedDuplicates ? `, upgraded ${d.upgradedDuplicates} with richer telemetry` : '') +
          (d.skippedDuplicates ? `, skipped ${d.skippedDuplicates} duplicate(s)` : '') +
          (d.errors && d.errors.length > 0 ? `. Errors: ${d.errors.slice(0, 2).join('; ')}` : '.'),
      );
    } catch (err) {
      setBannerMsg(err instanceof Error ? err.message : 'Activity import failed.');
    } finally {
      setImportingFiles(false);
    }
  };

  const handleRunFitnessAnalysis = async () => {
    setAnalyzing(true);
    setBannerMsg(null);
    try {
      const resp = await fetch('/api/training/analytics?days=180');
      if (resp.ok) {
        const d = (await resp.json()) as { report?: TrainingAnalyticsReport };
        if (d.report) {
          setAnalytics(d.report);
          setActiveTab('analytics');
          setBannerMsg(
            `Analyzed ${d.report.totalRides} rides (${d.report.powerRides} with power): ` +
              `Fitness CTL ${d.report.currentCtl.toFixed(1)} (${d.report.fitnessTrendLabel}) · ` +
              `Readiness ${d.report.trainingReadinessScore}/100 · ` +
              `VO₂max ${d.report.currentVo2Max?.toFixed(1) ?? '--'} ml/kg/min · ` +
              `FTP ${Math.round(d.report.estimatedFtpW ?? d.report.configuredFtpW)} W.`,
          );
        }
      }
    } catch (err) {
      setBannerMsg(err instanceof Error ? err.message : 'Fitness analysis failed.');
    } finally {
      setAnalyzing(false);
    }
  };

  const handleDeduplicateHistory = async () => {
    setBannerMsg(null);
    try {
      const resp = await fetch('/api/activities/deduplicate', { method: 'POST' });
      const d = (await resp.json()) as { removedDuplicates?: number; remainingRides?: number };
      await refreshAll();
      setBannerMsg(
        d.removedDuplicates
          ? `Removed ${d.removedDuplicates} duplicate ride(s) — ${d.remainingRides ?? 0} unique rides remaining.`
          : `No duplicate rides found (${d.remainingRides ?? 0} unique rides verified).`,
      );
    } catch (err) {
      setBannerMsg(err instanceof Error ? err.message : 'Deduplication failed.');
    }
  };

  const handleGeneratePlan = async () => {
    setGenerating(true);
    setBannerMsg(null);
    try {
      const resp = await fetch('/api/training/plans/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal,
          hoursPerWeek,
          weeks,
          methodology,
          longRideDayOfWeek: longRideDay,
        }),
      });
      if (!resp.ok) throw new Error(`Generation failed (${resp.status})`);
      const d = (await resp.json()) as { plan: TrainingPlan; report: TrainingAnalyticsReport };
      setActivePlan(d.plan);
      setAnalytics(d.report);
      setExpandedWeek(1);
      setActiveTab('schedule');
      setBannerMsg(`Generated ${d.plan.totalWeeks}-week ${d.plan.goalLabel} plan (${d.plan.methodology}, ${d.plan.mesocyclePattern})!`);
    } catch (err) {
      setBannerMsg(err instanceof Error ? err.message : 'Plan generation failed.');
    } finally {
      setGenerating(false);
    }
  };

  const handleToggleSessionComplete = async (session: TrainingPlanSession) => {
    try {
      const resp = await fetch(`/api/training/plans/sessions/${encodeURIComponent(session.id)}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ completed: !session.completed }),
      });
      if (!resp.ok) return;
      const d = (await resp.json()) as { plan?: TrainingPlan };
      if (d.plan) setActivePlan(d.plan);
    } catch {
      // ignore
    }
  };

  const handleRideSession = (session: TrainingPlanSession) => {
    if (!session.zwoXml) return;
    try {
      const parsed = parseZwoXml(session.zwoXml, `plan-${session.id}`, session.zoneFocus);
      parsed.planSessionId = session.id;
      parsed.recommendedRouteId = session.recommendedRouteId;
      onStartPlanWorkout(parsed, session.recommendedRouteId);
      onClose();
    } catch {
      setBannerMsg('Failed to parse generated .zwo workout XML.');
    }
  };

  const handleDownloadSessionZwo = (session: TrainingPlanSession) => {
    if (!session.zwoXml) return;
    const blob = new Blob([session.zwoXml], { type: 'application/xml' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `W${session.weekNumber}_${session.dayLabel}_${session.title.replace(/[^a-zA-Z0-9_-]+/g, '_')}.zwo`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleSaveStravaConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingStravaCfg(true);
    try {
      const resp = await fetch('/api/strava/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: clientId.trim(),
          clientSecret: clientSecret.trim() || undefined,
          autoUpload,
        }),
      });
      if (resp.ok) {
        const d = (await resp.json()) as { status: StravaStatusDto };
        setStravaStatus(d.status);
        setClientSecret('');
        onStravaStatusChanged?.(d.status);
        setBannerMsg('Strava API settings saved locally in SQLite.');
      }
    } finally {
      setSavingStravaCfg(false);
    }
  };

  const handleConnectStrava = async () => {
    try {
      const origin = encodeURIComponent(window.location.origin);
      const resp = await fetch(`/api/strava/auth-url?origin=${origin}`);
      const d = (await resp.json()) as { url?: string; error?: string };
      if (!resp.ok || !d.url) {
        setBannerMsg(d.error ?? 'Save Client ID & Client Secret first.');
        return;
      }
      window.open(d.url, 'alpenride_strava_oauth', 'width=560,height=720,noopener=no');
    } catch (err) {
      setBannerMsg(err instanceof Error ? err.message : 'Unable to start Strava OAuth.');
    }
  };

  const handleTriggerStravaSync = async () => {
    setBannerMsg(null);
    try {
      const resp = await fetch('/api/strava/sync?days=180', { method: 'POST' });
      const d = (await resp.json()) as { sync?: StravaSyncStateDto; status?: StravaStatusDto; error?: string };
      if (!resp.ok) {
        setBannerMsg(d.error ?? 'Strava sync failed to start.');
        return;
      }
      if (d.sync) setStravaSync(d.sync);
      if (d.status) setStravaStatus(d.status);
    } catch (err) {
      setBannerMsg(err instanceof Error ? err.message : 'Strava sync failed.');
    }
  };

  const handleDisconnectStrava = async () => {
    try {
      const resp = await fetch('/api/strava/disconnect', { method: 'POST' });
      if (resp.ok) {
        const d = (await resp.json()) as { status: StravaStatusDto };
        setStravaStatus(d.status);
        onStravaStatusChanged?.(d.status);
        setBannerMsg('Disconnected from Strava.');
      }
    } catch {
      // ignore
    }
  };

  const callbackDomain = typeof window !== 'undefined' ? window.location.hostname : 'localhost';

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Scientific Training Plan & Strava">
      <div className="modal-card modal-card-xl glass-panel" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <div className="modal-title">Scientific Training Plan, 6-Month Analytics &amp; Strava</div>
            <div className="modal-sub">
              Banister PMC (CTL/ATL/TSB) · Power Duration Curve &amp; Critical Power · Periodized .zwo Macrocycles · Strava API v3
            </div>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Close training planner">
            ×
          </button>
        </div>

        {/* Top Navigation Tabs */}
        <div className="tp-tabs">
          <button
            type="button"
            className={`tp-tab ${activeTab === 'analytics' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('analytics')}
          >
            Fitness Analysis &amp; PMC
          </button>
          <button
            type="button"
            className={`tp-tab ${activeTab === 'builder' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('builder')}
          >
            Plan Builder
          </button>
          <button
            type="button"
            className={`tp-tab ${activeTab === 'schedule' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('schedule')}
          >
            Weekly Schedule {activePlan ? `(${activePlan.totalWeeks}w)` : ''}
          </button>
          <button
            type="button"
            className={`tp-tab ${activeTab === 'strava' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('strava')}
          >
            <span className={`strava-dot ${stravaStatus?.connected ? 'is-on' : ''}`} />
            Strava {stravaStatus?.connected ? 'Connected' : 'Connect'}
          </button>
        </div>

        {bannerMsg && <div className="wklib-status">{bannerMsg}</div>}

        <div className="tp-body">
          {/* === TAB 1: 6-MONTH FITNESS & PMC === */}
          {activeTab === 'analytics' && (
            <div className="tp-stack">
              <div className="tp-action-bar">
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    ref={importInputRef}
                    type="file"
                    accept=".fit,.fit.gz,.gz,.zip,.gpx,.gpx.gz,.tcx,.tcx.gz"
                    multiple
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      void handleBulkActivityImport(e.target.files);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={importingFiles}
                    onClick={() => importInputRef.current?.click()}
                  >
                    {importingFiles ? 'Importing…' : '+ Import .FIT / .FIT.GZ / .ZIP / .GPX / .TCX'}
                  </button>
                  <button
                    type="button"
                    className="btn-analyze"
                    disabled={analyzing || loading}
                    onClick={() => void handleRunFitnessAnalysis()}
                    title="Analyze all imported .FIT rides for fitness trend, VO2max over time, fatigue, readiness & FTP"
                  >
                    {analyzing ? 'Analyzing Rides…' : 'Analyze Fitness'}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => void handleDeduplicateHistory()}
                    title="Scan history and merge/remove overlapping or dual-recorded duplicate rides"
                  >
                    Deduplicate
                  </button>
                  {stravaStatus?.connected ? (
                    <button
                      type="button"
                      className="btn-strava"
                      disabled={stravaSync?.running}
                      onClick={() => void handleTriggerStravaSync()}
                    >
                      {stravaSync?.running
                        ? `Syncing Strava (${stravaSync.phase})…`
                        : '↻ Sync Strava (Last 6 Mo)'}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-strava"
                      onClick={() => setActiveTab('strava')}
                    >
                      Connect Strava →
                    </button>
                  )}
                </div>
                <button type="button" className="btn-secondary" onClick={() => setActiveTab('builder')}>
                  Build Training Plan →
                </button>
              </div>

              {loading && !analytics ? (
                <div className="tp-chart-empty">Computing 180-day Fitness Analysis, VO₂max Trend, Readiness &amp; Power Duration Curve…</div>
              ) : analytics ? (
                <>
                  {/* Hero Training Readiness & Physiological Status Card */}
                  <div className="tp-readiness-hero">
                    <div className="tp-readiness-left">
                      <ReadinessGaugeSvg score={analytics.trainingReadinessScore} />
                      <div className="tp-readiness-copy">
                        <div className="tp-readiness-kicker">TRAINING READINESS &amp; CURRENT FORM</div>
                        <div className="tp-readiness-label">{analytics.trainingReadinessLabel}</div>
                        <p className="tp-readiness-advice">{analytics.trainingReadinessAdvice}</p>
                        <div className="tp-readiness-pills">
                          <span className="tp-pill-trend">
                            Trend: <strong>{analytics.fitnessTrendLabel}</strong> ({analytics.fitnessDelta28d >= 0 ? '+' : ''}
                            {analytics.fitnessDelta28d.toFixed(1)} CTL / 28d)
                          </span>
                          <span className="tp-pill-fatigue">
                            Fatigue: <strong>{analytics.fatigueLabel}</strong> ({analytics.fatigueScore}/100 · 48h {Math.round(analytics.recent48hTss)} TSS)
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Primary Physiological KPI Tile Strip */}
                  <div className="tp-kpi-grid">
                    <div className="tp-kpi">
                      <span className="tp-kpi-lbl">FITNESS (CTL 42d)</span>
                      <strong className="tp-kpi-val" style={{ color: '#38bdf8' }}>
                        {analytics.currentCtl.toFixed(1)}
                      </strong>
                      <span className="tp-kpi-sub">
                        {analytics.fitnessTrendLabel} · {analytics.rampRate4Wk >= 0 ? '+' : ''}
                        {analytics.rampRate4Wk.toFixed(1)}/wk
                      </span>
                    </div>
                    <div className="tp-kpi">
                      <span className="tp-kpi-lbl">FATIGUE &amp; FORM</span>
                      <strong className="tp-kpi-val" style={{ color: '#f472b6' }}>
                        {analytics.currentAtl.toFixed(1)}{' '}
                        <small style={{ fontSize: 12, color: analytics.currentTsb >= 0 ? '#4ade80' : '#facc15' }}>
                          TSB {analytics.currentTsb >= 0 ? '+' : ''}
                          {analytics.currentTsb.toFixed(0)}
                        </small>
                      </strong>
                      <span className="tp-kpi-sub">
                        ACWR {analytics.acwr.toFixed(2)} · {analytics.fatigueLabel}
                      </span>
                    </div>
                    <div className="tp-kpi">
                      <span className="tp-kpi-lbl">EST. VO₂MAX</span>
                      <strong className="tp-kpi-val" style={{ color: '#22d3ee' }}>
                        {analytics.currentVo2Max != null ? analytics.currentVo2Max.toFixed(1) : '--'}
                        <small style={{ fontSize: 10, color: '#94a3b8' }}> ml/kg</small>
                      </strong>
                      <span className="tp-kpi-sub">
                        {analytics.vo2MaxClassification}
                        {analytics.vo2MaxDelta30d != null
                          ? ` · ${analytics.vo2MaxDelta30d >= 0 ? '+' : ''}${analytics.vo2MaxDelta30d.toFixed(1)} (30d)`
                          : ''}
                      </span>
                    </div>
                    <div className="tp-kpi">
                      <span className="tp-kpi-lbl">ESTIMATED FTP</span>
                      <strong className="tp-kpi-val" style={{ color: '#fb923c' }}>
                        {analytics.estimatedFtpW ? `${Math.round(analytics.estimatedFtpW)} W` : `${profile.ftpW} W`}
                        <small style={{ fontSize: 11, color: '#cbd5e1' }}> {analytics.ftpWkg.toFixed(2)} W/kg</small>
                      </strong>
                      <span className="tp-kpi-sub">
                        {analytics.estimatedFtpW && Math.abs(analytics.estimatedFtpW - profile.ftpW) >= 4 ? (
                          <button
                            type="button"
                            className="tp-inline-link"
                            onClick={() => onUpdateProfile({ ftpW: Math.round(analytics.estimatedFtpW!) })}
                          >
                            Apply ({profile.ftpW}W → {Math.round(analytics.estimatedFtpW)}W)
                          </button>
                        ) : (
                          `${analytics.cogganCategory}${analytics.ftpDelta30dW != null ? ` · ${analytics.ftpDelta30dW >= 0 ? '+' : ''}${analytics.ftpDelta30dW}W (30d)` : ''}`
                        )}
                      </span>
                    </div>
                    <div className="tp-kpi">
                      <span className="tp-kpi-lbl">AEROBIC EFFICIENCY</span>
                      <strong className="tp-kpi-val" style={{ color: '#4ade80' }}>
                        {analytics.latestEfficiencyFactor != null ? analytics.latestEfficiencyFactor.toFixed(2) : '--'}
                        <small style={{ fontSize: 10, color: '#94a3b8' }}> W/bpm</small>
                      </strong>
                      <span className="tp-kpi-sub">
                        CP {analytics.criticalPowerW ? Math.round(analytics.criticalPowerW) : '--'}W · W′ {analytics.wPrimeKj?.toFixed(1) ?? '--'} kJ
                      </span>
                    </div>
                    <div className="tp-kpi">
                      <span className="tp-kpi-lbl">6-MONTH VOLUME</span>
                      <strong className="tp-kpi-val">{analytics.totalHours.toFixed(1)} h</strong>
                      <span className="tp-kpi-sub">
                        {analytics.totalRides} rides · {analytics.avgWeeklyHours28d.toFixed(1)} h/wk · {Math.round(analytics.consistencyPct)}% cons.
                      </span>
                    </div>
                  </div>

                  {/* Coach's Narrative Textual Summary */}
                  {analytics.executiveSummaryParagraphs && analytics.executiveSummaryParagraphs.length > 0 && (
                    <div className="tp-summary-prose-card">
                      <div className="tp-chart-head">
                        <span>Coach&apos;s Textual Summary &amp; Physiological Assessment ({analytics.phenotype})</span>
                        <span style={{ fontSize: 11, color: '#7dd3fc' }}>
                          {analytics.totalRides} rides · {analytics.totalDistanceKm.toFixed(0)} km · +{Math.round(analytics.totalAscentM)} m · {Math.round(analytics.totalTss)} TSS
                        </span>
                      </div>
                      <div className="tp-prose-paragraphs">
                        {analytics.executiveSummaryParagraphs.map((para, idx) => (
                          <p key={idx}>{para}</p>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* VO2max Over Time + eFTP & Aerobic Efficiency Over Time */}
                  <div className="tp-two-col">
                    <Vo2MaxTrendSvg trend={analytics.fitnessTrend} />
                    <FtpAndEfficiencyTrendSvg trend={analytics.fitnessTrend} />
                  </div>

                  {/* 180-Day PMC Chart */}
                  <PmcChartSvg points={analytics.pmcHistory} title="180-Day Banister Performance Management Chart (Fitness · Fatigue · Form)" />

                  {/* Complete Calculable Physiological Metrics Matrix */}
                  <div className="tp-metrics-matrix">
                    <div className="tp-metric-group">
                      <div className="tp-metric-group-title">Training Load &amp; Recovery</div>
                      <div className="tp-metric-line"><span>Fitness (CTL 42d)</span><strong>{analytics.currentCtl.toFixed(1)} ({analytics.fitnessDelta28d >= 0 ? '+' : ''}{analytics.fitnessDelta28d.toFixed(1)} / 28d)</strong></div>
                      <div className="tp-metric-line"><span>Fatigue (ATL 7d)</span><strong>{analytics.currentAtl.toFixed(1)} ({analytics.fatigueScore}/100)</strong></div>
                      <div className="tp-metric-line"><span>Form (TSB)</span><strong>{analytics.currentTsb >= 0 ? '+' : ''}{analytics.currentTsb.toFixed(1)}</strong></div>
                      <div className="tp-metric-line"><span>ACWR (ATL / CTL)</span><strong>{analytics.acwr.toFixed(2)}</strong></div>
                      <div className="tp-metric-line"><span>4-Week Ramp Rate</span><strong>{analytics.rampRate4Wk >= 0 ? '+' : ''}{analytics.rampRate4Wk.toFixed(1)} CTL/wk</strong></div>
                      <div className="tp-metric-line"><span>48h / 7d Load</span><strong>{Math.round(analytics.recent48hTss)} / {Math.round(analytics.last7dTss)} TSS ({analytics.last7dHours.toFixed(1)} h)</strong></div>
                      <div className="tp-metric-line"><span>Foster Monotony / Strain</span><strong>{analytics.trainingMonotony7d.toFixed(2)} / {Math.round(analytics.trainingStrain7d)}</strong></div>
                    </div>

                    <div className="tp-metric-group">
                      <div className="tp-metric-group-title">Power, FTP &amp; Anaerobic</div>
                      <div className="tp-metric-line"><span>Estimated / Config FTP</span><strong>{analytics.estimatedFtpW ? `${Math.round(analytics.estimatedFtpW)} W` : '--'} / {Math.round(analytics.configuredFtpW)} W</strong></div>
                      <div className="tp-metric-line"><span>Relative FTP (W/kg)</span><strong>{analytics.ftpWkg.toFixed(2)} W/kg ({analytics.cogganCategory})</strong></div>
                      <div className="tp-metric-line"><span>FTP 30-Day Trend</span><strong>{analytics.ftpDelta30dW != null ? `${analytics.ftpDelta30dW >= 0 ? '+' : ''}${analytics.ftpDelta30dW} W` : '--'}</strong></div>
                      <div className="tp-metric-line"><span>Critical Power (CP) / W′</span><strong>{analytics.criticalPowerW ? `${Math.round(analytics.criticalPowerW)} W` : '--'} / {analytics.wPrimeKj != null ? `${analytics.wPrimeKj.toFixed(1)} kJ` : '--'}</strong></div>
                      <div className="tp-metric-line"><span>Fractional Util (FTP/5m)</span><strong>{analytics.fractionalUtilizationPct != null ? `${analytics.fractionalUtilizationPct.toFixed(1)}%` : '--'}</strong></div>
                      <div className="tp-metric-line"><span>Avg IF / Variability (VI)</span><strong>{analytics.avgIntensityFactor != null ? analytics.avgIntensityFactor.toFixed(2) : '--'} / {analytics.avgVariabilityIndex != null ? analytics.avgVariabilityIndex.toFixed(2) : '--'}</strong></div>
                      <div className="tp-metric-line"><span>Total Mechanical Work</span><strong>{Math.round(analytics.totalWorkKj).toLocaleString()} kJ</strong></div>
                    </div>

                    <div className="tp-metric-group">
                      <div className="tp-metric-group-title">Cardiovascular &amp; Durability</div>
                      <div className="tp-metric-line"><span>Est. VO₂max</span><strong>{analytics.currentVo2Max != null ? `${analytics.currentVo2Max.toFixed(1)} ml/kg/min` : '--'}</strong></div>
                      <div className="tp-metric-line"><span>VO₂max Class / 30d Δ</span><strong>{analytics.vo2MaxClassification}{analytics.vo2MaxDelta30d != null ? ` (${analytics.vo2MaxDelta30d >= 0 ? '+' : ''}${analytics.vo2MaxDelta30d.toFixed(1)})` : ''}</strong></div>
                      <div className="tp-metric-line"><span>Efficiency Factor (NP/HR)</span><strong>{analytics.latestEfficiencyFactor != null ? `${analytics.latestEfficiencyFactor.toFixed(2)} W/bpm` : '--'}</strong></div>
                      <div className="tp-metric-line"><span>EF 30-Day Change</span><strong>{analytics.efficiencyFactorDelta30d != null ? `${analytics.efficiencyFactorDelta30d >= 0 ? '+' : ''}${analytics.efficiencyFactorDelta30d.toFixed(2)}` : '--'}</strong></div>
                      <div className="tp-metric-line"><span>Aerobic Decoupling (Pw:Hr)</span><strong>{analytics.avgAerobicDecouplingPct != null ? `${analytics.avgAerobicDecouplingPct.toFixed(1)}%` : '--'}</strong></div>
                      <div className="tp-metric-line"><span>Observed Peak HR</span><strong>{analytics.observedMaxHrBpm != null ? `${Math.round(analytics.observedMaxHrBpm)} bpm` : '--'}</strong></div>
                      <div className="tp-metric-line"><span>Average Cadence</span><strong>{analytics.avgCadenceRpm != null ? `${Math.round(analytics.avgCadenceRpm)} rpm` : '--'}</strong></div>
                    </div>

                    <div className="tp-metric-group">
                      <div className="tp-metric-group-title">Volume, Peaks &amp; Consistency</div>
                      <div className="tp-metric-line"><span>Rides (Power / HR-Only)</span><strong>{analytics.totalRides} ({analytics.powerRides} / {analytics.hrOnlyRides})</strong></div>
                      <div className="tp-metric-line"><span>6-Month Distance / Ascent</span><strong>{analytics.totalDistanceKm.toFixed(0)} km / +{Math.round(analytics.totalAscentM)} m</strong></div>
                      <div className="tp-metric-line"><span>28-Day Weekly Avg</span><strong>{analytics.avgWeeklyHours28d.toFixed(1)} h · {Math.round(analytics.avgWeeklyTss28d)} TSS/wk</strong></div>
                      <div className="tp-metric-line"><span>Active Days (28d) / Consist.</span><strong>{analytics.activeDaysLast28d} d · {Math.round(analytics.consistencyPct)}% wks</strong></div>
                      <div className="tp-metric-line"><span>Days Since Last Ride</span><strong>{analytics.daysSinceLastRide != null ? `${analytics.daysSinceLastRide} d` : '--'}</strong></div>
                      <div className="tp-metric-line"><span>Longest Ride</span><strong>{analytics.longestRideKm.toFixed(1)} km ({analytics.longestRideHours.toFixed(1)} h)</strong></div>
                      <div className="tp-metric-line"><span>Single Biggest Load</span><strong>{Math.round(analytics.biggestTssRide)} TSS</strong></div>
                    </div>
                  </div>

                  {/* Power Duration Curve + Mean Maximal Power Table */}
                  <div className="tp-two-col">
                    <PowerCurveSvg curve={analytics.powerCurve} />

                    <div className="tp-chart-card">
                      <div className="tp-chart-head">
                        <span>Peak Power Benchmarks (5s – 60m)</span>
                        <span style={{ fontSize: 11, color: '#94a3b8' }}>Watts · W/kg · Achieved</span>
                      </div>
                      <div className="tp-pdc-table">
                        {analytics.powerCurve.map((pt) => (
                          <div key={pt.label} className="tp-pdc-row">
                            <span className="tp-pdc-dur">{pt.label}</span>
                            <strong className="tp-pdc-w">{pt.watts > 0 ? `${Math.round(pt.watts)} W` : '--'}</strong>
                            <span className="tp-pdc-wkg">{pt.watts > 0 ? `${pt.wattsPerKg.toFixed(2)} W/kg` : '--'}</span>
                            <span className="tp-pdc-date">{pt.sourceDate ?? '--'}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Seiler 3-Zone Polarized Audit + Coggan 7-Zone Distribution Side by Side */}
                  <div className="tp-two-col">
                    <div className="tp-chart-card">
                      <div className="tp-chart-head">
                        <span>Seiler 3-Zone Intensity Distribution</span>
                        <span style={{ fontSize: 11, color: '#94a3b8' }}>Polarized Ideal: 80 / 5 / 15</span>
                      </div>
                      <div className="tp-zone-stacked-bar">
                        {analytics.seilerZones.map((z) => (
                          <div
                            key={z.label}
                            style={{
                              width: `${Math.max(2, z.percent)}%`,
                              background: z.color,
                            }}
                            title={`${z.label}: ${z.percent.toFixed(1)}% (${Math.round(z.minutes)} min)`}
                          />
                        ))}
                      </div>
                      <div className="tp-zone-rows">
                        {analytics.seilerZones.map((z) => (
                          <div key={z.label} className="tp-zone-row">
                            <span className="tp-zone-swatch" style={{ background: z.color }} />
                            <span className="tp-zone-name">{z.label}</span>
                            <span className="tp-zone-pct">{z.percent.toFixed(0)}%</span>
                            <span className="tp-zone-min">{Math.round(z.minutes)} min</span>
                          </div>
                        ))}
                      </div>
                      {analytics.intensityDiagnosis && (
                        <div className="tp-diagnosis">{analytics.intensityDiagnosis}</div>
                      )}
                    </div>

                    <div className="tp-chart-card">
                      <div className="tp-chart-head">
                        <span>Coggan 7-Zone Time-in-Zone Breakdown</span>
                        <span style={{ fontSize: 11, color: '#94a3b8' }}>Minutes &amp; Share</span>
                      </div>
                      <div className="tp-coggan-bars">
                        {analytics.cogganZones.map((z) => (
                          <div key={z.label} className="tp-coggan-row">
                            <span className="tp-coggan-lbl">{z.label}</span>
                            <div className="tp-coggan-track">
                              <div
                                className="tp-coggan-fill"
                                style={{ width: `${Math.min(100, Math.max(z.minutes > 0 ? 2 : 0, z.percent))}%`, background: z.color }}
                              />
                            </div>
                            <span className="tp-zone-pct">{z.percent.toFixed(0)}%</span>
                            <span className="tp-zone-min">{Math.round(z.minutes)}m</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          )}

          {/* === TAB 2: SCIENTIFIC PLAN BUILDER === */}
          {activeTab === 'builder' && (
            <div className="tp-stack">
              <div className="tp-builder-grid">
                <div>
                  <div className="tp-section-label">1. Select Primary Training Goal</div>
                  <div className="tp-goal-cards">
                    {PLAN_GOALS.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        className={`tp-goal-card ${goal === g.id ? 'is-selected' : ''}`}
                        onClick={() => setGoal(g.id)}
                      >
                        <div className="tp-goal-card-head">
                          <strong>{g.label}</strong>
                          <span className="tp-goal-badge">{g.badge}</span>
                        </div>
                        <p>{g.desc}</p>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="tp-builder-params">
                  <div className="tp-section-label">2. Weekly Volume &amp; Periodization Parameters</div>

                  <div className="tp-param-row">
                    <div className="tp-param-head">
                      <label htmlFor="tp-hours">Weekly Training Budget</label>
                      <strong>{hoursPerWeek.toFixed(1)} hrs / week</strong>
                    </div>
                    <input
                      id="tp-hours"
                      type="range"
                      min={3}
                      max={20}
                      step={0.5}
                      value={hoursPerWeek}
                      onChange={(e) => setHoursPerWeek(Number(e.target.value))}
                    />
                    <div className="tp-param-hint">
                      Current 28-day average: {analytics?.avgWeeklyHours28d.toFixed(1) ?? '0.0'} hrs/wk · Age {profile.age} →{' '}
                      {profile.age >= 45 ? '2:1 Masters recovery cadence' : '3:1 Standard recovery cadence'}
                    </div>
                  </div>

                  <div className="tp-param-row">
                    <div className="tp-param-head">
                      <label>Macrocycle Duration</label>
                      <strong>{weeks} weeks (Base → Build → Peak → Taper)</strong>
                    </div>
                    <div className="tp-chip-row">
                      {[4, 8, 12, 16].map((w) => (
                        <button
                          key={w}
                          type="button"
                          className={`wklib-cat-chip ${weeks === w ? 'is-active' : ''}`}
                          onClick={() => setWeeks(w)}
                        >
                          {w} Weeks
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="tp-param-row">
                    <div className="tp-param-head">
                      <label>Scientific Methodology</label>
                    </div>
                    <div className="tp-chip-row">
                      {[
                        { id: 'auto', label: 'Auto (Recommended)' },
                        { id: 'polarized', label: 'Polarized 80/20' },
                        { id: 'pyramidal', label: 'Pyramidal' },
                        { id: 'sweet_spot', label: 'Sweet Spot' },
                      ].map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          className={`wklib-cat-chip ${methodology === m.id ? 'is-active' : ''}`}
                          onClick={() => setMethodology(m.id)}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="tp-param-row">
                    <div className="tp-param-head">
                      <label>Preferred Long Endurance Ride Day</label>
                    </div>
                    <div className="tp-chip-row">
                      {DAYS_OF_WEEK.map((d) => (
                        <button
                          key={d.value}
                          type="button"
                          className={`wklib-cat-chip ${longRideDay === d.value ? 'is-active' : ''}`}
                          onClick={() => setLongRideDay(d.value)}
                        >
                          {d.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="tp-guardrails-preview">
                    <strong>Active Sports-Science Guardrails:</strong>
                    <ul>
                      <li>Anchored directly to your 6-month Banister CTL ({analytics?.currentCtl.toFixed(0) ?? '--'}) &amp; TSB ({analytics?.currentTsb.toFixed(0) ?? '--'}).</li>
                      <li>Enforces ≥ 48 h recovery between high-intensity sessions and age-calibrated CTL ramp limits.</li>
                      <li>Generates a downloadable, ERG-ready Zwift <code>.zwo</code> workout for every training day.</li>
                    </ul>
                  </div>

                  <button
                    type="button"
                    className="btn-primary tp-generate-btn"
                    disabled={generating}
                    onClick={() => void handleGeneratePlan()}
                  >
                    {generating ? 'Synthesizing Periodized Macrocycle…' : `Generate ${weeks}-Week Scientific Training Plan`}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* === TAB 3: WEEKLY SCHEDULE === */}
          {activeTab === 'schedule' && (
            <div className="tp-stack">
              {!activePlan ? (
                <div className="tp-chart-empty">
                  No active training plan yet. Go to <strong>Plan Builder</strong> to generate your scientific macrocycle!
                </div>
              ) : (
                <>
                  <div className="tp-plan-banner">
                    <div>
                      <div className="tp-plan-title">{activePlan.title}</div>
                      <div className="tp-plan-meta">
                        <span>{activePlan.goalLabel}</span> · <span>{activePlan.methodology.toUpperCase()}</span> ·{' '}
                        <span>{activePlan.mesocyclePattern}</span> · <span>{activePlan.hoursPerWeek} h/wk</span> ·{' '}
                        <span>Peak CTL {activePlan.projectedPeakCtl.toFixed(0)}</span> ·{' '}
                        <span>Event TSB +{activePlan.projectedEventTsb.toFixed(0)}</span>
                      </div>
                      <p className="tp-plan-rationale">{activePlan.scientificRationale}</p>
                    </div>
                    <button type="button" className="btn-secondary" onClick={() => setActiveTab('builder')}>
                      Rebuild Plan
                    </button>
                  </div>

                  {activePlan.guardrailNotes.length > 0 && (
                    <div className="tp-guardrails-list">
                      {activePlan.guardrailNotes.map((g, idx) => (
                        <div key={idx} className="tp-guardrail-pill">
                          ✓ {g}
                        </div>
                      ))}
                    </div>
                  )}

                  {activePlan.projectedPmc.length > 2 && (
                    <PmcChartSvg points={activePlan.projectedPmc} title="Projected Forward Banister PMC (Fitness Build & Taper Peak)" />
                  )}

                  {/* Week Selector Tabs */}
                  <div className="tp-week-tabs">
                    {activePlan.weeks.map((wk) => {
                      const col = PHASE_COLORS[wk.phase] ?? '#38bdf8';
                      return (
                        <button
                          key={wk.weekNumber}
                          type="button"
                          className={`tp-week-tab ${expandedWeek === wk.weekNumber ? 'is-active' : ''}`}
                          onClick={() => setExpandedWeek(wk.weekNumber)}
                        >
                          <span className="tp-week-num">W{wk.weekNumber}</span>
                          <span className="tp-week-phase" style={{ color: col }}>
                            {wk.phase}
                          </span>
                          <span className="tp-week-tss">{Math.round(wk.plannedTss)} TSS</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Active Week Details */}
                  {activePlan.weeks
                    .filter((wk) => wk.weekNumber === expandedWeek)
                    .map((wk) => (
                      <div key={wk.weekNumber} className="tp-week-panel">
                        <div className="tp-week-panel-head">
                          <div>
                            <strong>
                              Week {wk.weekNumber} — {wk.phase} Phase
                            </strong>
                            <span className="tp-week-dates"> (starts {wk.startDateIso})</span>
                            <div className="tp-week-focus">{wk.focusSummary}</div>
                          </div>
                          <div className="tp-week-stats">
                            <span>{wk.plannedHours.toFixed(1)} h</span>
                            <span>{Math.round(wk.plannedTss)} TSS</span>
                            <span>End CTL {wk.projectedCtl.toFixed(0)}</span>
                            <span>TSB {wk.projectedTsb >= 0 ? '+' : ''}{wk.projectedTsb.toFixed(0)}</span>
                          </div>
                        </div>

                        <div className="tp-sessions-grid">
                          {wk.sessions.map((sess) => {
                            const isRest = sess.sessionType === 'rest';
                            let parsedSteps: ParsedWorkout | null = null;
                            if (!isRest && sess.zwoXml) {
                              try {
                                parsedSteps = parseZwoXml(sess.zwoXml, sess.id);
                              } catch {
                                parsedSteps = null;
                              }
                            }

                            return (
                              <div
                                key={sess.id}
                                className={`tp-session-card ${isRest ? 'is-rest' : ''} ${sess.completed ? 'is-done' : ''}`}
                              >
                                <div className="tp-sess-head">
                                  <span className="tp-sess-day">
                                    {sess.dayLabel} <small>{sess.dateIso.slice(5)}</small>
                                  </span>
                                  <span className="tp-sess-zone" style={{ background: sess.zoneColor }}>
                                    {sess.zoneFocus}
                                  </span>
                                </div>

                                <div className="tp-sess-title">{sess.title}</div>

                                {!isRest && (
                                  <div className="tp-sess-metrics">
                                    <span>{sess.durationMin} min</span>
                                    <span>{Math.round(sess.targetTss)} TSS</span>
                                    <span>IF {sess.targetIf.toFixed(2)}</span>
                                  </div>
                                )}

                                {parsedSteps && (
                                  <div className="tp-sess-svg">
                                    {renderWorkoutProfileSvg(parsedSteps.steps, parsedSteps.totalDurationSec, {
                                      width: 240,
                                      height: 36,
                                    })}
                                  </div>
                                )}

                                <p className="tp-sess-rationale">{sess.rationale}</p>

                                {!isRest && (
                                  <div className="tp-sess-route" title="Recommended Swiss Pass for this session">
                                    🏔 {sess.recommendedRouteName}
                                  </div>
                                )}

                                <div className="tp-sess-actions">
                                  {!isRest && (
                                    <>
                                      <button
                                        type="button"
                                        className="btn-primary tp-sess-ride-btn"
                                        onClick={() => handleRideSession(sess)}
                                      >
                                        ▶ Ride (ERG)
                                      </button>
                                      <button
                                        type="button"
                                        className="btn-secondary"
                                        onClick={() => handleDownloadSessionZwo(sess)}
                                        title="Download Zwift .zwo file"
                                      >
                                        .zwo
                                      </button>
                                    </>
                                  )}
                                  <button
                                    type="button"
                                    className={`tp-check-btn ${sess.completed ? 'is-checked' : ''}`}
                                    onClick={() => void handleToggleSessionComplete(sess)}
                                    title="Mark session complete"
                                  >
                                    {sess.completed ? '✓ Done' : '○'}
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                </>
              )}
            </div>
          )}

          {/* === TAB 4: STRAVA CONNECT === */}
          {activeTab === 'strava' && (
            <div className="tp-stack">
              <div className="tp-two-col">
                <div className="tp-chart-card">
                  <div className="tp-chart-head">
                    <span>Strava API v3 OAuth2 Setup</span>
                    <span className={`strava-badge ${stravaStatus?.connected ? 'is-connected' : ''}`}>
                      {stravaStatus?.connected ? 'CONNECTED' : stravaStatus?.configured ? 'READY TO CONNECT' : 'NOT CONFIGURED'}
                    </span>
                  </div>

                  <div className="strava-guide">
                    <p>
                      1. Open{' '}
                      <a href="https://www.strava.com/settings/api" target="_blank" rel="noreferrer" className="strava-ext-link">
                        strava.com/settings/api ↗
                      </a>{' '}
                      and create a free personal API application.
                    </p>
                    <p>
                      2. Set <strong>Authorization Callback Domain</strong> to:{' '}
                      <code className="strava-domain-code">{callbackDomain}</code>
                    </p>
                    <p>3. Paste your Client ID &amp; Client Secret below (stored strictly in your local SQLite DB).</p>
                  </div>

                  <form className="strava-form" onSubmit={(e) => void handleSaveStravaConfig(e)}>
                    <div className="profile-field">
                      <label htmlFor="strava-cid">Strava Client ID</label>
                      <input
                        id="strava-cid"
                        type="text"
                        placeholder="e.g. 123456"
                        value={clientId}
                        onChange={(e) => setClientId(e.target.value)}
                      />
                    </div>
                    <div className="profile-field">
                      <label htmlFor="strava-csec">
                        Strava Client Secret {stravaStatus?.hasClientSecret ? '(saved — leave blank to keep)' : ''}
                      </label>
                      <input
                        id="strava-csec"
                        type="password"
                        placeholder={stravaStatus?.hasClientSecret ? '••••••••••••••••' : 'Paste Client Secret'}
                        value={clientSecret}
                        onChange={(e) => setClientSecret(e.target.value)}
                      />
                    </div>
                    <label className="wklib-erg-toggle">
                      <input
                        type="checkbox"
                        checked={autoUpload}
                        onChange={(e) => setAutoUpload(e.target.checked)}
                      />
                      <span>Auto-upload finished AlpenRide exercises (.FIT) to Strava</span>
                    </label>
                    <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                      <button type="submit" className="btn-secondary" disabled={savingStravaCfg}>
                        {savingStravaCfg ? 'Saving…' : 'Save API Credentials'}
                      </button>
                      <button
                        type="button"
                        className="btn-strava"
                        disabled={!stravaStatus?.configured && !clientId.trim()}
                        onClick={() => void handleConnectStrava()}
                      >
                        {stravaStatus?.connected ? 'Reconnect with Strava' : 'Connect with Strava'}
                      </button>
                      {stravaStatus?.connected && (
                        <button type="button" className="btn-secondary" onClick={() => void handleDisconnectStrava()}>
                          Disconnect
                        </button>
                      )}
                    </div>
                  </form>
                </div>

                <div className="tp-chart-card">
                  <div className="tp-chart-head">
                    <span>Connected Athlete &amp; 6-Month Sync</span>
                    <span style={{ fontSize: 11, color: '#94a3b8' }}>
                      Synced Rides: {stravaStatus?.syncedRideCount ?? 0}
                    </span>
                  </div>

                  {stravaStatus?.connected ? (
                    <div className="strava-athlete-box">
                      <div className="strava-athlete-name">{stravaStatus.athleteName || 'Strava Athlete'}</div>
                      <div className="strava-athlete-meta">
                        {stravaStatus.athleteWeightKg ? `Weight: ${stravaStatus.athleteWeightKg} kg` : 'Weight: --'} ·{' '}
                        {stravaStatus.athleteFtpW ? `FTP: ${stravaStatus.athleteFtpW} W` : 'FTP: --'} ·{' '}
                        {stravaStatus.athleteSex ? `Sex: ${stravaStatus.athleteSex}` : 'Sex: --'}
                      </div>

                      {(stravaStatus.athleteWeightKg || stravaStatus.athleteFtpW || stravaStatus.athleteSex) && (
                        <button
                          type="button"
                          className="btn-secondary"
                          style={{ marginTop: 8 }}
                          onClick={() => {
                            const patch: Partial<RiderProfile> = {};
                            if (stravaStatus.athleteWeightKg) patch.weightKg = stravaStatus.athleteWeightKg;
                            if (stravaStatus.athleteFtpW) patch.ftpW = Math.round(stravaStatus.athleteFtpW);
                            if (stravaStatus.athleteSex === 'female' || stravaStatus.athleteSex === 'male') {
                              patch.sex = stravaStatus.athleteSex;
                            }
                            onUpdateProfile(patch);
                            setBannerMsg('Synced Strava athlete weight/FTP/sex into your AlpenRide profile!');
                          }}
                        >
                          Sync Weight / FTP / Sex → AlpenRide Profile
                        </button>
                      )}

                      <div className="strava-sync-controls">
                        <button
                          type="button"
                          className="btn-strava"
                          disabled={stravaSync?.running}
                          onClick={() => void handleTriggerStravaSync()}
                        >
                          {stravaSync?.running ? `Syncing (${stravaSync.phase})…` : '↻ Sync Last 6 Months from Strava'}
                        </button>
                        {stravaStatus.lastSyncAtUnixMs && (
                          <div className="tp-param-hint">
                            Last sync: {new Date(stravaStatus.lastSyncAtUnixMs).toLocaleString()}
                          </div>
                        )}
                      </div>

                      {stravaSync && stravaSync.phase !== 'idle' && (
                        <div className="strava-sync-telemetry">
                          <div>Phase: <strong>{stravaSync.phase}</strong></div>
                          <div>
                            Found: <strong>{stravaSync.totalActivitiesFound}</strong> · New:{' '}
                            <strong>{stravaSync.summariesSaved}</strong> · 1 Hz Streams:{' '}
                            <strong>{stravaSync.streamsFetched}</strong> (Cached: {stravaSync.streamsSkippedCached})
                          </div>
                          {stravaSync.hitRateLimitGuard && (
                            <div style={{ color: '#facc15' }}>
                              Paused at 85% Strava 15-min API limit — press Sync again in 15 min to resume remaining streams.
                            </div>
                          )}
                          {stravaSync.error && <div style={{ color: '#f87171' }}>{stravaSync.error}</div>}
                        </div>
                      )}

                      <div className="strava-ratelimit">
                        <span>
                          API Rate Limit (15m): {stravaStatus.rateLimitShortUsage} / {stravaStatus.rateLimitShortCap}
                        </span>
                        <span>
                          Daily: {stravaStatus.rateLimitDailyUsage} / {stravaStatus.rateLimitDailyCap}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="tp-chart-empty">
                      Connect your Strava account to automatically pull the last 6 months of cycling rides + 1 Hz power/HR streams for your Banister PMC &amp; Training Plan, and upload completed AlpenRide workouts directly to Strava.
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
