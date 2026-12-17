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
 * Parse one or more incoming ANT+ FE-C over BLE frames (6E40FEC2) into normalized updates.
 * Scans for 0xA4 sync bytes and uses the dynamic payload length byte (index + 1) so shifted,
 * padded, or multi-frame BLE notifications from Tacx NEO / FLUX trainers are decoded reliably.
 */
export function parseFecFrames(data: DataView): FecTelemetryUpdate[] {
  const updates: FecTelemetryUpdate[] = [];
  let i = 0;

  while (i + 5 <= data.byteLength) {
    if (data.getUint8(i) !== ANT_SYNC) {
      i++;
      continue;
    }
    const msgLen = data.getUint8(i + 1); // typically 0x09 (1B channel + 8B page)
    const frameLen = 4 + msgLen;         // sync + len + msgId + payload(msgLen) + xor
    if (msgLen < 9 || msgLen > 24 || i + frameLen > data.byteLength) {
      i++;
      continue;
    }

    // Verify XOR checksum over all bytes preceding checksum
    let xor = 0;
    for (let k = 0; k < frameLen - 1; k++) {
      xor ^= data.getUint8(i + k);
    }
    if (xor !== data.getUint8(i + frameLen - 1)) {
      i++;
      continue;
    }

    const pageStart = i + 4; // skip sync, len, msgId (0x4E/0x4F), channel
    const pageNum = data.getUint8(pageStart);

    // Page 25 (0x19): Specific Trainer Data (cadence + 12-bit instantaneous power)
    if (pageNum === 0x19) {
      const cadenceRaw = data.getUint8(pageStart + 2); // 0xFF = invalid
      const powerLow = data.getUint8(pageStart + 5);
      const powerHighNib = data.getUint8(pageStart + 6) & 0x0f;
      const rawPower = powerLow | (powerHighNib << 8); // 12-bit instantaneous power (0xFFF = invalid)

      const out: FecTelemetryUpdate = {};
      if (cadenceRaw !== 0xff) out.cadenceRpm = cadenceRaw;
      if (rawPower !== 0xfff) out.powerW = rawPower;
      if (out.powerW !== undefined || out.cadenceRpm !== undefined) {
        updates.push(out);
      }
    }
    // Page 21 (0x15): Stationary Bike Data (cadence + instantaneous power)
    else if (pageNum === 0x15) {
      const cadenceRaw = data.getUint8(pageStart + 4);
      const rawPower = data.getUint16(pageStart + 5, true);
      const out: FecTelemetryUpdate = {};
      if (cadenceRaw !== 0xff) out.cadenceRpm = cadenceRaw;
      if (rawPower !== 0xffff && rawPower <= 4000) out.powerW = rawPower;
      if (out.powerW !== undefined || out.cadenceRpm !== undefined) {
        updates.push(out);
      }
    }
    // Page 16 (0x10): General FE Data (speed)
    else if (pageNum === 0x10) {
      const speedRaw = data.getUint16(pageStart + 4, true); // 0.001 m/s (0xFFFF = invalid)
      if (speedRaw !== 0xffff) {
        updates.push({ speedKmh: speedRaw * 0.001 * 3.6 });
      }
    }

    i += frameLen;
  }

  return updates;
}

/**
 * Parse incoming ANT+ FE-C over BLE frame (6E40FEC2) into a merged normalized update.
 */
export function parseFecFrame(data: DataView): FecTelemetryUpdate | null {
  const frames = parseFecFrames(data);
  if (frames.length === 0) return null;
  const merged: FecTelemetryUpdate = {};
  for (const f of frames) {
    if (f.powerW !== undefined) merged.powerW = f.powerW;
    if (f.cadenceRpm !== undefined) merged.cadenceRpm = f.cadenceRpm;
    if (f.speedKmh !== undefined) merged.speedKmh = f.speedKmh;
  }
  return merged;
}
