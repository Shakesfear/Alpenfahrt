import React, { useEffect, useRef, useState } from 'react';
import type { Ue5StreamStats } from '../stream/Ue5BridgeClient.js';

interface Ue5StreamViewportProps {
  stream: MediaStream | null;
  stats: Ue5StreamStats;
  onReconnect: () => void;
  onSwitchToWebGpu: () => void;
}

export const Ue5StreamViewport: React.FC<Ue5StreamViewportProps> = ({
  stream,
  stats,
  onReconnect,
  onSwitchToWebGpu,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [audioMuted, setAudioMuted] = useState(true);
  const [dismissedSeq, setDismissedSeq] = useState<number | null>(null);
  const [timedOutSeq, setTimedOutSeq] = useState<number | null>(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    if (stream) {
      void el.play().catch(() => {
        // Autoplay policy fallback — muted stream normally autoplays immediately
      });
    }
  }, [stream]);

  const hasVideo = Boolean(stream && stats.webrtcState === 'connected');
  const lp = stats.loadProgress;
  const loadSeq = lp ? lp.loadSeq : null;

  // Safety auto-dismiss after 15 s per load sequence so one slow external tile can never block riding
  useEffect(() => {
    if (!hasVideo || !lp || lp.ready || loadSeq === null) return;
    const timer = setTimeout(() => {
      setTimedOutSeq(loadSeq);
    }, 15_000);
    return () => clearTimeout(timer);
  }, [hasVideo, lp?.ready, loadSeq]);

  const showLoadingOverlay = Boolean(
    hasVideo &&
    lp &&
    !lp.ready &&
    dismissedSeq !== loadSeq &&
    timedOutSeq !== loadSeq,
  );

  const forestPct = lp
    ? lp.treesTotal > 0
      ? Math.min(100, (lp.treesPlaced / lp.treesTotal) * 100)
      : lp.forestFetching
        ? 10
        : 100
    : 0;

  const overallPct = lp
    ? Math.round(lp.terrainPct * 0.30 + lp.buildingsPct * 0.25 + lp.waterPct * 0.15 + forestPct * 0.30)
    : 0;

  return (
    <div className="ue5-stream-root">
      <video
        ref={videoRef}
        className="ue5-stream-video"
        autoPlay
        playsInline
        muted={audioMuted}
      />
      {hasVideo && lp && (
        <div
          className={`ue5-loading-overlay ${showLoadingOverlay ? 'visible' : 'hidden'}`}
          aria-hidden={!showLoadingOverlay}
        >
          <div className="ue5-loading-card glass-panel">
            <div className="ue5-loading-header">
              <div>
                <div className="ue5-waiting-title">Preparing Swiss Alpine World</div>
                <div className="ue5-waiting-sub">
                  Streaming terrain, 3D buildings, lakes &amp; forest canopy — {overallPct}%
                </div>
              </div>
              <button
                type="button"
                className="btn-secondary ue5-skip-btn"
                onClick={() => loadSeq !== null && setDismissedSeq(loadSeq)}
              >
                Skip
              </button>
            </div>
            <div className="ue5-progress-track">
              <div className="ue5-progress-fill" style={{ width: `${overallPct}%` }} />
            </div>
            <div className="ue5-status-grid">
              <div className="ue5-status-row">
                <span>Terrain &amp; 10 cm Imagery</span>
                <strong className={lp.terrainPct >= 99 ? 'ok-txt' : 'warn-txt'}>
                  {Math.round(lp.terrainPct)}%
                </strong>
              </div>
              <div className="ue5-status-row">
                <span>3D Swiss Buildings</span>
                <strong className={lp.buildingsPct >= 99 ? 'ok-txt' : 'warn-txt'}>
                  {Math.round(lp.buildingsPct)}%
                </strong>
              </div>
              <div className="ue5-status-row">
                <span>Lakes &amp; Rivers</span>
                <strong className={lp.waterPct >= 99 ? 'ok-txt' : 'warn-txt'}>
                  {lp.waterPct >= 99 ? 'Ready' : lp.waterPct > 0 ? 'Loading…' : 'Waiting…'}
                </strong>
              </div>
              <div className="ue5-status-row">
                <span>Forest Canopy</span>
                <strong className={!lp.forestFetching && forestPct >= 99 ? 'ok-txt' : 'warn-txt'}>
                  {lp.treesTotal > 0
                    ? `${lp.treesPlaced.toLocaleString()} / ${lp.treesTotal.toLocaleString()}`
                    : lp.forestFetching
                      ? 'Streaming…'
                      : 'Ready'}
                </strong>
              </div>
            </div>
          </div>
        </div>
      )}
      {hasVideo && (
        <button
          type="button"
          className="btn-secondary"
          aria-label={audioMuted ? 'Unmute UE5 stream audio' : 'Mute UE5 stream audio'}
          onClick={() => setAudioMuted((m) => !m)}
          style={{
            position: 'absolute',
            bottom: 16,
            left: 16,
            zIndex: 20,
            padding: '6px 10px',
            fontSize: 12,
          }}
        >
          {audioMuted ? 'Stream Audio: Muted' : 'Stream Audio: On'}
        </button>
      )}
      {!hasVideo && (
        <div className="ue5-waiting-card glass-panel">
          <div className="ue5-waiting-title">UE5 Workstation Stream</div>
          <div className="ue5-waiting-sub">
            Waiting for Unreal Engine 5.9 Pixel Streaming 2 on workstation...
          </div>
          <div className="ue5-status-grid">
            <div className="ue5-status-row">
              <span>C# Telemetry Bridge (/ws/sim)</span>
              <strong className={stats.bridgeConnected ? 'ok-txt' : 'warn-txt'}>
                {stats.bridgeConnected ? 'Connected' : 'Connecting...'}
              </strong>
            </div>
            <div className="ue5-status-row">
              <span>UE5 Simulation Client</span>
              <strong className={stats.ue5SimConnected ? 'ok-txt' : 'warn-txt'}>
                {stats.ue5SimConnected ? 'Online' : 'Not running'}
              </strong>
            </div>
            <div className="ue5-status-row">
              <span>UE5 WebRTC Video Streamer</span>
              <strong className={stats.ue5StreamerConnected ? 'ok-txt' : 'warn-txt'}>
                {stats.ue5StreamerConnected ? `Ready (${stats.webrtcState})` : 'Waiting for UE5'}
              </strong>
            </div>
          </div>
          <div className="ue5-launch-hint">
            On your workstation, run: <code>.\start-ue5-workstation.ps1</code>
          </div>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="btn-primary" onClick={onReconnect}>
              Reconnect Stream
            </button>
            <button type="button" className="btn-secondary" onClick={onSwitchToWebGpu}>
              Switch Back to Local WebGPU
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
