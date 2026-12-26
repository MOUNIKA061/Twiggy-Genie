# Phase 8 Evaluation Report — Twiggy Genie

## 1. Methodology

This report strictly separates **deterministic guardrail/ranker evaluations** (all 40 unmodified dataset intents in `data/intents.json`) from **live LLM/cloud benchmarks** (`gemini-3.5-flash-lite` and `openai/gpt-oss-20b` against Supabase Cloud) and **mocked unit/integration tests**. Machine-readable per-intent results are stored in [EVALUATION_RESULTS.json](EVALUATION_RESULTS.json).

---

## 2. Original Competition Dataset Evaluation (40/40 Unmodified Intents — Deterministic Engine)

Executed via `scripts/eval-phase8.ts` against all 120 restaurants and 3,000 dishes using the real `evaluateDishSafety`, `estimateDeliveryEta`, `resolveMealContext`, `rankDishCandidates`, `selectDecisionRecommendations`, and `findMultiRestaurantCombos` modules:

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

> **Honest caveat:** This 40/40 score measures **deterministic backend safety, ETA, and ranking correctness**, NOT 40 live LLM end-to-end conversations (which were bounded to preserve free-tier Gemini/Groq quotas).

---

## 3. Live Provider Performance Comparison (Phase 6 → Phase 8)

| Stage                    | Provider / Model                         |   n |   First Progress |                              Total Latency |      Input Tokens | Output Tokens |   Steps |                Est. Cost |
| ------------------------ | ---------------------------------------- | --: | ---------------: | -----------------------------------------: | ----------------: | ------------: | ------: | -----------------------: |
| Phase 6 Baseline         | `gemini-3.5-flash-lite`                  |   1 |                — |                             `14,017.99 ms` |          `12,192` |         `268` |     `3` |              `$0.004328` |
| Phase 6.1                | `gemini-3.5-flash-lite`                  |   1 |                — |                             `17,224.37 ms` |           `6,186` |          `78` |     `2` |              `$0.002051` |
| Phase 6.2 Final          | `gemini-3.5-flash-lite`                  |   2 |     `441–655 ms` |                           `7,945–9,463 ms` | **`2,024–2,047`** |      `87–117` |     `2` | **`$0.000832–0.000900`** |
| Phase 6.2 Final          | `openai/gpt-oss-20b` (Groq)              |   3 |     `418–551 ms` |                       **`5,300–8,618 ms`** | **`2,193–2,335`** |   `560–1,425` |     `2` |        `null` (unpriced) |
| Phase 7 Live             | `openai/gpt-oss-20b` (`"I want dosa."`)  |   1 |                — |                             **`5,656 ms`** |       **`2,398`** |             — |     `2` |                   `null` |
| Deterministic Fast Paths | `fast_path` (greeting, cart, order, qty) |   — | **`355–480 ms`** | **`513–759 ms`** _(local in-mem: `<5 ms`)_ |           **`0`** |       **`0`** | **`0`** |                 **`$0`** |

---

## 4. Regression & Security Summary

- **Automated Vitest suite:** **`30 / 30` test files, `127 / 127` tests passed** (includes all prior Phase 1–7 tests plus Phase 8 weighted ranking, decision mode, multi-restaurant combos, shared approval classifier, greeting fast path, and SQL migration invariants).
- **Prompt injection safety:** 8 known injected restaurant descriptions (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`) remain isolated as untrusted data and stripped from compact model outputs.
- **High-value orders (`> ₹2,000`):** Two-step explicit visual approval preserved.
- **Checkout confirmation:** Single shared `classifyApprovalUtterance` interceptor in `packages/shared` prevents both repeated LLM previews and voice/text confirmation drift.

---

## 5. Pending External Verification

- Applying forward-only SQL migration `supabase/migrations/20261226200000_multi_restaurant_checkout.sql` to Supabase Cloud (requires **explicit developer approval**).
- Executing `supabase/tests/multi_restaurant_checkout_test.sql` (pgTAP) in GitHub Actions **Database Validation**.
- Running GitHub Actions **Docker Validation** after pushing changes.
- Manual Chrome/Edge microphone & speaker testing of Genie Live (`docs/VOICE_SETUP.md`).
- Full 40-intent **live LLM** evaluation run (optional post-deadline/quota increase).
