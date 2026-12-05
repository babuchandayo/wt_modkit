// 高さデータの読み込み（ブラウザ内だけで処理し、どこにも送信しない）
// 対応: グレー PNG（8/16bit。ブラウザ標準のデコードは 8bit に丸めるので自前で読む）、
//       生データ .r32（float32 LE）/ .r16（uint16 LE）、wt-unpack の JSON、CDK の heightmapLand.plugin.blk
(function (root) {
  'use strict';

  async function inflateZlib(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function paeth(a, b, c) {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  }

  // PNG を読み、1チャンネル目を 0〜1 に正規化した Float32Array で返す
  async function decodePng(buf) {
    const u8 = new Uint8Array(buf);
    const sig = [137, 80, 78, 71, 13, 10, 26, 10];
    for (let i = 0; i < 8; i++) if (u8[i] !== sig[i]) throw new Error('PNG ではありません');
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    let pos = 8, w = 0, h = 0, depth = 0, ctype = 0, interlace = 0;
    const idat = [];
    while (pos + 8 <= u8.length) {
      const len = dv.getUint32(pos);
      const type = String.fromCharCode(u8[pos + 4], u8[pos + 5], u8[pos + 6], u8[pos + 7]);
      const data = u8.subarray(pos + 8, pos + 8 + len);
      if (type === 'IHDR') {
        w = dv.getUint32(pos + 8); h = dv.getUint32(pos + 12);
        depth = data[8]; ctype = data[9]; interlace = data[12];
      } else if (type === 'IDAT') idat.push(data);
      else if (type === 'IEND') break;
      pos += 12 + len;
    }
    if (!w || !h) throw new Error('PNG のヘッダーが読めません');
    if (interlace) throw new Error('インターレース PNG には対応していません');
    const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[ctype];
    if (!channels || (depth !== 8 && depth !== 16)) throw new Error(`未対応の PNG 形式です（色タイプ ${ctype}, ${depth}bit）`);
    let total = 0; for (const c of idat) total += c.length;
    const z = new Uint8Array(total); let o = 0; for (const c of idat) { z.set(c, o); o += c.length; }
    const raw = await inflateZlib(z);
    const bpp = channels * depth / 8, stride = w * bpp;
    if (raw.length < h * (stride + 1)) throw new Error('PNG のデータが足りません');
    const out = new Float32Array(w * h);
    let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
    const max = depth === 16 ? 65535 : 255;
    for (let y = 0; y < h; y++) {
      const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
        let v = src[i];
        if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1; else if (f === 4) v += paeth(a, b, c);
        cur[i] = v;
      }
      for (let x = 0; x < w; x++) {
        const p = x * bpp;
        out[y * w + x] = (depth === 16 ? (cur[p] << 8) | cur[p + 1] : cur[p]) / max;
      }
      const t = prev; prev = cur; cur = t;
    }
    return { width: w, height: h, values: out, bitDepth: depth, normalized: true };
  }

  // 生データ。正方形なら大きさを推定する
  function decodeRaw(buf, kind, sizeX, sizeY) {
    const bytesPer = kind === 'r32' ? 4 : 2;
    const n = Math.floor(buf.byteLength / bytesPer);
    let w = sizeX, h = sizeY;
    if (!w || !h || w * h > n) {
      const s = Math.round(Math.sqrt(n));
      if (s * s !== n) throw new Error(`大きさが分かりません（${n} 個の値）。heightmapLand.plugin.blk も一緒に読み込んでください`);
      w = h = s;
    }
    const dv = new DataView(buf);
    const out = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) out[i] = kind === 'r32' ? dv.getFloat32(i * 4, true) : dv.getUint16(i * 2, true) / 65535;
    return { width: w, height: h, values: out, normalized: kind !== 'r32' };
  }

  // Dagor の blk（テキスト）から必要な値だけ拾う
  function parseBlk(text) {
    const num = (k) => { const m = text.match(new RegExp('^\\s*' + k + ':[ri]\\s*=\\s*([-0-9.eE]+)', 'm')); return m ? Number(m[1]) : undefined; };
    const p2 = (k) => { const m = text.match(new RegExp('^\\s*' + k + ':p2\\s*=\\s*([-0-9.eE]+)\\s*,\\s*([-0-9.eE]+)', 'm')); return m ? [Number(m[1]), Number(m[2])] : undefined; };
    return {
      cellSize: num('gridCellSize'), heightScale: num('heightScale'), heightOffset: num('heightOffset'),
      sizeX: num('heightMapSizeX'), sizeY: num('heightMapSizeY'), origin: p2('heightMapOffset'),
    };
  }

  // wt-unpack の `level --heightmap` が PNG の横に書く JSON
  function parseWtUnpackJson(text) {
    const j = JSON.parse(text);
    if (typeof j.height_min !== 'number' || typeof j.height_max !== 'number') throw new Error('JSON に height_min / height_max がありません');
    return {
      offset: j.height_min, scale: j.height_max - j.height_min, cellSize: j.cell_size,
      origin: [j.origin_x || 0, j.origin_z || 0], zeroIsHole: (j.covered_fraction ?? 1) < 1, source: j.source,
    };
  }

  function range(values) {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < values.length; i++) { const v = values[i]; if (v === v) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    return lo === Infinity ? [0, 0] : [lo, hi];
  }

  const api = { decodePng, decodeRaw, parseBlk, parseWtUnpackJson, range };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Heightmap = api;
})(typeof window !== 'undefined' ? window : globalThis);
