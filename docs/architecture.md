# Architecture

Telegarm is a Telegram client for Garmin watches with very little memory (the
Forerunner 55 gives a watch app 128 KB of heap, an 8-colour 208×208 round
screen and five buttons). The design principle is therefore: **the proxy does
the work, the watch only draws.**

```
┌─────────────────┐       ┌─────────────────┐       ┌─────────────────┐       ┌──────────┐
│      Watch      │  BLE  │      Phone      │ HTTPS │      Proxy      │MTProto│ Telegram │
│   apps/watch    │──────▶│ Garmin Connect  │──────▶│   apps/proxy    │──────▶│   API    │
│   (Monkey C)    │       │  relays HTTP    │       │  (Node + TS)    │       │          │
└─────────────────┘       └─────────────────┘       └─────────────────┘       └──────────┘
   draws rows                                         formats rows
```

The watch can only talk HTTP(S) through the phone's Garmin Connect app
(`Communications.makeWebRequest`), JSON in and out. The proxy keeps one
Telegram client per watch session and turns Telegram's data into small,
already-formatted rows.

## Repository layout

| Path | What |
|---|---|
| `apps/proxy` | Node 24 + TypeScript proxy (Hono HTTP server, mtcute MTProto client). Runs `.ts` directly via Node's type stripping, no build step. |
| `apps/watch` | Connect IQ watch app in Monkey C (target `fr55`, API 3.4). |
| `apps/emoji-lab` | Dev-only Connect IQ app: renders the real watch chat view with canned messages (no proxy/login needed). |
| `packages/protocol` | The wire contract: routes, field names, state/error codes, zod request schemas, emoji constants. Generates `apps/watch/source/gen/Protocol.mc`. |
| `tools/watch.ts` | Cross-platform wrapper around the Connect IQ SDK (build / sim / store package). |
| `tools/emoji/build-font.ts` | Generates the watch's emoji bitmap fonts and the proxy's emoji map. |
| `tools/gen-keys.ts`, `tools/make-icon.ts` | Secret generation; launcher icon. |
| `compose.yaml`, `apps/proxy/Dockerfile` | Deployment of the proxy (built on the server). |

## The protocol (`packages/protocol`)

Single source of truth for both sides. `src/index.ts` is imported by the proxy;
`scripts/gen-mc.ts` emits the same constants as the Monkey C module `Proto`
(`pnpm gen`, also run by every watch build). Never hard-code a route, state or
error code on the watch.

Conventions:

- **All calls are `POST`, JSON in and out, keys of 1–2 chars** (`st`, `sid`, `e`,
  `m`, …). The watch parses responses into Dictionaries on a 128 KB heap; every
  byte counts.
- **Lists are arrays of arrays**, not objects: `ChatRow = [id, title, unread,
  preview, flags]`, `MsgRow = [id, from, text, unixTime, flags, reactions?,
  reply?]` (optional trailing fields are omitted when empty, so adding one is
  backward compatible).
- **Responses are capped at ~3.5 KB** (`PAGE_BYTES`); the proxy stops adding
  rows when the budget is reached (`takeWithinBudget`) and returns a cursor.
- **Protocol errors are HTTP 200 with `{e, m, w?}`.** Garmin Connect drops the
  body of non-2xx responses on some phones, and the watch must tell "token
  revoked" from "bad client key". The semantic status is in the `X-TG-Error`
  response header (for logs).
- **Headers:** `X-TG-Client` (client key), `X-TG-Session` (proxy session id),
  `X-TG-Proto` (protocol version; a mismatch yields `Err.Version`).

