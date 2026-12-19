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

  return (
    <div className="ue5-stream-root">
      <video
        ref={videoRef}
        className="ue5-stream-video"
        autoPlay
        playsInline
        muted={audioMuted}
      />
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
