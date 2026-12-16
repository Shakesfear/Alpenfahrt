import type { SurfaceType } from '@swiss-cycling/shared';

/**
 * Garmin / Tacx FE-C over BLE (Service 6E40FEC1-...) binary codec:
 * - Wraps 8-byte ANT+ FE-C data pages into Tacx serial BLE frames with XOR checksum
 * - Supports Track Resistance (Page 51), Wind Resistance (Page 50), and
 *   Tacx NEO Road Feel surface vibration simulation (Page 252 / 0xFC)
 * - Parses incoming FE-C Page 25 (Specific Trainer Data: Power, Cadence) & Page 16 (Speed)
 */

const ANT_SYNC = 0xa4;
const ANT_MSG_LEN = 0x09;
const ANT_ACK_DATA = 0x4f;
const ANT_CHANNEL = 0x05;

export interface FecTelemetryUpdate {
  powerW?: number;
  cadenceRpm?: number;
  speedKmh?: number;
}

/**
 * Tacx NEO Road Feel surface pattern IDs recognized by NEO / NEO 2T / NEO Bike firmware.
 */
export const TACX_ROAD_FEEL_PATTERN: Record<SurfaceType, number> = {
  asphalt: 0, // Off (smooth road)
  concrete: 1, // Concrete expansion plates
  cobblestone: 3, // Cobblestones (Gotthard Tremola!)
  gravel: 7, // Loose alpine gravel
  wood: 9, // Wooden bridge planks
};

export function wrapAntFecFrame(page8Bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  if (page8Bytes.length !== 8) {
    throw new Error(`ANT+ FE-C page must be exactly 8 bytes, got ${page8Bytes.length}`);
  }
  const buf = new ArrayBuffer(13);
  const frame = new Uint8Array(buf);
  frame[0] = ANT_SYNC;
  frame[1] = ANT_MSG_LEN;
  frame[2] = ANT_ACK_DATA;
  frame[3] = ANT_CHANNEL;
  frame.set(page8Bytes, 4);

  let xor = 0;
  for (let i = 0; i < 12; i++) {
    xor ^= frame[i]!;
  }
  frame[12] = xor;
  return frame;
}

/**
 * ANT+ FE-C Data Page 51 (0x33): Track Resistance (Grade & Rolling Resistance).
 * Fallback resistance channel for older Tacx firmware.
 */
export function encodeFecTrackResistance(
  gradePercent: number,
  crr: number,
): Uint8Array<ArrayBuffer> {
  const page = new Uint8Array(8);
  const clampedGrade = Math.max(-200, Math.min(200, gradePercent));
  // ANT+ FE-C grade encoding: 0.01% units with +200% offset => (grade + 200) / 0.01
  const rawGrade = Math.round((clampedGrade + 200) * 100);
  // Rolling resistance: 5e-5 units
  const rawCrr = Math.max(0, Math.min(254, Math.round(crr / 0.00005)));

  page[0] = 0x33; // Page 51
  page[1] = 0xff;
  page[2] = 0xff;
  page[3] = 0xff;
  page[4] = 0xff;
  page[5] = rawGrade & 0xff;
  page[6] = (rawGrade >> 8) & 0xff;
  page[7] = rawCrr;

  return wrapAntFecFrame(page);
}

/**
 * ANT+ FE-C Data Page 49 (0x31): Target Power (ERG mode, 0.25 W resolution).
 * Fallback ERG channel when a Tacx trainer connects over FE-C rather than FTMS 0x1826.
 */
export function encodeFecTargetPower(watts: number): Uint8Array<ArrayBuffer> {
  const page = new Uint8Array(8);
  const clampedW = Math.max(0, Math.min(4000, watts));
  const rawQuarterW = Math.round(clampedW * 4);

  page[0] = 0x31; // Page 49 (Target Power)
  page[1] = 0xff;
  page[2] = 0xff;
  page[3] = 0xff;
  page[4] = 0xff;
  page[5] = 0xff;
  page[6] = rawQuarterW & 0xff;
  page[7] = (rawQuarterW >> 8) & 0xff;

  return wrapAntFecFrame(page);
}

/**
 * Tacx NEO Road Feel Command (Manufacturer-Specific Page 0xFC / 252).
 * Triggers physical motor-pulsed vibrations on Tacx NEO Bike / NEO 2T when riding
 * cobblestones (Gotthard Tremola), alpine gravel, concrete slabs, or wooden bridges.
 */
export function encodeTacxRoadFeel(
  surface: SurfaceType,
  intensityPct = 75,
): Uint8Array<ArrayBuffer> {
  const page = new Uint8Array(8);
  const pattern = TACX_ROAD_FEEL_PATTERN[surface];
  const intensity = pattern === 0 ? 0 : Math.max(0, Math.min(100, Math.round(intensityPct)));

  page[0] = 0xfc; // Tacx NEO Road Feel page
  page[1] = 0x00;
  page[2] = pattern;
  page[3] = intensity;
  page[4] = 0xff;
  page[5] = 0xff;
  page[6] = 0xff;
  page[7] = 0xff;

  return wrapAntFecFrame(page);
}

/**
 * Parse incoming ANT+ FE-C over BLE frame (6E40FEC2) into normalized power/cadence/speed.
 */
export function parseFecFrame(data: DataView): FecTelemetryUpdate | null {
  if (data.byteLength < 13 || data.getUint8(0) !== ANT_SYNC) return null;

  // Verify XOR checksum
  let xor = 0;
  for (let i = 0; i < 12; i++) {
    xor ^= data.getUint8(i);
  }
  if (xor !== data.getUint8(12)) return null;

  const pageNum = data.getUint8(4);

  // Page 25 (0x19): Specific Trainer Data
  if (pageNum === 0x19) {
    const cadenceRaw = data.getUint8(6); // 0xFF = invalid
    const powerLow = data.getUint8(9);
    const powerHighNib = data.getUint8(10) & 0x0f;
    const rawPower = powerLow | (powerHighNib << 8); // 12-bit instantaneous power (0xFFF = invalid)

    const out: FecTelemetryUpdate = {};
    if (cadenceRaw !== 0xff) out.cadenceRpm = cadenceRaw;
    if (rawPower !== 0xfff) out.powerW = rawPower;
    return out;
  }

  // Page 16 (0x10): General FE Data
  if (pageNum === 0x10) {
    const speedRaw = data.getUint16(8, true); // 0.001 m/s (0xFFFF = invalid)
    if (speedRaw !== 0xffff) {
      return { speedKmh: speedRaw * 0.001 * 3.6 };
    }
  }

  return null;
}
