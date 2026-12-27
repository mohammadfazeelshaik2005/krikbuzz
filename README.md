# Krikbuzz Live

A mobile-first simulated T20 match centre. One API, a sequenced delivery log, realtime delivery/chat, predictions, leaderboard, scorecard, grounded streaming match Q&A, batched AI commentary, and strict fail-closed AI chat moderation.

> **Live Railway URL:** https://krikbuzz-live-simulator.up.railway.app
> **Note on admin UI:** There is **no separate admin dashboard UI**. Admin access is API-only via `POST /api/matches/demo/simulate` (`role: "admin"` Bearer authentication).

## Setup (run locally)

Requires **Node.js 24+**. Runs out of the box with local SQLite and in-memory caching, and automatically upgrades to **Supabase PostgreSQL (Drizzle ORM)** and **Upstash Redis REST** when configured in `.env`.

```bash
npm install
cp .env.example .env
npm run db:migrate   # Optional: run when DATABASE_URL points to Supabase PostgreSQL
npm start
# App:       http://localhost:3000
# Health:    http://localhost:3000/api/health
# AI status: http://localhost:3000/api/ai/status
npm test
```

## Primary production deployment: Railway (Dockerfile)

Railway is the **primary recommended production host** because it runs a persistent Node.js container (`server.mjs`) supporting:
- Continuous **3-second** delivery generation even with zero connected clients
- Direct in-process WebSocket broadcasting (`< 1s`) with ordered replay and 1 MB backpressure drop
- Direct `process.env` variable injection (no `.env` file needed inside the container)
- Built-in `/api/health` healthcheck via [railway.json](railway.json) and [Dockerfile](Dockerfile)

1. Push this repository to GitHub (`main` branch).
2. Create a Railway service connected to the repository (auto-detects `railway.json` + `Dockerfile`).
3. Set environment variables in **Railway → Service → Variables** (never commit secrets):
   - `DATABASE_URL` — Supabase **Session Pooler** URI (port `5432`, IPv4-compatible; idempotent migrations run automatically on startup)
   - `UPSTASH_REDIS_REST_URL` & `UPSTASH_REDIS_REST_TOKEN` — Upstash Redis REST credentials
   - `LLM_API_KEY`, `LLM_BASE_URL` (`https://generativelanguage.googleapis.com/v1beta/openai`), `LLM_MODEL` (`gemini-3.5-flash-lite`)
   - `FALLBACK_LLM_API_KEY`, `FALLBACK_LLM_BASE_URL` (`https://api.groq.com/openai/v1`), `FALLBACK_LLM_MODEL` (`openai/gpt-oss-20b`)
   - `ADMIN_EMAIL`, `ADMIN_PASSWORD` (min 8 chars), `ADMIN_NAME`
   - Optional: `AI_CHAT_REQUESTS_PER_MINUTE=30`, `AI_CHAT_DAILY_LIMIT=500`, `AI_COMMENTARY_BATCH_SIZE=6`
4. Verify after deploy:
   ```bash
   curl -sS https://krikbuzz-live-simulator.up.railway.app/api/health
   curl -sS https://krikbuzz-live-simulator.up.railway.app/api/ai/status
   ```
   Confirm `"database": "postgres"`, `"redis": { "mode": "upstash" }`, `"localModeration": { "enabled": true, "loaded": true }`, and `"configuredEnv"` booleans are `true` for your configured providers.

### Run with Docker locally

```bash
docker build -t krikbuzz-live .
docker run --rm -p 3000:3000 --env-file .env krikbuzz-live
```

