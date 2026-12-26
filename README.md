# Krikbuzz Live

A mobile-first simulated T20 match centre. One API, a sequenced delivery log, realtime delivery/chat, predictions, leaderboard, scorecard, streaming AI match Q&A, batched AI commentary, and strict AI chat moderation.

> **Live link:** _Add your deployed public URL here and verify it loads cleanly in an incognito window._
> **Note on admin UI:** There is **no separate admin dashboard UI** in this project. Admin access is API-only (`POST /api/matches/demo/simulate`) enforced via role-based Bearer authentication (`role: "admin"`).

## Setup (run locally)

Requires **Node.js 24+**. Works out of the box with local SQLite and in-memory caching, and automatically upgrades to **Supabase PostgreSQL (Drizzle ORM)** and **Upstash Redis REST** when configured in `.env`.

```bash
npm install
cp .env.example .env
npm start
# App:       http://localhost:3000
# AI status: http://localhost:3000/api/ai/status
npm test
```

### Environment configuration (`.env.example`)

Copy `.env.example` to `.env` (`.env` is gitignored — never commit real secrets):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP/WebSocket listen port |
| `DB_FILE` | `data/live.sqlite` | SQLite file path (used when `DATABASE_URL` is unset). Use `:memory:` for ephemeral runs/tests |
| `DATABASE_URL` | _(empty)_ | Supabase PostgreSQL connection URI (activates Drizzle ORM + `postgres` pool) |
| `UPSTASH_REDIS_REST_URL` | _(empty)_ | Upstash Redis REST endpoint (falls back to in-memory TTL store when unset) |
| `UPSTASH_REDIS_REST_TOKEN` | _(empty)_ | Upstash Redis REST token (server-only) |
| `BALL_INTERVAL_MS` | `3000` | Simulator delivery interval in ms |
| `ADMIN_EMAIL` | _(empty)_ | Optional bootstrap admin email (for API-only `POST /api/matches/demo/simulate`) |
| `ADMIN_PASSWORD` | _(empty)_ | Optional bootstrap admin password (minimum 8 characters) |
| `ADMIN_NAME` | `Match Administrator` | Display name for the bootstrapped admin |
| `LLM_API_KEY` | _(empty)_ | Primary OpenAI-compatible API key (server-only, e.g., Gemini) |
| `LLM_BASE_URL` | `https://api.groq.com/openai/v1` | Primary API base URL (Gemini: `https://generativelanguage.googleapis.com/v1beta/openai`) |
| `LLM_MODEL` | `llama-3.3-70b-versatile` | Primary model ID (Gemini example: `gemini-3.5-flash-lite`) |
| `FALLBACK_LLM_API_KEY` | _(empty)_ | Optional secondary provider API key (e.g., Groq; used on `429`/`5xx`/timeout/network only) |
| `FALLBACK_LLM_BASE_URL` | `https://api.groq.com/openai/v1` | Secondary provider base URL |
| `FALLBACK_LLM_MODEL` | `llama-3.3-70b-versatile` | Secondary provider model ID |
| `AI_CHAT_REQUESTS_PER_MINUTE` | `30` | Per-user chatbot RPM limit (enforced via Redis) |
| `AI_CHAT_DAILY_LIMIT` | `500` | Per-user daily chatbot limit (enforced via Redis) |
| `AI_COMMENTARY_BATCH_SIZE` | `6` | Deliveries grouped per batched AI commentary request |
| `LLM_TIMEOUT_MS` | `8000` | Optional LLM request timeout in ms |

### Database migrations (Supabase PostgreSQL)

```bash
npm run db:migrate   # Run idempotent drizzle/pg/0000_init.sql against DATABASE_URL
# or via Drizzle Kit:
npm run db:push
```

### Run with Docker

```bash
docker build -t krikbuzz-live .
docker run --rm -p 3000:3000 -v krikbuzz-data:/app/data --env-file .env krikbuzz-live
```

The simulator inserts a delivery every **3 seconds**, even with no connected fans, and loops through T20 innings forever. To stop it, stop the server.

## Test logins & RBAC

No hardcoded admin account or admin dashboard page is shipped.

- **Fan account:** Self-signup in the UI (**Sign in → Create an account**) or via `POST /api/auth/signup`. Self-signup always creates a `fan`; any `role` field in the request body is ignored.
- **Admin account (API-only):** Set `ADMIN_EMAIL`, `ADMIN_PASSWORD` (min 8 chars), and optional `ADMIN_NAME` in `.env` before starting the server. Used solely for authorized calls to `POST /api/matches/demo/simulate`. Never deploy test admin credentials.
- **Automated test suite (`npm test`):** Spawns an isolated `:memory:` server using ephemeral test-only fixtures defined in [tests/contract.test.mjs](tests/contract.test.mjs):
  - Admin fixture: `admin@test.local` / `testAdmin123`
  - Fan fixture: `fan@test.local` / `fan12345`

