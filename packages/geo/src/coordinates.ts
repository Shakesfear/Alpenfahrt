import {
  SWITZERLAND_WGS84_BOUNDS,
  type LocalVec3,
  type LV95Coordinate,
  type WGS84Coordinate,
} from '@swiss-cycling/shared';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;

// WGS84 / GRS80 ellipsoid parameters
const WGS84_A = 6378137.0;
const WGS84_F = 1 / 298.257223563;
const WGS84_E2 = 2 * WGS84_F - WGS84_F * WGS84_F;

// Bessel 1841 ellipsoid parameters (CH1903+ / LV95)
const BESSEL_A = 6377397.155;
const BESSEL_E2 = 0.006674372230614;
const BESSEL_E = Math.sqrt(BESSEL_E2);

// Official swisstopo 3-parameter Helmert shift (CH1903+ -> ETRS89/WGS84) in meters
const HELMERT_DX = 674.374;
const HELMERT_DY = 15.056;
const HELMERT_DZ = 405.346;

// Average Swiss geoid undulation (ellipsoidal h - orthometric H) for horizontal datum shift
const SWISS_MEAN_GEOID_UNDULATION_M = 49.55;

// Bern Old Observatory fundamental origin on Bessel 1841 (46°57'08.66"N, 7°26'22.50"E)
const PHI0 = (46 + 57 / 60 + 8.66 / 3600) * DEG2RAD;
const LAMBDA0 = (7 + 26 / 60 + 22.5 / 3600) * DEG2RAD;

const FALSE_EASTING = 2_600_000.0;
const FALSE_NORTHING = 1_200_000.0;

// Derived Swiss Oblique Mercator projection constants (swisstopo 2016)
const PROJ_R =
  (BESSEL_A * Math.sqrt(1 - BESSEL_E2)) /
  (1 - BESSEL_E2 * Math.sin(PHI0) * Math.sin(PHI0));

const PROJ_ALPHA = Math.sqrt(
  1 + (BESSEL_E2 / (1 - BESSEL_E2)) * Math.pow(Math.cos(PHI0), 4),
);

const PROJ_B0 = Math.asin(Math.sin(PHI0) / PROJ_ALPHA);

const PROJ_K =
  Math.log(Math.tan(Math.PI / 4 + PROJ_B0 / 2)) -
  PROJ_ALPHA * Math.log(Math.tan(Math.PI / 4 + PHI0 / 2)) +
  ((PROJ_ALPHA * BESSEL_E) / 2) *
    Math.log((1 + BESSEL_E * Math.sin(PHI0)) / (1 - BESSEL_E * Math.sin(PHI0)));

export interface GeocentricECEF {
  x: number;
  y: number;
  z: number;
}

/**
 * Convert ellipsoidal geodetic coordinates (deg, deg, ellipsoidal height m) to ECEF Cartesian (m).
 */
export function geodeticToEcef(
  latDeg: number,
  lonDeg: number,
  ellipsoidalHeightM: number,
  a = WGS84_A,
  e2 = WGS84_E2,
): GeocentricECEF {
  const phi = latDeg * DEG2RAD;
  const lambda = lonDeg * DEG2RAD;
  const sinPhi = Math.sin(phi);
  const cosPhi = Math.cos(phi);
  const n = a / Math.sqrt(1 - e2 * sinPhi * sinPhi);

  return {
    x: (n + ellipsoidalHeightM) * cosPhi * Math.cos(lambda),
    y: (n + ellipsoidalHeightM) * cosPhi * Math.sin(lambda),
    z: (n * (1 - e2) + ellipsoidalHeightM) * sinPhi,
  };
}

/**
 * Convert ECEF Cartesian (m) to ellipsoidal geodetic coordinates (deg, deg, ellipsoidal height m).
 */
export function ecefToGeodetic(
  x: number,
  y: number,
  z: number,
  a = WGS84_A,
  e2 = WGS84_E2,
): { latDeg: number; lonDeg: number; ellipsoidalHeightM: number } {
  const p = Math.hypot(x, y);
  const lambda = Math.atan2(y, x);
  let phi = Math.atan2(z, p * (1 - e2));
  let h = 0;

  for (let i = 0; i < 8; i++) {
    const sinPhi = Math.sin(phi);
    const n = a / Math.sqrt(1 - e2 * sinPhi * sinPhi);
    const nextPhi = Math.atan2(z + e2 * n * sinPhi, p);
    h = p / Math.cos(nextPhi) - n;
    if (Math.abs(nextPhi - phi) < 1e-13) {
      phi = nextPhi;
      break;
    }
    phi = nextPhi;
  }

  return {
    latDeg: phi * RAD2DEG,
    lonDeg: lambda * RAD2DEG,
    ellipsoidalHeightM: h,
  };
}

