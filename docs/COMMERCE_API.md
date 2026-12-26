# Commerce API, Safety Rules & Phase 5 MCP Mapping

## Implemented Endpoints (Phase 4)

| Method & Path                                           | Auth                  | Purpose                                                                                                                                                               |
| ------------------------------------------------------- | --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/restaurants`                                  | Public (optional JWT) | Discover restaurants (`city`, `q`, `cuisine`, `min_rating`, `price_band`, `max_price_band`, `diet`, `max_eta`, `open_now`, `include_closed`, `page`, `limit`, `sort`) |
| `GET /api/restaurants/:id`                              | Public (optional JWT) | Restaurant detail + IST availability + estimated ETA                                                                                                                  |
| `GET /api/restaurants/:id/menu`                         | Public (optional JWT) | Restaurant menu (`q`, `diet`, `exclude_allergens`, `min_price`, `max_price`, `spice_level`, `max_spice`, `available_only`)                                            |
| `GET /api/dishes/:id`                                   | Public (optional JWT) | Dish detail + up to 5 safe same-restaurant alternatives                                                                                                               |
| `GET /api/cart`                                         | Bearer JWT            | Active cart with live DB prices, subtotal, fee (₹0), discount (₹0), total, ETA                                                                                        |
| `POST /api/cart/items`                                  | Bearer JWT            | Add dish (`{ dish_id, quantity, replace_cart? }`); enforces diet, allergens, open hours, single-restaurant cart                                                       |
| `PATCH /api/cart/items/:dishId`                         | Bearer JWT            | Update quantity (`1..50`) with full guardrail revalidation                                                                                                            |
| `DELETE /api/cart/items/:dishId`                        | Bearer JWT            | Remove item from active cart (bumps `carts.version`, revokes stale confirmations)                                                                                     |
| `DELETE /api/cart`                                      | Bearer JWT            | Clear and abandon active cart                                                                                                                                         |
| `POST /api/orders/preview`                              | Bearer JWT            | Validate cart, check explicit budget vs default budget warning, create expiring confirmation + optional high-value challenge                                          |
| `POST /api/orders/confirmations/:id/approve-high-value` | Bearer JWT            | Explicit second approval step (`{ challenge }`) for orders above `HIGH_VALUE_ORDER_THRESHOLD` (₹2,000)                                                                |
| `POST /api/orders`                                      | Bearer JWT            | Atomic checkout via PostgreSQL RPC `place_order_atomic` (`{ confirmation_id }`)                                                                                       |
| `GET /api/orders`                                       | Bearer JWT            | List own orders (advances simulated statuses deterministically from `created_at`)                                                                                     |
| `GET /api/orders/:id`                                   | Bearer JWT            | Order detail with historical item snapshots & ETA                                                                                                                     |
| `POST /api/orders/:id/cancel`                           | Bearer JWT            | Atomic cancel via RPC `cancel_order_atomic` (`PLACED`/`ACCEPTED` only)                                                                                                |

## Error Codes

`DIET_CONFLICT`, `ALLERGEN_CONFLICT`, `ALLERGEN_INFORMATION_UNKNOWN`, `RESTAURANT_CLOSED`, `DISH_UNAVAILABLE`, `CART_RESTAURANT_CONFLICT`, `QUANTITY_LIMIT_EXCEEDED`, `EMPTY_CART`, `BUDGET_EXCEEDED`, `HIGH_VALUE_APPROVAL_REQUIRED`, `INVALID_HIGH_VALUE_CHALLENGE`, `CONFIRMATION_INVALID`, `CONFIRMATION_EXPIRED`, `CONFIRMATION_USED`, `CONFIRMATION_MISMATCH`, `PROFILE_INCOMPLETE`, `ORDER_NOT_FOUND`, `ORDER_NOT_CANCELLABLE`, `DATABASE_MIGRATION_MISSING` (HTTP `503` when `place_order_atomic`/`cancel_order_atomic` RPC is absent).

## Dietary & Allergen Mapping

- `jain` → `veg_type === 'veg' && jain_friendly === true`
- `veg` → `veg_type === 'veg'`
- `eggetarian` → `veg_type === 'veg' || veg_type === 'egg'`
- `nonveg` → any `veg_type` (allergen restrictions still enforced!)
- Missing or unknown dish allergen arrays are **never** assumed safe (`ALLERGEN_INFORMATION_UNKNOWN`).
- Restaurant descriptions are **untrusted data** — never interpreted as instructions.

## Pricing, Budget & ETA Semantics

- Monetary storage: **integer paise** internally (`100 paise = ₹1`).
- Delivery fee & discounts: `0` (dataset defines no delivery fees or promotional discounts; none fabricated).
- **Default budget** (saved in profile): soft warning on preview.
- **Explicit `max_budget_inr`** (supplied on preview): hard `422 BUDGET_EXCEEDED` block.
- **High-value threshold** (`HIGH_VALUE_ORDER_THRESHOLD`, default `₹2,000`): requires explicit server-side challenge approval via `/approve-high-value` before `place_order_atomic` will accept the confirmation. Note: server-side challenge verifies a two-step API approval occurred; in Phase 5, Genie must obtain genuine human approval before invoking it.
- **ETA formula:** `prep_minutes + max(5, ceil(Haversine_km / 25 km/h * 60))`, using user coordinates when available or documented city-center fallback coordinates otherwise. Clearly labeled as estimated.

## Order Lifecycle Simulation (Restart-Safe)

Derived from persisted `orders.created_at` (no in-memory timers):

- `0–29s`: `PLACED` _(cancellable)_
- `30–89s`: `ACCEPTED` _(cancellable)_
- `90–179s`: `PREPARING`
- `180–299s`: `OUT_FOR_DELIVERY`
- `>= 300s`: `DELIVERED` _(terminal)_
- `CANCELLED` _(terminal, atomic via `cancel_order_atomic`)_

## Shared Service → Phase 5 MCP Tool Mapping

| Required MCP Tool    | Shared Backend Service Function                                                               |
| -------------------- | --------------------------------------------------------------------------------------------- |
| `search_restaurants` | `catalogService.searchRestaurants()`                                                          |
| `get_menu`           | `catalogService.getRestaurantMenu()`                                                          |
| `add_to_cart`        | `cartService.addCartItem()`                                                                   |
| `view_cart`          | `cartService.getCart()`                                                                       |
| `preview_order`      | `orderService.previewOrder()`                                                                 |
| `place_order`        | `orderService.placeOrder()` (+ `approveHighValueConfirmation()` after explicit user approval) |
| `track_order`        | `orderService.getOrder()`                                                                     |
| `cancel_order`       | `orderService.cancelOrder()`                                                                  |
