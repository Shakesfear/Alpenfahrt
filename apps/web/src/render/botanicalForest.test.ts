import { describe, expect, it } from 'vitest';
import { createSwissTerrainPbrSuite } from './terrainMaterials.js';
import {
  createBotanicalBeechCrownGeometry,
  createBotanicalBeechTrunkGeometry,
  createBotanicalSpruceCrownGeometry,
  createBotanicalSpruceTrunkGeometry,
  createDenseForestGroveGeometry,
} from './botanicalTrees.js';

describe('Option 1 Photorealism: PBR Terrain Splatting & Botanical Tree Geometries', () => {
  it('generates seamless 4-biome Swiss PBR terrain albedo + normal/height textures with valid data', () => {
    const suite = createSwissTerrainPbrSuite(64);
    try {
      expect(suite.meadowAlbedo.image.width).toBe(64);
      expect(suite.meadowNormal.image.width).toBe(64);
      expect(suite.forestAlbedo.image.width).toBe(64);
      expect(suite.rockAlbedo.image.width).toBe(64);

      const mData = suite.meadowAlbedo.image.data as Uint8Array;
      const rNrm = suite.rockNormal.image.data as Uint8Array;
      expect(mData.length).toBe(64 * 64 * 4);
      // Verify rock normal Z channel is positive (>127) across surface
      let posZ = 0;
      for (let i = 2; i < rNrm.length; i += 4) {
        if (rNrm[i]! > 127) posZ++;
      }
      expect(posZ).toBe(64 * 64);
    } finally {
      suite.dispose();
    }
  });

  it('builds valid botanical 3D spruce, multi-forked beech, and 5-tree forest grove geometries with AO vertex colors', () => {
    const geometries = [
      createBotanicalSpruceTrunkGeometry(),
      createBotanicalSpruceCrownGeometry(),
      createBotanicalBeechTrunkGeometry(),
      createBotanicalBeechCrownGeometry(),
      createDenseForestGroveGeometry(),
    ];

    try {
      for (const geom of geometries) {
        const pos = geom.getAttribute('position');
        const norm = geom.getAttribute('normal');
        const idx = geom.getIndex();
        expect(pos).toBeDefined();
        expect(norm).toBeDefined();
        expect(idx).not.toBeNull();
        expect(pos.count).toBeGreaterThan(20);
        expect(idx!.count).toBeGreaterThan(30);
        // Ensure zero NaN coordinates
        for (let i = 0; i < pos.count; i++) {
          expect(Number.isFinite(pos.getX(i))).toBe(true);
          expect(Number.isFinite(pos.getY(i))).toBe(true);
          expect(Number.isFinite(pos.getZ(i))).toBe(true);
        }
      }

      // Crowns & groves carry baked radial/vertical AO vertex colors
      expect(geometries[1]!.getAttribute('color')).toBeDefined();
      expect(geometries[3]!.getAttribute('color')).toBeDefined();
      expect(geometries[4]!.getAttribute('color')).toBeDefined();
    } finally {
      for (const g of geometries) g.dispose();
    }
  });
});
