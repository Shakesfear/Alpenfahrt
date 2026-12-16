import { describe, expect, it } from 'vitest';
import { BleDeviceManager } from './bleManager.js';
import {
  encodeFtmsIndoorBikeSimulation,
  encodeFtmsRequestControl,
  encodeFtmsTargetPower,
  parseFtmsControlPointResponse,
  parseIndoorBikeData,
} from './ftmsCodec.js';
import { parseHeartRateMeasurement } from './hrmCodec.js';
import {
  encodeFecTargetPower,
  encodeFecTrackResistance,
  encodeTacxRoadFeel,
  parseFecFrame,
  wrapAntFecFrame,
} from './tacxFecCodec.js';

describe('FTMS (0x1826) Binary Codecs', () => {
  it('decodes FTMS Indoor Bike Data (speed, cadence, power, resistance, HR)', () => {
    // Flags: bit0=0 (inst speed present), bit2=1 (cadence), bit5=1 (resistance), bit6=1 (power), bit9=1 (HR)
    const flags = 0x0004 | 0x0020 | 0x0040 | 0x0200;
    const buf = new ArrayBuffer(11);
    const view = new DataView(buf);
    view.setUint16(0, flags, true);
    view.setUint16(2, 3250, true); // 32.50 km/h
    view.setUint16(4, 176, true); // 88.0 rpm (0.5 rpm units)
    view.setInt16(6, 12, true); // resistance level
    view.setInt16(8, 265, true); // 265 W
    view.setUint8(10, 152); // 152 BPM

    const parsed = parseIndoorBikeData(view);
    expect(parsed.speedKmh).toBeCloseTo(32.5, 2);
    expect(parsed.cadenceRpm).toBeCloseTo(88.0, 2);
    expect(parsed.resistanceLevel).toBe(12);
    expect(parsed.powerW).toBe(265);
    expect(parsed.heartRateBpm).toBe(152);
  });

  it('encodes FTMS Indoor Bike Simulation parameters including negative downhill drive grades', () => {
    const climb = encodeFtmsIndoorBikeSimulation({
      windSpeedMs: 3.5,
      gradePercent: 8.25,
      crr: 0.0095,
      cw: 0.42,
    });
    const cv = new DataView(climb.buffer);
    expect(cv.getUint8(0)).toBe(0x11);
    expect(cv.getInt16(1, true)).toBe(3500); // 3.5 m/s
    expect(cv.getInt16(3, true)).toBe(825); // +8.25%
    expect(cv.getUint8(5)).toBe(95); // 0.0095 Crr
    expect(cv.getUint8(6)).toBe(42); // 0.42 kg/m

    const descent = encodeFtmsIndoorBikeSimulation({
      windSpeedMs: -2.0,
      gradePercent: -6.5,
      crr: 0.004,
      cw: 0.35,
    });
    const dv = new DataView(descent.buffer);
    expect(dv.getInt16(1, true)).toBe(-2000);
    expect(dv.getInt16(3, true)).toBe(-650); // -6.5% downhill drive!
  });

  it('encodes ERG target power, request control, and parses control point responses', () => {
    expect(Array.from(encodeFtmsRequestControl())).toEqual([0x00]);
    const erg = encodeFtmsTargetPower(280);
    const v = new DataView(erg.buffer);
    expect(v.getUint8(0)).toBe(0x05);
    expect(v.getInt16(1, true)).toBe(280);

    const respBuf = new Uint8Array([0x80, 0x11, 0x01]);
    const resp = parseFtmsControlPointResponse(new DataView(respBuf.buffer));
    expect(resp).toEqual({ requestOpCode: 0x11, resultCode: 0x01, ok: true });
  });
});

