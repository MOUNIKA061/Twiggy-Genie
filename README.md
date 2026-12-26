# Twiggy Genie

Competition-grade, safety-first AI-powered food ordering platform built as a TypeScript monorepo.

> **Current status:** **Release Candidate (`release/ui-polish`) — Ready for Final CI Validation & Deployment Approval.** Builds on `main` (`47cff23`, Migration 6 applied on Supabase Cloud `Twiggy-Genie`, 3/3 CI workflows green) with consumer UI redesign, multi-restaurant optimistic cart + global Cart drawer, `order.service.ts` 1-restaurant-under-multi-mode fix, hardened add-first dish substitution with final-budget validation & compensating rollback, `React.lazy()` route code splitting (`-23.4%` initial JS chunk), `.gitattributes` LF normalization, and `render.yaml` / `vercel.json` manifests. **Automated suite:** `32/32` files, **`139/139`** tests passed. **Historical live evidence (executed prior to `release/ui-polish` UI edits, not re-run):** `40/40` deterministic engine (`docs/EVALUATION_RESULTS.json`), `24/25` (`96.0%`, `0` violations, `#17 AI_TIMEOUT`) paced live AI eval (`docs/LIVE_EVALUATION_FINAL_RESULTS.json`), and `15/15` live simulated MCP hidden tests. Manual browser/voice checks and Render/Vercel deployments remain pending.

## Technology Stack

- **Frontend (`@twiggy/web`):** React 19, Vite 8, TypeScript 5.9, Tailwind CSS v4, React Router v7, TanStack Query v5, Lucide React
- **Backend (`@twiggy/server`):** Node.js 22+, Express 5, TypeScript 5.9, Zod v4, Pino, Helmet, CORS, `express-rate-limit`, Supabase JS SDK (planned wiring in Phase 2/3)
- **Shared (`@twiggy/shared`):** Shared constants, TypeScript types, and Zod v4 schemas
- **Testing & Quality:** Vitest 5, Supertest 7, ESLint 10, Prettier 3 (Playwright, pgTAP, MCP Inspector, and CodeQL planned for subsequent phases)
- **Planned Infrastructure:** Supabase PostgreSQL + Auth + RLS, Official MCP TypeScript SDK (Streamable HTTP), Vercel AI SDK + Gemini API, GitHub Actions, Vercel (web), Railway (server)

## Prerequisites

- Node.js `>=22.12.0` (verified locally on `v22.19.0`)
- npm `>=10.0.0` (verified locally on `10.9.3`)
- Git

## Installation

```bash
npm install
```

Optional: copy the example environment files for local overrides (the Phase 1 shell runs cleanly without Supabase or Gemini credentials):

```bash
cp apps/web/.env.example apps/web/.env
cp apps/server/.env.example apps/server/.env
```

On Windows PowerShell:

```powershell
Copy-Item apps/web/.env.example apps/web/.env
Copy-Item apps/server/.env.example apps/server/.env
```

## Local Development

```bash
# Start both backend (http://localhost:4000) and frontend (http://localhost:5173)
npm run dev

# Or start each independently
npm run dev:server
npm run dev:web
```

## Available Scripts

