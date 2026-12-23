import type { RoutePackage, WeatherState } from '@swiss-cycling/shared';
import type { CameraMode } from '../render/CameraRig.js';
import type { RiderProfile } from '../store/riderProfile.js';

export interface Ue5RiderPoseMessage {
  type: 'rider_pose';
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
  cameraMode: CameraMode;
  showCockpit: boolean;
  surface: string;
  structure: string;
  /** Structured workout HUD/3D arch telemetry mirrored onto UE5 Road Arch & Aero Cockpit */
  gearLabel?: string;
  ergActive?: boolean;
  avgPowerW?: number | null;
  avgCadenceRpm?: number | null;
  avgSpeedKmh?: number | null;
  totalElapsedSec?: number;
  workoutActive?: boolean;
  workoutTargetW?: number;
  workoutBlockRemainingSec?: number;
  workoutTotalRemainingSec?: number;
  workoutNextZone?: number;
  workoutArchDistM?: number;
  /** World visibility config & PR Phantom Ghost state mirrored to UE5 */
  showTraffic?: boolean;
  showOtherRiders?: boolean;
  showPrGhost?: boolean;
  showCows?: boolean;
  prGhostDistM?: number;
  prGhostSpeedMs?: number;
  /** Lightweight BLE/pause diagnostics (ignored by UE5, useful for LAN debugging) */
  bleState?: string;
  blePkts?: number;
  blePowerW?: number;
  bleCadence?: number;
  bleSrc?: string;
  isPaused?: boolean;
  isAutoPaused?: boolean;
  bleDbg?: unknown;
}

export type Ue5ResolutionPreset = 'auto' | '3840x2160' | '5120x1440' | '2560x1440' | '1920x1080';

export interface Ue5LoadProgress {
  loadSeq: number;
  routeId: string;
  terrainPct: number;
  buildingsPct: number;
  waterPct: number;
  treesPlaced: number;
  treesTotal: number;
  forestFetching: boolean;
  ready: boolean;
  updatedAtMs: number;
}

export interface Ue5StreamStats {
  bridgeConnected: boolean;
  ue5SimConnected: boolean;
  ue5StreamerConnected: boolean;
  webrtcState: 'idle' | 'signaling' | 'connecting' | 'connected' | 'disconnected';
  videoWidth: number;
  videoHeight: number;
  codecName: string | null;
  fps: number;
  bitrateMbps: number;
  rttMs: number;
  ue5GpuName: string | null;
  loadProgress: Ue5LoadProgress | null;
}

export function buildCompactRoutePayload(route: RoutePackage): Record<string, unknown> {
  return {
    type: 'route_loaded',
    routeId: route.id,
    name: route.name,
    isSwiss: route.isSwiss,
    totalDistanceM: route.totalDistanceM,
    totalAscentM: route.totalAscentM,
    stationSpacingM: route.stationSpacingM,
    originLat: route.stations[0]?.lat ?? 46.556,
    originLon: route.stations[0]?.lon ?? 8.567,
    originElevationM: route.stations[0]?.elevationM ?? 1170,
    stations: route.stations.map((s) => ({
      d: Number(s.distanceM.toFixed(1)),
      lat: Number(s.lat.toFixed(7)),
      lon: Number(s.lon.toFixed(7)),
      ele: Number(s.elevationM.toFixed(2)),
      hdg: Number(s.headingRad.toFixed(4)),
      w: Number(s.roadWidthM.toFixed(2)),
      surf: s.surface,
      str: s.structure,
      cls: s.roadClass ?? (s.roadWidthM >= 5.3 ? 'secondary' : 'minor'),
      lanes: s.lanes ?? (s.roadWidthM >= 5.3 ? 2 : 1),
    })),
  };
}

