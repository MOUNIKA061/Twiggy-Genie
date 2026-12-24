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
