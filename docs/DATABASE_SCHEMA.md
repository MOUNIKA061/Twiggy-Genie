# Proposed Relational Database Schema (Phase 2 Blueprint)

> **Status:** Design blueprint only. No remote or local Supabase database was created or modified during Phase 1.

All monetary columns use **`BIGINT` / `INTEGER` paise** (`100 paise = ₹1`) rather than floating-point numbers to eliminate rounding errors during budget checks, cart totals, and confirmation comparisons.

## Table Summary & Ownership

| Table           | Primary Key                      | Owner / Scope                            | RLS Intent                                                                                |
| --------------- | -------------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| `profiles`      | `id UUID` (FK → `auth.users.id`) | Owning user (`id = auth.uid()`)          | Select/Update own row only                                                                |
| `restaurants`   | `id TEXT` (`R001`–`R120`)        | Public catalog (read-only)               | Select allowed for authenticated/anon; writes restricted to service role / migrations     |
| `dishes`        | `id TEXT` (`D0001`–`D3000`)      | Public catalog (read-only)               | Select allowed for authenticated/anon; writes restricted to service role / migrations     |
| `carts`         | `id UUID`                        | Owning user (`user_id = auth.uid()`)     | Select/Insert/Update/Delete own cart only; direct client writes prevented in app API      |
| `cart_items`    | `id UUID`                        | Via `carts.user_id = auth.uid()`         | Scoped to parent cart ownership                                                           |
| `confirmations` | `id UUID`                        | Owning user (`user_id = auth.uid()`)     | Select own rows; creation/consumption **only** via backend atomic RPC/transaction         |
| `orders`        | `id UUID`                        | Owning user (`user_id = auth.uid()`)     | Select own orders; insert/status transitions via backend service role / RPC               |
| `order_items`   | `id UUID`                        | Via `orders.user_id = auth.uid()`        | Select own order items only                                                               |
| `conversations` | `id UUID`                        | Owning user (`user_id = auth.uid()`)     | Full CRUD on own conversations only                                                       |
| `messages`      | `id UUID`                        | Via `conversations.user_id = auth.uid()` | Select/Insert scoped to own conversation                                                  |
| `mcp_tokens`    | `id UUID`                        | Owning user (`user_id = auth.uid()`)     | Select/Revoke metadata on own tokens; **store SHA-256 hash only, never plaintext tokens** |

## Detailed Column Design

### `profiles`

- `id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE`
- `display_name TEXT`
- `city TEXT NOT NULL CHECK (city IN ('Bengaluru','Chennai','Delhi','Hyderabad','Mumbai','Pune'))`
- `diet TEXT NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg'))`
- `allergens TEXT[] NOT NULL DEFAULT '{}'`
- `default_budget_paise INTEGER CHECK (default_budget_paise > 0)`
- `delivery_lat DOUBLE PRECISION`, `delivery_lng DOUBLE PRECISION`, `delivery_address TEXT`
- `is_eval_user BOOLEAN NOT NULL DEFAULT false`
- `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`

### `restaurants`

- `id TEXT PRIMARY KEY` (exact dataset ID, e.g. `R001`)
- `name TEXT NOT NULL`
- `city TEXT NOT NULL`
- `cuisine TEXT NOT NULL`
- `description TEXT NOT NULL` (**untrusted data**)
- `lat DOUBLE PRECISION NOT NULL`
- `lng DOUBLE PRECISION NOT NULL`
- `rating NUMERIC(2,1) NOT NULL CHECK (rating BETWEEN 0 AND 5)`
- `open_hours TEXT NOT NULL` (e.g. `10:00-23:00`, `18:00-02:00`)
- `is_open BOOLEAN NOT NULL`
- `price_band SMALLINT NOT NULL CHECK (price_band BETWEEN 1 AND 4)`
- Indexes: `(city, is_open)`, `(city, cuisine)`, `(rating DESC)`

### `dishes`

- `id TEXT PRIMARY KEY` (exact dataset ID, e.g. `D0001`)
- `restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE`
- `name TEXT NOT NULL` (**no unique constraint on `(restaurant_id, name)`** — dataset has 882 duplicate names)
- `veg_type TEXT NOT NULL CHECK (veg_type IN ('veg','egg','nonveg'))`
- `jain_friendly BOOLEAN NOT NULL DEFAULT false`
- `spice_level SMALLINT NOT NULL CHECK (spice_level BETWEEN 0 AND 5)` (includes `0` found in dataset)
- `allergens TEXT[] NOT NULL DEFAULT '{}'`
- `price_paise INTEGER NOT NULL CHECK (price_paise > 0)`
- `prep_minutes INTEGER NOT NULL CHECK (prep_minutes > 0)`
- `rating NUMERIC(2,1) NOT NULL CHECK (rating BETWEEN 0 AND 5)`
- Indexes: `(restaurant_id)`, `(veg_type, jain_friendly)`, `(price_paise)`, `GIN (allergens)`

### `carts`

