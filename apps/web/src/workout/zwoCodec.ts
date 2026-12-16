import { getZoneForPowerFraction } from '../store/riderProfile.js';

export type WorkoutStepType =
  | 'warmup'
  | 'cooldown'
  | 'ramp'
  | 'steady'
  | 'interval_on'
  | 'interval_off'
  | 'freeride'
  | 'max_effort';

export interface WorkoutTextEvent {
  /** Offset in seconds from the start of the enclosing step */
  timeOffsetSec: number;
  message: string;
}

export interface WorkoutStep {
  index: number;
  type: WorkoutStepType;
  label: string;
  durationSec: number;
  /** Start of step in seconds from workout start */
  startSec: number;
  /** Target power fraction of FTP at start of step (e.g. 0.88 = 88% FTP) */
  powerLow: number;
  /** Target power fraction of FTP at end of step (equals powerLow for steady blocks) */
  powerHigh: number;
  /** Optional target cadence (rpm) */
  cadenceRpm: number | null;
  /** FreeRide / MaxEffort releases ERG mode */
  isFreeRide: boolean;
  /** For FreeRide blocks: true forces flat 0% simulation */
  flatRoad: boolean;
  /** Zwift zone number (1..7) based on mean target power */
  zone: number;
  zoneColor: string;
  textEvents: WorkoutTextEvent[];
}

export interface ParsedWorkout {
  id: string;
  name: string;
  author: string;
  description: string;
  sportType: string;
  category: string;
  tags: string[];
  steps: WorkoutStep[];
  totalDurationSec: number;
  estimatedTss: number;
  intensityFactor: number;
  zwoXml: string;
  /** Optional linked training plan session id */
  planSessionId?: string;
  /** Optional recommended Swiss route id */
  recommendedRouteId?: string;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
}

function escapeXmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function parseAttributes(attrString: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const rx = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(attrString)) !== null) {
    const key = m[1]!.toLowerCase();
    const val = decodeXmlEntities(m[2] ?? m[3] ?? '');
    attrs[key] = val;
  }
  return attrs;
}

function readNumAttr(attrs: Record<string, string>, keys: string[], fallback: number): number {
  for (const k of keys) {
    const raw = attrs[k.toLowerCase()];
    if (raw !== undefined && raw.trim() !== '') {
      const n = Number(raw);
      if (Number.isFinite(n)) return n;
    }
  }
  return fallback;
}

function readOptionalNumAttr(attrs: Record<string, string>, keys: string[]): number | null {
  for (const k of keys) {
    const raw = attrs[k.toLowerCase()];
    if (raw !== undefined && raw.trim() !== '') {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return null;
}

function extractSimpleTagText(xml: string, tagName: string): string {
  const rx = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const m = rx.exec(xml);
  if (!m) return '';
  const body = m[1]!.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  return decodeXmlEntities(body).trim();
}

function parseTextEvents(innerXml: string): WorkoutTextEvent[] {
  const events: WorkoutTextEvent[] = [];
  const rx = /<textevent\b([^>]*)\/?>/gi;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(innerXml)) !== null) {
    const attrs = parseAttributes(m[1] ?? '');
    const msg = attrs['message']?.trim();
    if (!msg) continue;
    const offset = Math.max(0, readNumAttr(attrs, ['timeoffset', 'offset'], 0));
    events.push({ timeOffsetSec: offset, message: msg });
  }
  events.sort((a, b) => a.timeOffsetSec - b.timeOffsetSec);
  return events;
}

function makeStep(
  index: number,
  startSec: number,
  type: WorkoutStepType,
  label: string,
  durationSec: number,
  powerLow: number,
  powerHigh: number,
  cadenceRpm: number | null,
  isFreeRide: boolean,
  flatRoad: boolean,
  textEvents: WorkoutTextEvent[],
): WorkoutStep {
  const safeDur = Math.max(5, Math.round(durationSec));
  const pLo = Math.max(0.2, Math.min(2.5, powerLow));
  const pHi = Math.max(0.2, Math.min(2.5, powerHigh));
  const meanFrac = isFreeRide ? 0.72 : (pLo + pHi) * 0.5;
  const z = getZoneForPowerFraction(meanFrac);
  return {
    index,
    type,
    label,
    durationSec: safeDur,
    startSec,
    powerLow: pLo,
    powerHigh: pHi,
    cadenceRpm: cadenceRpm !== null ? Math.round(Math.max(40, Math.min(140, cadenceRpm))) : null,
    isFreeRide,
    flatRoad,
    zone: isFreeRide ? 2 : z.zone,
    zoneColor: isFreeRide ? '#38bdf8' : z.color,
    textEvents,
  };
}

