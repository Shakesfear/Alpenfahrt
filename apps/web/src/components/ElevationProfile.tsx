import React, { useMemo } from 'react';
import type { RoutePackage } from '@swiss-cycling/shared';

interface ElevationProfileProps {
  route: RoutePackage;
  currentDistanceM: number;
  onJumpToDistance: (distanceM: number) => void;
}

function gradeColor(grade: number): string {
  const pct = grade * 100;
  if (pct >= 10) return '#ef4444';
  if (pct >= 7) return '#f97316';
  if (pct >= 4) return '#eab308';
  if (pct >= 1) return '#22c55e';
  return '#38bdf8';
}

export const ElevationProfile: React.FC<ElevationProfileProps> = ({
  route,
  currentDistanceM,
  onJumpToDistance,
}) => {
  const width = 420;
  const height = 84;
  const padX = 8;
  const padY = 10;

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

  const progress = Math.max(0, Math.min(1, currentDistanceM / Math.max(1, route.totalDistanceM)));
  const riderX = padX + progress * (width - padX * 2);
  const currentStationIdx = Math.min(
    route.stations.length - 1,
    Math.floor(progress * (route.stations.length - 1)),
  );
  const riderEle = route.stations[currentStationIdx]?.elevationM ?? minEle;
  const riderY = height - padY - ((riderEle - minEle) / eleSpan) * (height - padY * 2);

  const handleClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    const clamped = Math.max(0, Math.min(0.99, (relX * width - padX) / (width - padX * 2)));
    onJumpToDistance(clamped * route.totalDistanceM);
  };

  return (
    <div className="elevation-box" title="Click anywhere on the climb profile to jump there">
      <div className="elevation-header">
        <span>{route.name}</span>
        <span className="elevation-meta">
          {(route.totalDistanceM / 1000).toFixed(1)} km · +{Math.round(route.totalAscentM)} m · Peak{' '}
          {Math.round(route.maxElevationM)} m
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="elevation-svg"
        onClick={handleClick}
      >
        <defs>
          <linearGradient id="eleFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f8fafc" stopOpacity="0.28" />
            <stop offset="100%" stopColor="#f8fafc" stopOpacity="0.03" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill="url(#eleFill)" />
        <path d={linePath} fill="none" stroke="rgba(255,255,255,0.25)" strokeWidth="2.5" />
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
          />
        ))}
        <line
          x1={riderX}
          y1={padY}
          x2={riderX}
          y2={height - padY}
          stroke="rgba(255,255,255,0.45)"
          strokeDasharray="3 3"
        />
        <circle cx={riderX} cy={riderY} r="5" fill="#e11d48" stroke="#ffffff" strokeWidth="2" />
      </svg>
    </div>
  );
};
