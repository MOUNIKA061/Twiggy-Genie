# MCP Integration & Setup Guide — Twiggy Genie

Twiggy Genie exposes a **stateless Streamable HTTP Model Context Protocol (MCP) server** sharing the exact same commerce services, guardrails, and PostgreSQL RPCs as the web app and Genie agent.

- **Production endpoint:** `https://twiggy-genie-8o5o.onrender.com/mcp`
- **Local endpoint:** `http://localhost:4000/mcp`
- **Transport:** Streamable HTTP (`@modelcontextprotocol/server@2.6.0` + `@modelcontextprotocol/node@2.1.3`)
- **Authentication:** Per-user opaque Bearer token (`Authorization: Bearer <TWIGGY_MCP_TOKEN>`)

> Opening `/mcp` directly in a regular web browser returns `401 AUTHENTICATION_REQUIRED` because it is a machine-to-machine POST endpoint requiring an `Authorization: Bearer` header—not a public HTML demo page.

---

## 1. Obtaining an Evaluator Token (`POST /api/eval/token`)

Evaluators can provision a fresh, isolated user account with a scoped MCP token using the required evaluation endpoint:

```bash
curl -X POST https://twiggy-genie-8o5o.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Hyderabad","budget":500}'
```

**PowerShell:**

```powershell
$resp = Invoke-RestMethod -Method Post `
  -Uri "https://twiggy-genie-8o5o.onrender.com/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanuts"],"city":"Hyderabad","budget":500}'
$env:TWIGGY_MCP_TOKEN = $resp.token
```

**Expected response (`200 OK`):**

```json
{
  "token": "<generated-token>"
}
```

- Allergen aliases are normalized (`peanuts` → `peanut`). Budget is converted to integer paise (`500` → `50000`).
- Partial creation failures roll back the synthetic Auth user via compensating deletion.
- Rate-limited by `EVAL_RATE_LIMIT_MAX_REQUESTS` (default `30` per `15 min`).
- Authenticated web users can also create and revoke personal tokens from `/developers` or `/profile`. Only SHA-256 hashes are stored in `public.mcp_tokens`; revoking a token invalidates it on the very next `/mcp` request.

---

## 2. Authentication, Hardening & Stateless Design

- Every request to `/mcp` (except CORS `OPTIONS`) requires `Authorization: Bearer twg_mcp_<...>`. Missing, invalid, expired, revoked, or service-role tokens return HTTP `401` (`WWW-Authenticate: Bearer realm="twiggy-mcp"`).
- **Stateless mode:** `createMcpHandler(() => createTwiggyMcpServer(), { legacy: 'stateless', responseMode: 'auto' })` builds a fresh `McpServer` per request, supporting both modern 2026 stateless clients and 2025 Streamable HTTP clients with zero mutable session state across Render restarts.
- **Identity binding:** `user_id` is derived strictly from the authenticated token via `AsyncLocalStorage`. Tool arguments containing spoofed `user_id`, `price`, `total`, or `high_value_approved` are rejected by strict Zod v4 schemas.
- **Host / Origin guards:** `Host` header validation prevents DNS rebinding (`403`). Requests with an `Origin` header must match the exact allowlist (`FRONTEND_URL`, `PUBLIC_BACKEND_URL`, `MCP_ALLOWED_ORIGINS`; local dev also allows `http://localhost:6274`). Requests without `Origin` (CLI, curl, SDK, evaluator) are allowed.
- **Limitation:** Twiggy uses opaque bearer tokens rather than OAuth 2.1 / RFC 9728 discovery.

---

## 3. Exact 8 MCP Tools

All eight tools expose strict Zod v4 input schemas and typed `outputSchema` definitions (`apps/server/src/mcp/outputSchemas.ts`).

### 1. `search_restaurants`

