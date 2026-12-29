# AI Usage Log

This document records actual AI assistance used during development.

## Acceptance audit (2026-12-27)

Codex inspected the source and deployment-facing contracts, added focused regressions, ran clean builds and live evaluations, and checked real SDK/Inspector and headless Chrome flows using disposable accounts. The live MCP run revealed a missing order-group database projection that the original test double masked. The live intent grader was tightened so a nonempty reply or question cannot by itself earn task success. CI, PostgreSQL and Docker workflow evidence is tied to the tested source SHA. Real inbox delivery and physical microphone behavior were outside the available evidence.

## Phase 1 — Foundation & Application Shell (2026-12-24)

### Task Performed

- Workspace and toolchain inspection (`Node v22.19.0`, `npm 10.9.3`, `Git 2.53.0`).
- Verification of npm package compatibility and peer dependencies (notably pinning `typescript@5.9.3` to satisfy `typescript-eslint@8.77.0` and `@types/node@22.20.8` to match Node 22).
- Inspection of the supplied Twiggy dataset under `data/` (copied unchanged from the competition archive).
- Scaffolding of the npm workspaces monorepo (`@twiggy/shared`, `@twiggy/server`, `@twiggy/web`).
- Implementation of the Express 5 backend foundation (`/health`, `/ready`, `/api/v1/status`, Zod env validation, Helmet, CORS, rate limiting, request IDs, Pino redaction, centralized error handler, graceful shutdown).
- Implementation of the React 19 + Vite 8 + Tailwind v4 frontend shell with live backend connectivity diagnostics and honest placeholder routes.
- Creation of Phase 1 automated tests (Vitest + Supertest), active CI workflow, staged CD/security/eval/database workflow templates, and architecture/data-dictionary documentation.

### AI-Generated Contributions

- Monorepo configuration, shared schemas/constants/types, backend middleware and services, frontend layout/pages/API client, unit/integration test suites, workflow YAML files, and Markdown documentation.
- Automated Node.js inspection script used to analyze `data/restaurants.json`, `data/dishes.json`, `data/intents.json`, and CSV files, surfacing 8 prompt-injected descriptions, 882 duplicate `(restaurant_id, name)` dish entries, `spice_level = 0`, overnight `open_hours`, and the intent `#6` restaurant name mismatch.

### Developer Review

- Pending user review of Phase 1 structure, data dictionary findings, and proposed Phase 2 database schema before proceeding.

### Tests Performed

- Actual execution results are recorded in the Phase 1 completion report (only executed commands are reported).

### Known Limitations

- No database connection, SQL migrations, seeding, authentication, Commerce API endpoints, MCP server tools, or Gemini AI integration exist in Phase 1.
- GitHub Actions workflows for database, E2E, CodeQL, evals, and deployment are staged as disabled/manual templates.
- `apps/web` uses minimal accessible UI primitives inspired by shadcn/ui; full shadcn component installation is deferred to UI-heavy phases.

## Phase 2 — Database Foundation, Security & Dataset Seeding (2026-12-25)

### Task Performed

- Verified existing Supabase CLI (`supabase@3.8.0` pinned in root `package.json`), `supabase/config.jsonc` (Postgres 17), linked project metadata (`Twiggy-Genie`, ref `hidsitsmmiknfbzcxted`, PG `17.12.0.012`), and confirmed Docker is unavailable locally.
- Re-verified `data/restaurants.json` (120), `data/dishes.json` (3,000), `data/intents.json` (40), CSV line counts, and dataset anomalies.
- Generated 4 timestamped SQL migrations and 2 pgTAP test files using the installed Supabase CLI (`migration new`, `test new`).
- Implemented normalized schema for all 11 tables, declarative composite-FK cart restaurant consistency, partial unique active-cart index, RLS on every table, explicit `REVOKE`/`GRANT` least-privilege access, column-level `profiles` update grant, and `SECURITY INVOKER` triggers with `search_path = ''`.
- Added Zod-validated dataset transformer (`scripts/lib/dataset.ts`), idempotent non-destructive seeder (`scripts/seed.ts`), and count verifier (`scripts/verify-db.ts`) plus root npm scripts (`db:seed:validate`, `db:seed`, `db:verify`).
- Added reusable Supabase client factory (`apps/server/src/db/supabase.ts`) separating anon, user-scoped, and privileged server-only clients, and upgraded `/ready` to perform a real lightweight database read against `public.restaurants`.
- Updated `@twiggy/shared` constants, schemas, and types, expanded CI (`ci.yml`), activated isolated local-Docker CI (`database.yml`), and updated docs.

### Developer Review

- Pending review before applying migrations or seeding against the cloud Supabase project (`hidsitsmmiknfbzcxted`).

### Known Limitations

- Cloud migrations and seeding were intentionally **not** executed automatically.
- pgTAP tests were **not** executed locally because Docker is unavailable; they are prepared for `.github/workflows/database.yml` or an isolated test database.
- Official generated TypeScript database types (`supabase gen types --remote`) remain pending until remote migrations are applied.

## Phase 2.5 — Application Containerization & Docker CI (2026-12-26)

