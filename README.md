# Twiggy Genie

**Author:** Palavalasa Mounika | **Track:** AI Engineer – Build | **Competition:** India AI Open Round 2

Twiggy Genie is a safety-first AI food ordering platform that unifies manual browsing, conversational and voice ordering, and an authenticated remote MCP server on top of one shared commerce backend. Users can discover restaurants, compare alternatives across multiple restaurants, edit carts naturally, manage hard dietary safety rules separately from flexible preferences, and place atomic orders only after explicit confirmation. Every safety invariant—allergens, diet, opening hours, budget, ownership, confirmation expiry, and high-value approval—is enforced deterministically in Express services and PostgreSQL RPCs rather than relying solely on prompts.

- **Live Application:** [https://twiggy-genie-omega-puce.vercel.app/](https://twiggy-genie-omega-puce.vercel.app/)
- **Engineering Design Document:** [Google Docs](https://docs.google.com/document/d/18bfWhvZwnc_03Prj3aijWN6WGjJWQiZElI2-rHp_rfY/edit?usp=sharing) | [Repository PDF Copy](docs/Twiggy_Genie_Engineering_Design.pdf)
- **System Architecture:** [ARCHITECTURE.md](ARCHITECTURE.md)
- **MCP Integration Guide:** [docs/MCP_SETUP.md](docs/MCP_SETUP.md)
- **Evaluation Report:** [docs/EVALUATION_REPORT.md](docs/EVALUATION_REPORT.md)
- **AI Usage Log:** [AI_USAGE.md](AI_USAGE.md)

> The backend API runs on `https://twiggy-genie-8o5o.onrender.com`. The Streamable HTTP MCP endpoint (`POST /mcp`) is a protected machine-to-machine endpoint requiring a per-user Bearer token and is intentionally not linked as a public browser demo; see [docs/MCP_SETUP.md](docs/MCP_SETUP.md) for authentication instructions.

---

## Problem Statement

Conventional conversational ordering demos fail in predictable ways:

- **Lost discovery:** Asking for "something light" or "desserts" returns generic search dumps or unrelated dishes instead of one clear pick with useful alternatives.
- **Preference conflicts:** Treating a casual craving (e.g., wanting cake despite normally avoiding desserts) identically to a medical allergy either blocks harmless requests or—worse—loosens real allergen rules.
- **Unsafe recommendations:** Prompt-only guardrails leak restricted allergens, recommend closed restaurants, or follow prompt-injection instructions embedded in third-party restaurant descriptions.
- **Accidental or duplicate checkout:** Letting an LLM place orders directly, or replaying a failed request after a cart mutation, risks duplicate or unapproved orders.

## Solution and Differentiators

- **One shared commerce core:** Manual React browsing (`REST`), the Genie assistant (`POST /api/chat`), and external MCP clients (`POST /mcp`) all call the same TypeScript services, guardrails, and PostgreSQL RPCs.
- **Decision-first discovery & alternatives:** Returns at most two distinct ranked options (`Best match` + 1 smart alternative: better value, faster delivery, higher rated, preference match, or similar alternative) using `TWO_CHOICE_RANKING_WEIGHTS` (`35/20/15/10/10/5/5`), dish-level ETA (`prep_minutes` + Haversine travel time), and IST meal-time context.
- **Hard constraints vs. soft preferences:** Allergens, diet (`veg`, `jain`, `eggetarian`, `nonveg`), availability, ownership, expiry, and orders above ₹2,000 are enforced strictly in backend code and PostgreSQL with zero conversational override. Flexible preferences (`avoid_desserts`, `low_sugar`, `less_oily_or_fried`, `light_meals`, cuisine/spice/ETA prefs) produce friendly one-time conflict warnings alongside compatible options in the same response; exceptions never modify the profile or authorize checkout.
- **Multi-restaurant atomic checkout:** One active cart can hold items from multiple restaurants; one explicit confirmation creates a `checkout_groups` parent row and separate per-restaurant `orders` inside a single PostgreSQL transaction (`place_multi_order_atomic`).
- **Safe voice & text parity:** Genie Live uses the browser Web Speech API with half-duplex mic pause, local instant welcome, full spoken order preview before asking for confirmation, and strict routing so edits like `"No, make it two"` update the cart instead of cancelling.
- **Zero-token fast paths & provider failover:** Greetings, capability questions, cart views, order tracking, quantity updates, and profile summaries skip LLM calls completely. Invalid primary credentials (`AI_AUTH_INVALID`) never retry the same key and fail over to Groq only on read-only turns before any mutation or output chunk.

## Technology Stack

| Layer            | Technologies                                                                            | Rationale                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Frontend**     | React 19, Vite 8, TypeScript 5.9, Tailwind CSS v4, React Router v7, TanStack Query      | Fast SPA builds, route-level code splitting, optimistic cart updates, and predictable cache invalidation.      |
| **Backend**      | Node.js 22+, Express 5, TypeScript 5.9, Zod v4, Pino, Helmet, `express-rate-limit`      | Modular monolith keeping transactions atomic, strict runtime validation, and redacted structured JSON logging. |
| **Database**     | Supabase PostgreSQL 17, SQL migrations (7), RLS, pgTAP                                  | Relational integrity, exact integer paise math, `GIN` allergen indexing, atomic checkout RPCs, and strict RLS. |
| **Auth & Email** | Supabase Auth (mandatory email verification), Custom SMTP via Brevo                     | Managed JWT auth, server-side `getUser()` verification, PKCE/OTP `/auth/callback`, zero SMTP keys in app env.  |
| **AI / LLM**     | Vercel AI SDK (`ai@7.1.20`), `@ai-sdk/google` (`gemini-3.5-flash-lite`), `@ai-sdk/groq` | Unified tool-calling streaming API with circuit-breaker failover (`openai/gpt-oss-20b` optional fallback).     |
| **MCP**          | `@modelcontextprotocol/server@2.6.0`, `@modelcontextprotocol/node@2.1.3`                | Official stateless Streamable HTTP handler with native Zod v4 input/output schemas and zero session leaks.     |
| **Voice**        | Browser Web Speech API (`SpeechRecognition`, `SpeechSynthesis`)                         | Hands-free conversational mode with zero paid audio backend or server-side audio storage.                      |
| **Testing**      | Vitest 5, Supertest 7, pgTAP (70 planned assertions), `@modelcontextprotocol/client`    | Fast mocked unit/integration tests alongside real PostgreSQL RPC tests and live Streamable HTTP MCP checks.    |
| **Infra & CI**   | Docker multi-stage non-root builds, GitHub Actions (`ci`, `docker`, `database`)         | Reproducible builds, shell-mode production startup smoke tests, and isolated local-Supabase CI verification.   |
| **Hosting**      | Vercel (frontend), Render (backend/MCP), Supabase Cloud (PostgreSQL & Auth)             | Zero-ops HTTPS deployments with clean origin separation and independent scaling.                               |

## Architecture Overview

```mermaid
flowchart TB
  Browser["Web Browser (@twiggy/web on Vercel)"] -->|"Supabase Auth (JWT)"| SupaAuth["Supabase Auth"]
  Browser -->|"REST / SSE (/api/*)"| Express["Express 5 Modular Monolith (@twiggy/server on Render)"]
  ExtMCP["External MCP Client / Inspector"] -->|"Streamable HTTP + Bearer twg_mcp_*"| McpLayer["Stateless MCP Handler (/mcp)"]

  subgraph Server["@twiggy/server"]
    Express --> AuthMW["Auth Middleware (JWT + email verified)"]
    McpLayer --> McpAuth["SHA-256 Token Verification"]
    AuthMW --> Agent["Genie Agent (Gemini + Groq Failover)"]
    Agent -->|"Ephemeral User Token"| McpLayer
    McpLayer --> Services["Shared Commerce Services (catalog, cart, order, profile)"]
    AuthMW --> Services
    Services --> Guardrails["Deterministic Guardrails (Diet, Allergen, Hours, Budget, Confirm)"]
    Guardrails --> Repos["Repositories & RPC Layer"]
  end

  Repos --> DB[("Supabase PostgreSQL 17 + RLS + Atomic RPCs")]
```

For all 10 architecture, database, auth, checkout, lifecycle, voice, and deployment diagrams—plus the full 12-table schema and trade-off analysis—see [ARCHITECTURE.md](ARCHITECTURE.md).

## Repository Structure

```text
Twiggy-Genie/
├── apps/
│   ├── server/                 # Express 5 backend, MCP server, Genie agent, guardrails, simulator
│   │   ├── src/config/         # Zod env validation (env.ts) and startup loading
│   │   ├── src/controllers/    # Thin HTTP request/response adapters
│   │   ├── src/db/             # Anon, user-scoped, and privileged service_role Supabase clients
│   │   ├── src/genie/          # Orchestrator, failover, conflict warnings, profile governance, ranking
│   │   ├── src/guardrails/     # Diet/allergen (fail-closed) and IST opening-hours checks
│   │   ├── src/mcp/            # Stateless Streamable HTTP handler, 8 tools, typed output schemas
│   │   ├── src/middleware/     # Auth (403 EMAIL_NOT_VERIFIED), CORS, rate limits, timing, Pino HTTP
│   │   ├── src/repositories/   # PostgreSQL/Supabase queries and RPC wrappers
│   │   ├── src/routes/         # Express route registration
│   │   ├── src/services/       # Shared catalog, cart, order, profile, conversation, MCP/eval auth
│   │   ├── src/simulator/      # Timestamp-derived order lifecycle progression
│   │   └── tests/              # Unit, integration (Supertest + MCP client), and in-memory DB helper
│   └── web/                    # React 19 + Vite 8 SPA (catalog, cart, Genie chat/live, profile, dev)
│       ├── src/components/     # Cart drawer, catalog cards, Genie chat/voice UI, FoodImage fallback
│       ├── src/context/        # AuthContext (session, email verification gate, cache clearing)
│       ├── src/hooks/          # useCart, useGenieChat, useVoiceSession, speech recognition/synthesis
│       ├── src/lib/            # API clients, canonical dish/restaurant visuals, voice formatters
│       ├── src/pages/          # Lazy-loaded route pages incl. AuthCallbackPage & ProfilePage
│       └── tests/              # Unit tests for auth, redirects, optimistic cart, voice, and imagery
├── packages/
│   └── shared/                 # Shared constants, TypeScript types, Zod v4 schemas, approval classifier
├── supabase/
│   ├── migrations/             # 7 forward-only SQL migrations (12 tables, RLS, atomic checkout RPCs)
│   ├── templates/              # 4 branded Brevo/GoTrue HTML email templates
│   └── tests/                  # 4 pgTAP SQL test suites (70 planned assertions)
├── data/                       # Original dataset (120 restaurants, 3,000 dishes, 40 intents)
├── scripts/                    # Seed validator/loader, DB verifier, MCP & live evaluation runners
├── docker/                     # Multi-stage non-root Dockerfiles and Nginx SPA config
├── docs/                       # Engineering PDF, MCP guide, Genie design, eval report & JSON evidence
├── .github/workflows/          # Active CI, Docker Validation, and Database Validation workflows
├── ARCHITECTURE.md             # Internal engineering design doc (10 Mermaid diagrams + DB + trade-offs)
├── AI_USAGE.md                 # Development-time AI disclosure and runtime AI architecture
├── render.yaml                 # Render backend deployment manifest
└── vercel.json                 # Vercel frontend deployment manifest
```

## Local Setup

### Prerequisites

- Node.js `>=22.12.0` (verified on `v22.19.0`)
- npm `>=10.0.0` (verified on `10.9.3`)
- Git
- Optional: Docker (required only for local Supabase stack or container builds)

### 1. Clone and Install

```bash
git clone https://github.com/MOUNIKA061/Twiggy-Genie.git
cd Twiggy-Genie
npm ci
```

### 2. Configure Environment Variables

```bash
cp apps/server/.env.example apps/server/.env
cp apps/web/.env.example apps/web/.env
```

On Windows PowerShell:

```powershell
Copy-Item apps/server/.env.example apps/server/.env
Copy-Item apps/web/.env.example apps/web/.env
```

Fill in your own Supabase project credentials and Gemini API key (optional Groq fallback). The server also starts cleanly in shell mode without credentials so `/health` and dataset validation run offline.

### 3. Local Database Setup (Local Supabase Stack Only)

Never point destructive commands or resets at the production database.

```bash
# Validate dataset integrity without any database connection
npm run db:seed:validate

# Start isolated local Supabase (requires Docker) and apply all 7 migrations
npx supabase start
npx supabase migration up --local

# Seed catalogue data idempotently and verify row counts
npm run db:seed
npm run db:verify

# Run PostgreSQL pgTAP tests (schema, RLS, atomic checkout RPCs)
npx supabase test db
```

### 4. Development Startup & Production Builds

```bash
# Start backend (http://localhost:4000) and frontend (http://localhost:5173)
npm run dev

# Or run separately
npm run dev:server
npm run dev:web

# Production build across all workspaces
npm run build
```

> **Production database note:** All 7 migrations are already applied on the author's production Supabase Cloud project (`hidsitsmmiknfbzcxted`). Evaluators should test against either the live deployment or their own isolated Supabase instance—do not run migrations or seeds against production.

## Environment Variables

### Backend (`apps/server/.env.example`)

| Variable                       | Required | Default / Example           | Purpose                                                                 |
| ------------------------------ | -------- | --------------------------- | ----------------------------------------------------------------------- |
| `NODE_ENV`                     | No       | `development`               | Runtime mode (`development`, `test`, `production`).                     |
| `HOST`                         | No       | `0.0.0.0`                   | Bind address (used in Docker/Render).                                   |
| `PORT`                         | No       | `4000`                      | Express HTTP port (Render injects `$PORT`).                             |
| `LOG_LEVEL`                    | No       | `info`                      | Pino log level (`silent` in tests).                                     |
| `FRONTEND_URL`                 | Yes\*    | `http://localhost:5173`     | Exact primary frontend origin for CORS and MCP Origin checks.           |
| `ADDITIONAL_ALLOWED_ORIGINS`   | No       | _(empty)_                   | Comma-separated exact REST preview origins (no wildcards/paths).        |
| `PUBLIC_BACKEND_URL`           | Yes\*    | `http://localhost:4000`     | Public backend URL for MCP Host/Origin allowlists.                      |
| `SUPABASE_URL`                 | Yes\*    | `https://<ref>.supabase.co` | Supabase project URL.                                                   |
| `SUPABASE_PUBLISHABLE_KEY`     | Yes\*    | `<publishable-key>`         | Public Supabase anon/publishable key.                                   |
| `SUPABASE_SECRET_KEY`          | Yes\*    | `<server-only-secret-key>`  | Server-only privileged key for backend atomic RPCs & eval provisioning. |
| `AI_PRIMARY_PROVIDER`          | No       | `gemini`                    | Primary LLM provider (`gemini` or `groq`).                              |
| `AI_FALLBACK_PROVIDER`         | No       | `groq`                      | Optional fallback provider (`gemini`, `groq`, or `none`).               |
| `GEMINI_API_KEY`               | Yes\*    | `<server-only-gemini-key>`  | Server-only Google Gemini API key.                                      |
| `GEMINI_MODEL`                 | Yes\*    | `gemini-3.5-flash-lite`     | Gemini model ID supporting streaming tool calls.                        |
| `GROQ_API_KEY`                 | No       | `<server-only-groq-key>`    | Optional server-only Groq API key for failover.                         |
| `GROQ_MODEL`                   | No       | `openai/gpt-oss-20b`        | Optional Groq model ID for failover.                                    |
| `AI_PROVIDER_COOLDOWN_MS`      | No       | `60000`                     | Circuit-breaker cooldown after provider failure.                        |
| `ORDER_SIM_MODE`               | No       | `demo`                      | Simulated order progression (`demo` or `normal`).                       |
| `ORDER_SIM_TIME_MULTIPLIER`    | No       | `1`                         | Time multiplier (`1..60`) for simulated order stages.                   |
| `MULTI_RESTAURANT_CART`        | No       | `false` (`true` in prod)    | Enables multi-restaurant cart/checkout (requires Migration 6 applied).  |
| `GENIE_MAX_STEPS`              | No       | `10`                        | Max Vercel AI SDK tool-call steps per turn.                             |
| `GENIE_REQUEST_TIMEOUT_MS`     | No       | `60000`                     | Per-turn abort timeout in ms.                                           |
| `GENIE_MAX_OUTPUT_TOKENS`      | No       | `2048`                      | Output token cap per LLM call.                                          |
| `CONFIRMATION_TTL_SECONDS`     | No       | `300`                       | Expiry window for `preview_order` confirmations.                        |
| `HIGH_VALUE_ORDER_THRESHOLD`   | No       | `2000`                      | INR threshold requiring extra on-screen high-value approval.            |
| `MCP_TOKEN_TTL_DAYS`           | No       | `30`                        | Default TTL for user-created MCP tokens.                                |
| `EVAL_TOKEN_TTL_HOURS`         | No       | `24`                        | TTL for `/api/eval/token` disposable evaluation tokens.                 |
| `EVAL_RATE_LIMIT_MAX_REQUESTS` | No       | `30`                        | Max `/api/eval/token` calls per 15-minute window.                       |
| `MCP_ALLOWED_ORIGINS`          | No       | _(empty)_                   | Optional comma-separated extra exact browser origins for `/mcp`.        |
| `MCP_ALLOWED_HOSTS`            | No       | _(empty)_                   | Optional comma-separated extra hostnames for DNS-rebinding Host checks. |

_\*Optional only in shell mode (no DB/AI); required for full configured production behavior._

### Frontend (`apps/web/.env.example`)

| Variable                        | Required | Default / Example           | Purpose                               |
| ------------------------------- | -------- | --------------------------- | ------------------------------------- |
| `VITE_API_BASE_URL`             | Yes      | `http://localhost:4000`     | Backend HTTP base URL.                |
| `VITE_SUPABASE_URL`             | Yes      | `https://<ref>.supabase.co` | Public Supabase project URL.          |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Yes      | `<publishable-key>`         | Public Supabase anon/publishable key. |

Server secrets (`SUPABASE_SECRET_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`) must never be prefixed with `VITE_` or exposed to the frontend bundle.

## Test Login and Evaluator Access

### Web Application Login

- **Dedicated pre-seeded demo login:** **Not published** (outstanding submission checklist item). Rather than committing personal or privileged credentials into a public repository, evaluators can create an isolated account directly at [https://twiggy-genie-omega-puce.vercel.app/signup](https://twiggy-genie-omega-puce.vercel.app/signup):
  1. Sign up with any email address and password.
  2. Open the verification email and click the confirmation link (redirects to `/auth/callback`).
  3. Complete onboarding (city, diet, allergens, optional budget/address) and access Genie, browsing, cart, profile, and `/developers`.
- Unverified ordinary accounts are intentionally blocked on both the frontend and backend (`403 EMAIL_NOT_VERIFIED`).

### Automated MCP Evaluator Access (Separate from Web Login)

To test the remote MCP server without a browser login, generate a disposable user-scoped bearer token:

```bash
curl -X POST https://twiggy-genie-8o5o.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Hyderabad","budget":500}'
```

Response (`200 OK`):

```json
{ "token": "<generated-token>" }
```

Pass `Authorization: Bearer <generated-token>` to `https://twiggy-genie-8o5o.onrender.com/mcp` over Streamable HTTP. This token authenticates MCP requests only; it is **not** a web login password. See [docs/MCP_SETUP.md](docs/MCP_SETUP.md) for PowerShell, MCP Inspector, and TypeScript SDK examples.

## Feature Implementation Status

| Requirement                              | Implementation                                                                                                                                                                         | Status                                                    | Evidence                                                                                                     |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| **M1** — Auth, profiles & user isolation | Supabase Auth, mandatory `email_confirmed_at` (`403 EMAIL_NOT_VERIFIED`), `/auth/callback`, RLS on all 12 tables, per-user carts/orders                                                | Tested (inbox click-through pending manual check)         | `auth-verification.test.ts`, `auth-redirect.test.ts`, live prod RLS check (`rowsReturned=0`)                 |
| **M2** — Commerce API & order simulation | City/cuisine/veg/price/rating/ETA search (`prep_minutes` + Haversine), menus, carts, IST + overnight open-hours check, simulated `PLACED → DELIVERED` lifecycle                        | Tested                                                    | `commerce.test.ts`, `guardrails-eta.test.ts`, live prod API check                                            |
| **M3** — Authenticated MCP server        | Stateless Streamable HTTP `/mcp`, SHA-256 opaque bearer tokens, exact 8 tools with strict Zod v4 input & typed output schemas (`outputSchemas.ts`), `POST /api/eval/token`             | Tested (GUI clients unverified)                           | `mcp-protocol.test.ts`, `mcp-security.test.ts`, `mcp-commerce-flow.test.ts`, 15/15 MCP sim, 11/11 prod check |
| **M4** — Natural-language Genie agent    | Vercel AI SDK agent executing `/mcp` tools, multi-turn qty edits, descriptive swaps, focused clarification, preview + explicit approval                                                | Tested                                                    | `genie-chat.test.ts`, `genie-phase61/62/7/8.test.ts`, challenge suite                                        |
| **M5** — Deterministic guardrails        | Fail-closed diet & allergen enforcement in TS + RPC, `> ₹2,000` extra approval (`high_value_challenge` stripped from MCP), prompt-injection isolation                                  | Tested                                                    | `mcp-commerce-flow.test.ts`, `genie-approval.test.ts`, 15/15 MCP sim                                         |
| **M6** — Reproducible evaluations        | `scripts/eval-phase8.ts` (40 intents), `scripts/eval-live-25-excellence.mjs` (25 intents), `scripts/eval-mcp-15.mjs` (15 scenarios), `scripts/eval-challenge-suite.mjs` (12 scenarios) | Tested (honest live gaps noted)                           | [docs/EVALUATION_REPORT.md](docs/EVALUATION_REPORT.md) + raw JSON artifacts                                  |
| **G1** — Streaming & visible tool calls  | Proxy-safe SSE `POST /api/chat` with `tool_start`/`tool_result` traces and expandable `ToolCallTrace.tsx`                                                                              | Tested                                                    | `genie-chat.test.ts`, live SSE runs                                                                          |
| **G2** — Preference memory               | Frequency + 14-day recency extraction from real non-cancelled orders (`preferenceMemory.ts`), no vector DB needed                                                                      | Tested                                                    | `genie-excellence.test.ts`, challenge suite #6                                                               |
| **G3** — Live tracking inside chat       | Authenticated `GET /api/orders/:id/events` SSE stream powering `LiveOrderCard.tsx` (timestamp-simulated)                                                                               | Tested                                                    | `genie-phase61.test.ts`, challenge suite #5                                                                  |
| **Bonus:** Voice input & output          | Web Speech API (`useVoiceSession.ts`), half-duplex mic pause, local greeting, spoken full order preview before confirm                                                                 | Partially verified (automated mocked; real phone pending) | `voice.test.ts`                                                                                              |
| **Bonus:** Hinglish support              | Hinglish quantity, removal, negation, and checkout approval handling                                                                                                                   | Tested                                                    | `genie-excellence.test.ts`, challenge suite #11                                                              |
| **Bonus:** Time-aware recommendations    | IST meal period (`breakfast`, `lunch`, `evening_snacks`, `dinner`, `late_night`) soft boost (`mealContext.ts`)                                                                         | Tested                                                    | `genie-discovery.test.ts`                                                                                    |
| **Bonus:** Multi-restaurant checkout     | Nullable `carts.restaurant_id`, `checkout_groups` table, `place_multi_order_atomic` RPC (separate from shared group-order invite links)                                                | Tested                                                    | `multi-restaurant.test.ts`, live prod & Cloud verification                                                   |
| **Bonus:** Alternative dish suggestions  | Two-choice ranked `Best match` + up to 1 distinct smart alternative (better value, faster, higher-rated, preference match)                                                             | Tested                                                    | `genie-two-choice.test.ts`, `genie-discovery.test.ts`, `genie-phase8.test.ts`                                |
| **Bonus:** Smart deal discovery          | Budget-constrained combo & price-sorted alternatives (`findMultiRestaurantCombos`, `max_price`)                                                                                        | Tested                                                    | `genie-phase7.test.ts`, `genie-phase8.test.ts`                                                               |
| **Bonus:** Personalized soft preferences | Optional `profiles.preferences` JSONB (Migration 7 applied), deterministic conflict warnings, confirmed chat edits                                                                     | Tested                                                    | `preference-conflicts-and-profile.test.ts`, `profile-governance.test.ts`, live prod check                    |
| **Bonus:** AI provider fallback          | Gemini primary + Groq fallback with circuit breaker; `AI_AUTH_INVALID` non-retryable, read-only failover only                                                                          | Tested                                                    | `genie-phase61.test.ts`                                                                                      |
| **Not implemented:** Group ordering      | Shared multi-user carts via invitation links are **not** implemented (distinct from multi-restaurant single-user checkout)                                                             | Not implemented                                           | Out of scope                                                                                                 |

## Testing and Evaluation

```bash
npm run format:check        # Prettier formatting check
npm run lint                # ESLint across all workspaces
npm run typecheck           # Strict TypeScript check (@twiggy/shared, server, web)
npm run db:seed:validate    # Zod validation of data/*.json (no DB required)
npm run test                # Vitest unit & integration suite
npm run build               # Production build across all workspaces
npx supabase test db        # pgTAP tests (requires local Docker stack)
npm run docker:config       # Validate compose.yaml (requires Docker)

# Reproducible evaluation suites
npx tsx scripts/eval-phase8.ts              # 40-intent deterministic ranker/guardrail eval
node scripts/eval-mcp-15.mjs                # 15-scenario live Streamable HTTP /mcp simulation
node scripts/eval-live-25-excellence.mjs    # 25-intent live end-to-end LLM evaluation
node scripts/eval-challenge-suite.mjs       # 12-scenario live multi-turn challenge suite
```

### Measured Results (Separated by Evidence Type)

| Check / Suite                                        | Commit / Build              | Result                                    | Notes                                                                                                                                                                               |
| ---------------------------------------------------- | --------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Automated Vitest suite**                           | `main` @ `c1dab69`          | **`40/40` files, `205/205` tests passed** | Unit + Supertest + real in-process MCP client (mocked DB)                                                                                                                           |
| **GitHub Actions (CI, Docker, Database)**            | `main` @ `c1dab69`          | **3/3 `success`**                         | Includes real PostgreSQL 17 Migration 1–7 apply + 70 planned pgTAP assertions                                                                                                       |
| **Live production smoke check**                      | `c1dab69` + Migration 7     | **`11/11` passed**                        | Render `/mcp` typed `outputSchema` on all 8 tools, live `profiles.preferences` persistence, direct RLS isolation (`rowsReturned=0`), atomic place/duplicate-block/cancel            |
| **Self-designed 15-scenario MCP simulation**         | `4cba4f2` / `13f3bd2`       | **`15/15` passed**                        | Not the judges' official hidden tests; validates traps, tokens, and contracts over Streamable HTTP                                                                                  |
| **40-intent deterministic engine**                   | `release/final-integration` | **`40/40` (`100%`)**                      | `0` violations, `p50=0.95 ms`, `p95=3.71 ms` (`docs/EVALUATION_RESULTS.json`)                                                                                                       |
| **After-hours 25-intent live LLM audit**             | `4cba4f2`                   | **`13/25` expected outcomes**             | `6` completed tasks, `5` safety refusals, `2` clarifications; `10` no-match cases need review, `2` empty-cart qty clarifications failed rubric; `0` checked safety/order violations |
| **Historical live 25-intent run (pre-audit rubric)** | post-`6f984a0`              | `25/25` (`$0.041056`)                     | `avg_tool_calls=1.4`, `p50=7,666.37 ms`, `p95=20,366.79 ms`, `0` violations (`docs/LIVE_EVALUATION_EXCELLENCE_RESULTS.json`)                                                        |
| **12-scenario fixed-fixture challenge**              | `e6e805e`                   | `12/12` (operating hours)                 | Final-SHA rerun blocked by closed fixture restaurants                                                                                                                               |

Full methodology, historical JSON comparisons, and failure breakdowns live in [docs/EVALUATION_REPORT.md](docs/EVALUATION_REPORT.md).

## Known Limitations

- **Simulated delivery & tracking:** Order states (`PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED`) progress deterministically from timestamps (`ORDER_SIM_MODE`); no real GPS, kitchen, or courier telemetry exists.
- **Dish substitution atomicity:** `substitute_cart_item` uses add-first ordering with compensating rollback rather than a single PostgreSQL transaction.
- **Provider latency & cold starts:** Live Gemini/Groq discovery turns average ~7–13s, and free-tier Render cold starts can add startup latency on the first request after idle periods.
- **Operating hours:** Because the dataset enforces `Asia/Kolkata` opening hours, late-night runs legitimately return fewer or zero open restaurants in non-overnight cities (reflected in the after-hours `13/25` audit).
- **Browser-dependent voice:** Genie Live relies on browser Web Speech API; physical Android Chrome and iPhone Safari testing remains pending.
- **Opaque bearer auth for `/mcp`:** `/mcp` uses opaque Bearer tokens rather than OAuth 2.1 / RFC 9728 discovery. External GUI clients (Claude Desktop, Cursor, ChatGPT) are not yet manually verified.
- **Unverified live inbox flow:** Supabase Cloud Auth redirect URLs and real inbox email click-through should be confirmed manually in the deployed environment.

## AI Usage Disclosure

AI-assisted tools were used during development for architecture planning, code generation/refactoring, debugging, test authoring, and documentation drafting, with human review and verification across automated tests, GitHub Actions, and live cloud checks. At runtime, Twiggy Genie uses Gemini (`gemini-3.5-flash-lite`) with optional Groq failover (`openai/gpt-oss-20b`) through the Vercel AI SDK. See [AI_USAGE.md](AI_USAGE.md) for the complete chronological disclosure separating development-time assistance from runtime AI behavior.

## Additional Documentation

- [docs/COMMERCE_API.md](docs/COMMERCE_API.md) — REST endpoints, guardrails, and ETA calculation
- [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) — Table-level reference notes
- [docs/DATASET_DICTIONARY.md](docs/DATASET_DICTIONARY.md) — Dataset schema, anomalies, and prompt-injection fixtures
- [docs/MCP_TOOLS.md](docs/MCP_TOOLS.md) — Concise MCP tool-to-service reference
- [docs/GENIE_ARCHITECTURE.md](docs/GENIE_ARCHITECTURE.md) — Genie orchestration & worked example
- [docs/GENIE_SAFETY.md](docs/GENIE_SAFETY.md) — Approval state machine and injection boundaries
- [docs/GENIE_SETUP.md](docs/GENIE_SETUP.md) — AI provider configuration and local testing
- [docs/VOICE_SETUP.md](docs/VOICE_SETUP.md) — Web Speech API setup and mobile checklist
- [docs/EMAIL_SETUP.md](docs/EMAIL_SETUP.md) — Brevo Custom SMTP setup and verification templates
- [docs/DOCKER_SETUP.md](docs/DOCKER_SETUP.md) — Multi-stage containers and Docker CI
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — Render, Vercel, migration, and rollback guide
- [docs/TESTING_STRATEGY.md](docs/TESTING_STRATEGY.md) — Testing layers and CI workflows
- [docs/PERFORMANCE.md](docs/PERFORMANCE.md) — Latency analysis and caching notes
- [docs/TECHNICAL_WALKTHROUGH.md](docs/TECHNICAL_WALKTHROUGH.md) — Key engineering walkthrough notes
