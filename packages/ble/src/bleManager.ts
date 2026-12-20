import type { SurfaceType } from '@swiss-cycling/shared';
import {
  computeCrankCadenceRpm,
  parseCyclingPowerMeasurement,
} from './cpsCodec.js';
import {
  encodeFtmsIndoorBikeSimulation,
  encodeFtmsRequestControl,
  encodeFtmsStartOrResume,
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
} from './tacxFecCodec.js';
import { BLE_UUIDS } from './uuids.js';

// Minimal strongly-typed Web Bluetooth browser API subset (avoids global DOM type conflicts)
interface WebBleCharacteristic extends EventTarget {
  readonly uuid?: string;
  readonly value?: DataView;
  readonly properties?: {
    readonly read?: boolean;
    readonly write?: boolean;
    readonly writeWithoutResponse?: boolean;
    readonly notify?: boolean;
    readonly indicate?: boolean;
  };
  startNotifications(): Promise<WebBleCharacteristic>;
  stopNotifications(): Promise<WebBleCharacteristic>;
  readValue(): Promise<DataView>;
  writeValue(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  writeValueWithResponse?(value: BufferSource): Promise<void>;
}

interface WebBleService {
  readonly uuid?: string;
  getCharacteristic(uuid: string | number): Promise<WebBleCharacteristic>;
  getCharacteristics?(): Promise<WebBleCharacteristic[]>;
}

interface WebBleGattServer {
  readonly connected: boolean;
  connect(): Promise<WebBleGattServer>;
  disconnect(): void;
  getPrimaryService(uuid: string | number): Promise<WebBleService>;
}

interface WebBleDevice extends EventTarget {
  readonly id: string;
  readonly name?: string;
  readonly gatt?: WebBleGattServer;
}

interface WebNavigatorBluetooth {
  requestDevice(options: {
    filters: Array<{ services?: Array<string | number>; namePrefix?: string }>;
    optionalServices?: Array<string | number>;
  }): Promise<WebBleDevice>;
}

export type BleConnectionState =
  | 'idle'
  | 'scanning'
  | 'connecting'
  | 'negotiating'
  | 'connected'
  | 'reconnecting'
  | 'error';

export type TrainerProtocol = 'none' | 'ftms' | 'ftms+roadfeel' | 'tacx-fec' | 'cps';
export type TelemetryChannelSource = 'none' | 'ftms' | 'cps' | 'fec';

export interface TrainerStatusSnapshot {
  state: BleConnectionState;
  deviceName: string | null;
  protocol: TrainerProtocol;
  /** Subscribed GATT telemetry channels (e.g. ['FTMS', 'CPS', 'FE-C']) */
  channels: string[];
  /** Channel currently supplying live power/cadence */
  activeTelemetrySource: TelemetryChannelSource;
  /** Total BLE telemetry notifications decoded since connect */
  packetCount: number;
  /** Whether resistance/ERG control point (FTMS 0x2AD9 or FE-C write) succeeded */
  controlPointOk: boolean;
  /** Hex preview of the most recent raw telemetry packet (for field diagnostics) */
  lastRawHex: string | null;
  powerW: number;
  cadenceRpm: number;
  trainerSpeedKmh: number;
  lastSentGradePct: number;
  roadFeelEnabled: boolean;
  activeRoadFeelSurface: SurfaceType;
  ergEnabled: boolean;
  ergTargetW: number;
  ergPausedForLowCadence: boolean;
  ergEffectiveTargetW: number;
  lastPacketMs: number;
  error: string | null;
}

export interface HrmStatusSnapshot {
  state: BleConnectionState;
  deviceName: string | null;
  bpm: number | null;
  sensorContactDetected: boolean;
  batteryPct: number | null;
  lastPacketMs: number;
  error: string | null;
}

export interface BleSimulationCommand {
  /** Effective road grade fraction (e.g., 0.08 = +8%, -0.06 = -6%) */
  effectiveGrade: number;
  /** Projected headwind (m/s) */
  headwindMs: number;
  /** Rolling resistance coefficient */
  crr: number;
  /** Aerodynamic drag coefficient cw (kg/m) */
  cw: number;
  /** Active road surface for Tacx NEO Road Feel */
  surface: SurfaceType;
  /** Optional rider speed (m/s) so Road Feel pauses smoothly when stationary */
  speedMs?: number;
}

export interface BleStatusEvent {
  supported: boolean;
  trainer: TrainerStatusSnapshot;
  hrm: HrmStatusSnapshot;
}

export function isWebBluetoothSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    'bluetooth' in navigator &&
    typeof (navigator as unknown as { bluetooth?: WebNavigatorBluetooth }).bluetooth
      ?.requestDevice === 'function'
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function getNavigatorBluetooth(): WebNavigatorBluetooth {
  if (!isWebBluetoothSupported()) {
    throw new Error(
      'Web Bluetooth is not supported in this browser. Please use Google Chrome, Microsoft Edge, or Brave on desktop/Android.',
    );
  }
  return (navigator as unknown as { bluetooth: WebNavigatorBluetooth }).bluetooth;
}

/**
 * Production Web Bluetooth manager for Garmin Tacx NEO Bike / Smart Trainers + BLE Heart Rate Monitors.
 * Features:
 * - Dual-stack FTMS (0x1826) + Tacx FE-C over BLE (6E40FEC1) with automatic Tacx NEO Road Feel
 * - Independent BLE Heart Rate Monitor (0x180D) + Battery (0x180F)
 * - Serialized GATT write queue (prevents concurrent GATT write exceptions)
 * - 3 Hz debounced grade/wind simulation updates & automatic disconnect recovery
 */
export class BleDeviceManager {
  private readonly listeners = new Set<(status: BleStatusEvent) => void>();

  // Trainer state
  private trainerDevice: WebBleDevice | null = null;
  private trainerSessionGen = 0;
  private ftmsControlChar: WebBleCharacteristic | null = null;
  private tacxFecWriteChar: WebBleCharacteristic | null = null;
  private trainerManualDisconnect = false;
  private trainerResettingGatt = false;
  private trainerWasConnectedBeforeSetup = false;
  private trainerWriteInFlight = false;
  private lastPowerPacketMs = 0;
  private lastCadencePacketMs = 0;
  private trainerHrBpm: number | null = null;
  private trainerHrLastPacketMs = 0;
  private pendingSimCommand: BleSimulationCommand | null = null;
  private pendingErgTargetW: number | null = null;
  private lastSimSentMs = 0;
  private lastErgSentMs = 0;
  private lastSentErgW = Number.NaN;
  private lastSentGradePct = Number.NaN;
  private lastSentHeadwindMs = Number.NaN;
  private lastSentSurface: SurfaceType = 'asphalt';
  private roadFeelEnabled = true;
  private ergEnabled = false;
  private ergTargetW = 200;
  private lowCadenceSinceMs: number | null = null;
  private ergPausedForLowCadence = false;
  private ergRecoveryRampUntilMs = 0;
  private prevCpsCrankRevs: number | null = null;
  private prevCpsCrankTime: number | null = null;
  private activePowerSource: Exclude<TelemetryChannelSource, 'none'> | null = null;
  private activeCadenceSource: Exclude<TelemetryChannelSource, 'none'> | null = null;
  private readonly channelStats: Record<
    Exclude<TelemetryChannelSource, 'none'>,
    {
      lastPacketMs: number;
      lastNonZeroPowerMs: number;
      lastNonZeroCadenceMs: number;
      count: number;
      rawCount: number;
      lastPowerW: number | null;
      lastCadenceRpm: number | null;
      lastSpeedKmh: number | null;
      lastHex: string | null;
    }
  > = {
    ftms: { lastPacketMs: 0, lastNonZeroPowerMs: 0, lastNonZeroCadenceMs: 0, count: 0, rawCount: 0, lastPowerW: null, lastCadenceRpm: null, lastSpeedKmh: null, lastHex: null },
    cps: { lastPacketMs: 0, lastNonZeroPowerMs: 0, lastNonZeroCadenceMs: 0, count: 0, rawCount: 0, lastPowerW: null, lastCadenceRpm: null, lastSpeedKmh: null, lastHex: null },
    fec: { lastPacketMs: 0, lastNonZeroPowerMs: 0, lastNonZeroCadenceMs: 0, count: 0, rawCount: 0, lastPowerW: null, lastCadenceRpm: null, lastSpeedKmh: null, lastHex: null },
  };
  private lastCtrlRespHex: string | null = null;
  private channelErrors: Partial<Record<'ftms' | 'cps' | 'fec' | 'ctrl', string>> = {};
  private discoveredChars: string[] = [];
  private ftmsFeatureHex: string | null = null;
  private ftmsTargetFeatures: number | null = null;
  private ftmsStatusHex: string | null = null;
  private altHex: Record<string, string> = {};
  private ftmsWakeAttempted = false;
  private ftmsWakeTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pendingCtrlWaiters = new Map<
    number,
    (resp: { requestOpCode: number; resultCode: number; ok: boolean }) => void
  >();
  private subscribedChars: Array<{ char: WebBleCharacteristic; handler: (ev: Event) => void }> = [];

  private trainerStatus: TrainerStatusSnapshot = {
    state: 'idle',
    deviceName: null,
    protocol: 'none',
    channels: [],
    activeTelemetrySource: 'none',
    packetCount: 0,
    controlPointOk: false,
    lastRawHex: null,
    powerW: 0,
    cadenceRpm: 0,
    trainerSpeedKmh: 0,
    lastSentGradePct: 0,
    roadFeelEnabled: true,
    activeRoadFeelSurface: 'asphalt',
    ergEnabled: false,
    ergTargetW: 200,
    ergPausedForLowCadence: false,
    ergEffectiveTargetW: 200,
    lastPacketMs: 0,
    error: null,
  };