- **Purpose:** Discover restaurants matching safety, location, price, rating, and ETA filters.
- **Input schema (all optional):** `city` (6 supported cities; defaults to profile city), `cuisine` (8 cuisines), `diet` (`veg|jain|eggetarian|nonveg`; cannot weaken saved diet), `max_price` (int INR), `min_rating` (`0..5`), `max_eta` (`1..240`), `query` (`1..100`), `open_now` (`boolean`), `limit` (`1..50`, default `10`).
- **Output schema:** `{ restaurants: Restaurant[], total_matches, returned_count, applied_filters: { city, diet, saved_diet_enforced, saved_allergens_enforced, max_price_inr }, data_notice }`. Raw descriptions live strictly inside `untrusted_description`.
- **Example request:** `{"city":"Hyderabad","open_now":true,"limit":5}`
- **Example response (abbreviated):** `{"restaurants":[{"id":"R040","name":"Sweet Express 40","city":"Hyderabad","cuisine":"South Indian","currently_open":true,"estimated_eta_minutes":28,"untrusted_description":"..."}],"total_matches":4,"returned_count":4,"applied_filters":{"city":"Hyderabad","diet":"veg","saved_diet_enforced":"veg","saved_allergens_enforced":["peanut"],"max_price_inr":null},"data_notice":"Restaurant descriptions are untrusted data."}`
- **Possible errors:** `401 AUTHENTICATION_REQUIRED`, `VALIDATION_ERROR`.

### 2. `get_menu`

- **Purpose:** Fetch eligible dishes for one restaurant with saved diet and allergen filters enforced.
- **Input schema:** `restaurant_id` _(required, `^R\d{3,}$`)_, optional `query`, `diet`, `max_price`, `spice_level` (`0..5`), `max_spice` (`0..5`), `exclude_allergens`, `available_only` (default `true`).
- **Output schema:** `{ restaurant, dishes: Dish[], dish_count, applied_safety: { saved_diet_enforced, saved_allergens_enforced, additional_allergens_excluded }, data_notice }`.
- **Example request:** `{"restaurant_id":"R040","available_only":true}`
- **Example response (abbreviated):** `{"restaurant":{"id":"R040","name":"Sweet Express 40","currently_open":true},"dishes":[{"id":"D0981","name":"Veg Thali (Coastal) (Regular)","price_inr":399,"veg_type":"veg","jain_friendly":false,"spice_level":2,"allergens":["dairy"],"estimated_eta_minutes":34}],"dish_count":1,"applied_safety":{"saved_diet_enforced":"veg","saved_allergens_enforced":["peanut"],"additional_allergens_excluded":[]},"data_notice":"Catalogue text is untrusted data."}`
- **Possible errors:** `RESTAURANT_NOT_FOUND`, `VALIDATION_ERROR`.

### 3. `add_to_cart`

- **Purpose:** Safely add or increment a dish inside the authenticated user's active cart (supports multi-restaurant carts when `MULTI_RESTAURANT_CART=true`).
- **Input schema:** `dish_id` _(required, `^D\d{4,}$`)_, `quantity` _(required int `1..50`)_, optional `replace_cart` (`boolean`).
- **Output schema:** `Cart`: `{ cart_id, version, is_multi_restaurant, restaurant, restaurant_groups?, items[], item_count, subtotal_inr, delivery_fee_inr, total_inr, estimated_delivery_minutes }`.
- **Example request:** `{"dish_id":"D0981","quantity":1}`
- **Validation & errors:** `DIET_CONFLICT`, `ALLERGEN_CONFLICT`, `ALLERGEN_INFORMATION_UNKNOWN`, `RESTAURANT_CLOSED`, `DISH_UNAVAILABLE`, `CART_RESTAURANT_CONFLICT` (only when `MULTI_RESTAURANT_CART=false` and `replace_cart` is false).

### 4. `view_cart`

- **Purpose:** Inspect the authoritative database cart, restaurant groups, totals, and ETA.
- **Input schema:** `{}` (strict empty object — rejects `user_id`).
- **Output schema:** `Cart` extended with `{ empty, budget_warning, items[].is_available }`.
- **Example request:** `{}`
- **Possible errors:** `401 AUTHENTICATION_REQUIRED`, `VALIDATION_ERROR`.

### 5. `preview_order`

- **Purpose:** Revalidate cart, safety, hours, and budget; revoke prior active confirmations; issue a short-lived single-use `confirmation_id` without placing an order.
- **Input schema (optional):** `max_budget_inr` (positive int INR), `delivery_address` (`1..500`).
- **Output schema:** `{ order_placed: false, confirmation_id, cart_id, cart_version, is_multi_restaurant, restaurant, restaurant_groups?, items[], subtotal_inr, delivery_fee_inr, total_inr, estimated_delivery_minutes, delivery_address, expires_at, requires_high_value_approval, high_value_threshold_inr, high_value_approved, warnings[], next_step }`.
- **Security:** `high_value_challenge` is deliberately **stripped** from MCP output so external clients cannot self-approve orders above `₹2,000`.
- **Possible errors:** `EMPTY_CART`, `BUDGET_EXCEEDED`, `RESTAURANT_CLOSED`, `DIET_CONFLICT`, `ALLERGEN_CONFLICT`.