## Environment variables (`.env.example` — placeholders only)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP/WebSocket listen port (auto-injected by Railway) |
| `DB_FILE` | `data/live.sqlite` | Local SQLite file path (used only when `DATABASE_URL` is unset) |
| `DATABASE_URL` | _(empty)_ | Supabase PostgreSQL Session/Transaction Pooler URI (Drizzle ORM + `postgres` pool, TLS required on non-local hosts) |
| `DIRECT_DATABASE_URL` | _(empty)_ | Optional direct migration URI (falls back automatically to `DATABASE_URL` if unset or unreachable) |
| `UPSTASH_REDIS_REST_URL` | _(empty)_ | Upstash Redis REST endpoint (falls back to in-memory TTL store when unset) |
| `UPSTASH_REDIS_REST_TOKEN` | _(empty)_ | Upstash Redis REST token (server-only) |
| `BALL_INTERVAL_MS` | `3000` | Simulator delivery interval in ms |
| `ADMIN_EMAIL` | _(empty)_ | Optional bootstrap admin email (for API-only `/simulate`) |
| `ADMIN_PASSWORD` | _(empty)_ | Optional bootstrap admin password (minimum 8 characters) |
| `ADMIN_NAME` | `Match Administrator` | Display name for the bootstrapped admin |
| `LLM_API_KEY` | _(empty)_ | Primary OpenAI-compatible API key (server-only, e.g., Gemini) |
| `LLM_BASE_URL` | `https://api.groq.com/openai/v1` | Primary API base URL (auto-inferred for `AIza`/`AQ.*` or `gsk_*` if omitted) |
| `LLM_MODEL` | `llama-3.3-70b-versatile` | Primary model ID (Gemini verified: `gemini-3.5-flash-lite`) |
| `FALLBACK_LLM_API_KEY` | _(empty)_ | Optional secondary provider API key (Groq; used on `429`/`5xx`/timeout/network only) |
| `FALLBACK_LLM_BASE_URL` | `https://api.groq.com/openai/v1` | Secondary provider base URL |
| `FALLBACK_LLM_MODEL` | `openai/gpt-oss-20b` | Secondary provider model ID |
| `AI_CHAT_REQUESTS_PER_MINUTE` | `30` | Per-user chatbot RPM limit (via Redis) |
| `AI_CHAT_DAILY_LIMIT` | `500` | Per-user daily chatbot limit (via Redis) |
| `AI_COMMENTARY_BATCH_SIZE` | `6` | Deliveries grouped per batched AI commentary request |
| `LOCAL_MODERATION_ENABLED` | `true` | Primary local `@huggingface/transformers` toxicity moderator (Node.js only) |
| `LOCAL_MODERATION_MODEL` | `Xenova/toxic-bert` | Quantized (`q8`) toxicity classification model baked into Docker image |
| `LOCAL_MODERATION_WORKER` | `true` | Run ONNX inference in a dedicated reusable worker thread |
| `TRANSFORMERS_CACHE` | `data/hf-cache` | Local model cache directory (`/app/data/hf-cache` in Docker) |
| `LLM_TIMEOUT_MS` | `8000` | Optional LLM request timeout in ms |

## Database migrations (Supabase PostgreSQL)

```bash
npm run db:migrate   # Idempotent drizzle/pg/0000_init.sql + DNS & transactional RW check
# or via Drizzle Kit:
npm run db:push
```

Never resets or deletes existing rows. Uses `prepare: false` for Supabase Pooler compatibility (`5432` Session Pooler and `6543` Transaction Pooler).

## Authentication & securely testing admin `/simulate`

No hardcoded admin credentials or admin dashboard UI are shipped.

- **Fan account:** Self-signup in the UI (**Sign in → Create an account**) or `POST /api/auth/signup` (always assigns `role: "fan"`, ignores requested role).
- **Session model:** Random 256-bit opaque bearer tokens; only the **SHA-256 digest** is stored in the `sessions` table (`7-day` expiry). No `JWT_SECRET` is used — sessions persist across restarts/redeploys in Supabase PostgreSQL. Passwords use salted PBKDF2-SHA256 (`120,000` iterations).
- **Automated test fixtures (`npm test` only):** Ephemeral `:memory:` server fixtures in [tests/contract.test.mjs](tests/contract.test.mjs) (`admin@test.local` / `testAdmin123`, `fan@test.local` / `fan12345`).
- **Securely testing `POST /api/matches/demo/simulate`** (never hardcode tokens or commit passwords):

```bash
export APP_URL="https://krikbuzz-live-simulator.up.railway.app"
read -r -p "Admin email: " ADMIN_EMAIL
read -r -s -p "Admin password: " ADMIN_PASSWORD; echo

ADMIN_TOKEN=$(curl -sS -X POST "$APP_URL/api/auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"$ADMIN_EMAIL\",\"password\":\"$ADMIN_PASSWORD\"}" \
  | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.token ?? '');")

curl -sS -X POST "$APP_URL/api/matches/demo/simulate" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"kind":"four"}'

unset ADMIN_PASSWORD ADMIN_TOKEN
```

A fan token or unauthenticated request receives HTTP `403` / `401`.

## Feature status (Mandatory vs Optional vs Bonus)

