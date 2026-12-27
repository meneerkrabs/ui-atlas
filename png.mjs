// Minimal PNG reader for the screenshots browsers writes (8-bit RGB/RGBA,
// non-interlaced) and a pixel diff, so the review can skip unchanged screens
// without an image dependency.

import { inflateSync } from "node:zlib";

const SIGNATURE = "89504e470d0a1a0a";

export function decodePng(buffer) {
  if (buffer.subarray(0, 8).toString("hex") !== SIGNATURE) throw new Error("not a PNG");
  let offset = 8, width = 0, height = 0, colorType = 0, bitDepth = 0, interlace = 0;
  let ended = false;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    if (offset + 12 + length > buffer.length) throw new Error("incomplete chunk");
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") { ended = true; break; }
    offset += 12 + length;
  }
  if (!ended || !width || !height || !idat.length) throw new Error("incomplete PNG");
  if (bitDepth !== 8 || interlace !== 0 || ![2, 6].includes(colorType)) {
    throw new Error(`unsupported PNG (depth ${bitDepth}, color type ${colorType}, interlace ${interlace})`);
  }
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const size = height * (stride + 1);
  if (size > 128 * 1024 * 1024) throw new Error("PNG too large");
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: size });
  if (raw.length !== size) throw new Error("incomplete rows");
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    if (filter > 4) throw new Error("unknown PNG filter");
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    const prev = y ? pixels.subarray((y - 1) * stride, y * stride) : null;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[x - channels] : 0;
      const b = prev ? prev[x] : 0;
      const c = prev && x >= channels ? prev[x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[x] = value & 0xff;
    }
  }
  return { width, height, channels, pixels };
}

/** Share of pixels (0..1) whose colour moved by more than `tolerance` on any
 *  RGB channel; 1 when the sizes differ. */
export function diffRatio(pngA, pngB, { tolerance = 24 } = {}) {
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 255) throw new RangeError("invalid tolerance");
  const a = decodePng(pngA), b = decodePng(pngB);
  if (a.width !== b.width || a.height !== b.height) return 1;
  let changed = 0;
  for (let i = 0, j = 0; i < a.pixels.length; i += a.channels, j += b.channels) {
    if (Math.abs(a.pixels[i] - b.pixels[j]) > tolerance || Math.abs(a.pixels[i + 1] - b.pixels[j + 1]) > tolerance
      || Math.abs(a.pixels[i + 2] - b.pixels[j + 2]) > tolerance) changed++;
  }
  return changed / (a.width * a.height);
}