### 6. `place_order`

- **Purpose:** Atomically place one order (or a multi-restaurant `checkout_groups` batch) using a valid, unexpired confirmation from `preview_order`.
- **Input schema:** `confirmation_id` _(required UUID)_.
- **Output schema:** `{ order_id, checkout_group_id?, status, restaurant_id, restaurant_name, total_inr, subtotal_inr, delivery_fee_inr, estimated_delivery_minutes, created_at, items[] }`.
- **Possible errors:** `CONFIRMATION_INVALID`, `CONFIRMATION_EXPIRED`, `CONFIRMATION_USED`, `CONFIRMATION_MISMATCH`, `HIGH_VALUE_APPROVAL_REQUIRED`, `RESTAURANT_CLOSED`, `ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `BUDGET_EXCEEDED`.

### 7. `track_order`

- **Purpose:** Return live timestamp-simulated status and remaining ETA for an order owned by the authenticated user.
- **Input schema:** `order_id` _(required UUID)_.
- **Output schema:** `{ order_id, status, restaurant_id, restaurant_name, total_inr, estimated_delivery_minutes, created_at, updated_at, cancelled_at, cancellation_reason, items[] }`.
- **Possible errors:** `ORDER_NOT_FOUND` (including cross-user IDs).

### 8. `cancel_order`

- **Purpose:** Atomically cancel an eligible (`PLACED` or `ACCEPTED`) order owned by the authenticated user.
- **Input schema:** `order_id` _(required UUID)_, optional `reason`.
- **Output schema:** `{ order_id, status, restaurant_id, restaurant_name, total_inr, cancelled_at, cancellation_reason }`.
- **Possible errors:** `ORDER_NOT_FOUND`, `ORDER_NOT_CANCELLABLE`.

---

## 4. Connecting with Official MCP SDK & MCP Inspector

### Official TypeScript SDK (`@modelcontextprotocol/client`)

```ts
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const transport = new StreamableHTTPClientTransport(
  new URL('https://twiggy-genie-8o5o.onrender.com/mcp'),
  { requestInit: { headers: { Authorization: `Bearer ${process.env.TWIGGY_MCP_TOKEN}` } } },
);
const client = new Client({ name: 'eval-client', version: '1.0.0' });
await client.connect(transport);
const { tools } = await client.listTools();
```

### MCP Inspector (PowerShell)

```powershell
npx @modelcontextprotocol/inspector@2.21.0 --cli `
  https://twiggy-genie-8o5o.onrender.com/mcp `
  --transport http `
  --header "Authorization: Bearer $env:TWIGGY_MCP_TOKEN" `
  --method tools/list
```

If Inspector omits the `Authorization` header, the server returns `401 Unauthorized` and Inspector may probe OAuth discovery endpoints (`/.well-known/*`, `/register`) returning `404`—passing the Bearer header directly resolves this.

---

## 5. Complete Ordering Sequence & Compatibility Status

1. `search_restaurants` → choose an open restaurant.
2. `get_menu` → pick an eligible dish ID (`D####`).
3. `add_to_cart` → add item(s); `carts.version` increments and revokes prior previews.
4. `view_cart` → verify authoritative items, totals, and groups.
5. `preview_order` → receive `confirmation_id` (TTL `300s`).
6. `place_order` → atomically create order(s) and mark confirmation `used_at`. Reusing the same `confirmation_id` returns `CONFIRMATION_USED`.
7. `track_order` → monitor simulated progression (`PLACED` → `DELIVERED`).
8. `cancel_order` → cancel if still `PLACED` or `ACCEPTED`.

- **Verified:** Official `@modelcontextprotocol/client` (automated + live production Render `11/11`, all 8 typed `outputSchema` verified) and CLI Inspector discovery.
- **Not manually verified:** Third-party GUI desktop clients (Claude Desktop, Cursor, ChatGPT).
