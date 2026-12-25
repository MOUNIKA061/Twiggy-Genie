# Database Schema, Security & Transactional Checkout Design

> **Completion states kept separate:**
>
> - **Local implementation:** Complete (4 SQL migrations, pgTAP test suites, TypeScript dataset validator/seeder, Supabase client helpers, and readiness checks).
> - **Cloud verification:** **Pending explicit developer approval** (no migrations, seeds, or resets have been run against the linked Supabase project `hidsitsmmiknfbzcxted` yet).

All monetary values use **integer paise** (`100 paise = ₹1`) rather than floating-point numbers.
Dataset entities (`restaurants`, `dishes`) preserve their original text IDs (`R001`–`R120`, `D0001`–`D3000`).
Application-generated entities use UUID primary keys via `gen_random_uuid()`.

## Entity Relationship Diagram

```mermaid
erDiagram
  AUTH_USERS ||--|| PROFILES : extends
  PROFILES ||--o{ CARTS : owns
  PROFILES ||--o{ CONFIRMATIONS : approves
  PROFILES ||--o{ ORDERS : places
  PROFILES ||--o{ CONVERSATIONS : starts
  PROFILES ||--o{ MCP_TOKENS : issues
  RESTAURANTS ||--o{ DISHES : serves
  RESTAURANTS ||--o{ CARTS : scopes
  RESTAURANTS ||--o{ ORDERS : fulfills
  CARTS ||--o{ CART_ITEMS : contains
  DISHES ||--o{ CART_ITEMS : referenced_by
  CARTS ||--o{ CONFIRMATIONS : snapshots
  CONFIRMATIONS ||--|| ORDERS : authorizes
  ORDERS ||--o{ ORDER_ITEMS : contains
  DISHES ||--o{ ORDER_ITEMS : snapshotted_in
  CONVERSATIONS ||--o{ MESSAGES : has
```

## Migration Order (`supabase/migrations/`)

Generated with the pinned local Supabase CLI (`supabase@3.8.0`):

1. `20261225173621_core_types_and_tables.sql` — 11 tables in `public`
2. `20261225173813_constraints_and_indexes.sql` — `CHECK` constraints, composite FKs, partial unique index, B-tree/GIN indexes
3. `20261225173815_security_rls_and_grants.sql` — RLS enabled on all 11 tables, explicit `REVOKE`/`GRANT` least-privilege access, ownership policies
4. `20261225173817_supporting_triggers_and_functions.sql` — `SECURITY INVOKER` triggers with `search_path = ''` for `updated_at`, automatic `carts.version` increments, and order status transitions

## Table Responsibilities & Key Constraints

| Table           | Primary Key                           | Key Constraints & Design Notes                                                                                                                                                                                                                                                                                                                                                             |
| --------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `profiles`      | `user_id UUID` (FK → `auth.users.id`) | Allows incomplete onboarding (`city`, `diet`, `address`, coordinates nullable). `diet` ∈ `veg\|jain\|eggetarian\|nonveg`. Column-level `UPDATE` grant blocks clients from flipping `is_eval_user` or `user_id`.                                                                                                                                                                            |
| `restaurants`   | `id TEXT` (`^R[0-9]{3}$`)             | Preserves exact dataset IDs and untrusted `description` verbatim. `open_hours` validated as `HH:MM-HH:MM` (overnight windows handled in future commerce service).                                                                                                                                                                                                                          |
| `dishes`        | `id TEXT` (`^D[0-9]{4}$`)             | FK → `restaurants(id)`. No `UNIQUE (restaurant_id, name)` (dataset has 882 duplicate names). `spice_level` ∈ `0..5`. `jain_friendly = true` requires `veg_type = 'veg'`. `price_paise > 0`. Unique `(id, restaurant_id)` enables composite FK from `cart_items`.                                                                                                                           |
| `carts`         | `id UUID`                             | Partial unique index `carts_one_active_per_user_idx` enforces at most one `active` cart per user. One restaurant per active cart. `version >= 1` auto-increments on any item or checkout-relevant change.                                                                                                                                                                                  |
| `cart_items`    | `id UUID`                             | `quantity > 0`. `UNIQUE (cart_id, dish_id)`. Composite FKs `(cart_id, restaurant_id)` → `carts` and `(dish_id, restaurant_id)` → `dishes` guarantee restaurant consistency declaratively at the DB layer.                                                                                                                                                                                  |
| `confirmations` | `id UUID`                             | User-bound, cart-bound, `cart_version`-bound, `approved_total_paise > 0`, `checkout_snapshot` + `snapshot_hash`, `expires_at > created_at`, `used_at` (single-use), `revoked_at`, `requires_high_value_approval` / `high_value_approved`.                                                                                                                                                  |
| `orders`        | `id UUID`                             | `confirmation_id UUID NOT NULL UNIQUE` prevents duplicate orders on retry/race. Lifecycle: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, plus `CANCELLED` only from `PLACED` or `ACCEPTED`. `delivery_fee_paise` and `discount_paise` default to `0` (no unsupported fee/discount rules invented). `total_paise = subtotal_paise + delivery_fee_paise - discount_paise`. |
| `order_items`   | `id UUID`                             | Snapshots `dish_name_snapshot` and `unit_price_paise` so historical orders never change when menu prices change.                                                                                                                                                                                                                                                                           |
| `conversations` | `id UUID`                             | User-owned conversation threads (`user_id` FK → `profiles`).                                                                                                                                                                                                                                                                                                                               |
| `messages`      | `id UUID`                             | `role` ∈ `user\|assistant\|tool`, `content`, safe `metadata JSONB` (never store tokens/API keys/auth headers).                                                                                                                                                                                                                                                                             |
| `mcp_tokens`    | `id UUID`                             | Stores SHA-256 `token_hash` (64 chars, `UNIQUE`) and short `token_prefix` only — never plaintext bearer tokens.                                                                                                                                                                                                                                                                            |