  // Heart rate monitor state
  private hrmDevice: WebBleDevice | null = null;
  private hrmSessionGen = 0;
  private hrmManualDisconnect = false;
  private hrmBatteryTimer: ReturnType<typeof setTimeout> | null = null;
  private hrmSubscribedChar: { char: WebBleCharacteristic; handler: (ev: Event) => void } | null = null;
  private hrmStatus: HrmStatusSnapshot = {
    state: 'idle',
    deviceName: null,
    bpm: null,
    sensorContactDetected: false,
    batteryPct: null,
    lastPacketMs: 0,
    error: null,
  };

  public subscribe(listener: (status: BleStatusEvent) => void): () => void {
    this.listeners.add(listener);
    listener(this.getStatus());
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getStatus(): BleStatusEvent {
    return {
      supported: isWebBluetoothSupported(),
      trainer: { ...this.trainerStatus },
      hrm: { ...this.hrmStatus },
    };
  }

  public getChannelDebug(): {
    name: string | null;
    wasConn: boolean;
    ch: string;
    ctrl: boolean;
    ctrlResp: string | null;
    errs: Partial<Record<'ftms' | 'cps' | 'fec' | 'ctrl', string>>;
    spd: number;
    grade: number;
    ageMs: number;
    ftms: { n: number; raw: number; w: number | null; c: number | null; s: number | null; hex: string | null };
    cps: { n: number; raw: number; w: number | null; c: number | null; s: number | null; hex: string | null };
    fec: { n: number; raw: number; w: number | null; c: number | null; s: number | null; hex: string | null };
    hrm: { st: BleConnectionState; bpm: number | null; err: string | null };
    chars?: string[];
    ftmsFeatureHex?: string | null;
    statusHex?: string | null;
    altHex?: Record<string, string>;
    wakeAttempted?: boolean;
  } {
    const pick = (k: Exclude<TelemetryChannelSource, 'none'>) => {
      const st = this.channelStats[k];
      return { n: st.count, raw: st.rawCount, w: st.lastPowerW, c: st.lastCadenceRpm, s: st.lastSpeedKmh, hex: st.lastHex };
    };
    return {
      name: this.trainerStatus.deviceName,
      wasConn: this.trainerWasConnectedBeforeSetup,
      ch: this.trainerStatus.channels.join('+'),
      ctrl: this.trainerStatus.controlPointOk,
      ctrlResp: this.lastCtrlRespHex,
      errs: { ...this.channelErrors },
      spd: Math.round(this.trainerStatus.trainerSpeedKmh * 10) / 10,
      grade: Math.round(this.trainerStatus.lastSentGradePct * 10) / 10,
      ageMs: this.trainerStatus.lastPacketMs > 0 ? Date.now() - this.trainerStatus.lastPacketMs : -1,
      ftms: pick('ftms'),
      cps: pick('cps'),
      fec: pick('fec'),
      hrm: { st: this.hrmStatus.state, bpm: this.hrmStatus.bpm, err: this.hrmStatus.error },
      ...(this.discoveredChars.length > 0 ? { chars: [...this.discoveredChars] } : {}),
      ...(this.ftmsFeatureHex ? { ftmsFeatureHex: this.ftmsFeatureHex } : {}),
      ...(this.ftmsStatusHex ? { statusHex: this.ftmsStatusHex } : {}),
      ...(Object.keys(this.altHex).length > 0 ? { altHex: { ...this.altHex } } : {}),
      ...(this.ftmsWakeAttempted ? { wakeAttempted: true } : {}),
    };
  }

  public isTrainerConnected(): boolean {
    return this.trainerStatus.state === 'connected';
  }

  /** True while scanning, pairing, negotiating GATT, or auto-reconnecting a smart trainer. */
  public isTrainerConnecting(): boolean {
    const s = this.trainerStatus.state;
    return s === 'scanning' || s === 'connecting' || s === 'negotiating' || s === 'reconnecting';
  }

  /** True while scanning, pairing, negotiating GATT, or auto-reconnecting a heart rate monitor. */
  public isHrmConnecting(): boolean {
    const s = this.hrmStatus.state;
    return s === 'scanning' || s === 'connecting' || s === 'negotiating' || s === 'reconnecting';
  }

  /** Pause outgoing trainer GATT writes during active HRM discovery/handshake to avoid Windows BLE contention. */
  private isHrmHandshaking(): boolean {
    const s = this.hrmStatus.state;
    return s === 'scanning' || s === 'connecting' || s === 'negotiating';
  }

  private resumePendingTrainerWrites(): void {
    if (this.isHrmHandshaking() || this.trainerStatus.state !== 'connected') return;
    if (this.pendingErgTargetW !== null && this.ergEnabled) {
      void this.flushErgQueue();
    } else if (this.pendingSimCommand && !this.ergEnabled) {
      void this.flushSimulationQueue();
    }
  }

  public getLivePowerW(): number {
    // Check power-channel freshness independently so a speed-only channel cannot mask frozen watts
    if (Date.now() - this.lastPowerPacketMs > 3500) return 0;
    return this.trainerStatus.powerW;
  }

  public getLiveCadenceRpm(): number {
    if (Date.now() - this.lastCadencePacketMs > 3500) return 0;
    return this.trainerStatus.cadenceRpm;
  }

  public getLiveHeartRateBpm(): number | null {
    const now = Date.now();
    if (this.hrmStatus.state === 'connected' && now - this.hrmStatus.lastPacketMs < 6000) {
      return this.hrmStatus.bpm;
    }
    if (this.trainerHrBpm !== null && now - this.trainerHrLastPacketMs < 6000) {
      return this.trainerHrBpm;
    }
    return null;
  }

  public setRoadFeelEnabled(enabled: boolean): void {
    this.roadFeelEnabled = enabled;
    this.trainerStatus.roadFeelEnabled = enabled;
    if (!enabled && this.tacxFecWriteChar) {
      this.lastSentSurface = 'asphalt';
      this.trainerStatus.activeRoadFeelSurface = 'asphalt';
      void this.writeCharSafe(this.tacxFecWriteChar, encodeTacxRoadFeel('asphalt', 0));
    }
    this.emit();
  }

  /**
   * Toggle FTMS ERG target-power workout mode (OpCode 0x05).
   * While ERG mode is active, grade simulation (OpCode 0x11) is suppressed so the
   * smart trainer holds the requested constant wattage regardless of road slope.
   */
  public setErgMode(enabled: boolean, targetW?: number): void {
    const clampedW =
      targetW !== undefined && Number.isFinite(targetW)
        ? Math.round(Math.max(30, Math.min(1500, targetW)))
        : this.ergTargetW;
    const modeChanged = this.ergEnabled !== enabled;
    const wattsChanged = Math.abs(clampedW - this.ergTargetW) >= 1;
    this.ergEnabled = enabled;
    this.ergTargetW = clampedW;
    this.trainerStatus.ergEnabled = enabled;
    this.trainerStatus.ergTargetW = clampedW;

    if (enabled) {
      this.pendingSimCommand = null;
      if (clampedW < 120) {
        this.ergPausedForLowCadence = false;
        this.lowCadenceSinceMs = null;
      }
      const effectiveW = this.computeEffectiveErgWatts();
      this.trainerStatus.ergPausedForLowCadence = this.ergPausedForLowCadence;
      this.trainerStatus.ergEffectiveTargetW = effectiveW;
      if (modeChanged || wattsChanged) {
        this.queueErgTargetPower(effectiveW, modeChanged || Math.abs(effectiveW - this.lastSentErgW) >= 8);
      }
    } else {
      this.pendingErgTargetW = null;
      this.lastSentErgW = Number.NaN;
      this.ergPausedForLowCadence = false;
      this.lowCadenceSinceMs = null;
      this.trainerStatus.ergPausedForLowCadence = false;
      this.trainerStatus.ergEffectiveTargetW = clampedW;
      // Force next simulation tick to re-apply current road slope & Road Feel surface
      this.lastSentGradePct = Number.NaN;
      this.lastSentSurface = 'asphalt';
    }
    this.emit();
  }

  /**
   * Prompt the browser Bluetooth picker to pair a Tacx NEO Bike or FTMS smart trainer.
   */
  public async connectTrainer(): Promise<void> {
    const gen = ++this.trainerSessionGen;
    this.trainerManualDisconnect = false;
    this.trainerStatus.error = null;
    this.trainerStatus.state = 'scanning';
    this.trainerStatus.packetCount = 0;
    this.trainerStatus.activeTelemetrySource = 'none';
    this.trainerStatus.powerW = 0;
    this.trainerStatus.cadenceRpm = 0;
    this.trainerStatus.trainerSpeedKmh = 0;
    this.trainerStatus.lastPacketMs = 0;
    this.lastPowerPacketMs = 0;
    this.lastCadencePacketMs = 0;
    this.trainerHrBpm = null;
    this.trainerHrLastPacketMs = 0;
    this.emit();

    try {
      const bt = getNavigatorBluetooth();
      const device = await bt.requestDevice({
        filters: [
          { services: [BLE_UUIDS.FTMS_SERVICE] },
          { services: [BLE_UUIDS.TACX_FEC_SERVICE] },
          { services: [BLE_UUIDS.CYCLING_POWER_SERVICE] },
          { namePrefix: 'Tacx' },
          { namePrefix: 'TACX' },
          { namePrefix: 'Garmin' },
          { namePrefix: 'GARMIN' },
          { namePrefix: 'NEO' },
          { namePrefix: 'FLUX' },
          { namePrefix: 'KICKR' },
        ],
        optionalServices: [
          BLE_UUIDS.FTMS_SERVICE,
          BLE_UUIDS.TACX_FEC_SERVICE,
          BLE_UUIDS.CYCLING_POWER_SERVICE,
          BLE_UUIDS.CSC_SERVICE,
          BLE_UUIDS.FITSHOW_SERVICE,
          BLE_UUIDS.DEVICE_INFO_SERVICE,
          BLE_UUIDS.HEART_RATE_SERVICE,
          BLE_UUIDS.BATTERY_SERVICE,
        ],
      });

      if (this.trainerDevice && this.trainerDevice !== device) {
        this.trainerDevice.removeEventListener('gattserverdisconnected', this.onTrainerDisconnected);
        if (this.trainerDevice.gatt?.connected) {
          try {
            this.trainerDevice.gatt.disconnect();
          } catch {
            // ignore
          }
        }
      }
      if (this.trainerSessionGen !== gen || this.trainerManualDisconnect) return;
      this.trainerDevice = device;
      this.trainerStatus.deviceName = device.name ?? 'Tacx Smart Bike';
      device.removeEventListener('gattserverdisconnected', this.onTrainerDisconnected);
      device.addEventListener('gattserverdisconnected', this.onTrainerDisconnected);
      await this.establishTrainerGatt(device, gen);
    } catch (err) {
      if (this.trainerSessionGen !== gen || this.trainerManualDisconnect) return;
      const msg = err instanceof Error ? err.message : String(err);
      // User cancelling picker is normal -> return to idle cleanly
      if (msg.toLowerCase().includes('cancel')) {
        this.trainerStatus.state = 'idle';
        this.trainerStatus.error = null;
      } else {
        this.trainerStatus.state = 'error';
        this.trainerStatus.error = msg;
      }
      this.emit();
    }
  }

  /** Reset GATT and re-subscribe notifications on the currently paired trainer without reopening the picker. */
  public async reconnectTrainer(): Promise<void> {
    const device = this.trainerDevice;
    if (!device) {
      return this.connectTrainer();
    }
    const gen = ++this.trainerSessionGen;
    this.trainerManualDisconnect = false;
    this.trainerStatus.error = null;
    this.trainerStatus.powerW = 0;
    this.trainerStatus.cadenceRpm = 0;
    this.trainerStatus.trainerSpeedKmh = 0;
    this.trainerStatus.lastPacketMs = 0;
    this.lastPowerPacketMs = 0;
    this.lastCadencePacketMs = 0;
    try {
      await this.establishTrainerGatt(device, gen);
    } catch (err) {
      if (this.trainerSessionGen !== gen || this.trainerManualDisconnect) return;
      this.trainerStatus.state = 'error';
      this.trainerStatus.error = err instanceof Error ? err.message : String(err);
      this.emit();
    }
  }

  private async establishTrainerGatt(device: WebBleDevice, gen = this.trainerSessionGen): Promise<void> {
    if (!device.gatt) {
      throw new Error('Selected BLE device does not expose a GATT server.');
    }
    const isStale = () =>
      this.trainerSessionGen !== gen || this.trainerManualDisconnect || this.trainerDevice !== device;

    this.trainerStatus.state = 'connecting';
    this.clearSubscribedTrainerChars();
    this.channelErrors = {};
    this.discoveredChars = [];
    this.ftmsFeatureHex = null;
    this.ftmsTargetFeatures = null;
    this.ftmsStatusHex = null;
    this.altHex = {};
    this.ftmsWakeAttempted = false;
    this.pendingCtrlWaiters.clear();
    this.emit();

    // On Windows Web Bluetooth, reusing a cached gatt.connected===true handle across reloads can
    // leave stale CCCD descriptors where startNotifications() resolves without firing packets.
    const wasConnected = Boolean(device.gatt.connected);
    this.trainerWasConnectedBeforeSetup = wasConnected;
    if (wasConnected) {
      this.trainerResettingGatt = true;
      try {
        device.gatt.disconnect();
      } catch {
        // ignore
      }
      await new Promise((r) => setTimeout(r, 250));
      this.trainerResettingGatt = false;
      if (isStale()) return;
    }

    const server = await withTimeout(device.gatt.connect(), 8000, 'Tacx GATT connect');
    if (isStale()) return;
    this.trainerStatus.state = 'negotiating';
    this.emit();

    this.ftmsControlChar = null;
    this.tacxFecWriteChar = null;
    this.prevCpsCrankRevs = null;
    this.prevCpsCrankTime = null;
    this.activePowerSource = null;
    this.activeCadenceSource = null;
    this.channelStats.ftms = { lastPacketMs: 0, lastNonZeroPowerMs: 0, lastNonZeroCadenceMs: 0, count: 0, rawCount: 0, lastPowerW: null, lastCadenceRpm: null, lastSpeedKmh: null, lastHex: null };
    this.channelStats.cps = { lastPacketMs: 0, lastNonZeroPowerMs: 0, lastNonZeroCadenceMs: 0, count: 0, rawCount: 0, lastPowerW: null, lastCadenceRpm: null, lastSpeedKmh: null, lastHex: null };
    this.channelStats.fec = { lastPacketMs: 0, lastNonZeroPowerMs: 0, lastNonZeroCadenceMs: 0, count: 0, rawCount: 0, lastPowerW: null, lastCadenceRpm: null, lastSpeedKmh: null, lastHex: null };
    this.lastCtrlRespHex = null;
    this.discoveredChars = [];
    this.ftmsFeatureHex = null;
    this.ftmsTargetFeatures = null;
    this.ftmsStatusHex = null;
    this.altHex = {};
    this.ftmsWakeAttempted = false;
    this.trainerStatus.packetCount = 0;
    this.trainerStatus.activeTelemetrySource = 'none';
    this.trainerStatus.lastRawHex = null;
    this.trainerStatus.powerW = 0;
    this.trainerStatus.cadenceRpm = 0;
    this.trainerStatus.trainerSpeedKmh = 0;

    const channels: string[] = [];
    let hasFtmsData = false;
    let hasFtmsControl = false;
    let hasCpsData = false;
    let hasTacxFec = false;
    let ftmsService: WebBleService | null = null;
    let ftmsDataChar: WebBleCharacteristic | null = null;
    let fitshowWriteChar: WebBleCharacteristic | null = null;

    const toHex = (view: DataView, maxBytes = 20): string => {
      const n = Math.min(maxBytes, view.byteLength);
      let out = '';
      for (let i = 0; i < n; i++) {
        out += (i > 0 ? ' ' : '') + view.getUint8(i).toString(16).padStart(2, '0');
      }
      return out;
    };

    const shortUuid = (u: string | undefined): string => {
      if (!u) return '?';
      const m = /^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/i.exec(u);
      return m ? m[1]!.toLowerCase() : u.slice(0, 8).toLowerCase();
    };

    const describeChar = (c: WebBleCharacteristic): string => {
      const p = c.properties;
      let flags = '';
      if (p?.read) flags += 'r';
      if (p?.write) flags += 'w';
      if (p?.writeWithoutResponse) flags += 'W';
      if (p?.notify) flags += 'n';
      if (p?.indicate) flags += 'i';
      return `${shortUuid(c.uuid)}:${flags || '-'}`;
    };

    const subscribeChar = async (
      char: WebBleCharacteristic,
      handler: (ev: Event) => void,
      label: string,
      timeoutMs = 4500,
    ) => {
      char.addEventListener('characteristicvaluechanged', handler);
      try {
        await withTimeout(char.startNotifications(), timeoutMs, label);
        this.subscribedChars.push({ char, handler });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes('timed out') && typeof char.stopNotifications === 'function') {
          try {
            await withTimeout(char.stopNotifications(), 1200, `${label} stop`);
          } catch {
            // ignore
          }
          await new Promise((r) => setTimeout(r, 150));
          try {
            await withTimeout(char.startNotifications(), timeoutMs, `${label} retry`);
            this.subscribedChars.push({ char, handler });
            return;
          } catch (retryErr) {
            char.removeEventListener('characteristicvaluechanged', handler);
            throw retryErr;
          }
        }
        char.removeEventListener('characteristicvaluechanged', handler);
        throw err;
      }
    };

    const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

    // 1. Subscribe to Standard Cycling Power Service (0x1818 / 0x2A63) FIRST with generous Windows
    // discovery timeout — Tacx trainers reliably deliver live watts here even when FTMS 0x2AD2 stays 0 W.
    try {
      const cpsService = await withTimeout(
        server.getPrimaryService(BLE_UUIDS.CYCLING_POWER_SERVICE),
        6000,
        'CPS service',
      );
      const cpsChar = await withTimeout(
        cpsService.getCharacteristic(BLE_UUIDS.CYCLING_POWER_MEASUREMENT),
        4500,
        'CPS 0x2A63 char',
      );
      await subscribeChar(cpsChar, this.onCyclingPowerData, 'CPS 0x2A63 notify', 4500);
      hasCpsData = true;
      channels.push('CPS');
    } catch (err) {
      this.channelErrors.cps = errMsg(err);
      console.warn('[AlpenRide BLE] CPS 0x2A63 subscribe failed:', err);
    }

    // 2. Subscribe to FTMS Indoor Bike Data (0x1826 / 0x2AD2) + inspect optional characteristics
    try {
      ftmsService = await withTimeout(server.getPrimaryService(BLE_UUIDS.FTMS_SERVICE), 5000, 'FTMS service');
      if (typeof ftmsService.getCharacteristics === 'function') {
        try {
          const allChars = await withTimeout(ftmsService.getCharacteristics(), 2500, 'FTMS chars list');
          for (const c of allChars) {
            this.discoveredChars.push(`1826/${describeChar(c)}`);
          }
        } catch {
          // optional diagnostic enumeration
        }
      }
      try {
        const featChar = await withTimeout(
          ftmsService.getCharacteristic(BLE_UUIDS.FTMS_FEATURE),
          2000,
          'FTMS 0x2ACC char',
        );
        const featVal = await withTimeout(featChar.readValue(), 2000, 'FTMS 0x2ACC read');
        this.ftmsFeatureHex = toHex(featVal, 16);
        if (featVal.byteLength >= 8) {
          this.ftmsTargetFeatures = featVal.getUint32(4, true);
        }
      } catch {
        // optional
      }
      try {
        const dataChar = await withTimeout(
          ftmsService.getCharacteristic(BLE_UUIDS.FTMS_INDOOR_BIKE_DATA),
          4000,
          'FTMS 0x2AD2 char',
        );
        ftmsDataChar = dataChar;
        await subscribeChar(dataChar, this.onFtmsIndoorBikeData, 'FTMS 0x2AD2 notify', 4000);
        hasFtmsData = true;
        channels.push('FTMS');
        if (dataChar.properties?.read) {
          try {
            const initVal = await withTimeout(dataChar.readValue(), 1500, 'FTMS 0x2AD2 initial read');
            if (initVal.byteLength >= 2) {
              this.ingestFtmsDataView(initVal);
            }
          } catch {
            // optional
          }
        }
      } catch (err) {
        this.channelErrors.ftms = errMsg(err);
        console.warn('[AlpenRide BLE] FTMS 0x2AD2 subscribe failed:', err);
      }
      // Cross Trainer Data (0x2ACE): elliptical / FitShow FS-E* machines emit power/speed/cadence here
      try {
        const xtChar = await withTimeout(
          ftmsService.getCharacteristic(BLE_UUIDS.FTMS_CROSS_TRAINER_DATA),
          2500,
          'FTMS 0x2ACE char',
        );
        await subscribeChar(xtChar, this.onFtmsCrossTrainerData, 'FTMS 0x2ACE notify', 2500);
        hasFtmsData = true;
        channels.push('FTMS-XT');
        if (xtChar.properties?.read) {
          try {
            const initVal = await withTimeout(xtChar.readValue(), 1500, 'FTMS 0x2ACE initial read');
            if (initVal.byteLength >= 2) {
              this.ingestFtmsCrossTrainerView(initVal);
            }
          } catch {
            // optional
          }
        }
      } catch {
        // Optional — only present on cross-trainers / dual-mode FTMS machines
      }
      for (const extraUuid of [BLE_UUIDS.FTMS_STATUS, BLE_UUIDS.FTMS_TRAINING_STATUS]) {
        try {
          const extraChar = await withTimeout(
            ftmsService.getCharacteristic(extraUuid),
            1500,
            `FTMS 0x${extraUuid.toString(16)} char`,
          );
          const tag = `0x${extraUuid.toString(16)}`;
          if (extraChar.properties?.read) {
            try {
              const initExtra = await withTimeout(extraChar.readValue(), 1200, `FTMS ${tag} read`);
              this.altHex[`1826/${extraUuid.toString(16)}`] = toHex(initExtra, 16);
            } catch {
              // optional
            }
          }
          const onStatus = (ev: Event) => {
            const t = ev.target as WebBleCharacteristic | null;
            if (!t?.value) return;
            this.ftmsStatusHex = `${tag}:${toHex(t.value, 16)}`;
          };
          await subscribeChar(extraChar, onStatus, `FTMS ${tag} notify`, 1500);
        } catch {
          // optional status characteristic
        }
      }
      for (const rangeUuid of [0x2ad6, 0x2ad8]) {
        try {
          const rc = await withTimeout(ftmsService.getCharacteristic(rangeUuid), 1200, `FTMS 0x${rangeUuid.toString(16)}`);
          const rv = await withTimeout(rc.readValue(), 1200, `FTMS 0x${rangeUuid.toString(16)} read`);
          this.altHex[`1826/${rangeUuid.toString(16)}`] = toHex(rv, 16);
        } catch {
          // optional
        }
      }
    } catch (err) {
      ftmsService = null;
      this.channelErrors.ftms = errMsg(err);
    }

    // 3. Subscribe to Tacx FE-C over BLE (6E40FEC1) for Road Feel, control fallback, and telemetry redundancy
    try {
      const fecService = await withTimeout(
        server.getPrimaryService(BLE_UUIDS.TACX_FEC_SERVICE),
        5000,
        'Tacx FE-C service',
      );
      try {
        const readChar = await withTimeout(
          fecService.getCharacteristic(BLE_UUIDS.TACX_FEC_READ_CHAR),
          4000,
          'Tacx FE-C read char',
        );
        await subscribeChar(readChar, this.onTacxFecData, 'Tacx FE-C notify', 4000);
        hasTacxFec = true;
        channels.push('FE-C');
      } catch (err) {
        this.channelErrors.fec = errMsg(err);
        console.warn('[AlpenRide BLE] Tacx FE-C read char subscribe failed:', err);
      }
      try {
        const writeChar = await withTimeout(
          fecService.getCharacteristic(BLE_UUIDS.TACX_FEC_WRITE_CHAR),
          4000,
          'Tacx FE-C write char',
        );
        this.tacxFecWriteChar = writeChar;
        hasTacxFec = true;
      } catch (err) {
        console.warn('[AlpenRide BLE] Tacx FE-C write char unavailable:', err);
      }
    } catch (err) {
      hasTacxFec = false;
      this.channelErrors.fec = errMsg(err);
    }

    // 4. FTMS Control Point (0x2AD9) handshake last; wait briefly for 0x80 indication before falling back to FE-C
    if (ftmsService) {
      const waitCtrlResp = (opCode: number, ms: number) =>
        new Promise<{ requestOpCode: number; resultCode: number; ok: boolean } | null>((resolve) => {
          const timer = setTimeout(() => {
            this.pendingCtrlWaiters.delete(opCode);
            resolve(null);
          }, ms);
          this.pendingCtrlWaiters.set(opCode, (resp) => {
            clearTimeout(timer);
            resolve(resp);
          });
        });

      try {
        const ctrlChar = await withTimeout(
          ftmsService.getCharacteristic(BLE_UUIDS.FTMS_CONTROL_POINT),
          3000,
          'FTMS 0x2AD9 char',
        );
        let ctrlIndicateOk = false;
        try {
          await subscribeChar(ctrlChar, this.onFtmsControlResponse, 'FTMS 0x2AD9 indicate', 3000);
          ctrlIndicateOk = true;
        } catch {
          // Some trainers allow writes without subscribing to indications
        }
        const reqRespPromise = ctrlIndicateOk ? waitCtrlResp(0x00, 1000) : Promise.resolve(null);
        await withTimeout(this.writeCharSafe(ctrlChar, encodeFtmsRequestControl()), 2500, 'FTMS RequestControl');
        const reqResp = await reqRespPromise;
        if (reqResp && !reqResp.ok) {
          this.channelErrors.ctrl = `RequestControl rejected (0x${reqResp.resultCode.toString(16)})`;
          this.ftmsControlChar = null;
        } else {
          try {
            const startRespPromise = ctrlIndicateOk ? waitCtrlResp(0x07, 600) : Promise.resolve(null);
            await withTimeout(this.writeCharSafe(ctrlChar, encodeFtmsStartOrResume()), 2500, 'FTMS StartOrResume');
            await startRespPromise;
          } catch (err) {
            // Older Tacx firmware rejects 0x07 when already running or idle — keep control if 0x00 succeeded
            console.warn('[AlpenRide BLE] FTMS Start/Resume (0x07) returned warning:', err);
          }
          this.ftmsControlChar = ctrlChar;
          hasFtmsControl = true;
        }
      } catch (err) {
        this.channelErrors.ctrl = errMsg(err);
        console.warn('[AlpenRide BLE] FTMS Control Point (0x2AD9) handshake failed, will use FE-C fallback if present:', err);
        this.ftmsControlChar = null;
      }
    }

    // 4b. When CPS/FE-C are missing, probe CSC (0x1816), Device Info (0x180A), and FitShow (0xFFF0) for diagnostics
    if (!hasCpsData && !hasTacxFec) {
      try {
        const disSvc = await withTimeout(server.getPrimaryService(BLE_UUIDS.DEVICE_INFO_SERVICE), 1500, 'DIS 0x180A');
        const dec = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;
        for (const [u, k] of [
          [0x2a29, 'mfg'],
          [0x2a24, 'model'],
          [0x2a26, 'fw'],
        ] as const) {
          try {
            const c = await withTimeout(disSvc.getCharacteristic(u), 1000, `DIS ${k}`);
            const v = await withTimeout(c.readValue(), 1000, `DIS ${k} read`);
            this.altHex[`dis/${k}`] = dec
              ? dec.decode(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)).replace(/\0+$/g, '').trim()
              : toHex(v, 20);
          } catch {
            // optional
          }
        }
      } catch {
        // DIS not present
      }
      for (const [svcUuid, svcTag] of [
        [BLE_UUIDS.CSC_SERVICE, '1816'],
        [BLE_UUIDS.FITSHOW_SERVICE, 'fff0'],
      ] as const) {
        try {
          const altSvc = await withTimeout(server.getPrimaryService(svcUuid), 2000, `${svcTag} service`);
          if (typeof altSvc.getCharacteristics === 'function') {
            const altChars = await withTimeout(altSvc.getCharacteristics(), 2000, `${svcTag} chars`);
            for (const ac of altChars) {
              const label = `${svcTag}/${describeChar(ac)}`;
              this.discoveredChars.push(label);
              if (svcUuid === BLE_UUIDS.FITSHOW_SERVICE && (ac.properties?.write || ac.properties?.writeWithoutResponse)) {
                fitshowWriteChar = ac;
              }
              if (svcUuid === BLE_UUIDS.FITSHOW_SERVICE && (ac.properties?.notify || ac.properties?.indicate)) {
                try {
                  const key = `${svcTag}/${shortUuid(ac.uuid)}`;
                  await subscribeChar(
                    ac,
                    (ev: Event) => {
                      const t = ev.target as WebBleCharacteristic | null;
                      if (!t?.value) return;
                      this.altHex[key] = toHex(t.value, 20);
                      this.emit();
                    },
                    `FitShow ${key}`,
                    1800,
                  );
                } catch {
                  // diagnostic probe only
                }
              }
            }
          }
        } catch {
          // service not present
        }
      }
    }

