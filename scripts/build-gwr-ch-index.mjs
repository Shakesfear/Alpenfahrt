/**
 * Converts the official daily BFS GWR nationwide SQLite extract (data/gwr/data.sqlite,
 * from https://public.madd.bfs.admin.ch/ch.zip, OPEN-BY license) into a compact,
 * spatially-indexed SQLite lookup database (data/gwr-ch-index.sqlite) for AlpenRide.
 *
 * NEVER touches data/cycling-cache.sqlite.
 *
 * Usage:
 *   node scripts/build-gwr-ch-index.mjs [srcSqlite] [dstSqlite]
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SRC_PATH = path.resolve(process.argv[2] ?? 'data/gwr/data.sqlite');
const DST_PATH = path.resolve(process.argv[3] ?? 'data/gwr-ch-index.sqlite');
const TMP_PATH = `${DST_PATH}.tmp`;

function gbaupToYear(gbaup) {
  switch (Number(gbaup)) {
    case 8011: return 1900;
    case 8012: return 1932;
    case 8013: return 1953;
    case 8014: return 1965;
    case 8015: return 1975;
    case 8016: return 1983;
    case 8017: return 1988;
    case 8018: return 1993;
    case 8019: return 1998;
    case 8020: return 2003;
    case 8021: return 2008;
    case 8022: return 2013;
    case 8023: return 2018;
    default: return 0;
  }
}

function classify(gkat, gklas, gbauj, gbaup, gastw, garea, ganzwhg, gstat) {
  // Skip demolished / non-existing buildings (keep 1004 existing + 1003 under construction / 1005 fallback if valid)
  if (gstat === 1007 || gstat === 1008) return null;

  const year = gbauj > 0 ? gbauj : gbaupToYear(gbaup);
  let arch = 1;
  let nightLit = 155;

  if (gklas === 1272 || gklas === 1261) {
    arch = 7; // Church / chapel / sacred / cultural heritage
    nightLit = 40;
  } else if (gklas === 1271 || gklas === 1278) {
    if (garea >= 70) {
      arch = 3; // Rural weathered timber agricultural barn
      nightLit = 16;
    } else {
      arch = 6; // Small farm shed
      nightLit = 16;
    }
  } else if (gklas === 1241 || gklas === 1242 || gklas === 1274 || gklas === 1275 || gklas === 1276 || gklas === 1277) {
    arch = 6; // Garage / utility / accessory / infrastructure
    nightLit = 16;
  } else if (gklas === 1251 || gklas === 1252) {
    arch = 6; // Industrial / warehouse / silo
    nightLit = 30;
  } else if (gklas === 1122 || gklas === 1130 || gklas === 1211 || gklas === 1220 || gklas === 1230 || gklas === 1263 || gklas === 1264 || ganzwhg >= 4) {
    arch = (year > 0 && year < 1955 && gklas === 1122) ? 1 : 2;
    nightLit = 245;
  } else if (gklas === 1110 || gklas === 1121 || gkat === 1020 || gkat === 1030 || gkat === 1040) {
    arch = (year >= 1981 || (year === 0 && gastw >= 3)) ? 5 : 1;
    nightLit = 165;
  } else if (gkat === 1060) {
    arch = garea >= 120 ? 3 : 6;
    nightLit = 16;
  }

  const eraByte = year > 0 ? Math.max(1, Math.min(255, Math.round(((year - 1880) / (2026 - 1880)) * 254 + 1))) : 0;
  const floorByte = Math.max(0, Math.min(12, Math.round(gastw || 0)));
  return { arch, floorByte, eraByte, nightLit };
}

function main() {
  if (!fs.existsSync(SRC_PATH)) {
    throw new Error(`Missing source GWR SQLite: ${SRC_PATH}`);
  }
  console.log(`Opening source: ${SRC_PATH}`);
  const src = new DatabaseSync(SRC_PATH, { readOnly: true });

  const tables = src.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all().map((t) => t.name);
  console.log('Tables:', tables);
  if (!tables.includes('building')) {
    throw new Error(`Expected 'building' table in ${SRC_PATH}`);
  }

  const cols = new Set(src.prepare(`PRAGMA table_info(building)`).all().map((c) => c.name.toUpperCase()));
  const pick = (name, fallback = '0') => (cols.has(name) ? name : fallback);
  const querySql = `
    SELECT
      ${pick('EGID')} AS egid,
      ${pick('GKODE', 'NULL')} AS gkode,
      ${pick('GKODN', 'NULL')} AS gkodn,
      ${pick('GSTAT')} AS gstat,
      ${pick('GKAT')} AS gkat,
      ${pick('GKLAS')} AS gklas,
      ${pick('GBAUJ')} AS gbauj,
      ${pick('GBAUP')} AS gbaup,
      ${pick('GASTW')} AS gastw,
      ${pick('GAREA')} AS garea,
      ${pick('GANZWHG')} AS ganzwhg
    FROM building
    WHERE GKODE IS NOT NULL AND GKODN IS NOT NULL
  `;

  if (fs.existsSync(TMP_PATH)) fs.rmSync(TMP_PATH, { force: true });
  fs.mkdirSync(path.dirname(DST_PATH), { recursive: true });
  const dst = new DatabaseSync(TMP_PATH);
  dst.exec(`
    PRAGMA journal_mode = OFF;
    PRAGMA synchronous = OFF;
    PRAGMA page_size = 4096;
    CREATE TABLE gwr_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE gwr_buildings (
      cell_x INTEGER NOT NULL,
      cell_y INTEGER NOT NULL,
      egid INTEGER NOT NULL,
      gkode REAL NOT NULL,
      gkodn REAL NOT NULL,
      area_m2 REAL NOT NULL,
      arch INTEGER NOT NULL,
      floors INTEGER NOT NULL,
      era_byte INTEGER NOT NULL,
      night_lit INTEGER NOT NULL
    );
  `);

  const ins = dst.prepare(`
    INSERT INTO gwr_buildings (cell_x, cell_y, egid, gkode, gkodn, area_m2, arch, floors, era_byte, night_lit)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const counts = new Int32Array(8);
  let total = 0;
  let skipped = 0;
  const t0 = Date.now();

  dst.exec('BEGIN');
  for (const row of src.prepare(querySql).iterate()) {
    const gkode = Number(row.gkode);
    const gkodn = Number(row.gkodn);
    if (!Number.isFinite(gkode) || !Number.isFinite(gkodn) || gkode < 2400000 || gkode > 2900000 || gkodn < 1050000 || gkodn > 1350000) {
      skipped++;
      continue;
    }
    const gstat = Number(row.gstat) || 0;
    const gkat = Number(row.gkat) || 0;
    const gklas = Number(row.gklas) || 0;
    const gbauj = Number(row.gbauj) || 0;
    const gbaup = Number(row.gbaup) || 0;
    const gastw = Number(row.gastw) || 0;
    const garea = Number(row.garea) || 0;
    const ganzwhg = Number(row.ganzwhg) || 0;

    const cls = classify(gkat, gklas, gbauj, gbaup, gastw, garea, ganzwhg, gstat);
    if (!cls) {
      skipped++;
      continue;
    }

    const cellX = Math.floor(gkode / 1000);
    const cellY = Math.floor(gkodn / 1000);
    ins.run(cellX, cellY, Number(row.egid) || 0, gkode, gkodn, garea, cls.arch, cls.floorByte, cls.eraByte, cls.nightLit);
    counts[cls.arch]++;
    total++;

    if (total % 250000 === 0) {
      process.stdout.write(`  indexed ${total.toLocaleString()} buildings (${((Date.now() - t0) / 1000).toFixed(1)}s)...\r`);
    }
  }
  dst.exec('COMMIT');

  console.log(`\nInserted ${total.toLocaleString()} buildings (skipped ${skipped.toLocaleString()}) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  console.log('Building spatial grid index (cell_x, cell_y)...');
  const tIdx = Date.now();
  dst.exec('CREATE INDEX idx_gwr_cell ON gwr_buildings(cell_x, cell_y);');

  const metaIns = dst.prepare('INSERT INTO gwr_meta (key, value) VALUES (?, ?)');
  metaIns.run('source', 'BFS GWR ch.zip (OPEN-BY)');
  metaIns.run('built_at', new Date().toISOString());
  metaIns.run('building_count', String(total));
  metaIns.run('cell_size_m', '1000');

  src.close();
  dst.close();

  if (fs.existsSync(DST_PATH)) fs.rmSync(DST_PATH, { force: true });
  fs.renameSync(TMP_PATH, DST_PATH);

  const mb = (fs.statSync(DST_PATH).size / (1024 * 1024)).toFixed(1);
  console.log(`Index built in ${((Date.now() - tIdx) / 1000).toFixed(1)}s -> ${DST_PATH} (${mb} MB)`);
  console.log('National archetype breakdown:', {
    '1_HistoricSwiss': counts[1],
    '2_ModernAptComm': counts[2],
    '3_AgriBarn': counts[3],
    '4_AlpineChalet': counts[4],
    '5_ModernSingleFamily': counts[5],
    '6_UtilityGarageShed': counts[6],
    '7_ChurchSacred': counts[7],
  });
}

main();
