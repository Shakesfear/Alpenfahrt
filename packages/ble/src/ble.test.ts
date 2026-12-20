import { describe, expect, it } from 'vitest';
import { BleDeviceManager } from './bleManager.js';
import { computeCrankCadenceRpm, parseCyclingPowerMeasurement } from './cpsCodec.js';
import {
  encodeFtmsIndoorBikeSimulation,
  encodeFtmsRequestControl,
  encodeFtmsTargetInclination,
  encodeFtmsTargetPower,
  parseCrossTrainerData,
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

  it('decodes FTMS Cross Trainer Data (0x2ACE) and encodes Target Inclination (0x03)', () => {
    // Flags: bit0=0 (inst speed), bit3=1 (step/min + avg step rate), bit7=1 (resistance), bit8=1 (power), bit11=1 (HR)
    const flags = 0x0008 | 0x0080 | 0x0100 | 0x0800;
    const buf = new ArrayBuffer(15);
    const view = new DataView(buf);
    view.setUint16(0, flags, true);
    view.setUint16(2, 1850, true); // 18.50 km/h
    view.setUint16(4, 132, true); // 132 steps/min
    view.setUint16(6, 128, true); // avg step rate
    view.setInt16(8, 16, true); // resistance level
    view.setInt16(10, 175, true); // 175 W
    view.setUint8(12, 141); // 141 BPM

    const parsed = parseCrossTrainerData(view);
    expect(parsed.speedKmh).toBeCloseTo(18.5, 2);
    expect(parsed.cadenceRpm).toBe(132);
    expect(parsed.resistanceLevel).toBe(16);
    expect(parsed.powerW).toBe(175);
    expect(parsed.heartRateBpm).toBe(141);

    const inc = encodeFtmsTargetInclination(6.5);
    const iv = new DataView(inc.buffer);
    expect(iv.getUint8(0)).toBe(0x03);
    expect(iv.getInt16(1, true)).toBe(65);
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

  it('parses shifted / concatenated multi-frame Tacx FE-C notifications (Page 25 + Page 16)', () => {
    const page25 = wrapAntFecFrame(new Uint8Array([0x19, 0x02, 92, 0x00, 0x00, 0xfa, 0x00, 0x00])); // 250 W, 92 rpm
    const page16 = wrapAntFecFrame(new Uint8Array([0x10, 0x01, 0x00, 0x00, 0x10, 0x27, 0xff, 0x00])); // 10000 * 0.001 m/s = 36 km/h
    const combined = new Uint8Array(1 + page25.length + page16.length);
    combined[0] = 0x00; // leading noise byte
    combined.set(page25, 1);
    combined.set(page16, 1 + page25.length);

    const parsed = parseFecFrame(new DataView(combined.buffer));
    expect(parsed?.powerW).toBe(250);
    expect(parsed?.cadenceRpm).toBe(92);
    expect(parsed?.speedKmh).toBeCloseTo(36.0, 2);
  });
});

describe('Cycling Power Service (0x2A63) & Multi-Channel Fusion', () => {
  it('decodes CPS instantaneous power and crank revolution cadence with uint16 rollover', () => {
    // Flags: bit0 balance (1B), bit5 crank rev data (4B) => 0x0021
    const buf = new ArrayBuffer(9);
    const view = new DataView(buf);
    view.setUint16(0, 0x0021, true);
    view.setInt16(2, 238, true); // 238 W
    view.setUint8(4, 100); // 50% balance
    view.setUint16(5, 65535, true); // revs just before rollover
    view.setUint16(7, 65024, true); // time 1/1024s
    const p1 = parseCyclingPowerMeasurement(view);
    expect(p1?.powerW).toBe(238);
    expect(p1?.cumulativeCrankRevs).toBe(65535);

    // 1.5 revs? Use 2 revs in 1.333s (1365 ticks) -> 90 rpm, crossing uint16 rollover
    const rpm = computeCrankCadenceRpm(65535, 65024, 1, (65024 + 1365) % 65536);
    expect(rpm).not.toBeNull();
    expect(rpm!).toBeCloseTo(90.0, 0);
  });

  it('prevents a silent 0W FTMS channel from overwriting a live CPS/FE-C power channel', () => {
    const mgr = new BleDeviceManager();
    const t0 = 1_700_000_000_000;
    mgr.ingestTrainerTelemetry('cps', 215, null, null, undefined, t0);
    mgr.ingestTrainerTelemetry('fec', 214, 88, 32, undefined, t0 + 100);
    // Stuck FTMS reports 0 W -> must NOT zero out active 215 W CPS signal!
    mgr.ingestTrainerTelemetry('ftms', 0, 0, 0, undefined, t0 + 200);
    expect(mgr.getStatus().trainer.powerW).toBe(215);
    expect(mgr.getStatus().trainer.cadenceRpm).toBe(88);
    expect(mgr.getStatus().trainer.activeTelemetrySource).toBe('cps');

    // When active CPS channel itself drops to 0 W (rider stops pedaling), drop immediately!
    mgr.ingestTrainerTelemetry('cps', 0, 0, null, undefined, t0 + 400);
    expect(mgr.getStatus().trainer.powerW).toBe(0);

    // If a lower-priority channel (FE-C) is still delivering live watts right after CPS drops to 0 W, it takes over immediately
    mgr.ingestTrainerTelemetry('fec', 240, 90, 34, undefined, t0 + 500);
    expect(mgr.getStatus().trainer.powerW).toBe(240);
    expect(mgr.getStatus().trainer.activeTelemetrySource).toBe('fec');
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

  it('starts idle with 0 W and reports isTrainerConnecting() with cleared telemetry during pairing', async () => {
    const mgr = new BleDeviceManager();
    expect(mgr.isTrainerConnected()).toBe(false);
    expect(mgr.isTrainerConnecting()).toBe(false);
    expect(mgr.getLivePowerW()).toBe(0);
    expect(mgr.getLiveCadenceRpm()).toBe(0);

    // Seed live telemetry, then trigger connectTrainer() with a pending requestDevice -> scanning + cleared to 0 W
    mgr.ingestTrainerTelemetry('ftms', 195, 84, 30, undefined, Date.now());
    expect(mgr.getLivePowerW()).toBe(195);
    expect(mgr.getLiveCadenceRpm()).toBe(84);

    let rejectPicker!: (err: Error) => void;
    const origDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, 'bluetooth');
    Object.defineProperty(globalThis.navigator, 'bluetooth', {
      configurable: true,
      value: {
        requestDevice: () =>
          new Promise((_, reject) => {
            rejectPicker = reject;
          }),
      },
    });
    try {
      const connectPromise = mgr.connectTrainer();
      expect(mgr.isTrainerConnecting()).toBe(true);
      expect(mgr.isTrainerConnected()).toBe(false);
      expect(mgr.getLivePowerW()).toBe(0);
      expect(mgr.getLiveCadenceRpm()).toBe(0);

      rejectPicker(new Error('User cancelled the requestDevice() chooser.'));
      await connectPromise;
      expect(mgr.getStatus().trainer.state).toBe('idle');
      expect(mgr.isTrainerConnecting()).toBe(false);
      expect(mgr.getLivePowerW()).toBe(0);
    } finally {
      if (origDesc) {
        Object.defineProperty(globalThis.navigator, 'bluetooth', origDesc);
      } else {
        delete (globalThis.navigator as unknown as { bluetooth?: unknown }).bluetooth;
      }
    }
  });

  it('pauses trainer simulation GATT writes while HRM is scanning/handshaking and resumes afterward', async () => {
    const mgr = new BleDeviceManager();
    const writes: Uint8Array[] = [];
    const internal = mgr as unknown as {
      trainerStatus: { state: string };
      ftmsControlChar: { writeValueWithoutResponse: (d: Uint8Array) => Promise<void>; properties: { writeWithoutResponse: boolean } };
      lastSimSentMs: number;
    };
    internal.trainerStatus.state = 'connected';
    internal.ftmsControlChar = {
      properties: { writeWithoutResponse: true },
      writeValueWithoutResponse: async (d: Uint8Array) => {
        writes.push(d);
      },
    };
    internal.lastSimSentMs = -10_000;

    let rejectHrm!: (err: Error) => void;
    const origDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, 'bluetooth');
    Object.defineProperty(globalThis.navigator, 'bluetooth', {
      configurable: true,
      value: {
        requestDevice: () =>
          new Promise((_, reject) => {
            rejectHrm = reject;
          }),
      },
    });
    try {
      const hrmPromise = mgr.connectHrm();
      expect(mgr.isHrmConnecting()).toBe(true);

      // Simulation update queued while HRM picker is open — must NOT write to trainer yet
      mgr.sendSimulationTarget({
        effectiveGrade: 0.05,
        headwindMs: 0,
        crr: 0.004,
        cw: 0.21,
        surface: 'asphalt',
      });
      await Promise.resolve();
      expect(writes).toHaveLength(0);

      // Once HRM pairing closes, pending trainer simulation write flushes immediately
      rejectHrm(new Error('User cancelled the requestDevice() chooser.'));
      await hrmPromise;
      await Promise.resolve();
      expect(mgr.isHrmConnecting()).toBe(false);
      expect(writes).toHaveLength(1);
    } finally {
      if (origDesc) {
        Object.defineProperty(globalThis.navigator, 'bluetooth', origDesc);
      } else {
        delete (globalThis.navigator as unknown as { bluetooth?: unknown }).bluetooth;
      }
    }
  });

  it('resets a stale GATT handle without auto-reconnect, subscribes CPS first, records errors, and suppresses idle sim floods', async () => {
    const mgr = new BleDeviceManager();
    const order: string[] = [];
    let disconnects = 0;
    let connects = 0;
    const deviceTarget = new EventTarget();
    const cpsChar = new EventTarget();
    Object.assign(cpsChar, {
      startNotifications: async () => {
        order.push('cps:notify');
        return cpsChar;
      },
      stopNotifications: async () => cpsChar,
    });
    const gatt = {
      connected: true,
      disconnect: () => {
        disconnects++;
        gatt.connected = false;
        deviceTarget.dispatchEvent(new Event('gattserverdisconnected'));
      },
      connect: async () => {
        connects++;
        gatt.connected = true;
        return gatt;
      },
      getPrimaryService: async (uuid: string | number) => {
        order.push(`svc:${String(uuid)}`);
        if (uuid === 0x1818) {
          return {
            getCharacteristic: async () => cpsChar,
          };
        }
        throw new Error('service missing');
      },
    };
    const fakeDevice = Object.assign(deviceTarget, { id: 'tacx-1', name: 'Tacx NEO Bike', gatt });
    const origDesc = Object.getOwnPropertyDescriptor(globalThis.navigator, 'bluetooth');
    Object.defineProperty(globalThis.navigator, 'bluetooth', {
      configurable: true,
      value: { requestDevice: async () => fakeDevice },
    });
    try {
      await mgr.connectTrainer();
      expect(disconnects).toBe(1);
      expect(connects).toBe(1);
      expect(order[0]).toBe(`svc:${0x1818}`);
      expect(mgr.isTrainerConnected()).toBe(true);
      const dbg = mgr.getChannelDebug();
      expect(dbg.wasConn).toBe(true);
      expect(dbg.ch).toBe('CPS');
      expect(dbg.errs.cps).toBeUndefined();
      expect(dbg.errs.ftms).toContain('service missing');
      expect(dbg.errs.fec).toContain('service missing');

      // Initial simulation target writes once; repeated stationary identical target is suppressed
      const writes: Uint8Array[] = [];
      const internal = mgr as unknown as {
        ftmsControlChar: { writeValueWithoutResponse: (d: Uint8Array) => Promise<void>; properties: { writeWithoutResponse: boolean } };
        lastSimSentMs: number;
      };
      internal.ftmsControlChar = {
        properties: { writeWithoutResponse: true },
        writeValueWithoutResponse: async (d: Uint8Array) => {
          writes.push(d);
        },
      };
      mgr.sendSimulationTarget({ effectiveGrade: 0.02, headwindMs: 0, crr: 0.004, cw: 0.21, surface: 'asphalt', speedMs: 0 });
      await Promise.resolve();
      expect(writes).toHaveLength(1);
      // Even well past the 8 s keepalive, identical stationary target must NOT flood BLE writes
      internal.lastSimSentMs = performance.now() - 20_000;
      mgr.sendSimulationTarget({ effectiveGrade: 0.02, headwindMs: 0, crr: 0.004, cw: 0.21, surface: 'asphalt', speedMs: 0 });
      await Promise.resolve();
      expect(writes).toHaveLength(1);
    } finally {
      if (origDesc) {
        Object.defineProperty(globalThis.navigator, 'bluetooth', origDesc);
      } else {
        delete (globalThis.navigator as unknown as { bluetooth?: unknown }).bluetooth;
      }
    }
  });

  it('does not flood GATT writes while stationary on non-asphalt surfaces', async () => {
    const mgr = new BleDeviceManager();
    const writes: Uint8Array[] = [];
    const internal = mgr as unknown as {
      trainerStatus: { state: string; roadFeelEnabled: boolean };
      ftmsControlChar: {
        writeValueWithoutResponse: (d: Uint8Array) => Promise<void>;
        properties: { writeWithoutResponse: boolean };
      };
      tacxFecWriteChar: {
        writeValueWithoutResponse: (d: Uint8Array) => Promise<void>;
        properties: { writeWithoutResponse: boolean };
      };
      lastSentGradePct: number;
      lastSentHeadwindMs: number;
      lastSentSurface: string;
      lastSimSentMs: number;
    };
    internal.trainerStatus.state = 'connected';
    internal.trainerStatus.roadFeelEnabled = true;
    const sink = {
      properties: { writeWithoutResponse: true },
      writeValueWithoutResponse: async (d: Uint8Array) => {
        writes.push(d);
      },
    };
    internal.ftmsControlChar = sink;
    internal.tacxFecWriteChar = sink;
    internal.lastSentGradePct = 4.0;
    internal.lastSentHeadwindMs = 0;
    internal.lastSentSurface = 'asphalt';
    internal.lastSimSentMs = performance.now();

    for (let i = 0; i < 10; i++) {
      mgr.sendSimulationTarget({
        effectiveGrade: 0.04,
        headwindMs: 0,
        crr: 0.0095,
        cw: 0.21,
        surface: 'cobblestone',
        speedMs: 0,
      });
      await Promise.resolve();
    }
    expect(writes).toHaveLength(0);
  });

  it('tracks power-channel freshness independently from speed-only channels', () => {
    const mgr = new BleDeviceManager();
    const oldMs = Date.now() - 5000;
    const freshMs = Date.now();
    mgr.ingestTrainerTelemetry('cps', 250, null, null, undefined, oldMs);
    mgr.ingestTrainerTelemetry('ftms', null, null, 31.2, undefined, freshMs);
    expect(mgr.getLivePowerW()).toBe(0);
  });

  it('exposes trainer-rebroadcast HR when no dedicated strap is paired and keeps FTMS average power separate', () => {
    // Bit 0=0 (speed), Bit 7=0x0080 (avg power only), Bit 9=0x0200 (HR)
    const buf = new ArrayBuffer(7);
    const v = new DataView(buf);
    v.setUint16(0, 0x0080 | 0x0200, true);
    v.setUint16(2, 3000, true);
    v.setInt16(4, 210, true); // Average Power
    v.setUint8(6, 147); // HR
    const parsed = parseIndoorBikeData(v);
    expect(parsed.powerW).toBeNull();
    expect(parsed.averagePowerW).toBe(210);
    expect(parsed.heartRateBpm).toBe(147);

    const mgr = new BleDeviceManager();
    const internal = mgr as unknown as {
      onFtmsIndoorBikeData: (ev: { target: { value: DataView } }) => void;
    };
    internal.onFtmsIndoorBikeData({ target: { value: v } });
    expect(mgr.getLiveHeartRateBpm()).toBe(147);
    mgr.dispose();
  });
});
