# syntax=docker/dockerfile:1

# Pinned Node.js Alpine image matching the repository's verified Node 22.19.0 runtime.
FROM node:22.19.0-alpine AS deps
WORKDIR /app

# Copy all workspace manifests so npm ci validates the root package-lock.json accurately.
COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/

# Install root and workspace dependencies (including root devDependencies such as TypeScript
# and @types/node) explicitly so builds succeed even if NODE_ENV=production is set.
RUN npm ci --include=dev

FROM node:22.19.0-alpine AS builder
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/server ./apps/server

# Build shared package first so @twiggy/server resolves compiled JS and types cleanly.
RUN npm run build --workspace=@twiggy/shared && npm run build --workspace=@twiggy/server

FROM node:22.19.0-alpine AS prod-deps
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/

# Omit devDependencies and root-only tooling; keep @twiggy/shared and @twiggy/server runtime deps.
RUN npm ci --omit=dev --workspace=@twiggy/shared --workspace=@twiggy/server --include-workspace-root=false

FROM node:22.19.0-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4000

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --from=builder --chown=node:node /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder --chown=node:node /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder --chown=node:node /app/apps/server/package.json ./apps/server/package.json
COPY --from=builder --chown=node:node /app/apps/server/dist ./apps/server/dist

USER node

EXPOSE 4000

# Liveness check uses built-in Node fetch (no curl/wget needed in Alpine).
# Uses /health (NOT /ready), since unconfigured shell mode intentionally returns HTTP 503 from /ready.
HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Exec form ensures SIGTERM reaches Node.js directly for graceful shutdown.
CMD ["node", "apps/server/dist/index.js"]