| Route | Body | Returns |
|---|---|---|
| `/s` | – | `{sid, st}` new proxy session |
| `/s/resume` | `{t}` sealed token | `{sid, st: Ready, me}` |
| `/s/close` | – | `{}` |
| `/a/qr` | `{v?}` known QR version | `{st, v, n?, r?}` QR matrix only when `v` changed |
| `/a/phone` | `{p}` | `{st: CodeWait, ty, l}` |
| `/a/code` | `{c}` | `{st}` Ready or PasswordWait (`h` = hint) |
| `/a/pwd` | `{pw}` | `{st: Ready, t, me}` |
| `/a/logout` | – | `{}` (ends the Telegram session) |
| `/f` | – | `{f: FolderRow[]}` All chats, the user's folders, Archive |
| `/c` | `{f, o, n}` folder, offset, count | `{c: ChatRow[], nx?, fi?, t?}` (first page: folder id + title) |
| `/m` | `{c, o?, n}` chat id, older-than id | `{m: MsgRow[] oldest→newest, nx?}` |
| `/p` | `{c, m, s}` chat, message id, size | `{k, w, h, d, nx?}` first page of an image preview |
| `/pp` | `{k, o}` preview key, offset | `{d, nx?}` further pixel text |

Breaking changes: bump `PROTOCOL_VERSION`.

## Authentication and secrets

Three layers:

1. **Client key** (`CLIENT_KEY`): one pre-shared key for all watches. It only
   keeps foreign clients from opening sessions. Baked into the watch build as
   the default of the "Client key" app setting.
2. **Proxy session** (`sid`): random 128-bit id, in memory only, idle-expired
   after `SESSION_IDLE_SEC` (default 600 s); least-recently-used session
   evicted at `MAX_SESSIONS`.
3. **Telegram token**: mtcute's session string, sealed with AES-256-GCM
   (`TOKEN_KEY`) and handed to the watch once (`t` in the Ready response). The
   watch keeps it in `Application.Storage` and uses `/s/resume` on every start.

Guarantees: the proxy never writes anything to disk (mtcute `MemoryStorage`,
read-only container); a dump of the watch storage or phone traffic is useless
without `TOKEN_KEY`; rotating `TOKEN_KEY` signs every watch out of the proxy.
Only a Telegram 401 during resume is treated as "token dead" (the watch then
forgets it); transient errors keep the token.

Login flows (`apps/proxy/src/telegram.ts`, state machine `New → QrWait |
CodeWait → [PasswordWait] → Ready`):

- **QR**: the proxy runs `signInQr`, encodes the rotating `tg://login` URL as a
  QR matrix (`qr.ts`, ~33×33 modules ≈ 410 bytes as hex rows), the watch polls
  every 2 s and draws it with filled rectangles at fractional module sizes
  (`QrView.mc`), as large as fits the round screen.
- **Phone + code**, optionally followed by the **2FA password**. Phone and
  password can be typed on the watch or taken from app settings.

## Proxy (`apps/proxy/src`)

| Module | Role |
|---|---|
| `main.ts` | Wiring, server start, graceful shutdown. |
| `config.ts` | Env parsing/validation (zod). See `.env.example`. |
| `http.ts` | Hono routes, middleware (rate limits, version, client key), error mapping, one log line per request. |
| `sessions.ts` | In-memory session map, idle sweep, LRU eviction. |
| `telegram.ts` | `TgSession`: one mtcute client + the auth state machine; delegates content calls. `AuthSession` interface lets tests use a fake. |
| `content.ts` | `ChatBrowser`: folders, the chat list of one folder at a time (cached dialog iterator per session) and history, rows squeezed into the byte budget. |
| `preview.ts` | Image previews: thumbnail choice, scaling, dithering to the watch palette, pixel text encoding. |
| `text.ts` | Everything about turning Telegram content into watch text: emoji codes, tag markers, media tags (`[photo]`, `[voice 0:12]`…), truncation, invisible-char cleanup. |
| `crypto.ts` | Token sealing, constant-time client-key check, session ids. |
| `errors.ts` | `ApiError` and Telegram RPC error mapping (`RpcError` is matched structurally; mtcute does not export it from the package root). |
| `qr.ts`, `ratelimit.ts` | QR matrix encoding; fixed-window per-IP limiter. |
| `../scripts/cli.ts` | Terminal stand-in for the watch: logs in and browses chats through the exact same HTTP calls. |

