# Krikbuzz Live — Architecture

This document describes the system architecture, data model, request/event flows, and key engineering trade-offs for **Krikbuzz Live**.

> **No separate admin dashboard UI:** The web client serves only the fan Match Centre (`Live commentary`, `Scorecard`, `Predictions`, `Fan chat`, `Ask the match`, `Predict the over`, `Leaderboard`). Admin privileges exist solely on the backend API via `role: "admin"` RBAC protecting `POST /api/matches/demo/simulate`.

## 1. System Diagram

```mermaid
flowchart TB
  Client["Mobile-first Web Client\n(public/index.html, app.js, sw.js)\nlocalStorage cache + Service Worker"]

  subgraph Runtime["Application Runtime"]
    HTTP["Node HTTP Server (server.mjs)\nREST router + static assets"]
    WS["WebSocket Hub (server.mjs)\nper-client replay buffer, 1 MB backpressure cap"]
    Edge["Cloudflare Worker Adapter\n(worker/entry.mjs — optional edge build)"]
    Svc["Core Service (service.mjs)\nauth/RBAC, predictions, chat, ask/SSE, batched commentary"]
    AI["Shared AI Manager (ai.mjs)\npriority queues, RPM/concurrency, circuit breaker, fallback"]
    Core["Domain Engine (core.mjs)\nnextBall, snapshot, intent matching, analysis"]
    Sim["Ball Simulator Timer\n(3s interval in Node server)"]
  end

  subgraph Data["Persistence & Cache Layer"]
    PG[("Supabase PostgreSQL\n(Drizzle ORM + postgres pool)\nwhen DATABASE_URL is set")]
    SQLite[("SQLite WAL / Cloudflare D1\nfallback when DATABASE_URL unset")]
    Redis[("Upstash Redis REST (redis.mjs)\nsnapshot, leaderboard, AI cache, rate limits\nin-memory TTL fallback")]
  end

  Primary["Primary LLM\n(Gemini OpenAI-compatible)"]
  Secondary["Fallback LLM (optional)\n(Groq OpenAI-compatible)"]

  Client -->|"HTTPS REST (/api/*) + SSE (/ask/stream)"| HTTP
  Client <-->|"WS (/ws?matchId=demo&since=N)"| WS
  Client -.->|"Edge deploy REST + WS"| Edge

  HTTP --> Svc
  WS --> Svc
  Edge -.-> Svc
  Sim -->|"tick()"| Svc
  Svc --> Core
  Svc --> AI
  Svc --> PG
  Svc --> SQLite
  Svc --> Redis
  Svc -->|"broadcast AFTER SQL insert"| WS
  AI -.->|"primary"| Primary
  AI -.->|"429/5xx/timeout/network only"| Secondary
```

### Runtime Modes

| Aspect | Node Server (`server.mjs`) | Cloudflare Worker (`worker/entry.mjs`) |
|---|---|---|
| Database | Supabase PostgreSQL via Drizzle ORM (`DATABASE_URL`) or SQLite WAL (`node:sqlite`) | Cloudflare D1 binding (`env.DB`) |
| Cache / Rate Limits | Upstash Redis REST (`UPSTASH_REDIS_REST_*`) or in-memory TTL store | Upstash Redis REST or isolate memory fallback |
| Realtime fanout | In-process WebSocket hub pushing immediately after SQL insert | WebSocket polling D1 every 250 ms (`pump()`) |
| Ball simulation | Nonstop `setInterval` (default `3000 ms`) even with zero clients | Clock-driven (`advanceClock()`) on WS pump and match feed GETs only (never on `/ask*`, `/ai/status`, `/chat`, `/predictions`, `/leaderboard`) |
| Best suited for | **Primary production host (Railway Dockerfile)** — always-on 3s cadence, low-latency push | Serverless preview hosting only (no nonstop timer, 250 ms D1 polling, no `wrangler.toml`) |

## 2. WebSocket Replay & Live Broadcast Flow

```mermaid
sequenceDiagram
  participant C as Client
  participant H as WS Hub (server.mjs)
  participant S as Service (service.mjs)
  participant DB as PostgreSQL / SQLite
  participant AI as AI Manager (ai.mjs)

  C->>H: Upgrade /ws?matchId=demo&since=N
  H->>H: Add client (replaying=true, pending=[])
  H->>S: balls(N)
  S->>DB: SELECT ... FROM balls WHERE seq > N ORDER BY seq
  DB-->>S: Ordered missed balls
  S-->>H: Replay list

  par Live ball arrives during replay
    S->>DB: INSERT INTO balls (...) ON CONFLICT DO NOTHING
    S->>H: broadcast(ball)
    H->>H: Queue into client.pending[]
  end

  H-->>C: Send replayed balls (updating client.last)
  H-->>C: Drain pending[] (drop seq <= client.last)
  H-->>C: {type: "ready", lastSeq}
  H->>H: replaying=false

  opt LLM_API_KEY configured (batched)
    S-->>AI: Enqueue delivery into commentary batch (size 6)
    AI-->>S: Validated JSON [{seq, commentary}]
    S->>DB: UPDATE balls SET commentary=? WHERE seq=?
    S->>H: broadcast({type: "commentary", seq, commentary, aiGenerated: true})
  end
```

