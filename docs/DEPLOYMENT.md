# Twiggy Genie — Production Deployment Guide

> Do **not** apply remote migrations or deploy without explicit developer approval.

## Render + Vercel handoff

`render.yaml` builds the backend from `docker/backend.Dockerfile` and deliberately leaves secrets
and public URLs as dashboard-provided values. Set `FRONTEND_URL` to the exact primary Vercel origin and
`PUBLIC_BACKEND_URL` to the final Render HTTPS origin; both are required for REST CORS, MCP
Host/Origin validation, and browser SSE. Set `MULTI_RESTAURANT_CART=true` only when the
forward-only multi-restaurant migration has already been applied.

For an approved Vercel preview, set `ADDITIONAL_ALLOWED_ORIGINS` on Render to the exact preview
origin (or a comma-separated list of exact origins). Entries are normalized, and wildcards, paths,
and malformed URLs are rejected. This allowlist applies only to REST endpoints; `/mcp` keeps its
separate `MCP_ALLOWED_ORIGINS` and Host validation policy. Do not replace `FRONTEND_URL` with a
preview origin, and never use a wildcard such as `*.vercel.app`.

`vercel.json` builds the shared package before Vite and rewrites client routes to the SPA entry.
Set only public build-time values in Vercel: `VITE_API_BASE_URL`, `VITE_SUPABASE_URL`, and
`VITE_SUPABASE_PUBLISHABLE_KEY`. Do not add server or AI secrets to Vercel.

## Architecture

- **Frontend (`@twiggy/web`):** Vercel (static Vite SPA build)
- **Backend & MCP (`@twiggy/server`):** Render (Node.js 22 / Express 5 / Streamable HTTP `/mcp` + SSE `/api/chat`, `/api/orders/:id/events`)
- **Database & Auth:** Supabase Cloud (PostgreSQL 17, Auth, RLS)

## Environment Variables (Names Only — Never Commit Values)

### Frontend (Vercel)

- `VITE_API_BASE_URL` (e.g. `https://<render-backend-domain>`)
- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_PUBLISHABLE_KEY`

> Never put `SUPABASE_SECRET_KEY`, `GEMINI_API_KEY`, or `GROQ_API_KEY` in Vercel/frontend env vars.

### Backend (Render)

- `NODE_ENV=production`
- `HOST=0.0.0.0`
- `PORT=4000` (or Render-injected `$PORT`)
- `LOG_LEVEL=info`
- `FRONTEND_URL=https://<vercel-frontend-domain>`
- `ADDITIONAL_ALLOWED_ORIGINS=https://<approved-vercel-preview-domain>` _(optional REST preview access only)_
- `PUBLIC_BACKEND_URL=https://<render-backend-domain>`
- `MCP_ALLOWED_HOSTS=<render-backend-domain>`
- `MCP_ALLOWED_ORIGINS=https://<vercel-frontend-domain>,https://<render-backend-domain>`
- `SUPABASE_URL`
- `SUPABASE_PUBLISHABLE_KEY`
- `SUPABASE_SECRET_KEY` _(server-only)_
- `GEMINI_API_KEY` _(server-only)_
- `GEMINI_MODEL=gemini-3.5-flash-lite`
- `GROQ_API_KEY` _(optional fallback, server-only)_
- `GROQ_MODEL=openai/gpt-oss-20b` _(optional fallback)_
- `AI_PRIMARY_PROVIDER=gemini`
- `AI_FALLBACK_PROVIDER=groq`
- `MULTI_RESTAURANT_CART=false` _(flip to `true` only AFTER Migration 6 is applied and verified)_
- `CONFIRMATION_TTL_SECONDS=300`
- `HIGH_VALUE_ORDER_THRESHOLD=2000`
- `ORDER_SIM_MODE=normal` _(or `demo` with `ORDER_SIM_TIME_MULTIPLIER` for accelerated demo)_

## Build & Start Commands

- **Shared + Backend build:** `npm ci && npm run build --workspace=@twiggy/shared && npm run build --workspace=@twiggy/server`
- **Backend start:** `node apps/server/dist/index.js`
- **Backend health check:** `GET /health` (liveness, HTTP `200`)
- **Backend readiness check:** `GET /ready` (Supabase Auth + DB + AI config)
- **Frontend build:** `npm ci && npm run build --workspace=@twiggy/shared && npm run build --workspace=@twiggy/web`
- **Frontend output dir:** `apps/web/dist`

## Safe Deployment & Migration Sequence

1. Verify all 3 GitHub Actions workflows (`CI`, `Docker Validation`, `Database Validation`) are green on the release commit.
2. Take/verify a Supabase Cloud database backup point before schema changes.
3. With explicit developer approval, inspect and apply pending Migration 6:
   ```bash
   npx supabase migration list --remote
   npx supabase migration up --remote
   ```
4. Confirm `public.checkout_groups`, `orders.checkout_group_id`, nullable `carts.restaurant_id`, and `public.place_multi_order_atomic` exist and RLS is enabled.
5. Deploy Render backend with `MULTI_RESTAURANT_CART=false` first, verify `/health`, `/ready`, and `/mcp` discovery.
6. Flip `MULTI_RESTAURANT_CART=true` on Render, redeploy/restart, and smoke-test a 2-restaurant cart & grouped checkout using a disposable eval account.
7. Deploy Vercel frontend with `VITE_API_BASE_URL` pointing to Render and configure Supabase Cloud Auth settings:
   - **Site URL:** `https://twiggy-genie-omega-puce.vercel.app`
   - **Redirect URLs:**
     - `https://twiggy-genie-omega-puce.vercel.app/auth/callback`
     - `https://twiggy-genie-omega-puce.vercel.app/reset-password`
     - `https://twiggy-genie-omega-puce.vercel.app/**`
     - `http://localhost:5173/**`
     - `http://127.0.0.1:5173/**`
   - **Confirm email:** **ON** (preserves mandatory verification on both frontend and backend `403 EMAIL_NOT_VERIFIED`).
   - **SMTP:** Preserve existing **Brevo Custom SMTP** configuration.
8. Verify HTTPS microphone access for Genie Live and real email verification link delivery on the deployed Vercel origin.

## Rollback Plan

- **Runtime rollback (instant, zero data loss):** Set `MULTI_RESTAURANT_CART=false` on Render and restart — existing single-restaurant checkout (`place_order_atomic`) and all historical orders remain intact.
- **App rollback:** Before release, record the live Render and Vercel deployment IDs and SHAs. Restore that tested pair if the release fails. Verify auth, CORS, MCP and checkout against the restored pair. Keep applied database migrations and customer data intact.
- **Schema safety:** Migration 6 is forward-only and non-destructive (no tables dropped, no existing orders deleted); never run `supabase db reset` on Supabase Cloud.
