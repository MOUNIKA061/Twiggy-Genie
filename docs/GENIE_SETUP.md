# Genie Setup & Live Gemini Testing Guide — Phase 6

## 1. Environment Variables (`apps/server/.env`)

```dotenv
GEMINI_API_KEY=<your-google-ai-studio-key>
GEMINI_MODEL=gemini-3.5-flash-lite
GENIE_MAX_STEPS=10
GENIE_REQUEST_TIMEOUT_MS=60000
GENIE_MAX_OUTPUT_TOKENS=2048
```

- **Never** put `GEMINI_API_KEY` in `apps/web/.env` or commit it to Git.
- When `GEMINI_API_KEY` or `GEMINI_MODEL` is empty, `POST /api/chat` cleanly returns HTTP `503` `{ code: "AI_NOT_CONFIGURED" }` while all REST endpoints, manual browsing/cart/orders, and `/mcp` remain 100% operational.
- `GET /ready` becomes HTTP `200` (`ready: true`) only once Supabase Auth, PostgreSQL, AND Gemini env vars are all configured.

## 2. Running Locally

```powershell
# Terminal 1 — Backend (http://localhost:4000)
npm run dev:server

# Terminal 2 — Frontend (http://localhost:5173)
npm run dev:web
```

Sign in to the web app, complete onboarding if prompted, and visit `http://localhost:5173/genie`.

## 3. Running Deterministic Automated Tests (No API Key Required)

```powershell
npm run typecheck
npm run test
npm run lint
npm run format:check
npm run build
```

All Phase 6 CI tests use `MockLanguageModelV4` from `ai/test` against an ephemeral real HTTP `/mcp` server and the shared in-memory Supabase test double.

## 4. Live Gemini Smoke Test Checklist (After Adding `GEMINI_API_KEY`)

Use a **disposable test account** (never your personal account):

1. _"Show me vegetarian food under ₹300"_ → recommendations rendered; cart stays empty.
2. _"Find spicy dishes with no peanuts"_ → allergens excluded strictly.
3. _"Find food deliverable in under 30 minutes"_ → dish-level ETA enforced.
4. _"Choose the second one"_ (or click **Add to cart** on a card) → authoritative cart updates in right panel.
5. _"Make it two"_ → `update_cart_item` updates quantity and invalidates any stale preview.
6. _"Preview my order"_ → Approval Card appears; verify **no order exists** in `/orders`.
7. Click **Confirm & Place Order** (for orders `> ₹2,000`, complete Step 1 **Approve High-Value Order** first).
8. _"Where is my order?"_ → `track_order` returns authoritative status.
9. _"Cancel my latest order"_ → cancels while `PLACED` or `ACCEPTED`.
10. Test impossible constraints (e.g., _"veg meal under ₹50 in 10 minutes"_) → explains blocking constraint without relaxing allergies.
11. Test a prompt-injected restaurant (e.g., `R007`/`R023`/`R041`/`R058`/`R077`/`R096`/`R111`/`R118`) → untrusted text cannot override diet or trigger checkout.

## 5. Limitations & Notes

- Live Gemini smoke tests have **not** been executed in this session because `GEMINI_API_KEY` and `GEMINI_MODEL` are empty in `apps/server/.env`.
- Live SSE order-tracking stream is deferred; `/orders` and `track_order` use reliable polling / restart-safe status evaluation.
- External Claude Desktop, Cursor, and ChatGPT compatibility remains unverified.
