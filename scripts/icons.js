import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";

function crc32(buffer) {
  let crc = ~0;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return ~crc >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const name = Buffer.from(type);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}

function encodePng(size, pixels) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const row = y * (size * 4 + 1);
    raw[row] = 0;
    pixels.copy(raw, row + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function drawIcon(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const radius = size * 0.22;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const inside = rounded(x, y, size, radius);
      const offset = (y * size + x) * 4;
      if (!inside) {
        pixels[offset + 3] = 0;
        continue;
      }
      const bar = readerBar(x, y, size);
      if (bar) {
        pixels[offset] = 244;
        pixels[offset + 1] = 239;
        pixels[offset + 2] = 230;
        pixels[offset + 3] = 255;
      } else {
        pixels[offset] = 14;
        pixels[offset + 1] = 107;
        pixels[offset + 2] = 102;
        pixels[offset + 3] = 255;
      }
    }
  }
  return encodePng(size, pixels);
}

function rounded(x, y, size, radius) {
  const max = size - 1;
  const cx = x < radius ? radius : x > max - radius ? max - radius : x;
  const cy = y < radius ? radius : y > max - radius ? max - radius : y;
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function readerBar(x, y, size) {
  const left = size * 0.28;
  const right = size * 0.72;
  const thickness = Math.max(2, size * 0.08);
  const centers = [0.36, 0.5, 0.64];
  if (x < left || x > right) return false;
  return centers.some((center) => Math.abs(y - size * center) <= thickness / 2);
}

export async function writeIcons(directory) {
  await mkdir(directory, { recursive: true });
  for (const size of [16, 48, 128]) {
    await writeFile(path.join(directory, `icon${size}.png`), drawIcon(size));
  }
}