function makeWsUrl(pathAndQuery: string): string {
  if (typeof window === 'undefined') return `ws://127.0.0.1:3001${pathAndQuery}`;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${pathAndQuery}`;
}

/**
 * Laptop-side WebSocket Telemetry Sender + WebRTC Pixel Streaming 2 Video Receiver.
 * Connects to C# AlpenRide.Api (/ws/sim?role=laptop & /ws/ps?role=player) over the same
 * LAN HTTPS/WSS origin so Web Bluetooth and 60-120 FPS RTX 5090 UE5 video share one origin.
 */
export class Ue5BridgeClient {
  private simWs: WebSocket | null = null;
  private psWs: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private remoteTracks: MediaStreamTrack[] = [];
  private pendingIceCandidates: RTCIceCandidateInit[] = [];
  private remoteDescSet = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private psHandshakeTimer: ReturnType<typeof setTimeout> | null = null;
  private webrtcDisconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private psCreatedAtMs = 0;
  private lastBytesReceived = 0;
  private lastStatsTimeMs = 0;
  private active = false;
  private lastPoseSentMs = 0;
  private loadSeq = 0;

  private lastRouteMsg: string | null = null;
  private lastWeatherMsg: string | null = null;
  private lastProfileMsg: string | null = null;
  private lastViewportMsg: string | null = null;
  private resizeDebounceTimer: ReturnType<typeof setTimeout> | null = null;

  private stats: Ue5StreamStats = {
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
  };

  private readonly onStats: (s: Ue5StreamStats) => void;
  private readonly onMediaStream: (stream: MediaStream | null) => void;
  private readonly handleVisibilityChange = (): void => {
    if (!this.active || typeof document === 'undefined' || document.hidden) return;
    if (!this.simWs) {
      this.connectSimSocket();
    } else {
      this.sendSimRaw(JSON.stringify({ type: 'claim_control' }));
      if (this.lastRouteMsg) this.sendSimRaw(this.lastRouteMsg);
      if (this.lastWeatherMsg) this.sendSimRaw(this.lastWeatherMsg);
      if (this.lastViewportMsg) this.sendSimRaw(this.lastViewportMsg);
    }
    if (
      this.stats.webrtcState !== 'connected' &&
      this.stats.webrtcState !== 'signaling' &&
      this.stats.webrtcState !== 'connecting' &&
      (!this.psWs || this.stats.ue5StreamerConnected)
    ) {
      this.recyclePixelStreaming(true);
    }
  };

  constructor(
    onStats: (s: Ue5StreamStats) => void,
    onMediaStream: (stream: MediaStream | null) => void,
  ) {
    this.onStats = onStats;
    this.onMediaStream = onMediaStream;
  }

  public start(): void {
    if (this.active) return;
    this.active = true;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
    this.connectSimSocket();
    this.connectPixelStreamingSocket();
  }

  public stop(): void {
    this.active = false;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.resizeDebounceTimer !== null) {
      clearTimeout(this.resizeDebounceTimer);
      this.resizeDebounceTimer = null;
    }
    this.clearStreamTimers();
    if (this.statsTimer !== null) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    if (this.simWs) {
      try {
        this.simWs.close();
      } catch {
        // ignore
      }
      this.simWs = null;
    }
    if (this.psWs) {
      try {
        this.psWs.close();
      } catch {
        // ignore
      }
      this.psWs = null;
    }
    this.closePeerConnection();
    this.stats = {
      ...this.stats,
      bridgeConnected: false,
      webrtcState: 'idle',
      fps: 0,
      bitrateMbps: 0,
      loadProgress: null,
    };
    this.emitStats();
  }

  /** Force-recycle the Pixel Streaming WebSocket & WebRTC peer connection without dropping /ws/sim. */
  public reconnectStream(): void {
    if (!this.active) return;
    if (!this.simWs) this.connectSimSocket();
    this.recyclePixelStreaming(true);
  }

  public sendRouteLoaded(route: RoutePackage): void {
    // Send lightweight route_ref (~70 bytes) instead of multi-MB station array so UE5 fetches full
    // stations directly over localhost HTTP (/api/routes/{id}/ue5-route) with zero WS frame limits!
    this.lastRouteMsg = JSON.stringify({ type: 'route_ref', routeId: route.id, name: route.name });
    this.loadSeq += 1;
    this.stats.loadProgress = {
      loadSeq: this.loadSeq,
      routeId: route.id,
      terrainPct: 0,
      buildingsPct: 0,
      waterPct: 0,
      treesPlaced: 0,
      treesTotal: 0,
      forestFetching: true,
      ready: false,
      updatedAtMs: Date.now(),
    };
    this.emitStats();
    this.sendSimRaw(this.lastRouteMsg);
  }

  public notifyJump(routeId: string): void {
    if (!this.active) return;
    this.loadSeq += 1;
    this.stats.loadProgress = {
      loadSeq: this.loadSeq,
      routeId,
      terrainPct: 0,
      buildingsPct: 0,
      waterPct: 0,
      treesPlaced: 0,
      treesTotal: 0,
      forestFetching: true,
      ready: false,
      updatedAtMs: Date.now(),
    };
    this.emitStats();
  }

  public sendWeather(weather: WeatherState): void {
    this.lastWeatherMsg = JSON.stringify({ type: 'weather_update', weather });
    this.sendSimRaw(this.lastWeatherMsg);
  }

  public sendRiderProfile(profile: RiderProfile): void {
    this.lastProfileMsg = JSON.stringify({ type: 'rider_profile', profile });
    this.sendSimRaw(this.lastProfileMsg);
  }

  public sendViewportSize(
    cssWidth: number,
    cssHeight: number,
    dpr = 1,
    preset: Ue5ResolutionPreset = 'auto',
  ): void {
    let width: number;
    let height: number;
    if (preset === '3840x2160') {
      width = 3840;
      height = 2160;
    } else if (preset === '5120x1440') {
      width = 5120;
      height = 1440;
    } else if (preset === '2560x1440') {
      width = 2560;
      height = 1440;
    } else if (preset === '1920x1080') {
      width = 1920;
      height = 1080;
    } else {
      if (cssWidth < 320 || cssHeight < 240) return;
      const effDpr = Math.min(Math.max(dpr || 1, 1), 2);
      const rawW = cssWidth * effDpr;
      const rawH = cssHeight * effDpr;
      const aspect = rawW / Math.max(1, rawH);
      // Snap near-4K 16:9 windows (e.g. 3840x1904 windowed vs 3840x2160 F11) to native 4K so
      // toggling F11 does not tear down UE 5.9 PixelCaptureMediaCapture or trigger AV1 resize glitches.
      if (rawW >= 3200 && rawW <= 4096 && rawH >= 1600 && rawH <= 2160 && aspect >= 1.6 && aspect <= 2.15) {
        width = 3840;
        height = 2160;
      } else {
        const scale = Math.min(1, 5120 / rawW, 2160 / rawH);
        width = Math.max(1280, Math.min(5120, Math.round((rawW * scale) / 8) * 8));
        height = Math.max(720, Math.min(2160, Math.round((rawH * scale) / 8) * 8));
      }
    }
    const msg = JSON.stringify({ type: 'viewport_resize', width, height });
    if (msg === this.lastViewportMsg) return;
    this.lastViewportMsg = msg;
    // Debounce swapchain/encoder r.SetRes resize calls to avoid WebRTC stalls during window dragging.
    if (this.resizeDebounceTimer !== null) clearTimeout(this.resizeDebounceTimer);
    this.resizeDebounceTimer = setTimeout(() => {
      this.resizeDebounceTimer = null;
      this.sendSimRaw(msg);
    }, 280);
  }

  public sendRiderPose(pose: Ue5RiderPoseMessage, nowMs: number, force = false): void {
    if (!this.active || !this.simWs || this.simWs.readyState !== WebSocket.OPEN) return;
    if (!force && typeof document !== 'undefined' && document.hidden) return;
    if (!force && nowMs - this.lastPoseSentMs < 15) return; // Cap cleanly at ~60 Hz
    this.lastPoseSentMs = nowMs;
    this.sendSimRaw(JSON.stringify(pose));
  }

  public sendCyclistAction(action: 'drink' | 'celebrate' | 'wave'): void {
    this.sendSimRaw(JSON.stringify({ type: 'cyclist_action', action }));
  }

  private sendSimRaw(json: string): void {
    if (this.simWs && this.simWs.readyState === WebSocket.OPEN) {
      try {
        this.simWs.send(json);
      } catch {
        // ignore transient send error
      }
    }
  }

  private connectSimSocket(): void {
    if (!this.active || typeof WebSocket === 'undefined') return;
    const ws = new WebSocket(makeWsUrl('/ws/sim?role=laptop'));
    this.simWs = ws;

    ws.onopen = () => {
      if (this.simWs !== ws || !this.active) return;
      this.stats.bridgeConnected = true;
      this.emitStats();
      if (this.lastRouteMsg) this.sendSimRaw(this.lastRouteMsg);
      if (this.lastWeatherMsg) this.sendSimRaw(this.lastWeatherMsg);
      if (this.lastProfileMsg) this.sendSimRaw(this.lastProfileMsg);
      if (this.lastViewportMsg) this.sendSimRaw(this.lastViewportMsg);
      // If /ws/sim just reconnected after a network hiccup, /ws/ps (which stays silent after ICE)
      // may still be a half-open zombie socket — recycle it unless WebRTC is currently connected.
      if (this.stats.webrtcState !== 'connected' && this.psWs && Date.now() - this.psCreatedAtMs > 1500) {
        this.recyclePixelStreaming(true);
      }
    };

    ws.onmessage = (ev) => {
      if (this.simWs !== ws || !this.active) return;
      try {
        const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
        if (msg.type === 'bridge_status') {
          const prevStreamer = this.stats.ue5StreamerConnected;
          const nextStreamer = Boolean(msg.ue5StreamerConnected);
          const streamPlayers = typeof msg.streamPlayers === 'number' ? msg.streamPlayers : null;
          this.stats.ue5SimConnected = Boolean(msg.ue5SimConnected);
          this.stats.ue5StreamerConnected = nextStreamer;
          this.emitStats();

          const psAgeMs = this.psWs !== null ? Date.now() - this.psCreatedAtMs : Number.POSITIVE_INFINITY;
          const streamerJustCameOnline = !prevStreamer && nextStreamer && psAgeMs > 1500;
          const serverLostOurPlayer =
            nextStreamer &&
            streamPlayers === 0 &&
            (this.stats.webrtcState === 'connected' ||
              this.stats.webrtcState === 'disconnected' ||
              (this.psWs !== null && psAgeMs > 4000));
          if ((streamerJustCameOnline && this.stats.webrtcState !== 'connected') || serverLostOurPlayer) {
            this.recyclePixelStreaming(streamerJustCameOnline);
          }
        } else if (msg.type === 'ue5_status') {
          if (typeof msg.gpuName === 'string') this.stats.ue5GpuName = msg.gpuName;
          this.emitStats();
        } else if (msg.type === 'ue5_load_progress') {
          const clampPct = (v: unknown): number =>
            typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : 0;
          const nonNegInt = (v: unknown): number =>
            typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
          const nextRouteId = typeof msg.routeId === 'string' ? msg.routeId : '';
          const nextReady = Boolean(msg.ready);
          const prev = this.stats.loadProgress;
          // Start a fresh sequence whenever UE5 begins a new load cycle (e.g., big jump or route switch)
          if (!prev || prev.routeId !== nextRouteId || (prev.ready && !nextReady)) {
            this.loadSeq += 1;
          }
          this.stats.loadProgress = {
            loadSeq: this.loadSeq,
            routeId: nextRouteId,
            terrainPct: clampPct(msg.terrainPct),
            buildingsPct: clampPct(msg.buildingsPct),
            waterPct: clampPct(msg.waterPct),
            treesPlaced: nonNegInt(msg.treesPlaced),
            treesTotal: nonNegInt(msg.treesTotal),
            forestFetching: Boolean(msg.forestFetching),
            ready: nextReady,
            updatedAtMs: Date.now(),
          };
          this.emitStats();
        }
      } catch {
        // ignore malformed message
      }
    };

    ws.onclose = () => {
      if (this.simWs === ws) this.simWs = null;
      this.stats.bridgeConnected = false;
      this.emitStats();
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };
  }

  private connectPixelStreamingSocket(): void {
    if (!this.active || typeof WebSocket === 'undefined' || typeof RTCPeerConnection === 'undefined') {
      return;
    }
    this.stats.webrtcState = 'signaling';
    this.emitStats();

    const ws = new WebSocket(makeWsUrl('/ws/ps?role=player'));
    this.psWs = ws;
    this.psCreatedAtMs = Date.now();
    this.armHandshakeWatchdog(ws);

    ws.onmessage = async (ev) => {
      if (this.psWs !== ws || !this.active) return;
      try {
        const msg = JSON.parse(String(ev.data)) as {
          type?: string;
          sdp?: string;
          candidate?: RTCIceCandidateInit;
          peerConnectionOptions?: RTCConfiguration;
        };

        if (msg.type === 'config') {
          this.ensurePeerConnection(msg.peerConnectionOptions);
        } else if (msg.type === 'offer' && msg.sdp) {
          const pc = this.ensurePeerConnection();
          this.pendingIceCandidates = [];
          this.remoteDescSet = false;
          this.stats.webrtcState = 'connecting';
          this.emitStats();
          this.armHandshakeWatchdog(ws);
          await pc.setRemoteDescription({ type: 'offer', sdp: msg.sdp });
          if (this.pc !== pc || this.psWs !== ws || !this.active) return;
          this.remoteDescSet = true;
          for (const queued of this.pendingIceCandidates) {
            try {
              await pc.addIceCandidate(new RTCIceCandidate(queued));
            } catch {
              // ignore stale candidate
            }
          }
          this.pendingIceCandidates = [];
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          if (this.psWs === ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'answer', sdp: answer.sdp }));
          }
        } else if (msg.type === 'iceCandidate' && msg.candidate && this.pc) {
          if (!this.remoteDescSet) {
            this.pendingIceCandidates.push(msg.candidate);
          } else {
            await this.pc.addIceCandidate(new RTCIceCandidate(msg.candidate));
          }
        }
      } catch {
        // Ignore transient SDP/ICE negotiation race
      }
    };

    ws.onerror = () => {
      if (this.psWs !== ws) return;
      try {
        ws.close();
      } catch {
        // ignore
      }
    };

    ws.onclose = () => {
      if (this.psWs !== ws) return;
      this.psWs = null;
      this.clearStreamTimers();
      this.closePeerConnection();
      if (this.active) {
        this.stats.webrtcState = 'disconnected';
        this.emitStats();
        this.scheduleReconnect();
      }
    };
  }

  private ensurePeerConnection(config?: RTCConfiguration): RTCPeerConnection {
    if (this.pc) return this.pc;
    const pc = new RTCPeerConnection(config ?? { iceServers: [] });
    this.pc = pc;

    pc.ontrack = (ev) => {
      // UE 5.9 Pixel Streaming 2 sends video and audio in separate MediaStreams
      // (pixelstreaming_video_stream_id vs pixelstreaming_audio_stream_id).
      // Merge tracks into a single MediaStream so the audio track never overwrites the video track!
      this.remoteTracks = this.remoteTracks.filter((t) => t.id !== ev.track.id && t.kind !== ev.track.kind);
      this.remoteTracks.push(ev.track);
      const hasVideo = this.remoteTracks.some((t) => t.kind === 'video');
      if (hasVideo) {
        this.onMediaStream(new MediaStream(this.remoteTracks));
      }
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate && this.psWs && this.psWs.readyState === WebSocket.OPEN) {
        this.psWs.send(JSON.stringify({ type: 'iceCandidate', candidate: ev.candidate.toJSON() }));
      }
    };

    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return;
      if (pc.connectionState === 'connected') {
        this.clearStreamTimers();
        this.stats.webrtcState = 'connected';
        this.startStatsPolling();
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.recyclePixelStreaming(false);
        return;
      } else if (pc.connectionState === 'disconnected') {
        this.stats.webrtcState = 'disconnected';
        this.onMediaStream(null);
        // Allow brief ICE self-recovery before tearing down and requesting a fresh UE5 offer
        if (this.webrtcDisconnectTimer === null) {
          this.webrtcDisconnectTimer = setTimeout(() => {
            this.webrtcDisconnectTimer = null;
            if (this.active && this.pc === pc && pc.connectionState !== 'connected') {
              this.recyclePixelStreaming(false);
            }
          }, 4000);
        }
      }
      this.emitStats();
    };

    return pc;
  }

  private startStatsPolling(): void {
    if (this.statsTimer !== null) return;
    this.lastBytesReceived = 0;
    this.lastStatsTimeMs = performance.now();
    this.statsTimer = setInterval(async () => {
      const pc = this.pc;
      if (!pc || !this.active) return;
      try {
        const report = await pc.getStats();
        if (this.pc !== pc || !this.active) return;
        const now = performance.now();
        const codecsById = new Map<string, string>();
        report.forEach((s) => {
          if (s.type === 'codec' && typeof s.mimeType === 'string') {
            codecsById.set(s.id, s.mimeType.replace(/^video\//i, '').toUpperCase());
          }
        });
        report.forEach((s) => {
          if (s.type === 'inbound-rtp' && s.kind === 'video') {
            const bytes = Number(s.bytesReceived ?? 0);
            const dtSec = Math.max(0.1, (now - this.lastStatsTimeMs) / 1000);
            if (this.lastBytesReceived > 0 && bytes >= this.lastBytesReceived) {
              this.stats.bitrateMbps = ((bytes - this.lastBytesReceived) * 8) / (dtSec * 1_000_000);
            }
            this.lastBytesReceived = bytes;
            this.lastStatsTimeMs = now;
            if (typeof s.framesPerSecond === 'number') this.stats.fps = Math.round(s.framesPerSecond);
            if (typeof s.frameWidth === 'number') this.stats.videoWidth = s.frameWidth;
            if (typeof s.frameHeight === 'number') this.stats.videoHeight = s.frameHeight;
            if (typeof s.codecId === 'string' && codecsById.has(s.codecId)) {
              this.stats.codecName = codecsById.get(s.codecId) ?? null;
            }
          } else if (s.type === 'candidate-pair' && s.state === 'succeeded') {
            if (typeof s.currentRoundTripTime === 'number') {
              this.stats.rttMs = Math.round(s.currentRoundTripTime * 1000);
            }
          }
        });
        this.emitStats();
      } catch {
        // ignore stats error
      }
    }, 1500);
  }

  private closePeerConnection(): void {
    if (this.statsTimer !== null) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // ignore
      }
      this.pc = null;
    }
    this.remoteTracks = [];
    this.pendingIceCandidates = [];
    this.remoteDescSet = false;
    this.stats.videoWidth = 0;
    this.stats.videoHeight = 0;
    this.stats.codecName = null;
    this.stats.fps = 0;
    this.stats.bitrateMbps = 0;
    this.stats.rttMs = 0;
    this.onMediaStream(null);
  }

  private clearStreamTimers(): void {
    if (this.psHandshakeTimer !== null) {
      clearTimeout(this.psHandshakeTimer);
      this.psHandshakeTimer = null;
    }
    if (this.webrtcDisconnectTimer !== null) {
      clearTimeout(this.webrtcDisconnectTimer);
      this.webrtcDisconnectTimer = null;
    }
  }

  private armHandshakeWatchdog(ws: WebSocket): void {
    if (this.psHandshakeTimer !== null) clearTimeout(this.psHandshakeTimer);
    this.psHandshakeTimer = setTimeout(() => {
      this.psHandshakeTimer = null;
      if (
        this.active &&
        this.psWs === ws &&
        this.stats.ue5StreamerConnected &&
        this.stats.webrtcState !== 'connected'
      ) {
        this.recyclePixelStreaming(false);
      }
    }, 10_000);
  }

  private recyclePixelStreaming(immediate: boolean): void {
    this.clearStreamTimers();
    const oldWs = this.psWs;
    this.psWs = null;
    if (oldWs) {
      oldWs.onmessage = null;
      oldWs.onerror = null;
      oldWs.onclose = null;
      try {
        oldWs.close();
      } catch {
        // ignore
      }
    }
    this.closePeerConnection();
    if (!this.active) return;
    this.stats.webrtcState = 'disconnected';
    this.emitStats();
    if (immediate) {
      this.connectPixelStreamingSocket();
    } else {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (!this.active || this.reconnectTimer !== null) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.active) return;
      if (!this.simWs) this.connectSimSocket();
      if (!this.psWs) this.connectPixelStreamingSocket();
    }, 2500);
  }

  private emitStats(): void {
    this.onStats({ ...this.stats });
  }
}
