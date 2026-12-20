/**
 * Bluetooth SIG Fitness Machine Service (FTMS 0x1826) binary codecs:
 * - Indoor Bike Data (0x2AD2) decoder
 * - Fitness Machine Control Point (0x2AD9) encoders (Request Control, Start, Simulation, ERG)
 */

export interface IndoorBikeData {
  speedKmh: number | null;
  cadenceRpm: number | null;
  powerW: number | null;
  averagePowerW: number | null;
  resistanceLevel: number | null;
  heartRateBpm: number | null;
}

export interface FtmsSimulationParams {
  /** Headwind speed in m/s (+ headwind, - tailwind) */
  windSpeedMs: number;
  /** Road grade in percent (e.g., +8.25 for +8.25%, -6.0 for -6.0% downhill drive) */
  gradePercent: number;
  /** Rolling resistance coefficient (e.g., 0.0040 dry asphalt, 0.0095 cobbles) */
  crr: number;
  /** Aerodynamic drag coefficient cw = 0.5 * rho * CdA in kg/m (e.g., 0.40) */
  cw: number;
}

export interface FtmsControlResponse {
  requestOpCode: number;
  resultCode: number;
  ok: boolean;
}

/**
 * Decode FTMS Indoor Bike Data characteristic (0x2AD2) per Bluetooth FTMS v1.0 Section 4.9.
 */
export function parseIndoorBikeData(data: DataView): IndoorBikeData {
  const result: IndoorBikeData = {
    speedKmh: null,
    cadenceRpm: null,
    powerW: null,
    averagePowerW: null,
    resistanceLevel: null,
    heartRateBpm: null,
  };

  if (data.byteLength < 2) return result;
  const flags = data.getUint16(0, true);
  let offset = 2;

  const canRead = (bytes: number) => offset + bytes <= data.byteLength;

  // Bit 0 (More Data): 0 => Instantaneous Speed IS present (uint16, 0.01 km/h)
  if ((flags & 0x0001) === 0 && canRead(2)) {
    result.speedKmh = data.getUint16(offset, true) * 0.01;
    offset += 2;
  }
  // Bit 1: Average Speed present (uint16)
  if ((flags & 0x0002) !== 0 && canRead(2)) {
    offset += 2;
  }
  // Bit 2: Instantaneous Cadence present (uint16, 0.5 rpm)
  if ((flags & 0x0004) !== 0 && canRead(2)) {
    result.cadenceRpm = data.getUint16(offset, true) * 0.5;
    offset += 2;
  }
  // Bit 3: Average Cadence present (uint16)
  if ((flags & 0x0008) !== 0 && canRead(2)) {
    offset += 2;
  }
  // Bit 4: Total Distance present (uint24)
  if ((flags & 0x0010) !== 0 && canRead(3)) {
    offset += 3;
  }
  // Bit 5: Resistance Level present (sint16)
  if ((flags & 0x0020) !== 0 && canRead(2)) {
    result.resistanceLevel = data.getInt16(offset, true);
    offset += 2;
  }
  // Bit 6: Instantaneous Power present (sint16, Watts)
  if ((flags & 0x0040) !== 0 && canRead(2)) {
    result.powerW = Math.max(0, data.getInt16(offset, true));
    offset += 2;
  }
  // Bit 7: Average Power present (sint16) — keep separate so stopping never keeps powerW > 0
  if ((flags & 0x0080) !== 0 && canRead(2)) {
    result.averagePowerW = Math.max(0, data.getInt16(offset, true));
    offset += 2;
  }
  // Bit 8: Expended Energy present (uint16 total + uint16/hr + uint8/min = 5 bytes)
  if ((flags & 0x0100) !== 0 && canRead(5)) {
    offset += 5;
  }
  // Bit 9: Heart Rate present (uint8, BPM)
  if ((flags & 0x0200) !== 0 && canRead(1)) {
    const hr = data.getUint8(offset);
    if (hr > 0) result.heartRateBpm = hr;
    offset += 1;
  }

  return result;
}

/**
 * Decode FTMS Cross Trainer Data characteristic (0x2ACE) per Bluetooth FTMS v1.0 Section 4.10.
 * Used by elliptical/cross-trainer smart machines (e.g. FitShow FS-E*).
 */
