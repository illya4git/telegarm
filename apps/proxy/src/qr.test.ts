import assert from 'node:assert/strict';
import { test } from 'node:test';
import QRCode from 'qrcode';
import { decodeRows, qrMatrix } from './qr.ts';

const url = 'tg://login?token=AQKxV2pnzZb8u3kPq9YQ4tH7c0b1r2Z3mXxYyZz0123456789_-AbCd';

test('matrix is small enough for the watch', () => {
  const m = qrMatrix(url);
  const bytes = JSON.stringify(m).length;
  assert.ok(m.n <= 37, `expected <= 37 modules, got ${m.n}`);
  assert.equal(m.r.length, m.n);
  assert.ok(bytes < 600, `QR payload is ${bytes} bytes`);
});

test('hex rows decode back to the exact module matrix', () => {
  const m = qrMatrix(url);
  const { size, data } = QRCode.create(url, { errorCorrectionLevel: 'L' }).modules;
  const bits = decodeRows(m);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) assert.equal(bits[y]![x], data[y * size + x] === 1, `module ${x},${y}`);
});