### Task Performed

- Added multi-stage non-root Dockerfiles (`docker/backend.Dockerfile`, `docker/frontend.Dockerfile`), unprivileged Nginx SPA config (`docker/nginx.conf`), root `compose.yaml`, comprehensive `.dockerignore`, and optional `docker:*` npm scripts.
- Made backend host binding explicitly configurable (`HOST`, default `0.0.0.0`) so containers accept forwarded traffic cleanly while preserving native `npm run dev`.
- Added `.github/workflows/docker.yml` (`Docker Validation`) running Compose validation, image builds, non-root & secret-absence checks, shell-mode runtime smoke tests (`/health`, `/ready` 503 contract, `/api/v1/status`, CORS, SPA fallback), log capture, and cleanup.
- Created `docs/DOCKER_SETUP.md` and updated `README.md`, `ARCHITECTURE.md`, and `AI_USAGE.md`.

### Known Limitations

- Docker and Podman are not installed on the local development laptop, so Docker image builds and container runtime smoke tests are pending verification in GitHub Actions once committed and pushed.

## Phase 3 — Authentication, User Management & MCP Token Infrastructure (2026-12-26)

### Task Performed

- Reused existing Phase 2 schema (`public.profiles`, `public.mcp_tokens`) with zero new migrations required.
- Installed `@supabase/supabase-js@2.121.0` (exact pin matching server) in `@twiggy/web`.
- Extended `@twiggy/shared` with allergen alias normalization (`peanuts` → `peanut`), strict profile/MCP/eval Zod schemas, and shared `ProfileDbRow` / `McpTokenDbRow` types.
- Implemented Express Bearer JWT auth middleware (`apps/server/src/middleware/auth.ts`) using official `auth.getUser(token)`, distinguishing `401` vs `503`, creating request-scoped RLS-enforced Supabase clients.
- Implemented profile repository/service/controller (`GET /api/profile`, `PATCH /api/profile`) with idempotent initialization, INR→paise conversion, and `.strict()` mass-assignment protection.
- Implemented CSPRNG 256-bit MCP token generation, SHA-256 hash-only storage, one-time reveal, per-user CRUD (`POST /api/mcp/token`, `GET /api/mcp/tokens`, `DELETE /api/mcp/token/:id`), and reusable `verifyMcpBearerToken()` for Phase 5.
- Implemented public rate-limited `POST /api/eval/token` with fresh synthetic user creation, `is_eval_user: true` profile creation, scoped MCP token issuance, and compensating `deleteAuthUser` cleanup on partial failures.
- Implemented frontend Supabase browser client, `AuthProvider`/`useAuth`, `ProtectedRoute`, and complete pages (`/login`, `/signup`, `/forgot-password`, `/reset-password`, `/onboarding`, `/profile`, `/developers`).
- Added deterministic backend integration tests (`auth-profile.test.ts`, `mcp-eval.test.ts`) and frontend contract tests (`auth.test.ts`).

### Known Limitations

- Real end-to-end Supabase Auth email/session round-trips and password reset delivery require manual verification against the configured Supabase Cloud project and dashboard redirect URL settings.
- Frontend React DOM rendering tests (jsdom / Testing Library / Playwright) are deferred until browser test tooling is installed.

## Phase 3.1 — Brevo Transactional Email Integration (2026-12-26)

### Task Performed

- Created 4 branded, mobile-responsive HTML email templates under `supabase/templates/` (`confirm-signup.html`, `reset-password.html`, `change-email.html`, `magic-link.html`) preserving official Supabase GoTrue variables (`{{ .ConfirmationURL }}`, `{{ .Email }}`, `{{ .NewEmail }}`, `{{ .SiteURL }}`).
- Added `apps/web/src/lib/authErrors.ts` (friendly error mapping, anti-enumeration wording, query/hash expired-link parsing) and `apps/web/src/hooks/useCooldown.ts` (60-second resend cooldown).
- Enhanced `AuthContext`, `SignupPage`, `LoginPage`, `ForgotPasswordPage`, and `ResetPasswordPage` with `supabase.auth.resend()`, verification-pending view, cooldown timers, double-submit protection, and expired/invalid link handling.
- Added `docs/EMAIL_SETUP.md` documenting Brevo Custom SMTP vs REST API key, sender/domain verification, dashboard setup, redirect URLs, rate limits, and manual verification steps.
- Added deterministic tests (`apps/web/tests/auth-email.test.ts`) verifying error mapping, link parsing, and all 4 templates.

### Known Limitations

- Real email delivery through Brevo Custom SMTP is **pending** manual Supabase Dashboard configuration and live inbox verification.
- Zero new dependencies or migrations were added; no Brevo keys are stored in app `.env` files.

## Phase 4 — Commerce API, Deterministic Guardrails, Atomic Checkout & Order Lifecycle (2026-12-26)

### Task Performed

