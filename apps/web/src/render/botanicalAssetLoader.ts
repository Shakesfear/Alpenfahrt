import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { Tree as EzTreeClass } from '@dgreenheck/ez-tree';

export interface BotanicalSpeciesAsset {
  trunkGeom: THREE.BufferGeometry;
  leavesGeom: THREE.BufferGeometry;
  barkMap: THREE.Texture | null;
  barkNormalMap: THREE.Texture | null;
  barkRoughnessMap: THREE.Texture | null;
  leafMap: THREE.Texture | null;
  heightM: number;
  radiusM: number;
  textures: THREE.Texture[];
  dispose: () => void;
}

export interface PolyHavenGltfAsset {
  geometry: THREE.BufferGeometry;
  map: THREE.Texture | null;
  normalMap: THREE.Texture | null;
  roughnessMap: THREE.Texture | null;
  alphaMap: THREE.Texture | null;
  dispose: () => void;
}

/**
 * Waits until all provided Three.js textures have decoded images ready for GPU upload / impostor baking.
 */
export function waitForTexturesReady(
  textures: readonly THREE.Texture[],
  timeoutMs = 4000,
): Promise<void> {
  if (typeof window === 'undefined' || textures.length === 0) return Promise.resolve();
  return new Promise((resolve) => {
    const start = performance.now();
    const check = () => {
      let allReady = true;
      for (let i = 0; i < textures.length; i++) {
        const img = textures[i]?.image as { complete?: boolean; naturalWidth?: number; width?: number } | undefined;
        if (!img || (img.naturalWidth !== undefined && img.naturalWidth === 0) || (img.width !== undefined && img.width === 0)) {
          allReady = false;
          break;
        }
        if (img.complete === false) {
          allReady = false;
          break;
        }
      }
      if (allReady || performance.now() - start > timeoutMs) {
        for (const t of textures) t.needsUpdate = true;
        resolve();
        return;
      }
      requestAnimationFrame(check);
    };
    check();
  });
}

function bakeCanopyVertexAo(geom: THREE.BufferGeometry): void {
  geom.computeBoundingBox();
  const bb = geom.boundingBox;
  if (!bb) return;
  const pos = geom.getAttribute('position') as THREE.BufferAttribute;
  const center = new THREE.Vector3();
  bb.getCenter(center);
  const size = new THREE.Vector3();
  bb.getSize(size);
  const maxR = Math.max(0.5, Math.hypot(size.x * 0.5, size.z * 0.5));
  const minY = bb.min.y;
  const spanY = Math.max(0.5, size.y);

  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const rNorm = Math.min(1, Math.hypot(x - center.x, z - center.z) / maxR);
    const yNorm = Math.max(0, Math.min(1, (y - minY) / spanY));
    // Deep realistic interior crown occlusion -> bright sunlit outer & top leaves
    const ao = (0.44 + rNorm * 0.56) * (0.52 + yNorm * 0.56);
    const c = Math.max(0.32, Math.min(1.12, ao));
    colors[i * 3] = c;
    colors[i * 3 + 1] = c;
    colors[i * 3 + 2] = c;
  }
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

