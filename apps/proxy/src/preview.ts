/**
 * Image previews for the watch: an image of a message's media (a photo, a
 * video/GIF/file thumbnail, a sticker) is scaled to the (round) screen,
 * dithered to the device palette (the watch cannot show anything else) and
 * encoded as rows of glyph runs (ImageCode) that travel through the normal
 * JSON channel, so no third party (e.g. Garmin Connect's image service) ever
 * sees it.
 */
import { createRequire } from 'node:module';
import type { FileLocation, Message, Thumbnail } from '@mtcute/node';
import { ImageCode, PREVIEW_PALETTE } from '@telegarm/protocol';
import jpeg from 'jpeg-js';

// libwebp compiled to WebAssembly (no native build); CommonJS, loaded once.
const webp = createRequire(import.meta.url)('@cwasm/webp') as {
  decode(data: Uint8Array): { width: number; height: number; data: Uint8ClampedArray };
};

/**
 * How an image is placed on the square screen: `cover` fills it and crops
 * (photos, videos), `contain` shows it whole and centred on black (stickers).
 */
export type Fit = 'cover' | 'contain';

/** Where a message's preview comes from. */
export interface PreviewSource {
  /** Thumbnails to choose from (JPEG, or WebP for stickers). */
  readonly thumbs: ReadonlyArray<Thumbnail>;
  /** Download this instead of a thumbnail (static stickers: the 512 px WebP itself). */
  readonly file?: FileLocation;
  readonly fit: Fit;
}

/**
 * The previewable image of a message's media, or null. Animated (TGS) and
 * video (WebM) stickers only have one if Telegram gives them a thumbnail.
 */
export function previewSource(media: Message['media']): PreviewSource | null {
  if (!media) return null;
  switch (media.type) {
    case 'photo':
      return { thumbs: media.thumbnails, fit: 'cover' };
    case 'video': // also GIFs and round video messages
    case 'document':
      return usable(media.thumbnails).length > 0 ? { thumbs: media.thumbnails, fit: 'cover' } : null;
    case 'sticker':
      if (media.sourceType === 'static') return { thumbs: [], file: media, fit: 'contain' };
      return usable(media.thumbnails).length > 0 ? { thumbs: media.thumbnails, fit: 'contain' } : null;
    case 'webpage': {
      const p = media.preview;
      if (p.photo) return { thumbs: p.photo.thumbnails, fit: 'cover' };
      return p.document && usable(p.document.thumbnails).length > 0
        ? { thumbs: p.document.thumbnails, fit: 'cover' }
        : null;
    }
    default:
      return null;
  }
}

/** Real image sizes only: no inline strips, outlines, video or markup "thumbnails". */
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

/** A sticker (`contain`) spans this share of the screen width: the round edge must not clip it. */
const CONTAIN = 0.8;

/**
 * JPEG or WebP → `size` × `size` palette indices, placed by `fit`;
 * everything outside the inscribed circle (the round screen) black.
 */
export function renderPreview(data: Uint8Array, size: number, fit: Fit = 'cover'): RenderedPreview {
  const img = decodeImage(data);
  // The source square that maps onto the screen: inside the image (cover), or
  // larger than it so the image sits in the middle on black (contain).
  const side =
    fit === 'cover' ? Math.min(img.width, img.height) : Math.max(img.width, img.height) * size / Math.round(size * CONTAIN);
  const rgb = resize(img.rgb, img.width, img.height, (img.width - side) / 2, (img.height - side) / 2, side, size);
  enhance(rgb);
  const idx = dither(rgb, size, size, PREVIEW_PALETTE);
  maskCircle(idx, size, PREVIEW_PALETTE.indexOf(0x000000));
  return { idx, w: size, h: size };
}

/** Packed RGB of a JPEG or a WebP (transparency composited onto black). */
export function decodeImage(data: Uint8Array): { width: number; height: number; rgb: Uint8Array } {
  if (data[0] === 0xff && data[1] === 0xd8) {
    const img = jpeg.decode(data, { useTArray: true, formatAsRGBA: false, maxResolutionInMP: 12, maxMemoryUsageInMB: 64 });
    return { width: img.width, height: img.height, rgb: img.data };
  }
  const tag = (o: number) => String.fromCharCode(...data.subarray(o, o + 4));
  if (tag(0) === 'RIFF' && tag(8) === 'WEBP') {
    const img = webp.decode(data);
    const n = img.width * img.height;
    const rgb = new Uint8Array(n * 3);
    for (let i = 0; i < n; i++) {
      const a = img.data[i * 4 + 3]!;
      rgb[i * 3] = (img.data[i * 4]! * a) / 255;
      rgb[i * 3 + 1] = (img.data[i * 4 + 1]! * a) / 255;
      rgb[i * 3 + 2] = (img.data[i * 4 + 2]! * a) / 255;
    }
    return { width: img.width, height: img.height, rgb };
  }
  throw new Error('Unsupported image format');
}

/** Columns [left, right) of row y inside the circle inscribed in the size × size square. */
export function circleSpan(y: number, size: number): [left: number, right: number] {
  const r = size / 2;
  const dy = y + 0.5 - r;
  const half = Math.sqrt(Math.max(0, r * r - dy * dy));
  return [Math.max(0, Math.floor(r - half)), Math.min(size, Math.ceil(r + half))];
}

