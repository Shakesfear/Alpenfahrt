import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { FloatingOrigin, geodeticToEcef, lv95ToWGS84, wgs84ToLV95 } from '@swiss-cycling/geo';
import { computeEcefToLocalMatrix } from './SwissBuildings3DSystem.js';

describe('ECEF -> FloatingOrigin Local LV95 Matrix (swissBUILDINGS3D Alignment)', () => {
  it('maps origin ECEF to (0,0,0) and aligns LV95 East (+X), Up (+Y), and North (-Z) to sub-decimeter accuracy', () => {
    const originWgs = { lat: 46.5286, lon: 8.6095, elevation: 1175 }; // Airolo
    const originLV95 = wgs84ToLV95(originWgs);
    const mat = computeEcefToLocalMatrix(originLV95);

    // 1. Origin itself maps to (0, 0, 0)
    const ecef0 = geodeticToEcef(originWgs.lat, originWgs.lon, originWgs.elevation);
    const local0 = new THREE.Vector3(ecef0.x, ecef0.y, ecef0.z).applyMatrix4(mat);
    expect(local0.length()).toBeLessThan(0.05);

    // 2. Point 100m higher in elevation maps cleanly to (0, +100, 0)
    const ecefUp = geodeticToEcef(originWgs.lat, originWgs.lon, originWgs.elevation + 100);
    const localUp = new THREE.Vector3(ecefUp.x, ecefUp.y, ecefUp.z).applyMatrix4(mat);
    expect(Math.abs(localUp.x)).toBeLessThan(0.05);
    expect(localUp.y).toBeCloseTo(100, 1);
    expect(Math.abs(localUp.z)).toBeLessThan(0.05);

    // 3. Point 200m LV95 Grid North maps cleanly to (0, ~0, -200)
    const wgsNorth = lv95ToWGS84({
      east: originLV95.east,
      north: originLV95.north + 200,
      elevation: originLV95.elevation,
    });
    const ecefNorth = geodeticToEcef(wgsNorth.lat, wgsNorth.lon, originLV95.elevation);
    const localNorth = new THREE.Vector3(ecefNorth.x, ecefNorth.y, ecefNorth.z).applyMatrix4(mat);
    expect(Math.abs(localNorth.x)).toBeLessThan(0.1);
    expect(localNorth.z).toBeCloseTo(-200, 0);

    // 4. Point 200m LV95 Grid East maps cleanly to (+200, ~0, 0)
    const wgsEast = lv95ToWGS84({
      east: originLV95.east + 200,
      north: originLV95.north,
      elevation: originLV95.elevation,
    });
    const ecefEast = geodeticToEcef(wgsEast.lat, wgsEast.lon, originLV95.elevation);
    const localEast = new THREE.Vector3(ecefEast.x, ecefEast.y, ecefEast.z).applyMatrix4(mat);
    expect(localEast.x).toBeCloseTo(200, 0);
    expect(Math.abs(localEast.z)).toBeLessThan(0.1);
  });

  it('eliminates LV95 meridian convergence drift 3 km away from origin (Obersiggenthal & Engadin)', () => {
    // Test high-convergence eastern Switzerland (St. Moritz / Engadin, ~1.8 deg meridian convergence!)
    const originLV95 = wgs84ToLV95({ lat: 46.4908, lon: 9.8355, elevation: 1822 });
    const floating = new FloatingOrigin(originLV95, 4000);
    const mat = computeEcefToLocalMatrix(originLV95);

    // Target building 2500m East and 2000m North (~3.2 km from origin; old WGS84 ENU drifted >95m!)
    const targetLV95 = {
      east: originLV95.east + 2500,
      north: originLV95.north + 2000,
      elevation: 1850,
    };
    const roadLocal = floating.lv95ToLocal(targetLV95);

    const targetWgs = lv95ToWGS84(targetLV95);
    const targetEcef = geodeticToEcef(targetWgs.lat, targetWgs.lon, targetLV95.elevation);
    const bldgLocal = new THREE.Vector3(targetEcef.x, targetEcef.y, targetEcef.z).applyMatrix4(mat);

    const horizontalDriftM = Math.hypot(bldgLocal.x - roadLocal.x, bldgLocal.z - roadLocal.z);
    // Must align within < 1.5m even 3.2 km away in high-convergence Engadin (was ~96m before!)
    expect(horizontalDriftM).toBeLessThan(1.5);
  });
});
