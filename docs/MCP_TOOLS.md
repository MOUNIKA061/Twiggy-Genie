# MCP Tool Reference — Twiggy Genie

All 8 tools are registered on the stateless Streamable HTTP MCP server at `/mcp` and share the authoritative backend commerce services. Every tool schema uses strict Zod v4 validation (`additionalProperties: false` semantics), rejecting unknown fields such as spoofed `user_id`, `price`, `total`, or `high_value_approved`.

## Tool-to-Service Mapping

| Tool                 | Existing Service Reused                                  | Read-Only | Destructive | Idempotent | Auth Required |
| -------------------- | -------------------------------------------------------- | --------- | ----------- | ---------- | ------------- |
| `search_restaurants` | `catalogService.searchRestaurants()`                     | Yes       | No          | Yes        | MCP Bearer    |
| `get_menu`           | `catalogService.getRestaurantMenu()`                     | Yes       | No          | Yes        | MCP Bearer    |
| `add_to_cart`        | `cartService.addCartItem()`                              | No        | No          | No         | MCP Bearer    |
| `view_cart`          | `cartService.getCart()`                                  | Yes       | No          | Yes        | MCP Bearer    |
| `preview_order`      | `orderService.previewOrder()`                            | No\*      | No          | No         | MCP Bearer    |
| `place_order`        | `orderService.placeOrder()` (`place_order_atomic` RPC)   | No        | Yes         | No         | MCP Bearer    |
| `track_order`        | `orderService.getOrder()`                                | Yes       | No          | Yes        | MCP Bearer    |
| `cancel_order`       | `orderService.cancelOrder()` (`cancel_order_atomic` RPC) | No        | Yes         | No         | MCP Bearer    |

\*`preview_order` creates a short-lived database confirmation record without placing an order.

> **Security note:** MCP tool annotations are advisory metadata for clients only. All ownership, safety, pricing, and confirmation checks are enforced deterministically on the backend and inside PostgreSQL.

## Tool Contracts

### 1. `search_restaurants`

Inputs (all optional):

