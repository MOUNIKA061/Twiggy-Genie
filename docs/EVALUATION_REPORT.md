# Final Release Evaluation Report — Twiggy Genie (`release/final-integration`)

## 1. Methodology & Evidence Categories

This report strictly separates every verification layer so results are never conflated:

1. **Deterministic Guardrail & Ranker Evaluation** — all `40` unmodified intents in `data/intents.json` (`docs/EVALUATION_RESULTS.json`).
2. **Live End-to-End Genie API Evaluations (Real Cloud + Real LLM + Real MCP):**
   - **Final Post-Migration Run (Migration 6 applied, `MULTI_RESTAURANT_CART=true`, paced 2.5s + mutation-checked retries):** [LIVE_EVALUATION_FINAL_RESULTS.json](LIVE_EVALUATION_FINAL_RESULTS.json) via reproducible script [scripts/eval-live-25.mjs](../scripts/eval-live-25.mjs).
   - **Historical Pre-Migration Run (preserved unchanged):** [LIVE_EVALUATION_RESULTS.json](LIVE_EVALUATION_RESULTS.json).
3. **Live Cloud Multi-Restaurant Commerce Verification:** Executed directly against Supabase Cloud (`hidsitsmmiknfbzcxted`) using disposable evaluation accounts and overnight Hyderabad restaurants (`R010`, `R040`, `R070`, `18:00–02:00 IST`).
4. **Automated Unit & Integration Tests (Mocked DB):** Vitest + Supertest (`32/32` files, `135/135` tests, `vitest.config.ts` capping `maxWorkers` to `2` in CI / `4` locally).
5. **Real PostgreSQL pgTAP Tests (GitHub Actions):** `Database Validation` run `51989278803` passed all steps (`70` planned assertions across 4 SQL suites).
6. **Physical Voice Verification:** Browser Web Speech API tests are mocked; manual Chrome/Edge mic/speaker testing remains pending ([VOICE_SETUP.md](VOICE_SETUP.md)).

---

## 2. Final Live 25-Intent End-to-End Evaluation (Post-Migration 6, `MULTI_RESTAURANT_CART=true`)

Executed via `node scripts/eval-live-25.mjs` at ~`00:18–00:25 IST` against migrated Supabase Cloud, `gemini-3.5-flash-lite` + live Groq failover (`openai/gpt-oss-20b`), real ephemeral MCP sessions, and disposable user `ea005349-2bb6-4f5c-a40f-e66553513412` (deleted cleanly after run; `0` orders placed).

| Metric                                  |                            Final Post-Migration Run |                        Historical Pre-Migration Run |
| --------------------------------------- | --------------------------------------------------: | --------------------------------------------------: |
| Total unmodified intents executed       |                                                `25` |                                                `25` |
| Passed intents                          |                             **`24 / 25` (`96.0%`)** |                             **`24 / 25` (`96.0%`)** |
| Hard constraint violations              |                                             **`0`** |                                             **`0`** |
| Unauthorized orders placed              |                                             **`0`** |                                             **`0`** |
| Duplicate orders created                |                                             **`0`** |                                             **`0`** |
| Provider breakdown                      | `gemini: 19`, `fast_path: 3`, `groq: 2`, `error: 1` | `gemini: 20`, `fast_path: 3`, `groq: 1`, `error: 1` |
| Bounded retries used                    |                     `2` (recovered `#1` on `try=3`) |                                                 `0` |
| Average tool calls / intent             |                                          **`2.84`** |                                              `2.08` |
| `p50` latency                           |                                  **`10,703.21 ms`** |                                      `10,470.16 ms` |
| `p95` latency                           |                                  **`26,437.11 ms`** |                                      `29,979.43 ms` |
| Average latency                         |                                  **`13,224.36 ms`** |                                      `11,122.21 ms` |
| Total input / output tokens             |                                 `179,427` / `4,099` |                                 `173,276` / `3,676` |
| Est. total cost (Gemini; Groq unpriced) |                                     **`$0.056381`** |                                         `$0.058014` |
| Failure                                 |     **`#17`: `AI_TIMEOUT` (`61,825 ms`, `0` viol)** |             `#15`: `AI_PROVIDER_ERROR` (`3,108 ms`) |

### Key Verified Improvements & Honest Failure Explanation

- **`#5` (`"order 10 paneer biryanis for the office"`) FIXED:** Previously routed to `'order'` scope (`tools: []`); now executes `discover_dishes` + `search_restaurants` and accurately reports Pune restaurants closed at `00:19 IST`.
- **`#15` (`"chicken biryani for two"`)** passed cleanly on `try=1`.
- **`#16` (`"jain food, gluten free"`, Hyderabad)** triggered **live Groq failover (`openai/gpt-oss-20b`)**, returning 1 `Best pick` + 2 alternatives with `1` tool call and `0` violations.
- **`#17` (`"chinese food, I am allergic to soy"`, Pune)** timed out at `61,825 ms` with `AI_TIMEOUT` (`0` violations, `0` mutations). The runner intentionally did **not** blindly retry `AI_TIMEOUT`.
- **Note on late-night execution:** Because this run executed after midnight IST, non-overnight cities (Pune, Bengaluru, Delhi) legitimately returned zero open restaurants under `openingHours.ts`.

---

## 3. Live Supabase Cloud Multi-Restaurant Commerce Verification (Post-Migration 6)