    if (isStale()) {
      return;
    }

    if (!hasFtmsData && !hasCpsData && !hasTacxFec) {
      throw new Error(
        'Trainer connected, but neither FTMS (0x1826), Cycling Power (0x1818), nor Tacx FE-C was accessible. Ensure "Open Bluetooth Connections" is enabled in the Garmin Tacx app and no other app/watch holds the BLE lock.',
      );
    }

    this.trainerStatus.protocol =
      hasFtmsData && hasTacxFec
        ? 'ftms+roadfeel'
        : hasFtmsData
          ? 'ftms'
          : hasTacxFec
            ? 'tacx-fec'
            : 'cps';
    this.trainerStatus.channels = channels;
    this.trainerStatus.controlPointOk = hasFtmsControl || this.tacxFecWriteChar !== null;
    this.trainerStatus.state = 'connected';
    this.trainerStatus.error = null;
    this.lastSentGradePct = Number.NaN;
    this.lastSentErgW = Number.NaN;
    this.lastSentSurface = 'asphalt';
    console.info(
      `[AlpenRide BLE] Connected to "${this.trainerStatus.deviceName}" | channels=[${channels.join(', ')}] | ftmsCtrl=${hasFtmsControl} | fecWrite=${Boolean(this.tacxFecWriteChar)}`,
    );
    if (this.ergEnabled) {
      this.queueErgTargetPower(this.computeEffectiveErgWatts(), true);
    }
    // One-shot wake-up for FitShow/FTMS bikes that accept 0x2AD2 subscribe + 0x2AD9 control yet emit 0 packets
    if (hasFtmsData && ftmsDataChar && this.channelStats.ftms.rawCount === 0) {
      const wakeDataChar = ftmsDataChar;
      this.ftmsWakeTimer = setTimeout(() => {
        this.ftmsWakeTimer = null;
        void (async () => {
          if (isStale() || this.trainerStatus.state !== 'connected' || this.channelStats.ftms.rawCount > 0) {
            return;
          }
          this.ftmsWakeAttempted = true;
          try {
            if (wakeDataChar.properties?.read) {
              const val = await withTimeout(wakeDataChar.readValue(), 1500, 'FTMS 0x2AD2 wake read');
              if (val.byteLength >= 2) this.ingestFtmsDataView(val);
            }
          } catch {
            // ignore
          }
          if (this.ftmsControlChar && !this.trainerWriteInFlight && !isStale()) {
            this.trainerWriteInFlight = true;
            try {
              // Some FitShow firmwares require Start/Resume (0x07) AFTER initial simulation params (0x11)
              await withTimeout(this.writeCharSafe(this.ftmsControlChar, encodeFtmsStartOrResume()), 2000, 'FTMS wake 0x07');
            } catch {
              // ignore
            } finally {
              this.trainerWriteInFlight = false;
            }
          }
          if (this.channelStats.ftms.rawCount === 0 && !isStale()) {
            try {
              // Re-enable CCCD notification once after RequestControl (Windows/Realtek BLE quirk)
              await withTimeout(wakeDataChar.startNotifications(), 2500, 'FTMS 0x2AD2 re-notify');
            } catch {
              // ignore
            }
          }
          // If FitShow UART (0xFFF2) is present and FTMS is still silent, send read-only SYS_STATUS / SYS_INFO queries
          if (this.channelStats.ftms.rawCount === 0 && fitshowWriteChar && !isStale()) {
            try {
              await withTimeout(
                this.writeCharSafe(fitshowWriteChar, new Uint8Array([0x02, 0x51, 0x51, 0x03])),
                1500,
                'FitShow SYS_STATUS',
              );
              await new Promise((r) => setTimeout(r, 200));
              await withTimeout(
                this.writeCharSafe(fitshowWriteChar, new Uint8Array([0x02, 0x50, 0x00, 0x50, 0x03])),
                1500,
                'FitShow SYS_INFO',
              );
            } catch {
              // ignore
            }
          }
          this.emit();
        })();
      }, 3500);
    }
    this.emit();
  }

