/**
 * Terminal stand-in for the watch: drives the exact HTTP API the watch uses,
 * so the proxy can be tested against real Telegram before any Monkey C runs.
 *
 *   pnpm proxy:cli [qr|phone|resume] [--url http://localhost:8080]
 *
 * After signing in it browses chats/history with the same calls as the watch.
 *
 * Reads CLIENT_KEY from .env. The sealed token
 * is printed, never written to disk; pass it back with `resume <token>`.
 */
import { createInterface } from 'node:readline/promises';
import {
  Err,
  Flag,
  Header,
  PROTOCOL_VERSION,
  Route,
  State,
  type AuthRes,
  type ChatRow,
  type ChatsRes,
  type FoldersRes,
  type HistoryRes,
} from '@telegarm/protocol';
import { decodeRows } from '../src/qr.ts';

const args = process.argv.slice(2);
const urlIdx = args.indexOf('--url');
const base = urlIdx >= 0 ? args.splice(urlIdx, 2)[1]! : `http://localhost:${process.env.PORT ?? 8080}`;
const [mode = 'qr', tokenArg] = args;
const key = process.env.CLIENT_KEY?.trim();
if (!key) throw new Error('set CLIENT_KEY in .env');

const rl = createInterface({ input: process.stdin, output: process.stdout });
let sid: string | undefined;

async function post<T = AuthRes>(path: string, body: object = {}): Promise<T> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    [Header.ClientKey]: key!,
    [Header.Version]: String(PROTOCOL_VERSION),
  };
  if (sid) headers[Header.Session] = sid;
  const res = await fetch(base + path, { method: 'POST', headers, body: JSON.stringify(body) });
  const json = (await res.json()) as T & { e?: number; m?: string };
  if (json.e !== undefined) throw Object.assign(new Error(`${json.m} (e=${json.e})`), { code: json.e });
  return json;
}

function printQr(n: number, r: string[]): void {
  const bits = decodeRows({ n, r });
  const at = (x: number, y: number) => (y >= 0 && y < n && x >= 0 && x < n ? bits[y]![x]! : false);
  const lines: string[] = [];
  // Two module rows per text line using half blocks; inverted for dark terminals.
  for (let y = -2; y < n + 2; y += 2) {
    let line = '';
    for (let x = -2; x < n + 2; x++) {
      const top = at(x, y), bottom = at(x, y + 1);
      line += top && bottom ? ' ' : top ? '▄' : bottom ? '▀' : '█';
    }
    lines.push(line);
  }
  console.log(lines.join('\n'));
}

async function finish(res: AuthRes): Promise<void> {
  while (res.st === State.PasswordWait) {
    const pw = await rl.question(`2FA password${res.h ? ` (hint: ${res.h})` : ''}: `);
    try {
      res = await post(Route.AuthPassword, { pw });
    } catch (e) {
      if ((e as { code?: number }).code !== Err.PasswordInvalid) throw e;
      console.log('wrong password');
    }
  }
  if (res.st !== State.Ready) throw new Error(`unexpected state ${res.st}`);
  console.log(`\nSigned in as ${res.me}. Sealed token (${res.t!.length} chars):\n${res.t}\n`);
  await browse();
}

/** Chat list + history through the same calls (and page sizes) as the watch. */
/** Rich text for the terminal: emoji codes as "*", tag markers dropped. */
const readable = (s: string) => s.replace(/[\uF8F0\uF8F1]/g, '').replace(/[\uE000-\uF8FF]/g, '*');

async function browse(): Promise<void> {
  const folders = (await post<FoldersRes>(Route.Folders, {})).f;
  folders.forEach(([, title], i) => console.log(`${String(i).padStart(2)}  ${readable(title)}`));
  const f = folders[Number((await rl.question('folder # (empty = All chats): ')).trim() || 'x')]?.[0] ?? 0;
  const chats: ChatRow[] = [];
  let next: number | undefined = 0;
  for (;;) {
    if (next !== undefined && chats.length === 0) {
      const page: ChatsRes = await post<ChatsRes>(Route.Chats, { f, o: next, n: 10 });
      chats.push(...page.c);
      next = page.nx;
      console.log(`--- ${readable(page.t ?? '?')} (${JSON.stringify(page).length} bytes)`);
    }
    chats.forEach(([, title, unread, preview], i) =>
      console.log(`${String(i).padStart(2)}  ${readable(title)}${unread ? ` (${unread})` : ''}  — ${readable(preview)}`),
    );
    const pick = (await rl.question(`\nchat # to open${next !== undefined ? ', m = more' : ''}, empty = quit: `)).trim();
    if (!pick) return;
    if (pick === 'm' && next !== undefined) {
      const page: ChatsRes = await post<ChatsRes>(Route.Chats, { f, o: next, n: 10 });
      chats.push(...page.c);
      next = page.nx;
      continue;
    }
    const chat = chats[Number(pick)];
    if (!chat) continue;
    let older: number | undefined;
    do {
      const page: HistoryRes = await post<HistoryRes>(Route.History, older ? { c: chat[0], o: older, n: 15 } : { c: chat[0], n: 15 });
      console.log(`\n--- ${chat[1]} (${page.m.length} msgs, ${JSON.stringify(page).length} bytes)`);
      for (const [, from, text, date, flags, reactions, reply] of page.m) {
        const who = flags & Flag.Out ? 'You' : from;
        if (reply) console.log(`    | ${reply[2] & Flag.Out ? 'You' : reply[0]}: ${readable(reply[1])}`);
        console.log(`[${new Date(date * 1000).toLocaleString()}] ${who}: ${readable(text)}`);
        if (reactions) console.log(`    ${readable(reactions)}`);
      }
      older = page.nx;
    } while (older !== undefined && (await rl.question('older? [y/N] ')).toLowerCase() === 'y');
  }
}

async function main(): Promise<void> {
  if (mode === 'resume') {
    const t = tokenArg ?? (await rl.question('token: '));
    const r = await post<{ sid: string; me: string }>(Route.SessionResume, { t });
    sid = r.sid;
    console.log(`Resumed as ${r.me} (sid ${sid.slice(0, 6)}…)`);
    await browse();
    if ((await rl.question('log out of Telegram? [y/N] ')).toLowerCase() === 'y') {
      await post(Route.AuthLogout);
      console.log('logged out');
    } else {
      await post(Route.SessionClose);
    }
    return;
  }

  sid = (await post<{ sid: string }>(Route.SessionOpen)).sid;

  if (mode === 'phone') {
    const p = await rl.question('phone (+380…): ');
    let res = await post(Route.AuthPhone, { p: p.replace(/[^\d+]/g, '') });
    console.log(`code sent via type ${res.ty}, length ${res.l}`);
    while (res.st === State.CodeWait) {
      try {
        res = await post(Route.AuthCode, { c: (await rl.question('code: ')).trim() });
      } catch (e) {
        if ((e as { code?: number }).code !== Err.CodeInvalid) throw e;
        console.log('wrong code');
      }
    }
    return finish(res);
  }

  let v: number | undefined;
  for (;;) {
    const res = await post(Route.AuthQr, v === undefined ? {} : { v });
    if (res.st !== State.QrWait) return finish(res);
    if (res.r && res.n) {
      v = res.v;
      console.clear();
      printQr(res.n, res.r);
      console.log(`Scan in Telegram → Settings → Devices → Link Desktop Device (v${v}, ${res.n}×${res.n})`);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

main()
  .catch((e: Error) => {
    console.error(`error: ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => rl.close());
