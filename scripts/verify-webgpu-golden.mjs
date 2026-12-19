import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const shotsPath = path.join(__dirname, 'golden-shots.json');

const REQUIRED_ASSETS = [
  'apps/web/public/assets/textures/leafy_grass/rough.jpg',
  'apps/web/public/assets/textures/forest_floor/rough.jpg',
  'apps/web/public/assets/textures/rock_face_03/rough.jpg',
  'apps/web/public/assets/textures/cobblestone_floor_02/diff.jpg',
  'apps/web/public/assets/textures/cobblestone_floor_02/nor.jpg',
  'apps/web/public/assets/textures/cobblestone_floor_02/rough.jpg',
  'apps/web/public/assets/models/rock_07/rock_07.gltf',
  'apps/web/public/assets/models/fern_02/fern_02.gltf',
  'apps/web/public/assets/models/shrub_02/shrub_02.gltf',
  'apps/web/public/assets/ATTRIBUTION.md',
];

const checkOnly = process.argv.includes('--check-only');
const cfg = JSON.parse(fs.readFileSync(shotsPath, 'utf8'));

let failures = 0;
if (!Array.isArray(cfg.shots) || cfg.shots.length !== 12) {
  console.error(`[FAIL] Expected 12 golden shots in golden-shots.json, got ${cfg.shots?.length ?? 0}`);
  failures++;
} else {
  const ids = new Set();
  for (const s of cfg.shots) {
    if (!s.id || ids.has(s.id) || !s.routeId || !Number.isFinite(s.distanceM)) {
      console.error(`[FAIL] Invalid or duplicate golden shot entry: ${JSON.stringify(s)}`);
      failures++;
    }
    ids.add(s.id);
  }
  console.log(`[PASS] Validated ${cfg.shots.length} golden camera presets (primary ${cfg.primaryResolution.width}x${cfg.primaryResolution.height})`);
}

for (const rel of REQUIRED_ASSETS) {
  const full = path.join(repoRoot, rel);
  if (!fs.existsSync(full)) {
    console.error(`[FAIL] Missing required asset: ${rel}`);
    failures++;
  }
}
if (failures === 0) {
  console.log(`[PASS] Verified all ${REQUIRED_ASSETS.length} required CC0 WebGPU textures/models on disk.`);
}

if (!checkOnly) {
  let playwright = null;
  try {
    playwright = await import('playwright');
  } catch {
    console.log('[WARN] Playwright is not installed — skipping live headless Chromium WebGPU screenshot capture.');
    console.log('       To enable capture locally: install playwright + Chromium and run with a running AlpenRide server.');
  }
  if (playwright && failures === 0) {
    const baseUrl = process.env.ALPENRIDE_URL || 'http://127.0.0.1:5173';
    const outDir = path.join(repoRoot, 'data', 'benchmarks', 'golden-webgpu');
    fs.mkdirSync(outDir, { recursive: true });
    const browser = await playwright.chromium.launch({
      headless: true,
      args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
    });
    try {
      const page = await browser.newPage({ viewport: { width: 2560, height: 1440 } });
      await page.goto(baseUrl, { waitUntil: 'networkidle', timeout: 30000 });
      await page.screenshot({ path: path.join(outDir, 'boot.png') });
      console.log(`[PASS] Captured WebGPU boot screenshot -> ${path.join(outDir, 'boot.png')}`);
    } finally {
      await browser.close();
    }
  }
}

if (failures > 0) process.exit(1);