- Generated one minimal migration (`supabase/migrations/20261225225731_atomic_checkout_and_order_rpc.sql`) defining `SECURITY INVOKER` backend-only RPCs `public.place_order_atomic` and `public.cancel_order_atomic` with `search_path = ''`, deterministic row locking (`confirmations -> carts -> profiles -> restaurants -> dishes`), and `REVOKE ALL` from `PUBLIC, anon, authenticated`.
- Added shared commerce Zod schemas, DTOs, and city fallback coordinates (`packages/shared/src/schemas/commerce.ts`).
- Implemented reusable guardrails (`openingHours.ts` with `Asia/Kolkata` + overnight windows, `dietAllergen.ts` refusing unknown/missing allergens), Haversine ETA service (`eta.service.ts`), restart-safe lifecycle simulator (`orderLifecycle.ts`), and modular commerce repositories/services/controllers (`catalog`, `cart`, `order`) without Express dependencies in business logic.
- Implemented server-side high-value (`> ₹2,000`) challenge approval (`POST /api/orders/confirmations/:id/approve-high-value`) using SHA-256 + `timingSafeEqual`.
- Added minimal working manual React commerce UI (`/restaurants`, `/restaurants/:id`, live `CartPanel`, `/orders`, `/orders/:orderId`).
- Added unit tests (`guardrails-eta.test.ts`), integration tests (`commerce.test.ts`), and 8 new pgTAP assertions (`supabase/tests/commerce_rpc_test.sql`).
- Documented API contracts and Phase 5 MCP tool mapping in `docs/COMMERCE_API.md`.

### Known Limitations

- The new RPC migration (`20261225225731_atomic_checkout_and_order_rpc.sql`) has **not** been applied to Supabase Cloud yet (awaiting developer approval).
- Real PostgreSQL concurrency/rollback tests in `supabase/tests/commerce_rpc_test.sql` require GitHub Actions (`Database Validation`) because Docker is unavailable locally.

## Phase 4.1 — Performance Optimization & Responsive Cart Experience (2026-12-26)

### Task Performed

- Profiled baseline read-only latencies against the running server (`GET /health`, `GET /api/restaurants?city=Bengaluru`, `GET /api/restaurants/R001/menu`), isolating ~250–275 ms India-to-Tokyo Supabase RTT per sequential query as the primary latency floor.
- Added request-scoped `AsyncLocalStorage` performance instrumentation (`apps/server/src/utils/requestTiming.ts`, `apps/server/src/middleware/timing.ts`) emitting Pino timing fields and development-only `Server-Timing` headers.
- Cached stateless singleton `anon` and `admin` Supabase clients while preserving strictly per-request user-scoped clients (`apps/server/src/db/supabase.ts`).
- Parallelized independent DB lookups and eliminated redundant re-reads across `catalog.service.ts`, `cart.service.ts`, and `order.service.ts` (`placeOrder` wave 1 now fetches confirmation + cart + profile concurrently).
- Wrapped repository queries in `measureDbCall()` and improved `mapRpcError()` / `errorHandler.ts` to map missing RPC migrations (`PGRST202` / `42883`) to `503 DATABASE_MIGRATION_MISSING` without leaking raw SQL or secrets.
- Added centralized user-scoped TanStack Query key factory (`apps/web/src/lib/queryKeys.ts`), cache clearing on logout/user switch in `AuthContext.tsx`, and pure optimistic cart logic + serialized FIFO mutation queue (`apps/web/src/lib/cartOptimistic.ts`, `apps/web/src/hooks/useCart.ts`).
- Upgraded `CartPanel`, `RestaurantMenuPage`, `RestaurantsPage`, `OrdersPage`, `OrderDetailPage`, and `DevelopersPage` with skeleton loaders, per-dish pending spinners, immediate preview invalidation on cart edits, checkout disabled while syncing, and direct `setQueryData` reconciliation (eliminating redundant `GET /api/cart` refetches).
- Added `scripts/benchmark.ts`, backend timing/diagnostics integration tests (`perf-diagnostics.test.ts`), frontend optimistic cart tests (`cart-optimistic.test.ts`), and `docs/PERFORMANCE.md`.

### Known Limitations

- Authenticated write benchmarks (`POST /api/cart/items`, `PATCH`, `DELETE`, `preview`, `place_order`) were intentionally not run against Supabase Cloud without an approved disposable test account; reproducible instructions are included in `docs/PERFORMANCE.md`.
- Kept official `anonClient.auth.getUser(accessToken)` for cryptographic verification and revocation safety rather than introducing local JWT caching.

## Phase 5 — Remote Streamable HTTP MCP Server, Authentication & Tool Integration (2026-12-26)

### Task Performed

