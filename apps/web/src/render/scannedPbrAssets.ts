import * as THREE from 'three';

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
  forestDiff: '/assets/textures/forest_floor/diff.jpg',
  forestNor: '/assets/textures/forest_floor/nor.jpg',
  rockDiff: '/assets/textures/rock_face_03/diff.jpg',
  rockNor: '/assets/textures/rock_face_03/nor.jpg',
  roofDiff: '/assets/textures/clay_roof_tiles_02/diff.jpg',
  roofNor: '/assets/textures/clay_roof_tiles_02/nor.jpg',
  stuccoDiff: '/assets/textures/white_stucco/diff.jpg',
  stuccoNor: '/assets/textures/white_stucco/nor.jpg',
} as const;
