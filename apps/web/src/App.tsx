import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BleDeviceManager, type BleStatusEvent } from '@swiss-cycling/ble';
import type {
  BuildingFootprint,
  RoutePackage,
  WeatherPreset,
  WeatherState,
} from '@swiss-cycling/shared';
import { ElevationProfile } from './components/ElevationProfile.js';
import {
  ExerciseSummaryModal,
  type FinishedRideSummary,
} from './components/ExerciseSummaryModal.js';
import { LandingScreen } from './components/LandingScreen.js';
import { MiniMapOverlay } from './components/MiniMapOverlay.js';
import { StreetRefCard } from './components/StreetRefCard.js';
import { RiderProfileModal } from './components/RiderProfileModal.js';
import {
  TrainingPlanModal,
  type StravaStatusDto,
} from './components/TrainingPlanModal.js';
import { Ue5StreamViewport } from './components/Ue5StreamViewport.js';
import { WorkoutHudOverlay } from './components/WorkoutHudOverlay.js';
import { WorkoutLibraryModal } from './components/WorkoutLibraryModal.js';
import { useScreenWakeLock } from './hooks/useScreenWakeLock.js';
import { formatGapSeconds, formatGhostDistance, normalizeGhostSamples } from './hud/rideStats.js';
import type { CameraMode } from './render/CameraRig.js';
import type { GraphicsQuality } from './render/PostProcessingPipeline.js';
import { SceneManager } from './render/SceneManager.js';
import {
  clearRideCheckpoint,
  loadRideCheckpoint,
  saveRideCheckpoint,
} from './store/rideCheckpointStore.js';
import { computeHrZones, type RiderProfile } from './store/riderProfile.js';
import {
  Ue5BridgeClient,
  type Ue5ResolutionPreset,
  type Ue5StreamStats,
} from './stream/Ue5BridgeClient.js';
import {
  loadLastRoutePref,
  pickDefaultRouteId,
  saveLastRouteId,
  useRideStore,
  VIRTUAL_GEAR_RATIOS,
  type RenderEngineMode,
  type RouteSummaryItem,
} from './store/rideStore.js';
import {
  WorkoutEngine,
  type WorkoutStateSnapshot,
} from './workout/workoutEngine.js';
import type { ParsedWorkout } from './workout/zwoCodec.js';

const PRESET_LABELS: Array<{ key: Exclude<WeatherPreset, 'live'>; label: string }> = [
  { key: 'spring_blossom', label: 'Spring Blossom' },
  { key: 'alpine_morning', label: 'Alpine Morning' },
  { key: 'foehn', label: 'Foehn Wind' },
  { key: 'valley_fog', label: 'Valley Fog' },
  { key: 'thunderstorm', label: 'Thunderstorm' },
  { key: 'after_storm_rainbow', label: 'Post-Storm Rainbow' },
  { key: 'golden_autumn', label: 'Golden Autumn' },
  { key: 'golden_hour', label: 'Golden Hour' },
  { key: 'alpine_night', label: 'Alpine Night' },
  { key: 'winter_bluebird', label: 'Powder Bluebird' },
  { key: 'high_pass_snow', label: 'High Pass Snow' },
  { key: 'winter_blizzard', label: 'Winter Blizzard' },
  { key: 'march_thaw', label: 'March Thaw' },
  { key: 'winter_alpenglow', label: 'Winter Alpenglow' },
];

interface RecordedRideSample {
  elapsedSec: number;
  lat: number;
  lon: number;
  elevationM: number;
  distanceM: number;
  speedMs: number;
  powerW: number;
  cadenceRpm: number;
  heartRateBpm: number | null;
  grade: number;
}

interface SavedRideSummary {
  id: string;
  routeId: string;
  routeName: string;
  startedAtUnixMs: number;
  durationSec: number;
  totalDistanceM: number;
  totalAscentM: number;
  avgPowerW: number;
  avgSpeedKmh: number;
  avgHeartRateBpm: number | null;
  sampleCount: number;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function degToCompass(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx]!;
}

/**
 * Selects the user's fastest recorded PR ride on a given route:
 * - Prefers full-route completions (>= 90% of route distance), picking shortest duration.
 * - Otherwise picks the highest average speed (preferring rides >= 200 m so brief false-starts don't win).
 */
function selectFastestPrRide(
  rides: readonly SavedRideSummary[],
  routeId: string,
  routeTotalDistanceM: number,
): SavedRideSummary | null {
  const candidates = rides.filter(
    (r) => r.routeId === routeId && r.sampleCount >= 2 && r.durationSec >= 5 && r.totalDistanceM >= 10,
  );
  if (candidates.length === 0) return null;

  const fullThreshold = routeTotalDistanceM * 0.9;
  const fullCompletions =
    routeTotalDistanceM >= 500 ? candidates.filter((r) => r.totalDistanceM >= fullThreshold) : [];
  if (fullCompletions.length > 0) {
    return [...fullCompletions].sort((a, b) => a.durationSec - b.durationSec)[0]!;
  }

  const meaningful = candidates.filter((r) => r.totalDistanceM >= 200);
  const pool = meaningful.length > 0 ? meaningful : candidates;
  return [...pool].sort(
    (a, b) => b.totalDistanceM / Math.max(1, b.durationSec) - a.totalDistanceM / Math.max(1, a.durationSec),
  )[0]!;
}

function interpolateLatLonAtDistance(
  route: RoutePackage,
  distanceM: number,
): { lat: number; lon: number; elevationM: number } {
  const stations = route.stations;
  if (stations.length === 0) return { lat: 46.8, lon: 8.2, elevationM: 500 };
  if (distanceM <= stations[0]!.distanceM) {
    const s = stations[0]!;
    return { lat: s.lat, lon: s.lon, elevationM: s.elevationM };
  }
  const last = stations[stations.length - 1]!;
  if (distanceM >= last.distanceM) {
    return { lat: last.lat, lon: last.lon, elevationM: last.elevationM };
  }
  let lo = 0;
  let hi = stations.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (stations[mid]!.distanceM <= distanceM) lo = mid;
    else hi = mid;
  }
  const a = stations[lo]!;
  const b = stations[hi]!;
  const span = Math.max(1e-6, b.distanceM - a.distanceM);
  const t = Math.max(0, Math.min(1, (distanceM - a.distanceM) / span));
  return {
    lat: a.lat + (b.lat - a.lat) * t,
    lon: a.lon + (b.lon - a.lon) * t,
    elevationM: a.elevationM + (b.elevationM - a.elevationM) * t,
  };
}

function hrZoneColor(bpm: number | null, profile: RiderProfile): string {
  if (bpm === null || bpm <= 0) return '#94a3b8';
  const zones = computeHrZones(profile);
  for (const z of zones) {
    if (z.maxBpm === null || bpm <= z.maxBpm) return z.color;
  }
  return zones[zones.length - 1]?.color ?? '#f43f5e';
}

