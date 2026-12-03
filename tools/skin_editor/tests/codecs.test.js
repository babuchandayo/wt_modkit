// node tools/skin_editor/tests/codecs.test.js で実行。外部ライブラリ不要。
'use strict';
const assert = require('assert');
const C = require('../js/codecs.js');

function gradient(w, h) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    d[i] = x * 255 / (w - 1); d[i + 1] = y * 255 / (h - 1); d[i + 2] = (x ^ y) & 255; d[i + 3] = (x + y) * 255 / (w + h - 2);
  }
  return { width: w, height: h, data: d };
}
function maxDiff(a, b, skipAlpha) {
  let m = 0;
  for (let i = 0; i < a.length; i++) { if (skipAlpha && i % 4 === 3) continue; m = Math.max(m, Math.abs(a[i] - b[i])); }
  return m;
}
const tests = {
  'TGA 往復は無劣化'() {
    const img = gradient(64, 32);
    const back = C.decodeTGA(C.encodeTGA(img));
    assert.strictEqual(back.width, 64); assert.strictEqual(back.height, 32);
    assert.strictEqual(maxDiff(img.data, back.data), 0);
  },
  'TGA 下原点・24bit・RLE を読める'() {
    // 2x2、24bit、RLE、左下原点: 下段 = 赤赤（RLE）、上段 = 緑 青（生）
    const hdr = [0, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, 0, 24, 0];
    const body = [0x81, 0, 0, 255, 0x01, 0, 255, 0, 255, 0, 0];
    const img = C.decodeTGA(new Uint8Array(hdr.concat(body)).buffer);
    assert.deepStrictEqual(Array.from(img.data), [0, 255, 0, 255, 0, 0, 255, 255, 255, 0, 0, 255, 255, 0, 0, 255]);
    assert.strictEqual(img.hasAlpha, false);
  },
  'DDS RGBA8 往復は無劣化、ミップマップ数が正しい'() {
    const img = gradient(64, 64);
    const buf = C.encodeDDS(img, { format: 'RGBA8', mipmaps: true });
    const back = C.decodeDDS(buf);
    assert.strictEqual(back.mipmaps, 7);
    assert.strictEqual(maxDiff(img.data, back.data), 0);
  },
  'DXT5 は誤差が小さく、アルファを保つ'() {
    const img = gradient(128, 128);
    const buf = C.encodeDDS(img, { format: 'DXT5', mipmaps: true });
    assert.strictEqual(buf.byteLength, 128 + [128, 64, 32, 16, 8, 4, 2, 1].reduce((a, s) => a + Math.max(1, s >> 2) ** 2 * 16, 0));
    const back = C.decodeDDS(buf);
    assert.ok(maxDiff(img.data, back.data) <= 12, 'max diff ' + maxDiff(img.data, back.data));
  },
  'DXT1 はカラーの誤差が小さい'() {
    const img = gradient(64, 64);
    const back = C.decodeDDS(C.encodeDDS(img, { format: 'DXT1' }));
    assert.ok(maxDiff(img.data, back.data, true) <= 12);
  },
  '単色ブロックはほぼ正確'() {
    const img = { width: 8, height: 8, data: new Uint8ClampedArray(256).map((_, i) => [90, 110, 70, 0][i % 4]) };
    const back = C.decodeDDS(C.encodeDDS(img, { format: 'DXT5' }));
    assert.ok(maxDiff(img.data, back.data) <= 4);
  },
  '未対応形式は分かるエラーを出す'() {
    assert.throws(() => C.decodeAny('a.png', new Uint8Array(20).buffer), /対応していない/);
  },
};
let fail = 0;
for (const [name, fn] of Object.entries(tests)) {
  try { fn(); console.log('ok   ' + name); } catch (e) { fail++; console.log('FAIL ' + name + '\n     ' + e.message); }
}
process.exit(fail ? 1 : 0);
