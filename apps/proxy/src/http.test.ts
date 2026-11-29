import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, test } from 'node:test';
import { Err, Header, Route, State, type AuthRes, type ChatsRes, type FoldersRes, type HistoryRes, type PreviewPageRes, type PreviewRes } from '@telegarm/protocol';
import { ClientKey, TokenSealer } from './crypto.ts';
import { ApiError } from './errors.ts';
import { createApp } from './http.ts';
import { SessionManager } from './sessions.ts';
import type { AuthSession } from './telegram.ts';

/** Scripted stand-in for TgSession: code 12345, password "hunter2". */
class FakeSession implements AuthSession {
  state: State = State.New;
  me: string | undefined;
  destroyed = false;
  readonly sealer: TokenSealer;
  constructor(sealer: TokenSealer) {
    this.sealer = sealer;
  }
  async resume(s: string) {
    if (s !== 'good-session') throw new ApiError(Err.Token, 'Signed out');
    this.state = State.Ready;
    this.me = 'Resumed';
  }
  async qr(v?: number): Promise<AuthRes> {
    this.state = State.QrWait;
    return v === 1 ? { st: this.state, v: 1 } : { st: this.state, v: 1, n: 1, r: ['8'] };
  }
  async sendCode() {
    this.state = State.CodeWait;
    return this.status();
  }
  async signIn(c: string) {
    if (c !== '12345') throw new ApiError(Err.CodeInvalid, 'Wrong code');
    this.state = State.PasswordWait;
    return this.status();
  }
  async checkPassword(pw: string) {
    if (pw !== 'hunter2') throw new ApiError(Err.PasswordInvalid, 'Wrong password');
    this.state = State.Ready;
    this.me = 'Fake User';
    return this.status();
  }
  status(): AuthRes {
    return this.state === State.Ready
      ? { st: this.state, t: this.sealer.seal('good-session'), me: this.me }
      : { st: this.state };
  }
  async folders(): Promise<FoldersRes> {
    if (this.state !== State.Ready) throw new ApiError(Err.WrongState, 'Wrong step');
    return { f: [[0, 'All chats'], [7, 'Work'], [1, 'Archive']] };
  }
  async chats(f: number, o: number, n: number): Promise<ChatsRes> {
    if (this.state !== State.Ready) throw new ApiError(Err.WrongState, 'Wrong step');
    return { c: [[String(o), `chat ${f}/${o}`, 0, '', 0]], ...(n > 1 ? { nx: o + 1 } : {}) };
  }
  async preview(chatId: string, msgId: number, size: number): Promise<PreviewRes> {
    if (msgId === 404) throw new ApiError(Err.BadRequest, 'No image');
    return { k: `key-${chatId}-${msgId}`, w: size, h: size, d: 'abc', nx: 3 };
  }
  previewPage(key: string, o: number): PreviewPageRes {
    if (key !== 'key--100-7') throw new ApiError(Err.BadRequest, 'Preview expired');
    return { d: `page@${o}` };
  }
  async history(chatId: string, older: number | undefined): Promise<HistoryRes> {
    return { m: [[older ? older - 1 : 100, '', `in ${chatId}`, 0, 1]] };
  }
  async logOut() {}
  async destroy() {
    this.destroyed = true;
  }
}

const KEY = 'k'.repeat(32);
const sealer = new TokenSealer(randomBytes(32));
const sessions = new SessionManager({ idleSec: 60, max: 4 });
after(() => sessions.close());

const app = createApp({
  clientKey: new ClientKey(KEY),
  sealer,
  sessions,
  newTg: () => new FakeSession(sealer),
  clientIpHeader: 'x-test-ip',
  log: () => {},
  logRequests: false,
});

let ipSeq = 0;
async function call(path: string, body: object = {}, sid?: string, key = KEY) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    [Header.ClientKey]: key,
    'x-test-ip': `ip${ipSeq++}`,
  };
  if (sid) headers[Header.Session] = sid;
  const res = await app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

test('foreign client key is rejected', async () => {
  const r = await call(Route.SessionOpen, {}, undefined, 'x'.repeat(32));
  assert.equal(r.status, 200);
  assert.equal(r.json.e, Err.ClientKey);
});

test('auth calls need a valid session', async () => {
  const r = await call(Route.AuthQr, {}, 'nope');
  assert.equal(r.status, 200);
  assert.equal(r.json.e, Err.Session);
});

