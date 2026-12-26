import { pgTable, text, integer, bigint, smallint, bigserial, index, uniqueIndex, check } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const users = pgTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull().unique(),
    name: text('name').notNull(),
    password: text('password').notNull(),
    role: text('role').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull()
  },
  t => [check('users_role_check', sql`${t.role} IN ('fan','admin')`)]
);

export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    expires: bigint('expires', { mode: 'number' }).notNull()
  },
  t => [index('sessions_expires').on(t.expires)]
);

export const balls = pgTable(
  'balls',
  {
    seq: integer('seq').primaryKey(),
    innings: integer('innings').notNull(),
    overNo: integer('over_no').notNull(),
    legal: smallint('legal').notNull(),
    runs: integer('runs').notNull(),
    batterRuns: integer('batter_runs').notNull(),
    wicket: smallint('wicket').notNull(),
    batter: text('batter').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull(),
    payload: text('payload').notNull(),
    commentary: text('commentary').notNull()
  },
  t => [
    index('balls_innings_over').on(t.innings, t.overNo, t.seq),
    index('balls_innings_seq').on(t.innings, t.seq),
    index('balls_created_at').on(t.createdAt)
  ]
);

export const predictions = pgTable(
  'predictions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    innings: integer('innings').notNull(),
    overNo: integer('over_no').notNull(),
    bucket: text('bucket').notNull(),
    points: integer('points'),
    actualBucket: text('actual_bucket'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull()
  },
  t => [
    uniqueIndex('predictions_user_innings_over_uidx').on(t.userId, t.innings, t.overNo),
    index('predictions_innings_over').on(t.innings, t.overNo),
    check('predictions_bucket_check', sql`${t.bucket} IN ('0-5','6-10','11+')`)
  ]
);

export const chat = pgTable(
  'chat',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    text: text('text').notNull(),
    createdAt: bigint('created_at', { mode: 'number' }).notNull()
  },
  t => [index('chat_rate').on(t.userId, t.createdAt)]
);

export const aiConversations = pgTable(
  'ai_conversations',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    sessionId: text('session_id').notNull(),
    userId: text('user_id').references(() => users.id, { onDelete: 'set null' }),
    role: text('role').notNull(),
    text: text('text').notNull(),
    category: text('category'),
    sourceSeq: integer('source_seq'),
    showSnapshot: smallint('show_snapshot').notNull().default(0),
    snapshotJson: text('snapshot_json'),
    createdAt: bigint('created_at', { mode: 'number' }).notNull()
  },
  t => [
    index('ai_conv_session_created').on(t.sessionId, t.createdAt, t.id),
    check('ai_conversations_role_check', sql`${t.role} IN ('user','assistant')`)
  ]
);

export const commentaryJobs = pgTable(
  'commentary_jobs',
  {
    seq: integer('seq').primaryKey(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    nextRetryAt: bigint('next_retry_at', { mode: 'number' }).notNull().default(0),
    provider: text('provider'),
    updatedAt: bigint('updated_at', { mode: 'number' }).notNull()
  },
  t => [
    index('commentary_jobs_due').on(t.status, t.nextRetryAt, t.seq),
    check('commentary_jobs_status_check', sql`${t.status} IN ('pending','processing','done','failed')`)
  ]
);
