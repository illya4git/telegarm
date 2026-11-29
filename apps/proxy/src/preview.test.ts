import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inflateSync } from 'node:zlib';
import { PREVIEW_PALETTE } from '@telegarm/protocol';
import jpeg from 'jpeg-js';
import { dither, pickThumbnail, PreviewStore, renderPreview } from './preview.ts';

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

/** Width, height and palette indices of a palette PNG made by encodePng. */
function readPng(png: Buffer): { w: number; h: number; idx: Uint8Array } {
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let off = 8;
  let w = 0;
  let h = 0;
  const idat: Buffer[] = [];
  while (off < png.length) {
    const len = png.readUInt32BE(off);
    const type = png.toString('ascii', off + 4, off + 8);
    const data = png.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      assert.equal(data[9], 3); // indexed colour
    }
    if (type === 'PLTE') assert.equal(data.length, PREVIEW_PALETTE.length * 3);
    if (type === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const idx = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) idx.set(raw.subarray(y * (w + 1) + 1, (y + 1) * (w + 1)), y * w);
  return { w, h, idx };
}

test('preview fits the box, keeps the aspect ratio and uses only palette colours', () => {
  const img = makeJpeg(320, 160, (x, y) => [x % 256, y, 128]);
  const { png, w, h } = renderPreview(img, 208);
  assert.equal(w, 208);
  assert.equal(h, 104);
  const read = readPng(png);
  assert.equal(read.w, 208);
  assert.equal(read.h, 104);
  assert.ok(read.idx.every((i) => i < PREVIEW_PALETTE.length));
});

test('flat palette colours come out unchanged; a mid grey dithers to black and white', () => {
  const red = PREVIEW_PALETTE.indexOf(0xff0000);
  const flat = dither(Float32Array.from({ length: 16 * 3 }, (_, i) => [255, 0, 0][i % 3]!), 4, 4, PREVIEW_PALETTE);
  assert.ok(flat.every((i) => i === red));

  const grey = dither(new Float32Array(32 * 32 * 3).fill(128), 32, 32, PREVIEW_PALETTE);
  const black = grey.filter((i) => i === PREVIEW_PALETTE.indexOf(0x000000)).length;
  const white = grey.filter((i) => i === PREVIEW_PALETTE.indexOf(0xffffff)).length;
  assert.equal(black + white, 32 * 32);
  assert.ok(Math.abs(black - white) < 32 * 32 * 0.1); // about half each
});

test('thumbnail choice: smallest covering the size, else the largest; strips and video sizes skipped', () => {
  const t = (type: string, width: number, height = width, isVideo = false) => ({ type, width, height, isVideo });
  const thumbs = [t('i', NaN), t('s', 90), t('m', 320), t('x', 800), t('v', 600, 600, true)];
  assert.equal(pickThumbnail(thumbs, 208)?.type, 'm');
  assert.equal(pickThumbnail(thumbs, 500)?.type, 'x');
  assert.equal(pickThumbnail(thumbs, 2000)?.type, 'x');
  assert.equal(pickThumbnail([t('i', NaN)], 208), null);
});

test('preview store: tokens expire and the oldest is dropped beyond the limit', async () => {
  const store = new PreviewStore(50, 2);
  const a = store.put(Buffer.from('a'));
  const b = store.put(Buffer.from('b'));
  const c = store.put(Buffer.from('c'));
  assert.equal(store.get(a), undefined);
  assert.equal(store.get(b)?.toString(), 'b');
  assert.notEqual(b, c);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(store.get(c), undefined);
});
