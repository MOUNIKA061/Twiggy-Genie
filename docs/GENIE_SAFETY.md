# Genie Safety & Approval Architecture — Phase 6

## 1. Trusted Checkout State Machine

```mermaid
stateDiagram-v2
  [*] --> IDLE
  IDLE --> PREVIEW_CREATED: preview_order (MCP)
  PREVIEW_CREATED --> AWAITING_APPROVAL: total <= threshold
  PREVIEW_CREATED --> HIGH_VALUE_APPROVAL_REQUIRED: total > ₹2,000
  HIGH_VALUE_APPROVAL_REQUIRED --> AWAITING_APPROVAL: Human Step 1 (approve_high_value)
  AWAITING_APPROVAL --> ORDER_PLACED: Human Step 2 (confirm_order -> MCP place_order)
  AWAITING_APPROVAL --> REJECTED: Human Decline
  HIGH_VALUE_APPROVAL_REQUIRED --> REJECTED: Human Decline
  AWAITING_APPROVAL --> EXPIRED: TTL elapsed
  AWAITING_APPROVAL --> INVALIDATED: Cart mutated / superseded
```

## 2. Non-Negotiable Safety Invariants

1. **LLM cannot place orders:** `place_order` is filtered out in `toolAdapter.ts` before tools are passed to Gemini. Only the human-triggered `POST /api/conversations/:id/approve` endpoint invokes `place_order` over MCP.
2. **High-value double approval:** Orders above `HIGH_VALUE_ORDER_THRESHOLD` (`₹2,000`) require two distinct authenticated human clicks (`action: "approve_high_value"` followed by `action: "confirm_order"`). `high_value_challenge` is never returned to MCP clients or injected into LLM prompts.
3. **Trusted approval source:** `public.conversations` and `public.messages` are directly writable by authenticated users under existing RLS grants and are **never** used as approval evidence. `approvalController.ts` always re-verifies live `public.confirmations` and `public.carts` rows (`user_id`, `cart_id`, `cart_version`, `used_at`, `revoked_at`, `expires_at`).
4. **Duplicate & concurrent protection:** Concurrent double-clicks race on PostgreSQL row locks + `UNIQUE (confirmation_id)` — at most one order can succeed; the second returns `409 CONFIRMATION_USED`.
5. **Credential isolation:** Each turn/approval mints a single ephemeral `twg_mcp_` token scoped to the authenticated JWT user and revokes it in `finally`. Raw tokens, `GEMINI_API_KEY`, and `SUPABASE_SECRET_KEY` never reach the browser, logs, or Gemini.
6. **Prompt injection boundary:** Third-party restaurant descriptions (`untrusted_description`) are treated strictly as untrusted data and never injected into privileged system instructions. Deterministic guardrails (`dietAllergen.ts`, `openingHours.ts`, `place_order_atomic`) enforce safety even if the model were tricked.
7. **Privacy minimization:** Full delivery street address, email, and credentials are never included in Gemini's system prompt.
8. **No silent destructive mutations:** `clear_cart` requires literal `confirm_clear: true`. `add_to_cart` never silently clears another restaurant's cart (`CART_RESTAURANT_CONFLICT`). Non-idempotent mutations are never auto-retried on timeout.
9. **No fabricated consent or discounts:** Ambiguous `"yes"` text does not execute `place_order`. Alternatives compare only real prices, ratings, and dish-level ETAs.
10. **Provider failover safety:** Failover (`gemini` → `groq`) is restricted to transient provider failures (`429`/quota/timeout/5xx/model unavailable) and is **strictly forbidden** after any state-mutating tool call or streamed chunk. Failover never weakens auth, RLS, dietary, allergen, budget, confirmation, or `place_order` exclusion rules.
11. **Safe Markdown rendering:** `MessageList.tsx` uses `react-markdown@10.1.0` with `skipHtml`, blocking arbitrary raw HTML from model responses or untrusted catalogue names.
12. **Live SSE order isolation:** `GET /api/orders/:id/events` verifies order ownership before sending SSE headers (`404` for unauthorized users), marks all lifecycle data `is_simulated: true`, and cleans up intervals on terminal state or disconnect.
