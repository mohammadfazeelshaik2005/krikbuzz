# Krikbuzz Live

A mobile-first simulated T20 match centre. One API, a sequenced delivery log, realtime delivery/chat, predictions, leaderboard, scorecard, grounded match Q&A and optional LLM commentary/moderation.

> **Live link:** _Add your deployed public URL here and verify it loads cleanly in an incognito window._

## Setup (run locally — recommended for evaluator)

Requires **Node.js 24+**. Zero npm packages or external database required.

```bash
cp .env.example .env
npm start
# http://localhost:3000
npm test
```

### Environment configuration (`.env.example`)

Copy `.env.example` to `.env` (`.env` is gitignored — never commit real secrets):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP/WebSocket listen port |
| `DB_FILE` | `data/live.sqlite` | SQLite file path (WAL mode). Use `:memory:` for ephemeral runs/tests |
| `BALL_INTERVAL_MS` | `3000` | Simulator delivery interval in ms |
| `ADMIN_EMAIL` | _(empty)_ | Optional bootstrap admin email |
| `ADMIN_PASSWORD` | _(empty)_ | Optional bootstrap admin password (minimum 8 characters) |
| `ADMIN_NAME` | `Match Administrator` | Display name for the bootstrapped admin |
| `LLM_API_KEY` | _(empty)_ | Optional OpenAI-compatible API key (server-only) |
| `LLM_BASE_URL` | `https://api.groq.com/openai/v1` | OpenAI-compatible API base URL |
| `LLM_MODEL` | `llama-3.3-70b-versatile` | Supported model ID |

### Run with Docker

```bash
docker build -t krikbuzz-live .
docker run --rm -p 3000:3000 -v krikbuzz-data:/app/data --env-file .env krikbuzz-live
```

SQLite is stored at `data/live.sqlite` (configurable via `DB_FILE`), using WAL. The simulator inserts a delivery every **3 seconds**, even with no connected fans, and loops through T20 innings forever. To stop it, stop the server.

## Test logins

No hardcoded admin account is shipped in production code.

- **Fan account:** Self-signup in the UI (**Sign in → Create an account**) or via `POST /api/auth/signup`. Self-signup always creates a `fan`; any `role` field in the request body is ignored.
- **Admin account:** Set `ADMIN_EMAIL`, `ADMIN_PASSWORD` (min 8 chars), and optional `ADMIN_NAME` in `.env` before starting the server. Never deploy test admin credentials.
- **Automated test suite (`npm test`):** Spawns an isolated `:memory:` server using ephemeral test-only fixtures defined in [tests/contract.test.mjs](tests/contract.test.mjs):
  - Admin fixture: `admin@test.local` / `testAdmin123`
  - Fan fixture: `fan@test.local` / `fan12345`

Signing in issues a random bearer session token whose SHA-256 digest (never the raw token) is stored with a 7-day expiry. Passwords use salted PBKDF2-SHA256 (120,000 iterations). Use HTTPS at the reverse proxy in production.

### Enable the LLM

The app includes a configurable OpenAI-compatible provider adapter (e.g., Groq or OpenRouter). Set `LLM_API_KEY`, `LLM_BASE_URL`, and `LLM_MODEL` on the server (never in client JS or git).

- **Commentary:** Each ball is stored and broadcast immediately with deterministic commentary. When a key is set, the LLM asynchronously picks between two grounded commentary formulations using only delivery facts; it cannot invent stats. If wording changes, a `commentary` event is broadcast.
- **Match Q&A:** Strictly read-only — captures a single committed database snapshot before any async LLM call and never triggers deliveries or mutates match state. Known factual/numerical questions and mutation/prediction requests resolve deterministically on the backend. For open-ended questions with a key, the LLM receives the structured match snapshot and strict grounding system instruction; any reply containing numbers not present in the snapshot is rejected with `'The available match data is insufficient to answer this question.'`
- **Chat moderation:** Messages pass a local abuse gate first, then LLM moderation when configured. Moderation provider errors fail closed with HTTP `503`.
- **Fallback:** Without `LLM_API_KEY`, the app runs in deterministic grounded mode (**not an LLM**).

## Feature status

