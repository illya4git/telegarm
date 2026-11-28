/**
 * Emoji on the wire: each known emoji travels as one Private Use Area
 * character, EMOJI_FIRST + its index in emoji-map.json. The watch draws it
 * from font page `index / EMOJI_PAGE` (see tools/emoji/build-font.ts).
 */
export const EMOJI_FIRST = 0xe000;
export const EMOJI_PAGE = 64;

/**
 * Lookup key for an emoji sequence: without variation selectors and skin
 * tones, which are indistinguishable in 1-bit glyphs.
 */
export const emojiKey = (seq: string) => seq.replace(/[︎️\u{1F3FB}-\u{1F3FF}]/gu, '');
