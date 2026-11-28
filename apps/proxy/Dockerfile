# Build from the repo root:  docker build -f apps/proxy/Dockerfile -t telegarm-proxy .
# Runs TypeScript directly (Node type stripping): no build step, no dist/.
ARG NODE=24-alpine

FROM node:${NODE} AS deps
WORKDIR /app
RUN npm install -g pnpm@12.23.0 --no-fund --no-audit
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/protocol/package.json packages/protocol/
COPY apps/proxy/package.json apps/proxy/
RUN pnpm install --frozen-lockfile --prod --filter @telegarm/proxy...

FROM node:${NODE}
WORKDIR /app
ENV NODE_ENV=production \
    NODE_OPTIONS=--max-old-space-size=128
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/packages/protocol/node_modules ./packages/protocol/node_modules
COPY --from=deps /app/apps/proxy/node_modules ./apps/proxy/node_modules
COPY package.json ./
COPY packages/protocol/package.json packages/protocol/
COPY packages/protocol/src packages/protocol/src
COPY apps/proxy/package.json apps/proxy/
COPY apps/proxy/src apps/proxy/src
# Sources keep the host's file modes; a checkout made with a strict umask would
# leave them unreadable for the `node` user. Make them world-readable (still
# root-owned, and the container runs read-only anyway). A RUN step rather than
# COPY --chmod, which needs BuildKit.
RUN chmod -R a+rX package.json packages/protocol/package.json packages/protocol/src \
    apps/proxy/package.json apps/proxy/src
USER node
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
CMD ["node", "apps/proxy/src/main.ts"]
