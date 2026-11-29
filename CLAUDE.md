# Telegarm: notes for coding agents

Minimal Telegram client for the Garmin Forerunner 55: Monkey C watch app +
TypeScript MTProto proxy. Read `docs/architecture.md` (how it works) and
`docs/roadmap.md` (what is done, what is next) before changing anything.

## Working agreements

- Commit or push only when asked. Commit messages end with the
  `Co-Authored-By` line.
- Do not add infrastructure that was not asked for (tunnels, extra services,
  CI). Deployment is: git pull on the server, `docker compose up -d --build`.
- Never read, print or commit `.env` (it holds the Telegram API hash, client
  key and token key). Edit single lines with sed if a value must change.
- `compose.override.yaml` is server-local and git-ignored.
- When the protocol or the emoji map changes, the proxy and the watch must be
  deployed together; say so in the summary.

## Commands

```sh
pnpm install
pnpm typecheck && pnpm test        # proxy + protocol + tools
pnpm gen                           # protocol constants → apps/watch/source/gen/Protocol.mc
pnpm proxy:dev                     # local proxy on :8080 (reads ../../.env)
pnpm proxy:cli qr|phone|resume     # drive the proxy like the watch does
pnpm watch:build                   # gen + properties from .env + strict build → apps/watch/bin/telegarm.prg
pnpm watch:sim                     # build + run in the simulator
pnpm emoji                         # regenerate emoji fonts + map (downloads inputs once)
pnpm pixel-font                    # regenerate the image preview glyph font
```

Emoji lab (real chat view with canned data, no proxy needed):

```sh
monkeyc -f apps/emoji-lab/monkey.jungle -d fr55 -o apps/emoji-lab/bin/lab.prg -y <developer key>
monkeydo apps/emoji-lab/bin/lab.prg fr55
```

In the lab, START on a selected message shows an image preview from
`node apps/proxy/scripts/lab-preview.ts <photo.jpg>` (port 8099; turn off
"Use Device HTTPS Requirements" in the simulator).

`tools/watch.ts` shows how the Connect IQ SDK and the developer key are
located (or set `CIQ_SDK` / `CIQ_DEV_KEY`). `System.println` output from the
watch app appears on `monkeydo`'s stdout. Running an app in the simulator
replaces whatever was running there.

## Monkey C gotchas (learned the hard way)

- Builds use **strict type checking** (`-l 3`). `String.substring()` returns
  `String?` → cast `as String`; `Dictionary[...]` is untyped → prefer
  `.get()`; local variables cannot be type-annotated; a `while (true)` with
  returns inside fails "not all paths return"; resource ids are
  `Lang.ResourceId`.
- **Watchdog:** one event (e.g. `onUpdate`) may only run a limited number of
  instructions. Avoid per-character loops over long text and anything
  quadratic; split work over a `Timer` (minimum ~50 ms) as `ChatView` does.
- **Heap:** 126.9 KB total. Bitmap fonts cost ~30 B per 14 px glyph; keep
  JSON responses under `PAGE_BYTES`.
- `Communications` code **-1001 = SECURE_CONNECTION_REQUIRED** (simulator
  setting "Use Device HTTPS Requirements"). Local app codes must not collide
  with Connect IQ's negative codes (`Api.NO_URL` = -90001).
- Garmin Connect may drop bodies of non-2xx responses → protocol errors are
  HTTP 200 with `{e, m}`.
- The FR55 screen has ~8 colours and **no greys**: `COLOR_LT_GRAY` renders
  as white on the device (the simulator shows real grey; other greys snap
  to a pure colour too). The palette is exactly black, white, red, green,
  yellow, magenta, cyan `00FFFF` and blue `0000FF`; note `COLOR_BLUE`
  (`00AAFF`) snaps to **cyan**, true blue is `COLOR_DK_BLUE`. Set things
  apart with shape, size or a palette colour.
- `Communications.makeImageRequest` is fetched and converted by **Garmin's
  servers** (and in the simulator needs a Garmin Connect login): never use it
  for private content. Images travel as pixel text over JSON instead.
- An 8-colour `BufferedBitmap` of 208 × 208 costs ~30 KB of heap
  (`new Graphics.BufferedBitmap`; `createBufferedBitmap` is API 4.x).
- Custom bitmap fonts: the resource compiler crops each glyph to its visible
  pixels and rejects empty glyphs; `drawText` placed the top of a 1–2 px
  high glyph 1 px below `y` (see `ImageView.GLYPH_DY`).
- Interpreted code on the FR55 is ~100× slower than in the simulator (~1 ms
  per loop step with a draw call): replace per-pixel loops with native calls
  (fonts, fills) and measure on the device (`System.println` goes to
  `GARMIN/APPS/LOGS/<APP>.TXT` if that file exists).
- `System.getTimer()` counts milliseconds from power-on and wraps after ~24.8
  days, so it can be negative on a watch that has been on for weeks: only
  compare differences, never against an initial 0.
- System fonts and `Menu2` cannot draw Private Use Area glyphs or colours:
  anything shown in a menu must be plain text from the proxy.
- A `Menu2` with a String title uses a huge font; use `MenuTitle`.
- Every screen uses `switchToView`; delegates hold the `Flow` but the `Flow`
  never holds delegates (Monkey C is reference-counted: avoid cycles).

## Proxy gotchas

- Node runs `.ts` directly (type stripping): only erasable syntax (no
  `enum`, no constructor parameter properties), imports with `.ts`
  extensions, and no TypeScript inside `node_modules` (workspace packages are
  symlinked, which is fine).
- mtcute: only `MemoryStorage` (its SQLite storage needs a native module that
  is deliberately not built); `RpcError` is not exported from the package
  root, so errors are matched structurally (`errors.ts`).
- The Dockerfile must also build without BuildKit (legacy builder): no
  `COPY --chmod`, no `# syntax` line. File modes are fixed with a `RUN
  chmod`, so a checkout made with a strict umask still works.
