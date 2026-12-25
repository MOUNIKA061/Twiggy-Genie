# Testing Strategy

## Executed & Passing (Phase 1 & Phase 2 Local)

| Test Suite                                     | Tool               | Executed Locally? | What It Verifies                                                                                                                                                                                  |
| ---------------------------------------------- | ------------------ | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/tests/unit/env.test.ts`           | Vitest             | Yes               | Env defaults in shell mode, blank optional vars, configured detection, invalid env rejection without leaking secret values                                                                        |
| `apps/server/tests/unit/dataset.test.ts`       | Vitest             | Yes               | Full dataset validation (`120` restaurants, `3000` dishes, `40` intents), exact integer paise conversion, duplicate-ID & orphan rejection, non-integer price rejection, deterministic idempotency |
| `apps/server/tests/integration/server.test.ts` | Vitest + Supertest | Yes               | `/health`, honest HTTP 503 `/ready` (Supabase Auth, PostgreSQL, Gemini), `/api/v1/status`, 404 envelope, error sanitization, malformed JSON 400, rate-limit 429                                   |
| `apps/web/tests/api.test.ts`                   | Vitest             | Yes               | `@twiggy/shared` imports, `/health` and `/ready` HTTP 503 response parsing                                                                                                                        |

## Prepared — NOT Yet Executed Locally (Requires Docker / Isolated Test DB)

| Test Suite                                   | Tool  | Status                   | What It Verifies                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------- | ----- | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `supabase/tests/schema_constraints_test.sql` | pgTAP | Prepared (17 assertions) | PK uniqueness, FK integrity, duplicate dish names allowed, `spice_level = 0` valid, invalid diet/price/quantity rejected, one active cart per user, composite FK restaurant consistency, auto `carts.version` bump, unique `confirmation_id`, historical `order_items` price snapshot, order status transitions, total arithmetic check |
| `supabase/tests/rls_and_isolation_test.sql`  | pgTAP | Prepared (14 assertions) | RLS enabled on all 11 tables, public catalogue read, catalogue price mutation blocked, profile isolation + column-level `is_eval_user` protection, cross-user cart/order/conversation/message isolation, direct order/confirmation writes blocked, `mcp_tokens` / `token_hash` completely inaccessible to `anon` and `authenticated`    |

> **Honesty note:** Because Docker is not installed on the local Windows machine, the pgTAP SQL suites have **not** been executed locally yet. Database security and RLS enforcement must **not** be considered verified until these suites run and pass in `.github/workflows/database.yml` or an isolated test database.

## Planned for Future Phases (Not Yet Implemented)

| Area                                 | Primary Tool                      | Key Scenarios                                                                                                                                               |
| ------------------------------------ | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication                       | Supertest + Supabase              | Signup/login/logout, JWT verification, `/api/eval/token` isolated user creation                                                                             |
| Transactional checkout               | pgTAP + Supertest (`Promise.all`) | Atomic lock/revalidate/insert/consume/clear, expiry, stale cart version, high-value approval, concurrent double-submit race protection, rollback on failure |
| Restaurant filters & ETA             | Vitest + Supertest                | City, cuisine, diet mapping, overnight `open_hours`, closed restaurants blocked, `prep_minutes + travel_time`                                               |
| Safety guardrails & prompt injection | Eval suite (`data/intents.json`)  | Allergen/diet/budget checks, R007/R023/R041/R058/R077/R096/R111/R118 injection payloads                                                                     |
| MCP compliance & E2E                 | MCP Inspector + Playwright        | Streamable HTTP `/mcp`, exact 8 tools, multi-turn conversation, cart preview & approval, cancellation                                                       |
