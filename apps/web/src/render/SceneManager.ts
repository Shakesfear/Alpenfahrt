import * as THREE from 'three';
import { FloatingOrigin, sampleRouteAtDistance } from '@swiss-cycling/geo';
import { CyclingPhysicsEngine } from '@swiss-cycling/physics';
import {
  DEFAULT_RIDER_CONFIG,
  DEFAULT_WEATHER_STATE,
  type RoutePackage,
  type RouteStation,
  type TelemetryFrame,
  type WeatherState,
} from '@swiss-cycling/shared';
import { CameraRig, type CameraMode } from './CameraRig.js';
import { RoadCorridor } from './RoadCorridor.js';
import { SkyAtmosphere } from './SkyAtmosphere.js';
import { TerrainSystem, type TerrainStatus } from './TerrainSystem.js';

export interface SimulationSnapshot {
  telemetry: TelemetryFrame;
  fps: number;
  drawCalls: number;
  terrain: TerrainStatus;
}

/**
 * Main Three.js WebGL2/WebGPU-ready scene orchestrator connecting:
 * - Deterministic 60 Hz CyclingPhysicsEngine
 * - FloatingOrigin LV95 coordinate precision
 * - Live swisstopo Quantized Mesh + SWISSIMAGE terrain streaming
 * - Procedural Swiss Road Corridor & Alpine Sky/Weather FX
 */
export class SceneManager {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly cameraRig: CameraRig;
  private readonly sky: SkyAtmosphere;
  private readonly terrain: TerrainSystem;
  private readonly road: RoadCorridor;
  private readonly physics: CyclingPhysicsEngine;

  private route: RoutePackage | null = null;
  private origin: FloatingOrigin | null = null;
  private weather: WeatherState = { ...DEFAULT_WEATHER_STATE };

  private targetPowerW = 240;
  private brakeInput = 0;
  private paused = false;

  private rafId: number | null = null;
  private lastTimeMs = 0;
  private lastHudEmitMs = 0;
  private fpsSmoothed = 60;

  // Zero-alloc per-frame scratch objects
  private readonly stationScratch = {} as RouteStation;
  private readonly aheadScratch = {} as RouteStation;
  private readonly telemetryScratch = {} as TelemetryFrame;
  private readonly localPosScratch = { x: 0, y: 0, z: 0 };
  private readonly localAheadScratch = { x: 0, y: 0, z: 0 };
  private readonly riderVec = new THREE.Vector3();
  private readonly forwardVec = new THREE.Vector3(0, 0, -1);
  private readonly rightVec = new THREE.Vector3(1, 0, 0);
  private readonly upVec = new THREE.Vector3(0, 1, 0);

  private readonly onSnapshot: (snap: SimulationSnapshot) => void;

  constructor(
    container: HTMLElement,
    onSnapshot: (snap: SimulationSnapshot) => void,
  ) {
    this.onSnapshot = onSnapshot;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || 1280, container.clientHeight || 720);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.cameraRig = new CameraRig(
      (container.clientWidth || 1280) / Math.max(1, container.clientHeight || 720),
    );
    this.scene.add(this.cameraRig.riderGroup);

    this.sky = new SkyAtmosphere(this.scene);
    this.terrain = new TerrainSystem();
    this.road = new RoadCorridor();
    this.scene.add(this.terrain.group, this.road.group);

