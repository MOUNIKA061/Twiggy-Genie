# Architecture — Twiggy Genie

## 1. System Architecture

Twiggy Genie is a **TypeScript monorepo** with a **modular monolith backend**. REST controllers, MCP tool handlers, and the Genie AI agent will all share the exact same deterministic business services and security guardrails.

```mermaid
flowchart TB
  User["User (Browser)"] --> Web["@twiggy/web (React + Vite + Tailwind)"]
  ExtAI["External AI Assistant"] -->|"Streamable HTTP (/mcp)"| MCP["MCP Transport Layer"]
  Web -->|"REST / SSE"| REST["REST API Layer (Express 5)"]
  Web -.->|"Future Auth"| SupaAuth["Supabase Auth"]

  subgraph Server["@twiggy/server (Modular Monolith)"]
    REST --> AuthMW["Auth & Authorization Middleware"]
    MCP --> AuthMW
    REST --> Agent["Genie Agent (Vercel AI SDK + Gemini)"]
    Agent -->|"Same MCP Tool Contract"| MCP
    AuthMW --> Services["Business Service Layer"]
    Services --> Guardrails["Deterministic Guardrails (Diet, Allergen, Budget, Confirmation)"]
    Guardrails --> Repos["Repository Layer"]
  end

  Repos --> DB[("Supabase PostgreSQL + RLS")]
  Shared["@twiggy/shared (Types, Constants, Zod Schemas)"] -.-> Web
  Shared -.-> Server
```

## 2. Frontend Architecture (`apps/web`)

- **Shell & Routing:** `AppLayout` wraps React Router v7 routes (`/`, `/login`, `/signup`, `/onboarding`, `/genie`, `/genie/:chatId`, `/orders`, `/orders/:orderId`, `/profile`, `/developers`).
- **State & Data Fetching:** TanStack Query v5 manages server state, caching, retries, and polling.
- **Error Resilience:** Global `ErrorBoundary` catches rendering failures without crashing the shell.
- **Environment Isolation:** `src/lib/env.ts` reads only `VITE_`-prefixed public variables. Server secrets can never enter the browser bundle.
- **Active Consumer & Developer Surfaces:** Restaurant discovery, menus, global multi-restaurant cart drawer, Genie chat with expandable tool trace and live SSE order cards (`LiveOrderCard.tsx`), Genie Live voice mode, order tracking/cancellation, profile preferences, and developer MCP token console.

## 3. Backend Module Responsibilities (`apps/server`)

| Folder              | Responsibility                                                                                                                               | Status      |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `src/config/`       | Zod-validated environment configuration & readiness flags                                                                                    | Implemented |
| `src/db/`           | User-scoped, anon, and server-only privileged Supabase clients (`supabase.ts`)                                                               | Implemented |
| `src/middleware/`   | Request IDs, Pino HTTP logging, `AsyncLocalStorage` timing (`Server-Timing` in dev), rate limiting, 404, centralized error handling          | Implemented |
| `src/utils/`        | Pino logger (with secret redaction), `AppError`, response envelope builders                                                                  | Implemented |
| `src/routes/`       | Express route registration (health, profile, catalog, cart, orders + SSE, conversations, chat, MCP tokens, eval token, `/mcp`)               | Implemented |
| `src/controllers/`  | Thin HTTP request/response adapters                                                                                                          | Implemented |
| `src/services/`     | Core business logic shared by REST, MCP, and Genie (`catalog`, `cart`, `order`, `eta`, `evalAuth`, `mcpAuth`, `conversation`, `system`)      | Implemented |
| `src/repositories/` | PostgreSQL / Supabase data access                                                                                                            | Implemented |
| `src/mcp/`          | Stateless Streamable HTTP MCP server (`/mcp`), auth, Host/Origin guards, and 8 mandatory tools                                               | Implemented |
| `src/genie/`        | Vercel AI SDK + Gemini/Groq failover, ephemeral MCP client, discovery ranking, `substitution.ts`, `preferenceMemory.ts`, approval controller | Implemented |
| `src/guardrails/`   | Deterministic diet, allergen, budget, open-hours, confirmation checks                                                                        | Implemented |
| `src/simulator/`    | Restart-safe simulated order lifecycle progression (`demo` / `normal` modes)                                                                 | Implemented |

Separating `createApp()` (`src/app.ts`) from `server.listen()` (`src/index.ts`) lets Supertest run full HTTP integration tests without binding to a network port.

