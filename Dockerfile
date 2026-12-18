# syntax=docker/dockerfile:1

# ---- build the Vue front end ----
FROM node:24.22.3-alpine3.23 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY vite.config.js ./
COPY web ./web
COPY browser-extension/protocol.js ./browser-extension/protocol.js
RUN npm run build

# ---- runtime: zero npm dependencies, official dynamic-linked Node 24 LTS ----
# Alpine's `nodejs` package ships npm-less (no npm/yarn/corepack or node-gyp headers),
# and its `ca-certificates` dependency keeps upstream HTTPS verification. Node.js
# installs its user as UID/GID 1000, so keep that identity for existing gateway-data volumes.
FROM alpine:3.23
RUN apk add --no-cache nodejs \
    && addgroup -g 1000 node \
    && adduser -u 1000 -G node -s /bin/sh -D node
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8765 \
    DATA_DIR=/data
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY --from=build /app/web/dist ./web/dist
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8765
# Anonymous panels answer /api/health with 200. Panel mode protects it with the session
# cookie, so a 401 whose body is { error: { code: "AUTH_REQUIRED" } } is the expected
# login gate. Redirects, any other status and malformed or non-JSON 401 bodies fail.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "const endpoint = 'http://127.0.0.1:' + (process.env.PORT || 8765) + '/api/health'; \
const probe = async () => { \
  const response = await fetch(endpoint, { redirect: 'manual' }); \
  if (response.status === 200) return true; \
  if (response.status !== 401) return false; \
  const body = await response.json().catch(() => null); \
  return Boolean(body && body.error && body.error.code === 'AUTH_REQUIRED'); \
}; \
probe().then((healthy) => process.exit(healthy ? 0 : 1), () => process.exit(1))"
CMD ["node", "server/index.js"]