/**
 * Computes exact estimated IF & TSS for a list of workout steps using 4th-power
 * Normalized Power integration across steady blocks and linear ramps.
 */
export function computeWorkoutMetrics(steps: WorkoutStep[]): {
  totalDurationSec: number;
  intensityFactor: number;
  estimatedTss: number;
} {
  let totalSec = 0;
  let weightedPow4 = 0;

  for (const s of steps) {
    totalSec += s.durationSec;
    const pLo = s.isFreeRide ? 0.75 : s.powerLow;
    const pHi = s.isFreeRide ? 0.75 : s.powerHigh;
    if (Math.abs(pHi - pLo) < 1e-4) {
      weightedPow4 += s.durationSec * Math.pow(pLo, 4);
    } else {
      // Exact integral of (a + (b-a)*u)^4 over u in [0,1] = (b^5 - a^5) / (5*(b - a))
      const meanP4 = (Math.pow(pHi, 5) - Math.pow(pLo, 5)) / (5 * (pHi - pLo));
      weightedPow4 += s.durationSec * meanP4;
    }
  }

  if (totalSec <= 0) {
    return { totalDurationSec: 0, intensityFactor: 0, estimatedTss: 0 };
  }
  const intensityFactor = Math.pow(weightedPow4 / totalSec, 0.25);
  const estimatedTss = (totalSec * intensityFactor * intensityFactor) / 36.0;
  return {
    totalDurationSec: totalSec,
    intensityFactor: Math.round(intensityFactor * 100) / 100,
    estimatedTss: Math.round(estimatedTss),
  };
}

function slugId(name: string): string {
  const clean = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42);
  return `zwo-${clean || 'workout'}`;
}

/**
 * Parses a standard Zwift `.zwo` XML file into AlpenRide's structured `ParsedWorkout` format.
 * Works identically in browser and Node/Vitest environments without DOM dependencies.
 */
