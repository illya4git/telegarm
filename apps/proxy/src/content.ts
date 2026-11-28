import type { Dialog, Message, Peer, TelegramClient } from '@mtcute/node';
import {
  Err,
  Flag,
  PAGE_BYTES,
  type ChatRow,
  type ChatsRes,
  type HistoryRes,
  type MsgRow,
  type ReplyRef,
} from '@telegarm/protocol';
import { ApiError } from './errors.ts';
import {
  clean,
  markTag,
  mediaTag,
  messageText,
  oneLine,
  reactionsText,
  replyExcerpt,
  takeWithinBudget,
  truncate,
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

const isGroup = (p: Peer) => p.type === 'chat' && p.chatType !== 'channel';

/** `rich`: emoji as font code points (history); plain: placeholders (menu previews). */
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

export function chatRow(d: Dialog): ChatRow {
  const peer = d.peer;
  const title = peer.type === 'user' && peer.isSelf ? 'Saved Messages' : oneLine(peer.displayName);
  const last = d.lastMessage;
  let preview = '';
  if (last) {
    const who = last.isOutgoing
      ? 'You: '
      : isGroup(peer) && last.sender.type === 'user'
        ? `${oneLine(last.sender.firstName)}: `
        : '';
    preview = truncate(oneLine(who + bodyOf(last, false)), PREVIEW_MAX);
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
    m.isOutgoing ? Flag.Out : 0,
  ];
  const reactions = reactionsOf(m);
  if (reactions || reply) row.push(reactions);
  if (reply) row.push(reply);
  return row;
}

/**
 * Read-only view of the account: chat list and history, paged and squeezed
 * into watch-sized JSON. Dialogs are cached per proxy session so paging is
 * cheap and history can reuse the peers (with access hashes) seen in the list.
 */
export class ChatBrowser {
  readonly #client: TelegramClient;
  #dialogs: Dialog[] = [];
  #iter: AsyncIterator<Dialog> | undefined;
  #done = false;
  readonly #peers = new Map<string, Peer>();

  constructor(client: TelegramClient) {
    this.#client = client;
  }

  /** `o` = 0 reloads the list from the top (fresh unread counts). */
  async chats(o: number, n: number): Promise<ChatsRes> {
    if (o === 0) this.#reset();
    await this.#fill(o + n);
    const page = takeWithinBudget(this.#dialogs.slice(o, o + n).map(chatRow), BUDGET);
    const next = o + page.length;
    const more = next < this.#dialogs.length || (!this.#done && this.#dialogs.length < MAX_CACHED_DIALOGS);
    return more ? { c: page, nx: next } : { c: page };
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

  #reset(): void {
    this.#dialogs = [];
    this.#iter = undefined;
    this.#done = false;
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

  /** Peers come from the chat list; after a proxy restart, page through it to find one. */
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