- `city`: `Bengaluru | Chennai | Delhi | Hyderabad | Mumbai | Pune` (defaults to authenticated user's saved city)
- `cuisine`: `Biryani | Chinese | Desserts | Healthy | North Indian | Seafood | South Indian | Street Food`
- `diet`: `veg | jain | eggetarian | nonveg` (cannot weaken saved user diet)
- `max_price`: positive integer INR (only returns restaurants that have an available, safe dish at or below this price)
- `min_rating`: number `0..5`
- `max_eta`: integer `1..240`
- `query`: string `1..100`
- `open_now`: boolean
- `limit`: integer `1..50` (default `10`)

Output: `{ restaurants: [...], total_matches, returned_count, applied_filters, data_notice }`. Each restaurant isolates third-party description text inside `untrusted_description`.

### 2. `get_menu`

Inputs:

- `restaurant_id` _(required)_: `^R\d{3,}$` (e.g. `R001`)
- `query`, `diet`, `max_price`, `spice_level` (`0..5`), `max_spice` (`0..5`), `exclude_allergens` (normalized and unioned with saved profile allergens), `available_only` (default `true`)

Output: `{ restaurant, dishes, dish_count, applied_safety, data_notice }`. Missing allergen arrays are **never** treated as safe.

### 3. `add_to_cart`

Inputs:

- `dish_id` _(required)_: `^D\d{4,}$` (e.g. `D0001`)
- `quantity` _(required)_: integer `1..50`
- `replace_cart` _(optional)_: boolean — never silently clears a cart from another restaurant; returns `CART_RESTAURANT_CONFLICT` unless explicitly confirmed true.

Output: authoritative DB cart (`cart_id`, `version`, `restaurant`, `items`, `item_count`, `subtotal_inr`, `delivery_fee_inr`, `total_inr`, `estimated_delivery_minutes`).

### 4. `view_cart`

Inputs: `{}` (strict empty object — rejects `user_id`).

Output: authoritative DB cart (`empty`, `cart_id`, `version`, `restaurant`, `items`, totals, ETA, `budget_warning`).

### 5. `preview_order`

Inputs (all optional):

- `max_budget_inr`: positive integer INR (hard block `BUDGET_EXCEEDED` if exceeded)
- `delivery_address`: string `1..500`

Output: `{ order_placed: false, confirmation_id, cart_id, cart_version, restaurant, items, subtotal_inr, delivery_fee_inr, total_inr, estimated_delivery_minutes, delivery_address, expires_at, requires_high_value_approval, high_value_threshold_inr, high_value_approved, warnings, next_step }`.

**High-value safety:** `high_value_challenge` is deliberately **omitted** from MCP `preview_order` output so external LLM/MCP clients cannot self-approve orders above `HIGH_VALUE_ORDER_THRESHOLD` (₹2,000). Users must complete additional approval via the trusted web app (`POST /api/orders/confirmations/:id/approve-high-value`).

### 6. `place_order`

Inputs:

- `confirmation_id` _(required)_: valid UUID from `preview_order`.

Rejects missing/invalid/expired/reused/cross-user confirmations, stale cart versions, changed prices, unavailable dishes, closed restaurants, diet/allergen conflicts, exceeded explicit budgets, and unapproved high-value orders. Executes atomically via PostgreSQL RPC `public.place_order_atomic`.

Output: `{ order_id, status, restaurant_id, restaurant_name, total_inr, subtotal_inr, delivery_fee_inr, estimated_delivery_minutes, created_at, items }`.

> **Important consent distinction:** A valid `confirmation_id` proves a preview exists and is fresh — it does not cryptographically prove a human approved it. External MCP hosts must follow explicit user-approval instructions, and the Phase 6 Genie agent will enforce human approval via trusted application state.

### 7. `track_order`

Inputs:

- `order_id` _(required)_: UUID owned by the authenticated user.

Lifecycle stages (restart-safe from `orders.created_at`): `PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED` (plus `CANCELLED`).

### 8. `cancel_order`

Inputs:

- `order_id` _(required)_: UUID owned by the authenticated user.
- `reason` _(optional)_: string `1..300`.

Uses atomic PostgreSQL RPC `public.cancel_order_atomic`. Allowed only while status is `PLACED` or `ACCEPTED`.

## Error Codes

| Category           | Codes                                                                                                                                                                                                                   |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Auth (HTTP 401)    | `AUTHENTICATION_REQUIRED`, `INVALID_AUTH_HEADER`, `INVALID_MCP_TOKEN`, `MCP_TOKEN_EXPIRED`, `MCP_TOKEN_REVOKED`                                                                                                         |
| Origin/Host (403)  | `FORBIDDEN_REQUEST_ORIGIN`                                                                                                                                                                                              |
| Validation         | `INVALID_ARGUMENTS`, `INVALID_IDENTIFIER`                                                                                                                                                                               |
| Catalogue & Safety | `RESTAURANT_NOT_FOUND`, `RESTAURANT_CLOSED`, `DISH_NOT_FOUND`, `DISH_UNAVAILABLE`, `DIET_CONFLICT`, `ALLERGEN_CONFLICT`, `ALLERGEN_INFORMATION_UNKNOWN`, `BUDGET_EXCEEDED`                                              |
| Cart & Checkout    | `CART_RESTAURANT_CONFLICT`, `QUANTITY_LIMIT_EXCEEDED`, `EMPTY_CART`, `PROFILE_INCOMPLETE`, `CONFIRMATION_INVALID`, `CONFIRMATION_EXPIRED`, `CONFIRMATION_USED`, `CONFIRMATION_MISMATCH`, `HIGH_VALUE_APPROVAL_REQUIRED` |
| Orders             | `ORDER_NOT_FOUND`, `ORDER_NOT_CANCELLABLE`                                                                                                                                                                              |
| Infrastructure     | `DATABASE_MIGRATION_MISSING`, `DATABASE_ERROR`, `INTERNAL_TOOL_ERROR`                                                                                                                                                   |

Raw SQL, database credentials, bearer tokens, and stack traces are never returned to MCP clients.
