import * as THREE from 'three';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import type { WebGPURenderer } from 'three/webgpu';

let sharedKtx2Loader: KTX2Loader | null = null;
const ktx2EnabledUrls = new Set<string>();

/**
 * Configures the bundled local Basis/KTX2 transcoder (`/basis/`) for WebGPU UASTC
 * compressed PBR textures compiled by `scripts/compile-pbr-textures.ps1`.
 */
export function initKtx2TextureSupport(
  renderer: WebGPURenderer,
  compiledRelativePaths: readonly string[] = [],
): KTX2Loader | null {
  if (typeof window === 'undefined' || !window.location?.protocol?.startsWith('http')) {
    return null;
  }
  if (!sharedKtx2Loader) {
    sharedKtx2Loader = new KTX2Loader();
    sharedKtx2Loader.setTranscoderPath('/basis/');
    sharedKtx2Loader.detectSupport(renderer);
  }
  for (const rel of compiledRelativePaths) {
    ktx2EnabledUrls.add(rel);
  }
  return sharedKtx2Loader;
}

/**
 * Attempts to load a KTX2 UASTC compressed texture if explicitly enabled for that path.
 * Returns null cleanly when KTX2 is not yet compiled or unsupported (caller keeps JPG fallback).
 */
export async function loadOptionalKtx2Texture(
  ktx2Url: string,
  srgb = true,
): Promise<THREE.CompressedTexture | null> {
  if (!sharedKtx2Loader || !ktx2EnabledUrls.has(ktx2Url)) {
    return null;
  }
  try {
    const tex = await sharedKtx2Loader.loadAsync(ktx2Url);
    tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 8;
    return tex;
  } catch (err) {
    console.warn(`[AlpenRide] Optional KTX2 texture skipped (${ktx2Url}):`, err);
    return null;
  }
}

export function isKtx2SupportReady(): boolean {
  return sharedKtx2Loader !== null;
}

export function disposeKtx2TextureSupport(): void {
  sharedKtx2Loader?.dispose();
  sharedKtx2Loader = null;
  ktx2EnabledUrls.clear();
}

export interface ScannedTextureOptions {
  size?: number;
  srgb?: boolean;
  wrapS?: THREE.Wrapping;
  wrapT?: THREE.Wrapping;
  fallbackFill?: string;
  /** Optional post-draw hook (e.g. paint Swiss road markings on top of scanned asphalt!) */
  onDraw?: (ctx: CanvasRenderingContext2D, size: number, loaded: boolean) => void;
}

/**
 * Loads a local CC0 Poly Haven photo-scanned PBR texture onto a fixed-size CanvasTexture
 * so WebGPU updates the live GPUTexture in-place via `copyExternalImageToTexture`
 * (zero GPUTexture disposal, zero bindgroup invalidation, 100% Vitest-safe!).
 */
export function createInPlaceScannedTexture(
  url: string,
  opts: ScannedTextureOptions = {},
): THREE.CanvasTexture {
  const size = opts.size ?? 512;
  const srgb = opts.srgb ?? true;

  if (typeof document === 'undefined') {
    const empty = new THREE.CanvasTexture({ width: 1, height: 1 } as unknown as HTMLCanvasElement);
    return empty;
  }

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = opts.fallbackFill ?? (srgb ? '#808080' : '#8080ff');
    ctx.fillRect(0, 0, size, size);
    opts.onDraw?.(ctx, size, false);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = opts.wrapS ?? THREE.RepeatWrapping;
  tex.wrapT = opts.wrapT ?? THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.needsUpdate = true;

  if (typeof Image !== 'undefined' && typeof window !== 'undefined' && window.location?.protocol?.startsWith('http')) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, size, size);
      opts.onDraw?.(ctx, size, true);
      tex.needsUpdate = true;
    };
    img.src = url;
  }

  return tex;
}