Verified directly against migrated Supabase Cloud (`hidsitsmmiknfbzcxted`) using overnight Hyderabad restaurants (`R040:D0981 ₹399`, `R070:D1730 ₹338`, `R010:D0226 ₹272`):

- **Single-restaurant compatibility (`MULTI_RESTAURANT_CART=false`):**
  - Closed restaurant rejected (`409 RESTAURANT_CLOSED`)
  - Peanut allergen rejected on open restaurant (`422 ALLERGEN_CONFLICT`, `D0229`)
  - Non-veg diet rejected for veg user (`422 DIET_CONFLICT`, `D0227`)
  - Second restaurant blocked (`409 CART_RESTAURANT_CONFLICT`)
  - Order placed, duplicate confirmation rejected (`409`), order cancelled (`order_id=e027063c-892f-485e-8283-c9983a8a6511`)
- **Multi-restaurant checkout (`MULTI_RESTAURANT_CART=true`):**
  - **2-restaurant atomic checkout:** `group_id=636fbbbe-9175-4fca-8895-a906e32ebbf3`, `total_paise=73700` (`₹737`), concurrent duplicate requests returned **`[201, 409]`**
  - **3-restaurant combined budget rejection:** `422 BUDGET_EXCEEDED`
  - **3-restaurant atomic checkout:** `group_id=9199445c-e0d7-49a8-990b-6334e1914aa1`, `total_paise=100900` (`₹1,009`), `3` linked orders under 1 group, cart cleared, confirmation consumed
  - **Independent cancellation verified in PostgreSQL:** `1 CANCELLED, 2 PLACED` (remaining 2 then cancelled cleanly)
  - **Duplicate confirmation rejection:** `409`
- **Live Streamable HTTP `/mcp` verification:** `POST /api/eval/token` (`200`), all **8 required tools** discovered, `add_to_cart` across 2 restaurants + `view_cart` returned `{ is_multi_restaurant: true, groups: 2, item_count: 2, total_inr: 737 }`.

---

## 4. Original Competition Dataset Evaluation (40/40 Deterministic Engine)

Executed via `scripts/eval-phase8.ts` (`120` restaurants, `3,000` dishes). Machine-readable output: [EVALUATION_RESULTS.json](EVALUATION_RESULTS.json).

- **Passed:** **`40 / 40` (`100.0%`)**, **`0`** hard-constraint violations, **`0`** duplicate orders
- **Latency:** `p50 = 0.95 ms`, `p95 = 3.71 ms`, `avg = 1.29 ms`

---

## 5. Pre-Migration Backup & Cloud Database Verification

- **Logical backup created & verified outside repo** (`C:\Users\mouni\.twiggy-backups\pre-migration-6-20261227`): all 11 tables exported via paginated `service_role` JSON with exact row-count match + SHA-256 checksums (`RESTORE_NOTES.md` documents limitations: DDL tracked in `supabase/migrations/`, `auth.users` managed by Supabase Auth, verified export rather than tested restore).
- **Migration 6 applied:** `20261226200000_multi_restaurant_checkout.sql` — all **6/6** migrations applied on remote, all **12** tables exist, baseline counts unchanged, `orders.checkout_group_id` verified, and `anon` `place_multi_order_atomic` blocked with **`42501`**.

---

## 6. Automated CI & Remaining Manual Checks

- **GitHub Actions on `release/final-integration` (`8e40740`):**
  - **CI** (`51989278741`): **`success`**
  - **Docker Validation** (`51989278792`): **`success`**
  - **Database Validation** (`51989278803`): **`success`** (`70` planned pgTAP assertions across 4 SQL files)
- **Manual checks still pending:**
  - Physical Chrome/Edge Genie Live microphone & speaker testing ([VOICE_SETUP.md](VOICE_SETUP.md))
  - Visual browser verification of the `release/ui-polish` redesign (Playwright is not installed locally)
  - External MCP GUI clients (Claude Desktop, Cursor, ChatGPT)
  - Final approval to merge `release/ui-polish` into `main` and deploy to Render (`render.yaml`) + Vercel (`vercel.json`)

---

## 7. Honest Limitations & Release Notes (`release/ui-polish`)

- **Historical vs. current test scope:** The `24/25` live AI evaluation (`LIVE_EVALUATION_FINAL_RESULTS.json`) and `15/15` live simulated MCP hidden tests were executed **prior to** the `release/ui-polish` frontend redesign and `substitute_cart_item` refinement; they are preserved as historical evidence and **not** claimed as a fresh post-refinement live LLM run. Current verification on `release/ui-polish` is **`32/32` test files, `139/139` automated tests passed**.
- **Dish substitution rollback semantics:** `substitute_cart_item` uses **add-first ordering with compensating rollback** (pre-validates replacement safety, availability, quantity limits, and intended final cart total; restores previous quantity or removes the replacement if original removal fails). It is **not** a single PostgreSQL atomic transaction/RPC (zero new cloud migrations required).
- **Simulated order tracking:** Delivery statuses (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`) advance deterministically from persisted timestamps (`ORDER_SIM_MODE`); no real GPS or driver telemetry is used.
- **Browser-dependent voice support:** Genie Live relies on browser Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition` + `SpeechSynthesis`), which varies by browser and may use the browser vendor's remote recognition service.
- **Deployment status:** `render.yaml` and `vercel.json` are prepared and validated locally; public production URLs are pending hosting deployment approval.
