# Krikbuzz Live — Architecture

This document describes the system architecture, data model, request/event flows, and key engineering trade-offs for **Krikbuzz Live**.

## 1. System Diagram

```mermaid
flowchart TB
  Client["Mobile-first Web Client\n(public/index.html, app.js, sw.js)\nlocalStorage cache + Service Worker"]

  subgraph Runtime["Application Runtime"]
    HTTP["Node HTTP Server (server.mjs)\nREST router + static assets"]
    WS["WebSocket Hub (server.mjs)\nper-client replay buffer, 1 MB backpressure cap"]
    Edge["Cloudflare Worker Adapter\n(worker/entry.mjs — optional edge build)"]
    Svc["Core Service (service.mjs)\nauth, predictions, chat, Q&A, tick queue"]
    Core["Domain Engine (core.mjs)\nnextBall, bucket, points, groundedAnswer, factIntent"]
    Sim["Ball Simulator Timer\n(3s interval in Node server)"]
  end

  subgraph Data["Persistence Layer"]
    SQLite[("SQLite (WAL mode)\ndata/live.sqlite via node:sqlite")]
    D1[("Cloudflare D1\n(edge build only)")]
  end

  LLM["Optional OpenAI-compatible LLM\n(Groq / OpenRouter / etc.)\ncommentary pick, Q&A intent, chat moderation"]

  Client -->|"HTTPS REST (/api/*)"| HTTP
  Client <-->|"WS (/ws?matchId=demo&since=N)"| WS
  Client -.->|"Edge deploy REST + WS"| Edge

  HTTP --> Svc
  WS --> Svc
  Edge -.-> Svc
  Sim -->|"tick()"| Svc
  Svc --> Core
  Svc --> SQLite
  Edge -.-> D1
  Svc -->|"broadcast AFTER SQL insert"| WS
  Svc -.->|"async / optional (when LLM_API_KEY set)"| LLM
```

### Runtime Modes

| Aspect | Node Server (`server.mjs`) | Cloudflare Worker (`worker/entry.mjs`) |
|---|---|---|
| Database | SQLite WAL (`node:sqlite`, `data/live.sqlite` or `:memory:`) | Cloudflare D1 binding (`env.DB`) |
| Realtime fanout | In-process WebSocket hub pushing immediately after SQL insert | WebSocket polling D1 every 400 ms (`pump()`) |
| Ball simulation | Nonstop `setInterval` (default `3000 ms`) even with zero clients | Clock-driven (`advanceClock()`) on WS pump and match feed GETs only (never on `/ask`) |
| Best suited for | Always-on evaluation, strict 3s cadence, low-latency push | Serverless preview hosting |

## 2. WebSocket Replay & Live Broadcast Flow

```mermaid
sequenceDiagram
  participant C as Client
  participant H as WS Hub (server.mjs)
  participant S as Service (service.mjs)
  participant DB as SQLite WAL
  participant L as Optional LLM

  C->>H: Upgrade /ws?matchId=demo&since=N
  H->>H: Add client (replaying=true, pending=[])
  H->>S: balls(N)
  S->>DB: SELECT ... FROM balls WHERE seq > N ORDER BY seq
  DB-->>S: Ordered missed balls
  S-->>H: Replay list

  par Live ball arrives during replay
    S->>DB: INSERT OR IGNORE INTO balls (...)
    S->>H: broadcast(ball)
    H->>H: Queue into client.pending[]
  end

  H-->>C: Send replayed balls (updating client.last)
  H-->>C: Drain pending[] (drop seq <= client.last)
  H-->>C: {type: "ready", lastSeq}
  H->>H: replaying=false

  opt LLM_API_KEY configured
    S-->>L: Async commentary option index (0 or 1)
    L-->>S: Selected index
    S->>DB: UPDATE balls SET commentary=? WHERE seq=?
    S->>H: broadcast({type: "commentary", seq, commentary})
  end
```

### Client Resilience
- The browser persists `lastSeq`, match metadata, and up to the latest 100 balls in `localStorage` (`kb-scorecard`).
- On reconnect, it opens `/ws?matchId=demo&since=<lastSeq>`.
- If an incoming ball has a gap (`b.seq !== lastSeq + 1`), the client calls `GET /api/matches/demo/balls?since=<lastSeq>` to catch up.
- Slow WebSocket sockets exceeding 1 MB `writableLength` are dropped so they reconnect and replay instead of blocking other fans.
- On HTTPS, the browser also runs a lightweight 2.2s catch-up poll as a safety net for proxied WebSocket connections.

## 3. Data Model

Defined in [drizzle/0000_init.sql](drizzle/0000_init.sql) and shared identically by SQLite and D1.

```mermaid
erDiagram
  users ||--o{ sessions : "has"
  users ||--o{ predictions : "makes"
  users ||--o{ chat : "posts"

  users {
    TEXT id PK
    TEXT email UK "NOT NULL"
    TEXT name "NOT NULL"
    TEXT password "salted PBKDF2-SHA256"
    TEXT role "CHECK ('fan','admin')"
    INTEGER created_at "NOT NULL"
  }

  sessions {
    TEXT token_hash PK "SHA-256 hex of bearer token"
    TEXT user_id FK "REFERENCES users(id)"
    INTEGER expires "NOT NULL (7d TTL)"
  }

  balls {
    INTEGER seq PK "monotonic delivery ID"
    INTEGER innings "NOT NULL (1, 2, 3, ...)"
    INTEGER over_no "NOT NULL (1..20)"
    INTEGER legal "NOT NULL (0 or 1)"
    INTEGER runs "NOT NULL"
    INTEGER batter_runs "NOT NULL"
    INTEGER wicket "NOT NULL (0 or 1)"
    TEXT batter "NOT NULL"
    INTEGER created_at "NOT NULL"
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
    INTEGER created_at "NOT NULL"
  }

  chat {
    INTEGER id PK "AUTOINCREMENT"
    TEXT user_id FK "REFERENCES users(id)"
    TEXT name "NOT NULL"
    TEXT text "NOT NULL (1..300 chars)"
    INTEGER created_at "NOT NULL"
  }
```

