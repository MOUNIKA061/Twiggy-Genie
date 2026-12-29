# Architecture — Twiggy Genie

This document is the internal engineering design reference for Twiggy Genie. Every table, column, constraint, policy, route, and trade-off below is verified against the actual source code and the seven SQL migrations under `supabase/migrations/`.

---

## 1. High-Level System Architecture

```mermaid
flowchart TB
  User["User (Desktop / Mobile Browser)"] --> Web["@twiggy/web (React 19 + Vite 8 + Tailwind v4)"]
  ExtAI["External AI Assistant / MCP Inspector"] -->|"Streamable HTTP (/mcp)"| MCP["Stateless MCP Transport"]
  Web -->|"REST / SSE (/api/*)"| REST["Express 5 REST API"]
  Web -->|"Signup / Login / Verify"| SupaAuth["Supabase Auth (Brevo SMTP)"]

  subgraph Server["@twiggy/server (Modular Monolith)"]
    REST --> AuthMW["Auth Middleware (JWT + email_confirmed_at)"]
    MCP --> McpAuth["MCP Bearer Auth (SHA-256 hash)"]
    AuthMW --> Agent["Genie Agent (Vercel AI SDK)"]
    Agent -->|"Ephemeral user-scoped token"| MCP
    Agent -->|"Fast paths & helpers"| Services["Shared Commerce Services"]
    McpAuth --> Services
    AuthMW --> Services
    Services --> Guardrails["Deterministic Guardrails"]
    Guardrails --> Repos["Repositories & RPC Layer"]
  end

  Repos --> DB[("Supabase PostgreSQL 17 + RLS")]
  Shared["@twiggy/shared (Types, Zod v4, Approval Classifier)"] -.-> Web
  Shared -.-> Server
```

All three entry points—manual React browsing, Genie AI conversations, and external MCP clients—route through one modular monolith service layer. This guarantees identical dietary, allergen, availability, budget, and confirmation enforcement regardless of which interface initiated the action.

---

## 2. Database Entity-Relationship Diagram

```mermaid
erDiagram
  PROFILES ||--o| CARTS : owns_active
  PROFILES ||--o{ CONFIRMATIONS : approves
  PROFILES ||--o{ CHECKOUT_GROUPS : places_group
  PROFILES ||--o{ ORDERS : places
  PROFILES ||--o{ CONVERSATIONS : starts
  PROFILES ||--o{ MCP_TOKENS : issues
  RESTAURANTS ||--o{ DISHES : serves
  CARTS ||--o{ CART_ITEMS : contains
  DISHES ||--o{ CART_ITEMS : referenced_by
  RESTAURANTS ||--o{ CART_ITEMS : item_restaurant
  CARTS ||--o{ CONFIRMATIONS : snapshots
  CONFIRMATIONS ||--o| CHECKOUT_GROUPS : authorizes_group
  CHECKOUT_GROUPS ||--o{ ORDERS : groups
  CONFIRMATIONS ||--o{ ORDERS : authorizes
  RESTAURANTS ||--o{ ORDERS : fulfills
  ORDERS ||--o{ ORDER_ITEMS : contains
  DISHES ||--o{ ORDER_ITEMS : snapshotted_in
  CONVERSATIONS ||--o{ MESSAGES : has
```

Dataset catalogue entities (`restaurants`, `dishes`) retain their original text IDs (`R001`, `D0001`). Application entities use generated UUID primary keys (`gen_random_uuid()`). `checkout_groups` links one `confirmation_id` to `1..N` per-restaurant `orders`, allowing a single confirmation to authorize multi-restaurant checkout atomically while preserving backward compatibility with single-restaurant orders.

---

## 3. Authentication and Session Flow

