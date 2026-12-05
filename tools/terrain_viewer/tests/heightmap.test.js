// node tools/terrain_viewer/tests/heightmap.test.js
'use strict';
const assert = require('assert');
const zlib = require('zlib');
const HM = require('../js/heightmap.js');

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
// 16bit グレー PNG。行ごとにフィルタを変えて全種類を通す
function png16(w, h, f) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 16; ihdr[9] = 0;
  const stride = w * 2, rows = [];
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < w; x++) cur.writeUInt16BE(f(x, y), x * 2);
    const ft = y % 5, out = Buffer.alloc(stride + 1); out[0] = ft;
    for (let i = 0; i < stride; i++) {
      const a = i >= 2 ? cur[i - 2] : 0, b = prev[i], c = i >= 2 ? prev[i - 2] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      const pred = [0, a, b, (a + b) >> 1, pr][ft];
      out[i + 1] = (cur[i] - pred) & 0xff;
    }
    rows.push(out); prev = cur;
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

(async () => {
  const f = (x, y) => (x * 997 + y * 4099) % 65536;
  const buf = png16(37, 23, f);
  const r = await HM.decodePng(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
  assert.strictEqual(r.width, 37); assert.strictEqual(r.height, 23); assert.strictEqual(r.bitDepth, 16);
  for (let y = 0; y < 23; y++) for (let x = 0; x < 37; x++) assert.ok(Math.abs(r.values[y * 37 + x] * 65535 - f(x, y)) < 0.01, `px ${x},${y}`);

  const raw = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  const d = HM.decodeRaw(raw.buffer, 'r32');
  assert.strictEqual(d.width, 3); assert.strictEqual(d.values[8], 9);
  assert.throws(() => HM.decodeRaw(new Float32Array(10).buffer, 'r32'));

  const blk = HM.parseBlk('gridCellSize:r=16\nheightScale:r=1314.41\nheightOffset:r=-784.413\nheightMapSizeX:i=2048\nheightMapSizeY:i=2048\nheightMapOffset:p2=-16384, -16384\n');
  assert.deepStrictEqual(blk, { cellSize: 16, heightScale: 1314.41, heightOffset: -784.413, sizeX: 2048, sizeY: 2048, origin: [-16384, -16384] });

  const j = HM.parseWtUnpackJson(JSON.stringify({ source: 'HM2', width: 4, height: 4, cell_size: 2, origin_x: -10, origin_z: 5, height_min: 12.5, height_max: 112.5, covered_fraction: 0.9 }));
  assert.strictEqual(j.offset, 12.5); assert.strictEqual(j.scale, 100); assert.strictEqual(j.zeroIsHole, true); assert.deepStrictEqual(j.origin, [-10, 5]);

  assert.deepStrictEqual(HM.range(new Float32Array([NaN, 3, -1, NaN])), [-1, 3]);
  console.log('ok');
})().catch((e) => { console.error(e); process.exit(1); });
