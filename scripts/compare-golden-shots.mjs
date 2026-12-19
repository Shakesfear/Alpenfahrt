#!/usr/bin/env node
/**
 * Zero-dependency Golden-Shot PNG Regression Comparator (RMSE, PSNR dB, 8x8 Windowed SSIM).
 *
 * Supports non-interlaced 8-bit PNGs (Gray, RGB, Gray+A, RGBA) across all 5 PNG filter types.
 *
 * Usage:
 *   node scripts/compare-golden-shots.mjs --baseline data/golden/baseline --current data/golden/current
 *   node scripts/compare-golden-shots.mjs --baseline a --current b --min-ssim 0.985 --out data/benchmarks/ssim.json
 *   node scripts/compare-golden-shots.mjs --self-test
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/**
 * Decodes a non-interlaced 8-bit PNG buffer into tightly packed RGB bytes (width * height * 3).
 */
export function decodePngRgb(buf) {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error('Invalid PNG signature');
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idatChunks = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk: ${type}`);
    }
    const data = buf.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idatChunks.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0) throw new Error('Missing or invalid PNG IHDR dimensions');
  if (bitDepth !== 8) throw new Error(`Unsupported PNG bit depth: ${bitDepth} (expected 8)`);
  if (interlace !== 0) throw new Error('Interlaced PNGs are not supported');

  const channels =
    colorType === 0 ? 1 :
    colorType === 2 ? 3 :
    colorType === 4 ? 2 :
    colorType === 6 ? 4 : 0;
  if (channels === 0) throw new Error(`Unsupported PNG color type: ${colorType}`);

  const stride = width * channels;
  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const expectedLen = height * (1 + stride);
  if (inflated.length !== expectedLen) {
    throw new Error(`Unexpected inflated PNG length: got ${inflated.length}, expected ${expectedLen}`);
  }

  const raw = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = inflated[y * (1 + stride)];
    const srcOff = y * (1 + stride) + 1;
    const dstOff = y * stride;
    const prevOff = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const byte = inflated[srcOff + x];
      const left = x >= channels ? raw[dstOff + x - channels] : 0;
      const up = y > 0 ? raw[prevOff + x] : 0;
      const upLeft = y > 0 && x >= channels ? raw[prevOff + x - channels] : 0;

      let recon = byte;
      if (filter === 1) recon = (byte + left) & 0xff;
      else if (filter === 2) recon = (byte + up) & 0xff;
      else if (filter === 3) recon = (byte + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) recon = (byte + paethPredictor(left, up, upLeft)) & 0xff;
      else if (filter !== 0) throw new Error(`Unknown PNG filter type: ${filter}`);

      raw[dstOff + x] = recon;
    }
  }

  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, p = 0; i < width * height; i++, p += 3) {
    const s = i * channels;
    if (channels === 1 || channels === 2) {
      const g = raw[s];
      rgb[p] = g;
      rgb[p + 1] = g;
      rgb[p + 2] = g;
    } else {
      rgb[p] = raw[s];
      rgb[p + 1] = raw[s + 1];
      rgb[p + 2] = raw[s + 2];
    }
  }

  return { width, height, rgb };
}

/** Encodes RGB bytes into a minimal valid PNG buffer (used by --self-test). */
function encodePngRgb(width, height, rgb, filterType = 0) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (b) => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 3;
  const filtered = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + stride);
    filtered[rowOff] = filterType;
    const srcOff = y * stride;
    const prevOff = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const cur = rgb[srcOff + x];
      const left = x >= 3 ? rgb[srcOff + x - 3] : 0;
      const up = y > 0 ? rgb[prevOff + x] : 0;
      const upLeft = y > 0 && x >= 3 ? rgb[prevOff + x - 3] : 0;
      let val = cur;
      if (filterType === 1) val = (cur - left) & 0xff;
      else if (filterType === 2) val = (cur - up) & 0xff;
      else if (filterType === 3) val = (cur - ((left + up) >> 1)) & 0xff;
      else if (filterType === 4) val = (cur - paethPredictor(left, up, upLeft)) & 0xff;
      filtered[rowOff + 1 + x] = val;
    }
  }

  return Buffer.concat([
    PNG_SIG,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(filtered)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Computes RGB RMSE, PSNR (dB), and 8x8 windowed luminance SSIM.
 */
export function compareImagesRgb(imgA, imgB) {
  if (imgA.width !== imgB.width || imgA.height !== imgB.height) {
    throw new Error(`Dimension mismatch: ${imgA.width}x${imgA.height} vs ${imgB.width}x${imgB.height}`);
  }
  const { width, height } = imgA;
  const a = imgA.rgb;
  const b = imgB.rgb;
  const nPixels = width * height;

  let sse = 0;
  let mae = 0;
  const lumA = new Float32Array(nPixels);
  const lumB = new Float32Array(nPixels);

  for (let i = 0, p = 0; i < nPixels; i++, p += 3) {
    const dr = a[p] - b[p];
    const dg = a[p + 1] - b[p + 1];
    const db = a[p + 2] - b[p + 2];
    sse += dr * dr + dg * dg + db * db;
    mae += Math.abs(dr) + Math.abs(dg) + Math.abs(db);
    lumA[i] = 0.2126 * a[p] + 0.7152 * a[p + 1] + 0.0722 * a[p + 2];
    lumB[i] = 0.2126 * b[p] + 0.7152 * b[p + 1] + 0.0722 * b[p + 2];
  }

  const mse = sse / (nPixels * 3);
  const rmse = Math.sqrt(mse);
  const meanAbsErr = mae / (nPixels * 3);
  const psnrDb = mse === 0 ? Infinity : 10 * Math.log10((255 * 255) / mse);

  const C1 = (0.01 * 255) ** 2;
  const C2 = (0.03 * 255) ** 2;
  const win = 8;
  let ssimSum = 0;
  let winCount = 0;

  if (width >= win && height >= win) {
    for (let y = 0; y + win <= height; y += win) {
      for (let x = 0; x + win <= width; x += win) {
        let sumA = 0;
        let sumB = 0;
        for (let wy = 0; wy < win; wy++) {
          const row = (y + wy) * width + x;
          for (let wx = 0; wx < win; wx++) {
            sumA += lumA[row + wx];
            sumB += lumB[row + wx];
          }
        }
        const m = win * win;
        const muA = sumA / m;
        const muB = sumB / m;
        let varA = 0;
        let varB = 0;
        let covAB = 0;
        for (let wy = 0; wy < win; wy++) {
          const row = (y + wy) * width + x;
          for (let wx = 0; wx < win; wx++) {
            const da = lumA[row + wx] - muA;
            const db = lumB[row + wx] - muB;
            varA += da * da;
            varB += db * db;
            covAB += da * db;
          }
        }
        varA /= m - 1;
        varB /= m - 1;
        covAB /= m - 1;
        const num = (2 * muA * muB + C1) * (2 * covAB + C2);
        const den = (muA * muA + muB * muB + C1) * (varA + varB + C2);
        ssimSum += num / den;
        winCount++;
      }
    }
  } else {
    ssimSum = mse === 0 ? 1 : 0;
    winCount = 1;
  }

  return {
    width,
    height,
    rmse: Number(rmse.toFixed(4)),
    mae: Number(meanAbsErr.toFixed(4)),
    psnrDb: Number.isFinite(psnrDb) ? Number(psnrDb.toFixed(2)) : 999.0,
    ssim: Number((ssimSum / winCount).toFixed(6)),
  };
}

function parseArgs(argv) {
  const out = { minSsim: 0.985, presets: 'scripts/golden-shots.json', selfTest: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--baseline') out.baseline = argv[++i];
    else if (a === '--current') out.current = argv[++i];
    else if (a === '--presets') out.presets = argv[++i];
    else if (a === '--min-ssim') out.minSsim = Number(argv[++i]);
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--self-test') out.selfTest = true;
  }
  return out;
}

function runSelfTest() {
  const w = 16;
  const h = 16;
  const ref = new Uint8Array(w * h * 3);
  const perturbed = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 3;
      ref[p] = (x * 16) & 255;
      ref[p + 1] = (y * 16) & 255;
      ref[p + 2] = ((x + y) * 8) & 255;
      perturbed[p] = Math.min(255, ref[p] + 4);
      perturbed[p + 1] = ref[p + 1];
      perturbed[p + 2] = ref[p + 2];
    }
  }
  for (let f = 0; f <= 4; f++) {
    const decoded = decodePngRgb(encodePngRgb(w, h, ref, f));
    const exact = compareImagesRgb({ width: w, height: h, rgb: ref }, decoded);
    if (exact.rmse !== 0 || exact.ssim !== 1) {
      throw new Error(`Filter ${f} round-trip failed: ${JSON.stringify(exact)}`);
    }
  }
  const diff = compareImagesRgb(
    { width: w, height: h, rgb: ref },
    { width: w, height: h, rgb: perturbed },
  );
  if (!(diff.ssim > 0.99 && diff.ssim < 1 && diff.rmse > 0 && diff.psnrDb > 35)) {
    throw new Error(`Perturbed metric sanity check failed: ${JSON.stringify(diff)}`);
  }
  console.log(`[PASS] compare-golden-shots self-test (all 5 PNG filters exact; perturbed SSIM=${diff.ssim}, PSNR=${diff.psnrDb} dB, RMSE=${diff.rmse})`);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.selfTest) {
    runSelfTest();
    return;
  }
  if (!args.baseline || !args.current) {
    console.error('Usage: node scripts/compare-golden-shots.mjs --baseline <dir> --current <dir> [--presets scripts/golden-shots.json] [--min-ssim 0.985] [--out report.json]');
    process.exit(2);
  }

  const presetJson = JSON.parse(fs.readFileSync(args.presets, 'utf8'));
  const shots = presetJson.shots ?? presetJson.presets ?? [];
  const results = [];
  let failed = 0;

  for (const shot of shots) {
    const file = `${shot.id}.png`;
    const basePath = path.join(args.baseline, file);
    const curPath = path.join(args.current, file);
    if (!fs.existsSync(basePath) || !fs.existsSync(curPath)) {
      results.push({ id: shot.id, status: 'MISSING', baseExists: fs.existsSync(basePath), curExists: fs.existsSync(curPath) });
      failed++;
      continue;
    }
    const imgA = decodePngRgb(fs.readFileSync(basePath));
    const imgB = decodePngRgb(fs.readFileSync(curPath));
    const metrics = compareImagesRgb(imgA, imgB);
    const pass = metrics.ssim >= args.minSsim;
    if (!pass) failed++;
    results.push({ id: shot.id, status: pass ? 'PASS' : 'FAIL', ...metrics });
    console.log(`[${pass ? 'PASS' : 'FAIL'}] ${shot.id}: SSIM=${metrics.ssim} PSNR=${metrics.psnrDb} dB RMSE=${metrics.rmse}`);
  }

  const report = {
    baseline: args.baseline,
    current: args.current,
    minSsim: args.minSsim,
    totalShots: shots.length,
    failed,
    results,
  };
  if (args.out) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, JSON.stringify(report, null, 2));
  }
  console.log(`\nSummary: ${shots.length - failed}/${shots.length} passed (minSSIM=${args.minSsim})`);
  process.exit(failed === 0 ? 0 : 1);
}

main();