test('phone → code → password → token → resume', async () => {
  const { json: open } = await call(Route.SessionOpen);
  const sid = open.sid as string;
  assert.equal(open.st, State.New);

  assert.equal((await call(Route.AuthPhone, { p: '+380000000000' }, sid)).json.st, State.CodeWait);
  assert.equal((await call(Route.AuthPhone, { p: 'abc' }, sid)).json.e, Err.BadRequest);
  assert.equal((await call(Route.AuthCode, { c: '00000' }, sid)).json.e, Err.CodeInvalid);
  assert.equal((await call(Route.AuthCode, { c: '12345' }, sid)).json.st, State.PasswordWait);
  assert.equal((await call(Route.AuthPassword, { pw: 'nope' }, sid)).json.e, Err.PasswordInvalid);

  const done = (await call(Route.AuthPassword, { pw: 'hunter2' }, sid)).json;
  assert.equal(done.st, State.Ready);
  assert.equal(done.me, 'Fake User');
  assert.equal(typeof done.t, 'string');

  const resumed = await call(Route.SessionResume, { t: done.t });
  assert.equal(resumed.json.st, State.Ready);
  assert.equal(resumed.json.me, 'Resumed');
  assert.notEqual(resumed.json.sid, sid);
});

test('resume with a forged token fails as Token error', async () => {
  const r = await call(Route.SessionResume, { t: 'A'.repeat(64) });
  assert.equal(r.status, 200);
  assert.equal(r.json.e, Err.Token);
});

test('QR rows are only resent when the version changes', async () => {
  const sid = (await call(Route.SessionOpen)).json.sid as string;
  assert.deepEqual((await call(Route.AuthQr, {}, sid)).json, { st: State.QrWait, v: 1, n: 1, r: ['8'] });
  assert.deepEqual((await call(Route.AuthQr, { v: 1 }, sid)).json, { st: State.QrWait, v: 1 });
});

test('logout drops the session', async () => {
  const sid = (await call(Route.SessionOpen)).json.sid as string;
  assert.equal((await call(Route.AuthLogout, {}, sid)).status, 200);
  assert.equal((await call(Route.AuthQr, {}, sid)).json.e, Err.Session);
});

test('sensitive routes are rate limited per IP', async () => {
  const headers = { [Header.ClientKey]: KEY, 'x-test-ip': 'flood' };
  const codes: number[] = [];
  for (let i = 0; i < 12; i++) codes.push(((await (await app.request(Route.SessionOpen, { method: 'POST', headers })).json()) as { e?: number }).e ?? 0);
  assert.ok(codes.includes(Err.RateLimit));
});

test('content routes need a signed-in session and validate input', async () => {
  const sid = (await call(Route.SessionOpen)).json.sid as string;
  assert.equal((await call(Route.Chats, {}, sid)).json.e, Err.WrongState);

  const t = (await call(Route.SessionResume, { t: sealer.seal('good-session') })).json;
  const ready = t.sid as string;
  assert.deepEqual((await call(Route.Chats, { o: 2, n: 5 }, ready)).json, { c: [['2', 'chat 0/2', 0, '', 0]], nx: 3 });
  assert.deepEqual((await call(Route.Chats, { f: 7, n: 1 }, ready)).json, { c: [['0', 'chat 7/0', 0, '', 0]] });
  assert.equal((await call(Route.Chats, { f: -1 }, ready)).json.e, Err.BadRequest);
  assert.equal(((await call(Route.Folders, {}, ready)).json.f as unknown[]).length, 3);
  assert.deepEqual((await call(Route.History, { c: '-1001234', o: 50 }, ready)).json, { m: [[49, '', 'in -1001234', 0, 1]] });
  assert.equal((await call(Route.History, { c: 'abc' }, ready)).json.e, Err.BadRequest);
  assert.equal((await call(Route.Chats, { n: 999 }, ready)).json.e, Err.BadRequest);
});

test('previews: first page with key and size, then pages by key and offset', async () => {
  const ready = (await call(Route.SessionResume, { t: sealer.seal('good-session') })).json.sid as string;
  assert.deepEqual((await call(Route.Preview, { c: '-100', m: 7, s: 200 }, ready)).json, {
    k: 'key--100-7',
    w: 200,
    h: 200,
    d: 'abc',
    nx: 3,
  });
  assert.deepEqual((await call(Route.PreviewPage, { k: 'key--100-7', o: 3 }, ready)).json, { d: 'page@3' });
  assert.equal((await call(Route.PreviewPage, { k: 'wrong-key', o: 3 }, ready)).json.e, Err.BadRequest);
  assert.equal((await call(Route.Preview, { c: '-100', m: 404 }, ready)).json.e, Err.BadRequest);
});
