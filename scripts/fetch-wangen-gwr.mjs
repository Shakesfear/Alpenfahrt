/**
 * Fetch real GWR (ch.bfs.gebaeude_wohnungs_register) open data for the Wangen SZ
 * corridor on the Zürichsee route (78.0 - 81.25 km), save to a separate SQLite/JSON
 * cache (never touching cycling-cache.sqlite), and bake an RGBA8 world-space lookup
 * PNG (T_WangenGWR.png) for M_SwissBuildings3D in UE 5.9.
 *
 * Strictly OPEN-BY data: Federal Statistical Office (BFS / FSO) — RegBL / GWR.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// Wangen SZ corridor covering Zürichsee ~77.5 km -> 81.8 km (WGS84)
const MIN_LAT = 47.185;
const MAX_LAT = 47.198;
const MIN_LON = 8.874;
const MAX_LON = 8.918;

const TEX_W = 2048;
const TEX_H = 896;

// swisstopo approximate WGS84 <-> LV95 (~1m accuracy)
function wgs84ToLv95(lat, lon) {
  const phi = (lat * 3600 - 169028.66) / 10000;
  const lam = (lon * 3600 - 26782.5) / 10000;
  const E =
    2600072.37 +
    211455.93 * lam -
    10938.51 * lam * phi -
    0.36 * lam * phi * phi -
    44.54 * lam * lam * lam;
  const N =
    1200147.07 +
    308807.95 * phi +
    3745.25 * lam * lam +
    76.63 * phi * phi -
    194.56 * lam * lam * phi +
    119.79 * phi * phi * phi;
  return [E, N];
}

function lv95ToWgs84(E, N) {
  const y = (E - 2600000) / 1e6;
  const x = (N - 1200000) / 1e6;
  const lam = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x * x - 0.0436 * y * y * y;
  const phi = 16.9023892 + 3.238272 * x - 0.270978 * y * y - 0.002528 * x * x - 0.0447 * y * y * x - 0.014 * x * x * x;
  return [phi * (100 / 36), lam * (100 / 36)];
}

function gbaupToYear(gbaup) {
  const map = {
    8011: 1900,
    8012: 1932,
    8013: 1953,
    8014: 1965,
    8015: 1975,
    8016: 1983,
    8017: 1988,
    8018: 1993,
    8019: 1998,
    8020: 2003,
    8021: 2008,
    8022: 2013,
    8023: 2018,
  };
  return map[Number(gbaup)] ?? null;
}

/**
 * Archetype codes encoded in Red channel (0..255):
 *   0 = No GWR match (shader falls back to procedural hash)
 *   1 = Historic Swiss stucco + shutters (pre-1960 residential / village core)
 *   2 = Modern multi-family / commercial ribbon-glazing concrete
 *   3 = Rural weathered timber agricultural barn
 *   4 = Alpine larch chalet / stone (reserved for >= 900 m)
 *   5 = Modern single-family house (1981+ clean render + dark slate roof)
 *   6 = Utility / garage / shed / industrial (no house windows)
 *   7 = Church / chapel / sacred building (stone masonry + slate/copper roof)
 */
