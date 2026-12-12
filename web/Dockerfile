# Built for linux/arm64. All stages use the same pinned Node image so the
# native better-sqlite3 module matches the runtime.
ARG NODE_IMAGE=docker.io/library/node:26.15.0-bookworm-slim@sha256:a0e1c1ed992a6d4cd095b532032e594cc2f8429fafc572762afcc6e30194ada0

FROM ${NODE_IMAGE} AS deps
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
RUN npm install --global pnpm@12.28.0
WORKDIR /app
# Compile better-sqlite3 locally instead of downloading a prebuilt binary.
ENV npm_config_build_from_source=true
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY packages/contract/package.json ./packages/contract/package.json
RUN pnpm install --frozen-lockfile --prod --filter @hem/server

FROM deps AS web
RUN CI=true pnpm install --frozen-lockfile
COPY packages/contract/ ./packages/contract/
COPY apps/web/ ./apps/web/
RUN pnpm build

FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    HERMES_HEALTH_DB_PATH=/data/hem.sqlite
WORKDIR /app
COPY --from=deps /app/node_modules/ ./node_modules/
COPY --from=deps /app/apps/server/node_modules/ ./apps/server/node_modules/
COPY apps/server/package.json ./apps/server/
COPY apps/server/src/ ./apps/server/src/
COPY packages/contract/ ./packages/contract/
COPY --from=web /app/apps/web/dist/ ./apps/web/dist/
RUN install -d -o node -g node -m 0700 /data
USER node
EXPOSE 3000
WORKDIR /app/apps/server
CMD ["node", "src/server.ts"]