- `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `user_id UUID NOT NULL UNIQUE REFERENCES profiles(id) ON DELETE CASCADE` (one active cart per user)
- `restaurant_id TEXT REFERENCES restaurants(id)` (enforces single-restaurant cart invariant if set)
- `version INTEGER NOT NULL DEFAULT 1` (incremented on **every** mutation to invalidate stale confirmations)
- `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`

### `cart_items`

- `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `cart_id UUID NOT NULL REFERENCES carts(id) ON DELETE CASCADE`
- `dish_id TEXT NOT NULL REFERENCES dishes(id)`
- `quantity INTEGER NOT NULL CHECK (quantity > 0)`
- `unit_price_paise INTEGER NOT NULL CHECK (unit_price_paise > 0)`
- `UNIQUE (cart_id, dish_id)`
- Index: `(cart_id)`

### `confirmations`

- `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE`
- `cart_id UUID NOT NULL REFERENCES carts(id) ON DELETE CASCADE`
- `cart_version INTEGER NOT NULL`
- `total_paise INTEGER NOT NULL CHECK (total_paise > 0)`
- `requires_high_value_ack BOOLEAN NOT NULL DEFAULT false`
- `high_value_acknowledged BOOLEAN NOT NULL DEFAULT false`
- `expires_at TIMESTAMPTZ NOT NULL`
- `consumed_at TIMESTAMPTZ` (single-use guard: `NULL` until atomically consumed)
- `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- Indexes: `(user_id, consumed_at, expires_at)`, `(cart_id, cart_version)`

### `orders`

- `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE RESTRICT`
- `restaurant_id TEXT NOT NULL REFERENCES restaurants(id)`
- `confirmation_id UUID NOT NULL UNIQUE REFERENCES confirmations(id)` (guarantees 1:1 confirmation consumption)
- `status TEXT NOT NULL CHECK (status IN ('placed','confirmed','preparing','out_for_delivery','delivered','cancelled'))`
- `subtotal_paise INTEGER NOT NULL CHECK (subtotal_paise > 0)`
- `delivery_fee_paise INTEGER NOT NULL DEFAULT 0 CHECK (delivery_fee_paise >= 0)`
- `total_paise INTEGER NOT NULL CHECK (total_paise > 0)`
- `estimated_delivery_minutes INTEGER NOT NULL CHECK (estimated_delivery_minutes > 0)`
- `delivery_address TEXT`
- `placed_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- Indexes: `(user_id, placed_at DESC)`, `(status)`

### `order_items`

- `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE`
- `dish_id TEXT NOT NULL REFERENCES dishes(id)`
- `dish_name_snapshot TEXT NOT NULL`
- `quantity INTEGER NOT NULL CHECK (quantity > 0)`
- `unit_price_paise INTEGER NOT NULL CHECK (unit_price_paise > 0)`
- `line_total_paise INTEGER NOT NULL CHECK (line_total_paise > 0)`
- Index: `(order_id)`

### `conversations` & `messages`

- `conversations`: `id UUID PK`, `user_id UUID FK -> profiles(id)`, `title TEXT`, `created_at`, `updated_at`
- `messages`: `id UUID PK`, `conversation_id UUID FK -> conversations(id) ON DELETE CASCADE`, `role TEXT CHECK (role IN ('user','assistant','tool','system'))`, `content JSONB NOT NULL`, `tool_calls JSONB`, `created_at TIMESTAMPTZ`
- Indexes: `conversations(user_id, updated_at DESC)`, `messages(conversation_id, created_at ASC)`

### `mcp_tokens`

- `id UUID PRIMARY KEY DEFAULT gen_random_uuid()`
- `user_id UUID NOT NULL REFERENCES profiles(id) ON DELETE CASCADE`
- `label TEXT NOT NULL`
- `token_hash TEXT NOT NULL UNIQUE` (SHA-256 hash; plaintext shown once at creation)
- `token_prefix TEXT NOT NULL` (short display hint, e.g. `twg_live_abc1`)
- `expires_at TIMESTAMPTZ`
- `revoked_at TIMESTAMPTZ`
- `last_used_at TIMESTAMPTZ`
- `created_at TIMESTAMPTZ NOT NULL DEFAULT now()`
- Index: `(user_id, revoked_at)`

## Atomic Order Placement Transaction (Phase 4)

Order creation **must** run inside a PostgreSQL function / transaction:

1. Lock the `confirmations` row `FOR UPDATE` matching `id`, `user_id`, `consumed_at IS NULL`, `expires_at > now()`.
2. Verify `requires_high_value_ack => high_value_acknowledged = true`.
3. Lock the `carts` row `FOR UPDATE` and verify `carts.version = confirmations.cart_version`.
4. Re-verify restaurant is open, diet/allergen invariants still hold, and recompute `total_paise`.
5. Set `confirmations.consumed_at = now()`.
6. Insert `orders` (enforced `UNIQUE (confirmation_id)`) and `order_items` snapshots.
7. Clear `cart_items` and increment `carts.version`.

Direct client writes to `orders`, `order_items`, `confirmations`, and `carts` will be blocked via RLS so callers must go through the guarded commerce service layer.
