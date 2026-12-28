// Generates the PWA PNG icons locally with zero dependencies.
// Run with: npm run icons
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = resolve(ROOT, 'public', 'icons');

const BG = [17, 19, 22];
const TILE = [24, 27, 31];
const EDGE = [48, 52, 58];
const BAR_LEFT = [126, 134, 144];
const BAR_CENTER = [238, 240, 242];
const BAR_RIGHT = [95, 102, 111];
const DOT = [223, 227, 231];

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuffer = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(
      raw,
      y * (stride + 1) + 1,
    );
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function roundRectDistance(x, y, x0, y0, x1, y1, radius) {
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const hx = (x1 - x0) / 2;
  const hy = (y1 - y0) / 2;
  const dx = Math.abs(x - cx) - (hx - radius);
  const dy = Math.abs(y - cy) - (hy - radius);
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return outside + inside - radius;
}

function fillRoundRect(buffer, size, [x0, y0, x1, y1, radius], color, scale) {
  const left = Math.max(0, Math.floor(x0 * scale));
  const right = Math.min(scale, Math.ceil(x1 * scale));
  const top = Math.max(0, Math.floor(y0 * scale));
  const bottom = Math.min(scale, Math.ceil(y1 * scale));
  const [r, g, b] = color;
  for (let py = top; py < bottom; py += 1) {
    const v = (py + 0.5) / scale;
    for (let px = left; px < right; px += 1) {
      const u = (px + 0.5) / scale;
      if (roundRectDistance(u, v, x0, y0, x1, y1, radius) <= 0) {
        const index = (py * size + px) * 4;
        buffer[index] = r;
        buffer[index + 1] = g;
        buffer[index + 2] = b;
        buffer[index + 3] = 255;
      }
    }
  }
}

function fillCircle(buffer, size, cx, cy, radius, color, scale) {
  const left = Math.max(0, Math.floor((cx - radius) * scale));
  const right = Math.min(scale, Math.ceil((cx + radius) * scale));
  const top = Math.max(0, Math.floor((cy - radius) * scale));
  const bottom = Math.min(scale, Math.ceil((cy + radius) * scale));
  const [r, g, b] = color;
  const radiusSq = radius * radius;
  for (let py = top; py < bottom; py += 1) {
    const v = (py + 0.5) / scale - cy;
    for (let px = left; px < right; px += 1) {
      const u = (px + 0.5) / scale - cx;
      if (u * u + v * v <= radiusSq) {
        const index = (py * size + px) * 4;
        buffer[index] = r;
        buffer[index + 1] = g;
        buffer[index + 2] = b;
        buffer[index + 3] = 255;
      }
    }
  }
}

function renderIcon(size, variant) {
  const factor = 4;
  const scale = size * factor;
  const hi = new Uint8Array(scale * scale * 4);

  // Full-bleed charcoal background (also required for maskable icons).
  for (let i = 0; i < scale * scale; i += 1) {
    hi[i * 4] = BG[0];
    hi[i * 4 + 1] = BG[1];
    hi[i * 4 + 2] = BG[2];
    hi[i * 4 + 3] = 255;
  }

  const maskable = variant === 'maskable';
  const cardInset = maskable ? 0.03 : 0.065;
  const cardRadius = maskable ? 0.22 : 0.2;
  fillRoundRect(
    hi,
    scale,
    [cardInset, cardInset, 1 - cardInset, 1 - cardInset, cardRadius],
    EDGE,
    scale,
  );
  fillRoundRect(
    hi,
    scale,
    [
      cardInset + 0.008,
      cardInset + 0.008,
      1 - cardInset - 0.008,
      1 - cardInset - 0.008,
      cardRadius - 0.008,
    ],
    TILE,
    scale,
  );

  const geometry = maskable
    ? {
        bottom: 0.765,
        width: 0.086,
        radius: 0.043,
        left: { x: 0.327, top: 0.55, color: BAR_LEFT },
        center: { x: 0.457, top: 0.365, color: BAR_CENTER },
        right: { x: 0.587, top: 0.465, color: BAR_RIGHT },
        dot: { cx: 0.63, cy: 0.34, r: 0.03 },
      }
    : {
        bottom: 0.8,
        width: 0.092,
        radius: 0.044,
        left: { x: 0.292, top: 0.53, color: BAR_LEFT },
        center: { x: 0.454, top: 0.32, color: BAR_CENTER },
        right: { x: 0.616, top: 0.44, color: BAR_RIGHT },
        dot: { cx: 0.662, cy: 0.292, r: 0.032 },
      };

  for (const bar of [geometry.left, geometry.center, geometry.right]) {
    fillRoundRect(
      hi,
      scale,
      [bar.x, bar.top, bar.x + geometry.width, geometry.bottom, geometry.radius],
      bar.color,
      scale,
    );
  }
  fillCircle(hi, scale, geometry.dot.cx, geometry.dot.cy, geometry.dot.r, DOT, scale);

  // Downsample by box-filtering the supersampled pixels.
  const out = new Uint8Array(size * size * 4);
  const samples = factor * factor;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < factor; sy += 1) {
        for (let sx = 0; sx < factor; sx += 1) {
          const index = ((y * factor + sy) * scale + (x * factor + sx)) * 4;
          r += hi[index];
          g += hi[index + 1];
          b += hi[index + 2];
          a += hi[index + 3];
        }
      }
      const index = (y * size + x) * 4;
      out[index] = Math.round(r / samples);
      out[index + 1] = Math.round(g / samples);
      out[index + 2] = Math.round(b / samples);
      out[index + 3] = Math.round(a / samples);
    }
  }
  return out;
}

mkdirSync(OUT_DIR, { recursive: true });

const targets = [
  { file: 'icon-192.png', size: 192, variant: 'any' },
  { file: 'icon-512.png', size: 512, variant: 'any' },
  { file: 'icon-maskable-512.png', size: 512, variant: 'maskable' },
  { file: 'apple-touch-icon.png', size: 180, variant: 'any' },
];

for (const target of targets) {
  const rgba = renderIcon(target.size, target.variant);
  const png = encodePng(target.size, target.size, rgba);
  writeFileSync(resolve(OUT_DIR, target.file), png);
  console.log(`wrote icons/${target.file} (${target.size}x${target.size}, ${png.length} bytes)`);
}
