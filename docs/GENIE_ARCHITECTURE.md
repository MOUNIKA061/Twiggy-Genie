# Genie AI Agent Architecture — Twiggy Genie

## 1. High-Level Agent Flow

```mermaid
flowchart TB
  UI["React Genie UI (/genie & /genie/live)"] -->|"Bearer JWT + SSE (POST /api/chat)"| ChatRoute["Express Chat Route"]
  UI -->|"Explicit Approval (POST /api/conversations/:id/approve)"| Approval["Trusted Approval Controller"]
  UI -->|"Authenticated SSE (GET /api/orders/:id/events)"| OrderSSE["Simulated Order Stream"]
  ChatRoute --> Agent["Genie Orchestrator (ai@7.1.20)"]
  Agent -->|"Greetings / tracking / qty / conflicts / profile"| FastPath["Deterministic Fast Paths (0 LLM Tokens)"]
  Agent -->|"Primary"| Gemini["@ai-sdk/google (gemini-3.5-flash-lite)"]
  Agent -->|"Bounded Failover"| Groq["@ai-sdk/groq (openai/gpt-oss-20b)"]
  Agent -->|"Ephemeral 300s token (revoked in finally)"| MCPClient["@modelcontextprotocol/client"]
  MCPClient -->|"Streamable HTTP (/mcp)"| MCP["Twiggy MCP Server (Exact 8 Tools)"]
  Approval -->|"place_order"| MCP
  Agent --> Services["Shared Commerce Services"]
  MCP --> Services
  FastPath --> Services
  Services --> DB[("Supabase PostgreSQL 17 + RLS")]
```

## 2. Intent Routing, Fast Paths & Governance

Before invoking any LLM, `agent.ts` routes unambiguous intents deterministically (0 LLM tokens, lower latency, predictable safety):

- **Greetings, thanks, capability questions, recall:** Immediate local replies with zero profile/cart/order DB reads and zero MCP calls.
- **Direct recommendation selection (`parseRecommendationSelectionIntent`):** Handles `"first one"`, `"second one"`, `"dusra wala add karo"`, `"the cheaper one"`, `"the faster one"`, and `"the one with the better rating"` deterministically with zero LLM calls, routing the mutation strictly through an authenticated ephemeral `/mcp` `add_to_cart` session (token revoked in `finally`), reporting remaining order budget from exact **`total_paise`** (including applicable charges/discounts), and offering one soft meal pairing suggestion.
- **Finish-ordering preview (`isFinishOrderingIntent`):** Handles `"that's all"`, `"bas itna hi"`, `"proceed"`, and `"done ordering"` via a zero-LLM authenticated ephemeral `/mcp` `preview_order` session emitting `approval_required` with real items, quantities, restaurant, total, and ETA.
- **Cart & order reads (`view_cart`, `list_orders`):** Direct authoritative DB reads (never inferring order existence from an empty cart).
- **Quantity edits & removals (`resolveQuantityEditIntent`, `parseRemoveItemIntent`):** Distinguishes `"make it two"` (`SET 2`) from `"add two more"` (`INCREMENT +2`) and Hinglish equivalents (`"isko do kar do"`).
- **Dish substitutions (`substitution.ts`):** Add-first ordering with compensating rollback (validates intended final cart total rather than temporary combined price; excludes profile/preference phrasing).
- **Negated requests (`isNegatedCancelRequest`):** Protects `"don't cancel my order"` and `"abhi order mat karo"`.
- **Natural-language profile governance (`profileIntent.ts`):** Summarizes preferences read-only; refuses chat edits to hard constraints (`diet`, `allergens`); requires explicit confirmation before saving permanent soft-preference or default-budget changes.
- **Soft-preference conflict detection (`preferenceConflicts.ts`):** Checks `avoid_desserts` / `avoid_cuisines` against current cravings. When a conflict arises during discovery, Genie emits a structured `preference_alert` SSE event (shown visually above the cards AND spoken via `useVoiceSession.ts`), prepends the warning to `text_delta`, and presents compatible options in the same response. Explicitly selecting a dish card after the warning records a scoped one-time exception bound to `topic + dish_id + user_id + conversation_id` (never mutates `profiles.preferences`, never authorizes checkout, never triggered by an unrelated `"yes"`). Declining suggests lighter sweet/relevant alternatives rather than unrelated mains.

## 3. Hard Constraints vs. Soft Preferences & Memory

- **Hard safety constraints (backend + PostgreSQL, zero override):** Declared allergens (fail-closed when metadata is missing), diet (`jain` > `veg` > `eggetarian` > `nonveg`), restaurant opening hours (`Asia/Kolkata` + overnight windows), dish availability, budget caps, ownership, confirmation expiry, and extra on-screen approval above `₹2,000`.
- **Narrowing-only turn diet overrides:** Explicit requests like a non-veg user asking for `"vegetarian food"` set `dietOverride` inside `conversationState.ts` and narrow discovery via `strictestDiet()` without weakening saved profile diet; cleared cleanly on topic pivots.
- **Soft preferences (`profiles.preferences` JSONB):** `avoid_desserts`, `low_sugar`, `less_oily_or_fried`, `light_meals`, preferred/avoided cuisines, spice preference, meal categories, preferred delivery minutes, language, and voice output. Current cravings normally win.
- **Conversation memory:** Bounded last 12 user/assistant turns plus metadata for last recommendations (ordinal resolution), active constraints (pivot-aware), pending profile updates, pending conflict warnings, and `turn_id` deduplication.
- **Past-order preference memory (`preferenceMemory.ts`):** Frequency + 14-day recency weighting over real non-cancelled orders (soft signal only; zero vector DB required).