function classifyBuilding(b) {
  const gklas = Number(b.gklas) || 0;
  const gkat = Number(b.gkat) || 0;
  const area = Number(b.garea) || 0;
  const floors = Number(b.gastw) || 0;
  const year = Number(b.gbauj) || gbaupToYear(b.gbaup) || 0;
  const units = Number(b.ganzwhg) || 0;

  let arch = 1;
  let nightLit = 155; // residential default

  if (gklas === 1272 || gklas === 1261) {
    // Place of worship / cultural heritage
    arch = 7;
    nightLit = 40;
  } else if (gklas === 1271 || gklas === 1278) {
    // Agricultural farm building / barn vs small shed
    if (area >= 70) {
      arch = 3;
      nightLit = 16;
    } else {
      arch = 6;
      nightLit = 16;
    }
  } else if (gklas === 1241 || gklas === 1242 || gklas === 1274 || gklas === 1275 || gklas === 1276 || gklas === 1277) {
    // Garage, parking, accessory utility, infrastructure
    arch = 6;
    nightLit = 16;
  } else if (gklas === 1251 || gklas === 1252) {
    // Industrial / warehouse / silo
    arch = 6;
    nightLit = 30;
  } else if (gklas === 1122 || gklas === 1130 || gklas === 1211 || gklas === 1220 || gklas === 1230 || gklas === 1263 || gklas === 1264 || units >= 4) {
    // Apartment block, office, retail, hotel, school
    if (year > 0 && year < 1955 && gklas === 1122) {
      arch = 1; // Historic village multi-family
    } else {
      arch = 2;
    }
    nightLit = 245;
  } else if (gklas === 1110 || gklas === 1121 || gkat === 1020 || gkat === 1030 || gkat === 1040) {
    if (year >= 1981 || (year === 0 && floors >= 3)) {
      arch = 5;
    } else {
      arch = 1;
    }
    nightLit = 165;
  } else if (gkat === 1060) {
    // Non-residential fallback
    arch = area >= 120 ? 3 : 6;
    nightLit = 16;
  }

  const eraByte = year > 0 ? Math.max(1, Math.min(255, Math.round(((year - 1880) / (2026 - 1880)) * 254 + 1))) : 0;
  const floorByte = Math.max(0, Math.min(12, Math.round(floors)));

  return { arch, floorByte, eraByte, nightLit, year, area };
}