  public disconnectTrainer(): void {
    this.trainerSessionGen++;
    this.trainerManualDisconnect = true;
    this.clearSubscribedTrainerChars();
    if (this.trainerDevice) {
      this.trainerDevice.removeEventListener('gattserverdisconnected', this.onTrainerDisconnected);
      if (this.trainerDevice.gatt?.connected) {
        this.trainerDevice.gatt.disconnect();
      }
    }
    this.trainerDevice = null;
    this.ftmsControlChar = null;
    this.tacxFecWriteChar = null;
    this.activePowerSource = null;
    this.activeCadenceSource = null;
    this.pendingSimCommand = null;
    this.pendingErgTargetW = null;
    this.ergPausedForLowCadence = false;
    this.lowCadenceSinceMs = null;
    this.ergRecoveryRampUntilMs = 0;
    this.lastPowerPacketMs = 0;
    this.lastCadencePacketMs = 0;
    this.trainerHrBpm = null;
    this.trainerHrLastPacketMs = 0;
    this.channelErrors = {};
    this.discoveredChars = [];
    this.ftmsFeatureHex = null;
    this.ftmsTargetFeatures = null;
    this.ftmsStatusHex = null;
    this.altHex = {};
    this.ftmsWakeAttempted = false;
    this.pendingCtrlWaiters.clear();
    this.lastCtrlRespHex = null;
    this.trainerStatus = {
      ...this.trainerStatus,
      state: 'idle',
      deviceName: null,
      protocol: 'none',
      channels: [],
      activeTelemetrySource: 'none',
      packetCount: 0,
      controlPointOk: false,
      lastRawHex: null,
      powerW: 0,
      cadenceRpm: 0,
      trainerSpeedKmh: 0,
      error: null,
    };
    this.emit();
  }

