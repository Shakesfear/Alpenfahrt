import { create } from 'zustand';
import {
  DEFAULT_WEATHER_STATE,
  type RoutePackage,
  type TelemetryFrame,
  type WeatherPreset,
  type WeatherState,
} from '@swiss-cycling/shared';
import type { CameraMode } from '../render/CameraRig.js';
import type { GraphicsQuality } from '../render/PostProcessingPipeline.js';
import type { GpuDiagnostics } from '../render/SceneManager.js';
import type { TerrainStatus } from '../render/TerrainSystem.js';

export interface RouteSummaryItem {
  id: string;
  name: string;
  region: string | null;
  isBundled: boolean;
  totalDistanceM: number;
  totalAscentM: number;
  maxElevationM: number;
}

interface RideStoreState {
  routes: RouteSummaryItem[];
  activeRoute: RoutePackage | null;
  weatherPresets: Record<string, WeatherState>;
  weather: WeatherState;
  powerW: number;
  trainerDifficulty: number;
  cameraMode: CameraMode;
  graphicsQuality: GraphicsQuality;
  paused: boolean;
  loadingRoute: boolean;
  importError: string | null;
  telemetry: TelemetryFrame | null;
  fps: number;
  drawCalls: number;
  rendererBackend: 'WebGPU' | 'WebGL2' | 'Init';
  terrain: TerrainStatus;
  buildings: { count: number; source: 'swiss3d' | 'osm' | 'procedural' | 'none' };
  gpu: GpuDiagnostics;

  setRoutes: (routes: RouteSummaryItem[]) => void;
  setActiveRoute: (route: RoutePackage) => void;
  setWeatherPresets: (presets: Record<string, WeatherState>) => void;
  setWeather: (weather: WeatherState) => void;
  selectWeatherPreset: (preset: Exclude<WeatherPreset, 'live'>) => void;
  setPowerW: (watts: number) => void;
  setTrainerDifficulty: (difficulty: number) => void;
  setCameraMode: (mode: CameraMode) => void;
  setGraphicsQuality: (quality: GraphicsQuality) => void;
  setPaused: (paused: boolean) => void;
  setLoadingRoute: (loading: boolean) => void;
  setImportError: (err: string | null) => void;
  updateSimulationSnapshot: (
    telemetry: TelemetryFrame,
    fps: number,
    drawCalls: number,
    terrain: TerrainStatus,
    buildings: { count: number; source: 'swiss3d' | 'osm' | 'procedural' | 'none' },
    rendererBackend: 'WebGPU' | 'WebGL2' | 'Init',
    gpu: GpuDiagnostics,
  ) => void;
}

export const useRideStore = create<RideStoreState>((set, get) => ({
  routes: [],
  activeRoute: null,
  weatherPresets: {},
  weather: { ...DEFAULT_WEATHER_STATE },
  powerW: 240,
  trainerDifficulty: 1.0,
  cameraMode: 'cockpit',
  graphicsQuality: 'high',
  paused: false,
  loadingRoute: false,
  importError: null,
  telemetry: null,
  fps: 60,
  drawCalls: 0,
  rendererBackend: 'Init',
  terrain: { nearLoaded: 0, farLoaded: 0, pending: 0, error: null },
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

  setRoutes: (routes) => set({ routes }),
  setActiveRoute: (activeRoute) => set({ activeRoute, importError: null }),
  setWeatherPresets: (weatherPresets) => set({ weatherPresets }),
  setWeather: (weather) => set({ weather }),
  selectWeatherPreset: (preset) => {
    const found = get().weatherPresets[preset];
    if (found) set({ weather: { ...found } });
  },
  setPowerW: (watts) => set({ powerW: Math.max(0, Math.min(800, Math.round(watts))) }),
  setTrainerDifficulty: (trainerDifficulty) =>
    set({ trainerDifficulty: Math.max(0, Math.min(1, trainerDifficulty)) }),
  setCameraMode: (cameraMode) => set({ cameraMode }),
  setGraphicsQuality: (graphicsQuality) => set({ graphicsQuality }),
  setPaused: (paused) => set({ paused }),
  setLoadingRoute: (loadingRoute) => set({ loadingRoute }),
  setImportError: (importError) => set({ importError }),
  updateSimulationSnapshot: (telemetry, fps, drawCalls, terrain, buildings, rendererBackend, gpu) =>
    set({ telemetry, fps, drawCalls, terrain, buildings, rendererBackend, gpu }),
}));