## 4. Tool Selection, Ranking & Prompt-Injection Safety

- `/mcp` exposes the exact **8 mandatory tools**; Genie's LLM tool adapter **strictly excludes `place_order`** on both primary and fallback providers.
- Internal orchestration helpers (`discover_dishes`, `list_orders`, `update_cart_item`, `remove_from_cart`, `clear_cart`) run strictly inside Genie (not `/mcp`) and call the same backend services.
- **Ranking (`discovery.ts`):** Hard-filters first (diet, allergens, dish-level ETA = `prep_minutes` + Haversine travel time, budget, IST meal category), then applies `TWO_CHOICE_RANKING_WEIGHTS` (`intent 0.35`, `rating 0.20`, `price 0.15`, `speed 0.10`, `preferences 0.10`, `context 0.05`, `mealTime 0.05`) and `selectTwoChoiceRecommendations()` to return **at most 2 distinct options** (`Best match` + 1 smart alternative: `Better value`, `Faster delivery`, `Higher rated`, `Matches your preferences`, or `Similar alternative`), avoiding near-identical dish-name variants and never forcing a second option. (`DEFAULT_RANKING_WEIGHTS` is retained for Phase 8 regression compatibility.)
- **Prompt-injection defense:** Third-party restaurant descriptions are excluded from compacted LLM tool outputs and isolated under `untrusted_description` on `/mcp`. The LLM cannot place orders, approve high-value orders, read secrets, or edit hard constraints.
- **Clarifying questions:** When a reference is ambiguous (e.g., `"swap the paneer"` with two paneer dishes in the cart), Genie asks one focused clarifying question and leaves the cart untouched.

## 5. Provider Failover (`errors.ts`, `providers.ts`)

- Primary: `gemini-3.5-flash-lite`; optional fallback: Groq (`openai/gpt-oss-20b`), with per-provider cooldown circuit breaker.
- Error classification separates **`retryable`** (same provider), **`failoverEligible`** (switch provider on read-only turns), and client-facing **`recoverable`**:
  - `AI_AUTH_INVALID`: `retryable: false`, `failoverEligible: true`, `recoverable: false` — never retries invalid credentials, fails over cleanly on read-only turns, and emits sanitized errors with zero secret leakage if all providers fail.
  - `AI_RATE_LIMITED`: bounded single retry only when `Retry-After <= 2s` and zero mutations/chunks occurred.
- Failover is **strictly blocked** once `toolState.hasMutatedState` or `chunkEmitted` is true, preventing duplicate cart adds or checkout replays.

## 6. Streaming, Confirmation & Voice

- **SSE (`POST /api/chat`):** Proxy-safe stream emitting `conversation`, `progress`, `provider_fallback`, `text_delta`, `tool_start`, `tool_result`, `recommendations`, `cart_updated`, `order_list`, `approval_required`, `order_result`, `error`, and `done`.
- **Confirmation:** Trusted `approvalController.ts` executes `place_order` through `/mcp` strictly outside the LLM loop, validating ownership, `cart_version`, expiry, single use, and high-value approval (`> ₹2,000`).
- **Voice (`useVoiceSession.ts`):** Half-duplex Web Speech API state machine. Local time-aware welcome (`buildLocalVoiceWelcome`) runs strictly once per new session via `greetedSessionRef` with zero LLM calls; `buildConciseSpokenDiscoverySummary()` speaks up to 2 options in exact visual card order; `buildSpokenApprovalPreview()` reads every item, quantity, restaurant, total, and ETA aloud before asking for `"yes"`; edits/questions during a pending preview route back to Genie.

## 7. Worked Example (Illustrative Trace)

**User request:** _"I want something spicy under ₹300, vegetarian, no peanuts, and delivered within 30 minutes."_

1. **Intent & routing:** Not a greeting, tracking, quantity, or profile-edit command; routed to `discovery` tool scope. Authoritative profile is fetched fresh (allergens, diet, city, coordinates).
2. **Constraint extraction:** `dietOverride = 'veg'` (narrowed via `strictestDiet`), `maxBudgetInr = 300`, `maxEtaMinutes = 30`, `spicyPreference = 'spicy'`.
3. **Tool call:** Gemini calls `discover_dishes({ max_price: 300, max_eta: 30, min_spice: 3 })` (query omitted for generic terms).
4. **Filtering & ranking:** Queries currently open restaurants in the user's city, loads available menus, fail-closes on missing allergen metadata, removes any dish containing `peanut` or non-veg ingredients, checks **dish-level** ETA `<= 30m`, price `<= ₹300`, and `spice_level >= 3`, then selects **at most 2 distinct options** (`Best match` + 1 smart alternative such as faster delivery or better value).
5. **Streaming response:** Emits `tool_start`, `recommendations`, `tool_result`, concise 1–2 sentence `text_delta` grounded in exact returned values, and `done`.
6. **Cart & preview:** User says _"Add the first one and preview"_ → `add_to_cart(dish_id, 1)` increments `carts.version` → `preview_order()` returns `confirmation_id` (TTL `300s`), real dish names, total, and ETA.
7. **Approval & placement:** In voice, Genie reads every item, quantity, restaurant, total, and ETA aloud. Only a clear standalone `"Yes"` triggers `POST /api/conversations/:id/approve` (outside the LLM), calling `/mcp` `place_order(confirmation_id)` atomically. Saying `"No, make it two"` instead routes to `update_cart_item` and revokes the old preview.

_(This trace illustrates the implemented control flow; exact restaurant names, prices, and ETAs depend on live operating hours and the user's city.)_
