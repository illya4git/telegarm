/**
 * Dev only: answers /p and /pp like the proxy, for one local JPEG rendered by
 * the real preview pipeline, so the emoji lab can show an image preview in the
 * simulator without Telegram (see CLAUDE.md).
 *
 *   node apps/proxy/scripts/lab-preview.ts <image.jpg|.webp> [contain]   → http://127.0.0.1:8099
 *
 * `contain` shows the image whole on black, as for stickers.
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { PREVIEW_PAGE_BYTES, Route } from '@telegarm/protocol';
import { encodeRows, pageRows, renderPreview } from '../src/preview.ts';

const file = process.argv[2];
if (!file) throw new Error('usage: lab-preview.ts <image.jpg|.webp> [contain]');
const fit = process.argv[3] === 'contain' ? 'contain' : 'cover';
const pages = pageRows(encodeRows(renderPreview(readFileSync(file), 208, fit).idx, 208), PREVIEW_PAGE_BYTES - 100);
const page = (o: number) => (o + 1 < pages.length ? { d: pages[o]!, nx: o + 1 } : { d: pages[o]! });

createServer((req, res) => {
  let body = '';
  req.on('data', (c: Buffer) => (body += c));
  req.on('end', () => {
    const o = body ? ((JSON.parse(body) as { o?: number }).o ?? 0) : 0;
    const out = req.url === Route.PreviewPage ? page(o) : { k: 'lab-key-1', w: 208, h: 208, ...page(0) };
    console.log(`${req.url} page ${o} -> ${out.d.length} chars`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(out));
  });
}).listen(8099, '127.0.0.1', () =>
  console.log(`serving ${pages.length} pages (${pages.join('').length} chars) on http://127.0.0.1:8099`),
);
