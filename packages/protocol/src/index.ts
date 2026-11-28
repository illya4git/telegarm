/**
 * Wire protocol shared by the proxy and the watch.
 *
 * Every key is kept to 1-2 chars: the watch parses responses into a
 * Dictionary on a 128 KB heap, so each byte of JSON matters.
 *
 * Constants below are also emitted as Monkey C (`scripts/gen-mc.ts` →
 * apps/watch/source/gen/Protocol.mc). Add new values here, never on the watch.
 */
import { z } from 'zod';

export const PROTOCOL_VERSION = 1;

/** HTTP headers sent by the watch. */
export const Header = {
  ClientKey: 'X-TG-Client',
  Session: 'X-TG-Session',
  Version: 'X-TG-Proto',
} as const;

/** Auth state machine of a proxy session (`st` in responses). */
export const State = {
  New: 0,
  QrWait: 1,
  CodeWait: 2,
  PasswordWait: 3,
  Ready: 4,
} as const;
export type State = (typeof State)[keyof typeof State];

/** Error codes (`e` in error responses). HTTP status is set accordingly. */
export const Err = {
  Internal: 1,
  BadRequest: 2,
  ClientKey: 3, // 401: unknown client key
  Session: 4, // 401: unknown/expired proxy session → open a new one
  Token: 5, // 401: stored Telegram token is invalid/revoked → login again
  WrongState: 6, // 409: call not allowed in the current auth state
  RateLimit: 7, // 429
  PhoneInvalid: 8,
  CodeInvalid: 9,
  CodeExpired: 10,
  PasswordInvalid: 11,
  Flood: 12, // Telegram FLOOD_WAIT, `w` = seconds
  Capacity: 13, // 503: proxy session limit reached
  Version: 14, // 426: watch app too old/new for this proxy
} as const;
export type Err = (typeof Err)[keyof typeof Err];

/** How Telegram delivered the login code (`ty` in CodeWait responses). */
export const CodeType = {
  App: 0,
  Sms: 1,
  Call: 2,
  Other: 3,
} as const;
export type CodeType = (typeof CodeType)[keyof typeof CodeType];

/** API routes (all POST, JSON in / JSON out). */
export const Route = {
  SessionOpen: '/s',
  SessionResume: '/s/resume',
  SessionClose: '/s/close',
  AuthQr: '/a/qr',
  AuthPhone: '/a/phone',
  AuthCode: '/a/code',
  AuthPassword: '/a/pwd',
  AuthLogout: '/a/logout',
} as const;

// ---------------------------------------------------------------- requests

export const ResumeReq = z.object({ t: z.string().min(16).max(2048) });
export const QrReq = z.object({ v: z.number().int().nonnegative().optional() });
export const PhoneReq = z.object({ p: z.string().regex(/^\+?[0-9]{6,15}$/) });
export const CodeReq = z.object({ c: z.string().regex(/^[0-9]{3,8}$/) });
export const PasswordReq = z.object({ pw: z.string().min(1).max(256) });

export type ResumeReq = z.infer<typeof ResumeReq>;
export type QrReq = z.infer<typeof QrReq>;
export type PhoneReq = z.infer<typeof PhoneReq>;
export type CodeReq = z.infer<typeof CodeReq>;
export type PasswordReq = z.infer<typeof PasswordReq>;

// --------------------------------------------------------------- responses

/** Returned by every auth call; extra fields depend on `st`. */
export interface AuthRes {
  st: State;
  /** QrWait: QR version; increments each time the login URL rotates. */
  v?: number;
  /** QrWait: modules per side. Only sent when the client's `v` is stale. */
  n?: number;
  /** QrWait: one hex string per row, MSB first, padded to a 4-bit boundary. */
  r?: string[];
  /** CodeWait: delivery type and expected code length. */
  ty?: CodeType;
  l?: number;
  /** PasswordWait: password hint, if any. */
  h?: string;
  /** Ready: sealed Telegram token for the watch to store. */
  t?: string;
  /** Ready: display name of the signed-in user. */
  me?: string;
}

export interface SessionRes {
  sid: string;
  st: State;
  me?: string;
}

export interface ErrorRes {
  e: Err;
  /** Short human-readable message (ASCII, fits a watch screen). */
  m?: string;
  /** Flood: seconds to wait. */
  w?: number;
}