export const App: React.FC = () => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<SceneManager | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const bleManager = useMemo(() => new BleDeviceManager(), []);

  // Keep the display awake while riding (prevents Windows/macOS screensaver & display sleep like Zwift)
  useScreenWakeLock(true);

  const [showLanding, setShowLanding] = useState<boolean>(() => {
    try {
      return !new URLSearchParams(window.location.search).has('nolanding');
    } catch {
      return true;
    }
  });
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [drawerTab, setDrawerTab] = useState<'ride' | 'sensors' | 'world' | 'system'>('ride');
  const [showSavedRides, setShowSavedRides] = useState(false);
  const [showProfiler, setShowProfiler] = useState(false);
  const [showRiderModal, setShowRiderModal] = useState(false);
  const [showWorkoutLibrary, setShowWorkoutLibrary] = useState(false);
  const [showTrainingPlan, setShowTrainingPlan] = useState(false);
  const [trainingPlanTab, setTrainingPlanTab] = useState<'analytics' | 'builder' | 'schedule' | 'strava'>('analytics');
  const [stravaStatus, setStravaStatus] = useState<StravaStatusDto | null>(null);
  const [suggestedEftpW, setSuggestedEftpW] = useState<number | null>(null);
  const [showMinimapStreetRef, setShowMinimapStreetRef] = useState(false);
  const [finishedSummary, setFinishedSummary] = useState<FinishedRideSummary | null>(null);
  const [audioEnabled, setAudioEnabled] = useState(false);

  // Structured Zwift .zwo Workout Playback Engine
  const workoutEngineRef = useRef<WorkoutEngine | null>(null);
  if (!workoutEngineRef.current) {
    workoutEngineRef.current = new WorkoutEngine({
      onCountdownPip: (secondsLeft) => {
        sceneRef.current?.playWorkoutCountdownPip(secondsLeft);
      },
      onSectionStart: (banner, step) => {
        const isRec = step.type === 'cooldown' || step.type === 'interval_off' || banner.zone <= 1;
        sceneRef.current?.playWorkoutSectionStart(banner.zone, isRec, false);
      },
      onComplete: () => {
        sceneRef.current?.playWorkoutSectionStart(2, false, true);
      },
    });
  }
  const [workoutSnapshot, setWorkoutSnapshot] = useState<WorkoutStateSnapshot>(() =>
    workoutEngineRef.current!.getSnapshot(),
  );
  const workoutSnapshotRef = useRef<WorkoutStateSnapshot>(workoutSnapshot);
  workoutSnapshotRef.current = workoutSnapshot;
  const activeWorkoutMetaRef = useRef<{ workoutName: string | null; planSessionId: string | null }>({
    workoutName: null,
    planSessionId: null,
  });
  const [ue5ResPreset, setUe5ResPreset] = useState<Ue5ResolutionPreset>(() => {
    try {
      const saved = localStorage.getItem('alpenride_ue5_res_preset');
      if (saved === 'auto' || saved === '3840x2160' || saved === '5120x1440' || saved === '2560x1440' || saved === '1920x1080') {
        return saved;
      }
    } catch {
      // ignore
    }
    return 'auto';
  });
  const ue5ResPresetRef = useRef<Ue5ResolutionPreset>(ue5ResPreset);
  const [ue5MediaStream, setUe5MediaStream] = useState<MediaStream | null>(null);
  const [ue5Stats, setUe5Stats] = useState<Ue5StreamStats>({
    bridgeConnected: false,
    ue5SimConnected: false,
    ue5StreamerConnected: false,
    webrtcState: 'idle',
    videoWidth: 0,
    videoHeight: 0,
    codecName: null,
    fps: 0,
    bitrateMbps: 0,
    rttMs: 0,
    ue5GpuName: null,
    loadProgress: null,
  });
  const ue5ClientRef = useRef<Ue5BridgeClient | null>(null);
  const [liveWeatherStatus, setLiveWeatherStatus] = useState<string | null>(null);
  const [bleStatus, setBleStatus] = useState<BleStatusEvent>(() => bleManager.getStatus());

  // Phase B4: Ride Session Recording & .FIT / .GPX Export state
  const [isRecording, setIsRecording] = useState(false);
  const [recordingElapsedSec, setRecordingElapsedSec] = useState(0);
  const [totalElapsedSec, setTotalElapsedSec] = useState(0);
  const totalElapsedSecRef = useRef<number>(0);
  totalElapsedSecRef.current = totalElapsedSec;
  const [recordingDistM, setRecordingDistM] = useState(0);
  const [savingRide, setSavingRide] = useState(false);
  const [rideStatusMsg, setRideStatusMsg] = useState<string | null>(null);
  const [savedRides, setSavedRides] = useState<SavedRideSummary[]>([]);
  const [activePrRide, setActivePrRide] = useState<SavedRideSummary | null>(null);
  const [activePrMovingStats, setActivePrMovingStats] = useState<{
    durationSec: number;
    avgSpeedKmh: number;
    totalDistanceM: number;
  } | null>(null);
  const [prGhostReady, setPrGhostReady] = useState(false);
  const [recoverableRide, setRecoverableRide] = useState<{
    routeId: string;
    routeName: string;
    startedAtUnixMs: number;
    samples: RecordedRideSample[];
  } | null>(null);

  const recordingStartMsRef = useRef<number>(0);
  const recordingActiveSecRef = useRef<number>(0);
  const recordingRouteRef = useRef<{ id: string; name: string } | null>(null);
  const recordedSamplesRef = useRef<RecordedRideSample[]>([]);
  const rideDistanceAccRef = useRef<number>(0);
  const lastSampleRouteDistRef = useRef<number | null>(null);

  const {
    routes,
    activeRoute,
    weather,
    powerW,
    trainerDifficulty,
    cameraMode,
    showCockpit,
    showTraffic,
    showOtherRiders,
    showPrGhost,
    showCows,
    conditionsAffectSpeed,
    graphicsQuality,
    renderEngine,
    paused,
    riderProfile,
    ergMode,
    ergTargetW,
    virtualGearIdx,
    loadingRoute,
    importError,
    telemetry,
    fps,
    drawCalls,
    rendererBackend,
    terrain,
    buildings,
    gpu,
    setRoutes,
    setActiveRoute,
    setWeatherPresets,
    setWeather,
    selectWeatherPreset,
    setPowerW,
    setTrainerDifficulty,
    setCameraMode,
    setShowCockpit,
    setShowTraffic,
    setShowOtherRiders,
    setShowPrGhost,
    setShowCows,
    setConditionsAffectSpeed,
    setGraphicsQuality,
    setRenderEngine,
    setPaused,
    setRiderProfile,
    setErgMode,
    setErgTargetW,
    shiftVirtualGear,
    setLoadingRoute,
    setImportError,
    updateSimulationSnapshot,
  } = useRideStore();

  // 0. Subscribe to live Web Bluetooth trainer & HRM state (throttled to ~10 Hz, immediate on state/error changes)
  useEffect(() => {
    let lastEmitMs = 0;
    let lastStateKey = '';
    let pending: BleStatusEvent | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const flush = (status: BleStatusEvent) => {
      lastEmitMs = performance.now();
      pending = null;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      setBleStatus(status);
    };

    const unsub = bleManager.subscribe((status) => {
      const stateKey = `${status.trainer.state}|${status.trainer.error ?? ''}|${status.trainer.channels.join(',')}|${status.hrm.state}|${status.hrm.error ?? ''}`;
      const now = performance.now();
      if (stateKey !== lastStateKey || now - lastEmitMs >= 100) {
        lastStateKey = stateKey;
        flush(status);
        return;
      }
      pending = status;
      if (timer === null) {
        timer = setTimeout(() => {
          timer = null;
          if (pending) flush(pending);
        }, Math.max(16, 100 - (now - lastEmitMs)));
      }
    });
    const onPageHide = () => {
      // Release Windows/Chrome GATT locks cleanly on tab reload so Tacx reconnects with live packets
      bleManager.disconnectTrainer();
      bleManager.disconnectHrm();
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      if (timer !== null) clearTimeout(timer);
      window.removeEventListener('pagehide', onPageHide);
      unsub();
    };
  }, [bleManager]);

  // 0b. Persist BLE state transitions (and periodic WebGPU-mode snapshots) to server ble-debug.jsonl
  const bleLastPostedKeyRef = useRef<string>('');
  useEffect(() => {
    const postSnapshot = (hadPrevious: boolean) => {
      const st = bleManager.getStatus();
      const dbg = bleManager.getChannelDebug();
      if (st.trainer.state === 'idle' && st.hrm.state === 'idle' && !hadPrevious) return;
      void fetch('/api/ble/debug', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          engine: renderEngine,
          trainer: {
            state: st.trainer.state,
            src: st.trainer.activeTelemetrySource,
            pkts: st.trainer.packetCount,
            w: st.trainer.powerW,
            cad: st.trainer.cadenceRpm,
            err: st.trainer.error,
          },
          dbg,
        }),
      }).catch(() => {});
    };

    const channelsKey = bleStatus.trainer.channels.join('+');
    const key = [
      bleStatus.trainer.state,
      bleStatus.trainer.error ?? '',
      channelsKey,
      bleStatus.hrm.state,
      bleStatus.hrm.error ?? '',
    ].join('|');
    if (key !== bleLastPostedKeyRef.current) {
      const hadPrevious = Boolean(bleLastPostedKeyRef.current);
      bleLastPostedKeyRef.current = key;
      postSnapshot(hadPrevious);
    }

    if (renderEngine === 'ue5') return;
    if (bleStatus.trainer.state !== 'connected' && bleStatus.hrm.state !== 'connected') return;
    const timer = window.setInterval(() => postSnapshot(true), 3000);
    return () => window.clearInterval(timer);
  }, [
    bleManager,
    renderEngine,
    bleStatus.trainer.state,
    bleStatus.trainer.error,
    bleStatus.trainer.channels,
    bleStatus.hrm.state,
    bleStatus.hrm.error,
  ]);

  // 1. Mount Three.js SceneManager
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const mgr = new SceneManager(el, bleManager, (snap) => {
      updateSimulationSnapshot(
        snap.telemetry,
        snap.fps,
        snap.drawCalls,
        snap.terrain,
        snap.buildings,
        snap.rendererBackend,
        snap.gpu,
      );
    });
    sceneRef.current = mgr;
    mgr.setConditionsAffectSpeed(useRideStore.getState().conditionsAffectSpeed);
    mgr.start();

    const onResize = () => {
      if (containerRef.current) {
        mgr.resize(containerRef.current.clientWidth, containerRef.current.clientHeight);
      }
    };
    window.addEventListener('resize', onResize);

    return () => {
      window.removeEventListener('resize', onResize);
      mgr.dispose();
      sceneRef.current = null;
    };
  }, [bleManager, updateSimulationSnapshot]);

  // 2. Load bundled Swiss routes, weather presets, profile & training state from AlpenRide.Api
  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      setLoadingRoute(true);
      try {
        const [routesRes, presetsRes, ridesRes, profileRes, stravaRes, analyticsRes] = await Promise.all([
          fetch('/api/routes'),
          fetch('/api/weather/presets'),
          fetch('/api/rides').catch(() => null),
          fetch('/api/profile').catch(() => null),
          fetch('/api/strava/status').catch(() => null),
          fetch('/api/training/analytics?days=180').catch(() => null),
        ]);
        if (!routesRes.ok) throw new Error(`API /api/routes HTTP ${routesRes.status}`);
        const routesData = (await routesRes.json()) as { routes: RouteSummaryItem[] };
        if (cancelled) return;
        setRoutes(routesData.routes);

        if (presetsRes.ok) {
          const presetsData = (await presetsRes.json()) as {
            presets: Record<string, WeatherState>;
          };
          setWeatherPresets(presetsData.presets);
        }

        let loadedRides: SavedRideSummary[] = [];
        if (ridesRes && ridesRes.ok) {
          const ridesData = (await ridesRes.json()) as { rides: SavedRideSummary[] };
          loadedRides = ridesData.rides ?? [];
          if (!cancelled) setSavedRides(loadedRides);
        }

        if (profileRes && profileRes.ok) {
          const pData = (await profileRes.json()) as { profile?: Partial<RiderProfile> & { updatedAtUnixMs?: number } };
          if (!cancelled && pData.profile && (pData.profile.updatedAtUnixMs ?? 0) > 0) {
            const cur = useRideStore.getState().riderProfile;
            setRiderProfile({
              ...cur,
              weightKg: pData.profile.weightKg ?? cur.weightKg,
              heightCm: pData.profile.heightCm ?? cur.heightCm,
              bikeWeightKg: pData.profile.bikeWeightKg ?? cur.bikeWeightKg,
              ftpW: pData.profile.ftpW ?? cur.ftpW,
              age: pData.profile.age ?? cur.age,
              sex: (pData.profile.sex as RiderProfile['sex']) ?? cur.sex,
              restingHrBpm: pData.profile.restingHrBpm ?? cur.restingHrBpm,
              maxHrBpm: pData.profile.maxHrBpm ?? cur.maxHrBpm,
              lthrBpm: pData.profile.lthrBpm ?? cur.lthrBpm,
              ...(pData.profile.appearance || cur.appearance
                ? { appearance: pData.profile.appearance ?? cur.appearance }
                : {}),
            });
          } else if (!cancelled) {
            // Seed server SQLite athlete_profile from existing localStorage riderProfile on first boot
            const localProf = useRideStore.getState().riderProfile;
            void fetch('/api/profile', {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(localProf),
            }).catch(() => {});
          }
        }

        if (stravaRes && stravaRes.ok) {
          const sData = (await stravaRes.json()) as { status?: StravaStatusDto };
          if (!cancelled && sData.status) setStravaStatus(sData.status);
        }

        if (analyticsRes && analyticsRes.ok) {
          const aData = (await analyticsRes.json()) as { report?: { estimatedFtpW?: number | null } };
          if (!cancelled && aData.report?.estimatedFtpW) {
            setSuggestedEftpW(Math.round(aData.report.estimatedFtpW));
          }
        }

        const cp = await loadRideCheckpoint<RecordedRideSample>();
        if (!cancelled && cp) {
          setRecoverableRide(cp);
        }

        const preferredId = pickDefaultRouteId(routesData.routes, loadLastRoutePref(), loadedRides);
        if (preferredId) {
          await fetchAndActivateRoute(preferredId, { persist: false });
        }
      } catch (err) {
        if (!cancelled) {
          setImportError(
            err instanceof Error
              ? `Could not connect to API: ${err.message}`
              : 'Could not connect to API',
          );
        }
      } finally {
        if (!cancelled) setLoadingRoute(false);
      }
    }
    void bootstrap();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 3. Sync reactive controls into SceneManager & BLE Manager
  const trainerConnected = bleStatus.trainer.state === 'connected';
  const trainerConnecting =
    bleStatus.trainer.state === 'scanning' ||
    bleStatus.trainer.state === 'connecting' ||
    bleStatus.trainer.state === 'negotiating' ||
    bleStatus.trainer.state === 'reconnecting';
  const hrmConnected = bleStatus.hrm.state === 'connected';

  const effectiveErgActive =
    ergMode && !(workoutSnapshot.status !== 'idle' && workoutSnapshot.isFreeRide);

  useEffect(() => {
    // Never inject virtual power while a trainer is connected/connecting, or in virtual ERG until virtual power > 0
    const activeVirtualW =
      trainerConnected || trainerConnecting
        ? 0
        : effectiveErgActive
          ? powerW > 0
            ? ergTargetW
            : 0
          : powerW;
    sceneRef.current?.setPowerW(activeVirtualW);
  }, [powerW, effectiveErgActive, ergTargetW, trainerConnected, trainerConnecting]);

  useEffect(() => {
    sceneRef.current?.setTrainerDifficulty(trainerDifficulty);
  }, [trainerDifficulty]);

  useEffect(() => {
    sceneRef.current?.setRiderProfile(riderProfile);
    workoutEngineRef.current?.setFtpW(riderProfile.ftpW);
  }, [riderProfile]);

  useEffect(() => {
    sceneRef.current?.setShowCockpit(showCockpit);
  }, [showCockpit]);

  useEffect(() => {
    const gear = VIRTUAL_GEAR_RATIOS[virtualGearIdx] ?? VIRTUAL_GEAR_RATIOS[7]!;
    sceneRef.current?.setVirtualGearLabel(gear.label);
  }, [virtualGearIdx]);

  // 3a-workout: 10 Hz Structured Workout Tick + Auto-ERG + 3D Overhead Arch Projection
  useEffect(() => {
    if (workoutSnapshot.status !== 'running') {
      if (workoutSnapshot.status === 'idle' || workoutSnapshot.status === 'completed') {
        sceneRef.current?.setWorkoutArchState(false, -1, '#38bdf8');
      }
      return;
    }

    let lastTickMs = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const dtSec = Math.min(0.5, Math.max(0.02, (now - lastTickMs) / 1000));
      lastTickMs = now;

      const st = useRideStore.getState();
      if (st.paused || sceneRef.current?.isAutoPaused()) return;

      const engine = workoutEngineRef.current;
      if (!engine) return;
      const liveW =
        st.telemetry?.powerW ??
        (bleManager.isTrainerConnected()
          ? bleManager.getLivePowerW()
          : bleManager.isTrainerConnecting()
            ? 0
            : st.ergMode && st.powerW > 0
              ? st.ergTargetW
              : st.powerW);
      const nextSnap = engine.tick(dtSec, liveW);
      workoutSnapshotRef.current = nextSnap;
      setWorkoutSnapshot(nextSnap);

      // Continuously drive ERG target power (smoothly ramps during Warmup/Cooldown/Ramp blocks!)
      if (!nextSnap.isFreeRide && nextSnap.targetPowerW > 0 && Math.abs(st.ergTargetW - nextSnap.targetPowerW) >= 1) {
        setErgTargetW(nextSnap.targetPowerW);
      }

      // Project 3D glowing Overhead Section Arch ahead on the road in final 15 seconds before a transition
      const riderDistM = st.telemetry?.distanceM ?? 0;
      const speedMs = Math.max(4.5, st.telemetry?.speedMs ?? 8.5);
      if (nextSnap.status === 'running' && nextSnap.stepRemainingSec <= 15 && nextSnap.stepRemainingSec > 0.15) {
        const archColor = nextSnap.nextStep?.zoneColor ?? nextSnap.activeZoneColor;
        const archDistM = riderDistM + Math.max(5, speedMs * nextSnap.stepRemainingSec);
        sceneRef.current?.setWorkoutArchState(true, archDistM, archColor);
      } else {
        sceneRef.current?.setWorkoutArchState(false, -1, '#38bdf8');
      }
    }, 100);

    return () => window.clearInterval(timer);
  }, [workoutSnapshot.status, bleManager, setErgTargetW]);

  const isWorkoutActive = workoutSnapshot.status === 'running' || workoutSnapshot.status === 'paused';
  const effectiveShowPrGhost = showPrGhost && !isWorkoutActive && prGhostReady;

  // Sync persistent world visibility (vehicles, other riders, PR phantom ghost — automatically off in workouts)
  useEffect(() => {
    sceneRef.current?.setWorldVisibility(showTraffic, showOtherRiders, effectiveShowPrGhost);
  }, [showTraffic, showOtherRiders, effectiveShowPrGhost]);

  // Load the user's FASTEST recorded PR ride on the active route as the optional Phantom Ghost!
  useEffect(() => {
    if (!activeRoute) {
      setActivePrRide(null);
      setActivePrMovingStats(null);
      setPrGhostReady(false);
      sceneRef.current?.setGhostRideSamples([]);
      return;
    }
    const fastest = selectFastestPrRide(savedRides, activeRoute.id, activeRoute.totalDistanceM);
    setActivePrRide(fastest);
    if (!fastest) {
      setActivePrMovingStats(null);
      setPrGhostReady(false);
      sceneRef.current?.setGhostRideSamples([]);
      return;
    }
    setActivePrMovingStats(null);
    setPrGhostReady(false);
    sceneRef.current?.setGhostRideSamples([]);
    let cancelled = false;
    void fetch(`/api/rides/${encodeURIComponent(fastest.id)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { ride?: { samples?: Array<{ elapsedSec: number; distanceM: number }> } } | null) => {
        if (cancelled) return;
        const norm = normalizeGhostSamples(data?.ride?.samples ?? []);
        const st = useRideStore.getState();
        const wk = workoutSnapshotRef.current;
        const wkActive = wk.status === 'running' || wk.status === 'paused';
        const ready = norm.samples.length >= 2;
        sceneRef.current?.setWorldVisibility(
          st.showTraffic,
          st.showOtherRiders,
          st.showPrGhost && !wkActive && ready,
        );
        sceneRef.current?.setGhostRideSamples(norm.samples);
        setActivePrMovingStats(
          ready
            ? {
                durationSec: norm.movingDurationSec,
                avgSpeedKmh: norm.avgSpeedKmh,
                totalDistanceM: norm.totalDistanceM,
              }
            : null,
        );
        setPrGhostReady(ready);
      })
      .catch(() => {
        if (!cancelled) {
          setActivePrMovingStats(null);
          setPrGhostReady(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeRoute, savedRides]);

  useEffect(() => {
    bleManager.setErgMode(effectiveErgActive, ergTargetW);
    sceneRef.current?.setErgActive(effectiveErgActive);
  }, [bleManager, effectiveErgActive, ergTargetW]);

  useEffect(() => {
    sceneRef.current?.setWeather(weather);
  }, [weather]);

  useEffect(() => {
    sceneRef.current?.setConditionsAffectSpeed(conditionsAffectSpeed);
  }, [conditionsAffectSpeed]);

  useEffect(() => {
    sceneRef.current?.setCameraMode(cameraMode);
  }, [cameraMode]);

  useEffect(() => {
    sceneRef.current?.setGraphicsQuality(graphicsQuality);
  }, [graphicsQuality]);

  useEffect(() => {
    sceneRef.current?.setPaused(paused);
  }, [paused]);

  useEffect(() => {
    sceneRef.current?.setAudioEnabled(audioEnabled);
  }, [audioEnabled]);

  // 3a. UE5 RTX 5090 Workstation Stream lifecycle (suspends local WebGPU rendering when UE5 stream is active)
  useEffect(() => {
    const isUe5 = renderEngine === 'ue5';
    sceneRef.current?.setRenderSuspended(isUe5);

    if (!isUe5) {
      sceneRef.current?.setPoseListener(null);
      if (ue5ClientRef.current) {
        ue5ClientRef.current.stop();
        ue5ClientRef.current = null;
      }
      setUe5MediaStream(null);
      return;
    }

    const client = new Ue5BridgeClient(setUe5Stats, setUe5MediaStream);
    ue5ClientRef.current = client;
    client.start();

    const st = useRideStore.getState();
    if (st.activeRoute) client.sendRouteLoaded(st.activeRoute);
    client.sendWeather(st.weather);
    client.sendRiderProfile(st.riderProfile);

    // Sync UE5 Pixel Streaming 2 resolution & aspect ratio dynamically to match the active display or preset
    const syncViewport = () => {
      client.sendViewportSize(
        window.innerWidth,
        window.innerHeight,
        window.devicePixelRatio || 1,
        ue5ResPresetRef.current,
      );
    };
    syncViewport();
    let resizeTimer: number | null = null;
    const onResize = () => {
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        syncViewport();
      }, 350);
    };
    window.addEventListener('resize', onResize);

    let lastBleDbgKey = '';
    let lastBleDbgSentMs = 0;
    sceneRef.current?.setPoseListener((pose, nowMs, force) => {
      const cur = useRideStore.getState();
      const wk = workoutSnapshotRef.current;
      const wkActive = wk.status === 'running' || wk.status === 'paused';
      const showArch = wk.status === 'running' && wk.stepRemainingSec <= 15 && wk.stepRemainingSec > 0.15;
      const archDistM = showArch
        ? pose.distanceM + Math.max(5, Math.max(4.5, pose.speedMs) * wk.stepRemainingSec)
        : -1;
      const ghost = sceneRef.current?.getGhostState() ?? { distanceM: null, speedMs: 0 };
      const ghostVisible = cur.showPrGhost && !wkActive && ghost.distanceM !== null;
      const bleTr = bleManager.getStatus().trainer;
      const bleStateKey = `${bleTr.state}|${bleTr.activeTelemetrySource}|${bleTr.channels.join(',')}|${bleTr.error ?? ''}`;
      const includeBleDbg =
        force || bleStateKey !== lastBleDbgKey || nowMs - lastBleDbgSentMs > 5000;
      if (includeBleDbg) {
        lastBleDbgKey = bleStateKey;
        lastBleDbgSentMs = nowMs;
      }
      const avgs = sceneRef.current?.getRideAverages();
      const activeGearLabel = (VIRTUAL_GEAR_RATIOS[cur.virtualGearIdx] ?? VIRTUAL_GEAR_RATIOS[7]!).label;
      client.sendRiderPose(
        {
          type: 'rider_pose',
          ...pose,
          cameraMode: cur.cameraMode,
          showCockpit: cur.showCockpit,
          gearLabel: activeGearLabel,
          ergActive: cur.ergMode,
          avgPowerW: avgs?.avgPowerW ?? null,
          avgCadenceRpm: avgs?.avgCadenceRpm ?? null,
          avgSpeedKmh: avgs?.avgSpeedKmh ?? null,
          totalElapsedSec: totalElapsedSecRef.current,
          workoutActive: wkActive,
          workoutTargetW: wkActive ? wk.targetPowerW : 0,
          workoutBlockRemainingSec: wkActive ? Math.round(wk.stepRemainingSec) : 0,
          workoutTotalRemainingSec: wkActive ? Math.round(wk.totalRemainingSec) : 0,
          workoutNextZone: wkActive ? (wk.nextStep?.zone ?? wk.activeZone) : 0,
          workoutArchDistM: archDistM,
          showTraffic: cur.showTraffic,
          showOtherRiders: cur.showOtherRiders,
          showPrGhost: ghostVisible,
          showCows: cur.showCows,
          prGhostDistM: ghostVisible && ghost.distanceM !== null ? ghost.distanceM : -1,
          prGhostSpeedMs: ghostVisible ? ghost.speedMs : 0,
          bleState: bleTr.state,
          blePkts: bleTr.packetCount,
          blePowerW: bleTr.powerW,
          bleCadence: bleTr.cadenceRpm,
          bleSrc: bleTr.activeTelemetrySource,
          isPaused: cur.paused,
          isAutoPaused: sceneRef.current?.isAutoPaused() ?? true,
          ...(includeBleDbg ? { bleDbg: bleManager.getChannelDebug() } : {}),
        },
        nowMs,
        force,
      );
    });

    return () => {
      window.removeEventListener('resize', onResize);
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      sceneRef.current?.setPoseListener(null);
      client.stop();
      if (ue5ClientRef.current === client) {
        ue5ClientRef.current = null;
      }
    };
  }, [renderEngine]);

  useEffect(() => {
    ue5ResPresetRef.current = ue5ResPreset;
    try {
      localStorage.setItem('alpenride_ue5_res_preset', ue5ResPreset);
    } catch {
      // ignore
    }
    if (renderEngine === 'ue5') {
      ue5ClientRef.current?.sendViewportSize(
        window.innerWidth,
        window.innerHeight,
        window.devicePixelRatio || 1,
        ue5ResPreset,
      );
    }
  }, [renderEngine, ue5ResPreset]);

  useEffect(() => {
    if (renderEngine === 'ue5' && activeRoute) {
      ue5ClientRef.current?.sendRouteLoaded(activeRoute);
    }
  }, [renderEngine, activeRoute]);

  useEffect(() => {
    if (renderEngine === 'ue5') {
      ue5ClientRef.current?.sendWeather(weather);
    }
  }, [renderEngine, weather]);

  useEffect(() => {
    if (renderEngine === 'ue5') {
      ue5ClientRef.current?.sendRiderProfile(riderProfile);
    }
  }, [renderEngine, riderProfile]);

  // 3b. 1 Hz Ride Recorder Sampler + 10 s localStorage crash-recovery checkpoint (records only when > 0 W & unpaused)
  const captureRideSample = (): RecordedRideSample | null => {
    const state = useRideStore.getState();
    const route = state.activeRoute;
    if (!route || state.paused || sceneRef.current?.isAutoPaused()) return null;
    const tel = state.telemetry;
    const samplePowerW =
      tel?.powerW ??
      (bleManager.isTrainerConnected()
        ? bleManager.getLivePowerW()
        : bleManager.isTrainerConnecting()
          ? 0
          : state.powerW);
    if (samplePowerW <= 0) return null;

    if (recordedSamplesRef.current.length === 0) {
      recordingStartMsRef.current = Date.now();
      recordingActiveSecRef.current = 0;
      setTotalElapsedSec(0);
    } else {
      recordingActiveSecRef.current += 1;
    }
    const elapsedSec = recordingActiveSecRef.current;
    const routeDist = tel?.distanceM ?? 0;

    if (lastSampleRouteDistRef.current !== null) {
      const delta = routeDist - lastSampleRouteDistRef.current;
      if (delta >= 0 && delta <= 80) {
        rideDistanceAccRef.current += delta;
      } else if (tel && tel.speedMs > 0) {
        rideDistanceAccRef.current += tel.speedMs;
      }
    }
    lastSampleRouteDistRef.current = routeDist;

    const geo = interpolateLatLonAtDistance(route, routeDist);
    const sample: RecordedRideSample = {
      elapsedSec,
      lat: geo.lat,
      lon: geo.lon,
      elevationM: tel?.elevationM ?? geo.elevationM,
      distanceM: rideDistanceAccRef.current,
      speedMs: tel?.speedMs ?? 0,
      powerW: samplePowerW,
      cadenceRpm: tel?.cadenceRpm ?? 0,
      heartRateBpm: tel?.heartRateBpm ?? null,
      grade: tel?.grade ?? 0,
    };
    recordedSamplesRef.current.push(sample);
    setRecordingElapsedSec(elapsedSec);
    setRecordingDistM(rideDistanceAccRef.current);
    return sample;
  };

  useEffect(() => {
    if (!isRecording) return;
    const interval = window.setInterval(() => {
      const sample = captureRideSample();
      if (recordedSamplesRef.current.length > 0 && recordingStartMsRef.current > 0) {
        setTotalElapsedSec(
          Math.max(0, Math.floor((Date.now() - recordingStartMsRef.current) / 1000)),
        );
      }
      if (sample && recordedSamplesRef.current.length % 10 === 0 && recordingRouteRef.current) {
        void saveRideCheckpoint({
          routeId: recordingRouteRef.current.id,
          routeName: recordingRouteRef.current.name,
          startedAtUnixMs: recordingStartMsRef.current,
          samples: recordedSamplesRef.current,
        });
      }
    }, 1000);
    return () => window.clearInterval(interval);
  }, [isRecording]);

  // 3c. Auto-start recording when power rises above 0 W (and capture initial sample immediately if armed at 0 W)
  const liveActivePowerW = trainerConnecting
    ? 0
    : trainerConnected
      ? bleStatus.trainer.powerW
      : (telemetry?.powerW ?? 0);
  const autoPaused = !paused && (sceneRef.current?.isAutoPaused() ?? liveActivePowerW <= 0);

  useEffect(() => {
    if (!activeRoute || paused || autoPaused || liveActivePowerW <= 0 || savingRide || finishedSummary) {
      return;
    }
    if (!isRecording) {
      handleStartRecording();
    } else if (recordedSamplesRef.current.length === 0) {
      captureRideSample();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRoute, paused, autoPaused, liveActivePowerW, savingRide, finishedSummary, isRecording]);

  async function refreshSavedRides() {
    try {
      const res = await fetch('/api/rides');
      if (res.ok) {
        const data = (await res.json()) as { rides: SavedRideSummary[] };
        setSavedRides(data.rides ?? []);
      }
    } catch {
      // ignore transient refresh failure
    }
  }

  function triggerFileDownload(url: string): boolean {
    try {
      const a = document.createElement('a');
      a.href = url;
      a.download = '';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      return true;
    } catch {
      return false;
    }
  }

  async function persistRiderProfile(nextProfile: RiderProfile) {
    setRiderProfile(nextProfile);
    try {
      await fetch('/api/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(nextProfile),
      });
    } catch {
      // LocalStorage already saved synchronously inside setRiderProfile
    }
  }

  function handleStartWorkout(workout: ParsedWorkout, enableErg: boolean, recommendedRouteId?: string) {
    const engine = workoutEngineRef.current;
    if (!engine) return;
    if (recommendedRouteId && activeRoute?.id !== recommendedRouteId && routes.some((r) => r.id === recommendedRouteId)) {
      void fetchAndActivateRoute(recommendedRouteId);
    }
    const snap = engine.start(workout, riderProfile.ftpW);
    workoutSnapshotRef.current = snap;
    setWorkoutSnapshot(snap);
    activeWorkoutMetaRef.current = {
      workoutName: workout.name,
      planSessionId: workout.planSessionId ?? null,
    };
    setErgMode(enableErg);
    if (!snap.isFreeRide && snap.targetPowerW > 0) {
      setErgTargetW(snap.targetPowerW);
    }
    if (paused) setPaused(false);
    if (!isRecording && activeRoute) {
      handleStartRecording();
    }
  }

  function handleStartRecording() {
    if (!activeRoute) return;
    setFinishedSummary(null);
    if (paused) setPaused(false);
    sceneRef.current?.resetGhostClock(true);
    sceneRef.current?.resetRideAverages();
    recordingStartMsRef.current = Date.now();
    recordingActiveSecRef.current = 0;
    recordingRouteRef.current = { id: activeRoute.id, name: activeRoute.name };
    recordedSamplesRef.current = [];
    rideDistanceAccRef.current = 0;
    lastSampleRouteDistRef.current = null;
    setRecordingElapsedSec(0);
    setTotalElapsedSec(0);
    setRecordingDistM(0);
    const waitingForPower = sceneRef.current?.isAutoPaused() ?? true;
    setRideStatusMsg(
      waitingForPower
        ? 'Armed — pedal (> 0 W) to start recording (auto-pauses at 0 W).'
        : 'Exercise started — recording 1 Hz telemetry (auto-pauses at 0 W)...',
    );
    if (!waitingForPower) {
      captureRideSample();
    }
    setIsRecording(true);
  }

  async function saveRidePayload(
    payload: {
      routeId: string;
      routeName: string;
      startedAtUnixMs: number;
      samples: RecordedRideSample[];
      workoutName?: string | null;
      planSessionId?: string | null;
    },
    autoExportFit = false,
  ) {
    setSavingRide(true);
    setRideStatusMsg(null);
    try {
      const res = await fetch('/api/rides', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(err.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        ride?: SavedRideSummary & {
          maxPowerW?: number;
          normalizedPowerW?: number | null;
          tss?: number | null;
          workoutName?: string | null;
        };
        autoUploadQueued?: boolean;
        serverFitFile?: string | null;
      };
      void clearRideCheckpoint();
      setRecoverableRide(null);
      saveLastRouteId(payload.routeId);
      await refreshSavedRides();

      const savedRide = data.ride;
      const dur = savedRide?.durationSec ?? payload.samples[payload.samples.length - 1]?.elapsedSec ?? 0;

      if (autoExportFit && savedRide?.id) {
        const fitUrl = `/api/rides/${encodeURIComponent(savedRide.id)}/export.fit`;
        const triggered = triggerFileDownload(fitUrl);
        setFinishedSummary({
          id: savedRide.id,
          routeName: savedRide.routeName,
          workoutName: savedRide.workoutName ?? payload.workoutName ?? null,
          durationSec: savedRide.durationSec,
          totalDistanceM: savedRide.totalDistanceM,
          totalAscentM: savedRide.totalAscentM,
          avgPowerW: savedRide.avgPowerW,
          normalizedPowerW: savedRide.normalizedPowerW ?? null,
          tss: savedRide.tss ?? null,
          maxPowerW: savedRide.maxPowerW,
          avgSpeedKmh: savedRide.avgSpeedKmh,
          avgHeartRateBpm: savedRide.avgHeartRateBpm,
          fitExportTriggered: triggered,
          serverFitFile: data.serverFitFile ?? null,
          derivedTestFtpW: workoutSnapshotRef.current.derivedTestFtpW,
          stravaConnected: stravaStatus?.connected ?? false,
          autoUploadQueued: data.autoUploadQueued ?? false,
        });
        setRideStatusMsg(
          data.serverFitFile
            ? `Exercise finished (${formatDuration(dur)}) — saved to server Downloads (${data.serverFitFile})!`
            : `Exercise finished (${formatDuration(dur)}) — .FIT exported!`,
        );
      } else {
        setRideStatusMsg(
          data.serverFitFile
            ? `Saved (${formatDuration(dur)}) — .FIT saved to server (${data.serverFitFile})`
            : `Saved (${formatDuration(dur)}) — ready for .FIT / .GPX export`,
        );
      }
    } catch (err) {
      setRideStatusMsg(err instanceof Error ? `Save failed: ${err.message}` : 'Save failed');
    } finally {
      setSavingRide(false);
    }
  }

  async function handleFinishExercise() {
    if (!useRideStore.getState().paused && !sceneRef.current?.isAutoPaused() && recordedSamplesRef.current.length > 0) {
      captureRideSample();
    }
    setIsRecording(false);
    const meta = recordingRouteRef.current;
    const samples = [...recordedSamplesRef.current];
    if (!meta || samples.length === 0) {
      setPaused(false);
      setTotalElapsedSec(0);
      setRideStatusMsg('No active pedaling recorded (> 0 W) — nothing saved.');
      activeWorkoutMetaRef.current = { workoutName: null, planSessionId: null };
      return;
    }
    setPaused(true);
    await saveRidePayload(
      {
        routeId: meta.id,
        routeName: meta.name,
        startedAtUnixMs: recordingStartMsRef.current,
        samples,
        workoutName: activeWorkoutMetaRef.current.workoutName,
        planSessionId: activeWorkoutMetaRef.current.planSessionId,
      },
      true,
    );
    activeWorkoutMetaRef.current = { workoutName: null, planSessionId: null };
  }

  async function handleDeleteSavedRide(id: string) {
    try {
      const res = await fetch(`/api/rides/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok) {
        setSavedRides((prev) => prev.filter((r) => r.id !== id));
      }
    } catch {
      // ignore
    }
  }

  // 4. Keyboard controls (W/S virtual power, Space brake, C camera, P pause, Escape closes modals)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowRiderModal(false);
        setShowWorkoutLibrary(false);
        setShowTrainingPlan(false);
        setFinishedSummary(null);
        return;
      }
      const target = e.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }
      if (e.key === ' ' && target instanceof HTMLButtonElement) return;
      if (e.key === 'w' || e.key === 'W' || e.key === 'ArrowUp') {
        setPowerW(useRideStore.getState().powerW + 25);
      } else if (e.key === 's' || e.key === 'S' || e.key === 'ArrowDown') {
        setPowerW(useRideStore.getState().powerW - 25);
      } else if (e.key === ' ') {
        e.preventDefault();
        sceneRef.current?.setBrake(0.75);
      } else if (e.key === 'c' || e.key === 'C') {
        const order: CameraMode[] = ['cockpit', 'chase', 'drone'];
        const curr = useRideStore.getState().cameraMode;
        const next = order[(order.indexOf(curr) + 1) % order.length]!;
        setCameraMode(next);
      } else if ((e.key === 'p' || e.key === 'P' || e.code === 'KeyP') && e.shiftKey) {
        e.preventDefault();
        setShowProfiler((prev) => !prev);
      } else if (e.key === 'p' || e.key === 'P') {
        setPaused(!useRideStore.getState().paused);
      } else if (e.key === '[') {
        shiftVirtualGear(-1);
        sceneRef.current?.triggerGearShiftAudio(-1);
      } else if (e.key === ']') {
        shiftVirtualGear(1);
        sceneRef.current?.triggerGearShiftAudio(1);
      } else if (e.key === 'd' || e.key === 'D') {
        ue5ClientRef.current?.sendCyclistAction('drink');
      } else if (e.key === 'v' || e.key === 'V') {
        ue5ClientRef.current?.sendCyclistAction('celebrate');
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ') {
        sceneRef.current?.setBrake(0);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [setCameraMode, setPaused, setPowerW, shiftVirtualGear]);

  async function fetchOsmBuildingsForRoute(routeId: string) {
    try {
      const res = await fetch(`/api/routes/${encodeURIComponent(routeId)}/buildings`);
      if (!res.ok) {
        sceneRef.current?.setOsmBuildings([]);
        return;
      }
      const data = (await res.json()) as { buildings: BuildingFootprint[] };
      if (useRideStore.getState().activeRoute?.id === routeId) {
        sceneRef.current?.setOsmBuildings(data.buildings ?? []);
      }
    } catch {
      if (useRideStore.getState().activeRoute?.id === routeId) {
        sceneRef.current?.setOsmBuildings([]);
      }
    }
  }

  async function fetchAndActivateRoute(id: string, opts?: { persist?: boolean }) {
    setLoadingRoute(true);
    setImportError(null);
    try {
      const res = await fetch(`/api/routes/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { route: RoutePackage };
      setActiveRoute(data.route);
      if (opts?.persist !== false) {
        saveLastRouteId(data.route.id);
      }
      sceneRef.current?.loadRoute(data.route);
      if (useRideStore.getState().paused && useRideStore.getState().powerW === 0) {
        setPaused(false);
      }
      void fetchOsmBuildingsForRoute(data.route.id);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to load route');
    } finally {
      setLoadingRoute(false);
    }
  }

  async function handleGpxUpload(file: File) {
    const MAX_GPX_BYTES = 25 * 1024 * 1024;
    if (file.size > MAX_GPX_BYTES) {
      setImportError('GPX file exceeds the 25 MB limit.');
      return;
    }
    setLoadingRoute(true);
    setImportError(null);
    try {
      const gpxXml = await file.text();
      const res = await fetch('/api/routes/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gpxXml,
          name: file.name.replace(/\.gpx$/i, ''),
          stationSpacingM: 10,
        }),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error ?? `Import failed (HTTP ${res.status})`);
      }
      const data = (await res.json()) as { route: RoutePackage };
      setActiveRoute(data.route);
      saveLastRouteId(data.route.id);
      sceneRef.current?.loadRoute(data.route);
      if (useRideStore.getState().paused && useRideStore.getState().powerW === 0) {
        setPaused(false);
      }
      void fetchOsmBuildingsForRoute(data.route.id);

      const listRes = await fetch('/api/routes');
      if (listRes.ok) {
        const listData = (await listRes.json()) as { routes: RouteSummaryItem[] };
        setRoutes(listData.routes);
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'GPX import failed');
    } finally {
      setLoadingRoute(false);
    }
  }

  async function handleFetchLiveWeather() {
    if (!activeRoute) return;
    const st = activeRoute.stations[0]!;
    setLiveWeatherStatus('Fetching live MeteoSwiss/Open-Meteo...');
    try {
      const res = await fetch(
        `/api/weather?lat=${st.lat.toFixed(4)}&lon=${st.lon.toFixed(4)}&elevation=${Math.round(st.elevationM)}`,
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        weather: WeatherState;
        source: string;
        cacheHit: boolean;
      };
      setWeather(data.weather);
      const compass = degToCompass(data.weather.windFromDeg);
      const hh = Math.floor(data.weather.timeOfDayHours);
      const mm = String(Math.floor((data.weather.timeOfDayHours % 1) * 60)).padStart(2, '0');
      setLiveWeatherStatus(
        `Live (${data.weather.temperatureC.toFixed(1)}°C · ${hh}:${mm} · ${Math.round(data.weather.windSpeedMs * 3.6)} km/h ${compass} · Snow >${Math.round(data.weather.freezingLevelM)}m)`,
      );
    } catch {
      setLiveWeatherStatus('Live weather unavailable — using preset');
    }
  }

  // Show live BLE watts/cadence directly whenever connected (no 80 ms lag or stationary masking)
  const displayedPowerW = Math.round(
    trainerConnecting
      ? 0
      : trainerConnected
        ? bleStatus.trainer.powerW
        : (telemetry?.powerW ?? powerW),
  );
  const displayedCadence = Math.round(
    trainerConnecting
      ? 0
      : trainerConnected
        ? bleStatus.trainer.cadenceRpm
        : (telemetry?.cadenceRpm ?? 0),
  );
  const displayedHr = telemetry?.heartRateBpm ?? bleStatus.hrm.bpm;

  const activeGear = VIRTUAL_GEAR_RATIOS[virtualGearIdx] ?? VIRTUAL_GEAR_RATIOS[7]!;

  const speedKmh = (telemetry?.speedMs ?? 0) * 3.6;
  const gradePct = (telemetry?.grade ?? 0) * 100;
  const elevationM = telemetry?.elevationM ?? activeRoute?.originLV95.elevation ?? 0;
  const distKm = (telemetry?.distanceM ?? 0) / 1000;
  const headwindKmh = (telemetry?.headwindMs ?? 0) * 3.6;
  const airDensity = telemetry?.airDensityKgM3 ?? 1.225;
  const rideAverages = sceneRef.current?.getRideAverages() ?? {
    movingSec: 0,
    avgPowerW: null,
    avgCadenceRpm: null,
    avgHeartRateBpm: null,
    avgSpeedKmh: null,
  };
  const ghostGap = effectiveShowPrGhost ? (sceneRef.current?.getGhostGap() ?? null) : null;
  const ghostDistanceM = effectiveShowPrGhost
    ? (sceneRef.current?.getGhostState().distanceM ?? null)
    : null;

  const activeRouteSummary: RouteSummaryItem | null = useMemo(() => {
    if (activeRoute) {
      const matched = routes.find((r) => r.id === activeRoute.id);
      if (matched) return matched;
      let totalAscentM = 0;
      let maxElevationM = 0;
      for (let i = 0; i < activeRoute.stations.length; i++) {
        const ele = activeRoute.stations[i]!.elevationM;
        if (ele > maxElevationM) maxElevationM = ele;
        if (i > 0) {
          const diff = ele - activeRoute.stations[i - 1]!.elevationM;
          if (diff > 0) totalAscentM += diff;
        }
      }
      return {
        id: activeRoute.id,
        name: activeRoute.name,
        region: null,
        isBundled: false,
        totalDistanceM: activeRoute.totalDistanceM,
        totalAscentM,
        maxElevationM,
      };
    }
    return routes[0] ?? null;
  }, [activeRoute, routes]);

  const openTechnicalOverview = () => {
    window.open(
      '/technical-overview.html',
      'alpenride-tech',
      'noopener,noreferrer,width=1140,height=840',
    );
  };

  return (
    <div className="viewport-root">
      <div ref={containerRef} className="canvas-container" />
      {renderEngine === 'ue5' && (
        <Ue5StreamViewport
          stream={ue5MediaStream}
          stats={ue5Stats}
          onReconnect={() => ue5ClientRef.current?.reconnectStream()}
          onSwitchToWebGpu={() => setRenderEngine('webgpu')}
        />
      )}

      {/* Top Left: Swiss Brand & Live Cycling Computer Telemetry */}
      <div className="hud-top-left glass-panel">
        <div className="brand-row">
          <span className="swiss-badge">+</span>
          <div>
            <div className="brand-title">ALPENRIDE</div>
            <div className="brand-sub">
              {trainerConnected
                ? `Tacx Live (${bleStatus.trainer.protocol.toUpperCase()})`
                : 'swisstopo 3D · 60 Hz Physics'}
            </div>
          </div>
          <button
            type="button"
            className="perf-pill perf-pill-btn"
            onClick={() => setShowProfiler((prev) => !prev)}
            title="Click or press Shift+P to toggle Performance Profiler"
          >
            {renderEngine === 'ue5'
              ? ue5Stats.webrtcState === 'connected'
                ? `UE5 RTX · ${ue5Stats.videoWidth > 0 ? `${ue5Stats.videoWidth}×${ue5Stats.videoHeight}` : ''}${ue5Stats.codecName ? ` ${ue5Stats.codecName}` : ''}${ue5Stats.videoWidth > 0 || ue5Stats.codecName ? ' · ' : ''}${ue5Stats.fps} FPS · ${ue5Stats.bitrateMbps.toFixed(1)} Mbps · ${ue5Stats.rttMs} ms`
                : `UE5 RTX · ${ue5Stats.ue5StreamerConnected ? ue5Stats.webrtcState : 'waiting'}`
              : `${rendererBackend} · ${fps} FPS · ${drawCalls} DC · T:${terrain.nearLoaded + terrain.farLoaded} · ${
                  buildings.source === 'swiss3d' ? `B3D:${buildings.count}` : `B:${buildings.count}`
                }`}
          </button>
        </div>

        {showProfiler && (
          <div className="gpu-profiler-panel">
            <div className="gpu-profiler-header">
              <span>GPU DIAGNOSTICS ({rendererBackend})</span>
              <span>{graphicsQuality.toUpperCase()} · Shift+P</span>
            </div>
            <div className="gpu-profiler-grid">
              <div className="gpu-stat">
                <span>Frame</span>
                <strong>{gpu.frameTimeMs.toFixed(1)} ms ({fps} FPS)</strong>
              </div>
              <div className="gpu-stat">
                <span>Draw / Tris</span>
                <strong>{drawCalls} DC · {(gpu.triangles / 1000).toFixed(0)}k</strong>
              </div>
              <div className="gpu-stat">
                <span>Compute</span>
                <strong>
                  {gpu.computeGrassActive
                    ? `${gpu.computeCalls} pass · ${(gpu.grassInstances / 1000).toFixed(1)}k grass · ${(gpu.forestTrees / 1000).toFixed(1)}k trees`
                    : `CPU fallback · ${gpu.grassInstances.toLocaleString()} grass`}
                </strong>
              </div>
              <div className="gpu-stat">
                <span>Memory</span>
                <strong>{gpu.geometries} geom · {gpu.textures} tex</strong>
              </div>
              <div className="gpu-stat">
                <span>Terrain</span>
                <strong>{terrain.nearLoaded} near · {terrain.farLoaded} far</strong>
              </div>
              <div className="gpu-stat">
                <span>3D Bldgs</span>
                <strong>{buildings.count} tiles · {gpu.buildingMeshes} meshes</strong>
              </div>
            </div>
          </div>
        )}

        <div className="metrics-grid metrics-grid-4">
          <div className="metric-card accent">
            <div className="metric-label">
              {trainerConnected ? 'LIVE PWR' : 'POWER'}
            </div>
            <div className="metric-value">
              {displayedPowerW}
              <span className="metric-unit">W</span>
            </div>
            <div className="metric-sub">
              {(displayedPowerW / Math.max(35, riderProfile.weightKg)).toFixed(2)} W/kg
            </div>
            <div className="metric-avg" title="Moving average power for this ride">
              <span className="metric-avg-label">AVG</span>
              <strong>{rideAverages.avgPowerW !== null ? Math.round(rideAverages.avgPowerW) : '--'}</strong>
              {rideAverages.avgPowerW !== null && <span className="metric-avg-unit">W</span>}
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-label">CADENCE</div>
            <div className="metric-value">
              {displayedCadence}
              <span className="metric-unit">rpm</span>
            </div>
            <div className="metric-sub">Gear {activeGear.label}</div>
            <div className="metric-avg" title="Average pedaling cadence for this ride">
              <span className="metric-avg-label">AVG</span>
              <strong>
                {rideAverages.avgCadenceRpm !== null ? Math.round(rideAverages.avgCadenceRpm) : '--'}
              </strong>
              {rideAverages.avgCadenceRpm !== null && <span className="metric-avg-unit">rpm</span>}
            </div>
          </div>

          <div className="metric-card">
            <div className="metric-label">SPEED</div>
            <div className="metric-value">
              {speedKmh.toFixed(1)}
              <span className="metric-unit">km/h</span>
            </div>
            <div className="metric-sub">
              {telemetry?.isCornerBraking
                ? 'Corner Assist'
                : telemetry?.posture.replace('_', ' ') ?? 'hoods'}
            </div>
            <div className="metric-avg" title="Moving average speed for this ride">
              <span className="metric-avg-label">AVG</span>
              <strong>
                {rideAverages.avgSpeedKmh !== null ? rideAverages.avgSpeedKmh.toFixed(1) : '--'}
              </strong>
              {rideAverages.avgSpeedKmh !== null && <span className="metric-avg-unit">km/h</span>}
            </div>
          </div>

          <div
            className={`metric-card ${hrmConnected ? 'hr-live' : 'hr-clickable'}`}
            role={!hrmConnected && bleStatus.supported ? 'button' : undefined}
            tabIndex={!hrmConnected && bleStatus.supported ? 0 : undefined}
            onClick={() => {
              if (!hrmConnected && bleStatus.supported) void bleManager.connectHrm();
            }}
            onKeyDown={(e) => {
              if (!hrmConnected && bleStatus.supported && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                void bleManager.connectHrm();
              }
            }}
            title={hrmConnected ? `${bleStatus.hrm.deviceName ?? 'HRM'}` : 'Click to pair BLE Heart Rate Monitor'}
          >
            <div className="metric-label">
              <span className={hrmConnected ? 'heart-dot pulsing' : 'heart-dot'}>♥</span> HR
            </div>
            <div className="metric-value" style={{ color: hrZoneColor(displayedHr, riderProfile) }}>
              {displayedHr !== null && displayedHr > 0 ? displayedHr : '--'}
              <span className="metric-unit">bpm</span>
            </div>
            <div className="metric-sub">
              {hrmConnected
                ? bleStatus.hrm.batteryPct !== null
                  ? `Bat ${bleStatus.hrm.batteryPct}%`
                  : 'Connected'
                : 'Click to pair'}
            </div>
            <div className="metric-avg" title="Moving average heart rate for this ride">
              <span className="metric-avg-label">AVG</span>
              <strong>
                {rideAverages.avgHeartRateBpm !== null ? Math.round(rideAverages.avgHeartRateBpm) : '--'}
              </strong>
              {rideAverages.avgHeartRateBpm !== null && <span className="metric-avg-unit">bpm</span>}
            </div>
          </div>
        </div>

        <div className="metrics-grid metrics-grid-3 metrics-grid-secondary">
          <div className="metric-card metric-card-secondary">
            <div className="metric-label">TIME</div>
            <div className="metric-value metric-value-secondary">
              {formatDuration(totalElapsedSec)}
            </div>
            <div className="metric-sub">
              {totalElapsedSec - recordingElapsedSec >= 2
                ? `Mov ${formatDuration(recordingElapsedSec)}`
                : isRecording
                  ? paused || autoPaused
                    ? 'Paused'
                    : 'Total elapsed'
                  : totalElapsedSec > 0
                    ? 'Finished'
                    : 'Total · Ready'}
            </div>
          </div>

          <div className="metric-card metric-card-secondary">
            <div className="metric-label">GRADE</div>
            <div
              className="metric-value metric-value-secondary"
              style={{ color: gradePct >= 8 ? '#fb7185' : gradePct < -1 ? '#38bdf8' : '#f8fafc' }}
            >
              {gradePct >= 0 ? '+' : ''}
              {gradePct.toFixed(1)}
              <span className="metric-unit">%</span>
            </div>
            <div className="metric-sub">{Math.round(elevationM)} m ü. M.</div>
          </div>

          <div className="metric-card metric-card-secondary">
            <div className="metric-label">DIST</div>
            <div className="metric-value metric-value-secondary">
              {distKm.toFixed(2)}
              <span className="metric-unit">km</span>
            </div>
            <div className="metric-sub">
              Wind {headwindKmh >= 0 ? '+' : ''}
              {headwindKmh.toFixed(0)} · ρ {airDensity.toFixed(2)}
            </div>
          </div>
        </div>

        {showPrGhost && !isWorkoutActive && (
          ghostGap !== null ? (() => {
            const norm = Math.tanh(ghostGap.deltaM / 120);
            const markerPct = 50 + norm * 48;
            const fillLeftPct = norm >= 0 ? 50 : markerPct;
            const fillWidthPct = Math.abs(markerPct - 50);
            const showTime = ghostGap.deltaSec !== null && Math.round(Math.abs(ghostGap.deltaSec)) > 0;
            const gapLabel =
              ghostGap.status === 'even'
                ? 'EVEN · 0 m'
                : ghostGap.status === 'ahead'
                  ? `+${formatGhostDistance(ghostGap.deltaM)}${showTime ? ` · ${formatGapSeconds(ghostGap.deltaSec!)}` : ''} ahead`
                  : `−${formatGhostDistance(ghostGap.deltaM)}${showTime ? ` · ${formatGapSeconds(ghostGap.deltaSec!)}` : ''} behind`;
            return (
              <div
                className={`ghost-delta-bar ${ghostGap.status}`}
                title={
                  ghostGap.ghostFinished
                    ? `Past PR ride end (${(ghostGap.ghostTotalDistanceM / 1000).toFixed(2)} km)`
                    : activePrRide
                      ? `Comparing against fastest PR ride (${(activePrMovingStats?.avgSpeedKmh ?? activePrRide.avgSpeedKmh).toFixed(1)} km/h · ${formatDuration(activePrMovingStats?.durationSec ?? activePrRide.durationSec)} moving)`
                      : 'Comparing against fastest PR ride on this route'
                }
              >
                <div className="ghost-delta-left">
                  <span className="ghost-dot" />
                  <span className="ghost-delta-title">PR GHOST</span>
                  {activePrRide && (
                    <span className="ghost-delta-ref">
                      {(activePrMovingStats?.avgSpeedKmh ?? activePrRide.avgSpeedKmh).toFixed(1)} km/h
                    </span>
                  )}
                </div>
                <div className="ghost-gap-track" aria-hidden="true">
                  <span className="ghost-gap-center" />
                  <span
                    className="ghost-gap-fill"
                    style={{ left: `${fillLeftPct}%`, width: `${fillWidthPct}%` }}
                  />
                  <span className="ghost-gap-marker" style={{ left: `${markerPct}%` }} />
                </div>
                <div className="ghost-delta-value">
                  {gapLabel}
                  {ghostGap.ghostFinished && <span className="ghost-delta-ref"> · PR end</span>}
                </div>
              </div>
            );
          })() : (
            <div className="ghost-delta-bar empty">
              <div className="ghost-delta-left">
                <span className="ghost-dot" />
                <span className="ghost-delta-title">PR GHOST</span>
              </div>
              <div className="ghost-delta-ref">
                {activePrRide ? 'Loading PR ride...' : 'No saved PR on this route yet'}
              </div>
            </div>
          )
        )}

        {telemetry && (
          <div className="surface-strip">
            {paused ? (
              <span className="chip chip-paused">
                PAUSED · Press P to resume
                {trainerConnected && bleStatus.trainer.powerW > 0
                  ? ` (Tacx ${bleStatus.trainer.powerW} W)`
                  : ''}
              </span>
            ) : autoPaused ? (
              <span className="chip chip-paused">
                {trainerConnecting
                  ? `AUTO-PAUSED · Tacx ${bleStatus.trainer.state}...`
                  : trainerConnected
                    ? bleStatus.trainer.packetCount === 0
                      ? `AUTO-PAUSED · ${bleStatus.trainer.deviceName ?? 'Trainer'} 0 pkts (pedal to wake / reconnect)`
                      : `AUTO-PAUSED · Pedal ${bleStatus.trainer.deviceName ?? 'Trainer'} (> 0 W)`
                    : 'AUTO-PAUSED · Connect trainer or press W'}
              </span>
            ) : null}
            <span className={`chip chip-${telemetry.surface}`}>
              Surface: {telemetry.surface.toUpperCase()}
              {telemetry.surface !== 'asphalt' && trainerConnected && bleStatus.trainer.roadFeelEnabled
                ? ' · NEO Road Feel Active'
                : ''}
            </span>
            {telemetry.structure !== 'normal' && (
              <span className="chip chip-structure">{telemetry.structure.toUpperCase()}</span>
            )}
            <button
              type="button"
              className="chip chip-clickable"
              onClick={() => setShowRiderModal(true)}
              title="Configure persistent Rider Weight, Height, Bike Weight & FTP"
            >
              Rider: {riderProfile.weightKg} kg · {riderProfile.heightCm} cm
            </button>
            <span className="chip chip-gear" title="Use [ and ] keys to shift virtual gears">
              Gear: {activeGear.label}
            </span>
            {ergMode && (
              <span className="chip chip-erg">ERG: {ergTargetW} W</span>
            )}
            {trainerConnected && !ergMode && (
              <span className="chip chip-ble">
                Trainer Sim: {bleStatus.trainer.lastSentGradePct >= 0 ? '+' : ''}
                {bleStatus.trainer.lastSentGradePct.toFixed(1)}%
              </span>
            )}
          </div>
        )}
      </div>

      {/* Top Right: Collapsible BLE Devices, Route, GPX & Weather Drawer */}
      <div className="hud-top-right">
        <div className="hud-top-right-actions">
          <button
            type="button"
            className="drawer-toggle drawer-toggle-subtle glass-panel"
            onClick={() => setShowLanding(true)}
            title="Show welcome landing screen"
          >
            Home
          </button>
          <button
            type="button"
            className="drawer-toggle drawer-toggle-tech glass-panel"
            onClick={openTechnicalOverview}
            title="Open technical architecture & engineering overview in a new HTML window"
          >
            Tech Info
          </button>
          <button
            type="button"
            className="drawer-toggle glass-panel"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen((v) => !v)}
          >
            {drawerOpen ? 'Hide Controls' : 'Sensors & Routes'}
          </button>
        </div>

        {drawerOpen && (
          <div className="control-drawer glass-panel">
            {/* Pinned Session Quick Bar — always 1 click away regardless of active tab */}
            <div className="exercise-bar">
              <button
                type="button"
                className="btn-start"
                disabled={!activeRoute || isRecording || savingRide}
                onClick={handleStartRecording}
              >
                <span className="rec-dot" />
                {isRecording
                  ? paused
                    ? `Paused ${formatDuration(recordingElapsedSec)}`
                    : autoPaused
                      ? `${recordingElapsedSec > 0 ? 'Paused' : 'Waiting'} ${formatDuration(recordingElapsedSec)} (0 W)`
                      : `Riding ${formatDuration(recordingElapsedSec)}`
                  : 'Start Exercise'}
              </button>
              <button
                type="button"
                className={isRecording ? 'btn-finish active' : 'btn-finish'}
                disabled={!isRecording || savingRide}
                onClick={() => void handleFinishExercise()}
              >
                {savingRide ? 'Exporting...' : 'Finish & .FIT'}
              </button>
            </div>

            <div className="row-actions">
              <button className="btn-secondary" onClick={() => setPaused(!paused)}>
                {paused ? 'Resume (P)' : 'Pause (P)'}
              </button>
              <button
                className={audioEnabled ? 'btn-secondary btn-active' : 'btn-secondary'}
                onClick={() => setAudioEnabled((a) => !a)}
              >
                {audioEnabled ? 'Audio: On' : 'Audio: Off'}
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setShowRiderModal(true)}
                title="Open Athlete Physiology & Swiss Rider Studio"
              >
                Rider Studio
              </button>
            </div>

            {isRecording && (
              <div className="hint-text">
                Recording: {formatDuration(recordingElapsedSec)} · {(recordingDistM / 1000).toFixed(2)} km
              </div>
            )}
            {recoverableRide && !isRecording && (
              <div className="ride-recorder-bar">
                <button
                  className="btn-secondary"
                  style={{ flex: 1, fontSize: 11 }}
                  disabled={savingRide}
                  onClick={() => void saveRidePayload(recoverableRide, true)}
                >
                  Recover Unsaved Ride ({recoverableRide.samples.length}s)
                </button>
                <button
                  className="btn-ride-del"
                  title="Discard unsaved checkpoint"
                  onClick={() => {
                    void clearRideCheckpoint();
                    setRecoverableRide(null);
                  }}
                >
                  ×
                </button>
              </div>
            )}
            {rideStatusMsg && <div className="hint-text">{rideStatusMsg}</div>}

            {/* Clean 4-Tab Organizer: Ride | Sensors | World | System */}
            <div className="drawer-tabs" role="tablist" aria-label="Control sections">
              {(
                [
                  { id: 'ride', label: 'Ride' },
                  { id: 'sensors', label: 'Sensors', ok: trainerConnected || hrmConnected },
                  { id: 'world', label: 'World' },
                  { id: 'system', label: 'System' },
                ] as Array<{ id: 'ride' | 'sensors' | 'world' | 'system'; label: string; ok?: boolean }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === tab.id}
                  className={drawerTab === tab.id ? 'drawer-tab-btn active' : 'drawer-tab-btn'}
                  onClick={() => setDrawerTab(tab.id)}
                >
                  {tab.ok && <span className="drawer-tab-dot" />}
                  <span>{tab.label}</span>
                </button>
              ))}
            </div>

            {/* Hidden GPX file input shared across tabs */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".gpx"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleGpxUpload(file);
                e.target.value = '';
              }}
            />

            {/* TAB 1: RIDE — Route, Camera, Gears/ERG & Training */}
            {drawerTab === 'ride' && (
              <>
                <div className="drawer-group">
                  <div className="section-title">Swiss Pass / Route</div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <select
                      className="control-select"
                      style={{ flex: 1, minWidth: 0 }}
                      value={activeRoute?.id ?? ''}
                      disabled={loadingRoute}
                      onChange={(e) => void fetchAndActivateRoute(e.target.value)}
                    >
                      {routes.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} ({(r.totalDistanceM / 1000).toFixed(1)} km)
                        </option>
                      ))}
                    </select>
                    <button
                      className="btn-secondary"
                      style={{ whiteSpace: 'nowrap', fontSize: 11, padding: '6px 9px' }}
                      disabled={loadingRoute}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {loadingRoute ? '...' : '+ .GPX'}
                    </button>
                  </div>
                  {importError && <div className="error-text">{importError}</div>}
                </div>

                <div className="drawer-group">
                  <div className="section-title">Camera (C) &amp; Cockpit</div>
                  <div className="segmented">
                    {(['cockpit', 'chase', 'drone'] as CameraMode[]).map((m) => (
                      <button
                        key={m}
                        className={cameraMode === m ? 'seg-btn active' : 'seg-btn'}
                        onClick={() => setCameraMode(m)}
                      >
                        {m === 'cockpit' ? '1st Person' : m === 'chase' ? 'Chase' : 'Drone'}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className={
                      cameraMode === 'cockpit' && showCockpit
                        ? 'btn-secondary btn-active'
                        : 'btn-secondary'
                    }
                    style={{ width: '100%', fontSize: 11, padding: '6px 10px' }}
                    onClick={() => {
                      if (cameraMode !== 'cockpit') {
                        setCameraMode('cockpit');
                        setShowCockpit(true);
                      } else {
                        setShowCockpit(!showCockpit);
                      }
                    }}
                  >
                    {cameraMode === 'cockpit' && showCockpit
                      ? 'Handlebar Cockpit: On (GPS Head-Unit)'
                      : 'Handlebar Cockpit: Off'}
                  </button>
                </div>

                <div className="drawer-group">
                  <div className="section-title">ERG &amp; Virtual Gears ([ / ])</div>
                  <div className="gear-bar">
                    <button
                      type="button"
                      className={ergMode ? 'btn-secondary btn-active' : 'btn-secondary'}
                      style={{ fontSize: 11, padding: '5px 8px' }}
                      onClick={() => setErgMode(!ergMode)}
                      title="Toggle FTMS ERG constant wattage mode (OpCode 0x05)"
                    >
                      {ergMode ? 'ERG: On' : 'ERG: Off'}
                    </button>
                    <button
                      type="button"
                      className="gear-btn"
                      onClick={() => {
                        shiftVirtualGear(-1);
                        sceneRef.current?.triggerGearShiftAudio(-1);
                      }}
                      disabled={virtualGearIdx <= 0}
                      title="Easier gear ([)"
                    >
                      −
                    </button>
                    <span className="gear-readout">
                      {activeGear.label} ({activeGear.ratio.toFixed(2)}×)
                    </span>
                    <button
                      type="button"
                      className="gear-btn"
                      onClick={() => {
                        shiftVirtualGear(1);
                        sceneRef.current?.triggerGearShiftAudio(1);
                      }}
                      disabled={virtualGearIdx >= VIRTUAL_GEAR_RATIOS.length - 1}
                      title="Harder gear (])"
                    >
                      +
                    </button>
                  </div>
                  {ergMode ? (
                    <div className="slider-row">
                      <span className="mini-label">ERG</span>
                      <input
                        type="range"
                        min={50}
                        max={600}
                        step={5}
                        value={ergTargetW}
                        onChange={(e) => setErgTargetW(Number(e.target.value))}
                      />
                      <span
                        className="slider-val"
                        title={
                          !trainerConnected && !trainerConnecting && powerW === 0
                            ? 'Connect Tacx or press W to start pedaling in virtual ERG mode'
                            : undefined
                        }
                      >
                        {!trainerConnected && !trainerConnecting && powerW === 0
                          ? `${ergTargetW} W (idle)`
                          : `${ergTargetW} W`}
                      </span>
                    </div>
                  ) : (
                    !trainerConnected && !trainerConnecting && (
                      <div className="slider-row">
                        <span className="mini-label">Power</span>
                        <input
                          type="range"
                          min={0}
                          max={600}
                          step={5}
                          value={powerW}
                          onChange={(e) => setPowerW(Number(e.target.value))}
                        />
                        <span className="slider-val">{powerW} W</span>
                      </div>
                    )
                  )}
                </div>

                <div className="drawer-group">
                  <div className="section-title">Training, Workouts &amp; Strava</div>
                  <div className="exercise-bar">
                    <button
                      type="button"
                      className="btn-primary"
                      style={{ fontSize: 11, padding: '7px 8px' }}
                      onClick={() => setShowWorkoutLibrary(true)}
                    >
                      Workouts (.zwo)
                    </button>
                    <button
                      type="button"
                      className="btn-analyze"
                      style={{ fontSize: 11, padding: '7px 8px' }}
                      onClick={() => {
                        setTrainingPlanTab('analytics');
                        setShowTrainingPlan(true);
                      }}
                    >
                      Fitness Analysis
                    </button>
                  </div>
                  <div className="exercise-bar">
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ fontSize: 11, padding: '7px 8px' }}
                      onClick={() => {
                        setTrainingPlanTab('builder');
                        setShowTrainingPlan(true);
                      }}
                    >
                      Training Plan
                    </button>
                    <button
                      type="button"
                      className={stravaStatus?.connected ? 'btn-strava-connected' : 'btn-strava-outline'}
                      onClick={() => {
                        setTrainingPlanTab('strava');
                        setShowTrainingPlan(true);
                      }}
                    >
                      {stravaStatus?.connected
                        ? `Strava (${stravaStatus.syncedRideCount})`
                        : 'Strava Connect'}
                    </button>
                  </div>

                  {savedRides.length > 0 && (
                    <>
                      <button
                        type="button"
                        className="btn-secondary"
                        style={{ width: '100%', fontSize: 11, padding: '5px 8px', textAlign: 'left' }}
                        onClick={() => setShowSavedRides((v) => !v)}
                      >
                        {showSavedRides ? '▾' : '▸'} Recent Rides ({savedRides.length}) — .FIT / .GPX
                      </button>
                      {showSavedRides && (
                        <div className="saved-rides-list">
                          {savedRides.slice(0, 6).map((r) => (
                            <div key={r.id} className="saved-ride-row">
                              <div className="saved-ride-meta">
                                <div className="saved-ride-name" title={r.routeName}>
                                  {r.routeName}
                                </div>
                                <div className="saved-ride-stats">
                                  {(r.totalDistanceM / 1000).toFixed(2)} km · {formatDuration(r.durationSec)} ·{' '}
                                  {Math.round(r.avgPowerW)} W
                                </div>
                              </div>
                              <div className="saved-ride-actions">
                                <a
                                  className="export-pill fit"
                                  href={`/api/rides/${encodeURIComponent(r.id)}/export.fit`}
                                  download
                                  title="Download Garmin / Strava binary .FIT"
                                >
                                  .FIT
                                </a>
                                <a
                                  className="export-pill"
                                  href={`/api/rides/${encodeURIComponent(r.id)}/export.gpx`}
                                  download
                                  title="Download GPX 1.1 with HR/Power/Cadence"
                                >
                                  .GPX
                                </a>
                                <button
                                  className="btn-ride-del"
                                  title="Delete ride"
                                  onClick={() => void handleDeleteSavedRide(r.id)}
                                >
                                  ×
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </>
            )}

            {/* TAB 2: SENSORS — Bluetooth Smart Trainer & Heart Rate Monitor */}
            {drawerTab === 'sensors' && (
              <div className="drawer-group">
                <div className="section-title">Bluetooth Sensors (Web BLE)</div>
                {!bleStatus.supported && (
                  <div className="error-text">
                    Web Bluetooth requires Chrome, Edge, or Brave on desktop/Android.
                  </div>
                )}

                <div className="ble-device-row">
                  <div className="ble-info">
                    <span
                      className={`ble-dot ${
                        trainerConnected
                          ? 'ok'
                          : bleStatus.trainer.state === 'reconnecting'
                            ? 'warn'
                            : bleStatus.trainer.state === 'error'
                              ? 'err'
                              : ''
                      }`}
                    />
                    <div>
                      <div className="ble-name">
                        {bleStatus.trainer.deviceName ?? 'Tacx NEO Bike / Trainer'}
                      </div>
                      <div
                        className="ble-sub"
                        title={
                          trainerConnected
                            ? `Channels: ${bleStatus.trainer.channels.join(', ')} | Packets: ${bleStatus.trainer.packetCount} | Ctrl: ${bleStatus.trainer.controlPointOk ? 'OK' : 'Read-only'} | Last: ${bleStatus.trainer.lastRawHex ?? 'none'}`
                            : undefined
                        }
                      >
                        {trainerConnected
                          ? bleStatus.trainer.packetCount === 0
                            ? `${bleStatus.trainer.channels.join('+') || bleStatus.trainer.protocol.toUpperCase()} · 0 pkts (pedal to wake)`
                            : `${bleStatus.trainer.powerW} W · ${Math.round(bleStatus.trainer.cadenceRpm)} rpm · ${bleStatus.trainer.activeTelemetrySource.toUpperCase()} (${bleStatus.trainer.packetCount} pkts)${paused ? ' · PAUSED' : ''}`
                          : bleStatus.trainer.state === 'idle'
                            ? 'Not connected (Virtual mode)'
                            : trainerConnecting
                              ? `${bleStatus.trainer.state} — waiting for Tacx (0 W)`
                              : bleStatus.trainer.state}
                      </div>
                      {(trainerConnected || bleStatus.trainer.state === 'error') &&
                        (() => {
                          const d = bleManager.getChannelDebug();
                          const fmt = (
                            label: string,
                            s: { raw: number; w: number | null },
                            err?: string,
                          ) =>
                            err
                              ? `${label}:ERR`
                              : s.raw > 0
                                ? `${label}:${s.w ?? '-'}W(${s.raw})`
                                : `${label}:0`;
                          const parts = [
                            fmt('CPS', d.cps, d.errs.cps),
                            fmt('FTMS', d.ftms, d.errs.ftms),
                            fmt('FE-C', d.fec, d.errs.fec),
                          ];
                          if (d.ctrlResp) parts.push(`ctrl:${d.ctrlResp}`);
                          else if (d.errs.ctrl) parts.push('ctrl:ERR');
                          return (
                            <div
                              className="ble-sub"
                              style={{
                                fontSize: 10,
                                opacity: 0.78,
                                fontFamily: 'ui-monospace, Consolas, monospace',
                                wordBreak: 'break-word',
                              }}
                              title={JSON.stringify(d)}
                            >
                              {parts.join(' · ')}
                            </div>
                          );
                        })()}
                    </div>
                  </div>
                  {trainerConnected ? (
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button
                        className="btn-secondary"
                        style={{ padding: '4px 7px', fontSize: 10 }}
                        title="Reset GATT and re-subscribe BLE notifications without re-picking trainer"
                        onClick={() => {
                          setPowerW(0);
                          sceneRef.current?.stopMotion();
                          void bleManager.reconnectTrainer();
                        }}
                      >
                        Re-sync
                      </button>
                      <button
                        className="btn-ble-disconnect"
                        onClick={() => {
                          setPowerW(0);
                          sceneRef.current?.stopMotion();
                          bleManager.disconnectTrainer();
                        }}
                      >
                        Disconnect
                      </button>
                    </div>
                  ) : bleStatus.trainer.state === 'connecting' ||
                    bleStatus.trainer.state === 'negotiating' ? (
                    <button
                      className="btn-ble-disconnect"
                      onClick={() => bleManager.disconnectTrainer()}
                      title="Cancel stuck BLE handshake and try again"
                    >
                      Cancel
                    </button>
                  ) : (
                    <button
                      className="btn-ble-connect"
                      disabled={!bleStatus.supported || bleStatus.trainer.state === 'scanning'}
                      onClick={() => {
                        setPowerW(0);
                        sceneRef.current?.stopMotion();
                        void bleManager.connectTrainer();
                      }}
                    >
                      {bleStatus.trainer.state === 'scanning' ? 'Pairing...' : 'Connect'}
                    </button>
                  )}
                </div>
                {bleStatus.trainer.error && (
                  <div className="error-text">{bleStatus.trainer.error}</div>
                )}

                <div className="ble-device-row">
                  <div className="ble-info">
                    <span
                      className={`ble-dot ${
                        hrmConnected
                          ? 'ok'
                          : bleStatus.hrm.state === 'connecting' ||
                              bleStatus.hrm.state === 'negotiating' ||
                              bleStatus.hrm.state === 'reconnecting'
                            ? 'warn'
                            : bleStatus.hrm.state === 'error'
                              ? 'err'
                              : ''
                      }`}
                    />
                    <div>
                      <div className="ble-name">
                        {bleStatus.hrm.deviceName ?? 'Heart Rate Monitor'}
                      </div>
                      <div className="ble-sub">
                        {hrmConnected
                          ? bleStatus.hrm.bpm === null && !bleStatus.hrm.sensorContactDetected
                            ? 'Moisten strap / check skin contact'
                            : `${bleStatus.hrm.bpm ?? '--'} bpm${
                                bleStatus.hrm.batteryPct !== null
                                  ? ` · ${bleStatus.hrm.batteryPct}% bat`
                                  : ''
                              }`
                          : bleStatus.hrm.state === 'idle'
                            ? 'Garmin HRM-Pro+ / BLE 0x180D'
                            : bleStatus.hrm.state === 'connecting' ||
                                bleStatus.hrm.state === 'negotiating' ||
                                bleStatus.hrm.state === 'reconnecting'
                              ? `${bleStatus.hrm.state} — waiting for HRM`
                              : bleStatus.hrm.state}
                      </div>
                    </div>
                  </div>
                  {hrmConnected ? (
                    <button className="btn-ble-disconnect" onClick={() => bleManager.disconnectHrm()}>
                      Disconnect
                    </button>
                  ) : bleStatus.hrm.state === 'connecting' ||
                    bleStatus.hrm.state === 'negotiating' ||
                    bleStatus.hrm.state === 'reconnecting' ? (
                    <button
                      className="btn-ble-disconnect"
                      onClick={() => bleManager.disconnectHrm()}
                      title="Cancel stuck HRM BLE handshake and try again"
                    >
                      Cancel
                    </button>
                  ) : (
                    <button
                      className="btn-ble-connect"
                      disabled={!bleStatus.supported || bleStatus.hrm.state === 'scanning'}
                      onClick={() => void bleManager.connectHrm()}
                    >
                      {bleStatus.hrm.state === 'scanning' ? 'Pairing...' : 'Connect'}
                    </button>
                  )}
                </div>
                {bleStatus.hrm.error && <div className="error-text">{bleStatus.hrm.error}</div>}

                {trainerConnected && (
                  <div className="trainer-opts">
                    <div className="slider-row">
                      <span className="mini-label">Grade Scale</span>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={Math.round(trainerDifficulty * 100)}
                        onChange={(e) => setTrainerDifficulty(Number(e.target.value) / 100)}
                      />
                      <span className="slider-val">{Math.round(trainerDifficulty * 100)}%</span>
                    </div>
                    <label className="checkbox-row">
                      <input
                        type="checkbox"
                        checked={bleStatus.trainer.roadFeelEnabled}
                        onChange={(e) => bleManager.setRoadFeelEnabled(e.target.checked)}
                      />
                      <span>Tacx NEO Road Feel (Cobbles / Gravel / Bridges)</span>
                    </label>
                  </div>
                )}

                <div className="hint-text" style={{ marginTop: 2 }}>
                  Tip: Close the Garmin/Tacx phone app &amp; enable Open Bluetooth if the bike isn&apos;t listed.
                </div>
              </div>
            )}

            {/* TAB 3: WORLD — Weather, Sun/Wind & Living Swiss World Entities */}
            {drawerTab === 'world' && (
              <>
                <div className="drawer-group">
                  <div className="section-title">
                    Weather &amp; Time of Day{conditionsAffectSpeed ? '' : ' (Visual Only)'}
                  </div>
                  <div className="preset-grid">
                    {PRESET_LABELS.map((p) => (
                      <button
                        key={p.key}
                        className={weather.preset === p.key ? 'preset-btn active' : 'preset-btn'}
                        onClick={() => {
                          setLiveWeatherStatus(null);
                          selectWeatherPreset(p.key);
                        }}
                      >
                        {p.label}
                      </button>
                    ))}
                    <button
                      className={weather.preset === 'live' ? 'preset-btn active' : 'preset-btn'}
                      onClick={() => void handleFetchLiveWeather()}
                    >
                      Live Swiss
                    </button>
                  </div>
                  {liveWeatherStatus && <div className="hint-text">{liveWeatherStatus}</div>}

                  <div className="slider-row" style={{ marginTop: 4 }}>
                    <span className="mini-label">Sun</span>
                    <input
                      type="range"
                      min={0}
                      max={23.75}
                      step={0.25}
                      value={weather.timeOfDayHours}
                      onChange={(e) =>
                        setWeather({ ...weather, timeOfDayHours: Number(e.target.value) })
                      }
                    />
                    <span className="slider-val">
                      {Math.floor(weather.timeOfDayHours)}:
                      {String(Math.round((weather.timeOfDayHours % 1) * 60) % 60).padStart(2, '0')}
                    </span>
                  </div>

                  <div className="slider-row">
                    <span className="mini-label">Wind</span>
                    <input
                      type="range"
                      min={0}
                      max={25}
                      step={0.5}
                      value={weather.windSpeedMs}
                      onChange={(e) =>
                        setWeather({ ...weather, windSpeedMs: Number(e.target.value) })
                      }
                    />
                    <span className="slider-val">
                      {Math.round(weather.windSpeedMs * 3.6)} km/h
                    </span>
                  </div>

                  <div className="slider-row">
                    <span className="mini-label">From</span>
                    <input
                      type="range"
                      min={0}
                      max={355}
                      step={5}
                      value={Math.round(weather.windFromDeg / 5) * 5 % 360}
                      onChange={(e) =>
                        setWeather({ ...weather, windFromDeg: Number(e.target.value) })
                      }
                    />
                    <span className="slider-val">
                      {degToCompass(weather.windFromDeg)} {Math.round(weather.windFromDeg)}°
                    </span>
                  </div>

                  <label
                    className="checkbox-row"
                    title="When off (default), wind, rain/snow, temperature, and ground surface are visual only"
                  >
                    <input
                      type="checkbox"
                      checked={conditionsAffectSpeed}
                      onChange={(e) => setConditionsAffectSpeed(e.target.checked)}
                    />
                    <span>Conditions affect speed</span>
                  </label>
                </div>

                <div className="drawer-group">
                  <div className="section-title">Living World &amp; PR Ghost</div>
                  <div className="exercise-bar">
                    <button
                      type="button"
                      className={showTraffic ? 'btn-secondary btn-active' : 'btn-secondary'}
                      style={{ fontSize: 11, padding: '6px 8px' }}
                      onClick={() => setShowTraffic(!showTraffic)}
                    >
                      {showTraffic ? 'Vehicles: On' : 'Vehicles: Off'}
                    </button>
                    <button
                      type="button"
                      className={showOtherRiders ? 'btn-secondary btn-active' : 'btn-secondary'}
                      style={{ fontSize: 11, padding: '6px 8px' }}
                      onClick={() => setShowOtherRiders(!showOtherRiders)}
                    >
                      {showOtherRiders ? 'Other Riders: On' : 'Other Riders: Off'}
                    </button>
                  </div>
                  <div className="exercise-bar">
                    <button
                      type="button"
                      className={showCows ? 'btn-secondary btn-active' : 'btn-secondary'}
                      style={{ fontSize: 11, padding: '6px 8px' }}
                      onClick={() => setShowCows(!showCows)}
                      title="Show or hide grazing Swiss cows and Alpine sheep along pastures"
                    >
                      {showCows ? 'Cows & Sheep: On' : 'Cows & Sheep: Off'}
                    </button>
                    <button
                      type="button"
                      className={showMinimapStreetRef ? 'btn-secondary btn-active' : 'btn-secondary'}
                      style={{ fontSize: 11, padding: '6px 8px' }}
                      onClick={() => setShowMinimapStreetRef((v) => !v)}
                      title="Open read-only CC-BY-SA Panoramax street-level reference photo"
                    >
                      {showMinimapStreetRef ? 'Street Ref: On' : 'Street Ref: Off'}
                    </button>
                  </div>
                  <button
                    type="button"
                    className={showPrGhost && !isWorkoutActive ? 'btn-secondary btn-active' : 'btn-secondary'}
                    style={{ width: '100%', fontSize: 11, padding: '6px 10px' }}
                    onClick={() => setShowPrGhost(!showPrGhost)}
                    title="Toggle holographic cyan PR Phantom Rider pacing your fastest recorded ride"
                  >
                    {showPrGhost
                      ? isWorkoutActive
                        ? 'PR Phantom Ghost: On (Hidden in Workout)'
                        : activePrRide
                          ? `PR Phantom Ghost: On (${(activePrMovingStats?.avgSpeedKmh ?? activePrRide.avgSpeedKmh).toFixed(1)} km/h · ${formatDuration(activePrMovingStats?.durationSec ?? activePrRide.durationSec)})`
                          : 'PR Phantom Ghost: On (No PR yet)'
                      : 'PR Phantom Ghost: Off'}
                  </button>
                </div>
              </>
            )}

            {/* TAB 4: SYSTEM — Renderer, Resolution, Quality, Rider Profile & Shortcuts */}
            {drawerTab === 'system' && (
              <>
                <div className="drawer-group">
                  <div className="section-title">Renderer &amp; Stream Quality</div>
                  <div className="segmented segmented-2">
                    {(['webgpu', 'ue5'] as RenderEngineMode[]).map((eng) => (
                      <button
                        key={eng}
                        type="button"
                        className={renderEngine === eng ? 'seg-btn active' : 'seg-btn'}
                        onClick={() => setRenderEngine(eng)}
                      >
                        {eng === 'webgpu' ? 'WebGPU Local' : 'UE5 RTX 5090 Stream'}
                      </button>
                    ))}
                  </div>

                  {renderEngine === 'ue5' && (
                    <div className="segmented" style={{ gridTemplateColumns: 'repeat(5, minmax(0, 1fr))' }}>
                      {(
                        [
                          { key: 'auto', label: 'Auto' },
                          { key: '3840x2160', label: '4K' },
                          { key: '5120x1440', label: '32:9' },
                          { key: '2560x1440', label: '1440p' },
                          { key: '1920x1080', label: '1080p' },
                        ] as Array<{ key: Ue5ResolutionPreset; label: string }>
                      ).map((opt) => (
                        <button
                          key={opt.key}
                          type="button"
                          className={ue5ResPreset === opt.key ? 'seg-btn active' : 'seg-btn'}
                          onClick={() => setUe5ResPreset(opt.key)}
                          title={`Stream UE5 at ${opt.key === 'auto' ? 'Auto display match' : opt.key}`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="segmented segmented-4">
                    {(['low', 'medium', 'high', 'ultra'] as GraphicsQuality[]).map((q) => (
                      <button
                        key={q}
                        className={graphicsQuality === q ? 'seg-btn active' : 'seg-btn'}
                        onClick={() => setGraphicsQuality(q)}
                      >
                        {q === 'medium' ? 'Med' : q[0]!.toUpperCase() + q.slice(1)}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="drawer-group">
                  <div className="section-title">Athlete &amp; Live Gestures</div>
                  <button
                    type="button"
                    className="btn-secondary"
                    style={{ width: '100%', fontSize: 11 }}
                    onClick={() => setShowRiderModal(true)}
                  >
                    {riderProfile.weightKg} kg · {riderProfile.heightCm} cm · FTP {riderProfile.ftpW} W · {riderProfile.age}y
                  </button>
                  <div className="exercise-bar">
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ fontSize: 11, padding: '6px 8px' }}
                      onClick={() => ue5ClientRef.current?.sendCyclistAction('drink')}
                    >
                      Sip Bidon (D)
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ fontSize: 11, padding: '6px 8px' }}
                      onClick={() => ue5ClientRef.current?.sendCyclistAction('celebrate')}
                    >
                      Victory Salute (V)
                    </button>
                  </div>
                  <div className="hint-text" style={{ fontSize: 10 }}>
                    Keys: C camera · [ ] gears · W/S power · D drink · V salute · P pause
                  </div>
                </div>
              </>
            )}

            <div className="attribution">© swisstopo · AlpenRide UE 5.9 RTX</div>
          </div>
        )}
      </div>

      {/* Bottom Left: Live OpenStreetMap / swisstopo Route Mini-Map (Full Route default, click to jump) */}
      {activeRoute && showMinimapStreetRef && (() => {
        const stIdx = activeRoute.stations.length
          ? Math.min(
              activeRoute.stations.length - 1,
              Math.max(0, Math.round(((telemetry?.distanceM ?? 0) / Math.max(1, activeRoute.totalDistanceM)) * (activeRoute.stations.length - 1))),
            )
          : 0;
        const st = activeRoute.stations[stIdx];
        if (!st) return null;
        return (
          <StreetRefCard
            lat={st.lat}
            lon={st.lon}
            headingRad={telemetry?.headingRad ?? st.headingRad ?? 0}
            onClose={() => setShowMinimapStreetRef(false)}
          />
        );
      })()}
      {activeRoute && (
        <div className="hud-bottom-left">
          <MiniMapOverlay
            route={activeRoute}
            currentDistanceM={telemetry?.distanceM ?? 0}
            ghostDistanceM={ghostDistanceM}
            headingRad={telemetry?.headingRad ?? 0}
            windFromDeg={weather.windFromDeg}
            windSpeedMs={weather.windSpeedMs}
            onJumpToDistance={(d) => {
              sceneRef.current?.jumpToDistance(d);
              if (renderEngine === 'ue5') {
                ue5ClientRef.current?.notifyJump(activeRoute.id);
              }
            }}
          />
        </div>
      )}

      {/* Bottom Center: Interactive 2D Elevation Profile */}
      {activeRoute && (
        <div className="hud-bottom glass-panel">
          <ElevationProfile
            route={activeRoute}
            currentDistanceM={telemetry?.distanceM ?? 0}
            ghostDistanceM={ghostDistanceM}
            onJumpToDistance={(d) => {
              sceneRef.current?.jumpToDistance(d);
              if (renderEngine === 'ue5') {
                ue5ClientRef.current?.notifyJump(activeRoute.id);
              }
            }}
          />
        </div>
      )}

      {/* Top Center: Zwift-Style Structured Workout HUD, Dual Countdowns & Section Banners */}
      <WorkoutHudOverlay
        snapshot={workoutSnapshot}
        livePowerW={displayedPowerW}
        liveCadenceRpm={displayedCadence}
        ergModeEnabled={ergMode}
        ergPausedForLowCadence={bleStatus.trainer.ergPausedForLowCadence}
        trainerConnected={trainerConnected}
        onTogglePause={() => {
          const eng = workoutEngineRef.current;
          if (!eng) return;
          if (workoutSnapshot.status === 'paused') {
            eng.resume();
          } else {
            eng.pause();
          }
          setWorkoutSnapshot(eng.getSnapshot());
        }}
        onPrevStep={() => {
          const eng = workoutEngineRef.current;
          if (!eng) return;
          const next = eng.prevStep();
          setWorkoutSnapshot(next);
          if (!next.isFreeRide && next.targetPowerW > 0) setErgTargetW(next.targetPowerW);
        }}
        onSkipStep={() => {
          const eng = workoutEngineRef.current;
          if (!eng) return;
          const next = eng.skipStep();
          setWorkoutSnapshot(next);
          if (!next.isFreeRide && next.targetPowerW > 0) setErgTargetW(next.targetPowerW);
        }}
        onAdjustBias={(delta) => {
          const eng = workoutEngineRef.current;
          if (!eng) return;
          eng.adjustBias(delta);
          const next = eng.getSnapshot();
          setWorkoutSnapshot(next);
          if (!next.isFreeRide && next.targetPowerW > 0) setErgTargetW(next.targetPowerW);
        }}
        onResetBias={() => {
          const eng = workoutEngineRef.current;
          if (!eng) return;
          eng.setBias(100);
          const next = eng.getSnapshot();
          setWorkoutSnapshot(next);
          if (!next.isFreeRide && next.targetPowerW > 0) setErgTargetW(next.targetPowerW);
        }}
        onToggleErg={() => setErgMode(!ergMode)}
        onStopWorkout={() => {
          const eng = workoutEngineRef.current;
          if (!eng) return;
          eng.stop();
          setWorkoutSnapshot(eng.getSnapshot());
          setErgMode(false);
          sceneRef.current?.setWorkoutArchState(false, -1, '#38bdf8');
        }}
      />

      {/* Persistent Rider Weight, Size, FTP, Age, Sex & HR Config Modal */}
      {showRiderModal && (
        <RiderProfileModal
          profile={riderProfile}
          suggestedEftpW={suggestedEftpW}
          onSave={(profile) => void persistRiderProfile(profile)}
          onTriggerAction={(act) => ue5ClientRef.current?.sendCyclistAction(act)}
          onClose={() => setShowRiderModal(false)}
        />
      )}

      {/* Zwift .zwo Structured Workout Library Modal */}
      {showWorkoutLibrary && (
        <WorkoutLibraryModal
          ftpW={riderProfile.ftpW}
          onStartWorkout={(workout, enableErg) => handleStartWorkout(workout, enableErg)}
          onClose={() => setShowWorkoutLibrary(false)}
        />
      )}

      {/* Scientific 6-Month PMC/PDC Analytics, Training Plan Generator & Strava Modal */}
      {showTrainingPlan && (
        <TrainingPlanModal
          profile={riderProfile}
          initialTab={trainingPlanTab}
          onUpdateProfile={(patch) => void persistRiderProfile({ ...riderProfile, ...patch })}
          onStartPlanWorkout={(workout, recRouteId) => handleStartWorkout(workout, true, recRouteId)}
          onStravaStatusChanged={(st) => setStravaStatus(st)}
          onClose={() => setShowTrainingPlan(false)}
        />
      )}

      {/* Post-Exercise Summary & .FIT / .GPX / Strava Upload Modal */}
      {finishedSummary && (
        <ExerciseSummaryModal
          summary={finishedSummary}
          riderWeightKg={riderProfile.weightKg}
          currentFtpW={riderProfile.ftpW}
          onApplyEstimatedFtp={(newFtp) => void persistRiderProfile({ ...riderProfile, ftpW: newFtp })}
          onClose={() => {
            setFinishedSummary(null);
            if (useRideStore.getState().powerW === 0) setPaused(false);
          }}
          onStartNew={() => {
            setFinishedSummary(null);
            sceneRef.current?.jumpToDistance(0);
            handleStartRecording();
          }}
        />
      )}

      {/* Welcome Landing Screen (renders above initializing 3D stream for instant entry) */}
      {showLanding && (
        <LandingScreen
          route={activeRouteSummary}
          renderEngine={renderEngine}
          ue5Ready={ue5Stats.webrtcState === 'connected'}
          ue5Connecting={
            ue5Stats.ue5StreamerConnected ||
            ue5Stats.webrtcState === 'signaling'
          }
          loadingRoute={loadingRoute}
          onEnter={() => setShowLanding(false)}
          onOpenTechInfo={openTechnicalOverview}
        />
      )}
    </div>
  );
};