```mermaid
sequenceDiagram
  participant User as Browser User
  participant Web as React App (/auth/callback)
  participant Auth as Supabase Auth (Brevo SMTP)
  participant API as Express Auth Middleware
  participant DB as PostgreSQL (RLS)

  User->>Web: Sign up with email + password
  Web->>Auth: signUp (emailRedirectTo = /auth/callback)
  Auth-->>User: Verification email via Brevo SMTP
  User->>Web: Click email link (/auth/callback?token_hash=... or ?code=...)
  Web->>Web: Check getSession() before PKCE exchange (no double exchange)
  Web->>Auth: Verify OTP / exchange session
  Auth-->>Web: Verified session JWT
  Web->>API: GET /api/profile (Authorization: Bearer JWT)
  API->>Auth: anonClient.auth.getUser(jwt)
  Auth-->>API: Authoritative user object
  API->>API: Require user.email_confirmed_at or user.confirmed_at (else 403 EMAIL_NOT_VERIFIED)
  API->>DB: Query via user-scoped RLS client
  DB-->>API: User-isolated profile row
  API-->>Web: 200 OK
```

Ordinary email/password accounts cannot reach protected UI routes or backend APIs before completing email verification. `AuthContext` defers unverified `signOut()` inside `onAuthStateChange` via `window.setTimeout(..., 0)` to avoid Supabase Auth v2 lock deadlocks. Password reset (`type=recovery`) routes separately to `/reset-password`. Open redirects are blocked by `sanitizeNextPath()`.

---

## 4. MCP Client–Server Interaction

```mermaid
sequenceDiagram
  participant Client as External MCP Client / Inspector
  participant Edge as Express /mcp Guards (Host + Origin)
  participant Auth as verifyMcpBearerToken()
  participant Server as Per-Request McpServer
  participant Svc as Shared Commerce Services
  participant DB as PostgreSQL

  Client->>Edge: POST /mcp (Authorization: Bearer twg_mcp_...)
  Edge->>Edge: Validate Host (DNS rebinding) & Origin (exact allowlist)
  Edge->>Auth: Extract & SHA-256 hash opaque token
  Auth->>DB: Lookup public.mcp_tokens (not revoked, not expired)
  DB-->>Auth: Authenticated user_id
  Auth->>Server: Bind trusted user_id via AsyncLocalStorage
  Server->>Svc: Execute requested tool (ignores any spoofed user_id)
  Svc->>DB: Enforce safety rules & read/write user-scoped data
  DB-->>Svc: Result
  Svc-->>Server: Validated structured output (outputSchemas.ts)
  Server-->>Client: Streamable HTTP JSON-RPC response
```

A fresh stateless `McpServer` instance is created for every HTTP request, preventing cross-user mutable state leaks and guaranteeing that token revocation takes effect on the very next request.

---

## 5. Genie Agent Tool-Execution Sequence

```mermaid
sequenceDiagram
  participant UI as Genie UI (/genie)
  participant API as POST /api/chat (SSE)
  participant Router as Fast Paths & Governance
  participant LLM as Gemini (or Groq Failover)
  participant MCP as In-Process MCP Client (/mcp)
  participant DB as PostgreSQL

  UI->>API: Send message + conversation_id + turn_id
  API->>DB: Deduplicate turn_id & load scoped context
  API->>Router: Check greeting / tracking / qty / preference conflict / profile edit
  alt Deterministic fast path
    Router->>DB: Query/update directly (0 LLM tokens)
    Router-->>UI: SSE text_delta + done
  else Hybrid LLM turn
    API->>MCP: Create ephemeral 300s twg_mcp_* token
    API->>LLM: streamText (system prompt + scoped tools; place_order excluded)
    LLM->>MCP: Tool call (e.g. discover_dishes, add_to_cart, preview_order)
    MCP-->>LLM: Compacted factual JSON
    LLM-->>UI: SSE text_delta + tool_start/result + cards
    API->>MCP: Close client & revoke ephemeral token (finally)
    API->>DB: Persist assistant message + metrics
    API-->>UI: SSE done
  end
```

`place_order` is never exposed to the LLM toolset for either Gemini or Groq. Ephemeral MCP tokens created for a Genie turn are unconditionally revoked in `finally`.

---

## 6. Cart Preview and Order Confirmation Sequence

