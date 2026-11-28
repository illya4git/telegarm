import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clean, EMOJI_PLACEHOLDER as E, mediaTag, messageText, oneLine, takeWithinBudget, truncate } from './text.ts';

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
