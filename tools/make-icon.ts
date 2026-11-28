/**
 * Renders the 35×35 launcher icon (blue disc + white paper plane) as a PNG
 * without any image dependencies. Re-run only if the design changes:
 *
 *   node tools/make-icon.ts
 */
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const S = 35;
const px = Buffer.alloc(S * (S * 4 + 1));

type P = [number, number];
const sign = (p: P, a: P, b: P) => (p[0] - b[0]) * (a[1] - b[1]) - (a[0] - b[0]) * (p[1] - b[1]);
function inTri(p: P, a: P, b: P, c: P): boolean {
  const d1 = sign(p, a, b), d2 = sign(p, b, c), d3 = sign(p, c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

// Paper plane: main wing and the folded lower wing.
const wing: [P, P, P] = [[7, 17], [28, 8], [17, 21]];
const fold: [P, P, P] = [[17, 21], [28, 8], [21, 27]];

for (let y = 0; y < S; y++) {
  px[y * (S * 4 + 1)] = 0; // filter: none
  for (let x = 0; x < S; x++) {
    const o = y * (S * 4 + 1) + 1 + x * 4;
    const p: P = [x + 0.5, y + 0.5];
    const inDisc = (p[0] - S / 2) ** 2 + (p[1] - S / 2) ** 2 <= (S / 2) ** 2;
    let rgba = [0, 0, 0, 0];
    if (inDisc) rgba = [0, 0, 255, 255];
    if (inTri(p, ...wing)) rgba = [255, 255, 255, 255];
    else if (inTri(p, ...fold)) rgba = [0, 255, 255, 255];
    px.set(rgba, o);
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (b: Buffer) => {
  let c = 0xffffffff;
  for (const v of b) c = crcTable[(c ^ v) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const t = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(t));
  return Buffer.concat([len, t, c]);
};

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0);
ihdr.writeUInt32BE(S, 4);
ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA

const out = new URL('../apps/watch/resources/drawables/launcher_icon.png', import.meta.url);
writeFileSync(
  out,
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(px)),
    chunk('IEND', Buffer.alloc(0)),
  ]),
);
console.log(`wrote ${out.pathname}`);