function buildEzTreeSpecies(
  TreeCtor: typeof EzTreeClass,
  presetName: string,
  targetHeightM: number,
  tuner?: (tree: EzTreeClass) => void,
): BotanicalSpeciesAsset {
  const tree = new TreeCtor();
  tree.loadPreset(presetName);
  if (tuner) {
    tuner(tree);
    tree.generate();
  }

  // Extract pure geometries (cloning cleanly so we discard ez-tree's WebGL onBeforeCompile materials!)
  const trunkGeom = tree.branchesMesh.geometry.clone();
  const leavesGeom = tree.leavesMesh.geometry.clone();

  // Compute combined bounding box & normalize root to y=0, total height to targetHeightM
  trunkGeom.computeBoundingBox();
  leavesGeom.computeBoundingBox();
  const box = new THREE.Box3();
  if (trunkGeom.boundingBox) box.union(trunkGeom.boundingBox);
  if (leavesGeom.boundingBox) box.union(leavesGeom.boundingBox);

  const rawH = Math.max(0.1, box.max.y - box.min.y);
  const scale = targetHeightM / rawH;
  const yOffset = -box.min.y * scale;

  trunkGeom.scale(scale, scale, scale);
  trunkGeom.translate(0, yOffset, 0);
  leavesGeom.scale(scale, scale, scale);
  leavesGeom.translate(0, yOffset, 0);

  // Strip unused attributes if any & bake volumetric interior crown AO on leaves
  bakeCanopyVertexAo(leavesGeom);

  leavesGeom.computeBoundingBox();
  const finalBox = new THREE.Box3();
  trunkGeom.computeBoundingBox();
  if (trunkGeom.boundingBox) finalBox.union(trunkGeom.boundingBox);
  if (leavesGeom.boundingBox) finalBox.union(leavesGeom.boundingBox);
  const sz = new THREE.Vector3();
  finalBox.getSize(sz);
  const radiusM = Math.max(sz.x, sz.z) * 0.5;

  const bMat = tree.branchesMesh.material as THREE.MeshStandardMaterial | THREE.MeshPhongMaterial;
  const lMat = tree.leavesMesh.material as THREE.MeshStandardMaterial | THREE.MeshPhongMaterial;

  const barkMap = 'map' in bMat ? bMat.map : null;
  const barkNormalMap = 'normalMap' in bMat ? bMat.normalMap : null;
  const barkRoughnessMap = 'roughnessMap' in bMat ? bMat.roughnessMap : null;
  const leafMap = 'map' in lMat ? lMat.map : null;

  // Important: keep ez-tree's cached textures alive (do NOT dispose shared ez-tree textures!),
  // only dispose temporary WebGL materials and raw pre-clone geometries.
  if (barkMap) {
    barkMap.colorSpace = THREE.SRGBColorSpace;
    barkMap.wrapS = THREE.RepeatWrapping;
    barkMap.wrapT = THREE.RepeatWrapping;
  }
  if (leafMap) {
    leafMap.colorSpace = THREE.SRGBColorSpace;
    leafMap.premultiplyAlpha = false;
    leafMap.anisotropy = 4;
  }

  tree.branchesMesh.geometry.dispose();
  tree.leavesMesh.geometry.dispose();
  if (Array.isArray(tree.branchesMesh.material)) {
    tree.branchesMesh.material.forEach((m) => m.dispose());
  } else {
    tree.branchesMesh.material.dispose();
  }
  if (Array.isArray(tree.leavesMesh.material)) {
    tree.leavesMesh.material.forEach((m) => m.dispose());
  } else {
    tree.leavesMesh.material.dispose();
  }

  const textures = [barkMap, barkNormalMap, barkRoughnessMap, leafMap].filter(
    (t): t is THREE.Texture => Boolean(t),
  );

  return {
    trunkGeom,
    leavesGeom,
    barkMap,
    barkNormalMap,
    barkRoughnessMap,
    leafMap,
    heightM: targetHeightM,
    radiusM,
    textures,
    dispose: () => {
      trunkGeom.dispose();
      leavesGeom.dispose();
    },
  };
}

export interface SwissBotanicalAssetPack {
  oak: BotanicalSpeciesAsset;
  pine: BotanicalSpeciesAsset;
  bush: BotanicalSpeciesAsset;
  allTextures: THREE.Texture[];
  dispose: () => void;
}

let cachedPack: SwissBotanicalAssetPack | null = null;
let cachedPackPromise: Promise<SwissBotanicalAssetPack | null> | null = null;

/**
 * Lazily imports `@dgreenheck/ez-tree` (code-split chunk, 100% Node/Vitest-safe!) and
 * generates our 3 photorealistic multi-branching Swiss botanical species (European Oak/Beech,
 * Alpine Pine/Spruce, Roadside Broadleaf Bush) with real 1K bark PBR maps & scanned leaf PNGs.
 */
export function loadSwissBotanicalAssetPack(): Promise<SwissBotanicalAssetPack | null> {
  if (cachedPack) return Promise.resolve(cachedPack);
  if (typeof document === 'undefined' || typeof window === 'undefined' || !window.location?.protocol?.startsWith('http')) {
    return Promise.resolve(null);
  }
  if (cachedPackPromise) return cachedPackPromise;

  cachedPackPromise = import('@dgreenheck/ez-tree')
    .then(({ Tree }) => {
      // 1. European Oak / Beech (~11.5m base height, low-branching lush full summer canopy — no bare lollipop stilts!)
      const oak = buildEzTreeSpecies(Tree, 'Oak Medium', 11.5, (t) => {
        t.options.seed = 35729;
        t.options.branch.start[1] = 0.22;
        t.options.branch.children[0] = 8;
        t.options.branch.sections[0] = 6;
        t.options.branch.sections[1] = 4;
        t.options.branch.sections[2] = 2;
        t.options.branch.segments[0] = 6;
        t.options.branch.segments[1] = 4;
        t.options.branch.segments[2] = 3;
        t.options.leaves.start = 0.08;
        t.options.leaves.count = 28;
        t.options.leaves.size = 6.8;
      });

      // 2. Swiss Alpine Spruce / Pine (~13.5m base height, full low-sweeping evergreen boughs)
      const pine = buildEzTreeSpecies(Tree, 'Pine Medium', 13.5, (t) => {
        t.options.seed = 13977;
        t.options.branch.start[1] = 0.12;
        t.options.branch.children[0] = 42;
        t.options.branch.sections[0] = 8;
        t.options.branch.sections[1] = 4;
        t.options.branch.segments[0] = 6;
        t.options.branch.segments[1] = 4;
        t.options.leaves.start = 0.05;
        t.options.leaves.count = 24;
        t.options.leaves.size = 5.0;
      });

      // 3. Roadside Broadleaf Hedgerow Bush (~3.2m base height, dense leafy bank wall, ~1.4k tris)
      const bush = buildEzTreeSpecies(Tree, 'Bush 1', 3.2, (t) => {
        t.options.seed = 44123;
        t.options.branch.sections[0] = 4;
        t.options.branch.sections[1] = 3;
        t.options.branch.segments[0] = 5;
        t.options.branch.segments[1] = 3;
        t.options.leaves.count = 20;
        t.options.leaves.size = 4.2;
      });

      const allTextures = [...oak.textures, ...pine.textures, ...bush.textures];
      cachedPack = {
        oak,
        pine,
        bush,
        allTextures,
        dispose: () => {
          oak.dispose();
          pine.dispose();
          bush.dispose();
          cachedPack = null;
          cachedPackPromise = null;
        },
      };
      return cachedPack;
    })
    .catch((err) => {
      console.warn('[AlpenRide] Optional ez-tree botanical pack failed to load:', err);
      cachedPackPromise = null;
      return null;
    });

  return cachedPackPromise;
}

