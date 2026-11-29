/**
 * Turns Telegram content into short text the watch can render. Everything the
 * watch cannot draw is decided here, so later features (media previews) only
 * change this module.
 *
 * Two flavours:
 *  - rich  (message bodies, chat list): emoji become one Private Use Area
 *          character each, drawn from the watch's emoji font pages;
 *  - plain (names drawn with the system font): emoji become EMOJI_PLACEHOLDER.
 */
import { Markup } from '@telegarm/protocol';
import { EMOJI_FIRST, emojiKey } from '@telegarm/protocol/emoji';
import emojiMap from '@telegarm/protocol/emoji-map.json' with { type: 'json' };

/** Stand-in for emoji where the watch cannot draw them (and unknown emoji). */
export const EMOJI_PLACEHOLDER = '*';

const EMOJI_INDEX = new Map<string, number>(Object.entries(emojiMap as Record<string, number>));

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20E3/u;
// Zero-width / formatting characters and C0/C1 controls, except \n.
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g;
// Private Use Area in incoming text would be mistaken for our emoji codes.
const PUA = /[\uE000-\uF8FF]/g;

/** The wire character for one emoji grapheme, or the placeholder. */
export function emojiChar(grapheme: string): string {
  const i = EMOJI_INDEX.get(emojiKey(grapheme));
  return i === undefined ? EMOJI_PLACEHOLDER : String.fromCharCode(EMOJI_FIRST + i);
}

export function replaceEmoji(text: string, rich = false): string {
  if (!EMOJI.test(text)) return text;
  let out = '';
  for (const { segment } of segmenter.segment(text)) {
    out += EMOJI.test(segment) ? (rich ? emojiChar(segment) : EMOJI_PLACEHOLDER) : segment;
  }
  return out;
}

