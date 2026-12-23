import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import type { BleDeviceManager } from '@swiss-cycling/ble';
import {
  deduplicateSharedRoadStations,
  FloatingOrigin,
  sampleRouteAtDistance,
} from '@swiss-cycling/geo';
import { CyclingPhysicsEngine } from '@swiss-cycling/physics';
import {
  DEFAULT_RIDER_CONFIG,
  DEFAULT_WEATHER_STATE,
  type BuildingFootprint,
  type RoutePackage,
  type RouteStation,
  type TelemetryFrame,
  type WeatherState,
} from '@swiss-cycling/shared';
import { AudioEngine } from '../audio/AudioEngine.js';
import {
  accumulateRideAverages,
  computeGhostGap,
  createRideAverages,
  getRideAveragesSnapshot,
  interpolateGhostElapsedAtDistance,
  resetRideAverages,
  type GhostGap,
  type RideAveragesSnapshot,
} from '../hud/rideStats.js';
import {
  loadSavedRiderProfile,
  riderProfileToPhysicsConfig,
  type RiderProfile,
} from '../store/riderProfile.js';
import { createAlpineAerialFogNode } from './aerialPerspective.js';
import { ALL_COMPILED_KTX2_URLS, disposeKtx2TextureSupport, initKtx2TextureSupport } from './scannedPbrAssets.js';
import { BuildingSystem } from './BuildingSystem.js';
import { CameraRig, type CameraMode } from './CameraRig.js';
import { ComputeForestSystem } from './ComputeForestSystem.js';
import { ComputeGrassSystem } from './ComputeGrassSystem.js';
import { GroundClutterSystem } from './GroundClutterSystem.js';
import {
  interpolateGhostDistance,
  LivingWorldSystem,
  type GhostRideSample,
} from './LivingWorldSystem.js';
import { NatureSystem } from './NatureSystem.js';
import {
  GRAPHICS_QUALITY_PRESETS,
  PostProcessingPipeline,
  type GraphicsQuality,
} from './PostProcessingPipeline.js';
import { RoadCorridor } from './RoadCorridor.js';
import { RoadNetworkSystem } from './RoadNetworkSystem.js';
import { safeCall } from './safeDispose.js';
import { SkyAtmosphere } from './SkyAtmosphere.js';
import { SwissBuildings3DSystem } from './SwissBuildings3DSystem.js';
import { SwissLandcoverMask } from './SwissLandcoverMask.js';
import { TerrainSystem, type TerrainStatus } from './TerrainSystem.js';
import { WaterSystem } from './WaterSystem.js';

export interface GpuDiagnostics {
  frameTimeMs: number;
  triangles: number;
  geometries: number;
  textures: number;
  computeCalls: number;
  grassInstances: number;
  forestTrees: number;
  computeGrassActive: boolean;
  buildingMeshes: number;
}

export interface PoseStreamFrame {
  lat: number;
  lon: number;
  elevationM: number;
  distanceM: number;
  headingRad: number;
  grade: number;
  speedMs: number;
  powerW: number;
  cadenceRpm: number;
  heartRateBpm: number | null;
  leanAngleRad: number;
  posture: string;
  surface: string;
  structure: string;
}

export interface SimulationSnapshot {
  telemetry: TelemetryFrame;
  fps: number;
  drawCalls: number;
  rendererBackend: 'WebGPU' | 'WebGL2' | 'Init';
  terrain: TerrainStatus;
  buildings: { count: number; source: 'swiss3d' | 'osm' | 'procedural' | 'none' };
  gpu: GpuDiagnostics;
}

/**
 * Main Three.js scene orchestrator connecting:
 * - Deterministic 60 Hz CyclingPhysicsEngine
 * - FloatingOrigin LV95 coordinate precision
 * - Live swisstopo Quantized Mesh + SWISSIMAGE + Triplanar Cliff/Snowline Terrain
 * - Production Swiss PBR Road Corridor (wet puddles, tunnels, bridges, guardrails, signs)
 * - Swiss Chalet & Village Architecture (BuildingSystem)
 * - Feathered Multi-Species Alpine Nature & Wind-Animated Wildflowers (NatureSystem)
 * - Volumetric Cloud Sky + PMREM IBL Reflections (SkyAtmosphere)
 */
export class SceneManager {
  private readonly renderer: WebGPURenderer;
  private readonly scene: THREE.Scene;
  private rendererReady = false;
  private rendererBackend: 'WebGPU' | 'WebGL2' | 'Init' = 'Init';
  private disposed = false;
  private readonly cameraRig: CameraRig;
  private readonly postProcessing: PostProcessingPipeline;
  private readonly sky: SkyAtmosphere;
  private readonly terrain: TerrainSystem;
  private readonly road: RoadCorridor;
  private readonly roadNetwork: RoadNetworkSystem;
  private readonly buildings: BuildingSystem;
  private readonly swissBuildings3d: SwissBuildings3DSystem;
  private readonly landcoverMask: SwissLandcoverMask;
  private readonly water: WaterSystem;
  private readonly livingWorld: LivingWorldSystem;
  private readonly nature: NatureSystem;
  private readonly groundClutter: GroundClutterSystem;
  private readonly computeGrass: ComputeGrassSystem;
  private readonly computeForest: ComputeForestSystem;
  private readonly audio: AudioEngine;
  private readonly physics: CyclingPhysicsEngine;
  private readonly ble: BleDeviceManager;
  private readonly workoutArchGroup = new THREE.Group();
  private readonly workoutArchBeamMat: THREE.MeshStandardMaterial;
  private readonly workoutArchCurtainMat: THREE.MeshBasicMaterial;
  private workoutArchActive = false;
  private workoutArchDistM = -1;
  private readonly archStationScratch: RouteStation = {
    distanceM: 0,
    lat: 46.556,
    lon: 8.567,
    east: 2686000,
    north: 1156000,
    elevationM: 1170,
    grade: 0,
    curvature: 0,
    headingRad: 0,
    roadWidthM: 6,
    surface: 'asphalt',
    structure: 'normal',
  };
  private readonly archPosScratch = { x: 0, y: 0, z: 0 };

  private route: RoutePackage | null = null;
  private routeLoadVersion = 0;
  private origin: FloatingOrigin | null = null;
  private weather: WeatherState = { ...DEFAULT_WEATHER_STATE };