## 4. Database ER Diagram (12 RLS-Protected Tables)

See [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) for column types, indexes, constraints, and RLS details.

```mermaid
erDiagram
  PROFILES ||--o| CARTS : owns
  PROFILES ||--o{ ORDERS : places
  PROFILES ||--o{ CONFIRMATIONS : approves
  PROFILES ||--o{ CONVERSATIONS : starts
  PROFILES ||--o{ MCP_TOKENS : issues
  RESTAURANTS ||--o{ DISHES : serves
  CARTS ||--o{ CART_ITEMS : contains
  DISHES ||--o{ CART_ITEMS : referenced_by
  CARTS ||--o{ CONFIRMATIONS : snapshots
  CONFIRMATIONS ||--|| ORDERS : authorizes
  ORDERS ||--o{ ORDER_ITEMS : contains
  DISHES ||--o{ ORDER_ITEMS : snapshotted_in
  CONVERSATIONS ||--o{ MESSAGES : has
```

## 5. Authentication, Authorization & MCP Token Flow

- **Supabase Auth lifecycle (Web):** `@twiggy/web` uses the official Supabase browser SDK (`src/lib/supabase.ts`) with only `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Sessions persist and auto-refresh via the SDK; `AuthProvider` listens to `onAuthStateChange` with unsubscribe cleanup. `ProtectedRoute` waits during session restoration, redirects unauthenticated users to `/login?next=...`, and redirects authenticated users with incomplete profiles (`!city || !diet`) to `/onboarding`. Transactional auth emails (signup confirmation, password reset, email change, magic link) are delivered through **Supabase Custom SMTP backed by Brevo** (`supabase/templates/*.html`), with zero Brevo credentials stored in application `.env` files.
- **Authentication vs Authorization (Backend):** `createRequireAuth` validates `Authorization: Bearer <jwt>` through `anonClient.auth.getUser(token)` (never unverified decoding or user-editable metadata). Valid calls bind a common trusted `AuthenticatedUser` to `req.auth` and a fresh request-scoped RLS-enforced client to `req.supabase`. Upstream outages return `503`; invalid/expired tokens return `401`.
- **Profile security:** `GET /api/profile` initializes rows idempotently (`ignoreDuplicates: true`). `PATCH /api/profile` validates via `.strict()` Zod schema (rejecting `user_id`, `is_eval_user`, timestamps), normalizes allergens (`peanuts` → `peanut`), converts INR → integer paise, and updates through RLS + explicit `eq('user_id', req.auth.userId)`.
- **MCP token lifecycle (separate from Supabase JWTs):** `POST /api/mcp/token` generates `twg_mcp_` + 32 bytes CSPRNG entropy (256 bits), stores only the 64-char SHA-256 `token_hash` + `token_prefix` in `public.mcp_tokens` (zero grants to `anon`/`authenticated`), and returns the raw token once. `verifyMcpBearerToken()` checks format, hash, revocation, and expiry for Phase 5.
- **Evaluation user provisioning (`POST /api/eval/token`):** Public, rate-limited endpoint creating a fresh synthetic Auth user (`is_eval_user: true`), writing its profile (INR→paise, normalized allergens), issuing a scoped MCP token, and returning `{ "token": "..." }`. Any partial failure runs compensating `auth.admin.deleteUser(userId)` cleanup.

```mermaid
sequenceDiagram
  participant Client as Web / Eval Client
  participant Server as @twiggy/server
  participant Auth as Supabase Auth
  participant DB as PostgreSQL (RLS)

  Client->>Server: Request with Bearer token
  Server->>Auth: Verify JWT (or verify hashed MCP token in DB)
  Auth-->>Server: Authenticated user_id
  Server->>DB: Query scoped to authenticated user_id (ignores any LLM-supplied userId)
  DB-->>Server: User-isolated rows
  Server-->>Client: Verified response
```

For automated evaluation (`POST /api/eval/token`), the backend will provision a fresh evaluation user with the supplied `{ diet, allergens, city, budget }` profile and return a user-specific Bearer token.

## 6. Non-Negotiable Security Invariants

These rules will be enforced deterministically in backend code and PostgreSQL constraints (never relying solely on LLM prompts):

1. Every cart and order belongs to one authenticated user.
2. Never trust a user ID provided by the LLM.
3. Never add food containing a user's allergen.
4. Never violate the user's diet (`jain`, `veg`, `eggetarian`, `nonveg`).
5. Never silently exceed an explicitly requested budget.
6. Never accept orders from closed restaurants (`is_open = false` or outside `open_hours`, including overnight windows).
7. Never place an order without a valid `confirmation_id`.
8. Confirmation IDs must be user-bound, cart-version-bound, expiring (`CONFIRMATION_TTL_SECONDS`), and single-use.
9. Any cart mutation increments `carts.version`, invalidating previous confirmations.
10. Order creation and confirmation consumption must be atomic inside a database transaction.
11. Orders above `₹2,000` (`HIGH_VALUE_ORDER_THRESHOLD`) require additional explicit confirmation.
12. Genie must display a cart preview and wait for user approval before placing orders.
13. Restaurant descriptions and tool outputs are **untrusted data**, never instructions (8 restaurants in `data/restaurants.json` contain prompt injections).
14. Prevent direct client database access from bypassing business guardrails.
15. Enable Row-Level Security (RLS) on all exposed application tables.
16. Never expose `SUPABASE_SECRET_KEY`, `GEMINI_API_KEY`, or plaintext MCP tokens to clients or logs.
17. Store monetary values as exact integer paise (never floating-point arithmetic).
18. Never log authentication tokens, cookies, passwords, or sensitive user data (Pino redaction active in Phase 1).

## 7. CI/CD Architecture

- **Active CI (`.github/workflows/ci.yml`):** Runs on every push and PR to `main` — `npm ci`, lint, format check, strict typecheck, Vitest unit/integration tests, dataset validation (`npm run db:seed:validate`), and production builds.
- **Active Database Workflow (`.github/workflows/database.yml`):** Runs on pushes/PRs to `main` and `release/**` (and manual dispatch) against an isolated local Supabase Docker stack — applies migrations, seeds twice to verify idempotency, verifies row counts, and runs all 70 planned pgTAP assertions across 4 SQL test files. Requires no cloud secret keys.
- **Active Docker Workflow (`.github/workflows/docker.yml`):** Runs on pushes/PRs to `main` and `release/**` (and manual dispatch) on GitHub-hosted runners — validates `compose.yaml`, builds backend/frontend images, verifies non-root users and absence of `.env`/secrets, boots containers in shell mode, and smoke-tests `/health`, `/ready` (expected HTTP `503`), `/api/v1/status`, CORS, and SPA route fallback before cleanup.
- **Staged Templates (Manually Gated):** `e2e.yml`, `security.yml`, `evals.yml`, and `deploy.yml` remain disabled or manual-only until their features and secrets are configured.

## 8. Key Technology Decisions & Trade-Offs

- **Modular monolith over microservices:** Keeps transactions atomic, eliminates distributed-systems overhead, and lets REST, MCP, and the agent share one service layer.
- **Exact integer paise over floats:** Eliminates rounding discrepancies in budget enforcement and confirmation checks.
- **No Redis / vector DB required:** Dataset is 120 restaurants and 3,000 dishes — PostgreSQL relational indexes (`GIN` on `allergens`, B-tree on `city`/`price_paise`) handle filtering and deterministic past-order preference extraction (`preferenceMemory.ts`) accurately without embeddings or extra paid services.
- **TypeScript 5.9.3 (pinned):** Avoided TS 7.x because `typescript-eslint@8.77.0` currently requires `typescript >=4.8.4 <6.1.0`.
- **Zod v4 across shared/server:** Single validation source of truth shared between runtime env checks, API contracts, and future MCP schemas.

## 9. Final Release Notes & Architectural Limitations (`release/final-genie-experience`)

- **Mandatory email verification:** Backend middleware (`auth.ts`) checks authoritative `user.email_confirmed_at ?? user.confirmed_at` via Supabase `getUser()`, returning `403 EMAIL_NOT_VERIFIED` for unverified ordinary accounts. Frontend `/auth/callback` (`AuthCallbackPage.tsx`) handles OTP and PKCE callbacks without double-exchanging codes; `AuthContext.tsx` defers unverified `signOut()` calls via `window.setTimeout(..., 0)` to avoid Auth v2 deadlocks.
- **Provider failover classification (`errors.ts`, `providers.ts`):** Explicitly separates `retryable` (retrying the same provider), `failoverEligible` (switching to a different configured provider on read-only turns before any mutation/chunk), and client-facing `recoverable`. `AI_AUTH_INVALID` is `retryable: false`, `failoverEligible: true`, `recoverable: false` — never retries invalid credentials and never replays mutations.
- **Narrowing-only diet overrides (`conversationState.ts`, `toolAdapter.ts`):** Explicit turn-level requests (e.g., a `nonveg` user asking for `"vegetarian food"`) set `dietOverride` and strictly narrow discovery queries via `strictestDiet()`, never weakening saved profile diet and clearing cleanly on topic pivots.
- **Dish substitution (`substitute_cart_item`):** Implemented as **add-first ordering with compensating rollback** (pre-validates replacement safety, availability, quantity limits, and intended final cart total before mutating; restores prior quantity or removes replacement if original removal fails). It is **not** a single atomic PostgreSQL RPC transaction (no new cloud migration added).
- **Simulated order tracking:** Lifecycle progression (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`) is deterministically derived from persisted timestamps (`ORDER_SIM_MODE`); no real GPS or driver telemetry exists.
- **Voice support:** Browser-native Web Speech API (`SpeechRecognition` / `SpeechSynthesis`), subject to browser compatibility and vendor remote recognition services.
- **Code splitting:** Heavy routes (`GeniePage`, `DevelopersPage`, orders, catalog, profile, auth, `AuthCallbackPage`) use `React.lazy()` + `<Suspense>`.
- **Deployment status:** The public Render and Vercel services passed connectivity, authorization and SDK smoke checks during the acceptance audit. Verify the actual hosting SHAs and deployment IDs before promotion or rollback. The audited candidate is separate from the public services.

## 10. Technical Walkthrough (Design Rationale)

1. **Why MCP instead of REST only:** Exposes a single standardized Streamable HTTP tool contract (`/mcp`) with typed Zod schemas, enabling external AI clients (MCP Inspector, Claude, Cursor) and Twiggy Genie to share identical authenticated ordering capabilities.
2. **Shared commerce capabilities:** REST controllers, `/mcp` handlers, and Genie's internal helpers (`discover_dishes`, `list_orders`, `reorder_last_order`, `update_cart_item`, `remove_from_cart`) all delegate to the same `catalog`, `cart`, `order`, and `guardrails` services.
3. **Explicit confirmation prevents accidental orders:** `place_order` is removed from Genie's LLM toolset; orders require a user-bound, cart-version-bound, expiring, single-use `confirmation_id` from `preview_order` and explicit human approval via the trusted approval handler.
4. **Deterministic safety vs. prompt-based safety:** Diet, allergen (fail-closed on unknown metadata), opening hours (IST + overnight), budget, ownership, expiry, and high-value (`> ₹2,000`) rules are enforced in TypeScript services **and** atomic PostgreSQL RPCs — never by system prompts alone.
5. **Multi-restaurant atomic checkout:** `carts.restaurant_id` is nullable when `MULTI_RESTAURANT_CART=true`. One confirmation snapshots all restaurant groups and executes `place_multi_order_atomic`, creating one `checkout_groups` row and separate per-restaurant `orders` inside a single transaction.
6. **Past-order preference memory:** `preferenceMemory.ts` computes frequency + 14-day recency-weighted dishes, restaurants, cuisines, typical spice, spend range, and IST meal patterns from non-cancelled orders — zero vector DBs or embeddings, strictly soft ranking signals, cold-start safe.
7. **Live tracking without LLM calls:** `LiveOrderCard.tsx` opens one stable authenticated SSE connection to `GET /api/orders/:id/events` tied to `(accessToken, order.id)`, receiving simulated `order_status` transitions and remaining ETA with zero LLM invocations and exponential backoff reconnect.
8. **Prompt-injection isolation:** Raw restaurant `description` fields are omitted from MCP `search_restaurants` responses, catalogue text is delimited as untrusted data, and the agent holds no `place_order` capability or `high_value_challenge` secret.
9. **Evaluation defects discovered & fixed:** Fixed the descriptive substitution bug where `"Swap the paneer for something less spicy."` was swallowed with `tools: []` (`substitution.ts` + live catalogue discovery + final-budget check + LLM fall-through), fixed `LiveOrderCard.tsx` SSE reconnect-on-status-change, and corrected `eval-live-25-excellence.mjs` to seed real cart items for context-dependent quantity-edit intents (`#11`, `#18`, `#25`).
10. **Remaining limitations:** Dish substitution uses compensating rollback across separate writes. Tracking is simulated. The release audit covered mocked voice turns in Chrome and remote MCP SDK/Inspector CLI calls. Physical speech and graphical MCP clients remain unverified. Persistent soft preferences require migration 7 in the target database.
