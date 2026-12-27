# MCP Setup & Architecture Guide — Twiggy Genie (Phase 5)

## 1. Overview

Twiggy Genie exposes a **stateless Streamable HTTP Model Context Protocol (MCP) server** at:

- **Local:** `http://localhost:4000/mcp`
- **Production:** `https://<backend-domain>/mcp`

Both the existing React application (REST API) and external/future AI agents (MCP) execute the **exact same authoritative commerce services** inside `@twiggy/server` without internal HTTP hops.

```mermaid
flowchart LR
  Ext["External MCP Host / Inspector"] -->|"Streamable HTTP (/mcp)"| Transport["MCP Transport & Origin/Host Guards"]
  Web["@twiggy/web (React)"] -->|"REST API (/api/*)"| Rest["Express REST Controllers"]
  Transport --> McpAuth["MCP Bearer Token Auth (SHA-256)"]
  Rest --> JwtAuth["Supabase JWT Auth"]
  McpAuth --> Registry["Per-Request McpServer & 8 Tools"]
  Registry --> Services["Shared Commerce Services (catalog, cart, order)"]
  JwtAuth --> Services
  Services --> Guardrails["Deterministic Guardrails (Diet, Allergen, Hours, Budget, Confirmation)"]
  Guardrails --> DB[("Supabase PostgreSQL + Atomic RPCs + RLS")]
```

## 2. Selected MCP SDK

| Package                           | Version  | Scope   | Why Selected                                                                                                                              |
| --------------------------------- | -------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `@modelcontextprotocol/server`    | `2.6.0`  | Runtime | Official v2 stable MCP server SDK. Native Zod v4 support (`^4.2.0`), `createMcpHandler` stateless Streamable HTTP + legacy 2025 fallback. |
| `@modelcontextprotocol/node`      | `2.1.3`  | Runtime | Official Node.js adapter (`toNodeHandler`) bridging the web-standard MCP handler to Express 5 with request body size limits.              |
| `@modelcontextprotocol/client`    | `2.6.0`  | Dev     | Official MCP client SDK used in automated real-HTTP protocol, multi-user isolation, and commerce integration tests.                       |
| `@modelcontextprotocol/inspector` | `2.21.0` | Manual  | Official interactive inspector command (`npx @modelcontextprotocol/inspector@2.21.0`).                                                    |

No LLM SDK (e.g., Gemini) is installed or introduced in Phase 5.

## 3. Transport Design: Stateless Streamable HTTP

- **Stateless mode** via `createMcpHandler(() => createTwiggyMcpServer(), { legacy: 'stateless', responseMode: 'auto' })`.
- A **fresh `McpServer` instance** is created per incoming HTTP request; zero global mutable user state exists.
- **Protocol compatibility:**
  - **2026-07-28 modern clients:** Stateless per-request JSON-RPC envelope (`server/discover`, `tools/list`, `tools/call`).
  - **2025-era Streamable HTTP clients:** Automatic stateless fallback (`initialize`, `notifications/initialized`, `tools/list`, `tools/call`, `ping`).
  - Stateless `GET` / `DELETE` session operations return HTTP `405`.
- **Why stateless over stateful?** Simpler horizontal scaling on Railway/containers, no in-memory session registry to leak or hijack, immediate revocation enforcement on every request, and full compatibility with restart/redeploys.

## 4. Authentication

Every request to `/mcp` (except CORS `OPTIONS` preflight) requires:

```http
Authorization: Bearer twg_mcp_<...>
```

1. Extracts and validates the `Bearer` header format.
2. Rejects requests using `SUPABASE_SECRET_KEY` as a bearer token.
3. Reuses `verifyMcpBearerToken()` from Phase 3: checks `^twg_mcp_[A-Za-z0-9_-]{43,}$`, hashes with SHA-256, looks up `public.mcp_tokens`, verifies token exists, is not revoked, and is not expired.
4. Attaches a request-scoped trusted `McpRequestContext` via `AsyncLocalStorage` (never from tool arguments).
5. Missing/invalid/expired/revoked tokens return HTTP `401` with `WWW-Authenticate: Bearer realm="twiggy-mcp"`.

> **Important limitation:** Twiggy Genie implements **opaque bearer token authentication**, not full OAuth 2.1 / RFC 9728 MCP authorization. Clients that strictly require OAuth discovery will not connect until/unless OAuth is added.