### Client Resilience
- The browser persists `lastSeq`, match metadata, and up to 100 balls in `localStorage` (`kb-scorecard`), plus a stable `kb-ask-session` ID to restore AI conversation history across refreshes.
- On reconnect, it opens `/ws?matchId=demo&since=<lastSeq>` and buffers live events during any REST catch-up replay.
- Slow WebSocket sockets exceeding 1 MB `writableLength` are dropped so they reconnect and replay instead of blocking other fans.
- Fan Chat shows outgoing messages immediately (`Sending…`), deduplicates against WS broadcasts by server `id`, and offers inline **Retry** on failure.

## 3. Data Model

Defined in [db/schema.mjs](db/schema.mjs) / [drizzle/pg/0000_init.sql](drizzle/pg/0000_init.sql) (Supabase PostgreSQL) and mirrored in [drizzle/0000_init.sql](drizzle/0000_init.sql) (SQLite / Cloudflare D1).

```mermaid
erDiagram
  users ||--o{ sessions : "has"
  users ||--o{ predictions : "makes"
  users ||--o{ chat : "posts"
  users ||--o{ ai_conversations : "asks"

  users {
    TEXT id PK
    TEXT email UK "NOT NULL"
    TEXT name "NOT NULL"
    TEXT password "salted PBKDF2-SHA256"
    TEXT role "CHECK ('fan','admin')"
    BIGINT created_at "NOT NULL"
  }

  sessions {
    TEXT token_hash PK "SHA-256 hex of bearer token"
    TEXT user_id FK "REFERENCES users(id)"
    BIGINT expires "NOT NULL (7d TTL)"
  }

  balls {
    INTEGER seq PK "monotonic delivery ID"
    INTEGER innings "NOT NULL (1, 2, 3, ...)"
    INTEGER over_no "NOT NULL (1..20)"
    SMALLINT legal "NOT NULL (0 or 1)"
    INTEGER runs "NOT NULL"
    INTEGER batter_runs "NOT NULL"
    SMALLINT wicket "NOT NULL (0 or 1)"
    TEXT batter "NOT NULL"
    BIGINT created_at "NOT NULL"
    TEXT payload "JSON full ball + score snapshot"
    TEXT commentary "NOT NULL"
  }

  predictions {
    TEXT id PK
    TEXT user_id FK "REFERENCES users(id)"
    INTEGER innings "NOT NULL"
    INTEGER over_no "NOT NULL (1..20)"
    TEXT bucket "CHECK ('0-5','6-10','11+')"
    INTEGER points "NULL until settled (0, 3, 10)"
    TEXT actual_bucket "bucket or 'void'"
    BIGINT created_at "NOT NULL"
  }

  chat {
    BIGSERIAL id PK
    TEXT user_id FK "REFERENCES users(id)"
    TEXT name "NOT NULL"
    TEXT text "NOT NULL (1..300 chars)"
    BIGINT created_at "NOT NULL"
  }

  ai_conversations {
    BIGSERIAL id PK
    TEXT session_id "NOT NULL"
    TEXT user_id FK "nullable REFERENCES users(id)"
    TEXT role "CHECK ('user','assistant')"
    TEXT text "NOT NULL"
    TEXT category "match|general|analysis|unrelated|readonly"
    INTEGER source_seq "nullable"
    SMALLINT show_snapshot "0 or 1"
    TEXT snapshot_json "nullable"
    BIGINT created_at "NOT NULL"
  }
```

### Indexes & Constraints

| Table | Constraint / Index | Purpose |
|---|---|---|
| `users` | `UNIQUE(email)`, `CHECK(role IN ('fan','admin'))` | Prevent duplicate accounts and enforce RBAC roles |
| `sessions` | `PRIMARY KEY(token_hash)`, `sessions_expires(expires)` | Store only SHA-256 digests and accelerate expiry cleanup |
| `balls` | `PRIMARY KEY(seq)`, `balls_innings_over(innings, over_no, seq)`, `balls_innings_seq(innings, seq)`, `balls_created_at(created_at)` | Monotonic delivery log, fast over-lock checks, and innings isolation |
| `predictions` | `UNIQUE(user_id, innings, over_no)`, `predictions_innings_over(innings, over_no)`, `CHECK(bucket IN ('0-5','6-10','11+'))` | Exactly one prediction per fan per over; SQL insert blocks started overs |
| `chat` | `chat_rate(user_id, created_at)` | Atomic rolling 10-second rate limit (`< 5` messages) |
| `ai_conversations` | `ai_conv_session_created(session_id, created_at, id)` | Fast history restore per session across refreshes and restarts |

