import React, { useEffect, useRef, useState } from 'react';
import type {
  BuildingFootprint,
  RoutePackage,
  WeatherPreset,
  WeatherState,
} from '@swiss-cycling/shared';
import { ElevationProfile } from './components/ElevationProfile.js';
import type { CameraMode } from './render/CameraRig.js';
import { SceneManager } from './render/SceneManager.js';
import { useRideStore, type RouteSummaryItem } from './store/rideStore.js';

const PRESET_LABELS: Array<{ key: Exclude<WeatherPreset, 'live'>; label: string }> = [
  { key: 'alpine_morning', label: 'Alpine Morning' },
  { key: 'foehn', label: 'Foehn Wind' },
  { key: 'valley_fog', label: 'Valley Fog' },
  { key: 'thunderstorm', label: 'Thunderstorm' },
  { key: 'high_pass_snow', label: 'High Pass Snow' },
  { key: 'golden_hour', label: 'Golden Hour' },
  { key: 'alpine_night', label: 'Alpine Night' },
];

export const App: React.FC = () => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const sceneRef = useRef<SceneManager | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [liveWeatherStatus, setLiveWeatherStatus] = useState<string | null>(null);

  const {
    routes,
    activeRoute,
    weather,
    powerW,
    cameraMode,
    paused,
    loadingRoute,
    importError,
    telemetry,
    fps,
    drawCalls,
    terrain,
    buildings,
    setRoutes,
    setActiveRoute,
    setWeatherPresets,
    setWeather,
    selectWeatherPreset,
    setPowerW,
    setCameraMode,
    setPaused,
    setLoadingRoute,
    setImportError,
    updateSimulationSnapshot,
  } = useRideStore();

  // 1. Mount Three.js SceneManager
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const mgr = new SceneManager(el, (snap) => {
      updateSimulationSnapshot(
        snap.telemetry,
        snap.fps,
        snap.drawCalls,
        snap.terrain,
        snap.buildings,
      );
    });
    sceneRef.current = mgr;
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
  }, [updateSimulationSnapshot]);

  // 2. Load bundled Swiss routes & weather presets from @swiss-cycling/api
  useEffect(() => {
    let cancelled = false;
    async function bootstrap() {
      setLoadingRoute(true);
      try {
        const [routesRes, presetsRes] = await Promise.all([
          fetch('/api/routes'),
          fetch('/api/weather/presets'),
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

        // Load Gotthard Tremola (or first available route) automatically
        const preferred =
          routesData.routes.find((r) => r.id === 'swiss-gotthard-tremola') ??
          routesData.routes[0];
        if (preferred) {
          await fetchAndActivateRoute(preferred.id);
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

  // 3. Sync reactive controls into SceneManager
  useEffect(() => {
    sceneRef.current?.setPowerW(powerW);
  }, [powerW]);

  useEffect(() => {
    sceneRef.current?.setWeather(weather);
  }, [weather]);

  useEffect(() => {
    sceneRef.current?.setCameraMode(cameraMode);
  }, [cameraMode]);

  useEffect(() => {
    sceneRef.current?.setPaused(paused);
  }, [paused]);

  // 4. Keyboard controls (W/S power, Space brake, C camera, P pause)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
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
      } else if (e.key === 'p' || e.key === 'P') {
        setPaused(!useRideStore.getState().paused);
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
  }, [setCameraMode, setPaused, setPowerW]);

  async function fetchOsmBuildingsForRoute(routeId: string) {
    try {
      const res = await fetch(`/api/routes/${encodeURIComponent(routeId)}/buildings`);
      if (!res.ok) {
        sceneRef.current?.setOsmBuildings([]);
        return;
      }
      const data = (await res.json()) as { buildings: BuildingFootprint[] };
      // Only apply if user hasn't already switched to a different route
      if (useRideStore.getState().activeRoute?.id === routeId) {
        sceneRef.current?.setOsmBuildings(data.buildings ?? []);
      }
    } catch {
      if (useRideStore.getState().activeRoute?.id === routeId) {
        sceneRef.current?.setOsmBuildings([]);
      }
    }
  }

  async function fetchAndActivateRoute(id: string) {
    setLoadingRoute(true);
    setImportError(null);
    try {
      const res = await fetch(`/api/routes/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { route: RoutePackage };
      setActiveRoute(data.route);
      sceneRef.current?.loadRoute(data.route);
      void fetchOsmBuildingsForRoute(data.route.id);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to load route');
    } finally {
      setLoadingRoute(false);
    }
  }

  async function handleGpxUpload(file: File) {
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
      sceneRef.current?.loadRoute(data.route);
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
      setLiveWeatherStatus(
        `Live (${data.weather.temperatureC.toFixed(1)}°C, ${Math.round(data.weather.windSpeedMs * 3.6)} km/h wind)`,
      );
    } catch {
      setLiveWeatherStatus('Live weather unavailable — using preset');
    }
  }

  const speedKmh = (telemetry?.speedMs ?? 0) * 3.6;
  const gradePct = (telemetry?.grade ?? 0) * 100;
  const elevationM = telemetry?.elevationM ?? activeRoute?.originLV95.elevation ?? 0;
  const distKm = (telemetry?.distanceM ?? 0) / 1000;
  const headwindKmh = (telemetry?.headwindMs ?? 0) * 3.6;
  const airDensity = telemetry?.airDensityKgM3 ?? 1.225;

  return (
    <div className="viewport-root">
      <div ref={containerRef} className="canvas-container" />

      {/* Top Left: Swiss Brand & Active Telemetry */}
      <div className="hud-top-left glass-panel">
        <div className="brand-row">
          <span className="swiss-badge">+</span>
          <div>
            <div className="brand-title">ALPENRIDE</div>
            <div className="brand-sub">swisstopo 3D · 60 Hz Physics Preview</div>
          </div>
          <span className="perf-pill">
            {fps} FPS · {drawCalls} DC · T:{terrain.nearLoaded + terrain.farLoaded} · B:
            {buildings.count}
            {buildings.source === 'osm' ? ' OSM' : ''}
          </span>
        </div>

        <div className="metrics-grid">
          <div className="metric-card accent">
            <div className="metric-label">POWER</div>
            <div className="metric-value">
              {powerW}
              <span className="metric-unit">W</span>
            </div>
            <div className="metric-sub">{(powerW / 75).toFixed(2)} W/kg</div>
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
          </div>

          <div className="metric-card">
            <div className="metric-label">GRADE</div>
            <div
              className="metric-value"
              style={{ color: gradePct >= 8 ? '#fb7185' : gradePct < -1 ? '#38bdf8' : '#f8fafc' }}
            >
              {gradePct >= 0 ? '+' : ''}
              {gradePct.toFixed(1)}
              <span className="metric-unit">%</span>
            </div>
            <div className="metric-sub">{Math.round(elevationM)} m ü. M.</div>
          </div>

          <div className="metric-card">
            <div className="metric-label">DISTANCE</div>
            <div className="metric-value">
              {distKm.toFixed(2)}
              <span className="metric-unit">km</span>
            </div>
            <div className="metric-sub">
              Wind {headwindKmh >= 0 ? '+' : ''}
              {headwindKmh.toFixed(0)} km/h · ρ {airDensity.toFixed(2)}
            </div>
          </div>
        </div>

        {telemetry && (
          <div className="surface-strip">
            <span className={`chip chip-${telemetry.surface}`}>
              Surface: {telemetry.surface.toUpperCase()}
              {telemetry.surface === 'cobblestone' ? ' (Tacx Road Feel)' : ''}
            </span>
            {telemetry.structure !== 'normal' && (
              <span className="chip chip-structure">{telemetry.structure.toUpperCase()}</span>
            )}
          </div>
        )}
      </div>

      {/* Top Right: Collapsible Route, GPX & Weather Drawer */}
      <div className="hud-top-right">
        <button className="drawer-toggle glass-panel" onClick={() => setDrawerOpen((v) => !v)}>
          {drawerOpen ? 'Hide Controls' : 'Routes & Weather'}
        </button>

        {drawerOpen && (
          <div className="control-drawer glass-panel">
            <div className="section-title">Swiss Pass / Route</div>
            <select
              className="control-select"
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

            <div className="row-actions">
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
              <button
                className="btn-secondary"
                disabled={loadingRoute}
                onClick={() => fileInputRef.current?.click()}
              >
                {loadingRoute ? 'Conditioning...' : 'Import .GPX'}
              </button>
              <button className="btn-secondary" onClick={() => setPaused(!paused)}>
                {paused ? 'Resume (P)' : 'Pause (P)'}
              </button>
            </div>
            {importError && <div className="error-text">{importError}</div>}

            <div className="section-title">Virtual Power (W/S Keys)</div>
            <div className="slider-row">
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

            <div className="section-title">Camera Mode (C Key)</div>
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

            <div className="section-title">Weather & Time of Day</div>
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

            <div className="slider-row" style={{ marginTop: 8 }}>
              <span className="mini-label">Sun</span>
              <input
                type="range"
                min={5.5}
                max={21.5}
                step={0.25}
                value={weather.timeOfDayHours}
                onChange={(e) =>
                  setWeather({ ...weather, timeOfDayHours: Number(e.target.value) })
                }
              />
              <span className="slider-val">
                {Math.floor(weather.timeOfDayHours)}:
                {String(Math.round((weather.timeOfDayHours % 1) * 60)).padStart(2, '0')}
              </span>
            </div>

            <div className="attribution">
              Terrain & Imagery: © swisstopo · Keys: W/S Power, Space Brake, C Camera
            </div>
          </div>
        )}
      </div>

      {/* Bottom Center: Interactive 2D Elevation Profile */}
      {activeRoute && (
        <div className="hud-bottom glass-panel">
          <ElevationProfile
            route={activeRoute}
            currentDistanceM={telemetry?.distanceM ?? 0}
            onJumpToDistance={(d) => sceneRef.current?.jumpToDistance(d)}
          />
        </div>
      )}
    </div>
  );
};
