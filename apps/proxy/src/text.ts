/**
 * Turns Telegram content into short plain text the watch can render with its
 * built-in fonts. Everything the watch cannot draw is decided here, so later
 * features (emoji font, media previews) only change this module.
 */

/**
 * Stand-in for every emoji until the watch has an emoji font. Each emoji
 * grapheme (incl. ZWJ sequences, skin tones, flags, keycaps) becomes one of these.
 */
export const EMOJI_PLACEHOLDER = '*';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const EMOJI = /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u;
// Zero-width / formatting characters and C0/C1 controls, except \n.
const INVISIBLE = /[​-‏‪-‮⁠-⁯﻿\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g;

export function replaceEmoji(text: string): string {
  if (!EMOJI.test(text)) return text;
  let out = '';
  for (const { segment } of segmenter.segment(text)) out += EMOJI.test(segment) ? EMOJI_PLACEHOLDER : segment;
  return out;
}

/** Full normalisation for message bodies: emoji, invisible chars, blank lines. */
export function clean(text: string): string {
  return replaceEmoji(text.normalize('NFC'))
    .replace(INVISIBLE, '')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Single line (previews, titles). */
export const oneLine = (text: string) => clean(text).replace(/\s*\n\s*/g, ' / ');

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
export function mediaTag(m: MediaLike | null): string | null {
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
      return `[sticker${m.emoji ? ` ${replaceEmoji(m.emoji)}` : ''}]`;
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
      return `[dice ${replaceEmoji(m.emoji ?? '')}]`.replace(' ]', ']');
    case 'webpage':
      return null; // the URL is already in the text
    default:
      return `[${m.type.replace(/_/g, ' ')}]`;
  }
}

/** Body text for one message: media tag + caption, or a service note. */
export function messageText(msg: {
  text: string;
  media: MediaLike | null;
  action: { type: string } | null;
  forwarded: boolean;
}): string {
  if (msg.action) return `[${msg.action.type.replace(/_/g, ' ')}]`;
  const tag = mediaTag(msg.media);
  const body = clean(msg.text);
  const text = [tag, body].filter(Boolean).join(body.includes('\n') ? '\n' : ' ');
  return msg.forwarded ? `[fwd] ${text}` : text;
}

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