Signing in issues a random bearer session token whose SHA-256 digest (never the raw token) is stored with a 7-day expiry. Passwords use salted PBKDF2-SHA256 (120,000 iterations). Use HTTPS at the reverse proxy in production.

### AI integration

The shared AI manager ([ai.mjs](ai.mjs)) powers batched commentary, streaming Q&A, and fail-closed chat moderation across both Node.js and Cloudflare Workers:

- **URL normalization & error parsing:** Handles trailing slashes, duplicate `/v1`/`/openai`/`/chat/completions`, Gemini array error JSON, secret redaction, and explicit HTTP `400`/`401`/`403`/`404`/`429`/`500+` messages.
- **Rate limiting & circuit breaker:** Tracks RPM, concurrency, bounded priority queues (`ask`/`moderation` prioritized over `commentary`), token usage, `Retry-After` backoff with jitter, daily quota circuit breaking, request deduplication, and general-knowledge caching (Redis/memory).
- **Primary → secondary fallback:** Switches to `FALLBACK_LLM_*` on `429`/`5xx`/timeout/network only — never on `400`/`401`/`403`/`404` credential/config errors.
- **Batched commentary:** Groups live deliveries (`AI_COMMENTARY_BATCH_SIZE=6`) into a single JSON request while displaying immediate factual fallback commentary. Fallback commentary is **not** counted as AI-generated; live metrics are available at `GET /api/ai/status` (zero secrets).
- **Match Q&A (`Ask the match`):** Strictly read-only — supports live match stats (instant DB fast path), general cricket knowledge, match analysis, and conversational follow-ups with persisted conversation history (`ai_conversations`). Never triggers deliveries or alters match state.
- **Chat moderation:** Local abuse gate first, then strict fail-closed AI moderation when configured (`422` for abuse, `429`/`503` on moderation failure/quota exhaustion).

## Feature status

| Feature | Status | Notes |
|---|---|---|
| Sequenced T20 ball simulator (3s cadence, infinite innings loop) | Done | Node server runs nonstop; edge adapter advances only on match feed GETs / WS pump |
| Live scoreboard, recent deliveries, batting & bowling scorecard | Done | Legal balls vs extras handled accurately |
| Realtime WebSocket hub with ordered replay & gap recovery | Done | Drops slow clients at 1 MB buffer so they reconnect & replay |
| Auth & RBAC (signup/login, salted PBKDF2, SHA-256 session tokens) | Done | Signup always assigns `fan`; `POST /api/matches/demo/simulate` requires `admin` (no admin dashboard UI) |
| Over-run predictions (unique lock, exact/adjacent scoring, early-end voiding) | Done | Enforced atomically in SQL |
| Leaderboard | Done | Cached in Redis when configured; refreshed on prediction lock & over completion |
| Fan chat (optimistic pending/retry, local abuse gate + 5 msg / 10s limit) | Done | Fail-closed AI moderation with optional fallback provider |
| Ask the Match AI (SSE streaming, instant DB stats, 3 categories, follow-ups, Markdown, history persistence) | Done | Strictly read-only; restores conversation across refreshes |
| Batched AI commentary & usage monitoring (`GET /api/ai/status`) | Done | Bounded queue, Gemini → Groq fallback, honest AI vs fallback tracking |
| Supabase PostgreSQL (Drizzle ORM + pooling) | Done | Auto-enabled via `DATABASE_URL`; local SQLite fallback when unset |
| Upstash Redis REST caching & distributed rate limiting | Done | Auto-enabled via `UPSTASH_REDIS_REST_*`; in-memory fallback when unset |
| Offline shell caching & local scorecard cache | Done | Service worker + `localStorage` |
| Browser voice input & in-page wicket alerts opt-in | Done | When supported by browser (not background Web Push) |
| Hosted Cloudflare Worker + D1 build (`npm run build`) | Done | No nonstop background timer; 250 ms D1 polling on WS |
| Background Web Push notifications | Not implemented | In-page Notifications API only |

## Contract

All JSON routes are under `/api`. `POST` requires `Content-Type: application/json`. Protected routes require `Authorization: Bearer TOKEN`.

