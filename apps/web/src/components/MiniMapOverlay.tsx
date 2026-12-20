import React, { useEffect, useMemo, useRef, useState } from 'react';
import { sampleRouteAtDistance } from '@swiss-cycling/geo';
import type { RoutePackage, RouteStation } from '@swiss-cycling/shared';
import { lonLatToMercatorTileFrac } from '../render/quantizedMesh.js';

interface MiniMapOverlayProps {
  route: RoutePackage;
  currentDistanceM: number;
  ghostDistanceM?: number | null;
  headingRad: number;
  windFromDeg: number;
  windSpeedMs: number;
  onJumpToDistance?: (distanceM: number) => void;
}

type MapLayerStyle = 'osm' | 'swisstopo';
type MapViewMode = 'follow' | 'overview';

const TILE_SIZE = 256;
const MAX_CACHED_TILES = 96;

function buildTileUrl(layer: MapLayerStyle, z: number, x: number, y: number): string {
  return `/api/tiles/${layer}/${z}/${x}/${y}`;
}

/**
 * Interactive HiDPI OpenStreetMap & swisstopo 2D Mini-Map Overlay:
 * - Renders live route polyline (completed vs. remaining), start/finish markers, and
 *   rotating cyclist heading arrow over crisp OSM or Swiss Landeskarte tiles.
 * - Supports Follow vs. Full-Route Overview modes, zoom +/-, and expand/collapse.
 */
