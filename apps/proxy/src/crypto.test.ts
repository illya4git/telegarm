import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { ClientKey, TokenSealer } from './crypto.ts';

test('sealed token round-trips and is not plaintext', () => {
  const s = new TokenSealer(randomBytes(32));
  const plain = 'session-string-'.repeat(20);
  const sealed = s.seal(plain);
  assert.ok(!sealed.includes('session'));
  assert.match(sealed, /^[A-Za-z0-9_-]+$/);
  assert.equal(s.open(sealed), plain);
});

test('token sealed with another key or tampered is rejected', () => {
  const a = new TokenSealer(randomBytes(32));
  const b = new TokenSealer(randomBytes(32));
  const sealed = a.seal('secret');
  assert.equal(b.open(sealed), null);
  const buf = Buffer.from(sealed, 'base64url');
  buf[buf.length - 20]! ^= 1;
  assert.equal(a.open(buf.toString('base64url')), null);
  assert.equal(a.open('garbage'), null);
});

test('client key matches only itself', () => {
  const k = new ClientKey('a'.repeat(32));
  assert.equal(k.matches('a'.repeat(32)), true);
  assert.equal(k.matches('a'.repeat(31)), false);
  assert.equal(k.matches(''), false);
  assert.equal(k.matches(undefined), false);
});
