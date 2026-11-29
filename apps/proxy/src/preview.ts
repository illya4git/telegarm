/**
 * Image previews for the watch: a JPEG thumbnail of a message's media is
 * scaled to fill the (round) screen, dithered to the device palette (the
 * watch cannot show anything else) and encoded as compact text (PixelCode)
 * that travels through the normal JSON channel, so no third party (e.g. Garmin
 * Connect's image service) ever sees it.
 */
import type { Message, Thumbnail } from '@mtcute/node';
import { PixelCode, PREVIEW_PALETTE } from '@telegarm/protocol';
import jpeg from 'jpeg-js';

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
  /** Palette indices, row-major, w × h. */
  idx: Uint8Array;
  w: number;
  h: number;
}

/**
 * JPEG → `size` × `size` palette indices: scaled to cover the square and
 * centre-cropped, everything outside the inscribed circle (the round screen)
 * black.
 */
export function renderPreview(jpegData: Uint8Array, size: number): RenderedPreview {
  const img = jpeg.decode(jpegData, {
    useTArray: true,
    formatAsRGBA: false,
    maxResolutionInMP: 12,
    maxMemoryUsageInMB: 64,
  });
  const side = Math.min(img.width, img.height); // source square that covers the screen
  const rgb = resize(img.data, img.width, img.height, (img.width - side) / 2, (img.height - side) / 2, side, size);
  enhance(rgb);
  const idx = dither(rgb, size, size, PREVIEW_PALETTE);
  maskCircle(idx, size, PREVIEW_PALETTE.indexOf(0x000000));
  return { idx, w: size, h: size };
}

/** Sets every pixel outside the circle inscribed in the size × size square to `fill`. */
function maskCircle(idx: Uint8Array, size: number, fill: number): void {
  const r = size / 2;
  for (let y = 0; y < size; y++) {
    const dy = y + 0.5 - r;
    const half = Math.sqrt(Math.max(0, r * r - dy * dy));
    const left = Math.max(0, Math.floor(r - half));
    const right = Math.min(size, Math.ceil(r + half));
    idx.fill(fill, y * size, y * size + left);
    idx.fill(fill, y * size + right, (y + 1) * size);
  }
}

/**
 * Area-average resampling (box filter) of the square `side` × `side` at
 * (cx, cy) of packed RGB (sw × sh) to size × size floats.
 */
export function resize(src: Uint8Array, sw: number, sh: number, cx: number, cy: number, side: number, size: number): Float32Array {
  const out = new Float32Array(size * size * 3);
  const f = side / size;
  const w = size;
  const h = size;
  for (let y = 0; y < h; y++) {
    const y0 = cy + y * f;
    const y1 = y0 + f;
    for (let x = 0; x < w; x++) {
      const x0 = cx + x * f;
      const x1 = x0 + f;
      let r = 0;
      let g = 0;
      let b = 0;
      let total = 0;
      for (let sy = Math.max(0, Math.floor(y0)); sy < Math.min(sh, Math.ceil(y1)); sy++) {
        const wy = Math.min(y1, sy + 1) - Math.max(y0, sy);
        for (let sx = Math.max(0, Math.floor(x0)); sx < Math.min(sw, Math.ceil(x1)); sx++) {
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

// ------------------------------------------------------------ encoding

const PAD = PixelCode.First;
const char = (v: number) => String.fromCharCode(PAD + v + (PAD + v >= PixelCode.Skip ? 1 : 0));
const value = (code: number) => code - PAD - (code > PixelCode.Skip ? 1 : 0);

/** Palette indices (< 8) → PixelCode text: pixel pairs, repeats run-length coded. */
export function encodePixels(idx: Uint8Array): string {
  const out: string[] = [];
  let prev = -1;
  let run = 0;
  const flush = () => {
    if (run > 0) out.push(char(PixelCode.Pairs + run - 1));
    run = 0;
  };
  for (let i = 0; i < idx.length; i += 2) {
    const v = idx[i]! * 8 + (idx[i + 1] ?? 0);
    if (v === prev) {
      if (++run === PixelCode.MaxRun) flush();
    } else {
      flush();
      out.push(char(v));
      prev = v;
    }
  }
  flush();
  return out.join('');
}

/** Inverse of encodePixels (tests; the watch has its own). */
export function decodePixels(text: string, count: number): Uint8Array {
  const out = new Uint8Array(count + 1);
  let n = 0;
  let prev = 0;
  for (let i = 0; i < text.length; i++) {
    const v = value(text.charCodeAt(i));
    const reps = v < PixelCode.Pairs ? 1 : v - PixelCode.Pairs + 1;
    if (v < PixelCode.Pairs) prev = v;
    for (let k = 0; k < reps; k++) {
      out[n++] = prev >> 3;
      out[n++] = prev & 7;
    }
  }
  return out.subarray(0, count);
}
