# Genie Setup & Multi-Provider Testing Guide — Phase 6.1

## 1. Environment Variables (`apps/server/.env`)

```dotenv
# Primary AI provider (Gemini)
AI_PRIMARY_PROVIDER=gemini
GEMINI_API_KEY=<your-google-ai-studio-key>
GEMINI_MODEL=gemini-3.5-flash-lite

# Optional fallback AI provider (Groq)
AI_FALLBACK_PROVIDER=groq
GROQ_API_KEY=<optional-groq-api-key>
GROQ_MODEL=<supported-groq-tool-calling-model>
AI_PROVIDER_COOLDOWN_MS=60000

# Agent limits
GENIE_MAX_STEPS=10
GENIE_REQUEST_TIMEOUT_MS=60000
GENIE_MAX_OUTPUT_TOKENS=2048

# Simulated order lifecycle (demo = 0/30/90/180/300s baseline, normal = proportional to ETA)
ORDER_SIM_MODE=demo
ORDER_SIM_TIME_MULTIPLIER=1
```

- **Never** put `GEMINI_API_KEY` or `GROQ_API_KEY` in `apps/web/.env` or commit them to Git.
- If neither provider is configured, `POST /api/chat` returns HTTP `503` `{ code: "AI_NOT_CONFIGURED" }` while REST APIs, manual browsing/cart/orders, and `/mcp` remain 100% operational.
- If only Gemini is configured (and Groq vars are empty), Genie runs normally on Gemini with zero errors.
- `GET /ready` becomes HTTP `200` (`ready: true`) once Supabase Auth, PostgreSQL, and Gemini are configured.

## 2. Running Locally

```powershell
# Terminal 1 — Backend (http://localhost:4000)
npm run dev:server

# Terminal 2 — Frontend (http://localhost:5173)
npm run dev:web
```

Sign in, complete onboarding if prompted, and visit `http://localhost:5173/genie`.

## 3. Running Deterministic Automated Tests (No API Key Required)

```powershell
npm run format:check
npm run lint
npm run typecheck
npm run test
npm run db:seed:validate
npm run build
```

All Phase 6 & 6.1 CI tests use `MockLanguageModelV4` from `ai/test` against an ephemeral real HTTP `/mcp` server and the shared in-memory Supabase test double — including rate-limit failover, quota failover, circuit breaker cooldown, mutation-safe no-replay guard, fast-path order tracking, and SSE order ownership.

## 4. Live Verification Checklist (Disposable Evaluation Account Only)

1. _"Show me vegetarian food under ₹300"_ → multi-restaurant recommendations with `Highest-rated`/`Fastest`/`Lowest price` badges; cart stays empty.
2. Select/add an eligible dish → authoritative cart updates in right panel.
3. Preview and explicitly approve a test order on an open restaurant.
4. _"Where is my order?"_ → deterministic fast path (`0` LLM tokens) returns exact order ID, status, and remaining ETA.
5. Open a **brand-new** conversation and ask _"Where is my order?"_ again → still finds the exact order even though the cart is empty.
6. Visit `/orders/:id` → 5-step simulated lifecycle timeline shows `"Live"` SSE indicator and remaining ETA.
7. Cancel an eligible order (`PLACED`/`ACCEPTED`) and verify final DB status is `CANCELLED` and SSE closes cleanly.

## 5. Limitations & Notes

- Groq fallback has been verified via deterministic automated tests (`MockLanguageModelV4`); **live Groq execution** requires setting `GROQ_API_KEY` and `GROQ_MODEL` in `apps/server/.env`.
- Original external India AI Open Round 2 specification PDF remains unavailable in the repository.
- External Claude Desktop, Cursor, and ChatGPT compatibility remains unverified.