| Command                    | Description                                                                        |
| -------------------------- | ---------------------------------------------------------------------------------- |
| `npm run dev`              | Builds `@twiggy/shared` and starts server + web concurrently                       |
| `npm run dev:web`          | Builds `@twiggy/shared` and starts Vite dev server                                 |
| `npm run dev:server`       | Builds `@twiggy/shared` and starts Express server in watch mode                    |
| `npm run build`            | Builds `@twiggy/shared`, `@twiggy/server`, and `@twiggy/web`                       |
| `npm run lint`             | Runs ESLint across all workspaces                                                  |
| `npm run format`           | Formats files with Prettier                                                        |
| `npm run format:check`     | Checks Prettier formatting without modifying files                                 |
| `npm run typecheck`        | Runs strict TypeScript checks across all workspaces                                |
| `npm run test`             | Runs Vitest unit & integration tests                                               |
| `npm run test:integration` | Runs Supertest backend integration tests                                           |
| `npm run db:seed:validate` | Validates `data/*.json` with Zod, checks IDs/FKs/anomalies (no credentials needed) |
| `npm run db:seed`          | Idempotently seeds `restaurants` and `dishes` (`ignoreDuplicates: true`)           |
| `npm run db:verify`        | Verifies live database counts (`120` restaurants, `3000` dishes)                   |
| `npm run docker:config`    | Validates `compose.yaml` _(requires Docker installed locally)_                     |
| `npm run docker:build`     | Builds backend & frontend Docker images _(requires Docker installed locally)_      |
| `npm run docker:up`        | Starts containerized app on ports `4000` & `5173` _(requires Docker locally)_      |
| `npm run docker:down`      | Stops and removes app containers _(requires Docker installed locally)_             |
| `npm run docker:logs`      | Follows container logs _(requires Docker installed locally)_                       |

**Cloud database workflow (local Docker unavailable on this machine):**

1. Verify linked project ref in `supabase/.temp/linked-project.json` (currently `hidsitsmmiknfbzcxted`, project `Twiggy-Genie`).
2. Check pending migrations: `npx supabase migration list --remote`
3. Apply reviewed migrations manually (never reset a cloud DB): `npx supabase migration up --remote`
4. Seed catalogue data safely: `npm run db:seed`
5. Verify counts: `npm run db:verify`
6. Generate TypeScript DB types: `npx supabase gen types --lang=typescript --schema public --remote`

**Planned scripts (not yet added):**

- `npm run test:e2e` — Playwright end-to-end tests
- Evaluation runner — `data/intents.json` end-to-end evals (Phase 5/6)

## Environment Variables

### Frontend (`apps/web/.env.example`)

| Variable                        | Default / Example       | Purpose                                        |
| ------------------------------- | ----------------------- | ---------------------------------------------- |
| `VITE_API_BASE_URL`             | `http://localhost:4000` | Base URL for backend HTTP requests             |
| `VITE_SUPABASE_URL`             | _(empty)_               | Public Supabase project URL (Phase 3)          |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | _(empty)_               | Public Supabase anon/publishable key (Phase 3) |

> Only `VITE_`-prefixed variables are exposed to browser bundles. Server secrets must never be placed in `apps/web/.env`.

### Backend (`apps/server/.env.example`)

| Variable                       | Default / Example       | Purpose                                       |
| ------------------------------ | ----------------------- | --------------------------------------------- |
| `NODE_ENV`                     | `development`           | `development`, `test`, or `production`        |
| `PORT`                         | `4000`                  | HTTP server port                              |
| `LOG_LEVEL`                    | `info`                  | Pino log level                                |
| `FRONTEND_URL`                 | `http://localhost:5173` | Allowed CORS origin                           |
| `PUBLIC_BACKEND_URL`           | `http://localhost:4000` | Public backend URL for callbacks/MCP metadata |
| `SUPABASE_URL`                 | _(empty)_               | Supabase project URL                          |
| `SUPABASE_PUBLISHABLE_KEY`     | _(empty)_               | Supabase public key                           |
| `SUPABASE_SECRET_KEY`          | _(empty)_               | **Server-only** privileged Supabase key       |
| `GEMINI_API_KEY`               | _(empty)_               | **Server-only** Gemini API key                |
| `GEMINI_MODEL`                 | _(empty)_               | Gemini model identifier                       |
| `CONFIRMATION_TTL_SECONDS`     | `300`                   | Expiry window for order confirmations         |
| `HIGH_VALUE_ORDER_THRESHOLD`   | `2000`                  | Extra-confirmation threshold in INR           |
| `MCP_TOKEN_TTL_DAYS`           | `30`                    | Default expiration window for user MCP tokens |
| `EVAL_TOKEN_TTL_HOURS`         | `24`                    | Expiration window for eval session MCP tokens |
| `EVAL_RATE_LIMIT_MAX_REQUESTS` | `30`                    | Max `/api/eval/token` requests per 15 min     |

## Available Endpoints (Phase 3)

