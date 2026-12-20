import { describe, expect, it, vi } from 'vitest';
import type { RoutePackage } from '@swiss-cycling/shared';
import { buildCompactRoutePayload, Ue5BridgeClient, type Ue5StreamStats } from './Ue5BridgeClient.js';

describe('Ue5BridgeClient Route Payload Serialization', () => {
  it('compacts RoutePackage into georeferenced WGS84 stations for UE5 Cesium', () => {
    const mockRoute: RoutePackage = {
      id: 'swiss-gotthard-tremola',
      name: 'St. Gotthard Pass',
      region: 'Ticino',
      isSwiss: true,
      originLV95: { east: 2686500, north: 1153500, elevation: 1175 },
      totalDistanceM: 13100,
      totalAscentM: 932,
      totalDescentM: 0,
      minElevationM: 1170,
      maxElevationM: 2091,
      stationSpacingM: 10,
      boundsLV95: { minEast: 2686000, maxEast: 2687000, minNorth: 1153000, maxNorth: 1154000 },
      stations: [
        {
          distanceM: 0,
          lat: 46.5284123,
          lon: 8.6092154,
          east: 2686500,
          north: 1153500,
          elevationM: 1175.4,
          grade: 0.06,
          headingRad: 0.12345,
          curvature: 0.001,
          roadWidthM: 6.5,
          surface: 'asphalt',
          structure: 'normal',
        },
        {
          distanceM: 10,
          lat: 46.5285012,
          lon: 8.6093001,
          east: 2686506,
          north: 1153508,
          elevationM: 1176.0,
          grade: 0.06,
          headingRad: 0.12345,
          curvature: 0.001,
          roadWidthM: 5.5,
          surface: 'cobblestone',
          structure: 'bridge',
        },
      ],
    };

    const payload = buildCompactRoutePayload(mockRoute) as {
      type: string;
      routeId: string;
      originLat: number;
      stations: Array<{ d: number; surf: string; str: string }>;
    };

    expect(payload.type).toBe('route_loaded');
    expect(payload.routeId).toBe('swiss-gotthard-tremola');
    expect(payload.originLat).toBeCloseTo(46.5284123, 5);
    expect(payload.stations).toHaveLength(2);
    expect(payload.stations[1]?.surf).toBe('cobblestone');
    expect(payload.stations[1]?.str).toBe('bridge');
  });
});

