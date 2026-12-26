# Genie AI Agent Architecture — Twiggy Genie (Phase 6)

## 1. High-Level Flow

```mermaid
flowchart TB
  UI["React Genie UI (/genie)"] -->|"Supabase Bearer JWT + SSE (POST /api/chat)"| ChatRoute["Express Chat & Conversation Routes"]
  UI -->|"Explicit Approval Button (POST /api/conversations/:id/approve)"| Approval["Trusted Approval Controller"]
  ChatRoute --> Agent["Genie Orchestrator (ai@7.1.20 + @ai-sdk/google@4.0.149)"]
  Agent -->|"Short-lived ephemeral MCP token (revoked in finally)"| MCPClient["Official @modelcontextprotocol/client@2.6.0"]
  MCPClient -->|"Streamable HTTP (/mcp)"| MCP["Verified Phase 5 MCP Server (Exact 8 Tools)"]
  Approval -->|"Ephemeral MCP token -> place_order"| MCP
  Agent -->|"Cart edits (update/remove/clear) only"| CartSvc["Shared cartService"]
  MCP --> Services["Shared Commerce Services (catalog, cart, order)"]
  Services --> DB[("Supabase PostgreSQL + Atomic RPCs + RLS")]
  ChatRoute --> ConvSvc["Conversation & Message Persistence"]
  ConvSvc --> DB
```

## 2. Selected Dependencies (Pinned)

| Package                        | Version   | Workspace                              | Purpose                                                                  |
| ------------------------------ | --------- | -------------------------------------- | ------------------------------------------------------------------------ |
| `ai`                           | `7.1.20`  | `@twiggy/server`                       | `streamText`, `stepCountIs`, `tool`, `jsonSchema`, `MockLanguageModelV4` |
| `@ai-sdk/google`               | `4.0.149` | `@twiggy/server`                       | Official Google Gemini provider (`createGoogleGenerativeAI`)             |
| `@modelcontextprotocol/client` | `2.6.0`   | `@twiggy/server` (promoted to runtime) | Connects Genie to Twiggy's verified `/mcp` endpoint                      |

No LangChain, LangGraph, Redis, vector databases, or extra microservices were added.

## 3. Server-Side Credential Delegation

1. Every frontend request to `/api/chat` and `/api/conversations/:id/approve` is authenticated by Supabase Bearer JWT (`requireAuth`).
2. `createGenieMcpSession()` creates a **short-lived, user-scoped ephemeral opaque MCP token** (`label: "genie-ephemeral"`, TTL `300s`) in `public.mcp_tokens`.
3. Genie connects ONLY to the trusted server-configured endpoint (`http://127.0.0.1:${PORT}/mcp` or internal test override) — preventing SSRF.
4. In `finally`, Genie **closes the MCP client AND immediately revokes the ephemeral token**.
5. The raw token is never sent to the browser, never inserted into Gemini prompts or tool outputs, and `SUPABASE_SECRET_KEY` is never used as a bearer token.

## 4. Exact 8 MCP Tools + Cart-Edit Orchestration

- `/mcp` remains unchanged at the **exact 8 mandatory discoverable tools**: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
- `toolAdapter.ts` discovers those tools dynamically via `mcpSession.listTools()` and **strictly excludes `place_order` from the LLM toolset**.
- For natural-language cart editing (_"make it two"_, _"remove it"_, _"clear my cart"_), Genie exposes 3 thin orchestration tools (`update_cart_item`, `remove_from_cart`, `clear_cart`) calling the shared `cartService` directly (`updateCartItemQty`, `removeCartItem`, `clearCart`). `clear_cart` requires literal `confirm_clear: true`.

## 5. Streaming Protocol (`POST /api/chat`)

Uses proxy-safe Server-Sent Events (`text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`):

- `conversation` — `{ conversationId, title }`
- `text_delta` — `{ delta }`
- `tool_start` — `{ callId, toolName, label, args }` (sanitized)
- `tool_result` — `{ callId, toolName, label, ok, durationMs, summary, errorCode? }`
- `recommendations` — `{ items: GenieRecommendationItem[] }`
- `cart_updated` — `{ cart: CartDto }` (updates TanStack Query `queryKeys.cart(userId)` immediately)
- `approval_required` — `{ preview: GenieApprovalPreview }` (never contains `high_value_challenge`)
- `order_result` — `{ order: OrderDto }`
- `error` — `{ code, message, recoverable }`
- `done` — `{ conversationId, messageId, metrics }`

Hidden model reasoning / chain-of-thought is never streamed or persisted.

## 6. Dish-Level Discovery & Ranking (`discovery.ts`)

- Evaluates **dish-level `estimated_eta_minutes`** (fixing the Phase 5 restaurant-vs-dish ETA mismatch, e.g., 28m restaurant vs 48m dish).
- Hard constraints: diet, allergens, explicit max budget, explicit max dish-level ETA, availability.
- Soft preferences: rating, lower price, faster ETA, preferred spice level.
- Surfaces 1–2 relevant alternatives only when zero exact matches exist (or from tool results without inventing discounts), never relaxing allergy or dietary rules.

## 7. Conversation Persistence & State

- Reuses existing `public.conversations` and `public.messages` tables with **zero schema migrations**.
- Bounded recent history (last 12 user/assistant messages) keeps prompt tokens capped.
- Numbered recommendations saved in `messages.metadata.recommendations` allow multi-turn reference resolution (_"choose the second one"_).
- **Crucial trust boundary:** Because `conversations` and `messages` are directly writable by authenticated users under existing RLS grants, Genie **never** treats them as approval evidence. Trusted approval state is always re-verified against `public.confirmations` and `public.carts`.

## 8. Performance, Metrics & Cost

Every completed turn records `ttft_ms`, `total_ms`, `model_duration_ms`, `tool_duration_ms`, `tool_call_count`, `step_count`, `input_tokens`, `output_tokens`, and `estimated_cost_usd`:

- Verified published rate table: **`gemini-3.5-flash-lite`** and **`gemini-2.5-flash`** (`$0.30 / 1M` input, `$2.50 / 1M` output). Note: Google deprecated `gemini-2.5-flash` for new users in favor of `gemini-3.5-flash-lite`.
- Any model not in the verified table reports token counts with `estimated_cost_usd: null` and an explanatory `pricing_note`.