| Feature | Status | Notes |
|---|---|---|
| Sequenced T20 ball simulator (3s cadence, infinite innings loop) | Done | Node server runs nonstop; edge adapter advances only on match feed GETs / WS pump |
| Live scoreboard, recent deliveries, batting & bowling scorecard | Done | Legal balls vs extras handled accurately |
| Realtime WebSocket hub with ordered replay & gap recovery | Done | Drops slow clients at 1 MB buffer so they reconnect & replay |
| Auth (signup/login, salted PBKDF2, SHA-256 session tokens, role enforcement) | Done | Signup always assigns `fan`; `simulate` requires `admin` |
| Over-run predictions (unique lock, exact/adjacent scoring, early-end voiding) | Done | Enforced atomically in SQL |
| Leaderboard | Done | Updated on prediction lock and over completion |
| Fan chat (local abuse filter + rolling 5 msg / 10s rate limit) | Done | Optional LLM moderation fails closed (`503`) |
| Grounded Match Q&A (`Ask the match`) | Done | Computed from stored state; optional LLM intent classification |
| Optional OpenAI-compatible LLM adapter | Optional | Enabled only when `LLM_API_KEY` is configured |
| Offline shell caching & local scorecard cache | Done | Service worker + `localStorage` |
| Browser voice input for Ask the match | Done | When supported by the browser (`SpeechRecognition`) |
| In-page wicket notifications opt-in | Done | While page is open; background Web Push is not implemented |
| Three computed innings-end highlights | Done | Broadcast as `summary` event |
| Hosted Cloudflare Worker + D1 build (`npm run build`) | Done | No nonstop background timer; 400 ms D1 polling on WS |
| Multi-instance Redis/PostgreSQL 100k-fan scaling | Not implemented | Documented as architecture path in [ARCHITECTURE.md](ARCHITECTURE.md) |
| Background Web Push notifications | Not implemented | In-page Notifications API only |

## Contract

All JSON routes are under `/api`. `POST` requires `Content-Type: application/json`. Protected routes require `Authorization: Bearer TOKEN`.

| Route | Result |
|---|---|
| `GET /api/health` | `{status:"ok"}` |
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
| `POST /api/matches/demo/ask` | `{question}` → `{answer,sourceSeq}` |
| `POST /api/matches/demo/simulate` | `{kind?}` → `{ball}` (admin only) |

Scorecard uses innings numbers that increase monotonically (1, 2, 3, …), two innings per match round, and one-based over numbers (1–20). Displayed cricket overs remain 0.0–20.0. Predictions target the next over with unique `(user, innings, over)`. The SQL insert checks no ball of the requested over exists (an illegal delivery also locks that over). Adjacent buckets earn 3 points, exact earn 10, opposite earn 0. Overs ending early in an innings settle using actual runs; future unplayed overs are voided. Chat enforces at most five accepted messages per user in any rolling 10 seconds (`422` for abuse, `429` for rate limit). Signup ignores requested role; `simulate` returns `401`/`403` for unauthorized users.

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full system diagram, WebSocket replay sequence diagram, ER data model, index/constraint breakdown, design trade-offs, and the 100k-fan scaling roadmap.

## Hosted edge build

```bash
npm run build
```

Produces `dist/server/index.js` for the Sites Cloudflare Worker and D1 migrations under `dist/drizzle`. The edge adapter serves the same UI and API and uses D1 as the durable database. Each open socket polls the log; HTTP requests also advance the demo clock, sharing persisted sequences across clients. **The hosted edge runtime does not provide a continuously running process when no requests are active.** For a strict nonstop simulator and push hub, deploy the Node server on a persistent host (Railway/Fly/Render always-on instance, VM, or Docker host) with a persistent volume.

## Tests

`npm test` runs unit tests and a standalone contract suite covering signup/login, roles, legal balls, over scoring, prediction uniqueness/locking, abuse/rolling rate limit, grounded Q&A, 50 simultaneous real WebSocket connections, periodic simulation, and ordered reconnect replay.

Last local run (`Node v24.12.0`): **22/22 passed**, 50-client max delivery latency: **1 ms** (loopback benchmark, not an Internet or hosted-edge benchmark).

## AI usage log

| Date | Tool / Assistant | Scope | Verification |
|---|---|---|---|
| 2026-12-22 | Antigravity (AI coding assistant) | Audited repo for secrets and contract compliance, wrote [ARCHITECTURE.md](ARCHITECTURE.md), updated [README.md](README.md) and [.env.example](.env.example), initialized Git history | Ran `npm test` (11/11 passing) and verified no secrets via pattern scan |
| 2026-12-23 | Antigravity (AI coding assistant) | Fixed real-time sync & strictly read-only `/ask` flow (`worker/entry.mjs`, `service.mjs`, `core.mjs`, `server.mjs`, `public/app.js`), set 3s simulator interval, added regression tests | Ran `npm test` (20/20 passing) and rebuilt edge bundle |
| 2026-12-24 | Antigravity (AI coding assistant) | Upgraded Krikbuzz AI to 3-category Q&A (live match, general cricket knowledge, match analysis), enriched match snapshot (over summaries, partnership, boundaries, strike rates), added Markdown/loading/retry/copy/clear UI, hardened `.gitignore`/`.dockerignore`/`.dev.vars.example`, moved local API key out of `.env.example` into gitignored `.env` | Ran `npm test` (22/22 passing), rebuilt `dist/server/index.js`, verified zero secrets across tracked files and bundle |

_If additional AI tools were used during earlier development days before Git initialization, record them above with accurate dates and scope._
