# Genie AI Agent Architecture — Twiggy Genie (Phase 6.1)

## 1. High-Level Flow

```mermaid
flowchart TB
  UI["React Genie UI (/genie) + Safe Markdown"] -->|"Supabase Bearer JWT + SSE (POST /api/chat)"| ChatRoute["Express Chat & Conversation Routes"]
  UI -->|"Explicit Approval Button (POST /api/conversations/:id/approve)"| Approval["Trusted Approval Controller"]
  UI -->|"Authenticated SSE (GET /api/orders/:id/events)"| OrderSSE["Live Order Lifecycle Stream"]
  ChatRoute --> Agent["Genie Orchestrator (ai@7.1.20)"]
  Agent -->|"Unambiguous tracking query"| FastPath["Deterministic DB Fast Path (0 LLM Tokens)"]
  Agent -->|"Primary (Gemini)"| Gemini["@ai-sdk/google@4.0.149 (gemini-3.5-flash-lite)"]
  Agent -->|"Bounded Failover + Circuit Breaker"| Groq["@ai-sdk/groq@4.0.102 (Optional)"]
  Agent -->|"Short-lived ephemeral MCP token (revoked in finally)"| MCPClient["Official @modelcontextprotocol/client@2.6.0"]
  MCPClient -->|"Streamable HTTP (/mcp)"| MCP["Verified Phase 5 MCP Server (Exact 8 Tools)"]
  Approval -->|"Ephemeral MCP token -> place_order"| MCP
  Agent -->|"list_orders / discover_dishes / cart edits"| Services["Shared Commerce Services (catalog, cart, order)"]
  MCP --> Services
  FastPath --> Services
  OrderSSE --> Services
  Services --> DB[("Supabase PostgreSQL + Atomic RPCs + RLS")]
  ChatRoute --> ConvSvc["Conversation & Message Persistence"]
  ConvSvc --> DB
```

## 2. Selected Dependencies (Pinned)

| Package                        | Version   | Workspace                              | Purpose                                                                  |
| ------------------------------ | --------- | -------------------------------------- | ------------------------------------------------------------------------ |
| `ai`                           | `7.1.20`  | `@twiggy/server`                       | `streamText`, `stepCountIs`, `tool`, `jsonSchema`, `MockLanguageModelV4` |
| `@ai-sdk/google`               | `4.0.149` | `@twiggy/server`                       | Official Google Gemini provider (`createGoogleGenerativeAI`)             |
| `@ai-sdk/groq`                 | `4.0.102` | `@twiggy/server`                       | Optional Groq fallback provider (`createGroq`) with circuit breaker      |
| `@modelcontextprotocol/client` | `2.6.0`   | `@twiggy/server` (promoted to runtime) | Connects Genie to Twiggy's verified `/mcp` endpoint                      |
| `react-markdown`               | `10.1.0`  | `@twiggy/web`                          | Safe Markdown rendering (`skipHtml`, explicit Tailwind element map)      |

No LangChain, LangGraph, Redis, vector databases, or extra microservices were added.

## 3. Server-Side Credential Delegation

1. Every frontend request to `/api/chat`, `/api/conversations/:id/approve`, and `/api/orders/:id/events` is authenticated by Supabase Bearer JWT (`requireAuth`).
2. `createGenieMcpSession()` creates a **short-lived, user-scoped ephemeral opaque MCP token** (`label: "genie-ephemeral"`, TTL `300s`) in `public.mcp_tokens`.
3. Genie connects ONLY to the trusted server-configured endpoint (`http://127.0.0.1:${PORT}/mcp` or internal test override) — preventing SSRF.
4. In `finally`, Genie **closes the MCP client AND immediately revokes the ephemeral token**.
5. Raw tokens and provider API keys are never sent to the browser or inserted into model prompts.

## 4. Exact 8 MCP Tools + Internal Genie Orchestration Helpers

- `/mcp` remains strictly unchanged at the **exact 8 mandatory discoverable tools**: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
- `toolAdapter.ts` discovers those tools dynamically via `mcpSession.listTools()` and **strictly excludes `place_order` from the LLM toolset** (for both primary and fallback providers).
- Internal shared-service orchestration tools exposed only inside Genie (not `/mcp`):
  - `discover_dishes` — bounded top-4 open restaurants searched in parallel (`Promise.all`), ranked deterministically with multi-restaurant diversity, dish-level ETA, IST meal-period boost, and true superlative flags (`is_highest_rated`, `is_fastest`, `is_cheapest`, `meal_match`).
  - `list_orders` — authoritative order retrieval reusing `orderService.listOrders()` (never infers order existence from cart contents).
  - `update_cart_item`, `remove_from_cart`, `clear_cart` (requires `confirm_clear: true`) — shared `cartService` edits.