| Category | Feature | Implementation | Production Verification |
|---|---|---|---|
| **Mandatory** | Sequenced T20 simulator (3s cadence, infinite innings loop) | Done | Live on Railway (`GET /api/health` → `200`) |
| **Mandatory** | Live scoreboard, batting/bowling scorecard, extras & overs accuracy | Done | Live on Railway |
| **Mandatory** | Realtime WebSocket hub (`/ws?matchId=demo&since=N`) with ordered replay & dedup | Done | Local 50-client loopback verified (**2 ms**); measure prod `wss://` separately |
| **Mandatory** | Auth & RBAC (`signup`/`login`, PBKDF2, SHA-256 session tokens, admin `/simulate`) | Done | Live Supabase verified; set `ADMIN_EMAIL`/`ADMIN_PASSWORD` in Railway to bootstrap admin (`ADMIN_BOOTSTRAP` currently `false`) |
| **Mandatory** | Predictions (unique `(user, innings, over)`, SQL lock, exact 10 / adjacent 3 / void) | Done | Local & live Supabase verified |
| **Mandatory** | Leaderboard (cached in Redis, updated on lock & over completion) | Done | Local & live Supabase/Redis verified |
| **Mandatory** | Fan chat (local `Xenova/toxic-bert` worker moderator + cached verdicts + external escalation + 5/10s accepted & 8/10s moderation-attempt limits) | Done | Live on Railway (`loaded: true`, `workerActive: true`, `allowed: 4`, `0` external moderation calls, `392.9 MB` RSS) |
| **Mandatory** | Grounded Match Q&A (`Ask the match`, strictly read-only) | Done | Local + live Gemini/Groq verified |
| **Mandatory** | AI commentary per delivery (async batched `AI_COMMENTARY_BATCH_SIZE=6`, persistent `commentary_jobs`, never blocks scoreboard) | Done | Live on Railway (`1948` AI-completed, `17622` skipped due to provider quota) |
| **Optional** | Supabase PostgreSQL (Drizzle ORM + pooling) | Done | Live on Railway (`database: "postgres"`, **7/7 tables**) |
| **Optional** | Upstash Redis REST cache & distributed rate limiting | Done | Live on Railway (`mode: "upstash"`, `hitRate: 0.83`; note transient/quota `errors` counter in `/api/ai/status`) |
| **Optional** | Primary Gemini → secondary Groq automatic fallback & SSE streaming (`/ask/stream`) | Done | Live on Railway (`gemini-3.5-flash-lite` + `openai/gpt-oss-20b`, `19` fallback uses) |
| **Optional** | AI usage monitoring (`GET /api/ai/status`, zero secrets) | Done | Live on Railway |
| **Optional** | Persisted AI conversation history (`ai_conversations`, `/ask/history`) | Done | Live Supabase verified |
| **Bonus** | Offline shell caching (Service Worker) & `localStorage` scorecard cache | Done | Implemented |
| **Bonus** | Browser voice input (`SpeechRecognition`) & in-page wicket alert opt-in | Done | Implemented (not background Web Push) |
| **Bonus** | Three computed innings-end highlights (`summary` event) | Done | Implemented |
| **Alternative** | Cloudflare Worker + D1 edge build (`npm run build`) | Built | Limited — see section below |

## Contract

All JSON routes are under `/api`. `POST` requires `Content-Type: application/json`. Protected routes require `Authorization: Bearer TOKEN`.

| Route | Result |
|---|---|
| `GET /api/health` | `{status:"ok"}` |
| `GET /api/ai/status` | Secret-free AI usage, queue, cache, DB, Redis & `configuredEnv` booleans |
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

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md) for the system diagram, WebSocket replay sequence diagram, ER data model, index/constraint breakdown, scaling roadmap, and trade-offs.

## Cloudflare Worker edge deployment limitations

`npm run build` produces `dist/server/index.js` for the Sites Cloudflare Worker + D1 (`dist/drizzle`). **Limitations:**
- **No nonstop background simulator:** Workers do not run a persistent process when no requests are active; the match clock advances only on match-feed GETs and active WS `pump()` polls.
- **Polling fanout instead of direct push:** Open WebSockets poll D1 every `250 ms` rather than receiving direct in-process broadcasts.
- **No `wrangler.toml` included:** This repo is configured for Railway (`railway.json`) and Sites (`.openai/hosting.json`). Do not use the edge build alone for nonstop 3s simulation or 100k-fan claims.