describe('Heart Rate Monitor (0x2A37) Binary Codec', () => {
  it('decodes 8-bit BPM, sensor contact, energy, and RR intervals', () => {
    // Flags: 8-bit HR (0), contact supported & detected (0b11 << 1 = 0x06), energy (0x08), RR (0x10)
    const flags = 0x06 | 0x08 | 0x10;
    const buf = new ArrayBuffer(8);
    const view = new DataView(buf);
    view.setUint8(0, flags);
    view.setUint8(1, 164); // 164 BPM
    view.setUint16(2, 420, true); // 420 kJ
    view.setUint16(4, 375, true); // 375 / 1024 * 1000 = 366.2 ms
    view.setUint16(6, 384, true); // 384 / 1024 * 1000 = 375.0 ms

    const hr = parseHeartRateMeasurement(view);
    expect(hr).not.toBeNull();
    expect(hr!.bpm).toBe(164);
    expect(hr!.sensorContactSupported).toBe(true);
    expect(hr!.sensorContactDetected).toBe(true);
    expect(hr!.energyExpendedKj).toBe(420);
    expect(hr!.rrIntervalsMs).toHaveLength(2);
    expect(hr!.rrIntervalsMs[1]).toBeCloseTo(375.0, 2);
  });

  it('decodes 16-bit BPM packets accurately', () => {
    const buf = new ArrayBuffer(3);
    const view = new DataView(buf);
    view.setUint8(0, 0x01); // 16-bit HR flag
    view.setUint16(1, 192, true);
    const hr = parseHeartRateMeasurement(view);
    expect(hr?.bpm).toBe(192);
  });

  it('decodes Garmin HRM-Pro Plus off-body contact=false zero-BPM wakeup packet', () => {
    // Flags: 8-bit HR, contact supported (bit2=1) but NOT detected (bit1=0) -> 0x04
    const buf = new ArrayBuffer(2);
    const view = new DataView(buf);
    view.setUint8(0, 0x04);
    view.setUint8(1, 0);
    const hr = parseHeartRateMeasurement(view);
    expect(hr).not.toBeNull();
    expect(hr!.bpm).toBe(0);
    expect(hr!.sensorContactSupported).toBe(true);
    expect(hr!.sensorContactDetected).toBe(false);
  });
});

describe('Tacx FE-C over BLE & NEO Road Feel Codecs', () => {
  it('encodes valid XOR-checksummed ANT+ FE-C Track Resistance & Road Feel frames', () => {
    const track = encodeFecTrackResistance(7.5, 0.004);
    expect(track.length).toBe(13);
    expect(track[0]).toBe(0xa4);
    expect(track[4]).toBe(0x33); // Page 51
    // Verify grade (7.5 + 200) * 100 = 20750
    const rawGrade = track[9]! | (track[10]! << 8);
    expect(rawGrade).toBe(20750);

    const cobbles = encodeTacxRoadFeel('cobblestone', 80);
    expect(cobbles[4]).toBe(0xfc); // Tacx Road Feel page
    expect(cobbles[6]).toBe(3); // Cobblestones pattern
    expect(cobbles[7]).toBe(80); // 80% intensity

    const asphaltOff = encodeTacxRoadFeel('asphalt', 80);
    expect(asphaltOff[6]).toBe(0);
    expect(asphaltOff[7]).toBe(0);

    const fecErg = encodeFecTargetPower(275.5);
    expect(fecErg.length).toBe(13);
    expect(fecErg[0]).toBe(0xa4);
    expect(fecErg[4]).toBe(0x31); // Page 49 Target Power
    const rawQuarterW = fecErg[10]! | (fecErg[11]! << 8);
    expect(rawQuarterW).toBe(1102); // 275.5 * 4
  });

  it('parses incoming Tacx FE-C Page 25 (Power & Cadence) and rejects corrupt checksums', () => {
    const page25 = new Uint8Array([0x19, 0x01, 86, 0x00, 0x00, 0x3b, 0x01, 0x00]);
    // 12-bit power = 0x13B = 315 W, cadence = 86 rpm
    const frame = wrapAntFecFrame(page25);
    const parsed = parseFecFrame(new DataView(frame.buffer));
    expect(parsed).toEqual({ cadenceRpm: 86, powerW: 315 });

    // Corrupt checksum -> returns null
    frame[12] = (frame[12] ?? 0) ^ 0xff;
    expect(parseFecFrame(new DataView(frame.buffer))).toBeNull();
  });
});

describe('BleDeviceManager ERG Mode & Status', () => {
  it('toggles ERG mode, clamps target wattage, and notifies subscribers', () => {
    const mgr = new BleDeviceManager();
    const events: Array<{ ergEnabled: boolean; ergTargetW: number }> = [];
    const unsub = mgr.subscribe((ev) => {
      events.push({ ergEnabled: ev.trainer.ergEnabled, ergTargetW: ev.trainer.ergTargetW });
    });

    expect(mgr.getStatus().trainer.ergEnabled).toBe(false);
    mgr.setErgMode(true, 265);
    expect(mgr.getStatus().trainer.ergEnabled).toBe(true);
    expect(mgr.getStatus().trainer.ergTargetW).toBe(265);

    mgr.setErgMode(true, 9999);
    expect(mgr.getStatus().trainer.ergTargetW).toBe(1500);

    mgr.setErgMode(false, 10);
    expect(mgr.getStatus().trainer.ergEnabled).toBe(false);
    expect(mgr.getStatus().trainer.ergTargetW).toBe(30);

    expect(events.length).toBeGreaterThanOrEqual(4);
    unsub();
  });
});