```mermaid
sequenceDiagram
  participant User as Customer
  participant UI as Genie / Cart UI
  participant API as Backend Preview / Approve
  participant DB as PostgreSQL (confirmations + carts)
  participant MCP as /mcp place_order

  User->>UI: "Preview my order" / Click Checkout
  UI->>API: preview_order
  API->>DB: Validate diet, allergens, hours, budget & revoke old confirmations
  API->>DB: Insert confirmation (TTL 300s, cart_version, snapshot_hash)
  API-->>UI: Preview + confirmation_id (high_value_challenge stripped from MCP)
  User->>UI: Explicit "Yes" (or on-screen Step 1 if > ₹2,000)
  UI->>API: POST /api/conversations/:id/approve (outside LLM)
  API->>DB: Verify ownership, expiry, used_at, revoked_at, cart_version
  API->>MCP: place_order(confirmation_id)
  MCP->>DB: Atomic checkout RPC
  DB-->>MCP: Order ID(s)
  MCP-->>UI: Confirmed order summary
```

Any cart mutation increments `carts.version`, invalidating previous confirmation IDs so stale previews can never authorize modified carts.

---

## 7. Multi-Restaurant Atomic Checkout

```mermaid
sequenceDiagram
  participant API as orderService.placeOrder()
  participant RPC as place_multi_order_atomic()
  participant DB as PostgreSQL Transaction

  API->>RPC: Call RPC (user_id, confirmation_id, snapshot_hash, open_map, eta_map)
  RPC->>DB: BEGIN & lock confirmation -> cart -> profile -> restaurants -> dishes
  RPC->>DB: Verify ownership, expiry, snapshot_hash, diet, allergens, open status, budget
  alt Any restaurant or dish fails
    RPC-->>DB: RAISE EXCEPTION (ROLLBACK entire transaction)
    RPC-->>API: Typed error (e.g. RESTAURANT_CLOSED, ALLERGEN_CONFLICT)
  else All validations pass
    RPC->>DB: INSERT 1 checkout_groups row
    RPC->>DB: INSERT N orders (1 per restaurant) + immutable order_items snapshots
    RPC->>DB: UPDATE confirmations.used_at = now()
    RPC->>DB: Convert/clear cart
    DB-->>RPC: COMMIT
    RPC-->>API: checkout_group_id
  end
```

If any item or restaurant fails validation inside the transaction, PostgreSQL rolls back the entire grouped checkout so partial orders are never created.

---

## 8. Order Lifecycle State Machine

```mermaid
stateDiagram-v2
  [*] --> PLACED
  PLACED --> ACCEPTED
  ACCEPTED --> PREPARING
  PREPARING --> OUT_FOR_DELIVERY
  OUT_FOR_DELIVERY --> DELIVERED
  PLACED --> CANCELLED: User cancels
  ACCEPTED --> CANCELLED: User cancels
  DELIVERED --> [*]
  CANCELLED --> [*]
```

Order statuses progress deterministically from persisted `created_at` timestamps via `orderLifecycle.ts` (`demo` or `normal` mode), making status tracking restart-safe. Cancellation is permitted strictly in `PLACED` or `ACCEPTED` via `cancel_order_atomic`. No real GPS or driver telemetry is used.

---

## 9. Voice Recognition and Speech Synthesis Lifecycle

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> welcoming: Start new session (local greeting)
  welcoming --> listening: Speech ends / mic gesture
  listening --> transcribing: Final transcript received
  transcribing --> executing: Standalone confirm/decline for pending preview
  transcribing --> thinking: Normal turn or edit/question during preview
  executing --> speaking: Speak confirmation/error
  thinking --> speaking: Speak concise reply or full order preview
  speaking --> listening: Playback complete (half-duplex resume)
  speaking --> paused: Muted / backgrounded
  paused --> listening: User resumes
  listening --> error: Permission denied / unsupported browser
  error --> [*]
