CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, password TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('fan','admin')), created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS balls (seq INTEGER PRIMARY KEY, innings INTEGER NOT NULL, over_no INTEGER NOT NULL, legal INTEGER NOT NULL, runs INTEGER NOT NULL, batter_runs INTEGER NOT NULL, wicket INTEGER NOT NULL, batter TEXT NOT NULL, created_at INTEGER NOT NULL, payload TEXT NOT NULL, commentary TEXT NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS balls_innings_over ON balls(innings,over_no,seq);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS balls_innings_seq ON balls(innings,seq);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS balls_created_at ON balls(created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS predictions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), innings INTEGER NOT NULL, over_no INTEGER NOT NULL, bucket TEXT NOT NULL CHECK(bucket IN ('0-5','6-10','11+')), points INTEGER, actual_bucket TEXT, created_at INTEGER NOT NULL, UNIQUE(user_id,innings,over_no));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS predictions_innings_over ON predictions(innings,over_no);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS chat (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS chat_rate ON chat(user_id,created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS ai_conversations (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, user_id TEXT REFERENCES users(id), role TEXT NOT NULL CHECK(role IN ('user','assistant')), text TEXT NOT NULL, category TEXT, source_seq INTEGER, show_snapshot INTEGER NOT NULL DEFAULT 0, snapshot_json TEXT, created_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ai_conv_session_created ON ai_conversations(session_id,created_at,id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS commentary_jobs (seq INTEGER PRIMARY KEY, status TEXT NOT NULL CHECK(status IN ('pending','processing','done','failed')) DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, next_retry_at INTEGER NOT NULL DEFAULT 0, provider TEXT, updated_at INTEGER NOT NULL);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS commentary_jobs_due ON commentary_jobs(status,next_retry_at,seq);