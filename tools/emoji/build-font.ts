/**
 * Builds the watch's emoji fonts and the proxy's emoji map.
 *
 *   pnpm emoji            (= node tools/emoji/build-font.ts)
 *
 * Every fully-qualified emoji without skin-tone variants (Unicode
 * emoji-test.txt order) is rendered from the monochrome Noto Emoji font into
 * 1-bit 14 px glyphs at Private Use Area code points U+E000 + index, split
 * into BMFont "pages" of EMOJI_PAGE glyphs. The watch loads a page only when a
 * visible message needs one of its glyphs (~2 KB heap per page).
 *
 * Outputs (committed, so builds need no network):
 *   apps/watch/resources/emoji/emoji_NN.{fnt,png}, emoji.xml, OFL.txt
 *   apps/watch/source/gen/EmojiFonts.mc
 *   packages/protocol/src/emoji-map.json   normalized sequence → index
 *
 * Inputs are downloaded once into tools/emoji/.cache.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { EMOJI_FIRST, EMOJI_PAGE, emojiKey } from '../../packages/protocol/src/emoji.ts';

const SIZE = 14;
const THRESHOLD = 110;
const ATLAS_W = 256;

const root = resolve(import.meta.dirname, '../..');
const cache = join(import.meta.dirname, '.cache');
const fontsOut = join(root, 'apps/watch/resources/emoji');
const mcOut = join(root, 'apps/watch/source/gen/EmojiFonts.mc');
const mapOut = join(root, 'packages/protocol/src/emoji-map.json');

const SOURCES = {
  'emoji-test.txt': 'https://unicode.org/Public/emoji/latest/emoji-test.txt',
  'NotoEmoji.ttf': 'https://github.com/google/fonts/raw/main/ofl/notoemoji/NotoEmoji%5Bwght%5D.ttf',
  'OFL.txt': 'https://github.com/google/fonts/raw/main/ofl/notoemoji/OFL.txt',
} as const;

async function input(name: keyof typeof SOURCES): Promise<string> {
  const path = join(cache, name);
  if (!existsSync(path)) {
    mkdirSync(cache, { recursive: true });
    const res = await fetch(SOURCES[name]);
    if (!res.ok) throw new Error(`download ${name}: HTTP ${res.status}`);
    writeFileSync(path, Buffer.from(await res.arrayBuffer()));
    console.log(`downloaded ${name}`);
  }
  return path;
}

// ------------------------------------------------------------ emoji list

const emojiTest = readFileSync(await input('emoji-test.txt'), 'utf8');
const candidates: string[] = [];
const seen = new Set<string>();
for (const line of emojiTest.split('\n')) {
  const m = /^([0-9A-F ]+?)\s*;\s*fully-qualified\s*#/.exec(line);
  if (!m) continue;
  const seq = String.fromCodePoint(...m[1]!.split(' ').map((h) => parseInt(h, 16)));
  const key = emojiKey(seq);
  if (seen.has(key)) continue; // skin-tone variants of an emoji already listed
  seen.add(key);
  candidates.push(seq);
}

// ------------------------------------------------------------- rendering

GlobalFonts.registerFromPath(await input('NotoEmoji.ttf'), 'NotoEmojiMono');
const cell = createCanvas(SIZE * 2, SIZE * 2);
const cctx = cell.getContext('2d');

function render(seq: string): boolean[] | null {
  cctx.clearRect(0, 0, SIZE * 2, SIZE * 2);
  cctx.fillStyle = '#fff';
  cctx.font = `${Math.round(SIZE * 0.86)}px NotoEmojiMono`;
  cctx.textAlign = 'center';
  cctx.textBaseline = 'middle';
  cctx.fillText(seq, SIZE, SIZE);
  // A sequence the font cannot ligate renders as several glyphs: skip it.
  if (cctx.measureText(seq).width > SIZE * 1.3) return null;
  const { data } = cctx.getImageData(SIZE / 2, SIZE / 2, SIZE, SIZE);
  const bits: boolean[] = [];
  let any = false;
  for (let i = 0; i < SIZE * SIZE; i++) {
    const on = data[i * 4 + 3]! >= THRESHOLD;
    bits.push(on);
    any ||= on;
  }
  return any ? bits : null;
}

const glyphs: { seq: string; bits: boolean[] }[] = [];
for (const seq of candidates) {
  const bits = render(seq);
  if (bits) glyphs.push({ seq, bits });
}

// ---------------------------------------------------------------- pages

mkdirSync(fontsOut, { recursive: true });
const pages = Math.ceil(glyphs.length / EMOJI_PAGE);
const perRow = Math.floor(ATLAS_W / (SIZE + 1));
const pad = (n: number) => String(n).padStart(2, '0');

for (let p = 0; p < pages; p++) {
  const slice = glyphs.slice(p * EMOJI_PAGE, (p + 1) * EMOJI_PAGE);
  const atlasH = Math.ceil(slice.length / perRow) * (SIZE + 1);
  const atlas = createCanvas(ATLAS_W, atlasH);
  const actx = atlas.getContext('2d');
  const img = actx.createImageData(ATLAS_W, atlasH);
  const chars: string[] = [];
  slice.forEach((g, i) => {
    const gx = (i % perRow) * (SIZE + 1);
    const gy = Math.floor(i / perRow) * (SIZE + 1);
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        if (!g.bits[y * SIZE + x]) continue;
        const o = ((gy + y) * ATLAS_W + gx + x) * 4;
        img.data[o] = img.data[o + 1] = img.data[o + 2] = img.data[o + 3] = 255;
      }
    const cp = EMOJI_FIRST + p * EMOJI_PAGE + i;
    chars.push(`char id=${cp} x=${gx} y=${gy} width=${SIZE} height=${SIZE} xoffset=0 yoffset=0 xadvance=${SIZE + 1} page=0 chnl=15`);
  });
  actx.putImageData(img, 0, 0);
  const name = `emoji_${pad(p)}`;
  writeFileSync(join(fontsOut, `${name}.png`), atlas.toBuffer('image/png'));
  writeFileSync(
    join(fontsOut, `${name}.fnt`),
    [
      `info face="TgEmoji" size=${SIZE} bold=0 italic=0 charset="" unicode=1 stretchH=100 smooth=0 aa=1 padding=0,0,0,0 spacing=1,1`,
      `common lineHeight=${SIZE} base=${SIZE - 2} scaleW=${ATLAS_W} scaleH=${atlasH} pages=1 packed=0`,
      `page id=0 file="${name}.png"`,
      `chars count=${slice.length}`,
      ...chars,
      '',
    ].join('\n'),
  );
}

writeFileSync(
  join(fontsOut, 'emoji.xml'),
  `<!-- GENERATED by tools/emoji/build-font.ts: monochrome emoji, ${EMOJI_PAGE} per font. -->\n<fonts>\n` +
    Array.from({ length: pages }, (_, p) => `    <font id="emoji_${pad(p)}" filename="emoji_${pad(p)}.fnt"/>`).join('\n') +
    '\n</fonts>\n',
);
writeFileSync(join(fontsOut, 'OFL.txt'), readFileSync(await input('OFL.txt')));

// --------------------------------------------------------- watch + proxy

writeFileSync(
  mcOut,
  `// GENERATED by tools/emoji/build-font.ts — do not edit.
import Toybox.Lang;
import Toybox.WatchUi;

module EmojiFonts {
    const FIRST = 0x${EMOJI_FIRST.toString(16).toUpperCase()};
    const COUNT = ${glyphs.length};
    const PAGE = ${EMOJI_PAGE};
    const SIZE = ${SIZE};
    const ADVANCE = ${SIZE + 1};

    function resource(page as Number) as ResourceId? {
        switch (page) {
${Array.from({ length: pages }, (_, p) => `            case ${p}: return Rez.Fonts.emoji_${pad(p)};`).join('\n')}
        }
        return null;
    }
}
`,
);

writeFileSync(mapOut, JSON.stringify(Object.fromEntries(glyphs.map((g, i) => [emojiKey(g.seq), i]))));

console.log(`${glyphs.length} emoji (${candidates.length - glyphs.length} not in font) → ${pages} fonts of ${EMOJI_PAGE}, ${SIZE}px`);
