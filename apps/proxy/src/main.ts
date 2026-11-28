import { serve } from '@hono/node-server';
import { loadConfig } from './config.ts';
import { ClientKey, TokenSealer } from './crypto.ts';
import { createApp } from './http.ts';
import { SessionManager } from './sessions.ts';
import { TgSession } from './telegram.ts';

const config = loadConfig();
const sealer = new TokenSealer(config.TOKEN_KEY);
const sessions = new SessionManager({ idleSec: config.SESSION_IDLE_SEC, max: config.MAX_SESSIONS });

const app = createApp({
  clientKey: new ClientKey(config.CLIENT_KEY),
  sealer,
  sessions,
  newTg: () => new TgSession({ config, seal: (s) => sealer.seal(s) }),
  clientIpHeader: config.CLIENT_IP_HEADER,
});

const server = serve({ fetch: app.fetch, hostname: config.HOST, port: config.PORT }, (info) => {
  console.log(`telegarm proxy listening on ${info.address}:${info.port}`);
});

let stopping = false;
async function shutdown(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: closing ${sessions.size} session(s)`);
  server.close();
  await sessions.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