export function getCachedSwissBotanicalAssetPack(): SwissBotanicalAssetPack | null {
  return cachedPack;
}

const gltfLoader = new GLTFLoader();

/**
 * Loads a bundled CC0 Poly Haven photogrammetry `.gltf` asset (e.g. alpine granite boulder
 * `rock_07` or woody roadside `shrub_02`), normalizing it to a target unit scale and
 * returning clean geometry + textures ready for WebGPU `InstancedMesh` rendering.
 */
export async function loadPolyHavenGltfAsset(
  url: string,
  targetMaxDimM: number,
  anchorBottom = true,
  alphaMapUrl?: string,
): Promise<PolyHavenGltfAsset | null> {
  if (typeof window === 'undefined' || !window.location?.protocol?.startsWith('http')) {
    return null;
  }
  try {
    const gltf = await gltfLoader.loadAsync(url);
    let bestMesh: THREE.Mesh | null = null;
    let bestVerts = 0;
    gltf.scene.updateMatrixWorld(true);
    gltf.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry) {
        const count = obj.geometry.getAttribute('position')?.count ?? 0;
        if (count > bestVerts) {
          bestVerts = count;
          bestMesh = obj;
        }
      }
    });
    if (!bestMesh) return null;

    const mesh = bestMesh as THREE.Mesh;
    const geom = mesh.geometry.clone();
    geom.applyMatrix4(mesh.matrixWorld);
    geom.computeBoundingBox();
    const bb = geom.boundingBox;
    if (bb) {
      const sz = new THREE.Vector3();
      const ctr = new THREE.Vector3();
      bb.getSize(sz);
      bb.getCenter(ctr);
      const maxDim = Math.max(0.01, sz.x, sz.y, sz.z);
      const s = targetMaxDimM / maxDim;
      geom.translate(-ctr.x, anchorBottom ? -bb.min.y : -ctr.y, -ctr.z);
      geom.scale(s, s, s);
    }
    geom.computeVertexNormals();

    const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as
      | THREE.MeshStandardMaterial
      | undefined;
    const map = mat?.map ?? null;
    const normalMap = mat?.normalMap ?? null;
    const roughnessMap = mat?.roughnessMap ?? null;
    if (map) {
      map.colorSpace = THREE.SRGBColorSpace;
      map.anisotropy = 4;
    }

    let alphaMap: THREE.Texture | null = null;
    if (alphaMapUrl) {
      try {
        alphaMap = await new THREE.TextureLoader().loadAsync(alphaMapUrl);
        alphaMap.flipY = false; // Align with glTF UV convention
        alphaMap.colorSpace = THREE.NoColorSpace;
        alphaMap.anisotropy = 4;
      } catch (err) {
        console.warn(`[AlpenRide] Optional alpha mask skipped (${alphaMapUrl}):`, err);
        alphaMap = null;
      }
    }

    return {
      geometry: geom,
      map,
      normalMap,
      roughnessMap,
      alphaMap,
      dispose: () => {
        geom.dispose();
        map?.dispose();
        normalMap?.dispose();
        roughnessMap?.dispose();
        alphaMap?.dispose();
      },
    };
  } catch (err) {
    console.warn(`[AlpenRide] Optional CC0 GLTF asset skipped (${url}):`, err);
    return null;
  }
}
