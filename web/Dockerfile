# Built for linux/arm64. SQLite comes from Node's built-in node:sqlite, so no
# native modules are compiled.
ARG NODE_IMAGE=docker.io/library/node:26.15.0-bookworm-slim@sha256:a0e1c1ed992a6d4cd095b532032e594cc2f8429fafc572762afcc6e30194ada0

FROM ${NODE_IMAGE} AS deps
RUN npm install --global pnpm@12.28.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --prod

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
RUN install -d -o node -g node -m 0700 /data
USER node
EXPOSE 3000
CMD ["node", "src/server/server.ts"]
