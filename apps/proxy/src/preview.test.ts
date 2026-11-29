import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ImageCode, PREVIEW_PALETTE } from '@telegarm/protocol';
import jpeg from 'jpeg-js';
import {
  circleSpan,
  decodeImage,
  decodeRows,
  dither,
  encodeRows,
  pageRows,
  pickThumbnail,
  previewSource,
  renderPreview,
} from './preview.ts';

/** A w × h JPEG filled by `px(x, y)` → [r, g, b]. */
function makeJpeg(w: number, h: number, px: (x: number, y: number) => [number, number, number]): Uint8Array {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = px(x, y);
      data.set([r, g, b, 255], (y * w + x) * 4);
    }
  }
  return jpeg.encode({ data, width: w, height: h }, 95).data;
}

const BLACK = PREVIEW_PALETTE.indexOf(0x000000);
const RED = PREVIEW_PALETTE.indexOf(0xff0000);
const BLUE = PREVIEW_PALETTE.indexOf(0x0000ff);

test('preview fills the square (centre crop) and is black outside the circle', () => {
  // 300 × 100: red left third, blue middle third, red right third → the crop keeps the middle.
  const img = makeJpeg(300, 100, (x) => (x >= 100 && x < 200 ? [0, 0, 255] : [255, 0, 0]));
  const { idx, w, h } = renderPreview(img, 64);
  assert.equal(w, 64);
  assert.equal(h, 64);
  assert.ok(idx.every((i) => i < PREVIEW_PALETTE.length));
  assert.equal(idx[32 * 64 + 32], BLUE); // centre
  assert.equal(idx[0], BLACK); // corner: outside the round screen
  assert.equal(idx[64 * 64 - 1], BLACK);
  assert.ok(!idx.includes(RED)); // the red sides were cropped away
});

test('flat palette colours come out unchanged; a mid grey dithers to black and white', () => {
  const flat = dither(Float32Array.from({ length: 16 * 3 }, (_, i) => [255, 0, 0][i % 3]!), 4, 4, PREVIEW_PALETTE);
  assert.ok(flat.every((i) => i === RED));

  const grey = dither(new Float32Array(32 * 32 * 3).fill(128), 32, 32, PREVIEW_PALETTE);
  const black = grey.filter((i) => i === BLACK).length;
  const white = grey.filter((i) => i === PREVIEW_PALETTE.indexOf(0xffffff)).length;
  assert.equal(black + white, 32 * 32);
  assert.ok(Math.abs(black - white) < 32 * 32 * 0.1); // about half each
});

test('image rows: round trip inside the circle (runs split at gaps), JSON-safe characters only', () => {
  const size = 64;
  const idx = new Uint8Array(size * size);
  for (let i = 0; i < idx.length; i++) idx[i] = (i * 7 + Math.floor(i / 13)) % 8; // every colour, mixed
  // Two solid stretches per third row: one becomes the background; the gaps
  // they leave split the other colours' runs.
  for (let y = 0; y < size; y += 3) {
    idx.fill(RED, y * size + 2, y * size + 30);
    idx.fill(PREVIEW_PALETTE.indexOf(0x00ff00), y * size + 30, y * size + 60);
  }
  {
    const rows = encodeRows(idx, size);
    assert.equal(rows.length, size);
    const text = rows.join('');
    const back = decodeRows(text, size, BLACK);
    for (let y = 0; y < size; y++) {
      const [left, right] = circleSpan(y, size);
      for (let x = left; x < right; x++) assert.equal(back[y * size + x], idx[y * size + x], `pixel ${x},${y}`);
    }
    for (const ch of text) {
      const c = ch.charCodeAt(0);
      assert.ok(c >= ImageCode.First && c <= 0x7e && c !== ImageCode.Skip && ch !== '"');
    }
  }
});

test('image rows: a flat row is just its background; pages hold whole rows', () => {
  const size = 48;
  const flat = new Uint8Array(size * size).fill(RED);
  const rows = encodeRows(flat, size);
  assert.ok(rows.every((r) => r.length === 2)); // background + "no runs"
  assert.deepEqual(pageRows(['aaaa', 'bbb', 'cc', 'dddddd'], 7), ['aaaabbb', 'cc', 'dddddd']);
  assert.deepEqual(pageRows(['aaaa', 'bbb', 'cc', 'ddddd'], 7), ['aaaabbb', 'ccddddd']); // exactly full
});

/** 40 × 20 WebP: left half opaque red, right half fully transparent. */
const WEBP_HALF_RED = Buffer.from(
  'UklGRgoCAABXRUJQVlA4WAoAAAAwAAAAJwAAEwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAAAABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAAABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAAAAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAAAAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAAAABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDhMGwAAAC8nwAQQDxDzH/MfDIJsmxrcn3YCB4jof9R4BwA=',
  'base64',
);

test('WebP decodes with transparency composited onto black', () => {
  const img = decodeImage(WEBP_HALF_RED);
  assert.equal(img.width, 40);
  assert.equal(img.height, 20);
  assert.deepEqual([...img.rgb.subarray(0, 3)], [255, 0, 0]); // opaque red
  assert.deepEqual([...img.rgb.subarray(39 * 3, 39 * 3 + 3)], [0, 0, 0]); // transparent → black
  assert.throws(() => decodeImage(Buffer.from('not an image')));
});

test('contain (stickers): the whole image, centred on black with a margin', () => {
  const { idx } = renderPreview(WEBP_HALF_RED, 100, 'contain');
  const at = (x: number, y: number) => idx[y * 100 + x];
  // 40 × 20 scaled to 80 px wide: x 10..89, y 30..69; red on its left half.
  assert.equal(at(30, 50), RED); // inside the red half
  assert.equal(at(70, 50), BLACK); // transparent half
  assert.equal(at(50, 20), BLACK); // above the image
  assert.equal(at(5, 50), BLACK); // left margin: the sticker is not cropped
  assert.equal(at(11, 50), RED);
});

test('preview sources: stickers contain (static: the file itself), photos and videos cover', () => {
  const thumb = { type: 'm', width: 128, height: 128, isVideo: false };
  const src = (media: unknown) => previewSource(media as Parameters<typeof previewSource>[0]);
  const staticSticker = { type: 'sticker', sourceType: 'static', thumbnails: [] };
  assert.deepEqual(src(staticSticker), { thumbs: [], file: staticSticker, fit: 'contain' });
  assert.equal(src({ type: 'sticker', sourceType: 'animated', thumbnails: [thumb] })?.fit, 'contain');
  assert.equal(src({ type: 'sticker', sourceType: 'video', thumbnails: [] }), null); // no thumbnail: no preview
  assert.equal(src({ type: 'video', thumbnails: [thumb] })?.fit, 'cover');
  assert.equal(src({ type: 'photo', thumbnails: [thumb] })?.fit, 'cover');
  assert.equal(src({ type: 'voice' }), null);
});

test('thumbnail choice: smallest covering the size, else the largest; strips and video sizes skipped', () => {
  const t = (type: string, width: number, height = width, isVideo = false) => ({ type, width, height, isVideo });
  const thumbs = [t('i', NaN), t('s', 90), t('m', 320), t('x', 800), t('v', 600, 600, true)];
  assert.equal(pickThumbnail(thumbs, 208)?.type, 'm');
  assert.equal(pickThumbnail(thumbs, 500)?.type, 'x');
  assert.equal(pickThumbnail(thumbs, 2000)?.type, 'x');
  assert.equal(pickThumbnail([t('i', NaN)], 208), null);
});
