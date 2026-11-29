# Roadmap

Status as of 2026-11-29. The proxy is deployed as a Docker container; the
watch app is sideloaded on a Forerunner 55.

## Done

**Foundation**
- pnpm monorepo: proxy (TS), watch (Monkey C), shared protocol with code
  generation for the watch.
- Proxy Docker image built on the target host (works without BuildKit);
  nothing persisted on disk.

**Authentication** (verified on the real watch)
- QR login, phone + code login, 2FA password.
- Phone number and password from app settings (baked from `.env` or set in
  Garmin Connect) or typed on the watch (old-phone style entry).
- Sealed Telegram token stored on the watch, resumed on every start;
  transparent re-login when the proxy session expired; logout.

**Reading**
- Folders: folder list (All chats, Telegram folders, Archive) behind BACK;
  the last folder opens on start.
- Own chat list view: emoji and notes in titles and previews, unread badges
  (muted outlined), focused row centred, more rows load while scrolling.
- Chat history: newest first, older on scroll-up, wide text column for the
  round screen, curved scrollbar, newest message stops fully visible.
- Media and service messages as tags (`[photo]`, `[voice 0:12]`, `[fwd]`, …)
  drawn in yellow.
- Emoji in message bodies from 31 on-demand bitmap font pages.
- Reactions under each message as pills (counts, own reactions filled).
- Message selection (START, UP/DOWN, START = action menu) and automatic
  refresh of the open chat every 10 s.
- Image previews from the action menu: photos, video/GIF thumbnails,
  stickers (whole, on black) and link previews, dithered to the 8-colour
  screen on the proxy, sent over the JSON channel (no third party sees
  them), drawn progressively.
- Replies: one-line quote of the original (sender + excerpt) above the body.
- Chat view stays within the watchdog and heap limits (chunked wrapping,
  visible-only drawing, free-heap guard).

## Next

Planned, roughly in order:

1. **Sending.** Emoji reactions and/or canned replies first (5 buttons make
   free text impractical); later maybe phone-side dictation. Needs new
   protocol routes and a picker UI; actions hang off the message action
   menu.
2. **Explicit "mark as read"** action in a chat. Reading deliberately does
   not send read receipts today.
3. **Voice message transcription** on the proxy, as an action on `[voice]`
   messages.
4. **More users:** 2–3 people sharing the proxy. Works in principle (one shared
   client key, sessions per Telegram account); review `MAX_SESSIONS`, rate
   limits and memory per mtcute client.
5. **Other devices:** backend and tooling are device-agnostic; the UI is
   tuned for the FR55 (208 px round, 5 buttons) and needs per-device layouts.
6. **Connect IQ Store:** sideload only for now, but keep within the store
   rules (`package` already builds an `.iq` without baked secrets).

Explicitly **not** wanted: a background service or polling for notifications.
The phone's own Telegram notifications already reach the watch; the app
should only use resources while on screen.

## Known gaps and tech debt

- **Emoji map versioning:** the proxy and watch must be built from the same
  `emoji-map.json`, but nothing checks it. Regenerating the fonts (`pnpm
  emoji`) without bumping `PROTOCOL_VERSION` would make an old watch show
  wrong emoji. Consider a map hash in the protocol version check.
- **Few real-device memory figures:** the app has ~63 KB free when an image
  preview starts and ~33 KB while it loads (FR55); other heap numbers come
  from the simulator (long chats, many emoji pages are unmeasured).
- **Debug output:** `Api.mc` prints one `[api]` line per response (path,
  status, error code; never content or secrets). On a sideloaded app it goes
  to `GARMIN/APPS/LOGS/TELEGARM.TXT` only if that file exists. Consider
  gating it for release builds.
- **Chat list limits:** 80 chats per folder (heap), first page reloaded on
  every return from a chat (fresh unread counts, one request each time). A
  small folder in a big account costs several requests on first open (the
  proxy filters the whole chat list).
- **Sender names are plain:** names in chat headers and replies show emoji
  as `*` (drawn with the system font); could use `Rich` like titles.
- **Polling cost:** one `/m` request every 10 s while a chat is open (the
  chat list does not poll); tune `POLL_MS` if battery suffers.
- **Image preview speed:** limited by Bluetooth throughput (~1.2–2 KB/s
  through the phone): a busy photo takes ~24–33 s, a simple one ~10–14 s.
  Less data would need lower quality (e.g. calmer dithering with fewer
  colours per area, or 2-pixel-wide cells); kept at full quality for now.
- **Animated/video stickers** without a Telegram thumbnail get no preview
  (rendering a TGS/WebM frame on the proxy would need a Lottie/video decoder).
- **No automated watch tests;** the `emoji-lab` app is built by hand (see
  `CLAUDE.md`).
- **Emoji glyph quality:** some detailed emoji become solid blobs at 1 bit
  per pixel; the render threshold in `build-font.ts` could be tuned per glyph.
