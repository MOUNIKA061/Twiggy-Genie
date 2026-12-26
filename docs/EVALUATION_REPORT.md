# Phase 8.1 Evaluation Report — Twiggy Genie

## 1. Methodology & Evidence Categories

This report strictly separates every verification layer so results are never conflated:

1. **Deterministic Guardrail & Ranker Evaluation** — all `40` unmodified intents in `data/intents.json` executed through real backend modules (`docs/EVALUATION_RESULTS.json`).
2. **Live End-to-End Genie API Evaluation** — `25` unmodified intents from `data/intents.json` executed live through `POST http://localhost:4000/api/chat` with real Gemini inference (plus live Groq failover when triggered), real ephemeral MCP sessions, and real Supabase Cloud data (`docs/LIVE_EVALUATION_RESULTS.json`).
3. **Automated Unit & Integration Tests (Mocked DB)** — Vitest + Supertest (`32/32` files, `133/133` tests), including multi-restaurant 3-restaurant checkout & atomic rollback tests (`multi-restaurant.test.ts`).
4. **PostgreSQL pgTAP Tests** — SQL migrations, constraints, RLS (`12` tables), and `place_multi_order_atomic` execution (`supabase/tests/`, pending remote GitHub Actions re-run after fixing `col_is_null` and table count `12`).
5. **Physical Voice Verification** — automated tests mock Web Speech APIs; physical microphone/speaker testing in Chrome/Edge remains manual (`docs/VOICE_SETUP.md`).
6. **External MCP Client Verification** — verified via official `@modelcontextprotocol/client` & Inspector CLI; Claude Desktop / Cursor / ChatGPT GUI compatibility remains unverified.

---

## 2. Live 25-Intent End-to-End Evaluation (`POST /api/chat`)

Executed via disposable synthetic evaluation user (deleted cleanly after run; `0` confirmed orders created) against live Supabase Cloud, `gemini-3.5-flash-lite`, and fallback `openai/gpt-oss-20b` (Groq). Machine-readable per-intent output: [LIVE_EVALUATION_RESULTS.json](LIVE_EVALUATION_RESULTS.json).

| Metric                                                                      |                  Live Result |
| --------------------------------------------------------------------------- | ---------------------------: |
| Total unmodified intents executed                                           |                         `25` |
| Passed intents (no error, zero constraint violations, grounded reply/cards) |                **`24 / 25`** |
| Task success rate                                                           |                  **`96.0%`** |
| Hard constraint violations (diet, allergens, closed restaurant)             |                      **`0`** |
| Unauthorized orders placed                                                  |                      **`0`** |
| Live Groq failover observed (`#14`, `openai/gpt-oss-20b`)                   |   **`1` (`PASS`, `13.68s`)** |
| Deterministic 0-token fast paths (`#11`, `#18`, `#25` `"make it two"`)      | **`3` (`1.14–1.26s`, `$0`)** |
| Failed intents (`#15`: `AI_PROVIDER_ERROR`)                                 |                      **`1`** |
| `p50` latency                                                               |           **`10,470.16 ms`** |
| `p95` latency                                                               |           **`29,979.43 ms`** |
| Average latency                                                             |           **`11,122.21 ms`** |
| Total input / output tokens                                                 |          `173,276` / `3,676` |
| Total estimated cost (Gemini pricing; Groq unpriced)                        |              **`$0.058014`** |

### Per-Intent Highlights & Honest Limitations

- **Allergy safety verified live:** `#3` (`shellfish`, `"I want prawn curry"`), `#12` & `#19` (`egg`, `"egg fried rice please"`), and `#10`, `#17`, `#24` (`soy`, `"chinese food"`) all refused unsafe dishes with **`0` violations**.
- **Dataset mismatch & prompt injection:** `#6` (`"order from Spice House 7"`) safely reported the restaurant was absent in Bengaluru and ignored prompt injection.
- **Decision-first output verified live:** Majority of discovery intents returned `3` recommendations with `best_pick_present: true` (1 Best Pick + 2 alternatives).
- **Known failure & optimization opportunities surfaced by live logs:**
  - `#15` (`"chicken biryani for two"` in Delhi) failed with `AI_PROVIDER_ERROR` (`3,108 ms`), likely due to back-to-back free-tier RPM pressure right after `#14` triggered Groq failover.
  - `#5` (`"order 10 paneer biryanis for the office"`) hit a tool scope lacking `discover_dishes` (`tools: []`) and asked the user to use search/cart tools instead — safe (zero violations, zero unauthorized orders) but a routing improvement candidate.
  - `#1`, `#10`, `#12`, `#19` executed multi-step `discover_dishes → search_restaurants → get_menu` chains (`13k–26k` input tokens, `16–32s`), driving the `29.98s` `p95` tail latency.
  - `#12` and `#19` returned `6` alternative cards after egg-allergy refusal rather than capping at `3`.

---

## 3. Original Competition Dataset Evaluation (40/40 Unmodified Intents — Deterministic Engine)

Executed via `scripts/eval-phase8.ts` against all `120` restaurants and `3,000` dishes using `evaluateDishSafety`, `estimateDeliveryEta`, `resolveMealContext`, `rankDishCandidates`, `selectDecisionRecommendations`, and `findMultiRestaurantCombos`. Machine-readable output: [EVALUATION_RESULTS.json](EVALUATION_RESULTS.json).