## Access-Control Matrix & RLS Design

All 11 tables enable Row-Level Security (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`) and start with `REVOKE ALL ... FROM PUBLIC, anon, authenticated` so we never rely on Supabase's default `auto_expose_new_tables` exposure.

| Table           | `anon`   | `authenticated`                                                           | `service_role` | Notes                                                           |
| --------------- | -------- | ------------------------------------------------------------------------- | -------------- | --------------------------------------------------------------- |
| `restaurants`   | `SELECT` | `SELECT`                                                                  | Full           | Public read-only catalogue                                      |
| `dishes`        | `SELECT` | `SELECT`                                                                  | Full           | Public read-only catalogue                                      |
| `profiles`      | None     | `SELECT`, `INSERT` (`is_eval_user = false`), `UPDATE` (safe columns only) | Full           | Own row only (`(select auth.uid()) = user_id`)                  |
| `carts`         | None     | `SELECT`                                                                  | Full           | Own row only; mutations routed through guarded backend service  |
| `cart_items`    | None     | `SELECT`                                                                  | Full           | Scoped via parent `carts.user_id`                               |
| `confirmations` | None     | `SELECT`                                                                  | Full           | Own row only; creation/consumption only via backend transaction |
| `orders`        | None     | `SELECT`                                                                  | Full           | Own row only; never directly writable by clients                |
| `order_items`   | None     | `SELECT`                                                                  | Full           | Scoped via parent `orders.user_id`                              |
| `conversations` | None     | `SELECT`, `INSERT`, `UPDATE`, `DELETE`                                    | Full           | Own rows only                                                   |
| `messages`      | None     | `SELECT`, `INSERT`, `DELETE`                                              | Full           | Scoped via parent `conversations.user_id`                       |
| `mcp_tokens`    | **None** | **None**                                                                  | Full           | Zero client access; `token_hash` is never exposed               |

## Transactional Checkout Design (Deferred to Phase 4)

The executable checkout RPC / transaction is intentionally deferred until authentication, profile completeness, restaurant open-hours evaluation, and guardrail services exist. When implemented, checkout **must** execute inside one genuine PostgreSQL transaction:

1. Identify the authenticated `user_id` (never trusting any LLM-supplied user ID).
2. Lock the `confirmations` row `FOR UPDATE` and the `carts` row `FOR UPDATE`.
3. Verify `confirmations.user_id = user_id`, `used_at IS NULL`, `revoked_at IS NULL`, and `expires_at > now()`.
4. Verify `carts.id = confirmations.cart_id`, `carts.status = 'active'`, and `carts.version = confirmations.cart_version`.
5. Recompute `checkout_snapshot` hash and current dish prices (`price_paise`) inside the transaction.
6. Verify restaurant availability (`is_open = true` and within `open_hours`, including overnight windows).
7. Revalidate diet (`veg`, `jain`, `eggetarian`, `nonveg`) and allergen blocklist against every item in the cart.
8. Validate explicit budget and verify `requires_high_value_approval => high_value_approved = true` (default threshold ₹2,000 / `200000` paise).
9. Insert `orders` (guarded by `UNIQUE (confirmation_id)`) and `order_items` snapshots.
10. Mark `confirmations.used_at = now()`.
11. Clear `cart_items` / transition `carts.status = 'converted'` (incrementing `version`).
12. Commit atomically — any failure rolls back every step.

## Migration & Seeding Workflow (Cloud Development Without Local Docker)

1. **Validate dataset locally (no credentials required):**
   ```powershell
   npm run db:seed:validate
   ```
2. **Inspect migration status against linked project (`hidsitsmmiknfbzcxted`):**
   ```powershell
   npx supabase migration list --remote
   ```
3. **Review and apply pending migrations manually (ONLY after developer review):**
   ```powershell
   npx supabase migration up --remote
   ```
   _(Never run `supabase db reset --remote` against a shared or production database.)_
4. **Seed catalogue data idempotently (inserts missing rows only, never deletes or overwrites live edits):**
   ```powershell
   npm run db:seed
   ```
5. **Verify exact row counts (`120` restaurants, `3000` dishes):**
   ```powershell
   npm run db:verify
   ```
6. **Generate official TypeScript database types once migrations are applied:**
   ```powershell
   npx supabase gen types --lang=typescript --schema public --remote > packages/shared/src/types/database.generated.ts
   ```