| Method & Path               | Auth                | Purpose                                                                    |
| --------------------------- | ------------------- | -------------------------------------------------------------------------- |
| `GET /health`               | Public              | Process liveness check                                                     |
| `GET /ready`                | Public              | Honest dependency readiness (`Supabase Auth`, `PostgreSQL`, `Gemini`)      |
| `GET /api/v1/status`        | Public              | Phase status, active capabilities, and required public contract names      |
| `GET /api/profile`          | Bearer JWT          | Read own profile (idempotently initializes empty row on first call)        |
| `PATCH /api/profile`        | Bearer JWT          | Update allowed profile fields (INR→paise, allergen normalization, strict)  |
| `POST /api/mcp/token`       | Bearer JWT          | Generate 256-bit opaque MCP token (SHA-256 hash stored, raw shown once)    |
| `GET /api/mcp/tokens`       | Bearer JWT          | List own token metadata (never returns `token_hash`)                       |
| `DELETE /api/mcp/token/:id` | Bearer JWT          | Revoke own MCP token (cross-user returns `404`)                            |
| `POST /api/eval/token`      | Public (rate-limit) | Create isolated evaluation user + profile + scoped MCP token (`{ token }`) |

Example evaluation token request:

```bash
curl -X POST http://localhost:4000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Hyderabad","budget":500}'
```

Response: `{"token":"twg_mcp_..."}`

### Preserved Public Contracts (Future Phases)

- MCP Streamable HTTP endpoint: `/mcp`
- Required MCP tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`

## Documentation

- [ARCHITECTURE.md](ARCHITECTURE.md) — System design, Mermaid diagrams, security invariants, CI/CD
- [docs/DATASET_DICTIONARY.md](docs/DATASET_DICTIONARY.md) — Actual dataset schema, anomalies, and prompt-injected descriptions
- [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) — Proposed Phase 2 PostgreSQL schema & RLS plan
- [docs/TESTING_STRATEGY.md](docs/TESTING_STRATEGY.md) — Phase 1 implemented tests and future test matrix
- [docs/DOCKER_SETUP.md](docs/DOCKER_SETUP.md) — Container architecture, multi-stage builds, ports, and Docker CI
- [docs/EMAIL_SETUP.md](docs/EMAIL_SETUP.md) — Brevo Custom SMTP setup, branded templates, redirect URLs, and troubleshooting
- [docs/COMMERCE_API.md](docs/COMMERCE_API.md) — Phase 4 commerce endpoints, guardrails, atomic checkout, ETA, and Phase 5 MCP tool mapping
- [docs/PERFORMANCE.md](docs/PERFORMANCE.md) — Phase 4.1 latency analysis, timing instrumentation, optimistic cart queue, cache keys, and benchmark guide
- [docs/MCP_SETUP.md](docs/MCP_SETUP.md) — Phase 5 remote Streamable HTTP MCP architecture, auth, hardening, Inspector guide, and requirements mapping
- [docs/MCP_TOOLS.md](docs/MCP_TOOLS.md) — Exact MCP tool schemas, service mapping, high-value approval boundary, and error codes
- [docs/GENIE_ARCHITECTURE.md](docs/GENIE_ARCHITECTURE.md) — Phase 6 Genie agent architecture, credential delegation, SSE protocol, and discovery ranking
- [docs/GENIE_SETUP.md](docs/GENIE_SETUP.md) — Gemini configuration, local run guide, and live smoke-test checklist
- [docs/GENIE_SAFETY.md](docs/GENIE_SAFETY.md) — Trusted approval state machine, high-value double approval, and prompt-injection boundaries
- [AI_USAGE.md](AI_USAGE.md) — Record of AI assistance used during development

## Planned Deployment (Not Active in Phase 1)

- **Frontend:** Vercel (`apps/web`)
- **Backend:** Railway (`apps/server`)
- **Database:** Supabase PostgreSQL with reviewed SQL migrations applied via CI/CD
- GitHub Actions workflow templates are staged under `.github/workflows/` and gated until secrets and hosting projects are configured.
