import React, { useEffect } from 'react';
import type { RouteSummaryItem } from '../store/rideStore.js';
import type { RenderEngineMode } from '../store/rideStore.js';

interface LandingScreenProps {
  route: RouteSummaryItem | null;
  renderEngine: RenderEngineMode;
  ue5Ready: boolean;
  ue5Connecting: boolean;
  loadingRoute: boolean;
  onEnter: () => void;
  onOpenTechInfo: () => void;
}

export const LandingScreen: React.FC<LandingScreenProps> = ({
  route,
  renderEngine,
  ue5Ready,
  ue5Connecting,
  loadingRoute,
  onEnter,
  onOpenTechInfo,
}) => {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        onEnter();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onEnter]);

  const engineLabel =
    renderEngine === 'ue5'
      ? ue5Ready
        ? 'UE 5.9 RTX Stream · Ready'
        : ue5Connecting
          ? 'UE 5.9 RTX Stream · Connecting'
          : 'UE 5.9 RTX Mode'
      : 'WebGPU / WebGL2 Local';

  return (
    <div className="landing-backdrop" role="dialog" aria-modal="true" aria-labelledby="landing-title">
      <div className="landing-card">
        <div className="landing-brand-row">
          <span className="landing-swiss-badge" aria-hidden="true">+</span>
          <div>
            <div id="landing-title" className="landing-title">ALPENRIDE</div>
            <div className="landing-eyebrow">Swiss Open-Data Indoor Cycling Simulator</div>
          </div>
          <span className={`landing-engine-pill ${ue5Ready && renderEngine === 'ue5' ? 'ready' : ''}`}>
            {engineLabel}
          </span>
        </div>

        <h1 className="landing-headline">
          Ride real Swiss passes &amp; valley loops in 4K.
        </h1>
        <p className="landing-copy">
          Streamed directly from Unreal Engine 5.9 with Cesium Swiss terrain, LiDAR forests, live weather and
          Alpine wildlife — paired to your smart trainer via Web Bluetooth with automatic .FIT/.GPX export.
        </p>

        <div className="landing-features">
          <div className="landing-feature">
            <span className="landing-feature-title">swisstopo 3D Alps</span>
            <span className="landing-feature-sub">Real elevation, imagery &amp; buildings</span>
          </div>
          <div className="landing-feature">
            <span className="landing-feature-title">UE 5.9 4K / WebGPU</span>
            <span className="landing-feature-sub">Dual RTX stream &amp; browser fallback</span>
          </div>
          <div className="landing-feature">
            <span className="landing-feature-title">Web BLE &amp; ERG</span>
            <span className="landing-feature-sub">Tacx NEO, HRM &amp; .zwo workouts</span>
          </div>
          <div className="landing-feature">
            <span className="landing-feature-title">Live Weather &amp; Wildlife</span>
            <span className="landing-feature-sub">Wind, lake ripples, birds &amp; cows</span>
          </div>
        </div>

        <div className="landing-route-bar">
          <div>
            <div className="landing-route-label">Selected Route</div>
            <div className="landing-route-name">
              {route ? route.name : loadingRoute ? 'Loading Swiss routes...' : 'Ready to ride'}
            </div>
          </div>
          {route && (
            <div className="landing-route-stats">
              <span>{(route.totalDistanceM / 1000).toFixed(1)} km</span>
              <span className="landing-dot">·</span>
              <span>+{Math.round(route.totalAscentM)} m</span>
              <span className="landing-dot">·</span>
              <span>Max {Math.round(route.maxElevationM)} m</span>
            </div>
          )}
        </div>

        <div className="landing-actions">
          <button type="button" className="landing-btn-primary" onClick={onEnter}>
            Enter Ride
          </button>
          <button type="button" className="landing-btn-secondary" onClick={onOpenTechInfo}>
            Technical Background
          </button>
        </div>

        <div className="landing-foot">
          <span>Press Enter to ride · Add <code>?nolanding=1</code> to skip automatically</span>
          <span>100% CC0 / Free Open Data</span>
        </div>
      </div>
    </div>
  );
};