- Installed pinned official MCP TypeScript v2 packages in `@twiggy/server`: `@modelcontextprotocol/server@2.6.0`, `@modelcontextprotocol/node@2.1.3` (runtime), and `@modelcontextprotocol/client@2.6.0` (dev dependency for real-HTTP protocol tests). Zero LLM SDKs added.
- Added shared strict Zod v4 MCP tool input schemas and types (`packages/shared/src/schemas/mcp.ts`, `packages/shared/src/types/mcp.ts`) rejecting unknown fields such as spoofed `user_id`, client-supplied prices, and `high_value_approved: true`.
- Enhanced `dietAllergen.ts` with `resolveEffectiveDiet()` (never weakens saved restrictions) and `catalog.service.ts` / `catalog.repository.ts` to support dish-level `max_price` and user allergen filtering in a single batched query (no N+1).
- Implemented stateless Streamable HTTP MCP server under `apps/server/src/mcp/` (`server.ts`, `transport.ts`, `auth.ts`, `context.ts`, `errors.ts`, `registry.ts`, and all 8 tools in `tools/`), serving both modern `2026-07-28` and legacy `2025-era` stateless Streamable HTTP clients with per-request `McpServer` instances and `AsyncLocalStorage` request-scoped trusted identity.
- Added Host DNS-rebinding protection (`validateHostHeader`), exact Origin allowlist validation (`MCP_ALLOWED_ORIGINS` / `MCP_ALLOWED_HOSTS`), dedicated `/mcp` CORS middleware (skipping global REST CORS), and sanitized Pino timing/tool logs.
- Stripped `high_value_challenge` from MCP `preview_order` output so external LLM/MCP clients cannot self-approve high-value orders above `₹2,000`.
- Updated `DevelopersPage.tsx` with environment-aware `/mcp` endpoint URL, transport/auth summary, copyable generic client config, Inspector command (`npx @modelcontextprotocol/inspector@2.21.0`), and tool directory.
- Added unit tests (`mcp-auth.test.ts`, `mcp-tools.test.ts`), real-HTTP protocol/security/commerce integration suites (`mcp-protocol.test.ts`, `mcp-security.test.ts`, `mcp-commerce-flow.test.ts`) using `@modelcontextprotocol/client`, plus shared deterministic test helper (`inMemoryCommerceDb.ts`).
- Added `docs/MCP_SETUP.md` and `docs/MCP_TOOLS.md`, and updated `README.md`, `ARCHITECTURE.md`, and `AI_USAGE.md`.

### Known Limitations

- The original external India AI Open Round 2 problem statement document is not stored in this repository; requirements verification is limited to `data/README.md`, `ARCHITECTURE.md`, and `docs/COMMERCE_API.md`.
- OAuth 2.1 / RFC 9728 MCP authorization is not implemented (bearer token auth only).
- External client compatibility (Claude Desktop, Cursor, ChatGPT) has not been manually verified yet.
- Real PostgreSQL concurrency/rollback tests remain in pgTAP (`supabase/tests/`) and require GitHub Actions because Docker is unavailable locally.
- High-value order approval requires trusted web app interaction (`POST /api/orders/confirmations/:id/approve-high-value`) and cannot be completed solely through the 8 MCP tools.

## Phase 6 — Genie AI Agent, MCP Integration, Streaming & Safe Ordering (2026-12-26)

### Task Performed

- Installed pinned dependencies in `@twiggy/server`: `ai@7.1.20`, `@ai-sdk/google@4.0.149`, and promoted `@modelcontextprotocol/client@2.6.0` to runtime dependencies (0 vulnerabilities).
- Added shared Genie Zod v4 schemas and types (`packages/shared/src/schemas/genie.ts`, `packages/shared/src/types/genie.ts`).
- Implemented conversation repository/service (`conversation.repository.ts`, `conversation.service.ts`) reusing existing `public.conversations` and `public.messages` with zero new migrations.
- Implemented Genie backend (`apps/server/src/genie/`): `model.ts` (Gemini provider + verified `gemini-2.5-flash` cost table), `systemPrompt.ts` (minimal privacy-safe prompt), `errors.ts`, `stream.ts` (proxy-safe SSE), `mcpClient.ts` (ephemeral user-scoped MCP token delegation with `finally` revocation and SSRF-safe endpoint resolution), `discovery.ts` (dish-level ETA filtering/ranking), `conversationState.ts` (bounded history + recommendation references), `approvalController.ts` (trusted approval state machine + two-step high-value approval outside LLM loop), `toolAdapter.ts` (dynamic MCP discovery excluding `place_order`, loop dedup, shared `cartService` edit helpers), and `agent.ts` (`streamText` + `stepCountIs`).
- Wired `POST /api/chat`, `GET/PATCH/DELETE /api/conversations`, and `POST /api/conversations/:id/approve`.
- Built responsive 3-section React Genie UI (`GeniePage.tsx`, `useGenieChat.ts`, `genieApi.ts`, and 7 components under `components/genie/`) with streaming text, expandable tool traces, numbered recommendation cards, explicit Approval Card, and live TanStack Query `CartPanel` synchronization.
- Added deterministic tests (`genie-discovery.test.ts`, `genie-approval.test.ts`, `genie-chat.test.ts` using `MockLanguageModelV4` against a live ephemeral HTTP `/mcp` server) and extended `inMemoryCommerceDb.ts` with `conversations`/`messages`.
- Added `docs/GENIE_ARCHITECTURE.md`, `docs/GENIE_SETUP.md`, `docs/GENIE_SAFETY.md`, and updated `README.md`, `ARCHITECTURE.md`, and `AI_USAGE.md`.

### Known Limitations