Text flavours (`text.ts`):

- **Rich** (message bodies, drawn by the app): each emoji becomes one Private
  Use Area character (`EMOJI_FIRST + index`, skin tones and U+FE0F folded);
  proxy notes are wrapped in the invisible markers `Markup.TagOpen` /
  `TagClose` (U+F8F0 / U+F8F1). Private Use Area characters in incoming text
  are stripped so neither can be spoofed.
- **Reactions** (`MsgRow[5]`): rich text like `👍3 ❤ 🔥2` (count shown from 2,
  at most 6 kinds then `+N`, custom emoji as `*`); the user's own
  reactions are wrapped in the tag markers. The watch draws each reaction as
  a pill below the body (outlined; own ones filled green; `+N` as plain text).
- **Replies** (`MsgRow[6]` = `[name, text, flags]`): the original's sender
  and a one-line rich excerpt (48 chars; the quoted part if the reply
  quotes). Originals come from the same page, the rest from one batched
  `getMessages` per page; deleted ones show `[deleted]`, a failed lookup
  drops the reply. Forum topic posts are not treated as replies. The watch
  cuts it to one small line above the body, after a bar in the name's
  colour.
- **Chat list** (`ChatRow` title and preview, `FolderRow` title): rich, one
  line each; previews keep their tag-marked notes (`Mom: [voice 0:12]`).
- **Plain** (sender names in history and replies, file names inside notes):
  emoji become `*`, no markers.

Folders: Telegram folders ("dialog filters", ids ≥ 2) plus `Folder.All` (0)
and `Folder.Archive` (1). A folder is filtered from the whole chat list on
the proxy (mtcute `iterDialogs({ folder })`, chunks of 100); a folder deleted
meanwhile falls back to All, and the first page tells the watch (`fi`).

## Watch (`apps/watch/source`)