  private clearSubscribedTrainerChars(): void {
    if (this.ftmsWakeTimer !== null) {
      clearTimeout(this.ftmsWakeTimer);
      this.ftmsWakeTimer = null;
    }
    for (const sub of this.subscribedChars) {
      try {
        sub.char.removeEventListener('characteristicvaluechanged', sub.handler);
      } catch {
        // ignore
      }
    }
    this.subscribedChars = [];
  }

  /**
   * Queue a real-time road slope, wind, rolling resistance & surface simulation update
   * to the connected Tacx bike (debounced to ~3 Hz with serialized GATT writes).
   */
  public sendSimulationTarget(cmd: BleSimulationCommand): void {
    if (this.trainerStatus.state !== 'connected') return;
    // In ERG mode, hold target wattage (OpCode 0x05) instead of overriding with slope simulation
    if (this.ergEnabled) return;

    const now = performance.now();
    const gradePct = cmd.effectiveGrade * 100;
    // Compare against the effective surface sent when stopped (asphalt) so cobblestone/gravel
    // does not bypass rate limiting and flood GATT writes while stationary.
    const effectiveSurface: SurfaceType =
      cmd.speedMs !== undefined && cmd.speedMs < 0.5 ? 'asphalt' : cmd.surface;
    const surfaceChanged = this.roadFeelEnabled && effectiveSurface !== this.lastSentSurface;
    const gradeDelta = Math.abs(gradePct - this.lastSentGradePct);
    const windDelta = Math.abs(cmd.headwindMs - this.lastSentHeadwindMs);
    const elapsed = now - this.lastSimSentMs;

    // Rate-limit to ~3 Hz unless surface just changed (Road Feel should trigger immediately!)
    if (!surfaceChanged && elapsed < 320) {
      this.pendingSimCommand = cmd;
      return;
    }
    // Avoid flooding unchanged FTMS 0x11 writes over Windows BLE while stationary or cruising flat
    if (!surfaceChanged && Number.isFinite(this.lastSentGradePct) && gradeDelta < 0.05 && windDelta < 0.5) {
      if (cmd.speedMs === 0 || elapsed < 8000) {
        return;
      }
    }

    this.pendingSimCommand = cmd;
    if (this.isHrmHandshaking()) return;
    void this.flushSimulationQueue();
  }

