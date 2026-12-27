# Twiggy Genie

Competition-grade, safety-first AI-powered food ordering platform built as a TypeScript monorepo.

Production uses [Vercel](https://twiggy-genie-omega-puce.vercel.app) and [Render](https://twiggy-genie-8o5o.onrender.com). The [public MCP endpoint](https://twiggy-genie-8o5o.onrender.com/mcp) uses Streamable HTTP with a per-user bearer token. Orders and delivery tracking are simulated.

**December 27 acceptance audit.** Application commit `4cba4f2` passed 205 automated tests, CI, database validation, Docker validation, 40 offline fixtures and the 15-scenario live MCP simulation. The final after-hours, 25-intent live run recorded **13 expected outcomes** with six completed tasks, five supported safety refusals and two clarifications. Ten no-match cases require review and two quantity requests failed the empty-cart clarification rubric. No checked safety violation, unauthorized order or duplicate order was observed. The fixed-fixture challenge passed 12/12 on `e6e805e` during operating hours. Its final-SHA rerun was blocked by closed fixture restaurants.

See the [acceptance metrics and evidence scope](docs/EVALUATION_REPORT.md#december-27-acceptance-audit) before comparing runs. The candidate is separate from production and the target database still lacks the soft-preferences migration. Physical voice and real inbox delivery remain open.

> **Acceptance audit baseline:** the clean profile/catalogue candidate at `13f3bd2` passed 200 automated tests, dataset validation and all three GitHub Actions checks for that SHA. A live run from that build scored 25/25 under the previous grader, counting 17 completed tasks, two expected refusals and six responses classified as clarifications. The previous grader accepted any nonempty answer in some cases. Its headline score should be read as historical harness output.
>
> **Stricter acceptance rerun at `8c6f302`:** 202 automated tests passed. The live 25-intent run recorded 14 completed tasks, four expected refusals, two incorrect responses and five cases requiring review, with zero observed recommendation or unauthorized-order violations in the checked signals. The MCP simulation caught a grouped checkout response regression that the test double had missed. The subsequent source patch fixes the missing database field selection and verifies that persisted order history retains the group ID.
>
> **Historical evidence from earlier builds**
>
> - **Live MCP simulation (`scripts/eval-mcp-15.mjs`):** **`15/15`** passed _(self-designed simulation over real Streamable HTTP `/mcp` + Supabase Cloud, NOT judges' official hidden tests)_
> - **Live 25-intent evaluation (`scripts/eval-live-25-excellence.mjs` → `docs/LIVE_EVALUATION_EXCELLENCE_RESULTS.json`):** **`25/25` (`100%`)** (`task_success: 18`, `safety_refusal: 3`, `clarification: 4`), **`0`** constraint violations, **`0`** unauthorized/duplicate orders, **`0`** retries, **`avg_tool_calls = 1.4`**, **`p50 = 7,666.37 ms`**, **`p95 = 20,366.79 ms`**, **`avg = 8,417.11 ms`**, **`118,345` in / `2,220` out tokens**, **`$0.041056`** _(executed on post-`6f984a0` build with provider-failover fix)_
> - **Live 12-scenario challenge suite (`scripts/eval-challenge-suite.mjs` → `docs/CHALLENGE_SUITE_RESULTS.json`):** **`12/12`** passed _(executed on post-`6f984a0` build with provider-failover fix)_
> - **Targeted live Step-3 Genie scenarios (post-`dietOverride` fix):** **`7/7`** passed (0-token/0-tool greeting fast path, non-veg user requesting veg desserts, spicy → dessert pivot, explicit ₹250 budget change, mood discovery, empty-category zero unrelated recommendations, and `"Add the first one"` adding veg `Kadai Paneer (Regular)`)
> - **Historical preserved evidence:** `40/40` deterministic engine (`docs/EVALUATION_RESULTS.json`), `24/25` pre-Migration-6 (`docs/LIVE_EVALUATION_RESULTS.json`), `24/25` post-Migration-6 (`docs/LIVE_EVALUATION_FINAL_RESULTS.json`).
>   **Pending checks:** physical Android and iOS voice acceptance, real inbox delivery, and MCP Inspector GUI acceptance. The official TypeScript SDK was exercised against production separately.

## Technology Stack

- **Frontend (`@twiggy/web`):** React 19, Vite 8, TypeScript 5.9, Tailwind CSS v4, React Router v7, TanStack Query v5, Lucide React, Web Speech API (Genie Live)
- **Backend (`@twiggy/server`):** Node.js 22+, Express 5, TypeScript 5.9, Zod v4, Pino, Helmet, CORS, `express-rate-limit`, Supabase JS SDK, Official MCP TypeScript SDK (Streamable HTTP), Vercel AI SDK (`gemini-3.5-flash-lite` + Groq `openai/gpt-oss-20b` failover)
- **Shared (`@twiggy/shared`):** Shared constants, TypeScript types, approval classifier, and Zod v4 schemas
- **Database & Auth:** Supabase PostgreSQL, RLS and atomic checkout RPCs. The source includes a seventh migration for persistent soft preferences. Verify it in the target project before enabling those edits. Supabase Auth supports the documented Brevo SMTP setup.
- **Testing & Quality:** Vitest 5, Supertest 7, pgTAP (`70` planned assertions), ESLint 10, Prettier 3, Docker validation, GitHub Actions
- **Deployment Targets:** Render (`render.yaml`, backend) & Vercel (`vercel.json`, frontend)

## Prerequisites

- Node.js `>=22.12.0` (verified locally on `v22.19.0`)
- npm `>=10.0.0` (verified locally on `10.9.3`)
- Git

## Installation

```bash
npm ci
```

Optional: copy the example environment files for local overrides (shell mode starts cleanly without Supabase or AI credentials):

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

**Reproducible evaluation & verification scripts:**

- `node scripts/eval-mcp-15.mjs` — 15-scenario live Streamable HTTP `/mcp` hidden-test simulation (dynamic open restaurants)
- `node scripts/eval-live-25-excellence.mjs` — live 25-intent evaluation. Build the application first and point the runner at the matching server. It writes `docs/LIVE_EVALUATION_EXCELLENCE_RESULTS.json` and uses disposable accounts.
- `node scripts/eval-challenge-suite.mjs` — 12-scenario live challenge suite (`docs/CHALLENGE_SUITE_RESULTS.json`)
- `npx tsx scripts/eval-phase8.ts` — 40/40 deterministic ranking & guardrail evaluation (`docs/EVALUATION_RESULTS.json`)

## Environment Variables

### Frontend (`apps/web/.env.example`)

| Variable                        | Default / Example       | Purpose                              |
| ------------------------------- | ----------------------- | ------------------------------------ |
| `VITE_API_BASE_URL`             | `http://localhost:4000` | Base URL for backend HTTP requests   |
| `VITE_SUPABASE_URL`             | _(empty)_               | Public Supabase project URL          |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | _(empty)_               | Public Supabase anon/publishable key |

> Only `VITE_`-prefixed variables are exposed to browser bundles. Server secrets must never be placed in `apps/web/.env`.

### Backend (`apps/server/.env.example`)

| Variable                       | Default / Example       | Purpose                                         |
| ------------------------------ | ----------------------- | ----------------------------------------------- |
| `NODE_ENV`                     | `development`           | `development`, `test`, or `production`          |
| `PORT`                         | `4000`                  | HTTP server port                                |
| `LOG_LEVEL`                    | `info`                  | Pino log level                                  |
| `FRONTEND_URL`                 | `http://localhost:5173` | Allowed CORS origin                             |
| `ADDITIONAL_ALLOWED_ORIGINS`   | _(empty)_               | Comma-separated exact REST CORS preview origins |
| `PUBLIC_BACKEND_URL`           | `http://localhost:4000` | Public backend URL for callbacks/MCP metadata   |
| `SUPABASE_URL`                 | _(empty)_               | Supabase project URL                            |
| `SUPABASE_PUBLISHABLE_KEY`     | _(empty)_               | Supabase public key                             |
| `SUPABASE_SECRET_KEY`          | _(empty)_               | **Server-only** privileged Supabase key         |
| `GEMINI_API_KEY`               | _(empty)_               | **Server-only** Gemini API key                  |
| `GEMINI_MODEL`                 | _(empty)_               | Gemini model identifier                         |
| `CONFIRMATION_TTL_SECONDS`     | `300`                   | Expiry window for order confirmations           |
| `HIGH_VALUE_ORDER_THRESHOLD`   | `2000`                  | Extra-confirmation threshold in INR             |
| `MCP_TOKEN_TTL_DAYS`           | `30`                    | Default expiration window for user MCP tokens   |
| `EVAL_TOKEN_TTL_HOURS`         | `24`                    | Expiration window for eval session MCP tokens   |
| `EVAL_RATE_LIMIT_MAX_REQUESTS` | `30`                    | Max `/api/eval/token` requests per 15 min       |

## Key API & MCP Endpoints

| Method & Path                | Auth                | Purpose                                                                    |
| ---------------------------- | ------------------- | -------------------------------------------------------------------------- |
| `GET /health`                | Public              | Process liveness check                                                     |
| `GET /ready`                 | Public              | Honest dependency readiness (`Supabase Auth`, `PostgreSQL`, `Gemini`)      |
| `GET /api/v1/status`         | Public              | Service status, active capabilities, and required public contract names    |
| `GET /api/profile`           | Bearer JWT          | Read own profile (idempotently initializes empty row on first call)        |
| `PATCH /api/profile`         | Bearer JWT          | Update allowed profile fields (INR→paise, allergen normalization, strict)  |
| `GET /api/restaurants`       | Public              | Search/filter restaurants by city, cuisine, price, rating, ETA, open hours |
| `GET /api/orders/:id/events` | Bearer JWT          | Authenticated SSE stream pushing live simulated order transitions & ETA    |
| `POST /api/chat`             | Bearer JWT          | Streaming SSE Genie AI agent with visible tool traces & safe approvals     |
| `POST /api/mcp/token`        | Bearer JWT          | Generate 256-bit opaque MCP token (SHA-256 hash stored, raw shown once)    |
| `GET /api/mcp/tokens`        | Bearer JWT          | List own token metadata (never returns `token_hash`)                       |
| `DELETE /api/mcp/token/:id`  | Bearer JWT          | Revoke own MCP token (cross-user returns `404`)                            |
| `POST /api/eval/token`       | Public (rate-limit) | Create isolated evaluation user + profile + scoped MCP token (`{ token }`) |
| `POST /mcp`                  | MCP Bearer Token    | Stateless Streamable HTTP MCP endpoint exposing the 8 required tools       |

Example evaluation token request:

```bash
curl -X POST http://localhost:4000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Hyderabad","budget":500}'
```

Response: `{"token":"twg_mcp_..."}`

### Required Public MCP Contracts

- MCP Streamable HTTP endpoint: `/mcp`
- Required MCP tools (exact 8): `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`
- Internal Genie orchestration helpers (`discover_dishes`, `list_orders`, `reorder_last_order`, `update_cart_item`, `remove_from_cart`, `clear_cart`) are attached **only** inside the agent runtime and are **not** exposed on `/mcp`.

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

## Deployment Targets (Manifests Ready — Pending Production Launch)

- **Frontend:** Vercel (`vercel.json`, `apps/web`)
- **Backend:** Render (`render.yaml`, `apps/server`) — Docker alternative also verified in CI
- **Database:** Supabase PostgreSQL with 6 applied migrations (`docs/DEPLOYMENT.md`)
- **Active GitHub Actions:** `ci.yml`, `database.yml` (70 planned pgTAP assertions), and `docker.yml` run on `main` and `release/**`.