- Compact model outputs (`compactMcpResultForModel`) strip verbose fields (`untrusted_description`, `eta_source`, `distance_km`) before returning tool results to the LLM to reduce input tokens.

## 5. Multi-Provider Architecture & Safe Failover (`providers.ts`)

- Configured via `AI_PRIMARY_PROVIDER` (`gemini`), `AI_FALLBACK_PROVIDER` (`groq` | `none`), and `AI_PROVIDER_COOLDOWN_MS` (`60000`).
- Per-provider in-memory cooldown circuit breaker skips temporarily unhealthy providers.
- Failover is **strictly restricted** to transient errors (`AI_RATE_LIMITED`, `AI_QUOTA_EXCEEDED`, `AI_TIMEOUT`, `AI_PROVIDER_ERROR`, `AI_MODEL_UNAVAILABLE`) and is **blocked** if `toolState.hasMutatedState` or `chunkEmitted` — preventing duplicate cart additions or checkout replays.
- Failover **never** triggers for auth/ownership errors, invalid confirmations, dietary/allergen conflicts, or budget errors.
- Every turn records exact `provider`, `model`, and `fallback_used` honestly.

## 6. Order Awareness, Fast Path & Live Tracking (`orderLifecycle.ts` + SSE)

- Unambiguous order-tracking queries (`"where is my order?"`, `"track my order"`, `"order status"`, `"mera order kahan hai"`, `"show my orders"`) run a **deterministic DB fast path** returning authoritative order data with **0 LLM tokens** (`provider: 'fast_path'`).
- Every LLM turn also loads `recentOrders` in parallel and injects a concise `RECENT_ORDERS` snapshot into the compacted system prompt.
- `orderLifecycle.ts` supports both `demo` (default 0/30/90/180/300s baseline) and `normal` (proportional to `estimated_delivery_minutes` with configurable `ORDER_SIM_TIME_MULTIPLIER`) modes, computing deterministic `remaining_eta_minutes`.
- `GET /api/orders/:id/events` verifies order ownership BEFORE sending SSE headers, streams `order_status` snapshots (`is_simulated: true`), pushes updates every 5s, closes on terminal status (`DELIVERED`/`CANCELLED`), and cleans up timers on disconnect. `OrderDetailPage.tsx` renders a visual 5-step timeline with `"Live"` badge and automatic polling fallback.

## 7. Meal-Context & Discovery Ranking (`mealContext.ts` + `discovery.ts`)

- Resolves current `Asia/Kolkata` period via injectable clock: `breakfast` (`06:00–11:00`), `lunch` (`11:00–15:00`), `evening_snacks` (`15:00–18:00`), `dinner` (`18:00–23:00`), `late_night` (`23:00–06:00`).
- Deterministic dish-name classifier (`breakfast`, `main`, `snack`, `dessert`, `beverage`, `unknown`) acts strictly as a **soft preference** — explicit dish requests (e.g., `"I want dosa"`) set `explicitDishRequested: true` and override meal boost.
- Evaluates **dish-level `estimated_eta_minutes`** (not restaurant-level ETA).
- Computes `is_highest_rated`, `is_fastest`, and `is_cheapest` across **all** eligible exact matches so Genie never mislabels a 4.6★ dish as highest-rated when a 4.9★ dish exists.
- Uses round-robin selection when `preferRestaurantDiversity: true` so generic recommendations span multiple restaurants.

## 8. Streaming Protocol (`POST /api/chat`)

Proxy-safe SSE (`text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`):

- `conversation`, `progress`, `provider_fallback`, `text_delta`, `tool_start`, `tool_result`, `recommendations`, `cart_updated`, `order_list`, `approval_required`, `order_result`, `error`, `done`.
- Hidden model reasoning is never streamed or persisted.

## 9. Conversation Persistence & State

- Reuses existing `public.conversations` and `public.messages` tables with **zero schema migrations**.
- Bounded recent history (last 12 user/assistant messages) keeps prompt tokens capped.
- Trusted approval state is always re-verified against `public.confirmations` and `public.carts`.

## 10. Performance, Metrics & Cost

Every completed turn records `ttft_ms`, `total_ms`, `model_duration_ms`, `tool_duration_ms`, `tool_call_count`, `step_count`, `input_tokens`, `output_tokens`, `estimated_cost_usd`, `provider`, and `fallback_used`.

- Verified published rate table: **`gemini-3.5-flash-lite`** and **`gemini-2.5-flash`** (`$0.30 / 1M` input, `$2.50 / 1M` output). Note: Google deprecated `gemini-2.5-flash` for new users in favor of `gemini-3.5-flash-lite`.
- Unpriced models report token counts with `estimated_cost_usd: null` and an explanatory `pricing_note`.
