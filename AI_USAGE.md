# AI Usage Log

This document records actual AI assistance used during development.

## Phase 1 — Foundation & Application Shell (2026-12-24)

### Task Performed

- Workspace and toolchain inspection (`Node v22.19.0`, `npm 10.9.3`, `Git 2.53.0`).
- Verification of npm package compatibility and peer dependencies (notably pinning `typescript@5.9.3` to satisfy `typescript-eslint@8.77.0` and `@types/node@22.20.8` to match Node 22).
- Inspection of the supplied Twiggy dataset (`data/` copied unchanged from `D:\1797832421911-twiggy_genie_v1\twiggy_genie_v1`).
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