/** Full normalisation for message bodies: emoji, invisible chars, blank lines. */
export function clean(text: string, rich = false): string {
  return replaceEmoji(text.normalize('NFC').replace(PUA, ''), rich)
    .replace(INVISIBLE, '')
    .replace(/[ \t\u00A0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Single line (titles, names); plain unless `rich`. Only for raw Telegram text. */
export const oneLine = (text: string, rich = false) => clean(text, rich).replace(/\s*\n\s*/g, ' / ');

/** Joins the lines of already-cleaned text (never re-clean rich text: that strips its codes). */
export const joinLines = (text: string, sep = ' / ') => text.replace(/\s*\n\s*/g, sep);

/** Cuts to `max` characters (by grapheme, never inside a surrogate pair). */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  let out = '';
  for (const { segment } of segmenter.segment(text)) {
    if (out.length + segment.length > max - 3) break;
    out += segment;
  }
  return `${out.trimEnd()}...`;
}

export const duration = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

/**
 * Minimal structural view of an mtcute Message's media / action, so this
 * module stays testable without a Telegram client.
 */
export interface MediaLike {
  type: string;
  duration?: number;
  isRound?: boolean;
  isAnimation?: boolean;
  fileName?: string | null;
  title?: string | null;
  performer?: string | null;
  question?: string;
  firstName?: string;
  lastName?: string;
  emoji?: string;
}

/** Short tag describing media, e.g. "[voice 0:12]"; null for none / link previews. */
export function mediaTag(m: MediaLike | null, rich = false): string | null {
  if (!m) return null;
  const d = m.duration !== undefined ? ` ${duration(m.duration)}` : '';
  switch (m.type) {
    case 'photo':
      return '[photo]';
    case 'video':
      return m.isRound ? `[video msg${d}]` : m.isAnimation ? '[GIF]' : `[video${d}]`;
    case 'voice':
      return `[voice${d}]`;
    case 'audio':
      return `[audio${m.title ? `: ${oneLine([m.performer, m.title].filter(Boolean).join(' - '))}` : d}]`;
    case 'sticker':
      return `[sticker${m.emoji ? ` ${replaceEmoji(m.emoji, rich)}` : ''}]`;
    case 'document':
      return `[file${m.fileName ? `: ${oneLine(m.fileName)}` : ''}]`;
    case 'location':
    case 'live_location':
      return '[location]';
    case 'venue':
      return `[place${m.title ? `: ${oneLine(m.title)}` : ''}]`;
    case 'contact':
      return `[contact: ${oneLine(`${m.firstName ?? ''} ${m.lastName ?? ''}`)}]`;
    case 'poll':
      return `[poll${m.question ? `: ${oneLine(m.question)}` : ''}]`;
    case 'dice':
      return `[dice ${replaceEmoji(m.emoji ?? '', rich)}]`.replace(' ]', ']');
    case 'webpage':
      return null; // the URL is already in the text
    default:
      return `[${m.type.replace(/_/g, ' ')}]`;
  }
}

/** Body text for one message: media tag + caption, or a service note. */
export function messageText(
  msg: {
    text: string;
    media: MediaLike | null;
    action: { type: string } | null;
    forwarded: boolean;
  },
  rich = false,
): string {
  const note = (s: string) => (rich ? markTag(s) : s);
  if (msg.action) return note(`[${msg.action.type.replace(/_/g, ' ')}]`);
  const tag = mediaTag(msg.media, rich);
  const body = clean(msg.text, rich);
  const text = [tag && note(tag), body].filter(Boolean).join(body.includes('\n') ? '\n' : ' ');
  return msg.forwarded ? `${note('[fwd]')} ${text}` : text;
}

/** Quoted text of a reply: one line, short (the watch shows a single line). */
export const REPLY_MAX = 48;

/** `truncate` for rich text: a note the cut leaves open is closed. */
export function truncateRich(text: string, max: number): string {
  const s = truncate(text, max);
  return s.lastIndexOf(TAG_OPEN) > s.lastIndexOf(TAG_CLOSE) ? `${s.slice(0, -3)}${TAG_CLOSE}...` : s;
}

/** One-line excerpt of a (rich) message body for a reply quote. */
export const replyExcerpt = (body: string) => truncateRich(joinLines(body, ' '), REPLY_MAX);

/** Minimal structural view of one mtcute ReactionCount. */
export interface ReactionLike {
  /** Unicode emoji; null for custom (document) emoji, which the watch cannot draw. */
  emoji: string | null;
  count: number;
  /** Sent by the current user. */
  chosen: boolean;
}

/** Reaction kinds shown per message; the rest become "+N". */
export const MAX_REACTIONS = 6;

const shortCount = (n: number) => (n >= 1000 ? `${Math.floor(n / 100) / 10}k` : String(n));

/**
 * Rich reaction line, e.g. "👍3 ❤ 🔥2" (count only when > 1). The current
 * user's reactions are wrapped in tag markers so the watch can colour them.
 * Empty string for no reactions.
 */
export function reactionsText(reactions: readonly ReactionLike[], max = MAX_REACTIONS): string {
  const parts = reactions.slice(0, max).map((r) => {
    const s = (r.emoji === null ? EMOJI_PLACEHOLDER : emojiChar(r.emoji)) + (r.count > 1 ? shortCount(r.count) : '');
    return r.chosen ? markTag(s) : s;
  });
  if (reactions.length > max) parts.push(`+${reactions.length - max}`);
  return parts.join(' ');
}

const TAG_OPEN = String.fromCharCode(Markup.TagOpen);
const TAG_CLOSE = String.fromCharCode(Markup.TagClose);

/** Wraps a proxy-generated note in invisible markers (rich text only). */
export const markTag = (s: string) => `${TAG_OPEN}${s}${TAG_CLOSE}`;

/**
 * Takes items (in priority order) while the JSON stays under `budget` bytes.
 * Always returns at least one item so a single huge item cannot stall paging.
 */
export function takeWithinBudget<T>(items: readonly T[], budget: number): T[] {
  const out: T[] = [];
  let size = 2; // "[]"
  for (const item of items) {
    const s = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (out.length > 0 && size + s > budget) break;
    out.push(item);
    size += s;
  }
  return out;
}
