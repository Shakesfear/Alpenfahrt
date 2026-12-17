/**
 * Bluetooth SIG Cycling Power Service (CPS 0x1818) — Cycling Power Measurement (0x2A63) decoder.
 * Supported natively by virtually all Garmin Tacx smart trainers (NEO, NEO 2/2T/3M, NEO Bike,
 * FLUX S/2, Bushido, Vortex, Flow) and Wahoo/Elite trainers even when FTMS 0x2AD2 is quiet.
 */

export interface CyclingPowerData {
  flags: number;
  powerW: number;
  /** Optional cumulative crank revolutions (uint16, rolls over at 65536) */
  cumulativeCrankRevs: number | null;
  /** Optional last crank event time (uint16, 1/1024 s resolution, rolls over at 65536) */
  lastCrankEventTime1024: number | null;
}

export function parseCyclingPowerMeasurement(data: DataView): CyclingPowerData | null {
  if (data.byteLength < 4) return null;
  const flags = data.getUint16(0, true);
  const powerW = Math.max(0, data.getInt16(2, true));
  let offset = 4;

  const canRead = (bytes: number) => offset + bytes <= data.byteLength;

  // Bit 0: Pedal Power Balance Present (uint8, 1 byte)
  if ((flags & 0x0001) !== 0 && canRead(1)) {
    offset += 1;
  }
  // Bit 1: Pedal Power Balance Reference (flag only, 0 bytes)
  // Bit 2: Accumulated Torque Present (uint16, 2 bytes)
  if ((flags & 0x0004) !== 0 && canRead(2)) {
    offset += 2;
  }
  // Bit 3: Accumulated Torque Source (flag only, 0 bytes)
  // Bit 4: Wheel Revolution Data Present (uint32 revs + uint16 time = 6 bytes)
  if ((flags & 0x0010) !== 0 && canRead(6)) {
    offset += 6;
  }

  let cumulativeCrankRevs: number | null = null;
  let lastCrankEventTime1024: number | null = null;
  // Bit 5: Crank Revolution Data Present (uint16 revs + uint16 time = 4 bytes)
  if ((flags & 0x0020) !== 0 && canRead(4)) {
    cumulativeCrankRevs = data.getUint16(offset, true);
    lastCrankEventTime1024 = data.getUint16(offset + 2, true);
    offset += 4;
  }

  return {
    flags,
    powerW,
    cumulativeCrankRevs,
    lastCrankEventTime1024,
  };
}

/**
 * Computes cadence (rpm) from consecutive CPS crank revolution samples, handling uint16 rollover.
 * Returns null if the sample is unchanged/stale or out of realistic bounds.
 */
export function computeCrankCadenceRpm(
  prevRevs: number,
  prevTime1024: number,
  currRevs: number,
  currTime1024: number,
): number | null {
  const deltaRevs = (currRevs - prevRevs + 65536) % 65536;
  const deltaTime1024 = (currTime1024 - prevTime1024 + 65536) % 65536;
  if (deltaRevs === 0 || deltaTime1024 === 0) return null;
  const deltaSec = deltaTime1024 / 1024;
  if (deltaSec <= 0.05 || deltaSec > 10) return null;
  const rpm = (deltaRevs / deltaSec) * 60;
  return rpm >= 10 && rpm <= 240 ? Math.round(rpm * 10) / 10 : null;
}