    this.physics = new CyclingPhysicsEngine(DEFAULT_RIDER_CONFIG);
  }

  public loadRoute(route: RoutePackage): void {
    this.route = route;
    this.origin = new FloatingOrigin(route.originLV95, 4000);
    this.physics.reset(0, 2.5); // Start rolling smoothly
    this.terrain.clear();
    this.road.build(route, this.origin);
    this.cameraRig.resetSmoothing();

    const first = route.stations[0]!;
    this.terrain.update(first.lat, first.lon, this.origin);
  }

  public setWeather(weather: WeatherState): void {
    this.weather = { ...weather };
  }

  public setPowerW(watts: number): void {
    this.targetPowerW = Math.max(0, Math.min(1500, watts));
  }

  public setBrake(brake: number): void {
    this.brakeInput = Math.max(0, Math.min(1, brake));
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraRig.setMode(mode);
  }

  public jumpToDistance(distanceM: number): void {
    if (!this.route) return;
    const clamped = Math.max(0, Math.min(this.route.totalDistanceM - 10, distanceM));
    this.physics.reset(clamped, Math.max(3, this.physics.getSpeedMs()));
    this.cameraRig.resetSmoothing();
  }

  public resize(width: number, height: number): void {
    this.renderer.setSize(width, height);
    this.cameraRig.resize(width, height);
  }

  public start(): void {
    if (this.rafId !== null) return;
    this.lastTimeMs = performance.now();
    const tick = (nowMs: number) => {
      this.rafId = requestAnimationFrame(tick);
      const dtSec = Math.min(0.1, Math.max(0.001, (nowMs - this.lastTimeMs) / 1000));
      this.lastTimeMs = nowMs;
      this.fpsSmoothed += (1 / dtSec - this.fpsSmoothed) * 0.08;

      this.frame(dtSec, nowMs);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private frame(dtSec: number, nowMs: number): void {
    if (this.route && this.origin) {
      // Simulate realistic virtual cadence from power & grade
      const estimatedCadence =
        this.targetPowerW > 5 ? Math.round(62 + Math.min(40, this.targetPowerW * 0.11)) : 0;

      if (!this.paused) {
        this.physics.advance(
          dtSec,
          {
            powerW: this.targetPowerW,
            cadenceRpm: estimatedCadence,
            brake: this.brakeInput,
          },
          this.route,
          this.weather,
        );
      }

      const dist = this.physics.getDistanceM();
      const st = sampleRouteAtDistance(this.route, dist, this.stationScratch);
      const ahead = sampleRouteAtDistance(
        this.route,
        Math.min(this.route.totalDistanceM, dist + 14),
        this.aheadScratch,
      );

      // Re-center floating origin seamlessly if rider moved >4km from active origin
      const shift = this.origin.maybeRecenter({
        east: st.east,
        north: st.north,
        elevation: st.elevationM,
      });
      if (shift) {
        this.terrain.shiftOrigin(shift);
        this.road.shiftOrigin(shift);
        this.cameraRig.resetSmoothing();
      }

      this.origin.lv95ToLocal(
        { east: st.east, north: st.north, elevation: st.elevationM + 0.15 },
        this.localPosScratch,
      );
      this.origin.lv95ToLocal(
        { east: ahead.east, north: ahead.north, elevation: ahead.elevationM + 0.15 },
        this.localAheadScratch,
      );

      this.riderVec.set(this.localPosScratch.x, this.localPosScratch.y, this.localPosScratch.z);
      this.forwardVec
        .set(
          this.localAheadScratch.x - this.localPosScratch.x,
          this.localAheadScratch.y - this.localPosScratch.y,
          this.localAheadScratch.z - this.localPosScratch.z,
        );
      if (this.forwardVec.lengthSq() < 1e-6) {
        this.forwardVec.set(Math.sin(st.headingRad), 0, -Math.cos(st.headingRad));
      } else {
        this.forwardVec.normalize();
      }
      this.rightVec.crossVectors(this.forwardVec, this.upVec).normalize();

      // Stream swisstopo terrain tiles around current WGS84 position
      this.terrain.update(st.lat, st.lon, this.origin);

      const tel = this.physics.getTelemetry(nowMs, this.telemetryScratch);

      this.cameraRig.update(
        dtSec,
        this.riderVec,
        this.forwardVec,
        this.rightVec,
        tel.speedMs,
        tel.cadenceRpm,
        tel.leanAngleRad,
      );

      this.sky.update(
        dtSec,
        this.riderVec,
        this.forwardVec,
        st.elevationM,
        st.structure,
        this.weather,
      );

      const isCovered = st.structure === 'tunnel' || st.structure === 'gallery';
      const rainOutside =
        isCovered || st.elevationM >= this.weather.freezingLevelM
          ? 0
          : this.weather.precipitationMmH;
      this.road.updateWeatherAndLighting(
        nowMs * 0.001,
        isCovered ? this.weather.wetness * 0.25 : this.weather.wetness,
        rainOutside,
        this.riderVec,
        isCovered,
      );

      // Emit throttled (~12 Hz) HUD snapshot so React UI stays silky smooth
      if (nowMs - this.lastHudEmitMs > 80) {
        this.lastHudEmitMs = nowMs;
        this.onSnapshot({
          telemetry: { ...tel },
          fps: Math.round(this.fpsSmoothed),
          drawCalls: this.renderer.info.render.calls,
          terrain: this.terrain.getStatus(),
        });
      }
    }

    this.renderer.render(this.scene, this.cameraRig.camera);
  }

  public dispose(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.terrain.dispose();
    this.road.dispose();
    this.sky.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
