import type { Dialog, Message, Peer, TelegramClient, tl } from '@mtcute/node';
import {
  Err,
  Flag,
  Folder,
  ImageCode,
  PAGE_BYTES,
  PREVIEW_PAGE_BYTES,
  type ChatRow,
  type ChatsRes,
  type FolderRow,
  type FoldersRes,
  type HistoryRes,
  type PreviewPageRes,
  type PreviewRes,
  type MsgRow,
  type ReplyRef,
} from '@telegarm/protocol';
import { ApiError } from './errors.ts';
import { newSessionId } from './crypto.ts';
import { encodeRows, pageRows, pickThumbnail, previewSource, renderPreview } from './preview.ts';
import {
  clean,
  joinLines,
  markTag,
  mediaTag,
  messageText,
  oneLine,
  reactionsText,
  replyExcerpt,
  takeWithinBudget,
  truncate,
  truncateRich,
  type MediaLike,
} from './text.ts';

const MAX_CACHED_DIALOGS = 300;
const TITLE_MAX = 40;
const PREVIEW_MAX = 60;
const SENDER_MAX = 32;
const REPLY_NAME_MAX = 20;
const BODY_MAX = 500;
/** Room for the envelope (`{"c":…,"nx":123}`). */
const BUDGET = PAGE_BYTES - 32;
const ALL_TITLE = 'All chats';
const ARCHIVE_TITLE = 'Archive';

/** A Telegram folder as returned by getFolders (excluding the "All" placeholder). */
type FolderFilter = tl.RawDialogFilter | tl.RawDialogFilterChatlist;

const isGroup = (p: Peer) => p.type === 'chat' && p.chatType !== 'channel';

/** `rich`: emoji as font code points; plain: placeholders. */
function bodyOf(m: Message, rich: boolean): string {
  return messageText(
    {
      text: m.text,
      media: m.media as MediaLike | null,
      action: m.action,
      forwarded: m.forward !== null,
    },
    rich,
  );
}

/** One chat list row; title and preview are rich, one line each. */
export function chatRow(d: Dialog): ChatRow {
  const peer = d.peer;
  const title = peer.type === 'user' && peer.isSelf ? 'Saved Messages' : oneLine(peer.displayName, true);
  const last = d.lastMessage;
  let preview = '';
  if (last) {
    const who = last.isOutgoing
      ? 'You: '
      : isGroup(peer) && last.sender.type === 'user'
        ? `${oneLine(last.sender.firstName, true)}: `
        : '';
    preview = truncateRich(joinLines(who + bodyOf(last, true)), PREVIEW_MAX);
  }
  const flags = (d.isPinned ? Flag.Pinned : 0) | (d.isMuted ? Flag.Muted : 0);
  return [String(peer.id), truncate(title, TITLE_MAX), d.unreadCount, preview, flags];
}

/** Rich reaction line, '' for none. Telegram already orders reactions (most first). */
function reactionsOf(m: Message): string {
  const r = m.reactions;
  if (!r) return '';
  return reactionsText(
    r.reactions.map((c) => ({
      emoji: typeof c.emoji === 'string' ? c.emoji : null, // paid = "⭐"; custom emoji = document id
      count: c.count,
      chosen: c.order !== null,
    })),
  );
}

/**
 * In a forum topic every message "replies" to the topic's first message;
 * only replies with a thread id point at a real message.
 */
const isTopicPost = (m: Message) => m.replyToMessage?.isForumTopic === true && m.replyToMessage.threadId === null;

/** Id of the same-chat message `m` replies to, if any. */
function replyTargetId(m: Message): number | null {
  const r = m.replyToMessage;
  return r && r.origin === 'same_chat' && !isTopicPost(m) ? r.id : null;
}

/**
 * What `m` replies to. `targets` holds same-chat originals by id (null =
 * deleted; missing = lookup failed). A quote replaces the original's text.
 */
export function replyRef(m: Message, targets: ReadonlyMap<number, Message | null>): ReplyRef | undefined {
  const r = m.replyToMessage;
  if (!r || isTopicPost(m)) return undefined;
  const quote = r.isQuote ? clean(r.quoteText, true) : '';
  if (r.origin !== 'same_chat') {
    // Another chat: Telegram sends the sender (and media), not the text.
    const name = r.sender ? truncate(oneLine(r.sender.displayName), REPLY_NAME_MAX) : '';
    const text = quote || mediaTag(r.media as MediaLike | null, true) || '';
    return name || text ? [name, replyExcerpt(text), 0] : undefined;
  }
  const target = r.id === null ? undefined : targets.get(r.id);
  if (target === undefined) return quote ? ['', replyExcerpt(quote), 0] : undefined;
  if (target === null) return ['', markTag('[deleted]'), 0];
  return [
    target.isOutgoing ? '' : truncate(oneLine(target.sender.displayName), REPLY_NAME_MAX),
    replyExcerpt(quote || bodyOf(target, true)),
    target.isOutgoing ? Flag.Out : 0,
  ];
}

