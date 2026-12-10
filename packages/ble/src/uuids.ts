/** Standard Bluetooth SIG & Garmin Tacx BLE Service / Characteristic UUIDs */
export const BLE_UUIDS = {
  // Standard Fitness Machine Service (FTMS)
  FTMS_SERVICE: 0x1826,
  FTMS_FEATURE: 0x2acc,
  FTMS_INDOOR_BIKE_DATA: 0x2ad2,
  FTMS_CONTROL_POINT: 0x2ad9,
  FTMS_STATUS: 0x2ada,

  // Standard Cycling Power Service (CPS)
  CYCLING_POWER_SERVICE: 0x1818,
  CYCLING_POWER_MEASUREMENT: 0x2a63,

  // Standard Heart Rate Service (HRS)
  HEART_RATE_SERVICE: 0x180d,
  HEART_RATE_MEASUREMENT: 0x2a37,

  // Standard Battery Service
  BATTERY_SERVICE: 0x180f,
  BATTERY_LEVEL: 0x2a19,

  // Garmin / Tacx FE-C over BLE (ANT+ FE-C tunnel + Tacx NEO Road Feel)
  TACX_FEC_SERVICE: '6e40fec1-b5a3-f393-e0a9-e50e24dcca9e',
  TACX_FEC_READ_CHAR: '6e40fec2-b5a3-f393-e0a9-e50e24dcca9e',
  TACX_FEC_WRITE_CHAR: '6e40fec3-b5a3-f393-e0a9-e50e24dcca9e',
} as const;