export const MiniMapOverlay: React.FC<MiniMapOverlayProps> = ({
  route,
  currentDistanceM,
  ghostDistanceM = null,
  headingRad,
  windFromDeg,
  windSpeedMs,
  onJumpToDistance,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tileCacheRef = useRef<Map<string, HTMLImageElement | 'loading' | 'error'>>(new Map());
  const stationScratchRef = useRef<RouteStation>({} as RouteStation);

  const [layer, setLayer] = useState<MapLayerStyle>('osm');
  const [viewMode, setViewMode] = useState<MapViewMode>('overview');
  const [followZoom, setFollowZoom] = useState<number>(15);
  const [expanded, setExpanded] = useState<boolean>(false);
  const [collapsed, setCollapsed] = useState<boolean>(false);
  const [tileTick, setTileTick] = useState<number>(0);
  const [hoverTarget, setHoverTarget] = useState<{
    lat: number;
    lon: number;
    distanceM: number;
    elevationM: number;
  } | null>(null);

  const width = expanded ? 460 : 320;
  const height = expanded ? 340 : 240;

  // Downsample polyline for crisp fast 2D drawing even on 100 km GPX files
  const sampledPoints = useMemo(() => {
    const stations = route.stations;
    const step = Math.max(1, Math.floor(stations.length / 400));
    const pts: Array<{ lat: number; lon: number; distanceM: number; elevationM: number }> = [];
    for (let i = 0; i < stations.length; i += step) {
      const s = stations[i]!;
      pts.push({ lat: s.lat, lon: s.lon, distanceM: s.distanceM, elevationM: s.elevationM });
    }
    const last = stations[stations.length - 1]!;
    pts.push({ lat: last.lat, lon: last.lon, distanceM: last.distanceM, elevationM: last.elevationM });
    return pts;
  }, [route]);

  // Compute bounding box & optimal zoom for Overview (Fit Full Route) mode
  const routeFit = useMemo(() => {
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLon = Infinity;
    let maxLon = -Infinity;
    for (const p of sampledPoints) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lon < minLon) minLon = p.lon;
      if (p.lon > maxLon) maxLon = p.lon;
    }
    const centerLat = (minLat + maxLat) * 0.5;
    const centerLon = (minLon + maxLon) * 0.5;

    let bestZoom = 11;
    for (let z = 16; z >= 8; z--) {
      const tl = lonLatToMercatorTileFrac(minLon, maxLat, z);
      const br = lonLatToMercatorTileFrac(maxLon, minLat, z);
      const spanPxX = (br.tx - tl.tx) * TILE_SIZE;
      const spanPxY = (br.ty - tl.ty) * TILE_SIZE;
      if (spanPxX <= width * 0.8 && spanPxY <= height * 0.8) {
        bestZoom = z;
        break;
      }
    }
    return { centerLat, centerLon, zoom: bestZoom };
  }, [sampledPoints, width, height]);

  // Draw map tiles, route polylines, and live cyclist marker
  useEffect(() => {
    if (collapsed) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
      canvas.width = width * dpr;
      canvas.height = height * dpr;
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    // Base map backdrop while tiles stream
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(0, 0, width, height);

    const riderStation = sampleRouteAtDistance(
      route,
      currentDistanceM,
      stationScratchRef.current,
    );

    const zoom = viewMode === 'follow' ? followZoom : routeFit.zoom;
    const centerLat = viewMode === 'follow' ? riderStation.lat : routeFit.centerLat;
    const centerLon = viewMode === 'follow' ? riderStation.lon : routeFit.centerLon;

    const centerTile = lonLatToMercatorTileFrac(centerLon, centerLat, zoom);
    const centerWorldX = centerTile.tx * TILE_SIZE;
    const centerWorldY = centerTile.ty * TILE_SIZE;

    const toScreen = (lat: number, lon: number): [number, number] => {
      const tf = lonLatToMercatorTileFrac(lon, lat, zoom);
      return [
        tf.tx * TILE_SIZE - centerWorldX + width * 0.5,
        tf.ty * TILE_SIZE - centerWorldY + height * 0.5,
      ];
    };

    // 1. Draw visible Slippy Map tiles (OpenStreetMap or swisstopo)
    const minTileX = Math.floor((centerWorldX - width * 0.5) / TILE_SIZE);
    const maxTileX = Math.floor((centerWorldX + width * 0.5) / TILE_SIZE);
    const minTileY = Math.floor((centerWorldY - height * 0.5) / TILE_SIZE);
    const maxTileY = Math.floor((centerWorldY + height * 0.5) / TILE_SIZE);
    const maxIndex = Math.pow(2, zoom);

    const cache = tileCacheRef.current;

    for (let tx = minTileX; tx <= maxTileX; tx++) {
      for (let ty = minTileY; ty <= maxTileY; ty++) {
        if (ty < 0 || ty >= maxIndex) continue;
        const wrappedX = ((tx % maxIndex) + maxIndex) % maxIndex;
        const key = `${layer}/${zoom}/${wrappedX}/${ty}`;
        const drawX = Math.round(tx * TILE_SIZE - centerWorldX + width * 0.5);
        const drawY = Math.round(ty * TILE_SIZE - centerWorldY + height * 0.5);

        const cached = cache.get(key);
        if (cached instanceof HTMLImageElement) {
          ctx.drawImage(cached, drawX, drawY, TILE_SIZE, TILE_SIZE);
        } else if (!cached) {
          // Evict oldest tiles if cache exceeds budget
          if (cache.size >= MAX_CACHED_TILES) {
            const oldestKey = cache.keys().next().value;
            if (oldestKey) cache.delete(oldestKey);
          }
          cache.set(key, 'loading');
          const img = new Image();
          img.onload = () => {
            cache.set(key, img);
            setTileTick((t) => t + 1);
          };
          img.onerror = () => {
            cache.set(key, 'error');
          };
          img.src = buildTileUrl(layer, zoom, wrappedX, ty);
        }
      }
    }

    // Subtle dark vignette for crisp route polyline contrast
    ctx.fillStyle = 'rgba(10, 15, 28, 0.14)';
    ctx.fillRect(0, 0, width, height);

    // 2. Draw full route polyline (dark casing + bright sky-blue remaining track)
    const screenPts = sampledPoints.map((p) => ({
      xy: toScreen(p.lat, p.lon),
      distanceM: p.distanceM,
    }));

    if (screenPts.length >= 2) {
      // Outer dark casing
      ctx.beginPath();
      for (let i = 0; i < screenPts.length; i++) {
        const [sx, sy] = screenPts[i]!.xy;
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.85)';
      ctx.lineWidth = 5.5;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();

      // Upcoming route line
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 3.0;
      ctx.stroke();

      // Completed route segment in Swiss crimson
      ctx.beginPath();
      let started = false;
      for (const sp of screenPts) {
        if (sp.distanceM <= currentDistanceM) {
          if (!started) {
            ctx.moveTo(sp.xy[0], sp.xy[1]);
            started = true;
          } else {
            ctx.lineTo(sp.xy[0], sp.xy[1]);
          }
        }
      }
      const [rx, ry] = toScreen(riderStation.lat, riderStation.lon);
      if (started) {
        ctx.lineTo(rx, ry);
        ctx.strokeStyle = '#e11d48';
        ctx.lineWidth = 3.4;
        ctx.stroke();
      }

      // Start (green) & Finish (white/dark) dots
      const startXy = screenPts[0]!.xy;
      ctx.beginPath();
      ctx.arc(startXy[0], startXy[1], 4.5, 0, Math.PI * 2);
      ctx.fillStyle = '#22c55e';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      const endXy = screenPts[screenPts.length - 1]!.xy;
      ctx.beginPath();
      ctx.arc(endXy[0], endXy[1], 5, 0, Math.PI * 2);
      ctx.fillStyle = '#0f172a';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      ctx.stroke();

      // 2b. Live PR Phantom Ghost cyan marker (when active)
      if (ghostDistanceM !== null && Number.isFinite(ghostDistanceM)) {
        const clampedG = Math.max(0, Math.min(route.totalDistanceM, ghostDistanceM));
        const gSt = sampleRouteAtDistance(route, clampedG, stationScratchRef.current);
        const [gx, gy] = toScreen(gSt.lat, gSt.lon);
        ctx.save();
        ctx.translate(gx, gy);
        ctx.beginPath();
        ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(34, 211, 238, 0.30)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(0, 0, 4.8, 0, Math.PI * 2);
        ctx.fillStyle = '#22d3ee';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();
      }

      // 2c. Hover target dot along route (click to jump!)
      if (hoverTarget && onJumpToDistance) {
        const [hx, hy] = toScreen(hoverTarget.lat, hoverTarget.lon);
        ctx.save();
        ctx.beginPath();
        ctx.arc(hx, hy, 8.5, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.25)';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(hx, hy, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();
      }

      // 3. Live Cyclist Position & Rotating Heading Arrow
      ctx.save();
      ctx.translate(rx, ry);
      // Soft halo pulse
      ctx.beginPath();
      ctx.arc(0, 0, 11, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(225, 29, 72, 0.28)';
      ctx.fill();

      // Rotate directional chevron to compass heading (0 = North = -Y on 2D map)
      ctx.rotate(headingRad);
      ctx.beginPath();
      ctx.moveTo(0, -8.5);
      ctx.lineTo(6.5, 6.5);
      ctx.lineTo(0, 3.5);
      ctx.lineTo(-6.5, 6.5);
      ctx.closePath();
      ctx.fillStyle = '#e11d48';
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.8;
      ctx.stroke();
      ctx.restore();
    }

    // 4. Compact Wind Direction Arrow (top-left inside map)
    if (windSpeedMs > 0.2) {
      ctx.save();
      ctx.translate(22, 22);
      ctx.beginPath();
      ctx.arc(0, 0, 13, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
      ctx.lineWidth = 1;
      ctx.stroke();

      // Arrow points in the direction wind is blowing TOWARD (windFromDeg + 180)
      ctx.rotate(((windFromDeg + 180) * Math.PI) / 180);
      ctx.beginPath();
      ctx.moveTo(0, -8);
      ctx.lineTo(4, 3);
      ctx.lineTo(0, 1);
      ctx.lineTo(-4, 3);
      ctx.closePath();
      ctx.fillStyle = '#38bdf8';
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();
  }, [
    collapsed,
    route,
    sampledPoints,
    currentDistanceM,
    ghostDistanceM,
    headingRad,
    windFromDeg,
    windSpeedMs,
    layer,
    viewMode,
    followZoom,
    routeFit,
    width,
    height,
    tileTick,
    hoverTarget,
    onJumpToDistance,
  ]);

  const pickNearestRoutePoint = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas || sampledPoints.length === 0) return null;
    const rect = canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;

    const riderStation = sampleRouteAtDistance(
      route,
      currentDistanceM,
      stationScratchRef.current,
    );
    const zoom = viewMode === 'follow' ? followZoom : routeFit.zoom;
    const centerLat = viewMode === 'follow' ? riderStation.lat : routeFit.centerLat;
    const centerLon = viewMode === 'follow' ? riderStation.lon : routeFit.centerLon;
    const centerTile = lonLatToMercatorTileFrac(centerLon, centerLat, zoom);
    const centerWorldX = centerTile.tx * TILE_SIZE;
    const centerWorldY = centerTile.ty * TILE_SIZE;

    let best: (typeof sampledPoints)[number] | null = null;
    let bestD2 = Infinity;
    for (const p of sampledPoints) {
      const tf = lonLatToMercatorTileFrac(p.lon, p.lat, zoom);
      const sx = tf.tx * TILE_SIZE - centerWorldX + width * 0.5;
      const sy = tf.ty * TILE_SIZE - centerWorldY + height * 0.5;
      const d2 = (sx - mx) * (sx - mx) + (sy - my) * (sy - my);
      if (d2 < bestD2) {
        bestD2 = d2;
        best = p;
      }
    }
    return best;
  };

  if (collapsed) {
    return (
      <button
        className="minimap-collapsed glass-panel"
        onClick={() => setCollapsed(false)}
      >
        Show Map
      </button>
    );
  }

  return (
    <div className="minimap-panel glass-panel" style={{ width: width + 16 }}>
      <div className="minimap-toolbar">
        <div className="minimap-btn-group">
          <button
            className={layer === 'osm' ? 'mm-btn active' : 'mm-btn'}
            onClick={() => setLayer('osm')}
            title="OpenStreetMap"
          >
            OSM
          </button>
          <button
            className={layer === 'swisstopo' ? 'mm-btn active' : 'mm-btn'}
            onClick={() => setLayer('swisstopo')}
            title="swisstopo Landeskarte"
          >
            Swiss
          </button>
        </div>

        <div className="minimap-btn-group">
          <button
            className={viewMode === 'follow' ? 'mm-btn active' : 'mm-btn'}
            onClick={() => setViewMode('follow')}
            title="Follow rider"
          >
            Follow
          </button>
          <button
            className={viewMode === 'overview' ? 'mm-btn active' : 'mm-btn'}
            onClick={() => setViewMode('overview')}
            title="Fit entire route"
          >
            Full
          </button>
        </div>

        <div className="minimap-btn-group">
          {viewMode === 'follow' && (
            <>
              <button
                className="mm-btn"
                onClick={() => setFollowZoom((z) => Math.max(11, z - 1))}
                title="Zoom out"
              >
                −
              </button>
              <button
                className="mm-btn"
                onClick={() => setFollowZoom((z) => Math.min(17, z + 1))}
                title="Zoom in"
              >
                +
              </button>
            </>
          )}
          <button
            className="mm-btn"
            onClick={() => setExpanded((e) => !e)}
            title={expanded ? 'Shrink map' : 'Expand map'}
          >
            {expanded ? '↙' : '↗'}
          </button>
          <button
            className="mm-btn"
            onClick={() => setCollapsed(true)}
            title="Hide map"
          >
            ×
          </button>
        </div>
      </div>

      <div className="minimap-canvas-wrap" style={{ width, height }}>
        <canvas
          ref={canvasRef}
          style={{
            width,
            height,
            display: 'block',
            borderRadius: 8,
            cursor: onJumpToDistance ? 'pointer' : 'default',
          }}
          title={onJumpToDistance ? 'Click anywhere on the route to jump there' : undefined}
          onMouseMove={(e) => {
            if (!onJumpToDistance) return;
            setHoverTarget(pickNearestRoutePoint(e.clientX, e.clientY));
          }}
          onMouseLeave={() => setHoverTarget(null)}
          onClick={(e) => {
            if (!onJumpToDistance) return;
            const target = pickNearestRoutePoint(e.clientX, e.clientY);
            if (target) onJumpToDistance(target.distanceM);
          }}
        />
        {hoverTarget && onJumpToDistance && (
          <span className="minimap-hover-badge">
            {(hoverTarget.distanceM / 1000).toFixed(1)} km · {Math.round(hoverTarget.elevationM)} m
          </span>
        )}
        <span className="minimap-attr">
          {layer === 'osm' ? '© OpenStreetMap' : '© swisstopo'}
        </span>
      </div>
    </div>
  );
};
