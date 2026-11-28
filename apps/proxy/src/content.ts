import type { Dialog, Message, Peer, TelegramClient } from '@mtcute/node';
import {
  Err,
  Flag,
  PAGE_BYTES,
  type ChatRow,
  type ChatsRes,
  type HistoryRes,
  type MsgRow,
} from '@telegarm/protocol';
import { ApiError } from './errors.ts';
import {
  messageText,
  oneLine,
  reactionsText,
  takeWithinBudget,
  truncate,
  type MediaLike,
} from './text.ts';

const MAX_CACHED_DIALOGS = 300;
const TITLE_MAX = 40;
const PREVIEW_MAX = 60;
const SENDER_MAX = 32;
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

export function msgRow(m: Message): MsgRow {
  const row: MsgRow = [
    m.id,
    m.isOutgoing ? '' : truncate(oneLine(m.sender.displayName), SENDER_MAX),
    truncate(bodyOf(m, true), BODY_MAX),
    Math.floor(m.date.getTime() / 1000),
    m.isOutgoing ? Flag.Out : 0,
  ];
  const reactions = reactionsOf(m);
  if (reactions) row.push(reactions);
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
    const rows = msgs.map((m) => msgRow(m)); // newest → oldest
    const page = takeWithinBudget(rows, BUDGET);
    const oldest = page.at(-1);
    const more = page.length < rows.length || msgs.length === n;
    page.reverse();
    return more && oldest ? { m: page, nx: oldest[0] } : { m: page };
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