  /**
   * Computes active ERG target taking into account ERG spiral-of-death recovery protection:
   * if cadence drops < 40 rpm for > 3 s on a high-power block, momentarily releases load
   * until the rider spins back >= 55 rpm, then ramps smoothly back over 4 seconds.
   */
  private computeEffectiveErgWatts(): number {
    if (!this.ergEnabled) return this.ergTargetW;
    if (this.ergPausedForLowCadence) {
      return Math.max(45, Math.min(110, Math.round(this.ergTargetW * 0.45)));
    }
    const now = Date.now();
    if (now < this.ergRecoveryRampUntilMs) {
      const progress = 1 - (this.ergRecoveryRampUntilMs - now) / 4000;
      const floorW = Math.max(45, Math.min(110, Math.round(this.ergTargetW * 0.45)));
      return Math.round(floorW + (this.ergTargetW - floorW) * Math.max(0, Math.min(1, progress)));
    }
    return this.ergTargetW;
  }

  private evaluateErgSpiralGuard(cadenceRpm: number): void {
    if (!this.ergEnabled || this.ergTargetW < 140) {
      if (this.ergPausedForLowCadence) {
        this.ergPausedForLowCadence = false;
        this.lowCadenceSinceMs = null;
        this.trainerStatus.ergPausedForLowCadence = false;
      }
      return;
    }
    const now = Date.now();
    if (!this.ergPausedForLowCadence) {
      if (cadenceRpm < 40) {
        if (this.lowCadenceSinceMs === null) {
          this.lowCadenceSinceMs = now;
        } else if (now - this.lowCadenceSinceMs >= 3000) {
          this.ergPausedForLowCadence = true;
          this.trainerStatus.ergPausedForLowCadence = true;
          const eff = this.computeEffectiveErgWatts();
          this.trainerStatus.ergEffectiveTargetW = eff;
          this.queueErgTargetPower(eff, true);
        }
      } else {
        this.lowCadenceSinceMs = null;
      }
    } else if (cadenceRpm >= 55) {
      this.ergPausedForLowCadence = false;
      this.lowCadenceSinceMs = null;
      this.ergRecoveryRampUntilMs = now + 4000;
      this.trainerStatus.ergPausedForLowCadence = false;
      const eff = this.computeEffectiveErgWatts();
      this.trainerStatus.ergEffectiveTargetW = eff;
      this.queueErgTargetPower(eff, true);
    }

    if (now < this.ergRecoveryRampUntilMs) {
      const eff = this.computeEffectiveErgWatts();
      this.trainerStatus.ergEffectiveTargetW = eff;
      this.queueErgTargetPower(eff, false);
    }
  }

  private queueErgTargetPower(watts: number, immediate = false): void {
    if (this.trainerStatus.state !== 'connected') return;
    const now = performance.now();
    if (
      !immediate &&
      Number.isFinite(this.lastSentErgW) &&
      Math.abs(watts - this.lastSentErgW) < 2 &&
      now - this.lastErgSentMs < 2000
    ) {
      return;
    }
    if (!immediate && now - this.lastErgSentMs < 650) {
      this.pendingErgTargetW = watts;
      return;
    }
    this.pendingErgTargetW = watts;
    if (this.isHrmHandshaking()) return;
    void this.flushErgQueue();
  }

  /** Serialized ERG mode target wattage command (FTMS OpCode 0x05 + Tacx FE-C Page 49 fallback) */
  public async sendErgTargetPower(watts: number): Promise<void> {
    this.queueErgTargetPower(watts, true);
  }

  private async flushErgQueue(): Promise<void> {
    if (this.trainerWriteInFlight || this.pendingErgTargetW === null || this.isHrmHandshaking()) return;
    if (this.trainerStatus.state !== 'connected') return;
    const watts = this.pendingErgTargetW;
    this.pendingErgTargetW = null;
    this.trainerWriteInFlight = true;

    try {
      if (this.ftmsControlChar) {
        await withTimeout(this.writeCharSafe(this.ftmsControlChar, encodeFtmsTargetPower(watts)), 2500, 'FTMS ERG write');
      } else if (this.tacxFecWriteChar) {
        await withTimeout(this.writeCharSafe(this.tacxFecWriteChar, encodeFecTargetPower(watts)), 2500, 'FE-C ERG write');
      }
      this.lastErgSentMs = performance.now();
      this.lastSentErgW = watts;
      this.trainerStatus.ergEffectiveTargetW = watts;
    } catch {
      // Transient GATT error; next tick / watchdog recovers
    } finally {
      this.trainerWriteInFlight = false;
      if (this.pendingErgTargetW !== null && this.ergEnabled) {
        void this.flushErgQueue();
      } else if (this.pendingSimCommand && !this.ergEnabled) {
        void this.flushSimulationQueue();
      }
    }
  }

  private async flushSimulationQueue(): Promise<void> {
    if (this.trainerWriteInFlight || !this.pendingSimCommand || this.isHrmHandshaking()) return;
    const cmd = this.pendingSimCommand;
    this.pendingSimCommand = null;
    this.trainerWriteInFlight = true;

    try {
      const gradePct = cmd.effectiveGrade * 100;
      if (this.ftmsControlChar) {
        const useInclination =
          this.ftmsTargetFeatures !== null &&
          (this.ftmsTargetFeatures & 0x2000) === 0 &&
          (this.ftmsTargetFeatures & 0x0002) !== 0;
        const packet = useInclination
          ? encodeFtmsTargetInclination(gradePct)
          : encodeFtmsIndoorBikeSimulation({
              windSpeedMs: cmd.headwindMs,
              gradePercent: gradePct,
              crr: cmd.crr,
              cw: cmd.cw,
            });
        await withTimeout(this.writeCharSafe(this.ftmsControlChar, packet), 2500, 'FTMS sim write');
      } else if (this.tacxFecWriteChar) {
        const packet = encodeFecTrackResistance(gradePct, cmd.crr);
        await withTimeout(this.writeCharSafe(this.tacxFecWriteChar, packet), 2500, 'FE-C sim write');
      }

      this.lastSimSentMs = performance.now();
      this.lastSentGradePct = gradePct;
      this.lastSentHeadwindMs = cmd.headwindMs;
      this.trainerStatus.lastSentGradePct = gradePct;

      // Send Tacx NEO Road Feel surface vibration when surface changes (silenced smoothly when stopped!)
      const effectiveSurface: SurfaceType =
        cmd.speedMs !== undefined && cmd.speedMs < 0.5 ? 'asphalt' : cmd.surface;
      if (this.roadFeelEnabled && this.tacxFecWriteChar && effectiveSurface !== this.lastSentSurface) {
        const speedIntensity =
          cmd.speedMs !== undefined
            ? Math.round(Math.max(40, Math.min(90, 40 + cmd.speedMs * 4.5)))
            : 75;
        const rfPacket = encodeTacxRoadFeel(effectiveSurface, speedIntensity);
        await withTimeout(this.writeCharSafe(this.tacxFecWriteChar, rfPacket), 2500, 'Tacx Road Feel write');
        this.lastSentSurface = effectiveSurface;
        this.trainerStatus.activeRoadFeelSurface = effectiveSurface;
      }
    } catch {
      // Transient GATT write error; watchdog handles full disconnect
    } finally {
      this.trainerWriteInFlight = false;
      if (this.pendingSimCommand && performance.now() - this.lastSimSentMs >= 320) {
        void this.flushSimulationQueue();
      }
    }
  }