| Module | Role |
|---|---|
| `TelegarmApp.mc` | App entry. |
| `Flow.mc` | All screen transitions and the client side of the protocol. Every screen is shown with `switchToView` (stack depth 1); stale responses are dropped via `_step`. |
| `Api.mc` | `makeWebRequest` wrapper, one request in flight; error classification; **transparent re-login** (on `Err.Session` it resumes with the stored token and retries once). Prints one `[api]` debug line per response. |
| `Prefs.mc` | App settings (`proxyUrl`, `clientKey`, `phone`, `password`) and token storage. |
| `ui/StatusView.mc` | Title/message/hint screens (progress, errors with code). |
| `ui/Menus.mc` | `Menu2` helpers; `MenuTitle` draws small titles that fit or wrap to the round screen. |
| `ui/QrView.mc` | QR rendering. |
| `ui/EntryView.mc` | Old-phone style text entry (UP/DOWN cycle a slot that starts empty, START keeps it / submits on empty, hold UP switches abc/ABC/123/#+=/абв/АБВ). |
| `ui/ListView.mc` | Chat and folder lists (see below). |
| `ui/ChatView.mc` | Scrollable chat history (see below). |
| `ui/ImageView.mc` | Image preview: decodes pixel pages into an off-screen bitmap. |
| `ui/Rich.mc` | Measuring and drawing rich text: text runs, emoji from font pages, tag colour. |
| `ui/Ui.mc` | Colours, word wrapping, fitting, time formatting. |
| `gen/Protocol.mc`, `gen/EmojiFonts.mc` | Generated; do not edit. |

Screen flow: stored token → `/s/resume` → chat list of the last folder
(`Prefs.folder`); otherwise login menu → QR or phone → (code) → (password) →
chat list. Chat list → chat view → BACK returns to the same list and focus
and refreshes it in place. BACK on the chat list → folder list (All chats,
folders, Archive, "Account" → Log out); BACK there exits.

### Lists

- **`ListView`** draws rows itself (system `Menu2` cannot draw emoji): the
  focused row stays in the middle on a blue band; each line is fitted to the
  circle's width at its height (`Rich.fit`, cached for the rows on screen);
  unread counts are cyan pills, outlined for muted chats.
- **Paging:** chats load 10 at a time when the focus is 3 rows from the end,
  up to `MAX_CHATS` (80) or while more than 30 KB heap is free. The view
  holds no callbacks into `Flow` (reference cycles); `ListDelegate` asks
  `wantsMore()` after each move.
- **Stale responses:** `Api` drops the response of a request superseded by
  a newer `post()`, and list handlers also check the step and the expected
  array field.

### Chat view

- **Layout:** a text column as wide as the circle allows at ±45 % of the radius
  around the centre (`FULL_BAND`), lines may be clipped by the bezel near the
  top/bottom; scrolling moves half a screen. The scroll limits stop the newest
  (and oldest) message inside the fully visible middle band. Curved scrollbar.
- **History:** opens on the newest page; UP at the top loads older messages
  (`/m` with `o`), keeping the visible position. Older loading stops at
  `MAX_MESSAGES` (45) or below `MIN_FREE_HEAP` (30 KB free).
- **Selection:** START selects the message nearest the centre (blue band);
  UP/DOWN move it one message and centre it, UP at the oldest loads older
  ones; START opens the action menu (`Flow.showActions`, no actions yet),
  BACK returns to free scrolling.
- **Polling:** while the chat screen is shown, `Flow` fetches the newest page
  every 10 s (`POLL_MS`) and `ChatView.mergeNewest` merges it: rows from the
  page's oldest id on are replaced (edits, reactions, deletions), new ones
  appended, older history kept; unchanged messages keep their wrapped lines,
  new/changed ones are wrapped within the budget and take no space until
  then. At the bottom the view follows new messages, otherwise it keeps its
  place; the selection follows its message id. A poll is skipped while
  another history request runs (`_historyReq`); a failed poll is silent.
- **Performance (watchdog):** Connect IQ kills code that runs too long in one
  event. Hence: words are measured once (linear wrapping), messages without
  special chars skip per-character work, each message is wrapped once and
  cached with its header, wrapping runs newest-first in chunks of ~1200 chars
  per redraw continued by a 50 ms timer, layout is per message (not per line),
  and drawing touches only visible lines.

### Image previews

Messages with a photo, a video/GIF/round-video/file thumbnail, a sticker or a
link-preview image carry `Flag.Image`; the action menu then offers "View
image".

- **Proxy** (`preview.ts`): picks the smallest thumbnail covering the screen
  (static stickers: the 512 px sticker itself; animated/video stickers only
  if Telegram gives them a thumbnail). Decodes JPEG (`jpeg-js`) or WebP
  (`@cwasm/webp`, libwebp as WebAssembly; transparency onto black). Places
  it by fit: `cover` (photos, videos) fills the `s` × `s` square and
  centre-crops, `contain` (stickers) shows it whole at 80 % of the width on
  black. Then stretches contrast and boosts saturation a little, dithers to
  `PREVIEW_PALETTE` (the FR55's 8 colours; serpentine Floyd–Steinberg) and
  blacks out everything outside the round screen.
- **Transport:** `ImageCode` rows in the normal JSON channel, made so the
  watch does no per-pixel work (the FR55 needs ~1 ms per interpreted step;
  per-pixel decoding took about a minute per image). Each row is a background
  colour, then per further colour a start column and a run of 6-pixel pattern
  glyphs. Pixels outside the round screen are not sent. A colour's run is
  split at 6+ empty glyphs (less data, few extra calls: ~0.23 ms per glyph vs
  ~1.6 ms per drawText on the FR55). A busy 208 px photo is 33–40k
  characters, a simpler one 10–18k, in pages of up to 6.5 KB
  (`PREVIEW_PAGE_BYTES`) holding whole rows; `/p` returns the first page and
  a key, `/pp` the rest by page number.
- **Speed (FR55, measured):** Bluetooth throughput is the limit, ~1.2–2 KB/s
  depending on the session, so a busy photo takes ~24–33 s from tap to last
  pixel, a simple one ~10–14 s; 6.5 and 8 KB pages were equally fast.
  Drawing (~12 s for a busy photo) runs while later pages download.
- **Watch** (`ImageView`): an 8-colour `BufferedBitmap` (~30 KB at 208 px).
  Per row: one `fillRectangle` with the background, then one `drawText` per
  further colour with the generated `pixels` font (`tools/pixel-font.ts`: 64
  glyphs, one per 6-pixel pattern). Rows are drawn for up to 200 ms per 50 ms
  tick; the screen is redrawn at most every 0.5 s (ticks pause until the
  redraw has run, otherwise back-to-back ticks starve it). At most one page is
  fetched ahead (`Flow.previewNeed`). Before starting, the chat's emoji fonts
  are freed and, if still short of 48 KB, the chat list rows.
- **Glyph font quirks:** the resource compiler crops glyphs to their visible
  pixels and rejects empty ones, so each glyph has a second "marker" row (first
  and last pixel set) that keeps it 6 px wide; it lands on the next image row,
  which that row's background fill always overpaints. `drawText` puts a
  glyph's top row 1 px below `y` (`GLYPH_DY`).
- **Why not `makeImageRequest`:** Garmin Connect has images downloaded and
  converted by Garmin's servers (seen in the proxy log: a Java client on a
  Garmin network fetched the URL), which would show private photos to Garmin;
  it also dropped our colours.

### Emoji

1,927 emoji (all fully-qualified, skin tones folded) rendered from monochrome
Noto Emoji at 14 px, 1 bit per pixel, split into **31 BMFont pages of 64
glyphs** (`apps/watch/resources/emoji`, ~2 KB heap each when loaded). `Rich`
loads a page only when a visible line needs it and keeps at most 6 (LRU). The
generator also writes `packages/protocol/src/emoji-map.json` (sequence key →
index) for the proxy. **Proxy and watch must be built from the same map.**

Measured in the simulator: ~30 B per glyph at 14 px (a single font with all
emoji would cost 56 KB; all including skin tones 115 KB).

### Memory budget (FR55, simulator numbers)

| | Heap |
|---|---|
| Total for a watch app | 126.9 KB usable |
| Chat view, 6 short messages, emoji from 7 pages | ~47 KB used |
| Emoji lab: chat view (14 messages) over a 7-row chat list | ~71 KB used |
| Chat list rows | ~150 B each (80 rows ≈ 12 KB) |
| Image preview | ~30 KB bitmap + up to 2 pages of 3.4 KB while loading |
| Chat view, 45 messages × 480 chars (stress) | ~118 KB used → reason for `MIN_FREE_HEAP` |

## Deployment

- Proxy: built **on the target host** from a git clone; the Dockerfile works
  with and without BuildKit. `compose.yaml` is a bare container (read-only FS,
  tmpfs `/tmp`, 256 MB, 0.5 CPU); host networking (e.g. joining a reverse
  proxy network) lives in an uncommitted `compose.override.yaml`. A TLS
  reverse proxy in front provides HTTPS.
- Watch: `pnpm watch:build` bakes `.env` values into the property defaults
  and produces `apps/watch/bin/telegarm.prg`; sideloaded over USB to
  `GARMIN/APPS/`. `pnpm --filter @telegarm/watch package` builds a store-safe
  `.iq` with no secrets baked in.

## Testing

- Proxy: `pnpm test` (node:test; HTTP routes against a fake session, crypto,
  QR, text compaction, emoji mapping), `pnpm typecheck`.
- Real Telegram: `pnpm proxy:dev` + `pnpm proxy:cli qr|phone|resume`.
- Watch: strict type checking on every build (`-l 3`); visual and
  performance checks in the simulator, either the real app against a local
  proxy or `apps/emoji-lab` with canned data. There are no automated watch
  tests yet.
