# Telegarm

A minimal Telegram client for Garmin watches, built for the Forerunner 55
(128 KB of app memory, 8-colour round screen, five buttons). A thin Monkey C
app on the watch talks to a TypeScript proxy that speaks MTProto and squeezes
everything into tiny, pre-formatted JSON.

```
┌─────────────────┐       ┌─────────────────┐       ┌─────────────────┐       ┌──────────┐
│      Watch      │  BLE  │      Phone      │ HTTPS │      Proxy      │MTProto│ Telegram │
│   apps/watch    │──────▶│ Garmin Connect  │──────▶│   apps/proxy    │──────▶│   API    │
│   (Monkey C)    │       │  relays HTTP    │       │  (Node + TS)    │       │          │
└─────────────────┘       └─────────────────┘       └─────────────────┘       └──────────┘
```

**Status:** on the real watch: login (QR, phone + code, 2FA), folders and
an own chat list, reading chats with emoji, reactions and replies, automatic
refresh, message selection, and dithered image previews (photos, video/GIF
thumbnails, stickers) from the message action menu. Sending is next. See
[docs/roadmap.md](docs/roadmap.md).

| Doc | For |
|---|---|
| [docs/architecture.md](docs/architecture.md) | How it works: protocol, auth, proxy and watch modules, emoji, memory budgets, deployment |
| [docs/roadmap.md](docs/roadmap.md) | What is done, what is next, known gaps |
| [CLAUDE.md](CLAUDE.md) | Working notes for coding agents (commands, gotchas) |

## Repository

| Path | What |
|---|---|
| `apps/proxy` | Hono + mtcute proxy; runs `.ts` directly on Node ≥ 24 |
| `apps/watch` | Connect IQ watch app (Monkey C) |
| `apps/emoji-lab` | Dev app rendering the real chat view with canned data |
| `packages/protocol` | Wire protocol shared by both sides; generates `Protocol.mc` |
| `tools` | Connect IQ build wrapper, emoji and image-preview font generators, key generation |

## Setup

```sh
pnpm install
cp .env.example .env
pnpm keys                # paste CLIENT_KEY / TOKEN_KEY into .env
# fill TG_API_ID / TG_API_HASH from https://my.telegram.org
```

### Proxy

```sh
pnpm proxy:dev           # http://localhost:8080, reloads on change
pnpm proxy:cli qr        # log in from the terminal, then browse chats
pnpm proxy:cli phone     # ... or by phone + code
pnpm proxy:cli resume <token>
pnpm test && pnpm typecheck
```

Deploy on the server (any arch; the image is built there):

```sh
git clone https://github.com/illya4git/telegarm.git && cd telegarm
# create .env (TG_API_ID, TG_API_HASH, CLIENT_KEY, TOKEN_KEY)
# optional compose.override.yaml to join your reverse-proxy network
docker compose up -d --build
```

The container listens on 8080 and expects a TLS reverse proxy in front (real
watches need HTTPS with a publicly trusted certificate). Set `CLIENT_IP_HEADER`
to the header carrying the client IP (default `cf-connecting-ip`); behind
Cloudflare, exempt the host from bot challenges, which Garmin Connect cannot
solve. Update with `git pull && docker compose up -d --build`.

### Watch

Requires the Connect IQ SDK and a developer key (from the VS Code
`monkeyC.developerKeyPath` setting, or `CIQ_DEV_KEY`).

```sh
pnpm watch:build         # codegen + properties from .env + bin/telegarm.prg
pnpm watch:sim           # build and run in the simulator
pnpm --filter @telegarm/watch package   # store-safe .iq with no secrets baked in
```

Set `WATCH_PROXY_URL` in `.env` before building (`http://127.0.0.1:8080` for
the simulator with "Use Device HTTPS Requirements" off; the real watch needs
HTTPS). Sideload `apps/watch/bin/telegarm.prg` into `GARMIN/APPS/` over USB.
Proxy URL, client key, phone and 2FA password can also be changed in Garmin
Connect → device → Connect IQ apps → Telegarm → Settings. Anything baked from
`.env` can be extracted from the `.prg`, so do not share personal builds.

### Using the watch app

- **Sign in:** QR (scan in Telegram → Settings → Devices) or phone + code,
  then the 2FA password if set. Saved values from settings can be picked
  instead of typing.
- **Text entry:** UP/DOWN change the highlighted character (starts empty),
  START keeps it (START on an empty slot submits), BACK deletes, hold UP
  switches abc / ABC / 123 / #+= / абв / АБВ.
- **Chats:** pick a chat; UP/DOWN scroll (UP at the top loads older
  messages), START reloads, BACK returns to the list. "Account" at the end of
  the list logs out.

## Changing things

- **Protocol:** edit `packages/protocol/src/index.ts`, run `pnpm gen` (the
  watch build does it too), bump `PROTOCOL_VERSION` on breaking changes.
- **Emoji fonts:** `pnpm emoji` regenerates the fonts and the proxy's map;
  rebuild and deploy proxy and watch together.
- Emoji glyphs are derived from [Noto Emoji](https://github.com/googlefonts/noto-emoji)
  (SIL Open Font License, see `apps/watch/resources/emoji/OFL.txt`).
