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
- Chat list with unread counts and previews, paged (10 per page, max 40).
- Chat history: newest first, older on scroll-up, wide text column for the
  round screen, curved scrollbar, newest message stops fully visible.
- Media and service messages as tags (`[photo]`, `[voice 0:12]`, `[fwd]`, …)
  drawn in yellow.
- Emoji in message bodies from 31 on-demand bitmap font pages.
- Reactions under each message as pills (counts, own reactions filled).
- Replies: one-line quote of the original (sender + excerpt) above the body.
- Chat view stays within the watchdog and heap limits (chunked wrapping,
  visible-only drawing, free-heap guard).

## Next

Planned, roughly in order:

1. **Sending.** Emoji reactions and/or canned replies first (5 buttons make
   free text impractical); later maybe phone-side dictation. Needs new
   protocol routes and a picker UI.
2. **Explicit "mark as read"** action in a chat. Reading deliberately does
   not send read receipts today.
3. **Emoji in the chat list.** Titles and previews go through the system
   `Menu2`, which cannot draw custom fonts, so they show `*`. Needs an own
   list view (which could also show unread badges and fit the round screen
   better).
4. **Media preview on demand:** a single dithered frame of a photo, video or
   GIF, rendered by the proxy for the 8-colour screen.
5. **Voice message transcription** on the proxy, as an action on `[voice]`
   messages.
6. **More users:** 2–3 people sharing the proxy. Works in principle (one shared
   client key, sessions per Telegram account); review `MAX_SESSIONS`, rate
   limits and memory per mtcute client.
7. **Other devices:** backend and tooling are device-agnostic; the UI is
   tuned for the FR55 (208 px round, 5 buttons) and needs per-device layouts.
8. **Connect IQ Store:** sideload only for now, but keep within the store
   rules (`package` already builds an `.iq` without baked secrets).

Explicitly **not** wanted: a background service or polling for notifications.
The phone's own Telegram notifications already reach the watch; the app
should only use resources while on screen.

## Known gaps and tech debt

- **Emoji map versioning:** the proxy and watch must be built from the same
  `emoji-map.json`, but nothing checks it. Regenerating the fonts (`pnpm
  emoji`) without bumping `PROTOCOL_VERSION` would make an old watch show
  wrong emoji. Consider a map hash in the protocol version check.
- **No real-device memory figures:** heap numbers come from the simulator;
  measure peak usage on the FR55 (long chats, many emoji pages).
- **Debug output:** `Api.mc` prints one `[api]` line per response (no
  secrets). Fine for sideloading; consider gating it for release builds.
- **Chat list limits:** 40 chats, first page reloaded on every return from
  a chat (fresh unread counts, but one request each time).
- **No live updates:** the chat view refreshes only on START.
- **No automated watch tests;** the `emoji-lab` app is built by hand (see
  `CLAUDE.md`).
- **Emoji glyph quality:** some detailed emoji become solid blobs at 1 bit
  per pixel; the render threshold in `build-font.ts` could be tuned per glyph.
