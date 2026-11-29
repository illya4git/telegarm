/**
 * Dev only: answers /p and /pp like the proxy, for one local JPEG rendered by
 * the real preview pipeline, so the emoji lab can show an image preview in the
 * simulator without Telegram (see CLAUDE.md).
 *
 *   node apps/proxy/scripts/lab-preview.ts <photo.jpg>     → http://127.0.0.1:8099
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { PAGE_BYTES, Route } from '@telegarm/protocol';
import { encodePixels, renderPreview } from '../src/preview.ts';

const file = process.argv[2];
if (!file) throw new Error('usage: lab-preview.ts <photo.jpg>');
const data = encodePixels(renderPreview(readFileSync(file), 208).idx);
const PAGE = PAGE_BYTES - 100;
const page = (o: number) => {
  const d = data.slice(o, o + PAGE);
  return o + d.length < data.length ? { d, nx: o + d.length } : { d };
};

createServer((req, res) => {
  let body = '';
  req.on('data', (c: Buffer) => (body += c));
  req.on('end', () => {
    const o = body ? ((JSON.parse(body) as { o?: number }).o ?? 0) : 0;
    const out = req.url === Route.PreviewPage ? page(o) : { k: 'lab-key-1', w: 208, h: 208, ...page(0) };
    console.log(`${req.url} o=${o} -> ${out.d.length} chars`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(out));
  });
}).listen(8099, '127.0.0.1', () => console.log(`serving ${data.length} chars of pixel text on http://127.0.0.1:8099`));