- Live Gemini smoke tests were **not** executed because `GEMINI_API_KEY` and `GEMINI_MODEL` are empty in `apps/server/.env`.
- Original external India AI Open Round 2 specification PDF remains unavailable in the repository.
- Live SSE order-tracking stream is deferred (reliable polling / restart-safe status evaluation remains active).
- Full 25+ intent evaluation suite (`data/intents.json`) is deferred to the evaluation phase.

## Phase 6.1 — Agent Intelligence, Context Awareness, Provider Failover & Performance (2026-12-26)

### Task Performed

- Installed pinned packages: `@ai-sdk/groq@4.0.102` (`@twiggy/server`) and `react-markdown@10.1.0` (`@twiggy/web`).
- Added deterministic order awareness (`list_orders` orchestration helper + `RECENT_ORDERS` snapshot + zero-token fast path for unambiguous tracking queries in `agent.ts`).
- Upgraded `orderLifecycle.ts` (`demo` vs `normal` mode, `ORDER_SIM_TIME_MULTIPLIER`, `computeRemainingEtaMinutes`) and added authenticated SSE endpoint `GET /api/orders/:id/events` with visual 5-step timeline & polling fallback in `OrderDetailPage.tsx`.
- Added `Asia/Kolkata` meal-context classification (`mealContext.ts`) using an injectable clock and upgraded `discovery.ts` + `discover_dishes` with parallel top-4 restaurant menu retrieval, round-robin restaurant diversity, and accurate `is_highest_rated`/`is_fastest`/`is_cheapest`/`meal_match` flags.
- Implemented optional Groq fallback provider + per-provider cooldown circuit breaker (`providers.ts`) with strict failover guard blocking replay after any state mutation or streamed chunk.
- Compacted system prompt and MCP tool results (`compactMcpResultForModel`) to reduce input token overhead and latency.
- Upgraded `MessageList.tsx` with `react-markdown` (`skipHtml`, custom Tailwind element map), progress/fallback indicators, and order cards; made empty desktop cart panel collapsible in `GeniePage.tsx`.
- Added Phase 6.1 unit and integration tests (`apps/server/tests/unit/genie-phase61.test.ts`, `apps/server/tests/integration/genie-phase61.test.ts`) and updated docs.

### Known Limitations

- Live Groq execution was **not** run because `GROQ_API_KEY` and `GROQ_MODEL` are not configured in `apps/server/.env`; failover is verified deterministically via `MockLanguageModelV4`.
- GitHub Actions runs (`database.yml`, `docker.yml`) still require remote push/trigger because local Docker is unavailable.

## Phase 7 — Genie Live Voice Mode, Conversation Restoration & Core Fixes (2026-12-26)

### Task Performed

- Diagnosed and fixed 3 compounding conversation-restoration defects in `useGenieChat.ts` and `GeniePage.tsx`: (1) TanStack Query cache hits skipped `queryFn` hydration side effects, (2) creating a first conversation at `/genie` never synced the URL to `/genie/:conversationId`, and (3) added `sessionEpochRef` guards, `done`-time detail cache invalidation, and `key={userId}` to prevent remounting mid-stream or accepting late SSE events from old chats.
- Implemented P0 deterministic absolute quantity semantics (`resolveQuantityEditIntent`: `"make it two"` → `SET 2`, `"add two more"` → `INCREMENT +2`, `"remove one"` → `DECREMENT -1`, ambiguous multi-item cart asks clarification) and backend `turn_id` + frontend rapid-submit deduplication.
- Expanded `classifyToolScope` to route explicit dish requests (`"I want dosa."`, `"Get me a biryani"`, `"I feel like eating noodles."`) to consolidated `discovery` scope.
- Added same-restaurant multi-category combined-meal budget discovery (`findSameRestaurantCombos` in `discovery.ts`, `required_categories` in `toolAdapter.ts`) and cross-turn constraint persistence (`extractActiveConstraints` in `conversationState.ts`).
- Built browser-native Web Speech API voice stack (`speech.d.ts`, `voiceFormat.ts`, `useSpeechRecognition.ts`, `useSpeechSynthesis.ts`, `useVoiceSession.ts`, `VoiceOrb.tsx`, `VoiceControls.tsx`, `VoiceTranscript.tsx`, `VoiceMode.tsx`) plus optional composer dictation and prominent **Genie Live** button — zero new paid dependencies or audio backend.
- Added deterministic tests (`apps/web/tests/voice.test.ts`, `apps/server/tests/unit/genie-phase7.test.ts`, `apps/server/tests/integration/genie-phase7.test.ts`), created `docs/VOICE_SETUP.md`, and updated docs.

### Known Limitations

- Automated voice tests mock Web Speech APIs; real microphone/speaker hardware testing requires manual verification in Chrome/Edge (checklist in `docs/VOICE_SETUP.md`).
- Browser speech recognition may transmit audio to the browser vendor's remote service; Hinglish code-switching accuracy depends on browser engine support.
- High-value orders (`> ₹2,000`) intentionally retain visual Step 1 approval on screen.
- GitHub Actions runs (`database.yml`, `docker.yml`) remain pending remote push/trigger.