describe('Ue5BridgeClient Pixel Streaming Auto-Recovery', () => {
  it('recycles a zombie /ws/ps socket when bridge_status reports streamPlayers=0 and on WebRTC failure', () => {
    vi.useFakeTimers();
    const sockets: MockWs[] = [];
    class MockWs {
      static OPEN = 1;
      readyState = 1;
      closed = false;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor(public readonly url: string) {
        sockets.push(this);
      }
      send(): void {}
      close(): void {
        this.closed = true;
        this.readyState = 3;
        this.onclose?.();
      }
    }
    const pcs: MockPc[] = [];
    class MockPc {
      connectionState: RTCPeerConnectionState = 'new';
      onconnectionstatechange: (() => void) | null = null;
      ontrack: ((ev: unknown) => void) | null = null;
      onicecandidate: ((ev: unknown) => void) | null = null;
      closed = false;
      constructor() {
        pcs.push(this);
      }
      close(): void {
        this.closed = true;
      }
    }

    const origWs = globalThis.WebSocket;
    const origPc = globalThis.RTCPeerConnection;
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = MockWs;
    (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = MockPc;

    try {
      const statsLog: Ue5StreamStats[] = [];
      const client = new Ue5BridgeClient(
        (s) => statsLog.push(s),
        () => {},
      );
      client.start();

      const simWs = sockets.find((s) => s.url.includes('/ws/sim'))!;
      const psWs1 = sockets.find((s) => s.url.includes('/ws/ps'))!;
      expect(simWs).toBeDefined();
      expect(psWs1).toBeDefined();

      // Initial bridge_status right after start must NOT abort the brand-new /ws/ps socket
      simWs.onopen?.();
      simWs.onmessage?.({
        data: JSON.stringify({ type: 'bridge_status', ue5SimConnected: true, ue5StreamerConnected: true, streamPlayers: 0 }),
      });
      expect(psWs1.closed).toBe(false);

      // Simulate active WebRTC connection
      psWs1.onmessage?.({ data: JSON.stringify({ type: 'config' }) });
      const pc1 = pcs[0]!;
      pc1.connectionState = 'connected';
      pc1.onconnectionstatechange?.();
      expect(statsLog.at(-1)?.webrtcState).toBe('connected');

      // Server aborts half-open /ws/ps -> bridge_status reports streamPlayers: 0 while browser still thinks connected
      simWs.onmessage?.({
        data: JSON.stringify({ type: 'bridge_status', ue5SimConnected: true, ue5StreamerConnected: true, streamPlayers: 0 }),
      });
      expect(psWs1.closed).toBe(true);
      expect(pc1.closed).toBe(true);

      // After 2.5 s reconnect timer, a fresh /ws/ps socket is created without dropping /ws/sim
      vi.advanceTimersByTime(2500);
      const psSockets = sockets.filter((s) => s.url.includes('/ws/ps'));
      expect(psSockets).toHaveLength(2);
      expect(simWs.closed).toBe(false);

      // WebRTC failure also recycles /ws/ps and creates a 3rd socket
      const psWs2 = psSockets[1]!;
      psWs2.onmessage?.({ data: JSON.stringify({ type: 'config' }) });
      const pc2 = pcs[1]!;
      pc2.connectionState = 'failed';
      pc2.onconnectionstatechange?.();
      expect(psWs2.closed).toBe(true);
      vi.advanceTimersByTime(2500);
      expect(sockets.filter((s) => s.url.includes('/ws/ps'))).toHaveLength(3);

      client.stop();
    } finally {
      (globalThis as unknown as { WebSocket: unknown }).WebSocket = origWs;
      (globalThis as unknown as { RTCPeerConnection: unknown }).RTCPeerConnection = origPc;
      vi.useRealTimers();
    }
  });

  it('snaps windowed and F11 4K viewports to 3840x2160 without triggering r.SetRes churn', () => {
    vi.useFakeTimers();
    const sent: string[] = [];
    const sockets: MockWs[] = [];
    class MockWs {
      static OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      constructor(public readonly url: string) {
        sockets.push(this);
      }
      send(msg: string): void {
        sent.push(msg);
      }
      close(): void {
        this.readyState = 3;
        this.onclose?.();
      }
    }
    const origWs = globalThis.WebSocket;
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = MockWs;

    try {
      const client = new Ue5BridgeClient(() => {}, () => {});
      client.start();
      sockets.find((s) => s.url.includes('/ws/sim'))?.onopen?.();

      // Windowed 4K (3840x1904) and F11 fullscreen 4K (3840x2160) should both snap to 3840x2160
      client.sendViewportSize(1920, 952, 2, 'auto');
      vi.advanceTimersByTime(300);
      client.sendViewportSize(1920, 1080, 2, 'auto');
      vi.advanceTimersByTime(300);
      client.sendViewportSize(3840, 1904, 1, 'auto');
      vi.advanceTimersByTime(300);

      const resizeMsgs = sent
        .map((m) => JSON.parse(m) as { type?: string; width?: number; height?: number })
        .filter((m) => m.type === 'viewport_resize');
      expect(resizeMsgs).toEqual([{ type: 'viewport_resize', width: 3840, height: 2160 }]);

      // Super-ultrawide 32:9 still passes through untouched
      client.sendViewportSize(5120, 1440, 1, 'auto');
      vi.advanceTimersByTime(300);
      const allResizeMsgs = sent
        .map((m) => JSON.parse(m) as { type?: string; width?: number; height?: number })
        .filter((m) => m.type === 'viewport_resize');
      expect(allResizeMsgs.at(-1)).toEqual({ type: 'viewport_resize', width: 5120, height: 1440 });

      client.stop();
    } finally {
      (globalThis as unknown as { WebSocket: unknown }).WebSocket = origWs;
      vi.useRealTimers();
    }
  });
});
