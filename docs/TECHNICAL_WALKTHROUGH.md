# Twiggy Genie — Technical Walkthrough

This document summarizes the key engineering decisions implemented in the Twiggy Genie repository using actual implementation details.

## 1. Why MCP Instead of Unrestricted Database Access

Exposing PostgreSQL credentials or raw SQL tools to an LLM creates severe injection, cross-user data leakage, and business-rule bypass risks. Instead, Twiggy exposes **exactly eight authenticated MCP tools** (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) over stateless Streamable HTTP at `/mcp` (`apps/server/src/mcp/`). Every external assistant and Genie itself go through the exact same application services and safety guardrails.

## 2. How Authenticated Tool Execution Works

- External clients pass `Authorization: Bearer <mcp-token>`.
- `apps/server/src/mcp/auth.ts` validates format, computes SHA-256 hash, checks `public.mcp_tokens` (never storing raw tokens), rejects revoked/expired tokens, and rejects Supabase service-role keys.
- `createMcpRouter` creates a **fresh per-request `McpServer` instance** and binds identity via Node.js `AsyncLocalStorage` (`apps/server/src/mcp/context.ts`). Tool arguments never carry trusted `user_id` values.
- For Genie web chat, `apps/server/src/genie/mcpClient.ts` mints a short-lived user-scoped ephemeral MCP token per turn and revokes it in a `finally` block.

## 3. Why Supabase PostgreSQL and RLS Were Selected

- Managed PostgreSQL gives ACID transactions, composite foreign keys (`cart_items_dish_restaurant_fk`), partial unique indexes (`carts_one_active_per_user_idx`), and row-level locking (`FOR UPDATE` / `FOR SHARE`).
- Row-Level Security (RLS) is enabled on **every** public table (`12` tables including `checkout_groups`), verified dynamically by `supabase/tests/rls_and_isolation_test.sql`.
- Direct `INSERT`/`UPDATE`/`DELETE` on `orders`, `confirmations`, and `checkout_groups` are revoked from `anon` and `authenticated`; privileged RPCs (`place_order_atomic`, `place_multi_order_atomic`, `cancel_order_atomic`) are granted strictly to `service_role`.

## 4. How Multi-Restaurant Checkout Works

- Migration `20261226200000_multi_restaurant_checkout.sql` adds `public.checkout_groups`, nullable `orders.checkout_group_id`, and nullable `carts.restaurant_id`.
- Runtime is feature-flagged behind `MULTI_RESTAURANT_CART` (default `false` until the cloud migration is approved and applied).
- Adding a dish from a second restaurant keeps existing items, groups cart items by restaurant, and calculates combined totals and max ETA across groups.
- Explicit `replace_cart: true` remains supported for backward compatibility with single-restaurant MCP contracts.

## 5. Why Atomic Transactions Matter

Inside `place_multi_order_atomic` (PostgreSQL transaction):

1. Locks confirmation, cart, profile, every restaurant (`ORDER BY restaurant_id`), and every dish (`ORDER BY dish_id`) to prevent deadlocks and race conditions.
2. Revalidates expiry, single-use, cart version, snapshot hash, availability, diet, allergens, live prices, combined budget, and high-value approval (`> ₹2,000`).
3. Inserts `1` `checkout_groups` row, `N` per-restaurant `orders`, and immutable `order_items` snapshots.
4. Consumes the confirmation and clears/converts the cart.
5. If **any** restaurant or dish fails, the entire transaction rolls back — leaving **zero partial orders**.

## 6. How Confirmation IDs Prevent Stale and Duplicate Checkout

- `previewOrder` creates a short-lived `confirmations` row storing `cart_version`, `approved_total_paise`, canonical `snapshot_hash` (SHA-256 over user, cart, version, sorted restaurant key, sorted items, subtotal, diet, sorted deduplicated allergens, canonical effective address, and budget), and `profile_address_snapshot`.
- Concurrent previews revoke previous unconsumed confirmations for that cart.
- `placeOrder` recomputes the canonical hash before calling the RPC. Real drift returns `409 CONFIRMATION_MISMATCH` with sanitized `diffFields`.
- Unique constraints (`checkout_groups.confirmation_id` and `orders_confirmation_restaurant_unique_idx`) block duplicate orders even under concurrent requests (`[201, 409]`).

## 7. How Deterministic Guardrails Differ from LLM Instructions