| Route | Result |
|---|---|
| `GET /api/health` | `{status:"ok"}` |
| `GET /api/ai/status` | Secret-free AI usage, queue, cache, DB & Redis status |
| `POST /api/auth/signup` | `{email,password,name}` → `{token,user}` |
| `POST /api/auth/login` | `{email,password}` → `{token,user}` |
| `GET /api/matches` | `{matches:[match]}` |
| `GET /api/matches/demo` | match snapshot and next eligible over |
| `GET /api/matches/demo/balls?since=0` | `{balls:[...]}` ordered by `seq` |
| `WS /ws?matchId=demo&since=0` | ordered `{type:"ball",seq,...}`, then `ready`, then live |
| `POST /api/matches/demo/predictions` | `{innings,over,bucket}` → `{prediction}` (fan/admin) |
| `GET /api/matches/demo/predictions` | own predictions (Bearer) |
| `GET /api/matches/demo/leaderboard` | `{leaderboard:[...]}` |
| `GET /api/matches/demo/chat?since=0` | `{messages:[...]}` |
| `POST /api/matches/demo/chat` | `{text}` → `{message}` (Bearer) |
| `POST /api/matches/demo/ask` | `{question,history?,sessionId?}` → `{answer,sourceSeq,...}` |
| `POST /api/matches/demo/ask/stream` | SSE stream (`meta`, `delta`, `done`, `error`) |
| `GET /api/matches/demo/ask/history?sessionId=...` | persisted conversation messages |
| `DELETE /api/matches/demo/ask/history?sessionId=...` | clears persisted conversation for session |
| `POST /api/matches/demo/simulate` | `{kind?}` → `{ball}` (admin only) |

Scorecard uses innings numbers that increase monotonically (1, 2, 3, …), two innings per match round, and one-based over numbers (1–20). Displayed cricket overs remain 0.0–20.0. Predictions target the next over with unique `(user, innings, over)`. The SQL insert checks no ball of the requested over exists (an illegal delivery also locks that over). Adjacent buckets earn 3 points, exact earn 10, opposite earn 0. Overs ending early in an innings settle using actual runs; future unplayed overs are voided. Chat enforces at most five accepted messages per user in any rolling 10 seconds (`422` for abuse, `429` for rate limit). Signup ignores requested role; `simulate` returns `401`/`403` for unauthorized users.

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full system diagram, WebSocket replay sequence diagram, ER data model, index/constraint breakdown, design trade-offs, and the 100k-fan scaling roadmap.

## Hosted edge build

```bash
npm run build
```

Produces `dist/server/index.js` for the Sites Cloudflare Worker (bundling `core.mjs`, `redis.mjs`, `ai.mjs`, `service.mjs`, and `worker/entry.mjs`) and migrations under `dist/drizzle`. **The hosted edge runtime does not provide a continuously running process when no requests are active.** For a strict nonstop simulator and push hub, deploy the Node server on a persistent host (Railway/Fly/Render always-on instance, VM, or Docker host) with a persistent database.

## Tests

`npm test` runs unit, contract, streaming, batching, fallback, persistence, and regression tests covering signup/login, RBAC, legal balls, over scoring, prediction uniqueness/locking, abuse/rolling rate limits, 12 natural-language Ask prompts (including HTTP 429 quota exhaustion, unreachable Redis, and empty DB), 50 simultaneous WebSocket connections, periodic simulation, ordered reconnect replay, and the Cloudflare Worker bundle.

Last local run (`Node v24.12.0`): **29/29 passed**, 50-client max delivery latency: **1 ms** (loopback), 5 concurrent instant DB-backed asks: **0.50 ms total**.

## AI usage log

| Date | Tool / Assistant | Scope | Verification |
|---|---|---|---|
| 2026-12-22 | Antigravity (AI coding assistant) | Audited repo for secrets and contract compliance, wrote [ARCHITECTURE.md](ARCHITECTURE.md), updated [README.md](README.md) and [.env.example](.env.example), initialized Git history | Ran `npm test` (11/11 passing) and verified no secrets via pattern scan |
| 2026-12-23 | Antigravity (AI coding assistant) | Fixed real-time sync & strictly read-only `/ask` flow (`worker/entry.mjs`, `service.mjs`, `core.mjs`, `server.mjs`, `public/app.js`), set 3s simulator interval, added regression tests | Ran `npm test` (20/20 passing) and rebuilt edge bundle |
| 2026-12-24 | Antigravity (AI coding assistant) | Upgraded Krikbuzz AI to 3-category Q&A, UX upgrades, secret hardening, normalized LLM URLs, Gemini error parsing, skipped seed LLM calls | Ran `npm test` (23/23 passing), verified live Gemini HTTP 200 response |
| 2026-12-25 | Antigravity (AI coding assistant) | Added SSE streaming, instant DB-backed Ask, bounded batched commentary, shared `ai.mjs` rate manager, fallback provider support, `/api/ai/status` | Ran `npm test` (27/27 passing) and rebuilt edge bundle |
| 2026-12-26 | Antigravity (AI coding assistant) | Added Supabase PostgreSQL (Drizzle ORM + `postgres`), Upstash Redis REST (`redis.mjs`), persisted `ai_conversations`, fixed false `INSUFFICIENT_DATA` rejections, verified no admin dashboard UI exists and updated docs | Ran `npm test` (29/29 passing), zero secrets in tracked files or bundle |

_If additional AI tools were used during earlier development days before Git initialization, record them above with accurate dates and scope._