export function parseZwoXml(zwoXml: string, idOverride?: string, categoryOverride?: string): ParsedWorkout {
  if (!zwoXml || !zwoXml.includes('<workout')) {
    throw new Error('Invalid .zwo file: missing <workout_file> or <workout> element.');
  }

  const name = extractSimpleTagText(zwoXml, 'name') || 'Untitled Zwift Workout';
  const author = extractSimpleTagText(zwoXml, 'author') || 'AlpenRide';
  const description = extractSimpleTagText(zwoXml, 'description') || '';
  const sportType = extractSimpleTagText(zwoXml, 'sportType') || 'bike';

  const tags: string[] = [];
  const tagRx = /<tag\b([^>]*)\/?>/gi;
  let tm: RegExpExecArray | null;
  while ((tm = tagRx.exec(zwoXml)) !== null) {
    const attrs = parseAttributes(tm[1] ?? '');
    if (attrs['name']?.trim()) tags.push(attrs['name'].trim());
  }

  const workoutBodyMatch = /<workout\b[^>]*>([\s\S]*?)<\/workout>/i.exec(zwoXml);
  if (!workoutBodyMatch) {
    throw new Error('Invalid .zwo file: empty or unclosed <workout> section.');
  }
  const workoutBody = workoutBodyMatch[1]!;

  const steps: WorkoutStep[] = [];
  let cursorSec = 0;

  // Match self-closing OR paired block elements inside <workout>
  const blockRx =
    /<(Warmup|Cooldown|Ramp|SteadyState|IntervalsT|FreeRide|MaxEffort)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/gi;
  let bm: RegExpExecArray | null;

  while ((bm = blockRx.exec(workoutBody)) !== null) {
    const tag = bm[1]!.toLowerCase();
    const attrs = parseAttributes(bm[2] ?? '');
    const inner = bm[3] ?? '';
    const textEvents = parseTextEvents(inner);

    if (tag === 'warmup') {
      const dur = readNumAttr(attrs, ['duration'], 300);
      const pLo = readNumAttr(attrs, ['powerlow', 'power'], 0.45);
      const pHi = readNumAttr(attrs, ['powerhigh', 'power'], 0.75);
      const cad = readOptionalNumAttr(attrs, ['cadence']);
      const step = makeStep(steps.length, cursorSec, 'warmup', 'Warmup', dur, pLo, pHi, cad, false, false, textEvents);
      steps.push(step);
      cursorSec += step.durationSec;
    } else if (tag === 'cooldown') {
      const dur = readNumAttr(attrs, ['duration'], 300);
      const pLo = readNumAttr(attrs, ['powerlow', 'power'], 0.65);
      const pHi = readNumAttr(attrs, ['powerhigh', 'power'], 0.4);
      const cad = readOptionalNumAttr(attrs, ['cadence']);
      // Zwift Cooldown sometimes stores PowerLow > PowerHigh or vice-versa; preserve descending intent if PowerHigh > PowerLow
      const startP = Math.max(pLo, pHi);
      const endP = Math.min(pLo, pHi);
      const step = makeStep(steps.length, cursorSec, 'cooldown', 'Cooldown', dur, startP, endP, cad, false, false, textEvents);
      steps.push(step);
      cursorSec += step.durationSec;
    } else if (tag === 'ramp') {
      const dur = readNumAttr(attrs, ['duration'], 300);
      const pLo = readNumAttr(attrs, ['powerlow', 'power'], 0.6);
      const pHi = readNumAttr(attrs, ['powerhigh', 'power'], 0.9);
      const cad = readOptionalNumAttr(attrs, ['cadence']);
      const dirLabel = pHi >= pLo ? 'Ramp Up' : 'Ramp Down';
      const step = makeStep(steps.length, cursorSec, 'ramp', dirLabel, dur, pLo, pHi, cad, false, false, textEvents);
      steps.push(step);
      cursorSec += step.durationSec;
    } else if (tag === 'steadystate') {
      const dur = readNumAttr(attrs, ['duration'], 180);
      const p = readNumAttr(attrs, ['power', 'powerlow', 'powerhigh'], 0.75);
      const cad = readOptionalNumAttr(attrs, ['cadence']);
      const z = getZoneForPowerFraction(p);
      const label = `${z.shortName} ${z.name}`;
      const step = makeStep(steps.length, cursorSec, 'steady', label, dur, p, p, cad, false, false, textEvents);
      steps.push(step);
      cursorSec += step.durationSec;
    } else if (tag === 'intervalst') {
      const repeat = Math.max(1, Math.min(60, Math.round(readNumAttr(attrs, ['repeat'], 3))));
      const onDur = readNumAttr(attrs, ['onduration'], 120);
      const offDur = readNumAttr(attrs, ['offduration'], 120);
      const onP = readNumAttr(attrs, ['onpower', 'poweronhigh', 'poweronlow'], 1.05);
      const offP = readNumAttr(attrs, ['offpower', 'poweroffhigh', 'powerofflow'], 0.5);
      const cadOn = readOptionalNumAttr(attrs, ['cadence']);
      const cadOff = readOptionalNumAttr(attrs, ['cadenceresting']);
      const zOn = getZoneForPowerFraction(onP);

      // Distribute textevents across expanded interval sub-blocks by relative time offset
      const cycleDur = Math.max(5, Math.round(onDur)) + Math.max(5, Math.round(offDur));
      for (let r = 0; r < repeat; r++) {
        const repStart = r * cycleDur;
        const onStart = repStart;
        const onEnd = repStart + Math.max(5, Math.round(onDur));
        const offEnd = repStart + cycleDur;

        const onEvents = textEvents
          .filter((ev) => ev.timeOffsetSec >= onStart && ev.timeOffsetSec < onEnd)
          .map((ev) => ({ timeOffsetSec: ev.timeOffsetSec - onStart, message: ev.message }));
        const offEvents = textEvents
          .filter((ev) => ev.timeOffsetSec >= onEnd && ev.timeOffsetSec < offEnd)
          .map((ev) => ({ timeOffsetSec: ev.timeOffsetSec - onEnd, message: ev.message }));

        const onStep = makeStep(
          steps.length,
          cursorSec,
          'interval_on',
          `Interval ${r + 1}/${repeat} · ${zOn.shortName} Work`,
          onDur,
          onP,
          onP,
          cadOn,
          false,
          false,
          onEvents,
        );
        steps.push(onStep);
        cursorSec += onStep.durationSec;

        const offStep = makeStep(
          steps.length,
          cursorSec,
          'interval_off',
          `Interval ${r + 1}/${repeat} · Recovery`,
          offDur,
          offP,
          offP,
          cadOff,
          false,
          false,
          offEvents,
        );
        steps.push(offStep);
        cursorSec += offStep.durationSec;
      }
    } else if (tag === 'freeride') {
      const dur = readNumAttr(attrs, ['duration'], 300);
      const flatRoad = readNumAttr(attrs, ['flatroad'], 0) >= 1;
      const cad = readOptionalNumAttr(attrs, ['cadence']);
      const step = makeStep(
        steps.length,
        cursorSec,
        'freeride',
        flatRoad ? 'Free Ride (Flat)' : 'Free Ride (Sim)',
        dur,
        0.75,
        0.75,
        cad,
        true,
        flatRoad,
        textEvents,
      );
      steps.push(step);
      cursorSec += step.durationSec;
    } else if (tag === 'maxeffort') {
      const dur = readNumAttr(attrs, ['duration'], 30);
      const step = makeStep(
        steps.length,
        cursorSec,
        'max_effort',
        'Max Effort Sprint',
        dur,
        1.6,
        1.6,
        null,
        true,
        true,
        textEvents,
      );
      steps.push(step);
      cursorSec += step.durationSec;
    }
  }

  if (steps.length === 0) {
    throw new Error('Invalid .zwo file: no recognized workout blocks found inside <workout>.');
  }

  const metrics = computeWorkoutMetrics(steps);
  const inferredCategory =
    categoryOverride ??
    (tags[0] ||
      (metrics.intensityFactor >= 0.9
        ? 'VO2max / Threshold'
        : metrics.intensityFactor >= 0.8
          ? 'Sweet Spot / Tempo'
          : 'Endurance / Base'));

  return {
    id: idOverride ?? slugId(name),
    name,
    author,
    description,
    sportType,
    category: inferredCategory,
    tags,
    steps,
    totalDurationSec: metrics.totalDurationSec,
    estimatedTss: metrics.estimatedTss,
    intensityFactor: metrics.intensityFactor,
    zwoXml,
  };
}