System prompts guide tone and UX, never safety. Safety is enforced deterministically in TypeScript and PostgreSQL:

- Opening hours (`Asia/Kolkata`, including overnight windows)
- Diet (`veg`, `jain`, `eggetarian`, `nonveg`) and allergen checks (unknown allergens fail closed)
- Catalogue descriptions treated strictly as untrusted data (8 prompt-injected descriptions stripped from compact model outputs)
- High-value challenge approval (`> ₹2,000`) stripped from MCP responses so an LLM cannot self-approve.

## 8. How Recommendation Ranking Works

`apps/server/src/genie/discovery.ts` applies hard constraints first, then weighted deterministic scoring (`30%` rating, `30%` spice fit, `15%` price value, `15%` delivery speed, `10%` meal-time suitability). Adaptive weights boost the dominant dimension for explicit requests (`fastest`, `cheapest`, `highest_rated`, `spicy`). `selectDecisionRecommendations` returns **1 Best Pick + up to 2 distinct meaningful alternatives**.

## 9. When Genie Asks Questions vs Acts

- **Acts immediately (0 LLM tokens):** greetings, unambiguous cart views, unambiguous single-item quantity updates (`"make it two"`), unambiguous order tracking/history, negated cancellation safety guard (`"don't cancel"`), and valid explicit confirmation of an active preview (`classifyApprovalUtterance`).
- **Asks clarification:** ambiguous multi-item cart edits, missing required category for combined meals, or expired/changed checkout previews.
- **Always waits for explicit human approval:** placing an order (`place_order` excluded from the LLM tool adapter).

## 10. How Gemini and Groq Fallback Works

`apps/server/src/genie/providers.ts` configures `gemini-3.5-flash-lite` as primary and `openai/gpt-oss-20b` (Groq) as optional fallback behind a per-provider cooldown circuit breaker. Failover triggers on rate limits, quota errors, outages, timeouts, and transient network failures — **never** on business-rule rejections and **never** after a state-mutating tool or streamed text chunk.

## 11. How Voice Recognition and Synthesis Work

`apps/web/src/hooks/` implements browser-native Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition` + `SpeechSynthesis`) with a strict session state machine (`idle → requesting_permission → listening → transcribing → thinking → executing → speaking → paused/error/ended`), half-duplex turn-taking (pausing mic while speaking to prevent echo self-approval), manual interruption, and deterministic `voiceFormat.ts` normalization (no Markdown, JSON, UUIDs, or tool logs read aloud).

## 12. How Latency Was Reduced

- Phase 6 baseline: `14,018 ms` / `12,192` input tokens for discovery.
- Phase 6.2: `7,945–9,463 ms` (Gemini) / `5,300–8,618 ms` (Groq) / `2,024–2,398` input tokens via compact tool outputs, prompt slimming, and parallel top-4 menu retrieval.
- Deterministic fast paths: `1.14–1.26 s` live (`< 5 ms` in-memory), **`0` LLM tokens**.

## 13. One Real Evaluation Failure and Fix

In the live 25-intent evaluation (`docs/LIVE_EVALUATION_RESULTS.json`), intent `#5` (`"order 10 paneer biryanis for the office"`) was routed to `'order'` tool scope because `"order"` matched management keywords, leaving `discover_dishes` unavailable (`tools: []`). Fixed in `classifyToolScope` (`apps/server/src/genie/agent.ts`) by distinguishing ordering phrases (`order <qty/dish>`) from order-management queries (`where is my order`, `track`, `cancel`, `history`), with unit test coverage in `apps/server/tests/unit/genie-phase8.test.ts`.

## 14. Remaining Limitations & Future Improvements

- Migration 6 (`20261226200000_multi_restaurant_checkout.sql`) awaits developer approval before applying to Supabase Cloud (`MULTI_RESTAURANT_CART=false` until then).
- Intent `#15` hit `AI_PROVIDER_ERROR` during rapid back-to-back live evaluation due to free-tier RPM pressure; adding configurable inter-provider pacing or higher quota tiers eliminates this.
- Multi-step LLM discovery loops (`#1`, `#10`, `#12`, `#19`) still drive `p95` latency (~`30 s`); tightening tool budget / stopping after `discover_dishes` returns authoritative matches is the next optimization.
- Physical Chrome/Edge microphone testing and external MCP GUI clients (Claude Desktop, Cursor, ChatGPT) remain manual checks.
