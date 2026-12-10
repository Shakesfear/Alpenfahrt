import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { geodeticToEcef, wgs84ToLV95 } from '@swiss-cycling/geo';
import { computeEcefToLocalMatrix } from './SwissBuildings3DSystem.js';

describe('ECEF -> FloatingOrigin Local ENU Matrix (swissBUILDINGS3D Alignment)', () => {
  it('maps origin ECEF to (0,0,0) and aligns East (+X), Up (+Y), and North (-Z) to sub-meter accuracy', () => {
    const originWgs = { lat: 46.5286, lon: 8.6095, elevation: 1175 }; // Airolo
    const originLV95 = wgs84ToLV95(originWgs);
    const mat = computeEcefToLocalMatrix(originLV95);

    // 1. Origin itself maps to (0, 0, 0)
    const ecef0 = geodeticToEcef(originWgs.lat, originWgs.lon, originWgs.elevation + 49.5);
    const local0 = new THREE.Vector3(ecef0.x, ecef0.y, ecef0.z).applyMatrix4(mat);
    expect(local0.length()).toBeLessThan(0.05);

    // 2. Point 100m higher in elevation maps cleanly to (0, +100, 0)
    const ecefUp = geodeticToEcef(originWgs.lat, originWgs.lon, originWgs.elevation + 49.5 + 100);
    const localUp = new THREE.Vector3(ecefUp.x, ecefUp.y, ecefUp.z).applyMatrix4(mat);
    expect(Math.abs(localUp.x)).toBeLessThan(0.05);
    expect(localUp.y).toBeCloseTo(100, 1);
    expect(Math.abs(localUp.z)).toBeLessThan(0.05);

    // 3. Point ~111m North (+0.001 deg lat) maps cleanly to (0, ~0, -111)
    const ecefNorth = geodeticToEcef(originWgs.lat + 0.001, originWgs.lon, originWgs.elevation + 49.5);
    const localNorth = new THREE.Vector3(ecefNorth.x, ecefNorth.y, ecefNorth.z).applyMatrix4(mat);
    expect(Math.abs(localNorth.x)).toBeLessThan(0.2);
    expect(localNorth.z).toBeLessThan(-110);
    expect(localNorth.z).toBeGreaterThan(-112);

    // 4. Point ~76m East (+0.001 deg lon at 46.5 deg N) maps cleanly to (+76, ~0, 0)
    const ecefEast = geodeticToEcef(originWgs.lat, originWgs.lon + 0.001, originWgs.elevation + 49.5);
    const localEast = new THREE.Vector3(ecefEast.x, ecefEast.y, ecefEast.z).applyMatrix4(mat);
    expect(localEast.x).toBeGreaterThan(75);
    expect(localEast.x).toBeLessThan(78);
    expect(Math.abs(localEast.z)).toBeLessThan(0.2);
  });
});