export const SCANNED_KTX2_URLS = {
  asphaltDiff: '/assets/textures/asphalt_02/diff.ktx2',
  asphaltNor: '/assets/textures/asphalt_02/nor.ktx2',
  asphaltRough: '/assets/textures/asphalt_02/rough.ktx2',
  asphaltAo: '/assets/textures/asphalt_02/ao.ktx2',
  cobbleDiff: '/assets/textures/cobblestone_floor_02/diff.ktx2',
  cobbleNor: '/assets/textures/cobblestone_floor_02/nor.ktx2',
  cobbleRough: '/assets/textures/cobblestone_floor_02/rough.ktx2',
  cobbleAo: '/assets/textures/cobblestone_floor_02/ao.ktx2',
  gravelDiff: '/assets/textures/gravel_road/diff.ktx2',
  gravelNor: '/assets/textures/gravel_road/nor.ktx2',
  gravelRough: '/assets/textures/gravel_road/rough.ktx2',
  gravelAo: '/assets/textures/gravel_road/ao.ktx2',
  stoneWallDiff: '/assets/textures/stone_wall/diff.ktx2',
  stoneWallNor: '/assets/textures/stone_wall/nor.ktx2',
  stoneWallRough: '/assets/textures/stone_wall/rough.ktx2',
  stoneWallAo: '/assets/textures/stone_wall/ao.ktx2',
  meadowDiff: '/assets/textures/leafy_grass/diff.ktx2',
  meadowNor: '/assets/textures/leafy_grass/nor.ktx2',
  meadowRough: '/assets/textures/leafy_grass/rough.ktx2',
  meadowAo: '/assets/textures/leafy_grass/ao.ktx2',
  forestDiff: '/assets/textures/forest_floor/diff.ktx2',
  forestNor: '/assets/textures/forest_floor/nor.ktx2',
  forestRough: '/assets/textures/forest_floor/rough.ktx2',
  forestAo: '/assets/textures/forest_floor/ao.ktx2',
  rockDiff: '/assets/textures/rock_face_03/diff.ktx2',
  rockNor: '/assets/textures/rock_face_03/nor.ktx2',
  rockRough: '/assets/textures/rock_face_03/rough.ktx2',
  rockAo: '/assets/textures/rock_face_03/ao.ktx2',
  roofDiff: '/assets/textures/clay_roof_tiles_02/diff.ktx2',
  roofNor: '/assets/textures/clay_roof_tiles_02/nor.ktx2',
  roofRough: '/assets/textures/clay_roof_tiles_02/rough.ktx2',
  roofAo: '/assets/textures/clay_roof_tiles_02/ao.ktx2',
  stuccoDiff: '/assets/textures/white_stucco/diff.ktx2',
  stuccoNor: '/assets/textures/white_stucco/nor.ktx2',
  stuccoRough: '/assets/textures/white_stucco/rough.ktx2',
  stuccoAo: '/assets/textures/white_stucco/ao.ktx2',
} as const;

export const ALL_COMPILED_KTX2_URLS: readonly string[] = Object.values(SCANNED_KTX2_URLS);

export const SCANNED_PBR_URLS = {
  asphaltDiff: '/assets/textures/asphalt_02/diff.jpg',
  asphaltNor: '/assets/textures/asphalt_02/nor.jpg',
  asphaltRough: '/assets/textures/asphalt_02/rough.jpg',
  cobbleDiff: '/assets/textures/cobblestone_floor_02/diff.jpg',
  cobbleNor: '/assets/textures/cobblestone_floor_02/nor.jpg',
  cobbleRough: '/assets/textures/cobblestone_floor_02/rough.jpg',
  stoneWallDiff: '/assets/textures/stone_wall/diff.jpg',
  stoneWallNor: '/assets/textures/stone_wall/nor.jpg',
  meadowDiff: '/assets/textures/leafy_grass/diff.jpg',
  meadowNor: '/assets/textures/leafy_grass/nor.jpg',
  meadowRough: '/assets/textures/leafy_grass/rough.jpg',
  forestDiff: '/assets/textures/forest_floor/diff.jpg',
  forestNor: '/assets/textures/forest_floor/nor.jpg',
  forestRough: '/assets/textures/forest_floor/rough.jpg',
  rockDiff: '/assets/textures/rock_face_03/diff.jpg',
  rockNor: '/assets/textures/rock_face_03/nor.jpg',
  rockRough: '/assets/textures/rock_face_03/rough.jpg',
  roofDiff: '/assets/textures/clay_roof_tiles_02/diff.jpg',
  roofNor: '/assets/textures/clay_roof_tiles_02/nor.jpg',
  stuccoDiff: '/assets/textures/white_stucco/diff.jpg',
  stuccoNor: '/assets/textures/white_stucco/nor.jpg',
} as const;
