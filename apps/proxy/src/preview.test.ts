import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PixelCode, PREVIEW_PALETTE } from '@telegarm/protocol';
import jpeg from 'jpeg-js';
import { decodePixels, dither, encodePixels, pickThumbnail, renderPreview } from './preview.ts';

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

test('pixel text: round trip, run-length coded repeats, JSON-safe characters only', () => {
  const idx = new Uint8Array(1001); // odd: the last pair is padded
  for (let i = 0; i < idx.length; i++) idx[i] = i < 600 ? BLACK : (i * 7) % 8;
  const text = encodePixels(idx);
  assert.deepEqual(decodePixels(text, idx.length), idx);
  assert.ok(text.length < 300 + 200 + 20); // 300 black pairs collapse to a few run codes
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    assert.ok(c >= PixelCode.First && c <= 0x7e && c !== PixelCode.Skip && ch !== '"');
  }
});

test('thumbnail choice: smallest covering the size, else the largest; strips and video sizes skipped', () => {
  const t = (type: string, width: number, height = width, isVideo = false) => ({ type, width, height, isVideo });
  const thumbs = [t('i', NaN), t('s', 90), t('m', 320), t('x', 800), t('v', 600, 600, true)];
  assert.equal(pickThumbnail(thumbs, 208)?.type, 'm');
  assert.equal(pickThumbnail(thumbs, 500)?.type, 'x');
  assert.equal(pickThumbnail(thumbs, 2000)?.type, 'x');
  assert.equal(pickThumbnail([t('i', NaN)], 208), null);
});