export function msgRow(m: Message, reply?: ReplyRef): MsgRow {
  const row: MsgRow = [
    m.id,
    m.isOutgoing ? '' : truncate(oneLine(m.sender.displayName), SENDER_MAX),
    truncate(bodyOf(m, true), BODY_MAX),
    Math.floor(m.date.getTime() / 1000),
    (m.isOutgoing ? Flag.Out : 0) | (previewSource(m.media) ? Flag.Image : 0),
  ];
  const reactions = reactionsOf(m);
  if (reactions || reply) row.push(reactions);
  if (reply) row.push(reply);
  return row;
}

/**
 * TEMPORARY: sizes of encoding variants for real photos (numbers only), to
 * choose one. chars = data, runs = drawText/fill calls on the watch.
 */
function logVariants(idx: Uint8Array, size: number, rows: string[]): void {
  const stat = (r: string[]) => {
    const text = r.join('');
    let runs = 0;
    for (const row of r) {
      const k = row.charCodeAt(1); // the row's run count symbol
      runs += k - ImageCode.First - (k > ImageCode.Skip ? 1 : 0);
    }
    return `${text.length}c/${runs}r`;
  };
  console.log(
    `preview variants: sent(split)=${stat(rows)} base=${stat(encodeRows(idx, size))}` +
      ` fills=${stat(encodeRows(idx, size, { fills: true }))} both=${stat(encodeRows(idx, size, { split: true, fills: true }))}`,
  );
}

/** Page `o` of a preview, with the next page number if there is one. */
function page(pages: readonly string[], o: number): PreviewPageRes {
  return o + 1 < pages.length ? { d: pages[o]!, nx: o + 1 } : { d: pages[o]! };
}

const folderTitle = (f: FolderFilter) => truncate(oneLine(f.title.text, true), TITLE_MAX);

/**
 * Read-only view of the account: folders, chat lists and history, paged and
 * squeezed into watch-sized JSON. The chat list of one folder at a time is
 * cached per proxy session so paging is cheap, and history reuses the peers
 * (with access hashes) seen in any list.
 */
export class ChatBrowser {
  readonly #client: TelegramClient;
  /** Telegram folders by id, from the last getFolders. */
  #filters: Map<number, FolderFilter> | undefined;
  #folder: number = Folder.All;
  #dialogs: Dialog[] = [];
  #iter: AsyncIterator<Dialog> | undefined;
  #done = false;
  readonly #peers = new Map<string, Peer>();

  constructor(client: TelegramClient) {
    this.#client = client;
  }

  /** "All chats", the user's folders in their order, then the Archive. */
  async folders(): Promise<FoldersRes> {
    const res = await this.#client.getFolders();
    const filters = new Map<number, FolderFilter>();
    const rows: FolderRow[] = [];
    for (const f of res.filters) {
      if (f._ === 'dialogFilterDefault') {
        rows.push([Folder.All, ALL_TITLE]);
      } else if (f._ === 'dialogFilter' || f._ === 'dialogFilterChatlist') {
        filters.set(f.id, f);
        rows.push([f.id, folderTitle(f)]);
      }
    }
    if (!rows.some((r) => r[0] === Folder.All)) rows.unshift([Folder.All, ALL_TITLE]);
    rows.push([Folder.Archive, ARCHIVE_TITLE]);
    this.#filters = filters;
    return { f: takeWithinBudget(rows, BUDGET) };
  }