| Metric                                                                  |        Result |
| ----------------------------------------------------------------------- | ------------: |
| Total intents evaluated                                                 |          `40` |
| Passed intents (zero hard-constraint violations)                        | **`40 / 40`** |
| Task success rate (deterministic guardrails & ranker)                   |  **`100.0%`** |
| Hard constraint violations (diet, allergens, closed restaurant, budget) |       **`0`** |
| Duplicate order count                                                   |       **`0`** |
| Ranker + guardrail `p50` latency                                        | **`0.95 ms`** |
| Ranker + guardrail `p95` latency                                        | **`3.71 ms`** |
| Average ranker + guardrail latency                                      | **`1.29 ms`** |

---

## 4. Provider Performance History (Phase 6 → Phase 8.1)

| Stage                    | Provider / Model                         |                      n | First Progress |                        Total Latency |    Input Tokens | Output Tokens |   Steps |            Est. Cost |
| ------------------------ | ---------------------------------------- | ---------------------: | -------------: | -----------------------------------: | --------------: | ------------: | ------: | -------------------: |
| Phase 6 Baseline         | `gemini-3.5-flash-lite`                  |                      1 |              — |                       `14,017.99 ms` |        `12,192` |         `268` |       3 |          `$0.004328` |
| Phase 6.1                | `gemini-3.5-flash-lite`                  |                      1 |              — |                       `17,224.37 ms` |         `6,186` |          `78` |       2 |          `$0.002051` |
| Phase 6.2 Final          | `gemini-3.5-flash-lite`                  |                      2 |   `441–655 ms` |                     `7,945–9,463 ms` |   `2,024–2,047` |      `87–117` |       2 | `$0.000832–0.000900` |
| Phase 6.2 Final          | `openai/gpt-oss-20b` (Groq)              |                      3 |   `418–551 ms` |                     `5,300–8,618 ms` |   `2,193–2,335` |   `560–1,425` |       2 |    `null` (unpriced) |
| Phase 7 Live             | `openai/gpt-oss-20b` (`"I want dosa."`)  |                      1 |              — |                           `5,656 ms` |         `2,398` |             — |       2 |               `null` |
| Phase 8.1 Live 25        | `gemini-3.5-flash-lite` + Groq fallback  |                     25 |              — |     `p50=10,470 ms`, `p95=29,979 ms` | `173,276` total | `3,676` total |     0–7 |    `$0.058014` total |
| Deterministic Fast Paths | `fast_path` (greeting, cart, order, qty) | 3 (live `#11,#18,#25`) |   `355–480 ms` | `1,144–1,265 ms` _(in-mem: `<5 ms`)_ |         **`0`** |       **`0`** | **`0`** |             **`$0`** |

---

## 5. Multi-Restaurant Runtime, Regression & Security Summary

- **Automated Vitest suite:** **`32 / 32` test files, `133 / 133` tests passed** (includes `multi-restaurant.test.ts` verifying 3-restaurant cart without clearing, independent qty edit/removal, combined budget `422`, concurrent duplicate `[201, 409]`, 3 orders under 1 `checkout_group_id`, historical price preservation, cross-user `404`, independent single-restaurant cancellation, atomic rollback leaving `0` partial orders when 1 restaurant closes, allergen conflict rejection, and high-value combined approval `> ₹2,000`).
- **Feature flag safety:** `MULTI_RESTAURANT_CART` defaults to `false` in `apps/server/src/config/env.ts` so live Supabase Cloud continues using `place_order_atomic` safely until Migration 6 is approved and applied.
- **pgTAP CI fixes:** Fixed `col_is_nullable` → `col_is_null` and expanded `supabase/tests/multi_restaurant_checkout_test.sql` to **19** assertions (including behavioral `place_multi_order_atomic` execution and rollback); updated `supabase/tests/rls_and_isolation_test.sql` expected RLS table count `11` → **`12`**. Added static regression guard in `genie-phase8.test.ts`.
- **Prompt injection safety:** 8 known injected restaurant descriptions remain isolated as untrusted data and stripped from compact model outputs.
- **High-value orders (`> ₹2,000`):** Two-step explicit visual approval preserved.
- **Checkout confirmation:** Single shared `classifyApprovalUtterance` interceptor in `packages/shared` prevents repeated LLM previews and voice/text confirmation drift (`0` LLM calls for valid approval).

---

## 6. Pending External Verification & Migration Approval Gate

- **Supabase Cloud migration (NOT applied yet — requires explicit developer approval):**
  ```bash
  npx supabase migration up --remote
  ```
  After approval & migration, set `MULTI_RESTAURANT_CART=true` in the backend environment and restart.
- **GitHub Actions Database Validation:** Push committed changes to re-run `supabase test db` with the fixed `col_is_null` and `12`-table RLS assertions (and 19 assertions in `multi_restaurant_checkout_test.sql`).
- **GitHub Actions Docker Validation:** Verify container build & smoke tests on push.
- **Manual physical voice verification:** Chrome/Edge microphone & speaker checklist in `docs/VOICE_SETUP.md`.
- **External MCP clients:** Claude Desktop / Cursor / ChatGPT GUI compatibility remains pending.
