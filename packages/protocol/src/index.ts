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

export const PROTOCOL_VERSION = 4;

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
  Folders: '/f',
  Chats: '/c',
  History: '/m',
  Preview: '/p',
  PreviewPage: '/pp',
} as const;

/**
 * Folder ids (FolderRow[0], ChatsReq.f). Telegram's own folders ("dialog
 * filters") have ids >= 2, so these never collide.
 */
export const Folder = {
  All: 0,
  Archive: 1,
} as const;

/** Bit flags in ChatRow[4] / MsgRow[4]. */
export const Flag = {
  Pinned: 1, // chat
  Muted: 2, // chat
  Out: 1, // message: sent by me
  Image: 2, // message: has an image preview (photo, video/GIF thumbnail, link preview…)
} as const;

/**
 * Colours of image previews (0xRRGGBB): the Forerunner 55 palette. The proxy
 * dithers to exactly these; pixel values are indices into this list.
 */
export const PREVIEW_PALETTE = [
  0x000000, 0xffffff, 0xff0000, 0x00ff00, 0x0000ff, 0x00ffff, 0xff00ff, 0xffff00,
] as const;

/**
 * Preview image encoding (`d` in PreviewRes / PreviewPageRes), drawn by the
 * watch with a few native calls per row instead of per-pixel work (the FR55
 * needs ~1 ms per interpreted step). Rows top to bottom, each:
 *
 *   bg k  then k × ( colour col n glyph×n )
 *
 * Every symbol is one printable character whose value is its code minus
 * `First`, minus one more above `Skip` (no backslash, so no JSON escaping).
 * The row is filled with palette colour `bg`; then each further colour is
 * drawn with the watch's glyph font from glyph column `col` (× `GlyphWidth`
 * px): each glyph is a mask of `GlyphWidth` pixels, the highest bit leftmost.
 * A `colour` of `Colours` or more is a fill run instead: colour − Colours
 * over `n` glyph columns from `col`, with no glyphs following.
 * Pixels outside the round screen are not encoded (invisible anyway). Pages
 * hold whole rows. The glyph font's characters use the same value mapping.
 */
export const ImageCode = {
  First: 0x23,
  Skip: 0x5c,
  GlyphWidth: 6,
  Glyphs: 64,
  Colours: 8,
} as const;

/**
 * Preview pages are bigger than other responses: a request costs ~2.5–3 s over
 * Bluetooth almost regardless of size. Bounded by the watch heap: ~33 KB free
 * while a preview loads, and a page can be drawn while the next one arrives.
 */
export const PREVIEW_PAGE_BYTES = 8000;

/**
 * Invisible markers in rich text (message bodies): text between TagOpen and
 * TagClose is a proxy-generated note ("[photo]", "[fwd]", …), drawn in its
 * own colour. Private Use Area, outside the emoji range; incoming PUA text is
 * stripped by the proxy, so markers cannot be spoofed.
 */
export const Markup = {
  TagOpen: 0xf8f0,
  TagClose: 0xf8f1,
} as const;

/** Upper bound for one list response (JSON bytes) to keep the watch heap flat. */
export const PAGE_BYTES = 3500;

// ---------------------------------------------------------------- requests

export const ResumeReq = z.object({ t: z.string().min(16).max(2048) });
export const QrReq = z.object({ v: z.number().int().nonnegative().optional() });
export const PhoneReq = z.object({ p: z.string().regex(/^\+?[0-9]{6,15}$/) });
export const CodeReq = z.object({ c: z.string().regex(/^[0-9]{3,8}$/) });
export const PasswordReq = z.object({ pw: z.string().min(1).max(256) });

/** Chat list page of folder `f`: `o` = index of the first chat (0 reloads from the top). */
export const ChatsReq = z.object({
  f: z.number().int().nonnegative().default(Folder.All),
  o: z.number().int().nonnegative().default(0),
  n: z.number().int().min(1).max(20).default(10),
});
/** History page: newest first; `o` = return messages older than this id. */
export const HistoryReq = z.object({
  c: z.string().regex(/^-?\d{1,20}$/),
  o: z.number().int().nonnegative().optional(),
  n: z.number().int().min(1).max(30).default(15),
});

/** Image preview of message `m` in chat `c`: `s` × `s` pixels, cropped to fill. */
export const PreviewReq = z.object({
  c: z.string().regex(/^-?\d{1,20}$/),
  m: z.number().int().positive(),
  s: z.number().int().min(32).max(260).default(208),
});
/** Page `o` (1, 2, …) of preview `k`. */
export const PreviewPageReq = z.object({
  k: z.string().min(8).max(64),
  o: z.number().int().positive(),
});

export type ResumeReq = z.infer<typeof ResumeReq>;
export type PreviewReq = z.infer<typeof PreviewReq>;
export type PreviewPageReq = z.infer<typeof PreviewPageReq>;
export type ChatsReq = z.infer<typeof ChatsReq>;
export type HistoryReq = z.infer<typeof HistoryReq>;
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

/**
 * [id (marked, as string), title, unread count, last message preview, Flag bits]
 *
 * Title and preview are rich text (emoji as font code points, notes like
 * "[photo]" in tag markers), one line each.
 */
export type ChatRow = [id: string, title: string, unread: number, preview: string, flags: number];

export interface ChatsRes {
  c: ChatRow[];
  /** Offset of the next page; absent when the list is complete. */
  nx?: number;
  /**
   * First page only: the folder actually listed (All when the requested one
   * no longer exists) and its title (rich text).
   */
  fi?: number;
  t?: string;
}

/** [id, title (rich text)]: a Telegram folder, "All chats" or the Archive. */
export type FolderRow = [id: number, title: string];

export interface FoldersRes {
  /** In the user's order, Archive last. */
  f: FolderRow[];
}

/**
 * The message a MsgRow replies to: [sender name, one-line rich text, Flag bits].
 * Name is "" when unknown (e.g. the original was deleted); Flag.Out = sent by me.
 */
export type ReplyRef = [from: string, text: string, flags: number];

/**
 * [id, sender name ("" if outgoing), text, unix time, Flag bits, reactions?, reply?]
 *
 * Optional trailing fields are omitted when empty; `reactions` is "" when only
 * `reply` is present.
 *
 * `reactions` is rich text ready to draw, e.g. "👍3 ❤ 🔥2": emoji as font code
 * points, count when > 1. Reactions sent by the current user are wrapped in the
 * tag markers (Markup).
 */
export type MsgRow = [
  id: number,
  from: string,
  text: string,
  date: number,
  flags: number,
  reactions?: string,
  reply?: ReplyRef,
];

export interface HistoryRes {
  /** Oldest → newest. */
  m: MsgRow[];
  /** Pass as `o` to load older messages; absent at the start of the chat. */
  nx?: number;
}

/** First page of a preview: size, key for the rest, rows of image data (ImageCode). */
export interface PreviewRes {
  k: string;
  w: number;
  h: number;
  d: string;
  /** Next page number for PreviewPage; absent when this was the last. */
  nx?: number;
}

export interface PreviewPageRes {
  d: string;
  nx?: number;
}

export interface ErrorRes {
  e: Err;
  /** Short human-readable message (ASCII, fits a watch screen). */
  m?: string;
  /** Flood: seconds to wait. */
  w?: number;
}
