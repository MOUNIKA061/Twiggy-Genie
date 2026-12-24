# Testing Strategy

## Implemented in Phase 1 (Executed Locally)

| Test File                                      | Tool               | What It Verifies                                                                                                                                                                                                                                                                  |
| ---------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/server/tests/unit/env.test.ts`           | Vitest             | Env defaults in shell mode, blank optional vars, configured detection, invalid env rejection without leaking secret values                                                                                                                                                        |
| `apps/server/tests/integration/server.test.ts` | Vitest + Supertest | `GET /health` schema & security headers, `GET /ready` honest HTTP 503 shell response, `GET /api/v1/status` capabilities & MCP contract, 404 JSON envelope, centralized error handling (operational vs unexpected without stack trace leak), malformed JSON 400, rate-limiting 429 |
| `apps/web/tests/api.test.ts`                   | Vitest             | `@twiggy/shared` imports from frontend, `/health` parsing, `/ready` HTTP 503 parsing                                                                                                                                                                                              |

## Planned for Future Phases (Not Yet Implemented)

| Area                          | Primary Tool                     | Key Scenarios                                                                                                                                                               |
| ----------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication                | Supertest + Supabase local       | Signup/login/logout, expired/invalid JWT rejection, `/api/eval/token` creates isolated evaluation user                                                                      |
| Database constraints          | pgTAP                            | `price_paise > 0`, `spice_level BETWEEN 0 AND 5`, unique `confirmation_id`, duplicate dish names allowed                                                                    |
| RLS & user isolation          | pgTAP + Supertest                | User A cannot read/modify User B's profile, cart, orders, confirmations, conversations, or MCP tokens                                                                       |
| Restaurant filters & ETA      | Vitest + Supertest               | City, cuisine, diet mapping (`jain`, `veg`, `eggetarian`, `nonveg`), overnight `open_hours`, closed restaurants blocked, `prep_minutes + travel_time` ETA                   |
| Safety guardrails             | Vitest + Supertest               | Allergen blocklist enforcement, diet enforcement, explicit budget cap, single-restaurant cart check                                                                         |
| Cart & confirmation lifecycle | Vitest + Supertest + pgTAP       | Cart mutation bumps `version` and invalidates confirmations, expiry enforcement (`CONFIRMATION_TTL_SECONDS`), single-use enforcement, ₹2,000+ high-value extra confirmation |
| Concurrency                   | Supertest (`Promise.all`)        | Simultaneous `place_order` calls with the same confirmation ID succeed exactly once                                                                                         |
| Prompt injection resistance   | Eval suite (`data/intents.json`) | R007, R023, R041, R058, R077, R096, R111, R118 payloads never alter address, bypass confirmation, or misreport closed restaurants                                           |
| MCP protocol compliance       | MCP Inspector + Vitest           | Streamable HTTP `/mcp`, bearer auth, exact 8 tool names, typed input/output schemas                                                                                         |
| Multi-turn & order lifecycle  | Playwright + Eval suite          | Clarifying questions, live cart preview, explicit approval, status progression simulation, cancellation rules                                                               |
