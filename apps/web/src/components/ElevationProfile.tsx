import React, { useMemo, useRef, useState } from 'react';
import type { RoutePackage } from '@swiss-cycling/shared';

interface ElevationProfileProps {
  route: RoutePackage;
  currentDistanceM: number;
  ghostDistanceM?: number | null;
  onJumpToDistance: (distanceM: number) => void;
}

export const PROFILE_VIEW_WIDTH = 432;
export const PROFILE_VIEW_HEIGHT = 76;
export const PROFILE_PAD_X = 8;
export const PROFILE_PAD_Y = 10;

/**
 * Pure helper (unit-tested): maps a horizontal pointer coordinate inside the elevation SVG
 * (`preserveAspectRatio="none"`) cleanly to a route distance in `[0, totalDistanceM]`,
 * including exact clicks at the very start (`0 m`) and very end (`totalDistanceM`) of the profile.
 */
export function computeProfileScrubDistanceM(
  clientX: number,
  rectLeft: number,
  rectWidth: number,
  totalDistanceM: number,
  viewWidth = PROFILE_VIEW_WIDTH,
  padX = PROFILE_PAD_X,
): number {
  if (rectWidth <= 0 || totalDistanceM <= 0) return 0;
  const relX = (clientX - rectLeft) / rectWidth;
  const svgX = relX * viewWidth;
  const usableW = Math.max(1, viewWidth - padX * 2);
  const progress = Math.max(0, Math.min(1, (svgX - padX) / usableW));
  return progress * totalDistanceM;
}

function gradeColor(grade: number): string {
  const pct = grade * 100;
  if (pct >= 10) return '#ef4444';
  if (pct >= 7) return '#f97316';
  if (pct >= 4) return '#eab308';
  if (pct >= 1) return '#22c55e';
  return '#38bdf8';
}

function sampleStationElevation(route: RoutePackage, distanceM: number): number {
  const stations = route.stations;
  if (stations.length === 0) return route.minElevationM;
  if (distanceM <= stations[0]!.distanceM) return stations[0]!.elevationM;
  const last = stations[stations.length - 1]!;
  if (distanceM >= last.distanceM) return last.elevationM;

  let lo = 0;
  let hi = stations.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (stations[mid]!.distanceM <= distanceM) lo = mid;
    else hi = mid;
  }
  const a = stations[lo]!;
  const b = stations[hi]!;
  const span = Math.max(1e-4, b.distanceM - a.distanceM);
  const t = Math.max(0, Math.min(1, (distanceM - a.distanceM) / span));
  return a.elevationM + (b.elevationM - a.elevationM) * t;
}