export function parseCrossTrainerData(data: DataView): IndoorBikeData {
  const result: IndoorBikeData = {
    speedKmh: null,
    cadenceRpm: null,
    powerW: null,
    averagePowerW: null,
    resistanceLevel: null,
    heartRateBpm: null,
  };

  if (data.byteLength < 2) return result;
  const flags = data.getUint16(0, true);
  let offset = 2;
  const canRead = (bytes: number) => offset + bytes <= data.byteLength;

  // Bit 0 (More Data): 0 => Instantaneous Speed IS present (uint16, 0.01 km/h)
  if ((flags & 0x0001) === 0 && canRead(2)) {
    result.speedKmh = data.getUint16(offset, true) * 0.01;
    offset += 2;
  }
  // Bit 1: Average Speed present (uint16)
  if ((flags & 0x0002) !== 0 && canRead(2)) {
    offset += 2;
  }
  // Bit 2: Total Distance present (uint24)
  if ((flags & 0x0004) !== 0 && canRead(3)) {
    offset += 3;
  }
  // Bit 3: Step Count present (uint16 Step Per Minute + uint16 Average Step Rate)
  if ((flags & 0x0008) !== 0 && canRead(4)) {
    result.cadenceRpm = data.getUint16(offset, true);
    offset += 4;
  }
  // Bit 4: Stride Count present (uint16)
  if ((flags & 0x0010) !== 0 && canRead(2)) {
    offset += 2;
  }
  // Bit 5: Elevation Gain present (uint16 positive + uint16 negative)
  if ((flags & 0x0020) !== 0 && canRead(4)) {
    offset += 4;
  }
  // Bit 6: Inclination (sint16) + Ramp Angle Setting (sint16)
  if ((flags & 0x0040) !== 0 && canRead(4)) {
    offset += 4;
  }
  // Bit 7: Resistance Level present (sint16)
  if ((flags & 0x0080) !== 0 && canRead(2)) {
    result.resistanceLevel = data.getInt16(offset, true);
    offset += 2;
  }
  // Bit 8: Instantaneous Power present (sint16, Watts)
  if ((flags & 0x0100) !== 0 && canRead(2)) {
    result.powerW = Math.max(0, data.getInt16(offset, true));
    offset += 2;
  }
  // Bit 9: Average Power present (sint16, Watts)
  if ((flags & 0x0200) !== 0 && canRead(2)) {
    result.averagePowerW = Math.max(0, data.getInt16(offset, true));
    offset += 2;
  }
  // Bit 10: Expended Energy present (uint16 total + uint16/hr + uint8/min = 5 bytes)
  if ((flags & 0x0400) !== 0 && canRead(5)) {
    offset += 5;
  }
  // Bit 11: Heart Rate present (uint8, BPM)
  if ((flags & 0x0800) !== 0 && canRead(1)) {
    const hr = data.getUint8(offset);
    if (hr > 0) result.heartRateBpm = hr;
    offset += 1;
  }

  return result;
}

/** OpCode 0x03: Set Target Inclination (Cross Trainers / Treadmills, 0.1% sint16 LE) */
export function encodeFtmsTargetInclination(gradePercent: number): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(3);
  const view = new DataView(buf);
  const raw = Math.max(-100, Math.min(250, Math.round(gradePercent * 10)));
  view.setUint8(0, 0x03);
  view.setInt16(1, raw, true);
  return new Uint8Array(buf);
}

/** OpCode 0x00: Request Control */
export function encodeFtmsRequestControl(): Uint8Array<ArrayBuffer> {
  return new Uint8Array([0x00]);
}

/** OpCode 0x07: Start or Resume */
export function encodeFtmsStartOrResume(): Uint8Array<ArrayBuffer> {
  return new Uint8Array([0x07]);
}

/** OpCode 0x08: Stop (0x01) or Pause (0x02) */
export function encodeFtmsStopOrPause(pause = true): Uint8Array<ArrayBuffer> {
  return new Uint8Array([0x08, pause ? 0x02 : 0x01]);
}

/** OpCode 0x05: Set Target Power (ERG mode, Watts sint16 LE) */
export function encodeFtmsTargetPower(watts: number): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(3);
  const view = new DataView(buf);
  view.setUint8(0, 0x05);
  view.setInt16(1, Math.max(0, Math.min(2000, Math.round(watts))), true);
  return new Uint8Array(buf);
}

/**
 * OpCode 0x11: Set Indoor Bike Simulation Parameters (FTMS v1.0 Section 4.16.2.18).
 * Drives live slope resistance and Tacx NEO Bike downhill drive on negative grades.
 */
export function encodeFtmsIndoorBikeSimulation(
  params: FtmsSimulationParams,
): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(7);
  const view = new DataView(buf);

  const windRaw = Math.max(
    -32768,
    Math.min(32767, Math.round(params.windSpeedMs * 1000)),
  );
  // Clamp grade to realistic cycling limits (-25% .. +25%) in 0.01% units
  const clampedGradePct = Math.max(-25, Math.min(25, params.gradePercent));
  const gradeRaw = Math.round(clampedGradePct * 100);
  const crrRaw = Math.max(0, Math.min(255, Math.round(params.crr * 10000)));
  const cwRaw = Math.max(0, Math.min(255, Math.round(params.cw * 100)));

  view.setUint8(0, 0x11);
  view.setInt16(1, windRaw, true);
  view.setInt16(3, gradeRaw, true);
  view.setUint8(5, crrRaw);
  view.setUint8(6, cwRaw);

  return new Uint8Array(buf);
}

export function parseFtmsControlPointResponse(data: DataView): FtmsControlResponse | null {
  if (data.byteLength < 3 || data.getUint8(0) !== 0x80) return null;
  const requestOpCode = data.getUint8(1);
  const resultCode = data.getUint8(2);
  return {
    requestOpCode,
    resultCode,
    ok: resultCode === 0x01,
  };
}