## 4. API & WebSocket Surface

All JSON routes live under `/api`. `POST` requests accept JSON (max 16 KB body limit). Protected routes require `Authorization: Bearer <token>`.

- `GET /api/health`
- `GET /api/ai/status` (read-only secret-free AI, DB, and Redis metrics)
- `POST /api/auth/signup` (always creates `role: "fan"`, ignores requested role)
- `POST /api/auth/login`
- `GET /api/matches`
- `GET /api/matches/demo`
- `GET /api/matches/demo/balls?since=0`
- `GET /api/matches/demo/predictions` (auth)
- `POST /api/matches/demo/predictions` (auth)
- `GET /api/matches/demo/leaderboard`
- `GET /api/matches/demo/chat?since=0`
- `POST /api/matches/demo/chat` (auth, abuse gate + rolling 5/10s rate limit + fail-closed AI moderation)
- `POST /api/matches/demo/ask` (read-only JSON)
- `POST /api/matches/demo/ask/stream` (read-only SSE streaming)
- `GET /api/matches/demo/ask/history?sessionId=...`
- `DELETE /api/matches/demo/ask/history?sessionId=...`
- `POST /api/matches/demo/simulate` (**admin only**; no admin dashboard UI)
- `WS /ws?matchId=demo&since=0`

WebSocket server event types: `ball`, `ready`, `commentary`, `chat`, `leaderboard`, `summary`.

## 5. Key Trade-offs

| Decision | Benefit | Trade-off |
|---|---|---|
| **Dual DB support (Supabase PostgreSQL via Drizzle ORM + SQLite fallback)** | Zero-friction local runs and production PostgreSQL durability with connection pooling (`prepare: false` for PgBouncer) | Requires small dialect translation (`?` → `$n`, `INSERT OR IGNORE` → `ON CONFLICT DO NOTHING`) |
| **Upstash Redis REST + in-memory fallback** | Works identically in Node.js and Cloudflare Workers without TCP sockets | Adds small HTTP latency per uncached read when Upstash is enabled |
| **No separate admin dashboard UI** | Keeps surface area minimal, matches problem statement, eliminates unnecessary admin UI code/routes | Admin simulation is performed via authenticated API (`POST /api/matches/demo/simulate`) |
| **Instant DB fast path + SSE streaming AI** | Sub-millisecond answers for live match stats, zero wasted LLM tokens, progressive UX for complex questions | Deterministic answers are more concise than full freeform prose |
| **Batched AI commentary (`AI_COMMENTARY_BATCH_SIZE=6`)** | Cuts commentary LLM calls by ~83% and protects quota for interactive Q&A/moderation | Slight delay (up to `COMMENTARY_BATCH_MAX_WAIT_MS`) before fallback commentary upgrades to AI commentary |
| **Fail-closed LLM chat moderation** | Never leaks unmoderated/abusive chat during outages or quota exhaustion | Chat posting pauses when all configured moderation providers fail |
| **Custom RFC 6455 WebSocket handler in `server.mjs`** | Exact control over replay-mode buffering and 1 MB drop threshold with zero extra WS deps | Single-process fanout; multi-instance scaling needs Redis Pub/Sub gateways |
| **Salted PBKDF2-SHA256 (120k) + SHA-256 hashed bearer tokens** | Built on Web Crypto API (identical across Node and Workers); safe if `sessions` table leaks | Higher CPU cost per login than tuned Argon2; no refresh-token rotation |

## 6. Scaling Path (100,000 Concurrent Fans)

Not implemented in this single-node repository. The first bottlenecks are **network egress, socket memory, and single-process fanout**, not ball generation:

1. **Compact payloads:** Emit small delivery deltas and periodic state snapshots instead of full per-ball batting/bowling tables.
2. **Database & outbox:** Publish committed PostgreSQL deliveries via a transactional outbox to Redis Streams/PubSub.
3. **Stateless WS gateways:** Run multiple horizontally scaled gateway instances subscribed to per-match channels with bounded replay windows and backpressure handling.
4. **Edge caching:** Cache read-heavy endpoints (`leaderboard`, `balls` replay windows) with short TTLs or sequence-keyed responses.