## Known limitations

- **AI provider quotas:** Deterministic fallback commentary is shown immediately while batched AI commentary is pending or skipped under HTTP 429/circuit breaker. Fallback commentary is **never** counted as AI-generated commentary — check `commentary.ballsAiCompleted` vs `commentary.ballsSkippedQuota` at `GET /api/ai/status`.
- **Single-process WebSocket hub:** Fanout runs inside one Node.js process on Railway; scaling to 100k concurrent fans requires PostgreSQL outbox + Redis Pub/Sub + multiple stateless WS gateways (documented in [ARCHITECTURE.md](ARCHITECTURE.md)).
- **Browser notifications:** In-page Notifications API only (not background Web Push).
- **Production URL:** Live at https://krikbuzz-live-simulator.up.railway.app (remember to verify WebSocket `wss://` latency separately from local loopback benchmarks).
- **Admin bootstrap on Railway:** `GET /api/ai/status` currently shows `configuredEnv.ADMIN_BOOTSTRAP: false`; set `ADMIN_EMAIL` and `ADMIN_PASSWORD` (min 8 chars) in Railway Variables to test `POST /api/matches/demo/simulate`.
- **Upstash Redis errors:** Monitor `redis.errors` in `GET /api/ai/status` (the Upstash adapter degrades safely to cache misses/local checks when a Redis request fails).
- **Local moderation scope:** `Xenova/toxic-bert` is primarily English-trained; uncertain classifications escalate to Gemini/Groq and fail closed (`503`) if external providers are unavailable.

## Tests

```bash
npm test
```

Latest local run (`Node v24.12.0`): **35/35 passed** (includes real local `Xenova/toxic-bert` worker-thread moderation test with external providers quota-exhausted).

## AI usage log

| Date | Tool / Assistant | Scope | Verification |
|---|---|---|---|
| 2026-12-22 | Antigravity (AI coding assistant) | Audited repo for secrets and contract compliance, wrote [ARCHITECTURE.md](ARCHITECTURE.md), updated [README.md](README.md) and [.env.example](.env.example), initialized Git history | Ran `npm test` (11/11 passing) and verified no secrets via pattern scan |
| 2026-12-23 | Antigravity (AI coding assistant) | Fixed real-time sync & strictly read-only `/ask` flow (`worker/entry.mjs`, `service.mjs`, `core.mjs`, `server.mjs`, `public/app.js`), set 3s simulator interval, added regression tests | Ran `npm test` (20/20 passing) and rebuilt edge bundle |
| 2026-12-24 | Antigravity (AI coding assistant) | Upgraded Krikbuzz AI to 3-category Q&A, UX upgrades, secret hardening, normalized LLM URLs, Gemini error parsing, skipped seed LLM calls | Ran `npm test` (23/23 passing), verified live Gemini HTTP 200 response |
| 2026-12-25 | Antigravity (AI coding assistant) | Added SSE streaming, instant DB-backed Ask, bounded batched commentary, shared `ai.mjs` rate manager, fallback provider support, `/api/ai/status` | Ran `npm test` (27/27 passing) and rebuilt edge bundle |
| 2026-12-26 | Antigravity (AI coding assistant) | Added Supabase PostgreSQL (Drizzle ORM + `postgres`), Upstash Redis REST (`redis.mjs`), persisted `ai_conversations`, Railway `Dockerfile` + `railway.json` fix, startup diagnostics, expired-session UI fix, cached AI-moderation `BLOCK` + attempt-rate limit, hybrid local `Xenova/toxic-bert` worker moderation (`node:24-slim` + build-time prefetch), `commentary_jobs`, ISO chat timestamps, PG alias fix | Ran `npm test` (35/35 passing), verified live Supabase, Upstash Redis, Gemini, Groq fallback, and local worker moderation |
| 2026-12-27 | Antigravity (AI coding assistant) | Added live Railway URL (`https://krikbuzz-live-simulator.up.railway.app`) and live `/api/ai/status` verification notes to [README.md](README.md) | Checked live `/api/health` (`200`) and `/api/ai/status` (`200`, `database: "postgres"`, `redis.mode: "upstash"`, `localModeration.loaded: true`, `0` external moderation calls) |

_If additional AI tools were used during earlier development days before Git initialization, record them above with accurate dates and scope._
