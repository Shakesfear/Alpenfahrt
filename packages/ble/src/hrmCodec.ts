/**
 * Bluetooth SIG Heart Rate Measurement (0x2A37) binary decoder.
 * Supports Garmin HRM-Pro/Dual, Polar H10/Verity, Wahoo TICKR, Apple/BLE straps.
 */

export interface HeartRateMeasurement {
  bpm: number;
  sensorContactSupported: boolean;
  sensorContactDetected: boolean;
  energyExpendedKj: number | null;
  /** Beat-to-beat R-R intervals in milliseconds */
  rrIntervalsMs: number[];
}

export function parseHeartRateMeasurement(data: DataView): HeartRateMeasurement | null {
  if (data.byteLength < 2) return null;

  const flags = data.getUint8(0);
  const isUint16 = (flags & 0x01) !== 0;
  const contactBits = (flags >> 1) & 0x03;
  const sensorContactSupported = (contactBits & 0x02) !== 0;
  const sensorContactDetected = (contactBits & 0x01) !== 0;
  const hasEnergy = (flags & 0x08) !== 0;
  const hasRr = (flags & 0x10) !== 0;

  let offset = 1;
  let bpm = 0;

  if (isUint16) {
    if (offset + 2 > data.byteLength) return null;
    bpm = data.getUint16(offset, true);
    offset += 2;
  } else {
    bpm = data.getUint8(offset);
    offset += 1;
  }

  let energyExpendedKj: number | null = null;
  if (hasEnergy && offset + 2 <= data.byteLength) {
    energyExpendedKj = data.getUint16(offset, true);
    offset += 2;
  }

  const rrIntervalsMs: number[] = [];
  if (hasRr) {
    while (offset + 2 <= data.byteLength) {
      const raw = data.getUint16(offset, true);
      rrIntervalsMs.push((raw / 1024) * 1000);
      offset += 2;
    }
  }

  return {
    bpm,
    sensorContactSupported,
    sensorContactDetected,
    energyExpendedKj,
    rrIntervalsMs,
  };
}
