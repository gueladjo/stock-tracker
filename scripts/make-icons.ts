/**
 * Generate the PWA icons (PNG) and favicon (SVG) without any external image dependency:
 * a deep indigo-slate rounded square with a crisp rising 24h market pulse line and emerald dot.
 *
 *   npm run make-icons
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(process.cwd(), 'public', 'icons');
mkdirSync(OUT, { recursive: true });

const BG_TOP = [0x13, 0x26, 0x45] as const;
const BG_BOT = [0x1c, 0x3b, 0x6e] as const;
const LINE_FG = [0x34, 0xd3, 0x99] as const;
const RING_FG = [0x93, 0xc5, 0xfd] as const;

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, data.length);
  const typeBytes = new TextEncoder().encode(type);
  const crcInput = new Uint8Array(typeBytes.length + data.length);
  crcInput.set(typeBytes);
  crcInput.set(data, typeBytes.length);
  const crc = new Uint8Array(4);
  new DataView(crc.buffer).setUint32(0, crc32(crcInput));
  const out = new Uint8Array(4 + crcInput.length + 4);
  out.set(len);
  out.set(crcInput, 4);
  out.set(crc, 4 + crcInput.length);
  return out;
}

function encodePng(size: number, rgba: Uint8Array): Uint8Array {
  const raw = new Uint8Array((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    raw.set(rgba.subarray(y * size * 4, (y + 1) * size * 4), y * (size * 4 + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, size);
  v.setUint32(4, size);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const parts = [
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', new Uint8Array(deflateSync(raw))),
    chunk('IEND', new Uint8Array()),
  ];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function roundedRect(x: number, y: number, cx: number, cy: number, w: number, h: number, r: number): number {
  const dx = Math.abs(x - cx) - (w / 2 - r);
  const dy = Math.abs(y - cy) - (h / 2 - r);
  const ox = Math.max(dx, 0);
  const oy = Math.max(dy, 0);
  return Math.sqrt(ox * ox + oy * oy) + Math.min(Math.max(dx, dy), 0) - r;
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2));
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return Math.sqrt(dx * dx + dy * dy);
}

const POLYLINE: readonly [number, number][] = [
  [0.18, 0.66],
  [0.36, 0.56],
  [0.48, 0.64],
  [0.64, 0.4],
  [0.82, 0.3],
];

function pulseLineDist(x: number, y: number): number {
  let d = Infinity;
  for (let i = 0; i < POLYLINE.length - 1; i++) {
    const [ax, ay] = POLYLINE[i]!;
    const [bx, by] = POLYLINE[i + 1]!;
    d = Math.min(d, segDist(x, y, ax, ay, bx, by));
  }
  return d - 0.044;
}

function clockArcDist(x: number, y: number): number {
  const dx = x - 0.5;
  const dy = y - 0.5;
  const dist = Math.sqrt(dx * dx + dy * dy);
  return Math.abs(dist - 0.37) - 0.022;
}

function dotDist(x: number, y: number): number {
  const dx = x - 0.82;
  const dy = y - 0.3;
  return Math.sqrt(dx * dx + dy * dy) - 0.068;
}

function render(size: number, opts: { maskable: boolean; transparentBg: boolean }): Uint8Array {
  const rgba = new Uint8Array(size * size * 4);
  const ss = 3;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0,
        g = 0,
        b = 0,
        a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (px + (sx + 0.5) / ss) / size;
          const y = (py + (sy + 0.5) / ss) / size;
          const bgDist = opts.maskable ? -1 : roundedRect(x, y, 0.5, 0.5, 1, 1, 0.22);
          const inBg = bgDist <= 0;
          const scale = opts.maskable ? 0.72 : 0.88;
          const lx = (x - 0.5) / scale + 0.5;
          const ly = (y - 0.5) / scale + 0.5;

          const inDot = dotDist(lx, ly) <= 0;
          const inLine = pulseLineDist(lx, ly) <= 0;
          const inRing = clockArcDist(lx, ly) <= 0;

          if (inDot) {
            r += 255;
            g += 255;
            b += 255;
            a += 255;
          } else if (inLine) {
            r += LINE_FG[0];
            g += LINE_FG[1];
            b += LINE_FG[2];
            a += 255;
          } else if (inRing) {
            r += RING_FG[0];
            g += RING_FG[1];
            b += RING_FG[2];
            a += 110;
          } else if (inBg) {
            r += Math.round(BG_TOP[0] + (BG_BOT[0] - BG_TOP[0]) * y);
            g += Math.round(BG_TOP[1] + (BG_BOT[1] - BG_TOP[1]) * y);
            b += Math.round(BG_TOP[2] + (BG_BOT[2] - BG_TOP[2]) * y);
            a += 255;
          } else if (!opts.transparentBg) {
            r += BG_TOP[0];
            g += BG_TOP[1];
            b += BG_TOP[2];
            a += 255;
          }
        }
      }
      const n = ss * ss;
      const i = (py * size + px) * 4;
      const alpha = a / n;
      rgba[i] = alpha ? Math.round(r / n / (alpha / 255)) : 0;
      rgba[i + 1] = alpha ? Math.round(g / n / (alpha / 255)) : 0;
      rgba[i + 2] = alpha ? Math.round(b / n / (alpha / 255)) : 0;
      rgba[i + 3] = Math.round(alpha);
    }
  }
  return rgba;
}

for (const [name, size, maskable, transparent] of [
  ['icon-192.png', 192, false, true],
  ['icon-512.png', 512, false, true],
  ['icon-maskable-512.png', 512, true, false],
  ['apple-touch-icon.png', 180, true, false],
] as const) {
  writeFileSync(join(OUT, name), encodePng(size, render(size, { maskable, transparentBg: transparent })));
  console.log('wrote', name);
}

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#132645"/>
      <stop offset="100%" stop-color="#1c3b6e"/>
    </linearGradient>
  </defs>
  <rect width="100" height="100" rx="22" fill="url(#bg)"/>
  <circle cx="50" cy="50" r="33" fill="none" stroke="#93c5fd" stroke-opacity="0.4" stroke-width="4"/>
  <polyline points="21,64 37,55 48,62 63,41 79,32" fill="none" stroke="#34d399" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="79" cy="32" r="6" fill="#ffffff"/>
</svg>
`;
writeFileSync(join(OUT, 'icon.svg'), svg);
console.log('wrote icon.svg');
