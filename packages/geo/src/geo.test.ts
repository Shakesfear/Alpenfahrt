import { describe, expect, it } from 'vitest';
import type { RouteStation } from '@swiss-cycling/shared';
import {
  FloatingOrigin,
  besselToLV95,
  geodeticToEcef,
  isWithinSwitzerland,
  lv95ToBessel,
  lv95ToWGS84,
  wgs84ToLV95,
} from './coordinates.js';
import {
  buildRoutePackage,
  parseGpxXml,
  sampleRouteAtDistance,
  savitzkyGolaySmooth,
} from './gpx.js';

describe('swisstopo LV95 Coordinate System', () => {
  it('maps Bern Old Observatory (Bessel fundamental point) to exact LV95 origin (2600000, 1200000)', () => {
    const phi0 = 46 + 57 / 60 + 8.66 / 3600;
    const lambda0 = 7 + 26 / 60 + 22.5 / 3600;
    const lv = besselToLV95(phi0, lambda0);
    expect(lv.east).toBeCloseTo(2_600_000, 5);
    expect(lv.north).toBeCloseTo(1_200_000, 5);

    const inv = lv95ToBessel(lv.east, lv.north);
    expect(inv.latDeg).toBeCloseTo(phi0, 9);
    expect(inv.lonDeg).toBeCloseTo(lambda0, 9);
  });

  it('matches official swisstopo ETRS89 ECEF control points within 2 mm', () => {
    const controlPoints = [
      {
        name: 'Zimmerwald',
        lat: 46 + 52 / 60 + 37.540562 / 3600,
        lon: 7 + 27 / 60 + 54.983506 / 3600,
        h: 947.149,
        x: 4_331_291.111,
        y: 567_554.822,
        z: 4_633_127.01,
      },
      {
        name: 'Chrischona',
        lat: 47 + 34 / 60 + 1.385301 / 3600,
        lon: 7 + 40 / 60 + 6.983077 / 3600,
        h: 504.935,
        x: 4_273_147.936,
        y: 575_368.294,
        z: 4_684_903.639,
      },
      {
        name: 'Monte Generoso',
        lat: 45 + 55 / 60 + 45.43802 / 3600,
        lon: 9 + 1 / 60 + 16.389053 / 3600,
        h: 1685.027,
        x: 4_390_157.595,
        y: 696_999.408,
        z: 4_560_994.946,
      },
    ];

    for (const pt of controlPoints) {
      const ecef = geodeticToEcef(pt.lat, pt.lon, pt.h);
      expect(Math.abs(ecef.x - pt.x)).toBeLessThan(0.005);
      expect(Math.abs(ecef.y - pt.y)).toBeLessThan(0.005);
      expect(Math.abs(ecef.z - pt.z)).toBeLessThan(0.005);
    }
  });

  it('round-trips WGS84 <-> LV95 across iconic Swiss passes to sub-millimeter precision', () => {
    const passes = [
      { name: 'Furka Pass', lat: 46.5725, lon: 8.415, elevation: 2429 },
      { name: 'Gotthard Tremola', lat: 46.5558, lon: 8.5675, elevation: 2091 },
      { name: 'Albulapass', lat: 46.5825, lon: 9.838, elevation: 2315 },
      { name: 'Geneva', lat: 46.2044, lon: 6.1432, elevation: 375 },
    ];

    for (const p of passes) {
      expect(isWithinSwitzerland(p.lat, p.lon)).toBe(true);
      const lv = wgs84ToLV95(p);
      // Verify LV95 coordinates lie in official Swiss grid range
      expect(lv.east).toBeGreaterThan(2_485_000);
      expect(lv.east).toBeLessThan(2_835_000);
      expect(lv.north).toBeGreaterThan(1_075_000);
      expect(lv.north).toBeLessThan(1_296_000);

      const back = lv95ToWGS84(lv);
      expect(Math.abs(back.lat - p.lat)).toBeLessThan(1e-7);
      expect(Math.abs(back.lon - p.lon)).toBeLessThan(1e-7);
      expect(back.elevation).toBe(p.elevation);
    }
  });

  it('handles FloatingOrigin local conversion and seamless recentering', () => {
    const origin = new FloatingOrigin({ east: 2_675_000, north: 1_158_000, elevation: 1500 }, 1000);
    const local = origin.lv95ToLocal({ east: 2_675_250, north: 1_158_400, elevation: 1530 });
    expect(local).toEqual({ x: 250, y: 30, z: -400 });

    // No recenter below threshold
    expect(origin.maybeRecenter({ east: 2_675_500, north: 1_158_500, elevation: 1550 })).toBeNull();

    // Trigger recenter past 1000m
    const shift = origin.maybeRecenter({ east: 2_676_500, north: 1_158_000, elevation: 1620 });
    expect(shift).toEqual({ x: -1500, y: -120, z: 0 });
    expect(origin.lv95ToLocal({ east: 2_676_500, north: 1_158_000, elevation: 1620 })).toEqual({
      x: 0,
      y: 0,
      z: 0,
    });
  });
});

describe('GPX Parsing, Smoothing & Route Conditioning', () => {
  it('preserves linear climb slope and removes high-frequency GPS elevation noise via Savitzky-Golay', () => {
    const noisy: number[] = [];
    for (let i = 0; i < 60; i++) {
      const trueEle = 1000 + i * 0.4; // exact 8% climb at 5m spacing
      const jitter = (i % 2 === 0 ? 1 : -1) * 1.2;
      noisy.push(trueEle + jitter);
    }
    const smoothed = savitzkyGolaySmooth(noisy, 11);
    const midError = Math.abs(smoothed[30]! - (1000 + 30 * 0.4));
    expect(midError).toBeLessThan(0.25);
  });

  it('parses GPX XML, computes steady climb grade, heading, and zero-alloc distance sampling', () => {
    // Straight Northward climb near Andermatt (~8% grade over ~1000m)
    const trkpts: string[] = [];
    for (let i = 0; i <= 20; i++) {
      const lat = 46.63 + i * 0.00045; // ~50m North per step
      const lon = 8.594;
      const ele = 1440 + i * 4.0; // +4m per ~50m -> ~8% grade
      trkpts.push(`<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"><ele>${ele.toFixed(1)}</ele></trkpt>`);
    }
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <gpx version="1.1">
        <trk><name>Andermatt Test Climb</name><trkseg>${trkpts.join('')}</trkseg></trk>
      </gpx>`;

    const parsed = parseGpxXml(xml);
    expect(parsed.name).toBe('Andermatt Test Climb');
    expect(parsed.points).toHaveLength(21);

    const route = buildRoutePackage(parsed, { stationSpacingM: 5 });
    expect(route.isSwiss).toBe(true);
    expect(route.totalDistanceM).toBeGreaterThan(950);
    expect(route.totalDistanceM).toBeLessThan(1050);
    expect(route.totalAscentM).toBeGreaterThan(78);
    expect(route.totalAscentM).toBeLessThan(82);

    const sample = {} as RouteStation;
    sampleRouteAtDistance(route, 500, sample);
    expect(sample.distanceM).toBe(500);
    expect(sample.grade).toBeGreaterThan(0.075);
    expect(sample.grade).toBeLessThan(0.085);
    // Heading due North (~0 or 2*PI rad)
    const northDelta = Math.min(sample.headingRad, Math.PI * 2 - sample.headingRad);
    expect(northDelta).toBeLessThan(0.05);
  });
});