### Indexes & Constraints

| Table | Constraint / Index | Purpose |
|---|---|---|
| `users` | `UNIQUE(email)`, `CHECK(role IN ('fan','admin'))` | Prevent duplicate accounts and restrict roles |
| `sessions` | `PRIMARY KEY(token_hash)` | Raw bearer tokens are never stored; only SHA-256 digests |
| `balls` | `PRIMARY KEY(seq)`, `balls_innings_over(innings, over_no, seq)` | Monotonic delivery log (including wides/no-balls) and fast over-lock checks |
| `predictions` | `UNIQUE(user_id, innings, over_no)`, `CHECK(bucket IN ('0-5','6-10','11+'))` | Exactly one prediction per fan per over; SQL insert also checks `NOT EXISTS (SELECT 1 FROM balls WHERE innings=? AND over_no=?)` |
| `chat` | `chat_rate(user_id, created_at)` | Supports rolling 10-second rate limit (`< 5` messages) directly in SQL |

### Scoring & Settlement Rules
- **Monotonic innings:** Innings numbers increment forever (`1, 2, 3, ...`), two innings per round; overs are 1-based (`1–20`) in the DB/API and displayed as `0.0–20.0`.
- **Extras:** Wides and no-balls insert a unique `seq` row with `legal = 0`, add runs/extras, and lock predictions for that over without advancing legal ball count.
- **Prediction buckets:** `0-5`, `6-10`, `11+`. Exact match = `10` points, adjacent = `3` points, opposite = `0` points.
- **Early innings end:** The ending over settles on its actual runs; any unplayed future overs in that innings are marked `actual_bucket = 'void'`, `points = 0`.

## 4. API & WebSocket Surface

All JSON routes live under `/api`. `POST` requests accept JSON (max 16 KB body limit). Protected routes require `Authorization: Bearer <token>`.

- `GET /api/health`
- `POST /api/auth/signup` (always creates `role: "fan"`, ignores requested role)
- `POST /api/auth/login`
- `GET /api/matches`
- `GET /api/matches/demo`
- `GET /api/matches/demo/balls?since=0`
- `GET /api/matches/demo/predictions` (auth)
- `POST /api/matches/demo/predictions` (auth)
- `GET /api/matches/demo/leaderboard`
- `GET /api/matches/demo/chat?since=0`
- `POST /api/matches/demo/chat` (auth, abuse gate + rolling 5/10s rate limit)
- `POST /api/matches/demo/ask`
- `POST /api/matches/demo/simulate` (admin only)
- `WS /ws?matchId=demo&since=0`

WebSocket server event types: `ball`, `ready`, `commentary`, `chat`, `leaderboard`, `summary`.

## 5. Key Trade-offs

| Decision | Benefit | Trade-off |
|---|---|---|
| **SQLite WAL via built-in `node:sqlite` (zero npm deps)** | Instant local setup, no external DB or install step, fast indexed reads, tiny Docker image | Single-writer, single-process durability; requires moving to PostgreSQL for multi-instance writes |
| **Full `score` snapshot embedded in each `balls.payload`** | Trivial, bug-free replay and exact after-delivery state for any client jumping to any `seq` | Higher bytes per event and network egress compared to compact deltas |
| **Deterministic grounded engine + optional LLM** | Zero hallucinations on numbers, works offline/without API key, fast deterministic baseline | Commentary and Q&A phrasing are less varied when `LLM_API_KEY` is unset |
| **Fail-closed LLM chat moderation (HTTP 503)** | Prevents unmoderated content slipping past when LLM moderation is enabled and errors out | Chat posting becomes temporarily unavailable if the configured LLM provider is down |
| **Dual target (Node server + Cloudflare Worker/D1)** | Easy static/edge demo deployment sharing the same `core.mjs`, `service.mjs`, and SQL schema | Edge runtime lacks a nonstop background process and uses 400 ms D1 polling instead of direct push |
| **Custom RFC 6455 WebSocket handler in `server.mjs`** | No third-party `ws` dependency; exact control over replay-mode buffering and 1 MB drop threshold | Limited feature set compared to mature WS servers (no compression/permessage-deflate, no cluster adapter) |
| **Salted PBKDF2-SHA256 (120k) + SHA-256 hashed bearer tokens** | Built on Web Crypto API (works identically in Node and Workers); safe if `sessions` table leaks | Higher CPU cost per login than Argon2/bcrypt tuning knobs; no refresh-token rotation |
| **Atomic SQL rate limit & prediction lock** | Race-safe without in-memory locks or Redis; survives restarts | Adds a small indexed query per chat/prediction write |

## 6. Scaling Path (100,000 Concurrent Fans)

Not implemented in this single-node repository. The first bottlenecks are **network egress, socket memory, and single-process fanout**, not ball generation:

1. **Compact payloads:** Emit small delivery deltas and periodic state snapshots instead of full per-ball batting/bowling tables.
2. **Database & outbox:** Move the single-writer simulator and tables to PostgreSQL; publish committed events via a transactional outbox to Redis Streams/PubSub.
3. **Stateless WS gateways:** Run multiple horizontally scaled gateway instances subscribed to per-match channels with bounded replay windows and backpressure handling.
4. **Edge caching:** Cache read-heavy endpoints (`leaderboard`, `balls` replay windows) with short TTLs or sequence-keyed responses.
