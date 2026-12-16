import type { SurfaceType } from '@swiss-cycling/shared';
import {
  encodeFtmsIndoorBikeSimulation,
  encodeFtmsRequestControl,
  encodeFtmsStartOrResume,
  encodeFtmsTargetPower,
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
  readonly value?: DataView;
  startNotifications(): Promise<WebBleCharacteristic>;
  stopNotifications(): Promise<WebBleCharacteristic>;
  readValue(): Promise<DataView>;
  writeValue(value: BufferSource): Promise<void>;
  writeValueWithoutResponse?(value: BufferSource): Promise<void>;
  writeValueWithResponse?(value: BufferSource): Promise<void>;
}

interface WebBleService {
  getCharacteristic(uuid: string | number): Promise<WebBleCharacteristic>;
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

export type TrainerProtocol = 'none' | 'ftms' | 'ftms+roadfeel' | 'tacx-fec';

export interface TrainerStatusSnapshot {
  state: BleConnectionState;
  deviceName: string | null;
  protocol: TrainerProtocol;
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
  private ftmsControlChar: WebBleCharacteristic | null = null;
  private tacxFecWriteChar: WebBleCharacteristic | null = null;
  private trainerManualDisconnect = false;
  private trainerWriteInFlight = false;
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

  private trainerStatus: TrainerStatusSnapshot = {
    state: 'idle',
    deviceName: null,
    protocol: 'none',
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
  private hrmManualDisconnect = false;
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

  public isTrainerConnected(): boolean {
    return this.trainerStatus.state === 'connected';
  }

  public getLivePowerW(): number {
    // Zero out stale power if no packet arrived for >3.5s
    if (Date.now() - this.trainerStatus.lastPacketMs > 3500) return 0;
    return this.trainerStatus.powerW;
  }

  public getLiveCadenceRpm(): number {
    if (Date.now() - this.trainerStatus.lastPacketMs > 3500) return 0;
    return this.trainerStatus.cadenceRpm;
  }

  public getLiveHeartRateBpm(): number | null {
    if (this.hrmStatus.state === 'connected' && Date.now() - this.hrmStatus.lastPacketMs < 6000) {
      return this.hrmStatus.bpm;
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
      // Force next simulation tick to re-apply current road slope
      this.lastSentGradePct = Number.NaN;
    }
    this.emit();
  }

  /**
   * Prompt the browser Bluetooth picker to pair a Tacx NEO Bike or FTMS smart trainer.
   */
  public async connectTrainer(): Promise<void> {
    this.trainerManualDisconnect = false;
    this.trainerStatus.error = null;
    this.trainerStatus.state = 'scanning';
    this.emit();

    try {
      const bt = getNavigatorBluetooth();
      const device = await bt.requestDevice({
        filters: [
          { services: [BLE_UUIDS.FTMS_SERVICE] },
          { services: [BLE_UUIDS.TACX_FEC_SERVICE] },
          { namePrefix: 'Tacx' },
          { namePrefix: 'TACX' },
          { namePrefix: 'NEO' },
          { namePrefix: 'FLUX' },
        ],
        optionalServices: [
          BLE_UUIDS.FTMS_SERVICE,
          BLE_UUIDS.TACX_FEC_SERVICE,
          BLE_UUIDS.CYCLING_POWER_SERVICE,
          BLE_UUIDS.HEART_RATE_SERVICE,
          BLE_UUIDS.BATTERY_SERVICE,
        ],
      });

      this.trainerDevice = device;
      this.trainerStatus.deviceName = device.name ?? 'Tacx Smart Bike';
      device.addEventListener('gattserverdisconnected', this.onTrainerDisconnected);
      await this.establishTrainerGatt(device);
    } catch (err) {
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

  private async establishTrainerGatt(device: WebBleDevice): Promise<void> {
    if (!device.gatt) {
      throw new Error('Selected BLE device does not expose a GATT server.');
    }

    this.trainerStatus.state = 'connecting';
    this.emit();

    const server = await device.gatt.connect();
    this.trainerStatus.state = 'negotiating';
    this.emit();

    this.ftmsControlChar = null;
    this.tacxFecWriteChar = null;

    let hasFtms = false;
    let hasTacxFec = false;

    // 1. Primary: Standard FTMS (0x1826)
    try {
      const ftmsService = await server.getPrimaryService(BLE_UUIDS.FTMS_SERVICE);
      const dataChar = await ftmsService.getCharacteristic(BLE_UUIDS.FTMS_INDOOR_BIKE_DATA);
      dataChar.addEventListener('characteristicvaluechanged', this.onFtmsIndoorBikeData);
      await dataChar.startNotifications();

      const ctrlChar = await ftmsService.getCharacteristic(BLE_UUIDS.FTMS_CONTROL_POINT);
      try {
        await ctrlChar.startNotifications();
      } catch {
        // Some trainers allow writes without subscribing to indications
      }
      this.ftmsControlChar = ctrlChar;
      await this.writeCharSafe(ctrlChar, encodeFtmsRequestControl());
      await this.writeCharSafe(ctrlChar, encodeFtmsStartOrResume());
      hasFtms = true;
    } catch {
      hasFtms = false;
    }

    // 2. Secondary / Road Feel Channel: Tacx FE-C over BLE (6E40FEC1)
    try {
      const fecService = await server.getPrimaryService(BLE_UUIDS.TACX_FEC_SERVICE);
      const writeChar = await fecService.getCharacteristic(BLE_UUIDS.TACX_FEC_WRITE_CHAR);
      this.tacxFecWriteChar = writeChar;
      hasTacxFec = true;

      // Subscribe to FE-C telemetry only if FTMS was unavailable
      if (!hasFtms) {
        const readChar = await fecService.getCharacteristic(BLE_UUIDS.TACX_FEC_READ_CHAR);
        readChar.addEventListener('characteristicvaluechanged', this.onTacxFecData);
        await readChar.startNotifications();
      }
    } catch {
      hasTacxFec = false;
    }

    if (!hasFtms && !hasTacxFec) {
      throw new Error(
        'Trainer connected, but neither FTMS (0x1826) nor Tacx FE-C was accessible. Ensure "Open Bluetooth Connections" is enabled in the Garmin Tacx app and no other app holds the BLE lock.',
      );
    }

    this.trainerStatus.protocol =
      hasFtms && hasTacxFec ? 'ftms+roadfeel' : hasFtms ? 'ftms' : 'tacx-fec';
    this.trainerStatus.state = 'connected';
    this.trainerStatus.error = null;
    this.lastSentGradePct = Number.NaN;
    this.lastSentErgW = Number.NaN;
    this.lastSentSurface = 'asphalt';
    if (this.ergEnabled) {
      this.queueErgTargetPower(this.computeEffectiveErgWatts(), true);
    }
    this.emit();
  }

  public disconnectTrainer(): void {
    this.trainerManualDisconnect = true;
    if (this.trainerDevice) {
      this.trainerDevice.removeEventListener('gattserverdisconnected', this.onTrainerDisconnected);
      if (this.trainerDevice.gatt?.connected) {
        this.trainerDevice.gatt.disconnect();
      }
    }
    this.trainerDevice = null;
    this.ftmsControlChar = null;
    this.tacxFecWriteChar = null;
    this.trainerStatus = {
      ...this.trainerStatus,
      state: 'idle',
      deviceName: null,
      protocol: 'none',
      powerW: 0,
      cadenceRpm: 0,
      trainerSpeedKmh: 0,
      error: null,
    };
    this.emit();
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
    const surfaceChanged = this.roadFeelEnabled && cmd.surface !== this.lastSentSurface;
    const gradeDelta = Math.abs(gradePct - this.lastSentGradePct);
    const windDelta = Math.abs(cmd.headwindMs - this.lastSentHeadwindMs);
    const elapsed = now - this.lastSimSentMs;

    // Rate-limit to ~3 Hz unless surface just changed (Road Feel should trigger immediately!)
    if (!surfaceChanged && elapsed < 320) {
      this.pendingSimCommand = cmd;
      return;
    }
    if (
      !surfaceChanged &&
      Number.isFinite(this.lastSentGradePct) &&
      gradeDelta < 0.05 &&
      windDelta < 0.5 &&
      elapsed < 1500
    ) {
      return;
    }

    this.pendingSimCommand = cmd;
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
    void this.flushErgQueue();
  }

  /** Serialized ERG mode target wattage command (FTMS OpCode 0x05 + Tacx FE-C Page 49 fallback) */
  public async sendErgTargetPower(watts: number): Promise<void> {
    this.queueErgTargetPower(watts, true);
  }

  private async flushErgQueue(): Promise<void> {
    if (this.trainerWriteInFlight || this.pendingErgTargetW === null) return;
    if (this.trainerStatus.state !== 'connected') return;
    const watts = this.pendingErgTargetW;
    this.pendingErgTargetW = null;
    this.trainerWriteInFlight = true;

    try {
      if (this.ftmsControlChar) {
        await this.writeCharSafe(this.ftmsControlChar, encodeFtmsTargetPower(watts));
      } else if (this.tacxFecWriteChar) {
        await this.writeCharSafe(this.tacxFecWriteChar, encodeFecTargetPower(watts));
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
    if (this.trainerWriteInFlight || !this.pendingSimCommand) return;
    const cmd = this.pendingSimCommand;
    this.pendingSimCommand = null;
    this.trainerWriteInFlight = true;

    try {
      const gradePct = cmd.effectiveGrade * 100;
      if (this.ftmsControlChar) {
        const packet = encodeFtmsIndoorBikeSimulation({
          windSpeedMs: cmd.headwindMs,
          gradePercent: gradePct,
          crr: cmd.crr,
          cw: cmd.cw,
        });
        await this.writeCharSafe(this.ftmsControlChar, packet);
      } else if (this.tacxFecWriteChar) {
        const packet = encodeFecTrackResistance(gradePct, cmd.crr);
        await this.writeCharSafe(this.tacxFecWriteChar, packet);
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
        await this.writeCharSafe(this.tacxFecWriteChar, rfPacket);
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

      this.hrmDevice = device;
      this.hrmStatus.deviceName = device.name ?? 'Garmin HRM-Pro Plus';
      device.addEventListener('gattserverdisconnected', this.onHrmDisconnected);
      await this.establishHrmGatt(device);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('cancel')) {
        this.hrmStatus.state = 'idle';
        this.hrmStatus.error = null;
      } else {
        this.hrmStatus.state = 'error';
        const lower = msg.toLowerCase();
        if (lower.includes('security') || lower.includes('not supported') || lower.includes('gatt')) {
          this.hrmStatus.error =
            `${msg} — Tip for Garmin HRM-Pro Plus: wear strap (moisten pads), enable "Open Connection" in Garmin Connect, or pair once in Windows Bluetooth settings.`;
        } else {
          this.hrmStatus.error = msg;
        }
      }
      this.emit();
    }
  }

  private async establishHrmGatt(device: WebBleDevice): Promise<void> {
    if (!device.gatt) {
      throw new Error('Selected Heart Rate Monitor does not expose a GATT server.');
    }

    this.hrmStatus.state = 'connecting';
    this.emit();

    const server = await device.gatt.connect();
    this.hrmStatus.state = 'negotiating';
    this.emit();

    const hrService = await server.getPrimaryService(BLE_UUIDS.HEART_RATE_SERVICE);
    const hrChar = await hrService.getCharacteristic(BLE_UUIDS.HEART_RATE_MEASUREMENT);
    hrChar.addEventListener('characteristicvaluechanged', this.onHrmData);
    await hrChar.startNotifications();

    // Optional battery level read
    try {
      const batService = await server.getPrimaryService(BLE_UUIDS.BATTERY_SERVICE);
      const batChar = await batService.getCharacteristic(BLE_UUIDS.BATTERY_LEVEL);
      const val = await batChar.readValue();
      if (val.byteLength >= 1) {
        this.hrmStatus.batteryPct = val.getUint8(0);
      }
    } catch {
      this.hrmStatus.batteryPct = null;
    }

    this.hrmStatus.state = 'connected';
    this.hrmStatus.error = null;
    this.emit();
  }

  public disconnectHrm(): void {
    this.hrmManualDisconnect = true;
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
  }

  private readonly onFtmsIndoorBikeData = (event: Event): void => {
    const target = event.target as WebBleCharacteristic | null;
    if (!target?.value) return;
    const parsed = parseIndoorBikeData(target.value);
    if (parsed.powerW !== null) this.trainerStatus.powerW = parsed.powerW;
    if (parsed.cadenceRpm !== null) this.trainerStatus.cadenceRpm = parsed.cadenceRpm;
    if (parsed.speedKmh !== null) this.trainerStatus.trainerSpeedKmh = parsed.speedKmh;
    // If trainer rebroadcasts HR and no dedicated HRM strap is paired, use it!
    if (parsed.heartRateBpm !== null && this.hrmStatus.state !== 'connected') {
      this.hrmStatus.bpm = parsed.heartRateBpm;
      this.hrmStatus.lastPacketMs = Date.now();
    }
    this.trainerStatus.lastPacketMs = Date.now();
    this.evaluateErgSpiralGuard(this.trainerStatus.cadenceRpm);
    this.emit();
  };

  private readonly onTacxFecData = (event: Event): void => {
    const target = event.target as WebBleCharacteristic | null;
    if (!target?.value) return;
    const parsed = parseFecFrame(target.value);
    if (!parsed) return;
    if (parsed.powerW !== undefined) this.trainerStatus.powerW = parsed.powerW;
    if (parsed.cadenceRpm !== undefined) this.trainerStatus.cadenceRpm = parsed.cadenceRpm;
    if (parsed.speedKmh !== undefined) this.trainerStatus.trainerSpeedKmh = parsed.speedKmh;
    this.trainerStatus.lastPacketMs = Date.now();
    this.evaluateErgSpiralGuard(this.trainerStatus.cadenceRpm);
    this.emit();
  };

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
    if (this.trainerManualDisconnect || !this.trainerDevice) return;
    this.trainerStatus.state = 'reconnecting';
    this.emit();
    void this.attemptReconnect(
      this.trainerDevice,
      () => this.trainerManualDisconnect,
      (dev) => this.establishTrainerGatt(dev),
      (err) => {
        this.trainerStatus.state = 'error';
        this.trainerStatus.error = `Tacx connection lost (${err}). Click Connect to re-pair.`;
        this.emit();
      },
    );
  };

  private readonly onHrmDisconnected = (): void => {
    if (this.hrmManualDisconnect || !this.hrmDevice) return;
    this.hrmStatus.state = 'reconnecting';
    this.emit();
    void this.attemptReconnect(
      this.hrmDevice,
      () => this.hrmManualDisconnect,
      (dev) => this.establishHrmGatt(dev),
      (err) => {
        this.hrmStatus.state = 'error';
        this.hrmStatus.error = `HRM connection lost (${err}).`;
        this.emit();
      },
    );
  };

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
    if (typeof char.writeValueWithResponse === 'function') {
      await char.writeValueWithResponse(data);
    } else {
      await char.writeValue(data);
    }
  }

  private emit(): void {
    const snap = this.getStatus();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }
}
