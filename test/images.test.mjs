import assert from "node:assert/strict";
import test from "node:test";
import { renderGallery } from '../gallery.mjs';
import { decodePng, diffRatio } from '../png.mjs';
import { deflateSync } from 'node:zlib';

test("the gallery escapes everything it shows", () => {
  const html = renderGallery({
    commit: "abc", startedAt: "now", engines: { wide: "HeadlessChrome/68" }, profiles: { wide: "Wide" },
    cases: [{ profile: "wide", scenario: "ready", screen: "sample", screenLabel: "<b>Sample</b>",
      screenshot: "wide/ready/sample.png",
      findings: [{ check: "i18n", severity: "error", message: "<script>alert(1)</script>", where: "div > p" }] }],
  });
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /1 error/);
});

function png(width, height, pixel) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(type, "ascii"), data, Buffer.alloc(4)]); // CRC is not checked
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 6;
  const rows = [];
  for (let y = 0; y < height; y++) {
    rows.push(Buffer.from([y % 2 ? 2 : 0])); // alternate filters None/Up
    const row = Buffer.alloc(width * 4);
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y);
      const above = y ? pixel(x, y - 1) : [0, 0, 0];
      const raw = y % 2 ? [r - above[0], g - above[1], b - above[2], 0] : [r, g, b, 255];
      raw.forEach((v, i) => { row[x * 4 + i] = v & 0xff; });
    }
    rows.push(row);
  }
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

test('RGB tolerance boundary, Up filter, size and malformed data', () => {
  const base = png(2,2,() => [0,0,0]);
  const other = png(2,2,(x,y) => [24+x*y,0,0]);
  assert.equal(diffRatio(base, other), 0.25);
  assert.equal(diffRatio(base, other,{tolerance:0}), 1);
  assert.equal(diffRatio(base, base), 0);
  assert.equal(diffRatio(base, png(1,1,() => [0,0,0])), 1);
  for (const tolerance of [-1,256,NaN]) assert.throws(() => diffRatio(base,base,{tolerance}), RangeError);
  assert.throws(() => decodePng(base.subarray(0,-1)), /incomplete/);
  assert.throws(() => decodePng(Buffer.alloc(8)), /not a PNG/);
  base.writeUInt32BE(0xffffffff,16);
  assert.throws(() => decodePng(base), /too large/);
});

test('RGB scanlines: None, Sub, Up, Average, Paeth; invalid filters and interlace', () => {
  const chunk = (name,data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length,Buffer.from(name),data,Buffer.alloc(4)]);
  };
  const image = (filter = 4, interlace = 0) => {
    const header = Buffer.from([0,0,0,2, 0,0,0,5, 8,2,0,0,interlace]);
    // Each channel has the same value. Per row: left=10, right=30.
    const rows = [[0,10,30],[1,10,20],[2,0,0],[3,5,10],[filter,0,0]];
    const data = Buffer.from(rows.flatMap(([f,a,b]) => [f,a,a,a,b,b,b]));
    const compressed = deflateSync(data);
    return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'), chunk('IHDR',header),
      chunk('IDAT',compressed.subarray(0,5)), chunk('IDAT',compressed.subarray(5)), chunk('IEND',Buffer.alloc(0))]);
  };
  const rgb = image();
  assert.equal(decodePng(rgb).channels,3);
  assert.equal(diffRatio(rgb,png(2,5,x => Array(3).fill(x ? 30 : 10)),{tolerance:0}),0);
  assert.throws(() => decodePng(image(5)), /unknown PNG filter/);
  assert.throws(() => decodePng(image(4,1)), /unsupported PNG/);
});
