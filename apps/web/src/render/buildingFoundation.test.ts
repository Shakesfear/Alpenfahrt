import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildFoundationSkirtGeometry } from './buildingFoundation.js';

describe('buildFoundationSkirtGeometry (Hillside House Cellar Plinth)', () => {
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
});
