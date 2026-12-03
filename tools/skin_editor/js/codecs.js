// TGA / DDS の読み書き。ブラウザ（window.WTCodecs）と Node（module.exports）の両方で使える。
// 画像は { width, height, data: Uint8ClampedArray (RGBA, 上から下) } で扱う。
(function (root) {
  'use strict';

  // ---------------- TGA ----------------

  function decodeTGA(buf) {
    const b = new Uint8Array(buf);
    if (b.length < 18) throw new Error('TGA: ファイルが短すぎます');
    const idLen = b[0], cmapType = b[1], type = b[2];
    const cmapLen = b[5] | (b[6] << 8), cmapDepth = b[7];
    const w = b[12] | (b[13] << 8), h = b[14] | (b[15] << 8);
    const bpp = b[16], desc = b[17];
    if (![2, 3, 10, 11].includes(type)) throw new Error('TGA: 未対応の形式です (type=' + type + ')');
    const gray = type === 3 || type === 11;
    const rle = type === 10 || type === 11;
    if (gray ? bpp !== 8 : (bpp !== 24 && bpp !== 32)) throw new Error('TGA: 未対応のビット数です (' + bpp + 'bpp)');
    const px = bpp >> 3;
    let p = 18 + idLen + (cmapType ? cmapLen * Math.ceil(cmapDepth / 8) : 0);
    const n = w * h;
    const raw = new Uint8Array(n * px);
    if (!rle) {
      if (p + raw.length > b.length) throw new Error('TGA: データが途中で切れています');
      raw.set(b.subarray(p, p + raw.length));
    } else {
      let o = 0;
      while (o < raw.length) {
        if (p >= b.length) throw new Error('TGA: RLEデータが途中で切れています');
        const c = b[p++], cnt = (c & 0x7f) + 1;
        if (c & 0x80) {
          for (let i = 0; i < cnt; i++) for (let k = 0; k < px; k++) raw[o++] = b[p + k];
          p += px;
        } else {
          const len = cnt * px;
          raw.set(b.subarray(p, p + len), o);
          o += len; p += len;
        }
      }
    }
    const out = new Uint8ClampedArray(n * 4);
    const topDown = (desc & 0x20) !== 0, rightLeft = (desc & 0x10) !== 0;
    const hasAlpha = bpp === 32;
    for (let y = 0; y < h; y++) {
      const sy = topDown ? y : h - 1 - y;
      for (let x = 0; x < w; x++) {
        const sx = rightLeft ? w - 1 - x : x;
        const s = (sy * w + sx) * px, d = (y * w + x) * 4;
        if (gray) { out[d] = out[d + 1] = out[d + 2] = raw[s]; out[d + 3] = 255; }
        else {
          out[d] = raw[s + 2]; out[d + 1] = raw[s + 1]; out[d + 2] = raw[s];
          out[d + 3] = hasAlpha ? raw[s + 3] : 255;
        }
      }
    }
    return { width: w, height: h, data: out, hasAlpha, format: gray ? 'TGA 8bit gray' : 'TGA ' + bpp + 'bit' + (rle ? ' RLE' : '') };
  }

  // 非圧縮 32bit（アルファ8bit、左上原点）で書き出す
  function encodeTGA(img) {
    const { width: w, height: h, data } = img;
    const out = new Uint8Array(18 + w * h * 4);
    out[2] = 2;
    out[12] = w & 255; out[13] = w >> 8; out[14] = h & 255; out[15] = h >> 8;
    out[16] = 32; out[17] = 0x28;
    for (let i = 0, o = 18; i < w * h; i++, o += 4) {
      out[o] = data[i * 4 + 2]; out[o + 1] = data[i * 4 + 1]; out[o + 2] = data[i * 4]; out[o + 3] = data[i * 4 + 3];
    }
    return out.buffer;
  }

  // ---------------- DDS 共通 ----------------

  const DDSD_CAPS = 0x1, DDSD_HEIGHT = 0x2, DDSD_WIDTH = 0x4, DDSD_PITCH = 0x8, DDSD_PIXELFORMAT = 0x1000,
    DDSD_MIPMAPCOUNT = 0x20000, DDSD_LINEARSIZE = 0x80000;
  const DDPF_ALPHAPIXELS = 0x1, DDPF_FOURCC = 0x4, DDPF_RGB = 0x40, DDPF_LUMINANCE = 0x20000;
  const DDSCAPS_COMPLEX = 0x8, DDSCAPS_TEXTURE = 0x1000, DDSCAPS_MIPMAP = 0x400000;

  function fourCC(s) { return s.charCodeAt(0) | (s.charCodeAt(1) << 8) | (s.charCodeAt(2) << 16) | (s.charCodeAt(3) << 24); }
  function fourCCStr(v) { return String.fromCharCode(v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255); }

  function rgb565(c) {
    const r = (c >> 11) & 31, g = (c >> 5) & 63, bl = c & 31;
    return [(r << 3) | (r >> 2), (g << 2) | (g >> 4), (bl << 3) | (bl >> 2)];
  }

  // 4x4 カラーブロック（BC1/BC2/BC3 共通部）を展開。forceFour は BC2/BC3 用
  function decodeColorBlock(b, p, out, forceFour) {
    const c0 = b[p] | (b[p + 1] << 8), c1 = b[p + 2] | (b[p + 3] << 8);
    const a = rgb565(c0), z = rgb565(c1);
    const pal = [a.concat(255), z.concat(255)];
    if (forceFour || c0 > c1) {
      pal.push([(2 * a[0] + z[0] + 1) / 3 | 0, (2 * a[1] + z[1] + 1) / 3 | 0, (2 * a[2] + z[2] + 1) / 3 | 0, 255]);
      pal.push([(a[0] + 2 * z[0] + 1) / 3 | 0, (a[1] + 2 * z[1] + 1) / 3 | 0, (a[2] + 2 * z[2] + 1) / 3 | 0, 255]);
    } else {
      pal.push([(a[0] + z[0]) >> 1, (a[1] + z[1]) >> 1, (a[2] + z[2]) >> 1, 255]);
      pal.push([0, 0, 0, 0]);
    }
    const bits = b[p + 4] | (b[p + 5] << 8) | (b[p + 6] << 16) | (b[p + 7] << 24);
    for (let i = 0; i < 16; i++) {
      const c = pal[(bits >>> (2 * i)) & 3];
      out[i * 4] = c[0]; out[i * 4 + 1] = c[1]; out[i * 4 + 2] = c[2]; out[i * 4 + 3] = c[3];
    }
  }

  function decodeBC3Alpha(b, p, out) {
    const a0 = b[p], a1 = b[p + 1];
    const pal = [a0, a1];
    if (a0 > a1) for (let i = 1; i < 7; i++) pal.push(((7 - i) * a0 + i * a1 + 3) / 7 | 0);
    else { for (let i = 1; i < 5; i++) pal.push(((5 - i) * a0 + i * a1 + 2) / 5 | 0); pal.push(0, 255); }
    // 48bit のインデックス
    let lo = b[p + 2] | (b[p + 3] << 8) | (b[p + 4] << 16);
    let hi = b[p + 5] | (b[p + 6] << 8) | (b[p + 7] << 16);
    for (let i = 0; i < 16; i++) {
      const v = i < 8 ? (lo >> (3 * i)) & 7 : (hi >> (3 * (i - 8))) & 7;
      out[i * 4 + 3] = pal[v];
    }
  }

  function decodeBlocks(b, p, w, h, kind) {
    const out = new Uint8ClampedArray(w * h * 4);
    const blk = new Uint8ClampedArray(64);
    const bw = Math.max(1, (w + 3) >> 2), bh = Math.max(1, (h + 3) >> 2);
    const step = kind === 'DXT1' ? 8 : 16;
    if (p + bw * bh * step > b.length) throw new Error('DDS: データが途中で切れています');
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      if (kind === 'DXT1') decodeColorBlock(b, p, blk, false);
      else {
        decodeColorBlock(b, p + 8, blk, true);
        if (kind === 'DXT5') decodeBC3Alpha(b, p, blk);
        else for (let i = 0; i < 16; i++) { const v = (b[p + (i >> 1)] >> ((i & 1) * 4)) & 15; blk[i * 4 + 3] = v * 17; }
      }
      p += step;
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
        const X = bx * 4 + x, Y = by * 4 + y;
        if (X >= w || Y >= h) continue;
        const s = (y * 4 + x) * 4, d = (Y * w + X) * 4;
        out[d] = blk[s]; out[d + 1] = blk[s + 1]; out[d + 2] = blk[s + 2]; out[d + 3] = blk[s + 3];
      }
    }
    return out;
  }

  function maskShift(m) { if (!m) return [0, 0]; let s = 0; while (!((m >>> s) & 1)) s++; let n = 0; while ((m >>> (s + n)) & 1) n++; return [s, n]; }

  function decodeDDS(buf) {
    const b = new Uint8Array(buf);
    const dv = new DataView(buf instanceof ArrayBuffer ? buf : b.buffer, b.byteOffset);
    if (b.length < 128 || dv.getUint32(0, true) !== fourCC('DDS ')) throw new Error('DDS: ヘッダが不正です');
    const h = dv.getUint32(12, true), w = dv.getUint32(16, true);
    const mips = dv.getUint32(28, true) || 1;
    const pfFlags = dv.getUint32(80, true), cc = dv.getUint32(84, true), bits = dv.getUint32(88, true);
    const rM = dv.getUint32(92, true), gM = dv.getUint32(96, true), bM = dv.getUint32(100, true), aM = dv.getUint32(104, true);
    let p = 128;
    if (pfFlags & DDPF_FOURCC) {
      let s = fourCCStr(cc);
      if (s === 'DX10') {
        const dxgi = dv.getUint32(128, true); p += 20;
        const map = { 71: 'DXT1', 72: 'DXT1', 74: 'DXT3', 75: 'DXT3', 77: 'DXT5', 78: 'DXT5', 28: 'RGBA8', 29: 'RGBA8', 87: 'BGRA8', 91: 'BGRA8' };
        s = map[dxgi];
        if (!s) throw new Error('DDS: 未対応のDXGI形式です (' + dxgi + (dxgi >= 97 && dxgi <= 99 ? ' = BC7' : '') + ')。DXT1/DXT5 か非圧縮で保存し直してください');
        if (s === 'RGBA8' || s === 'BGRA8') {
          if (p + w * h * 4 > b.length) throw new Error('DDS: データが途中で切れています');
          const out = new Uint8ClampedArray(w * h * 4);
          for (let i = 0; i < w * h; i++) {
            const o = p + i * 4;
            if (s === 'RGBA8') { out[i * 4] = b[o]; out[i * 4 + 1] = b[o + 1]; out[i * 4 + 2] = b[o + 2]; }
            else { out[i * 4] = b[o + 2]; out[i * 4 + 1] = b[o + 1]; out[i * 4 + 2] = b[o]; }
            out[i * 4 + 3] = b[o + 3];
          }
          return { width: w, height: h, data: out, hasAlpha: true, mipmaps: mips, format: 'DDS ' + s };
        }
      }
      if (s === 'DXT2') s = 'DXT3';
      if (s === 'DXT4') s = 'DXT5';
      if (!['DXT1', 'DXT3', 'DXT5'].includes(s)) throw new Error('DDS: 未対応の圧縮形式です (' + s + ')');
      return { width: w, height: h, data: decodeBlocks(b, p, w, h, s), hasAlpha: s !== 'DXT1', mipmaps: mips, format: 'DDS ' + s };
    }
    if (pfFlags & (DDPF_RGB | DDPF_LUMINANCE)) {
      const px = bits >> 3;
      if (![1, 2, 3, 4].includes(px)) throw new Error('DDS: 未対応のビット数です (' + bits + ')');
      const hdrPitch = dv.getUint32(20, true), hdrFlags = dv.getUint32(8, true);
      const pitch = (hdrFlags & DDSD_PITCH) && hdrPitch >= w * px ? hdrPitch : w * px;
      if (p + pitch * h > b.length) throw new Error('DDS: データが途中で切れています');
      const sh = [rM, gM, bM, aM].map(maskShift);
      const hasA = (pfFlags & DDPF_ALPHAPIXELS) && aM;
      const lum = (pfFlags & DDPF_LUMINANCE) !== 0;
      const out = new Uint8ClampedArray(w * h * 4);
      const get = (ch, v) => { const [s, n] = sh[ch]; if (!n) return 0; const max = (1 << n) - 1; return Math.round(((v >>> s) & max) * 255 / max); };
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const o = p + y * pitch + x * px;
        let v = 0; for (let k = px - 1; k >= 0; k--) v = (v * 256) + b[o + k];
        v >>>= 0;
        const d = (y * w + x) * 4;
        if (lum) { out[d] = out[d + 1] = out[d + 2] = get(0, v); }
        else { out[d] = get(0, v); out[d + 1] = get(1, v); out[d + 2] = get(2, v); }
        out[d + 3] = hasA ? get(3, v) : 255;
      }
      return { width: w, height: h, data: out, hasAlpha: !!hasA, mipmaps: mips, format: 'DDS ' + bits + 'bit' + (lum ? ' L' : ' RGB') };
    }
    throw new Error('DDS: 未対応のピクセル形式です');
  }

  // ---------------- DXT エンコーダ ----------------

  function to565(r, g, b) { return ((Math.round(r * 31 / 255) << 11) | (Math.round(g * 63 / 255) << 5) | Math.round(b * 31 / 255)) & 0xffff; }

  // 主成分方向でレンジフィットし、端点を最小二乗で1回だけ詰める簡易エンコーダ
  function encodeColorBlock(px, out, o, allowTransparent) {
    // px: 16*4 RGBA
    let mr = 0, mg = 0, mb = 0, cnt = 0;
    const transparent = new Array(16).fill(false);
    for (let i = 0; i < 16; i++) {
      if (allowTransparent && px[i * 4 + 3] < 128) { transparent[i] = true; continue; }
      mr += px[i * 4]; mg += px[i * 4 + 1]; mb += px[i * 4 + 2]; cnt++;
    }
    if (cnt === 0) { // 全部透明
      out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 0;
      out[o + 4] = out[o + 5] = out[o + 6] = out[o + 7] = 0xff; return;
    }
    mr /= cnt; mg /= cnt; mb /= cnt;
    let cxx = 0, cxy = 0, cxz = 0, cyy = 0, cyz = 0, czz = 0;
    for (let i = 0; i < 16; i++) {
      if (transparent[i]) continue;
      const r = px[i * 4] - mr, g = px[i * 4 + 1] - mg, b = px[i * 4 + 2] - mb;
      cxx += r * r; cxy += r * g; cxz += r * b; cyy += g * g; cyz += g * b; czz += b * b;
    }
    let vx = 1, vy = 1, vz = 1;
    for (let it = 0; it < 8; it++) {
      const nx = cxx * vx + cxy * vy + cxz * vz, ny = cxy * vx + cyy * vy + cyz * vz, nz = cxz * vx + cyz * vy + czz * vz;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-6) break;
      vx = nx / len; vy = ny / len; vz = nz / len;
    }
    let tmin = Infinity, tmax = -Infinity;
    for (let i = 0; i < 16; i++) {
      if (transparent[i]) continue;
      const t = (px[i * 4] - mr) * vx + (px[i * 4 + 1] - mg) * vy + (px[i * 4 + 2] - mb) * vz;
      if (t < tmin) tmin = t; if (t > tmax) tmax = t;
    }
    let e0 = [mr + vx * tmax, mg + vy * tmax, mb + vz * tmax];
    let e1 = [mr + vx * tmin, mg + vy * tmin, mb + vz * tmin];
    const clamp = v => Math.max(0, Math.min(255, v));
    e0 = e0.map(clamp); e1 = e1.map(clamp);

    const useThree = allowTransparent && transparent.some(Boolean);
    let c0 = to565(e0[0], e0[1], e0[2]), c1 = to565(e1[0], e1[1], e1[2]);
    if (useThree) { if (c0 > c1) { const t = c0; c0 = c1; c1 = t; } }
    else {
      if (c0 < c1) { const t = c0; c0 = c1; c1 = t; }
      if (c0 === c1) { // 単色
        out[o] = c0 & 255; out[o + 1] = c0 >> 8; out[o + 2] = c1 & 255; out[o + 3] = c1 >> 8;
        out[o + 4] = out[o + 5] = out[o + 6] = out[o + 7] = 0; return;
      }
    }
    const a = rgb565(c0), z = rgb565(c1);
    const pal = useThree
      ? [a, z, [(a[0] + z[0]) >> 1, (a[1] + z[1]) >> 1, (a[2] + z[2]) >> 1]]
      : [a, z, [(2 * a[0] + z[0] + 1) / 3 | 0, (2 * a[1] + z[1] + 1) / 3 | 0, (2 * a[2] + z[2] + 1) / 3 | 0],
        [(a[0] + 2 * z[0] + 1) / 3 | 0, (a[1] + 2 * z[1] + 1) / 3 | 0, (a[2] + 2 * z[2] + 1) / 3 | 0]];
    let bits = 0;
    for (let i = 0; i < 16; i++) {
      let best = 0;
      if (transparent[i]) best = 3;
      else {
        let bd = Infinity;
        for (let k = 0; k < pal.length; k++) {
          const dr = px[i * 4] - pal[k][0], dg = px[i * 4 + 1] - pal[k][1], db = px[i * 4 + 2] - pal[k][2];
          const d = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11;
          if (d < bd) { bd = d; best = k; }
        }
      }
      bits |= best << (2 * i);
    }
    out[o] = c0 & 255; out[o + 1] = c0 >> 8; out[o + 2] = c1 & 255; out[o + 3] = c1 >> 8;
    out[o + 4] = bits & 255; out[o + 5] = (bits >>> 8) & 255; out[o + 6] = (bits >>> 16) & 255; out[o + 7] = (bits >>> 24) & 255;
  }

  function encodeAlphaBlock(px, out, o) {
    let mn = 255, mx = 0;
    for (let i = 0; i < 16; i++) { const a = px[i * 4 + 3]; if (a < mn) mn = a; if (a > mx) mx = a; }
    out[o] = mx; out[o + 1] = mn;
    const pal = [mx, mn];
    if (mx > mn) for (let i = 1; i < 7; i++) pal.push(((7 - i) * mx + i * mn + 3) / 7 | 0);
    let lo = 0, hi = 0;
    for (let i = 0; i < 16; i++) {
      const a = px[i * 4 + 3];
      let best = 0, bd = 1e9;
      for (let k = 0; k < pal.length; k++) { const d = Math.abs(a - pal[k]); if (d < bd) { bd = d; best = k; } }
      if (i < 8) lo |= best << (3 * i); else hi |= best << (3 * (i - 8));
    }
    out[o + 2] = lo & 255; out[o + 3] = (lo >> 8) & 255; out[o + 4] = (lo >> 16) & 255;
    out[o + 5] = hi & 255; out[o + 6] = (hi >> 8) & 255; out[o + 7] = (hi >> 16) & 255;
  }

  function encodeBlocks(img, kind) {
    const { width: w, height: h, data } = img;
    const bw = Math.max(1, (w + 3) >> 2), bh = Math.max(1, (h + 3) >> 2);
    const step = kind === 'DXT1' ? 8 : 16;
    const out = new Uint8Array(bw * bh * step);
    const px = new Uint8Array(64);
    let o = 0;
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
        const X = Math.min(w - 1, bx * 4 + x), Y = Math.min(h - 1, by * 4 + y);
        const s = (Y * w + X) * 4, d = (y * 4 + x) * 4;
        px[d] = data[s]; px[d + 1] = data[s + 1]; px[d + 2] = data[s + 2]; px[d + 3] = data[s + 3];
      }
      if (kind === 'DXT1') encodeColorBlock(px, out, o, false);
      else { encodeAlphaBlock(px, out, o); encodeColorBlock(px, out, o + 8, false); }
      o += step;
    }
    return out;
  }

  // 2x2 平均で縮小
  function downsample(img) {
    const w = Math.max(1, img.width >> 1), h = Math.max(1, img.height >> 1);
    const out = new Uint8ClampedArray(w * h * 4), s = img.data, sw = img.width, sh = img.height;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const x0 = Math.min(sw - 1, x * 2), x1 = Math.min(sw - 1, x * 2 + 1), y0 = Math.min(sh - 1, y * 2), y1 = Math.min(sh - 1, y * 2 + 1);
      for (let c = 0; c < 4; c++) {
        out[(y * w + x) * 4 + c] = (s[(y0 * sw + x0) * 4 + c] + s[(y0 * sw + x1) * 4 + c] + s[(y1 * sw + x0) * 4 + c] + s[(y1 * sw + x1) * 4 + c] + 2) >> 2;
      }
    }
    return { width: w, height: h, data: out };
  }

  // format: 'DXT5' | 'DXT1' | 'RGBA8'。mipmaps: true なら 1x1 まで、数値ならその枚数まで
  function encodeDDS(img, opts) {
    opts = opts || {};
    const format = opts.format || 'DXT5';
    const levels = [img];
    if (opts.mipmaps) {
      const max = typeof opts.mipmaps === 'number' ? opts.mipmaps : 99;
      let cur = img;
      while ((cur.width > 1 || cur.height > 1) && levels.length < max) { cur = downsample(cur); levels.push(cur); }
    }
    const parts = levels.map(l => {
      if (format === 'RGBA8') {
        const o = new Uint8Array(l.width * l.height * 4);
        for (let i = 0; i < l.width * l.height; i++) { o[i * 4] = l.data[i * 4 + 2]; o[i * 4 + 1] = l.data[i * 4 + 1]; o[i * 4 + 2] = l.data[i * 4]; o[i * 4 + 3] = l.data[i * 4 + 3]; }
        return o;
      }
      return encodeBlocks(l, format);
    });
    const total = 128 + parts.reduce((a, p) => a + p.length, 0);
    const out = new Uint8Array(total), dv = new DataView(out.buffer);
    dv.setUint32(0, fourCC('DDS '), true);
    dv.setUint32(4, 124, true);
    const compressed = format !== 'RGBA8';
    let flags = DDSD_CAPS | DDSD_HEIGHT | DDSD_WIDTH | DDSD_PIXELFORMAT | (compressed ? DDSD_LINEARSIZE : DDSD_PITCH);
    if (levels.length > 1) flags |= DDSD_MIPMAPCOUNT;
    dv.setUint32(8, flags, true);
    dv.setUint32(12, img.height, true);
    dv.setUint32(16, img.width, true);
    dv.setUint32(20, compressed ? parts[0].length : img.width * 4, true);
    dv.setUint32(28, levels.length, true);
    dv.setUint32(76, 32, true);
    if (compressed) {
      dv.setUint32(80, DDPF_FOURCC, true);
      dv.setUint32(84, fourCC(format), true);
    } else {
      dv.setUint32(80, DDPF_RGB | DDPF_ALPHAPIXELS, true);
      dv.setUint32(88, 32, true);
      dv.setUint32(92, 0x00ff0000, true); dv.setUint32(96, 0x0000ff00, true); dv.setUint32(100, 0x000000ff, true); dv.setUint32(104, 0xff000000, true);
    }
    dv.setUint32(108, DDSCAPS_TEXTURE | (levels.length > 1 ? DDSCAPS_COMPLEX | DDSCAPS_MIPMAP : 0), true);
    let o = 128;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out.buffer;
  }

  function decodeAny(name, buf) {
    const lower = name.toLowerCase();
    const b = new Uint8Array(buf);
    if (b.length >= 4 && b[0] === 0x44 && b[1] === 0x44 && b[2] === 0x53 && b[3] === 0x20) return decodeDDS(buf);
    if (lower.endsWith('.tga')) return decodeTGA(buf);
    throw new Error('対応していないファイルです: ' + name);
  }

  const api = { decodeTGA, encodeTGA, decodeDDS, encodeDDS, decodeAny, downsample };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WTCodecs = api;
})(typeof window !== 'undefined' ? window : this);