/** Sets every pixel outside the circle inscribed in the size × size square to `fill`. */
function maskCircle(idx: Uint8Array, size: number, fill: number): void {
  for (let y = 0; y < size; y++) {
    const [left, right] = circleSpan(y, size);
    idx.fill(fill, y * size, y * size + left);
    idx.fill(fill, y * size + right, (y + 1) * size);
  }
}

/**
 * Area-average resampling (box filter) of the square `side` × `side` at
 * (cx, cy) of packed RGB (sw × sh) to size × size floats. Parts of the square
 * outside the image count as black.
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
      for (let sy = Math.max(0, Math.floor(y0)); sy < Math.min(sh, Math.ceil(y1)); sy++) {
        const wy = Math.min(y1, sy + 1) - Math.max(y0, sy);
        for (let sx = Math.max(0, Math.floor(x0)); sx < Math.min(sw, Math.ceil(x1)); sx++) {
          const wgt = wy * (Math.min(x1, sx + 1) - Math.max(x0, sx));
          const i = (sy * sw + sx) * 3;
          r += src[i]! * wgt;
          g += src[i + 1]! * wgt;
          b += src[i + 2]! * wgt;
        }
      }
      const o = (y * w + x) * 3;
      const area = f * f;
      out[o] = r / area;
      out[o + 1] = g / area;
      out[o + 2] = b / area;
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

const G = ImageCode.GlyphWidth;
const sym = (v: number) => {
  const c = ImageCode.First + v;
  return String.fromCharCode(c >= ImageCode.Skip ? c + 1 : c);
};
const value = (code: number) => code - ImageCode.First - (code > ImageCode.Skip ? 1 : 0);

/**
 * A colour's glyph run is split at stretches of at least GAP_MIN empty glyphs:
 * that saves their characters (~0.23 ms each to draw) but a new run costs 3
 * characters and ~1.6 ms per drawText (FR55 measurements).
 */
const GAP_MIN = 6;

/**
 * One ImageCode row per pixel row of a size × size image: the most common
 * colour (inside the round screen) as background, the others as glyph runs
 * covering only their own span. Pixels outside the circle are left out.
 */
export function encodeRows(idx: Uint8Array, size: number): string[] {
  const rows: string[] = [];
  const count = new Array<number>(8);
  for (let y = 0; y < size; y++) {
    const [left, right] = circleSpan(y, size);
    const row = idx.subarray(y * size, (y + 1) * size);
    count.fill(0);
    for (let x = left; x < right; x++) count[row[x]!]!++;
    let bg = 0;
    for (let c = 1; c < 8; c++) if (count[c]! > count[bg]!) bg = c;
    const runs: string[] = [];
    for (let c = 0; c < 8; c++) {
      if (c === bg || count[c] === 0) continue;
      let first = right;
      let last = left;
      for (let x = left; x < right; x++) {
        if (row[x] === c) {
          if (x < first) first = x;
          last = x;
        }
      }
      const col0 = Math.floor(first / G);
      const col1 = Math.floor(last / G);
      const masks: number[] = [];
      for (let col = col0; col <= col1; col++) {
        let mask = 0;
        for (let b = 0; b < G; b++) {
          const x = col * G + b;
          if (x >= left && x < right && row[x] === c) mask |= 1 << (G - 1 - b);
        }
        masks.push(mask);
      }
      runs.push(...colourRuns(c, col0, masks));
    }
    rows.push(sym(bg) + sym(runs.length) + runs.join(''));
  }
  return rows;
}

/** The glyph runs for one colour's masks from column col0, split at long empty stretches. */
function colourRuns(c: number, col0: number, masks: number[]): string[] {
  const runs: string[] = [];
  let start = -1; // pending glyph run
  const flush = (end: number) => {
    if (start >= 0) runs.push(sym(c) + sym(col0 + start) + sym(end - start) + masks.slice(start, end).map(sym).join(''));
    start = -1;
  };
  let i = 0;
  while (i < masks.length) {
    const m = masks[i]!;
    let j = i;
    while (j < masks.length && masks[j] === m) j++;
    if (m === 0 && j - i >= GAP_MIN) {
      flush(i);
    } else if (start < 0) {
      start = i;
    }
    i = j;
  }
  flush(masks.length);
  return runs;
}

/** Packs rows into pages of at most `max` characters (whole rows only). */
export function pageRows(rows: readonly string[], max: number): string[] {
  const pages: string[] = [];
  let page = '';
  for (const r of rows) {
    if (page.length > 0 && page.length + r.length > max) {
      pages.push(page);
      page = '';
    }
    page += r;
  }
  if (page.length > 0) pages.push(page);
  return pages;
}

/**
 * Inverse of encodeRows, as the watch draws it (tests): `fill` stands for
 * pixels outside the circle, which the encoding does not carry.
 */
export function decodeRows(text: string, size: number, fill: number): Uint8Array {
  const out = new Uint8Array(size * size);
  let i = 0;
  const next = () => value(text.charCodeAt(i++));
  for (let y = 0; y < size; y++) {
    const row = out.subarray(y * size, (y + 1) * size);
    row.fill(next());
    const k = next();
    for (let r = 0; r < k; r++) {
      const c = next();
      const col0 = next();
      const n = next();
      for (let g = 0; g < n; g++) {
        const mask = next();
        for (let b = 0; b < G; b++) {
          const x = (col0 + g) * G + b;
          if (mask & (1 << (G - 1 - b)) && x < size) row[x] = c;
        }
      }
    }
    const [left, right] = circleSpan(y, size);
    row.fill(fill, 0, left);
    row.fill(fill, right);
  }
  return out;
}
