import { describe, expect, it } from 'vitest';
import {
  computeEffectiveLthr,
  computeEffectiveMaxHr,
  computeHrZones,
  computePowerZones,
  estimateVo2Max,
  getCogganCategory,
  sanitizeRiderProfile,
} from '../store/riderProfile.js';
import { BUILTIN_WORKOUTS } from './builtInWorkouts.js';
import { WorkoutEngine } from './workoutEngine.js';
import { parseZwoXml, serializeWorkoutToZwo } from './zwoCodec.js';

const SAMPLE_ZWO = `<?xml version="1.0" encoding="UTF-8"?>
<workout_file>
  <author>Test Coach</author>
  <name>Swiss Interval Session</name>
  <description>Warmup, 2x intervals, free ride, cooldown.</description>
  <sportType>bike</sportType>
  <tags><tag name="Threshold" /><tag name="ERG" /></tags>
  <workout>
    <Warmup Duration="120" PowerLow="0.50" PowerHigh="0.80" Cadence="90">
      <textevent timeoffset="10" message="Start easy!" />
    </Warmup>
    <IntervalsT Repeat="2" OnDuration="60" OffDuration="30" OnPower="1.10" OffPower="0.50" Cadence="95" CadenceResting="85" />
    <FreeRide Duration="60" FlatRoad="1" />
    <Cooldown Duration="60" PowerLow="0.65" PowerHigh="0.40" />
  </workout>
</workout_file>`;

describe('Zwift .zwo codec', () => {
  it('parses all block types, expands IntervalsT, and preserves textevents', () => {
    const w = parseZwoXml(SAMPLE_ZWO);
    expect(w.name).toBe('Swiss Interval Session');
    expect(w.author).toBe('Test Coach');
    expect(w.tags).toEqual(['Threshold', 'ERG']);
    // 1 warmup + 2*(on+off) + 1 freeride + 1 cooldown = 7 steps
    expect(w.steps.length).toBe(7);
    expect(w.totalDurationSec).toBe(120 + 2 * (60 + 30) + 60 + 60);
    expect(w.steps[0]!.textEvents).toEqual([{ timeOffsetSec: 10, message: 'Start easy!' }]);
    expect(w.steps[1]!.type).toBe('interval_on');
    expect(w.steps[1]!.powerLow).toBeCloseTo(1.1, 3);
    expect(w.steps[2]!.type).toBe('interval_off');
    expect(w.steps[2]!.cadenceRpm).toBe(85);
    expect(w.steps[5]!.isFreeRide).toBe(true);
    expect(w.steps[5]!.flatRoad).toBe(true);
    expect(w.estimatedTss).toBeGreaterThan(5);
    expect(w.intensityFactor).toBeGreaterThan(0.6);
  });

  it('round-trips serialized .zwo cleanly', () => {
    const parsed = parseZwoXml(SAMPLE_ZWO);
    const xml = serializeWorkoutToZwo(parsed);
    const reparsed = parseZwoXml(xml);
    expect(reparsed.name).toBe(parsed.name);
    expect(reparsed.totalDurationSec).toBe(parsed.totalDurationSec);
    expect(reparsed.steps.length).toBe(parsed.steps.length);
  });

  it('parses all 9 built-in AlpenRide workouts cleanly', () => {
    expect(BUILTIN_WORKOUTS.length).toBeGreaterThanOrEqual(8);
    for (const w of BUILTIN_WORKOUTS) {
      expect(w.steps.length).toBeGreaterThan(2);
      expect(w.totalDurationSec).toBeGreaterThanOrEqual(1200);
      expect(w.estimatedTss).toBeGreaterThan(10);
    }
  });

  it('rejects malformed XML cleanly', () => {
    expect(() => parseZwoXml('<not_a_workout />')).toThrow();
  });
});

describe('WorkoutEngine playback state machine', () => {
  it('interpolates ramps, emits 5-4-3-2-1 pips & section banners, and awards stars', () => {
    const w = parseZwoXml(SAMPLE_ZWO);
    const pips: number[] = [];
    const sections: number[] = [];
    let completed = false;

    const engine = new WorkoutEngine({
      onCountdownPip: (s) => pips.push(s),
      onSectionStart: (b) => sections.push(b.stepIndex),
      onComplete: () => {
        completed = true;
      },
    });

    const startSnap = engine.start(w, 250);
    expect(startSnap.status).toBe('running');
    expect(startSnap.targetPowerW).toBe(125); // 0.50 * 250W
    expect(sections).toEqual([0]);

    // Advance 60 seconds (halfway through 120s ramp 0.50 -> 0.80 => 0.65 * 250 = 163W)
    let snap = startSnap;
    for (let t = 0; t < 60; t++) {
      snap = engine.tick(1.0, snap.targetPowerW);
    }
    expect(snap.stepElapsedSec).toBeCloseTo(60, 1);
    expect(snap.stepRemainingSec).toBeCloseTo(60, 1);
    expect(snap.targetPowerW).toBeGreaterThanOrEqual(160);
    expect(snap.targetPowerW).toBeLessThanOrEqual(165);
    expect(snap.activeTextMessage).toBeNull(); // 10s event expired at 18s

    // Advance remaining 60s of warmup -> should emit 5,4,3,2,1 pips and enter step 1 (110% FTP = 275W)
    for (let t = 0; t < 60; t++) {
      snap = engine.tick(1.0, snap.targetPowerW);
    }
    expect(pips).toEqual([5, 4, 3, 2, 1]);
    expect(snap.activeStepIndex).toBe(1);
    expect(sections).toEqual([0, 1]);
    expect(snap.stepStars[0]).toBe('full');
    expect(snap.targetPowerW).toBe(275);

    // Adjust bias +10% -> 110% of 275W = 303W
    engine.adjustBias(10);
    const biased = engine.getSnapshot();
    expect(biased.intensityBiasPct).toBe(110);
    expect(biased.targetPowerW).toBe(303);

    // Skip through rest to verify completion
    while (engine.getSnapshot().status !== 'completed') {
      engine.skipStep();
    }
    expect(completed).toBe(true);
    expect(engine.getSnapshot().totalRemainingSec).toBe(0);
  });
});

describe('Extended RiderProfile physiology', () => {
  it('migrates v1 profiles safely and computes Tanaka HRmax, LTHR, VO2max & zones', () => {
    const p = sanitizeRiderProfile({ weightKg: 72, heightCm: 178, ftpW: 288, age: 40, sex: 'male' });
    expect(computeEffectiveMaxHr(p)).toBe(180); // 208 - 0.7*40
    expect(computeEffectiveLthr(p)).toBe(158); // 0.88 * 180
    expect(estimateVo2Max(p)).toBeCloseTo(50.2, 1); // 10.8 * 4.0 + 7
    expect(getCogganCategory(4.0, 'male')).toBe('Cat 3 / Very Good');
    expect(getCogganCategory(4.0, 'female')).toBe('Cat 2 / Exceptional');
    expect(computePowerZones(288).length).toBe(7);
    expect(computeHrZones(p).length).toBe(5);
  });
});