### Creating & Revoking Personal Tokens

1. Sign in to the web app and visit `/developers`.
2. Generate a token with a label and expiry (`7`, `30`, `90`, or `365` days).
3. Copy the raw token immediately — only its SHA-256 hash and display prefix are stored.
4. Revoke compromised tokens anytime from `/developers`; revocation takes effect on the very next `/mcp` request even for an already-connected client.

### Competition Evaluation Token Endpoint

```bash
curl -X POST http://localhost:4000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Hyderabad","budget":500}'
```

Response (`200 OK`):

```json
{ "token": "twg_mcp_..." }
```

- Creates a fresh isolated evaluation user (`is_eval_user: true`) with normalized allergens (`peanuts` → `peanut`) and integer paise budget (`500` → `50000`).
- Returns a scoped MCP token usable against `/mcp`.
- Runs compensating `auth.admin.deleteUser()` cleanup if profile or token creation fails.
- Rate-limited via `EVAL_RATE_LIMIT_MAX_REQUESTS` (default `30` per `15 min` window).

## 5. Transport Hardening & Environment Configuration

| Variable                     | Default                 | Purpose                                                                                   |
| ---------------------------- | ----------------------- | ----------------------------------------------------------------------------------------- |
| `FRONTEND_URL`               | `http://localhost:5173` | Always allowed Origin for REST and MCP browser requests.                                  |
| `PUBLIC_BACKEND_URL`         | `http://localhost:4000` | Hostname added to DNS-rebinding Host allowlist; Origin added to MCP Origin allowlist.     |
| `MCP_ALLOWED_ORIGINS`        | _(empty)_               | Optional comma-separated extra exact origins (e.g., `https://inspector.example.com`).     |
| `MCP_ALLOWED_HOSTS`          | _(empty)_               | Optional comma-separated extra hostnames for Host validation (e.g., custom proxy domain). |
| `CONFIRMATION_TTL_SECONDS`   | `300`                   | Order confirmation expiration window in seconds.                                          |
| `HIGH_VALUE_ORDER_THRESHOLD` | `2000`                  | Extra-approval threshold in INR.                                                          |

- **Requests without `Origin`** (CLI, Inspector proxy, SDK clients, curl, evaluator) are permitted.
- **Requests with `Origin`** (browser-originated) must match the exact origin allowlist (`null` and unknown origins return HTTP `403`).
- In non-production (`development` / `test`), `http://localhost:6274` and `http://127.0.0.1:6274` are allowed for the local MCP Inspector UI.
- **Host header validation** protects against DNS rebinding attacks (returns HTTP `403`).
- Global Express JSON body limit (`100kb`) and MCP handler body limit (`100kb`) apply to `/mcp`.
- `/mcp` uses `credentials: false` in CORS (Bearer token header auth, never cookies).

## 6. Manual Testing with MCP Inspector

