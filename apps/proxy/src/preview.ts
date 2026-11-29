/**
 * Image previews for the watch: a JPEG thumbnail of a message's media is
 * scaled to fit the screen, dithered to the device palette (the watch cannot
 * show anything else) and encoded as a small palette PNG. Garmin Connect
 * fetches it by a one-time URL (it cannot send our headers).
 */
import { crc32, deflateSync } from 'node:zlib';
import type { Message, Thumbnail } from '@mtcute/node';
import { PREVIEW_PALETTE } from '@telegarm/protocol';
import jpeg from 'jpeg-js';
import { newSessionId } from './crypto.ts';

/** Something with JPEG thumbnails: a photo or a document (video, GIF, file…). */
export interface ThumbSource {
  readonly thumbnails: ReadonlyArray<Thumbnail>;
}

/**
 * The part of a message's media that has a previewable image, or null.
 * Stickers are left out (their thumbnails are WebP).
 */
export function previewSource(media: Message['media']): ThumbSource | null {
  if (!media) return null;
  switch (media.type) {
    case 'photo':
      return media;
    case 'video':
    case 'document':
      return usable(media.thumbnails).length > 0 ? media : null;
    case 'webpage': {
      const p = media.preview;
      if (p.photo) return p.photo;
      return p.document && usable(p.document.thumbnails).length > 0 ? p.document : null;
    }
    default:
      return null;
  }
}

/** Real JPEG sizes only: no inline strips, outlines, video or markup "thumbnails". */
interface SizedThumb {
  readonly width: number;
  readonly height: number;
  readonly type: string;
  readonly isVideo: boolean;
}
const usable = <T extends SizedThumb>(thumbs: ReadonlyArray<T>): T[] =>
  thumbs.filter((t) => !t.isVideo && t.type !== 'i' && t.type !== 'j' && Number.isFinite(t.width) && t.width > 0);

/** The smallest thumbnail covering `size` px on its longer side, else the largest. */
export function pickThumbnail<T extends SizedThumb>(thumbs: ReadonlyArray<T>, size: number): T | null {
  const sorted = usable(thumbs).sort((a, b) => Math.max(a.width, a.height) - Math.max(b.width, b.height));
  return sorted.find((t) => Math.max(t.width, t.height) >= size) ?? sorted.at(-1) ?? null;
}

export interface RenderedPreview {
  png: Buffer;
  w: number;
  h: number;
}

/** JPEG → PNG fitted into `size` × `size`, every pixel one of PREVIEW_PALETTE. */
export function renderPreview(jpegData: Uint8Array, size: number): RenderedPreview {
  const img = jpeg.decode(jpegData, {
    useTArray: true,
    formatAsRGBA: false,
    maxResolutionInMP: 12,
    maxMemoryUsageInMB: 64,
  });
  const scale = Math.min(size / img.width, size / img.height);
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const rgb = resize(img.data, img.width, img.height, w, h);
  enhance(rgb);
  return { png: encodePng(dither(rgb, w, h, PREVIEW_PALETTE), w, h, PREVIEW_PALETTE), w, h };
}

/** Area-average resampling (box filter) of packed RGB to w × h floats. */
export function resize(src: Uint8Array, sw: number, sh: number, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h * 3);
  const fx = sw / w;
  const fy = sh / h;
  for (let y = 0; y < h; y++) {
    const y0 = y * fy;
    const y1 = y0 + fy;
    for (let x = 0; x < w; x++) {
      const x0 = x * fx;
      const x1 = x0 + fx;
      let r = 0;
      let g = 0;
      let b = 0;
      let total = 0;
      for (let sy = Math.floor(y0); sy < Math.min(sh, Math.ceil(y1)); sy++) {
        const wy = Math.min(y1, sy + 1) - Math.max(y0, sy);
        for (let sx = Math.floor(x0); sx < Math.min(sw, Math.ceil(x1)); sx++) {
          const wgt = wy * (Math.min(x1, sx + 1) - Math.max(x0, sx));
          const i = (sy * sw + sx) * 3;
          r += src[i]! * wgt;
          g += src[i + 1]! * wgt;
          b += src[i + 2]! * wgt;
          total += wgt;
        }
      }
      const o = (y * w + x) * 3;
      out[o] = r / total;
      out[o + 1] = g / total;
      out[o + 2] = b / total;
    }
  }
  return out;
}

/**
 * Helps an 8-colour palette: stretches luminance between its 2nd and 98th
 * percentile and boosts saturation a little (muted photos otherwise dither
 * to grey noise).
 */