async function fetchCell(eMin, nMin, eMax, nMax, depth = 0) {
  const geom = `${Math.round(eMin)},${Math.round(nMin)},${Math.round(eMax)},${Math.round(nMax)}`;
  const pad = 80;
  const ext = `${Math.round(eMin - pad)},${Math.round(nMin - pad)},${Math.round(eMax + pad)},${Math.round(nMax + pad)}`;
  const url =
    `https://api3.geo.admin.ch/rest/services/all/MapServer/identify` +
    `?geometry=${geom}&geometryType=esriGeometryEnvelope` +
    `&layers=all:ch.bfs.gebaeude_wohnungs_register` +
    `&mapExtent=${ext}&imageDisplay=800,800,96&tolerance=1&sr=2056&limit=200&returnGeometry=false`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GWR HTTP ${res.status} for ${geom}`);
  const data = await res.json();
  const rows = data.results ?? [];
  if (rows.length >= 200 && depth < 3) {
    const eMid = (eMin + eMax) * 0.5;
    const nMid = (nMin + nMax) * 0.5;
    const [a, b, c, d] = await Promise.all([
      fetchCell(eMin, nMin, eMid, nMid, depth + 1),
      fetchCell(eMid, nMin, eMax, nMid, depth + 1),
      fetchCell(eMin, nMid, eMid, nMax, depth + 1),
      fetchCell(eMid, nMid, eMax, nMax, depth + 1),
    ]);
    return [...a, ...b, ...c, ...d];
  }
  return rows;
}

// Pure zero-dependency RGBA8 PNG encoder
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function encodeRgbaPng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (width * 4 + 1);
    raw[rowOff] = 0; // filter: None
    rgba.copy(raw, rowOff + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function main() {
  const [e0, n0] = wgs84ToLv95(MIN_LAT, MIN_LON);
  const [e1, n1] = wgs84ToLv95(MAX_LAT, MAX_LON);
  console.log(`Wangen SZ corridor LV95: E=[${Math.round(e0)}..${Math.round(e1)}] (${Math.round(e1 - e0)} m), N=[${Math.round(n0)}..${Math.round(n1)}] (${Math.round(n1 - n0)} m)`);

  const STEP = 400;
  const cells = [];
  for (let e = e0; e < e1; e += STEP) {
    for (let n = n0; n < n1; n += STEP) {
      cells.push([e, n, Math.min(e + STEP, e1), Math.min(n + STEP, n1)]);
    }
  }
  console.log(`Fetching ${cells.length} GWR cells (recursive subdivision on >= 200)...`);

  const byEgid = new Map();
  let fetched = 0;
  // Concurrency 6 to be polite to geo.admin.ch
  for (let i = 0; i < cells.length; i += 6) {
    const batch = cells.slice(i, i + 6);
    const lists = await Promise.all(batch.map(([a, b, c, d]) => fetchCell(a, b, c, d)));
    for (const rows of lists) {
      for (const r of rows) {
        const a = r.attributes ?? {};
        const egid = String(a.egid ?? '');
        if (!egid || byEgid.has(egid)) continue;
        const gkode = Number(a.gkode);
        const gkodn = Number(a.gkodn);
        if (!Number.isFinite(gkode) || !Number.isFinite(gkodn)) continue;
        const [lat, lon] = lv95ToWgs84(gkode, gkodn);
        const cls = classifyBuilding(a);
        byEgid.set(egid, {
          egid,
          addr: a.strname_deinr ?? '',
          lat,
          lon,
          gkode,
          gkodn,
          gkat: Number(a.gkat) || 0,
          gklas: Number(a.gklas) || 0,
          gbauj: Number(a.gbauj) || 0,
          gbaup: Number(a.gbaup) || 0,
          gastw: Number(a.gastw) || 0,
          garea: Number(a.garea) || 0,
          ganzwhg: Number(a.ganzwhg) || 0,
          genh1: Number(a.genh1) || 0,
          ...cls,
        });
      }
    }
    fetched += batch.length;
    process.stdout.write(`  cells ${fetched}/${cells.length}, unique buildings=${byEgid.size}\r`);
  }
  console.log(`\nTotal unique GWR buildings in Wangen SZ corridor: ${byEgid.size}`);

  const buildings = Array.from(byEgid.values());
  const archCounts = {};
  const archNames = {
    1: 'Historic Swiss',
    2: 'Modern Apartment/Comm',
    3: 'Agricultural Barn',
    4: 'Alpine Chalet',
    5: 'Modern Single-Family',
    6: 'Utility/Garage/Shed',
    7: 'Church/Sacred',
  };
  for (const b of buildings) {
    const label = `${b.arch}:${archNames[b.arch] ?? '?'}`;
    archCounts[label] = (archCounts[label] ?? 0) + 1;
  }
  console.log('Archetype counts:', archCounts);
  console.log('Churches/sacred found:', buildings.filter((b) => b.arch === 7).map((b) => `${b.egid} ${b.addr} (${b.garea}m²)`));

  // Rasterize RGBA8 world-space lookup (row 0 = MAX_LAT north -> row TEX_H-1 = MIN_LAT south)
  const rgba = Buffer.alloc(TEX_W * TEX_H * 4);
  const bestNormDist = new Float32Array(TEX_W * TEX_H);
  bestNormDist.fill(Infinity);

  const mPerLon = (e1 - e0) / (MAX_LON - MIN_LON);
  const mPerLat = (n1 - n0) / (MAX_LAT - MIN_LAT);
  const pxPerM_X = TEX_W / (e1 - e0);
  const pxPerM_Y = TEX_H / (n1 - n0);

  for (const b of buildings) {
    const u = (b.lon - MIN_LON) / (MAX_LON - MIN_LON);
    const v = 1.0 - (b.lat - MIN_LAT) / (MAX_LAT - MIN_LAT);
    if (u < -0.05 || u > 1.05 || v < -0.05 || v > 1.05) continue;

    // Footprint radius derived from garea, generously padded by 1.35x to cover overhanging roofs
    const areaM2 = b.area > 0 ? b.area : 80;
    const radiusM = Math.max(5.5, Math.min(28.0, Math.sqrt(areaM2 / Math.PI) * 1.45));

    const cx = u * TEX_W;
    const cy = v * TEX_H;
    const rx = Math.ceil(radiusM * pxPerM_X);
    const ry = Math.ceil(radiusM * pxPerM_Y);
    const x0 = Math.max(0, Math.floor(cx - rx));
    const x1 = Math.min(TEX_W - 1, Math.ceil(cx + rx));
    const y0 = Math.max(0, Math.floor(cy - ry));
    const y1 = Math.min(TEX_H - 1, Math.ceil(cy + ry));

    for (let y = y0; y <= y1; y++) {
      const dyM = (y + 0.5 - cy) / pxPerM_Y;
      for (let x = x0; x <= x1; x++) {
        const dxM = (x + 0.5 - cx) / pxPerM_X;
        const dM = Math.hypot(dxM, dyM);
        if (dM > radiusM) continue;
        const normD = dM / radiusM;
        const idx = y * TEX_W + x;
        if (normD < bestNormDist[idx]) {
          bestNormDist[idx] = normD;
          const p = idx * 4;
          rgba[p] = b.arch;
          rgba[p + 1] = b.floorByte;
          rgba[p + 2] = b.eraByte;
          rgba[p + 3] = b.nightLit;
        }
      }
    }
  }

  const outDataDir = path.resolve('ue5/AlpenRideUE5/RawAssets/Data');
  fs.mkdirSync(outDataDir, { recursive: true });
  const pngPath = path.join(outDataDir, 'T_WangenGWR.png');
  fs.writeFileSync(pngPath, encodeRgbaPng(TEX_W, TEX_H, rgba));

  const meta = {
    source: 'BFS GWR (ch.bfs.gebaeude_wohnungs_register) — OPEN-BY',
    fetchedAtIso: new Date().toISOString(),
    minLat: MIN_LAT,
    maxLat: MAX_LAT,
    minLon: MIN_LON,
    maxLon: MAX_LON,
    texWidth: TEX_W,
    texHeight: TEX_H,
    buildingCount: buildings.length,
    archetypeCounts: archCounts,
  };
  fs.writeFileSync(path.join(outDataDir, 'T_WangenGWR.meta.json'), JSON.stringify(meta, null, 2));

  // Separate SQLite cache (never touches data/cycling-cache.sqlite!)
  const cacheDir = path.resolve('data');
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.writeFileSync(path.join(cacheDir, 'gwr-wangen-sz.json'), JSON.stringify({ meta, buildings }));

  let sqliteOk = false;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(path.join(cacheDir, 'gwr-cache.sqlite'));
    db.exec(`
      CREATE TABLE IF NOT EXISTS gwr_buildings (
        egid TEXT PRIMARY KEY,
        addr TEXT,
        lat REAL,
        lon REAL,
        gkode REAL,
        gkodn REAL,
        gkat INTEGER,
        gklas INTEGER,
        gbauj INTEGER,
        gbaup INTEGER,
        gastw INTEGER,
        garea REAL,
        ganzwhg INTEGER,
        genh1 INTEGER,
        archetype INTEGER,
        era_byte INTEGER,
        night_lit INTEGER
      );
    `);
    const ins = db.prepare(`
      INSERT OR REPLACE INTO gwr_buildings
      (egid, addr, lat, lon, gkode, gkodn, gkat, gklas, gbauj, gbaup, gastw, garea, ganzwhg, genh1, archetype, era_byte, night_lit)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    db.exec('BEGIN');
    for (const b of buildings) {
      ins.run(b.egid, b.addr, b.lat, b.lon, b.gkode, b.gkodn, b.gkat, b.gklas, b.gbauj, b.gbaup, b.gastw, b.garea, b.ganzwhg, b.genh1, b.arch, b.eraByte, b.nightLit);
    }
    db.exec('COMMIT');
    db.close();
    sqliteOk = true;
  } catch (err) {
    console.warn('node:sqlite unavailable, kept JSON cache only:', err.message);
  }

  console.log(`Saved ${pngPath} (${Math.round(fs.statSync(pngPath).size / 1024)} KB), mPerLon=${mPerLon.toFixed(0)}, mPerLat=${mPerLat.toFixed(0)}, sqlite=${sqliteOk}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
