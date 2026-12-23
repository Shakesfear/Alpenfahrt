/**
 * Downloads strictly CC0 scanned photogrammetry snow PBR sets from Poly Haven:
 *   - snow_02 (fresh wind-crusted powder snow: Diffuse, Normal DX, Roughness, Displacement)
 *   - snow_03 (granular packed/plowed snow: Diffuse, Normal DX, Roughness, Displacement)
 * Saves to ue5/AlpenRideUE5/RawAssets/Textures/<id>/ for UE 5.9 import.
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE_OUT = path.resolve('ue5/AlpenRideUE5/RawAssets/Textures');
const SETS = ['snow_02', 'snow_03'];
const RES = '2k';

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'AlpenRide-CC0-AssetFetcher/1.0' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function downloadFile(url, destPath) {
  if (fs.existsSync(destPath) && fs.statSync(destPath).size > 4096) {
    console.log(`  [cached] ${path.basename(destPath)}`);
    return;
  }
  const res = await fetch(url, { headers: { 'User-Agent': 'AlpenRide-CC0-AssetFetcher/1.0' } });
  if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buf);
  console.log(`  [saved]  ${path.basename(destPath)} (${(buf.length / 1024).toFixed(0)} KB)`);
}

function pickFormat(node) {
  if (!node) return null;
  if (node.png?.url) return { ext: 'png', url: node.png.url };
  if (node.jpg?.url) return { ext: 'jpg', url: node.jpg.url };
  return null;
}

for (const id of SETS) {
  console.log(`Fetching Poly Haven CC0 manifest: ${id}...`);
  const data = await fetchJson(`https://api.polyhaven.com/files/${id}`);
  const outDir = path.join(BASE_OUT, id);
  fs.mkdirSync(outDir, { recursive: true });

  const maps = [
    ['Diffuse', data.Diffuse?.[RES]],
    ['nor_dx', data.nor_dx?.[RES] ?? data.nor_gl?.[RES]],
    ['Rough', data.Rough?.[RES]],
    ['Displacement', data.Displacement?.[RES]],
  ];

  for (const [label, node] of maps) {
    const picked = pickFormat(node);
    if (!picked) {
      console.warn(`  [skip] ${id} missing ${label} @ ${RES}`);
      continue;
    }
    const target = path.join(outDir, `${id}_${label}_${RES}.${picked.ext}`);
    await downloadFile(picked.url, target);
  }
}
console.log('Done downloading CC0 Poly Haven snow PBR sets.');