```

The microphone is strictly paused while Genie thinks, executes tools, or speaks so it never transcribes its own output. A time-aware local greeting plays strictly once per new session (`greetedSessionRef`). Spoken discovery summaries cover at most 2 options in card order (`buildConciseSpokenDiscoverySummary()`). Before asking for `"yes"` on a pending preview, `buildSpokenApprovalPreview()` reads every item, quantity, restaurant, total, and ETA aloud. Edits or questions during a pending preview route back to Genie instead of cancelling the order.

---

## 10. Deployment Architecture

```mermaid
flowchart LR
  Users["Customers & Evaluators"] -->|"HTTPS"| Vercel["Vercel (@twiggy/web SPA)"]
  ExtClients["External MCP Clients"] -->|"HTTPS Streamable HTTP (/mcp)"| Render["Render (@twiggy/server Docker)"]
  Vercel -->|"HTTPS REST / SSE"| Render
  Vercel -->|"Browser SDK"| SupaAuth["Supabase Auth"]
  SupaAuth -->|"Custom SMTP"| Brevo["Brevo SMTP (Auth Emails)"]
  Render -->|"Service Role & User JWT"| SupaDB["Supabase Cloud PostgreSQL 17"]
  Render -->|"Primary LLM"| Gemini["Google Gemini API"]
  Render -->|"Optional Failover"| Groq["Groq API"]
```

Only `VITE_`-prefixed public values ship to Vercel. All secrets (`SUPABASE_SECRET_KEY`, `GEMINI_API_KEY`, `GROQ_API_KEY`) live exclusively on Render.

---

## 11. Database Design (Verified Against All 7 Migrations)

All 12 tables reside in schema `public` with Row-Level Security enabled (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`) and default privileges revoked from `PUBLIC`, `anon`, and `authenticated`.