## Phase 8 — Final Intelligence, Multi-Restaurant Commerce, Performance & Evaluation (2026-12-26)

### Task Performed

- Added weighted deterministic ranking engine (`DEFAULT_RANKING_WEIGHTS`: 30/30/15/15/10), adaptive priority weights (`fastest`, `cheapest`, `highest_rated`, `spicy`), decision-first `selectDecisionRecommendations` (1 `Best Pick` + up to 2 distinct alternatives), and cross-restaurant `findMultiRestaurantCombos` in `apps/server/src/genie/discovery.ts`.
- Unified text and voice confirmation logic into `packages/shared/src/utils/approval.ts` (`classifyApprovalUtterance`), wired into `useGenieChat.ts` so typing `"Yes, confirm my order"` executes checkout directly without re-calling Gemini or regenerating previews.
- Consolidated `ApprovalCard` into a single persistent slot inside `GeniePage.tsx` (eliminating duplicate mount flickering between `VoiceMode` and `MessageList`) and highlighted `Best pick` + `alternative_label` in `DishCard.tsx`.
- Added instant 0-token greeting fast path in `agent.ts`.
- Authored forward-only, non-destructive SQL migration `supabase/migrations/20261226200000_multi_restaurant_checkout.sql` (`public.checkout_groups`, nullable `orders.checkout_group_id`, nullable `carts.restaurant_id`, atomic `place_multi_order_atomic` RPC with RLS and explicit grants, safe invalidation of incompatible pending confirmations) plus pgTAP suite `supabase/tests/multi_restaurant_checkout_test.sql`. **Not applied to Supabase Cloud** (awaiting developer approval).
- Added backward-compatible `restaurant_groups` support in `packages/shared/src/schemas/commerce.ts` and multi-restaurant grouping display in `CartPanel.tsx`.
- Created reproducible 40-intent competition evaluation runner `scripts/eval-phase8.ts`, generating `docs/EVALUATION_RESULTS.json` (`40/40`, `0` constraint violations, `p50=0.95ms`, `p95=3.71ms`) and `docs/EVALUATION_REPORT.md`.
- Added Phase 8 unit and integration test suites (`genie-phase8.test.ts`).

### Known Limitations

- Forward-only migration `20261226200000_multi_restaurant_checkout.sql` has **not** been applied to Supabase Cloud yet; single-restaurant cart runtime remains active until approved and migrated.
- The 40/40 evaluation score reflects deterministic guardrail/ranker correctness, not 40 live LLM turns.
- Remote GitHub Actions runs (`database.yml`, `docker.yml`) and physical Chrome/Edge microphone/speaker verification remain pending.

## Phase 8.1 — Multi-Restaurant Runtime, pgTAP CI Fixes & Live 25-Intent Evaluation (2026-12-26)

### Task Performed