/**
 * Rigorous swisstopo Bessel 1841 ellipsoidal (deg) -> LV95 (Easting, Northing) projection.
 */
export function besselToLV95(
  latDeg: number,
  lonDeg: number,
): { east: number; north: number } {
  const phi = latDeg * DEG2RAD;
  const lambda = lonDeg * DEG2RAD;
  const sinPhi = Math.sin(phi);

  const s =
    PROJ_ALPHA * Math.log(Math.tan(Math.PI / 4 + phi / 2)) -
    ((PROJ_ALPHA * BESSEL_E) / 2) *
      Math.log((1 + BESSEL_E * sinPhi) / (1 - BESSEL_E * sinPhi)) +
    PROJ_K;

  const b = 2 * (Math.atan(Math.exp(s)) - Math.PI / 4);
  const l = PROJ_ALPHA * (lambda - LAMBDA0);

  const sinB = Math.sin(b);
  const cosB = Math.cos(b);
  const sinB0 = Math.sin(PROJ_B0);
  const cosB0 = Math.cos(PROJ_B0);
  const sinL = Math.sin(l);
  const cosL = Math.cos(l);

  const lBar = Math.atan2(cosB * sinL, sinB0 * sinB + cosB0 * cosB * cosL);
  const bBar = Math.asin(
    Math.max(-1, Math.min(1, cosB0 * sinB - sinB0 * cosB * cosL)),
  );

  const east = PROJ_R * lBar + FALSE_EASTING;
  const north =
    (PROJ_R / 2) * Math.log((1 + Math.sin(bBar)) / (1 - Math.sin(bBar))) +
    FALSE_NORTHING;

  return { east, north };
}

/**
 * Rigorous swisstopo LV95 (Easting, Northing) -> Bessel 1841 ellipsoidal (deg) inverse projection.
 */
export function lv95ToBessel(
  east: number,
  north: number,
): { latDeg: number; lonDeg: number } {
  const lBar = (east - FALSE_EASTING) / PROJ_R;
  const bBar = 2 * (Math.atan(Math.exp((north - FALSE_NORTHING) / PROJ_R)) - Math.PI / 4);

  const sinBBar = Math.sin(bBar);
  const cosBBar = Math.cos(bBar);
  const sinLBar = Math.sin(lBar);
  const cosLBar = Math.cos(lBar);
  const sinB0 = Math.sin(PROJ_B0);
  const cosB0 = Math.cos(PROJ_B0);

  const b = Math.asin(
    Math.max(-1, Math.min(1, cosB0 * sinBBar + sinB0 * cosBBar * cosLBar)),
  );
  const l = Math.atan2(
    cosBBar * sinLBar,
    cosB0 * cosBBar * cosLBar - sinB0 * sinBBar,
  );

  const lambda = LAMBDA0 + l / PROJ_ALPHA;
  const s = (Math.log(Math.tan(Math.PI / 4 + b / 2)) - PROJ_K) / PROJ_ALPHA;

  let phi = b;
  for (let i = 0; i < 8; i++) {
    const sinPhi = Math.sin(phi);
    const nextPhi =
      2 *
        Math.atan(
          Math.exp(
            s +
              (BESSEL_E / 2) *
                Math.log((1 + BESSEL_E * sinPhi) / (1 - BESSEL_E * sinPhi)),
          ),
        ) -
      Math.PI / 2;
    if (Math.abs(nextPhi - phi) < 1e-14) {
      phi = nextPhi;
      break;
    }
    phi = nextPhi;
  }

  return { latDeg: phi * RAD2DEG, lonDeg: lambda * RAD2DEG };
}

/**
 * Convert WGS84/ETRS89 (lat, lon, orthometric elevation m) to Swiss LV95 (EPSG:2056).
 * Preserves orthometric elevation while applying exact Helmert datum shift + oblique Mercator.
 */