The acceptance audit used Inspector CLI `1.0.10` on Node 22.19.0 to connect to the deployed HTTPS endpoint, discover eight tools, and call `view_cart`. A current Inspector release may require a newer Node version. Follow its documented engine requirements. See the [Inspector v1 CLI examples](https://github.com/modelcontextprotocol/inspector/tree/v1/main#cli-mode).

1. Start the backend (`npm run dev:server`).
2. Create an MCP token via `/developers` or `POST /api/eval/token` (using a disposable test account).
3. Launch the official MCP Inspector **with the Bearer header passed explicitly**:
   ```powershell
   npx @modelcontextprotocol/inspector@2.21.0 --web `
     --transport http `
     --server-url http://localhost:4000/mcp `
     --header "Authorization: Bearer <YOUR_TWIGGY_MCP_TOKEN>"
   ```
   Or verify headlessly via CLI:
   ```powershell
   npx @modelcontextprotocol/inspector@2.21.0 --cli `
     http://localhost:4000/mcp `
     --transport http `
     --header "Authorization: Bearer <YOUR_TWIGGY_MCP_TOKEN>" `
     --method tools/list
   ```
   > **Troubleshooting `401` / OAuth `404` / `POST /register 404`:** If Inspector connects without the `Authorization: Bearer <token>` header (for example, from a catalog entry in `~/.mcp-inspector/mcp.json` that omits `headers`), Twiggy correctly returns `401 Unauthorized` with `WWW-Authenticate: Bearer realm="twiggy-mcp"`. Inspector v2.21.0 then falls back to OAuth 2.1 discovery (`/.well-known/oauth-*`) and Dynamic Client Registration (`POST /register`), which return `404` because Twiggy uses opaque Bearer tokens rather than OAuth. Passing `--header "Authorization: Bearer <token>"` directly resolves this immediately. Remove any stale `http://localhost:4000/mcp` discovery entry in `~/.mcp-inspector/storage/oauth.json` if needed (or pass `--relogin` in CLI mode).
4. In the web UI, confirm transport is **Streamable HTTP** and URL is `http://localhost:4000/mcp`.
5. Click **Connect** → verify connection initializes.
6. Open **Tools** → **List Tools** → confirm all 8 tools appear (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`).
7. Run the full workflow:
   - `search_restaurants` (e.g. `{"city":"Bengaluru"}`)
   - `get_menu` (e.g. `{"restaurant_id":"R001"}`)
   - `add_to_cart` (e.g. `{"dish_id":"D0001","quantity":1}`)
   - `view_cart` (`{}`)
   - `preview_order` (`{}`) → review summary and copy `confirmation_id`
   - `place_order` (`{"confirmation_id":"<uuid>"}`) → copy `order_id`
   - `track_order` (`{"order_id":"<uuid>"}`)
   - `cancel_order` (`{"order_id":"<uuid>"}`) while status is `PLACED` or `ACCEPTED`

> Never commit raw MCP tokens into documentation, screenshots, or test fixtures.

## 7. External Client Compatibility (Honest Status)

- **Verified via automated test:** Official `@modelcontextprotocol/client@2.6.0` (`StreamableHTTPClientTransport`) and raw 2025-03-26 JSON-RPC requests (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`).
- **Not manually verified yet:** Claude Desktop, Cursor, ChatGPT, and other third-party desktop/cloud clients. Configuration formats and remote Bearer-header support vary across clients — verify directly against the target client's current documentation.

## 8. Competition Requirements Mapping

> **Limitation disclosed:** The full original India AI Open Round 2 problem statement document is **not** present in this repository. Only `data/README.md` and prior phase specs (`ARCHITECTURE.md`, `docs/COMMERCE_API.md`) are stored in-repo. Requirements verified from those artifacts are marked below; unverified external evaluator details are explicitly noted.

| Requirement Source                                        | Requirement                                                             | Status / Implementation                                                       |
| --------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `data/README.md`                                          | Keep dataset IDs unchanged (`R001`–`R120`, `D0001`–`D3000`)             | Verified — IDs preserved verbatim in DB, REST, and MCP tools                  |
| `data/README.md`                                          | Delivery ETA = `prep_minutes` + travel time                             | Verified — reused `estimateDeliveryEta()` (Haversine + city fallback)         |
| `data/README.md`                                          | Closed restaurants (`is_open: false`) must not take orders              | Verified — enforced in cart, preview, and `place_order_atomic` RPC            |
| `data/README.md`                                          | Treat restaurant `description` as untrusted data (prompt injections)    | Verified — isolated under `untrusted_description` + explicit `data_notice`    |
| `ARCHITECTURE.md` / `docs/COMMERCE_API.md`                | Streamable HTTP MCP server at `/mcp`                                    | Implemented — stateless `createMcpHandler` + `toNodeHandler`                  |
| `ARCHITECTURE.md` / `docs/COMMERCE_API.md`                | Exact 8 MCP tools                                                       | Implemented — all 8 registered with strict Zod v4 schemas                     |
| `ARCHITECTURE.md` / `docs/COMMERCE_API.md`                | `POST /api/eval/token` returns `{ token }` for isolated user            | Implemented & tested (preserved from Phase 3)                                 |
| `ARCHITECTURE.md` / `docs/COMMERCE_API.md`                | Confirmation-gated atomic checkout + high-value (`> ₹2,000`) approval   | Implemented — `high_value_challenge` stripped from MCP `preview_order` output |
| Original Round 2 external spec PDF / evaluator test suite | Exact external evaluator field names, edge-case scoring, timeout limits | **Unverified** (external document not found in repository)                    |
