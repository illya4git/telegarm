# Telegarm

A minimal Telegram client for Garmin watches (Forerunner 55 first): a thin
Monkey C app on the watch and a TypeScript proxy that speaks MTProto and
compacts everything into tiny JSON.

```
watch (Connect IQ) ──BLE──▶ phone (Garmin Connect) ──HTTPS──▶ Caddy ─▶ proxy ──MTProto──▶ Telegram
```

| Path | What |
|---|---|
| `apps/proxy` | Hono + mtcute proxy. Runs `.ts` directly on Node ≥ 24 (no build step) |
| `apps/watch` | Connect IQ watch app (Monkey C) |
| `packages/protocol` | Wire protocol: zod schemas, constants → generated `Protocol.mc` |
| `tools` | Key generation, cross-platform Connect IQ build/sim wrapper, icon |

## Auth model

1. **Client key**: one shared pre-shared key (`CLIENT_KEY`), baked into the watch app
   as the default of its settings. It only keeps foreign clients from opening a
   proxy session; users are told apart by their Telegram tokens.
2. **Proxy session**: a random id, in memory only, idle-expired
   (`SESSION_IDLE_SEC`). The watch sends it with every call.
3. **Telegram token**: mtcute's session string, sealed with AES-256-GCM
   (`TOKEN_KEY`). It is handed to the watch once and kept in
   `Application.Storage`. `/s/resume` turns it back into a live session. The
   proxy never writes anything to disk, and a dump of the watch storage is
   useless without the proxy's key.

Login: **QR** (rendered on the watch from hex rows; rotates every ~30 s) or
**phone + code**, both optionally followed by the **2FA password**. The phone
number and the password can be typed on the watch with a 5-button wheel, or taken
from app settings (baked from `.env` at build time and/or set in Garmin Connect).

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
pnpm proxy:cli qr        # log in from the terminal (QR shown as text)
pnpm proxy:cli phone     # ... or by phone + code
pnpm proxy:cli resume <token>
pnpm test && pnpm typecheck
```

Deploy (arm64 or amd64), next to an existing Caddy container:

```sh
docker compose up -d --build     # see compose.yaml for the Caddyfile snippet
```

Behind Cloudflare: keep `CLIENT_IP_HEADER=cf-connecting-ip`, and exempt the
host from Bot Fight Mode / JS challenges. Garmin Connect cannot solve them, and
requests would fail with "Bad proxy response".

### Watch

Requires the Connect IQ SDK (SDK Manager) and a developer key (taken from the
VS Code `monkeyC.developerKeyPath` setting, or `CIQ_DEV_KEY`).

```sh
pnpm watch:build         # codegen + properties from .env + bin/telegarm.prg
pnpm watch:sim           # build and run in the simulator
pnpm --filter @telegarm/watch package   # store-safe .iq with no secrets baked in
```

Sideload: copy `apps/watch/bin/telegarm.prg` to `GARMIN/APPS/` on the watch over USB.

In the simulator, the proxy can be `http://localhost:8080` (set
`WATCH_PROXY_URL`). Real devices need HTTPS with a publicly trusted certificate.

Watch controls on entry screens (old-phone style, the text ends with an editable
slot that starts empty): UP/DOWN change the slot's character, START keeps it and
opens a new slot (START on an empty slot submits), BACK clears the slot or deletes
the previous character (cancels when there is no text), hold UP switches the
character set (abc / ABC / 123 / #+= / абв / АБВ).

## Protocol changes

Edit `packages/protocol/src/index.ts`, then `pnpm gen` (the watch build also
runs it). Bump `PROTOCOL_VERSION` on breaking changes: the proxy answers older
or newer watches with `Err.Version`.