| Table             | Purpose                                                                          | Primary Key                  | Foreign Keys                                                                                                                                                | Key Columns & Constraints                                                                                                                                                                                                                                                                                            | Ownership & RLS                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `profiles`        | User profile, hard safety rules, soft preferences                                | `user_id` (`uuid`)           | `user_id → auth.users(id)` (`ON DELETE CASCADE`)                                                                                                            | `city` (6 allowed), `diet` (`veg`/`jain`/`eggetarian`/`nonveg`), `allergens` (`text[]`, 7 canonical), `default_budget_paise > 0`, `address`, `latitude`/`longitude`, `is_eval_user`, `preferences jsonb` (`CHECK jsonb_typeof = 'object'`, Migration 7)                                                              | Owner `SELECT`/`INSERT` (`is_eval_user = false`), column-level `UPDATE` (incl. `preferences`, never `user_id`/`is_eval_user`) |
| `restaurants`     | Catalogue restaurants (120 rows)                                                 | `id` (`text`, `^R[0-9]{3}$`) | None                                                                                                                                                        | `name`, `city`, `cuisine` (8 allowed), `description` (untrusted raw text), `lat`/`lng`, `rating 0..5`, `open_hours HH:MM-HH:MM`, `is_open`, `price_band 1..4`                                                                                                                                                        | Public read-only (`SELECT` to `anon`, `authenticated`); writes via `service_role` only                                        |
| `dishes`          | Catalogue dishes (3,000 rows)                                                    | `id` (`text`, `^D[0-9]{4}$`) | `restaurant_id → restaurants(id)` (`ON DELETE RESTRICT`)                                                                                                    | `name` (no unique constraint—dataset has 882 duplicate names), `price_paise > 0`, `veg_type` (`veg`/`egg`/`nonveg`), `jain_friendly` (`CHECK not jain_friendly or veg_type = 'veg'`), `allergens` (`GIN` index), `spice_level 0..5`, `prep_minutes > 0`, `rating 0..5`, `is_available`, `UNIQUE (id, restaurant_id)` | Public read-only (`SELECT` to `anon`, `authenticated`); writes via `service_role` only                                        |
| `carts`           | Active/converted/abandoned user carts                                            | `id` (`uuid`)                | `user_id → profiles(user_id)`, nullable `restaurant_id → restaurants(id)` (relaxed in Migration 6)                                                          | `status` (`active`/`converted`/`abandoned`), `version >= 1`, partial unique index `carts_one_active_per_user_idx` (`WHERE status = 'active'`)                                                                                                                                                                        | Owner `SELECT` only; all mutations via backend `service_role`                                                                 |
| `cart_items`      | Line items inside a cart                                                         | `id` (`uuid`)                | `cart_id → carts(id)` (`CASCADE`), `(dish_id, restaurant_id) → dishes(id, restaurant_id)` (`RESTRICT`)                                                      | `quantity > 0`, `UNIQUE (cart_id, dish_id)`                                                                                                                                                                                                                                                                          | Owner `SELECT` only (via parent `carts.user_id`); mutations via `service_role`                                                |
| `confirmations`   | Short-lived single-use checkout approvals                                        | `id` (`uuid`)                | `user_id → profiles(user_id)`, `cart_id → carts(id)`                                                                                                        | `cart_version >= 1`, `approved_total_paise > 0`, `checkout_snapshot jsonb`, `snapshot_hash`, `requires_high_value_approval`, `high_value_approved` (`CHECK not high_value_approved or requires_high_value_approval`), `expires_at > created_at`, `used_at`, `revoked_at`                                             | Owner `SELECT` only; creation/consumption/revocation via `service_role`                                                       |
| `checkout_groups` | Parent record linking one confirmation to `1..N` restaurant orders (Migration 6) | `id` (`uuid`)                | `user_id → profiles(user_id)`, `confirmation_id → confirmations(id)` (`UNIQUE`)                                                                             | `status` (`PLACED`/`PARTIALLY_CANCELLED`/`CANCELLED`/`COMPLETED`), `subtotal_paise > 0`, `delivery_fee_paise >= 0`, `discount_paise >= 0`, `total_paise = subtotal + fee - discount`, `order_count >= 1`                                                                                                             | Owner `SELECT` only (`checkout_groups_select_own`); writes via `service_role`                                                 |
| `orders`          | Per-restaurant customer orders                                                   | `id` (`uuid`)                | `user_id → profiles(user_id)`, `restaurant_id → restaurants(id)`, `confirmation_id → confirmations(id)`, nullable `checkout_group_id → checkout_groups(id)` | `status` (6 states), `UNIQUE (confirmation_id, restaurant_id)`, exact money equality check, `estimated_delivery_minutes > 0`, cancellation timestamp consistency check, `delivery_address_snapshot jsonb`                                                                                                            | Owner `SELECT` only; mutations via atomic RPCs (`service_role`)                                                               |
| `order_items`     | Immutable historical line-item snapshots                                         | `id` (`uuid`)                | `order_id → orders(id)` (`CASCADE`), `dish_id → dishes(id)` (`RESTRICT`)                                                                                    | `dish_name_snapshot`, `unit_price_paise > 0`, `quantity > 0`                                                                                                                                                                                                                                                         | Owner `SELECT` only (via parent `orders.user_id`); writes via `service_role`                                                  |
| `conversations`   | Persisted Genie chat threads                                                     | `id` (`uuid`)                | `user_id → profiles(user_id)` (`CASCADE`)                                                                                                                   | `title` (non-empty), `created_at`, `updated_at`                                                                                                                                                                                                                                                                      | Owner `SELECT`/`INSERT`/`UPDATE`/`DELETE`                                                                                     |
| `messages`        | Ordered messages & metadata inside a chat                                        | `id` (`uuid`)                | `conversation_id → conversations(id)` (`CASCADE`)                                                                                                           | `role` (`user`/`assistant`/`tool`), `content`, `metadata jsonb` (tool traces, recs, metrics, soft-exception acknowledgements)                                                                                                                                                                                        | Owner `SELECT`/`INSERT`/`DELETE` (via parent `conversations.user_id`)                                                         |
| `mcp_tokens`      | SHA-256 hashes of opaque MCP bearer tokens                                       | `id` (`uuid`)                | `user_id → profiles(user_id)` (`CASCADE`)                                                                                                                   | `label`, `token_hash` (`UNIQUE`, length 64), `token_prefix`, `expires_at > created_at`, `revoked_at`, `last_used_at`                                                                                                                                                                                                 | **Zero grants to `anon` and `authenticated`** (`service_role` only)                                                           |

### Key Database Decisions