- Completed multi-restaurant cart and grouped checkout runtime across `cart.service.ts`, `order.service.ts`, `commerce.repository.ts`, `cart.controller.ts`, `approvalController.ts`, and `packages/shared/src/schemas/commerce.ts` behind `MULTI_RESTAURANT_CART` (default `false` until Migration 6 is approved and applied to Supabase Cloud).
- Implemented `place_multi_order_atomic` in `inMemoryCommerceDb.ts` and added `apps/server/tests/integration/multi-restaurant.test.ts` (3-restaurant cart, independent edit/remove, combined budget `422`, concurrent duplicate `[201, 409]`, historical price preservation, cross-user `404`, independent cancellation, atomic rollback on closed restaurant, allergen rejection, and high-value combined approval).
- Fixed GitHub Actions pgTAP failures: replaced invalid `col_is_nullable` with `col_is_null` and expanded `supabase/tests/multi_restaurant_checkout_test.sql` to 19 assertions (including behavioral `place_multi_order_atomic` rollback/execution); updated `supabase/tests/rls_and_isolation_test.sql` RLS table count `11` → `12`; added static regression guard in `genie-phase8.test.ts`.
- Executed live 25-intent end-to-end evaluation (`data/intents.json` #1–#25) through `POST /api/chat` against Supabase Cloud, `gemini-3.5-flash-lite`, and live Groq failover (`openai/gpt-oss-20b`): **`24/25` (`96.0%`), `0` constraint violations, `0` unauthorized orders, `p50=10,470 ms`, `p95=29,979 ms`, `$0.058014` est. cost** (`docs/LIVE_EVALUATION_RESULTS.json`, `docs/EVALUATION_REPORT.md`).

### Known Limitations

- Forward-only SQL migration `20261226200000_multi_restaurant_checkout.sql` has **not** been applied to Supabase Cloud yet (`MULTI_RESTAURANT_CART=false`).
- Intent `#15` hit `AI_PROVIDER_ERROR` during rapid back-to-back live evaluation; intent `#5` lacked `discover_dishes` in tool scope (`tools: []`); intents `#12`/`#19` returned 6 alternative cards after egg-allergy refusal.
- GitHub Actions `database.yml` and `docker.yml` require push/re-run to verify remotely; physical microphone/speaker testing and external MCP GUI clients remain pending.

## Final Release Integration, Cloud Migration 6 & Live Verification (2026-12-27)

### Task Performed

- Fixed GitHub Actions pgTAP failures (`col_is_null`, dynamic `rowsecurity = false = 0`, `tables_are` 12 tables, `policies_are` `checkout_groups_select_own`) on `main` (`0022cc1`) and merged behavioral `place_multi_order_atomic` assertions (2- & 3-restaurant checkout, combined total, historical price preservation) on `release/final-integration` (`8e40740`, `70` planned assertions — all 3 CI workflows green).
- Completed MCP multi-restaurant support (`add_to_cart`, `view_cart`, `preview_order`, `place_order`), multi-restaurant canonical snapshot hash & max ETA, `classifyToolScope` fix for `"order 10 paneer biryanis"`, multi-order fast-path summaries, `vitest.config.ts` worker cap (`maxWorkers: CI ? 2 : 4`), feature-flag rollback safety test, `docs/DEPLOYMENT.md`, and `docs/TECHNICAL_WALKTHROUGH.md`.
- Created and checksum-verified a paginated JSON logical backup of all 11 tables outside the Git repository, applied Migration 6 (`20261226200000_multi_restaurant_checkout.sql`) to Supabase Cloud (`hidsitsmmiknfbzcxted`), verified all 12 tables, unchanged counts, and `anon` RPC denial (`42501`).
- Verified live single-restaurant (`MULTI_RESTAURANT_CART=false`) and multi-restaurant (`MULTI_RESTAURANT_CART=true`) cloud checkouts (2-rest concurrent `[201, 409]`, 3-rest combined budget `422`, 3-rest atomic checkout, independent cancel `1 CANCELLED / 2 PLACED`, duplicate `409`) plus live `/mcp` 8-tool discovery and 2-restaurant cart.
- Saved reproducible `scripts/eval-live-25.mjs` and executed paced 25-intent live evaluation (`docs/LIVE_EVALUATION_FINAL_RESULTS.json`): **`24/25` (`96.0%`), `0` violations, `0` unauthorized/duplicate orders, `p50=10,703 ms`, `p95=26,437 ms`, `$0.056381` est. cost** (`#5` fixed; `#17` hit `AI_TIMEOUT`).

### Known Limitations

- Physical Chrome/Edge microphone/speaker testing and external MCP GUI clients (Claude Desktop, Cursor, ChatGPT) remain manual pending checks.
- Intent `#17` timed out at `61,825 ms` (`AI_TIMEOUT`, `0` violations) during late-night evaluation.
- Final merge into `main` and Render/Vercel production deployment awaited explicit release approval.

## Final Auth Hardening, Provider-Failover Refinement & Diet-Narrowing Fix (2026-12-27)

### Task Performed

- On `release/final-genie-experience`, fixed P0 production auth blockers (`6f984a0`): authoritative backend email verification (`403 EMAIL_NOT_VERIFIED`), dedicated `/auth/callback` route with PKCE single-exchange guard and open-redirect sanitization, deferred `signOut()` in `onAuthStateChange` to prevent Auth v2 deadlocks, post-signup verification screen, and replacement of the last `PhoneOff` icon with `Square` (`End session`).
- Refined provider-failover error classification (`errors.ts`, `providers.ts`, `agent.ts`): explicitly separated `retryable` (same provider), `failoverEligible` (switch provider on read-only turns before mutations/output), and client-facing `recoverable`. `AI_AUTH_INVALID` is now `retryable: false`, `failoverEligible: true`, `recoverable: false` with 3 new integration regression tests in `genie-phase61.test.ts` and expanded unit assertions in `genie-discovery.test.ts`.
- Caught and fixed a live P0 diet-narrowing defect where a `nonveg` user requesting `"Suggest vegetarian food under ₹400."` received `Rogan Josh` when Gemini omitted `diet: "veg"` — added narrowing-only `dietOverride` extraction (`conversationState.ts`) and `strictestDiet()` enforcement (`toolAdapter.ts`).
- Rebuilt and verified locally: `37/37` test files (`183/183` tests), `lint`, `typecheck`, `build`, `db:seed:validate`, `15/15` live MCP simulation, `25/25` live intents (`$0.041056`, `0` violations), `12/12` live challenge suite, and `7/7` targeted post-fix Step-3 Genie scenarios.

### Known Limitations

- Real inbox email verification click-through (pending manual Supabase Cloud Dashboard Site URL, Redirect URLs, and Confirm Email toggle), physical mobile microphone/speaker voice testing, and external MCP GUI clients remain pending manual checks.
- Order tracking uses deterministic timestamp simulation (no real GPS); dish substitution uses add-first compensating rollback rather than a single DB transaction.
- Merge into `main` and Render/Vercel deployment awaited explicit approval.

## Development-Time AI Assistance vs. Runtime AI Architecture

- **Development-time assistance:** AI coding assistants were used during planning, TypeScript/React/Express/SQL generation and refactoring, debugging, test authoring, and documentation drafting. Every change was reviewed against repository files and verified through automated tests (`40/40` files, `205/205` tests), GitHub Actions (`CI`, `Docker Validation`, `Database Validation`), and live checks against Supabase Cloud, Render, and Vercel.
- **Runtime AI architecture:** In production, Twiggy Genie invokes Google Gemini (`gemini-3.5-flash-lite`) via `@ai-sdk/google` with optional Groq failover (`openai/gpt-oss-20b`) via `@ai-sdk/groq` through the Vercel AI SDK. Safety enforcement (allergens, diet, opening hours, budgets, confirmation expiry, high-value approvals, ownership) runs deterministically in TypeScript and PostgreSQL rather than in LLM prompts.

## Final Integration, Migration 7 & Submission Documentation Pass (2026-12-27 to 2026-12-28)

### Task Performed

- Merged `release/final-profile-catalogue` (`9758662`) into `main` (`c1dab69`, `40/40` files, `205/205` tests, all 3 GitHub Actions workflows green).
- Applied approved Migration 7 (`20261227203000_profile_preferences.sql`) to Supabase Cloud (`hidsitsmmiknfbzcxted`) and ran `11/11` live production checks verifying preference persistence, PostgreSQL RLS isolation, all 8 MCP tools with typed `outputSchema`, atomic checkout, duplicate confirmation blocking, and cancellation.
- Updated `README.md`, `ARCHITECTURE.md` (10 Mermaid diagrams + 12-table SQL schema + trade-offs), `docs/MCP_SETUP.md`, `docs/GENIE_ARCHITECTURE.md`, and `AI_USAGE.md`, and archived the publicly accessible Engineering Design Document PDF at `docs/Twiggy_Genie_Engineering_Design.pdf`.

### Known Limitations

- The after-hours 25-intent live evaluation on `4cba4f2` recorded `13/25` expected outcomes (`10` no-match cases requiring review, `2` empty-cart quantity clarifications); preserved honestly in `README.md` and `docs/EVALUATION_REPORT.md`.
- Physical mobile voice acceptance, real inbox email click-through, and third-party MCP GUI clients remain manual checks.

## Intelligent Voice-First Two-Choice Refinement (`feat/genie-intelligent-voice-experience`, Uncommitted)

### Task Performed

- Upgraded `buildLocalVoiceWelcome()` and `useVoiceSession.ts` (`greetedSessionRef`) to play time-aware local greetings strictly once per new session with zero LLM calls; updated `buildConciseSpokenDiscoverySummary()` and `GenieLiveExperience.tsx` to present up to 2 options in exact card order.
- Added `TWO_CHOICE_RANKING_WEIGHTS` (`35/20/15/10/10/5/5`), `computeTwoChoiceScore()`, and `selectTwoChoiceRecommendations()` in `apps/server/src/genie/discovery.ts` (wired through `toolAdapter.ts` and `systemPrompt.ts`), retaining `DEFAULT_RANKING_WEIGHTS` for Phase 8 regression compatibility.
- Updated soft-preference conflict handling (`agent.ts`) to emit the friendly warning together with compatible recommendations in the same response without mutating `profiles.preferences` or authorizing checkout.
- Added zero-LLM continuous-loop fast paths (`parseRecommendationSelectionIntent()`, `isFinishOrderingIntent()`, `parseTotalOrderBudgetInr()`, `suggestMealPairing()`) and exact integer-paise `computeRemainingOrderBudgetInr()` tracking in `conversationState.ts`, plus clearer empty/ambiguous `"make it two"` clarifications without raw dish IDs.
- Added `apps/server/tests/unit/genie-two-choice.test.ts` and `apps/server/tests/integration/genie-continuous-loop.test.ts`, and updated `apps/web/tests/voice.test.ts`. Local verification passed `42/42` test files (`213/213` tests), `lint`, `typecheck`, `db:seed:validate`, and production `build`.
- Audit follow-up fixes: routed `add_to_cart` / `preview_order` selection and finish-ordering fast paths through authenticated ephemeral `/mcp` sessions (tokens revoked in `finally`); switched remaining-budget math to complete payable `total_paise` (including fees/discounts) and wired it into discovery; added structured `preference_alert` SSE + visual banners + spoken summary parity + dish/user/conversation-scoped one-time exceptions; expanded parallel cross-restaurant discovery comparison up to 6 restaurants with `withInFlightPublicDedup()`; fixed a real WCAG contrast bug in `DishCard.tsx` (`bg-brand-50/30` → solid `bg-brand-50`) caught in headless Chromium screenshots; added `genie-scenarios-a-to-g.test.ts` (all 7 scenarios A–G), `genie-memory-survival.test.ts` (10 memory conditions), `genie-behaviour-matrix.test.ts`, and `scripts/bench-genie-local.ts`.

### Known Limitations

- Live LLM evaluations (`13/25` after-hours on `4cba4f2`), production checks (`11/11` on `c1dab69`), and GitHub Actions workflows were **not** re-run on this uncommitted branch.
- Physical Android Chrome / iPhone Safari microphone and speaker testing remains pending.
