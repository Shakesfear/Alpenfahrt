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
import {
  loadSavedRiderProfile,
  persistRiderProfile,
  type RiderProfile,
} from './riderProfile.js';

export const VIRTUAL_GEAR_RATIOS: ReadonlyArray<{
  label: string;
  front: number;
  rear: number;
  ratio: number;
}> = [
  { label: '34×34', front: 34, rear: 34, ratio: 34 / 34 },
  { label: '34×30', front: 34, rear: 30, ratio: 34 / 30 },
  { label: '34×27', front: 34, rear: 27, ratio: 34 / 27 },
  { label: '34×24', front: 34, rear: 24, ratio: 34 / 24 },
  { label: '34×21', front: 34, rear: 21, ratio: 34 / 21 },
  { label: '34×19', front: 34, rear: 19, ratio: 34 / 19 },
  { label: '34×17', front: 34, rear: 17, ratio: 34 / 17 },
  { label: '50×21', front: 50, rear: 21, ratio: 50 / 21 },
  { label: '50×19', front: 50, rear: 19, ratio: 50 / 19 },
  { label: '50×17', front: 50, rear: 17, ratio: 50 / 17 },
  { label: '50×15', front: 50, rear: 15, ratio: 50 / 15 },
  { label: '50×13', front: 50, rear: 13, ratio: 50 / 13 },
  { label: '50×11', front: 50, rear: 11, ratio: 50 / 11 },
];

export type RenderEngineMode = 'webgpu' | 'ue5';

const WORLD_PREFS_KEY = 'alpenride_world_prefs_v1';
const LAST_ROUTE_KEY = 'alpenride_last_route_id_v1';

export interface LastRoutePref {
  routeId: string;
  savedAtUnixMs: number;
}