  /**
   * One page of folder `f`'s chats. `o` = 0 (or another folder) reloads the
   * list from the top (fresh unread counts); the first page also names the
   * folder, falling back to All when `f` no longer exists.
   */
  async chats(f: number, o: number, n: number): Promise<ChatsRes> {
    let title: string | undefined;
    if (o === 0 || f !== this.#folder || !this.#iter) title = await this.#select(f);
    await this.#fill(o + n);
    const page = takeWithinBudget(this.#dialogs.slice(o, o + n).map(chatRow), BUDGET);
    const next = o + page.length;
    const more = next < this.#dialogs.length || (!this.#done && this.#dialogs.length < MAX_CACHED_DIALOGS);
    return {
      c: page,
      ...(more ? { nx: next } : {}),
      ...(o === 0 && title !== undefined ? { fi: this.#folder, t: title } : {}),
    };
  }

  /** Newest page first; `older` = only messages with a smaller id. */
  async history(chatId: string, older: number | undefined, n: number): Promise<HistoryRes> {
    const peer = await this.#peer(chatId);
    const msgs = await this.#client.getHistory(peer, {
      limit: n,
      ...(older ? { offset: { id: older, date: 0 } } : {}),
    });
    const targets = await this.#replyTargets(peer, msgs);
    const rows = msgs.map((m) => msgRow(m, replyRef(m, targets))); // newest → oldest
    const page = takeWithinBudget(rows, BUDGET);
    const oldest = page.at(-1);
    const more = page.length < rows.length || msgs.length === n;
    page.reverse();
    return more && oldest ? { m: page, nx: oldest[0] } : { m: page };
  }

  /** The current preview (one at a time), served in pages. */
  #preview: { key: string; pages: string[] } | undefined;
  /** TEMPORARY A/B: previews served so far (odd: 6.5 KB pages, even: 8 KB). */
  #previewCount = 0;

  /**
   * Dithered `size` × `size` preview of message `msgId`'s image (photo,
   * video thumbnail…): the first page of its image rows plus the key for the rest.
   */
  async preview(chatId: string, msgId: number, size: number): Promise<PreviewRes> {
    const peer = await this.#peer(chatId);
    const [msg] = await this.#client.getMessages(peer, [msgId]);
    const src = msg ? previewSource(msg.media) : null;
    const thumb = src ? pickThumbnail(src.thumbnails, size) : null;
    if (!thumb) throw new ApiError(Err.BadRequest, 'No image');
    const jpeg = await this.#client.downloadAsBuffer(thumb);
    let img;
    try {
      img = renderPreview(jpeg, size);
    } catch {
      throw new ApiError(Err.BadRequest, 'Cannot read image');
    }
    const key = newSessionId();
    const rows = encodeRows(img.idx, size, { split: true });
    logVariants(img.idx, size, rows);
    // TEMPORARY A/B: alternate the page size so both are measured under the same radio conditions.
    const pageBytes = ++this.#previewCount % 2 === 1 ? 6500 : PREVIEW_PAGE_BYTES;
    const pages = pageRows(rows, pageBytes - 100);
    console.log(`preview A/B: #${this.#previewCount} page=${pageBytes} pages=${pages.length}`);
    this.#preview = { key, pages };
    return { k: key, w: img.w, h: img.h, ...page(pages, 0) };
  }

  previewPage(key: string, o: number): PreviewPageRes {
    const p = this.#preview;
    if (!p || p.key !== key || o >= p.pages.length) throw new ApiError(Err.BadRequest, 'Preview expired');
    return page(p.pages, o);
  }

  /**
   * Originals of same-chat replies: from the page itself, the rest in one
   * request. Replies are decoration, so a failed lookup keeps the page.
   */
  async #replyTargets(peer: Peer, msgs: readonly Message[]): Promise<Map<number, Message | null>> {
    const found = new Map<number, Message | null>(msgs.map((m) => [m.id, m]));
    const missing = [...new Set(msgs.map(replyTargetId))].filter((id): id is number => id !== null && !found.has(id));
    if (missing.length > 0) {
      try {
        const got = await this.#client.getMessages(peer, missing);
        missing.forEach((id, i) => found.set(id, got[i] ?? null));
      } catch {
        // shown without the original
      }
    }
    return found;
  }

  /** Switches the cached list to folder `f` (from the top); returns its title. */
  async #select(f: number): Promise<string> {
    let filter: FolderFilter | undefined;
    if (f !== Folder.All && f !== Folder.Archive) {
      if (!this.#filters?.has(f)) await this.folders();
      filter = this.#filters?.get(f);
      if (!filter) f = Folder.All; // deleted meanwhile
    }
    this.#folder = f;
    this.#dialogs = [];
    this.#done = false;
    // A folder is filtered from the whole chat list on our side: big chunks
    // keep a small folder down to a few requests.
    this.#iter = this.#client
      .iterDialogs(
        filter
          ? { folder: filter as tl.RawDialogFilter, chunkSize: 100 }
          : { archived: f === Folder.Archive ? 'only' : 'exclude', chunkSize: 20 },
      )
      [Symbol.asyncIterator]();
    return filter ? folderTitle(filter) : f === Folder.Archive ? ARCHIVE_TITLE : ALL_TITLE;
  }

  async #fill(count: number): Promise<void> {
    this.#iter ??= this.#client.iterDialogs({ chunkSize: 20 })[Symbol.asyncIterator]();
    const target = Math.min(count, MAX_CACHED_DIALOGS);
    while (!this.#done && this.#dialogs.length < target) {
      const r = await this.#iter.next();
      if (r.done) {
        this.#done = true;
        break;
      }
      this.#dialogs.push(r.value);
      this.#peers.set(String(r.value.peer.id), r.value.peer);
    }
  }

  /** Peers come from the chat lists; after a proxy restart, page through the current one to find it. */
  async #peer(chatId: string): Promise<Peer> {
    let peer = this.#peers.get(chatId);
    while (!peer && !this.#done && this.#dialogs.length < MAX_CACHED_DIALOGS) {
      await this.#fill(this.#dialogs.length + 20);
      peer = this.#peers.get(chatId);
    }
    if (!peer) throw new ApiError(Err.BadRequest, 'Unknown chat');
    return peer;
  }
}
