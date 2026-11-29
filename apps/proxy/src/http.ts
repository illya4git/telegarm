import { Hono, type Context } from 'hono';
import type { z } from 'zod';
import {
  ChatsReq,
  CodeReq,
  Err,
  Header,
  HistoryReq,
  PasswordReq,
  PhoneReq,
  PreviewReq,
  PROTOCOL_VERSION,
  QrReq,
  ResumeReq,
  Route,
  State,
  type PreviewRes,
  type SessionRes,
} from '@telegarm/protocol';
import type { ClientKey, TokenSealer } from './crypto.ts';
import { ApiError } from './errors.ts';
import { PreviewStore } from './preview.ts';
import { RateLimiter } from './ratelimit.ts';
import type { SessionManager } from './sessions.ts';
import type { AuthSession } from './telegram.ts';

export interface AppDeps {
  clientKey: ClientKey;
  sealer: TokenSealer;
  sessions: SessionManager;
  newTg: () => AuthSession;
  clientIpHeader: string;
  log?: (msg: string, err?: unknown) => void;
  logRequests?: boolean;
}

export function createApp(deps: AppDeps): Hono {
  const { clientKey, sealer, sessions, newTg } = deps;
  const log = deps.log ?? ((m, e) => console.error(m, e ?? ''));

  // QR polling (every 2 s) must fit comfortably into the general limit.
  const general = new RateLimiter(120, 60_000);
  const sensitive = new RateLimiter(10, 60_000);
  const sensitiveRoutes = new Set<string>([
    Route.SessionOpen,
    Route.SessionResume,
    Route.AuthPhone,
    Route.AuthCode,
    Route.AuthPassword,
  ]);

  const app = new Hono();

  app.get('/healthz', (c) => c.text('ok'));

  // One line per call: route, HTTP status, protocol error (if any), duration.
  // Never logs bodies, keys, session ids or tokens.
  if (deps.logRequests !== false) {
    app.use('*', async (c, next) => {
      const t0 = performance.now();
      await next();
      const err = c.res.headers.get('X-TG-Error');
      // Image paths carry a one-time token: never logged.
      const path = c.req.path.startsWith(`${Route.Image}/`) ? `${Route.Image}/…` : c.req.path;
      console.log(
        `${c.req.method} ${path} ${c.res.status}${err ? ` err=${err}` : ''} ${Math.round(performance.now() - t0)}ms`,
      );
    });
  }

  // Preview PNGs, fetched by Garmin Connect for the watch: no custom headers
  // possible, so the unguessable one-time token is the credential.
  const previews = new PreviewStore();
  app.get(`${Route.Image}/:t`, (c) => {
    const ip = c.req.header(deps.clientIpHeader) ?? 'local';
    // TEMPORARY: who fetches previews (the phone, or a Garmin server)? Remove after checking.
    if (deps.logRequests !== false) console.log(`image fetch ip=${ip} ua=${c.req.header('user-agent') ?? '-'}`);
    if (!general.take(ip)) return c.text('Slow down', 429);
    const png = previews.get(c.req.param('t'));
    if (!png) return c.text('Gone', 404);
    return c.body(new Uint8Array(png), 200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
  });

  app.use('*', async (c, next) => {
    const ip = c.req.header(deps.clientIpHeader) ?? 'local';
    if (!general.take(ip) || (sensitiveRoutes.has(c.req.path) && !sensitive.take(ip))) {
      throw new ApiError(Err.RateLimit, 'Slow down');
    }
    const ver = c.req.header(Header.Version);
    if (ver !== undefined && Number(ver) !== PROTOCOL_VERSION) {
      throw new ApiError(Err.Version, 'Update app');
    }
    if (!clientKey.matches(c.req.header(Header.ClientKey))) throw new ApiError(Err.ClientKey, 'Bad client key');
    await next();
  });

  const session = (c: Context) => sessions.get(c.req.header(Header.Session));

  async function body<S extends z.ZodType>(c: Context, schema: S): Promise<z.infer<S>> {
    const raw: unknown = await c.req.json().catch(() => ({}));
    const res = schema.safeParse(raw ?? {});
    if (!res.success) throw new ApiError(Err.BadRequest, 'Bad input');
    return res.data;
  }

  // ------------------------------------------------------------ sessions

  app.post(Route.SessionOpen, async (c) => {
    const tg = newTg();
    try {
      const sid = await sessions.add(tg);
      return c.json({ sid, st: State.New } satisfies SessionRes);
    } catch (e) {
      await tg.destroy();
      throw e;
    }
  });

  app.post(Route.SessionResume, async (c) => {
    const { t } = await body(c, ResumeReq);
    const plain = sealer.open(t);
    if (!plain) throw new ApiError(Err.Token, 'Signed out');
    const tg = newTg();
    try {
      await tg.resume(plain);
      const sid = await sessions.add(tg);
      return c.json({ sid, st: State.Ready, me: tg.me } satisfies SessionRes);
    } catch (e) {
      await tg.destroy();
      throw e;
    }
  });

  app.post(Route.SessionClose, async (c) => {
    const sid = c.req.header(Header.Session);
    session(c); // must exist
    await sessions.drop(sid!);
    return c.json({});
  });

  // ---------------------------------------------------------------- auth

  app.post(Route.AuthQr, async (c) => {
    const tg = session(c);
    const { v } = await body(c, QrReq);
    return c.json(await tg.qr(v));
  });

  app.post(Route.AuthPhone, async (c) => {
    const tg = session(c);
    const { p } = await body(c, PhoneReq);
    return c.json(await tg.sendCode(p));
  });

  app.post(Route.AuthCode, async (c) => {
    const tg = session(c);
    const { c: code } = await body(c, CodeReq);
    return c.json(await tg.signIn(code));
  });

  app.post(Route.AuthPassword, async (c) => {
    const tg = session(c);
    const { pw } = await body(c, PasswordReq);
    return c.json(await tg.checkPassword(pw));
  });

  app.post(Route.AuthLogout, async (c) => {
    const sid = c.req.header(Header.Session);
    const tg = session(c);
    await tg.logOut();
    await sessions.drop(sid!);
    return c.json({});
  });

  // ------------------------------------------------------------- content

  app.post(Route.Folders, async (c) => {
    const tg = session(c);
    return c.json(await tg.folders());
  });

  app.post(Route.Chats, async (c) => {
    const tg = session(c);
    const { f, o, n } = await body(c, ChatsReq);
    return c.json(await tg.chats(f, o, n));
  });

  app.post(Route.History, async (c) => {
    const tg = session(c);
    const { c: chat, o, n } = await body(c, HistoryReq);
    return c.json(await tg.history(chat, o, n));
  });

  app.post(Route.Preview, async (c) => {
    const tg = session(c);
    const { c: chat, m, s } = await body(c, PreviewReq);
    const img = await tg.preview(chat, m, s);
    return c.json({ u: `${Route.Image}/${previews.put(img.png)}`, w: img.w, h: img.h } satisfies PreviewRes);
  });

  // -------------------------------------------------------------- errors

  app.notFound((c) => c.json(new ApiError(Err.BadRequest, 'No route').toJSON(), 404));

  // Protocol errors go out as HTTP 200 + `{e, m}`: Garmin Connect Mobile drops
  // the body of non-2xx responses on some platforms, and the watch must be able
  // to tell "token revoked" from "bad client key". The semantic status is kept
  // in X-TG-Error for logs and reverse proxies.
  app.onError((err, c) => {
    const api = err instanceof ApiError ? err : new ApiError(Err.Internal, 'Proxy error');
    if (!(err instanceof ApiError)) log(`unhandled error on ${c.req.path}`, err);
    c.header('X-TG-Error', `${api.status} ${api.code}`);
    if (api.code === Err.Flood && api.wait) c.header('Retry-After', String(api.wait));
    return c.json(api.toJSON(), 200);
  });

  return app;
}