  private targetPowerW = 0;
  private brakeInput = 0;
  private paused = false;
  private autoPaused = true;
  private lastPositivePowerMs = 0;
  private renderSuspended = false;
  private pendingVisualRouteLoad = false;
  private consecutiveFrameErrors = 0;
  private poseListener: ((pose: PoseStreamFrame, nowMs: number, force?: boolean) => void) | null = null;
  private virtualGearLabel = '50×17';
  private ergActive = false;
  private wasInsideTunnel = false;
  private tunnelExitExposureBoost = 1.0;
  private ghostElapsedSec = 0;
  private ghostSamples: GhostRideSample[] = [];
  private showTraffic = true;
  private showOtherRiders = true;
  private showGhost = true;
  private currentGhostDistanceM: number | null = null;
  private currentGhostSpeedMs = 0;
  private readonly rideAverages = createRideAverages();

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
  private readonly camFwdScratch = new THREE.Vector3();
  private readonly sunWorldScratch = new THREE.Vector3();

  private readonly onSnapshot: (snap: SimulationSnapshot) => void;

  constructor(
    container: HTMLElement,
    ble: BleDeviceManager,
    onSnapshot: (snap: SimulationSnapshot) => void,
  ) {
    this.ble = ble;
    this.onSnapshot = onSnapshot;

    const forceWebGL =
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('forceWebGL') === '1';

    this.renderer = new WebGPURenderer({
      antialias: true,
      powerPreference: 'high-performance',
      forceWebGL,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || 1280, container.clientHeight || 720);
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    // Attach global WebGPU/TSL Rayleigh + Mie Alpine Aerial Perspective + Valley Hochnebel fog node
    (this.scene as THREE.Scene & { fogNode?: unknown }).fogNode = createAlpineAerialFogNode();
    this.cameraRig = new CameraRig(
      (container.clientWidth || 1280) / Math.max(1, container.clientHeight || 720),
    );
    this.scene.add(this.cameraRig.camera, this.cameraRig.riderGroup);

    this.sky = new SkyAtmosphere(this.scene, this.renderer);
    const highSpec = GRAPHICS_QUALITY_PRESETS['high'];
    this.sky.setShadowQuality(
      highSpec.shadowMapSize,
      highSpec.shadowFrustumHalf,
      highSpec.valleyShadowMapSize,
      highSpec.valleyShadowFrustumHalf,
    );
    this.postProcessing = new PostProcessingPipeline(
      this.renderer,
      this.scene,
      this.cameraRig.camera,
      'high',
    );
    this.terrain = new TerrainSystem();
    this.road = new RoadCorridor();
    this.roadNetwork = new RoadNetworkSystem();
    this.buildings = new BuildingSystem();
    this.swissBuildings3d = new SwissBuildings3DSystem();
    this.landcoverMask = new SwissLandcoverMask();
    this.water = new WaterSystem();
    this.livingWorld = new LivingWorldSystem();
    this.nature = new NatureSystem();
    this.groundClutter = new GroundClutterSystem();
    this.computeGrass = new ComputeGrassSystem();
    this.computeGrass.group.visible = false;
    this.computeForest = new ComputeForestSystem();
    this.computeForest.group.visible = false;
    this.audio = new AudioEngine();

    // Sleek 3D translucent glowing Workout Section Arch spanning the road ahead of each interval transition
    const pillarMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.35,
      metalness: 0.72,
    });
    this.workoutArchBeamMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x38bdf8,
      emissiveIntensity: 1.9,
      roughness: 0.25,
      metalness: 0.3,
    });
    this.workoutArchCurtainMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const pillarGeom = new THREE.BoxGeometry(0.28, 4.6, 0.28);
    const leftPillar = new THREE.Mesh(pillarGeom, pillarMat);
    leftPillar.position.set(-3.4, 2.3, 0);
    const rightPillar = new THREE.Mesh(pillarGeom, pillarMat);
    rightPillar.position.set(3.4, 2.3, 0);
    const topBeam = new THREE.Mesh(new THREE.BoxGeometry(7.2, 0.44, 0.36), this.workoutArchBeamMat);
    topBeam.position.set(0, 4.55, 0);
    const curtain = new THREE.Mesh(new THREE.PlaneGeometry(6.5, 4.2), this.workoutArchCurtainMat);
    curtain.position.set(0, 2.2, 0);
    this.workoutArchGroup.add(leftPillar, rightPillar, topBeam, curtain);
    this.workoutArchGroup.visible = false;

    this.scene.add(
      this.terrain.group,
      this.roadNetwork.group,
      this.road.group,
      this.buildings.group,
      this.swissBuildings3d.group,
      this.water.group,
      this.livingWorld.group,
      this.nature.group,
      this.groundClutter.group,
      this.computeGrass.group,
      this.computeForest.group,
      this.workoutArchGroup,
    );

    const initialProfile = loadSavedRiderProfile();
    this.physics = new CyclingPhysicsEngine({
      ...DEFAULT_RIDER_CONFIG,
      ...riderProfileToPhysicsConfig(initialProfile),
    });
    this.cameraRig.setRiderProfile(initialProfile);
  }

  public loadRoute(route: RoutePackage): void {
    const version = ++this.routeLoadVersion;
    // Ensure out-and-back / returning passes on the same road attach to ONE shared road centerline
    if (!route.stations.some((s) => s.sharedRoad !== undefined)) {
      deduplicateSharedRoadStations(route.stations);
    }
    this.route = route;
    // Keep rider within 1.2 km of FloatingOrigin so Earth curvature (<0.11m) & LV95/ECEF alignment stay sub-decimeter
    this.origin = new FloatingOrigin(route.originLV95, 1200);
    this.physics.reset(0, 0);
    this.autoPaused = true;
    this.lastPositivePowerMs = 0;
    this.ghostElapsedSec = 0;
    resetRideAverages(this.rideAverages);
    if (this.renderSuspended) {
      // Defer heavy WebGPU road/terrain/foliage/tileset builds while streaming UE5!
      this.pendingVisualRouteLoad = true;
      return;
    }
    this.buildVisualRoute(route, version);
  }

  private buildVisualRoute(route: RoutePackage, version: number): void {
    this.pendingVisualRouteLoad = false;
    safeCall(() => this.terrain.clear());
    this.terrain.setRoute(route);
    safeCall(() => this.road.clear());
    this.road.build(route, this.origin!);
    safeCall(() => this.roadNetwork.clear());
    safeCall(() => this.buildings.clear());
    safeCall(() => this.swissBuildings3d.clear());
    safeCall(() => this.water.clear());
    safeCall(() => this.livingWorld.clear());
    this.livingWorld.buildForRoute(route);
    safeCall(() => this.nature.clear());
    this.nature.buildForRoute(route, this.origin!);
    this.groundClutter.setRoute(route);
    this.computeGrass.setRoute(route);
    this.computeForest.setRoute(route);
    this.cameraRig.resetSmoothing();

    const first = route.stations[0]!;
    this.terrain.update(first.lat, first.lon, this.origin!);

    // Phase R1/R5: Stream real swisstopo 3D Buildings, MVT forest/water/road network & animated alpine water
    if (route.isSwiss) {
      this.swissBuildings3d.initForOrigin(this.origin!, this.cameraRig.camera, this.renderer);
      const activeOrigin = this.origin!;
      void this.landcoverMask.loadForRoute(route).then((tilesLoaded) => {
        if (tilesLoaded > 0 && this.routeLoadVersion === version && this.route && this.origin) {
          this.road.build(this.route, this.origin, this.landcoverMask);
          this.nature.buildForRoute(this.route, activeOrigin, this.landcoverMask, this.terrain);
          this.water.buildFromPolygons(
            this.landcoverMask.getWaterPolygons(),
            this.route,
            activeOrigin,
            this.terrain,
          );
          this.roadNetwork.buildFromPolylines(
            this.landcoverMask.getRoadPolylines(),
            this.route,
            activeOrigin,
            this.terrain,
          );
        }
      });
    }
  }

  public setOsmBuildings(buildings: readonly BuildingFootprint[]): void {
    if (!this.route || !this.origin) return;
    // Swiss routes already stream exact official swissBUILDINGS3D 3D Tiles — skip duplicate boxes!
    if (this.route.isSwiss) return;
    if (buildings.length > 0) {
      this.buildings.buildFromOsmFootprints(buildings, this.origin);
    } else {
      this.buildings.buildProceduralFallback(this.route, this.origin);
    }
  }

  public setWeather(weather: WeatherState): void {
    this.weather = { ...weather };
  }

  public setPowerW(watts: number): void {
    this.targetPowerW = Math.max(0, Math.min(1500, watts));
  }

  public setTrainerDifficulty(difficulty: number): void {
    this.physics.updateConfig({
      trainerDifficulty: Math.max(0, Math.min(1, difficulty)),
    });
  }

  public setConditionsAffectSpeed(enabled: boolean): void {
    this.physics.updateConfig({
      conditionsAffectSpeed: Boolean(enabled),
    });
  }

  public setBrake(brake: number): void {
    this.brakeInput = Math.max(0, Math.min(1, brake));
  }

  public setPaused(paused: boolean): void {
    this.paused = paused;
  }

  /** True when the ride is automatically paused because live power is 0 W. */
  public isAutoPaused(): boolean {
    return this.autoPaused;
  }

  /** Immediately halt the rider at the current route distance (e.g., when pairing a trainer). */
  public stopMotion(): void {
    const dist = this.physics.getDistanceM();
    this.physics.reset(dist, 0);
    if (this.route && this.poseListener) {
      const nowMs = performance.now();
      const st = sampleRouteAtDistance(this.route, dist, this.stationScratch);
      this.poseListener(
        {
          lat: st.lat,
          lon: st.lon,
          elevationM: st.elevationM,
          distanceM: dist,
          headingRad: st.headingRad,
          grade: Number.isFinite(st.grade) ? st.grade : 0,
          speedMs: 0,
          powerW: 0,
          cadenceRpm: 0,
          heartRateBpm: this.ble.getLiveHeartRateBpm(),
          leanAngleRad: 0,
          posture: 'hoods',
          surface: st.surface,
          structure: st.structure,
        },
        nowMs,
        true,
      );
    }
  }

  public setRenderSuspended(suspended: boolean): void {
    this.renderSuspended = suspended;
    this.renderer.domElement.style.visibility = suspended ? 'hidden' : 'visible';
    if (!suspended && this.pendingVisualRouteLoad && this.route && this.origin) {
      this.buildVisualRoute(this.route, this.routeLoadVersion);
    }
  }

  public setPoseListener(listener: ((pose: PoseStreamFrame, nowMs: number, force?: boolean) => void) | null): void {
    this.poseListener = listener;
  }

  public setCameraMode(mode: CameraMode): void {
    this.cameraRig.setMode(mode);
  }

  public setShowCockpit(show: boolean): void {
    this.cameraRig.setShowCockpit(show);
  }

  public setRiderProfile(profile: RiderProfile): void {
    this.physics.updateConfig(riderProfileToPhysicsConfig(profile));
    this.cameraRig.setRiderProfile(profile);
  }

  public setVirtualGearLabel(label: string): void {
    this.virtualGearLabel = label;
  }

  public setErgActive(active: boolean): void {
    this.ergActive = active;
  }

  public setWorldVisibility(showTraffic: boolean, showOtherRiders: boolean, showGhost: boolean): void {
    this.showTraffic = showTraffic;
    this.showOtherRiders = showOtherRiders;
    this.showGhost = showGhost;
    this.livingWorld.setWorldVisibility(showTraffic, showOtherRiders, showGhost);
    if (!showGhost) {
      this.currentGhostDistanceM = null;
      this.currentGhostSpeedMs = 0;
    } else if (this.ghostSamples.length >= 2) {
      this.currentGhostDistanceM = interpolateGhostDistance(this.ghostSamples, this.ghostElapsedSec);
    }
  }

  public setGhostRideSamples(samples: GhostRideSample[]): void {
    this.ghostSamples = samples;
    this.livingWorld.setGhostSamples(samples);
    if (samples.length < 2) {
      this.currentGhostDistanceM = null;
      this.currentGhostSpeedMs = 0;
    } else if (this.showGhost) {
      this.currentGhostDistanceM = interpolateGhostDistance(samples, this.ghostElapsedSec);
    }
  }

  public getGhostState(): { distanceM: number | null; speedMs: number } {
    return {
      distanceM: this.showGhost ? this.currentGhostDistanceM : null,
      speedMs: this.showGhost ? this.currentGhostSpeedMs : 0,
    };
  }

  public getGhostGap(): GhostGap | null {
    if (!this.showGhost || this.currentGhostDistanceM === null || this.ghostSamples.length < 2) {
      return null;
    }
    return computeGhostGap(
      this.ghostSamples,
      this.physics.getDistanceM(),
      this.currentGhostDistanceM,
      this.ghostElapsedSec,
    );
  }

  public resetGhostClock(syncToRider = false): void {
    if (syncToRider && this.ghostSamples.length >= 2) {
      const dist = this.physics.getDistanceM();
      if (dist > 1) {
        const matchedSec = interpolateGhostElapsedAtDistance(this.ghostSamples, dist);
        this.ghostElapsedSec = matchedSec ?? this.ghostSamples[this.ghostSamples.length - 1]!.elapsedSec;
      } else {
        this.ghostElapsedSec = 0;
      }
    } else {
      this.ghostElapsedSec = 0;
    }
    if (this.showGhost && this.ghostSamples.length >= 2) {
      this.currentGhostDistanceM = interpolateGhostDistance(this.ghostSamples, this.ghostElapsedSec);
    }
  }

  public resetRideAverages(): void {
    resetRideAverages(this.rideAverages);
  }

  public getRideAverages(): RideAveragesSnapshot {
    return getRideAveragesSnapshot(this.rideAverages);
  }

  public triggerGearShiftAudio(direction: -1 | 1): void {
    this.audio.triggerGearShift(direction);
  }

  public playWorkoutCountdownPip(secondsLeft: number): void {
    this.audio.playWorkoutCountdownPip(secondsLeft);
  }

  public playWorkoutSectionStart(zone: number, isRecovery: boolean, isComplete = false): void {
    this.audio.playWorkoutSectionStart(zone, isRecovery, isComplete);
  }

  public setWorkoutArchState(active: boolean, archDistanceM: number, zoneColorHex: string): void {
    this.workoutArchActive = active;
    this.workoutArchDistM = archDistanceM;
    if (active) {
      this.workoutArchBeamMat.color.set(zoneColorHex);
      this.workoutArchBeamMat.emissive.set(zoneColorHex);
      this.workoutArchCurtainMat.color.set(zoneColorHex);
    } else {
      this.workoutArchGroup.visible = false;
    }
  }

  public setGraphicsQuality(quality: GraphicsQuality): void {
    const spec = GRAPHICS_QUALITY_PRESETS[quality];
    this.postProcessing.setQuality(quality);
    this.computeGrass.setQuality(quality);
    this.computeForest.setQuality(quality);
    this.sky.setShadowQuality(
      spec.shadowMapSize,
      spec.shadowFrustumHalf,
      spec.valleyShadowMapSize,
      spec.valleyShadowFrustumHalf,
    );
    this.swissBuildings3d.resize(this.cameraRig.camera, this.renderer);
  }

  public setAudioEnabled(enabled: boolean): void {
    this.audio.setEnabled(enabled);
  }

  public jumpToDistance(distanceM: number): void {
    if (!this.route) return;
    const clamped = Math.max(0, Math.min(Math.max(0, this.route.totalDistanceM - 2), distanceM));
    this.physics.reset(clamped, this.paused ? 0 : this.physics.getSpeedMs());
    this.cameraRig.resetSmoothing();
    // Sync PR ghost clock to match the teleported distance along the fastest recorded ride
    if (this.ghostSamples.length >= 2 && clamped > 1) {
      const matchedSec = interpolateGhostElapsedAtDistance(this.ghostSamples, clamped);
      this.ghostElapsedSec = matchedSec ?? this.ghostSamples[this.ghostSamples.length - 1]!.elapsedSec;
    } else {
      this.ghostElapsedSec = 0;
    }
    if (this.showGhost && this.ghostSamples.length >= 2) {
      this.currentGhostDistanceM = interpolateGhostDistance(this.ghostSamples, this.ghostElapsedSec);
    }

    // Immediately push updated pose to UE5 & HUD even while paused so profile-bar clicks teleport instantly! (#9)
    const nowMs = performance.now();
    const st = sampleRouteAtDistance(this.route, clamped, this.stationScratch);
    const tel = this.physics.getTelemetry(nowMs, this.telemetryScratch);
    const liveGrade = Number.isFinite(st.grade) ? st.grade : tel.grade;
    if (this.poseListener) {
      this.poseListener(
        {
          lat: st.lat,
          lon: st.lon,
          elevationM: st.elevationM,
          distanceM: clamped,
          headingRad: st.headingRad,
          grade: liveGrade,
          speedMs: this.paused ? 0 : tel.speedMs,
          powerW: tel.powerW,
          cadenceRpm: this.paused ? 0 : tel.cadenceRpm,
          heartRateBpm: tel.heartRateBpm,
          leanAngleRad: 0,
          posture: tel.posture,
          surface: st.surface,
          structure: st.structure,
        },
        nowMs,
        true,
      );
    }
    this.lastHudEmitMs = nowMs;
    this.onSnapshot({
      telemetry: {
        ...tel,
        distanceM: clamped,
        elevationM: st.elevationM,
        headingRad: st.headingRad,
        grade: liveGrade,
        surface: st.surface,
        structure: st.structure,
      },
      fps: Math.round(this.fpsSmoothed),
      drawCalls: 0,
      rendererBackend: this.rendererBackend,
      terrain: this.terrain.getStatus(),
      buildings: { count: 0, source: 'none' },
      gpu: {
        frameTimeMs: 16.6,
        triangles: 0,
        geometries: 0,
        textures: 0,
        computeCalls: 0,
        computeGrassActive: false,
        grassInstances: 0,
        forestTrees: 0,
        buildingMeshes: 0,
      },
    });
  }

  public resize(width: number, height: number): void {
    this.renderer.setSize(width, height);
    this.cameraRig.resize(width, height);
    this.postProcessing.resize(width, height);
    this.swissBuildings3d.resize(this.cameraRig.camera, this.renderer);
  }

  public start(): void {
    if (this.rafId !== null) return;
    // Start 60 Hz physics / BLE / UE5 pose loop immediately so BLE telemetry & UE5 streaming work
    // even on laptops where local WebGPU initialization is slow or unavailable!
    this.lastTimeMs = performance.now();
    const tick = (nowMs: number) => {
      const dtSec = Math.min(0.1, Math.max(0.001, (nowMs - this.lastTimeMs) / 1000));
      this.lastTimeMs = nowMs;
      this.fpsSmoothed += (1 / dtSec - this.fpsSmoothed) * 0.08;
      try {
        this.frame(dtSec, nowMs);
        this.consecutiveFrameErrors = 0;
      } catch (err) {
        this.consecutiveFrameErrors++;
        console.error('[AlpenRide] Scene frame error:', err);
        if (this.consecutiveFrameErrors >= 5) {
          this.rafId = null;
          return;
        }
      }
      if (!this.disposed) {
        this.rafId = requestAnimationFrame(tick);
      }
    };
    this.rafId = requestAnimationFrame(tick);

    void this.renderer
      .init()
      .then(() => {
        if (this.disposed) {
          try {
            this.renderer.dispose();
          } catch {
            // Safe ignore if context was torn down before init completed
          }
          return;
        }
        this.rendererReady = true;
        this.renderer.info.autoReset = false;
        const backend = this.renderer.backend as
          | { isWebGPUBackend?: boolean; device?: { addEventListener?: (t: string, cb: (ev: { error?: { message?: string } }) => void) => void } }
          | undefined;
        this.rendererBackend = backend?.isWebGPUBackend ? 'WebGPU' : 'WebGL2';
        const useGpuCompute = this.rendererBackend === 'WebGPU';
        this.computeGrass.group.visible = useGpuCompute;
        this.computeForest.group.visible = useGpuCompute;
        if (useGpuCompute) {
          void this.computeForest.bakeImpostors(this.renderer);
        }
        initKtx2TextureSupport(this.renderer, ALL_COMPILED_KTX2_URLS);
        void this.terrain.upgradePbrTexturesToKtx2();
        void this.road.upgradePbrTexturesToKtx2();
        void this.swissBuildings3d.upgradePbrTexturesToKtx2();
        this.groundClutter.group.visible = !useGpuCompute;
        this.nature.setHillsideGrovesVisible(!useGpuCompute);
        backend?.device?.addEventListener?.('uncapturederror', (ev) => {
          console.error('[AlpenRide WebGPU uncapturederror]', ev?.error?.message ?? ev);
        });
      })
      .catch((err) => {
        console.error('[AlpenRide] WebGPURenderer init failed (physics/BLE/UE5 stream continues):', err);
      });
  }

  private frame(dtSec: number, nowMs: number): void {
    if (!this.rendererReady && !this.renderSuspended) return;
    if (this.rendererReady) this.renderer.info.reset();
    let emitSnapshot = false;
    let lastTel: TelemetryFrame | null = null;
    if (this.route && this.origin) {
      const elapsedSec = nowMs * 0.001;
      const trainerLive = this.ble.isTrainerConnected();
      const trainerConnecting = this.ble.isTrainerConnecting();
      const activePowerW = trainerLive
        ? this.ble.getLivePowerW()
        : trainerConnecting
          ? 0
          : this.targetPowerW;
      const activeCadenceRpm = trainerLive
        ? this.ble.getLiveCadenceRpm()
        : trainerConnecting
          ? 0
          : activePowerW > 5
            ? Math.round(62 + Math.min(40, activePowerW * 0.11))
            : 0;
      const activeHeartRateBpm = this.ble.getLiveHeartRateBpm();
      if (activePowerW > 0) {
        this.lastPositivePowerMs = nowMs;
      }
      const curSpeedMs = this.physics.getSpeedMs();
      const curGrade = this.physics.getTrainerSimulationTarget().rawGrade;
      // Allow downhill coasting (aero tuck + freehub audio) and ride through brief 0 W packet dropouts
      // while still starting stationary at 0 W and pausing once stopped.
      const coastingDownhill = !this.autoPaused && curSpeedMs > 0.8 && curGrade < -0.005;
      const inPowerDropoutGrace =
        !this.autoPaused && curSpeedMs > 0.8 && nowMs - this.lastPositivePowerMs < 2000;
      const nextAutoPaused = activePowerW <= 0 && !coastingDownhill && !inPowerDropoutGrace;
      if (nextAutoPaused !== this.autoPaused) {
        this.autoPaused = nextAutoPaused;
        this.lastHudEmitMs = 0; // Push HUD state immediately on auto-start / auto-pause
      }
      const stationary = this.paused || this.autoPaused;

      if (!stationary) {
        this.physics.advance(
          dtSec,
          {
            powerW: activePowerW,
            cadenceRpm: activeCadenceRpm,
            heartRateBpm: activeHeartRateBpm,
            brake: this.brakeInput,
          },
          this.route,
          this.weather,
        );
        accumulateRideAverages(
          this.rideAverages,
          dtSec,
          activePowerW,
          this.physics.getSpeedMs(),
          activeHeartRateBpm,
          activeCadenceRpm,
        );
      }

      // Send live gradient, headwind, Crr, Cw, and Tacx NEO Road Feel surface to paired trainer (~3 Hz debounced)
      if (trainerLive && !this.paused) {
        const simTarget = this.physics.getTrainerSimulationTarget();
        this.ble.sendSimulationTarget({
          effectiveGrade: simTarget.effectiveGrade,
          headwindMs: simTarget.headwindMs,
          crr: simTarget.crr,
          cw: simTarget.cw,
          surface: simTarget.surface,
          speedMs: stationary ? 0 : this.physics.getSpeedMs(),
        });
      }

      const dist = this.physics.getDistanceM();
      // Advance PR Phantom Ghost clock only while actively riding (> 0 W and unpaused), in BOTH WebGPU & UE5 modes!
      if (!stationary) {
        this.ghostElapsedSec += dtSec;
      }
      if (this.showGhost && this.ghostSamples.length >= 2) {
        const gDist = interpolateGhostDistance(this.ghostSamples, this.ghostElapsedSec);
        const gNext = interpolateGhostDistance(this.ghostSamples, this.ghostElapsedSec + 1.0);
        this.currentGhostDistanceM = gDist;
        this.currentGhostSpeedMs =
          !stationary && gDist !== null && gNext !== null ? Math.max(0, Math.min(35, gNext - gDist)) : 0;
      } else {
        this.currentGhostDistanceM = null;
        this.currentGhostSpeedMs = 0;
      }
      const st = sampleRouteAtDistance(this.route, dist, this.stationScratch);

      if (this.renderSuspended) {
        // UE5 RTX 5090 Stream mode: run 60 Hz physics + BLE + audio + 60 Hz UE5 pose stream with 0% local GPU rendering!
        const tel = this.physics.getTelemetry(nowMs, this.telemetryScratch);
        const liveGrade = stationary && Number.isFinite(st.grade) ? st.grade : tel.grade;
        const outSpeedMs = stationary ? 0 : tel.speedMs;
        const outPowerW = stationary ? 0 : tel.powerW;
        const outCadenceRpm = stationary ? 0 : tel.cadenceRpm;
        const outLeanRad = stationary ? 0 : tel.leanAngleRad;
        const outHrBpm = stationary ? activeHeartRateBpm : tel.heartRateBpm;
        if (this.poseListener) {
          this.poseListener(
            {
              lat: st.lat,
              lon: st.lon,
              elevationM: st.elevationM,
              distanceM: tel.distanceM,
              headingRad: st.headingRad,
              grade: liveGrade,
              speedMs: outSpeedMs,
              powerW: outPowerW,
              cadenceRpm: outCadenceRpm,
              heartRateBpm: outHrBpm,
              leanAngleRad: outLeanRad,
              posture: tel.posture,
              surface: st.surface,
              structure: st.structure,
            },
            nowMs,
          );
        }
        const isCovered = st.structure === 'tunnel' || st.structure === 'gallery';
        const rainOutside =
          isCovered || st.elevationM >= this.weather.freezingLevelM ? 0 : this.weather.precipitationMmH;
        const sunAngle = ((this.weather.timeOfDayHours - 6) / 14) * Math.PI;
        const sunElevDeg =
          this.weather.timeOfDayHours < 5.75 || this.weather.timeOfDayHours > 20.25
            ? -14
            : Math.sin(sunAngle) * 58;
        const ue5Daylight = Math.max(0, Math.min(1, (sunElevDeg + 6) / 18));
        this.audio.update({
          speedMs: outSpeedMs,
          headwindMs: tel.headwindMs,
          cadenceRpm: outCadenceRpm,
          elevationM: st.elevationM,
          nearestWaterDistM: Infinity,
          daylight: ue5Daylight,
          surface: st.surface,
          structure: st.structure,
          wetness: isCovered ? 0 : this.weather.wetness,
          rainMmH: rainOutside,
          snowDepthM: isCovered ? 0 : this.weather.snowDepthM,
          snowfallCmH: isCovered ? 0 : this.weather.snowfallCmH,
          windSpeedMs: this.weather.windSpeedMs,
          roadClearState: isCovered ? 'dry' : this.weather.roadClearState,
          lightningRate: this.weather.preset === 'thunderstorm' ? 0.85 : (this.weather.lightningRate ?? 0),
          temperatureC: this.weather.temperatureC,
          seasonPhase: this.weather.seasonPhase,
          isUrban: st.roadClass === 'residential' || st.roadClass === 'living_street' || st.roadClass === 'tertiary',
        });
        if (nowMs - this.lastHudEmitMs > 80) {
          this.lastHudEmitMs = nowMs;
          this.onSnapshot({
            telemetry: stationary
              ? {
                  ...tel,
                  speedMs: 0,
                  powerW: 0,
                  cadenceRpm: 0,
                  heartRateBpm: outHrBpm,
                  elevationM: st.elevationM,
                  headingRad: st.headingRad,
                  grade: liveGrade,
                  surface: st.surface,
                  structure: st.structure,
                }
              : { ...tel },
            fps: Math.round(this.fpsSmoothed),
            drawCalls: 0,
            rendererBackend: this.rendererBackend,
            terrain: this.terrain.getStatus(),
            buildings: { count: 0, source: 'none' },
            gpu: {
              frameTimeMs: 16.6,
              triangles: 0,
              geometries: 0,
              textures: 0,
              computeCalls: 0,
              grassInstances: 0,
              forestTrees: 0,
              computeGrassActive: false,
              buildingMeshes: 0,
            },
          });
        }
        return;
      }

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
        this.roadNetwork.shiftOrigin(shift);
        this.buildings.shiftOrigin(shift);
        this.swissBuildings3d.syncOrigin(this.origin);
        this.water.shiftOrigin(shift);
        this.nature.shiftOrigin(shift);
        this.groundClutter.shiftOrigin();
        this.computeGrass.shiftOrigin();
        this.computeForest.shiftOrigin();
        this.cameraRig.resetSmoothing();
      }

      this.origin.lv95ToLocal(
        { east: st.east, north: st.north, elevation: st.elevationM + 0.06 },
        this.localPosScratch,
      );
      this.origin.lv95ToLocal(
        { east: ahead.east, north: ahead.north, elevation: ahead.elevationM + 0.06 },
        this.localAheadScratch,
      );

      this.riderVec.set(this.localPosScratch.x, this.localPosScratch.y, this.localPosScratch.z);
      this.forwardVec.set(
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

      // Update swisstopo terrain, sweeping volumetric cloud shadows, snowline & wetness
      this.terrain.update(st.lat, st.lon, this.origin);
      this.nature.snapToTerrain(this.terrain, false, this.riderVec.x, this.riderVec.z);
      this.roadNetwork.snapToTerrain(this.terrain);
      this.water.snapToTerrain(this.terrain);
      const riderStIdx = Math.max(
        0,
        Math.min(this.route.stations.length - 1, Math.floor(dist / Math.max(1, this.route.stationSpacingM))),
      );
      if (this.rendererBackend === 'WebGPU') {
        this.computeGrass.updateFieldAroundRider(
          st.east,
          st.north,
          riderStIdx,
          this.origin,
          this.terrain,
          this.landcoverMask,
        );
        this.computeForest.updateFieldAroundRider(
          st.east,
          st.north,
          this.origin,
          this.terrain,
          this.landcoverMask,
        );
      } else {
        this.groundClutter.updateAroundRider(
          st.east,
          st.north,
          riderStIdx,
          this.origin,
          this.terrain,
          this.landcoverMask,
        );
      }
      const cu = this.sky.cloudShadowUniforms;
      const springBlend =
        this.weather.preset === 'spring_blossom' || this.weather.seasonPhase === 'spring' ? 1.0 : 0.0;
      const autumnBlend =
        this.weather.preset === 'golden_autumn' || this.weather.seasonPhase === 'autumn' ? 1.0 : 0.0;
      this.terrain.updateAtmosphere(
        this.origin.getOrigin().elevation,
        this.weather.freezingLevelM,
        this.weather.wetness,
        cu.uCloudTime.value,
        cu.uCloudCover.value,
        cu.uCloudSunDir.value,
        cu.uCloudDaylight.value,
        this.weather.snowDepthM ?? 0,
        springBlend,
        autumnBlend,
      );
      this.computeGrass.setSnowline(this.origin.getOrigin().elevation, this.weather.freezingLevelM);

      const tel = this.physics.getTelemetry(nowMs, this.telemetryScratch);
      const liveGrade = stationary && Number.isFinite(st.grade) ? st.grade : tel.grade;
      const outSpeedMs = stationary ? 0 : tel.speedMs;
      const outPowerW = stationary ? 0 : tel.powerW;
      const outCadenceRpm = stationary ? 0 : tel.cadenceRpm;
      const outLeanRad = stationary ? 0 : tel.leanAngleRad;
      const outHrBpm = stationary ? activeHeartRateBpm : tel.heartRateBpm;

      this.cameraRig.update(
        dtSec,
        this.riderVec,
        this.forwardVec,
        this.rightVec,
        outSpeedMs,
        outCadenceRpm,
        outLeanRad,
        outPowerW,
        liveGrade,
        tel.posture,
      );

      this.cameraRig.updateCockpitTelemetry(
        {
          powerW: outPowerW,
          speedKmh: outSpeedMs * 3.6,
          gradePct: liveGrade * 100,
          distKm: tel.distanceM / 1000,
          hrBpm: outHrBpm,
          gearLabel: this.virtualGearLabel,
          surface: st.surface,
          ergActive: this.ergActive,
        },
        nowMs,
      );

      this.sky.update(
        dtSec,
        elapsedSec,
        this.riderVec,
        this.forwardVec,
        st.elevationM,
        st.structure,
        this.weather,
        this.origin.getOrigin().elevation,
        this.rightVec,
      );

      const isCovered = st.structure === 'tunnel' || st.structure === 'gallery';
      const rainOutside =
        isCovered || st.elevationM >= this.weather.freezingLevelM
          ? 0
          : this.weather.precipitationMmH;

      // Update screen-space raindrop lens droplets, depth-masked god rays & tunnel exit eye adaptation
      const daylight = cu.uCloudDaylight.value;
      if (this.wasInsideTunnel && !isCovered && daylight > 0.22) {
        this.tunnelExitExposureBoost = 1.48;
      }
      this.wasInsideTunnel = isCovered;
      if (this.tunnelExitExposureBoost > 1.001) {
        this.tunnelExitExposureBoost += (1.0 - this.tunnelExitExposureBoost) * Math.min(1, dtSec * 2.2);
      } else {
        this.tunnelExitExposureBoost = 1.0;
      }

      const rainLensIntensity = rainOutside > 0.15 ? Math.min(1, rainOutside / 12) : 0;
      const sunDir = cu.uCloudSunDir.value;
      this.cameraRig.camera.updateMatrixWorld();
      this.cameraRig.camera.getWorldDirection(this.camFwdScratch);
      const sunFacing = this.camFwdScratch.dot(sunDir);
      let sunScreenX = 0.5;
      let sunScreenY = 0.25;
      let sunShaftStrength = 0;
      const facingT = Math.max(0, Math.min(1, (sunFacing - 0.12) / 0.36));
      const facingSmooth = facingT * facingT * (3 - 2 * facingT);
      const elevFadeIn = Math.max(0, Math.min(1, (sunDir.y - 0.01) / 0.07));
      const elevFadeOut = 1 - Math.max(0, Math.min(1, (sunDir.y - 0.42) / 0.24));
      const elevGate = elevFadeIn * elevFadeOut;
      if (!isCovered && facingSmooth > 0.001 && elevGate > 0.001) {
        this.sunWorldScratch
          .copy(this.cameraRig.camera.position)
          .addScaledVector(sunDir, 2500)
          .project(this.cameraRig.camera);
        sunScreenX = this.sunWorldScratch.x * 0.5 + 0.5;
        // WebGPU/TSL screenUV has y=0 at top, whereas NDC y=+1 is top
        sunScreenY = 0.5 - this.sunWorldScratch.y * 0.5;
        const lowSunFactor = Math.max(0, 1 - Math.abs(sunDir.y - 0.14) / 0.36);
        const clearFactor = Math.max(0.12, 1 - cu.uCloudCover.value * 0.82);
        sunShaftStrength = 0.28 * lowSunFactor * clearFactor * facingSmooth * elevGate;
      }
      this.postProcessing.updateAtmosphereFx(
        elapsedSec,
        rainLensIntensity,
        sunScreenX,
        sunScreenY,
        sunShaftStrength,
        this.tunnelExitExposureBoost,
      );

      this.road.updateWeatherAndLighting(
        elapsedSec,
        isCovered ? this.weather.wetness * 0.25 : this.weather.wetness,
        rainOutside,
        this.riderVec,
        isCovered,
        daylight,
        this.weather.windSpeedMs,
      );
      this.roadNetwork.updateWeather(elapsedSec, this.weather.wetness, rainOutside);
      this.buildings.updateLighting(this.weather.timeOfDayHours, this.weather.fogDensity);
      this.swissBuildings3d.update(
        this.cameraRig.camera,
        this.weather.timeOfDayHours,
        this.weather.fogDensity,
        this.weather.wetness,
      );
      this.water.update(elapsedSec, this.weather.windSpeedMs, this.weather.windFromDeg);
      this.livingWorld.setWorldVisibility(this.showTraffic, this.showOtherRiders, this.showGhost);
      this.livingWorld.update(
        dtSec,
        elapsedSec,
        dist,
        this.riderVec,
        this.origin,
        daylight,
        this.ghostElapsedSec,
        stationary,
      );
      if (this.workoutArchActive && this.workoutArchDistM >= 0 && this.route) {
        const clampedArchD = Math.min(this.route.totalDistanceM - 1, Math.max(0, this.workoutArchDistM));
        const archSt = sampleRouteAtDistance(this.route, clampedArchD, this.archStationScratch);
        this.origin.lv95ToLocal(
          { east: archSt.east, north: archSt.north, elevation: archSt.elevationM + 0.04 },
          this.archPosScratch,
        );
        this.workoutArchGroup.position.set(this.archPosScratch.x, this.archPosScratch.y, this.archPosScratch.z);
        this.workoutArchGroup.rotation.set(0, -archSt.headingRad, 0);
        const roadScale = Math.max(0.75, Math.min(1.5, (archSt.roadWidthM + 1.4) / 7.2));
        this.workoutArchGroup.scale.set(roadScale, 1, 1);
        this.workoutArchGroup.visible = true;
      } else {
        this.workoutArchGroup.visible = false;
      }
      this.nature.updateWind(elapsedSec, this.weather.windSpeedMs, this.weather.windFromDeg);
      if (this.rendererBackend === 'WebGPU') {
        this.computeGrass.computeFrame(
          this.renderer,
          this.riderVec,
          this.cameraRig.camera,
          elapsedSec,
          this.weather.windSpeedMs,
          this.weather.windFromDeg,
        );
        this.computeForest.computeFrame(
          this.renderer,
          this.riderVec,
          this.cameraRig.camera,
          elapsedSec,
          this.weather.windSpeedMs,
          this.weather.windFromDeg,
        );
      } else {
        this.groundClutter.updateWind(elapsedSec, this.weather.windSpeedMs, this.weather.windFromDeg);
      }
      this.audio.update({
        speedMs: outSpeedMs,
        headwindMs: tel.headwindMs,
        cadenceRpm: outCadenceRpm,
        elevationM: st.elevationM,
        nearestWaterDistM: this.water.getNearestWaterDistanceM(this.riderVec.x, this.riderVec.z),
        daylight,
        surface: st.surface,
        structure: st.structure,
        wetness: isCovered ? 0 : this.weather.wetness,
        rainMmH: rainOutside,
        snowDepthM: isCovered ? 0 : this.weather.snowDepthM,
        snowfallCmH: isCovered ? 0 : this.weather.snowfallCmH,
        windSpeedMs: this.weather.windSpeedMs,
        roadClearState: isCovered ? 'dry' : this.weather.roadClearState,
        lightningRate: this.weather.preset === 'thunderstorm' ? 0.85 : (this.weather.lightningRate ?? 0),
        temperatureC: this.weather.temperatureC,
        seasonPhase: this.weather.seasonPhase,
        isUrban: st.roadClass === 'residential' || st.roadClass === 'living_street' || st.roadClass === 'tertiary',
      });

      if (nowMs - this.lastHudEmitMs > 80) {
        this.lastHudEmitMs = nowMs;
        emitSnapshot = true;
        lastTel = stationary
          ? {
              ...tel,
              speedMs: 0,
              powerW: 0,
              cadenceRpm: 0,
              heartRateBpm: outHrBpm,
              elevationM: st.elevationM,
              headingRad: st.headingRad,
              grade: liveGrade,
              surface: st.surface,
              structure: st.structure,
            }
          : { ...tel };
      }
    }

    this.postProcessing.render();

    if (emitSnapshot && lastTel && this.route) {
      const b3d = this.swissBuildings3d.getStatus();
      const buildingStats: SimulationSnapshot['buildings'] = this.route.isSwiss
        ? { count: b3d.loadedTiles, source: 'swiss3d' }
        : this.buildings.getStats();
      const useGpuCompute = this.rendererBackend === 'WebGPU';
      const clutterCounts = useGpuCompute
        ? this.computeGrass.getInstanceCounts()
        : this.groundClutter.getInstanceCounts();
      const info = this.renderer.info as {
        render: { drawCalls?: number; calls?: number; triangles?: number };
        compute?: { frameCalls?: number };
        memory?: { geometries?: number; textures?: number };
      };
      this.onSnapshot({
        telemetry: lastTel,
        fps: Math.round(this.fpsSmoothed),
        drawCalls: info.render.drawCalls ?? info.render.calls ?? 0,
        rendererBackend: this.rendererBackend,
        terrain: this.terrain.getStatus(),
        buildings: buildingStats,
        gpu: {
          frameTimeMs: this.fpsSmoothed > 0.1 ? 1000 / this.fpsSmoothed : 16.6,
          triangles: info.render.triangles ?? 0,
          geometries: info.memory?.geometries ?? 0,
          textures: info.memory?.textures ?? 0,
          computeCalls: info.compute?.frameCalls ?? 0,
          grassInstances: clutterCounts.grass + clutterCounts.ferns,
          forestTrees: useGpuCompute ? this.computeForest.getTreeCount() : 0,
          computeGrassActive: useGpuCompute,
          buildingMeshes: b3d.visibleMeshes,
        },
      });
    }
  }

  public dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.postProcessing.dispose();
    this.cameraRig.dispose();
    this.terrain.dispose();
    this.road.dispose();
    this.roadNetwork.dispose();
    this.buildings.dispose();
    this.swissBuildings3d.dispose();
    this.landcoverMask.clear();
    this.water.dispose();
    this.livingWorld.dispose();
    this.nature.dispose();
    this.groundClutter.dispose();
    this.computeGrass.dispose();
    this.computeForest.dispose();
    this.audio.dispose();
    this.sky.dispose();
    disposeKtx2TextureSupport();
    if (this.rendererReady) {
      try {
        this.renderer.dispose();
      } catch {
        // Ignore teardown race on uninitialized WebGPU device
      }
    }
    this.renderer.domElement.remove();
  }
}
