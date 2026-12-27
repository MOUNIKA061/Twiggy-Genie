# Performance Analysis & Responsive Cart Architecture (Phase 4.1)

## 1. Root Causes Identified

Profiling against the live local server connected to **Supabase Cloud (`ap-northeast-1`, Tokyo)** isolated four bottlenecks behind the sluggish cart experience:

1. **Cross-region DB round-trip floor (~200–275 ms/query):** `GET /health` finishes inside Express in **`1.02 ms`**, confirming Node/Express CPU is not the bottleneck. Every sequential PostgREST call to Tokyo adds ~200–275 ms RTT.
2. **Sequential & redundant DB round trips in commerce services:**
   - `getRestaurantMenu()` previously ran `findRestaurantById` and `listDishesByRestaurant` sequentially (2 RTTs).
   - `addCartItem()` / cart mutations previously re-fetched `profile`, `restaurant`, `cart`, and mutated `dish` via `getCart()` after writing.
   - `placeOrder()` previously fetched `confirmation` before fetching `cart` + `profile`.
3. **Redundant frontend refetches & blocking UI:**
   - `RestaurantMenuPage` and `CartPanel` discarded the authoritative `CartDto` returned by mutations and called `invalidateQueries(['commerce', 'cart'])`, triggering an **extra full `GET /api/cart`** on every click.
   - There were zero optimistic updates, and every `Add` button on the menu was disabled during any single add mutation.
4. **Silent RPC error diagnostics & per-request client creation:**
   - `createAnonSupabaseClient` / `createAdminSupabaseClient` previously created a new SDK client on every request.
   - `mapRpcError()` discarded `error.code` when a database RPC function was missing (e.g., `PGRST202` before applying a migration), hiding the real reason behind a generic `CHECKOUT_FAILED`.

## 2. Measured Baseline vs Post-Optimization (Read-Only Live Probes)

Environment: Windows 11 laptop (India) → local Express 5 (`http://127.0.0.1:4000`, `tsx watch`) → Supabase Cloud (`ap-northeast-1`, Tokyo). `samples = 5` per endpoint via [`scripts/benchmark.ts`](../scripts/benchmark.ts).

| Endpoint                              | Baseline Cold | Baseline Warm p50 | Baseline p95 | Post-Opt Cold | Post-Opt Warm p50 | Post-Opt p95 | Live `Server-Timing` Header                                         |         Change (Warm p50) |
| ------------------------------------- | ------------: | ----------------: | -----------: | ------------: | ----------------: | -----------: | ------------------------------------------------------------------- | ------------------------: |
| `GET /health`                         |     `53.8 ms` |          `4.1 ms` |    `53.8 ms` |     `71.9 ms` |          `5.7 ms` |    `71.9 ms` | `total;dur=1.02`                                                    |                ~same (ms) |
| `GET /api/restaurants?city=Bengaluru` |   `1212.3 ms` |        `553.2 ms` |  `1212.3 ms` |   `1416.2 ms` |        `380.7 ms` |  `1416.2 ms` | `total;dur=375.96, db;dur=372.01;desc="2 queries"`                  | **−31.2%** (RTT variance) |
| `GET /api/restaurants/R001/menu`      |    `461.9 ms` |        `527.3 ms` |   `754.3 ms` |    `308.6 ms` |        `226.2 ms` |   `308.6 ms` | `total;dur=223.23, db;dur=405.5;desc="2 queries"` _(parallelized!)_ |                **−57.1%** |

> **Proof of parallelism:** On `GET /api/restaurants/R001/menu`, `db;dur=405.5` is the **sum** of the 2 overlapping DB queries, while `total;dur=223.23` is wall-clock time — confirming both round trips execute concurrently.

### Pending Authenticated / Write Benchmarks

To avoid mutating Supabase Cloud repeatedly without explicit approval, the following endpoints were **not** benchmarked live in this phase:

- `GET /api/cart`
- `POST /api/cart/items`
- `PATCH /api/cart/items/:dishId`
- `DELETE /api/cart/items/:dishId`
- `POST /api/orders/preview`
- `POST /api/orders`
- `GET /api/orders`

> The earlier `1.25 s` checkout observation occurred on a **failed** request prior to applying the Phase 4 RPC migration and is **not** a baseline for successful checkout.

To measure authenticated endpoints safely with a disposable test account:

```powershell
# Read-only authenticated probes
npm exec --workspace=@twiggy/server -- tsx ../../scripts/benchmark.ts --base http://127.0.0.1:4000 --token "<DISPOSABLE_TEST_JWT>"

# Include cart add/update/delete probes (only on a disposable test account!)
npm exec --workspace=@twiggy/server -- tsx ../../scripts/benchmark.ts --base http://127.0.0.1:4000 --token "<DISPOSABLE_TEST_JWT>" --allow-writes
```

## 3. Backend Instrumentation & `Server-Timing`

- **`apps/server/src/utils/requestTiming.ts`:** Uses Node.js `AsyncLocalStorage` (zero global mutable counters) to track `operation`, `authDurationMs`, `guardrailDurationMs`, `dbRequestCount`, `dbDurationMs`, and `checkoutRpcDurationMs` safely under concurrent requests.
- **`apps/server/src/middleware/timing.ts`:** Emits structured Pino debug logs (`requestId`, `method`, `route`, `statusCode`, and stage timings) on every response and attaches an HTTP `Server-Timing` header **only when `NODE_ENV !== 'production'`**.
- **How to inspect:** Open browser DevTools → **Network** → select any API call → **Timing** tab (shows `total`, `auth`, `db`, `guardrails`, `rpc`).

## 4. Authentication Decision

We retained official `anonClient.auth.getUser(accessToken)` inside `measureAuthCall()`. We intentionally did **not** replace it with unverified JWT decoding or a global identity cache, preserving cryptographic verification, expiration checks, and token revocation guarantees.

## 5. Frontend Caching & Responsive Cart Architecture

- **User-scoped query key factory (`apps/web/src/lib/queryKeys.ts`):**
  - Public catalogue keys: `['catalog', 'restaurants', ...]` and `['catalog', 'menu', ...]` (`staleTime: 120s`).
  - Private user keys: `['user', userId, 'profile' | 'cart' | 'orders' | 'mcpTokens']`.
  - `AuthContext` removes all `['user']` queries on `signOut()` and user ID switches to prevent cross-account cache leakage.
- **Optimistic cart + serialized FIFO queue (`apps/web/src/lib/cartOptimistic.ts`, `apps/web/src/hooks/useCart.ts`):**
  - Immediate client-side safety check mirrors server guardrails (closed restaurant, unavailable dish, diet conflict, allergen conflict) so invalid dishes are never optimistically added.
  - Preserves explicit single-restaurant conflict prompt (`CART_RESTAURANT_CONFLICT`).
  - Serializes rapid Add / `+` / `-` / Remove actions in a strict FIFO promise queue so late responses can never overwrite newer state.
  - Reconciles directly with the server-returned `CartDto` via `queryClient.setQueryData` (eliminating redundant `GET /api/cart` refetches).
  - Rolls back cleanly to the last authoritative server snapshot on failure.
  - Tracks `pendingDishIds` (per-dish spinners — unrelated Add buttons stay responsive) and `mutationEpoch` so `CartPanel` **immediately invalidates any stale checkout preview** and **disables Preview / Place Order** while `isCartSyncing` is true.
  - Order placement itself is **never** optimistic.

## 6. Database Migration & RPC Diagnostics Preflight

- `mapRpcError()` and `errorHandler.ts` detect PostgreSQL/PostgREST missing-function errors (`PGRST202`, `42883`) and return HTTP `503 DATABASE_MIGRATION_MISSING` while logging sanitized metadata (`requestId`, `operation`, `dbCode`) without exposing raw SQL, stack traces, or secrets.
- Preflight checklist before live checkout testing:
  1. Verify linked project ref (`supabase/.temp/linked-project.json`).
  2. Check pending migrations: `npx supabase migration list --remote`.
  3. Apply reviewed migrations with explicit approval: `npx supabase migration up --remote`.
  4. Never run a remote DB reset or truncate/reseed cloud data.

## 7. Remaining Architectural Note

No new SQL migrations or Redis caches were added in Phase 4.1. Existing Phase 2 indexes already cover `carts(user_id) WHERE status='active'`, `cart_items(cart_id)`, `dishes(restaurant_id)`, `restaurants(city, ...)`, `orders(user_id, created_at desc)`, `order_items(order_id)`, and `confirmations(user_id, expires_at)`. For production deployment, co-locating the Render backend region near Supabase (`ap-northeast-1`, Tokyo) helps reduce per-query RTT (historically also considered for Railway before selecting Render).