function enhance(rgb: Float32Array): void {
  const n = rgb.length / 3;
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) hist[Math.round(luma(rgb, i * 3))]!++;
  const lo = percentile(hist, n * 0.02);
  const hi = percentile(hist, n * 0.98);
  const k = hi - lo > 16 ? 255 / (hi - lo) : 1;
  const off = hi - lo > 16 ? lo : 0;
  for (let i = 0; i < n; i++) {
    const o = i * 3;
    const l = luma(rgb, o);
    for (let c = 0; c < 3; c++) {
      const sat = l + (rgb[o + c]! - l) * SATURATION;
      rgb[o + c] = (sat - off) * k;
    }
  }
}

const SATURATION = 1.3;
const luma = (rgb: Float32Array, o: number) => 0.299 * rgb[o]! + 0.587 * rgb[o + 1]! + 0.114 * rgb[o + 2]!;

function percentile(hist: Uint32Array, count: number): number {
  let seen = 0;
  for (let v = 0; v < 256; v++) {
    seen += hist[v]!;
    if (seen >= count) return v;
  }
  return 255;
}

/**
 * Floyd–Steinberg error diffusion to palette indices, serpentine (alternating
 * row direction avoids diagonal "worms"). Colour distance is the "redmean"
 * approximation of perceived difference.
 */
export function dither(rgb: Float32Array, w: number, h: number, palette: readonly number[]): Uint8Array {
  const pal = palette.map((c) => [(c >> 16) & 255, (c >> 8) & 255, c & 255] as const);
  const buf = Float32Array.from(rgb);
  const out = new Uint8Array(w * h);
  const spread = (x: number, y: number, er: number, eg: number, eb: number, f: number) => {
    if (x < 0 || x >= w || y >= h) return;
    const o = (y * w + x) * 3;
    buf[o]! += er * f;
    buf[o + 1]! += eg * f;
    buf[o + 2]! += eb * f;
  };
  for (let y = 0; y < h; y++) {
    const dir = y % 2 === 0 ? 1 : -1;
    for (let k = 0; k < w; k++) {
      const x = dir === 1 ? k : w - 1 - k;
      const o = (y * w + x) * 3;
      const r = clamp(buf[o]!);
      const g = clamp(buf[o + 1]!);
      const b = clamp(buf[o + 2]!);
      let best = 0;
      let bestD = Infinity;
      for (let p = 0; p < pal.length; p++) {
        const [pr, pg, pb] = pal[p]!;
        const rm = (r + pr) / 2;
        const d = (2 + rm / 256) * (r - pr) ** 2 + 4 * (g - pg) ** 2 + (2 + (255 - rm) / 256) * (b - pb) ** 2;
        if (d < bestD) {
          bestD = d;
          best = p;
        }
      }
      out[y * w + x] = best;
      const [pr, pg, pb] = pal[best]!;
      const er = r - pr;
      const eg = g - pg;
      const eb = b - pb;
      spread(x + dir, y, er, eg, eb, 7 / 16);
      spread(x - dir, y + 1, er, eg, eb, 3 / 16);
      spread(x, y + 1, er, eg, eb, 5 / 16);
      spread(x + dir, y + 1, er, eg, eb, 1 / 16);
    }
  }
  return out;
}

const clamp = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v);

/** Palette PNG (colour type 3, 8 bits per index). */
export function encodePng(idx: Uint8Array, w: number, h: number, palette: readonly number[]): Buffer {
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0; // filter: none
    raw.set(idx.subarray(y * w, (y + 1) * w), y * (w + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // indexed colour
  const plte = Buffer.alloc(palette.length * 3);
  palette.forEach((c, i) => plte.writeUIntBE(c, i * 3, 3));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('PLTE', plte),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/**
 * Rendered previews by one-time token, in memory only: the watch gets the
 * token from an authenticated call, Garmin Connect fetches the PNG with it
 * shortly after. Expired after `ttlMs`; the oldest is dropped beyond `max`.
 */
export class PreviewStore {
  readonly #items = new Map<string, { png: Buffer; exp: number }>();
  readonly #ttlMs: number;
  readonly #max: number;

  constructor(ttlMs = 60_000, max = 16) {
    this.#ttlMs = ttlMs;
    this.#max = max;
  }

  put(png: Buffer): string {
    this.#sweep();
    while (this.#items.size >= this.#max) this.#items.delete(this.#items.keys().next().value!);
    const token = newSessionId();
    this.#items.set(token, { png, exp: Date.now() + this.#ttlMs });
    return token;
  }

  get(token: string): Buffer | undefined {
    this.#sweep();
    return this.#items.get(token)?.png;
  }

  #sweep(): void {
    const now = Date.now();
    for (const [k, v] of this.#items) if (v.exp <= now) this.#items.delete(k);
  }
}
