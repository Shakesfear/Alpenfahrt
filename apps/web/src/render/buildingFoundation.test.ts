import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  attachBuildingIdAttribute,
  attachWallBoundsAttribute,
  buildFoundationSkirtGeometry,
} from './buildingFoundation.js';

describe('buildFoundationSkirtGeometry & attachBuildingIdAttribute', () => {
  it('assigns one uniform building ID per connected house and distinct IDs for separate houses', () => {
    const houseA = new THREE.BoxGeometry(18, 6, 12).toNonIndexed();
    houseA.translate(0, 3, 0);
    const houseB = new THREE.BoxGeometry(14, 6, 10).toNonIndexed();
    houseB.translate(30, 3, 0);

    const pA = houseA.getAttribute('position') as THREE.BufferAttribute;
    const pB = houseB.getAttribute('position') as THREE.BufferAttribute;
    const mergedPos = new Float32Array((pA.count + pB.count) * 3);
    mergedPos.set(pA.array as Float32Array, 0);
    mergedPos.set(pB.array as Float32Array, pA.count * 3);
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(mergedPos, 3));

    const ids = attachBuildingIdAttribute(merged, 3);
    const idA = ids.getX(0);
    const idB = ids.getX(pA.count);
    expect(idA).not.toBe(idB);
    for (let i = 0; i < pA.count; i++) expect(ids.getX(i)).toBe(idA);
    for (let i = pA.count; i < pA.count + pB.count; i++) expect(ids.getX(i)).toBe(idB);
  });
  it('extrudes downward foundation walls only below ground-floor wall bottoms and skips roofs & upper stories', () => {
    // 2-story stepped building: ground floor y=[0, 4], upper setback story y=[4, 8]
    const gnd = new THREE.BoxGeometry(8, 4, 8);
    gnd.translate(0, 2, 0);
    const upper = new THREE.BoxGeometry(5, 4, 5);
    upper.translate(0, 6, 0);

    // Merge non-indexed positions into one BufferGeometry
    const g1 = gnd.toNonIndexed();
    const g2 = upper.toNonIndexed();
    const p1 = g1.getAttribute('position') as THREE.BufferAttribute;
    const p2 = g2.getAttribute('position') as THREE.BufferAttribute;
    const mergedPos = new Float32Array((p1.count + p2.count) * 3);
    mergedPos.set(p1.array as Float32Array, 0);
    mergedPos.set(p2.array as Float32Array, p1.count * 3);
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(mergedPos, 3));

    const skirt = buildFoundationSkirtGeometry(merged, new THREE.Vector3(0, 1, 0), 4.5);
    expect(skirt).not.toBeNull();

    const bbox = new THREE.Box3();
    const pos = skirt!.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      bbox.expandByPoint(new THREE.Vector3().fromBufferAttribute(pos, i));
    }

    // Foundation MUST start at ground y = 0 (NOT upper story y = 4!) and extend down to y = -4.5
    expect(bbox.max.y).toBeCloseTo(0, 3);
    expect(bbox.min.y).toBeCloseTo(-4.5, 3);
    // Only the 4 ground-floor walls -> 4 quads = 16 vertices (0 upper-floor plinths!)
    expect(pos.count).toBe(16);
  });

  it('attaches accurate per-panel wall corner margins, ground height, and roof clearance', () => {
    const box = new THREE.BoxGeometry(10, 6, 8);
    box.translate(0, 3, 0);
    attachBuildingIdAttribute(box, 1);
    const bounded = attachWallBoundsAttribute(box, new THREE.Vector3(0, 1, 0));

    const bounds = bounded.getAttribute('aWallBounds') as THREE.BufferAttribute;
    const pos = bounded.getAttribute('position') as THREE.BufferAttribute;
    const norm = bounded.getAttribute('normal') as THREE.BufferAttribute;
    expect(bounds).toBeDefined();
    expect(bounds.itemSize).toBe(4);

    let checkedWallVerts = 0;
    for (let i = 0; i < pos.count; i++) {
      if (Math.abs(norm.getY(i)) > 0.5) continue; // Skip top/bottom roof/floor
      checkedWallVerts++;
      const uLeft = bounds.getX(i);
      const uRight = bounds.getY(i);
      const vAbove = bounds.getZ(i);
      const distRoof = bounds.getW(i);
      // Every wall panel is either 10m or 8m wide
      const panelW = uLeft + uRight;
      expect(panelW === 10 || panelW === 8 || Math.abs(panelW - 10) < 0.01 || Math.abs(panelW - 8) < 0.01).toBe(true);
      // Ground vertices have vAbove ~ 0 and distRoof ~ 6; roof-edge vertices have vAbove ~ 6 and distRoof ~ 0
      if (pos.getY(i) < 1) {
        expect(vAbove).toBeCloseTo(0, 2);
        expect(distRoof).toBeCloseTo(6, 2);
      } else {
        expect(vAbove).toBeCloseTo(6, 2);
        expect(distRoof).toBeCloseTo(0, 2);
      }
    }
    expect(checkedWallVerts).toBeGreaterThanOrEqual(24);
  });
});