- **Why PostgreSQL:** Enforces cross-table invariants declaratively (`CHECK`, composite FKs, partial unique indexes), supports transactional `FOR UPDATE` locking inside atomic RPCs, and ships built-in RLS + `GIN` indexes in Supabase.
- **Integer paise:** All money is stored as `integer` paise (`100 paise = ₹1`) with `total_paise = subtotal_paise + delivery_fee_paise - discount_paise`, eliminating floating-point rounding drift.
- **Historical snapshots:** `order_items` copies `dish_name_snapshot` and `unit_price_paise` at checkout so future menu edits never alter past receipts.
- **Cart versioning & confirmation expiry:** Every cart mutation increments `carts.version`. `confirmations` bind `cart_id`, `cart_version`, `snapshot_hash`, `expires_at`, `used_at`, and `revoked_at`, preventing replay or stale-preview checkout.
- **JSONB soft preferences:** Migration 7 (`20261227203000_profile_preferences.sql`) keeps flexible preferences in `profiles.preferences jsonb NOT NULL DEFAULT '{}'::jsonb` without disturbing hard-constraint columns (`diet`, `allergens`). The repository gracefully falls back if the column is absent on an older database.
- **Concurrency & atomic rollback:** `place_order_atomic` and `place_multi_order_atomic` lock rows in deterministic order (`confirmations → carts → profiles → restaurants → dishes`) using `SECURITY INVOKER` and `set search_path = ''`. Unique indexes on `checkout_groups.confirmation_id` and `orders(confirmation_id, restaurant_id)` block duplicate concurrent checkouts (`[201, 409]`).
- **Migration strategy:** All 7 migrations are strictly forward-only and non-destructive, tested in CI against isolated local PostgreSQL 17 with pgTAP (`70` planned assertions).

---

## 12. Architectural Trade-Offs

| Decision                                                    | Benefit                                                                                                          | Disadvantage / Limitation                                                                            |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **TypeScript monorepo (`@twiggy/shared`, `server`, `web`)** | Single Zod v4 validation contract and shared approval classifier across client and server.                       | Slightly slower full installs/CI than a single package; requires building `@twiggy/shared` first.    |
| **Shared commerce service layer (modular monolith)**        | Zero internal HTTP hops, identical guardrails for REST/MCP/Genie, easy ACID transactions.                        | Scaling backend compute scales REST, SSE, MCP, and Genie together as one unit.                       |
| **REST + MCP coexistence**                                  | Web UI gets ergonomic REST/SSE endpoints while AI clients get standardized Streamable HTTP MCP.                  | Two thin adapter layers (`controllers/` and `mcp/tools/`) must stay aligned with shared services.    |
| **PostgreSQL over document DB**                             | Strict constraints, composite FKs, RLS, `GIN` array checks, and multi-row atomic checkout RPCs.                  | Schema evolution requires reviewed forward-only SQL migrations.                                      |
| **Stateless Streamable HTTP for MCP**                       | Horizontal scalability, no session registry leaks, instant revocation on every call.                             | Requires bearer tokens instead of cookies; OAuth 2.1 clients requiring discovery are unsupported.    |
| **SSE for streaming & order tracking**                      | Works cleanly over standard HTTP/1.1 & proxies without WebSocket upgrade complexity.                             | Unidirectional server-to-client push (actions still use standard `POST` requests).                   |
| **Gemini primary + Groq failover**                          | Cost-efficient fast tool calling (`gemini-3.5-flash-lite`) with circuit-breaker recovery (`openai/gpt-oss-20b`). | Provider latency varies (~7–13s discovery); failover is disallowed after state mutations.            |
| **Browser-native Web Speech API**                           | Zero audio backend, zero storage/privacy footprint for raw audio, zero extra paid API.                           | Accuracy, Hinglish recognition, and mobile autoplay vary by browser and vendor.                      |
| **Deterministic guardrails over prompt-only rules**         | Provably blocks allergens, wrong diet, closed restaurants, spoofed IDs, and unapproved high-value orders.        | More backend code to maintain; edge cases must be encoded explicitly.                                |
| **Shared multi-restaurant cart → separate orders**          | Mirrors real delivery logistics (separate prep/ETA/cancellation per restaurant) under one checkout.              | More complex preview grouping and partial-cancellation status tracking.                              |
| **Vercel + Render + Supabase Cloud**                        | Managed TLS, easy Git-based deploys, built-in Postgres Auth/RLS, minimal ops overhead.                           | Free/starter hosting cold starts add latency after idle periods; cross-region RTT adds ms per query. |
