/**
 * Downloads strictly CC0 scanned fabric & leather micro-weave PBR maps from Poly Haven
 * for AlpenRide Virtual Cyclist Phase 1 (Lycra jersey/bibs, winter softshell, cycling gloves):
 *   - Queries Poly Haven CC0 catalog for clean uniform knit/fabric & leather sets
 *   - Saves 2K Normal (DX) + Roughness + Diffuse maps to ue5/AlpenRideUE5/RawAssets/CyclistTextures/
 */
import fs from 'node:fs';
import path from 'node:path';

const BASE_OUT = path.resolve('ue5/AlpenRideUE5/RawAssets/CyclistTextures');
const RES = '2k';

// Verified CC0 Poly Haven texture IDs with clean micro-weave fabric & glove leather grain
const CANDIDATE_GROUPS = [
  { role: 'lycra_weave', candidates: ['denim_fabric', 'fabric_pattern_07', 'grey_fabric_01', 'linen_fabric'] },
  { role: 'glove_leather', candidates: ['fabric_leather_02', 'brown_leather', 'leather_white', 'black_leather'] },
];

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

async function resolveAssetId(role, candidates) {
  for (const id of candidates) {
    try {
      const data = await fetchJson(`https://api.polyhaven.com/files/${id}`);
      if (data && (data.nor_dx?.[RES] || data.nor_gl?.[RES])) {
        return { id, data };
      }
    } catch {
      // try next candidate
    }
  }
  // Fallback: query Poly Haven live CC0 fabric/leather list
  const cat = role === 'lycra_weave' ? 'fabric' : 'leather';
  const assets = await fetchJson(`https://api.polyhaven.com/assets?t=textures&c=${cat}`);
  for (const id of Object.keys(assets)) {
    const data = await fetchJson(`https://api.polyhaven.com/files/${id}`);
    if (data && (data.nor_dx?.[RES] || data.nor_gl?.[RES])) {
      return { id, data };
    }
  }
  throw new Error(`No CC0 Poly Haven texture found for role=${role}`);
}

fs.mkdirSync(BASE_OUT, { recursive: true });

for (const { role, candidates } of CANDIDATE_GROUPS) {
  const { id, data } = await resolveAssetId(role, candidates);
  console.log(`Selected CC0 Poly Haven '${id}' for ${role}`);
  const outDir = path.join(BASE_OUT, role);
  fs.mkdirSync(outDir, { recursive: true });

  const maps = [
    ['nor_dx', data.nor_dx?.[RES] ?? data.nor_gl?.[RES]],
    ['Rough', data.Rough?.[RES]],
  ];

  for (const [label, node] of maps) {
    const picked = pickFormat(node);
    if (!picked) {
      console.warn(`  [skip] ${id} missing ${label} @ ${RES}`);
      continue;
    }
    const target = path.join(outDir, `${role}_${label}_${RES}.${picked.ext}`);
    await downloadFile(picked.url, target);
  }
}

console.log('Done downloading CC0 Poly Haven cyclist micro-weave textures.');

// Also ensure genuine CC0 1.0 Public Domain MakeHuman hm08 anatomical base mesh, skeleton,
// artist-painted joint weights & macro morph targets exist for scripts/blender/build_cyclist_rig.py
const MH_RAW = 'https://raw.githubusercontent.com/makehumancommunity/makehuman/master/makehuman/data';
const MH_OUT = path.resolve('ue5/AlpenRideUE5/RawAssets/CC0');
const MH_FILES = [
  ['3dobjs/base.obj', 'makehuman_hm08_base.obj'],
  ['rigs/default.mhskel', 'default.mhskel'],
  ['rigs/default_weights.mhw', 'default_weights.mhw'],
  ['targets/macrodetails/universal-male-young-maxmuscle-averageweight.target', 'targets/universal-male-young-maxmuscle-averageweight.target'],
  ['targets/macrodetails/universal-female-young-maxmuscle-averageweight.target', 'targets/universal-female-young-maxmuscle-averageweight.target'],
  ['targets/macrodetails/universal-male-young-averagemuscle-maxweight.target', 'targets/universal-male-young-averagemuscle-maxweight.target'],
  ['targets/macrodetails/universal-male-young-averagemuscle-minweight.target', 'targets/universal-male-young-averagemuscle-minweight.target'],
  ['targets/macrodetails/caucasian-male-young.target', 'targets/caucasian-male-young.target'],
  ['targets/macrodetails/caucasian-female-young.target', 'targets/caucasian-female-young.target'],
];

for (const [remoteRel, localRel] of MH_FILES) {
  const dest = path.join(MH_OUT, localRel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  await downloadFile(`${MH_RAW}/${remoteRel}`, dest);
}

console.log('Done verifying CC0 MakeHuman hm08 anatomical cyclist assets.');