  /**
   * Prompt the browser Bluetooth picker to pair any standard BLE Heart Rate Monitor (0x180D).
   */
  public async connectHrm(): Promise<void> {
    const gen = ++this.hrmSessionGen;
    this.hrmManualDisconnect = false;
    this.hrmStatus.error = null;
    this.hrmStatus.state = 'scanning';
    this.emit();

    try {
      const bt = getNavigatorBluetooth();
      const device = await bt.requestDevice({
        filters: [
          { services: [BLE_UUIDS.HEART_RATE_SERVICE] },
          { namePrefix: 'HRM' },
          { namePrefix: 'Garmin' },
          { namePrefix: 'GARMIN' },
          { namePrefix: 'Polar' },
          { namePrefix: 'Wahoo' },
        ],
        optionalServices: [
          BLE_UUIDS.HEART_RATE_SERVICE,
          BLE_UUIDS.BATTERY_SERVICE,
          0x180a, // Device Information Service (Garmin model/firmware)
        ],
      });

      if (this.hrmDevice && this.hrmDevice !== device) {
        this.hrmDevice.removeEventListener('gattserverdisconnected', this.onHrmDisconnected);
        if (this.hrmDevice.gatt?.connected) {
          this.hrmDevice.gatt.disconnect();
        }
      }
      if (this.hrmSessionGen !== gen || this.hrmManualDisconnect) return;
      this.clearSubscribedHrmChar();
      this.hrmDevice = device;
      this.hrmStatus.deviceName = device.name ?? 'Garmin HRM-Pro Plus';
      device.removeEventListener('gattserverdisconnected', this.onHrmDisconnected);
      device.addEventListener('gattserverdisconnected', this.onHrmDisconnected);
      await this.waitForTrainerWriteIdle(600);
      if (this.hrmSessionGen !== gen || this.hrmManualDisconnect || this.hrmDevice !== device) return;
      await this.establishHrmGatt(device, gen);
    } catch (err) {
      if (this.hrmSessionGen !== gen || this.hrmManualDisconnect) return;
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('cancel')) {
        this.hrmStatus.state = 'idle';
        this.hrmStatus.error = null;
      } else {
        this.hrmStatus.state = 'error';
        const lower = msg.toLowerCase();
        if (
          lower.includes('security') ||
          lower.includes('not supported') ||
          lower.includes('gatt') ||
          lower.includes('timed out')
        ) {
          this.hrmStatus.error =
            `${msg} — Tip: moisten strap pads, close Garmin Connect on phone/watch (HRM-Pro Plus shares BLE slots), and if Tacx is already connected try pairing the HRM first or click Connect again.`;
        } else {
          this.hrmStatus.error = msg;
        }
      }
      this.emit();
    } finally {
      this.resumePendingTrainerWrites();
    }
  }

  private async waitForTrainerWriteIdle(maxMs: number): Promise<void> {
    if (!this.trainerWriteInFlight) return;
    const deadline = Date.now() + maxMs;
    while (this.trainerWriteInFlight && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  private clearSubscribedHrmChar(): void {
    if (this.hrmBatteryTimer !== null) {
      clearTimeout(this.hrmBatteryTimer);
      this.hrmBatteryTimer = null;
    }
    if (!this.hrmSubscribedChar) return;
    try {
      this.hrmSubscribedChar.char.removeEventListener(
        'characteristicvaluechanged',
        this.hrmSubscribedChar.handler,
      );
    } catch {
      // ignore
    }
    this.hrmSubscribedChar = null;
  }

  private async establishHrmGatt(device: WebBleDevice, gen = this.hrmSessionGen): Promise<void> {
    if (!device.gatt) {
      throw new Error('Selected Heart Rate Monitor does not expose a GATT server.');
    }
    const isStale = () =>
      this.hrmSessionGen !== gen || this.hrmManualDisconnect || this.hrmDevice !== device;

    this.clearSubscribedHrmChar();
    this.hrmStatus.state = 'connecting';
    this.emit();

    const server = await withTimeout(device.gatt.connect(), 8000, 'HRM GATT connect');
    if (isStale()) return;
    this.hrmStatus.state = 'negotiating';
    this.emit();

    const hrService = await withTimeout(
      server.getPrimaryService(BLE_UUIDS.HEART_RATE_SERVICE),
      4000,
      'HRM 0x180D service',
    );
    const hrChar = await withTimeout(
      hrService.getCharacteristic(BLE_UUIDS.HEART_RATE_MEASUREMENT),
      3500,
      'HRM 0x2A37 char',
    );
    hrChar.addEventListener('characteristicvaluechanged', this.onHrmData);
    try {
      await withTimeout(hrChar.startNotifications(), 4000, 'HRM 0x2A37 notify');
      this.hrmSubscribedChar = { char: hrChar, handler: this.onHrmData };
    } catch (err) {
      hrChar.removeEventListener('characteristicvaluechanged', this.onHrmData);
      throw err;
    }

    if (isStale()) {
      this.clearSubscribedHrmChar();
      return;
    }

    this.hrmStatus.state = 'connected';
    this.hrmStatus.error = null;
    this.emit();

    // Read optional battery level asynchronously afterwards so a slow 0x180F characteristic never stalls HR
    this.hrmBatteryTimer = setTimeout(() => {
      this.hrmBatteryTimer = null;
      void (async () => {
        if (isStale() || this.hrmStatus.state !== 'connected') {
          return;
        }
        try {
          const batService = await withTimeout(
            server.getPrimaryService(BLE_UUIDS.BATTERY_SERVICE),
            2000,
            'HRM battery service',
          );
          const batChar = await withTimeout(
            batService.getCharacteristic(BLE_UUIDS.BATTERY_LEVEL),
            2000,
            'HRM battery char',
          );
          const val = await withTimeout(batChar.readValue(), 2000, 'HRM battery read');
          if (
            val.byteLength >= 1 &&
            !isStale() &&
            this.hrmStatus.state === 'connected'
          ) {
            this.hrmStatus.batteryPct = val.getUint8(0);
            this.emit();
          }
        } catch {
          // Optional battery service unavailable
        }
      })();
    }, 250);
  }

  public disconnectHrm(): void {
    this.hrmSessionGen++;
    this.hrmManualDisconnect = true;
    this.clearSubscribedHrmChar();
    if (this.hrmDevice) {
      this.hrmDevice.removeEventListener('gattserverdisconnected', this.onHrmDisconnected);
      if (this.hrmDevice.gatt?.connected) {
        this.hrmDevice.gatt.disconnect();
      }
    }
    this.hrmDevice = null;
    this.hrmStatus = {
      state: 'idle',
      deviceName: null,
      bpm: null,
      sensorContactDetected: false,
      batteryPct: null,
      lastPacketMs: 0,
      error: null,
    };
    this.emit();
    this.resumePendingTrainerWrites();
  }

  private recordRawHex(source: Exclude<TelemetryChannelSource, 'none'>, view: DataView): string {
    const n = Math.min(20, view.byteLength);
    let hex = '';
    for (let i = 0; i < n; i++) {
      hex += (i > 0 ? ' ' : '') + view.getUint8(i).toString(16).padStart(2, '0');
    }
    const stat = this.channelStats[source];
    stat.rawCount++;
    stat.lastHex = hex;
    return hex;
  }

  private readonly onFtmsControlResponse = (event: Event): void => {
    const target = event.target as WebBleCharacteristic | null;
    if (!target?.value) return;
    let hex = '';
    for (let i = 0; i < Math.min(8, target.value.byteLength); i++) {
      hex += (i > 0 ? ' ' : '') + target.value.getUint8(i).toString(16).padStart(2, '0');
    }
    this.lastCtrlRespHex = hex;
    const resp = parseFtmsControlPointResponse(target.value);
    if (resp) {
      const waiter = this.pendingCtrlWaiters.get(resp.requestOpCode);
      if (waiter) {
        this.pendingCtrlWaiters.delete(resp.requestOpCode);
        waiter(resp);
      }
      if (!resp.ok) {
        console.warn(
          `[AlpenRide BLE] FTMS Control Point rejected op=0x${resp.requestOpCode.toString(16)} result=0x${resp.resultCode.toString(16)}`,
        );
      }
    }
  };

  private ingestFtmsDataView(value: DataView): void {
    this.recordRawHex('ftms', value);
    const parsed = parseIndoorBikeData(value);
    // If trainer rebroadcasts HR and no dedicated HRM strap is paired, record it as fallback HR
    if (parsed.heartRateBpm !== null && this.hrmStatus.state !== 'connected') {
      const now = Date.now();
      this.trainerHrBpm = parsed.heartRateBpm;
      this.trainerHrLastPacketMs = now;
      this.hrmStatus.bpm = parsed.heartRateBpm;
      this.hrmStatus.lastPacketMs = now;
    }
    this.ingestTrainerTelemetry('ftms', parsed.powerW, parsed.cadenceRpm, parsed.speedKmh, value);
  }

  private ingestFtmsCrossTrainerView(value: DataView): void {
    const hex = this.recordRawHex('ftms', value);
    this.altHex['1826/2ace'] = hex;
    const parsed = parseCrossTrainerData(value);
    if (parsed.heartRateBpm !== null && this.hrmStatus.state !== 'connected') {
      const now = Date.now();
      this.trainerHrBpm = parsed.heartRateBpm;
      this.trainerHrLastPacketMs = now;
      this.hrmStatus.bpm = parsed.heartRateBpm;
      this.hrmStatus.lastPacketMs = now;
    }
    this.ingestTrainerTelemetry('ftms', parsed.powerW, parsed.cadenceRpm, parsed.speedKmh, value);
  }

  private readonly onFtmsIndoorBikeData = (event: Event): void => {
    const target = event.target as WebBleCharacteristic | null;
    if (!target?.value) return;
    this.ingestFtmsDataView(target.value);
  };

  private readonly onFtmsCrossTrainerData = (event: Event): void => {
    const target = event.target as WebBleCharacteristic | null;
    if (!target?.value) return;
    this.ingestFtmsCrossTrainerView(target.value);
  };

  private readonly onCyclingPowerData = (event: Event): void => {
    const target = event.target as WebBleCharacteristic | null;
    if (!target?.value) return;
    this.recordRawHex('cps', target.value);
    const parsed = parseCyclingPowerMeasurement(target.value);
    if (!parsed) return;
    let cadenceRpm: number | null = null;
    if (parsed.cumulativeCrankRevs !== null && parsed.lastCrankEventTime1024 !== null) {
      if (this.prevCpsCrankRevs !== null && this.prevCpsCrankTime !== null) {
        cadenceRpm = computeCrankCadenceRpm(
          this.prevCpsCrankRevs,
          this.prevCpsCrankTime,
          parsed.cumulativeCrankRevs,
          parsed.lastCrankEventTime1024,
        );
        // Zero cadence if power dropped to 0 and crank hasn't moved
        if (cadenceRpm === null && parsed.powerW === 0 && parsed.cumulativeCrankRevs === this.prevCpsCrankRevs) {
          cadenceRpm = 0;
        }
      }
      this.prevCpsCrankRevs = parsed.cumulativeCrankRevs;
      this.prevCpsCrankTime = parsed.lastCrankEventTime1024;
    }
    this.ingestTrainerTelemetry('cps', parsed.powerW, cadenceRpm, null, target.value);
  };

  private readonly onTacxFecData = (event: Event): void => {
    const target = event.target as WebBleCharacteristic | null;
    if (!target?.value) return;
    this.recordRawHex('fec', target.value);
    const parsed = parseFecFrame(target.value);
    if (!parsed) return;
    this.ingestTrainerTelemetry(
      'fec',
      parsed.powerW ?? null,
      parsed.cadenceRpm ?? null,
      parsed.speedKmh ?? null,
      target.value,
    );
  };

  /**
   * Fuses concurrent FTMS, CPS (0x2A63), and Tacx FE-C telemetry streams without 0-W flicker:
   * - A stuck/silent 0 W channel will never overwrite a live channel reporting > 0 W.
   * - When the active channel itself drops to 0 W (rider stops pedaling), power drops to 0 W immediately.
   */
  public ingestTrainerTelemetry(
    source: Exclude<TelemetryChannelSource, 'none'>,
    powerW: number | null,
    cadenceRpm: number | null,
    speedKmh: number | null,
    rawView?: DataView,
    nowMs = Date.now(),
  ): void {
    const stat = this.channelStats[source];
    stat.lastPacketMs = nowMs;
    stat.count++;
    if (powerW !== null && Number.isFinite(powerW)) stat.lastPowerW = Math.round(powerW);
    if (cadenceRpm !== null && Number.isFinite(cadenceRpm)) stat.lastCadenceRpm = Math.round(cadenceRpm * 10) / 10;
    if (speedKmh !== null && Number.isFinite(speedKmh)) stat.lastSpeedKmh = Math.round(speedKmh * 10) / 10;
    this.trainerStatus.packetCount++;
    this.trainerStatus.lastPacketMs = nowMs;

    if (rawView && rawView.byteLength > 0) {
      const n = Math.min(16, rawView.byteLength);
      let hex = '';
      for (let i = 0; i < n; i++) {
        hex += (i > 0 ? ' ' : '') + rawView.getUint8(i).toString(16).padStart(2, '0');
      }
      this.trainerStatus.lastRawHex = `${source}:${hex}`;
    }

    if (stat.count === 1) {
      console.info(
        `[AlpenRide BLE] First packet on ${source.toUpperCase()}: power=${powerW ?? 'null'}W cad=${cadenceRpm ?? 'null'}rpm spd=${speedKmh ?? 'null'}km/h raw=${this.trainerStatus.lastRawHex ?? ''}`,
      );
    }

    const otherHasFreshNonZeroPower = (['cps', 'ftms', 'fec'] as const).some(
      (k) => k !== source && nowMs - this.channelStats[k].lastNonZeroPowerMs < 4000,
    );
    const otherHasFreshNonZeroCad = (['ftms', 'fec', 'cps'] as const).some(
      (k) => k !== source && nowMs - this.channelStats[k].lastNonZeroCadenceMs < 4000,
    );

    if (powerW !== null && Number.isFinite(powerW)) {
      this.lastPowerPacketMs = nowMs;
      const cleanW = Math.max(0, Math.min(3000, Math.round(powerW)));
      if (cleanW > 0) {
        stat.lastNonZeroPowerMs = nowMs;
        // Prefer CPS > FTMS > FE-C when multiple channels are actively delivering watts
        const prio: Record<Exclude<TelemetryChannelSource, 'none'>, number> = { cps: 3, ftms: 2, fec: 1 };
        const cur = this.activePowerSource;
        const curIsFresh = cur !== null && nowMs - this.channelStats[cur].lastNonZeroPowerMs < 1500;
        if (!cur || !curIsFresh || prio[source] >= prio[cur]) {
          this.activePowerSource = source;
          this.trainerStatus.activeTelemetrySource = source;
          this.trainerStatus.powerW = cleanW;
        }
      } else if (this.activePowerSource === source || !otherHasFreshNonZeroPower) {
        // Release active slot when this channel drops to 0 W so another live channel can take over immediately
        if (this.activePowerSource === source) {
          this.activePowerSource = null;
        }
        this.trainerStatus.powerW = 0;
        if (!this.trainerStatus.activeTelemetrySource || this.trainerStatus.activeTelemetrySource === 'none') {
          this.trainerStatus.activeTelemetrySource = source;
        }
      }
    }

    if (cadenceRpm !== null && Number.isFinite(cadenceRpm)) {
      this.lastCadencePacketMs = nowMs;
      const cleanCad = Math.max(0, Math.min(240, Math.round(cadenceRpm * 10) / 10));
      if (cleanCad > 0) {
        stat.lastNonZeroCadenceMs = nowMs;
        const prio: Record<Exclude<TelemetryChannelSource, 'none'>, number> = { ftms: 3, fec: 2, cps: 1 };
        const cur = this.activeCadenceSource;
        const curIsFresh = cur !== null && nowMs - this.channelStats[cur].lastNonZeroCadenceMs < 1500;
        if (!cur || !curIsFresh || prio[source] >= prio[cur]) {
          this.activeCadenceSource = source;
          this.trainerStatus.cadenceRpm = cleanCad;
        }
      } else if (this.activeCadenceSource === source || !otherHasFreshNonZeroCad) {
        if (this.activeCadenceSource === source) {
          this.activeCadenceSource = null;
        }
        this.trainerStatus.cadenceRpm = 0;
      }
    }

    if (speedKmh !== null && Number.isFinite(speedKmh)) {
      this.trainerStatus.trainerSpeedKmh = Math.max(0, speedKmh);
    }

    this.evaluateErgSpiralGuard(this.trainerStatus.cadenceRpm);
    this.emit();
  }

  private readonly onHrmData = (event: Event): void => {
    const target = event.target as WebBleCharacteristic | null;
    if (!target?.value) return;
    const parsed = parseHeartRateMeasurement(target.value);
    if (!parsed) return;
    this.hrmStatus.sensorContactDetected = parsed.sensorContactSupported
      ? parsed.sensorContactDetected
      : parsed.bpm > 0;
    this.hrmStatus.bpm = parsed.bpm > 0 ? parsed.bpm : null;
    this.hrmStatus.lastPacketMs = Date.now();
    this.emit();
  };

  private readonly onTrainerDisconnected = (): void => {
    if (this.trainerManualDisconnect || this.trainerResettingGatt || !this.trainerDevice) return;
    const device = this.trainerDevice;
    const gen = ++this.trainerSessionGen;
    this.clearSubscribedTrainerChars();
    this.ftmsControlChar = null;
    this.tacxFecWriteChar = null;
    this.pendingCtrlWaiters.clear();
    this.activePowerSource = null;
    this.activeCadenceSource = null;
    this.lastPowerPacketMs = 0;
    this.lastCadencePacketMs = 0;
    this.trainerStatus.state = 'reconnecting';
    this.trainerStatus.powerW = 0;
    this.trainerStatus.cadenceRpm = 0;
    this.trainerStatus.trainerSpeedKmh = 0;
    this.trainerStatus.lastPacketMs = 0;
    this.emit();
    const isCancelled = () =>
      this.trainerManualDisconnect || this.trainerSessionGen !== gen || this.trainerDevice !== device;
    void this.attemptReconnect(
      device,
      isCancelled,
      (dev) => this.establishTrainerGatt(dev, gen),
      (err) => {
        if (isCancelled()) return;
        this.trainerStatus.state = 'error';
        this.trainerStatus.error = `Tacx connection lost (${err}). Click Connect to re-pair.`;
        this.emit();
      },
    );
  };

  private readonly onHrmDisconnected = (): void => {
    if (this.hrmManualDisconnect || !this.hrmDevice) return;
    const device = this.hrmDevice;
    const gen = ++this.hrmSessionGen;
    this.clearSubscribedHrmChar();
    this.hrmStatus.state = 'reconnecting';
    this.hrmStatus.bpm = null;
    this.hrmStatus.sensorContactDetected = false;
    this.emit();
    const isCancelled = () =>
      this.hrmManualDisconnect || this.hrmSessionGen !== gen || this.hrmDevice !== device;
    void this.attemptReconnect(
      device,
      isCancelled,
      (dev) =>
        this.establishHrmGatt(dev, gen).catch((err) => {
          if (!isCancelled()) {
            this.hrmStatus.state = 'reconnecting';
            this.resumePendingTrainerWrites();
          }
          throw err;
        }),
      (err) => {
        if (isCancelled()) return;
        this.hrmStatus.state = 'error';
        this.hrmStatus.error = `HRM connection lost (${err}).`;
        this.emit();
      },
    ).finally(() => this.resumePendingTrainerWrites());
  };

  public dispose(): void {
    this.disconnectTrainer();
    this.disconnectHrm();
    this.listeners.clear();
  }

  private async attemptReconnect(
    device: WebBleDevice,
    isCancelled: () => boolean,
    connectFn: (dev: WebBleDevice) => Promise<void>,
    onExhausted: (errMsg: string) => void,
  ): Promise<void> {
    let lastErr = 'disconnected';
    for (let attempt = 1; attempt <= 5; attempt++) {
      if (isCancelled()) return;
      await new Promise((r) => setTimeout(r, 1400 * attempt));
      if (isCancelled()) return;
      try {
        await connectFn(device);
        return;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }
    onExhausted(lastErr);
  }

  private async writeCharSafe(
    char: WebBleCharacteristic,
    data: Uint8Array<ArrayBuffer>,
  ): Promise<void> {
    const preferNoResp = Boolean(char.properties?.writeWithoutResponse && !char.properties?.write);
    if (preferNoResp && typeof char.writeValueWithoutResponse === 'function') {
      try {
        await char.writeValueWithoutResponse(data);
        return;
      } catch {
        // fall through to write-with-response
      }
    }
    if (typeof char.writeValueWithResponse === 'function') {
      try {
        await char.writeValueWithResponse(data);
        return;
      } catch (err) {
        if (typeof char.writeValueWithoutResponse === 'function') {
          await char.writeValueWithoutResponse(data);
          return;
        }
        throw err;
      }
    }
    await char.writeValue(data);
  }

  private emit(): void {
    const snap = this.getStatus();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }
}
