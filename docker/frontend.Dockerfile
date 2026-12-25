# syntax=docker/dockerfile:1

FROM node:22.19.0-alpine AS builder
WORKDIR /app

# Copy all workspace manifests so npm ci matches the root package-lock.json.
COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/

# Install root and workspace dependencies (including root devDependencies such as TypeScript
# and @types/node) explicitly so builds succeed even if NODE_ENV=production is set.
RUN npm ci --include=dev

COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/web ./apps/web

# Explicitly approved PUBLIC Vite build-time configuration only.
# Never add SUPABASE_SECRET_KEY, GEMINI_API_KEY, or other backend secrets here.
ARG VITE_API_BASE_URL=http://localhost:4000
ARG VITE_SUPABASE_URL=
ARG VITE_SUPABASE_PUBLISHABLE_KEY=

ENV VITE_API_BASE_URL=${VITE_API_BASE_URL} \
    VITE_SUPABASE_URL=${VITE_SUPABASE_URL} \
    VITE_SUPABASE_PUBLISHABLE_KEY=${VITE_SUPABASE_PUBLISHABLE_KEY}

RUN npm run build --workspace=@twiggy/shared && npm run build --workspace=@twiggy/web

# Unprivileged Nginx runs as non-root user (UID 101) and listens on port 8080.
FROM nginxinc/nginx-unprivileged:1.27-alpine AS runtime

COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html

EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1

CMD ["nginx", "-g", "daemon off;"]