export function wgs84ToLV95(coord: WGS84Coordinate): LV95Coordinate {
  const orthoH = coord.elevation ?? 0;
  const ecefW = geodeticToEcef(
    coord.lat,
    coord.lon,
    orthoH + SWISS_MEAN_GEOID_UNDULATION_M,
    WGS84_A,
    WGS84_E2,
  );

  const bessel = ecefToGeodetic(
    ecefW.x - HELMERT_DX,
    ecefW.y - HELMERT_DY,
    ecefW.z - HELMERT_DZ,
    BESSEL_A,
    BESSEL_E2,
  );

  const { east, north } = besselToLV95(bessel.latDeg, bessel.lonDeg);
  return { east, north, elevation: orthoH };
}

/**
 * Convert Swiss LV95 (EPSG:2056) back to WGS84/ETRS89 (lat, lon, orthometric elevation m).
 */
export function lv95ToWGS84(coord: LV95Coordinate): Required<WGS84Coordinate> {
  const bessel = lv95ToBessel(coord.east, coord.north);
  const ecefB = geodeticToEcef(
    bessel.latDeg,
    bessel.lonDeg,
    coord.elevation,
    BESSEL_A,
    BESSEL_E2,
  );

  const wgs = ecefToGeodetic(
    ecefB.x + HELMERT_DX,
    ecefB.y + HELMERT_DY,
    ecefB.z + HELMERT_DZ,
    WGS84_A,
    WGS84_E2,
  );

  return {
    lat: wgs.latDeg,
    lon: wgs.lonDeg,
    elevation: coord.elevation,
  };
}

/**
 * Check whether a WGS84 point falls within Switzerland / Liechtenstein bounds.
 */
export function isWithinSwitzerland(lat: number, lon: number): boolean {
  return (
    lat >= SWITZERLAND_WGS84_BOUNDS.minLat &&
    lat <= SWITZERLAND_WGS84_BOUNDS.maxLat &&
    lon >= SWITZERLAND_WGS84_BOUNDS.minLon &&
    lon <= SWITZERLAND_WGS84_BOUNDS.maxLon
  );
}

/**
 * Floating-Origin transform keeping Three.js world coordinates near (0,0,0) to prevent 32-bit float jitter.
 * Convention: right-handed Y-up (+X = East, +Y = Up/Elevation, -Z = North).
 */
export class FloatingOrigin {
  private origin: LV95Coordinate;
  public readonly recenterThresholdM: number;

  constructor(initialOrigin: LV95Coordinate, recenterThresholdM = 4000) {
    this.origin = { ...initialOrigin };
    this.recenterThresholdM = recenterThresholdM;
  }

  public getOrigin(): Readonly<LV95Coordinate> {
    return this.origin;
  }

  public lv95ToLocal(coord: LV95Coordinate, out?: LocalVec3): LocalVec3 {
    const x = coord.east - this.origin.east || 0;
    const y = coord.elevation - this.origin.elevation || 0;
    const z = -(coord.north - this.origin.north) || 0;
    if (out) {
      out.x = x;
      out.y = y;
      out.z = z;
      return out;
    }
    return { x, y, z };
  }

  public localToLV95(local: LocalVec3): LV95Coordinate {
    return {
      east: this.origin.east + local.x,
      north: this.origin.north - local.z,
      elevation: this.origin.elevation + local.y,
    };
  }

  /**
   * Re-centers origin if the current LV95 position has drifted beyond recenterThresholdM.
   * Returns the local-space delta to add to existing scene objects (or null if no shift needed).
   */
  public maybeRecenter(currentLV95: LV95Coordinate): LocalVec3 | null {
    const dx = currentLV95.east - this.origin.east;
    const dz = -(currentLV95.north - this.origin.north);
    const planarDist = Math.hypot(dx, dz);

    if (planarDist < this.recenterThresholdM) {
      return null;
    }

    const dy = currentLV95.elevation - this.origin.elevation;
    this.origin = {
      east: currentLV95.east,
      north: currentLV95.north,
      elevation: currentLV95.elevation,
    };

    // Existing scene objects must shift by (-dx, -dy, -dz) so the cyclist sits back at (0,0,0)
    return { x: -dx || 0, y: -dy || 0, z: -dz || 0 };
  }
}