export const ElevationProfile: React.FC<ElevationProfileProps> = ({
  route,
  currentDistanceM,
  ghostDistanceM = null,
  onJumpToDistance,
}) => {
  const width = PROFILE_VIEW_WIDTH;
  const height = PROFILE_VIEW_HEIGHT;
  const padX = PROFILE_PAD_X;
  const padY = PROFILE_PAD_Y;

  const draggingRef = useRef(false);
  const [hoverDistM, setHoverDistM] = useState<number | null>(null);

  const { areaPath, linePath, segments, minEle, eleSpan } = useMemo(() => {
    const stations = route.stations;
    const minE = route.minElevationM;
    const maxE = Math.max(route.maxElevationM, minE + 25);
    const span = maxE - minE;
    const totalD = Math.max(1, route.totalDistanceM);

    // Downsample to <= 120 SVG points for crisp fast rendering
    const step = Math.max(1, Math.floor(stations.length / 120));
    const pts: Array<{ x: number; y: number; grade: number; cobble: boolean }> = [];

    for (let i = 0; i < stations.length; i += step) {
      const s = stations[i]!;
      const x = padX + (s.distanceM / totalD) * (width - padX * 2);
      const y = height - padY - ((s.elevationM - minE) / span) * (height - padY * 2);
      pts.push({ x, y, grade: s.grade, cobble: s.surface === 'cobblestone' });
    }
    const last = stations[stations.length - 1]!;
    pts.push({
      x: width - padX,
      y: height - padY - ((last.elevationM - minE) / span) * (height - padY * 2),
      grade: last.grade,
      cobble: last.surface === 'cobblestone',
    });

    const line = pts
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(' ');
    const area = `${line} L${(width - padX).toFixed(1)},${(height - padY).toFixed(1)} L${padX},${(height - padY).toFixed(1)} Z`;

    const segs: Array<{ x1: number; y1: number; x2: number; y2: number; color: string }> = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      segs.push({
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        color: gradeColor(a.grade),
      });
    }

    return { areaPath: area, linePath: line, segments: segs, minEle: minE, eleSpan: span };
  }, [route]);

  const totalD = Math.max(1, route.totalDistanceM);
  const progress = Math.max(0, Math.min(1, currentDistanceM / totalD));
  const riderX = padX + progress * (width - padX * 2);
  const riderEle = sampleStationElevation(route, currentDistanceM);
  const riderY = height - padY - ((riderEle - minEle) / eleSpan) * (height - padY * 2);

  const ghostX =
    ghostDistanceM !== null
      ? padX + Math.max(0, Math.min(1, ghostDistanceM / totalD)) * (width - padX * 2)
      : null;
  const ghostEle = ghostDistanceM !== null ? sampleStationElevation(route, ghostDistanceM) : null;
  const ghostY =
    ghostEle !== null ? height - padY - ((ghostEle - minEle) / eleSpan) * (height - padY * 2) : null;

  const hoverX =
    hoverDistM !== null ? padX + Math.max(0, Math.min(1, hoverDistM / totalD)) * (width - padX * 2) : null;
  const hoverEle = hoverDistM !== null ? sampleStationElevation(route, hoverDistM) : null;

  const scrubFromPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const targetDist = computeProfileScrubDistanceM(
      e.clientX,
      rect.left,
      rect.width,
      route.totalDistanceM,
      width,
      padX,
    );
    onJumpToDistance(targetDist);
    setHoverDistM(targetDist);
  };

  const handlePointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    e.preventDefault();
    draggingRef.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    scrubFromPointer(e);
  };

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const targetDist = computeProfileScrubDistanceM(
      e.clientX,
      rect.left,
      rect.width,
      route.totalDistanceM,
      width,
      padX,
    );
    setHoverDistM(targetDist);
    if (draggingRef.current) {
      onJumpToDistance(targetDist);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    draggingRef.current = false;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  return (
    <div className="elevation-box" title="Click or drag anywhere on the climb profile to jump there">
      <div className="elevation-header">
        <span>{route.name}</span>
        <span className="elevation-meta">
          {hoverDistM !== null && hoverEle !== null
            ? `${(hoverDistM / 1000).toFixed(2)} km · ${Math.round(hoverEle)} m`
            : `${(route.totalDistanceM / 1000).toFixed(1)} km · +${Math.round(route.totalAscentM)} m · Peak ${Math.round(route.maxElevationM)} m`}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        className="elevation-svg"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={() => {
          draggingRef.current = false;
          setHoverDistM(null);
        }}
      >
        <defs>
          <linearGradient id="eleFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f8fafc" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#f8fafc" stopOpacity="0.03" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill="url(#eleFill)" pointerEvents="none" />
        <path d={linePath} fill="none" stroke="rgba(255,255,255,0.25)" strokeWidth="2.5" pointerEvents="none" />
        {segments.map((seg, i) => (
          <line
            key={i}
            x1={seg.x1}
            y1={seg.y1}
            x2={seg.x2}
            y2={seg.y2}
            stroke={seg.color}
            strokeWidth="2.4"
            strokeLinecap="round"
            pointerEvents="none"
          />
        ))}
        {hoverX !== null && (
          <line
            x1={hoverX}
            y1={padY}
            x2={hoverX}
            y2={height - padY}
            stroke="rgba(56,189,248,0.7)"
            strokeWidth="1.2"
            strokeDasharray="2 2"
            pointerEvents="none"
          />
        )}
        {ghostX !== null && ghostY !== null && (
          <>
            <line
              x1={ghostX}
              y1={padY}
              x2={ghostX}
              y2={height - padY}
              stroke="rgba(34,211,238,0.55)"
              strokeWidth="1.2"
              strokeDasharray="2 2"
              pointerEvents="none"
            />
            <circle
              cx={ghostX}
              cy={ghostY}
              r="3.8"
              fill="#22d3ee"
              stroke="#0f172a"
              strokeWidth="1.2"
              pointerEvents="none"
            />
          </>
        )}
        <line
          x1={riderX}
          y1={padY}
          x2={riderX}
          y2={height - padY}
          stroke="rgba(255,255,255,0.45)"
          strokeDasharray="3 3"
          pointerEvents="none"
        />
        <circle
          cx={riderX}
          cy={riderY}
          r="5"
          fill="#e11d48"
          stroke="#ffffff"
          strokeWidth="2"
          pointerEvents="none"
        />
      </svg>
    </div>
  );
};