/**
 * Serializes a `ParsedWorkout` back into standard Zwift `.zwo` XML.
 */
export function serializeWorkoutToZwo(workout: ParsedWorkout): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<workout_file>',
    `  <author>${escapeXmlAttr(workout.author || 'AlpenRide')}</author>`,
    `  <name>${escapeXmlAttr(workout.name)}</name>`,
    `  <description>${escapeXmlAttr(workout.description || '')}</description>`,
    `  <sportType>${escapeXmlAttr(workout.sportType || 'bike')}</sportType>`,
    '  <tags>',
    ...workout.tags.map((t) => `    <tag name="${escapeXmlAttr(t)}" />`),
    '  </tags>',
    '  <workout>',
  ];

  for (const s of workout.steps) {
    const cadAttr = s.cadenceRpm ? ` Cadence="${s.cadenceRpm}"` : '';
    const hasEvents = s.textEvents.length > 0;
    let tagName = 'SteadyState';
    let attrs = `Duration="${Math.round(s.durationSec)}" Power="${s.powerLow.toFixed(3)}"${cadAttr}`;

    if (s.type === 'warmup') {
      tagName = 'Warmup';
      attrs = `Duration="${Math.round(s.durationSec)}" PowerLow="${s.powerLow.toFixed(3)}" PowerHigh="${s.powerHigh.toFixed(3)}"${cadAttr}`;
    } else if (s.type === 'cooldown') {
      tagName = 'Cooldown';
      attrs = `Duration="${Math.round(s.durationSec)}" PowerLow="${s.powerLow.toFixed(3)}" PowerHigh="${s.powerHigh.toFixed(3)}"${cadAttr}`;
    } else if (s.type === 'ramp') {
      tagName = 'Ramp';
      attrs = `Duration="${Math.round(s.durationSec)}" PowerLow="${s.powerLow.toFixed(3)}" PowerHigh="${s.powerHigh.toFixed(3)}"${cadAttr}`;
    } else if (s.type === 'freeride') {
      tagName = 'FreeRide';
      attrs = `Duration="${Math.round(s.durationSec)}" FlatRoad="${s.flatRoad ? 1 : 0}"${cadAttr}`;
    } else if (s.type === 'max_effort') {
      tagName = 'MaxEffort';
      attrs = `Duration="${Math.round(s.durationSec)}"`;
    }

    if (!hasEvents) {
      lines.push(`    <${tagName} ${attrs} />`);
    } else {
      lines.push(`    <${tagName} ${attrs}>`);
      for (const ev of s.textEvents) {
        lines.push(
          `      <textevent timeoffset="${Math.round(ev.timeOffsetSec)}" message="${escapeXmlAttr(ev.message)}" />`,
        );
      }
      lines.push(`    </${tagName}>`);
    }
  }

  lines.push('  </workout>', '</workout_file>');
  return lines.join('\n');
}
