import type {
  RoutePackage,
  RouteStation,
  StructureType,
  SurfaceType,
} from '@swiss-cycling/shared';
import { isWithinSwitzerland, wgs84ToLV95 } from './coordinates.js';
import { deduplicateSharedRoadStations } from './routeDeduplication.js';

export interface RawGpxPoint {
  lat: number;
  lon: number;
  elevationM?: number;
  timeIso?: string;
}

export interface ParsedGpx {
  name: string;
  description?: string;
  points: RawGpxPoint[];
}

export interface RouteConditioningOptions {
  id?: string;
  name?: string;
  region?: string;
  /** Target arc-length spacing between output stations (m). Default: 5m */
  stationSpacingM?: number;
  /** Odd Savitzky-Golay smoothing window in stations (default: 11 -> 55m window at 5m spacing) */
  elevationSmoothWindow?: number;
  /** Clamp extreme single-station elevation artifacts (default: ±0.30 = ±30%) */
  maxGradeClamp?: number;
  /** Default paved road width if not enriched by OSM (default: 6.0m) */
  defaultRoadWidthM?: number;
  defaultSurface?: SurfaceType;
  defaultStructure?: StructureType;
}

function decodeXmlEntities(input: string): string {
  return input
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .trim();
}

/**
 * Zero-dependency GPX 1.0/1.1 parser that works identically in Node.js, Workers, and Browsers.
 * Supports <trkpt> (preferred) and <rtept> fallback.
 */
