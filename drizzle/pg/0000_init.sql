CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('fan', 'admin')),
  created_at BIGINT NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires BIGINT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS balls (
  seq INTEGER PRIMARY KEY,
  innings INTEGER NOT NULL,
  over_no INTEGER NOT NULL,
  legal SMALLINT NOT NULL,
  runs INTEGER NOT NULL,
  batter_runs INTEGER NOT NULL,
  wicket SMALLINT NOT NULL,
  batter TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  payload TEXT NOT NULL,
  commentary TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS balls_innings_over ON balls(innings, over_no, seq);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS balls_innings_seq ON balls(innings, seq);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS balls_created_at ON balls(created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS predictions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  innings INTEGER NOT NULL,
  over_no INTEGER NOT NULL,
  bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points INTEGER,
  actual_bucket TEXT,
  created_at BIGINT NOT NULL,
  UNIQUE (user_id, innings, over_no)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS predictions_innings_over ON predictions(innings, over_no);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS chat (
  id BIGSERIAL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS chat_rate ON chat(user_id, created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ai_conversations (
  id BIGSERIAL PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  text TEXT NOT NULL,
  category TEXT,
  source_seq INTEGER,
  show_snapshot SMALLINT NOT NULL DEFAULT 0,
  snapshot_json TEXT,
  created_at BIGINT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ai_conv_session_created ON ai_conversations(session_id, created_at, id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS commentary_jobs (
  seq INTEGER PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_retry_at BIGINT NOT NULL DEFAULT 0,
  provider TEXT,
  updated_at BIGINT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS commentary_jobs_due ON commentary_jobs(status, next_retry_at, seq);