export function loadLastRoutePref(): LastRoutePref | null {
  try {
    const raw = localStorage.getItem(LAST_ROUTE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastRoutePref>;
    if (typeof parsed.routeId === 'string' && parsed.routeId.length > 0) {
      return {
        routeId: parsed.routeId,
        savedAtUnixMs:
          typeof parsed.savedAtUnixMs === 'number' && Number.isFinite(parsed.savedAtUnixMs)
            ? parsed.savedAtUnixMs
            : 0,
      };
    }
  } catch {
    // ignore invalid storage
  }
  return null;
}

export function saveLastRouteId(routeId: string, savedAtUnixMs: number = Date.now()): void {
  if (!routeId) return;
  try {
    localStorage.setItem(LAST_ROUTE_KEY, JSON.stringify({ routeId, savedAtUnixMs }));
  } catch {
    // ignore quota errors
  }
}

export function pickDefaultRouteId(
  routes: ReadonlyArray<{ id: string }>,
  lastPref: LastRoutePref | null,
  savedRides: ReadonlyArray<{ routeId: string; startedAtUnixMs: number }>,
): string | null {
  if (routes.length === 0) return null;
  const available = new Set(routes.map((r) => r.id));

  let latestRide: { routeId: string; startedAtUnixMs: number } | null = null;
  for (const ride of savedRides) {
    if (!available.has(ride.routeId)) continue;
    if (!latestRide || ride.startedAtUnixMs > latestRide.startedAtUnixMs) {
      latestRide = ride;
    }
  }

  const validPref = lastPref && available.has(lastPref.routeId) ? lastPref : null;

  if (latestRide && (!validPref || latestRide.startedAtUnixMs > validPref.savedAtUnixMs)) {
    return latestRide.routeId;
  }
  if (validPref) {
    return validPref.routeId;
  }
  if (available.has('swiss-gotthard-tremola')) {
    return 'swiss-gotthard-tremola';
  }
  return routes[0]!.id;
}

interface WorldVisibilityPrefs {
  showTraffic: boolean;
  showOtherRiders: boolean;
  showPrGhost: boolean;
  showCows: boolean;
  conditionsAffectSpeed: boolean;
}

function loadWorldPrefs(): WorldVisibilityPrefs {
  try {
    const raw = localStorage.getItem(WORLD_PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<WorldVisibilityPrefs>;
      return {
        showTraffic: typeof p.showTraffic === 'boolean' ? p.showTraffic : true,
        showOtherRiders: typeof p.showOtherRiders === 'boolean' ? p.showOtherRiders : true,
        showPrGhost: typeof p.showPrGhost === 'boolean' ? p.showPrGhost : true,
        showCows: typeof p.showCows === 'boolean' ? p.showCows : true,
        conditionsAffectSpeed: typeof p.conditionsAffectSpeed === 'boolean' ? p.conditionsAffectSpeed : false,
      };
    }
  } catch {
    // ignore invalid storage
  }
  return { showTraffic: true, showOtherRiders: true, showPrGhost: true, showCows: true, conditionsAffectSpeed: false };
}

function saveWorldPrefs(prefs: WorldVisibilityPrefs): void {
  try {
    localStorage.setItem(WORLD_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore quota errors
  }
}

const initialWorldPrefs = loadWorldPrefs();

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
  showCockpit: boolean;
  showTraffic: boolean;
  showOtherRiders: boolean;
  showPrGhost: boolean;
  showCows: boolean;
  conditionsAffectSpeed: boolean;
  graphicsQuality: GraphicsQuality;
  renderEngine: RenderEngineMode;
  riderProfile: RiderProfile;
  ergMode: boolean;
  ergTargetW: number;
  virtualGearIdx: number;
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
  setShowCockpit: (show: boolean) => void;
  setShowTraffic: (show: boolean) => void;
  setShowOtherRiders: (show: boolean) => void;
  setShowPrGhost: (show: boolean) => void;
  setShowCows: (show: boolean) => void;
  setConditionsAffectSpeed: (enabled: boolean) => void;
  setGraphicsQuality: (quality: GraphicsQuality) => void;
  setRenderEngine: (engine: RenderEngineMode) => void;
  setRiderProfile: (profile: RiderProfile) => void;
  setErgMode: (enabled: boolean) => void;
  setErgTargetW: (watts: number) => void;
  shiftVirtualGear: (delta: number) => void;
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
  powerW: 0,
  trainerDifficulty: 1.0,
  cameraMode: 'cockpit',
  showCockpit: false,
  showTraffic: initialWorldPrefs.showTraffic,
  showOtherRiders: initialWorldPrefs.showOtherRiders,
  showPrGhost: initialWorldPrefs.showPrGhost,
  showCows: initialWorldPrefs.showCows,
  conditionsAffectSpeed: initialWorldPrefs.conditionsAffectSpeed,
  graphicsQuality: 'high',
  renderEngine: 'ue5',
  riderProfile: loadSavedRiderProfile(),
  ergMode: false,
  ergTargetW: 200,
  virtualGearIdx: 7,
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
  setShowCockpit: (showCockpit) => set({ showCockpit }),
  setShowTraffic: (showTraffic) =>
    set((s) => {
      saveWorldPrefs({
        showTraffic,
        showOtherRiders: s.showOtherRiders,
        showPrGhost: s.showPrGhost,
        showCows: s.showCows,
        conditionsAffectSpeed: s.conditionsAffectSpeed,
      });
      return { showTraffic };
    }),
  setShowOtherRiders: (showOtherRiders) =>
    set((s) => {
      saveWorldPrefs({
        showTraffic: s.showTraffic,
        showOtherRiders,
        showPrGhost: s.showPrGhost,
        showCows: s.showCows,
        conditionsAffectSpeed: s.conditionsAffectSpeed,
      });
      return { showOtherRiders };
    }),
  setShowPrGhost: (showPrGhost) =>
    set((s) => {
      saveWorldPrefs({
        showTraffic: s.showTraffic,
        showOtherRiders: s.showOtherRiders,
        showPrGhost,
        showCows: s.showCows,
        conditionsAffectSpeed: s.conditionsAffectSpeed,
      });
      return { showPrGhost };
    }),
  setShowCows: (showCows) =>
    set((s) => {
      saveWorldPrefs({
        showTraffic: s.showTraffic,
        showOtherRiders: s.showOtherRiders,
        showPrGhost: s.showPrGhost,
        showCows,
        conditionsAffectSpeed: s.conditionsAffectSpeed,
      });
      return { showCows };
    }),
  setConditionsAffectSpeed: (conditionsAffectSpeed) =>
    set((s) => {
      saveWorldPrefs({
        showTraffic: s.showTraffic,
        showOtherRiders: s.showOtherRiders,
        showPrGhost: s.showPrGhost,
        showCows: s.showCows,
        conditionsAffectSpeed,
      });
      return { conditionsAffectSpeed };
    }),
  setGraphicsQuality: (graphicsQuality) => set({ graphicsQuality }),
  setRenderEngine: (renderEngine) => set({ renderEngine }),
  setRiderProfile: (profile) => {
    const saved = persistRiderProfile(profile);
    set({ riderProfile: saved });
  },
  setErgMode: (ergMode) => set({ ergMode }),
  setErgTargetW: (watts) => set({ ergTargetW: Math.max(50, Math.min(800, Math.round(watts))) }),
  shiftVirtualGear: (delta) =>
    set((s) => ({
      virtualGearIdx: Math.max(0, Math.min(VIRTUAL_GEAR_RATIOS.length - 1, s.virtualGearIdx + delta)),
    })),
  setPaused: (paused) => set({ paused }),
  setLoadingRoute: (loadingRoute) => set({ loadingRoute }),
  setImportError: (importError) => set({ importError }),
  updateSimulationSnapshot: (telemetry, fps, drawCalls, terrain, buildings, rendererBackend, gpu) =>
    set({ telemetry, fps, drawCalls, terrain, buildings, rendererBackend, gpu }),
}));