export function parseGpxXml(xml: string): ParsedGpx {
  const nameMatch = /<name>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/name>/i.exec(xml);
  const descMatch = /<desc>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/desc>/i.exec(xml);

  const extractPoints = (tagName: 'trkpt' | 'rtept'): RawGpxPoint[] => {
    const pts: RawGpxPoint[] = [];
    const regex = new RegExp(
      `<${tagName}\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/${tagName}>)`,
      'gi',
    );
    let match: RegExpExecArray | null;
    while ((match = regex.exec(xml)) !== null) {
      const attrs = match[1] ?? '';
      const body = match[2] ?? '';
      const latMatch = /\blat\s*=\s*["']([^"']+)["']/i.exec(attrs);
      const lonMatch = /\blon\s*=\s*["']([^"']+)["']/i.exec(attrs);
      if (!latMatch?.[1] || !lonMatch?.[1]) continue;

      const lat = Number.parseFloat(latMatch[1]);
      const lon = Number.parseFloat(lonMatch[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

      const eleMatch = /<ele>([^<]+)<\/ele>/i.exec(body);
      const timeMatch = /<time>([^<]+)<\/time>/i.exec(body);

      const pt: RawGpxPoint = { lat, lon };
      if (eleMatch?.[1]) {
        const ele = Number.parseFloat(eleMatch[1]);
        if (Number.isFinite(ele)) pt.elevationM = ele;
      }
      if (timeMatch?.[1]) {
        pt.timeIso = timeMatch[1].trim();
      }
      pts.push(pt);
    }
    return pts;
  };

  const trackPoints = extractPoints('trkpt');
  const points = trackPoints.length >= 2 ? trackPoints : extractPoints('rtept');
  if (points.length < 2) {
    throw new Error('GPX file must contain at least 2 valid track or route points.');
  }

  const parsed: ParsedGpx = {
    name: nameMatch?.[1] ? decodeXmlEntities(nameMatch[1]) : 'Untitled Swiss Route',
    points,
  };
  if (descMatch?.[1]) {
    parsed.description = decodeXmlEntities(descMatch[1]);
  }
  return parsed;
}

/**
 * Quadratic Savitzky-Golay smoothing filter preserving true mountain slopes & peaks
 * while eliminating GPS/DEM stair-step elevation jitter.
 */
export function savitzkyGolaySmooth(values: readonly number[], windowSize = 11): number[] {
  const n = values.length;
  if (n < 5) return [...values];

  let w = Math.max(5, Math.min(windowSize, n));
  if (w % 2 === 0) w -= 1;
  const half = (w - 1) / 2;

  // Closed-form quadratic (degree 2) Savitzky-Golay convolution weights:
  // c_i = (3*m^2 + 3*m - 1 - 5*i^2) / ((2m+1)*(4m^2+4m-3)/3)
  const m = half;
  const weights: number[] = [];
  let weightSum = 0;
  for (let i = -m; i <= m; i++) {
    const c = 3 * m * m + 3 * m - 1 - 5 * i * i;
    weights.push(c);
    weightSum += c;
  }
  for (let i = 0; i < weights.length; i++) {
    weights[i] = weights[i]! / weightSum;
  }

  const out = new Array<number>(n);
  for (let idx = 0; idx < n; idx++) {
    let acc = 0;
    for (let k = -m; k <= m; k++) {
      // Mirror-reflect near endpoints to preserve boundary slope without pull-down bias
      let sampleIdx = idx + k;
      if (sampleIdx < 0) sampleIdx = -sampleIdx;
      if (sampleIdx >= n) sampleIdx = 2 * (n - 1) - sampleIdx;
      sampleIdx = Math.max(0, Math.min(n - 1, sampleIdx));
      acc += values[sampleIdx]! * weights[k + m]!;
    }
    out[idx] = acc;
  }

  return out;
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

function normalizeAngleRad(rad: number): number {
  const twoPi = Math.PI * 2;
  const r = rad % twoPi;
  return r < 0 ? r + twoPi : r;
}

/**
 * Signed horizontal curvature (rad/m) from 3 consecutive planar LV95 points (Menger curvature).
 * Positive = right turn (clockwise in map view), Negative = left turn.
 */
function signedMengerCurvature(
  e0: number,
  n0: number,
  e1: number,
  n1: number,
  e2: number,
  n2: number,
): number {
  const ax = e1 - e0;
  const ay = n1 - n0;
  const bx = e2 - e1;
  const by = n2 - n1;
  const cx = e2 - e0;
  const cy = n2 - n0;

  const a = Math.hypot(ax, ay);
  const b = Math.hypot(bx, by);
  const c = Math.hypot(cx, cy);
  const denom = a * b * c;
  if (denom < 1e-6) return 0;

  // In (East, North), cross(a, b) > 0 is counter-clockwise (left turn); negate so + = right turn
  const cross = ax * by - ay * bx;
  const signedArea2 = -cross;
  return (2 * signedArea2) / denom;
}

/**
 * Build a conditioned, uniformly spaced RoutePackage from raw GPX points.
 * Converts to Swiss LV95, deduplicates zero-distance points, resamples along a smooth Catmull-Rom spline,
 * applies Savitzky-Golay elevation smoothing, and precomputes grade, heading, and curvature.
 */
export function buildRoutePackage(
  parsed: ParsedGpx,
  options: RouteConditioningOptions = {},
): RoutePackage {
  const spacing = options.stationSpacingM ?? 5.0;
  const smoothWindow = options.elevationSmoothWindow ?? 11;
  const maxGradeClamp = options.maxGradeClamp ?? 0.3;
  const defaultRoadWidthM = options.defaultRoadWidthM ?? 6.0;
  const defaultSurface: SurfaceType = options.defaultSurface ?? 'asphalt';
  const defaultStructure: StructureType = options.defaultStructure ?? 'normal';

  // 1. Convert to LV95 & filter near-duplicate consecutive vertices (< 0.5m)
  const rawLV95: Array<{
    lat: number;
    lon: number;
    east: number;
    north: number;
    elevationM: number;
    cumDist: number;
  }> = [];

  for (const pt of parsed.points) {
    const lv = wgs84ToLV95({
      lat: pt.lat,
      lon: pt.lon,
      elevation: pt.elevationM ?? 0,
    });
    const prev = rawLV95[rawLV95.length - 1];
    if (prev) {
      const segLen = Math.hypot(lv.east - prev.east, lv.north - prev.north);
      if (segLen < 0.5) continue;
      rawLV95.push({
        lat: pt.lat,
        lon: pt.lon,
        east: lv.east,
        north: lv.north,
        elevationM: lv.elevation,
        cumDist: prev.cumDist + segLen,
      });
    } else {
      rawLV95.push({
        lat: pt.lat,
        lon: pt.lon,
        east: lv.east,
        north: lv.north,
        elevationM: lv.elevation,
        cumDist: 0,
      });
    }
  }

  if (rawLV95.length < 2) {
    throw new Error('Route has fewer than 2 distinct geospatial points after deduplication.');
  }

  const totalRawDist = rawLV95[rawLV95.length - 1]!.cumDist;
  const stationCount = Math.max(2, Math.floor(totalRawDist / spacing) + 1);

  // 2. Resample uniformly along Catmull-Rom spline in LV95 + WGS84
  const sampled: Array<{
    distanceM: number;
    lat: number;
    lon: number;
    east: number;
    north: number;
    elevationM: number;
  }> = [];

  let segIdx = 0;
  const lastIdx = rawLV95.length - 1;

  for (let i = 0; i < stationCount; i++) {
    const targetD = i === stationCount - 1 ? totalRawDist : i * spacing;
    while (segIdx < lastIdx - 1 && rawLV95[segIdx + 1]!.cumDist < targetD) {
      segIdx++;
    }

    const p1 = rawLV95[segIdx]!;
    const p2 = rawLV95[segIdx + 1]!;
    const p0 = rawLV95[Math.max(0, segIdx - 1)]!;
    const p3 = rawLV95[Math.min(lastIdx, segIdx + 2)]!;

    const segSpan = p2.cumDist - p1.cumDist;
    const t = segSpan > 1e-6 ? Math.max(0, Math.min(1, (targetD - p1.cumDist) / segSpan)) : 0;

    sampled.push({
      distanceM: targetD,
      lat: catmullRom(p0.lat, p1.lat, p2.lat, p3.lat, t),
      lon: catmullRom(p0.lon, p1.lon, p2.lon, p3.lon, t),
      east: catmullRom(p0.east, p1.east, p2.east, p3.east, t),
      north: catmullRom(p0.north, p1.north, p2.north, p3.north, t),
      elevationM: p1.elevationM + (p2.elevationM - p1.elevationM) * t,
    });
  }

  // 3. Recompute exact arc-length on resampled spline & smooth elevation
  let exactDist = 0;
  sampled[0]!.distanceM = 0;
  for (let i = 1; i < sampled.length; i++) {
    const prev = sampled[i - 1]!;
    const curr = sampled[i]!;
    exactDist += Math.hypot(curr.east - prev.east, curr.north - prev.north);
    curr.distanceM = exactDist;
  }

  const smoothedElevations = savitzkyGolaySmooth(
    sampled.map((s) => s.elevationM),
    smoothWindow,
  );

  // 4. Compute grade, heading, curvature, bounds, and ascent/descent metrics
  let minEast = Infinity;
  let maxEast = -Infinity;
  let minNorth = Infinity;
  let maxNorth = -Infinity;
  let minElevationM = Infinity;
  let maxElevationM = -Infinity;
  let totalAscentM = 0;
  let totalDescentM = 0;

  const stations: RouteStation[] = new Array(sampled.length);

  for (let i = 0; i < sampled.length; i++) {
    const curr = sampled[i]!;
    const ele = smoothedElevations[i]!;

    const prevIdx = Math.max(0, i - 1);
    const nextIdx = Math.min(sampled.length - 1, i + 1);
    const prev = sampled[prevIdx]!;
    const next = sampled[nextIdx]!;

    const dDist = next.distanceM - prev.distanceM;
    const dEle = smoothedElevations[nextIdx]! - smoothedElevations[prevIdx]!;
    const rawGrade = dDist > 1e-4 ? dEle / dDist : 0;
    const grade = Math.max(-maxGradeClamp, Math.min(maxGradeClamp, rawGrade));

    // Compass heading clockwise from North: atan2(dEast, dNorth)
    const headingRad = normalizeAngleRad(
      Math.atan2(next.east - prev.east, next.north - prev.north),
    );

    const curvature =
      i > 0 && i < sampled.length - 1
        ? signedMengerCurvature(
            prev.east,
            prev.north,
            curr.east,
            curr.north,
            next.east,
            next.north,
          )
        : 0;

    if (curr.east < minEast) minEast = curr.east;
    if (curr.east > maxEast) maxEast = curr.east;
    if (curr.north < minNorth) minNorth = curr.north;
    if (curr.north > maxNorth) maxNorth = curr.north;
    if (ele < minElevationM) minElevationM = ele;
    if (ele > maxElevationM) maxElevationM = ele;

    if (i > 0) {
      const stepEle = ele - smoothedElevations[i - 1]!;
      if (stepEle > 0) totalAscentM += stepEle;
      else totalDescentM += -stepEle;
    }

    stations[i] = {
      distanceM: curr.distanceM,
      lat: curr.lat,
      lon: curr.lon,
      east: curr.east,
      north: curr.north,
      elevationM: ele,
      grade,
      curvature,
      headingRad,
      roadWidthM: defaultRoadWidthM,
      surface: defaultSurface,
      structure: defaultStructure,
    };
  }

  // Smooth extreme curvature jitter with a 3-point moving average
  if (stations.length >= 3) {
    const rawCurv = stations.map((s) => s.curvature);
    for (let i = 1; i < stations.length - 1; i++) {
      stations[i]!.curvature =
        0.25 * rawCurv[i - 1]! + 0.5 * rawCurv[i]! + 0.25 * rawCurv[i + 1]!;
    }
  }

  // Merge out-and-back / repeated passes onto ONE shared road centerline
  deduplicateSharedRoadStations(stations);

  const first = stations[0]!;
  const swissCount = stations.reduce(
    (acc, s) => acc + (isWithinSwitzerland(s.lat, s.lon) ? 1 : 0),
    0,
  );

  const pkg: RoutePackage = {
    id: options.id ?? `route-${Date.now()}`,
    name: options.name ?? parsed.name,
    isSwiss: swissCount >= stations.length * 0.5,
    stationSpacingM: spacing,
    totalDistanceM: stations[stations.length - 1]!.distanceM,
    totalAscentM,
    totalDescentM,
    minElevationM,
    maxElevationM,
    originLV95: {
      east: first.east,
      north: first.north,
      elevation: first.elevationM,
    },
    boundsLV95: { minEast, maxEast, minNorth, maxNorth },
    stations,
  };

  if (parsed.description) pkg.description = parsed.description;
  if (options.region) pkg.region = options.region;

  return pkg;
}

function lerpAngleRad(a: number, b: number, t: number): number {
  let diff = (b - a) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return normalizeAngleRad(a + diff * t);
}

/**
 * Zero-allocation O(log N) route station sampler for the 60 Hz physics & render loop.
 * Writes linearly interpolated route telemetry at arc-length `distanceM` into `out`.
 */
export function sampleRouteAtDistance(
  route: RoutePackage,
  distanceM: number,
  out: RouteStation,
): RouteStation {
  const stations = route.stations;
  const lastIdx = stations.length - 1;

  if (distanceM <= 0) {
    Object.assign(out, stations[0]!);
    return out;
  }
  if (distanceM >= route.totalDistanceM) {
    Object.assign(out, stations[lastIdx]!);
    return out;
  }

  // Binary search for bracketing stations
  let lo = 0;
  let hi = lastIdx;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (stations[mid]!.distanceM <= distanceM) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  const s0 = stations[lo]!;
  const s1 = stations[hi]!;
  const span = s1.distanceM - s0.distanceM;
  const t = span > 1e-6 ? (distanceM - s0.distanceM) / span : 0;

  out.distanceM = distanceM;
  out.lat = s0.lat + (s1.lat - s0.lat) * t;
  out.lon = s0.lon + (s1.lon - s0.lon) * t;
  out.east = s0.east + (s1.east - s0.east) * t;
  out.north = s0.north + (s1.north - s0.north) * t;
  out.elevationM = s0.elevationM + (s1.elevationM - s0.elevationM) * t;
  out.grade = s0.grade + (s1.grade - s0.grade) * t;
  out.curvature = s0.curvature + (s1.curvature - s0.curvature) * t;
  out.headingRad = lerpAngleRad(s0.headingRad, s1.headingRad, t);
  out.roadWidthM = s0.roadWidthM + (s1.roadWidthM - s0.roadWidthM) * t;
  out.surface = t < 0.5 ? s0.surface : s1.surface;
  out.structure = t < 0.5 ? s0.structure : s1.structure;
  if (s0.placeName !== undefined) {
    out.placeName = s0.placeName;
  } else {
    delete out.placeName;
  }

  return out;
}
