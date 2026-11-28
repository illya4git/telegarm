import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EMOJI_FIRST } from '@telegarm/protocol/emoji';
import {
  clean,
  EMOJI_PLACEHOLDER as E,
  emojiChar,
  markTag,
  mediaTag,
  messageText,
  oneLine,
  reactionsText,
  replyExcerpt,
  takeWithinBudget,
  truncate,
} from './text.ts';

test('every emoji grapheme becomes one placeholder', () => {
  assert.equal(clean('hi 👋'), `hi ${E}`);
  assert.equal(clean('👨‍👩‍👧 family'), `${E} family`); // ZWJ sequence
  assert.equal(clean('👍🏽'), E); // skin tone
  assert.equal(clean('🇺🇦'), E); // flag
  assert.equal(clean('1️⃣'), E); // keycap
  assert.equal(clean('Привіт, ґанок ї є'), 'Привіт, ґанок ї є');
});

test('clean strips invisible chars and squeezes blank lines', () => {
  assert.equal(clean('a​b  \t c\n\n\n\nd '), 'ab c\n\nd');
  assert.equal(oneLine('line1\nline2'), 'line1 / line2');
});

test('truncate never splits a grapheme and adds an ellipsis', () => {
  assert.equal(truncate('short', 10), 'short');
  const t = truncate('abcdefghij'.repeat(5), 20);
  assert.ok(t.length <= 20 && t.endsWith('...'));
});

test('media tags', () => {
  assert.equal(mediaTag({ type: 'voice', duration: 75 }), '[voice 1:15]');
  assert.equal(mediaTag({ type: 'video', duration: 5, isRound: true }), '[video msg 0:05]');
  assert.equal(mediaTag({ type: 'video', duration: 5, isAnimation: true }), '[GIF]');
  assert.equal(mediaTag({ type: 'sticker', emoji: '😀' }), `[sticker ${E}]`);
  assert.equal(mediaTag({ type: 'webpage' }), null);
  assert.equal(mediaTag({ type: 'paid_media' }), '[paid media]');
});

test('message text combines tag, caption, forward marker, service actions', () => {
  assert.equal(messageText({ text: 'look', media: { type: 'photo' }, action: null, forwarded: true }), '[fwd] [photo] look');
  assert.equal(messageText({ text: '', media: null, action: { type: 'user_joined_link' }, forwarded: false }), '[user joined link]');
});

test('budget keeps at least one item and stops before overflowing', () => {
  const rows = Array.from({ length: 50 }, (_, i) => [i, 'x'.repeat(100)]);
  const taken = takeWithinBudget(rows, 1000);
  assert.ok(taken.length > 1 && taken.length < 50);
  assert.ok(JSON.stringify(taken).length <= 1000);
  assert.equal(takeWithinBudget([['y'.repeat(5000)]], 1000).length, 1);
});

test('rich mode maps emoji to font code points, folding skin tones and VS16', () => {
  const wave = clean('👋', true);
  assert.equal(wave.length, 1);
  assert.ok(wave.charCodeAt(0) >= EMOJI_FIRST && wave.charCodeAt(0) < 0xf8ff);
  assert.equal(clean('👋🏽', true), wave); // skin tone folded
  assert.equal(clean('❤', true), clean('❤️', true)); // unqualified = fully-qualified
  assert.notEqual(clean('👨‍👩‍👧', true), clean('👨', true)); // ZWJ sequence is its own glyph
  assert.equal(clean('hi 👋 ok', true), `hi ${wave} ok`);
  assert.equal(clean('hi 👋 ok'), `hi ${E} ok`); // plain mode unchanged
});

test('private-use characters in incoming text are dropped', () => {
  assert.equal(clean('a\uE000b', true), 'ab');
});

test('sticker tags carry the rich emoji only in rich mode', () => {
  assert.equal(mediaTag({ type: 'sticker', emoji: '😀' }, true), `[sticker ${clean('😀', true)}]`);
  assert.equal(messageText({ text: '😀', media: null, action: null, forwarded: false }, true).length, 1);
});

test('rich mode wraps proxy notes in invisible markers; plain mode does not', () => {
  const O = '\uF8F0';
  const C = '\uF8F1';
  assert.equal(
    messageText({ text: 'look', media: { type: 'photo' }, action: null, forwarded: true }, true),
    `${O}[fwd]${C} ${O}[photo]${C} look`,
  );
  assert.equal(messageText({ text: '', media: null, action: { type: 'user_joined_link' }, forwarded: false }, true), `${O}[user joined link]${C}`);
  assert.equal(messageText({ text: 'look', media: { type: 'photo' }, action: null, forwarded: false }), '[photo] look');
  assert.equal(clean(`a${O}b${C}c`, true), 'abc'); // markers in incoming text are stripped
});

test('reactions: count when > 1, own reactions marked, custom emoji as placeholder, overflow', () => {
  const up = emojiChar('👍');
  const heart = emojiChar('❤️');
  assert.equal(reactionsText([]), '');
  assert.equal(
    reactionsText([
      { emoji: '👍', count: 3, chosen: false },
      { emoji: '❤', count: 1, chosen: true },
      { emoji: null, count: 1234, chosen: false },
    ]),
    `${up}3 ${markTag(heart)} ${E}1.2k`,
  );
  const many = Array.from({ length: 8 }, () => ({ emoji: '👍', count: 1, chosen: false }));
  assert.equal(reactionsText(many, 6), `${Array(6).fill(up).join(' ')} +2`);
});

test('reply excerpt is one short line and never leaves a note open', () => {
  assert.equal(replyExcerpt('line one\n\nline two'), 'line one line two');
  const long = replyExcerpt(`hi ${markTag(`[file: ${'x'.repeat(80)}]`)}`);
  const [open = '', close = ''] = markTag('');
  assert.ok(long.length <= 48 + 1 && long.endsWith(`${close}...`)); // + the closing marker
  assert.equal(long.split(open).length, long.split(close).length);
});
