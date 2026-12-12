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
RUN pnpm install --frozen-lockfile --prod

FROM deps AS web
RUN CI=true pnpm install --frozen-lockfile
COPY index.html vite.config.ts tsconfig.base.json ./
COPY src/contract/ ./src/contract/
COPY src/web/ ./src/web/
RUN pnpm build

FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    HERMES_HEALTH_DB_PATH=/data/hem.sqlite
WORKDIR /app
COPY --from=deps /app/node_modules/ ./node_modules/
COPY package.json ./
COPY src/server/ ./src/server/
COPY src/contract/ ./src/contract/
COPY --from=web /app/dist/ ./dist/
RUN install -d -o node -g node -m 0700 /data
USER node
EXPOSE 3000
CMD ["node", "src/server/server.ts"]
